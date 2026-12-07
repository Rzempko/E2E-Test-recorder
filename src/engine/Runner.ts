import { existsSync, mkdirSync, statSync } from 'node:fs';
import { isAbsolute, join, relative, resolve } from 'node:path';
import type { BrowserContext, ConsoleMessage, Locator as PwLocator, Page } from 'playwright';
import { describeStep, describeLocatorShort } from '../shared/describe';
import type { ConsoleEntry, RunStatus, StepResult } from '../shared/run';
import { ScenarioSchema, type Scenario, type Step, type Target, type TextValue } from '../shared/scenario.schema';
import { resolveScenarioUrl } from '../shared/scenarioUrl';
import { toValidationIssues } from '../shared/validation';
import { compileRegex, matchUrl, runAssertion, type AssertionStep } from './AssertionEngine';
import { secretsUsed } from './ScenarioEngine';
import { buildLocator, frameScope, stripTargetExtras, targetLocator } from './SelectorEngine';
import {
  describePlaywrightError,
  elementsLabel,
  raceAbort,
  redact,
  RunAborted,
  StepFailure,
  throwIfAborted,
} from './runSupport';

/**
 * Odtwarzanie scenariusza w przeglądarce.
 *
 * Zasady:
 *  - żadnych stałych opóźnień – akcje Playwrighta same czekają na gotowość
 *    elementu (actionability), asercje ponawiają sprawdzenie do limitu czasu;
 *  - adresy względne są rozwijane względem adresu bazowego LOKALNEGO środowiska;
 *  - sekrety są pobierane z lokalnego magazynu w chwili wykonania i usuwane
 *    z komunikatów oraz logów konsoli;
 *  - przy błędzie kroku: zrzut ekranu, pozostałe kroki „nie wykonano”.
 */

export const DEFAULT_STEP_TIMEOUT_MS = 10_000;
export const DEFAULT_NAVIGATION_TIMEOUT_MS = 30_000;
const MAX_CONSOLE_ENTRIES = 300;
const MAX_CONSOLE_TEXT = 2000;
export const MAIN_PAGE = 'main';

export interface RunEnvironment {
  baseUrl?: string | undefined;
  /** Katalog plików do kroków „Załącz plik”. */
  filesDir?: string | null | undefined;
  /** Wartość sekretu (undefined = brak). */
  secret(name: string): string | undefined;
}

export interface RunnerOptions {
  context: BrowserContext;
  /** Karta, w której zaczyna się scenariusz (alias „main”). */
  page: Page;
  scenario: Scenario;
  environment: RunEnvironment;
  /** Katalog na zrzuty ekranu tego przebiegu (tworzony przy pierwszym zrzucie). */
  artifactsDir: string;
  stepTimeoutMs?: number;
  navigationTimeoutMs?: number;
  signal?: AbortSignal;
  /**
   * Zakres kroków do wykonania (indeksy włącznie). Kroki poza zakresem są
   * pomijane – „odtwórz od kroku” i „wykonaj krok” zaczynają od bieżącego
   * stanu przeglądarki.
   */
  range?: { from: number; to: number };
  /** Wywoływane po każdej zmianie stanu kroku. */
  onProgress?(steps: StepResult[], currentIndex: number | null): void;
}

export interface RunOutcome {
  status: Exclude<RunStatus, 'running'>;
  error: string | null;
  steps: StepResult[];
  console: ConsoleEntry[];
  startedAt: string;
  finishedAt: string;
  durationMs: number;
}

// ---------------------------------------------------------------------------
// Sprawdzenie przed uruchomieniem
// ---------------------------------------------------------------------------

function isRelativeUrl(url: string): boolean {
  return !/^https?:\/\//i.test(url);
}

/** Ścieżka pliku do załączenia – wyłącznie wewnątrz katalogu plików środowiska. */
export function uploadPath(filesDir: string, name: string): string {
  const root = resolve(filesDir);
  const full = resolve(root, name);
  const rel = relative(root, full);
  if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) {
    throw new StepFailure(`Nazwa pliku „${name}” wskazuje poza katalog plików testowych.`);
  }
  return full;
}

