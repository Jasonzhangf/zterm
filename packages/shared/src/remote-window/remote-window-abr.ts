/**
 * Pure cross-platform remote-window ABR, baseline-relative RTT congestion,
 * dynamic GOP, and preferred video codec ordering operators.
 *
 * Single owner consumed by Mac, Android, and future desktop/mobile clients
 * (Windows, Web, iPad) so congestion control and codec ranking never diverge.
 */

import { decideRow } from '../fsm/table-engine';
import { l0TableDecide } from '../operators/l0-primitives';
import {
  ABR_AUTO_ROUTE_SWITCH_CHIPS,
  ABR_AUTO_ROUTE_SWITCH_COLD_SLOT,
  ABR_LOSS_ATTRIBUTION_CHIPS,
  ABR_LOSS_ATTRIBUTION_COLD_SLOT,
  ABR_SMOOTH_BITRATE_SCALE_CHIPS,
  ABR_SMOOTH_BITRATE_SCALE_TABLE,
  ABR_STEP_PHASE_ACTION_CHIPS,
  ABR_STEP_PHASE_ACTION_COLD_SLOT,
  CLIENT_CODEC_NEGOTIATION_CHIPS,
  CLIENT_CODEC_NEGOTIATION_TABLE,
  type AbrLossDiagnosisTemplate,
  type ClientCodecNegotiationOutput,
} from './remote-window-abr-chips';

export const REMOTE_WINDOW_ABR_FPS_LADDER = [10, 15, 18, 24, 30, 45, 60, 75, 90, 120, 144] as const;
export const GAME_MODE_ABR_FPS_LADDER = [10, 15, 18, 24, 30, 45, 60, 75, 90, 120, 144] as const;
export const REMOTE_WINDOW_ABR_GOP_LADDER = [6, 10, 15, 20] as const;
export const REMOTE_WINDOW_SLOW_START_BITRATE_CAP_BPS = 3_000_000;
export type RemoteWindowAbrPreference = 'smooth' | 'balanced' | 'quality';

export type RemoteWindowResolutionMode = 'native' | '2160p' | '1080p' | '720p' | 'half';

export const RESOLUTION_MODE_SHORT_EDGE_TABLE = Object.freeze({
  '2160p': 2160,
  '1080p': 1080,
  '720p': 720,
} as const);

function scaleToShortEdge(
  nativeW: number,
  nativeH: number,
  targetShortEdge: number,
  alignEven: (v: number) => number,
): { width: number; height: number } {
  const shortEdge = Math.min(nativeW, nativeH);
  if (shortEdge <= targetShortEdge) {
    return { width: alignEven(nativeW), height: alignEven(nativeH) };
  }
  const scale = targetShortEdge / shortEdge;
  return {
    width: alignEven(Math.floor(nativeW * scale)),
    height: alignEven(Math.floor(nativeH * scale)),
  };
}

type ResolutionModeRule = {
  readonly mode: RemoteWindowResolutionMode;
  readonly resolve: (
    nativeW: number,
    nativeH: number,
    alignEven: (v: number) => number,
  ) => { width: number; height: number };
};

// @table:decisions object=RemoteWindowStream module=remote_window_abr
export const RESOLUTION_MODE_RULES: readonly ResolutionModeRule[] = Object.freeze([
  {
    mode: 'native',
    resolve: (nativeW, nativeH, alignEven) => ({ width: alignEven(nativeW), height: alignEven(nativeH) }),
  },
  {
    mode: 'half',
    resolve: (nativeW, nativeH, alignEven) => ({
      width: alignEven(Math.round(nativeW / 2)),
      height: alignEven(Math.round(nativeH / 2)),
    }),
  },
  {
    mode: '2160p',
    resolve: (nativeW, nativeH, alignEven) => scaleToShortEdge(nativeW, nativeH, RESOLUTION_MODE_SHORT_EDGE_TABLE['2160p'], alignEven),
  },
  {
    mode: '1080p',
    resolve: (nativeW, nativeH, alignEven) => scaleToShortEdge(nativeW, nativeH, RESOLUTION_MODE_SHORT_EDGE_TABLE['1080p'], alignEven),
  },
  {
    mode: '720p',
    resolve: (nativeW, nativeH, alignEven) => scaleToShortEdge(nativeW, nativeH, RESOLUTION_MODE_SHORT_EDGE_TABLE['720p'], alignEven),
  },
]);

export function resolveRemoteWindowResolutionDimensions(
  source: { width: number; height: number },
  mode: RemoteWindowResolutionMode,
): { width: number; height: number } {
  const nativeW = Math.max(2, Math.floor(source.width));
  const nativeH = Math.max(2, Math.floor(source.height));
  const alignEven = (v: number) => Math.max(2, Math.floor(v / 2) * 2);
  return l0TableDecide(RESOLUTION_MODE_RULES, { mode }).resolve(nativeW, nativeH, alignEven);
}

export type RemoteWindowResolutionPreset = 'balanced' | 'sharp' | 'smooth';

type StreamResolutionPriorityRow = {
  readonly resolutionLocked: boolean;
  readonly qualityPreset: RemoteWindowResolutionPreset | '*';
  readonly resolve: (
    source: { width: number; height: number },
    mode: RemoteWindowResolutionMode,
  ) => { width: number; height: number };
};

// Priority table: explicit resolution lock ALWAYS takes precedence over quality preset.
// @table:decisions object=RemoteWindowStream module=remote_window_abr
export const REMOTE_WINDOW_STREAM_RESOLUTION_PRIORITY_RULES: readonly StreamResolutionPriorityRow[] = Object.freeze([
  {
    resolutionLocked: true,
    qualityPreset: '*',
    resolve: (source, mode) => resolveRemoteWindowResolutionDimensions(source, mode),
  },
  {
    resolutionLocked: false,
    qualityPreset: 'smooth',
    resolve: (source) => {
      const w = Math.max(2, Math.floor(source.width));
      const h = Math.max(2, Math.floor(source.height));
      const alignEven = (v: number) => Math.max(2, Math.floor(v / 2) * 2);
      if (w <= 1920 && h <= 1080) {
        return { width: alignEven(w), height: alignEven(h) };
      }
      const down = Math.min(1920 / w, 1080 / h);
      return {
        width: Math.max(320, alignEven(Math.round(w * down))),
        height: Math.max(240, alignEven(Math.round(h * down))),
      };
    },
  },
  {
    resolutionLocked: false,
    qualityPreset: 'sharp',
    resolve: (source) => resolveRemoteWindowResolutionDimensions(source, 'native'),
  },
  {
    resolutionLocked: false,
    qualityPreset: 'balanced',
    resolve: (source) => resolveRemoteWindowResolutionDimensions(source, 'native'),
  },
]);

