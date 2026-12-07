import { useCallback, useEffect, useState } from 'react';
import type { Environment } from '../../../shared/environment';
import type { SecretInfo } from '../../../shared/types';
import { call } from '../api';

/** Środowiska i nazwy sekretów (odświeżane na żądanie). */
export function useLookups() {
  const [environments, setEnvironments] = useState<Environment[]>([]);
  const [secrets, setSecrets] = useState<SecretInfo[]>([]);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      const [envs, secs] = await Promise.all([call('environments:list'), call('secrets:list')]);
      setEnvironments(envs);
      setSecrets(secs);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  return { environments, secrets, error, refresh, setEnvironments, setSecrets };
}