/**
 * Problemy uniemożliwiające uruchomienie scenariusza (puste = można uruchomić).
 * Sprawdzane przed pierwszym krokiem, żeby nie zostawiać aplikacji testowej
 * w połowie operacji z powodu brakującej konfiguracji.
 */
export function inRange(index: number, range: RunnerOptions['range']): boolean {
  return !range || (index >= range.from && index <= range.to);
}

export function preflight(scenario: unknown, environment: RunEnvironment, range?: RunnerOptions['range']): string[] {
  const parsed = ScenarioSchema.safeParse(scenario);
  if (!parsed.success) {
    return toValidationIssues(parsed.error).map((i) => `Scenariusz jest niepoprawny: ${i.message}`);
  }
  const s = parsed.data;
  const problems: string[] = [];
  const active = s.steps.map((step, index) => ({ step, index })).filter(({ step, index }) => !step.disabled && inRange(index, range));

  if (active.length === 0) problems.push('Scenariusz nie zawiera żadnych aktywnych kroków.');

  if (!environment.baseUrl) {
    const relative = active.filter(
      ({ step }) =>
        (step.type === 'navigate' && isRelativeUrl(step.url)) ||
        ((step.type === 'assertUrl' || step.type === 'waitForUrl') && step.match === 'exact' && isRelativeUrl(step.expected)),
    );
    if (relative.length > 0) {
      problems.push(
        `Kroki ${relative.map((r) => r.index + 1).join(', ')} używają adresów względnych – przypisz scenariuszowi środowisko testowe z adresem bazowym.`,
      );
    }
  }

  const activeScenario: Scenario = { ...s, steps: active.map((a) => a.step) };
  const missing = secretsUsed(activeScenario).filter((name) => environment.secret(name) === undefined);
  if (missing.length > 0) {
    problems.push(`Brak lokalnych sekretów: ${missing.join(', ')}. Ustaw je w Ustawieniach → Sekrety.`);
  }

  for (const { step, index } of active) {
    if (step.type === 'upload' && step.files.length > 0) {
      if (!environment.filesDir) {
        problems.push(`Krok ${index + 1} załącza pliki – ustaw katalog plików testowych w środowisku.`);
        continue;
      }
      for (const name of step.files) {
        try {
          const path = uploadPath(environment.filesDir, name);
          if (!existsSync(path) || !statSync(path).isFile()) {
            problems.push(`Krok ${index + 1}: brak pliku „${name}” w katalogu ${environment.filesDir}.`);
          }
        } catch (error) {
          problems.push(`Krok ${index + 1}: ${(error as Error).message}`);
        }
      }
    }
    const pattern =
      (step.type === 'assertText' || step.type === 'assertUrl' || step.type === 'waitForUrl') && step.match === 'regex'
        ? step.expected
        : step.type === 'assertValue' && step.match === 'regex' && typeof step.expected === 'string'
          ? step.expected
          : null;
    if (pattern !== null) {
      try {
        compileRegex(pattern);
      } catch (error) {
        problems.push(`Krok ${index + 1}: ${(error as Error).message}`);
      }
    }
  }
  return problems;
}

// ---------------------------------------------------------------------------
// Runner
// ---------------------------------------------------------------------------

/** Kroki, których celem nie musi być istniejący element (nie czekamy na jego pojawienie się). */
function mayTargetAbsentElement(step: Step): boolean {
  return (
    step.type === 'assertHidden' ||
    step.type === 'assertCount' ||
    (step.type === 'waitFor' && (step.state === 'hidden' || step.state === 'detached'))
  );
}

export class Runner {
  private readonly options: RunnerOptions;
  private readonly pages = new Map<string, Page>();
  private readonly ownPages = new Set<Page>();
  private readonly console: ConsoleEntry[] = [];
  private readonly detachers: Array<() => void> = [];
  private readonly secretValues: string[] = [];
  private readonly stepTimeout: number;
  private readonly navigationTimeout: number;
  private steps: StepResult[] = [];

