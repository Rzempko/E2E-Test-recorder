import { useState } from 'react';
import { describeLocatorShort } from '../../../shared/describe';
import type { StepWarning } from '../../../shared/recording';
import { ARIA_ROLES, type Locator, type LocatorStrategy, type Target } from '../../../shared/scenario.schema';
import type { PickedElement } from '../../../shared/types';
import { call, messageOf } from '../api';
import { CheckboxInput, NumberInput, SelectInput, TextInput } from './forms';

const STRATEGIES: { value: LocatorStrategy; label: string }[] = [
  { value: 'testId', label: 'Identyfikator testowy (data-testid)' },
  { value: 'role', label: 'Rola i nazwa (zalecane)' },
  { value: 'label', label: 'Etykieta pola' },
  { value: 'placeholder', label: 'Tekst podpowiedzi (placeholder)' },
  { value: 'text', label: 'Tekst elementu' },
  { value: 'attribute', label: 'Atrybut HTML' },
  { value: 'css', label: 'Selektor CSS' },
  { value: 'xpath', label: 'XPath' },
];

const ROLE_OPTIONS = ARIA_ROLES.map((r) => ({ value: r, label: r }));

function emptyLocator(strategy: LocatorStrategy, previous: Target): Locator {
  const text = 'value' in previous && typeof previous.value === 'string' ? previous.value : 'name' in previous && previous.name ? previous.name : '';
  switch (strategy) {
    case 'role':
      return { strategy, role: 'button', name: text, exact: true };
    case 'attribute':
      return { strategy, name: 'name', value: text };
    case 'testId':
    case 'css':
    case 'xpath':
      return { strategy, value: text };
    default:
      return { strategy, value: text, exact: true };
  }
}

function withExtras(locator: Locator, from: Target): Target {
  const extras: Partial<Target> = {};
  if (from.frame) extras.frame = from.frame;
  if (from.alternatives) extras.alternatives = from.alternatives;
  return { ...locator, ...extras } as Target;
}

function stripExtras(target: Target): Locator {
  const { alternatives: _a, frame: _f, nth: _n, ...rest } = target;
  return rest as Locator;
}

