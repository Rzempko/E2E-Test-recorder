import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startCrmApp } from '../fixtures/crmApp';
import type { TestServer } from '../fixtures/server';
import { closeModal, launchApp, root, treeSteps, windowShot } from './helpers';

let server: TestServer;
let configDir: string;
const shots = join(root, 'test-results', 'screens');

beforeAll(async () => {
  server = await startCrmApp();
  configDir = mkdtempSync(join(tmpdir(), 'tr-e2e-play-'));
  mkdirSync(shots, { recursive: true });
});

afterAll(async () => {
  await server?.close();
  rmSync(configDir, { recursive: true, force: true });
});

describe('Odtwarzanie i raporty (smoke)', () => {
  it('nagranie → ▶ Odtwórz (sukces) → zmiana bez zapisu → błąd ze zrzutem → wykonaj krok → raporty', async () => {
    const app = await launchApp(configDir);
    try {
      const { ui } = app;
      // nagranie
      await ui.getByLabel('Adres URL').fill(`${server.origin}/customers/new`);
      await ui.getByRole('button', { name: 'Przejdź' }).click();
      await expect.poll(() => ui.locator('.statusbar').innerText(), { timeout: 20_000 }).toContain('Działa');
      await ui.getByRole('button', { name: 'Nagrywaj' }).click();
      const page = await app.browserPage('/customers/new');
      await page.getByLabel('Nazwa klienta').fill('Firma Play');
      await page.getByTestId('save-customer').click();
      await expect.poll(() => ui.locator('.tree-recorded').count(), { timeout: 10_000 }).toBe(3);
      await ui.getByRole('button', { name: 'Zatrzymaj nagrywanie' }).click();
      await expect.poll(() => treeSteps(ui)).toHaveLength(3);
      await ui.locator('.tree-scenario').click();
      await ui.getByLabel('Nazwa scenariusza').fill('Odtwarzany');

      // ▶ Odtwórz – sukces: statusy kroków w drzewku i wynik we właściwościach
      const play = ui.locator('.toolbar').getByRole('button', { name: 'Odtwórz', exact: true });
      await play.click();
      const lastRun = ui.locator('.props-run');
      await expect.poll(() => lastRun.getAttribute('data-run-status'), { timeout: 30_000 }).toBe('passed');
      expect(await ui.locator('.tree-step .tree-status.step-passed').count()).toBe(3);
      expect(await ui.locator('.tree-scenario .tree-status.status-passed').count()).toBe(1);
      await windowShot(app.app, ui, join(shots, '3-run-passed.png'));

      // zmiana w szkicu (bez zapisu projektu) – odtwarzanie używa szkicu
      await ui.locator('.tree-step[data-step-index="0"]').click();
      await ui.getByLabel('Adres', { exact: true }).fill('/help');
      await expect.poll(() => play.isEnabled()).toBe(true);
      await play.click();
      await expect.poll(() => ui.locator('.tree-scenario .tree-status').getAttribute('class'), { timeout: 30_000 }).toContain('status-failed');
      await expect.poll(() => ui.getByLabel('Adres URL').inputValue()).toContain('/help');

      // zaznaczony krok z błędem: komunikat i zrzut ekranu we właściwościach
      await ui.locator('.tree-step[data-step-index="1"]').click();
      const result = ui.locator('.props-result');
      await expect.poll(() => result.innerText()).toContain('Nie znaleziono elementu');
      await result.locator('.screenshot-thumb img').waitFor();
      await windowShot(app.app, ui, join(shots, '4-run-failed.png'));

      // ↦ wykonaj tylko krok 1 – pozostałe pominięte
      await ui.locator('.tree-step[data-step-index="0"]').click();
      await ui.locator('.toolbar').getByRole('button', { name: 'Wykonaj krok' }).click();
      await expect.poll(() => ui.locator('.tree-scenario .tree-status').getAttribute('class'), { timeout: 30_000 }).toContain('status-passed');
      expect(await ui.locator('.tree-step .tree-status.step-skipped').count()).toBe(2);

      // raport z panelu scenariusza
      await ui.locator('.tree-scenario').click();
      await lastRun.getByRole('button', { name: 'Pełny raport' }).click();
      await expect.poll(() => ui.locator('.scenario-list .scenario-item').count()).toBe(3);
      await ui.getByRole('button', { name: 'Niezaliczone' }).click();
      await expect.poll(() => ui.locator('.scenario-list .scenario-item').count()).toBe(1);
      await ui.locator('.scenario-list .scenario-item').click();
      await expect.poll(() => ui.locator('.detail-pane .run-view').getAttribute('data-run-status')).toBe('failed');
      await ui.locator('.detail-pane .screenshot-thumb img').waitFor();
      await windowShot(app.app, ui, join(shots, '5-reports.png'));

      // raporty są oknem nad obszarem roboczym; po zamknięciu scenariusz nadal zaznaczony
      await closeModal(ui, 'Raporty z uruchomień');
      await expect.poll(() => ui.getByLabel('Nazwa scenariusza').inputValue()).toBe('Odtwarzany');
      await windowShot(app.app, ui, join(shots, '6-browser-play.png'));
    } finally {
      await app.close();
    }
  }, 180_000);
});
