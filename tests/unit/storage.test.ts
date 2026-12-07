import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createScenario } from '../../src/engine/ScenarioEngine';
import { Database } from '../../src/storage/Database';
import { EnvironmentRepository } from '../../src/storage/EnvironmentRepository';
import { ScenarioRepository } from '../../src/storage/ScenarioRepository';
import { AppError } from '../../src/shared/errors';

let db: Database;
let scenarios: ScenarioRepository;
let environments: EnvironmentRepository;

beforeEach(() => {
  db = new Database(':memory:');
  scenarios = new ScenarioRepository(db);
  environments = new EnvironmentRepository(db);
});

afterEach(() => db.close());

const sample = (name = 'Utworzenie klienta') =>
  createScenario({ name, steps: [{ id: 'step-1', type: 'navigate', url: '/customers' }] });

describe('Database', () => {
  it('schemat w wersji 1', () => {
    expect(db.schemaVersion).toBe(3);
  });

  it('transakcja: wyjątek wycofuje wszystkie zmiany (także zagnieżdżone)', () => {
    expect(() =>
      db.transaction(() => {
        scenarios.save(sample('A'));
        db.transaction(() => scenarios.save(sample('B')));
        throw new Error('przerwij');
      }),
    ).toThrow('przerwij');
    expect(scenarios.list()).toHaveLength(0);
  });

  it('dane przetrwają ponowne otwarcie pliku bazy', () => {
    const dir = mkdtempSync(join(tmpdir(), 'tr-db-'));
    try {
      const file = join(dir, 'data.db');
      const first = new Database(file);
      new ScenarioRepository(first).save(sample());
      first.close();
      const second = new Database(file);
      expect(new ScenarioRepository(second).list()).toHaveLength(1);
      second.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('odmawia otwarcia bazy z nowszej wersji aplikacji', () => {
    const dir = mkdtempSync(join(tmpdir(), 'tr-db-'));
    try {
      const file = join(dir, 'data.db');
      const first = new Database(file);
      first.db.exec('PRAGMA user_version = 99');
      first.close();
      expect(() => new Database(file)).toThrow(/nowszej wersji aplikacji/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('ScenarioRepository', () => {
  it('zapis, odczyt, lista, usunięcie', () => {
    const s = sample();
    scenarios.save(s);
    expect(scenarios.get(s.id)).toEqual(s);
    expect(scenarios.list()).toEqual([expect.objectContaining({ id: s.id, name: s.name, stepCount: 1, environmentId: null })]);
    scenarios.delete(s.id);
    expect(() => scenarios.get(s.id)).toThrow(AppError);
  });

  it('odrzuca niepoprawny scenariusz z listą błędów', () => {
    const bad = { ...sample(), steps: [{ id: 'x', type: 'click' }] };
    try {
      scenarios.save(bad);
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(AppError);
      expect((e as AppError).code).toBe('SCENARIO_INVALID');
      expect((e as AppError).issues?.[0]?.stepIndex).toBe(0);
    }
  });

  it('insert nie nadpisuje istniejącego', () => {
    const s = sample();
    scenarios.insert(s);
    expect(() => scenarios.insert({ ...s, name: 'Inna' })).toThrow(/już istnieje/);
    expect(scenarios.get(s.id).name).toBe(s.name);
  });

  it('wyszukiwanie po nazwie bez względu na wielkość liter', () => {
    const s = sample('Faktura VAT');
    scenarios.save(s);
    expect(scenarios.findByName('  faktura vat ')).toEqual([{ id: s.id, name: 'Faktura VAT' }]);
  });

  it('uszkodzony JSON w bazie → czytelny błąd', () => {
    const s = sample();
    scenarios.save(s);
    db.db.prepare('UPDATE scenarios SET json = ? WHERE id = ?').run('{"format":"test-recorder-scenario","version":1}', s.id);
    expect(() => scenarios.get(s.id)).toThrow(/uszkodzony/);
  });
});

describe('EnvironmentRepository', () => {
  it('tworzy, normalizuje adres, edytuje i usuwa środowisko', () => {
    const env = environments.save({ name: 'Test 01', baseUrl: 'https://test-01.example.com/crm/' });
    expect(env).toMatchObject({ name: 'Test 01', baseUrl: 'https://test-01.example.com/crm', filesDir: null });
    const updated = environments.save({ id: env.id, name: 'Test 01', baseUrl: 'http://localhost:8080', filesDir: '/data/files' });
    expect(updated).toMatchObject({ baseUrl: 'http://localhost:8080', filesDir: '/data/files' });
    environments.delete(env.id);
    expect(environments.list()).toEqual([]);
  });

  it.each(['ftp://x', 'nie-adres', 'https://x/?a=1', ''])('odrzuca adres bazowy %j', (baseUrl) => {
    expect(() => environments.save({ name: 'X', baseUrl })).toThrow(AppError);
  });

  it('nazwa unikalna', () => {
    environments.save({ name: 'Test', baseUrl: 'https://a' });
    expect(() => environments.save({ name: 'TEST', baseUrl: 'https://b' })).toThrow(/już istnieje/);
  });

  it('przypisanie scenariusza; usunięcie scenariusza lub środowiska usuwa przypisanie', () => {
    const s = sample();
    scenarios.save(s);
    const env = environments.save({ name: 'B', baseUrl: 'https://b.example.com' });
    environments.assign(s.id, env.id);
    expect(environments.environmentFor(s.id)?.id).toBe(env.id);
    expect(scenarios.list()[0]!.environmentId).toBe(env.id);
    environments.delete(env.id);
    expect(environments.environmentFor(s.id)).toBeNull();
    const env2 = environments.save({ name: 'C', baseUrl: 'https://c.example.com' });
    environments.assign(s.id, env2.id);
    scenarios.delete(s.id);
    expect(db.db.prepare('SELECT count(*) AS c FROM scenario_environment').get()).toEqual({ c: 0 });
  });
});
