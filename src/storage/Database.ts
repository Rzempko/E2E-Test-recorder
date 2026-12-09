import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

/**
 * Lokalna baza SQLite (wbudowany moduł node:sqlite – bez natywnych zależności).
 * Schemat wersjonowany przez PRAGMA user_version.
 */

const SCHEMA_MIGRATIONS: readonly string[] = [
  // 1 – scenariusze, środowiska, historia wykonań
  `
  CREATE TABLE scenarios (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    json TEXT NOT NULL,
    format_version INTEGER NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX scenarios_name ON scenarios(name COLLATE NOCASE);

  CREATE TABLE environments (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL UNIQUE COLLATE NOCASE,
    base_url TEXT NOT NULL,
    files_dir TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE scenario_environment (
    scenario_id TEXT PRIMARY KEY REFERENCES scenarios(id) ON DELETE CASCADE,
    environment_id TEXT NOT NULL REFERENCES environments(id) ON DELETE CASCADE
  );

  CREATE TABLE runs (
    id TEXT PRIMARY KEY,
    scenario_id TEXT,
    scenario_name TEXT NOT NULL,
    environment_name TEXT,
    base_url TEXT,
    started_at TEXT NOT NULL,
    finished_at TEXT,
    duration_ms INTEGER,
    status TEXT NOT NULL,
    error TEXT,
    console_log TEXT
  );
  CREATE INDEX runs_started ON runs(started_at DESC);
  CREATE INDEX runs_scenario ON runs(scenario_id);

  CREATE TABLE run_steps (
    run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
    idx INTEGER NOT NULL,
    step_id TEXT NOT NULL,
    step_type TEXT NOT NULL,
    description TEXT NOT NULL,
    status TEXT NOT NULL,
    message TEXT,
    screenshot TEXT,
    duration_ms INTEGER,
    warnings TEXT,
    PRIMARY KEY (run_id, idx)
  );
  `,
  // 2 – sekrety (zaszyfrowane wartości, nigdy nie eksportowane)
  `
  CREATE TABLE secrets (
    name TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    codec TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  `,
  // 3 – projekty (pliki .trproj): ostatnio otwierane i lokalne przypisanie środowiska
  `
  CREATE TABLE recent_projects (
    path TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    opened_at TEXT NOT NULL
  );
  CREATE TABLE project_environment (
    project_id TEXT PRIMARY KEY,
    environment_id TEXT NOT NULL REFERENCES environments(id) ON DELETE CASCADE
  );
  `,
  // 4 – wyniki kroków wywołanych scenariuszy („Wykonaj scenariusz”), JSON
  `
  ALTER TABLE run_steps ADD COLUMN children TEXT;
  `,
  `
  CREATE TABLE uploaded_files (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    mime_type TEXT NOT NULL,
    size INTEGER NOT NULL,
    data TEXT NOT NULL,
    codec TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX uploaded_files_name ON uploaded_files(name COLLATE NOCASE);
  `,
];

export class Database {
  readonly db: DatabaseSync;

  constructor(path: string) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path, { enableForeignKeyConstraints: true });
    if (path !== ':memory:') this.db.exec('PRAGMA journal_mode = WAL');
    this.db.exec('PRAGMA busy_timeout = 5000');
    this.migrate();
  }

  get schemaVersion(): number {
    const row = this.db.prepare('PRAGMA user_version').get() as { user_version: number };
    return row.user_version;
  }

  private migrate(): void {
    const current = this.schemaVersion;
    if (current > SCHEMA_MIGRATIONS.length) {
      throw new Error(
        `Baza danych pochodzi z nowszej wersji aplikacji (schemat ${current}, obsługiwany ${SCHEMA_MIGRATIONS.length}).`,
      );
    }
    for (let v = current; v < SCHEMA_MIGRATIONS.length; v++) {
      this.transaction(() => {
        this.db.exec(SCHEMA_MIGRATIONS[v]!);
        this.db.exec(`PRAGMA user_version = ${v + 1}`);
      });
    }
  }

  /** Wykonuje funkcję w transakcji; wyjątek = ROLLBACK. Obsługuje zagnieżdżenie (SAVEPOINT). */
  private depth = 0;

  transaction<T>(fn: () => T): T {
    const savepoint = `sp_${this.depth}`;
    if (this.depth === 0) this.db.exec('BEGIN IMMEDIATE');
    else this.db.exec(`SAVEPOINT ${savepoint}`);
    this.depth++;
    try {
      const result = fn();
      this.depth--;
      if (this.depth === 0) this.db.exec('COMMIT');
      else this.db.exec(`RELEASE ${savepoint}`);
      return result;
    } catch (error) {
      this.depth--;
      if (this.depth === 0) this.db.exec('ROLLBACK');
      else this.db.exec(`ROLLBACK TO ${savepoint}; RELEASE ${savepoint}`);
      throw error;
    }
  }

  close(): void {
    if (this.db.isOpen) this.db.close();
  }
}
