import { useMemo, useState } from 'react';
import { describeTarget } from '../../../shared/describe';
import { newStepId } from '../../../shared/ids';
import type { MatchMode, Step } from '../../../shared/scenario.schema';
import type { PickedElement } from '../../../shared/types';

/**
 * Narzędzie „🔍 Weryfikacja”: po wskazaniu elementu w przeglądarce
 * użytkownik zaznacza, co ma być prawdą w tym miejscu scenariusza
 * („w tym kroku powinno być to i to”). Każde zaznaczenie = jedna asercja
 * wstawiana po zaznaczonym kroku (albo do bieżącego nagrania).
 */

type CheckKey = 'visible' | 'text' | 'value' | 'checked' | 'enabled' | 'disabled' | 'count' | 'url';

export interface VerifyPanelProps {
  picked: PickedElement;
  /** Adres aktywnej karty (do weryfikacji adresu strony). */
  pageUrl: string | null;
  /** Gdzie trafią asercje – opis dla użytkownika. */
  destination: string;
  onConfirm(steps: Step[]): void;
  onRepick(): void;
  onCancel(): void;
}

const MATCH_LABELS: Record<MatchMode, string> = { exact: 'jest równy', contains: 'zawiera', regex: 'pasuje do wzorca' };

function pathOf(url: string | null): string {
  if (!url) return '/';
  try {
    const u = new URL(url);
    return `${u.pathname}${u.search}`;
  } catch {
    return url;
  }
}

