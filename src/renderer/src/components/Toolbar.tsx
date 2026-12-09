import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { Environment } from '../../../shared/environment';
import type { MenuCommand } from '../../../shared/menu';
import type { RecorderStatus } from '../../../shared/recording';
import type { RunnerStatus } from '../../../shared/run';
import type { BrowserStatus } from '../../../shared/types';
import { call, messageOf } from '../api';
import { pl } from '../i18n/pl';

export interface ToolbarProps {
  status: BrowserStatus;
  recorder: RecorderStatus;
  runner: RunnerStatus;
  /** Powód zablokowania odtwarzania (null = można odtworzyć zaznaczony scenariusz). */
  playBlocked: string | null;
  /** Zaznaczony jest krok (narzędzia „od kroku”, „wykonaj krok”). */
  hasStep: boolean;
  /** Można wstawić weryfikację / oczekiwanie (zaznaczony scenariusz albo trwa nagrywanie). */
  canInsert: boolean;
  picking: boolean;
  environments: Environment[];
  environmentId: string | null;
  onEnvironment(id: string | null): void;
  onCommand(command: MenuCommand): void;
  onError(message: string | null): void;
}

/**
 * Pasek narzędzi: nawigacja i adres, przybornik (nagrywanie, odtwarzanie, weryfikacja, oczekiwanie) i środowisko.
 * Narzędzia są ikonami; opis i skrót pokazuje systemowy dymek (`title`) – rysowany przez system nad natywnym
 * widokiem przeglądarki, więc nie chowa się pod nim jak dymek z CSS.
 */
