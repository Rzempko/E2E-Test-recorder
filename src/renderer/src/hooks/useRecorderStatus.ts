import { useEffect, useState } from 'react';
import type { RecorderStatus } from '../../../shared/recording';
import { call, subscribe } from '../api';

const INITIAL: RecorderStatus = { state: 'idle', baseUrl: null, startedAt: null, steps: [] };

export function useRecorderStatus(): [RecorderStatus, (s: RecorderStatus) => void] {
  const [status, setStatus] = useState<RecorderStatus>(INITIAL);

  useEffect(() => {
    let active = true;
    const unsubscribe = subscribe('recorder:status', (s) => {
      if (active) setStatus(s);
    });
    call('recorder:getStatus')
      .then((s) => {
        if (active) setStatus(s);
      })
      .catch((error: unknown) => console.error(error));
    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  return [status, setStatus];
}
