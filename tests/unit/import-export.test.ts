import { readFileSync } from 'node:fs';
import { hostname, homedir, userInfo } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { DEFAULT_LIMITS, isSafeEntryName, readArchive, sha256 } from '../../src/import-export/ArchiveService';
import { exportPack, exportScenarioFile, exportWarnings } from '../../src/import-export/ExportService';
import { ImportService } from '../../src/import-export/ImportService';
import { MigrationService } from '../../src/import-export/MigrationService';
import { PACK_FORMAT, type ImportPreview } from '../../src/shared/pack';
import { ScenarioSchema, type Scenario } from '../../src/shared/scenario.schema';
import { Database } from '../../src/storage/Database';
import { EnvironmentRepository } from '../../src/storage/EnvironmentRepository';
import { ScenarioRepository } from '../../src/storage/ScenarioRepository';
import { buildZip, type RawEntry } from '../fixtures/zipBuilder';

const example = (): Scenario =>
  ScenarioSchema.parse(JSON.parse(readFileSync(join(__dirname, '../fixtures/scenarios/customer-create.v1.json'), 'utf8')));

const withId = (id: string, name: string): Scenario => ({ ...example(), id, name });

let db: Database;
let scenarios: ScenarioRepository;
let environments: EnvironmentRepository;
let importer: ImportService;

beforeEach(() => {
  db = new Database(':memory:');
  scenarios = new ScenarioRepository(db);
  environments = new EnvironmentRepository(db);
  importer = new ImportService({ db, scenarios, environments });
});
afterEach(() => db.close());

const commitAll = (preview: ImportPreview, actions: Record<string, 'import' | 'skip' | 'copy' | 'replace'> = {}, environmentId: string | null = null) =>
  importer.commit(
    { token: preview.token, items: preview.items.map((i) => ({ key: i.key, action: actions[i.key] ?? i.defaultAction })), environmentId },
    { replaceConfirmed: true },
  );

/** Poprawna paczka zbudowana ręcznie (do modyfikacji w testach). */
function packEntries(list: Scenario[], tweak: (entries: RawEntry[]) => RawEntry[] = (e) => e): Buffer {
  const files = list.map((s) => ({ s, name: `scenarios/${s.id}.json`, data: Buffer.from(JSON.stringify(s)) }));
  const manifest = {
    format: PACK_FORMAT,
    version: 1,
    createdAt: '2026-12-05T10:00:00.000Z',
    generator: { app: 'Test Recorder', version: '0.1.0' },
    scenarios: files.map((f) => ({ id: f.s.id, name: f.s.name, file: f.name, sha256: sha256(f.data), size: f.data.length, formatVersion: 1 })),
  };
  return buildZip(tweak([{ name: 'manifest.json', data: JSON.stringify(manifest) }, ...files.map((f) => ({ name: f.name, data: f.data, deflate: true }))]));
}

