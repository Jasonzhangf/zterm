// @policy-table
import {
  createStorageSchemaTable,
  DEFAULT_BRIDGE_PORT,
  DEFAULT_RELAY_BASE_URL,
  extractHostStreamControlFromRelayApps,
  type EditableHost,
  type RelayAccountDirectory,
  type RelayDirectoryDevice,
  type RelayEndpointCandidate,
} from '@zterm/shared';
import type { TraversalSettingsSource } from '@zterm/shared/connection/traversal';

type RelayDirectoryEndpoint = NonNullable<RelayDirectoryDevice['daemon']>['endpoints'][number];

export const DEFAULT_MAC_RELAY_BASE_URL = DEFAULT_RELAY_BASE_URL;
const STORAGE_KEY = 'zterm:mac:relay-account:v1';

export const PREFERRED_RELAY_ENDPOINT_ORDER = ['lan', 'tailscale', 'direct', 'relay-rtc'] as const;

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
  return new URL(path.replace(/^\/+/, ''), normalizeRelayBaseUrl(baseUrl)).toString();
}

function buildWsApiUrl(baseUrl: string, path: string): string {
  return buildApiUrl(baseUrl, path).replace(/^http:/, 'ws:').replace(/^https:/, 'wss:');
}

export const MAC_RELAY_ACCOUNT_STORAGE_TABLE = createStorageSchemaTable({
  account: {
    kind: 'custom',
    key: STORAGE_KEY,
    fallback: null as MacRelayAccountState | null,
    parse: (raw): MacRelayAccountState | null => {
return (!raw) ? (() => { return null; })() : (() => {
const parsed = JSON.parse(raw) as Partial<MacRelayAccountState>;
return (!parsed.accessToken || !parsed.username) ? (() => { return null; })() : (() => {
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
})();
})();
},
    serialize: (state: MacRelayAccountState | null) => (state ? JSON.stringify(state) : null),
  },
});

export function readMacRelayAccount(): MacRelayAccountState | null {
  return MAC_RELAY_ACCOUNT_STORAGE_TABLE.account.read();
}

export function writeMacRelayAccount(state: MacRelayAccountState | null): void {
  MAC_RELAY_ACCOUNT_STORAGE_TABLE.account.write(state);
}

export interface GlobalNetworkPriorityPolicy {
  schemaVersion: 1;
  primaryNetwork: 'lan' | 'wan';
  updatedAtMs: number;
  updatedByDeviceId?: string;
}

export async function fetchGlobalNetworkPolicy(
  account: Pick<MacRelayAccountState, 'relayBaseUrl' | 'accessToken'>,
): Promise<GlobalNetworkPriorityPolicy | null> {
const response = await fetch(buildApiUrl(account.relayBaseUrl, 'api/network/policy'), {
    headers: { authorization: `Bearer ${account.accessToken}` },
  });
return (!response.ok) ? (() => {
    throw new Error(`fetchGlobalNetworkPolicy failed (${response.status})`);
  })() : (async () => {
const body = (await response.json()) as { ok?: boolean; policy?: GlobalNetworkPriorityPolicy | null };
const p = body.policy;
return (!p || (p.primaryNetwork !== 'lan' && p.primaryNetwork !== 'wan')) ? (() => {
    return null;
  })() : (async () => {
return {
    schemaVersion: 1,
    primaryNetwork: p.primaryNetwork,
    updatedAtMs: Number(p.updatedAtMs) || 0,
    ...(p.updatedByDeviceId ? { updatedByDeviceId: p.updatedByDeviceId } : {}),
  };
})();
})();
}

