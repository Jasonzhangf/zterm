// @policy-table
import { evalNetworkWasm } from '@zterm/shared';
import type {
  AndroidConnectionServiceEvent,
  AndroidConnectionServiceSnapshot,
  AndroidConnectionServiceState,
} from './android-connection-service-snapshot';

export interface AndroidConnectionServiceTransitionMemory {
  state: AndroidConnectionServiceState;
  snapshot: AndroidConnectionServiceSnapshot;
  retiredGenerations: string[];
  consecutiveHeartbeatMisses: number;
}

export interface AndroidConnectionServiceTransitionOutput {
  matched: boolean;
  next: AndroidConnectionServiceTransitionMemory;
}

const ACTIVE_GENERATION = {
  $and: [
    { $notEmpty: { $get: 'event.generation' } },
    { $eq: [{ $get: 'memory.snapshot.generation' }, { $get: 'event.generation' }] },
    { $not: { $contains: [{ $get: 'memory.retiredGenerations' }, { $get: 'event.generation' }] } },
  ],
} as const;

const CONNECTED = {
  $contains: [['mux-ready', 'channels-ready', 'healthy'], { $get: 'memory.state' }],
} as const;

const ACTIVE_CONNECTED = { $and: [CONNECTED, ACTIVE_GENERATION] } as const;

const NOW = { $get: 'ctx.now' } as const;
const KEEP_TARGET = { $get: 'memory.snapshot.target' } as const;
const KEEP_ROUTE = { $get: 'memory.snapshot.route' } as const;
const HEARTBEAT_BELOW_THRESHOLD = {
  $lt: [
    { $add: [{ $get: 'memory.consecutiveHeartbeatMisses' }, 1] },
    { $get: 'ctx.heartbeatMissesBeforeReconnect' },
  ],
} as const;

const resetSnapshot = (
  state: string,
  target: unknown,
  route: unknown,
  nextRetryAt: unknown,
  lastActivityAt: unknown,
  error: unknown,
) => ({
  state,
  generation: null,
  target,
  route,
  channels: [],
  lastHeartbeatAt: null,
  lastActivityAt,
  nextRetryAt,
  error,
  muxReadyPayload: null,
});

