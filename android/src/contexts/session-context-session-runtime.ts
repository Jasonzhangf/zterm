import { getResolvedSessionName } from '../lib/connection-target';
import { buildTransportTargetKey } from '../lib/session-transport-runtime';
import { createSessionBufferState } from '../lib/terminal-buffer';
import type { Host, Session, SessionBufferState, SessionScheduleState } from '../lib/types';
import type { BridgeTransportSocket } from '../lib/traversal/types';
import type { ClientDaemonConnection } from '../lib/client-daemon-connection';
import type { SessionTailRefreshStore } from '../lib/session-tail-refresh-store';
import type { SessionReconnectRuntime, SessionReconnectStore } from '../lib/session-reconnect-store';
import type { BufferFrameAssemblyResourceState } from '../lib/buffer-frame-assembly/session-buffer-frame-assembly';
import type { SessionCloseOptions } from './session-context-core';
import {
  buildSessionConnectionFields,
  buildSessionClosedUpdates,
  buildSessionConnectedUpdates,
  buildSessionErrorUpdates,
  buildSessionIdleAfterReconnectBlockedUpdates,
  buildSessionReconnectAttemptProgressUpdates,
  buildSessionReconnectingFailureUpdates,
  buildSessionScheduleLoadingState,
  buildSessionTransportPrimeState,
  buildSessionTransportReusePlan,
  buildSessionTransportWaitUpdates,
} from './session-transport-open-helpers';
import {
  findReusableManagedSession,
  orderSessionsForReconnect,
  shouldAutoReconnectSession,
  shouldOpenManagedSessionTransport,
} from '../lib/session-reconnect-helpers';
import {
  deletePendingSessionTransportOpenIntent,
  hasPendingSessionTransportOpenIntent,
} from './session-context-open-intent-store';
import {
  MAX_RECONNECT_ATTEMPTS,
  SESSION_CLOSE_DISPOSITION_CHIPS,
  SESSION_CLOSE_DISPOSITION_TABLE,
  SESSION_CONNECT_REUSE_DISPOSITION_CHIPS,
  SESSION_CONNECT_REUSE_DISPOSITION_TABLE,
  SESSION_SCHEDULE_RECONNECT_GATE_CHIPS,
  SESSION_SCHEDULE_RECONNECT_COLD_SLOT,
  executeReconnectHostProbeAndFallback,
} from './session-lifecycle-policy-chips';

export { executeReconnectHostProbeAndFallback as runReconnectHostProbeAndFallback };

interface MutableRefObject<T> {
  current: T;
}

interface RuntimeDebugFn {
  (event: string, payload?: Record<string, unknown>): void;
}

interface SessionLikeState {
  sessions: Session[];
  activeSessionId: string | null;
}

interface CreateSessionOptions {
  connect?: boolean;
  customName?: string;
  buffer?: SessionBufferState;
  createdAt?: number;
  sessionId?: string;
}

export interface ReconnectSessionRuntimeOptions {
  preserveAttempt?: boolean;
  force?: boolean;
  probeOnly?: boolean;
}

function readEffectiveSessionTransportReadyState(options: {
  sessionId: string;
  daemonConnection: ClientDaemonConnection;
}) {
const resource = options.daemonConnection.readSessionResource(options.sessionId) || null;
const channelState = resource?.channel?.state || null;
if ((channelState === 'closed' || channelState === 'closing')) return WebSocket.CLOSED;
if ((!channelState)) return resource?.socket?.readyState
      ?? options.daemonConnection.readSessionSocket(options.sessionId)?.readyState
      ?? null;
const physicalReadyState =
    resource?.terminalSocket?.readyState
    ?? resource?.socket?.readyState
    ?? options.daemonConnection.readSessionSocket(options.sessionId)?.readyState
    ?? null;
return (channelState === 'opening') ? ((physicalReadyState === WebSocket.CLOSING
      || physicalReadyState === WebSocket.CLOSED
      || physicalReadyState === null) ? (physicalReadyState) : (WebSocket.CONNECTING)) : (physicalReadyState);
}

