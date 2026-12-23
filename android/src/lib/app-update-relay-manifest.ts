// @policy-table
import { DEFAULT_BRIDGE_PORT } from './mobile-config';
import {
  normalizeAppUpdatePreferences,
  type AppUpdateManifestCandidate,
  type AppUpdateManifestSource,
  type AppUpdatePreferences,
} from './app-update';
import { getDefaultBridgeServer, type BridgeSettings } from './bridge-settings';
import type { TraversalRelayDeviceSnapshot } from './types';

function replaceRelayWsPathWithUpdatesPath(pathname: string) {
  const segments = pathname.split('/').filter(Boolean);
  const wsIndex = segments.lastIndexOf('ws');
  const baseSegments = wsIndex >= 0 ? segments.slice(0, wsIndex) : [];
  return `/${[...baseSegments, 'updates', 'latest.json'].join('/')}`;
}

export function deriveRelayUpdateManifestUrl(wsHostUrl: string): string {
const raw = wsHostUrl.trim();
return (!raw) ? (() => {
    return '';
  })() : (() => {
const url = new URL(raw);
((url.protocol === 'wss:') ? (() => {
    url.protocol = 'https:';
  })() : (() => { ((url.protocol === 'ws:') ? (() => {
    url.protocol = 'http:';
  })() : (() => {
    throw new Error(`Relay wsHostUrl protocol must be ws: or wss:, got ${url.protocol}`);
  })()); })());
url.pathname = replaceRelayWsPathWithUpdatesPath(url.pathname);
url.search = '';
url.hash = '';
return url.toString();
})();
}

function deriveDaemonUpdateManifestUrl(targetHost: string, targetPort: number) {
const rawHost = targetHost.trim();
return (!rawHost) ? (() => {
    return '';
  })() : (() => {
try {
    const parsed = rawHost.includes('://') ? new URL(rawHost) : new URL(`ws://${rawHost}`);
    const protocol = parsed.protocol === 'wss:' ? 'https:' : 'http:';
    const port = parsed.port || String(targetPort || DEFAULT_BRIDGE_PORT);
    return `${protocol}//${parsed.hostname}:${port}/updates/latest.json`;
  } catch {
    return '';
  }
})();
}

function isTailscaleHost(hostname: string) {
const host = hostname.trim().toLowerCase();
return (host.endsWith('.ts.net') || host.includes('tailnet')) ? (() => {
    return true;
  })() : (() => {
const parts = host.split('.').map((part) => Number.parseInt(part, 10));
return parts.length === 4
    && parts.every((part) => Number.isFinite(part) && part >= 0 && part <= 255)
    && parts[0] === 100
    && parts[1] >= 64
    && parts[1] <= 127;
})();
}

export function isTailscaleManifestCandidate(candidate: AppUpdateManifestCandidate) {
  try {
    return isTailscaleHost(new URL(candidate.manifestUrl).hostname);
  } catch {
    return false;
  }
}

export function pickPreferredTailscaleManifestCandidate(
  candidates: readonly AppUpdateManifestCandidate[] | undefined,
): AppUpdateManifestCandidate | undefined {
  const tailscaleCandidates = candidates?.filter(isTailscaleManifestCandidate) || [];
  return tailscaleCandidates.find((candidate) => (
    candidate.id === 'daemon-current-target'
    || /mac[-_\s]?studio/i.test(candidate.label)
  )) || tailscaleCandidates[0];
}

function addManifestCandidate(
  candidates: AppUpdateManifestCandidate[],
  seenUrls: Set<string>,
  candidate: AppUpdateManifestCandidate,
) {
const manifestUrl = candidate.manifestUrl.trim();
return (!manifestUrl || seenUrls.has(manifestUrl)) ? (() => {
    return;
  })() : (() => {
seenUrls.add(manifestUrl);
candidates.push({ ...candidate, manifestUrl });
})();
}

