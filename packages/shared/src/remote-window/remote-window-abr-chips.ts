import { bindTypedChips, chip, type CompositeChip } from '../fsm/chips';
import { decideRow } from '../fsm/table-engine';

// ---------------------------------------------------------------------------
// 1. Remote Window Smooth-Preference Bitrate Resolution Scale Policy
//    Chip Spec §2.1 Cold Slot = readonly AbrSmoothBitrateScaleRow[]
// ---------------------------------------------------------------------------

export type AbrSmoothBitrateTier = 'high-4m5' | 'mid-2m2' | 'low';

export interface AbrSmoothBitrateScaleRow {
  readonly isSmoothPreference: boolean;
  readonly bitrateTier: AbrSmoothBitrateTier | undefined;
  readonly scale: number;
  readonly downscaleClamp: boolean;
}

// @table:decisions module=remote_window_abr_chips object=RemoteWindowAbrSmoothScalePolicy
export const ABR_SMOOTH_BITRATE_SCALE_TABLE: readonly AbrSmoothBitrateScaleRow[] =
  Object.freeze([
    {
      isSmoothPreference: false,
      bitrateTier: undefined,
      scale: 1.0,
      downscaleClamp: false,
    },
    {
      isSmoothPreference: true,
      bitrateTier: 'high-4m5',
      scale: 1.0,
      downscaleClamp: false,
    },
    {
      isSmoothPreference: true,
      bitrateTier: 'mid-2m2',
      scale: 0.75,
      downscaleClamp: true,
    },
    {
      isSmoothPreference: true,
      bitrateTier: 'low',
      scale: 0.5,
      downscaleClamp: true,
    },
  ]);

export interface AbrSmoothBitrateScaleHotInput {
  readonly preference: 'smooth' | 'balanced' | 'quality';
  readonly bitrateBps: number;
}

interface ClassifiedAbrSmoothBitrateFacts {
  readonly isSmoothPreference: boolean;
  readonly bitrateTier: AbrSmoothBitrateTier;
}

export interface AbrSmoothBitrateScaleOutput {
  readonly scale: number;
  readonly downscaleClamp: boolean;
}

export const ABR_SMOOTH_BITRATE_SCALE_CHIPS: CompositeChip<
  readonly AbrSmoothBitrateScaleRow[],
  AbrSmoothBitrateScaleHotInput,
  AbrSmoothBitrateScaleOutput
> = bindTypedChips(
  'remote_window_abr.smooth_scale.chips',
  'abr_smooth_bitrate_facts',
  'abr_smooth_bitrate_scale',
  [
    chip<
      readonly AbrSmoothBitrateScaleRow[],
      AbrSmoothBitrateScaleHotInput,
      ClassifiedAbrSmoothBitrateFacts
    >(
      'classify_abr_smooth_bitrate_facts',
      'abr_smooth_bitrate_facts',
      'classified_abr_smooth_bitrate_facts',
      'Pure',
      (_table, input) => ({
        isSmoothPreference: input.preference === 'smooth',
        bitrateTier:
          input.bitrateBps >= 4_500_000
            ? 'high-4m5'
            : input.bitrateBps >= 2_200_000
              ? 'mid-2m2'
              : 'low',
      }),
    ),
    chip<
      readonly AbrSmoothBitrateScaleRow[],
      ClassifiedAbrSmoothBitrateFacts,
      AbrSmoothBitrateScaleOutput
    >(
      'decide_abr_smooth_bitrate_scale',
      'classified_abr_smooth_bitrate_facts',
      'abr_smooth_bitrate_scale',
      'Pure',
      (table, facts) => {
        const row = decideRow(
          table,
          (candidate) =>
            candidate.isSmoothPreference === facts.isSmoothPreference
            && (
              candidate.bitrateTier === undefined
              || candidate.bitrateTier === facts.bitrateTier
            ),
        );
        return {
          scale: row.scale,
          downscaleClamp: row.downscaleClamp,
        };
      },
    ),
  ],
);

// ---------------------------------------------------------------------------
// 2. Remote Window Auto-Route Relay TURN Switch Recommendation Policy
//    Chip Spec §2.1 Cold Slot = readonly AbrAutoRouteSwitchRow[]
// ---------------------------------------------------------------------------

export interface AbrAutoRouteSwitchRow {
  readonly eligibleForAutoSwitch: boolean;
  readonly routeDegradedAndConfirmed: boolean | undefined;
  readonly relayBeatsCurrentRtt75Pct: boolean | undefined;
  readonly switchTo: 'relay-only' | null;
}

