import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Recorder } from '../../src/engine/Recorder';
import { createScenario } from '../../src/engine/ScenarioEngine';
import { exportPack, exportScenarioFile } from '../../src/import-export/ExportService';
import { ProjectImporter } from '../../src/import-export/ProjectImporter';
import { describeStep, formatDuration } from '../../src/shared/describe';
import { AppError } from '../../src/shared/errors';
import { createProject, PROJECT_FORMAT } from '../../src/shared/project.schema';
import { ScenarioSchema, type Step } from '../../src/shared/scenario.schema';
import { Database } from '../../src/storage/Database';
import { EnvironmentRepository } from '../../src/storage/EnvironmentRepository';
import { ProjectService } from '../../src/storage/ProjectService';
import {
  duplicateScenario,
  freshSteps,
  insertSteps,
  moveStepTo,
  newScenario,
  removeSteps,
} from '../../src/renderer/src/state/projectOps';

let tmp: string;
let db: Database;
let environments: EnvironmentRepository;
let projects: ProjectService;

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'tr-project-'));
  db = new Database(':memory:');
  environments = new EnvironmentRepository(db);
  projects = new ProjectService(db, environments);
});

afterEach(() => {
  db.close();
  rmSync(tmp, { recursive: true, force: true });
});

const scenario = (name: string, steps: Step[] = [{ id: 'step-1', type: 'navigate', url: '/customers' }]) => createScenario({ name, steps });

function errorOf(fn: () => unknown): AppError {
  try {
    fn();
  } catch (error) {
    if (error instanceof AppError) return error;
    throw error;
  }
  throw new Error('oczekiwano błędu');
}

describe('Plik projektu (.trproj)', () => {
  it('zapis i odczyt: ładny JSON, aktualizacja updatedAt, lista ostatnich', () => {
    const project = createProject('CRM', [scenario('A'), scenario('B')], new Date('2026-01-01T00:00:00Z'));
    const path = join(tmp, 'crm.trproj');
    const saved = projects.write(path, project, new Date('2026-02-02T10:00:00Z'));
    expect(saved.updatedAt).toBe('2026-02-02T10:00:00.000Z');
    const text = readFileSync(path, 'utf8');
    expect(text).toContain('\n  "format": "test-recorder-project"');
    expect(text.endsWith('\n')).toBe(true);

    const opened = projects.read(path);
    expect(opened.project).toEqual(saved);
    expect(opened.path).toBe(path);
    expect(projects.recent()).toEqual([expect.objectContaining({ path, name: 'CRM', exists: true })]);
  });

  it('niepoprawny projekt nie jest zapisywany – błąd z listą problemów', () => {
    const broken = createProject('Zły', [scenario('A', [{ id: 's', type: 'click', target: { strategy: 'css', value: '' } }])]);
    const error = errorOf(() => projects.write(join(tmp, 'zly.trproj'), broken));
    expect(error.code).toBe('PROJECT_INVALID');
    expect(error.issues?.[0]?.path.slice(0, 3)).toEqual(['scenarios', 0, 'steps']);
  });

  it('zduplikowany identyfikator scenariusza jest błędem', () => {
    const a = scenario('A');
    const project = createProject('Dup', [a, { ...a, name: 'Kopia' }]);
    expect(errorOf(() => projects.validate(project)).message).toMatch(/błędy/);
  });

  it('odrzuca obce pliki, nowszy format i uszkodzony JSON', () => {
    expect(errorOf(() => projects.parse({ format: 'inny' })).message).toContain('To nie jest plik projektu');
    expect(errorOf(() => projects.parse({ format: PROJECT_FORMAT, version: 99 })).message).toContain('nowszej wersji');
    const path = join(tmp, 'zly.trproj');
    writeFileSync(path, '{ nie json');
    expect(errorOf(() => projects.read(path)).message).toContain('JSON');
  });

  it('niepoprawny scenariusz w pliku – komunikat wskazuje scenariusz', () => {
    const raw = { ...createProject('P'), scenarios: [{ ...scenario('Zepsuty'), steps: [{ id: 'x', type: 'teleport' }] }] };
    expect(errorOf(() => projects.parse(raw)).message).toContain('Scenariusz „Zepsuty”');
  });

  it('lista ostatnich: najwyżej 10, najnowszy pierwszy, brakujące pliki oznaczone', () => {
    for (let i = 0; i < 12; i++) projects.touchRecent(join(tmp, `p${i}.trproj`), `P${i}`, new Date(2026, 0, 1, 0, i));
    const recent = projects.recent();
    expect(recent).toHaveLength(10);
    expect(recent[0]!.name).toBe('P11');
    expect(recent.every((r) => r.exists === false)).toBe(true);
  });

  it('środowisko projektu jest lokalne i znika razem ze środowiskiem', () => {
    const env = environments.save({ name: 'Test', baseUrl: 'https://test.example.com' });
    projects.assignEnvironment('projekt-a', env.id);
    expect(projects.environmentFor('projekt-a')?.name).toBe('Test');
    environments.delete(env.id);
    expect(projects.environmentFor('projekt-a')).toBeNull();
    expect(() => projects.assignEnvironment('projekt-a', 'env-brak')).toThrow();
  });
});