  constructor(options: RunnerOptions) {
    this.options = options;
    this.stepTimeout = options.stepTimeoutMs ?? DEFAULT_STEP_TIMEOUT_MS;
    this.navigationTimeout = options.navigationTimeoutMs ?? DEFAULT_NAVIGATION_TIMEOUT_MS;
  }

  private get signal(): AbortSignal | undefined {
    return this.options.signal;
  }

  private progress(current: number | null): void {
    this.options.onProgress?.(this.steps.map((s) => ({ ...s, warnings: [...s.warnings] })), current);
  }

  async run(): Promise<RunOutcome> {
    const started = Date.now();
    const startedAt = new Date(started).toISOString();
    const { scenario, environment } = this.options;
    this.steps = scenario.steps.map((step, index) => ({
      index,
      stepId: step.id,
      type: step.type,
      description: step.description?.trim() || describeStep(step),
      status: 'pending',
      message: null,
      screenshot: null,
      durationMs: null,
      warnings: [],
    }));

    const finish = (status: RunOutcome['status'], error: string | null): RunOutcome => {
      for (const s of this.steps) if (s.status === 'pending' || s.status === 'running') s.status = 'notRun';
      this.cleanup(status === 'passed');
      this.progress(null);
      const finishedAt = Date.now();
      return {
        status,
        error: error === null ? null : redact(error, this.secretValues),
        steps: this.steps,
        console: this.console,
        startedAt,
        finishedAt: new Date(finishedAt).toISOString(),
        durationMs: finishedAt - started,
      };
    };

    const range = this.options.range;
    const problems = preflight(scenario, environment, range);
    if (problems.length > 0) return finish('error', problems.join('\n'));

    for (const name of secretsUsed(scenario)) {
      const value = environment.secret(name);
      if (value !== undefined) this.secretValues.push(value);
    }

    this.registerPage(MAIN_PAGE, this.options.page, false);
    await this.options.page.bringToFront().catch(() => undefined);
    this.progress(null);

    for (const [index, step] of scenario.steps.entries()) {
      const result = this.steps[index]!;
      if (step.disabled || !inRange(index, range)) {
        result.status = 'skipped';
        result.message = step.disabled ? 'Krok wyłączony.' : 'Poza zakresem odtwarzania.';
        this.progress(index);
        continue;
      }
      if (this.signal?.aborted) return finish('aborted', 'Odtwarzanie przerwane przez użytkownika.');

      result.status = 'running';
      this.progress(index);
      const stepStart = Date.now();
      try {
        await this.executeStep(step, result);
        result.status = 'passed';
      } catch (error) {
        result.durationMs = Date.now() - stepStart;
        if (error instanceof RunAborted) {
          result.status = 'notRun';
          return finish('aborted', error.message);
        }
        result.status = 'failed';
        result.message = redact(describePlaywrightError(error, this.timeoutFor(step)), this.secretValues);
        result.screenshot = await this.screenshot(step, index);
        return finish('failed', `Krok ${index + 1}: ${result.message}`);
      }
      result.durationMs = Date.now() - stepStart;
      this.progress(index);
    }
    return finish('passed', null);
  }

  // ------------------------------------------------------------------ karty

  private registerPage(alias: string, page: Page, own: boolean): void {
    this.pages.set(alias, page);
    if (own) this.ownPages.add(page);
    const onConsole = (msg: ConsoleMessage) => {
      const type = msg.type();
      if (type === 'error' || type === 'warning') this.addConsole(type, msg.text(), alias);
    };
    const onPageError = (error: Error) => this.addConsole('pageerror', error.message, alias);
    page.on('console', onConsole);
    page.on('pageerror', onPageError);
    this.detachers.push(() => {
      page.off('console', onConsole);
      page.off('pageerror', onPageError);
    });
  }

  private addConsole(type: string, text: string, alias: string): void {
    if (this.console.length >= MAX_CONSOLE_ENTRIES) return;
    const clipped = text.length > MAX_CONSOLE_TEXT ? `${text.slice(0, MAX_CONSOLE_TEXT)}…` : text;
    this.console.push({ type, text: redact(clipped, this.secretValues), page: alias, at: new Date().toISOString() });
  }

