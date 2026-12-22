// @policy-table
import {
  DEFAULT_BRIDGE_SETTINGS,
  normalizeBridgeSettings,
  type BridgeSettings,
} from '../connection/bridge-settings';
import type {
  RelayAccountDirectory,
  RelayDirectoryDaemon,
  RelayDirectoryDevice,
  RelayEndpointCandidate,
  RelayTmuxSessionSnapshot,
} from '../connection/relay-directory';
import {
  deriveAppUpdateProjection,
  type AppUpdateProjection,
  type AppUpdateProjectionInput,
  type AppUpdateProjectionManifest,
} from '../interaction/projection';

export type PersistenceRevision = number;

export type PersistenceMutation =
  | {
      readonly type: 'replace-settings';
      readonly settings: BridgeSettings;
    }
  | {
      readonly type: 'replace-account';
      readonly account: RelayAccountDirectory | null;
    }
  | {
      readonly type: 'replace-update';
      readonly update: AppUpdateProjectionInput;
    };

export interface PersistenceProjection {
  readonly revision: PersistenceRevision;
  readonly settings: BridgeSettings;
  readonly account: RelayAccountDirectory | null;
  readonly update: AppUpdateProjection;
}

export interface PersistenceProjectionEvent {
  readonly revision: PersistenceRevision;
  readonly mutation: PersistenceMutation;
  readonly persistedAt: number;
}

const DEFAULT_UPDATE_PROJECTION_INPUT: AppUpdateProjectionInput = {
  preferences: {
    manifestUrl: '',
    manifestSource: 'none',
    autoCheckOnLaunch: true,
    ignoreUntilManualCheck: false,
  },
  latestManifest: null,
  availableManifest: null,
  checking: false,
  installing: false,
  lastError: null,
  updateStage: 'idle',
  runtimeVersionCode: 0,
};

export const VALID_RELAY_ENDPOINT_KIND_SET: ReadonlySet<RelayEndpointCandidate['kind']> = new Set([
  'lan',
  'rtc-direct',
  'tailscale',
  'ipv6',
  'ipv4',
  'relay-rtc',
]);

export const VALID_MANIFEST_SOURCE_SET: ReadonlySet<
  AppUpdateProjectionInput['preferences']['manifestSource']
> = new Set([
  'user-saved',
  'relay-injected',
  'server-connected',
  'manual-override',
  'none',
]);

type PersistenceMutationCodecTable = {
  readonly [K in PersistenceMutation['type']]: {
    readonly normalize: (
      mutation: Extract<PersistenceMutation, { type: K }>,
    ) => Extract<PersistenceMutation, { type: K }>;
    readonly project: (
      state: PersistenceProjection,
      revision: PersistenceRevision,
      mutation: Extract<PersistenceMutation, { type: K }>,
    ) => PersistenceProjection;
  };
};

const RAW_PERSISTENCE_MUTATION_CODEC_TABLE: PersistenceMutationCodecTable = {
  'replace-settings': {
    normalize: (mutation) => ({
      type: 'replace-settings',
      settings: normalizeBridgeSettings(mutation.settings),
    }),
    project: (state, revision, mutation) => ({
      ...state,
      revision,
      settings: normalizeBridgeSettings(mutation.settings),
    }),
  },
  'replace-account': {
    normalize: (mutation) => ({
      type: 'replace-account',
      account: mutation.account === null ? null : normalizeAccountDirectory(mutation.account),
    }),
    project: (state, revision, mutation) => ({
      ...state,
      revision,
      account: mutation.account === null ? null : normalizeAccountDirectory(mutation.account),
    }),
  },
  'replace-update': {
    normalize: (mutation) => ({
      type: 'replace-update',
      update: normalizeUpdateInput(mutation.update),
    }),
    project: (state, revision, mutation) => ({
      ...state,
      revision,
      update: deriveAppUpdateProjection(mutation.update),
    }),
  },
};

export const PERSISTENCE_MUTATION_CODEC_TABLE: PersistenceMutationCodecTable = Object.freeze(
  RAW_PERSISTENCE_MUTATION_CODEC_TABLE,
);

export const INITIAL_PERSISTENCE_REVISION = 0;
export const INITIAL_PERSISTENCE_PROJECTION: PersistenceProjection = Object.freeze({
  revision: INITIAL_PERSISTENCE_REVISION,
  settings: DEFAULT_BRIDGE_SETTINGS,
  account: null,
  update: deriveAppUpdateProjection(DEFAULT_UPDATE_PROJECTION_INPUT),
});

