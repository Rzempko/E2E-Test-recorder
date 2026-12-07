import { useState } from 'react';
import type { SecretInfo } from '../../../shared/types';
import { call, messageOf } from '../api';
import { Alert, Card } from './ui';

export function SecretsCard({ secrets, onChange }: { secrets: SecretInfo[]; onChange: (s: SecretInfo[]) => void }) {
  const [name, setName] = useState('');
  const [value, setValue] = useState('');
  const [error, setError] = useState<string | null>(null);

  const save = async () => {
    try {
      onChange(await call('secrets:set', { name, value }));
      setName('');
      setValue('');
      setError(null);
    } catch (e) {
      setError(messageOf(e));
    }
  };

  const remove = async (n: string) => {
    if (!window.confirm(`Usunąć sekret ${n}?`)) return;
    try {
      onChange(await call('secrets:delete', { name: n }));
    } catch (e) {
      setError(messageOf(e));
    }
  };

  return (
    <Card title="Sekrety">
      <p className="hint">
        Hasła i tokeny używane w krokach przez odwołanie (np. LOGIN_PASSWORD). Wartości są szyfrowane systemowo na tym komputerze i nigdy
        nie trafiają do scenariuszy ani eksportu. Po imporcie scenariusza na innym komputerze ustaw sekrety ponownie.
      </p>
      {error ? (
        <Alert tone="error" onClose={() => setError(null)}>
          {error}
        </Alert>
      ) : null}
      {secrets.length ? (
        <table className="table">
          <thead>
            <tr>
              <th>Nazwa</th>
              <th>Zmieniono</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {secrets.map((s) => (
              <tr key={s.name}>
                <td className="mono">{s.name}</td>
                <td>{new Date(s.updatedAt).toLocaleString('pl-PL')}</td>
                <td className="actions">
                  <button type="button" className="link-btn" onClick={() => setName(s.name)}>
                    zmień wartość
                  </button>
                  <button type="button" className="link-btn danger" onClick={() => void remove(s.name)}>
                    usuń
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
      <form
        className="row"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <input
          className="input mono"
          placeholder="NAZWA_SEKRETU"
          aria-label="Nazwa sekretu"
          value={name}
          onChange={(e) => setName(e.target.value.toUpperCase().replace(/[^A-Z0-9_]/g, '_'))}
        />
        <input
          className="input"
          type="password"
          placeholder="Wartość"
          aria-label="Wartość sekretu"
          autoComplete="new-password"
          value={value}
          onChange={(e) => setValue(e.target.value)}
        />
        <button type="submit" className="btn btn-primary btn-small" disabled={!name || !value}>
          Zapisz sekret
        </button>
      </form>
    </Card>
  );
}
