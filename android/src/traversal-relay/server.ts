import { createServer, type IncomingMessage, type ServerResponse } from 'http';
import { createReadStream, existsSync, mkdirSync, readFileSync, statSync } from 'fs';
import { homedir } from 'os';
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
  type CloudSlotState,
  type SyncedSlotBinding,
} from '@zterm/shared/connection/cli-slot-config';
import { TraversalRelayClientDebugStore } from './client-debug-store';
import {
  DeviceCleanupRejectedError,
  MachineIdentityError,
  TraversalRelayStore,
  type TraversalRelayPublicUser,
} from './store';
import {
  RelaySlotConfigStore,
  SlotConfigPersistenceError,
  SlotConfigUnavailableError,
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


function resolvePort() {
  const raw = asString(process.env.ZTERM_TRAVERSAL_PORT || process.env.PORT || '19090');
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) ? parsed : 19090;
}

function resolveHost() {
  return asString(process.env.ZTERM_TRAVERSAL_HOST || process.env.HOST || '127.0.0.1') || '127.0.0.1';
}

function resolveStorePath() {
  const configured = asString(process.env.ZTERM_TRAVERSAL_STORE_PATH);
  if (configured) {
    return configured;
  }
  const baseDir = asString(process.env.ZTERM_TRAVERSAL_DATA_DIR) || join(homedir(), '.zterm', 'traversal-relay');
  return join(baseDir, 'store.json');
}

function resolveUpdatesDir(storePath: string) {
  const configured = asString(process.env.ZTERM_TRAVERSAL_UPDATES_DIR || process.env.ZTERM_RELAY_UPDATES_DIR);
  if (configured) {
    return resolve(configured);
  }
  return join(dirname(storePath), 'updates');
}

function resolveBasePath() {
  const raw = asString(process.env.ZTERM_TRAVERSAL_BASE_PATH);
  if (!raw || raw === '/') {
    return '';
  }
  const withLeadingSlash = raw.startsWith('/') ? raw : `/${raw}`;
  return withLeadingSlash.replace(/\/+$/, '');
}

