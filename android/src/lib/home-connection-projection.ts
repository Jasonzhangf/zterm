// @policy-pep
import {
  canonicalizeBridgeServerPresets,
  type BridgeServerPreset,
  type BridgeSettings,
} from './bridge-settings';
import { DEFAULT_BRIDGE_PORT } from './mobile-config';
import { resolveRelayDaemonCanonicalHostId } from './relay-account-directory';
import { formatServerDisplayLabel } from './server-identity';
import { resolveRelayDeviceBridgeTarget } from './session-picker';
import { isOnlineTraversalRelayDaemonDevice } from './traversal-relay-devices';
import type { Host, TraversalRelayDeviceSnapshot } from './types';
import type { RelayEndpointCandidate } from '@zterm/shared/relay-directory';

export {
  hasRelayDirectoryTruth,
  listRelayDirectoryTruthDevices,
  mergeRelayPresenceWithDirectoryTruth,
} from './relay-device-stream-runtime';

function getHomeConnectionEndpointKey(input: Pick<Host, 'bridgeHost' | 'bridgePort'>) {
  return `${input.bridgeHost.trim()}:${input.bridgePort || DEFAULT_BRIDGE_PORT}`;
}

function getHomeConnectionDaemonKey(input: Pick<Host, 'bridgeHost' | 'bridgePort' | 'daemonHostId' | 'relayHostId'>) {
  const daemonHostId = (input.daemonHostId || input.relayHostId || '').trim();
  return daemonHostId ? `${daemonHostId}|${getHomeConnectionEndpointKey(input)}` : '';
}

function getHomeConnectionDaemonOwnerKey(input: Pick<Host, 'daemonHostId' | 'relayHostId'>) {
  return (input.daemonHostId || input.relayHostId || '').trim();
}

function getHomeConnectionIdentityKeys(input: Pick<Host, 'bridgeHost' | 'bridgePort' | 'daemonHostId' | 'relayHostId'>) {
  return {
    endpointKey: getHomeConnectionEndpointKey(input),
    daemonKey: getHomeConnectionDaemonKey(input),
    daemonOwnerKey: getHomeConnectionDaemonOwnerKey(input),
  };
}

function shouldReplaceHomeConnection(current: Host, next: Host) {
const currentIsRelayDirectory = (current.tags || []).includes('relay-directory');
const nextIsRelayDirectory = (next.tags || []).includes('relay-directory');
if ((currentIsRelayDirectory !== nextIsRelayDirectory)) return currentIsRelayDirectory && !nextIsRelayDirectory;
{
  const currentIsServer = current.sessionName.trim() === '';
  const nextIsServer = next.sessionName.trim() === '';
    if ((currentIsServer !== nextIsServer)) return nextIsServer;
  if ((current.pinned !== next.pinned)) return next.pinned;
  return Math.max(next.lastConnected || 0, next.createdAt || 0) > Math.max(current.lastConnected || 0, current.createdAt || 0);
}
}

function buildRelayEndpointKey(candidate: RelayEndpointCandidate) {
  return [
    candidate.id.trim(),
    candidate.kind,
    candidate.host?.trim() || '',
    candidate.wsUrl?.trim() || '',
    candidate.relayHostId?.trim() || '',
    String(candidate.port || ''),
  ].join('|');
}

export function hasRelayRtcCandidate(input: Pick<Host, 'relayEndpointCandidates'>) {
  return (input.relayEndpointCandidates || []).some((candidate) => (
    candidate.kind === 'relay-rtc'
    && candidate.relayHostId?.trim()
  ));
}

function mergeRelayEndpointCandidates(
  left: RelayEndpointCandidate[] = [],
  right: RelayEndpointCandidate[] = [],
) {
  const merged = new Map<string, RelayEndpointCandidate>();
  for (const candidate of [...left, ...right]) {
    const key = buildRelayEndpointKey(candidate);
    merged.set(key, candidate);
  }
  return [...merged.values()];
}

