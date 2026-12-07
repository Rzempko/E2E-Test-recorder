import type { Locator as PwLocator, Page } from 'playwright';
import type { MatchMode, StepOf } from '../shared/scenario.schema';
import { resolveScenarioUrl } from '../shared/scenarioUrl';
import { describePlaywrightError, elementsLabel, poll, RunAborted, StepFailure } from './runSupport';

/**
 * Asercje scenariusza. Każda asercja ponawia sprawdzenie aż do spełnienia
 * warunku lub upływu limitu czasu kroku (jak web-first assertions Playwrighta)
 * – bez stałych opóźnień. Komunikaty błędów są po polsku i pokazują
 * wartość oczekiwaną oraz faktyczną.
 */

export type AssertionType =
  | 'assertVisible'
  | 'assertHidden'
  | 'assertEnabled'
  | 'assertDisabled'
  | 'assertChecked'
  | 'assertText'
  | 'assertValue'
  | 'assertUrl'
  | 'assertCount';

export type AssertionStep = StepOf<AssertionType>;

export interface AssertionContext {
  page: Page;
  /** Lokator celu (dla asercji na elemencie). */
  locator: PwLocator | null;
  timeoutMs: number;
  signal?: AbortSignal | undefined;
  baseUrl?: string | undefined;
  /** Oczekiwana wartość assertValue po rozwiązaniu sekretu. */
  expectedValue?: { value: string; secretName: string | null } | undefined;
}

const MODE_LABEL: Record<MatchMode, string> = {
  exact: 'równego',
  contains: 'zawierającego',
  regex: 'pasującego do wyrażenia',
};

export function normalizeWhitespace(text: string): string {
  return text.replace(/[\s ]+/g, ' ').trim();
}

export function compileRegex(pattern: string): RegExp {
  try {
    return new RegExp(pattern);
  } catch (error) {
    throw new StepFailure(`Niepoprawne wyrażenie regularne „${pattern}”: ${(error as Error).message}`);
  }
}

/** Porównanie tekstu: exact/contains po normalizacji białych znaków (jak toHaveText), regex na surowym tekście. */
export function matchText(actual: string, expected: string, mode: MatchMode, normalize = true): boolean {
  const a = normalize ? normalizeWhitespace(actual) : actual;
  const e = normalize ? normalizeWhitespace(expected) : expected;
  switch (mode) {
    case 'exact':
      return a === e;
    case 'contains':
      return a.includes(e);
    case 'regex':
      return compileRegex(expected).test(actual);
  }
}

function canonicalUrl(url: string): string {
  try {
    return new URL(url).href;
  } catch {
    return url;
  }
}

export function matchUrl(actual: string, expected: string, mode: MatchMode, baseUrl?: string): boolean {
  switch (mode) {
    case 'exact':
      return canonicalUrl(actual) === canonicalUrl(resolveScenarioUrl(expected, baseUrl));
    case 'contains':
      return actual.includes(expected);
    case 'regex':
      return compileRegex(expected).test(actual);
  }
}

function seconds(ms: number): string {
  const s = ms / 1000;
  return `${Number.isInteger(s) ? s : s.toFixed(1)} s`;
}

function quote(text: string, max = 200): string {
  const t = text.length > max ? `${text.slice(0, max)}…` : text;
  return `„${t}”`;
}

function needLocator(ctx: AssertionContext): PwLocator {
  if (!ctx.locator) throw new StepFailure('Asercja wymaga wskazania elementu.');
  return ctx.locator;
}

/** Błąd odczytu (np. brak elementu) albo informacja o ostatniej wartości. */
function failure(ctx: AssertionContext, error: unknown, otherwise: string): StepFailure {
  if (error instanceof RunAborted) throw error;
  if (error) return new StepFailure(describePlaywrightError(error, ctx.timeoutMs), { cause: error });
  return new StepFailure(otherwise);
}