export function createPersistenceProjection(
  settings: BridgeSettings = DEFAULT_BRIDGE_SETTINGS,
  account: RelayAccountDirectory | null = null,
  update: AppUpdateProjectionInput = DEFAULT_UPDATE_PROJECTION_INPUT,
): PersistenceProjection {
  return {
    revision: INITIAL_PERSISTENCE_REVISION,
    settings: normalizeBridgeSettings(settings),
    account: account === null ? null : normalizeAccountDirectory(account),
    update: deriveAppUpdateProjection(normalizeUpdateInput(update)),
  };
}

export function applyPersistenceMutation(
  state: PersistenceProjection,
  mutation: PersistenceMutation,
  persistedAt = Date.now(),
): PersistenceProjectionEvent {
  return {
    revision: state.revision + 1,
    mutation: normalizePersistenceMutation(mutation),
    persistedAt,
  };
}

export function projectPersistenceEvent(
  state: PersistenceProjection,
  event: PersistenceProjectionEvent,
): PersistenceProjection {
return (event.revision !== state.revision + 1) ? (() => {
    throw new Error('persistence revision must advance by exactly one');
  })() : (() => {
const codec = PERSISTENCE_MUTATION_CODEC_TABLE[event.mutation.type] as {
    project: (s: PersistenceProjection, rev: PersistenceRevision, m: PersistenceMutation) => PersistenceProjection;
  };
return codec.project(state, event.revision, event.mutation);
})();
}

export function replayPersistenceEvents(
  events: readonly PersistenceProjectionEvent[],
  base: PersistenceProjection = INITIAL_PERSISTENCE_PROJECTION,
): PersistenceProjection {
  let state = base;
  for (const event of events) {
    state = projectPersistenceEvent(state, event);
  }
  return state;
}

export function serializePersistenceProjection(state: PersistenceProjection): string {
  return JSON.stringify(state);
}

function requireObjectRecord(input: unknown, message: string): Record<string, unknown> {
return (!input || typeof input !== 'object' || Array.isArray(input)) ? (() => {
    throw new Error(message);
  })() : (() => {
return input as Record<string, unknown>;
})();
}

function requireTrimmedString(value: unknown, message: string): string {
return (typeof value !== 'string' || !value.trim()) ? (() => {
    throw new Error(message);
  })() : (() => {
return value.trim();
})();
}

function requireNonNegativeSafeInt(value: unknown, message: string): number {
return (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) ? (() => {
    throw new Error(message);
  })() : (() => {
return value;
})();
}

function parsePresence(input: unknown, missingMessage: string, invalidMessage: string) {
const record = requireObjectRecord(input, missingMessage);
return (typeof record.connected !== 'boolean' || typeof record.lastSeenAt !== 'string' || !record.lastSeenAt.trim()) ? (() => {
    throw new Error(invalidMessage);
  })() : (() => {
return { connected: record.connected, lastSeenAt: record.lastSeenAt.trim() };
})();
}

export function parsePersistenceProjection(input: string): PersistenceProjection {
  const candidate = requireObjectRecord(JSON.parse(input) as unknown, 'persistence projection must be an object');
  const revision = requireNonNegativeSafeInt(candidate.revision, 'persistence revision must be a non-negative integer');
  return {
    ...createPersistenceProjection(
      normalizeBridgeSettings(candidate.settings),
      candidate.account === null || candidate.account === undefined ? null : normalizeAccountDirectory(candidate.account),
      normalizeUpdateInput(candidate.update),
    ),
    revision,
  };
}

function normalizeAccountDirectory(input: unknown): RelayAccountDirectory {
const candidate = requireObjectRecord(input, 'account directory must be an object');
return (candidate.schemaVersion !== 1) ? (() => {
    throw new Error('account directory schema version must be 1');
  })() : (() => {
const user = requireObjectRecord(candidate.user, 'account directory user must be an object');
const userId = user.id;
const username = user.username;
return (typeof userId !== 'string' || !userId.trim() || typeof username !== 'string' || !username.trim()) ? (() => {
    throw new Error('account directory user id and username are required');
  })() : (!Array.isArray(candidate.devices)) ? (() => {
    throw new Error('account directory devices must be an array');
  })() : (() => {
const updatedAt = requireTrimmedString(candidate.updatedAt, 'account directory updatedAt is required');
return {
    schemaVersion: 1,
    user: { id: userId.trim(), username: username.trim() },
    devices: candidate.devices.map((device) => normalizeAccountDevice(device)),
    updatedAt,
  };
})();
})();
}

