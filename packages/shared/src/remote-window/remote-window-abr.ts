/**
 * Pure cross-platform remote-window ABR, baseline-relative RTT congestion,
 * dynamic GOP, and preferred video codec ordering operators.
 *
 * Single owner consumed by Mac, Android, and future desktop/mobile clients
 * (Windows, Web, iPad) so congestion control and codec ranking never diverge.
 */

export const REMOTE_WINDOW_ABR_FPS_LADDER = [10, 15, 18, 24, 30] as const;

export const REMOTE_WINDOW_RTT_SPIKE_DELTA_MS = 120;
export const REMOTE_WINDOW_RTT_SPIKE_MIN_MS = 180;
export const REMOTE_WINDOW_RTT_HEALTHY_DELTA_MS = 80;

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

export interface RemoteWindowAbrState {
  adaptedBitrateBps: number | null;
  adaptedFps: number | null;
  adaptedGopSec: number | null;
  lossStreak: number;
  cleanStreak: number;
  gopStableTicks: number;
  baselineRttMs: number | null;
}

export function createRemoteWindowAbrState(): RemoteWindowAbrState {
  return {
    adaptedBitrateBps: null,
    adaptedFps: null,
    adaptedGopSec: null,
    lossStreak: 0,
    cleanStreak: 0,
    gopStableTicks: 0,
    baselineRttMs: null,
  };
}

