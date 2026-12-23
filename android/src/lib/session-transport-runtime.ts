// @policy-table
import { DEFAULT_BRIDGE_PORT } from './mobile-config';
import type { Host } from './types';
import type { BridgeTransportSocket, TraversalDiagnostics } from './traversal/types';
import {
  bindTerminalChannelSession,
  clearTerminalChannelSession,
  createTerminalChannelMuxStore,
  getSessionTerminalChannel,
  removeSessionTerminalChannel,
  getTerminalChannelsForTarget,
  resetTerminalChannelInputReadiness,
  updateSessionTerminalChannelState,
  type SessionTerminalChannelRuntime,
  type TerminalChannelMuxStore,
} from './terminal-channel-mux-runtime';

type TransportTargetKeyHost = Pick<Host, 'bridgeHost' | 'bridgePort' | 'authToken'> & Partial<Pick<
  Host,
  | 'daemonHostId'
  | 'relayHostId'
  | 'relayDeviceId'
  | 'tailscaleHost'
  | 'ipv6Host'
  | 'ipv4Host'
  | 'relayEndpointCandidates'
  | 'signalUrl'
  | 'transportMode'
>>;

export type SessionTransportHost = Host & {
  readonly expectedSessionIdentity?: string;
};

export interface SessionTransportRuntime {
  sessionId: string;
  targetKey: string;
  host: SessionTransportHost;
  activeSocket: BridgeTransportSocket | null;
  supersededSockets: BridgeTransportSocket[];
  channelId: string | null;
  requestedTerminalGeometry: {
    cols?: number | null;
    rows?: number | null;
    widthMode?: 'adaptive-phone' | 'mirror-fixed';
  } | null;
}

export type SessionTransportSocketState = 'missing' | 'connecting' | 'open' | 'closing' | 'closed' | 'unknown';

export interface SessionTransportResource {
  sessionId: string;
  runtime: SessionTransportRuntime | null;
  targetRuntime: TargetTransportRuntime | null;
  targetKey: string | null;
  host: SessionTransportHost | null;
  socket: BridgeTransportSocket | null;
  socketReadyState: number | null;
  socketState: SessionTransportSocketState;
  controlSocket: BridgeTransportSocket | null;
  requestedTerminalGeometry: SessionTransportRuntime['requestedTerminalGeometry'] | null;
  terminalSocket: BridgeTransportSocket | null;
  channel: SessionTerminalChannelRuntime | null;
}

export interface TargetTransportRuntime {
  key: string;
  daemonTargetId: string;
  routeCandidateKey: string;
  routeGeneration: number;
  bridgeHost: string;
  bridgePort: number;
  authToken: string;
  controlTransport: BridgeTransportSocket | null;
  terminalTransport: BridgeTransportSocket | null;
  terminalMuxReady: boolean;
  sessionIds: string[];
}

export interface SessionTransportRuntimeStore {
  targets: Map<string, TargetTransportRuntime>;
  sessions: Map<string, SessionTransportRuntime>;
  terminalChannels: TerminalChannelMuxStore;
}

function maybeDeleteEmptyTargetRuntime(
  store: SessionTransportRuntimeStore,
  targetKey: string,
) {
const targetRuntime = store.targets.get(targetKey) || null;
return (!targetRuntime) ? (() => {
    return;
  })() : (targetRuntime.sessionIds.length > 0
    || targetRuntime.controlTransport
    || targetRuntime.terminalTransport
    || (store.terminalChannels.targets.get(targetKey)?.channels.size ?? 0) > 0) ? (() => {
    return;
  })() : (() => {
store.targets.delete(targetKey);
store.terminalChannels.targets.delete(targetKey);
})();
}

function normalizeAuthToken(authToken: string | undefined) {
  return typeof authToken === 'string' ? authToken.trim() : '';
}

function normalizeKeyText(value: string | undefined | null) {
  return typeof value === 'string' ? value.trim() : '';
}

function encodeKeyPart(value: string | undefined | null) {
  return encodeURIComponent(normalizeKeyText(value));
}

