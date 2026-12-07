import { existsSync, readFileSync, statSync } from 'node:fs';
import { MigrationService } from '../import-export/MigrationService';
import { writeFileAtomic } from '../import-export/ExportService';
import type { Environment } from '../shared/environment';
import { AppError } from '../shared/errors';
import {
  MAX_PROJECT_FILE_BYTES,
  PROJECT_FORMAT,
  PROJECT_VERSION,
  ProjectSchema,
  type OpenedProject,
  type Project,
  type RecentProject,
} from '../shared/project.schema';
import type { Scenario } from '../shared/scenario.schema';
import { referenceIssues } from '../shared/scenarioRefs';
import { toValidationIssues } from '../shared/validation';
import type { Database } from './Database';
import type { EnvironmentRepository } from './EnvironmentRepository';

const MAX_RECENT = 10;

const invalid = (message: string, issues?: ReturnType<typeof toValidationIssues>) =>
  new AppError('PROJECT_INVALID', message, issues ? { issues } : undefined);

/**
 * Pliki projektów (.trproj): odczyt z migracją scenariuszy, walidacja,
 * zapis atomowy oraz dane lokalne projektu w bazie (lista ostatnich
 * projektów, przypisane środowisko). Bez zależności od Electrona.
 */
export class ProjectService {
  private readonly migrations: MigrationService<Scenario>;

  constructor(
    private readonly database: Database,
    private readonly environments: EnvironmentRepository,
    migrations?: MigrationService<Scenario>,
  ) {
    this.migrations = migrations ?? new MigrationService();
  }

  private get db() {
    return this.database.db;
  }

  // ------------------------------------------------------------------ format

  /** Walidacja projektu z migracją scenariuszy zapisanych starszą wersją formatu. */
  parse(raw: unknown): { project: Project; notes: string[] } {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw invalid('Plik nie zawiera projektu.');
    const obj = raw as Record<string, unknown>;
    if (obj['format'] !== PROJECT_FORMAT) throw invalid('To nie jest plik projektu Test Recorder.');
    if (typeof obj['version'] === 'number' && obj['version'] > PROJECT_VERSION) {
      throw invalid(`Projekt zapisano w nowszej wersji aplikacji (format ${obj['version']}, obsługiwany ${PROJECT_VERSION}). Zaktualizuj aplikację.`);
    }
    const notes: string[] = [];
    const scenarios = Array.isArray(obj['scenarios']) ? obj['scenarios'] : [];
    const migrated = scenarios.map((s, index) => {
      const result = this.migrations.parse(s);
      if (!result.ok) {
        const name = typeof s === 'object' && s !== null && typeof (s as Record<string, unknown>)['name'] === 'string' ? (s as Record<string, unknown>)['name'] : `nr ${index + 1}`;
        const detail = result.issues.slice(0, 3).map((i) => i.message).join('; ');
        throw invalid(`Scenariusz „${String(name)}” jest niepoprawny: ${result.message}${detail ? ` (${detail})` : ''}`, result.issues);
      }
      if (result.migrated) notes.push(`Scenariusz „${result.value.name}” zaktualizowano z wersji formatu ${result.sourceVersion}.`);
      return result.value;
    });
    const parsed = ProjectSchema.safeParse({ ...obj, scenarios: migrated });
    if (!parsed.success) {
      const issues = toValidationIssues(parsed.error);
      throw invalid(`Projekt zawiera błędy: ${issues.slice(0, 3).map((i) => i.message).join('; ')}`, issues);
    }
    return { project: parsed.data, notes };
  }