export function resolveRemoteWindowStreamResolution(params: {
  sourceSize: { width: number; height: number };
  qualityPreset: RemoteWindowResolutionPreset;
  resolutionMode: RemoteWindowResolutionMode;
}): { width: number; height: number } {
  const locked = params.resolutionMode !== 'native';
  const row = decideRow(REMOTE_WINDOW_STREAM_RESOLUTION_PRIORITY_RULES, (rule) => (
    rule.resolutionLocked === locked
    && (rule.qualityPreset === '*' || rule.qualityPreset === params.qualityPreset)
  ));
  return row.resolve(params.sourceSize, params.resolutionMode);
}

export type RemoteWindowProfileApplyAction = 'restart-stream' | 'update-quality-in-place';

type ProfileApplyRule = {
  readonly streamShapeChanged: boolean;
  readonly action: RemoteWindowProfileApplyAction;
};

// @table:decisions object=RemoteWindowProfileApplyPolicy module=remote_window_abr
export const REMOTE_WINDOW_PROFILE_APPLY_RULES: readonly ProfileApplyRule[] = Object.freeze([
  { streamShapeChanged: true, action: 'restart-stream' },
  { streamShapeChanged: false, action: 'update-quality-in-place' },
]);

export function decideRemoteWindowProfileApplyAction(
  prev: {
    preferredCodec?: string | null;
    maxCaptureWidth: number;
    maxCaptureHeight: number;
    preference?: string | null;
  },
  next: {
    preferredCodec?: string | null;
    maxCaptureWidth: number;
    maxCaptureHeight: number;
    preference?: string | null;
  },
): RemoteWindowProfileApplyAction {
  const streamShapeChanged =
    prev.preferredCodec !== next.preferredCodec
    || prev.maxCaptureWidth !== next.maxCaptureWidth
    || prev.maxCaptureHeight !== next.maxCaptureHeight
    || prev.preference !== next.preference;
  return l0TableDecide(REMOTE_WINDOW_PROFILE_APPLY_RULES, { streamShapeChanged }).action;
}

/**
 * Lock WebRTC RTCRtpSender degradationPreference to `maintain-resolution` so
 * normal bandwidth fluctuations adapt FPS/bitrate instead of silently shrinking
 * the user's selected capture resolution.
 */
export async function applyRemoteWindowSenderDegradationPreference(
  sender: RTCRtpSender | null | undefined,
  preference: 'maintain-resolution' | 'maintain-framerate' | 'balanced' = 'maintain-resolution',
): Promise<boolean> {
  if (!sender || typeof sender.getParameters !== 'function' || typeof sender.setParameters !== 'function') {
    return false;
  }
  try {
    const params = sender.getParameters() as RTCRtpSendParameters & {
      degradationPreference?: 'maintain-resolution' | 'maintain-framerate' | 'balanced';
    };
    if (params.degradationPreference === preference) {
      return true;
    }
    params.degradationPreference = preference;
    await sender.setParameters(params);
    return true;
  } catch {
    return false;
  }
}

export function applyBitrateToResolution(
  baseWidth: number,
  baseHeight: number,
  bitrateBps: number,
  preference: RemoteWindowAbrPreference = 'balanced',
  options?: { atFinalStage?: boolean; currentScale?: number },
): { width: number; height: number; scale: number } {
  const safeW = Math.max(320, Math.round(baseWidth));
  const safeH = Math.max(240, Math.round(baseHeight));
  const { scale, downscaleClamp } = ABR_SMOOTH_BITRATE_SCALE_CHIPS.run(
    ABR_SMOOTH_BITRATE_SCALE_TABLE,
    {
      preference,
      bitrateBps,
      atFinalStage: options?.atFinalStage,
      currentScale: options?.currentScale,
    },
  );
  if (!downscaleClamp) {
    return { width: safeW & ~1, height: safeH & ~1, scale };
  }
  const w = Math.max(Math.min(safeW, 1280), Math.round(safeW * scale)) & ~1;
  const h = Math.max(Math.min(safeH, 720), Math.round(safeH * scale)) & ~1;
  return { width: w, height: h, scale };
}

export function resolveAutoRouteRecommendation(params: {
  routePolicy: string;
  lossAttribution: RemoteWindowLossAttribution;
  rttMs: number | null;
  baselineRttMs: number | null;
  pathLabel: string | null;
  routeDegradedStreak: number;
  alreadyOverridden: boolean;
  probes: ReadonlyArray<{ id: string; ok: boolean; rttMs: number | null }>;
}): { switchTo: 'relay-only' | null; reason: string | null } {
  const relayProbe = params.probes.find((p) => p.id === 'webrtc-turn-relay');
  const recommendation = ABR_AUTO_ROUTE_SWITCH_CHIPS.run(
    ABR_AUTO_ROUTE_SWITCH_COLD_SLOT,
    {
      routePolicy: params.routePolicy,
      alreadyOverridden: params.alreadyOverridden,
      isRelayPath: Boolean(params.pathLabel?.toLowerCase().includes('relay')),
      lossAttribution: params.lossAttribution,
      rttMs: params.rttMs,
      baselineRttMs: params.baselineRttMs,
      routeDegradedStreak: params.routeDegradedStreak,
      hasHealthyRelayProbe: Boolean(relayProbe?.ok),
      relayProbeRttMs: relayProbe?.ok ? relayProbe.rttMs : null,
    },
  );
  return recommendation.switchTo === 'relay-only'
    ? {
        switchTo: 'relay-only',
        reason: `当前路由高延迟抖动 (${recommendation.currentObservedRttMs}ms)，Auto 自动切换至 Relay TURN (${recommendation.relayProbeRttMs}ms)`,
      }
    : { switchTo: null, reason: null };
}

