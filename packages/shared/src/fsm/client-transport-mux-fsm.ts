/**
 * Pure zero-IO declarative table-driven FSM operator for client physical transport + mux channel lifecycle.
 * Enforces strict generation isolation (stale generation callbacks are explicitly refused)
 * and atomic mux channel open/close (no phantom channels).
 */

import type { FsmEnabledOp } from './index';
import {
  evaluateEnabledOpsTable,
  evaluateFsmTable,
  type FsmEnabledOpRow,
  type FsmTransitionRow,
} from './table-engine';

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

type MuxTableMemory = ClientTransportMuxMemory & { state: ClientTransportState };
type MuxTableAction = {
  readonly reason: string;
  readonly shouldResetAllChannels: boolean;
  readonly shouldDropPhantomChannelId?: string;
};

export const CLIENT_TRANSPORT_MUX_ENABLED_OPS_TABLE: readonly FsmEnabledOpRow<
  ClientTransportState,
  MuxTableMemory,
  ClientTransportMuxOp,
  ClientTransportMuxEvalContext
>[] = [
  {
    op: 'connect',
    allowedStates: ['DISCONNECTED'],
    disabledReason: (m) => `already in ${m.transportState}`,
  },
  {
    op: 'openChannel',
    allowedStates: ['OPEN', 'BACKPRESSURED'],
    guard: (m, ctx) => {
      const ch = ctx.channelId ? m.channels[ctx.channelId] : undefined;
      return !ch || ch === 'CLOSED';
    },
    disabledReason: (m, ctx) => {
      const ch = ctx.channelId ? m.channels[ctx.channelId] : undefined;
      return `cannot open channel in transport=${m.transportState}, channel=${ch ?? 'none'}`;
    },
  },
  {
    op: 'sendFrame',
    allowedStates: ['OPEN'],
    guard: (m, ctx) => !ctx.channelId || m.channels[ctx.channelId] === 'OPEN',
    disabledReason: (m, ctx) => (m.transportState === 'BACKPRESSURED'
      ? 'transport backpressured'
      : `transport=${m.transportState}, channel=${(ctx.channelId ? m.channels[ctx.channelId] : undefined) ?? 'none'}`),
  },
  {
    op: 'closeChannel',
    allowedStates: '*',
    guard: (m, ctx) => {
      const ch = ctx.channelId ? m.channels[ctx.channelId] : undefined;
      return Boolean(ctx.channelId && ch && ch !== 'CLOSED');
    },
    disabledReason: 'channel not open',
  },
  {
    op: 'disconnect',
    allowedStates: ['CONNECTING', 'OPEN', 'BACKPRESSURED'],
    disabledReason: (m) => `already ${m.transportState}`,
  },
];

// @table:transitions object=ClientTransportMux module=client-transport-mux-fsm initial=MUX_DISCONNECTED
export const CLIENT_TRANSPORT_MUX_TRANSITION_SPEC = [
  { from: 'MUX_DISCONNECTED', op: 'CONNECT_REQUESTED', guard: '-', to: 'MUX_CONNECTING', emit: 'open_socket' },
  { from: 'MUX_CONNECTING', op: 'TRANSPORT_OPENED', guard: 'matching_generation', to: 'MUX_OPEN', emit: 'handshake_ready' },
  { from: 'MUX_OPEN', op: 'BACKPRESSURE_HIGH', guard: 'matching_generation', to: 'MUX_BACKPRESSURED', emit: 'pause_writes' },
  { from: 'MUX_BACKPRESSURED', op: 'BACKPRESSURE_DRAINED', guard: 'matching_generation', to: 'MUX_OPEN', emit: 'resume_writes' },
  { from: 'MUX_OPEN', op: 'CLOSE_REQUESTED', guard: '-', to: 'MUX_CLOSING', emit: 'drain_channels' },
  { from: 'MUX_BACKPRESSURED', op: 'CLOSE_REQUESTED', guard: '-', to: 'MUX_CLOSING', emit: 'drain_channels' },
  { from: 'MUX_CONNECTING', op: 'TRANSPORT_CLOSED', guard: 'matching_generation', to: 'MUX_DISCONNECTED', emit: 'drop_channels' },
  { from: 'MUX_OPEN', op: 'TRANSPORT_CLOSED', guard: 'matching_generation', to: 'MUX_DISCONNECTED', emit: 'drop_channels' },
  { from: 'MUX_CLOSING', op: 'TRANSPORT_CLOSED', guard: 'matching_generation', to: 'MUX_DISCONNECTED', emit: 'drop_channels' },
] as const;

