import { describe, expect, it, vi } from 'vitest';
import { WebSocket, WebSocketServer } from 'ws';
import type { AddressInfo } from 'node:net';
import {
  handleTargetMuxTransportFailureRuntime,
  notifyTargetNetworkSignalRuntime,
  reportTargetNetworkProbeErrorRuntime,
  resolveMuxChannelClosedWithControlStatusRuntime,
  retireRejectedExactChannelRuntime,
  routeTargetSocketFailureRuntime,
} from './session-context-transport-orchestration-runtime';
import {
  createRemoteWindowMessageRuntime,
  type RemoteWindowInputDeliveryOutcomeV1,
} from '../lib/remote-window-message-runtime';
import { createSessionTargetNetworkProbeRuntime } from './session-context-target-network-probe-runtime';
import type { PendingSessionTransportOpenIntent } from './session-transport-open-helpers';
import type { BridgeTransportSocket } from '../lib/traversal/types';

interface FailedSocket extends BridgeTransportSocket {
  reportFailure: ReturnType<typeof vi.fn>;
  close: ReturnType<typeof vi.fn>;
}

function makeFailedSocket(readyState: number): FailedSocket {
  return {
    readyState,
    onopen: null,
    onmessage: null,
    onerror: null,
    onclose: null,
    send: vi.fn(),
    reportFailure: vi.fn(),
    close: vi.fn(),
    getDiagnostics: vi.fn(() => ({} as ReturnType<BridgeTransportSocket['getDiagnostics']>)),
  };
}

function makePendingIntent(sessionId: string): PendingSessionTransportOpenIntent {
  return {
    sessionId,
    openRequestId: `${sessionId}:open:1`,
    createdAt: 1,
    host: {
      id: 'host-1',
      createdAt: 1,
      name: 'mac-studio',
      bridgeHost: '100.66.1.82',
      bridgePort: 3333,
      sessionName: sessionId,
      authType: 'password',
      tags: [],
      pinned: false,
    },
    resolvedSessionName: sessionId,
    debugScope: 'connect',
    finalizeFailure: vi.fn(),
    onConnected: vi.fn(),
  };
}

function makeClosedChannel(sessionName = 'demo') {
  return {
    channelId: 'channel-1',
    sessionId: 'session-1',
    sessionName,
    targetKey: 'target-a',
    state: 'closed' as const,
    bodySubscribed: true,
    openedAt: 1,
    closedAt: 2,
  };
}