// @table:decisions module=remote_window_abr_chips object=RemoteWindowAbrAutoRouteSwitchPolicy
export const ABR_AUTO_ROUTE_SWITCH_TABLE: readonly AbrAutoRouteSwitchRow[] =
  Object.freeze([
    {
      eligibleForAutoSwitch: false,
      routeDegradedAndConfirmed: undefined,
      relayBeatsCurrentRtt75Pct: undefined,
      switchTo: null,
    },
    {
      eligibleForAutoSwitch: true,
      routeDegradedAndConfirmed: false,
      relayBeatsCurrentRtt75Pct: undefined,
      switchTo: null,
    },
    {
      eligibleForAutoSwitch: true,
      routeDegradedAndConfirmed: true,
      relayBeatsCurrentRtt75Pct: false,
      switchTo: null,
    },
    {
      eligibleForAutoSwitch: true,
      routeDegradedAndConfirmed: true,
      relayBeatsCurrentRtt75Pct: true,
      switchTo: 'relay-only',
    },
  ]);

export interface AbrAutoRouteSwitchHotInput {
  readonly routePolicy: string;
  readonly alreadyOverridden: boolean;
  readonly isRelayPath: boolean;
  readonly lossAttribution: 'healthy' | 'bitrate-overshoot' | 'route-degraded' | 'network-loss';
  readonly rttMs: number | null;
  readonly baselineRttMs: number | null;
  readonly routeDegradedStreak: number;
  readonly hasHealthyRelayProbe: boolean;
  readonly relayProbeRttMs: number | null;
}

interface ClassifiedAbrAutoRouteFacts {
  readonly eligibleForAutoSwitch: boolean;
  readonly routeDegradedAndConfirmed: boolean;
  readonly relayBeatsCurrentRtt75Pct: boolean;
  readonly currentObservedRttMs: number;
  readonly relayProbeRttMs: number | null;
}

export interface AbrAutoRouteSwitchOutput {
  readonly switchTo: 'relay-only' | null;
  readonly currentObservedRttMs: number;
  readonly relayProbeRttMs: number | null;
}

export const ABR_AUTO_ROUTE_SWITCH_CHIPS: CompositeChip<
  readonly AbrAutoRouteSwitchRow[],
  AbrAutoRouteSwitchHotInput,
  AbrAutoRouteSwitchOutput
> = bindTypedChips(
  'remote_window_abr.auto_route_switch.chips',
  'abr_auto_route_facts',
  'abr_auto_route_recommendation',
  [
    chip<
      readonly AbrAutoRouteSwitchRow[],
      AbrAutoRouteSwitchHotInput,
      ClassifiedAbrAutoRouteFacts
    >(
      'classify_abr_auto_route_facts',
      'abr_auto_route_facts',
      'classified_abr_auto_route_facts',
      'Pure',
      (_table, input) => {
        const currentObservedRttMs = input.rttMs ?? input.baselineRttMs ?? 999;
        const degraded =
          input.lossAttribution === 'route-degraded'
          || (input.baselineRttMs !== null && input.baselineRttMs >= 180)
          || (input.rttMs !== null && input.rttMs >= 350);
        return {
          eligibleForAutoSwitch:
            input.routePolicy === 'auto'
            && !input.alreadyOverridden
            && !input.isRelayPath,
          routeDegradedAndConfirmed: degraded && input.routeDegradedStreak >= 8,
          relayBeatsCurrentRtt75Pct:
            input.hasHealthyRelayProbe
            && input.relayProbeRttMs !== null
            && input.relayProbeRttMs < currentObservedRttMs * 0.75,
          currentObservedRttMs,
          relayProbeRttMs: input.relayProbeRttMs,
        };
      },
    ),
    chip<
      readonly AbrAutoRouteSwitchRow[],
      ClassifiedAbrAutoRouteFacts,
      AbrAutoRouteSwitchOutput
    >(
      'decide_abr_auto_route_switch',
      'classified_abr_auto_route_facts',
      'abr_auto_route_recommendation',
      'Pure',
      (table, facts) => {
        const row = decideRow(
          table,
          (candidate) =>
            candidate.eligibleForAutoSwitch === facts.eligibleForAutoSwitch
            && (
              candidate.routeDegradedAndConfirmed === undefined
              || candidate.routeDegradedAndConfirmed
                === facts.routeDegradedAndConfirmed
            )
            && (
              candidate.relayBeatsCurrentRtt75Pct === undefined
              || candidate.relayBeatsCurrentRtt75Pct
                === facts.relayBeatsCurrentRtt75Pct
            ),
        );
        return {
          switchTo: row.switchTo,
          currentObservedRttMs: facts.currentObservedRttMs,
          relayProbeRttMs: facts.relayProbeRttMs,
        };
      },
    ),
  ],
);

