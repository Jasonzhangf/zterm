import {
  DEFAULT_BRIDGE_PORT,
  DEFAULT_RELAY_BASE_URL,
  type EditableHost,
  type RelayAccountDirectory,
  type RelayDirectoryDevice,
  type RelayEndpointCandidate,
} from '@zterm/shared';
import type { TraversalSettingsSource } from '@zterm/shared/connection/traversal';

type RelayDirectoryEndpoint = NonNullable<RelayDirectoryDevice['daemon']>['endpoints'][number];

export const DEFAULT_MAC_RELAY_BASE_URL = DEFAULT_RELAY_BASE_URL;
const STORAGE_KEY = 'zterm:mac:relay-account:v1';

export interface MacRelayAccountState {
  relayBaseUrl: string;
  signalBaseUrl?: string;
  userId?: string;
  username: string;
  accessToken: string;
  wsDevicesUrl?: string;
  wsHostUrl?: string;
  wsClientUrl?: string;
  turnUrl?: string;
  turnUsername?: string;
  turnCredential?: string;
  directory: RelayAccountDirectory | null;
  updatedAt: number;
}

export function normalizeRelayBaseUrl(raw?: string): string {
  const trimmed = (raw || '').trim() || DEFAULT_MAC_RELAY_BASE_URL;
  return trimmed.endsWith('/') ? trimmed : `${trimmed}/`;
}

function buildApiUrl(baseUrl: string, path: string): string {
  const cleanPath = path.replace(/^\/+/, '');
  return new URL(cleanPath, normalizeRelayBaseUrl(baseUrl)).toString();
}

export function readMacRelayAccount(): MacRelayAccountState | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<MacRelayAccountState>;
    if (!parsed.accessToken || !parsed.username) return null;
    return {
      relayBaseUrl: normalizeRelayBaseUrl(parsed.relayBaseUrl),
      signalBaseUrl: parsed.signalBaseUrl,
      userId: parsed.userId,
      username: parsed.username,
      accessToken: parsed.accessToken,
      wsDevicesUrl: parsed.wsDevicesUrl,
      wsHostUrl: parsed.wsHostUrl,
      wsClientUrl: parsed.wsClientUrl,
      turnUrl: parsed.turnUrl,
      turnUsername: parsed.turnUsername,
      turnCredential: parsed.turnCredential,
      directory: parsed.directory ?? null,
      updatedAt: Number(parsed.updatedAt) || Date.now(),
    };
  } catch {
    return null;
  }
}

export function writeMacRelayAccount(state: MacRelayAccountState | null): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    if (!state) {
      window.localStorage.removeItem(STORAGE_KEY);
      return;
    }
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // ignore storage errors
  }
}

export async function loginMacRelayAccount(options: {
  relayBaseUrl?: string;
  username: string;
  password: string;
  mode?: 'login' | 'register';
}): Promise<MacRelayAccountState> {
  const relayBaseUrl = normalizeRelayBaseUrl(options.relayBaseUrl);
  const endpointPath = options.mode === 'register' ? 'api/auth/register' : 'api/auth/login';
  const response = await fetch(buildApiUrl(relayBaseUrl, endpointPath), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      username: options.username.trim(),
      password: options.password,
    }),
  });
  const payload = (await response.json()) as {
    ok?: boolean;
    accessToken?: string;
    user?: { id?: string; username?: string };
    directory?: RelayAccountDirectory;
    signalBaseUrl?: string;
    turn?: { url?: string; username?: string; credential?: string } | null;
    ws?: { devices?: string; host?: string; client?: string } | null;
    message?: string;
  };
  if (!response.ok || !payload.accessToken) {
    throw new Error(payload.message || `Relay ${options.mode === 'register' ? 'register' : 'login'} failed (${response.status})`);
  }
  const next: MacRelayAccountState = {
    relayBaseUrl,
    signalBaseUrl: payload.signalBaseUrl,
    userId: payload.user?.id,
    username: payload.user?.username || options.username.trim(),
    accessToken: payload.accessToken,
    wsDevicesUrl: payload.ws?.devices,
    wsHostUrl: payload.ws?.host,
    wsClientUrl: payload.ws?.client,
    turnUrl: payload.turn?.url,
    turnUsername: payload.turn?.username,
    turnCredential: payload.turn?.credential,
    directory: payload.directory ?? null,
    updatedAt: Date.now(),
  };
  writeMacRelayAccount(next);
  return next;
}

export async function refreshMacRelayAccount(
  account: MacRelayAccountState,
): Promise<MacRelayAccountState> {
  const response = await fetch(buildApiUrl(account.relayBaseUrl, 'api/auth/me'), {
    headers: {
      authorization: `Bearer ${account.accessToken}`,
    },
  });
  const payload = (await response.json()) as {
    accessToken?: string;
    user?: { id?: string; username?: string };
    directory?: RelayAccountDirectory;
    signalBaseUrl?: string;
    turn?: { url?: string; username?: string; credential?: string } | null;
    ws?: { devices?: string; host?: string; client?: string } | null;
    message?: string;
  };
  if (!response.ok) {
    throw new Error(payload.message || `Relay refresh failed (${response.status})`);
  }
  const next: MacRelayAccountState = {
    ...account,
    signalBaseUrl: payload.signalBaseUrl || account.signalBaseUrl,
    userId: payload.user?.id || account.userId,
    accessToken: payload.accessToken || account.accessToken,
    username: payload.user?.username || account.username,
    wsDevicesUrl: payload.ws?.devices || account.wsDevicesUrl,
    wsHostUrl: payload.ws?.host || account.wsHostUrl,
    wsClientUrl: payload.ws?.client || account.wsClientUrl,
    turnUrl: payload.turn?.url || account.turnUrl,
    turnUsername: payload.turn?.username || account.turnUsername,
    turnCredential: payload.turn?.credential || account.turnCredential,
    directory: payload.directory ?? account.directory,
    updatedAt: Date.now(),
  };
  writeMacRelayAccount(next);
  return next;
}

