import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { html, startServer, type TestServer } from '../fixtures/server';
import { card, closeModal, launchApp, menuClick, root, type RunningApp } from './helpers';

/**
 * Smoke test całej aplikacji: zbudowany proces main + preload + renderer,
 * przeglądarka osadzona w oknie aplikacji.
 * Wymaga wcześniejszego `npm run build` (skrypt test:e2e robi to automatycznie).
 */

/** Kształt API wystawionego przez preload (w teście brak typów DOM). */
type PreloadApi = { invoke(channel: string, payload?: unknown): Promise<unknown> };

let server: TestServer;
let configDir: string;

/** Widoczność natywnych widoków przeglądarki w oknie. */
async function browserViews(r: RunningApp) {
  return r.app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0]!.contentView.children.map((v) => ({ visible: (v as unknown as { getVisible(): boolean }).getVisible(), ...v.getBounds() })),
  );
}

beforeAll(async () => {
  if (!existsSync(join(root, 'out/main/main.js'))) throw new Error('Brak out/main/main.js – uruchom najpierw npm run build');
  server = await startServer({
    '/login': (_req, res) =>
      html(res, '<h1>CRM</h1><script>document.title="CRM – pulpit"</script>', 200, {
        'set-cookie': 'SESSIONID=s1; Path=/; HttpOnly',
      }),
  });
  configDir = mkdtempSync(join(tmpdir(), 'tr-e2e-'));
});

afterAll(async () => {
  await server?.close();
  rmSync(configDir, { recursive: true, force: true });
});

describe('Aplikacja (smoke)', () => {
  it('przeglądarka w oknie aplikacji, nawigacja z paska, sesja po restarcie', async () => {
    let r = await launchApp(configDir);
    try {
      const { ui } = r;
      // renderer nie ma dostępu do Node
      expect(await ui.evaluate(() => typeof (globalThis as { require?: unknown }).require)).toBe('undefined');
      expect(await ui.evaluate(() => typeof (globalThis as unknown as { api: PreloadApi }).api.invoke)).toBe('function');

      await ui.getByLabel('Adres URL').fill(`${server.origin}/login`);
      await ui.getByRole('button', { name: 'Przejdź' }).click();
      await expect.poll(() => ui.locator('.tab.active').innerText(), { timeout: 20_000 }).toContain('CRM – pulpit');
      await expect.poll(() => ui.locator('.statusbar').innerText()).toContain('Działa');

      // widok przeglądarki leży dokładnie w obszarze przeglądarki (na prawo od panelu bocznego)
      const area = (await ui.getByTestId('browser-viewport').boundingBox())!;
      await expect.poll(async () => (await browserViews(r)).filter((v) => v.visible)).toEqual([
        { visible: true, x: Math.round(area.x), y: Math.round(area.y), width: Math.round(area.width), height: Math.round(area.height) },
      ]);
      const page = await r.browserPage('/login');
      expect(await page.locator('h1').innerText()).toBe('CRM');

      // przybornik: ikony z opisem w dymku; brak przełącznika widoków – przeglądarka jest zawsze obszarem roboczym
      const rec = ui.getByRole('button', { name: 'Nagrywaj' });
      expect(await rec.innerText()).toBe('●');
      expect(await rec.getAttribute('title')).toContain('(F9)');
      expect(await ui.getByRole('button', { name: 'Przeglądarka' }).count()).toBe(0);

      // przyciski na pasku stanu chowają boczne kolumny – przeglądarka zajmuje zwolnione miejsce
      await ui.getByRole('button', { name: 'Schowaj panel projektu' }).click();
      await ui.getByRole('button', { name: 'Schowaj panel właściwości' }).click();
      expect(await ui.locator('.side').count()).toBe(0);
      const wide = (await ui.getByTestId('browser-viewport').boundingBox())!;
      expect(wide.width).toBeGreaterThan(area.width + 400);
      await expect.poll(async () => (await browserViews(r)).find((v) => v.visible)?.width).toBe(Math.round(wide.width));
      await ui.getByRole('button', { name: 'Pokaż panel projektu' }).click();
      await ui.getByRole('button', { name: 'Pokaż panel właściwości' }).click();
      await expect.poll(async () => (await browserViews(r)).find((v) => v.visible)?.width).toBe(Math.round(area.width));

      // okno ustawień (Narzędzia → Ustawienia…) chowa przeglądarkę – natywny widok przykryłby okno
      await menuClick(r.app, 'Narzędzia', 'Ustawienia…');
      await expect.poll(async () => (await browserViews(r)).some((v) => v.visible)).toBe(false);
      await card(ui, 'Sesja').getByRole('button', { name: 'Sprawdź sesję' }).click();
      await expect.poll(() => card(ui, 'Sesja').innerText()).toContain('Prawdopodobnie zalogowano');
      await closeModal(ui, 'Ustawienia');
      await expect.poll(async () => (await browserViews(r)).some((v) => v.visible)).toBe(true);

      // niedozwolony kanał jest odrzucany już w preload
      const rejected = await ui.evaluate(() =>
        (globalThis as unknown as { api: PreloadApi }).api.invoke('fs:read', {}).then(
          () => 'ok',
          (e: Error) => e.message,
        ),
      );
      expect(rejected).toMatch(/Niedozwolony kanał/);

      // walidacja w procesie main
      const invalid = await ui.evaluate(() => (globalThis as unknown as { api: PreloadApi }).api.invoke('browser:navigate', { url: 123 }));
      expect(invalid).toMatchObject({ ok: false, error: { code: 'VALIDATION' } });
    } finally {
      await r.close();
    }

    // ponowne uruchomienie – sesja zachowana
    r = await launchApp(configDir);
    try {
      const { ui } = r;
      await ui.locator('.tree-project').waitFor(); // panel gotowy – subskrybuje polecenia menu
      await menuClick(r.app, 'Narzędzia', 'Ustawienia…');
      await expect.poll(() => ui.locator('.page').innerText()).toContain(configDir);
      await expect.poll(() => ui.locator('.page').innerText()).toContain('parametr --config-dir');

      await closeModal(ui, 'Ustawienia');
      await ui.getByLabel('Adres URL').fill(`${server.origin}/login`);
      await ui.getByRole('button', { name: 'Przejdź' }).click();
      await expect.poll(() => ui.locator('.tab.active').innerText(), { timeout: 20_000 }).toContain('CRM – pulpit');
      await menuClick(r.app, 'Narzędzia', 'Ustawienia…');
      await card(ui, 'Sesja').getByRole('button', { name: 'Sprawdź sesję' }).click();
      await expect.poll(() => card(ui, 'Sesja').innerText()).toContain('Prawdopodobnie zalogowano');
    } finally {
      await r.close();
    }

    expect(existsSync(join(configDir, 'electron'))).toBe(true);
    expect(existsSync(join(configDir, 'logs', 'app.log'))).toBe(true);
  }, 120_000);
});
