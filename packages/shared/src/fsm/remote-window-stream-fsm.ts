/**
 * Pure zero-IO declarative table-driven FSM operator for zterm remote-window streaming session lifecycle.
 * Unifies MacRemoteWindowSessionSnapshot.phase and Android RemoteWindowOverlayState/StageStatus.
 */

import type { FsmEnabledOp } from './index';
import {
  evaluateEnabledOpsTable,
  evaluateFsmTable,
  type FsmEnabledOpRow,
  type FsmTransitionRow,
} from './table-engine';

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

type StreamTableAction = {
  readonly reason: string;
  readonly shouldFinalizeResources: boolean;
};

const NON_STOPPING_STATES: readonly RemoteWindowStreamState[] = [
  'IDLE',
  'LOADING_TARGETS',
  'CONNECTING',
  'AWAITING_FIRST_FRAME',
  'STREAMING',
  'SWITCHING_TARGET',
  'OCCUPIED',
  'ERROR',
];

const ACTIVE_STOPPABLE_STATES: readonly RemoteWindowStreamState[] = [
  'LOADING_TARGETS',
  'CONNECTING',
  'AWAITING_FIRST_FRAME',
  'STREAMING',
  'SWITCHING_TARGET',
  'OCCUPIED',
  'ERROR',
];

export const REMOTE_WINDOW_STREAM_ENABLED_OPS_TABLE: readonly FsmEnabledOpRow<
  RemoteWindowStreamState,
  RemoteWindowStreamMemory,
  RemoteWindowStreamOp,
  RemoteWindowStreamEvalContext
>[] = [
  {
    op: 'loadTargets',
    allowedStates: NON_STOPPING_STATES,
    disabledReason: (m) => `cleanup in progress (${m.state})`,
  },
  {
    op: 'startStream',
    allowedStates: ['IDLE', 'LOADING_TARGETS', 'ERROR'],
    guard: (_m, ctx) => ctx.hasTarget,
    disabledReason: (m, ctx) => (!ctx.hasTarget ? 'no target selected' : `cannot start in ${m.state}`),
  },
  {
    op: 'switchTarget',
    allowedStates: ['STREAMING', 'AWAITING_FIRST_FRAME', 'CONNECTING', 'OCCUPIED'],
    guard: (_m, ctx) => ctx.hasTarget,
    disabledReason: (m) => `cannot switch target in ${m.state}`,
  },
  {
    op: 'takeover',
    allowedStates: ['OCCUPIED'],
    guard: (_m, ctx) => ctx.hasTarget,
    disabledReason: (m) => `not occupied (${m.state})`,
  },
  {
    op: 'stopStream',
    allowedStates: ACTIVE_STOPPABLE_STATES,
    disabledReason: (m) => `cannot stop in ${m.state}`,
  },
  {
    op: 'confirmCleanup',
    allowedStates: ['STOPPING', 'CLEANUP_PENDING'],
    disabledReason: (m) => `not awaiting cleanup (${m.state})`,
  },
  {
    op: 'retry',
    allowedStates: ['ERROR'],
    guard: (m, ctx) => ctx.hasTarget && !m.occupiedByOther,
    disabledReason: (m) => (m.occupiedByOther
      ? 'stream occupied by another device; requires explicit takeover'
      : `cannot retry in ${m.state}`),
  },
];

