/**
 * Pure zero-IO client physical transport + mux channel lifecycle operator.
 * Enforces strict generation isolation and atomic mux channel open/close.
 * Runtime truth is owned by the pure Rust circuit module
 * `zterm_network::client_transport_mux` through zero-import `network_wasm`;
 * exported tables below are compatibility/audit data only.
 */

import type { FsmEnabledOp } from './index';
import { evalNetworkWasm } from '../remote-window/zterm-network-wasm.js';

export type ClientTransportState = 'DISCONNECTED' | 'CONNECTING' | 'OPEN' | 'BACKPRESSURED' | 'CLOSING';
export type MuxChannelState = 'CLOSED' | 'OPENING' | 'OPEN' | 'CLOSING';

export type ClientTransportMuxOp =
  | 'connect'
  | 'openChannel'
  | 'sendFrame'
  | 'closeChannel'
  | 'disconnect';

export type EnabledClientTransportMuxOp = FsmEnabledOp<ClientTransportMuxOp>;

export interface ClientTransportMuxMemory {
  transportState: ClientTransportState;
  generation: number;
  channels: Readonly<Record<string, MuxChannelState>>;
  enteredStateAtMs: number;
  lastError: string | null;
}

export interface ClientTransportMuxEvalContext {
  nowMs: number;
  channelId?: string;
}

export type ClientTransportMuxEvent =
  | { type: 'CONNECT' }
  | { type: 'TRANSPORT_OPENED'; generation: number }
  | { type: 'BACKPRESSURE_HIGH'; generation: number }
  | { type: 'BACKPRESSURE_CLEARED'; generation: number }
  | { type: 'TRANSPORT_CLOSED'; generation: number; reason?: string }
  | { type: 'CHANNEL_OPEN_START'; channelId: string }
  | { type: 'CHANNEL_OPEN_ACK'; generation: number; channelId: string }
  | { type: 'CHANNEL_OPEN_FAILED'; generation: number; channelId: string; reason: string }
  | { type: 'CHANNEL_CLOSE'; channelId: string };

export interface ClientTransportMuxTransitionPlan {
  fromTransportState: ClientTransportState;
  nextTransportState: ClientTransportState;
  eventType: ClientTransportMuxEvent['type'];
  shouldDropPhantomChannelId?: string;
  shouldResetAllChannels: boolean;
  reason: string;
  nextMemory: ClientTransportMuxMemory;
}

export type ClientTransportMuxTransitionResult =
  | { ok: true; plan: ClientTransportMuxTransitionPlan }
  | { ok: false; reason: string };

export const CLIENT_TRANSPORT_MUX_ENABLED_OPS_TABLE: readonly {
  readonly op: ClientTransportMuxOp;
  readonly allowedStates: readonly ClientTransportState[] | '*';
}[] = Object.freeze([
  { op: 'connect', allowedStates: ['DISCONNECTED'] },
  { op: 'openChannel', allowedStates: ['OPEN', 'BACKPRESSURED'] },
  { op: 'sendFrame', allowedStates: ['OPEN'] },
  { op: 'closeChannel', allowedStates: '*' },
  { op: 'disconnect', allowedStates: ['CONNECTING', 'OPEN', 'BACKPRESSURED'] },
]);

export const CLIENT_TRANSPORT_MUX_TRANSITION_TABLE: readonly {
  readonly from: ClientTransportState | readonly ClientTransportState[] | '*';
  readonly on: ClientTransportMuxEvent['type'] | readonly ClientTransportMuxEvent['type'][];
}[] = Object.freeze([
  {
    from: '*',
    on: [
      'TRANSPORT_OPENED',
      'BACKPRESSURE_HIGH',
      'BACKPRESSURE_CLEARED',
      'TRANSPORT_CLOSED',
      'CHANNEL_OPEN_ACK',
      'CHANNEL_OPEN_FAILED',
    ],
  },
  { from: 'DISCONNECTED', on: 'CONNECT' },
  { from: 'CONNECTING', on: ['TRANSPORT_OPENED', 'TRANSPORT_CLOSED'] },
  {
    from: ['OPEN', 'BACKPRESSURED'],
    on: ['BACKPRESSURE_HIGH', 'BACKPRESSURE_CLEARED', 'TRANSPORT_CLOSED', 'CHANNEL_OPEN_START'],
  },
  { from: 'CLOSING', on: 'TRANSPORT_CLOSED' },
  { from: '*', on: ['CHANNEL_OPEN_ACK', 'CHANNEL_OPEN_FAILED', 'CHANNEL_CLOSE'] },
]);

export function createInitialClientTransportMuxMemory(nowMs = Date.now()): ClientTransportMuxMemory {
  return {
    transportState: 'DISCONNECTED',
    generation: 0,
    channels: {},
    enteredStateAtMs: nowMs,
    lastError: null,
  };
}

export function enabledClientTransportMuxOperations(
  memory: ClientTransportMuxMemory,
  ctx: ClientTransportMuxEvalContext,
): EnabledClientTransportMuxOp[] {
  const outcome = evalNetworkWasm<
    { memory: ClientTransportMuxMemory; ctx: ClientTransportMuxEvalContext },
    { operations: EnabledClientTransportMuxOp[] }
  >('client_transport_mux_enabled_ops', { memory, ctx });
  return outcome.operations;
}

export function evaluateClientTransportMuxTransition(
  memory: ClientTransportMuxMemory,
  event: ClientTransportMuxEvent,
  ctx: ClientTransportMuxEvalContext,
): ClientTransportMuxTransitionResult {
  return evalNetworkWasm<
    { memory: ClientTransportMuxMemory; event: ClientTransportMuxEvent; ctx: ClientTransportMuxEvalContext },
    ClientTransportMuxTransitionResult
  >('client_transport_mux_transition', { memory, event, ctx });
}

export function applyClientTransportMuxEvent(
  memory: ClientTransportMuxMemory,
  event: ClientTransportMuxEvent,
  ctx: ClientTransportMuxEvalContext,
): { memory: ClientTransportMuxMemory; plan?: ClientTransportMuxTransitionPlan; refusedReason?: string } {
  const result = evaluateClientTransportMuxTransition(memory, event, ctx);
  return result.ok
    ? { memory: result.plan.nextMemory, plan: result.plan }
    : { memory, refusedReason: result.reason };
}