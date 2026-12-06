import { createServer, type IncomingMessage, type ServerResponse } from 'http';
import { createReadStream, existsSync, mkdirSync, readFileSync, statSync } from 'fs';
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

interface SignalMessage {
  type: 'rtc-init' | 'rtc-offer' | 'rtc-answer' | 'rtc-candidate' | 'rtc-close' | 'rtc-error';
  payload?: Record<string, unknown>;
}

interface RelayHostEnvelope {
  type: 'relay-ready' | 'relay-signal' | 'relay-peer-close' | 'relay-error' | 'directory-update';
  peerId?: string;
  message?: SignalMessage;
  reason?: string;
  hostId?: string;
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


import { buildAuthPage } from './auth-page';
import {
  ApiRouteError,
  assertSlotBindingIdentities,
  extractBearerAccessToken,
  handleApiRouteError,
  isGetOrHead,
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
mkdirSync(dirname(STORE_PATH), { recursive: true });
mkdirSync(UPDATES_DIR, { recursive: true });
const store = new TraversalRelayStore(STORE_PATH);
const slotConfigStore = new RelaySlotConfigStore(
  join(dirname(STORE_PATH), 'cli-slot-config.json'),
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
  if (!current) {
    return false;
  }
  current.delete(connectionId);
  if (current.size === 0) {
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
  if (!pathname.startsWith(updatesPrefix)) {
    return null;
  }
  const relativePath = pathname.slice(updatesPrefix.length);
  const safeName = basename(relativePath);
  const updatesRoot = resolve(UPDATES_DIR);
  const absolutePath = resolve(updatesRoot, safeName);
  if (absolutePath !== updatesRoot && !absolutePath.startsWith(`${updatesRoot}/`)) {
    return null;
  }
  return absolutePath;
}


function buildHealthTurnSnapshot() {
  if (!TURN_CONFIG) {
    return null;
  }
  return {
    configured: true,
    url: TURN_CONFIG.url,
    username: TURN_CONFIG.username ? 'configured' : '',
    credential: TURN_CONFIG.credential ? 'configured' : '',
  };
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
  for (const connection of deviceStreams.values()) {
    if (connection.userId !== userId) {
      continue;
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
  if (!accessToken) {
    throw new ApiRouteError(401, 'auth_invalid', 'bearer authentication is required');
  }
  const user = store.authenticate(accessToken);
  if (!user) {
    throw new ApiRouteError(401, 'auth_invalid', 'invalid access token');
  }
  return user;
}


function isTrackedSocketPresent(socket: WebSocket): boolean {
  return socket.readyState !== WebSocket.CLOSED;
}

function isDevicePhysicallyConnected(
  userId: string,
  deviceId: string,
  daemonHostId: string,
): boolean {
  for (const host of hosts.values()) {
    if (
      host.userId === userId
      && (host.deviceId === deviceId || host.hostId === daemonHostId)
      && isTrackedSocketPresent(host.socket)
    ) {
      return true;
    }
  }
  for (const client of clients.values()) {
    if (
      client.userId === userId
      && (client.deviceId === deviceId || client.hostId === daemonHostId)
      && isTrackedSocketPresent(client.socket)
    ) {
      return true;
    }
  }
  for (const client of idleClients.values()) {
    if (
      client.userId === userId
      && (client.deviceId === deviceId || client.hostId === daemonHostId)
      && isTrackedSocketPresent(client.socket)
    ) {
      return true;
    }
  }
  for (const connection of deviceStreams.values()) {
    if (
      connection.userId === userId
      && connection.deviceId === deviceId
      && isTrackedSocketPresent(connection.socket)
    ) {
      return true;
    }
  }
  return false;
}

async function handleHttpRequest(request: IncomingMessage, response: ServerResponse) {
  writeCorsHeaders(response);
  response.setHeader('Access-Control-Allow-Methods', 'GET,HEAD,POST,PUT,OPTIONS');
  if (request.method === 'OPTIONS') {
    response.statusCode = 204;
    response.end();
    return;
  }

  const origin = resolveRequestOrigin(request);
  const url = new URL(request.url || '/', origin);
  const pathname = url.pathname;

  if (request.method === 'GET' && pathname === routePath('/health')) {
    serveJson(response, buildHealthSnapshot(request));
    return;
  }

  if (isGetOrHead(request) && pathname === routePath('/updates/latest.json')) {
    const manifestPath = join(UPDATES_DIR, 'latest.json');
    if (!existsSync(manifestPath)) {
      serveJson(response, { ok: false, message: 'update manifest not found' }, 404, { omitBody: request.method === 'HEAD' });
      return;
    }
    try {
      serveJson(response, JSON.parse(readFileSync(manifestPath, 'utf-8')), 200, { omitBody: request.method === 'HEAD' });
    } catch (error) {
      serveJson(
        response,
        { ok: false, message: `invalid update manifest: ${error instanceof Error ? error.message : String(error)}` },
        500,
        { omitBody: request.method === 'HEAD' },
      );
    }
    return;
  }

  if (isGetOrHead(request) && pathname.startsWith(routePath('/updates/'))) {
    const filePath = resolveUpdateFilePath(pathname);
    if (!filePath || !existsSync(filePath)) {
      serveJson(response, { ok: false, message: 'update file not found' }, 404, { omitBody: request.method === 'HEAD' });
      return;
    }
    const fileStat = statSync(filePath);
    const totalSize = fileStat.size;
    const contentType = filePath.endsWith('.apk') ? 'application/vnd.android.package-archive' : 'application/octet-stream';
    response.setHeader('Content-Type', contentType);
    response.setHeader('Accept-Ranges', 'bytes');
    const rangeHeader = typeof request.headers.range === 'string' ? request.headers.range.trim() : '';
    const rangeMatch = rangeHeader ? /^bytes=(\d+)-(\d*)$/.exec(rangeHeader) : null;
    if (rangeMatch && totalSize > 0) {
      const start = Number(rangeMatch[1]);
      const requestedEnd = rangeMatch[2] ? Number(rangeMatch[2]) : totalSize - 1;
      const end = Math.min(requestedEnd, totalSize - 1);
      if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start > end || start >= totalSize) {
        response.statusCode = 416;
        response.setHeader('Content-Range', `bytes */${totalSize}`);
        response.end();
        return;
      }
      response.statusCode = 206;
      response.setHeader('Content-Range', `bytes ${start}-${end}/${totalSize}`);
      response.setHeader('Content-Length', end - start + 1);
      if (request.method === 'HEAD') {
        response.end();
        return;
      }
      createReadStream(filePath, { start, end }).pipe(response);
      return;
    }
    response.statusCode = 200;
    response.setHeader('Content-Length', totalSize);
    if (request.method === 'HEAD') {
      response.end();
      return;
    }
    createReadStream(filePath).pipe(response);
    return;
  }

  if (request.method === 'GET' && (pathname === routePath('/') || pathname === routePath('/login'))) {
    serveHtml(response, buildAuthPage('login', routePath, BASE_PATH));
    return;
  }

  if (request.method === 'GET' && pathname === routePath('/register')) {
    serveHtml(response, buildAuthPage('register', routePath, BASE_PATH));
    return;
  }

  if (request.method === 'POST' && pathname === routePath('/api/auth/register')) {
    try {
      const body = await readJsonBody<{ username?: string; password?: string }>(request);
      const user = store.register(asString(body.username), asString(body.password));
      serveJson(response, { ok: true, user }, 201);
    } catch (error) {
      serveJson(response, { ok: false, message: error instanceof Error ? error.message : String(error) }, 400);
    }
    return;
  }

  if (request.method === 'POST' && pathname === routePath('/api/auth/login')) {
    try {
      const body = await readJsonBody<{ username?: string; password?: string; appId?: string; clientName?: string }>(request);
      const login = store.login(asString(body.username), asString(body.password));
      serveJson(response, buildAuthPayload(request, login.user, login.token, login.refreshToken, login.expiresAt));
    } catch (error) {
      serveJson(response, { ok: false, message: error instanceof Error ? error.message : String(error) }, 401);
    }
    return;
  }

  if (request.method === 'POST' && pathname === routePath('/api/auth/refresh')) {
    try {
      const body = await readJsonBody<{ refreshToken?: string }>(request).catch(() => ({} as { refreshToken?: string }));
      const rawToken = asString(body.refreshToken) || extractBearerAccessToken(request);
      if (!rawToken) {
        throw new ApiRouteError(401, 'auth_invalid', 'refreshToken is required');
      }
      const refreshed = store.refreshToken(rawToken);
      serveJson(response, buildAuthPayload(request, refreshed.user, refreshed.token, refreshed.refreshToken, refreshed.expiresAt));
    } catch (error) {
      if (error instanceof ApiRouteError) {
        handleApiRouteError(response, error);
      } else {
        serveJson(response, { ok: false, code: 'auth_invalid', message: error instanceof Error ? error.message : String(error) }, 401);
      }
    }
    return;
  }

  if (request.method === 'POST' && pathname === routePath('/api/auth/logout')) {
    try {
      const accessToken = extractBearerAccessToken(request);
      if (!accessToken) {
        throw new ApiRouteError(401, 'auth_invalid', 'bearer authentication is required');
      }
      const user = store.authenticate(accessToken);
      if (!user) {
        throw new ApiRouteError(401, 'auth_invalid', 'invalid access token');
      }
      store.revokeToken(accessToken);
      serveJson(response, { ok: true, user: { id: user.id } });
    } catch (error) {
      handleApiRouteError(response, error);
    }
    return;
  }

  if (request.method === 'GET' && pathname === routePath('/api/auth/me')) {
    const accessToken = extractAccessToken(request, url);
    const user = accessToken ? store.authenticate(accessToken) : null;
    if (!user) {
      serveJson(response, { ok: false, message: 'unauthorized' }, 401);
      return;
    }
    serveJson(response, buildAuthPayload(request, user));
    return;
  }

  if (request.method === 'GET' && pathname === routePath('/api/devices')) {
    const accessToken = extractAccessToken(request, url);
    const user = accessToken ? store.authenticate(accessToken) : null;
    if (!user) {
      serveJson(response, { ok: false, message: 'unauthorized' }, 401);
      return;
    }
    serveJson(response, {
      ok: true,
      user,
      devices: store.listDevices(user.id),
    });
    return;
  }

  if (request.method === 'GET' && pathname === routePath('/api/machines')) {
    const accessToken = extractAccessToken(request, url);
    const user = accessToken ? store.authenticate(accessToken) : null;
    if (!user) {
      serveJson(response, { ok: false, message: 'unauthorized' }, 401);
      return;
    }
    serveJson(response, {
      ok: true,
      user,
      machines: store.listMachines(user.id),
    });
    return;
  }

  if (request.method === 'POST' && pathname === routePath('/api/machines/enroll/challenge')) {
    try {
      const user = authenticateBearerRequest(request);
      const body = await readBoundedJsonObject(request, 'invalid_machine_request');
      rejectUnknownBodyKeys(body, ['deviceId'], 'invalid_machine_request');
      const challenge = store.createEnrollChallenge(
        user.id,
        requireMachineString(body, 'deviceId'),
      );
      serveJson(response, { ok: true, ...challenge });
    } catch (error) {
      handleApiRouteError(response, error);
    }
    return;
  }

  if (request.method === 'POST' && pathname === routePath('/api/machines/enroll/verify')) {
    try {
      const user = authenticateBearerRequest(request);
      const body = await readBoundedJsonObject(request, 'invalid_machine_request');
      rejectUnknownBodyKeys(
        body,
        ['requestId', 'challenge', 'deviceToken', 'displayName'],
        'invalid_machine_request',
      );
      const machine = store.verifyEnrollChallenge({
        userId: user.id,
        requestId: requireMachineString(body, 'requestId'),
        challenge: requireMachineString(body, 'challenge'),
        deviceToken: requireMachineString(body, 'deviceToken'),
        displayName: asString(body.displayName),
      });
      serveJson(response, {
        ok: true,
        machineId: machine.machineId,
        ownerAccountId: machine.ownerAccountId,
      });
    } catch (error) {
      handleApiRouteError(response, error);
    }
    return;
  }

  if (request.method === 'POST' && pathname === routePath('/api/machines/possession/challenge')) {
    try {
      const user = authenticateBearerRequest(request);
      const body = await readBoundedJsonObject(request, 'invalid_machine_request');
      rejectUnknownBodyKeys(body, ['machineId'], 'invalid_machine_request');
      const challenge = store.createPossessionChallenge(
        user.id,
        requireMachineString(body, 'machineId'),
      );
      serveJson(response, { ok: true, ...challenge });
    } catch (error) {
      handleApiRouteError(response, error);
    }
    return;
  }

  if (request.method === 'POST' && pathname === routePath('/api/machines/possession/verify')) {
    try {
      const user = authenticateBearerRequest(request);
      const body = await readBoundedJsonObject(request, 'invalid_machine_request');
      rejectUnknownBodyKeys(
        body,
        ['requestId', 'challenge', 'deviceToken'],
        'invalid_machine_request',
      );
      const machine = store.verifyPossessionChallenge({
        userId: user.id,
        requestId: requireMachineString(body, 'requestId'),
        challenge: requireMachineString(body, 'challenge'),
        deviceToken: requireMachineString(body, 'deviceToken'),
      });
      serveJson(response, {
        ok: true,
        machineId: machine.machineId,
        ownerAccountId: machine.ownerAccountId,
      });
    } catch (error) {
      handleApiRouteError(response, error);
    }
    return;
  }

  const machineRevokePrefix = routePath('/api/machines/');
  if (
    request.method === 'POST'
    && pathname.startsWith(machineRevokePrefix)
    && pathname.endsWith('/revoke')
  ) {
    try {
      const user = authenticateBearerRequest(request);
      const rawMachineId = pathname.slice(
        machineRevokePrefix.length,
        -'/revoke'.length,
      );
      if (!rawMachineId || rawMachineId.includes('/')) {
        throw new ApiRouteError(404, 'machine_not_found', 'machine was not found');
      }
      let machineId = '';
      try {
        machineId = decodeURIComponent(rawMachineId);
      } catch {
        throw new ApiRouteError(400, 'invalid_machine_request', 'machineId is invalid');
      }
      const machine = store.revokeMachine(user.id, machineId);
      serveJson(response, {
        ok: true,
        machineId: machine.machineId,
        status: machine.status,
      });
    } catch (error) {
      handleApiRouteError(response, error);
    }
    return;
  }

  if (request.method === 'GET' && pathname === routePath('/api/cli/slots')) {
    try {
      const user = authenticateBearerRequest(request);
      const config = slotConfigStore.read(user.id);
      sendSlotConfigSuccess(response, user, config);
    } catch (error) {
      handleApiRouteError(response, error);
    }
    return;
  }

  if (request.method === 'PUT' && pathname === routePath('/api/cli/slots')) {
    try {
      const user = authenticateBearerRequest(request);
      const body = await readBoundedJsonObject(request, 'invalid_request');
      rejectUnknownBodyKeys(body, ['schemaVersion', 'slots'], 'invalid_request');
      if (body.schemaVersion !== CLI_SLOT_CONFIG_SCHEMA_VERSION) {
        throw new SlotConfigValidationError(
          'schemaVersion',
          `must be ${CLI_SLOT_CONFIG_SCHEMA_VERSION}`,
        );
      }
      const slots = parseSyncedSlots(body.slots);
      for (const slot of slots) {
        assertSlotBindingIdentities(slot);
      }
      const config = slotConfigStore.replaceAll(user.id, slots);
      sendSlotConfigSuccess(response, user, config);
    } catch (error) {
      handleApiRouteError(response, error);
    }
    return;
  }

  const singleSlotPrefix = routePath('/api/cli/slots/');
  if (request.method === 'PUT' && pathname.startsWith(singleSlotPrefix)) {
    try {
      const user = authenticateBearerRequest(request);
      const slot = parseSlotNumberFromPath(pathname.slice(singleSlotPrefix.length));
      const body = await readBoundedJsonObject(request, 'invalid_request');
      rejectUnknownBodyKeys(body, ['schemaVersion', 'binding'], 'invalid_request');
      if (body.schemaVersion !== CLI_SLOT_CONFIG_SCHEMA_VERSION) {
        throw new SlotConfigValidationError(
          'schemaVersion',
          `must be ${CLI_SLOT_CONFIG_SCHEMA_VERSION}`,
        );
      }
      const binding = parseSyncedSlotBinding(body.binding);
      assertSlotBindingIdentities(binding);
      parseSyncedSlot({ ...binding, slot });
      const config = slotConfigStore.replaceSlot(user.id, slot, binding);
      sendSlotConfigSuccess(response, user, config);
    } catch (error) {
      handleApiRouteError(response, error);
    }
    return;
  }

  if (request.method === 'POST' && pathname === routePath('/api/devices/cleanup')) {
    try {
      const user = authenticateBearerRequest(request);
      const body = await readBoundedJsonObject(request, 'invalid_device_set');
      rejectUnknownBodyKeys(body, ['deviceIds'], 'invalid_device_set');
      const deviceIds = validateCleanupDeviceIds(body.deviceIds);
      const result = store.cleanupOfflineDevices(
        user.id,
        deviceIds,
        (deviceId, daemonHostId) => isDevicePhysicallyConnected(
          user.id,
          deviceId,
          daemonHostId,
        ),
      );
      if (result.removedDeviceIds.length > 0) {
        try {
          broadcastDevices(user.id);
        } catch (error) {
          console.warn(
            'device cleanup committed but directory notification failed',
            error,
          );
        }
      }
      serveJson(response, {
        ok: true,
        user: { id: user.id },
        removedDeviceIds: result.removedDeviceIds,
        absentDeviceIds: result.absentDeviceIds,
      });
    } catch (error) {
      handleApiRouteError(response, error);
    }
    return;
  }

  if (request.method === 'GET' && pathname === routePath('/api/directory')) {
    const accessToken = extractAccessToken(request, url);
    const user = accessToken ? store.authenticate(accessToken) : null;
    if (!user) {
      serveJson(response, { ok: false, message: 'unauthorized' }, 401);
      return;
    }
    const appId = asString(url.searchParams.get('appId'));
    const directory = filterRelayDirectoryByAppId(store.getAccountDirectory(user.id), appId || null);
    serveJson(response, {
      ok: true,
      user,
      directory,
    });
    return;
  }

  if (request.method === 'GET' && pathname === routePath('/api/debug/client-devices')) {
    const accessToken = extractAccessToken(request, url);
    const user = accessToken ? store.authenticate(accessToken) : null;
    if (!user) {
      serveJson(response, { ok: false, message: 'unauthorized' }, 401);
      return;
    }
    serveJson(response, {
      ok: true,
      user,
      devices: clientDebugStore.listDeviceSummaries(user.id),
    });
    return;
  }

  if (request.method === 'GET' && pathname === routePath('/api/debug/client-device-logs')) {
    const accessToken = extractAccessToken(request, url);
    const user = accessToken ? store.authenticate(accessToken) : null;
    if (!user) {
      serveJson(response, { ok: false, message: 'unauthorized' }, 401);
      return;
    }
    const deviceId = asString(url.searchParams.get('deviceId'));
    if (!deviceId) {
      serveJson(response, { ok: false, message: 'deviceId is required' }, 400);
      return;
    }
    const limit = Number.parseInt(asString(url.searchParams.get('limit')) || '200', 10);
    const scopeIncludes = asString(url.searchParams.get('scope'));
    serveJson(response, {
      ok: true,
      user,
      deviceId,
      entries: clientDebugStore.listLogs(user.id, {
        deviceId,
        limit: Number.isFinite(limit) ? limit : 200,
        scopeIncludes: scopeIncludes || undefined,
      }),
    });
    return;
  }

  if (request.method === 'GET' && pathname === routePath('/api/debug/client-device-snapshot')) {
    const accessToken = extractAccessToken(request, url);
    const user = accessToken ? store.authenticate(accessToken) : null;
    if (!user) {
      serveJson(response, { ok: false, message: 'unauthorized' }, 401);
      return;
    }
    const deviceId = asString(url.searchParams.get('deviceId'));
    if (!deviceId) {
      serveJson(response, { ok: false, message: 'deviceId is required' }, 400);
      return;
    }
    serveJson(response, {
      ok: true,
      user,
      deviceId,
      snapshot: clientDebugStore.getSnapshot(user.id, deviceId),
    });
    return;
  }

  if (request.method === 'POST' && pathname === routePath('/api/debug/client-device-request')) {
    const accessToken = extractAccessToken(request, url);
    const user = accessToken ? store.authenticate(accessToken) : null;
    if (!user) {
      serveJson(response, { ok: false, message: 'unauthorized' }, 401);
      return;
    }
    const body = await readJsonBody<{
      deviceId?: string;
      reason?: string;
      includeSnapshot?: boolean;
      includeLogs?: boolean;
      logLimit?: number;
    }>(request);
    const deviceId = asString(body.deviceId);
    if (!deviceId) {
      serveJson(response, { ok: false, message: 'deviceId is required' }, 400);
      return;
    }
    const requestId = randomUUID();
    let delivered = 0;
    for (const connection of deviceStreams.values()) {
      if (connection.userId !== user.id || connection.deviceId !== deviceId) {
        continue;
      }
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
    serveJson(response, {
      ok: true,
      user,
      deviceId,
      requestId,
      delivered,
    });
    return;
  }

  serveJson(response, { ok: false, message: 'not found' }, 404);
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
  if (!target) {
    return;
  }
  clients.delete(peerId);
  if (idleEntry) {
    idleClients.delete(idleEntry[0]);
  }
  if (target.idleTimer) {
    clearTimeout(target.idleTimer);
    target.idleTimer = null;
  }
  if (options?.notifyHost) {
    const host = hosts.get(hostKey(target.userId, target.hostId));
    if (host) {
      sendHostEnvelope(host.socket, {
        type: 'relay-peer-close',
        peerId: target.peerId,
        reason,
      });
    }
  }
  if (target.socket.readyState < WebSocket.CLOSING) {
    target.socket.close(1013, reason.slice(0, 120));
  }
}

function closeIdleClientPeer(leaseKey: string, reason: string) {
  const client = idleClients.get(leaseKey);
  if (!client) {
    return;
  }
  idleClients.delete(leaseKey);
  clients.delete(client.peerId);
  client.idleTimer = null;
  const host = hosts.get(hostKey(client.userId, client.hostId));
  if (host) {
    sendHostEnvelope(host.socket, {
      type: 'relay-peer-close',
      peerId: client.peerId,
      reason,
    });
  }
  if (client.socket.readyState < WebSocket.CLOSING) {
    client.socket.close(1013, reason.slice(0, 120));
  }
}

function markClientPeerIdle(client: RelayClientConnection, reason: string) {
  const leaseKey = clientPeerLeaseKey(client.userId, client.hostId, client.deviceId);
  if (!leaseKey) {
    closeClientPeer(client.peerId, reason, { notifyHost: true });
    return;
  }
  clients.delete(client.peerId);
  if (client.idleTimer) {
    clearTimeout(client.idleTimer);
  }
  client.idleSince = Date.now();
  client.lastIdleReason = reason;
  idleClients.set(leaseKey, client);
  client.idleTimer = setTimeout(() => closeIdleClientPeer(leaseKey, reason), RELAY_CLIENT_PEER_IDLE_TIMEOUT_MS);
  client.idleTimer.unref?.();
}

function resumeIdleClientPeer(options: {
  userId: string;
  username: string;
  hostId: string;
  deviceId: string;
  socket: WebSocket;
}) {
  const leaseKey = clientPeerLeaseKey(options.userId, options.hostId, options.deviceId);
  if (!leaseKey) {
    return null;
  }
  const existing = idleClients.get(leaseKey) || null;
  if (!existing) {
    return null;
  }
  idleClients.delete(leaseKey);
  if (existing.idleTimer) {
    clearTimeout(existing.idleTimer);
  }
  existing.socket = options.socket;
  existing.username = options.username;
  existing.idleTimer = null;
  existing.idleSince = null;
  existing.lastIdleReason = null;
  clients.set(existing.peerId, existing);
  return existing;
}

function findActiveClientPeerByLeaseKey(leaseKey: string | null) {
  if (!leaseKey) {
    return null;
  }
  for (const client of clients.values()) {
    if (clientPeerLeaseKey(client.userId, client.hostId, client.deviceId) === leaseKey) {
      return client;
    }
  }
  return null;
}

function bindClientPeerSocket(client: RelayClientConnection, socket: WebSocket, username: string) {
  const previousSocket = client.socket;
  client.socket = socket;
  client.username = username;
  client.idleSince = null;
  client.lastIdleReason = null;
  if (client.idleTimer) {
    clearTimeout(client.idleTimer);
    client.idleTimer = null;
  }
  clients.set(client.peerId, client);
  if (previousSocket !== socket && previousSocket.readyState < WebSocket.CLOSING) {
    previousSocket.close(1000, 'relay client socket replaced');
  }
}

function clearIdleClientPeersForHost(userId: string, hostId: string, reason: string) {
  for (const [leaseKey, client] of [...idleClients.entries()]) {
    if (client.userId !== userId || client.hostId !== hostId) {
      continue;
    }
    idleClients.delete(leaseKey);
    if (client.idleTimer) {
      clearTimeout(client.idleTimer);
      client.idleTimer = null;
    }
    if (client.socket.readyState < WebSocket.CLOSING) {
      client.socket.close(1013, reason.slice(0, 120));
    }
  }
}

function closeHost(host: RelayHostConnection, reason: string) {
  const key = hostKey(host.userId, host.hostId);
  if (hosts.get(key) !== host) {
    return;
  }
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
}

function closeHostPeers(userId: string, hostId: string, reason: string) {
  for (const client of [...clients.values()]) {
    if (client.userId === userId && client.hostId === hostId) {
      closeClientPeer(client.peerId, reason);
    }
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
  if (!user || !hostId || !deviceId) {
    ws.send(JSON.stringify({ type: 'relay-error', reason: 'unauthorized host registration' }));
    ws.close(4001, 'unauthorized');
    return;
  }

  const key = hostKey(user.id, hostId);
  const replacedHost = hosts.get(key);

  // A daemon restart can generate a new device id while the old persisted
  // device row still says the same host is online. Host identity is the
  // routing key, so the new authenticated registration must retire the old
  // device binding before publishing the directory snapshot.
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
  if (replacedHost) {
    removeLivePresence(liveDaemonDevices, key, replacedHost.userId, replacedHost.deviceId);
    closeHostPeers(replacedHost.userId, replacedHost.hostId, 'host relay replaced');
    if (replacedHost.socket.readyState < WebSocket.CLOSING) {
      replacedHost.socket.close(1012, 'host relay replaced');
    }
  }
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

  ws.on('message', (raw) => {
    try {
      if (hosts.get(key) !== host) {
        return;
      }
      const envelope = JSON.parse(String(raw)) as RelayHostEnvelope;
      if (envelope.type === 'directory-update') {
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
      if (!envelope.peerId) {
        return;
      }
      const client = clients.get(envelope.peerId);
      if (!client) {
        return;
      }
      if (envelope.type === 'relay-peer-close') {
        closeClientPeer(envelope.peerId, envelope.reason || 'host closed relay peer');
        return;
      }
      if (envelope.type !== 'relay-signal' || !envelope.message) {
        return;
      }
      if (client.socket.readyState === WebSocket.OPEN) {
        client.socket.send(JSON.stringify(envelope.message));
      }
    } catch (error) {
      sendHostEnvelope(ws, {
        type: 'relay-error',
        reason: error instanceof Error ? error.message : String(error),
      });
    }
  });

  ws.on('close', () => closeHost(host, 'host relay disconnected'));
  ws.on('error', () => closeHost(host, 'host relay websocket error'));
}

function registerClient(ws: WebSocket, request: IncomingMessage, url: URL) {
  const accessToken = extractAccessToken(request, url);
  const user = accessToken ? store.authenticate(accessToken) : null;
  const hostId = asString(url.searchParams.get('hostId'));
  const deviceId = asString(url.searchParams.get('deviceId'));
  if (!user || !hostId || !deviceId) {
    const message = !user
      ? 'unauthorized relay client'
      : !hostId
        ? 'hostId is required'
        : 'deviceId is required';
    ws.send(JSON.stringify({ type: 'rtc-error', payload: { message } }));
    ws.close(!user ? 4001 : 4000, message);
    return;
  }

  const host = hosts.get(hostKey(user.id, hostId));
  if (!host) {
    ws.send(JSON.stringify({ type: 'rtc-error', payload: { message: `host ${hostId} is offline` } }));
    ws.close(4404, 'host offline');
    return;
  }

  const leaseKey = clientPeerLeaseKey(user.id, hostId, deviceId);
  const activeClient = findActiveClientPeerByLeaseKey(leaseKey);
  const resumedClient = !activeClient && deviceId
    ? resumeIdleClientPeer({
      userId: user.id,
      username: user.username,
      hostId,
      deviceId,
      socket: ws,
    })
    : null;
  const client: RelayClientConnection = activeClient || resumedClient || {
    socket: ws,
    userId: user.id,
    username: user.username,
    hostId,
    deviceId,
    peerId: randomUUID(),
    idleTimer: null,
    idleSince: null,
    lastIdleReason: null,
  };
  bindClientPeerSocket(client, ws, user.username);

  ws.on('message', (raw) => {
    try {
      const message = JSON.parse(String(raw)) as SignalMessage;
      sendHostEnvelope(host.socket, {
        type: 'relay-signal',
        peerId: client.peerId,
        message,
      });
      if (message.type === 'rtc-close') {
        closeClientPeer(client.peerId, 'client explicit rtc close');
      }
    } catch (error) {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({
          type: 'rtc-error',
          payload: { message: error instanceof Error ? error.message : String(error) },
        }));
      }
    }
  });

  ws.on('close', () => {
    if (client.socket !== ws || !clients.has(client.peerId)) {
      return;
    }
    markClientPeerIdle(client, 'client relay websocket closed');
  });

  ws.on('error', () => {
    if (client.socket !== ws || !clients.has(client.peerId)) {
      return;
    }
    markClientPeerIdle(client, 'client relay websocket error');
  });
}

function registerDeviceStream(ws: WebSocket, request: IncomingMessage, url: URL) {
  const accessToken = extractAccessToken(request, url);
  const user = accessToken ? store.authenticate(accessToken) : null;
  if (!user) {
    sendDeviceEnvelope(ws, { type: 'relay-error', reason: 'unauthorized devices stream' });
    ws.close(4001, 'unauthorized');
    return;
  }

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

  if (deviceId) {
    addLivePresence(liveClientDevices, connectionId, user.id, deviceId);
    store.setClientConnected({
      userId: user.id,
      deviceId,
      deviceName,
      platform,
      appVersion,
      connected: true,
    });
  }
  broadcastDevices(user.id);
  sendDeviceEnvelope(ws, {
    type: 'devices-snapshot',
    payload: { devices: store.listDevices(user.id) },
  });
  sendDeviceEnvelope(ws, {
    type: 'directory-snapshot',
    payload: { directory: store.getAccountDirectory(user.id) },
  });

  ws.on('message', (raw) => {
    try {
      const message = JSON.parse(String(raw)) as DevicePresenceInputEnvelope;
      if (message.type === 'devices-request') {
        if (connection.deviceId) {
          store.setClientConnected({
            userId: user.id,
            deviceId: connection.deviceId,
            deviceName: asString(message.payload?.deviceName) || connection.deviceName,
            platform: asString(message.payload?.platform) || connection.platform,
            appVersion: asString(message.payload?.appVersion) || connection.appVersion,
            connected: true,
          });
          broadcastDevices(user.id);
        } else {
          sendDeviceEnvelope(ws, {
            type: 'devices-snapshot',
            payload: { devices: store.listDevices(user.id) },
          });
          sendDeviceEnvelope(ws, {
            type: 'directory-snapshot',
            payload: { directory: store.getAccountDirectory(user.id) },
          });
        }
        return;
      }
      if (message.type === 'device-meta') {
        const nextDeviceId = asString(message.payload?.deviceId) || connection.deviceId;
        if (!nextDeviceId) {
          throw new Error('deviceId is required for device-meta');
        }
        if (!connection.deviceId) {
          connection.deviceId = nextDeviceId;
          addLivePresence(liveClientDevices, connection.id, user.id, nextDeviceId);
        }
        connection.deviceName = asString(message.payload?.deviceName) || connection.deviceName;
        connection.platform = asString(message.payload?.platform) || connection.platform;
        connection.appVersion = asString(message.payload?.appVersion) || connection.appVersion;
        store.setClientConnected({
          userId: user.id,
          deviceId: connection.deviceId,
          deviceName: connection.deviceName,
          platform: connection.platform,
          appVersion: connection.appVersion,
          connected: true,
        });
        broadcastDevices(user.id);
        return;
      }
      if (message.type === 'control-ping') {
        sendDeviceEnvelope(ws, {
          type: 'control-pong',
          payload: {
            sentAt: typeof message.payload?.sentAt === 'number' ? message.payload.sentAt : undefined,
            receivedAt: Date.now(),
          },
        });
        return;
      }
      if (message.type === 'client-debug-log') {
        const payloadDeviceId = asString(message.payload?.deviceId);
        const relayDeviceId = connection.deviceId;
        if (!relayDeviceId) {
          throw new Error('deviceId is required for client-debug-log');
        }
        if (payloadDeviceId && payloadDeviceId !== relayDeviceId) {
          throw new Error('deviceId mismatch for client-debug-log');
        }
        clientDebugStore.appendLogs(
          user.id,
          relayDeviceId,
          Array.isArray(message.payload?.entries) ? message.payload.entries : [],
        );
        return;
      }
      if (message.type === 'client-debug-snapshot') {
        const payloadDeviceId = asString(message.payload?.deviceId);
        const relayDeviceId = connection.deviceId;
        if (!relayDeviceId) {
          throw new Error('deviceId is required for client-debug-snapshot');
        }
        if (payloadDeviceId && payloadDeviceId !== relayDeviceId) {
          throw new Error('deviceId mismatch for client-debug-snapshot');
        }
        clientDebugStore.setSnapshot(user.id, relayDeviceId, {
          requestId: asString(message.payload?.requestId),
          reason: asString(message.payload?.reason),
          snapshot: message.payload?.snapshot,
        });
      }
    } catch (error) {
      sendDeviceEnvelope(ws, {
        type: 'relay-error',
        reason: error instanceof Error ? error.message : String(error),
      });
    }
  });

  const finalize = () => {
    deviceStreams.delete(connectionId);
    if (connection.deviceId) {
      const stillConnected = removeLivePresence(liveClientDevices, connectionId, user.id, connection.deviceId);
      store.setClientConnected({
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
}

server.on('upgrade', (request, socket, head) => {
  const origin = resolveRequestOrigin(request);
  const url = new URL(request.url || '/', origin);
  const pathname = url.pathname;

  if (pathname !== routePath('/ws/host') && pathname !== routePath('/ws/client') && pathname !== routePath('/ws/devices')) {
    socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
    socket.destroy();
    return;
  }

  wss.handleUpgrade(request, socket, head, (ws) => {
    if (pathname === routePath('/ws/host')) {
      registerHost(ws, request, url);
      return;
    }
    if (pathname === routePath('/ws/devices')) {
      registerDeviceStream(ws, request, url);
      return;
    }
    registerClient(ws, request, url);
  });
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
