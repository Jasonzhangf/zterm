// @policy-table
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
export const TAILSCALE_WS_CANDIDATE_TIMEOUT_MS = 2_000;
export const RTC_DIRECT_OPEN_STABILITY_MS = 150;
export const RTC_DIRECT_CANDIDATE_TIMEOUT_MS = 5000 + RTC_DIRECT_OPEN_STABILITY_MS;
export const RTC_DIRECT_FAILURE_RETRY_TIMEOUT_MS = 3000;
export const RTC_RELAY_CANDIDATE_TIMEOUT_MS = 8000;
export const RTC_DISCONNECTED_GRACE_MS = 2500;
export const RTC_DISCONNECTED_NO_SIGNAL_GRACE_MS = 1500;
export const OPEN_CONFIRMATION_TIMEOUT_MS = 3000;
export const RECONNECT_BASE_DELAY_MS = 300;
export const RECONNECT_MAX_DELAY_MS = 5000;

// @table:decisions id=traversal_socket_helpers.rtc_disconnected_grace_rows object=TransportMux module=traversal_socket_helpers
const RTC_DISCONNECTED_GRACE_ROWS = [
  { signalOpen: true, graceMs: RTC_DISCONNECTED_GRACE_MS },
  { signalOpen: false, graceMs: RTC_DISCONNECTED_NO_SIGNAL_GRACE_MS },
] as const;

export function resolveRtcDisconnectedGraceMs(signalOpen: boolean): number {
  return RTC_DISCONNECTED_GRACE_ROWS.find((row) => row.signalOpen === signalOpen)!.graceMs;
}

export function computeTraversalReconnectDelay(attempt: number) {
  return Math.min(RECONNECT_MAX_DELAY_MS, RECONNECT_BASE_DELAY_MS * 2 ** Math.max(0, attempt));
}

export function parseRtcCandidateField(payload: { candidate?: string; address?: string }, offset: -2 | 0) {
  return typeof payload.address === 'string' && payload.address.trim()
    ? payload.address.trim()
    : (() => {
      const parts = String(payload.candidate || '').split(' ');
      const typIndex = parts.indexOf('typ');
      return typIndex <= 0 ? '' : parts[typIndex + offset] || '';
    })();
}

export function rtcCandidateAddress(payload: { candidate?: string; address?: string }) {
  return parseRtcCandidateField(payload, -2);
}

export function rtcCandidateType(payload: { candidate?: string }) {
  const parts = String(payload.candidate || '').split(' ');
  const typIndex = parts.indexOf('typ');
  return typIndex > 0 ? parts[typIndex + 1] : '';
}

export function normalizeSocketMessageData(data: string | ArrayBuffer | Uint8Array) {
  return typeof data === 'string' || data instanceof ArrayBuffer
    ? data
    : Uint8Array.from(data).buffer;
}

export function serializeIceCandidate(candidate: TraversalIceCandidateLike): TraversalIceCandidateInit {
  return typeof candidate.toJSON === 'function'
    ? candidate.toJSON()
    : {
      candidate: candidate.candidate,
      sdpMid: candidate.sdpMid,
      sdpMLineIndex: candidate.sdpMLineIndex,
      usernameFragment: candidate.usernameFragment,
      address: candidate.address,
    };
}

export function isTailscaleIceAddress(value?: string) {
  return Boolean(value && isTailscaleEndpointHost(value));
}

export function isTailscaleIceCandidate(payload: { candidate?: string; address?: string }) {
  const raw = String(payload.candidate || payload.address || '');
  return /100\.(6[4-9]|[7-9][0-9]|1[01][0-9]|12[0-7])\.|fd7a:115c:a1e0:/i.test(raw)
    || isTailscaleIceAddress(rtcCandidateAddress(payload));
}

function isIpv6IceCandidate(payload: { candidate?: string; address?: string }) {
  const raw = typeof payload.candidate === 'string' ? payload.candidate.trim() : '';
  const parts = raw ? raw.split(/\s+/) : [];
  return (typeof payload.address === 'string' && payload.address.includes(':'))
    || (raw !== '' && typeof parts[4] === 'string' && parts[4].includes(':'));
}

const ALLOWED_RTC_DIRECT_CANDIDATE_TYPES: ReadonlySet<string> = new Set(['host', 'srflx', 'prflx']);

function isAllowedRtcDirectCandidatePayload(payload: { candidate?: string; address?: string }): boolean {
  const type = rtcCandidateType(payload);
  return !(isTailscaleIceCandidate(payload) || isIpv6IceCandidate(payload))
    && (!type || ALLOWED_RTC_DIRECT_CANDIDATE_TYPES.has(type));
}

export function shouldSignalIceCandidate(plan: TraversalPlanCandidate, payload: { candidate?: string; address?: string }) {
  return plan.kind !== 'rtc' || plan.path !== 'rtc-direct' || isAllowedRtcDirectCandidatePayload(payload);
}

export function shouldAcceptIceCandidate(plan: TraversalPlanCandidate, payload: { candidate?: string; address?: string }) {
  return plan.kind !== 'rtc' || plan.path !== 'rtc-direct' || isAllowedRtcDirectCandidatePayload(payload);
}

export function stripRtcDirectSdp(sdp: string) {
  return typeof sdp !== 'string'
    ? sdp
    : sdp.split(/\r?\n/).filter((line) => (
      !line.startsWith('a=candidate:') || isAllowedRtcDirectCandidatePayload({ candidate: line.slice(2) })
    )).join('\r\n');
}