export function VerifyPanel({ picked, pageUrl, destination, onConfirm, onRepick, onCancel }: VerifyPanelProps) {
  const { info, value, checked } = picked;
  const isField = value !== null;
  const text = info.text.trim();
  const [selected, setSelected] = useState<Set<CheckKey>>(() => {
    const initial = new Set<CheckKey>(['visible']);
    if (checked !== null) initial.add('checked');
    else if (isField) initial.add('value');
    else if (text) initial.add('text');
    return initial;
  });
  const [textExpected, setTextExpected] = useState(text);
  const [textMatch, setTextMatch] = useState<MatchMode>('contains');
  const [valueExpected, setValueExpected] = useState(value ?? '');
  const [count, setCount] = useState(1);
  const [urlExpected, setUrlExpected] = useState(pathOf(pageUrl));
  const [urlMatch, setUrlMatch] = useState<MatchMode>('contains');

  const target = picked.target;
  const checks = useMemo(
    () =>
      [
        { key: 'visible', label: 'Element jest widoczny', show: true },
        { key: 'text', label: 'Tekst elementu', show: !isField },
        { key: 'value', label: 'Wartość pola', show: isField },
        { key: 'checked', label: checked ? 'Pole jest zaznaczone' : 'Pole nie jest zaznaczone', show: checked !== null },
        { key: 'enabled', label: 'Element jest aktywny (można go użyć)', show: true },
        { key: 'disabled', label: 'Element jest nieaktywny (zablokowany)', show: true },
        { key: 'count', label: 'Liczba pasujących elementów', show: true },
        { key: 'url', label: 'Adres strony', show: true },
      ] as { key: CheckKey; label: string; show: boolean }[],
    [isField, checked],
  );

  const toggle = (key: CheckKey) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      // Aktywny i nieaktywny wzajemnie się wykluczają.
      if (key === 'enabled' && next.has('enabled')) next.delete('disabled');
      if (key === 'disabled' && next.has('disabled')) next.delete('enabled');
      return next;
    });

  const build = (): Step[] => {
    const steps: Step[] = [];
    const id = () => newStepId();
    for (const { key, show } of checks) {
      if (!show || !selected.has(key)) continue;
      switch (key) {
        case 'visible':
          steps.push({ id: id(), type: 'assertVisible', target });
          break;
        case 'text':
          steps.push({ id: id(), type: 'assertText', target, expected: textExpected, match: textMatch });
          break;
        case 'value':
          steps.push({ id: id(), type: 'assertValue', target, expected: valueExpected, match: 'exact' });
          break;
        case 'checked':
          steps.push({ id: id(), type: 'assertChecked', target, checked: checked ?? true });
          break;
        case 'enabled':
          steps.push({ id: id(), type: 'assertEnabled', target });
          break;
        case 'disabled':
          steps.push({ id: id(), type: 'assertDisabled', target });
          break;
        case 'count':
          steps.push({ id: id(), type: 'assertCount', target, expected: count, operator: 'eq' });
          break;
        case 'url':
          steps.push({ id: id(), type: 'assertUrl', expected: urlExpected, match: urlMatch });
          break;
      }
    }
    return steps;
  };

  const count_ = checks.filter((c) => c.show && selected.has(c.key)).length;

  return (
    <div className="props-section verify-panel" aria-label="Weryfikacja">
      <h2 className="props-heading">🔍 Weryfikacja</h2>
      <p className="hint">
        Element: <strong>{describeTarget(target)}</strong>
        {info.role ? <span className="muted"> · rola {info.role}</span> : null}
      </p>
      {picked.warnings.map((w) => (
        <div key={w.code} className="inline-msg inline-warn">
          ⚠ {w.message}
        </div>
      ))}
      <p className="hint">Zaznacz, co ma być prawdą w tym miejscu scenariusza. Sprawdzenia trafią {destination}.</p>

      <ul className="verify-list">
        {checks
          .filter((c) => c.show)
          .map((c) => (
            <li key={c.key} className={selected.has(c.key) ? 'on' : ''}>
              <label className="checkbox">
                <input type="checkbox" checked={selected.has(c.key)} onChange={() => toggle(c.key)} aria-label={c.label} />
                {c.label}
              </label>
              {c.key === 'text' && selected.has('text') ? (
                <div className="verify-detail">
                  <select className="input" value={textMatch} onChange={(e) => setTextMatch(e.target.value as MatchMode)} aria-label="Sposób porównania tekstu">
                    {Object.entries(MATCH_LABELS).map(([k, l]) => (
                      <option key={k} value={k}>
                        {l}
                      </option>
                    ))}
                  </select>
                  <input className="input" value={textExpected} onChange={(e) => setTextExpected(e.target.value)} aria-label="Oczekiwany tekst" />
                </div>
              ) : null}
              {c.key === 'value' && selected.has('value') ? (
                <div className="verify-detail">
                  <span className="muted">jest równa</span>
                  <input className="input" value={valueExpected} onChange={(e) => setValueExpected(e.target.value)} aria-label="Oczekiwana wartość" />
                </div>
              ) : null}
              {c.key === 'count' && selected.has('count') ? (
                <div className="verify-detail">
                  <span className="muted">wynosi</span>
                  <input
                    type="number"
                    min={0}
                    className="input input-narrow"
                    value={count}
                    onChange={(e) => setCount(Math.max(0, Number(e.target.value) || 0))}
                    aria-label="Oczekiwana liczba elementów"
                  />
                </div>
              ) : null}
              {c.key === 'url' && selected.has('url') ? (
                <div className="verify-detail">
                  <select className="input" value={urlMatch} onChange={(e) => setUrlMatch(e.target.value as MatchMode)} aria-label="Sposób porównania adresu">
                    {Object.entries(MATCH_LABELS).map(([k, l]) => (
                      <option key={k} value={k}>
                        {l}
                      </option>
                    ))}
                  </select>
                  <input className="input mono" value={urlExpected} onChange={(e) => setUrlExpected(e.target.value)} aria-label="Oczekiwany adres" />
                </div>
              ) : null}
            </li>
          ))}
      </ul>

      <div className="row">
        <button type="button" className="btn btn-primary" disabled={count_ === 0} onClick={() => onConfirm(build())}>
          Dodaj sprawdzenia ({count_})
        </button>
        <button type="button" className="btn" onClick={onRepick}>
          Wskaż inny element
        </button>
        <button type="button" className="btn" onClick={onCancel}>
          Anuluj
        </button>
      </div>
    </div>
  );
}