export function TargetEditor({
  target,
  onChange,
  onPicked,
}: {
  target: Target;
  onChange: (t: Target) => void;
  /** Dodatkowe dane wskazanego elementu (np. tekst do asercji). */
  onPicked?: (picked: PickedElement) => void;
}) {
  const [busy, setBusy] = useState<'pick' | 'test' | null>(null);
  const [message, setMessage] = useState<{ tone: 'info' | 'error' | 'warn'; text: string } | null>(null);
  const [warnings, setWarnings] = useState<StepWarning[]>([]);

  const set = (patch: Partial<Target>) => onChange({ ...target, ...patch } as Target);

  const pick = async () => {
    setBusy('pick');
    setMessage({ tone: 'info', text: 'Kliknij element w oknie przeglądarki (Esc – anuluj).' });
    try {
      const picked = await call('picker:pick');
      onChange(picked.target);
      setWarnings(picked.warnings);
      setMessage(null);
      onPicked?.(picked);
    } catch (e) {
      setMessage({ tone: 'error', text: messageOf(e) });
    } finally {
      setBusy(null);
    }
  };

  const cancelPick = () => void call('picker:cancel');

  const test = async () => {
    setBusy('test');
    try {
      const { count } = await call('selector:test', { target });
      setMessage(
        count === 1
          ? { tone: 'info', text: 'Znaleziono dokładnie 1 element (podświetlony w przeglądarce).' }
          : count === 0
            ? { tone: 'error', text: 'Nie znaleziono elementu na bieżącej stronie.' }
            : { tone: 'warn', text: `Znaleziono ${count} elementów – selektor nie jest jednoznaczny (użyty zostanie ${target.nth !== undefined ? `element nr ${target.nth + 1}` : 'pierwszy z nich lub krok się nie powiedzie'}).` },
      );
    } catch (e) {
      setMessage({ tone: 'error', text: messageOf(e) });
    } finally {
      setBusy(null);
    }
  };

  const promote = (index: number) => {
    const alternatives = [...(target.alternatives ?? [])];
    const [chosen] = alternatives.splice(index, 1);
    if (!chosen) return;
    alternatives.unshift(stripExtras(target));
    onChange({ ...chosen, alternatives, ...(target.frame ? { frame: target.frame } : {}) } as Target);
  };

  const removeAlternative = (index: number) => {
    const alternatives = (target.alternatives ?? []).filter((_, i) => i !== index);
    const { alternatives: _drop, ...rest } = target;
    onChange((alternatives.length ? { ...rest, alternatives } : rest) as Target);
  };

  return (
    <div className="target-editor">
      <div className="target-actions">
        {busy === 'pick' ? (
          <button type="button" className="btn btn-small" onClick={cancelPick}>
            Anuluj wskazywanie
          </button>
        ) : (
          <button type="button" className="btn btn-small btn-primary" disabled={busy !== null} onClick={() => void pick()}>
            ⌖ Wskaż element
          </button>
        )}
        <button type="button" className="btn btn-small" disabled={busy !== null} onClick={() => void test()}>
          Sprawdź w przeglądarce
        </button>
      </div>
      {message ? <div className={`inline-msg inline-${message.tone}`}>{message.text}</div> : null}
      {warnings.map((w) => (
        <div key={w.code} className="inline-msg inline-warn">
          ⚠ {w.message}
        </div>
      ))}

      <SelectInput
        label="Sposób wskazania"
        value={target.strategy}
        options={STRATEGIES}
        onChange={(s) => onChange(withExtras(emptyLocator(s, target), target))}
      />

      {target.strategy === 'role' ? (
        <>
          <SelectInput label="Rola" value={target.role} options={ROLE_OPTIONS} onChange={(role) => set({ role } as Partial<Target>)} />
          <TextInput label="Nazwa" value={target.name ?? ''} onChange={(name) => set({ name } as Partial<Target>)} />
        </>
      ) : null}
      {target.strategy === 'attribute' ? (
        <>
          <TextInput label="Atrybut" mono value={target.name} onChange={(name) => set({ name } as Partial<Target>)} />
          <TextInput label="Wartość" mono value={target.value} onChange={(value) => set({ value } as Partial<Target>)} />
        </>
      ) : null}
      {target.strategy !== 'role' && target.strategy !== 'attribute' ? (
        <TextInput
          label={{ testId: 'data-testid', label: 'Etykieta', placeholder: 'Placeholder', text: 'Tekst', css: 'Selektor CSS', xpath: 'XPath' }[target.strategy]}
          mono={target.strategy === 'css' || target.strategy === 'xpath' || target.strategy === 'testId'}
          value={target.value}
          onChange={(value) => set({ value } as Partial<Target>)}
        />
      ) : null}
      {target.strategy === 'role' || target.strategy === 'label' || target.strategy === 'placeholder' || target.strategy === 'text' ? (
        <div className="form-row">
          <span />
          <CheckboxInput
            label="Dokładne dopasowanie tekstu"
            checked={(target as { exact?: boolean }).exact !== false}
            onChange={(exact) => set({ exact } as Partial<Target>)}
          />
        </div>
      ) : null}
      <NumberInput
        label="Numer dopasowania"
        value={target.nth === undefined ? undefined : target.nth + 1}
        min={1}
        placeholder="—"
        hint="Tylko gdy selektor wskazuje kilka elementów (1 = pierwszy)."
        onChange={(v) => {
          const { nth: _n, ...rest } = target;
          onChange((v === undefined ? rest : { ...rest, nth: Math.max(0, v - 1) }) as Target);
        }}
      />
      {target.frame?.length ? (
        <div className="form-row">
          <span className="muted">Ramka</span>
          <div className="row">
            <span className="mono">{target.frame.map(describeLocatorShort).join(' › ')}</span>
            <button
              type="button"
              className="btn btn-small"
              onClick={() => {
                const { frame: _f, ...rest } = target;
                onChange(rest as Target);
              }}
            >
              Usuń
            </button>
          </div>
        </div>
      ) : null}
      {target.alternatives?.length ? (
        <div className="form-row">
          <span className="muted">Selektory zapasowe</span>
          <ul className="alternatives">
            {target.alternatives.map((alt, i) => (
              <li key={`${alt.strategy}-${i}`}>
                <span>{describeLocatorShort(alt)}</span>
                <button type="button" className="link-btn" onClick={() => promote(i)}>
                  użyj jako główny
                </button>
                <button type="button" className="link-btn danger" onClick={() => removeAlternative(i)}>
                  usuń
                </button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