describe('notifyTargetNetworkSignalRuntime', () => {
  it('routes native snapshot failure into the daemon-connection error owner', () => {
    const submitTargetNetworkProbeError = vi.fn();
    const runtime = createSessionTargetNetworkProbeRuntime({ probeTimeoutMs: 2_500, now: Date.now });
    const runtimeDebug = vi.fn();

    reportTargetNetworkProbeErrorRuntime({
      failure: {
        type: 'TargetNetworkProbeError04NativeSnapshot',
        message: 'native snapshot unavailable',
      },
      daemonConnection: { reportTargetNetworkProbeError: submitTargetNetworkProbeError },
      runtimeDebug,
    });

    expect(submitTargetNetworkProbeError).toHaveBeenCalledWith({
      type: 'TargetNetworkProbeError04NativeSnapshot',
      message: 'native snapshot unavailable',
    });
    expect(runtimeDebug).toHaveBeenCalledWith('session.mux.target-network-probe.error-chain', expect.any(Object));
    runtime.dispose();
  });

  it('does not enter the native snapshot error chain for a healthy signal', () => {
    const submitTargetNetworkProbeError = vi.fn();
    const runtime = createSessionTargetNetworkProbeRuntime({ probeTimeoutMs: 2_500, now: Date.now });

    notifyTargetNetworkSignalRuntime({
      signal: { connected: true, connectionType: 'wifi', source: 'capacitor' },
      targetRuntimes: [],
      targetNetworkProbeRuntime: runtime,
      sendTargetProbe: vi.fn(),
      submitTargetSocketFailure: vi.fn(),
      submitTargetNetworkProbeError,
      runtimeDebug: vi.fn(),
    });

    expect(submitTargetNetworkProbeError).not.toHaveBeenCalled();
    runtime.dispose();
  });

  it('wakes scheduled reconnects on positive network recovery even when no socket remains', () => {
    const wakeScheduledReconnects = vi.fn();
    const targetNetworkProbeRuntime = createSessionTargetNetworkProbeRuntime({ probeTimeoutMs: 2_500, now: Date.now });

    expect(notifyTargetNetworkSignalRuntime({
      signal: { connected: true, connectionType: 'wifi', source: 'capacitor' },
      targetRuntimes: [],
      targetNetworkProbeRuntime,
      sendTargetProbe: vi.fn(),
      submitTargetSocketFailure: vi.fn(),
      submitTargetNetworkProbeError: vi.fn(),
      wakeScheduledReconnects,
      runtimeDebug: vi.fn(),
    })).toEqual([]);

    expect(wakeScheduledReconnects).toHaveBeenCalledTimes(1);
    targetNetworkProbeRuntime.dispose();
  });

  it('wakes scheduled reconnects immediately from a UI foreground-resume projection', () => {
    const wakeScheduledReconnects = vi.fn();
    const targetNetworkProbeRuntime = createSessionTargetNetworkProbeRuntime({ probeTimeoutMs: 1_500, now: Date.now });

    expect(notifyTargetNetworkSignalRuntime({
      signal: { source: 'foreground-resume' },
      targetRuntimes: [],
      targetNetworkProbeRuntime,
      sendTargetProbe: vi.fn(),
      submitTargetSocketFailure: vi.fn(),
      submitTargetNetworkProbeError: vi.fn(),
      wakeScheduledReconnects,
      runtimeDebug: vi.fn(),
    })).toEqual([]);

    expect(wakeScheduledReconnects).toHaveBeenCalledTimes(1);
    targetNetworkProbeRuntime.dispose();
  });

  it('does not wake scheduled reconnects on a negative network signal', () => {
    const wakeScheduledReconnects = vi.fn();
    const targetNetworkProbeRuntime = createSessionTargetNetworkProbeRuntime({ probeTimeoutMs: 2_500, now: Date.now });

    notifyTargetNetworkSignalRuntime({
      signal: { connected: false, connectionType: 'none', source: 'capacitor' },
      targetRuntimes: [],
      targetNetworkProbeRuntime,
      sendTargetProbe: vi.fn(),
      submitTargetSocketFailure: vi.fn(),
      submitTargetNetworkProbeError: vi.fn(),
      wakeScheduledReconnects,
      runtimeDebug: vi.fn(),
    });

    expect(wakeScheduledReconnects).not.toHaveBeenCalled();
    targetNetworkProbeRuntime.dispose();
  });

  it('retires every stale physical target immediately when the client network generation changes', () => {
    const targetA = makeFailedSocket(WebSocket.OPEN);
    const targetB = makeFailedSocket(WebSocket.CONNECTING);
    const targetNetworkProbeRuntime = createSessionTargetNetworkProbeRuntime({ probeTimeoutMs: 2_500, now: Date.now });
    const sendTargetProbe = vi.fn();
    const submitTargetSocketFailure = vi.fn();
    const wakeScheduledReconnects = vi.fn();

    expect(notifyTargetNetworkSignalRuntime({
      signal: {
        connected: true,
        connectionType: 'cellular',
        source: 'capacitor',
        networkGeneration: 2,
        fingerprintChanged: true,
      },
      targetRuntimes: [
        { key: 'daemon-a', sessionIds: ['session-a1'], terminalTransport: targetA },
        { key: 'daemon-b', sessionIds: ['session-b1'], terminalTransport: targetB },
      ],
      targetNetworkProbeRuntime,
      sendTargetProbe,
      submitTargetSocketFailure,
      submitTargetNetworkProbeError: vi.fn(),
      wakeScheduledReconnects,
      runtimeDebug: vi.fn(),
    })).toEqual([
      { targetKey: 'daemon-a', result: 'generation-changed' },
      { targetKey: 'daemon-b', result: 'generation-changed' },
    ]);

    expect(wakeScheduledReconnects).toHaveBeenCalledTimes(1);
    expect(sendTargetProbe).not.toHaveBeenCalled();
    expect(submitTargetSocketFailure).toHaveBeenNthCalledWith(
      1,
      'daemon-a',
      targetA,
      'client network generation changed to 2',
      true,
      { immediate: true, resetAttempt: true },
    );
    expect(submitTargetSocketFailure).toHaveBeenNthCalledWith(
      2,
      'daemon-b',
      targetB,
      'client network generation changed to 2',
      true,
      { immediate: true, resetAttempt: true },
    );
    targetNetworkProbeRuntime.dispose();
  });

  it('keeps a service-owned transport when the client network generation changes', () => {
    const socket = Object.assign(makeFailedSocket(WebSocket.OPEN), {
      transportOwnership: 'service' as const,
    });
    const targetNetworkProbeRuntime = createSessionTargetNetworkProbeRuntime({
      probeTimeoutMs: 2_500,
      now: Date.now,
    });
    const submitTargetSocketFailure = vi.fn();

    expect(notifyTargetNetworkSignalRuntime({
      signal: {
        connected: true,
        connectionType: 'cellular',
        source: 'capacitor',
        networkGeneration: 2,
        fingerprintChanged: true,
      },
      targetRuntimes: [{ key: 'daemon-service', sessionIds: ['session-a1'], terminalTransport: socket }],
      targetNetworkProbeRuntime,
      sendTargetProbe: vi.fn(),
      submitTargetSocketFailure,
      submitTargetNetworkProbeError: vi.fn(),
      runtimeDebug: vi.fn(),
    })).toEqual([]);

    expect(submitTargetSocketFailure).not.toHaveBeenCalled();
    expect(socket.close).not.toHaveBeenCalled();
    targetNetworkProbeRuntime.dispose();
  });

  it('probes every physical daemon target once and does not multiply by logical channels', () => {
    const targetA = makeFailedSocket(WebSocket.OPEN);
    const targetB = makeFailedSocket(WebSocket.OPEN);
    const targetNetworkProbeRuntime = createSessionTargetNetworkProbeRuntime({
      probeTimeoutMs: 2_500,
      now: () => 1_000,
    });
    const sendTargetProbe = vi.fn();
    const submitTargetSocketFailure = vi.fn();
    const runtimeDebug = vi.fn();
    const options = {
      signal: { connected: true, connectionType: 'wifi', source: 'capacitor' as const },
      targetRuntimes: [
        { key: 'daemon-a', sessionIds: ['session-a1', 'session-a2'], terminalTransport: targetA },
        { key: 'daemon-b', sessionIds: ['session-b1'], terminalTransport: targetB },
      ],
      targetNetworkProbeRuntime,
      sendTargetProbe,
      submitTargetSocketFailure,
      submitTargetNetworkProbeError: vi.fn(),
      runtimeDebug,
    };

    expect(notifyTargetNetworkSignalRuntime(options)).toEqual([
      { targetKey: 'daemon-a', result: 'started' },
      { targetKey: 'daemon-b', result: 'started' },
    ]);
    expect(sendTargetProbe).toHaveBeenCalledTimes(2);
    expect(sendTargetProbe).toHaveBeenCalledWith('daemon-a', targetA, 1_000);
    expect(sendTargetProbe).toHaveBeenCalledWith('daemon-b', targetB, 1_000);

    expect(notifyTargetNetworkSignalRuntime(options).map((outcome) => outcome.result)).toEqual([
      'deduped',
      'deduped',
    ]);
    expect(sendTargetProbe).toHaveBeenCalledTimes(2);
    expect(submitTargetSocketFailure).not.toHaveBeenCalled();
    targetNetworkProbeRuntime.dispose();
  });

  it('probes a retained physical target even when it has no logical session', () => {
    const socket = makeFailedSocket(WebSocket.OPEN);
    const targetNetworkProbeRuntime = createSessionTargetNetworkProbeRuntime({
      probeTimeoutMs: 2_500,
      now: () => 1_000,
    });
    const sendTargetProbe = vi.fn();

    expect(notifyTargetNetworkSignalRuntime({
      signal: { connected: true, connectionType: 'wifi', source: 'capacitor' },
      targetRuntimes: [{ key: 'daemon-idle', sessionIds: [], terminalTransport: socket }],
      targetNetworkProbeRuntime,
      sendTargetProbe,
      submitTargetSocketFailure: vi.fn(),
      submitTargetNetworkProbeError: vi.fn(),
      runtimeDebug: vi.fn(),
    })).toEqual([{ targetKey: 'daemon-idle', result: 'started' }]);
    expect(sendTargetProbe).toHaveBeenCalledWith('daemon-idle', socket, 1_000);
    targetNetworkProbeRuntime.dispose();
  });

  it('skips the JS mux-ping probe for a service-owned transport', () => {
    const socket = Object.assign(makeFailedSocket(WebSocket.OPEN), {
      transportOwnership: 'service' as const,
    });
    const targetNetworkProbeRuntime = createSessionTargetNetworkProbeRuntime({
      probeTimeoutMs: 2_500,
      now: () => 1_000,
    });
    const sendTargetProbe = vi.fn();
    const submitTargetSocketFailure = vi.fn();

    expect(notifyTargetNetworkSignalRuntime({
      signal: { source: 'foreground-resume' },
      targetRuntimes: [{ key: 'daemon-service', sessionIds: ['session-a1'], terminalTransport: socket }],
      targetNetworkProbeRuntime,
      sendTargetProbe,
      submitTargetSocketFailure,
      submitTargetNetworkProbeError: vi.fn(),
      runtimeDebug: vi.fn(),
    })).toEqual([]);
    expect(sendTargetProbe).not.toHaveBeenCalled();
    expect(submitTargetSocketFailure).not.toHaveBeenCalled();
    expect(socket.close).not.toHaveBeenCalled();
    targetNetworkProbeRuntime.dispose();
  });

  it('checks retained paths together and only reports an unresponsive active mux', async () => {
    vi.useFakeTimers();
    const socket = Object.assign(makeFailedSocket(WebSocket.OPEN), { probeStandbyPaths: vi.fn(() => true) });
    const runtime = createSessionTargetNetworkProbeRuntime({ probeTimeoutMs: 2500, now: Date.now });
    const sendTargetProbe = vi.fn();
    const submitTargetSocketFailure = vi.fn();
    const resume = () => notifyTargetNetworkSignalRuntime({
      signal: { source: 'foreground-resume' },
      targetRuntimes: [{ key: 'host', sessionIds: ['one', 'two'], terminalTransport: socket }],
      targetNetworkProbeRuntime: runtime, sendTargetProbe, submitTargetSocketFailure,
      submitTargetNetworkProbeError: vi.fn(), runtimeDebug: vi.fn(),
    });
    try {
      resume();
      expect(socket.probeStandbyPaths).toHaveBeenCalledOnce();
      expect(sendTargetProbe).toHaveBeenCalledOnce();
      runtime.recordTargetActivity('host', socket);
      await vi.advanceTimersByTimeAsync(3000);
      expect(submitTargetSocketFailure).not.toHaveBeenCalled();
      notifyTargetNetworkSignalRuntime({
        signal: { source: 'window-online', connected: true, connectionType: 'unknown' },
        targetRuntimes: [{ key: 'host', sessionIds: ['one'], terminalTransport: socket }],
        targetNetworkProbeRuntime: runtime, sendTargetProbe, submitTargetSocketFailure,
        submitTargetNetworkProbeError: vi.fn(), runtimeDebug: vi.fn(),
      });
      await vi.advanceTimersByTimeAsync(2400);
      resume();
      await vi.advanceTimersByTimeAsync(100);
      resume();
      await vi.advanceTimersByTimeAsync(2399);
      expect(submitTargetSocketFailure).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(submitTargetSocketFailure).toHaveBeenCalledTimes(1);
      expect(submitTargetSocketFailure).toHaveBeenCalledWith(
        'host',
        socket,
        expect.stringContaining('timeout'),
        true,
        { immediate: true, resetAttempt: true },
      );
    } finally { runtime.dispose(); vi.useRealTimers(); }
  });

  it('probes open client-owned transports on foreground resume even without standby path probes', async () => {
    vi.useFakeTimers();
    const socket = Object.assign(makeFailedSocket(WebSocket.OPEN), {
      transportOwnership: 'client' as const,
    });
    const targetNetworkProbeRuntime = createSessionTargetNetworkProbeRuntime({
      probeTimeoutMs: 1_500,
      now: Date.now,
    });
    const sendTargetProbe = vi.fn();
    const submitTargetSocketFailure = vi.fn();

    try {
      expect(notifyTargetNetworkSignalRuntime({
        signal: { source: 'foreground-resume' },
        targetRuntimes: [{ key: 'daemon-client', sessionIds: ['session-a1'], terminalTransport: socket }],
        targetNetworkProbeRuntime,
        sendTargetProbe,
        submitTargetSocketFailure,
        submitTargetNetworkProbeError: vi.fn(),
        runtimeDebug: vi.fn(),
      })).toEqual([{ targetKey: 'daemon-client', result: 'started' }]);
      expect(sendTargetProbe).toHaveBeenCalledOnce();
      await vi.advanceTimersByTimeAsync(1_500);
      expect(submitTargetSocketFailure).toHaveBeenCalledTimes(1);
    } finally {
      targetNetworkProbeRuntime.dispose();
      vi.useRealTimers();
    }
  });

  it('projects probe send failure explicitly into the one target failure owner', () => {
    const socket = makeFailedSocket(WebSocket.OPEN);
    const targetNetworkProbeRuntime = createSessionTargetNetworkProbeRuntime({ probeTimeoutMs: 2_500, now: Date.now });
    const submitTargetSocketFailure = vi.fn();

    expect(notifyTargetNetworkSignalRuntime({
      signal: { connected: false, connectionType: 'none', source: 'capacitor' },
      targetRuntimes: [
        { key: 'daemon-a', sessionIds: ['session-a1'], terminalTransport: socket },
      ],
      targetNetworkProbeRuntime,
      sendTargetProbe: () => {
        throw new Error('send failed');
      },
      submitTargetSocketFailure,
      submitTargetNetworkProbeError: vi.fn(),
      runtimeDebug: vi.fn(),
    })).toEqual([
      { targetKey: 'daemon-a', result: 'send-failed' },
    ]);
    expect(submitTargetSocketFailure).toHaveBeenCalledWith(
      'daemon-a',
      socket,
      'network generation target probe send failed',
      true,
      undefined,
    );
    targetNetworkProbeRuntime.dispose();
  });

  it('immediately reports a closed managed mux on resume even if it cannot probe standby paths', () => {
    const socket = Object.assign(makeFailedSocket(WebSocket.CLOSED), { probeStandbyPaths: vi.fn(() => false) });
    const runtime = createSessionTargetNetworkProbeRuntime({ probeTimeoutMs: 2500, now: Date.now });
    const submitTargetSocketFailure = vi.fn();
    const sendTargetProbe = vi.fn();
    expect(notifyTargetNetworkSignalRuntime({
      signal: { source: 'foreground-resume' },
      targetRuntimes: [{ key: 'host', sessionIds: ['one', 'two'], terminalTransport: socket }],
      targetNetworkProbeRuntime: runtime, sendTargetProbe, submitTargetSocketFailure,
      submitTargetNetworkProbeError: vi.fn(), runtimeDebug: vi.fn(),
    })).toEqual([{ targetKey: 'host', result: 'terminal-socket' }]);
    expect(submitTargetSocketFailure).toHaveBeenCalledTimes(1);
    expect(sendTargetProbe).not.toHaveBeenCalled();
    expect(socket.probeStandbyPaths).not.toHaveBeenCalled();
    runtime.dispose();
  });

  it('still probes an open managed mux on foreground resume when no standby path is active', async () => {
    vi.useFakeTimers();
    const socket = Object.assign(makeFailedSocket(WebSocket.OPEN), { probeStandbyPaths: vi.fn(() => false) });
    const runtime = createSessionTargetNetworkProbeRuntime({ probeTimeoutMs: 2_500, now: Date.now });
    const sendTargetProbe = vi.fn();
    const submitTargetSocketFailure = vi.fn();
    try {
      const outcome = notifyTargetNetworkSignalRuntime({
        signal: { source: 'foreground-resume' },
        targetRuntimes: [{ key: 'host', sessionIds: ['one'], terminalTransport: socket }],
        targetNetworkProbeRuntime: runtime,
        sendTargetProbe,
        submitTargetSocketFailure,
        submitTargetNetworkProbeError: vi.fn(),
        runtimeDebug: vi.fn(),
      });
      expect(outcome).toEqual([{ targetKey: 'host', result: 'started' }]);
      expect(socket.probeStandbyPaths).toHaveBeenCalledOnce();
      expect(sendTargetProbe).toHaveBeenCalledOnce();
      await vi.advanceTimersByTimeAsync(2_500);
      expect(submitTargetSocketFailure).toHaveBeenCalledTimes(1);
    } finally {
      runtime.dispose();
      vi.useRealTimers();
    }
  });

  it('immediately reports a foreground-resume closed target without managed mux ownership', () => {
    const socket = makeFailedSocket(WebSocket.CLOSED);
    const targetNetworkProbeRuntime = createSessionTargetNetworkProbeRuntime({ probeTimeoutMs: 1_500, now: Date.now });
    const sendTargetProbe = vi.fn();
    const submitTargetSocketFailure = vi.fn();

    expect(notifyTargetNetworkSignalRuntime({
      signal: { source: 'foreground-resume' },
      targetRuntimes: [
        { key: 'daemon-a', sessionIds: ['session-a1'], terminalTransport: socket },
      ],
      targetNetworkProbeRuntime,
      sendTargetProbe,
      submitTargetSocketFailure,
      submitTargetNetworkProbeError: vi.fn(),
      runtimeDebug: vi.fn(),
    })).toEqual([{ targetKey: 'daemon-a', result: 'terminal-socket' }]);
    expect(sendTargetProbe).not.toHaveBeenCalled();
    expect(submitTargetSocketFailure).toHaveBeenCalledTimes(1);
    targetNetworkProbeRuntime.dispose();
  });

  it('skips a foreground-resume target that is still connecting', () => {
    const socket = makeFailedSocket(WebSocket.CONNECTING);
    const targetNetworkProbeRuntime = createSessionTargetNetworkProbeRuntime({ probeTimeoutMs: 1_500, now: Date.now });
    const sendTargetProbe = vi.fn();
    const submitTargetSocketFailure = vi.fn();

    expect(notifyTargetNetworkSignalRuntime({
      signal: { source: 'foreground-resume' },
      targetRuntimes: [
        { key: 'daemon-a', sessionIds: ['session-a1'], terminalTransport: socket },
      ],
      targetNetworkProbeRuntime,
      sendTargetProbe,
      submitTargetSocketFailure,
      submitTargetNetworkProbeError: vi.fn(),
      runtimeDebug: vi.fn(),
    })).toEqual([]);
    expect(sendTargetProbe).not.toHaveBeenCalled();
    expect(submitTargetSocketFailure).not.toHaveBeenCalled();
    targetNetworkProbeRuntime.dispose();
  });

  it('retires a stale CONNECTING transport on foreground-resume after 2.5s instead of waiting for handshake timeout', () => {
    vi.useFakeTimers();
    const socket = makeFailedSocket(WebSocket.CONNECTING);
    const targetNetworkProbeRuntime = createSessionTargetNetworkProbeRuntime({ probeTimeoutMs: 1_500, now: Date.now });
    const sendTargetProbe = vi.fn();
    const submitTargetSocketFailure = vi.fn();

    try {
      expect(notifyTargetNetworkSignalRuntime({
        signal: { source: 'foreground-resume' },
        targetRuntimes: [{ key: 'daemon-a', sessionIds: ['session-a1'], terminalTransport: socket }],
        targetNetworkProbeRuntime,
        sendTargetProbe,
        submitTargetSocketFailure,
        submitTargetNetworkProbeError: vi.fn(),
        runtimeDebug: vi.fn(),
      })).toEqual([]);
      expect(submitTargetSocketFailure).not.toHaveBeenCalled();

      vi.advanceTimersByTime(2_500);
      expect(notifyTargetNetworkSignalRuntime({
        signal: { source: 'foreground-resume' },
        targetRuntimes: [{ key: 'daemon-a', sessionIds: ['session-a1'], terminalTransport: socket }],
        targetNetworkProbeRuntime,
        sendTargetProbe,
        submitTargetSocketFailure,
        submitTargetNetworkProbeError: vi.fn(),
        runtimeDebug: vi.fn(),
      })).toEqual([{ targetKey: 'daemon-a', result: 'terminal-socket' }]);
      expect(submitTargetSocketFailure).toHaveBeenCalledWith(
        'daemon-a',
        socket,
        'stale connecting transport on foreground resume',
        true,
        { immediate: true, resetAttempt: true },
      );
    } finally {
      targetNetworkProbeRuntime.dispose();
      vi.useRealTimers();
    }
  });

  it('probes an OPEN client target on foreground-resume and retires it after fast timeout', async () => {
    vi.useFakeTimers();
    const socket = makeFailedSocket(WebSocket.OPEN);
    const targetNetworkProbeRuntime = createSessionTargetNetworkProbeRuntime({
      probeTimeoutMs: 1_500,
      now: Date.now,
    });
    const submitTargetSocketFailure = vi.fn();
    const sendTargetProbe = vi.fn();

    try {
      expect(notifyTargetNetworkSignalRuntime({
        signal: { source: 'foreground-resume' },
        targetRuntimes: [
          { key: 'daemon-a', sessionIds: ['session-a1'], terminalTransport: socket },
        ],
        targetNetworkProbeRuntime,
        sendTargetProbe,
        submitTargetSocketFailure,
        submitTargetNetworkProbeError: vi.fn(),
        runtimeDebug: vi.fn(),
      })).toEqual([{ targetKey: 'daemon-a', result: 'started' }]);
      expect(sendTargetProbe).toHaveBeenCalledOnce();
      await vi.advanceTimersByTimeAsync(1_499);
      expect(submitTargetSocketFailure).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(submitTargetSocketFailure).toHaveBeenCalledTimes(1);
      expect(submitTargetSocketFailure).toHaveBeenCalledWith(
        'daemon-a',
        socket,
        'network generation target probe timeout',
        true,
        { immediate: true, resetAttempt: true },
      );
    } finally {
      targetNetworkProbeRuntime.dispose();
      vi.useRealTimers();
    }
  });

  it('retires a physical client transport immediately when foreground-resume carries fingerprintChanged', () => {
    const socket = makeFailedSocket(WebSocket.OPEN);
    const targetNetworkProbeRuntime = createSessionTargetNetworkProbeRuntime({
      probeTimeoutMs: 1_500,
      now: Date.now,
    });
    const submitTargetSocketFailure = vi.fn();

    expect(notifyTargetNetworkSignalRuntime({
      signal: { source: 'foreground-resume', fingerprintChanged: true, networkGeneration: 99 },
      targetRuntimes: [
        { key: 'daemon-a', sessionIds: ['session-a1'], terminalTransport: socket },
      ],
      targetNetworkProbeRuntime,
      sendTargetProbe: vi.fn(),
      submitTargetSocketFailure,
      submitTargetNetworkProbeError: vi.fn(),
      runtimeDebug: vi.fn(),
    })).toEqual([{ targetKey: 'daemon-a', result: 'generation-changed' }]);
    expect(submitTargetSocketFailure).toHaveBeenCalledWith(
      'daemon-a',
      socket,
      'client network generation changed to 99',
      true,
      { immediate: true, resetAttempt: true },
    );
    targetNetworkProbeRuntime.dispose();
  });
});

