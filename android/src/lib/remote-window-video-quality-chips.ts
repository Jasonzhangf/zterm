// @policy-table
import {
  evalNetworkWasm,
  type RemoteAudioRtpSummary,
} from '@zterm/shared';
import { makeV3Chip } from '@zterm/shared/chips/v3-chip-wasm';
import {
  REMOTE_WINDOW_INITIAL_NETWORK_TIER_TABLE,
  REMOTE_WINDOW_VIDEO_ADAPTIVE_STEP_TABLE,
  REMOTE_WINDOW_VIDEO_PRESSURE_TABLE,
  REMOTE_WINDOW_ZOOM_CAPTURE_TABLE,
} from './remote-window-video-quality-chips.tables.generated';
import type {
  RemoteWindowStreamTargetManifest,
  RemoteWindowVideoPreference,
  RemoteWindowVideoProfile,
} from './types';

const evalVideoQuality = makeV3Chip<Record<string, unknown>, Record<string, unknown>>(
  'video_quality_eval',
);

function pickBool<T>(flag: boolean, whenTrue: T, whenFalse: T): T {
  const table: Record<'true' | 'false', T> = { true: whenTrue, false: whenFalse };
  return table[String(flag) as 'true' | 'false'];
}

function callBool<T>(flag: boolean, whenTrue: { (): T }, whenFalse: { (): T }): T {
  return pickBool(flag, whenTrue, whenFalse)();
}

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
  audio?: RemoteAudioRtpSummary | null;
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
  readonly resolveBitrateBps: {
    (
      baseBps: number,
      cause: RemoteWindowVideoPressureCause,
      pref: RemoteWindowVideoPreference,
    ): number;
  };
  readonly fps: number;
  readonly workspaceNetworkFps?: number;
  readonly resolutionScale: 1 | 0.9 | 0.8 | 0.7 | 0.6 | 0.5;
  readonly resolveFrameAgeMs: {
    (
      cause: RemoteWindowVideoPressureCause,
      pref: RemoteWindowVideoPreference,
    ): number;
  };
  readonly overviewCapBps: number;
  readonly clampOverviewToBase?: boolean;
  readonly overviewFps: number;
}

function ret600k(): number { return 600_000; }
function ret1500k(): number { return 1_500_000; }
function ret2200k(): number { return 2_200_000; }
function ret2500k(): number { return 2_500_000; }
function ret250(): number { return 250; }
function ret200(): number { return 200; }
function ret160(): number { return 160; }
function ret140(): number { return 140; }
function retBase(b: number): number { return b; }

function bitrateLatencyL2(_b: number, _c: RemoteWindowVideoPressureCause, p: RemoteWindowVideoPreference): number {
  return pickBool(p === 'smooth', 1_500_000, 4_000_000);
}
function bitrateQualityL2(_b: number, c: RemoteWindowVideoPressureCause): number {
  return pickBool(c === 'network', 4_000_000, 5_000_000);
}
function bitrateQualityL1(_b: number, c: RemoteWindowVideoPressureCause): number {
  return pickBool(c === 'network', 6_000_000, 7_000_000);
}
function frameAgeLatencyL2(_c: RemoteWindowVideoPressureCause, p: RemoteWindowVideoPreference): number {
  return pickBool(p === 'smooth', 120, 160);
}
function frameAgeLatencyL1(_c: RemoteWindowVideoPressureCause, p: RemoteWindowVideoPreference): number {
  return pickBool(p === 'smooth', 90, 140);
}
function frameAgeSmoothL1(c: RemoteWindowVideoPressureCause): number {
  return pickBool(c === 'network', 100, 90);
}

