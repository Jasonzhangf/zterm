/**
 * Pure zero-IO FSM operator for remote-window video render pipeline.
 * Unifies decode surface readiness, live focus canvas painting, overview crop fallback,
 * frozen-frame placeholder preservation, and terminal error state.
 */

import type { FsmEnabledOp } from './index';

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
  const s = memory.state;
  const paintLiveFocus = s === 'RENDERING_LIVE_FOCUS' || s === 'AWAITING_FIRST_FRAME';
  const paintOverviewCrop = s === 'RENDERING_OVERVIEW_CROP';
  const showFrozenPlaceholder = s === 'RENDERING_FROZEN_PLACEHOLDER' && memory.hasFrozenFrame;
  const clearSurface = s !== 'IDLE';

  return [
    { op: 'paintLiveFocus', enabled: paintLiveFocus, ...(paintLiveFocus ? {} : { reason: `live focus inactive in ${s}` }) },
    { op: 'paintOverviewCrop', enabled: paintOverviewCrop, ...(paintOverviewCrop ? {} : { reason: `overview crop inactive in ${s}` }) },
    { op: 'showFrozenPlaceholder', enabled: showFrozenPlaceholder, ...(showFrozenPlaceholder ? {} : { reason: `frozen frame unavailable in ${s}` }) },
    { op: 'clearSurface', enabled: clearSurface, ...(clearSurface ? {} : { reason: 'already IDLE' }) },
  ];
}

export function applyVideoRenderPipelineEvent(
  memory: VideoRenderPipelineMemory,
  event: VideoRenderPipelineEvent,
  nowMs = Date.now(),
): { memory: VideoRenderPipelineMemory; refusedReason?: string } {
  switch (event.type) {
    case 'ATTACH_STREAM':
      return {
        memory: {
          ...memory,
          state: event.hasFrozenFrame ? 'RENDERING_FROZEN_PLACEHOLDER' : 'AWAITING_FIRST_FRAME',
          hasFrozenFrame: event.hasFrozenFrame,
          enteredStateAtMs: nowMs,
          lastError: null,
        },
      };
    case 'ENTER_OVERVIEW_CROP':
      if (memory.state === 'IDLE') return { memory, refusedReason: 'cannot enter overview crop in IDLE' };
      return {
        memory: { ...memory, state: 'RENDERING_OVERVIEW_CROP', enteredStateAtMs: nowMs, lastError: null },
      };
    case 'LIVE_FRAME_DECODED':
      if (memory.state === 'IDLE') return { memory, refusedReason: 'ignore decoded frame in IDLE' };
      if (event.width <= 0 || event.height <= 0) {
        return { memory, refusedReason: 'invalid decoded frame dimensions' };
      }
      return {
        memory: {
          ...memory,
          state: 'RENDERING_LIVE_FOCUS',
          decodedWidth: event.width,
          decodedHeight: event.height,
          presentedFrames: event.presentedFrames,
          hasFrozenFrame: true,
          enteredStateAtMs: memory.state === 'RENDERING_LIVE_FOCUS' ? memory.enteredStateAtMs : nowMs,
          lastError: null,
        },
      };
    case 'STREAM_RECONNECTING':
      if (memory.state === 'IDLE') return { memory, refusedReason: 'already IDLE' };
      return {
        memory: {
          ...memory,
          state: memory.hasFrozenFrame ? 'RENDERING_FROZEN_PLACEHOLDER' : 'AWAITING_FIRST_FRAME',
          enteredStateAtMs: nowMs,
        },
      };
    case 'RENDER_FAILED':
      return {
        memory: { ...memory, state: 'RENDER_ERROR', enteredStateAtMs: nowMs, lastError: event.message },
      };
    case 'DETACH_STREAM':
      return {
        memory: createInitialVideoRenderPipelineMemory(nowMs),
      };
  }
}
