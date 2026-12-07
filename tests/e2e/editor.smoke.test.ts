import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startCrmApp } from '../fixtures/crmApp';
import type { TestServer } from '../fixtures/server';
import { launchApp, menuClick, root, stubDialogs, treeSteps, windowShot } from './helpers';

let server: TestServer;
let tmp: string;
const shots = join(root, 'test-results', 'screens');

beforeAll(async () => {
  server = await startCrmApp();
  tmp = mkdtempSync(join(tmpdir(), 'tr-e2e-editor-'));
  mkdirSync(shots, { recursive: true });
});

afterAll(async () => {
  await server?.close();
  rmSync(tmp, { recursive: true, force: true });
});

describe('Edytor projektu (smoke)', () => {
  it('nagranie → edycja we właściwościach → asercja → walidacja → kopiuj/wklej → zapis → restart', async () => {
    const configDir = join(tmp, 'config');
    let app = await launchApp(configDir);
    try {
      const { ui } = app;
      await ui.getByLabel('Adres URL').fill(`${server.origin}/customers/new`);
      await ui.getByRole('button', { name: 'Przejdź' }).click();
      await expect.poll(() => ui.locator('.statusbar').innerText(), { timeout: 20_000 }).toContain('Działa');
      await ui.getByRole('button', { name: 'Nagrywaj' }).click();
      const page = await app.browserPage('/customers/new');
      await page.getByLabel('Nazwa klienta').fill('Firma A');
      await page.getByTestId('save-customer').click();
      await expect.poll(() => ui.locator('.tree-recorded').count(), { timeout: 10_000 }).toBe(3);
      await ui.getByRole('button', { name: 'Zatrzymaj nagrywanie' }).click();
      await expect.poll(() => treeSteps(ui)).toHaveLength(3);
      await ui.locator('.tree-scenario').click();
      await ui.getByLabel('Nazwa scenariusza').fill('Utworzenie klienta');

      // edycja kroku we właściwościach
      await ui.locator('.tree-step[data-step-index="1"]').click();
      await ui.getByLabel('Wpisywany tekst').fill('Firma B');
      await expect.poll(async () => (await treeSteps(ui))[1]).toContain('Firma B');

      // nowa asercja z panelu scenariusza + „Wskaż element”
      await ui.locator('.tree-scenario').click();
      await ui.getByLabel('Typ nowego kroku').selectOption('assertText');
      await ui.getByRole('button', { name: '+ Dodaj krok' }).click();
      await ui.getByRole('button', { name: '⌖ Wskaż element' }).click();
      await page.locator('[data-tr-overlay]').first().waitFor({ state: 'attached' });
      await page.locator('h1').click();
      await expect.poll(async () => (await treeSteps(ui))[3]).toBe('Sprawdź, że nagłówek „Nowy klient” ma tekst zawierający „Nowy klient”');
      await windowShot(app.app, ui, join(shots, '2-editor.png'));

      // duplikat i usunięcie klawiszem Delete w drzewku
      await ui.locator('.props-panel').getByRole('button', { name: 'Duplikuj' }).click();
      await expect.poll(() => treeSteps(ui)).toHaveLength(5);
      await ui.locator('.tree').press('Delete');
      await expect.poll(() => treeSteps(ui)).toHaveLength(4);

      // walidacja: krok z pustym selektorem blokuje zapis i odtwarzanie
      await ui.locator('.tree-scenario').click();
      await ui.getByLabel('Typ nowego kroku').selectOption('click');
      await ui.getByRole('button', { name: '+ Dodaj krok' }).click();
      await expect.poll(() => ui.locator('.tree-step.invalid').count()).toBe(1);
      expect(await ui.locator('.toolbar').getByRole('button', { name: 'Odtwórz', exact: true }).isDisabled()).toBe(true);
      await stubDialogs(app.app, { savePath: join(tmp, 'edytor.trproj') });
      await menuClick(app.app, 'Plik', 'Zapisz projekt');
      await ui.locator('.notice-bar').getByText(/Projekt zawiera błędy/).waitFor();
      expect(await ui.locator('.tree-dirty').count()).toBe(1);
      await ui.locator('.tree').press('Delete');
      await expect.poll(() => ui.locator('.tree-step.invalid').count()).toBe(0);

      // kopiuj krok → nowy scenariusz → wklej (menu Edycja)
      await ui.locator('.tree-step[data-step-index="0"]').click();
      await menuClick(app.app, 'Edycja', 'Kopiuj');
      await menuClick(app.app, 'Plik', 'Nowy scenariusz');
      await expect.poll(() => ui.locator('.tree-scenario').count()).toBe(2);
      await expect.poll(() => ui.getByLabel('Nazwa scenariusza').inputValue()).toBe('Nowy scenariusz');
      // fokus w polu nazwy → Wklej wkleiłoby tekst; klik w drzewko przenosi fokus na drzewko
      await ui.locator('.tree-scenario').nth(1).click();
      await expect.poll(() => ui.evaluate(() => document.activeElement?.getAttribute('role'))).toBe('tree');
      await ui.waitForTimeout(150); // stan fokusu dociera do menu w procesie main
      await menuClick(app.app, 'Edycja', 'Wklej');
      await expect.poll(() => ui.locator('.tree-step[data-step-index="0"]').allInnerTexts()).toHaveLength(2);

      // cofnięcie wklejenia i utworzenia scenariusza
      await menuClick(app.app, 'Edycja', 'Cofnij');
      await menuClick(app.app, 'Edycja', 'Cofnij');
      await expect.poll(() => ui.locator('.tree-scenario').count()).toBe(1);

      await menuClick(app.app, 'Plik', 'Zapisz projekt');
      await ui.getByText(/Zapisano projekt:/).waitFor();
    } finally {
      await app.close();
    }

    // restart – projekt otwarty ponownie
    app = await launchApp(configDir);
    try {
      const { ui } = app;
      await expect.poll(() => ui.locator('.tree-scenario .tree-label').allInnerTexts(), { timeout: 15_000 }).toEqual(['Utworzenie klienta']);
      expect(await treeSteps(ui)).toEqual([
        'Przejdź do /customers/new',
        'Wpisz „Firma B” w pole tekstowe „Nazwa klienta”',
        'Kliknij element [data-testid=save-customer]',
        'Sprawdź, że nagłówek „Nowy klient” ma tekst zawierający „Nowy klient”',
      ]);
    } finally {
      await app.close();
    }
  }, 180_000);
});
