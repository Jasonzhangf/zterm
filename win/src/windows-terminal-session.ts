import {
  isBridgeAuthFailure,
  applyBufferSyncToSessionBuffer,
  createTmuxSession,
  createSessionBufferState,
  fetchTmuxSessions,
  killTmuxSession,
  openBridgeConnection,
  sendBridgeClientMessage,
  type BridgeServerMessage,
  type BridgeSessionIdentity,
  type SessionBufferState,
  type TerminalRenderBufferProjection,
} from '@zterm/shared';
import type { BridgeTransportSocket } from '@zterm/shared/connection/traversal';

export interface WindowsTerminalTarget {
  bridgeHost: string;
  bridgePort: number;
  sessionName: string;
  authToken?: string;
}

export interface WindowsTerminalSnapshot {
  status: 'idle' | 'connecting' | 'connected' | 'error';
  error: string;
  sessionId: string;
  buffer: SessionBufferState;
  lastRequestKey?: string;
}

export interface WindowsTerminalSession {
  getSnapshot: () => WindowsTerminalSnapshot;
  subscribe: (listener: () => void) => () => void;
  connect: (target: WindowsTerminalTarget) => void;
  disconnect: () => void;
  sendInput: (data: string) => boolean;
  requestVisibleRange: (input: { startIndex?: number; endIndex?: number }) => boolean;
  dispose: () => void;
}

export interface WindowsSessionControlSnapshot {
  status: 'idle' | 'loading' | 'error';
  error: string;
  sessions: string[];
}

export interface WindowsSessionControl {
  getSnapshot: () => WindowsSessionControlSnapshot;
  subscribe: (listener: () => void) => () => void;
  refresh: (target: Pick<WindowsTerminalTarget, 'bridgeHost' | 'bridgePort' | 'authToken'>) => Promise<string[]>;
  create: (target: Pick<WindowsTerminalTarget, 'bridgeHost' | 'bridgePort' | 'authToken'>, sessionName: string) => Promise<string[]>;
  close: (target: Pick<WindowsTerminalTarget, 'bridgeHost' | 'bridgePort' | 'authToken'>, sessionName: string) => Promise<string[]>;
}

const CACHE_LINES = 3000;
const WIN_HEARTBEAT_INTERVAL_MS = 8_000;
const WIN_PONG_TIMEOUT_MS = 14_000;
const WIN_RECONNECT_BACKOFF_BASE_MS = 300;
const WIN_RECONNECT_BACKOFF_MAX_MS = 10_000;
const WIN_MAX_INITIAL_CONNECT_RETRIES = 5;
const WIN_FAST_LIVENESS_PROBE_TIMEOUT_MS = 1_200;
const WIN_FAST_LIVENESS_SILENCE_THRESHOLD_MS = 2_000;

function emptyBuffer() {
  return createSessionBufferState({ lines: [], cols: 80, rows: 24, cacheLines: CACHE_LINES });
}

export function projectWindowsTerminalBuffer(buffer: SessionBufferState): TerminalRenderBufferProjection {
  return {
    lines: buffer.lines,
    gapRanges: buffer.gapRanges,
    startIndex: buffer.startIndex,
    endIndex: buffer.endIndex,
    viewportEndIndex: buffer.bufferTailEndIndex,
    cols: buffer.cols,
    rows: buffer.rows,
    cursorKeysApp: buffer.cursorKeysApp,
    revision: buffer.revision,
  };
}

export function canRequestWindowsVisibleRange(snapshot: WindowsTerminalSnapshot) {
  return snapshot.status === 'connected' && snapshot.buffer.revision > 0 && snapshot.buffer.lines.length > 0;
}

function visibleRangeRequestKey(snapshot: WindowsTerminalSnapshot, requestStartIndex: number, requestEndIndex: number): string {
  return `${snapshot.buffer.revision}:${requestStartIndex}:${requestEndIndex}:${snapshot.buffer.gapRanges.map((range) => `${range.startIndex}:${range.endIndex}`).join(',')}`;
}

