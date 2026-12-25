// @policy-table
import {
  evalNetworkWasm,
} from '@zterm/shared';
import type {
  RemoteWindowStreamTargetManifest,
  RemoteWindowVideoPreference,
  RemoteWindowVideoProfile,
} from './types';

export const REMOTE_WINDOW_VIDEO_PREFERENCE_STORAGE_KEY = 'zterm:remote-window-video-preference-v2';
export const REMOTE_WINDOW_VIDEO_PREFERENCE_GLOBAL_STORAGE_KEY =
  'zterm:remote-window-video-preference-global-v2';
export const REMOTE_WINDOW_VIDEO_BITRATE_STORAGE_KEY = 'zterm:remote-window-video-bitrate';
export const REMOTE_WINDOW_VIDEO_BITRATE_GLOBAL_STORAGE_KEY =
  'zterm:remote-window-video-bitrate-global';
export const REMOTE_WINDOW_VIDEO_CAP_STORAGE_KEY = 'zterm:remote-window-video-quality-caps-v1';
export const REMOTE_WINDOW_QUALITY_BITRATE_MULTIPLIER_STORAGE_KEY =
  'zterm:remote-window:quality-bitrate-multiplier-v1';
export const REMOTE_WINDOW_QUALITY_MAX_FRAME_RATE_STORAGE_KEY =
  'zterm:remote-window:quality-max-frame-rate-v1';

export type RemoteWindowVideoQualityTier = 'smooth-720' | 'quality-1080' | 'ultra-2160';
export const REMOTE_WINDOW_VIDEO_QUALITY_TIERS = Object.freeze({
  'smooth-720': { shortEdge: 720, baseBitrateBps: 1_500_000 },
  'quality-1080': { shortEdge: 1080, baseBitrateBps: 2_000_000 },
  'ultra-2160': { shortEdge: 2160, baseBitrateBps: 8_000_000 },
} as const);
export const REMOTE_WINDOW_VIDEO_BUDGET_MULTIPLIERS = [1, 2, 4] as const;
export type RemoteWindowVideoBudgetMultiplier =
  (typeof REMOTE_WINDOW_VIDEO_BUDGET_MULTIPLIERS)[number];
export const REMOTE_WINDOW_QUALITY_FRAME_RATE_OPTIONS = [15, 30, 60, 90, 120, 144] as const;
export type RemoteWindowQualityMaxFrameRate =
  (typeof REMOTE_WINDOW_QUALITY_FRAME_RATE_OPTIONS)[number];
export const REMOTE_WINDOW_VIDEO_CAP_MIN_MBPS = 0.5;
export const REMOTE_WINDOW_VIDEO_CAP_MAX_MBPS = 45;

export const REMOTE_WINDOW_ZOOM_CAPTURE_ENGAGE_SCALE = 2;
export const REMOTE_WINDOW_ZOOM_CAPTURE_RELEASE_SCALE = 1.6;
export const REMOTE_WINDOW_ZOOM_CAPTURE_MAX_FACTOR = 3;

export const REMOTE_WINDOW_VIDEO_BITRATE_BOUNDS: Readonly<
  Record<
    RemoteWindowVideoPreference,
    {
      minBps: number;
      maxBps: number;
    }
  >
> = Object.freeze({
  smooth: Object.freeze({ minBps: 750_000, maxBps: 4_000_000 }),
  quality: Object.freeze({ minBps: 3_000_000, maxBps: 10_000_000 }),
});

export interface RemoteWindowNetworkQualityInput {
  effectiveType?: string | null;
  downlinkMbps?: number | null;
  rttMs?: number | null;
  saveData?: boolean | null;
}

export interface RemoteWindowVideoStatsSample {
  sampledAtMs: number;
  lane?: 'focus' | 'overview' | null;
  mediaEpoch?: number | null;
  trackId?: string | null;
  ssrc?: number | null;
  mid?: string | null;
  transportId?: string | null;
  selectedCandidatePairId?: string | null;
  receivedBitrateBps?: number | null;
  rttMs?: number | null;
  availableIncomingBitrateBps?: number | null;
  availableOutgoingBitrateBps?: number | null;
  framesPerSecond?: number | null;
  framesDropped?: number | null;
  freezeCount?: number | null;
  jitterBufferDelayMs?: number | null;
  receivedPacketLossRatio?: number | null;
  icePathKind?: 'lan' | 'tailscale' | 'p2p' | 'relay' | 'unknown' | null;
  localCandidateType?: string | null;
  remoteCandidateType?: string | null;
  localCandidateIp?: string | null;
  remoteCandidateIp?: string | null;
  peerConnectionState?: string | null;
  iceConnectionState?: string | null;
}