describe('Import do projektu', () => {
  it('konflikt z istniejącym scenariuszem projektu, kopia i zastąpienie; nic nie trafia do bazy', async () => {
    const a = scenario('Logowanie');
    const b = scenario('Zamówienie');
    const pack = await exportPack([a, b], { appVersion: 'test' });
    const importer = new ProjectImporter();

    const preview = await importer.preview('paczka.trpack', pack, [{ id: a.id, name: 'Logowanie (w projekcie)' }]);
    const byName = Object.fromEntries(preview.items.map((i) => [i.name, i]));
    expect(byName['Logowanie']!.status).toBe('conflict');
    expect(byName['Logowanie']!.existingName).toBe('Logowanie (w projekcie)');
    expect(byName['Zamówienie']!.status).toBe('ready');

    const { result, scenarios } = importer.commit(
      {
        token: preview.token,
        items: preview.items.map((i) => ({ key: i.key, action: i.status === 'conflict' ? 'copy' : 'import' })),
        environmentId: null,
      },
      { replaceConfirmed: false },
    );
    expect(result.imported).toHaveLength(2);
    const copy = scenarios.find((s) => s.name.startsWith('Logowanie'))!;
    expect(copy.id).not.toBe(a.id);
    expect(scenarios.find((s) => s.id === b.id)?.steps).toEqual(b.steps);
    expect(scenarios.every((s) => ScenarioSchema.safeParse(s).success)).toBe(true);
  });

  it('zastąpienie zwraca pełny scenariusz z pliku', async () => {
    const a = scenario('Logowanie');
    const importer = new ProjectImporter();
    const preview = await importer.preview('a.trscenario', exportScenarioFile(a), [{ id: a.id, name: 'Stary' }]);
    expect(() =>
      importer.commit({ token: preview.token, items: [{ key: '0', action: 'replace' }], environmentId: null }, { replaceConfirmed: false }),
    ).toThrow(/potwierdzenia/);
    const { scenarios } = importer.commit({ token: preview.token, items: [{ key: '0', action: 'replace' }], environmentId: null }, { replaceConfirmed: true });
    expect(scenarios).toEqual([a]);
    expect(() => importer.commit({ token: preview.token, items: [], environmentId: null }, { replaceConfirmed: true })).toThrow(/wygasł/);
  });
});

