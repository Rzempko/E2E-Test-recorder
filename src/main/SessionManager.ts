import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, relative, isAbsolute } from 'node:path';
import type { BrowserContext } from 'playwright';
import { z } from 'zod';
import { AppError, errorMessage } from '../shared/errors';
import type { SessionStatus } from '../shared/types';
import type { BrowserLifecycleHooks } from './BrowserHost';

/**
 * Utrzymanie zalogowanej sesji między uruchomieniami aplikacji.
 *
 * Cookies trwałe i localStorage przechowuje sam profil Chromium.
 * Chromium NIE zachowuje jednak cookies sesyjnych (bez daty wygaśnięcia)
 * po zamknięciu przeglądarki, a większość systemów biznesowych trzyma
 * w nich identyfikator sesji. Dlatego SessionManager:
 *  - okresowo i przy zamknięciu zapisuje cookies sesyjne do pliku
 *    w katalogu konfiguracji (opcjonalnie szyfrowanego – safeStorage),
 *  - po uruchomieniu przeglądarki przywraca je do kontekstu.
 *
 * Plik nigdy nie trafia do eksportu scenariuszy.
 */

export interface SecretCodec {
  readonly kind: string;
  encode(plain: string): string;
  decode(encoded: string): string;
}

export const plainCodec: SecretCodec = {
  kind: 'none',
  encode: (s) => s,
  decode: (s) => s,
};

export type StoredCookie = z.infer<typeof CookieSchema>;

/**
 * Dostęp do cookies przeglądarki. Dwie implementacje: kontekst Playwrighta
 * (przeglądarka uruchamiana przez Playwright) i sesja Electrona (przeglądarka
 * osadzona w oknie aplikacji – jej cookies nie są widoczne przez CDP kontekstu).
 */
export interface CookieStore {
  all(): Promise<StoredCookie[]>;
  forUrl(url: string): Promise<StoredCookie[]>;
  add(cookies: StoredCookie[]): Promise<void>;
}

export function playwrightCookieStore(context: BrowserContext): CookieStore {
  return {
    all: () => context.cookies(),
    forUrl: (url) => context.cookies(url),
    add: (cookies) => context.addCookies(cookies),
  };
}

export interface SessionManagerOptions {
  configRoot: string;
  profileDir: string;
  sessionCookiesFile: string;
  codec?: SecretCodec;
  snapshotIntervalMs?: number;
  log?: (message: string) => void;
  /** Źródło cookies dla kontekstu; domyślnie kontekst Playwrighta. */
  cookieStore?: (context: BrowserContext) => CookieStore;
  /**
   * Czyszczenie danych przeglądarki „na żywo” (przeglądarka osadzona – profil
   * jest używany przez proces aplikacji, więc katalogu nie można usunąć).
   */
  clearStorage?: () => Promise<void>;
}

const CookieSchema = z.object({
  name: z.string(),
  value: z.string(),
  domain: z.string(),
  path: z.string(),
  expires: z.number(),
  httpOnly: z.boolean(),
  secure: z.boolean(),
  sameSite: z.enum(['Strict', 'Lax', 'None']),
});

const SessionFileSchema = z.object({
  version: z.literal(1),
  codec: z.string(),
  savedAt: z.string(),
  data: z.string(),
});

const PROFILE_DIRNAME = 'browser-profile';
const DEFAULT_SNAPSHOT_INTERVAL_MS = 15_000;

export class SessionManager implements BrowserLifecycleHooks {
  private readonly options: SessionManagerOptions;
  private readonly codec: SecretCodec;
  private timer: NodeJS.Timeout | null = null;

  constructor(options: SessionManagerOptions) {
    this.options = options;
    this.codec = options.codec ?? plainCodec;
  }

  // ------------------------------------------------------ BrowserLifecycleHooks

  async onLaunched(context: BrowserContext): Promise<void> {
    await this.restoreSessionCookies(context);
    this.startSnapshots(context);
  }

  async onClosing(context: BrowserContext): Promise<void> {
    this.stopSnapshots();
    await this.snapshot(context);
  }

  onClosed(): void {
    this.stopSnapshots();
  }

  // ------------------------------------------------------ persistence

  private startSnapshots(context: BrowserContext): void {
    this.stopSnapshots();
    const interval = this.options.snapshotIntervalMs ?? DEFAULT_SNAPSHOT_INTERVAL_MS;
    this.timer = setInterval(() => {
      void this.snapshot(context).catch((error) => this.options.log?.(`Zapis sesji: ${errorMessage(error)}`));
    }, interval);
    this.timer.unref();
  }

