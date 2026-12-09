import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { findSecretLeaks } from '../../src/import-export/secretLeaks';
import { createLocalKeyCodec } from '../../src/main/LocalKeyCodec';
import { SecretStore } from '../../src/main/SecretStore';
import { ScenarioSchema, type Scenario } from '../../src/shared/scenario.schema';
import { Database } from '../../src/storage/Database';

const base = (): Scenario =>
  ScenarioSchema.parse(JSON.parse(readFileSync(join(__dirname, '../fixtures/scenarios/customer-create.v1.json'), 'utf8')));

const withSteps = (steps: unknown[]): Scenario => ScenarioSchema.parse({ ...base(), steps });

const target = { strategy: 'testId', value: 'pole' };

describe('findSecretLeaks – wartości sekretów w scenariuszu', () => {
  const secrets = [{ name: 'LOGIN_PASSWORD', value: 'Tajne!123' }];

  it('wykrywa hasło wpisane jako tekst w kroku „Wpisz”', () => {
    const s = withSteps([{ id: 's1', type: 'fill', target, value: 'Tajne!123' }]);
    expect(findSecretLeaks([s], secrets)).toEqual([{ scenario: s.name, step: 1, secret: 'LOGIN_PASSWORD' }]);
  });

  it('wykrywa sekret będący fragmentem adresu lub asercji', () => {
    const s = withSteps([
      { id: 's1', type: 'navigate', url: 'https://app.test/login?token=Tajne!123' },
      { id: 's2', type: 'assertText', target, expected: 'hasło: Tajne!123', match: 'contains' },
    ]);
    expect(findSecretLeaks([s], secrets).map((l) => l.step)).toEqual([1, 2]);
  });

  it('odwołanie { secret } i nazwa sekretu nie są wyciekiem', () => {
    const s = withSteps([{ id: 's1', type: 'fill', target, value: { secret: 'LOGIN_PASSWORD' } }]);
    expect(findSecretLeaks([s], [{ name: 'LOGIN_PASSWORD', value: 'LOGIN_PASSWORD' }])).toEqual([]);
    expect(findSecretLeaks([s], secrets)).toEqual([]);
  });

  it('krótkie wartości porównywane tylko w całości', () => {
    const s = withSteps([{ id: 's1', type: 'fill', target, value: 'Klient 1234 sp. z o.o.' }]);
    expect(findSecretLeaks([s], [{ name: 'PIN', value: '1234' }])).toEqual([]);
    const exact = withSteps([{ id: 's1', type: 'fill', target, value: '1234' }]);
    expect(findSecretLeaks([exact], [{ name: 'PIN', value: '1234' }])).toHaveLength(1);
  });
});

describe('SecretStore.entries', () => {
  it('zwraca odszyfrowane wartości i pomija sekrety z innym kluczem', () => {
    const dir = mkdtempSync(join(tmpdir(), 'tr-leaks-'));
    const db = new Database(join(dir, 'data.db'));
    try {
      new SecretStore(db, createLocalKeyCodec(join(dir, 'other.key'))).set('OBCY', 'x');
      const store = new SecretStore(db, createLocalKeyCodec(join(dir, 'secret.key')));
      store.set('LOGIN_PASSWORD', 'Tajne!123');
      expect(store.entries()).toEqual([{ name: 'LOGIN_PASSWORD', value: 'Tajne!123' }]);
    } finally {
      db.db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
