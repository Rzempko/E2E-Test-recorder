import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { MigrationService, type Migration } from '../../src/import-export/MigrationService';

const example = () => JSON.parse(readFileSync(join(__dirname, '../fixtures/scenarios/customer-create.v1.json'), 'utf8'));

/**
 * Format testowy v3, do którego prowadzą migracje v1 → v2 → v3:
 *  v2: `name` → `title`
 *  v3: `steps[].type` "click" → "tap", dodane `tags: []`
 */
const V3Schema = z.object({
  format: z.literal('test-recorder-scenario'),
  version: z.literal(3),
  id: z.string(),
  title: z.string(),
  tags: z.array(z.string()),
  steps: z.array(z.object({ id: z.string(), type: z.string() }).loose()),
}).loose();

const migrations: Migration[] = [
  {
    from: 1,
    description: 'name → title',
    migrate: ({ name, ...rest }) => ({ ...rest, title: name }),
  },
  {
    from: 2,
    description: 'click → tap, tags',
    migrate: (raw) => ({
      ...raw,
      tags: [],
      steps: (raw['steps'] as { type: string }[]).map((s) => (s.type === 'click' ? { ...s, type: 'tap' } : s)),
    }),
  },
];

const service = new MigrationService({ currentVersion: 3, schema: V3Schema, migrations });

describe('MigrationService', () => {
  it('bieżący format (v1) wczytywany bez migracji', () => {
    const r = new MigrationService().parse(example());
    expect(r).toMatchObject({ ok: true, sourceVersion: 1, migrated: false });
  });

  it('łańcuch v1 → v2 → v3', () => {
    const r = service.parse(example());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r).toMatchObject({ sourceVersion: 1, migrated: true });
    expect(r.value).toMatchObject({ version: 3, title: 'Utworzenie klienta', tags: [] });
    expect(r.value.steps.map((s) => s.type)).toEqual(['navigate', 'tap', 'fill', 'tap', 'assertVisible']);
    expect('name' in r.value).toBe(false);
  });

  it('od wersji pośredniej v2 → v3', () => {
    const { name, ...rest } = example();
    const r = service.parse({ ...rest, version: 2, title: name });
    expect(r).toMatchObject({ ok: true, sourceVersion: 2 });
  });

  it('nie modyfikuje danych wejściowych', () => {
    const input = example();
    const copy = structuredClone(input);
    service.parse(input);
    expect(input).toEqual(copy);
  });

  it('nowsza, nieobsługiwana wersja', () => {
    const r = new MigrationService().parse({ ...example(), version: 7 });
    expect(r).toMatchObject({ ok: false, code: 'UNSUPPORTED_VERSION', sourceVersion: 7 });
    if (!r.ok) expect(r.message).toMatch(/nowszej wersji formatu \(7\)/);
  });

  it('zbyt stara wersja bez migracji', () => {
    const partial = new MigrationService({ currentVersion: 3, schema: V3Schema, migrations: [migrations[1]!] });
    expect(partial.oldestSupportedVersion).toBe(2);
    expect(partial.parse(example())).toMatchObject({ ok: false, code: 'UNSUPPORTED_VERSION' });
  });

  it.each([
    ['nie-obiekt', [1, 2], 'NOT_OBJECT'],
    ['null', null, 'NOT_OBJECT'],
    ['inny format', { format: 'x', version: 1 }, 'WRONG_FORMAT'],
    ['wersja tekstowa', { format: 'test-recorder-scenario', version: '1' }, 'INVALID_VERSION'],
    ['wersja ułamkowa', { format: 'test-recorder-scenario', version: 1.5 }, 'INVALID_VERSION'],
    ['wersja 0', { format: 'test-recorder-scenario', version: 0 }, 'INVALID_VERSION'],
  ])('odrzuca: %s', (_n, raw, code) => {
    expect(new MigrationService().parse(raw)).toMatchObject({ ok: false, code });
  });

  it('uszkodzony JSON', () => {
    expect(new MigrationService().parseJson('{"format": ')).toMatchObject({ ok: false, code: 'NOT_OBJECT' });
  });

  it('błąd migracji jest raportowany', () => {
    const broken = new MigrationService({
      currentVersion: 2,
      schema: V3Schema,
      migrations: [{ from: 1, description: 'x', migrate: () => { throw new Error('brak pola'); } }],
    });
    const r = broken.parse(example());
    expect(r).toMatchObject({ ok: false, code: 'MIGRATION_FAILED' });
  });

  it('niepoprawne dane po migracji → lista błędów', () => {
    const s = example();
    s.steps[0].type = 'unknown';
    const r = new MigrationService().parse(s);
    expect(r).toMatchObject({ ok: false, code: 'INVALID' });
    if (!r.ok) expect(r.issues.length).toBeGreaterThan(0);
  });

  it('wykrywa niespójny rejestr migracji', () => {
    expect(() => new MigrationService({ currentVersion: 2, migrations: [migrations[0]!, migrations[0]!] })).toThrow(/Zduplikowana/);
    expect(() => new MigrationService({ currentVersion: 2, migrations: [migrations[1]!] })).toThrow(/poza zakresem/);
  });
});
