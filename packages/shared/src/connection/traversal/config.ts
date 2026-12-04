import type { BridgeSettings } from '../bridge-settings';
import { resolveBridgeEndpoint } from '../bridge-endpoint.ts';
import { buildBridgeUrlFromTarget } from '../bridge-url.ts';
import { isLikelyTailscaleHost } from '../network-target.ts';
import { isLoopbackHost, isPrivateLanIpv4Host, parseEndpointHost } from './endpoint-host.ts';
import { DEFAULT_TRAVERSAL_PATH_PRIORITY, normalizeTraversalPathPriority } from './policy.ts';
import type { Host } from '../types';
import type { RelayEndpointCandidate } from '../relay-directory';
import type {
  RtcTraversalCandidate,
  TraversalCandidateScope,
  TraversalIceServer,
  TraversalPlanCandidate,
  TraversalResolvedPath,
  TraversalSettingsSource,
  TraversalTargetSource,
  TraversalTransportMode,
  WebSocketTraversalCandidate,
} from './types';

export const AUTO_TRIAL_WEBSOCKET_PATH_PRIORITY: TraversalResolvedPath[] = [
  'lan',
  'tailscale',
];

function resolveTraversalPathOrder(
  mode: TraversalTransportMode,
  settings: TraversalSettingsSource,
) {
  if (mode === 'auto') {
    return DEFAULT_TRAVERSAL_PATH_PRIORITY;
  }
  return normalizeTraversalPathPriority(settings.traversalPathPriority || DEFAULT_TRAVERSAL_PATH_PRIORITY);
}

function isLikelyIpv6Host(host?: string | null) {
  const value = host?.trim() || '';
  if (!value) {
    return false;
  }
  if (value.startsWith('[') && value.endsWith(']')) {
    return true;
  }
  if (value.includes('://')) {
    try {
      const parsed = new URL(value);
      return parsed.hostname.includes(':');
    } catch (error) {
      console.warn('[traversal-config] Failed to parse IPv6 host candidate:', { host: value, error });
      return false;
    }
  }
  return value.includes(':') && !value.includes('.');
}

function inferDirectPath(host?: string | null): 'lan' | 'tailscale' | 'ipv6' | 'ipv4' | null {
  const value = host?.trim() || '';
  if (!value) {
    return null;
  }
  if (isLikelyTailscaleHost(value)) {
    return 'tailscale';
  }
  if (isPrivateLanIpv4Host(parseEndpointHost(value)) || isLoopbackHost(value)) {
    return 'lan';
  }
  if (isLikelyIpv6Host(value)) {
    return 'ipv6';
  }
  return 'ipv4';
}

function isLikelyLanBridgeHost(host?: string | null) {
  return inferDirectPath(host) === 'lan';
}

function normalizeTraversalTransportMode(
  target: TraversalTargetSource,
  settings: TraversalSettingsSource,
): TraversalTransportMode {
  if (target.transportMode === 'websocket' || target.transportMode === 'webrtc') {
    return target.transportMode;
  }
  if (settings.transportMode === 'websocket' || settings.transportMode === 'webrtc') {
    return settings.transportMode;
  }
  return 'auto';
}

function normalizeSignalUrl(raw: string, authToken?: string) {
  const value = raw.trim();
  if (!value) {
    return '';
  }

  const parsed = new URL(value.includes('://') ? value : `ws://${value}`);
  if (parsed.protocol === 'http:') {
    parsed.protocol = 'ws:';
  } else if (parsed.protocol === 'https:') {
    parsed.protocol = 'wss:';
  }
  if (authToken?.trim()) {
    parsed.searchParams.set('token', authToken.trim());
  }
  return parsed.toString();
}

export function buildTurnIceServers(settings: TraversalSettingsSource): TraversalIceServer[] {
  const turnUrl = settings.traversalRelay?.turnUrl?.trim() || settings.turnServerUrl?.trim() || '';
  if (!turnUrl) {
    return [];
  }
  return [{
    urls: turnUrl,
    username: settings.traversalRelay?.turnUsername?.trim() || settings.turnUsername?.trim() || undefined,
    credential: settings.traversalRelay?.turnCredential || settings.turnCredential || undefined,
  }];
}

