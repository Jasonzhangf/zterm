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

type MuxRow = FsmTransitionRow<ClientTransportState, MuxTableMemory, ClientTransportMuxEvent, ClientTransportMuxEvalContext, MuxTableAction>;
type MuxRule = Omit<MuxRow, 'on'> & { op: MuxRow['on'] };

const currentGeneration = (m: MuxTableMemory, e: ClientTransportMuxEvent) =>
  'generation' in e && e.generation === m.generation;
const openingChannel = (m: MuxTableMemory, e: ClientTransportMuxEvent) =>
  currentGeneration(m, e) && 'channelId' in e && m.channels[e.channelId] === 'OPENING';
const pressureChange: MuxRow['reduce'] = (m, _e, ctx, state) => ({
  ...m, state, transportState: state, enteredStateAtMs: ctx.nowMs,
});
const closeTransport = {
  guard: currentGeneration,
  reduce: (m, e, ctx, state) => ({
    ...m, state, transportState: state, channels: {}, enteredStateAtMs: ctx.nowMs,
    lastError: e.type === 'TRANSPORT_CLOSED' ? (e.reason ?? null) : null,
  }),
  actions: (_m, e) => [{
    reason: (e.type === 'TRANSPORT_CLOSED' && e.reason) || '物理传输已关闭，清空全部 mux channel',
    shouldResetAllChannels: true,
  }],
} satisfies Pick<MuxRow, 'guard' | 'reduce' | 'actions'>;

// @table:transitions object=ClientTransportMux module=client-transport-mux-fsm initial=DISCONNECTED,CLOSING
const muxRows: readonly MuxRule[] = [
  {
    from: '*',
    op: ['TRANSPORT_OPENED', 'BACKPRESSURE_HIGH', 'BACKPRESSURE_CLEARED', 'TRANSPORT_CLOSED', 'CHANNEL_OPEN_ACK', 'CHANNEL_OPEN_FAILED'],
    guard: (m, e) => 'generation' in e && !currentGeneration(m, e),
    refuse: (m, e) => `stale generation ${'generation' in e ? e.generation : '?'} ignored (active generation ${m.generation})`,
  },
  {
    from: 'DISCONNECTED', op: 'CONNECT', to: 'CONNECTING',
    reduce: (m, _e, ctx, state) => ({
      state, transportState: state, generation: m.generation + 1, channels: {}, enteredStateAtMs: ctx.nowMs, lastError: null,
    }),
    actions: [{ reason: '发起新一轮物理连接', shouldResetAllChannels: true }],
  },
  {
    from: 'CONNECTING', op: 'TRANSPORT_OPENED', guard: currentGeneration, to: 'OPEN',
    reduce: (m, _e, ctx, state) => ({ ...m, state, transportState: state, enteredStateAtMs: ctx.nowMs, lastError: null }),
    actions: [{ reason: '物理传输已建立', shouldResetAllChannels: false }],
  },
  {
    from: 'OPEN', op: 'BACKPRESSURE_HIGH', guard: currentGeneration, to: 'BACKPRESSURED',
    reduce: pressureChange,
    actions: [{ reason: '发送队列触及高水位，进入背压暂停下发（不重连）', shouldResetAllChannels: false }],
  },
  {
    from: 'BACKPRESSURED', op: 'BACKPRESSURE_CLEARED', guard: currentGeneration, to: 'OPEN',
    reduce: pressureChange,
    actions: [{ reason: '发送队列回落低水位，恢复发送', shouldResetAllChannels: false }],
  },
  { from: 'CONNECTING', op: 'TRANSPORT_CLOSED', to: 'DISCONNECTED', ...closeTransport },
  { from: 'OPEN', op: 'TRANSPORT_CLOSED', to: 'DISCONNECTED', ...closeTransport },
  { from: 'BACKPRESSURED', op: 'TRANSPORT_CLOSED', to: 'DISCONNECTED', ...closeTransport },
  { from: 'CLOSING', op: 'TRANSPORT_CLOSED', to: 'DISCONNECTED', ...closeTransport },
  {
    from: ['OPEN', 'BACKPRESSURED'], op: 'CHANNEL_OPEN_START',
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
    from: '*', op: 'CHANNEL_OPEN_ACK', guard: openingChannel,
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
    from: '*', op: 'CHANNEL_OPEN_FAILED', guard: openingChannel,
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
    from: '*', op: 'CHANNEL_CLOSE',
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

export const CLIENT_TRANSPORT_MUX_TRANSITION_TABLE: readonly MuxRow[] = muxRows.map(
  ({ op, ...row }) => ({ ...row, on: op }),
);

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