// @table:decisions id=remote_window_video_quality_chips.video_pressure_degradation_table module=remote_window_video_quality_chips object=RemoteWindowStream
export const VIDEO_PRESSURE_DEGRADATION_TABLE: readonly VideoDegradationRow[] = Object.freeze([
  // Latency-only rows
  { level: 8, latencyOnly: true, preference: 'smooth', resolveBitrateBps: ret600k, fps: 10, workspaceNetworkFps: 10, resolutionScale: 0.5, resolveFrameAgeMs: ret250, overviewCapBps: 80_000, clampOverviewToBase: true, overviewFps: 1 },
  { level: 7, latencyOnly: true, preference: 'smooth', resolveBitrateBps: ret600k, fps: 10, workspaceNetworkFps: 10, resolutionScale: 0.6, resolveFrameAgeMs: ret250, overviewCapBps: 80_000, clampOverviewToBase: true, overviewFps: 1 },
  { level: 6, latencyOnly: true, preference: 'smooth', resolveBitrateBps: ret600k, fps: 10, workspaceNetworkFps: 10, resolutionScale: 0.7, resolveFrameAgeMs: ret250, overviewCapBps: 80_000, clampOverviewToBase: true, overviewFps: 1 },
  { level: 5, latencyOnly: true, preference: 'smooth', resolveBitrateBps: ret600k, fps: 10, workspaceNetworkFps: 10, resolutionScale: 0.8, resolveFrameAgeMs: ret250, overviewCapBps: 80_000, clampOverviewToBase: true, overviewFps: 1 },
  { level: 4, latencyOnly: true, preference: 'smooth', resolveBitrateBps: ret600k, fps: 10, workspaceNetworkFps: 10, resolutionScale: 0.9, resolveFrameAgeMs: ret250, overviewCapBps: 80_000, clampOverviewToBase: true, overviewFps: 1 },
  { level: 4, latencyOnly: true, preference: 'quality', resolveBitrateBps: ret600k, fps: 10, workspaceNetworkFps: 10, resolutionScale: 1, resolveFrameAgeMs: ret250, overviewCapBps: 80_000, clampOverviewToBase: true, overviewFps: 1 },
  { level: 3, latencyOnly: true, preference: 'smooth', resolveBitrateBps: ret600k, fps: 10, workspaceNetworkFps: 10, resolutionScale: 1, resolveFrameAgeMs: ret200, overviewCapBps: 100_000, clampOverviewToBase: true, overviewFps: 1 },
  { level: 3, latencyOnly: true, preference: 'quality', resolveBitrateBps: ret1500k, fps: 10, workspaceNetworkFps: 10, resolutionScale: 1, resolveFrameAgeMs: ret200, overviewCapBps: 100_000, clampOverviewToBase: true, overviewFps: 1 },
  { level: 2, latencyOnly: true, resolveBitrateBps: bitrateLatencyL2, fps: 15, workspaceNetworkFps: 15, resolutionScale: 1, resolveFrameAgeMs: frameAgeLatencyL2, overviewCapBps: 120_000, clampOverviewToBase: true, overviewFps: 1 },
  { level: 1, latencyOnly: true, resolveBitrateBps: retBase, fps: 30, workspaceNetworkFps: 30, resolutionScale: 1, resolveFrameAgeMs: frameAgeLatencyL1, overviewCapBps: 150_000, clampOverviewToBase: true, overviewFps: 1 },
  // Network/general pressure rows
  { level: 8, preference: 'smooth', resolveBitrateBps: ret600k, fps: 10, workspaceNetworkFps: 10, resolutionScale: 0.5, resolveFrameAgeMs: ret250, overviewCapBps: 80_000, overviewFps: 1 },
  { level: 7, preference: 'smooth', resolveBitrateBps: ret600k, fps: 10, workspaceNetworkFps: 10, resolutionScale: 0.6, resolveFrameAgeMs: ret250, overviewCapBps: 80_000, overviewFps: 1 },
  { level: 6, preference: 'smooth', resolveBitrateBps: ret600k, fps: 10, workspaceNetworkFps: 10, resolutionScale: 0.7, resolveFrameAgeMs: ret250, overviewCapBps: 80_000, overviewFps: 1 },
  { level: 5, preference: 'smooth', resolveBitrateBps: ret600k, fps: 10, workspaceNetworkFps: 10, resolutionScale: 0.8, resolveFrameAgeMs: ret250, overviewCapBps: 80_000, overviewFps: 1 },
  { level: 4, preference: 'smooth', resolveBitrateBps: ret600k, fps: 10, workspaceNetworkFps: 10, resolutionScale: 0.9, resolveFrameAgeMs: ret250, overviewCapBps: 80_000, overviewFps: 1 },
  { level: 4, preference: 'quality', resolveBitrateBps: ret600k, fps: 10, workspaceNetworkFps: 10, resolutionScale: 1, resolveFrameAgeMs: ret250, overviewCapBps: 80_000, overviewFps: 1 },
  { level: 3, preference: 'smooth', resolveBitrateBps: ret600k, fps: 10, workspaceNetworkFps: 10, resolutionScale: 1, resolveFrameAgeMs: ret200, overviewCapBps: 100_000, overviewFps: 1 },
  { level: 3, preference: 'quality', resolveBitrateBps: ret2200k, fps: 10, workspaceNetworkFps: 10, resolutionScale: 1, resolveFrameAgeMs: ret200, overviewCapBps: 100_000, overviewFps: 1 },
  { level: 2, preference: 'smooth', resolveBitrateBps: ret1500k, fps: 15, workspaceNetworkFps: 15, resolutionScale: 1, resolveFrameAgeMs: ret160, overviewCapBps: 120_000, overviewFps: 1 },
  { level: 1, preference: 'smooth', resolveBitrateBps: ret2500k, fps: 30, workspaceNetworkFps: 30, resolutionScale: 1, resolveFrameAgeMs: frameAgeSmoothL1, overviewCapBps: 150_000, overviewFps: 1 },
  { level: 2, preference: 'quality', resolveBitrateBps: bitrateQualityL2, fps: 15, workspaceNetworkFps: 15, resolutionScale: 1, resolveFrameAgeMs: ret160, overviewCapBps: 150_000, overviewFps: 1 },
  { level: 1, preference: 'quality', resolveBitrateBps: bitrateQualityL1, fps: 30, workspaceNetworkFps: 30, resolutionScale: 1, resolveFrameAgeMs: ret140, overviewCapBps: 200_000, overviewFps: 2 },
]);