export function buildMacTraversalSettingsFromRelayAccount(
  account: MacRelayAccountState | null,
): TraversalSettingsSource | null {
  if (!account || !account.accessToken) {
    return null;
  }
  const relayBaseUrl = normalizeRelayBaseUrl(account.relayBaseUrl);
  const wsClientUrl = account.wsClientUrl
    || buildApiUrl(relayBaseUrl, 'ws/client').replace(/^http:/, 'ws:').replace(/^https:/, 'wss:');
  const wsHostUrl = account.wsHostUrl
    || buildApiUrl(relayBaseUrl, 'ws/host').replace(/^http:/, 'ws:').replace(/^https:/, 'wss:');
  const wsDevicesUrl = account.wsDevicesUrl
    || buildApiUrl(relayBaseUrl, 'ws/devices').replace(/^http:/, 'ws:').replace(/^https:/, 'wss:');
  return {
    signalUrl: account.signalBaseUrl || wsClientUrl,
    turnServerUrl: account.turnUrl || '',
    turnUsername: account.turnUsername || '',
    turnCredential: account.turnCredential || '',
    transportMode: 'auto',
    traversalRelay: {
      relayBaseUrl,
      accessToken: account.accessToken,
      userId: account.userId || '',
      username: account.username,
      deviceId: 'zterm-mac-client',
      deviceName: 'ZTerm Mac',
      platform: 'macos',
      wsDevicesUrl,
      wsHostUrl,
      wsClientUrl,
      turnUrl: account.turnUrl || '',
      turnUsername: account.turnUsername || '',
      turnCredential: account.turnCredential || '',
      updatedAt: account.updatedAt,
    },
  };
}

function pickPreferredEndpoint(endpoints: RelayDirectoryEndpoint[]): RelayDirectoryEndpoint | null {
  const order = ['lan', 'tailscale', 'direct', 'relay-rtc'];
  for (const kind of order) {
    const match = endpoints.find((e) => e.kind === kind && ((e.host && e.port) || e.relayHostId));
    if (match) return match;
  }
  return endpoints.find((e) => (e.host && e.port) || e.relayHostId) ?? null;
}

export function projectRelayDirectoryToHosts(
  directory: RelayAccountDirectory | null | undefined,
): Array<EditableHost & {
  relayDeviceId?: string;
  relayDeviceName?: string;
  relayHostId?: string;
  daemonHostId?: string;
  relayEndpointCandidates?: RelayEndpointCandidate[];
}> {
  if (!directory || !Array.isArray(directory.devices)) {
    return [];
  }
  const results: Array<EditableHost & {
    relayDeviceId?: string;
    relayDeviceName?: string;
    relayHostId?: string;
    daemonHostId?: string;
    relayEndpointCandidates?: RelayEndpointCandidate[];
  }> = [];
  for (const device of directory.devices as RelayDirectoryDevice[]) {
    const daemon = device.daemon;
    if (!daemon || !Array.isArray(daemon.endpoints) || daemon.endpoints.length === 0) {
      continue;
    }
    const endpoint = pickPreferredEndpoint(daemon.endpoints);
    if (!endpoint) {
      continue;
    }
    const defaultSession = daemon.sessions.find((s) => s.name)?.name || 'main';
    const isOnline = daemon.presence?.connected !== false;
    const isLite = (device.appVersion || '').trim().toLowerCase().startsWith('lite-')
      || (device.platform || '').trim().toLowerCase().includes('openwrt');
    const authToken = endpoint.authToken
      || daemon.endpoints.find((candidate) => candidate.authToken)?.authToken
      || '';
    const tailscaleHost = daemon.endpoints.find((candidate) => candidate.kind === 'tailscale' && candidate.host)?.host || undefined;
    results.push({
      name: device.deviceName || daemon.hostId,
      bridgeHost: endpoint.host || '',
      bridgePort: endpoint.port || DEFAULT_BRIDGE_PORT,
      sessionName: defaultSession,
      authToken,
      authType: 'password',
      pinned: false,
      transportMode: 'auto',
      relayDeviceId: device.deviceId,
      relayHostId: daemon.hostId,
      daemonHostId: daemon.hostId,
      tailscaleHost,
      relayEndpointCandidates: daemon.endpoints,
      hostPlatform: device.platform,
      hostAppVersion: device.appVersion,
      tags: ['relay', isOnline ? 'online' : 'offline', ...(isLite ? ['lite'] : [])],
    });
  }
  return results;
}
