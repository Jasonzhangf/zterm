// @policy-table
import {
  computePixelBudgetBitrateBps,
  computeResolutionScaledBitrateBps,
  createStorageSchemaTable,
  isDesktopDisplayTarget,
  resolveDefaultBrowserStorage,
  resolveRemoteWindowResolutionDimensions,
  updateBaselineRttMs,
  workspaceWindowPixelSize,
  type RemoteWindowQualityPreset,
  type RemoteWindowResolutionMode,
} from '@zterm/shared';
import { applyNetworkPolicyToVideoProfile, type RemoteWindowNetworkPolicy } from './mobile-ui';
import type {
  RemoteWindowStreamTargetManifest,
  RemoteWindowVideoPreference,
  RemoteWindowVideoProfile,
} from './types';
import {
  REMOTE_WINDOW_INITIAL_NETWORK_PROFILE_CHIPS,
  REMOTE_WINDOW_INITIAL_NETWORK_TIER_TABLE,
  REMOTE_WINDOW_QUALITY_BITRATE_MULTIPLIER_STORAGE_KEY,
  REMOTE_WINDOW_QUALITY_FRAME_RATE_OPTIONS,
  REMOTE_WINDOW_QUALITY_MAX_FRAME_RATE_STORAGE_KEY,
  REMOTE_WINDOW_VIDEO_ADAPTIVE_STEP_CHIPS,
  REMOTE_WINDOW_VIDEO_ADAPTIVE_STEP_TABLE,
  REMOTE_WINDOW_VIDEO_BITRATE_BOUNDS,
  REMOTE_WINDOW_VIDEO_BITRATE_GLOBAL_STORAGE_KEY,
  REMOTE_WINDOW_VIDEO_BITRATE_STORAGE_KEY,
  REMOTE_WINDOW_VIDEO_BUDGET_MULTIPLIERS,
  REMOTE_WINDOW_VIDEO_CAP_MAX_MBPS,
  REMOTE_WINDOW_VIDEO_CAP_MIN_MBPS,
  REMOTE_WINDOW_VIDEO_CAP_STORAGE_KEY,
  REMOTE_WINDOW_VIDEO_PREFERENCE_GLOBAL_STORAGE_KEY,
  REMOTE_WINDOW_VIDEO_PREFERENCE_STORAGE_KEY,
  REMOTE_WINDOW_VIDEO_PRESSURE_CLASSIFY_CHIPS,
  REMOTE_WINDOW_VIDEO_PRESSURE_COLD_SLOT,
  REMOTE_WINDOW_VIDEO_QUALITY_TIERS,
  REMOTE_WINDOW_ZOOM_CAPTURE_ENGAGE_SCALE,
  REMOTE_WINDOW_ZOOM_CAPTURE_FACTOR_CHIPS,
  REMOTE_WINDOW_ZOOM_CAPTURE_COLD_SLOT,
  REMOTE_WINDOW_ZOOM_CAPTURE_MAX_FACTOR,
  REMOTE_WINDOW_ZOOM_CAPTURE_RELEASE_SCALE,
  VIDEO_PREFERENCE_BASE_TABLE,
  VIDEO_PRESSURE_DEGRADATION_TABLE,
  type RemoteWindowVideoDegradationLevel,
  applyRemoteWindowVideoTotalCap,
  finiteNumber,
  finitePositiveNumber,
  getRemoteWindowSourceRect,
  isRemoteWindowVideoPreference,
  migrateLegacyBitratePreset,
  migrateLegacyMultiplierToMbps,
  readCapStorage,
  readLegacyPreferenceStorage,
  readPreferenceStorage,
  resolveLegacyMultiplier,
  resolveRemoteWindowVideoCapBps,
  writeCapStorage,
  writePreferenceStorage,
  type BrowserStorageLike,
  type RemoteWindowNetworkQualityInput,
  type RemoteWindowQualityMaxFrameRate,
  type RemoteWindowVideoBudgetMultiplier,
  type RemoteWindowVideoPressureCause,
  type RemoteWindowVideoQualityTier,
  type RemoteWindowVideoStatsSample,
} from './remote-window-video-quality-chips';

export {
  REMOTE_WINDOW_QUALITY_BITRATE_MULTIPLIER_STORAGE_KEY,
  REMOTE_WINDOW_QUALITY_FRAME_RATE_OPTIONS,
  REMOTE_WINDOW_QUALITY_MAX_FRAME_RATE_STORAGE_KEY,
  REMOTE_WINDOW_VIDEO_BITRATE_BOUNDS,
  REMOTE_WINDOW_VIDEO_BITRATE_GLOBAL_STORAGE_KEY,
  REMOTE_WINDOW_VIDEO_BITRATE_STORAGE_KEY,
  REMOTE_WINDOW_VIDEO_BUDGET_MULTIPLIERS,
  REMOTE_WINDOW_VIDEO_CAP_MAX_MBPS,
  REMOTE_WINDOW_VIDEO_CAP_MIN_MBPS,
  REMOTE_WINDOW_VIDEO_CAP_STORAGE_KEY,
  REMOTE_WINDOW_VIDEO_PREFERENCE_GLOBAL_STORAGE_KEY,
  REMOTE_WINDOW_VIDEO_PREFERENCE_STORAGE_KEY,
  REMOTE_WINDOW_VIDEO_QUALITY_TIERS,
  REMOTE_WINDOW_ZOOM_CAPTURE_ENGAGE_SCALE,
  REMOTE_WINDOW_ZOOM_CAPTURE_MAX_FACTOR,
  REMOTE_WINDOW_ZOOM_CAPTURE_RELEASE_SCALE,
  getRemoteWindowSourceRect,
  resolveRemoteWindowVideoCapBps,
  type RemoteWindowNetworkQualityInput,
  type RemoteWindowQualityMaxFrameRate,
  type RemoteWindowVideoBudgetMultiplier,
  type RemoteWindowVideoPressureCause,
  type RemoteWindowVideoQualityTier,
  type RemoteWindowVideoStatsSample,
};

