import { androidPipStateSignalChannel } from '@zterm/shared';
import { useEffect, useState } from 'react';

/**
 * Only Android's actual mode change can switch the overlay into or out of PiP.
 */
export function useRemoteWindowPipSync() {
  const [pipActive, setPipActive] = useState<boolean>(
    () => typeof window !== 'undefined' && Boolean((window as unknown as { __ztermPipActive?: boolean }).__ztermPipActive),
  );

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    return androidPipStateSignalChannel.subscribe(({ active }) => {
      setPipActive(active);
    });
  }, []);

  return pipActive;
}
