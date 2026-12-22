import {
  resolveHostStreamCapability,
  supportsRemoteWindowHost,
  type Host,
} from '@zterm/shared';
import { decideWorkspaceOrdered } from '@zterm/shared/workspace/workspace-policy-wasm';

export type MacHostRefreshStatus = 'idle' | 'loading' | 'ready' | 'error';

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

export function isLoopbackBridgeHost(host?: string): boolean {
  const normalized = (host ?? '').trim().toLowerCase();
  return normalized.length > 0 && LOOPBACK_HOSTS.has(normalized);
}

export interface MacHostOnlineRule {
  readonly refreshStatus?: MacHostRefreshStatus;
  readonly isLoopback?: boolean;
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
  { hasRelayPresence: true, relayConnected: true, isOnline: true },
  { hasRelayPresence: true, relayConnected: false, isOnline: false },
  { refreshStatus: 'error', isOnline: false },
  { isLoopback: true, isOnline: true },
  { hasDirectoryOnline: true, directoryIsOnline: true, isOnline: true },
  { hasDirectoryOnline: true, directoryIsOnline: false, isOnline: false },
  { hasOfflineTag: true, isOnline: false },
  { hasOnlineTag: true, isOnline: true },
  { hasLiveSessions: true, isOnline: true },
  { isOnline: false },
]);

export function resolveMacHostOnlineStatus(input: {
  readonly refreshStatus?: MacHostRefreshStatus;
  readonly isLoopback?: boolean;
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
    isLoopback: Boolean(input.isLoopback),
    hasRelayPresence: input.hasRelayPresence,
    relayConnected: input.relayConnected,
    hasOfflineTag: input.hasOfflineTag,
    hasOnlineTag: input.hasOnlineTag,
    hasDirectoryOnline: input.hasDirectoryOnline,
    directoryIsOnline: input.directoryIsOnline,
    hasLiveSessions: input.hasLiveSessions,
  }).isOnline;
}

export interface MacHostStreamCapabilityRule {
  readonly isLiteOrRouter?: boolean;
  readonly hasHealthMedia?: boolean;
  readonly healthMediaAvailable?: boolean;
  readonly hasExplicitMediaCap?: boolean;
  readonly isLoopback?: boolean;
  readonly isDesktopPlatform?: boolean;
  readonly isHeadlessOrMobilePlatform?: boolean;
  readonly hasEmptyPlatformNonLite?: boolean;
  readonly supportsStream: boolean;
}

// @table:decisions object=MacHostStreamCapabilityPolicy module=mac_host_visibility_policy
export const MAC_HOST_STREAM_CAPABILITY_RULES: readonly MacHostStreamCapabilityRule[] = Object.freeze([
  { isLiteOrRouter: true, supportsStream: false },
  { hasHealthMedia: true, healthMediaAvailable: false, supportsStream: false },
  { hasHealthMedia: true, healthMediaAvailable: true, supportsStream: true },
  { hasExplicitMediaCap: true, supportsStream: true },
  { isLoopback: true, supportsStream: true },
  { isDesktopPlatform: true, supportsStream: true },
  { isHeadlessOrMobilePlatform: true, supportsStream: false },
  { hasEmptyPlatformNonLite: true, supportsStream: true },
  { supportsStream: false },
]);

const DESKTOP_PLATFORM_PREFIXES = ['darwin', 'macos', 'mac ', 'win32', 'windows'] as const;
const DESKTOP_PLATFORM_EXACT = new Set(['mac', 'win']);
const HEADLESS_OR_MOBILE_PLATFORM_KEYWORDS = [
  'linux',
  'ubuntu',
  'debian',
  'centos',
  'alpine',
  'android',
  'ios',
  'harmony',
] as const;

function classifyPlatformString(platform?: string): {
  readonly isEmpty: boolean;
  readonly isDesktop: boolean;
  readonly isHeadlessOrMobile: boolean;
  readonly isOpenWrt: boolean;
} {
  const normalized = (platform ?? '').trim().toLowerCase();
  if (!normalized) {
    return { isEmpty: true, isDesktop: false, isHeadlessOrMobile: false, isOpenWrt: false };
  }
  const isOpenWrt = normalized.includes('openwrt');
  const isDesktop = DESKTOP_PLATFORM_EXACT.has(normalized)
    || DESKTOP_PLATFORM_PREFIXES.some((prefix) => normalized.startsWith(prefix));
  const isHeadlessOrMobile = HEADLESS_OR_MOBILE_PLATFORM_KEYWORDS.some((kw) => normalized.includes(kw));
  return { isEmpty: false, isDesktop, isHeadlessOrMobile, isOpenWrt };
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
  readonly daemonHostId?: string;
  readonly relayHostId?: string;
  readonly targetHost: string;
  readonly targetPort: number;
  readonly platform?: string;
  readonly daemonVersion?: string;
  readonly supportsStream: boolean;
  readonly healthMediaAvailable?: boolean;
  readonly isOnline: boolean;
  readonly sessions?: ReadonlyArray<{ readonly sessionName: string }>;
}