export type RemoteWindowVideoPressureCause =
  | 'none'
  | 'network'
  | 'host'
  | 'render'
  | 'latency';

export interface VideoPreferenceBaseSpec {
  readonly defaultTier: RemoteWindowVideoQualityTier;
  readonly defaultMultiplier: RemoteWindowVideoBudgetMultiplier;
  readonly fallbackCaptureDim: number;
  readonly activeFrameAgeMs: number;
  readonly idleFrameAgeMs: number;
  readonly activeOverviewBps: number;
  readonly idleOverviewBps: number;
  readonly useMaxBoundsOnInteraction: boolean;
}

export const VIDEO_PREFERENCE_BASE_TABLE: Readonly<
  Record<RemoteWindowVideoPreference, VideoPreferenceBaseSpec>
> = {
  smooth: {
    defaultTier: 'smooth-720',
    defaultMultiplier: 2,
    fallbackCaptureDim: 720,
    activeFrameAgeMs: 80,
    idleFrameAgeMs: 100,
    activeOverviewBps: 150_000,
    idleOverviewBps: 250_000,
    useMaxBoundsOnInteraction: false,
  },
  quality: {
    defaultTier: 'quality-1080',
    defaultMultiplier: 4,
    fallbackCaptureDim: 1920,
    activeFrameAgeMs: 120,
    idleFrameAgeMs: 150,
    activeOverviewBps: 150_000,
    idleOverviewBps: 300_000,
    useMaxBoundsOnInteraction: true,
  },
};

export type RemoteWindowVideoDegradationLevel = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8;

export interface VideoDegradationRow {
  readonly level: RemoteWindowVideoDegradationLevel;
  readonly latencyOnly?: boolean;
  readonly preference?: RemoteWindowVideoPreference;
  readonly resolveBitrateBps: (
    baseBps: number,
    cause: RemoteWindowVideoPressureCause,
    pref: RemoteWindowVideoPreference,
  ) => number;
  readonly fps: number;
  readonly workspaceNetworkFps?: number;
  readonly resolutionScale: 1 | 0.9 | 0.8 | 0.7 | 0.6 | 0.5;
  readonly resolveFrameAgeMs: (
    cause: RemoteWindowVideoPressureCause,
    pref: RemoteWindowVideoPreference,
  ) => number;
  readonly overviewCapBps: number;
  readonly clampOverviewToBase?: boolean;
  readonly overviewFps: number;
}