function normalizeEndpointCandidateForTargetKey(
  candidate: NonNullable<Host['relayEndpointCandidates']>[number],
) {
  const parts = [
    `kind=${encodeKeyPart(candidate.kind)}`,
  ];
  (('host' in candidate) ? (() => {
    parts.push(`host=${encodeKeyPart(candidate.host)}`);
  })() : undefined);
  (('port' in candidate) ? (() => {
    const port = Number.isFinite(candidate.port) ? Math.max(1, Math.floor(candidate.port || 0)) : 0;
    parts.push(`port=${port}`);
  })() : undefined);
  (('wsUrl' in candidate) ? (() => {
    parts.push(`ws=${encodeKeyPart(candidate.wsUrl)}`);
  })() : undefined);
  (('relayHostId' in candidate) ? (() => {
    parts.push(`relayHost=${encodeKeyPart(candidate.relayHostId)}`);
  })() : undefined);
  return parts.join(',');
}

function normalizeEndpointCandidatesForTargetKey(candidates: Host['relayEndpointCandidates'] | undefined) {
  // Traversal chooses the path order separately and tries candidates within each path in directory order.
  return [...(candidates ?? [])]
    .sort((left, right) => left.kind.localeCompare(right.kind))
    .map(normalizeEndpointCandidateForTargetKey)
    .join(';');
}

function normalizePort(port: number | undefined | null) {
  return Math.max(1, Math.floor(port || DEFAULT_BRIDGE_PORT));
}

function normalizeHostForRuntime(host: SessionTransportHost): SessionTransportHost {
  return {
    ...host,
    bridgeHost: host.bridgeHost.trim(),
    bridgePort: Math.max(1, Math.floor(host.bridgePort || DEFAULT_BRIDGE_PORT)),
    authToken: normalizeAuthToken(host.authToken) || undefined,
    sessionName: host.sessionName.trim(),
  };
}

export function buildTransportTargetKey(host: TransportTargetKeyHost) {
const normalizedHost = host.bridgeHost.trim();
const stableDaemonId = normalizeKeyText(host.daemonHostId || host.relayHostId);
return (stableDaemonId) ? (() => {
    const parts = [
      `daemon=${encodeKeyPart(stableDaemonId)}`,
    ];
    // A native Android service target cannot be reused by an explicit WebRTC
    // target. Keep auto/direct daemon identity stable, but isolate the
    // transport runtime when the caller has selected Relay/WebRTC.
    ((host.transportMode === 'webrtc') ? (() => {
      parts.push('mode=webrtc');
    })() : undefined);
    return parts.join('|');
  })() : (() => {
return [
    `host=${encodeKeyPart(normalizedHost)}`,
    `port=${normalizePort(host.bridgePort)}`,
  ].join('|');
})();
}

export function buildTransportRouteCandidateKey(host: TransportTargetKeyHost) {
  return [
    `host=${encodeKeyPart(host.bridgeHost)}`,
    `port=${normalizePort(host.bridgePort)}`,
    `auth=${encodeKeyPart(normalizeAuthToken(host.authToken))}`,
    `mode=${encodeKeyPart(host.transportMode || 'auto')}`,
    `relayHost=${encodeKeyPart(host.relayHostId)}`,
    `relayDevice=${encodeKeyPart(host.relayDeviceId)}`,
    `tailscale=${encodeKeyPart(host.tailscaleHost)}`,
    `ipv6=${encodeKeyPart(host.ipv6Host)}`,
    `ipv4=${encodeKeyPart(host.ipv4Host)}`,
    `signal=${encodeKeyPart(host.signalUrl)}`,
    `routes=${encodeKeyPart(normalizeEndpointCandidatesForTargetKey(host.relayEndpointCandidates))}`,
  ].join('|');
}

/** Compare the route actually registered by the transport owner, not Session's
 * partial UI projection. Stable target identity deliberately excludes secrets. */
