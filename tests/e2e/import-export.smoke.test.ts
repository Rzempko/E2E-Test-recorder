import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createScenario } from '../../src/engine/ScenarioEngine';
import { configPaths } from '../../src/main/ConfigLocation';
import { Database } from '../../src/storage/Database';
import { ScenarioRepository } from '../../src/storage/ScenarioRepository';
import { startCrmApp } from '../fixtures/crmApp';
import type { TestServer } from '../fixtures/server';
import { launchApp, menuClick, root, stubDialogs, treeSteps, windowShot, type RunningApp } from './helpers';

let server: TestServer;
let tmp: string;
const shots = join(root, 'test-results', 'screens');

beforeAll(async () => {
  server = await startCrmApp();
  tmp = mkdtempSync(join(tmpdir(), 'tr-e2e-ie-'));
  mkdirSync(shots, { recursive: true });
});

afterAll(async () => {
  await server?.close();
  rmSync(tmp, { recursive: true, force: true });
});

async function anyBrowserViewVisible(r: RunningApp): Promise<boolean> {
  return r.app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0]!.contentView.children.some((v) => (v as unknown as { getVisible(): boolean }).getVisible()),
  );
}

const scenarioNames = (r: RunningApp) => r.ui.locator('.tree-scenario .tree-label').allInnerTexts();

