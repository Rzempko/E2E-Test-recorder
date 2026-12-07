import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page } from 'playwright';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AppServices } from '../../src/main/AppServices';
import { configPaths } from '../../src/main/ConfigLocation';
import { plainCodec } from '../../src/main/SessionManager';
import { startCrmApp } from '../fixtures/crmApp';
import type { TestServer } from '../fixtures/server';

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
  tmp = mkdtempSync(join(tmpdir(), 'tr-svc-'));
  services = new AppServices({ paths: configPaths(tmp), codec: plainCodec, headless: true });
});
afterEach(async () => {
  await services.dispose();
  rmSync(tmp, { recursive: true, force: true });
});

async function open(path: string): Promise<Page> {
  await services.browser.navigate(`${server.origin}${path}`);
  return services.browser.getActivePage()!;
}

/** Czeka, aż tryb wskazywania zainstaluje się w ramkach (baner w stronie). */
async function waitForPickMode(page: Page) {
  await page.locator('[data-tr-overlay]').first().waitFor({ state: 'attached' });
}

describe('Wskaż element', () => {
  it('zwraca zweryfikowany selektor i dane elementu; kliknięcie nie trafia do aplikacji', async () => {
    const page = await open('/customers');
    const picked = services.picker.pick(page);
    await waitForPickMode(page);
    await page.locator('#btn-48213').hover();
    await page.mouse.click(...(await center(page, '#btn-48213')));
    const result = await picked;
    expect(result.target).toMatchObject({ strategy: expect.stringMatching(/css|xpath/) });
    expect(result.warnings.map((w) => w.code)).toContain('weakSelector');
    // kliknięcie zostało zablokowane – licznik się nie zmienił
    expect(await page.locator('#counter').innerText()).toBe('0');
    // nakładka usunięta
    expect(await page.locator('[data-tr-overlay]').count()).toBe(0);
  });

  it('wartość i stan pola (do asercji)', async () => {
    const page = await open('/customers/new');
    await page.locator('#name').fill('Omega');
    const picked = services.picker.pick(page);
    await waitForPickMode(page);
    await page.mouse.click(...(await center(page, '#name')));
    const result = await picked;
    expect(result).toMatchObject({ value: 'Omega', target: { strategy: 'role', role: 'textbox', name: 'Nazwa klienta' } });
  });

  it('Esc anuluje', async () => {
    const page = await open('/customers');
    const picked = services.picker.pick(page);
    await waitForPickMode(page);
    await page.keyboard.press('Escape');
    await expect(picked).rejects.toMatchObject({ code: 'PICKER_CANCELLED' });
  });

  it('anulowanie z panelu', async () => {
    const page = await open('/customers');
    const picked = services.picker.pick(page);
    await waitForPickMode(page);
    await services.picker.cancel();
    await expect(picked).rejects.toMatchObject({ code: 'PICKER_CANCELLED' });
    expect(await page.locator('[data-tr-overlay]').count()).toBe(0);
  });

  it('element w iframe', async () => {
    const page = await open('/frame');
    await page.frameLocator('iframe').locator('#name').waitFor();
    const picked = services.picker.pick(page);
    await page.frameLocator('iframe').locator('[data-tr-overlay]').first().waitFor({ state: 'attached' });
    const box = await page.frameLocator('iframe').getByTestId('save-customer').boundingBox();
    await page.mouse.click(box!.x + box!.width / 2, box!.y + box!.height / 2);
    const result = await picked;
    expect(result.target).toMatchObject({ strategy: 'testId', value: 'save-customer', frame: [expect.any(Object)] });
  });

  it('test selektora: liczba dopasowań', async () => {
    const page = await open('/customers');
    expect(await services.picker.test(page, { strategy: 'role', role: 'button', name: 'Edytuj' })).toEqual({ count: 2 });
    expect(await services.picker.test(page, { strategy: 'text', value: 'Nie ma takiego' })).toEqual({ count: 0 });
  });
});

describe('Scenariusz z nagrania', () => {
  it('tworzy scenariusz, dopisuje kolejne nagranie', async () => {
    const page = await open('/customers/new');
    await services.recording.start(page);
    await page.locator('#name').fill('Sigma');
    await new Promise((r) => setTimeout(r, 100));
    await services.recording.stop();
    const scenario = services.createScenario({ name: 'Nowy klient', fromRecording: true });
    expect(scenario.baseUrl).toBe(server.origin);
    expect(scenario.steps.map((s) => s.type)).toEqual(['navigate', 'fill']);
    expect(services.scenarios.get(scenario.id)).toEqual(scenario);

    await services.recording.start(page);
    await page.getByText('Aktywny').click();
    await new Promise((r) => setTimeout(r, 100));
    await services.recording.stop();
    const appended = services.appendRecording(scenario.id);
    expect(appended.steps.map((s) => s.type)).toEqual(['navigate', 'fill', 'navigate', 'check']);
    expect(new Set(appended.steps.map((s) => s.id)).size).toBe(4);
  });

  it('podczas nagrywania nie można utworzyć scenariusza', async () => {
    const page = await open('/customers');
    await services.recording.start(page);
    expect(() => services.createScenario({ name: 'X', fromRecording: true })).toThrow(/zatrzymaj nagrywanie/);
    await services.recording.stop();
  });
});

async function center(page: Page, selector: string): Promise<[number, number]> {
  const box = await page.locator(selector).boundingBox();
  return [box!.x + box!.width / 2, box!.y + box!.height / 2];
}