// @table:decisions id=remote_window_video_quality_chips.video_pressure_degradation_table module=remote_window_video_quality_chips object=RemoteWindowVideoAdaptiveStepPolicy
// Fixed staged degradation:
// - Levels 1..3 lower FPS (30 -> 15 -> 10) and bitrate while ALWAYS keeping 100% resolution.
// - Only Smooth mode may step down resolution in the final stage (Levels 4..8), strictly by 10% gradient (0.9 -> 0.8 -> 0.7 -> 0.6 -> 0.5).
// - Quality/Balanced NEVER downscale resolution at any level.
export const VIDEO_PRESSURE_DEGRADATION_TABLE: readonly VideoDegradationRow[] = Object.freeze([
  // Latency-only rows
  { level: 8, latencyOnly: true, preference: 'smooth', resolveBitrateBps: () => 600_000, fps: 10, workspaceNetworkFps: 10, resolutionScale: 0.5, resolveFrameAgeMs: () => 250, overviewCapBps: 80_000, clampOverviewToBase: true, overviewFps: 1 },
  { level: 7, latencyOnly: true, preference: 'smooth', resolveBitrateBps: () => 600_000, fps: 10, workspaceNetworkFps: 10, resolutionScale: 0.6, resolveFrameAgeMs: () => 250, overviewCapBps: 80_000, clampOverviewToBase: true, overviewFps: 1 },
  { level: 6, latencyOnly: true, preference: 'smooth', resolveBitrateBps: () => 600_000, fps: 10, workspaceNetworkFps: 10, resolutionScale: 0.7, resolveFrameAgeMs: () => 250, overviewCapBps: 80_000, clampOverviewToBase: true, overviewFps: 1 },
  { level: 5, latencyOnly: true, preference: 'smooth', resolveBitrateBps: () => 600_000, fps: 10, workspaceNetworkFps: 10, resolutionScale: 0.8, resolveFrameAgeMs: () => 250, overviewCapBps: 80_000, clampOverviewToBase: true, overviewFps: 1 },
  { level: 4, latencyOnly: true, preference: 'smooth', resolveBitrateBps: () => 600_000, fps: 10, workspaceNetworkFps: 10, resolutionScale: 0.9, resolveFrameAgeMs: () => 250, overviewCapBps: 80_000, clampOverviewToBase: true, overviewFps: 1 },
  { level: 4, latencyOnly: true, preference: 'quality', resolveBitrateBps: () => 600_000, fps: 10, workspaceNetworkFps: 10, resolutionScale: 1, resolveFrameAgeMs: () => 250, overviewCapBps: 80_000, clampOverviewToBase: true, overviewFps: 1 },
  { level: 3, latencyOnly: true, preference: 'smooth', resolveBitrateBps: () => 600_000, fps: 10, workspaceNetworkFps: 10, resolutionScale: 1, resolveFrameAgeMs: () => 200, overviewCapBps: 100_000, clampOverviewToBase: true, overviewFps: 1 },
  { level: 3, latencyOnly: true, preference: 'quality', resolveBitrateBps: () => 1_500_000, fps: 10, workspaceNetworkFps: 10, resolutionScale: 1, resolveFrameAgeMs: () => 200, overviewCapBps: 100_000, clampOverviewToBase: true, overviewFps: 1 },
  { level: 2, latencyOnly: true, resolveBitrateBps: (_b, _c, p) => (p === 'smooth' ? 1_500_000 : 4_000_000), fps: 15, workspaceNetworkFps: 15, resolutionScale: 1, resolveFrameAgeMs: (_c, p) => (p === 'smooth' ? 120 : 160), overviewCapBps: 120_000, clampOverviewToBase: true, overviewFps: 1 },
  { level: 1, latencyOnly: true, resolveBitrateBps: (b) => b, fps: 30, workspaceNetworkFps: 30, resolutionScale: 1, resolveFrameAgeMs: (_c, p) => (p === 'smooth' ? 90 : 140), overviewCapBps: 150_000, clampOverviewToBase: true, overviewFps: 1 },
  // Network/general pressure rows
  { level: 8, preference: 'smooth', resolveBitrateBps: () => 600_000, fps: 10, workspaceNetworkFps: 10, resolutionScale: 0.5, resolveFrameAgeMs: () => 250, overviewCapBps: 80_000, overviewFps: 1 },
  { level: 7, preference: 'smooth', resolveBitrateBps: () => 600_000, fps: 10, workspaceNetworkFps: 10, resolutionScale: 0.6, resolveFrameAgeMs: () => 250, overviewCapBps: 80_000, overviewFps: 1 },
  { level: 6, preference: 'smooth', resolveBitrateBps: () => 600_000, fps: 10, workspaceNetworkFps: 10, resolutionScale: 0.7, resolveFrameAgeMs: () => 250, overviewCapBps: 80_000, overviewFps: 1 },
  { level: 5, preference: 'smooth', resolveBitrateBps: () => 600_000, fps: 10, workspaceNetworkFps: 10, resolutionScale: 0.8, resolveFrameAgeMs: () => 250, overviewCapBps: 80_000, overviewFps: 1 },
  { level: 4, preference: 'smooth', resolveBitrateBps: () => 600_000, fps: 10, workspaceNetworkFps: 10, resolutionScale: 0.9, resolveFrameAgeMs: () => 250, overviewCapBps: 80_000, overviewFps: 1 },
  { level: 4, preference: 'quality', resolveBitrateBps: () => 600_000, fps: 10, workspaceNetworkFps: 10, resolutionScale: 1, resolveFrameAgeMs: () => 250, overviewCapBps: 80_000, overviewFps: 1 },
  { level: 3, preference: 'smooth', resolveBitrateBps: () => 600_000, fps: 10, workspaceNetworkFps: 10, resolutionScale: 1, resolveFrameAgeMs: () => 200, overviewCapBps: 100_000, overviewFps: 1 },
  { level: 3, preference: 'quality', resolveBitrateBps: () => 2_200_000, fps: 10, workspaceNetworkFps: 10, resolutionScale: 1, resolveFrameAgeMs: () => 200, overviewCapBps: 100_000, overviewFps: 1 },
  { level: 2, preference: 'smooth', resolveBitrateBps: () => 1_500_000, fps: 15, workspaceNetworkFps: 15, resolutionScale: 1, resolveFrameAgeMs: () => 160, overviewCapBps: 120_000, overviewFps: 1 },
  { level: 1, preference: 'smooth', resolveBitrateBps: () => 2_500_000, fps: 30, workspaceNetworkFps: 30, resolutionScale: 1, resolveFrameAgeMs: (c) => (c === 'network' ? 100 : 90), overviewCapBps: 150_000, overviewFps: 1 },
  { level: 2, preference: 'quality', resolveBitrateBps: (_b, c) => (c === 'network' ? 4_000_000 : 5_000_000), fps: 15, workspaceNetworkFps: 15, resolutionScale: 1, resolveFrameAgeMs: () => 160, overviewCapBps: 150_000, overviewFps: 1 },
  { level: 1, preference: 'quality', resolveBitrateBps: (_b, c) => (c === 'network' ? 6_000_000 : 7_000_000), fps: 30, workspaceNetworkFps: 30, resolutionScale: 1, resolveFrameAgeMs: () => 140, overviewCapBps: 200_000, overviewFps: 2 },
]);

