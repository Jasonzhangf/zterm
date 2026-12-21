/**
 * Pure zero-IO remote-window video render pipeline FSM, enabled-op projection
 * and state derivation operator. Runtime truth is owned by the pure Rust
 * circuit module `zterm_network::video_render_pipeline` through zero-import
 * `network_wasm`; exported tables below are compatibility/audit data and the
 * visibility map is a declarative UI projection.
 */

import type { FsmEnabledOp } from './index';
import { evalNetworkWasm } from '../remote-window/zterm-network-wasm.js';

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

export const VIDEO_RENDER_PIPELINE_ENABLED_OPS_TABLE: readonly {
  readonly op: VideoRenderPipelineOp;
  readonly allowedStates: readonly VideoRenderPipelineState[];
}[] = Object.freeze([
  { op: 'paintLiveFocus', allowedStates: ['RENDERING_LIVE_FOCUS', 'AWAITING_FIRST_FRAME'] },
  { op: 'paintOverviewCrop', allowedStates: ['RENDERING_OVERVIEW_CROP'] },
  { op: 'showFrozenPlaceholder', allowedStates: ['RENDERING_FROZEN_PLACEHOLDER'] },
  {
    op: 'clearSurface',
    allowedStates: [
      'AWAITING_FIRST_FRAME',
      'RENDERING_LIVE_FOCUS',
      'RENDERING_OVERVIEW_CROP',
      'RENDERING_FROZEN_PLACEHOLDER',
      'RENDER_ERROR',
    ],
  },
]);

export const VIDEO_RENDER_PIPELINE_TRANSITION_TABLE: readonly {
  readonly from: VideoRenderPipelineState | readonly VideoRenderPipelineState[] | '*';
  readonly on: VideoRenderPipelineEvent['type'] | readonly VideoRenderPipelineEvent['type'][];
}[] = Object.freeze([
  { from: '*', on: ['ATTACH_STREAM', 'RENDER_FAILED', 'DETACH_STREAM'] },
  {
    from: [
      'AWAITING_FIRST_FRAME',
      'RENDERING_LIVE_FOCUS',
      'RENDERING_OVERVIEW_CROP',
      'RENDERING_FROZEN_PLACEHOLDER',
      'RENDER_ERROR',
    ],
    on: ['ENTER_OVERVIEW_CROP', 'LIVE_FRAME_DECODED', 'STREAM_RECONNECTING'],
  },
  { from: 'IDLE', on: ['ENTER_OVERVIEW_CROP', 'LIVE_FRAME_DECODED', 'STREAM_RECONNECTING'] },
]);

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
  const outcome = evalNetworkWasm<
    { memory: VideoRenderPipelineMemory },
    { operations: EnabledVideoRenderPipelineOp[] }
  >('video_render_pipeline_enabled_ops', { memory });
  return outcome.operations;
}

export function applyVideoRenderPipelineEvent(
  memory: VideoRenderPipelineMemory,
  event: VideoRenderPipelineEvent,
  nowMs = Date.now(),
): { memory: VideoRenderPipelineMemory; refusedReason?: string } {
  const outcome = evalNetworkWasm<
    { memory: VideoRenderPipelineMemory; event: VideoRenderPipelineEvent; ctx: { nowMs: number } },
    { memory: VideoRenderPipelineMemory; refusedReason?: string }
  >('video_render_pipeline_transition', { memory, event, ctx: { nowMs } });
  return outcome.refusedReason !== undefined
    ? { memory: outcome.memory, refusedReason: outcome.refusedReason }
    : { memory: outcome.memory };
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
  const outcome = evalNetworkWasm<
    {
      streamStarted: boolean;
      receiverAttached: boolean;
      streamStatus: string;
      overviewCropVisible: boolean;
      hasDecodedFrame: boolean;
      frozenFrameAvailable: boolean;
    },
    { state: VideoRenderPipelineState }
  >('video_render_pipeline_derive_state', input);
  return outcome.state;
}