// @policy-table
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

type NativeGamepadHandler = (event: RemoteGamepadInputEvent, id?: string) => void;
const nativeGamepadConsumers = new Map<symbol, NativeGamepadHandler>();
let nativeGamepadEventSeen = false;

function installNativeGamepadDispatcher(): void {
return (typeof window === 'undefined') ? (() => { return; })() : (() => {
window.__ztermNativeGamepadEvent = (event, id) => {
return (!event || event.kind !== 'gamepad') ? (() => { return; })() : (() => {
nativeGamepadEventSeen = true;
const handlers = Array.from(nativeGamepadConsumers.values());
const active = handlers[handlers.length - 1];
active?.(event, id);
})();
};
})();
}

function registerNativeGamepadConsumer(id: symbol, handler: NativeGamepadHandler): void {
  const wasEmpty = nativeGamepadConsumers.size === 0;
  nativeGamepadConsumers.set(id, handler);
  ((wasEmpty || typeof window.__ztermNativeGamepadEvent !== 'function') ? (() => {
    installNativeGamepadDispatcher();
  })() : undefined);
  window.ZTermGamepad?.setCaptureActive?.(true);
}

function unregisterNativeGamepadConsumer(id: symbol): void {
const existed = nativeGamepadConsumers.delete(id);
return (!existed) ? (() => { return; })() : (() => {
((nativeGamepadConsumers.size === 0) ? (() => {
    ((typeof window !== 'undefined') ? (() => {
      delete window.__ztermNativeGamepadEvent;
      window.ZTermGamepad?.setCaptureActive?.(false);
    })() : undefined);
    nativeGamepadEventSeen = false;
  })() : undefined);
})();
}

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
return (typeof navigator === 'undefined' || typeof navigator.getGamepads !== 'function') ? (() => {
        return;
      })() : (() => {
const pads = Array.from(navigator.getGamepads() ?? []).filter(
        (gp): gp is Gamepad => Boolean(gp && gp.connected),
      );
setConnectedGamepads((prev) => {
return (prev.length === pads.length && prev.every((item, i) => item.index === pads[i]!.index && item.id === pads[i]!.id)) ? (() => {
          return prev;
        })() : (() => {
return pads.map((gp) => ({ index: gp.index, id: gp.id }));
})();
});
})();
};
    // Android WebView lazily starts Chromium Gamepad/Sensors threads on the first
    // navigator.getGamepads() call; defer querying Web Gamepad when native bridge handles input.
    ((!hasNativeGamepadBridge()) ? (() => {
      syncConnectedList();
    })() : undefined);
    window.addEventListener('gamepadconnected', syncConnectedList);
    window.addEventListener('gamepaddisconnected', syncConnectedList);
    return () => {
      window.removeEventListener('gamepadconnected', syncConnectedList);
      window.removeEventListener('gamepaddisconnected', syncConnectedList);
    };
  }, []);

  useEffect(() => {
return (!streamGamepad) ? (() => {
      ((lastStatesRef.current.size > 0) ? (() => {
        for (const padIndex of lastStatesRef.current.keys()) {
          dispatchRef.current([buildGamepadDisconnectEvent(padIndex)]);
        }
        lastStatesRef.current.clear();
      })() : undefined);
      return undefined;
    })() : (() => {
const consumerId = Symbol('remote-window-gamepad');
let rafId = 0;
let disposed = false;
const hasConnectedWebGamepad = () => {
return (typeof navigator === 'undefined' || typeof navigator.getGamepads !== 'function') ? (() => {
        return false;
      })() : (() => {
const pads = navigator.getGamepads() ?? [];
for (const gp of pads) {
        for (let __policyOnce5 = (gp && gp.connected) ? 1 : 0; __policyOnce5-- > 0;) { return true; }
      }
return false;
})();
};
const pushState = (nextEvent: RemoteGamepadInputEvent, padLabel?: string) => {
const prev = lastStatesRef.current.get(nextEvent.padIndex);
return (areGamepadEventsEqual(prev, nextEvent)) ? (() => {
        return;
      })() : (() => {
((!nextEvent.connected) ? (() => {
        lastStatesRef.current.delete(nextEvent.padIndex);
      })() : (() => {
        lastStatesRef.current.set(nextEvent.padIndex, nextEvent);
        ((padLabel) ? (() => {
          setConnectedGamepads((list) => (
            list.some((item) => item.index === nextEvent.padIndex)
              ? list
              : [...list, { index: nextEvent.padIndex, id: padLabel }]
          ));
        })() : undefined);
      })());
dispatchRef.current([nextEvent]);
})();
};
registerNativeGamepadConsumer(consumerId, (event, id) => {
return (disposed || !event || event.kind !== 'gamepad') ? (() => { return; })() : (() => {
pushState(event, id);
})();
});
const poll = () => {
rafId = 0;
return (disposed) ? (() => { return; })() : (nativeGamepadEventSeen) ? (() => {
        return;
      })() : (() => {
const activeIndices = new Set<number>();
for (let __policyOnce1 = (typeof navigator !== 'undefined' && typeof navigator.getGamepads === 'function') ? 1 : 0; __policyOnce1-- > 0;) {
        const pads = navigator.getGamepads() ?? [];
        __policyT1: for (const gp of pads) {
          for (let __policyOnce7 = (!gp || !gp.connected) ? 1 : 0; __policyOnce7-- > 0;) { continue __policyT1; }
          const liveGp = gp!;
          activeIndices.add(liveGp.index);
          const mapped = projectWebGamepadToInputEvent(liveGp);
          pushState(mapped, liveGp.id);
        }
        for (const knownIdx of Array.from(lastStatesRef.current.keys())) {
          ((!activeIndices.has(knownIdx)) ? (() => {
            const hadNativeRecent = knownIdx === 0 && activeIndices.size === 0;
            // Web Gamepad API disconnects emit zeroed event when no longer present.
            ((!hadNativeRecent) ? (() => {
              pushState(buildGamepadDisconnectEvent(knownIdx));
            })() : undefined);
          })() : undefined);
        }
      }
((activeIndices.size > 0) ? (() => {
        rafId = window.requestAnimationFrame(poll);
      })() : undefined);
})();
};
const ensureWebGamepadPolling = () => {
return (disposed || rafId !== 0 || nativeGamepadEventSeen || !hasConnectedWebGamepad()) ? (() => { return; })() : (() => {
rafId = window.requestAnimationFrame(poll);
})();
};
const onGamepadChange = () => {
      ((hasConnectedWebGamepad()) ? (() => {
        ensureWebGamepadPolling();
      })() : (() => { ((rafId !== 0) ? (() => {
        window.cancelAnimationFrame(rafId);
        rafId = 0;
        // Flush any disconnect transitions on the next synchronous poll check.
        poll();
      })() : undefined); })());
    };
((!hasNativeGamepadBridge()) ? (() => {
      ensureWebGamepadPolling();
    })() : undefined);
window.addEventListener('gamepadconnected', onGamepadChange);
window.addEventListener('gamepaddisconnected', onGamepadChange);
return () => {
      disposed = true;
      window.removeEventListener('gamepadconnected', onGamepadChange);
      window.removeEventListener('gamepaddisconnected', onGamepadChange);
      ((rafId !== 0) ? (() => {
        window.cancelAnimationFrame(rafId);
        rafId = 0;
      })() : undefined);
      unregisterNativeGamepadConsumer(consumerId);
      for (const padIndex of Array.from(lastStatesRef.current.keys())) {
        dispatchRef.current([buildGamepadDisconnectEvent(padIndex)]);
      }
      lastStatesRef.current.clear();
    };
})();
}, [streamGamepad]);

  return { connectedGamepads };
}