export function finiteNumber(value: number | null | undefined): number | null {
  return pickBool(typeof value === 'number' && Number.isFinite(value), value as number, null);
}

export function finitePositiveNumber(value: number | null | undefined): number | null {
  const parsed = finiteNumber(value);
  return pickBool(parsed !== null && parsed > 0, parsed, null);
}

export function applyRemoteWindowVideoTotalCap(
  profile: RemoteWindowVideoProfile,
  capBps: number,
): RemoteWindowVideoProfile {
  const res = evalVideoQuality({
    op: 'apply-total-cap',
    maxBitrateBps: profile.maxBitrateBps,
    overviewMaxBitrateBps: profile.overviewMaxBitrateBps,
    capBps,
  });
  return {
    ...profile,
    maxBitrateBps: res.maxBitrateBps as number,
    overviewMaxBitrateBps: res.overviewMaxBitrateBps as number,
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
    return evalNetworkWasm<{ table: typeof REMOTE_WINDOW_ZOOM_CAPTURE_COLD_SLOT; input: ZoomCaptureFactorChipInput }, ZoomCaptureFactorChipOutput>('android_terminal_remote_window_video_quality_zoom_capture', { table, input });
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
    return evalNetworkWasm<{ table: typeof REMOTE_WINDOW_VIDEO_PRESSURE_COLD_SLOT; input: VideoPressureClassifyInput }, VideoPressureClassifyOutput>('android_terminal_remote_window_video_quality_pressure_classify', { table, input });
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
    return evalNetworkWasm<{ table: typeof REMOTE_WINDOW_VIDEO_ADAPTIVE_STEP_TABLE; input: VideoAdaptiveStepChipInput }, VideoAdaptiveStepOutcome>('android_terminal_remote_window_video_quality_adaptive_step', { table, input });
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

export interface InitialNetworkProfileChipOutput {
  readonly cause: 'none' | 'network' | 'latency';
  readonly level: 0 | 1 | 2;
}

export const REMOTE_WINDOW_INITIAL_NETWORK_PROFILE_CHIPS: WasmTerminalChip<typeof REMOTE_WINDOW_INITIAL_NETWORK_TIER_TABLE, RemoteWindowNetworkQualityInput | null | undefined, InitialNetworkProfileChipOutput> = {
  run(table, input) {
    return evalNetworkWasm<{ table: typeof REMOTE_WINDOW_INITIAL_NETWORK_TIER_TABLE; input: RemoteWindowNetworkQualityInput | null | undefined }, InitialNetworkProfileChipOutput>('android_terminal_remote_window_video_quality_initial_network', { table, input });
  },
};

// ---------------------------------------------------------------------------
// Storage Migration & Target Geometry Helpers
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

function asOptionalString(value: unknown): string | null {
  return pickBool(typeof value === 'string', value as string, null);
}

export function isRemoteWindowVideoPreference(
  value: unknown,
): value is RemoteWindowVideoPreference {
  return Boolean(evalVideoQuality({ op: 'is-valid-preference', raw: asOptionalString(value) }).valid);
}

export function migrateLegacyBitratePreset(value: unknown): RemoteWindowVideoPreference | null {
  const pref = evalVideoQuality({ op: 'migrate-legacy-preset', raw: asOptionalString(value) }).preference;
  return (pref as RemoteWindowVideoPreference | null | undefined) ?? null;
}

function collectRecordEntries<T>(
  raw: Record<string, unknown> | undefined,
  decode: { (value: unknown): T | null },
): Record<string, T> {
  const entries = Object.entries(raw || {});
  const out: Record<string, T> = {};
  function step(index: number): Record<string, T> {
    return callBool(
      index >= entries.length,
      function done() { return out; },
      function next() {
        const pair = entries[index]!;
        const decoded = decode(pair[1]);
        callBool(
          decoded !== null,
          function keep() { out[pair[0]] = decoded as T; },
          function skip() {},
        );
        return step(index + 1);
      },
    );
  }
  return step(0);
}

function readJsonFromStorage<T>(
  storage: BrowserStorageLike | null | undefined,
  key: string,
  parse: { (raw: string): T },
  empty: { (): T },
): T {
  try {
    const raw = callBool(
      Boolean(storage),
      function read() { return storage!.getItem(key); },
      function missing() { return null; },
    );
    return callBool(
      Boolean(raw),
      function parseRaw() { return parse(raw as string); },
      empty,
    );
  } catch {
    return empty();
  }
}

function writeJsonToStorage(
  storage: BrowserStorageLike | null | undefined,
  key: string,
  value: unknown,
): boolean {
  storage?.setItem(key, JSON.stringify(value));
  return Boolean(storage);
}

function decodePreference(value: unknown): RemoteWindowVideoPreference | null {
  return pickBool(isRemoteWindowVideoPreference(value), value as RemoteWindowVideoPreference, null);
}

function emptyPreferenceStorage(): RemoteWindowVideoPreferenceStorage {
  return { version: 2, byTarget: {}, byResolution: {} };
}

function parseVersionedStorage<V extends number, T>(
  raw: string,
  version: V,
  decode: { (value: unknown): T | null },
): { version: V; byTarget: Record<string, T>; byResolution: Record<string, T> } {
  const parsed = JSON.parse(raw) as {
    byTarget?: Record<string, unknown>;
    byResolution?: Record<string, unknown>;
  };
  return {
    version,
    byTarget: collectRecordEntries(parsed.byTarget, decode),
    byResolution: collectRecordEntries(parsed.byResolution, decode),
  };
}

function parsePreferenceStorage(raw: string): RemoteWindowVideoPreferenceStorage {
  return parseVersionedStorage(raw, 2, decodePreference);
}

export function readPreferenceStorage(
  storage: BrowserStorageLike | null | undefined,
): RemoteWindowVideoPreferenceStorage {
  return readJsonFromStorage(
    storage,
    REMOTE_WINDOW_VIDEO_PREFERENCE_STORAGE_KEY,
    parsePreferenceStorage,
    emptyPreferenceStorage,
  );
}

function emptyLegacyPreferenceStorage(): Pick<RemoteWindowVideoPreferenceStorage, 'byTarget' | 'byResolution'> {
  return { byTarget: {}, byResolution: {} };
}

function parseLegacyPreferenceStorage(raw: string): Pick<RemoteWindowVideoPreferenceStorage, 'byTarget' | 'byResolution'> {
  const parsed = JSON.parse(raw) as {
    byTarget?: Record<string, unknown>;
    byResolution?: Record<string, unknown>;
  };
  return {
    byTarget: collectRecordEntries(parsed.byTarget, migrateLegacyBitratePreset),
    byResolution: collectRecordEntries(parsed.byResolution, migrateLegacyBitratePreset),
  };
}

export function readLegacyPreferenceStorage(
  storage: BrowserStorageLike | null | undefined,
): Pick<RemoteWindowVideoPreferenceStorage, 'byTarget' | 'byResolution'> {
  return readJsonFromStorage(
    storage,
    REMOTE_WINDOW_VIDEO_BITRATE_STORAGE_KEY,
    parseLegacyPreferenceStorage,
    emptyLegacyPreferenceStorage,
  );
}

export function writePreferenceStorage(
  storage: BrowserStorageLike | null | undefined,
  value: RemoteWindowVideoPreferenceStorage,
): boolean {
  return writeJsonToStorage(storage, REMOTE_WINDOW_VIDEO_PREFERENCE_STORAGE_KEY, value);
}

function toFiniteOrNaN(raw: unknown): number {
  const parsed = pickBool(typeof raw === 'number', raw as number, Number(raw));
  return pickBool(Number.isFinite(parsed), parsed, -1);
}

function evalNumericQualityOp(
  op: 'resolve-cap-bps' | 'resolve-legacy-multiplier',
  field: 'mbps' | 'value',
  resultField: 'capBps' | 'multiplier',
  raw: unknown,
): number | null {
  const res = evalVideoQuality({ op, [field]: toFiniteOrNaN(raw) });
  return (res[resultField] as number | null | undefined) ?? null;
}

export function resolveRemoteWindowVideoCapBps(mbps: unknown): number | null {
  return evalNumericQualityOp('resolve-cap-bps', 'mbps', 'capBps', mbps);
}

export function resolveLegacyMultiplier(value: unknown): RemoteWindowVideoBudgetMultiplier | null {
  return evalNumericQualityOp('resolve-legacy-multiplier', 'value', 'multiplier', value) as RemoteWindowVideoBudgetMultiplier | null;
}

export function migrateLegacyMultiplierToMbps(
  preference: RemoteWindowVideoPreference,
  multiplier: RemoteWindowVideoBudgetMultiplier,
): number {
  return evalVideoQuality({
    op: 'migrate-legacy-multiplier-to-mbps',
    preference,
    multiplier,
  }).mbps as number;
}

function decodeCapMbps(value: unknown): number | null {
  const bps = resolveRemoteWindowVideoCapBps(value);
  return callBool(
    bps !== null,
    function toMbps() { return (bps as number) / 1_000_000; },
    function skip() { return null; },
  );
}

function emptyCapStorage(): RemoteWindowVideoCapStorage {
  return { version: 1, byTarget: {}, byResolution: {} };
}

function parseCapStorage(raw: string): RemoteWindowVideoCapStorage {
  return parseVersionedStorage(raw, 1, decodeCapMbps);
}

export function readCapStorage(
  storage: BrowserStorageLike | null | undefined,
): RemoteWindowVideoCapStorage {
  return readJsonFromStorage(
    storage,
    REMOTE_WINDOW_VIDEO_CAP_STORAGE_KEY,
    parseCapStorage,
    emptyCapStorage,
  );
}

export function writeCapStorage(
  storage: BrowserStorageLike | null | undefined,
  value: RemoteWindowVideoCapStorage,
): boolean {
  return writeJsonToStorage(storage, REMOTE_WINDOW_VIDEO_CAP_STORAGE_KEY, value);
}

export function getRemoteWindowSourceRect(target: RemoteWindowStreamTargetManifest) {
  return target.videoTarget.cropRectTopLeftPx || target.videoTarget.windowBoundsTopLeftPx;
}

interface WasmTerminalChip<TTable, THotInput, TOutput> {
  run(table: TTable, input: THotInput): TOutput;
}

export {
  REMOTE_WINDOW_INITIAL_NETWORK_TIER_TABLE,
  REMOTE_WINDOW_VIDEO_ADAPTIVE_STEP_TABLE,
  REMOTE_WINDOW_VIDEO_PRESSURE_TABLE,
  REMOTE_WINDOW_ZOOM_CAPTURE_TABLE,
};