// ---------------------------------------------------------------------------
// 3. Remote Window ABR Congestion & Loss Attribution Policy
//    Chip Spec §2.1 Cold Slot = readonly AbrLossAttributionRow[]
// ---------------------------------------------------------------------------

export type AbrLossDiagnosisTemplate =
  | 'healthy-with-ceiling'
  | 'healthy-no-ceiling'
  | 'overshoot-over-ceiling'
  | 'overshoot-bufferbloat'
  | 'route-jitter-congestion'
  | 'transient-stall-keyframe'
  | 'random-network-loss';

export interface AbrLossAttributionRow {
  readonly congested: boolean;
  readonly hasCeilingEstimate: boolean | undefined;
  readonly isBitrateOvershoot: boolean | undefined;
  readonly isRouteDegraded: boolean | undefined;
  readonly isTransientPlaybackStall: boolean | undefined;
  readonly attribution: 'healthy' | 'bitrate-overshoot' | 'route-degraded' | 'network-loss';
  readonly diagnosisTemplate: AbrLossDiagnosisTemplate;
}

// @table:decisions module=remote_window_abr_chips object=RemoteWindowAbrLossAttributionPolicy
export const ABR_LOSS_ATTRIBUTION_TABLE: readonly AbrLossAttributionRow[] =
  Object.freeze([
    {
      congested: false,
      hasCeilingEstimate: true,
      isBitrateOvershoot: undefined,
      isRouteDegraded: undefined,
      isTransientPlaybackStall: undefined,
      attribution: 'healthy',
      diagnosisTemplate: 'healthy-with-ceiling',
    },
    {
      congested: false,
      hasCeilingEstimate: false,
      isBitrateOvershoot: undefined,
      isRouteDegraded: undefined,
      isTransientPlaybackStall: undefined,
      attribution: 'healthy',
      diagnosisTemplate: 'healthy-no-ceiling',
    },
    {
      congested: true,
      hasCeilingEstimate: true,
      isBitrateOvershoot: true,
      isRouteDegraded: undefined,
      isTransientPlaybackStall: undefined,
      attribution: 'bitrate-overshoot',
      diagnosisTemplate: 'overshoot-over-ceiling',
    },
    {
      congested: true,
      hasCeilingEstimate: false,
      isBitrateOvershoot: true,
      isRouteDegraded: undefined,
      isTransientPlaybackStall: undefined,
      attribution: 'bitrate-overshoot',
      diagnosisTemplate: 'overshoot-bufferbloat',
    },
    {
      congested: true,
      hasCeilingEstimate: undefined,
      isBitrateOvershoot: false,
      isRouteDegraded: true,
      isTransientPlaybackStall: undefined,
      attribution: 'route-degraded',
      diagnosisTemplate: 'route-jitter-congestion',
    },
    {
      congested: true,
      hasCeilingEstimate: undefined,
      isBitrateOvershoot: false,
      isRouteDegraded: false,
      isTransientPlaybackStall: true,
      attribution: 'network-loss',
      diagnosisTemplate: 'transient-stall-keyframe',
    },
    {
      congested: true,
      hasCeilingEstimate: undefined,
      isBitrateOvershoot: false,
      isRouteDegraded: false,
      isTransientPlaybackStall: false,
      attribution: 'network-loss',
      diagnosisTemplate: 'random-network-loss',
    },
  ]);

export interface AbrLossAttributionHotInput {
  readonly congested: boolean;
  readonly currentBitrateBps: number;
  readonly estimatedCeilingBps: number | null;
  readonly rttCongested: boolean;
  readonly baselineRttMs: number | null;
  readonly playbackStalled: boolean;
  readonly ewmaLossPct: number;
  readonly clampedLoss: number;
}

interface ClassifiedAbrLossAttributionFacts {
  readonly congested: boolean;
  readonly hasCeilingEstimate: boolean;
  readonly isBitrateOvershoot: boolean;
  readonly isRouteDegraded: boolean;
  readonly isTransientPlaybackStall: boolean;
}