export function Toolbar(props: ToolbarProps) {
  const { status, recorder, runner, onCommand, onError } = props;
  const [url, setUrl] = useState('');
  const editing = useRef(false);
  const [busy, setBusy] = useState(false);
  const recording = recorder.state !== 'idle';
  const playing = runner.state !== 'idle';

  const activeUrl = status.activeUrl && status.activeUrl !== 'about:blank' ? status.activeUrl : '';
  // Pasek adresu pokazuje adres aktywnej karty, dopóki użytkownik go nie edytuje
  // (wpisany tekst zostaje po utracie fokusu – np. przy kliknięciu „Przejdź”).
  useEffect(() => {
    if (!editing.current) setUrl(activeUrl);
  }, [activeUrl]);

  const run = async <T,>(action: () => Promise<T>) => {
    setBusy(true);
    onError(null);
    try {
      return await action();
    } catch (e) {
      onError(messageOf(e));
      return undefined;
    } finally {
      setBusy(false);
    }
  };

  const navigate = (event: FormEvent) => {
    event.preventDefault();
    if (!url.trim()) return;
    editing.current = false;
    (document.activeElement as HTMLElement | null)?.blur();
    void run(() => call('browser:navigate', { url }));
  };

  /** Ikona przybornika: krótka nazwa dostępna (`aria-label`), pełny opis w dymku. */
  const tool = (icon: string, name: string, title: string, command: MenuCommand, disabled: boolean, variant = '') => (
    <button type="button" className={`tool-icon${variant ? ` ${variant}` : ''}`} aria-label={name} title={title} disabled={disabled} onClick={() => onCommand(command)}>
      {icon}
    </button>
  );
  const stepBlocked = playing || recording || !props.hasStep || props.playBlocked !== null;

  return (
    <header className="toolbar">
      <div className="nav-buttons">
        <button type="button" className="icon-btn" title="Wstecz" aria-label="Wstecz" disabled={!status.canGoBack || playing} onClick={() => void run(() => call('browser:back'))}>
          ←
        </button>
        <button type="button" className="icon-btn" title="Dalej" aria-label="Dalej" disabled={!status.canGoForward || playing} onClick={() => void run(() => call('browser:forward'))}>
          →
        </button>
        <button type="button" className="icon-btn" title="Odśwież" aria-label="Odśwież" disabled={playing || !status.activeUrl} onClick={() => void run(() => call('browser:reload'))}>
          ⟳
        </button>
      </div>

      <form className="address" onSubmit={navigate}>
        <input
          type="text"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          onFocus={(e) => {
            editing.current = true;
            e.currentTarget.select();
          }}
          onBlur={() => {
            editing.current = false;
          }}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              editing.current = false;
              setUrl(activeUrl);
              e.currentTarget.blur();
            }
          }}
          placeholder={pl.browser.urlPlaceholder}
          spellCheck={false}
          aria-label="Adres URL"
          disabled={playing}
        />
        <button type="submit" className="btn btn-primary" disabled={busy || playing || !url.trim()}>
          {pl.browser.go}
        </button>
      </form>

      <div className="toolbox" role="toolbar" aria-label="Przybornik">
        <div className="toolbar-group" role="group" aria-label="Nagrywanie">
          {recording ? (
            <>
              {recorder.state === 'recording'
                ? tool('⏸', 'Wstrzymaj nagrywanie', 'Wstrzymaj nagrywanie (F8)', 'run.pause', busy)
                : tool('⏵', 'Wznów nagrywanie', 'Wznów nagrywanie (F8)', 'run.pause', busy, 'rec')}
              {tool('■', 'Zatrzymaj nagrywanie', 'Zatrzymaj nagrywanie – kroki trafią do scenariusza (F9)', 'run.stopRecording', busy, 'stop')}
            </>
          ) : (
            tool(
              '●',
              'Nagrywaj',
              playing ? 'Nagrywanie – niedostępne w trakcie odtwarzania' : 'Nagrywaj operacje w przeglądarce – do zaznaczonego scenariusza, po zaznaczonym kroku (F9)',
              'run.record',
              busy || playing,
              'rec',
            )
          )}
        </div>
        <span className="toolbar-sep" aria-hidden="true" />
        <div className="toolbar-group" role="group" aria-label="Odtwarzanie">
          {playing
            ? tool('■', 'Zatrzymaj odtwarzanie', runner.state === 'stopping' ? 'Zatrzymywanie…' : 'Zatrzymaj odtwarzanie (Shift+F5)', 'run.stop', runner.state === 'stopping', 'stop')
            : tool(
                '▶',
                'Odtwórz',
                recording ? 'Odtwórz – najpierw zatrzymaj nagrywanie' : props.playBlocked ? `Odtwórz – ${props.playBlocked}` : 'Odtwórz zaznaczony scenariusz (F5)',
                'run.play',
                props.playBlocked !== null || recording,
                'play',
              )}
          {tool('⤓', 'Odtwórz od kroku', 'Odtwórz od zaznaczonego kroku (F6)', 'run.playFrom', stepBlocked)}
          {tool('⤒', 'Odtwórz do kroku', 'Odtwórz do zaznaczonego kroku (Shift+F6)', 'run.playTo', stepBlocked)}
          {tool('↦', 'Wykonaj krok', 'Wykonaj tylko zaznaczony krok (F10)', 'run.playStep', stepBlocked)}
          {tool('⏭', 'Odtwórz wszystkie', 'Odtwórz wszystkie scenariusze projektu (Ctrl+F5)', 'run.playAll', playing || recording)}
        </div>
        <span className="toolbar-sep" aria-hidden="true" />
        <div className="toolbar-group" role="group" aria-label="Narzędzia">
          {tool(
            '🔍',
            'Weryfikacja',
            'Weryfikacja: wskaż element w przeglądarce i wybierz, co ma być na stronie w tym kroku (Ctrl+Shift+V)',
            'insert.verify',
            !props.canInsert || playing,
            props.picking ? 'active' : '',
          )}
          {tool('⏱', 'Oczekiwanie', 'Oczekiwanie: dodaj krok czekania po zaznaczonym kroku (Ctrl+Shift+W)', 'insert.wait', !props.canInsert || playing)}
        </div>
      </div>

      <label className="toolbar-env" title="Środowisko projektu – adres bazowy dla adresów względnych">
        <span className="muted">Środowisko</span>
        <select
          className="input"
          value={props.environmentId ?? ''}
          onChange={(e) => props.onEnvironment(e.target.value || null)}
          aria-label="Środowisko"
          disabled={playing}
        >
          <option value="">adres z nagrania</option>
          {props.environments.map((env) => (
            <option key={env.id} value={env.id}>
              {env.name}
            </option>
          ))}
        </select>
      </label>
    </header>
  );
}