export const REMOTE_WINDOW_VIDEO_PREFERENCES: readonly RemoteWindowVideoPreference[] = [
  'smooth',
  'quality',
];

export type RemoteWindowResolutionScale = RemoteWindowResolutionMode;
export type RemoteWindowBitrateTier = 'ultra-good' | 'good' | 'ok' | 'smooth';
export type RemoteWindowVideoCodecPreference = 'auto' | 'h265' | 'h264' | 'vp8' | 'av1' | 'vp9';

export const REMOTE_WINDOW_RESOLUTION_SCALE_STORAGE_KEY =
  'zterm:remote-window-resolution-scale:v1';
export const REMOTE_WINDOW_BITRATE_TIER_STORAGE_KEY = 'zterm:remote-window-bitrate-tier:v1';
export const REMOTE_WINDOW_VIDEO_CODEC_STORAGE_KEY = 'zterm:remote-window-video-codec:v1';

const VIDEO_ENUM_STORAGE_TABLE = createStorageSchemaTable({
  codec: {
    kind: 'enum',
    key: REMOTE_WINDOW_VIDEO_CODEC_STORAGE_KEY,
    fallback: 'auto' as RemoteWindowVideoCodecPreference,
    allowed: ['auto', 'h265', 'h264', 'vp8', 'av1', 'vp9'] as const,
  },
  resolutionScale: {
    kind: 'enum',
    key: REMOTE_WINDOW_RESOLUTION_SCALE_STORAGE_KEY,
    fallback: 'native' as RemoteWindowResolutionScale,
    allowed: ['native', '2160p', '1080p', '720p', 'half'] as const,
  },
  bitrateTier: {
    kind: 'enum',
    key: REMOTE_WINDOW_BITRATE_TIER_STORAGE_KEY,
    fallback: 'good' as RemoteWindowBitrateTier,
    allowed: ['ultra-good', 'good', 'ok', 'smooth'] as const,
  },
});

export const readRemoteWindowVideoCodec = () => VIDEO_ENUM_STORAGE_TABLE.codec.read();
export const writeRemoteWindowVideoCodec = (v: RemoteWindowVideoCodecPreference) =>
  VIDEO_ENUM_STORAGE_TABLE.codec.write(v);
export const readRemoteWindowResolutionScale = () =>
  VIDEO_ENUM_STORAGE_TABLE.resolutionScale.read();
export const writeRemoteWindowResolutionScale = (v: RemoteWindowResolutionScale) =>
  VIDEO_ENUM_STORAGE_TABLE.resolutionScale.write(v);
export const readRemoteWindowBitrateTier = () => VIDEO_ENUM_STORAGE_TABLE.bitrateTier.read();
export const writeRemoteWindowBitrateTier = (v: RemoteWindowBitrateTier) =>
  VIDEO_ENUM_STORAGE_TABLE.bitrateTier.write(v);

export const REMOTE_WINDOW_BITRATE_TIER_4K_BPS: Record<RemoteWindowBitrateTier, number> = {
  'ultra-good': 22_000_000,
  good: 10_000_000,
  ok: 10_000_000,
  smooth: 4_000_000,
};

const BITRATE_TIER_TO_PRESET_TABLE: Readonly<
  Record<RemoteWindowBitrateTier, RemoteWindowQualityPreset>
> = {
  'ultra-good': 'sharp',
  good: 'balanced',
  ok: 'balanced',
  smooth: 'smooth',
};

export function mapRemoteWindowBitrateTierToQualityPreset(
  tier: RemoteWindowBitrateTier,
): RemoteWindowQualityPreset {
  return BITRATE_TIER_TO_PRESET_TABLE[tier];
}

export function resolveRemoteWindowAreaScaledProfile(options: {
  target: RemoteWindowStreamTargetManifest;
  resolutionScale: RemoteWindowResolutionScale;
  bitrateTier: RemoteWindowBitrateTier;
  maxFrameRateFps?: RemoteWindowQualityMaxFrameRate;
}): {
  maxCaptureWidth: number;
  maxCaptureHeight: number;
  maxBitrateBps: number;
  preference: RemoteWindowVideoPreference;
  maxFrameRateFps: RemoteWindowQualityMaxFrameRate;
} {
  const bounds =
    options.target.videoTarget.cropRectTopLeftPx
    ?? options.target.videoTarget.windowBoundsTopLeftPx;
  const nativeW = Math.max(2, Math.round(bounds?.width ?? 1920));
  const nativeH = Math.max(2, Math.round(bounds?.height ?? 1080));
  const resolved = resolveRemoteWindowResolutionDimensions(
    { width: nativeW, height: nativeH },
    options.resolutionScale,
  );
  const maxCaptureWidth = resolved.width;
  const maxCaptureHeight = resolved.height;
  const maxFrameRateFps = options.maxFrameRateFps ?? 60;
  const maxBitrateBps = computeResolutionScaledBitrateBps(
    mapRemoteWindowBitrateTierToQualityPreset(options.bitrateTier),
    maxCaptureWidth,
    maxCaptureHeight,
    maxFrameRateFps,
  );
  return {
    maxCaptureWidth,
    maxCaptureHeight,
    maxBitrateBps,
    preference: options.bitrateTier === 'smooth' ? 'smooth' : 'quality',
    maxFrameRateFps,
  };
}

