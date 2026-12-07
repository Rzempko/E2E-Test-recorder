import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createScenario } from '../../src/engine/ScenarioEngine';
import { AppServices } from '../../src/main/AppServices';
import { configPaths } from '../../src/main/ConfigLocation';
import { plainCodec } from '../../src/main/SessionManager';
import { newStepId } from '../../src/shared/ids';
import type { RunDetail } from '../../src/shared/run';
import type { Scenario, Step } from '../../src/shared/scenario.schema';
import { startCrmApp } from '../fixtures/crmApp';
import type { TestServer } from '../fixtures/server';

type StepInput = Step extends infer S ? (S extends Step ? Omit<S, 'id'> & { id?: string } : never) : never;

let server: TestServer;
let tmp: string;
let services: AppServices;

beforeAll(async () => {
  server = await startCrmApp();
});
afterAll(async () => {
  await server.close();
});
beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'tr-run-'));
  services = new AppServices({ paths: configPaths(tmp), codec: plainCodec, headless: true, stepTimeoutMs: 3000 });
});
afterEach(async () => {
  await services.dispose();
  rmSync(tmp, { recursive: true, force: true });
});

function save(name: string, steps: StepInput[], options: { env?: boolean; filesDir?: string; baseUrl?: string } = {}): Scenario {
  const scenario = services.scenarios.insert(
    createScenario({
      name,
      baseUrl: options.baseUrl ?? null,
      steps: steps.map((s) => ({ ...s, id: s.id ?? newStepId() }) as Step),
    }),
  );
  if (options.env !== false) {
    const env = services.environments.list().find((e) => e.baseUrl === server.origin) ??
      services.environments.save({ name: 'Lokalny', baseUrl: server.origin, filesDir: options.filesDir ?? null });
    services.environments.assign(scenario.id, env.id);
  }
  return scenario;
}

async function run(scenario: Scenario): Promise<RunDetail> {
  await services.startRun(scenario.id);
  const detail = await services.runner.waitForIdle();
  if (!detail) throw new Error('brak wyniku');
  return detail;
}

const statuses = (r: RunDetail) => r.steps.map((s) => s.status);

