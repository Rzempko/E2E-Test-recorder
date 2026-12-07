import { useEffect, useState, type ReactNode } from 'react';
import { RUN_STATUS_LABELS, STEP_STATUS_LABELS, type RunDetail, type RunStatus, type StepResult } from '../../../shared/run';
import { STEP_TYPE_LABELS } from '../../../shared/describe';
import { plural, stepsLabel } from '../../../shared/plural';
import type { StepType } from '../../../shared/scenario.schema';
import { call, messageOf } from '../api';
import { Alert, Badge, type Tone } from './ui';

/** Widok przebiegu – na żywo (podczas odtwarzania) i w raporcie. */

export const RUN_TONE: Record<RunStatus, Tone> = {
  running: 'busy',
  passed: 'ok',
  failed: 'error',
  aborted: 'warn',
  error: 'error',
};

const STEP_ICON: Record<StepResult['status'], string> = {
  pending: '○',
  running: '',
  passed: '✓',
  failed: '✕',
  skipped: '↷',
  notRun: '–',
};

export function formatDuration(ms: number | null): string {
  if (ms === null) return '—';
  if (ms < 1000) return `${ms} ms`;
  const s = ms / 1000;
  if (s < 60) return `${s.toFixed(1).replace('.', ',')} s`;
  return `${Math.floor(s / 60)} min ${Math.round(s % 60)} s`;
}

export function formatDateTime(iso: string): string {
  return new Date(iso).toLocaleString('pl-PL', { dateStyle: 'short', timeStyle: 'medium' });
}

export function Screenshot({ runId, file }: { runId: string; file: string }) {
  const [src, setSrc] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [zoom, setZoom] = useState(false);

  useEffect(() => {
    let active = true;
    setSrc(null);
    setError(null);
    call('runs:screenshot', { id: runId, file })
      .then((r) => {
        if (active) setSrc(r.dataUrl);
      })
      .catch((e: unknown) => {
        if (active) setError(messageOf(e));
      });
    return () => {
      active = false;
    };
  }, [runId, file]);

  if (error) return <div className="inline-msg inline-warn">{error}</div>;
  if (!src) return <div className="hint">Wczytywanie zrzutu ekranu…</div>;
  return (
    <>
      <button type="button" className="screenshot-thumb" onClick={() => setZoom(true)} title="Powiększ">
        <img src={src} alt={`Zrzut ekranu – ${file}`} />
      </button>
      {zoom ? (
        <div className="lightbox" role="dialog" aria-label="Zrzut ekranu" onClick={() => setZoom(false)}>
          <img src={src} alt={`Zrzut ekranu – ${file}`} />
        </div>
      ) : null}
    </>
  );
}

export interface RunViewProps {
  run: RunDetail;
  /** Indeks kroku w toku (widok na żywo). */
  currentIndex?: number | null;
  /** Stan na żywo: „W toku”/„Zatrzymywanie…”. */
  liveLabel?: string | null;
  actions?: ReactNode;
  /** Pokaż pełne szczegóły (raport) – logi konsoli. */
  full?: boolean;
}

