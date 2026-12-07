import { describe, expect, it } from 'vitest';
import {
  createRemoteWindowAbrState,
  isBaselineRelativeRttSpike,
  resolvePreferredVideoCodecOrder,
  stepRemoteWindowAbr,
  updateBaselineRttMs,
} from './remote-window-abr';

describe('remote-window-abr shared operators', () => {
  it('tracks baseline RTT and avoids false congestion on steady cross-ocean links', () => {
    let baseline = updateBaselineRttMs(null, 290);
    expect(baseline).toBe(290);
    baseline = updateBaselineRttMs(baseline, 320);
    expect(baseline).toBe(290);
    expect(isBaselineRelativeRttSpike(320, baseline)).toBe(false);
    expect(isBaselineRelativeRttSpike(420, baseline)).toBe(true);
  });

  it('trims bitrate first on sustained congestion, responds to freeze/PLI storms, and lengthens GOP on stable zero-loss links', () => {
    let state = createRemoteWindowAbrState();
    const first = stepRemoteWindowAbr(state, {
      packetLossPct: 4.5,
      rttMs: 40,
      targetBitrateBps: 10_000_000,
      targetFps: 30,
      baseGopSec: 6,
      userLockedGop: false,
    });
    expect(first.action).toBe('none');
    const second = stepRemoteWindowAbr(first.state, {
      packetLossPct: 4.5,
      rttMs: 40,
      targetBitrateBps: 10_000_000,
      targetFps: 30,
      baseGopSec: 6,
      userLockedGop: false,
    });
    expect(second.action).toBe('congestion');
    expect(second.nextBitrateBps).toBeLessThan(10_000_000);
    expect(second.nextFps).toBe(30);
    expect(second.nextGopSec).toBe(4);

    // Low-loss PLI/freeze storm still steps bitrate down
    let stallState = createRemoteWindowAbrState();
    stallState = stepRemoteWindowAbr(stallState, {
      packetLossPct: 0.4,
      rttMs: 360,
      targetBitrateBps: 10_000_000,
      targetFps: 30,
      baseGopSec: 4,
      userLockedGop: false,
      freezeDelta: 1,
      pliDelta: 2,
    }).state;
    const stallStep = stepRemoteWindowAbr(stallState, {
      packetLossPct: 0.4,
      rttMs: 360,
      targetBitrateBps: 10_000_000,
      targetFps: 30,
      baseGopSec: 4,
      userLockedGop: false,
      freezeDelta: 1,
      pliDelta: 2,
    });
    expect(stallStep.action).toBe('congestion');
    expect(stallStep.nextBitrateBps).toBeLessThan(10_000_000);
    expect(stallStep.nextFps).toBe(30);

    // Steady cross-ocean 300ms RTT with 0% loss recovers and never throttles
    state = createRemoteWindowAbrState();
    for (let i = 0; i < 10; i += 1) {
      const res = stepRemoteWindowAbr(state, {
        packetLossPct: 0,
        rttMs: 300 + (i % 3) * 10,
        targetBitrateBps: 10_000_000,
        targetFps: 30,
        baseGopSec: 4,
        userLockedGop: false,
      });
      state = res.state;
      expect(res.action).not.toBe('congestion');
    }
    expect(state.adaptedGopSec).toBe(8);
  });

  it('resolves preferred video codec ordering consistently across platforms', () => {
    expect(resolvePreferredVideoCodecOrder('h264')[0]).toBe('H264');
    expect(resolvePreferredVideoCodecOrder('hevc')[0]).toBe('H265');
    expect(resolvePreferredVideoCodecOrder('auto')).toEqual(['H265', 'HEVC', 'VP9', 'AV1', 'H264', 'VP8']);
  });
});
