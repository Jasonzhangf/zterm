// @policy-table
/**
 * Wave 15 / Path A Wave A3: Declarative WebRTC DataChannel role & RTCStatsReport
 * extraction boundary delegating decisions to zero-import `v3` WASM op `41`.
 */

import { makeV3Chip } from '../chips/v3-chip-wasm.js';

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

const SLOT_WIRE_TO_TS: Readonly<Record<string, WebRtcInputChannelSlot>> = {
  'reliable-input': 'reliableInput',
  'fast-input': 'fastInput',
};

const evalWebRtcDiagChip = makeV3Chip<
  Record<string, unknown>,
  Record<string, unknown>
>('webrtc_diagnostics_eval');

export function resolveWebRtcDataChannelRole(label: string | null | undefined): WebRtcDataChannelRoleSpec | null {
  const out = evalWebRtcDiagChip({
    op: 'data-channel-role',
    label: label ?? null,
  }) as { role: { label: string; slot: string; openEventType: WebRtcInputLaneOpenEventType } | null };
  const role = out.role;
  return (role && {
    label: role.label,
    slot: SLOT_WIRE_TO_TS[role.slot] ?? 'reliableInput',
    openEventType: role.openEventType,
  }) || null;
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

export interface WebRtcStatsExtractRule {
  readonly id: string;
  matches(report: Record<string, unknown>): boolean;
  apply(acc: ExtractedWebRtcStatsSnapshot, report: Record<string, unknown>): void;
}

function finiteNum(v: unknown): number | undefined {
  return (typeof v === 'number' && Number.isFinite(v) && v) || (v === 0 && 0) || undefined;
}

function optString(v: unknown): string | undefined {
  return (typeof v === 'string' && v) || undefined;
}

function matchInboundVideo(r: Record<string, unknown>): boolean {
  return r.type === 'inbound-rtp' && r.kind === 'video';
}

function applyInboundVideo(acc: ExtractedWebRtcStatsSnapshot, r: Record<string, unknown>): void {
  acc.inboundVideoReports.push(r);
}

function matchInboundAudio(r: Record<string, unknown>): boolean {
  return r.type === 'inbound-rtp' && r.kind === 'audio';
}

function applyInboundAudio(acc: ExtractedWebRtcStatsSnapshot, r: Record<string, unknown>): void {
  acc.inboundAudioReports.push(r);
}

function matchCodec(r: Record<string, unknown>): boolean {
  return r.type === 'codec' && typeof r.id === 'string' && typeof r.mimeType === 'string';
}

function applyCodec(acc: ExtractedWebRtcStatsSnapshot, r: Record<string, unknown>): void {
  acc.codecs.set(String(r.id), String(r.mimeType));
}

function matchOutboundRtp(r: Record<string, unknown>): boolean {
  return r.type === 'outbound-rtp';
}

function applyNoop(_acc: ExtractedWebRtcStatsSnapshot, _r: Record<string, unknown>): void {
  return undefined;
}

function matchTransport(r: Record<string, unknown>): boolean {
  return r.type === 'transport' && typeof r.selectedCandidatePairId === 'string';
}

function matchCandidatePair(r: Record<string, unknown>): boolean {
  return r.type === 'candidate-pair' && typeof r.id === 'string';
}

function applyCandidatePair(acc: ExtractedWebRtcStatsSnapshot, r: Record<string, unknown>): void {
  const id = String(r.id);
  acc.candidatePairs.set(id, {
    id,
    selected: Boolean(r.selected),
    nominated: Boolean(r.nominated),
    state: optString(r.state),
    currentRoundTripTime: finiteNum(r.currentRoundTripTime),
    availableIncomingBitrate: finiteNum(r.availableIncomingBitrate),
    bytesSent: finiteNum(r.bytesSent),
    localCandidateId: optString(r.localCandidateId) ?? ((Boolean(r.localCandidateId) && String(r.localCandidateId)) || undefined),
    remoteCandidateId: optString(r.remoteCandidateId) ?? ((Boolean(r.remoteCandidateId) && String(r.remoteCandidateId)) || undefined),
  });
}

function matchIceCandidate(r: Record<string, unknown>): boolean {
  return (r.type === 'local-candidate' || r.type === 'remote-candidate') && typeof r.id === 'string';
}

function applyIceCandidate(acc: ExtractedWebRtcStatsSnapshot, r: Record<string, unknown>): void {
  const id = String(r.id);
  acc.candidates.set(id, {
    id,
    address: optString(r.address),
    ip: optString(r.ip),
    candidateType: optString(r.candidateType),
  });
}

export const WEBRTC_STATS_REPORT_EXTRACT_TABLE: readonly WebRtcStatsExtractRule[] = [
  { id: 'inbound-video-rtp', matches: matchInboundVideo, apply: applyInboundVideo },
  { id: 'inbound-audio-rtp', matches: matchInboundAudio, apply: applyInboundAudio },
  { id: 'codec', matches: matchCodec, apply: applyCodec },
  { id: 'outbound-rtp', matches: matchOutboundRtp, apply: applyNoop },
  { id: 'transport', matches: matchTransport, apply: applyNoop },
  { id: 'candidate-pair', matches: matchCandidatePair, apply: applyCandidatePair },
  { id: 'ice-candidate', matches: matchIceCandidate, apply: applyIceCandidate },
];

interface PairPredicate {
  (pair: ExtractedCandidatePairStat): boolean;
}

function isNominatedSucceeded(p: ExtractedCandidatePairStat): boolean {
  return p.nominated && p.state === 'succeeded';
}

function isSelectedPair(p: ExtractedCandidatePairStat): boolean {
  return p.selected;
}

function isSucceededPair(p: ExtractedCandidatePairStat): boolean {
  return p.state === 'succeeded';
}

export const CANDIDATE_PAIR_FALLBACK_PRIORITY_TABLE: ReadonlyArray<PairPredicate> = [
  isNominatedSucceeded,
  isSelectedPair,
  isSucceededPair,
];

function toWireStatsReport(report: Record<string, unknown>): Record<string, unknown> {
  return {
    reportType: String(report.type ?? ''),
    id: optString(report.id) ?? null,
    kind: optString(report.kind) ?? null,
    bytesReceived: finiteNum(report.bytesReceived) ?? null,
    bytesSent: finiteNum(report.bytesSent) ?? null,
    packetsLost: finiteNum(report.packetsLost) ?? null,
    packetsReceived: finiteNum(report.packetsReceived) ?? null,
    freezeCount: finiteNum(report.freezeCount) ?? null,
    pliCount: finiteNum(report.pliCount) ?? null,
    framesDecoded: finiteNum(report.framesDecoded) ?? null,
    framesDropped: finiteNum(report.framesDropped) ?? null,
    framesPerSecond: finiteNum(report.framesPerSecond) ?? null,
    frameWidth: finiteNum(report.frameWidth) ?? null,
    frameHeight: finiteNum(report.frameHeight) ?? null,
    jitter: finiteNum(report.jitter) ?? null,
    jitterBufferDelay: finiteNum(report.jitterBufferDelay) ?? null,
    jitterBufferEmittedCount: finiteNum(report.jitterBufferEmittedCount) ?? null,
    concealedSamples: finiteNum(report.concealedSamples) ?? null,
    totalSamplesReceived: finiteNum(report.totalSamplesReceived) ?? null,
    codecId: optString(report.codecId) ?? null,
    mimeType: optString(report.mimeType) ?? null,
    selectedCandidatePairId: optString(report.selectedCandidatePairId) ?? null,
    selected: Boolean(report.selected),
    nominated: Boolean(report.nominated),
    state: optString(report.state) ?? null,
    currentRoundTripTime: finiteNum(report.currentRoundTripTime) ?? null,
    availableIncomingBitrate: finiteNum(report.availableIncomingBitrate) ?? null,
    localCandidateId: (report.localCandidateId && String(report.localCandidateId)) || null,
    remoteCandidateId: (report.remoteCandidateId && String(report.remoteCandidateId)) || null,
    address: optString(report.address) ?? null,
    ip: optString(report.ip) ?? null,
    candidateType: optString(report.candidateType) ?? null,
  };
}

interface StatsCollectionHandler {
  (acc: ExtractedWebRtcStatsSnapshot, r: Record<string, unknown>): void;
}

const APPLY_COLLECTION_BY_KEY: Readonly<Record<string, StatsCollectionHandler>> = {
  'inbound-rtp:video': applyInboundVideo,
  'inbound-rtp:audio': applyInboundAudio,
  'codec:': applyCodec,
  'candidate-pair:': applyCandidatePair,
  'local-candidate:': applyIceCandidate,
  'remote-candidate:': applyIceCandidate,
};

function statsCollectionKey(r: Record<string, unknown>): string {
  const rType = String(r.type ?? '');
  const rKind = (rType === 'inbound-rtp' && String(r.kind ?? '')) || '';
  return `${rType}:${rKind}`;
}

function hydrateReportCollections(acc: ExtractedWebRtcStatsSnapshot, report: Record<string, unknown>): void {
  const handler = APPLY_COLLECTION_BY_KEY[statsCollectionKey(report)];
  handler?.(acc, report);
}

interface StatsReportCallback {
  (report: Record<string, unknown>): void;
}

interface StatsForEachSource {
  forEach(cb: StatsReportCallback): void;
}

export function extractWebRtcStatsSnapshot(stats: StatsForEachSource): ExtractedWebRtcStatsSnapshot {
  const rawReports: Array<Record<string, unknown>> = [];
  function collectReport(report: Record<string, unknown>): void {
    rawReports.push(report);
  }
  stats.forEach(collectReport);
  const wasmStats = evalWebRtcDiagChip({
    op: 'extract-stats',
    reports: Array.from(rawReports, toWireStatsReport),
  }) as Omit<
    ExtractedWebRtcStatsSnapshot,
    'candidatePairs' | 'candidates' | 'inboundVideoReports' | 'inboundAudioReports' | 'codecs'
  >;
  const acc: ExtractedWebRtcStatsSnapshot = {
    bytesRecv: wasmStats.bytesRecv,
    bytesSent: wasmStats.bytesSent,
    packetsLost: wasmStats.packetsLost,
    packetsRecv: wasmStats.packetsRecv,
    freezeCount: wasmStats.freezeCount,
    pliCount: wasmStats.pliCount,
    framesDecoded: wasmStats.framesDecoded,
    framesDropped: wasmStats.framesDropped,
    fps: wasmStats.fps,
    width: wasmStats.width,
    height: wasmStats.height,
    audioBytesRecv: wasmStats.audioBytesRecv,
    audioPacketsLost: wasmStats.audioPacketsLost,
    audioPacketsRecv: wasmStats.audioPacketsRecv,
    audioJitterMs: wasmStats.audioJitterMs,
    audioJitterBufferDelayMs: wasmStats.audioJitterBufferDelayMs,
    audioConcealedRatio: wasmStats.audioConcealedRatio,
    audioCodec: wasmStats.audioCodec,
    selectedCandidatePairId: wasmStats.selectedCandidatePairId,
    candidatePairs: new Map(),
    candidates: new Map(),
    inboundVideoReports: [],
    inboundAudioReports: [],
    codecs: new Map(),
  };
  function hydrateOne(report: Record<string, unknown>): void {
    hydrateReportCollections(acc, report);
  }
  rawReports.forEach(hydrateOne);
  return acc;
}

function pairAsReportRecord(pair: ExtractedCandidatePairStat): Record<string, unknown> {
  return toWireStatsReport({ type: 'candidate-pair', ...pair });
}

export function resolveActiveWebRtcCandidatePair(
  snapshot: Pick<ExtractedWebRtcStatsSnapshot, 'selectedCandidatePairId' | 'candidatePairs'>,
  explicitPairId?: string | null,
): ExtractedCandidatePairStat | undefined {
  const out = evalWebRtcDiagChip({
    op: 'active-candidate-pair',
    reports: Array.from(snapshot.candidatePairs.values(), pairAsReportRecord),
    explicitPairId: explicitPairId ?? snapshot.selectedCandidatePairId ?? null,
  }) as { pair: ExtractedCandidatePairStat | null };
  return (out.pair && snapshot.candidatePairs.get(out.pair.id)) ?? out.pair ?? undefined;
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
  const out = evalWebRtcDiagChip({
    op: 'peer-state-action',
    connectionState: connectionState ?? null,
  }) as { action: WebRtcPeerConnectionLifecycleAction };
  return out.action;
}