describe('Runner – akcje i asercje', () => {
  it('formularz: wypełnianie, listy, pola wyboru (także ukryte), zapis, asercje', async () => {
    const scenario = save('Formularz', [
      { type: 'navigate', url: '/customers/new' },
      { type: 'fill', target: { strategy: 'role', role: 'textbox', name: 'Nazwa klienta' }, value: 'Firma Gamma' },
      { type: 'fill', target: { strategy: 'placeholder', value: 'Kod pocztowy' }, value: '00-950' },
      { type: 'select', target: { strategy: 'role', role: 'combobox', name: 'Typ klienta' }, options: [{ value: 'b2b', label: 'Firma' }] },
      { type: 'check', target: { strategy: 'label', value: 'Aktywny' } },
      { type: 'check', target: { strategy: 'text', value: 'Klient VIP' } },
      { type: 'check', target: { strategy: 'role', role: 'radio', name: 'Przelew' } },
      { type: 'fill', target: { strategy: 'label', value: 'Uwagi' }, value: 'linia 1\nlinia 2' },
      { type: 'assertValue', target: { strategy: 'placeholder', value: 'Kod', exact: false }, expected: '00-9', match: 'contains' },
      { type: 'assertChecked', target: { strategy: 'css', value: '#vip' }, checked: true },
      { type: 'assertChecked', target: { strategy: 'role', role: 'radio', name: 'Karta' }, checked: false },
      { type: 'click', target: { strategy: 'testId', value: 'save-customer' } },
      { type: 'assertText', target: { strategy: 'css', value: '#result' }, expected: 'Zapisano pomyślnie: Firma Gamma', match: 'exact' },
      { type: 'assertText', target: { strategy: 'css', value: '#result' }, expected: '^Zapisano .*Gamma$', match: 'regex' },
      { type: 'assertUrl', expected: '/customers/new', match: 'exact' },
      { type: 'uncheck', target: { strategy: 'label', value: 'Aktywny' } },
      { type: 'assertChecked', target: { strategy: 'label', value: 'Aktywny' }, checked: false },
    ]);
    const result = await run(scenario);
    expect(result.error).toBeNull();
    expect(result.status).toBe('passed');
    expect(statuses(result).every((s) => s === 'passed')).toBe(true);

    const stored = services.runs.get(result.id);
    expect(stored).toMatchObject({ status: 'passed', scenarioId: scenario.id, environmentName: 'Lokalny', stepCount: 17, failedStep: null });
    expect(stored.steps).toHaveLength(17);
  });

  it('treść asynchroniczna: czeka bez stałych opóźnień, liczy elementy, zbiera logi konsoli', async () => {
    const scenario = save('Async', [
      { type: 'navigate', url: '/async' },
      { type: 'assertDisabled', target: { strategy: 'role', role: 'button', name: 'Eksportuj' } },
      { type: 'click', target: { strategy: 'role', role: 'button', name: 'Załaduj dane' } },
      { type: 'assertVisible', target: { strategy: 'testId', value: 'loaded' } },
      { type: 'assertCount', target: { strategy: 'role', role: 'listitem' }, expected: 3 },
      { type: 'assertCount', target: { strategy: 'role', role: 'listitem' }, expected: 2, operator: 'gte' },
      { type: 'assertHidden', target: { strategy: 'role', role: 'progressbar' } },
      { type: 'waitFor', target: { strategy: 'text', value: 'Pozycja C' }, state: 'visible' },
      { type: 'assertEnabled', target: { strategy: 'role', role: 'button', name: 'Eksportuj' } },
      { type: 'click', target: { strategy: 'role', role: 'button', name: 'Eksportuj' } },
      { type: 'assertUrl', expected: 'saved=1', match: 'contains' },
      { type: 'assertVisible', target: { strategy: 'role', role: 'status' } },
    ]);
    const started = Date.now();
    const result = await run(scenario);
    expect(result.error).toBeNull();
    expect(result.status).toBe('passed');
    // 700 ms ładowania + nawigacje – bez czekania do limitów czasu
    expect(Date.now() - started).toBeLessThan(8000);
    expect(result.console.some((c) => c.type === 'error' && c.text.includes('Błąd testowy z konsoli'))).toBe(true);
  });

  it('nowa karta (popup): alias, akcje w karcie, zamknięcie', async () => {
    const scenario = save('Popup', [
      { type: 'navigate', url: '/tickets' },
      { type: 'click', target: { strategy: 'role', role: 'button', name: 'Otwórz podgląd' }, opensPage: 'popup-1' },
      { type: 'assertText', page: 'popup-1', target: { strategy: 'role', role: 'heading' }, expected: 'Podgląd zgłoszenia', match: 'exact' },
      { type: 'click', page: 'popup-1', target: { strategy: 'role', role: 'button', name: 'Zatwierdź' } },
      { type: 'assertText', page: 'popup-1', target: { strategy: 'css', value: '#st' }, expected: 'Zatwierdzono', match: 'exact' },
      { type: 'assertUrl', page: 'popup-1', expected: '/preview', match: 'exact' },
      { type: 'closePage', page: 'popup-1' },
      { type: 'assertVisible', target: { strategy: 'role', role: 'heading', name: 'Zgłoszenia' } },
    ]);
    const result = await run(scenario);
    expect(result.error).toBeNull();
    expect(result.status).toBe('passed');
    expect(services.browser.getContext()!.pages()).toHaveLength(1);
  });

  it('elementy w ramce iframe', async () => {
    const frame = [{ strategy: 'css' as const, value: 'iframe[title="Formularz osadzony"]' }];
    const scenario = save('Ramka', [
      { type: 'navigate', url: '/frame' },
      { type: 'fill', target: { strategy: 'label', value: 'Nazwa klienta', frame }, value: 'W ramce' },
      { type: 'click', target: { strategy: 'testId', value: 'save-customer', frame } },
      { type: 'assertText', target: { strategy: 'css', value: '#result', frame }, expected: 'W ramce', match: 'contains' },
    ]);
    const result = await run(scenario);
    expect(result.error).toBeNull();
    expect(result.status).toBe('passed');
  });

  it('klawisze: Enter w polu i skrót bez celu', async () => {
    const scenario = save('Klawisze', [
      { type: 'navigate', url: '/customers/new' },
      { type: 'fill', target: { strategy: 'label', value: 'Szukaj' }, value: 'faktury' },
      { type: 'press', target: { strategy: 'label', value: 'Szukaj' }, key: 'Enter' },
      { type: 'assertText', target: { strategy: 'css', value: '#search-result' }, expected: 'Wyniki dla: faktury', match: 'exact' },
      { type: 'press', key: 'Tab' },
    ]);
    const result = await run(scenario);
    expect(result.error).toBeNull();
    expect(result.status).toBe('passed');
  });

  it('załączniki z katalogu plików środowiska', async () => {
    const filesDir = join(tmp, 'pliki');
    mkdirSync(filesDir);
    writeFileSync(join(filesDir, 'umowa.pdf'), 'PDF-TEST');
    const scenario = save(
      'Upload',
      [
        { type: 'navigate', url: '/customers/new' },
        { type: 'upload', target: { strategy: 'label', value: 'Załącznik' }, files: ['umowa.pdf'] },
        { type: 'assertText', target: { strategy: 'css', value: '#file-result' }, expected: 'umowa.pdf (8 B)', match: 'contains' },
      ],
      { filesDir },
    );
    const result = await run(scenario);
    expect(result.error).toBeNull();
    expect(result.status).toBe('passed');
  });

  it('kroki wyłączone są pomijane', async () => {
    const scenario = save('Wyłączony', [
      { type: 'navigate', url: '/customers' },
      { type: 'click', target: { strategy: 'testId', value: 'nie-istnieje' }, disabled: true },
      { type: 'assertVisible', target: { strategy: 'role', role: 'heading', name: 'Klienci' } },
    ]);
    const result = await run(scenario);
    expect(statuses(result)).toEqual(['passed', 'skipped', 'passed']);
    expect(result.status).toBe('passed');
  });
});

