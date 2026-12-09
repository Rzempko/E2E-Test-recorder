import { newStepId } from '../shared/ids';
import type { RecordedStep, RecorderState, RecorderStatus, StepWarning } from '../shared/recording';
import { ModifierSchema, type Modifier, type Step, type Target, type TextValue } from '../shared/scenario.schema';
import { originOf, toScenarioUrl } from '../shared/scenarioUrl';
import type { ValidInPageEvent } from './EventCollector';
import type { InPageCandidate } from './injected/selectorGenerator';

/**
 * Zamienia strumień zdarzeń na logiczne kroki scenariusza.
 *
 * Zasady grupowania:
 *  - seria `input` w jednym polu = JEDEN krok `fill` z wartością końcową;
 *    krok zatwierdzany jest przy change/blur/submit/Enter lub dowolnej innej akcji,
 *  - kliknięcia w pola tekstowe, selecty, checkboxy i ich etykiety nie są krokami
 *    (filtruje je skrypt w stronie) – zapisują je zdarzenia input/change,
 *  - dwuklik zastępuje poprzedzające go dwa kliknięcia,
 *  - ponowna zmiana tego samego checkboxa zastępuje poprzedni krok,
 *  - nawigacja wywołana kliknięciem NIE jest krokiem; krokiem jest tylko
 *    nawigacja z paska adresu aplikacji,
 *  - nowa karta otwarta kliknięciem dostaje alias (popup-N), a kliknięcie – `opensPage`.
 *
 * Klasa nie zależy od Playwrighta: strony to dowolne obiekty-klucze, a
 * rozwiązywanie selektorów jest wstrzykiwane (TargetResolver).
 */

export type RecorderInput<P extends object, R> =
  | { kind: 'dom'; page: P; elementKey: string | null; ref: R | null; event: ValidInPageEvent }
  | { kind: 'userNavigate'; page: P; url: string }
  | { kind: 'pageOpened'; page: P; opener: P | null }
  | { kind: 'pageClosed'; page: P };

export interface TargetResolver<R> {
  resolve(ref: R | null, candidates: InPageCandidate[]): Promise<{ target: Target; warnings: StepWarning[] }>;
}

export interface RecorderOptions<R> {
  resolver: TargetResolver<R>;
  storeUpload?: (file: { name: string; mimeType: string; data: string }) => Promise<string>;
  now?: () => number;
  log?: (message: string) => void;
}

export interface StartOptions<P> {
  page: P;
  /** Bieżący adres strony – staje się pierwszym krokiem `navigate`. */
  url?: string | null;
  /** Adres bazowy środowiska; domyślnie origin bieżącej strony. */
  baseUrl?: string | null;
}

interface InternalStep<P> {
  recorded: RecordedStep;
  page: P;
  elementKey: string | null;
  at: number;
}

interface PendingFill<P, R> {
  page: P;
  elementKey: string;
  ref: R | null;
  candidates: InPageCandidate[];
  value: TextValue;
  sensitive: boolean;
  truncated: boolean;
}

const MAX_VALUE = 10_000;
const POPUP_LINK_WINDOW_MS = 10_000;
const KEY_RE = /^[\w+\-]{1,40}$/;

export type RecorderListener = (status: RecorderStatus) => void;

export class Recorder<P extends object, R> {
  private readonly resolver: TargetResolver<R>;
  private readonly storeUpload?: RecorderOptions<R>['storeUpload'];
  private readonly now: () => number;
  private readonly log: (message: string) => void;
  private state: RecorderState = 'idle';
  private steps: InternalStep<P>[] = [];
  private pending: PendingFill<P, R> | null = null;
  private aliases = new Map<P, string>();
  private pageWarnings = new Map<P, StepWarning>();
  private popupCounter = 0;
  private tabCounter = 0;
  private baseUrl: string | null = null;
  private startedAt: string | null = null;
  private queue: Promise<void> = Promise.resolve();
  private readonly listeners = new Set<RecorderListener>();

  constructor(options: RecorderOptions<R>) {
    this.resolver = options.resolver;
    this.storeUpload = options.storeUpload;
    this.now = options.now ?? Date.now;
    this.log = options.log ?? (() => undefined);
  }

  // ------------------------------------------------------------------ API

