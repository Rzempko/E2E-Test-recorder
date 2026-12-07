import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createLocalKeyCodec } from '../../src/main/LocalKeyCodec';
import { SecretStore } from '../../src/main/SecretStore';
import { Database } from '../../src/storage/Database';

let dir: string;
let db: Database;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'tr-secrets-'));
  db = new Database(join(dir, 'data.db'));
});

afterEach(() => {
  db.db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('SecretStore (SQLite + klucz lokalny)', () => {
  it('zapis, odczyt, lista, usunięcie; w bazie nie ma wartości jawnej', () => {
    const store = new SecretStore(db, createLocalKeyCodec(join(dir, 'secret.key')));
    store.set('LOGIN_PASSWORD', 'Tajne!123');
    expect(store.get('LOGIN_PASSWORD')).toBe('Tajne!123');
    expect(store.list().map((s) => s.name)).toEqual(['LOGIN_PASSWORD']);
    const raw = db.db.prepare('SELECT value, codec FROM secrets').get() as { value: string; codec: string };
    expect(raw.codec).toBe('aes-256-gcm-local');
    expect(raw.value).not.toContain('Tajne');
    db.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    expect(readFileSync(join(dir, 'data.db')).includes(Buffer.from('Tajne!123'))).toBe(false);
    store.delete('LOGIN_PASSWORD');
    expect(store.get('LOGIN_PASSWORD')).toBeUndefined();
  });

  it('klucz tworzony z uprawnieniami 0600 i używany po ponownym otwarciu', () => {
    const keyFile = join(dir, 'secret.key');
    new SecretStore(db, createLocalKeyCodec(keyFile)).set('A', 'wartość ąę');
    expect(existsSync(keyFile)).toBe(true);
    if (process.platform !== 'win32') expect(statSync(keyFile).mode & 0o777).toBe(0o600);
    expect(new SecretStore(db, createLocalKeyCodec(keyFile)).get('A')).toBe('wartość ąę');
  });

  it('ten sam tekst daje różne szyfrogramy (losowy IV)', () => {
    const codec = createLocalKeyCodec(join(dir, 'secret.key'));
    expect(codec.encode('x')).not.toBe(codec.encode('x'));
  });

  it('inny klucz → czytelny błąd zamiast śmieci', () => {
    new SecretStore(db, createLocalKeyCodec(join(dir, 'k1'))).set('A', '1');
    expect(() => new SecretStore(db, createLocalKeyCodec(join(dir, 'k2'))).get('A')).toThrow(/Nie można odszyfrować/);
  });

  it('brakujące sekrety', () => {
    const store = new SecretStore(db, createLocalKeyCodec(join(dir, 'secret.key')));
    store.set('A', '1');
    expect(store.missing(['A', 'B', 'B', 'C'])).toEqual(['B', 'C']);
  });

  it('odrzuca niepoprawną nazwę', () => {
    expect(() => new SecretStore(db).set('zła nazwa', 'x')).toThrow();
  });

  it('sekret zapisany innym mechanizmem → czytelny błąd', () => {
    new SecretStore(db).set('A', '1');
    expect(() => new SecretStore(db, createLocalKeyCodec(join(dir, 'secret.key'))).get('A')).toThrow(/innym mechanizmem/);
  });
});
