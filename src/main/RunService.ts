import { existsSync, readFileSync, rmSync } from 'node:fs';
import { isAbsolute, join, relative, resolve } from 'node:path';
import type { BrowserContext, Page } from 'playwright';
import { Runner, type RunOutcome } from '../engine/Runner';
import { describeStep } from '../shared/describe';
import { AppError } from '../shared/errors';
import { randomSuffix } from '../shared/ids';
import type { RunDetail, RunnerStatus, StepResult } from '../shared/run';
import type { Scenario } from '../shared/scenario.schema';
import type { Environment } from '../shared/environment';
import type { RunRepository } from '../storage/RunRepository';

/**
 * Uruchamianie scenariuszy z aplikacji: jeden przebieg naraz, postęp
 * publikowany do panelu, wynik i zrzuty ekranu zapisywane w raportach.
 */

export interface RunServiceDeps {
  runs: RunRepository;
  reportsDir: string;
  /** Kontekst i karta przeglądarki (uruchamia przeglądarkę, jeśli trzeba). */
  page(): Promise<{ context: BrowserContext; page: Page }>;
  secret(name: string): string | undefined;
  uploadFile?(id: string): { name: string; mimeType: string; buffer: Buffer } | undefined;
  hasUploadFile?(id: string): boolean;
  /** Wywoływane przed startem – np. sprawdzenie, czy nie trwa nagrywanie. */
  assertCanStart?(): void;
  stepTimeoutMs?: number;
  /** Ile przebiegów przechowywać (starsze są usuwane razem ze zrzutami). */
  keepRuns?: number;
  log?(message: string): void;
}

export interface StartRunInput {
  scenario: Scenario;
  /** Scenariusze wykonywane krokami „Wykonaj scenariusz”. */
  library?: Scenario[] | undefined;
  environment: Environment | null;
  /** Zakres kroków (indeksy włącznie) – „odtwórz od kroku”, „wykonaj krok”. */
  range?: { from: number; to: number } | undefined;
}

const RUN_ID = /^run-[a-z0-9-]{1,64}$/;
const SCREENSHOT = /^step-\d{3}\.png$/;

export class RunService {
  private status: RunnerStatus = { state: 'idle', run: null, currentIndex: null };
  private controller: AbortController | null = null;
  private current: Promise<RunDetail> | null = null;
  private readonly listeners = new Set<(status: RunnerStatus) => void>();

  constructor(private readonly deps: RunServiceDeps) {
    const interrupted = deps.runs.markInterrupted();
    if (interrupted > 0) deps.log?.(`Oznaczono ${interrupted} przerwanych przebiegów.`);
  }

