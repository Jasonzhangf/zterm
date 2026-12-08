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
const SINGLE_WS_CONNECT_TIMEOUT_MS = 12_000;
export const TAILSCALE_WS_CANDIDATE_TIMEOUT_MS = 2_000;
export const RTC_DIRECT_OPEN_STABILITY_MS = 1000;
export const RTC_DIRECT_CANDIDATE_TIMEOUT_MS = 5000 + RTC_DIRECT_OPEN_STABILITY_MS;
export const RTC_DIRECT_FAILURE_RETRY_TIMEOUT_MS = 3000;
export const RTC_RELAY_CANDIDATE_TIMEOUT_MS = 8000;
export const RTC_DISCONNECTED_GRACE_MS = 10000;
export const OPEN_CONFIRMATION_TIMEOUT_MS = 5000;
export const RECONNECT_BASE_DELAY_MS = 300;
export const RECONNECT_MAX_DELAY_MS = 5000;

export function computeTraversalReconnectDelay(attempt: number) {
  return Math.min(RECONNECT_MAX_DELAY_MS, RECONNECT_BASE_DELAY_MS * 2 ** Math.max(0, attempt));
}

export function parseRtcCandidateField(payload: { candidate?: string; address?: string }, offset: -2 | 0) {
  if (typeof payload.address === 'string' && payload.address.trim()) {
    return payload.address.trim();
  }
  const parts = String(payload.candidate || '').split(' ');
  const typIndex = parts.indexOf('typ');
  if (typIndex <= 0) {
    return '';
  }
  return parts[typIndex + offset] || '';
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
  if (typeof data === 'string' || data instanceof ArrayBuffer) {
    return data;
  }
  return Uint8Array.from(data).buffer;
}

export function serializeIceCandidate(candidate: TraversalIceCandidateLike): TraversalIceCandidateInit {
  if (typeof candidate.toJSON === 'function') {
    return candidate.toJSON();
  }
  return {
    candidate: candidate.candidate,
    sdpMid: candidate.sdpMid,
    sdpMLineIndex: candidate.sdpMLineIndex,
    usernameFragment: candidate.usernameFragment,
    address: candidate.address,
  };
}

export function isTailscaleIceAddress(value?: string) {
  if (!value) {
    return false;
  }
  return /^100\.(6[4-9]|[7-9][0-9]|1[01][0-9]|12[0-7])\./.test(value)
    || /^fd7a:115c:a1e0:/i.test(value);
}

export function isTailscaleIceCandidate(payload: { candidate?: string; address?: string }) {
  const raw = String(payload.candidate || payload.address || '');
  return /100\.(6[4-9]|[7-9][0-9]|1[01][0-9]|12[0-7])\.|fd7a:115c:a1e0:/i.test(raw)
    || isTailscaleIceAddress(rtcCandidateAddress(payload));
}

function isIpv6IceCandidate(payload: { candidate?: string; address?: string }) {
  if (typeof payload.address === 'string' && payload.address.includes(':')) {
    return true;
  }
  const raw = typeof payload.candidate === 'string' ? payload.candidate.trim() : '';
  if (!raw) {
    return false;
  }
  const parts = raw.split(/\s+/);
  return typeof parts[4] === 'string' && parts[4].includes(':');
}

export function shouldSignalIceCandidate(plan: TraversalPlanCandidate, payload: { candidate?: string; address?: string }) {
  if (plan.kind !== 'rtc' || plan.path !== 'rtc-direct') {
    return true;
  }
  if (isTailscaleIceCandidate(payload) || isIpv6IceCandidate(payload)) {
    return false;
  }
  // Allow host, srflx, and prflx candidates for rtc-direct. Filtering host
  // candidates breaks same-NAT direct connections where host-to-host is the
  // only viable path (STUN srflx may be unreachable or slow).
  const type = rtcCandidateType(payload);
  if (type && type !== 'host' && type !== 'srflx' && type !== 'prflx') {
    return false;
  }
  return true;
}

export function shouldAcceptIceCandidate(plan: TraversalPlanCandidate, payload: { candidate?: string; address?: string }) {
  if (plan.kind !== 'rtc' || plan.path !== 'rtc-direct') {
    return true;
  }
  if (isTailscaleIceCandidate(payload) || isIpv6IceCandidate(payload)) {
    return false;
  }
  const type = rtcCandidateType(payload);
  if (type && type !== 'host' && type !== 'srflx' && type !== 'prflx') {
    return false;
  }
  return true;
}