export function finiteNumber(value: number | null | undefined): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

export function finitePositiveNumber(value: number | null | undefined): number | null {
  const parsed = finiteNumber(value);
  return parsed !== null && parsed > 0 ? parsed : null;
}

export function applyRemoteWindowVideoTotalCap(
  profile: RemoteWindowVideoProfile,
  capBps: number,
): RemoteWindowVideoProfile {
  const cap = Math.max(0, Math.floor(capBps));
  const total = Math.max(0, Math.min(profile.maxBitrateBps, cap));
  const overviewMaxBitrateBps = Math.max(0, Math.min(profile.overviewMaxBitrateBps, total));
  return {
    ...profile,
    maxBitrateBps: total,
    overviewMaxBitrateBps,
  };
}

// ---------------------------------------------------------------------------
// 1. Zoom Capture Hysteresis Factor (@table:decisions + CompositeChip)
// ---------------------------------------------------------------------------

export type ZoomCaptureHysteresisMode =
  | 'engage-zoom-factor'
  | 'release-to-unity'
  | 'retain-sticky-zoom'
  | 'remain-unity';

export type ZoomCaptureHysteresisRow = {
  readonly crossesEngageThreshold: boolean;
  readonly belowReleaseThreshold: boolean | undefined;
  readonly hasStickyPrevious: boolean | undefined;
  readonly mode: ZoomCaptureHysteresisMode;
};

// @table:decisions module=remote_window_video_quality_chips object=RemoteWindowZoomCapturePolicy
export const REMOTE_WINDOW_ZOOM_CAPTURE_TABLE: readonly ZoomCaptureHysteresisRow[] = Object.freeze([
  {
    crossesEngageThreshold: true,
    belowReleaseThreshold: undefined,
    hasStickyPrevious: undefined,
    mode: 'engage-zoom-factor',
  },
  {
    crossesEngageThreshold: false,
    belowReleaseThreshold: true,
    hasStickyPrevious: undefined,
    mode: 'release-to-unity',
  },
  {
    crossesEngageThreshold: false,
    belowReleaseThreshold: false,
    hasStickyPrevious: true,
    mode: 'retain-sticky-zoom',
  },
  {
    crossesEngageThreshold: false,
    belowReleaseThreshold: false,
    hasStickyPrevious: false,
    mode: 'remain-unity',
  },]);

export interface ZoomCaptureFactorChipInput {
  readonly previousFactor: number;
  readonly zoomScale: number;
}

export interface ZoomCaptureFactorChipOutput {
  readonly mode: ZoomCaptureHysteresisMode;
  readonly factor: number;
}

export const REMOTE_WINDOW_ZOOM_CAPTURE_COLD_SLOT = Object.freeze({
  table: REMOTE_WINDOW_ZOOM_CAPTURE_TABLE,
  engageScale: REMOTE_WINDOW_ZOOM_CAPTURE_ENGAGE_SCALE,
  releaseScale: REMOTE_WINDOW_ZOOM_CAPTURE_RELEASE_SCALE,
  maxFactor: REMOTE_WINDOW_ZOOM_CAPTURE_MAX_FACTOR,
  minStickyFactor: 2,
});

