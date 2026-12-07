import { addSteps, copyScenario, createScenario, ensureUniqueStepIds } from '../../../engine/ScenarioEngine';
import { newStepId } from '../../../shared/ids';
import type { Project } from '../../../shared/project.schema';
import type { Scenario, Step } from '../../../shared/scenario.schema';

/**
 * Operacje na projekcie – czyste funkcje (nowy obiekt przy każdej zmianie),
 * dzięki czemu historia Cofnij/Ponów to po prostu lista migawek.
 */

const now = () => new Date().toISOString();

export function findScenario(project: Project, id: string | null): Scenario | undefined {
  return id ? project.scenarios.find((s) => s.id === id) : undefined;
}

export function updateScenario(project: Project, id: string, fn: (s: Scenario) => Scenario): Project {
  return {
    ...project,
    scenarios: project.scenarios.map((s) => (s.id === id ? { ...fn(s), updatedAt: now() } : s)),
  };
}

export function addScenario(project: Project, scenario: Scenario, index = project.scenarios.length): Project {
  const scenarios = [...project.scenarios];
  scenarios.splice(Math.max(0, Math.min(index, scenarios.length)), 0, scenario);
  return { ...project, scenarios };
}

export function newScenario(project: Project, name?: string, steps: Step[] = [], baseUrl?: string | null): Scenario {
  const base = name?.trim() || 'Nowy scenariusz';
  return createScenario({ name: uniqueScenarioName(project, base), steps, baseUrl: baseUrl ?? null });
}

export function uniqueScenarioName(project: Project, name: string): string {
  const taken = new Set(project.scenarios.map((s) => s.name.toLowerCase()));
  if (!taken.has(name.toLowerCase())) return name;
  for (let i = 2; i < 1000; i++) {
    const candidate = `${name} ${i}`;
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
  return `${name} ${Date.now()}`;
}

export function removeScenario(project: Project, id: string): Project {
  return { ...project, scenarios: project.scenarios.filter((s) => s.id !== id) };
}

export function duplicateScenario(project: Project, id: string): { project: Project; copy: Scenario } | null {
  const index = project.scenarios.findIndex((s) => s.id === id);
  const source = project.scenarios[index];
  if (!source) return null;
  const copy = copyScenario(source, uniqueScenarioName(project, `${source.name} (kopia)`));
  return { project: addScenario(project, copy, index + 1), copy };
}

export function moveScenario(project: Project, id: string, toIndex: number): Project {
  const from = project.scenarios.findIndex((s) => s.id === id);
  if (from < 0) return project;
  const scenarios = [...project.scenarios];
  const [item] = scenarios.splice(from, 1);
  scenarios.splice(Math.max(0, Math.min(toIndex, scenarios.length)), 0, item!);
  return { ...project, scenarios };
}

/** Nowe identyfikatory kroków (kopiowanie, wklejanie, przenoszenie między scenariuszami). */
export function freshSteps(steps: Step[]): Step[] {
  return steps.map((s) => ({ ...structuredClone(s), id: newStepId() }));
}

/** Wstawia kroki po kroku `afterStepId` (null = na końcu); zwraca też id wstawionych kroków. */
export function insertSteps(project: Project, scenarioId: string, afterStepId: string | null, steps: Step[]): { project: Project; ids: string[] } {
  let ids: string[] = [];
  const next = updateScenario(project, scenarioId, (s) => {
    const index = afterStepId ? s.steps.findIndex((x) => x.id === afterStepId) + 1 : s.steps.length;
    const before = new Set(s.steps.map((x) => x.id));
    const result = addSteps(s, steps, index <= 0 && afterStepId ? s.steps.length : index);
    ids = result.steps.filter((x) => !before.has(x.id)).map((x) => x.id);
    return result;
  });
  return { project: next, ids };
}

export function removeSteps(project: Project, scenarioId: string, stepIds: string[]): Project {
  const drop = new Set(stepIds);
  return updateScenario(project, scenarioId, (s) => ({ ...s, steps: s.steps.filter((x) => !drop.has(x.id)) }));
}

/** Przenosi krok do (innego) scenariusza na pozycję `toIndex` (liczoną po usunięciu kroku). */
export function moveStepTo(project: Project, fromScenarioId: string, stepId: string, toScenarioId: string, toIndex: number): Project {
  const source = findScenario(project, fromScenarioId);
  const step = source?.steps.find((s) => s.id === stepId);
  if (!source || !step) return project;
  const removed = removeSteps(project, fromScenarioId, [stepId]);
  return updateScenario(removed, toScenarioId, (s) => {
    const steps = [...s.steps];
    steps.splice(Math.max(0, Math.min(toIndex, steps.length)), 0, step);
    return { ...s, steps: ensureUniqueStepIds(steps) };
  });
}