describe('Runner – oczekiwanie i zakres kroków', () => {
  it('stała pauza, oczekiwanie na adres i na załadowanie strony', async () => {
    const scenario = save('Oczekiwanie', [
      { type: 'navigate', url: '/async' },
      { type: 'click', target: { strategy: 'role', role: 'button', name: 'Załaduj dane' } },
      { type: 'wait', durationMs: 900 },
      // bez pauzy krótki limit nie wystarczyłby (dane pojawiają się po 0,7 s)
      { type: 'assertVisible', target: { strategy: 'testId', value: 'loaded' }, timeoutMs: 150 },
      { type: 'click', target: { strategy: 'role', role: 'button', name: 'Eksportuj' } },
      { type: 'waitForUrl', expected: 'saved=1', match: 'contains' },
      { type: 'waitForLoad', state: 'load' },
      { type: 'assertUrl', expected: '/customers?saved=1', match: 'exact' },
    ]);
    const result = await run(scenario);
    expect(result.error).toBeNull();
    expect(statuses(result)).toEqual(Array(8).fill('passed'));
    expect(result.steps[2]!.durationMs).toBeGreaterThanOrEqual(850);
  });

  it('oczekiwanie na adres: czytelny błąd po upływie limitu', async () => {
    const scenario = save('Zły adres', [
      { type: 'navigate', url: '/customers' },
      { type: 'waitForUrl', expected: '/nigdy', match: 'contains', timeoutMs: 300 },
    ]);
    const result = await run(scenario);
    expect(result.status).toBe('failed');
    expect(result.steps[1]!.message).toContain('Adres strony nie osiągnął oczekiwanej wartości');
  });

  it('szkic scenariusza z projektu: środowisko projektu, odtwarzanie od kroku i pojedynczy krok', async () => {
    const env = services.environments.save({ name: 'Projektowe', baseUrl: server.origin, filesDir: null });
    services.projects.assignEnvironment('projekt-1', env.id);
    const draft = createScenario({
      name: 'Szkic',
      steps: [
        { id: 's1', type: 'navigate', url: '/customers/new' },
        { id: 's2', type: 'click', target: { strategy: 'testId', value: 'nie-istnieje' } },
        { id: 's3', type: 'fill', target: { strategy: 'label', value: 'Nazwa klienta' }, value: 'Firma Zakres' },
        { id: 's4', type: 'assertValue', target: { strategy: 'label', value: 'Nazwa klienta' }, expected: 'Firma Zakres', match: 'exact' },
      ],
    });
    // Najpierw krok 1 (pojedynczy) – otwiera stronę w środowisku projektu.
    await services.startScenario({ scenario: draft, projectId: 'projekt-1', range: { from: 0, to: 0 } });
    let result = (await services.runner.waitForIdle())!;
    expect(statuses(result)).toEqual(['passed', 'skipped', 'skipped', 'skipped']);
    expect(result.steps[1]!.message).toBe('Poza zakresem odtwarzania.');
    expect(result.baseUrl).toBe(server.origin);

    // Od kroku 3 – pomija błędny krok 2 i działa na bieżącym stanie przeglądarki.
    await services.startScenario({ scenario: draft, projectId: 'projekt-1', range: { from: 2, to: 3 } });
    result = (await services.runner.waitForIdle())!;
    expect(result.status).toBe('passed');
    expect(statuses(result)).toEqual(['skipped', 'skipped', 'passed', 'passed']);
  });

  it('szkic niepoprawny albo zły zakres – błąd przed startem', async () => {
    const draft = createScenario({ name: 'Zły', steps: [{ id: 's1', type: 'click', target: { strategy: 'css', value: '' } }] });
    expect(() => services.startScenario({ scenario: draft, projectId: 'p', range: undefined })).toThrow(/błędy/);
    const ok = createScenario({ name: 'Ok', steps: [{ id: 's1', type: 'navigate', url: '/customers' }] });
    expect(() => services.startScenario({ scenario: ok, projectId: 'p', range: { from: 0, to: 5 } })).toThrow(/zakres/);
  });
});

