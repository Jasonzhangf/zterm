// @policy-table
import { makeV3Chip } from '../../chips/v3-chip-wasm.js';
import { isTailscaleEndpointHost } from '../bridge-route-auth-table';
import type {
  AttemptFailure,
  AttemptId,
  BridgeSocketCloseLike,
  BridgeSocketMessageLike,
  FailureDecision,
  TraversalIceCandidateInit,
  TraversalIceCandidateLike,
  TraversalPlanCandidate,
  TraversalResolvedPath,
  TraversalResolvedRelayTransport,
  TraversalRouteHealthRecord,
  TraversalSelectedIcePairDiagnostic,
} from './types';

export const CONNECTING = 0;
export const OPEN = 1;
export const CLOSING = 2;
export const CLOSED = 3;

export const WS_CANDIDATE_TIMEOUT_MS = 1800;
export const DIRECT_FIRST_STAGGER_WINDOW_MS = 600;
export const TAILSCALE_WS_CANDIDATE_TIMEOUT_MS = 1_500;
export const TAILSCALE_LIVENESS_PROBE_TIMEOUT_MS = 1_500;
export const WEBRTC_PRIORITY_HOLD_MS = 1_200;
export const RTC_DIRECT_OPEN_STABILITY_MS = 150;
export const RTC_DIRECT_CANDIDATE_TIMEOUT_MS = 5000 + RTC_DIRECT_OPEN_STABILITY_MS;
export const RTC_DIRECT_FAILURE_RETRY_TIMEOUT_MS = 3000;
export const RTC_RELAY_CANDIDATE_TIMEOUT_MS = 8000;
export const RTC_DISCONNECTED_GRACE_MS = 2500;
export const RTC_DISCONNECTED_NO_SIGNAL_GRACE_MS = 1500;
export const OPEN_CONFIRMATION_TIMEOUT_MS = 3000;
export const RECONNECT_BASE_DELAY_MS = 300;
export const RECONNECT_MAX_DELAY_MS = 5000;

export type TailscaleProbeAction =
  | 'no-tailscale-candidate'
  | 'fallback-to-webrtc'
  | 'defer-for-webrtc'
  | 'use-tailscale';

export interface TailscaleLivenessVerdictRequest {
  readonly hasTailscaleIp: boolean;
  readonly probeResponded: boolean;
  readonly probeRttMs?: number | null;
  readonly probeTimeoutMs?: number;
  readonly webrtcAvailable: boolean;
}

export interface TailscaleLivenessVerdict {
  readonly tailscaleUsable: boolean;
  readonly action: TailscaleProbeAction;
  readonly recordFailure: boolean;
  readonly effectiveTimeoutMs: number;
}

export type RouteCommitAction = 'commit-now' | 'hold-for-higher-rank';

export interface RouteCommitPreferenceRequest {
  readonly candidateRank: number;
  readonly highestInFlightRank: number;
  readonly webrtcInFlight: boolean;
  readonly holdElapsedMs?: number;
}

export interface RouteCommitPreferenceResult {
  readonly action: RouteCommitAction;
  readonly holdMs: number;
}

type TraversalCandidateTimeoutPath =
  | 'lan'
  | 'ipv4'
  | 'ipv6'
  | 'tailscale'
  | 'rtc-direct'
  | 'rtc-relay'
  | 'other';

type TerminateCategory = Extract<FailureDecision, { action: 'terminate' }>['category'];

interface InitialFailureWireReq {
  readonly kind: AttemptFailure['kind'];
  readonly code?: string;
  readonly numericCode?: number;
  readonly reason?: string;
  readonly timer?: string;
  readonly state?: string;
  readonly actualDaemonHostId?: string;
  readonly expectedDaemonHostId?: string;
}

interface InitialFailureWireResp {
  readonly action: 'advance' | 'terminate';
  readonly category?: TerminateCategory;
  readonly description: string;
}

interface IceCandidateEvalResp {
  readonly isTailscale: boolean;
  readonly isIpv6: boolean;
  readonly candidateType: string;
  readonly allowed: boolean;
}

