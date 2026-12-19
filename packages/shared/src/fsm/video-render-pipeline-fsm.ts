/**
 * Pure zero-IO declarative table-driven FSM operator for remote-window video render pipeline.
 * Unifies decode surface readiness, live focus canvas painting, overview crop fallback,
 * frozen-frame placeholder preservation, and terminal error state.
 */

import type { FsmEnabledOp } from './index';
import {
  evaluateEnabledOpsTable,
  evaluateFsmTable,
  type FsmEnabledOpRow,
  type FsmTransitionRow,
} from './table-engine';

export type VideoRenderPipelineState =
  | 'IDLE'
  | 'AWAITING_FIRST_FRAME'
  | 'RENDERING_LIVE_FOCUS'
  | 'RENDERING_OVERVIEW_CROP'
  | 'RENDERING_FROZEN_PLACEHOLDER'
  | 'RENDER_ERROR';

export type VideoRenderPipelineOp =
  | 'paintLiveFocus'
  | 'paintOverviewCrop'
  | 'showFrozenPlaceholder'
  | 'clearSurface';

export type EnabledVideoRenderPipelineOp = FsmEnabledOp<VideoRenderPipelineOp>;

export interface VideoRenderPipelineMemory {
  state: VideoRenderPipelineState;
  decodedWidth: number;
  decodedHeight: number;
  presentedFrames: number;
  hasFrozenFrame: boolean;
  enteredStateAtMs: number;
  lastError: string | null;
}

export type VideoRenderPipelineEvent =
  | { type: 'ATTACH_STREAM'; hasFrozenFrame: boolean }
  | { type: 'ENTER_OVERVIEW_CROP' }
  | { type: 'LIVE_FRAME_DECODED'; width: number; height: number; presentedFrames: number }
  | { type: 'STREAM_RECONNECTING' }
  | { type: 'RENDER_FAILED'; message: string }
  | { type: 'DETACH_STREAM' };

export const VIDEO_RENDER_PIPELINE_ENABLED_OPS_TABLE: readonly FsmEnabledOpRow<
  VideoRenderPipelineState,
  VideoRenderPipelineMemory,
  VideoRenderPipelineOp
>[] = [
  {
    op: 'paintLiveFocus',
    allowedStates: ['RENDERING_LIVE_FOCUS', 'AWAITING_FIRST_FRAME'],
    disabledReason: (m) => `live focus inactive in ${m.state}`,
  },
  {
    op: 'paintOverviewCrop',
    allowedStates: ['RENDERING_OVERVIEW_CROP'],
    disabledReason: (m) => `overview crop inactive in ${m.state}`,
  },
  {
    op: 'showFrozenPlaceholder',
    allowedStates: ['RENDERING_FROZEN_PLACEHOLDER'],
    guard: (m) => m.hasFrozenFrame,
    disabledReason: (m) => `frozen frame unavailable in ${m.state}`,
  },
  {
    op: 'clearSurface',
    allowedStates: [
      'AWAITING_FIRST_FRAME',
      'RENDERING_LIVE_FOCUS',
      'RENDERING_OVERVIEW_CROP',
      'RENDERING_FROZEN_PLACEHOLDER',
      'RENDER_ERROR',
    ],
    disabledReason: 'already IDLE',
  },
];

type VideoRow = FsmTransitionRow<VideoRenderPipelineState, VideoRenderPipelineMemory, VideoRenderPipelineEvent, number>;
type VideoRule = Omit<VideoRow, 'on'> & { op: VideoRenderPipelineEvent['type'] };

const attach: VideoRow['reduce'] = (m, e, nowMs, state) => ({
  ...m, state, hasFrozenFrame: e.type === 'ATTACH_STREAM' ? e.hasFrozenFrame : m.hasFrozenFrame,
  enteredStateAtMs: nowMs, lastError: null,
});
const reconnect: VideoRow['reduce'] = (m, _e, nowMs, state) => ({ ...m, state, enteredStateAtMs: nowMs });
const invalidFrame = (e: VideoRenderPipelineEvent) => e.type === 'LIVE_FRAME_DECODED' && (e.width <= 0 || e.height <= 0);
const detach: VideoRow['reduce'] = (_m, _e, nowMs, state) => ({ ...createInitialVideoRenderPipelineMemory(nowMs), state });

