import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { _electron as electron, chromium } from 'playwright';
import { freePort, menuClick, stubDialogs } from '../e2e/helpers';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startCrmApp } from '../fixtures/crmApp';
import type { TestServer } from '../fixtures/server';

/**
 * Smoke test SPAKOWANEJ aplikacji (release/). Sprawdza, że przeglądarka
 * osadzona w oknie i Playwright (CDP, z asar) działają z paczki.
 * Uruchomienie: npm run test:packaged po npm run dist:mac:testable / dist:win:testable.
 *
 * Wydanie (dist:mac / dist:win) ma wyłączony fuse EnableNodeCliInspectArguments,
 * a Playwright (_electron.launch, app.evaluate) steruje procesem main przez
 * --inspect – dlatego test wymaga wariantu „testable”, różniącego się
 * wyłącznie tym jednym fuse.
 */

const root = resolve(__dirname, '../..');
const executable =
  process.env['PACKAGED_APP'] ??
  (process.platform === 'darwin'
    ? join(root, 'release/mac-arm64/Test Recorder.app/Contents/MacOS/Test Recorder')
    : join(root, 'release/win-unpacked/Test Recorder.exe'));

let server: TestServer;
let configDir: string;

beforeAll(async () => {
  if (!existsSync(executable)) throw new Error(`Brak spakowanej aplikacji: ${executable}`);
  server = await startCrmApp();
  configDir = mkdtempSync(join(tmpdir(), 'tr-packaged-'));
});

afterAll(async () => {
  await server?.close();
  rmSync(configDir, { recursive: true, force: true });
});

describe('Spakowana aplikacja', () => {
  it('uruchamia się i steruje przeglądarką osadzoną w oknie', async () => {
    const env: Record<string, string> = { ...(process.env as Record<string, string>), E2E_TEST_REC_MOCK_KEYCHAIN: '1', E2E_TEST_REC_DEBUG_PORT: String(await freePort()) };
    delete env['PLAYWRIGHT_BROWSERS_PATH'];
    const app = await electron.launch({ executablePath: executable, args: [`--config-dir=${configDir}`], env });
    try {
      const ui = await app.firstWindow();
      await ui.locator('.tree-project').waitFor({ timeout: 30_000 });
      await ui.getByLabel('Adres URL').fill(`${server.origin}/customers`);
      await ui.getByRole('button', { name: 'Przejdź' }).click();
      await expect.poll(() => ui.locator('.statusbar').innerText(), { timeout: 30_000 }).toContain('Działa');
      await expect.poll(() => ui.locator('.statusbar').innerText()).toContain('/customers');

      // nagranie → zapis projektu (.trproj) → odtworzenie (Runner) → eksport/import (ZIP) w spakowanej aplikacji
      await ui.getByLabel('Adres URL').fill(`${server.origin}/customers/new`);
      await ui.getByRole('button', { name: 'Przejdź' }).click();
      await expect.poll(() => ui.locator('.statusbar').innerText()).toContain('/customers/new');
      await ui.getByRole('button', { name: 'Nagrywaj' }).click();
      await expect.poll(() => ui.locator('.tree-recorded').count()).toBe(1);
      const cdpUrl = await app.evaluate(() => process.env['E2E_TEST_REC_DEBUG_PORT'] ?? '');
      expect(cdpUrl).not.toBe('');
      const browser = await chromium.connectOverCDP(`http://127.0.0.1:${cdpUrl}`);
      try {
        const page = browser.contexts()[0]!.pages().find((p) => p.url().includes('/customers/new'))!;
        await page.getByLabel('Nazwa klienta').fill('Z paczki');
        await page.getByTestId('save-customer').click();
      } finally {
        await browser.close();
      }
      await expect.poll(() => ui.locator('.tree-recorded').count(), { timeout: 10_000 }).toBe(3);
      await ui.getByRole('button', { name: 'Zatrzymaj nagrywanie' }).click();
      await expect.poll(() => ui.locator('.tree-step').count()).toBe(3);
      await ui.locator('.tree-scenario').click();
      await ui.getByLabel('Nazwa scenariusza').fill('Spakowany');

      const projectPath = join(configDir, 'projekt.trproj');
      await stubDialogs(app, { savePath: projectPath });
      await menuClick(app, 'Plik', 'Zapisz projekt');
      await ui.getByText(`Zapisano projekt: ${projectPath}`).waitFor();
      expect(existsSync(projectPath)).toBe(true);

      await ui.locator('.toolbar').getByRole('button', { name: 'Odtwórz', exact: true }).click();
      await expect.poll(() => ui.locator('.props-run').getAttribute('data-run-status'), { timeout: 30_000 }).toBe('passed');

      const packPath = join(configDir, 'export.trpack');
      await stubDialogs(app, { savePath: packPath, openPath: packPath });
      await menuClick(app, 'Plik', 'Eksportuj scenariusze…');
      await ui.getByLabel('Paczka (.trpack)').check();
      await ui.getByRole('button', { name: /Zapisz paczkę/ }).click();
      await ui.getByText(packPath).waitFor();
      await ui.locator('.modal-footer').getByRole('button', { name: 'Zamknij', exact: true }).click();
      await menuClick(app, 'Plik', 'Importuj scenariusze…');
      await expect.poll(() => ui.locator('[data-import-status]').getAttribute('data-import-status')).toBe('conflict');
      await ui.getByRole('dialog', { name: 'Import: export.trpack' }).getByRole('button', { name: 'Anuluj' }).click();
    } finally {
      await app.close();
    }
  }, 180_000);
});
