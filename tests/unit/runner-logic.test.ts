import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { matchText, matchUrl, normalizeWhitespace } from '../../src/engine/AssertionEngine';
import { preflight, uploadPath, type RunEnvironment } from '../../src/engine/Runner';
import { describePlaywrightError, elementsLabel, plural, poll, raceAbort, redact, RunAborted } from '../../src/engine/runSupport';
import { createScenario } from '../../src/engine/ScenarioEngine';
import type { Step } from '../../src/shared/scenario.schema';
import { Database } from '../../src/storage/Database';
import { RunRepository } from '../../src/storage/RunRepository';

const env = (over: Partial<RunEnvironment> = {}): RunEnvironment => ({
  baseUrl: 'https://test.example.com',
  filesDir: null,
  secret: () => undefined,
  ...over,
});

const scenario = (steps: Step[]) => createScenario({ name: 'T', baseUrl: null, steps });

describe('dopasowanie tekstu i adresu', () => {
  it('normalizuje białe znaki (exact/contains), regex na surowym tekście', () => {
    expect(normalizeWhitespace('  Ala\n\t ma kota ')).toBe('Ala ma kota');
    expect(matchText('Ala\n ma  kota', 'Ala ma kota', 'exact')).toBe(true);
    expect(matchText('Ala ma kota', 'ma kot', 'contains')).toBe(true);
    expect(matchText('Ala ma kota', 'ma psa', 'contains')).toBe(false);
    expect(matchText('Zamówienie 123', '^Zamówienie \\d+$', 'regex')).toBe(true);
    expect(() => matchText('x', '(', 'regex')).toThrow(/Niepoprawne wyrażenie regularne/);
  });

  it('wartości pól porównywane bez normalizacji', () => {
    expect(matchText(' a ', 'a', 'exact', false)).toBe(false);
    expect(matchText(' a ', ' a ', 'exact', false)).toBe(true);
  });

  it('adres: względny rozwijany do adresu bazowego, kanoniczna postać', () => {
    expect(matchUrl('https://test.example.com/a?b=1', '/a?b=1', 'exact', 'https://test.example.com')).toBe(true);
    expect(matchUrl('https://test.example.com/', 'https://test.example.com', 'exact')).toBe(true);
    expect(matchUrl('https://test.example.com/a', '/b', 'exact', 'https://test.example.com')).toBe(false);
    expect(matchUrl('https://x/orders/15', '/orders/', 'contains')).toBe(true);
    expect(matchUrl('https://x/orders/15', 'orders/\\d+$', 'regex')).toBe(true);
  });
});

describe('narzędzia odtwarzania', () => {
  it('polska odmiana liczebników', () => {
    expect([1, 2, 4, 5, 12, 13, 22, 25, 101, 112].map((n) => plural(n, 'a', 'b', 'c'))).toEqual(['a', 'b', 'b', 'c', 'c', 'c', 'b', 'c', 'c', 'c']);
    expect(elementsLabel(3)).toBe('3 elementy');
    expect(elementsLabel(0)).toBe('0 elementów');
  });

  it('maskuje sekrety (krótkie wartości pomijane, żeby nie niszczyć tekstu)', () => {
    expect(redact('hasło=Tajne123; znowu Tajne123', ['Tajne123', 'ab'])).toBe('hasło=••••••; znowu ••••••');
  });

  it('tłumaczy błędy Playwrighta', () => {
    expect(describePlaywrightError(new Error('locator.click: Error: strict mode violation: getByText(\'x\') resolved to 5 elements:\n...'), 1000)).toMatch(
      /^Selektor wskazuje 5 elementów zamiast jednego/,
    );
    expect(describePlaywrightError(new Error('locator.click: Timeout 1500ms exceeded.\nCall log:\n  - waiting for getByTestId(\'x\')'), 1500)).toBe(
      'Nie znaleziono elementu w ciągu 1.5 s.',
    );
    expect(describePlaywrightError(new Error('page.goto: net::ERR_CONNECTION_REFUSED at http://x'), 1000)).toMatch(/odrzucił połączenie/);
    expect(describePlaywrightError(new Error('locator.fill: Something odd\nmore'), 1000)).toBe('Something odd');
  });

  it('poll: ponawia do skutku lub do limitu', async () => {
    let n = 0;
    const ok = await poll(async () => ++n, (v) => v >= 3, 2000);
    expect(ok).toMatchObject({ ok: true, last: 3 });
    const fail = await poll(async () => 'x', (v) => v === 'y', 150);
    expect(fail).toMatchObject({ ok: false, last: 'x' });
    const err = await poll(async () => {
      throw new Error('brak');
    }, () => true, 100);
    expect(err.ok).toBe(false);
    expect((err.error as Error).message).toBe('brak');
  });

  it('przerwanie kończy oczekiwanie natychmiast', async () => {
    const controller = new AbortController();
    const never = new Promise<void>(() => undefined);
    const pending = raceAbort(never, controller.signal);
    controller.abort();
    await expect(pending).rejects.toBeInstanceOf(RunAborted);
    const polling = poll(async () => 1, () => false, 10_000, controller.signal);
    await expect(polling).rejects.toBeInstanceOf(RunAborted);
  });
});