const decodeOkReduce: VideoRow['reduce'] = (m, e, nowMs, state) => {
  if (e.type !== 'LIVE_FRAME_DECODED') return m;
  return {
    ...m, state, decodedWidth: e.width, decodedHeight: e.height,
    presentedFrames: e.presentedFrames, hasFrozenFrame: true,
    enteredStateAtMs: m.state === state ? m.enteredStateAtMs : nowMs, lastError: null,
  };
};
const overviewReduce: VideoRow['reduce'] = (m, _e, nowMs, state) => ({ ...m, state, enteredStateAtMs: nowMs, lastError: null });
const failReduce: VideoRow['reduce'] = (m, e, nowMs, state) => ({ ...m, state, enteredStateAtMs: nowMs, lastError: e.type === 'RENDER_FAILED' ? e.message : m.lastError });

// @table:transitions object=VideoRenderPipeline module=video-render-pipeline-fsm initial=IDLE
const videoRows: readonly VideoRule[] = [
  { from: 'IDLE', op: 'ATTACH_STREAM', to: 'RENDERING_FROZEN_PLACEHOLDER', guard: (_m, e) => e.type === 'ATTACH_STREAM' && e.hasFrozenFrame, reduce: attach },
  { from: 'AWAITING_FIRST_FRAME', op: 'ATTACH_STREAM', to: 'RENDERING_FROZEN_PLACEHOLDER', guard: (_m, e) => e.type === 'ATTACH_STREAM' && e.hasFrozenFrame, reduce: attach },
  { from: 'RENDERING_LIVE_FOCUS', op: 'ATTACH_STREAM', to: 'RENDERING_FROZEN_PLACEHOLDER', guard: (_m, e) => e.type === 'ATTACH_STREAM' && e.hasFrozenFrame, reduce: attach },
  { from: 'RENDERING_OVERVIEW_CROP', op: 'ATTACH_STREAM', to: 'RENDERING_FROZEN_PLACEHOLDER', guard: (_m, e) => e.type === 'ATTACH_STREAM' && e.hasFrozenFrame, reduce: attach },
  { from: 'RENDERING_FROZEN_PLACEHOLDER', op: 'ATTACH_STREAM', to: 'RENDERING_FROZEN_PLACEHOLDER', guard: (_m, e) => e.type === 'ATTACH_STREAM' && e.hasFrozenFrame, reduce: attach },
  { from: 'RENDER_ERROR', op: 'ATTACH_STREAM', to: 'RENDERING_FROZEN_PLACEHOLDER', guard: (_m, e) => e.type === 'ATTACH_STREAM' && e.hasFrozenFrame, reduce: attach },
  { from: 'IDLE', op: 'ATTACH_STREAM', to: 'AWAITING_FIRST_FRAME', guard: (_m, e) => e.type === 'ATTACH_STREAM' && !e.hasFrozenFrame, reduce: attach },
  { from: 'AWAITING_FIRST_FRAME', op: 'ATTACH_STREAM', to: 'AWAITING_FIRST_FRAME', guard: (_m, e) => e.type === 'ATTACH_STREAM' && !e.hasFrozenFrame, reduce: attach },
  { from: 'RENDERING_LIVE_FOCUS', op: 'ATTACH_STREAM', to: 'AWAITING_FIRST_FRAME', guard: (_m, e) => e.type === 'ATTACH_STREAM' && !e.hasFrozenFrame, reduce: attach },
  { from: 'RENDERING_OVERVIEW_CROP', op: 'ATTACH_STREAM', to: 'AWAITING_FIRST_FRAME', guard: (_m, e) => e.type === 'ATTACH_STREAM' && !e.hasFrozenFrame, reduce: attach },
  { from: 'RENDERING_FROZEN_PLACEHOLDER', op: 'ATTACH_STREAM', to: 'AWAITING_FIRST_FRAME', guard: (_m, e) => e.type === 'ATTACH_STREAM' && !e.hasFrozenFrame, reduce: attach },
  { from: 'RENDER_ERROR', op: 'ATTACH_STREAM', to: 'AWAITING_FIRST_FRAME', guard: (_m, e) => e.type === 'ATTACH_STREAM' && !e.hasFrozenFrame, reduce: attach },
  { from: 'IDLE', op: 'ENTER_OVERVIEW_CROP', to: 'IDLE', refuse: 'cannot enter overview crop in IDLE' },
  { from: 'AWAITING_FIRST_FRAME', op: 'ENTER_OVERVIEW_CROP', to: 'RENDERING_OVERVIEW_CROP', reduce: overviewReduce },
  { from: 'RENDERING_LIVE_FOCUS', op: 'ENTER_OVERVIEW_CROP', to: 'RENDERING_OVERVIEW_CROP', reduce: overviewReduce },
  { from: 'RENDERING_OVERVIEW_CROP', op: 'ENTER_OVERVIEW_CROP', to: 'RENDERING_OVERVIEW_CROP', reduce: overviewReduce },
  { from: 'RENDERING_FROZEN_PLACEHOLDER', op: 'ENTER_OVERVIEW_CROP', to: 'RENDERING_OVERVIEW_CROP', reduce: overviewReduce },
  { from: 'RENDER_ERROR', op: 'ENTER_OVERVIEW_CROP', to: 'RENDERING_OVERVIEW_CROP', reduce: overviewReduce },
  { from: 'IDLE', op: 'LIVE_FRAME_DECODED', to: 'IDLE', refuse: 'ignore decoded frame in IDLE' },
  { from: 'AWAITING_FIRST_FRAME', op: 'LIVE_FRAME_DECODED', guard: (_m, e) => invalidFrame(e), refuse: 'invalid decoded frame dimensions' },
  { from: 'RENDERING_LIVE_FOCUS', op: 'LIVE_FRAME_DECODED', guard: (_m, e) => invalidFrame(e), refuse: 'invalid decoded frame dimensions' },
  { from: 'RENDERING_OVERVIEW_CROP', op: 'LIVE_FRAME_DECODED', guard: (_m, e) => invalidFrame(e), refuse: 'invalid decoded frame dimensions' },
  { from: 'RENDERING_FROZEN_PLACEHOLDER', op: 'LIVE_FRAME_DECODED', guard: (_m, e) => invalidFrame(e), refuse: 'invalid decoded frame dimensions' },
  { from: 'RENDER_ERROR', op: 'LIVE_FRAME_DECODED', guard: (_m, e) => invalidFrame(e), refuse: 'invalid decoded frame dimensions' },
  { from: 'AWAITING_FIRST_FRAME', op: 'LIVE_FRAME_DECODED', to: 'RENDERING_LIVE_FOCUS', guard: (_m, e) => !invalidFrame(e), reduce: decodeOkReduce },
  { from: 'RENDERING_LIVE_FOCUS', op: 'LIVE_FRAME_DECODED', to: 'RENDERING_LIVE_FOCUS', guard: (_m, e) => !invalidFrame(e), reduce: decodeOkReduce },
  { from: 'RENDERING_OVERVIEW_CROP', op: 'LIVE_FRAME_DECODED', to: 'RENDERING_LIVE_FOCUS', guard: (_m, e) => !invalidFrame(e), reduce: decodeOkReduce },
  { from: 'RENDERING_FROZEN_PLACEHOLDER', op: 'LIVE_FRAME_DECODED', to: 'RENDERING_LIVE_FOCUS', guard: (_m, e) => !invalidFrame(e), reduce: decodeOkReduce },
  { from: 'RENDER_ERROR', op: 'LIVE_FRAME_DECODED', to: 'RENDERING_LIVE_FOCUS', guard: (_m, e) => !invalidFrame(e), reduce: decodeOkReduce },
  { from: 'IDLE', op: 'STREAM_RECONNECTING', to: 'IDLE', refuse: 'already IDLE' },
  { from: 'AWAITING_FIRST_FRAME', op: 'STREAM_RECONNECTING', to: 'RENDERING_FROZEN_PLACEHOLDER', guard: m => m.hasFrozenFrame, reduce: reconnect },
  { from: 'RENDERING_LIVE_FOCUS', op: 'STREAM_RECONNECTING', to: 'RENDERING_FROZEN_PLACEHOLDER', guard: m => m.hasFrozenFrame, reduce: reconnect },
  { from: 'RENDERING_OVERVIEW_CROP', op: 'STREAM_RECONNECTING', to: 'RENDERING_FROZEN_PLACEHOLDER', guard: m => m.hasFrozenFrame, reduce: reconnect },
  { from: 'RENDERING_FROZEN_PLACEHOLDER', op: 'STREAM_RECONNECTING', to: 'RENDERING_FROZEN_PLACEHOLDER', guard: m => m.hasFrozenFrame, reduce: reconnect },
  { from: 'RENDER_ERROR', op: 'STREAM_RECONNECTING', to: 'RENDERING_FROZEN_PLACEHOLDER', guard: m => m.hasFrozenFrame, reduce: reconnect },
  { from: 'AWAITING_FIRST_FRAME', op: 'STREAM_RECONNECTING', to: 'AWAITING_FIRST_FRAME', guard: m => !m.hasFrozenFrame, reduce: reconnect },
  { from: 'RENDERING_LIVE_FOCUS', op: 'STREAM_RECONNECTING', to: 'AWAITING_FIRST_FRAME', guard: m => !m.hasFrozenFrame, reduce: reconnect },
  { from: 'RENDERING_OVERVIEW_CROP', op: 'STREAM_RECONNECTING', to: 'AWAITING_FIRST_FRAME', guard: m => !m.hasFrozenFrame, reduce: reconnect },
  { from: 'RENDERING_FROZEN_PLACEHOLDER', op: 'STREAM_RECONNECTING', to: 'AWAITING_FIRST_FRAME', guard: m => !m.hasFrozenFrame, reduce: reconnect },
  { from: 'RENDER_ERROR', op: 'STREAM_RECONNECTING', to: 'AWAITING_FIRST_FRAME', guard: m => !m.hasFrozenFrame, reduce: reconnect },
  { from: 'IDLE', op: 'RENDER_FAILED', to: 'RENDER_ERROR', reduce: failReduce },
  { from: 'AWAITING_FIRST_FRAME', op: 'RENDER_FAILED', to: 'RENDER_ERROR', reduce: failReduce },
  { from: 'RENDERING_LIVE_FOCUS', op: 'RENDER_FAILED', to: 'RENDER_ERROR', reduce: failReduce },
  { from: 'RENDERING_OVERVIEW_CROP', op: 'RENDER_FAILED', to: 'RENDER_ERROR', reduce: failReduce },
  { from: 'RENDERING_FROZEN_PLACEHOLDER', op: 'RENDER_FAILED', to: 'RENDER_ERROR', reduce: failReduce },
  { from: 'RENDER_ERROR', op: 'RENDER_FAILED', to: 'RENDER_ERROR', reduce: failReduce },
  { from: 'IDLE', op: 'DETACH_STREAM', to: 'IDLE', reduce: detach },
  { from: 'AWAITING_FIRST_FRAME', op: 'DETACH_STREAM', to: 'IDLE', reduce: detach },
  { from: 'RENDERING_LIVE_FOCUS', op: 'DETACH_STREAM', to: 'IDLE', reduce: detach },
  { from: 'RENDERING_OVERVIEW_CROP', op: 'DETACH_STREAM', to: 'IDLE', reduce: detach },
  { from: 'RENDERING_FROZEN_PLACEHOLDER', op: 'DETACH_STREAM', to: 'IDLE', reduce: detach },
  { from: 'RENDER_ERROR', op: 'DETACH_STREAM', to: 'IDLE', reduce: detach },
];

