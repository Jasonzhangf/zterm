// @policy-table
/**
 * Thin synchronous WASM delegator for cross-platform remote-window ABR,
 * baseline-relative RTT congestion, resolution scaling, codec negotiation,
 * and honest link telemetry.
 *
 * All pure decision tables and math execute exclusively inside Rust
 * `zterm-network::client_abr` (pure zero-branch chip circuit). Only the 3 WebRTC DOM
 * IO helpers remain in TypeScript.
 */

type ClientNegotiatedCodec = 'hevc' | 'h264' | 'vp9' | 'vp8' | 'av1';

interface ClientCodecNegotiationOutput {
  readonly preferredCodec: ClientNegotiatedCodec;
  readonly supportedCodecs: readonly string[];
  readonly initiateHevc: boolean;
}
import { evalNetworkWasm } from './zterm-network-wasm';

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

export function resolveRemoteWindowResolutionDimensions(
  source: { width: number; height: number },
  mode: RemoteWindowResolutionMode,
): { width: number; height: number } {
  return evalNetworkWasm<
    { source: { width: number; height: number }; mode: RemoteWindowResolutionMode },
    { width: number; height: number }
  >('abr_resolution_dimensions', { source, mode });
}

export type RemoteWindowResolutionPreset = 'balanced' | 'sharp' | 'smooth';

export function resolveRemoteWindowStreamResolution(params: {
  sourceSize: { width: number; height: number };
  qualityPreset: RemoteWindowResolutionPreset;
  resolutionMode: RemoteWindowResolutionMode;
}): { width: number; height: number } {
  return evalNetworkWasm<typeof params, { width: number; height: number }>(
    'abr_stream_resolution',
    params,
  );
}

export type RemoteWindowProfileApplyAction = 'restart-stream' | 'update-quality-in-place';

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
  return evalNetworkWasm<
    { prev: typeof prev; next: typeof next },
    RemoteWindowProfileApplyAction
  >('abr_profile_apply_action', { prev, next });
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
return (!sender || typeof sender.getParameters !== 'function' || typeof sender.setParameters !== 'function') ? (() => {
    return false;
  })() : (async () => {
try {
    const params = sender.getParameters() as RTCRtpSendParameters & {
      degradationPreference?: 'maintain-resolution' | 'maintain-framerate' | 'balanced';
    };
    for (let __policyOnce1 = (params.degradationPreference === preference) ? 1 : 0; __policyOnce1-- > 0;) {
      return true;
    }
    params.degradationPreference = preference;
    await sender.setParameters(params);
    return true;
  } catch {
    return false;
  }
})();
}

export function applyBitrateToResolution(
  baseWidth: number,
  baseHeight: number,
  bitrateBps: number,
  preference: RemoteWindowAbrPreference = 'balanced',
  options?: { atFinalStage?: boolean; currentScale?: number },
): { width: number; height: number; scale: number } {
  return evalNetworkWasm<
    {
      baseWidth: number;
      baseHeight: number;
      bitrateBps: number;
      preference: RemoteWindowAbrPreference;
      atFinalStage?: boolean;
      currentScale?: number;
    },
    { width: number; height: number; scale: number }
  >('abr_apply_bitrate_to_resolution', {
    baseWidth,
    baseHeight,
    bitrateBps,
    preference,
    atFinalStage: options?.atFinalStage,
    currentScale: options?.currentScale,
  });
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
  return evalNetworkWasm<
    {
      routePolicy: string;
      alreadyOverridden: boolean;
      isRelayPath: boolean;
      lossAttribution: RemoteWindowLossAttribution;
      rttMs: number | null;
      baselineRttMs: number | null;
      routeDegradedStreak: number;
      hasHealthyRelayProbe: boolean;
      relayProbeRttMs: number | null;
    },
    { switchTo: 'relay-only' | null; reason: string | null }
  >('abr_resolve_auto_route', {
    routePolicy: params.routePolicy,
    alreadyOverridden: params.alreadyOverridden,
    isRelayPath: Boolean(params.pathLabel?.toLowerCase().includes('relay')),
    lossAttribution: params.lossAttribution,
    rttMs: params.rttMs,
    baselineRttMs: params.baselineRttMs,
    routeDegradedStreak: params.routeDegradedStreak,
    hasHealthyRelayProbe: Boolean(relayProbe?.ok),
    relayProbeRttMs: relayProbe?.ok ? relayProbe.rttMs : null,
  });
}

