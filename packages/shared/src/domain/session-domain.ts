// @policy-table
import type { TerminalBackendKind } from '../connection/protocol.ts';

export const sessionIdBrand = Symbol('zterm.session-id');

export type SessionId = string & { readonly [sessionIdBrand]: true };

export type TerminalBackend = TerminalBackendKind;

export interface SessionTargetIdentity {
  readonly backend: TerminalBackend;
  readonly daemonId: string;
  readonly sessionName: string;
}

export type RouteCandidateKind = 'direct' | 'tailscale' | 'rtc-direct' | 'rtc-relay';

export interface RouteCandidate {
  readonly kind: RouteCandidateKind;
  readonly endpoint: string;
  readonly priority: number;
}

export interface RoutePlan {
  readonly target: SessionTargetIdentity;
  readonly candidates: readonly RouteCandidate[];
}

export type SessionLifecycleStatus =
  | 'idle'
  | 'connecting'
  | 'connected'
  | 'disconnected'
  | 'reconnecting'
  | 'error'
  | 'closed';

export interface SessionDomainState {
  readonly sessionId: SessionId;
  readonly target: SessionTargetIdentity;
  readonly status: SessionLifecycleStatus;
  readonly selectedRoute: RouteCandidate | null;
  readonly reconnectAttempt: number;
  readonly lastError: string | null;
}

export type SessionAction =
  | { readonly type: 'select-route'; readonly sessionId: SessionId; readonly candidate: RouteCandidate }
  | { readonly type: 'request-connect'; readonly sessionId: SessionId }
  | { readonly type: 'confirm-connected'; readonly sessionId: SessionId }
  | { readonly type: 'report-disconnected'; readonly sessionId: SessionId }
  | { readonly type: 'request-reconnect'; readonly sessionId: SessionId }
  | { readonly type: 'report-error'; readonly sessionId: SessionId; readonly message: string }
  | { readonly type: 'close'; readonly sessionId: SessionId };

export class DomainContractError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'DomainContractError';
  }
}

export function createSessionId(value: string): SessionId {
const normalized = value.trim();
return (!normalized) ? (() => {
    throw new DomainContractError('session_id_required', 'sessionId must be a non-empty string');
  })() : (() => {
return normalized as SessionId;
})();
}

