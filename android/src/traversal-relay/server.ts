// @policy-table
import { evaluateFrameDispatchTable, type FrameDispatchRow } from '@zterm/shared';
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
import {
  asString,
  clientPeerLeaseKey,
  deviceKey,
  extractAccessToken,
  hostKey,
  readJsonBody,
  sendDeviceEnvelope,
  sendHostEnvelope,
  serveHtml,
  serveJson,
  writeCorsHeaders,
} from './server-helpers';
import { buildAuthPage } from './auth-page';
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
  resolveHost,
  resolvePort,
  resolveStorePath,
  resolveTurnConfig,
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
  type: 'relay-ready' | 'relay-signal' | 'relay-peer-close' | 'relay-error' | 'directory-update' | 'global-network-policy-update';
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
const UPDATES_DIR = resolveUpdatesDir(STORE_PATH);
const BASE_PATH = resolveBasePath();
const TURN_CONFIG = resolveTurnConfig();
const RELAY_CLIENT_PEER_IDLE_TIMEOUT_MS = 30 * 60 * 1000;
const store = new TraversalRelayStore(STORE_PATH);
mkdirSync(UPDATES_DIR, { recursive: true });
const slotConfigStore = new RelaySlotConfigStore(
  join(dirname(STORE_PATH), 'cli-slot-config.json'),
);
const layoutSyncStore = new RelayLayoutSyncStore(
  join(dirname(STORE_PATH), 'synced-layouts.json'),
);
const fileHubConfigStore = new RelayFileHubConfigStore(
  join(dirname(STORE_PATH), 'file-hub-config.json'),
);
const networkPolicyStore = new RelayNetworkPolicyStore(
  join(dirname(STORE_PATH), 'network-policy.json'),
);
const hosts = new Map<string, RelayHostConnection>();
const clients = new Map<string, RelayClientConnection>();
const idleClients = new Map<string, RelayClientConnection>();
const deviceStreams = new Map<string, DeviceStreamConnection>();
const liveClientDevices = new Map<string, Set<string>>();
const liveDaemonDevices = new Map<string, Set<string>>();
const clientDebugStore = new TraversalRelayClientDebugStore();

function addLivePresence(map: Map<string, Set<string>>, connectionId: string, userId: string, deviceId: string) {
  const key = deviceKey(userId, deviceId);
  const current = map.get(key) || new Set<string>();
  current.add(connectionId);
  map.set(key, current);
}

function removeLivePresence(map: Map<string, Set<string>>, connectionId: string, userId: string, deviceId: string) {
const key = deviceKey(userId, deviceId);
const current = map.get(key);
return (!current) ? (() => {
    return false;
  })() : (() => {
current.delete(connectionId);
return (current.size === 0) ? (() => {
    map.delete(key);
    return false;
  })() : (() => {
return true;
})();
})();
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
    store: store.summary(),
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
return (!pathname.startsWith(updatesPrefix)) ? (() => {
    return null;
  })() : (() => {
const relativePath = pathname.slice(updatesPrefix.length);
const safeName = basename(relativePath);
const updatesRoot = resolve(UPDATES_DIR);
const absolutePath = resolve(updatesRoot, safeName);
return (absolutePath !== updatesRoot && !absolutePath.startsWith(`${updatesRoot}/`)) ? (() => {
    return null;
  })() : (() => {
return absolutePath;
})();
})();
}

function buildHealthTurnSnapshot() {
return (!TURN_CONFIG) ? (() => {
    return null;
  })() : (() => {
return {
    configured: true,
    url: TURN_CONFIG.url,
    username: TURN_CONFIG.username ? 'configured' : '',
    credential: TURN_CONFIG.credential ? 'configured' : '',
  };
})();
}