export function resolveWorkspaceVideoProfile(options: {
  targets: readonly RemoteWindowStreamTargetManifest[];
  target: RemoteWindowStreamTargetManifest;
  preference: RemoteWindowVideoPreference;
  bitrateTier: RemoteWindowBitrateTier;
  maxFrameRateFps: RemoteWindowQualityMaxFrameRate;
  maxBitrateCapBps?: number | null;
  network: RemoteWindowNetworkQualityInput | null | undefined;
  policy: RemoteWindowNetworkPolicy;
}): RemoteWindowVideoProfile {
  const pixels = options.targets.reduce((total, item) => {
    const size = workspaceWindowPixelSize(item);
    return total + size.width * size.height;
  }, 0);
  const tier = options.preference === 'smooth' ? 'smooth' : options.bitrateTier;
  const budget = computePixelBudgetBitrateBps(
    mapRemoteWindowBitrateTierToQualityPreset(tier),
    pixels,
    options.maxFrameRateFps,
  );
  const downlink = finitePositiveNumber(options.network?.downlinkMbps);
  const networkCap = downlink !== null && downlink < 5 ? downlink * 1_000_000 : Infinity;
  const profile = resolveInitialRemoteWindowVideoProfile(
    tier === 'smooth' ? 'smooth' : 'quality',
    options.network,
    false,
    {
      workspace: true,
      baseBitrateBps: budget,
      maxBitrateCapBps: Math.min(budget, networkCap, options.maxBitrateCapBps ?? Infinity),
    },
  );
  const size = workspaceWindowPixelSize(options.target);
  return applyNetworkPolicyToVideoProfile(
    {
      ...applyRemoteWindowMaxFrameRate(profile, options.maxFrameRateFps),
      maxCaptureWidth: size.width,
      maxCaptureHeight: size.height,
    },
    options.policy,
  );
}

export function formatRemoteWindowCaptureSummary(options: {
  target: RemoteWindowStreamTargetManifest;
  resolutionScale: RemoteWindowResolutionScale;
  bitrateTier: RemoteWindowBitrateTier;
  maxBitrateCapMbps: number | null;
  maxFrameRateFps: RemoteWindowQualityMaxFrameRate;
}): string {
return (options.maxBitrateCapMbps !== null) ? (() => {
    return `当前码率上限：${options.maxBitrateCapMbps} Mbps · 手动上限`;
  })() : (() => {
const scaled = resolveRemoteWindowAreaScaledProfile({
    target: options.target,
    resolutionScale: options.resolutionScale,
    bitrateTier: options.bitrateTier,
    maxFrameRateFps: options.maxFrameRateFps,
  });
return `当前目标码率：${(scaled.maxBitrateBps / 1_000_000).toFixed(1)} Mbps（${scaled.maxCaptureWidth}×${scaled.maxCaptureHeight}@${scaled.maxFrameRateFps}，4K30=22M 折算）`;
})();
}

export const REMOTE_WINDOW_BITRATE_MULTIPLIER_AUTO = 'auto' as const;
export type RemoteWindowBitrateMultiplierSelection =
  | RemoteWindowVideoBudgetMultiplier
  | typeof REMOTE_WINDOW_BITRATE_MULTIPLIER_AUTO;

export function resolveRemoteWindowBitrateMultiplier(
  selection: RemoteWindowBitrateMultiplierSelection,
): RemoteWindowVideoBudgetMultiplier | undefined {
  return selection === REMOTE_WINDOW_BITRATE_MULTIPLIER_AUTO ? undefined : selection;
}

export function resolveRemoteWindowQualityStreamSize(
  source: { width: number; height: number },
  tier: RemoteWindowVideoQualityTier,
) {
const width = Math.max(1, Math.floor(source.width));
const height = Math.max(1, Math.floor(source.height));
const shortEdge = Math.min(width, height);
const targetShortEdge = REMOTE_WINDOW_VIDEO_QUALITY_TIERS[tier].shortEdge;
return (shortEdge <= targetShortEdge) ? (() => {
    return { width, height };
  })() : (() => {
const scale = targetShortEdge / shortEdge;
return {
    width: Math.max(1, Math.floor(width * scale)),
    height: Math.max(1, Math.floor(height * scale)),
  };
})();
}

export function applyRemoteWindowMaxFrameRate(
  profile: RemoteWindowVideoProfile,
  maxFrameRateFps: RemoteWindowQualityMaxFrameRate,
): RemoteWindowVideoProfile {
  const adaptiveCeiling = profile.maxFrameRateFps;
  const selectedCeiling =
    adaptiveCeiling >= 60 ? maxFrameRateFps : Math.min(adaptiveCeiling, maxFrameRateFps);
  return {
    ...profile,
    maxFrameRateFps: selectedCeiling,
  };
}

export function resolveRemoteWindowZoomCaptureFactor(
  previous: number,
  zoomScale: number,
): number {
  return REMOTE_WINDOW_ZOOM_CAPTURE_FACTOR_CHIPS.run(REMOTE_WINDOW_ZOOM_CAPTURE_COLD_SLOT, {
    previousFactor: previous,
    zoomScale,
  }).factor;
}