// @table:transitions object=RemoteWindowStream module=remote-window-stream-fsm initial=STREAM_IDLE
export const REMOTE_WINDOW_STREAM_TRANSITION_SPEC = [
  { from: 'STREAM_IDLE', op: 'LOAD_TARGETS', guard: '-', to: 'LOADING_TARGETS', emit: 'catalog_loading' },
  { from: 'LOADING_TARGETS', op: 'TARGETS_LOADED', guard: '-', to: 'STREAM_IDLE', emit: 'catalog_ready' },
  { from: 'STREAM_IDLE', op: 'START_STREAM', guard: 'hasTarget', to: 'STREAM_CONNECTING', emit: 'offer_sent' },
  { from: 'STREAM_CONNECTING', op: 'OFFER_ACCEPTED', guard: '-', to: 'AWAITING_FIRST_FRAME', emit: 'rtc_negotiated' },
  { from: 'AWAITING_FIRST_FRAME', op: 'FIRST_FRAME_RENDERED', guard: '-', to: 'STREAMING', emit: 'video_live' },
  { from: 'STREAMING', op: 'SWITCH_TARGET', guard: 'hasTarget', to: 'SWITCHING_TARGET', emit: 'target_switching' },
  { from: 'SWITCHING_TARGET', op: 'FIRST_FRAME_RENDERED', guard: '-', to: 'STREAMING', emit: 'switch_committed' },
  { from: 'STREAM_CONNECTING', op: 'STREAM_OCCUPIED', guard: '-', to: 'STREAM_OCCUPIED', emit: 'occupied_notice' },
  { from: 'STREAM_OCCUPIED', op: 'START_STREAM', guard: 'takeover_and_hasTarget', to: 'STREAM_CONNECTING', emit: 'takeover_requested' },
  { from: 'STREAM_CONNECTING', op: 'STREAM_ERROR', guard: '-', to: 'STREAM_ERROR', emit: 'finalize_resources' },
  { from: 'AWAITING_FIRST_FRAME', op: 'STREAM_ERROR', guard: '-', to: 'STREAM_ERROR', emit: 'finalize_resources' },
  { from: 'STREAMING', op: 'STREAM_ERROR', guard: '-', to: 'STREAM_ERROR', emit: 'finalize_resources' },
  { from: 'SWITCHING_TARGET', op: 'STREAM_ERROR', guard: '-', to: 'STREAM_ERROR', emit: 'finalize_resources' },
  { from: 'STREAM_ERROR', op: 'RETRY', guard: 'hasTarget_and_unoccupied', to: 'STREAM_CONNECTING', emit: 'retry_offer' },
  { from: 'STREAMING', op: 'STOP_REQUESTED', guard: 'awaitCleanup', to: 'CLEANUP_PENDING', emit: 'stop_sent' },
  { from: 'STREAMING', op: 'STOP_REQUESTED', guard: 'immediate', to: 'STREAM_IDLE', emit: 'finalize_resources' },
  { from: 'CLEANUP_PENDING', op: 'CLEANUP_CONFIRMED', guard: '-', to: 'STREAM_IDLE', emit: 'finalize_resources' },
  { from: 'CLEANUP_PENDING', op: 'CLEANUP_TIMEOUT', guard: '-', to: 'STREAM_IDLE', emit: 'finalize_resources' },
  { from: 'STREAM_OCCUPIED', op: 'STOP_REQUESTED', guard: '-', to: 'STREAM_IDLE', emit: 'finalize_resources' },
  { from: 'STREAM_ERROR', op: 'STOP_REQUESTED', guard: '-', to: 'STREAM_IDLE', emit: 'finalize_resources' },
] as const;

export const REMOTE_WINDOW_STREAM_TRANSITION_TABLE: readonly FsmTransitionRow<
  RemoteWindowStreamState,
  RemoteWindowStreamMemory,
  RemoteWindowStreamEvent,
  RemoteWindowStreamEvalContext,
  StreamTableAction