export const VIDEO_RENDER_PIPELINE_TRANSITION_TABLE: readonly VideoRow[] = videoRows.map(
  ({ op, ...row }) => ({ ...row, on: op }),
);

export function createInitialVideoRenderPipelineMemory(nowMs = Date.now()): VideoRenderPipelineMemory {
  return {
    state: 'IDLE',
    decodedWidth: 0,
    decodedHeight: 0,
    presentedFrames: 0,
    hasFrozenFrame: false,
    enteredStateAtMs: nowMs,
    lastError: null,
  };
}

export function enabledVideoRenderPipelineOperations(
  memory: VideoRenderPipelineMemory,
): EnabledVideoRenderPipelineOp[] {
  return evaluateEnabledOpsTable(VIDEO_RENDER_PIPELINE_ENABLED_OPS_TABLE, memory, undefined);
}

export function applyVideoRenderPipelineEvent(
  memory: VideoRenderPipelineMemory,
  event: VideoRenderPipelineEvent,
  nowMs = Date.now(),
): { memory: VideoRenderPipelineMemory; refusedReason?: string } {
  const result = evaluateFsmTable(VIDEO_RENDER_PIPELINE_TRANSITION_TABLE, memory, event, nowMs);
  return result.refusedReason !== undefined
    ? { memory: result.memory, refusedReason: result.refusedReason }
    : { memory: result.memory };
}