function normalizeAccountDevice(input: unknown): RelayDirectoryDevice {
const candidate = requireObjectRecord(input, 'account device must be an object');
const deviceId = requireTrimmedString(candidate.deviceId, 'account device id is required');
const deviceName = requireTrimmedString(candidate.deviceName, 'account device name is required');
const platform = requireTrimmedString(candidate.platform, 'account device platform is required');
const appVersion = requireTrimmedString(candidate.appVersion, 'account device appVersion is required');
const client = parsePresence(
    candidate.client,
    'account device client presence is required',
    'account device client presence is invalid',
  );
const daemon = candidate.daemon;
return (daemon !== null && (!daemon || typeof daemon !== 'object' || Array.isArray(daemon))) ? (() => {
    throw new Error('account device daemon must be null or an object');
  })() : (() => {
return {
    deviceId,
    deviceName,
    platform,
    appVersion,
    client,
    daemon: daemon === null || daemon === undefined ? null : normalizeAccountDaemon(daemon),
  };
})();
}

function normalizeAccountDaemon(input: unknown): RelayDirectoryDaemon {
const candidate = requireObjectRecord(input, 'account daemon must be an object');
const hostId = requireTrimmedString(candidate.hostId, 'account daemon hostId is required');
const version = requireTrimmedString(candidate.version, 'account daemon version is required');
const presence = parsePresence(
    candidate.presence,
    'account daemon presence is required',
    'account daemon presence is invalid',
  );
return (!Array.isArray(candidate.endpoints)) ? (() => {
    throw new Error('account daemon endpoints must be an array');
  })() : (!Array.isArray(candidate.sessions)) ? (() => {
    throw new Error('account daemon sessions must be an array');
  })() : (() => {
const lastPublishedAt = requireTrimmedString(candidate.lastPublishedAt, 'account daemon lastPublishedAt is required');
return {
    hostId,
    version,
    presence,
    endpoints: candidate.endpoints.map((endpoint) => normalizeAccountEndpoint(endpoint)),
    sessions: candidate.sessions.map((session) => normalizeAccountSession(session)),
    lastPublishedAt,
  };
})();
}

function normalizeAccountEndpoint(input: unknown): RelayEndpointCandidate {
const candidate = requireObjectRecord(input, 'account endpoint must be an object');
const id = requireTrimmedString(candidate.id, 'account endpoint id is required');
return (typeof candidate.authRequired !== 'boolean') ? (() => {
    throw new Error('account endpoint authRequired is required');
  })() : (() => {
const lastSeenAt = requireTrimmedString(candidate.lastSeenAt, 'account endpoint lastSeenAt is required');
const kind = requireTrimmedString(candidate.kind, 'account endpoint kind is required');
return (!VALID_RELAY_ENDPOINT_KIND_SET.has(kind as RelayEndpointCandidate['kind'])) ? (() => {
    throw new Error('account endpoint kind is invalid');
  })() : (() => {
return {
    id,
    kind: kind as RelayEndpointCandidate['kind'],
    ...(typeof candidate.host === 'string' && candidate.host.trim() ? { host: candidate.host.trim() } : {}),
    ...(typeof candidate.port === 'number' && Number.isInteger(candidate.port) && candidate.port > 0 ? { port: candidate.port } : {}),
    ...(typeof candidate.wsUrl === 'string' && candidate.wsUrl.trim() ? { wsUrl: candidate.wsUrl.trim() } : {}),
    ...(typeof candidate.relayHostId === 'string' && candidate.relayHostId.trim() ? { relayHostId: candidate.relayHostId.trim() } : {}),
    ...(typeof candidate.authToken === 'string' ? { authToken: candidate.authToken } : {}),
    authRequired: candidate.authRequired,
    lastSeenAt,
  };
})();
})();
}