export function isSessionTransportRouteCompatible(
  store: SessionTransportRuntimeStore,
  sessionId: string,
  host: TransportTargetKeyHost,
) {
  const runtime = store.sessions.get(sessionId);
  const target = runtime && store.targets.get(runtime.targetKey);
  return Boolean(runtime && target
    && runtime.targetKey === buildTransportTargetKey(host)
    && target.routeCandidateKey === buildTransportRouteCandidateKey(host)
    && buildTransportRouteCandidateKey(runtime.host) === target.routeCandidateKey);
}

/** Called after the Profile's durable commit and before registering new routes. */
export function retireIncompatibleTargetTransport(
  store: SessionTransportRuntimeStore,
  host: TransportTargetKeyHost,
  onRetire: (targetKey: string) => void,
) {
const key = buildTransportTargetKey(host);
const target = store.targets.get(key);
return (!target || target.routeCandidateKey === buildTransportRouteCandidateKey(host)) ? (() => { return; })() : (() => {
const sockets = new Set<BridgeTransportSocket>();
((target.terminalTransport) ? (() => { sockets.add(target.terminalTransport); })() : undefined);
((target.controlTransport) ? (() => { sockets.add(target.controlTransport); })() : undefined);
target.terminalTransport = null;
target.controlTransport = null;
target.terminalMuxReady = false;
for (const sessionId of target.sessionIds) {
    const runtime = store.sessions.get(sessionId);
    ((runtime?.activeSocket) ? (() => { sockets.add(runtime.activeSocket); })() : undefined);
    ((runtime) ? (() => {
      for (const socket of runtime.supersededSockets) sockets.add(socket);
      runtime.activeSocket = null;
      runtime.supersededSockets = [];
    })() : undefined);
    updateSessionTerminalChannelState(store.terminalChannels, sessionId, 'closed');
  }
onRetire(key);
for (const socket of sockets) {
    socket.onopen = null;
    socket.onmessage = null;
    socket.onerror = null;
    socket.onclose = null;
    ((socket.readyState < 2) ? (() => { socket.close(); })() : undefined);
  }
})();
}

export function createSessionTransportRuntimeStore(): SessionTransportRuntimeStore {
  return {
    targets: new Map(),
    sessions: new Map(),
    terminalChannels: createTerminalChannelMuxStore(),
  };
}

export function ensureTargetTransportRuntime(
  store: SessionTransportRuntimeStore,
  host: TransportTargetKeyHost,
) {
const key = buildTransportTargetKey(host);
const routeCandidateKey = buildTransportRouteCandidateKey(host);
const existing = store.targets.get(key);
return (existing) ? (() => {
    ((existing.routeCandidateKey !== routeCandidateKey) ? (() => {
      existing.routeCandidateKey = routeCandidateKey;
      existing.routeGeneration += 1;
    })() : undefined);
    existing.bridgeHost = host.bridgeHost.trim();
    existing.bridgePort = normalizePort(host.bridgePort);
    existing.authToken = normalizeAuthToken(host.authToken);
    return existing;
  })() : (() => {
const created: TargetTransportRuntime = {
    key,
    daemonTargetId: key,
    routeCandidateKey,
    routeGeneration: 0,
    bridgeHost: host.bridgeHost.trim(),
    bridgePort: normalizePort(host.bridgePort),
    authToken: normalizeAuthToken(host.authToken),
    controlTransport: null,
    terminalTransport: null,
    terminalMuxReady: false,
    sessionIds: [],
  };
store.targets.set(key, created);
return created;
})();
}

export function getTargetTransportRuntime(
  store: SessionTransportRuntimeStore,
  targetKey: string,
) {
  return store.targets.get(targetKey) || null;
}

export function listTargetTransportRuntimes(store: SessionTransportRuntimeStore) {
  return Array.from(store.targets.values());
}

export function getSessionTargetTransportRuntime(
  store: SessionTransportRuntimeStore,
  sessionId: string,
) {
const sessionRuntime = store.sessions.get(sessionId) || null;
return (!sessionRuntime) ? (() => {
    return null;
  })() : (() => {
return store.targets.get(sessionRuntime.targetKey) || null;
})();
}

