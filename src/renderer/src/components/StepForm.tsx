import type { MatchMode, Modifier, Step, StepOf, TextValue } from '../../../shared/scenario.schema';
import type { PickedElement, StoredFileInfo } from '../../../shared/types';
import { CheckboxInput, FormRow, NumberInput, SelectInput, TextInput } from './forms';
import { TargetEditor } from './TargetEditor';

const MATCH_OPTIONS: { value: MatchMode; label: string }[] = [
  { value: 'exact', label: 'jest równy' },
  { value: 'contains', label: 'zawiera' },
  { value: 'regex', label: 'pasuje do wyrażenia regularnego' },
];

const MODIFIERS: Modifier[] = ['Control', 'Shift', 'Alt', 'Meta'];

function ValueEditor({
  label,
  value,
  onChange,
  secrets,
}: {
  label: string;
  value: TextValue;
  onChange: (v: TextValue) => void;
  secrets: string[];
}) {
  const isSecret = typeof value === 'object';
  return (
    <>
      <SelectInput
        label="Rodzaj wartości"
        value={isSecret ? 'secret' : 'text'}
        options={[
          { value: 'text', label: 'Tekst zapisany w scenariuszu' },
          { value: 'secret', label: 'Sekret (hasło – przechowywany lokalnie, poza scenariuszem)' },
        ]}
        onChange={(kind) => onChange(kind === 'secret' ? { secret: secrets[0] ?? 'PASSWORD' } : '')}
      />
      {isSecret ? (
        <FormRow label="Nazwa sekretu" hint="Wartość ustawiasz w Ustawieniach → Sekrety.">
          {(id) => (
            <>
              <input
                id={id}
                className="input mono"
                list={`${id}-list`}
                value={value.secret}
                onChange={(e) => onChange({ secret: e.target.value.toUpperCase().replace(/[^A-Z0-9_]/g, '_') })}
              />
              <datalist id={`${id}-list`}>
                {secrets.map((s) => (
                  <option key={s} value={s} />
                ))}
              </datalist>
            </>
          )}
        </FormRow>
      ) : (
        <TextInput label={label} value={value} multiline={value.includes('\n')} onChange={onChange} />
      )}
    </>
  );
}

/** Scenariusz, który można wybrać w kroku „Wykonaj scenariusz”. */
export interface CallableScenario {
  id: string;
  name: string;
  steps: number;
  /** Wybór utworzyłby pętlę wywołań (A → B → A). */
  loop: boolean;
}

function ScenarioCallEditor({
  step,
  scenarios,
  onChange,
  onOpenScenario,
}: {
  step: StepOf<'runScenario'>;
  scenarios: CallableScenario[];
  onChange: (scenarioId: string) => void;
  onOpenScenario?: ((id: string) => void) | undefined;
}) {
  const known = scenarios.some((s) => s.id === step.scenarioId);
  return (
    <FormRow
      label="Scenariusz"
      hint="Kroki wybranego scenariusza zostaną wykonane w tym miejscu, na tych samych kartach przeglądarki. Zmiany w nim działają od razu we wszystkich scenariuszach, które go używają."
    >
      {(id) => (
        <div className="row">
          <select id={id} className="input" value={step.scenarioId} onChange={(e) => onChange(e.target.value)} aria-label="Wykonywany scenariusz">
            <option value="">— wybierz scenariusz —</option>
            {step.scenarioId && !known ? <option value={step.scenarioId}>„{step.scenarioId}” (nie istnieje)</option> : null}
            {scenarios.map((s) => (
              <option key={s.id} value={s.id} disabled={s.loop && s.id !== step.scenarioId}>
                {s.name} ({s.steps}){s.loop ? ' – pętla' : ''}
              </option>
            ))}
          </select>
          {onOpenScenario ? (
            <button type="button" className="btn btn-small" disabled={!known} onClick={() => onOpenScenario(step.scenarioId)} title="Przejdź do scenariusza">
              Otwórz
            </button>
          ) : null}
        </div>
      )}
    </FormRow>
  );
}

