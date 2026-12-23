/**
 * Cold-Slot projection handles delegating synchronously to the single
 * authoritative Rust `zterm-network::client_abr` WASM circuits.
 *
 * Authoritative `@table:decisions` definitions live in
 * `rust/crates/zterm-network/src/client_abr.rs`.
 */

import { createWasmCompositeChip, type CompositeChip } from '../fsm/chips';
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

export const ABR_SMOOTH_BITRATE_SCALE_TABLE: readonly AbrSmoothBitrateScaleRow[] = Object.freeze([] as readonly AbrSmoothBitrateScaleRow[]);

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
> = createWasmCompositeChip(
  'abr_smooth_scale',
  (table, input): AbrSmoothBitrateScaleOutput => {
    return evalNetworkWasm<
      AbrSmoothBitrateScaleHotInput & { rules?: readonly AbrSmoothBitrateScaleRow[] },
      AbrSmoothBitrateScaleOutput
    >('abr_smooth_scale', {
      preference: input.preference,
      bitrateBps: Number.isFinite(input.bitrateBps) ? input.bitrateBps : 0,
      atFinalStage: input.atFinalStage,
      currentScale: input.currentScale,
      rules: table.length > 0 ? table : undefined,
    });
  },
);

// ---------------------------------------------------------------------------
// 2. Remote Window Auto-Route Relay TURN Switch Recommendation Policy
// ---------------------------------------------------------------------------
// ---------------------------------------------------------------------------
// 2. Remote Window Auto-Route Relay TURN Switch Recommendation Policy
// ---------------------------------------------------------------------------

export interface AbrAutoRouteSwitchRow {
  readonly eligibleForAutoSwitch: boolean;
  readonly routeDegradedAndConfirmed: boolean | undefined;
  readonly relayBeatsCurrentRttThreshold: boolean | undefined;
  readonly switchTo: 'relay-only' | null;
}

export const ABR_AUTO_ROUTE_SWITCH_TABLE: readonly AbrAutoRouteSwitchRow[] = Object.freeze([] as readonly AbrAutoRouteSwitchRow[]);

export interface AbrAutoRouteSwitchThresholds {
  readonly fallbackObservedRttMs: number;
  readonly degradedBaselineRttMs: number;
  readonly degradedSampleRttMs: number;
  readonly minRouteDegradedStreak: number;
  readonly relayRttAdvantageFactor: number;
}

