import { useEffect, useRef } from 'react';
import { call } from '../api';

/**
 * Miejsce na przeglądarkę osadzoną: panel mierzy ten element i przekazuje
 * jego położenie do procesu main, który ustawia tam widok aktywnej karty.
 */
export function BrowserViewport({ visible }: { visible: boolean }) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let frame = 0;
    let last = '';
    const report = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const r = el.getBoundingClientRect();
        const payload = { x: Math.max(0, r.left), y: Math.max(0, r.top), width: Math.max(0, r.width), height: Math.max(0, r.height), visible };
        const key = JSON.stringify(payload);
        if (key === last) return;
        last = key;
        void call('browser:setViewport', payload).catch(() => undefined);
      });
    };
    const observer = new ResizeObserver(report);
    observer.observe(el);
    window.addEventListener('resize', report);
    report();
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      window.removeEventListener('resize', report);
    };
  }, [visible]);

  useEffect(
    () => () => {
      void call('browser:setViewport', { x: 0, y: 0, width: 0, height: 0, visible: false }).catch(() => undefined);
    },
    [],
  );

  return (
    <div ref={ref} className="browser-viewport" data-testid="browser-viewport">
      <div className="browser-placeholder">Przeglądarka</div>
    </div>
  );
}