describe('Runner – wykonanie innego scenariusza (krok „Wykonaj scenariusz”)', () => {
  const login = () =>
    createScenario({
      id: 'logowanie-abc123',
      name: 'Logowanie',
      steps: [
        { id: 'l1', type: 'navigate', url: '/login' },
        { id: 'l2', type: 'fill', target: { strategy: 'label', value: 'Użytkownik' }, value: 'jan' },
        { id: 'l3', type: 'fill', target: { strategy: 'label', value: 'Hasło' }, value: { secret: 'CRM_PASSWORD' } },
        { id: 'l4', type: 'click', target: { strategy: 'role', role: 'button', name: 'Zaloguj' }, disabled: true },
        { id: 'l5', type: 'click', target: { strategy: 'role', role: 'button', name: 'Zaloguj' } },
        { id: 'l6', type: 'waitForUrl', expected: '/customers', match: 'contains' },
      ],
    });

  beforeEach(() => {
    const env = services.environments.save({ name: 'Projektowe', baseUrl: server.origin, filesDir: null });
    services.projects.assignEnvironment('projekt-1', env.id);
  });

  it('wykonuje kroki wywołanego scenariusza (także zagnieżdżonego) na tej samej karcie; raport z krokami zagnieżdżonymi', async () => {
    const wrapper = createScenario({
      id: 'start-xyz789',
      name: 'Start',
      steps: [{ id: 'w1', type: 'runScenario', scenarioId: 'logowanie-abc123' }],
    });
    const main = createScenario({
      name: 'Klienci po zalogowaniu',
      steps: [
        { id: 'm1', type: 'runScenario', scenarioId: 'start-xyz789' },
        { id: 'm2', type: 'navigate', url: '/whoami' },
        { id: 'm3', type: 'assertText', target: { strategy: 'css', value: '#who' }, expected: 'SESSIONID', match: 'contains' },
      ],
    });

    // Brak sekretu używanego w wywołanym scenariuszu – błąd przed startem.
    await services.startScenario({ scenario: main, library: [wrapper, login()], projectId: 'projekt-1' });
    let result = (await services.runner.waitForIdle())!;
    expect(result.status).toBe('error');
    expect(result.error).toContain('CRM_PASSWORD');

    services.secrets.set('CRM_PASSWORD', 'tajne-haslo-crm');
    await services.startScenario({ scenario: main, library: [wrapper, login()], projectId: 'projekt-1' });
    result = (await services.runner.waitForIdle())!;
    expect(result.error).toBeNull();
    expect(result.status).toBe('passed');
    expect(result.steps[0]!.description).toBe('Wykonaj scenariusz „Start”');
    const children = result.steps[0]!.children!;
    expect(children.map((c) => [c.path, c.status])).toEqual([
      ['1.1', 'passed'],
      ['1.1.1', 'passed'],
      ['1.1.2', 'passed'],
      ['1.1.3', 'passed'],
      ['1.1.4', 'skipped'],
      ['1.1.5', 'passed'],
      ['1.1.6', 'passed'],
    ]);
    expect(children[0]!.description).toBe('Wykonaj scenariusz „Logowanie”');

    // Raport w bazie zachowuje kroki zagnieżdżone i nie zawiera sekretu.
    const stored = services.runs.get(result.id);
    expect(stored.steps[0]!.children).toHaveLength(7);
    expect(stored.steps[1]!.children).toBeUndefined();
    expect(JSON.stringify(stored)).not.toContain('tajne-haslo-crm');
  });

  it('błąd w wywołanym scenariuszu: numer kroku i nazwa scenariusza, zrzut ekranu, reszta niewykonana', async () => {
    const broken = createScenario({
      id: 'zepsuty-abc123',
      name: 'Zepsuty',
      steps: [
        { id: 'z1', type: 'navigate', url: '/customers' },
        { id: 'z2', type: 'click', target: { strategy: 'testId', value: 'nie-istnieje' }, timeoutMs: 300 },
        { id: 'z3', type: 'navigate', url: '/help' },
      ],
    });
    const main = createScenario({
      name: 'Główny',
      steps: [
        { id: 'm1', type: 'runScenario', scenarioId: 'zepsuty-abc123' },
        { id: 'm2', type: 'navigate', url: '/help' },
      ],
    });
    await services.startScenario({ scenario: main, library: [broken], projectId: 'projekt-1' });
    const result = (await services.runner.waitForIdle())!;
    expect(result.status).toBe('failed');
    expect(statuses(result)).toEqual(['failed', 'notRun']);
    expect(result.error).toMatch(/^Krok 1\.2 \(scenariusz „Zepsuty”\): /);
    expect(result.steps[0]!.screenshot).toBe('step-001.png');
    expect(result.steps[0]!.children!.map((c) => c.status)).toEqual(['passed', 'failed', 'notRun']);
    expect(result.steps[0]!.children![1]!.message).not.toContain('Krok');
  });

  it('brakujący scenariusz albo pętla wywołań – błąd przed startem', async () => {
    const a = createScenario({ id: 'a-abc123', name: 'A', steps: [{ id: 'a1', type: 'runScenario', scenarioId: 'b-abc123' }] });
    const b = createScenario({ id: 'b-abc123', name: 'B', steps: [{ id: 'b1', type: 'runScenario', scenarioId: 'a-abc123' }] });
    await services.startScenario({ scenario: a, library: [b], projectId: 'projekt-1' });
    let result = (await services.runner.waitForIdle())!;
    expect(result.status).toBe('error');
    expect(result.error).toContain('Krok 1.1: wywołanie scenariusza „A” tworzy pętlę.');

    await services.startScenario({ scenario: a, library: [], projectId: 'projekt-1' });
    result = (await services.runner.waitForIdle())!;
    expect(result.error).toContain('Krok 1: scenariusz „b-abc123” nie istnieje w projekcie.');
  });

  it('niepoprawny wywoływany scenariusz – błąd przed startem', () => {
    const bad = { ...login(), steps: [{ id: 'x', type: 'click', target: { strategy: 'css', value: '' } }] };
    const main = createScenario({ name: 'M', steps: [{ id: 'm1', type: 'runScenario', scenarioId: 'logowanie-abc123' }] });
    expect(() => services.startScenario({ scenario: main, library: [bad], projectId: 'projekt-1' })).toThrow(/Wykonywany scenariusz „Logowanie”/);
  });
});