export function connectSessionRuntime(options: {
  sessionId: string;
  host: Host;
  refs: {
    reconnectStore: SessionReconnectStore;
  };
  clearReconnectForSession: (sessionId: string) => void;
  cleanupSocket: (sessionId: string, shouldClose?: boolean) => void;
  writeSessionTransportHost: (sessionId: string, host: Host) => unknown;
  writeSessionTransportToken: (sessionId: string, token: string | null) => string | null;
  daemonConnection: ClientDaemonConnection;
  readSessionTargetKey: (sessionId: string) => string | null;
  hasPendingSessionTransportOpen: (sessionId: string) => boolean;
  isPendingSessionTransportOpenStale: (sessionId: string) => boolean;
  updateSessionSync: (id: string, updates: Partial<Session>) => void;
  setScheduleStateForSession: (
    sessionId: string,
    nextState: SessionScheduleState | ((current: SessionScheduleState) => SessionScheduleState),
  ) => void;
  queueConnectTransportOpenIntent: (sessionId: string, host: Host) => void;
}) {
const primeState = buildSessionTransportPrimeState(options.host, 'connect');
const pendingTransportOpen = options.hasPendingSessionTransportOpen(options.sessionId);
const pendingTransportOpenStale = pendingTransportOpen
    ? options.isPendingSessionTransportOpenStale(options.sessionId)
    : false;
const reusePlan = buildSessionTransportReusePlan({
    currentTargetKey: options.readSessionTargetKey(options.sessionId),
    requestedTargetKey: buildTransportTargetKey(primeState.transportHost),
    wsReadyState: readEffectiveSessionTransportReadyState(options),
    pendingTransportOpen,
    pendingTransportOpenStale,
    source: 'connect',
  });
const decision = SESSION_CONNECT_REUSE_DISPOSITION_CHIPS.run(SESSION_CONNECT_REUSE_DISPOSITION_TABLE, {
    source: 'connect',
    planAction: reusePlan.action,
    planReason: reusePlan.reason,
    pendingTransportOpenStale,
  });
if ((decision.disposition === 'connect-reuse-open')) {
options.clearReconnectForSession(options.sessionId);
options.refs.reconnectStore.clearManualClosed(options.sessionId);
options.writeSessionTransportHost(options.sessionId, primeState.transportHost);
options.writeSessionTransportToken(options.sessionId, null);
return;
}
if ((decision.disposition === 'connect-wait-or-skip')) return undefined;
options.clearReconnectForSession(options.sessionId);
options.cleanupSocket(options.sessionId, false);
options.refs.reconnectStore.clearManualClosed(options.sessionId);
options.writeSessionTransportHost(options.sessionId, primeState.transportHost);
options.writeSessionTransportToken(options.sessionId, null);
options.updateSessionSync(options.sessionId, primeState.sessionUpdates);
options.setScheduleStateForSession(
    options.sessionId,
    buildSessionScheduleLoadingState(primeState.resolvedSessionName),
  );
options.queueConnectTransportOpenIntent(options.sessionId, options.host);
return undefined;
}

