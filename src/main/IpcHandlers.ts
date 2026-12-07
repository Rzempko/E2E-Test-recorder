import type { IpcMain } from 'electron';
import { z } from 'zod';
import { AppError, errorMessage } from '../shared/errors';
import { INVOKE_CHANNELS, isInvokeChannel, type InvokeChannel } from '../shared/ipc.channels';
import { ipcContract, type IpcRequest, type IpcResponse, type IpcResult } from '../shared/ipc.schema';

/**
 * Warstwa IPC: każde wywołanie z renderera przechodzi przez
 *  1) whitelistę kanałów,
 *  2) kontrolę nadawcy (tylko okno aplikacji),
 *  3) walidację żądania schematem Zod,
 *  4) walidację odpowiedzi (ochrona przed wyciekiem nieoczekiwanych danych),
 * a błędy są zamieniane na kopertę { ok: false, error } – Electron gubi
 * własne pola błędów przy przekazywaniu wyjątków przez invoke.
 */

export type IpcHandlerMap = {
  [C in InvokeChannel]: (request: IpcRequest<C>) => Promise<IpcResponse<C>>;
};

export interface SenderInfo {
  webContentsId: number;
  url: string;
}

export type SenderGuard = (sender: SenderInfo) => boolean;

export type IpcDispatcher = (channel: string, payload: unknown, sender: SenderInfo) => Promise<IpcResult<unknown>>;

function formatZodError(error: z.ZodError): string {
  return error.issues
    .map((issue) => (issue.path.length > 0 ? `${issue.path.join('.')}: ${issue.message}` : issue.message))
    .join('; ');
}

export function createIpcDispatcher(
  handlers: IpcHandlerMap,
  isTrustedSender: SenderGuard,
  log: (message: string) => void = () => undefined,
): IpcDispatcher {
  return async (channel, payload, sender) => {
    if (!isInvokeChannel(channel)) {
      log(`IPC: odrzucono nieznany kanał ${String(channel)}`);
      return { ok: false, error: { code: 'FORBIDDEN', message: 'Nieznany kanał IPC.' } };
    }
    if (!isTrustedSender(sender)) {
      log(`IPC: odrzucono wywołanie ${channel} od niezaufanego nadawcy ${sender.url}`);
      return { ok: false, error: { code: 'FORBIDDEN', message: 'Niedozwolony nadawca.' } };
    }
    const contract = ipcContract[channel];
    const parsed = contract.request.safeParse(payload);
    if (!parsed.success) {
      return {
        ok: false,
        error: { code: 'VALIDATION', message: `Niepoprawne dane (${channel}): ${formatZodError(parsed.error)}` },
      };
    }
    try {
      const handler = handlers[channel] as (req: unknown) => Promise<unknown>;
      const result = await handler(parsed.data);
      const checked = contract.response.safeParse(result);
      if (!checked.success) {
        log(`IPC: niepoprawna odpowiedź ${channel}: ${formatZodError(checked.error)}`);
        return { ok: false, error: { code: 'INTERNAL', message: 'Wewnętrzny błąd aplikacji (niepoprawna odpowiedź).' } };
      }
      return { ok: true, data: checked.data };
    } catch (error) {
      if (error instanceof AppError) {
        return {
          ok: false,
          error: { code: error.code, message: error.message, ...(error.issues ? { issues: error.issues } : {}) },
        };
      }
      log(`IPC: błąd ${channel}: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
      return { ok: false, error: { code: 'INTERNAL', message: errorMessage(error) } };
    }
  };
}

export function registerIpcHandlers(ipcMain: IpcMain, dispatch: IpcDispatcher): () => void {
  for (const channel of INVOKE_CHANNELS) {
    ipcMain.handle(channel, (event, payload: unknown) =>
      dispatch(channel, payload, {
        webContentsId: event.sender.id,
        url: event.senderFrame?.url ?? '',
      }),
    );
  }
  return () => {
    for (const channel of INVOKE_CHANNELS) ipcMain.removeHandler(channel);
  };
}