describe('routeTargetSocketFailureRuntime', () => {
  it('retires an exact idle target generation without inventing a session reconnect', () => {
    const socket = makeFailedSocket(WebSocket.OPEN);
    const writeTargetTerminalSocket = vi.fn();
    const writeTargetTerminalMuxReady = vi.fn();
    const clearHeartbeat = vi.fn();
    const handleAnchoredFailure = vi.fn();

    expect(routeTargetSocketFailureRuntime({
      targetKey: 'daemon-idle',
      failedSocket: socket,
      message: 'network generation target probe timeout',
      readTargetTransportRuntime: () => ({
        key: 'daemon-idle',
        sessionIds: [],
        terminalTransport: socket,
      }),
      writeTargetTerminalSocket,
      writeTargetTerminalMuxReady,
      clearHeartbeat,
      handleAnchoredFailure,
      runtimeDebug: vi.fn(),
    })).toBe('idle-retired');

    expect(socket.reportFailure).toHaveBeenCalledWith('network generation target probe timeout');
    expect(writeTargetTerminalMuxReady).toHaveBeenCalledWith('daemon-idle', false);
    expect(writeTargetTerminalSocket).toHaveBeenCalledWith('daemon-idle', null);
    expect(clearHeartbeat).toHaveBeenCalledWith('daemon-idle', { heartbeatKey: 'target:daemon-idle' });
    expect(socket.close).toHaveBeenCalledWith(4000, 'terminal mux target failed');
    expect(handleAnchoredFailure).not.toHaveBeenCalled();
  });

  it('ignores a stale target socket generation', () => {
    const staleSocket = makeFailedSocket(WebSocket.OPEN);
    const currentSocket = makeFailedSocket(WebSocket.OPEN);
    const handleAnchoredFailure = vi.fn();

    expect(routeTargetSocketFailureRuntime({
      targetKey: 'daemon-a',
      failedSocket: staleSocket,
      message: 'late timeout',
      readTargetTransportRuntime: () => ({
        key: 'daemon-a',
        sessionIds: ['session-a'],
        terminalTransport: currentSocket,
      }),
      writeTargetTerminalSocket: vi.fn(),
      writeTargetTerminalMuxReady: vi.fn(),
      clearHeartbeat: vi.fn(),
      handleAnchoredFailure,
      runtimeDebug: vi.fn(),
    })).toBe('stale');
    expect(staleSocket.reportFailure).not.toHaveBeenCalled();
    expect(staleSocket.close).not.toHaveBeenCalled();
    expect(handleAnchoredFailure).not.toHaveBeenCalled();
  });
});

