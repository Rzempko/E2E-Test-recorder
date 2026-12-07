import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import { isEventChannel, isInvokeChannel } from '../shared/ipc.channels';

/**
 * Jedyny most między rendererem a procesem main.
 * Renderer nie ma dostępu do Node, Electrona ani Playwrighta – wyłącznie
 * do dwóch funkcji ograniczonych do whitelisty kanałów.
 * Pełna walidacja danych odbywa się w procesie main (IpcHandlers).
 */
const api = {
  invoke(channel: string, payload?: unknown): Promise<unknown> {
    if (!isInvokeChannel(channel)) {
      return Promise.reject(new Error(`Niedozwolony kanał IPC: ${channel}`));
    }
    return ipcRenderer.invoke(channel, payload);
  },
  on(channel: string, listener: (payload: unknown) => void): () => void {
    if (!isEventChannel(channel)) {
      throw new Error(`Niedozwolony kanał zdarzeń: ${channel}`);
    }
    const wrapped = (_event: IpcRendererEvent, payload: unknown) => listener(payload);
    ipcRenderer.on(channel, wrapped);
    return () => {
      ipcRenderer.removeListener(channel, wrapped);
    };
  },
};

contextBridge.exposeInMainWorld('api', api);
