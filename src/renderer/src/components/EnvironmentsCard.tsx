import { useState } from 'react';
import type { Environment } from '../../../shared/environment';
import { call, messageOf } from '../api';
import { Alert, Card } from './ui';

interface Draft {
  id?: string;
  name: string;
  baseUrl: string;
  filesDir: string;
}

const EMPTY: Draft = { name: '', baseUrl: '', filesDir: '' };

export function EnvironmentsCard({ environments, onChange }: { environments: Environment[]; onChange: () => void }) {
  const [draft, setDraft] = useState<Draft | null>(null);
  const [error, setError] = useState<string | null>(null);

  const save = async () => {
    if (!draft) return;
    try {
      await call('environments:save', {
        ...(draft.id ? { id: draft.id } : {}),
        name: draft.name,
        baseUrl: draft.baseUrl,
        filesDir: draft.filesDir.trim() || null,
      });
      setDraft(null);
      setError(null);
      onChange();
    } catch (e) {
      setError(messageOf(e));
    }
  };

  const remove = async (id: string) => {
    try {
      const { deleted } = await call('environments:delete', { id });
      if (deleted) onChange();
    } catch (e) {
      setError(messageOf(e));
    }
  };

  const chooseDir = async () => {
    const { path } = await call('environments:chooseFilesDir');
    if (path && draft) setDraft({ ...draft, filesDir: path });
  };

  return (
    <Card
      title="Środowiska testowe"
      actions={
        draft ? null : (
          <button type="button" className="btn btn-small" onClick={() => setDraft({ ...EMPTY })}>
            + Dodaj środowisko
          </button>
        )
      }
    >
      <p className="hint">
        Adres bazowy środowiska zastępuje początek adresów w scenariuszach (np. scenariusz z krokiem „/customers” odtworzony na
        środowisku https://test-02.firma.pl otworzy https://test-02.firma.pl/customers). Środowiska są lokalne – nie trafiają do eksportu.
      </p>
      {error ? (
        <Alert tone="error" onClose={() => setError(null)}>
          {error}
        </Alert>
      ) : null}
      {environments.length ? (
        <table className="table">
          <thead>
            <tr>
              <th>Nazwa</th>
              <th>Adres bazowy</th>
              <th>Katalog plików</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {environments.map((env) => (
              <tr key={env.id}>
                <td>{env.name}</td>
                <td className="mono">{env.baseUrl}</td>
                <td className="mono break">{env.filesDir ?? '—'}</td>
                <td className="actions">
                  <button
                    type="button"
                    className="link-btn"
                    onClick={() => setDraft({ id: env.id, name: env.name, baseUrl: env.baseUrl, filesDir: env.filesDir ?? '' })}
                  >
                    edytuj
                  </button>
                  <button type="button" className="link-btn danger" onClick={() => void remove(env.id)}>
                    usuń
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p className="hint">Brak środowisk.</p>
      )}
      {draft ? (
        <form
          className="env-form"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <input className="input" placeholder="Nazwa, np. Test 02" aria-label="Nazwa środowiska" value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
          <input
            className="input mono"
            placeholder="https://test-02.firma.pl"
            aria-label="Adres bazowy"
            value={draft.baseUrl}
            onChange={(e) => setDraft({ ...draft, baseUrl: e.target.value })}
          />
          <div className="row">
            <input
              className="input mono"
              placeholder="Katalog plików testowych (opcjonalnie)"
              aria-label="Katalog plików testowych"
              value={draft.filesDir}
              onChange={(e) => setDraft({ ...draft, filesDir: e.target.value })}
            />
            <button type="button" className="btn btn-small" onClick={() => void chooseDir()}>
              Wybierz…
            </button>
          </div>
          <div className="row">
            <button type="submit" className="btn btn-primary btn-small">
              Zapisz środowisko
            </button>
            <button type="button" className="btn btn-small" onClick={() => setDraft(null)}>
              Anuluj
            </button>
          </div>
        </form>
      ) : null}
    </Card>
  );
}
