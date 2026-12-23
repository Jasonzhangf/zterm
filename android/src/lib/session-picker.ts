// @policy-table
import { buildHostSemanticReuseKey } from '@zterm/shared';
import { resolveBridgePresetDaemonHostId, type BridgeServerPreset } from './bridge-settings';
import { DEFAULT_BRIDGE_PORT } from './mobile-config';
import { isLikelyTailscaleHost } from './network-target';
import type { Host, Session, TraversalRelayDeviceSnapshot } from './types';
import type { RelayEndpointCandidate, RelayTmuxSessionSnapshot } from '@zterm/shared/relay-directory';
import type { TerminalBackendKind } from '@zterm/shared/protocol';

export interface BridgeTarget {
  bridgeHost: string;
  bridgePort: number;
  daemonHostId?: string;
  authToken?: string;
  relayHostId?: string;
  relayDeviceId?: string;
  tailscaleHost?: string;
  ipv6Host?: string;
  ipv4Host?: string;
  signalUrl?: string;
  transportMode?: 'auto' | 'websocket' | 'webrtc';
  relayEndpointCandidates?: RelayEndpointCandidate[];
  relayTmuxSessions?: RelayTmuxSessionSnapshot[];
  terminalBackend?: TerminalBackendKind;
  expectedSessionIdentity?: string;
}

export type HostDraft = Omit<Host, 'id' | 'createdAt'>;

function resolvePreferredRelayDirectEndpoint(candidates: RelayEndpointCandidate[]) {
const remoteEndpoint = candidates.find((endpoint) =>
    (endpoint.kind === 'tailscale' || endpoint.kind === 'ipv6' || endpoint.kind === 'ipv4')
    && (endpoint.host?.trim() || endpoint.wsUrl?.trim())) || null;
return (remoteEndpoint) ? (() => {
    return remoteEndpoint;
  })() : (() => {
return candidates.find((endpoint) =>
    endpoint.kind === 'lan' && (endpoint.host?.trim() || endpoint.wsUrl?.trim())) || null;
})();
}

export function getRelayRtcEndpointCandidates(candidates: RelayEndpointCandidate[] | undefined) {
  return (candidates || []).filter((endpoint) =>
    endpoint.kind === 'relay-rtc' && endpoint.relayHostId?.trim());
}

function isExplicitRelayRouteHost(host: Pick<Host, 'transportMode'>) {
  return host.transportMode === 'webrtc';
}

export function normalizeBridgeTarget(target?: Partial<BridgeTarget> | null): BridgeTarget {
  return {
    bridgeHost: target?.bridgeHost?.trim() || '',
    bridgePort: target?.bridgePort || DEFAULT_BRIDGE_PORT,
    daemonHostId: target?.daemonHostId?.trim() || target?.relayHostId?.trim() || '',
    authToken: target?.authToken?.trim() || '',
    relayHostId: target?.relayHostId?.trim() || '',
    relayDeviceId: target?.relayDeviceId?.trim() || '',
    tailscaleHost: target?.tailscaleHost?.trim() || '',
    ipv6Host: target?.ipv6Host?.trim() || '',
    ipv4Host: target?.ipv4Host?.trim() || '',
    signalUrl: target?.signalUrl?.trim() || '',
    transportMode: target?.transportMode || 'auto',
    terminalBackend: target?.terminalBackend || 'tmux',
    expectedSessionIdentity: target?.expectedSessionIdentity,
    relayEndpointCandidates: target?.relayEndpointCandidates || [],
    relayTmuxSessions: target?.relayTmuxSessions || [],
  };
}

