import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page } from 'playwright';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { BrowserManager } from '../../src/main/BrowserManager';
import { RecordingSession } from '../../src/engine/RecordingSession';
import type { RecordedStep } from '../../src/shared/recording';
import { ScenarioSchema, type Step } from '../../src/shared/scenario.schema';
import { startCrmApp } from '../fixtures/crmApp';
import type { TestServer } from '../fixtures/server';

let server: TestServer;
let tmp: string;
let browser: BrowserManager;
let session: RecordingSession;

beforeAll(async () => {
  server = await startCrmApp();
});

afterAll(async () => {
  await server.close();
});

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'tr-rec-'));
  session = new RecordingSession();
  browser = new BrowserManager({ profileDir: join(tmp, 'browser-profile'), headless: true, hooks: [session] });
  browser.onUserNavigation((page, url) => session.userNavigated(page, url));
});

afterEach(async () => {
  await browser.close();
  rmSync(tmp, { recursive: true, force: true });
});

async function startAt(path: string): Promise<Page> {
  await browser.navigate(`${server.origin}${path}`);
  const page = browser.getActivePage()!;
  await session.start(page);
  return page;
}

async function finish(): Promise<{ steps: Step[]; recorded: RecordedStep[] }> {
  // daj przeglądarce czas na wysłanie ostatnich zdarzeń
  await new Promise((r) => setTimeout(r, 150));
  await session.settle();
  const { status, steps } = await session.stop();
  return { steps, recorded: status.steps };
}

/** Kroki bez losowych identyfikatorów – czytelne porównania. */
function shape(steps: Step[]) {
  return steps.map(({ id: _id, ...rest }) => rest);
}