describe('handleTargetMuxTransportFailureRuntime', () => {
  it('clears one failed physical target and replays every recoverable same-target mux channel through one rebuild', () => {
    const failedSocket = makeFailedSocket(WebSocket.OPEN);
    const pendingSession2 = makePendingIntent('session-2');
    const pendingSessionTransportOpenIntentsRef = {
      current: new Map<string, PendingSessionTransportOpenIntent>([
        ['session-2', pendingSession2],
      ]),
    };
    const writeSessionTerminalChannelState = vi.fn();
    const writeSessionTargetTerminalSocket = vi.fn();
    const writeSessionTargetTerminalMuxReady = vi.fn();
    const scheduleReconnect = vi.fn();
    const clearHeartbeat = vi.fn();
    const updateSessionSync = vi.fn();

    handleTargetMuxTransportFailureRuntime({
      anchorSessionId: 'session-1',
      message: 'rtc data channel error',
      failedSocket,
      readSessionTargetRuntime: () => ({ key: 'target-a', sessionIds: ['session-1', 'session-2', 'session-3'] }),
      readSessionTerminalChannel: (sessionId) => ({
        channelId: `channel-${sessionId}`,
        sessionId,
        sessionName: sessionId,
        targetKey: 'target-a',
        state: sessionId === 'session-3' ? 'closed' : 'open',
        bodySubscribed: sessionId === 'session-1',
        openedAt: 1,
        closedAt: sessionId === 'session-3' ? 2 : null,
      }),
      writeSessionTerminalChannelState,
      writeSessionTargetTerminalSocket,
      writeSessionTargetTerminalMuxReady,
      clearHeartbeat,
      clearSessionHandshakeTimeout: vi.fn(),
      pendingSessionTransportOpenIntentsRef,
      updateSessionSync,
      scheduleReconnect,
      runtimeDebug: vi.fn(),
    });

    expect(writeSessionTargetTerminalMuxReady).toHaveBeenCalledWith('session-1', false);
    expect(writeSessionTargetTerminalSocket).toHaveBeenCalledWith('session-1', null);
    expect(failedSocket.reportFailure).toHaveBeenCalledWith('rtc data channel error');
    expect(failedSocket.reportFailure).toHaveBeenCalledTimes(1);
    expect(failedSocket.close).toHaveBeenCalledWith(4000, 'terminal mux target failed');
    expect(writeSessionTargetTerminalSocket.mock.invocationCallOrder[0]).toBeLessThan(
      failedSocket.close.mock.invocationCallOrder[0],
    );
    expect(clearHeartbeat).toHaveBeenCalledWith('session-1', {
      heartbeatKey: 'target:target-a',
    });
    expect(writeSessionTerminalChannelState).toHaveBeenCalledWith('session-1', 'closed');
    expect(writeSessionTerminalChannelState).toHaveBeenCalledWith('session-1', 'opening');
    expect(writeSessionTerminalChannelState).toHaveBeenCalledWith('session-2', 'closed');
    expect(writeSessionTerminalChannelState).toHaveBeenCalledWith('session-2', 'opening');
    expect(writeSessionTerminalChannelState).not.toHaveBeenCalledWith('session-3', 'closed');
    expect(pendingSessionTransportOpenIntentsRef.current.has('session-2')).toBe(false);
    expect(scheduleReconnect).toHaveBeenCalledWith('session-1', 'rtc data channel error', true, {
      immediate: false,
      resetAttempt: false,
      force: true,
    });
    expect(scheduleReconnect).toHaveBeenCalledTimes(1);
    expect(updateSessionSync).toHaveBeenCalledWith('session-1', expect.objectContaining({
      state: 'reconnecting',
      ws: null,
      lastError: 'rtc data channel error',
    }));
    expect(updateSessionSync).toHaveBeenCalledWith('session-2', expect.objectContaining({
      state: 'reconnecting',
      ws: null,
      lastError: 'rtc data channel error',
    }));
    expect(pendingSession2.finalizeFailure).not.toHaveBeenCalled();
  });

  it('forwards a terminal refusal to every affected session without reopening any channel', () => {
    const state = vi.fn();
    const schedule = vi.fn();
    const update = vi.fn();
    handleTargetMuxTransportFailureRuntime({
      anchorSessionId: 'control', message: '401 Unauthorized', retryable: false,
      failedSocket: makeFailedSocket(WebSocket.CLOSED),
      readSessionTargetRuntime: () => ({ key: 'target', sessionIds: ['control', 'tui', 'closed'] }),
      readSessionTerminalChannel: id => ({ state: id === 'closed' ? 'closed' : 'opening' }),
      writeSessionTerminalChannelState: state, writeSessionTargetTerminalSocket: vi.fn(),
      writeSessionTargetTerminalMuxReady: vi.fn(), clearSessionHandshakeTimeout: vi.fn(),
      pendingSessionTransportOpenIntentsRef: { current: new Map() },
      updateSessionSync: update, scheduleReconnect: schedule, runtimeDebug: vi.fn(),
    });
    expect(state.mock.calls).toEqual([['control', 'closed'], ['tui', 'closed']]);
    expect(schedule.mock.calls).toEqual([
      ['control', '401 Unauthorized', false], ['tui', '401 Unauthorized', false],
    ]);
    expect(update).not.toHaveBeenCalled();
  });

  it('does not schedule duplicate reconnects when multiple recoverable channels share the same failed target', () => {
    const failedSocket = makeFailedSocket(WebSocket.CLOSING);
    const pendingSessionTransportOpenIntentsRef = {
      current: new Map<string, PendingSessionTransportOpenIntent>(),
    };
    const writeSessionTerminalChannelState = vi.fn();
    const writeSessionTargetTerminalSocket = vi.fn();
    const writeSessionTargetTerminalMuxReady = vi.fn();
    const scheduleReconnect = vi.fn();
    const clearHeartbeat = vi.fn();
    const updateSessionSync = vi.fn();

    handleTargetMuxTransportFailureRuntime({
      anchorSessionId: 'session-1',
      message: 'terminal mux transport closed',
      failedSocket,
      readSessionTargetRuntime: () => ({ key: 'target-a', sessionIds: ['session-1', 'session-2'] }),
      readSessionTerminalChannel: (sessionId) => ({
        channelId: `channel-${sessionId}`,
        sessionId,
        sessionName: sessionId,
        targetKey: 'target-a',
        state: 'open',
        bodySubscribed: sessionId === 'session-1',
        openedAt: 1,
        closedAt: null,
      }),
      writeSessionTerminalChannelState,
      writeSessionTargetTerminalSocket,
      writeSessionTargetTerminalMuxReady,
      clearHeartbeat,
      clearSessionHandshakeTimeout: vi.fn(),
      pendingSessionTransportOpenIntentsRef,
      updateSessionSync,
      scheduleReconnect,
      runtimeDebug: vi.fn(),
    });

    expect(scheduleReconnect).toHaveBeenCalledTimes(1);
    expect(failedSocket.reportFailure).toHaveBeenCalledWith('terminal mux transport closed');
    expect(failedSocket.reportFailure).toHaveBeenCalledTimes(1);
    expect(failedSocket.close).not.toHaveBeenCalled();
    expect(scheduleReconnect).toHaveBeenCalledWith('session-1', 'terminal mux transport closed', true, {
      immediate: false,
      resetAttempt: false,
      force: true,
    });
    expect(writeSessionTerminalChannelState).toHaveBeenCalledWith('session-1', 'opening');
    expect(writeSessionTerminalChannelState).toHaveBeenCalledWith('session-2', 'opening');
    expect(updateSessionSync).toHaveBeenCalledWith('session-1', expect.objectContaining({ state: 'reconnecting' }));
    expect(updateSessionSync).toHaveBeenCalledWith('session-2', expect.objectContaining({ state: 'reconnecting' }));
  });

  it('invokes onSessionTransportTeardown for every affected session including closed control-only sessions to abort in-flight stream-start RPCs', async () => {
    const failedSocket = makeFailedSocket(WebSocket.OPEN);
    const runtime = createRemoteWindowMessageRuntime({ timeoutMs: 60_000 });
    const streamStartPromise = runtime.requestStreamStart('rw-only-session', {
      ws: failedSocket,
      streamId: 'rw-stream-focus-hang',
      target: {
        streamTargetId: 'pane-1',
        displayName: 'Test Window',
        kind: 'app-window',
        appName: 'TestApp',
        windowTitle: 'Test Window',
        videoTarget: { pid: 100, windowId: '1', appName: 'TestApp' },
      } as any,
      mediaPlan: 'single-focus',
      mediaPlanVersion: 2,
      videoProfile: {} as any,
      sendSocketPayload: vi.fn(),
    });
    const onSessionTransportTeardown = vi.fn((sessionId: string, reason?: string) => {
      runtime.teardownTransport(sessionId, reason);
    });

    handleTargetMuxTransportFailureRuntime({
      anchorSessionId: 'session-1',
      message: 'network generation target probe timeout',
      failedSocket,
      readSessionTargetRuntime: () => ({ key: 'target-a', sessionIds: ['session-1', 'rw-only-session'] }),
      readSessionTerminalChannel: (sessionId) => ({
        state: sessionId === 'rw-only-session' ? 'closed' : 'open',
      }),
      writeSessionTerminalChannelState: vi.fn(),
      writeSessionTargetTerminalSocket: vi.fn(),
      writeSessionTargetTerminalMuxReady: vi.fn(),
      clearSessionHandshakeTimeout: vi.fn(),
      pendingSessionTransportOpenIntentsRef: { current: new Map() },
      updateSessionSync: vi.fn(),
      scheduleReconnect: vi.fn(),
      onSessionTransportTeardown,
      runtimeDebug: vi.fn(),
    });

    expect(onSessionTransportTeardown.mock.calls).toEqual([
      ['session-1', 'network generation target probe timeout'],
      ['rw-only-session', 'network generation target probe timeout'],
    ]);
    await expect(streamStartPromise).rejects.toThrow('network generation target probe timeout');
  });
});