  private pageFor(step: Step): Page {
    const alias = step.page ?? MAIN_PAGE;
    const page = this.pages.get(alias);
    if (!page) throw new StepFailure(`Karta „${alias}” nie została otwarta we wcześniejszych krokach.`);
    if (page.isClosed()) throw new StepFailure(`Karta „${alias}” została już zamknięta.`);
    return page;
  }

  private cleanup(passed: boolean): void {
    for (const detach of this.detachers.splice(0)) detach();
    // Karty otwarte przez scenariusz zamykamy po udanym przebiegu; po błędzie
    // zostają, żeby można było obejrzeć stan aplikacji.
    if (passed) {
      for (const page of this.ownPages) if (!page.isClosed()) void page.close().catch(() => undefined);
    }
  }

  // ------------------------------------------------------------------ zrzuty ekranu

  private async screenshot(step: Step, index: number): Promise<string | null> {
    let page: Page | undefined = this.pages.get(step.page ?? MAIN_PAGE);
    if (!page || page.isClosed()) page = [...this.pages.values()].find((p) => !p.isClosed());
    if (!page) return null;
    const file = `step-${String(index + 1).padStart(3, '0')}.png`;
    try {
      mkdirSync(this.options.artifactsDir, { recursive: true });
      await page.screenshot({ path: join(this.options.artifactsDir, file), timeout: 5000, animations: 'disabled' });
      return file;
    } catch {
      return null;
    }
  }

  // ------------------------------------------------------------------ wartości

  private text(value: TextValue): string {
    if (typeof value === 'string') return value;
    const secret = this.options.environment.secret(value.secret);
    if (secret === undefined) throw new StepFailure(`Brak lokalnego sekretu ${value.secret}.`);
    return secret;
  }

  private timeoutFor(step: Step): number {
    return step.timeoutMs ?? (step.type === 'navigate' || step.type === 'waitForLoad' || step.type === 'waitForUrl' ? this.navigationTimeout : this.stepTimeout);
  }

  // ------------------------------------------------------------------ cele

  /**
   * Lokator celu. Gdy cel ma selektory zapasowe, czekamy na pojawienie się
   * któregokolwiek z nich; główny ma pierwszeństwo, zapasowy jest używany
   * tylko, gdy wskazuje dokładnie jeden element (z ostrzeżeniem w raporcie).
   */
  private async locate(page: Page, step: Step, target: Target, result: StepResult): Promise<PwLocator> {
    const primary = targetLocator(page, target);
    const alternatives = target.alternatives ?? [];
    if (alternatives.length === 0 || mayTargetAbsentElement(step)) return primary;

    const scope = frameScope(page, target.frame);
    const altLocators = alternatives.map((alt) => ({ alt, locator: buildLocator(scope, alt) }));
    const any = altLocators.reduce((acc, a) => acc.or(a.locator), primary);
    const timeout = this.timeoutFor(step);
    try {
      await raceAbort(any.first().waitFor({ state: 'attached', timeout }), this.signal);
    } catch (error) {
      if (error instanceof RunAborted) throw error;
      throw new StepFailure(`Nie znaleziono elementu (ani żadnego z selektorów zapasowych) w ciągu ${timeout / 1000} s.`, { cause: error });
    }
    const primaryCount = await primary.count();
    if (primaryCount === 1 || (target.nth !== undefined && primaryCount > 0)) return primary;
    for (const { alt, locator } of altLocators) {
      if ((await locator.count()) === 1) {
        const reason = primaryCount === 0 ? 'nie znalazł elementu' : `wskazuje ${elementsLabel(primaryCount)}`;
        result.warnings.push(
          `Główny selektor (${describeLocatorShort(stripTargetExtras(target))}) ${reason} – użyto selektora zapasowego: ${describeLocatorShort(alt)}. Zaktualizuj selektor w edytorze.`,
        );
        return locator;
      }
    }
    return primary;
  }

  // ------------------------------------------------------------------ kroki

