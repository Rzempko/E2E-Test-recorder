import { useMemo, useState } from 'react';
import type { ImportAction, ImportItem, ImportPreview, ImportResult } from '../../../shared/pack';
import type { Scenario } from '../../../shared/scenario.schema';
import { stepsLabel } from '../../../shared/plural';
import { call, messageOf } from '../api';
import { Alert, Badge, Modal, type Tone } from './ui';

export interface ImportDialogProps {
  preview: ImportPreview;
  secrets: string[];
  /** Projekt ma przypisane środowisko (adresy względne zadziałają). */
  hasEnvironment: boolean;
  onClose(): void;
  onImported(result: ImportResult, scenarios: Scenario[]): void;
}

const STATUS: Record<ImportItem['status'], { label: string; tone: Tone }> = {
  ready: { label: 'Nowy', tone: 'ok' },
  conflict: { label: 'Już istnieje', tone: 'warn' },
  invalid: { label: 'Błędny', tone: 'error' },
};

const ACTION_LABELS: Record<ImportAction, string> = {
  import: 'Importuj',
  skip: 'Pomiń',
  copy: 'Importuj jako kopię (nowe ID)',
  replace: 'Zastąp istniejący',
};

function actionsFor(item: ImportItem): ImportAction[] {
  switch (item.status) {
    case 'ready':
      return ['import', 'skip'];
    case 'conflict':
      return ['skip', 'copy', 'replace'];
    case 'invalid':
      return ['skip'];
  }
}

/** Podgląd importu do otwartego projektu: decyzja dla każdego scenariusza, zatwierdzenie. */
export function ImportDialog({ preview, secrets, hasEnvironment, onClose, onImported }: ImportDialogProps) {
  const [actions, setActions] = useState<Record<string, ImportAction>>(() =>
    Object.fromEntries(preview.items.map((i) => [i.key, i.defaultAction])),
  );
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const chosen = preview.items.filter((i) => actions[i.key] !== 'skip');
  const needsEnvironment = chosen.some((i) => i.usesRelativeUrls) && !hasEnvironment;
  const missingSecrets = useMemo(() => {
    const needed = new Set(chosen.flatMap((i) => i.secrets));
    return [...needed].filter((n) => !secrets.includes(n)).sort();
  }, [chosen, secrets]);

  const cancel = () => {
    void call('import:cancel', { token: preview.token }).catch(() => undefined);
    onClose();
  };

  const commit = async () => {
    setBusy(true);
    setError(null);
    try {
      const { cancelled, result, scenarios } = await call('import:commit', {
        token: preview.token,
        items: preview.items.map((i) => ({ key: i.key, action: actions[i.key] ?? 'skip' })),
        environmentId: null,
      });
      if (!cancelled && result) onImported(result, scenarios);
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title={`Import: ${preview.fileName}`}
      wide
      onClose={cancel}
      footer={
        <>
          <span className="hint spacer">Scenariusze trafią do otwartego projektu (w całości albo wcale). Zmianę można cofnąć; na dysk trafi przy zapisie projektu.</span>
          <button type="button" className="btn" onClick={cancel}>
            Anuluj
          </button>
          <button type="button" className="btn btn-primary" disabled={busy || chosen.length === 0} onClick={() => void commit()}>
            Importuj ({chosen.length})
          </button>
        </>
      }
    >
      <p className="hint">
        {preview.kind === 'pack' ? 'Paczka scenariuszy' : 'Pojedynczy scenariusz'}
        {preview.exportedAt ? ` · wyeksportowano ${new Date(preview.exportedAt).toLocaleString('pl-PL')}` : ''}
        {preview.appVersion ? ` · Test Recorder ${preview.appVersion}` : ''}
      </p>
      {preview.warnings.map((w, i) => (
        <Alert key={i} tone="warn">
          {w}
        </Alert>
      ))}

      <table className="import-table">
        <thead>
          <tr>
            <th>Scenariusz</th>
            <th>Stan</th>
            <th>Decyzja</th>
          </tr>
        </thead>
        <tbody>
          {preview.items.map((item) => (
            <tr key={item.key} className={item.status === 'invalid' ? 'invalid' : undefined} data-import-status={item.status}>
              <td>
                <strong>{item.name}</strong>
                <div className="hint">
                  {item.status !== 'invalid' ? stepsLabel(item.stepCount) : item.source}
                  {item.id ? <span className="mono"> · {item.id}</span> : null}
                  {item.secrets.length ? ` · sekrety: ${item.secrets.join(', ')}` : ''}
                </div>
                {item.message ? <div className={item.status === 'invalid' ? 'run-error' : 'hint'}>{item.message}</div> : null}
                {item.issues.length ? (
                  <ul className="issue-list">
                    {item.issues.slice(0, 5).map((issue, i) => (
                      <li key={i}>{issue.message}</li>
                    ))}
                    {item.issues.length > 5 ? <li>… i {item.issues.length - 5} więcej</li> : null}
                  </ul>
                ) : null}
              </td>
              <td>
                <Badge tone={STATUS[item.status].tone}>{STATUS[item.status].label}</Badge>
              </td>
              <td>
                <select
                  className="input"
                  aria-label={`Decyzja: ${item.name}`}
                  value={actions[item.key]}
                  disabled={item.status === 'invalid'}
                  onChange={(e) => setActions((prev) => ({ ...prev, [item.key]: e.target.value as ImportAction }))}
                >
                  {actionsFor(item).map((a) => (
                    <option key={a} value={a}>
                      {ACTION_LABELS[a]}
                    </option>
                  ))}
                </select>
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      {needsEnvironment ? (
        <Alert tone="info">
          Importowane scenariusze używają adresów względnych. Przypisz projektowi środowisko (właściwości projektu albo lista „Środowisko” na
          pasku narzędzi).
        </Alert>
      ) : null}
      {missingSecrets.length ? (
        <Alert tone="warn">
          Na tym komputerze brakuje sekretów: <span className="mono">{missingSecrets.join(', ')}</span>. Ustaw je w Ustawieniach → Sekrety przed
          odtworzeniem.
        </Alert>
      ) : null}
      {preview.items.some((i) => actions[i.key] === 'replace') ? (
        <Alert tone="warn">Zastąpienie nadpisze treść istniejących scenariuszy – zostaniesz poproszony o potwierdzenie.</Alert>
      ) : null}
      {error ? <Alert tone="error">{error}</Alert> : null}
    </Modal>
  );
}
