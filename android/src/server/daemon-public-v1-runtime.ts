import { randomUUID } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  DEFAULT_APP_ID,
  type AppMessageContentType,
  type AppMessageDeliveryMode,
} from '@zterm/shared/app-protocol';
import {
  filterRelayDirectoryByAppId,
  normalizeRelayRegisteredApps,
  type RelayAccountDirectory,
  type RelayDirectoryDevice,
  type RelayEndpointCandidate,
  type RelayRegisteredApp,
  type RelayRegisteredAppStatus,
} from '@zterm/shared/relay-directory';

export type PublicV1DeliveryStatus =
  | 'delivered'
  | 'consumed'
  | 'target_app_offline'
  | 'peer_unreachable'
  | 'resultUnknown'
  | 'ttl_expired'
  | 'auth_invalid';

export interface DaemonRuntimeDescriptor {
  baseUrl: string;
  wsUrl: string;
  localToken: string;
  deviceId: string;
  daemonHostId: string;
  protocolVersion: 1;
  pid: number;
  updatedAt: string;
}

export interface PublicV1Envelope {
  messageId: string;
  sourceAppId: string;
  targetAppId: string;
  topic: string;
  contentType: AppMessageContentType;
  body: unknown;
  correlationId?: string;
  deliveryMode: AppMessageDeliveryMode;
  ttlMs?: number;
}

export interface PublicV1InboxRecord {
  messageId: string;
  senderDeviceId: string;
  senderDaemonHostId: string;
  envelope: PublicV1Envelope;
  state: 'queued' | 'delivered' | 'consumed';
  receivedAt: string;
  ackedAt?: string;
  consumedAt?: string;
  expiresAtMs?: number;
}

export interface PublicV1OutboxRecord {
  messageId: string;
  targetDeviceId: string;
  targetDaemonHostId?: string;
  targetBaseUrl?: string;
  targetAuthToken?: string;
  envelope: PublicV1Envelope;
  status: PublicV1DeliveryStatus;
  stage: string;
  routeKind: string | null;
  queued: boolean;
  createdAtMs: number;
  expiresAtMs?: number;
  updatedAt: string;
}

interface StoredAppLease {
  app: RelayRegisteredApp;
  leaseTtlMs: number;
  expiresAtMs: number;
}

interface DaemonRelayAuthState {
  relayBaseUrl: string;
  accessToken: string;
  refreshToken?: string;
  expiresAt?: string;
  user: { id: string; username: string };
  directory: RelayAccountDirectory | null;
  relayConnected: boolean;
  updatedAt: string;
}

export interface DaemonPublicV1RuntimeOptions {
  baseUrl: string;
  wsUrl: string;
  localToken: string;
  deviceId: string;
  daemonHostId: string;
  deviceName?: string;
  platform?: string;
  appVersion?: string;
  stateDir?: string;
  runtimeFilePath?: string;
  defaultRelayBaseUrl?: string;
  sweepIntervalMs?: number;
  outboxRetryIntervalMs?: number;
  onAppsChanged?: (apps: RelayRegisteredApp[]) => void;
  getRelayDirectory?: () => RelayAccountDirectory | null;
}

export interface DaemonPublicV1Runtime {
  handleHttpRequest: (request: IncomingMessage, response: ServerResponse, url: URL) => Promise<boolean>;
  getRegisteredApps: () => RelayRegisteredApp[];
  getRuntimeDescriptor: () => DaemonRuntimeDescriptor;
  flushOutboxNow: () => Promise<void>;
  dispose: () => void;
}

const DEFAULT_LEASE_TTL_MS = 60_000;
const ROUTE_ORDER: ReadonlyArray<RelayEndpointCandidate['kind']> = [
  'lan',
  'rtc-direct',
  'tailscale',
  'ipv6',
  'ipv4',
  'relay-rtc',
];

function asTrimmedString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function writeJsonAtomic(filePath: string, value: unknown, mode = 0o600): void {
  mkdirSync(dirname(filePath), { recursive: true });
  const tempPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tempPath, `${JSON.stringify(value, null, 2)}\n`, { mode });
  try {
    chmodSync(tempPath, mode);
  } catch {
    // ignore chmod failure on platforms that do not enforce POSIX mode
  }
  renameSync(tempPath, filePath);
}

function readJsonSafe<T>(filePath: string): T | null {
  try {
    if (!existsSync(filePath)) return null;
    return JSON.parse(readFileSync(filePath, 'utf8')) as T;
  } catch {
    return null;
  }
}

function sendJson(response: ServerResponse, statusCode: number, body: unknown): void {
  response.writeHead(statusCode, { 'Content-Type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(body));
}

async function readJsonBody<T>(request: IncomingMessage, maxBytes = 2 * 1024 * 1024): Promise<T> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of request) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) {
      throw new Error('request body too large');
    }
    chunks.push(buf);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) {
    return {} as T;
  }
  return JSON.parse(raw) as T;
}

function extractBearer(request: IncomingMessage, url: URL): string {
  const authHeader = asTrimmedString(request.headers.authorization);
  if (authHeader.toLowerCase().startsWith('bearer ')) {
    return authHeader.slice(7).trim();
  }
  return asTrimmedString(url.searchParams.get('token'));
}

function normalizeBaseUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, '');
  return trimmed;
}

