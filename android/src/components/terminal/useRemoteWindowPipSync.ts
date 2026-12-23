// @policy-table
import { useEffect, useState } from 'react';

/**
 * Only Android's actual mode change can switch the overlay into or out of PiP.
 */
export function useRemoteWindowPipSync() {
  const [pipActive, setPipActive] = useState<boolean>(
    () => typeof window !== 'undefined' && Boolean((window as unknown as { __ztermPipActive?: boolean }).__ztermPipActive),
  );

  useEffect(() => {
return (typeof window === 'undefined') ? (() => { return undefined; })() : (() => {
const onPipChange = (e: Event) => {
      const active = Boolean((e as CustomEvent<{ active?: boolean }>).detail?.active);
      (window as unknown as { __ztermPipActive?: boolean }).__ztermPipActive = active;
      ((typeof document !== 'undefined') ? (() => {
        ((active) ? (() => {
          document.documentElement.dataset.ztermPip = '1';
        })() : (() => {
          delete document.documentElement.dataset.ztermPip;
        })());
      })() : undefined);
      setPipActive(active);
    };
window.addEventListener('zterm-pip-change', onPipChange);
return () => window.removeEventListener('zterm-pip-change', onPipChange);
})();
}, []);

  return pipActive;
}
