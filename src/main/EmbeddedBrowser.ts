import { session as electronSession, WebContentsView, type BrowserWindow, type Session, type WebContents } from 'electron';
import type { Browser, BrowserContext, Page } from 'playwright';
import { AppError, errorMessage, firstLine } from '../shared/errors';
import type { BrowserState, BrowserStatus } from '../shared/types';
import { normalizeUserUrl } from '../shared/url';
import type { BrowserHost, BrowserLifecycleHooks, StatusListener, UserNavigationListener } from './BrowserHost';
import type { CookieStore, StoredCookie } from './SessionManager';

/**
 * Przeglądarka osadzona w oknie aplikacji.
 *
 * Każda karta to WebContentsView (Chromium Electrona) w osobnej, trwałej
 * partycji sesji – cookies i localStorage testowanego systemu są oddzielone
 * od panelu aplikacji i przechowywane w katalogu konfiguracji.
 *
 * Sterowanie: Playwright łączy się z Chromium Electrona przez CDP
 * (connectOverCDP na lokalnym porcie). Karta ↔ strona Playwrighta są
 * dopasowywane po identyfikatorze celu CDP (targetId). Panel aplikacji też
 * jest widoczny w CDP – isTestPage() go wyklucza, więc rejestrator nigdy
 * nie jest instalowany w panelu.
 */

export interface EmbeddedBrowserOptions {
  /** Nazwa trwałej partycji sesji (np. „persist:browser”). */
  partition: string;
  /** Adres HTTP punktu CDP (np. http://127.0.0.1:9222). */
  cdpEndpoint: () => Promise<string>;
  hooks?: BrowserLifecycleHooks[];
  navigationTimeoutMs?: number;
  log?: (message: string) => void;
}

export interface Viewport {
  x: number;
  y: number;
  width: number;
  height: number;
  visible: boolean;
}

interface Tab {
  id: number;
  view: WebContentsView;
  targetId: Promise<string>;
}

const DEFAULT_NAVIGATION_TIMEOUT_MS = 30_000;

/** Identyfikator celu CDP dla WebContents (przez wbudowany debugger Electrona). */
async function webContentsTargetId(wc: WebContents): Promise<string> {
  const dbg = wc.debugger;
  const attachedHere = !dbg.isAttached();
  if (attachedHere) dbg.attach('1.3');
  try {
    const result = (await dbg.sendCommand('Target.getTargetInfo')) as { targetInfo: { targetId: string } };
    return result.targetInfo.targetId;
  } finally {
    if (attachedHere) dbg.detach();
  }
}

/** Cookies sesji Electrona w formacie Playwrighta (do zapisu cookies sesyjnych). */
export function electronCookieStore(ses: Session): CookieStore {
  const toStored = (c: Electron.Cookie): StoredCookie => ({
    name: c.name,
    value: c.value,
    domain: c.domain ?? '',
    path: c.path ?? '/',
    expires: c.session || c.expirationDate === undefined ? -1 : c.expirationDate,
    httpOnly: c.httpOnly ?? false,
    secure: c.secure ?? false,
    sameSite: c.sameSite === 'strict' ? 'Strict' : c.sameSite === 'no_restriction' ? 'None' : 'Lax',
  });
  return {
    all: async () => (await ses.cookies.get({})).map(toStored),
    forUrl: async (url) => (await ses.cookies.get({ url })).map(toStored),
    add: async (cookies) => {
      for (const c of cookies) {
        const host = c.domain.replace(/^\./, '');
        await ses.cookies.set({
          url: `${c.secure ? 'https' : 'http'}://${host}${c.path}`,
          name: c.name,
          value: c.value,
          ...(c.domain.startsWith('.') ? { domain: c.domain } : {}),
          path: c.path,
          secure: c.secure,
          httpOnly: c.httpOnly,
          sameSite: c.sameSite === 'Strict' ? 'strict' : c.sameSite === 'None' ? 'no_restriction' : 'lax',
          ...(c.expires > 0 ? { expirationDate: c.expires } : {}),
        });
      }
    },
  };
}

export class EmbeddedBrowser implements BrowserHost {
  private readonly options: EmbeddedBrowserOptions;
  private window: BrowserWindow | null = null;
  private panelTargetId: Promise<string> | null = null;
  private browser: Browser | null = null;
  private context: BrowserContext | null = null;
  private connecting: Promise<BrowserContext> | null = null;
  private state: BrowserState = 'stopped';
  private lastError: string | null = null;
  private readonly tabs: Tab[] = [];
  private activeId: number | null = null;
  private viewport: Viewport = { x: 0, y: 0, width: 0, height: 0, visible: false };
  private readonly pageTargets = new WeakMap<Page, Promise<string>>();
  private readonly listeners = new Set<StatusListener>();
  private readonly navigationListeners = new Set<UserNavigationListener>();
  private emitScheduled = false;

