import { useEffect, useRef, useState } from 'react';
import {
  areGamepadEventsEqual,
  buildGamepadDisconnectEvent,
  projectWebGamepadToInputEvent,
  type RemoteGamepadInputEvent,
  type RemoteWindowInputEventPayload,
} from '@zterm/shared';

export interface ConnectedGamepadSummary {
  index: number;
  id: string;
}

declare global {
  interface Window {
    ZTermGamepad?: {
      setCaptureActive?: (active: boolean) => void;
    };
    __ztermNativeGamepadEvent?: (event: RemoteGamepadInputEvent, id?: string) => void;
  }
}

const hasNativeGamepadBridge = () => typeof window !== 'undefined' && Boolean(window.ZTermGamepad);

export function useRemoteWindowGamepad(options: {
  active: boolean;
  appForegroundActive?: boolean;
  dispatchEvents: (events: RemoteWindowInputEventPayload['event'][]) => boolean;
}): { connectedGamepads: ConnectedGamepadSummary[] } {
  const { active, appForegroundActive = true, dispatchEvents } = options;
  const [connectedGamepads, setConnectedGamepads] = useState<ConnectedGamepadSummary[]>([]);
  const lastStatesRef = useRef<Map<number, RemoteGamepadInputEvent>>(new Map());
  const dispatchRef = useRef(dispatchEvents);
  dispatchRef.current = dispatchEvents;

  const streamGamepad = active && appForegroundActive;

  useEffect(() => {
    const syncConnectedList = () => {
      if (typeof navigator === 'undefined' || typeof navigator.getGamepads !== 'function') {
        return;
      }
      const pads = Array.from(navigator.getGamepads() ?? []).filter(
        (gp): gp is Gamepad => Boolean(gp && gp.connected),
      );
      setConnectedGamepads((prev) => {
        if (prev.length === pads.length && prev.every((item, i) => item.index === pads[i]!.index && item.id === pads[i]!.id)) {
          return prev;
        }
        return pads.map((gp) => ({ index: gp.index, id: gp.id }));
      });
    };
    // Android WebView lazily starts Chromium Gamepad/Sensors threads on the first
    // navigator.getGamepads() call; defer querying Web Gamepad when native bridge handles input.
    if (!hasNativeGamepadBridge()) {
      syncConnectedList();
    }
    window.addEventListener('gamepadconnected', syncConnectedList);
    window.addEventListener('gamepaddisconnected', syncConnectedList);
    return () => {
      window.removeEventListener('gamepadconnected', syncConnectedList);
      window.removeEventListener('gamepaddisconnected', syncConnectedList);
    };
  }, []);

  useEffect(() => {
    if (!streamGamepad) {
      window.ZTermGamepad?.setCaptureActive?.(false);
      if (lastStatesRef.current.size > 0) {
        for (const padIndex of lastStatesRef.current.keys()) {
          dispatchRef.current([buildGamepadDisconnectEvent(padIndex)]);
        }
        lastStatesRef.current.clear();
      }
      return undefined;
    }

    window.ZTermGamepad?.setCaptureActive?.(true);
    let rafId = 0;
    let disposed = false;

    const hasConnectedWebGamepad = () => {
      if (typeof navigator === 'undefined' || typeof navigator.getGamepads !== 'function') {
        return false;
      }
      const pads = navigator.getGamepads() ?? [];
      for (const gp of pads) {
        if (gp && gp.connected) return true;
      }
      return false;
    };

    const pushState = (nextEvent: RemoteGamepadInputEvent, padLabel?: string) => {
      const prev = lastStatesRef.current.get(nextEvent.padIndex);
      if (areGamepadEventsEqual(prev, nextEvent)) {
        return;
      }
      if (!nextEvent.connected) {
        lastStatesRef.current.delete(nextEvent.padIndex);
      } else {
        lastStatesRef.current.set(nextEvent.padIndex, nextEvent);
        if (padLabel) {
          setConnectedGamepads((list) => (
            list.some((item) => item.index === nextEvent.padIndex)
              ? list
              : [...list, { index: nextEvent.padIndex, id: padLabel }]
          ));
        }
      }
      dispatchRef.current([nextEvent]);
    };

    window.__ztermNativeGamepadEvent = (event, id) => {
      if (disposed || !event || event.kind !== 'gamepad') return;
      pushState(event, id);
    };

    const poll = () => {
      rafId = 0;
      if (disposed) return;
      const activeIndices = new Set<number>();
      if (typeof navigator !== 'undefined' && typeof navigator.getGamepads === 'function') {
        const pads = navigator.getGamepads() ?? [];
        for (const gp of pads) {
          if (!gp || !gp.connected) continue;
          activeIndices.add(gp.index);
          const mapped = projectWebGamepadToInputEvent(gp);
          pushState(mapped, gp.id);
        }
        for (const knownIdx of Array.from(lastStatesRef.current.keys())) {
          if (!activeIndices.has(knownIdx)) {
            const hadNativeRecent = knownIdx === 0 && activeIndices.size === 0;
            // Web Gamepad API disconnects emit zeroed event when no longer present.
            if (!hadNativeRecent) {
              pushState(buildGamepadDisconnectEvent(knownIdx));
            }
          }
        }
      }
      if (activeIndices.size > 0) {
        rafId = window.requestAnimationFrame(poll);
      }
    };

    const ensureWebGamepadPolling = () => {
      if (disposed || rafId !== 0 || !hasConnectedWebGamepad()) return;
      rafId = window.requestAnimationFrame(poll);
    };

    const onGamepadChange = () => {
      if (hasConnectedWebGamepad()) {
        ensureWebGamepadPolling();
      } else if (rafId !== 0) {
        window.cancelAnimationFrame(rafId);
        rafId = 0;
        // Flush any disconnect transitions on the next synchronous poll check.
        poll();
      }
    };

    if (!hasNativeGamepadBridge()) {
      ensureWebGamepadPolling();
    }
    window.addEventListener('gamepadconnected', onGamepadChange);
    window.addEventListener('gamepaddisconnected', onGamepadChange);

    return () => {
      disposed = true;
      window.removeEventListener('gamepadconnected', onGamepadChange);
      window.removeEventListener('gamepaddisconnected', onGamepadChange);
      if (rafId !== 0) {
        window.cancelAnimationFrame(rafId);
        rafId = 0;
      }
      delete window.__ztermNativeGamepadEvent;
      window.ZTermGamepad?.setCaptureActive?.(false);
      for (const padIndex of Array.from(lastStatesRef.current.keys())) {
        dispatchRef.current([buildGamepadDisconnectEvent(padIndex)]);
      }
      lastStatesRef.current.clear();
    };
  }, [streamGamepad]);

  return { connectedGamepads };
}