function sortSessions(sessions: string[]) {
  return Array.from(new Set(sessions.map((session) => session.trim()).filter(Boolean))).sort((a, b) => a.localeCompare(b));
}

function normalizeControlTarget(target: Pick<WindowsTerminalTarget, 'bridgeHost' | 'bridgePort' | 'authToken'>) {
  return {
    bridgeHost: target.bridgeHost.trim(),
    bridgePort: target.bridgePort,
    authToken: target.authToken,
  };
}

export function normalizeWindowsNewSessionName(input: string) {
  return input.trim();
}

export function createWindowsSessionControl(): WindowsSessionControl {
  const listeners = new Set<() => void>();
  let snapshot: WindowsSessionControlSnapshot = { status: 'idle', error: '', sessions: [] };
  const emit = () => listeners.forEach((listener) => listener());
  const update = (next: Partial<WindowsSessionControlSnapshot>) => {
    snapshot = { ...snapshot, ...next };
    emit();
  };
  const run = async (operation: () => Promise<string[]>) => {
    update({ status: 'loading', error: '' });
    try {
      const sessions = sortSessions(await operation());
      update({ status: 'idle', error: '', sessions });
      return sessions;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      update({ status: 'error', error: message });
      throw error;
    }
  };

  return {
    getSnapshot: () => snapshot,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    refresh: (target) => run(() => fetchTmuxSessions(normalizeControlTarget(target))),
    create: (target, sessionName) => {
const normalized = normalizeWindowsNewSessionName(sessionName);
return (!normalized) ? (Promise.reject(new Error('Session name is required'))) : (run(() => createTmuxSession(normalizeControlTarget(target), normalized)));
},
    close: (target, sessionName) => {
const normalized = normalizeWindowsNewSessionName(sessionName);
return (!normalized) ? (Promise.reject(new Error('Session name is required'))) : (run(() => killTmuxSession(normalizeControlTarget(target), normalized)));
},
  };
}