export type Backend = {
  readonly readyState: number;
  readonly bufferedAmount: number;
  bufferedAmountForLane?(lane: 'control' | 'bulk'): number;
  send(data: string | ArrayBuffer, lane?: 'control' | 'bulk'): void;
  enableBulkChannel?(): boolean;
  close(code?: number, reason?: string): void;
  start(handlers: {
    onopen: () => void;
    onmessage: (event: BridgeSocketMessageLike) => void;
    onerror: (reason?: string) => void;
    onfailure: (failure: AttemptFailure) => void;
    onclose: (event?: BridgeSocketCloseLike) => void;
    onpath?: (
      path: TraversalResolvedPath,
      relayTransport?: TraversalResolvedRelayTransport,
      selectedIcePair?: TraversalSelectedIcePairDiagnostic,
    ) => void;
  }): void;
};

export function buildInitialRtcAttemptCandidate(
  candidate: Extract<TraversalPlanCandidate, { kind: 'rtc' }>,
  attemptId: AttemptId,
) {
  const signalUrl = new URL(candidate.signalUrl);
  const baseClientIdentity = signalUrl.searchParams.get('deviceId')?.trim() || '';
  baseClientIdentity
    ? signalUrl.searchParams.set('deviceId', `cli:${baseClientIdentity}:attempt:${attemptId}`)
    : (() => {
      throw new Error('bound-initial RTC signaling URL requires a nonempty deviceId client identity');
    })();
  return {
    ...candidate,
    signalUrl: signalUrl.toString(),
  };
}

export function resolveCandidateTimeoutMs(candidate: TraversalPlanCandidate, health: TraversalRouteHealthRecord | null) {
  return candidate.kind === 'ws'
    ? (candidate.path === 'tailscale' ? TAILSCALE_WS_CANDIDATE_TIMEOUT_MS : WS_CANDIDATE_TIMEOUT_MS)
    : candidate.path === 'rtc-direct'
      ? (health?.status === 'failure'
        ? RTC_DIRECT_FAILURE_RETRY_TIMEOUT_MS
        : RTC_DIRECT_CANDIDATE_TIMEOUT_MS)
      : RTC_RELAY_CANDIDATE_TIMEOUT_MS;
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

type TerminateCategory = Extract<FailureDecision, { action: 'terminate' }>['category'];

interface InitialFailureSpecRow<K extends AttemptFailure['kind']> {
  readonly classify: (
    failure: Extract<AttemptFailure, { kind: K }>,
    helpers: {
      readonly advance: FailureDecision;
      readonly terminate: (category: TerminateCategory) => FailureDecision;
    },
  ) => FailureDecision;
  readonly describe: (failure: Extract<AttemptFailure, { kind: K }>) => string;
}

export const INITIAL_FAILURE_SPEC_TABLE: {
  readonly [K in AttemptFailure['kind']]: InitialFailureSpecRow<K>;
} = {
  system: {
    classify: (f, { advance, terminate }) => (
      f.code && ADVANCE_SYSTEM_CODES.has(f.code) ? advance : terminate('unknown')
    ),
    describe: (f) => (f.code ? `system ${f.code}` : 'system error'),
  },
  timeout: {
    classify: (_f, { advance }) => advance,
    describe: (f) => `${f.timer} timeout`,
  },
  'rtc-state': {
    classify: (_f, { advance }) => advance,
    describe: (f) => `RTC ${f.state}`,
  },
  'ws-close': {
    classify: (f, { advance, terminate }) => f.code === 1006
        ? advance
        : f.code === 4001
          ? terminate('auth')
          : f.code !== undefined && PROTOCOL_CLOSE_CODES.has(f.code)
            ? terminate('protocol')
            : terminate('unknown'),
    describe: (f) => f.reason || `websocket close ${f.code ?? 'unknown'}`,
  },
  http: {
    classify: (f, { terminate }) => f.status === 401 || f.status === 403
        ? terminate('auth')
        : f.status === undefined ? terminate('unknown') : terminate('service'),
    describe: (f) => `HTTP ${f.status ?? 'unknown'}`,
  },
  protocol: {
    classify: (_f, { terminate }) => terminate('protocol'),
    describe: (f) => `protocol ${f.code}`,
  },
  binding: {
    classify: (_f, { terminate }) => terminate('binding'),
    describe: (f) => `daemon identity ${f.actualDaemonHostId} does not match ${f.expectedDaemonHostId}`,
  },
  'rtc-rejection': {
    classify: (_f, { terminate }) => terminate('service'),
    describe: (f) => (f.code === undefined ? 'RTC control rejection' : `RTC control rejection ${f.code}`),
  },
  'mux-rejection': {
    classify: (_f, { terminate }) => terminate('service'),
    describe: (f) => (f.code ? `mux rejection ${f.code}` : 'mux rejection'),
  },
  unknown: {
    classify: (_f, { terminate }) => terminate('unknown'),
    describe: () => 'unknown initial attempt failure',
  },
};

export function classifyInitialFailure(failure: AttemptFailure): FailureDecision {
  const row = INITIAL_FAILURE_SPEC_TABLE[failure.kind] as InitialFailureSpecRow<AttemptFailure['kind']>;
  return row.classify(failure, {
    advance: { action: 'advance', failure },
    terminate: (category) => ({ action: 'terminate', category, failure }),
  });
}

export function describeInitialFailure(failure: AttemptFailure) {
  const row = INITIAL_FAILURE_SPEC_TABLE[failure.kind] as InitialFailureSpecRow<AttemptFailure['kind']>;
  return row.describe(failure);
}
