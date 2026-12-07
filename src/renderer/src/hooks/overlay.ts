import { useEffect, useSyncExternalStore } from 'react';

/**
 * Przeglądarka osadzona to natywny widok rysowany NAD stroną panelu – żaden
 * element HTML (okno dialogowe, menu) nie może go przykryć. Gdy otwarte jest
 * okno dialogowe, widok przeglądarki jest chowany.
 */
let count = 0;
const listeners = new Set<() => void>();

function notify() {
  for (const l of listeners) l();
}

export function useOverlayOpen(): boolean {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => count > 0,
  );
}

/** Rejestruje nakładkę na czas życia komponentu. */
export function useOverlay(active = true): void {
  useEffect(() => {
    if (!active) return;
    count++;
    notify();
    return () => {
      count--;
      notify();
    };
  }, [active]);
}