  constructor(options: EmbeddedBrowserOptions) {
    this.options = options;
  }

  get session(): Session {
    return electronSession.fromPartition(this.options.partition);
  }

  /** Okno, w którym osadzane są karty (wywoływane po utworzeniu okna). */
  attachWindow(window: BrowserWindow): void {
    this.window = window;
    this.panelTargetId = webContentsTargetId(window.webContents);
    this.panelTargetId.catch(() => undefined);
    window.on('closed', () => {
      this.window = null;
    });
  }

  // ------------------------------------------------------------------ status

  onStatus(listener: StatusListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  onUserNavigation(listener: UserNavigationListener): () => void {
    this.navigationListeners.add(listener);
    return () => this.navigationListeners.delete(listener);
  }

  private activeTab(): Tab | null {
    return this.tabs.find((t) => t.id === this.activeId) ?? null;
  }

  getStatus(): BrowserStatus {
    const active = this.activeTab();
    const wc = active && !active.view.webContents.isDestroyed() ? active.view.webContents : null;
    return {
      state: this.state,
      activeUrl: wc ? wc.getURL() || null : null,
      activeTitle: wc ? wc.getTitle() || null : null,
      pageCount: this.tabs.length,
      error: this.lastError,
      tabs: this.tabs
        .filter((t) => !t.view.webContents.isDestroyed())
        .map((t) => ({
          id: t.id,
          title: t.view.webContents.getTitle(),
          url: t.view.webContents.getURL(),
          active: t.id === this.activeId,
          loading: t.view.webContents.isLoading(),
        })),
      canGoBack: wc ? wc.navigationHistory.canGoBack() : false,
      canGoForward: wc ? wc.navigationHistory.canGoForward() : false,
    };
  }

  async getDetailedStatus(): Promise<BrowserStatus> {
    return this.getStatus();
  }

  /** Zdarzenia stanu łączone w jedno na takt pętli (nawigacja generuje ich wiele). */
  private emit(): void {
    if (this.emitScheduled) return;
    this.emitScheduled = true;
    setImmediate(() => {
      this.emitScheduled = false;
      const status = this.getStatus();
      for (const l of this.listeners) l(status);
    });
  }

  isRunning(): boolean {
    return this.state === 'running' && this.context !== null;
  }

  getContext(): BrowserContext | null {
    return this.isRunning() ? this.context : null;
  }

  // ------------------------------------------------------------------ połączenie CDP

  private async ensureContext(): Promise<BrowserContext> {
    if (this.context && this.state === 'running') return this.context;
    if (this.connecting) return this.connecting;
    this.connecting = this.connect().finally(() => {
      this.connecting = null;
    });
    return this.connecting;
  }

  private async connect(): Promise<BrowserContext> {
    this.state = 'launching';
    this.lastError = null;
    this.emit();
    try {
      if (!this.context) {
        const { chromium } = await import('playwright');
        this.browser = await chromium.connectOverCDP(await this.options.cdpEndpoint());
        const context = this.browser.contexts()[0];
        if (!context) throw new Error('Brak kontekstu przeglądarki w CDP.');
        context.setDefaultNavigationTimeout(this.options.navigationTimeoutMs ?? DEFAULT_NAVIGATION_TIMEOUT_MS);
        this.browser.on('disconnected', () => {
          this.browser = null;
          this.context = null;
          this.state = 'error';
          this.lastError = 'Utracono połączenie z przeglądarką.';
          for (const hook of this.options.hooks ?? []) hook.onClosed?.();
          this.emit();
        });
        this.context = context;
      }
      for (const hook of this.options.hooks ?? []) {
        try {
          await hook.onLaunched?.(this.context);
        } catch (error) {
          this.lastError = `Nie udało się odtworzyć sesji: ${errorMessage(error)}`;
        }
      }
      this.state = 'running';
      this.emit();
      return this.context;
    } catch (error) {
      const message = `Nie udało się połączyć z przeglądarką: ${firstLine(errorMessage(error))}`;
      this.state = 'error';
      this.lastError = message;
      this.emit();
      throw new AppError('BROWSER_LAUNCH_FAILED', message, { cause: error });
    }
  }

  async launch(): Promise<BrowserStatus> {
    await this.ensureActivePage();
    return this.getStatus();
  }

  /** Zamyka wszystkie karty (przeglądarka pozostaje gotowa do ponownego otwarcia). */
  async close(): Promise<BrowserStatus> {
    const context = this.context;
    if (context && this.state === 'running') {
      this.state = 'closing';
      this.emit();
      for (const hook of this.options.hooks ?? []) {
        try {
          await hook.onClosing?.(context);
        } catch {
          // zapis sesji nie może blokować zamknięcia
        }
      }
    }
    for (const tab of [...this.tabs]) this.destroyTab(tab);
    for (const hook of this.options.hooks ?? []) hook.onClosed?.();
    this.state = 'stopped';
    this.lastError = null;
    this.emit();
    return this.getStatus();
  }

  /** Zamknięcie aplikacji: zapis sesji i rozłączenie Playwrighta. */
  async dispose(): Promise<void> {
    await this.close().catch(() => undefined);
    const browser = this.browser;
    this.browser = null;
    this.context = null;
    // connectOverCDP: close() rozłącza klienta, nie zamyka Chromium Electrona.
    await browser?.close().catch(() => undefined);
  }

  // ------------------------------------------------------------------ karty

  private webPreferences(): Electron.WebPreferences {
    return {
      partition: this.options.partition,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
      spellcheck: false,
      // odtwarzanie nie może zwalniać, gdy okno nie ma fokusu
      backgroundThrottling: false,
    };
  }

  private createTab(fromWebContents?: { webContents: WebContents; webPreferences: Electron.WebPreferences }): Tab {
    if (!this.window || this.window.isDestroyed()) throw new AppError('BROWSER_NOT_RUNNING', 'Okno aplikacji nie jest gotowe.');
    const view = fromWebContents
      ? new WebContentsView({ webContents: fromWebContents.webContents, webPreferences: fromWebContents.webPreferences })
      : new WebContentsView({ webPreferences: this.webPreferences() });
    const wc = view.webContents;
    const tab: Tab = { id: wc.id, view, targetId: webContentsTargetId(wc) };
    tab.targetId.catch(() => undefined);
    this.tabs.push(tab);
    this.window.contentView.addChildView(view);

    // Nowe okna (window.open, target=_blank) → nowa karta z zachowaniem window.opener.
    wc.setWindowOpenHandler(() => ({
      action: 'allow',
      createWindow: (options) => {
        const created = this.createTab({
          webContents: (options as { webContents: WebContents }).webContents,
          webPreferences: { ...(options.webPreferences ?? {}), ...this.webPreferences() },
        });
        this.activate(created.id);
        void this.refreshActivePage().catch(() => undefined);
        return created.view.webContents;
      },
    }));
    const update = () => this.emit();
    wc.on('page-title-updated', update);
    wc.on('did-start-loading', update);
    wc.on('did-stop-loading', update);
    wc.on('did-navigate', update);
    wc.on('did-navigate-in-page', update);
    wc.on('render-process-gone', (_e, details) => {
      this.lastError = `Karta przeglądarki uległa awarii (${details.reason}).`;
      this.emit();
    });
    wc.on('destroyed', () => this.removeTab(tab));
    this.layout();
    this.emit();
    return tab;
  }

  private destroyTab(tab: Tab): void {
    const wc = tab.view.webContents;
    if (!wc.isDestroyed()) wc.close();
    this.removeTab(tab);
  }

  private removeTab(tab: Tab): void {
    const index = this.tabs.indexOf(tab);
    if (index < 0) return;
    this.tabs.splice(index, 1);
    if (this.window && !this.window.isDestroyed()) this.window.contentView.removeChildView(tab.view);
    if (this.activeId === tab.id) {
      this.activeId = this.tabs[Math.max(0, index - 1)]?.id ?? null;
      this.activePageCache = null;
      if (this.activeId !== null) void this.refreshActivePage().catch(() => undefined);
    }
    this.layout();
    this.emit();
  }

  activate(id: number): BrowserStatus {
    if (!this.tabs.some((t) => t.id === id)) throw new AppError('NOT_FOUND', 'Karta nie istnieje.');
    this.activeId = id;
    this.layout();
    this.emit();
    return this.getStatus();
  }

  closeTab(id: number): BrowserStatus {
    const tab = this.tabs.find((t) => t.id === id);
    if (tab) this.destroyTab(tab);
    return this.getStatus();
  }

  /** Położenie obszaru przeglądarki w oknie (raportowane przez panel). */
  setViewport(viewport: Viewport): void {
    this.viewport = viewport;
    this.layout();
  }

  private layout(): void {
    const { x, y, width, height, visible } = this.viewport;
    for (const tab of this.tabs) {
      const show = visible && tab.id === this.activeId && width > 0 && height > 0;
      tab.view.setVisible(show);
      if (show) tab.view.setBounds({ x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height) });
    }
  }

