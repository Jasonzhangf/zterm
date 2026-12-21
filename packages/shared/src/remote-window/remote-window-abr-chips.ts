import { bindTypedChips, chip, type CompositeChip } from '../fsm/chips';
import { decideRow } from '../fsm/table-engine';
import { l0TableDecide } from '../operators/l0-primitives';

// ---------------------------------------------------------------------------
// 1. Remote Window Smooth-Preference Bitrate Resolution Scale Policy
//    Chip Spec §2.1 Cold Slot = readonly AbrSmoothBitrateScaleRow[]
//    (All bitrate thresholds & scale ratios live inside Cold Table rows!)
// ---------------------------------------------------------------------------

export const SMOOTH_RESOLUTION_GRADIENT_STEPS: readonly number[] = Object.freeze([
  1.0, 0.9, 0.8, 0.7, 0.6, 0.5,
]);

export function stepDownSmoothResolutionGradient(currentScale: number): number {
  const safe = Number.isFinite(currentScale) ? currentScale : 1.0;
  for (const step of SMOOTH_RESOLUTION_GRADIENT_STEPS) {
    if (step < safe - 1e-6) {
      return step;
    }
  }
  return SMOOTH_RESOLUTION_GRADIENT_STEPS[SMOOTH_RESOLUTION_GRADIENT_STEPS.length - 1]!;
}

export interface AbrSmoothBitrateScaleRow {
  readonly isSmoothPreference: boolean;
  readonly atFinalStage: boolean | undefined;
  readonly minBitrateBps: number;
  readonly maxBitrateBpsExclusive: number | null;
  readonly scale: number;
  readonly downscaleClamp: boolean;
  readonly stepDownOneRung?: boolean;
}

// @table:decisions module=remote_window_abr_chips object=RemoteWindowAbrSmoothScalePolicy
export const ABR_SMOOTH_BITRATE_SCALE_TABLE: readonly AbrSmoothBitrateScaleRow[] =
  Object.freeze([
    {
      isSmoothPreference: false,
      atFinalStage: undefined,
      minBitrateBps: 0,
      maxBitrateBpsExclusive: null,
      scale: 1.0,
      downscaleClamp: false,
      stepDownOneRung: false,
    },
    {
      isSmoothPreference: true,
      atFinalStage: false,
      minBitrateBps: 0,
      maxBitrateBpsExclusive: null,
      scale: 1.0,
      downscaleClamp: false,
      stepDownOneRung: false,
    },
    {
      isSmoothPreference: true,
      atFinalStage: true,
      minBitrateBps: 1_500_000,
      maxBitrateBpsExclusive: null,
      scale: 1.0,
      downscaleClamp: false,
      stepDownOneRung: false,
    },
    {
      isSmoothPreference: true,
      atFinalStage: true,
      minBitrateBps: 0,
      maxBitrateBpsExclusive: 1_500_000,
      scale: 0.9,
      downscaleClamp: true,
      stepDownOneRung: true,
    },
  ]);

export interface AbrSmoothBitrateScaleHotInput {
  readonly preference: 'smooth' | 'balanced' | 'quality';
  readonly bitrateBps: number;
  readonly atFinalStage?: boolean;
  readonly currentScale?: number;
}

