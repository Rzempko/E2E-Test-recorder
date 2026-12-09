import { useCallback, useEffect, useState } from 'react';
import type { Environment } from '../../../shared/environment';
import type { SecretInfo } from '../../../shared/types';
import type { StoredFileInfo } from '../../../shared/types';
import { call } from '../api';

/** Środowiska i nazwy sekretów (odświeżane na żądanie). */
export function useLookups() {
  const [environments, setEnvironments] = useState<Environment[]>([]);
  const [secrets, setSecrets] = useState<SecretInfo[]>([]);
  const [files, setFiles] = useState<StoredFileInfo[]>([]);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      const [envs, secs, storedFiles] = await Promise.all([call('environments:list'), call('secrets:list'), call('files:list')]);
      setEnvironments(envs);
      setSecrets(secs);
      setFiles(storedFiles);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  return { environments, secrets, files, error, refresh, setEnvironments, setSecrets, setFiles };
}
