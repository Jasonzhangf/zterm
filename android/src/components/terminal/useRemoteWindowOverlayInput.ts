import { useCallback, useRef, type MutableRefObject } from 'react';
import type { RemoteWindowTapAnchor } from '@zterm/shared';
import type { RemoteWindowInputEventPayload, RemoteWindowStreamTargetManifest } from '../../lib/types';
import {
  dispatchRemoteWindowTouchInputActionsRuntime,
  type RemoteWindowTouchInputDebugEvent,
} from '../../lib/remote-window-touch-action-runtime';
import type { SendDockInput } from './useRemoteWindowControlMessages';
import { formatRemoteWindowAppName, isDesktopDisplayTarget } from './remote-window-overlay-helpers';

interface OverlayInput {
  sessionId?: string | null;
  streamId?: string | null;
  target: RemoteWindowStreamTargetManifest | null;
  layoutGeneration?: number;
  sendInput?: SendDockInput;
  onDebug?: (event: RemoteWindowTouchInputDebugEvent) => void;
  lastTappedNormalizedYRef?: MutableRefObject<RemoteWindowTapAnchor>;
}

export function useRemoteWindowOverlayInput({ sessionId, streamId, target, layoutGeneration, sendInput, onDebug, lastTappedNormalizedYRef }: OverlayInput) {
  const desktopCandidateTapRef = useRef<((x: number, y: number) => void) | null>(null);
  const dispatchRemoteWindowInputEvents = useCallback((events: RemoteWindowInputEventPayload['event'][]) => {
if ((!sessionId || !streamId || !target)) return false;
const latestTapEvent = [...events].reverse().find(
  (event): event is Extract<RemoteWindowInputEventPayload['event'], { kind: 'click' | 'pointer' }> =>
    (event.kind === 'click' || (event.kind === 'pointer' && event.phase === 'up'))
    && typeof event.normalizedY === 'number'
    && Number.isFinite(event.normalizedY),
);
lastTappedNormalizedYRef
  && latestTapEvent
  && (lastTappedNormalizedYRef.current = {
    normalizedY: Math.max(0, Math.min(1, latestTapEvent.normalizedY)),
    atMs: Date.now(),
  });
if ((desktopCandidateTapRef.current && isDesktopDisplayTarget(target))) __policyT1: for (const event of events) {
        if ((event.kind !== 'pointer' || (event.phase !== 'down' && event.phase !== 'up'))) { continue __policyT1; }
        const pointerEvent = event as Extract<typeof event, { kind: 'pointer' }>;
        const x = pointerEvent.normalizedX ?? pointerEvent.x;
        const y = pointerEvent.normalizedY ?? pointerEvent.y;
        if ((typeof x !== 'number' || typeof y !== 'number')) { continue __policyT1; }
        desktopCandidateTapRef.current!(x, y);
        break __policyT1;
      }
if ((!sendInput)) return false;
try {
      const result = dispatchRemoteWindowTouchInputActionsRuntime({
        source: 'overlay', sessionId, streamId, target, layoutGeneration, events, sendInput, onDebug,
      });
      return result.failedCount === 0 && result.sentCount === events.length;
    } catch (error) {
      console.warn('[RemoteWindowOverlay] remote input send failed:', error);
      onDebug?.({
        source: 'overlay', sent: false, sessionId, streamId,
        targetId: target.streamTargetId || null,
        targetTitle: formatRemoteWindowAppName(target),
        event: events[0] || { kind: 'focus' },
      });
      return false;
    }
}, [sessionId, streamId, target, layoutGeneration, sendInput, onDebug, lastTappedNormalizedYRef]);
  return { dispatchRemoteWindowInputEvents, desktopCandidateTapRef };
}
