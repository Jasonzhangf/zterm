import { describe, expect, it } from 'vitest';
import {
  createClientLinkTelemetryState,
  decideRemoteWindowProfileApplyAction,
  evaluateClientLinkTelemetry,
  resolveAdaptiveAbrCeilingPolicy,
  resolveClientCodecNegotiation,
  resolvePreferredVideoCodecOrder,
  resolveRemoteWindowResolutionDimensions,
  resolveRemoteWindowStreamResolution,
  updateBaselineRttMs,
} from './remote-window-abr';

describe('remote-window-abr shared operators', () => {
  it('resolves adaptive ABR ceiling policy for LAN, P2P, unknown, and Relay paths', () => {
    expect(resolveAdaptiveAbrCeilingPolicy('lan', false, true)).toEqual({ maxCeilingBitrateBps: 80_000_000, maxCeilingFps: 144 });
    expect(resolveAdaptiveAbrCeilingPolicy('p2p', false, true)).toEqual({ maxCeilingBitrateBps: 35_000_000, maxCeilingFps: 90 });
    expect(resolveAdaptiveAbrCeilingPolicy('unknown', false, false)).toEqual({ maxCeilingBitrateBps: 35_000_000, maxCeilingFps: 90 });
    expect(resolveAdaptiveAbrCeilingPolicy('relay', false, true)).toEqual({ maxCeilingBitrateBps: 12_000_000, maxCeilingFps: 60 });
  });

  it('tracks baseline RTT and avoids false congestion on steady cross-ocean links', () => {
    let baseline = updateBaselineRttMs(null, 290);
    expect(baseline).toBe(290);
    baseline = updateBaselineRttMs(baseline, 320);
    expect(baseline).toBe(290);
  });

  it('resolves preferred codec ordering and codec negotiation consistently', () => {
    expect(resolvePreferredVideoCodecOrder('h264')[0]).toBe('H264');
    expect(resolvePreferredVideoCodecOrder('hevc')[0]).toBe('H265');
    expect(resolvePreferredVideoCodecOrder('auto')).toEqual(['H264', 'H265', 'HEVC', 'VP9', 'AV1', 'VP8']);
    expect(resolveClientCodecNegotiation('hevc', [{ mimeType: 'video/H264' }, { mimeType: 'video/H265' }])).toEqual({
      preferredCodec: 'hevc',
      supportedCodecs: ['hevc', 'h264'],
      initiateHevc: true,
    });
    expect(resolveClientCodecNegotiation('hevc', [{ mimeType: 'video/H265' }], ['codec:h264'])).toEqual({
      preferredCodec: 'h264',
      supportedCodecs: ['h264'],
      initiateHevc: false,
    });
  });

  it('resolves explicit manual resolution modes and stream profiles', () => {
    expect(resolveRemoteWindowResolutionDimensions({ width: 3840, height: 2160 }, 'native')).toEqual({ width: 3840, height: 2160 });
    expect(resolveRemoteWindowResolutionDimensions({ width: 3840, height: 2160 }, '1080p')).toEqual({ width: 1920, height: 1080 });
    expect(resolveRemoteWindowResolutionDimensions({ width: 3840, height: 2160 }, '720p')).toEqual({ width: 1280, height: 720 });
    expect(resolveRemoteWindowResolutionDimensions({ width: 3840, height: 2160 }, 'half')).toEqual({ width: 1920, height: 1080 });
    expect(resolveRemoteWindowStreamResolution({
      sourceSize: { width: 3840, height: 2160 },
      qualityPreset: 'smooth',
      resolutionMode: '2160p',
    })).toEqual({ width: 3840, height: 2160 });
    expect(resolveRemoteWindowStreamResolution({
      sourceSize: { width: 3840, height: 2160 },
      qualityPreset: 'smooth',
      resolutionMode: 'native',
    })).toEqual({ width: 1920, height: 1080 });
    expect(decideRemoteWindowProfileApplyAction(
      { preferredCodec: 'h264', maxCaptureWidth: 1920, maxCaptureHeight: 1080, preference: 'quality' },
      { preferredCodec: 'h264', maxCaptureWidth: 3840, maxCaptureHeight: 2160, preference: 'quality' },
    )).toBe('restart-stream');
    expect(decideRemoteWindowProfileApplyAction(
      { preferredCodec: 'h264', maxCaptureWidth: 3840, maxCaptureHeight: 2160, preference: 'quality' },
      { preferredCodec: 'h264', maxCaptureWidth: 3840, maxCaptureHeight: 2160, preference: 'quality' },
    )).toBe('update-quality-in-place');
  });

  it('evaluates honest client link telemetry from real downlink only', () => {
    let tel = createClientLinkTelemetryState();
    const waiting = evaluateClientLinkTelemetry(tel, { downlinkBps: 0, packetLossPct: 0, rttMs: 20, decodedFps: 0, decoderStalled: false });
    expect(waiting.statusLabel).toBe('等待画面');
    expect(waiting.state.measuredCleanBitrateBps).toBeNull();
    tel = waiting.state;
    const congested = evaluateClientLinkTelemetry(tel, { downlinkBps: 1_200_000, packetLossPct: 34, rttMs: 90, decodedFps: 10, decoderStalled: false });
    expect(congested.statusLabel).toBe('拥塞丢包');
    expect(congested.attribution).toBe('bitrate-overshoot');
    expect(congested.state.measuredCleanBitrateBps).toBeNull();
    tel = congested.state;
    const stalled = evaluateClientLinkTelemetry(tel, { downlinkBps: 1_400_000, packetLossPct: 0, rttMs: 25, decodedFps: 0, decoderStalled: false });
    expect(stalled.statusLabel).toBe('画面停滞');
    expect(stalled.state.measuredCleanBitrateBps).toBeNull();
    const clean1 = evaluateClientLinkTelemetry(stalled.state, { downlinkBps: 1_400_000, packetLossPct: 0, rttMs: 25, decodedFps: 30, decoderStalled: false });
    expect(clean1.statusLabel).toBe('链路健康');
    expect(clean1.state.measuredCleanBitrateBps).toBe(1_400_000);
    const clean2 = evaluateClientLinkTelemetry(clean1.state, { downlinkBps: 10_000_000, packetLossPct: 0, rttMs: 25, decodedFps: 30, decoderStalled: false });
    expect(clean2.state.measuredCleanBitrateBps).toBe(2_260_000);
  });
});
