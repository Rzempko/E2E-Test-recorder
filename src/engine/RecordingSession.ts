import type { BrowserContext, Page } from 'playwright';
import type { RecorderStatus } from '../shared/recording';
import type { Step } from '../shared/scenario.schema';
import { EventCollector, type CollectedEvent, type ElementRef } from './EventCollector';
import { Recorder } from './Recorder';
import { SelectorEngine } from './SelectorEngine';

/**
 * Łączy EventCollector (zdarzenia z przeglądarki), SelectorEngine
 * (wybór selektorów) i Recorder (grupowanie w kroki).
 *
 * Implementuje hooki cyklu życia przeglądarki: rejestrator instalowany jest
 * przy każdym uruchomieniu kontekstu, a nagrywanie zatrzymywane, gdy
 * przeglądarka zostanie zamknięta.
 */
export class RecordingSession {
  readonly collector: EventCollector;
  readonly selectors = new SelectorEngine();
  readonly recorder: Recorder<Page, ElementRef>;

  constructor(
    log: (message: string) => void = () => undefined,
    storeUpload?: (file: { name: string; mimeType: string; data: string }) => Promise<string>,
  ) {
    this.collector = new EventCollector(log);
    this.recorder = new Recorder<Page, ElementRef>({
      resolver: { resolve: (ref, candidates) => this.selectors.resolveRecorded(ref, candidates) },
      ...(storeUpload ? { storeUpload } : {}),
      log,
    });
    this.collector.onEvent((event) => this.forward(event));
  }

  private forward(event: CollectedEvent): void {
    switch (event.kind) {
      case 'dom':
        void this.recorder.handle({
          kind: 'dom',
          page: event.page,
          elementKey: event.element ? `${this.collector.frameId(event.element.frame)}:${event.element.key}` : null,
          ref: event.element,
          event: event.event,
        });
        return;
      case 'pageOpened':
        void this.recorder.handle({ kind: 'pageOpened', page: event.page, opener: event.opener });
        return;
      case 'pageClosed':
        void this.recorder.handle({ kind: 'pageClosed', page: event.page });
        return;
    }
  }

  // ------------------------------------------------------ hooki przeglądarki

  async onLaunched(context: BrowserContext): Promise<void> {
    await this.collector.attach(context);
  }

  onClosed(): void {
    if (this.recorder.isActive()) void this.recorder.stop();
  }

  /** Nawigacja z paska adresu aplikacji – zapisywana jako krok `navigate`. */
  async userNavigated(page: Page, url: string): Promise<void> {
    await this.collector.drain();
    await this.recorder.handle({ kind: 'userNavigate', page, url });
  }

  // ------------------------------------------------------ sterowanie

  async start(page: Page, baseUrl?: string | null): Promise<RecorderStatus> {
    await this.collector.drain();
    await this.recorder.stop();
    this.recorder.start({ page, url: page.url(), baseUrl: baseUrl ?? null });
    return this.recorder.getStatus();
  }

  async pause(): Promise<RecorderStatus> {
    await this.collector.drain();
    await this.recorder.pause();
    return this.recorder.getStatus();
  }

  async addSteps(steps: Step[]): Promise<RecorderStatus> {
    await this.collector.drain();
    await this.recorder.addSteps(steps);
    return this.recorder.getStatus();
  }

  async resume(): Promise<RecorderStatus> {
    await this.recorder.resume();
    return this.recorder.getStatus();
  }

  async stop(): Promise<{ status: RecorderStatus; steps: Step[] }> {
    await this.collector.drain();
    const status = this.recorder.getStatus();
    const steps = await this.recorder.stop();
    const final = this.recorder.getStatus();
    return { status: { ...final, baseUrl: status.baseUrl, startedAt: status.startedAt }, steps };
  }

  /** Czeka na przetworzenie wszystkich zdarzeń (testy, zatrzymanie). */
  async settle(): Promise<void> {
    await this.collector.drain();
    await this.recorder.idle();
  }
}
