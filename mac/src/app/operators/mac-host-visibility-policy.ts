import { MAC_HOST_ONLINE_RULES, MAC_HOST_STREAM_CAPABILITY_RULES, MAC_HOST_LISTING_VISIBILITY_RULES } from './mac-host-visibility-policy.tables.generated';
// @policy-table
import {
  isLoopbackEndpointHost,
  resolveHostStreamCapability,
  supportsRemoteWindowHost,
  type Host,
} from '@zterm/shared';
import { evalV3ChipCold } from '@zterm/shared/chips/v3-chip-wasm';

export type MacHostRefreshStatus = 'idle' | 'loading' | 'ready' | 'error';

export interface MacLocalHostIdentity {
  readonly daemonHostId?: string;
  readonly deviceId?: string;
}

function evalMacOps<TRes>(req: Record<string, unknown>): TRes {
  return evalV3ChipCold<Record<string, unknown>, TRes>('mac_ops_eval', req);
}

export function isLoopbackBridgeHost(host?: string): boolean {
  return isLoopbackEndpointHost(host ?? null);
}

function normalizeId(id: string | undefined): string {
  return (id ?? '').trim().toLowerCase();
}

function collectNonEmptyId(acc: string[], raw: string | undefined): string[] {
  const norm = normalizeId(raw);
  const push = norm && acc.push(norm);
  void push;
  return acc;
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
  const selfIds = new Set([localIdentity?.daemonHostId, localIdentity?.deviceId].reduce(collectNonEmptyId, []));
  const candidateIds = (localIdentity && [host.daemonHostId, host.relayHostId, host.relayDeviceId].reduce(collectNonEmptyId, [])) || [];
  function inSelf(found: boolean, id: string): boolean {
    return found || selfIds.has(id);
  }
  return isLoopbackBridgeHost(host.bridgeHost || host.targetHost)
    || Boolean(localIdentity && selfIds.size > 0 && candidateIds.reduce(inSelf, false));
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
  const { online } = evalMacOps<{ online: boolean }>({
    op: 'host-online-status',
    ...input,
    refreshStatus: input.refreshStatus ?? 'idle',
    isLoopback: Boolean(input.isLoopback),
  });
  return online;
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

interface PlatformClass {
  readonly isEmpty: boolean;
  readonly isDesktop: boolean;
  readonly isHeadlessOrMobile: boolean;
  readonly isOpenwrt: boolean;
}

export interface MacHostListingVisibilityRule {
  readonly isOnline?: boolean;
  readonly supportsStream?: boolean;
  readonly visible: boolean;
}

export function resolveMacHostListingVisibility(input: {
  readonly isOnline: boolean;
  readonly supportsStream: boolean;
}): { readonly visible: boolean } {
  return evalMacOps<{ visible: boolean }>({
    op: 'host-listing-visibility',
    isOnline: Boolean(input.isOnline),
    supportsStream: Boolean(input.supportsStream),
  });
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

export function findMatchingServerDirectoryEntry(
  host: Host,
  serverDirectoryServers?: readonly MacHostDirectoryLike[],
): MacHostDirectoryLike | undefined {
  const servers = serverDirectoryServers;
  function lookup(): MacHostDirectoryLike | undefined {
    const list = servers!;
    const hostDaemonId = (host.daemonHostId || host.relayHostId)?.trim() || '';
    function byPrimary(found: MacHostDirectoryLike | null, s: MacHostDirectoryLike) {
      return found || ((s.primaryHostId === host.id && s) || null);
    }
    function byId(found: MacHostDirectoryLike | null, s: MacHostDirectoryLike) {
      return found || ((s.id === host.id && s) || null);
    }
    function byDaemon(found: MacHostDirectoryLike | null, s: MacHostDirectoryLike) {
      return found || ((hostDaemonId && (s.daemonHostId || s.relayHostId)?.trim() === hostDaemonId && s) || null);
    }
    function collectEndpoint(acc: MacHostDirectoryLike[], s: MacHostDirectoryLike): MacHostDirectoryLike[] {
      const hit = Boolean(s.targetHost) && s.targetHost === host.bridgeHost && s.targetPort === host.bridgePort;
      const push = hit && acc.push(s);
      void push;
      return acc;
    }
    function byOnlineEndpoint(found: MacHostDirectoryLike | null, s: MacHostDirectoryLike) {
      return found || ((s.isOnline && s) || null);
    }
    const endpoints = list.reduce(collectEndpoint, []);
    const byMatch = list.reduce(byPrimary, null)
      ?? list.reduce(byId, null)
      ?? ((hostDaemonId && list.reduce(byDaemon, null)) || null);
    return byMatch ?? endpoints.reduce(byOnlineEndpoint, null) ?? endpoints[0];
  }
  return (servers && servers.length > 0 && lookup()) || undefined;
}

function hasOnlineRelayMediaApp(
  found: boolean,
  app: { readonly appId?: string; readonly status?: string; readonly capabilities?: readonly string[] },
): boolean {
  const onlineMedia = app.status === 'online'
    && (app.appId === 'zterm-media' || Boolean(app.capabilities?.includes('remote-window-stream')));
  return found || onlineMedia;
}

function hasStreamCapabilityKey(found: boolean, cap: string): boolean {
  const hit = evalMacOps<{ isStreamCap: boolean }>({ op: 'is-stream-cap-key', cap }).isStreamCap;
  return found || hit;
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
  function computeRemote(): boolean {
    const platform = serverDirEntry?.platform ?? host.hostPlatform;
    const daemonVersion = serverDirEntry?.daemonVersion ?? host.hostAppVersion;
    const normalizedVersion = (daemonVersion ?? '').trim().toLowerCase();
    const platformClass = evalMacOps<PlatformClass>({
      op: 'classify-platform',
      platform: platform ?? null,
    });
    const liteName = evalMacOps<{ isLiteOrRouter: boolean }>({
      op: 'is-lite-or-router-name',
      name: host.name || '',
    }).isLiteOrRouter;
    const isLiteOrRouter = normalizedVersion.startsWith('lite-')
      || Boolean(host.tags?.includes('lite'))
      || platformClass.isOpenwrt
      || liteName
      || !supportsRemoteWindowHost({
        hostPlatform: platform,
        hostAppVersion: daemonVersion,
        tags: host.tags,
      });
    const hasArgHealth = typeof healthMediaAvailable === 'boolean';
    const hasDirHealth = typeof serverDirEntry?.healthMediaAvailable === 'boolean';
    const hasHealthMedia = hasArgHealth || hasDirHealth;
    const effectiveHealth = (hasArgHealth && healthMediaAvailable) || (hasDirHealth && serverDirEntry!.healthMediaAvailable) || false;
    const hasRelayMediaOnline = Boolean(relayApps && relayApps.reduce(hasOnlineRelayMediaApp, false));
    const hasCapList = Boolean(host.hostCapabilities && host.hostCapabilities.reduce(hasStreamCapabilityKey, false));
    const hasExplicitMediaCap = Boolean(host.streamControl || hasCapList || hasRelayMediaOnline || serverDirEntry?.supportsStream === true);
    const decided = evalMacOps<{ supported: boolean }>({
      op: 'host-stream-capability',
      isSelfOrLoopback: false,
      isLiteOrRouter,
      hasHealthMedia,
      healthMediaAvailable: Boolean(hasHealthMedia && effectiveHealth),
      hasExplicitMediaCap,
      isDesktopPlatform: platformClass.isDesktop,
      isHeadlessOrMobilePlatform: platformClass.isHeadlessOrMobile,
      hasEmptyPlatformNonLite: platformClass.isEmpty && !isLiteOrRouter,
    }).supported;
    const withHealth = !isLiteOrRouter && resolveHostStreamCapability({
      platform,
      daemonVersion,
      healthMediaAvailable: decided,
    });
    return (hasHealthMedia && withHealth) || (!hasHealthMedia && decided);
  }
  return !isSelfOrLoopback && computeRemote();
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
  function collect(acc: T[], server: T): T[] {
    const liveHealth = healthByServerId?.[server.id];
    const hasLive = typeof liveHealth?.mediaAvailable === 'boolean';
    const supportsStream = (hasLive && Boolean(liveHealth!.mediaAvailable)) || (!hasLive && Boolean(server.supportsStream));
    const visible = !isSelfOrLoopbackHost(server, localIdentity) && resolveMacHostListingVisibility({
      isOnline: server.isOnline,
      supportsStream,
    }).visible;
    const push = visible && acc.push(server);
    void push;
    return acc;
  }
  return servers.reduce(collect, []);
}

export function filterOnlineStreamableHosts(
  hosts: readonly Host[],
  serverDirectoryServers?: readonly MacHostDirectoryLike[],
  localIdentity?: MacLocalHostIdentity | null,
): Host[] {
  function collect(acc: Host[], host: Host): Host[] {
    const dir = findMatchingServerDirectoryEntry(host, serverDirectoryServers);
    const isSelf = isSelfOrLoopbackHost({
      bridgeHost: host.bridgeHost,
      targetHost: dir?.targetHost,
      daemonHostId: dir?.daemonHostId ?? host.daemonHostId,
      relayHostId: dir?.relayHostId ?? host.relayHostId,
      relayDeviceId: host.relayDeviceId,
    }, localIdentity);
    function checkNonSelf(): boolean {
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
    }
    const push = !isSelf && checkNonSelf() && acc.push(host);
    void push;
    return acc;
  }
  return hosts.reduce(collect, []);
}

export { MAC_HOST_ONLINE_RULES, MAC_HOST_STREAM_CAPABILITY_RULES, MAC_HOST_LISTING_VISIBILITY_RULES };
