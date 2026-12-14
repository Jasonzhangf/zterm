import {
  evaluateFsmTable,
  type FsmTransitionRow,
} from '@zterm/shared';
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

const CONNECTED_SERVICE_STATES: readonly AndroidConnectionServiceState[] = [
  'mux-ready',
  'channels-ready',
  'healthy',
];

function isActiveGeneration(
  m: ConnectionServiceMachineMemory,
  event: AndroidConnectionServiceEvent,
): boolean {
  if (!('generation' in event)) return false;
  return m.snapshot.generation === event.generation && !m.retiredGenerations.has(event.generation);
}

export const ANDROID_CONNECTION_SERVICE_TRANSITION_TABLE: readonly FsmTransitionRow<
  AndroidConnectionServiceState,
  ConnectionServiceMachineMemory,
  AndroidConnectionServiceEvent,
  ConnectionServiceEvalCtx
>[] = [
  // bind-target (identical target already active -> no-op accepted)
  {
    from: '*',
    on: 'bind-target',
    guard: (m, e) => {
      const ev = e as Extract<AndroidConnectionServiceEvent, { type: 'bind-target' }>;
      return m.snapshot.target?.targetKey === ev.target.targetKey && Boolean(m.snapshot.target) && m.state !== 'idle';
    },
    reduce: (m) => m,
  },
  // bind-target (new target -> resolving-target)
  {
    from: '*',
    on: 'bind-target',
    to: 'resolving-target',
    reduce: (m, e) => {
      const ev = e as Extract<AndroidConnectionServiceEvent, { type: 'bind-target' }>;
      const nextSnap: AndroidConnectionServiceSnapshot = {
        ...m.snapshot,
        state: 'resolving-target',
        generation: null,
        target: { ...ev.target },
        channels: [],
        lastHeartbeatAt: null,
        lastActivityAt: null,
        nextRetryAt: null,
        error: null,
        muxReadyPayload: null,
        resolvedPath: null,
        resolvedRelayTransport: null,
        resolvedEndpoint: null,
        selectedIcePair: null,
        transportFlow: null,
      };
      return {
        state: 'resolving-target',
        snapshot: nextSnap,
        retiredGenerations: new Set(),
        consecutiveHeartbeatMisses: 0,
      };
    },
  },
  // set-route-policy (identical -> no-op)
  {
    from: '*',
    on: 'set-route-policy',
    guard: (m, e) => {
      const ev = e as Extract<AndroidConnectionServiceEvent, { type: 'set-route-policy' }>;
      return JSON.stringify(m.snapshot.route) === JSON.stringify(ev.policy);
    },
    reduce: (m) => m,
  },
  // set-route-policy (active generation -> retire & re-resolve)
  {
    from: '*',
    on: 'set-route-policy',
    guard: (m) => Boolean(m.snapshot.generation) && m.state !== 'idle',
    to: 'resolving-target',
    reduce: (m, e) => {
      const ev = e as Extract<AndroidConnectionServiceEvent, { type: 'set-route-policy' }>;
      const nextRetired = new Set(m.retiredGenerations);
      if (m.snapshot.generation) nextRetired.add(m.snapshot.generation);
      const nextSnap: AndroidConnectionServiceSnapshot = {
        ...m.snapshot,
        route: { ...ev.policy },
        state: 'resolving-target',
        generation: null,
        channels: [],
        lastHeartbeatAt: null,
        lastActivityAt: null,
        nextRetryAt: null,
        error: null,
        transportFlow: null,
      };
      return {
        state: 'resolving-target',
        snapshot: nextSnap,
        retiredGenerations: nextRetired,
        consecutiveHeartbeatMisses: 0,
      };
    },
  },
  // set-route-policy (idle or no generation yet)
  {
    from: '*',
    on: 'set-route-policy',
    reduce: (m, e) => {
      const ev = e as Extract<AndroidConnectionServiceEvent, { type: 'set-route-policy' }>;
      return {
        ...m,
        snapshot: { ...m.snapshot, route: { ...ev.policy } },
      };
    },
  },
  // release-target -> idle
  {
    from: '*',
    on: 'release-target',
    to: 'idle',
    reduce: (m) => ({
      state: 'idle',
      snapshot: {
        ...EMPTY_SNAPSHOT,
        target: null,
        generation: null,
        route: m.snapshot.route ? { ...m.snapshot.route } : null,
      },
      retiredGenerations: new Set(),
      consecutiveHeartbeatMisses: 0,
    }),
  },
  // transport-opening
  {
    from: ['resolving-target', 'backoff-reconnect'],
    on: 'transport-opening',
    guard: (m, e) => !m.retiredGenerations.has((e as Extract<AndroidConnectionServiceEvent, { type: 'transport-opening' }>).generation),
    to: 'connecting',
    reduce: (m, e) => {
      const ev = e as Extract<AndroidConnectionServiceEvent, { type: 'transport-opening' }>;
      return {
        ...m,
        state: 'connecting',
        consecutiveHeartbeatMisses: 0,
        snapshot: {
          ...m.snapshot,
          state: 'connecting',
          generation: ev.generation,
          error: null,
          nextRetryAt: null,
          transportFlow: null,
        },
      };
    },
  },
  // mux-ready
  {
    from: ['connecting', 'mux-ready'],
    on: 'mux-ready',
    guard: (m, e) => isActiveGeneration(m, e),
    to: 'mux-ready',
    reduce: (m, e) => {
      const ev = e as Extract<AndroidConnectionServiceEvent, { type: 'mux-ready' }>;
      return {
        ...m,
        state: 'mux-ready',
        consecutiveHeartbeatMisses: 0,
        snapshot: {
          ...m.snapshot,
          state: 'mux-ready',
          error: null,
          muxReadyPayload: { ...ev.muxReadyPayload },
        },
      };
    },
  },
  // channel-opened
  {
    from: CONNECTED_SERVICE_STATES,
    on: 'channel-opened',
    guard: (m, e) => isActiveGeneration(m, e),
    to: 'channels-ready',
    reduce: (m, e, ctx) => {
      const ev = e as Extract<AndroidConnectionServiceEvent, { type: 'channel-opened' }>;
      const hasChannel = m.snapshot.channels.some((channel) => channel.channelId === ev.channelId);
      const nextChannels = hasChannel
        ? m.snapshot.channels.map((channel) => (
            channel.channelId === ev.channelId
              ? {
                  ...channel,
                  ...(ev.sessionName ? { sessionName: ev.sessionName } : {}),
                  ...(ev.stableId ? { stableId: ev.stableId } : {}),
                }
              : channel
          ))
        : [...m.snapshot.channels, {
            channelId: ev.channelId,
            state: 'open' as const,
            ...(ev.sessionName ? { sessionName: ev.sessionName } : {}),
            ...(ev.stableId ? { stableId: ev.stableId } : {}),
          }];
      return {
        ...m,
        state: 'channels-ready',
        snapshot: {
          ...m.snapshot,
          state: 'channels-ready',
          channels: nextChannels,
          lastActivityAt: ctx.now(),
          error: null,
        },
      };
    },
  },
  // channel-closed
  {
    from: '*',
    on: 'channel-closed',
    guard: (m, e) => isActiveGeneration(m, e),
    reduce: (m, e, ctx) => {
      const ev = e as Extract<AndroidConnectionServiceEvent, { type: 'channel-closed' }>;
      return {
        ...m,
        snapshot: {
          ...m.snapshot,
          channels: m.snapshot.channels.map((channel) => (
            channel.channelId === ev.channelId ? { ...channel, state: 'closed' as const } : channel
          )),
          lastActivityAt: ctx.now(),
        },
      };
    },
  },
  // heartbeat-pong
  {
    from: CONNECTED_SERVICE_STATES,
    on: 'heartbeat-pong',
    guard: (m, e) => isActiveGeneration(m, e),
    to: 'healthy',
    reduce: (m, e) => {
      const ev = e as Extract<AndroidConnectionServiceEvent, { type: 'heartbeat-pong' }>;
      return {
        ...m,
        state: 'healthy',
        consecutiveHeartbeatMisses: 0,
        snapshot: {
          ...m.snapshot,
          state: 'healthy',
          lastHeartbeatAt: ev.at,
          lastActivityAt: ev.at,
          error: null,
        },
      };
    },
  },
  // server-activity
  {
    from: '*',
    on: 'server-activity',
    guard: (m, e) => isActiveGeneration(m, e),
    reduce: (m, e) => {
      const ev = e as Extract<AndroidConnectionServiceEvent, { type: 'server-activity' }>;
      return {
        ...m,
        consecutiveHeartbeatMisses: 0,
        snapshot: {
          ...m.snapshot,
          lastActivityAt: ev.at,
          error: null,
        },
      };
    },
  },
  // heartbeat-missed (below threshold)
  {
    from: CONNECTED_SERVICE_STATES,
    on: 'heartbeat-missed',
    guard: (m, e, ctx) => isActiveGeneration(m, e) && (m.consecutiveHeartbeatMisses + 1) < ctx.heartbeatMissesBeforeReconnect,
    reduce: (m) => ({
      ...m,
      consecutiveHeartbeatMisses: m.consecutiveHeartbeatMisses + 1,
    }),
  },
  // heartbeat-missed (budget exhausted -> backoff-reconnect)
  {
    from: CONNECTED_SERVICE_STATES,
    on: 'heartbeat-missed',
    guard: (m, e) => isActiveGeneration(m, e),
    to: 'backoff-reconnect',
    reduce: (m, e, ctx) => {
      const ev = e as Extract<AndroidConnectionServiceEvent, { type: 'heartbeat-missed' }>;
      const nextRetired = new Set(m.retiredGenerations);
      nextRetired.add(ev.generation);
      const t = ctx.now();
      return {
        state: 'backoff-reconnect',
        retiredGenerations: nextRetired,
        consecutiveHeartbeatMisses: 0,
        snapshot: {
          ...EMPTY_SNAPSHOT,
          target: m.snapshot.target ? { ...m.snapshot.target } : null,
          route: m.snapshot.route ? { ...m.snapshot.route } : null,
          state: 'backoff-reconnect',
          generation: null,
          nextRetryAt: t + 1000,
          lastActivityAt: t,
          error: { code: 'heartbeat-timeout', message: 'mux heartbeat budget exhausted' },
        },
      };
    },
  },
  // transport-failure -> backoff-reconnect
  {
    from: '*',
    on: 'transport-failure',
    guard: (m, e) => isActiveGeneration(m, e),
    to: 'backoff-reconnect',
    reduce: (m, e, ctx) => {
      const ev = e as Extract<AndroidConnectionServiceEvent, { type: 'transport-failure' }>;
      const nextRetired = new Set(m.retiredGenerations);
      nextRetired.add(ev.generation);
      const t = ctx.now();
      return {
        state: 'backoff-reconnect',
        retiredGenerations: nextRetired,
        consecutiveHeartbeatMisses: 0,
        snapshot: {
          ...EMPTY_SNAPSHOT,
          target: m.snapshot.target ? { ...m.snapshot.target } : null,
          route: m.snapshot.route ? { ...m.snapshot.route } : null,
          state: 'backoff-reconnect',
          generation: null,
          nextRetryAt: t + 1000,
          lastActivityAt: t,
          error: { code: 'transport', message: ev.message },
        },
      };
    },
  },
  // authentication-failure -> authentication-error
  {
    from: '*',
    on: 'authentication-failure',
    guard: (m, e) => isActiveGeneration(m, e),
    to: 'authentication-error',
    reduce: (m, e) => {
      const ev = e as Extract<AndroidConnectionServiceEvent, { type: 'authentication-failure' }>;
      const nextRetired = new Set(m.retiredGenerations);
      nextRetired.add(ev.generation);
      return {
        ...m,
        state: 'authentication-error',
        retiredGenerations: nextRetired,
        snapshot: {
          ...m.snapshot,
          state: 'authentication-error',
          generation: null,
          nextRetryAt: null,
          error: { code: 'authentication', message: ev.message },
        },
      };
    },
  },
  // terminal-failure -> terminal-error
  {
    from: '*',
    on: 'terminal-failure',
    guard: (m, e) => isActiveGeneration(m, e),
    to: 'terminal-error',
    reduce: (m, e) => {
      const ev = e as Extract<AndroidConnectionServiceEvent, { type: 'terminal-failure' }>;
      const nextRetired = new Set(m.retiredGenerations);
      nextRetired.add(ev.generation);
      return {
        ...m,
        state: 'terminal-error',
        retiredGenerations: nextRetired,
        snapshot: {
          ...m.snapshot,
          state: 'terminal-error',
          generation: null,
          nextRetryAt: null,
          error: { code: 'terminal', message: ev.message },
        },
      };
    },
  },
  // reconnect-attempt -> resolving-target
  {
    from: 'backoff-reconnect',
    on: 'reconnect-attempt',
    guard: (m, e) => isActiveGeneration(m, e),
    to: 'resolving-target',
    reduce: (m) => ({
      ...m,
      state: 'resolving-target',
      snapshot: {
        ...m.snapshot,
        state: 'resolving-target',
        nextRetryAt: null,
        error: null,
      },
    }),
  },
];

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
    // Handle existing bindings and sub-threshold misses before reconnecting.
    const result = evaluateFsmTable(ANDROID_CONNECTION_SERVICE_TRANSITION_TABLE, memory, event, ctx, undefined, 'ordered');
    if (!result.matched || result.refusedReason !== undefined) {
      return false;
    }
    memory = result.memory;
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
