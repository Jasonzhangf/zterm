// @policy-table
/**
 * Wave 15: Declarative WebRTC DataChannel role & RTCStatsReport extraction tables.
 * Single source of truth shared across Mac desktop (`MacRemoteWindowClient`) and
 * Android/Web (`remote-window-receiver-runtime`), eliminating duplicated imperative
 * stats loops and DataChannel label branches.
 */

export type WebRtcInputChannelSlot = 'reliableInput' | 'fastInput';
export type WebRtcInputLaneOpenEventType = 'RELIABLE_DC_OPENED' | 'FAST_DC_OPENED';

export interface WebRtcDataChannelRoleSpec {
  readonly label: string;
  readonly slot: WebRtcInputChannelSlot;
  readonly openEventType: WebRtcInputLaneOpenEventType;
}

export const WEBRTC_DATA_CHANNEL_ROLE_TABLE: Readonly<Record<string, WebRtcDataChannelRoleSpec>> = {
  'zterm-input': {
    label: 'zterm-input',
    slot: 'reliableInput',
    openEventType: 'RELIABLE_DC_OPENED',
  },
  'zterm-input-fast': {
    label: 'zterm-input-fast',
    slot: 'fastInput',
    openEventType: 'FAST_DC_OPENED',
  },
};

export function resolveWebRtcDataChannelRole(label: string | null | undefined): WebRtcDataChannelRoleSpec | null {
return (!label) ? (null) : (WEBRTC_DATA_CHANNEL_ROLE_TABLE[label] ?? null);
}

export interface ExtractedCandidatePairStat {
  readonly id: string;
  readonly selected: boolean;
  readonly nominated: boolean;
  readonly state?: string;
  readonly currentRoundTripTime?: number;
  readonly availableIncomingBitrate?: number;
  readonly bytesSent?: number;
  readonly localCandidateId?: string;
  readonly remoteCandidateId?: string;
}

export interface ExtractedCandidateStat {
  readonly id: string;
  readonly address?: string;
  readonly ip?: string;
  readonly candidateType?: string;
}

export interface ExtractedWebRtcStatsSnapshot {
  bytesRecv: number;
  bytesSent: number;
  packetsLost: number;
  packetsRecv: number;
  freezeCount: number;
  pliCount: number;
  framesDecoded: number;
  framesDropped: number;
  fps: number | null;
  width: number;
  height: number;
  audioBytesRecv: number;
  audioPacketsLost: number;
  audioPacketsRecv: number;
  audioJitterMs: number | null;
  audioJitterBufferDelayMs: number | null;
  audioConcealedRatio: number | null;
  audioCodec: string | null;
  selectedCandidatePairId: string | null;
  readonly candidatePairs: Map<string, ExtractedCandidatePairStat>;
  readonly candidates: Map<string, ExtractedCandidateStat>;
  readonly inboundVideoReports: Array<Record<string, unknown>>;
  readonly inboundAudioReports: Array<Record<string, unknown>>;
  readonly codecs: Map<string, string>;
}

type StatsReportMutator = (acc: ExtractedWebRtcStatsSnapshot, report: Record<string, unknown>) => void;

export interface WebRtcStatsExtractRule {
  readonly id: string;
  readonly matches: (report: Record<string, unknown>) => boolean;
  readonly apply: StatsReportMutator;
}

const finiteNum = (v: unknown): number | undefined =>
  typeof v === 'number' && Number.isFinite(v) ? v : undefined;