function buildAuthPayload(
  request: IncomingMessage,
  user: TraversalRelayPublicUser,
  accessToken?: string,
  refreshToken?: string,
  expiresAt?: string,
) {
  return {
    ok: true,
    accessToken,
    ...(refreshToken ? { refreshToken } : {}),
    ...(expiresAt ? { expiresAt } : {}),
    user,
    devices: store.listDevices(user.id),
    directory: store.getAccountDirectory(user.id),
    turn: TURN_CONFIG,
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
  const devices = store.listDevices(userId);
  const directory = store.getAccountDirectory(userId);
  __policyT1: for (const connection of deviceStreams.values()) {
    for (let __policyOnce1 = (connection.userId !== userId) ? 1 : 0; __policyOnce1-- > 0;) {
      continue __policyT1;
    }
    sendDeviceEnvelope(connection.socket, {
      type: 'devices-snapshot',
      payload: { devices },
    });
    sendDeviceEnvelope(connection.socket, {
      type: 'directory-snapshot',
      payload: { directory },
    });
  }
}

function authenticateBearerRequest(request: IncomingMessage): TraversalRelayPublicUser {
const accessToken = extractBearerAccessToken(request);
return (!accessToken) ? (() => {
    throw new ApiRouteError(401, 'auth_invalid', 'bearer authentication is required');
  })() : (() => {
const user = store.authenticate(accessToken);
return (!user) ? (() => {
    throw new ApiRouteError(401, 'auth_invalid', 'invalid access token');
  })() : (() => {
return user;
})();
})();
}

function decodeLayoutIdFromPathTail(pathTail: string): string {
return (!pathTail || pathTail.includes('/')) ? (() => {
    throw new SyncedLayoutNotFoundError(pathTail || '');
  })() : (() => {
try {
    return decodeURIComponent(pathTail);
  } catch {
    throw new ApiRouteError(400, 'invalid_layout_sync', 'layout id is invalid');
  }
})();
}

function parsePositiveExpectedVersion(value: unknown, errorMessage: string): number {
return (typeof value !== 'number' || !Number.isInteger(value) || value < 1) ? (() => {
    throw new ApiRouteError(400, 'invalid_layout_sync', errorMessage);
  })() : (() => {
return value;
})();
}

function isTrackedSocketPresent(socket: WebSocket): boolean {
  return socket.readyState !== WebSocket.CLOSED;
}

function isDevicePhysicallyConnected(userId: string, deviceId: string, daemonHostId: string): boolean {
  const hostPools: ReadonlyArray<Iterable<{ userId: string; deviceId: string; hostId?: string; socket: WebSocket }>> = [
    hosts.values(), clients.values(), idleClients.values(), deviceStreams.values(),
  ];
  return hostPools.some((pool) => {
    for (const entry of pool) {
      for (let __policyOnce2 = (entry.userId === userId && (entry.deviceId === deviceId || (entry.hostId !== undefined && entry.hostId === daemonHostId)) && isTrackedSocketPresent(entry.socket)) ? 1 : 0; __policyOnce2-- > 0;) {
        return true;
      }
    }
    return false;
  });
}

interface RelayHttpRouteCtx {
  request: IncomingMessage;
  response: ServerResponse;
  url: URL;
  pathname: string;
  pathTail: string;
  user: TraversalRelayPublicUser;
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
return (!Number.isFinite(n)) ? (() => { return fallback; })() : (() => {
return Math.max(min, Math.min(max, n));
})();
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
return (activeRelayProbeCount >= RELAY_PROBE_MAX_CONCURRENT) ? (() => {
    serveJson(response, { ok: false, error: 'too_many_concurrent_probes' }, 429);
    return;
  })() : (async () => {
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
    __policyT2: for (let seq = 0; seq < totalFrames; seq += 1) {
      for (let __policyOnce3 = (aborted || response.destroyed) ? 1 : 0; __policyOnce3-- > 0;) { break __policyT2; }
      const nowNs = process.hrtime.bigint();
      const targetNs = startNs + BigInt(Math.round(seq * intervalMs * 1_000_000));
      const waitMs = Number(targetNs - nowNs) / 1_000_000;
      for (let __policyOnce4 = (waitMs >= 1) ? 1 : 0; __policyOnce4-- > 0;) {
        await new Promise((r) => setTimeout(r, Math.floor(waitMs)));
      }
      for (let __policyOnce5 = (aborted || response.destroyed) ? 1 : 0; __policyOnce5-- > 0;) { break __policyT2; }
      const sentUs = process.hrtime.bigint() / 1000n;
      const frame = buildZprbFrame(probeHash, seq, sentUs, packetBytes);
      response.write(frame);
    }
    ((!response.destroyed) ? (() => { response.end(); })() : undefined);
  } finally {
    activeRelayProbeCount = Math.max(0, activeRelayProbeCount - 1);
  }
})();
}

