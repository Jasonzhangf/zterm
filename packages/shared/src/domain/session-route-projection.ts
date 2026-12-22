// @policy-table
import type { Host } from '../connection/types';
import type { RelayEndpointCandidate } from '../connection/relay-directory';
import type { BridgeTarget } from '../connection/tmux-sessions';
import {
  DomainContractError,
  createRoutePlan,
  createSessionTargetIdentity,
  reduceSessionState,
  selectPreferredRoute,
  type RouteCandidate,
  type RouteCandidateKind,
  type RoutePlan,
  type SessionAction,
  type SessionDomainState,
  type SessionId,
  type SessionTargetIdentity,
} from './session-domain';

export type ConnectionState =
  | { readonly kind: 'idle' }
  | { readonly kind: 'connecting'; readonly sessionId: SessionId; readonly route: RouteCandidate }
  | { readonly kind: 'connected'; readonly sessionId: SessionId; readonly route: RouteCandidate }
  | { readonly kind: 'disconnected'; readonly sessionId: SessionId; readonly route: RouteCandidate }
  | { readonly kind: 'reconnecting'; readonly sessionId: SessionId; readonly route: RouteCandidate; readonly attempt: number }
  | { readonly kind: 'error'; readonly sessionId: SessionId; readonly route: RouteCandidate | null; readonly message: string }
  | { readonly kind: 'closed'; readonly sessionId: SessionId };

export interface SessionConnectionProjection {
  readonly sessionId: SessionId;
  readonly target: SessionTargetIdentity;
  readonly state: ConnectionState;
  readonly route: RoutePlan;
}

export type SessionConnectionEvent =
  | { readonly type: 'route-selected'; readonly sessionId: SessionId; readonly route: RouteCandidate }
  | { readonly type: 'connect-requested'; readonly sessionId: SessionId; readonly route: RouteCandidate }
  | { readonly type: 'connected'; readonly sessionId: SessionId; readonly route: RouteCandidate }
  | { readonly type: 'disconnected'; readonly sessionId: SessionId; readonly route: RouteCandidate }
  | { readonly type: 'reconnect-requested'; readonly sessionId: SessionId; readonly attempt: number; readonly route: RouteCandidate }
  | { readonly type: 'error'; readonly sessionId: SessionId; readonly route: RouteCandidate | null; readonly message: string }
  | { readonly type: 'closed'; readonly sessionId: SessionId };

const ROUTE_KIND_SET: ReadonlySet<RouteCandidateKind> = new Set<RouteCandidateKind>([
  'direct',
  'tailscale',
  'rtc-direct',
  'rtc-relay',
]);

const RELAY_ENDPOINT_TO_ROUTE_KIND_TABLE: Readonly<Record<RelayEndpointCandidate['kind'], RouteCandidateKind>> = {
  'relay-rtc': 'rtc-relay',
  'rtc-direct': 'rtc-direct',
  tailscale: 'tailscale',
  lan: 'direct',
  ipv4: 'direct',
  ipv6: 'direct',
};

const HOST_OPTIONAL_ROUTE_FIELD_TABLE: ReadonlyArray<{
  readonly field: 'tailscaleHost' | 'ipv4Host' | 'ipv6Host';
  readonly kind: RouteCandidateKind;
  readonly priority: number;
}> = [
  { field: 'tailscaleHost', kind: 'tailscale', priority: 0 },
  { field: 'ipv4Host', kind: 'direct', priority: 1 },
  { field: 'ipv6Host', kind: 'direct', priority: 2 },
];

function requireNonEmptyString(value: unknown, code: string, message: string): string {
return (typeof value !== 'string' || !value.trim()) ? (() => {
    throw new DomainContractError(code, message);
  })() : (() => {
return value.trim();
})();
}

function normalizeRouteKind(value: unknown): RouteCandidateKind {
return (typeof value !== 'string' || !ROUTE_KIND_SET.has(value as RouteCandidateKind)) ? (() => {
    throw new DomainContractError('route_kind_invalid', 'route kind must be a known candidate kind');
  })() : (() => {
return value as RouteCandidateKind;
})();
}

function normalizeBridgeTarget(input: unknown): BridgeTarget {
return (!input || typeof input !== 'object' || Array.isArray(input)) ? (() => {
    throw new DomainContractError('target_invalid', 'bridge target must be an object');
  })() : (() => {
const candidate = input as Record<string, unknown>;
const bridgeHost = requireNonEmptyString(candidate.bridgeHost, 'target_bridge_host_required', 'bridgeHost is required');
const bridgePort = candidate.bridgePort;
return (typeof bridgePort !== 'number' || !Number.isSafeInteger(bridgePort) || bridgePort <= 0) ? (() => {
    throw new DomainContractError('target_bridge_port_invalid', 'bridgePort must be a positive integer');
  })() : (() => {
const authToken = candidate.authToken;
return (authToken !== undefined && typeof authToken !== 'string') ? (() => {
    throw new DomainContractError('target_auth_invalid', 'authToken must be a string');
  })() : (() => {
return {
    bridgeHost,
    bridgePort,
    ...(authToken ? { authToken } : {}),
  };
})();
})();
})();
}

