import { AppError } from '../shared/errors';
import { SecretNameSchema } from '../shared/scenario.schema';
import type { Database } from '../storage/Database';
import { plainCodec, type SecretCodec } from './SessionManager';

/**
 * Lokalny magazyn sekretów (hasła, tokeny) używanych w krokach przez
 * odwołanie { secret: "NAZWA" }. Wartości:
 *  - leżą w tabeli `secrets` bazy SQLite, zaszyfrowane (domyślnie AES-256-GCM
 *    kluczem lokalnym – LocalKeyCodec, bez pęku kluczy systemu),
 *  - nigdy nie trafiają do scenariuszy, eksportu ani do renderera.
 */

export interface SecretInfo {
  name: string;
  updatedAt: string;
}

interface Row {
  name: string;
  value: string;
  codec: string;
  updated_at: string;
}

export class SecretStore {
  constructor(
    private readonly database: Database,
    private readonly codec: SecretCodec = plainCodec,
  ) {}

  list(): SecretInfo[] {
    const rows = this.database.db.prepare('SELECT name, updated_at FROM secrets ORDER BY name').all() as unknown as Pick<Row, 'name' | 'updated_at'>[];
    return rows.map((r) => ({ name: r.name, updatedAt: r.updated_at }));
  }

  has(name: string): boolean {
    return this.database.db.prepare('SELECT 1 FROM secrets WHERE name = ?').get(name) !== undefined;
  }

  get(name: string): string | undefined {
    const row = this.database.db.prepare('SELECT * FROM secrets WHERE name = ?').get(name) as unknown as Row | undefined;
    if (!row) return undefined;
    if (row.codec !== this.codec.kind) {
      throw new AppError('INTERNAL', `Sekret ${name} zaszyfrowano innym mechanizmem (np. na innym komputerze). Ustaw go ponownie.`);
    }
    return this.codec.decode(row.value);
  }

  /**
   * Wszystkie odszyfrowane wartości – wyłącznie do kontroli w procesie main
   * (blokada eksportu scenariuszy zawierających sekret jako tekst). Nigdy przez IPC.
   */
  entries(): Array<{ name: string; value: string }> {
    const result: Array<{ name: string; value: string }> = [];
    for (const { name } of this.list()) {
      try {
        const value = this.get(name);
        if (value !== undefined) result.push({ name, value });
      } catch {
        // sekret z innego komputera / uszkodzony – nie da się go porównać
      }
    }
    return result;
  }

  set(name: string, value: string, now: Date = new Date()): void {
    SecretNameSchema.parse(name);
    this.database.db
      .prepare(
        `INSERT INTO secrets (name, value, codec, updated_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(name) DO UPDATE SET value = excluded.value, codec = excluded.codec, updated_at = excluded.updated_at`,
      )
      .run(name, this.codec.encode(value), this.codec.kind, now.toISOString());
  }

  delete(name: string): void {
    this.database.db.prepare('DELETE FROM secrets WHERE name = ?').run(name);
  }

  /** Wszystkie sekrety wymagane przez kroki, których brakuje. */
  missing(names: Iterable<string>): string[] {
    const present = new Set(this.list().map((s) => s.name));
    return [...new Set(names)].filter((n) => !present.has(n)).sort();
  }
}
