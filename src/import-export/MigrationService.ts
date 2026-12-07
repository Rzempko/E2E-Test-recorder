import type { z } from 'zod';
import { SCENARIO_FORMAT, SCENARIO_VERSION, ScenarioSchema, type Scenario } from '../shared/scenario.schema';
import { toValidationIssues, type ValidationIssue } from '../shared/validation';

/**
 * Migracje formatu scenariusza.
 *
 * Każda migracja przekształca surowy JSON wersji N w surowy JSON wersji N+1.
 * Odczyt: JSON → sprawdzenie formatu i wersji → łańcuch migracji → walidacja
 * Zod bieżącej wersji. Plików nie zmieniamy „w miejscu” – migracja dotyczy
 * danych wczytanych do pamięci; zapis zawsze w bieżącej wersji.
 */

export type RawObject = Record<string, unknown>;

export interface Migration {
  from: number;
  description: string;
  migrate(raw: RawObject): RawObject;
}

/**
 * Rejestr migracji produkcyjnych. Wersja 1 jest pierwszą wersją formatu –
 * kolejne zmiany niekompatybilne dodają tu wpis { from: 1, ... } itd.
 */
export const SCENARIO_MIGRATIONS: readonly Migration[] = [];

export type ParseFailureCode =
  | 'NOT_OBJECT'
  | 'WRONG_FORMAT'
  | 'INVALID_VERSION'
  | 'UNSUPPORTED_VERSION'
  | 'MIGRATION_FAILED'
  | 'INVALID';

export type ParseResult<T> =
  | { ok: true; value: T; sourceVersion: number; migrated: boolean }
  | { ok: false; code: ParseFailureCode; message: string; sourceVersion: number | null; issues: ValidationIssue[] };

export interface MigrationServiceOptions<T> {
  format: string;
  currentVersion: number;
  schema: z.ZodType<T>;
  migrations: readonly Migration[];
}

export class MigrationService<T = Scenario> {
  private readonly options: MigrationServiceOptions<T>;

  constructor(options?: Partial<MigrationServiceOptions<T>>) {
    this.options = {
      format: SCENARIO_FORMAT,
      currentVersion: SCENARIO_VERSION,
      schema: ScenarioSchema as unknown as z.ZodType<T>,
      migrations: SCENARIO_MIGRATIONS,
      ...options,
    };
    this.checkChain();
  }

  get currentVersion(): number {
    return this.options.currentVersion;
  }

  /** Rejestr musi pokrywać ciągły łańcuch 1 → current. */
  private checkChain(): void {
    const { migrations, currentVersion } = this.options;
    const froms = new Set<number>();
    for (const m of migrations) {
      if (froms.has(m.from)) throw new Error(`Zduplikowana migracja z wersji ${m.from}`);
      froms.add(m.from);
      if (m.from < 1 || m.from >= currentVersion) throw new Error(`Migracja z wersji ${m.from} poza zakresem 1..${currentVersion - 1}`);
    }
  }

  /** Najstarsza wersja, którą da się zmigrować do bieżącej. */
  get oldestSupportedVersion(): number {
    let v = this.options.currentVersion;
    const froms = new Set(this.options.migrations.map((m) => m.from));
    while (froms.has(v - 1)) v--;
    return v;
  }

  parseJson(text: string): ParseResult<T> {
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch (error) {
      return {
        ok: false,
        code: 'NOT_OBJECT',
        message: `Plik nie zawiera poprawnego JSON: ${error instanceof Error ? error.message : String(error)}`,
        sourceVersion: null,
        issues: [],
      };
    }
    return this.parse(raw);
  }

  parse(raw: unknown): ParseResult<T> {
    const fail = (code: ParseFailureCode, message: string, sourceVersion: number | null, issues: ValidationIssue[] = []) =>
      ({ ok: false, code, message, sourceVersion, issues }) as const;

    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      return fail('NOT_OBJECT', 'Plik nie zawiera obiektu scenariusza.', null);
    }
    const obj = raw as RawObject;
    if (obj['format'] !== this.options.format) {
      return fail('WRONG_FORMAT', `To nie jest plik scenariusza (oczekiwano formatu „${this.options.format}”).`, null);
    }
    const version = obj['version'];
    if (typeof version !== 'number' || !Number.isInteger(version) || version < 1) {
      return fail('INVALID_VERSION', 'Niepoprawny numer wersji formatu scenariusza.', null);
    }
    if (version > this.options.currentVersion) {
      return fail(
        'UNSUPPORTED_VERSION',
        `Scenariusz zapisano w nowszej wersji formatu (${version}). Ta aplikacja obsługuje wersje do ${this.options.currentVersion} – zaktualizuj aplikację.`,
        version,
      );
    }
    if (version < this.oldestSupportedVersion) {
      return fail(
        'UNSUPPORTED_VERSION',
        `Wersja formatu ${version} jest zbyt stara i nie może zostać zmigrowana (najstarsza obsługiwana: ${this.oldestSupportedVersion}).`,
        version,
      );
    }

    let current: RawObject = structuredClone(obj);
    for (let v = version; v < this.options.currentVersion; v++) {
      const migration = this.options.migrations.find((m) => m.from === v)!;
      try {
        current = migration.migrate(current);
        current['version'] = v + 1;
      } catch (error) {
        return fail(
          'MIGRATION_FAILED',
          `Nie udało się zmigrować scenariusza z wersji ${v} do ${v + 1}: ${error instanceof Error ? error.message : String(error)}`,
          version,
        );
      }
    }

    const parsed = this.options.schema.safeParse(current);
    if (!parsed.success) {
      const issues = toValidationIssues(parsed.error);
      return fail('INVALID', `Scenariusz zawiera niepoprawne dane (${issues.length} błędów).`, version, issues);
    }
    return { ok: true, value: parsed.data, sourceVersion: version, migrated: version !== this.options.currentVersion };
  }
}
