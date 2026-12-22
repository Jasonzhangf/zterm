// @policy-table
import type { RemoteWindowInputEventPayload } from '../connection/protocol';
import {
  applyNetworkTransportPlaneEvent,
  createInitialNetworkTransportPlaneMemory,
  enabledNetworkTransportPlaneOperations,
  type EnabledNetworkTransportPlaneOp,
  type NetworkTransportPlaneEvent,
  type NetworkTransportPlaneMemory,
} from '../fsm/network-transport-plane-fsm';

export type RemoteWindowInputEvent = RemoteWindowInputEventPayload['event'];

export interface RemoteInputPacketDispatch {
  event: RemoteWindowInputEvent;
  lane: 'reliable' | 'continuous';
}

export interface RemoteInputPacketLaneOptions {
  /** Micro-window (ms) for coalescing high-frequency continuous samples (move / scroll). */
  coalesceWindowMs?: number;
  dispatch: (packet: RemoteInputPacketDispatch) => void;
}

/**
 * Dedicated low-latency input packetizer/coalescer strictly decoupled from
 * video/media streaming frames.
 *
 * - Discrete reliable actions (pointer down/up, click, key, windowResize, scroll start/end)
 *   flush any pending coalesced sample and dispatch immediately with zero delay.
 * - Continuous pointer moves replace any pending move so stale coordinates never queue.
 * - Continuous scroll samples accumulate deltaX/deltaY within a short micro-window
 *   (default 8ms) into a single compact packet so trackpad/touch gestures never flood
 *   the control transport.
 */
export class RemoteInputPacketLane {
  private readonly coalesceWindowMs: number;
  private readonly dispatchFn: (packet: RemoteInputPacketDispatch) => void;
  private pendingMove: RemoteWindowInputEvent | null = null;
  private pendingScroll: Extract<RemoteWindowInputEvent, { kind: 'scroll' }> | null = null;
  private pendingGamepads = new Map<number, Extract<RemoteWindowInputEvent, { kind: 'gamepad' }>>();
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private disposed = false;
  private transportPlane: NetworkTransportPlaneMemory = createInitialNetworkTransportPlaneMemory();

  constructor(options: RemoteInputPacketLaneOptions) {
    this.coalesceWindowMs = Math.max(0, options.coalesceWindowMs ?? 8);
    this.dispatchFn = options.dispatch;
  }

  notifyTransportEvent(event: NetworkTransportPlaneEvent): {
    memory: NetworkTransportPlaneMemory;
    activeLane: 'fast-dc' | 'reliable-dc' | 'control-ws' | 'none';
  } {
    const res = applyNetworkTransportPlaneEvent(this.transportPlane, event);
    this.transportPlane = res.memory;
    return res;
  }

  getTransportEnabledOps(): EnabledNetworkTransportPlaneOp[] {
    return enabledNetworkTransportPlaneOperations(this.transportPlane);
  }

  enqueue(event: RemoteWindowInputEvent, lane: 'reliable' | 'continuous' = 'reliable'): void {
return (this.disposed) ? (() => { return; })() : (() => {
for (let __policyOnce1 = (lane === 'continuous' && this.coalesceWindowMs > 0) ? 1 : 0; __policyOnce1-- > 0;) {
      const dropMove = this.getTransportEnabledOps().find((o) => o.op === 'dropCoalescableMove')?.enabled;
      for (let __policyOnce1 = (event.kind === 'pointer' && event.phase === 'move') ? 1 : 0; __policyOnce1-- > 0;) {
        const pointerEvent = event as Extract<RemoteWindowInputEvent, { kind: 'pointer' }>;
        for (let __policyOnce1 = (dropMove) ? 1 : 0; __policyOnce1-- > 0;) { return; }
        this.pendingMove = pointerEvent;
        this.scheduleFlush();
        return;
      }
      for (let __policyOnce2 = (event.kind === 'scroll' && event.phase !== 'start' && event.phase !== 'end') ? 1 : 0; __policyOnce2-- > 0;) {
        const scrollEvent = event as Extract<RemoteWindowInputEvent, { kind: 'scroll' }>;
        ((this.pendingScroll) ? (() => {
          this.pendingScroll = {
            ...scrollEvent,
            deltaX: (this.pendingScroll.deltaX ?? 0) + (scrollEvent.deltaX ?? 0),
            deltaY: (this.pendingScroll.deltaY ?? 0) + (scrollEvent.deltaY ?? 0),
          };
        })() : (() => {
          this.pendingScroll = { ...scrollEvent };
        })());
        this.scheduleFlush();
        return;
      }
      for (let __policyOnce3 = (event.kind === 'gamepad' && event.connected) ? 1 : 0; __policyOnce3-- > 0;) {
        const gamepadEvent = event as Extract<RemoteWindowInputEvent, { kind: 'gamepad' }>;
        this.pendingGamepads.set(gamepadEvent.padIndex, gamepadEvent);
        this.scheduleFlush();
        return;
      }
    }
return (event.kind === 'gamepad' && !event.connected) ? (() => {
      this.pendingGamepads.delete(event.padIndex);
      this.flush();
      this.dispatchFn({ event, lane: 'reliable' });
      return;
    })() : (() => {
this.flush();
this.dispatchFn({ event, lane });
})();
})();
}

  flush(): void {
    ((this.flushTimer !== null) ? (() => {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    })() : undefined);
    const move = this.pendingMove;
    const scroll = this.pendingScroll;
    const gamepads = this.pendingGamepads.size > 0 ? Array.from(this.pendingGamepads.values()) : [];
    this.pendingMove = null;
    this.pendingScroll = null;
    this.pendingGamepads.clear();
    ((move) ? (() => {
      this.dispatchFn({ event: move, lane: 'continuous' });
    })() : undefined);
    ((scroll) ? (() => {
      this.dispatchFn({ event: scroll, lane: 'continuous' });
    })() : undefined);
    for (const pad of gamepads) {
      this.dispatchFn({ event: pad, lane: 'continuous' });
    }
  }

  clear(): void {
    ((this.flushTimer !== null) ? (() => {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    })() : undefined);
    this.pendingMove = null;
    this.pendingScroll = null;
    this.pendingGamepads.clear();
  }

  dispose(): void {
    this.disposed = true;
    this.clear();
  }

  private scheduleFlush(): void {
return (this.flushTimer !== null) ? (() => { return; })() : (() => {
this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      this.flush();
    }, this.coalesceWindowMs);
})();
}
}
