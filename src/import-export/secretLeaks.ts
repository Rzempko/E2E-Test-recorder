import type { Scenario } from '../shared/scenario.schema';

/**
 * Wykrywanie wartości lokalnych sekretów wpisanych w scenariusz jako zwykły
 * tekst (np. hasło wklejone w krok „Wpisz” zamiast odwołania { secret }).
 * Sekrety są przechowywane wyłącznie lokalnie – taki scenariusz nie może
 * zostać wyeksportowany.
 */

/** Krótsze wartości porównywane tylko w całości (unikanie fałszywych trafień). */
export const MIN_SUBSTRING_LENGTH = 6;

/** Pola strukturalne kroku – nie zawierają danych wpisywanych przez użytkownika. */
const STRUCTURAL_KEYS = new Set(['id', 'type', 'strategy', 'scenarioId', 'page', 'opensPage', 'match', 'state', 'button', 'secret']);

export interface SecretLeak {
  scenario: string;
  step: number;
  secret: string;
}

function collectStrings(value: unknown, out: string[]): void {
  if (typeof value === 'string') out.push(value);
  else if (Array.isArray(value)) for (const v of value) collectStrings(v, out);
  else if (value && typeof value === 'object') {
    for (const [key, v] of Object.entries(value)) if (!STRUCTURAL_KEYS.has(key)) collectStrings(v, out);
  }
}

export function findSecretLeaks(scenarios: readonly Scenario[], secrets: ReadonlyArray<{ name: string; value: string }>): SecretLeak[] {
  const values = secrets.filter((s) => s.value.trim().length > 0);
  if (values.length === 0) return [];
  const leaks: SecretLeak[] = [];
  for (const scenario of scenarios) {
    const texts: string[] = [];
    collectStrings({ name: scenario.name, description: scenario.description }, texts);
    const check = (strings: string[], step: number) => {
      for (const s of values) {
        const hit = strings.some((t) => t === s.value || (s.value.length >= MIN_SUBSTRING_LENGTH && t.includes(s.value)));
        if (hit) leaks.push({ scenario: scenario.name, step, secret: s.name });
      }
    };
    check(texts, 0);
    scenario.steps.forEach((step, i) => {
      const strings: string[] = [];
      collectStrings(step, strings);
      check(strings, i + 1);
    });
  }
  return leaks;
}
