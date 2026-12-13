import { useLayoutEffect, useState } from 'react';
import type { Session } from '../lib/types';

type Aspect = { width: number; height: number };
export type StreamSurface = 'closed' | 'blocked' | Aspect;

// A picker or pending stream covers the TUI even when its session is still connected.
const PIP_ELIGIBILITY = { blocked: false, tui: true, stream: true } as const;

function publishPip(surface: keyof typeof PIP_ELIGIBILITY, aspect?: Aspect) {
  const plugin = (window as Window & {
    Capacitor?: { Plugins?: { RemoteWindowPip?: {
      setPipEligible: (options: { enabled: boolean } & Partial<Aspect>) => Promise<void>;
    } } };
  }).Capacitor?.Plugins?.RemoteWindowPip;
  void plugin?.setPipEligible({ enabled: PIP_ELIGIBILITY[surface], ...aspect })
    .catch(error => console.error('[PiP] Failed to update eligibility', error));
}

export function useTerminalPipEligibility({ blocked, tui }: { blocked: boolean; tui: Session | null }) {
  const [overlay, setOverlay] = useState<StreamSurface>('closed');
  const visibleTui = tui?.state === 'connected' && tui.sessionName !== '__zterm_stream_control__';
  const surface = blocked || overlay === 'blocked' ? 'blocked'
    : overlay !== 'closed' ? 'stream' : visibleTui ? 'tui' : 'blocked';
  useLayoutEffect(() => {
    if (surface === 'tui') {
      const sync = () => publishPip('tui', { width: window.innerWidth, height: window.innerHeight });
      sync();
      window.addEventListener('resize', sync);
      return () => window.removeEventListener('resize', sync);
    }
    publishPip(surface, typeof overlay === 'object' && !blocked ? overlay : undefined);
  }, [blocked, overlay, surface]);
  useLayoutEffect(() => () => publishPip('blocked'), []);
  return setOverlay;
}