export function createSessionTargetIdentity(input: {
  backend: TerminalBackend;
  daemonId: string;
  sessionName: string;
}): SessionTargetIdentity {
const daemonId = input.daemonId.trim();
const sessionName = input.sessionName.trim();
return (!daemonId || !sessionName) ? (() => {
    throw new DomainContractError('target_identity_invalid', 'daemonId and sessionName must be non-empty');
  })() : (() => {
return Object.freeze({ backend: input.backend, daemonId, sessionName });
})();
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function normalizeRouteCandidate(candidate: RouteCandidate): RouteCandidate {
const endpoint = candidate.endpoint.trim();
return (!endpoint) ? (() => {
    throw new DomainContractError('route_endpoint_required', 'route endpoint must be a non-empty string');
  })() : (!Number.isSafeInteger(candidate.priority) || candidate.priority < 0) ? (() => {
    throw new DomainContractError('route_priority_invalid', 'route priority must be a non-negative safe integer');
  })() : (() => {
return Object.freeze({ kind: candidate.kind, endpoint, priority: candidate.priority });
})();
}

export function createRoutePlan(
  target: SessionTargetIdentity,
  candidates: readonly RouteCandidate[],
): RoutePlan {
return (candidates.length === 0) ? (() => {
    throw new DomainContractError('route_plan_empty', 'route plan requires at least one candidate');
  })() : (() => {
const normalized = candidates.map(normalizeRouteCandidate);
const endpoints = new Set(normalized.map((candidate) => candidate.endpoint));
return (endpoints.size !== normalized.length) ? (() => {
    throw new DomainContractError('route_endpoint_duplicate', 'route endpoints must be unique');
  })() : (() => {
normalized.sort((left, right) =>
    left.priority - right.priority
    || compareText(left.kind, right.kind)
    || compareText(left.endpoint, right.endpoint),
  );
return Object.freeze({ target, candidates: Object.freeze(normalized) });
})();
})();
}

export function selectPreferredRoute(plan: RoutePlan): RouteCandidate | null {
  return plan.candidates[0] ?? null;
}

interface SessionDomainTransitionSpec<K extends SessionAction['type']> {
  readonly allowedFrom?: ReadonlySet<SessionLifecycleStatus>;
  readonly forbiddenFrom?: ReadonlySet<SessionLifecycleStatus>;
  readonly errorCode: string;
  readonly errorMessage: (status: SessionLifecycleStatus) => string;
  readonly apply: (
    state: SessionDomainState,
    action: Extract<SessionAction, { type: K }>,
  ) => SessionDomainState;
}

type SessionDomainTransitionTable = {
  readonly [K in SessionAction['type']]: SessionDomainTransitionSpec<K>;
};

const RAW_SESSION_DOMAIN_TRANSITION_TABLE: SessionDomainTransitionTable = {
  'select-route': {
    forbiddenFrom: new Set<SessionLifecycleStatus>(['connected', 'closed']),
    errorCode: 'invalid_route_transition',
    errorMessage: (status) => `cannot select a route while ${status}`,
    apply: (state, action) => ({
      ...state,
      selectedRoute: normalizeRouteCandidate(action.candidate),
    }),
  },
  'request-connect': {
    allowedFrom: new Set<SessionLifecycleStatus>(['idle', 'disconnected', 'error']),
    errorCode: 'invalid_connect_transition',
    errorMessage: (status) => `cannot connect from ${status}`,
    apply: (state) => {
return (!state.selectedRoute) ? (() => {
        throw new DomainContractError('route_not_selected', 'connect requires an explicitly selected route');
      })() : (() => {
return { ...state, status: 'connecting', reconnectAttempt: 0, lastError: null };
})();
},
  },
  'confirm-connected': {
    allowedFrom: new Set<SessionLifecycleStatus>(['connecting', 'reconnecting']),
    errorCode: 'invalid_connected_transition',
    errorMessage: (status) => `cannot confirm connection from ${status}`,
    apply: (state) => ({ ...state, status: 'connected', reconnectAttempt: 0, lastError: null }),
  },
  'report-disconnected': {
    allowedFrom: new Set<SessionLifecycleStatus>(['connected']),
    errorCode: 'invalid_disconnect_transition',
    errorMessage: (status) => `cannot disconnect from ${status}`,
    apply: (state) => ({ ...state, status: 'disconnected' }),
  },
  'request-reconnect': {
    allowedFrom: new Set<SessionLifecycleStatus>(['disconnected', 'error']),
    errorCode: 'invalid_reconnect_transition',
    errorMessage: (status) => `cannot reconnect from ${status}`,
    apply: (state) => ({
      ...state,
      status: 'reconnecting',
      reconnectAttempt: state.reconnectAttempt + 1,
      lastError: null,
    }),
  },
  'report-error': {
    forbiddenFrom: new Set<SessionLifecycleStatus>(['closed']),
    errorCode: 'invalid_error_transition',
    errorMessage: () => 'cannot report an error after close',
    apply: (state, action) => ({ ...state, status: 'error', lastError: action.message }),
  },
  close: {
    forbiddenFrom: new Set<SessionLifecycleStatus>(['closed']),
    errorCode: 'invalid_close_transition',
    errorMessage: () => 'session is already closed',
    apply: (state) => ({ ...state, status: 'closed' }),
  },
};

export const SESSION_DOMAIN_TRANSITION_TABLE: SessionDomainTransitionTable = Object.freeze(
  RAW_SESSION_DOMAIN_TRANSITION_TABLE,
);

export function reduceSessionState(state: SessionDomainState, action: SessionAction): SessionDomainState {
return (action.sessionId !== state.sessionId) ? (() => {
    throw new DomainContractError('session_mismatch', 'action sessionId does not match domain state');
  })() : (() => {
const spec = SESSION_DOMAIN_TRANSITION_TABLE[action.type] as SessionDomainTransitionSpec<SessionAction['type']>;
return ((spec.allowedFrom && !spec.allowedFrom.has(state.status))
    || (spec.forbiddenFrom && spec.forbiddenFrom.has(state.status))) ? (() => {
    throw new DomainContractError(spec.errorCode, spec.errorMessage(state.status));
  })() : (() => {
return spec.apply(state, action as never);
})();
})();
}

export function canAcceptInput(state: SessionDomainState): boolean {
  return state.status === 'connected';
}