function mergeHomeConnectionRouteCandidates(
  base: Host,
  supplement: Host,
  relayEndpointOwnersByHost?: Map<string, Set<string>>,
): Host {
  const routeTruth = (supplement.tags || []).includes('relay-directory')
    ? supplement
    : (base.tags || []).includes('relay-directory')
      ? base
      : null;
  const relayEndpointCandidates = mergeRelayEndpointCandidates(
    base.relayEndpointCandidates || [],
    supplement.relayEndpointCandidates || [],
  );
  const tags = [...new Set([...(base.tags || []), ...(supplement.tags || []).filter((tag) => tag === 'relay-directory')])];
  const routeTruthCandidates = routeTruth?.relayEndpointCandidates || [];
  const routeTruthDaemonId = (routeTruth?.daemonHostId || routeTruth?.relayHostId || '').trim();
  const baseBridgeHost = base.bridgeHost.trim();
  const baseHostOwners = baseBridgeHost ? relayEndpointOwnersByHost?.get(baseBridgeHost) : undefined;
  const baseHostOwnedByAnotherDaemon = Boolean(
    routeTruthDaemonId
    && baseHostOwners
    && baseHostOwners.size > 0
    && !baseHostOwners.has(routeTruthDaemonId),
  );
  const replaceStaleCrossContaminatedBase = Boolean(
    routeTruth
    && routeTruth.bridgeHost.trim()
    && baseHostOwnedByAnotherDaemon,
  );
  const routeTruthDeclaresNoAuth = routeTruthCandidates.length > 0
    && routeTruthCandidates.every((candidate) => candidate.authRequired === false);
  return {
    ...base,
    name: replaceStaleCrossContaminatedBase && routeTruth ? routeTruth.name : base.name,
    bridgeHost: replaceStaleCrossContaminatedBase && routeTruth ? routeTruth.bridgeHost : base.bridgeHost,
    bridgePort: replaceStaleCrossContaminatedBase && routeTruth ? routeTruth.bridgePort : base.bridgePort,
    daemonHostId: routeTruth?.daemonHostId || routeTruth?.relayHostId || base.daemonHostId || supplement.daemonHostId,
    relayHostId: routeTruth?.relayHostId || routeTruth?.daemonHostId || base.relayHostId || supplement.relayHostId || supplement.daemonHostId,
    relayDeviceId: routeTruth?.relayDeviceId || base.relayDeviceId || supplement.relayDeviceId,
    authToken: routeTruthDeclaresNoAuth
      ? ''
      : (routeTruth?.authToken || base.authToken || supplement.authToken),
    tailscaleHost: routeTruth?.tailscaleHost || base.tailscaleHost || supplement.tailscaleHost,
    ipv6Host: routeTruth?.ipv6Host || base.ipv6Host || supplement.ipv6Host,
    ipv4Host: routeTruth?.ipv4Host || base.ipv4Host || supplement.ipv4Host,
    signalUrl: routeTruth?.signalUrl || base.signalUrl || supplement.signalUrl,
    transportMode: routeTruth?.transportMode || base.transportMode || supplement.transportMode,
    relayEndpointCandidates,
    tags,
  };
}

function buildHomeConnectionFromPreset(
  server: BridgeServerPreset,
  relayDevices: TraversalRelayDeviceSnapshot[],
): Host | null {
const bridgeHost = server.targetHost?.trim() || '';
if ((!bridgeHost)) return null;
{
  const bridgePort = Number.isFinite(server.targetPort) ? server.targetPort : DEFAULT_BRIDGE_PORT;
  const daemonHostId = resolveRelayDaemonCanonicalHostId({
      relayHostId: server.relayHostId,
      relayDeviceId: server.relayDeviceId,
      authToken: server.authToken,
      bridgeHost,
      bridgePort,
    }, relayDevices) || server.relayHostId?.trim() || '';
  return {
      id: `bridge-preset:${server.id || `${bridgeHost}:${bridgePort}`}`,
      createdAt: 0,
      name: server.name?.trim() || bridgeHost,
      bridgeHost,
      bridgePort,
      daemonHostId,
      relayHostId: daemonHostId,
      relayDeviceId: server.relayDeviceId,
      sessionName: '',
      authToken: server.authToken || '',
      transportMode: 'auto',
      authType: 'password',
      password: undefined,
      privateKey: undefined,
      tags: ['bridge-server'],
      pinned: false,
      lastConnected: undefined,
      autoCommand: '',
    };
}
}

