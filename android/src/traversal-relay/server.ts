import {
  ZTERM_QUICK_PHRASES_PUSH_TOPIC,
  ZTERM_REMOTE_WINDOW_SHORTCUTS_PUSH_TOPIC,
  evaluateFrameDispatchTable,
  isAccountBroadcastTopic,
  sendWireJsonFrame,
  type FrameDispatchRow,
} from '@zterm/shared';
import { createServer, type IncomingMessage, type ServerResponse } from 'http';
import { existsSync, mkdirSync, readFileSync } from 'fs';
import { basename, dirname, join, resolve } from 'path';
import { WebSocketServer, WebSocket } from 'ws';
import { randomUUID } from 'crypto';
import {
  filterRelayDirectoryByAppId,
  validateRelayDirectoryUpdatePayload,
  type RelayEndpointCandidate,
  type RelayRegisteredApp,
  type RelayTmuxSessionSnapshot,
} from '@zterm/shared/relay-directory';
import {
  CLI_SLOT_CONFIG_SCHEMA_VERSION,
  SlotConfigValidationError,
  parseSyncedSlot,
  parseSyncedSlotBinding,
  parseSyncedSlots,
} from '@zterm/shared/connection/cli-slot-config';
import { TraversalRelayClientDebugStore } from './client-debug-store';
import {
  TraversalRelayClientTelemetryStore,
  type StoredClientTelemetryRecord,
} from './client-telemetry-store';
import {
  TraversalRelayStore,
  type TraversalRelayPublicUser,
} from './store';
import {
  RelaySlotConfigStore,
} from './slot-config-store';
import {
  RelayLayoutSyncStore,
  SyncedLayoutNotFoundError,
} from './layout-sync-store';
import { RelayFileHubConfigStore } from './file-hub-config-store';
import {
  RelayNetworkPolicyStore,
  type GlobalNetworkPriorityPolicy,
} from './network-policy-store';
import { RelayQuickPhrasesStore } from './quick-phrases-store';
import { RelayRemoteWindowShortcutsStore } from './remote-window-shortcuts-store';
import {
  asString,
  clientPeerLaneLeaseKey,
  deviceKey,
  extractAccessToken,
  hostKey,
  normalizeClientPeerLane,
  readJsonBody,
  sendDeviceEnvelope,
  sendHostEnvelope,
  serveHtml,
  serveJson,
  writeCorsHeaders,
} from './server-helpers';
import { buildAuthPage, buildCasdoorRedirectPage } from './auth-page';
import { buildConsolePage } from './console-page';
import {
  CasdoorAuthError,
  CasdoorClient,
  CasdoorTokenVerifier,
  resolveCasdoorConfigFromEnv,
  type CasdoorRole,
} from './casdoor-auth';
import {
  assertCondition,
  failWith,
  requireValue,
} from './casdoor-auth-helpers';
import {
  decideAdminGuard,
  decideCasdoorUserUpsertAction,
  decideRelayAuthSource,
  decideWebhookExecutionPlan,
  decideWsQuotaAdmission,
  type RelayAdminGuardAction,
  type RelayAuthSourceAction,
  type RelayCasdoorUserUpsertAction,
  type RelayWebhookExecutionAction,
  type RelayWsQuotaAdmissionAction,
} from './relay-casdoor-server-policy';
import {
  issueTurnCredentials,
  resolveTurnCredentialConfigFromEnv,
  type IssuedTurnCredentials,
} from './turn-credentials';
import {
  DeviceQuotaExceededError,
  RelaySqliteStore,
  type AdminUserSummary,
} from './sqlite-store';
import {
  ApiRouteError,
  assertSlotBindingIdentities,
  extractBearerAccessToken,
  handleApiRouteError,
  parseSlotNumberFromPath,
  readBoundedJsonObject,
  rejectUnknownBodyKeys,
  requireMachineString,
  resolveBasePath,
  resolveDefaultDeviceQuota,
  resolveHost,
  resolvePort,
  resolveSqlitePath,
  resolveStorePath,
  resolveUpdatesDir,
  sendSlotConfigSuccess,
  validateCleanupDeviceIds,
} from './http-api-helpers';
import {
  RELAY_CLIENT_PEER_ADMIT_CHIPS,
  RELAY_CLIENT_PEER_ADMIT_TABLE,
  RELAY_CLIENT_SIGNAL_FORWARD_CHIPS,
  RELAY_CLIENT_SIGNAL_FORWARD_TABLE,
  RELAY_DEVICE_STREAM_FRAME_POLICY_CHIPS,
  RELAY_DEVICE_STREAM_FRAME_POLICY_TABLE,
  RELAY_HOST_ENVELOPE_ROUTE_CHIPS,
  RELAY_HOST_ENVELOPE_ROUTE_TABLE,
  RELAY_HOST_REGISTRATION_ADMIT_CHIPS,
  RELAY_HOST_REGISTRATION_TABLE,
  RELAY_HTTP_AUTH_GATE_CHIPS,
  RELAY_HTTP_AUTH_GATE_TABLE,
  serveRelayUpdateStaticFile,
  type RelayHttpAuthMode,
} from './relay-server-chips';

interface SignalMessage {
  type: 'rtc-init' | 'rtc-offer' | 'rtc-answer' | 'rtc-candidate' | 'rtc-close' | 'rtc-error';
  payload?: Record<string, unknown>;
}

interface RelayHostEnvelope {
  type:
    | 'relay-ready'
    | 'relay-signal'
    | 'relay-peer-close'
    | 'relay-error'
    | 'directory-update'
    | 'global-network-policy-update'
    | 'client-telemetry-events';
  peerId?: string;
  message?: SignalMessage;
  reason?: string;
  hostId?: string;
  payload?: Record<string, unknown>;
  directory?: {
    endpoints?: RelayEndpointCandidate[];
    sessions?: RelayTmuxSessionSnapshot[];
    apps?: RelayRegisteredApp[];
    publishedAt?: string;
  };
}

interface DevicePresenceInputEnvelope {
  type: 'devices-request' | 'device-meta' | 'control-ping' | 'client-debug-log' | 'client-debug-snapshot';
  payload?: {
    deviceId?: string;
    deviceName?: string;
    platform?: string;
    appVersion?: string;
    sentAt?: number;
    entries?: Array<{ seq: number; ts: string; scope: string; payload?: string }>;
    requestId?: string;
    reason?: string;
    snapshot?: unknown;
  };
}

interface RelayHostConnection {
  socket: WebSocket;
  userId: string;
  username: string;
  hostId: string;
  deviceId: string;
  daemonVersion: string;
}

interface RelayClientConnection {
  socket: WebSocket;
  userId: string;
  username: string;
  hostId: string;
  deviceId: string;
  lane?: string;
  peerId: string;
  idleTimer: ReturnType<typeof setTimeout> | null;
  idleSince: number | null;
  lastIdleReason: string | null;
}

interface DeviceStreamConnection {
  id: string;
  socket: WebSocket;
  userId: string;
  username: string;
  deviceId: string;
  deviceName: string;
  platform: string;
  appVersion: string;
}

function resolveRequestOrigin(request: IncomingMessage) {
  const protocol = (request.headers['x-forwarded-proto'] as string | undefined)?.split(',')[0]?.trim() || 'http';
  const host = request.headers['x-forwarded-host'] || request.headers.host || `${HOST}:${PORT}`;
  return `${protocol}://${host}`;
}

function routePath(path: string) {
  const normalized = path.startsWith('/') ? path : `/${path}`;
  return `${BASE_PATH}${normalized}` || normalized;
}

function buildPublicBaseUrl(request: IncomingMessage) {
  return `${resolveRequestOrigin(request)}${BASE_PATH}/`;
}

function buildWebSocketBaseUrl(request: IncomingMessage) {
  const httpOrigin = resolveRequestOrigin(request);
  const wsOrigin = httpOrigin.startsWith('https://')
    ? `wss://${httpOrigin.slice('https://'.length)}`
    : httpOrigin.startsWith('http://')
      ? `ws://${httpOrigin.slice('http://'.length)}`
      : httpOrigin;
  return `${wsOrigin}${BASE_PATH}/`;
}

const PORT = resolvePort();
const HOST = resolveHost();
const STORE_PATH = resolveStorePath();
const SQLITE_PATH = resolveSqlitePath(STORE_PATH);
const DEFAULT_DEVICE_QUOTA = resolveDefaultDeviceQuota();
const UPDATES_DIR = resolveUpdatesDir(STORE_PATH);
const BASE_PATH = resolveBasePath();
const TURN_CREDENTIAL_CONFIG = resolveTurnCredentialConfigFromEnv();
const CASDOOR_ENV = resolveCasdoorConfigFromEnv();
const IS_CASDOOR_MODE = CASDOOR_ENV.mode === 'casdoor';
assertCondition(
  !IS_CASDOOR_MODE || Boolean(CASDOOR_ENV.config),
  () => new Error('ZTERM_AUTH_MODE=casdoor requires ZTERM_CASDOOR_ENDPOINT, ZTERM_CASDOOR_CLIENT_ID, and ZTERM_CASDOOR_CLIENT_SECRET'),
);
const CASDOOR_CONFIG = CASDOOR_ENV.config;
const casdoorClient = CASDOOR_CONFIG ? new CasdoorClient(CASDOOR_CONFIG) : null;
const casdoorVerifier = CASDOOR_CONFIG ? new CasdoorTokenVerifier(CASDOOR_CONFIG) : null;
const USE_SQLITE = IS_CASDOOR_MODE || Boolean(asString(process.env.ZTERM_RELAY_SQLITE_PATH));
const RELAY_CLIENT_PEER_IDLE_TIMEOUT_MS = 30 * 60 * 1000;
const RELAY_WS_CLOSE_DEVICE_QUOTA = 4003;
const RELAY_WS_CLOSE_DEVICE_REMOVED = 4010;
const store = USE_SQLITE ? null : new TraversalRelayStore(STORE_PATH);
const sqliteStore = USE_SQLITE ? new RelaySqliteStore(SQLITE_PATH, { defaultMaxDevices: DEFAULT_DEVICE_QUOTA }) : null;
mkdirSync(UPDATES_DIR, { recursive: true });
const slotConfigStore = USE_SQLITE ? null : new RelaySlotConfigStore(
  join(dirname(STORE_PATH), 'cli-slot-config.json'),
);
const layoutSyncStore = USE_SQLITE ? null : new RelayLayoutSyncStore(
  join(dirname(STORE_PATH), 'synced-layouts.json'),
);
const fileHubConfigStore = USE_SQLITE ? null : new RelayFileHubConfigStore(
  join(dirname(STORE_PATH), 'file-hub-config.json'),
);
const networkPolicyStore = USE_SQLITE ? null : new RelayNetworkPolicyStore(
  join(dirname(STORE_PATH), 'network-policy.json'),
);
const quickPhrasesStore = USE_SQLITE ? null : new RelayQuickPhrasesStore(
  join(dirname(STORE_PATH), 'quick-phrases.json'),
);
const remoteWindowShortcutsStore = USE_SQLITE ? null : new RelayRemoteWindowShortcutsStore(
  join(dirname(STORE_PATH), 'remote-window-shortcuts.json'),
);

interface RelayRequestUser extends TraversalRelayPublicUser {
  role: CasdoorRole;
  email: string;
  tokenExpSec?: number;
}