interface NormalizedAbrSmoothBitrateFacts {
  readonly isSmoothPreference: boolean;
  readonly atFinalStage: boolean;
  readonly safeBitrateBps: number;
  readonly safeCurrentScale: number;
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
      NormalizedAbrSmoothBitrateFacts
    >(
      'classify_abr_smooth_bitrate_facts',
      'abr_smooth_bitrate_facts',
      'classified_abr_smooth_bitrate_facts',
      'Pure',
      (table, input) => {
        if (table.length === 0) {
          throw new Error('ABR_SMOOTH_SCALE_EMPTY_COLD_TABLE');
        }
        return {
          isSmoothPreference: input.preference === 'smooth',
          atFinalStage: input.atFinalStage === true,
          safeBitrateBps: Number.isFinite(input.bitrateBps) ? Math.max(0, input.bitrateBps) : 0,
          safeCurrentScale: Number.isFinite(input.currentScale)
            ? Math.min(1.0, Math.max(0.5, input.currentScale!))
            : 1.0,
        };
      },
    ),
    chip<
      readonly AbrSmoothBitrateScaleRow[],
      NormalizedAbrSmoothBitrateFacts,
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
            && (candidate.atFinalStage === undefined || candidate.atFinalStage === facts.atFinalStage)
            && facts.safeBitrateBps >= candidate.minBitrateBps
            && (
              candidate.maxBitrateBpsExclusive === null
              || facts.safeBitrateBps < candidate.maxBitrateBpsExclusive
            ),
        );
        const scale = row.stepDownOneRung
          ? stepDownSmoothResolutionGradient(facts.safeCurrentScale)
          : row.scale;
        return {
          scale,
          downscaleClamp: row.downscaleClamp,
        };
      },
    ),
  ],
);

// ---------------------------------------------------------------------------
// 2. Remote Window Auto-Route Relay TURN Switch Recommendation Policy
//    Chip Spec §2.1 Cold Slot = AbrAutoRouteSwitchColdSlot
//    (Both decision rows AND RTT/streak/75% advantage thresholds in Cold Slot!)
// ---------------------------------------------------------------------------

export interface AbrAutoRouteSwitchRow {
  readonly eligibleForAutoSwitch: boolean;
  readonly routeDegradedAndConfirmed: boolean | undefined;
  readonly relayBeatsCurrentRttThreshold: boolean | undefined;
  readonly switchTo: 'relay-only' | null;
}

// @table:decisions module=remote_window_abr_chips object=RemoteWindowAbrAutoRouteSwitchPolicy
export const ABR_AUTO_ROUTE_SWITCH_TABLE: readonly AbrAutoRouteSwitchRow[] =
  Object.freeze([
    {
      eligibleForAutoSwitch: false,
      routeDegradedAndConfirmed: undefined,
      relayBeatsCurrentRttThreshold: undefined,
      switchTo: null,
    },
    {
      eligibleForAutoSwitch: true,
      routeDegradedAndConfirmed: false,
      relayBeatsCurrentRttThreshold: undefined,
      switchTo: null,
    },
    {
      eligibleForAutoSwitch: true,
      routeDegradedAndConfirmed: true,
      relayBeatsCurrentRttThreshold: false,
      switchTo: null,
    },
    {
      eligibleForAutoSwitch: true,
      routeDegradedAndConfirmed: true,
      relayBeatsCurrentRttThreshold: true,
      switchTo: 'relay-only',
    },
  ]);

export interface AbrAutoRouteSwitchThresholds {
  readonly fallbackObservedRttMs: number;
  readonly degradedBaselineRttMs: number;
  readonly degradedSampleRttMs: number;
  readonly minRouteDegradedStreak: number;
  readonly relayRttAdvantageFactor: number;
}

export interface AbrAutoRouteSwitchColdSlot {
  readonly table: readonly AbrAutoRouteSwitchRow[];
  readonly thresholds: AbrAutoRouteSwitchThresholds;
}

export const ABR_AUTO_ROUTE_SWITCH_THRESHOLDS: AbrAutoRouteSwitchThresholds = Object.freeze({
  fallbackObservedRttMs: 999,
  degradedBaselineRttMs: 180,
  degradedSampleRttMs: 350,
  minRouteDegradedStreak: 8,
  relayRttAdvantageFactor: 0.75,
});

export const ABR_AUTO_ROUTE_SWITCH_COLD_SLOT: AbrAutoRouteSwitchColdSlot = Object.freeze({
  table: ABR_AUTO_ROUTE_SWITCH_TABLE,
  thresholds: ABR_AUTO_ROUTE_SWITCH_THRESHOLDS,
});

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
  readonly relayBeatsCurrentRttThreshold: boolean;
  readonly currentObservedRttMs: number;
  readonly relayProbeRttMs: number | null;
}