export function resolveSlowStartBitrateBps(
  targetBitrateBps: number,
  options?: { userLockedBitrate?: boolean; bypassSlowStart?: boolean },
): number {
  if (!Number.isFinite(targetBitrateBps) || targetBitrateBps <= 0) {
    return targetBitrateBps;
  }
  if (options?.userLockedBitrate || options?.bypassSlowStart) {
    return targetBitrateBps;
  }
  return Math.min(targetBitrateBps, REMOTE_WINDOW_SLOW_START_BITRATE_CAP_BPS);
}

export const REMOTE_WINDOW_RTT_SPIKE_DELTA_MS = 120;
export const REMOTE_WINDOW_RTT_SPIKE_MIN_MS = 180;
export const REMOTE_WINDOW_RTT_HEALTHY_DELTA_MS = 80;

const RECOVERY_CONFIRM_TICKS = 8;
const GOP_STEP_6S_TICKS = 20;
const GOP_STEP_8S_TICKS = 45;

export type RemoteWindowPreferredCodec = 'auto' | 'h265' | 'hevc' | 'h264' | 'vp9' | 'vp8' | 'av1';

function positiveFiniteOrNull(value: number | null | undefined): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;
}

export function updateBaselineRttMs(
  previousBaselineMs: number | null | undefined,
  sampleRttMs: number | null | undefined,
): number | null {
  const prev = positiveFiniteOrNull(previousBaselineMs);
  const sample = positiveFiniteOrNull(sampleRttMs);
  if (sample === null) return prev;
  return prev === null ? sample : Math.min(prev, sample);
}

function hasValidRttPair(
  rttMs: number | null | undefined,
  baselineRttMs: number | null | undefined,
): rttMs is number {
  return (
    typeof rttMs === 'number'
    && Number.isFinite(rttMs)
    && typeof baselineRttMs === 'number'
    && Number.isFinite(baselineRttMs)
    && baselineRttMs > 0
  );
}

export function isBaselineRelativeRttSpike(
  rttMs: number | null | undefined,
  baselineRttMs: number | null | undefined,
): boolean {
  if (!hasValidRttPair(rttMs, baselineRttMs)) return false;
  return rttMs - (baselineRttMs as number) >= REMOTE_WINDOW_RTT_SPIKE_DELTA_MS
    && rttMs >= REMOTE_WINDOW_RTT_SPIKE_MIN_MS;
}

export function isBaselineRelativeRttHealthy(
  rttMs: number | null | undefined,
  baselineRttMs: number | null | undefined,
): boolean {
  if (!hasValidRttPair(rttMs, baselineRttMs)) return true;
  return rttMs - (baselineRttMs as number) < REMOTE_WINDOW_RTT_HEALTHY_DELTA_MS;
}

const H265_FIRST_ORDER = Object.freeze(['H265', 'HEVC', 'H264', 'VP8'] as const);
const DEFAULT_CODEC_ORDER = Object.freeze(['H264', 'H265', 'HEVC', 'VP9', 'AV1', 'VP8'] as const);

export const PREFERRED_VIDEO_CODEC_ORDER_TABLE: Readonly<Record<string, readonly string[]>> = Object.freeze({
  h265: H265_FIRST_ORDER,
  hevc: H265_FIRST_ORDER,
  h264: Object.freeze(['H264', 'H265', 'HEVC', 'VP8']),
  av1: Object.freeze(['AV1', 'VP8']),
  vp9: Object.freeze(['VP9', 'VP8']),
  vp8: Object.freeze(['VP8']),
});

export function resolvePreferredVideoCodecOrder(
  pref: RemoteWindowPreferredCodec | string | null | undefined,
): readonly string[] {
  const key = (pref || 'auto').toLowerCase();
  return Object.prototype.hasOwnProperty.call(PREFERRED_VIDEO_CODEC_ORDER_TABLE, key)
    ? PREFERRED_VIDEO_CODEC_ORDER_TABLE[key]!
    : DEFAULT_CODEC_ORDER;
}

export function resolveClientCodecNegotiation(
  pref: RemoteWindowPreferredCodec | string | null | undefined,
  receiverCodecs?: ReadonlyArray<{ mimeType?: string | null }> | null,
  hostCapabilities?: readonly string[] | null,
): ClientCodecNegotiationOutput {
  const codecs =
    receiverCodecs
    ?? (typeof RTCRtpReceiver !== 'undefined' && typeof RTCRtpReceiver.getCapabilities === 'function'
      ? RTCRtpReceiver.getCapabilities('video')?.codecs
      : undefined);
  const runtimeSupportsHevc = Boolean(
    codecs?.some((c) => {
      const upper = (c?.mimeType ?? '').toUpperCase();
      return upper.includes('/H265') || upper.includes('/HEVC');
    }),
  );
  const hostSupportsHevc = hostCapabilities === undefined
    ? true
    : Boolean(hostCapabilities?.some((cap) => cap.trim().toLowerCase() === 'codec:hevc'));
  return CLIENT_CODEC_NEGOTIATION_CHIPS.run(CLIENT_CODEC_NEGOTIATION_TABLE, {
    requestedPref: pref,
    runtimeSupportsHevc,
    hostSupportsHevc,
  });
}

export function resolveRuntimePreferredVideoCodec(
  pref: RemoteWindowPreferredCodec | string | null | undefined,
  receiverCodecs?: ReadonlyArray<{ mimeType?: string | null }> | null,
  hostCapabilities?: readonly string[] | null,
): 'hevc' | 'h264' | 'vp9' | 'vp8' | 'av1' {
  return resolveClientCodecNegotiation(pref, receiverCodecs, hostCapabilities).preferredCodec;
}