describe('Runner – błędy i raporty', () => {
  it('nieudana asercja: komunikat po polsku, zrzut ekranu, pozostałe kroki niewykonane', async () => {
    const scenario = save('Błąd', [
      { type: 'navigate', url: '/customers' },
      { type: 'assertText', target: { strategy: 'role', role: 'heading' }, expected: 'Dostawcy', match: 'exact', timeoutMs: 500 },
      { type: 'click', target: { strategy: 'role', role: 'link', name: 'Dodaj klienta' } },
    ]);
    const result = await run(scenario);
    expect(result.status).toBe('failed');
    expect(statuses(result)).toEqual(['passed', 'failed', 'notRun']);
    const failed = result.steps[1]!;
    expect(failed.message).toBe('Oczekiwano tekstu równego „Dostawcy”, a element ma tekst „Klienci”.');
    expect(failed.screenshot).toBe('step-002.png');
    expect(result.error).toContain('Krok 2:');

    const dataUrl = services.runner.screenshot(result.id, 'step-002.png');
    expect(dataUrl).toMatch(/^data:image\/png;base64,iVBOR/);
    expect(services.runs.list({ scenarioId: scenario.id })[0]).toMatchObject({ status: 'failed', failedStep: 1 });
  });

  it('niejednoznaczny selektor jest błędem (bez zgadywania)', async () => {
    const scenario = save('Niejednoznaczny', [
      { type: 'navigate', url: '/customers' },
      { type: 'click', target: { strategy: 'role', role: 'button', name: 'Edytuj' } },
    ]);
    const result = await run(scenario);
    expect(result.steps[1]!.message).toBe('Selektor wskazuje 2 elementy zamiast jednego. Popraw selektor w edytorze (np. wskaż element ponownie).');
  });

  it('brak elementu – czytelny komunikat po upływie limitu kroku', async () => {
    const scenario = save('Brak', [
      { type: 'navigate', url: '/customers' },
      { type: 'click', target: { strategy: 'testId', value: 'nie-ma' }, timeoutMs: 400 },
    ]);
    const result = await run(scenario);
    expect(result.steps[1]!.message).toBe('Nie znaleziono elementu w ciągu 0.4 s.');
  });

  it('selektor zapasowy: użyty, gdy główny nie działa – z ostrzeżeniem', async () => {
    const scenario = save('Zapasowy', [
      { type: 'navigate', url: '/customers/new' },
      {
        type: 'fill',
        target: {
          strategy: 'testId',
          value: 'stary-identyfikator',
          alternatives: [
            { strategy: 'css', value: 'input' }, // niejednoznaczny – pominięty
            { strategy: 'label', value: 'Nazwa klienta' },
          ],
        },
        value: 'Delta',
      },
      { type: 'assertValue', target: { strategy: 'css', value: '#name' }, expected: 'Delta', match: 'exact' },
    ]);
    const result = await run(scenario);
    expect(result.status).toBe('passed');
    expect(result.steps[1]!.warnings[0]).toMatch(/Główny selektor \(element \[data-testid=stary-identyfikator\]\) nie znalazł elementu – użyto selektora zapasowego: pole „Nazwa klienta”/);
  });

  it('sekrety: brak = błąd przed startem; wartość nie trafia do raportu', async () => {
    const scenario = save('Sekret', [
      { type: 'navigate', url: '/customers/new' },
      { type: 'fill', target: { strategy: 'label', value: 'Hasło API' }, value: { secret: 'API_PASSWORD' } },
      { type: 'assertValue', target: { strategy: 'label', value: 'Hasło API' }, expected: { secret: 'API_PASSWORD' }, match: 'exact' },
      { type: 'assertValue', target: { strategy: 'label', value: 'Hasło API' }, expected: { secret: 'OTHER_SECRET' }, match: 'exact', timeoutMs: 300 },
    ]);
    const missing = await run(scenario);
    expect(missing.status).toBe('error');
    expect(missing.error).toContain('API_PASSWORD, OTHER_SECRET');
    expect(statuses(missing).every((s) => s === 'notRun')).toBe(true);

    services.secrets.set('API_PASSWORD', 'tajne-haslo-123');
    services.secrets.set('OTHER_SECRET', 'inne-haslo');
    const result = await run(scenario);
    expect(statuses(result)).toEqual(['passed', 'passed', 'passed', 'failed']);
    expect(result.steps[3]!.message).toBe('Wartość pola nie odpowiada sekretowi OTHER_SECRET.');
    expect(JSON.stringify(services.runs.get(result.id))).not.toContain('tajne-haslo-123');
  });

  it('adresy względne bez środowiska i bez adresu z nagrania – błąd konfiguracji', async () => {
    const scenario = save('Bez środowiska', [{ type: 'navigate', url: '/customers' }], { env: false });
    const result = await run(scenario);
    expect(result.status).toBe('error');
    expect(result.error).toContain('przypisz scenariuszowi środowisko');
  });

  it('bez środowiska: używa adresu, na którym nagrano scenariusz', async () => {
    const scenario = save('Adres z nagrania', [
      { type: 'navigate', url: '/customers' },
      { type: 'assertUrl', expected: '/customers', match: 'exact' },
    ], { env: false, baseUrl: server.origin });
    const result = await run(scenario);
    expect(result.error).toBeNull();
    expect(result).toMatchObject({ status: 'passed', environmentName: 'adres z nagrania', baseUrl: server.origin });
  });

  it('STOP przerywa krok w toku', async () => {
    const scenario = save('Długi', [
      { type: 'navigate', url: '/customers' },
      { type: 'waitFor', target: { strategy: 'testId', value: 'nigdy' }, state: 'visible', timeoutMs: 60_000 },
      { type: 'click', target: { strategy: 'role', role: 'link', name: 'Dodaj klienta' } },
    ]);
    const statusesSeen: string[] = [];
    services.runner.onChange((s) => statusesSeen.push(s.state));
    await services.startRun(scenario.id);
    // czekamy, aż krok 2 się rozpocznie
    await new Promise<void>((resolve) => {
      const off = services.runner.onChange((s) => {
        if (s.currentIndex === 1 && s.run?.steps[1]?.status === 'running') {
          off();
          resolve();
        }
      });
    });
    const stoppedAt = Date.now();
    services.runner.stop();
    const result = (await services.runner.waitForIdle())!;
    expect(Date.now() - stoppedAt).toBeLessThan(2000);
    expect(result.status).toBe('aborted');
    expect(statuses(result)).toEqual(['passed', 'notRun', 'notRun']);
    expect(statusesSeen).toContain('stopping');
    expect(services.runner.getStatus().state).toBe('idle');
  });

  it('jeden przebieg naraz; nagrywanie zablokowane w trakcie odtwarzania', async () => {
    const scenario = save('Równoległy', [
      { type: 'navigate', url: '/customers' },
      { type: 'waitFor', target: { strategy: 'testId', value: 'nigdy' }, state: 'visible', timeoutMs: 60_000 },
    ]);
    await services.startRun(scenario.id);
    await expect(services.startRun(scenario.id)).rejects.toMatchObject({ code: 'RUNNER_BUSY' });
    expect(() => services.assertNotRunning()).toThrow(/Trwa odtwarzanie/);
    services.runner.stop();
    await services.runner.waitForIdle();
    expect(() => services.assertNotRunning()).not.toThrow();
  });

  it('usuwanie raportu usuwa zrzuty; ścieżki spoza katalogu raportów są odrzucane', async () => {
    const scenario = save('Do usunięcia', [
      { type: 'navigate', url: '/customers' },
      { type: 'assertVisible', target: { strategy: 'testId', value: 'brak' }, timeoutMs: 200 },
    ]);
    const result = await run(scenario);
    const dir = services.runner.reportDir(result.id);
    expect(existsSync(join(dir, 'step-002.png'))).toBe(true);
    expect(() => services.runner.screenshot(result.id, '../data.db')).toThrow(/Niepoprawna nazwa/);
    expect(() => services.runner.screenshot('run-../../x', 'step-001.png')).toThrow();
    expect(services.runner.deleteRun(result.id)).toBe(true);
    expect(existsSync(dir)).toBe(false);
    expect(() => services.runs.get(result.id)).toThrow(/Nie znaleziono raportu/);
  });
});