export function getSessionTransportTargetKey(
  store: SessionTransportRuntimeStore,
  sessionId: string,
) {
  return store.sessions.get(sessionId)?.targetKey || null;
}

export function upsertSessionTransportRuntime(
  store: SessionTransportRuntimeStore,
  sessionId: string,
  host: SessionTransportHost,
) {
  const normalizedHost = normalizeHostForRuntime(host);
  const nextTarget = ensureTargetTransportRuntime(store, normalizedHost);
  const current = store.sessions.get(sessionId) || null;
  const targetChanged = Boolean(current && current.targetKey !== nextTarget.key);

  ((current && targetChanged) ? (() => {
    const previousTarget = store.targets.get(current.targetKey) || null;
    removeSessionTerminalChannel(store.terminalChannels, sessionId);
    ((previousTarget) ? (() => {
      previousTarget.sessionIds = previousTarget.sessionIds.filter((id) => id !== sessionId);
      maybeDeleteEmptyTargetRuntime(store, previousTarget.key);
    })() : undefined);
  })() : undefined);

  const nextRuntime: SessionTransportRuntime = {
    sessionId,
    targetKey: nextTarget.key,
    host: normalizedHost,
    activeSocket: targetChanged ? null : current?.activeSocket || null,
    supersededSockets: [
      ...(current?.supersededSockets ? [...current.supersededSockets] : []),
      ...(targetChanged && current?.activeSocket ? [current.activeSocket] : []),
    ],
    channelId: targetChanged ? null : current?.channelId || null,
    requestedTerminalGeometry: current?.requestedTerminalGeometry || null,
  };
  store.sessions.set(sessionId, nextRuntime);
  const channelBinding = bindTerminalChannelSession(
    store.terminalChannels,
    sessionId,
    nextTarget.key,
    normalizedHost.sessionName,
  );
  nextRuntime.channelId = channelBinding.channelId;
  ((!nextTarget.sessionIds.includes(sessionId)) ? (() => {
    nextTarget.sessionIds = [...nextTarget.sessionIds, sessionId];
  })() : undefined);
  return nextRuntime;
}

export function getSessionTransportRuntime(
  store: SessionTransportRuntimeStore,
  sessionId: string,
) {
  return store.sessions.get(sessionId) || null;
}

export const TRANSPORT_SOCKET_STATE_BY_READY_STATE_TABLE: Readonly<Record<number, SessionTransportSocketState>> = {
  0: 'connecting',
  1: 'open',
  2: 'closing',
  3: 'closed',
};

export function resolveTransportSocketState(
  socket: BridgeTransportSocket | null,
): SessionTransportSocketState {
  return socket ? (TRANSPORT_SOCKET_STATE_BY_READY_STATE_TABLE[socket.readyState] ?? 'unknown') : 'missing';
}

export function getSessionTransportResource(
  store: SessionTransportRuntimeStore,
  sessionId: string,
): SessionTransportResource {
  const runtime = getSessionTransportRuntime(store, sessionId);
  const targetRuntime = runtime ? getSessionTargetTransportRuntime(store, sessionId) : null;
  const channel = runtime ? getSessionTerminalChannel(store.terminalChannels, sessionId) : null;
  const terminalSocket = targetRuntime?.terminalTransport || null;
  const hasMuxChannel = Boolean(runtime?.channelId || channel);
  const isMuxChannelUsable = Boolean(
    channel && (channel.state === 'open' || channel.state === 'opening'),
  );
  const socket = hasMuxChannel
    ? (isMuxChannelUsable && targetRuntime?.terminalMuxReady ? terminalSocket : null)
    : runtime?.activeSocket || null;
  return {
    sessionId,
    runtime,
    targetRuntime,
    targetKey: runtime?.targetKey || null,
    host: runtime?.host || null,
    socket,
    socketReadyState: socket?.readyState ?? null,
    socketState: resolveTransportSocketState(socket),
    controlSocket: targetRuntime?.controlTransport || null,
    terminalSocket,
    channel,
    requestedTerminalGeometry: runtime?.requestedTerminalGeometry || null,
  };
}