const PUBLIC_UDP_HOLE_PUNCH_STUN_HOSTS: readonly string[] = [
  'stun:stun.l.google.com:19302',
  'stun:stun1.l.google.com:19302',
  'stun:stun2.l.google.com:19302',
  'stun:stun.cloudflare.com:3478',
];

export function buildDirectIceServers(settings: TraversalSettingsSource): TraversalIceServer[] {
  const servers: TraversalIceServer[] = [];
  const turnUrl = settings.traversalRelay?.turnUrl?.trim() || settings.turnServerUrl?.trim() || '';
  if (turnUrl) {
    const stunUrl = turnUrl
      .replace(/^turns:/i, 'stuns:')
      .replace(/^turn:/i, 'stun:')
      .replace(/\?.*$/, '');
    if (stunUrl !== turnUrl && /^stuns?:/i.test(stunUrl)) {
      servers.push({ urls: stunUrl });
    }
  }
  for (const url of PUBLIC_UDP_HOLE_PUNCH_STUN_HOSTS) {
    servers.push({ urls: url });
  }
  return servers;
}

function isAllowedAutoWebSocketCandidate(path: TraversalResolvedPath, url: string) {
  if (path === 'lan' || path === 'tailscale') {
    return true;
  }
  try {
    const parsed = new URL(url);
    if (parsed.protocol === 'wss:') {
      return true;
    }
    const hostname = parsed.hostname.replace(/^\[(.*)\]$/, '$1').toLowerCase();
    return isPrivateLanIpv4Host(hostname) || isLoopbackHost(hostname);
  } catch {
    return false;
  }
}

function addDirectCandidate(
  candidates: WebSocketTraversalCandidate[],
  seenUrls: Set<string>,
  directoryEndpointLocations: Set<string>,
  path: TraversalResolvedPath,
  bridgeHost: string,
  bridgePort: number,
  authToken?: string,
  overrideUrl?: string,
  candidateId?: string,
  isDirectoryCandidate = false,
) {
  const rawHost = bridgeHost.trim();
  if (!rawHost || (path !== 'lan' && path !== 'tailscale' && path !== 'ipv6' && path !== 'ipv4')) {
    return;
  }
  const resolved = resolveBridgeEndpoint({ bridgeHost: rawHost, bridgePort });
  const endpointLocation = `${path}:${resolved.displayEndpoint}`;
  if (!isDirectoryCandidate && directoryEndpointLocations.has(endpointLocation)) {
    return;
  }
  const url = buildBridgeUrlFromTarget({ bridgeHost: rawHost, bridgePort, authToken }, overrideUrl);
  if (seenUrls.has(url)) {
    return;
  }
  if (isDirectoryCandidate) {
    directoryEndpointLocations.add(endpointLocation);
  }
  seenUrls.add(url);
  candidates.push({
    id: candidateId || `direct:${path}:${resolved.displayEndpoint}`,
    kind: 'ws',
    path,
    endpoint: resolved.displayEndpoint,
    url,
  });
}

function resolveWsUrlHost(value: string) {
  try {
    const parsed = new URL(value);
    return parsed.host || parsed.hostname;
  } catch {
    return '';
  }
}

function resolveTargetDaemonHostId(target: TraversalTargetSource) {
  return target.relayHostId?.trim() || target.daemonHostId?.trim() || '';
}

function endpointMatchesTargetDaemon(
  endpoint: RelayEndpointCandidate,
  target: TraversalTargetSource,
) {
  const targetDaemonHostId = resolveTargetDaemonHostId(target);
  const endpointDaemonHostId = endpoint.relayHostId?.trim() || '';
  return !targetDaemonHostId || !endpointDaemonHostId || targetDaemonHostId === endpointDaemonHostId;
}