describe('retireRejectedExactChannelRuntime', () => {
  const makeRejectionOptions = (overrides: Record<string, unknown> = {}) => {
    const pending = makePendingIntent('session-exact');
    const pendingSessionTransportOpenIntentsRef = {
      current: new Map([[pending.sessionId, pending]]),
    };
    const ws = makeFailedSocket(WebSocket.OPEN);
    return {
      pending,
      ws,
      pendingSessionTransportOpenIntentsRef,
      options: {
        sessionId: 'session-exact',
        channelId: 'channel-exact',
        sessionName: 'same-label',
        expectedSessionIdentity: 'rex:pane/a.b+c 雪',
        replySessionIdentity: 'rex:pane/other',
        ws,
        readSessionTerminalChannel: () => ({
          channelId: 'channel-exact',
          state: 'opening' as const,
        }),
        writeSessionTerminalChannelState: vi.fn(),
        pendingSessionTransportOpenIntentsRef,
        clearSessionHandshakeTimeout: vi.fn(),
        sendSocketPayload: vi.fn(),
        onSessionTransportTeardown: vi.fn(),
        updateSessionSync: vi.fn(),
        emitSessionStatus: vi.fn(),
        runtimeDebug: vi.fn(),
        ...overrides,
      },
    };
  };

  it('retires only the rejected current channel and leaves the physical socket intact', () => {
    const { pendingSessionTransportOpenIntentsRef, options } = makeRejectionOptions();

    retireRejectedExactChannelRuntime(options);

    expect(options.clearSessionHandshakeTimeout).toHaveBeenCalledWith('session-exact');
    expect(options.writeSessionTerminalChannelState).toHaveBeenCalledWith('session-exact', 'closed');
    expect(pendingSessionTransportOpenIntentsRef.current.has('session-exact')).toBe(false);
    expect(options.onSessionTransportTeardown).toHaveBeenCalledWith(
      'session-exact',
      'terminal mux exact identity rejected',
    );
    expect(options.sendSocketPayload).toHaveBeenCalledWith(
      'session-exact',
      options.ws,
      JSON.stringify({
        type: 'mux-channel-close',
        payload: {
          channelId: 'channel-exact',
          reason: 'terminal mux exact identity rejected',
        },
      }),
    );
    expect(options.ws.close).not.toHaveBeenCalled();
    expect(options.ws.reportFailure).not.toHaveBeenCalled();
    expect(options.updateSessionSync).toHaveBeenCalledWith(
      'session-exact',
      expect.objectContaining({ state: 'disconnected' }),
    );
    expect(options.emitSessionStatus).toHaveBeenCalledWith(
      'session-exact',
      'closed',
      'terminal mux exact session identity mismatch',
    );
    expect(options.emitSessionStatus).not.toHaveBeenCalledWith(
      'session-exact',
      'error',
      expect.anything(),
    );
  });

  it('settles local rejection when the channel close send fails', () => {
    const sendSocketPayload = vi.fn(() => {
      throw new Error('wire unavailable');
    });
    const { pendingSessionTransportOpenIntentsRef, options } = makeRejectionOptions({ sendSocketPayload });

    expect(() => retireRejectedExactChannelRuntime(options)).not.toThrow();

    expect(options.writeSessionTerminalChannelState).toHaveBeenCalledWith('session-exact', 'closed');
    expect(pendingSessionTransportOpenIntentsRef.current.has('session-exact')).toBe(false);
    expect(options.emitSessionStatus).toHaveBeenCalledWith(
      'session-exact',
      'closed',
      'terminal mux exact session identity mismatch',
    );
    expect(options.runtimeDebug).toHaveBeenCalledWith(
      'session.mux.channel-opened.exact-close-send-failed',
      expect.objectContaining({ error: 'wire unavailable' }),
    );
  });

  it('ignores a late rejection for a channel that is no longer the current opening attempt', () => {
    const { options } = makeRejectionOptions({
      readSessionTerminalChannel: () => ({
        channelId: 'channel-new',
        state: 'opening' as const,
      }),
    });

    retireRejectedExactChannelRuntime(options);

    expect(options.writeSessionTerminalChannelState).not.toHaveBeenCalled();
    expect(options.sendSocketPayload).not.toHaveBeenCalled();
    expect(options.onSessionTransportTeardown).not.toHaveBeenCalled();
  });
});