export const WEBRTC_STATS_REPORT_EXTRACT_TABLE: readonly WebRtcStatsExtractRule[] = [
  {
    id: 'inbound-video-rtp',
    matches: (r) => r.type === 'inbound-rtp' && r.kind === 'video',
    apply: (acc, r) => {
      acc.inboundVideoReports.push(r);
      acc.bytesRecv += Number(r.bytesReceived ?? 0);
      acc.packetsLost += Number(r.packetsLost ?? 0);
      acc.packetsRecv += Number(r.packetsReceived ?? 0);
      acc.freezeCount += Number(r.freezeCount ?? 0);
      acc.pliCount += Number(r.pliCount ?? 0);
      acc.framesDecoded += Number(r.framesDecoded ?? 0);
      acc.framesDropped += Number(r.framesDropped ?? 0);
      const fps = finiteNum(r.framesPerSecond);
      ((fps !== undefined) ? (() => { acc.fps = Math.round(fps); })() : undefined);
      const fw = finiteNum(r.frameWidth);
      ((fw !== undefined) ? (() => { acc.width = fw; })() : undefined);
      const fh = finiteNum(r.frameHeight);
      ((fh !== undefined) ? (() => { acc.height = fh; })() : undefined);
    },
  },
  {
    id: 'inbound-audio-rtp',
    matches: (r) => r.type === 'inbound-rtp' && r.kind === 'audio',
    apply: (acc, r) => {
      acc.inboundAudioReports.push(r);
      acc.audioBytesRecv += Number(r.bytesReceived ?? 0);
      acc.audioPacketsLost += Number(r.packetsLost ?? 0);
      acc.audioPacketsRecv += Number(r.packetsReceived ?? 0);
      const jitter = finiteNum(r.jitter);
      acc.audioJitterMs = jitter !== undefined ? jitter * 1000 : acc.audioJitterMs;
      const jbDelay = finiteNum(r.jitterBufferDelay);
      const jbEmitted = finiteNum(r.jitterBufferEmittedCount);
      acc.audioJitterBufferDelayMs = (jbDelay !== undefined && jbEmitted !== undefined && jbEmitted > 0)
        ? (jbDelay / jbEmitted) * 1000
        : acc.audioJitterBufferDelayMs;
      const concealed = finiteNum(r.concealedSamples);
      const totalSamples = finiteNum(r.totalSamplesReceived);
      acc.audioConcealedRatio = (concealed !== undefined && totalSamples !== undefined && totalSamples > 0)
        ? concealed / totalSamples
        : acc.audioConcealedRatio;
      const mime = typeof r.codecId === 'string' ? acc.codecs.get(r.codecId) : undefined;
      acc.audioCodec = mime ?? acc.audioCodec;
    },
  },
  {
    id: 'codec',
    matches: (r) => r.type === 'codec' && typeof r.id === 'string' && typeof r.mimeType === 'string',
    apply: (acc, r) => {
      const id = String(r.id);
      const mime = String(r.mimeType);
      acc.codecs.set(id, mime);
      acc.audioCodec = acc.inboundAudioReports.some((a) => a.codecId === id) ? mime : acc.audioCodec;
    },
  },
  {
    id: 'outbound-rtp',
    matches: (r) => r.type === 'outbound-rtp',
    apply: (acc, r) => {
      acc.bytesSent += Number(r.bytesSent ?? 0);
    },
  },
  {
    id: 'transport',
    matches: (r) => r.type === 'transport' && typeof r.selectedCandidatePairId === 'string',
    apply: (acc, r) => {
      acc.selectedCandidatePairId = String(r.selectedCandidatePairId);
    },
  },
  {
    id: 'candidate-pair',
    matches: (r) => r.type === 'candidate-pair' && typeof r.id === 'string',
    apply: (acc, r) => {
      const id = String(r.id);
      acc.candidatePairs.set(id, {
        id,
        selected: Boolean(r.selected),
        nominated: Boolean(r.nominated),
        state: typeof r.state === 'string' ? r.state : undefined,
        currentRoundTripTime: finiteNum(r.currentRoundTripTime),
        availableIncomingBitrate: finiteNum(r.availableIncomingBitrate),
        bytesSent: finiteNum(r.bytesSent),
        localCandidateId: r.localCandidateId ? String(r.localCandidateId) : undefined,
        remoteCandidateId: r.remoteCandidateId ? String(r.remoteCandidateId) : undefined,
      });
    },
  },
  {
    id: 'ice-candidate',
    matches: (r) => (r.type === 'local-candidate' || r.type === 'remote-candidate') && typeof r.id === 'string',
    apply: (acc, r) => {
      const id = String(r.id);
      acc.candidates.set(id, {
        id,
        address: typeof r.address === 'string' ? r.address : undefined,
        ip: typeof r.ip === 'string' ? r.ip : undefined,
        candidateType: typeof r.candidateType === 'string' ? r.candidateType : undefined,
      });
    },
  },
];