const dataOps = {
  summary: () => (sqliteStore ? sqliteStore.summary() : store!.summary()),
  listDevices: (userId: string) => (sqliteStore ? sqliteStore.listDevices(userId) : store!.listDevices(userId)),
  getAccountDirectory: (userId: string) => (sqliteStore ? sqliteStore.getAccountDirectory(userId) : store!.getAccountDirectory(userId)),
  resolveDeviceId: (userId: string, rawDeviceId: string) => (sqliteStore ? sqliteStore.resolveCanonicalDeviceId(userId, rawDeviceId) : asString(rawDeviceId)),
  setClientConnected: (opts: { userId: string; deviceId: string; deviceName?: string; platform?: string; appVersion?: string; connected: boolean }) => (
    sqliteStore ? sqliteStore.setClientConnected(opts) : store!.setClientConnected(opts)
  ),
  setDaemonConnected: (opts: { userId: string; deviceId: string; hostId: string; deviceName?: string; platform?: string; appVersion?: string; daemonVersion?: string; connected: boolean }) => (
    sqliteStore ? sqliteStore.setDaemonConnected(opts) : store!.setDaemonConnected(opts)
  ),
  clearOtherDaemonHostBindings: (opts: { userId: string; deviceId: string; hostId: string }) => (
    sqliteStore ? sqliteStore.clearOtherDaemonHostBindings(opts) : store!.clearOtherDaemonHostBindings(opts)
  ),
  publishDaemonDirectory: (opts: Parameters<TraversalRelayStore['publishDaemonDirectory']>[0]) => (
    sqliteStore ? sqliteStore.publishDaemonDirectory(opts) : store!.publishDaemonDirectory(opts)
  ),
  cleanupOfflineDevices: (userId: string, deviceIds: string[], isPhysicallyConnected: (deviceId: string, daemonHostId: string) => boolean) => (
    sqliteStore ? sqliteStore.cleanupOfflineDevices(userId, deviceIds, isPhysicallyConnected) : store!.cleanupOfflineDevices(userId, deviceIds, isPhysicallyConnected)
  ),
  listMachines: (userId: string) => (sqliteStore ? sqliteStore.listMachines(userId) : store!.listMachines(userId)),
  createEnrollChallenge: (userId: string, deviceId: string) => (sqliteStore ? sqliteStore.createEnrollChallenge(userId, deviceId) : store!.createEnrollChallenge(userId, deviceId)),
  verifyEnrollChallenge: (opts: Parameters<TraversalRelayStore['verifyEnrollChallenge']>[0]) => (sqliteStore ? sqliteStore.verifyEnrollChallenge(opts) : store!.verifyEnrollChallenge(opts)),
  createPossessionChallenge: (userId: string, machineId: string) => (sqliteStore ? sqliteStore.createPossessionChallenge(userId, machineId) : store!.createPossessionChallenge(userId, machineId)),
  verifyPossessionChallenge: (opts: Parameters<TraversalRelayStore['verifyPossessionChallenge']>[0]) => (sqliteStore ? sqliteStore.verifyPossessionChallenge(opts) : store!.verifyPossessionChallenge(opts)),
  revokeMachine: (userId: string, machineId: string) => (sqliteStore ? sqliteStore.revokeMachine(userId, machineId) : store!.revokeMachine(userId, machineId)),
  readCliSlots: (userId: string) => (sqliteStore ? sqliteStore.readCliSlots(userId) : slotConfigStore!.read(userId)),
  replaceAllCliSlots: (userId: string, slots: Parameters<RelaySlotConfigStore['replaceAll']>[1]) => (sqliteStore ? sqliteStore.replaceAllCliSlots(userId, slots) : slotConfigStore!.replaceAll(userId, slots)),
  replaceCliSlot: (userId: string, slot: number, binding: Parameters<RelaySlotConfigStore['replaceSlot']>[2]) => (sqliteStore ? sqliteStore.replaceCliSlot(userId, slot, binding) : slotConfigStore!.replaceSlot(userId, slot, binding)),
  listLayouts: (userId: string) => (sqliteStore ? sqliteStore.listSyncedLayouts(userId) : layoutSyncStore!.listLayouts(userId)),
  getLayout: (userId: string, layoutId: string) => (sqliteStore ? sqliteStore.getSyncedLayout(userId, layoutId) : layoutSyncStore!.getLayout(userId, layoutId)),
  createLayout: (userId: string, input: Parameters<RelayLayoutSyncStore['createLayout']>[1]) => (sqliteStore ? sqliteStore.createSyncedLayout(userId, input) : layoutSyncStore!.createLayout(userId, input)),
  updateLayout: (userId: string, layoutId: string, input: Parameters<RelayLayoutSyncStore['updateLayout']>[2]) => (sqliteStore ? sqliteStore.updateSyncedLayout(userId, layoutId, input) : layoutSyncStore!.updateLayout(userId, layoutId, input)),
  deleteLayout: (userId: string, layoutId: string, input?: Parameters<RelayLayoutSyncStore['deleteLayout']>[2]) => (sqliteStore ? sqliteStore.deleteSyncedLayout(userId, layoutId, input) : layoutSyncStore!.deleteLayout(userId, layoutId, input)),
  readFileHubConfig: (userId: string) => (sqliteStore ? sqliteStore.readFileHubConfig(userId) : fileHubConfigStore!.read(userId)),
  writeFileHubConfig: (userId: string, body: unknown) => (sqliteStore ? sqliteStore.writeFileHubConfig(userId, body) : fileHubConfigStore!.write(userId, body)),
  readNetworkPolicy: (userId: string) => (sqliteStore ? sqliteStore.readNetworkPolicy(userId) : networkPolicyStore!.read(userId)),
  writeNetworkPolicy: (userId: string, body: unknown) => (sqliteStore ? sqliteStore.writeNetworkPolicy(userId, body) : networkPolicyStore!.write(userId, body)),
  listQuickPhrases: (userId: string) => (sqliteStore ? sqliteStore.listQuickPhrases(userId) : quickPhrasesStore!.list(userId)),
  mergeQuickPhrases: (userId: string, incoming: unknown) => (sqliteStore ? sqliteStore.mergeQuickPhrases(userId, incoming) : quickPhrasesStore!.merge(userId, incoming)),
  readRemoteWindowShortcuts: (userId: string) => (sqliteStore ? sqliteStore.readRemoteWindowShortcuts(userId) : remoteWindowShortcutsStore!.read(userId)),
  writeRemoteWindowShortcuts: (userId: string, incoming: unknown) => (sqliteStore ? sqliteStore.writeRemoteWindowShortcuts(userId, incoming) : remoteWindowShortcutsStore!.write(userId, incoming)),
};

function requireSqliteStore(): RelaySqliteStore {
  return requireValue(sqliteStore, () => new ApiRouteError(501, 'sqlite_required', 'This endpoint requires SQLite storage mode'));
}

function assertAdminGuard(action: RelayAdminGuardAction, forbiddenMessage: string): void {
  const guards: Record<RelayAdminGuardAction, () => void> = {
    ALLOW: () => undefined,
    REJECT_UNAUTHENTICATED: () => failWith(new ApiRouteError(401, 'auth_invalid', 'bearer authentication is required')),
    REJECT_FORBIDDEN: () => failWith(new ApiRouteError(403, 'forbidden', forbiddenMessage)),
  };
  guards[action]();
}

function requireAdminUser(user: RelayRequestUser): void {
  assertAdminGuard(
    decideAdminGuard({ authenticated: true, isAdmin: user.role === 'admin', sameAccount: false }),
    'Administrator role is required',
  );
}

function resolveTargetUserId(caller: RelayRequestUser, requestedUserId: unknown): string {
  const raw = asString(requestedUserId);
  const sameAccount = !raw || raw === caller.id;
  assertAdminGuard(
    decideAdminGuard({ authenticated: true, isAdmin: caller.role === 'admin', sameAccount }),
    'Cannot modify devices owned by another user',
  );
  return sameAccount ? caller.id : raw;
}

function resolveTurnForUser(userId: string): IssuedTurnCredentials | null {
  return issueTurnCredentials(TURN_CREDENTIAL_CONFIG, userId);
}

function buildQuotaForUser(userId: string) {
  return sqliteStore
    ? sqliteStore.getDeviceQuotaStatus(userId, DEFAULT_DEVICE_QUOTA)
    : { used: store!.listDevices(userId).length, limit: null, unlimited: true, remaining: null };
}
const hosts = new Map<string, RelayHostConnection>();
const clients = new Map<string, RelayClientConnection>();
const idleClients = new Map<string, RelayClientConnection>();
const deviceStreams = new Map<string, DeviceStreamConnection>();
const liveClientDevices = new Map<string, Set<string>>();
const liveDaemonDevices = new Map<string, Set<string>>();
const clientDebugStore = new TraversalRelayClientDebugStore();
const clientTelemetryStore = new TraversalRelayClientTelemetryStore({
  filePath: join(dirname(STORE_PATH), 'client-telemetry.json'),
});

function addLivePresence(map: Map<string, Set<string>>, connectionId: string, userId: string, deviceId: string) {
  const key = deviceKey(userId, deviceId);
  const current = map.get(key) || new Set<string>();
  current.add(connectionId);
  map.set(key, current);
}

function removeLivePresence(map: Map<string, Set<string>>, connectionId: string, userId: string, deviceId: string) {
const key = deviceKey(userId, deviceId);
const current = map.get(key);
if ((!current)) return false;
current.delete(connectionId);
if ((current.size === 0)) {
map.delete(key);
return false;
}
return true;
}

function buildHealthSnapshot(request: IncomingMessage) {
  return {
    ok: true,
    generatedAt: new Date().toISOString(),
    pid: process.pid,
    origin: resolveRequestOrigin(request),
    basePath: BASE_PATH || '/',
    listeners: {
      host: HOST,
      port: PORT,
    },
    store: dataOps.summary(),
    authMode: CASDOOR_ENV.mode,
    storageMode: USE_SQLITE ? 'sqlite' : 'json',
    updates: {
      dir: UPDATES_DIR,
      manifestPresent: existsSync(join(UPDATES_DIR, 'latest.json')),
    },
    relay: {
      hosts: hosts.size,
      clients: clients.size,
      deviceStreams: deviceStreams.size,
      liveClientDevices: liveClientDevices.size,
      liveDaemonDevices: liveDaemonDevices.size,
    },
    turn: buildHealthTurnSnapshot(),
  };
}

function resolveUpdateFilePath(pathname: string) {
const updatesPrefix = routePath('/updates/');
if ((!pathname.startsWith(updatesPrefix))) return null;
const relativePath = pathname.slice(updatesPrefix.length);
const safeName = basename(relativePath);
const updatesRoot = resolve(UPDATES_DIR);
const absolutePath = resolve(updatesRoot, safeName);
return (absolutePath !== updatesRoot && !absolutePath.startsWith(`${updatesRoot}/`)) ? (null) : (absolutePath);
}

function buildHealthTurnSnapshot() {
  const configured = Boolean(TURN_CREDENTIAL_CONFIG && TURN_CREDENTIAL_CONFIG.urls.length > 0);
  const mode = TURN_CREDENTIAL_CONFIG?.sharedSecret ? 'ephemeral' : 'static';
  return configured
    ? {
      configured: true,
      url: TURN_CREDENTIAL_CONFIG!.urls[0],
      mode,
      ttlSeconds: TURN_CREDENTIAL_CONFIG!.ttlSeconds ?? 7200,
      username: mode === 'ephemeral' ? 'ephemeral' : (TURN_CREDENTIAL_CONFIG!.staticUsername ? 'configured' : ''),
      credential: (TURN_CREDENTIAL_CONFIG!.sharedSecret || TURN_CREDENTIAL_CONFIG!.staticCredential) ? 'configured' : '',
    }
    : null;
}

function buildAuthPayload(
  request: IncomingMessage,
  user: RelayRequestUser,
  accessToken?: string,
  refreshToken?: string,
  expiresAt?: string,
) {
  return {
    ok: true,
    authMode: CASDOOR_ENV.mode,
    ...(CASDOOR_CONFIG ? { casdoorOrigin: CASDOOR_CONFIG.endpoint, casdoorOrg: CASDOOR_CONFIG.organization } : {}),
    accessToken,
    ...(refreshToken ? { refreshToken } : {}),
    ...(expiresAt ? { expiresAt } : {}),
    user,
    quota: buildQuotaForUser(user.id),
    devices: dataOps.listDevices(user.id),
    directory: dataOps.getAccountDirectory(user.id),
    turn: resolveTurnForUser(user.id),
    relayBaseUrl: buildPublicBaseUrl(request),
    signalBaseUrl: buildPublicBaseUrl(request),
    ws: {
      devices: `${buildWebSocketBaseUrl(request)}ws/devices`,
      host: `${buildWebSocketBaseUrl(request)}ws/host`,
      client: `${buildWebSocketBaseUrl(request)}ws/client`,
    },
  };
}

function broadcastDevices(userId: string) {
  const devices = dataOps.listDevices(userId);
  const directory = dataOps.getAccountDirectory(userId);
  Array.from(deviceStreams.values())
    .filter((connection) => connection.userId === userId)
    .forEach((connection) => {
      sendDeviceEnvelope(connection.socket, {
        type: 'devices-snapshot',
        payload: { devices },
      });
      sendDeviceEnvelope(connection.socket, {
        type: 'directory-snapshot',
        payload: { directory },
      });
    });
}

async function resolveCasdoorRequestUser(accessToken: string): Promise<RelayRequestUser> {
  const verifier = requireValue(casdoorVerifier, () => new ApiRouteError(500, 'auth_misconfigured', 'Casdoor verifier is not configured'));
  const db = requireValue(sqliteStore, () => new ApiRouteError(500, 'auth_misconfigured', 'Casdoor verifier is not configured'));
  const identity = await verifier.verifyToken(accessToken);
  const check = verifier.isIdentityAllowed(identity);
  assertCondition(
    check.allowed,
    () => new ApiRouteError(401, check.reason ?? 'auth_invalid', `Token rejected: ${check.reason ?? 'unauthorized'}`),
  );
  const existing = db.getUserMappingByCasdoorSub(identity.sub) ?? db.getUserMappingByUsername(identity.username);
  const upsertAction: RelayCasdoorUserUpsertAction = decideCasdoorUserUpsertAction({
    hasExisting: Boolean(existing),
    subChanged: Boolean(existing && existing.casdoorSub !== identity.sub),
    emailChanged: Boolean(existing && identity.email && existing.email !== identity.email),
    roleChanged: Boolean(existing && existing.role !== identity.role),
  });
  const upsertHandlers: Record<RelayCasdoorUserUpsertAction, () => NonNullable<typeof existing>> = {
    CREATE: () => db.upsertUserMapping({
      userId: identity.userId,
      casdoorSub: identity.sub,
      username: identity.username,
      email: identity.email,
      role: identity.role,
      disabled: identity.isForbidden,
    }),
    UPDATE: () => db.upsertUserMapping({
      userId: existing!.userId,
      casdoorSub: identity.sub,
      username: existing!.username,
      email: identity.email || existing!.email,
      role: identity.role,
    }),
    KEEP: () => existing!,
  };
  const mapping = upsertHandlers[upsertAction]();
  const markDisabled = (): void => {
    verifier.markUserDisabled(mapping.userId, true);
    verifier.markUserDisabled(identity.sub, true);
  };
  void (mapping.disabled && markDisabled());
  assertCondition(!mapping.disabled, () => new ApiRouteError(403, 'user_disabled', 'User account is disabled'));
  return {
    id: mapping.userId,
    username: mapping.username,
    email: mapping.email,
    role: mapping.role,
    createdAt: mapping.createdAt,
    tokenExpSec: identity.exp,
  };
}

async function authenticateAccessToken(accessToken: string): Promise<RelayRequestUser | null> {
  const source: RelayAuthSourceAction = decideRelayAuthSource({ hasToken: Boolean(accessToken), isCasdoorMode: IS_CASDOOR_MODE });
  const resolvers: Record<RelayAuthSourceAction, () => Promise<RelayRequestUser | null>> = {
    REJECT_MISSING_TOKEN: async () => null,
    CASDOOR: async () => {
      try {
        return await resolveCasdoorRequestUser(accessToken);
      } catch {
        return null;
      }
    },
    LEGACY: async () => {
      const user = store?.authenticate(accessToken) ?? null;
      return user ? { ...user, role: 'user', email: '' } : null;
    },
  };
  return resolvers[source]();
}

async function authenticateBearerRequest(request: IncomingMessage): Promise<RelayRequestUser> {
  const accessToken = extractBearerAccessToken(request);
  const source: RelayAuthSourceAction = decideRelayAuthSource({ hasToken: Boolean(accessToken), isCasdoorMode: IS_CASDOOR_MODE });
  const resolvers: Record<RelayAuthSourceAction, () => Promise<RelayRequestUser>> = {
    REJECT_MISSING_TOKEN: async () => failWith(new ApiRouteError(401, 'auth_invalid', 'bearer authentication is required')),
    CASDOOR: async () => {
      try {
        return await resolveCasdoorRequestUser(accessToken);
      } catch (error) {
        const rethrow = error instanceof ApiRouteError || error instanceof CasdoorAuthError;
        return failWith(rethrow ? error : new ApiRouteError(401, 'auth_invalid', error instanceof Error ? error.message : 'invalid access token'));
      }
    },
    LEGACY: async () => {
      const user = requireValue(store?.authenticate(accessToken) ?? null, () => new ApiRouteError(401, 'auth_invalid', 'invalid access token'));
      return { ...user, role: 'user', email: '' };
    },
  };
  return resolvers[source]();
}