export function createSessionRuntime(options: {
  host: Host;
  createOptions?: CreateSessionOptions;
  refs: {
    stateRef: MutableRefObject<SessionLikeState>;
    pendingSessionTransportOpenIntentsRef: MutableRefObject<Map<string, unknown>>;
    sessionBufferStoreRef: MutableRefObject<{
      commitBuffer: (sessionId: string, buffer: SessionBufferState) => boolean;
      setBuffer: (sessionId: string, buffer: SessionBufferState) => void;
    }>;
    sessionHeadStoreRef: MutableRefObject<{
      setHead: (sessionId: string, head: { daemonHeadRevision: number; daemonHeadEndIndex: number }) => boolean;
    }>;
  };
  runtimeDebug: RuntimeDebugFn;
  resolveSessionCacheLines: (rows?: number | null) => number;
  scheduleSessionRenderCommit?: (sessionId: string) => void;
  createSessionSync: (session: Session) => void;
  updateSessionSync: (id: string, updates: Partial<Session>) => void;
  writeSessionTransportHost?: (sessionId: string, host: Host) => unknown;
  daemonConnection: ClientDaemonConnection;
  connectSession: (sessionId: string, host: Host) => void;
  defaultViewport: {
    cols: number;
    rows: number;
  };
}) {
const resolvedSessionName = getResolvedSessionName(options.host);
const reuseSessionId = options.createOptions?.sessionId?.trim() || '';
const existingSession = reuseSessionId
    ? findReusableManagedSession({
        sessionId: reuseSessionId,
        sessions: options.refs.stateRef.current.sessions,
        activeSessionId: options.refs.stateRef.current.activeSessionId,
      })
    : null;
const shouldConnect = options.createOptions?.connect !== false;
if ((existingSession)) {
options.writeSessionTransportHost?.(existingSession.id, {
  ...options.host,
  sessionName: resolvedSessionName,
});

if ((options.host.id !== existingSession.hostId
  || options.host.name !== existingSession.connectionName
  || options.host.bridgeHost !== existingSession.bridgeHost
  || options.host.bridgePort !== existingSession.bridgePort
  || (options.host.daemonHostId || options.host.relayHostId || undefined) !== existingSession.daemonHostId
  || resolvedSessionName !== existingSession.sessionName
  || (options.host.terminalBackend || 'tmux') !== (existingSession.terminalBackend || 'tmux')
  || options.host.expectedSessionIdentity !== existingSession.expectedSessionIdentity
  || options.host.authToken !== existingSession.authToken
  || options.host.autoCommand !== existingSession.autoCommand
  || (options.createOptions?.customName?.trim() && (
    options.createOptions.customName.trim() !== (existingSession.customName || '')
    || options.createOptions.customName.trim() !== existingSession.title
  )))) {
  const title = options.createOptions?.customName?.trim() || existingSession.title || resolvedSessionName;
  options.updateSessionSync(existingSession.id, {
    ...buildSessionConnectionFields(options.host, resolvedSessionName),
    customName: options.createOptions?.customName?.trim() || existingSession.customName,
    title,
  });
}

if ((shouldConnect)) {
  const currentTransportReadyState = readEffectiveSessionTransportReadyState({
    sessionId: existingSession.id,
    daemonConnection: options.daemonConnection,
  });
  const shouldReconnectExisting = shouldOpenManagedSessionTransport({
    readyState: currentTransportReadyState,
    hasPendingOpenIntent: hasPendingSessionTransportOpenIntent(
      options.refs.pendingSessionTransportOpenIntentsRef.current as Parameters<typeof hasPendingSessionTransportOpenIntent>[0],
      existingSession.id,
    ),
    sessionState: existingSession.state,
  });
    if ((shouldReconnectExisting)) options.connectSession(existingSession.id, options.host);
}

options.runtimeDebug('session.create.reuse-existing', {
  requestedSessionId: options.createOptions?.sessionId || null,
  reusedSessionId: existingSession.id,
  bridgeHost: options.host.bridgeHost,
  bridgePort: options.host.bridgePort,
  sessionName: resolvedSessionName,
  activeSessionId: options.refs.stateRef.current.activeSessionId,
});
return existingSession.id;
}
const sessionId =
    options.createOptions?.sessionId
    || `session-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
const session: Session = {
    id: sessionId,
    hostId: options.host.id,
    connectionName: options.host.name,
    bridgeHost: options.host.bridgeHost,
    bridgePort: options.host.bridgePort,
    daemonHostId: options.host.daemonHostId || options.host.relayHostId,
    sessionName: resolvedSessionName,
    terminalBackend: options.host.terminalBackend || 'tmux',
    expectedSessionIdentity: options.host.expectedSessionIdentity,
    authToken: options.host.authToken,
    autoCommand: options.host.autoCommand,
    title: options.createOptions?.customName?.trim() || resolvedSessionName,
    ws: null,
    state: shouldConnect ? 'connecting' : 'closed',
    hasUnread: false,
    customName: options.createOptions?.customName?.trim() || undefined,
    reconnectAttempt: 0,
    createdAt: options.createOptions?.createdAt || Date.now(),
  };
const initialBuffer =
    options.createOptions?.buffer
    || createSessionBufferState({
      lines: [],
      cols: options.defaultViewport.cols,
      rows: options.defaultViewport.rows,
      cacheLines: options.resolveSessionCacheLines(options.defaultViewport.rows),
    });
options.refs.sessionBufferStoreRef.current.commitBuffer(sessionId, initialBuffer);
if ((initialBuffer.lines.length > 0)) options.scheduleSessionRenderCommit?.(sessionId);
options.refs.sessionHeadStoreRef.current.setHead(sessionId, {
    daemonHeadRevision: 0,
    daemonHeadEndIndex: 0,
  });
options.runtimeDebug('session.create.new', {
    sessionId,
    requestedSessionId: options.createOptions?.sessionId || null,
    bridgeHost: options.host.bridgeHost,
    bridgePort: options.host.bridgePort,
    sessionName: resolvedSessionName,
    connect: shouldConnect,
    activeSessionId: options.refs.stateRef.current.activeSessionId,
  });
options.createSessionSync(session);
options.writeSessionTransportHost?.(sessionId, {
    ...options.host,
    sessionName: resolvedSessionName,
  });
if ((shouldConnect)) options.connectSession(sessionId, options.host);
return sessionId;
}

export function closeSessionRuntime(options: {
  sessionId: string;
  closeOptions?: SessionCloseOptions;
  refs: {
    reconnectStore: SessionReconnectStore;
    pendingSessionTransportOpenIntentsRef: MutableRefObject<Map<string, unknown>>;
    tailRefreshStore: SessionTailRefreshStore;
    lastActiveReentryAtRef: MutableRefObject<Map<string, number>>;
    lastConnectedBaselineAtRef: MutableRefObject<Map<string, number>>;
    sessionVisibleRangeRef: MutableRefObject<Map<string, unknown>>;
    sessionRevisionResetRef: MutableRefObject<Map<string, {
      revision: number;
      latestEndIndex: number;
      seenAt: number;
    }>>;
    bufferFrameAssemblyRef: MutableRefObject<Map<string, BufferFrameAssemblyResourceState>>;
    sessionBufferStoreRef: MutableRefObject<{ deleteSession: (sessionId: string) => void }>;
    sessionRenderGateRef: MutableRefObject<{ deleteSession: (sessionId: string) => void }>;
    sessionHeadStoreRef: MutableRefObject<{ deleteSession: (sessionId: string) => void }>;
    sessionDebugMetricsStoreRef: MutableRefObject<{ clearSession: (sessionId: string) => void }>;
  };
  clearReconnectForSession: (sessionId: string) => void;
  readSessionTransportRuntime: (sessionId: string) => { targetKey: string | null } | null;
  readSessionTargetRuntime: (sessionId: string) => { sessionIds: string[] } | null;
  daemonConnection: ClientDaemonConnection;
  sendSocketPayload: (sessionId: string, ws: BridgeTransportSocket, data: string | ArrayBuffer) => void;
  runtimeDebug: RuntimeDebugFn;
  cleanupSocket: (sessionId: string, shouldClose?: boolean) => void;
  cleanupControlSocket: (sessionId: string, shouldClose?: boolean) => void;
  writeSessionTransportToken: (sessionId: string, token: string | null) => string | null;
  clearSessionTransportRuntime: (sessionId: string) => unknown;
  updateSessionSync: (id: string, updates: Partial<Session>) => void;
  setScheduleStates: React.Dispatch<React.SetStateAction<Record<string, SessionScheduleState>>>;
  deleteSessionSync: (id: string) => void;
}) {
const transportRuntime = options.readSessionTransportRuntime(options.sessionId);
const targetRuntime = options.readSessionTargetRuntime(options.sessionId);
const sessionResource = options.daemonConnection.readSessionResource(options.sessionId);
const ws = sessionResource.socket;
const channelMessageOpen =
    !sessionResource.targetRuntime
    || !sessionResource.channel
    || sessionResource.channel.state === 'opening'
    || sessionResource.channel.state === 'open';
const closePlan = SESSION_CLOSE_DISPOSITION_CHIPS.run(SESSION_CLOSE_DISPOSITION_TABLE, {
    preserveTargetTransport: Boolean(options.closeOptions?.preserveTargetTransport),
    socketOpen: Boolean(ws && ws.readyState === WebSocket.OPEN),
    channelMessageOpen,
    targetSessionCount: targetRuntime?.sessionIds.length || 0,
  });
if ((closePlan.markManualClosed)) options.refs.reconnectStore.markManualClosed(options.sessionId);
deletePendingSessionTransportOpenIntent(
    options.refs.pendingSessionTransportOpenIntentsRef.current as Parameters<typeof deletePendingSessionTransportOpenIntent>[0],
    options.sessionId,
  );
options.clearReconnectForSession(options.sessionId);
if ((ws && closePlan.stopFramePayload)) options.sendSocketPayload(options.sessionId, ws, closePlan.stopFramePayload);
options.runtimeDebug('session.close', {
    sessionId: options.sessionId,
    targetKey: transportRuntime?.targetKey || null,
    targetSessionCount: targetRuntime?.sessionIds.length || 0,
    preserveTargetTransport: Boolean(options.closeOptions?.preserveTargetTransport),
  });
options.cleanupSocket(options.sessionId, closePlan.shouldCloseSocket);
if ((!closePlan.purgeSessionStores)) {
options.updateSessionSync(
  options.sessionId,
  buildSessionClosedUpdates('disconnecting before remote kill'),
);
return;
}
if ((closePlan.shouldCloseControlSocket)) options.cleanupControlSocket(options.sessionId, true);
options.writeSessionTransportToken(options.sessionId, null);
options.clearSessionTransportRuntime(options.sessionId);
options.refs.tailRefreshStore.deleteSession(options.sessionId);
options.refs.lastActiveReentryAtRef.current.delete(options.sessionId);
options.refs.lastConnectedBaselineAtRef.current.delete(options.sessionId);
options.refs.sessionVisibleRangeRef.current.delete(options.sessionId);
options.refs.sessionRevisionResetRef.current.delete(options.sessionId);
options.refs.bufferFrameAssemblyRef.current.delete(options.sessionId);
options.refs.sessionBufferStoreRef.current.deleteSession(options.sessionId);
options.refs.sessionRenderGateRef.current.deleteSession(options.sessionId);
options.refs.sessionHeadStoreRef.current.deleteSession(options.sessionId);
options.refs.sessionDebugMetricsStoreRef.current.clearSession(options.sessionId);
options.setScheduleStates((current) => {
if ((!(options.sessionId in current))) return current;
const next = { ...current };
delete next[options.sessionId];
return next;
});
options.deleteSessionSync(options.sessionId);
return undefined;
}

export function renameSessionRuntime(options: {
  sessionId: string;
  name: string;
  sessions: Session[];
  updateSessionSync: (id: string, updates: Partial<Session>) => void;
}) {
const trimmed = options.name.trim();
const current = options.sessions.find((session) => session.id === options.sessionId);
if ((!current)) return undefined;
options.updateSessionSync(options.sessionId, {
    customName: trimmed || undefined,
    title: trimmed || current.sessionName,
  });
return undefined;
}

export function renameRemoteSessionRuntime(options: {
  sessionId: string;
  name: string;
  sessions: Session[];
  updateSessionSync: (id: string, updates: Partial<Session>) => void;
  readSessionTransportHost?: (sessionId: string) => Host | null;
  writeSessionTransportHost?: (sessionId: string, host: Host) => unknown;
  writeSessionTerminalChannelName?: (sessionId: string, sessionName: string) => unknown;
}) {
const trimmed = options.name.trim();
const current = options.sessions.find((session) => session.id === options.sessionId);
if ((!current)) return undefined;
const previousSessionName = current.sessionName;
const nextName = trimmed || previousSessionName;
const localCustomName = current.customName?.trim();
const displayTitle =
    localCustomName && localCustomName !== previousSessionName ? localCustomName : nextName;
options.updateSessionSync(options.sessionId, {
    sessionName: nextName,
    customName: displayTitle,
    title: displayTitle,
  });
const transportHost = options.readSessionTransportHost?.(options.sessionId);
if ((transportHost && options.writeSessionTransportHost)) options.writeSessionTransportHost(options.sessionId, {
    ...transportHost,
    sessionName: nextName,
  });
options.writeSessionTerminalChannelName?.(options.sessionId, nextName);
return undefined;
}

export function reconnectSessionRuntime(options: {
  sessionId: string;
  reconnectOptions?: ReconnectSessionRuntimeOptions;
  refs: {
    stateRef: MutableRefObject<SessionLikeState>;
    reconnectStore: SessionReconnectStore;
    pendingSessionTransportOpenIntentsRef?: MutableRefObject<Map<string, unknown>>;
  };
  clearReconnectForSession: (sessionId: string) => void;
  readSessionTransportHost: (sessionId: string) => Host | null;
  readSessionTargetKey: (sessionId: string) => string | null;
  readSessionTargetRuntime: (sessionId: string) => { sessionIds: string[] } | null;
  daemonConnection: ClientDaemonConnection;
  hasPendingSessionTransportOpen: (sessionId: string) => boolean;
  isPendingSessionTransportOpenStale: (sessionId: string) => boolean;
  runtimeDebug: RuntimeDebugFn;
  cleanupSocket: (sessionId: string, shouldClose?: boolean) => void;
  cleanupControlSocket?: (sessionId: string, shouldClose?: boolean) => void;
  probeTargetSocket?: (sessionId: string) => void;
  writeSessionTransportHost: (sessionId: string, host: Host) => unknown;
  updateSessionSync: (id: string, updates: Partial<Session>) => void;
  reconcilePhysicalBodySubscriptions: (reason: string) => void;
  scheduleReconnect: (
    sessionId: string,
    message: string,
    retryable?: boolean,
    options?: { immediate?: boolean; resetAttempt?: boolean; force?: boolean },
  ) => void;
}) {
const preserveAttempt = options.reconnectOptions?.preserveAttempt === true;
const force = options.reconnectOptions?.force === true;
const probeOnly = options.reconnectOptions?.probeOnly === true;
if ((!preserveAttempt && !probeOnly)) options.clearReconnectForSession(options.sessionId);
const current = options.refs.stateRef.current.sessions.find(
    (session) => session.id === options.sessionId,
  );
const knownHost = options.readSessionTransportHost(options.sessionId);
const targetKey = options.readSessionTargetKey(options.sessionId);
const targetRuntime = options.readSessionTargetRuntime(options.sessionId);
if ((!current && !knownHost)) return undefined;
const currentTargetSocket = options.daemonConnection.readSessionTargetSocket?.(options.sessionId) ?? null;
if ((probeOnly)) {
  if ((currentTargetSocket?.transportOwnership === 'service' && currentTargetSocket.recoverTarget)) {
    void currentTargetSocket.recoverTarget('workspace-reenter', false);
    return undefined;
  }
  if ((currentTargetSocket
    && (currentTargetSocket.readyState === WebSocket.OPEN || currentTargetSocket.readyState === WebSocket.CONNECTING))) {
    options.probeTargetSocket?.(options.sessionId);
    return undefined;
  }
}
if ((force && currentTargetSocket?.transportOwnership === 'service' && currentTargetSocket.recoverTarget)) {
  void currentTargetSocket.recoverTarget('force-reconnect', true);
  if ((currentTargetSocket.readyState !== WebSocket.CLOSED)) return undefined;
}
const host: Host = knownHost || {
    id: current!.hostId,
    createdAt: current!.createdAt,
    name: current!.connectionName,
    bridgeHost: current!.bridgeHost,
    bridgePort: current!.bridgePort,
    sessionName: current!.sessionName,
    terminalBackend: current!.terminalBackend || 'tmux',
    expectedSessionIdentity: current!.expectedSessionIdentity,
    authToken: current!.authToken,
    authType: 'password',
    tags: [],
    pinned: false,
    autoCommand: current!.autoCommand,
  };
options.runtimeDebug('session.reconnect.one', {
    sessionId: options.sessionId,
    bridgeHost: host.bridgeHost,
    bridgePort: host.bridgePort,
    sessionName: host.sessionName,
    activeSessionId: options.refs.stateRef.current.activeSessionId,
    targetKey,
    targetSessionCount: targetRuntime?.sessionIds.length || 0,
  });
const primeState = buildSessionTransportPrimeState(host, 'reconnect');
if ((force && currentTargetSocket?.transportOwnership !== 'service')) {
  if ((options.refs.pendingSessionTransportOpenIntentsRef)) {
    deletePendingSessionTransportOpenIntent(
      options.refs.pendingSessionTransportOpenIntentsRef.current as Parameters<typeof deletePendingSessionTransportOpenIntent>[0],
      options.sessionId,
    );
  }
  options.cleanupControlSocket?.(options.sessionId, true);
  options.cleanupSocket(options.sessionId, true);
  options.refs.reconnectStore.clearManualClosed(options.sessionId);
  options.writeSessionTransportHost(options.sessionId, primeState.transportHost);
  options.updateSessionSync(options.sessionId, primeState.sessionUpdates);
  options.scheduleReconnect(
    options.sessionId,
    'force reconnect',
    true,
    {
      immediate: true,
      resetAttempt: true,
      force: true,
    },
  );
  return undefined;
}
const pendingTransportOpen = options.hasPendingSessionTransportOpen(options.sessionId);
const pendingTransportOpenStale = pendingTransportOpen
    ? options.isPendingSessionTransportOpenStale(options.sessionId)
    : false;
const reusePlan = buildSessionTransportReusePlan({
    currentTargetKey: targetKey,
    requestedTargetKey: buildTransportTargetKey(primeState.transportHost),
    wsReadyState: readEffectiveSessionTransportReadyState(options),
    pendingTransportOpen,
    pendingTransportOpenStale,
    source: 'reconnect',
  });
options.runtimeDebug('session.reconnect.reuse-plan', {
    sessionId: options.sessionId,
    action: reusePlan.action,
    reason: reusePlan.reason,
    targetKey,
  });
const decision = SESSION_CONNECT_REUSE_DISPOSITION_CHIPS.run(SESSION_CONNECT_REUSE_DISPOSITION_TABLE, {
    source: 'reconnect',
    planAction: reusePlan.action,
    planReason: reusePlan.reason,
    pendingTransportOpenStale,
  });
if ((decision.disposition === 'reconnect-reuse-open')) {
options.clearReconnectForSession(options.sessionId);
options.refs.reconnectStore.clearManualClosed(options.sessionId);
options.writeSessionTransportHost(options.sessionId, primeState.transportHost);
options.updateSessionSync(options.sessionId, buildSessionConnectedUpdates());
options.reconcilePhysicalBodySubscriptions('reconnect-reuse-open');
return;
}
if ((decision.disposition === 'reconnect-wait-existing' || decision.disposition === 'reconnect-skip')) {
if ((decision.waitMessage)) options.updateSessionSync(
    options.sessionId,
    buildSessionTransportWaitUpdates(decision.waitMessage),
  );
return;
}
if ((decision.purgeStaleOrOrphanedPendingIntent && options.refs.pendingSessionTransportOpenIntentsRef)) {
  deletePendingSessionTransportOpenIntent(
    options.refs.pendingSessionTransportOpenIntentsRef.current as Parameters<typeof deletePendingSessionTransportOpenIntent>[0],
    options.sessionId,
  );
    if (((targetRuntime?.sessionIds.length || 0) <= 1)) options.cleanupControlSocket?.(options.sessionId, true);
}
options.cleanupSocket(options.sessionId, false);
options.refs.reconnectStore.clearManualClosed(options.sessionId);
options.writeSessionTransportHost(options.sessionId, primeState.transportHost);
options.updateSessionSync(options.sessionId, primeState.sessionUpdates);
options.scheduleReconnect(
    options.sessionId,
    preserveAttempt ? 'automatic reconnect' : 'manual reconnect',
    true,
    {
      immediate: true,
      resetAttempt: !preserveAttempt,
      force: true,
    },
  );
return undefined;
}

export function reconnectAllSessionsRuntime(options: {
  sessions: Session[];
  activeSessionId: string | null;
  runtimeDebug: RuntimeDebugFn;
  readSessionBufferSnapshot: (sessionId: string) => { revision: number };
  reconnectSession: (sessionId: string, options?: ReconnectSessionRuntimeOptions) => void;
}) {
  options.runtimeDebug('session.reconnect.all', {
    activeSessionId: options.activeSessionId,
    sessions: options.sessions.map((session) => ({
      id: session.id,
      state: session.state,
      revision: options.readSessionBufferSnapshot(session.id).revision,
    })),
  });
  const orderedSessions = orderSessionsForReconnect(options.sessions, options.activeSessionId);
  for (const session of orderedSessions) options.reconnectSession(session.id);
}

export function scheduleReconnectRuntime(options: {
  sessionId: string;
  message: string;
  retryable?: boolean;
  reconnectOptions?: { immediate?: boolean; resetAttempt?: boolean; force?: boolean };
  refs: {
    reconnectStore: SessionReconnectStore;
    stateRef: MutableRefObject<SessionLikeState & { liveSessionIds?: string[] }>;
  };
  readSessionTransportHost: (sessionId: string) => Host | null;
  shouldAutoReconnectSessionFn: typeof shouldAutoReconnectSession;
  updateSessionSync: (id: string, updates: Partial<Session>) => void;
  emitSessionStatus: (sessionId: string, type: 'closed' | 'error', message?: string) => void;
  startReconnectAttempt: (sessionId: string) => void;
}) {
const isManualClosed = options.refs.reconnectStore.isManualClosed(options.sessionId);
const hasTransportHost = Boolean(options.readSessionTransportHost(options.sessionId));
const autoReconnectAllowed =
    !isManualClosed
    && hasTransportHost
    && Boolean(options.retryable)
    && options.shouldAutoReconnectSessionFn({
      sessionId: options.sessionId,
      activeSessionId: options.refs.stateRef.current.activeSessionId,
      liveSessionIds: options.refs.stateRef.current.liveSessionIds,
      force: options.reconnectOptions?.force,
    });
const existingReconnectRuntime =
    options.refs.reconnectStore.read(options.sessionId)
    || options.refs.reconnectStore.createRuntime();
const gateDecision = SESSION_SCHEDULE_RECONNECT_GATE_CHIPS.run(SESSION_SCHEDULE_RECONNECT_COLD_SLOT, {
    isManualClosed,
    hasTransportHost,
    retryable: Boolean(options.retryable),
    autoReconnectAllowed,
    existingAttempt: existingReconnectRuntime.attempt,
    existingNextDelayMs: existingReconnectRuntime.nextDelayMs,
    resetAttempt: options.reconnectOptions?.resetAttempt,
    immediate: options.reconnectOptions?.immediate,
    maxAttempts: MAX_RECONNECT_ATTEMPTS,
  });
if ((gateDecision.action === 'drop-manual-or-hostless')) {
options.refs.reconnectStore.deleteRuntime(options.sessionId);
return;
}
if ((gateDecision.action === 'fail-non-retryable')) {
options.refs.reconnectStore.deleteRuntime(options.sessionId);
options.updateSessionSync(
  options.sessionId,
  buildSessionErrorUpdates(options.message, { includeWsNull: true }),
);
options.emitSessionStatus(options.sessionId, 'error', options.message);
return;
}
if ((gateDecision.action === 'park-idle-blocked')) {
options.refs.reconnectStore.deleteRuntime(options.sessionId);
options.updateSessionSync(
  options.sessionId,
  buildSessionIdleAfterReconnectBlockedUpdates(options.message),
);
return;
}
options.refs.reconnectStore.clearTimer(options.sessionId);
const reconnectRuntime: SessionReconnectRuntime = {
    phase: 'idle',
    attempt: gateDecision.nextAttempt,
    nextDelayMs: gateDecision.nextDelayMs,
  };
options.refs.reconnectStore.write(options.sessionId, reconnectRuntime);
options.updateSessionSync(
    options.sessionId,
    buildSessionReconnectingFailureUpdates(options.message, reconnectRuntime.attempt),
  );
if ((gateDecision.action === 'fail-max-attempts')) {
options.refs.reconnectStore.deleteRuntime(options.sessionId);
options.updateSessionSync(
  options.sessionId,
  buildSessionErrorUpdates('reconnect: max attempts reached', { includeWsNull: true }),
);
options.emitSessionStatus(
  options.sessionId,
  'error',
  '自动重连失败次数过多，请手动重连',
);
return;
}
options.startReconnectAttempt(options.sessionId);
return undefined;
}

export function startReconnectAttemptRuntime(options: {
  sessionId: string;
  refs: {
    reconnectStore: SessionReconnectStore;
  };
  readSessionTransportHost: (sessionId: string) => Host | null;
  computeReconnectDelay: (attempt: number) => number;
  updateSessionSync: (id: string, updates: Partial<Session>) => void;
  writeSessionTransportToken: (sessionId: string, token: string | null) => string | null;
  writeSessionTransportHost?: (sessionId: string, host: Host) => void;
  queueReconnectTransportOpenIntent: (sessionId: string, host: Host) => void;
  probeReconnectHost?: (bridgeHost: string, bridgePort: number) => Promise<boolean>;
  recordReconnectHostProbe?: (result: {
    sessionId: string;
    candidates: Array<{
      bridgeHost: string;
      bridgePort: number;
      reachable: boolean;
    }>;
  }) => void;
  refreshHostForReconnect?: (host: Host) => Host;
}) {
if ((options.refs.reconnectStore.isManualClosed(options.sessionId))) {
options.refs.reconnectStore.deleteRuntime(options.sessionId);
return;
}
const reconnectRuntime = options.refs.reconnectStore.read(options.sessionId);
const targetHost = options.readSessionTransportHost(options.sessionId);
if ((!reconnectRuntime || !targetHost)) {
options.refs.reconnectStore.deleteRuntime(options.sessionId);
return;
}
if ((reconnectRuntime.phase === 'scheduled' || reconnectRuntime.phase === 'connecting')) return undefined;
const delay = reconnectRuntime.nextDelayMs ?? options.computeReconnectDelay(reconnectRuntime.attempt);
const timer = globalThis.setTimeout(() => {
if ((options.refs.reconnectStore.isManualClosed(options.sessionId))) {
options.refs.reconnectStore.deleteRuntime(options.sessionId);
return;
}
const liveRuntime = options.refs.reconnectStore.read(options.sessionId);
if ((!liveRuntime)) return undefined;
options.refs.reconnectStore.markConnecting(options.sessionId);
const liveHost = options.readSessionTransportHost(options.sessionId);
if ((!liveHost)) {
options.refs.reconnectStore.deleteRuntime(options.sessionId);
return;
}
const refreshedHost = options.refreshHostForReconnect
      ? options.refreshHostForReconnect(liveHost)
      : liveHost;
options.updateSessionSync(
      options.sessionId,
      buildSessionReconnectAttemptProgressUpdates(liveRuntime.attempt + 1),
    );
options.writeSessionTransportToken(options.sessionId, null);
void executeReconnectHostProbeAndFallback({
      sessionId: options.sessionId,
      host: refreshedHost,
      attempt: liveRuntime.attempt + 1,
      probe: options.probeReconnectHost,
      writeHost: options.writeSessionTransportHost,
      updateSessionSync: options.updateSessionSync,
      queueReconnectTransportOpenIntent: options.queueReconnectTransportOpenIntent,
      recordReconnectHostProbe: options.recordReconnectHostProbe,
      refreshStore: options.refs.reconnectStore,
      isManualClosed: () => options.refs.reconnectStore.isManualClosed(options.sessionId),
      deleteRuntime: () => options.refs.reconnectStore.deleteRuntime(options.sessionId),
    });
return undefined;
}, delay) as unknown as number;
options.refs.reconnectStore.schedule(options.sessionId, {
    attempt: reconnectRuntime.attempt + 1,
    nextDelayMs: null,
    timer,
  });
return undefined;
}
