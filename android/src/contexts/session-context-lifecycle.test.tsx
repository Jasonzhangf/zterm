// @vitest-environment jsdom

import { act, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildLifecycleRefreshTargets,
  buildPassiveVisibleRefreshTargets,
  collectNewlyMaterializedLiveSessionIds,
  collectNewlyVisibleLiveSessionIds,
  selectNextPassiveVisibleRefreshCandidate,
  shouldScheduleActiveTickRefresh,
  shouldSchedulePassiveVisibleTickRefresh,
  useSessionContextLifecycle,
  FOREGROUND_ATTACH_LEASE_RENEW_INTERVAL_MS,
} from './session-context-lifecycle';
import { createSessionHeartbeatStore } from '../lib/session-heartbeat-store';
import { createSessionReconnectStore } from '../lib/session-reconnect-store';
import {
  createSessionTransportRuntimeStore,
  getSessionTransportRuntime,
  setTargetTerminalTransport,
  upsertSessionTransportRuntime,
} from '../lib/session-transport-runtime';
import {
  createTerminalChannelMuxStore,
  ensureSessionTerminalChannel,
  updateSessionTerminalChannelState,
} from '../lib/terminal-channel-mux-runtime';

type EnsureActiveSessionFreshFn = Parameters<typeof useSessionContextLifecycle>[0]['ensureActiveSessionFresh'];

