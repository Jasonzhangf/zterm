import { describe, expect, it } from 'vitest';
import {
  ABR_AUTO_ROUTE_SWITCH_CHIPS,
  ABR_AUTO_ROUTE_SWITCH_TABLE,
  ABR_LOSS_ATTRIBUTION_CHIPS,
  ABR_LOSS_ATTRIBUTION_TABLE,
  ABR_SMOOTH_BITRATE_SCALE_CHIPS,
  ABR_SMOOTH_BITRATE_SCALE_TABLE,
  ABR_STEP_PHASE_ACTION_CHIPS,
  ABR_STEP_PHASE_ACTION_TABLE,
  type AbrAutoRouteSwitchRow,
  type AbrLossAttributionRow,
  type AbrSmoothBitrateScaleRow,
  type AbrStepPhaseActionRow,
} from './remote-window-abr-chips';
import {
  applyBitrateToResolution,
  classifyLossAttribution,
  createRemoteWindowAbrState,
  resolveAutoRouteRecommendation,
  stepRemoteWindowAbr,
} from './remote-window-abr';

describe('Wave 17A: remote-window-abr-chips Chip Spec 4-slot Cold-Table circuits', () => {
  it('freezes all 4 @table:decisions Cold Tables and exposes 2-stage Pure chip graphs', () => {
    expect(Object.isFrozen(ABR_SMOOTH_BITRATE_SCALE_TABLE)).toBe(true);
    expect(Object.isFrozen(ABR_AUTO_ROUTE_SWITCH_TABLE)).toBe(true);
    expect(Object.isFrozen(ABR_LOSS_ATTRIBUTION_TABLE)).toBe(true);
    expect(Object.isFrozen(ABR_STEP_PHASE_ACTION_TABLE)).toBe(true);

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

  it('proves Cold-Table swap control on ABR_SMOOTH_BITRATE_SCALE_CHIPS without code change', () => {
    const hotInput = {
      preference: 'balanced' as const,
      bitrateBps: 1_800_000,
    };
    expect(
      ABR_SMOOTH_BITRATE_SCALE_CHIPS.run(ABR_SMOOTH_BITRATE_SCALE_TABLE, hotInput),
    ).toEqual({
      scale: 1.0,
      downscaleClamp: false,
    });

    const customTable: readonly AbrSmoothBitrateScaleRow[] = Object.freeze(
      ABR_SMOOTH_BITRATE_SCALE_TABLE.map((row): AbrSmoothBitrateScaleRow =>
        row.isSmoothPreference === false
          ? { ...row, scale: 0.65, downscaleClamp: true }
          : row,
      ),
    );
    expect(ABR_SMOOTH_BITRATE_SCALE_CHIPS.run(customTable, hotInput)).toEqual({
      scale: 0.65,
      downscaleClamp: true,
    });

    expect(applyBitrateToResolution(1920, 1080, 1_800_000, 'smooth')).toEqual({
      width: 1280,
      height: 720,
      scale: 0.5,
    });
  });

  it('proves Cold-Table swap control on ABR_AUTO_ROUTE_SWITCH_CHIPS without code change', () => {
    const hotInput = {
      routePolicy: 'auto',
      alreadyOverridden: false,
      isRelayPath: false,
      lossAttribution: 'route-degraded' as const,
      rttMs: 280,
      baselineRttMs: 190,
      routeDegradedStreak: 9,
      hasHealthyRelayProbe: true,
      relayProbeRttMs: 95,
    };
    expect(
      ABR_AUTO_ROUTE_SWITCH_CHIPS.run(ABR_AUTO_ROUTE_SWITCH_TABLE, hotInput).switchTo,
    ).toBe('relay-only');

    const conservativeTable: readonly AbrAutoRouteSwitchRow[] = Object.freeze(
      ABR_AUTO_ROUTE_SWITCH_TABLE.map((row): AbrAutoRouteSwitchRow =>
        row.switchTo === 'relay-only' ? { ...row, switchTo: null } : row,
      ),
    );
    expect(
      ABR_AUTO_ROUTE_SWITCH_CHIPS.run(conservativeTable, hotInput).switchTo,
    ).toBeNull();

    const liveRec = resolveAutoRouteRecommendation({
      routePolicy: 'auto',
      lossAttribution: 'route-degraded',
      rttMs: 280,
      baselineRttMs: 190,
      pathLabel: 'direct-lan',
      routeDegradedStreak: 9,
      alreadyOverridden: false,
      probes: [{ id: 'webrtc-turn-relay', ok: true, rttMs: 95 }],
    });
    expect(liveRec.switchTo).toBe('relay-only');
    expect(liveRec.reason).toContain('Relay TURN');
  });

  it('proves Cold-Table swap control on ABR_LOSS_ATTRIBUTION_CHIPS without code change', () => {
    const hotInput = {
      congested: true,
      currentBitrateBps: 4_000_000,
      estimatedCeilingBps: 3_000_000,
      rttCongested: false,
      baselineRttMs: 35,
      playbackStalled: false,
      ewmaLossPct: 3.4,
      clampedLoss: 4.0,
    };
    expect(
      ABR_LOSS_ATTRIBUTION_CHIPS.run(ABR_LOSS_ATTRIBUTION_TABLE, hotInput),
    ).toEqual({
      attribution: 'bitrate-overshoot',
      diagnosisTemplate: 'overshoot-over-ceiling',
    });

    const swappedTable: readonly AbrLossAttributionRow[] = Object.freeze(
      ABR_LOSS_ATTRIBUTION_TABLE.map((row): AbrLossAttributionRow =>
        row.diagnosisTemplate === 'overshoot-over-ceiling'
          ? {
              ...row,
              attribution: 'route-degraded',
              diagnosisTemplate: 'route-jitter-congestion',
            }
          : row,
      ),
    );
    expect(ABR_LOSS_ATTRIBUTION_CHIPS.run(swappedTable, hotInput)).toEqual({
      attribution: 'route-degraded',
      diagnosisTemplate: 'route-jitter-congestion',
    });

    const live = classifyLossAttribution({
      currentBitrateBps: 4_000_000,
      estimatedCeilingBps: 3_000_000,
      ewmaLossPct: 3.4,
      clampedLoss: 4.0,
      rttMs: 42,
      baselineRttMs: 35,
      rttCongested: false,
      congested: true,
    });
    expect(live.attribution).toBe('bitrate-overshoot');
  });

  it('proves Cold-Table swap control on ABR_STEP_PHASE_ACTION_CHIPS and end-to-end stepRemoteWindowAbr', () => {
    const hotInput = {
      congested: true,
      severeCongestion: true,
      nextLossStreak: 2,
      hasCongestionParameterDrop: true,
      needsRecovery: false,
      linkStable: false,
      gopChanged: false,
      nextCleanStreak: 0,
    };
    expect(
      ABR_STEP_PHASE_ACTION_CHIPS.run(ABR_STEP_PHASE_ACTION_TABLE, hotInput),
    ).toBe('apply-congestion-drop');

    const holdOnlyTable: readonly AbrStepPhaseActionRow[] = Object.freeze(
      ABR_STEP_PHASE_ACTION_TABLE.map((row): AbrStepPhaseActionRow =>
        row.phaseAction === 'apply-congestion-drop'
          ? { ...row, phaseAction: 'hold-congestion-streak' }
          : row,
      ),
    );
    expect(ABR_STEP_PHASE_ACTION_CHIPS.run(holdOnlyTable, hotInput)).toBe(
      'hold-congestion-streak',
    );

    let state = createRemoteWindowAbrState(4_000_000, null);
    const tick1 = stepRemoteWindowAbr(state, {
      packetLossPct: 9.5,
      rttMs: 45,
      targetBitrateBps: 4_000_000,
      targetFps: 30,
      baseGopSec: 10,
      userLockedGop: false,
    });
    expect(tick1.action).toBe('none');
    expect(tick1.state.lossStreak).toBe(1);
    state = tick1.state;
    const tick2 = stepRemoteWindowAbr(state, {
      packetLossPct: 9.5,
      rttMs: 45,
      targetBitrateBps: 4_000_000,
      targetFps: 30,
      baseGopSec: 10,
      userLockedGop: false,
    });
    expect(tick2.action).toBe('congestion');
    expect(tick2.nextBitrateBps).toBeLessThan(4_000_000);
  });
});
