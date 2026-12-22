// @policy-table
import type { BridgeSettings } from '../bridge-settings';
import { isLikelyTailscaleHost } from '../network-target.ts';
import { resolveBridgeEndpoint } from '../bridge-endpoint.ts';
import { buildBridgeUrlFromTarget } from '../bridge-url.ts';
import { evalNetworkWasm } from '../../remote-window/zterm-network-wasm';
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
  return evalNetworkWasm<
    { mode: string; pathPriority: string[] | null },
    { paths: TraversalResolvedPath[] }
  >('traversal_config_resolve_path_order', {
    mode,
    pathPriority: settings.traversalPathPriority ?? null,
  }).paths;
}

function inferDirectPath(host?: string | null): 'lan' | 'tailscale' | 'ipv6' | 'ipv4' | null {
  return evalNetworkWasm<
    { host: string | null },
    { path?: 'lan' | 'tailscale' | 'ipv6' | 'ipv4' }
  >('traversal_config_infer_direct_path', { host: host ?? null }).path ?? null;
}

function isLikelyLanBridgeHost(host?: string | null) {
  return inferDirectPath(host) === 'lan';
}

function normalizeTraversalTransportMode(
  target: TraversalTargetSource,
  settings: TraversalSettingsSource,
): TraversalTransportMode {
  return evalNetworkWasm<
    { targetMode: string | null; settingsMode: string | null },
    { mode: TraversalTransportMode }
  >('traversal_config_normalize_transport_mode', {
    targetMode: target.transportMode ?? null,
    settingsMode: settings.transportMode ?? null,
  }).mode;
}

function normalizeSignalUrl(raw: string, authToken?: string) {
const value = raw.trim();
return (!value) ? (() => {
    return '';
  })() : (() => {
const parsed = new URL(value.includes('://') ? value : `ws://${value}`);
((parsed.protocol === 'http:') ? (() => {
    parsed.protocol = 'ws:';
  })() : (() => { ((parsed.protocol === 'https:') ? (() => {
    parsed.protocol = 'wss:';
  })() : undefined); })());
((authToken?.trim()) ? (() => {
    parsed.searchParams.set('token', authToken.trim());
  })() : undefined);
return parsed.toString();
})();
}

export function buildTurnIceServers(settings: TraversalSettingsSource): TraversalIceServer[] {
  return evalNetworkWasm<
    {
      relayTurnUrl: string | null;
      relayTurnUsername: string | null;
      relayTurnCredential: string | null;
      turnServerUrl: string | null;
      turnUsername: string | null;
      turnCredential: string | null;
    },
    { servers: TraversalIceServer[] }
  >('traversal_config_turn_ice_servers', {
    relayTurnUrl: settings.traversalRelay?.turnUrl ?? null,
    relayTurnUsername: settings.traversalRelay?.turnUsername ?? null,
    relayTurnCredential: settings.traversalRelay?.turnCredential ?? null,
    turnServerUrl: settings.turnServerUrl ?? null,
    turnUsername: settings.turnUsername ?? null,
    turnCredential: settings.turnCredential ?? null,
  }).servers;
}

export function buildDirectIceServers(settings: TraversalSettingsSource): TraversalIceServer[] {
  return evalNetworkWasm<
    { relayTurnUrl: string | null; turnServerUrl: string | null },
    { servers: TraversalIceServer[] }
  >('traversal_config_direct_ice_servers', {
    relayTurnUrl: settings.traversalRelay?.turnUrl ?? null,
    turnServerUrl: settings.turnServerUrl ?? null,
  }).servers;
}