function normalizeHostTarget(input: Host): SessionTargetIdentity {
  const daemonId = input.daemonHostId?.trim() || input.relayHostId?.trim() || input.id.trim();
  const sessionName = input.sessionName?.trim() || input.name.trim();
  return createSessionTargetIdentity({
    backend: input.terminalBackend ?? 'tmux',
    daemonId,
    sessionName,
  });
}

function routeCandidateFromEndpoint(input: {
  kind: RouteCandidateKind;
  endpoint: string;
  priority: number;
}): RouteCandidate {
const kind = normalizeRouteKind(input.kind);
const endpoint = requireNonEmptyString(input.endpoint, 'route_endpoint_required', 'route endpoint is required');
const priority = input.priority;
return (typeof priority !== 'number' || !Number.isSafeInteger(priority) || priority < 0) ? (() => {
    throw new DomainContractError('route_priority_invalid', 'route priority must be a non-negative integer');
  })() : (() => {
return Object.freeze({ kind, endpoint, priority });
})();
}

function directCandidateFromHost(host: Host, priority: number): RouteCandidate {
const bridgeHost = host.bridgeHost.trim();
return (!bridgeHost) ? (() => {
    throw new DomainContractError('host_endpoint_required', 'host bridgeHost is required');
  })() : (!Number.isSafeInteger(host.bridgePort) || host.bridgePort <= 0) ? (() => {
    throw new DomainContractError('target_bridge_port_invalid', 'bridgePort must be a positive integer');
  })() : (() => {
return routeCandidateFromEndpoint({
    kind: 'direct',
    endpoint: `${bridgeHost}:${host.bridgePort}`,
    priority,
  });
})();
}

function relayKindToRouteKind(kind: RelayEndpointCandidate['kind']): RouteCandidateKind {
return (!Object.prototype.hasOwnProperty.call(RELAY_ENDPOINT_TO_ROUTE_KIND_TABLE, kind)) ? (() => {
    throw new DomainContractError('route_kind_invalid', 'relay endpoint kind must be known');
  })() : (() => {
return RELAY_ENDPOINT_TO_ROUTE_KIND_TABLE[kind];
})();
}

export function buildRoutePlanFromHost(host: Host): RoutePlan {
  const target = normalizeHostTarget(host);
  const candidates: RouteCandidate[] = [];

  for (const spec of HOST_OPTIONAL_ROUTE_FIELD_TABLE) {
    const rawHost = host[spec.field]?.trim();
    ((rawHost) ? (() => {
      candidates.push(routeCandidateFromEndpoint({
        kind: spec.kind,
        endpoint: `${rawHost}:${host.bridgePort}`,
        priority: spec.priority,
      }));
    })() : undefined);
  }
  candidates.push(directCandidateFromHost(host, candidates.length));

  for (const relay of host.relayEndpointCandidates ?? []) {
    candidates.push(routeCandidateFromEndpoint({
      kind: relayKindToRouteKind(relay.kind),
      endpoint: relay.wsUrl ?? `${relay.host ?? 'relay'}:${relay.port ?? 0}`,
      priority: candidates.length,
    }));
  }

  return createRoutePlan(target, candidates);
}

export function buildRoutePlanFromBridgeTarget(
  target: BridgeTarget,
  sessionName: string,
  daemonId?: string,
): RoutePlan {
  const normalizedTarget = normalizeBridgeTarget(target);
  return createRoutePlan(
    createSessionTargetIdentity({
      backend: 'tmux',
      daemonId: daemonId?.trim() || normalizedTarget.bridgeHost,
      sessionName,
    }),
    [
      routeCandidateFromEndpoint({
        kind: 'direct',
        endpoint: `${normalizedTarget.bridgeHost}:${normalizedTarget.bridgePort}`,
        priority: 0,
      }),
    ],
  );
}

export function selectBestRoute(plan: RoutePlan): RouteCandidate | null {
  return selectPreferredRoute(plan);
}

export function toBridgeTarget(plan: RoutePlan): BridgeTarget {
const route = plan.candidates[0];
return (!route) ? (() => {
    throw new DomainContractError('route_plan_empty', 'route plan requires at least one candidate');
  })() : (() => {
const separatorIndex = route.endpoint.lastIndexOf(':');
const bridgeHost = separatorIndex > 0 ? route.endpoint.slice(0, separatorIndex) : route.endpoint;
const portLiteral = separatorIndex > 0 ? route.endpoint.slice(separatorIndex + 1) : '';
const bridgePort = Number.parseInt(portLiteral, 10);
return (!Number.isSafeInteger(bridgePort) || bridgePort <= 0) ? (() => {
    throw new DomainContractError('target_bridge_port_invalid', 'route endpoint must contain a valid bridge port');
  })() : (() => {
return {
    bridgeHost,
    bridgePort,
  };
})();
})();
}

