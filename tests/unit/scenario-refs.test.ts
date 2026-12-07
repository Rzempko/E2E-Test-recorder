import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { expandScenario, preflight, type RunEnvironment } from '../../src/engine/Runner';
import { createScenario } from '../../src/engine/ScenarioEngine';
import { exportPack } from '../../src/import-export/ExportService';
import { ImportService } from '../../src/import-export/ImportService';
import { describeStep } from '../../src/shared/describe';
import { AppError } from '../../src/shared/errors';
import { createProject } from '../../src/shared/project.schema';
import type { Scenario, Step } from '../../src/shared/scenario.schema';
import {
  calledScenarioIds,
  referenceIssues,
  remapScenarioCalls,
  scenarioCallers,
  scenarioDependencies,
  stepPathLabel,
  wouldCreateLoop,
} from '../../src/shared/scenarioRefs';
import { Database } from '../../src/storage/Database';
import { EnvironmentRepository } from '../../src/storage/EnvironmentRepository';
import { ProjectService } from '../../src/storage/ProjectService';
import { ScenarioRepository } from '../../src/storage/ScenarioRepository';

const call = (id: string, scenarioId: string, extra: Partial<Step> = {}): Step => ({ id, type: 'runScenario', scenarioId, ...extra }) as Step;
const nav = (id: string, url = '/x'): Step => ({ id, type: 'navigate', url });
const sc = (id: string, name: string, steps: Step[]): Scenario => createScenario({ id, name, steps });

const env = (over: Partial<RunEnvironment> = {}): RunEnvironment => ({ baseUrl: 'https://t.example.com', filesDir: null, secret: () => undefined, ...over });

describe('odwołania między scenariuszami', () => {
  const login = sc('login-abc123', 'Logowanie', [nav('l1', '/login')]);
  const logout = sc('logout-abc123', 'Wylogowanie', [nav('o1', '/logout')]);
  const order = sc('order-abc123', 'Zamówienie', [call('c1', 'login-abc123'), nav('o2'), call('c2', 'logout-abc123'), call('c3', 'login-abc123')]);
  const suite = sc('suite-abc123', 'Pakiet', [call('s1', 'order-abc123'), call('s2', 'brak-abc123')]);
  const all = [login, logout, order, suite];

  it('zależności: bezpośrednie i pośrednie, bez powtórzeń, z brakującymi', () => {
    expect(calledScenarioIds(order)).toEqual(['login-abc123', 'logout-abc123']);
    const deps = scenarioDependencies(['suite-abc123'], all);
    expect(deps.scenarios.map((s) => s.name)).toEqual(['Zamówienie', 'Logowanie', 'Wylogowanie']);
    expect(deps.missing).toEqual(['brak-abc123']);
    // Scenariusz wybrany do eksportu nie jest swoją zależnością.
    expect(scenarioDependencies(['order-abc123', 'login-abc123'], all).scenarios.map((s) => s.id)).toEqual(['logout-abc123']);
    expect(scenarioCallers('login-abc123', all).map((s) => s.name)).toEqual(['Zamówienie']);
  });

  it('błędy: brakujący scenariusz, wywołanie samego siebie, pętla', () => {
    const a = sc('a-abc123', 'A', [call('a1', 'b-abc123')]);
    const b = sc('b-abc123', 'B', [call('b1', 'c-abc123')]);
    const c = sc('c-abc123', 'C', [call('c1', 'a-abc123'), call('c2', 'c-abc123')]);
    const issues = referenceIssues([...all, a, b, c]);
    expect(issues).toContainEqual({ scenarioIndex: 3, stepIndex: 1, message: 'Scenariusz „brak-abc123” nie istnieje w projekcie – wybierz inny.' });
    expect(issues).toContainEqual({ scenarioIndex: 4, stepIndex: 0, message: 'Wywołanie tworzy pętlę: „A” → „B” → „C” → „A”.' });
    expect(issues).toContainEqual({ scenarioIndex: 6, stepIndex: 1, message: 'Scenariusz nie może wykonywać samego siebie.' });
    expect(referenceIssues(all.slice(0, 3))).toEqual([]);
    expect(wouldCreateLoop('login-abc123', 'order-abc123', all)).toBe(true);
    expect(wouldCreateLoop('order-abc123', 'logout-abc123', all)).toBe(false);
  });

  it('przepinanie odwołań (import jako kopia)', () => {
    const remapped = remapScenarioCalls(order, new Map([['login-abc123', 'login-kopia1']]));
    expect(calledScenarioIds(remapped)).toEqual(['login-kopia1', 'logout-abc123']);
    expect(remapScenarioCalls(order, new Map([['x', 'y']]))).toBe(order);
  });

  it('opis kroku używa nazwy scenariusza', () => {
    const step = call('c1', 'login-abc123');
    expect(describeStep(step, (id) => (id === 'login-abc123' ? 'Logowanie' : undefined))).toBe('Wykonaj scenariusz „Logowanie”');
    expect(describeStep(step)).toBe('Wykonaj scenariusz „login-abc123”');
    expect(describeStep(call('c1', ''))).toBe('Wykonaj scenariusz (nie wybrano)');
  });
});