const evalTailscaleLivenessChip = makeV3Chip<
  TailscaleLivenessVerdictRequest,
  TailscaleLivenessVerdict
>('tailscale_liveness_verdict');

const evalRouteCommitPreferenceChip = makeV3Chip<
  RouteCommitPreferenceRequest,
  RouteCommitPreferenceResult
>('route_commit_preference');

const evalRtcDisconnectedGraceChip = makeV3Chip<
  { readonly signalOpen: boolean },
  { readonly graceMs: number }
>('traversal_rtc_disconnected_grace');

const evalReconnectDelayChip = makeV3Chip<
  { readonly attempt: number },
  { readonly delayMs: number }
>('traversal_reconnect_delay');

const evalCandidateTimeoutChip = makeV3Chip<
  {
    readonly kind: 'ws' | 'rtc';
    readonly path: TraversalCandidateTimeoutPath;
    readonly healthStatus?: string;
  },
  { readonly timeoutMs: number }
>('traversal_candidate_timeout');

const evalInitialFailureChip = makeV3Chip<
  InitialFailureWireReq,
  InitialFailureWireResp
>('traversal_initial_failure_classify');

const evalIceCandidateChip = makeV3Chip<
  { readonly candidate: string; readonly address: string },
  IceCandidateEvalResp
>('traversal_ice_candidate_eval');

const evalStripRtcDirectSdpChip = makeV3Chip<
  { readonly sdp: string },
  { readonly sdp: string }
>('traversal_strip_rtc_direct_sdp');

const KNOWN_TIMEOUT_PATHS: Readonly<Record<string, TraversalCandidateTimeoutPath>> = {
  lan: 'lan',
  ipv4: 'ipv4',
  ipv6: 'ipv6',
  tailscale: 'tailscale',
  'rtc-direct': 'rtc-direct',
  'rtc-relay': 'rtc-relay',
};

export function evaluateTailscaleLivenessVerdict(
  request: TailscaleLivenessVerdictRequest,
): TailscaleLivenessVerdict {
  return evalTailscaleLivenessChip({
    hasTailscaleIp: Boolean(request.hasTailscaleIp),
    probeResponded: Boolean(request.probeResponded),
    probeRttMs: request.probeRttMs ?? null,
    probeTimeoutMs: request.probeTimeoutMs ?? TAILSCALE_LIVENESS_PROBE_TIMEOUT_MS,
    webrtcAvailable: Boolean(request.webrtcAvailable),
  });
}

export function evaluateRouteCommitPreference(
  request: RouteCommitPreferenceRequest,
): RouteCommitPreferenceResult {
  return evalRouteCommitPreferenceChip({
    candidateRank: request.candidateRank,
    highestInFlightRank: request.highestInFlightRank,
    webrtcInFlight: Boolean(request.webrtcInFlight),
    holdElapsedMs: request.holdElapsedMs ?? 0,
  });
}

export function resolveRtcDisconnectedGraceMs(signalOpen: boolean): number {
  return evalRtcDisconnectedGraceChip({ signalOpen: Boolean(signalOpen) }).graceMs;
}

export function computeTraversalReconnectDelay(attempt: number): number {
  return evalReconnectDelayChip({ attempt: Math.max(0, Math.floor(attempt || 0)) }).delayMs;
}

export function parseRtcCandidateField(payload: { candidate?: string; address?: string }, offset: -2 | 0): string {
  const trimmedAddress = String(payload.address ?? '').trim();
  const hasAddress = typeof payload.address === 'string' && trimmedAddress.length > 0;
  const parts = String(payload.candidate || '').split(' ');
  const typIndex = parts.indexOf('typ');
  const fromCandidate = (typIndex > 0 && parts[typIndex + offset]) || '';
  return (hasAddress && trimmedAddress) || fromCandidate;
}

export function rtcCandidateAddress(payload: { candidate?: string; address?: string }): string {
  return parseRtcCandidateField(payload, -2);
}

export function rtcCandidateType(payload: { candidate?: string }): string {
  return evalIceCandidateChip({
    candidate: String(payload.candidate || ''),
    address: '',
  }).candidateType;
}

