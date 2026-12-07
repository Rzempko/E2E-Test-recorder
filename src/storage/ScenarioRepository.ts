import { AppError } from '../shared/errors';
import { ScenarioSchema, type Scenario } from '../shared/scenario.schema';
import { toValidationIssues } from '../shared/validation';
import { MigrationService } from '../import-export/MigrationService';
import type { Database } from './Database';

export interface ScenarioSummary {
  id: string;
  name: string;
  description: string;
  stepCount: number;
  createdAt: string;
  updatedAt: string;
  environmentId: string | null;
}

interface Row {
  id: string;
  name: string;
  json: string;
  created_at: string;
  updated_at: string;
  environment_id: string | null;
}

export class ScenarioRepository {
  constructor(
    private readonly database: Database,
    private readonly migrations: MigrationService<Scenario> = new MigrationService(),
  ) {}

  private get db() {
    return this.database.db;
  }

  list(): ScenarioSummary[] {
    const rows = this.db
      .prepare(
        `SELECT s.id, s.name, s.json, s.created_at, s.updated_at, se.environment_id
         FROM scenarios s LEFT JOIN scenario_environment se ON se.scenario_id = s.id
         ORDER BY s.name COLLATE NOCASE, s.id`,
      )
      .all() as unknown as Row[];
    return rows.map((row) => {
      let description = '';
      let stepCount = 0;
      try {
        const raw = JSON.parse(row.json) as { description?: unknown; steps?: unknown };
        description = typeof raw.description === 'string' ? raw.description : '';
        stepCount = Array.isArray(raw.steps) ? raw.steps.length : 0;
      } catch {
        // uszkodzony wiersz – widoczny na liście, błąd pojawi się przy otwarciu
      }
      return {
        id: row.id,
        name: row.name,
        description,
        stepCount,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
        environmentId: row.environment_id,
      };
    });
  }

  exists(id: string): boolean {
    return this.db.prepare('SELECT 1 FROM scenarios WHERE id = ?').get(id) !== undefined;
  }

  findByName(name: string): { id: string; name: string }[] {
    return this.db
      .prepare('SELECT id, name FROM scenarios WHERE name = ? COLLATE NOCASE')
      .all(name.trim()) as unknown as { id: string; name: string }[];
  }

  /** Odczyt z migracją do bieżącej wersji formatu (dane zapisane przez starszą aplikację). */
  get(id: string): Scenario {
    const row = this.db.prepare('SELECT json FROM scenarios WHERE id = ?').get(id) as { json: string } | undefined;
    if (!row) throw new AppError('NOT_FOUND', `Nie znaleziono scenariusza „${id}”.`);
    const result = this.migrations.parseJson(row.json);
    if (!result.ok) {
      throw new AppError('SCENARIO_INVALID', `Scenariusz „${id}” jest uszkodzony: ${result.message}`, { issues: result.issues });
    }
    return result.value;
  }

  private validate(scenario: unknown): Scenario {
    const parsed = ScenarioSchema.safeParse(scenario);
    if (!parsed.success) {
      const issues = toValidationIssues(parsed.error);
      throw new AppError('SCENARIO_INVALID', `Scenariusz zawiera błędy (${issues.length}). Popraw je przed zapisem.`, {
        issues,
      });
    }
    return parsed.data;
  }

  /** Wstawia nowy lub nadpisuje istniejący scenariusz (po walidacji). */
  save(input: unknown): Scenario {
    const scenario = this.validate(input);
    this.db
      .prepare(
        `INSERT INTO scenarios (id, name, json, format_version, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET name = excluded.name, json = excluded.json,
           format_version = excluded.format_version, updated_at = excluded.updated_at`,
      )
      .run(
        scenario.id,
        scenario.name,
        JSON.stringify(scenario),
        scenario.version,
        scenario.createdAt,
        scenario.updatedAt,
      );
    return scenario;
  }

  /** Wstawia nowy scenariusz; istniejący identyfikator = błąd. */
  insert(input: unknown): Scenario {
    const scenario = this.validate(input);
    if (this.exists(scenario.id)) throw new AppError('CONFLICT', `Scenariusz o identyfikatorze „${scenario.id}” już istnieje.`);
    return this.save(scenario);
  }

  delete(id: string): void {
    const result = this.db.prepare('DELETE FROM scenarios WHERE id = ?').run(id);
    if (result.changes === 0) throw new AppError('NOT_FOUND', `Nie znaleziono scenariusza „${id}”.`);
  }
}