export function resolveSlowStartBitrateBps(
  targetBitrateBps: number,
  options?: { userLockedBitrate?: boolean; bypassSlowStart?: boolean },
): number {
  return evalNetworkWasm<
    { targetBitrateBps: number; userLockedBitrate: boolean; bypassSlowStart: boolean },
    number
  >('abr_slow_start_bitrate', {
    targetBitrateBps: Number.isFinite(targetBitrateBps) ? targetBitrateBps : 0,
    userLockedBitrate: Boolean(options?.userLockedBitrate),
    bypassSlowStart: Boolean(options?.bypassSlowStart),
  });
}

export const REMOTE_WINDOW_RTT_SPIKE_DELTA_MS = 120;
export const REMOTE_WINDOW_RTT_SPIKE_MIN_MS = 180;
export const REMOTE_WINDOW_RTT_HEALTHY_DELTA_MS = 80;

export type RemoteWindowPreferredCodec = 'auto' | 'h265' | 'hevc' | 'h264' | 'vp9' | 'vp8' | 'av1';

export function updateBaselineRttMs(
  previousBaselineMs: number | null | undefined,
  sampleRttMs: number | null | undefined,
): number | null {
  return evalNetworkWasm<
    { previousBaselineMs: number | null; sampleRttMs: number | null },
    number | null
  >('abr_baseline_rtt_update', {
    previousBaselineMs:
      typeof previousBaselineMs === 'number' && Number.isFinite(previousBaselineMs)
        ? previousBaselineMs
        : null,
    sampleRttMs:
      typeof sampleRttMs === 'number' && Number.isFinite(sampleRttMs) ? sampleRttMs : null,
  });
}

export function isBaselineRelativeRttSpike(
  rttMs: number | null | undefined,
  baselineRttMs: number | null | undefined,
): boolean {
  return evalNetworkWasm<{ rttMs: number | null; baselineRttMs: number | null }, boolean>(
    'abr_baseline_rtt_spike',
    {
      rttMs: typeof rttMs === 'number' && Number.isFinite(rttMs) ? rttMs : null,
      baselineRttMs:
        typeof baselineRttMs === 'number' && Number.isFinite(baselineRttMs) ? baselineRttMs : null,
    },
  );
}

export function isBaselineRelativeRttHealthy(
  rttMs: number | null | undefined,
  baselineRttMs: number | null | undefined,
): boolean {
  return evalNetworkWasm<{ rttMs: number | null; baselineRttMs: number | null }, boolean>(
    'abr_baseline_rtt_healthy',
    {
      rttMs: typeof rttMs === 'number' && Number.isFinite(rttMs) ? rttMs : null,
      baselineRttMs:
        typeof baselineRttMs === 'number' && Number.isFinite(baselineRttMs) ? baselineRttMs : null,
    },
  );
}

export const PREFERRED_VIDEO_CODEC_ORDER_TABLE: Readonly<Record<string, readonly string[]>> = Object.freeze({
  h265: Object.freeze(['H265', 'HEVC', 'H264', 'VP8']),
  hevc: Object.freeze(['H265', 'HEVC', 'H264', 'VP8']),
  h264: Object.freeze(['H264', 'H265', 'HEVC', 'VP8']),
  av1: Object.freeze(['AV1', 'VP8']),
  vp9: Object.freeze(['VP9', 'VP8']),
  vp8: Object.freeze(['VP8']),
});