describe('Operacje na projekcie (edytor)', () => {
  const steps = (...ids: string[]): Step[] => ids.map((id) => ({ id, type: 'wait', durationMs: 100 }));

  it('wstawianie kroków po zaznaczonym kroku i na końcu', () => {
    const s = scenario('A', steps('a', 'b'));
    const project = createProject('P', [s]);
    const after = insertSteps(project, s.id, 'a', steps('x'));
    expect(after.project.scenarios[0]!.steps.map((x) => x.id)).toEqual(['a', 'x', 'b']);
    expect(after.ids).toEqual(['x']);
    const atEnd = insertSteps(project, s.id, null, steps('y'));
    expect(atEnd.project.scenarios[0]!.steps.map((x) => x.id)).toEqual(['a', 'b', 'y']);
    // kolizja identyfikatora → nowy identyfikator
    const dup = insertSteps(project, s.id, null, steps('a'));
    expect(dup.ids[0]).not.toBe('a');
  });

  it('przenoszenie kroku między scenariuszami, usuwanie, kopie', () => {
    const s1 = scenario('A', steps('a', 'b'));
    const s2 = scenario('B', steps('c'));
    let project = createProject('P', [s1, s2]);
    project = moveStepTo(project, s1.id, 'b', s2.id, 0);
    expect(project.scenarios[0]!.steps.map((x) => x.id)).toEqual(['a']);
    expect(project.scenarios[1]!.steps.map((x) => x.id)).toEqual(['b', 'c']);
    project = removeSteps(project, s2.id, ['c']);
    expect(project.scenarios[1]!.steps.map((x) => x.id)).toEqual(['b']);
    expect(freshSteps(steps('a'))[0]!.id).not.toBe('a');

    const r = duplicateScenario(project, s1.id)!;
    expect(r.project.scenarios.map((s) => s.name)).toEqual(['A', 'A (kopia)', 'B']);
    expect(newScenario(r.project, 'A').name).toBe('A 2');
  });
});

describe('Kroki oczekiwania i weryfikacje w nagraniu', () => {
  it('opisy kroków oczekiwania', () => {
    expect(describeStep({ id: 'a', type: 'wait', durationMs: 1500 })).toBe('Czekaj 1,5 s');
    expect(describeStep({ id: 'a', type: 'wait', durationMs: 250 })).toBe('Czekaj 250 ms');
    expect(describeStep({ id: 'a', type: 'waitForLoad', state: 'networkidle' })).toBe('Poczekaj na koniec ruchu sieciowego');
    expect(describeStep({ id: 'a', type: 'waitForUrl', expected: '/ok', match: 'contains' })).toBe('Poczekaj, aż adres strony będzie zawierający „/ok”');
    expect(formatDuration(2000)).toBe('2 s');
  });

  it('schemat: czas pauzy w granicach 0–600 s', () => {
    const base = createScenario({ name: 'W' });
    expect(ScenarioSchema.safeParse({ ...base, steps: [{ id: 'a', type: 'wait', durationMs: 600_001 }] }).success).toBe(false);
    expect(ScenarioSchema.safeParse({ ...base, steps: [{ id: 'a', type: 'wait', durationMs: 0 }] }).success).toBe(true);
  });

  it('kroki dodane w trakcie nagrywania trafiają na koniec, w karcie ostatniego kroku', async () => {
    const main = { name: 'main' };
    const r = new Recorder<{ name: string }, string>({ resolver: { resolve: async () => ({ target: { strategy: 'css', value: 'x' }, warnings: [] }) } });
    await expect(r.addSteps([{ id: 'a', type: 'wait', durationMs: 1 }])).rejects.toThrow(/nie jest aktywne/);
    r.start({ page: main, url: 'https://crm.test/start' });
    await r.addSteps([
      { id: 'v', type: 'assertVisible', target: { strategy: 'testId', value: 'ok' } },
      { id: 'w', type: 'wait', durationMs: 500 },
    ]);
    const recorded = await r.stop();
    expect(recorded.map((s) => s.type)).toEqual(['navigate', 'assertVisible', 'wait']);
    expect(new Set(recorded.map((s) => s.id)).size).toBe(3);
    expect(recorded.every((s) => s.page === undefined)).toBe(true);
  });
});