  onChange(listener: RecorderListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  getStatus(): RecorderStatus {
    return {
      state: this.state,
      baseUrl: this.baseUrl,
      startedAt: this.startedAt,
      steps: this.steps.map((s) => structuredClone(s.recorded)),
    };
  }

  getSteps(): Step[] {
    return this.steps.map((s) => structuredClone(s.recorded.step));
  }

  start(options: StartOptions<P>): void {
    this.state = 'recording';
    this.steps = [];
    this.pending = null;
    this.aliases = new Map([[options.page, 'main']]);
    this.pageWarnings = new Map();
    this.popupCounter = 0;
    this.tabCounter = 0;
    this.startedAt = new Date(this.now()).toISOString();
    this.baseUrl = options.baseUrl ?? (options.url ? (originOf(options.url) ?? null) : null);
    if (options.url && /^https?:\/\//i.test(options.url)) {
      this.pushStep(options.page, null, { type: 'navigate', url: toScenarioUrl(options.url, this.baseUrl ?? undefined) }, []);
    }
    this.notify();
  }

  async pause(): Promise<void> {
    if (this.state !== 'recording') return;
    await this.enqueue(async () => {
      await this.commitPending();
      this.state = 'paused';
    });
  }

  async resume(): Promise<void> {
    await this.enqueue(async () => {
      if (this.state === 'paused') this.state = 'recording';
    });
  }

  /** Kończy nagrywanie i zwraca kroki. */
  async stop(): Promise<Step[]> {
    await this.enqueue(async () => {
      if (this.state === 'recording') await this.commitPending();
      this.pending = null;
      this.state = 'idle';
    });
    return this.getSteps();
  }

  isActive(): boolean {
    return this.state !== 'idle';
  }

  /**
   * Kroki dodane ręcznie w trakcie nagrywania (narzędzia „Weryfikacja” i
   * „Oczekiwanie”) – trafiają na koniec nagrania, w karcie ostatniego kroku.
   */
  async addSteps(steps: Step[]): Promise<void> {
    if (this.state === 'idle') throw new Error('Nagrywanie nie jest aktywne.');
    await this.enqueue(async () => {
      await this.commitPending();
      const last = this.steps[this.steps.length - 1];
      const page = last?.page ?? [...this.aliases.entries()].find(([, alias]) => alias === 'main')?.[0];
      if (!page) return;
      const alias = this.aliasOf(page);
      for (const step of steps) {
        const { page: _ignored, ...rest } = step;
        const withPage = { ...rest, id: newStepId(), ...(alias !== 'main' ? { page: alias } : {}) } as Step;
        this.steps.push({ recorded: { step: withPage, warnings: [] }, page, elementKey: null, at: this.now() });
      }
    });
  }

  /** Przekazuje zdarzenie do przetworzenia (sekwencyjnie). */
  handle(input: RecorderInput<P, R>): Promise<void> {
    return this.enqueue(() => this.process(input));
  }

  /** Czeka na przetworzenie wszystkich zdarzeń. */
  async idle(): Promise<void> {
    await this.queue;
  }

  // ------------------------------------------------------------------ kolejka

  private enqueue(task: () => Promise<void>): Promise<void> {
    const run = this.queue.then(task).then(
      () => this.notify(),
      (error: unknown) => {
        this.log(`Recorder: ${error instanceof Error ? error.message : String(error)}`);
        this.notify();
      },
    );
    this.queue = run;
    return run;
  }

  private notify(): void {
    if (this.listeners.size === 0) return;
    const status = this.getStatus();
    for (const listener of this.listeners) listener(status);
  }

  // ------------------------------------------------------------------ przetwarzanie

  private async process(input: RecorderInput<P, R>): Promise<void> {
    if (this.state === 'idle') return;

    switch (input.kind) {
      case 'pageOpened':
        this.handlePageOpened(input.page, input.opener);
        return;
      case 'pageClosed':
        await this.handlePageClosed(input.page);
        return;
      case 'userNavigate':
        if (this.state !== 'recording') return;
        await this.commitPending();
        if (!this.baseUrl) this.baseUrl = originOf(input.url) ?? null;
        this.pushStep(input.page, null, { type: 'navigate', url: toScenarioUrl(input.url, this.baseUrl ?? undefined) }, []);
        return;
      case 'dom':
        if (this.state !== 'recording') return;
        await this.processDom(input.page, input.elementKey, input.ref, input.event);
        return;
    }
  }

  private async processDom(page: P, elementKey: string | null, ref: R | null, event: ValidInPageEvent): Promise<void> {
    switch (event.kind) {
      case 'input': {
        if (!elementKey) return;
        if (this.pending && (this.pending.elementKey !== elementKey || this.pending.page !== page)) {
          await this.commitPending();
        }
        const raw = event.value ?? '';
        const truncated = raw.length > MAX_VALUE;
        const value: TextValue = event.sensitive
          ? { secret: event.secretName && /^[A-Z][A-Z0-9_]{0,63}$/.test(event.secretName) ? event.secretName : 'SECRET' }
          : raw.slice(0, MAX_VALUE);
        this.pending = {
          page,
          elementKey,
          ref,
          // kandydaci z ostatniego zdarzenia (np. placeholder może zniknąć po wpisaniu – bierzemy pierwsze)
          candidates: this.pending?.elementKey === elementKey && this.pending.candidates.length ? this.pending.candidates : event.candidates,
          value,
          sensitive: event.sensitive === true,
          truncated,
        };
        return;
      }
      case 'change':
      case 'blur':
        if (this.pending && this.pending.elementKey === elementKey && this.pending.page === page) await this.commitPending();
        return;
      case 'submit':
        await this.commitPending();
        return;
      case 'click': {
        await this.commitPending();
        const resolved = await this.resolver.resolve(ref, event.candidates);
        const modifiers = toModifiers(event.modifiers);
        this.pushStep(
          page,
          elementKey,
          { type: 'click', target: resolved.target, ...(modifiers.length ? { modifiers } : {}) },
          resolved.warnings,
        );
        return;
      }
      case 'dblclick': {
        await this.commitPending();
        // usuń dwa kliknięcia, które poprzedziły dwuklik
        for (let i = 0; i < 2; i++) {
          const last = this.steps[this.steps.length - 1];
          if (last && last.recorded.step.type === 'click' && last.elementKey === elementKey && last.page === page) {
            this.steps.pop();
          }
        }
        const resolved = await this.resolver.resolve(ref, event.candidates);
        const modifiers = toModifiers(event.modifiers);
        this.pushStep(
          page,
          elementKey,
          { type: 'click', target: resolved.target, clickCount: 2, ...(modifiers.length ? { modifiers } : {}) },
          resolved.warnings,
        );
        return;
      }
      case 'select': {
        await this.commitPending();
        const resolved = await this.resolver.resolve(ref, event.candidates);
        this.replaceOrPush(
          page,
          elementKey,
          (s) => s.type === 'select',
          {
            type: 'select',
            target: resolved.target,
            options: (event.options ?? []).map((o) => ({ value: o.value, ...(o.label ? { label: o.label } : {}) })),
          },
          resolved.warnings,
        );
        return;
      }
      case 'check': {
        await this.commitPending();
        const resolved = await this.resolver.resolve(ref, event.candidates);
        const type = event.checked === false ? 'uncheck' : 'check';
        this.replaceOrPush(
          page,
          elementKey,
          (s) => s.type === 'check' || s.type === 'uncheck',
          { type, target: resolved.target },
          resolved.warnings,
        );
        return;
      }
      case 'upload': {
        await this.commitPending();
        const resolved = await this.resolver.resolve(ref, event.candidates);
        const uploaded = event.files ?? [];
        const fileIds: string[] = [];
        const warnings = [...resolved.warnings];
        if (event.uploadError) warnings.push({ code: 'uploadReadFailed', message: event.uploadError });
        if (this.storeUpload) {
          for (const file of uploaded) {
            if (typeof file === 'string') continue;
            try {
              fileIds.push(await this.storeUpload(file));
            } catch (error) {
              warnings.push({ code: 'uploadStoreFailed', message: error instanceof Error ? error.message : 'Nie udało się zapisać pliku w bibliotece.' });
            }
          }
        }
        const files = this.storeUpload
          ? []
          : uploaded.map((file) => sanitizeFileName(typeof file === 'string' ? file : file.name)).filter((f): f is string => f !== null);
        if (files.length > 0) {
          warnings.push({
            code: 'uploadFiles',
            message: `Przed odtworzeniem umieść pliki (${files.join(', ')}) w katalogu plików testowych środowiska.`,
          });
        }
        this.pushStep(page, elementKey, { type: 'upload', target: resolved.target, files, ...(fileIds.length ? { fileIds } : {}) }, warnings);
        return;
      }
      case 'press': {
        const key = event.pressKey ?? '';
        if (!KEY_RE.test(key)) return;
        // Enter w polu: najpierw zatwierdzamy wpisaną wartość, potem naciśnięcie klawisza
        await this.commitPending();
        if (elementKey && event.candidates.length > 0) {
          const resolved = await this.resolver.resolve(ref, event.candidates);
          this.pushStep(page, elementKey, { type: 'press', target: resolved.target, key }, resolved.warnings);
        } else {
          this.pushStep(page, null, { type: 'press', key }, []);
        }
        return;
      }
    }
  }

  private async commitPending(): Promise<void> {
    const pending = this.pending;
    if (!pending) return;
    this.pending = null;
    const resolved = await this.resolver.resolve(pending.ref, pending.candidates);
    const warnings = [...resolved.warnings];
    if (pending.sensitive && typeof pending.value === 'object') {
      warnings.push({
        code: 'sensitiveValue',
        message: `Wartość pola wrażliwego nie została zapisana. Przed odtworzeniem ustaw sekret „${pending.value.secret}” w Ustawieniach.`,
      });
    }
    if (pending.truncated) {
      warnings.push({ code: 'truncated', message: `Wartość skrócono do ${MAX_VALUE} znaków.` });
    }
    // Powrót do tego samego pola bezpośrednio po poprzednim wpisie – aktualizujemy wartość.
    const last = this.steps[this.steps.length - 1];
    if (last && last.recorded.step.type === 'fill' && last.elementKey === pending.elementKey && last.page === pending.page) {
      last.recorded.step = { ...last.recorded.step, value: pending.value };
      last.recorded.warnings = warnings;
      return;
    }
    this.pushStep(pending.page, pending.elementKey, { type: 'fill', target: resolved.target, value: pending.value }, warnings);
  }

  // ------------------------------------------------------------------ karty

  private handlePageOpened(page: P, opener: P | null): void {
    if (this.aliases.has(page)) return;
    if (opener && this.aliases.has(opener)) {
      const alias = `popup-${++this.popupCounter}`;
      this.aliases.set(page, alias);
      const now = this.now();
      for (let i = this.steps.length - 1; i >= 0; i--) {
        const s = this.steps[i]!;
        if (now - s.at > POPUP_LINK_WINDOW_MS) break;
        if (s.page === opener && s.recorded.step.type === 'click') {
          if (!s.recorded.step.opensPage) {
            s.recorded.step = { ...s.recorded.step, opensPage: alias };
            return;
          }
          break;
        }
      }
      this.pageWarnings.set(page, {
        code: 'popupNotLinked',
        message: `Nie ustalono, które kliknięcie otworzyło kartę „${alias}”. Ustaw „Otwiera kartę” w odpowiednim kroku kliknięcia.`,
      });
      return;
    }
    const alias = `tab-${++this.tabCounter}`;
    this.aliases.set(page, alias);
    this.pageWarnings.set(page, {
      code: 'untrackedPage',
      message: `Karta „${alias}” została otwarta ręcznie – odtworzenie tego kroku może się nie udać.`,
    });
  }

  private async handlePageClosed(page: P): Promise<void> {
    const alias = this.aliases.get(page);
    if (!alias || alias === 'main' || this.state !== 'recording') return;
    if (this.pending?.page === page) await this.commitPending();
    this.pushStep(page, null, { type: 'closePage' }, []);
  }

  // ------------------------------------------------------------------ kroki

  private aliasOf(page: P): string {
    let alias = this.aliases.get(page);
    if (!alias) {
      alias = `tab-${++this.tabCounter}`;
      this.aliases.set(page, alias);
      this.pageWarnings.set(page, {
        code: 'untrackedPage',
        message: `Kroki w karcie „${alias}”, która nie została otwarta w trakcie nagrywania – odtworzenie może się nie udać.`,
      });
    }
    return alias;
  }

  private pushStep(page: P, elementKey: string | null, partial: DistributiveOmit<Step, 'id'>, warnings: StepWarning[]): void {
    const alias = this.aliasOf(page);
    const pageWarning = this.pageWarnings.get(page);
    const allWarnings = [...warnings];
    if (pageWarning) {
      allWarnings.push(pageWarning);
      this.pageWarnings.delete(page);
    }
    const step = { id: newStepId(), ...partial, ...(alias !== 'main' ? { page: alias } : {}) } as Step;
    this.steps.push({ recorded: { step, warnings: allWarnings }, page, elementKey, at: this.now() });
  }

  private replaceOrPush(
    page: P,
    elementKey: string | null,
    sameKind: (step: Step) => boolean,
    partial: DistributiveOmit<Step, 'id'>,
    warnings: StepWarning[],
  ): void {
    const last = this.steps[this.steps.length - 1];
    if (last && elementKey && last.elementKey === elementKey && last.page === page && sameKind(last.recorded.step)) {
      this.steps.pop();
    }
    this.pushStep(page, elementKey, partial, warnings);
  }
}

type DistributiveOmit<T, K extends keyof T> = T extends unknown ? Omit<T, K> : never;

function toModifiers(raw: string[] | undefined): Modifier[] {
  return (raw ?? []).filter((m): m is Modifier => ModifierSchema.safeParse(m).success);
}

function sanitizeFileName(name: string): string | null {
  const base = name.split(/[/\\]/).pop() ?? '';
  const clean = base.replace(/[:*?"<>|\u0000-\u001f]/g, '_').slice(0, 255);
  return clean && clean !== '.' && clean !== '..' ? clean : null;
}