export function applyRemoteWindowZoomCaptureProfile(
  profile: RemoteWindowVideoProfile,
  options: {
    factor: number;
    source?: { width: number; height: number } | null;
    maxBitrateCapBps?: number | null;
  },
): RemoteWindowVideoProfile {
const factor = Math.max(1, Math.floor(Number.isFinite(options.factor) ? options.factor : 1));
return (factor <= 1) ? (() => {
    return profile;
  })() : (() => {
const source = options.source;
const sourceWidth = source && Number.isFinite(source.width) ? Math.floor(source.width) : null;
const sourceHeight = source && Number.isFinite(source.height) ? Math.floor(source.height) : null;
const width =
    sourceWidth !== null
      ? Math.min(sourceWidth, Math.ceil(profile.maxCaptureWidth * factor))
      : Math.ceil(profile.maxCaptureWidth * factor);
const height =
    sourceHeight !== null
      ? Math.min(sourceHeight, Math.ceil(profile.maxCaptureHeight * factor))
      : Math.ceil(profile.maxCaptureHeight * factor);
const cap =
    typeof options.maxBitrateCapBps === 'number' && Number.isFinite(options.maxBitrateCapBps)
      ? options.maxBitrateCapBps
      : null;
const scaledBitrate = profile.maxBitrateBps * factor;
return {
    ...profile,
    maxCaptureWidth: Math.max(1, Math.round(width)),
    maxCaptureHeight: Math.max(1, Math.round(height)),
    maxBitrateBps: cap !== null ? Math.min(cap, scaledBitrate) : scaledBitrate,
  };
})();
}

export interface RemoteWindowVideoAdaptiveState {
  pressureCause: RemoteWindowVideoPressureCause;
  level: 0 | RemoteWindowVideoDegradationLevel;
  consecutivePressureSamples: number;
  stableSinceMs: number | null;
  lastAdjustmentAtMs: number | null;
  lastSample: RemoteWindowVideoStatsSample | null;
  baselineRttMs?: number | null;
}

export interface RemoteWindowVideoAdaptiveDecision {
  state: RemoteWindowVideoAdaptiveState;
  profile: RemoteWindowVideoProfile;
  reason: 'baseline' | 'downgrade' | 'hold' | 'restore';
  cause: RemoteWindowVideoPressureCause;
  unknown: boolean;
}

export function resolveRemoteWindowDesktopCoverageRatio(
  target: RemoteWindowStreamTargetManifest,
) {
const displayRect = target.capture.displayBoundsTopLeftPx;
return (!displayRect) ? (() => {
    return null;
  })() : (() => {
const sourceRect = getRemoteWindowSourceRect(target);
const displayArea = Math.max(1, displayRect.width) * Math.max(1, displayRect.height);
const sourceArea = Math.max(1, sourceRect.width) * Math.max(1, sourceRect.height);
return (!Number.isFinite(displayArea)
    || displayArea <= 0
    || !Number.isFinite(sourceArea)
    || sourceArea <= 0) ? (() => {
    return null;
  })() : (() => {
return Math.max(0, Math.min(1, sourceArea / displayArea));
})();
})();
}

export function resolveRemoteWindowVideoResolutionKey(target: RemoteWindowStreamTargetManifest) {
  const rect = getRemoteWindowSourceRect(target);
  return `${target.videoTarget.kind}:${Math.max(1, Math.round(rect.width))}x${Math.max(1, Math.round(rect.height))}`;
}

export function resolveRemoteWindowVideoTargetKey(target: RemoteWindowStreamTargetManifest) {
  return [
    target.videoTarget.kind,
    target.videoTarget.appBundleId,
    target.videoTarget.windowId,
    target.videoTarget.title,
  ].join('|');
}

export function resolveDefaultRemoteWindowVideoPreference(
  _target: RemoteWindowStreamTargetManifest,
): RemoteWindowVideoPreference {
  return 'quality';
}

function findDegradationRow(
  preference: RemoteWindowVideoPreference,
  cause: RemoteWindowVideoPressureCause,
  level: RemoteWindowVideoDegradationLevel,
) {
  const maxLevel = preference === 'smooth' ? 8 : 4;
  const normalizedLevel = (level >= maxLevel ? maxLevel : level) as RemoteWindowVideoDegradationLevel;
  const isLatency = cause === 'latency';
  return VIDEO_PRESSURE_DEGRADATION_TABLE.find(
    (r) => r.level === normalizedLevel && Boolean(r.latencyOnly) === isLatency && (!r.preference || r.preference === preference),
  )!;
}

function scaleCaptureDimension(baseDim: number, scale: 1 | 0.9 | 0.8 | 0.7 | 0.6 | 0.5, minDim: number): number {
return (scale >= 1) ? (() => { return baseDim; })() : (() => {
const floorDim = Math.min(baseDim, minDim);
const scaledEven = Math.floor((baseDim * scale) / 2) * 2;
return Math.min(baseDim, Math.max(floorDim, scaledEven));
})();
}

