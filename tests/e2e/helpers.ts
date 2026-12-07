import { createServer } from 'node:net';
import { join, resolve } from 'node:path';
import { _electron as electron, chromium, type Browser, type ElectronApplication, type Page } from 'playwright';

export const root = resolve(__dirname, '../..');
// eslint-disable-next-line @typescript-eslint/no-require-imports
export const electronPath = require('electron') as unknown as string;

export async function freePort(): Promise<number> {
  return new Promise((res, rej) => {
    const srv = createServer();
    srv.listen(0, '127.0.0.1', () => {
      const port = (srv.address() as { port: number }).port;
      srv.close(() => res(port));
    });
    srv.on('error', rej);
  });
}

/** Karta panelu po tytule (nagłówku). */
export const card = (ui: Page, title: string) => ui.locator('.card').filter({ has: ui.getByRole('heading', { name: title }) });

export interface RunningApp {
  app: ElectronApplication;
  ui: Page;
  port: number;
  /** Karta przeglądarki osadzonej (przez CDP), której adres zawiera `urlPart`. */
  browserPage(urlPart: string): Promise<Page>;
  close(): Promise<void>;
}

export async function launchApp(configDir: string, extraArgs: string[] = []): Promise<RunningApp> {
  const port = await freePort();
  const app = await electron.launch({
    executablePath: electronPath,
    args: [join(root, 'out/main/main.js'), `--config-dir=${configDir}`, ...extraArgs],
    env: {
      ...process.env,
      E2E_TEST_REC_MOCK_KEYCHAIN: '1',
      E2E_TEST_REC_DEBUG_PORT: String(port),
      ELECTRON_RENDERER_URL: '',
    },
  });
  const ui = await app.firstWindow();
  // Rozmiar prawdziwego okna (emulacja rozmiaru strony rozjechałaby się z widokiem przeglądarki).
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setContentSize(1320, 860));
  // Panel narysowany = subskrypcje (polecenia menu, pliki z systemu) aktywne; wcześniejszy klik w menu by przepadł.
  await ui.locator('.tree-project').waitFor({ timeout: 20_000 });
  let cdp: Browser | null = null;
  return {
    app,
    ui,
    port,
    async browserPage(urlPart: string) {
      cdp ??= await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
      for (let i = 0; i < 50; i++) {
        const page = cdp.contexts()[0]?.pages().find((p) => p.url().includes(urlPart));
        if (page) return page;
        await new Promise((r) => setTimeout(r, 100));
      }
      throw new Error(`Nie znaleziono karty ${urlPart}`);
    },
    async close() {
      await cdp?.close().catch(() => undefined);
      // Niezapisany projekt: pytanie przy zamykaniu → „Nie zapisuj” (testy nie obsłużą natywnego okna).
      await app.evaluate(({ dialog }) => {
        (dialog as unknown as Record<string, unknown>)['showMessageBoxSync'] = () => 1;
      }).catch(() => undefined);
      await app.close();
    },
  };
}

/** Klika pozycję natywnego menu aplikacji (np. „Plik” → „Zapisz projekt”). */
export async function menuClick(app: ElectronApplication, ...path: string[]): Promise<void> {
  await app.evaluate(({ Menu, BrowserWindow }, labels) => {
    let items = Menu.getApplicationMenu()?.items ?? [];
    let item: Electron.MenuItem | undefined;
    for (const label of labels) {
      item = items.find((i) => i.label === label);
      if (!item) throw new Error(`Brak pozycji menu „${label}” (dostępne: ${items.map((i) => i.label).join(', ')})`);
      items = item.submenu?.items ?? [];
    }
    if (!item!.enabled) throw new Error(`Pozycja menu „${labels.join(' → ')}” jest wyłączona`);
    // Jak kliknięcie w panel: fokus na stronie aplikacji (nie na przeglądarce osadzonej).
    BrowserWindow.getAllWindows()[0]?.webContents.focus();
    (item!.click as () => void)();
  }, path);
}

/** Wiersze drzewka projektu (tekst bez numerów i ikon). */
export async function treeSteps(ui: Page): Promise<string[]> {
  return ui.locator('.tree-step:not(.tree-recorded) .tree-label').allInnerTexts();
}

/** Podmienia natywne okna dialogowe w procesie main (testy nie mogą ich obsłużyć). */
export async function stubDialogs(app: ElectronApplication, stubs: { savePath?: string; openPath?: string; messageBoxResponse?: number }) {
  await app.evaluate(({ dialog }, s) => {
    const d = dialog as unknown as Record<string, unknown>;
    if (s.savePath !== undefined) d['showSaveDialog'] = async () => ({ canceled: false, filePath: s.savePath });
    if (s.openPath !== undefined) d['showOpenDialog'] = async () => ({ canceled: false, filePaths: [s.openPath] });
    if (s.messageBoxResponse !== undefined) d['showMessageBox'] = async () => ({ response: s.messageBoxResponse, checkboxChecked: false });
  }, stubs);
}

/**
 * Zrzut całego okna: strona panelu + widoki przeglądarki osadzonej (natywne
 * widoki nie trafiają do zrzutu strony, więc składamy obraz na płótnie).
 */
export async function windowShot(app: ElectronApplication, ui: Page, path: string): Promise<void> {
  const layers = await app.evaluate(async ({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0]!;
    const base = await win.webContents.capturePage();
    const out = [{ x: 0, y: 0, width: base.getSize().width, height: base.getSize().height, data: base.toDataURL() }];
    for (const child of win.contentView.children) {
      const view = child as unknown as { webContents?: Electron.WebContents; getVisible?(): boolean; getBounds(): Electron.Rectangle };
      if (!view.webContents || view.getVisible?.() === false) continue;
      const b = view.getBounds();
      if (b.width === 0 || b.height === 0) continue;
      const img = await view.webContents.capturePage();
      out.push({ ...b, data: img.toDataURL() });
    }
    return out;
  });
  const png = await ui.evaluate(async (ls) => {
    const scale = window.devicePixelRatio || 1;
    const first = ls[0]!;
    const canvas = document.createElement('canvas');
    const img0 = new Image();
    img0.src = first.data;
    await img0.decode();
    canvas.width = img0.width;
    canvas.height = img0.height;
    const ctx = canvas.getContext('2d')!;
    ctx.drawImage(img0, 0, 0);
    for (const l of ls.slice(1)) {
      const img = new Image();
      img.src = l.data;
      await img.decode();
      ctx.drawImage(img, l.x * scale, l.y * scale, l.width * scale, l.height * scale);
    }
    return canvas.toDataURL('image/png').split(',')[1]!;
  }, layers);
  const { writeFileSync } = await import('node:fs');
  writeFileSync(path, Buffer.from(png, 'base64'));
}

/** Zamyka okno nad obszarem roboczym (raporty, ustawienia, okna dialogowe) przyciskiem „×” w nagłówku. */
export async function closeModal(ui: Page, title: string): Promise<void> {
  const dialog = ui.getByRole('dialog', { name: title });
  await dialog.locator('.modal-header .alert-close').click();
  await dialog.waitFor({ state: 'detached' });
}