  // ------------------------------------------------------------------ strony Playwrighta

  private targetOf(page: Page): Promise<string> {
    let id = this.pageTargets.get(page);
    if (!id) {
      id = (async () => {
        const cdp = await page.context().newCDPSession(page);
        try {
          const { targetInfo } = (await cdp.send('Target.getTargetInfo')) as { targetInfo: { targetId: string } };
          return targetInfo.targetId;
        } finally {
          await cdp.detach().catch(() => undefined);
        }
      })();
      this.pageTargets.set(page, id);
    }
    return id;
  }

  async isTestPage(page: Page): Promise<boolean> {
    if (page.url().startsWith('devtools://')) return false;
    const [target, panel] = await Promise.all([this.targetOf(page), this.panelTargetId ?? Promise.resolve('')]);
    return target !== panel;
  }

  /** Strona Playwrighta dla karty (pojawia się w CDP chwilę po utworzeniu widoku). */
  private async pageOf(tab: Tab): Promise<Page> {
    const context = await this.ensureContext();
    const targetId = await tab.targetId;
    const deadline = Date.now() + 10_000;
    while (Date.now() < deadline) {
      for (const page of context.pages()) {
        if (!page.isClosed() && (await this.targetOf(page).catch(() => '')) === targetId) return page;
      }
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new AppError('BROWSER_NOT_RUNNING', 'Nie udało się połączyć z kartą przeglądarki.');
  }

  /** Strona aktywnej karty – tylko gdy już zmapowana (synchronicznie). */
  getActivePage(): Page | null {
    const tab = this.activeTab();
    if (!tab || !this.context) return null;
    return this.activePageCache?.tabId === tab.id && !this.activePageCache.page.isClosed() ? this.activePageCache.page : null;
  }

  private activePageCache: { tabId: number; page: Page } | null = null;

  async ensureActivePage(): Promise<Page> {
    await this.ensureContext();
    let tab = this.activeTab();
    if (!tab) {
      tab = this.createTab();
      this.activeId = tab.id;
      this.layout();
      await tab.view.webContents.loadURL('about:blank');
    }
    const page = await this.pageOf(tab);
    this.activePageCache = { tabId: tab.id, page };
    this.emit();
    return page;
  }

  /** Aktualizacja mapowania aktywnej karty (np. po przełączeniu karty). */
  async refreshActivePage(): Promise<Page | null> {
    const tab = this.activeTab();
    if (!tab || !this.context) return null;
    const page = await this.pageOf(tab);
    this.activePageCache = { tabId: tab.id, page };
    return page;
  }

  // ------------------------------------------------------------------ nawigacja

  async navigate(rawUrl: string): Promise<BrowserStatus> {
    const url = normalizeUserUrl(rawUrl);
    const page = await this.ensureActivePage();
    for (const listener of this.navigationListeners) await listener(page, url);
    try {
      await page.goto(url, { waitUntil: 'domcontentloaded' });
    } catch (error) {
      const message = `Nie udało się otworzyć ${url}: ${firstLine(errorMessage(error)).replace(/^page\.goto:\s*/, '')}`;
      throw new AppError('NAVIGATION_FAILED', message, { cause: error });
    }
    this.lastError = null;
    this.emit();
    return this.getStatus();
  }

  back(): BrowserStatus {
    const wc = this.activeTab()?.view.webContents;
    if (wc && wc.navigationHistory.canGoBack()) wc.navigationHistory.goBack();
    return this.getStatus();
  }

  forward(): BrowserStatus {
    const wc = this.activeTab()?.view.webContents;
    if (wc && wc.navigationHistory.canGoForward()) wc.navigationHistory.goForward();
    return this.getStatus();
  }

  reload(): BrowserStatus {
    this.activeTab()?.view.webContents.reload();
    return this.getStatus();
  }

  /** Fokus na stronie (np. po kliknięciu „Wskaż element”). */
  focus(): void {
    this.activeTab()?.view.webContents.focus();
  }
}