/**
 * Pure declarative UI projection derived from VideoRenderPipelineState.
 */
export interface VideoRenderVisibilityProjection {
  readonly showWallpaper: boolean;
  readonly showStageStatus: boolean;
  readonly focusCanvasOpacity: 0 | 1;
  readonly showOverviewCrop: boolean;
  readonly showLiveVideo?: true;
}

export const VIDEO_RENDER_VISIBILITY_TABLE: Readonly<Record<VideoRenderPipelineState, VideoRenderVisibilityProjection>> = {
  IDLE: { showWallpaper: true, showStageStatus: true, focusCanvasOpacity: 0, showOverviewCrop: false },
  AWAITING_FIRST_FRAME: { showWallpaper: true, showStageStatus: true, focusCanvasOpacity: 0, showOverviewCrop: false },
  RENDERING_LIVE_FOCUS: { showWallpaper: false, showStageStatus: false, focusCanvasOpacity: 1, showOverviewCrop: false, showLiveVideo: true },
  RENDERING_OVERVIEW_CROP: { showWallpaper: false, showStageStatus: false, focusCanvasOpacity: 0, showOverviewCrop: true },
  RENDERING_FROZEN_PLACEHOLDER: { showWallpaper: false, showStageStatus: false, focusCanvasOpacity: 1, showOverviewCrop: false },
  RENDER_ERROR: { showWallpaper: true, showStageStatus: false, focusCanvasOpacity: 0, showOverviewCrop: false },
};

export function deriveVideoRenderPipelineState(input: {
  streamStarted: boolean;
  receiverAttached: boolean;
  streamStatus: string;
  overviewCropVisible: boolean;
  hasDecodedFrame: boolean;
  frozenFrameAvailable: boolean;
}): VideoRenderPipelineState {
  if (input.streamStatus === 'error' && !input.frozenFrameAvailable) return 'RENDER_ERROR';
  if (!input.streamStarted && !input.frozenFrameAvailable) return 'IDLE';
  if (input.overviewCropVisible) return 'RENDERING_OVERVIEW_CROP';
  if (input.hasDecodedFrame) return 'RENDERING_LIVE_FOCUS';
  if (input.frozenFrameAvailable) return 'RENDERING_FROZEN_PLACEHOLDER';
  if (input.streamStarted && input.receiverAttached) return 'AWAITING_FIRST_FRAME';
  return 'IDLE';
}
