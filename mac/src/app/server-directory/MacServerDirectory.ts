// @policy-table
import {
  buildBridgeServerPresetIdentityId,
  createStorageSchemaTable,
  createTypedSignalChannel,
  DEFAULT_BRIDGE_PORT,
  describeBridgePresetIdentity,
  fetchTmuxSessions,
  formatBridgeEndpoint,
  getResolvedSessionName,
  sortBridgeServers,
  type BridgeServerPreset,
  type BridgeSettings,
  type BridgeTarget,
  type Host,
  type RelayDirectoryDevice,
  type RelayEndpointCandidate,
} from '@zterm/shared';
import {
  isLoopbackBridgeHost,
  resolveHostStreamCapable,
  resolveMacHostOnlineStatus,
  type MacLocalHostIdentity,
} from '../operators/mac-host-visibility-policy';

export const macHostThumbnailSignalChannel = createTypedSignalChannel<void>();

export type MacServerDirectorySessionSource = 'saved-host' | 'live';

export interface MacServerDirectorySession {
  id: string;
  serverId: string;
  sessionName: string;
  title: string;
  source: MacServerDirectorySessionSource;
  savedHostId?: string;
  isOpen: boolean;
}

export type MacServerDirectoryRefreshStatus = 'loading' | 'ready' | 'error';

export interface MacServerDirectoryRefreshState {
  status: MacServerDirectoryRefreshStatus;
  error?: string;
  refreshedAt?: number;
}

export interface MacServerDirectoryServer {
  id: string;
  name: string;
  endpointLabel: string;
  daemonLabel: string;
  platform?: string;
  daemonVersion?: string;
  supportsStream: boolean;
  healthMediaAvailable?: boolean;
  targetHost: string;
  targetPort: number;
  authToken?: string;
  pinned: boolean;
  isOnline: boolean;
  lastConnected: number;
  primaryHostId?: string;
  relayHostId?: string;
  daemonHostId?: string;
  relayDeviceId?: string;
  relayEndpointCandidates?: RelayEndpointCandidate[];
  tailscaleHost?: string;
  ipv6Host?: string;
  ipv4Host?: string;
  signalUrl?: string;
  transportMode?: Host['transportMode'];
  refreshState?: MacServerDirectoryRefreshState;
  sessions: MacServerDirectorySession[];
}

export interface MacServerDirectoryProjection {
  servers: MacServerDirectoryServer[];
  selectedServerId: string | null;
}

export interface MacServerDirectoryLiveSessionSnapshot {
  serverId: string;
  sessionNames: string[];
}

export interface MacServerDirectoryInput {
  bridgeSettings: BridgeSettings;
  hosts: Host[];
  relayDevices?: RelayDirectoryDevice[];
  liveSessions?: MacServerDirectoryLiveSessionSnapshot[];
  refreshStates?: Record<string, MacServerDirectoryRefreshState>;
  healthMediaAvailableByServerId?: Readonly<Record<string, boolean | undefined>>;
  localSelfIdentity?: MacLocalHostIdentity | null;
  openSessionKeys?: string[];
  selectedServerId?: string | null;
}

export interface MacServerDirectoryOpenIntent {
  serverId: string;
  sessionName: string;
  target: {
    name: string;
    bridgeHost: string;
    bridgePort: number;
    sessionName: string;
    authToken?: string;
    authType: 'password';
    tags: string[];
    pinned: boolean;
    relayHostId?: string;
    daemonHostId?: string;
    relayDeviceId?: string;
    relayEndpointCandidates?: RelayEndpointCandidate[];
    tailscaleHost?: string;
    ipv6Host?: string;
    ipv4Host?: string;
    signalUrl?: string;
    transportMode?: Host['transportMode'];
  };
  persistedHostId?: string;
}

export class MacServerDirectoryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MacServerDirectoryError';
  }
}

export type MacServerDirectorySessionFetcher = (target: BridgeTarget) => Promise<string[]>;

function normalizeSessionName(sessionName: string) {
  return sessionName.trim();
}

