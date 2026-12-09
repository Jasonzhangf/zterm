/**
 * Pure zero-IO FSM operator for zterm remote-window streaming session lifecycle.
 * Unifies MacRemoteWindowSessionSnapshot.phase and Android RemoteWindowOverlayState/StageStatus.
 */

import type { FsmEnabledOp } from './index';

export type RemoteWindowStreamState =
  | 'IDLE'
  | 'LOADING_TARGETS'
  | 'CONNECTING'
  | 'AWAITING_FIRST_FRAME'
  | 'STREAMING'
  | 'SWITCHING_TARGET'
  | 'STOPPING'
  | 'CLEANUP_PENDING'
  | 'OCCUPIED'
  | 'ERROR';

export type RemoteWindowStreamOp =
  | 'loadTargets'
  | 'startStream'
  | 'switchTarget'
  | 'takeover'
  | 'stopStream'
  | 'confirmCleanup'
  | 'retry';

export type EnabledRemoteWindowStreamOp = FsmEnabledOp<RemoteWindowStreamOp>;

export interface RemoteWindowStreamMemory {
  state: RemoteWindowStreamState;
  activeTargetId: string | null;
  streamId: string | null;
  enteredStateAtMs: number;
  occupiedByOther: boolean;
  errorMessage: string | null;
  lastTransitionReason: string | null;
}

export interface RemoteWindowStreamEvalContext {
  nowMs: number;
  hasTarget: boolean;
}

export type RemoteWindowStreamEvent =
  | { type: 'LOAD_TARGETS' }
  | { type: 'TARGETS_LOADED' }
  | { type: 'START_STREAM'; targetId: string; streamId: string; takeover?: boolean }
  | { type: 'OFFER_ACCEPTED' }
  | { type: 'FIRST_FRAME_RENDERED' }
  | { type: 'SWITCH_TARGET'; targetId: string; streamId: string }
  | { type: 'STREAM_OCCUPIED'; message?: string }
  | { type: 'STREAM_ERROR'; message: string }
  | { type: 'STOP_REQUESTED'; awaitCleanup?: boolean }
  | { type: 'CLEANUP_CONFIRMED' }
  | { type: 'CLEANUP_TIMEOUT' }
  | { type: 'RETRY'; targetId: string; streamId: string };

export interface RemoteWindowStreamTransitionPlan {
  fromState: RemoteWindowStreamState;
  nextState: RemoteWindowStreamState;
  eventType: RemoteWindowStreamEvent['type'];
  shouldFinalizeResources: boolean;
  reason: string;
  nextMemory: RemoteWindowStreamMemory;
}

export type RemoteWindowStreamTransitionResult =
  | { ok: true; plan: RemoteWindowStreamTransitionPlan }
  | { ok: false; reason: string };

export function createInitialRemoteWindowStreamMemory(nowMs = Date.now()): RemoteWindowStreamMemory {
  return {
    state: 'IDLE',
    activeTargetId: null,
    streamId: null,
    enteredStateAtMs: nowMs,
    occupiedByOther: false,
    errorMessage: null,
    lastTransitionReason: null,
  };
}

export function enabledRemoteWindowStreamOperations(
  memory: RemoteWindowStreamMemory,
  ctx: RemoteWindowStreamEvalContext,
): EnabledRemoteWindowStreamOp[] {
  const s = memory.state;
  const busyStopping = s === 'STOPPING' || s === 'CLEANUP_PENDING';

  const loadTargets = !busyStopping;
  const startStream = ctx.hasTarget && (s === 'IDLE' || s === 'LOADING_TARGETS' || s === 'ERROR');
  const switchTarget = ctx.hasTarget && (s === 'STREAMING' || s === 'AWAITING_FIRST_FRAME' || s === 'CONNECTING' || s === 'OCCUPIED');
  const takeover = ctx.hasTarget && s === 'OCCUPIED';
  const stopStream = s !== 'IDLE' && !busyStopping;
  const confirmCleanup = s === 'STOPPING' || s === 'CLEANUP_PENDING';
  const retry = ctx.hasTarget && s === 'ERROR' && !memory.occupiedByOther;

  return [
    { op: 'loadTargets', enabled: loadTargets, ...(loadTargets ? {} : { reason: `cleanup in progress (${s})` }) },
    { op: 'startStream', enabled: startStream, ...(startStream ? {} : { reason: !ctx.hasTarget ? 'no target selected' : `cannot start in ${s}` }) },
    { op: 'switchTarget', enabled: switchTarget, ...(switchTarget ? {} : { reason: `cannot switch target in ${s}` }) },
    { op: 'takeover', enabled: takeover, ...(takeover ? {} : { reason: `not occupied (${s})` }) },
    { op: 'stopStream', enabled: stopStream, ...(stopStream ? {} : { reason: `cannot stop in ${s}` }) },
    { op: 'confirmCleanup', enabled: confirmCleanup, ...(confirmCleanup ? {} : { reason: `not awaiting cleanup (${s})` }) },
    { op: 'retry', enabled: retry, ...(retry ? {} : { reason: memory.occupiedByOther ? 'stream occupied by another device; requires explicit takeover' : `cannot retry in ${s}` }) },
  ];
}

