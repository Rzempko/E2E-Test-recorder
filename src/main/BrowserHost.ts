import type { BrowserContext, Page } from 'playwright';
import type { BrowserStatus } from '../shared/types';

/**
 * Przeglądarka, w której nagrywamy i odtwarzamy scenariusze.
 *
 * Implementacje:
 *  - EmbeddedBrowser – karty WebContentsView osadzone w oknie aplikacji,
 *    sterowane przez Playwright po CDP (tryb aplikacji),
 *  - BrowserManager – osobne Chromium uruchamiane przez Playwright
 *    (testy integracyjne silnika, tryb bez Electrona).
 */
export interface BrowserLifecycleHooks {
  /** Po połączeniu z przeglądarką, przed zgłoszeniem stanu „running”. */
  onLaunched?(context: BrowserContext): Promise<void>;
  /** Przed zamknięciem przeglądarki z aplikacji. */
  onClosing?(context: BrowserContext): Promise<void>;
  /** Po zamknięciu – z dowolnej przyczyny. */
  onClosed?(): void;
}

export type StatusListener = (status: BrowserStatus) => void;
/** Nawigacja zlecona z paska adresu aplikacji (a nie kliknięciem w stronie). */
export type UserNavigationListener = (page: Page, url: string) => Promise<void> | void;

export interface BrowserHost {
  launch(): Promise<BrowserStatus>;
  close(): Promise<BrowserStatus>;
  navigate(rawUrl: string): Promise<BrowserStatus>;
  getStatus(): BrowserStatus;
  getDetailedStatus(): Promise<BrowserStatus>;
  isRunning(): boolean;
  getContext(): BrowserContext | null;
  getActivePage(): Page | null;
  /** Aktywna karta; uruchamia przeglądarkę / otwiera kartę, jeśli trzeba. */
  ensureActivePage(): Promise<Page>;
  onStatus(listener: StatusListener): () => void;
  onUserNavigation(listener: UserNavigationListener): () => void;
  /** Czy strona jest kartą testowanej aplikacji (np. nie panelem aplikacji). */
  isTestPage(page: Page): Promise<boolean>;
}