describe('eksport', () => {
  it('paczka: manifest z sumami SHA-256, tylko dozwolone pliki, bez danych komputera', async () => {
    const buf = await exportPack([withId('a-1', 'A'), withId('b-2', 'B')], { appVersion: '0.1.0' });
    const files = await readArchive(buf, () => true);
    expect([...files.keys()]).toEqual(['manifest.json', 'scenarios/a-1.json', 'scenarios/b-2.json', 'metadata/export-info.json']);
    const manifest = JSON.parse(files.get('manifest.json')!.toString());
    expect(manifest.scenarios[0]).toMatchObject({ id: 'a-1', file: 'scenarios/a-1.json', sha256: sha256(files.get('scenarios/a-1.json')!) });
    expect(manifest.files['metadata/export-info.json']).toBe(sha256(files.get('metadata/export-info.json')!));
    const all = [...files.values()].map((b) => b.toString()).join('\n');
    for (const local of [hostname(), userInfo().username, homedir()]) expect(all).not.toContain(local);
    expect(JSON.parse(files.get('metadata/export-info.json')!.toString())).toEqual({
      exportedAt: expect.any(String),
      appVersion: '0.1.0',
      scenarioCount: 2,
      formatVersion: 1,
      packVersion: 1,
    });
  });

  it('sekrety tylko jako nazwy; niepoprawny scenariusz nie jest eksportowany', async () => {
    const s = example();
    s.steps.push({ id: 'pw', type: 'fill', target: { strategy: 'label', value: 'Hasło' }, value: { secret: 'APP_PASSWORD' } });
    expect(exportScenarioFile(s).toString()).toContain('"secret": "APP_PASSWORD"');
    await expect(exportPack([{ ...s, name: '' }], { appVersion: '1' })).rejects.toThrow(/zawiera błędy/);
  });

  it('ostrzeżenia: adresy bezwzględne, parametry wyglądające na tokeny, wartości-tokeny', () => {
    const s = example();
    s.steps.push(
      { id: 'n1', type: 'navigate', url: 'https://sso.example.com/login?token=abc' },
      { id: 'f1', type: 'fill', target: { strategy: 'label', value: 'X' }, value: 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.sig' },
    );
    const w = exportWarnings([s]);
    expect(w).toHaveLength(3);
    expect(w[0]).toMatch(/krok 6: adres bezwzględny https:\/\/sso.example.com\/login/);
    expect(w[1]).toMatch(/parametr token/);
    expect(w[2]).toMatch(/krok 7: wartość wygląda na token/);
  });
});

describe('import – poprawne pliki', () => {
  it('paczka: podgląd bez zmian w bazie, potem import w środowisku', async () => {
    const env = environments.save({ name: 'B', baseUrl: 'http://b.local' });
    const preview = await importer.preview('x.trpack', await exportPack([withId('a-1', 'A'), withId('b-2', 'B')], { appVersion: '0.1.0' }));
    expect(preview).toMatchObject({ kind: 'pack', appVersion: '0.1.0' });
    expect(preview.items.map((i) => [i.id, i.status, i.defaultAction, i.usesRelativeUrls])).toEqual([
      ['a-1', 'ready', 'import', true],
      ['b-2', 'ready', 'import', true],
    ]);
    expect(scenarios.list()).toHaveLength(0);
    const result = commitAll(preview, {}, env.id);
    expect(result).toEqual({ imported: [{ id: 'a-1', name: 'A', action: 'import' }, { id: 'b-2', name: 'B', action: 'import' }], skipped: 0 });
    expect(environments.environmentFor('a-1')?.id).toBe(env.id);
    expect(scenarios.get('b-2')).toEqual(withId('b-2', 'B'));
    // token jednorazowy
    expect(() => commitAll(preview)).toThrow(/wygasł/);
  });

  it('pojedynczy plik .trscenario (także z BOM)', async () => {
    const data = Buffer.concat([Buffer.from('\uFEFF'), exportScenarioFile(example())]);
    const preview = await importer.preview('klient.trscenario', data);
    expect(preview.kind).toBe('scenario');
    commitAll(preview);
    expect(scenarios.exists('customer-create')).toBe(true);
  });

  it('konflikty: domyślnie pomiń; kopia z nowym ID; zastąpienie wymaga potwierdzenia', async () => {
    scenarios.insert(withId('a-1', 'Istniejący'));
    const pack = await exportPack([withId('a-1', 'Istniejący')], { appVersion: '1' });

    let preview = await importer.preview('p.trpack', pack);
    expect(preview.items[0]).toMatchObject({ status: 'conflict', existingName: 'Istniejący', defaultAction: 'skip' });
    expect(commitAll(preview)).toEqual({ imported: [], skipped: 1 });

    preview = await importer.preview('p.trpack', pack);
    expect(() => commitAll(preview, { '0': 'import' })).toThrow(/już istnieje/);
    const copy = commitAll(preview, { '0': 'copy' });
    expect(copy.imported[0]).toMatchObject({ name: 'Istniejący (import)', action: 'copy' });
    expect(copy.imported[0]!.id).not.toBe('a-1');
    expect(scenarios.list()).toHaveLength(2);

    const changed = { ...withId('a-1', 'Istniejący'), description: 'nowa wersja' };
    preview = await importer.preview('p.trpack', await exportPack([changed], { appVersion: '1' }));
    const request = { token: preview.token, items: [{ key: '0', action: 'replace' as const }], environmentId: null };
    expect(importer.replacements(request)).toEqual(['Istniejący']);
    expect(() => importer.commit(request, { replaceConfirmed: false })).toThrow(/wymaga potwierdzenia/);
    expect(scenarios.get('a-1').description).toBe('Test tworzenia klienta');
    importer.commit(request, { replaceConfirmed: true });
    expect(scenarios.get('a-1').description).toBe('nowa wersja');
  });

  it('starsza wersja formatu jest migrowana (v1 → v2)', async () => {
    // Symulacja: aplikacja w wersji formatu 2, w której v1 miało pole `title` zamiast `name`.
    const migrations = new MigrationService<Scenario>({
      currentVersion: 2,
      schema: z.preprocess((raw) => ({ ...(raw as object), version: 1 }), ScenarioSchema) as unknown as z.ZodType<Scenario>,
      migrations: [{ from: 1, description: 'title → name', migrate: ({ title, ...rest }) => ({ ...rest, name: title }) }],
    });
    importer = new ImportService({ db, scenarios, environments, migrations });
    const { name, ...v1 } = example();
    const preview = await importer.preview('stary.trscenario', Buffer.from(JSON.stringify({ ...v1, title: name })));
    expect(preview.items[0]).toMatchObject({ status: 'ready', migrated: true, sourceVersion: 1, name: 'Utworzenie klienta' });
    expect(preview.items[0]!.message).toMatch(/z wersji formatu 1 do 2/);
    commitAll(preview);
    expect(scenarios.get('customer-create').name).toBe('Utworzenie klienta');
  });

  it('import jest transakcyjny – błąd w trakcie = brak zmian', async () => {
    const preview = await importer.preview('p.trpack', await exportPack([withId('a-1', 'A'), withId('b-2', 'B')], { appVersion: '1' }));
    const original = scenarios.insert.bind(scenarios);
    let calls = 0;
    scenarios.insert = (input: unknown) => {
      if (++calls === 2) throw new Error('awaria dysku');
      return original(input);
    };
    expect(() => commitAll(preview)).toThrow('awaria dysku');
    scenarios.insert = original;
    expect(scenarios.list()).toHaveLength(0);
  });
});

describe('import – pliki niepoprawne i złośliwe', () => {
  it('nowsza, nieobsługiwana wersja formatu', async () => {
    const preview = await importer.preview('nowy.trscenario', Buffer.from(JSON.stringify({ ...example(), version: 99 })));
    expect(preview.items[0]).toMatchObject({ status: 'invalid', defaultAction: 'skip', sourceVersion: 99 });
    expect(preview.items[0]!.message).toMatch(/nowszej wersji formatu \(99\)/);
    expect(() => commitAll(preview, { '0': 'import' })).toThrow(/jest niepoprawny/);
  });

  it('nowsza wersja formatu paczki', async () => {
    const pack = packEntries([example()], (e) => {
      const m = JSON.parse(String(e[0]!.data));
      return [{ name: 'manifest.json', data: JSON.stringify({ ...m, version: 7 }) }, ...e.slice(1)];
    });
    await expect(importer.preview('p.trpack', pack)).rejects.toThrow(/nowszej wersji aplikacji/);
  });

  it('niepoprawne dane: nieznane pola (np. kod JS) i błędne kroki są odrzucane z listą błędów', async () => {
    const evil = { ...example(), beforeRun: "require('child_process').exec('calc')" };
    let preview = await importer.preview('evil.trscenario', Buffer.from(JSON.stringify(evil)));
    expect(preview.items[0]).toMatchObject({ status: 'invalid' });
    expect(preview.items[0]!.issues[0]!.message).toMatch(/beforeRun/);

    const bad = example();
    (bad.steps[1] as unknown as Record<string, unknown>)['type'] = 'executeScript';
    preview = await importer.preview('bad.trscenario', Buffer.from(JSON.stringify(bad)));
    expect(preview.items[0]!.status).toBe('invalid');
    expect(preview.items[0]!.issues[0]!.stepIndex).toBe(1);
  });

  it('uszkodzone pliki: nie-JSON, nie-UTF-8, nie-ZIP, ucięte archiwum', async () => {
    await expect(importer.preview('a.trscenario', Buffer.from('{"format":'))).rejects.toThrow(/poprawnego JSON/);
    await expect(importer.preview('a.trscenario', Buffer.from([0xff, 0xfe, 0x00]))).rejects.toThrow(/UTF-8/);
    await expect(importer.preview('a.trpack', Buffer.from('to nie jest zip'))).rejects.toThrow(/uszkodzony/);
    const pack = await exportPack([example()], { appVersion: '1' });
    await expect(importer.preview('a.trpack', pack.subarray(0, pack.length - 30))).rejects.toThrow(/IMPORT_FAILED|archiwum/i);
    await expect(importer.preview('a.trscenario', pack)).rejects.toThrow(/jest archiwum ZIP/);
  });

  it('zmodyfikowany plik scenariusza – suma kontrolna', async () => {
    const pack = packEntries([example()], (e) => [e[0]!, { ...e[1]!, data: String(e[1]!.data).replace('Testowa firma', 'Zmieniona!!!!') }]);
    const preview = await importer.preview('p.trpack', pack);
    expect(preview.items[0]).toMatchObject({ status: 'invalid', message: expect.stringMatching(/Suma kontrolna/) });
  });

  it('manifest: brak, brakujący plik, plik spoza manifestu, nieznany plik', async () => {
    const s = example();
    const data = JSON.stringify(s);
    await expect(importer.preview('p.trpack', buildZip([{ name: 'scenarios/customer-create.json', data }]))).rejects.toThrow(/manifest.json/);
    await expect(importer.preview('p.trpack', packEntries([s], (e) => [e[0]!]))).rejects.toThrow(/Brak pliku „scenarios\/customer-create.json”/);
    await expect(importer.preview('p.trpack', packEntries([s], (e) => [...e, { name: 'scenarios/extra.json', data }]))).rejects.toThrow(/nie jest wymieniony/);
    await expect(importer.preview('p.trpack', packEntries([s], (e) => [...e, { name: 'run.exe', data: 'MZ' }]))).rejects.toThrow(/nieoczekiwany plik: „run.exe”/);
  });

  it.each([
    ['../evil.json'],
    ['scenarios/../../evil.json'],
    ['/etc/passwd'],
    ['C:/Windows/evil.json'],
    ['scenarios\\evil.json'],
  ])('niebezpieczna ścieżka w archiwum: %s', async (name) => {
    expect(isSafeEntryName(name)).toBe(false);
    const pack = packEntries([example()], (e) => [...e, { name, data: '{}' }]);
    await expect(importer.preview('p.trpack', pack)).rejects.toMatchObject({ code: 'IMPORT_FAILED' });
  });

  it('duplikaty wpisów (także różniące się wielkością liter)', async () => {
    const dup = packEntries([example()], (e) => [...e, { ...e[1]! }]);
    await expect(importer.preview('p.trpack', dup)).rejects.toThrow(/zduplikowany plik/);
    const caseDup = packEntries([example()], (e) => [...e, { name: 'MANIFEST.json', data: '{}' }]);
    await expect(importer.preview('p.trpack', caseDup)).rejects.toThrow(/zduplikowany plik/);
  });

  it('zduplikowany identyfikator scenariusza w paczce', async () => {
    const a = withId('same-id', 'A');
    const pack = packEntries([a], (e) => {
      const m = JSON.parse(String(e[0]!.data));
      const other = { ...a, name: 'B' };
      const data = Buffer.from(JSON.stringify(other));
      m.scenarios.push({ id: 'same-id', name: 'B', file: 'scenarios/same-id-2.json', sha256: sha256(data), size: data.length, formatVersion: 1 });
      return [{ name: 'manifest.json', data: JSON.stringify(m) }, e[1]!, { name: 'scenarios/same-id-2.json', data }];
    });
    const preview = await importer.preview('p.trpack', pack);
    expect(preview.items.map((i) => i.status)).toEqual(['ready', 'invalid']);
    expect(preview.items[1]!.message).toMatch(/więcej niż raz/);
  });

  it('dowiązania symboliczne i wpisy szyfrowane', async () => {
    await expect(importer.preview('p.trpack', packEntries([example()], (e) => [...e, { name: 'scenarios/link.json', data: '/etc/passwd', symlink: true }]))).rejects.toThrow(/dowiązanie symboliczne/);
    await expect(importer.preview('p.trpack', packEntries([example()], (e) => [e[0]!, { ...e[1]!, encrypted: true }]))).rejects.toThrow(/zaszyfrowany/);
  });

  it('limity: rozmiar wpisu, bomba dekompresyjna, kłamliwe nagłówki, łączny rozmiar, liczba plików', async () => {
    const zeros = Buffer.alloc(6 * 1024 * 1024);
    // deklarowany rozmiar ponad limit
    await expect(readArchive(buildZip([{ name: 'a.json', data: zeros, deflate: true }]), () => true)).rejects.toThrow(/zbyt duży/);
    // współczynnik kompresji
    const ratio = { ...DEFAULT_LIMITS, maxEntryBytes: 10 * 1024 * 1024 };
    await expect(readArchive(buildZip([{ name: 'a.json', data: zeros, deflate: true }]), () => true, ratio)).rejects.toThrow(/bomba dekompresyjna/);
    // nagłówek deklaruje 100 B, faktycznie 6 MB
    await expect(readArchive(buildZip([{ name: 'a.json', data: zeros, deflate: true, declaredSize: 100 }]), () => true)).rejects.toMatchObject({ code: 'IMPORT_FAILED' });
    // łączny rozmiar
    const total = { ...DEFAULT_LIMITS, maxTotalBytes: 1000 };
    const two = buildZip([{ name: 'a.json', data: Buffer.alloc(600) }, { name: 'b.json', data: Buffer.alloc(600) }]);
    await expect(readArchive(two, () => true, total)).rejects.toThrow(/Łączny rozmiar/);
    // liczba plików
    await expect(readArchive(two, () => true, { ...DEFAULT_LIMITS, maxEntries: 1 })).rejects.toThrow(/zbyt wiele plików/);
    // rozmiar archiwum
    await expect(readArchive(two, () => true, { ...DEFAULT_LIMITS, maxArchiveBytes: 100 })).rejects.toThrow(/zbyt duże/);
  });
});
