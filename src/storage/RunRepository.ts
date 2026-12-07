import { z } from 'zod';
import { AppError } from '../shared/errors';
import { ChildStepResultSchema, ConsoleEntrySchema, type ConsoleEntry, type RunDetail, type RunStatus, type RunSummary, type StepResult } from '../shared/run';
import type { Database } from './Database';

/** Historia wykonań scenariuszy (raporty). */

interface RunRow {
  id: string;
  scenario_id: string | null;
  scenario_name: string;
  environment_name: string | null;
  base_url: string | null;
  started_at: string;
  finished_at: string | null;
  duration_ms: number | null;
  status: RunStatus;
  error: string | null;
  console_log: string | null;
  step_count: number;
  failed_step: number | null;
}

interface StepRow {
  idx: number;
  step_id: string;
  step_type: string;
  description: string;
  status: StepResult['status'];
  message: string | null;
  screenshot: string | null;
  duration_ms: number | null;
  warnings: string | null;
  children: string | null;
}

const SUMMARY_SELECT = `
  SELECT r.*,
    (SELECT COUNT(*) FROM run_steps s WHERE s.run_id = r.id) AS step_count,
    (SELECT MIN(s.idx) FROM run_steps s WHERE s.run_id = r.id AND s.status = 'failed') AS failed_step
  FROM runs r`;

const toSummary = (r: RunRow): RunSummary => ({
  id: r.id,
  scenarioId: r.scenario_id,
  scenarioName: r.scenario_name,
  environmentName: r.environment_name,
  baseUrl: r.base_url,
  startedAt: r.started_at,
  finishedAt: r.finished_at,
  durationMs: r.duration_ms,
  status: r.status,
  error: r.error,
  stepCount: r.step_count,
  failedStep: r.failed_step,
});

function parseJson<T>(text: string | null, schema: z.ZodType<T>, fallback: T): T {
  if (!text) return fallback;
  try {
    const parsed = schema.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data : fallback;
  } catch {
    return fallback;
  }
}

export interface NewRun {
  id: string;
  scenarioId: string;
  scenarioName: string;
  environmentName: string | null;
  baseUrl: string | null;
  startedAt: string;
}

export interface FinishedRun {
  status: Exclude<RunStatus, 'running'>;
  error: string | null;
  finishedAt: string;
  durationMs: number;
  steps: StepResult[];
  console: ConsoleEntry[];
}

export class RunRepository {
  constructor(private readonly database: Database) {}

  private get db() {
    return this.database.db;
  }

  /**
   * Przebiegi pozostawione w stanie „running” (np. awaria aplikacji w trakcie)
   * oznaczane są przy starcie jako przerwane.
   */
  markInterrupted(): number {
    return Number(
      this.db
        .prepare(`UPDATE runs SET status = 'aborted', error = 'Przebieg przerwany (zamknięcie aplikacji).' WHERE status = 'running'`)
        .run().changes,
    );
  }

  start(run: NewRun): void {
    this.db
      .prepare(
        `INSERT INTO runs (id, scenario_id, scenario_name, environment_name, base_url, started_at, status)
         VALUES (?, ?, ?, ?, ?, ?, 'running')`,
      )
      .run(run.id, run.scenarioId, run.scenarioName, run.environmentName, run.baseUrl, run.startedAt);
  }

  finish(id: string, result: FinishedRun): void {
    this.database.transaction(() => {
      this.db
        .prepare('UPDATE runs SET status = ?, error = ?, finished_at = ?, duration_ms = ?, console_log = ? WHERE id = ?')
        .run(result.status, result.error, result.finishedAt, result.durationMs, JSON.stringify(result.console), id);
      this.db.prepare('DELETE FROM run_steps WHERE run_id = ?').run(id);
      const insert = this.db.prepare(
        `INSERT INTO run_steps (run_id, idx, step_id, step_type, description, status, message, screenshot, duration_ms, warnings, children)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const s of result.steps) {
        insert.run(
          id, s.index, s.stepId, s.type, s.description, s.status, s.message, s.screenshot, s.durationMs, JSON.stringify(s.warnings),
          s.children ? JSON.stringify(s.children) : null,
        );
      }
    });
  }

  list(options: { scenarioId?: string | undefined; limit?: number } = {}): RunSummary[] {
    const limit = Math.min(Math.max(options.limit ?? 200, 1), 1000);
    const rows = options.scenarioId
      ? this.db.prepare(`${SUMMARY_SELECT} WHERE r.scenario_id = ? ORDER BY r.started_at DESC LIMIT ?`).all(options.scenarioId, limit)
      : this.db.prepare(`${SUMMARY_SELECT} ORDER BY r.started_at DESC LIMIT ?`).all(limit);
    return (rows as unknown as RunRow[]).map(toSummary);
  }

  get(id: string): RunDetail {
    const row = this.db.prepare(`${SUMMARY_SELECT} WHERE r.id = ?`).get(id) as RunRow | undefined;
    if (!row) throw new AppError('NOT_FOUND', 'Nie znaleziono raportu.');
    const steps = (this.db.prepare('SELECT * FROM run_steps WHERE run_id = ? ORDER BY idx').all(id) as unknown as StepRow[]).map(
      (s): StepResult => ({
        index: s.idx,
        stepId: s.step_id,
        type: s.step_type,
        description: s.description,
        status: s.status,
        message: s.message,
        screenshot: s.screenshot,
        durationMs: s.duration_ms,
        warnings: parseJson(s.warnings, z.array(z.string()), []),
        ...(s.children ? { children: parseJson(s.children, z.array(ChildStepResultSchema), []) } : {}),
      }),
    );
    return { ...toSummary(row), steps, console: parseJson(row.console_log, z.array(ConsoleEntrySchema), []) };
  }

  delete(id: string): boolean {
    return Number(this.db.prepare('DELETE FROM runs WHERE id = ?').run(id).changes) > 0;
  }

  /** Najstarsze przebiegi ponad limit – do usunięcia (z plikami). */
  overLimit(keep: number): string[] {
    const rows = this.db
      .prepare(`SELECT id FROM runs WHERE status <> 'running' ORDER BY started_at DESC LIMIT -1 OFFSET ?`)
      .all(keep) as Array<{ id: string }>;
    return rows.map((r) => r.id);
  }
}
