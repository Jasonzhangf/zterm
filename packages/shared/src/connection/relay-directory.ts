export interface RelayPresence {
  connected: boolean;
  lastSeenAt: string;
}

export type RelayEndpointCandidateKind =
  | 'lan'
  | 'rtc-direct'
  | 'tailscale'
  | 'ipv6'
  | 'ipv4'
  | 'relay-rtc';

export interface RelayEndpointCandidate {
  id: string;
  kind: RelayEndpointCandidateKind;
  host?: string;
  port?: number;
  wsUrl?: string;
  relayHostId?: string;
  authToken?: string;
  authRequired: boolean;
  lastSeenAt: string;
}

export interface RelayTmuxSessionSnapshot {
  name: string;
  backend?: import('./protocol').TerminalBackendKind;
  stableId?: string;
  cwd?: string;
  title?: string;
  /**
   * Read-only Collab projection published by the daemon. The client treats
   * absence as unclassified and never infers a role from the session name.
   */
  collab?: {
    role: 'ceo' | 'master' | 'worker';
    displayName: string;
    agentState?: string;
  };
  updatedAt: string;
}

export type RelayRegisteredAppStatus = 'online' | 'busy' | 'degraded' | 'offline';

export interface RelayRegisteredApp {
  appId: string;
  instanceId: string;
  version: string;
  protocolVersion: number;
  status: RelayRegisteredAppStatus;
  capabilities: string[];
  metadata?: Record<string, unknown>;
  updatedAt: string;
}

export interface RelayDirectoryDaemon {
  hostId: string;
  version: string;
  presence: RelayPresence;
  endpoints: RelayEndpointCandidate[];
  sessions: RelayTmuxSessionSnapshot[];
  apps?: RelayRegisteredApp[];
  lastPublishedAt: string;
}

export interface RelayDirectoryDevice {
  deviceId: string;
  deviceName: string;
  platform: string;
  appVersion: string;
  client: RelayPresence;
  daemon: RelayDirectoryDaemon | null;
}

export interface RelayAccountDirectory {
  schemaVersion: 1;
  user: {
    id: string;
    username: string;
  };
  devices: RelayDirectoryDevice[];
  updatedAt: string;
}

export interface RelayDirectoryUpdatePayload {
  endpoints?: RelayEndpointCandidate[];
  sessions?: RelayTmuxSessionSnapshot[];
  apps?: RelayRegisteredApp[];
  publishedAt?: string;
}

const RELAY_ENDPOINT_KINDS = new Set<RelayEndpointCandidateKind>([
  'lan',
  'rtc-direct',
  'tailscale',
  'ipv6',
  'ipv4',
  'relay-rtc',
]);