async function handleDiagnosticsProbeBurstPost(request: IncomingMessage, response: ServerResponse): Promise<void> {
return (activeRelayProbeCount >= RELAY_PROBE_MAX_CONCURRENT) ? (() => {
    serveJson(response, { ok: false, error: 'too_many_concurrent_probes' }, 429);
    return;
  })() : (async () => {
activeRelayProbeCount += 1;
try {
    const startNs = process.hrtime.bigint();
    let totalBytes = 0;
    let chunks = 0;
    await new Promise<void>((resolveDone, rejectDone) => {
      request.on('data', (chunk: Buffer) => {
        totalBytes += chunk.length;
        chunks += 1;
        ((totalBytes > RELAY_PROBE_MAX_BYTES) ? (() => {
          request.destroy();
          resolveDone();
        })() : undefined);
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
return (!existsSync(manifestPath)) ? (() => {
        serveJson(response, { ok: false, message: 'update manifest not found' }, 404, { omitBody: request.method === 'HEAD' });
        return;
      })() : (() => {
try {
        serveJson(response, JSON.parse(readFileSync(manifestPath, 'utf-8')), 200, { omitBody: request.method === 'HEAD' });
      } catch (error) {
        serveJson(response, { ok: false, message: `invalid update manifest: ${error instanceof Error ? error.message : String(error)}` }, 500, { omitBody: request.method === 'HEAD' });
      }
})();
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
    id: 'auth-page-login', methods: ['GET'], exactPaths: ['/', '/login'], auth: 'public',
    handle: ({ response }) => serveHtml(response, buildAuthPage('login', routePath, BASE_PATH)),
  },
  {
    id: 'auth-page-register', methods: ['GET'], exactPaths: ['/register'], auth: 'public',
    handle: ({ response }) => serveHtml(response, buildAuthPage('register', routePath, BASE_PATH)),
  },
  {
    id: 'auth-register', methods: ['POST'], exactPaths: ['/api/auth/register'], auth: 'public',
    handle: async ({ request, response }) => {
      try {
        const body = await readJsonBody<{ username?: string; password?: string }>(request);
        serveJson(response, { ok: true, user: store.register(asString(body.username), asString(body.password)) }, 201);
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
        const login = store.login(asString(body.username), asString(body.password));
        serveJson(response, buildAuthPayload(request, login.user, login.token, login.refreshToken, login.expiresAt));
      } catch (error) {
        serveJson(response, { ok: false, message: error instanceof Error ? error.message : String(error) }, 401);
      }
    },
  },
  {
    id: 'auth-refresh', methods: ['POST'], exactPaths: ['/api/auth/refresh'], auth: 'public',
    handle: async ({ request, response }) => {
      try {
        const body = await readJsonBody<{ refreshToken?: string }>(request).catch(() => ({} as { refreshToken?: string }));
        const rawToken = asString(body.refreshToken) || extractBearerAccessToken(request);
        ((!rawToken) ? (() => { throw new ApiRouteError(401, 'auth_invalid', 'refreshToken is required'); })() : undefined);
        const refreshed = store.refreshToken(rawToken);
        serveJson(response, buildAuthPayload(request, refreshed.user, refreshed.token, refreshed.refreshToken, refreshed.expiresAt));
      } catch (error) {
        ((error instanceof ApiRouteError) ? (() => { handleApiRouteError(response, error); })() : (() => { serveJson(response, { ok: false, code: 'auth_invalid', message: error instanceof Error ? error.message : String(error) }, 401); })());
      }
    },
  },
  {
    id: 'auth-logout', methods: ['POST'], exactPaths: ['/api/auth/logout'], auth: 'bearer-strict',
    handle: ({ request, response, user }) => {
      const accessToken = extractBearerAccessToken(request)!;
      store.revokeToken(accessToken);
      serveJson(response, { ok: true, user: { id: user.id } });
    },
  },
  {
    id: 'auth-me', methods: ['GET'], exactPaths: ['/api/auth/me'], auth: 'token-or-query',
    handle: ({ request, response, user }) => serveJson(response, buildAuthPayload(request, user)),
  },
  {
    id: 'devices-list', methods: ['GET'], exactPaths: ['/api/devices'], auth: 'token-or-query',
    handle: ({ response, user }) => serveJson(response, { ok: true, user, devices: store.listDevices(user.id) }),
  },
  {
    id: 'machines-list', methods: ['GET'], exactPaths: ['/api/machines'], auth: 'token-or-query',
    handle: ({ response, user }) => serveJson(response, { ok: true, user, machines: store.listMachines(user.id) }),
  },
  {
    id: 'machines-enroll-challenge', methods: ['POST'], exactPaths: ['/api/machines/enroll/challenge'], auth: 'bearer-strict',
    bodySchema: { allowedKeys: ['deviceId'], errorCode: 'invalid_machine_request' },
    handle: ({ response, user, body }) => {
      const challenge = store.createEnrollChallenge(user.id, requireMachineString(body, 'deviceId'));
      serveJson(response, { ok: true, ...challenge });
    },
  },
  {
    id: 'machines-enroll-verify', methods: ['POST'], exactPaths: ['/api/machines/enroll/verify'], auth: 'bearer-strict',
    bodySchema: { allowedKeys: ['requestId', 'challenge', 'deviceToken', 'displayName'], errorCode: 'invalid_machine_request' },
    handle: ({ response, user, body }) => {
      const machine = store.verifyEnrollChallenge({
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
      const challenge = store.createPossessionChallenge(user.id, requireMachineString(body, 'machineId'));
      serveJson(response, { ok: true, ...challenge });
    },
  },
  {
    id: 'machines-possession-verify', methods: ['POST'], exactPaths: ['/api/machines/possession/verify'], auth: 'bearer-strict',
    bodySchema: { allowedKeys: ['requestId', 'challenge', 'deviceToken'], errorCode: 'invalid_machine_request' },
    handle: ({ response, user, body }) => {
      const machine = store.verifyPossessionChallenge({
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
return (!pathTail || pathTail.includes('/')) ? (() => { throw new ApiRouteError(404, 'machine_not_found', 'machine was not found'); })() : (() => {
let machineId = '';
try { machineId = decodeURIComponent(pathTail); }
      catch { throw new ApiRouteError(400, 'invalid_machine_request', 'machineId is invalid'); }
const machine = store.revokeMachine(user.id, machineId);
serveJson(response, { ok: true, machineId: machine.machineId, status: machine.status });
})();
},
  },
  {
    id: 'cli-slots-get', methods: ['GET'], exactPaths: ['/api/cli/slots'], auth: 'bearer-strict',
    handle: ({ response, user }) => sendSlotConfigSuccess(response, user, slotConfigStore.read(user.id)),
  },
  {
    id: 'cli-slots-put-all', methods: ['PUT'], exactPaths: ['/api/cli/slots'], auth: 'bearer-strict',
    bodySchema: { allowedKeys: ['schemaVersion', 'slots'], errorCode: 'invalid_request' },
    handle: ({ response, user, body }) => {
return (body.schemaVersion !== CLI_SLOT_CONFIG_SCHEMA_VERSION) ? (() => {
        throw new SlotConfigValidationError('schemaVersion', `must be ${CLI_SLOT_CONFIG_SCHEMA_VERSION}`);
      })() : (() => {
const slots = parseSyncedSlots(body.slots);
for (const slot of slots) assertSlotBindingIdentities(slot);
sendSlotConfigSuccess(response, user, slotConfigStore.replaceAll(user.id, slots));
})();
},
  },
  {
    id: 'cli-slots-put-one', methods: ['PUT'], prefixPath: '/api/cli/slots/', auth: 'bearer-strict',
    bodySchema: { allowedKeys: ['schemaVersion', 'binding'], errorCode: 'invalid_request' },
    handle: ({ response, user, pathTail, body }) => {
const slot = parseSlotNumberFromPath(pathTail);
return (body.schemaVersion !== CLI_SLOT_CONFIG_SCHEMA_VERSION) ? (() => {
        throw new SlotConfigValidationError('schemaVersion', `must be ${CLI_SLOT_CONFIG_SCHEMA_VERSION}`);
      })() : (() => {
const binding = parseSyncedSlotBinding(body.binding);
assertSlotBindingIdentities(binding);
parseSyncedSlot({ ...binding, slot });
sendSlotConfigSuccess(response, user, slotConfigStore.replaceSlot(user.id, slot, binding));
})();
},
  },
  {
    id: 'layouts-list', methods: ['GET'], exactPaths: ['/api/layouts'], auth: 'bearer-strict',
    handle: ({ response, user }) => {
      serveJson(response, { ok: true, layouts: layoutSyncStore.listLayouts(user.id) });
    },
  },
  {
    id: 'layouts-create', methods: ['POST'], exactPaths: ['/api/layouts'], auth: 'bearer-strict',
    bodySchema: { allowedKeys: ['name', 'primaryItemId', 'items', 'updatedByDeviceId'], errorCode: 'invalid_layout_sync' },
    handle: ({ response, user, body }) => {
      const updatedByDeviceId = typeof body.updatedByDeviceId === 'string' ? body.updatedByDeviceId : undefined;
      const layout = layoutSyncStore.createLayout(user.id, {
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
      serveJson(response, { ok: true, layout: layoutSyncStore.getLayout(user.id, layoutId) });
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
      const layout = layoutSyncStore.updateLayout(user.id, layoutId, {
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
      const deleted = layoutSyncStore.deleteLayout(user.id, layoutId, {
        ...(expectedVersion !== undefined ? { expectedVersion } : {}),
      });
      serveJson(response, { ok: true, ...deleted });
    },
  },
  {
    id: 'file-hub-config-get', methods: ['GET'], exactPaths: ['/api/file-hub/config'], auth: 'bearer-strict',
    handle: ({ response, user }) => {
      serveJson(response, { ok: true, config: fileHubConfigStore.read(user.id) });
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
        const config = fileHubConfigStore.write(user.id, body);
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
      serveJson(response, { ok: true, policy: networkPolicyStore.read(user.id) });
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
        const result = networkPolicyStore.write(user.id, body);
        ((result.applied) ? (() => {
          broadcastGlobalNetworkPolicy(user.id, result.policy);
        })() : undefined);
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
      const result = store.cleanupOfflineDevices(
        user.id, deviceIds,
        (deviceId, daemonHostId) => isDevicePhysicallyConnected(user.id, deviceId, daemonHostId),
      );
      ((result.removedDeviceIds.length > 0) ? (() => {
        try { broadcastDevices(user.id); }
        catch (error) { console.warn('device cleanup committed but directory notification failed', error); }
      })() : undefined);
      serveJson(response, { ok: true, user: { id: user.id }, removedDeviceIds: result.removedDeviceIds, absentDeviceIds: result.absentDeviceIds });
    },
  },
  {
    id: 'directory-get', methods: ['GET'], exactPaths: ['/api/directory'], auth: 'token-or-query',
    handle: ({ response, url, user }) => {
      const appId = asString(url.searchParams.get('appId'));
      serveJson(response, { ok: true, user, directory: filterRelayDirectoryByAppId(store.getAccountDirectory(user.id), appId || null) });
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
return (!deviceId) ? (() => { serveJson(response, { ok: false, message: 'deviceId is required' }, 400); return; })() : (() => {
const limit = Number.parseInt(asString(url.searchParams.get('limit')) || '200', 10);
const scopeIncludes = asString(url.searchParams.get('scope'));
serveJson(response, {
        ok: true, user, deviceId,
        entries: clientDebugStore.listLogs(user.id, { deviceId, limit: Number.isFinite(limit) ? limit : 200, scopeIncludes: scopeIncludes || undefined }),
      });
})();
},
  },
  {
    id: 'debug-client-device-snapshot', methods: ['GET'], exactPaths: ['/api/debug/client-device-snapshot'], auth: 'token-or-query',
    handle: ({ response, url, user }) => {
const deviceId = asString(url.searchParams.get('deviceId'));
return (!deviceId) ? (() => { serveJson(response, { ok: false, message: 'deviceId is required' }, 400); return; })() : (() => {
serveJson(response, { ok: true, user, deviceId, snapshot: clientDebugStore.getSnapshot(user.id, deviceId) });
})();
},
  },
  {
    id: 'debug-client-device-request', methods: ['POST'], exactPaths: ['/api/debug/client-device-request'], auth: 'token-or-query',
    handle: async ({ request, response, user }) => {
const body = await readJsonBody<{ deviceId?: string; reason?: string; includeSnapshot?: boolean; includeLogs?: boolean; logLimit?: number }>(request);
const deviceId = asString(body.deviceId);
return (!deviceId) ? (() => { serveJson(response, { ok: false, message: 'deviceId is required' }, 400); return; })() : (async () => {
const requestId = randomUUID();
let delivered = 0;
__policyT3: for (const connection of deviceStreams.values()) {
        for (let __policyOnce12 = (connection.userId !== user.id || connection.deviceId !== deviceId) ? 1 : 0; __policyOnce12-- > 0;) { continue __policyT3; }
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
];

function matchRelayRouteRow(row: RelayHttpRouteRow, method: string, pathname: string): string | null {
return (!row.methods.includes(method)) ? (() => { return null; })() : (row.exactPaths) ? (() => {
    return row.exactPaths.some((p) => pathname === routePath(p)) ? '' : null;
  })() : (row.prefixPath) ? (() => {
const prefix = routePath(row.prefixPath);
return (!pathname.startsWith(prefix)) ? (() => { return null; })() : (row.suffixPath) ? (() => {
return (!pathname.endsWith(row.suffixPath)) ? (() => { return null; })() : (() => {
return pathname.slice(prefix.length, -row.suffixPath.length);
})();
})() : (() => {
return pathname.slice(prefix.length);
})();
})() : (() => {
return null;
})();
}

async function dispatchRelayHttpRouteTable(request: IncomingMessage, response: ServerResponse): Promise<void> {
  writeCorsHeaders(response);
  response.setHeader('Access-Control-Allow-Methods', 'GET,HEAD,POST,PUT,DELETE,OPTIONS');
  const method = request.method || 'GET';
  const url = new URL(request.url || '/', resolveRequestOrigin(request));
  const pathname = url.pathname;

  let matchedRow: RelayHttpRouteRow | null = null;
  let matchedPathTail = '';
  for (let __policyOnce1 = (method !== 'OPTIONS') ? 1 : 0; __policyOnce1-- > 0;) {
    __policyT4: for (const row of RELAY_HTTP_ROUTE_TABLE) {
      const pathTail = matchRelayRouteRow(row, method, pathname);
      for (let __policyOnce13 = (pathTail !== null) ? 1 : 0; __policyOnce13-- > 0;) {
        matchedRow = row;
        matchedPathTail = pathTail!;
        break __policyT4;
      }
    }
  }

  const gateAction = RELAY_HTTP_AUTH_GATE_CHIPS.run(RELAY_HTTP_AUTH_GATE_TABLE, {
    method,
    matchedAuthMode: matchedRow?.auth ?? null,
    hasBodySchema: Boolean(matchedRow?.bodySchema),
  });

  __policySw1: {
const __policyDisc1 = (gateAction);
let __policyActive1 = false;
__policyActive1 = __policyActive1 || __policyDisc1 === ('respond-options-204');
for (let __policyRun1 = __policyActive1 ? 1 : 0; __policyRun1-- > 0;) {
{
      response.statusCode = 204;
      response.end();
      return;
    }
}
__policyActive1 = __policyActive1 || __policyDisc1 === ('respond-not-found-404');
for (let __policyRun1 = __policyActive1 ? 1 : 0; __policyRun1-- > 0;) {
{
      serveJson(response, { ok: false, message: 'not found' }, 404);
      return;
    }
}
__policyActive1 = __policyActive1 || __policyDisc1 === ('dispatch-public');
for (let __policyRun1 = __policyActive1 ? 1 : 0; __policyRun1-- > 0;) {
{
      await matchedRow!.handle({
        request,
        response,
        url,
        pathname,
        pathTail: matchedPathTail,
        user: null as unknown as TraversalRelayPublicUser,
        body: {},
      });
      return;
    }
}
__policyActive1 = __policyActive1 || __policyDisc1 === ('authenticate-token-or-query');
for (let __policyRun1 = __policyActive1 ? 1 : 0; __policyRun1-- > 0;) {
{
      const accessToken = extractAccessToken(request, url);
      const user = accessToken ? store.authenticate(accessToken) : null;
      for (let __policyOnce14 = (!user) ? 1 : 0; __policyOnce14-- > 0;) {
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
}
__policyActive1 = __policyActive1 || __policyDisc1 === ('authenticate-bearer-and-validate-body');
for (let __policyRun1 = __policyActive1 ? 1 : 0; __policyRun1-- > 0;) {
{
      try {
        const user = authenticateBearerRequest(request);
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
}
__policyActive1 = __policyActive1 || __policyDisc1 === ('authenticate-bearer-only');
for (let __policyRun1 = __policyActive1 ? 1 : 0; __policyRun1-- > 0;) {
{
      try {
        const user = authenticateBearerRequest(request);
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
return (!target) ? (() => {
    return;
  })() : (() => {
clients.delete(peerId);
((idleEntry) ? (() => {
    idleClients.delete(idleEntry[0]);
  })() : undefined);
((target.idleTimer) ? (() => {
    clearTimeout(target.idleTimer);
    target.idleTimer = null;
  })() : undefined);
((options?.notifyHost) ? (() => {
    const host = hosts.get(hostKey(target.userId, target.hostId));
    ((host) ? (() => {
      sendHostEnvelope(host.socket, {
        type: 'relay-peer-close',
        peerId: target.peerId,
        reason,
      });
    })() : undefined);
  })() : undefined);
((target.socket.readyState < WebSocket.CLOSING) ? (() => {
    target.socket.close(1013, reason.slice(0, 120));
  })() : undefined);
})();
}

function closeIdleClientPeer(leaseKey: string, reason: string) {
const client = idleClients.get(leaseKey);
return (!client) ? (() => {
    return;
  })() : (() => {
idleClients.delete(leaseKey);
clients.delete(client.peerId);
client.idleTimer = null;
const host = hosts.get(hostKey(client.userId, client.hostId));
((host) ? (() => {
    sendHostEnvelope(host.socket, {
      type: 'relay-peer-close',
      peerId: client.peerId,
      reason,
    });
  })() : undefined);
((client.socket.readyState < WebSocket.CLOSING) ? (() => {
    client.socket.close(1013, reason.slice(0, 120));
  })() : undefined);
})();
}

function markClientPeerIdle(client: RelayClientConnection, reason: string) {
const leaseKey = clientPeerLeaseKey(client.userId, client.hostId, client.deviceId);
return (!leaseKey) ? (() => {
    closeClientPeer(client.peerId, reason, { notifyHost: true });
    return;
  })() : (() => {
clients.delete(client.peerId);
((client.idleTimer) ? (() => {
    clearTimeout(client.idleTimer);
  })() : undefined);
client.idleSince = Date.now();
client.lastIdleReason = reason;
idleClients.set(leaseKey, client);
client.idleTimer = setTimeout(() => closeIdleClientPeer(leaseKey, reason), RELAY_CLIENT_PEER_IDLE_TIMEOUT_MS);
client.idleTimer.unref?.();
})();
}

function resumeIdleClientPeer(options: {
  userId: string;
  username: string;
  hostId: string;
  deviceId: string;
  socket: WebSocket;
}) {
const leaseKey = clientPeerLeaseKey(options.userId, options.hostId, options.deviceId);
return (!leaseKey) ? (() => {
    return null;
  })() : (() => {
const existing = idleClients.get(leaseKey) || null;
return (!existing) ? (() => {
    return null;
  })() : (() => {
idleClients.delete(leaseKey);
((existing.idleTimer) ? (() => {
    clearTimeout(existing.idleTimer);
  })() : undefined);
existing.socket = options.socket;
existing.username = options.username;
existing.idleTimer = null;
existing.idleSince = null;
existing.lastIdleReason = null;
clients.set(existing.peerId, existing);
return existing;
})();
})();
}

function findActiveClientPeerByLeaseKey(leaseKey: string | null) {
return (!leaseKey) ? (() => {
    return null;
  })() : (() => {
for (const client of clients.values()) {
    for (let __policyOnce23 = (clientPeerLeaseKey(client.userId, client.hostId, client.deviceId) === leaseKey) ? 1 : 0; __policyOnce23-- > 0;) {
      return client;
    }
  }
return null;
})();
}

function bindClientPeerSocket(client: RelayClientConnection, socket: WebSocket, username: string) {
  const previousSocket = client.socket;
  client.socket = socket;
  client.username = username;
  client.idleSince = null;
  client.lastIdleReason = null;
  ((client.idleTimer) ? (() => {
    clearTimeout(client.idleTimer);
    client.idleTimer = null;
  })() : undefined);
  clients.set(client.peerId, client);
  ((previousSocket !== socket && previousSocket.readyState < WebSocket.CLOSING) ? (() => {
    previousSocket.close(1000, 'relay client socket replaced');
  })() : undefined);
}

function clearIdleClientPeersForHost(userId: string, hostId: string, reason: string) {
  __policyT5: for (const [leaseKey, client] of [...idleClients.entries()]) {
    for (let __policyOnce26 = (client.userId !== userId || client.hostId !== hostId) ? 1 : 0; __policyOnce26-- > 0;) {
      continue __policyT5;
    }
    idleClients.delete(leaseKey);
    ((client.idleTimer) ? (() => {
      clearTimeout(client.idleTimer);
      client.idleTimer = null;
    })() : undefined);
    ((client.socket.readyState < WebSocket.CLOSING) ? (() => {
      client.socket.close(1013, reason.slice(0, 120));
    })() : undefined);
  }
}

function broadcastGlobalNetworkPolicy(userId: string, policy: GlobalNetworkPriorityPolicy) {
  const payload = policy as unknown as Record<string, unknown>;
  for (const host of hosts.values()) {
    ((host.userId === userId) ? (() => {
      sendHostEnvelope(host.socket, {
        type: 'global-network-policy-update',
        payload,
      });
    })() : undefined);
  }
  for (const stream of deviceStreams.values()) {
    ((stream.userId === userId) ? (() => {
      sendDeviceEnvelope(stream.socket, {
        type: 'global-network-policy-update',
        payload,
      });
    })() : undefined);
  }
}

function closeHost(host: RelayHostConnection, reason: string) {
const key = hostKey(host.userId, host.hostId);
return (hosts.get(key) !== host) ? (() => {
    return;
  })() : (() => {
hosts.delete(key);
const hasOtherDaemon = removeLivePresence(liveDaemonDevices, key, host.userId, host.deviceId);
store.setDaemonConnected({
    userId: host.userId,
    deviceId: host.deviceId,
    hostId: host.hostId,
    daemonVersion: host.daemonVersion,
    connected: hasOtherDaemon,
  });
broadcastDevices(host.userId);
closeHostPeers(host.userId, host.hostId, reason);
})();
}

function closeHostPeers(userId: string, hostId: string, reason: string) {
  for (const client of [...clients.values()]) {
    ((client.userId === userId && client.hostId === hostId) ? (() => {
      closeClientPeer(client.peerId, reason);
    })() : undefined);
  }
  clearIdleClientPeersForHost(userId, hostId, reason);
}

function registerHost(ws: WebSocket, request: IncomingMessage, url: URL) {
const accessToken = extractAccessToken(request, url);
const user = accessToken ? store.authenticate(accessToken) : null;
const hostId = asString(url.searchParams.get('hostId'));
const deviceId = asString(url.searchParams.get('deviceId'));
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
return (admitAction === 'reject-unauthorized-host' || !user) ? (() => {
    ws.send(JSON.stringify({ type: 'relay-error', reason: 'unauthorized host registration' }));
    ws.close(4001, 'unauthorized');
    return;
  })() : (() => {
store.clearOtherDaemonHostBindings({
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
((admitAction === 'replace-existing-host-and-register' && replacedHost) ? (() => {
    removeLivePresence(liveDaemonDevices, key, replacedHost.userId, replacedHost.deviceId);
    closeHostPeers(replacedHost.userId, replacedHost.hostId, 'host relay replaced');
    ((replacedHost.socket.readyState < WebSocket.CLOSING) ? (() => {
      replacedHost.socket.close(1012, 'host relay replaced');
    })() : undefined);
  })() : undefined);
addLivePresence(liveDaemonDevices, key, user.id, deviceId);
store.setDaemonConnected({
    userId: user.id,
    deviceId,
    hostId,
    deviceName,
    platform,
    appVersion,
    daemonVersion,
    connected: true,
  });
broadcastDevices(user.id);
sendHostEnvelope(ws, { type: 'relay-ready', hostId });
const currentNetworkPolicy = networkPolicyStore.read(user.id);
((currentNetworkPolicy) ? (() => {
    sendHostEnvelope(ws, {
      type: 'global-network-policy-update',
      payload: currentNetworkPolicy as unknown as Record<string, unknown>,
    });
  })() : undefined);
ws.on('message', (raw) => {
    try {
      for (let __policyOnce34 = (hosts.get(key) !== host) ? 1 : 0; __policyOnce34-- > 0;) {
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

      for (let __policyOnce35 = (routeAction === 'apply-directory-update' && envelope.type === 'directory-update') ? 1 : 0; __policyOnce35-- > 0;) {
        validateRelayDirectoryUpdatePayload(envelope.directory);
        store.publishDaemonDirectory({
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
      for (let __policyOnce36 = (routeAction === 'close-target-peer') ? 1 : 0; __policyOnce36-- > 0;) {
        closeClientPeer(envelope.peerId!, envelope.reason || 'host closed relay peer');
        return;
      }
      for (let __policyOnce37 = (routeAction !== 'forward-signal-to-open-peer'
        || envelope.type !== 'relay-signal'
        || !envelope.message) ? 1 : 0; __policyOnce37-- > 0;) {
        return;
      }
      targetClient!.socket.send(JSON.stringify(envelope.message));
    } catch (error) {
      sendHostEnvelope(ws, {
        type: 'relay-error',
        reason: error instanceof Error ? error.message : String(error),
      });
    }
  });
ws.on('close', () => closeHost(host, 'host relay disconnected'));
ws.on('error', () => closeHost(host, 'host relay websocket error'));
})();
}

function registerClient(ws: WebSocket, request: IncomingMessage, url: URL) {
const accessToken = extractAccessToken(request, url);
const user = accessToken ? store.authenticate(accessToken) : null;
const hostId = asString(url.searchParams.get('hostId'));
const deviceId = asString(url.searchParams.get('deviceId'));
const missingIdentity = !user || !hostId || !deviceId;
const host = !missingIdentity ? hosts.get(hostKey(user.id, hostId)) : undefined;
const leaseKey = !missingIdentity ? clientPeerLeaseKey(user.id, hostId, deviceId) : null;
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
return (admit.rejectCloseCode !== null || missingIdentity || !host) ? (() => {
    const fallbackMessage = !user
      ? 'unauthorized relay client'
      : !hostId
        ? 'hostId is required'
        : 'deviceId is required';
    const message = admit.rejectErrorMessage ?? fallbackMessage;
    ws.send(JSON.stringify({ type: 'rtc-error', payload: { message } }));
    ws.close(admit.rejectCloseCode ?? 4001, admit.rejectCloseReason ?? message);
    return;
  })() : (() => {
const newClientPeer = (): RelayClientConnection => ({
    socket: ws,
    userId: user.id,
    username: user.username,
    hostId,
    deviceId,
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
      ((forwardPlan.forwardToHost) ? (() => {
        sendHostEnvelope(host.socket, {
          type: 'relay-signal',
          peerId: client.peerId,
          message,
        });
      })() : undefined);
      ((forwardPlan.closePeerAfterForward) ? (() => {
        closeClientPeer(client.peerId, 'client explicit rtc close');
      })() : undefined);
    } catch (error) {
      ((ws.readyState === WebSocket.OPEN) ? (() => {
        ws.send(JSON.stringify({
          type: 'rtc-error',
          payload: { message: error instanceof Error ? error.message : String(error) },
        }));
      })() : undefined);
    }
  });
ws.on('close', () => {
return (client.socket !== ws || !clients.has(client.peerId)) ? (() => {
      return;
    })() : (() => {
markClientPeerIdle(client, 'client relay websocket closed');
})();
});
ws.on('error', () => {
return (client.socket !== ws || !clients.has(client.peerId)) ? (() => {
      return;
    })() : (() => {
markClientPeerIdle(client, 'client relay websocket error');
})();
});
})();
}

function registerDeviceStream(ws: WebSocket, request: IncomingMessage, url: URL) {
const accessToken = extractAccessToken(request, url);
const user = accessToken ? store.authenticate(accessToken) : null;
return (!user) ? (() => {
    sendDeviceEnvelope(ws, { type: 'relay-error', reason: 'unauthorized devices stream' });
    ws.close(4001, 'unauthorized');
    return;
  })() : (() => {
const connectionId = randomUUID();
const deviceId = asString(url.searchParams.get('deviceId'));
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
deviceStreams.set(connectionId, connection);
((deviceId) ? (() => {
    addLivePresence(liveClientDevices, connectionId, user.id, deviceId);
    store.setClientConnected({
      userId: user.id,
      deviceId,
      deviceName,
      platform,
      appVersion,
      connected: true,
    });
  })() : undefined);
broadcastDevices(user.id);
sendDeviceEnvelope(ws, {
    type: 'devices-snapshot',
    payload: { devices: store.listDevices(user.id) },
  });
sendDeviceEnvelope(ws, {
    type: 'directory-snapshot',
    payload: { directory: store.getAccountDirectory(user.id) },
  });
const initialNetworkPolicy = networkPolicyStore.read(user.id);
((initialNetworkPolicy) ? (() => {
    sendDeviceEnvelope(ws, {
      type: 'global-network-policy-update',
      payload: initialNetworkPolicy as unknown as Record<string, unknown>,
    });
  })() : undefined);
const sendDeviceSnapshots = () => {
    sendDeviceEnvelope(ws, { type: 'devices-snapshot', payload: { devices: store.listDevices(user.id) } });
    sendDeviceEnvelope(ws, { type: 'directory-snapshot', payload: { directory: store.getAccountDirectory(user.id) } });
    const latestNetworkPolicy = networkPolicyStore.read(user.id);
    ((latestNetworkPolicy) ? (() => {
      sendDeviceEnvelope(ws, {
        type: 'global-network-policy-update',
        payload: latestNetworkPolicy as unknown as Record<string, unknown>,
      });
    })() : undefined);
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
return (decision.action === 'update-presence-and-broadcast') ? (() => {
          store.setClientConnected({
            userId: user.id,
            deviceId: decision.effectiveDeviceId,
            deviceName: asString(message.payload?.deviceName) || connection.deviceName,
            platform: asString(message.payload?.platform) || connection.platform,
            appVersion: asString(message.payload?.appVersion) || connection.appVersion,
            connected: true,
          });
          broadcastDevices(user.id);
          const reqNetworkPolicy = networkPolicyStore.read(user.id);
          ((reqNetworkPolicy) ? (() => {
            sendDeviceEnvelope(ws, {
              type: 'global-network-policy-update',
              payload: reqNetworkPolicy as unknown as Record<string, unknown>,
            });
          })() : undefined);
          return;
        })() : (() => {
sendDeviceSnapshots();
})();
},
    },
    {
      on: 'device-meta',
      handle: (message) => {
const decision = evaluateDeviceFrame('device-meta', asString(message.payload?.deviceId));
return (decision.action === 'reject-missing-device-id') ? (() => {
          throw new Error('deviceId is required for device-meta');
        })() : (() => {
((decision.shouldBindConnectionDeviceId) ? (() => {
          connection.deviceId = decision.effectiveDeviceId;
          addLivePresence(liveClientDevices, connection.id, user.id, decision.effectiveDeviceId);
        })() : undefined);
connection.deviceName = asString(message.payload?.deviceName) || connection.deviceName;
connection.platform = asString(message.payload?.platform) || connection.platform;
connection.appVersion = asString(message.payload?.appVersion) || connection.appVersion;
store.setClientConnected({
          userId: user.id, deviceId: connection.deviceId, deviceName: connection.deviceName,
          platform: connection.platform, appVersion: connection.appVersion, connected: true,
        });
broadcastDevices(user.id);
})();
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
const payloadDeviceId = asString(message.payload?.deviceId);
const relayDeviceId = connection.deviceId;
const decision = evaluateDeviceFrame('client-debug-log', payloadDeviceId);
return (decision.errorKind === 'missing-device-id') ? (() => { throw new Error('deviceId is required for client-debug-log'); })() : (decision.errorKind === 'device-id-mismatch') ? (() => { throw new Error('deviceId mismatch for client-debug-log'); })() : (() => {
clientDebugStore.appendLogs(user.id, relayDeviceId, Array.isArray(message.payload?.entries) ? message.payload.entries : []);
})();
},
    },
    {
      on: 'client-debug-snapshot',
      handle: (message) => {
const payloadDeviceId = asString(message.payload?.deviceId);
const relayDeviceId = connection.deviceId;
const decision = evaluateDeviceFrame('client-debug-snapshot', payloadDeviceId);
return (decision.errorKind === 'missing-device-id') ? (() => { throw new Error('deviceId is required for client-debug-snapshot'); })() : (decision.errorKind === 'device-id-mismatch') ? (() => { throw new Error('deviceId mismatch for client-debug-snapshot'); })() : (() => {
clientDebugStore.setSnapshot(user.id, relayDeviceId, {
          requestId: asString(message.payload?.requestId),
          reason: asString(message.payload?.reason),
          snapshot: message.payload?.snapshot,
        });
})();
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
    ((connection.deviceId) ? (() => {
      const stillConnected = removeLivePresence(liveClientDevices, connectionId, user.id, connection.deviceId);
      store.setClientConnected({
        userId: user.id,
        deviceId: connection.deviceId,
        deviceName: connection.deviceName,
        platform: connection.platform,
        appVersion: connection.appVersion,
        connected: stillConnected,
      });
    })() : undefined);
    broadcastDevices(user.id);
  };
ws.on('close', finalize);
ws.on('error', finalize);
})();
}

const RELAY_WS_UPGRADE_ROUTE_TABLE: ReadonlyArray<{
  readonly path: string;
  readonly register: (ws: WebSocket, request: IncomingMessage, url: URL) => void;
}> = [
  { path: '/ws/host', register: registerHost },
  { path: '/ws/devices', register: registerDeviceStream },
  { path: '/ws/client', register: registerClient },
];

server.on('upgrade', (request, socket, head) => {
const url = new URL(request.url || '/', resolveRequestOrigin(request));
const route = RELAY_WS_UPGRADE_ROUTE_TABLE.find((row) => url.pathname === routePath(row.path));
return (!route) ? (() => {
    socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
    socket.destroy();
    return;
  })() : (() => {
wss.handleUpgrade(request, socket, head, (ws) => route.register(ws, request, url));
})();
});

server.listen(PORT, HOST, () => {
  console.log(`[${new Date().toISOString()}] zterm traversal relay listening on http://${HOST}:${PORT}${BASE_PATH || ''}`);
  console.log(`  - health: http://${HOST}:${PORT}${routePath('/health')}`);
  console.log(`  - login page: http://${HOST}:${PORT}${routePath('/login')}`);
  console.log(`  - register: POST http://${HOST}:${PORT}${routePath('/api/auth/register')}`);
  console.log(`  - login: POST http://${HOST}:${PORT}${routePath('/api/auth/login')}`);
  console.log(`  - devices: GET http://${HOST}:${PORT}${routePath('/api/devices')}`);
  console.log(`  - devices ws: ws://${HOST}:${PORT}${routePath('/ws/devices')}?token=<access>&deviceId=<deviceId>`);
  console.log(`  - host ws: ws://${HOST}:${PORT}${routePath('/ws/host')}?token=<access>&hostId=<hostId>&deviceId=<deviceId>`);
  console.log(`  - client ws: ws://${HOST}:${PORT}${routePath('/ws/client')}?token=<access>&hostId=<hostId>&deviceId=<deviceId>`);
  console.log(`  - store: ${STORE_PATH}`);
  console.log(`  - turn: ${TURN_CONFIG ? TURN_CONFIG.url : 'disabled'}`);
});
