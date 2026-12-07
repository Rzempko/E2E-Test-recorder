import { z } from 'zod';

/** Lokalne środowisko testowe – nigdy nie eksportowane. */

export const EnvironmentIdSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/);

export const EnvironmentInputSchema = z.strictObject({
  id: EnvironmentIdSchema.optional(),
  name: z.string().trim().min(1, 'Nazwa środowiska jest wymagana').max(100),
  baseUrl: z
    .string()
    .trim()
    .max(2048)
    .refine((v) => {
      try {
        const u = new URL(v);
        return (u.protocol === 'http:' || u.protocol === 'https:') && u.hostname !== '' && !u.search && !u.hash;
      } catch {
        return false;
      }
    }, 'Adres bazowy musi być adresem http(s), bez parametrów, np. https://test.example.com')
    .transform((v) => v.replace(/\/+$/, '')),
  /** Katalog z plikami do kroków „Załącz plik” (ścieżka lokalna). */
  filesDir: z.string().max(1024).nullable().optional(),
});

export const EnvironmentSchema = z.object({
  id: EnvironmentIdSchema,
  name: z.string(),
  baseUrl: z.string(),
  filesDir: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export type EnvironmentInput = z.input<typeof EnvironmentInputSchema>;
export type Environment = z.infer<typeof EnvironmentSchema>;