export interface AbrAutoRouteSwitchColdSlot {
  readonly table?: readonly AbrAutoRouteSwitchRow[];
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
> = createWasmCompositeChip(
  'abr_auto_route_switch',
  (ctx, input): AbrAutoRouteSwitchOutput => {
    return evalNetworkWasm<
      AbrAutoRouteSwitchHotInput & {
        table?: readonly AbrAutoRouteSwitchRow[];
        thresholds: AbrAutoRouteSwitchThresholds;
      },
      AbrAutoRouteSwitchOutput
    >('abr_auto_route_switch', {
      ...input,
      table: ctx.table && ctx.table.length > 0 ? ctx.table : undefined,
      thresholds: ctx.thresholds,
    });
  },
);

// ---------------------------------------------------------------------------
// 3. Remote Window ABR Congestion & Loss Attribution Policy
// ---------------------------------------------------------------------------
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
  | 'suspected-rate-or-burst-overshoot'
  | 'random-network-loss';

export interface AbrLossAttributionRow {
  readonly congested: boolean;
  readonly hasCeilingEstimate: boolean | undefined;
  readonly isBitrateOvershoot: boolean | undefined;
  readonly isRouteDegraded: boolean | undefined;
  readonly isTransientPlaybackStall: boolean | undefined;
  readonly isAboveFloorRate: boolean | undefined;
  readonly attribution: 'healthy' | 'bitrate-overshoot' | 'route-degraded' | 'network-loss';
  readonly diagnosisTemplate: AbrLossDiagnosisTemplate;
}

export const ABR_LOSS_ATTRIBUTION_TABLE: readonly AbrLossAttributionRow[] = Object.freeze([] as readonly AbrLossAttributionRow[]);

export interface AbrLossAttributionThresholds {
  readonly ceilingOvershootRatio: number;
  readonly highRateBufferbloatBps: number;
  readonly routeDegradedBaselineRttMs: number;
  readonly transientStallMaxLossPct: number;
  readonly floorRateBps: number;
}

export interface AbrLossAttributionColdSlot {
  readonly table?: readonly AbrLossAttributionRow[];
  readonly thresholds: AbrLossAttributionThresholds;
}

export const ABR_LOSS_ATTRIBUTION_THRESHOLDS: AbrLossAttributionThresholds = Object.freeze({
  ceilingOvershootRatio: 1.08,
  highRateBufferbloatBps: 2_500_000,
  routeDegradedBaselineRttMs: 180,
  transientStallMaxLossPct: 0.5,
  floorRateBps: 1_000_000,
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
> = createWasmCompositeChip(
  'abr_loss_attribution',
  (ctx, input): AbrLossAttributionOutput => {
    return evalNetworkWasm<
      AbrLossAttributionHotInput & {
        table?: readonly AbrLossAttributionRow[];
        thresholds: AbrLossAttributionThresholds;
      },
      AbrLossAttributionOutput
    >('abr_loss_attribution', {
      ...input,
      table: ctx.table && ctx.table.length > 0 ? ctx.table : undefined,
      thresholds: ctx.thresholds,
    });
  },
);

// ---------------------------------------------------------------------------
// 4. Remote Window ABR Step Phase & Streak Confirmation Gate
// ---------------------------------------------------------------------------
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

export const ABR_STEP_PHASE_ACTION_TABLE: readonly AbrStepPhaseActionRow[] = Object.freeze([] as readonly AbrStepPhaseActionRow[]);

export interface AbrStepPhaseThresholds {
  readonly severeCongestionConfirmStreak: number;
  readonly mildCongestionConfirmStreak: number;
  readonly cleanRecoveryConfirmStreak: number;
}

export interface AbrStepPhaseActionColdSlot {
  readonly table?: readonly AbrStepPhaseActionRow[];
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
> = createWasmCompositeChip(
  'abr_step_phase_action',
  (ctx, input): AbrStepPhaseAction => {
    return evalNetworkWasm<
      AbrStepPhaseActionHotInput & {
        table?: readonly AbrStepPhaseActionRow[];
        thresholds: AbrStepPhaseThresholds;
      },
      AbrStepPhaseAction
    >('abr_step_phase_action', {
      ...input,
      table: ctx.table && ctx.table.length > 0 ? ctx.table : undefined,
      thresholds: ctx.thresholds,
    });
  },
);

// ---------------------------------------------------------------------------
// 5. Client-Initiated Video Codec Negotiation Policy
// ---------------------------------------------------------------------------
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

export const CLIENT_CODEC_NEGOTIATION_TABLE: readonly ClientCodecNegotiationRow[] = Object.freeze([] as readonly ClientCodecNegotiationRow[]);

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
> = createWasmCompositeChip(
  'abr_codec_negotiation',
  (table, input): ClientCodecNegotiationOutput => {
    return evalNetworkWasm<
      {
        requestedPref: string | null;
        runtimeSupportsHevc: boolean;
        hostSupportsHevc?: boolean;
        rules?: readonly ClientCodecNegotiationRow[];
      },
      ClientCodecNegotiationOutput
    >('abr_codec_negotiation', {
      requestedPref: input.requestedPref ?? null,
      runtimeSupportsHevc: Boolean(input.runtimeSupportsHevc),
      hostSupportsHevc: input.hostSupportsHevc,
      rules: table.length > 0 ? table : undefined,
    });
  },
);