  private async executeStep(step: Step, result: StepResult): Promise<void> {
    throwIfAborted(this.signal);
    const page = this.pageFor(step);
    const timeout = this.timeoutFor(step);
    const run = <T>(p: Promise<T>) => raceAbort(p, this.signal);
    const target = 'target' in step ? step.target : undefined;
    const locator = target ? await this.locate(page, step, target, result) : null;
    const el = () => locator!;

    switch (step.type) {
      case 'navigate': {
        const url = resolveScenarioUrl(step.url, this.options.environment.baseUrl);
        await run(page.goto(url, { waitUntil: 'domcontentloaded', timeout }));
        return;
      }
      case 'click': {
        const clickOptions = {
          timeout,
          ...(step.button ? { button: step.button } : {}),
          ...(step.clickCount ? { clickCount: step.clickCount } : {}),
          ...(step.modifiers ? { modifiers: step.modifiers } : {}),
        };
        if (!step.opensPage) {
          await run(el().click(clickOptions));
          return;
        }
        const pagePromise = this.options.context.waitForEvent('page', { timeout });
        pagePromise.catch(() => undefined);
        await run(el().click(clickOptions));
        const opened = await run(pagePromise);
        this.registerPage(step.opensPage, opened, true);
        await run(opened.waitForLoadState('domcontentloaded', { timeout: this.navigationTimeout })).catch((e: unknown) => {
          if (e instanceof RunAborted) throw e;
        });
        return;
      }
      case 'fill':
        await run(el().fill(this.text(step.value), { timeout }));
        return;
      case 'press':
        if (locator) await run(locator.press(step.key, { timeout }));
        else await run(page.keyboard.press(step.key));
        return;
      case 'select':
        await run(el().selectOption(step.options.map((o) => ({ value: o.value })), { timeout }));
        return;
      case 'check':
        await run(el().check({ timeout }));
        return;
      case 'uncheck':
        await run(el().uncheck({ timeout }));
        return;
      case 'upload': {
        const dir = this.options.environment.filesDir;
        if (step.files.length > 0 && !dir) throw new StepFailure('Nie ustawiono katalogu plików testowych.');
        const files = step.files.map((name) => uploadPath(dir!, name));
        await run(el().setInputFiles(files, { timeout }));
        return;
      }
      case 'hover':
        await run(el().hover({ timeout }));
        return;
      case 'waitFor':
        await run(el().waitFor({ state: step.state, timeout }));
        return;
      case 'closePage': {
        const alias = step.page ?? MAIN_PAGE;
        await run(page.close());
        this.pages.delete(alias);
        return;
      }
      case 'wait':
        await run(new Promise<void>((resolveWait) => setTimeout(resolveWait, step.durationMs)));
        return;
      case 'waitForLoad':
        await run(page.waitForLoadState(step.state, { timeout }));
        return;
      case 'waitForUrl': {
        const baseUrl = this.options.environment.baseUrl;
        try {
          await run(page.waitForURL((url) => matchUrl(url.href, step.expected, step.match, baseUrl), { timeout, waitUntil: 'commit' }));
        } catch (error) {
          if (error instanceof RunAborted) throw error;
          throw new StepFailure(`Adres strony nie osiągnął oczekiwanej wartości w ciągu ${timeout / 1000} s (bieżący: ${page.url()}).`, { cause: error });
        }
        return;
      }
      case 'assertVisible':
      case 'assertHidden':
      case 'assertEnabled':
      case 'assertDisabled':
      case 'assertChecked':
      case 'assertText':
      case 'assertValue':
      case 'assertUrl':
      case 'assertCount':
        await this.assert(step, page, locator, timeout);
        return;
      default: {
        const unknownStep: never = step;
        throw new StepFailure(`Nieobsługiwany typ kroku: ${(unknownStep as Step).type}`);
      }
    }
  }

  private async assert(step: AssertionStep, page: Page, locator: PwLocator | null, timeoutMs: number): Promise<void> {
    const expectedValue =
      step.type === 'assertValue'
        ? { value: this.text(step.expected), secretName: typeof step.expected === 'string' ? null : step.expected.secret }
        : undefined;
    await runAssertion(step, {
      page,
      locator,
      timeoutMs,
      signal: this.signal,
      baseUrl: this.options.environment.baseUrl,
      expectedValue,
    });
  }
}