export function getSessionTransportHost(
  store: SessionTransportRuntimeStore,
  sessionId: string,
) {
  return store.sessions.get(sessionId)?.host || null;
}

export function getSessionTransportSocket(
  store: SessionTransportRuntimeStore,
  sessionId: string,
) {
  return store.sessions.get(sessionId)?.activeSocket || null;
}

export function getTargetTerminalTransport(
  store: SessionTransportRuntimeStore,
  targetKey: string,
) {
  return store.targets.get(targetKey)?.terminalTransport || null;
}

export function getSessionTargetTerminalTransport(
  store: SessionTransportRuntimeStore,
  sessionId: string,
) {
  return getSessionTargetTransportRuntime(store, sessionId)?.terminalTransport || null;
}

export function setTargetTerminalTransport(
  store: SessionTransportRuntimeStore,
  targetKey: string,
  socket: BridgeTransportSocket | null,
) {
const targetRuntime = store.targets.get(targetKey) || null;
return (!targetRuntime) ? (() => {
    return null;
  })() : (() => {
((targetRuntime.terminalTransport !== socket) ? (() => {
    for (const channel of getTerminalChannelsForTarget(store.terminalChannels, targetKey)) {
      resetTerminalChannelInputReadiness(channel);
      ((channel.inputReadiness === 'terminal-connected' && channel.state === 'open') ? (() => {
        updateSessionTerminalChannelState(store.terminalChannels, channel.sessionId, 'opening');
      })() : undefined);
    }
  })() : undefined);
targetRuntime.terminalTransport = socket;
((!socket) ? (() => {
    targetRuntime.terminalMuxReady = false;
  })() : undefined);
((!socket) ? (() => {
    maybeDeleteEmptyTargetRuntime(store, targetKey);
  })() : undefined);
return targetRuntime;
})();
}

export function setSessionTargetTerminalTransport(
  store: SessionTransportRuntimeStore,
  sessionId: string,
  socket: BridgeTransportSocket | null,
) {
const targetRuntime = getSessionTargetTransportRuntime(store, sessionId);
return (!targetRuntime) ? (() => {
    return null;
  })() : (() => {
return setTargetTerminalTransport(store, targetRuntime.key, socket);
})();
}

export function getSessionTargetTerminalMuxReady(
  store: SessionTransportRuntimeStore,
  sessionId: string,
) {
  return Boolean(getSessionTargetTransportRuntime(store, sessionId)?.terminalMuxReady);
}

export function setSessionTargetTerminalMuxReady(
  store: SessionTransportRuntimeStore,
  sessionId: string,
  ready: boolean,
) {
const targetRuntime = getSessionTargetTransportRuntime(store, sessionId);
return (!targetRuntime) ? (() => {
    return null;
  })() : (() => {
targetRuntime.terminalMuxReady = Boolean(ready);
return targetRuntime;
})();
}

export function setTargetTerminalMuxReady(
  store: SessionTransportRuntimeStore,
  targetKey: string,
  ready: boolean,
) {
const targetRuntime = store.targets.get(targetKey) || null;
return (!targetRuntime) ? (() => {
    return null;
  })() : (() => {
targetRuntime.terminalMuxReady = Boolean(ready);
return targetRuntime;
})();
}

export function getSessionRequestedTerminalGeometry(
  store: SessionTransportRuntimeStore,
  sessionId: string,
) {
  return store.sessions.get(sessionId)?.requestedTerminalGeometry || null;
}

export function setSessionRequestedTerminalGeometry(
  store: SessionTransportRuntimeStore,
  sessionId: string,
  geometry: {
    cols?: number | null;
    rows?: number | null;
    widthMode?: 'adaptive-phone' | 'mirror-fixed';
  } | null,
) {
const runtime = store.sessions.get(sessionId);
return (!runtime) ? (() => {
    return null;
  })() : (() => {
runtime.requestedTerminalGeometry = geometry
    ? {
        cols: Number.isFinite(geometry.cols) ? Math.max(1, Math.floor(geometry.cols || 0)) : undefined,
        rows: Number.isFinite(geometry.rows) ? Math.max(1, Math.floor(geometry.rows || 0)) : undefined,
        widthMode: geometry.widthMode === 'adaptive-phone' ? 'adaptive-phone' : 'mirror-fixed',
      }
    : null;
return runtime.requestedTerminalGeometry;
})();
}

