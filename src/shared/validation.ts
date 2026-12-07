import { z } from 'zod';

const PATH_LABELS: Record<string, string> = {
  steps: 'krok',
  target: 'element',
  alternatives: 'alternatywa',
  frame: 'ramka',
  options: 'opcja',
  files: 'plik',
};

export const ValidationIssueSchema = z.object({
  path: z.array(z.union([z.string(), z.number()])),
  stepIndex: z.number().nullable(),
  message: z.string(),
});

export interface ValidationIssue {
  /** Ścieżka w obiekcie (np. ["steps", 2, "target", "value"]). */
  path: (string | number)[];
  /** Indeks kroku (0-based), jeśli błąd dotyczy kroku. */
  stepIndex: number | null;
  message: string;
}

/** Czytelny opis ścieżki: „krok 3 › element › value”. */
export function describePath(path: readonly PropertyKey[]): string {
  const parts: string[] = [];
  for (let i = 0; i < path.length; i++) {
    const key = path[i];
    const next = path[i + 1];
    if (typeof key === 'string' && typeof next === 'number' && PATH_LABELS[key]) {
      parts.push(`${PATH_LABELS[key]} ${next + 1}`);
      i++;
    } else if (typeof key === 'string') {
      parts.push(PATH_LABELS[key] ?? key);
    } else if (typeof key === 'number') {
      parts.push(`#${key + 1}`);
    }
  }
  return parts.join(' › ');
}

export function toValidationIssues(error: z.ZodError): ValidationIssue[] {
  return error.issues.map((issue) => {
    const path = issue.path.filter((p): p is string | number => typeof p === 'string' || typeof p === 'number');
    const stepIndex = path[0] === 'steps' && typeof path[1] === 'number' ? path[1] : null;
    const where = describePath(path);
    return { path, stepIndex, message: where ? `${where}: ${issue.message}` : issue.message };
  });
}
