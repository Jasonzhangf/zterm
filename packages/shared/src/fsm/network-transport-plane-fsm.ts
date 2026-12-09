/**
 * Pure zero-IO declarative table-driven FSM operator for the decoupled network transport plane:
 * separates low-latency small-packet input/control lane from bulk video media,
 * governs DataChannel backpressure (16 KiB limit), and enforces explicit failover.
 */

import type { FsmEnabledOp } from './index';
import {
  evaluateEnabledOpsTable,
  evaluateFsmTable,
  type FsmEnabledOpRow,
  type FsmTransitionRow,
} from './table-engine';

export type NetworkTransportPlaneState =
  | 'DISCONNECTED'
  | 'CONTROL_WS_ONLY'
  | 'FAST_DATACHANNEL_OPEN'
  | 'FAST_DATACHANNEL_BACKPRESSURED'
  | 'DEGRADED_WS_FALLBACK';

export type NetworkTransportPlaneOp =
  | 'sendSmallPacketFast'
  | 'sendControlWs'
  | 'upgradeToDataChannel'
  | 'dropCoalescableMove'
  | 'resetPlane';

export type EnabledNetworkTransportPlaneOp = FsmEnabledOp<NetworkTransportPlaneOp>;

export interface NetworkTransportPlaneMemory {
  state: NetworkTransportPlaneState;
  controlWsOpen: boolean;
  fastDataChannelOpen: boolean;
  reliableDataChannelOpen: boolean;
  bufferedBytes: number;
  highWaterBytes: number;
  enteredStateAtMs: number;
  lastTransitionReason: string | null;
}

export type NetworkTransportPlaneEvent =
  | { type: 'CONTROL_WS_OPENED' }
  | { type: 'CONTROL_WS_CLOSED' }
  | { type: 'FAST_DC_OPENED' }
  | { type: 'RELIABLE_DC_OPENED' }
  | { type: 'DC_CLOSED' }
  | { type: 'BUFFERED_BYTES_UPDATED'; bufferedBytes: number }
  | { type: 'RESET' };

export const DEFAULT_FAST_DC_HIGH_WATER_BYTES = 16 * 1024;

export function createInitialNetworkTransportPlaneMemory(
  nowMs = Date.now(),
  highWaterBytes = DEFAULT_FAST_DC_HIGH_WATER_BYTES,
): NetworkTransportPlaneMemory {
  return {
    state: 'DISCONNECTED',
    controlWsOpen: false,
    fastDataChannelOpen: false,
    reliableDataChannelOpen: false,
    bufferedBytes: 0,
    highWaterBytes,
    enteredStateAtMs: nowMs,
    lastTransitionReason: null,
  };
}

export const NETWORK_TRANSPORT_PLANE_ENABLED_OPS_TABLE: readonly FsmEnabledOpRow<
  NetworkTransportPlaneState,
  NetworkTransportPlaneMemory,
  NetworkTransportPlaneOp
>[] = [
  {
    op: 'sendSmallPacketFast',
    allowedStates: ['FAST_DATACHANNEL_OPEN'],
    disabledReason: (m) => `fast DC not ready (${m.state})`,
  },
  {
    op: 'sendControlWs',
    allowedStates: '*',
    guard: (m) => m.controlWsOpen,
    disabledReason: 'control WS closed',
  },
  {
    op: 'upgradeToDataChannel',
    allowedStates: '*',
    guard: (m) => m.controlWsOpen && !m.fastDataChannelOpen,
    disabledReason: 'already on DC or control WS closed',
  },
  {
    op: 'dropCoalescableMove',
    allowedStates: ['FAST_DATACHANNEL_BACKPRESSURED'],
    disabledReason: 'not backpressured',
  },
  {
    op: 'resetPlane',
    allowedStates: [
      'CONTROL_WS_ONLY',
      'FAST_DATACHANNEL_OPEN',
      'FAST_DATACHANNEL_BACKPRESSURED',
      'DEGRADED_WS_FALLBACK',
    ],
    disabledReason: 'already DISCONNECTED',
  },
];

function deriveTransportPlaneState(m: NetworkTransportPlaneMemory): NetworkTransportPlaneState {
  if (m.fastDataChannelOpen || m.reliableDataChannelOpen) {
    return m.bufferedBytes >= m.highWaterBytes
      ? 'FAST_DATACHANNEL_BACKPRESSURED'
      : 'FAST_DATACHANNEL_OPEN';
  }
  if (m.controlWsOpen) {
    return m.lastTransitionReason?.includes('DataChannel')
      ? 'DEGRADED_WS_FALLBACK'
      : 'CONTROL_WS_ONLY';
  }
  return 'DISCONNECTED';
}