export function createWindowsTerminalSession(): WindowsTerminalSession {
  const listeners = new Set<() => void>();
  let socket: BridgeTransportSocket | null = null;
  let generation = 0;
  let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let fastProbeTimer: ReturnType<typeof setTimeout> | null = null;
  let reconnectAttempts = 0;
  let hasConnectedOnce = false;
  let isManualDisconnect = false;
  let lastErrorNonRetryable = false;
  let lastPongAt = 0;
  let lastTarget: WindowsTerminalTarget | null = null;
  let identity: BridgeSessionIdentity | undefined;
  let snapshot: WindowsTerminalSnapshot = { status: 'idle', error: '', sessionId: '', buffer: emptyBuffer() };
  const emit = () => listeners.forEach((listener) => listener());
  const update = (next: Partial<WindowsTerminalSnapshot>) => {
    snapshot = { ...snapshot, ...next };
    emit();
  };
  const clearFastProbe = () => {
    if (fastProbeTimer !== null) {
      clearTimeout(fastProbeTimer);
      fastProbeTimer = null;
    }
  };
  const clearTimers = () => {
        if ((heartbeatTimer !== null)) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
        if ((reconnectTimer !== null)) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    clearFastProbe();
  };
  const disconnect = () => {
    isManualDisconnect = true;
    lastErrorNonRetryable = false;
    hasConnectedOnce = false;
    lastPongAt = 0;
    lastTarget = null;
    identity = undefined;
    reconnectAttempts = 0;
    generation += 1;
    clearTimers();
    const current = socket;
    socket = null;
        if ((current && current.readyState < WebSocket.CLOSING)) current.close(1000, 'windows shell disconnect');
    snapshot = { status: 'idle', error: '', sessionId: '', buffer: emptyBuffer() };
    emit();
  };
  const handleMessage = (message: BridgeServerMessage) => {
if ((message.type !== 'buffer-sync')) return undefined;
update({ buffer: applyBufferSyncToSessionBuffer(snapshot.buffer, message.payload, CACHE_LINES), lastRequestKey: undefined });
return undefined;
};

  const triggerZombieReconnect = (reason: string) => {
    clearTimers();
    const targetToRetry = lastTarget;
    const staleSocket = socket;
    socket = null;
    generation += 1;
    update({ status: 'error', error: reason });
    if (staleSocket && staleSocket.readyState < WebSocket.CLOSING) {
      staleSocket.close(1000, reason);
    }
    if (!isManualDisconnect && !lastErrorNonRetryable && targetToRetry) {
      reconnectAttempts = 0;
      connectInternal(targetToRetry, true);
    }
  };

  const connectInternal = (target: WindowsTerminalTarget, isReconnect: boolean) => {
      isManualDisconnect = false;
      lastErrorNonRetryable = false;
      lastTarget = target;
            if ((!isReconnect)) {
        identity = undefined;
        reconnectAttempts = 0;
        hasConnectedOnce = false;
      }
      const currentGeneration = ++generation;
      clearTimers();
      const previous = socket;
      socket = null;
            if ((previous && previous.readyState < WebSocket.CLOSING)) previous.close(1000, 'windows shell disconnect');
      update({ status: 'connecting' });
      const openRequestId = crypto.randomUUID();
      let terminalRejected = false;
      const connectionSocket = openBridgeConnection({
        bridgeHost: target.bridgeHost,
        bridgePort: target.bridgePort,
        authToken: target.authToken,
      }, {
        openRequestId,
        sessionName: target.sessionName,
        cols: 80,
        rows: 24,
      }, {
        onConnected: ({ sessionId }) => {
if ((generation !== currentGeneration)) return undefined;
hasConnectedOnce = true;
reconnectAttempts = 0;
lastErrorNonRetryable = false;
lastPongAt = Date.now();
clearFastProbe();
update({ status: 'connected', error: '', sessionId });
sendBridgeClientMessage(connectionSocket, { type: 'buffer-head-request' });
heartbeatTimer = setInterval(() => {
if ((generation !== currentGeneration || connectionSocket.readyState !== WebSocket.OPEN)) return undefined;
if (lastPongAt > 0 && Date.now() - lastPongAt > WIN_PONG_TIMEOUT_MS) {
  triggerZombieReconnect('Bridge heartbeat timed out');
  return undefined;
}
sendBridgeClientMessage(connectionSocket, { type: 'ping' });
return undefined;
}, WIN_HEARTBEAT_INTERVAL_MS);
return undefined;
},
        onMessage: (message) => {
          if (generation !== currentGeneration) return;
          lastPongAt = Date.now();
          clearFastProbe();
          handleMessage(message);
        },
        onError: (message, code) => {
if ((generation !== currentGeneration || terminalRejected)) return undefined;
terminalRejected = code === 'session_catalog_failed' || code === 'session_identity_mismatch';
if (terminalRejected || isBridgeAuthFailure(message, code)) {
  lastErrorNonRetryable = true;
}
update({ status: 'error', error: message });
return undefined;
},
        onClosed: (reason) => {
if ((generation !== currentGeneration)) return undefined;
clearTimers();
if ((terminalRejected)) {
  lastErrorNonRetryable = true;
  return undefined;
}
if ((snapshot.status !== 'idle')) update({ status: 'error', error: reason });
const isAuthClose = isBridgeAuthFailure(reason);
if (isAuthClose) {
  lastErrorNonRetryable = true;
  return undefined;
}
const canRetry = hasConnectedOnce || reconnectAttempts < WIN_MAX_INITIAL_CONNECT_RETRIES;
if ((!isManualDisconnect && lastTarget && canRetry)) {
              const delay = Math.min(
                WIN_RECONNECT_BACKOFF_BASE_MS * Math.pow(2, Math.min(reconnectAttempts, 10)),
                WIN_RECONNECT_BACKOFF_MAX_MS,
              );
              reconnectAttempts += 1;
              const retryTarget = lastTarget;
              reconnectTimer = setTimeout(() => {
  reconnectTimer = null;
    if ((generation !== currentGeneration || isManualDisconnect || lastErrorNonRetryable || !lastTarget)) return undefined;
    connectInternal(retryTarget, true);
  return undefined;
  }, delay);
}
return undefined;
},
      }, {
        existingSession: {
          identity,
          onResolved: (resolved) => {
                        if ((generation === currentGeneration)) identity = resolved;
          },
        },
      });
      socket = connectionSocket;
  };

  const runFastLivenessProbe = (source: 'online' | 'visibilitychange') => {
    if (isManualDisconnect || lastErrorNonRetryable || !lastTarget) return;
    if (source === 'visibilitychange' && typeof document !== 'undefined' && document.visibilityState !== 'visible') {
      return;
    }
    if (reconnectTimer !== null) {
      const retryTarget = lastTarget;
      clearTimers();
      reconnectAttempts = 0;
      connectInternal(retryTarget, true);
      return;
    }
    if (
      snapshot.status === 'connected'
      && socket
      && socket.readyState === WebSocket.OPEN
      && Date.now() - lastPongAt >= WIN_FAST_LIVENESS_SILENCE_THRESHOLD_MS
    ) {
      if (fastProbeTimer !== null) return;
      const probeGeneration = generation;
      const probeBaselinePongAt = lastPongAt;
      sendBridgeClientMessage(socket, { type: 'ping' });
      fastProbeTimer = setTimeout(() => {
        fastProbeTimer = null;
        if (
          generation !== probeGeneration
          || isManualDisconnect
          || lastErrorNonRetryable
          || !lastTarget
          || lastPongAt > probeBaselinePongAt
        ) {
          return;
        }
        triggerZombieReconnect('Bridge fast liveness probe timed out');
      }, WIN_FAST_LIVENESS_PROBE_TIMEOUT_MS);
    }
  };

  const onWindowOnline = () => runFastLivenessProbe('online');
  const onDocumentVisibilityChange = () => runFastLivenessProbe('visibilitychange');
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('online', onWindowOnline);
  }
  if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
    document.addEventListener('visibilitychange', onDocumentVisibilityChange);
  }

  return {
    getSnapshot: () => snapshot,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    connect: (target) => {
      connectInternal(target, false);
    },
    disconnect,
    sendInput: (data) => {
if ((snapshot.status !== 'connected' || !socket || socket.readyState !== WebSocket.OPEN)) return false;
sendBridgeClientMessage(socket, { type: 'input', payload: data });
return true;
},
    requestVisibleRange: ({ startIndex, endIndex }) => {
if ((!socket || socket.readyState !== WebSocket.OPEN)) return false;
if ((!canRequestWindowsVisibleRange(snapshot))) return false;
const requestStartIndex = Math.max(0, Math.floor(startIndex ?? snapshot.buffer.startIndex));
const requestEndIndex = Math.max(requestStartIndex, Math.floor(endIndex ?? snapshot.buffer.endIndex));
const requestKey = visibleRangeRequestKey(snapshot, requestStartIndex, requestEndIndex);
if ((snapshot.lastRequestKey === requestKey)) return false;
update({ lastRequestKey: requestKey });
sendBridgeClientMessage(socket, {
        type: 'buffer-sync-request',
        payload: {
          knownRevision: snapshot.buffer.revision,
          localStartIndex: snapshot.buffer.startIndex,
          localEndIndex: snapshot.buffer.endIndex,
          requestStartIndex,
          requestEndIndex,
          missingRanges: snapshot.buffer.gapRanges,
        },
      });
return true;
},
    dispose: () => {
      if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
        window.removeEventListener('online', onWindowOnline);
      }
      if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
        document.removeEventListener('visibilitychange', onDocumentVisibilityChange);
      }
      disconnect();
      listeners.clear();
  },
  };
}