export interface RemoteWindowAbrStepInput {
  packetLossPct: number;
  rttMs: number | null;
  targetBitrateBps: number;
  targetFps: number;
  baseGopSec: number;
  userLockedGop: boolean;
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
  historyKind?: 'congestion' | 'mode';
  historyMessage?: string;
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
    freezeDelta = 0,
    pliDelta = 0,
  } = input;
  const baselineRttMs = updateBaselineRttMs(prev.baselineRttMs, rttMs);
  const currentGop = prev.adaptedGopSec ?? baseGopSec;
  const currentFps = prev.adaptedFps ?? targetFps;
  const currentBitrate = prev.adaptedBitrateBps ?? targetBitrateBps;

  const rttCongested = isBaselineRelativeRttSpike(rttMs, baselineRttMs);
  const rttHealthy = isBaselineRelativeRttHealthy(rttMs, baselineRttMs);
  const playbackStalled = freezeDelta > 0 || pliDelta >= 2;
  const congested = packetLossPct >= 2.0 || rttCongested || playbackStalled;

  if (congested) {
    const lossStreak = prev.lossStreak + 1;
    if (lossStreak < 2) {
      return {
        state: {
          ...prev,
          baselineRttMs,
          lossStreak,
          cleanStreak: 0,
          gopStableTicks: 0,
        },
        action: 'none',
        nextBitrateBps: currentBitrate,
        nextFps: currentFps,
        nextGopSec: currentGop,
      };
    }

    // Bitrate-first congestion control: trim bitrate first to shrink frame bursts
    // while keeping motion smooth (30fps); only reduce FPS once bitrate is near its floor
    // or loss is severe.
    const bitrateFloor = Math.max(400_000, Math.round(targetBitrateBps * 0.30));
    const nextBitrate = Math.max(bitrateFloor, Math.round(currentBitrate * 0.78));
    const shouldTrimFps = currentBitrate <= Math.round(bitrateFloor * 1.15) || packetLossPct >= 7.0;
    const lowerFps = shouldTrimFps
      ? ([...REMOTE_WINDOW_ABR_FPS_LADDER].reverse().find((f) => f < currentFps) ?? Math.min(10, currentFps))
      : currentFps;
    const nextGop = userLockedGop ? currentGop : 4;

    if (lowerFps < currentFps || nextBitrate < currentBitrate || nextGop < currentGop) {
      return {
        state: {
          baselineRttMs,
          lossStreak: 0,
          cleanStreak: 0,
          gopStableTicks: 0,
          adaptedFps: lowerFps < targetFps ? lowerFps : null,
          adaptedBitrateBps: nextBitrate < targetBitrateBps ? nextBitrate : null,
          adaptedGopSec: userLockedGop ? prev.adaptedGopSec : nextGop,
        },
        action: 'congestion',
        nextBitrateBps: nextBitrate,
        nextFps: lowerFps,
        nextGopSec: nextGop,
        historyKind: 'congestion',
        historyMessage: `丢包 ${packetLossPct}% / RTT ${rttMs ?? '--'}ms (基线 ${baselineRttMs ?? '--'}ms)，平滑调整 ${lowerFps}fps · ${(nextBitrate / 1_000_000).toFixed(1)}Mbps · GOP ${nextGop}s`,
      };
    }
    return {
      state: {
        ...prev,
        baselineRttMs,
        lossStreak: 0,
        cleanStreak: 0,
        gopStableTicks: 0,
      },
      action: 'none',
      nextBitrateBps: currentBitrate,
      nextFps: currentFps,
      nextGopSec: currentGop,
    };
  }

  let gopStableTicks = prev.gopStableTicks;
  let nextGop = currentGop;
  let adaptedGopSec = prev.adaptedGopSec;
  let historyKind: 'congestion' | 'mode' | undefined;
  let historyMessage: string | undefined;

  if (!userLockedGop && packetLossPct < 1.5 && rttHealthy) {
    gopStableTicks += 1;
    const narrowBoost = prev.adaptedBitrateBps !== null ? 2 : 1;
    const effectiveTicks = gopStableTicks * narrowBoost;
    const targetGop = effectiveTicks >= 50 ? 20
      : effectiveTicks >= 35 ? 16
      : effectiveTicks >= 20 ? 12
      : effectiveTicks >= 10 ? 8
      : 4;
    if (targetGop > currentGop) {
      nextGop = targetGop;
      adaptedGopSec = nextGop;
      historyKind = 'mode';
      historyMessage = `网络持续稳定，动态拉长 GOP 至 ${nextGop}s 以提升画质`;
    }
  }

  const needsRecovery = prev.adaptedBitrateBps !== null || (prev.adaptedFps !== null && prev.adaptedFps < targetFps);
  const gopChanged = nextGop !== currentGop;

  if ((needsRecovery && packetLossPct < 1.5 && rttHealthy) || gopChanged) {
    const cleanStreak = needsRecovery ? prev.cleanStreak + 1 : prev.cleanStreak;
    if (gopChanged || cleanStreak >= 2) {
      const raisedBitrate = needsRecovery
        ? Math.min(targetBitrateBps, Math.max(currentBitrate + 1_500_000, Math.round(currentBitrate * 1.25)))
        : currentBitrate;
      const raisedFps = needsRecovery
        ? Math.min(targetFps, REMOTE_WINDOW_ABR_FPS_LADDER.find((f) => f > currentFps) ?? targetFps)
        : currentFps;
      return {
        state: {
          baselineRttMs,
          lossStreak: 0,
          cleanStreak: cleanStreak >= 2 ? 0 : cleanStreak,
          gopStableTicks,
          adaptedBitrateBps: raisedBitrate >= targetBitrateBps ? null : raisedBitrate,
          adaptedFps: raisedFps >= targetFps ? null : raisedFps,
          adaptedGopSec,
        },
        action: 'recover-or-gop',
        nextBitrateBps: raisedBitrate,
        nextFps: raisedFps,
        nextGopSec: nextGop,
        historyKind,
        historyMessage,
      };
    }
    return {
      state: {
        ...prev,
        baselineRttMs,
        lossStreak: 0,
        cleanStreak,
        gopStableTicks,
        adaptedGopSec,
      },
      action: 'none',
      nextBitrateBps: currentBitrate,
      nextFps: currentFps,
      nextGopSec: nextGop,
    };
  }

  return {
    state: {
      ...prev,
      baselineRttMs,
      lossStreak: 0,
      cleanStreak: 0,
      gopStableTicks,
      adaptedGopSec,
    },
    action: 'none',
    nextBitrateBps: currentBitrate,
    nextFps: currentFps,
    nextGopSec: nextGop,
  };
}