export function buildBridgeTargetFromHost(host: Host): BridgeTarget {
  const relayEndpointCandidates = host.relayEndpointCandidates || [];
  const preferredDirectEndpoint = host.bridgeHost.trim() || isExplicitRelayRouteHost(host)
    ? null
    : resolvePreferredRelayDirectEndpoint(relayEndpointCandidates);
  const directoryBridgeHost = preferredDirectEndpoint?.host?.trim()
    || preferredDirectEndpoint?.wsUrl?.trim()
    || '';
  const bridgeHost = host.bridgeHost.trim() || directoryBridgeHost;
  const bridgePort = preferredDirectEndpoint?.port || host.bridgePort;
  const relayTruthAuthToken = relayEndpointCandidates
    .find((endpoint) => typeof endpoint.authToken === 'string' && endpoint.authToken.trim().length > 0)
    ?.authToken?.trim() || '';
  return normalizeBridgeTarget({
    bridgeHost,
    bridgePort,
    daemonHostId: host.daemonHostId,
    relayHostId: host.relayHostId || host.daemonHostId,
    relayDeviceId: host.relayDeviceId,
    authToken: relayTruthAuthToken || host.authToken || preferredDirectEndpoint?.authToken,
    tailscaleHost: host.tailscaleHost || (preferredDirectEndpoint?.kind === 'tailscale' ? directoryBridgeHost : ''),
    ipv6Host: host.ipv6Host || (preferredDirectEndpoint?.kind === 'ipv6' ? directoryBridgeHost : ''),
    ipv4Host: host.ipv4Host || (preferredDirectEndpoint?.kind === 'ipv4' || preferredDirectEndpoint?.kind === 'lan' ? directoryBridgeHost : ''),
    signalUrl: host.signalUrl,
    transportMode: host.transportMode,
    terminalBackend: host.terminalBackend,
    expectedSessionIdentity: host.expectedSessionIdentity,
    relayEndpointCandidates,
  });
}

export function findBridgePresetForDaemonHostId(
  presets: BridgeServerPreset[],
  daemonHostId: string,
): BridgeServerPreset | null {
const normalizedDaemonHostId = daemonHostId.trim();
return (!normalizedDaemonHostId) ? (() => {
    return null;
  })() : (() => {
return presets.find((preset) => resolveBridgePresetDaemonHostId(preset) === normalizedDaemonHostId) || null;
})();
}

export function buildDaemonMappedBridgeTarget(
  presets: BridgeServerPreset[],
  input: {
    daemonHostId: string;
    relayDeviceId?: string;
  },
): BridgeTarget | null {
const daemonHostId = input.daemonHostId.trim();
return (!daemonHostId) ? (() => {
    return null;
  })() : (() => {
const preset = findBridgePresetForDaemonHostId(presets, daemonHostId);
return (!preset) ? (() => {
    return null;
  })() : (() => {
return normalizeBridgeTarget({
    bridgeHost: preset.targetHost,
    bridgePort: preset.targetPort,
    daemonHostId,
    authToken: preset.authToken,
    relayHostId: daemonHostId,
    relayDeviceId: input.relayDeviceId?.trim() || '',
  });
})();
})();
}

export function resolveRelayDeviceBridgeTarget(
  presets: BridgeServerPreset[],
  device: TraversalRelayDeviceSnapshot,
): BridgeTarget {
const relayEndpointCandidates = device.daemon.endpoints || [];
const relayTmuxSessions = device.daemon.sessions || [];
const mappedTarget = buildDaemonMappedBridgeTarget(presets, {
    daemonHostId: device.daemon.hostId,
    relayDeviceId: device.deviceId,
  });
const preferredDirectEndpoint = resolvePreferredRelayDirectEndpoint(relayEndpointCandidates);
const relayTruthAuthToken = preferredDirectEndpoint?.authToken?.trim()
    || relayEndpointCandidates.find((endpoint) => typeof endpoint.authToken === 'string' && endpoint.authToken.trim().length > 0)?.authToken?.trim()
    || '';
const relayDeclaresNoAuth = relayEndpointCandidates.length > 0
    && relayEndpointCandidates.every((endpoint) => endpoint.authRequired === false);
return (mappedTarget) ? (() => {
    return normalizeBridgeTarget({
      ...mappedTarget,
      authToken: relayDeclaresNoAuth ? '' : (relayTruthAuthToken || mappedTarget.authToken),
      relayEndpointCandidates,
      relayTmuxSessions,
    });
  })() : (() => {
return normalizeBridgeTarget({
    bridgeHost: preferredDirectEndpoint?.host?.trim()
      || preferredDirectEndpoint?.wsUrl?.trim()
      || '',
    bridgePort: preferredDirectEndpoint?.port || DEFAULT_BRIDGE_PORT,
    daemonHostId: device.daemon.hostId.trim(),
    relayHostId: device.daemon.hostId.trim(),
    relayDeviceId: device.deviceId.trim(),
    authToken: preferredDirectEndpoint?.authToken || '',
    transportMode: 'auto',
    relayEndpointCandidates,
    relayTmuxSessions,
  });
})();
}