function buildHomeConnectionFromRelayDevice(
  bridgeSettings: BridgeSettings,
  device: TraversalRelayDeviceSnapshot,
  relayEndpointOwnersByHost?: Map<string, Set<string>>,
): Host | null {
if ((!isOnlineTraversalRelayDaemonDevice(device))) return null;
{
  const target = resolveRelayDeviceBridgeTarget(bridgeSettings.servers, device);
    if ((!target.bridgeHost.trim() && (target.relayEndpointCandidates || []).length === 0)) return null;
  {
    const daemonHostId = target.daemonHostId || target.relayHostId || device.daemon.hostId.trim();
    const targetHostOwners = target.bridgeHost.trim()
        ? relayEndpointOwnersByHost?.get(target.bridgeHost.trim())
        : undefined;
    const targetHostOwnedByAnotherDaemon = Boolean(
        daemonHostId
        && targetHostOwners
        && targetHostOwners.size > 0
        && !targetHostOwners.has(daemonHostId),
      );
    const directEndpoint = (device.daemon.endpoints || []).find(
        (endpoint) => (endpoint.kind === 'tailscale' || endpoint.kind === 'lan' || endpoint.kind === 'ipv4' || endpoint.kind === 'ipv6')
          && endpoint.host?.trim(),
      );
    const resolvedBridgeHost = targetHostOwnedByAnotherDaemon && directEndpoint?.host?.trim()
        ? directEndpoint.host.trim()
        : target.bridgeHost;
    const resolvedBridgePort = targetHostOwnedByAnotherDaemon && directEndpoint?.host?.trim()
        ? (directEndpoint.port || DEFAULT_BRIDGE_PORT)
        : target.bridgePort;
    const name = formatServerDisplayLabel(device.deviceName.trim() || daemonHostId || device.deviceId) || device.deviceId;
    return {
        id: `relay-device:${device.deviceId}:${daemonHostId || resolvedBridgeHost}`,
        createdAt: 0,
        name,
        bridgeHost: resolvedBridgeHost,
        bridgePort: resolvedBridgePort,
        daemonHostId,
        relayHostId: target.relayHostId || daemonHostId,
        relayDeviceId: target.relayDeviceId || device.deviceId,
        sessionName: '',
        authToken: target.authToken || '',
        tailscaleHost: target.tailscaleHost,
        ipv6Host: target.ipv6Host,
        ipv4Host: target.ipv4Host,
        signalUrl: target.signalUrl,
        transportMode: target.transportMode || 'auto',
        relayEndpointCandidates: target.relayEndpointCandidates || [],
        authType: 'password',
        password: undefined,
        privateKey: undefined,
        tags: ['relay-directory'],
        pinned: false,
        lastConnected: Date.parse(device.daemon.lastSeenAt || device.updatedAt || '') || undefined,
        autoCommand: '',
      };
  }
}
}

export function mergeHostWithLatestProjection(
  host: Host,
  latestHosts: Host[],
): Host {
if ((!latestHosts || latestHosts.length === 0)) return host;
{
  const daemonHostId = host.daemonHostId?.trim() || host.relayHostId?.trim() || '';
  const match = (
      daemonHostId
        ? latestHosts.find((candidate) => {
          const candidateDaemonHostId = candidate.daemonHostId?.trim() || candidate.relayHostId?.trim() || '';
          return candidateDaemonHostId && candidateDaemonHostId === daemonHostId;
        })
        : undefined
    ) || latestHosts.find((candidate) => candidate.id === host.id);
    if ((!match)) return host;
  return {
      ...host,
      // The freshest direct endpoints win, but a relay-only entry (empty
      // bridgeHost) must not blank out a working direct bridge host.
      bridgeHost: match.bridgeHost?.trim() || host.bridgeHost,
      bridgePort: match.bridgePort || host.bridgePort,
      tailscaleHost: match.tailscaleHost?.trim() || host.tailscaleHost,
      ipv4Host: match.ipv4Host?.trim() || host.ipv4Host,
      ipv6Host: match.ipv6Host?.trim() || host.ipv6Host,
      signalUrl: match.signalUrl?.trim() || host.signalUrl,
      relayEndpointCandidates: match.relayEndpointCandidates?.length
        ? match.relayEndpointCandidates
        : host.relayEndpointCandidates,
    };
}
}