describe('session-context-lifecycle', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('collects newly visible live pane sessions as reentry targets', () => {
    expect(collectNewlyVisibleLiveSessionIds(['s1'], ['s1', 's2'])).toEqual(['s2']);
    expect(collectNewlyVisibleLiveSessionIds(['s1', 's2'], ['s1', 's2'])).toEqual([]);
  });

  it('builds active tick refresh targets from active only', () => {
    expect(buildLifecycleRefreshTargets({
      activeSessionId: 's1',
      liveSessionIds: ['s1', 's2', 's3'],
    } as any)).toEqual(['s1']);
    expect(buildLifecycleRefreshTargets({
      activeSessionId: null,
      liveSessionIds: ['s2'],
    } as any)).toEqual([]);
  });

  it('builds passive visible refresh targets without the active session', () => {
    expect(buildPassiveVisibleRefreshTargets({
      activeSessionId: 's1',
      liveSessionIds: ['s1', 's2', 's3', 's2'],
    } as any)).toEqual(['s2', 's3']);
    expect(buildPassiveVisibleRefreshTargets({
      activeSessionId: null,
      liveSessionIds: ['s2'],
    } as any)).toEqual(['s2']);
  });

  it('selects one passive visible pane refresh per tick in round-robin order', () => {
    const first = selectNextPassiveVisibleRefreshCandidate(['s2', 's3', 's4'], 0, () => true);
    expect(first).toEqual({ sessionId: 's2', nextCursor: 1 });

    const second = selectNextPassiveVisibleRefreshCandidate(['s2', 's3', 's4'], first.nextCursor, () => true);
    expect(second).toEqual({ sessionId: 's3', nextCursor: 2 });

    const skipped = selectNextPassiveVisibleRefreshCandidate(
      ['s2', 's3', 's4'],
      second.nextCursor,
      (sessionId) => sessionId !== 's4',
    );
    expect(skipped).toEqual({ sessionId: 's2', nextCursor: 1 });
  });

  it('advances the passive visible cursor past the selected stale pane after skipping fresh panes', () => {
    const first = selectNextPassiveVisibleRefreshCandidate(
      ['fresh-a', 'stale-b', 'stale-c'],
      0,
      (sessionId) => sessionId !== 'fresh-a',
    );
    expect(first).toEqual({ sessionId: 'stale-b', nextCursor: 2 });

    const second = selectNextPassiveVisibleRefreshCandidate(
      ['fresh-a', 'stale-b', 'stale-c'],
      first.nextCursor,
      (sessionId) => sessionId !== 'fresh-a',
    );
    expect(second).toEqual({ sessionId: 'stale-c', nextCursor: 0 });
  });

  it('rejects invalid passive visible refresh cursors instead of coercing them to the first pane', () => {
    expect(() => selectNextPassiveVisibleRefreshCandidate(['s2'], Number.NaN, () => true)).toThrow(
      '[session-context-lifecycle] passive visible refresh cursor must be a non-negative integer.',
    );
    expect(() => selectNextPassiveVisibleRefreshCandidate(['s2'], -1, () => true)).toThrow(
      '[session-context-lifecycle] passive visible refresh cursor must be a non-negative integer.',
    );
    expect(() => selectNextPassiveVisibleRefreshCandidate(['s2'], 0.5, () => true)).toThrow(
      '[session-context-lifecycle] passive visible refresh cursor must be a non-negative integer.',
    );
  });

  it('schedules active tick only for non-connected or stale-silent sessions', () => {
    const heartbeatStore = createSessionHeartbeatStore();
    heartbeatStore.recordTerminalActivity('connected-fresh', 9_900);
    heartbeatStore.recordTerminalActivity('connected-stale', 9_700);
    const state = {
      sessions: [
        { id: 'connected-fresh', state: 'connected' },
        { id: 'connected-stale', state: 'connected' },
        { id: 'connecting', state: 'connecting' },
      ],
    } as any;

    expect(shouldScheduleActiveTickRefresh({
      state,
      sessionId: 'connected-fresh',
      heartbeatStore,
      headStalePingMs: 200,
      now: 10_000,
    })).toBe(false);

    expect(shouldScheduleActiveTickRefresh({
      state,
      sessionId: 'connected-stale',
      heartbeatStore,
      headStalePingMs: 200,
      now: 10_000,
    })).toBe(true);

    expect(shouldScheduleActiveTickRefresh({
      state,
      sessionId: 'connecting',
      heartbeatStore,
      headStalePingMs: 200,
      now: 10_000,
    })).toBe(true);
  });

  it('schedules active tick from terminal render freshness instead of generic server activity', () => {
    const state = {
      sessions: [{ id: 'session-1', state: 'connected' }],
      activeSessionId: 'session-1',
      liveSessionIds: ['session-1'],
    } as any;
    const heartbeatStore = createSessionHeartbeatStore();
    heartbeatStore.recordServerActivity('session-1', 9_950);
    heartbeatStore.recordTerminalActivity('session-1', 9_000);

    expect(shouldScheduleActiveTickRefresh({
      state,
      sessionId: 'session-1',
      heartbeatStore,
      headStalePingMs: 200,
      now: 10_000,
    } as any)).toBe(true);
  });

  it('uses connected baseline only as a bounded initial head freshness window', () => {
    const state = {
      sessions: [{ id: 'session-1', state: 'connected' }],
      activeSessionId: 'session-1',
      liveSessionIds: ['session-1'],
    } as any;
    const heartbeatStore = createSessionHeartbeatStore();
    heartbeatStore.recordServerActivity('session-1', 9_990);
    const lastConnectedBaselineAtRef = { current: new Map<string, number>([
      ['session-1', 9_900],
    ]) };

    expect(shouldScheduleActiveTickRefresh({
      state,
      sessionId: 'session-1',
      heartbeatStore,
      lastConnectedBaselineAtRef,
      headStalePingMs: 200,
      now: 10_000,
    })).toBe(false);

    expect(shouldScheduleActiveTickRefresh({
      state,
      sessionId: 'session-1',
      heartbeatStore,
      lastConnectedBaselineAtRef,
      headStalePingMs: 200,
      now: 10_101,
    })).toBe(true);
  });

  it('keeps passive visible pane sessions refreshing before first server activity on the slow lane', () => {
    const state = {
      sessions: [
        { id: 'active-pane', state: 'connected' },
        { id: 'passive-pane', state: 'connected' },
      ],
      activeSessionId: 'active-pane',
      liveSessionIds: ['active-pane', 'passive-pane'],
    } as any;

    expect(shouldSchedulePassiveVisibleTickRefresh({
      state,
      sessionId: 'passive-pane',
      heartbeatStore: createSessionHeartbeatStore(),
      headStalePingMs: 200,
      now: 10_000,
    })).toBe(true);
  });

  it('does not treat visible non-active panes as active tick refresh targets before first server activity', () => {
    const state = {
      sessions: [
        { id: 'active-pane', state: 'connected' },
        { id: 'passive-pane', state: 'connected' },
      ],
      activeSessionId: 'active-pane',
      liveSessionIds: ['active-pane', 'passive-pane'],
    } as any;

    expect(shouldScheduleActiveTickRefresh({
      state,
      sessionId: 'passive-pane',
      heartbeatStore: createSessionHeartbeatStore(),
      headStalePingMs: 200,
      now: 10_000,
    })).toBe(false);

    expect(shouldSchedulePassiveVisibleTickRefresh({
      state,
      sessionId: 'passive-pane',
      heartbeatStore: createSessionHeartbeatStore(),
      headStalePingMs: 200,
      now: 10_000,
    })).toBe(true);
  });

  it('treats the first live pane id snapshot as newly visible so split cold start opens non-active panes', () => {
    expect(collectNewlyVisibleLiveSessionIds([], ['s1', 's2'])).toEqual(['s1', 's2']);
  });

  it('treats later runtime shell materialization as a live pane resume target', () => {
    expect(collectNewlyMaterializedLiveSessionIds(
      ['s1'],
      ['s1', 's2'],
      ['s1', 's2'],
    )).toEqual(['s2']);
    expect(collectNewlyMaterializedLiveSessionIds(
      ['s1'],
      ['s1', 's2'],
      ['s1'],
    )).toEqual([]);
  });

  it('triggers explicit resume refresh exactly once when app foreground truth flips back to active', async () => {
    vi.useFakeTimers();
    const ensureActiveSessionFresh = vi.fn(() => true);

    function Harness({ appForegroundActive }: { appForegroundActive: boolean }) {
      useSessionContextLifecycle({
        appForegroundActive,
        state: {
          sessions: [{ id: 's1', state: 'connected' } as any],
          activeSessionId: 's1',
          liveSessionIds: [],
        } as any,
        scheduleStates: {},
        refs: {
          foregroundActiveRef: { current: appForegroundActive },
          stateRef: {
            current: {
              sessions: [{ id: 's1', state: 'connected' } as any],
              activeSessionId: 's1',
              liveSessionIds: [],
            } as any,
          },
          scheduleStatesRef: { current: {} },
          sessionDebugMetricsStoreRef: { current: { refresh: () => ({}) } },
          transportRuntimeStoreRef: {
            current: {
              targets: new Map(),
              sessions: new Map(),
              terminalChannels: createTerminalChannelMuxStore(),
            },
          },
          sessionPullStateRef: { current: new Map() },
          lastActivatedSessionIdRef: { current: 's1' },
          lastActiveReentryAtRef: { current: new Map() },
          lastConnectedBaselineAtRef: { current: new Map() },
          heartbeatStore: createSessionHeartbeatStore(),
          remoteScreenshotRuntimeRef: { current: { dispose: () => undefined } },
          remoteWindowMessageRuntimeRef: { current: { dispose: () => undefined } },
          handshakeTimeoutsRef: { current: new Map() },
          reconnectStore: createSessionReconnectStore(),
        },
        flushRuntimeDebugLogs: () => undefined,
        clientRuntimeDebugFlushIntervalMs: 10_000,
        ensureActiveSessionFresh,
        renewForegroundSessionAttachLease: () => undefined,
        resolveActiveHeadRefreshTickMs: () => 10_000,
        resolveHeadStalePingMs: () => 10_000,
        clearSessionHandshakeTimeout: () => undefined,
        cleanupSocket: () => undefined,
        cleanupControlSocket: () => undefined,
      });
      return null;
    }

    const view = render(<Harness appForegroundActive={false} />);
    expect(ensureActiveSessionFresh).not.toHaveBeenCalled();

    view.rerender(<Harness appForegroundActive />);
    await act(async () => {
      await Promise.resolve();
    });

    expect(ensureActiveSessionFresh).toHaveBeenCalledTimes(1);
    expect(ensureActiveSessionFresh).toHaveBeenCalledWith({
      sessionId: 's1',
      source: 'foreground-resume',
      forceHead: true,
      markResumeTail: true,
    });

    view.rerender(<Harness appForegroundActive />);
    await act(async () => {
      await Promise.resolve();
    });

    expect(ensureActiveSessionFresh).toHaveBeenCalledTimes(1);
  });

  it('triggers explicit resume refresh when a foreground resume event arrives without a boolean edge', async () => {
    vi.useFakeTimers();
    const ensureActiveSessionFresh = vi.fn(() => true);

    function Harness({ foregroundResumeEpoch }: { foregroundResumeEpoch: number }) {
      useSessionContextLifecycle({
        appForegroundActive: true,
        foregroundResumeEpoch,
        state: {
          sessions: [{ id: 's1', state: 'connected' } as any],
          activeSessionId: 's1',
          liveSessionIds: [],
        } as any,
        scheduleStates: {},
        refs: {
          foregroundActiveRef: { current: true },
          stateRef: {
            current: {
              sessions: [{ id: 's1', state: 'connected' } as any],
              activeSessionId: 's1',
              liveSessionIds: [],
            } as any,
          },
          scheduleStatesRef: { current: {} },
          sessionDebugMetricsStoreRef: { current: { refresh: () => ({}) } },
          transportRuntimeStoreRef: {
            current: {
              targets: new Map(),
              sessions: new Map(),
              terminalChannels: createTerminalChannelMuxStore(),
            },
          },
          sessionPullStateRef: { current: new Map() },
          lastActivatedSessionIdRef: { current: 's1' },
          lastActiveReentryAtRef: { current: new Map() },
          lastConnectedBaselineAtRef: { current: new Map() },
          heartbeatStore: createSessionHeartbeatStore(),
          remoteScreenshotRuntimeRef: { current: { dispose: () => undefined } },
          remoteWindowMessageRuntimeRef: { current: { dispose: () => undefined } },
          handshakeTimeoutsRef: { current: new Map() },
          reconnectStore: createSessionReconnectStore(),
        },
        flushRuntimeDebugLogs: () => undefined,
        clientRuntimeDebugFlushIntervalMs: 10_000,
        ensureActiveSessionFresh,
        renewForegroundSessionAttachLease: () => undefined,
        resolveActiveHeadRefreshTickMs: () => 10_000,
        resolveHeadStalePingMs: () => 10_000,
        clearSessionHandshakeTimeout: () => undefined,
        cleanupSocket: () => undefined,
        cleanupControlSocket: () => undefined,
      });
      return null;
    }

    const view = render(<Harness foregroundResumeEpoch={0} />);
    expect(ensureActiveSessionFresh).not.toHaveBeenCalled();

    view.rerender(<Harness foregroundResumeEpoch={1} />);
    await act(async () => {
      await Promise.resolve();
    });

    expect(ensureActiveSessionFresh).toHaveBeenCalledTimes(1);
    expect(ensureActiveSessionFresh).toHaveBeenCalledWith({
      sessionId: 's1',
      source: 'foreground-resume',
      forceHead: true,
      markResumeTail: true,
    });

    view.rerender(<Harness foregroundResumeEpoch={1} />);
    await act(async () => {
      await Promise.resolve();
    });

    expect(ensureActiveSessionFresh).toHaveBeenCalledTimes(1);
  });

  it('keeps restored passive live sessions data-refresh-only during foreground resume', async () => {
    vi.useFakeTimers();
    const ensureActiveSessionFresh = vi.fn(() => true);
    const stateRef = {
      current: {
        sessions: [
          { id: 's1', state: 'connected' } as any,
          { id: 's2', state: 'connected' } as any,
        ],
        activeSessionId: 's1',
        liveSessionIds: [],
      } as any,
    };
    const lifecycleRefs = {
      foregroundActiveRef: { current: false },
      stateRef,
      scheduleStatesRef: { current: {} },
      sessionDebugMetricsStoreRef: { current: { refresh: () => ({}) } },
      transportRuntimeStoreRef: {
        current: {
          targets: new Map(),
          sessions: new Map(),
          terminalChannels: createTerminalChannelMuxStore(),
        },
      },
      sessionPullStateRef: { current: new Map() },
      lastActivatedSessionIdRef: { current: 's1' },
      lastActiveReentryAtRef: { current: new Map() },
      lastConnectedBaselineAtRef: { current: new Map() },
      heartbeatStore: createSessionHeartbeatStore(),
      remoteScreenshotRuntimeRef: { current: { dispose: () => undefined } },
      remoteWindowMessageRuntimeRef: { current: { dispose: () => undefined } },
      handshakeTimeoutsRef: { current: new Map() },
      reconnectStore: createSessionReconnectStore(),
    };

    function Harness({
      appForegroundActive,
      liveSessionIds,
    }: {
      appForegroundActive: boolean;
      liveSessionIds: string[];
    }) {
      const state = {
        sessions: [
          { id: 's1', state: 'connected' } as any,
          { id: 's2', state: 'connected' } as any,
        ],
        activeSessionId: 's1',
        liveSessionIds,
      } as any;
      stateRef.current = state;
      lifecycleRefs.foregroundActiveRef.current = appForegroundActive;
      useSessionContextLifecycle({
        appForegroundActive,
        state,
        scheduleStates: {},
        refs: lifecycleRefs,
        flushRuntimeDebugLogs: () => undefined,
        clientRuntimeDebugFlushIntervalMs: 10_000,
        ensureActiveSessionFresh,
        renewForegroundSessionAttachLease: () => undefined,
        resolveActiveHeadRefreshTickMs: () => 10_000,
        resolveHeadStalePingMs: () => 10_000,
        clearSessionHandshakeTimeout: () => undefined,
        cleanupSocket: () => undefined,
        cleanupControlSocket: () => undefined,
      });
      return null;
    }

    const view = render(<Harness appForegroundActive={false} liveSessionIds={[]} />);
    expect(ensureActiveSessionFresh).not.toHaveBeenCalled();

    view.rerender(<Harness appForegroundActive liveSessionIds={[]} />);
    await act(async () => {
      await Promise.resolve();
    });

    expect(ensureActiveSessionFresh).toHaveBeenCalledTimes(1);
    expect(ensureActiveSessionFresh).toHaveBeenCalledWith({
      sessionId: 's1',
      source: 'foreground-resume',
      forceHead: true,
      markResumeTail: true,
    });

    view.rerender(<Harness appForegroundActive liveSessionIds={['s1', 's2']} />);
    await act(async () => {
      await Promise.resolve();
    });

    expect(ensureActiveSessionFresh).toHaveBeenCalledTimes(2);
    expect(ensureActiveSessionFresh).toHaveBeenNthCalledWith(2, {
      sessionId: 's2',
      source: 'active-reentry',
      forceHead: true,
    });
  });

  it('keeps passive sessions materialized after a foreground resume data-refresh-only', async () => {
    vi.useFakeTimers();
    const ensureActiveSessionFresh = vi.fn(() => true);
    const stateRef = {
      current: {
        sessions: [{ id: 's1', state: 'connected' } as any],
        activeSessionId: 's1',
        liveSessionIds: [],
      } as any,
    };
    const lifecycleRefs = {
      foregroundActiveRef: { current: false },
      stateRef,
      scheduleStatesRef: { current: {} },
      sessionDebugMetricsStoreRef: { current: { refresh: () => ({}) } },
      transportRuntimeStoreRef: {
        current: {
          targets: new Map(),
          sessions: new Map(),
          terminalChannels: createTerminalChannelMuxStore(),
        },
      },
      sessionPullStateRef: { current: new Map() },
      lastActivatedSessionIdRef: { current: 's1' },
      lastActiveReentryAtRef: { current: new Map() },
      lastConnectedBaselineAtRef: { current: new Map() },
      heartbeatStore: createSessionHeartbeatStore(),
      remoteScreenshotRuntimeRef: { current: { dispose: () => undefined } },
      remoteWindowMessageRuntimeRef: { current: { dispose: () => undefined } },
      handshakeTimeoutsRef: { current: new Map() },
      reconnectStore: createSessionReconnectStore(),
    };

    function Harness({
      appForegroundActive,
      liveSessionIds,
      includePassiveSession,
    }: {
      appForegroundActive: boolean;
      liveSessionIds: string[];
      includePassiveSession: boolean;
    }) {
      const state = {
        sessions: [
          { id: 's1', state: 'connected' } as any,
          ...(includePassiveSession ? [{ id: 's2', state: 'connected' } as any] : []),
        ],
        activeSessionId: 's1',
        liveSessionIds,
      } as any;
      stateRef.current = state;
      lifecycleRefs.foregroundActiveRef.current = appForegroundActive;
      useSessionContextLifecycle({
        appForegroundActive,
        state,
        scheduleStates: {},
        refs: lifecycleRefs,
        flushRuntimeDebugLogs: () => undefined,
        clientRuntimeDebugFlushIntervalMs: 10_000,
        ensureActiveSessionFresh,
        renewForegroundSessionAttachLease: () => undefined,
        resolveActiveHeadRefreshTickMs: () => 10_000,
        resolveHeadStalePingMs: () => 10_000,
        clearSessionHandshakeTimeout: () => undefined,
        cleanupSocket: () => undefined,
        cleanupControlSocket: () => undefined,
      });
      return null;
    }

    const view = render(
      <Harness appForegroundActive={false} liveSessionIds={[]} includePassiveSession={false} />,
    );
    view.rerender(
      <Harness appForegroundActive liveSessionIds={[]} includePassiveSession={false} />,
    );
    await act(async () => {
      await Promise.resolve();
    });

    expect(ensureActiveSessionFresh).toHaveBeenCalledTimes(1);
    expect(ensureActiveSessionFresh).toHaveBeenCalledWith({
      sessionId: 's1',
      source: 'foreground-resume',
      forceHead: true,
      markResumeTail: true,
    });

    view.rerender(
      <Harness appForegroundActive liveSessionIds={['s1', 's2']} includePassiveSession />,
    );
    await act(async () => {
      await Promise.resolve();
    });

    expect(ensureActiveSessionFresh).toHaveBeenCalledTimes(2);
    expect(ensureActiveSessionFresh).toHaveBeenNthCalledWith(2, {
      sessionId: 's2',
      source: 'active-reentry',
      forceHead: true,
    });
  });

  it('does not close an open transport when lifecycle callback identities refresh, but cleans up on unmount', async () => {
    vi.useFakeTimers();
    const socket: { readyState: number } = { readyState: WebSocket.OPEN };
    const cleanupSocket = vi.fn(() => {
      socket.readyState = WebSocket.CLOSED;
    });
    const cleanupControlSocket = vi.fn();
    const clearSessionHandshakeTimeout = vi.fn();
    const ensureActiveSessionFresh = vi.fn(() => true);
    const state = {
      sessions: [{ id: 's1', state: 'connected' } as any],
      activeSessionId: 's1',
      liveSessionIds: [],
    } as any;
    const refs = {
      foregroundActiveRef: { current: true },
      stateRef: { current: state },
      scheduleStatesRef: { current: {} },
      sessionDebugMetricsStoreRef: { current: { refresh: () => ({}) } },
      transportRuntimeStoreRef: {
        current: {
          targets: new Map(),
          sessions: new Map(),
          terminalChannels: createTerminalChannelMuxStore(),
        },
      },
      sessionPullStateRef: { current: new Map() },
      lastActivatedSessionIdRef: { current: 's1' },
      lastActiveReentryAtRef: { current: new Map() },
      lastConnectedBaselineAtRef: { current: new Map() },
      heartbeatStore: createSessionHeartbeatStore(),
      remoteScreenshotRuntimeRef: { current: { dispose: () => undefined } },
      remoteWindowMessageRuntimeRef: { current: { dispose: () => undefined } },
      handshakeTimeoutsRef: { current: new Map() },
      reconnectStore: createSessionReconnectStore(),
    };

    function Harness({
      cleanupSocketFn,
      cleanupControlSocketFn,
      clearSessionHandshakeTimeoutFn,
    }: {
      cleanupSocketFn: (sessionId: string, shouldClose?: boolean) => void;
      cleanupControlSocketFn: (sessionId: string, shouldClose?: boolean) => void;
      clearSessionHandshakeTimeoutFn: (sessionId: string) => void;
    }) {
      useSessionContextLifecycle({
        appForegroundActive: true,
        state,
        scheduleStates: {},
        refs,
        flushRuntimeDebugLogs: () => undefined,
        clientRuntimeDebugFlushIntervalMs: 10_000,
        ensureActiveSessionFresh,
        renewForegroundSessionAttachLease: () => undefined,
        resolveActiveHeadRefreshTickMs: () => 10_000,
        resolveHeadStalePingMs: () => 10_000,
        clearSessionHandshakeTimeout: clearSessionHandshakeTimeoutFn,
        cleanupSocket: cleanupSocketFn,
        cleanupControlSocket: cleanupControlSocketFn,
      });
      return null;
    }

    const view = render(
      <Harness
        cleanupSocketFn={cleanupSocket}
        cleanupControlSocketFn={cleanupControlSocket}
        clearSessionHandshakeTimeoutFn={clearSessionHandshakeTimeout}
      />,
    );
    await act(async () => {
      await Promise.resolve();
    });

    const refreshedCleanupSocket = vi.fn();
    const refreshedCleanupControlSocket = vi.fn();
    const refreshedClearSessionHandshakeTimeout = vi.fn();
    view.rerender(
      <Harness
        cleanupSocketFn={refreshedCleanupSocket}
        cleanupControlSocketFn={refreshedCleanupControlSocket}
        clearSessionHandshakeTimeoutFn={refreshedClearSessionHandshakeTimeout}
      />,
    );
    await act(async () => {
      await Promise.resolve();
    });

    expect(socket.readyState).toBe(WebSocket.OPEN);
    expect(cleanupSocket).not.toHaveBeenCalled();
    expect(cleanupControlSocket).not.toHaveBeenCalled();
    expect(refreshedCleanupSocket).not.toHaveBeenCalled();

    view.unmount();

    expect(refreshedCleanupSocket).toHaveBeenCalledWith('s1', true);
    expect(refreshedCleanupControlSocket).toHaveBeenCalledWith('s1', true);
    expect(refreshedClearSessionHandshakeTimeout).not.toHaveBeenCalled();
  });

  it('refreshes head without resume-tail when the active session changes through lifecycle reentry', async () => {
    vi.useFakeTimers();
    const ensureActiveSessionFresh = vi.fn(() => true);
    const lifecycleRefs = {
      foregroundActiveRef: { current: true },
      stateRef: {
        current: {
          sessions: [{ id: 's1', state: 'connected' } as any, { id: 's2', state: 'connected' } as any],
          activeSessionId: 's1',
          liveSessionIds: [],
        } as any,
      },
      scheduleStatesRef: { current: {} },
      sessionDebugMetricsStoreRef: { current: { refresh: () => ({}) } },
      transportRuntimeStoreRef: {
        current: {
          targets: new Map(),
          sessions: new Map(),
          terminalChannels: createTerminalChannelMuxStore(),
        },
      },
      sessionPullStateRef: { current: new Map() },
      lastActivatedSessionIdRef: { current: 's1' },
      lastActiveReentryAtRef: { current: new Map() },
      lastConnectedBaselineAtRef: { current: new Map() },
      heartbeatStore: createSessionHeartbeatStore(),
      remoteScreenshotRuntimeRef: { current: { dispose: () => undefined } },
      remoteWindowMessageRuntimeRef: { current: { dispose: () => undefined } },
      handshakeTimeoutsRef: { current: new Map() },
      reconnectStore: createSessionReconnectStore(),
    };

    function Harness({ activeSessionId }: { activeSessionId: string }) {
      const state = {
        sessions: [{ id: 's1', state: 'connected' } as any, { id: 's2', state: 'connected' } as any],
        activeSessionId,
        liveSessionIds: [],
      } as any;
      useSessionContextLifecycle({
        appForegroundActive: true,
        state,
        scheduleStates: {},
        refs: lifecycleRefs,
        flushRuntimeDebugLogs: () => undefined,
        clientRuntimeDebugFlushIntervalMs: 10_000,
        ensureActiveSessionFresh,
        renewForegroundSessionAttachLease: () => undefined,
        resolveActiveHeadRefreshTickMs: () => 10_000,
        resolveHeadStalePingMs: () => 10_000,
        clearSessionHandshakeTimeout: () => undefined,
        cleanupSocket: () => undefined,
        cleanupControlSocket: () => undefined,
      });
      return null;
    }

    const view = render(<Harness activeSessionId="s1" />);
    expect(ensureActiveSessionFresh).not.toHaveBeenCalled();

    view.rerender(<Harness activeSessionId="s2" />);
    await act(async () => {
      await Promise.resolve();
    });

    expect(ensureActiveSessionFresh).toHaveBeenCalledTimes(1);
    expect(ensureActiveSessionFresh).toHaveBeenCalledWith({
      sessionId: 's2',
      source: 'active-reentry',
      forceHead: true,
    });
  });

  it('renews the foreground session attach lease on an interval and stops when backgrounded', async () => {
    vi.useFakeTimers();
    const renewForegroundSessionAttachLease = vi.fn();
    const ensureActiveSessionFresh = vi.fn(() => true);
    const lifecycleRefs = {
      foregroundActiveRef: { current: true },
      stateRef: {
        current: {
          sessions: [{ id: 's1', state: 'connected' } as any],
          activeSessionId: 's1',
          liveSessionIds: [],
        } as any,
      },
      scheduleStatesRef: { current: {} },
      sessionDebugMetricsStoreRef: { current: { refresh: () => ({}) } },
      transportRuntimeStoreRef: {
        current: {
          targets: new Map(),
          sessions: new Map(),
          terminalChannels: createTerminalChannelMuxStore(),
        },
      },
      sessionPullStateRef: { current: new Map() },
      lastActivatedSessionIdRef: { current: 's1' },
      lastActiveReentryAtRef: { current: new Map() },
      lastConnectedBaselineAtRef: { current: new Map() },
      heartbeatStore: createSessionHeartbeatStore(),
      remoteScreenshotRuntimeRef: { current: { dispose: () => undefined } },
      remoteWindowMessageRuntimeRef: { current: { dispose: () => undefined } },
      handshakeTimeoutsRef: { current: new Map() },
      reconnectStore: createSessionReconnectStore(),
    };

    function Harness({ appForegroundActive }: { appForegroundActive: boolean }) {
      lifecycleRefs.foregroundActiveRef.current = appForegroundActive;
      useSessionContextLifecycle({
        appForegroundActive,
        state: {
          sessions: [{ id: 's1', state: 'connected' } as any],
          activeSessionId: 's1',
          liveSessionIds: [],
        } as any,
        scheduleStates: {},
        refs: lifecycleRefs,
        flushRuntimeDebugLogs: () => undefined,
        clientRuntimeDebugFlushIntervalMs: 10_000,
        ensureActiveSessionFresh,
        renewForegroundSessionAttachLease,
        resolveActiveHeadRefreshTickMs: () => 10_000,
        resolveHeadStalePingMs: () => 10_000,
        clearSessionHandshakeTimeout: () => undefined,
        cleanupSocket: () => undefined,
        cleanupControlSocket: () => undefined,
      });
      return null;
    }

    const view = render(<Harness appForegroundActive />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(FOREGROUND_ATTACH_LEASE_RENEW_INTERVAL_MS);
    });
    expect(renewForegroundSessionAttachLease).toHaveBeenCalledTimes(1);
    expect(renewForegroundSessionAttachLease).toHaveBeenCalledWith('foreground-attach-heartbeat');

    view.rerender(<Harness appForegroundActive={false} />);
    renewForegroundSessionAttachLease.mockClear();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(FOREGROUND_ATTACH_LEASE_RENEW_INTERVAL_MS * 3);
    });

    // Background keeps the physical transport but must stop renewing the
    // session attach lease so the daemon releases every tmux mirror.
    expect(renewForegroundSessionAttachLease).not.toHaveBeenCalled();
  });

  it('keeps the foreground attach-lease interval across re-renders that swap the renewal callback', async () => {
    vi.useFakeTimers();
    const renewFirst = vi.fn();
    const renewSecond = vi.fn();
    const ensureActiveSessionFresh = vi.fn(() => true);
    const lifecycleRefs = {
      foregroundActiveRef: { current: true },
      stateRef: {
        current: {
          sessions: [{ id: 's1', state: 'connected' } as any],
          activeSessionId: 's1',
          liveSessionIds: [],
        } as any,
      },
      scheduleStatesRef: { current: {} },
      sessionDebugMetricsStoreRef: { current: { refresh: () => ({}) } },
      transportRuntimeStoreRef: {
        current: {
          targets: new Map(),
          sessions: new Map(),
          terminalChannels: createTerminalChannelMuxStore(),
        },
      },
      sessionPullStateRef: { current: new Map() },
      lastActivatedSessionIdRef: { current: 's1' },
      lastActiveReentryAtRef: { current: new Map() },
      lastConnectedBaselineAtRef: { current: new Map() },
      heartbeatStore: createSessionHeartbeatStore(),
      remoteScreenshotRuntimeRef: { current: { dispose: () => undefined } },
      remoteWindowMessageRuntimeRef: { current: { dispose: () => undefined } },
      handshakeTimeoutsRef: { current: new Map() },
      reconnectStore: createSessionReconnectStore(),
    };

    function Harness({ renew }: { renew: () => void }) {
      lifecycleRefs.foregroundActiveRef.current = true;
      useSessionContextLifecycle({
        appForegroundActive: true,
        state: {
          sessions: [{ id: 's1', state: 'connected' } as any],
          activeSessionId: 's1',
          liveSessionIds: [],
        } as any,
        scheduleStates: {},
        refs: lifecycleRefs,
        flushRuntimeDebugLogs: () => undefined,
        clientRuntimeDebugFlushIntervalMs: 10_000,
        ensureActiveSessionFresh,
        renewForegroundSessionAttachLease: renew,
        resolveActiveHeadRefreshTickMs: () => 10_000,
        resolveHeadStalePingMs: () => 10_000,
        clearSessionHandshakeTimeout: () => undefined,
        cleanupSocket: () => undefined,
        cleanupControlSocket: () => undefined,
      });
      return null;
    }

    const view = render(<Harness renew={renewFirst} />);
    // A parent re-render hands down a fresh callback identity before the
    // interval is due. The lease timer must not restart, otherwise a busy
    // provider can starve the renewal forever and the daemon drops the mirror.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(FOREGROUND_ATTACH_LEASE_RENEW_INTERVAL_MS - 10_000);
    });
    view.rerender(<Harness renew={renewSecond} />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });

    // The interval kept its original 30s deadline and fired once, reading the
    // latest callback through the ref. A reset would have produced zero calls.
    expect(renewFirst.mock.calls.length + renewSecond.mock.calls.length).toBe(1);
    expect(renewSecond).toHaveBeenCalledWith('foreground-attach-heartbeat');
  });

  it('reopens closed mux channels on the foreground attach-lease heartbeat', async () => {
    vi.useFakeTimers();
    const renewForegroundSessionAttachLease = vi.fn();
    const ensureActiveSessionFresh = vi.fn<Parameters<EnsureActiveSessionFreshFn>, ReturnType<EnsureActiveSessionFreshFn>>(() => true);
    const transportStore = createSessionTransportRuntimeStore();
    const socket = { readyState: WebSocket.OPEN };
    const host = {
      id: 'host-1',
      createdAt: 1,
      name: 'conn',
      bridgeHost: '100.64.0.1',
      bridgePort: 3333,
      sessionName: 'alpha',
      authToken: 'token-a',
      authType: 'password' as const,
      tags: [],
      pinned: false,
    } as any;
    const state = {
      sessions: [{ id: 's1', state: 'connected' } as any],
      activeSessionId: 's1',
      liveSessionIds: [],
    } as any;

    upsertSessionTransportRuntime(transportStore, 's1', host);
    setTargetTerminalTransport(transportStore, getSessionTransportRuntime(transportStore, 's1')!.targetKey, socket as any);
    ensureSessionTerminalChannel(transportStore.terminalChannels, 's1');
    updateSessionTerminalChannelState(transportStore.terminalChannels, 's1', 'closed');

    const lifecycleRefs = {
      foregroundActiveRef: { current: true },
      stateRef: { current: state },
      scheduleStatesRef: { current: {} },
      sessionDebugMetricsStoreRef: { current: { refresh: () => ({}) } },
      transportRuntimeStoreRef: { current: transportStore },
      sessionPullStateRef: { current: new Map() },
      lastActivatedSessionIdRef: { current: 's1' },
      lastActiveReentryAtRef: { current: new Map() },
      lastConnectedBaselineAtRef: { current: new Map() },
      heartbeatStore: createSessionHeartbeatStore(),
      remoteScreenshotRuntimeRef: { current: { dispose: () => undefined } },
      remoteWindowMessageRuntimeRef: { current: { dispose: () => undefined } },
      handshakeTimeoutsRef: { current: new Map() },
      reconnectStore: createSessionReconnectStore(),
    };

    function Harness() {
      useSessionContextLifecycle({
        appForegroundActive: true,
        state,
        scheduleStates: {},
        refs: lifecycleRefs,
        flushRuntimeDebugLogs: () => undefined,
        clientRuntimeDebugFlushIntervalMs: 10_000,
        ensureActiveSessionFresh,
        renewForegroundSessionAttachLease,
        resolveActiveHeadRefreshTickMs: () => 10_000,
        resolveHeadStalePingMs: () => 10_000,
        clearSessionHandshakeTimeout: () => undefined,
        cleanupSocket: () => undefined,
        cleanupControlSocket: () => undefined,
      });
      return null;
    }

    render(<Harness />);
    ensureActiveSessionFresh.mockClear();
    renewForegroundSessionAttachLease.mockClear();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(FOREGROUND_ATTACH_LEASE_RENEW_INTERVAL_MS);
    });

    const foregroundResumeCalls = ensureActiveSessionFresh.mock.calls.filter((call) => call[0]?.source === 'foreground-resume');
    expect(foregroundResumeCalls).toHaveLength(1);
    expect(ensureActiveSessionFresh).toHaveBeenCalledWith({
      sessionId: 's1',
      source: 'foreground-resume',
      forceHead: true,
    });
    expect(renewForegroundSessionAttachLease).toHaveBeenCalledWith('foreground-attach-heartbeat');
  });

  it('does not start debug or refresh timers while app foreground truth is false', () => {
    vi.useFakeTimers();
    const setTimeoutSpy = vi.spyOn(window, 'setTimeout');
    const setIntervalSpy = vi.spyOn(window, 'setInterval');
    const ensureActiveSessionFresh = vi.fn(() => true);

    function Harness() {
      useSessionContextLifecycle({
        appForegroundActive: false,
        state: {
          sessions: [{ id: 's1', state: 'connected' } as any],
          activeSessionId: 's1',
          liveSessionIds: ['s1'],
        } as any,
        scheduleStates: {},
        refs: {
          foregroundActiveRef: { current: false },
          stateRef: {
            current: {
              sessions: [{ id: 's1', state: 'connected' } as any],
              activeSessionId: 's1',
              liveSessionIds: ['s1'],
            } as any,
          },
          scheduleStatesRef: { current: {} },
          sessionDebugMetricsStoreRef: { current: { refresh: () => ({}) } },
          transportRuntimeStoreRef: {
            current: {
              targets: new Map(),
              sessions: new Map(),
              terminalChannels: createTerminalChannelMuxStore(),
            },
          },
          sessionPullStateRef: { current: new Map() },
          lastActivatedSessionIdRef: { current: 's1' },
          lastActiveReentryAtRef: { current: new Map() },
          lastConnectedBaselineAtRef: { current: new Map() },
          heartbeatStore: createSessionHeartbeatStore(),
          remoteScreenshotRuntimeRef: { current: { dispose: () => undefined } },
          remoteWindowMessageRuntimeRef: { current: { dispose: () => undefined } },
          handshakeTimeoutsRef: { current: new Map() },
          reconnectStore: createSessionReconnectStore(),
        },
        flushRuntimeDebugLogs: () => undefined,
        clientRuntimeDebugFlushIntervalMs: 10_000,
        ensureActiveSessionFresh,
        renewForegroundSessionAttachLease: () => undefined,
        resolveActiveHeadRefreshTickMs: () => 16,
        resolveHeadStalePingMs: () => 10_000,
        clearSessionHandshakeTimeout: () => undefined,
        cleanupSocket: () => undefined,
        cleanupControlSocket: () => undefined,
      });
      return null;
    }

    render(<Harness />);

    expect(setTimeoutSpy).not.toHaveBeenCalled();
    expect(setIntervalSpy).not.toHaveBeenCalled();

    act(() => {
      vi.advanceTimersByTime(5_000);
    });
    expect(ensureActiveSessionFresh).not.toHaveBeenCalled();
  });

  it('refreshes both activeSessionId and liveSessionIds with foreground-resume on foreground resume edge', async () => {
    vi.useFakeTimers();
    const ensureActiveSessionFresh = vi.fn(() => true);

    function Harness({ appForegroundActive }: { appForegroundActive: boolean }) {
      useSessionContextLifecycle({
        appForegroundActive,
        state: {
          sessions: [
            { id: 's-ctrl', state: 'connected' } as any,
            { id: 's-tui', state: 'connected' } as any,
          ],
          activeSessionId: 's-ctrl',
          liveSessionIds: ['s-tui', 's-ctrl'],
        } as any,
        scheduleStates: {},
        refs: {
          foregroundActiveRef: { current: appForegroundActive },
          stateRef: {
            current: {
              sessions: [
                { id: 's-ctrl', state: 'connected' } as any,
                { id: 's-tui', state: 'connected' } as any,
              ],
              activeSessionId: 's-ctrl',
              liveSessionIds: ['s-tui', 's-ctrl'],
            } as any,
          },
          scheduleStatesRef: { current: {} },
          sessionDebugMetricsStoreRef: { current: { refresh: () => ({}) } },
          transportRuntimeStoreRef: {
            current: {
              targets: new Map(),
              sessions: new Map(),
              terminalChannels: createTerminalChannelMuxStore(),
            },
          },
          sessionPullStateRef: { current: new Map() },
          lastActivatedSessionIdRef: { current: 's-ctrl' },
          lastActiveReentryAtRef: { current: new Map() },
          lastConnectedBaselineAtRef: { current: new Map() },
          heartbeatStore: createSessionHeartbeatStore(),
          remoteScreenshotRuntimeRef: { current: { dispose: () => undefined } },
          remoteWindowMessageRuntimeRef: { current: { dispose: () => undefined } },
          handshakeTimeoutsRef: { current: new Map() },
          reconnectStore: createSessionReconnectStore(),
        },
        flushRuntimeDebugLogs: () => undefined,
        clientRuntimeDebugFlushIntervalMs: 10_000,
        ensureActiveSessionFresh,
        renewForegroundSessionAttachLease: () => undefined,
        resolveActiveHeadRefreshTickMs: () => 10_000,
        resolveHeadStalePingMs: () => 10_000,
        clearSessionHandshakeTimeout: () => undefined,
        cleanupSocket: () => undefined,
        cleanupControlSocket: () => undefined,
      });
      return null;
    }

    const view = render(<Harness appForegroundActive={false} />);
    ensureActiveSessionFresh.mockClear();
    view.rerender(<Harness appForegroundActive />);
    await act(async () => {
      await Promise.resolve();
    });

    expect(ensureActiveSessionFresh).toHaveBeenCalledTimes(2);
    expect(ensureActiveSessionFresh).toHaveBeenCalledWith({
      sessionId: 's-ctrl',
      source: 'foreground-resume',
      forceHead: true,
      markResumeTail: true,
    });
    expect(ensureActiveSessionFresh).toHaveBeenCalledWith({
      sessionId: 's-tui',
      source: 'foreground-resume',
      forceHead: true,
      markResumeTail: true,
    });
  });
});