export const CLIENT_TRANSPORT_MUX_TRANSITION_TABLE: readonly FsmTransitionRow<
  ClientTransportState,
  MuxTableMemory,
  ClientTransportMuxEvent,
  ClientTransportMuxEvalContext,
  MuxTableAction
>[] = [
  // Hard generation isolation row: stale callbacks from older physical sockets MUST be refused.
  {
    from: '*',
    on: ['TRANSPORT_OPENED', 'BACKPRESSURE_HIGH', 'BACKPRESSURE_CLEARED', 'TRANSPORT_CLOSED', 'CHANNEL_OPEN_ACK', 'CHANNEL_OPEN_FAILED'],
    guard: (m, e) => 'generation' in e && e.generation !== m.generation,
    refuse: (m, e) => `stale generation ${'generation' in e ? e.generation : '?'} ignored (active generation ${m.generation})`,
  },
  {
    from: 'DISCONNECTED',
    on: 'CONNECT',
    to: 'CONNECTING',
    reduce: (m, _e, ctx) => ({
      state: 'CONNECTING',
      transportState: 'CONNECTING',
      generation: m.generation + 1,
      channels: {},
      enteredStateAtMs: ctx.nowMs,
      lastError: null,
    }),
    actions: [{ reason: '发起新一轮物理连接', shouldResetAllChannels: true }],
  },
  {
    from: 'CONNECTING',
    on: 'TRANSPORT_OPENED',
    to: 'OPEN',
    reduce: (m, _e, ctx) => ({
      ...m,
      state: 'OPEN',
      transportState: 'OPEN',
      enteredStateAtMs: ctx.nowMs,
      lastError: null,
    }),
    actions: [{ reason: '物理传输已建立', shouldResetAllChannels: false }],
  },
  {
    from: 'OPEN',
    on: 'BACKPRESSURE_HIGH',
    to: 'BACKPRESSURED',
    reduce: (m, _e, ctx) => ({
      ...m,
      state: 'BACKPRESSURED',
      transportState: 'BACKPRESSURED',
      enteredStateAtMs: ctx.nowMs,
    }),
    actions: [{ reason: '发送队列触及高水位，进入背压暂停下发（不重连）', shouldResetAllChannels: false }],
  },
  {
    from: 'BACKPRESSURED',
    on: 'BACKPRESSURE_CLEARED',
    to: 'OPEN',
    reduce: (m, _e, ctx) => ({
      ...m,
      state: 'OPEN',
      transportState: 'OPEN',
      enteredStateAtMs: ctx.nowMs,
    }),
    actions: [{ reason: '发送队列回落低水位，恢复发送', shouldResetAllChannels: false }],
  },
  {
    from: ['CONNECTING', 'OPEN', 'BACKPRESSURED', 'CLOSING'],
    on: 'TRANSPORT_CLOSED',
    to: 'DISCONNECTED',
    reduce: (m, e, ctx) => ({
      ...m,
      state: 'DISCONNECTED',
      transportState: 'DISCONNECTED',
      channels: {},
      enteredStateAtMs: ctx.nowMs,
      lastError: e.type === 'TRANSPORT_CLOSED' ? (e.reason ?? null) : null,
    }),
    actions: (_m, e) => [{
      reason: (e.type === 'TRANSPORT_CLOSED' && e.reason) || '物理传输已关闭，清空全部 mux channel',
      shouldResetAllChannels: true,
    }],
  },
  {
    from: ['OPEN', 'BACKPRESSURED'],
    on: 'CHANNEL_OPEN_START',
    guard: (m, e) => e.type === 'CHANNEL_OPEN_START' && (!m.channels[e.channelId] || m.channels[e.channelId] === 'CLOSED'),
    reduce: (m, e) => ({
      ...m,
      channels: e.type === 'CHANNEL_OPEN_START' ? { ...m.channels, [e.channelId]: 'OPENING' } : m.channels,
    }),
    actions: (_m, e) => [{
      reason: `打开 mux channel ${e.type === 'CHANNEL_OPEN_START' ? e.channelId : ''}`,
      shouldResetAllChannels: false,
    }],
  },
  {
    from: '*',
    on: 'CHANNEL_OPEN_ACK',
    guard: (m, e) => e.type === 'CHANNEL_OPEN_ACK' && m.channels[e.channelId] === 'OPENING',
    reduce: (m, e) => ({
      ...m,
      channels: e.type === 'CHANNEL_OPEN_ACK' ? { ...m.channels, [e.channelId]: 'OPEN' } : m.channels,
    }),
    actions: (_m, e) => [{
      reason: `mux channel ${e.type === 'CHANNEL_OPEN_ACK' ? e.channelId : ''} 已就绪`,
      shouldResetAllChannels: false,
    }],
  },
  {
    from: '*',
    on: 'CHANNEL_OPEN_FAILED',
    guard: (m, e) => e.type === 'CHANNEL_OPEN_FAILED' && m.channels[e.channelId] === 'OPENING',
    reduce: (m, e) => {
      if (e.type !== 'CHANNEL_OPEN_FAILED') return m;
      const nextChannels = { ...m.channels };
      delete nextChannels[e.channelId];
      return { ...m, channels: nextChannels, lastError: e.reason };
    },
    actions: (_m, e) => [{
      reason: e.type === 'CHANNEL_OPEN_FAILED'
        ? `mux channel ${e.channelId} 打开失败，原子清除注册表：${e.reason}`
        : 'channel open failed',
      shouldResetAllChannels: false,
      shouldDropPhantomChannelId: e.type === 'CHANNEL_OPEN_FAILED' ? e.channelId : undefined,
    }],
  },
  {
    from: '*',
    on: 'CHANNEL_CLOSE',
    guard: (m, e) => e.type === 'CHANNEL_CLOSE' && Boolean(m.channels[e.channelId] && m.channels[e.channelId] !== 'CLOSED'),
    reduce: (m, e) => {
      if (e.type !== 'CHANNEL_CLOSE') return m;
      const nextChannels = { ...m.channels };
      delete nextChannels[e.channelId];
      return { ...m, channels: nextChannels };
    },
    actions: (_m, e) => [{
      reason: `关闭 mux channel ${e.type === 'CHANNEL_CLOSE' ? e.channelId : ''}`,
      shouldResetAllChannels: false,
    }],
  },
];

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
  return evaluateEnabledOpsTable(
    CLIENT_TRANSPORT_MUX_ENABLED_OPS_TABLE,
    { ...memory, state: memory.transportState },
    ctx,
  );
}

