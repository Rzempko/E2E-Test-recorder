import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startCrmApp } from '../fixtures/crmApp';
import type { TestServer } from '../fixtures/server';
import { launchApp, menuClick, root, stubDialogs, treeSteps, windowShot } from './helpers';

/**
 * Nagrywanie przez prawdziwy interfejs: ● (Nagrywaj) w przyborniku → operacje
 * w przeglądarce osadzonej (CDP) → kroki na żywo w drzewku projektu → ■ (Zatrzymaj nagrywanie)
 * → kroki w scenariuszu; narzędzia 🔍 Weryfikacja i ⏱ Oczekiwanie; zapis
 * projektu do pliku i otwarcie go po restarcie.
 */

let server: TestServer;
let tmp: string;
const shots = join(root, 'test-results', 'screens');

beforeAll(async () => {
  server = await startCrmApp();
  tmp = mkdtempSync(join(tmpdir(), 'tr-e2e-rec-'));
  mkdirSync(shots, { recursive: true });
});

afterAll(async () => {
  await server?.close();
  rmSync(tmp, { recursive: true, force: true });
});

describe('Nagrywanie i narzędzia (smoke)', () => {
  it('REC → kroki w drzewku → weryfikacja (lupka) → oczekiwanie → zapis projektu → restart', async () => {
    const configDir = join(tmp, 'config');
    const projectPath = join(tmp, 'projekty', 'crm.trproj');
    let r = await launchApp(configDir);
    try {
      const { ui } = r;
      // pusty, nowy projekt: trzy kolumny
      await ui.locator('.tree-project').waitFor();
      expect(await ui.locator('.props-panel').innerText()).toContain('Projekt');

      await ui.getByLabel('Adres URL').fill(`${server.origin}/customers/new`);
      await ui.getByRole('button', { name: 'Przejdź' }).click();
      await expect.poll(() => ui.locator('.statusbar').innerText(), { timeout: 20_000 }).toContain('Działa');
      const page = await r.browserPage('/customers/new');

      // REC bez zaznaczonego scenariusza → nowy scenariusz; kroki widać na żywo w drzewku
      await ui.getByRole('button', { name: 'Nagrywaj' }).click();
      await page.getByLabel('Nazwa klienta').pressSequentially('Firma z UI', { delay: 10 });
      await page.getByText('Aktywny').click();
      await page.getByTestId('save-customer').click();
      await expect.poll(() => page.locator('#result').innerText()).toContain('Zapisano');
      await expect.poll(() => ui.locator('.tree-recorded').count(), { timeout: 10_000 }).toBe(4);

      // 🔍 w trakcie nagrywania: pauza, wskazanie, sprawdzenia trafiają do nagrania
      await ui.getByRole('button', { name: 'Weryfikacja', exact: true }).click();
      await page.locator('[data-tr-overlay]').first().waitFor({ state: 'attached' });
      await page.locator('#result').click();
      const verify = ui.locator('.verify-panel');
      await verify.waitFor();
      expect(await verify.getByLabel('Oczekiwany tekst').inputValue()).toContain('Zapisano pomyślnie');
      await verify.getByRole('button', { name: /Dodaj sprawdzenia \(2\)/ }).click();
      await expect.poll(() => ui.locator('.tree-recorded').count()).toBe(6);
      await expect.poll(() => ui.locator('.statusbar').innerText()).toContain('Nagrywanie');
      await windowShot(r.app, ui, join(shots, '1-recording.png'));

      await ui.getByRole('button', { name: 'Zatrzymaj nagrywanie' }).click();
      await expect.poll(() => treeSteps(ui)).toEqual([
        'Przejdź do /customers/new',
        'Wpisz „Firma z UI” w pole tekstowe „Nazwa klienta”',
        'Zaznacz pole wyboru „Aktywny”',
        'Kliknij element [data-testid=save-customer]',
        expect.stringMatching(/^Sprawdź, że .* jest widoczny$/),
        expect.stringMatching(/^Sprawdź, że .* ma tekst zawierający „Zapisano pomyślnie: Firma z UI”$/),
      ]);
      // weryfikacje są wcięte pod akcją
      expect(await ui.locator('.tree-step.nested').count()).toBe(2);

      // nazwa scenariusza w panelu właściwości
      await ui.locator('.tree-scenario').click();
      await ui.getByLabel('Nazwa scenariusza').fill('Nowy klient z UI');
      await expect.poll(() => ui.locator('.tree-scenario .tree-label').innerText()).toBe('Nowy klient z UI');
      await expect.poll(() => ui.locator('.toolbar').getByRole('button', { name: 'Odtwórz', exact: true }).isEnabled()).toBe(true);

      // ⏱ po zaznaczonym kroku 4 → krok „Czekaj 1 s” i jego właściwości
      await ui.locator('.tree-step[data-step-index="3"]').click();
      await ui.getByRole('button', { name: 'Oczekiwanie', exact: true }).click();
      await expect.poll(async () => (await treeSteps(ui))[4]).toBe('Czekaj 1 s');
      await ui.getByLabel('Czas (ms)').fill('1500');
      await expect.poll(async () => (await treeSteps(ui))[4]).toBe('Czekaj 1,5 s');
      // zmiana rodzaju oczekiwania na „adres strony”
      await ui.getByLabel('Typ kroku').selectOption('waitForUrl');
      await expect.poll(async () => (await treeSteps(ui))[4]).toBe('Poczekaj, aż adres strony będzie zawierający „/”');

      // Cofnij / Ponów (Edycja) działa na całym projekcie
      await menuClick(r.app, 'Edycja', 'Cofnij');
      await expect.poll(async () => (await treeSteps(ui))[4]).toBe('Czekaj 1,5 s');
      await menuClick(r.app, 'Edycja', 'Ponów');
      await expect.poll(async () => (await treeSteps(ui))[4]).toContain('Poczekaj, aż adres');

      // zapis projektu (Plik → Zapisz projekt → okno „Zapisz jako” – podmienione)
      expect(await ui.locator('.tree-dirty').count()).toBe(1);
      await stubDialogs(r.app, { savePath: projectPath });
      await menuClick(r.app, 'Plik', 'Zapisz projekt');
      await ui.getByText(`Zapisano projekt: ${projectPath}`).waitFor();
      await expect.poll(() => ui.locator('.tree-dirty').count()).toBe(0);
      expect(existsSync(projectPath)).toBe(true);
      const saved = JSON.parse(readFileSync(projectPath, 'utf8')) as { format: string; scenarios: { name: string; steps: { type: string }[] }[] };
      expect(saved.format).toBe('test-recorder-project');
      expect(saved.scenarios.map((s) => s.name)).toEqual(['Nowy klient z UI']);
      expect(saved.scenarios[0]!.steps.map((s) => s.type)).toEqual(['navigate', 'fill', 'check', 'click', 'waitForUrl', 'assertVisible', 'assertText']);
      await expect.poll(() => r.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.getTitle())).toContain('Nowy projekt');
    } finally {
      await r.close();
    }

    // restart – ostatni projekt otwiera się sam
    r = await launchApp(configDir);
    try {
      const { ui } = r;
      await expect.poll(() => ui.locator('.tree-scenario .tree-label').allInnerTexts(), { timeout: 15_000 }).toEqual(['Nowy klient z UI']);
      expect(await treeSteps(ui)).toHaveLength(7);
      expect(await ui.locator('.tree-dirty').count()).toBe(0);
    } finally {
      await r.close();
    }
  }, 180_000);
});