function gateOp(ops: readonly EnabledRemoteWindowStreamOp[], op: RemoteWindowStreamOp): EnabledRemoteWindowStreamOp {
  return ops.find((e) => e.op === op) ?? { op, enabled: false, reason: `unknown op ${op}` };
}

function makePlan(
  memory: RemoteWindowStreamMemory,
  nextMemory: RemoteWindowStreamMemory,
  eventType: RemoteWindowStreamEvent['type'],
  reason: string,
  shouldFinalizeResources = false,
): RemoteWindowStreamTransitionResult {
  return {
    ok: true,
    plan: {
      fromState: memory.state,
      nextState: nextMemory.state,
      eventType,
      shouldFinalizeResources,
      reason,
      nextMemory: {
        ...nextMemory,
        lastTransitionReason: reason,
      },
    },
  };
}

export function evaluateRemoteWindowStreamTransition(
  memory: RemoteWindowStreamMemory,
  event: RemoteWindowStreamEvent,
  ctx: RemoteWindowStreamEvalContext,
): RemoteWindowStreamTransitionResult {
  const ops = enabledRemoteWindowStreamOperations(memory, ctx);
  const nowMs = ctx.nowMs;

  switch (event.type) {
    case 'LOAD_TARGETS': {
      const gate = gateOp(ops, 'loadTargets');
      if (!gate.enabled) return { ok: false, reason: gate.reason || 'loadTargets disabled' };
      return makePlan(
        memory,
        {
          ...memory,
          state: 'LOADING_TARGETS',
          enteredStateAtMs: nowMs,
          errorMessage: null,
        },
        'LOAD_TARGETS',
        '加载可串流窗口列表',
      );
    }

    case 'TARGETS_LOADED': {
      if (memory.state !== 'LOADING_TARGETS') {
        return { ok: false, reason: `TARGETS_LOADED invalid in ${memory.state}` };
      }
      return makePlan(
        memory,
        {
          ...memory,
          state: 'IDLE',
          enteredStateAtMs: nowMs,
        },
        'TARGETS_LOADED',
        '窗口列表加载完成',
      );
    }

    case 'START_STREAM': {
      const opToCheck: RemoteWindowStreamOp = event.takeover ? 'takeover' : 'startStream';
      const gate = gateOp(ops, opToCheck);
      if (!gate.enabled) return { ok: false, reason: gate.reason || `${opToCheck} disabled` };
      return makePlan(
        memory,
        {
          ...memory,
          state: 'CONNECTING',
          activeTargetId: event.targetId,
          streamId: event.streamId,
          enteredStateAtMs: nowMs,
          occupiedByOther: false,
          errorMessage: null,
        },
        'START_STREAM',
        event.takeover ? '强制接管并重建串流' : '开始建立远程窗口串流',
      );
    }

    case 'SWITCH_TARGET': {
      const gate = gateOp(ops, 'switchTarget');
      if (!gate.enabled) return { ok: false, reason: gate.reason || 'switchTarget disabled' };
      return makePlan(
        memory,
        {
          ...memory,
          state: 'SWITCHING_TARGET',
          activeTargetId: event.targetId,
          streamId: event.streamId,
          enteredStateAtMs: nowMs,
          occupiedByOther: false,
          errorMessage: null,
        },
        'SWITCH_TARGET',
        '切换远程窗口目标',
      );
    }

    case 'OFFER_ACCEPTED': {
      if (memory.state !== 'CONNECTING' && memory.state !== 'SWITCHING_TARGET') {
        return { ok: false, reason: `OFFER_ACCEPTED invalid in ${memory.state}` };
      }
      return makePlan(
        memory,
        {
          ...memory,
          state: 'AWAITING_FIRST_FRAME',
          enteredStateAtMs: nowMs,
        },
        'OFFER_ACCEPTED',
        '信令协商完成，等待首帧视频',
      );
    }

    case 'FIRST_FRAME_RENDERED': {
      if (
        memory.state !== 'CONNECTING'
        && memory.state !== 'AWAITING_FIRST_FRAME'
        && memory.state !== 'SWITCHING_TARGET'
      ) {
        return { ok: false, reason: `FIRST_FRAME_RENDERED invalid in ${memory.state}` };
      }
      return makePlan(
        memory,
        {
          ...memory,
          state: 'STREAMING',
          enteredStateAtMs: nowMs,
          occupiedByOther: false,
          errorMessage: null,
        },
        'FIRST_FRAME_RENDERED',
        '首帧已渲染，进入稳定串流',
      );
    }

    case 'STREAM_OCCUPIED': {
      if (memory.state === 'IDLE' || memory.state === 'STOPPING' || memory.state === 'CLEANUP_PENDING') {
        return { ok: false, reason: `STREAM_OCCUPIED invalid in ${memory.state}` };
      }
      return makePlan(
        memory,
        {
          ...memory,
          state: 'OCCUPIED',
          streamId: null,
          enteredStateAtMs: nowMs,
          occupiedByOther: true,
          errorMessage: event.message || '当前窗口正在被其他设备串流',
        },
        'STREAM_OCCUPIED',
        '目标被其他设备占用，停止自动重试并等待用户决定是否接管',
        true,
      );
    }

    case 'STREAM_ERROR': {
      if (memory.state === 'IDLE' || memory.state === 'STOPPING' || memory.state === 'CLEANUP_PENDING') {
        return { ok: false, reason: `STREAM_ERROR invalid in ${memory.state}` };
      }
      return makePlan(
        memory,
        {
          ...memory,
          state: 'ERROR',
          streamId: null,
          enteredStateAtMs: nowMs,
          occupiedByOther: false,
          errorMessage: event.message,
        },
        'STREAM_ERROR',
        event.message,
        true,
      );
    }

    case 'STOP_REQUESTED': {
      const gate = gateOp(ops, 'stopStream');
      if (!gate.enabled) return { ok: false, reason: gate.reason || 'stopStream disabled' };
      const nextState: RemoteWindowStreamState = event.awaitCleanup ? 'CLEANUP_PENDING' : 'IDLE';
      return makePlan(
        memory,
        {
          ...memory,
          state: nextState,
          streamId: nextState === 'IDLE' ? null : memory.streamId,
          enteredStateAtMs: nowMs,
          occupiedByOther: false,
          errorMessage: null,
        },
        'STOP_REQUESTED',
        event.awaitCleanup ? '等待远端确认释放串流资源' : '立即停止串流并回收资源',
        true,
      );
    }

    case 'CLEANUP_CONFIRMED':
    case 'CLEANUP_TIMEOUT': {
      const gate = gateOp(ops, 'confirmCleanup');
      if (!gate.enabled) return { ok: false, reason: gate.reason || 'confirmCleanup disabled' };
      return makePlan(
        memory,
        {
          ...memory,
          state: 'IDLE',
          streamId: null,
          enteredStateAtMs: nowMs,
          occupiedByOther: false,
          errorMessage: null,
        },
        event.type,
        event.type === 'CLEANUP_CONFIRMED' ? '远端已确认释放资源' : '清理确认超时，强制收口回 IDLE',
        true,
      );
    }

    case 'RETRY': {
      const gate = gateOp(ops, 'retry');
      if (!gate.enabled) return { ok: false, reason: gate.reason || 'retry disabled' };
      return makePlan(
        memory,
        {
          ...memory,
          state: 'CONNECTING',
          activeTargetId: event.targetId,
          streamId: event.streamId,
          enteredStateAtMs: nowMs,
          occupiedByOther: false,
          errorMessage: null,
        },
        'RETRY',
        '从错误态重新建立串流',
      );
    }
  }
}

