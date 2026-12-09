import { useState } from 'react';
import type { StoredFileInfo } from '../../../shared/types';
import { call, messageOf } from '../api';
import { Alert, Card } from './ui';

export function FilesCard({ files, onChange }: { files: StoredFileInfo[]; onChange: (files: StoredFileInfo[]) => void }) {
  const [error, setError] = useState<string | null>(null);
  const add = async () => {
    try {
      onChange(await call('files:add'));
      setError(null);
    } catch (error) {
      setError(messageOf(error));
    }
  };

  const remove = async (file: StoredFileInfo) => {
    if (!window.confirm(`Usunąć plik „${file.name}” z biblioteki? Używające go scenariusze przestaną działać.`)) return;
    try {
      onChange(await call('files:delete', { id: file.id }));
      setError(null);
    } catch (error) {
      setError(messageOf(error));
    }
  };

  return (
    <Card title="FileStore">
      <p className="hint">Pliki do kroków „Załącz plik” są przechowywane lokalnie i szyfrowane na tym komputerze. Maksymalny rozmiar jednego pliku to 25 MB, a całej biblioteki 500 MB. Pliki nie są dołączane do eksportowanych scenariuszy.</p>
      {error ? <Alert tone="error" onClose={() => setError(null)}>{error}</Alert> : null}
      {files.length ? (
        <table className="table">
          <thead><tr><th>Plik</th><th>Rozmiar</th><th /></tr></thead>
          <tbody>
            {files.map((file) => (
              <tr key={file.id}>
                <td>{file.name}<div className="hint mono">{file.id}</div></td>
                <td>{Math.ceil(file.size / 1024)} KB</td>
                <td className="actions"><button type="button" className="link-btn danger" onClick={() => void remove(file)}>usuń</button></td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : <Alert tone="info">Biblioteka jest pusta.</Alert>}
      <button type="button" className="btn btn-primary btn-small" onClick={() => void add()}>Dodaj plik…</button>
    </Card>
  );
}
