import { useEffect, useState } from 'react';
import type { RunnerStatus } from '../../../shared/run';
import { call, subscribe } from '../api';

const INITIAL: RunnerStatus = { state: 'idle', run: null, currentIndex: null };

/** Stan odtwarzania (Runner) – aktualizowany zdarzeniami z procesu main. */
export function useRunnerStatus(): RunnerStatus {
  const [status, setStatus] = useState<RunnerStatus>(INITIAL);

  useEffect(() => {
    let active = true;
    const unsubscribe = subscribe('runner:status', (s) => {
      if (active) setStatus(s);
    });
    call('runner:getStatus')
      .then((s) => {
        if (active) setStatus(s);
      })
      .catch((error: unknown) => console.error(error));
    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  return status;
}