export function RunView({ run, currentIndex, liveLabel, actions, full }: RunViewProps) {
  const done = run.steps.filter((s) => s.status === 'passed' || s.status === 'failed' || s.status === 'skipped').length;
  const total = run.steps.length || run.stepCount;
  const warnings = run.steps.reduce((n, s) => n + s.warnings.length + (s.children ?? []).reduce((m, c) => m + c.warnings.length, 0), 0);
  const errors = run.console.filter((c) => c.type !== 'warning');

  return (
    <div className="run-view" data-run-status={run.status}>
      <div className="run-head">
        <Badge tone={RUN_TONE[run.status]}>{liveLabel ?? RUN_STATUS_LABELS[run.status]}</Badge>
        <strong className="run-title">{run.scenarioName}</strong>
        <span className="muted run-meta">
          {formatDateTime(run.startedAt)} · {run.status === 'running' ? `${done}/${stepsLabel(total)}` : formatDuration(run.durationMs)}
          {run.environmentName ? ` · ${run.environmentName}` : ''}
          {run.baseUrl ? <span className="mono"> ({run.baseUrl})</span> : null}
        </span>
        <span className="spacer" />
        {actions}
      </div>

      {run.status === 'running' ? (
        <div className="progress" aria-label="Postęp">
          <div className="progress-bar" style={{ width: `${total ? Math.round((done / total) * 100) : 0}%` }} />
        </div>
      ) : null}

      {run.error && run.status !== 'failed' ? (
        <Alert tone={run.status === 'aborted' ? 'warn' : 'error'}>
          <span className="pre-line">{run.error}</span>
        </Alert>
      ) : null}
      {warnings > 0 && run.status !== 'running' ? (
        <Alert tone="warn">
          Przebieg wymagał selektorów zapasowych ({warnings}). Zaktualizuj selektory w edytorze, zanim główne przestaną działać całkowicie.
        </Alert>
      ) : null}

      <ol className="run-steps">
        {run.steps.map((s) => {
          const live = currentIndex === s.index && s.status === 'running';
          return (
            <li key={s.index} className={`run-step run-step-${s.status}${live ? ' run-step-live' : ''}`} data-step-status={s.status}>
              <span className={`run-icon run-icon-${s.status}`} title={STEP_STATUS_LABELS[s.status]} aria-label={STEP_STATUS_LABELS[s.status]}>
                {STEP_ICON[s.status]}
              </span>
              <span className="step-no">{s.index + 1}</span>
              <div className="step-body">
                <span className="step-text">
                  {s.description}
                  <span className="tag tag-muted">{STEP_TYPE_LABELS[s.type as StepType] ?? s.type}</span>
                </span>
                {s.message ? <span className={s.status === 'failed' ? 'run-error' : 'hint'}>{s.message}</span> : null}
                {s.warnings.map((w, i) => (
                  <span key={i} className="step-warning">
                    ⚠ {w}
                  </span>
                ))}
                {s.children?.length ? (
                  <details className="run-children" open={s.status === 'failed' || live}>
                    <summary>
                      Kroki scenariusza ({s.children.filter((c) => c.status === 'passed').length}/{s.children.length})
                    </summary>
                    <ol className="run-steps run-steps-nested">
                      {s.children.map((c) => (
                        <li
                          key={c.path}
                          className={`run-step run-step-${c.status}${c.status === 'running' ? ' run-step-live' : ''}`}
                          data-step-status={c.status}
                          style={{ marginLeft: `${(c.depth - 1) * 16}px` }}
                        >
                          <span className={`run-icon run-icon-${c.status}`} title={STEP_STATUS_LABELS[c.status]} aria-label={STEP_STATUS_LABELS[c.status]}>
                            {STEP_ICON[c.status]}
                          </span>
                          <span className="step-no">{c.path}</span>
                          <div className="step-body">
                            <span className="step-text">{c.description}</span>
                            {c.message ? <span className={c.status === 'failed' ? 'run-error' : 'hint'}>{c.message}</span> : null}
                            {c.warnings.map((w, i) => (
                              <span key={i} className="step-warning">
                                ⚠ {w}
                              </span>
                            ))}
                          </div>
                          <span className="muted run-duration">{c.durationMs !== null ? formatDuration(c.durationMs) : ''}</span>
                        </li>
                      ))}
                    </ol>
                  </details>
                ) : null}
                {s.screenshot ? <Screenshot runId={run.id} file={s.screenshot} /> : null}
              </div>
              <span className="muted run-duration">{s.durationMs !== null ? formatDuration(s.durationMs) : ''}</span>
            </li>
          );
        })}
      </ol>

      {full && run.console.length > 0 ? (
        <details className="console-log" open={errors.length > 0 && run.status !== 'passed'}>
          <summary>
            Konsola przeglądarki: {run.console.length} {plural(run.console.length, 'wpis', 'wpisy', 'wpisów')} (błędy: {errors.length})
          </summary>
          <ul>
            {run.console.map((c, i) => (
              <li key={i} className={`console-${c.type}`}>
                <span className="mono muted">{new Date(c.at).toLocaleTimeString('pl-PL')}</span>{' '}
                <span className="tag tag-muted">{c.page}</span> <span className="mono console-text">{c.text}</span>
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </div>
  );
}