function requireControlObject(value: unknown, label: string) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${label} must be an object`);
  }
  return value as Record<string, unknown>;
}

function rejectUnknownFields(
  object: Record<string, unknown>,
  allowed: ReadonlySet<string>,
  label: string,
) {
  for (const key of Object.keys(object)) {
    if (!allowed.has(key)) {
      throw new Error(`unknown ${label ? `${label} ` : ''}control field: ${key}`);
    }
  }
}

function validateEndpointCandidate(value: unknown) {
  const endpoint = requireControlObject(value, 'endpoint candidate');
  rejectUnknownFields(
    endpoint,
    new Set(['id', 'kind', 'host', 'port', 'wsUrl', 'relayHostId', 'authToken', 'authRequired', 'lastSeenAt']),
    'endpoint',
  );
  if (typeof endpoint.id !== 'string' || !endpoint.id.trim()) {
    throw new Error('endpoint candidate id is required');
  }
  if (typeof endpoint.kind !== 'string' || !RELAY_ENDPOINT_KINDS.has(endpoint.kind as RelayEndpointCandidateKind)) {
    throw new Error(`unsupported endpoint candidate kind: ${String(endpoint.kind || '')}`);
  }
  if (typeof endpoint.authRequired !== 'boolean') {
    throw new Error('endpoint candidate authRequired must be boolean');
  }
  if (typeof endpoint.lastSeenAt !== 'string' || !endpoint.lastSeenAt.trim()) {
    throw new Error('endpoint candidate lastSeenAt is required');
  }
  for (const field of ['host', 'wsUrl', 'relayHostId', 'authToken'] as const) {
    if (endpoint[field] !== undefined && typeof endpoint[field] !== 'string') {
      throw new Error(`endpoint candidate ${field} must be string`);
    }
  }
  if (
    endpoint.port !== undefined
    && (typeof endpoint.port !== 'number'
      || !Number.isInteger(endpoint.port)
      || endpoint.port < 1
      || endpoint.port > 65_535)
  ) {
    throw new Error('endpoint candidate port is invalid');
  }
}

function validateSessionCollab(value: unknown) {
  const collab = requireControlObject(value, 'session collab');
  rejectUnknownFields(collab, new Set(['role', 'displayName', 'agentState']), 'session collab');
  if (collab.role !== 'ceo' && collab.role !== 'master' && collab.role !== 'worker') {
    throw new Error(`unsupported session collab role: ${String(collab.role || '')}`);
  }
  if (typeof collab.displayName !== 'string' || !collab.displayName.trim()) {
    throw new Error('session collab displayName is required');
  }
  if (collab.agentState !== undefined && typeof collab.agentState !== 'string') {
    throw new Error('session collab agentState must be string');
  }
}

function validateSessionSnapshot(value: unknown) {
  const session = requireControlObject(value, 'session snapshot');
  rejectUnknownFields(session, new Set(['name', 'cwd', 'title', 'collab', 'updatedAt']), 'session');
  if (typeof session.name !== 'string' || !session.name.trim()) {
    throw new Error('session snapshot name is required');
  }
  if (typeof session.updatedAt !== 'string' || !session.updatedAt.trim()) {
    throw new Error('session snapshot updatedAt is required');
  }
  for (const field of ['cwd', 'title'] as const) {
    if (session[field] !== undefined && typeof session[field] !== 'string') {
      throw new Error(`session snapshot ${field} must be string`);
    }
  }
  if (session.collab !== undefined) {
    validateSessionCollab(session.collab);
  }
}

const RELAY_REGISTERED_APP_STATUSES = new Set<RelayRegisteredAppStatus>([
  'online',
  'busy',
  'degraded',
  'offline',
]);

function validateRegisteredApp(value: unknown) {
  const app = requireControlObject(value, 'registered app');
  rejectUnknownFields(
    app,
    new Set(['appId', 'instanceId', 'version', 'protocolVersion', 'status', 'capabilities', 'metadata', 'updatedAt']),
    'registered app',
  );
  if (typeof app.appId !== 'string' || !app.appId.trim()) {
    throw new Error('registered app appId is required');
  }
  if (typeof app.instanceId !== 'string' || !app.instanceId.trim()) {
    throw new Error('registered app instanceId is required');
  }
  if (typeof app.version !== 'string' || !app.version.trim()) {
    throw new Error('registered app version is required');
  }
  if (
    typeof app.protocolVersion !== 'number'
    || !Number.isInteger(app.protocolVersion)
    || app.protocolVersion < 1
  ) {
    throw new Error('registered app protocolVersion must be a positive integer');
  }
  if (
    typeof app.status !== 'string'
    || !RELAY_REGISTERED_APP_STATUSES.has(app.status as RelayRegisteredAppStatus)
  ) {
    throw new Error(`unsupported registered app status: ${String(app.status || '')}`);
  }
  if (!Array.isArray(app.capabilities) || !app.capabilities.every((c) => typeof c === 'string')) {
    throw new Error('registered app capabilities must be a string array');
  }
  if (
    app.metadata !== undefined
    && (app.metadata === null || typeof app.metadata !== 'object' || Array.isArray(app.metadata))
  ) {
    throw new Error('registered app metadata must be an object');
  }
  if (typeof app.updatedAt !== 'string' || !app.updatedAt.trim()) {
    throw new Error('registered app updatedAt is required');
  }
}

export function validateRelayDirectoryUpdatePayload(
  value: unknown,
): value is RelayDirectoryUpdatePayload {
  const payload = requireControlObject(value, 'relay directory update');
  rejectUnknownFields(payload, new Set(['endpoints', 'sessions', 'apps', 'publishedAt']), '');
  if (payload.endpoints !== undefined) {
    if (!Array.isArray(payload.endpoints)) {
      throw new Error('relay directory endpoints must be an array');
    }
    payload.endpoints.forEach(validateEndpointCandidate);
  }
  if (payload.sessions !== undefined) {
    if (!Array.isArray(payload.sessions)) {
      throw new Error('relay directory sessions must be an array');
    }
    payload.sessions.forEach(validateSessionSnapshot);
  }
  if (payload.apps !== undefined) {
    if (!Array.isArray(payload.apps)) {
      throw new Error('relay directory apps must be an array');
    }
    payload.apps.forEach(validateRegisteredApp);
  }
  if (payload.publishedAt !== undefined && (typeof payload.publishedAt !== 'string' || !payload.publishedAt.trim())) {
    throw new Error('relay directory publishedAt must be a non-empty string');
  }
  return true;
}

function asString(value: unknown) {
  return typeof value === 'string' ? value.trim() : '';
}

function asBoolean(value: unknown, fallback = false) {
  return typeof value === 'boolean' ? value : fallback;
}

function asPositiveInteger(value: unknown) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? Math.floor(value)
    : undefined;
}

export function normalizeRelayEndpointCandidates(input: unknown, now: string): RelayEndpointCandidate[] {
  if (!Array.isArray(input)) {
    return [];
  }
  const seen = new Set<string>();
  const endpoints: RelayEndpointCandidate[] = [];
  for (const item of input) {
    if (!item || typeof item !== 'object') {
      continue;
    }
    const candidate = item as Partial<RelayEndpointCandidate>;
    if (
      candidate.kind !== 'lan'
      && candidate.kind !== 'rtc-direct'
      && candidate.kind !== 'tailscale'
      && candidate.kind !== 'ipv6'
      && candidate.kind !== 'ipv4'
      && candidate.kind !== 'relay-rtc'
    ) {
      continue;
    }
    const id = asString(candidate.id) || `${candidate.kind}:${asString(candidate.host) || asString(candidate.wsUrl) || asString(candidate.relayHostId)}`;
    if (!id || seen.has(id)) {
      continue;
    }
    seen.add(id);
    endpoints.push({
      id,
      kind: candidate.kind,
      ...(asString(candidate.host) ? { host: asString(candidate.host) } : {}),
      ...(asPositiveInteger(candidate.port) ? { port: asPositiveInteger(candidate.port) } : {}),
      ...(asString(candidate.wsUrl) ? { wsUrl: asString(candidate.wsUrl) } : {}),
      ...(asString(candidate.relayHostId) ? { relayHostId: asString(candidate.relayHostId) } : {}),
      ...(asString(candidate.authToken) ? { authToken: asString(candidate.authToken) } : {}),
      authRequired: asBoolean(candidate.authRequired, true),
      lastSeenAt: asString(candidate.lastSeenAt) || now,
    });
  }
  return endpoints;
}

export function normalizeRelayTmuxSessionSnapshots(input: unknown, now: string): RelayTmuxSessionSnapshot[] {
  if (!Array.isArray(input)) {
    return [];
  }
  const seen = new Set<string>();
  const sessions: RelayTmuxSessionSnapshot[] = [];
  for (const item of input) {
    if (!item || typeof item !== 'object') {
      continue;
    }
    const candidate = item as Partial<RelayTmuxSessionSnapshot>;
    const name = asString(candidate.name);
    if (!name || seen.has(name)) {
      continue;
    }
    seen.add(name);
    sessions.push({
      name,
      ...(asString(candidate.cwd) ? { cwd: asString(candidate.cwd) } : {}),
      ...(asString(candidate.title) ? { title: asString(candidate.title) } : {}),
      ...(candidate.collab && typeof candidate.collab === 'object'
        && (candidate.collab.role === 'ceo' || candidate.collab.role === 'master' || candidate.collab.role === 'worker')
        && asString(candidate.collab.displayName)
        ? {
            collab: {
              role: candidate.collab.role,
              displayName: asString(candidate.collab.displayName),
              ...(asString(candidate.collab.agentState)
                ? { agentState: asString(candidate.collab.agentState) }
                : {}),
            },
          }
        : {}),
      updatedAt: asString(candidate.updatedAt) || now,
    });
  }
  return sessions;
}

export function normalizeRelayRegisteredApps(input: unknown, now: string): RelayRegisteredApp[] {
  if (!Array.isArray(input)) {
    return [];
  }
  const seen = new Set<string>();
  const apps: RelayRegisteredApp[] = [];
  for (const item of input) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      continue;
    }
    const candidate = item as Partial<RelayRegisteredApp>;
    const appId = asString(candidate.appId);
    const instanceId = asString(candidate.instanceId);
    if (!appId || !instanceId) {
      continue;
    }
    const key = `${appId}:${instanceId}`;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    const status: RelayRegisteredAppStatus =
      candidate.status && RELAY_REGISTERED_APP_STATUSES.has(candidate.status)
        ? candidate.status
        : 'online';
    const capabilities = Array.isArray(candidate.capabilities)
      ? [...new Set(candidate.capabilities.map((c) => asString(c)).filter(Boolean))]
      : [];
    apps.push({
      appId,
      instanceId,
      version: asString(candidate.version) || '0.0.0',
      protocolVersion: asPositiveInteger(candidate.protocolVersion) ?? 1,
      status,
      capabilities,
      ...(candidate.metadata && typeof candidate.metadata === 'object' && !Array.isArray(candidate.metadata)
        ? { metadata: { ...candidate.metadata } }
        : {}),
      updatedAt: asString(candidate.updatedAt) || now,
    });
  }
  return apps;
}

export function filterRelayDirectoryByAppId(
  directory: RelayAccountDirectory,
  appId?: string | null,
): RelayAccountDirectory {
  const normalizedAppId = asString(appId);
  if (!normalizedAppId) {
    return directory;
  }
  const filteredDevices = directory.devices
    .map<RelayDirectoryDevice | null>((device) => {
      if (!device.daemon) {
        return null;
      }
      const matchingApps = (device.daemon.apps ?? []).filter((app) => app.appId === normalizedAppId);
      if (matchingApps.length === 0) {
        return null;
      }
      return {
        ...device,
        daemon: {
          ...device.daemon,
          apps: matchingApps,
        },
      };
    })
    .filter((device): device is RelayDirectoryDevice => device !== null);
  return {
    ...directory,
    devices: filteredDevices,
  };
}
