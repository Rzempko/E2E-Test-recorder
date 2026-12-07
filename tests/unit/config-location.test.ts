import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  CONFIG_DIR_ENV,
  configPaths,
  ensureWritableDir,
  resolveConfigDir,
  writePointer,
} from '../../src/main/ConfigLocation';
import { AppError } from '../../src/shared/errors';

let tmp: string;
let home: string;
let pointer: string;

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'tr-config-'));
  home = join(tmp, 'home');
  pointer = join(tmp, 'appdata', 'config-location.json');
});

afterEach(() => {
  rmSync(tmp, { recursive: true, force: true });
});

const base = () => ({ argv: [] as string[], env: {}, homeDir: home, cwd: '/work', pointerFile: pointer });

describe('resolveConfigDir', () => {
  it('domyślnie ~/.e2e_test_rec', () => {
    expect(resolveConfigDir(base())).toEqual({ dir: join(home, '.e2e_test_rec'), source: 'default', warnings: [] });
  });

  it('wybór użytkownika z pliku wskaźnika', () => {
    writePointer(pointer, join(tmp, 'custom'));
    expect(resolveConfigDir(base())).toMatchObject({ dir: join(tmp, 'custom'), source: 'user' });
  });

  it('zmienna środowiskowa ma pierwszeństwo przed wyborem użytkownika', () => {
    writePointer(pointer, join(tmp, 'custom'));
    const r = resolveConfigDir({ ...base(), env: { [CONFIG_DIR_ENV]: '~/envdir' } });
    expect(r).toMatchObject({ dir: join(home, 'envdir'), source: 'env' });
  });

  it('parametr --config-dir ma najwyższy priorytet (obie składnie)', () => {
    const env = { [CONFIG_DIR_ENV]: '/from/env' };
    expect(resolveConfigDir({ ...base(), env, argv: ['app', '--config-dir=/from/cli'] })).toMatchObject({
      dir: '/from/cli',
      source: 'cli',
    });
    expect(resolveConfigDir({ ...base(), env, argv: ['app', '--config-dir', 'rel/dir'] })).toMatchObject({
      dir: '/work/rel/dir',
      source: 'cli',
    });
  });

  it('pusta wartość zmiennej jest ignorowana', () => {
    expect(resolveConfigDir({ ...base(), env: { [CONFIG_DIR_ENV]: '  ' } }).source).toBe('default');
  });

  it('uszkodzony plik wskaźnika → domyślny katalog i ostrzeżenie', () => {
    writePointer(pointer, join(tmp, 'x'));
    writeFileSync(pointer, '{ to nie json');
    const r = resolveConfigDir(base());
    expect(r.source).toBe('default');
    expect(r.warnings).toHaveLength(1);
  });

  it('względna ścieżka we wskaźniku jest odrzucana', () => {
    writePointer(pointer, join(tmp, 'x'));
    writeFileSync(pointer, JSON.stringify({ configDir: 'relative/dir' }));
    const r = resolveConfigDir(base());
    expect(r.source).toBe('default');
    expect(r.warnings[0]).toMatch(/bezwzględna/);
  });
});

describe('writePointer', () => {
  it('zapisuje i usuwa wskaźnik', () => {
    writePointer(pointer, join(tmp, 'a'));
    expect(JSON.parse(readFileSync(pointer, 'utf8'))).toEqual({ configDir: join(tmp, 'a') });
    writePointer(pointer, null);
    expect(existsSync(pointer)).toBe(false);
  });

  it('odrzuca ścieżkę względną', () => {
    expect(() => writePointer(pointer, 'relative')).toThrow(AppError);
  });
});

describe('ensureWritableDir', () => {
  it('tworzy brakujący katalog', () => {
    const dir = join(tmp, 'new', 'nested');
    ensureWritableDir(dir);
    expect(existsSync(dir)).toBe(true);
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('zgłasza katalog tylko do odczytu', () => {
    const dir = join(tmp, 'ro');
    ensureWritableDir(dir);
    chmodSync(dir, 0o500);
    try {
      expect(() => ensureWritableDir(dir)).toThrow(/niedostępny do zapisu/);
    } finally {
      chmodSync(dir, 0o700);
    }
  });
});

describe('configPaths', () => {
  it('wszystkie dane w katalogu konfiguracji', () => {
    const p = configPaths('/cfg');
    for (const value of Object.values(p)) expect(value.startsWith('/cfg')).toBe(true);
    expect(p.browserProfile).toBe(join('/cfg', 'browser-profile'));
  });
});
