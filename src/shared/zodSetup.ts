import { z } from 'zod';

/** Komunikaty walidacji po polsku (dla testerów). Importowane raz w każdym procesie. */
z.config(z.locales.pl());