function toHttpBaseFromEndpoint(endpoint: RelayEndpointCandidate): string | null {
  if (endpoint.host && endpoint.port) {
    return `http://${endpoint.host}:${endpoint.port}`;
  }
  if (endpoint.wsUrl) {
    try {
      const parsed = new URL(endpoint.wsUrl);
      parsed.protocol = parsed.protocol === 'wss:' ? 'https:' : 'http:';
      parsed.pathname = '';
      parsed.search = '';
      parsed.hash = '';
      return parsed.toString().replace(/\/+$/, '');
    } catch {
      return null;
    }
  }
  return null;
}

export function createDaemonPublicV1Runtime(options: DaemonPublicV1RuntimeOptions): DaemonPublicV1Runtime {
  const stateDir = options.stateDir || join(homedir(), '.zterm', 'public-v1');
  const runtimeFilePath = options.runtimeFilePath
    || process.env.ZTERM_DAEMON_RUNTIME_PATH
    || join(homedir(), '.zterm', 'daemon-runtime.json');
  const inboxPath = join(stateDir, 'inbox.json');
  const outboxPath = join(stateDir, 'outbox.json');
  const authPath = join(stateDir, 'auth.json');

  const appsByKey = new Map<string, StoredAppLease>();
  const inboxById = new Map<string, PublicV1InboxRecord>();
  const outboxById = new Map<string, PublicV1OutboxRecord>();
  const sseSubscribers = new Map<string, Set<ServerResponse>>();
  let authState: DaemonRelayAuthState | null = readJsonSafe<DaemonRelayAuthState>(authPath);
  let disposed = false;

  const loadedInbox = readJsonSafe<PublicV1InboxRecord[]>(inboxPath);
  if (Array.isArray(loadedInbox)) {
    for (const rec of loadedInbox) {
      if (rec && rec.messageId) {
        inboxById.set(rec.messageId, rec);
      }
    }
  }
  const loadedOutbox = readJsonSafe<PublicV1OutboxRecord[]>(outboxPath);
  if (Array.isArray(loadedOutbox)) {
    for (const rec of loadedOutbox) {
      if (rec && rec.messageId) {
        outboxById.set(rec.messageId, rec);
      }
    }
  }

  const persistInbox = () => {
    try {
      writeJsonAtomic(inboxPath, [...inboxById.values()]);
    } catch {
      // best effort persistence
    }
  };
  const persistOutbox = () => {
    try {
      writeJsonAtomic(outboxPath, [...outboxById.values()]);
    } catch {
      // best effort persistence
    }
  };
  const persistAuth = () => {
    try {
      if (!authState) {
        rmSync(authPath, { force: true });
      } else {
        writeJsonAtomic(authPath, authState);
      }
    } catch {
      // best effort persistence
    }
  };

  const buildRuntimeDescriptor = (): DaemonRuntimeDescriptor => ({
    baseUrl: normalizeBaseUrl(options.baseUrl),
    wsUrl: options.wsUrl,
    localToken: options.localToken,
    deviceId: options.deviceId,
    daemonHostId: options.daemonHostId,
    protocolVersion: 1,
    pid: process.pid,
    updatedAt: new Date().toISOString(),
  });

  try {
    writeJsonAtomic(runtimeFilePath, buildRuntimeDescriptor(), 0o600);
  } catch {
    // ignore runtime file write errors in restricted environments
  }

  const getRegisteredApps = (): RelayRegisteredApp[] => {
    const nowMs = Date.now();
    const list: RelayRegisteredApp[] = [];
    for (const entry of appsByKey.values()) {
      const expired = nowMs > entry.expiresAtMs;
      list.push({
        ...entry.app,
        status: expired ? 'offline' : entry.app.status,
      });
    }
    return list;
  };

  const hasOnlineApp = (appId: string): boolean => {
    const nowMs = Date.now();
    for (const entry of appsByKey.values()) {
      if (
        entry.app.appId === appId
        && entry.app.status !== 'offline'
        && nowMs <= entry.expiresAtMs
      ) {
        return true;
      }
    }
    return false;
  };

  const writeSseEvent = (res: ServerResponse, eventName: string, data: unknown) => {
    if (res.writableEnded || res.destroyed) return;
    res.write(`event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`);
  };

  const emitToAppSubscribers = (appId: string, eventName: string, data: unknown) => {
    const subs = sseSubscribers.get(appId);
    if (!subs || subs.size === 0) return;
    for (const res of subs) {
      writeSseEvent(res, eventName, data);
    }
  };

  const emitToAllSubscribers = (eventName: string, data: unknown) => {
    for (const subs of sseSubscribers.values()) {
      for (const res of subs) {
        writeSseEvent(res, eventName, data);
      }
    }
  };

  const flushQueuedInboxForApp = (appId: string) => {
    const nowMs = Date.now();
    let changed = false;
    for (const rec of inboxById.values()) {
      if (rec.envelope.targetAppId !== appId || rec.state === 'consumed') {
        continue;
      }
      if (rec.expiresAtMs && nowMs > rec.expiresAtMs) {
        continue;
      }
      if (rec.state === 'queued') {
        rec.state = 'delivered';
        changed = true;
      }
      emitToAppSubscribers(appId, 'message', rec);
    }
    if (changed) {
      persistInbox();
    }
  };

  const tryRefreshRelayToken = async (): Promise<boolean> => {
    if (!authState || !authState.refreshToken) {
      emitToAllSubscribers('auth_required', { reason: 'missing_refresh_token', at: new Date().toISOString() });
      return false;
    }
    try {
      const url = `${normalizeBaseUrl(authState.relayBaseUrl)}/api/auth/refresh`;
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refreshToken: authState.refreshToken }),
      });
      if (!res.ok) {
        emitToAllSubscribers('auth_required', { reason: 'refresh_rejected', status: res.status, at: new Date().toISOString() });
        return false;
      }
      const data = (await res.json()) as {
        accessToken?: string;
        refreshToken?: string;
        expiresAt?: string;
        user?: { id: string; username: string };
        directory?: RelayAccountDirectory;
      };
      if (!data.accessToken) {
        emitToAllSubscribers('auth_required', { reason: 'refresh_empty_token', at: new Date().toISOString() });
        return false;
      }
      authState = {
        ...authState,
        accessToken: data.accessToken,
        refreshToken: data.refreshToken || authState.refreshToken,
        expiresAt: data.expiresAt || authState.expiresAt,
        user: data.user || authState.user,
        directory: data.directory || authState.directory,
        relayConnected: true,
        updatedAt: new Date().toISOString(),
      };
      persistAuth();
      return true;
    } catch {
      emitToAllSubscribers('auth_required', { reason: 'refresh_network_error', at: new Date().toISOString() });
      return false;
    }
  };

  const fetchRelayDirectory = async (appId?: string | null): Promise<RelayAccountDirectory | null> => {
    const externalDir = options.getRelayDirectory?.();
    if (!authState) {
      return externalDir ? filterRelayDirectoryByAppId(externalDir, appId) : null;
    }
    const base = normalizeBaseUrl(authState.relayBaseUrl);
    const query = appId ? `?appId=${encodeURIComponent(appId)}` : '';
    const doFetch = async () => fetch(`${base}/api/directory${query}`, {
      headers: { Authorization: `Bearer ${authState!.accessToken}` },
    });
    try {
      let res = await doFetch();
      if (res.status === 401) {
        const refreshed = await tryRefreshRelayToken();
        if (refreshed) {
          res = await doFetch();
        } else {
          return null;
        }
      }
      if (!res.ok) {
        return authState.directory ? filterRelayDirectoryByAppId(authState.directory, appId) : null;
      }
      const data = (await res.json()) as { directory?: RelayAccountDirectory };
      if (data.directory && !appId) {
        authState.directory = data.directory;
        authState.relayConnected = true;
        authState.updatedAt = new Date().toISOString();
        persistAuth();
      }
      return data.directory ?? null;
    } catch {
      return authState.directory ? filterRelayDirectoryByAppId(authState.directory, appId) : null;
    }
  };

  const buildMergedDirectory = async (appId?: string | null): Promise<RelayAccountDirectory> => {
    const remoteDir = await fetchRelayDirectory(null);
    const nowIso = new Date().toISOString();
    const localApps = normalizeRelayRegisteredApps(getRegisteredApps(), nowIso);
    const selfDevice: RelayDirectoryDevice = {
      deviceId: options.deviceId,
      deviceName: options.deviceName || options.daemonHostId,
      platform: options.platform || process.platform,
      appVersion: options.appVersion || '0.1.6',
      client: { connected: false, lastSeenAt: nowIso },
      daemon: {
        hostId: options.daemonHostId,
        version: options.appVersion || '0.1.6',
        presence: { connected: true, lastSeenAt: nowIso },
        endpoints: [
          {
            id: `lan:${options.baseUrl}`,
            kind: 'lan',
            wsUrl: options.wsUrl,
            authToken: options.localToken,
            authRequired: true,
            lastSeenAt: nowIso,
          },
        ],
        sessions: [],
        apps: localApps,
        lastPublishedAt: nowIso,
      },
    };
    const devices = remoteDir ? [...remoteDir.devices] : [];
    const existingIdx = devices.findIndex(
      (d) => d.deviceId === options.deviceId || d.daemon?.hostId === options.daemonHostId,
    );
    if (existingIdx >= 0) {
      const existing = devices[existingIdx]!;
      devices[existingIdx] = {
        ...existing,
        daemon: existing.daemon
          ? { ...existing.daemon, apps: localApps, presence: { connected: true, lastSeenAt: nowIso } }
          : selfDevice.daemon,
      };
    } else {
      devices.unshift(selfDevice);
    }
    const merged: RelayAccountDirectory = {
      schemaVersion: 1,
      user: remoteDir?.user || authState?.user || { id: 'local', username: 'local' },
      devices,
      updatedAt: nowIso,
    };
    return filterRelayDirectoryByAppId(merged, appId);
  };

  const resolveCandidateRoutes = async (input: {
    targetDeviceId: string;
    targetDaemonHostId?: string;
    targetBaseUrl?: string;
    targetAuthToken?: string;
  }): Promise<Array<{ baseUrl: string; authToken: string; routeKind: string }>> => {
    const routes: Array<{ baseUrl: string; authToken: string; routeKind: string }> = [];
    if (input.targetBaseUrl) {
      routes.push({
        baseUrl: normalizeBaseUrl(input.targetBaseUrl),
        authToken: input.targetAuthToken || '',
        routeKind: 'lan',
      });
      return routes;
    }
    const dir = await buildMergedDirectory(null);
    const device = dir.devices.find(
      (d) => d.deviceId === input.targetDeviceId
        || (input.targetDaemonHostId && d.daemon?.hostId === input.targetDaemonHostId),
    );
    if (!device?.daemon || !device.daemon.presence.connected) {
      return routes;
    }
    const sorted = [...device.daemon.endpoints].sort(
      (a, b) => ROUTE_ORDER.indexOf(a.kind) - ROUTE_ORDER.indexOf(b.kind),
    );
    for (const ep of sorted) {
      const baseUrl = toHttpBaseFromEndpoint(ep);
      if (baseUrl) {
        routes.push({
          baseUrl,
          authToken: ep.authToken || input.targetAuthToken || '',
          routeKind: ep.kind,
        });
      }
    }
    return routes;
  };

  const attemptDeliverToPeer = async (record: PublicV1OutboxRecord): Promise<{
    status: PublicV1DeliveryStatus;
    stage: string;
    routeKind: string | null;
    queued: boolean;
  }> => {
    const nowMs = Date.now();
    if (record.expiresAtMs && nowMs > record.expiresAtMs) {
      record.status = 'ttl_expired';
      record.stage = 'expired';
      record.queued = false;
      record.updatedAt = new Date(nowMs).toISOString();
      persistOutbox();
      emitToAppSubscribers(record.envelope.sourceAppId, 'ttl_expired', {
        messageId: record.messageId,
        targetDeviceId: record.targetDeviceId,
        targetAppId: record.envelope.targetAppId,
        expiredAt: record.updatedAt,
      });
      return { status: 'ttl_expired', stage: 'expired', routeKind: null, queued: false };
    }

    const routes = await resolveCandidateRoutes({
      targetDeviceId: record.targetDeviceId,
      targetDaemonHostId: record.targetDaemonHostId,
      targetBaseUrl: record.targetBaseUrl,
      targetAuthToken: record.targetAuthToken,
    });
    if (routes.length === 0) {
      const queued = record.envelope.deliveryMode === 'durable_queue';
      record.status = 'peer_unreachable';
      record.stage = queued ? 'queued_local' : 'connect';
      record.routeKind = null;
      record.queued = queued;
      record.updatedAt = new Date().toISOString();
      persistOutbox();
      return { status: 'peer_unreachable', stage: record.stage, routeKind: null, queued };
    }

    let sawResultUnknown = false;
    for (const route of routes) {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 5_000);
      try {
        const res = await fetch(`${route.baseUrl}/v1/peer/deliver`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(route.authToken ? { Authorization: `Bearer ${route.authToken}` } : {}),
          },
          body: JSON.stringify({
            senderDeviceId: options.deviceId,
            senderDaemonHostId: options.daemonHostId,
            envelope: record.envelope,
          }),
          signal: controller.signal,
        });
        clearTimeout(timeout);
        if (res.status === 401 || res.status === 403) {
          record.status = 'auth_invalid';
          record.stage = 'auth';
          record.routeKind = route.routeKind;
          record.queued = false;
          record.updatedAt = new Date().toISOString();
          persistOutbox();
          return { status: 'auth_invalid', stage: 'auth', routeKind: route.routeKind, queued: false };
        }
        const data = (await res.json()) as {
          status?: PublicV1DeliveryStatus;
          queued?: boolean;
          stage?: string;
        };
        const status: PublicV1DeliveryStatus = data.status || (res.ok ? 'delivered' : 'peer_unreachable');
        const queued = Boolean(data.queued);
        record.status = status;
        record.stage = data.stage || (status === 'delivered' ? 'delivered' : queued ? 'queued_at_peer' : 'deliver');
        record.routeKind = route.routeKind;
        record.queued = false; // peer now owns durable queue if queued_at_peer
        record.updatedAt = new Date().toISOString();
        persistOutbox();
        return { status, stage: record.stage, routeKind: route.routeKind, queued };
      } catch (err) {
        clearTimeout(timeout);
        const msg = err instanceof Error ? err.message : String(err);
        if (err instanceof Error && err.name === 'AbortError') {
          sawResultUnknown = true;
        } else if (msg.includes('socket hang up') || msg.includes('ECONNRESET')) {
          sawResultUnknown = true;
        }
      }
    }

    if (sawResultUnknown) {
      const queued = record.envelope.deliveryMode === 'durable_queue';
      record.status = 'resultUnknown';
      record.stage = 'awaiting_ack';
      record.routeKind = null;
      record.queued = queued;
      record.updatedAt = new Date().toISOString();
      persistOutbox();
      return { status: 'resultUnknown', stage: 'awaiting_ack', routeKind: null, queued };
    }

    const queued = record.envelope.deliveryMode === 'durable_queue';
    record.status = 'peer_unreachable';
    record.stage = queued ? 'queued_local' : 'connect';
    record.routeKind = null;
    record.queued = queued;
    record.updatedAt = new Date().toISOString();
    persistOutbox();
    return { status: 'peer_unreachable', stage: record.stage, routeKind: null, queued };
  };

  const flushOutboxNow = async (): Promise<void> => {
    if (disposed) return;
    const nowMs = Date.now();
    for (const record of outboxById.values()) {
      if (!record.queued) continue;
      if (record.expiresAtMs && nowMs > record.expiresAtMs) {
        record.status = 'ttl_expired';
        record.stage = 'expired';
        record.queued = false;
        record.updatedAt = new Date(nowMs).toISOString();
        persistOutbox();
        emitToAppSubscribers(record.envelope.sourceAppId, 'ttl_expired', {
          messageId: record.messageId,
          targetDeviceId: record.targetDeviceId,
          targetAppId: record.envelope.targetAppId,
          expiredAt: record.updatedAt,
        });
        continue;
      }
      const res = await attemptDeliverToPeer(record);
      if (res.status === 'delivered') {
        emitToAppSubscribers(record.envelope.sourceAppId, 'delivery_status', {
          messageId: record.messageId,
          status: res.status,
          stage: res.stage,
          routeKind: res.routeKind,
        });
      }
    }
  };

  const sweepTimer = setInterval(() => {
    if (disposed) return;
    const nowMs = Date.now();
    let appChanged = false;
    for (const entry of appsByKey.values()) {
      if (entry.app.status !== 'offline' && nowMs > entry.expiresAtMs) {
        entry.app = {
          ...entry.app,
          status: 'offline',
          updatedAt: new Date(nowMs).toISOString(),
        };
        appChanged = true;
      }
    }
    if (appChanged) {
      options.onAppsChanged?.(getRegisteredApps());
    }
  }, options.sweepIntervalMs ?? 5_000);
  sweepTimer.unref?.();

  const outboxTimer = setInterval(() => {
    void flushOutboxNow();
  }, options.outboxRetryIntervalMs ?? 2_000);
  outboxTimer.unref?.();

  const requireAuth = (request: IncomingMessage, response: ServerResponse, url: URL): boolean => {
    if (!options.localToken) return true;
    const token = extractBearer(request, url);
    if (token !== options.localToken) {
      sendJson(response, 401, { ok: false, code: 'auth_invalid', message: 'invalid local bearer token' });
      return false;
    }
    return true;
  };

  const handleHttpRequest = async (
    request: IncomingMessage,
    response: ServerResponse,
    url: URL,
  ): Promise<boolean> => {
    if (!url.pathname.startsWith('/v1/')) {
      return false;
    }

    if (!requireAuth(request, response, url)) {
      return true;
    }

    if (request.method === 'GET' && url.pathname === '/v1/health') {
      sendJson(response, 200, {
        ok: true,
        protocolVersion: 1,
        deviceId: options.deviceId,
        daemonHostId: options.daemonHostId,
        appsCount: getRegisteredApps().filter((a) => a.status !== 'offline').length,
        loggedIn: Boolean(authState?.accessToken),
        updatedAt: new Date().toISOString(),
      });
      return true;
    }

    if (request.method === 'GET' && url.pathname === '/v1/auth/status') {
      sendJson(response, 200, {
        ok: true,
        loggedIn: Boolean(authState?.accessToken),
        user: authState?.user ?? null,
        relayBaseUrl: authState?.relayBaseUrl ?? options.defaultRelayBaseUrl ?? null,
        relayConnected: Boolean(authState?.relayConnected),
        expiresAt: authState?.expiresAt ?? null,
      });
      return true;
    }

    if (request.method === 'POST' && url.pathname === '/v1/auth/login') {
      try {
        const body = await readJsonBody<{
          relayBaseUrl?: string;
          username?: string;
          password?: string;
          appId?: string;
          clientName?: string;
        }>(request);
        const relayBaseUrl = normalizeBaseUrl(
          asTrimmedString(body.relayBaseUrl)
            || authState?.relayBaseUrl
            || options.defaultRelayBaseUrl
            || 'https://relay.codewhisper.cc:18443/relay',
        );
        const username = asTrimmedString(body.username);
        const password = typeof body.password === 'string' ? body.password : '';
        if (!username || !password) {
          sendJson(response, 400, { ok: false, code: 'invalid_frame', message: 'username and password are required' });
          return true;
        }
        const res = await fetch(`${relayBaseUrl}/api/auth/login`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            username,
            password,
            ...(body.appId ? { appId: body.appId } : {}),
            ...(body.clientName ? { clientName: body.clientName } : {}),
          }),
        });
        const data = (await res.json()) as {
          ok?: boolean;
          accessToken?: string;
          refreshToken?: string;
          expiresAt?: string;
          user?: { id: string; username: string };
          directory?: RelayAccountDirectory;
          message?: string;
        };
        if (!res.ok || !data.accessToken || !data.user) {
          sendJson(response, 401, {
            ok: false,
            code: 'auth_invalid',
            message: data.message || `relay login failed (${res.status})`,
          });
          return true;
        }
        authState = {
          relayBaseUrl,
          accessToken: data.accessToken,
          refreshToken: data.refreshToken,
          expiresAt: data.expiresAt,
          user: data.user,
          directory: data.directory ?? null,
          relayConnected: true,
          updatedAt: new Date().toISOString(),
        };
        persistAuth();
        sendJson(response, 200, {
          ok: true,
          loggedIn: true,
          user: authState.user,
          relayBaseUrl: authState.relayBaseUrl,
          expiresAt: authState.expiresAt ?? null,
        });
      } catch (error) {
        sendJson(response, 502, {
          ok: false,
          code: 'peer_unreachable',
          message: error instanceof Error ? error.message : String(error),
        });
      }
      return true;
    }

    if (request.method === 'POST' && url.pathname === '/v1/auth/logout') {
      if (authState?.accessToken) {
        try {
          await fetch(`${normalizeBaseUrl(authState.relayBaseUrl)}/api/auth/logout`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${authState.accessToken}` },
          });
        } catch {
          // best effort remote revoke
        }
      }
      authState = null;
      persistAuth();
      sendJson(response, 200, { ok: true, loggedIn: false });
      return true;
    }

    if (request.method === 'POST' && url.pathname === '/v1/apps/register') {
      try {
        const body = await readJsonBody<{
          appId?: string;
          instanceId?: string;
          version?: string;
          protocolVersion?: number;
          status?: RelayRegisteredAppStatus;
          capabilities?: string[];
          metadata?: Record<string, unknown>;
          leaseTtlMs?: number;
        }>(request);
        const appId = asTrimmedString(body.appId);
        const instanceId = asTrimmedString(body.instanceId) || `${appId}-${randomUUID().slice(0, 8)}`;
        if (!appId) {
          sendJson(response, 400, { ok: false, code: 'invalid_frame', message: 'appId is required' });
          return true;
        }
        const nowMs = Date.now();
        const leaseTtlMs = typeof body.leaseTtlMs === 'number' && body.leaseTtlMs > 0
          ? Math.floor(body.leaseTtlMs)
          : DEFAULT_LEASE_TTL_MS;
        const app: RelayRegisteredApp = {
          appId,
          instanceId,
          version: asTrimmedString(body.version) || '1.0.0',
          protocolVersion: typeof body.protocolVersion === 'number' && body.protocolVersion >= 1
            ? Math.floor(body.protocolVersion)
            : 1,
          status: body.status || 'online',
          capabilities: Array.isArray(body.capabilities)
            ? body.capabilities.map((c) => asTrimmedString(c)).filter(Boolean)
            : [],
          ...(body.metadata && typeof body.metadata === 'object' && !Array.isArray(body.metadata)
            ? { metadata: body.metadata }
            : {}),
          updatedAt: new Date(nowMs).toISOString(),
        };
        appsByKey.set(`${appId}:${instanceId}`, {
          app,
          leaseTtlMs,
          expiresAtMs: nowMs + leaseTtlMs,
        });
        options.onAppsChanged?.(getRegisteredApps());
        if (app.status !== 'offline') {
          flushQueuedInboxForApp(appId);
        }
        sendJson(response, 200, { ok: true, app, leaseTtlMs });
      } catch (error) {
        sendJson(response, 400, { ok: false, code: 'invalid_frame', message: error instanceof Error ? error.message : String(error) });
      }
      return true;
    }

    if (request.method === 'POST' && url.pathname === '/v1/apps/heartbeat') {
      try {
        const body = await readJsonBody<{
          appId?: string;
          instanceId?: string;
          status?: RelayRegisteredAppStatus;
          metadata?: Record<string, unknown>;
          leaseTtlMs?: number;
        }>(request);
        const appId = asTrimmedString(body.appId);
        const instanceId = asTrimmedString(body.instanceId);
        const entry = appsByKey.get(`${appId}:${instanceId}`);
        if (!entry) {
          sendJson(response, 404, { ok: false, code: 'not_found', message: 'registered app instance not found' });
          return true;
        }
        const nowMs = Date.now();
        const leaseTtlMs = typeof body.leaseTtlMs === 'number' && body.leaseTtlMs > 0
          ? Math.floor(body.leaseTtlMs)
          : entry.leaseTtlMs;
        entry.leaseTtlMs = leaseTtlMs;
        entry.expiresAtMs = nowMs + leaseTtlMs;
        entry.app = {
          ...entry.app,
          ...(body.status ? { status: body.status } : {}),
          ...(body.metadata && typeof body.metadata === 'object' && !Array.isArray(body.metadata)
            ? { metadata: body.metadata }
            : {}),
          updatedAt: new Date(nowMs).toISOString(),
        };
        options.onAppsChanged?.(getRegisteredApps());
        sendJson(response, 200, { ok: true, app: entry.app, leaseTtlMs });
      } catch (error) {
        sendJson(response, 400, { ok: false, code: 'invalid_frame', message: error instanceof Error ? error.message : String(error) });
      }
      return true;
    }

    if (request.method === 'DELETE' && url.pathname.startsWith('/v1/apps/')) {
      const rest = url.pathname.slice('/v1/apps/'.length).split('/').map(decodeURIComponent);
      if (rest.length === 2 && rest[0] && rest[1]) {
        const removed = appsByKey.delete(`${rest[0]}:${rest[1]}`);
        if (removed) {
          options.onAppsChanged?.(getRegisteredApps());
        }
        sendJson(response, 200, { ok: true, removed });
        return true;
      }
      sendJson(response, 400, { ok: false, code: 'invalid_frame', message: 'expected /v1/apps/{appId}/{instanceId}' });
      return true;
    }

    if (request.method === 'GET' && url.pathname === '/v1/directory') {
      const appId = asTrimmedString(url.searchParams.get('appId'));
      const directory = await buildMergedDirectory(appId || null);
      sendJson(response, 200, { ok: true, directory });
      return true;
    }

    if (request.method === 'POST' && url.pathname === '/v1/peer/deliver') {
      try {
        const body = await readJsonBody<{
          senderDeviceId?: string;
          senderDaemonHostId?: string;
          envelope?: Partial<PublicV1Envelope>;
        }>(request);
        const env = body.envelope;
        const messageId = asTrimmedString(env?.messageId) || `msg-${randomUUID()}`;
        const targetAppId = asTrimmedString(env?.targetAppId) || DEFAULT_APP_ID;
        const sourceAppId = asTrimmedString(env?.sourceAppId) || DEFAULT_APP_ID;
        const deliveryMode: AppMessageDeliveryMode =
          env?.deliveryMode === 'durable_queue' ? 'durable_queue' : 'fail_fast';
        const existing = inboxById.get(messageId);
        if (existing) {
          sendJson(response, 200, {
            ok: true,
            messageId,
            duplicate: true,
            status: existing.state === 'queued' ? 'target_app_offline' : 'delivered',
            queued: existing.state === 'queued',
            stage: existing.state === 'queued' ? 'queued_at_peer' : 'delivered',
          });
          return true;
        }
        const appOnline = hasOnlineApp(targetAppId);
        if (!appOnline && deliveryMode === 'fail_fast') {
          sendJson(response, 200, {
            ok: false,
            messageId,
            status: 'target_app_offline',
            queued: false,
            stage: 'deliver',
          });
          return true;
        }
        const nowMs = Date.now();
        const ttlMs = typeof env?.ttlMs === 'number' && env.ttlMs > 0 ? Math.floor(env.ttlMs) : undefined;
        const normalizedEnvelope: PublicV1Envelope = {
          messageId,
          sourceAppId,
          targetAppId,
          topic: asTrimmedString(env?.topic) || 'default',
          contentType: env?.contentType === 'text/plain' ? 'text/plain' : 'application/json',
          body: env?.body ?? null,
          ...(asTrimmedString(env?.correlationId) ? { correlationId: asTrimmedString(env?.correlationId) } : {}),
          deliveryMode,
          ...(ttlMs ? { ttlMs } : {}),
        };
        const record: PublicV1InboxRecord = {
          messageId,
          senderDeviceId: asTrimmedString(body.senderDeviceId) || 'unknown',
          senderDaemonHostId: asTrimmedString(body.senderDaemonHostId) || 'unknown',
          envelope: normalizedEnvelope,
          state: appOnline ? 'delivered' : 'queued',
          receivedAt: new Date(nowMs).toISOString(),
          ...(ttlMs ? { expiresAtMs: nowMs + ttlMs } : {}),
        };
        inboxById.set(messageId, record);
        persistInbox();
        if (appOnline) {
          emitToAppSubscribers(targetAppId, 'message', record);
          sendJson(response, 200, { ok: true, messageId, status: 'delivered', queued: false, stage: 'delivered' });
        } else {
          sendJson(response, 200, { ok: true, messageId, status: 'target_app_offline', queued: true, stage: 'queued_at_peer' });
        }
      } catch (error) {
        sendJson(response, 400, { ok: false, code: 'invalid_frame', message: error instanceof Error ? error.message : String(error) });
      }
      return true;
    }

    if (request.method === 'POST' && url.pathname === '/v1/messages/send') {
      try {
        const body = await readJsonBody<{
          targetDeviceId?: string;
          targetDaemonHostId?: string;
          targetBaseUrl?: string;
          targetAuthToken?: string;
          envelope?: Partial<PublicV1Envelope>;
        }>(request);
        const targetDeviceId = asTrimmedString(body.targetDeviceId);
        if (!targetDeviceId && !asTrimmedString(body.targetBaseUrl)) {
          sendJson(response, 400, { ok: false, code: 'invalid_frame', message: 'targetDeviceId is required' });
          return true;
        }
        const env = body.envelope || {};
        const messageId = asTrimmedString(env.messageId) || `msg-${randomUUID()}`;
        const nowMs = Date.now();
        const ttlMs = typeof env.ttlMs === 'number' && env.ttlMs > 0 ? Math.floor(env.ttlMs) : undefined;
        const normalizedEnvelope: PublicV1Envelope = {
          messageId,
          sourceAppId: asTrimmedString(env.sourceAppId) || DEFAULT_APP_ID,
          targetAppId: asTrimmedString(env.targetAppId) || DEFAULT_APP_ID,
          topic: asTrimmedString(env.topic) || 'default',
          contentType: env.contentType === 'text/plain' ? 'text/plain' : 'application/json',
          body: env.body ?? null,
          ...(asTrimmedString(env.correlationId) ? { correlationId: asTrimmedString(env.correlationId) } : {}),
          deliveryMode: env.deliveryMode === 'durable_queue' ? 'durable_queue' : 'fail_fast',
          ...(ttlMs ? { ttlMs } : {}),
        };
        const record: PublicV1OutboxRecord = outboxById.get(messageId) ?? {
          messageId,
          targetDeviceId: targetDeviceId || 'direct',
          ...(asTrimmedString(body.targetDaemonHostId) ? { targetDaemonHostId: asTrimmedString(body.targetDaemonHostId) } : {}),
          ...(asTrimmedString(body.targetBaseUrl) ? { targetBaseUrl: asTrimmedString(body.targetBaseUrl) } : {}),
          ...(asTrimmedString(body.targetAuthToken) ? { targetAuthToken: asTrimmedString(body.targetAuthToken) } : {}),
          envelope: normalizedEnvelope,
          status: 'peer_unreachable',
          stage: 'init',
          routeKind: null,
          queued: false,
          createdAtMs: nowMs,
          ...(ttlMs ? { expiresAtMs: nowMs + ttlMs } : {}),
          updatedAt: new Date(nowMs).toISOString(),
        };
        outboxById.set(messageId, record);
        const result = await attemptDeliverToPeer(record);
        sendJson(response, 200, {
          ok: result.status === 'delivered' || result.queued,
          messageId,
          status: result.status,
          stage: result.stage,
          routeKind: result.routeKind,
          queued: result.queued,
        });
      } catch (error) {
        sendJson(response, 400, { ok: false, code: 'invalid_frame', message: error instanceof Error ? error.message : String(error) });
      }
      return true;
    }

    if (request.method === 'GET' && url.pathname === '/v1/messages/stream') {
      const appId = asTrimmedString(url.searchParams.get('appId')) || DEFAULT_APP_ID;
      response.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
      });
      response.write(`event: link_state\ndata: ${JSON.stringify({ appId, connected: true, at: new Date().toISOString() })}\n\n`);
      let subs = sseSubscribers.get(appId);
      if (!subs) {
        subs = new Set();
        sseSubscribers.set(appId, subs);
      }
      subs.add(response);
      // Replay all unconsumed durable inbox messages strictly isolated to appId.
      const nowMs = Date.now();
      for (const rec of inboxById.values()) {
        if (rec.envelope.targetAppId !== appId || rec.state === 'consumed') {
          continue;
        }
        if (rec.expiresAtMs && nowMs > rec.expiresAtMs) {
          continue;
        }
        writeSseEvent(response, 'message', rec);
      }
      const keepalive = setInterval(() => {
        if (response.writableEnded || response.destroyed) {
          clearInterval(keepalive);
          return;
        }
        response.write(': keepalive\n\n');
      }, 15_000);
      keepalive.unref?.();
      request.on('close', () => {
        clearInterval(keepalive);
        sseSubscribers.get(appId)?.delete(response);
      });
      return true;
    }

    const msgMatch = url.pathname.match(/^\/v1\/messages\/([^/]+)\/(ack|consume|status)$/);
    if (msgMatch) {
      const messageId = decodeURIComponent(msgMatch[1]!);
      const action = msgMatch[2]!;
      if (action === 'status' && request.method === 'GET') {
        const outRec = outboxById.get(messageId);
        if (outRec) {
          sendJson(response, 200, {
            ok: true,
            messageId,
            direction: 'outbound',
            status: outRec.status,
            stage: outRec.stage,
            routeKind: outRec.routeKind,
            queued: outRec.queued,
            targetAppId: outRec.envelope.targetAppId,
            updatedAt: outRec.updatedAt,
          });
          return true;
        }
        const inRec = inboxById.get(messageId);
        if (inRec) {
          sendJson(response, 200, {
            ok: true,
            messageId,
            direction: 'inbound',
            status: inRec.state === 'queued' ? 'target_app_offline' : inRec.state,
            stage: inRec.state,
            targetAppId: inRec.envelope.targetAppId,
            receivedAt: inRec.receivedAt,
            ackedAt: inRec.ackedAt ?? null,
            consumedAt: inRec.consumedAt ?? null,
          });
          return true;
        }
        sendJson(response, 404, { ok: false, code: 'not_found', message: `message ${messageId} not found` });
        return true;
      }
      if ((action === 'ack' || action === 'consume') && request.method === 'POST') {
        const inRec = inboxById.get(messageId);
        if (!inRec) {
          sendJson(response, 404, { ok: false, code: 'not_found', message: `message ${messageId} not found` });
          return true;
        }
        const nowIso = new Date().toISOString();
        if (action === 'ack') {
          if (inRec.state === 'queued') {
            inRec.state = 'delivered';
          }
          inRec.ackedAt = inRec.ackedAt || nowIso;
        } else {
          inRec.state = 'consumed';
          inRec.ackedAt = inRec.ackedAt || nowIso;
          inRec.consumedAt = nowIso;
        }
        persistInbox();
        sendJson(response, 200, {
          ok: true,
          messageId,
          state: inRec.state,
          ackedAt: inRec.ackedAt ?? null,
          consumedAt: inRec.consumedAt ?? null,
        });
        return true;
      }
    }

    sendJson(response, 404, { ok: false, code: 'not_found', message: `unknown /v1 endpoint: ${url.pathname}` });
    return true;
  };

  return {
    handleHttpRequest,
    getRegisteredApps,
    getRuntimeDescriptor: buildRuntimeDescriptor,
    flushOutboxNow,
    dispose() {
      disposed = true;
      clearInterval(sweepTimer);
      clearInterval(outboxTimer);
      for (const subs of sseSubscribers.values()) {
        for (const res of subs) {
          try {
            res.end();
          } catch {
            // ignore
          }
        }
      }
      sseSubscribers.clear();
      try {
        rmSync(runtimeFilePath, { force: true });
      } catch {
        // ignore
      }
    },
  };
}