  onChange(listener: (status: RunnerStatus) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  getStatus(): RunnerStatus {
    return this.status;
  }

  isActive(): boolean {
    return this.status.state !== 'idle';
  }

  private set(status: RunnerStatus): void {
    this.status = status;
    for (const l of this.listeners) l(status);
  }

  /**
   * Rozpoczyna przebieg i zwraca od razu (postęp przez onChange).
   * Błędy konfiguracji (brak środowiska, sekretu…) kończą przebieg ze
   * statusem „error” i trafiają do raportu – użytkownik widzi przyczynę.
   */
  async start(input: StartRunInput): Promise<RunnerStatus> {
    if (this.isActive()) throw new AppError('RUNNER_BUSY', 'Trwa już odtwarzanie innego scenariusza.');
    this.deps.assertCanStart?.();
    const { scenario, environment } = input;

    // Brak przypisanego środowiska: adres, na którym nagrano scenariusz (ten sam komputer).
    const baseUrl = environment?.baseUrl ?? scenario.baseUrl;
    const environmentName = environment?.name ?? (scenario.baseUrl ? 'adres z nagrania' : null);
    const id = `run-${Date.now().toString(36)}-${randomSuffix(6).toLowerCase()}`;
    const startedAt = new Date().toISOString();
    const controller = new AbortController();
    this.controller = controller;

    const run: RunDetail = {
      id,
      scenarioId: scenario.id,
      scenarioName: scenario.name,
      environmentName,
      baseUrl: baseUrl ?? null,
      startedAt,
      finishedAt: null,
      durationMs: null,
      status: 'running',
      error: null,
      stepCount: scenario.steps.length,
      failedStep: null,
      steps: [],
      console: [],
    };
    this.deps.runs.start({ id, scenarioId: scenario.id, scenarioName: scenario.name, environmentName, baseUrl: baseUrl ?? null, startedAt });
    this.set({ state: 'running', run, currentIndex: null });

    this.current = this.execute(run, scenario, input.library ?? [], environment, baseUrl, controller, input.range).finally(() => {
      this.controller = null;
      this.current = null;
    });
    this.current.catch(() => undefined);
    return this.status;
  }

  private async execute(
    run: RunDetail,
    scenario: Scenario,
    library: Scenario[],
    environment: Environment | null,
    baseUrl: string | undefined,
    controller: AbortController,
    range: StartRunInput['range'],
  ): Promise<RunDetail> {
    let outcome: RunOutcome;
    try {
      const { context, page } = await this.deps.page();
      const runner = new Runner({
        context,
        page,
        scenario,
        library,
        environment: {
          baseUrl,
          filesDir: environment?.filesDir ?? null,
          secret: (n) => this.deps.secret(n),
          ...(this.deps.uploadFile ? { uploadFile: (id: string) => this.deps.uploadFile!(id) } : {}),
          ...(this.deps.hasUploadFile ? { hasUploadFile: (id: string) => this.deps.hasUploadFile!(id) } : {}),
        },
        artifactsDir: this.artifactsDir(run.id),
        signal: controller.signal,
        ...(range ? { range } : {}),
        ...(this.deps.stepTimeoutMs ? { stepTimeoutMs: this.deps.stepTimeoutMs } : {}),
        onProgress: (steps: StepResult[], currentIndex) => {
          if (this.status.run?.id !== run.id) return;
          this.set({ state: this.status.state, run: { ...run, steps }, currentIndex });
        },
      });
      outcome = await runner.run();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const now = new Date().toISOString();
      outcome = {
        status: 'error',
        error: message,
        steps: scenario.steps.map((s, index) => ({
          index,
          stepId: s.id,
          type: s.type,
          description: s.description?.trim() || describeStep(s, (id) => library.find((l) => l.id === id)?.name),
          status: 'notRun',
          message: null,
          screenshot: null,
          durationMs: null,
          warnings: [],
        })),
        console: [],
        startedAt: run.startedAt,
        finishedAt: now,
        durationMs: Date.parse(now) - Date.parse(run.startedAt),
      };
    }

    try {
      this.deps.runs.finish(run.id, outcome);
      this.prune();
    } catch (error) {
      this.deps.log?.(`Zapis raportu ${run.id}: ${String(error)}`);
    }
    const detail: RunDetail = {
      ...run,
      status: outcome.status,
      error: outcome.error,
      finishedAt: outcome.finishedAt,
      durationMs: outcome.durationMs,
      steps: outcome.steps,
      console: outcome.console,
      failedStep: outcome.steps.find((s) => s.status === 'failed')?.index ?? null,
    };
    this.set({ state: 'idle', run: detail, currentIndex: null });
    return detail;
  }

  /** Przerywa bieżący przebieg (krok w toku zostaje oznaczony „nie wykonano”). */
  stop(): RunnerStatus {
    if (this.controller && this.status.state === 'running') {
      this.set({ ...this.status, state: 'stopping' });
      this.controller.abort();
    }
    return this.status;
  }

  /** Czeka na zakończenie bieżącego przebiegu (testy, zamykanie aplikacji). */
  async waitForIdle(): Promise<RunDetail | null> {
    return this.current ? this.current : this.status.run;
  }

  async dispose(): Promise<void> {
    this.stop();
    await this.waitForIdle().catch(() => undefined);
  }

  // ------------------------------------------------------------------ raporty

  private artifactsDir(runId: string): string {
    if (!RUN_ID.test(runId)) throw new AppError('VALIDATION', 'Niepoprawny identyfikator przebiegu.');
    const root = resolve(this.deps.reportsDir);
    const dir = resolve(root, runId);
    const rel = relative(root, dir);
    if (!rel || rel.startsWith('..') || isAbsolute(rel)) throw new AppError('FORBIDDEN', 'Niepoprawna ścieżka raportu.');
    return dir;
  }

  /** Zrzut ekranu kroku jako data URL (renderer nie ma dostępu do plików). */
  screenshot(runId: string, file: string): string {
    if (!SCREENSHOT.test(file)) throw new AppError('VALIDATION', 'Niepoprawna nazwa zrzutu ekranu.');
    const path = join(this.artifactsDir(runId), file);
    if (!existsSync(path)) throw new AppError('NOT_FOUND', 'Plik zrzutu ekranu nie istnieje (mógł zostać usunięty).');
    return `data:image/png;base64,${readFileSync(path).toString('base64')}`;
  }

  reportDir(runId: string): string {
    this.deps.runs.get(runId);
    return this.artifactsDir(runId);
  }

  deleteRun(runId: string): boolean {
    if (this.status.state !== 'idle' && this.status.run?.id === runId) {
      throw new AppError('RUNNER_BUSY', 'Nie można usunąć raportu przebiegu, który trwa.');
    }
    const dir = this.artifactsDir(runId);
    const deleted = this.deps.runs.delete(runId);
    rmSync(dir, { recursive: true, force: true });
    return deleted;
  }

  private prune(): void {
    for (const id of this.deps.runs.overLimit(this.deps.keepRuns ?? 200)) {
      try {
        this.deleteRun(id);
      } catch (error) {
        this.deps.log?.(`Usuwanie starego raportu ${id}: ${String(error)}`);
      }
    }
  }
}