export function resolvePreferredVideoCodecOrder(
  pref: RemoteWindowPreferredCodec | string | null | undefined,
): readonly string[] {
  return evalNetworkWasm<{ pref: string | null }, string[]>('abr_preferred_codec_order', {
    pref: pref ?? null,
  });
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
  return evalNetworkWasm<
    { requestedPref: string | null; runtimeSupportsHevc: boolean; hostSupportsHevc: boolean },
    ClientCodecNegotiationOutput
  >('abr_codec_negotiation', {
    requestedPref: pref ?? null,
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
    for (let __policyOnce2 = (typeof RTCRtpReceiver === 'undefined'
      || typeof RTCRtpReceiver.getCapabilities !== 'function'
      || typeof peerConnection.getTransceivers !== 'function') ? 1 : 0; __policyOnce2-- > 0;) {
      return;
    }
    const caps = RTCRtpReceiver.getCapabilities('video');
    for (let __policyOnce3 = (!caps?.codecs?.length) ? 1 : 0; __policyOnce3-- > 0;) { return; }
    const liveCaps = caps!;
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
    const sorted = [...liveCaps.codecs].sort((a, b) => rank(a.mimeType) - rank(b.mimeType));
    for (const t of peerConnection.getTransceivers()) {
      ((t.receiver?.track?.kind === 'video' && typeof t.setCodecPreferences === 'function') ? (() => {
        t.setCodecPreferences(sorted);
      })() : undefined);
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
  for (let __policyOnce1 = (pending && pending.length > 0) ? 1 : 0; __policyOnce1-- > 0;) {
    const livePending = pending!;
    while (livePending.length > 0) {
      const candidate = livePending.shift();
      for (let __policyOnce5 = (candidate) ? 1 : 0; __policyOnce5-- > 0;) {
        await peerConnection.addIceCandidate(candidate!).catch((err) => { console.warn('[remote-window-abr] pending ICE candidate rejected:', err); });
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
  return evalNetworkWasm<
    typeof params,
    { attribution: RemoteWindowLossAttribution; diagnosis: string }
  >('abr_classify_loss_attribution', params);
}

export function stepRemoteWindowAbr(
  prev: RemoteWindowAbrState,
  input: RemoteWindowAbrStepInput,
): RemoteWindowAbrStepResult {
  const normalizedInput: RemoteWindowAbrStepInput = {
    packetLossPct:
      typeof input.packetLossPct === 'number' && Number.isFinite(input.packetLossPct)
        ? input.packetLossPct
        : 0,
    rttMs: typeof input.rttMs === 'number' && Number.isFinite(input.rttMs) ? input.rttMs : null,
    targetBitrateBps:
      typeof input.targetBitrateBps === 'number' && Number.isFinite(input.targetBitrateBps)
        ? input.targetBitrateBps
        : 4_000_000,
    targetFps:
      typeof input.targetFps === 'number' && Number.isFinite(input.targetFps)
        ? Math.round(input.targetFps)
        : 30,
    baseGopSec:
      typeof input.baseGopSec === 'number' && Number.isFinite(input.baseGopSec)
        ? Math.round(input.baseGopSec)
        : 6,
    userLockedGop: Boolean(input.userLockedGop),
    preference: input.preference,
    gameMode: input.gameMode,
    maxCeilingBitrateBps: input.maxCeilingBitrateBps,
    maxCeilingFps: input.maxCeilingFps,
    receivedBitrateBps:
      typeof input.receivedBitrateBps === 'number' && Number.isFinite(input.receivedBitrateBps)
        ? input.receivedBitrateBps
        : null,
    freezeDelta: input.freezeDelta,
    pliDelta: input.pliDelta,
    decoderStalled: input.decoderStalled,
    decodedFps:
      typeof input.decodedFps === 'number' && Number.isFinite(input.decodedFps)
        ? input.decodedFps
        : null,
  };
  return evalNetworkWasm<
    { prev: RemoteWindowAbrState; input: RemoteWindowAbrStepInput },
    RemoteWindowAbrStepResult
  >('abr_step', { prev, input: normalizedInput });
}

export type RemoteWindowAbrPathKind = 'lan' | 'p2p' | 'relay' | 'unknown';

export function resolveAdaptiveAbrCeilingPolicy(
  pathKind: RemoteWindowAbrPathKind,
  highRes4k: boolean,
  gameMode: boolean,
): { maxCeilingBitrateBps: number; maxCeilingFps: number } {
  return evalNetworkWasm<
    { pathKind: RemoteWindowAbrPathKind; highRes4k: boolean; gameMode: boolean },
    { maxCeilingBitrateBps: number; maxCeilingFps: number }
  >('abr_adaptive_ceiling', { pathKind, highRes4k, gameMode });
}

export type ClientLinkTelemetryKind = 'stalled' | 'congested' | 'degraded' | 'waiting' | 'healthy';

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
  return evalNetworkWasm<
    { prev: ClientLinkTelemetryState; input: ClientLinkTelemetryInput },
    ClientLinkTelemetryResult
  >('abr_link_telemetry', { prev, input });
}
