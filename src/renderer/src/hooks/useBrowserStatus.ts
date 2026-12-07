import { useEffect, useState } from 'react';
import type { BrowserStatus } from '../../../shared/types';
import { call, subscribe } from '../api';

const INITIAL: BrowserStatus = { state: 'stopped', activeUrl: null, activeTitle: null, pageCount: 0, error: null, tabs: [], canGoBack: false, canGoForward: false };

export function useBrowserStatus(): BrowserStatus {
  const [status, setStatus] = useState<BrowserStatus>(INITIAL);

  useEffect(() => {
    let active = true;
    const unsubscribe = subscribe('browser:status', (s) => {
      if (active) setStatus(s);
    });
    call('browser:getStatus')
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