export const REMOTE_WINDOW_ZOOM_CAPTURE_FACTOR_CHIPS: WasmTerminalChip<typeof REMOTE_WINDOW_ZOOM_CAPTURE_COLD_SLOT, ZoomCaptureFactorChipInput, ZoomCaptureFactorChipOutput> = {
  run(table, input) {
    return evalNetworkWasm<{ table: typeof REMOTE_WINDOW_ZOOM_CAPTURE_COLD_SLOT; input: ZoomCaptureFactorChipInput }, ZoomCaptureFactorChipOutput>('android_terminal_remote_window_video_quality_zoom_capture', { table: table, input: input });
  },
};

// ---------------------------------------------------------------------------
// 2. Video Pressure Classification (@table:decisions + CompositeChip)
// ---------------------------------------------------------------------------

export type VideoPressureClassificationRow = {
  readonly hasPacketLossPressure: boolean;
  readonly hasRenderPressure: boolean | undefined;
  readonly hasLatencyPressure: boolean | undefined;
  readonly cause: 'network' | 'render' | 'latency' | 'none';
  readonly forwardSevereRender: boolean;
};

// @table:decisions module=remote_window_video_quality_chips object=RemoteWindowVideoPressureClassification
export const REMOTE_WINDOW_VIDEO_PRESSURE_TABLE: readonly VideoPressureClassificationRow[] = Object.freeze([
  {
    hasPacketLossPressure: true,
    hasRenderPressure: undefined,
    hasLatencyPressure: undefined,
    cause: 'network',
    forwardSevereRender: true,
  },
  {
    hasPacketLossPressure: false,
    hasRenderPressure: true,
    hasLatencyPressure: undefined,
    cause: 'render',
    forwardSevereRender: true,
  },
  {
    hasPacketLossPressure: false,
    hasRenderPressure: false,
    hasLatencyPressure: true,
    cause: 'latency',
    forwardSevereRender: false,
  },
  {
    hasPacketLossPressure: false,
    hasRenderPressure: false,
    hasLatencyPressure: false,
    cause: 'none',
    forwardSevereRender: false,
  },]);

export interface VideoPressureClassifyInput {
  readonly sample: RemoteWindowVideoStatsSample;
  readonly baselineRttMs: number | null;
}

export interface VideoPressureClassifyOutput {
  readonly cause: 'network' | 'render' | 'latency' | 'none';
  readonly severe: boolean;
}

export const REMOTE_WINDOW_VIDEO_PRESSURE_COLD_SLOT = Object.freeze({
  table: REMOTE_WINDOW_VIDEO_PRESSURE_TABLE,
  minLossRatio: 0.05,
  minDroppedFrames: 3,
  severeDroppedFrames: 20,
  severeFreezeCount: 2,
  maxJitterDelayMs: 250,
});

export const REMOTE_WINDOW_VIDEO_PRESSURE_CLASSIFY_CHIPS: WasmTerminalChip<typeof REMOTE_WINDOW_VIDEO_PRESSURE_COLD_SLOT, VideoPressureClassifyInput, VideoPressureClassifyOutput> = {
  run(table, input) {
    return evalNetworkWasm<{ table: typeof REMOTE_WINDOW_VIDEO_PRESSURE_COLD_SLOT; input: VideoPressureClassifyInput }, VideoPressureClassifyOutput>('android_terminal_remote_window_video_quality_pressure_classify', { table: table, input: input });
  },
};

// ---------------------------------------------------------------------------
// 3. Adaptive Bitrate Step Transition (@table:decisions + CompositeChip)
// ---------------------------------------------------------------------------

export type VideoAdaptiveStepOutcome =
  | 'unknown-missing-caps'
  | 'unknown-missing-sample'
  | 'downgrade-tier'
  | 'hold-under-pressure'
  | 'baseline-under-pressure'
  | 'unknown-unestablished-metrics'
  | 'steady-baseline'
  | 'restore-tier'
  | 'hold-recovery-window';

export type VideoAdaptiveStepRow = {
  readonly hasKnownCaps: boolean;
  readonly hasSample: boolean | undefined;
  readonly hasPressure: boolean | undefined;
  readonly shouldDowngrade: boolean | undefined;
  readonly aboveBaselineLevel: boolean | undefined;
  readonly hasEstablishedMetrics: boolean | undefined;
  readonly restoreWindowElapsed: boolean | undefined;
  readonly outcome: VideoAdaptiveStepOutcome;
};