function buildSessionId(serverId: string, sessionName: string, source: MacServerDirectorySessionSource, savedHostId?: string) {
  return `${serverId}::${source}::${savedHostId || normalizeSessionName(sessionName)}`;
}

export function buildMacServerDirectorySessionKey(serverId: string, sessionName: string) {
  return `${serverId}::${normalizeSessionName(sessionName)}`;
}

function serverFromHost(host: Host): BridgeServerPreset {
  return {
    id: buildBridgeServerPresetIdentityId(host.bridgeHost, host.bridgePort, host.daemonHostId || host.relayHostId),
    name: host.bridgeHost,
    targetHost: host.bridgeHost,
    targetPort: host.bridgePort,
    authToken: host.authToken,
    relayHostId: host.daemonHostId || host.relayHostId,
    relayDeviceId: host.relayDeviceId,
  };
}

function mergeServerPreset(
  current: BridgeServerPreset | undefined,
  incoming: BridgeServerPreset,
): BridgeServerPreset {
return (!current) ? (() => {
    return incoming;
  })() : (() => {
return {
    ...current,
    ...incoming,
    name: current.name || incoming.name,
    authToken: current.authToken || incoming.authToken,
    relayHostId: current.relayHostId || incoming.relayHostId,
    relayDeviceId: current.relayDeviceId || incoming.relayDeviceId,
    relayDeviceName: current.relayDeviceName || incoming.relayDeviceName,
  };
})();
}

function normalizeEndpointKey(host: string | undefined, port: number | undefined): string | null {
const trimmed = host?.trim().toLowerCase();
return (!trimmed) ? (() => { return null; })() : (() => {
const effectivePort = typeof port === 'number' && Number.isFinite(port) && port > 0
    ? Math.floor(port)
    : DEFAULT_BRIDGE_PORT;
return `${trimmed}:${effectivePort}`;
})();
}

function collectServers(settings: BridgeSettings, hosts: Host[]) {
  const daemonCanonicalByEndpoint = new Map<string, BridgeServerPreset>();
  hosts.forEach((host) => {
const daemonId = (host.daemonHostId || host.relayHostId)?.trim();
return (!daemonId) ? (() => { return; })() : (() => {
const canonical = serverFromHost(host);
const endpoints: Array<[string | undefined, number | undefined]> = [
      [host.bridgeHost, host.bridgePort],
      [host.tailscaleHost, host.bridgePort],
      [host.ipv4Host, host.bridgePort],
      [host.ipv6Host, host.bridgePort],
    ];
for (const candidate of host.relayEndpointCandidates ?? []) {
      ((candidate.host) ? (() => {
        endpoints.push([candidate.host, candidate.port || host.bridgePort]);
      })() : undefined);
    }
for (const [epHost, epPort] of endpoints) {
      const key = normalizeEndpointKey(epHost, epPort);
      ((key && !daemonCanonicalByEndpoint.has(key)) ? (() => {
        daemonCanonicalByEndpoint.set(key, canonical);
      })() : undefined);
    }
})();
});
  const servers = new Map<string, BridgeServerPreset>();
  settings.servers.forEach((server) => {
const endpointKey = !server.relayHostId ? normalizeEndpointKey(server.targetHost, server.targetPort) : null;
const canonical = endpointKey ? daemonCanonicalByEndpoint.get(endpointKey) : undefined;
return (canonical) ? (() => {
      const normalized: BridgeServerPreset = {
        ...server,
        id: canonical.id,
        targetHost: canonical.targetHost,
        targetPort: canonical.targetPort,
        relayHostId: canonical.relayHostId,
        relayDeviceId: server.relayDeviceId || canonical.relayDeviceId,
      };
      servers.set(canonical.id, mergeServerPreset(servers.get(canonical.id), normalized));
      return;
    })() : (() => {
servers.set(server.id, mergeServerPreset(servers.get(server.id), server));
})();
});
  hosts.forEach((host) => {
    const server = serverFromHost(host);
    servers.set(server.id, mergeServerPreset(servers.get(server.id), server));
  });
  return sortBridgeServers(Array.from(servers.values()));
}