describe('Recorder – nagrywanie', () => {
  it('pierwszy krok to nawigacja do bieżącej strony (adres względny)', async () => {
    await startAt('/customers');
    const { steps } = await finish();
    expect(shape(steps)).toEqual([{ type: 'navigate', url: '/customers' }]);
  });

  it('nagrywa kliknięcie w link z selektorem rola+nazwa; nawigacja po kliknięciu nie jest krokiem', async () => {
    const page = await startAt('/customers');
    await page.getByText('Dodaj klienta').click();
    await page.waitForURL('**/customers/new');
    const { steps } = await finish();
    expect(shape(steps)).toEqual([
      { type: 'navigate', url: '/customers' },
      { type: 'click', target: expect.objectContaining({ strategy: 'role', role: 'link', name: 'Dodaj klienta', exact: true }) },
    ]);
  });

  it('pisanie znak po znaku daje JEDEN krok fill z wartością końcową', async () => {
    const page = await startAt('/customers/new');
    await page.locator('#name').click();
    await page.locator('#name').pressSequentially('Testowa firma', { delay: 5 });
    await page.keyboard.press('Backspace');
    await page.keyboard.type('A');
    await page.locator('[name=postal]').click();
    const { steps } = await finish();
    const fills = steps.filter((s) => s.type === 'fill');
    expect(fills).toHaveLength(1);
    expect(fills[0]).toMatchObject({
      type: 'fill',
      value: 'Testowa firmA',
      target: { strategy: 'role', role: 'textbox', name: 'Nazwa klienta' },
    });
    // kliknięcia w pola tekstowe nie są krokami
    expect(steps.filter((s) => s.type === 'click')).toHaveLength(0);
  });

  it('nagrywa pełny formularz: fill, select, check, radio, textarea, upload, submit', async () => {
    const page = await startAt('/customers/new');
    await page.locator('#name').fill('Gamma sp. j.');
    await page.locator('[name=postal]').fill('00-950');
    // wpisanie litery na sfokusowanym <select> daje zaufane zdarzenie change (jak u użytkownika)
    await page.locator('select[name=type]').focus();
    await page.keyboard.type('F');
    await page.getByText('Aktywny').click();
    await page.getByText('Klient VIP').click();
    await page.getByText('Przelew').click();
    await page.locator('#notes').fill('Linia 1\nLinia 2');
    const file = join(tmp, 'umowa.pdf');
    writeFileSync(file, '%PDF-1.4 test');
    await page.locator('#file').setInputFiles(file);
    await page.getByTestId('save-customer').click();
    await expect.poll(() => page.locator('#result').innerText()).toContain('Zapisano pomyślnie');

    const { steps, recorded } = await finish();
    expect(shape(steps)).toEqual([
      { type: 'navigate', url: '/customers/new' },
      { type: 'fill', target: expect.objectContaining({ strategy: 'role', role: 'textbox', name: 'Nazwa klienta' }), value: 'Gamma sp. j.' },
      { type: 'fill', target: expect.objectContaining({ strategy: 'role', role: 'textbox', name: 'Kod pocztowy' }), value: '00-950' },
      { type: 'select', target: expect.objectContaining({ strategy: 'role', role: 'combobox' }), options: [{ value: 'b2b', label: 'Firma' }] },
      { type: 'check', target: expect.objectContaining({ strategy: 'role', role: 'checkbox', name: 'Aktywny' }) },
      // ukryty checkbox – celem jest widoczna etykieta
      { type: 'check', target: expect.objectContaining({ strategy: 'text', value: 'Klient VIP' }) },
      { type: 'check', target: expect.objectContaining({ strategy: 'role', role: 'radio', name: 'Przelew' }) },
      { type: 'fill', target: expect.objectContaining({ strategy: 'role', role: 'textbox', name: 'Uwagi' }), value: 'Linia 1\nLinia 2' },
      { type: 'upload', target: expect.objectContaining({ strategy: 'label', value: 'Załącznik' }), files: ['umowa.pdf'] },
      { type: 'click', target: expect.objectContaining({ strategy: 'testId', value: 'save-customer' }) },
    ]);
    const upload = recorded.find((r) => r.step.type === 'upload')!;
    expect(upload.warnings.map((w) => w.code)).toContain('uploadFiles');

    // kroki tworzą poprawny scenariusz
    const scenario = {
      format: 'test-recorder-scenario',
      version: 1,
      id: 'nagranie',
      name: 'Nagranie',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      steps,
    };
    expect(ScenarioSchema.safeParse(scenario).success).toBe(true);
  });

  it('hasło nie trafia do scenariusza – zastępuje je odwołanie do sekretu', async () => {
    const page = await startAt('/customers/new');
    await page.locator('#apikey').fill('Super$ekret123');
    await page.locator('#name').click();
    const { steps, recorded } = await finish();
    const json = JSON.stringify(steps);
    expect(json).not.toContain('Super$ekret123');
    const fill = steps.find((s) => s.type === 'fill')!;
    expect(fill).toMatchObject({ value: { secret: 'APIPASSWORD' } });
    expect(recorded.find((r) => r.step.type === 'fill')!.warnings.map((w) => w.code)).toContain('sensitiveValue');
  });

  it('ponowna zmiana checkboxa zastępuje poprzedni krok', async () => {
    const page = await startAt('/customers/new');
    await page.getByText('Aktywny').click();
    await page.getByText('Aktywny').click();
    await page.getByText('Aktywny').click();
    const { steps } = await finish();
    expect(shape(steps).filter((s) => s.type === 'check' || s.type === 'uncheck')).toEqual([
      { type: 'check', target: expect.objectContaining({ name: 'Aktywny' }) },
    ]);
  });

  it('Enter w polu wyszukiwania: fill + press Enter', async () => {
    const page = await startAt('/customers/new');
    await page.locator('#search').fill('Alfa');
    await page.locator('#search').press('Enter');
    await expect.poll(() => page.locator('#search-result').innerText()).toBe('Wyniki dla: Alfa');
    // Enter wywołał też niejawne wysłanie formularza (kliknięcie „Zapisz” wygenerowane przez przeglądarkę)
    await expect.poll(() => page.locator('#result').innerText()).toContain('Błąd');
    const { steps } = await finish();
    expect(shape(steps).slice(1)).toEqual([
      { type: 'fill', target: expect.objectContaining({ strategy: 'role', role: 'searchbox', name: 'Szukaj' }), value: 'Alfa' },
      { type: 'press', target: expect.objectContaining({ strategy: 'role', role: 'searchbox' }), key: 'Enter' },
    ]);
  });

  it('niejednoznaczne przyciski: wybierany jest unikalny selektor (nie „Edytuj”)', async () => {
    const page = await startAt('/customers');
    await page.locator('button.edit').nth(1).click();
    const { steps } = await finish();
    const click = steps.find((s) => s.type === 'click');
    expect(click).toBeDefined();
    const target = (click as Extract<Step, { type: 'click' }>).target;
    // „Edytuj” występuje dwa razy – nie może być wybrany jako selektor
    expect(target).not.toMatchObject({ strategy: 'role', name: 'Edytuj' });
    // wybrany selektor wskazuje dokładnie drugi przycisk
    const { targetLocator } = await import('../../src/engine/SelectorEngine');
    const locator = targetLocator(page, target);
    expect(await locator.count()).toBe(1);
    await locator.click();
    await expect.poll(() => page.title()).toBe('Edycja: Beta S.A.');
  });

  it('element bez stabilnych atrybutów: selektor CSS/XPath z ostrzeżeniem', async () => {
    const page = await startAt('/customers');
    await page.locator('#btn-48213').click();
    const { recorded } = await finish();
    const click = recorded.find((r) => r.step.type === 'click')!;
    const target = (click.step as Extract<Step, { type: 'click' }>).target;
    // dynamiczne id i klasa CSS-in-JS są pomijane
    expect(JSON.stringify(target)).not.toContain('48213');
    expect(JSON.stringify(target)).not.toContain('css-1x2y3z');
    expect(click.warnings.map((w) => w.code)).toContain('weakSelector');
  });

  it('dwuklik zastępuje dwa kliknięcia', async () => {
    const page = await startAt('/customers');
    await page.locator('h1').dblclick();
    const { steps } = await finish();
    expect(shape(steps).slice(1)).toEqual([
      { type: 'click', clickCount: 2, target: expect.objectContaining({ strategy: 'role', role: 'heading', name: 'Klienci' }) },
    ]);
  });

  it('nowe okno otwarte kliknięciem: opensPage i kroki z aliasem karty', async () => {
    const page = await startAt('/tickets');
    const popupPromise = page.waitForEvent('popup');
    await page.getByRole('button', { name: 'Otwórz podgląd' }).click();
    const popup = await popupPromise;
    await popup.waitForLoadState();
    await popup.getByRole('button', { name: 'Zatwierdź' }).click();
    await expect.poll(() => popup.locator('#st').innerText()).toBe('Zatwierdzono');
    await session.settle();
    await popup.close();
    const { steps } = await finish();
    expect(shape(steps)).toEqual([
      { type: 'navigate', url: '/tickets' },
      { type: 'click', target: expect.objectContaining({ name: 'Otwórz podgląd' }), opensPage: 'popup-1' },
      { type: 'click', target: expect.objectContaining({ name: 'Zatwierdź' }), page: 'popup-1' },
      { type: 'closePage', page: 'popup-1' },
    ]);
  });

  it('elementy w iframe: ścieżka ramek w celu', async () => {
    const page = await startAt('/frame');
    const frame = page.frameLocator('iframe');
    await frame.locator('#name').fill('Delta');
    await frame.getByTestId('save-customer').click();
    const { steps } = await finish();
    expect(shape(steps).slice(1)).toEqual([
      {
        type: 'fill',
        value: 'Delta',
        target: expect.objectContaining({
          strategy: 'role',
          name: 'Nazwa klienta',
          frame: [expect.objectContaining({ strategy: 'attribute', name: 'title', value: 'Formularz osadzony' })],
        }),
      },
      { type: 'click', target: expect.objectContaining({ strategy: 'testId', frame: expect.any(Array) }) },
    ]);
  });

  it('nawigacja z paska adresu aplikacji jest krokiem navigate', async () => {
    await startAt('/customers');
    await browser.navigate(`${server.origin}/tickets`);
    await browser.navigate('https://example.invalid/'.replace('https://example.invalid', server.origin) + 'help');
    const { steps } = await finish();
    expect(shape(steps)).toEqual([
      { type: 'navigate', url: '/customers' },
      { type: 'navigate', url: '/tickets' },
      { type: 'navigate', url: '/help' },
    ]);
  });

  it('pauza i wznowienie', async () => {
    const page = await startAt('/customers/new');
    await page.locator('#name').fill('Przed pauzą');
    await session.pause();
    await page.locator('[name=postal]').fill('11-111');
    await page.getByText('Aktywny').click();
    await new Promise((r) => setTimeout(r, 100));
    await session.resume();
    await page.locator('#notes').fill('Po pauzie');
    const { steps } = await finish();
    expect(shape(steps).map((s) => (s.type === 'fill' ? s.value : s.type))).toEqual(['navigate', 'Przed pauzą', 'Po pauzie']);
  });

  it('zdarzenia programowe (isTrusted=false) są ignorowane', async () => {
    const page = await startAt('/customers');
    await page.evaluate(() => {
      (document.querySelector('button.edit') as HTMLButtonElement).click();
      document.body.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    const { steps } = await finish();
    expect(shape(steps)).toEqual([{ type: 'navigate', url: '/customers' }]);
  });

  it('fałszywe zdarzenia wysłane przez stronę do bindingu są walidowane', async () => {
    const page = await startAt('/customers');
    await page.evaluate(async () => {
      const binding = (window as unknown as Record<string, (p: unknown) => Promise<unknown>>)['__trRecorderEvent']!;
      await binding({ kind: 'rm -rf', key: 1 }).catch(() => undefined);
      await binding('nie obiekt').catch(() => undefined);
    });
    const { steps } = await finish();
    expect(shape(steps)).toEqual([{ type: 'navigate', url: '/customers' }]);
  });

  it('zatrzymane nagrywanie nie zapisuje kroków', async () => {
    const page = await startAt('/customers');
    await finish();
    await page.getByText('Dodaj klienta').click();
    await session.settle();
    expect(session.recorder.getSteps()).toHaveLength(1);
  });
});
