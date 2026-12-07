import type { BrowserStatus } from '../../../shared/types';
import { call } from '../api';

function tabLabel(title: string, url: string): string {
  if (title && title !== url) return title;
  if (!url || url === 'about:blank') return 'Nowa karta';
  try {
    return new URL(url).host || url;
  } catch {
    return url;
  }
}

/** Karty przeglądarki osadzonej (karta główna i okna otwarte przez stronę). */
export function TabStrip({ status, onError }: { status: BrowserStatus; onError(message: string): void }) {
  return (
    <div className="tab-strip" role="tablist" aria-label="Karty przeglądarki">
      {status.tabs.map((t) => (
        <div key={t.id} className={`tab${t.active ? ' active' : ''}`} role="tab" aria-selected={t.active} title={t.url}>
          <button
            type="button"
            className="tab-label"
            onClick={() => void call('browser:activateTab', { id: t.id }).catch((e: unknown) => onError(String(e)))}
          >
            {t.loading ? <span className="tab-spinner" aria-label="Wczytywanie" /> : null}
            {tabLabel(t.title, t.url)}
          </button>
          {status.tabs.length > 1 ? (
            <button
              type="button"
              className="tab-close"
              aria-label="Zamknij kartę"
              onClick={() => void call('browser:closeTab', { id: t.id }).catch((e: unknown) => onError(e instanceof Error ? e.message : String(e)))}
            >
              ×
            </button>
          ) : null}
        </div>
      ))}
    </div>
  );
}
