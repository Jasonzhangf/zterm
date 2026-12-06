import { useCallback, useEffect, useState } from 'react';

export interface RemoteWindowPipEligibilityInput {
  streamActive: boolean;
  width: number;
  height: number;
}

/**
 * Single-entry/single-exit PiP state synchronization owner for RemoteWindowOverlay.
 * Keeps React `pipActive`, `window.__ztermPipActive`, `document.documentElement.dataset.ztermPip`,
 * and native `RemoteWindowPip.setPipEligible` converged through one owner.
 */
export function useRemoteWindowPipSync() {
  const [pipActive, setPipActive] = useState<boolean>(
    () => typeof window !== 'undefined' && Boolean((window as unknown as { __ztermPipActive?: boolean }).__ztermPipActive),
  );

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const onPipChange = (e: Event) => {
      const active = Boolean((e as CustomEvent<{ active?: boolean }>).detail?.active);
      (window as unknown as { __ztermPipActive?: boolean }).__ztermPipActive = active;
      if (typeof document !== 'undefined') {
        if (active) {
          document.documentElement.dataset.ztermPip = '1';
        } else {
          delete document.documentElement.dataset.ztermPip;
        }
      }
      setPipActive(active);
    };
    window.addEventListener('zterm-pip-change', onPipChange);
    return () => window.removeEventListener('zterm-pip-change', onPipChange);
  }, []);

  const syncPipEligibility = useCallback(
    ({ streamActive, width, height }: RemoteWindowPipEligibilityInput) => {
      if (!streamActive) {
        setPipActive((prev) => {
          if (!prev) return prev;
          if (typeof window !== 'undefined') {
            (window as unknown as { __ztermPipActive?: boolean }).__ztermPipActive = false;
          }
          if (typeof document !== 'undefined') {
            delete document.documentElement.dataset.ztermPip;
          }
          return false;
        });
      }
      const pip = (window as unknown as {
        Capacitor?: {
          Plugins?: {
            RemoteWindowPip?: {
              setPipEligible?: (o: { enabled: boolean; width?: number; height?: number }) => Promise<void>;
            };
          };
        };
      }).Capacitor?.Plugins?.RemoteWindowPip;
      if (pip?.setPipEligible) {
        void pip.setPipEligible({ enabled: streamActive, width, height }).catch(() => {});
      }
    },
    [],
  );

  return { pipActive, syncPipEligibility };
}