export function normalizeSocketMessageData(data: string | ArrayBuffer | Uint8Array): string | ArrayBuffer {
  const isPassthrough = typeof data === 'string' || data instanceof ArrayBuffer;
  return (isPassthrough && (data as string | ArrayBuffer)) || Uint8Array.from(data as Uint8Array).buffer;
}

export function serializeIceCandidate(candidate: TraversalIceCandidateLike): TraversalIceCandidateInit {
  const hasToJson = typeof candidate.toJSON === 'function';
  return (hasToJson && candidate.toJSON!()) || {
    candidate: candidate.candidate,
    sdpMid: candidate.sdpMid,
    sdpMLineIndex: candidate.sdpMLineIndex,
    usernameFragment: candidate.usernameFragment,
    address: candidate.address,
  };
}

export function isTailscaleIceAddress(value?: string): boolean {
  return Boolean(value && isTailscaleEndpointHost(value));
}

export function isTailscaleIceCandidate(payload: { candidate?: string; address?: string }): boolean {
  return evalIceCandidateChip({
    candidate: String(payload.candidate || ''),
    address: String(payload.address || ''),
  }).isTailscale;
}

function isCandidateAllowedForPlan(
  plan: TraversalPlanCandidate,
  payload: { candidate?: string; address?: string },
): boolean {
  const needsDirectFilter = plan.kind === 'rtc' && plan.path === 'rtc-direct';
  return !needsDirectFilter || evalIceCandidateChip({
    candidate: String(payload.candidate || ''),
    address: String(payload.address || ''),
  }).allowed;
}

export function shouldSignalIceCandidate(plan: TraversalPlanCandidate, payload: { candidate?: string; address?: string }): boolean {
  return isCandidateAllowedForPlan(plan, payload);
}

export function shouldAcceptIceCandidate(plan: TraversalPlanCandidate, payload: { candidate?: string; address?: string }): boolean {
  return isCandidateAllowedForPlan(plan, payload);
}

export function stripRtcDirectSdp(sdp: string): string {
  const notString = typeof sdp !== 'string';
  return (notString && sdp) || evalStripRtcDirectSdpChip({ sdp }).sdp;
}

interface BufferedAmountForLaneFn {
  (lane: 'control' | 'bulk'): number;
}

interface EnableBulkChannelFn {
  (): boolean;
}

interface OnPathFn {
  (
    path: TraversalResolvedPath,
    relayTransport?: TraversalResolvedRelayTransport,
    selectedIcePair?: TraversalSelectedIcePairDiagnostic,
  ): void;
}

export type Backend = {
  readonly readyState: number;
  readonly bufferedAmount: number;
  bufferedAmountForLane?: BufferedAmountForLaneFn;
  send(data: string | ArrayBuffer, lane?: 'control' | 'bulk'): void;
  enableBulkChannel?: EnableBulkChannelFn;
  close(code?: number, reason?: string): void;
  start(handlers: {
    onopen(): void;
    onmessage(event: BridgeSocketMessageLike): void;
    onerror(reason?: string): void;
    onfailure(failure: AttemptFailure): void;
    onclose(event?: BridgeSocketCloseLike): void;
    onpath?: OnPathFn;
  }): void;
};

function throwMissingDeviceId(): never {
  throw new Error('bound-initial RTC signaling URL requires a nonempty deviceId client identity');
}

export function buildInitialRtcAttemptCandidate(
  candidate: Extract<TraversalPlanCandidate, { kind: 'rtc' }>,
  attemptId: AttemptId,
) {
  const signalUrl = new URL(candidate.signalUrl);
  const baseClientIdentity = signalUrl.searchParams.get('deviceId')?.trim() || throwMissingDeviceId();
  signalUrl.searchParams.set('deviceId', `cli:${baseClientIdentity}:attempt:${attemptId}`);
  return {
    ...candidate,
    signalUrl: signalUrl.toString(),
  };
}

export function resolveCandidateTimeoutMs(
  candidate: TraversalPlanCandidate,
  health: TraversalRouteHealthRecord | null,
): number {
  return evalCandidateTimeoutChip({
    kind: candidate.kind,
    path: KNOWN_TIMEOUT_PATHS[candidate.path] ?? 'other',
    healthStatus: health?.status,
  }).timeoutMs;
}