export function applyPreferredVideoCodecOrder(
  peerConnection: RTCPeerConnection,
  pref: RemoteWindowPreferredCodec | string | null | undefined,
  options?: { hardwareFirst?: boolean },
): void {
  try {
    if (
      typeof RTCRtpReceiver === 'undefined'
      || typeof RTCRtpReceiver.getCapabilities !== 'function'
      || typeof peerConnection.getTransceivers !== 'function'
    ) {
      return;
    }
    const caps = RTCRtpReceiver.getCapabilities('video');
    if (!caps?.codecs?.length) return;
    const isAuto = !pref || String(pref).trim().toLowerCase() === 'auto';
    const order =
      isAuto && options?.hardwareFirst
        ? ['H264', 'H265', 'HEVC', 'VP8', 'VP9', 'AV1']
        : resolvePreferredVideoCodecOrder(pref);
    const rank = (mimeType: string) => {
      const upper = mimeType.toUpperCase();
      const idx = order.findIndex((c) => upper.includes(`/${c}`));
      return idx >= 0 ? idx : order.length;
    };
    const sorted = [...caps.codecs].sort((a, b) => rank(a.mimeType) - rank(b.mimeType));
    for (const t of peerConnection.getTransceivers()) {
      if (t.receiver?.track?.kind === 'video' && typeof t.setCodecPreferences === 'function') {
        t.setCodecPreferences(sorted);
      }
    }
  } catch {
    // Ignore if runtime does not support setCodecPreferences or codec filtering.
  }
}

/**
 * Single-entry WebRTC receiver offer negotiation operator shared by Android and Mac clients:
 * setRemoteDescription(offer) -> applyPreferredVideoCodecOrder -> flush pending ICE -> createAnswer -> setLocalDescription.
 */
export async function negotiateRemoteWindowReceiverOffer(
  peerConnection: RTCPeerConnection,
  offer: RTCSessionDescriptionInit,
  options?: {
    preferredCodec?: string | null;
    hardwareFirst?: boolean;
    pendingRemoteIceCandidates?: RTCIceCandidateInit[];
  },
): Promise<RTCSessionDescriptionInit> {
  await peerConnection.setRemoteDescription(offer);
  const offerSdp = String(offer.sdp ?? '').toUpperCase();
  const offerHasHevc = offerSdp.includes('H265/90000') || offerSdp.includes('HEVC/90000');
  const requestedPref = (options?.preferredCodec ?? 'auto').trim().toLowerCase();
  const effectivePref = !offerHasHevc && (requestedPref === 'hevc' || requestedPref === 'h265')
    ? 'h264'
    : options?.preferredCodec;
  applyPreferredVideoCodecOrder(peerConnection, effectivePref, {
    hardwareFirst: offerHasHevc ? options?.hardwareFirst : false,
  });
  const pending = options?.pendingRemoteIceCandidates;
  if (pending && pending.length > 0) {
    while (pending.length > 0) {
      const candidate = pending.shift();
      if (candidate) {
        await peerConnection.addIceCandidate(candidate).catch((err) => { console.warn('[remote-window-abr] pending ICE candidate rejected:', err); });
      }
    }
  }
  const answer = await peerConnection.createAnswer();
  await peerConnection.setLocalDescription(answer);
  return peerConnection.localDescription || answer;
}

export type RemoteWindowLossAttribution =
  | 'healthy'
  | 'bitrate-overshoot'
  | 'route-degraded'
  | 'network-loss';

export interface RemoteWindowAbrState {
  adaptedBitrateBps: number | null;
  adaptedFps: number | null;
  adaptedGopSec: number | null;
  lossStreak: number;
  cleanStreak: number;
  gopStableTicks: number;
  baselineRttMs: number | null;
  ewmaLossPct: number;
  measuredCleanBitrateBps: number | null;
  estimatedCeilingBps: number | null;
  lastLossAttribution: RemoteWindowLossAttribution;
  lastDiagnosis: string;
}

export function createRemoteWindowAbrState(
  initialBitrateBps: number | null = null,
  initialCeilingBps: number | null = null,
): RemoteWindowAbrState {
  const seedPositive = (val: number | null) =>
    typeof val === 'number' && Number.isFinite(val) && val > 0 ? Math.round(val) : null;
  return {
    adaptedBitrateBps: seedPositive(initialBitrateBps),
    adaptedFps: null,
    adaptedGopSec: null,
    lossStreak: 0,
    cleanStreak: 0,
    gopStableTicks: 0,
    baselineRttMs: null,
    ewmaLossPct: 0,
    measuredCleanBitrateBps: null,
    estimatedCeilingBps: seedPositive(initialCeilingBps),
    lastLossAttribution: 'healthy',
    lastDiagnosis: '等待链路实测数据',
  };
}

export interface RemoteWindowAbrStepInput {
  packetLossPct: number;
  rttMs: number | null;
  targetBitrateBps: number;
  targetFps: number;
  baseGopSec: number;
  userLockedGop: boolean;
  preference?: RemoteWindowAbrPreference;
  gameMode?: boolean;
  maxCeilingBitrateBps?: number;
  maxCeilingFps?: number;
  receivedBitrateBps?: number | null;
  freezeDelta?: number;
  pliDelta?: number;
  decoderStalled?: boolean;
  decodedFps?: number | null;
}

export interface RemoteWindowAbrStepResult {
  state: RemoteWindowAbrState;
  action: 'none' | 'congestion' | 'recover-or-gop';
  nextBitrateBps: number;
  nextFps: number;
  nextGopSec: number;
  lossAttribution: RemoteWindowLossAttribution;
  diagnosis: string;
  historyKind?: 'congestion' | 'mode';
  historyMessage?: string;
}

export const ABR_PREFERENCE_CONGESTION_SPEC_TABLE: Readonly<
  Record<RemoteWindowAbrPreference, { readonly bitrateDropFactor: number; readonly severeFpsDropSteps: number }>
> = Object.freeze({
  quality: { bitrateDropFactor: 0.94, severeFpsDropSteps: 2 },
  balanced: { bitrateDropFactor: 0.88, severeFpsDropSteps: 1 },
  smooth: { bitrateDropFactor: 0.82, severeFpsDropSteps: 1 },
});

const GOP_STABILITY_RAMP_TABLE: ReadonlyArray<{ readonly minTicks: number; readonly gopSec: number }> =
  Object.freeze([
    { minTicks: GOP_STEP_8S_TICKS * 2, gopSec: 20 },
    { minTicks: GOP_STEP_8S_TICKS, gopSec: 15 },
    { minTicks: GOP_STEP_6S_TICKS, gopSec: 10 },
  ]);

