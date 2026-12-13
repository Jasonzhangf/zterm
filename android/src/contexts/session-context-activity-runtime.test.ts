import { describe, expect, it, vi } from 'vitest';
import {
  SESSION_TRANSPORT_KEEPALIVE_GRACE_MS,
  ensureActiveSessionFreshRuntime,
  resolveSessionTransportKeepaliveGrace,
} from './session-context-activity-runtime';
import type { ClientDaemonConnection } from '../lib/client-daemon-connection';
import { createSessionHeartbeatStore } from '../lib/session-heartbeat-store';
import { createSessionReconnectStore } from '../lib/session-reconnect-store';
import { createSessionTailRefreshStore } from '../lib/session-tail-refresh-store';

function makeDaemonConnection(ws: any = { readyState: WebSocket.OPEN }) {
  return {
    readSessionResource: vi.fn((sessionId: string) => ({ sessionId, socket: ws })),
    readSessionSocket: vi.fn(() => ws),
    readSessionTargetSocket: vi.fn(() => ws),
    readOpenSessionSocket: vi.fn(() => ws),
    sendSessionRaw: vi.fn(),
    sendSessionMessage: vi.fn(),
  } as unknown as ClientDaemonConnection & { readSessionSocket: ReturnType<typeof vi.fn> };
}

function createBaseOptions(overrides: Partial<Parameters<typeof ensureActiveSessionFreshRuntime>[0]> = {}) {
  const stateRef = {
    current: {
      sessions: [{
        id: 'session-1',
        state: 'connected',
      } as any],
      activeSessionId: 'session-1',
      liveSessionIds: [],
    },
  };
  const options: Parameters<typeof ensureActiveSessionFreshRuntime>[0] = {
    refreshOptions: {
      sessionId: 'session-1',
      source: 'active-reentry',
    },
    refs: {
      stateRef,
      tailRefreshStore: createSessionTailRefreshStore(),
      lastActiveReentryAtRef: { current: new Map<string, number>() },
      lastConnectedBaselineAtRef: { current: new Map<string, number>() },
      connectedBaselineBurstGuardRef: { current: new Set<string>() },
      heartbeatStore: createSessionHeartbeatStore(),
      lastHeadRequestAtRef: { current: new Map<string, number>() },
      reconnectStore: createSessionReconnectStore(),
    },
    readSessionTransportRuntime: () => ({ targetKey: '127.0.0.1:3333:' }),
    readSessionTargetRuntime: () => ({ sessionIds: ['session-1'] }),
    daemonConnection: makeDaemonConnection(),
    isReconnectInFlight: () => false,
    hasPendingSessionTransportOpen: () => false,
    isPendingSessionTransportOpenStale: () => false,
    isSessionTransportActivityStale: () => false,
    runtimeDebug: vi.fn(),
    updateSessionSync: vi.fn(),
    readSessionBufferSnapshot: () => ({ revision: 1, startIndex: 0, endIndex: 24 }),
    resetSessionTransportPullBookkeeping: vi.fn(),
    requestSessionBufferHead: vi.fn(() => true),
    resolveTerminalRefreshCadence: () => ({ headTickMs: 500, headStalePingMs: 500, pullRequestStaleMs: 1000 }),
    reconnectSession: vi.fn(),
    ...overrides,
  };
  return options;
}