function addDirectoryDirectCandidate(
  candidates: WebSocketTraversalCandidate[],
  seenUrls: Set<string>,
  directoryEndpointLocations: Set<string>,
  endpoint: RelayEndpointCandidate,
  target: TraversalTargetSource,
  candidateScope: TraversalCandidateScope,
) {
  if (endpoint.kind !== 'lan' && endpoint.kind !== 'tailscale' && endpoint.kind !== 'ipv6' && endpoint.kind !== 'ipv4') {
    return;
  }
  if (candidateScope === 'bound-initial' && !endpointMatchesTargetDaemon(endpoint, target)) {
    return;
  }
  const host = endpoint.host?.trim()
    || (endpoint.wsUrl ? resolveWsUrlHost(endpoint.wsUrl) : '')
    || '';
  const port = endpoint.port || target.bridgePort;
  const path = endpoint.kind as 'lan' | 'tailscale' | 'ipv6' | 'ipv4';
  if (!path) {
    return;
  }
  addDirectCandidate(
    candidates,
    seenUrls,
    directoryEndpointLocations,
    path,
    host,
    port,
    endpoint.authToken || target.authToken,
    endpoint.wsUrl,
    endpoint.id,
    true,
  );
}

function resolveDirectoryRtcDirectEndpoint(
  target: TraversalTargetSource,
  candidateScope: TraversalCandidateScope,
) {
  const targetDaemonHostId = resolveTargetDaemonHostId(target);
  return target.relayEndpointCandidates
    ?.find((endpoint) => endpoint.kind === 'rtc-direct'
      && endpoint.relayHostId?.trim()
      && (
        candidateScope !== 'bound-initial'
        || !targetDaemonHostId
        || endpoint.relayHostId.trim() === targetDaemonHostId
      )) || null;
}

function resolveDirectoryRelayEndpoint(
  target: TraversalTargetSource,
  candidateScope: TraversalCandidateScope,
) {
  const targetDaemonHostId = resolveTargetDaemonHostId(target);
  return target.relayEndpointCandidates
    ?.find((endpoint) => endpoint.kind === 'relay-rtc'
      && endpoint.relayHostId?.trim()
      && (
        candidateScope !== 'bound-initial'
        || !targetDaemonHostId
        || endpoint.relayHostId.trim() === targetDaemonHostId
      )) || null;
}

