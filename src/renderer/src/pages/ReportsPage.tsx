import { useCallback, useEffect, useMemo, useState } from 'react';
import { RUN_STATUS_LABELS, type RunDetail, type RunStatus, type RunSummary } from '../../../shared/run';
import { call, messageOf } from '../api';
import { formatDateTime, formatDuration, RUN_TONE, RunView } from '../components/RunView';
import { Alert, Badge } from '../components/ui';
import { useRunnerStatus } from '../hooks/useRunnerStatus';

export interface ReportsPageProps {
  selectedId: string | null;
  onSelect(id: string | null): void;
  onOpenScenario(id: string): void;
}

type Filter = 'all' | 'failed' | 'passed';

export function ReportsPage({ selectedId, onSelect, onOpenScenario }: ReportsPageProps) {
  const [list, setList] = useState<RunSummary[]>([]);
  const [detail, setDetail] = useState<RunDetail | null>(null);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [error, setError] = useState<string | null>(null);
  const runner = useRunnerStatus();

  const refresh = useCallback(async () => {
    try {
      setList(await call('runs:list'));
    } catch (e) {
      setError(messageOf(e));
    }
  }, []);

  // Lista odświeżana także po zakończeniu przebiegu.
  const lastRunKey = `${runner.run?.id ?? ''}:${runner.run?.status ?? ''}`;
  useEffect(() => {
    void refresh();
  }, [refresh, lastRunKey]);

  useEffect(() => {
    if (!selectedId) {
      setDetail(null);
      return;
    }
    let active = true;
    call('runs:get', { id: selectedId })
      .then((d) => {
        if (active) setDetail(d);
      })
      .catch((e: unknown) => {
        if (active) {
          setDetail(null);
          setError(messageOf(e));
        }
      });
    return () => {
      active = false;
    };
  }, [selectedId, lastRunKey]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const matchesFilter = (s: RunStatus) => filter === 'all' || (filter === 'passed' ? s === 'passed' : s !== 'passed' && s !== 'running');
    return list.filter((r) => matchesFilter(r.status) && (!q || r.scenarioName.toLowerCase().includes(q)));
  }, [list, query, filter]);

  const live = runner.run && runner.state !== 'idle' && runner.run.id === selectedId ? runner : null;
  const shown = live?.run ?? detail;

  const remove = async (id: string) => {
    try {
      const { deleted } = await call('runs:delete', { id });
      if (deleted) {
        onSelect(null);
        await refresh();
      }
    } catch (e) {
      setError(messageOf(e));
    }
  };

  const openFolder = async (id: string) => {
    try {
      const { opened } = await call('runs:openFolder', { id });
      if (!opened) setError('Ten przebieg nie ma zapisanych plików (zrzuty ekranu powstają tylko przy błędach).');
    } catch (e) {
      setError(messageOf(e));
    }
  };

  return (
    <div className="split">
      <aside className="list-pane">
        <div className="list-tools">
          <input className="input" placeholder="Szukaj po nazwie scenariusza…" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Szukaj raportu" />
          <div className="segmented" role="group" aria-label="Filtr wyników">
            {(['all', 'failed', 'passed'] as const).map((f) => (
              <button key={f} type="button" className={filter === f ? 'active' : ''} onClick={() => setFilter(f)}>
                {f === 'all' ? 'Wszystkie' : f === 'failed' ? 'Niezaliczone' : 'Zaliczone'}
              </button>
            ))}
          </div>
        </div>
        <ul className="scenario-list">
          {filtered.map((r) => (
            <li key={r.id}>
              <button type="button" className={`scenario-item${r.id === selectedId ? ' active' : ''}`} onClick={() => onSelect(r.id)}>
                <span className="report-item-head">
                  <span className="scenario-name">{r.scenarioName}</span>
                  <Badge tone={RUN_TONE[r.status]}>{RUN_STATUS_LABELS[r.status]}</Badge>
                </span>
                <span className="scenario-meta">
                  {formatDateTime(r.startedAt)} · {formatDuration(r.durationMs)}
                  {r.failedStep !== null ? ` · błąd w kroku ${r.failedStep + 1}` : ''}
                </span>
              </button>
            </li>
          ))}
          {filtered.length === 0 ? (
            <li className="hint pad">{list.length ? 'Brak wyników.' : 'Brak raportów. Odtwórz scenariusz przyciskiem ▶ Odtwórz.'}</li>
          ) : null}
        </ul>
      </aside>

      <section className="detail-pane">
        {error ? (
          <Alert tone="error" onClose={() => setError(null)}>
            {error}
          </Alert>
        ) : null}
        {shown ? (
          <RunView
            run={shown}
            currentIndex={live?.currentIndex ?? null}
            liveLabel={live ? (live.state === 'stopping' ? 'Zatrzymywanie…' : 'W toku') : null}
            full
            actions={
              <div className="row">
                {shown.scenarioId ? (
                  <button type="button" className="btn btn-small" onClick={() => onOpenScenario(shown.scenarioId!)}>
                    Otwórz scenariusz
                  </button>
                ) : null}
                <button type="button" className="btn btn-small" onClick={() => void openFolder(shown.id)} disabled={!!live}>
                  Pokaż pliki
                </button>
                <button type="button" className="btn btn-small btn-danger" onClick={() => void remove(shown.id)} disabled={!!live}>
                  Usuń
                </button>
              </div>
            }
          />
        ) : (
          <div className="empty-state">
            <h2>Raporty z odtwarzania</h2>
            <p>Wybierz przebieg z listy, aby zobaczyć wynik każdego kroku, komunikaty błędów i zrzuty ekranu.</p>
          </div>
        )}
      </section>
    </div>
  );
}