// @table:decisions id=remote_window_video_quality_chips.remote_window_video_adaptive_step_table module=remote_window_video_quality_chips object=RemoteWindowVideoAdaptiveStepPolicy
export const REMOTE_WINDOW_VIDEO_ADAPTIVE_STEP_TABLE: readonly VideoAdaptiveStepRow[] = Object.freeze([
  {
    hasKnownCaps: false,
    hasSample: undefined,
    hasPressure: undefined,
    shouldDowngrade: undefined,
    aboveBaselineLevel: undefined,
    hasEstablishedMetrics: undefined,
    restoreWindowElapsed: undefined,
    outcome: 'unknown-missing-caps',
  },
  {
    hasKnownCaps: true,
    hasSample: false,
    hasPressure: undefined,
    shouldDowngrade: undefined,
    aboveBaselineLevel: undefined,
    hasEstablishedMetrics: undefined,
    restoreWindowElapsed: undefined,
    outcome: 'unknown-missing-sample',
  },
  {
    hasKnownCaps: true,
    hasSample: true,
    hasPressure: true,
    shouldDowngrade: true,
    aboveBaselineLevel: undefined,
    hasEstablishedMetrics: undefined,
    restoreWindowElapsed: undefined,
    outcome: 'downgrade-tier',
  },
  {
    hasKnownCaps: true,
    hasSample: true,
    hasPressure: true,
    shouldDowngrade: false,
    aboveBaselineLevel: true,
    hasEstablishedMetrics: undefined,
    restoreWindowElapsed: undefined,
    outcome: 'hold-under-pressure',
  },
  {
    hasKnownCaps: true,
    hasSample: true,
    hasPressure: true,
    shouldDowngrade: false,
    aboveBaselineLevel: false,
    hasEstablishedMetrics: undefined,
    restoreWindowElapsed: undefined,
    outcome: 'baseline-under-pressure',
  },
  {
    hasKnownCaps: true,
    hasSample: true,
    hasPressure: false,
    shouldDowngrade: undefined,
    aboveBaselineLevel: undefined,
    hasEstablishedMetrics: false,
    restoreWindowElapsed: undefined,
    outcome: 'unknown-unestablished-metrics',
  },
  {
    hasKnownCaps: true,
    hasSample: true,
    hasPressure: false,
    shouldDowngrade: undefined,
    aboveBaselineLevel: false,
    hasEstablishedMetrics: true,
    restoreWindowElapsed: undefined,
    outcome: 'steady-baseline',
  },
  {
    hasKnownCaps: true,
    hasSample: true,
    hasPressure: false,
    shouldDowngrade: undefined,
    aboveBaselineLevel: true,
    hasEstablishedMetrics: true,
    restoreWindowElapsed: true,
    outcome: 'restore-tier',
  },
  {
    hasKnownCaps: true,
    hasSample: true,
    hasPressure: false,
    shouldDowngrade: undefined,
    aboveBaselineLevel: true,
    hasEstablishedMetrics: true,
    restoreWindowElapsed: false,
    outcome: 'hold-recovery-window',
  },]);

export interface VideoAdaptiveStepChipInput {
  readonly hasKnownCaps: boolean;
  readonly hasSample: boolean;
  readonly pressureCause: RemoteWindowVideoPressureCause;
  readonly shouldDowngrade: boolean;
  readonly previousLevel: 0 | RemoteWindowVideoDegradationLevel;
  readonly hasEstablishedMetrics: boolean;
  readonly restoreWindowElapsed: boolean;
}

export const REMOTE_WINDOW_VIDEO_ADAPTIVE_STEP_CHIPS: WasmTerminalChip<typeof REMOTE_WINDOW_VIDEO_ADAPTIVE_STEP_TABLE, VideoAdaptiveStepChipInput, VideoAdaptiveStepOutcome> = {
  run(table, input) {
    return evalNetworkWasm<{ table: typeof REMOTE_WINDOW_VIDEO_ADAPTIVE_STEP_TABLE; input: VideoAdaptiveStepChipInput }, VideoAdaptiveStepOutcome>('android_terminal_remote_window_video_quality_adaptive_step', { table: table, input: input });
  },
};

// ---------------------------------------------------------------------------
// 4. Initial Network Hint Tier (@table:decisions + CompositeChip)
// ---------------------------------------------------------------------------