export function setSessionTransportSocket(
  store: SessionTransportRuntimeStore,
  sessionId: string,
  socket: BridgeTransportSocket | null,
) {
const runtime = store.sessions.get(sessionId);
return (!runtime) ? (() => {
    return null;
  })() : (() => {
runtime.activeSocket = socket;
return runtime;
})();
}

export function getTargetControlTransport(
  store: SessionTransportRuntimeStore,
  targetKey: string,
) {
  return store.targets.get(targetKey)?.controlTransport || null;
}

/**
 * Read-only projection of the route and round-trip facts of a target's
 * physical transport. The A-2 session status line consumes this so the route
 * label and the network delay come from the traversal owner instead of being
 * inferred from the UI. It never mutates transport state, and it returns null
 * when no transport exists yet, so callers must not invent a default value.
 */
export function getTargetTransportTraversalDiagnostics(
  store: SessionTransportRuntimeStore,
  targetKey: string,
): TraversalDiagnostics | null {
  const targetRuntime = store.targets.get(targetKey);
  const socket = targetRuntime?.terminalTransport || targetRuntime?.controlTransport || null;
  return socket ? socket.getDiagnostics() : null;
}

export function getSessionTargetControlTransport(
  store: SessionTransportRuntimeStore,
  sessionId: string,
) {
  return getSessionTargetTransportRuntime(store, sessionId)?.controlTransport || null;
}

export function setTargetControlTransport(
  store: SessionTransportRuntimeStore,
  targetKey: string,
  socket: BridgeTransportSocket | null,
) {
const targetRuntime = store.targets.get(targetKey) || null;
return (!targetRuntime) ? (() => {
    return null;
  })() : (() => {
targetRuntime.controlTransport = socket;
((!socket) ? (() => {
    maybeDeleteEmptyTargetRuntime(store, targetKey);
  })() : undefined);
return targetRuntime;
})();
}

export function setSessionTargetControlTransport(
  store: SessionTransportRuntimeStore,
  sessionId: string,
  socket: BridgeTransportSocket | null,
) {
const targetRuntime = getSessionTargetTransportRuntime(store, sessionId);
return (!targetRuntime) ? (() => {
    return null;
  })() : (() => {
targetRuntime.controlTransport = socket;
return targetRuntime;
})();
}

export function moveSessionTransportSocketToSuperseded(
  store: SessionTransportRuntimeStore,
  sessionId: string,
) {
const runtime = store.sessions.get(sessionId);
return (!runtime || !runtime.activeSocket) ? (() => {
    return null;
  })() : (() => {
const activeSocket = runtime.activeSocket;
runtime.supersededSockets = [...runtime.supersededSockets, activeSocket];
runtime.activeSocket = null;
return activeSocket;
})();
}

export function clearSessionSupersededSockets(
  store: SessionTransportRuntimeStore,
  sessionId: string,
) {
const runtime = store.sessions.get(sessionId);
return (!runtime) ? (() => {
    return [];
  })() : (() => {
const superseded = runtime.supersededSockets;
runtime.supersededSockets = [];
return superseded;
})();
}

export function removeSessionTransportRuntime(
  store: SessionTransportRuntimeStore,
  sessionId: string,
) {
const runtime = store.sessions.get(sessionId) || null;
return (!runtime) ? (() => {
    return null;
  })() : (() => {
removeSessionTerminalChannel(store.terminalChannels, sessionId);
clearTerminalChannelSession(store.terminalChannels, sessionId);
store.sessions.delete(sessionId);
const target = store.targets.get(runtime.targetKey) || null;
((target) ? (() => {
    target.sessionIds = target.sessionIds.filter((id) => id !== sessionId);
    maybeDeleteEmptyTargetRuntime(store, target.key);
  })() : undefined);
return runtime;
})();
}