export async function updateGlobalNetworkPolicy(
  account: Pick<MacRelayAccountState, 'relayBaseUrl' | 'accessToken'>,
  primaryNetwork: 'lan' | 'wan',
  updatedAtMs: number,
  updatedByDeviceId = 'zterm-mac-client',
): Promise<GlobalNetworkPriorityPolicy> {
const response = await fetch(buildApiUrl(account.relayBaseUrl, 'api/network/policy'), {
    method: 'PUT',
    headers: {
      authorization: `Bearer ${account.accessToken}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      primaryNetwork,
      updatedAtMs,
      updatedByDeviceId,
    }),
  });
return (!response.ok) ? (() => {
    throw new Error(`updateGlobalNetworkPolicy failed (${response.status})`);
  })() : (async () => {
const body = (await response.json()) as { ok?: boolean; policy?: GlobalNetworkPriorityPolicy };
const p = body.policy;
return (!p || (p.primaryNetwork !== 'lan' && p.primaryNetwork !== 'wan')) ? (() => {
    return { schemaVersion: 1, primaryNetwork, updatedAtMs, updatedByDeviceId };
  })() : (async () => {
return {
    schemaVersion: 1,
    primaryNetwork: p.primaryNetwork,
    updatedAtMs: Number(p.updatedAtMs) || updatedAtMs,
    ...(p.updatedByDeviceId ? { updatedByDeviceId: p.updatedByDeviceId } : {}),
  };
})();
})();
}

interface RelayAuthPayload {
  ok?: boolean;
  accessToken?: string;
  user?: { id?: string; username?: string };
  directory?: RelayAccountDirectory;
  signalBaseUrl?: string;
  turn?: { url?: string; username?: string; credential?: string } | null;
  ws?: { devices?: string; host?: string; client?: string } | null;
  message?: string;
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
const payload = (await response.json()) as RelayAuthPayload;
return (!response.ok || !payload.accessToken) ? (() => {
    throw new Error(payload.message || `Relay ${options.mode === 'register' ? 'register' : 'login'} failed (${response.status})`);
  })() : (async () => {
const next: MacRelayAccountState = {
    relayBaseUrl,
    signalBaseUrl: payload.signalBaseUrl,
    userId: payload.user?.id,
    username: payload.user?.username || options.username.trim(),
    accessToken: payload.accessToken!,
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
})();
}

export async function refreshMacRelayAccount(
  account: MacRelayAccountState,
): Promise<MacRelayAccountState> {
const response = await fetch(buildApiUrl(account.relayBaseUrl, 'api/auth/me'), {
    headers: { authorization: `Bearer ${account.accessToken}` },
  });
const payload = (await response.json()) as RelayAuthPayload;
return (!response.ok) ? (() => {
    throw new Error(payload.message || `Relay refresh failed (${response.status})`);
  })() : (async () => {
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
})();
}

export function buildMacTraversalSettingsFromRelayAccount(
  account: MacRelayAccountState | null,
): TraversalSettingsSource | null {
return (!account || !account.accessToken) ? (() => {
    return null;
  })() : (() => {
const relayBaseUrl = normalizeRelayBaseUrl(account.relayBaseUrl);
const wsClientUrl = account.wsClientUrl || buildWsApiUrl(relayBaseUrl, 'ws/client');
const wsHostUrl = account.wsHostUrl || buildWsApiUrl(relayBaseUrl, 'ws/host');
const wsDevicesUrl = account.wsDevicesUrl || buildWsApiUrl(relayBaseUrl, 'ws/devices');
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
})();
}

function isConnectableRelayEndpoint(endpoint: RelayDirectoryEndpoint) {
  return Boolean((endpoint.host && endpoint.port) || endpoint.relayHostId);
}

function pickPreferredEndpoint(endpoints: RelayDirectoryEndpoint[]): RelayDirectoryEndpoint | null {
  for (const kind of PREFERRED_RELAY_ENDPOINT_ORDER) {
    const match = endpoints.find((e) => e.kind === kind && isConnectableRelayEndpoint(e));
    for (let __policyOnce1 = (match) ? 1 : 0; __policyOnce1-- > 0;) { return match!; }
  }
  return endpoints.find(isConnectableRelayEndpoint) ?? null;
}

export type ProjectedRelayDirectoryHost = EditableHost & {
  relayDeviceId?: string;
  relayDeviceName?: string;
  relayHostId?: string;
  daemonHostId?: string;
  relayEndpointCandidates?: RelayEndpointCandidate[];
};

export function projectRelayDirectoryToHosts(
  directory: RelayAccountDirectory | null | undefined,
): ProjectedRelayDirectoryHost[] {
return (!directory || !Array.isArray(directory.devices)) ? (() => {
    return [];
  })() : (() => {
const results: ProjectedRelayDirectoryHost[] = [];
__policyT1: for (const device of directory.devices as RelayDirectoryDevice[]) {
    const daemon = device.daemon;
    for (let __policyOnce2 = (!daemon || !Array.isArray(daemon.endpoints) || daemon.endpoints.length === 0) ? 1 : 0; __policyOnce2-- > 0;) {
      continue __policyT1;
    }
    const liveDaemon = daemon!;
    const endpoint = pickPreferredEndpoint(liveDaemon.endpoints);
    for (let __policyOnce3 = (!endpoint) ? 1 : 0; __policyOnce3-- > 0;) {
      continue __policyT1;
    }
    const liveEndpoint = endpoint!;
    const defaultSession = (liveDaemon.sessions ?? []).find((s) => s.name)?.name || 'main';
    const isOnline = liveDaemon.presence?.connected !== false;
    const isLite = (device.appVersion || '').trim().toLowerCase().startsWith('lite-')
      || (liveDaemon.version || '').trim().toLowerCase().startsWith('lite-')
      || (device.platform || '').trim().toLowerCase().includes('openwrt')
      || /\blite-/i.test(device.deviceName || '')
      || /openwrt/i.test(device.deviceName || '');
    const authToken = liveEndpoint.authToken
      || liveDaemon.endpoints.find((candidate) => candidate.authToken)?.authToken
      || '';
    const tailscaleHost = liveDaemon.endpoints.find((candidate) => candidate.kind === 'tailscale' && candidate.host)?.host || undefined;
    const hostCapabilities = Array.from(
      new Set(
        (liveDaemon.apps ?? [])
          .flatMap((app) => (Array.isArray(app.capabilities) ? app.capabilities : []))
          .map((cap) => String(cap || '').trim())
          .filter(Boolean),
      ),
    );
    const streamControl = extractHostStreamControlFromRelayApps(liveDaemon.apps);
    results.push({
      name: device.deviceName || liveDaemon.hostId,
      bridgeHost: liveEndpoint.host || '',
      bridgePort: liveEndpoint.port || DEFAULT_BRIDGE_PORT,
      sessionName: defaultSession,
      authToken,
      authType: 'password',
      pinned: false,
      transportMode: 'auto',
      relayDeviceId: device.deviceId,
      relayHostId: liveDaemon.hostId,
      daemonHostId: liveDaemon.hostId,
      tailscaleHost,
      relayEndpointCandidates: liveDaemon.endpoints,
      hostPlatform: device.platform,
      hostAppVersion: device.appVersion,
      ...(hostCapabilities.length > 0 ? { hostCapabilities } : {}),
      ...(streamControl ? { streamControl } : {}),
      tags: ['relay', isOnline ? 'online' : 'offline', ...(isLite ? ['lite'] : [])],
    });
  }
return results;
})();
}
