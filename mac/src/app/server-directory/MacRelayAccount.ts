import {
  DEFAULT_RELAY_BASE_URL,
  type EditableHost,
  type RelayAccountDirectory,
  type RelayDirectoryDevice,
} from '@zterm/shared';

type RelayDirectoryEndpoint = NonNullable<RelayDirectoryDevice['daemon']>['endpoints'][number];

export const DEFAULT_MAC_RELAY_BASE_URL = DEFAULT_RELAY_BASE_URL;
const STORAGE_KEY = 'zterm:mac:relay-account:v1';

export interface MacRelayAccountState {
  relayBaseUrl: string;
  username: string;
  accessToken: string;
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
      username: parsed.username,
      accessToken: parsed.accessToken,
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
    user?: { username?: string };
    directory?: RelayAccountDirectory;
    message?: string;
  };
  if (!response.ok || !payload.accessToken) {
    throw new Error(payload.message || `Relay ${options.mode === 'register' ? 'register' : 'login'} failed (${response.status})`);
  }
  const next: MacRelayAccountState = {
    relayBaseUrl,
    username: payload.user?.username || options.username.trim(),
    accessToken: payload.accessToken,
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
    user?: { username?: string };
    directory?: RelayAccountDirectory;
    message?: string;
  };
  if (!response.ok) {
    throw new Error(payload.message || `Relay refresh failed (${response.status})`);
  }
  const next: MacRelayAccountState = {
    ...account,
    accessToken: payload.accessToken || account.accessToken,
    username: payload.user?.username || account.username,
    directory: payload.directory ?? account.directory,
    updatedAt: Date.now(),
  };
  writeMacRelayAccount(next);
  return next;
}

function pickPreferredEndpoint(endpoints: RelayDirectoryEndpoint[]): RelayDirectoryEndpoint | null {
  const order = ['tailscale', 'lan', 'direct', 'relay-rtc'];
  for (const kind of order) {
    const match = endpoints.find((e) => e.kind === kind && e.host && e.port);
    if (match) return match;
  }
  return endpoints.find((e) => e.host && e.port) ?? null;
}

export function projectRelayDirectoryToHosts(
  directory: RelayAccountDirectory | null | undefined,
): Array<EditableHost & { relayDeviceId?: string; relayDeviceName?: string; relayHostId?: string; daemonHostId?: string }> {
  if (!directory || !Array.isArray(directory.devices)) {
    return [];
  }
  const results: Array<EditableHost & { relayDeviceId?: string; relayDeviceName?: string; relayHostId?: string; daemonHostId?: string }> = [];
  for (const device of directory.devices as RelayDirectoryDevice[]) {
    const daemon = device.daemon;
    if (!daemon || !Array.isArray(daemon.endpoints) || daemon.endpoints.length === 0) {
      continue;
    }
    const endpoint = pickPreferredEndpoint(daemon.endpoints);
    if (!endpoint?.host || !endpoint.port) {
      continue;
    }
    const defaultSession = daemon.sessions.find((s) => s.name)?.name || 'main';
    const isOnline = daemon.presence?.connected !== false;
    const isLite = (device.appVersion || '').trim().toLowerCase().startsWith('lite-')
      || (device.platform || '').trim().toLowerCase().includes('openwrt');
    results.push({
      name: device.deviceName || daemon.hostId,
      bridgeHost: endpoint.host,
      bridgePort: endpoint.port,
      sessionName: defaultSession,
      authToken: endpoint.authToken || '',
      authType: 'password',
      pinned: false,
      relayDeviceId: device.deviceId,
      relayHostId: daemon.hostId,
      daemonHostId: daemon.hostId,
      hostPlatform: device.platform,
      hostAppVersion: device.appVersion,
      tags: ['relay', isOnline ? 'online' : 'offline', ...(isLite ? ['lite'] : [])],
    });
  }
  return results;
}
