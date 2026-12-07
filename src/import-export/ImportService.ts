import { readFileSync, statSync } from 'node:fs';
import { basename, extname } from 'node:path';
import { copyScenario, secretsUsed } from '../engine/ScenarioEngine';
import { remapScenarioCalls } from '../shared/scenarioRefs';
import { AppError } from '../shared/errors';
import { randomSuffix } from '../shared/ids';
import {
  ExportInfoSchema,
  PACK_EXPORT_INFO,
  PACK_EXTENSION,
  PACK_FORMAT,
  PACK_MANIFEST,
  PACK_SCENARIO_FILE,
  PACK_VERSION,
  PackManifestSchema,
  SCENARIO_EXTENSION,
  type ImportAction,
  type ImportCommitRequest,
  type ImportItem,
  type ImportPreview,
  type ImportResult,
} from '../shared/pack';
import type { Scenario } from '../shared/scenario.schema';
import { toValidationIssues } from '../shared/validation';
import type { Database } from '../storage/Database';
import type { EnvironmentRepository } from '../storage/EnvironmentRepository';
import type { ScenarioRepository } from '../storage/ScenarioRepository';
import { DEFAULT_LIMITS, readArchive, sha256, type ArchiveLimits } from './ArchiveService';
import { MigrationService } from './MigrationService';

/**
 * Import scenariuszy – dwufazowy:
 *  1. preview: odczyt i pełna walidacja pliku (bez zmian w bazie) → lista
 *     scenariuszy ze statusem (gotowy / konflikt / błędny) i domyślną decyzją;
 *  2. commit: decyzje użytkownika (importuj / pomiń / kopia z nowym ID /
 *     zastąp) wykonywane w JEDNEJ transakcji SQLite – błąd = brak zmian.
 *
 * Plik jest niezaufany: Zod, migracje, limity rozmiaru, sumy kontrolne.
 * Treść scenariuszy pozostaje w procesie main (token) – renderer przesyła
 * tylko decyzje, nie dane do zapisu.
 */

export const MAX_SCENARIO_FILE_BYTES = 5 * 1024 * 1024;
const PREVIEW_TTL_MS = 30 * 60 * 1000;
const MAX_PENDING = 5;

interface PendingItem {
  item: ImportItem;
  scenario: Scenario | null;
}

interface Pending {
  createdAt: number;
  items: Map<string, PendingItem>;
}

/** Magazyn scenariuszy, do którego importujemy (baza albo otwarty projekt). */
export type ImportTarget = Pick<ScenarioRepository, 'exists' | 'get' | 'insert' | 'save' | 'findByName'>;

export interface ImportServiceDeps {
  db: Pick<Database, 'transaction'>;
  scenarios: ImportTarget;
  environments: Pick<EnvironmentRepository, 'get' | 'assign'>;
  migrations?: MigrationService<Scenario>;
  limits?: ArchiveLimits;
}

const fail = (message: string) => new AppError('IMPORT_FAILED', message);

function usesRelativeUrls(s: Scenario): boolean {
  return s.steps.some(
    (step) =>
      (step.type === 'navigate' && !/^https?:\/\//i.test(step.url)) ||
      (step.type === 'assertUrl' && step.match === 'exact' && !/^https?:\/\//i.test(step.expected)),
  );
}

function decodeUtf8(data: Buffer, source: string): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(data).replace(/^﻿/, '');
  } catch {
    throw fail(`Plik „${source}” nie jest poprawnym tekstem UTF-8.`);
  }
}

function parseJsonStrict(data: Buffer, source: string): unknown {
  try {
    return JSON.parse(decodeUtf8(data, source));
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw fail(`Plik „${source}” nie zawiera poprawnego JSON.`);
  }
}

export class ImportService {
  private readonly pending = new Map<string, Pending>();
  private readonly migrations: MigrationService<Scenario>;
  private readonly limits: ArchiveLimits;

  constructor(private readonly deps: ImportServiceDeps) {
    this.migrations = deps.migrations ?? new MigrationService();
    this.limits = deps.limits ?? DEFAULT_LIMITS;
  }

  // ------------------------------------------------------------------ podgląd

  async previewFile(path: string): Promise<ImportPreview> {
    const ext = extname(path).toLowerCase().slice(1);
    let size: number;
    try {
      const st = statSync(path);
      if (!st.isFile()) throw fail('Wskazana ścieżka nie jest plikiem.');
      size = st.size;
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw fail(`Nie można odczytać pliku: ${(error as Error).message}`);
    }
    const max = ext === SCENARIO_EXTENSION || ext === 'json' ? MAX_SCENARIO_FILE_BYTES : this.limits.maxArchiveBytes;
    if (size > max) throw fail(`Plik jest zbyt duży (${Math.round(size / 1024 / 1024)} MB, limit ${Math.round(max / 1024 / 1024)} MB).`);
    return this.preview(basename(path), readFileSync(path));
  }