export function resolveRelayWebRtcFirstDeviceBridgeTarget(
  presets: BridgeServerPreset[],
  device: TraversalRelayDeviceSnapshot,
): BridgeTarget | null {
const daemonHostId = device.daemon.hostId.trim();
const relayEndpointCandidates = getRelayRtcEndpointCandidates(device.daemon.endpoints || []);
return (!daemonHostId || relayEndpointCandidates.length === 0) ? (() => {
    return null;
  })() : (() => {
const baseTarget = resolveRelayDeviceBridgeTarget(presets, device);
const relayHostId = relayEndpointCandidates.find((endpoint) => endpoint.relayHostId?.trim())?.relayHostId?.trim()
    || daemonHostId;
return normalizeBridgeTarget({
    ...baseTarget,
    daemonHostId,
    relayHostId,
    relayDeviceId: device.deviceId.trim() || baseTarget.relayDeviceId,
    transportMode: 'auto',
    relayEndpointCandidates: device.daemon.endpoints || relayEndpointCandidates,
    relayTmuxSessions: device.daemon.sessions || [],
  });
})();
}

export function buildPreferredTarget(
  presets: BridgeServerPreset[],
  initialTarget?: Partial<BridgeTarget> | null,
  activeSession?: Pick<Session, 'bridgeHost' | 'bridgePort' | 'daemonHostId' | 'authToken'> | null,
): BridgeTarget {
return (activeSession?.bridgeHost?.trim()) ? (() => {
    return normalizeBridgeTarget(activeSession);
  })() : (initialTarget?.bridgeHost?.trim()) ? (() => {
    return normalizeBridgeTarget(initialTarget);
  })() : (presets[0]) ? (() => {
    return normalizeBridgeTarget({
      bridgeHost: presets[0].targetHost,
      bridgePort: presets[0].targetPort,
      authToken: presets[0].authToken,
    });
  })() : (() => {
return normalizeBridgeTarget(initialTarget);
})();
}

export function sortHostsForPicker(hosts: Host[], target?: Partial<BridgeTarget> | null) {
  const bridgeHost = target?.bridgeHost?.trim();
  const bridgePort = target?.bridgePort || DEFAULT_BRIDGE_PORT;

  return [...hosts].sort((a, b) => {
const aTarget = a.bridgeHost === bridgeHost && a.bridgePort === bridgePort ? 1 : 0;
const bTarget = b.bridgeHost === bridgeHost && b.bridgePort === bridgePort ? 1 : 0;
return (aTarget !== bTarget) ? (() => {
      return bTarget - aTarget;
    })() : (() => {
const aTailscale = isLikelyTailscaleHost(a.bridgeHost) ? 1 : 0;
const bTailscale = isLikelyTailscaleHost(b.bridgeHost) ? 1 : 0;
return (aTailscale != bTailscale) ? (() => {
      return bTailscale - aTailscale;
    })() : (a.pinned !== b.pinned) ? (() => {
      return a.pinned ? -1 : 1;
    })() : (() => {
return (b.lastConnected || b.createdAt) - (a.lastConnected || a.createdAt);
})();
})();
});
}

export function findMatchingHost(hosts: Host[], target: BridgeTarget, sessionName: string) {
  const targetBackend = target.terminalBackend || 'tmux';
  const targetReuseKey = buildHostSemanticReuseKey({
    daemonHostId: target.daemonHostId || target.relayHostId,
    relayHostId: target.relayHostId,
    bridgeHost: target.bridgeHost,
    bridgePort: target.bridgePort,
    sessionName,
    terminalBackend: targetBackend,
    expectedSessionIdentity: target.expectedSessionIdentity,
  });
  return hosts.find(
    (host) => (
      (host.terminalBackend || 'tmux') === targetBackend
      && (targetBackend !== 'rex' || host.expectedSessionIdentity === target.expectedSessionIdentity)
      && buildHostSemanticReuseKey(host) === targetReuseKey
    ),
  );
}

function uniqueTags(tags: string[]) {
  return [...new Set(tags.map((tag) => tag.trim()).filter(Boolean))];
}