function requireSelectedRoute(route: RouteCandidate | null, message: string): RouteCandidate {
return (!route) ? (() => {
    throw new DomainContractError('route_not_selected', message);
  })() : (() => {
return route;
})();
}

export const SESSION_CONNECTION_STATE_PROJECTION_TABLE: {
  readonly [K in SessionDomainState['status']]: (
    state: SessionDomainState,
    route: RouteCandidate | null,
  ) => ConnectionState;
} = {
  idle: () => ({ kind: 'idle' }),
  connecting: (state, route) => ({
    kind: 'connecting',
    sessionId: state.sessionId,
    route: requireSelectedRoute(route, 'active session requires a selected route'),
  }),
  connected: (state, route) => ({
    kind: 'connected',
    sessionId: state.sessionId,
    route: requireSelectedRoute(route, 'active session requires a selected route'),
  }),
  disconnected: (state, route) => ({
    kind: 'disconnected',
    sessionId: state.sessionId,
    route: requireSelectedRoute(route, 'active session requires a selected route'),
  }),
  reconnecting: (state, route) => ({
    kind: 'reconnecting',
    sessionId: state.sessionId,
    route: requireSelectedRoute(route, 'active session requires a selected route'),
    attempt: state.reconnectAttempt,
  }),
  error: (state, route) => ({
    kind: 'error',
    sessionId: state.sessionId,
    route,
    message: state.lastError ?? '',
  }),
  closed: (state) => ({ kind: 'closed', sessionId: state.sessionId }),
};

export function projectSessionConnection(
  state: SessionDomainState,
  plan: RoutePlan,
): SessionConnectionProjection {
return (state.target.backend !== plan.target.backend
    || state.target.daemonId !== plan.target.daemonId
    || state.target.sessionName !== plan.target.sessionName) ? (() => {
    throw new DomainContractError('session_target_mismatch', 'domain target must match route plan target');
  })() : (() => {
const route = state.selectedRoute ?? null;
return (route && !plan.candidates.some((candidate) =>
    candidate.kind === route.kind && candidate.endpoint === route.endpoint
  )) ? (() => {
    throw new DomainContractError('route_not_in_plan', 'selected route must belong to the route plan');
  })() : (() => {
return {
    sessionId: state.sessionId,
    target: state.target,
    state: SESSION_CONNECTION_STATE_PROJECTION_TABLE[state.status](state, route),
    route: plan,
  };
})();
})();
}

export const SESSION_ACTION_EVENT_PROJECTION_TABLE: {
  readonly [K in SessionAction['type']]: (next: SessionDomainState) => SessionConnectionEvent;
} = {
  'select-route': (next) => ({
    type: 'route-selected',
    sessionId: next.sessionId,
    route: requireSelectedRoute(next.selectedRoute ?? null, 'route selection did not produce a route'),
  }),
  'request-connect': (next) => ({
    type: 'connect-requested',
    sessionId: next.sessionId,
    route: requireSelectedRoute(next.selectedRoute ?? null, 'connect requires an explicitly selected route'),
  }),
  'confirm-connected': (next) => ({
    type: 'connected',
    sessionId: next.sessionId,
    route: requireSelectedRoute(next.selectedRoute ?? null, 'connected requires a selected route'),
  }),
  'report-disconnected': (next) => ({
    type: 'disconnected',
    sessionId: next.sessionId,
    route: requireSelectedRoute(next.selectedRoute ?? null, 'disconnected requires a selected route'),
  }),
  'request-reconnect': (next) => ({
    type: 'reconnect-requested',
    sessionId: next.sessionId,
    attempt: next.reconnectAttempt,
    route: requireSelectedRoute(next.selectedRoute ?? null, 'reconnect requires a selected route'),
  }),
  'report-error': (next) => ({
    type: 'error',
    sessionId: next.sessionId,
    route: next.selectedRoute,
    message: next.lastError ?? '',
  }),
  close: (next) => ({ type: 'closed', sessionId: next.sessionId }),
};

export function projectSessionEvent(
  action: SessionAction,
  next: SessionDomainState,
): SessionConnectionEvent {
  return SESSION_ACTION_EVENT_PROJECTION_TABLE[action.type](next);
}

export function replaySessionConnection(
  initialState: SessionDomainState,
  actions: readonly SessionAction[],
  plan: RoutePlan,
): SessionConnectionProjection[] {
  let state = initialState;
  const snapshots: SessionConnectionProjection[] = [projectSessionConnection(state, plan)];
  for (const action of actions) {
    state = reduceSessionState(state, action);
    snapshots.push(projectSessionConnection(state, plan));
  }
  return snapshots;
}

export function replaySessionEvents(
  initialState: SessionDomainState,
  actions: readonly SessionAction[],
): SessionConnectionEvent[] {
  let previous = initialState;
  const events: SessionConnectionEvent[] = [];
  for (const action of actions) {
    const next = reduceSessionState(previous, action);
    events.push(projectSessionEvent(action, next));
    previous = next;
  }
  return events;
}