export function buildTraversalPlan(
  target: TraversalTargetSource,
  settings: TraversalSettingsSource,
  overrideUrl?: string,
  candidateScope: TraversalCandidateScope = 'mode-default',
): {
  mode: TraversalTransportMode;
  candidates: TraversalPlanCandidate[];
} {
  const mode = normalizeTraversalTransportMode(target, settings);

  if (overrideUrl) {
    return {
      mode,
      candidates: [{
        id: `override:${overrideUrl}`,
        kind: 'ws',
        path: inferDirectPath(target.bridgeHost) || 'ipv4',
        endpoint: overrideUrl,
        url: buildBridgeUrlFromTarget({
          bridgeHost: target.bridgeHost,
          bridgePort: target.bridgePort,
          authToken: target.authToken,
        }, overrideUrl),
      }],
    };
  }

  const wsCandidates: WebSocketTraversalCandidate[] = [];
  const seenWsUrls = new Set<string>();
  const directoryEndpointLocations = new Set<string>();

  if (mode !== 'webrtc') {
    const directCandidates: Record<'lan' | 'tailscale' | 'ipv6' | 'ipv4', string> = {
      lan: '',
      tailscale: target.tailscaleHost || '',
      ipv6: target.ipv6Host || '',
      ipv4: target.ipv4Host || '',
    };
    if (mode === 'auto' && !directCandidates.tailscale && isLikelyTailscaleHost(target.bridgeHost)) {
      directCandidates.tailscale = target.bridgeHost;
    }
    if (mode === 'auto' && !directCandidates.lan && isLikelyLanBridgeHost(target.bridgeHost)) {
      directCandidates.lan = target.bridgeHost;
    }
    for (const path of resolveTraversalPathOrder(mode, settings)) {
      if (path === 'rtc-direct' || path === 'rtc-relay') {
        continue;
      }
      for (const endpoint of target.relayEndpointCandidates || []) {
        if (
          endpoint.kind === path
        ) {
          addDirectoryDirectCandidate(
            wsCandidates,
            seenWsUrls,
            directoryEndpointLocations,
            endpoint,
            target,
            candidateScope,
          );
        }
      }
      addDirectCandidate(wsCandidates, seenWsUrls, directoryEndpointLocations, path, directCandidates[path as keyof typeof directCandidates] || '', target.bridgePort, target.authToken);
    }
    const legacyPath = inferDirectPath(target.bridgeHost);
    if (legacyPath && (mode !== 'auto' || target.bridgeHost.trim().toLowerCase().startsWith('wss://'))) {
      addDirectCandidate(wsCandidates, seenWsUrls, directoryEndpointLocations, legacyPath, target.bridgeHost, target.bridgePort, target.authToken);
    }
    if (mode === 'auto') {
      for (let i = wsCandidates.length - 1; i >= 0; i -= 1) {
        const candidate = wsCandidates[i]!;
        if (!isAllowedAutoWebSocketCandidate(candidate.path, candidate.url)) {
          wsCandidates.splice(i, 1);
        }
      }
    }
  }

  let rtcCandidates: RtcTraversalCandidate[] = [];
  const shouldBuildRtcCandidates = mode !== 'websocket';
  if (shouldBuildRtcCandidates) {
    const relaySignalUrl = settings.traversalRelay?.wsClientUrl?.trim() || '';
    const relayAccessToken = settings.traversalRelay?.accessToken?.trim() || '';
    const relayDeviceId = settings.traversalRelay?.deviceId?.trim() || '';
    const directoryRtcDirectEndpoint = resolveDirectoryRtcDirectEndpoint(target, candidateScope);
    const directoryRelayEndpoint = resolveDirectoryRelayEndpoint(target, candidateScope);
    const relayHostId = target.relayHostId?.trim()
      || target.daemonHostId?.trim()
      || directoryRtcDirectEndpoint?.relayHostId?.trim()
      || directoryRelayEndpoint?.relayHostId?.trim()
      || '';
    const relayIceServers = buildTurnIceServers(settings);
    const directIceServers = buildDirectIceServers(settings);
    const signalUrl = normalizeSignalUrl(
      relaySignalUrl || target.signalUrl?.trim() || settings.signalUrl?.trim() || '',
      relaySignalUrl ? relayAccessToken : target.authToken,
    );
    if (relaySignalUrl && mode === 'webrtc' && !relayHostId) {
      throw new Error('WebRTC relay mode requires selecting an online relay daemon device');
    }
    if (
      settings.rtcIceTransportPolicy !== 'relay'
      && signalUrl
      && (!relaySignalUrl || relayHostId)
    ) {
      const parsedSignalUrl = new URL(signalUrl);
      if (relaySignalUrl && relayHostId) {
        parsedSignalUrl.searchParams.set('hostId', relayHostId);
      }
      if (relayDeviceId) {
        parsedSignalUrl.searchParams.set('deviceId', relayDeviceId);
      }
      rtcCandidates.push({
        id: directoryRtcDirectEndpoint?.id || (relayHostId ? `rtc-direct:${relayHostId}` : `rtc-direct:${parsedSignalUrl.toString()}`),
        kind: 'rtc',
        path: 'rtc-direct',
        endpoint: directoryRtcDirectEndpoint?.host && directoryRtcDirectEndpoint.port
          ? `${directoryRtcDirectEndpoint.host}:${directoryRtcDirectEndpoint.port}`
          : relayHostId
            ? `rtc-direct:${relayHostId}`
            : 'rtc-direct',
        signalUrl: parsedSignalUrl.toString(),
        iceServers: directIceServers,
        iceTransportPolicy: 'all',
      });
    }
    if (relayIceServers.length > 0 && signalUrl && (!relaySignalUrl || relayHostId)) {
      const parsedSignalUrl = new URL(signalUrl);
      if (relaySignalUrl && relayHostId) {
        parsedSignalUrl.searchParams.set('hostId', relayHostId);
      }
      if (relayDeviceId) {
        parsedSignalUrl.searchParams.set('deviceId', relayDeviceId);
      }
      rtcCandidates.push({
        id: directoryRelayEndpoint?.id || `relay-rtc:${relayHostId || parsedSignalUrl.toString()}`,
        kind: 'rtc',
        path: 'rtc-relay',
        endpoint: relayHostId ? `relay:${relayHostId}` : 'relay',
        signalUrl: parsedSignalUrl.toString(),
        iceServers: relayIceServers,
        iceTransportPolicy: 'relay',
      });
    }
    if (mode === 'webrtc' && rtcCandidates.length === 0) {
      throw new Error('WebRTC mode requires explicit signalUrl and relay daemon target');
    }
  }

  return {
    mode,
    candidates: resolveTraversalPathOrder(mode, settings)
      .flatMap((path) => [...wsCandidates, ...rtcCandidates].filter((candidate) => candidate.path === path)),
  };
}

