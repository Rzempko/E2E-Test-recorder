import { mkdirSync, readFileSync, rmSync, writeFileSync, renameSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { z } from 'zod';
import { AppError, errorMessage } from '../shared/errors';
import type { ConfigSource } from '../shared/types';

/**
 * Ustalanie katalogu konfiguracji (danych) aplikacji.
 *
 * Kolejność (pierwsze trafienie wygrywa):
 *  1. parametr wiersza poleceń  --config-dir=<ścieżka>  lub  --config-dir <ścieżka>
 *  2. zmienna środowiskowa      E2E_TEST_REC_CONFIG_DIR
 *  3. wybór użytkownika z Ustawień (plik wskaźnika w katalogu systemowym aplikacji)
 *  4. domyślnie                 <HOME>/.e2e_test_rec
 *
 * Moduł nie zależy od Electrona – testowany w czystym Node.
 */

export const DEFAULT_CONFIG_DIRNAME = '.e2e_test_rec';
export const CONFIG_DIR_ENV = 'E2E_TEST_REC_CONFIG_DIR';
export const CONFIG_DIR_ARG = '--config-dir';

export interface ConfigDirResolution {
  dir: string;
  source: ConfigSource;
  /** Ostrzeżenia, np. uszkodzony plik wskaźnika – do logu. */
  warnings: string[];
}

export interface ResolveConfigDirInput {
  argv: readonly string[];
  env: Readonly<Record<string, string | undefined>>;
  homeDir: string;
  cwd: string;
  pointerFile: string;
}

const PointerSchema = z.strictObject({ configDir: z.string().min(1) });

export function defaultConfigDir(homeDir: string): string {
  return join(homeDir, DEFAULT_CONFIG_DIRNAME);
}

function expandHome(p: string, homeDir: string): string {
  if (p === '~') return homeDir;
  if (p.startsWith('~/') || p.startsWith('~\\')) return join(homeDir, p.slice(2));
  return p;
}

function cliValue(argv: readonly string[]): string | undefined {
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg.startsWith(`${CONFIG_DIR_ARG}=`)) return arg.slice(CONFIG_DIR_ARG.length + 1);
    if (arg === CONFIG_DIR_ARG) return argv[i + 1];
  }
  return undefined;
}

export function readPointer(pointerFile: string): { dir: string | null; warning?: string } {
  let raw: string;
  try {
    raw = readFileSync(pointerFile, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { dir: null };
    return { dir: null, warning: `Nie można odczytać ${pointerFile}: ${errorMessage(error)}` };
  }
  try {
    const parsed = PointerSchema.parse(JSON.parse(raw));
    if (!isAbsolute(parsed.configDir)) {
      return { dir: null, warning: `Ścieżka w ${pointerFile} nie jest bezwzględna – pominięto.` };
    }
    return { dir: parsed.configDir };
  } catch {
    return { dir: null, warning: `Uszkodzony plik ${pointerFile} – użyto katalogu domyślnego.` };
  }
}

/** Zapisuje wybór użytkownika. `null` przywraca katalog domyślny. */
export function writePointer(pointerFile: string, dir: string | null): void {
  if (dir === null) {
    rmSync(pointerFile, { force: true });
    return;
  }
  if (!isAbsolute(dir)) {
    throw new AppError('CONFIG_DIR_INVALID', 'Katalog konfiguracji musi być ścieżką bezwzględną.');
  }
  mkdirSync(dirname(pointerFile), { recursive: true });
  const tmp = `${pointerFile}.tmp`;
  writeFileSync(tmp, JSON.stringify({ configDir: dir }, null, 2), 'utf8');
  renameSync(tmp, pointerFile);
}

export function resolveConfigDir(input: ResolveConfigDirInput): ConfigDirResolution {
  const warnings: string[] = [];
  const fromCli = cliValue(input.argv);
  if (fromCli !== undefined && fromCli.trim() !== '') {
    return { dir: resolve(input.cwd, expandHome(fromCli.trim(), input.homeDir)), source: 'cli', warnings };
  }
  const fromEnv = input.env[CONFIG_DIR_ENV];
  if (fromEnv !== undefined && fromEnv.trim() !== '') {
    return { dir: resolve(input.cwd, expandHome(fromEnv.trim(), input.homeDir)), source: 'env', warnings };
  }
  const pointer = readPointer(input.pointerFile);
  if (pointer.warning) warnings.push(pointer.warning);
  if (pointer.dir) return { dir: pointer.dir, source: 'user', warnings };
  return { dir: defaultConfigDir(input.homeDir), source: 'default', warnings };
}

/** Tworzy katalog (jeśli trzeba) i sprawdza, czy da się w nim zapisywać. */
export function ensureWritableDir(dir: string): void {
  try {
    mkdirSync(dir, { recursive: true });
    const probe = join(dir, `.write-test-${process.pid}-${Date.now()}`);
    writeFileSync(probe, 'ok');
    rmSync(probe, { force: true });
  } catch (error) {
    throw new AppError(
      'CONFIG_DIR_INVALID',
      `Katalog konfiguracji „${dir}” jest niedostępny do zapisu: ${errorMessage(error)}`,
      { cause: error },
    );
  }
}

export interface ConfigPaths {
  root: string;
  browserProfile: string;
  sessionCookies: string;
  database: string;
  reports: string;
  /** Klucz szyfrowania sekretów i migawki sesji (AES-256-GCM). */
  secretKey: string;
  /** Dawny plik sekretów (safeStorage) – tylko do wykrycia po aktualizacji. */
  legacySecrets: string;
  electronData: string;
  logs: string;
}

export function configPaths(root: string): ConfigPaths {
  return {
    root,
    browserProfile: join(root, 'browser-profile'),
    sessionCookies: join(root, 'session-cookies.json'),
    database: join(root, 'data.db'),
    reports: join(root, 'reports'),
    secretKey: join(root, 'secret.key'),
    legacySecrets: join(root, 'secrets.json'),
    electronData: join(root, 'electron'),
    logs: join(root, 'logs'),
  };
}