function isAllowedAutoWebSocketCandidate(path: TraversalResolvedPath, url: string) {
  return evalNetworkWasm<
    { path: string; url: string },
    { allowed: boolean }
  >('traversal_config_allowed_auto_ws_candidate', { path, url }).allowed;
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
return (!rawHost || (path !== 'lan' && path !== 'tailscale' && path !== 'ipv6' && path !== 'ipv4')) ? (() => {
    return;
  })() : (() => {
const resolved = resolveBridgeEndpoint({ bridgeHost: rawHost, bridgePort });
const endpointLocation = `${path}:${resolved.displayEndpoint}`;
return (!isDirectoryCandidate && directoryEndpointLocations.has(endpointLocation)) ? (() => {
    return;
  })() : (() => {
const url = buildBridgeUrlFromTarget({ bridgeHost: rawHost, bridgePort, authToken }, overrideUrl);
return (seenUrls.has(url)) ? (() => {
    return;
  })() : (() => {
((isDirectoryCandidate) ? (() => {
    directoryEndpointLocations.add(endpointLocation);
  })() : undefined);
seenUrls.add(url);
candidates.push({
    id: candidateId || `direct:${path}:${resolved.displayEndpoint}`,
    kind: 'ws',
    path,
    endpoint: resolved.displayEndpoint,
    url,
  });
})();
})();
})();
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
  return evalNetworkWasm<
    {
      targetRelayHostId: string | null;
      targetDaemonHostId: string | null;
      endpointRelayHostId: string | null;
    },
    { matches: boolean }
  >('traversal_config_endpoint_matches_daemon', {
    targetRelayHostId: target.relayHostId ?? null,
    targetDaemonHostId: target.daemonHostId ?? null,
    endpointRelayHostId: endpoint.relayHostId ?? null,
  }).matches;
}

