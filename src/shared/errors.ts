export const ERROR_CODES = [
  'VALIDATION',
  'FORBIDDEN',
  'INVALID_URL',
  'BROWSER_NOT_RUNNING',
  'BROWSER_LAUNCH_FAILED',
  'NAVIGATION_FAILED',
  'CONFIG_DIR_INVALID',
  'PROFILE_CLEAR_FAILED',
  'NOT_FOUND',
  'CONFLICT',
  'SCENARIO_INVALID',
  'PROJECT_INVALID',
  'RECORDER_BUSY',
  'RUNNER_BUSY',
  'PICKER_CANCELLED',
  'IMPORT_FAILED',
  'EXPORT_FAILED',
  'SECRET_MISSING',
  'INTERNAL',
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];

/**
 * Błąd domenowy z kodem. Komunikat jest przeznaczony dla użytkownika
 * (po polsku), kod – dla logiki i testów.
 */
export interface AppErrorIssue {
  path: (string | number)[];
  stepIndex: number | null;
  message: string;
}

export class AppError extends Error {
  readonly code: ErrorCode;
  /** Szczegóły walidacji (np. błędy kroków scenariusza). */
  readonly issues: AppErrorIssue[] | undefined;

  constructor(code: ErrorCode, message: string, options?: { cause?: unknown; issues?: AppErrorIssue[] }) {
    super(message, options);
    this.name = 'AppError';
    this.code = code;
    this.issues = options?.issues;
  }
}

/** Pierwsza linia komunikatu błędu – Playwright dokleja długie logi wywołań. */
export function firstLine(message: string): string {
  const line = message.split('\n').find((l) => l.trim().length > 0) ?? message;
  return line.trim();
}

export function errorMessage(error: unknown): string {
  if (error instanceof Error) return firstLine(error.message);
  return String(error);
}
