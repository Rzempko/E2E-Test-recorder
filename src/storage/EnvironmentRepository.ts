import { AppError } from '../shared/errors';
import { EnvironmentInputSchema, type Environment } from '../shared/environment';
import { randomSuffix } from '../shared/ids';
import { toValidationIssues } from '../shared/validation';
import type { Database } from './Database';

interface Row {
  id: string;
  name: string;
  base_url: string;
  files_dir: string | null;
  created_at: string;
  updated_at: string;
}

const toEnvironment = (r: Row): Environment => ({
  id: r.id,
  name: r.name,
  baseUrl: r.base_url,
  filesDir: r.files_dir,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});

export class EnvironmentRepository {
  constructor(private readonly database: Database) {}

  private get db() {
    return this.database.db;
  }

  list(): Environment[] {
    return (this.db.prepare('SELECT * FROM environments ORDER BY name COLLATE NOCASE').all() as unknown as Row[]).map(toEnvironment);
  }

  get(id: string): Environment {
    const row = this.db.prepare('SELECT * FROM environments WHERE id = ?').get(id) as Row | undefined;
    if (!row) throw new AppError('NOT_FOUND', 'Nie znaleziono środowiska.');
    return toEnvironment(row);
  }

  save(input: unknown, now: Date = new Date()): Environment {
    const parsed = EnvironmentInputSchema.safeParse(input);
    if (!parsed.success) {
      const issues = toValidationIssues(parsed.error);
      throw new AppError('VALIDATION', issues.map((i) => i.message).join('; '), { issues });
    }
    const env = parsed.data;
    const timestamp = now.toISOString();
    const duplicate = this.db
      .prepare('SELECT id FROM environments WHERE name = ? COLLATE NOCASE AND id <> ?')
      .get(env.name, env.id ?? '') as { id: string } | undefined;
    if (duplicate) throw new AppError('CONFLICT', `Środowisko o nazwie „${env.name}” już istnieje.`);

    if (env.id) {
      const result = this.db
        .prepare('UPDATE environments SET name = ?, base_url = ?, files_dir = ?, updated_at = ? WHERE id = ?')
        .run(env.name, env.baseUrl, env.filesDir ?? null, timestamp, env.id);
      if (result.changes === 0) throw new AppError('NOT_FOUND', 'Nie znaleziono środowiska.');
      return this.get(env.id);
    }
    const id = `env-${randomSuffix(8)}`;
    this.db
      .prepare('INSERT INTO environments (id, name, base_url, files_dir, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(id, env.name, env.baseUrl, env.filesDir ?? null, timestamp, timestamp);
    return this.get(id);
  }

  delete(id: string): void {
    const result = this.db.prepare('DELETE FROM environments WHERE id = ?').run(id);
    if (result.changes === 0) throw new AppError('NOT_FOUND', 'Nie znaleziono środowiska.');
  }

  /** Lokalne przypisanie scenariusza do środowiska (null = usuń przypisanie). */
  assign(scenarioId: string, environmentId: string | null): void {
    if (environmentId === null) {
      this.db.prepare('DELETE FROM scenario_environment WHERE scenario_id = ?').run(scenarioId);
      return;
    }
    this.get(environmentId);
    this.db
      .prepare(
        `INSERT INTO scenario_environment (scenario_id, environment_id) VALUES (?, ?)
         ON CONFLICT(scenario_id) DO UPDATE SET environment_id = excluded.environment_id`,
      )
      .run(scenarioId, environmentId);
  }

  environmentFor(scenarioId: string): Environment | null {
    const row = this.db
      .prepare(
        'SELECT e.* FROM environments e JOIN scenario_environment se ON se.environment_id = e.id WHERE se.scenario_id = ?',
      )
      .get(scenarioId) as Row | undefined;
    return row ? toEnvironment(row) : null;
  }
}
