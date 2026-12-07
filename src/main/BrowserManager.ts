import { mkdirSync } from 'node:fs';
import type { BrowserContext, Page } from 'playwright';
import { AppError, errorMessage, firstLine } from '../shared/errors';
import type { BrowserState, BrowserStatus } from '../shared/types';
import { normalizeUserUrl } from '../shared/url';
import type { BrowserHost, BrowserLifecycleHooks, StatusListener, UserNavigationListener } from './BrowserHost';

export type { BrowserLifecycleHooks } from './BrowserHost';

/**
 * Zarządza jedną instancją Chromium uruchomioną przez Playwright
 * w trybie persistent context (trwały profil = trwała sesja).
 */

export interface BrowserManagerOptions {
  profileDir: string;
  headless?: boolean;
  /** Ścieżka do pliku wykonywalnego Chromium; domyślnie Chromium Playwrighta. */
  executablePath?: string;
  navigationTimeoutMs?: number;
  hooks?: BrowserLifecycleHooks[];
  /** Dodatkowe argumenty Chromium (np. port debugowania w testach automatycznych). */
  extraArgs?: string[];
}

const DEFAULT_NAVIGATION_TIMEOUT_MS = 30_000;

export class BrowserManager implements BrowserHost {
  private readonly options: BrowserManagerOptions;
  private context: BrowserContext | null = null;
  private state: BrowserState = 'stopped';
  private lastError: string | null = null;
  private activePage: Page | null = null;
  private launchPromise: Promise<BrowserContext> | null = null;
  private closePromise: Promise<void> | null = null;
  private readonly listeners = new Set<StatusListener>();
  private readonly navigationListeners = new Set<UserNavigationListener>();

  constructor(options: BrowserManagerOptions) {
    this.options = options;
  }

  // ---------------------------------------------------------------- status