function formatAbrLossDiagnosis(
  template: AbrLossDiagnosisTemplate,
  context: {
    reqMbps: string;
    ceilMbps: string | null;
    rttMs: number | null;
    baselineRttMs: number | null;
    clampedLoss: number;
    ewmaLossPct: number;
  },
): string {
  const { reqMbps, ceilMbps, rttMs, baselineRttMs, clampedLoss, ewmaLossPct } = context;
  switch (template) {
    case 'healthy-with-ceiling':
      return `链路稳定 (当前 ${reqMbps}Mbps，实测上限 ~${ceilMbps ?? '--'}Mbps，RTT ${rttMs ?? '--'}ms)`;
    case 'healthy-no-ceiling':
      return `链路稳定 (当前 ${reqMbps}Mbps，RTT ${rttMs ?? '--'}ms)`;
    case 'overshoot-over-ceiling':
      return `策略码率超实测上限: 请求 ${reqMbps}Mbps > 实测上限 ${ceilMbps ?? '--'}Mbps (RTT ${rttMs ?? '--'}ms / 基线 ${baselineRttMs ?? '--'}ms)`;
    case 'overshoot-bufferbloat':
      return `策略码率过高引发缓冲膨胀: 请求 ${reqMbps}Mbps，RTT 飙升至 ${rttMs ?? '--'}ms (基线 ${baselineRttMs ?? '--'}ms)`;
    case 'route-jitter-congestion':
      return `当前线路抖动/拥塞: 低码率 ${reqMbps}Mbps 下 RTT ${rttMs ?? '--'}ms (基线 ${baselineRttMs ?? '--'}ms)，丢包 ${clampedLoss}%`;
    case 'transient-stall-keyframe':
      return `瞬时卡顿/关键帧恢复: 码率 ${reqMbps}Mbps / RTT ${rttMs ?? '--'}ms，平滑丢包 ${ewmaLossPct}%`;
    case 'random-network-loss':
      return `底层网络随机丢包: 码率 ${reqMbps}Mbps / RTT ${rttMs ?? '--'}ms 稳定，平滑丢包 ${ewmaLossPct}%`;
  }
}

export function classifyLossAttribution(params: {
  currentBitrateBps: number;
  estimatedCeilingBps: number | null;
  ewmaLossPct: number;
  clampedLoss: number;
  rttMs: number | null;
  baselineRttMs: number | null;
  rttCongested: boolean;
  congested: boolean;
  playbackStalled?: boolean;
}): { attribution: RemoteWindowLossAttribution; diagnosis: string } {
  const {
    currentBitrateBps,
    estimatedCeilingBps,
    ewmaLossPct,
    clampedLoss,
    rttMs,
    baselineRttMs,
    rttCongested,
    congested,
    playbackStalled = false,
  } = params;
  const reqMbps = (currentBitrateBps / 1_000_000).toFixed(1);
  const ceilMbps = estimatedCeilingBps ? (estimatedCeilingBps / 1_000_000).toFixed(1) : null;
  const plan = ABR_LOSS_ATTRIBUTION_CHIPS.run(ABR_LOSS_ATTRIBUTION_COLD_SLOT, {
    congested,
    currentBitrateBps,
    estimatedCeilingBps,
    rttCongested,
    baselineRttMs,
    playbackStalled,
    ewmaLossPct,
    clampedLoss,
  });
  return {
    attribution: plan.attribution,
    diagnosis: formatAbrLossDiagnosis(plan.diagnosisTemplate, {
      reqMbps,
      ceilMbps,
      rttMs,
      baselineRttMs,
      clampedLoss,
      ewmaLossPct,
    }),
  };
}

