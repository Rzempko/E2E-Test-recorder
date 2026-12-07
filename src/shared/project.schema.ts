import { z } from 'zod';
import { newScenarioId } from './ids';
import { ScenarioIdSchema, ScenarioSchema, type Scenario } from './scenario.schema';

/**
 * Projekt – plik `.trproj` (JSON) ze wszystkimi scenariuszami, zapisywany
 * jako całość (Plik → Zapisz). Plik nie zawiera nic lokalnego: środowisko
 * przypisane do projektu, sekrety i historia przebiegów zostają w bazie
 * na komputerze (po identyfikatorze projektu).
 */

export const PROJECT_FORMAT = 'test-recorder-project';
export const PROJECT_VERSION = 1;
export const PROJECT_EXTENSION = 'trproj';
export const MAX_PROJECT_FILE_BYTES = 50 * 1024 * 1024;

export const ProjectSchema = z
  .strictObject({
    format: z.literal(PROJECT_FORMAT),
    version: z.literal(PROJECT_VERSION),
    id: ScenarioIdSchema,
    name: z.string().trim().min(1, 'Nazwa projektu jest wymagana').max(200),
    description: z.string().max(5000).optional(),
    createdAt: z.iso.datetime({ offset: true }),
    updatedAt: z.iso.datetime({ offset: true }),
    scenarios: z.array(ScenarioSchema).max(1000),
  })
  .superRefine((project, ctx) => {
    const seen = new Map<string, number>();
    project.scenarios.forEach((s, index) => {
      const prev = seen.get(s.id);
      if (prev !== undefined) {
        ctx.addIssue({
          code: 'custom',
          path: ['scenarios', index, 'id'],
          message: `Zduplikowany identyfikator scenariusza „${s.id}” („${project.scenarios[prev]!.name}” i „${s.name}”)`,
        });
      } else {
        seen.set(s.id, index);
      }
    });
  });

export type Project = z.infer<typeof ProjectSchema>;

/** Pozycja listy ostatnich projektów (Plik → Ostatnie projekty). */
export const RecentProjectSchema = z.object({
  path: z.string(),
  name: z.string(),
  openedAt: z.string(),
  exists: z.boolean(),
});
export type RecentProject = z.infer<typeof RecentProjectSchema>;

/** Otwarty projekt: treść + plik (null = projekt jeszcze niezapisany). */
export const OpenedProjectSchema = z.object({
  project: ProjectSchema,
  path: z.string().nullable(),
  /** Komunikaty z otwierania (np. migracja formatu scenariuszy). */
  notes: z.array(z.string()),
});
export type OpenedProject = z.infer<typeof OpenedProjectSchema>;

export function createProject(name: string, scenarios: Scenario[] = [], now: Date = new Date()): Project {
  const timestamp = now.toISOString();
  return {
    format: PROJECT_FORMAT,
    version: PROJECT_VERSION,
    id: newScenarioId(name),
    name: name.trim() || 'Nowy projekt',
    createdAt: timestamp,
    updatedAt: timestamp,
    scenarios,
  };
}