export function buildDraftFromTmuxSession(
  hosts: Host[],
  presets: BridgeServerPreset[],
  target: BridgeTarget,
  sessionName: string,
): HostDraft {
const existing = findMatchingHost(hosts, target, sessionName);
return (existing) ? (() => {
    const normalizedTarget = normalizeBridgeTarget(target);
    const daemonHostId = normalizedTarget.daemonHostId || normalizedTarget.relayHostId || existing.daemonHostId || existing.relayHostId || '';
    return {
      name: existing.name,
      bridgeHost: normalizedTarget.bridgeHost || existing.bridgeHost,
      bridgePort: normalizedTarget.bridgePort || existing.bridgePort,
      sessionName: sessionName.trim() || existing.sessionName,
      terminalBackend: normalizedTarget.terminalBackend || existing.terminalBackend || 'tmux',
      expectedSessionIdentity: normalizedTarget.expectedSessionIdentity,
      authToken: normalizedTarget.authToken || existing.authToken || '',
      daemonHostId,
      relayHostId: normalizedTarget.relayHostId || normalizedTarget.daemonHostId || existing.relayHostId || existing.daemonHostId || '',
      relayDeviceId: normalizedTarget.relayDeviceId || existing.relayDeviceId,
      tailscaleHost: normalizedTarget.tailscaleHost || existing.tailscaleHost,
      ipv6Host: normalizedTarget.ipv6Host || existing.ipv6Host,
      ipv4Host: normalizedTarget.ipv4Host || existing.ipv4Host,
      signalUrl: normalizedTarget.signalUrl || existing.signalUrl,
      transportMode: normalizedTarget.transportMode || existing.transportMode,
      relayEndpointCandidates: normalizedTarget.relayEndpointCandidates || [],
      authType: 'password',
      password: undefined,
      privateKey: undefined,
      autoCommand: normalizedTarget.terminalBackend === 'rex' ? '' : existing.autoCommand,
      tags: [...existing.tags],
      pinned: existing.pinned,
      lastConnected: existing.lastConnected,
    };
  })() : (() => {
const preset = presets.find((item) => item.targetHost === target.bridgeHost && item.targetPort === target.bridgePort);
const serverLabel = preset?.name?.trim() || target.bridgeHost;
return {
    name: `${serverLabel} · ${sessionName}`,
    bridgeHost: target.bridgeHost,
    bridgePort: target.bridgePort,
    daemonHostId: target.daemonHostId || target.relayHostId || resolveBridgePresetDaemonHostId(preset) || '',
    sessionName,
    authToken: target.authToken || preset?.authToken || '',
    relayHostId: target.relayHostId || resolveBridgePresetDaemonHostId(preset) || '',
    relayDeviceId: target.relayDeviceId || preset?.relayDeviceId || '',
    tailscaleHost: target.tailscaleHost || '',
    ipv6Host: target.ipv6Host || '',
    ipv4Host: target.ipv4Host || '',
    signalUrl: target.signalUrl || '',
    transportMode: target.transportMode || 'auto',
    terminalBackend: target.terminalBackend || 'tmux',
    expectedSessionIdentity: target.expectedSessionIdentity,
    relayEndpointCandidates: target.relayEndpointCandidates || [],
    authType: 'password',
    password: undefined,
    privateKey: undefined,
    autoCommand: '',
    tags: uniqueTags([target.terminalBackend || 'tmux', sessionName, serverLabel, isLikelyTailscaleHost(target.bridgeHost) ? 'tailscale' : 'lan']),
    pinned: false,
    lastConnected: undefined,
  };
})();
}

export function buildCleanDraft(target: BridgeTarget): HostDraft {
  return {
    name: '',
    bridgeHost: target.bridgeHost,
    bridgePort: target.bridgePort,
    daemonHostId: target.daemonHostId || target.relayHostId || '',
    sessionName: '',
    authToken: target.authToken || '',
    relayHostId: target.relayHostId || '',
    relayDeviceId: target.relayDeviceId || '',
    tailscaleHost: target.tailscaleHost || '',
    ipv6Host: target.ipv6Host || '',
    ipv4Host: target.ipv4Host || '',
    signalUrl: target.signalUrl || '',
    transportMode: target.transportMode || 'auto',
    terminalBackend: target.terminalBackend || 'tmux',
    relayEndpointCandidates: target.relayEndpointCandidates || [],
    authType: 'password',
    password: undefined,
    privateKey: undefined,
    autoCommand: '',
    tags: [isLikelyTailscaleHost(target.bridgeHost) ? 'tailscale' : 'lan', target.terminalBackend || 'tmux'],
    pinned: false,
    lastConnected: undefined,
  };
}

export function buildTransientHostFromDraft(draft: HostDraft): Host {
  return {
    ...draft,
    id: crypto.randomUUID(),
    createdAt: Date.now(),
  };
}