  private stopSnapshots(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** Zapisuje cookies sesyjne kontekstu do pliku (atomowo). */
  private store(context: BrowserContext): CookieStore {
    return (this.options.cookieStore ?? playwrightCookieStore)(context);
  }

  async snapshot(context: BrowserContext): Promise<number> {
    const cookies = await this.store(context).all();
    const sessionCookies = cookies.filter((c) => c.expires === -1);
    const file = this.options.sessionCookiesFile;
    if (sessionCookies.length === 0) {
      rmSync(file, { force: true });
      return 0;
    }
    const payload = {
      version: 1 as const,
      codec: this.codec.kind,
      savedAt: new Date().toISOString(),
      data: this.codec.encode(JSON.stringify(sessionCookies)),
    };
    mkdirSync(dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    writeFileSync(tmp, JSON.stringify(payload), { encoding: 'utf8', mode: 0o600 });
    renameSync(tmp, file);
    return sessionCookies.length;
  }

  /** Przywraca zapisane cookies sesyjne; nie nadpisuje cookies już obecnych w profilu. */
  async restoreSessionCookies(context: BrowserContext): Promise<number> {
    const file = this.options.sessionCookiesFile;
    if (!existsSync(file)) return 0;
    let saved: z.infer<typeof CookieSchema>[];
    try {
      const parsed = SessionFileSchema.parse(JSON.parse(readFileSync(file, 'utf8')));
      if (parsed.codec !== this.codec.kind) {
        this.options.log?.('Plik sesji zapisano innym mechanizmem szyfrowania – pominięto.');
        return 0;
      }
      saved = z.array(CookieSchema).parse(JSON.parse(this.codec.decode(parsed.data)));
    } catch (error) {
      this.options.log?.(`Uszkodzony plik sesji – pominięto: ${errorMessage(error)}`);
      rmSync(file, { force: true });
      return 0;
    }
    const store = this.store(context);
    const existing = await store.all();
    const key = (c: { name: string; domain: string; path: string }) => `${c.name}\u0000${c.domain}\u0000${c.path}`;
    const present = new Set(existing.map(key));
    const toAdd = saved.filter((c) => !present.has(key(c)));
    if (toAdd.length > 0) await store.add(toAdd);
    return toAdd.length;
  }

  // ------------------------------------------------------ status

  /**
   * Sprawdza obecność cookies dla domeny. To heurystyka: obecność cookies
   * nie gwarantuje ważności sesji po stronie serwera, ale ich brak oznacza
   * na pewno konieczność zalogowania.
   */
  async checkSession(context: BrowserContext | null, url: string | null): Promise<SessionStatus> {
    const checkedAt = new Date().toISOString();
    if (!context) return { state: 'browserStopped', origin: null, cookieCount: 0, checkedAt };
    if (!url || !/^https?:/i.test(url)) return { state: 'noPage', origin: null, cookieCount: 0, checkedAt };
    const origin = new URL(url).origin;
    const cookies = await this.store(context).forUrl(origin);
    return { state: cookies.length > 0 ? 'active' : 'none', origin, cookieCount: cookies.length, checkedAt };
  }

  // ------------------------------------------------------ clearing

  /**
   * Usuwa profil przeglądarki i zapisane cookies sesyjne.
   * Wymaga zamkniętej przeglądarki (pilnuje tego wywołujący).
   */
  async clearProfile(): Promise<void> {
    const { profileDir, configRoot, sessionCookiesFile, clearStorage } = this.options;
    if (clearStorage) {
      try {
        await clearStorage();
        rmSync(sessionCookiesFile, { force: true });
      } catch (error) {
        throw new AppError('PROFILE_CLEAR_FAILED', `Nie udało się wyczyścić danych przeglądarki: ${errorMessage(error)}`, { cause: error });
      }
      return;
    }
    // Zabezpieczenie przed usunięciem niewłaściwego katalogu.
    const rel = relative(configRoot, profileDir);
    if (basename(profileDir) !== PROFILE_DIRNAME || rel.startsWith('..') || isAbsolute(rel) || rel === '') {
      throw new AppError('PROFILE_CLEAR_FAILED', `Odmowa usunięcia katalogu spoza konfiguracji: ${profileDir}`);
    }
    try {
      rmSync(profileDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
      rmSync(sessionCookiesFile, { force: true });
    } catch (error) {
      throw new AppError('PROFILE_CLEAR_FAILED', `Nie udało się wyczyścić profilu: ${errorMessage(error)}`, {
        cause: error,
      });
    }
  }
}