export const ADVANCE_SYSTEM_CODES = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ETIMEDOUT',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'ENOTFOUND',
  'EAI_AGAIN',
  'EPIPE',
]);

export const PROTOCOL_CLOSE_CODES = new Set([1002, 1003, 1007, 1008, 1010]);

interface InitialFailureHelpers {
  readonly advance: FailureDecision;
  terminate(category: TerminateCategory): FailureDecision;
}

interface InitialFailureSpecRow<K extends AttemptFailure['kind']> {
  classify(failure: Extract<AttemptFailure, { kind: K }>, helpers: InitialFailureHelpers): FailureDecision;
  describe(failure: Extract<AttemptFailure, { kind: K }>): string;
}

function toInitialFailureWireRequest(failure: AttemptFailure): InitialFailureWireReq {
  const rec: Record<string, unknown> = { ...failure };
  const rawCode = rec.code;
  const rawStatus = rec.status;
  const strCode = (typeof rawCode === 'string' && rawCode) || undefined;
  const numCode = (typeof rawCode === 'number' && rawCode)
    || (typeof rawStatus === 'number' && rawStatus)
    || undefined;
  return {
    kind: failure.kind,
    code: strCode,
    numericCode: numCode,
    reason: (typeof rec.reason === 'string' && rec.reason) || undefined,
    timer: (typeof rec.timer === 'string' && rec.timer) || undefined,
    state: (typeof rec.state === 'string' && rec.state) || undefined,
    actualDaemonHostId: (typeof rec.actualDaemonHostId === 'string' && rec.actualDaemonHostId) || undefined,
    expectedDaemonHostId: (typeof rec.expectedDaemonHostId === 'string' && rec.expectedDaemonHostId) || undefined,
  };
}

function classifyFailureViaChip(failure: AttemptFailure, helpers: InitialFailureHelpers): FailureDecision {
  const resp = evalInitialFailureChip(toInitialFailureWireRequest(failure));
  const decisionByAction: Readonly<Record<'advance' | 'terminate', FailureDecision>> = {
    advance: helpers.advance,
    terminate: helpers.terminate(resp.category ?? 'unknown'),
  };
  return decisionByAction[resp.action];
}

function describeFailureViaChip(failure: AttemptFailure): string {
  return evalInitialFailureChip(toInitialFailureWireRequest(failure)).description;
}

const SHARED_FAILURE_ROW = {
  classify: classifyFailureViaChip,
  describe: describeFailureViaChip,
};

export const INITIAL_FAILURE_SPEC_TABLE: {
  readonly [K in AttemptFailure['kind']]: InitialFailureSpecRow<K>;
} = {
  system: SHARED_FAILURE_ROW,
  timeout: SHARED_FAILURE_ROW,
  'rtc-state': SHARED_FAILURE_ROW,
  'ws-close': SHARED_FAILURE_ROW,
  http: SHARED_FAILURE_ROW,
  protocol: SHARED_FAILURE_ROW,
  binding: SHARED_FAILURE_ROW,
  'rtc-rejection': SHARED_FAILURE_ROW,
  'mux-rejection': SHARED_FAILURE_ROW,
  unknown: SHARED_FAILURE_ROW,
};

function makeTerminateDecision(failure: AttemptFailure, category: TerminateCategory): FailureDecision {
  return { action: 'terminate', category, failure };
}

export function classifyInitialFailure(failure: AttemptFailure): FailureDecision {
  const row = INITIAL_FAILURE_SPEC_TABLE[failure.kind] as InitialFailureSpecRow<AttemptFailure['kind']>;
  const helpers: InitialFailureHelpers = {
    advance: { action: 'advance', failure },
    terminate(category: TerminateCategory): FailureDecision {
      return makeTerminateDecision(failure, category);
    },
  };
  return row.classify(failure, helpers);
}

export function describeInitialFailure(failure: AttemptFailure): string {
  const row = INITIAL_FAILURE_SPEC_TABLE[failure.kind] as InitialFailureSpecRow<AttemptFailure['kind']>;
  return row.describe(failure);
}
