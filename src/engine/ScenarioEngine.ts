import { newScenarioId, newStepId } from '../shared/ids';
import {
  SCENARIO_FORMAT,
  SCENARIO_VERSION,
  ScenarioSchema,
  type Scenario,
  type Step,
  type StepType,
  type Target,
  type TextValue,
} from '../shared/scenario.schema';
import { toValidationIssues, type ValidationIssue } from '../shared/validation';

/**
 * Operacje na scenariuszu – czyste funkcje (bez Node i Playwrighta),
 * używane przez proces main i edytor w rendererze. Każda operacja zwraca
 * NOWY obiekt (niemutowalność ułatwia cofanie zmian i porównania w UI).
 */

export interface CreateScenarioInput {
  name: string;
  description?: string;
  baseUrl?: string | null;
  steps?: Step[];
  id?: string;
  now?: Date;
}

export function createScenario(input: CreateScenarioInput): Scenario {
  const timestamp = (input.now ?? new Date()).toISOString();
  return {
    format: SCENARIO_FORMAT,
    version: SCENARIO_VERSION,
    id: input.id ?? newScenarioId(input.name),
    name: input.name.trim(),
    ...(input.description?.trim() ? { description: input.description.trim() } : {}),
    ...(input.baseUrl ? { baseUrl: input.baseUrl } : {}),
    createdAt: timestamp,
    updatedAt: timestamp,
    steps: ensureUniqueStepIds(input.steps ?? []),
  };
}

export function touch(scenario: Scenario, now: Date = new Date()): Scenario {
  return { ...scenario, updatedAt: now.toISOString() };
}

/** Nadaje nowe identyfikatory krokom, których id się powtarzają. */
export function ensureUniqueStepIds(steps: Step[]): Step[] {
  const seen = new Set<string>();
  return steps.map((step) => {
    if (!seen.has(step.id)) {
      seen.add(step.id);
      return step;
    }
    let id = newStepId();
    while (seen.has(id)) id = newStepId();
    seen.add(id);
    return { ...step, id };
  });
}

function indexOf(scenario: Scenario, stepId: string): number {
  const index = scenario.steps.findIndex((s) => s.id === stepId);
  if (index < 0) throw new Error(`Nie znaleziono kroku ${stepId}`);
  return index;
}

/** Dodaje krok na pozycji `index` (domyślnie na końcu). Nadaje nowe id przy kolizji. */
export function addStep(scenario: Scenario, step: Step, index: number = scenario.steps.length): Scenario {
  const steps = [...scenario.steps];
  const safeIndex = Math.max(0, Math.min(index, steps.length));
  const withId = steps.some((s) => s.id === step.id) ? { ...step, id: newStepId() } : step;
  steps.splice(safeIndex, 0, withId);
  return { ...scenario, steps };
}

export function addSteps(scenario: Scenario, newSteps: Step[], index: number = scenario.steps.length): Scenario {
  const steps = [...scenario.steps];
  steps.splice(Math.max(0, Math.min(index, steps.length)), 0, ...newSteps);
  return { ...scenario, steps: ensureUniqueStepIds(steps) };
}

export function removeStep(scenario: Scenario, stepId: string): Scenario {
  const index = indexOf(scenario, stepId);
  return { ...scenario, steps: scenario.steps.filter((_, i) => i !== index) };
}

/** Przenosi krok na pozycję `toIndex` (indeks w tablicy PO usunięciu kroku). */
export function moveStep(scenario: Scenario, stepId: string, toIndex: number): Scenario {
  const from = indexOf(scenario, stepId);
  const steps = [...scenario.steps];
  const [step] = steps.splice(from, 1);
  steps.splice(Math.max(0, Math.min(toIndex, steps.length)), 0, step!);
  return { ...scenario, steps };
}

/** Kopiuje krok (nowe id) i wstawia kopię bezpośrednio po oryginale. */
export function duplicateStep(scenario: Scenario, stepId: string): { scenario: Scenario; copyId: string } {
  const index = indexOf(scenario, stepId);
  const copy = { ...structuredClone(scenario.steps[index]!), id: newStepId() };
  const steps = [...scenario.steps];
  steps.splice(index + 1, 0, copy);
  return { scenario: { ...scenario, steps }, copyId: copy.id };
}

export function replaceStep(scenario: Scenario, stepId: string, step: Step): Scenario {
  const index = indexOf(scenario, stepId);
  const steps = [...scenario.steps];
  steps[index] = { ...step, id: stepId };
  return { ...scenario, steps };
}

export function validateScenario(scenario: unknown): { ok: true; scenario: Scenario } | { ok: false; issues: ValidationIssue[] } {
  const parsed = ScenarioSchema.safeParse(scenario);
  return parsed.success ? { ok: true, scenario: parsed.data } : { ok: false, issues: toValidationIssues(parsed.error) };
}

/** Nazwy sekretów używanych w scenariuszu. */
export function secretsUsed(scenario: Scenario): string[] {
  const names = new Set<string>();
  const visit = (value: TextValue | undefined) => {
    if (value && typeof value === 'object') names.add(value.secret);
  };
  for (const step of scenario.steps) {
    if (step.type === 'fill') visit(step.value);
    if (step.type === 'assertValue') visit(step.expected);
  }
  return [...names].sort();
}

const EMPTY_TARGET: Target = { strategy: 'css', value: '' };

/** Szkielet nowego kroku danego typu (do uzupełnienia w edytorze). */
export function defaultStep(type: StepType, target: Target = EMPTY_TARGET): Step {
  const id = newStepId();
  switch (type) {
    case 'navigate':
      return { id, type, url: '/' };
    case 'click':
      return { id, type, target };
    case 'fill':
      return { id, type, target, value: '' };
    case 'press':
      return { id, type, key: 'Enter' };
    case 'select':
      return { id, type, target, options: [{ value: '' }] };
    case 'check':
    case 'uncheck':
    case 'hover':
    case 'assertVisible':
    case 'assertHidden':
    case 'assertEnabled':
    case 'assertDisabled':
      return { id, type, target };
    case 'upload':
      return { id, type, target, files: [] };
    case 'waitFor':
      return { id, type, target, state: 'visible' };
    case 'closePage':
      return { id, type };
    case 'runScenario':
      return { id, type, scenarioId: '' };
    case 'wait':
      return { id, type, durationMs: 1000 };
    case 'waitForLoad':
      return { id, type, state: 'load' };
    case 'waitForUrl':
      return { id, type, expected: '/', match: 'contains' };
    case 'assertChecked':
      return { id, type, target, checked: true };
    case 'assertText':
      return { id, type, target, expected: '', match: 'contains' };
    case 'assertValue':
      return { id, type, target, expected: '', match: 'exact' };
    case 'assertUrl':
      return { id, type, expected: '/', match: 'contains' };
    case 'assertCount':
      return { id, type, target, expected: 1, operator: 'eq' };
  }
}

/** Kopia scenariusza z nowym id (np. „Zapisz jako kopię”, import jako kopia). */
export function copyScenario(scenario: Scenario, name: string = `${scenario.name} (kopia)`, now: Date = new Date()): Scenario {
  const timestamp = now.toISOString();
  return { ...structuredClone(scenario), id: newScenarioId(name), name, createdAt: timestamp, updatedAt: timestamp };
}