function normalizeAccountSession(input: unknown): RelayTmuxSessionSnapshot {
  const candidate = requireObjectRecord(input, 'account session must be an object');
  const name = requireTrimmedString(candidate.name, 'account session name is required');
  const updatedAt = requireTrimmedString(candidate.updatedAt, 'account session updatedAt is required');
  return {
    name,
    ...(typeof candidate.cwd === 'string' && candidate.cwd.trim() ? { cwd: candidate.cwd.trim() } : {}),
    ...(typeof candidate.title === 'string' && candidate.title.trim() ? { title: candidate.title.trim() } : {}),
    updatedAt,
  };
}

function normalizeUpdateInput(input: unknown): AppUpdateProjectionInput {
  const candidate = requireObjectRecord(input, 'update projection must be an object');
  const prefs = requireObjectRecord(candidate.preferences, 'update preferences are required');
  const runtimeVersionCode = requireNonNegativeSafeInt(
    candidate.runtimeVersionCode,
    'update runtimeVersionCode is invalid',
  );
  const manifestSource =
    typeof prefs.manifestSource === 'string'
    && VALID_MANIFEST_SOURCE_SET.has(prefs.manifestSource as AppUpdateProjectionInput['preferences']['manifestSource'])
      ? (prefs.manifestSource as AppUpdateProjectionInput['preferences']['manifestSource'])
      : 'none';
  return {
    preferences: {
      manifestUrl: typeof prefs.manifestUrl === 'string' ? prefs.manifestUrl : '',
      manifestSource,
      autoCheckOnLaunch: typeof prefs.autoCheckOnLaunch === 'boolean' ? prefs.autoCheckOnLaunch : true,
      ...(typeof prefs.skippedVersionCode === 'number' ? { skippedVersionCode: prefs.skippedVersionCode } : {}),
      ignoreUntilManualCheck: typeof prefs.ignoreUntilManualCheck === 'boolean' ? prefs.ignoreUntilManualCheck : false,
      ...(typeof prefs.lastCheckedAt === 'number' ? { lastCheckedAt: prefs.lastCheckedAt } : {}),
      ...(typeof prefs.lastSeenVersionCode === 'number' ? { lastSeenVersionCode: prefs.lastSeenVersionCode } : {}),
    },
    latestManifest:
      candidate.latestManifest === null || candidate.latestManifest === undefined
        ? null
        : normalizeUpdateManifest(candidate.latestManifest),
    availableManifest:
      candidate.availableManifest === null || candidate.availableManifest === undefined
        ? null
        : normalizeUpdateManifest(candidate.availableManifest),
    checking: typeof candidate.checking === 'boolean' ? candidate.checking : false,
    installing: typeof candidate.installing === 'boolean' ? candidate.installing : false,
    lastError: typeof candidate.lastError === 'string' || candidate.lastError === null ? candidate.lastError : null,
    updateStage: typeof candidate.updateStage === 'string' ? candidate.updateStage : 'idle',
    runtimeVersionCode,
  };
}

function normalizeUpdateManifest(input: unknown): AppUpdateProjectionManifest {
const candidate = requireObjectRecord(input, 'update manifest must be an object');
const versionCode = requireNonNegativeSafeInt(candidate.versionCode, 'update manifest versionCode is invalid');
const versionName = requireTrimmedString(candidate.versionName, 'update manifest versionName is required');
const apkUrl = requireTrimmedString(candidate.apkUrl, 'update manifest apkUrl is required');
const sha256 = requireTrimmedString(candidate.sha256, 'update manifest sha256 is required');
return (!Array.isArray(candidate.notes) || candidate.notes.some((note) => typeof note !== 'string')) ? (() => {
    throw new Error('update manifest notes must be a string array');
  })() : (() => {
return {
    versionCode,
    versionName,
    ...(typeof candidate.buildNumber === 'number' ? { buildNumber: candidate.buildNumber } : {}),
    apkUrl,
    sha256,
    ...(typeof candidate.size === 'number' ? { size: candidate.size } : {}),
    notes: [...candidate.notes] as string[],
    ...(typeof candidate.publishedAt === 'string' && candidate.publishedAt.trim() ? { publishedAt: candidate.publishedAt.trim() } : {}),
    ...(typeof candidate.channel === 'string' && candidate.channel.trim() ? { channel: candidate.channel.trim() } : {}),
  };
})();
}

function normalizePersistenceMutation(mutation: PersistenceMutation): PersistenceMutation {
  const codec = PERSISTENCE_MUTATION_CODEC_TABLE[mutation.type] as {
    normalize: (m: PersistenceMutation) => PersistenceMutation;
  };
  return codec.normalize(mutation);
}
