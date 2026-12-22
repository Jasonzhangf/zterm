// @policy-table
import {
  resolveHostStreamCapability,
  supportsRemoteWindowHost,
  type Host,
} from '@zterm/shared';
import { decideWorkspaceOrdered } from '@zterm/shared/workspace/workspace-policy-wasm';

export type MacHostRefreshStatus = 'idle' | 'loading' | 'ready' | 'error';

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

export interface MacLocalHostIdentity {
  readonly daemonHostId?: string;
  readonly deviceId?: string;
}

export function isLoopbackBridgeHost(host?: string): boolean {
  const normalized = (host ?? '').trim().toLowerCase();
  return normalized.length > 0 && LOOPBACK_HOSTS.has(normalized);
}

export function isSelfOrLoopbackHost(
  host: {
    readonly bridgeHost?: string;
    readonly targetHost?: string;
    readonly daemonHostId?: string;
    readonly relayHostId?: string;
    readonly relayDeviceId?: string;
  },
  localIdentity?: MacLocalHostIdentity | null,
): boolean {
  const selfIds = new Set(
    [localIdentity?.daemonHostId, localIdentity?.deviceId]
      .map((id) => (id ?? '').trim().toLowerCase())
      .filter(Boolean),
  );
  const candidateIds = localIdentity
    ? [host.daemonHostId, host.relayHostId, host.relayDeviceId]
        .map((id) => (id ?? '').trim().toLowerCase())
        .filter(Boolean)
    : [];
  return isLoopbackBridgeHost(host.bridgeHost || host.targetHost)
    || Boolean(localIdentity && selfIds.size > 0 && candidateIds.some((id) => selfIds.has(id)));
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
  readonly isSelfOrLoopback?: boolean;
  readonly isLiteOrRouter?: boolean;
  readonly hasHealthMedia?: boolean;
  readonly healthMediaAvailable?: boolean;
  readonly hasExplicitMediaCap?: boolean;
  readonly isDesktopPlatform?: boolean;
  readonly isHeadlessOrMobilePlatform?: boolean;
  readonly hasEmptyPlatformNonLite?: boolean;
  readonly supportsStream: boolean;
}

