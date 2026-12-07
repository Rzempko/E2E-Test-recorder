import { useId, type ReactNode } from 'react';

export function FormRow({ label, children, hint }: { label: string; children: (id: string) => ReactNode; hint?: string }) {
  const id = useId();
  return (
    <div className="form-row">
      <label htmlFor={id}>{label}</label>
      <div className="form-control">
        {children(id)}
        {hint ? <div className="form-hint">{hint}</div> : null}
      </div>
    </div>
  );
}

export function TextInput({
  label,
  value,
  onChange,
  placeholder,
  mono,
  hint,
  multiline,
  type = 'text',
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  mono?: boolean;
  hint?: string;
  multiline?: boolean;
  type?: 'text' | 'password';
}) {
  return (
    <FormRow label={label} hint={hint}>
      {(id) =>
        multiline ? (
          <textarea
            id={id}
            className={`input${mono ? ' mono' : ''}`}
            value={value}
            placeholder={placeholder}
            rows={3}
            spellCheck={false}
            onChange={(e) => onChange(e.target.value)}
          />
        ) : (
          <input
            id={id}
            type={type}
            className={`input${mono ? ' mono' : ''}`}
            value={value}
            placeholder={placeholder}
            spellCheck={false}
            onChange={(e) => onChange(e.target.value)}
          />
        )
      }
    </FormRow>
  );
}

export function NumberInput({
  label,
  value,
  onChange,
  min,
  max,
  placeholder,
  hint,
}: {
  label: string;
  value: number | undefined;
  onChange: (v: number | undefined) => void;
  min?: number;
  max?: number;
  placeholder?: string;
  hint?: string;
}) {
  return (
    <FormRow label={label} hint={hint}>
      {(id) => (
        <input
          id={id}
          type="number"
          className="input input-narrow"
          value={value ?? ''}
          min={min}
          max={max}
          placeholder={placeholder}
          onChange={(e) => onChange(e.target.value === '' ? undefined : Number(e.target.value))}
        />
      )}
    </FormRow>
  );
}

export function SelectInput<T extends string>({
  label,
  value,
  options,
  onChange,
  hint,
}: {
  label: string;
  value: T;
  options: readonly { value: T; label: string; group?: string }[];
  onChange: (v: T) => void;
  hint?: string;
}) {
  const groups = [...new Set(options.map((o) => o.group ?? ''))];
  return (
    <FormRow label={label} hint={hint}>
      {(id) => (
        <select id={id} className="input" value={value} onChange={(e) => onChange(e.target.value as T)}>
          {groups.map((g) =>
            g ? (
              <optgroup key={g} label={g}>
                {options
                  .filter((o) => o.group === g)
                  .map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
              </optgroup>
            ) : (
              options
                .filter((o) => !o.group)
                .map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))
            ),
          )}
        </select>
      )}
    </FormRow>
  );
}

export function CheckboxInput({ label, checked, onChange }: { label: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="checkbox">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      {label}
    </label>
  );
}
