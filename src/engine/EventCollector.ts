import type { BrowserContext, Frame, Page } from 'playwright';
import { z } from 'zod';
import { LocatorSchema } from '../shared/scenario.schema';
import { injectedSource, RECORDER_BINDING } from './injected/injectedSource';
import type { InPageEvent } from './injected/recorderScript';

/**
 * Zbiera zdarzenia z przeglądarki i zamienia je na znormalizowane
 * zdarzenia Recordera. Dane z przeglądarki są NIEZAUFANE – walidowane Zod.
 */

const ElementInfoSchema = z.object({
  tag: z.string().max(64),
  role: z.string().max(64).nullable(),
  name: z.string().max(1000),
  inputType: z.string().max(64).nullable(),
  text: z.string().max(1000),
});

const InPageEventSchema = z.object({
  kind: z.enum(['click', 'dblclick', 'input', 'change', 'blur', 'submit', 'select', 'check', 'upload', 'press']),
  key: z.number().int().positive().nullable(),
  info: ElementInfoSchema.nullable(),
  candidates: z.array(z.object({ locator: LocatorSchema, count: z.number().int() })).max(40),
  value: z.string().max(100_000).optional(),
  sensitive: z.boolean().optional(),
  secretName: z.string().max(64).optional(),
  options: z.array(z.object({ value: z.string().max(1000), label: z.string().max(1000) })).max(100).optional(),
  checked: z.boolean().optional(),
  files: z.array(z.union([
    z.string().max(255),
    z.strictObject({ name: z.string().min(1).max(255), mimeType: z.string().max(255), data: z.string().max(35_000_000) }),
  ])).max(20).optional(),
  uploadError: z.string().max(2000).optional(),
  pressKey: z.string().max(40).optional(),
  button: z.number().int().optional(),
  modifiers: z.array(z.string().max(16)).max(5).optional(),
  at: z.number(),
}).superRefine((event, ctx) => {
  const encodedBytes = (event.files ?? []).reduce((total, file) => total + (typeof file === 'string' ? 0 : file.data.length), 0);
  if (encodedBytes > 35_000_000) ctx.addIssue({ code: 'custom', message: 'Łączny rozmiar plików przekracza limit.' });
}) satisfies z.ZodType<InPageEvent>;

/** Źródło wywołania bindingu (typ nie jest eksportowany publicznie przez Playwright). */
interface BindingSource {
  context: BrowserContext;
  page: Page;
  frame: Frame;
}

export type ValidInPageEvent = z.infer<typeof InPageEventSchema>;

/** Dane potrzebne do odnalezienia elementu w przeglądarce (dla weryfikacji selektorów). */
export interface ElementRef {
  frame: Frame;
  key: number;
}

export type CollectedEvent =
  | { kind: 'dom'; page: Page; frame: Frame; event: ValidInPageEvent; element: ElementRef | null }
  | { kind: 'pageOpened'; page: Page; opener: Page | null }
  | { kind: 'pageClosed'; page: Page };

export type CollectedEventListener = (event: CollectedEvent) => void;

/** Czy strona należy do testowanej aplikacji (np. nie jest panelem aplikacji osadzonym w tym samym Chromium). */
export type PageFilter = (page: Page) => boolean | Promise<boolean>;

export class EventCollector {
  private readonly listeners = new Set<CollectedEventListener>();
  private readonly attached = new WeakSet<BrowserContext>();
  private readonly attachedPages = new WeakSet<Page>();
  private pageFilter: PageFilter = () => true;
  private readonly frameIds = new WeakMap<Frame, number>();
  private nextFrameId = 1;
  private queue: Promise<void> = Promise.resolve();
  private readonly log: (message: string) => void;

  constructor(log: (message: string) => void = () => undefined) {
    this.log = log;
  }

  onEvent(listener: CollectedEventListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Stały identyfikator ramki – klucze elementów są unikalne tylko w obrębie ramki. */
  frameId(frame: Frame): number {
    let id = this.frameIds.get(frame);
    if (id === undefined) {
      id = this.nextFrameId++;
      this.frameIds.set(frame, id);
    }
    return id;
  }

  private emit(event: CollectedEvent): void {
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch (error) {
        this.log(`EventCollector: błąd słuchacza: ${String(error)}`);
      }
    }
  }

  setPageFilter(filter: PageFilter): void {
    this.pageFilter = filter;
  }

  /**
   * Instaluje rejestrator w stronach kontekstu: binding + skrypt we wszystkich
   * (także istniejących) ramkach. Instalacja jest per strona (a nie per kontekst),
   * bo w trybie osadzonym kontekst CDP zawiera również panel aplikacji.
   */
  async attach(context: BrowserContext): Promise<void> {
    if (this.attached.has(context)) return;
    this.attached.add(context);
    context.on('page', (page) => void this.attachPage(page, true));
    for (const page of context.pages()) await this.attachPage(page, false);
  }

  /** Instaluje rejestrator w jednej stronie (idempotentne). */
  async attachPage(page: Page, announce: boolean): Promise<void> {
    if (this.attachedPages.has(page)) return;
    let accepted = false;
    try {
      accepted = await this.pageFilter(page);
    } catch {
      accepted = false;
    }
    if (!accepted || this.attachedPages.has(page) || page.isClosed()) return;
    this.attachedPages.add(page);
    try {
      await page.exposeBinding(RECORDER_BINDING, (source: BindingSource, payload: unknown) => {
        // kolejność przetwarzania = kolejność nadejścia
        this.queue = this.queue.then(() => this.handleBinding(source, payload));
        return undefined;
      });
      await page.addInitScript({ content: this.source });
    } catch (error) {
      if (!page.isClosed()) this.log(`EventCollector: instalacja w karcie nie powiodła się: ${String(error)}`);
      return;
    }
    this.trackPage(page, announce);
    for (const frame of page.frames()) await this.ensureInstalled(frame);
  }

  private readonly source = injectedSource();

  /**
   * Instalacja w ramce niezależnie od addInitScript – Playwright nie zawsze
   * wykonuje skrypt inicjalizacyjny dla pierwszego dokumentu okna otwartego
   * przez window.open. Skrypt jest idempotentny (strażnik na dokumencie).
   */
  private async ensureInstalled(frame: Frame): Promise<void> {
    await frame.evaluate(this.source).catch(() => undefined);
  }

  private trackPage(page: Page, announce = true): void {
    page.on('framenavigated', (frame) => void this.ensureInstalled(frame));
    page.on('domcontentloaded', () => {
      for (const frame of page.frames()) void this.ensureInstalled(frame);
    });
    page.on('close', () => this.emit({ kind: 'pageClosed', page }));
    if (!announce) return;
    void page
      .opener()
      .catch(() => null)
      .then((opener) => this.emit({ kind: 'pageOpened', page, opener }));
  }

  private async handleBinding(source: BindingSource, payload: unknown): Promise<void> {
    const parsed = InPageEventSchema.safeParse(payload);
    if (!parsed.success) {
      this.log(`EventCollector: odrzucono niepoprawne zdarzenie ze strony: ${parsed.error.issues[0]?.message ?? ''}`);
      return;
    }
    const { page, frame } = source;
    if (!page) return;
    const event = parsed.data;
    this.emit({
      kind: 'dom',
      page,
      frame,
      event,
      element: event.key !== null ? { frame, key: event.key } : null,
    });
  }

  /** Czeka, aż wszystkie otrzymane zdarzenia zostaną przekazane słuchaczom. */
  async drain(): Promise<void> {
    await this.queue;
  }
}
