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

// @table:transitions object=VideoRenderPipeline module=video-render-pipeline-fsm initial=RENDER_IDLE
export const VIDEO_RENDER_PIPELINE_TRANSITION_SPEC = [
  { from: 'RENDER_IDLE', op: 'BIND_STREAM', guard: '-', to: 'AWAITING_FIRST_FRAME', emit: 'prepare_surface' },
  { from: 'AWAITING_FIRST_FRAME', op: 'FIRST_LIVE_FRAME', guard: '-', to: 'RENDERING_LIVE_FOCUS', emit: 'paint_live' },
  { from: 'AWAITING_FIRST_FRAME', op: 'OVERVIEW_CROP_READY', guard: '-', to: 'RENDERING_OVERVIEW_CROP', emit: 'paint_crop' },
  { from: 'RENDERING_OVERVIEW_CROP', op: 'FIRST_LIVE_FRAME', guard: '-', to: 'RENDERING_LIVE_FOCUS', emit: 'paint_live' },
  { from: 'RENDERING_LIVE_FOCUS', op: 'HOLD_FROZEN_FRAME', guard: '-', to: 'RENDERING_FROZEN_PLACEHOLDER', emit: 'freeze_frame' },
  { from: 'RENDERING_FROZEN_PLACEHOLDER', op: 'FIRST_LIVE_FRAME', guard: '-', to: 'RENDERING_LIVE_FOCUS', emit: 'paint_live' },
  { from: 'RENDERING_LIVE_FOCUS', op: 'SURFACE_FAILURE', guard: '-', to: 'RENDER_ERROR', emit: 'surface_fault' },
  { from: 'AWAITING_FIRST_FRAME', op: 'UNBIND_STREAM', guard: '-', to: 'RENDER_IDLE', emit: 'clear_surface' },
  { from: 'RENDERING_LIVE_FOCUS', op: 'UNBIND_STREAM', guard: '-', to: 'RENDER_IDLE', emit: 'clear_surface' },
  { from: 'RENDERING_OVERVIEW_CROP', op: 'UNBIND_STREAM', guard: '-', to: 'RENDER_IDLE', emit: 'clear_surface' },
  { from: 'RENDERING_FROZEN_PLACEHOLDER', op: 'UNBIND_STREAM', guard: '-', to: 'RENDER_IDLE', emit: 'clear_surface' },
  { from: 'RENDER_ERROR', op: 'UNBIND_STREAM', guard: '-', to: 'RENDER_IDLE', emit: 'clear_surface' },
] as const;

export const VIDEO_RENDER_PIPELINE_TRANSITION_TABLE: readonly FsmTransitionRow<
  VideoRenderPipelineState,
  VideoRenderPipelineMemory,
  VideoRenderPipelineEvent,
  number
>[] = [
  {
    from: '*',
    on: 'ATTACH_STREAM',
    to: (_m, e) => (e.type === 'ATTACH_STREAM' && e.hasFrozenFrame ? 'RENDERING_FROZEN_PLACEHOLDER' : 'AWAITING_FIRST_FRAME'),
    reduce: (m, e, nowMs, to) => ({
      ...m,
      state: to,
      hasFrozenFrame: e.type === 'ATTACH_STREAM' ? e.hasFrozenFrame : m.hasFrozenFrame,
      enteredStateAtMs: nowMs,
      lastError: null,
    }),
  },
  {
    from: 'IDLE',
    on: 'ENTER_OVERVIEW_CROP',
    refuse: 'cannot enter overview crop in IDLE',
  },
  {
    from: '*',
    on: 'ENTER_OVERVIEW_CROP',
    to: 'RENDERING_OVERVIEW_CROP',
    reduce: (m, _e, nowMs, to) => ({ ...m, state: to, enteredStateAtMs: nowMs, lastError: null }),
  },
  {
    from: 'IDLE',
    on: 'LIVE_FRAME_DECODED',
    refuse: 'ignore decoded frame in IDLE',
  },
  {
    from: '*',
    on: 'LIVE_FRAME_DECODED',
    guard: (_m, e) => e.type === 'LIVE_FRAME_DECODED' && (e.width <= 0 || e.height <= 0),
    refuse: 'invalid decoded frame dimensions',
  },
  {
    from: '*',
    on: 'LIVE_FRAME_DECODED',
    to: 'RENDERING_LIVE_FOCUS',
    reduce: (m, e, nowMs, to) => {
      if (e.type !== 'LIVE_FRAME_DECODED') return m;
      return {
        ...m,
        state: to,
        decodedWidth: e.width,
        decodedHeight: e.height,
        presentedFrames: e.presentedFrames,
        hasFrozenFrame: true,
        enteredStateAtMs: m.state === 'RENDERING_LIVE_FOCUS' ? m.enteredStateAtMs : nowMs,
        lastError: null,
      };
    },
  },
  {
    from: 'IDLE',
    on: 'STREAM_RECONNECTING',
    refuse: 'already IDLE',
  },
  {
    from: '*',
    on: 'STREAM_RECONNECTING',
    to: (m) => (m.hasFrozenFrame ? 'RENDERING_FROZEN_PLACEHOLDER' : 'AWAITING_FIRST_FRAME'),
    reduce: (m, _e, nowMs, to) => ({ ...m, state: to, enteredStateAtMs: nowMs }),
  },
  {
    from: '*',
    on: 'RENDER_FAILED',
    to: 'RENDER_ERROR',
    reduce: (m, e, nowMs, to) => ({
      ...m,
      state: to,
      enteredStateAtMs: nowMs,
      lastError: e.type === 'RENDER_FAILED' ? e.message : m.lastError,
    }),
  },
  {
    from: '*',
    on: 'DETACH_STREAM',
    to: 'IDLE',
    reduce: (_m, _e, nowMs) => createInitialVideoRenderPipelineMemory(nowMs),
  },
];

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
