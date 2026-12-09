/**
 * Pure zero-IO FSM operator for client physical transport + mux channel lifecycle.
 * Enforces strict generation isolation (stale generation callbacks are explicitly refused)
 * and atomic mux channel open/close (no phantom channels).
 */

import type { FsmEnabledOp } from './index';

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
  const s = memory.transportState;
  const chState = ctx.channelId ? memory.channels[ctx.channelId] : undefined;

  const connect = s === 'DISCONNECTED';
  const openChannel = (s === 'OPEN' || s === 'BACKPRESSURED') && (!chState || chState === 'CLOSED');
  const sendFrame = s === 'OPEN' && (!ctx.channelId || chState === 'OPEN');
  const closeChannel = Boolean(ctx.channelId && chState && chState !== 'CLOSED');
  const disconnect = s !== 'DISCONNECTED' && s !== 'CLOSING';

  return [
    { op: 'connect', enabled: connect, ...(connect ? {} : { reason: `already in ${s}` }) },
    { op: 'openChannel', enabled: openChannel, ...(openChannel ? {} : { reason: `cannot open channel in transport=${s}, channel=${chState ?? 'none'}` }) },
    { op: 'sendFrame', enabled: sendFrame, ...(sendFrame ? {} : { reason: s === 'BACKPRESSURED' ? 'transport backpressured' : `transport=${s}, channel=${chState ?? 'none'}` }) },
    { op: 'closeChannel', enabled: closeChannel, ...(closeChannel ? {} : { reason: 'channel not open' }) },
    { op: 'disconnect', enabled: disconnect, ...(disconnect ? {} : { reason: `already ${s}` }) },
  ];
}

function gateOp(ops: readonly EnabledClientTransportMuxOp[], op: ClientTransportMuxOp): EnabledClientTransportMuxOp {
  return ops.find((e) => e.op === op) ?? { op, enabled: false, reason: `unknown op ${op}` };
}