export const CANDIDATE_PAIR_FALLBACK_PRIORITY_TABLE: ReadonlyArray<(pair: ExtractedCandidatePairStat) => boolean> = [
  (p) => p.nominated && p.state === 'succeeded',
  (p) => p.selected,
  (p) => p.state === 'succeeded',
];

export function extractWebRtcStatsSnapshot(
  stats: { forEach: (cb: (report: Record<string, unknown>) => void) => void },
): ExtractedWebRtcStatsSnapshot {
  const acc: ExtractedWebRtcStatsSnapshot = {
    bytesRecv: 0,
    bytesSent: 0,
    packetsLost: 0,
    packetsRecv: 0,
    freezeCount: 0,
    pliCount: 0,
    framesDecoded: 0,
    framesDropped: 0,
    fps: null,
    width: 0,
    height: 0,
    audioBytesRecv: 0,
    audioPacketsLost: 0,
    audioPacketsRecv: 0,
    audioJitterMs: null,
    audioJitterBufferDelayMs: null,
    audioConcealedRatio: null,
    audioCodec: null,
    selectedCandidatePairId: null,
    candidatePairs: new Map(),
    candidates: new Map(),
    inboundVideoReports: [],
    inboundAudioReports: [],
    codecs: new Map(),
  };
  stats.forEach((report) => {
    const rule = WEBRTC_STATS_REPORT_EXTRACT_TABLE.find((entry) => entry.matches(report));
    rule?.apply(acc, report);
  });
  return acc;
}

export function resolveActiveWebRtcCandidatePair(
  snapshot: Pick<ExtractedWebRtcStatsSnapshot, 'selectedCandidatePairId' | 'candidatePairs'>,
  explicitPairId?: string | null,
): ExtractedCandidatePairStat | undefined {
  const pairId = explicitPairId ?? snapshot.selectedCandidatePairId;
  for (let __policyOnce1 = (pairId) ? 1 : 0; __policyOnce1-- > 0;) {
    const direct = snapshot.candidatePairs.get(pairId!);
    for (let __policyOnce4 = (direct) ? 1 : 0; __policyOnce4-- > 0;) { return direct; }
  }
  const all = Array.from(snapshot.candidatePairs.values());
  for (const predicate of CANDIDATE_PAIR_FALLBACK_PRIORITY_TABLE) {
    const matched = all.find(predicate);
    for (let __policyOnce5 = (matched) ? 1 : 0; __policyOnce5-- > 0;) { return matched; }
  }
  return undefined;
}

export type WebRtcPeerConnectionLifecycleAction =
  | 'clear-grace'
  | 'start-grace'
  | 'fail-immediately'
  | 'ignore';

export const WEBRTC_DISCONNECTED_GRACE_MS = 1_200;

export const WEBRTC_PEER_CONNECTION_STATE_ACTION_TABLE: Readonly<
  Record<string, WebRtcPeerConnectionLifecycleAction>
> = {
  connected: 'clear-grace',
  completed: 'clear-grace',
  disconnected: 'start-grace',
  failed: 'fail-immediately',
  closed: 'fail-immediately',
  new: 'ignore',
  connecting: 'ignore',
};

export function resolveWebRtcPeerConnectionStateAction(
  connectionState: string | null | undefined,
): WebRtcPeerConnectionLifecycleAction {
return (!connectionState) ? (() => { return 'ignore' as WebRtcPeerConnectionLifecycleAction; })() : (() => WEBRTC_PEER_CONNECTION_STATE_ACTION_TABLE[connectionState] ?? 'ignore')();
}