function collectSavedSessions(serverId: string, hosts: Host[], openSessionKeys: Set<string>) {
  return hosts
    .filter((host) => serverFromHost(host).id === serverId)
    .map((host): MacServerDirectorySession => {
      const sessionName = getResolvedSessionName(host);
      return {
        id: buildSessionId(serverId, sessionName, 'saved-host', host.id),
        serverId,
        sessionName,
        title: host.name || sessionName,
        source: 'saved-host',
        savedHostId: host.id,
        isOpen: openSessionKeys.has(buildMacServerDirectorySessionKey(serverId, sessionName)),
      };
    })
    .sort((left, right) => {
return (left.isOpen !== right.isOpen) ? (() => { return left.isOpen ? -1 : 1; })() : (() => {
return left.title.localeCompare(right.title);
})();
});
}

function collectLiveSessions(serverId: string, liveSessions: MacServerDirectoryLiveSessionSnapshot[], openSessionKeys: Set<string>) {
const snapshot = liveSessions.find((item) => item.serverId === serverId);
return (!snapshot) ? (() => {
    return [];
  })() : (() => {
const uniqueSessionNames = Array.from(new Set(snapshot.sessionNames.map(normalizeSessionName).filter(Boolean)));
return uniqueSessionNames.map((sessionName): MacServerDirectorySession => ({
    id: buildSessionId(serverId, sessionName, 'live'),
    serverId,
    sessionName,
    title: sessionName,
    source: 'live',
    isOpen: openSessionKeys.has(buildMacServerDirectorySessionKey(serverId, sessionName)),
  }));
})();
}

function uniqueSortedSessionNames(sessionNames: string[]) {
  return Array.from(new Set(sessionNames.map(normalizeSessionName).filter(Boolean))).sort((left, right) => left.localeCompare(right));
}

export async function fetchMacServerDirectoryLiveSessionSnapshot(
  server: MacServerDirectoryServer,
  fetcher: MacServerDirectorySessionFetcher = fetchTmuxSessions,
): Promise<MacServerDirectoryLiveSessionSnapshot> {
const bridgeHost = server.targetHost.trim();
const authToken = server.authToken?.trim();
return (!bridgeHost) ? (() => {
    throw new MacServerDirectoryError('Server bridge host is required to refresh live sessions');
  })() : (!authToken) ? (() => {
    throw new MacServerDirectoryError('Server auth token is required to refresh live sessions');
  })() : (async () => {
const sessionNames = await fetcher({
    bridgeHost,
    bridgePort: server.targetPort,
    authToken,
  });
return {
    serverId: server.id,
    sessionNames: uniqueSortedSessionNames(sessionNames),
  };
})();
}

function mergeSessions(
  savedSessions: MacServerDirectorySession[],
  liveSessions: MacServerDirectorySession[],
) {
  const sessions = new Map<string, MacServerDirectorySession>();
  savedSessions.forEach((session) => {
    sessions.set(session.sessionName, session);
  });
  liveSessions.forEach((session) => {
    const existing = sessions.get(session.sessionName);
    sessions.set(session.sessionName, existing ? { ...existing, source: existing.source } : session);
  });
  return Array.from(sessions.values()).sort((left, right) => {
return (left.isOpen !== right.isOpen) ? (() => { return left.isOpen ? -1 : 1; })() : (left.source !== right.source) ? (() => { return left.source === 'saved-host' ? -1 : 1; })() : (() => {
return left.title.localeCompare(right.title);
})();
});
}