export type InitialNetworkTierRow = {
  readonly hasNetwork: boolean;
  readonly isSevereConstrained: boolean | undefined;
  readonly isModerateConstrained: boolean | undefined;
  readonly isHighLatency: boolean | undefined;
  readonly cause: 'none' | 'network' | 'latency';
  readonly level: 0 | 1 | 2;
};

// @table:decisions module=remote_window_video_quality_chips object=RemoteWindowInitialNetworkTier
export const REMOTE_WINDOW_INITIAL_NETWORK_TIER_TABLE: readonly InitialNetworkTierRow[] = Object.freeze([
  {
    hasNetwork: false,
    isSevereConstrained: undefined,
    isModerateConstrained: undefined,
    isHighLatency: undefined,
    cause: 'none',
    level: 0,
  },
  {
    hasNetwork: true,
    isSevereConstrained: true,
    isModerateConstrained: undefined,
    isHighLatency: undefined,
    cause: 'network',
    level: 2,
  },
  {
    hasNetwork: true,
    isSevereConstrained: false,
    isModerateConstrained: true,
    isHighLatency: undefined,
    cause: 'network',
    level: 1,
  },
  {
    hasNetwork: true,
    isSevereConstrained: false,
    isModerateConstrained: false,
    isHighLatency: true,
    cause: 'latency',
    level: 1,
  },
  {
    hasNetwork: true,
    isSevereConstrained: false,
    isModerateConstrained: false,
    isHighLatency: false,
    cause: 'none',
    level: 0,
  },]);

export interface InitialNetworkProfileChipOutput {
  readonly cause: 'none' | 'network' | 'latency';
  readonly level: 0 | 1 | 2;
}

export const REMOTE_WINDOW_INITIAL_NETWORK_PROFILE_CHIPS: WasmTerminalChip<typeof REMOTE_WINDOW_INITIAL_NETWORK_TIER_TABLE, RemoteWindowNetworkQualityInput | null | undefined, InitialNetworkProfileChipOutput> = {
  run(table, input) {
    return evalNetworkWasm<{ table: typeof REMOTE_WINDOW_INITIAL_NETWORK_TIER_TABLE; input: RemoteWindowNetworkQualityInput | null | undefined }, InitialNetworkProfileChipOutput>('android_terminal_remote_window_video_quality_initial_network', { table: table, input: input });
  },
};

// ---------------------------------------------------------------------------
// Storage Migration &Target Geometry Helpers
// ---------------------------------------------------------------------------

export interface BrowserStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export type RemoteWindowVideoPreferenceStorage = {
  version: 2;
  byTarget: Record<string, RemoteWindowVideoPreference>;
  byResolution: Record<string, RemoteWindowVideoPreference>;
};

export interface RemoteWindowVideoCapStorage {
  version: 1;
  byTarget: Record<string, number>;
  byResolution: Record<string, number>;
}

export function isRemoteWindowVideoPreference(
  value: unknown,
): value is RemoteWindowVideoPreference {
  return value === 'smooth' || value === 'quality';
}

export function migrateLegacyBitratePreset(value: unknown): RemoteWindowVideoPreference | null {
  return value === '2mbps' || value === '5mbps'
    ? 'smooth'
    : value === '10mbps' || value === '20mbps' || value === 'fullscreen'
      ? 'quality'
      : null;
}

export function readPreferenceStorage(
  storage: BrowserStorageLike | null | undefined,
): RemoteWindowVideoPreferenceStorage {
  const empty = (): RemoteWindowVideoPreferenceStorage => ({ version: 2, byTarget: {}, byResolution: {} });
  return storage ? (() => {
    try {
      const raw = storage.getItem(REMOTE_WINDOW_VIDEO_PREFERENCE_STORAGE_KEY);
      return raw ? (() => {
        const parsed = JSON.parse(raw) as Partial<RemoteWindowVideoPreferenceStorage>;
        return {
          version: 2 as const,
          byTarget: Object.fromEntries(
            Object.entries(parsed.byTarget || {}).filter(([, value]) =>
              isRemoteWindowVideoPreference(value),
            ),
          ),
          byResolution: Object.fromEntries(
            Object.entries(parsed.byResolution || {}).filter(([, value]) =>
              isRemoteWindowVideoPreference(value),
            ),
          ),
        };
      })() : empty();
    } catch {
      return empty();
    }
  })() : empty();
}

