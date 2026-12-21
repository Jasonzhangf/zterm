/**
 * Cold-Slot projection handles delegating synchronously to the single
 * authoritative Rust `zterm-network::client_abr` WASM circuits.
 *
 * Authoritative `@table:decisions` definitions live in
 * `rust/crates/zterm-network/src/client_abr.rs`.
 */

import { bindTypedChips, chip, type CompositeChip } from '../fsm/chips';
import { evalNetworkWasm } from './zterm-network-wasm';

// ---------------------------------------------------------------------------
// 1. Remote Window Smooth-Preference Bitrate Resolution Scale Policy
// ---------------------------------------------------------------------------

export const SMOOTH_RESOLUTION_GRADIENT_STEPS: readonly number[] = Object.freeze([
  1.0, 0.9, 0.8, 0.7, 0.6, 0.5,
]);

export function stepDownSmoothResolutionGradient(currentScale: number): number {
  return evalNetworkWasm<{ currentScale: number }, number>('abr_step_down_smooth_scale', {
    currentScale: Number.isFinite(currentScale) ? currentScale : 1.0,
  });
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

export const ABR_SMOOTH_BITRATE_SCALE_TABLE: readonly AbrSmoothBitrateScaleRow[] = Object.freeze([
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
    chip<readonly AbrSmoothBitrateScaleRow[], AbrSmoothBitrateScaleHotInput, AbrSmoothBitrateScaleHotInput>(
      'classify_abr_smooth_bitrate_facts',
      'abr_smooth_bitrate_facts',
      'classified_abr_smooth_bitrate_facts',
      'Pure',
      (_table, input) => input,
    ),
    chip<readonly AbrSmoothBitrateScaleRow[], AbrSmoothBitrateScaleHotInput, AbrSmoothBitrateScaleOutput>(
      'decide_abr_smooth_bitrate_scale',
      'classified_abr_smooth_bitrate_facts',
      'abr_smooth_bitrate_scale',
      'Pure',
      (table, input) =>
        evalNetworkWasm<
          AbrSmoothBitrateScaleHotInput & { rules: readonly AbrSmoothBitrateScaleRow[] },
          AbrSmoothBitrateScaleOutput
        >('abr_smooth_scale', {
          preference: input.preference,
          bitrateBps: Number.isFinite(input.bitrateBps) ? input.bitrateBps : 0,
          atFinalStage: input.atFinalStage,
          currentScale: input.currentScale,
          rules: table,
        }),
    ),
  ],
);

// ---------------------------------------------------------------------------
// 2. Remote Window Auto-Route Relay TURN Switch Recommendation Policy
// ---------------------------------------------------------------------------

export interface AbrAutoRouteSwitchRow {
  readonly eligibleForAutoSwitch: boolean;
  readonly routeDegradedAndConfirmed: boolean | undefined;
  readonly relayBeatsCurrentRttThreshold: boolean | undefined;
  readonly switchTo: 'relay-only' | null;
}

export const ABR_AUTO_ROUTE_SWITCH_TABLE: readonly AbrAutoRouteSwitchRow[] = Object.freeze([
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
    chip<AbrAutoRouteSwitchColdSlot, AbrAutoRouteSwitchHotInput, AbrAutoRouteSwitchHotInput>(
      'classify_abr_auto_route_facts',
      'abr_auto_route_facts',
      'classified_abr_auto_route_facts',
      'Pure',
      (_ctx, input) => input,
    ),
    chip<AbrAutoRouteSwitchColdSlot, AbrAutoRouteSwitchHotInput, AbrAutoRouteSwitchOutput>(
      'decide_abr_auto_route_switch',
      'classified_abr_auto_route_facts',
      'abr_auto_route_recommendation',
      'Pure',
      (ctx, input) =>
        evalNetworkWasm<
          AbrAutoRouteSwitchHotInput & {
            table: readonly AbrAutoRouteSwitchRow[];
            thresholds: AbrAutoRouteSwitchThresholds;
          },
          AbrAutoRouteSwitchOutput
        >('abr_auto_route_switch', {
          ...input,
          table: ctx.table,
          thresholds: ctx.thresholds,
        }),
    ),
  ],
);

// ---------------------------------------------------------------------------
// 3. Remote Window ABR Congestion & Loss Attribution Policy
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

export const ABR_LOSS_ATTRIBUTION_TABLE: readonly AbrLossAttributionRow[] = Object.freeze([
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
    chip<AbrLossAttributionColdSlot, AbrLossAttributionHotInput, AbrLossAttributionHotInput>(
      'classify_abr_loss_attribution_facts',
      'abr_loss_attribution_facts',
      'classified_abr_loss_attribution_facts',
      'Pure',
      (_ctx, input) => input,
    ),
    chip<AbrLossAttributionColdSlot, AbrLossAttributionHotInput, AbrLossAttributionOutput>(
      'decide_abr_loss_attribution',
      'classified_abr_loss_attribution_facts',
      'abr_loss_attribution_plan',
      'Pure',
      (ctx, input) =>
        evalNetworkWasm<
          AbrLossAttributionHotInput & {
            table: readonly AbrLossAttributionRow[];
            thresholds: AbrLossAttributionThresholds;
          },
          AbrLossAttributionOutput
        >('abr_loss_attribution', {
          ...input,
          table: ctx.table,
          thresholds: ctx.thresholds,
        }),
    ),
  ],
);

// ---------------------------------------------------------------------------
// 4. Remote Window ABR Step Phase & Streak Confirmation Gate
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

export const ABR_STEP_PHASE_ACTION_TABLE: readonly AbrStepPhaseActionRow[] = Object.freeze([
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

export const ABR_STEP_PHASE_ACTION_CHIPS: CompositeChip<
  AbrStepPhaseActionColdSlot,
  AbrStepPhaseActionHotInput,
  AbrStepPhaseAction
> = bindTypedChips(
  'remote_window_abr.step_phase_action.chips',
  'abr_step_phase_facts',
  'abr_step_phase_action',
  [
    chip<AbrStepPhaseActionColdSlot, AbrStepPhaseActionHotInput, AbrStepPhaseActionHotInput>(
      'classify_abr_step_phase_facts',
      'abr_step_phase_facts',
      'classified_abr_step_phase_facts',
      'Pure',
      (_ctx, input) => input,
    ),
    chip<AbrStepPhaseActionColdSlot, AbrStepPhaseActionHotInput, AbrStepPhaseAction>(
      'decide_abr_step_phase_action',
      'classified_abr_step_phase_facts',
      'abr_step_phase_action',
      'Pure',
      (ctx, input) =>
        evalNetworkWasm<
          AbrStepPhaseActionHotInput & {
            table: readonly AbrStepPhaseActionRow[];
            thresholds: AbrStepPhaseThresholds;
          },
          AbrStepPhaseAction
        >('abr_step_phase_action', {
          ...input,
          table: ctx.table,
          thresholds: ctx.thresholds,
        }),
    ),
  ],
);

// ---------------------------------------------------------------------------
// 5. Client-Initiated Video Codec Negotiation Policy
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
    chip<readonly ClientCodecNegotiationRow[], ClientCodecNegotiationHotInput, ClientCodecNegotiationHotInput>(
      'classify_client_codec_request',
      'client_codec_request',
      'classified_client_codec_request',
      'Pure',
      (_table, input) => input,
    ),
    chip<readonly ClientCodecNegotiationRow[], ClientCodecNegotiationHotInput, ClientCodecNegotiationOutput>(
      'decide_client_codec_negotiation',
      'classified_client_codec_request',
      'client_codec_negotiation',
      'Pure',
      (table, input) =>
        evalNetworkWasm<
          {
            requestedPref: string | null;
            runtimeSupportsHevc: boolean;
            hostSupportsHevc?: boolean;
            rules: readonly ClientCodecNegotiationRow[];
          },
          ClientCodecNegotiationOutput
        >('abr_codec_negotiation', {
          requestedPref: input.requestedPref ?? null,
          runtimeSupportsHevc: Boolean(input.runtimeSupportsHevc),
          hostSupportsHevc: input.hostSupportsHevc,
          rules: table,
        }),
    ),
  ],
);