export function buildRemoteWindowVideoProfile(
  preference: RemoteWindowVideoPreference,
  options: {
    interactionActive?: boolean;
    cause?: RemoteWindowVideoPressureCause;
    level?: 0 | RemoteWindowVideoDegradationLevel;
    workspace?: boolean;
    baseBitrateBps?: number;
    target?: RemoteWindowStreamTargetManifest;
    qualityTier?: RemoteWindowVideoQualityTier;
    resolutionScale?: RemoteWindowResolutionScale;
    budgetMultiplier?: RemoteWindowVideoBudgetMultiplier;
    maxBitrateCapBps?: number | null;
  } = {},
): RemoteWindowVideoProfile {
const interactionActive = options.interactionActive === true;
const cause = options.cause ?? 'none';
const level = options.level ?? 0;
const spec = VIDEO_PREFERENCE_BASE_TABLE[preference];
const qualityTier = options.qualityTier ?? spec.defaultTier;
const budgetMultiplier = options.budgetMultiplier ?? spec.defaultMultiplier;
const maxBitrateCapBps = finitePositiveNumber(options.maxBitrateCapBps);
const capBitrate = (bps: number) => Math.min(bps, maxBitrateCapBps ?? Number.POSITIVE_INFINITY);
const targetSize = options.target
    ? options.resolutionScale
      ? resolveRemoteWindowResolutionDimensions(
          getRemoteWindowSourceRect(options.target),
          options.resolutionScale,
        )
      : resolveRemoteWindowQualityStreamSize(
          getRemoteWindowSourceRect(options.target),
          qualityTier,
        )
    : null;
const tierBitrate = capBitrate(
    options.baseBitrateBps
      ?? REMOTE_WINDOW_VIDEO_QUALITY_TIERS[qualityTier].baseBitrateBps * budgetMultiplier,
  );
const base: RemoteWindowVideoProfile = {
    preference,
    maxBitrateBps:
      spec.useMaxBoundsOnInteraction && interactionActive
        ? capBitrate(REMOTE_WINDOW_VIDEO_BITRATE_BOUNDS[preference].maxBps)
        : tierBitrate,
    maxFrameRateFps: 60,
    maxCaptureWidth: targetSize?.width ?? spec.fallbackCaptureDim,
    maxCaptureHeight: targetSize?.height ?? spec.fallbackCaptureDim,
    maxFrameAgeMs: interactionActive ? spec.activeFrameAgeMs : spec.idleFrameAgeMs,
    interactionActive,
    overviewMaxBitrateBps: capBitrate(
      interactionActive ? spec.activeOverviewBps : spec.idleOverviewBps,
    ),
    overviewMaxFrameRateFps: interactionActive ? 1 : 2,
  };
return (level === 0 || cause === 'none') ? (() => { return base; })() : (() => {
const row = findDegradationRow(preference, cause, level as RemoteWindowVideoDegradationLevel);
const lockFullResolution = preference !== 'smooth' || Boolean(options.target && isDesktopDisplayTarget(options.target));
const effectiveResolutionScale = lockFullResolution ? 1 : row.resolutionScale;
const rawBitrate = row.resolveBitrateBps(base.maxBitrateBps, cause, preference);
return {
    ...base,
    maxBitrateBps: rawBitrate === base.maxBitrateBps ? base.maxBitrateBps : capBitrate(rawBitrate),
    maxFrameRateFps:
      options.workspace && cause === 'network' ? (row.workspaceNetworkFps ?? row.fps) : row.fps,
    maxCaptureWidth: scaleCaptureDimension(base.maxCaptureWidth, effectiveResolutionScale, 480),
    maxCaptureHeight: scaleCaptureDimension(base.maxCaptureHeight, effectiveResolutionScale, 320),
    maxFrameAgeMs: row.resolveFrameAgeMs(cause, preference),
    overviewMaxBitrateBps: row.clampOverviewToBase
      ? Math.min(base.overviewMaxBitrateBps, row.overviewCapBps)
      : row.overviewCapBps,
    overviewMaxFrameRateFps: row.overviewFps,
  };
})();
}

export function createRemoteWindowVideoAdaptiveState(): RemoteWindowVideoAdaptiveState {
  return {
    pressureCause: 'none',
    level: 0,
    consecutivePressureSamples: 0,
    stableSinceMs: null,
    lastAdjustmentAtMs: null,
    lastSample: null,
    baselineRttMs: null,
  };
}

export function clearRemoteWindowVideoObservationWindow(
  previous: RemoteWindowVideoAdaptiveState,
): RemoteWindowVideoAdaptiveState {
  return {
    pressureCause: previous.pressureCause,
    level: previous.level,
    consecutivePressureSamples: 0,
    stableSinceMs: null,
    lastAdjustmentAtMs: previous.lastAdjustmentAtMs,
    lastSample: null,
    baselineRttMs: previous.baselineRttMs ?? null,
  };
}