export function evaluateClientTransportMuxTransition(
  memory: ClientTransportMuxMemory,
  event: ClientTransportMuxEvent,
  ctx: ClientTransportMuxEvalContext,
): ClientTransportMuxTransitionResult {
  const result = evaluateFsmTable(
    CLIENT_TRANSPORT_MUX_TRANSITION_TABLE,
    { ...memory, state: memory.transportState },
    event,
    ctx,
    (m, e) => `${e.type} invalid in ${m.transportState}`,
  );
  if (!result.matched || result.refusedReason !== undefined) {
    return { ok: false, reason: result.refusedReason || `${event.type} invalid in ${memory.transportState}` };
  }
  const { state: _drop, ...nextMemory } = result.memory;
  const meta = result.actions[0] ?? { reason: '', shouldResetAllChannels: false };
  return {
    ok: true,
    plan: {
      fromTransportState: memory.transportState,
      nextTransportState: nextMemory.transportState,
      eventType: event.type,
      ...(meta.shouldDropPhantomChannelId ? { shouldDropPhantomChannelId: meta.shouldDropPhantomChannelId } : {}),
      shouldResetAllChannels: meta.shouldResetAllChannels,
      reason: meta.reason,
      nextMemory,
    },
  };
}

export function applyClientTransportMuxEvent(
  memory: ClientTransportMuxMemory,
  event: ClientTransportMuxEvent,
  ctx: ClientTransportMuxEvalContext,
): { memory: ClientTransportMuxMemory; plan?: ClientTransportMuxTransitionPlan; refusedReason?: string } {
  const result = evaluateClientTransportMuxTransition(memory, event, ctx);
  if (!result.ok) return { memory, refusedReason: result.reason };
  return { memory: result.plan.nextMemory, plan: result.plan };
}