  /** Projekt gotowy do zapisu; błędy jako lista (scenariusz, krok) dla edytora. */
  validate(input: unknown): Project {
    const parsed = ProjectSchema.safeParse(input);
    if (!parsed.success) {
      const issues = toValidationIssues(parsed.error);
      throw invalid(`Projekt zawiera błędy (${issues.length}). Popraw je przed zapisem.`, issues);
    }
    // Odwołania „Wykonaj scenariusz” – sprawdzane przy zapisie (nie przy otwieraniu,
    // żeby projekt z błędnym odwołaniem dało się otworzyć i poprawić).
    const refs = referenceIssues(parsed.data.scenarios);
    if (refs.length > 0) {
      const issues = refs.map((r) => ({
        path: ['scenarios', r.scenarioIndex, 'steps', r.stepIndex, 'scenarioId'],
        stepIndex: r.stepIndex,
        message: `„${parsed.data.scenarios[r.scenarioIndex]!.name}”, krok ${r.stepIndex + 1}: ${r.message}`,
      }));
      throw invalid(`Projekt zawiera błędy (${issues.length}). Popraw je przed zapisem: ${issues[0]!.message}`, issues);
    }
    return parsed.data;
  }

  read(path: string): OpenedProject {
    let size: number;
    try {
      const st = statSync(path);
      if (!st.isFile()) throw invalid('Wskazana ścieżka nie jest plikiem.');
      size = st.size;
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw new AppError('NOT_FOUND', `Nie można otworzyć projektu: ${(error as Error).message}`);
    }
    if (size > MAX_PROJECT_FILE_BYTES) throw invalid(`Plik projektu jest zbyt duży (limit ${MAX_PROJECT_FILE_BYTES / 1024 / 1024} MB).`);
    let raw: unknown;
    try {
      raw = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(readFileSync(path)).replace(/^﻿/, ''));
    } catch {
      throw invalid('Plik projektu nie zawiera poprawnego JSON (UTF-8).');
    }
    const { project, notes } = this.parse(raw);
    this.touchRecent(path, project.name);
    return { project, path, notes };
  }

  /** Zapis atomowy (plik tymczasowy + zmiana nazwy) – przerwany zapis nie psuje projektu. */
  write(path: string, input: unknown, now: Date = new Date()): Project {
    const candidate = typeof input === 'object' && input !== null ? { ...(input as object), updatedAt: now.toISOString() } : input;
    const project = this.validate(candidate);
    writeFileAtomic(path, Buffer.from(`${JSON.stringify(project, null, 2)}\n`, 'utf8'));
    this.touchRecent(path, project.name, now);
    return project;
  }

  // ------------------------------------------------------------------ ostatnie projekty

  recent(): RecentProject[] {
    const rows = this.db.prepare('SELECT path, name, opened_at FROM recent_projects ORDER BY opened_at DESC').all() as unknown as {
      path: string;
      name: string;
      opened_at: string;
    }[];
    return rows.map((r) => ({ path: r.path, name: r.name, openedAt: r.opened_at, exists: existsSync(r.path) }));
  }

  touchRecent(path: string, name: string, now: Date = new Date()): void {
    this.db
      .prepare(
        `INSERT INTO recent_projects (path, name, opened_at) VALUES (?, ?, ?)
         ON CONFLICT(path) DO UPDATE SET name = excluded.name, opened_at = excluded.opened_at`,
      )
      .run(path, name, now.toISOString());
    const stale = this.db.prepare('SELECT path FROM recent_projects ORDER BY opened_at DESC LIMIT -1 OFFSET ?').all(MAX_RECENT) as unknown as {
      path: string;
    }[];
    for (const r of stale) this.removeRecent(r.path);
  }

  removeRecent(path: string): void {
    this.db.prepare('DELETE FROM recent_projects WHERE path = ?').run(path);
  }

  // ------------------------------------------------------------------ środowisko projektu (lokalne)

  environmentFor(projectId: string): Environment | null {
    const row = this.db.prepare('SELECT environment_id FROM project_environment WHERE project_id = ?').get(projectId) as
      | { environment_id: string }
      | undefined;
    if (!row) return null;
    try {
      return this.environments.get(row.environment_id);
    } catch {
      return null;
    }
  }

  assignEnvironment(projectId: string, environmentId: string | null): void {
    if (environmentId === null) {
      this.db.prepare('DELETE FROM project_environment WHERE project_id = ?').run(projectId);
      return;
    }
    this.environments.get(environmentId);
    this.db
      .prepare(
        `INSERT INTO project_environment (project_id, environment_id) VALUES (?, ?)
         ON CONFLICT(project_id) DO UPDATE SET environment_id = excluded.environment_id`,
      )
      .run(projectId, environmentId);
  }
}