export function applyRemoteWindowStreamEvent(
  memory: RemoteWindowStreamMemory,
  event: RemoteWindowStreamEvent,
  ctx: RemoteWindowStreamEvalContext,
): { memory: RemoteWindowStreamMemory; plan?: RemoteWindowStreamTransitionPlan; refusedReason?: string } {
  const result = evaluateRemoteWindowStreamTransition(memory, event, ctx);
  if (!result.ok) return { memory, refusedReason: result.reason };
  return { memory: result.plan.nextMemory, plan: result.plan };
}

export function mapRemoteWindowStreamStateToLegacyPhase(
  state: RemoteWindowStreamState,
): 'idle' | 'loading-targets' | 'connecting' | 'streaming' | 'stopping' | 'cleanup-pending' | 'stopped' | 'error' {
  switch (state) {
    case 'IDLE': return 'idle';
    case 'LOADING_TARGETS': return 'loading-targets';
    case 'CONNECTING':
    case 'AWAITING_FIRST_FRAME':
    case 'SWITCHING_TARGET': return 'connecting';
    case 'STREAMING': return 'streaming';
    case 'STOPPING': return 'stopping';
    case 'CLEANUP_PENDING': return 'cleanup-pending';
    case 'OCCUPIED':
    case 'ERROR': return 'error';
  }
}