describe('resolveMuxChannelClosedWithControlStatusRuntime', () => {
  it('reopens a settled current exact channel without querying the name catalog', () => {
    const queryTargetSessions = vi.fn(async () => ['same-name-tmux']);
    const scheduleReconnect = vi.fn();
    const updateSessionSync = vi.fn();
    const onTransportTeardown = vi.fn();
    const runtimeDebug = vi.fn();
    const channel = makeClosedChannel('same-name');

    resolveMuxChannelClosedWithControlStatusRuntime({
      sessionId: 'session-1',
      sessionName: 'same-name',
      channelId: 'channel-1',
      reason: 'mux data channel closed',
      expectedSessionIdentity: 'opaque/exact',
      shouldReconnectNow: true,
      queryTargetSessions,
      onTransportTeardown,
      readSessionTerminalChannel: () => channel,
      scheduleReconnect,
      updateSessionSync,
      emitSessionStatus: vi.fn(),
      runtimeDebug,
    });

    expect(queryTargetSessions).not.toHaveBeenCalled();
    expect(onTransportTeardown).toHaveBeenCalledWith('session-1', 'mux data channel closed');
    expect(scheduleReconnect).toHaveBeenCalledWith(
      'session-1',
      'mux data channel closed',
      true,
    );
    expect(updateSessionSync).not.toHaveBeenCalled();
    expect(runtimeDebug).toHaveBeenCalledWith('session.mux.channel-closed.exact', {
      sessionId: 'session-1',
      channelId: 'channel-1',
      expectedSessionIdentity: 'opaque/exact',
      reconnectNow: true,
    });
  });

  it('keeps an inactive exact channel idle without catalog query or reconnect', () => {
    const queryTargetSessions = vi.fn(async () => ['same-name']);
    const scheduleReconnect = vi.fn();
    const updateSessionSync = vi.fn();

    resolveMuxChannelClosedWithControlStatusRuntime({
      sessionId: 'session-1',
      sessionName: 'same-name',
      channelId: 'channel-1',
      reason: 'inactive exact channel closed',
      expectedSessionIdentity: 'opaque/exact',
      shouldReconnectNow: false,
      queryTargetSessions,
      readSessionTerminalChannel: () => makeClosedChannel('same-name'),
      scheduleReconnect,
      updateSessionSync,
      emitSessionStatus: vi.fn(),
      runtimeDebug: vi.fn(),
    });

    expect(queryTargetSessions).not.toHaveBeenCalled();
    expect(scheduleReconnect).not.toHaveBeenCalled();
    expect(updateSessionSync).toHaveBeenCalledWith('session-1', expect.objectContaining({
      state: 'idle',
      ws: null,
    }));
  });

  it('ignores a late exact close after the channel generation changed', () => {
    const queryTargetSessions = vi.fn(async () => ['same-name']);
    const scheduleReconnect = vi.fn();
    const onTransportTeardown = vi.fn();
    const runtimeDebug = vi.fn();

    resolveMuxChannelClosedWithControlStatusRuntime({
      sessionId: 'session-1',
      sessionName: 'same-name',
      channelId: 'channel-old',
      reason: 'late close',
      expectedSessionIdentity: 'opaque/exact',
      shouldReconnectNow: true,
      queryTargetSessions,
      readSessionTerminalChannel: () => ({
        ...makeClosedChannel('same-name'),
        channelId: 'channel-new',
      }),
      onTransportTeardown,
      scheduleReconnect,
      updateSessionSync: vi.fn(),
      emitSessionStatus: vi.fn(),
      runtimeDebug,
    });

    expect(queryTargetSessions).not.toHaveBeenCalled();
    expect(onTransportTeardown).not.toHaveBeenCalled();
    expect(scheduleReconnect).not.toHaveBeenCalled();
    expect(runtimeDebug).toHaveBeenCalledWith('session.mux.channel-closed.control-status.stale', {
      sessionId: 'session-1',
      channelId: 'channel-old',
    });
  });

  it('treats no_body_demand as business idle without control query or reconnect', async () => {
    const queryTargetSessions = vi.fn(async () => ['demo']);
    const scheduleReconnect = vi.fn();
    const updateSessionSync = vi.fn();
    const emitSessionStatus = vi.fn();
    const runtimeDebug = vi.fn();

    resolveMuxChannelClosedWithControlStatusRuntime({
      sessionId: 'session-1',
      sessionName: 'demo',
      channelId: 'channel-1',
      reason: 'body subscription released',
      code: 'no_body_demand',
      shouldReconnectNow: true,
      queryTargetSessions,
      readSessionTerminalChannel: () => makeClosedChannel('demo'),
      scheduleReconnect,
      updateSessionSync,
      emitSessionStatus,
      runtimeDebug,
    });

    expect(updateSessionSync).toHaveBeenCalledWith('session-1', expect.objectContaining({
      state: 'idle',
      ws: null,
      lastError: 'body subscription released',
    }));
    expect(queryTargetSessions).not.toHaveBeenCalled();
    expect(scheduleReconnect).not.toHaveBeenCalled();
    expect(emitSessionStatus).not.toHaveBeenCalled();
    expect(runtimeDebug).toHaveBeenCalledWith('session.mux.channel-closed.no-body-demand', {
      sessionId: 'session-1',
      channelId: 'channel-1',
      reason: 'body subscription released',
    });
    await Promise.resolve();
  });

  it('ignores a stale no_body_demand close when the channel has been replaced', async () => {
    const queryTargetSessions = vi.fn(async () => ['demo']);
    const scheduleReconnect = vi.fn();
    const updateSessionSync = vi.fn();
    const emitSessionStatus = vi.fn();
    const runtimeDebug = vi.fn();
    const onTransportTeardown = vi.fn();

    resolveMuxChannelClosedWithControlStatusRuntime({
      sessionId: 'session-1',
      sessionName: 'demo',
      channelId: 'channel-1',
      reason: 'body subscription released',
      code: 'no_body_demand',
      shouldReconnectNow: true,
      queryTargetSessions,
      readSessionTerminalChannel: () => ({
        ...makeClosedChannel('demo'),
        channelId: 'channel-2',
      }),
      onTransportTeardown,
      scheduleReconnect,
      updateSessionSync,
      emitSessionStatus,
      runtimeDebug,
    });

    expect(updateSessionSync).not.toHaveBeenCalled();
    expect(queryTargetSessions).not.toHaveBeenCalled();
    expect(scheduleReconnect).not.toHaveBeenCalled();
    expect(emitSessionStatus).not.toHaveBeenCalled();
    // A superseded channel close must not cancel input owned by the current (newer) transport.
    expect(onTransportTeardown).not.toHaveBeenCalled();
    expect(runtimeDebug).toHaveBeenCalledWith('session.mux.channel-closed.control-status.stale', {
      sessionId: 'session-1',
      channelId: 'channel-1',
    });
    await Promise.resolve();
  });

  it('uses the current channel name when rename races with the closed-channel control query', async () => {
    let resolveQuery!: (names: string[]) => void;
    let channel = makeClosedChannel('old-name');
    const queryTargetSessions = vi.fn(() => new Promise<string[]>((resolve) => {
      resolveQuery = resolve;
    }));
    const scheduleReconnect = vi.fn();
    const updateSessionSync = vi.fn();

    resolveMuxChannelClosedWithControlStatusRuntime({
      sessionId: 'session-1',
      sessionName: 'old-name',
      channelId: 'channel-1',
      reason: 'mux data channel closed',
      shouldReconnectNow: true,
      queryTargetSessions,
      readSessionTerminalChannel: () => channel,
      scheduleReconnect,
      updateSessionSync,
      emitSessionStatus: vi.fn(),
      runtimeDebug: vi.fn(),
    });

    channel = { ...channel, sessionName: 'new-name' };
    resolveQuery(['new-name']);
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(scheduleReconnect).toHaveBeenCalledWith('session-1', 'mux data channel closed', true);
    expect(updateSessionSync).not.toHaveBeenCalled();
  });

  it('queries target control status before reopening a closed data channel when tmux session still exists', async () => {
    const queryTargetSessions = vi.fn(async () => ['demo', 'other']);
    const scheduleReconnect = vi.fn();
    const updateSessionSync = vi.fn();
    const emitSessionStatus = vi.fn();

    resolveMuxChannelClosedWithControlStatusRuntime({
      sessionId: 'session-1',
      sessionName: 'demo',
      channelId: 'channel-1',
      reason: 'mux data channel closed',
      shouldReconnectNow: true,
      queryTargetSessions,
      routeTargetControlUnavailable: vi.fn(),
      readSessionTerminalChannel: () => makeClosedChannel('demo'),
      scheduleReconnect,
      updateSessionSync,
      emitSessionStatus,
      runtimeDebug: vi.fn(),
    });

    expect(queryTargetSessions).toHaveBeenCalledTimes(1);
    expect(scheduleReconnect).not.toHaveBeenCalled();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(scheduleReconnect).toHaveBeenCalledWith('session-1', 'mux data channel closed', true);
    expect(updateSessionSync).not.toHaveBeenCalled();
    expect(emitSessionStatus).not.toHaveBeenCalled();
  });

  it('does not reopen a closed data channel when control status says the tmux session is gone', async () => {
    const scheduleReconnect = vi.fn();
    const updateSessionSync = vi.fn();
    const emitSessionStatus = vi.fn();

    resolveMuxChannelClosedWithControlStatusRuntime({
      sessionId: 'session-1',
      sessionName: 'demo',
      channelId: 'channel-1',
      reason: 'tmux session closed',
      shouldReconnectNow: true,
      queryTargetSessions: vi.fn(async () => ['other']),
      routeTargetControlUnavailable: vi.fn(),
      readSessionTerminalChannel: () => makeClosedChannel('demo'),
      scheduleReconnect,
      updateSessionSync,
      emitSessionStatus,
      runtimeDebug: vi.fn(),
    });

    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(scheduleReconnect).not.toHaveBeenCalled();
    expect(updateSessionSync).toHaveBeenCalledWith('session-1', expect.objectContaining({
      state: 'disconnected',
      ws: null,
      lastError: 'tmux session closed',
    }));
    expect(emitSessionStatus).toHaveBeenCalledWith('session-1', 'closed', 'tmux session closed');
  });

  it('ignores stale control status if the data channel was already reopened', async () => {
    const scheduleReconnect = vi.fn();

    resolveMuxChannelClosedWithControlStatusRuntime({
      sessionId: 'session-1',
      sessionName: 'demo',
      channelId: 'channel-1',
      reason: 'mux data channel closed',
      shouldReconnectNow: true,
      queryTargetSessions: vi.fn(async () => ['demo']),
      routeTargetControlUnavailable: vi.fn(),
      readSessionTerminalChannel: () => ({
        ...makeClosedChannel('demo'),
        channelId: 'channel-2',
        state: 'open',
      }),
      scheduleReconnect,
      updateSessionSync: vi.fn(),
      emitSessionStatus: vi.fn(),
      runtimeDebug: vi.fn(),
    });

    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(scheduleReconnect).not.toHaveBeenCalled();
  });

  it('ignores stale rejected control status if the data channel was already reopened', async () => {
    const routeTargetControlUnavailable = vi.fn();
    const scheduleReconnect = vi.fn();
    const updateSessionSync = vi.fn();
    const emitSessionStatus = vi.fn();
    let channel: {
      channelId: string;
      sessionId: string;
      sessionName: string;
      targetKey: string;
      state: 'opening' | 'open' | 'closing' | 'closed';
      bodySubscribed: boolean;
      openedAt: number;
      closedAt: number;
    } = makeClosedChannel('demo');

    resolveMuxChannelClosedWithControlStatusRuntime({
      sessionId: 'session-1',
      sessionName: 'demo',
      channelId: 'channel-1',
      reason: 'mux data channel closed',
      shouldReconnectNow: true,
      queryTargetSessions: vi.fn(async () => Promise.reject(new Error('control timeout'))),
      routeTargetControlUnavailable,
      readSessionTerminalChannel: () => channel,
      scheduleReconnect,
      updateSessionSync,
      emitSessionStatus,
      runtimeDebug: vi.fn(),
    });

    channel = {
      ...makeClosedChannel('demo'),
      channelId: 'channel-2',
      state: 'open',
    };
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(routeTargetControlUnavailable).not.toHaveBeenCalled();
    expect(scheduleReconnect).not.toHaveBeenCalled();
    expect(updateSessionSync).not.toHaveBeenCalled();
    expect(emitSessionStatus).not.toHaveBeenCalled();
  });

  it('keeps an inactive data channel idle after control says the tmux session still exists', async () => {
    const scheduleReconnect = vi.fn();
    const updateSessionSync = vi.fn();

    resolveMuxChannelClosedWithControlStatusRuntime({
      sessionId: 'session-1',
      sessionName: 'demo',
      channelId: 'channel-1',
      reason: 'inactive channel closed',
      shouldReconnectNow: false,
      queryTargetSessions: vi.fn(async () => ['demo']),
      routeTargetControlUnavailable: vi.fn(),
      readSessionTerminalChannel: () => makeClosedChannel('demo'),
      scheduleReconnect,
      updateSessionSync,
      emitSessionStatus: vi.fn(),
      runtimeDebug: vi.fn(),
    });

    expect(updateSessionSync).toHaveBeenCalledWith('session-1', expect.objectContaining({
      state: 'idle',
      ws: null,
      lastError: 'inactive channel closed',
    }));
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(scheduleReconnect).not.toHaveBeenCalled();
  });

  it('keeps the shared target transport when one active channel cannot query control status', async () => {
    const scheduleReconnect = vi.fn();
    const routeTargetControlUnavailable = vi.fn();
    const updateSessionSync = vi.fn();
    const emitSessionStatus = vi.fn();

    resolveMuxChannelClosedWithControlStatusRuntime({
      sessionId: 'session-1',
      sessionName: 'demo',
      channelId: 'channel-1',
      reason: 'data channel closed',
      shouldReconnectNow: true,
      queryTargetSessions: vi.fn(async () => null),
      routeTargetControlUnavailable,
      readSessionTerminalChannel: () => makeClosedChannel('demo'),
      scheduleReconnect,
      updateSessionSync,
      emitSessionStatus,
      runtimeDebug: vi.fn(),
    });

    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(routeTargetControlUnavailable).not.toHaveBeenCalled();
    expect(scheduleReconnect).toHaveBeenCalledWith('session-1', 'data channel closed', true);
    expect(updateSessionSync).not.toHaveBeenCalled();
    expect(emitSessionStatus).not.toHaveBeenCalled();
  });

  it('keeps the shared target transport when one active channel control request fails', async () => {
    const scheduleReconnect = vi.fn();
    const routeTargetControlUnavailable = vi.fn();
    const updateSessionSync = vi.fn();
    const emitSessionStatus = vi.fn();

    resolveMuxChannelClosedWithControlStatusRuntime({
      sessionId: 'session-1',
      sessionName: 'demo',
      channelId: 'channel-1',
      reason: 'data channel closed',
      shouldReconnectNow: true,
      queryTargetSessions: vi.fn(async () => {
        throw new Error('control timeout');
      }),
      routeTargetControlUnavailable,
      readSessionTerminalChannel: () => makeClosedChannel('demo'),
      scheduleReconnect,
      updateSessionSync,
      emitSessionStatus,
      runtimeDebug: vi.fn(),
    });

    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(routeTargetControlUnavailable).not.toHaveBeenCalled();
    expect(scheduleReconnect).toHaveBeenCalledWith('session-1', 'data channel closed', true);
    expect(updateSessionSync).not.toHaveBeenCalled();
    expect(emitSessionStatus).not.toHaveBeenCalled();
  });

  it('keeps an inactive channel idle when target control status is unavailable', async () => {
    const scheduleReconnect = vi.fn();
    const updateSessionSync = vi.fn();
    const emitSessionStatus = vi.fn();
    const routeTargetControlUnavailable = vi.fn();

    resolveMuxChannelClosedWithControlStatusRuntime({
      sessionId: 'session-1',
      sessionName: 'demo',
      channelId: 'channel-1',
      reason: 'inactive data channel closed',
      shouldReconnectNow: false,
      queryTargetSessions: vi.fn(async () => null),
      routeTargetControlUnavailable,
      readSessionTerminalChannel: () => makeClosedChannel('demo'),
      scheduleReconnect,
      updateSessionSync,
      emitSessionStatus,
      runtimeDebug: vi.fn(),
    });

    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(scheduleReconnect).not.toHaveBeenCalled();
    expect(updateSessionSync).toHaveBeenCalledWith('session-1', expect.objectContaining({
      state: 'idle',
      ws: null,
      lastError: 'inactive data channel closed',
    }));
    expect(routeTargetControlUnavailable).not.toHaveBeenCalled();
    expect(emitSessionStatus).not.toHaveBeenCalled();
  });
});

