import { describe, expect, it } from 'vitest';
import {
  addStep,
  addSteps,
  copyScenario,
  createScenario,
  defaultStep,
  duplicateStep,
  moveStep,
  removeStep,
  replaceStep,
  secretsUsed,
  validateScenario,
} from '../../src/engine/ScenarioEngine';
import type { Step } from '../../src/shared/scenario.schema';

const steps: Step[] = [
  { id: 'a', type: 'navigate', url: '/a' },
  { id: 'b', type: 'click', target: { strategy: 'testId', value: 'b' } },
  { id: 'c', type: 'fill', target: { strategy: 'label', value: 'Hasło' }, value: { secret: 'PASS' } },
];

const base = () => createScenario({ name: '  Faktura – wystawienie  ', steps, now: new Date('2026-12-05T10:00:00Z') });
const ids = (s: { steps: Step[] }) => s.steps.map((x) => x.id);

describe('ScenarioEngine', () => {
  it('tworzy poprawny scenariusz z czytelnym id', () => {
    const s = base();
    expect(s).toMatchObject({ format: 'test-recorder-scenario', version: 1, name: 'Faktura – wystawienie', createdAt: '2026-12-05T10:00:00.000Z' });
    expect(s.id).toMatch(/^faktura-wystawienie-[a-z0-9]{6}$/);
    expect(validateScenario(s).ok).toBe(true);
  });

  it('dodaje, usuwa, przenosi, kopiuje, zastępuje kroki – bez mutacji wejścia', () => {
    const s = base();
    const snapshot = structuredClone(s);
    expect(ids(addStep(s, { id: 'x', type: 'closePage' }, 1))).toEqual(['a', 'x', 'b', 'c']);
    expect(ids(removeStep(s, 'b'))).toEqual(['a', 'c']);
    expect(ids(moveStep(s, 'c', 0))).toEqual(['c', 'a', 'b']);
    expect(ids(moveStep(s, 'a', 99))).toEqual(['b', 'c', 'a']);
    const { scenario: dup, copyId } = duplicateStep(s, 'b');
    expect(ids(dup)).toEqual(['a', 'b', copyId, 'c']);
    expect(dup.steps[2]).toMatchObject({ type: 'click', target: { value: 'b' } });
    expect(ids(replaceStep(s, 'b', { id: 'ignored', type: 'press', key: 'Tab' }))).toEqual(['a', 'b', 'c']);
    expect(s).toEqual(snapshot);
  });

  it('kolizja id przy dodawaniu → nowe id', () => {
    const s = addStep(base(), { id: 'a', type: 'closePage' });
    expect(new Set(ids(s)).size).toBe(4);
    const s2 = addSteps(base(), [{ id: 'b', type: 'closePage' }, { id: 'b', type: 'closePage' }], 0);
    expect(new Set(ids(s2)).size).toBe(5);
  });

  it('kopia kroku jest głęboka', () => {
    const { scenario } = duplicateStep(base(), 'b');
    (scenario.steps[2] as Extract<Step, { type: 'click' }>).target = { strategy: 'testId', value: 'zmienione' };
    expect((scenario.steps[1] as Extract<Step, { type: 'click' }>).target).toEqual({ strategy: 'testId', value: 'b' });
  });

  it('walidacja zwraca błędy dla niekompletnego kroku', () => {
    const s = addStep(base(), defaultStep('click'));
    const r = validateScenario(s);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.issues[0]!.stepIndex).toBe(3);
  });

  it('sekrety używane w scenariuszu', () => {
    expect(secretsUsed(base())).toEqual(['PASS']);
  });

  it('kopia scenariusza dostaje nowe id i nazwę', () => {
    const s = base();
    const copy = copyScenario(s);
    expect(copy.id).not.toBe(s.id);
    expect(copy.name).toBe('Faktura – wystawienie (kopia)');
    expect(copy.steps).toEqual(s.steps);
  });
});
