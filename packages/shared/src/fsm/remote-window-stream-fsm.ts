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
    allowedStates: ['CONNECTING', 'AWAITING_FIRST_FRAME', 'SWITCHING_TARGET', 'STOPPING', 'CLEANUP_PENDING', 'ERROR'],
    guard: (m, ctx) => ctx.hasTarget && !m.occupiedByOther,
    disabledReason: (m) => (m.occupiedByOther
      ? 'stream occupied by another device; requires explicit takeover'
      : `cannot retry in ${m.state}`),
  },
];

// Canonical state names are shared by extraction and execution; no audit-only aliases.
// One row is one executable edge; guard and emit keys bind pure operators below.
// STOPPING remains a supported input for API compatibility, but has no known production
// entry or incoming transition. Keep that reachability gap visible to the audit.
// @table:transitions object=RemoteWindowStream module=remote-window-stream-fsm initial=IDLE,STOPPING
export const REMOTE_WINDOW_STREAM_TRANSITION_SPEC = [
  { from: 'IDLE', op: 'LOAD_TARGETS', guard: '-', to: 'LOADING_TARGETS', emit: 'catalog_loading' },
  { from: 'LOADING_TARGETS', op: 'LOAD_TARGETS', guard: '-', to: 'LOADING_TARGETS', emit: 'catalog_loading' },
  { from: 'CONNECTING', op: 'LOAD_TARGETS', guard: '-', to: 'LOADING_TARGETS', emit: 'catalog_loading' },
  { from: 'AWAITING_FIRST_FRAME', op: 'LOAD_TARGETS', guard: '-', to: 'LOADING_TARGETS', emit: 'catalog_loading' },
  { from: 'STREAMING', op: 'LOAD_TARGETS', guard: '-', to: 'LOADING_TARGETS', emit: 'catalog_loading' },
  { from: 'SWITCHING_TARGET', op: 'LOAD_TARGETS', guard: '-', to: 'LOADING_TARGETS', emit: 'catalog_loading' },
  { from: 'OCCUPIED', op: 'LOAD_TARGETS', guard: '-', to: 'LOADING_TARGETS', emit: 'catalog_loading' },
  { from: 'ERROR', op: 'LOAD_TARGETS', guard: '-', to: 'LOADING_TARGETS', emit: 'catalog_loading' },
  { from: 'LOADING_TARGETS', op: 'TARGETS_LOADED', guard: '-', to: 'IDLE', emit: 'catalog_ready' },
  { from: 'OCCUPIED', op: 'START_STREAM', guard: 'takeover_and_hasTarget', to: 'CONNECTING', emit: 'takeover_requested' },
  { from: 'IDLE', op: 'START_STREAM', guard: 'ordinary_and_hasTarget', to: 'CONNECTING', emit: 'offer_sent' },
  { from: 'LOADING_TARGETS', op: 'START_STREAM', guard: 'ordinary_and_hasTarget', to: 'CONNECTING', emit: 'offer_sent' },
  { from: 'ERROR', op: 'START_STREAM', guard: 'ordinary_and_hasTarget', to: 'CONNECTING', emit: 'offer_sent' },
  { from: 'STREAMING', op: 'SWITCH_TARGET', guard: 'hasTarget', to: 'SWITCHING_TARGET', emit: 'target_switching' },
  { from: 'AWAITING_FIRST_FRAME', op: 'SWITCH_TARGET', guard: 'hasTarget', to: 'SWITCHING_TARGET', emit: 'target_switching' },
  { from: 'CONNECTING', op: 'SWITCH_TARGET', guard: 'hasTarget', to: 'SWITCHING_TARGET', emit: 'target_switching' },
  { from: 'OCCUPIED', op: 'SWITCH_TARGET', guard: 'hasTarget', to: 'SWITCHING_TARGET', emit: 'target_switching' },
  { from: 'CONNECTING', op: 'OFFER_ACCEPTED', guard: '-', to: 'AWAITING_FIRST_FRAME', emit: 'rtc_negotiated' },
  { from: 'SWITCHING_TARGET', op: 'OFFER_ACCEPTED', guard: '-', to: 'AWAITING_FIRST_FRAME', emit: 'rtc_negotiated' },
  { from: 'CONNECTING', op: 'FIRST_FRAME_RENDERED', guard: '-', to: 'STREAMING', emit: 'video_live' },
  { from: 'AWAITING_FIRST_FRAME', op: 'FIRST_FRAME_RENDERED', guard: '-', to: 'STREAMING', emit: 'video_live' },
  { from: 'SWITCHING_TARGET', op: 'FIRST_FRAME_RENDERED', guard: '-', to: 'STREAMING', emit: 'video_live' },
  { from: 'LOADING_TARGETS', op: 'STREAM_OCCUPIED', guard: '-', to: 'OCCUPIED', emit: 'occupied_notice' },
  { from: 'CONNECTING', op: 'STREAM_OCCUPIED', guard: '-', to: 'OCCUPIED', emit: 'occupied_notice' },
  { from: 'AWAITING_FIRST_FRAME', op: 'STREAM_OCCUPIED', guard: '-', to: 'OCCUPIED', emit: 'occupied_notice' },
  { from: 'STREAMING', op: 'STREAM_OCCUPIED', guard: '-', to: 'OCCUPIED', emit: 'occupied_notice' },
  { from: 'SWITCHING_TARGET', op: 'STREAM_OCCUPIED', guard: '-', to: 'OCCUPIED', emit: 'occupied_notice' },
  { from: 'OCCUPIED', op: 'STREAM_OCCUPIED', guard: '-', to: 'OCCUPIED', emit: 'occupied_notice' },
  { from: 'ERROR', op: 'STREAM_OCCUPIED', guard: '-', to: 'OCCUPIED', emit: 'occupied_notice' },
  { from: 'LOADING_TARGETS', op: 'STREAM_ERROR', guard: '-', to: 'ERROR', emit: 'stream_failed' },
  { from: 'CONNECTING', op: 'STREAM_ERROR', guard: '-', to: 'ERROR', emit: 'stream_failed' },
  { from: 'AWAITING_FIRST_FRAME', op: 'STREAM_ERROR', guard: '-', to: 'ERROR', emit: 'stream_failed' },
  { from: 'STREAMING', op: 'STREAM_ERROR', guard: '-', to: 'ERROR', emit: 'stream_failed' },
  { from: 'SWITCHING_TARGET', op: 'STREAM_ERROR', guard: '-', to: 'ERROR', emit: 'stream_failed' },
  { from: 'OCCUPIED', op: 'STREAM_ERROR', guard: '-', to: 'ERROR', emit: 'stream_failed' },
  { from: 'ERROR', op: 'STREAM_ERROR', guard: '-', to: 'ERROR', emit: 'stream_failed' },
  { from: 'LOADING_TARGETS', op: 'STOP_REQUESTED', guard: 'awaitCleanup', to: 'CLEANUP_PENDING', emit: 'stop_resources' },
  { from: 'CONNECTING', op: 'STOP_REQUESTED', guard: 'awaitCleanup', to: 'CLEANUP_PENDING', emit: 'stop_resources' },
  { from: 'AWAITING_FIRST_FRAME', op: 'STOP_REQUESTED', guard: 'awaitCleanup', to: 'CLEANUP_PENDING', emit: 'stop_resources' },
  { from: 'STREAMING', op: 'STOP_REQUESTED', guard: 'awaitCleanup', to: 'CLEANUP_PENDING', emit: 'stop_resources' },
  { from: 'SWITCHING_TARGET', op: 'STOP_REQUESTED', guard: 'awaitCleanup', to: 'CLEANUP_PENDING', emit: 'stop_resources' },
  { from: 'OCCUPIED', op: 'STOP_REQUESTED', guard: 'awaitCleanup', to: 'CLEANUP_PENDING', emit: 'stop_resources' },
  { from: 'ERROR', op: 'STOP_REQUESTED', guard: 'awaitCleanup', to: 'CLEANUP_PENDING', emit: 'stop_resources' },
  { from: 'LOADING_TARGETS', op: 'STOP_REQUESTED', guard: 'immediate', to: 'IDLE', emit: 'stop_resources' },
  { from: 'CONNECTING', op: 'STOP_REQUESTED', guard: 'immediate', to: 'IDLE', emit: 'stop_resources' },
  { from: 'AWAITING_FIRST_FRAME', op: 'STOP_REQUESTED', guard: 'immediate', to: 'IDLE', emit: 'stop_resources' },
  { from: 'STREAMING', op: 'STOP_REQUESTED', guard: 'immediate', to: 'IDLE', emit: 'stop_resources' },
  { from: 'SWITCHING_TARGET', op: 'STOP_REQUESTED', guard: 'immediate', to: 'IDLE', emit: 'stop_resources' },
  { from: 'OCCUPIED', op: 'STOP_REQUESTED', guard: 'immediate', to: 'IDLE', emit: 'stop_resources' },
  { from: 'ERROR', op: 'STOP_REQUESTED', guard: 'immediate', to: 'IDLE', emit: 'stop_resources' },
  { from: 'STOPPING', op: 'CLEANUP_CONFIRMED', guard: '-', to: 'IDLE', emit: 'cleanup_resources' },
  { from: 'CLEANUP_PENDING', op: 'CLEANUP_CONFIRMED', guard: '-', to: 'IDLE', emit: 'cleanup_resources' },
  { from: 'STOPPING', op: 'CLEANUP_TIMEOUT', guard: '-', to: 'IDLE', emit: 'cleanup_resources' },
  { from: 'CLEANUP_PENDING', op: 'CLEANUP_TIMEOUT', guard: '-', to: 'IDLE', emit: 'cleanup_resources' },
  { from: 'CONNECTING', op: 'RETRY', guard: 'hasTarget_and_unoccupied', to: 'CONNECTING', emit: 'retry_offer' },
  { from: 'AWAITING_FIRST_FRAME', op: 'RETRY', guard: 'hasTarget_and_unoccupied', to: 'CONNECTING', emit: 'retry_offer' },
  { from: 'SWITCHING_TARGET', op: 'RETRY', guard: 'hasTarget_and_unoccupied', to: 'CONNECTING', emit: 'retry_offer' },
  { from: 'STOPPING', op: 'RETRY', guard: 'hasTarget_and_unoccupied', to: 'CONNECTING', emit: 'retry_offer' },
  { from: 'CLEANUP_PENDING', op: 'RETRY', guard: 'hasTarget_and_unoccupied', to: 'CONNECTING', emit: 'retry_offer' },
  { from: 'ERROR', op: 'RETRY', guard: 'hasTarget_and_unoccupied', to: 'CONNECTING', emit: 'retry_offer' },
] as const;

