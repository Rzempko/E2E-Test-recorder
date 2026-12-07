import { firstLine } from '../shared/errors';
import { plural } from '../shared/plural';

export { plural };

/**
 * Narzędzia wspólne dla Runnera i AssertionEngine: przerywanie, ponawianie
 * sprawdzeń (bez stałych opóźnień „na zapas”) i czytelne komunikaty błędów.
 */

/** Błąd kroku przeznaczony dla użytkownika (komunikat po polsku). */
export class StepFailure extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'StepFailure';
  }
}

export class RunAborted extends Error {
  constructor() {
    super('Odtwarzanie przerwane przez użytkownika.');
    this.name = 'RunAborted';
  }
}

export function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw new RunAborted();
}

/**
 * Czeka na obietnicę albo na przerwanie. Operacja Playwrighta trwa dalej
 * w tle do własnego limitu czasu – jej wynik/błąd jest wtedy ignorowany.
 */
export function raceAbort<T>(promise: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) {
    promise.catch(() => undefined);
    return Promise.reject(new RunAborted());
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      promise.catch(() => undefined);
      reject(new RunAborted());
    };
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (v) => {
        signal.removeEventListener('abort', onAbort);
        resolve(v);
      },
      (e: unknown) => {
        signal.removeEventListener('abort', onAbort);
        reject(e);
      },
    );
  });
}

/** Odstępy kolejnych prób – jak w asercjach Playwrighta (szybko na początku, potem rzadziej). */
const POLL_INTERVALS = [0, 100, 250, 500, 1000];

function wait(ms: number, signal: AbortSignal | undefined): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new RunAborted());
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new RunAborted());
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export interface PollResult<T> {
  ok: boolean;
  /** Ostatnia odczytana wartość (do komunikatu błędu). */
  last: T | undefined;
  /** Ostatni błąd odczytu (np. element nie istnieje). */
  error: unknown;
}

/**
 * Ponawia odczyt aż warunek będzie spełniony albo minie czas.
 * `probe` dostaje pozostały czas – odczyty Playwrighta czekają same
 * na pojawienie się elementu, więc pętla nie „śpi” bez potrzeby.
 */
export async function poll<T>(
  probe: (remainingMs: number) => Promise<T>,
  accept: (value: T) => boolean,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<PollResult<T>> {
  const deadline = Date.now() + timeoutMs;
  let attempt = 0;
  let last: T | undefined;
  let error: unknown;
  for (;;) {
    throwIfAborted(signal);
    const remaining = deadline - Date.now();
    try {
      last = await raceAbort(probe(Math.max(1, Math.min(remaining, 2000))), signal);
      error = undefined;
      if (accept(last)) return { ok: true, last, error };
    } catch (e) {
      if (e instanceof RunAborted) throw e;
      error = e;
    }
    const left = deadline - Date.now();
    if (left <= 0) return { ok: false, last, error };
    const interval = POLL_INTERVALS[Math.min(attempt, POLL_INTERVALS.length - 1)]!;
    attempt++;
    await wait(Math.min(interval, left), signal);
  }
}

export function elementsLabel(n: number): string {
  return `${n} ${plural(n, 'element', 'elementy', 'elementów')}`;
}

function seconds(ms: number): string {
  const s = ms / 1000;
  return `${Number.isInteger(s) ? s : s.toFixed(1)} s`;
}

/**
 * Tłumaczy typowe błędy Playwrighta na komunikaty dla użytkownika.
 * Komunikat oryginalny (pierwsza linia) jest dołączany, gdy nie rozpoznano przyczyny.
 */
export function describePlaywrightError(error: unknown, timeoutMs: number): string {
  if (error instanceof StepFailure) return error.message;
  const raw = error instanceof Error ? error.message : String(error);
  const strict = /strict mode violation: .* resolved to (\d+) elements/i.exec(raw);
  if (strict) {
    return `Selektor wskazuje ${elementsLabel(Number(strict[1]))} zamiast jednego. Popraw selektor w edytorze (np. wskaż element ponownie).`;
  }
  if (/Target page, context or browser has been closed|Target closed|has been closed/i.test(raw)) {
    return 'Karta lub przeglądarka została zamknięta w trakcie wykonywania kroku.';
  }
  if (/net::ERR_NAME_NOT_RESOLVED/.test(raw)) return 'Nie znaleziono serwera (błędny adres lub brak sieci).';
  if (/net::ERR_CONNECTION_REFUSED/.test(raw)) return 'Serwer odrzucił połączenie (czy aplikacja testowa jest uruchomiona?).';
  if (/net::ERR_[A-Z_]+/.test(raw)) return `Błąd sieci: ${/net::ERR_[A-Z_]+/.exec(raw)![0]}`;
  if (/element is not visible/i.test(raw) && /Timeout/i.test(raw)) {
    return `Element nie stał się widoczny w ciągu ${seconds(timeoutMs)}.`;
  }
  if (/element is not enabled|element is disabled/i.test(raw) && /Timeout/i.test(raw)) {
    return `Element pozostawał nieaktywny (disabled) przez ${seconds(timeoutMs)}.`;
  }
  if (/not an? <select> element|Element is not a <select>/i.test(raw)) return 'Element nie jest listą wyboru (<select>).';
  if (/did not find some options/i.test(raw)) return 'Lista nie zawiera oczekiwanej opcji.';
  if (/Not a checkbox or radio button/i.test(raw)) return 'Element nie jest polem wyboru (checkbox/radio).';
  if (/Clicking the checkbox did not change its state/i.test(raw)) return 'Kliknięcie nie zmieniło stanu pola wyboru.';
  if (/Element is not an <input>, <textarea>|not an input element|Error: Node is not an <input>/i.test(raw)) {
    return 'Element nie jest polem tekstowym.';
  }
  if (/Timeout \d+ms exceeded/i.test(raw)) {
    if (/waiting for (locator|getBy)/i.test(raw)) return `Nie znaleziono elementu w ciągu ${seconds(timeoutMs)}.`;
    if (/waiting for event "page"/i.test(raw)) return `Kliknięcie nie otworzyło nowej karty w ciągu ${seconds(timeoutMs)}.`;
    if (/navigat/i.test(raw)) return `Strona nie załadowała się w ciągu ${seconds(timeoutMs)}.`;
    return `Przekroczono czas oczekiwania (${seconds(timeoutMs)}).`;
  }
  return firstLine(raw).replace(/^(locator|page|frame|elementHandle)\.\w+:\s*/i, '');
}

/** Usuwa wartości sekretów z tekstu (komunikaty, logi konsoli). */
export function redact(text: string, secrets: readonly string[]): string {
  let out = text;
  for (const s of secrets) {
    if (s.length >= 3) out = out.split(s).join('••••••');
  }
  return out;
}
