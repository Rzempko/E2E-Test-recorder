import { AppError } from '../shared/errors';
import type { ImportCommitRequest, ImportPreview, ImportResult } from '../shared/pack';
import { ScenarioSchema, type Scenario } from '../shared/scenario.schema';
import { toValidationIssues } from '../shared/validation';
import { ImportService, type ImportTarget } from './ImportService';

/** Scenariusz otwartego projektu – do wykrywania konfliktów wystarczy id i nazwa. */
export interface ExistingScenario {
  id: string;
  name: string;
}

/**
 * Scenariusze projektu w pamięci: istniejące (tylko id i nazwa – szkic
 * w edytorze może być chwilowo niepoprawny) oraz dodane przez import.
 * Transakcja = migawka i przywrócenie przy błędzie.
 */
class ProjectScenarioStore implements ImportTarget {
  private items = new Map<string, Scenario | ExistingScenario>();

  constructor(existing: ExistingScenario[]) {
    for (const e of existing) this.items.set(e.id, { id: e.id, name: e.name });
  }

  exists(id: string): boolean {
    return this.items.has(id);
  }

  get(id: string): Scenario {
    const item = this.items.get(id);
    if (!item) throw new AppError('NOT_FOUND', `Nie znaleziono scenariusza „${id}”.`);
    return item as Scenario;
  }

  findByName(name: string): { id: string; name: string }[] {
    const key = name.trim().toLowerCase();
    return [...this.items.values()].filter((s) => s.name.toLowerCase() === key).map((s) => ({ id: s.id, name: s.name }));
  }

  save(input: unknown): Scenario {
    const parsed = ScenarioSchema.safeParse(input);
    if (!parsed.success) {
      const issues = toValidationIssues(parsed.error);
      throw new AppError('SCENARIO_INVALID', `Scenariusz zawiera błędy (${issues.length}).`, { issues });
    }
    this.items.set(parsed.data.id, parsed.data);
    return parsed.data;
  }

  insert(input: unknown): Scenario {
    const id = typeof input === 'object' && input !== null ? (input as { id?: unknown }).id : undefined;
    if (typeof id === 'string' && this.exists(id)) throw new AppError('CONFLICT', `Scenariusz o identyfikatorze „${id}” już istnieje.`);
    return this.save(input);
  }

  transaction<T>(fn: () => T): T {
    const snapshot = new Map(this.items);
    try {
      return fn();
    } catch (error) {
      this.items = snapshot;
      throw error;
    }
  }

  /** Pełne scenariusze (zaimportowane) – istniejące szkice nie mają kroków. */
  full(id: string): Scenario | null {
    const item = this.items.get(id);
    return item && 'steps' in item ? item : null;
  }
}

const noEnvironments = {
  get: () => {
    throw new AppError('VALIDATION', 'Środowisko przypisuje się do całego projektu (właściwości projektu).');
  },
  assign: () => undefined,
};

/**
 * Import plików .trscenario / .trpack do OTWARTEGO projektu. Podgląd i decyzje
 * działają jak dotąd (ImportService), ale wynik nie trafia do bazy – wraca do
 * edytora jako lista scenariuszy do dodania lub zastąpienia w projekcie
 * (zmiana do cofnięcia, zapisywana razem z projektem).
 */
export class ProjectImporter {
  private readonly sessions = new Map<string, { store: ProjectScenarioStore; importer: ImportService }>();

  private create(existing: ExistingScenario[]) {
    const store = new ProjectScenarioStore(existing);
    const importer = new ImportService({ db: store, scenarios: store, environments: noEnvironments });
    return { store, importer };
  }

  async previewFile(path: string, existing: ExistingScenario[]): Promise<ImportPreview> {
    const session = this.create(existing);
    const preview = await session.importer.previewFile(path);
    this.remember(preview.token, session);
    return preview;
  }

  async preview(fileName: string, data: Buffer, existing: ExistingScenario[]): Promise<ImportPreview> {
    const session = this.create(existing);
    const preview = await session.importer.preview(fileName, data);
    this.remember(preview.token, session);
    return preview;
  }

  private remember(token: string, session: { store: ProjectScenarioStore; importer: ImportService }): void {
    // ImportService sam pilnuje wygasania podglądu; tu tylko limit liczby sesji.
    while (this.sessions.size >= 5) {
      const oldest = this.sessions.keys().next().value;
      if (oldest === undefined) break;
      this.sessions.delete(oldest);
    }
    this.sessions.set(token, session);
  }

  private session(token: string) {
    const session = this.sessions.get(token);
    if (!session) throw new AppError('IMPORT_FAILED', 'Podgląd importu wygasł – wybierz plik ponownie.');
    return session;
  }

  replacements(request: ImportCommitRequest): string[] {
    return this.session(request.token).importer.replacements(request);
  }

  commit(request: ImportCommitRequest, options: { replaceConfirmed: boolean; now?: Date }): { result: ImportResult; scenarios: Scenario[] } {
    const { store, importer } = this.session(request.token);
    const result = importer.commit({ ...request, environmentId: null }, options);
    this.sessions.delete(request.token);
    const scenarios = result.imported.map((i) => store.full(i.id)).filter((s): s is Scenario => s !== null);
    return { result, scenarios };
  }

  cancel(token: string): void {
    this.sessions.get(token)?.importer.cancel(token);
    this.sessions.delete(token);
  }
}