type StreamTransitionRow = FsmTransitionRow<
  RemoteWindowStreamState,
  RemoteWindowStreamMemory,
  RemoteWindowStreamEvent,
  RemoteWindowStreamEvalContext,
  StreamTableAction
>;

const STREAM_TRANSITION_GUARDS = {
  '-': () => true,
  hasTarget: (_m, _e, ctx) => ctx.hasTarget,
  ordinary_and_hasTarget: (_m, e, ctx) => e.type === 'START_STREAM' && !e.takeover && ctx.hasTarget,
  takeover_and_hasTarget: (_m, e, ctx) => e.type === 'START_STREAM' && Boolean(e.takeover) && ctx.hasTarget,
  hasTarget_and_unoccupied: (m, _e, ctx) => ctx.hasTarget && !m.occupiedByOther,
  awaitCleanup: (_m, e) => e.type === 'STOP_REQUESTED' && Boolean(e.awaitCleanup),
  immediate: (_m, e) => e.type === 'STOP_REQUESTED' && !e.awaitCleanup,
} satisfies Record<typeof REMOTE_WINDOW_STREAM_TRANSITION_SPEC[number]['guard'], NonNullable<StreamTransitionRow['guard']>>;

const STREAM_TRANSITION_OPERATORS = {
  catalog_loading: {
    reduce: (m, _e, ctx, to) => ({
      ...m,
      state: to,
      enteredStateAtMs: ctx.nowMs,
      errorMessage: null,
      lastTransitionReason: '加载可串流窗口列表',
    }),
    actions: [{ reason: '加载可串流窗口列表', shouldFinalizeResources: false }],
  },
  catalog_ready: {
    reduce: (m, _e, ctx, to) => ({
      ...m,
      state: to,
      enteredStateAtMs: ctx.nowMs,
      lastTransitionReason: '窗口列表加载完成',
    }),
    actions: [{ reason: '窗口列表加载完成', shouldFinalizeResources: false }],
  },
  takeover_requested: {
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
  offer_sent: {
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
  target_switching: {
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
  rtc_negotiated: {
    reduce: (m, _e, ctx, to) => ({
      ...m,
      state: to,
      enteredStateAtMs: ctx.nowMs,
      lastTransitionReason: '信令协商完成，等待首帧视频',
    }),
    actions: [{ reason: '信令协商完成，等待首帧视频', shouldFinalizeResources: false }],
  },
  video_live: {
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
  occupied_notice: {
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
  stream_failed: {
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
  stop_resources: {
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
  cleanup_resources: {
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
  retry_offer: {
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
} satisfies Record<
  typeof REMOTE_WINDOW_STREAM_TRANSITION_SPEC[number]['emit'],
  Required<Pick<StreamTransitionRow, 'reduce' | 'actions'>>
>;

export const REMOTE_WINDOW_STREAM_TRANSITION_TABLE: readonly StreamTransitionRow[] =
  REMOTE_WINDOW_STREAM_TRANSITION_SPEC.map((row) => ({
    from: row.from,
    on: row.op,
    guard: STREAM_TRANSITION_GUARDS[row.guard],
    to: row.to,
    ...STREAM_TRANSITION_OPERATORS[row.emit],
  }));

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