export function projectMacServerDirectory(input: MacServerDirectoryInput): MacServerDirectoryProjection {
  const openSessionKeys = new Set(input.openSessionKeys || []);
  const liveSessions = input.liveSessions || [];
  const refreshStates = input.refreshStates || {};
  const servers = collectServers(input.bridgeSettings, input.hosts).map((server): MacServerDirectoryServer => {
    const identity = describeBridgePresetIdentity(server);
    const matchingHosts = input.hosts.filter((host) => serverFromHost(host).id === server.id);
    const pinned = matchingHosts.some((host) => Boolean(host.pinned));
    const lastConnected = matchingHosts.reduce((max, host) => Math.max(max, host.lastConnected || 0), 0);
    const primaryHost = matchingHosts.find((host) => host.name?.trim()) ?? matchingHosts[0];
    const targetDaemonId = primaryHost?.daemonHostId || primaryHost?.relayHostId || server.relayHostId;
    const targetDeviceId = primaryHost?.relayDeviceId || server.relayDeviceId;
    const relayMatch = (input.relayDevices ?? []).find(
      (d) =>
        Boolean(d.daemon?.hostId && d.daemon.hostId === targetDaemonId)
        || Boolean(d.deviceId && d.deviceId === targetDeviceId),
    ) ?? (input.relayDevices ?? []).find(
      (d) => Boolean(d.daemon?.endpoints?.some((e) => e.host === server.targetHost && (e.port || DEFAULT_BRIDGE_PORT) === server.targetPort)),
    );
    const platform = relayMatch?.platform ?? primaryHost?.hostPlatform;
    const daemonVersion = relayMatch?.daemon?.version ?? primaryHost?.hostAppVersion;
    const savedSessions = collectSavedSessions(server.id, input.hosts, openSessionKeys);
    const projectedLiveSessions = collectLiveSessions(server.id, liveSessions, openSessionKeys);
    const refreshStatus = refreshStates[server.id]?.status;
    const hasRelayPresence = typeof relayMatch?.daemon?.presence?.connected === 'boolean';
    const isLoopback = isLoopbackBridgeHost(server.targetHost);
    const isOnline = resolveMacHostOnlineStatus({
      refreshStatus: refreshStatus ?? 'idle',
      isLoopback,
      hasRelayPresence,
      relayConnected: relayMatch?.daemon?.presence?.connected === true,
      hasOnlineTag: matchingHosts.some((host) => host.tags?.includes('online')),
      hasOfflineTag: matchingHosts.some((host) => host.tags?.includes('offline')),
      hasDirectoryOnline: false,
      directoryIsOnline: false,
      hasLiveSessions: projectedLiveSessions.length > 0,
    });
    const healthMediaAvailable = input.healthMediaAvailableByServerId?.[server.id];
    const capabilityHost: Host = primaryHost
      ? {
        ...primaryHost,
        bridgeHost: primaryHost.bridgeHost || server.targetHost,
        bridgePort: primaryHost.bridgePort || server.targetPort,
        hostPlatform: platform,
        hostAppVersion: daemonVersion,
      }
      : {
        id: server.id,
        createdAt: 0,
        name: server.name || server.targetHost,
        bridgeHost: server.targetHost,
        bridgePort: server.targetPort,
        sessionName: 'main',
        authType: 'password',
        tags: [],
        pinned: false,
        hostPlatform: platform,
        hostAppVersion: daemonVersion,
      };
    const supportsStream = resolveHostStreamCapable(
      capabilityHost,
      undefined,
      healthMediaAvailable,
      relayMatch?.daemon?.apps,
      input.localSelfIdentity,
    );
    return {
      id: server.id,
      name: (server.name && server.name !== server.targetHost ? server.name : primaryHost?.name?.trim()) || server.targetHost,
      endpointLabel: formatBridgeEndpoint({ bridgeHost: server.targetHost, bridgePort: server.targetPort }),
      daemonLabel: identity.daemonLabel,
      platform,
      daemonVersion,
      supportsStream,
      ...(typeof healthMediaAvailable === 'boolean' ? { healthMediaAvailable } : {}),
      targetHost: server.targetHost,
      targetPort: server.targetPort,
      authToken: server.authToken,
      pinned,
      isOnline,
      lastConnected,
      primaryHostId: primaryHost?.id,
      relayHostId: primaryHost?.relayHostId,
      daemonHostId: primaryHost?.daemonHostId,
      relayDeviceId: primaryHost?.relayDeviceId,
      relayEndpointCandidates: primaryHost?.relayEndpointCandidates,
      tailscaleHost: primaryHost?.tailscaleHost,
      ipv6Host: primaryHost?.ipv6Host,
      ipv4Host: primaryHost?.ipv4Host,
      signalUrl: primaryHost?.signalUrl,
      transportMode: primaryHost?.transportMode,
      refreshState: refreshStates[server.id],
      sessions: mergeSessions(savedSessions, projectedLiveSessions),
    };
  }).sort((left, right) => {
return (left.pinned !== right.pinned) ? (() => { return left.pinned ? -1 : 1; })() : (() => {
const byName = left.name.localeCompare(right.name);
return byName !== 0 ? byName : left.id.localeCompare(right.id);
})();
});
  const selectedServerId = input.selectedServerId && servers.some((server) => server.id === input.selectedServerId)
    ? input.selectedServerId
    : input.bridgeSettings.defaultServerId && servers.some((server) => server.id === input.bridgeSettings.defaultServerId)
      ? input.bridgeSettings.defaultServerId
      : servers[0]?.id ?? null;
  return {
    servers,
    selectedServerId,
  };
}