describe('Nagranie → odtworzenie', () => {
  it('scenariusz nagrany w przeglądarce odtwarza się poprawnie (formularz, ukryty checkbox, ramka, popup)', async () => {
    services.environments.save({ name: 'Lokalny', baseUrl: server.origin });
    await services.browser.navigate(`${server.origin}/customers/new`);
    const page = services.browser.getActivePage()!;
    await services.recording.start(page);

    await page.getByLabel('Nazwa klienta').fill('Nagrana firma');
    await page.getByRole('combobox', { name: 'Typ klienta' }).focus();
    await page.keyboard.type('O'); // „Osoba prywatna”
    await page.getByText('Klient VIP').click();
    await page.getByRole('radio', { name: 'Karta' }).check();
    await page.getByTestId('save-customer').click();
    await expect.poll(() => page.locator('#result').innerText()).toContain('Nagrana firma');

    await services.browser.navigate(`${server.origin}/frame`);
    const frame = page.frameLocator('iframe[title="Formularz osadzony"]');
    await frame.getByLabel('Nazwa klienta').fill('Ramka');
    await frame.getByTestId('save-customer').click();
    await expect.poll(() => frame.locator('#result').innerText()).toContain('Ramka');

    await services.browser.navigate(`${server.origin}/tickets`);
    const popupPromise = page.waitForEvent('popup');
    await page.getByRole('button', { name: 'Otwórz podgląd' }).click();
    const popup = await popupPromise;
    await popup.waitForLoadState();
    await popup.getByRole('button', { name: 'Zatwierdź' }).click();
    await expect.poll(() => popup.locator('#st').innerText()).toBe('Zatwierdzono');
    await new Promise((r) => setTimeout(r, 150));
    await services.recording.settle();
    await services.recording.stop();

    const scenario = services.createScenario({ name: 'Nagrany', fromRecording: true });
    // środowisko o adresie nagrania przypisane automatycznie
    expect(services.environments.environmentFor(scenario.id)?.name).toBe('Lokalny');
    const types = scenario.steps.map((s) => s.type);
    expect(types).toEqual(['navigate', 'fill', 'select', 'check', 'check', 'click', 'navigate', 'fill', 'click', 'navigate', 'click', 'click']);

    // dopisujemy asercje końcowe jak w edytorze
    const withAsserts = services.saveScenario({
      ...scenario,
      steps: [
        ...scenario.steps,
        { id: 'a1', type: 'assertText', page: 'popup-1', target: { strategy: 'css', value: '#st' }, expected: 'Zatwierdzono', match: 'exact' },
      ],
    });

    const result = await run(withAsserts);
    expect(result.error).toBeNull();
    expect(result.status).toBe('passed');
    expect(result.steps.every((s) => s.warnings.length === 0)).toBe(true);
  });

  it('shadow DOM (Web Components) i edytor contenteditable', async () => {
    services.environments.save({ name: 'Lokalny', baseUrl: server.origin });
    await services.browser.navigate(`${server.origin}/widgets`);
    const page = services.browser.getActivePage()!;
    await services.recording.start(page);
    await page.getByLabel('E-mail kontaktowy').fill('jan@example.com');
    await page.getByRole('button', { name: 'Potwierdź' }).click();
    await expect.poll(() => page.locator('customer-card .state').innerText()).toBe('Potwierdzono: jan@example.com');
    await page.getByRole('textbox', { name: 'Notatka' }).click();
    await page.keyboard.type('Ala ma kota');
    await page.getByRole('heading', { name: 'Widżety' }).click();
    await new Promise((r) => setTimeout(r, 150));
    await services.recording.settle();
    const { steps } = await services.recording.stop();

    expect(steps.map((s) => s.type)).toEqual(['navigate', 'fill', 'click', 'fill', 'click']);
    expect(steps[1]).toMatchObject({ target: { strategy: 'role', role: 'textbox', name: 'E-mail kontaktowy' }, value: 'jan@example.com' });
    expect(steps[3]).toMatchObject({ target: { strategy: 'role', role: 'textbox', name: 'Notatka' }, value: 'Ala ma kota' });

    const scenario = services.createScenario({ name: 'Widżety', fromRecording: true });
    const withAsserts = services.saveScenario({
      ...scenario,
      steps: [
        ...scenario.steps,
        { id: 'a1', type: 'assertText', target: { strategy: 'css', value: 'customer-card .state' }, expected: 'Potwierdzono: jan@example.com', match: 'exact' },
        { id: 'a2', type: 'assertText', target: { strategy: 'css', value: '#preview' }, expected: 'Podgląd: Ala ma kota', match: 'exact' },
      ],
    });
    const result = await run(withAsserts);
    expect(result.error).toBeNull();
    expect(result.status).toBe('passed');
  });
});