describe('preflight – sprawdzenie przed uruchomieniem', () => {
  let tmp: string | undefined;
  afterEach(() => {
    if (tmp) rmSync(tmp, { recursive: true, force: true });
    tmp = undefined;
  });

  it('scenariusz poprawny – brak problemów', () => {
    expect(preflight(scenario([{ id: 's1', type: 'navigate', url: '/a' }]), env())).toEqual([]);
  });

  it('niepoprawny scenariusz, brak aktywnych kroków', () => {
    expect(preflight({ format: 'x' }, env())[0]).toMatch(/^Scenariusz jest niepoprawny/);
    expect(preflight(scenario([{ id: 's1', type: 'navigate', url: '/a', disabled: true }]), env())).toEqual([
      'Scenariusz nie zawiera żadnych aktywnych kroków.',
    ]);
  });

  it('adresy względne bez adresu bazowego (także dokładna asercja adresu)', () => {
    const s = scenario([
      { id: 's1', type: 'navigate', url: 'https://abs.example.com' },
      { id: 's2', type: 'navigate', url: '/rel' },
      { id: 's3', type: 'assertUrl', expected: '/rel', match: 'exact' },
      { id: 's4', type: 'assertUrl', expected: '/rel', match: 'contains' },
    ]);
    expect(preflight(s, env({ baseUrl: undefined }))).toEqual([
      'Kroki 2, 3 używają adresów względnych – przypisz scenariuszowi środowisko testowe z adresem bazowym.',
    ]);
  });

  it('brakujące sekrety (tylko w aktywnych krokach), błędne wyrażenia regularne', () => {
    const target = { strategy: 'css' as const, value: '#a' };
    const s = scenario([
      { id: 's1', type: 'fill', target, value: { secret: 'PASS' } },
      { id: 's2', type: 'fill', target, value: { secret: 'DISABLED_ONE' }, disabled: true },
      { id: 's3', type: 'assertText', target, expected: '[a-', match: 'regex' },
    ]);
    const problems = preflight(s, env({ secret: (n) => (n === 'OTHER' ? 'x' : undefined) }));
    expect(problems[0]).toBe('Brak lokalnych sekretów: PASS. Ustaw je w Ustawieniach → Sekrety.');
    expect(problems[1]).toMatch(/^Krok 3: Niepoprawne wyrażenie regularne „\[a-”/);
  });

  it('pliki do załączenia: katalog wymagany, pliki muszą istnieć', () => {
    tmp = mkdtempSync(join(tmpdir(), 'tr-pre-'));
    mkdirSync(join(tmp, 'sub'));
    writeFileSync(join(tmp, 'ok.txt'), 'x');
    const target = { strategy: 'css' as const, value: 'input' };
    const s = scenario([{ id: 's1', type: 'upload', target, files: ['ok.txt', 'brak.txt', 'sub'] }]);
    expect(preflight(s, env())).toEqual(['Krok 1 załącza pliki – ustaw katalog plików testowych w środowisku.']);
    expect(preflight(s, env({ filesDir: tmp }))).toEqual([
      `Krok 1: brak pliku „brak.txt” w katalogu ${tmp}.`,
      `Krok 1: brak pliku „sub” w katalogu ${tmp}.`,
    ]);
  });

  it('ścieżka pliku nie może wyjść poza katalog plików', () => {
    expect(uploadPath('/data/files', 'a.pdf')).toBe(join('/data/files', 'a.pdf'));
    expect(() => uploadPath('/data/files', '../secret')).toThrow(/poza katalog/);
    expect(() => uploadPath('/data/files', '/etc/passwd')).toThrow(/poza katalog/);
    expect(() => uploadPath('/data/files', '.')).toThrow(/poza katalog/);
  });
});

describe('RunRepository', () => {
  it('zapis przebiegu, lista, szczegóły, przerwane przebiegi, limit historii', () => {
    const db = new Database(':memory:');
    const runs = new RunRepository(db);
    const base = { scenarioId: 'sc-1', scenarioName: 'S', environmentName: 'E', baseUrl: 'http://x' };
    runs.start({ ...base, id: 'run-1', startedAt: '2026-01-01T10:00:00.000Z' });
    runs.start({ ...base, id: 'run-2', startedAt: '2026-01-01T11:00:00.000Z' });
    runs.finish('run-1', {
      status: 'failed',
      error: 'Krok 2: x',
      finishedAt: '2026-01-01T10:00:05.000Z',
      durationMs: 5000,
      console: [{ type: 'error', text: 'boom', page: 'main', at: '2026-01-01T10:00:01.000Z' }],
      steps: [
        { index: 0, stepId: 'a', type: 'navigate', description: 'd', status: 'passed', message: null, screenshot: null, durationMs: 10, warnings: [] },
        { index: 1, stepId: 'b', type: 'click', description: 'd', status: 'failed', message: 'x', screenshot: 'step-002.png', durationMs: 20, warnings: ['w'] },
      ],
    });
    expect(runs.list().map((r) => r.id)).toEqual(['run-2', 'run-1']);
    const detail = runs.get('run-1');
    expect(detail).toMatchObject({ status: 'failed', stepCount: 2, failedStep: 1, console: [{ text: 'boom' }] });
    expect(detail.steps[1]).toMatchObject({ screenshot: 'step-002.png', warnings: ['w'] });

    // przebieg „running” po restarcie aplikacji
    expect(runs.markInterrupted()).toBe(1);
    expect(runs.get('run-2').status).toBe('aborted');

    expect(runs.overLimit(1)).toEqual(['run-1']);
    expect(runs.delete('run-1')).toBe(true);
    expect(runs.list({ scenarioId: 'sc-1' }).map((r) => r.id)).toEqual(['run-2']);
    db.close();
  });
});