>[] = [
  {
    from: NON_STOPPING_STATES,
    on: 'LOAD_TARGETS',
    to: 'LOADING_TARGETS',
    reduce: (m, _e, ctx, to) => ({
      ...m,
      state: to,
      enteredStateAtMs: ctx.nowMs,
      errorMessage: null,
      lastTransitionReason: '加载可串流窗口列表',
    }),
    actions: [{ reason: '加载可串流窗口列表', shouldFinalizeResources: false }],
  },
  {
    from: 'LOADING_TARGETS',
    on: 'TARGETS_LOADED',
    to: 'IDLE',
    reduce: (m, _e, ctx, to) => ({
      ...m,
      state: to,
      enteredStateAtMs: ctx.nowMs,
      lastTransitionReason: '窗口列表加载完成',
    }),
    actions: [{ reason: '窗口列表加载完成', shouldFinalizeResources: false }],
  },
  {
    from: 'OCCUPIED',
    on: 'START_STREAM',
    guard: (_m, e, ctx) => e.type === 'START_STREAM' && Boolean(e.takeover) && ctx.hasTarget,
    to: 'CONNECTING',
    reduce: (m, e, ctx, to) => ({
      ...m,
      state: to,
      activeTargetId: e.type === 'START_STREAM' ? e.targetId : m.activeTargetId,
      streamId: e.type === 'START_STREAM' ? e.streamId : m.streamId,
      enteredStateAtMs: ctx.nowMs,
      occupiedByOther: false,
      errorMessage: null,
      lastTransitionReason: '强制接管并重建串流',
    }),
    actions: [{ reason: '强制接管并重建串流', shouldFinalizeResources: false }],
  },
  {
    from: ['IDLE', 'LOADING_TARGETS', 'ERROR'],
    on: 'START_STREAM',
    guard: (_m, e, ctx) => e.type === 'START_STREAM' && !e.takeover && ctx.hasTarget,
    to: 'CONNECTING',
    reduce: (m, e, ctx, to) => ({
      ...m,
      state: to,
      activeTargetId: e.type === 'START_STREAM' ? e.targetId : m.activeTargetId,
      streamId: e.type === 'START_STREAM' ? e.streamId : m.streamId,
      enteredStateAtMs: ctx.nowMs,
      occupiedByOther: false,
      errorMessage: null,
      lastTransitionReason: '开始建立远程窗口串流',
    }),
    actions: [{ reason: '开始建立远程窗口串流', shouldFinalizeResources: false }],
  },
  {
    from: ['STREAMING', 'AWAITING_FIRST_FRAME', 'CONNECTING', 'OCCUPIED'],
    on: 'SWITCH_TARGET',
    guard: (_m, _e, ctx) => ctx.hasTarget,
    to: 'SWITCHING_TARGET',
    reduce: (m, e, ctx, to) => ({
      ...m,
      state: to,
      activeTargetId: e.type === 'SWITCH_TARGET' ? e.targetId : m.activeTargetId,
      streamId: e.type === 'SWITCH_TARGET' ? e.streamId : m.streamId,
      enteredStateAtMs: ctx.nowMs,
      occupiedByOther: false,
      errorMessage: null,
      lastTransitionReason: '切换远程窗口目标',
    }),
    actions: [{ reason: '切换远程窗口目标', shouldFinalizeResources: false }],
  },
  {
    from: ['CONNECTING', 'SWITCHING_TARGET'],
    on: 'OFFER_ACCEPTED',
    to: 'AWAITING_FIRST_FRAME',
    reduce: (m, _e, ctx, to) => ({
      ...m,
      state: to,
      enteredStateAtMs: ctx.nowMs,
      lastTransitionReason: '信令协商完成，等待首帧视频',
    }),
    actions: [{ reason: '信令协商完成，等待首帧视频', shouldFinalizeResources: false }],
  },
  {
    from: ['CONNECTING', 'AWAITING_FIRST_FRAME', 'SWITCHING_TARGET'],
    on: 'FIRST_FRAME_RENDERED',
    to: 'STREAMING',
    reduce: (m, _e, ctx, to) => ({
      ...m,
      state: to,
      enteredStateAtMs: ctx.nowMs,
      occupiedByOther: false,
      errorMessage: null,
      lastTransitionReason: '首帧已渲染，进入稳定串流',
    }),
    actions: [{ reason: '首帧已渲染，进入稳定串流', shouldFinalizeResources: false }],
  },
  {
    from: ACTIVE_STOPPABLE_STATES,
    on: 'STREAM_OCCUPIED',
    to: 'OCCUPIED',
    reduce: (m, e, ctx, to) => ({
      ...m,
      state: to,
      streamId: null,
      enteredStateAtMs: ctx.nowMs,
      occupiedByOther: true,
      errorMessage: (e.type === 'STREAM_OCCUPIED' && e.message) || '当前窗口正在被其他设备串流',
      lastTransitionReason: '目标被其他设备占用，停止自动重试并等待用户决定是否接管',
    }),
    actions: [{ reason: '目标被其他设备占用，停止自动重试并等待用户决定是否接管', shouldFinalizeResources: true }],
  },
  {
    from: ACTIVE_STOPPABLE_STATES,
    on: 'STREAM_ERROR',
    to: 'ERROR',
    reduce: (m, e, ctx, to) => {
      const msg = e.type === 'STREAM_ERROR' ? e.message : 'stream error';
      return {
        ...m,
        state: to,
        streamId: null,
        enteredStateAtMs: ctx.nowMs,
        occupiedByOther: false,
        errorMessage: msg,
        lastTransitionReason: msg,
      };
    },
    actions: (_m, e) => [{ reason: e.type === 'STREAM_ERROR' ? e.message : 'stream error', shouldFinalizeResources: true }],
  },
  {
    from: ACTIVE_STOPPABLE_STATES,
    on: 'STOP_REQUESTED',
    to: (_m, e) => (e.type === 'STOP_REQUESTED' && e.awaitCleanup ? 'CLEANUP_PENDING' : 'IDLE'),
    reduce: (m, e, ctx, to) => {
      const reason = e.type === 'STOP_REQUESTED' && e.awaitCleanup
        ? '等待远端确认释放串流资源'
        : '立即停止串流并回收资源';
      return {
        ...m,
        state: to,
        streamId: to === 'IDLE' ? null : m.streamId,
        enteredStateAtMs: ctx.nowMs,
        occupiedByOther: false,
        errorMessage: null,
        lastTransitionReason: reason,
      };
    },
    actions: (_m, e) => [{
      reason: e.type === 'STOP_REQUESTED' && e.awaitCleanup ? '等待远端确认释放串流资源' : '立即停止串流并回收资源',
      shouldFinalizeResources: true,
    }],
  },
  {
    from: ['STOPPING', 'CLEANUP_PENDING'],
    on: ['CLEANUP_CONFIRMED', 'CLEANUP_TIMEOUT'],
    to: 'IDLE',
    reduce: (m, e, ctx, to) => {
      const reason = e.type === 'CLEANUP_CONFIRMED'
        ? '远端已确认释放资源'
        : '清理确认超时，强制收口回 IDLE';
      return {
        ...m,
        state: to,
        streamId: null,
        enteredStateAtMs: ctx.nowMs,
        occupiedByOther: false,
        errorMessage: null,
        lastTransitionReason: reason,
      };
    },
    actions: (_m, e) => [{
      reason: e.type === 'CLEANUP_CONFIRMED' ? '远端已确认释放资源' : '清理确认超时，强制收口回 IDLE',
      shouldFinalizeResources: true,
    }],
  },
  {
    from: 'ERROR',
    on: 'RETRY',
    guard: (m, _e, ctx) => ctx.hasTarget && !m.occupiedByOther,
    to: 'CONNECTING',
    reduce: (m, e, ctx, to) => ({
      ...m,
      state: to,
      activeTargetId: e.type === 'RETRY' ? e.targetId : m.activeTargetId,
      streamId: e.type === 'RETRY' ? e.streamId : m.streamId,
      enteredStateAtMs: ctx.nowMs,
      occupiedByOther: false,
      errorMessage: null,
      lastTransitionReason: '从错误态重新建立串流',
    }),
    actions: [{ reason: '从错误态重新建立串流', shouldFinalizeResources: false }],
  },
];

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
  return evaluateEnabledOpsTable(REMOTE_WINDOW_STREAM_ENABLED_OPS_TABLE, memory, ctx);
}

