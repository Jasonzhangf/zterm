import {
  resolveHostStreamCapability,
  supportsRemoteWindowHost,
  type Host,
} from '@zterm/shared';
import { decideWorkspaceOrdered } from '@zterm/shared/workspace/workspace-policy-wasm';

export type MacHostRefreshStatus = 'idle' | 'loading' | 'ready' | 'error';

export interface MacHostOnlineRule {
  readonly refreshStatus?: MacHostRefreshStatus;
  readonly hasRelayPresence?: boolean;
  readonly relayConnected?: boolean;
  readonly hasOfflineTag?: boolean;
  readonly hasOnlineTag?: boolean;
  readonly hasDirectoryOnline?: boolean;
  readonly directoryIsOnline?: boolean;
  readonly hasLiveSessions?: boolean;
  readonly isOnline: boolean;
}

// @table:decisions object=MacHostOnlinePolicy module=mac_host_visibility_policy
export const MAC_HOST_ONLINE_RULES: readonly MacHostOnlineRule[] = Object.freeze([
  { refreshStatus: 'ready', isOnline: true },
  { refreshStatus: 'error', isOnline: false },
  { hasRelayPresence: true, relayConnected: true, isOnline: true },
  { hasRelayPresence: true, relayConnected: false, isOnline: false },
  { hasDirectoryOnline: true, directoryIsOnline: true, isOnline: true },
  { hasDirectoryOnline: true, directoryIsOnline: false, isOnline: false },
  { hasOfflineTag: true, isOnline: false },
  { hasOnlineTag: true, isOnline: true },
  { hasLiveSessions: true, isOnline: true },
  { isOnline: false },
]);

export function resolveMacHostOnlineStatus(input: {
  readonly refreshStatus?: MacHostRefreshStatus;
  readonly hasRelayPresence: boolean;
  readonly relayConnected: boolean;
  readonly hasOnlineTag: boolean;
  readonly hasOfflineTag: boolean;
  readonly hasDirectoryOnline: boolean;
  readonly directoryIsOnline: boolean;
  readonly hasLiveSessions: boolean;
}): boolean {
  return decideWorkspaceOrdered(MAC_HOST_ONLINE_RULES, {
    refreshStatus: input.refreshStatus ?? 'idle',
    hasRelayPresence: input.hasRelayPresence,
    relayConnected: input.relayConnected,
    hasOfflineTag: input.hasOfflineTag,
    hasOnlineTag: input.hasOnlineTag,
    hasDirectoryOnline: input.hasDirectoryOnline,
    directoryIsOnline: input.directoryIsOnline,
    hasLiveSessions: input.hasLiveSessions,
  }).isOnline;
}

export interface MacHostListingVisibilityRule {
  readonly isOnline?: boolean;
  readonly supportsStream?: boolean;
  readonly visible: boolean;
}

// @table:decisions object=MacHostListingVisibilityPolicy module=mac_host_visibility_policy
export const MAC_HOST_LISTING_VISIBILITY_RULES: readonly MacHostListingVisibilityRule[] = Object.freeze([
  { isOnline: true, supportsStream: true, visible: true },
  { visible: false },
]);

export function resolveMacHostListingVisibility(input: {
  readonly isOnline: boolean;
  readonly supportsStream: boolean;
}): { readonly visible: boolean } {
  const row = decideWorkspaceOrdered(MAC_HOST_LISTING_VISIBILITY_RULES, {
    isOnline: input.isOnline,
    supportsStream: input.supportsStream,
  });
  return { visible: row.visible };
}

export interface MacHostDirectoryLike {
  readonly id: string;
  readonly primaryHostId?: string;
  readonly targetHost: string;
  readonly targetPort: number;
  readonly platform?: string;
  readonly daemonVersion?: string;
  readonly supportsStream: boolean;
  readonly isOnline: boolean;
  readonly sessions?: ReadonlyArray<{ readonly sessionName: string }>;
}

const STREAM_CAPABILITY_KEYS = new Set(['remote-window-stream', 'zterm-media']);

export function findMatchingServerDirectoryEntry(
  host: Host,
  serverDirectoryServers?: readonly MacHostDirectoryLike[],
): MacHostDirectoryLike | undefined {
  if (!serverDirectoryServers || serverDirectoryServers.length === 0) return undefined;
  return serverDirectoryServers.find(
    (s) =>
      s.primaryHostId === host.id
      || s.id === host.id
      || (Boolean(s.targetHost) && s.targetHost === host.bridgeHost && s.targetPort === host.bridgePort),
  );
}

export function resolveHostStreamCapable(
  host: Host,
  serverDirEntry?: MacHostDirectoryLike,
  healthMediaAvailable?: boolean | null,
): boolean {
  if (!supportsRemoteWindowHost({
    hostPlatform: serverDirEntry?.platform ?? host.hostPlatform,
    hostAppVersion: serverDirEntry?.daemonVersion ?? host.hostAppVersion,
    tags: host.tags,
  })) {
    return false;
  }
  const hasExplicitStreamCap = Boolean(
    host.streamControl
    || host.hostCapabilities?.some((cap) => STREAM_CAPABILITY_KEYS.has(cap.trim().toLowerCase()))
    || serverDirEntry?.supportsStream === true,
  );
  if (typeof healthMediaAvailable === 'boolean') {
    return resolveHostStreamCapability({
      platform: serverDirEntry?.platform ?? host.hostPlatform,
      daemonVersion: serverDirEntry?.daemonVersion ?? host.hostAppVersion,
      healthMediaAvailable,
    });
  }
  if (hasExplicitStreamCap) {
    return true;
  }
  return resolveHostStreamCapability({
    platform: serverDirEntry?.platform ?? host.hostPlatform,
    daemonVersion: serverDirEntry?.daemonVersion ?? host.hostAppVersion,
  });
}

export function filterOnlineStreamableServers<
  T extends Pick<MacHostDirectoryLike, 'id' | 'isOnline' | 'supportsStream' | 'platform' | 'daemonVersion'>,
>(
  servers: readonly T[],
  healthByServerId?: Readonly<Record<string, { readonly mediaAvailable?: boolean } | undefined>>,
): T[] {
  return servers.filter((server) => {
    const liveHealth = healthByServerId?.[server.id];
    const supportsStream = typeof liveHealth?.mediaAvailable === 'boolean'
      ? liveHealth.mediaAvailable
      : Boolean(server.supportsStream);
    return resolveMacHostListingVisibility({
      isOnline: server.isOnline,
      supportsStream,
    }).visible;
  });
}

export function filterOnlineStreamableHosts(
  hosts: readonly Host[],
  serverDirectoryServers?: readonly MacHostDirectoryLike[],
): Host[] {
  return hosts.filter((host) => {
    const dir = findMatchingServerDirectoryEntry(host, serverDirectoryServers);
    const isOnline = resolveMacHostOnlineStatus({
      hasRelayPresence: false,
      relayConnected: false,
      hasOnlineTag: Boolean(host.tags?.includes('online')),
      hasOfflineTag: Boolean(host.tags?.includes('offline')),
      hasDirectoryOnline: typeof dir?.isOnline === 'boolean',
      directoryIsOnline: Boolean(dir?.isOnline),
      hasLiveSessions: Boolean(dir?.sessions && dir.sessions.length > 0),
    });
    const supportsStream = resolveHostStreamCapable(host, dir);
    return resolveMacHostListingVisibility({ isOnline, supportsStream }).visible;
  });
}