export function stepRemoteWindowAbr(
  prev: RemoteWindowAbrState,
  input: RemoteWindowAbrStepInput,
): RemoteWindowAbrStepResult {
  const {
    packetLossPct,
    rttMs,
    targetBitrateBps,
    targetFps,
    baseGopSec,
    userLockedGop,
    preference = 'balanced',
    gameMode = false,
    maxCeilingBitrateBps,
    maxCeilingFps,
    receivedBitrateBps = null,
    freezeDelta = 0,
    pliDelta = 0,
    decoderStalled = false,
    decodedFps = null,
  } = input;
  const effectiveCeilingBitrateBps =
    typeof maxCeilingBitrateBps === 'number' && Number.isFinite(maxCeilingBitrateBps)
      ? Math.max(targetBitrateBps, Math.round(maxCeilingBitrateBps))
      : targetBitrateBps;
  const effectiveCeilingFps =
    typeof maxCeilingFps === 'number' && Number.isFinite(maxCeilingFps)
      ? Math.max(targetFps, Math.round(maxCeilingFps))
      : targetFps;
  const baselineRttMs = updateBaselineRttMs(prev.baselineRttMs, rttMs);
  const clampedLoss = Number.isFinite(packetLossPct) ? Math.max(0, packetLossPct) : 0;
  const ewmaLossPct = Number(((prev.ewmaLossPct ?? 0) * 0.75 + clampedLoss * 0.25).toFixed(2));
  const currentGop = prev.adaptedGopSec ?? baseGopSec;
  const currentFps = prev.adaptedFps ?? targetFps;
  const currentBitrate = prev.adaptedBitrateBps ?? targetBitrateBps;

  const rttCongested = isBaselineRelativeRttSpike(rttMs, baselineRttMs);
  const rttHealthy = isBaselineRelativeRttHealthy(rttMs, baselineRttMs);
  const observedGoodBps =
    typeof receivedBitrateBps === 'number' && Number.isFinite(receivedBitrateBps) && receivedBitrateBps > 200_000
      ? Math.round(receivedBitrateBps)
      : null;
  const zeroFpsStall =
    typeof decodedFps === 'number'
    && Number.isFinite(decodedFps)
    && decodedFps === 0
    && ((observedGoodBps ?? 0) > 100_000 || pliDelta > 0);
  const playbackStalled = freezeDelta > 0 || pliDelta >= 2 || decoderStalled === true || zeroFpsStall;
  const severeCongestion = clampedLoss >= 8.0 || freezeDelta >= 2;
  const congested = ewmaLossPct >= 3.0 || clampedLoss >= 5.0 || rttCongested || playbackStalled;
  const fpsHealthyForCleanSample =
    decodedFps === null || decodedFps === undefined || !Number.isFinite(decodedFps) || decodedFps >= 5;
  const measuredCleanBitrateBps =
    !congested
    && clampedLoss === 0
    && ewmaLossPct < 0.5
    && rttHealthy
    && !playbackStalled
    && observedGoodBps !== null
    && fpsHealthyForCleanSample
      ? (prev.measuredCleanBitrateBps === null
          ? observedGoodBps
          : Math.round(prev.measuredCleanBitrateBps * 0.9 + observedGoodBps * 0.1))
      : prev.measuredCleanBitrateBps;
  let estimatedCeilingBps = prev.estimatedCeilingBps;
  const { attribution: lossAttribution, diagnosis } = classifyLossAttribution({
    currentBitrateBps: currentBitrate,
    estimatedCeilingBps,
    ewmaLossPct,
    clampedLoss,
    rttMs,
    baselineRttMs,
    rttCongested,
    congested,
    playbackStalled,
  });

  const buildNoOpResult = (
    overrides: Partial<RemoteWindowAbrState>,
    nextGopSec = currentGop,
  ): RemoteWindowAbrStepResult => ({
    state: {
      ...prev,
      baselineRttMs,
      ewmaLossPct,
      measuredCleanBitrateBps,
      estimatedCeilingBps,
      lastLossAttribution: lossAttribution,
      lastDiagnosis: diagnosis,
      ...overrides,
    },
    action: 'none',
    nextBitrateBps: currentBitrate,
    nextFps: currentFps,
    nextGopSec,
    lossAttribution,
    diagnosis,
  });

  const nextLossStreak = congested ? prev.lossStreak + 1 : 0;
  const prefSpec = ABR_PREFERENCE_CONGESTION_SPEC_TABLE[preference] ?? ABR_PREFERENCE_CONGESTION_SPEC_TABLE.balanced;
  const bitrateFloor = Math.max(400_000, Math.min(1_200_000, Math.round(targetBitrateBps * 0.2)));
  const fpsLadder: readonly number[] = gameMode ? GAME_MODE_ABR_FPS_LADDER : REMOTE_WINDOW_ABR_FPS_LADDER;
  const fpsFloorForPref = Math.max(10, fpsLadder[0]!);
  const shouldTrimFps =
    !gameMode && preference === 'smooth'
      ? currentBitrate <= Math.round(bitrateFloor * 1.15) || ewmaLossPct >= 7.0
      : currentFps > fpsFloorForPref;
  const dropFactor = gameMode
    ? Math.max(prefSpec.bitrateDropFactor, 0.90)
    : shouldTrimFps
      ? Math.max(prefSpec.bitrateDropFactor, 0.88)
      : prefSpec.bitrateDropFactor;
  const droppedBitrate = Math.max(bitrateFloor, Math.round(currentBitrate * dropFactor));
  const fpsDropSteps = severeCongestion ? prefSpec.severeFpsDropSteps : (gameMode && currentFps > 60 ? 2 : 1);
  let lowerFps = currentFps;
  if (shouldTrimFps) {
    for (let i = 0; i < fpsDropSteps; i++) {
      const candidate = [...fpsLadder].reverse().find((f) => f < lowerFps && f >= fpsFloorForPref);
      if (candidate === undefined) break;
      lowerFps = candidate;
    }
  }
  const lowerGop = [...REMOTE_WINDOW_ABR_GOP_LADDER].reverse().find((g) => g < currentGop) ?? 6;
  const droppedGop = userLockedGop ? currentGop : Math.min(currentGop, lowerGop);
  const hasCongestionParameterDrop =
    lowerFps < currentFps || droppedBitrate < currentBitrate || droppedGop < currentGop;

  let gopStableTicks = prev.gopStableTicks;
  let nextGop = currentGop;
  let adaptedGopSec = prev.adaptedGopSec;
  let historyKind: 'congestion' | 'mode' | undefined;
  let historyMessage: string | undefined;

  const linkStable = ewmaLossPct < 1.2 && clampedLoss < 2.0 && rttHealthy;
  if (!congested && !userLockedGop && linkStable) {
    gopStableTicks += 1;
    const targetGop = GOP_STABILITY_RAMP_TABLE.find((step) => gopStableTicks >= step.minTicks)?.gopSec ?? 6;
    if (targetGop > currentGop) {
      nextGop = targetGop;
      adaptedGopSec = nextGop;
      historyKind = 'mode';
      historyMessage = `网络长期稳定，温和调整 GOP 至 ${nextGop}s`;
    }
  }

  const effectiveRecoveryCap =
    estimatedCeilingBps !== null
      ? Math.min(effectiveCeilingBitrateBps, Math.round(estimatedCeilingBps * 1.12))
      : effectiveCeilingBitrateBps;
  const needsBitrateRamp = currentBitrate < effectiveRecoveryCap;
  const needsFpsRamp = currentFps < effectiveCeilingFps;
  const needsRecovery = needsBitrateRamp || needsFpsRamp;
  const gopChanged = nextGop !== currentGop;
  const nextCleanStreak = needsRecovery ? prev.cleanStreak + 1 : prev.cleanStreak;

  const stepPhaseColdSlot = gameMode
    ? {
        ...ABR_STEP_PHASE_ACTION_COLD_SLOT,
        thresholds: {
          ...ABR_STEP_PHASE_ACTION_COLD_SLOT.thresholds,
          severeCongestionConfirmStreak: 1,
          mildCongestionConfirmStreak: 2,
        },
      }
    : ABR_STEP_PHASE_ACTION_COLD_SLOT;
  const phaseAction = ABR_STEP_PHASE_ACTION_CHIPS.run(
    stepPhaseColdSlot,
    {
      congested,
      severeCongestion,
      nextLossStreak,
      hasCongestionParameterDrop,
      needsRecovery,
      linkStable,
      gopChanged,
      nextCleanStreak,
    },
  );

  switch (phaseAction) {
    case 'hold-congestion-streak':
      return buildNoOpResult({
        lossStreak: nextLossStreak,
        cleanStreak: 0,
        gopStableTicks: 0,
      });
    case 'apply-congestion-drop': {
      const dropAnchor = prev.measuredCleanBitrateBps !== null
        ? Math.min(droppedBitrate, prev.measuredCleanBitrateBps)
        : droppedBitrate;
      estimatedCeilingBps =
        estimatedCeilingBps === null
          ? dropAnchor
          : Math.min(estimatedCeilingBps, dropAnchor);
      return {
        state: {
          baselineRttMs,
          ewmaLossPct,
          lossStreak: 0,
          cleanStreak: 0,
          gopStableTicks: 0,
          adaptedFps: lowerFps < targetFps ? lowerFps : null,
          adaptedBitrateBps: droppedBitrate < targetBitrateBps ? droppedBitrate : null,
          adaptedGopSec: userLockedGop ? prev.adaptedGopSec : droppedGop,
          measuredCleanBitrateBps,
          estimatedCeilingBps,
          lastLossAttribution: lossAttribution,
          lastDiagnosis: diagnosis,
        },
        action: 'congestion',
        nextBitrateBps: droppedBitrate,
        nextFps: lowerFps,
        nextGopSec: droppedGop,
        lossAttribution,
        diagnosis,
        historyKind: 'congestion',
        historyMessage: `${diagnosis} → 温和调整 ${lowerFps}fps · ${(droppedBitrate / 1_000_000).toFixed(1)}Mbps · GOP ${droppedGop}s`,
      };
    }
    case 'reset-streaks-noop': {
      const dropAnchor = prev.measuredCleanBitrateBps !== null
        ? Math.min(droppedBitrate, prev.measuredCleanBitrateBps)
        : droppedBitrate;
      estimatedCeilingBps =
        estimatedCeilingBps === null
          ? dropAnchor
          : Math.min(estimatedCeilingBps, dropAnchor);
      return buildNoOpResult({
        lossStreak: 0,
        cleanStreak: 0,
        gopStableTicks: 0,
      });
    }
    case 'apply-recover-or-gop': {
      const bitrateStep = Math.min(
        800_000,
        Math.max(250_000, Math.round(currentBitrate * 0.12)),
      );
      const raisedBitrate = needsBitrateRamp
        ? Math.min(effectiveRecoveryCap, currentBitrate + bitrateStep)
        : currentBitrate;
      const recoveryFpsLadder: readonly number[] = gameMode ? GAME_MODE_ABR_FPS_LADDER : REMOTE_WINDOW_ABR_FPS_LADDER;
      const raisedFps = needsFpsRamp
        ? Math.min(effectiveCeilingFps, recoveryFpsLadder.find((f) => f > currentFps) ?? effectiveCeilingFps)
        : currentFps;
      if (estimatedCeilingBps !== null && raisedBitrate > estimatedCeilingBps) {
        estimatedCeilingBps = raisedBitrate;
      }
      return {
        state: {
          baselineRttMs,
          ewmaLossPct,
          lossStreak: 0,
          cleanStreak:
            nextCleanStreak >= RECOVERY_CONFIRM_TICKS ? 0 : nextCleanStreak,
          gopStableTicks,
          adaptedBitrateBps:
            raisedBitrate === targetBitrateBps ? null : raisedBitrate,
          adaptedFps: raisedFps === targetFps ? null : raisedFps,
          adaptedGopSec,
          measuredCleanBitrateBps,
          estimatedCeilingBps,
          lastLossAttribution: lossAttribution,
          lastDiagnosis: diagnosis,
        },
        action: 'recover-or-gop',
        nextBitrateBps: raisedBitrate,
        nextFps: raisedFps,
        nextGopSec: nextGop,
        lossAttribution,
        diagnosis,
        historyKind,
        historyMessage,
      };
    }
    case 'accumulate-clean-streak':
      return buildNoOpResult(
        {
          lossStreak: 0,
          cleanStreak: nextCleanStreak,
          gopStableTicks,
          adaptedGopSec,
        },
        nextGop,
      );
    case 'steady-noop':
      return buildNoOpResult(
        { lossStreak: 0, cleanStreak: 0, gopStableTicks, adaptedGopSec },
        nextGop,
      );
  }
}

