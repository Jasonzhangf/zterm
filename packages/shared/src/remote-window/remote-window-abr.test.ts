import { describe, expect, it } from 'vitest';
import {
  applyBitrateToResolution,
  applyRemoteWindowSenderDegradationPreference,
  decideRemoteWindowProfileApplyAction,
  resolveRemoteWindowResolutionDimensions,
  resolveRemoteWindowStreamResolution,
  classifyLossAttribution,
  createClientLinkTelemetryState,
  createRemoteWindowAbrState,
  evaluateClientLinkTelemetry,
  isBaselineRelativeRttSpike,
  REMOTE_WINDOW_SLOW_START_BITRATE_CAP_BPS,
  resolveAdaptiveAbrCeilingPolicy,
  resolveAutoRouteRecommendation,
  resolveClientCodecNegotiation,
  resolvePreferredVideoCodecOrder,
  resolveRuntimePreferredVideoCodec,
  resolveSlowStartBitrateBps,
  stepRemoteWindowAbr,
  updateBaselineRttMs,
} from './remote-window-abr';

describe('remote-window-abr shared operators', () => {
  it('resolves adaptive ABR ceiling policy for LAN, P2P, unknown, and Relay paths', () => {
    expect(resolveAdaptiveAbrCeilingPolicy('lan', false, true)).toEqual({
      maxCeilingBitrateBps: 80_000_000,
      maxCeilingFps: 144,
    });
    expect(resolveAdaptiveAbrCeilingPolicy('lan', false, false)).toEqual({
      maxCeilingBitrateBps: 80_000_000,
      maxCeilingFps: 120,
    });
    expect(resolveAdaptiveAbrCeilingPolicy('lan', true, true)).toEqual({
      maxCeilingBitrateBps: 80_000_000,
      maxCeilingFps: 90,
    });
    expect(resolveAdaptiveAbrCeilingPolicy('p2p', false, true)).toEqual({
      maxCeilingBitrateBps: 35_000_000,
      maxCeilingFps: 90,
    });
    expect(resolveAdaptiveAbrCeilingPolicy('unknown', false, false)).toEqual({
      maxCeilingBitrateBps: 35_000_000,
      maxCeilingFps: 90,
    });
    expect(resolveAdaptiveAbrCeilingPolicy('relay', false, true)).toEqual({
      maxCeilingBitrateBps: 12_000_000,
      maxCeilingFps: 60,
    });
  });

  it('tracks baseline RTT and avoids false congestion on steady cross-ocean links', () => {
    let baseline = updateBaselineRttMs(null, 290);
    expect(baseline).toBe(290);
    baseline = updateBaselineRttMs(baseline, 320);
    expect(baseline).toBe(290);
    expect(isBaselineRelativeRttSpike(320, baseline)).toBe(false);
    expect(isBaselineRelativeRttSpike(420, baseline)).toBe(true);
  });

  it('uses long-window EWMA stability, trims bitrate gently on sustained congestion, and caps GOP to [4s, 8s]', () => {
    let state = createRemoteWindowAbrState();
    // 3 short ticks of 5.5% loss should NOT prematurely thrash before the 4-tick window
    for (let i = 0; i < 3; i += 1) {
      const res = stepRemoteWindowAbr(state, {
        packetLossPct: 5.5,
        rttMs: 40,
        targetBitrateBps: 10_000_000,
        targetFps: 30,
        baseGopSec: 6,
        userLockedGop: false,
      });
      expect(res.action).toBe('none');
      state = res.state;
    }
    const fourth = stepRemoteWindowAbr(state, {
      packetLossPct: 5.5,
      rttMs: 40,
      targetBitrateBps: 10_000_000,
      targetFps: 30,
      baseGopSec: 6,
      userLockedGop: false,
    });
    expect(fourth.action).toBe('congestion');
    expect(fourth.nextBitrateBps).toBe(8_800_000);
    expect(fourth.nextFps).toBe(24);
    expect(fourth.nextGopSec).toBe(6);

    // Recovery requires 8 sustained clean ticks (no 2-tick sawtooth oscillation)
    let recState = fourth.state;
    for (let i = 0; i < 7; i += 1) {
      const res = stepRemoteWindowAbr(recState, {
        packetLossPct: 0,
        rttMs: 40,
        targetBitrateBps: 10_000_000,
        targetFps: 30,
        baseGopSec: 6,
        userLockedGop: false,
      });
      expect(res.action).toBe('none');
      recState = res.state;
    }
    // Once ewmaLossPct drops below 1.2% and cleanStreak reaches 8, bitrate gently recovers
    let recovered = false;
    for (let i = 0; i < 12; i += 1) {
      const res = stepRemoteWindowAbr(recState, {
        packetLossPct: 0,
        rttMs: 40,
        targetBitrateBps: 10_000_000,
        targetFps: 30,
        baseGopSec: 6,
        userLockedGop: false,
      });
      recState = res.state;
      if (res.action === 'recover-or-gop' && res.nextBitrateBps > 8_800_000) {
        recovered = true;
        expect(res.nextBitrateBps).toBeLessThanOrEqual(9_600_000);
        break;
      }
    }
    expect(recovered).toBe(true);

    // Severe freeze storm steps down faster (2 ticks)
    let stallState = createRemoteWindowAbrState();
    stallState = stepRemoteWindowAbr(stallState, {
      packetLossPct: 0.4,
      rttMs: 360,
      targetBitrateBps: 10_000_000,
      targetFps: 30,
      baseGopSec: 4,
      userLockedGop: false,
      freezeDelta: 2,
      pliDelta: 2,
    }).state;
    const stallStep = stepRemoteWindowAbr(stallState, {
      packetLossPct: 0.4,
      rttMs: 360,
      targetBitrateBps: 10_000_000,
      targetFps: 30,
      baseGopSec: 4,
      userLockedGop: false,
      freezeDelta: 2,
      pliDelta: 2,
    });
    expect(stallStep.action).toBe('congestion');
    expect(stallStep.nextBitrateBps).toBeLessThan(10_000_000);
    expect(stallStep.nextFps).toBe(24);

    // Steady cross-ocean 300ms RTT with 0% loss steps GOP up to 15s (long GOP on stable links)
    state = createRemoteWindowAbrState();
    for (let i = 0; i < 60; i += 1) {
      const res = stepRemoteWindowAbr(state, {
        packetLossPct: 0,
        rttMs: 300 + (i % 3) * 10,
        targetBitrateBps: 10_000_000,
        targetFps: 30,
        baseGopSec: 6,
        userLockedGop: false,
      });
      state = res.state;
      expect(res.action).not.toBe('congestion');
    }
    expect(state.adaptedGopSec).toBe(15);
  });

  it('starts at slow-start bitrate cap and probes upward gently only when clean', () => {
    expect(resolveSlowStartBitrateBps(10_000_000)).toBe(REMOTE_WINDOW_SLOW_START_BITRATE_CAP_BPS);
    expect(resolveSlowStartBitrateBps(2_000_000)).toBe(2_000_000);
    expect(resolveSlowStartBitrateBps(10_000_000, { bypassSlowStart: true })).toBe(10_000_000);
    expect(resolveSlowStartBitrateBps(10_000_000, { userLockedBitrate: true })).toBe(10_000_000);

    let state = createRemoteWindowAbrState(REMOTE_WINDOW_SLOW_START_BITRATE_CAP_BPS);
    let probedUp = false;
    for (let i = 0; i < 10; i += 1) {
      const res = stepRemoteWindowAbr(state, {
        packetLossPct: 0,
        rttMs: 24,
        targetBitrateBps: 10_000_000,
        targetFps: 30,
        baseGopSec: 4,
        userLockedGop: false,
      });
      state = res.state;
      if (res.action === 'recover-or-gop' && res.nextBitrateBps > REMOTE_WINDOW_SLOW_START_BITRATE_CAP_BPS) {
        probedUp = true;
        expect(res.nextBitrateBps).toBeLessThanOrEqual(3_800_000);
        break;
      }
    }
    expect(probedUp).toBe(true);
  });

  it('attributes loss by priority: bitrate overshoot vs route degraded vs network loss', () => {
    const overshoot = classifyLossAttribution({
      currentBitrateBps: 8_200_000,
      estimatedCeilingBps: 3_000_000,
      ewmaLossPct: 18,
      clampedLoss: 40,
      rttMs: 720,
      baselineRttMs: 20,
      rttCongested: true,
      congested: true,
    });
    expect(overshoot.attribution).toBe('bitrate-overshoot');
    expect(overshoot.diagnosis).toContain('策略码率超实测上限');

    const routeBad = classifyLossAttribution({
      currentBitrateBps: 2_000_000,
      estimatedCeilingBps: 3_000_000,
      ewmaLossPct: 8,
      clampedLoss: 10,
      rttMs: 420,
      baselineRttMs: 220,
      rttCongested: true,
      congested: true,
    });
    expect(routeBad.attribution).toBe('route-degraded');

    const netLoss = classifyLossAttribution({
      currentBitrateBps: 2_000_000,
      estimatedCeilingBps: 3_000_000,
      ewmaLossPct: 6,
      clampedLoss: 6,
      rttMs: 24,
      baselineRttMs: 20,
      rttCongested: false,
      congested: true,
    });
    expect(netLoss.attribution).toBe('network-loss');
  });

  it('resolves preferred video codec ordering consistently across platforms', () => {
    expect(resolvePreferredVideoCodecOrder('h264')[0]).toBe('H264');
    expect(resolvePreferredVideoCodecOrder('hevc')[0]).toBe('H265');
    expect(resolvePreferredVideoCodecOrder('auto')).toEqual(['H264', 'H265', 'HEVC', 'VP9', 'AV1', 'VP8']);
    expect(resolveRuntimePreferredVideoCodec('auto', [{ mimeType: 'video/H264' }, { mimeType: 'video/H265' }])).toBe('h264');
    expect(resolveRuntimePreferredVideoCodec(null, [{ mimeType: 'video/H264' }])).toBe('h264');
    expect(resolveRuntimePreferredVideoCodec('h264', [{ mimeType: 'video/H265' }])).toBe('h264');
    expect(resolveRuntimePreferredVideoCodec('hevc', [{ mimeType: 'video/H265' }])).toBe('hevc');
    expect(resolveRuntimePreferredVideoCodec('h265', [{ mimeType: 'video/H265' }])).toBe('hevc');
    expect(resolveRuntimePreferredVideoCodec('hevc', [{ mimeType: 'video/H264' }])).toBe('h264');
    expect(resolveClientCodecNegotiation('auto', [{ mimeType: 'video/H264' }, { mimeType: 'video/H265' }])).toEqual({
      preferredCodec: 'h264',
      supportedCodecs: ['h264'],
      initiateHevc: false,
    });
    expect(resolveClientCodecNegotiation('hevc', [{ mimeType: 'video/H264' }, { mimeType: 'video/H265' }])).toEqual({
      preferredCodec: 'hevc',
      supportedCodecs: ['hevc', 'h264'],
      initiateHevc: true,
    });
    expect(resolveClientCodecNegotiation('hevc', [{ mimeType: 'video/H264' }])).toEqual({
      preferredCodec: 'h264',
      supportedCodecs: ['h264'],
      initiateHevc: false,
    });
    expect(resolveClientCodecNegotiation('vp9', [{ mimeType: 'video/VP9' }])).toEqual({
      preferredCodec: 'vp9',
      supportedCodecs: ['vp9', 'h264'],
      initiateHevc: false,
    });
    // Host capability gating: legacy / Windows hosts without `codec:hevc` always negotiate H.264.
    expect(resolveClientCodecNegotiation('hevc', [{ mimeType: 'video/H265' }], ['codec:h264'])).toEqual({
      preferredCodec: 'h264',
      supportedCodecs: ['h264'],
      initiateHevc: false,
    });
    expect(resolveClientCodecNegotiation('hevc', [{ mimeType: 'video/H265' }], [])).toEqual({
      preferredCodec: 'h264',
      supportedCodecs: ['h264'],
      initiateHevc: false,
    });
    expect(resolveClientCodecNegotiation('hevc', [{ mimeType: 'video/H265' }], ['codec:h264', 'codec:hevc'])).toEqual({
      preferredCodec: 'hevc',
      supportedCodecs: ['hevc', 'h264'],
      initiateHevc: true,
    });
    // `auto` remains H.264 even when both host and client support HEVC (explicit client opt-in required).
    expect(resolveClientCodecNegotiation('auto', [{ mimeType: 'video/H265' }], ['codec:h264', 'codec:hevc'])).toEqual({
      preferredCodec: 'h264',
      supportedCodecs: ['h264'],
      initiateHevc: false,
    });
  });

  it('locks capture resolution in balanced/quality and only gradient-downscales smooth at the final stage', () => {
    expect(applyBitrateToResolution(3840, 2160, 6_000_000, 'balanced')).toEqual({ width: 3840, height: 2160, scale: 1 });
    expect(applyBitrateToResolution(3840, 2160, 3_000_000, 'balanced')).toEqual({ width: 3840, height: 2160, scale: 1 });
    expect(applyBitrateToResolution(3840, 2160, 1_000_000, 'balanced', { atFinalStage: true, currentScale: 1.0 })).toEqual({ width: 3840, height: 2160, scale: 1 });
    expect(applyBitrateToResolution(3840, 2160, 1_000_000, 'quality', { atFinalStage: true, currentScale: 1.0 })).toEqual({ width: 3840, height: 2160, scale: 1 });
    expect(applyBitrateToResolution(3840, 2160, 1_000_000, 'smooth')).toEqual({ width: 3840, height: 2160, scale: 1 });
    expect(applyBitrateToResolution(3840, 2160, 1_000_000, 'smooth', { atFinalStage: true, currentScale: 1.0 })).toEqual({ width: 3456, height: 1944, scale: 0.9 });
    expect(applyBitrateToResolution(3840, 2160, 1_000_000, 'smooth', { atFinalStage: true, currentScale: 0.9 })).toEqual({ width: 3072, height: 1728, scale: 0.8 });
    expect(applyBitrateToResolution(3840, 2160, 1_000_000, 'smooth', { atFinalStage: true, currentScale: 0.8 })).toEqual({ width: 2688, height: 1512, scale: 0.7 });
    expect(applyBitrateToResolution(3840, 2160, 1_000_000, 'smooth', { atFinalStage: true, currentScale: 0.7 })).toEqual({ width: 2304, height: 1296, scale: 0.6 });
    expect(applyBitrateToResolution(3840, 2160, 1_000_000, 'smooth', { atFinalStage: true, currentScale: 0.6 })).toEqual({ width: 1920, height: 1080, scale: 0.5 });
    expect(applyBitrateToResolution(3840, 2160, 1_000_000, 'smooth', { atFinalStage: true, currentScale: 0.5 })).toEqual({ width: 1920, height: 1080, scale: 0.5 });

    const rec = resolveAutoRouteRecommendation({
      routePolicy: 'auto',
      lossAttribution: 'route-degraded',
      rttMs: 420,
      baselineRttMs: 210,
      pathLabel: 'Tailscale',
      routeDegradedStreak: 8,
      alreadyOverridden: false,
      probes: [{ id: 'webrtc-turn-relay', ok: true, rttMs: 28 }],
    });
    expect(rec.switchTo).toBe('relay-only');
  });

  it('resolves explicit manual resolution modes and locks sender degradationPreference to maintain-resolution', async () => {
    expect(resolveRemoteWindowResolutionDimensions({ width: 3840, height: 2160 }, 'native')).toEqual({ width: 3840, height: 2160 });
    expect(resolveRemoteWindowResolutionDimensions({ width: 3840, height: 2160 }, '2160p')).toEqual({ width: 3840, height: 2160 });
    expect(resolveRemoteWindowResolutionDimensions({ width: 3840, height: 2160 }, '1080p')).toEqual({ width: 1920, height: 1080 });
    expect(resolveRemoteWindowResolutionDimensions({ width: 3840, height: 2160 }, '720p')).toEqual({ width: 1280, height: 720 });
    expect(resolveRemoteWindowResolutionDimensions({ width: 3840, height: 2160 }, 'half')).toEqual({ width: 1920, height: 1080 });

    const params: { degradationPreference?: string; encodings: unknown[] } = { encodings: [] };
    let applied: unknown = null;
    const mockSender = {
      getParameters: () => params,
      setParameters: async (next: unknown) => {
        applied = next;
      },
    } as unknown as RTCRtpSender;
    const ok = await applyRemoteWindowSenderDegradationPreference(mockSender);
    expect(ok).toBe(true);
    expect((applied as { degradationPreference?: string })?.degradationPreference).toBe('maintain-resolution');
  });

  it('follows FPS-first congestion trim down to the 10fps floor and ramps smoothly on healthy links', () => {
    let qualityState = createRemoteWindowAbrState(8_000_000);
    let smoothState = createRemoteWindowAbrState(8_000_000);
    let qRes = stepRemoteWindowAbr(qualityState, {
      packetLossPct: 7.5, rttMs: 40, targetBitrateBps: 8_000_000, targetFps: 30, baseGopSec: 4, userLockedGop: true, preference: 'quality',
    });
    let sRes = stepRemoteWindowAbr(smoothState, {
      packetLossPct: 7.5, rttMs: 40, targetBitrateBps: 8_000_000, targetFps: 30, baseGopSec: 4, userLockedGop: true, preference: 'smooth',
    });
    for (let i = 0; i < 16; i++) {
      qRes = stepRemoteWindowAbr(qRes.state, {
        packetLossPct: 7.5, rttMs: 40, targetBitrateBps: 8_000_000, targetFps: 30, baseGopSec: 4, userLockedGop: true, preference: 'quality',
      });
      sRes = stepRemoteWindowAbr(sRes.state, {
        packetLossPct: 7.5, rttMs: 40, targetBitrateBps: 8_000_000, targetFps: 30, baseGopSec: 4, userLockedGop: true, preference: 'smooth',
      });
    }
    expect(qRes.nextFps).toBeGreaterThanOrEqual(10);
    expect(sRes.nextFps).toBeGreaterThanOrEqual(10);
    expect(sRes.nextFps).toBeLessThan(30);
    expect(qRes.nextBitrateBps).toBeGreaterThan(sRes.nextBitrateBps);

    // On a healthy link, even smooth preference smoothly ramps up toward high bitrate + 60fps.
    let rampState = createRemoteWindowAbrState(4_000_000);
    let rampRes = stepRemoteWindowAbr(rampState, {
      packetLossPct: 0, rttMs: 25, targetBitrateBps: 4_000_000, targetFps: 30,
      maxCeilingBitrateBps: 12_000_000, maxCeilingFps: 60,
      baseGopSec: 4, userLockedGop: true, preference: 'smooth',
    });
    for (let i = 0; i < 7; i++) {
      rampRes = stepRemoteWindowAbr(rampRes.state, {
        packetLossPct: 0, rttMs: 25, targetBitrateBps: 4_000_000, targetFps: 30,
        maxCeilingBitrateBps: 12_000_000, maxCeilingFps: 60,
        baseGopSec: 4, userLockedGop: true, preference: 'smooth',
      });
    }
    expect(rampRes.action).toBe('recover-or-gop');
    expect(rampRes.nextBitrateBps).toBeGreaterThan(4_000_000);
    expect(rampRes.nextBitrateBps).toBeLessThan(6_000_000); // smooth small step, no abrupt jump
    expect(rampRes.nextFps).toBe(45);
  });

  it('probes non-game ceilings past 30fps on relay and past 60fps on p2p and 4k lan', () => {
    expect(resolveAdaptiveAbrCeilingPolicy('lan', true, false)).toEqual({
      maxCeilingBitrateBps: 80_000_000,
      maxCeilingFps: 90,
    });
    expect(resolveAdaptiveAbrCeilingPolicy('lan', false, false)).toEqual({
      maxCeilingBitrateBps: 80_000_000,
      maxCeilingFps: 120,
    });
    expect(resolveAdaptiveAbrCeilingPolicy('p2p', false, false)).toEqual({
      maxCeilingBitrateBps: 35_000_000,
      maxCeilingFps: 90,
    });
    expect(resolveAdaptiveAbrCeilingPolicy('relay', false, false)).toEqual({
      maxCeilingBitrateBps: 12_000_000,
      maxCeilingFps: 60,
    });
  });

  it('ramps cleanly to 144fps in gameMode and trims fps before crushing bitrate on congestion', () => {
    let rampRes = stepRemoteWindowAbr(createRemoteWindowAbrState(8_000_000, 35_000_000), {
      packetLossPct: 0,
      rttMs: 12,
      targetBitrateBps: 20_000_000,
      targetFps: 60,
      baseGopSec: 12,
      userLockedGop: false,
      gameMode: true,
      maxCeilingBitrateBps: 35_000_000,
      maxCeilingFps: 144,
    });
    expect(rampRes.nextFps).toBeLessThanOrEqual(144);
    for (let i = 0; i < 40; i += 1) {
      rampRes = stepRemoteWindowAbr(rampRes.state, {
        packetLossPct: 0,
        rttMs: 12,
        targetBitrateBps: 20_000_000,
        targetFps: 60,
        baseGopSec: 12,
        userLockedGop: false,
        gameMode: true,
        maxCeilingBitrateBps: 35_000_000,
        maxCeilingFps: 144,
      });
    }
    expect(rampRes.nextFps).toBe(144);
    // Congestion in gameMode steps FPS down quickly while preserving image bitrate quality
    const cong1 = stepRemoteWindowAbr(rampRes.state, {
      packetLossPct: 5.5,
      rttMs: 90,
      targetBitrateBps: 20_000_000,
      targetFps: 144,
      baseGopSec: 12,
      userLockedGop: false,
      gameMode: true,
      maxCeilingBitrateBps: 35_000_000,
      maxCeilingFps: 144,
    });
    const cong2 = stepRemoteWindowAbr(cong1.state, {
      packetLossPct: 5.5,
      rttMs: 90,
      targetBitrateBps: 20_000_000,
      targetFps: 144,
      baseGopSec: 12,
      userLockedGop: false,
      gameMode: true,
      maxCeilingBitrateBps: 35_000_000,
      maxCeilingFps: 144,
    });
    expect(cong2.action).toBe('congestion');
    expect(cong2.nextFps).toBeLessThan(120);
  });

  it('gives explicit resolution lock priority over smooth preset and restarts on shape change', () => {
    expect(
      resolveRemoteWindowStreamResolution({
        sourceSize: { width: 3840, height: 2160 },
        qualityPreset: 'smooth',
        resolutionMode: '2160p',
      }),
    ).toEqual({ width: 3840, height: 2160 });

    expect(
      resolveRemoteWindowStreamResolution({
        sourceSize: { width: 3840, height: 2160 },
        qualityPreset: 'smooth',
        resolutionMode: 'native',
      }),
    ).toEqual({ width: 1920, height: 1080 });

    expect(
      decideRemoteWindowProfileApplyAction(
        { preferredCodec: 'h264', maxCaptureWidth: 1920, maxCaptureHeight: 1080, preference: 'quality' },
        { preferredCodec: 'h264', maxCaptureWidth: 3840, maxCaptureHeight: 2160, preference: 'quality' },
      ),
    ).toBe('restart-stream');

    expect(
      decideRemoteWindowProfileApplyAction(
        { preferredCodec: 'h264', maxCaptureWidth: 3840, maxCaptureHeight: 2160, preference: 'quality' },
        { preferredCodec: 'h264', maxCaptureWidth: 3840, maxCaptureHeight: 2160, preference: 'quality' },
      ),
    ).toBe('update-quality-in-place');
  });

  it('never reports healthy when decoder is stalled or fps is 0 with inbound data', () => {
    const stalled = stepRemoteWindowAbr(createRemoteWindowAbrState(4_000_000), {
      packetLossPct: 0,
      rttMs: 25,
      targetBitrateBps: 4_000_000,
      targetFps: 30,
      baseGopSec: 12,
      userLockedGop: false,
      receivedBitrateBps: 8_500_000,
      decoderStalled: true,
      decodedFps: 0,
    });
    expect(stalled.lossAttribution).not.toBe('healthy');
    expect(stalled.state.measuredCleanBitrateBps).toBeNull();

    const zeroFps = stepRemoteWindowAbr(createRemoteWindowAbrState(4_000_000), {
      packetLossPct: 0,
      rttMs: 25,
      targetBitrateBps: 4_000_000,
      targetFps: 30,
      baseGopSec: 12,
      userLockedGop: false,
      receivedBitrateBps: 4_500_000,
      decodedFps: 0,
    });
    expect(zeroFps.lossAttribution).not.toBe('healthy');
    expect(zeroFps.state.measuredCleanBitrateBps).toBeNull();
  });

  it('smooths measuredCleanBitrateBps with zero-loss EMA and ignores lossy or transient spikes', () => {
    let state = createRemoteWindowAbrState(4_000_000);
    // First clean sample seeds the EMA.
    state = stepRemoteWindowAbr(state, {
      packetLossPct: 0,
      rttMs: 25,
      targetBitrateBps: 4_000_000,
      targetFps: 30,
      baseGopSec: 12,
      userLockedGop: false,
      receivedBitrateBps: 4_000_000,
      decodedFps: 30,
    }).state;
    expect(state.measuredCleanBitrateBps).toBe(4_000_000);

    // A single 15 Mbps burst must only move the EMA by 10% (4.0M -> 5.1M), never jumping to 15M.
    state = stepRemoteWindowAbr(state, {
      packetLossPct: 0,
      rttMs: 25,
      targetBitrateBps: 4_000_000,
      targetFps: 30,
      baseGopSec: 12,
      userLockedGop: false,
      receivedBitrateBps: 15_000_000,
      decodedFps: 30,
    }).state;
    expect(state.measuredCleanBitrateBps).toBe(5_100_000);

    // A lossy tick must not pollute the clean bandwidth estimate.
    state = stepRemoteWindowAbr(state, {
      packetLossPct: 5,
      rttMs: 25,
      targetBitrateBps: 4_000_000,
      targetFps: 30,
      baseGopSec: 12,
      userLockedGop: false,
      receivedBitrateBps: 1_000_000,
      decodedFps: 20,
    }).state;
    expect(state.measuredCleanBitrateBps).toBe(5_100_000);
  });

  it('evaluates honest client link telemetry from real downlink only (never fabricates 10Mbps)', () => {
    let tel = createClientLinkTelemetryState();
    // Waiting state before first frame.
    const waiting = evaluateClientLinkTelemetry(tel, {
      downlinkBps: 0,
      packetLossPct: 0,
      rttMs: 20,
      decodedFps: 0,
      decoderStalled: false,
    });
    expect(waiting.statusLabel).toBe('等待画面');
    expect(waiting.state.measuredCleanBitrateBps).toBeNull();
    tel = waiting.state;

    // 1.2 Mbps with 34% loss MUST report 拥塞丢包 and keep measuredCleanBitrateBps null.
    const congested = evaluateClientLinkTelemetry(tel, {
      downlinkBps: 1_200_000,
      packetLossPct: 34,
      rttMs: 90,
      decodedFps: 10,
      decoderStalled: false,
    });
    expect(congested.statusLabel).toBe('拥塞丢包');
    expect(congested.attribution).toBe('bitrate-overshoot');
    expect(congested.diagnosis).toContain('1.2Mbps');
    expect(congested.state.measuredCleanBitrateBps).toBeNull();
    tel = congested.state;

    // Stalled at 0 fps MUST report 画面停滞, never 链路健康.
    const stalled = evaluateClientLinkTelemetry(tel, {
      downlinkBps: 1_400_000,
      packetLossPct: 0,
      rttMs: 25,
      decodedFps: 0,
      decoderStalled: false,
    });
    expect(stalled.statusLabel).toBe('画面停滞');
    expect(stalled.attribution).not.toBe('healthy');
    expect(stalled.state.measuredCleanBitrateBps).toBeNull();

    // First clean live frame seeds EMA from real downlink (1.4 Mbps); spike moves only 10%.
    const clean1 = evaluateClientLinkTelemetry(stalled.state, {
      downlinkBps: 1_400_000,
      packetLossPct: 0,
      rttMs: 25,
      decodedFps: 30,
      decoderStalled: false,
    });
    expect(clean1.statusLabel).toBe('链路健康');
    expect(clean1.state.measuredCleanBitrateBps).toBe(1_400_000);

    const clean2 = evaluateClientLinkTelemetry(clean1.state, {
      downlinkBps: 10_000_000,
      packetLossPct: 0,
      rttMs: 25,
      decodedFps: 30,
      decoderStalled: false,
    });
    expect(clean2.state.measuredCleanBitrateBps).toBe(2_260_000);
  });
});
