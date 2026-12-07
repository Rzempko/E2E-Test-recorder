import { describe, expect, it, vi } from 'vitest';
import { createIpcDispatcher, type IpcHandlerMap, type SenderInfo } from '../../src/main/IpcHandlers';
import { AppError } from '../../src/shared/errors';
import { INVOKE_CHANNELS } from '../../src/shared/ipc.channels';
import type { BrowserStatus } from '../../src/shared/types';

const status: BrowserStatus = { state: 'running', activeUrl: 'https://x/', activeTitle: 'X', pageCount: 1, error: null, tabs: [], canGoBack: false, canGoForward: false };

function handlers(overrides: Partial<IpcHandlerMap> = {}): IpcHandlerMap {
  const notUsed = async () => {
    throw new Error('nie powinien zostać wywołany');
  };
  const all = Object.fromEntries(INVOKE_CHANNELS.map((c) => [c, notUsed])) as unknown as IpcHandlerMap;
  return {
    ...all,
    'browser:launch': async () => status,
    'browser:close': async () => status,
    'browser:navigate': async () => status,
    'browser:getStatus': async () => status,
    ...overrides,
  };
}

const trusted: SenderInfo = { webContentsId: 1, url: 'app://index.html' };
const guard = (s: SenderInfo) => s.webContentsId === 1;

describe('IPC dispatcher', () => {
  it('przekazuje poprawne żądanie i zwraca kopertę ok', async () => {
    const navigate = vi.fn(async () => status);
    const dispatch = createIpcDispatcher(handlers({ 'browser:navigate': navigate }), guard);
    const result = await dispatch('browser:navigate', { url: ' https://example.com ' }, trusted);
    expect(result).toEqual({ ok: true, data: status });
    expect(navigate).toHaveBeenCalledWith({ url: 'https://example.com' });
  });

  it('odrzuca nieznany kanał', async () => {
    const dispatch = createIpcDispatcher(handlers(), guard);
    const result = await dispatch('fs:readFile', { path: '/etc/passwd' }, trusted);
    expect(result).toMatchObject({ ok: false, error: { code: 'FORBIDDEN' } });
  });

  it('odrzuca niezaufanego nadawcę', async () => {
    const navigate = vi.fn(async () => status);
    const dispatch = createIpcDispatcher(handlers({ 'browser:navigate': navigate }), guard);
    const result = await dispatch('browser:navigate', { url: 'https://example.com' }, { webContentsId: 99, url: 'https://evil' });
    expect(result).toMatchObject({ ok: false, error: { code: 'FORBIDDEN' } });
    expect(navigate).not.toHaveBeenCalled();
  });

  it.each([
    ['zły typ', { url: 42 }],
    ['brak pola', {}],
    ['dodatkowe pole', { url: 'https://example.com', extra: true }],
    ['pusty adres', { url: '   ' }],
    ['za długi adres', { url: `https://example.com/${'a'.repeat(3000)}` }],
    ['nie obiekt', 'https://example.com'],
  ])('waliduje payload: %s', async (_name, payload) => {
    const navigate = vi.fn(async () => status);
    const dispatch = createIpcDispatcher(handlers({ 'browser:navigate': navigate }), guard);
    const result = await dispatch('browser:navigate', payload, trusted);
    expect(result).toMatchObject({ ok: false, error: { code: 'VALIDATION' } });
    expect(navigate).not.toHaveBeenCalled();
  });

  it('odrzuca payload dla kanału bez argumentów', async () => {
    const dispatch = createIpcDispatcher(handlers(), guard);
    const result = await dispatch('browser:launch', { anything: 1 }, trusted);
    expect(result).toMatchObject({ ok: false, error: { code: 'VALIDATION' } });
  });

  it('mapuje AppError na kod i komunikat', async () => {
    const dispatch = createIpcDispatcher(
      handlers({
        'browser:navigate': async () => {
          throw new AppError('NAVIGATION_FAILED', 'Nie udało się otworzyć strony');
        },
      }),
      guard,
    );
    const result = await dispatch('browser:navigate', { url: 'https://example.com' }, trusted);
    expect(result).toEqual({ ok: false, error: { code: 'NAVIGATION_FAILED', message: 'Nie udało się otworzyć strony' } });
  });

  it('nieoczekiwany wyjątek → INTERNAL (pierwsza linia komunikatu)', async () => {
    const log = vi.fn();
    const dispatch = createIpcDispatcher(
      handlers({
        'browser:launch': async () => {
          throw new Error('boom\nszczegóły stosu');
        },
      }),
      guard,
      log,
    );
    const result = await dispatch('browser:launch', undefined, trusted);
    expect(result).toEqual({ ok: false, error: { code: 'INTERNAL', message: 'boom' } });
    expect(log).toHaveBeenCalled();
  });

  it('niepoprawna odpowiedź handlera → INTERNAL', async () => {
    const dispatch = createIpcDispatcher(
      handlers({ 'browser:getStatus': async () => ({ state: 'flying' }) as unknown as BrowserStatus }),
      guard,
    );
    const result = await dispatch('browser:getStatus', undefined, trusted);
    expect(result).toMatchObject({ ok: false, error: { code: 'INTERNAL' } });
  });
});