const STREAM_CAPABILITY_KEYS = new Set(['remote-window-stream', 'zterm-media']);
const LITE_OR_ROUTER_NAME_RE = /\blite-|openwrt/i;

export function findMatchingServerDirectoryEntry(
  host: Host,
  serverDirectoryServers?: readonly MacHostDirectoryLike[],
): MacHostDirectoryLike | undefined {
  if (!serverDirectoryServers || serverDirectoryServers.length === 0) return undefined;
  const byPrimary = serverDirectoryServers.find((s) => s.primaryHostId === host.id);
  if (byPrimary) return byPrimary;
  const byId = serverDirectoryServers.find((s) => s.id === host.id);
  if (byId) return byId;
  const hostDaemonId = (host.daemonHostId || host.relayHostId)?.trim();
  if (hostDaemonId) {
    const byDaemon = serverDirectoryServers.find(
      (s) => (s.daemonHostId || s.relayHostId)?.trim() === hostDaemonId,
    );
    if (byDaemon) return byDaemon;
  }
  const byEndpoint = serverDirectoryServers.filter(
    (s) => Boolean(s.targetHost) && s.targetHost === host.bridgeHost && s.targetPort === host.bridgePort,
  );
  return byEndpoint.find((s) => s.isOnline) ?? byEndpoint[0];
}

export function resolveHostStreamCapable(
  host: Host,
  serverDirEntry?: MacHostDirectoryLike,
  healthMediaAvailable?: boolean | null,
  relayApps?: ReadonlyArray<{ readonly appId?: string; readonly status?: string; readonly capabilities?: readonly string[] }>,
): boolean {
  const platform = serverDirEntry?.platform ?? host.hostPlatform;
  const daemonVersion = serverDirEntry?.daemonVersion ?? host.hostAppVersion;
  const normalizedVersion = (daemonVersion ?? '').trim().toLowerCase();
  const platformClass = classifyPlatformString(platform);
  const isLiteOrRouter = normalizedVersion.startsWith('lite-')
    || Boolean(host.tags?.includes('lite'))
    || platformClass.isOpenWrt
    || LITE_OR_ROUTER_NAME_RE.test(host.name || '')
    || !supportsRemoteWindowHost({
      hostPlatform: platform,
      hostAppVersion: daemonVersion,
      tags: host.tags,
    });
  const effectiveHealth = typeof healthMediaAvailable === 'boolean'
    ? healthMediaAvailable
    : (typeof serverDirEntry?.healthMediaAvailable === 'boolean' ? serverDirEntry.healthMediaAvailable : undefined);
  const hasRelayMediaOnline = Boolean(relayApps?.some((app) =>
    app.status === 'online'
    && (app.appId === 'zterm-media' || app.capabilities?.includes('remote-window-stream')),
  ));
  const hasExplicitMediaCap = Boolean(
    host.streamControl
    || host.hostCapabilities?.some((cap) => {
      const key = cap.trim().toLowerCase();
      return STREAM_CAPABILITY_KEYS.has(key) || key.startsWith('codec:');
    })
    || hasRelayMediaOnline
    || serverDirEntry?.supportsStream === true,
  );
  const isLoopback = isLoopbackBridgeHost(serverDirEntry?.targetHost ?? host.bridgeHost)
    || isLoopbackBridgeHost(host.bridgeHost);
  if (typeof effectiveHealth === 'boolean') {
    const decidedByHealth = decideWorkspaceOrdered(MAC_HOST_STREAM_CAPABILITY_RULES, {
      isLiteOrRouter,
      hasHealthMedia: true,
      healthMediaAvailable: effectiveHealth,
      hasExplicitMediaCap,
      isLoopback,
      isDesktopPlatform: platformClass.isDesktop,
      isHeadlessOrMobilePlatform: platformClass.isHeadlessOrMobile,
      hasEmptyPlatformNonLite: platformClass.isEmpty && !isLiteOrRouter,
    }).supportsStream;
    return isLiteOrRouter
      ? false
      : resolveHostStreamCapability({
        platform,
        daemonVersion,
        healthMediaAvailable: decidedByHealth,
      });
  }
  return decideWorkspaceOrdered(MAC_HOST_STREAM_CAPABILITY_RULES, {
    isLiteOrRouter,
    hasHealthMedia: false,
    healthMediaAvailable: false,
    hasExplicitMediaCap,
    isLoopback,
    isDesktopPlatform: platformClass.isDesktop,
    isHeadlessOrMobilePlatform: platformClass.isHeadlessOrMobile,
    hasEmptyPlatformNonLite: platformClass.isEmpty && !isLiteOrRouter,
  }).supportsStream;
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
      isLoopback: isLoopbackBridgeHost(host.bridgeHost) || isLoopbackBridgeHost(dir?.targetHost),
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
