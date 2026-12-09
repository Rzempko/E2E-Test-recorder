import { existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { isAbsolute, join, relative, resolve } from 'node:path';
import type { BrowserContext, ConsoleMessage, Locator as PwLocator, Page } from 'playwright';
import { describeStep, describeLocatorShort } from '../shared/describe';
import type { ChildStepResult, ConsoleEntry, RunStatus, StepResult } from '../shared/run';
import { ScenarioSchema, type Scenario, type Step, type StepOf, type Target, type TextValue } from '../shared/scenario.schema';
import { MAX_CALL_DEPTH, MAX_EXPANDED_STEPS, stepPathLabel } from '../shared/scenarioRefs';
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
  uploadFile?(id: string): { name: string; mimeType: string; buffer: Buffer } | undefined;
  hasUploadFile?(id: string): boolean;
}

export interface RunnerOptions {
  context: BrowserContext;
  /** Karta, w której zaczyna się scenariusz (alias „main”). */
  page: Page;
  scenario: Scenario;
  /**
   * Scenariusze, które mogą być wykonane krokiem „Wykonaj scenariusz”
   * (zwykle pozostałe scenariusze projektu).
   */
  library?: Scenario[];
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

/** Krok po rozwinięciu wywołań innych scenariuszy (przejście w głąb). */
export interface ExpandedStep {
  step: Step;
  /** Indeksy od kroku najwyższego poziomu, np. [2, 0] = krok 3.1. */
  path: number[];
  /** Scenariusz zawierający krok. */
  owner: Scenario;
  /** Krok zostanie wykonany (nie jest wyłączony, mieści się w zakresie, nadrzędne wywołanie też). */
  active: boolean;
}

/**
 * Rozwija kroki „Wykonaj scenariusz” w płaską listę (przejście w głąb).
 * Problemy (brak scenariusza, pętla, zbyt głębokie zagnieżdżenie) są
 * zwracane osobno; w takim miejscu rozwijanie się zatrzymuje.
 */
export function expandScenario(
  scenario: Scenario,
  library: ReadonlyMap<string, Scenario>,
  range?: RunnerOptions['range'],
): { steps: ExpandedStep[]; problems: string[] } {
  const steps: ExpandedStep[] = [];
  const problems: string[] = [];
  let overflow = false;
  const visit = (owner: Scenario, prefix: number[], chain: string[], parentActive: boolean) => {
    for (const [i, step] of owner.steps.entries()) {
      if (steps.length >= MAX_EXPANDED_STEPS) {
        overflow = true;
        return;
      }
      const path = [...prefix, i];
      const active = parentActive && !step.disabled && (prefix.length > 0 || inRange(i, range));
      steps.push({ step, path, owner, active });
      if (step.type !== 'runScenario' || !step.scenarioId) continue;
      const label = `Krok ${stepPathLabel(path)}`;
      const target = step.scenarioId === scenario.id ? scenario : library.get(step.scenarioId);
      if (!target) {
        if (active) problems.push(`${label}: scenariusz „${step.scenarioId}” nie istnieje w projekcie.`);
        continue;
      }
      if (chain.includes(target.id)) {
        if (active) problems.push(`${label}: wywołanie scenariusza „${target.name}” tworzy pętlę.`);
        continue;
      }
      if (path.length > MAX_CALL_DEPTH) {
        if (active) problems.push(`${label}: zbyt głębokie zagnieżdżenie wywołań scenariuszy (maks. ${MAX_CALL_DEPTH}).`);
        continue;
      }
      visit(target, path, [...chain, target.id], active);
    }
  };
  visit(scenario, [], [scenario.id], true);
  if (overflow) problems.push(`Po rozwinięciu wywołań scenariusz ma ponad ${MAX_EXPANDED_STEPS} kroków.`);
  return { steps, problems };
}

function libraryMap(scenario: Scenario, library: readonly Scenario[] = []): Map<string, Scenario> {
  const map = new Map(library.map((s) => [s.id, s]));
  map.set(scenario.id, scenario);
  return map;
}

export function preflight(
  scenario: unknown,
  environment: RunEnvironment,
  range?: RunnerOptions['range'],
  library: readonly Scenario[] = [],
): string[] {
  const parsed = ScenarioSchema.safeParse(scenario);
  if (!parsed.success) {
    return toValidationIssues(parsed.error).map((i) => `Scenariusz jest niepoprawny: ${i.message}`);
  }
  const s = parsed.data;
  const problems: string[] = [];
  const expansion = expandScenario(s, libraryMap(s, library), range);
  const topActive = expansion.steps.filter((e) => e.path.length === 1 && e.active);
  if (topActive.length === 0) problems.push('Scenariusz nie zawiera żadnych aktywnych kroków.');
  problems.push(...expansion.problems);

  // Kroki faktycznie wykonywane (bez samych wywołań – te tylko grupują).
  const active = expansion.steps
    .filter((e) => e.active && e.step.type !== 'runScenario')
    .map((e) => ({ step: e.step, label: stepPathLabel(e.path) }));

  if (!environment.baseUrl) {
    const relative = active.filter(
      ({ step }) =>
        (step.type === 'navigate' && isRelativeUrl(step.url)) ||
        ((step.type === 'assertUrl' || step.type === 'waitForUrl') && step.match === 'exact' && isRelativeUrl(step.expected)),
    );
    if (relative.length > 0) {
      problems.push(
        `Kroki ${relative.map((r) => r.label).join(', ')} używają adresów względnych – przypisz scenariuszowi środowisko testowe z adresem bazowym.`,
      );
    }
  }

  const activeScenario: Scenario = { ...s, steps: active.map((a) => a.step) };
  const missing = secretsUsed(activeScenario).filter((name) => environment.secret(name) === undefined);
  if (missing.length > 0) {
    problems.push(`Brak lokalnych sekretów: ${missing.join(', ')}. Ustaw je w Ustawieniach → Sekrety.`);
  }

  for (const { step, label } of active) {
    if (step.type === 'upload' && (step.fileIds?.length || step.files.length)) {
      const missingFiles = (step.fileIds ?? []).filter(
        (id) => !(environment.hasUploadFile?.(id) ?? (environment.uploadFile?.(id) !== undefined)),
      );
      if (missingFiles.length) problems.push(`Krok ${label}: brakuje plików w lokalnej bibliotece (${missingFiles.join(', ')}).`);
      if (step.files.length > 0 && !environment.filesDir) {
        problems.push(`Krok ${label} załącza pliki – ustaw katalog plików testowych w środowisku.`);
      } else if (step.files.length > 0) {
        for (const name of step.files) {
          try {
            const path = uploadPath(environment.filesDir!, name);
            if (!existsSync(path) || !statSync(path).isFile()) {
              problems.push(`Krok ${label}: brak pliku „${name}” w katalogu ${environment.filesDir}.`);
            }
          } catch (error) {
            problems.push(`Krok ${label}: ${(error as Error).message}`);
          }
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
        problems.push(`Krok ${label}: ${(error as Error).message}`);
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

/** Błąd kroku wewnątrz wywołanego scenariusza – komunikat zawiera już numer kroku i nazwę scenariusza. */
class CallFailure extends StepFailure {}

export class Runner {
  private readonly options: RunnerOptions;
  private readonly library: Map<string, Scenario>;
  /** Wyniki kroków zagnieżdżonych po numerze („3.2”). */
  private readonly children = new Map<string, ChildStepResult>();
  /** Krok (także zagnieżdżony), który zakończył się błędem – do zrzutu ekranu. */
  private failedStep: Step | null = null;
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
    this.library = libraryMap(options.scenario, options.library);
    this.stepTimeout = options.stepTimeoutMs ?? DEFAULT_STEP_TIMEOUT_MS;
    this.navigationTimeout = options.navigationTimeoutMs ?? DEFAULT_NAVIGATION_TIMEOUT_MS;
  }

  private get signal(): AbortSignal | undefined {
    return this.options.signal;
  }

  private progress(current: number | null): void {
    this.options.onProgress?.(
      this.steps.map((s) => ({
        ...s,
        warnings: [...s.warnings],
        ...(s.children ? { children: s.children.map((c) => ({ ...c, warnings: [...c.warnings] })) } : {}),
      })),
      current,
    );
  }

  async run(): Promise<RunOutcome> {
    const started = Date.now();
    const startedAt = new Date(started).toISOString();
    const { scenario, environment } = this.options;
    const range = this.options.range;
    const nameOf = (id: string) => this.library.get(id)?.name;
    const expansion = expandScenario(scenario, this.library, range);
    this.steps = scenario.steps.map((step, index) => ({
      index,
      stepId: step.id,
      type: step.type,
      description: step.description?.trim() || describeStep(step, nameOf),
      status: 'pending',
      message: null,
      screenshot: null,
      durationMs: null,
      warnings: [],
      ...(step.type === 'runScenario' ? { children: [] } : {}),
    }));
    for (const e of expansion.steps) {
      if (e.path.length < 2) continue;
      const child: ChildStepResult = {
        path: stepPathLabel(e.path),
        depth: e.path.length - 1,
        stepId: e.step.id,
        type: e.step.type,
        description: e.step.description?.trim() || describeStep(e.step, nameOf),
        status: e.active ? 'pending' : 'skipped',
        message: e.active ? null : e.step.disabled ? 'Krok wyłączony.' : null,
        durationMs: null,
        warnings: [],
      };
      this.steps[e.path[0]!]!.children?.push(child);
      this.children.set(child.path, child);
    }

    const finish = (status: RunOutcome['status'], error: string | null): RunOutcome => {
      for (const s of this.steps) {
        if (s.status === 'pending' || s.status === 'running') s.status = 'notRun';
        for (const c of s.children ?? []) {
          if (c.status === 'pending' || c.status === 'running') c.status = s.status === 'skipped' ? 'skipped' : 'notRun';
        }
      }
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

    const problems = preflight(scenario, environment, range, [...this.library.values()]);
    if (problems.length > 0) return finish('error', problems.join('\n'));

    const executed: Scenario = { ...scenario, steps: expansion.steps.map((e) => e.step) };
    for (const name of secretsUsed(executed)) {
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
        if (step.type === 'runScenario') await this.runCall(step, [index]);
        else await this.executeStep(step, result);
        result.status = 'passed';
      } catch (error) {
        result.durationMs = Date.now() - stepStart;
        if (error instanceof RunAborted) {
          result.status = 'notRun';
          return finish('aborted', error.message);
        }
        result.status = 'failed';
        result.message = redact(describePlaywrightError(error, this.timeoutFor(step)), this.secretValues);
        result.screenshot = await this.screenshot(this.failedStep ?? step, index);
        return finish('failed', error instanceof CallFailure ? result.message : `Krok ${index + 1}: ${result.message}`);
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
  private async locate(page: Page, step: Step, target: Target, result: { warnings: string[] }): Promise<PwLocator> {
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

  /**
   * Wykonuje kroki wywołanego scenariusza. Kontrola wstępna sprawdziła już,
   * że scenariusz istnieje i nie tworzy pętli.
   */
  private async runCall(step: StepOf<'runScenario'>, path: number[]): Promise<void> {
    const target = this.library.get(step.scenarioId);
    if (!target) throw new StepFailure(`Scenariusz „${step.scenarioId}” nie istnieje w projekcie.`);
    for (const [i, sub] of target.steps.entries()) {
      const subPath = [...path, i];
      const label = stepPathLabel(subPath);
      const child = this.children.get(label);
      if (!child) throw new StepFailure(`Krok ${label}: brak w planie przebiegu.`);
      if (sub.disabled) continue;
      throwIfAborted(this.signal);
      child.status = 'running';
      this.progress(path[0]!);
      const started = Date.now();
      try {
        if (sub.type === 'runScenario') await this.runCall(sub, subPath);
        else await this.executeStep(sub, child);
      } catch (error) {
        child.durationMs = Date.now() - started;
        if (error instanceof RunAborted) {
          child.status = 'notRun';
          throw error;
        }
        child.status = 'failed';
        if (error instanceof CallFailure) {
          child.message = error.message;
          throw error;
        }
        this.failedStep = sub;
        child.message = redact(describePlaywrightError(error, this.timeoutFor(sub)), this.secretValues);
        throw new CallFailure(`Krok ${label} (scenariusz „${target.name}”): ${child.message}`, { cause: error });
      }
      child.durationMs = Date.now() - started;
      child.status = 'passed';
      this.progress(path[0]!);
    }
  }

  private async executeStep(step: Step, result: { warnings: string[] }): Promise<void> {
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
        const files = [
          ...(step.fileIds ?? []).map((id) => {
            const file = this.options.environment.uploadFile?.(id);
            if (!file) throw new StepFailure(`Brak pliku ${id} w lokalnej bibliotece aplikacji.`);
            return { name: file.name, mimeType: file.mimeType, buffer: file.buffer };
          }),
          ...step.files.map((name) => {
            if (!dir) throw new StepFailure('Nie ustawiono katalogu plików testowych.');
            const path = uploadPath(dir, name);
            return { name, mimeType: 'application/octet-stream', buffer: readFileSync(path) };
          }),
        ];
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
      case 'runScenario':
        throw new StepFailure('Krok „Wykonaj scenariusz” jest wykonywany osobno.');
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