describe('Runner: rozwijanie wywołań i kontrola wstępna', () => {
  const login = sc('login-abc123', 'Logowanie', [
    nav('l1', '/login'),
    { id: 'l2', type: 'fill', target: { strategy: 'label', value: 'Hasło' }, value: { secret: 'PASS' } },
    { id: 'l3', type: 'upload', target: { strategy: 'css', value: '#f' }, files: ['a.txt'], disabled: true },
  ]);

  it('rozwija kroki w głąb z numerami i aktywnością (wyłączone, poza zakresem)', () => {
    const main = sc('main-abc123', 'Main', [nav('m1'), call('m2', 'login-abc123'), call('m3', 'login-abc123', { disabled: true })]);
    const { steps, problems } = expandScenario(main, new Map([[login.id, login]]), { from: 1, to: 2 });
    expect(problems).toEqual([]);
    expect(steps.map((e) => [stepPathLabel(e.path), e.active])).toEqual([
      ['1', false],
      ['2', true],
      ['2.1', true],
      ['2.2', true],
      ['2.3', false],
      ['3', false],
      ['3.1', false],
      ['3.2', false],
      ['3.3', false],
    ]);
  });

  it('kontrola wstępna obejmuje kroki wywołanych scenariuszy (sekrety, adresy względne)', () => {
    const main = sc('main-abc123', 'Main', [call('m1', 'login-abc123')]);
    const problems = preflight(main, env({ baseUrl: undefined }), undefined, [login]);
    expect(problems).toContain('Kroki 1.1 używają adresów względnych – przypisz scenariuszowi środowisko testowe z adresem bazowym.');
    expect(problems.some((p) => p.includes('Brak lokalnych sekretów: PASS'))).toBe(true);
    // Wyłączony upload w wywołanym scenariuszu nie wymaga katalogu plików.
    expect(problems.some((p) => p.includes('załącza pliki'))).toBe(false);
    expect(preflight(main, env({ secret: () => 'x' }), undefined, [login])).toEqual([]);
  });

  it('wyłączone wywołanie brakującego scenariusza nie blokuje startu; aktywne – tak', () => {
    const off = sc('main-abc123', 'Main', [nav('m1'), call('m2', 'brak-abc123', { disabled: true })]);
    expect(preflight(off, env())).toEqual([]);
    const on = sc('main-abc123', 'Main', [nav('m1'), call('m2', 'brak-abc123')]);
    expect(preflight(on, env())).toEqual(['Krok 2: scenariusz „brak-abc123” nie istnieje w projekcie.']);
  });

  it('wywołanie samego siebie wykryte także dla szkicu spoza biblioteki', () => {
    const self = sc('main-abc123', 'Main', [call('m1', 'main-abc123')]);
    expect(preflight(self, env())).toEqual(['Krok 1: wywołanie scenariusza „Main” tworzy pętlę.']);
  });

  it('limit zagnieżdżenia i liczby kroków po rozwinięciu', () => {
    // Łańcuch 12 scenariuszy: s0 → s1 → … → s11.
    const chain = Array.from({ length: 12 }, (_, i) => sc(`s${i}-abc123`, `S${i}`, i < 11 ? [call(`c${i}`, `s${i + 1}-abc123`)] : [nav('end')]));
    const deep = preflight(chain[0]!, env(), undefined, chain);
    expect(deep.some((p) => p.includes('zbyt głębokie zagnieżdżenie'))).toBe(true);

    // Każdy poziom wywołuje następny 10 razy: 10^5 kroków po rozwinięciu.
    const wide = Array.from({ length: 6 }, (_, i) =>
      sc(`w${i}-abc123`, `W${i}`, i < 5 ? Array.from({ length: 10 }, (_, j) => call(`c${j}`, `w${i + 1}-abc123`)) : [nav('end')]),
    );
    const many = preflight(wide[0]!, env(), undefined, wide);
    expect(many.some((p) => p.includes('ponad 20000 kroków'))).toBe(true);
  });
});

describe('zapis projektu i import z odwołaniami', () => {
  let db: Database;
  beforeEach(() => {
    db = new Database(':memory:');
  });
  afterEach(() => db.close());

  it('zapis projektu odrzuca brakujące odwołania i pętle (ścieżka do kroku)', () => {
    const projects = new ProjectService(db, new EnvironmentRepository(db));
    const ok = createProject('P', [sc('login-abc123', 'Logowanie', [nav('l1')]), sc('main-abc123', 'Main', [call('m1', 'login-abc123')])]);
    expect(projects.validate(ok).scenarios).toHaveLength(2);

    const broken = createProject('P', [sc('main-abc123', 'Main', [nav('m0'), call('m1', 'brak-abc123')])]);
    try {
      projects.validate(broken);
      throw new Error('oczekiwano błędu');
    } catch (error) {
      expect(error).toBeInstanceOf(AppError);
      const issues = (error as AppError).issues;
      expect(issues?.[0]?.path).toEqual(['scenarios', 0, 'steps', 1, 'scenarioId']);
      expect(issues?.[0]?.message).toContain('„Main”, krok 2');
    }
  });

  it('import jako kopia przepina odwołania na kopie z tej samej paczki', async () => {
    const scenarios = new ScenarioRepository(db);
    const importer = new ImportService({ db, scenarios, environments: new EnvironmentRepository(db) });
    const login = sc('login-abc123', 'Logowanie', [nav('l1')]);
    const main = sc('main-abc123', 'Main', [call('m1', 'login-abc123')]);
    scenarios.insert(login);
    scenarios.insert(main);

    const preview = await importer.preview('p.trpack', await exportPack([login, main], { appVersion: 't' }));
    const result = importer.commit(
      { token: preview.token, items: preview.items.map((i) => ({ key: i.key, action: 'copy' })), environmentId: null },
      { replaceConfirmed: true },
    );
    const copies = result.imported.map((i) => scenarios.get(i.id));
    const loginCopy = copies.find((s) => s.steps[0]!.type === 'navigate')!;
    const mainCopy = copies.find((s) => s.steps[0]!.type === 'runScenario')!;
    expect(loginCopy.id).not.toBe('login-abc123');
    expect(calledScenarioIds(mainCopy)).toEqual([loginCopy.id]);
    // Oryginał bez zmian.
    expect(calledScenarioIds(scenarios.get('main-abc123'))).toEqual(['login-abc123']);
  });
});