function decodeLayoutIdFromPathTail(pathTail: string): string {
if ((!pathTail || pathTail.includes('/'))) throw new SyncedLayoutNotFoundError(pathTail || '');
try {
    return decodeURIComponent(pathTail);
  } catch {
    throw new ApiRouteError(400, 'invalid_layout_sync', 'layout id is invalid');
  }
}

function parsePositiveExpectedVersion(value: unknown, errorMessage: string): number {
if ((typeof value !== 'number' || !Number.isInteger(value) || value < 1)) throw new ApiRouteError(400, 'invalid_layout_sync', errorMessage);
return value;
}

function isTrackedSocketPresent(socket: WebSocket): boolean {
  return socket.readyState !== WebSocket.CLOSED;
}

function isDevicePhysicallyConnected(userId: string, deviceId: string, daemonHostId: string): boolean {
  const hostPools: ReadonlyArray<Iterable<{ userId: string; deviceId: string; hostId?: string; socket: WebSocket }>> = [
    hosts.values(), clients.values(), idleClients.values(), deviceStreams.values(),
  ];
  return hostPools.some((pool) => {
    for (const entry of pool) if ((entry.userId === userId && (entry.deviceId === deviceId || (entry.hostId !== undefined && entry.hostId === daemonHostId)) && isTrackedSocketPresent(entry.socket))) return true;
    return false;
  });
}

interface RelayHttpRouteCtx {
  request: IncomingMessage;
  response: ServerResponse;
  url: URL;
  pathname: string;
  pathTail: string;
  user: RelayRequestUser;
  body: Record<string, unknown>;
}

interface RelayHttpRouteRow {
  readonly id: string;
  readonly methods: readonly string[];
  readonly exactPaths?: readonly string[];
  readonly prefixPath?: string;
  readonly suffixPath?: string;
  readonly auth: RelayHttpAuthMode;
  readonly bodySchema?: { readonly allowedKeys: readonly string[]; readonly errorCode: string };
  readonly handle: (ctx: RelayHttpRouteCtx) => Promise<void> | void;
}

const RELAY_PROBE_MAX_BYTES = 4 * 1024 * 1024;
const RELAY_PROBE_MAX_CONCURRENT = 4;
let activeRelayProbeCount = 0;

function clampProbeInt(raw: string | null, fallback: number, min: number, max: number): number {
const n = raw ? Number.parseInt(raw, 10) : Number.NaN;
return (!Number.isFinite(n)) ? (fallback) : (Math.max(min, Math.min(max, n)));
}