export interface AbrAutoRouteSwitchOutput {
  readonly switchTo: 'relay-only' | null;
  readonly currentObservedRttMs: number;
  readonly relayProbeRttMs: number | null;
}

export const ABR_AUTO_ROUTE_SWITCH_CHIPS: CompositeChip<
  AbrAutoRouteSwitchColdSlot,
  AbrAutoRouteSwitchHotInput,
  AbrAutoRouteSwitchOutput
> = bindTypedChips(
  'remote_window_abr.auto_route_switch.chips',
  'abr_auto_route_facts',
  'abr_auto_route_recommendation',
  [
    chip<
      AbrAutoRouteSwitchColdSlot,
      AbrAutoRouteSwitchHotInput,
      ClassifiedAbrAutoRouteFacts
    >(
      'classify_abr_auto_route_facts',
      'abr_auto_route_facts',
      'classified_abr_auto_route_facts',
      'Pure',
      (ctx, input) => {
        const { thresholds } = ctx;
        const currentObservedRttMs =
          input.rttMs ?? input.baselineRttMs ?? thresholds.fallbackObservedRttMs;
        const degraded =
          input.lossAttribution === 'route-degraded'
          || (input.baselineRttMs !== null && input.baselineRttMs >= thresholds.degradedBaselineRttMs)
          || (input.rttMs !== null && input.rttMs >= thresholds.degradedSampleRttMs);
        return {
          eligibleForAutoSwitch:
            input.routePolicy === 'auto'
            && !input.alreadyOverridden
            && !input.isRelayPath,
          routeDegradedAndConfirmed:
            degraded && input.routeDegradedStreak >= thresholds.minRouteDegradedStreak,
          relayBeatsCurrentRttThreshold:
            input.hasHealthyRelayProbe
            && input.relayProbeRttMs !== null
            && input.relayProbeRttMs < currentObservedRttMs * thresholds.relayRttAdvantageFactor,
          currentObservedRttMs,
          relayProbeRttMs: input.relayProbeRttMs,
        };
      },
    ),
    chip<
      AbrAutoRouteSwitchColdSlot,
      ClassifiedAbrAutoRouteFacts,
      AbrAutoRouteSwitchOutput
    >(
      'decide_abr_auto_route_switch',
      'classified_abr_auto_route_facts',
      'abr_auto_route_recommendation',
      'Pure',
      (ctx, facts) => {
        const row = l0TableDecide(ctx.table, {
          eligibleForAutoSwitch: facts.eligibleForAutoSwitch,
          routeDegradedAndConfirmed: facts.routeDegradedAndConfirmed,
          relayBeatsCurrentRttThreshold: facts.relayBeatsCurrentRttThreshold,
        });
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
//    Chip Spec §2.1 Cold Slot = AbrLossAttributionColdSlot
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

export interface AbrLossAttributionThresholds {
  readonly ceilingOvershootRatio: number;
  readonly highRateBufferbloatBps: number;
  readonly routeDegradedBaselineRttMs: number;
  readonly transientStallMaxLossPct: number;
}

export interface AbrLossAttributionColdSlot {
  readonly table: readonly AbrLossAttributionRow[];
  readonly thresholds: AbrLossAttributionThresholds;
}

export const ABR_LOSS_ATTRIBUTION_THRESHOLDS: AbrLossAttributionThresholds = Object.freeze({
  ceilingOvershootRatio: 1.08,
  highRateBufferbloatBps: 2_500_000,
  routeDegradedBaselineRttMs: 180,
  transientStallMaxLossPct: 0.5,
});

export const ABR_LOSS_ATTRIBUTION_COLD_SLOT: AbrLossAttributionColdSlot = Object.freeze({
  table: ABR_LOSS_ATTRIBUTION_TABLE,
  thresholds: ABR_LOSS_ATTRIBUTION_THRESHOLDS,
});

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
  AbrLossAttributionColdSlot,
  AbrLossAttributionHotInput,
  AbrLossAttributionOutput
> = bindTypedChips(
  'remote_window_abr.loss_attribution.chips',
  'abr_loss_attribution_facts',
  'abr_loss_attribution_plan',
  [
    chip<
      AbrLossAttributionColdSlot,
      AbrLossAttributionHotInput,
      ClassifiedAbrLossAttributionFacts
    >(
      'classify_abr_loss_attribution_facts',
      'abr_loss_attribution_facts',
      'classified_abr_loss_attribution_facts',
      'Pure',
      (ctx, input) => {
        const { thresholds } = ctx;
        const overCeiling =
          input.estimatedCeilingBps !== null
          && input.currentBitrateBps > Math.round(input.estimatedCeilingBps * thresholds.ceilingOvershootRatio);
        const highRateBufferbloat =
          input.rttCongested && input.currentBitrateBps > thresholds.highRateBufferbloatBps;
        return {
          congested: input.congested,
          hasCeilingEstimate: Boolean(input.estimatedCeilingBps),
          isBitrateOvershoot: overCeiling || highRateBufferbloat,
          isRouteDegraded:
            input.rttCongested
            || (
              input.baselineRttMs !== null
              && input.baselineRttMs >= thresholds.routeDegradedBaselineRttMs
            ),
          isTransientPlaybackStall:
            input.playbackStalled
            && input.ewmaLossPct < thresholds.transientStallMaxLossPct
            && input.clampedLoss < thresholds.transientStallMaxLossPct,
        };
      },
    ),
    chip<
      AbrLossAttributionColdSlot,
      ClassifiedAbrLossAttributionFacts,
      AbrLossAttributionOutput
    >(
      'decide_abr_loss_attribution',
      'classified_abr_loss_attribution_facts',
      'abr_loss_attribution_plan',
      'Pure',
      (ctx, facts) => {
        const row = l0TableDecide(ctx.table, {
          congested: facts.congested,
          hasCeilingEstimate: facts.hasCeilingEstimate,
          isBitrateOvershoot: facts.isBitrateOvershoot,
          isRouteDegraded: facts.isRouteDegraded,
          isTransientPlaybackStall: facts.isTransientPlaybackStall,
        });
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
//    Chip Spec §2.1 Cold Slot = AbrStepPhaseActionColdSlot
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

export interface AbrStepPhaseThresholds {
  readonly severeCongestionConfirmStreak: number;
  readonly mildCongestionConfirmStreak: number;
  readonly cleanRecoveryConfirmStreak: number;
}

export interface AbrStepPhaseActionColdSlot {
  readonly table: readonly AbrStepPhaseActionRow[];
  readonly thresholds: AbrStepPhaseThresholds;
}

export const ABR_STEP_PHASE_THRESHOLDS: AbrStepPhaseThresholds = Object.freeze({
  severeCongestionConfirmStreak: 2,
  mildCongestionConfirmStreak: 4,
  cleanRecoveryConfirmStreak: 8,
});

export const ABR_STEP_PHASE_ACTION_COLD_SLOT: AbrStepPhaseActionColdSlot = Object.freeze({
  table: ABR_STEP_PHASE_ACTION_TABLE,
  thresholds: ABR_STEP_PHASE_THRESHOLDS,
});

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
  AbrStepPhaseActionColdSlot,
  AbrStepPhaseActionHotInput,
  AbrStepPhaseAction
> = bindTypedChips(
  'remote_window_abr.step_phase_action.chips',
  'abr_step_phase_facts',
  'abr_step_phase_action',
  [
    chip<
      AbrStepPhaseActionColdSlot,
      AbrStepPhaseActionHotInput,
      ClassifiedAbrStepPhaseFacts
    >(
      'classify_abr_step_phase_facts',
      'abr_step_phase_facts',
      'classified_abr_step_phase_facts',
      'Pure',
      (ctx, input) => {
        const requiredLossStreak = input.severeCongestion
          ? ctx.thresholds.severeCongestionConfirmStreak
          : ctx.thresholds.mildCongestionConfirmStreak;
        return {
          congested: input.congested,
          congestionStreakConfirmed: input.nextLossStreak >= requiredLossStreak,
          hasCongestionParameterDrop: input.hasCongestionParameterDrop,
          recoveryOrGopCandidate:
            (input.needsRecovery && input.linkStable) || input.gopChanged,
          recoveryConfirmedOrGopChanged:
            input.gopChanged
            || input.nextCleanStreak >= ctx.thresholds.cleanRecoveryConfirmStreak,
        };
      },
    ),
    chip<
      AbrStepPhaseActionColdSlot,
      ClassifiedAbrStepPhaseFacts,
      AbrStepPhaseAction
    >(
      'decide_abr_step_phase_action',
      'classified_abr_step_phase_facts',
      'abr_step_phase_action',
      'Pure',
      (ctx, facts) =>
        l0TableDecide(ctx.table, {
          congested: facts.congested,
          congestionStreakConfirmed: facts.congestionStreakConfirmed,
          hasCongestionParameterDrop: facts.hasCongestionParameterDrop,
          recoveryOrGopCandidate: facts.recoveryOrGopCandidate,
          recoveryConfirmedOrGopChanged: facts.recoveryConfirmedOrGopChanged,
        }).phaseAction,
    ),
  ],
);

// ---------------------------------------------------------------------------
// 5. Client-Initiated Video Codec Negotiation Policy
//    H.265/HEVC MUST be explicitly initiated by the client; `auto` and legacy
//    clients (e.g. HarmonyOS before LAN upgrade) always negotiate H.264.
// ---------------------------------------------------------------------------

export type ClientCodecRequestKind = 'explicit-hevc' | 'explicit-h264' | 'explicit-other' | 'auto';
export type ClientNegotiatedCodec = 'hevc' | 'h264' | 'vp9' | 'vp8' | 'av1';

export interface ClientCodecNegotiationRow {
  readonly requestKind: ClientCodecRequestKind;
  readonly runtimeSupportsHevc: boolean | undefined;
  readonly hostSupportsHevc: boolean | undefined;
  readonly preferredCodec: ClientNegotiatedCodec | 'other';
  readonly initiateHevc: boolean;
  readonly includeH264Fallback: boolean;
}

// @table:decisions module=remote_window_abr_chips object=RemoteWindowStream
export const CLIENT_CODEC_NEGOTIATION_TABLE: readonly ClientCodecNegotiationRow[] = Object.freeze([
  {
    requestKind: 'explicit-hevc',
    runtimeSupportsHevc: true,
    hostSupportsHevc: true,
    preferredCodec: 'hevc',
    initiateHevc: true,
    includeH264Fallback: true,
  },
  {
    requestKind: 'explicit-hevc',
    runtimeSupportsHevc: true,
    hostSupportsHevc: false,
    preferredCodec: 'h264',
    initiateHevc: false,
    includeH264Fallback: false,
  },
  {
    requestKind: 'explicit-hevc',
    runtimeSupportsHevc: false,
    hostSupportsHevc: undefined,
    preferredCodec: 'h264',
    initiateHevc: false,
    includeH264Fallback: false,
  },
  {
    requestKind: 'explicit-h264',
    runtimeSupportsHevc: undefined,
    hostSupportsHevc: undefined,
    preferredCodec: 'h264',
    initiateHevc: false,
    includeH264Fallback: false,
  },
  {
    requestKind: 'auto',
    runtimeSupportsHevc: undefined,
    hostSupportsHevc: undefined,
    preferredCodec: 'h264',
    initiateHevc: false,
    includeH264Fallback: false,
  },
  {
    requestKind: 'explicit-other',
    runtimeSupportsHevc: undefined,
    hostSupportsHevc: undefined,
    preferredCodec: 'other',
    initiateHevc: false,
    includeH264Fallback: true,
  },
]);

export interface ClientCodecNegotiationHotInput {
  readonly requestedPref: string | null | undefined;
  readonly runtimeSupportsHevc: boolean;
  readonly hostSupportsHevc?: boolean;
}

interface ClassifiedClientCodecRequest {
  readonly requestKind: ClientCodecRequestKind;
  readonly runtimeSupportsHevc: boolean;
  readonly hostSupportsHevc: boolean;
  readonly otherCodec: 'vp9' | 'vp8' | 'av1' | null;
}

export interface ClientCodecNegotiationOutput {
  readonly preferredCodec: ClientNegotiatedCodec;
  readonly supportedCodecs: readonly string[];
  readonly initiateHevc: boolean;
}

export const CLIENT_CODEC_NEGOTIATION_CHIPS: CompositeChip<
  readonly ClientCodecNegotiationRow[],
  ClientCodecNegotiationHotInput,
  ClientCodecNegotiationOutput
> = bindTypedChips(
  'remote_window_abr.client_codec_negotiation.chips',
  'client_codec_request',
  'client_codec_negotiation',
  [
    chip<
      readonly ClientCodecNegotiationRow[],
      ClientCodecNegotiationHotInput,
      ClassifiedClientCodecRequest
    >(
      'classify_client_codec_request',
      'client_codec_request',
      'classified_client_codec_request',
      'Pure',
      (table, input) => {
        if (table.length === 0) {
          throw new Error('CLIENT_CODEC_NEGOTIATION_EMPTY_COLD_TABLE');
        }
        const normalized = (input.requestedPref ?? 'auto').trim().toLowerCase();
        const hostSupportsHevc = input.hostSupportsHevc ?? true;
        if (normalized === 'hevc' || normalized === 'h265') {
          return {
            requestKind: 'explicit-hevc',
            runtimeSupportsHevc: Boolean(input.runtimeSupportsHevc),
            hostSupportsHevc,
            otherCodec: null,
          };
        }
        if (normalized === 'h264') {
          return {
            requestKind: 'explicit-h264',
            runtimeSupportsHevc: Boolean(input.runtimeSupportsHevc),
            hostSupportsHevc,
            otherCodec: null,
          };
        }
        if (normalized === 'vp9' || normalized === 'vp8' || normalized === 'av1') {
          return {
            requestKind: 'explicit-other',
            runtimeSupportsHevc: Boolean(input.runtimeSupportsHevc),
            hostSupportsHevc,
            otherCodec: normalized,
          };
        }
        return {
          requestKind: 'auto',
          runtimeSupportsHevc: Boolean(input.runtimeSupportsHevc),
          hostSupportsHevc,
          otherCodec: null,
        };
      },
    ),
    chip<
      readonly ClientCodecNegotiationRow[],
      ClassifiedClientCodecRequest,
      ClientCodecNegotiationOutput
    >(
      'decide_client_codec_negotiation',
      'classified_client_codec_request',
      'client_codec_negotiation',
      'Pure',
      (table, facts) => {
        const row = decideRow(table, (r) => (
          r.requestKind === facts.requestKind
          && (r.runtimeSupportsHevc === undefined || r.runtimeSupportsHevc === facts.runtimeSupportsHevc)
          && (r.hostSupportsHevc === undefined || r.hostSupportsHevc === facts.hostSupportsHevc)
        ));
        const preferredCodec: ClientNegotiatedCodec = row.preferredCodec === 'other'
          ? (facts.otherCodec ?? 'h264')
          : row.preferredCodec;
        const supportedCodecs: readonly string[] = row.includeH264Fallback && preferredCodec !== 'h264'
          ? Object.freeze([preferredCodec, 'h264'])
          : Object.freeze([preferredCodec]);
        return {
          preferredCodec,
          supportedCodecs,
          initiateHevc: row.initiateHevc,
        };
      },
    ),
  ],
);