  /** Rozpoznanie typu po zawartości (nie tylko po rozszerzeniu). */
  async preview(fileName: string, data: Buffer): Promise<ImportPreview> {
    const isZip = data.length >= 4 && data.readUInt32LE(0) === 0x04034b50;
    const ext = extname(fileName).toLowerCase().slice(1);
    if (isZip) {
      if (ext && ext !== PACK_EXTENSION && ext !== 'zip') throw fail(`Plik „${fileName}” jest archiwum ZIP, a nie scenariuszem.`);
      return this.previewPack(fileName, data);
    }
    if (ext === PACK_EXTENSION) throw fail('Plik paczki jest uszkodzony (to nie jest archiwum ZIP).');
    if (data.length > MAX_SCENARIO_FILE_BYTES) throw fail('Plik scenariusza jest zbyt duży.');
    return this.previewScenarioFile(fileName, data);
  }

  private previewScenarioFile(fileName: string, data: Buffer): ImportPreview {
    const raw = parseJsonStrict(data, fileName);
    const items = [this.analyze('0', fileName, raw)];
    this.markDuplicates(items);
    return this.store({ fileName, kind: 'scenario', exportedAt: null, appVersion: null, warnings: [] }, items);
  }

  private async previewPack(fileName: string, data: Buffer): Promise<ImportPreview> {
    const files = await readArchive(
      data,
      (name) => name === PACK_MANIFEST || name === PACK_EXPORT_INFO || PACK_SCENARIO_FILE.test(name),
      this.limits,
    );
    const manifestData = files.get(PACK_MANIFEST);
    if (!manifestData) throw fail('Paczka nie zawiera pliku manifest.json.');
    const manifestRaw = parseJsonStrict(manifestData, PACK_MANIFEST);
    if (typeof manifestRaw === 'object' && manifestRaw !== null) {
      const m = manifestRaw as Record<string, unknown>;
      if (m['format'] !== PACK_FORMAT) throw fail('To nie jest paczka scenariuszy Test Recorder (niepoprawny manifest).');
      if (typeof m['version'] === 'number' && m['version'] > PACK_VERSION) {
        throw fail(`Paczkę utworzono w nowszej wersji aplikacji (format paczki ${m['version']}, obsługiwany ${PACK_VERSION}). Zaktualizuj aplikację.`);
      }
    }
    const manifestParsed = PackManifestSchema.safeParse(manifestRaw);
    if (!manifestParsed.success) {
      throw fail(`Niepoprawny manifest paczki: ${toValidationIssues(manifestParsed.error).map((i) => i.message).slice(0, 3).join('; ')}`);
    }
    const manifest = manifestParsed.data;

    // Każdy plik scenariusza ↔ dokładnie jeden wpis manifestu.
    const listed = new Set<string>();
    for (const entry of manifest.scenarios) {
      if (listed.has(entry.file.toLowerCase())) throw fail(`Manifest wymienia plik „${entry.file}” więcej niż raz.`);
      listed.add(entry.file.toLowerCase());
      if (!files.has(entry.file)) throw fail(`Brak pliku „${entry.file}” wymienionego w manifeście.`);
    }
    for (const name of files.keys()) {
      if (PACK_SCENARIO_FILE.test(name) && !listed.has(name.toLowerCase())) {
        throw fail(`Plik „${name}” nie jest wymieniony w manifeście.`);
      }
    }

    const warnings: string[] = [];
    let exportedAt: string | null = null;
    let appVersion: string | null = null;
    const infoData = files.get(PACK_EXPORT_INFO);
    if (infoData) {
      const expected = manifest.files?.[PACK_EXPORT_INFO];
      if (expected && expected !== sha256(infoData)) throw fail('Suma kontrolna metadanych paczki się nie zgadza – plik jest uszkodzony lub zmodyfikowany.');
      const info = ExportInfoSchema.safeParse(parseJsonStrict(infoData, PACK_EXPORT_INFO));
      if (info.success) {
        exportedAt = info.data.exportedAt;
        appVersion = info.data.appVersion;
      } else {
        warnings.push('Metadane eksportu są niepoprawne – pominięto je.');
      }
    }

    const items = manifest.scenarios.map((entry, index) => {
      const content = files.get(entry.file)!;
      const key = String(index);
      if (sha256(content) !== entry.sha256 || content.length !== entry.size) {
        return this.invalidItem(key, entry.file, entry.name, 'Suma kontrolna się nie zgadza – plik został uszkodzony lub zmodyfikowany.');
      }
      let raw: unknown;
      try {
        raw = parseJsonStrict(content, entry.file);
      } catch (error) {
        return this.invalidItem(key, entry.file, entry.name, (error as Error).message);
      }
      const item = this.analyze(key, entry.file, raw);
      if (item.item.status !== 'invalid' && item.scenario && item.scenario.id !== entry.id) {
        return this.invalidItem(key, entry.file, entry.name, 'Identyfikator scenariusza nie zgadza się z manifestem.');
      }
      return item;
    });
    this.markDuplicates(items);
    return this.store({ fileName, kind: 'pack', exportedAt, appVersion, warnings }, items);
  }