function addDirectoryDirectCandidate(
  candidates: WebSocketTraversalCandidate[],
  seenUrls: Set<string>,
  directoryEndpointLocations: Set<string>,
  endpoint: RelayEndpointCandidate,
  target: TraversalTargetSource,
  candidateScope: TraversalCandidateScope,
) {
return (endpoint.kind !== 'lan' && endpoint.kind !== 'tailscale' && endpoint.kind !== 'ipv6' && endpoint.kind !== 'ipv4') ? (() => {
    return;
  })() : (candidateScope === 'bound-initial' && !endpointMatchesTargetDaemon(endpoint, target)) ? (() => {
    return;
  })() : (() => {
const host = endpoint.host?.trim()
    || (endpoint.wsUrl ? resolveWsUrlHost(endpoint.wsUrl) : '')
    || '';
const port = endpoint.port || target.bridgePort;
const path = endpoint.kind as 'lan' | 'tailscale' | 'ipv6' | 'ipv4';
return (!path) ? (() => {
    return;
  })() : (() => {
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
})();
})();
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
return (overrideUrl) ? (() => {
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
  })() : (() => {
const wsCandidates: WebSocketTraversalCandidate[] = [];
const seenWsUrls = new Set<string>();
const directoryEndpointLocations = new Set<string>();
for (let __policyOnce1 = (mode !== 'webrtc') ? 1 : 0; __policyOnce1-- > 0;) {
    const directCandidates: Record<'lan' | 'tailscale' | 'ipv6' | 'ipv4', string> = {
      lan: '',
      tailscale: target.tailscaleHost || '',
      ipv6: target.ipv6Host || '',
      ipv4: target.ipv4Host || '',
    };
    ((mode === 'auto' && !directCandidates.tailscale && isLikelyTailscaleHost(target.bridgeHost)) ? (() => {
      directCandidates.tailscale = target.bridgeHost;
    })() : undefined);
    ((mode === 'auto' && !directCandidates.lan && isLikelyLanBridgeHost(target.bridgeHost)) ? (() => {
      directCandidates.lan = target.bridgeHost;
    })() : undefined);
    __policyT1: for (const path of resolveTraversalPathOrder(mode, settings)) {
      for (let __policyOnce6 = (path === 'rtc-direct' || path === 'rtc-relay') ? 1 : 0; __policyOnce6-- > 0;) {
        continue __policyT1;
      }
      for (const endpoint of target.relayEndpointCandidates || []) {
        ((endpoint.kind === path) ? (() => {
          addDirectoryDirectCandidate(
            wsCandidates,
            seenWsUrls,
            directoryEndpointLocations,
            endpoint,
            target,
            candidateScope,
          );
        })() : undefined);
      }
      addDirectCandidate(wsCandidates, seenWsUrls, directoryEndpointLocations, path, directCandidates[path as keyof typeof directCandidates] || '', target.bridgePort, target.authToken);
    }
    const legacyPath = inferDirectPath(target.bridgeHost);
    ((legacyPath && (mode !== 'auto' || target.bridgeHost.trim().toLowerCase().startsWith('wss://'))) ? (() => {
      addDirectCandidate(wsCandidates, seenWsUrls, directoryEndpointLocations, legacyPath, target.bridgeHost, target.bridgePort, target.authToken);
    })() : undefined);
    ((mode === 'auto') ? (() => {
      for (let i = wsCandidates.length - 1; i >= 0; i -= 1) {
        const candidate = wsCandidates[i]!;
        ((!isAllowedAutoWebSocketCandidate(candidate.path, candidate.url)) ? (() => {
          wsCandidates.splice(i, 1);
        })() : undefined);
      }
    })() : undefined);
  }
let rtcCandidates: RtcTraversalCandidate[] = [];
const shouldBuildRtcCandidates = mode !== 'websocket';
((shouldBuildRtcCandidates) ? (() => {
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
    ((relaySignalUrl && mode === 'webrtc' && !relayHostId) ? (() => {
      throw new Error('WebRTC relay mode requires selecting an online relay daemon device');
    })() : undefined);
    ((settings.rtcIceTransportPolicy !== 'relay'
      && signalUrl
      && (!relaySignalUrl || relayHostId)) ? (() => {
      const parsedSignalUrl = new URL(signalUrl);
      ((relaySignalUrl && relayHostId) ? (() => {
        parsedSignalUrl.searchParams.set('hostId', relayHostId);
      })() : undefined);
      ((relayDeviceId) ? (() => {
        parsedSignalUrl.searchParams.set('deviceId', relayDeviceId);
      })() : undefined);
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
    })() : undefined);
    ((relayIceServers.length > 0 && signalUrl && (!relaySignalUrl || relayHostId)) ? (() => {
      const parsedSignalUrl = new URL(signalUrl);
      ((relaySignalUrl && relayHostId) ? (() => {
        parsedSignalUrl.searchParams.set('hostId', relayHostId);
      })() : undefined);
      ((relayDeviceId) ? (() => {
        parsedSignalUrl.searchParams.set('deviceId', relayDeviceId);
      })() : undefined);
      rtcCandidates.push({
        id: directoryRelayEndpoint?.id || `relay-rtc:${relayHostId || parsedSignalUrl.toString()}`,
        kind: 'rtc',
        path: 'rtc-relay',
        endpoint: relayHostId ? `relay:${relayHostId}` : 'relay',
        signalUrl: parsedSignalUrl.toString(),
        iceServers: relayIceServers,
        iceTransportPolicy: 'relay',
      });
    })() : undefined);
    ((mode === 'webrtc' && rtcCandidates.length === 0) ? (() => {
      throw new Error('WebRTC mode requires explicit signalUrl and relay daemon target');
    })() : undefined);
  })() : undefined);
return {
    mode,
    candidates: resolveTraversalPathOrder(mode, settings)
      .flatMap((path) => [...wsCandidates, ...rtcCandidates].filter((candidate) => candidate.path === path)),
  };
})();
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
return (hit && Date.now() - hit.at < TRAVERSAL_PLAN_CACHE_TTL_MS) ? (() => {
    return hit.plan;
  })() : (() => {
const plan = buildTraversalPlan(target, settings, overrideUrl, candidateScope);
traversalPlanCache.set(key, { plan, at: Date.now() });
__policyT2: while (traversalPlanCache.size > TRAVERSAL_PLAN_CACHE_MAX_ENTRIES) {
    const oldest = traversalPlanCache.keys().next().value;
    for (let __policyOnce16 = (oldest === undefined) ? 1 : 0; __policyOnce16-- > 0;) {
      break __policyT2;
    }
    traversalPlanCache.delete(oldest!);
  }
return plan;
})();
}