export function resolveRemoteWindowVideoAdaptiveDecision(options: {
  preference: RemoteWindowVideoPreference;
  target?: RemoteWindowStreamTargetManifest | null;
  qualityTier?: RemoteWindowVideoQualityTier;
  resolutionScale?: RemoteWindowResolutionScale;
  budgetMultiplier?: RemoteWindowVideoBudgetMultiplier;
  interactionActive?: boolean;
  previous?: RemoteWindowVideoAdaptiveState | null;
  sample?: RemoteWindowVideoStatsSample | null;
  userMaxBitrateBps?: number | null;
  workspaceProfile?: RemoteWindowVideoProfile;
  lastAcknowledgedMaxBitrateBps?: number | null;
  pressureSamplesBeforeDowngrade?: number;
  restoreStableMs?: number;
  minimumAdjustmentIntervalMs?: number;
}): RemoteWindowVideoAdaptiveDecision {
const previous = options.previous ?? createRemoteWindowVideoAdaptiveState();
const sample = options.sample ?? null;
const interactionActive = options.interactionActive === true;
const userMaxBitrateBps = finitePositiveNumber(options.userMaxBitrateBps);
const lastAcknowledgedMaxBitrateBps = finitePositiveNumber(options.lastAcknowledgedMaxBitrateBps);
const buildDecisionProfile = (
    level: 0 | RemoteWindowVideoDegradationLevel,
    cause: RemoteWindowVideoPressureCause,
    capBps: number | null,
  ) => {
    const workspace = options.workspaceProfile;
    const profile = buildRemoteWindowVideoProfile(workspace?.preference ?? options.preference, {
      workspace: Boolean(workspace),
      interactionActive,
      cause,
      level,
      target: options.target ?? undefined,
      qualityTier: options.qualityTier,
      resolutionScale: options.resolutionScale,
      budgetMultiplier: options.budgetMultiplier,
      maxBitrateCapBps: capBps,
    });
    const effectivePreference = workspace?.preference ?? options.preference;
    const degradationRow = level === 0 || cause === 'none'
      ? null
      : findDegradationRow(effectivePreference, cause, level as RemoteWindowVideoDegradationLevel);
    const lockFullResolution = effectivePreference !== 'smooth' || Boolean(options.target && isDesktopDisplayTarget(options.target));
    const effectiveResolutionScale = lockFullResolution || !degradationRow ? 1 : degradationRow.resolutionScale;
    const desired = !workspace
      ? profile
      : level === 0
        ? workspace
        : {
            ...profile,
            maxCaptureWidth: scaleCaptureDimension(workspace.maxCaptureWidth, effectiveResolutionScale, 480),
            maxCaptureHeight: scaleCaptureDimension(workspace.maxCaptureHeight, effectiveResolutionScale, 320),
            maxFrameRateFps: Math.max(10, Math.min(workspace.maxFrameRateFps, profile.maxFrameRateFps)),
          };
    return capBps === null ? desired : applyRemoteWindowVideoTotalCap(desired, capBps);
  };
const hasKnownCaps = userMaxBitrateBps !== null && lastAcknowledgedMaxBitrateBps !== null;
const prevBaselineRttMs = finitePositiveNumber(previous.baselineRttMs);
const nextBaselineRttMs = sample
    ? updateBaselineRttMs(prevBaselineRttMs, sample.rttMs)
    : prevBaselineRttMs;
const pressure = sample
    ? REMOTE_WINDOW_VIDEO_PRESSURE_CLASSIFY_CHIPS.run(REMOTE_WINDOW_VIDEO_PRESSURE_COLD_SLOT, {
        sample,
        baselineRttMs: prevBaselineRttMs,
      })
    : { cause: 'none' as const, severe: false };
const sameCause = pressure.cause === previous.pressureCause;
const consecutivePressureSamples = sameCause ? previous.consecutivePressureSamples + 1 : 1;
const requiredSamples = Math.max(1, Math.floor(options.pressureSamplesBeforeDowngrade ?? 2));
const minimumAdjustmentIntervalMs = Math.max(
    1,
    Math.floor(options.minimumAdjustmentIntervalMs ?? 4_000),
  );
const intervalReady =
    sample !== null
    && (previous.lastAdjustmentAtMs === null
      || sample.sampledAtMs - previous.lastAdjustmentAtMs >= minimumAdjustmentIntervalMs);
const shouldDowngrade =
    pressure.cause !== 'none'
    && intervalReady
    && (pressure.severe || consecutivePressureSamples >= requiredSamples);
const hasEstablishedMetrics = Boolean(
    sample
    && finiteNumber(sample.receivedBitrateBps) !== null
    && finiteNumber(sample.receivedPacketLossRatio) !== null,
  );
const stableSinceMs = sample ? (previous.stableSinceMs ?? sample.sampledAtMs) : null;
const restoreStableMs = Math.max(1, Math.floor(options.restoreStableMs ?? 12_000));
const restoreWindowElapsed = Boolean(
    sample && stableSinceMs !== null && sample.sampledAtMs - stableSinceMs >= restoreStableMs,
  );
const stepOutcome = REMOTE_WINDOW_VIDEO_ADAPTIVE_STEP_CHIPS.run(REMOTE_WINDOW_VIDEO_ADAPTIVE_STEP_TABLE, {
    hasKnownCaps,
    hasSample: sample !== null,
    pressureCause: pressure.cause,
    shouldDowngrade,
    previousLevel: previous.level,
    hasEstablishedMetrics,
    restoreWindowElapsed,
  });
return (stepOutcome === 'unknown-missing-caps') ? (() => {
    const state = clearRemoteWindowVideoObservationWindow(previous);
    return {
      state,
      profile: buildDecisionProfile(
        state.level,
        state.pressureCause,
        userMaxBitrateBps ?? lastAcknowledgedMaxBitrateBps,
      ),
      reason: 'hold',
      cause: state.pressureCause,
      unknown: true,
    };
  })() : (() => {
const pressureCapBps = Math.min(userMaxBitrateBps!, lastAcknowledgedMaxBitrateBps!);
return (stepOutcome === 'unknown-missing-sample' || !sample) ? (() => {
    const state = clearRemoteWindowVideoObservationWindow(previous);
    return {
      state,
      profile: buildDecisionProfile(previous.level, previous.pressureCause, pressureCapBps),
      reason: 'hold',
      cause: state.pressureCause,
      unknown: true,
    };
  })() : (stepOutcome === 'downgrade-tier'
    || stepOutcome === 'hold-under-pressure'
    || stepOutcome === 'baseline-under-pressure') ? (() => {
    const didDowngrade = stepOutcome === 'downgrade-tier';
    const maxLevel = (options.workspaceProfile?.preference ?? options.preference) === 'smooth' ? 8 : 4;
    const level = didDowngrade
      ? (Math.min(maxLevel, Math.max(1, previous.level + 1)) as RemoteWindowVideoDegradationLevel)
      : previous.level;
    const state: RemoteWindowVideoAdaptiveState = {
      pressureCause: pressure.cause,
      level,
      consecutivePressureSamples: didDowngrade ? 0 : consecutivePressureSamples,
      stableSinceMs: null,
      lastAdjustmentAtMs: didDowngrade ? sample.sampledAtMs : previous.lastAdjustmentAtMs,
      lastSample: sample,
      baselineRttMs: nextBaselineRttMs,
    };
    return {
      state,
      profile: buildDecisionProfile(state.level, state.pressureCause, pressureCapBps),
      reason:
        stepOutcome === 'downgrade-tier'
          ? 'downgrade'
          : stepOutcome === 'hold-under-pressure'
            ? 'hold'
            : 'baseline',
      cause: state.pressureCause,
      unknown: false,
    };
  })() : (stepOutcome === 'unknown-unestablished-metrics') ? (() => {
    const state = {
      ...clearRemoteWindowVideoObservationWindow(previous),
      baselineRttMs: nextBaselineRttMs,
    };
    return {
      state,
      profile: buildDecisionProfile(previous.level, previous.pressureCause, pressureCapBps),
      reason: 'hold',
      cause: state.pressureCause,
      unknown: true,
    };
  })() : (stepOutcome === 'steady-baseline') ? (() => {
    const state = {
      ...createRemoteWindowVideoAdaptiveState(),
      lastSample: sample,
      baselineRttMs: nextBaselineRttMs,
    };
    return {
      state,
      profile: buildDecisionProfile(0, 'none', pressureCapBps),
      reason: 'baseline',
      cause: 'none',
      unknown: false,
    };
  })() : (stepOutcome === 'restore-tier') ? (() => {
    const level = Math.max(0, previous.level - 1) as 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7;
    const state: RemoteWindowVideoAdaptiveState = {
      pressureCause: level === 0 ? 'none' : previous.pressureCause,
      level,
      consecutivePressureSamples: 0,
      stableSinceMs: level === 0 ? null : sample.sampledAtMs,
      lastAdjustmentAtMs: sample.sampledAtMs,
      lastSample: sample,
      baselineRttMs: nextBaselineRttMs,
    };
    return {
      state,
      profile: buildDecisionProfile(state.level, state.pressureCause, userMaxBitrateBps!),
      reason: 'restore',
      cause: state.pressureCause,
      unknown: false,
    };
  })() : (() => {
const state: RemoteWindowVideoAdaptiveState = {
    ...previous,
    consecutivePressureSamples: 0,
    stableSinceMs,
    lastSample: sample,
    baselineRttMs: nextBaselineRttMs,
  };
return {
    state,
    profile: buildDecisionProfile(state.level, state.pressureCause, pressureCapBps),
    reason: 'hold',
    cause: state.pressureCause,
    unknown: false,
  };
})();
})();
}