export function stripRtcDirectSdp(sdp: string) {
  if (typeof sdp !== 'string') {
    return sdp;
  }
  return sdp.split(/\r?\n/).filter((line) => {
    if (!line.startsWith('a=candidate:')) {
      return true;
    }
    const payload = { candidate: line.slice(2) };
    if (isTailscaleIceCandidate(payload) || isIpv6IceCandidate(payload)) {
      return false;
    }
    const type = rtcCandidateType(payload);
    if (type && type !== 'host' && type !== 'srflx' && type !== 'prflx') {
      return false;
    }
    return true;
  }).join('\r\n');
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
  if (!baseClientIdentity) {
    throw new Error('bound-initial RTC signaling URL requires a nonempty deviceId client identity');
  }
  signalUrl.searchParams.set('deviceId', `cli:${baseClientIdentity}:attempt:${attemptId}`);
  return {
    ...candidate,
    signalUrl: signalUrl.toString(),
  };
}

export function resolveCandidateTimeoutMs(
  candidate: TraversalPlanCandidate,
  health: TraversalRouteHealthRecord | null,
  candidateCount: number,
) {
  if (candidate.kind === 'ws') {
    if (candidateCount === 1) {
      return SINGLE_WS_CONNECT_TIMEOUT_MS;
    }
    if (candidate.path === 'tailscale') {
      return TAILSCALE_WS_CANDIDATE_TIMEOUT_MS;
    }
    return WS_CANDIDATE_TIMEOUT_MS;
  }
  if (candidate.path === 'rtc-direct') {
    // P1-E: contract the direct-RTC budget while a recent failure is still
    // quarantined, keep the full budget inside the success lease.
    return health?.status === 'failure'
      ? RTC_DIRECT_FAILURE_RETRY_TIMEOUT_MS
      : RTC_DIRECT_CANDIDATE_TIMEOUT_MS;
  }
  return RTC_RELAY_CANDIDATE_TIMEOUT_MS;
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

export function classifyInitialFailure(failure: AttemptFailure): FailureDecision {
  const terminate = (
    category: Extract<FailureDecision, { action: 'terminate' }>['category'],
  ): FailureDecision => ({
    action: 'terminate',
    category,
    failure,
  });
  const advance: FailureDecision = {
    action: 'advance',
    failure,
  };

  switch (failure.kind) {
    case 'system':
      return failure.code && ADVANCE_SYSTEM_CODES.has(failure.code)
        ? advance
        : terminate('unknown');
    case 'timeout':
    case 'rtc-state':
      return advance;
    case 'ws-close':
      if (failure.code === 1006) {
        return advance;
      }
      if (failure.code === 4001) {
        return terminate('auth');
      }
      if (failure.code !== undefined && PROTOCOL_CLOSE_CODES.has(failure.code)) {
        return terminate('protocol');
      }
      return terminate('unknown');
    case 'http':
      if (failure.status === 401 || failure.status === 403) {
        return terminate('auth');
      }
      return failure.status === undefined
        ? terminate('unknown')
        : terminate('service');
    case 'protocol':
      return terminate('protocol');
    case 'binding':
      return terminate('binding');
    case 'rtc-rejection':
    case 'mux-rejection':
      return terminate('service');
    case 'unknown':
      return terminate('unknown');
  }
}

export function describeInitialFailure(failure: AttemptFailure) {
  switch (failure.kind) {
    case 'http':
      return `HTTP ${failure.status ?? 'unknown'}`;
    case 'system':
      return failure.code ? `system ${failure.code}` : 'system error';
    case 'ws-close':
      return failure.reason || `websocket close ${failure.code ?? 'unknown'}`;
    case 'rtc-state':
      return `RTC ${failure.state}`;
    case 'rtc-rejection':
      return failure.code === undefined
        ? 'RTC control rejection'
        : `RTC control rejection ${failure.code}`;
    case 'timeout':
      return `${failure.timer} timeout`;
    case 'protocol':
      return `protocol ${failure.code}`;
    case 'binding':
      return `daemon identity ${failure.actualDaemonHostId} does not match ${failure.expectedDaemonHostId}`;
    case 'mux-rejection':
      return failure.code ? `mux rejection ${failure.code}` : 'mux rejection';
    case 'unknown':
      return 'unknown initial attempt failure';
  }
}