  onStatus(listener: StatusListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  onUserNavigation(listener: UserNavigationListener): () => void {
    this.navigationListeners.add(listener);
    return () => this.navigationListeners.delete(listener);
  }

  getStatus(): BrowserStatus {
    const page = this.activePage && !this.activePage.isClosed() ? this.activePage : null;
    const pages = this.context ? this.context.pages() : [];
    return {
      state: this.state,
      activeUrl: page ? page.url() : null,
      activeTitle: null,
      pageCount: pages.length,
      error: this.lastError,
      tabs: pages.map((p, i) => ({ id: i + 1, title: '', url: p.url(), active: p === page, loading: false })),
      canGoBack: false,
      canGoForward: false,
    };
  }

  async isTestPage(): Promise<boolean> {
    return true;
  }

  /** Status wraz z tytułem aktywnej strony (wymaga zapytania do przeglądarki). */
  async getDetailedStatus(): Promise<BrowserStatus> {
    const status = this.getStatus();
    const page = this.activePage;
    if (page && !page.isClosed()) {
      try {
        status.activeTitle = await page.title();
      } catch {
        // strona w trakcie nawigacji – tytuł chwilowo niedostępny
      }
    }
    return status;
  }

  isRunning(): boolean {
    return this.state === 'running' && this.context !== null;
  }

  getContext(): BrowserContext | null {
    return this.isRunning() ? this.context : null;
  }

  getActivePage(): Page | null {
    return this.activePage && !this.activePage.isClosed() ? this.activePage : null;
  }

  private setState(state: BrowserState, error: string | null = this.lastError): void {
    this.state = state;
    this.lastError = error;
    this.emit();
  }

  private emit(): void {
    const status = this.getStatus();
    void this.getDetailedStatus()
      .then((detailed) => {
        for (const l of this.listeners) l(detailed);
      })
      .catch(() => {
        for (const l of this.listeners) l(status);
      });
  }

  // ---------------------------------------------------------------- launch

  async launch(): Promise<BrowserStatus> {
    await this.ensureContext();
    return this.getDetailedStatus();
  }

  private async ensureContext(): Promise<BrowserContext> {
    if (this.closePromise) await this.closePromise;
    if (this.context && this.state === 'running') return this.context;
    if (this.launchPromise) return this.launchPromise;

    this.launchPromise = this.doLaunch().finally(() => {
      this.launchPromise = null;
    });
    return this.launchPromise;
  }

  private async doLaunch(): Promise<BrowserContext> {
    this.setState('launching', null);
    const headless = this.options.headless ?? false;
    let context: BrowserContext;
    try {
      mkdirSync(this.options.profileDir, { recursive: true });
      // Ładowanie leniwe – Playwright potrzebny dopiero przy uruchomieniu przeglądarki.
      const { chromium } = await import('playwright');
      context = await chromium.launchPersistentContext(this.options.profileDir, {
        headless,
        // Pełne Chromium także w trybie headless (nowy headless) – paczka aplikacji
        // zawiera tylko tę przeglądarkę, bez osobnego chromium-headless-shell.
        ...(this.options.executablePath ? { executablePath: this.options.executablePath } : { channel: 'chromium' }),
        // W trybie okienkowym strona ma rozmiar okna (zmiana rozmiaru działa naturalnie).
        viewport: headless ? { width: 1280, height: 800 } : null,
        acceptDownloads: true,
        args: [...(headless ? [] : ['--start-maximized']), ...(this.options.extraArgs ?? [])],
      });
    } catch (error) {
      const message = describeLaunchError(error);
      this.setState('error', message);
      throw new AppError('BROWSER_LAUNCH_FAILED', message, { cause: error });
    }

    this.context = context;
    context.setDefaultNavigationTimeout(this.options.navigationTimeoutMs ?? DEFAULT_NAVIGATION_TIMEOUT_MS);
    context.on('page', (page) => this.trackPage(page));
    context.on('close', () => this.handleContextClosed());
    for (const page of context.pages()) this.trackPage(page);

    try {
      for (const hook of this.options.hooks ?? []) await hook.onLaunched?.(context);
    } catch (error) {
      // Błąd odtwarzania sesji nie blokuje pracy przeglądarki – tylko informujemy.
      this.lastError = `Nie udało się odtworzyć sesji: ${errorMessage(error)}`;
    }

    this.setState('running');
    return context;
  }

  private trackPage(page: Page): void {
    this.activePage = page;
    page.on('framenavigated', (frame) => {
      if (frame === page.mainFrame()) this.emit();
    });
    page.on('load', () => this.emit());
    page.on('crash', () => {
      this.lastError = 'Karta przeglądarki uległa awarii.';
      this.emit();
    });
    page.on('close', () => {
      if (this.activePage === page) {
        const remaining = this.context?.pages().filter((p) => !p.isClosed()) ?? [];
        this.activePage = remaining[remaining.length - 1] ?? null;
      }
      this.emit();
      // Użytkownik zamknął ostatnią kartę – zamykamy przeglądarkę, żeby
      // nie zostawiać procesu Chromium bez okna.
      if (this.state === 'running' && this.context && this.context.pages().length === 0) {
        void this.close().catch(() => undefined);
      }
    });
    this.emit();
  }

  private handleContextClosed(): void {
    // Zamknięcie spoza aplikacji (użytkownik zamknął okno, awaria procesu).
    this.context = null;
    this.activePage = null;
    for (const hook of this.options.hooks ?? []) hook.onClosed?.();
    if (this.state !== 'closing') this.setState('stopped');
  }

  // ---------------------------------------------------------------- close

  async close(): Promise<BrowserStatus> {
    if (this.launchPromise) {
      try {
        await this.launchPromise;
      } catch {
        // uruchamianie zakończyło się błędem – nie ma czego zamykać
      }
    }
    if (this.closePromise) {
      await this.closePromise;
      return this.getStatus();
    }
    const context = this.context;
    if (!context) {
      if (this.state !== 'stopped') this.setState('stopped', null);
      return this.getStatus();
    }
    this.closePromise = (async () => {
      this.setState('closing');
      try {
        for (const hook of this.options.hooks ?? []) {
          try {
            await hook.onClosing?.(context);
          } catch {
            // zapis sesji nie może blokować zamknięcia
          }
        }
        await context.close();
      } finally {
        this.context = null;
        this.activePage = null;
        this.setState('stopped', null);
      }
    })().finally(() => {
      this.closePromise = null;
    });
    await this.closePromise;
    return this.getStatus();
  }

  /** Aktywna karta; uruchamia przeglądarkę i otwiera kartę, jeśli trzeba. */
  async ensureActivePage(): Promise<Page> {
    const context = await this.ensureContext();
    const page = this.getActivePage() ?? (await context.newPage());
    this.activePage = page;
    return page;
  }

  // ---------------------------------------------------------------- navigation

  /** Przechodzi pod adres w aktywnej karcie; uruchamia przeglądarkę, jeśli trzeba. */
  async navigate(rawUrl: string): Promise<BrowserStatus> {
    const url = normalizeUserUrl(rawUrl);
    const context = await this.ensureContext();
    let page = this.getActivePage();
    if (!page) page = await context.newPage();
    this.activePage = page;
    for (const listener of this.navigationListeners) await listener(page, url);
    try {
      await page.goto(url, { waitUntil: 'domcontentloaded' });
    } catch (error) {
      const message = `Nie udało się otworzyć ${url}: ${firstLine(errorMessage(error)).replace(/^page\.goto:\s*/, '')}`;
      throw new AppError('NAVIGATION_FAILED', message, { cause: error });
    }
    if (!(this.options.headless ?? false)) {
      await page.bringToFront().catch(() => undefined);
    }
    this.lastError = null;
    this.emit();
    return this.getDetailedStatus();
  }
}

function describeLaunchError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  if (/Executable doesn't exist|browserType\.launch.*not found/i.test(message)) {
    return 'Nie znaleziono przeglądarki Chromium. W trybie deweloperskim uruchom „npm run browsers:install”.';
  }
  if (/ProcessSingleton|profile.*in use|SingletonLock/i.test(message)) {
    return 'Profil przeglądarki jest używany przez inny proces (czy aplikacja nie jest uruchomiona dwukrotnie?).';
  }
  return `Nie udało się uruchomić przeglądarki: ${firstLine(message)}`;
}