export async function runAssertion(step: AssertionStep, ctx: AssertionContext): Promise<void> {
  const { timeoutMs, signal } = ctx;
  switch (step.type) {
    case 'assertVisible': {
      const locator = needLocator(ctx);
      try {
        await locator.waitFor({ state: 'visible', timeout: timeoutMs });
      } catch (error) {
        if (error instanceof RunAborted) throw error;
        const count = await locator.count().catch(() => -1);
        if (count === 0) throw new StepFailure(`Nie znaleziono elementu w ciągu ${seconds(timeoutMs)}.`, { cause: error });
        if (count > 1) throw new StepFailure(`Selektor wskazuje ${elementsLabel(count)} zamiast jednego.`, { cause: error });
        throw new StepFailure(`Element istnieje, ale nie jest widoczny (czekano ${seconds(timeoutMs)}).`, { cause: error });
      }
      return;
    }
    case 'assertHidden': {
      const locator = needLocator(ctx);
      try {
        await locator.waitFor({ state: 'hidden', timeout: timeoutMs });
      } catch (error) {
        if (error instanceof RunAborted) throw error;
        const count = await locator.count().catch(() => -1);
        if (count > 1) throw new StepFailure(`Selektor wskazuje ${elementsLabel(count)} zamiast jednego.`, { cause: error });
        throw new StepFailure(`Element jest nadal widoczny (czekano ${seconds(timeoutMs)}).`, { cause: error });
      }
      return;
    }
    case 'assertEnabled':
    case 'assertDisabled': {
      const locator = needLocator(ctx);
      const wantEnabled = step.type === 'assertEnabled';
      const r = await poll((t) => locator.isEnabled({ timeout: t }), (v) => v === wantEnabled, timeoutMs, signal);
      if (!r.ok) {
        throw failure(ctx, r.error, wantEnabled ? 'Element jest nieaktywny (disabled).' : 'Element jest aktywny, a oczekiwano nieaktywnego (disabled).');
      }
      return;
    }
    case 'assertChecked': {
      const locator = needLocator(ctx);
      const r = await poll((t) => locator.isChecked({ timeout: t }), (v) => v === step.checked, timeoutMs, signal);
      if (!r.ok) {
        throw failure(ctx, r.error, step.checked ? 'Pole nie jest zaznaczone.' : 'Pole jest zaznaczone, a oczekiwano niezaznaczonego.');
      }
      return;
    }
    case 'assertText': {
      const locator = needLocator(ctx);
      if (step.match === 'regex') compileRegex(step.expected);
      const r = await poll((t) => locator.innerText({ timeout: t }), (v) => matchText(v, step.expected, step.match), timeoutMs, signal);
      if (!r.ok) {
        throw failure(
          ctx,
          r.last === undefined ? r.error : null,
          `Oczekiwano tekstu ${MODE_LABEL[step.match]} ${quote(step.expected)}, a element ma tekst ${quote(normalizeWhitespace(r.last ?? ''))}.`,
        );
      }
      return;
    }
    case 'assertValue': {
      const locator = needLocator(ctx);
      const expected = ctx.expectedValue;
      if (!expected) throw new StepFailure('Brak oczekiwanej wartości.');
      if (step.match === 'regex') compileRegex(expected.value);
      const r = await poll((t) => locator.inputValue({ timeout: t }), (v) => matchText(v, expected.value, step.match, false), timeoutMs, signal);
      if (!r.ok) {
        // Wartości sekretu nie pokazujemy w raporcie.
        const message = expected.secretName
          ? `Wartość pola nie odpowiada sekretowi ${expected.secretName}.`
          : `Oczekiwano wartości ${MODE_LABEL[step.match]} ${quote(expected.value)}, a pole ma wartość ${quote(r.last ?? '')}.`;
        throw failure(ctx, r.last === undefined ? r.error : null, message);
      }
      return;
    }
    case 'assertUrl': {
      if (step.match === 'regex') compileRegex(step.expected);
      const r = await poll(async () => ctx.page.url(), (v) => matchUrl(v, step.expected, step.match, ctx.baseUrl), timeoutMs, signal);
      if (!r.ok) {
        const expected = step.match === 'exact' ? resolveScenarioUrl(step.expected, ctx.baseUrl) : step.expected;
        throw new StepFailure(`Oczekiwano adresu ${MODE_LABEL[step.match]} ${quote(expected)}, a strona ma adres ${quote(r.last ?? '')}.`);
      }
      return;
    }
    case 'assertCount': {
      const locator = needLocator(ctx);
      const op = step.operator ?? 'eq';
      const accept = (n: number) => (op === 'eq' ? n === step.expected : op === 'gte' ? n >= step.expected : n <= step.expected);
      const r = await poll(() => locator.count(), accept, timeoutMs, signal);
      if (!r.ok) {
        const opLabel = op === 'eq' ? '' : op === 'gte' ? 'co najmniej ' : 'co najwyżej ';
        throw failure(ctx, r.last === undefined ? r.error : null, `Oczekiwana liczba elementów: ${opLabel}${step.expected}, znaleziono: ${r.last ?? 0}.`);
      }
      return;
    }
  }
}
