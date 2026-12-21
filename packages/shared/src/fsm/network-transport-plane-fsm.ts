/**
 * Pure zero-IO network transport plane FSM operator: separates low-latency
 * small-packet input/control lane from bulk video media, governs DataChannel
 * backpressure (16 KiB limit), and enforces explicit failover.
 *
 * Runtime truth is owned by the pure Rust circuit module
 * `zterm_network::network_transport_plane` through zero-import `network_wasm`;
 * exported tables below are compatibility/audit data only.
 */

import type { FsmEnabledOp } from './index';
import { evalNetworkWasm } from '../remote-window/zterm-network-wasm.js';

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

export const NETWORK_TRANSPORT_PLANE_ENABLED_OPS_TABLE: readonly {
  readonly op: NetworkTransportPlaneOp;
  readonly allowedStates: readonly NetworkTransportPlaneState[] | '*';
}[] = Object.freeze([
  { op: 'sendSmallPacketFast', allowedStates: ['FAST_DATACHANNEL_OPEN'] },
  { op: 'sendControlWs', allowedStates: '*' },
  { op: 'upgradeToDataChannel', allowedStates: '*' },
  { op: 'dropCoalescableMove', allowedStates: ['FAST_DATACHANNEL_BACKPRESSURED'] },
  { op: 'resetPlane', allowedStates: ['CONTROL_WS_ONLY', 'FAST_DATACHANNEL_OPEN', 'FAST_DATACHANNEL_BACKPRESSURED', 'DEGRADED_WS_FALLBACK'] },
]);

export const NETWORK_TRANSPORT_PLANE_TRANSITION_TABLE: readonly {
  readonly from: '*';
  readonly on: NetworkTransportPlaneEvent['type'];
}[] = Object.freeze([
  { from: '*', on: 'CONTROL_WS_OPENED' },
  { from: '*', on: 'CONTROL_WS_CLOSED' },
  { from: '*', on: 'FAST_DC_OPENED' },
  { from: '*', on: 'RELIABLE_DC_OPENED' },
  { from: '*', on: 'DC_CLOSED' },
  { from: '*', on: 'BUFFERED_BYTES_UPDATED' },
  { from: '*', on: 'RESET' },
]);

export function enabledNetworkTransportPlaneOperations(
  memory: NetworkTransportPlaneMemory,
): EnabledNetworkTransportPlaneOp[] {
  const outcome = evalNetworkWasm<
    { memory: NetworkTransportPlaneMemory },
    { operations: EnabledNetworkTransportPlaneOp[] }
  >('network_transport_plane_enabled_ops', { memory });
  return outcome.operations;
}

type ActivePlaneLane = 'fast-dc' | 'reliable-dc' | 'control-ws' | 'none';

export function applyNetworkTransportPlaneEvent(
  memory: NetworkTransportPlaneMemory,
  event: NetworkTransportPlaneEvent,
  nowMs = Date.now(),
): { memory: NetworkTransportPlaneMemory; activeLane: ActivePlaneLane } {
  return evalNetworkWasm<
    { memory: NetworkTransportPlaneMemory; event: NetworkTransportPlaneEvent; ctx: { nowMs: number } },
    { memory: NetworkTransportPlaneMemory; activeLane: ActivePlaneLane }
  >('network_transport_plane_transition', { memory, event, ctx: { nowMs } });
}