function finalizePlaneMemory(
  prev: NetworkTransportPlaneMemory,
  draft: NetworkTransportPlaneMemory,
  nowMs: number,
): NetworkTransportPlaneMemory {
  const nextState = deriveTransportPlaneState(draft);
  return {
    ...draft,
    state: nextState,
    enteredStateAtMs: nextState !== prev.state ? nowMs : prev.enteredStateAtMs,
  };
}

export const NETWORK_TRANSPORT_PLANE_TRANSITION_TABLE: readonly FsmTransitionRow<
  NetworkTransportPlaneState,
  NetworkTransportPlaneMemory,
  NetworkTransportPlaneEvent,
  number
>[] = [
  {
    from: '*',
    on: 'CONTROL_WS_OPENED',
    reduce: (m, _e, nowMs) => finalizePlaneMemory(m, { ...m, controlWsOpen: true, lastTransitionReason: '控制面 WebSocket 已连接' }, nowMs),
  },
  {
    from: '*',
    on: 'CONTROL_WS_CLOSED',
    reduce: (m, _e, nowMs) => finalizePlaneMemory(m, { ...m, controlWsOpen: false, lastTransitionReason: '控制面 WebSocket 断开' }, nowMs),
  },
  {
    from: '*',
    on: 'FAST_DC_OPENED',
    reduce: (m, _e, nowMs) => finalizePlaneMemory(m, { ...m, fastDataChannelOpen: true, bufferedBytes: 0, lastTransitionReason: '低延迟小包 DataChannel 已就绪' }, nowMs),
  },
  {
    from: '*',
    on: 'RELIABLE_DC_OPENED',
    reduce: (m, _e, nowMs) => finalizePlaneMemory(m, { ...m, reliableDataChannelOpen: true, lastTransitionReason: '可靠输入 DataChannel 已就绪' }, nowMs),
  },
  {
    from: '*',
    on: 'DC_CLOSED',
    reduce: (m, _e, nowMs) => finalizePlaneMemory(m, {
      ...m,
      fastDataChannelOpen: false,
      reliableDataChannelOpen: false,
      bufferedBytes: 0,
      lastTransitionReason: 'DataChannel 已关闭，退回控制面 WS',
    }, nowMs),
  },
  {
    from: '*',
    on: 'BUFFERED_BYTES_UPDATED',
    reduce: (m, e, nowMs) => {
      const bytes = e.type === 'BUFFERED_BYTES_UPDATED' ? Math.max(0, Math.round(e.bufferedBytes)) : m.bufferedBytes;
      return finalizePlaneMemory(m, {
        ...m,
        bufferedBytes: bytes,
        lastTransitionReason: bytes >= m.highWaterBytes ? '小包通道触及 16KiB 背压水位' : '小包通道背压解除',
      }, nowMs);
    },
  },
  {
    from: '*',
    on: 'RESET',
    reduce: (m, _e, nowMs) => createInitialNetworkTransportPlaneMemory(nowMs, m.highWaterBytes),
  },
];

export function enabledNetworkTransportPlaneOperations(
  memory: NetworkTransportPlaneMemory,
): EnabledNetworkTransportPlaneOp[] {
  return evaluateEnabledOpsTable(NETWORK_TRANSPORT_PLANE_ENABLED_OPS_TABLE, memory, undefined);
}

export function applyNetworkTransportPlaneEvent(
  memory: NetworkTransportPlaneMemory,
  event: NetworkTransportPlaneEvent,
  nowMs = Date.now(),
): { memory: NetworkTransportPlaneMemory; activeLane: 'fast-dc' | 'reliable-dc' | 'control-ws' | 'none' } {
  const { memory: next } = evaluateFsmTable(NETWORK_TRANSPORT_PLANE_TRANSITION_TABLE, memory, event, nowMs);
  const activeLane = next.state === 'FAST_DATACHANNEL_OPEN'
    ? (next.fastDataChannelOpen ? 'fast-dc' : 'reliable-dc')
    : next.controlWsOpen
      ? 'control-ws'
      : 'none';
  return { memory: next, activeLane };
}