export function resolveTraversalConfigFromHost(
  host: Host,
  settings: BridgeSettings,
) {
  return {
    target: {
      bridgeHost: host.bridgeHost,
      bridgePort: host.bridgePort,
      authToken: host.authToken,
      daemonHostId: host.daemonHostId,
      relayHostId: host.relayHostId,
      tailscaleHost: host.tailscaleHost,
      ipv6Host: host.ipv6Host,
      ipv4Host: host.ipv4Host,
      relayEndpointCandidates: host.relayEndpointCandidates,
      signalUrl: host.signalUrl,
      transportMode: host.transportMode,
    } satisfies TraversalTargetSource,
    settings: {
      signalUrl: settings.signalUrl,
      turnServerUrl: settings.turnServerUrl,
      turnUsername: settings.turnUsername,
      turnCredential: settings.turnCredential,
      transportMode: settings.transportMode,
      traversalPathPriority: settings.traversalPathPriority,
      traversalRelay: settings.traversalRelay,
    } satisfies TraversalSettingsSource,
  };
}

/**
 * Short-TTL cache for traversal plans (P2: candidate list caching).
 *
 * A plan only depends on (target, settings, overrideUrl) - all static per
 * host - so rebuilding it on every TraversalSocket construction (e.g. a quick
 * reconnect burst) is pure waste. Route health is NOT part of the plan: it is
 * consulted per attempt by selectBestTraversalRoute, so caching the plan does
 * not stale health semantics.
 */
const TRAVERSAL_PLAN_CACHE_TTL_MS = 5000;
const TRAVERSAL_PLAN_CACHE_MAX_ENTRIES = 32;

type TraversalPlanCacheEntry = {
  plan: ReturnType<typeof buildTraversalPlan>;
  at: number;
};

const traversalPlanCache = new Map<string, TraversalPlanCacheEntry>();

function buildTraversalPlanCacheKey(
  target: TraversalTargetSource,
  settings: TraversalSettingsSource,
  overrideUrl?: string,
  candidateScope: TraversalCandidateScope = 'mode-default',
) {
  const stableTarget = target.relayEndpointCandidates
    ? {
        ...target,
        relayEndpointCandidates: target.relayEndpointCandidates.map(
          ({ lastSeenAt: _lastSeenAt, ...rest }) => rest,
        ),
      }
    : target;
  return JSON.stringify([stableTarget, settings, overrideUrl ?? null, candidateScope]);
}

export function clearTraversalPlanCache() {
  traversalPlanCache.clear();
}

export function buildTraversalPlanCached(
  target: TraversalTargetSource,
  settings: TraversalSettingsSource,
  overrideUrl?: string,
  candidateScope: TraversalCandidateScope = 'mode-default',
) {
  const key = buildTraversalPlanCacheKey(target, settings, overrideUrl, candidateScope);
  const hit = traversalPlanCache.get(key);
  if (hit && Date.now() - hit.at < TRAVERSAL_PLAN_CACHE_TTL_MS) {
    return hit.plan;
  }
  const plan = buildTraversalPlan(target, settings, overrideUrl, candidateScope);
  traversalPlanCache.set(key, { plan, at: Date.now() });
  while (traversalPlanCache.size > TRAVERSAL_PLAN_CACHE_MAX_ENTRIES) {
    const oldest = traversalPlanCache.keys().next().value;
    if (oldest === undefined) {
      break;
    }
    traversalPlanCache.delete(oldest);
  }
  return plan;
}