export function evaluateClientTransportMuxTransition(
  memory: ClientTransportMuxMemory,
  event: ClientTransportMuxEvent,
  ctx: ClientTransportMuxEvalContext,
): ClientTransportMuxTransitionResult {
  const nowMs = ctx.nowMs;

  // Hard generation isolation: stale callbacks from older physical sockets MUST be refused.
  if ('generation' in event && event.generation !== memory.generation) {
    return {
      ok: false,
      reason: `stale generation ${event.generation} ignored (active generation ${memory.generation})`,
    };
  }

  switch (event.type) {
    case 'CONNECT': {
      const gate = gateOp(enabledClientTransportMuxOperations(memory, ctx), 'connect');
      if (!gate.enabled) return { ok: false, reason: gate.reason || 'connect disabled' };
      return {
        ok: true,
        plan: {
          fromTransportState: memory.transportState,
          nextTransportState: 'CONNECTING',
          eventType: 'CONNECT',
          shouldResetAllChannels: true,
          reason: '发起新一轮物理连接',
          nextMemory: {
            transportState: 'CONNECTING',
            generation: memory.generation + 1,
            channels: {},
            enteredStateAtMs: nowMs,
            lastError: null,
          },
        },
      };
    }

    case 'TRANSPORT_OPENED': {
      if (memory.transportState !== 'CONNECTING') {
        return { ok: false, reason: `TRANSPORT_OPENED invalid in ${memory.transportState}` };
      }
      return {
        ok: true,
        plan: {
          fromTransportState: memory.transportState,
          nextTransportState: 'OPEN',
          eventType: 'TRANSPORT_OPENED',
          shouldResetAllChannels: false,
          reason: '物理传输已建立',
          nextMemory: {
            ...memory,
            transportState: 'OPEN',
            enteredStateAtMs: nowMs,
            lastError: null,
          },
        },
      };
    }

    case 'BACKPRESSURE_HIGH': {
      if (memory.transportState !== 'OPEN') {
        return { ok: false, reason: `BACKPRESSURE_HIGH invalid in ${memory.transportState}` };
      }
      return {
        ok: true,
        plan: {
          fromTransportState: memory.transportState,
          nextTransportState: 'BACKPRESSURED',
          eventType: 'BACKPRESSURE_HIGH',
          shouldResetAllChannels: false,
          reason: '发送队列触及高水位，进入背压暂停下发（不重连）',
          nextMemory: { ...memory, transportState: 'BACKPRESSURED', enteredStateAtMs: nowMs },
        },
      };
    }

    case 'BACKPRESSURE_CLEARED': {
      if (memory.transportState !== 'BACKPRESSURED') {
        return { ok: false, reason: `BACKPRESSURE_CLEARED invalid in ${memory.transportState}` };
      }
      return {
        ok: true,
        plan: {
          fromTransportState: memory.transportState,
          nextTransportState: 'OPEN',
          eventType: 'BACKPRESSURE_CLEARED',
          shouldResetAllChannels: false,
          reason: '发送队列回落低水位，恢复发送',
          nextMemory: { ...memory, transportState: 'OPEN', enteredStateAtMs: nowMs },
        },
      };
    }

    case 'TRANSPORT_CLOSED': {
      if (memory.transportState === 'DISCONNECTED') {
        return { ok: false, reason: 'already DISCONNECTED' };
      }
      return {
        ok: true,
        plan: {
          fromTransportState: memory.transportState,
          nextTransportState: 'DISCONNECTED',
          eventType: 'TRANSPORT_CLOSED',
          shouldResetAllChannels: true,
          reason: event.reason || '物理传输已关闭，清空全部 mux channel',
          nextMemory: {
            ...memory,
            transportState: 'DISCONNECTED',
            channels: {},
            enteredStateAtMs: nowMs,
            lastError: event.reason ?? null,
          },
        },
      };
    }

    case 'CHANNEL_OPEN_START': {
      const gate = gateOp(
        enabledClientTransportMuxOperations(memory, { ...ctx, channelId: event.channelId }),
        'openChannel',
      );
      if (!gate.enabled) return { ok: false, reason: gate.reason || 'openChannel disabled' };
      return {
        ok: true,
        plan: {
          fromTransportState: memory.transportState,
          nextTransportState: memory.transportState,
          eventType: 'CHANNEL_OPEN_START',
          shouldResetAllChannels: false,
          reason: `打开 mux channel ${event.channelId}`,
          nextMemory: {
            ...memory,
            channels: { ...memory.channels, [event.channelId]: 'OPENING' },
          },
        },
      };
    }

    case 'CHANNEL_OPEN_ACK': {
      if (memory.channels[event.channelId] !== 'OPENING') {
        return { ok: false, reason: `channel ${event.channelId} not in OPENING` };
      }
      return {
        ok: true,
        plan: {
          fromTransportState: memory.transportState,
          nextTransportState: memory.transportState,
          eventType: 'CHANNEL_OPEN_ACK',
          shouldResetAllChannels: false,
          reason: `mux channel ${event.channelId} 已就绪`,
          nextMemory: {
            ...memory,
            channels: { ...memory.channels, [event.channelId]: 'OPEN' },
          },
        },
      };
    }

    case 'CHANNEL_OPEN_FAILED': {
      if (memory.channels[event.channelId] !== 'OPENING') {
        return { ok: false, reason: `channel ${event.channelId} not in OPENING` };
      }
      const nextChannels = { ...memory.channels };
      delete nextChannels[event.channelId];
      return {
        ok: true,
        plan: {
          fromTransportState: memory.transportState,
          nextTransportState: memory.transportState,
          eventType: 'CHANNEL_OPEN_FAILED',
          shouldDropPhantomChannelId: event.channelId,
          shouldResetAllChannels: false,
          reason: `mux channel ${event.channelId} 打开失败，原子清除注册表：${event.reason}`,
          nextMemory: {
            ...memory,
            channels: nextChannels,
            lastError: event.reason,
          },
        },
      };
    }

    case 'CHANNEL_CLOSE': {
      const gate = gateOp(
        enabledClientTransportMuxOperations(memory, { ...ctx, channelId: event.channelId }),
        'closeChannel',
      );
      if (!gate.enabled) return { ok: false, reason: gate.reason || 'closeChannel disabled' };
      const nextChannels = { ...memory.channels };
      delete nextChannels[event.channelId];
      return {
        ok: true,
        plan: {
          fromTransportState: memory.transportState,
          nextTransportState: memory.transportState,
          eventType: 'CHANNEL_CLOSE',
          shouldResetAllChannels: false,
          reason: `关闭 mux channel ${event.channelId}`,
          nextMemory: {
            ...memory,
            channels: nextChannels,
          },
        },
      };
    }
  }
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
