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
if ((this.disposed)) return undefined;
if ((lane === 'continuous' && this.coalesceWindowMs > 0)) {
      const dropMove = this.getTransportEnabledOps().find((o) => o.op === 'dropCoalescableMove')?.enabled;
      if ((event.kind === 'pointer' && event.phase === 'move')) {
        const pointerEvent = event as Extract<RemoteWindowInputEvent, { kind: 'pointer' }>;
        if ((dropMove)) { return; }
        this.pendingMove = pointerEvent;
        this.scheduleFlush();
        return;
      }
      if ((event.kind === 'scroll' && event.phase !== 'start' && event.phase !== 'end')) {
        const scrollEvent = event as Extract<RemoteWindowInputEvent, { kind: 'scroll' }>;
                if ((this.pendingScroll)) this.pendingScroll = {
            ...scrollEvent,
            deltaX: (this.pendingScroll.deltaX ?? 0) + (scrollEvent.deltaX ?? 0),
            deltaY: (this.pendingScroll.deltaY ?? 0) + (scrollEvent.deltaY ?? 0),
          };
        else this.pendingScroll = { ...scrollEvent };
        this.scheduleFlush();
        return;
      }
      if ((event.kind === 'gamepad' && event.connected)) {
        const gamepadEvent = event as Extract<RemoteWindowInputEvent, { kind: 'gamepad' }>;
        this.pendingGamepads.set(gamepadEvent.padIndex, gamepadEvent);
        this.scheduleFlush();
        return;
      }
    }
if ((event.kind === 'gamepad' && !event.connected)) {
this.pendingGamepads.delete(event.padIndex);
this.flush();
this.dispatchFn({ event, lane: 'reliable' });
return;
}
this.flush(lane === 'reliable' ? 'reliable' : undefined);
this.dispatchFn({ event, lane });
return undefined;
}

  flush(overrideLane?: 'reliable' | 'continuous'): void {
        if ((this.flushTimer !== null)) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    const effectiveLane = overrideLane ?? 'continuous';
    const move = this.pendingMove;
    const scroll = this.pendingScroll;
    const gamepads = this.pendingGamepads.size > 0 ? Array.from(this.pendingGamepads.values()) : [];
    this.pendingMove = null;
    this.pendingScroll = null;
    this.pendingGamepads.clear();
        if ((move)) this.dispatchFn({ event: move, lane: effectiveLane });
        if ((scroll)) this.dispatchFn({ event: scroll, lane: effectiveLane });
    for (const pad of gamepads) this.dispatchFn({ event: pad, lane: effectiveLane });
  }

  clear(): void {
        if ((this.flushTimer !== null)) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    this.pendingMove = null;
    this.pendingScroll = null;
    this.pendingGamepads.clear();
  }

  dispose(): void {
    this.disposed = true;
    this.clear();
  }

  private scheduleFlush(): void {
if ((this.flushTimer !== null)) return undefined;
this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      this.flush();
    }, this.coalesceWindowMs);
return undefined;
}
}