export function StepForm({
  step,
  onChange,
  secrets,
  files = [],
  scenarios = [],
  onOpenScenario,
}: {
  step: Step;
  onChange: (s: Step) => void;
  secrets: string[];
  files?: StoredFileInfo[];
  /** Scenariusze do wyboru w kroku „Wykonaj scenariusz” (bez bieżącego). */
  scenarios?: CallableScenario[];
  onOpenScenario?: (id: string) => void;
}) {
  const set = <T extends Step>(patch: Partial<T>) => onChange({ ...step, ...patch } as Step);
  const unset = (key: string) => {
    const copy = { ...step } as Record<string, unknown>;
    delete copy[key];
    onChange(copy as Step);
  };

  /** Uzupełnia oczekiwane wartości asercji na podstawie wskazanego elementu. */
  const onPicked = (picked: PickedElement) => {
    if (step.type === 'assertText' && !step.expected) set<StepOf<'assertText'>>({ target: picked.target, expected: picked.info.text });
    if (step.type === 'assertValue' && step.expected === '' && picked.value !== null)
      set<StepOf<'assertValue'>>({ target: picked.target, expected: picked.value });
    if (step.type === 'assertChecked' && picked.checked !== null) set<StepOf<'assertChecked'>>({ target: picked.target, checked: picked.checked });
  };

  const target =
    'target' in step && step.target ? (
      <fieldset className="fieldset">
        <legend>Element</legend>
        <TargetEditor target={step.target} onChange={(t) => set({ target: t } as Partial<Step>)} onPicked={onPicked} />
      </fieldset>
    ) : null;

  return (
    <div className="step-form">
      {step.type === 'runScenario' ? (
        <ScenarioCallEditor
          step={step}
          scenarios={scenarios}
          onOpenScenario={onOpenScenario}
          onChange={(scenarioId) => set<StepOf<'runScenario'>>({ scenarioId })}
        />
      ) : null}

      {step.type === 'navigate' ? (
        <TextInput
          label="Adres"
          mono
          value={step.url}
          hint="Adres względny (np. /customers) używa adresu bazowego środowiska."
          onChange={(url) => set<StepOf<'navigate'>>({ url })}
        />
      ) : null}

      {step.type === 'press' ? (
        <>
          <TextInput
            label="Klawisz"
            mono
            value={step.key}
            hint="Np. Enter, Escape, Tab, Control+S"
            onChange={(key) => set<StepOf<'press'>>({ key })}
          />
          <div className="form-row">
            <span />
            <CheckboxInput
              label="Naciśnij w konkretnym elemencie"
              checked={step.target !== undefined}
              onChange={(v) => (v ? set<StepOf<'press'>>({ target: { strategy: 'css', value: '' } }) : unset('target'))}
            />
          </div>
        </>
      ) : null}

      {target}

      {step.type === 'click' ? (
        <>
          <SelectInput
            label="Przycisk myszy"
            value={step.button ?? 'left'}
            options={[
              { value: 'left', label: 'lewy' },
              { value: 'right', label: 'prawy' },
              { value: 'middle', label: 'środkowy' },
            ]}
            onChange={(button) => (button === 'left' ? unset('button') : set<StepOf<'click'>>({ button }))}
          />
          <SelectInput
            label="Liczba kliknięć"
            value={String(step.clickCount ?? 1) as '1' | '2'}
            options={[
              { value: '1', label: 'pojedyncze' },
              { value: '2', label: 'podwójne' },
            ]}
            onChange={(v) => (v === '1' ? unset('clickCount') : set<StepOf<'click'>>({ clickCount: 2 }))}
          />
          <div className="form-row">
            <span className="muted">Klawisze</span>
            <div className="row">
              {MODIFIERS.map((m) => (
                <CheckboxInput
                  key={m}
                  label={m}
                  checked={step.modifiers?.includes(m) ?? false}
                  onChange={(on) => {
                    const next = on ? [...(step.modifiers ?? []), m] : (step.modifiers ?? []).filter((x) => x !== m);
                    if (next.length) set<StepOf<'click'>>({ modifiers: next });
                    else unset('modifiers');
                  }}
                />
              ))}
            </div>
          </div>
          <TextInput
            label="Otwiera kartę"
            mono
            value={step.opensPage ?? ''}
            placeholder="np. popup-1"
            hint="Alias nowej karty/okna otwieranego tym kliknięciem."
            onChange={(v) => (v ? set<StepOf<'click'>>({ opensPage: v }) : unset('opensPage'))}
          />
        </>
      ) : null}

      {step.type === 'fill' ? (
        <ValueEditor label="Wpisywany tekst" value={step.value} secrets={secrets} onChange={(value) => set<StepOf<'fill'>>({ value })} />
      ) : null}

      {step.type === 'select' ? (
        <FormRow label="Wybierane opcje" hint="Wartość (value) opcji; etykieta jest informacyjna.">
          {() => (
            <div className="list-editor">
              {step.options.map((o, i) => (
                <div key={i} className="row">
                  <input
                    className="input mono"
                    placeholder="wartość"
                    value={o.value}
                    onChange={(e) => set<StepOf<'select'>>({ options: step.options.map((x, j) => (j === i ? { ...x, value: e.target.value } : x)) })}
                  />
                  <input
                    className="input"
                    placeholder="etykieta"
                    value={o.label ?? ''}
                    onChange={(e) =>
                      set<StepOf<'select'>>({
                        options: step.options.map((x, j) => (j === i ? (e.target.value ? { ...x, label: e.target.value } : { value: x.value }) : x)),
                      })
                    }
                  />
                  <button type="button" className="btn btn-small" onClick={() => set<StepOf<'select'>>({ options: step.options.filter((_, j) => j !== i) })}>
                    ×
                  </button>
                </div>
              ))}
              <button type="button" className="btn btn-small" onClick={() => set<StepOf<'select'>>({ options: [...step.options, { value: '' }] })}>
                + opcja
              </button>
            </div>
          )}
        </FormRow>
      ) : null}

      {step.type === 'upload' ? (
        <FormRow label="Pliki" hint="Zaznacz pliki zapisane lokalnie w FileStore. W scenariuszu zapisywane są wyłącznie ich identyfikatory.">
          {() => (
            <div className="list-editor">
              {files.length ? files.map((file) => (
                <label key={file.id} className="checkbox">
                  <input
                    type="checkbox"
                    checked={step.fileIds?.includes(file.id) ?? false}
                    disabled={!step.fileIds?.includes(file.id) && (step.fileIds?.length ?? 0) >= 20}
                    onChange={(e) => {
                      const validFileIds = (step.fileIds ?? []).filter((id) => files.some((stored) => stored.id === id));
                      const fileIds = e.target.checked
                        ? [...validFileIds, file.id]
                        : validFileIds.filter((id) => id !== file.id);
                      set<StepOf<'upload'>>({ fileIds, files: step.files });
                    }}
                  />
                  {file.name} ({Math.ceil(file.size / 1024)} KB)
                </label>
              )) : <span className="muted">Brak plików. Dodaj je w Ustawienia → FileStore.</span>}
              {(step.fileIds ?? []).filter((id) => !files.some((file) => file.id === id)).map((id) => (
                <label key={id} className="checkbox">
                  <input
                    type="checkbox"
                    checked
                    onChange={() => set<StepOf<'upload'>>({ fileIds: (step.fileIds ?? []).filter((fileId) => fileId !== id), files: step.files })}
                  />
                  Brak w FileStore ({id})
                </label>
              ))}
              {step.files.length ? (
                <TextInput
                  label="Starsze kroki: nazwy z katalogu środowiska"
                  value={step.files.join(', ')}
                  hint="Pliki zarejestrowane przed wprowadzeniem biblioteki aplikacji."
                  onChange={(v) => set<StepOf<'upload'>>({ files: v.split(',').map((f) => f.trim()).filter(Boolean), fileIds: [] })}
                />
              ) : null}
            </div>
          )}
        </FormRow>
      ) : null}

      {step.type === 'waitFor' ? (
        <SelectInput
          label="Poczekaj, aż element będzie"
          value={step.state}
          options={[
            { value: 'visible', label: 'widoczny' },
            { value: 'hidden', label: 'ukryty' },
            { value: 'attached', label: 'obecny na stronie' },
            { value: 'detached', label: 'usunięty ze strony' },
          ]}
          onChange={(state) => set<StepOf<'waitFor'>>({ state })}
        />
      ) : null}

      {step.type === 'wait' ? (
        <NumberInput
          label="Czas (ms)"
          value={step.durationMs}
          min={0}
          max={600000}
          hint="Stała pauza. Gdy to możliwe, lepiej czekać na element, adres lub załadowanie strony – są szybsze i stabilniejsze."
          onChange={(v) => set<StepOf<'wait'>>({ durationMs: v ?? 0 })}
        />
      ) : null}

      {step.type === 'waitForLoad' ? (
        <SelectInput
          label="Poczekaj na"
          value={step.state}
          options={[
            { value: 'load', label: 'pełne załadowanie strony (zdarzenie load)' },
            { value: 'domcontentloaded', label: 'wczytanie dokumentu (DOMContentLoaded)' },
            { value: 'networkidle', label: 'koniec ruchu sieciowego (brak żądań przez 0,5 s)' },
          ]}
          onChange={(state) => set<StepOf<'waitForLoad'>>({ state })}
        />
      ) : null}

      {step.type === 'assertChecked' ? (
        <SelectInput
          label="Oczekiwany stan"
          value={step.checked ? 'yes' : 'no'}
          options={[
            { value: 'yes', label: 'zaznaczony' },
            { value: 'no', label: 'niezaznaczony' },
          ]}
          onChange={(v) => set<StepOf<'assertChecked'>>({ checked: v === 'yes' })}
        />
      ) : null}

      {step.type === 'assertText' || step.type === 'assertUrl' || step.type === 'waitForUrl' ? (
        <>
          <SelectInput
            label={step.type === 'assertText' ? 'Tekst elementu' : 'Adres strony'}
            value={step.match}
            options={MATCH_OPTIONS}
            onChange={(match) => set({ match } as Partial<Step>)}
          />
          <TextInput
            label="Oczekiwana wartość"
            mono={step.type !== 'assertText' || step.match === 'regex'}
            value={step.expected}
            onChange={(expected) => set({ expected } as Partial<Step>)}
          />
        </>
      ) : null}

      {step.type === 'assertValue' ? (
        <>
          <SelectInput label="Wartość pola" value={step.match} options={MATCH_OPTIONS} onChange={(match) => set<StepOf<'assertValue'>>({ match })} />
          <ValueEditor label="Oczekiwana wartość" value={step.expected} secrets={secrets} onChange={(expected) => set<StepOf<'assertValue'>>({ expected })} />
        </>
      ) : null}

      {step.type === 'assertCount' ? (
        <>
          <SelectInput
            label="Liczba elementów"
            value={step.operator ?? 'eq'}
            options={[
              { value: 'eq', label: 'równa' },
              { value: 'gte', label: 'co najmniej' },
              { value: 'lte', label: 'co najwyżej' },
            ]}
            onChange={(operator) => set<StepOf<'assertCount'>>({ operator })}
          />
          <NumberInput label="Oczekiwana liczba" value={step.expected} min={0} onChange={(v) => set<StepOf<'assertCount'>>({ expected: v ?? 0 })} />
        </>
      ) : null}

      <details className="advanced">
        <summary>Ustawienia zaawansowane</summary>
        <TextInput
          label="Opis własny"
          value={step.description ?? ''}
          placeholder="Domyślnie opis generowany automatycznie"
          onChange={(v) => (v ? set({ description: v }) : unset('description'))}
        />
        {step.type === 'runScenario' ? null : (
        <>
        <TextInput
          label="Karta"
          mono
          value={step.page ?? ''}
          placeholder="main"
          hint="Alias karty, w której wykonać krok (np. popup-1). Puste = karta główna."
          onChange={(v) => (v && v !== 'main' ? set({ page: v }) : unset('page'))}
        />
        <NumberInput
          label="Limit czasu (ms)"
          value={step.timeoutMs}
          min={100}
          max={600000}
          placeholder="domyślny"
          onChange={(v) => (v === undefined ? unset('timeoutMs') : set({ timeoutMs: v }))}
        />
        </>
        )}
      </details>
    </div>
  );
}