// @table:transitions object=AndroidConnectionService module=android.connection-service
export const ANDROID_CONNECTION_SERVICE_TRANSITION_TABLE = Object.freeze({
  eventPath: 'event.type',
  statePath: 'memory.state',
  defaults: {
    'memory.snapshot': {},
    'memory.retiredGenerations': [],
    'memory.consecutiveHeartbeatMisses': 0,
  },
  rows: [
    {
      on: 'bind-target',
      when: {
        $and: [
          { $ne: [{ $get: 'memory.state' }, 'idle'] },
          { $ne: [{ $get: 'memory.snapshot.target' }, null] },
          { $ne: [{ $get: 'memory.snapshot.target.targetKey' }, null] },
          { $eq: [{ $get: 'memory.snapshot.target.targetKey' }, { $get: 'event.target.targetKey' }] },
        ],
      },
    },
    {
      on: 'bind-target',
      effects: [
        {
          op: 'set',
          path: 'memory',
          value: {
            state: 'resolving-target',
            snapshot: {
              state: 'resolving-target',
              generation: null,
              target: { $get: 'event.target' },
              route: KEEP_ROUTE,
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
            },
            retiredGenerations: [],
            consecutiveHeartbeatMisses: 0,
          },
        },
      ],
    },
    {
      on: 'set-route-policy',
      when: { $eq: [{ $get: 'memory.snapshot.route' }, { $get: 'event.policy' }] },
    },
    {
      on: 'set-route-policy',
      when: {
        $and: [
          { $notEmpty: { $get: 'memory.snapshot.generation' } },
          { $ne: [{ $get: 'memory.state' }, 'idle'] },
        ],
      },
      effects: [
        { op: 'pushUnique', path: 'memory.retiredGenerations', value: { $get: 'memory.snapshot.generation' } },
        {
          op: 'merge',
          path: 'memory.snapshot',
          value: {
            route: { $get: 'event.policy' },
            state: 'resolving-target',
            generation: null,
            channels: [],
            lastHeartbeatAt: null,
            lastActivityAt: null,
            nextRetryAt: null,
            error: null,
            transportFlow: null,
          },
        },
        {
          op: 'set',
          path: 'memory',
          value: {
            state: 'resolving-target',
            snapshot: { $get: 'memory.snapshot' },
            retiredGenerations: { $get: 'memory.retiredGenerations' },
            consecutiveHeartbeatMisses: 0,
          },
        },
      ],
    },
    {
      on: 'set-route-policy',
      effects: [
        { op: 'merge', path: 'memory.snapshot', value: { route: { $get: 'event.policy' } } },
      ],
    },
    {
      on: 'release-target',
      effects: [
        {
          op: 'set',
          path: 'memory',
          value: {
            state: 'idle',
            snapshot: resetSnapshot('idle', null, KEEP_ROUTE, null, null, null),
            retiredGenerations: [],
            consecutiveHeartbeatMisses: 0,
          },
        },
      ],
    },
    {
      on: 'transport-opening',
      when: {
        $and: [
          { $contains: [['resolving-target', 'backoff-reconnect'], { $get: 'memory.state' }] },
          { $not: { $contains: [{ $get: 'memory.retiredGenerations' }, { $get: 'event.generation' }] } },
        ],
      },
      effects: [
        {
          op: 'merge',
          path: 'memory.snapshot',
          value: {
            state: 'connecting',
            generation: { $get: 'event.generation' },
            error: null,
            nextRetryAt: null,
            transportFlow: null,
          },
        },
        {
          op: 'merge',
          path: 'memory',
          value: { state: 'connecting', consecutiveHeartbeatMisses: 0 },
        },
      ],
    },
    {
      on: 'mux-ready',
      when: {
        $and: [
          { $contains: [['connecting', 'mux-ready'], { $get: 'memory.state' }] },
          ACTIVE_GENERATION,
        ],
      },
      effects: [
        {
          op: 'merge',
          path: 'memory.snapshot',
          value: {
            state: 'mux-ready',
            error: null,
            muxReadyPayload: {
              $if: [{ $eq: [{ $get: 'event.muxReadyPayload' }, null] }, {}, { $get: 'event.muxReadyPayload' }],
            },
          },
        },
        {
          op: 'merge',
          path: 'memory',
          value: { state: 'mux-ready', consecutiveHeartbeatMisses: 0 },
        },
      ],
    },
    {
      on: 'channel-opened',
      when: ACTIVE_CONNECTED,
      effects: [
        {
          op: 'arrayUpsert',
          path: 'memory.snapshot.channels',
          key: 'channelId',
          keyValue: { $get: 'event.channelId' },
          insert: { state: 'open' },
          insertFields: [
            { key: 'sessionName', value: { $get: 'event.sessionName' }, omitIfEmpty: true },
            { key: 'stableId', value: { $get: 'event.stableId' }, omitIfEmpty: true },
          ],
          updateFields: [
            { key: 'sessionName', value: { $get: 'event.sessionName' }, omitIfEmpty: true },
            { key: 'stableId', value: { $get: 'event.stableId' }, omitIfEmpty: true },
          ],
        },
        {
          op: 'merge',
          path: 'memory.snapshot',
          value: { state: 'channels-ready', lastActivityAt: NOW, error: null },
        },
        { op: 'merge', path: 'memory', value: { state: 'channels-ready' } },
      ],
    },
    {
      on: 'channel-closed',
      when: ACTIVE_GENERATION,
      effects: [
        {
          op: 'arrayUpdateOnly',
          path: 'memory.snapshot.channels',
          key: 'channelId',
          keyValue: { $get: 'event.channelId' },
          update: { state: 'closed' },
        },
        { op: 'merge', path: 'memory.snapshot', value: { lastActivityAt: NOW } },
      ],
    },
    {
      on: 'heartbeat-pong',
      when: ACTIVE_CONNECTED,
      effects: [
        {
          op: 'merge',
          path: 'memory.snapshot',
          value: {
            state: 'healthy',
            lastHeartbeatAt: { $get: 'event.at' },
            lastActivityAt: { $get: 'event.at' },
            error: null,
          },
        },
        { op: 'merge', path: 'memory', value: { state: 'healthy', consecutiveHeartbeatMisses: 0 } },
      ],
    },
    {
      on: 'server-activity',
      when: ACTIVE_GENERATION,
      effects: [
        {
          op: 'merge',
          path: 'memory.snapshot',
          value: { lastActivityAt: { $get: 'event.at' }, error: null },
        },
        { op: 'merge', path: 'memory', value: { consecutiveHeartbeatMisses: 0 } },
      ],
    },
    {
      on: 'heartbeat-missed',
      when: { $and: [ACTIVE_CONNECTED, HEARTBEAT_BELOW_THRESHOLD] },
      effects: [
        {
          op: 'set',
          path: 'memory.consecutiveHeartbeatMisses',
          value: { $add: [{ $get: 'memory.consecutiveHeartbeatMisses' }, 1] },
        },
      ],
    },
    {
      on: 'heartbeat-missed',
      when: { $and: [ACTIVE_CONNECTED, { $not: HEARTBEAT_BELOW_THRESHOLD }] },
      effects: [
        { op: 'pushUnique', path: 'memory.retiredGenerations', value: { $get: 'event.generation' } },
        {
          op: 'set',
          path: 'memory',
          value: {
            state: 'backoff-reconnect',
            snapshot: resetSnapshot(
              'backoff-reconnect',
              KEEP_TARGET,
              KEEP_ROUTE,
              { $add: [NOW, 1000] },
              NOW,
              { code: 'heartbeat-timeout', message: 'mux heartbeat budget exhausted' },
            ),
            retiredGenerations: { $get: 'memory.retiredGenerations' },
            consecutiveHeartbeatMisses: 0,
          },
        },
      ],
    },
    {
      on: 'transport-failure',
      when: ACTIVE_GENERATION,
      effects: [
        { op: 'pushUnique', path: 'memory.retiredGenerations', value: { $get: 'event.generation' } },
        {
          op: 'set',
          path: 'memory',
          value: {
            state: 'backoff-reconnect',
            snapshot: resetSnapshot(
              'backoff-reconnect',
              KEEP_TARGET,
              KEEP_ROUTE,
              { $add: [NOW, 1000] },
              NOW,
              { code: 'transport', message: { $str: { $get: 'event.message' } } },
            ),
            retiredGenerations: { $get: 'memory.retiredGenerations' },
            consecutiveHeartbeatMisses: 0,
          },
        },
      ],
    },
    {
      on: 'authentication-failure',
      when: ACTIVE_GENERATION,
      effects: [
        { op: 'pushUnique', path: 'memory.retiredGenerations', value: { $get: 'event.generation' } },
        {
          op: 'merge',
          path: 'memory.snapshot',
          value: {
            state: 'authentication-error',
            generation: null,
            nextRetryAt: null,
            error: { code: 'authentication', message: { $str: { $get: 'event.message' } } },
          },
        },
        {
          op: 'set',
          path: 'memory',
          value: {
            state: 'authentication-error',
            snapshot: { $get: 'memory.snapshot' },
            retiredGenerations: { $get: 'memory.retiredGenerations' },
            consecutiveHeartbeatMisses: { $get: 'memory.consecutiveHeartbeatMisses' },
          },
        },
      ],
    },
    {
      on: 'terminal-failure',
      when: ACTIVE_GENERATION,
      effects: [
        { op: 'pushUnique', path: 'memory.retiredGenerations', value: { $get: 'event.generation' } },
        {
          op: 'merge',
          path: 'memory.snapshot',
          value: {
            state: 'terminal-error',
            generation: null,
            nextRetryAt: null,
            error: { code: 'terminal', message: { $str: { $get: 'event.message' } } },
          },
        },
        {
          op: 'set',
          path: 'memory',
          value: {
            state: 'terminal-error',
            snapshot: { $get: 'memory.snapshot' },
            retiredGenerations: { $get: 'memory.retiredGenerations' },
            consecutiveHeartbeatMisses: { $get: 'memory.consecutiveHeartbeatMisses' },
          },
        },
      ],
    },
    {
      on: 'reconnect-attempt',
      when: { $and: [{ $eq: [{ $get: 'memory.state' }, 'backoff-reconnect'] }, ACTIVE_GENERATION] },
      effects: [
        {
          op: 'merge',
          path: 'memory.snapshot',
          value: { state: 'resolving-target', nextRetryAt: null, error: null },
        },
        { op: 'merge', path: 'memory', value: { state: 'resolving-target' } },
      ],
    },
  ],
} as const);

export function runAndroidConnectionServiceTransitionChip(
  memory: AndroidConnectionServiceTransitionMemory,
  event: AndroidConnectionServiceEvent,
  ctx: { now: number; heartbeatMissesBeforeReconnect: number },
): AndroidConnectionServiceTransitionOutput {
  return evalNetworkWasm<
    {
      table: typeof ANDROID_CONNECTION_SERVICE_TRANSITION_TABLE;
      memory: AndroidConnectionServiceTransitionMemory;
      event: AndroidConnectionServiceEvent;
      ctx: { now: number; heartbeatMissesBeforeReconnect: number };
    },
    AndroidConnectionServiceTransitionOutput
  >('android_connection_service_transition', {
    table: ANDROID_CONNECTION_SERVICE_TRANSITION_TABLE,
    memory,
    event,
    ctx,
  });
}