describe('ensureActiveSessionFreshRuntime', () => {
  it('resolves keepalive grace from recent server activity or connected baseline', () => {
    const refs = createBaseOptions().refs;
    refs.heartbeatStore.recordServerActivity('session-1', 10_000);
    refs.lastConnectedBaselineAtRef.current.set('session-1', 20_000);

    expect(resolveSessionTransportKeepaliveGrace({
      sessionId: 'session-1',
      refs,
      now: 20_000 + SESSION_TRANSPORT_KEEPALIVE_GRACE_MS - 1,
    })).toEqual({
      active: true,
      lastAliveAt: 20_000,
      ageMs: SESSION_TRANSPORT_KEEPALIVE_GRACE_MS - 1,
      graceMs: SESSION_TRANSPORT_KEEPALIVE_GRACE_MS,
    });
    expect(resolveSessionTransportKeepaliveGrace({
      sessionId: 'session-1',
      refs,
      now: 20_000 + SESSION_TRANSPORT_KEEPALIVE_GRACE_MS,
    }).active).toBe(false);
  });

  it('requests head on the existing open socket for active reentry', () => {
    const ws = { readyState: WebSocket.OPEN } as any;
    const requestSessionBufferHead = vi.fn(() => true);
    const reconnectSession = vi.fn();
    const resetSessionTransportPullBookkeeping = vi.fn();
    const options = createBaseOptions({
      daemonConnection: makeDaemonConnection(ws),
      requestSessionBufferHead,
      reconnectSession,
      resetSessionTransportPullBookkeeping,
    });

    expect(ensureActiveSessionFreshRuntime(options)).toBe(true);
    expect(resetSessionTransportPullBookkeeping).toHaveBeenCalledWith('session-1', 'active-reentry');
    expect(requestSessionBufferHead).toHaveBeenCalledWith('session-1', ws, { force: undefined });
    expect(reconnectSession).not.toHaveBeenCalled();
  });

  it('refreshes a valid transport on foreground resume without retiring the active chain', () => {
    const ws = { readyState: WebSocket.OPEN } as any;
    const requestSessionBufferHead = vi.fn(() => true);
    const reconnectSession = vi.fn();
    const reopenSessionTerminalChannel = vi.fn();
    const options = createBaseOptions({
      refreshOptions: {
        sessionId: 'session-1',
        source: 'foreground-resume',
        forceHead: true,
        markResumeTail: true,
      },
      daemonConnection: makeDaemonConnection(ws),
      readSessionTerminalChannel: () => ({ state: 'open' }),
      requestSessionBufferHead,
      reconnectSession,
      reopenSessionTerminalChannel,
    });

    expect(ensureActiveSessionFreshRuntime(options)).toBe(true);
    expect(requestSessionBufferHead).toHaveBeenCalledWith('session-1', ws, { force: true });
    expect(reopenSessionTerminalChannel).not.toHaveBeenCalled();
    expect(reconnectSession).not.toHaveBeenCalled();
  });

  it('reopens a closed mux channel on an open target transport only for explicit resume', () => {
    const targetSocket = { readyState: WebSocket.OPEN } as any;
    const requestSessionBufferHead = vi.fn(() => true);
    const reconnectSession = vi.fn();
    const reopenSessionTerminalChannel = vi.fn();
    const options = createBaseOptions({
      refreshOptions: {
        sessionId: 'session-1',
        source: 'explicit-resume',
      },
      daemonConnection: makeDaemonConnection(targetSocket),
      readSessionTerminalChannel: () => ({ state: 'closed' }),
      requestSessionBufferHead,
      reconnectSession,
      reopenSessionTerminalChannel,
    });

    expect(ensureActiveSessionFreshRuntime(options)).toBe(true);
    expect(requestSessionBufferHead).not.toHaveBeenCalled();
    expect(reopenSessionTerminalChannel).toHaveBeenCalledWith('session-1');
    expect(reconnectSession).not.toHaveBeenCalled();
  });

  it('reopens a closed mux channel on an open target transport during foreground resume', () => {
    const targetSocket = { readyState: WebSocket.OPEN } as any;
    const requestSessionBufferHead = vi.fn(() => true);
    const reconnectSession = vi.fn();
    const reopenSessionTerminalChannel = vi.fn();
    const options = createBaseOptions({
      refreshOptions: {
        sessionId: 'session-1',
        source: 'foreground-resume',
        forceHead: true,
        markResumeTail: true,
      },
      daemonConnection: makeDaemonConnection(targetSocket),
      readSessionTerminalChannel: () => ({ state: 'closed' }),
      requestSessionBufferHead,
      reconnectSession,
      reopenSessionTerminalChannel,
    });

    expect(ensureActiveSessionFreshRuntime(options)).toBe(true);
    expect(requestSessionBufferHead).not.toHaveBeenCalled();
    expect(reopenSessionTerminalChannel).toHaveBeenCalledWith('session-1');
    expect(reconnectSession).not.toHaveBeenCalled();
  });

  it('reopens a closed mux channel when the projected session socket is null but the target transport is open', () => {
    const targetSocket = { readyState: WebSocket.OPEN } as any;
    const requestSessionBufferHead = vi.fn(() => true);
    const reconnectSession = vi.fn();
    const reopenSessionTerminalChannel = vi.fn();
    const options = createBaseOptions({
      refreshOptions: {
        sessionId: 'session-1',
        source: 'foreground-resume',
        forceHead: true,
        markResumeTail: true,
      },
      daemonConnection: {
        readSessionResource: () => ({
          sessionId: 'session-1',
          socket: null,
          terminalSocket: targetSocket,
          channel: { state: 'closed' },
        }),
        readSessionSocket: () => null,
        readSessionTargetSocket: () => targetSocket,
        readOpenSessionSocket: () => {
          throw new Error('image paste requires an open terminal mux channel');
        },
        sendSessionRaw: vi.fn(),
        sendSessionMessage: vi.fn(),
      } as any,
      readSessionTerminalChannel: () => ({ state: 'closed' }),
      readSessionTargetRuntime: () => ({ sessionIds: ['session-1'], terminalMuxReady: true }),
      requestSessionBufferHead,
      reconnectSession,
      reopenSessionTerminalChannel,
    });

    expect(ensureActiveSessionFreshRuntime(options)).toBe(true);
    expect(requestSessionBufferHead).not.toHaveBeenCalled();
    expect(reopenSessionTerminalChannel).toHaveBeenCalledWith('session-1');
    expect(reconnectSession).not.toHaveBeenCalled();
  });

  it('keeps active reentry from reopening a closed channel or reconnecting', () => {
    const targetSocket = { readyState: WebSocket.OPEN } as any;
    const requestSessionBufferHead = vi.fn(() => true);
    const reconnectSession = vi.fn();
    const reopenSessionTerminalChannel = vi.fn();
    const options = createBaseOptions({
      refreshOptions: {
        sessionId: 'session-1',
        source: 'active-reentry',
        forceHead: true,
        markResumeTail: true,
      },
      daemonConnection: makeDaemonConnection(targetSocket),
      readSessionTerminalChannel: () => ({ state: 'closed' }),
      requestSessionBufferHead,
      reconnectSession,
      reopenSessionTerminalChannel,
    });

    expect(ensureActiveSessionFreshRuntime(options)).toBe(false);
    expect(requestSessionBufferHead).not.toHaveBeenCalled();
    expect(reopenSessionTerminalChannel).not.toHaveBeenCalled();
    expect(reconnectSession).not.toHaveBeenCalled();
  });

  it('keeps active reentry data-refresh-only when the session socket projection is null but the target transport is open', () => {
    const targetSocket = { readyState: WebSocket.OPEN } as any;
    const requestSessionBufferHead = vi.fn(() => true);
    const reconnectSession = vi.fn();
    const reopenSessionTerminalChannel = vi.fn();
    const options = createBaseOptions({
      refreshOptions: {
        sessionId: 'session-1',
        source: 'active-reentry',
        forceHead: true,
        markResumeTail: true,
      },
      daemonConnection: {
        readSessionResource: () => ({
          sessionId: 'session-1',
          socket: null,
          terminalSocket: targetSocket,
          channel: { state: 'closed' },
        }),
        readSessionSocket: () => null,
        readSessionTargetSocket: () => targetSocket,
        readOpenSessionSocket: () => {
          throw new Error('image paste requires an open terminal mux channel');
        },
        sendSessionRaw: vi.fn(),
        sendSessionMessage: vi.fn(),
      } as any,
      readSessionTerminalChannel: () => ({ state: 'closed' }),
      readSessionTargetRuntime: () => ({ sessionIds: ['session-1'], terminalMuxReady: true }),
      requestSessionBufferHead,
      reconnectSession,
      reopenSessionTerminalChannel,
    });

    expect(ensureActiveSessionFreshRuntime(options)).toBe(false);
    expect(requestSessionBufferHead).not.toHaveBeenCalled();
    expect(reopenSessionTerminalChannel).not.toHaveBeenCalled();
    expect(reconnectSession).not.toHaveBeenCalled();
  });

  it('reattaches a missing transport on foreground resume instead of leaving it detached', () => {
    // A UI-detached connection-service projection leaves no JS socket while the
    // native owner still holds the target; foreground resume must re-attach the
    // projection (snapshot replay) rather than staying permanently detached.
    const requestSessionBufferHead = vi.fn();
    const reconnectSession = vi.fn();
    const options = createBaseOptions({
      refreshOptions: {
        sessionId: 'session-1',
        source: 'foreground-resume',
        forceHead: true,
        markResumeTail: true,
      },
      daemonConnection: makeDaemonConnection(null),
      requestSessionBufferHead,
      reconnectSession,
    });

    expect(ensureActiveSessionFreshRuntime(options)).toBe(true);
    expect(requestSessionBufferHead).not.toHaveBeenCalled();
    expect(reconnectSession).toHaveBeenCalledWith('session-1');
  });

  it('does not treat a missing channel handle as a closed mux channel while the socket is open', () => {
    const targetSocket = { readyState: WebSocket.OPEN } as any;
    const requestSessionBufferHead = vi.fn(() => true);
    const reconnectSession = vi.fn();
    const options = createBaseOptions({
      daemonConnection: makeDaemonConnection(targetSocket),
      readSessionTerminalChannel: () => null,
      requestSessionBufferHead,
      reconnectSession,
    });

    expect(ensureActiveSessionFreshRuntime(options)).toBe(true);
    expect(requestSessionBufferHead).toHaveBeenCalledWith('session-1', targetSocket, { force: undefined });
    expect(reconnectSession).not.toHaveBeenCalled();
  });

  it('marks resume-tail on active reentry even when an old local buffer exists', () => {
    const ws = { readyState: WebSocket.OPEN } as any;
    const refs = createBaseOptions().refs;
    const options = createBaseOptions({
      refreshOptions: {
        sessionId: 'session-1',
        source: 'active-reentry',
        forceHead: true,
        markResumeTail: true,
      },
      refs,
      daemonConnection: makeDaemonConnection(ws),
      readSessionBufferSnapshot: () => ({ revision: 9, startIndex: 100, endIndex: 124 }),
      requestSessionBufferHead: vi.fn(() => true),
    });

    expect(ensureActiveSessionFreshRuntime(options)).toBe(true);
    expect(refs.tailRefreshStore.hasPendingResumeTailRefresh('session-1')).toBe(true);
  });

  it('does not let active reentry guards suppress an explicit resume forced head request', () => {
    const now = 2000;
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(now);
    const ws = { readyState: WebSocket.OPEN } as any;
    const requestSessionBufferHead = vi.fn(() => true);
    const reconnectSession = vi.fn();
    const refs = createBaseOptions().refs;
    refs.lastActiveReentryAtRef.current.set('session-1', now - 100);
    refs.connectedBaselineBurstGuardRef.current.add('session-1');
    const options = createBaseOptions({
      refreshOptions: {
        sessionId: 'session-1',
        source: 'explicit-resume',
        forceHead: true,
        markResumeTail: true,
      },
      refs,
      daemonConnection: makeDaemonConnection(ws),
      requestSessionBufferHead,
      reconnectSession,
    });

    try {
      expect(ensureActiveSessionFreshRuntime(options)).toBe(true);
      expect(requestSessionBufferHead).toHaveBeenCalledWith('session-1', ws, { force: true });
      expect(refs.tailRefreshStore.hasPendingResumeTailRefresh('session-1')).toBe(true);
      expect(refs.connectedBaselineBurstGuardRef.current.has('session-1')).toBe(true);
      expect(reconnectSession).not.toHaveBeenCalled();
    } finally {
      nowSpy.mockRestore();
    }
  });

  it('waits for a connecting same-session socket instead of reconnecting', () => {
    const reconnectSession = vi.fn();
    const requestSessionBufferHead = vi.fn();
    const options = createBaseOptions({
      daemonConnection: makeDaemonConnection({ readyState: WebSocket.CONNECTING }),
      reconnectSession,
      requestSessionBufferHead,
    });

    expect(ensureActiveSessionFreshRuntime(options)).toBe(false);
    expect(requestSessionBufferHead).not.toHaveBeenCalled();
    expect(reconnectSession).not.toHaveBeenCalled();
  });

  it('reconnects explicit resume when pending transport-open bookkeeping is stale', () => {
    const reconnectSession = vi.fn();
    const updateSessionSync = vi.fn();
    const options = createBaseOptions({
      refreshOptions: {
        sessionId: 'session-1',
        source: 'explicit-resume',
      },
      daemonConnection: makeDaemonConnection(null),
      hasPendingSessionTransportOpen: () => true,
      isPendingSessionTransportOpenStale: () => true,
      reconnectSession,
      updateSessionSync,
      refs: {
        ...createBaseOptions().refs,
        stateRef: {
          current: {
            sessions: [{ id: 'session-1', state: 'reconnecting' } as any],
            activeSessionId: 'session-1',
            liveSessionIds: [],
          },
        },
      },
    });

    expect(ensureActiveSessionFreshRuntime(options)).toBe(true);
    expect(updateSessionSync).not.toHaveBeenCalledWith('session-1', {
      state: 'reconnecting',
      lastError: 'Waiting for existing websocket open',
    });
    expect(reconnectSession).toHaveBeenCalledWith('session-1');
  });

  it('preserves an explicit resume tail demand after reconnecting a closed transport', () => {
    const refs = createBaseOptions().refs;
    const reconnectSession = vi.fn(() => {
      refs.tailRefreshStore.clearPendingTailRefreshMarks('session-1');
    });
    const options = createBaseOptions({
      refreshOptions: {
        sessionId: 'session-1',
        source: 'explicit-resume',
        forceHead: true,
        markResumeTail: true,
      },
      refs,
      daemonConnection: makeDaemonConnection(null),
      reconnectSession,
    });

    expect(ensureActiveSessionFreshRuntime(options)).toBe(true);
    expect(reconnectSession).toHaveBeenCalledWith('session-1');
    expect(refs.tailRefreshStore.hasPendingResumeTailRefresh('session-1')).toBe(true);
  });

  it('waits for a fresh pending transport open whose socket is still connecting', () => {
    const reconnectSession = vi.fn();
    const updateSessionSync = vi.fn();
    const options = createBaseOptions({
      refreshOptions: {
        sessionId: 'session-1',
        source: 'explicit-resume',
      },
      daemonConnection: makeDaemonConnection({ readyState: WebSocket.CONNECTING }),
      hasPendingSessionTransportOpen: () => true,
      isPendingSessionTransportOpenStale: () => false,
      reconnectSession,
      updateSessionSync,
      refs: {
        ...createBaseOptions().refs,
        stateRef: {
          current: {
            sessions: [{ id: 'session-1', state: 'reconnecting' } as any],
            activeSessionId: 'session-1',
            liveSessionIds: [],
          },
        },
      },
    });

    expect(ensureActiveSessionFreshRuntime(options)).toBe(false);
    expect(updateSessionSync).toHaveBeenCalledWith('session-1', {
      state: 'reconnecting',
      lastError: 'Waiting for existing websocket open',
    });
    expect(reconnectSession).not.toHaveBeenCalled();
  });

  it('rebuilds an orphaned pending transport open whose socket is already gone', () => {
    const reconnectSession = vi.fn();
    const options = createBaseOptions({
      refreshOptions: {
        sessionId: 'session-1',
        source: 'explicit-resume',
      },
      daemonConnection: makeDaemonConnection(null),
      hasPendingSessionTransportOpen: () => true,
      isPendingSessionTransportOpenStale: () => false,
      reconnectSession,
      refs: {
        ...createBaseOptions().refs,
        stateRef: {
          current: {
            sessions: [{ id: 'session-1', state: 'reconnecting' } as any],
            activeSessionId: 'session-1',
            liveSessionIds: [],
          },
        },
      },
    });

    expect(ensureActiveSessionFreshRuntime(options)).toBe(true);
    expect(reconnectSession).toHaveBeenCalledWith('session-1');
  });

  it('rebuilds an orphaned pending transport open whose socket already closed', () => {
    const reconnectSession = vi.fn();
    const options = createBaseOptions({
      refreshOptions: {
        sessionId: 'session-1',
        source: 'explicit-resume',
      },
      daemonConnection: makeDaemonConnection({ readyState: WebSocket.CLOSED }),
      hasPendingSessionTransportOpen: () => true,
      isPendingSessionTransportOpenStale: () => false,
      reconnectSession,
      refs: {
        ...createBaseOptions().refs,
        stateRef: {
          current: {
            sessions: [{ id: 'session-1', state: 'reconnecting' } as any],
            activeSessionId: 'session-1',
            liveSessionIds: [],
          },
        },
      },
    });

    expect(ensureActiveSessionFreshRuntime(options)).toBe(true);
    expect(reconnectSession).toHaveBeenCalledWith('session-1');
  });

  it('does not reconnect closed sessions from passive active reentry', () => {
    const reconnectSession = vi.fn();
    const options = createBaseOptions({
      daemonConnection: makeDaemonConnection(null),
      reconnectSession,
      refs: {
        ...createBaseOptions().refs,
        stateRef: {
          current: {
            sessions: [{ id: 'session-1', state: 'closed' } as any],
            activeSessionId: 'session-1',
            liveSessionIds: [],
          },
        },
      },
    });

    expect(ensureActiveSessionFreshRuntime(options)).toBe(false);
    expect(reconnectSession).not.toHaveBeenCalled();
  });

  it('allows explicit resume to reconnect a closed session through the unique reconnect owner', () => {
    const reconnectSession = vi.fn();
    const options = createBaseOptions({
      refreshOptions: {
        sessionId: 'session-1',
        source: 'explicit-resume',
      },
      daemonConnection: makeDaemonConnection(null),
      reconnectSession,
      refs: {
        ...createBaseOptions().refs,
        stateRef: {
          current: {
            sessions: [{ id: 'session-1', state: 'closed' } as any],
            activeSessionId: 'session-1',
            liveSessionIds: [],
          },
        },
      },
    });

    expect(ensureActiveSessionFreshRuntime(options)).toBe(true);
    expect(reconnectSession).toHaveBeenCalledWith('session-1');
  });

  it('keeps a recently alive unavailable transport in the keepalive grace window during explicit resume', () => {
    const now = 100_000;
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(now);
    const reconnectSession = vi.fn();
    const runtimeDebug = vi.fn();
    const refs = createBaseOptions().refs;
    refs.heartbeatStore.recordServerActivity('session-1', now - 5_000);
    const options = createBaseOptions({
      refreshOptions: {
        sessionId: 'session-1',
        source: 'explicit-resume',
      },
      refs,
      daemonConnection: makeDaemonConnection({ readyState: WebSocket.CONNECTING }),
      reconnectSession,
      runtimeDebug,
    });

    try {
      expect(ensureActiveSessionFreshRuntime(options)).toBe(false);
      expect(reconnectSession).not.toHaveBeenCalled();
      expect(runtimeDebug).toHaveBeenCalledWith('session.transport.explicit-resume.skip', expect.objectContaining({
        keepaliveGraceActive: true,
        reason: 'keepalive-grace',
      }));
    } finally {
      nowSpy.mockRestore();
    }
  });

  it('does not reconnect active tick recovery even after keepalive grace expires', () => {
    const now = 100_000;
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(now);
    const reconnectSession = vi.fn();
    const refs = createBaseOptions().refs;
    refs.heartbeatStore.recordServerActivity('session-1', now - 5_000);
    const options = createBaseOptions({
      refreshOptions: {
        sessionId: 'session-1',
        source: 'active-tick',
      },
      refs,
      daemonConnection: makeDaemonConnection({ readyState: WebSocket.CLOSED }),
      reconnectSession,
    });

    try {
      expect(ensureActiveSessionFreshRuntime(options)).toBe(false);
      expect(reconnectSession).not.toHaveBeenCalled();
    } finally {
      nowSpy.mockRestore();
    }
  });

  it('reconnects an unavailable transport after the keepalive grace window expires', () => {
    const now = 300_000;
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(now);
    const reconnectSession = vi.fn();
    const refs = createBaseOptions().refs;
    refs.lastConnectedBaselineAtRef.current.set('session-1', now - SESSION_TRANSPORT_KEEPALIVE_GRACE_MS - 1);
    const options = createBaseOptions({
      refreshOptions: {
        sessionId: 'session-1',
        source: 'explicit-resume',
      },
      refs,
      daemonConnection: makeDaemonConnection(null),
      reconnectSession,
    });

    try {
      expect(ensureActiveSessionFreshRuntime(options)).toBe(true);
      expect(reconnectSession).toHaveBeenCalledWith('session-1');
    } finally {
      nowSpy.mockRestore();
    }
  });

  it('keeps current reconnect in-flight behavior while inside keepalive grace', () => {
    const now = 100_000;
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(now);
    const reconnectSession = vi.fn();
    const refs = createBaseOptions().refs;
    refs.heartbeatStore.recordServerActivity('session-1', now - 5_000);
    const options = createBaseOptions({
      refreshOptions: {
        sessionId: 'session-1',
        source: 'explicit-resume',
      },
      refs,
      daemonConnection: makeDaemonConnection(null),
      isReconnectInFlight: () => true,
      reconnectSession,
    });

    try {
      expect(ensureActiveSessionFreshRuntime(options)).toBe(false);
      expect(reconnectSession).not.toHaveBeenCalled();
    } finally {
      nowSpy.mockRestore();
    }
  });

  it('marks a same-socket head probe pending and clears no transport when the probe is fresh', () => {
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(1000);
    const ws = { readyState: WebSocket.OPEN } as any;
    const requestSessionBufferHead = vi.fn(() => true);
    const reconnectSession = vi.fn();
    const refs = createBaseOptions().refs;
    const options = createBaseOptions({
      refs,
      daemonConnection: makeDaemonConnection(ws),
      requestSessionBufferHead,
      reconnectSession,
      resolveTerminalRefreshCadence: () => ({ headTickMs: 500, headStalePingMs: 500, pullRequestStaleMs: 1200 }),
    });

    try {
      expect(ensureActiveSessionFreshRuntime(options)).toBe(true);
      expect(requestSessionBufferHead).toHaveBeenCalledWith('session-1', ws, { force: undefined });
      expect(refs.reconnectStore.readStaleTransportProbeAt('session-1')).toBe(1000);
      expect(reconnectSession).not.toHaveBeenCalled();
    } finally {
      nowSpy.mockRestore();
    }
  });

  it('reissues buffer head without rebuilding an open transport when its response times out', () => {
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(2500);
    const ws = { readyState: WebSocket.OPEN } as any;
    const requestSessionBufferHead = vi.fn(() => true);
    const reconnectSession = vi.fn();
    const refs = createBaseOptions().refs;
    refs.reconnectStore.markStaleTransportProbe('session-1', 1000);
    const options = createBaseOptions({
      refs,
      daemonConnection: makeDaemonConnection(ws),
      requestSessionBufferHead,
      reconnectSession,
      resolveTerminalRefreshCadence: () => ({ headTickMs: 500, headStalePingMs: 500, pullRequestStaleMs: 1200 }),
    });

    try {
      expect(ensureActiveSessionFreshRuntime(options)).toBe(true);
      expect(requestSessionBufferHead).toHaveBeenCalledWith('session-1', ws, { force: undefined });
      expect(reconnectSession).not.toHaveBeenCalled();
      expect(refs.reconnectStore.readStaleTransportProbeAt('session-1')).toBe(2500);
    } finally {
      nowSpy.mockRestore();
    }
  });

  it('does not reconnect while the same-socket head probe is still inside the response budget', () => {
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(1500);
    const ws = { readyState: WebSocket.OPEN } as any;
    const requestSessionBufferHead = vi.fn(() => true);
    const reconnectSession = vi.fn();
    const refs = createBaseOptions().refs;
    refs.reconnectStore.markStaleTransportProbe('session-1', 1000);
    const options = createBaseOptions({
      refs,
      daemonConnection: makeDaemonConnection(ws),
      requestSessionBufferHead,
      reconnectSession,
      resolveTerminalRefreshCadence: () => ({ headTickMs: 500, headStalePingMs: 500, pullRequestStaleMs: 1200 }),
    });

    try {
      expect(ensureActiveSessionFreshRuntime(options)).toBe(true);
      expect(requestSessionBufferHead).toHaveBeenCalledWith('session-1', ws, { force: undefined });
      expect(reconnectSession).not.toHaveBeenCalled();
      expect(refs.reconnectStore.readStaleTransportProbeAt('session-1')).toBe(1000);
    } finally {
      nowSpy.mockRestore();
    }
  });

  it('does not stack active-tick head probes while a same-socket probe is still pending', () => {
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(1500);
    const ws = { readyState: WebSocket.OPEN } as any;
    const requestSessionBufferHead = vi.fn(() => true);
    const reconnectSession = vi.fn();
    const runtimeDebug = vi.fn();
    const refs = createBaseOptions().refs;
    refs.reconnectStore.markStaleTransportProbe('session-1', 1000);
    const options = createBaseOptions({
      refreshOptions: {
        sessionId: 'session-1',
        source: 'active-tick',
      },
      refs,
      daemonConnection: makeDaemonConnection(ws),
      requestSessionBufferHead,
      reconnectSession,
      runtimeDebug,
      resolveTerminalRefreshCadence: () => ({ headTickMs: 500, headStalePingMs: 500, pullRequestStaleMs: 1200 }),
    });

    try {
      expect(ensureActiveSessionFreshRuntime(options)).toBe(false);
      expect(requestSessionBufferHead).not.toHaveBeenCalled();
      expect(reconnectSession).not.toHaveBeenCalled();
      expect(refs.reconnectStore.readStaleTransportProbeAt('session-1')).toBe(1000);
      expect(runtimeDebug).toHaveBeenCalledWith('session.transport.active-tick.head-probe.pending', expect.objectContaining({
        sessionId: 'session-1',
        pendingProbeAgeMs: 500,
      }));
    } finally {
      nowSpy.mockRestore();
    }
  });
});