// @table:decisions object=MacHostStreamCapabilityPolicy module=mac_host_visibility_policy
export const MAC_HOST_STREAM_CAPABILITY_RULES: readonly MacHostStreamCapabilityRule[] = Object.freeze([
  { isSelfOrLoopback: true, supportsStream: false },
  { isLiteOrRouter: true, supportsStream: false },
  { hasHealthMedia: true, healthMediaAvailable: false, supportsStream: false },
  { hasHealthMedia: true, healthMediaAvailable: true, supportsStream: true },
  { hasExplicitMediaCap: true, supportsStream: true },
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
  return !normalized
    ? { isEmpty: true, isDesktop: false, isHeadlessOrMobile: false, isOpenWrt: false }
    : (() => {
        const isOpenWrt = normalized.includes('openwrt');
        const isDesktop = DESKTOP_PLATFORM_EXACT.has(normalized)
          || DESKTOP_PLATFORM_PREFIXES.some((prefix) => normalized.startsWith(prefix));
        const isHeadlessOrMobile = HEADLESS_OR_MOBILE_PLATFORM_KEYWORDS.some((kw) => normalized.includes(kw));
        return { isEmpty: false, isDesktop, isHeadlessOrMobile, isOpenWrt };
      })();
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
  const servers = serverDirectoryServers;
  return !servers || servers.length === 0 ? undefined : (() => {
    const hostDaemonId = (host.daemonHostId || host.relayHostId)?.trim();
    const endpoints = servers.filter(
      (s) => Boolean(s.targetHost) && s.targetHost === host.bridgeHost && s.targetPort === host.bridgePort,
    );
    return servers.find((s) => s.primaryHostId === host.id)
      ?? servers.find((s) => s.id === host.id)
      ?? (hostDaemonId
        ? servers.find((s) => (s.daemonHostId || s.relayHostId)?.trim() === hostDaemonId)
        : undefined)
      ?? (endpoints.find((s) => s.isOnline) ?? endpoints[0]);
  })();
}

export function resolveHostStreamCapable(
  host: Host,
  serverDirEntry?: MacHostDirectoryLike,
  healthMediaAvailable?: boolean | null,
  relayApps?: ReadonlyArray<{ readonly appId?: string; readonly status?: string; readonly capabilities?: readonly string[] }>,
  localIdentity?: MacLocalHostIdentity | null,
): boolean {
  const isSelfOrLoopback = isSelfOrLoopbackHost(
    {
      bridgeHost: host.bridgeHost,
      targetHost: serverDirEntry?.targetHost,
      daemonHostId: serverDirEntry?.daemonHostId ?? host.daemonHostId,
      relayHostId: serverDirEntry?.relayHostId ?? host.relayHostId,
      relayDeviceId: host.relayDeviceId,
    },
    localIdentity,
  );
  return isSelfOrLoopback ? false : (() => {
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
    return typeof effectiveHealth === 'boolean'
      ? (() => {
          const decidedByHealth = decideWorkspaceOrdered(MAC_HOST_STREAM_CAPABILITY_RULES, {
            isSelfOrLoopback,
            isLiteOrRouter,
            hasHealthMedia: true,
            healthMediaAvailable: effectiveHealth,
            hasExplicitMediaCap,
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
        })()
      : decideWorkspaceOrdered(MAC_HOST_STREAM_CAPABILITY_RULES, {
          isSelfOrLoopback,
          isLiteOrRouter,
          hasHealthMedia: false,
          healthMediaAvailable: false,
          hasExplicitMediaCap,
          isDesktopPlatform: platformClass.isDesktop,
          isHeadlessOrMobilePlatform: platformClass.isHeadlessOrMobile,
          hasEmptyPlatformNonLite: platformClass.isEmpty && !isLiteOrRouter,
        }).supportsStream;
  })();
}

export function filterOnlineStreamableServers<
  T extends Pick<MacHostDirectoryLike, 'id' | 'isOnline' | 'supportsStream' | 'platform' | 'daemonVersion'> & {
    readonly targetHost?: string;
    readonly daemonHostId?: string;
    readonly relayHostId?: string;
    readonly relayDeviceId?: string;
  },
>(
  servers: readonly T[],
  healthByServerId?: Readonly<Record<string, { readonly mediaAvailable?: boolean } | undefined>>,
  localIdentity?: MacLocalHostIdentity | null,
): T[] {
  return servers.filter((server) => {
    const liveHealth = healthByServerId?.[server.id];
    const supportsStream = typeof liveHealth?.mediaAvailable === 'boolean'
      ? liveHealth.mediaAvailable
      : Boolean(server.supportsStream);
    return !isSelfOrLoopbackHost(server, localIdentity) && resolveMacHostListingVisibility({
      isOnline: server.isOnline,
      supportsStream,
    }).visible;
  });
}

export function filterOnlineStreamableHosts(
  hosts: readonly Host[],
  serverDirectoryServers?: readonly MacHostDirectoryLike[],
  localIdentity?: MacLocalHostIdentity | null,
): Host[] {
  return hosts.filter((host) => {
    const dir = findMatchingServerDirectoryEntry(host, serverDirectoryServers);
    const isSelf = isSelfOrLoopbackHost({
      bridgeHost: host.bridgeHost,
      targetHost: dir?.targetHost,
      daemonHostId: dir?.daemonHostId ?? host.daemonHostId,
      relayHostId: dir?.relayHostId ?? host.relayHostId,
      relayDeviceId: host.relayDeviceId,
    }, localIdentity);
    return isSelf ? false : (() => {
      const isOnline = resolveMacHostOnlineStatus({
        isLoopback: false,
        hasRelayPresence: false,
        relayConnected: false,
        hasOnlineTag: Boolean(host.tags?.includes('online')),
        hasOfflineTag: Boolean(host.tags?.includes('offline')),
        hasDirectoryOnline: typeof dir?.isOnline === 'boolean',
        directoryIsOnline: Boolean(dir?.isOnline),
        hasLiveSessions: Boolean(dir?.sessions && dir.sessions.length > 0),
      });
      const supportsStream = resolveHostStreamCapable(host, dir, undefined, undefined, localIdentity);
      return resolveMacHostListingVisibility({ isOnline, supportsStream }).visible;
    })();
  });
}