export function resolveInitialRemoteWindowVideoProfile(
  preference: RemoteWindowVideoPreference,
  network: RemoteWindowNetworkQualityInput | null | undefined,
  interactionActive = false,
  profileOptions: {
    workspace?: boolean;
    baseBitrateBps?: number;
    target?: RemoteWindowStreamTargetManifest;
    qualityTier?: RemoteWindowVideoQualityTier;
    resolutionScale?: RemoteWindowResolutionScale;
    budgetMultiplier?: RemoteWindowVideoBudgetMultiplier;
    maxBitrateCapBps?: number | null;
  } = {},
) {
  const tier = REMOTE_WINDOW_INITIAL_NETWORK_PROFILE_CHIPS.run(REMOTE_WINDOW_INITIAL_NETWORK_TIER_TABLE, network);
  return buildRemoteWindowVideoProfile(preference, {
    interactionActive,
    ...(tier.level > 0 ? { cause: tier.cause, level: tier.level } : {}),
    ...profileOptions,
  });
}

export function readRemoteWindowVideoPreferenceGlobalDefault(
  storage: BrowserStorageLike | null | undefined = resolveDefaultBrowserStorage(),
): RemoteWindowVideoPreference | null {
return (!storage) ? (() => {
    return null;
  })() : (() => {
try {
    const current = storage.getItem(REMOTE_WINDOW_VIDEO_PREFERENCE_GLOBAL_STORAGE_KEY);
    for (let __policyOnce1 = (isRemoteWindowVideoPreference(current)) ? 1 : 0; __policyOnce1-- > 0;) {
      return current as RemoteWindowVideoPreference;
    }
    const migrated = migrateLegacyBitratePreset(
      storage.getItem(REMOTE_WINDOW_VIDEO_BITRATE_GLOBAL_STORAGE_KEY),
    );
    ((migrated) ? (() => {
      storage.setItem(REMOTE_WINDOW_VIDEO_PREFERENCE_GLOBAL_STORAGE_KEY, migrated);
    })() : undefined);
    return migrated;
  } catch {
    return null;
  }
})();
}

export function writeRemoteWindowVideoPreferenceGlobalDefault(
  preference: RemoteWindowVideoPreference,
  storage: BrowserStorageLike | null | undefined = resolveDefaultBrowserStorage(),
) {
return (!storage || !isRemoteWindowVideoPreference(preference)) ? (() => {
    return false;
  })() : (() => {
storage.setItem(REMOTE_WINDOW_VIDEO_PREFERENCE_GLOBAL_STORAGE_KEY, preference);
return true;
})();
}

export function writeRemoteWindowVideoPreference(
  target: RemoteWindowStreamTargetManifest,
  preference: RemoteWindowVideoPreference,
  storage: BrowserStorageLike | null | undefined = resolveDefaultBrowserStorage(),
) {
return (!isRemoteWindowVideoPreference(preference)) ? (() => {
    return false;
  })() : (() => {
const snapshot = readPreferenceStorage(storage);
snapshot.byTarget[resolveRemoteWindowVideoTargetKey(target)] = preference;
snapshot.byResolution[resolveRemoteWindowVideoResolutionKey(target)] = preference;
return writePreferenceStorage(storage, snapshot);
})();
}