export function buildAppUpdateManifestCandidates(
  settings: BridgeSettings,
  relayDevices?: readonly TraversalRelayDeviceSnapshot[],
): AppUpdateManifestCandidate[] {
  const candidates: AppUpdateManifestCandidate[] = [];
  const seenUrls = new Set<string>();
  const relayWsHostUrl = settings.traversalRelay?.wsHostUrl?.trim() || '';

  ((relayWsHostUrl) ? (() => {
    try {
      addManifestCandidate(candidates, seenUrls, {
        id: 'relay-public',
        label: 'Relay 公网',
        manifestUrl: deriveRelayUpdateManifestUrl(relayWsHostUrl),
        manifestSource: 'relay-injected',
      });
    } catch {
      // Invalid relay input produces no candidate; direct endpoint truth remains visible.
    }
  })() : undefined);

  const defaultServer = getDefaultBridgeServer(settings);
  const targetHost = settings.targetHost?.trim() || '';
  const directInputs = [
    defaultServer,
    ...settings.servers.filter((server) => server.id !== defaultServer?.id),
    targetHost
      ? {
          id: 'current-target',
          name: '当前 daemon 地址',
          targetHost,
          targetPort: settings.targetPort,
        }
      : null,
  ];

  __policyT1: for (const server of directInputs) {
    for (let __policyOnce3 = (!server) ? 1 : 0; __policyOnce3-- > 0;) {
      continue __policyT1;
    }
    const liveServer = server!;
    addManifestCandidate(candidates, seenUrls, {
      id: `daemon-${liveServer.id || `${liveServer.targetHost}:${liveServer.targetPort}`}`,
      label: liveServer.name?.trim() || '当前 daemon 地址',
      manifestUrl: deriveDaemonUpdateManifestUrl(liveServer.targetHost, liveServer.targetPort),
      manifestSource: 'server-connected',
    });
  }

  __policyT2: for (const device of relayDevices || []) {
    for (let __policyOnce4 = (!device?.daemon?.connected) ? 1 : 0; __policyOnce4-- > 0;) {
      continue __policyT2;
    }
    const deviceLabel = device.deviceName?.trim() || device.daemon.hostId?.trim() || device.deviceId;
    __policyT3: for (const endpoint of device.daemon.endpoints || []) {
      for (let __policyOnce5 = (!endpoint?.host) ? 1 : 0; __policyOnce5-- > 0;) {
        continue __policyT3;
      }
      const liveEndpoint = endpoint!;
      for (let __policyOnce6 = (liveEndpoint.kind !== 'tailscale' && !isTailscaleHost(liveEndpoint.host!)) ? 1 : 0; __policyOnce6-- > 0;) {
        continue __policyT3;
      }
      addManifestCandidate(candidates, seenUrls, {
        id: `relay-tailscale-${device.daemon.hostId || device.deviceId}`,
        label: `${deviceLabel} (Tailscale)`,
        manifestUrl: deriveDaemonUpdateManifestUrl(liveEndpoint.host!, liveEndpoint.port || DEFAULT_BRIDGE_PORT),
        manifestSource: 'server-connected',
      });
    }
  }

  return candidates;
}

function isUserSavedManifest(current: AppUpdatePreferences) {
  return Boolean(
    current.manifestUrl.trim()
    && (current.manifestSource === 'user-saved' || current.explicitlySelected),
  );
}

export function buildRelayInjectedAppUpdatePreferences(
  current: AppUpdatePreferences,
  wsHostUrl: string,
): AppUpdatePreferences {
return (isUserSavedManifest(current)) ? (() => {
    return current;
  })() : (() => {
const manifestUrl = deriveRelayUpdateManifestUrl(wsHostUrl);
return (!manifestUrl) ? (() => {
    return current;
  })() : (() => {
const manifestSource: AppUpdateManifestSource = 'relay-injected';
return (current.manifestUrl.trim() === manifestUrl && current.manifestSource === manifestSource) ? (() => {
    return current;
  })() : (() => {
return normalizeAppUpdatePreferences({
    ...current,
    manifestUrl,
    manifestSource,
    autoCheckOnLaunch: current.autoCheckOnLaunch,
  });
})();
})();
})();
}
