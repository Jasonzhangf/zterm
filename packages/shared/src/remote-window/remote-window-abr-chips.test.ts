import { describe, expect, it } from 'vitest';
import {
  ABR_AUTO_ROUTE_SWITCH_CHIPS,
  ABR_AUTO_ROUTE_SWITCH_COLD_SLOT,
  ABR_AUTO_ROUTE_SWITCH_TABLE,
  ABR_LOSS_ATTRIBUTION_CHIPS,
  ABR_LOSS_ATTRIBUTION_COLD_SLOT,
  ABR_LOSS_ATTRIBUTION_TABLE,
  ABR_SMOOTH_BITRATE_SCALE_CHIPS,
  ABR_SMOOTH_BITRATE_SCALE_TABLE,
  ABR_STEP_PHASE_ACTION_CHIPS,
  ABR_STEP_PHASE_ACTION_COLD_SLOT,
  ABR_STEP_PHASE_ACTION_TABLE,
  type AbrSmoothBitrateScaleRow,
} from './remote-window-abr-chips';
import {
  applyBitrateToResolution,
  classifyLossAttribution,
  createRemoteWindowAbrState,
  resolveAutoRouteRecommendation,
  stepRemoteWindowAbr,
} from './remote-window-abr';

describe('remote-window-abr-chips Chip Spec 4-slot Cold-Slot & threshold circuits', () => {
  it('freezes all 4 Cold Tables & threshold slots and exposes 2-stage Pure chip graphs', () => {
    expect(Object.isFrozen(ABR_SMOOTH_BITRATE_SCALE_TABLE)).toBe(true);
    expect(Object.isFrozen(ABR_AUTO_ROUTE_SWITCH_TABLE)).toBe(true);
    expect(Object.isFrozen(ABR_AUTO_ROUTE_SWITCH_COLD_SLOT)).toBe(true);
    expect(Object.isFrozen(ABR_AUTO_ROUTE_SWITCH_COLD_SLOT.thresholds)).toBe(true);
    expect(Object.isFrozen(ABR_LOSS_ATTRIBUTION_TABLE)).toBe(true);
    expect(Object.isFrozen(ABR_LOSS_ATTRIBUTION_COLD_SLOT.thresholds)).toBe(true);
    expect(Object.isFrozen(ABR_STEP_PHASE_ACTION_TABLE)).toBe(true);
    expect(Object.isFrozen(ABR_STEP_PHASE_ACTION_COLD_SLOT.thresholds)).toBe(true);

    for (const circuit of [
      ABR_SMOOTH_BITRATE_SCALE_CHIPS,
      ABR_AUTO_ROUTE_SWITCH_CHIPS,
      ABR_LOSS_ATTRIBUTION_CHIPS,
      ABR_STEP_PHASE_ACTION_CHIPS,
    ]) {
      const inspected = circuit.inspect();
      expect(inspected.execution).toHaveLength(2);
      expect(inspected.execution.every((stage) => stage.effect === 'Pure')).toBe(true);
    }
  });

  it('proves swapping bitrate thresholds in ABR_SMOOTH_BITRATE_SCALE_TABLE flips resolution scale without modifying Chip code', () => {
    const hot = { preference: 'smooth' as const, bitrateBps: 1_200_000, atFinalStage: true, currentScale: 1.0 };
    expect(ABR_SMOOTH_BITRATE_SCALE_CHIPS.run(ABR_SMOOTH_BITRATE_SCALE_TABLE, hot)).toEqual({
      scale: 0.9,
      downscaleClamp: true,
    });
    expect(ABR_SMOOTH_BITRATE_SCALE_CHIPS.run(ABR_SMOOTH_BITRATE_SCALE_TABLE, { ...hot, atFinalStage: false })).toEqual({
      scale: 1.0,
      downscaleClamp: false,
    });

    const swapped: readonly AbrSmoothBitrateScaleRow[] = Object.freeze([
      { isSmoothPreference: false, atFinalStage: undefined, minBitrateBps: 0, maxBitrateBpsExclusive: null, scale: 1.0, downscaleClamp: false, stepDownOneRung: false },
      { isSmoothPreference: true, atFinalStage: false, minBitrateBps: 0, maxBitrateBpsExclusive: null, scale: 1.0, downscaleClamp: false, stepDownOneRung: false },
      { isSmoothPreference: true, atFinalStage: true, minBitrateBps: 1_000_000, maxBitrateBpsExclusive: null, scale: 1.0, downscaleClamp: false, stepDownOneRung: false },
      { isSmoothPreference: true, atFinalStage: true, minBitrateBps: 0, maxBitrateBpsExclusive: 1_000_000, scale: 0.9, downscaleClamp: true, stepDownOneRung: true },
    ]);
    expect(ABR_SMOOTH_BITRATE_SCALE_CHIPS.run(swapped, hot)).toEqual({
      scale: 1.0,
      downscaleClamp: false,
    });
  });

  it('proves swapping relayRttAdvantageFactor & streak thresholds in Cold Slot flips auto-route TURN recommendation', () => {
    const hot = {
      routePolicy: 'auto',
      alreadyOverridden: false,
      isRelayPath: false,
      lossAttribution: 'route-degraded' as const,
      rttMs: 200,
      baselineRttMs: 190,
      routeDegradedStreak: 8,
      hasHealthyRelayProbe: true,
      relayProbeRttMs: 165, // 165 >= 200 * 0.75 (150) -> null under default 75% threshold
    };
    expect(ABR_AUTO_ROUTE_SWITCH_CHIPS.run(ABR_AUTO_ROUTE_SWITCH_COLD_SLOT, hot).switchTo).toBeNull();

    const relaxedColdSlot = Object.freeze({
      ...ABR_AUTO_ROUTE_SWITCH_COLD_SLOT,
      thresholds: Object.freeze({
        ...ABR_AUTO_ROUTE_SWITCH_COLD_SLOT.thresholds,
        relayRttAdvantageFactor: 0.9,
      }),
    });
    expect(ABR_AUTO_ROUTE_SWITCH_CHIPS.run(relaxedColdSlot, hot).switchTo).toBe('relay-only');
  });

  it('proves swapping loss attribution & step phase thresholds in Cold Slot flips verdicts', () => {
    const lossHot = {
      congested: true,
      currentBitrateBps: 2_000_000,
      estimatedCeilingBps: null,
      rttCongested: true,
      baselineRttMs: 120,
      playbackStalled: false,
      ewmaLossPct: 2.0,
      clampedLoss: 0.02,
    };
    expect(ABR_LOSS_ATTRIBUTION_CHIPS.run(ABR_LOSS_ATTRIBUTION_COLD_SLOT, lossHot).attribution).toBe('route-degraded');
    expect(
      ABR_LOSS_ATTRIBUTION_CHIPS.run(
        Object.freeze({
          ...ABR_LOSS_ATTRIBUTION_COLD_SLOT,
          thresholds: Object.freeze({
            ...ABR_LOSS_ATTRIBUTION_COLD_SLOT.thresholds,
            highRateBufferbloatBps: 1_500_000,
          }),
        }),
        lossHot,
      ).attribution,
    ).toBe('bitrate-overshoot');

    const stepHot = {
      congested: true,
      severeCongestion: false,
      nextLossStreak: 3,
      hasCongestionParameterDrop: true,
      needsRecovery: false,
      linkStable: true,
      gopChanged: false,
      nextCleanStreak: 0,
    };
    expect(ABR_STEP_PHASE_ACTION_CHIPS.run(ABR_STEP_PHASE_ACTION_COLD_SLOT, stepHot)).toBe('hold-congestion-streak');
    expect(
      ABR_STEP_PHASE_ACTION_CHIPS.run(
        Object.freeze({
          ...ABR_STEP_PHASE_ACTION_COLD_SLOT,
          thresholds: Object.freeze({
            ...ABR_STEP_PHASE_ACTION_COLD_SLOT.thresholds,
            mildCongestionConfirmStreak: 2,
          }),
        }),
        stepHot,
      ),
    ).toBe('apply-congestion-drop');
  });

  it('integrates cleanly with host ABR functions', () => {
    expect(applyBitrateToResolution(1920, 1080, 1_200_000, 'smooth')).toEqual({
      width: 1920,
      height: 1080,
      scale: 1.0,
    });
    expect(applyBitrateToResolution(1920, 1080, 1_200_000, 'smooth', { atFinalStage: true, currentScale: 1.0 })).toEqual({
      width: 1728,
      height: 972,
      scale: 0.9,
    });
    const state = createRemoteWindowAbrState({ preference: 'balanced', maxBitrateBps: 6_000_000 });
    expect(
      resolveAutoRouteRecommendation({
        routePolicy: 'auto',
        lossAttribution: 'healthy',
        rttMs: 25,
        baselineRttMs: 20,
        pathLabel: 'p2p',
        routeDegradedStreak: 0,
        alreadyOverridden: false,
        probes: [],
      }),
    ).toEqual({ switchTo: null, reason: null });
    const stepped = stepRemoteWindowAbr(state, {
      preference: 'balanced',
      targetBitrateBps: 6_000_000,
      targetFps: 30,
      targetKeyframeIntervalSec: 12,
      rttMs: 25,
      receivedPacketLossRatio: 0,
      availableOutgoingBitrateBps: 10_000_000,
    });
    expect(stepped.lossAttribution).toBe('healthy');
  });
});