const MAC_SERVER_THUMB_PREFIX = 'zterm:mac-host-thumb:v1:';
export type MacNetworkPolicy = 'auto' | 'weak-net-stable' | 'high-quality';
export const MAC_NETWORK_POLICY_STORAGE_KEY = 'zterm:remote-window:network-policy-v1';

export const MAC_SERVER_DIRECTORY_STORAGE_TABLE = createStorageSchemaTable({
  networkPolicy: {
    kind: 'enum',
    key: MAC_NETWORK_POLICY_STORAGE_KEY,
    fallback: 'auto' as MacNetworkPolicy,
    allowed: ['auto', 'weak-net-stable', 'high-quality'] as const,
  },
});

function getHostThumbStorageCell(hostKey: string) {
  return createStorageSchemaTable({
    thumb: {
      kind: 'custom',
      key: `${MAC_SERVER_THUMB_PREFIX}${hostKey}`,
      fallback: null as string | null,
      parse: (raw) => raw,
      serialize: (value: string | null) => value,
    },
  }).thumb;
}

export function readMacServerThumb(hostKey: string): string | null {
  return hostKey ? getHostThumbStorageCell(hostKey).read() : null;
}

export function writeMacServerThumb(hostKey: string, dataUrl: string): void {
return (!hostKey || !dataUrl) ? (() => { return; })() : (() => {
((getHostThumbStorageCell(hostKey).write(dataUrl)) ? (() => {
    macHostThumbnailSignalChannel.publish();
  })() : undefined);
})();
}

export function readMacNetworkPolicy(): MacNetworkPolicy {
  return MAC_SERVER_DIRECTORY_STORAGE_TABLE.networkPolicy.read();
}

export function writeMacNetworkPolicy(policy: MacNetworkPolicy): void {
  MAC_SERVER_DIRECTORY_STORAGE_TABLE.networkPolicy.write(policy);
}

export interface MacHostActiveStreamSummary {
  streamId: string;
  targetId: string;
  targetTitle: string;
  tier: string;
  relayOnly: boolean;
  bitrateBps: number;
  fps: number;
}

export interface MacHostHealthMediaLoad {
  rttMs: number;
  mediaAvailable?: boolean;
  onlineClients: number;
  activeEncoders: number;
  activeStreamsCount: number;
  totalOutboundMbps: number;
  maxUplinkMbps: number;
  activeStreams: MacHostActiveStreamSummary[];
}

