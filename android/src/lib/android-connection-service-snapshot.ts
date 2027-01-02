import { runAndroidConnectionServiceTransitionChip } from './android-connection-service-chips';
import type {
  AndroidConnectionServiceRoutePolicy,
  AndroidConnectionServiceTarget,
} from './android-connection-service-commands';
import type {
  TraversalResolvedPath,
  TraversalResolvedRelayTransport,
  TraversalSelectedIcePairDiagnostic,
} from './traversal/types';

export type AndroidConnectionServiceState =
  | 'idle'
  | 'resolving-target'
  | 'connecting'
  | 'mux-ready'
  | 'channels-ready'
  | 'healthy'
  | 'backoff-reconnect'
  | 'authentication-error'
  | 'terminal-error';

export interface AndroidConnectionServiceChannelSnapshot {
  channelId: string;
  state: 'opening' | 'open' | 'closing' | 'closed';
  sessionName?: string;
  stableId?: string;
}

export interface AndroidConnectionServiceError {
  code:
    | 'invalid-command'
    | 'transport'
    | 'heartbeat-timeout'
    | 'authentication'
    | 'terminal';
  message: string;
}

export interface AndroidConnectionServiceTransportFlow {
  nativeBufferedBytes: number;
  serviceQueuedBytes: number;
  serviceQueuedFrames: number;
  backpressured: boolean;
  sendStalled?: boolean;
  sampledAt: number;
}

export interface AndroidConnectionServiceRouteDiagnostic {
  candidateId: string;
  path: string;
  endpoint: string;
  reason: string;
  startedAt?: number | null;
  endedAt?: number | null;
  elapsedMs?: number | null;
  selected: boolean;
  failureCode?: string | null;
}

export interface AndroidConnectionServiceSnapshot {
  state: AndroidConnectionServiceState;
  generation: string | null;
  target: AndroidConnectionServiceTarget | null;
  route: AndroidConnectionServiceRoutePolicy | null;
  channels: AndroidConnectionServiceChannelSnapshot[];
  lastHeartbeatAt: number | null;
  lastActivityAt: number | null;
  nextRetryAt: number | null;
  error: AndroidConnectionServiceError | null;
  muxReadyPayload: Record<string, unknown> | null;
  resolvedPath?: TraversalResolvedPath | null;
  resolvedRelayTransport?: TraversalResolvedRelayTransport | null;
  resolvedEndpoint?: string | null;
  selectedIcePair?: TraversalSelectedIcePairDiagnostic | null;
  routeDiagnostics?: AndroidConnectionServiceRouteDiagnostic[];
  transportFlow?: AndroidConnectionServiceTransportFlow | null;
}

export type AndroidConnectionServiceEvent =
  | { type: 'bind-target'; target: AndroidConnectionServiceTarget }
  | { type: 'set-route-policy'; policy: AndroidConnectionServiceRoutePolicy }
  | { type: 'release-target'; targetKey: string; reason: string }
  | { type: 'transport-opening'; generation: string }
  | { type: 'mux-ready'; generation: string; muxReadyPayload: Record<string, unknown> }
  | {
    type: 'channel-opened';
    generation: string;
    channelId: string;
    sessionName?: string;
    stableId?: string;
  }
  | { type: 'channel-closed'; generation: string; channelId: string; reason: string }
  | { type: 'heartbeat-pong'; generation: string; at: number }
  | { type: 'server-activity'; generation: string; at: number }
  | { type: 'heartbeat-missed'; generation: string }
  | { type: 'transport-failure'; generation: string; message: string }
  | { type: 'authentication-failure'; generation: string; message: string }
  | { type: 'terminal-failure'; generation: string; message: string }
  | { type: 'reconnect-attempt'; generation: string; at: number };

export interface AndroidConnectionServiceStateMachineOptions {
  now?: () => number;
  heartbeatMissesBeforeReconnect?: number;
}

const EMPTY_SNAPSHOT: AndroidConnectionServiceSnapshot = {
  state: 'idle',
  generation: null,
  target: null,
  route: null,
  channels: [],
  lastHeartbeatAt: null,
  lastActivityAt: null,
  nextRetryAt: null,
  error: null,
  muxReadyPayload: null,
};

function readonlySnapshot(snapshot: AndroidConnectionServiceSnapshot): AndroidConnectionServiceSnapshot {
  return {
    ...snapshot,
    target: snapshot.target ? { ...snapshot.target } : null,
    route: snapshot.route ? { ...snapshot.route } : null,
    channels: snapshot.channels.map((channel) => ({ ...channel })),
    error: snapshot.error ? { ...snapshot.error } : null,
    muxReadyPayload: snapshot.muxReadyPayload ? { ...snapshot.muxReadyPayload } : null,
    resolvedPath: snapshot.resolvedPath ?? null,
    resolvedRelayTransport: snapshot.resolvedRelayTransport ?? null,
    resolvedEndpoint: snapshot.resolvedEndpoint ?? null,
    selectedIcePair: snapshot.selectedIcePair ? { ...snapshot.selectedIcePair } : null,
    ...(Array.isArray(snapshot.routeDiagnostics)
      ? { routeDiagnostics: snapshot.routeDiagnostics.map((entry) => ({ ...entry })) }
      : {}),
    transportFlow: snapshot.transportFlow ? { ...snapshot.transportFlow } : null,
  };
}

interface ConnectionServiceMachineMemory {
  state: AndroidConnectionServiceState;
  snapshot: AndroidConnectionServiceSnapshot;
  retiredGenerations: Set<string>;
  consecutiveHeartbeatMisses: number;
}

interface ConnectionServiceEvalCtx {
  now: () => number;
  heartbeatMissesBeforeReconnect: number;
}

export function createAndroidConnectionServiceStateMachine(options: AndroidConnectionServiceStateMachineOptions = {}) {
  const ctx: ConnectionServiceEvalCtx = {
    now: options.now ?? Date.now,
    heartbeatMissesBeforeReconnect: options.heartbeatMissesBeforeReconnect ?? 3,
  };
  let memory: ConnectionServiceMachineMemory = {
    state: 'idle',
    snapshot: { ...EMPTY_SNAPSHOT },
    retiredGenerations: new Set(),
    consecutiveHeartbeatMisses: 0,
  };
  let projectionAttached = true;

  const dispatch = (event: AndroidConnectionServiceEvent): boolean => {
const result = runAndroidConnectionServiceTransitionChip(
      { ...memory, retiredGenerations: [...memory.retiredGenerations] },
      event,
      { now: ctx.now(), heartbeatMissesBeforeReconnect: ctx.heartbeatMissesBeforeReconnect },
    );
if ((!result.matched)) return false;
memory = { ...result.next, retiredGenerations: new Set(result.next.retiredGenerations) };
return true;
};

  return {
    dispatch,
    readSnapshot: () => readonlySnapshot(memory.snapshot),
    detachProjection: () => {
      projectionAttached = false;
    },
    attachProjection: () => {
      projectionAttached = true;
      return readonlySnapshot(memory.snapshot);
    },
    isProjectionAttached: () => projectionAttached,
  };
}
