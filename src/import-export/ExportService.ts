import { mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import {
  PACK_EXPORT_INFO,
  PACK_FORMAT,
  PACK_MANIFEST,
  PACK_VERSION,
  type ExportInfo,
  type PackManifest,
} from '../shared/pack';
import { AppError } from '../shared/errors';
import { SCENARIO_VERSION, ScenarioSchema, type Scenario } from '../shared/scenario.schema';
import { sha256, writeArchive } from './ArchiveService';

/**
 * Eksport scenariuszy do plików .trscenario i .trpack.
 *
 * Eksportowany jest WYŁĄCZNIE model scenariusza (DSL), walidowany schematem
 * – nieznane pola są odrzucane, więc nic „przypadkiem dołączonego” nie trafi
 * do pliku. Sekrety występują tylko jako nazwy ({ secret: "NAZWA" }).
 * Nie są eksportowane: środowiska, katalogi plików, sekrety, cookies,
 * localStorage, profil przeglądarki, historia wykonań, dane komputera.
 */

export interface ExportOptions {
  appVersion: string;
  now?: Date;
}

const SENSITIVE_PARAM = /^(token|access_token|id_token|auth|authorization|session|sessionid|sid|jsessionid|api[_-]?key|key|password|passwd|pwd|secret|code|signature|sig)$/i;
const TOKEN_LIKE = [/^eyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]*$/, /^(gh[pousr]_|xox[abpr]-|sk-)[\w-]{16,}/, /^[A-Fa-f0-9]{40,}$/];

function canonical(scenario: Scenario): Scenario {
  const parsed = ScenarioSchema.safeParse(scenario);
  if (!parsed.success) {
    throw new AppError('EXPORT_FAILED', `Scenariusz „${scenario.name}” zawiera błędy – popraw go w edytorze przed eksportem.`);
  }
  return parsed.data;
}

export function scenarioJson(scenario: Scenario): string {
  return `${JSON.stringify(canonical(scenario), null, 2)}\n`;
}

/**
 * Ostrzeżenia przed eksportem: dane, które mogą być wrażliwe albo
 * utrudniać uruchomienie na innym komputerze.
 */
export function exportWarnings(scenarios: Scenario[]): string[] {
  const warnings: string[] = [];
  for (const s of scenarios) {
    s.steps.forEach((step, i) => {
      const where = `„${s.name}”, krok ${i + 1}`;
      const urls = step.type === 'navigate' ? [step.url] : step.type === 'assertUrl' ? [step.expected] : [];
      for (const url of urls) {
        if (/^https?:\/\//i.test(url)) {
          warnings.push(`${where}: adres bezwzględny ${url.split('?')[0]} – na innym serwerze testowym może nie działać.`);
        }
        try {
          const params = new URL(url, 'http://x').searchParams;
          const sensitive = [...params.keys()].filter((k) => SENSITIVE_PARAM.test(k));
          if (sensitive.length) {
            warnings.push(`${where}: adres zawiera parametr ${sensitive.join(', ')} – sprawdź, czy nie jest to token lub hasło.`);
          }
        } catch {
          // niepoprawny adres – walidacja scenariusza zgłosi go osobno
        }
      }
      const literal = step.type === 'fill' && typeof step.value === 'string' ? step.value : step.type === 'assertValue' && typeof step.expected === 'string' ? step.expected : null;
      if (literal && TOKEN_LIKE.some((re) => re.test(literal.trim()))) {
        warnings.push(`${where}: wartość wygląda na token lub klucz – rozważ zastąpienie jej sekretem.`);
      }
      if (step.type === 'upload' && step.fileIds?.length) {
        warnings.push(`${where}: pliki z lokalnej biblioteki nie są eksportowane; po imporcie przypisz je ponownie na tym komputerze.`);
      }
    });
  }
  return warnings;
}

/** Plik .trscenario – pojedynczy scenariusz. */
export function exportScenarioFile(scenario: Scenario): Buffer {
  return Buffer.from(scenarioJson(scenario), 'utf8');
}

/** Paczka .trpack – wiele scenariuszy z manifestem i sumami kontrolnymi. */
export async function exportPack(scenarios: Scenario[], options: ExportOptions): Promise<Buffer> {
  if (scenarios.length === 0) throw new AppError('EXPORT_FAILED', 'Nie wybrano scenariuszy do eksportu.');
  const ids = new Set<string>();
  for (const s of scenarios) {
    if (ids.has(s.id)) throw new AppError('EXPORT_FAILED', `Scenariusz „${s.name}” wybrano dwukrotnie.`);
    ids.add(s.id);
  }
  const now = (options.now ?? new Date()).toISOString();
  const scenarioFiles = scenarios.map((s) => {
    const data = Buffer.from(scenarioJson(s), 'utf8');
    return { scenario: s, name: `scenarios/${s.id}.json`, data };
  });
  const info: ExportInfo = {
    exportedAt: now,
    appVersion: options.appVersion,
    scenarioCount: scenarios.length,
    formatVersion: SCENARIO_VERSION,
    packVersion: PACK_VERSION,
  };
  const infoData = Buffer.from(`${JSON.stringify(info, null, 2)}\n`, 'utf8');
  const manifest: PackManifest = {
    format: PACK_FORMAT,
    version: PACK_VERSION,
    createdAt: now,
    generator: { app: 'Test Recorder', version: options.appVersion },
    scenarios: scenarioFiles.map((f) => ({
      id: f.scenario.id,
      name: f.scenario.name,
      file: f.name,
      sha256: sha256(f.data),
      size: f.data.length,
      formatVersion: SCENARIO_VERSION,
    })),
    files: { [PACK_EXPORT_INFO]: sha256(infoData) },
  };
  return writeArchive(
    [
      { name: PACK_MANIFEST, data: Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, 'utf8') },
      ...scenarioFiles.map((f) => ({ name: f.name, data: f.data })),
      { name: PACK_EXPORT_INFO, data: infoData },
    ],
    options.now,
  );
}

/** Zapis atomowy – przerwany eksport nie zostawia uszkodzonego pliku docelowego. */
export function writeFileAtomic(path: string, data: Buffer): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  try {
    writeFileSync(tmp, data);
    renameSync(tmp, path);
  } catch (error) {
    rmSync(tmp, { force: true });
    throw new AppError('EXPORT_FAILED', `Nie udało się zapisać pliku: ${(error as Error).message}`, { cause: error });
  }
}