  private invalidItem(key: string, source: string, name: string, message: string): PendingItem {
    return {
      scenario: null,
      item: {
        key,
        source,
        id: null,
        name: name || source,
        description: '',
        stepCount: 0,
        sourceVersion: null,
        migrated: false,
        status: 'invalid',
        message,
        issues: [],
        existingName: null,
        secrets: [],
        usesRelativeUrls: false,
        defaultAction: 'skip',
      },
    };
  }

  private analyze(key: string, source: string, raw: unknown): PendingItem {
    const parsed = this.migrations.parse(raw);
    if (!parsed.ok) {
      const name = typeof raw === 'object' && raw !== null && typeof (raw as Record<string, unknown>)['name'] === 'string' ? String((raw as Record<string, unknown>)['name']).slice(0, 200) : source;
      const invalid = this.invalidItem(key, source, name, parsed.message);
      invalid.item.issues = parsed.issues.slice(0, 20);
      invalid.item.sourceVersion = parsed.sourceVersion;
      return invalid;
    }
    const scenario = parsed.value;
    const existing = this.existingSummary(scenario.id);
    return {
      scenario,
      item: {
        key,
        source,
        id: scenario.id,
        name: scenario.name,
        description: scenario.description ?? '',
        stepCount: scenario.steps.length,
        sourceVersion: parsed.sourceVersion,
        migrated: parsed.migrated,
        status: existing ? 'conflict' : 'ready',
        message: existing
          ? `Scenariusz o tym samym identyfikatorze już istnieje („${existing.name}”).`
          : parsed.migrated
            ? `Scenariusz zostanie zaktualizowany z wersji formatu ${parsed.sourceVersion} do ${this.migrations.currentVersion}.`
            : null,
        issues: [],
        existingName: existing?.name ?? null,
        secrets: secretsUsed(scenario),
        usesRelativeUrls: usesRelativeUrls(scenario),
        defaultAction: existing ? 'skip' : 'import',
      },
    };
  }

  private existingSummary(id: string): { name: string } | null {
    if (!this.deps.scenarios.exists(id)) return null;
    try {
      return { name: this.deps.scenarios.get(id).name };
    } catch {
      return { name: id }; // istniejący wiersz uszkodzony – nadal konflikt identyfikatora
    }
  }

  /** Ten sam identyfikator dwukrotnie w jednym pliku – drugi wpis jest błędny. */
  private markDuplicates(items: PendingItem[]): void {
    const seen = new Set<string>();
    for (const p of items) {
      const id = p.scenario?.id;
      if (!id) continue;
      if (seen.has(id)) {
        p.scenario = null;
        Object.assign(p.item, { status: 'invalid', message: `Identyfikator „${id}” występuje w pliku więcej niż raz.`, defaultAction: 'skip' });
      }
      seen.add(id);
    }
  }

  private store(meta: Omit<ImportPreview, 'token' | 'items'>, items: PendingItem[]): ImportPreview {
    this.expire();
    while (this.pending.size >= MAX_PENDING) {
      const oldest = [...this.pending.entries()].sort((a, b) => a[1].createdAt - b[1].createdAt)[0];
      if (oldest) this.pending.delete(oldest[0]);
    }
    const token = `imp-${randomSuffix(16).toLowerCase()}`;
    this.pending.set(token, { createdAt: Date.now(), items: new Map(items.map((p) => [p.item.key, p])) });
    return { ...meta, token, items: items.map((p) => p.item) };
  }

  private expire(): void {
    const now = Date.now();
    for (const [token, p] of this.pending) if (now - p.createdAt > PREVIEW_TTL_MS) this.pending.delete(token);
  }

  cancel(token: string): void {
    this.pending.delete(token);
  }

