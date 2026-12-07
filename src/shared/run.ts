import { z } from 'zod';

/**
 * Model wyniku odtwarzania scenariusza (Runner) – wspólny dla procesu
 * main, bazy danych i renderera.
 */

export const StepRunStatusSchema = z.enum(['pending', 'running', 'passed', 'failed', 'skipped', 'notRun']);

/**
 * Wynik kroku wykonanego wewnątrz wywołanego scenariusza („Wykonaj scenariusz”),
 * w kolejności wykonania (przejście w głąb). `path` – numer kroku, np. „3.2”.
 */
export const ChildStepResultSchema = z.object({
  path: z.string(),
  depth: z.number().int().min(1),
  stepId: z.string(),
  type: z.string(),
  description: z.string(),
  status: StepRunStatusSchema,
  message: z.string().nullable(),
  durationMs: z.number().int().nonnegative().nullable(),
  warnings: z.array(z.string()),
});

export const StepResultSchema = z.object({
  index: z.number().int().nonnegative(),
  stepId: z.string(),
  type: z.string(),
  description: z.string(),
  status: StepRunStatusSchema,
  message: z.string().nullable(),
  /** Nazwa pliku zrzutu ekranu (w katalogu raportu przebiegu). */
  screenshot: z.string().nullable(),
  durationMs: z.number().int().nonnegative().nullable(),
  /** Ostrzeżenia, np. użycie selektora zapasowego. */
  warnings: z.array(z.string()),
  /** Kroki wywołanego scenariusza (tylko krok „Wykonaj scenariusz”). */
  children: z.array(ChildStepResultSchema).optional(),
});

export const RunStatusSchema = z.enum(['running', 'passed', 'failed', 'aborted', 'error']);

export const ConsoleEntrySchema = z.object({
  type: z.string(),
  text: z.string(),
  page: z.string(),
  at: z.string(),
});

export const RunSummarySchema = z.object({
  id: z.string(),
  scenarioId: z.string().nullable(),
  scenarioName: z.string(),
  environmentName: z.string().nullable(),
  baseUrl: z.string().nullable(),
  startedAt: z.string(),
  finishedAt: z.string().nullable(),
  durationMs: z.number().int().nullable(),
  status: RunStatusSchema,
  error: z.string().nullable(),
  stepCount: z.number().int(),
  failedStep: z.number().int().nullable(),
});

export const RunDetailSchema = RunSummarySchema.extend({
  steps: z.array(StepResultSchema),
  console: z.array(ConsoleEntrySchema),
});

export const RunnerStateSchema = z.enum(['idle', 'running', 'stopping']);

export const RunnerStatusSchema = z.object({
  state: RunnerStateSchema,
  /** Ostatni (lub bieżący) przebieg; null przed pierwszym uruchomieniem. */
  run: RunDetailSchema.nullable(),
  currentIndex: z.number().int().nullable(),
});

export type StepRunStatus = z.infer<typeof StepRunStatusSchema>;
export type StepResult = z.infer<typeof StepResultSchema>;
export type ChildStepResult = z.infer<typeof ChildStepResultSchema>;
export type RunStatus = z.infer<typeof RunStatusSchema>;
export type ConsoleEntry = z.infer<typeof ConsoleEntrySchema>;
export type RunSummary = z.infer<typeof RunSummarySchema>;
export type RunDetail = z.infer<typeof RunDetailSchema>;
export type RunnerState = z.infer<typeof RunnerStateSchema>;
export type RunnerStatus = z.infer<typeof RunnerStatusSchema>;

export const RUN_STATUS_LABELS: Record<RunStatus, string> = {
  running: 'W toku',
  passed: 'Zaliczony',
  failed: 'Niezaliczony',
  aborted: 'Przerwany',
  error: 'Błąd',
};

export const STEP_STATUS_LABELS: Record<StepRunStatus, string> = {
  pending: 'Oczekuje',
  running: 'W toku',
  passed: 'OK',
  failed: 'Błąd',
  skipped: 'Pominięty',
  notRun: 'Nie wykonano',
};