describe('real WS transport close settles reliable input through the mux close entry', () => {
  it('settles only the closed session once and keeps the other session deliverable', async () => {
    const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
    await new Promise<void>((resolve) => server.once('listening', () => resolve()));
    const port = (server.address() as AddressInfo).port;

    const runtime = createRemoteWindowMessageRuntime({ now: () => Date.now() });
    const outcomes: RemoteWindowInputDeliveryOutcomeV1[] = [];
    runtime.subscribeInputOutcome((outcome) => { outcomes.push(outcome); });

    const sendSocketPayload = (
      _sessionId: string,
      ws: BridgeTransportSocket,
      data: string | ArrayBuffer,
    ) => {
      (ws as unknown as WebSocket).send(data as string);
    };

    // Local server owns only the public wire: it records real input frames and ACKs session-b input.
    server.on('connection', (socket) => {
      socket.on('message', (raw) => {
        const msg = JSON.parse(raw.toString());
        if (msg.type !== 'remote-window-input' || msg.payload.targetId !== 'target-b') {
          return;
        }
        socket.send(JSON.stringify({
          type: 'remote-window-input-ack',
          control: {
            version: 1,
            sequence: msg.control.sequence,
            accepted: true,
            retryable: false,
            duplicate: false,
            receivedAtMs: Date.now(),
          },
          payload: { streamId: msg.payload.streamId, targetId: msg.payload.targetId },
        }));
      });
    });

    const openClient = async () => {
      const socket = new WebSocket(`ws://127.0.0.1:${port}`);
      await new Promise<void>((resolve, reject) => {
        socket.once('open', () => resolve());
        socket.once('error', reject);
      });
      socket.on('message', (raw) => { runtime.dispatch(JSON.parse(raw.toString())); });
      return socket;
    };

    const socketA = await openClient();
    const socketB = await openClient();
    const wsA = socketA as unknown as BridgeTransportSocket;
    const wsB = socketB as unknown as BridgeTransportSocket;

    // A's first action is in-flight; A's second action and B's action wait behind the single-flight barrier.
    runtime.sendInputEvent('session-a', {
      ws: wsA,
      sendSocketPayload,
      payload: { streamId: 'stream-a', targetId: 'target-a', event: { kind: 'focus' } },
    });
    const queuedA = runtime.sendInputEvent('session-a', {
      ws: wsA,
      sendSocketPayload,
      payload: {
        streamId: 'stream-a',
        targetId: 'target-a',
        event: { kind: 'key', phase: 'down', key: 'A', code: 'KeyA' },
      },
    });
    runtime.sendInputEvent('session-b', {
      ws: wsB,
      sendSocketPayload,
      payload: { streamId: 'stream-b', targetId: 'target-b', event: { kind: 'focus' } },
    });

    const closeCurrentChannelA = () => resolveMuxChannelClosedWithControlStatusRuntime({
      sessionId: 'session-a',
      sessionName: 'demo-a',
      channelId: 'channel-a',
      reason: 'mux data channel closed',
      shouldReconnectNow: false,
      queryTargetSessions: vi.fn(async () => null),
      readSessionTerminalChannel: () => ({
        ...makeClosedChannel('demo-a'),
        sessionId: 'session-a',
        channelId: 'channel-a',
      }),
      onTransportTeardown: (sessionId, reason) => runtime.teardownTransport(sessionId, reason),
      scheduleReconnect: vi.fn(),
      updateSessionSync: vi.fn(),
      emitSessionStatus: vi.fn(),
      runtimeDebug: vi.fn(),
    });

    closeCurrentChannelA();
    // B is dispatched once A settles; the local server ACKs it over the real socket.
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(outcomes.filter((outcome) => outcome.streamId === 'stream-a')).toEqual([
      expect.objectContaining({
        sequence: queuedA,
        status: 'cancelled',
        source: 'client-teardown',
        execution: 'not-dispatched',
      }),
      expect.objectContaining({
        status: 'cancelled',
        source: 'client-teardown',
        execution: 'unconfirmed',
      }),
    ]);
    expect(outcomes.filter((outcome) => outcome.streamId === 'stream-b')).toEqual([
      expect.objectContaining({
        status: 'delivered',
        source: 'daemon-ack',
        execution: 'confirmed',
      }),
    ]);

    const settledA = outcomes.filter((outcome) => outcome.streamId === 'stream-a');
    runtime.dispatch({
      type: 'remote-window-input-ack',
      control: {
        version: 1,
        sequence: settledA[0]!.sequence,
        accepted: true,
        retryable: false,
        duplicate: true,
        receivedAtMs: Date.now(),
      },
      payload: { streamId: 'stream-a', targetId: 'target-a' },
    } as never);
    // A late duplicate ACK and a late duplicate close never re-settle an already-settled session.
    closeCurrentChannelA();
    expect(outcomes.filter((outcome) => outcome.streamId === 'stream-a')).toHaveLength(2);

    socketA.close();
    socketB.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
});

it('uses unavailable for query rejection but propagates executor errors once', async () => {
  const runtimeDebug = vi.fn();
  const scheduleReconnect = vi.fn();
  const options = {
    sessionId: 'session-1', sessionName: 'demo', channelId: 'channel-1',
    reason: 'closed', shouldReconnectNow: true,
    readSessionTerminalChannel: () => makeClosedChannel(),
    runtimeDebug, scheduleReconnect, updateSessionSync: vi.fn(), emitSessionStatus: vi.fn(),
  };
  await resolveMuxChannelClosedWithControlStatusRuntime({
    ...options, queryTargetSessions: async () => { throw new Error('timeout'); },
  });
  expect(runtimeDebug).toHaveBeenCalledWith('session.mux.channel-closed.control-status.unavailable', expect.anything());
  expect(scheduleReconnect).toHaveBeenCalledTimes(1);
  const failure = new Error('executor');
  scheduleReconnect.mockImplementationOnce(() => { throw failure; });
  await expect(resolveMuxChannelClosedWithControlStatusRuntime({
    ...options, queryTargetSessions: async () => ['demo'],
  })).rejects.toBe(failure);
  expect(scheduleReconnect).toHaveBeenCalledTimes(2);
});

it('retires a zombie CONNECTING socket after 1200ms on first foreground resume via watchdog', () => {
  vi.useFakeTimers();
  try {
    const socket = makeFailedSocket(WebSocket.CONNECTING);
    const submitTargetSocketFailure = vi.fn();
    const probeRuntime = createSessionTargetNetworkProbeRuntime({ probeTimeoutMs: 600, now: Date.now });

    notifyTargetNetworkSignalRuntime({
      signal: { source: 'foreground-resume', fingerprintChanged: false, networkGeneration: 1 },
      targetRuntimes: [{ key: 'target-zombie', sessionIds: ['s-1'], terminalTransport: socket }],
      targetNetworkProbeRuntime: probeRuntime,
      sendTargetProbe: vi.fn(),
      submitTargetSocketFailure,
      submitTargetNetworkProbeError: vi.fn(),
      runtimeDebug: vi.fn(),
    });

    expect(submitTargetSocketFailure).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1_199);
    expect(submitTargetSocketFailure).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(submitTargetSocketFailure).toHaveBeenCalledWith(
      'target-zombie',
      socket,
      'stale connecting transport on foreground resume',
      true,
      { immediate: true, resetAttempt: true },
    );
    probeRuntime.dispose();
  } finally {
    vi.useRealTimers();
  }
});
