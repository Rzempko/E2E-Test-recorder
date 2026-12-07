import type { Scenario, Step } from './scenario.schema';

/**
 * Odwołania między scenariuszami (krok „Wykonaj scenariusz”) – czyste
 * funkcje dla edytora, zapisu projektu, eksportu i Runnera.
 */

/** Maksymalne zagnieżdżenie wywołań (scenariusz → scenariusz → …). */
export const MAX_CALL_DEPTH = 10;
/** Limit kroków po rozwinięciu wszystkich wywołań – chroni przed eksplozją przy wielokrotnych wywołaniach. */
export const MAX_EXPANDED_STEPS = 20_000;

type StepsOnly = Pick<Scenario, 'steps'>;
type Named = Pick<Scenario, 'id' | 'name' | 'steps'>;

/** Scenariusze wywoływane bezpośrednio (bez powtórzeń, także z kroków wyłączonych). */
export function calledScenarioIds(scenario: StepsOnly): string[] {
  const ids = new Set<string>();
  for (const step of scenario.steps) if (step.type === 'runScenario' && step.scenarioId) ids.add(step.scenarioId);
  return [...ids];
}

/**
 * Scenariusze potrzebne do uruchomienia (lub eksportu) `rootIds`: wszystkie
 * wywoływane pośrednio i bezpośrednio, bez samych `rootIds`, w kolejności
 * odkrycia. `missing` – odwołania do scenariuszy, których nie ma.
 */
export function scenarioDependencies<T extends Named>(rootIds: string[], scenarios: T[]): { scenarios: T[]; missing: string[] } {
  const byId = new Map(scenarios.map((s) => [s.id, s]));
  const roots = new Set(rootIds);
  const seen = new Set<string>(rootIds);
  const found: T[] = [];
  const missing = new Set<string>();
  const queue = rootIds.map((id) => byId.get(id)).filter((s): s is T => s !== undefined);
  while (queue.length > 0) {
    const current = queue.shift()!;
    for (const id of calledScenarioIds(current)) {
      if (seen.has(id)) continue;
      seen.add(id);
      const target = byId.get(id);
      if (!target) {
        missing.add(id);
        continue;
      }
      if (!roots.has(id)) found.push(target);
      queue.push(target);
    }
  }
  return { scenarios: found, missing: [...missing] };
}

/** Scenariusze, które bezpośrednio wywołują `scenarioId`. */
export function scenarioCallers<T extends Named>(scenarioId: string, scenarios: T[]): T[] {
  return scenarios.filter((s) => s.id !== scenarioId && calledScenarioIds(s).includes(scenarioId));
}

/** Ścieżka wywołań od `fromId` do `toId` (włącznie) albo null, gdy `toId` nie jest osiągalny. */
function callPath(fromId: string, toId: string, byId: Map<string, Named>): string[] | null {
  const visited = new Set<string>();
  const visit = (id: string, path: string[]): string[] | null => {
    if (id === toId) return [...path, id];
    if (visited.has(id)) return null;
    visited.add(id);
    const scenario = byId.get(id);
    if (!scenario) return null;
    for (const next of calledScenarioIds(scenario)) {
      const found = visit(next, [...path, id]);
      if (found) return found;
    }
    return null;
  };
  return visit(fromId, []);
}

export interface ReferenceIssue {
  scenarioIndex: number;
  stepIndex: number;
  message: string;
}

/**
 * Błędy odwołań w projekcie: scenariusz nie istnieje, scenariusz wywołuje
 * sam siebie albo wywołanie zamyka pętlę (A → B → A).
 */
export function referenceIssues(scenarios: Named[]): ReferenceIssue[] {
  const byId = new Map(scenarios.map((s) => [s.id, s]));
  const issues: ReferenceIssue[] = [];
  scenarios.forEach((scenario, scenarioIndex) => {
    scenario.steps.forEach((step, stepIndex) => {
      if (step.type !== 'runScenario' || !step.scenarioId) return;
      const target = byId.get(step.scenarioId);
      if (!target) {
        issues.push({ scenarioIndex, stepIndex, message: `Scenariusz „${step.scenarioId}” nie istnieje w projekcie – wybierz inny.` });
        return;
      }
      if (target.id === scenario.id) {
        issues.push({ scenarioIndex, stepIndex, message: 'Scenariusz nie może wykonywać samego siebie.' });
        return;
      }
      const loop = callPath(target.id, scenario.id, byId);
      if (loop) {
        const names = [scenario.id, ...loop].map((id) => `„${byId.get(id)?.name ?? id}”`);
        issues.push({ scenarioIndex, stepIndex, message: `Wywołanie tworzy pętlę: ${names.join(' → ')}.` });
      }
    });
  });
  return issues;
}

/** Czy wybranie `targetId` w scenariuszu `scenarioId` utworzy pętlę (do podpowiedzi w edytorze). */
export function wouldCreateLoop(scenarioId: string, targetId: string, scenarios: Named[]): boolean {
  if (scenarioId === targetId) return true;
  return callPath(targetId, scenarioId, new Map(scenarios.map((s) => [s.id, s]))) !== null;
}

/** Zamienia odwołania według mapy (np. po imporcie scenariuszy jako kopii z nowymi id). */
export function remapScenarioCalls<T extends StepsOnly>(scenario: T, idMap: ReadonlyMap<string, string>): T {
  if (idMap.size === 0) return scenario;
  let changed = false;
  const steps = scenario.steps.map((step): Step => {
    if (step.type !== 'runScenario') return step;
    const next = idMap.get(step.scenarioId);
    if (!next) return step;
    changed = true;
    return { ...step, scenarioId: next };
  });
  return changed ? { ...scenario, steps } : scenario;
}

/** „3.2.1” – numer kroku zagnieżdżonego (od 1). */
export function stepPathLabel(path: readonly number[]): string {
  return path.map((i) => i + 1).join('.');
}