describe('Import / eksport (smoke)', () => {
  it('eksport paczki na A → import do projektu na B (nowy, konflikt → zastąpienie) → pliki z argumentu', async () => {
    const packPath = join(tmp, 'paczka.trpack');
    const projectA = join(tmp, 'a.trproj');

    // ------------------------------------------------------------ A: nagranie, eksport, zapis projektu
    const a = await launchApp(join(tmp, 'a'));
    try {
      const { ui } = a;
      await ui.getByLabel('Adres URL').fill(`${server.origin}/customers/new`);
      await ui.getByRole('button', { name: 'Przejdź' }).click();
      await expect.poll(() => ui.locator('.statusbar').innerText(), { timeout: 20_000 }).toContain('Działa');
      await ui.getByRole('button', { name: 'Nagrywaj' }).click();
      const page = await a.browserPage('/customers/new');
      await page.getByLabel('Nazwa klienta').fill('Eksportowany');
      await page.getByTestId('save-customer').click();
      await expect.poll(() => page.locator('#result').innerText()).toContain('Zapisano');
      await expect.poll(() => ui.locator('.tree-recorded').count(), { timeout: 10_000 }).toBe(3);
      await ui.getByRole('button', { name: 'Zatrzymaj nagrywanie' }).click();
      await expect.poll(() => treeSteps(a.ui)).toEqual([
        'Przejdź do /customers/new',
        'Wpisz „Eksportowany” w pole tekstowe „Nazwa klienta”',
        'Kliknij element [data-testid=save-customer]',
      ]);
      await ui.locator('.tree-scenario').click();
      await ui.getByLabel('Nazwa scenariusza').fill('Do przeniesienia');

      await stubDialogs(a.app, { savePath: packPath });
      await menuClick(a.app, 'Plik', 'Eksportuj scenariusze…');
      const dialog = ui.getByRole('dialog', { name: 'Eksport scenariuszy' });
      // okno dialogowe chowa natywny widok przeglądarki (inaczej przykryłby okno)
      await expect.poll(() => anyBrowserViewVisible(a)).toBe(false);
      await dialog.getByLabel('Paczka (.trpack)').check();
      await dialog.getByRole('button', { name: /Zapisz paczkę \.trpack \(1\)/ }).click();
      await dialog.getByText(packPath).waitFor();
      expect(existsSync(packPath)).toBe(true);
      await windowShot(a.app, ui, join(shots, '7-export.png'));
      // „×” w komunikacie też ma etykietę „Zamknij” – przycisk okna rozpoznajemy po tekście
      await dialog.getByText('Zamknij', { exact: true }).click();

      await stubDialogs(a.app, { savePath: projectA });
      await menuClick(a.app, 'Plik', 'Zapisz projekt');
      await ui.getByText(/Zapisano projekt:/).waitFor();
    } finally {
      await a.close();
    }

    // ------------------------------------------------------------ B: import do projektu
    const bDir = join(tmp, 'b');
    let b = await launchApp(bDir);
    try {
      const { ui } = b;
      await ui.locator('.tree-project').waitFor();
      await stubDialogs(b.app, { openPath: packPath, messageBoxResponse: 1, savePath: join(tmp, 'b.trproj') });
      await menuClick(b.app, 'Plik', 'Importuj scenariusze…');
      const dialog = ui.getByRole('dialog', { name: 'Import: paczka.trpack' });
      await expect.poll(() => dialog.locator('[data-import-status]').getAttribute('data-import-status')).toBe('ready');
      await dialog.getByText(/Test Recorder 0\.1\.0/).waitFor();
      await windowShot(b.app, ui, join(shots, '8-import.png'));
      await dialog.getByRole('button', { name: 'Importuj (1)' }).click();
      await ui.getByText(/Zaimportowano do projektu: 1\./).waitFor();
      await expect.poll(() => scenarioNames(b)).toEqual(['Do przeniesienia']);
      expect(await ui.locator('.tree-dirty').count()).toBe(1);

      // ponowny import – konflikt ze scenariuszem projektu; „Zastąp” (potwierdzenie natywnym oknem – podmienione)
      await ui.locator('.tree-project').click();
      await ui.locator('.props-panel').getByRole('button', { name: 'Importuj…' }).click();
      await expect.poll(() => dialog.locator('[data-import-status]').getAttribute('data-import-status')).toBe('conflict');
      expect(await dialog.getByRole('button', { name: 'Importuj (0)' }).isDisabled()).toBe(true);
      await dialog.getByLabel('Decyzja: Do przeniesienia').selectOption('replace');
      await dialog.getByRole('button', { name: 'Importuj (1)' }).click();
      await ui.getByText(/Zaimportowano do projektu: 1\./).waitFor();
      expect(await scenarioNames(b)).toEqual(['Do przeniesienia']);

      await menuClick(b.app, 'Plik', 'Zapisz projekt');
      await ui.getByText(/Zapisano projekt:/).waitFor();
    } finally {
      await b.close();
    }

    // ------------------------------------------------------------ B: paczka przekazana przy uruchomieniu (dwuklik w systemie)
    b = await launchApp(bDir, [packPath]);
    try {
      const { ui } = b;
      const dialog = ui.getByRole('dialog', { name: 'Import: paczka.trpack' });
      await dialog.waitFor({ timeout: 15_000 });
      // projekt B otworzył się sam – scenariusz już w nim jest
      expect(await dialog.locator('[data-import-status]').getAttribute('data-import-status')).toBe('conflict');
      await dialog.getByRole('button', { name: 'Anuluj' }).click();
      await dialog.waitFor({ state: 'detached' });
    } finally {
      await b.close();
    }

    // ------------------------------------------------------------ B: plik projektu A z argumentu ma pierwszeństwo przed ostatnim projektem
    b = await launchApp(bDir, [projectA]);
    try {
      await expect.poll(() => scenarioNames(b), { timeout: 15_000 }).toEqual(['Do przeniesienia']);
      await expect.poll(() => b.ui.getByLabel('Nazwa scenariusza').inputValue()).toBe('Do przeniesienia');
      await b.ui.locator('.tree-project').click();
      expect(await b.ui.locator('.props-panel').innerText()).toContain(projectA);
    } finally {
      await b.close();
    }
  }, 180_000);

  it('scenariusze z bazy poprzedniej wersji trafiają do nowego, niezapisanego projektu', async () => {
    const dir = join(tmp, 'legacy');
    const db = new Database(configPaths(dir).database);
    const repo = new ScenarioRepository(db);
    repo.insert(createScenario({ name: 'Stary A', steps: [{ id: 's1', type: 'navigate', url: '/customers' }] }));
    repo.insert(createScenario({ name: 'Stary B', steps: [] }));
    db.close();

    const r = await launchApp(dir);
    try {
      await expect.poll(() => scenarioNames(r), { timeout: 15_000 }).toEqual(['Stary A', 'Stary B']);
      await r.ui.getByText(/Scenariusze z poprzedniej wersji \(2\)/).waitFor();
      expect(await r.ui.locator('.tree-dirty').count()).toBe(1);
    } finally {
      await r.close();
    }
  }, 60_000);
});
