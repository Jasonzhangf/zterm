import { useLayoutEffect, useState } from 'react';
import type { Session, RemoteWindowPipSurface } from '../lib/types';

type Aspect = Exclude<RemoteWindowPipSurface, string>;

// Only active remote-window video streams may enter Android Picture-in-Picture.
// Never enter PiP for TUI or plain app UI chrome.
const PIP_ELIGIBILITY = { blocked: false, tui: false, stream: true } as const;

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
  const [overlay, setOverlay] = useState<RemoteWindowPipSurface>('closed');
  const visibleTui = tui?.state === 'connected' && tui.sessionName !== '__zterm_stream_control__';
  const surface = blocked || overlay === 'blocked' ? 'blocked'
    : overlay !== 'closed' ? 'stream' : visibleTui ? 'tui' : 'blocked';
  useLayoutEffect(() => {
    publishPip(surface, surface === 'stream' && typeof overlay === 'object' ? overlay : undefined);
  }, [overlay, surface]);
  useLayoutEffect(() => () => publishPip('blocked'), []);
  return setOverlay;
}
