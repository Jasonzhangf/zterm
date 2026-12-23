// @policy-table
import {
  isBridgeAuthFailure,
  applyBufferSyncToSessionBuffer,
  createTmuxSession,
  createSessionBufferState,
  fetchTmuxSessions,
  killTmuxSession,
  openBridgeConnection,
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
const WIN_HEARTBEAT_INTERVAL_MS = 10_000;
const WIN_RECONNECT_BACKOFF_BASE_MS = 1_000;
const WIN_RECONNECT_BACKOFF_MAX_MS = 15_000;
const WIN_MAX_RECONNECT_ATTEMPTS = 5;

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
return (!normalized) ? (() => { return Promise.reject(new Error('Session name is required')); })() : (() => {
return run(() => createTmuxSession(normalizeControlTarget(target), normalized));
})();
},
    close: (target, sessionName) => {
const normalized = normalizeWindowsNewSessionName(sessionName);
return (!normalized) ? (() => { return Promise.reject(new Error('Session name is required')); })() : (() => {
return run(() => killTmuxSession(normalizeControlTarget(target), normalized));
})();
},
  };
}

export function createWindowsTerminalSession(): WindowsTerminalSession {
  const listeners = new Set<() => void>();
  let socket: BridgeTransportSocket | null = null;
  let generation = 0;
  let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let reconnectAttempts = 0;
  let lastTarget: WindowsTerminalTarget | null = null;
  let identity: BridgeSessionIdentity | undefined;
  let snapshot: WindowsTerminalSnapshot = { status: 'idle', error: '', sessionId: '', buffer: emptyBuffer() };
  const emit = () => listeners.forEach((listener) => listener());
  const update = (next: Partial<WindowsTerminalSnapshot>) => {
    snapshot = { ...snapshot, ...next };
    emit();
  };
  const clearTimers = () => {
    ((heartbeatTimer !== null) ? (() => {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    })() : undefined);
    ((reconnectTimer !== null) ? (() => {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    })() : undefined);
  };
  const disconnect = () => {
    lastTarget = null;
    identity = undefined;
    reconnectAttempts = 0;
    generation += 1;
    clearTimers();
    const current = socket;
    socket = null;
    ((current && current.readyState < WebSocket.CLOSING) ? (() => { current.close(1000, 'windows shell disconnect'); })() : undefined);
    snapshot = { status: 'idle', error: '', sessionId: '', buffer: emptyBuffer() };
    emit();
  };
  const handleMessage = (message: BridgeServerMessage) => {
return (message.type !== 'buffer-sync') ? (() => { return; })() : (() => {
update({ buffer: applyBufferSyncToSessionBuffer(snapshot.buffer, message.payload, CACHE_LINES), lastRequestKey: undefined });
})();
};

  const connectInternal = (target: WindowsTerminalTarget, isReconnect: boolean) => {
      lastTarget = target;
      ((!isReconnect) ? (() => {
        identity = undefined;
        reconnectAttempts = 0;
      })() : undefined);
      const currentGeneration = ++generation;
      clearTimers();
      const previous = socket;
      socket = null;
      ((previous && previous.readyState < WebSocket.CLOSING) ? (() => { previous.close(1000, 'windows shell disconnect'); })() : undefined);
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
return (generation !== currentGeneration) ? (() => { return; })() : (() => {
reconnectAttempts = 0;
update({ status: 'connected', error: '', sessionId });
connectionSocket.send(JSON.stringify({ type: 'buffer-head-request' }));
heartbeatTimer = setInterval(() => {
return (generation !== currentGeneration || connectionSocket.readyState !== WebSocket.OPEN) ? (() => {
              return;
            })() : (() => {
connectionSocket.send(JSON.stringify({ type: 'ping' }));
})();
}, WIN_HEARTBEAT_INTERVAL_MS);
})();
},
        onMessage: (message) => {
          ((generation === currentGeneration) ? (() => { handleMessage(message); })() : undefined);
        },
        onError: (message, code) => {
return (generation !== currentGeneration || terminalRejected) ? (() => { return; })() : (() => {
terminalRejected = code === 'session_catalog_failed' || code === 'session_identity_mismatch';
update({ status: 'error', error: message });
})();
},
        onClosed: (reason) => {
return (generation !== currentGeneration) ? (() => { return; })() : (() => {
clearTimers();
return (terminalRejected) ? (() => { return; })() : (() => {
((snapshot.status !== 'idle') ? (() => {
            update({ status: 'error', error: reason });
          })() : undefined);
const isAuthClose = isBridgeAuthFailure(reason);
((!isAuthClose && lastTarget && reconnectAttempts < WIN_MAX_RECONNECT_ATTEMPTS) ? (() => {
            const delay = Math.min(
              WIN_RECONNECT_BACKOFF_BASE_MS * (1 << reconnectAttempts),
              WIN_RECONNECT_BACKOFF_MAX_MS,
            );
            reconnectAttempts += 1;
            const retryTarget = lastTarget;
            reconnectTimer = setTimeout(() => {
reconnectTimer = null;
return (generation !== currentGeneration || !lastTarget) ? (() => { return; })() : (() => {
connectInternal(retryTarget, true);
})();
}, delay);
          })() : undefined);
})();
})();
},
      }, {
        existingSession: {
          identity,
          onResolved: (resolved) => {
            ((generation === currentGeneration) ? (() => { identity = resolved; })() : undefined);
          },
        },
      });
      socket = connectionSocket;
  };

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
return (snapshot.status !== 'connected' || !socket || socket.readyState !== WebSocket.OPEN) ? (() => { return false; })() : (() => {
socket.send(JSON.stringify({ type: 'input', payload: data }));
return true;
})();
},
    requestVisibleRange: ({ startIndex, endIndex }) => {
return (!socket || socket.readyState !== WebSocket.OPEN) ? (() => { return false; })() : (!canRequestWindowsVisibleRange(snapshot)) ? (() => { return false; })() : (() => {
const requestStartIndex = Math.max(0, Math.floor(startIndex ?? snapshot.buffer.startIndex));
const requestEndIndex = Math.max(requestStartIndex, Math.floor(endIndex ?? snapshot.buffer.endIndex));
const requestKey = visibleRangeRequestKey(snapshot, requestStartIndex, requestEndIndex);
return (snapshot.lastRequestKey === requestKey) ? (() => { return false; })() : (() => {
update({ lastRequestKey: requestKey });
socket.send(JSON.stringify({
        type: 'buffer-sync-request',
        payload: {
          knownRevision: snapshot.buffer.revision,
          localStartIndex: snapshot.buffer.startIndex,
          localEndIndex: snapshot.buffer.endIndex,
          requestStartIndex,
          requestEndIndex,
          missingRanges: snapshot.buffer.gapRanges,
        },
      }));
return true;
})();
})();
},
    dispose: () => {
      disconnect();
      listeners.clear();
  },
  };
}