export interface AbrLossAttributionOutput {
  readonly attribution: 'healthy' | 'bitrate-overshoot' | 'route-degraded' | 'network-loss';
  readonly diagnosisTemplate: AbrLossDiagnosisTemplate;
}

export const ABR_LOSS_ATTRIBUTION_CHIPS: CompositeChip<
  readonly AbrLossAttributionRow[],
  AbrLossAttributionHotInput,
  AbrLossAttributionOutput
> = bindTypedChips(
  'remote_window_abr.loss_attribution.chips',
  'abr_loss_attribution_facts',
  'abr_loss_attribution_plan',
  [
    chip<
      readonly AbrLossAttributionRow[],
      AbrLossAttributionHotInput,
      ClassifiedAbrLossAttributionFacts
    >(
      'classify_abr_loss_attribution_facts',
      'abr_loss_attribution_facts',
      'classified_abr_loss_attribution_facts',
      'Pure',
      (_table, input) => {
        const overCeiling =
          input.estimatedCeilingBps !== null
          && input.currentBitrateBps > Math.round(input.estimatedCeilingBps * 1.08);
        const highRateBufferbloat =
          input.rttCongested && input.currentBitrateBps > 2_500_000;
        return {
          congested: input.congested,
          hasCeilingEstimate: Boolean(input.estimatedCeilingBps),
          isBitrateOvershoot: overCeiling || highRateBufferbloat,
          isRouteDegraded:
            input.rttCongested
            || (input.baselineRttMs !== null && input.baselineRttMs >= 180),
          isTransientPlaybackStall:
            input.playbackStalled
            && input.ewmaLossPct < 0.5
            && input.clampedLoss < 0.5,
        };
      },
    ),
    chip<
      readonly AbrLossAttributionRow[],
      ClassifiedAbrLossAttributionFacts,
      AbrLossAttributionOutput
    >(
      'decide_abr_loss_attribution',
      'classified_abr_loss_attribution_facts',
      'abr_loss_attribution_plan',
      'Pure',
      (table, facts) => {
        const row = decideRow(
          table,
          (candidate) =>
            candidate.congested === facts.congested
            && (
              candidate.hasCeilingEstimate === undefined
              || candidate.hasCeilingEstimate === facts.hasCeilingEstimate
            )
            && (
              candidate.isBitrateOvershoot === undefined
              || candidate.isBitrateOvershoot === facts.isBitrateOvershoot
            )
            && (
              candidate.isRouteDegraded === undefined
              || candidate.isRouteDegraded === facts.isRouteDegraded
            )
            && (
              candidate.isTransientPlaybackStall === undefined
              || candidate.isTransientPlaybackStall
                === facts.isTransientPlaybackStall
            ),
        );
        return {
          attribution: row.attribution,
          diagnosisTemplate: row.diagnosisTemplate,
        };
      },
    ),
  ],
);

// ---------------------------------------------------------------------------
// 4. Remote Window ABR Step Phase & Streak Confirmation Gate
//    Chip Spec §2.1 Cold Slot = readonly AbrStepPhaseActionRow[]
// ---------------------------------------------------------------------------

export type AbrStepPhaseAction =
  | 'hold-congestion-streak'
  | 'apply-congestion-drop'
  | 'reset-streaks-noop'
  | 'apply-recover-or-gop'
  | 'accumulate-clean-streak'
  | 'steady-noop';

export interface AbrStepPhaseActionRow {
  readonly congested: boolean;
  readonly congestionStreakConfirmed: boolean | undefined;
  readonly hasCongestionParameterDrop: boolean | undefined;
  readonly recoveryOrGopCandidate: boolean | undefined;
  readonly recoveryConfirmedOrGopChanged: boolean | undefined;
  readonly phaseAction: AbrStepPhaseAction;
}