export type RemoteWindowAbrPathKind = 'lan' | 'p2p' | 'relay' | 'unknown';

export interface AbrAdaptiveCeilingPolicyRow {
  readonly pathKind: RemoteWindowAbrPathKind;
  readonly highRes4k: boolean | null;
  readonly gameMode: boolean | null;
  readonly maxCeilingBitrateBps: number;
  readonly maxCeilingFps: number;
  readonly op: string;
}

// @table:decisions object=RemoteWindowAbrAdaptiveCeilingPolicy module=remote_window_abr
export const ABR_ADAPTIVE_CEILING_POLICY_RULES: readonly AbrAdaptiveCeilingPolicyRow[] = Object.freeze([
  { pathKind: 'lan', highRes4k: true, gameMode: null, maxCeilingBitrateBps: 80_000_000, maxCeilingFps: 90, op: 'lan_4k_ceiling' },
  { pathKind: 'lan', highRes4k: false, gameMode: true, maxCeilingBitrateBps: 80_000_000, maxCeilingFps: 144, op: 'lan_game_ceiling' },
  { pathKind: 'lan', highRes4k: false, gameMode: false, maxCeilingBitrateBps: 80_000_000, maxCeilingFps: 120, op: 'lan_standard_ceiling' },
  { pathKind: 'p2p', highRes4k: null, gameMode: null, maxCeilingBitrateBps: 35_000_000, maxCeilingFps: 90, op: 'p2p_ceiling' },
  { pathKind: 'unknown', highRes4k: null, gameMode: null, maxCeilingBitrateBps: 35_000_000, maxCeilingFps: 90, op: 'unknown_ceiling' },
  { pathKind: 'relay', highRes4k: null, gameMode: null, maxCeilingBitrateBps: 12_000_000, maxCeilingFps: 60, op: 'relay_ceiling' },
]);

export function resolveAdaptiveAbrCeilingPolicy(
  pathKind: RemoteWindowAbrPathKind,
  highRes4k: boolean,
  gameMode: boolean,
): { maxCeilingBitrateBps: number; maxCeilingFps: number } {
  const row = decideRow(
    ABR_ADAPTIVE_CEILING_POLICY_RULES,
    (candidate) =>
      candidate.pathKind === pathKind
      && (candidate.highRes4k === null || candidate.highRes4k === highRes4k)
      && (candidate.gameMode === null || candidate.gameMode === gameMode),
  );
  return {
    maxCeilingBitrateBps: row.maxCeilingBitrateBps,
    maxCeilingFps: row.maxCeilingFps,
  };
}

