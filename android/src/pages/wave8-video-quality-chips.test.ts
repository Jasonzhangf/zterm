import { describe, expect, it } from 'vitest';
import {
  REMOTE_WINDOW_INITIAL_NETWORK_PROFILE_CHIPS,
  REMOTE_WINDOW_INITIAL_NETWORK_TIER_TABLE,
  REMOTE_WINDOW_VIDEO_ADAPTIVE_STEP_CHIPS,
  REMOTE_WINDOW_VIDEO_ADAPTIVE_STEP_TABLE,
  REMOTE_WINDOW_VIDEO_PRESSURE_CLASSIFY_CHIPS,
  REMOTE_WINDOW_VIDEO_PRESSURE_COLD_SLOT,
  REMOTE_WINDOW_ZOOM_CAPTURE_FACTOR_CHIPS,
  REMOTE_WINDOW_ZOOM_CAPTURE_COLD_SLOT,
} from '../lib/remote-window-video-quality-chips';

describe('Wave 8B remote-window video quality compile-time CompositeChip circuits', () => {
  it('compiles all 4 video quality CompositeChips with deterministic linear SESE topologies', () => {
    const circuits = [
      REMOTE_WINDOW_ZOOM_CAPTURE_FACTOR_CHIPS,
      REMOTE_WINDOW_VIDEO_PRESSURE_CLASSIFY_CHIPS,
      REMOTE_WINDOW_VIDEO_ADAPTIVE_STEP_CHIPS,
      REMOTE_WINDOW_INITIAL_NETWORK_PROFILE_CHIPS,
    ];

    for (const circuit of circuits) {
      const inspected = circuit.inspect();
      expect(inspected.graph.nodes.length).toBeGreaterThanOrEqual(2);
      expect(inspected.execution.length).toBe(inspected.graph.nodes.length);
      expect(inspected.execution[0]?.input).toBe(inspected.graph.entry);
      expect(inspected.execution.at(-1)?.output).toBe(inspected.graph.exit);
    }
  });

  it('evaluates zoom capture hysteresis engage, retain-sticky, and release transitions', () => {
    expect(
      REMOTE_WINDOW_ZOOM_CAPTURE_FACTOR_CHIPS.run(REMOTE_WINDOW_ZOOM_CAPTURE_COLD_SLOT, {
        previousFactor: 1,
        zoomScale: 1.8,
      }),
    ).toEqual({ mode: 'remain-unity', factor: 1 });

    expect(
      REMOTE_WINDOW_ZOOM_CAPTURE_FACTOR_CHIPS.run(REMOTE_WINDOW_ZOOM_CAPTURE_COLD_SLOT, {
        previousFactor: 1,
        zoomScale: 2.4,
      }),
    ).toEqual({ mode: 'engage-zoom-factor', factor: 2 });

    expect(
      REMOTE_WINDOW_ZOOM_CAPTURE_FACTOR_CHIPS.run(REMOTE_WINDOW_ZOOM_CAPTURE_COLD_SLOT, {
        previousFactor: 2,
        zoomScale: 1.75,
      }),
    ).toEqual({ mode: 'retain-sticky-zoom', factor: 2 });

    expect(
      REMOTE_WINDOW_ZOOM_CAPTURE_FACTOR_CHIPS.run(REMOTE_WINDOW_ZOOM_CAPTURE_COLD_SLOT, {
        previousFactor: 2,
        zoomScale: 1.4,
      }),
    ).toEqual({ mode: 'release-to-unity', factor: 1 });
  });

  it('classifies video pressure across network, render, latency, and steady states', () => {
    expect(
      REMOTE_WINDOW_VIDEO_PRESSURE_CLASSIFY_CHIPS.run(REMOTE_WINDOW_VIDEO_PRESSURE_COLD_SLOT, {
        sample: {
          sampledAtMs: 1000,
          availableIncomingBitrateBps: 500_000,
          receivedBitrateBps: 2_000_000,
          receivedPacketLossRatio: 0.14,
          framesDropped: 25,
        },
        baselineRttMs: 25,
      }),
    ).toEqual({ cause: 'network', severe: true });

    expect(
      REMOTE_WINDOW_VIDEO_PRESSURE_CLASSIFY_CHIPS.run(REMOTE_WINDOW_VIDEO_PRESSURE_COLD_SLOT, {
        sample: {
          sampledAtMs: 2000,
          framesPerSecond: 11,
          framesDropped: 24,
          freezeCount: 2,
          receivedPacketLossRatio: 0,
        },
        baselineRttMs: 20,
      }),
    ).toEqual({ cause: 'render', severe: true });

    expect(
      REMOTE_WINDOW_VIDEO_PRESSURE_CLASSIFY_CHIPS.run(REMOTE_WINDOW_VIDEO_PRESSURE_COLD_SLOT, {
        sample: {
          sampledAtMs: 3000,
          framesPerSecond: 60,
          framesDropped: 0,
          receivedPacketLossRatio: 0,
          rttMs: 260,
        },
        baselineRttMs: 30,
      }),
    ).toEqual({ cause: 'latency', severe: false });

    expect(
      REMOTE_WINDOW_VIDEO_PRESSURE_CLASSIFY_CHIPS.run(REMOTE_WINDOW_VIDEO_PRESSURE_COLD_SLOT, {
        sample: {
          sampledAtMs: 4000,
          framesPerSecond: 60,
          framesDropped: 0,
          receivedPacketLossRatio: 0,
          rttMs: 24,
        },
        baselineRttMs: 22,
      }),
    ).toEqual({ cause: 'none', severe: false });
  });

  it('evaluates adaptive bitrate step transitions and initial network tiers', () => {
    expect(
      REMOTE_WINDOW_VIDEO_ADAPTIVE_STEP_CHIPS.run(REMOTE_WINDOW_VIDEO_ADAPTIVE_STEP_TABLE, {
        hasKnownCaps: false,
        hasSample: true,
        pressureCause: 'none',
        shouldDowngrade: false,
        previousLevel: 0,
        hasEstablishedMetrics: true,
        restoreWindowElapsed: false,
      }),
    ).toBe('unknown-missing-caps');

    expect(
      REMOTE_WINDOW_VIDEO_ADAPTIVE_STEP_CHIPS.run(REMOTE_WINDOW_VIDEO_ADAPTIVE_STEP_TABLE, {
        hasKnownCaps: true,
        hasSample: true,
        pressureCause: 'network',
        shouldDowngrade: true,
        previousLevel: 1,
        hasEstablishedMetrics: true,
        restoreWindowElapsed: false,
      }),
    ).toBe('downgrade-tier');

    expect(
      REMOTE_WINDOW_VIDEO_ADAPTIVE_STEP_CHIPS.run(REMOTE_WINDOW_VIDEO_ADAPTIVE_STEP_TABLE, {
        hasKnownCaps: true,
        hasSample: true,
        pressureCause: 'none',
        shouldDowngrade: false,
        previousLevel: 2,
        hasEstablishedMetrics: true,
        restoreWindowElapsed: true,
      }),
    ).toBe('restore-tier');

    expect(
      REMOTE_WINDOW_INITIAL_NETWORK_PROFILE_CHIPS.run(REMOTE_WINDOW_INITIAL_NETWORK_TIER_TABLE, {
        saveData: true,
      }),
    ).toEqual({ cause: 'network', level: 2 });

    expect(
      REMOTE_WINDOW_INITIAL_NETWORK_PROFILE_CHIPS.run(REMOTE_WINDOW_INITIAL_NETWORK_TIER_TABLE, {
        rttMs: 520,
        downlinkMbps: 25,
      }),
    ).toEqual({ cause: 'latency', level: 1 });
  });
});