export function evaluateRemoteWindowStreamTransition(
  memory: RemoteWindowStreamMemory,
  event: RemoteWindowStreamEvent,
  ctx: RemoteWindowStreamEvalContext,
): RemoteWindowStreamTransitionResult {
  const result = evaluateFsmTable(
    REMOTE_WINDOW_STREAM_TRANSITION_TABLE,
    memory,
    event,
    ctx,
    (m, e) => `${e.type} invalid in ${m.state}`,
  );
  if (!result.matched || result.refusedReason !== undefined) {
    return { ok: false, reason: result.refusedReason || `${event.type} invalid in ${memory.state}` };
  }
  const meta = result.actions[0] ?? { reason: '', shouldFinalizeResources: false };
  return {
    ok: true,
    plan: {
      fromState: memory.state,
      nextState: result.memory.state,
      eventType: event.type,
      shouldFinalizeResources: meta.shouldFinalizeResources,
      reason: meta.reason,
      nextMemory: result.memory,
    },
  };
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

const LEGACY_PHASE_MAP: Readonly<Record<
  RemoteWindowStreamState,
  'idle' | 'loading-targets' | 'connecting' | 'streaming' | 'stopping' | 'cleanup-pending' | 'stopped' | 'error'
>> = {
  IDLE: 'idle',
  LOADING_TARGETS: 'loading-targets',
  CONNECTING: 'connecting',
  AWAITING_FIRST_FRAME: 'connecting',
  SWITCHING_TARGET: 'connecting',
  STREAMING: 'streaming',
  STOPPING: 'stopping',
  CLEANUP_PENDING: 'cleanup-pending',
  OCCUPIED: 'error',
  ERROR: 'error',
};

export function mapRemoteWindowStreamStateToLegacyPhase(
  state: RemoteWindowStreamState,
): 'idle' | 'loading-targets' | 'connecting' | 'streaming' | 'stopping' | 'cleanup-pending' | 'stopped' | 'error' {
  return LEGACY_PHASE_MAP[state];
}