export function projectHomeSavedConnections(
  hosts: Host[],
  bridgeSettings: BridgeSettings,
  relayDevices: TraversalRelayDeviceSnapshot[],
): Host[] {
  const projected: Host[] = [];
  const endpointIndex = new Map<string, number>();
  const daemonIndex = new Map<string, number>();
  const daemonOwnerIndex = new Map<string, number>();
  const indexConnectionIdentity = (connection: Host, index: number) => {
    const { endpointKey, daemonKey, daemonOwnerKey } = getHomeConnectionIdentityKeys(connection);
        if ((connection.bridgeHost.trim())) {
    endpointIndex.set(endpointKey, index);
    }
    for (const candidate of connection.relayEndpointCandidates || []) {
      const candidateHost = candidate.host?.trim() || '';
            if ((candidateHost)) {
      const candidatePort = Number.isFinite(candidate.port) && (candidate.port || 0) > 0
        ? Number(candidate.port)
        : DEFAULT_BRIDGE_PORT;
      endpointIndex.set(`${candidateHost}:${candidatePort}`, index);
      }
    }
        if ((daemonKey)) {
    daemonIndex.set(daemonKey, index);
    }
        if ((daemonOwnerKey)) {
    daemonOwnerIndex.set(daemonOwnerKey, index);
    }
  };
  const onlineRelayHostIds = new Set(
    relayDevices
      .filter((device) => isOnlineTraversalRelayDaemonDevice(device))
      .map((device) => device.daemon.hostId.trim())
      .filter(Boolean),
  );
  const relayEndpointOwnersByHost = new Map<string, Set<string>>();
  flowLabel1: for (const device of relayDevices) {
        if ((!isOnlineTraversalRelayDaemonDevice(device))) {
      continue flowLabel1; 
    }
    const ownerDaemonId = device.daemon.hostId.trim();
        if ((!ownerDaemonId)) {
      continue flowLabel1; 
    }
    flowLabel2: for (const endpoint of device.daemon.endpoints || []) {
      const host = endpoint.host?.trim();
            if ((!host)) {
        continue flowLabel2; 
      }
      const owners = relayEndpointOwnersByHost.get(host!) ?? new Set<string>();
      owners.add(ownerDaemonId);
      relayEndpointOwnersByHost.set(host!, owners);
    }
  }
  const addConnection = (connection: Host) => {
const { endpointKey, daemonKey, daemonOwnerKey } = getHomeConnectionIdentityKeys(connection);
const hasEndpointKey = connection.bridgeHost.trim().length > 0;
let existingIndex = (
      daemonOwnerKey ? daemonOwnerIndex.get(daemonOwnerKey) : undefined
    ) ?? (
      daemonKey ? daemonIndex.get(daemonKey) : undefined
    );
if ((existingIndex === undefined && hasEndpointKey)) {
  const endpointCandidateIndex = endpointIndex.get(endpointKey);
    if ((endpointCandidateIndex !== undefined)) {
  const candidateOwnerKey = getHomeConnectionDaemonOwnerKey(projected[endpointCandidateIndex]!);
  const bothOnlineDistinct = Boolean(
    daemonOwnerKey
    && candidateOwnerKey
    && daemonOwnerKey !== candidateOwnerKey
    && onlineRelayHostIds.has(daemonOwnerKey)
    && onlineRelayHostIds.has(candidateOwnerKey),
  );
    if ((!bothOnlineDistinct)) {
  existingIndex = endpointCandidateIndex;
  }
  }
}
if ((existingIndex !== undefined)) {
  const current = projected[existingIndex];
    if ((current)) {
  const base = shouldReplaceHomeConnection(current, connection) ? connection : current;
  const supplement = base === current ? connection : current;
  const merged = mergeHomeConnectionRouteCandidates(base, supplement, relayEndpointOwnersByHost);
  projected[existingIndex] = merged;
  indexConnectionIdentity(merged, existingIndex);
  }
  return;
}
{
  const index = projected.length;
  projected.push(connection);
  indexConnectionIdentity(connection, index);
}
};

  hosts.forEach(addConnection);
  const rawServers: BridgeServerPreset[] = Array.isArray(bridgeSettings.servers) ? [...bridgeSettings.servers] : [];
  const canonicalizedServers = canonicalizeBridgeServerPresets(rawServers);
  const rawServerOrder = new Map(rawServers.map((server, index) => [server.id, index]));
  const servers: BridgeServerPreset[] = [...canonicalizedServers.servers].sort((left, right) => {
const leftIndex = rawServerOrder.get(left.id);
const rightIndex = rawServerOrder.get(right.id);
if ((leftIndex !== undefined && rightIndex !== undefined)) return leftIndex - rightIndex;
if ((leftIndex !== undefined)) return -1;
if ((rightIndex !== undefined)) return 1;
return left.name.localeCompare(right.name);
});
  const targetHost = bridgeSettings.targetHost?.trim() || '';
  const targetPort = Number.isFinite(bridgeSettings.targetPort) ? bridgeSettings.targetPort : DEFAULT_BRIDGE_PORT;

    if ((targetHost
    && !servers.some((server) => server.targetHost === targetHost && server.targetPort === targetPort))) {
  servers.push({
    id: `target:${targetHost}:${targetPort}`,
    name: targetHost,
    targetHost,
    targetPort,
    authToken: bridgeSettings.targetAuthToken || '',
  });
  }

  flowLabel3: for (const server of servers) {
    const homeConnection = buildHomeConnectionFromPreset(server, relayDevices);
        if ((!homeConnection)) {
      continue flowLabel3;
    }
    addConnection(homeConnection!);
  }

  flowLabel4: for (const device of relayDevices) {
    const homeConnection = buildHomeConnectionFromRelayDevice(bridgeSettings, device, relayEndpointOwnersByHost);
        if ((!homeConnection)) {
      continue flowLabel4;
    }
    addConnection(homeConnection!);
  }

  return projected;
}