function resolveTurnConfig() {
  const url = asString(process.env.ZTERM_TURN_URL);
  const username = asString(process.env.ZTERM_TURN_USERNAME);
  const credential = asString(process.env.ZTERM_TURN_CREDENTIAL);
  if (!url) {
    return null;
  }
  return { url, username, credential };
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


function buildAuthPage(mode: 'login' | 'register') {
  const pageTitle = mode === 'login' ? 'ZTerm Relay Login' : 'ZTerm Relay Register';
  return `<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${pageTitle}</title>
    <style>
      :root { color-scheme: dark; }
      body { margin:0; font-family: ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; background:#0b1220; color:#e5eefb; }
      .wrap { max-width: 980px; margin: 0 auto; padding: 32px 18px 56px; }
      .hero { display:flex; justify-content:space-between; gap:16px; flex-wrap:wrap; align-items:flex-start; margin-bottom: 24px; }
      .hero h1 { margin:0; font-size:28px; }
      .hero p { margin:8px 0 0; color:#93a4bf; line-height:1.6; }
      .tabs { display:flex; gap:8px; margin-top: 10px; }
      .tab { padding:10px 14px; border-radius: 10px; background:#162033; color:#dce8fb; text-decoration:none; }
      .tab.active { background:#2c486d; }
      .grid { display:grid; grid-template-columns: minmax(300px, 380px) 1fr; gap:18px; }
      .card { background:#111a2d; border:1px solid #1d2a45; border-radius:16px; padding:18px; box-shadow:0 16px 40px rgba(0,0,0,.25); }
      label { display:block; font-size:13px; color:#9fb2d1; margin-bottom:8px; }
      input { width:100%; box-sizing:border-box; padding:12px 14px; border-radius:12px; border:1px solid #2a3a5c; background:#0b1322; color:#f3f7ff; margin-bottom:12px; }
      button { width:100%; padding:12px 14px; border:none; border-radius:12px; background:#4b81c7; color:white; font-weight:700; cursor:pointer; }
      button.secondary { background:#26354f; }
      .stack { display:flex; flex-direction:column; gap:12px; }
      .hint { font-size:12px; color:#8da0bd; line-height:1.6; }
      .status { padding:10px 12px; border-radius:12px; background:#0b1322; color:#b9c7de; white-space:pre-wrap; word-break:break-word; min-height:44px; }
      .device-list { display:flex; flex-direction:column; gap:10px; margin-top:12px; }
      .device { background:#0b1322; border:1px solid #223152; border-radius:12px; padding:12px; }
      .device h3 { margin:0 0 8px; font-size:15px; }
      .meta { display:grid; grid-template-columns: repeat(auto-fit, minmax(160px, 1fr)); gap:6px 12px; font-size:12px; color:#9fb2d1; }
      code { color:#cfe0ff; }
      @media (max-width: 860px) { .grid { grid-template-columns: 1fr; } }
    </style>
  </head>
  <body>
    <div class="wrap">
      <div class="hero">
        <div>
          <h1>${pageTitle}</h1>
          <p>这是 zterm traversal/turn 控制面。主登录通常由客户端完成；此页面用于注册、登录与实时查看当前用户名下设备绑定状态。</p>
        </div>
        <div class="tabs">
          <a class="tab ${mode === 'login' ? 'active' : ''}" href="${routePath('/login')}">登录</a>
          <a class="tab ${mode === 'register' ? 'active' : ''}" href="${routePath('/register')}">注册</a>
        </div>
      </div>

      <div class="grid">
        <div class="card">
          <div class="stack">
            <div>
              <label>用户名</label>
              <input id="username" autocomplete="username" />
            </div>
            <div>
              <label>密码</label>
              <input id="password" type="password" autocomplete="current-password" />
            </div>
            <div>
              <label>设备 ID（用于实时 presence，可留空只查看）</label>
              <input id="deviceId" placeholder="例如 tablet-jason / macbook-jason" />
            </div>
            <div>
              <label>设备名称</label>
              <input id="deviceName" placeholder="例如 Jason iPad" />
            </div>
            <div>
              <label>平台</label>
              <input id="platform" placeholder="android / ios / mac / windows" />
            </div>
            <div>
              <label>App Version</label>
              <input id="appVersion" placeholder="0.1.1" />
            </div>
            ${mode === 'register' ? '<button id="submit">注册并登录</button>' : '<button id="submit">登录</button>'}
            <button class="secondary" id="connectDevices">连接设备列表流</button>
            <div class="hint">API base: <code>${BASE_PATH || '/'}</code><br/>登录后会通过 <code>/ws/devices</code> 实时推送同用户名下设备列表。</div>
            <div id="status" class="status">尚未登录</div>
          </div>
        </div>

        <div class="card">
          <h2 style="margin-top:0; font-size:18px;">设备列表</h2>
          <div class="hint">client 登录后会实时上报 device presence；daemon 连接时会绑定 deviceId + hostId。</div>
          <div id="userInfo" class="status" style="margin-top:12px;">未连接</div>
          <div id="devices" class="device-list"></div>
        </div>
      </div>
    </div>

    <script>
      const mode = ${JSON.stringify(mode)};
      const basePath = ${JSON.stringify(BASE_PATH)};
      const tokenKey = 'ztermRelayAccessToken';
      const userKey = 'ztermRelayUser';
      const els = {
        username: document.getElementById('username'),
        password: document.getElementById('password'),
        deviceId: document.getElementById('deviceId'),
        deviceName: document.getElementById('deviceName'),
        platform: document.getElementById('platform'),
        appVersion: document.getElementById('appVersion'),
        submit: document.getElementById('submit'),
        connectDevices: document.getElementById('connectDevices'),
        status: document.getElementById('status'),
        userInfo: document.getElementById('userInfo'),
        devices: document.getElementById('devices'),
      };
      let accessToken = localStorage.getItem(tokenKey) || '';
      let deviceSocket = null;
      const cachedUserRaw = localStorage.getItem(userKey);
      if (cachedUserRaw) {
        try {
          const cachedUser = JSON.parse(cachedUserRaw);
          els.userInfo.textContent = JSON.stringify(cachedUser, null, 2);
          if (cachedUser.username) {
            els.username.value = cachedUser.username;
          }
        } catch {}
      }

      function endpoint(path) {
        return (basePath || '') + path;
      }

      function setStatus(text) {
        els.status.textContent = text;
      }

      function saveAuth(payload) {
        accessToken = payload.accessToken || '';
        localStorage.setItem(tokenKey, accessToken);
        localStorage.setItem(userKey, JSON.stringify(payload.user || null));
        els.userInfo.textContent = JSON.stringify(payload.user || null, null, 2);
      }

      function renderDevices(devices) {
        els.devices.innerHTML = '';
        if (!devices || devices.length === 0) {
          const empty = document.createElement('div');
          empty.className = 'device';
          empty.textContent = '当前没有设备';
          els.devices.appendChild(empty);
          return;
        }
        for (const device of devices) {
          const item = document.createElement('div');
          item.className = 'device';
          const title = document.createElement('h3');
          title.textContent = (device.deviceName || '(未命名设备)') + ' · ' + device.deviceId;
          const meta = document.createElement('div');
          meta.className = 'meta';
          const rows = [
            ['platform', device.platform || '-'],
            ['appVersion', device.appVersion || '-'],
            ['online', String(Boolean(device.online))],
            ['client', device.client?.connected ? 'connected' : 'offline'],
            ['daemon', device.daemon?.connected ? ('connected (' + (device.daemon?.hostId || '-') + ')') : 'offline'],
            ['daemonVersion', device.daemon?.version || '-'],
            ['updatedAt', device.updatedAt || '-'],
            ['lastSeenAt', device.lastSeenAt || '-'],
          ];
          for (const [key, value] of rows) {
            const row = document.createElement('div');
            row.innerHTML = '<strong>' + key + '</strong>: ' + value;
            meta.appendChild(row);
          }
          item.appendChild(title);
          item.appendChild(meta);
          els.devices.appendChild(item);
        }
      }

      async function authRequest(path, payload) {
        const response = await fetch(endpoint(path), {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(payload),
        });
        const data = await response.json();
        if (!response.ok || !data.ok) {
          throw new Error(data.message || ('HTTP ' + response.status));
        }
        return data;
      }

      async function fetchDevices() {
        if (!accessToken) {
          throw new Error('请先登录');
        }
        const response = await fetch(endpoint('/api/devices'), {
          headers: { authorization: 'Bearer ' + accessToken },
        });
        const data = await response.json();
        if (!response.ok || !data.ok) {
          throw new Error(data.message || ('HTTP ' + response.status));
        }
        renderDevices(data.devices || []);
      }

      function connectDevicesSocket() {
        if (!accessToken) {
          setStatus('请先登录');
          return;
        }
        if (deviceSocket && deviceSocket.readyState < 2) {
          setStatus('设备流已连接');
          return;
        }
        const url = new URL(((location.protocol === 'https:') ? 'wss://' : 'ws://') + location.host + endpoint('/ws/devices'));
        url.searchParams.set('token', accessToken);
        if (els.deviceId.value.trim()) url.searchParams.set('deviceId', els.deviceId.value.trim());
        if (els.deviceName.value.trim()) url.searchParams.set('deviceName', els.deviceName.value.trim());
        if (els.platform.value.trim()) url.searchParams.set('platform', els.platform.value.trim());
        if (els.appVersion.value.trim()) url.searchParams.set('appVersion', els.appVersion.value.trim());
        deviceSocket = new WebSocket(url);
        deviceSocket.onopen = () => {
          setStatus('设备流已连接');
          deviceSocket.send(JSON.stringify({
            type: 'devices-request',
            payload: {
              deviceId: els.deviceId.value.trim(),
              deviceName: els.deviceName.value.trim(),
              platform: els.platform.value.trim(),
              appVersion: els.appVersion.value.trim(),
            },
          }));
        };
        deviceSocket.onmessage = (event) => {
          try {
            const data = JSON.parse(event.data);
            if (data.type === 'devices-snapshot' || data.type === 'device-updated') {
              renderDevices(data.payload?.devices || []);
              return;
            }
            if (data.type === 'relay-error') {
              setStatus(data.reason || '设备流错误');
            }
          } catch (error) {
            setStatus('设备流消息解析失败: ' + error.message);
          }
        };
        deviceSocket.onerror = () => setStatus('设备流连接失败');
        deviceSocket.onclose = () => setStatus('设备流已关闭');
      }

      els.submit.onclick = async () => {
        try {
          setStatus(mode === 'register' ? '注册中…' : '登录中…');
          if (mode === 'register') {
            await authRequest('/api/auth/register', {
              username: els.username.value,
              password: els.password.value,
            });
          }
          const login = await authRequest('/api/auth/login', {
            username: els.username.value,
            password: els.password.value,
          });
          saveAuth(login);
          setStatus('登录成功');
          renderDevices(login.devices || []);
          connectDevicesSocket();
        } catch (error) {
          setStatus(error.message || String(error));
        }
      };

      els.connectDevices.onclick = async () => {
        try {
          await fetchDevices();
          connectDevicesSocket();
        } catch (error) {
          setStatus(error.message || String(error));
        }
      };
    </script>
  </body>
</html>`;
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

function isGetOrHead(request: IncomingMessage) {
  return request.method === 'GET' || request.method === 'HEAD';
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

const MAX_CLOUD_REQUEST_BYTES = 128 * 1024;

class ApiRouteError extends Error {
  public constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'ApiRouteError';
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function rejectUnknownBodyKeys(
  body: Record<string, unknown>,
  allowedKeys: readonly string[],
  code: string,
): void {
  const allowed = new Set(allowedKeys);
  for (const key of Object.keys(body)) {
    if (!allowed.has(key)) {
      throw new ApiRouteError(400, code, `${key}: unknown field`);
    }
  }
}

function requireMachineString(
  body: Record<string, unknown>,
  key: string,
): string {
  const value = asString(body[key]);
  if (!value) {
    throw new ApiRouteError(400, 'invalid_machine_request', `${key} is required`);
  }
  return value;
}

function extractBearerAccessToken(request: IncomingMessage): string {
  const authorization = asString(request.headers.authorization);
  if (!authorization.toLowerCase().startsWith('bearer ')) {
    return '';
  }
  return authorization.slice(7).trim();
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

async function readLimitedJsonBody(
  request: IncomingMessage,
  errorCode: string,
): Promise<unknown> {
  const chunks: Buffer[] = [];
  let totalBytes = 0;
  let tooLarge = false;
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    totalBytes += buffer.length;
    if (totalBytes > MAX_CLOUD_REQUEST_BYTES) {
      tooLarge = true;
      chunks.length = 0;
      continue;
    }
    if (!tooLarge) {
      chunks.push(buffer);
    }
  }
  if (tooLarge) {
    throw new ApiRouteError(413, 'request_too_large', 'request body exceeds 128 KiB');
  }
  const raw = Buffer.concat(chunks).toString('utf-8');
  if (!raw.trim()) {
    return undefined;
  }
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    throw new ApiRouteError(400, errorCode, 'request body must be valid JSON');
  }
}

async function readBoundedJsonObject(
  request: IncomingMessage,
  errorCode: string,
): Promise<Record<string, unknown>> {
  const parsed = await readLimitedJsonBody(request, errorCode);
  if (parsed === undefined) {
    throw new ApiRouteError(400, errorCode, 'request body is required');
  }
  if (!isRecord(parsed)) {
    throw new ApiRouteError(400, errorCode, 'request body must be a JSON object');
  }
  return parsed;
}

function sendSlotConfigSuccess(
  response: ServerResponse,
  user: TraversalRelayPublicUser,
  config: CloudSlotState,
): void {
  serveJson(response, {
    ok: true,
    schemaVersion: CLI_SLOT_CONFIG_SCHEMA_VERSION,
    user: { id: user.id },
    config,
  });
}

function handleApiRouteError(response: ServerResponse, error: unknown): void {
  if (error instanceof ApiRouteError) {
    serveJson(response, {
      ok: false,
      error: { code: error.code, message: error.message },
    }, error.statusCode);
    return;
  }
  if (error instanceof SlotConfigValidationError) {
    serveJson(response, {
      ok: false,
      error: { code: 'invalid_slot_config', message: error.message },
    }, 400);
    return;
  }
  if (error instanceof SlotConfigUnavailableError) {
    serveJson(response, {
      ok: false,
      error: { code: 'slot_config_unavailable', message: 'slot config is unavailable' },
    }, 503);
    return;
  }
  if (error instanceof SlotConfigPersistenceError) {
    serveJson(response, {
      ok: false,
      error: { code: 'persistence_failed', message: 'slot config persistence failed' },
    }, 503);
    return;
  }
  if (error instanceof DeviceCleanupRejectedError) {
    serveJson(response, {
      ok: false,
      error: { code: 'device_cleanup_rejected', message: 'device cleanup rejected' },
    }, 409);
    return;
  }
  if (error instanceof MachineIdentityError) {
    serveJson(response, {
      ok: false,
      error: { code: error.code, message: error.message },
    }, error.statusCode);
    return;
  }
  console.error('relay api request failed', error);
  serveJson(response, {
    ok: false,
    error: { code: 'persistence_failed', message: 'relay persistence failed' },
  }, 503);
}

function parseSlotNumberFromPath(raw: string): number {
  if (!/^[1-9][0-9]*$/.test(raw)) {
    throw new SlotConfigValidationError('slot', 'must be an integer from 1 to 20');
  }
  return Number.parseInt(raw, 10);
}

// Preserve exact opaque identities, but reject values that are only whitespace.
function assertSlotBindingIdentities(binding: SyncedSlotBinding): void {
  const identities: Array<[string, string]> = [
    ['server.deviceId', binding.server.deviceId],
    ['server.daemonHostId', binding.server.daemonHostId],
    ['session.stableId', binding.session.stableId],
  ];
  for (const [field, value] of identities) {
    if (value.trim().length === 0) {
      throw new SlotConfigValidationError(field, 'must not be blank');
    }
  }
}

function validateCleanupDeviceIds(value: unknown): string[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > 100) {
    throw new ApiRouteError(
      400,
      'invalid_device_set',
      'deviceIds must contain between 1 and 100 unique exact IDs',
    );
  }
  const deviceIds: string[] = [];
  const seen = new Set<string>();
  for (const entry of value) {
    if (
      typeof entry !== 'string'
      || entry.length === 0
      || entry.trim() !== entry
      || seen.has(entry)
    ) {
      throw new ApiRouteError(
        400,
        'invalid_device_set',
        'deviceIds must contain between 1 and 100 unique exact IDs',
      );
    }
    seen.add(entry);
    deviceIds.push(entry);
  }
  return deviceIds;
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
    serveHtml(response, buildAuthPage('login'));
    return;
  }

  if (request.method === 'GET' && pathname === routePath('/register')) {
    serveHtml(response, buildAuthPage('register'));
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