function hashProbeId(probeId: string): number {
  let h = 2166136261;
  for (let i = 0; i < probeId.length; i += 1) {
    h ^= probeId.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

function buildZprbFrame(probeIdHash: number, seq: number, sentUs: bigint, packetBytes: number): Buffer {
  const buf = Buffer.alloc(packetBytes);
  buf.write('ZPRB', 0, 'ascii');
  buf.writeUInt32BE(probeIdHash >>> 0, 4);
  buf.writeUInt32BE(seq >>> 0, 8);
  buf.writeBigUInt64BE(sentUs, 12);
  return buf;
}

async function handleDiagnosticsProbeBurstGet(url: URL, request: IncomingMessage, response: ServerResponse): Promise<void> {
if ((activeRelayProbeCount >= RELAY_PROBE_MAX_CONCURRENT)) {
serveJson(response, { ok: false, error: 'too_many_concurrent_probes' }, 429);
return;
}
return (async () => {
const packetBytes = clampProbeInt(url.searchParams.get('packetBytes'), 1150, 64, 1400);
const targetKbps = clampProbeInt(url.searchParams.get('targetKbps'), 4000, 250, 20000);
const durationMs = clampProbeInt(url.searchParams.get('durationMs'), 1200, 300, 3000);
const probeId = asString(url.searchParams.get('probeId')) || randomUUID();
const probeHash = hashProbeId(probeId);
const bytesPerSec = (targetKbps * 1000) / 8;
const maxFramesByDuration = Math.max(1, Math.floor((bytesPerSec * (durationMs / 1000)) / packetBytes));
const maxFramesByCap = Math.max(1, Math.floor(RELAY_PROBE_MAX_BYTES / packetBytes));
const totalFrames = Math.min(maxFramesByDuration, maxFramesByCap);
const intervalMs = Math.max(0.25, (packetBytes / bytesPerSec) * 1000);
activeRelayProbeCount += 1;
let aborted = false;
request.on('close', () => { aborted = true; });
try {
    writeCorsHeaders(response);
    response.writeHead(200, {
      'Content-Type': 'application/octet-stream',
      'Cache-Control': 'no-store',
      'X-Accel-Buffering': 'no',
      'X-Zterm-Probe-Id': probeId,
      'X-Zterm-Packet-Bytes': String(packetBytes),
      'X-Zterm-Planned-Frames': String(totalFrames),
      'X-Zterm-Target-Kbps': String(targetKbps),
    });
    const startNs = process.hrtime.bigint();
    flowLabel2: for (let seq = 0; seq < totalFrames; seq += 1) {
      if ((aborted || response.destroyed)) { break flowLabel2; }
      const nowNs = process.hrtime.bigint();
      const targetNs = startNs + BigInt(Math.round(seq * intervalMs * 1_000_000));
      const waitMs = Number(targetNs - nowNs) / 1_000_000;
      if ((waitMs >= 1)) await new Promise((r) => setTimeout(r, Math.floor(waitMs)));
      if ((aborted || response.destroyed)) { break flowLabel2; }
      const sentUs = process.hrtime.bigint() / 1000n;
      const frame = buildZprbFrame(probeHash, seq, sentUs, packetBytes);
      response.write(frame);
    }
        if ((!response.destroyed)) response.end();
  } finally {
    activeRelayProbeCount = Math.max(0, activeRelayProbeCount - 1);
  }
})();
}

async function handleDiagnosticsProbeBurstPost(request: IncomingMessage, response: ServerResponse): Promise<void> {
if ((activeRelayProbeCount >= RELAY_PROBE_MAX_CONCURRENT)) {
serveJson(response, { ok: false, error: 'too_many_concurrent_probes' }, 429);
return;
}
return (async () => {
activeRelayProbeCount += 1;
try {
    const startNs = process.hrtime.bigint();
    let totalBytes = 0;
    let chunks = 0;
    await new Promise<void>((resolveDone, rejectDone) => {
      request.on('data', (chunk: Buffer) => {
        totalBytes += chunk.length;
        chunks += 1;
                if ((totalBytes > RELAY_PROBE_MAX_BYTES)) {
          request.destroy();
          resolveDone();
        }
      });
      request.on('end', () => resolveDone());
      request.on('error', (err) => rejectDone(err));
    });
    const elapsedMs = Math.max(1, Number(process.hrtime.bigint() - startNs) / 1_000_000);
    const cappedBytes = Math.min(totalBytes, RELAY_PROBE_MAX_BYTES);
    const goodputMbps = (cappedBytes * 8) / (elapsedMs * 1000);
    serveJson(response, {
      ok: true,
      receivedBytes: cappedBytes,
      chunks,
      elapsedMs: Number(elapsedMs.toFixed(1)),
      goodputMbps: Number(goodputMbps.toFixed(2)),
    });
  } finally {
    activeRelayProbeCount = Math.max(0, activeRelayProbeCount - 1);
  }
})();
}

const RELAY_HTTP_ROUTE_TABLE: readonly RelayHttpRouteRow[] = [
  {
    id: 'health', methods: ['GET'], exactPaths: ['/health'], auth: 'public',
    handle: ({ request, response }) => serveJson(response, buildHealthSnapshot(request)),
  },
  {
    id: 'diagnostics-probe-burst-get', methods: ['GET'], exactPaths: ['/api/diagnostics/probe-burst'], auth: 'public',
    handle: async ({ request, response, url }) => { await handleDiagnosticsProbeBurstGet(url, request, response); },
  },
  {
    id: 'diagnostics-probe-burst-post', methods: ['POST'], exactPaths: ['/api/diagnostics/probe-burst'], auth: 'public',
    handle: async ({ request, response }) => { await handleDiagnosticsProbeBurstPost(request, response); },
  },
  {
    id: 'updates-manifest', methods: ['GET', 'HEAD'], exactPaths: ['/updates/latest.json'], auth: 'public',
    handle: ({ request, response }) => {
const manifestPath = join(UPDATES_DIR, 'latest.json');
if ((!existsSync(manifestPath))) {
serveJson(response, { ok: false, message: 'update manifest not found' }, 404, { omitBody: request.method === 'HEAD' });
return;
}
try {
        serveJson(response, JSON.parse(readFileSync(manifestPath, 'utf-8')), 200, { omitBody: request.method === 'HEAD' });
      } catch (error) {
        serveJson(response, { ok: false, message: `invalid update manifest: ${error instanceof Error ? error.message : String(error)}` }, 500, { omitBody: request.method === 'HEAD' });
      }
return undefined;
},
  },
  {
    id: 'updates-file', methods: ['GET', 'HEAD'], prefixPath: '/updates/', auth: 'public',
    handle: ({ request, response, pathname }) =>
      serveRelayUpdateStaticFile({
        request,
        response,
        filePath: resolveUpdateFilePath(pathname),
      }),
  },
  {
    id: 'console-page', methods: ['GET'], exactPaths: ['/console'], auth: 'public',
    handle: ({ response }) => serveHtml(response, buildConsolePage({
      basePath: BASE_PATH,
      casdoorEndpoint: CASDOOR_CONFIG?.endpoint ?? '',
      casdoorClientId: CASDOOR_CONFIG?.clientId ?? '',
      casdoorOrg: CASDOOR_CONFIG?.organization ?? 'zterm',
      routePath,
      ...(CASDOOR_CONFIG?.redirectUri ? { redirectUri: CASDOOR_CONFIG.redirectUri } : {}),
    })),
  },
  {
    id: 'auth-page-login', methods: ['GET'], exactPaths: ['/', '/login'], auth: 'public',
    handle: ({ response }) => {
      if (IS_CASDOOR_MODE) {
        serveHtml(response, buildCasdoorRedirectPage(routePath('/console'), '正在前往 ZTerm 统一登录控制台…'));
        return;
      }
      serveHtml(response, buildAuthPage('login', routePath, BASE_PATH));
    },
  },
  {
    id: 'auth-page-register', methods: ['GET'], exactPaths: ['/register'], auth: 'public',
    handle: ({ response }) => {
      if (IS_CASDOOR_MODE && casdoorClient) {
        serveHtml(response, buildCasdoorRedirectPage(casdoorClient.buildSignupUrl(), '正在前往 Casdoor 邀请码注册页面…'));
        return;
      }
      serveHtml(response, buildAuthPage('register', routePath, BASE_PATH));
    },
  },
  {
    id: 'auth-register', methods: ['POST'], exactPaths: ['/api/auth/register'], auth: 'public',
    handle: async ({ request, response }) => {
      if (IS_CASDOOR_MODE && casdoorClient) {
        serveJson(response, {
          ok: false,
          code: 'invite_signup_required',
          message: 'Public direct registration is disabled; use the Casdoor invite-code signup page.',
          signupUrl: casdoorClient.buildSignupUrl(),
        }, 403);
        return;
      }
      try {
        const body = await readJsonBody<{ username?: string; password?: string }>(request);
        serveJson(response, { ok: true, user: store!.register(asString(body.username), asString(body.password)) }, 201);
      } catch (error) {
        serveJson(response, { ok: false, message: error instanceof Error ? error.message : String(error) }, 400);
      }
    },
  },
  {
    id: 'auth-login', methods: ['POST'], exactPaths: ['/api/auth/login'], auth: 'public',
    handle: async ({ request, response }) => {
      try {
        const body = await readJsonBody<{ username?: string; password?: string }>(request);
        const runCasdoor = async () => {
          const tokens = await casdoorClient!.loginWithPassword(asString(body.username), asString(body.password));
          const user = await resolveCasdoorRequestUser(tokens.accessToken);
          const expiresAt = typeof tokens.expiresIn === 'number'
            ? new Date(Date.now() + tokens.expiresIn * 1000).toISOString()
            : undefined;
          serveJson(response, buildAuthPayload(request, user, tokens.accessToken, tokens.refreshToken, expiresAt));
        };
        const runLegacy = async () => {
          const login = store!.login(asString(body.username), asString(body.password));
          serveJson(response, buildAuthPayload(request, { ...login.user, role: 'user', email: '' }, login.token, login.refreshToken, login.expiresAt));
        };
        await (IS_CASDOOR_MODE && casdoorClient ? runCasdoor() : runLegacy());
      } catch (error) {
        const structured = error instanceof ApiRouteError || error instanceof CasdoorAuthError;
        void (structured
          ? handleApiRouteError(response, error)
          : serveJson(response, { ok: false, message: error instanceof Error ? error.message : String(error) }, 401));
      }
    },
  },
  {
    id: 'auth-oidc-exchange', methods: ['POST'], exactPaths: ['/api/auth/oidc/exchange'], auth: 'public',
    handle: async ({ request, response }) => {
      try {
        assertCondition(
          IS_CASDOOR_MODE && Boolean(casdoorClient),
          () => new ApiRouteError(404, 'oidc_not_enabled', 'OIDC exchange requires Casdoor auth mode'),
        );
        const body = await readJsonBody<{ code?: string; codeVerifier?: string; redirectUri?: string }>(request);
        const code = asString(body.code);
        const codeVerifier = asString(body.codeVerifier);
        assertCondition(Boolean(code && codeVerifier), () => new ApiRouteError(400, 'invalid_oidc_request', 'code and codeVerifier are required'));
        const tokens = await casdoorClient!.exchangeOidcCode({
          code,
          codeVerifier,
          redirectUri: asString(body.redirectUri) || undefined,
        });
        const user = await resolveCasdoorRequestUser(tokens.accessToken);
        const expiresAt = typeof tokens.expiresIn === 'number'
          ? new Date(Date.now() + tokens.expiresIn * 1000).toISOString()
          : undefined;
        serveJson(response, buildAuthPayload(request, user, tokens.accessToken, tokens.refreshToken, expiresAt));
      } catch (error) {
        handleApiRouteError(response, error);
      }
    },
  },
  {
    id: 'auth-refresh', methods: ['POST'], exactPaths: ['/api/auth/refresh'], auth: 'public',
    handle: async ({ request, response }) => {
      try {
        const body = await readJsonBody<{ refreshToken?: string }>(request).catch(() => ({} as { refreshToken?: string }));
        const rawToken = asString(body.refreshToken) || extractBearerAccessToken(request);
        assertCondition(Boolean(rawToken), () => new ApiRouteError(401, 'auth_invalid', 'refreshToken is required'));
        const runCasdoor = async () => {
          const tokens = await casdoorClient!.refreshAccessToken(rawToken);
          const user = await resolveCasdoorRequestUser(tokens.accessToken);
          const expiresAt = typeof tokens.expiresIn === 'number'
            ? new Date(Date.now() + tokens.expiresIn * 1000).toISOString()
            : undefined;
          serveJson(response, buildAuthPayload(request, user, tokens.accessToken, tokens.refreshToken ?? rawToken, expiresAt));
        };
        const runLegacy = async () => {
          const refreshed = store!.refreshToken(rawToken);
          serveJson(response, buildAuthPayload(request, { ...refreshed.user, role: 'user', email: '' }, refreshed.token, refreshed.refreshToken, refreshed.expiresAt));
        };
        await (IS_CASDOOR_MODE && casdoorClient ? runCasdoor() : runLegacy());
      } catch (error) {
        const structured = error instanceof ApiRouteError || error instanceof CasdoorAuthError;
        void (structured
          ? handleApiRouteError(response, error)
          : serveJson(response, { ok: false, code: 'auth_invalid', message: error instanceof Error ? error.message : String(error) }, 401));
      }
    },
  },
  {
    id: 'auth-logout', methods: ['POST'], exactPaths: ['/api/auth/logout'], auth: 'bearer-strict',
    handle: ({ request, response, user }) => {
      const accessToken = extractBearerAccessToken(request)!;
      const nowSec = Math.floor(Date.now() / 1000);
      const casdoorExpSec = typeof user.tokenExpSec === 'number' && Number.isFinite(user.tokenExpSec)
        ? user.tokenExpSec
        : nowSec;
      void (IS_CASDOOR_MODE && casdoorVerifier
        ? casdoorVerifier.markTokenRevoked(accessToken, casdoorExpSec)
        : store!.revokeToken(accessToken));
      serveJson(response, { ok: true, user: { id: user.id } });
    },
  },
  {
    id: 'auth-me', methods: ['GET'], exactPaths: ['/api/auth/me'], auth: 'token-or-query',
    handle: ({ request, response, user }) => serveJson(response, buildAuthPayload(request, user)),
  },
  {
    id: 'turn-credentials', methods: ['GET'], exactPaths: ['/api/turn'], auth: 'bearer-strict',
    handle: ({ response, user }) => {
      const turn = resolveTurnForUser(user.id);
      void (turn
        ? serveJson(response, { ok: true, turn })
        : serveJson(response, { ok: false, code: 'turn_not_configured', message: 'TURN is not configured' }, 404));
    },
  },
  {
    id: 'casdoor-webhook', methods: ['POST'], exactPaths: ['/api/internal/casdoor-webhook'], auth: 'public',
    handle: async ({ request, response }) => {
      const enabled = IS_CASDOOR_MODE && Boolean(casdoorClient && casdoorVerifier && sqliteStore);
      const secretValid = enabled ? casdoorClient!.verifyWebhookSecret(request.headers) : false;
      const body = enabled && secretValid ? await readJsonBody<Record<string, unknown>>(request).catch(() => ({})) : {};
      const event = enabled && secretValid ? casdoorClient!.parseWebhookEvent(body) : { kind: 'ignore' as const, subjectKeys: [], isForbidden: false, isDeleted: false, action: '' };
      const plan = decideWebhookExecutionPlan({ enabled, secretValid, eventKind: event.kind });
      const collectMatchedUserIds = (): string[] => {
        const db = sqliteStore!;
        return Array.from(new Set(
          event.subjectKeys.flatMap((key) => [
            db.getUserMappingByCasdoorSub(key)?.userId,
            db.getUserMappingByUsername(key)?.userId,
            db.getUserMapping(key)?.userId,
          ]).filter((id): id is string => Boolean(id)),
        ));
      };
      const markKeysDisabled = (keys: readonly string[], disabled: boolean): void => {
        keys.forEach((key) => casdoorVerifier!.markUserDisabled(key, disabled));
      };
      const markKeysRevokedAfter = (keys: readonly string[], epochSec: number): void => {
        keys.forEach((key) => casdoorVerifier!.markUserRevokedAfter(key, epochSec));
      };
      const collectMappingKeys = (targetUserId: string): string[] => {
        const mapping = sqliteStore!.getUserMapping(targetUserId);
        return mapping ? [mapping.userId, mapping.casdoorSub ?? '', mapping.username].filter(Boolean) : [];
      };
      const handlers: Record<RelayWebhookExecutionAction, () => void> = {
        WEBHOOK_DISABLED: () => serveJson(response, { ok: false, code: 'webhook_disabled', message: 'Casdoor webhook requires Casdoor mode' }, plan.statusCode),
        UNAUTHORIZED: () => serveJson(response, { ok: false, code: 'unauthorized', message: 'Invalid webhook secret' }, plan.statusCode),
        DISABLE_AND_DISCONNECT: () => {
          const db = sqliteStore!;
          const matchedUserIds = collectMatchedUserIds();
          markKeysDisabled(event.subjectKeys, true);
          const disconnectedSockets = matchedUserIds.reduce((total, targetUserId) => {
            const mapping = db.getUserMapping(targetUserId);
            void (mapping && markKeysDisabled(collectMappingKeys(targetUserId), true));
            void (mapping && db.upsertUserMapping({
              userId: mapping.userId,
              casdoorSub: mapping.casdoorSub,
              username: mapping.username,
              disabled: true,
            }));
            const closed = disconnectAllUserSockets(targetUserId, 4001, plan.disconnectReason ?? 'account disabled');
            db.appendAuditLog({
              actorUserId: 'casdoor-webhook',
              actorUsername: 'casdoor',
              action: plan.auditAction ?? `webhook.${event.kind}`,
              targetUserId,
              detail: { action: event.action, disconnectedSockets: closed },
            });
            return total + closed;
          }, 0);
          serveJson(response, { ok: true, event: event.kind, matchedUsers: matchedUserIds.length, disconnectedSockets });
        },
        ENABLE: () => {
          const db = sqliteStore!;
          const matchedUserIds = collectMatchedUserIds();
          markKeysDisabled(event.subjectKeys, false);
          matchedUserIds.forEach((targetUserId) => {
            const mapping = db.getUserMapping(targetUserId);
            void (mapping && markKeysDisabled(collectMappingKeys(targetUserId), false));
            void (mapping && db.upsertUserMapping({
              userId: mapping.userId,
              casdoorSub: mapping.casdoorSub,
              username: mapping.username,
              disabled: false,
            }));
          });
          serveJson(response, { ok: true, event: event.kind, matchedUsers: matchedUserIds.length, disconnectedSockets: 0 });
        },
        REVOKE_AND_DISCONNECT: () => {
          const matchedUserIds = collectMatchedUserIds();
          const nowSec = Math.floor(Date.now() / 1000);
          markKeysRevokedAfter(event.subjectKeys, nowSec);
          const disconnectedSockets = matchedUserIds.reduce((total, targetUserId) => {
            markKeysRevokedAfter(collectMappingKeys(targetUserId), nowSec);
            return total + disconnectAllUserSockets(targetUserId, 4001, plan.disconnectReason ?? 'session logged out');
          }, 0);
          serveJson(response, { ok: true, event: event.kind, matchedUsers: matchedUserIds.length, disconnectedSockets });
        },
        NOOP: () => {
          const matchedUserIds = collectMatchedUserIds();
          serveJson(response, { ok: true, event: event.kind, matchedUsers: matchedUserIds.length, disconnectedSockets: 0 });
        },
      };
      handlers[plan.action]();
    },
  },
  {
    id: 'devices-list', methods: ['GET'], exactPaths: ['/api/devices'], auth: 'token-or-query',
    handle: ({ response, user }) => serveJson(response, {
      ok: true,
      user,
      quota: buildQuotaForUser(user.id),
      devices: dataOps.listDevices(user.id),
    }),
  },
  {
    id: 'devices-merge', methods: ['POST'], exactPaths: ['/api/devices/merge'], auth: 'bearer-strict',
    bodySchema: { allowedKeys: ['targetDeviceId', 'sourceDeviceIds', 'userId'], errorCode: 'invalid_device_merge' },
    handle: ({ response, user, body }) => {
      const db = requireSqliteStore();
      const targetUserId = resolveTargetUserId(user, body.userId);
      const targetDeviceId = asString(body.targetDeviceId);
      const sourceDeviceIds = Array.isArray(body.sourceDeviceIds)
        ? body.sourceDeviceIds.map((entry) => asString(entry)).filter(Boolean)
        : [];
      const result = db.mergeDevices({
        userId: targetUserId,
        targetDeviceId,
        sourceDeviceIds,
      });
      result.mergedSourceIds.forEach((sourceId) => {
        disconnectDeviceSockets(targetUserId, sourceId, RELAY_WS_CLOSE_DEVICE_REMOVED, 'device merged into primary');
      });
      db.appendAuditLog({
        actorUserId: user.id,
        actorUsername: user.username,
        action: 'device.merge',
        targetUserId,
        targetDeviceId: result.targetDevice.deviceId,
        detail: {
          mergedSourceIds: result.mergedSourceIds,
          absorbedHostIds: result.absorbedHostIds,
          rewrittenSlotCount: result.rewrittenSlotCount,
        },
      });
      broadcastDevices(targetUserId);
      serveJson(response, {
        ok: true,
        ...result,
        quota: buildQuotaForUser(targetUserId),
      });
    },
  },
  {
    id: 'machines-list', methods: ['GET'], exactPaths: ['/api/machines'], auth: 'token-or-query',
    handle: ({ response, user }) => serveJson(response, { ok: true, user, machines: dataOps.listMachines(user.id) }),
  },
  {
    id: 'machines-enroll-challenge', methods: ['POST'], exactPaths: ['/api/machines/enroll/challenge'], auth: 'bearer-strict',
    bodySchema: { allowedKeys: ['deviceId'], errorCode: 'invalid_machine_request' },
    handle: ({ response, user, body }) => {
      const challenge = dataOps.createEnrollChallenge(user.id, requireMachineString(body, 'deviceId'));
      serveJson(response, { ok: true, ...challenge });
    },
  },
  {
    id: 'machines-enroll-verify', methods: ['POST'], exactPaths: ['/api/machines/enroll/verify'], auth: 'bearer-strict',
    bodySchema: { allowedKeys: ['requestId', 'challenge', 'deviceToken', 'displayName'], errorCode: 'invalid_machine_request' },
    handle: ({ response, user, body }) => {
      const machine = dataOps.verifyEnrollChallenge({
        userId: user.id,
        requestId: requireMachineString(body, 'requestId'),
        challenge: requireMachineString(body, 'challenge'),
        deviceToken: requireMachineString(body, 'deviceToken'),
        displayName: asString(body.displayName),
      });
      serveJson(response, { ok: true, machineId: machine.machineId, ownerAccountId: machine.ownerAccountId });
    },
  },
  {
    id: 'machines-possession-challenge', methods: ['POST'], exactPaths: ['/api/machines/possession/challenge'], auth: 'bearer-strict',
    bodySchema: { allowedKeys: ['machineId'], errorCode: 'invalid_machine_request' },
    handle: ({ response, user, body }) => {
      const challenge = dataOps.createPossessionChallenge(user.id, requireMachineString(body, 'machineId'));
      serveJson(response, { ok: true, ...challenge });
    },
  },
  {
    id: 'machines-possession-verify', methods: ['POST'], exactPaths: ['/api/machines/possession/verify'], auth: 'bearer-strict',
    bodySchema: { allowedKeys: ['requestId', 'challenge', 'deviceToken'], errorCode: 'invalid_machine_request' },
    handle: ({ response, user, body }) => {
      const machine = dataOps.verifyPossessionChallenge({
        userId: user.id,
        requestId: requireMachineString(body, 'requestId'),
        challenge: requireMachineString(body, 'challenge'),
        deviceToken: requireMachineString(body, 'deviceToken'),
      });
      serveJson(response, { ok: true, machineId: machine.machineId, ownerAccountId: machine.ownerAccountId });
    },
  },
  {
    id: 'machines-revoke', methods: ['POST'], prefixPath: '/api/machines/', suffixPath: '/revoke', auth: 'bearer-strict',
    handle: ({ response, user, pathTail }) => {
if ((!pathTail || pathTail.includes('/'))) throw new ApiRouteError(404, 'machine_not_found', 'machine was not found');
let machineId = '';
try { machineId = decodeURIComponent(pathTail); }
      catch { throw new ApiRouteError(400, 'invalid_machine_request', 'machineId is invalid'); }
const machine = dataOps.revokeMachine(user.id, machineId);
serveJson(response, { ok: true, machineId: machine.machineId, status: machine.status });
return undefined;
},
  },
  {
    id: 'cli-slots-get', methods: ['GET'], exactPaths: ['/api/cli/slots'], auth: 'bearer-strict',
    handle: ({ response, user }) => sendSlotConfigSuccess(response, user, dataOps.readCliSlots(user.id)),
  },
  {
    id: 'cli-slots-put-all', methods: ['PUT'], exactPaths: ['/api/cli/slots'], auth: 'bearer-strict',
    bodySchema: { allowedKeys: ['schemaVersion', 'slots'], errorCode: 'invalid_request' },
    handle: ({ response, user, body }) => {
if ((body.schemaVersion !== CLI_SLOT_CONFIG_SCHEMA_VERSION)) throw new SlotConfigValidationError('schemaVersion', `must be ${CLI_SLOT_CONFIG_SCHEMA_VERSION}`);
const slots = parseSyncedSlots(body.slots);
for (const slot of slots) assertSlotBindingIdentities(slot);
sendSlotConfigSuccess(response, user, dataOps.replaceAllCliSlots(user.id, slots));
return undefined;
},
  },
  {
    id: 'cli-slots-put-one', methods: ['PUT'], prefixPath: '/api/cli/slots/', auth: 'bearer-strict',
    bodySchema: { allowedKeys: ['schemaVersion', 'binding'], errorCode: 'invalid_request' },
    handle: ({ response, user, pathTail, body }) => {
const slot = parseSlotNumberFromPath(pathTail);
if ((body.schemaVersion !== CLI_SLOT_CONFIG_SCHEMA_VERSION)) throw new SlotConfigValidationError('schemaVersion', `must be ${CLI_SLOT_CONFIG_SCHEMA_VERSION}`);
const binding = parseSyncedSlotBinding(body.binding);
assertSlotBindingIdentities(binding);
parseSyncedSlot({ ...binding, slot });
sendSlotConfigSuccess(response, user, dataOps.replaceCliSlot(user.id, slot, binding));
return undefined;
},
  },
  {
    id: 'quick-phrases-get', methods: ['GET'], exactPaths: ['/api/quick-phrases'], auth: 'bearer-strict',
    handle: ({ response, user }) => {
      serveJson(response, { ok: true, phrases: dataOps.listQuickPhrases(user.id) });
    },
  },
  {
    id: 'quick-phrases-put', methods: ['PUT'], exactPaths: ['/api/quick-phrases'], auth: 'bearer-strict',
    bodySchema: { allowedKeys: ['phrases'], errorCode: 'invalid_quick_phrases' },
    handle: ({ response, user, body }) => {
      const phrases = dataOps.mergeQuickPhrases(user.id, body.phrases);
      broadcastAccountTopicPush(user.id, ZTERM_QUICK_PHRASES_PUSH_TOPIC, { phrases });
      serveJson(response, { ok: true, phrases });
    },
  },
  {
    id: 'remote-window-shortcuts-get', methods: ['GET'], exactPaths: ['/api/remote-window-shortcuts'], auth: 'bearer-strict',
    handle: ({ response, user }) => {
      const snapshot = dataOps.readRemoteWindowShortcuts(user.id);
      serveJson(response, { ok: true, ...snapshot });
    },
  },
  {
    id: 'remote-window-shortcuts-put', methods: ['PUT'], exactPaths: ['/api/remote-window-shortcuts'], auth: 'bearer-strict',
    bodySchema: { allowedKeys: ['items', 'updatedAt', 'updatedByDeviceId'], errorCode: 'invalid_remote_window_shortcuts' },
    handle: ({ response, user, body }) => {
      try {
        const result = dataOps.writeRemoteWindowShortcuts(user.id, body);
        if (result.applied) {
          broadcastAccountTopicPush(user.id, ZTERM_REMOTE_WINDOW_SHORTCUTS_PUSH_TOPIC, {
            items: result.items,
            updatedAt: result.updatedAt,
            ...(result.updatedByDeviceId ? { updatedByDeviceId: result.updatedByDeviceId } : {}),
          });
        }
        serveJson(response, { ok: true, ...result });
      } catch (error) {
        throw new ApiRouteError(
          400,
          'invalid_remote_window_shortcuts',
          error instanceof Error ? error.message : String(error),
        );
      }
    },
  },
  {
    id: 'app-topic-push', methods: ['POST'], exactPaths: ['/api/app/topic-push'], auth: 'bearer-strict',
    bodySchema: { allowedKeys: ['topic', 'body'], errorCode: 'invalid_app_topic' },
    handle: ({ response, user, body }) => {
      isAccountBroadcastTopic(body.topic) || failWith(new ApiRouteError(400, 'invalid_app_topic', 'topic is not an allowed account broadcast topic'));
      const pushBody = typeof body.body === 'object' && body.body !== null && !Array.isArray(body.body)
        ? body.body as Record<string, unknown>
        : {};
      broadcastAccountTopicPush(user.id, body.topic as string, pushBody);
      serveJson(response, { ok: true, topic: body.topic, sentAtMs: Date.now() });
    },
  },
  {
    id: 'layouts-list', methods: ['GET'], exactPaths: ['/api/layouts'], auth: 'bearer-strict',
    handle: ({ response, user }) => {
      serveJson(response, { ok: true, layouts: dataOps.listLayouts(user.id) });
    },
  },
  {
    id: 'layouts-create', methods: ['POST'], exactPaths: ['/api/layouts'], auth: 'bearer-strict',
    bodySchema: { allowedKeys: ['name', 'primaryItemId', 'items', 'updatedByDeviceId'], errorCode: 'invalid_layout_sync' },
    handle: ({ response, user, body }) => {
      const updatedByDeviceId = typeof body.updatedByDeviceId === 'string' ? body.updatedByDeviceId : undefined;
      const layout = dataOps.createLayout(user.id, {
        draft: {
          name: body.name as string,
          primaryItemId: body.primaryItemId as string,
          items: body.items as never,
        },
        ...(updatedByDeviceId ? { updatedByDeviceId } : {}),
      });
      serveJson(response, { ok: true, layout }, 201);
    },
  },
  {
    id: 'layouts-get-one', methods: ['GET'], prefixPath: '/api/layouts/', auth: 'bearer-strict',
    handle: ({ response, user, pathTail }) => {
      const layoutId = decodeLayoutIdFromPathTail(pathTail);
      serveJson(response, { ok: true, layout: dataOps.getLayout(user.id, layoutId) });
    },
  },
  {
    id: 'layouts-update-one', methods: ['PUT'], prefixPath: '/api/layouts/', auth: 'bearer-strict',
    bodySchema: { allowedKeys: ['name', 'primaryItemId', 'items', 'expectedVersion', 'updatedByDeviceId'], errorCode: 'invalid_layout_sync' },
    handle: ({ response, user, pathTail, body }) => {
      const layoutId = decodeLayoutIdFromPathTail(pathTail);
      const expectedVersion = body.expectedVersion !== undefined
        ? parsePositiveExpectedVersion(body.expectedVersion, 'expectedVersion must be a positive integer')
        : undefined;
      const updatedByDeviceId = typeof body.updatedByDeviceId === 'string' ? body.updatedByDeviceId : undefined;
      const layout = dataOps.updateLayout(user.id, layoutId, {
        draft: {
          name: body.name as string,
          primaryItemId: body.primaryItemId as string,
          items: body.items as never,
        },
        ...(expectedVersion !== undefined ? { expectedVersion } : {}),
        ...(updatedByDeviceId ? { updatedByDeviceId } : {}),
      });
      serveJson(response, { ok: true, layout });
    },
  },
  {
    id: 'layouts-delete-one', methods: ['DELETE'], prefixPath: '/api/layouts/', auth: 'bearer-strict',
    handle: ({ response, user, pathTail, url }) => {
      const layoutId = decodeLayoutIdFromPathTail(pathTail);
      const rawExpected = url.searchParams.get('expectedVersion');
      const expectedVersion = rawExpected !== null
        ? parsePositiveExpectedVersion(Number(rawExpected), 'expectedVersion query param must be a positive integer')
        : undefined;
      const deleted = dataOps.deleteLayout(user.id, layoutId, {
        ...(expectedVersion !== undefined ? { expectedVersion } : {}),
      });
      serveJson(response, { ok: true, ...deleted });
    },
  },
  {
    id: 'file-hub-config-get', methods: ['GET'], exactPaths: ['/api/file-hub/config'], auth: 'bearer-strict',
    handle: ({ response, user }) => {
      serveJson(response, { ok: true, config: dataOps.readFileHubConfig(user.id) });
    },
  },
  {
    id: 'file-hub-config-put', methods: ['PUT'], exactPaths: ['/api/file-hub/config'], auth: 'bearer-strict',
    bodySchema: {
      allowedKeys: [
        'schemaVersion',
        'defaultStorageDeviceId',
        'defaultStorageRoot',
        'shareDirName',
        'localMountRoot',
        'registeredStorageDevices',
        'updatedAt',
      ],
      errorCode: 'invalid_file_hub_config',
    },
    handle: ({ response, user, body }) => {
      try {
        const config = dataOps.writeFileHubConfig(user.id, body);
        serveJson(response, { ok: true, config });
      } catch (error) {
        throw new ApiRouteError(
          400,
          'invalid_file_hub_config',
          error instanceof Error ? error.message : String(error),
        );
      }
    },
  },
  {
    id: 'network-policy-get', methods: ['GET'], exactPaths: ['/api/network/policy'], auth: 'bearer-strict',
    handle: ({ response, user }) => {
      serveJson(response, { ok: true, policy: dataOps.readNetworkPolicy(user.id) });
    },
  },
  {
    id: 'network-policy-put', methods: ['PUT'], exactPaths: ['/api/network/policy'], auth: 'bearer-strict',
    bodySchema: {
      allowedKeys: ['primaryNetwork', 'updatedAtMs', 'updatedByDeviceId'],
      errorCode: 'invalid_network_policy',
    },
    handle: ({ response, user, body }) => {
      try {
        const result = dataOps.writeNetworkPolicy(user.id, body);
        if ((result.applied)) broadcastGlobalNetworkPolicy(user.id, result.policy);
        serveJson(response, { ok: true, applied: result.applied, policy: result.policy });
      } catch (error) {
        throw new ApiRouteError(
          400,
          'invalid_network_policy',
          error instanceof Error ? error.message : String(error),
        );
      }
    },
  },
  {
    id: 'devices-cleanup', methods: ['POST'], exactPaths: ['/api/devices/cleanup'], auth: 'bearer-strict',
    bodySchema: { allowedKeys: ['deviceIds'], errorCode: 'invalid_device_set' },
    handle: ({ response, user, body }) => {
      const deviceIds = validateCleanupDeviceIds(body.deviceIds);
      const result = dataOps.cleanupOfflineDevices(
        user.id, deviceIds,
        (deviceId, daemonHostId) => isDevicePhysicallyConnected(user.id, deviceId, daemonHostId),
      );
      if ((result.removedDeviceIds.length > 0)) try { broadcastDevices(user.id); }
        catch (error) { console.warn('device cleanup committed but directory notification failed', error); }
      serveJson(response, { ok: true, user: { id: user.id }, removedDeviceIds: result.removedDeviceIds, absentDeviceIds: result.absentDeviceIds });
    },
  },
  {
    id: 'devices-patch-one', methods: ['PATCH'], prefixPath: '/api/devices/', auth: 'bearer-strict',
    bodySchema: { allowedKeys: ['deviceName', 'alias', 'note', 'userId'], errorCode: 'invalid_device_update' },
    handle: ({ response, user, pathTail, body }) => {
      const db = requireSqliteStore();
      assertCondition(Boolean(pathTail && !pathTail.includes('/')), () => new ApiRouteError(404, 'device_not_found', 'Device not found'));
      const rawDeviceId = decodeURIComponent(pathTail);
      const targetUserId = resolveTargetUserId(user, body.userId);
      const device = db.updateDeviceMeta({
        userId: targetUserId,
        deviceId: rawDeviceId,
        ...(typeof body.deviceName === 'string' ? { deviceName: body.deviceName } : {}),
        ...(typeof body.alias === 'string' ? { alias: body.alias } : {}),
        ...(typeof body.note === 'string' ? { note: body.note } : {}),
      });
      db.appendAuditLog({
        actorUserId: user.id,
        actorUsername: user.username,
        action: 'device.update',
        targetUserId,
        targetDeviceId: device.deviceId,
        detail: {
          ...(typeof body.deviceName === 'string' ? { deviceName: device.deviceName } : {}),
          ...(typeof body.alias === 'string' ? { alias: device.alias } : {}),
          ...(typeof body.note === 'string' ? { note: device.note } : {}),
        },
      });
      broadcastDevices(targetUserId);
      serveJson(response, { ok: true, device });
    },
  },
  {
    id: 'devices-delete-one', methods: ['DELETE'], prefixPath: '/api/devices/', auth: 'bearer-strict',
    handle: ({ response, user, pathTail, url }) => {
      const db = requireSqliteStore();
      assertCondition(Boolean(pathTail && !pathTail.includes('/')), () => new ApiRouteError(404, 'device_not_found', 'Device not found'));
      const rawDeviceId = decodeURIComponent(pathTail);
      const targetUserId = resolveTargetUserId(user, url.searchParams.get('userId'));
      const canonicalDeviceId = db.resolveCanonicalDeviceId(targetUserId, rawDeviceId);
      const disconnectedSockets = disconnectDeviceSockets(
        targetUserId,
        canonicalDeviceId,
        RELAY_WS_CLOSE_DEVICE_REMOVED,
        'device deleted',
      );
      const result = db.deleteDevice({ userId: targetUserId, deviceId: canonicalDeviceId });
      db.appendAuditLog({
        actorUserId: user.id,
        actorUsername: user.username,
        action: 'device.delete',
        targetUserId,
        targetDeviceId: result.deletedDeviceId,
        detail: { detachedSlots: result.detachedSlots, disconnectedSockets },
      });
      broadcastDevices(targetUserId);
      serveJson(response, {
        ok: true,
        ...result,
        disconnectedSockets,
        quota: buildQuotaForUser(targetUserId),
      });
    },
  },
  {
    id: 'admin-users-list', methods: ['GET'], exactPaths: ['/api/admin/users'], auth: 'bearer-strict',
    handle: ({ response, user }) => {
      requireAdminUser(user);
      const db = requireSqliteStore();
      const users: AdminUserSummary[] = db.listAdminUsers(DEFAULT_DEVICE_QUOTA);
      serveJson(response, { ok: true, users });
    },
  },
  {
    id: 'admin-user-quota', methods: ['PATCH'], prefixPath: '/api/admin/users/', suffixPath: '/quota', auth: 'bearer-strict',
    bodySchema: { allowedKeys: ['maxDevices'], errorCode: 'invalid_quota_request' },
    handle: ({ response, user, pathTail, body }) => {
      requireAdminUser(user);
      const db = requireSqliteStore();
      const targetUserId = decodeURIComponent(pathTail);
      const rawMax = body.maxDevices;
      const maxDevices = rawMax === null ? null : (typeof rawMax === 'number' && Number.isInteger(rawMax) && rawMax > 0 ? rawMax : undefined);
      assertCondition(maxDevices !== undefined, () => new ApiRouteError(400, 'invalid_quota_request', 'maxDevices must be a positive integer or null'));
      const mapping = db.setUserQuota(targetUserId, maxDevices as number | null);
      db.appendAuditLog({
        actorUserId: user.id,
        actorUsername: user.username,
        action: 'admin.user.quota',
        targetUserId: mapping.userId,
        detail: { maxDevices },
      });
      serveJson(response, { ok: true, user: mapping, quota: db.getDeviceQuotaStatus(mapping.userId, DEFAULT_DEVICE_QUOTA) });
    },
  },
  {
    id: 'admin-user-kick', methods: ['POST'], prefixPath: '/api/admin/users/', suffixPath: '/kick', auth: 'bearer-strict',
    handle: ({ response, user, pathTail }) => {
      requireAdminUser(user);
      const db = requireSqliteStore();
      const targetUserId = decodeURIComponent(pathTail);
      const disconnectedSockets = disconnectAllUserSockets(targetUserId, 4001, 'kicked by administrator');
      db.appendAuditLog({
        actorUserId: user.id,
        actorUsername: user.username,
        action: 'admin.user.kick',
        targetUserId,
        detail: { disconnectedSockets },
      });
      serveJson(response, { ok: true, targetUserId, disconnectedSockets });
    },
  },
  {
    id: 'admin-devices-list', methods: ['GET'], exactPaths: ['/api/admin/devices'], auth: 'bearer-strict',
    handle: ({ response, user, url }) => {
      requireAdminUser(user);
      const db = requireSqliteStore();
      const userId = asString(url.searchParams.get('userId')) || undefined;
      const search = asString(url.searchParams.get('search')) || undefined;
      serveJson(response, { ok: true, devices: db.listAllDevices({ userId, search }) });
    },
  },
  {
    id: 'admin-audit-logs', methods: ['GET'], exactPaths: ['/api/admin/audit-logs'], auth: 'bearer-strict',
    handle: ({ response, user, url }) => {
      requireAdminUser(user);
      const db = requireSqliteStore();
      const limit = Number.parseInt(asString(url.searchParams.get('limit')) || '100', 10);
      const offset = Number.parseInt(asString(url.searchParams.get('offset')) || '0', 10);
      const targetUserId = asString(url.searchParams.get('targetUserId')) || undefined;
      const result = db.listAuditLogs({
        limit: Number.isFinite(limit) ? limit : 100,
        offset: Number.isFinite(offset) ? offset : 0,
        targetUserId,
      });
      serveJson(response, { ok: true, ...result });
    },
  },
  {
    id: 'directory-get', methods: ['GET'], exactPaths: ['/api/directory'], auth: 'token-or-query',
    handle: ({ response, url, user }) => {
      const appId = asString(url.searchParams.get('appId'));
      serveJson(response, { ok: true, user, directory: filterRelayDirectoryByAppId(dataOps.getAccountDirectory(user.id), appId || null) });
    },
  },
  {
    id: 'debug-client-devices', methods: ['GET'], exactPaths: ['/api/debug/client-devices'], auth: 'token-or-query',
    handle: ({ response, user }) => serveJson(response, { ok: true, user, devices: clientDebugStore.listDeviceSummaries(user.id) }),
  },
  {
    id: 'debug-client-device-logs', methods: ['GET'], exactPaths: ['/api/debug/client-device-logs'], auth: 'token-or-query',
    handle: ({ response, url, user }) => {
const deviceId = asString(url.searchParams.get('deviceId'));
if ((!deviceId)) {
serveJson(response, { ok: false, message: 'deviceId is required' }, 400);
return;
}
const limit = Number.parseInt(asString(url.searchParams.get('limit')) || '200', 10);
const scopeIncludes = asString(url.searchParams.get('scope'));
serveJson(response, {
        ok: true, user, deviceId,
        entries: clientDebugStore.listLogs(user.id, { deviceId, limit: Number.isFinite(limit) ? limit : 200, scopeIncludes: scopeIncludes || undefined }),
      });
return undefined;
},
  },
  {
    id: 'debug-client-device-snapshot', methods: ['GET'], exactPaths: ['/api/debug/client-device-snapshot'], auth: 'token-or-query',
    handle: ({ response, url, user }) => {
const deviceId = asString(url.searchParams.get('deviceId'));
if ((!deviceId)) {
serveJson(response, { ok: false, message: 'deviceId is required' }, 400);
return;
}
serveJson(response, { ok: true, user, deviceId, snapshot: clientDebugStore.getSnapshot(user.id, deviceId) });
return undefined;
},
  },
  {
    id: 'debug-client-device-request', methods: ['POST'], exactPaths: ['/api/debug/client-device-request'], auth: 'token-or-query',
    handle: async ({ request, response, user }) => {
const body = await readJsonBody<{ deviceId?: string; reason?: string; includeSnapshot?: boolean; includeLogs?: boolean; logLimit?: number }>(request);
const deviceId = asString(body.deviceId);
if ((!deviceId)) {
serveJson(response, { ok: false, message: 'deviceId is required' }, 400);
return;
}
return (async () => {
const requestId = randomUUID();
let delivered = 0;
flowLabel3: for (const connection of deviceStreams.values()) {
        if ((connection.userId !== user.id || connection.deviceId !== deviceId)) { continue flowLabel3; }
        sendDeviceEnvelope(connection.socket, {
          type: 'client-debug-request',
          payload: {
            requestId,
            reason: asString(body.reason) || 'remote-http-debug-request',
            includeSnapshot: body.includeSnapshot !== false,
            includeLogs: body.includeLogs !== false,
            logLimit: typeof body.logLimit === 'number' && Number.isFinite(body.logLimit) ? body.logLimit : 120,
          },
        });
        delivered += 1;
      }
serveJson(response, { ok: true, user, deviceId, requestId, delivered });
})();
},
  },
  {
    id: 'telemetry-client-events-post',
    methods: ['POST'],
    exactPaths: ['/api/telemetry/client-events'],
    auth: 'token-or-query',
    handle: async ({ request, response, user }) => {
      const body = await readJsonBody<{ deviceId?: string; events?: unknown[] }>(request);
      const rawDeviceId = asString(body.deviceId);
      if (!rawDeviceId) {
        serveJson(response, { ok: false, message: 'deviceId is required' }, 400);
        return;
      }
      if (!Array.isArray(body.events)) {
        serveJson(response, { ok: false, message: 'events array is required' }, 400);
        return;
      }
      const deviceId = dataOps.resolveDeviceId(user.id, rawDeviceId);
      const { acceptedEventIds, newlyStored } = clientTelemetryStore.ingestEvents(
        user.id,
        deviceId,
        body.events,
      );
      const pushedToHosts = newlyStored.length > 0
        ? pushTelemetryEventsToOnlineHosts(user.id, newlyStored)
        : 0;
      serveJson(response, { ok: true, user, deviceId, acceptedEventIds, pushedToHosts });
    },
  },
  {
    id: 'telemetry-host-events-get',
    methods: ['GET'],
    exactPaths: ['/api/telemetry/host-events'],
    auth: 'token-or-query',
    handle: ({ response, url, user }) => {
      const hostId = asString(url.searchParams.get('hostId'));
      if (!hostId) {
        serveJson(response, { ok: false, message: 'hostId is required' }, 400);
        return;
      }
      const rawLimit = Number.parseInt(asString(url.searchParams.get('limit')) || '50', 10);
      const includeAcked = asString(url.searchParams.get('includeAcked')).toLowerCase() === 'true';
      const records = clientTelemetryStore.listPendingForHost(user.id, hostId, {
        limit: Number.isFinite(rawLimit) ? rawLimit : 50,
        includeAcked,
      });
      serveJson(response, {
        ok: true,
        user,
        hostId,
        events: records.map((record) => record.event),
      });
    },
  },
  {
    id: 'telemetry-host-events-ack',
    methods: ['POST'],
    exactPaths: ['/api/telemetry/host-events/ack'],
    auth: 'token-or-query',
    handle: async ({ request, response, user }) => {
      const body = await readJsonBody<{ hostId?: string; eventIds?: unknown[] }>(request);
      const hostId = asString(body.hostId);
      if (!hostId) {
        serveJson(response, { ok: false, message: 'hostId is required' }, 400);
        return;
      }
      const eventIds = Array.isArray(body.eventIds)
        ? body.eventIds.filter((id): id is string => typeof id === 'string')
        : [];
      const { ackedCount } = clientTelemetryStore.ackForHost(user.id, hostId, eventIds);
      serveJson(response, { ok: true, user, hostId, ackedCount });
    },
  },
];

function matchRelayRouteRow(row: RelayHttpRouteRow, method: string, pathname: string): string | null {
if ((!row.methods.includes(method))) return null;
if ((row.exactPaths)) return row.exactPaths.some((p) => pathname === routePath(p)) ? '' : null;
if ((row.prefixPath)) {
const prefix = routePath(row.prefixPath);
return (!pathname.startsWith(prefix)) ? (null) : (row.suffixPath) ? ((!pathname.endsWith(row.suffixPath)) ? (null) : (pathname.slice(prefix.length, -row.suffixPath.length))) : (pathname.slice(prefix.length));
}
return null;
}

async function dispatchRelayHttpRouteTable(request: IncomingMessage, response: ServerResponse): Promise<void> {
  writeCorsHeaders(response);
  response.setHeader('Access-Control-Allow-Methods', 'GET,HEAD,POST,PUT,PATCH,DELETE,OPTIONS');
  const method = request.method || 'GET';
  const url = new URL(request.url || '/', resolveRequestOrigin(request));
  const pathname = url.pathname;

  let matchedRow: RelayHttpRouteRow | null = null;
  let matchedPathTail = '';
  if ((method !== 'OPTIONS')) flowLabel4: for (const row of RELAY_HTTP_ROUTE_TABLE) {
      const pathTail = matchRelayRouteRow(row, method, pathname);
      if ((pathTail !== null)) {
        matchedRow = row;
        matchedPathTail = pathTail!;
        break flowLabel4;
      }
    }

  const gateAction = RELAY_HTTP_AUTH_GATE_CHIPS.run(RELAY_HTTP_AUTH_GATE_TABLE, {
    method,
    matchedAuthMode: matchedRow?.auth ?? null,
    hasBodySchema: Boolean(matchedRow?.bodySchema),
  });

    switchBlock1: switch ((gateAction)) {
    case ('respond-options-204'):
      {
        response.statusCode = 204;
              response.end();
              return;
      }
    case ('respond-not-found-404'):
      {
        serveJson(response, { ok: false, message: 'not found' }, 404);
              return;
      }
    case ('dispatch-public'):
      {
        await matchedRow!.handle({
                request,
                response,
                url,
                pathname,
                pathTail: matchedPathTail,
                user: null as unknown as RelayRequestUser,
                body: {},
              });
              return;
      }
    case ('authenticate-token-or-query'):
      {
        const accessToken = extractAccessToken(request, url);
              const user = accessToken ? await authenticateAccessToken(accessToken) : null;
              if ((!user)) {
                serveJson(response, { ok: false, message: 'unauthorized' }, 401);
                return;
              }
              const liveUser = user!;
              await matchedRow!.handle({
                request,
                response,
                url,
                pathname,
                pathTail: matchedPathTail,
                user: liveUser,
                body: {},
              });
              return;
      }
    case ('authenticate-bearer-and-validate-body'):
      {
        try {
                const user = await authenticateBearerRequest(request);
                const schema = matchedRow!.bodySchema!;
                const body = await readBoundedJsonObject(request, schema.errorCode);
                rejectUnknownBodyKeys(body, [...schema.allowedKeys], schema.errorCode);
                await matchedRow!.handle({
                  request,
                  response,
                  url,
                  pathname,
                  pathTail: matchedPathTail,
                  user,
                  body,
                });
              } catch (error) {
                handleApiRouteError(response, error);
              }
              return;
      }
    case ('authenticate-bearer-only'):
      {
        try {
                const user = await authenticateBearerRequest(request);
                await matchedRow!.handle({
                  request,
                  response,
                  url,
                  pathname,
                  pathTail: matchedPathTail,
                  user,
                  body: {},
                });
              } catch (error) {
                handleApiRouteError(response, error);
              }
              return;
      }
  }
}

async function handleHttpRequest(request: IncomingMessage, response: ServerResponse) {
  await dispatchRelayHttpRouteTable(request, response);
}

const server = createServer((request, response) => {
  handleHttpRequest(request, response).catch((error) => {
    serveJson(response, { ok: false, message: error instanceof Error ? error.message : String(error) }, 500);
  });
});

const wss = new WebSocketServer({ noServer: true });

function closeClientPeer(peerId: string, reason: string, options?: { notifyHost?: boolean }) {
const client = clients.get(peerId);
const idleEntry = [...idleClients.entries()].find(([, candidate]) => candidate.peerId === peerId) || null;
const target = client || idleEntry?.[1] || null;
if ((!target)) return undefined;
clients.delete(peerId);
if ((idleEntry)) idleClients.delete(idleEntry[0]);
if ((target.idleTimer)) {
  clearTimeout(target.idleTimer);
  target.idleTimer = null;
}
if ((options?.notifyHost)) {
  const host = hosts.get(hostKey(target.userId, target.hostId));
    if ((host)) sendHostEnvelope(host.socket, {
      type: 'relay-peer-close',
      peerId: target.peerId,
      reason,
    });
}
if ((target.socket.readyState < WebSocket.CLOSING)) target.socket.close(1013, reason.slice(0, 120));
return undefined;
}

function closeIdleClientPeer(leaseKey: string, reason: string) {
const client = idleClients.get(leaseKey);
if ((!client)) return undefined;
idleClients.delete(leaseKey);
clients.delete(client.peerId);
client.idleTimer = null;
const host = hosts.get(hostKey(client.userId, client.hostId));
if ((host)) sendHostEnvelope(host.socket, {
    type: 'relay-peer-close',
    peerId: client.peerId,
    reason,
  });
if ((client.socket.readyState < WebSocket.CLOSING)) client.socket.close(1013, reason.slice(0, 120));
return undefined;
}

function markClientPeerIdle(client: RelayClientConnection, reason: string) {
const leaseKey = clientPeerLaneLeaseKey(client.userId, client.hostId, client.deviceId, client.lane);
if ((!leaseKey)) {
closeClientPeer(client.peerId, reason, { notifyHost: true });
return;
}
clients.delete(client.peerId);
if ((client.idleTimer)) clearTimeout(client.idleTimer);
client.idleSince = Date.now();
client.lastIdleReason = reason;
idleClients.set(leaseKey, client);
client.idleTimer = setTimeout(() => closeIdleClientPeer(leaseKey, reason), RELAY_CLIENT_PEER_IDLE_TIMEOUT_MS);
client.idleTimer.unref?.();
return undefined;
}

function resumeIdleClientPeer(options: {
  userId: string;
  username: string;
  hostId: string;
  deviceId: string;
  lane?: string;
  socket: WebSocket;
}) {
const leaseKey = clientPeerLaneLeaseKey(options.userId, options.hostId, options.deviceId, options.lane);
if ((!leaseKey)) return null;
const existing = idleClients.get(leaseKey) || null;
if ((!existing)) return null;
idleClients.delete(leaseKey);
if ((existing.idleTimer)) clearTimeout(existing.idleTimer);
existing.socket = options.socket;
existing.username = options.username;
existing.lane = options.lane;
existing.idleTimer = null;
existing.idleSince = null;
existing.lastIdleReason = null;
clients.set(existing.peerId, existing);
return existing;
}

function findActiveClientPeerByLeaseKey(leaseKey: string | null) {
if ((!leaseKey)) return null;
for (const client of clients.values()) if ((clientPeerLaneLeaseKey(client.userId, client.hostId, client.deviceId, client.lane) === leaseKey)) return client;
return null;
}

function bindClientPeerSocket(client: RelayClientConnection, socket: WebSocket, username: string) {
  const previousSocket = client.socket;
  client.socket = socket;
  client.username = username;
  client.idleSince = null;
  client.lastIdleReason = null;
    if ((client.idleTimer)) {
    clearTimeout(client.idleTimer);
    client.idleTimer = null;
  }
  clients.set(client.peerId, client);
    if ((previousSocket !== socket && previousSocket.readyState < WebSocket.CLOSING)) previousSocket.close(1000, 'relay client socket replaced');
}

function clearIdleClientPeersForHost(userId: string, hostId: string, reason: string) {
  flowLabel5: for (const [leaseKey, client] of [...idleClients.entries()]) {
    if ((client.userId !== userId || client.hostId !== hostId)) continue flowLabel5;
    idleClients.delete(leaseKey);
        if ((client.idleTimer)) {
      clearTimeout(client.idleTimer);
      client.idleTimer = null;
    }
        if ((client.socket.readyState < WebSocket.CLOSING)) client.socket.close(1013, reason.slice(0, 120));
  }
}

function pushTelemetryEventsToOnlineHosts(
  userId: string,
  records: StoredClientTelemetryRecord[],
): number {
  let pushedToHosts = 0;
  for (const host of hosts.values()) {
    if (host.userId !== userId || host.socket.readyState !== WebSocket.OPEN) continue;
    const matching = records.filter((record) => {
      const target = record.event.targetHostId?.trim();
      return !target || target === host.hostId;
    });
    if (matching.length === 0) continue;
    sendHostEnvelope(host.socket, {
      type: 'client-telemetry-events',
      payload: { events: matching.map((record) => record.event) },
    });
    pushedToHosts += 1;
  }
  return pushedToHosts;
}

function broadcastGlobalNetworkPolicy(userId: string, policy: GlobalNetworkPriorityPolicy) {
  const payload = policy as unknown as Record<string, unknown>;
  Array.from(hosts.values())
    .filter((host) => host.userId === userId)
    .forEach((host) => sendHostEnvelope(host.socket, {
      type: 'global-network-policy-update',
      payload,
    }));
  Array.from(deviceStreams.values())
    .filter((stream) => stream.userId === userId)
    .forEach((stream) => sendDeviceEnvelope(stream.socket, {
      type: 'global-network-policy-update',
      payload,
    }));
}

function broadcastAccountTopicPush(userId: string, topic: string, body: Record<string, unknown>) {
  const payload = { topic, body, sentAtMs: Date.now() };
  Array.from(deviceStreams.values())
    .filter((stream) => stream.userId === userId)
    .forEach((stream) => sendDeviceEnvelope(stream.socket, {
      type: 'app-topic-push',
      payload,
    }));
}

function disconnectMatchingSockets(options: {
  userId: string;
  deviceId?: string;
  code: number;
  reason: string;
  markOffline: boolean;
}): number {
  const safeReason = options.reason.slice(0, 120);
  const matches = (entry: { userId: string; deviceId: string }) => (
    entry.userId === options.userId && (options.deviceId === undefined || entry.deviceId === options.deviceId)
  );
  const closeIfOpen = (socket: WebSocket): number => {
    const open = socket.readyState < WebSocket.CLOSING;
    void (open && socket.close(options.code, safeReason));
    return open ? 1 : 0;
  };
  const clearTimer = (client: RelayClientConnection): void => {
    void (client.idleTimer && clearTimeout(client.idleTimer));
    client.idleTimer = null;
  };
  const closedHosts = Array.from(hosts.entries())
    .filter(([, host]) => matches(host))
    .reduce((sum, [key, host]) => {
      hosts.delete(key);
      removeLivePresence(liveDaemonDevices, key, host.userId, host.deviceId);
      void (options.markOffline
        ? dataOps.setDaemonConnected({
          userId: host.userId,
          deviceId: host.deviceId,
          hostId: host.hostId,
          daemonVersion: host.daemonVersion,
          connected: false,
        })
        : closeHostPeers(host.userId, host.hostId, safeReason));
      return sum + closeIfOpen(host.socket);
    }, 0);
  const closedClients = Array.from(clients.values())
    .filter(matches)
    .reduce((sum, client) => {
      clients.delete(client.peerId);
      clearTimer(client);
      return sum + closeIfOpen(client.socket);
    }, 0);
  const closedIdle = Array.from(idleClients.entries())
    .filter(([, client]) => matches(client))
    .reduce((sum, [leaseKey, client]) => {
      idleClients.delete(leaseKey);
      clearTimer(client);
      return sum + closeIfOpen(client.socket);
    }, 0);
  const closedStreams = Array.from(deviceStreams.entries())
    .filter(([, stream]) => matches(stream))
    .reduce((sum, [connId, stream]) => {
      deviceStreams.delete(connId);
      const offline = () => {
        removeLivePresence(liveClientDevices, connId, stream.userId, stream.deviceId);
        void (options.markOffline && dataOps.setClientConnected({
          userId: stream.userId,
          deviceId: stream.deviceId,
          deviceName: stream.deviceName,
          platform: stream.platform,
          appVersion: stream.appVersion,
          connected: false,
        }));
      };
      void (stream.deviceId && offline());
      return sum + closeIfOpen(stream.socket);
    }, 0);
  return closedHosts + closedClients + closedIdle + closedStreams;
}

function disconnectDeviceSockets(userId: string, canonicalDeviceId: string, code: number, reason: string): number {
  return disconnectMatchingSockets({ userId, deviceId: canonicalDeviceId, code, reason, markOffline: false });
}

function disconnectAllUserSockets(userId: string, code: number, reason: string): number {
  return disconnectMatchingSockets({ userId, code, reason, markOffline: true });
}

function closeHost(host: RelayHostConnection, reason: string) {
const key = hostKey(host.userId, host.hostId);
if ((hosts.get(key) !== host)) return undefined;
hosts.delete(key);
const hasOtherDaemon = removeLivePresence(liveDaemonDevices, key, host.userId, host.deviceId);
dataOps.setDaemonConnected({
    userId: host.userId,
    deviceId: host.deviceId,
    hostId: host.hostId,
    daemonVersion: host.daemonVersion,
    connected: hasOtherDaemon,
  });
broadcastDevices(host.userId);
closeHostPeers(host.userId, host.hostId, reason);
return undefined;
}

function closeHostPeers(userId: string, hostId: string, reason: string) {
  Array.from(clients.values())
    .filter((client) => client.userId === userId && client.hostId === hostId)
    .forEach((client) => closeClientPeer(client.peerId, reason));
  clearIdleClientPeersForHost(userId, hostId, reason);
}

function handleWsQuotaError(ws: WebSocket, error: unknown): void {
  const decision = decideWsQuotaAdmission({
    accountDisabled: false,
    quotaExceeded: error instanceof DeviceQuotaExceededError,
  });
  const handlers: Record<RelayWsQuotaAdmissionAction, () => void> = {
    ALLOW: () => failWith(error instanceof Error ? error : new Error(String(error))),
    REJECT_DISABLED: () => {
      sendWireJsonFrame(ws, { type: 'relay-error', reason: decision.closeReason ?? 'account disabled' });
      ws.close(decision.closeCode ?? 4001, decision.closeReason ?? 'account disabled');
    },
    REJECT_QUOTA: () => {
      const qErr = error as DeviceQuotaExceededError;
      sendWireJsonFrame(ws, {
        type: 'relay-error',
        code: qErr.code,
        reason: qErr.message,
        used: qErr.used,
        limit: qErr.limit,
      });
      ws.close(decision.closeCode ?? RELAY_WS_CLOSE_DEVICE_QUOTA, decision.closeReason ?? 'device quota exceeded');
    },
  };
  handlers[decision.action]();
}

function registerHost(ws: WebSocket, _request: IncomingMessage, url: URL, user: RelayRequestUser | null) {
const hostId = asString(url.searchParams.get('hostId'));
const rawDeviceId = asString(url.searchParams.get('deviceId'));
const deviceId = user && rawDeviceId ? dataOps.resolveDeviceId(user.id, rawDeviceId) : rawDeviceId;
const deviceName = asString(url.searchParams.get('deviceName'));
const platform = asString(url.searchParams.get('platform'));
const appVersion = asString(url.searchParams.get('appVersion'));
const daemonVersion = asString(url.searchParams.get('daemonVersion'));
const key = hostKey(user?.id || '', hostId);
const replacedHost = hosts.get(key);
const admitAction = RELAY_HOST_REGISTRATION_ADMIT_CHIPS.run(RELAY_HOST_REGISTRATION_TABLE, {
    isAuthenticated: Boolean(user),
    hostId,
    deviceId,
    hasExistingHost: Boolean(user && hostId && replacedHost),
  });
if ((admitAction === 'reject-unauthorized-host' || !user)) {
sendWireJsonFrame(ws, { type: 'relay-error', reason: 'unauthorized host registration' });
ws.close(4001, 'unauthorized');
return;
}
try {
  dataOps.setDaemonConnected({
    userId: user.id,
    deviceId,
    hostId,
    deviceName,
    platform,
    appVersion,
    daemonVersion,
    connected: true,
  });
} catch (error) {
  handleWsQuotaError(ws, error);
  return;
}
dataOps.clearOtherDaemonHostBindings({
    userId: user.id,
    deviceId,
    hostId,
  });
const host: RelayHostConnection = {
    socket: ws,
    userId: user.id,
    username: user.username,
    hostId,
    deviceId,
    daemonVersion,
  };
hosts.set(key, host);
if ((admitAction === 'replace-existing-host-and-register' && replacedHost)) {
  removeLivePresence(liveDaemonDevices, key, replacedHost.userId, replacedHost.deviceId);
  closeHostPeers(replacedHost.userId, replacedHost.hostId, 'host relay replaced');
    if ((replacedHost.socket.readyState < WebSocket.CLOSING)) replacedHost.socket.close(1012, 'host relay replaced');
}
addLivePresence(liveDaemonDevices, key, user.id, deviceId);
broadcastDevices(user.id);
sendHostEnvelope(ws, { type: 'relay-ready', hostId });
const currentNetworkPolicy = dataOps.readNetworkPolicy(user.id);
if ((currentNetworkPolicy)) sendHostEnvelope(ws, {
    type: 'global-network-policy-update',
    payload: currentNetworkPolicy as unknown as Record<string, unknown>,
  });
const pendingTelemetry = clientTelemetryStore.listPendingForHost(user.id, hostId, { limit: 50 });
if (pendingTelemetry.length > 0) {
  sendHostEnvelope(ws, {
    type: 'client-telemetry-events',
    payload: { events: pendingTelemetry.map((record) => record.event) },
  });
}
ws.on('message', (raw) => {
    try {
      if ((hosts.get(key) !== host)) {
        RELAY_HOST_ENVELOPE_ROUTE_CHIPS.run(RELAY_HOST_ENVELOPE_ROUTE_TABLE, {
          isCurrentHostSocket: false,
          envelopeType: '',
          hasPeerId: false,
          hasTargetPeerClient: false,
          isTargetPeerSocketOpen: false,
          hasSignalMessage: false,
        });
        return;
      }
      const envelope = JSON.parse(String(raw)) as RelayHostEnvelope;
      const targetClient = envelope.peerId ? clients.get(envelope.peerId) ?? null : null;
      const routeAction = RELAY_HOST_ENVELOPE_ROUTE_CHIPS.run(RELAY_HOST_ENVELOPE_ROUTE_TABLE, {
        isCurrentHostSocket: true,
        envelopeType: envelope.type,
        hasPeerId: Boolean(envelope.peerId),
        hasTargetPeerClient: Boolean(targetClient),
        isTargetPeerSocketOpen: targetClient?.socket.readyState === WebSocket.OPEN,
        hasSignalMessage: Boolean(envelope.message),
      });

      if ((routeAction === 'apply-directory-update' && envelope.type === 'directory-update')) {
        validateRelayDirectoryUpdatePayload(envelope.directory);
        dataOps.publishDaemonDirectory({
          userId: user.id,
          deviceId,
          hostId,
          deviceName,
          platform,
          appVersion,
          daemonVersion,
          endpoints: envelope.directory?.endpoints,
          sessions: envelope.directory?.sessions,
          apps: envelope.directory?.apps,
          publishedAt: envelope.directory?.publishedAt,
        });
        broadcastDevices(user.id);
        return;
      }
      if ((routeAction === 'close-target-peer')) {
        closeClientPeer(envelope.peerId!, envelope.reason || 'host closed relay peer');
        return;
      }
      if ((routeAction !== 'forward-signal-to-open-peer'
        || envelope.type !== 'relay-signal'
        || !envelope.message)) return;
      sendWireJsonFrame(targetClient!.socket, envelope.message);
    } catch (error) {
      sendHostEnvelope(ws, {
        type: 'relay-error',
        reason: error instanceof Error ? error.message : String(error),
      });
    }
  });
ws.on('close', () => closeHost(host, 'host relay disconnected'));
ws.on('error', () => closeHost(host, 'host relay websocket error'));
return undefined;
}

function registerClient(ws: WebSocket, _request: IncomingMessage, url: URL, user: RelayRequestUser | null) {
const hostId = asString(url.searchParams.get('hostId'));
const rawDeviceId = asString(url.searchParams.get('deviceId'));
const lane = normalizeClientPeerLane(asString(url.searchParams.get('lane')));
const deviceId = user && rawDeviceId ? dataOps.resolveDeviceId(user.id, rawDeviceId) : rawDeviceId;
const missingIdentity = !user || !hostId || !deviceId;
const host = !missingIdentity ? hosts.get(hostKey(user.id, hostId)) : undefined;
const leaseKey = !missingIdentity ? clientPeerLaneLeaseKey(user.id, hostId, deviceId, lane) : null;
const activeClient = findActiveClientPeerByLeaseKey(leaseKey);
const hasResumableIdlePeer = Boolean(!activeClient && leaseKey && idleClients.has(leaseKey));
const admit = RELAY_CLIENT_PEER_ADMIT_CHIPS.run(RELAY_CLIENT_PEER_ADMIT_TABLE, {
    isAuthenticated: Boolean(user),
    hostId,
    deviceId,
    isTargetHostOnline: Boolean(host),
    hasActiveLeasePeer: Boolean(activeClient),
    hasResumableIdlePeer,
  });
if ((admit.rejectCloseCode !== null || missingIdentity || !host)) {
const fallbackMessage = !user
  ? 'unauthorized relay client'
  : !hostId
    ? 'hostId is required'
    : 'deviceId is required';
const message = admit.rejectErrorMessage ?? fallbackMessage;
sendWireJsonFrame(ws, { type: 'rtc-error', payload: { message } });
ws.close(admit.rejectCloseCode ?? 4001, admit.rejectCloseReason ?? message);
return;
}
const newClientPeer = (): RelayClientConnection => ({
    socket: ws,
    userId: user.id,
    username: user.username,
    hostId,
    deviceId,
    lane,
    peerId: randomUUID(),
    idleTimer: null,
    idleSince: null,
    lastIdleReason: null,
  });
const client: RelayClientConnection =
    admit.action === 'rebind-active-lease' && activeClient
      ? activeClient
      : admit.action === 'resume-idle-lease'
        ? (resumeIdleClientPeer({
            userId: user.id,
            username: user.username,
            hostId,
            deviceId,
            lane,
            socket: ws,
          }) ?? newClientPeer())
        : newClientPeer();
bindClientPeerSocket(client, ws, user.username);
ws.on('message', (raw) => {
    try {
      const message = JSON.parse(String(raw)) as SignalMessage;
      const forwardPlan = RELAY_CLIENT_SIGNAL_FORWARD_CHIPS.run(RELAY_CLIENT_SIGNAL_FORWARD_TABLE, {
        messageType: message.type,
        isHostSocketOpen: host.socket.readyState === WebSocket.OPEN,
      });
            if ((forwardPlan.forwardToHost)) sendHostEnvelope(host.socket, {
          type: 'relay-signal',
          peerId: client.peerId,
          message,
        });
            if ((forwardPlan.closePeerAfterForward)) closeClientPeer(client.peerId, 'client explicit rtc close');
    } catch (error) {
            if ((ws.readyState === WebSocket.OPEN)) sendWireJsonFrame(ws, {
          type: 'rtc-error',
          payload: { message: error instanceof Error ? error.message : String(error) },
        });
    }
  });
ws.on('close', () => {
if ((client.socket !== ws || !clients.has(client.peerId))) return undefined;
markClientPeerIdle(client, 'client relay websocket closed');
return undefined;
});
ws.on('error', () => {
if ((client.socket !== ws || !clients.has(client.peerId))) return undefined;
markClientPeerIdle(client, 'client relay websocket error');
return undefined;
});
return undefined;
}

function registerDeviceStream(ws: WebSocket, _request: IncomingMessage, url: URL, user: RelayRequestUser | null) {
if ((!user)) {
sendDeviceEnvelope(ws, { type: 'relay-error', reason: 'unauthorized devices stream' });
ws.close(4001, 'unauthorized');
return;
}
const connectionId = randomUUID();
const rawDeviceId = asString(url.searchParams.get('deviceId'));
const deviceId = rawDeviceId ? dataOps.resolveDeviceId(user.id, rawDeviceId) : '';
const deviceName = asString(url.searchParams.get('deviceName'));
const platform = asString(url.searchParams.get('platform'));
const appVersion = asString(url.searchParams.get('appVersion'));
const connection: DeviceStreamConnection = {
    id: connectionId,
    socket: ws,
    userId: user.id,
    username: user.username,
    deviceId,
    deviceName,
    platform,
    appVersion,
  };
if ((deviceId)) {
  try {
    dataOps.setClientConnected({
      userId: user.id,
      deviceId,
      deviceName,
      platform,
      appVersion,
      connected: true,
    });
  } catch (error) {
    handleWsQuotaError(ws, error);
    return;
  }
  deviceStreams.set(connectionId, connection);
  addLivePresence(liveClientDevices, connectionId, user.id, deviceId);
} else {
  deviceStreams.set(connectionId, connection);
}
broadcastDevices(user.id);
sendDeviceEnvelope(ws, {
    type: 'devices-snapshot',
    payload: { devices: dataOps.listDevices(user.id) },
  });
sendDeviceEnvelope(ws, {
    type: 'directory-snapshot',
    payload: { directory: dataOps.getAccountDirectory(user.id) },
  });
const initialNetworkPolicy = dataOps.readNetworkPolicy(user.id);
if ((initialNetworkPolicy)) sendDeviceEnvelope(ws, {
    type: 'global-network-policy-update',
    payload: initialNetworkPolicy as unknown as Record<string, unknown>,
  });
const sendDeviceSnapshots = () => {
    sendDeviceEnvelope(ws, { type: 'devices-snapshot', payload: { devices: dataOps.listDevices(user.id) } });
    sendDeviceEnvelope(ws, { type: 'directory-snapshot', payload: { directory: dataOps.getAccountDirectory(user.id) } });
    const latestNetworkPolicy = dataOps.readNetworkPolicy(user.id);
        if ((latestNetworkPolicy)) sendDeviceEnvelope(ws, {
        type: 'global-network-policy-update',
        payload: latestNetworkPolicy as unknown as Record<string, unknown>,
      });
  };
const evaluateDeviceFrame = (
    frameType: DevicePresenceInputEnvelope['type'],
    payloadDeviceId = '',
  ) => RELAY_DEVICE_STREAM_FRAME_POLICY_CHIPS.run(RELAY_DEVICE_STREAM_FRAME_POLICY_TABLE, {
    frameType,
    connectionDeviceId: connection.deviceId,
    payloadDeviceId,
  });
const RELAY_DEVICE_WS_FRAME_TABLE: readonly FrameDispatchRow<DevicePresenceInputEnvelope, undefined, void>[] = [
    {
      on: 'devices-request',
      handle: (message) => {
const decision = evaluateDeviceFrame('devices-request');
if ((decision.action === 'update-presence-and-broadcast')) {
try {
  dataOps.setClientConnected({
    userId: user.id,
    deviceId: dataOps.resolveDeviceId(user.id, decision.effectiveDeviceId),
    deviceName: asString(message.payload?.deviceName) || connection.deviceName,
    platform: asString(message.payload?.platform) || connection.platform,
    appVersion: asString(message.payload?.appVersion) || connection.appVersion,
    connected: true,
  });
} catch (error) {
  if (error instanceof DeviceQuotaExceededError) {
    sendWireJsonFrame(ws, { type: 'relay-error', code: error.code, reason: error.message, used: error.used, limit: error.limit });
    ws.close(RELAY_WS_CLOSE_DEVICE_QUOTA, 'device quota exceeded');
    return;
  }
  throw error;
}
broadcastDevices(user.id);
const reqNetworkPolicy = dataOps.readNetworkPolicy(user.id);
if ((reqNetworkPolicy)) sendDeviceEnvelope(ws, {
    type: 'global-network-policy-update',
    payload: reqNetworkPolicy as unknown as Record<string, unknown>,
  });
return;
}
sendDeviceSnapshots();
return undefined;
},
    },
    {
      on: 'device-meta',
      handle: (message) => {
const rawPayloadDeviceId = asString(message.payload?.deviceId);
const resolvedPayloadDeviceId = rawPayloadDeviceId ? dataOps.resolveDeviceId(user.id, rawPayloadDeviceId) : '';
const decision = evaluateDeviceFrame('device-meta', resolvedPayloadDeviceId);
if ((decision.action === 'reject-missing-device-id')) throw new Error('deviceId is required for device-meta');
const canonicalEffectiveId = dataOps.resolveDeviceId(user.id, decision.effectiveDeviceId);
try {
  dataOps.setClientConnected({
    userId: user.id, deviceId: canonicalEffectiveId,
    deviceName: asString(message.payload?.deviceName) || connection.deviceName,
    platform: asString(message.payload?.platform) || connection.platform,
    appVersion: asString(message.payload?.appVersion) || connection.appVersion,
    connected: true,
  });
} catch (error) {
  if (error instanceof DeviceQuotaExceededError) {
    sendWireJsonFrame(ws, { type: 'relay-error', code: error.code, reason: error.message, used: error.used, limit: error.limit });
    ws.close(RELAY_WS_CLOSE_DEVICE_QUOTA, 'device quota exceeded');
    return;
  }
  throw error;
}
if ((decision.shouldBindConnectionDeviceId)) {
  connection.deviceId = canonicalEffectiveId;
  addLivePresence(liveClientDevices, connection.id, user.id, canonicalEffectiveId);
}
connection.deviceName = asString(message.payload?.deviceName) || connection.deviceName;
connection.platform = asString(message.payload?.platform) || connection.platform;
connection.appVersion = asString(message.payload?.appVersion) || connection.appVersion;
broadcastDevices(user.id);
return undefined;
},
    },
    {
      on: 'control-ping',
      handle: (message) => {
        evaluateDeviceFrame('control-ping');
        sendDeviceEnvelope(ws, {
          type: 'control-pong',
          payload: {
            sentAt: typeof message.payload?.sentAt === 'number' ? message.payload.sentAt : undefined,
            receivedAt: Date.now(),
          },
        });
      },
    },
    {
      on: 'client-debug-log',
      handle: (message) => {
const rawPayloadDeviceId = asString(message.payload?.deviceId);
const payloadDeviceId = rawPayloadDeviceId ? dataOps.resolveDeviceId(user.id, rawPayloadDeviceId) : '';
const relayDeviceId = connection.deviceId;
const decision = evaluateDeviceFrame('client-debug-log', payloadDeviceId);
if ((decision.errorKind === 'missing-device-id')) throw new Error('deviceId is required for client-debug-log');
if ((decision.errorKind === 'device-id-mismatch')) throw new Error('deviceId mismatch for client-debug-log');
clientDebugStore.appendLogs(user.id, relayDeviceId, Array.isArray(message.payload?.entries) ? message.payload.entries : []);
return undefined;
},
    },
    {
      on: 'client-debug-snapshot',
      handle: (message) => {
const rawPayloadDeviceId = asString(message.payload?.deviceId);
const payloadDeviceId = rawPayloadDeviceId ? dataOps.resolveDeviceId(user.id, rawPayloadDeviceId) : '';
const relayDeviceId = connection.deviceId;
const decision = evaluateDeviceFrame('client-debug-snapshot', payloadDeviceId);
if ((decision.errorKind === 'missing-device-id')) throw new Error('deviceId is required for client-debug-snapshot');
if ((decision.errorKind === 'device-id-mismatch')) throw new Error('deviceId mismatch for client-debug-snapshot');
clientDebugStore.setSnapshot(user.id, relayDeviceId, {
          requestId: asString(message.payload?.requestId),
          reason: asString(message.payload?.reason),
          snapshot: message.payload?.snapshot,
        });
return undefined;
},
    },
  ];
ws.on('message', (raw) => {
    try {
      const message = JSON.parse(String(raw)) as DevicePresenceInputEnvelope;
      evaluateFrameDispatchTable(RELAY_DEVICE_WS_FRAME_TABLE, message);
    } catch (error) {
      sendDeviceEnvelope(ws, {
        type: 'relay-error',
        reason: error instanceof Error ? error.message : String(error),
      });
    }
  });
const finalize = () => {
    deviceStreams.delete(connectionId);
        if ((connection.deviceId)) {
      const stillConnected = removeLivePresence(liveClientDevices, connectionId, user.id, connection.deviceId);
      dataOps.setClientConnected({
        userId: user.id,
        deviceId: connection.deviceId,
        deviceName: connection.deviceName,
        platform: connection.platform,
        appVersion: connection.appVersion,
        connected: stillConnected,
      });
    }
    broadcastDevices(user.id);
  };
ws.on('close', finalize);
ws.on('error', finalize);
return undefined;
}

const RELAY_WS_UPGRADE_ROUTE_TABLE: ReadonlyArray<{
  readonly path: string;
  readonly register: (ws: WebSocket, request: IncomingMessage, url: URL, user: RelayRequestUser | null) => void;
}> = [
  { path: '/ws/host', register: registerHost },
  { path: '/ws/devices', register: registerDeviceStream },
  { path: '/ws/client', register: registerClient },
];

server.on('upgrade', (request, socket, head) => {
  const url = new URL(request.url || '/', resolveRequestOrigin(request));
  const route = RELAY_WS_UPGRADE_ROUTE_TABLE.find((row) => url.pathname === routePath(row.path));
  if ((!route)) {
    socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
    socket.destroy();
    return;
  }
  const accessToken = extractAccessToken(request, url);
  const authPromise = accessToken ? authenticateAccessToken(accessToken) : Promise.resolve(null);
  authPromise.then((user) => {
    if (socket.destroyed) return;
    wss.handleUpgrade(request, socket, head, (ws) => route.register(ws, request, url, user));
  }).catch(() => {
    if (socket.destroyed) return;
    wss.handleUpgrade(request, socket, head, (ws) => route.register(ws, request, url, null));
  });
});

server.listen(PORT, HOST, () => {
  console.log(`[${new Date().toISOString()}] zterm traversal relay listening on http://${HOST}:${PORT}${BASE_PATH || ''}`);
  console.log(`  - auth mode: ${CASDOOR_ENV.mode} (storage: ${USE_SQLITE ? 'sqlite' : 'json'})`);
  console.log(`  - health: http://${HOST}:${PORT}${routePath('/health')}`);
  console.log(`  - console: http://${HOST}:${PORT}${routePath('/console')}`);
  console.log(`  - login page: http://${HOST}:${PORT}${routePath('/login')}`);
  console.log(`  - register: POST http://${HOST}:${PORT}${routePath('/api/auth/register')}`);
  console.log(`  - login: POST http://${HOST}:${PORT}${routePath('/api/auth/login')}`);
  console.log(`  - devices: GET http://${HOST}:${PORT}${routePath('/api/devices')}`);
  console.log(`  - devices ws: ws://${HOST}:${PORT}${routePath('/ws/devices')}?token=<access>&deviceId=<deviceId>`);
  console.log(`  - host ws: ws://${HOST}:${PORT}${routePath('/ws/host')}?token=<access>&hostId=<hostId>&deviceId=<deviceId>`);
  console.log(`  - client ws: ws://${HOST}:${PORT}${routePath('/ws/client')}?token=<access>&hostId=<hostId>&deviceId=<deviceId>`);
  console.log(`  - store: ${USE_SQLITE ? SQLITE_PATH : STORE_PATH}`);
  console.log(`  - turn: ${TURN_CREDENTIAL_CONFIG ? `${TURN_CREDENTIAL_CONFIG.urls[0]} (${TURN_CREDENTIAL_CONFIG.sharedSecret ? 'ephemeral' : 'static'})` : 'disabled'}`);
});
