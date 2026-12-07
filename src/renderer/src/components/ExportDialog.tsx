import { useEffect, useState } from 'react';
import type { Scenario } from '../../../shared/scenario.schema';
import { stepsLabel } from '../../../shared/plural';
import { scenarioDependencies } from '../../../shared/scenarioRefs';
import { call, messageOf } from '../api';
import { Alert, Modal } from './ui';

export interface ExportDialogProps {
  scenarios: Scenario[];
  /** Scenariusze zaznaczone na starcie. */
  initial: string[];
  onClose(): void;
}

/**
 * Eksport: jeden scenariusz → .trscenario albo paczka; wiele → .trpack.
 * Przed zapisem pokazujemy ostrzeżenia (adresy bezwzględne, wartości wyglądające na tokeny).
 */
export function ExportDialog({ scenarios, initial, onClose }: ExportDialogProps) {
  const [selected, setSelected] = useState<Set<string>>(new Set(initial));
  const [format, setFormat] = useState<'scenario' | 'pack'>(initial.length === 1 ? 'scenario' : 'pack');
  const [warnings, setWarnings] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [savedTo, setSavedTo] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const chosen = scenarios.filter((s) => selected.has(s.id));
  const ids = chosen.map((s) => s.id);
  const effectiveFormat = ids.length > 1 ? 'pack' : format;
  // Scenariusze wykonywane krokiem „Wykonaj scenariusz”, których nie zaznaczono.
  const missingDeps = scenarioDependencies(ids, scenarios).scenarios.filter((s) => !selected.has(s.id));
  const addDeps = () => {
    setSelected((prev) => new Set([...prev, ...missingDeps.map((s) => s.id)]));
    setFormat('pack');
  };

  useEffect(() => {
    if (ids.length === 0) {
      setWarnings([]);
      return;
    }
    let active = true;
    call('export:check', { scenarios: chosen })
      .then((r) => {
        if (active) setWarnings(r.warnings);
      })
      .catch((e: unknown) => {
        if (active) setError(messageOf(e));
      });
    return () => {
      active = false;
    };
  }, [ids.join(',')]);

  const toggle = (id: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const fileName = effectiveFormat === 'scenario' && chosen.length === 1 ? chosen[0]!.name : '';
      const { path } = await call('export:save', { scenarios: chosen, format: effectiveFormat, fileName });
      if (path) setSavedTo(path);
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title="Eksport scenariuszy"
      onClose={onClose}
      footer={
        <>
          <span className="hint spacer">
            Eksportowane są tylko scenariusze. Środowiska, sekrety, cookies i sesja przeglądarki pozostają na tym komputerze.
          </span>
          <button type="button" className="btn" onClick={onClose}>
            {savedTo ? 'Zamknij' : 'Anuluj'}
          </button>
          <button type="button" className="btn btn-primary" disabled={ids.length === 0 || busy} onClick={() => void save()}>
            {effectiveFormat === 'scenario' ? 'Zapisz plik .trscenario…' : `Zapisz paczkę .trpack (${ids.length})…`}
          </button>
        </>
      }
    >
      <div className="row">
        <button type="button" className="link-btn" onClick={() => setSelected(new Set(scenarios.map((s) => s.id)))}>
          Zaznacz wszystkie
        </button>
        <button type="button" className="link-btn" onClick={() => setSelected(new Set())}>
          Odznacz wszystkie
        </button>
        <span className="spacer" />
        <span className="hint">Zaznaczono: {ids.length}</span>
      </div>
      <ul className="check-list" aria-label="Scenariusze do eksportu">
        {scenarios.map((s) => (
          <li key={s.id}>
            <label className="checkbox">
              <input type="checkbox" checked={selected.has(s.id)} onChange={() => toggle(s.id)} />
              {s.name} <span className="muted">· {stepsLabel(s.steps.length)}</span>
            </label>
          </li>
        ))}
      </ul>
      {ids.length === 1 ? (
        <div className="radio-row" role="radiogroup" aria-label="Format pliku">
          <label className="checkbox">
            <input type="radio" name="format" checked={format === 'scenario'} onChange={() => setFormat('scenario')} />
            Pojedynczy scenariusz (.trscenario)
          </label>
          <label className="checkbox">
            <input type="radio" name="format" checked={format === 'pack'} onChange={() => setFormat('pack')} />
            Paczka (.trpack)
          </label>
        </div>
      ) : null}
      {missingDeps.length > 0 ? (
        <Alert tone="warn">
          Zaznaczone scenariusze wykonują scenariusze, których nie ma w eksporcie: {missingDeps.map((s) => `„${s.name}”`).join(', ')}. Bez
          nich import na innym komputerze będzie wymagał poprawienia kroków.{' '}
          <button type="button" className="link-btn" onClick={addDeps}>
            Dołącz je ({missingDeps.length})
          </button>
        </Alert>
      ) : null}
      {warnings.length > 0 ? (
        <Alert tone="warn">
          Sprawdź przed udostępnieniem:
          <ul className="issue-list warn-list">
            {warnings.slice(0, 10).map((w, i) => (
              <li key={i}>{w}</li>
            ))}
            {warnings.length > 10 ? <li>… i {warnings.length - 10} więcej</li> : null}
          </ul>
        </Alert>
      ) : null}
      {error ? <Alert tone="error">{error}</Alert> : null}
      {savedTo ? (
        <Alert tone="info">
          Zapisano: <span className="mono break">{savedTo}</span>
        </Alert>
      ) : null}
    </Modal>
  );
}
