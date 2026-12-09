import { z } from 'zod';
import { StepSchema } from './scenario.schema';

export const StepWarningCodeSchema = z.enum([
  'weakSelector', // tylko CSS/XPath – kruchy selektor
  'unverified', // nie udało się zweryfikować selektora w Playwright (element zniknął)
  'ambiguous', // brak unikalnego selektora – użyto indeksu nth
  'untrackedPage', // karta niezwiązana z nagraniem (otwarta ręcznie)
  'popupNotLinked', // nie powiązano nowej karty z kliknięciem
  'sensitiveValue', // wartość wrażliwa zastąpiona sekretem
  'uploadFiles', // pliki muszą być w katalogu plików środowiska
  'uploadStoreFailed',
  'uploadReadFailed',
  'truncated', // wartość skrócona
]);

export const StepWarningSchema = z.object({ code: StepWarningCodeSchema, message: z.string() });

export const RecordedStepSchema = z.object({ step: StepSchema, warnings: z.array(StepWarningSchema) });

export const RecorderStateSchema = z.enum(['idle', 'recording', 'paused']);

export const RecorderStatusSchema = z.object({
  state: RecorderStateSchema,
  baseUrl: z.string().nullable(),
  startedAt: z.string().nullable(),
  steps: z.array(RecordedStepSchema),
});

export type StepWarningCode = z.infer<typeof StepWarningCodeSchema>;
export type StepWarning = z.infer<typeof StepWarningSchema>;
export type RecordedStep = z.infer<typeof RecordedStepSchema>;
export type RecorderState = z.infer<typeof RecorderStateSchema>;
export type RecorderStatus = z.infer<typeof RecorderStatusSchema>;