export function readLegacyPreferenceStorage(
  storage: BrowserStorageLike | null | undefined,
): Pick<RemoteWindowVideoPreferenceStorage, 'byTarget' | 'byResolution'> {
  const empty = (): Pick<RemoteWindowVideoPreferenceStorage, 'byTarget' | 'byResolution'> => ({ byTarget: {}, byResolution: {} });
  return storage ? (() => {
    try {
      const raw = storage.getItem(REMOTE_WINDOW_VIDEO_BITRATE_STORAGE_KEY);
      return raw ? (() => {
        const parsed = JSON.parse(raw) as {
          byTarget?: Record<string, unknown>;
          byResolution?: Record<string, unknown>;
        };
        const migrateEntries = (entries: Record<string, unknown> | undefined) =>
          Object.fromEntries(
            Object.entries(entries || {}).flatMap(([key, value]) => {
              const migrated = migrateLegacyBitratePreset(value);
              return migrated ? [[key, migrated]] : [];
            }),
          );
        return {
          byTarget: migrateEntries(parsed.byTarget),
          byResolution: migrateEntries(parsed.byResolution),
        };
      })() : empty();
    } catch {
      return empty();
    }
  })() : empty();
}

export function writePreferenceStorage(
  storage: BrowserStorageLike | null | undefined,
  value: RemoteWindowVideoPreferenceStorage,
): boolean {
  return storage ? (() => {
    storage.setItem(REMOTE_WINDOW_VIDEO_PREFERENCE_STORAGE_KEY, JSON.stringify(value));
    return true;
  })() : false;
}

export function resolveRemoteWindowVideoCapBps(mbps: unknown): number | null {
  const parsed = typeof mbps === 'number' ? mbps : Number(mbps);
  return Number.isFinite(parsed)
    && parsed >= REMOTE_WINDOW_VIDEO_CAP_MIN_MBPS
    && parsed <= REMOTE_WINDOW_VIDEO_CAP_MAX_MBPS
    ? Math.round(parsed * 1_000_000)
    : null;
}

export function resolveLegacyMultiplier(value: unknown): RemoteWindowVideoBudgetMultiplier | null {
  const parsed = typeof value === 'number' ? value : Number(value);
  return parsed === 1 || parsed === 2 || parsed === 4 ? parsed : null;
}

export function migrateLegacyMultiplierToMbps(
  preference: RemoteWindowVideoPreference,
  multiplier: RemoteWindowVideoBudgetMultiplier,
): number {
  const tier: RemoteWindowVideoQualityTier =
    preference === 'smooth' ? 'smooth-720' : 'quality-1080';
  return (REMOTE_WINDOW_VIDEO_QUALITY_TIERS[tier].baseBitrateBps * multiplier) / 1_000_000;
}

export function readCapStorage(
  storage: BrowserStorageLike | null | undefined,
): RemoteWindowVideoCapStorage {
  const empty = (): RemoteWindowVideoCapStorage => ({ version: 1, byTarget: {}, byResolution: {} });
  return storage ? (() => {
    try {
      const raw = storage.getItem(REMOTE_WINDOW_VIDEO_CAP_STORAGE_KEY);
      return raw ? (() => {
        const parsed = JSON.parse(raw) as Partial<RemoteWindowVideoCapStorage>;
        const validEntries = (entries: Record<string, unknown> | undefined) =>
          Object.fromEntries(
            Object.entries(entries || {}).flatMap(([key, value]) => {
              const bps = resolveRemoteWindowVideoCapBps(value);
              return bps === null ? [] : [[key, bps / 1_000_000]];
            }),
          );
        return {
          version: 1 as const,
          byTarget: validEntries(parsed.byTarget),
          byResolution: validEntries(parsed.byResolution),
        };
      })() : empty();
    } catch {
      return empty();
    }
  })() : empty();
}

export function writeCapStorage(
  storage: BrowserStorageLike | null | undefined,
  value: RemoteWindowVideoCapStorage,
): boolean {
  return storage ? (() => {
    storage.setItem(REMOTE_WINDOW_VIDEO_CAP_STORAGE_KEY, JSON.stringify(value));
    return true;
  })() : false;
}

export function getRemoteWindowSourceRect(target: RemoteWindowStreamTargetManifest) {
  return target.videoTarget.cropRectTopLeftPx || target.videoTarget.windowBoundsTopLeftPx;
}

interface WasmTerminalChip<TTable, THotInput, TOutput> {
  run(table: TTable, input: THotInput): TOutput;
}