export type ClientLinkTelemetryKind = 'stalled' | 'congested' | 'degraded' | 'waiting' | 'healthy';

export interface ClientLinkTelemetryStatusRule {
  readonly stalled: boolean | null;
  readonly highLoss: boolean | null;
  readonly mildDegraded: boolean | null;
  readonly waiting: boolean | null;
  readonly kind: ClientLinkTelemetryKind;
  readonly attribution: RemoteWindowLossAttribution;
  readonly statusLabel: string;
}

// Single authoritative client-side link telemetry table.
// Reports ONLY real WebRTC receiver telemetry (downlinkBps / loss / RTT / decodedFps),
// NEVER preset targetBitrateBps guesses.
// @table:decisions object=RemoteWindowAbrLossAttributionPolicy module=remote_window_abr
export const CLIENT_LINK_TELEMETRY_STATUS_RULES: readonly ClientLinkTelemetryStatusRule[] = Object.freeze([
  { stalled: true, highLoss: null, mildDegraded: null, waiting: null, kind: 'stalled', attribution: 'network-loss', statusLabel: '画面停滞' },
  { stalled: false, highLoss: true, mildDegraded: null, waiting: null, kind: 'congested', attribution: 'network-loss', statusLabel: '拥塞丢包' },
  { stalled: false, highLoss: false, mildDegraded: true, waiting: null, kind: 'degraded', attribution: 'route-degraded', statusLabel: '轻度波动' },
  { stalled: false, highLoss: false, mildDegraded: false, waiting: true, kind: 'waiting', attribution: 'healthy', statusLabel: '等待画面' },
  { stalled: false, highLoss: false, mildDegraded: false, waiting: false, kind: 'healthy', attribution: 'healthy', statusLabel: '链路健康' },
]);

export interface ClientLinkTelemetryState {
  readonly baselineRttMs: number | null;
  readonly measuredCleanBitrateBps: number | null;
  readonly lastAttribution: RemoteWindowLossAttribution;
  readonly lastStatusLabel: string;
  readonly lastDiagnosis: string;
}

export function createClientLinkTelemetryState(): ClientLinkTelemetryState {
  return {
    baselineRttMs: null,
    measuredCleanBitrateBps: null,
    lastAttribution: 'healthy',
    lastStatusLabel: '等待画面',
    lastDiagnosis: '等待首帧视频数据',
  };
}

export interface ClientLinkTelemetryInput {
  readonly downlinkBps: number;
  readonly packetLossPct: number;
  readonly rttMs: number | null;
  readonly decodedFps: number | null;
  readonly decoderStalled: boolean;
}

export interface ClientLinkTelemetryResult {
  readonly state: ClientLinkTelemetryState;
  readonly kind: ClientLinkTelemetryKind;
  readonly attribution: RemoteWindowLossAttribution;
  readonly statusLabel: string;
  readonly diagnosis: string;
}

export function evaluateClientLinkTelemetry(
  prev: ClientLinkTelemetryState,
  input: ClientLinkTelemetryInput,
): ClientLinkTelemetryResult {
  const safeDownlink = Number.isFinite(input.downlinkBps) ? Math.max(0, Math.round(input.downlinkBps)) : 0;
  const clampedLoss = Number.isFinite(input.packetLossPct) ? Math.max(0, input.packetLossPct) : 0;
  const baselineRttMs = updateBaselineRttMs(prev.baselineRttMs, input.rttMs);
  const rttSpike = isBaselineRelativeRttSpike(input.rttMs, baselineRttMs);
  const stalled =
    input.decoderStalled
    || (input.decodedFps === 0 && (safeDownlink > 0 || clampedLoss > 0));
  const highLoss = clampedLoss >= 5;
  const mildDegraded = clampedLoss > 0 || rttSpike;
  const waiting = safeDownlink <= 0 && (input.decodedFps ?? 0) === 0;
  const row = decideRow(
    CLIENT_LINK_TELEMETRY_STATUS_RULES,
    (candidate) =>
      (candidate.stalled === null || candidate.stalled === stalled)
      && (candidate.highLoss === null || candidate.highLoss === highLoss)
      && (candidate.mildDegraded === null || candidate.mildDegraded === mildDegraded)
      && (candidate.waiting === null || candidate.waiting === waiting),
  );
  const fpsHealthy =
    input.decodedFps === null || !Number.isFinite(input.decodedFps) || input.decodedFps >= 5;
  const measuredCleanBitrateBps =
    row.kind === 'healthy' && safeDownlink > 100_000 && fpsHealthy
      ? (prev.measuredCleanBitrateBps === null
          ? safeDownlink
          : Math.round(prev.measuredCleanBitrateBps * 0.9 + safeDownlink * 0.1))
      : prev.measuredCleanBitrateBps;
  const downMbps = (safeDownlink / 1_000_000).toFixed(1);
  const cleanMbps = measuredCleanBitrateBps !== null
    ? (measuredCleanBitrateBps / 1_000_000).toFixed(1)
    : '--';
  let diagnosis: string;
  switch (row.kind) {
    case 'stalled':
      diagnosis = '收到数据但解码帧率为 0 fps，等待关键帧/降码率恢复';
      break;
    case 'congested':
      diagnosis = `丢包 ${clampedLoss}% · 实际下行 ${downMbps}Mbps，等待服务端降码率`;
      break;
    case 'degraded':
      diagnosis = `丢包 ${clampedLoss}% / RTT ${input.rttMs ?? '--'}ms · 实际下行 ${downMbps}Mbps`;
      break;
    case 'waiting':
      diagnosis = '等待首帧视频数据';
      break;
    case 'healthy':
      diagnosis = `链路稳定 (实际 ${downMbps}Mbps，稳定均值 ${cleanMbps}Mbps，RTT ${input.rttMs ?? '--'}ms)`;
      break;
  }
  const state: ClientLinkTelemetryState = {
    baselineRttMs,
    measuredCleanBitrateBps,
    lastAttribution: row.attribution,
    lastStatusLabel: row.statusLabel,
    lastDiagnosis: diagnosis,
  };
  return {
    state,
    kind: row.kind,
    attribution: row.attribution,
    statusLabel: row.statusLabel,
    diagnosis,
  };
}