// @table:decisions module=remote_window_abr_chips object=RemoteWindowAbrStepPhasePolicy
export const ABR_STEP_PHASE_ACTION_TABLE: readonly AbrStepPhaseActionRow[] =
  Object.freeze([
    {
      congested: true,
      congestionStreakConfirmed: false,
      hasCongestionParameterDrop: undefined,
      recoveryOrGopCandidate: undefined,
      recoveryConfirmedOrGopChanged: undefined,
      phaseAction: 'hold-congestion-streak',
    },
    {
      congested: true,
      congestionStreakConfirmed: true,
      hasCongestionParameterDrop: true,
      recoveryOrGopCandidate: undefined,
      recoveryConfirmedOrGopChanged: undefined,
      phaseAction: 'apply-congestion-drop',
    },
    {
      congested: true,
      congestionStreakConfirmed: true,
      hasCongestionParameterDrop: false,
      recoveryOrGopCandidate: undefined,
      recoveryConfirmedOrGopChanged: undefined,
      phaseAction: 'reset-streaks-noop',
    },
    {
      congested: false,
      congestionStreakConfirmed: undefined,
      hasCongestionParameterDrop: undefined,
      recoveryOrGopCandidate: true,
      recoveryConfirmedOrGopChanged: true,
      phaseAction: 'apply-recover-or-gop',
    },
    {
      congested: false,
      congestionStreakConfirmed: undefined,
      hasCongestionParameterDrop: undefined,
      recoveryOrGopCandidate: true,
      recoveryConfirmedOrGopChanged: false,
      phaseAction: 'accumulate-clean-streak',
    },
    {
      congested: false,
      congestionStreakConfirmed: undefined,
      hasCongestionParameterDrop: undefined,
      recoveryOrGopCandidate: false,
      recoveryConfirmedOrGopChanged: undefined,
      phaseAction: 'steady-noop',
    },
  ]);

export interface AbrStepPhaseActionHotInput {
  readonly congested: boolean;
  readonly severeCongestion: boolean;
  readonly nextLossStreak: number;
  readonly hasCongestionParameterDrop: boolean;
  readonly needsRecovery: boolean;
  readonly linkStable: boolean;
  readonly gopChanged: boolean;
  readonly nextCleanStreak: number;
}

interface ClassifiedAbrStepPhaseFacts {
  readonly congested: boolean;
  readonly congestionStreakConfirmed: boolean;
  readonly hasCongestionParameterDrop: boolean;
  readonly recoveryOrGopCandidate: boolean;
  readonly recoveryConfirmedOrGopChanged: boolean;
}

export const ABR_STEP_PHASE_ACTION_CHIPS: CompositeChip<
  readonly AbrStepPhaseActionRow[],
  AbrStepPhaseActionHotInput,
  AbrStepPhaseAction
> = bindTypedChips(
  'remote_window_abr.step_phase_action.chips',
  'abr_step_phase_facts',
  'abr_step_phase_action',
  [
    chip<
      readonly AbrStepPhaseActionRow[],
      AbrStepPhaseActionHotInput,
      ClassifiedAbrStepPhaseFacts
    >(
      'classify_abr_step_phase_facts',
      'abr_step_phase_facts',
      'classified_abr_step_phase_facts',
      'Pure',
      (_table, input) => ({
        congested: input.congested,
        congestionStreakConfirmed:
          input.nextLossStreak >= (input.severeCongestion ? 2 : 4),
        hasCongestionParameterDrop: input.hasCongestionParameterDrop,
        recoveryOrGopCandidate:
          (input.needsRecovery && input.linkStable) || input.gopChanged,
        recoveryConfirmedOrGopChanged:
          input.gopChanged || input.nextCleanStreak >= 8,
      }),
    ),
    chip<
      readonly AbrStepPhaseActionRow[],
      ClassifiedAbrStepPhaseFacts,
      AbrStepPhaseAction
    >(
      'decide_abr_step_phase_action',
      'classified_abr_step_phase_facts',
      'abr_step_phase_action',
      'Pure',
      (table, facts) =>
        decideRow(
          table,
          (candidate) =>
            candidate.congested === facts.congested
            && (
              candidate.congestionStreakConfirmed === undefined
              || candidate.congestionStreakConfirmed
                === facts.congestionStreakConfirmed
            )
            && (
              candidate.hasCongestionParameterDrop === undefined
              || candidate.hasCongestionParameterDrop
                === facts.hasCongestionParameterDrop
            )
            && (
              candidate.recoveryOrGopCandidate === undefined
              || candidate.recoveryOrGopCandidate
                === facts.recoveryOrGopCandidate
            )
            && (
              candidate.recoveryConfirmedOrGopChanged === undefined
              || candidate.recoveryConfirmedOrGopChanged
                === facts.recoveryConfirmedOrGopChanged
            ),
        ).phaseAction,
    ),
  ],
);