export async function fetchMacLocalDaemonIdentity(
  timeoutMs = 1200,
): Promise<MacLocalHostIdentity | null> {
return (typeof fetch !== 'function') ? (() => { return null; })() : (async () => {
const controller = new AbortController();
const timer = setTimeout(() => controller.abort(), timeoutMs);
try {
    const res = await fetch(`http://127.0.0.1:${DEFAULT_BRIDGE_PORT}/health`, {
      signal: controller.signal,
    });
    for (let __policyOnce4 = (!res.ok) ? 1 : 0; __policyOnce4-- > 0;) { return null; }
    const data = (await res.json()) as { daemonHostId?: unknown; deviceId?: unknown };
    const daemonHostId = typeof data?.daemonHostId === 'string' && data.daemonHostId.trim()
      ? data.daemonHostId.trim()
      : undefined;
    const deviceId = typeof data?.deviceId === 'string' && data.deviceId.trim()
      ? data.deviceId.trim()
      : undefined;
    for (let __policyOnce5 = (!daemonHostId && !deviceId) ? 1 : 0; __policyOnce5-- > 0;) { return null; }
    return { daemonHostId, deviceId };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
})();
}

export async function fetchMacHostHealthMediaLoad(
  host: string,
  port: number,
  timeoutMs = 1500,
): Promise<MacHostHealthMediaLoad | null> {
const trimmedHost = host.trim();
return (!trimmedHost || typeof fetch !== 'function') ? (() => { return null; })() : (async () => {
const startedAt = Date.now();
const controller = new AbortController();
const timer = setTimeout(() => controller.abort(), timeoutMs);
try {
    const res = await fetch(`http://${trimmedHost}:${port || DEFAULT_BRIDGE_PORT}/health`, {
      signal: controller.signal,
    });
    for (let __policyOnce6 = (!res.ok) ? 1 : 0; __policyOnce6-- > 0;) { return null; }
    const data = (await res.json()) as { mediaAvailable?: boolean; mediaLoad?: Partial<MacHostHealthMediaLoad> };
    const ml = data?.mediaLoad;
    for (let __policyOnce7 = (!ml && typeof data?.mediaAvailable !== 'boolean') ? 1 : 0; __policyOnce7-- > 0;) { return null; }
    return {
      rttMs: Math.max(1, Date.now() - startedAt),
      ...(typeof data?.mediaAvailable === 'boolean' ? { mediaAvailable: data.mediaAvailable } : {}),
      onlineClients: Number(ml?.onlineClients ?? 0),
      activeEncoders: Number(ml?.activeEncoders ?? 0),
      activeStreamsCount: Number(ml?.activeStreamsCount ?? 0),
      totalOutboundMbps: Number(ml?.totalOutboundMbps ?? 0),
      maxUplinkMbps: Number(ml?.maxUplinkMbps ?? 24),
      activeStreams: Array.isArray(ml?.activeStreams) ? ml.activeStreams : [],
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
})();
}

export function resolveMacServerDirectoryOpenIntent(
  projection: MacServerDirectoryProjection,
  serverId: string,
  sessionName: string,
): MacServerDirectoryOpenIntent {
const server = projection.servers.find((item) => item.id === serverId);
return (!server) ? (() => {
    throw new MacServerDirectoryError(`Unknown Mac server: ${serverId}`);
  })() : (() => {
const normalizedSessionName = normalizeSessionName(sessionName);
return (!normalizedSessionName) ? (() => {
    throw new MacServerDirectoryError('Session name is required to open a server directory entry');
  })() : (() => {
const session = server.sessions.find((item) => item.sessionName === normalizedSessionName);
return {
    serverId,
    sessionName: normalizedSessionName,
    target: {
      name: session?.title || normalizedSessionName,
      bridgeHost: server.targetHost,
      bridgePort: server.targetPort,
      sessionName: normalizedSessionName,
      authToken: server.authToken || '',
      authType: 'password',
      tags: [],
      pinned: false,
      relayHostId: server.relayHostId,
      daemonHostId: server.daemonHostId,
      relayDeviceId: server.relayDeviceId,
      relayEndpointCandidates: server.relayEndpointCandidates,
      tailscaleHost: server.tailscaleHost,
      ipv6Host: server.ipv6Host,
      ipv4Host: server.ipv4Host,
      signalUrl: server.signalUrl,
      transportMode: server.transportMode,
    },
    persistedHostId: session?.savedHostId,
  };
})();
})();
}