  private take(token: string): Pending {
    this.expire();
    const pending = this.pending.get(token);
    if (!pending) throw fail('Podgląd importu wygasł – wybierz plik ponownie.');
    return pending;
  }

  // ------------------------------------------------------------------ zatwierdzenie

  /** Decyzje zweryfikowane względem podglądu (bez zmian w bazie). */
  private plan(pending: Pending, request: ImportCommitRequest): Array<{ entry: PendingItem; action: ImportAction }> {
    const decisions = new Map<string, ImportAction>();
    for (const d of request.items) {
      if (decisions.has(d.key)) throw fail('Zduplikowana decyzja importu.');
      if (!pending.items.has(d.key)) throw fail('Decyzja dotyczy nieznanego scenariusza.');
      decisions.set(d.key, d.action);
    }
    return [...pending.items.values()].map((entry) => {
      const action = decisions.get(entry.item.key) ?? entry.item.defaultAction;
      const { status, name } = entry.item;
      if (status === 'invalid' && action !== 'skip') throw fail(`Scenariusza „${name}” nie można zaimportować – jest niepoprawny.`);
      if (status === 'conflict' && action === 'import') {
        throw fail(`Scenariusz „${name}” już istnieje – wybierz: pomiń, kopia z nowym ID albo zastąp.`);
      }
      if (status === 'ready' && action === 'replace') throw fail(`Scenariusz „${name}” nie istnieje – nie ma czego zastąpić.`);
      return { entry, action };
    });
  }

  /** Nazwy scenariuszy, które zostaną nadpisane – do potwierdzenia przez użytkownika. */
  replacements(request: ImportCommitRequest): string[] {
    const pending = this.take(request.token);
    return this.plan(pending, request)
      .filter((p) => p.action === 'replace')
      .map((p) => p.entry.item.existingName ?? p.entry.item.name);
  }

  /**
   * Wykonuje import w jednej transakcji. Zastąpienie istniejących scenariuszy
   * wymaga jawnego potwierdzenia (`replaceConfirmed`).
   */
  commit(request: ImportCommitRequest, options: { replaceConfirmed: boolean; now?: Date }): ImportResult {
    const pending = this.take(request.token);
    const plan = this.plan(pending, request);
    if (plan.some((p) => p.action === 'replace') && !options.replaceConfirmed) {
      throw new AppError('CONFLICT', 'Zastąpienie istniejących scenariuszy wymaga potwierdzenia.');
    }
    if (request.environmentId) this.deps.environments.get(request.environmentId);
    const now = options.now ?? new Date();

    // Scenariusze importowane jako kopie dostają nowe id – odwołania „Wykonaj
    // scenariusz” w importowanych scenariuszach przepinamy na kopie.
    const copies = new Map<string, Scenario>();
    for (const { entry, action } of plan) {
      if (action === 'copy' && entry.scenario) copies.set(entry.scenario.id, copyScenario(entry.scenario, this.uniqueName(entry.scenario.name), now));
    }
    const idMap = new Map([...copies].map(([from, copy]) => [from, copy.id]));

    const result = this.deps.db.transaction(() => {
      const imported: ImportResult['imported'] = [];
      let skipped = 0;
      for (const { entry, action } of plan) {
        const scenario = entry.scenario ? remapScenarioCalls(entry.scenario, idMap) : entry.scenario;
        if (action === 'skip' || !scenario) {
          skipped++;
          continue;
        }
        let saved: Scenario;
        if (action === 'import') {
          // ponowne sprawdzenie w transakcji – stan bazy mógł się zmienić od podglądu
          if (this.deps.scenarios.exists(scenario.id)) throw fail(`Scenariusz „${scenario.name}” został w międzyczasie utworzony – wybierz plik ponownie.`);
          saved = this.deps.scenarios.insert(scenario);
        } else if (action === 'replace') {
          saved = this.deps.scenarios.save(scenario);
        } else {
          saved = this.deps.scenarios.insert(remapScenarioCalls(copies.get(entry.scenario!.id)!, idMap));
        }
        if (request.environmentId) this.deps.environments.assign(saved.id, request.environmentId);
        imported.push({ id: saved.id, name: saved.name, action });
      }
      return { imported, skipped };
    });
    this.pending.delete(request.token);
    return result;
  }

  private uniqueName(name: string): string {
    if (this.deps.scenarios.findByName(name).length === 0) return name;
    for (let i = 1; i < 1000; i++) {
      const candidate = `${name} (import${i > 1 ? ` ${i}` : ''})`.slice(0, 200);
      if (this.deps.scenarios.findByName(candidate).length === 0) return candidate;
    }
    return `${name.slice(0, 180)} (${randomSuffix(6)})`;
  }
}
