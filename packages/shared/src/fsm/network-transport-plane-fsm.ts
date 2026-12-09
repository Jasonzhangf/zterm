/**
 * Pure zero-IO FSM operator for the decoupled network transport plane:
 * separates low-latency small-packet input/control lane from bulk video media,
 * governs DataChannel backpressure (16 KiB limit), and enforces explicit failover.
 */

import type { FsmEnabledOp } from './index';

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

export function enabledNetworkTransportPlaneOperations(
  memory: NetworkTransportPlaneMemory,
): EnabledNetworkTransportPlaneOp[] {
  const sendSmallPacketFast = memory.state === 'FAST_DATACHANNEL_OPEN';
  const sendControlWs = memory.controlWsOpen;
  const upgradeToDataChannel = memory.controlWsOpen && !memory.fastDataChannelOpen;
  const dropCoalescableMove = memory.state === 'FAST_DATACHANNEL_BACKPRESSURED';
  const resetPlane = memory.state !== 'DISCONNECTED';

  return [
    {
      op: 'sendSmallPacketFast',
      enabled: sendSmallPacketFast,
      ...(sendSmallPacketFast ? {} : { reason: `fast DC not ready (${memory.state})` }),
    },
    {
      op: 'sendControlWs',
      enabled: sendControlWs,
      ...(sendControlWs ? {} : { reason: 'control WS closed' }),
    },
    {
      op: 'upgradeToDataChannel',
      enabled: upgradeToDataChannel,
      ...(upgradeToDataChannel ? {} : { reason: 'already on DC or control WS closed' }),
    },
    {
      op: 'dropCoalescableMove',
      enabled: dropCoalescableMove,
      ...(dropCoalescableMove ? {} : { reason: 'not backpressured' }),
    },
    {
      op: 'resetPlane',
      enabled: resetPlane,
      ...(resetPlane ? {} : { reason: 'already DISCONNECTED' }),
    },
  ];
}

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

export function applyNetworkTransportPlaneEvent(
  memory: NetworkTransportPlaneMemory,
  event: NetworkTransportPlaneEvent,
  nowMs = Date.now(),
): { memory: NetworkTransportPlaneMemory; activeLane: 'fast-dc' | 'reliable-dc' | 'control-ws' | 'none' } {
  let next: NetworkTransportPlaneMemory = { ...memory };
  switch (event.type) {
    case 'CONTROL_WS_OPENED':
      next.controlWsOpen = true;
      next.lastTransitionReason = '控制面 WebSocket 已连接';
      break;
    case 'CONTROL_WS_CLOSED':
      next.controlWsOpen = false;
      next.lastTransitionReason = '控制面 WebSocket 断开';
      break;
    case 'FAST_DC_OPENED':
      next.fastDataChannelOpen = true;
      next.bufferedBytes = 0;
      next.lastTransitionReason = '低延迟小包 DataChannel 已就绪';
      break;
    case 'RELIABLE_DC_OPENED':
      next.reliableDataChannelOpen = true;
      next.lastTransitionReason = '可靠输入 DataChannel 已就绪';
      break;
    case 'DC_CLOSED':
      next.fastDataChannelOpen = false;
      next.reliableDataChannelOpen = false;
      next.bufferedBytes = 0;
      next.lastTransitionReason = 'DataChannel 已关闭，退回控制面 WS';
      break;
    case 'BUFFERED_BYTES_UPDATED':
      next.bufferedBytes = Math.max(0, Math.round(event.bufferedBytes));
      next.lastTransitionReason = next.bufferedBytes >= next.highWaterBytes
        ? '小包通道触及 16KiB 背压水位'
        : '小包通道背压解除';
      break;
    case 'RESET':
      next = createInitialNetworkTransportPlaneMemory(nowMs, memory.highWaterBytes);
      break;
  }
  const nextState = deriveTransportPlaneState(next);
  if (nextState !== memory.state) {
    next.state = nextState;
    next.enteredStateAtMs = nowMs;
  }
  const activeLane = next.state === 'FAST_DATACHANNEL_OPEN'
    ? (next.fastDataChannelOpen ? 'fast-dc' : 'reliable-dc')
    : next.controlWsOpen
      ? 'control-ws'
      : 'none';
  return { memory: next, activeLane };
}
