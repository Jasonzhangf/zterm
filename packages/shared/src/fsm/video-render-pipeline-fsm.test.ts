import { describe, expect, it } from 'vitest';
import {
  applyVideoRenderPipelineEvent,
  createInitialVideoRenderPipelineMemory,
  deriveVideoRenderPipelineState,
  VIDEO_RENDER_PIPELINE_TRANSITION_TABLE,
} from './video-render-pipeline-fsm';

describe('video render transitions', () => {
  const idle = createInitialVideoRenderPipelineMemory(0);
  const frame = { type: 'LIVE_FRAME_DECODED', width: 0, height: 20, presentedFrames: 1 } as const;
  const active = applyVideoRenderPipelineEvent(idle, { type: 'ATTACH_STREAM', hasFrozenFrame: false }, 1).memory;

  it.each([
    [idle, frame, 'ignore decoded frame in IDLE'],
    [idle, { type: 'ENTER_OVERVIEW_CROP' }, 'cannot enter overview crop in IDLE'],
    [idle, { type: 'STREAM_RECONNECTING' }, 'already IDLE'],
    [active, frame, 'invalid decoded frame dimensions'],
  ] as const)('refuses without changing memory (%s, %s)', (memory, event, refusedReason) => {
    const result = applyVideoRenderPipelineEvent(memory, event, 2);
    expect(result.refusedReason).toBe(refusedReason);
    expect(result.memory).toStrictEqual(memory);
  });

  it('presents a valid frame and retains it on reconnect', () => {
    const live = applyVideoRenderPipelineEvent(active, { ...frame, width: 10 }, 2).memory;
    expect(live.state).toBe('RENDERING_LIVE_FOCUS');
    expect(applyVideoRenderPipelineEvent(live, { type: 'STREAM_RECONNECTING' }, 3).memory.state)
      .toBe('RENDERING_FROZEN_PLACEHOLDER');
  });

  it('keeps Rust WASM truth authoritative over the compatibility manifest', () => {
    const row = VIDEO_RENDER_PIPELINE_TRANSITION_TABLE.find(
      entry => Array.isArray(entry.on) && entry.on.includes('DETACH_STREAM'),
    );
    const original = row ? [...row.on] : [];
    try {
      if (row) {
        Object.assign(row, { on: [...original, 'UNKNOWN_EVENT'] });
      }
      expect(applyVideoRenderPipelineEvent(active, { type: 'DETACH_STREAM' }, 2).memory.state).toBe('IDLE');
    } finally {
      if (row) {
        Object.assign(row, { on: original });
      }
    }
  });

  it('derives render state through the Rust WASM chip in priority order', () => {
    expect(deriveVideoRenderPipelineState({
      streamStarted: true,
      receiverAttached: true,
      streamStatus: 'error',
      overviewCropVisible: false,
      hasDecodedFrame: false,
      frozenFrameAvailable: false,
    })).toBe('RENDER_ERROR');
    expect(deriveVideoRenderPipelineState({
      streamStarted: true,
      receiverAttached: true,
      streamStatus: 'connected',
      overviewCropVisible: true,
      hasDecodedFrame: true,
      frozenFrameAvailable: true,
    })).toBe('RENDERING_OVERVIEW_CROP');
  });
});