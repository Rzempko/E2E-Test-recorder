import type { EventChannel, InvokeChannel } from '../../shared/ipc.channels';
import {
  eventContract,
  type IpcEventPayload,
  type IpcRequest,
  type IpcResponse,
  type IpcResult,
} from '../../shared/ipc.schema';
import type { ErrorCode } from '../../shared/errors';
import type { ValidationIssue } from '../../shared/validation';

interface PreloadApi {
  invoke(channel: string, payload?: unknown): Promise<unknown>;
  on(channel: string, listener: (payload: unknown) => void): () => void;
}

declare global {
  interface Window {
    api: PreloadApi;
  }
}

export class ApiError extends Error {
  readonly code: ErrorCode;
  readonly issues: ValidationIssue[] | undefined;

  constructor(code: ErrorCode, message: string, issues?: ValidationIssue[]) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
    this.issues = issues;
  }
}

type Args<C extends InvokeChannel> = undefined extends IpcRequest<C> ? [request?: IpcRequest<C>] : [request: IpcRequest<C>];

/** Typowane wywołanie kanału IPC. Rzuca ApiError z komunikatem dla użytkownika. */
export async function call<C extends InvokeChannel>(channel: C, ...args: Args<C>): Promise<IpcResponse<C>> {
  const result = (await window.api.invoke(channel, args[0])) as IpcResult<IpcResponse<C>>;
  if (!result.ok) throw new ApiError(result.error.code, result.error.message, result.error.issues);
  return result.data;
}

/** Subskrypcja zdarzeń z procesu main; payload walidowany schematem. */
export function subscribe<E extends EventChannel>(channel: E, listener: (payload: IpcEventPayload<E>) => void): () => void {
  return window.api.on(channel, (payload) => {
    const parsed = eventContract[channel].safeParse(payload);
    if (parsed.success) listener(parsed.data as IpcEventPayload<E>);
    else console.error(`Niepoprawne zdarzenie ${channel}`, parsed.error);
  });
}

export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