export function readRemoteWindowVideoPreference(
  target: RemoteWindowStreamTargetManifest,
  storage: BrowserStorageLike | null | undefined = resolveDefaultBrowserStorage(),
): RemoteWindowVideoPreference {
const targetKey = resolveRemoteWindowVideoTargetKey(target);
const resolutionKey = resolveRemoteWindowVideoResolutionKey(target);
const snapshot = readPreferenceStorage(storage);
const current =
    snapshot.byTarget[targetKey]
    || snapshot.byResolution[resolutionKey]
    || readRemoteWindowVideoPreferenceGlobalDefault(storage);
return (current) ? (() => {
    return current;
  })() : (() => {
const legacy = readLegacyPreferenceStorage(storage);
const migrated =
    legacy.byTarget[targetKey]
    || legacy.byResolution[resolutionKey]
    || migrateLegacyBitratePreset(storage?.getItem(REMOTE_WINDOW_VIDEO_BITRATE_GLOBAL_STORAGE_KEY));
return (migrated) ? (() => {
    writeRemoteWindowVideoPreference(target, migrated, storage);
    return migrated;
  })() : (() => {
return resolveDefaultRemoteWindowVideoPreference(target);
})();
})();
}

export interface RemoteWindowVideoQualitySettings {
  preference: RemoteWindowVideoPreference;
  maxBitrateCapMbps: number | null;
  maxFrameRateFps: RemoteWindowQualityMaxFrameRate;
}

export function readRemoteWindowMaxFrameRateStored(
  storage: BrowserStorageLike | null | undefined = resolveDefaultBrowserStorage(),
): RemoteWindowQualityMaxFrameRate {
return (!storage) ? (() => {
    return 60 as RemoteWindowQualityMaxFrameRate;
  })() : (() => {
const parsed = Number(storage.getItem(REMOTE_WINDOW_QUALITY_MAX_FRAME_RATE_STORAGE_KEY));
return (REMOTE_WINDOW_QUALITY_FRAME_RATE_OPTIONS as readonly number[]).includes(parsed)
    ? (parsed as RemoteWindowQualityMaxFrameRate)
    : 60 as RemoteWindowQualityMaxFrameRate;
})();
}

function writeRemoteWindowMaxFrameRateStored(
  frameRate: RemoteWindowQualityMaxFrameRate,
  storage: BrowserStorageLike | null | undefined,
) {
return (!storage) ? (() => {
    return;
  })() : (!(REMOTE_WINDOW_QUALITY_FRAME_RATE_OPTIONS as readonly number[]).includes(frameRate)) ? (() => {
    return;
  })() : (() => {
storage.setItem(REMOTE_WINDOW_QUALITY_MAX_FRAME_RATE_STORAGE_KEY, String(frameRate));
})();
}

export function writeRemoteWindowVideoQualitySettings(
  target: RemoteWindowStreamTargetManifest,
  settings: {
    preference: RemoteWindowVideoPreference;
    maxBitrateCapMbps: number | null;
    maxFrameRateFps: RemoteWindowQualityMaxFrameRate;
  },
  storage: BrowserStorageLike | null | undefined = resolveDefaultBrowserStorage(),
): boolean {
return (!storage || !isRemoteWindowVideoPreference(settings.preference)) ? (() => {
    return false;
  })() : (!(REMOTE_WINDOW_QUALITY_FRAME_RATE_OPTIONS as readonly number[]).includes(
      settings.maxFrameRateFps,
    )) ? (() => {
    return false;
  })() : (settings.maxBitrateCapMbps !== null
    && resolveRemoteWindowVideoCapBps(settings.maxBitrateCapMbps) === null) ? (() => {
    return false;
  })() : (!writeRemoteWindowVideoPreference(target, settings.preference, storage)) ? (() => {
    return false;
  })() : (() => {
const targetKey = resolveRemoteWindowVideoTargetKey(target);
const resolutionKey = resolveRemoteWindowVideoResolutionKey(target);
const capStorage = readCapStorage(storage);
((settings.maxBitrateCapMbps === null) ? (() => {
    delete capStorage.byTarget[targetKey];
    delete capStorage.byResolution[resolutionKey];
  })() : (() => {
    capStorage.byTarget[targetKey] = settings.maxBitrateCapMbps;
    capStorage.byResolution[resolutionKey] = settings.maxBitrateCapMbps;
  })());
writeCapStorage(storage, capStorage);
writeRemoteWindowMaxFrameRateStored(settings.maxFrameRateFps, storage);
return true;
})();
}

export function readRemoteWindowVideoQualitySettings(
  target: RemoteWindowStreamTargetManifest,
  storage: BrowserStorageLike | null | undefined = resolveDefaultBrowserStorage(),
): RemoteWindowVideoQualitySettings {
const preference = readRemoteWindowVideoPreference(target, storage);
const maxFrameRateFps = readRemoteWindowMaxFrameRateStored(storage);
const targetKey = resolveRemoteWindowVideoTargetKey(target);
const resolutionKey = resolveRemoteWindowVideoResolutionKey(target);
const capStorage = readCapStorage(storage);
const directCap = capStorage.byTarget[targetKey] ?? capStorage.byResolution[resolutionKey];
return (typeof directCap === 'number') ? (() => {
    return { preference, maxBitrateCapMbps: directCap, maxFrameRateFps };
  })() : (() => {
const legacyMultiplier = resolveLegacyMultiplier(
    storage?.getItem(REMOTE_WINDOW_QUALITY_BITRATE_MULTIPLIER_STORAGE_KEY),
  );
return (legacyMultiplier === null) ? (() => {
    return { preference, maxBitrateCapMbps: null, maxFrameRateFps };
  })() : (() => {
const migratedMbps = migrateLegacyMultiplierToMbps(preference, legacyMultiplier);
((writeRemoteWindowVideoQualitySettings(
      target,
      {
        preference,
        maxBitrateCapMbps: migratedMbps,
        maxFrameRateFps,
      },
      storage,
    )) ? (() => {
    storage?.removeItem(REMOTE_WINDOW_QUALITY_BITRATE_MULTIPLIER_STORAGE_KEY);
  })() : undefined);
return { preference, maxBitrateCapMbps: migratedMbps, maxFrameRateFps };
})();
})();
}
