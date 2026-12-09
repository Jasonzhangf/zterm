/**
 * Pure cross-platform remote-window ABR, baseline-relative RTT congestion,
 * dynamic GOP, and preferred video codec ordering operators.
 *
 * Single owner consumed by Mac, Android, and future desktop/mobile clients
 * (Windows, Web, iPad) so congestion control and codec ranking never diverge.
 */

export const REMOTE_WINDOW_ABR_FPS_LADDER = [5, 8, 10, 15, 18, 24, 30, 60] as const;
export const REMOTE_WINDOW_ABR_GOP_LADDER = [6, 10, 15, 20] as const;
export const REMOTE_WINDOW_SLOW_START_BITRATE_CAP_BPS = 3_000_000;
export type RemoteWindowAbrPreference = 'smooth' | 'balanced' | 'quality';

export type RemoteWindowResolutionMode = 'native' | '2160p' | '1080p' | '720p' | 'half';

export function resolveRemoteWindowResolutionDimensions(
  source: { width: number; height: number },
  mode: RemoteWindowResolutionMode,
): { width: number; height: number } {
  const nativeW = Math.max(2, Math.floor(source.width));
  const nativeH = Math.max(2, Math.floor(source.height));
  const alignEven = (v: number) => Math.max(2, Math.floor(v / 2) * 2);

  if (mode === 'native') {
    return { width: alignEven(nativeW), height: alignEven(nativeH) };
  }
  if (mode === 'half') {
    return { width: alignEven(Math.round(nativeW / 2)), height: alignEven(Math.round(nativeH / 2)) };
  }
  const targetShortEdge = mode === '2160p' ? 2160 : mode === '1080p' ? 1080 : 720;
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
): { width: number; height: number; scale: number } {
  const safeW = Math.max(320, Math.round(baseWidth));
  const safeH = Math.max(240, Math.round(baseHeight));
  // Only `smooth` mode may step down rendering resolution (e.g. to 1080p) under low bitrate.
  // `balanced` and `quality` preserve the requested rendering resolution and shed FPS instead.
  if (preference !== 'smooth') {
    return { width: safeW & ~1, height: safeH & ~1, scale: 1.0 };
  }
  const scale = bitrateBps >= 4_500_000 ? 1.0 : bitrateBps >= 2_200_000 ? 0.75 : 0.5;
  if (scale >= 1.0) {
    return { width: safeW & ~1, height: safeH & ~1, scale: 1.0 };
  }
  const minW = Math.min(safeW, 1280);
  const minH = Math.min(safeH, 720);
  const w = Math.max(minW, Math.round(safeW * scale)) & ~1;
  const h = Math.max(minH, Math.round(safeH * scale)) & ~1;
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
  const {
    routePolicy,
    lossAttribution,
    rttMs,
    baselineRttMs,
    pathLabel,
    routeDegradedStreak,
    alreadyOverridden,
    probes,
  } = params;
  if (routePolicy !== 'auto' || alreadyOverridden) {
    return { switchTo: null, reason: null };
  }
  if (pathLabel?.toLowerCase().includes('relay')) {
    return { switchTo: null, reason: null };
  }
  const degraded = lossAttribution === 'route-degraded'
    || (baselineRttMs !== null && baselineRttMs >= 180)
    || (rttMs !== null && rttMs >= 350);
  // Require a sustained degraded window (~16s / 8 ticks) before tearing down a live
  // direct/Tailscale stream for Relay, preventing transient RTT blips from flapping.
  if (!degraded || routeDegradedStreak < 8) {
    return { switchTo: null, reason: null };
  }
  const relayProbe = probes.find((p) => p.id === 'webrtc-turn-relay');
  if (!relayProbe?.ok || relayProbe.rttMs === null) {
    return { switchTo: null, reason: null };
  }
  const currentObservedRtt = rttMs ?? baselineRttMs ?? 999;
  if (relayProbe.rttMs < currentObservedRtt * 0.75) {
    return {
      switchTo: 'relay-only',
      reason: `当前路由高延迟抖动 (${currentObservedRtt}ms)，Auto 自动切换至 Relay TURN (${relayProbe.rttMs}ms)`,
    };
  }
  return { switchTo: null, reason: null };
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

const CONGESTION_CONFIRM_TICKS = 4;
const SEVERE_CONGESTION_CONFIRM_TICKS = 2;
const RECOVERY_CONFIRM_TICKS = 8;
const GOP_STEP_6S_TICKS = 20;
const GOP_STEP_8S_TICKS = 45;

export type RemoteWindowPreferredCodec = 'auto' | 'h265' | 'hevc' | 'h264' | 'vp9' | 'vp8' | 'av1';

export function updateBaselineRttMs(
  previousBaselineMs: number | null | undefined,
  sampleRttMs: number | null | undefined,
): number | null {
  const prev = typeof previousBaselineMs === 'number' && Number.isFinite(previousBaselineMs) && previousBaselineMs > 0
    ? previousBaselineMs
    : null;
  const sample = typeof sampleRttMs === 'number' && Number.isFinite(sampleRttMs) && sampleRttMs > 0
    ? sampleRttMs
    : null;
  if (sample === null) {
    return prev;
  }
  return prev === null ? sample : Math.min(prev, sample);
}

export function isBaselineRelativeRttSpike(
  rttMs: number | null | undefined,
  baselineRttMs: number | null | undefined,
): boolean {
  if (
    typeof rttMs !== 'number'
    || !Number.isFinite(rttMs)
    || typeof baselineRttMs !== 'number'
    || !Number.isFinite(baselineRttMs)
    || baselineRttMs <= 0
  ) {
    return false;
  }
  return (rttMs - baselineRttMs) >= REMOTE_WINDOW_RTT_SPIKE_DELTA_MS
    && rttMs >= REMOTE_WINDOW_RTT_SPIKE_MIN_MS;
}

export function isBaselineRelativeRttHealthy(
  rttMs: number | null | undefined,
  baselineRttMs: number | null | undefined,
): boolean {
  if (
    typeof rttMs !== 'number'
    || !Number.isFinite(rttMs)
    || typeof baselineRttMs !== 'number'
    || !Number.isFinite(baselineRttMs)
    || baselineRttMs <= 0
  ) {
    return true;
  }
  return (rttMs - baselineRttMs) < REMOTE_WINDOW_RTT_HEALTHY_DELTA_MS;
}

export function resolvePreferredVideoCodecOrder(
  pref: RemoteWindowPreferredCodec | string | null | undefined,
): readonly string[] {
  switch ((pref || 'auto').toLowerCase()) {
    case 'h265':
    case 'hevc':
      return ['H265', 'HEVC', 'H264', 'VP8'];
    case 'h264':
      return ['H264', 'H265', 'HEVC', 'VP8'];
    case 'av1':
      return ['AV1', 'VP8'];
    case 'vp9':
      return ['VP9', 'VP8'];
    case 'vp8':
      return ['VP8'];
    default:
      return ['H265', 'HEVC', 'VP9', 'AV1', 'H264', 'VP8'];
  }
}

export function applyPreferredVideoCodecOrder(
  peerConnection: RTCPeerConnection,
  pref: RemoteWindowPreferredCodec | string | null | undefined,
  options?: { hardwareFirst?: boolean },
): void {
  try {
    if (typeof RTCRtpReceiver === 'undefined' || typeof RTCRtpReceiver.getCapabilities !== 'function') {
      return;
    }
    if (typeof peerConnection.getTransceivers !== 'function') {
      return;
    }
    const caps = RTCRtpReceiver.getCapabilities('video');
    if (!caps?.codecs?.length) {
      return;
    }
    const isAuto = !pref || String(pref).trim().toLowerCase() === 'auto';
    const order = isAuto && options?.hardwareFirst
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
  applyPreferredVideoCodecOrder(peerConnection, options?.preferredCodec, {
    hardwareFirst: options?.hardwareFirst,
  });
  const pending = options?.pendingRemoteIceCandidates;
  if (pending && pending.length > 0) {
    while (pending.length > 0) {
      const candidate = pending.shift();
      if (candidate) {
        await peerConnection.addIceCandidate(candidate).catch(() => {});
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
  /** Highest observed bitrate (bps) that ran cleanly without congestion. */
  measuredCleanBitrateBps: number | null;
  /** Estimated link bandwidth ceiling (bps) learned from congestion overshoot. */
  estimatedCeilingBps: number | null;
  /** Most recent priority-classified loss attribution. */
  lastLossAttribution: RemoteWindowLossAttribution;
  /** Human-readable diagnosis explaining why loss occurred or link is healthy. */
  lastDiagnosis: string;
}

export function createRemoteWindowAbrState(
  initialBitrateBps: number | null = null,
  initialCeilingBps: number | null = null,
): RemoteWindowAbrState {
  const seeded = typeof initialBitrateBps === 'number'
    && Number.isFinite(initialBitrateBps)
    && initialBitrateBps > 0
    ? Math.round(initialBitrateBps)
    : null;
  const seededCeiling = typeof initialCeilingBps === 'number'
    && Number.isFinite(initialCeilingBps)
    && initialCeilingBps > 0
    ? Math.round(initialCeilingBps)
    : null;
  return {
    adaptedBitrateBps: seeded,
    adaptedFps: null,
    adaptedGopSec: null,
    lossStreak: 0,
    cleanStreak: 0,
    gopStableTicks: 0,
    baselineRttMs: null,
    ewmaLossPct: 0,
    measuredCleanBitrateBps: null,
    estimatedCeilingBps: seededCeiling,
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
  /**
   * Trade-off preference under bandwidth pressure only (not a hard ceiling):
   * - `smooth`: favor FPS first under congestion (trim bitrate before FPS)
   * - `quality`: favor clarity/bitrate first under congestion (trim FPS before heavy bitrate cuts)
   * - `balanced`: balanced bitrate + FPS adaptation
   * On healthy links, all preferences smoothly ramp up toward high quality + high FPS.
   */
  preference?: RemoteWindowAbrPreference;
  /** Optional upper bitrate ceiling for smooth upward ramp when the link is healthy. */
  maxCeilingBitrateBps?: number;
  /** Optional upper FPS ceiling for smooth upward ramp when the link is healthy. */
  maxCeilingFps?: number;
  /** Actual observed inbound video bitrate in bps (from WebRTC inbound-rtp). */
  receivedBitrateBps?: number | null;
  /** Video freezes observed since previous stats tick (WebRTC inbound-rtp freezeCount delta). */
  freezeDelta?: number;
  /** PLI keyframe requests sent since previous stats tick (WebRTC inbound-rtp pliCount delta). */
  pliDelta?: number;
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

  if (!congested) {
    return {
      attribution: 'healthy',
      diagnosis: ceilMbps
        ? `链路稳定 (当前 ${reqMbps}Mbps，实测上限 ~${ceilMbps}Mbps，RTT ${rttMs ?? '--'}ms)`
        : `链路稳定 (当前 ${reqMbps}Mbps，RTT ${rttMs ?? '--'}ms)`,
    };
  }
  // Priority 1: Bitrate overshoot (bufferbloat RTT spike or requesting above measured ceiling)
  const overCeiling = estimatedCeilingBps !== null && currentBitrateBps > Math.round(estimatedCeilingBps * 1.08);
  const highRateBufferbloat = rttCongested && currentBitrateBps > 2_500_000;
  if (overCeiling || highRateBufferbloat) {
    return {
      attribution: 'bitrate-overshoot',
      diagnosis: ceilMbps
        ? `策略码率超实测上限: 请求 ${reqMbps}Mbps > 实测上限 ${ceilMbps}Mbps (RTT ${rttMs ?? '--'}ms / 基线 ${baselineRttMs ?? '--'}ms)`
        : `策略码率过高引发缓冲膨胀: 请求 ${reqMbps}Mbps，RTT 飙升至 ${rttMs ?? '--'}ms (基线 ${baselineRttMs ?? '--'}ms)`,
    };
  }
  // Priority 2: Route degraded (even at <= 2.5 Mbps, RTT is spiking or baseline RTT is poor)
  if (rttCongested || (baselineRttMs !== null && baselineRttMs >= 180)) {
    return {
      attribution: 'route-degraded',
      diagnosis: `当前线路抖动/拥塞: 低码率 ${reqMbps}Mbps 下 RTT ${rttMs ?? '--'}ms (基线 ${baselineRttMs ?? '--'}ms)，丢包 ${clampedLoss}%`,
    };
  }
  // Priority 3: Underlying network random loss vs isolated frame freeze
  if (playbackStalled && ewmaLossPct < 0.5 && clampedLoss < 0.5) {
    return {
      attribution: 'network-loss',
      diagnosis: `瞬时卡顿/关键帧恢复: 码率 ${reqMbps}Mbps / RTT ${rttMs ?? '--'}ms，平滑丢包 ${ewmaLossPct}%`,
    };
  }
  return {
    attribution: 'network-loss',
    diagnosis: `底层网络随机丢包: 码率 ${reqMbps}Mbps / RTT ${rttMs ?? '--'}ms 稳定，平滑丢包 ${ewmaLossPct}%`,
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
    maxCeilingBitrateBps,
    maxCeilingFps,
    receivedBitrateBps = null,
    freezeDelta = 0,
    pliDelta = 0,
  } = input;
  const effectiveCeilingBitrateBps = typeof maxCeilingBitrateBps === 'number' && Number.isFinite(maxCeilingBitrateBps)
    ? Math.max(targetBitrateBps, Math.round(maxCeilingBitrateBps))
    : targetBitrateBps;
  const effectiveCeilingFps = typeof maxCeilingFps === 'number' && Number.isFinite(maxCeilingFps)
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
  const playbackStalled = freezeDelta > 0 || pliDelta >= 2;
  const severeCongestion = clampedLoss >= 8.0 || freezeDelta >= 2;
  const congested = ewmaLossPct >= 3.0 || clampedLoss >= 5.0 || rttCongested || playbackStalled;
  const observedGoodBps = typeof receivedBitrateBps === 'number' && Number.isFinite(receivedBitrateBps) && receivedBitrateBps > 200_000
    ? Math.round(receivedBitrateBps)
    : null;
  const measuredCleanBitrateBps = !congested && ewmaLossPct < 1.2 && rttHealthy
    ? Math.max(prev.measuredCleanBitrateBps ?? 0, observedGoodBps ?? currentBitrate)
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

  if (congested) {
    const lossStreak = prev.lossStreak + 1;
    const requiredTicks = severeCongestion ? SEVERE_CONGESTION_CONFIRM_TICKS : CONGESTION_CONFIRM_TICKS;
    if (lossStreak < requiredTicks) {
      return {
        state: {
          ...prev,
          baselineRttMs,
          ewmaLossPct,
          lossStreak,
          cleanStreak: 0,
          gopStableTicks: 0,
          measuredCleanBitrateBps,
          estimatedCeilingBps,
          lastLossAttribution: lossAttribution,
          lastDiagnosis: diagnosis,
        },
        action: 'none',
        nextBitrateBps: currentBitrate,
        nextFps: currentFps,
        nextGopSec: currentGop,
        lossAttribution,
        diagnosis,
      };
    }

    // Preference-biased step-down:
    // - `balanced`: trim BOTH bitrate (-12%) and FPS modestly (1 notch, floor 15fps unless at bitrate floor)
    // - `quality`: shed FPS aggressively first (up to 2 notches on severe loss) while trimming bitrate lightly (-6%)
    // - `smooth`: protect FPS first, trim bitrate (-18%) and only drop FPS near floor/high loss.
    const bitrateFloor = Math.max(400_000, Math.min(1_200_000, Math.round(targetBitrateBps * 0.20)));
    const bitrateDropFactor = preference === 'quality' ? 0.94 : preference === 'smooth' ? 0.82 : 0.88;
    const nextBitrate = Math.max(bitrateFloor, Math.round(currentBitrate * bitrateDropFactor));
    // Learn the practical link ceiling from congestion overshoot so auto-negotiation
    // stops slamming back above what the link can actually sustain.
    estimatedCeilingBps = estimatedCeilingBps === null
      ? nextBitrate
      : Math.min(estimatedCeilingBps, nextBitrate);
    const fpsFloorForPref = preference === 'balanced' && currentBitrate > Math.round(bitrateFloor * 1.25)
      ? 15
      : REMOTE_WINDOW_ABR_FPS_LADDER[0];
    const shouldTrimFps = preference === 'smooth'
      ? (currentBitrate <= Math.round(bitrateFloor * 1.15) || ewmaLossPct >= 7.0)
      : currentFps > fpsFloorForPref;
    const stepDownFps = (fps: number, steps: number): number => {
      let next = fps;
      for (let i = 0; i < steps; i++) {
        const candidate = [...REMOTE_WINDOW_ABR_FPS_LADDER].reverse().find((f) => f < next && f >= fpsFloorForPref);
        if (candidate === undefined) break;
        next = candidate;
      }
      return next;
    };
    const fpsDropSteps = preference === 'quality' && severeCongestion ? 2 : 1;
    const lowerFps = shouldTrimFps
      ? stepDownFps(currentFps, fpsDropSteps)
      : currentFps;
    const lowerGop = [...REMOTE_WINDOW_ABR_GOP_LADDER].reverse().find((g) => g < currentGop) ?? 6;
    const nextGop = userLockedGop ? currentGop : Math.min(currentGop, lowerGop);

    if (lowerFps < currentFps || nextBitrate < currentBitrate || nextGop < currentGop) {
      return {
        state: {
          baselineRttMs,
          ewmaLossPct,
          lossStreak: 0,
          cleanStreak: 0,
          gopStableTicks: 0,
          adaptedFps: lowerFps < targetFps ? lowerFps : null,
          adaptedBitrateBps: nextBitrate < targetBitrateBps ? nextBitrate : null,
          adaptedGopSec: userLockedGop ? prev.adaptedGopSec : nextGop,
          measuredCleanBitrateBps,
          estimatedCeilingBps,
          lastLossAttribution: lossAttribution,
          lastDiagnosis: diagnosis,
        },
        action: 'congestion',
        nextBitrateBps: nextBitrate,
        nextFps: lowerFps,
        nextGopSec: nextGop,
        lossAttribution,
        diagnosis,
        historyKind: 'congestion',
        historyMessage: `${diagnosis} → 温和调整 ${lowerFps}fps · ${(nextBitrate / 1_000_000).toFixed(1)}Mbps · GOP ${nextGop}s`,
      };
    }
    return {
      state: {
        ...prev,
        baselineRttMs,
        ewmaLossPct,
        lossStreak: 0,
        cleanStreak: 0,
        gopStableTicks: 0,
        measuredCleanBitrateBps,
        estimatedCeilingBps,
        lastLossAttribution: lossAttribution,
        lastDiagnosis: diagnosis,
      },
      action: 'none',
      nextBitrateBps: currentBitrate,
      nextFps: currentFps,
      nextGopSec: currentGop,
      lossAttribution,
      diagnosis,
    };
  }

  let gopStableTicks = prev.gopStableTicks;
  let nextGop = currentGop;
  let adaptedGopSec = prev.adaptedGopSec;
  let historyKind: 'congestion' | 'mode' | undefined;
  let historyMessage: string | undefined;

  const linkStable = ewmaLossPct < 1.2 && clampedLoss < 2.0 && rttHealthy;
  if (!userLockedGop && linkStable) {
    gopStableTicks += 1;
    // Long GOP on stable fixed networks [6s, 10s, 15s, 20s] dramatically reduces
    // periodic 4K IDR keyframe bursts while keeping recovery crisp on loss.
    const targetGop = gopStableTicks >= GOP_STEP_8S_TICKS * 2 ? 20
      : gopStableTicks >= GOP_STEP_8S_TICKS ? 15
      : gopStableTicks >= GOP_STEP_6S_TICKS ? 10
      : 6;
    if (targetGop > currentGop) {
      nextGop = targetGop;
      adaptedGopSec = nextGop;
      historyKind = 'mode';
      historyMessage = `网络长期稳定，温和调整 GOP 至 ${nextGop}s`;
    }
  }

  // Respect learned link ceiling during auto-recovery (only relax ceiling slightly
  // after sustained clean stability, preventing sawtooth overshoot). On healthy
  // links, all preferences smoothly ramp up toward high quality + high FPS.
  const effectiveRecoveryCap = estimatedCeilingBps !== null
    ? Math.min(effectiveCeilingBitrateBps, Math.round(estimatedCeilingBps * 1.12))
    : effectiveCeilingBitrateBps;
  const needsBitrateRamp = currentBitrate < effectiveRecoveryCap;
  const needsFpsRamp = currentFps < effectiveCeilingFps;
  const needsRecovery = needsBitrateRamp || needsFpsRamp;
  const gopChanged = nextGop !== currentGop;

  if ((needsRecovery && linkStable) || gopChanged) {
    const cleanStreak = needsRecovery ? prev.cleanStreak + 1 : prev.cleanStreak;
    if (gopChanged || cleanStreak >= RECOVERY_CONFIRM_TICKS) {
      const bitrateStep = Math.min(800_000, Math.max(250_000, Math.round(currentBitrate * 0.12)));
      const raisedBitrate = needsBitrateRamp
        ? Math.min(effectiveRecoveryCap, currentBitrate + bitrateStep)
        : currentBitrate;
      const raisedFps = needsFpsRamp
        ? Math.min(effectiveCeilingFps, REMOTE_WINDOW_ABR_FPS_LADDER.find((f) => f > currentFps) ?? effectiveCeilingFps)
        : currentFps;
      if (estimatedCeilingBps !== null && raisedBitrate > estimatedCeilingBps) {
        estimatedCeilingBps = raisedBitrate;
      }
      return {
        state: {
          baselineRttMs,
          ewmaLossPct,
          lossStreak: 0,
          cleanStreak: cleanStreak >= RECOVERY_CONFIRM_TICKS ? 0 : cleanStreak,
          gopStableTicks,
          adaptedBitrateBps: raisedBitrate === targetBitrateBps ? null : raisedBitrate,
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
    return {
      state: {
        ...prev,
        baselineRttMs,
        ewmaLossPct,
        lossStreak: 0,
        cleanStreak,
        gopStableTicks,
        adaptedGopSec,
        measuredCleanBitrateBps,
        estimatedCeilingBps,
        lastLossAttribution: lossAttribution,
        lastDiagnosis: diagnosis,
      },
      action: 'none',
      nextBitrateBps: currentBitrate,
      nextFps: currentFps,
      nextGopSec: nextGop,
      lossAttribution,
      diagnosis,
    };
  }

  return {
    state: {
      ...prev,
      baselineRttMs,
      ewmaLossPct,
      lossStreak: 0,
      cleanStreak: 0,
      gopStableTicks,
      adaptedGopSec,
      measuredCleanBitrateBps,
      estimatedCeilingBps,
      lastLossAttribution: lossAttribution,
      lastDiagnosis: diagnosis,
    },
    action: 'none',
    nextBitrateBps: currentBitrate,
    nextFps: currentFps,
    nextGopSec: nextGop,
    lossAttribution,
    diagnosis,
  };
}
