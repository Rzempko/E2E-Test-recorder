import { z } from 'zod';
import { ScenarioIdSchema } from './scenario.schema';
import { ValidationIssueSchema } from './validation';

/**
 * Formaty wymiany scenariuszy:
 *  - .trscenario – pojedynczy scenariusz (JSON w formacie „test-recorder-scenario”),
 *  - .trpack     – archiwum ZIP: manifest.json, scenarios/<id>.json, metadata/export-info.json.
 *
 * Paczka nie zawiera danych lokalnych: środowisk (adresów, katalogów plików),
 * sekretów, cookies, profilu przeglądarki ani historii wykonań.
 */

export const PACK_FORMAT = 'test-recorder-pack';
export const PACK_VERSION = 1;
export const SCENARIO_EXTENSION = 'trscenario';
export const PACK_EXTENSION = 'trpack';

export const PACK_SCENARIO_FILE = /^scenarios\/[A-Za-z0-9][A-Za-z0-9_-]{0,127}\.json$/;
export const PACK_MANIFEST = 'manifest.json';
export const PACK_EXPORT_INFO = 'metadata/export-info.json';

const Sha256Schema = z.string().regex(/^[a-f0-9]{64}$/, 'Niepoprawna suma kontrolna SHA-256');

export const PackManifestSchema = z.strictObject({
  format: z.literal(PACK_FORMAT),
  version: z.number().int().min(1),
  createdAt: z.iso.datetime({ offset: true }),
  generator: z.strictObject({ app: z.string().max(100), version: z.string().max(50) }),
  scenarios: z
    .array(
      z.strictObject({
        id: ScenarioIdSchema,
        name: z.string().max(200),
        file: z.string().regex(PACK_SCENARIO_FILE, 'Niepoprawna ścieżka pliku scenariusza'),
        sha256: Sha256Schema,
        size: z.number().int().nonnegative(),
        formatVersion: z.number().int().min(1),
      }),
    )
    .max(500),
  /** Sumy kontrolne pozostałych plików paczki (np. metadata/export-info.json). */
  files: z.record(z.string().max(200), Sha256Schema).optional(),
});

export const ExportInfoSchema = z.strictObject({
  exportedAt: z.iso.datetime({ offset: true }),
  appVersion: z.string().max(50),
  scenarioCount: z.number().int().nonnegative(),
  formatVersion: z.number().int().min(1),
  packVersion: z.number().int().min(1),
});

export type PackManifest = z.infer<typeof PackManifestSchema>;
export type ExportInfo = z.infer<typeof ExportInfoSchema>;

// ---------------------------------------------------------------- import (podgląd i decyzje)

export const ImportItemStatusSchema = z.enum(['ready', 'conflict', 'invalid']);
export const ImportActionSchema = z.enum(['import', 'skip', 'copy', 'replace']);

export const ImportItemSchema = z.object({
  key: z.string(),
  /** Plik w paczce (lub nazwa pliku .trscenario). */
  source: z.string(),
  id: z.string().nullable(),
  name: z.string(),
  description: z.string(),
  stepCount: z.number().int(),
  sourceVersion: z.number().int().nullable(),
  migrated: z.boolean(),
  status: ImportItemStatusSchema,
  /** Powód błędu lub opis konfliktu. */
  message: z.string().nullable(),
  issues: z.array(ValidationIssueSchema),
  /** Nazwa istniejącego scenariusza o tym samym ID (konflikt). */
  existingName: z.string().nullable(),
  /** Sekrety wymagane przez scenariusz (do ustawienia lokalnie). */
  secrets: z.array(z.string()),
  /** Scenariusz używa adresów względnych (wymaga środowiska). */
  usesRelativeUrls: z.boolean(),
  defaultAction: ImportActionSchema,
});

export const ImportPreviewSchema = z.object({
  token: z.string(),
  fileName: z.string(),
  kind: z.enum(['scenario', 'pack']),
  exportedAt: z.string().nullable(),
  appVersion: z.string().nullable(),
  items: z.array(ImportItemSchema),
  warnings: z.array(z.string()),
});

export const ImportDecisionSchema = z.strictObject({
  key: z.string().max(20),
  action: ImportActionSchema,
});

export const ImportCommitRequestSchema = z.strictObject({
  token: z.string().regex(/^imp-[a-z0-9]{1,40}$/),
  items: z.array(ImportDecisionSchema).max(500),
  environmentId: z.string().min(1).max(64).nullable(),
});

export const ImportResultSchema = z.object({
  imported: z.array(z.object({ id: z.string(), name: z.string(), action: ImportActionSchema })),
  skipped: z.number().int(),
});

export type ImportItemStatus = z.infer<typeof ImportItemStatusSchema>;
export type ImportAction = z.infer<typeof ImportActionSchema>;
export type ImportItem = z.infer<typeof ImportItemSchema>;
export type ImportPreview = z.infer<typeof ImportPreviewSchema>;
export type ImportDecision = z.infer<typeof ImportDecisionSchema>;
export type ImportCommitRequest = z.infer<typeof ImportCommitRequestSchema>;
export type ImportResult = z.infer<typeof ImportResultSchema>;
