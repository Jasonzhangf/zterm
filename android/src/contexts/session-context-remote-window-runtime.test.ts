import { describe, expect, it, vi } from 'vitest';
import {
  requestRemoteWindowTargetsRuntime,
  requestRemoteWindowStreamStartRuntime,
  resolveRemoteWindowCatalogTransport,
  resolveRemoteWindowStreamIceServers,
  sendRemoteWindowInputRuntime,
  closeRemoteWindowStreamRuntime,
  stopRemoteWindowStreamRuntime,
  updateRemoteWindowStreamQualityRuntime,
} from './session-context-remote-window-runtime';
import type {
  RemoteWindowStreamPurpose,
  RemoteWindowStreamTargetManifest,
  RemoteWindowVideoProfile,
} from '../lib/types';
import { buildRemoteWindowVideoProfile } from '../lib/remote-window-video-quality';
import { DEFAULT_BRIDGE_SETTINGS } from '../lib/bridge-settings';
import { createRemoteWindowMessageRuntime } from '../lib/remote-window-message-runtime';
import { createSessionInteractionRuntime } from './session-context-interaction-runtime';
import type { ClientDaemonConnection } from '../lib/client-daemon-connection';

const smoothVideoProfile = buildRemoteWindowVideoProfile('smooth');
const qualityVideoProfile = buildRemoteWindowVideoProfile('quality');

function makeSocket(readyState = 1) {
  return {
    readyState,
    send: vi.fn(),
    close: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  } as any;
}

function makeDaemonConnection(resourceOrFactory: any = makeSocket()) {
  const readResource = (sessionId: string) => (
    typeof resourceOrFactory === 'function'
      ? resourceOrFactory(sessionId)
      : {
          sessionId,
          socket: resourceOrFactory,
          terminalSocket: resourceOrFactory,
          targetKey: 'daemon=mac-studio',
          channel: null,
        }
  );
  const readOpenTargetSocket = vi.fn((sessionId: string, purpose: string) => {
    const resource = readResource(sessionId) || null;
    const ws = resource?.terminalSocket || null;
    if (ws && ws.readyState === 1) {
      return ws;
    }
    const socketState = !ws
      ? 'missing'
      : ws.readyState === 0
        ? 'connecting'
        : ws.readyState === 2
          ? 'closing'
          : ws.readyState === 3
            ? 'closed'
            : `unknown:${ws.readyState}`;
    throw new Error(`${purpose} requires an open daemon connection (socket=${socketState}, target=${resource?.targetKey || 'daemon=mac-studio'})`);
  });
  const readOpenSessionSocket = vi.fn((sessionId: string, purpose: string) => {
    const resource = readResource(sessionId) || null;
    const ws = resource?.socket || null;
    if (ws && ws.readyState === 1) {
      return ws;
    }
    throw new Error(`${purpose} requires an open daemon connection`);
  });
  return {
    readSessionResource: vi.fn(readResource),
    readSessionSocket: vi.fn((sessionId: string) => readResource(sessionId)?.socket || null),
    readSessionTargetSocket: vi.fn((sessionId: string) => readResource(sessionId)?.terminalSocket || null),
    readOpenTargetSocket,
    readOpenSessionSocket,
    sendSessionRaw: vi.fn(),
    sendSessionMessage: vi.fn(),
  } as unknown as ClientDaemonConnection & {
    readOpenTargetSocket: ReturnType<typeof vi.fn>;
    readOpenSessionSocket: ReturnType<typeof vi.fn>;
  };
}

function makeTarget(): RemoteWindowStreamTargetManifest {
  return {
    streamTargetId: 'pane-1',
    videoTarget: {
      kind: 'iterm2-pane',
      appBundleId: 'com.googlecode.iterm2',
      pid: 123,
      windowId: 'window-1',
      title: 'zterm pane',
      windowBoundsTopLeftPx: { x: 0, y: 80, width: 1000, height: 800 },
      cropRectTopLeftPx: { x: 0, y: 100, width: 1000, height: 400 },
    },
    inputTarget: {
      kind: 'tmux-pane',
      itermSessionId: 'iterm-1',
      tty: '/dev/ttys001',
      tmuxSession: 'zterm',
      tmuxWindowId: '@1',
      tmuxPaneId: '%2',
    },
    streamMode: 'view',
    focusPolicy: 'no-focus-steal',
    inputRoute: 'tmux-input',
    capture: {
      source: 'ScreenCaptureKit',
      coordinateSpace: 'macos-top-left-px',
      scale: 1,
      createdAt: '2026-07-19T00:00:00.000Z',
    },
  };
}

describe('session context remote window runtime', () => {
  const baseSession = {
    id: 'session-1',
    state: 'connected',
  } as any;

  it('reads clipboard text on the selected mux and rejects the old host after reconnect', async () => {
    const socket = makeSocket();
    let active = socket;
    const wire = createRemoteWindowMessageRuntime();
    const sendSocketPayload = vi.fn();
    const runtime = createSessionInteractionRuntime({
      refs: { stateRef: { current: { sessions: [baseSession] } }, imagePasteWaiterRuntimeRef: { current: {} },
        remoteWindowMessageRuntimeRef: { current: wire } },
      daemonConnection: makeDaemonConnection(() => ({ terminalSocket: active })), sendSocketPayload,
    } as unknown as Parameters<typeof createSessionInteractionRuntime>[0]);
    try {
      const result = runtime.requestRemoteClipboardText('session-1');
      const [sessionId, ws, data] = sendSocketPayload.mock.calls[0];
      expect(sessionId).toBe('session-1');
      expect(ws).toBe(socket);
      const mux = JSON.parse(data);
      expect(mux.type).toBe('mux-target-message');
      expect(mux.payload.message.type).toBe('remote-clipboard-get');
      active = makeSocket();
      wire.dispatch({ type: 'remote-clipboard-data', payload: {
        requestId: mux.payload.message.payload.requestId, signature: 'synthetic', text: 'previous',
      } }, socket);
      await expect(result).rejects.toThrow('主机连接已变化');
    } finally { wire.dispose(); }
  });

  it('keeps four independent owners on the same mux and confirms only the selected window', async () => {
    const targets = [11, 12, 13, 14].map(windowId => ({
      ...makeTarget(), streamTargetId: 'window-' + windowId,
      videoTarget: { ...makeTarget().videoTarget, kind: 'app-window' as const, windowId: String(windowId) },
      inputTarget: { kind: 'app-window' as const }, streamMode: 'interactive' as const, focusPolicy: 'bring-to-focus' as const,
    }));
    const socket = makeSocket();
    const sendSocketPayload = vi.fn();
    const wire = createRemoteWindowMessageRuntime();
    const startStream = vi.fn(async ({ startRemote, streamId }) => ({ streamId, started: await startRemote() }));
    const runtime = createSessionInteractionRuntime({
      refs: { stateRef: { current: { sessions: [baseSession] } }, imagePasteWaiterRuntimeRef: { current: {} },
        remoteWindowMessageRuntimeRef: { current: wire }, remoteWindowReceiverRuntimeRef: { current: { startStream } } },
      daemonConnection: makeDaemonConnection(socket), sendSocketPayload,
    } as unknown as Parameters<typeof createSessionInteractionRuntime>[0]);
    const starts = targets.map((target, i) => runtime.requestRemoteWindowStreamStart('session-1', target, 'stream-' + i, {
      purpose: 'focus', videoProfile: qualityVideoProfile, workspaceSlotId: 'book/' + i,
    }));
    await vi.waitFor(() => expect(sendSocketPayload).toHaveBeenCalledTimes(4));
    const sent = sendSocketPayload.mock.calls.map(call => JSON.parse(call[2]).payload.message.payload);
    expect(new Set(sent.map(item => item.clientInstanceId)).size).toBe(4);
    for (const payload of sent.reverse()) {
      expect(payload.selectedTargets).toBeUndefined();
      expect(payload.evictStreamId).toBeUndefined();
      expect(payload.mediaPlan).toBe('single-focus');
      expect(wire.dispatch({ type: 'remote-window-stream-offer-v2', payload: {
        ...payload, targetId: payload.target.streamTargetId,
      } }, socket)).toBe(true);
    }
    await Promise.all(starts);
    const ack = runtime.updateRemoteWindowFocus('session-1', 'stream-2', targets[2]!, 1, true);
    const request = JSON.parse(sendSocketPayload.mock.calls[4]![2]).payload.message;
    expect(request.type).toBe('remote-window-stream-update-focus');
    expect(wire.dispatch({ type: 'remote-window-stream-switched', payload: {
      requestId: request.payload.requestId, streamId: 'stream-2', targetId: 'window-13', targetPid: 123, targetWindowId: 13,
      switched: true, reason: 'ok_roi_focus',
    } }, socket)).toBe(true);
    await expect(ack).resolves.toBeUndefined();
  });

  it('sends one mux stream-start with all selected workspace windows on one receiver', async () => {
    const selectedTargets = [101, 102].map(pid => ({
      ...makeTarget(), streamTargetId: 'app-' + pid, workspaceAtlas: true, workspaceAtlasSlots: true, workspaceTransactions: true,
      videoTarget: { ...makeTarget().videoTarget, kind: 'app-window' as const, pid, windowId: String(pid + 1) },
      inputTarget: { kind: 'app-window' as const }, streamMode: 'interactive' as const,
    }));
    const sendSocketPayload = vi.fn();
    const wire = createRemoteWindowMessageRuntime({ setTimeoutFn: vi.fn(() => 1) as any, clearTimeoutFn: vi.fn() as any });
    const startStream = vi.fn(async ({ startRemote }) => {
      void startRemote();
      return { streamId: 'shared' };
    });
    const runtime = createSessionInteractionRuntime({
      refs: { stateRef: { current: { sessions: [baseSession] } }, imagePasteWaiterRuntimeRef: { current: {} },
        remoteWindowMessageRuntimeRef: { current: wire }, remoteWindowReceiverRuntimeRef: { current: { startStream } } },
      daemonConnection: makeDaemonConnection(makeSocket()), sendSocketPayload,
    } as unknown as Parameters<typeof createSessionInteractionRuntime>[0]);
    const prepared = vi.fn();
    await runtime.requestRemoteWindowStreamStart('session-1', selectedTargets[0]!, 'shared', {
      purpose: 'focus', videoProfile: qualityVideoProfile, selectedTargets, workspaceSlotId: 'book/atlas', workspaceAtlasSlots: [2, 4],
      workspacePreparation: prepared,
    });
    expect(startStream).toHaveBeenCalledOnce();
    expect(sendSocketPayload).toHaveBeenCalledOnce();
    expect(JSON.parse(sendSocketPayload.mock.calls[0][2])).toMatchObject({
      type: 'mux-target-message', payload: { message: { type: 'remote-window-stream-start-v2-request',
        payload: { target: selectedTargets[0], selectedTargets, workspaceAtlas: true, workspaceAtlasSlots: [2, 4], mediaPlan: 'single-focus', streamId: 'shared', workspaceAttemptId: 'shared' } } },
    });
    const start = JSON.parse(sendSocketPayload.mock.calls[0][2]).payload.message.payload;
    const pending = prepared.mock.calls[0][0].cancel();
    const cancellation = JSON.parse(sendSocketPayload.mock.calls[1][2]);
    expect(cancellation).toMatchObject({
      type: 'mux-target-message', payload: { message: { type: 'remote-window-stream-quality-request',
        payload: { workspaceAction: 'cancel', workspaceAttemptId: 'shared', workspaceRequestId: start.requestId } } },
    });
    wire.dispatch({ type: 'remote-window-stream-quality-result', payload: {
      ...cancellation.payload.message.payload, accepted: true, status: 'applied',
    } });
    await expect(pending).resolves.toBeUndefined();
  });

  it('reuses the daemon connection owner before requesting the target catalog', async () => {
    const ws = makeSocket();
    const daemonConnection = makeDaemonConnection(ws);
    const requestTargets = vi.fn(async () => ({
      requestId: 'rw-1',
      targets: [],
      errors: [],
    }));
    const sendSocketPayload = vi.fn();

    await expect(requestRemoteWindowTargetsRuntime({
      sessionId: ' session-1 ',
      sessions: [baseSession],
      daemonConnection,
      remoteWindowMessageRuntime: { requestTargets },
      sendSocketPayload,
    })).resolves.toMatchObject({ requestId: 'rw-1' });

    expect(daemonConnection.readOpenTargetSocket).toHaveBeenCalledWith('session-1', 'Remote window catalog');
    expect(requestTargets).toHaveBeenCalledWith('session-1', {
      ws,
      sendSocketPayload: expect.any(Function),
    });
  });

  it('allows target catalog over an open socket while session status is still connecting', async () => {
    const ws = makeSocket();
    const requestTargets = vi.fn(async () => ({
      requestId: 'rw-connecting',
      targets: [],
      errors: [],
    }));

    await expect(requestRemoteWindowTargetsRuntime({
      sessionId: 'session-1',
      sessions: [{ ...baseSession, state: 'connecting' }],
      daemonConnection: makeDaemonConnection(ws),
      remoteWindowMessageRuntime: { requestTargets },
      sendSocketPayload: vi.fn(),
    })).resolves.toMatchObject({ requestId: 'rw-connecting' });

    expect(requestTargets).toHaveBeenCalledTimes(1);
  });

  it('reads the daemon-owned snapshot on every request without a client projection cache', async () => {
    const ws = makeSocket();
    const requestTargets = vi.fn()
      .mockResolvedValueOnce({ requestId: 'rw-first', targets: [makeTarget()], errors: [] })
      .mockResolvedValueOnce({ requestId: 'rw-second', targets: [makeTarget()], errors: [] });

    await expect(requestRemoteWindowTargetsRuntime({
      sessionId: 'session-1',
      sessions: [{ ...baseSession, bridgeHost: '100.66.1.82', bridgePort: 3333 }],
      daemonConnection: makeDaemonConnection(ws),
      remoteWindowMessageRuntime: { requestTargets },
      sendSocketPayload: vi.fn(),
    })).resolves.toMatchObject({ requestId: 'rw-first' });

    await expect(requestRemoteWindowTargetsRuntime({
      sessionId: 'session-1',
      sessions: [{ ...baseSession, bridgeHost: '100.66.1.82', bridgePort: 3333 }],
      daemonConnection: makeDaemonConnection(ws),
      remoteWindowMessageRuntime: { requestTargets },
      sendSocketPayload: vi.fn(),
    })).resolves.toMatchObject({ requestId: 'rw-second' });

    expect(requestTargets).toHaveBeenCalledTimes(2);
    expect(requestTargets).toHaveBeenNthCalledWith(1, 'session-1', {
      ws,
      sendSocketPayload: expect.any(Function),
    });
    expect(requestTargets).toHaveBeenNthCalledWith(2, 'session-1', {
      ws,
      sendSocketPayload: expect.any(Function),
    });
  });

  it('reads the daemon snapshot across session switches on the same daemon', async () => {
    const ws = makeSocket();
    const requestTargets = vi.fn(async () => ({
      requestId: 'rw-daemon-wide',
      targets: [makeTarget()],
      errors: [],
    }));
    const daemon = {
      daemonHostId: 'mac-studio',
      bridgeHost: '100.66.1.82',
      bridgePort: 3333,
    };

    await requestRemoteWindowTargetsRuntime({
      sessionId: 'session-1',
      sessions: [{ ...baseSession, ...daemon }],
      daemonConnection: makeDaemonConnection(ws),
      remoteWindowMessageRuntime: { requestTargets },
      sendSocketPayload: vi.fn(),
    });

    await expect(requestRemoteWindowTargetsRuntime({
      sessionId: 'session-2',
      sessions: [{ ...baseSession, id: 'session-2', ...daemon }],
      daemonConnection: makeDaemonConnection(ws),
      remoteWindowMessageRuntime: { requestTargets },
      sendSocketPayload: vi.fn(),
    })).resolves.toMatchObject({ requestId: 'rw-daemon-wide' });

    expect(requestTargets).toHaveBeenCalledTimes(2);
  });

  it('does not hide a closed transport behind a previous snapshot', async () => {
    await requestRemoteWindowTargetsRuntime({
      sessionId: 'session-1',
      sessions: [{ ...baseSession, bridgeHost: '100.66.1.82', bridgePort: 3333 }],
      daemonConnection: makeDaemonConnection(),
      remoteWindowMessageRuntime: {
        requestTargets: vi.fn(async () => ({ requestId: 'rw-cached', targets: [makeTarget()], errors: [] })),
      },
      sendSocketPayload: vi.fn(),
    });

    await expect(requestRemoteWindowTargetsRuntime({
      sessionId: 'session-1',
      sessions: [{ ...baseSession, state: 'connecting', bridgeHost: '100.66.1.82', bridgePort: 3333 }],
      daemonConnection: makeDaemonConnection({ ...makeSocket(), readyState: 3 }),
      remoteWindowMessageRuntime: { requestTargets: vi.fn() },
      sendSocketPayload: vi.fn(),
    })).rejects.toThrow('Remote window catalog requires an open daemon connection (socket=closed');
  });

  it('reuses the physical target socket while the mux channel is opening', async () => {
    let readAttempts = 0;
    const ws = makeSocket();
    const terminalSocket = makeSocket();
    let channelState: 'opening' | 'open' = 'opening';
    const daemonConnection = makeDaemonConnection((sessionId: string) => {
      readAttempts += 1;
      return {
        sessionId,
        socket: readAttempts >= 3 ? ws : null,
        terminalSocket,
        targetKey: 'daemon=mac-studio',
        channel: {
          channelId: 'channel:session-1',
          sessionId: 'session-1',
          sessionName: 'tmux-1',
          targetKey: 'daemon=mac-studio',
          state: channelState,
          bodySubscribed: true,
          openedAt: 1,
          closedAt: null,
        },
      };
    });
    const requestTargets = vi.fn(async () => ({
      requestId: 'rw-wait-success',
      targets: [],
      errors: [],
    }));
    let now = 1_000;
    const sleep = vi.fn(async () => {
      now += 60;
      if (readAttempts >= 2) {
        channelState = 'open';
      }
    });

    await expect(requestRemoteWindowTargetsRuntime({
      sessionId: 'session-1',
      sessions: [{ ...baseSession, state: 'connecting', bridgeHost: '100.66.1.82', bridgePort: 3333 }],
      daemonConnection,
      remoteWindowMessageRuntime: { requestTargets },
      sendSocketPayload: vi.fn(),
      now: () => now,
      sleep,
      catalogOpenTimeoutMs: 2_000,
      catalogOpenPollIntervalMs: 50,
    })).resolves.toMatchObject({ requestId: 'rw-wait-success' });

    expect(readAttempts).toBe(2);
    expect(sleep).not.toHaveBeenCalled();
    expect(requestTargets).toHaveBeenCalledTimes(1);
    expect(requestTargets).toHaveBeenCalledWith('session-1', {
      ws: terminalSocket,
      sendSocketPayload: expect.any(Function),
    });
  });

  it('keeps waiting while the physical target socket is connecting', async () => {
    let reads = 0;
    const connectingSocket = makeSocket(0);
    const targetSocket = makeSocket(1);
    const daemonConnection = makeDaemonConnection((sessionId: string) => {
      reads += 1;
      return {
        sessionId,
        socket: null,
        terminalSocket: reads >= 3 ? targetSocket : connectingSocket,
        targetKey: 'daemon=mac-studio',
        channel: null,
      };
    });
    const requestTargets = vi.fn(async () => ({ requestId: 'rw-delayed-socket', targets: [], errors: [] }));
    let now = 1_000;
    const sleep = vi.fn(async () => { now += 50; });

    await expect(requestRemoteWindowTargetsRuntime({
      sessionId: 'session-1',
      sessions: [{ ...baseSession, state: 'connecting', bridgeHost: '100.66.1.82', bridgePort: 3333 }],
      daemonConnection,
      remoteWindowMessageRuntime: { requestTargets },
      sendSocketPayload: vi.fn(),
      now: () => now,
      sleep,
      catalogOpenTimeoutMs: 2_000,
      catalogOpenPollIntervalMs: 50,
    })).resolves.toMatchObject({ requestId: 'rw-delayed-socket' });

    expect(reads).toBe(4);
    expect(sleep).toHaveBeenCalled();
    expect(requestTargets).toHaveBeenCalledWith('session-1', expect.objectContaining({ ws: targetSocket }));
  });

  it('sends the catalog request over an already-open target mux socket while the channel is opening', async () => {
    const targetSocket = makeSocket();
    const daemonConnection = makeDaemonConnection((sessionId: string) => ({
      sessionId,
      socket: null,
      terminalSocket: targetSocket,
      targetKey: 'daemon=mac-studio',
      channel: {
        channelId: 'channel:session-1',
        sessionId: 'session-1',
        sessionName: 'tmux-1',
        targetKey: 'daemon=mac-studio',
        state: 'opening',
        bodySubscribed: true,
        openedAt: 1,
        closedAt: null,
      },
    }));
    const requestTargets = vi.fn(async () => ({
      requestId: 'rw-target-open',
      targets: [],
      errors: [],
    }));
    const sleep = vi.fn(async () => undefined);

    await expect(requestRemoteWindowTargetsRuntime({
      sessionId: 'session-1',
      sessions: [{ ...baseSession, state: 'connecting', bridgeHost: '100.66.1.82', bridgePort: 3333 }],
      daemonConnection,
      remoteWindowMessageRuntime: { requestTargets },
      sendSocketPayload: vi.fn(),
      now: () => 1_000,
      sleep,
    })).resolves.toMatchObject({ requestId: 'rw-target-open' });

    expect(sleep).not.toHaveBeenCalled();
    expect(requestTargets).toHaveBeenCalledWith('session-1', {
      ws: targetSocket,
      sendSocketPayload: expect.any(Function),
    });
  });

  it('reuses the physical target socket when the channel is opening and the effective socket is missing', async () => {
    const terminalSocket = makeSocket();
    const daemonConnection = makeDaemonConnection((sessionId: string) => ({
      sessionId,
      socket: null,
      terminalSocket,
      targetKey: 'daemon=mac-studio',
      channel: {
        channelId: 'channel:session-1',
        sessionId: 'session-1',
        sessionName: 'tmux-1',
        targetKey: 'daemon=mac-studio',
        state: 'opening',
        bodySubscribed: true,
        openedAt: 1,
        closedAt: null,
      },
    }));
    const requestTargets = vi.fn(async () => ({
      requestId: 'rw-opening-target',
      targets: [],
      errors: [],
    }));

    await expect(requestRemoteWindowTargetsRuntime({
      sessionId: 'session-1',
      sessions: [{ ...baseSession, state: 'connecting', bridgeHost: '100.66.1.82', bridgePort: 3333 }],
      daemonConnection,
      remoteWindowMessageRuntime: { requestTargets },
      sendSocketPayload: vi.fn(),
    })).resolves.toMatchObject({ requestId: 'rw-opening-target' });

    expect(requestTargets).toHaveBeenCalledWith('session-1', {
      ws: terminalSocket,
      sendSocketPayload: expect.any(Function),
    });
  });

  it('uses an open physical target socket immediately even when the TUI channel is closed', async () => {
    const targetSocket = makeSocket();
    const daemonConnection = makeDaemonConnection((sessionId: string) => ({
      sessionId,
      socket: null,
      terminalSocket: targetSocket,
      targetKey: 'daemon=mac-studio',
      channel: {
        channelId: 'channel:session-1',
        sessionId: 'session-1',
        sessionName: 'tmux-1',
        targetKey: 'daemon=mac-studio',
        state: 'closed',
        bodySubscribed: false,
        openedAt: 1,
        closedAt: 2,
      },
    }));
    const requestTargets = vi.fn(async () => ({
      requestId: 'rw-decoupled',
      targets: [],
      errors: [],
    }));
    const sleep = vi.fn(async () => undefined);

    await expect(requestRemoteWindowTargetsRuntime({
      sessionId: 'session-1',
      sessions: [baseSession],
      daemonConnection,
      remoteWindowMessageRuntime: { requestTargets },
      sendSocketPayload: vi.fn(),
      now: () => 1_000,
      sleep,
      catalogOpenTimeoutMs: 100,
      catalogOpenPollIntervalMs: 50,
    })).resolves.toMatchObject({ requestId: 'rw-decoupled' });

    expect(sleep).not.toHaveBeenCalled();
    expect(requestTargets).toHaveBeenCalledWith('session-1', {
      ws: targetSocket,
      sendSocketPayload: expect.any(Function),
    });
  });

  it('rejects a connecting physical target socket once the catalog wait timeout expires', async () => {
    const connectingSocket = makeSocket(0);
    const daemonConnection = makeDaemonConnection((sessionId: string) => ({
      sessionId,
      socket: null,
      terminalSocket: connectingSocket,
      targetKey: 'daemon=mac-studio',
      channel: null,
    }));
    const requestTargets = vi.fn();
    let now = 1_000;
    const sleep = vi.fn(async () => {
      now += 60;
    });

    await expect(requestRemoteWindowTargetsRuntime({
      sessionId: 'session-1',
      sessions: [baseSession],
      daemonConnection,
      remoteWindowMessageRuntime: { requestTargets },
      sendSocketPayload: vi.fn(),
      now: () => now,
      sleep,
      catalogOpenTimeoutMs: 100,
      catalogOpenPollIntervalMs: 50,
    })).rejects.toThrow(
      'Remote window catalog requires an open daemon connection (socket=connecting, target=daemon=mac-studio)',
    );

    expect(sleep).toHaveBeenCalled();
    expect(requestTargets).not.toHaveBeenCalled();
  });

  it('rejects a missing session id before touching transport state', async () => {
    const daemonConnection = makeDaemonConnection();
    const requestTargets = vi.fn();

    await expect(requestRemoteWindowTargetsRuntime({
      sessionId: '   ',
      sessions: [baseSession],
      daemonConnection,
      remoteWindowMessageRuntime: { requestTargets },
      sendSocketPayload: vi.fn(),
    })).rejects.toThrow('No target session for remote window catalog');

    expect(daemonConnection.readOpenTargetSocket).not.toHaveBeenCalled();
    expect(requestTargets).not.toHaveBeenCalled();
  });

  it('rejects catalog requests through daemon connection when no socket is open', () => {
    expect(() => resolveRemoteWindowCatalogTransport({
      sessionId: 'session-1',
      sessions: [{ ...baseSession, state: 'connecting' }],
      daemonConnection: makeDaemonConnection({ ...makeSocket(), readyState: 3 }),
    })).toThrow('Remote window catalog requires an open daemon connection (socket=closed');
  });

  it('starts a receiver-backed stream over the existing open session transport', async () => {
    const ws = makeSocket();
    const target = makeTarget();
    const sendSocketPayload = vi.fn();
    const requestStreamStart = vi.fn(async () => ({
      requestId: 'rw-start-1',
      streamId: 'stream-1',
      targetId: 'pane-1',
      mediaPlan: 'single-focus' as const,
      mediaPlanVersion: 1 as const,
      answer: { type: 'answer' as const, sdp: 'answer-sdp' },
      capture: {
        source: 'ScreenCaptureKit' as const,
        frameWidth: 640,
        frameHeight: 360,
        frameRate: 5,
        targetKind: 'iterm2-pane' as const,
      },
      transport: { kind: 'webrtc-video' as const },
    }));
    const sendStreamIceCandidate = vi.fn();
    const startStream = vi.fn(async (receiverOptions: {
      sendIceCandidate: (candidate: { candidate: string }) => void;
      startRemote: (offer: { type: 'offer'; sdp: string }) => Promise<any>;
    }) => {
      receiverOptions.sendIceCandidate({ candidate: 'candidate:local' });
      const started = await receiverOptions.startRemote({ type: 'offer', sdp: 'offer-sdp' });
      return {
        streamId: 'stream-1',
        mediaStream: { id: 'media-stream-1' } as MediaStream,
        bindings: [],
        commitDecodedFrame: () => false,
        replaceLaneBinding: async () => false,
        started,
      };
    });

    await expect(requestRemoteWindowStreamStartRuntime({
      sessionId: ' session-1 ',
      streamId: 'stream-1',
      purpose: 'focus',
      workspaceSlotId: 'workspace-a/pane-left/content-1',
      evictStreamId: 'evict-old-stream',
      target,
      videoProfile: qualityVideoProfile,
      sessions: [baseSession],
      daemonConnection: makeDaemonConnection(ws),
      remoteWindowMessageRuntime: {
        requestTargets: vi.fn(),
        requestStreamStart,
        sendStreamAnswerV2: vi.fn(),
        requestStreamClose: vi.fn(),
        sendStreamQuality: vi.fn(),
    sendStreamUpdateFocus: vi.fn(),
        sendStreamIceCandidate,
        stopStream: vi.fn(),
        sendInputEvent: vi.fn(),
      },
      remoteWindowReceiverRuntime: {
        startStream,
        stopStream: vi.fn(),
      },
      sendSocketPayload,
    })).resolves.toMatchObject({
      streamId: 'stream-1',
      mediaStream: { id: 'media-stream-1' },
      started: { targetId: 'pane-1' },
    });

    expect(startStream).toHaveBeenCalledWith(expect.objectContaining({
      streamId: 'stream-1',
      purpose: 'focus',
      target,
      sendIceCandidate: expect.any(Function),
      startRemote: expect.any(Function),
    }));
    expect(sendStreamIceCandidate).toHaveBeenCalledWith('session-1', {
      ws,
      streamId: 'stream-1',
      purpose: 'focus',
      candidate: { candidate: 'candidate:local' },
      sendSocketPayload: expect.any(Function),
    });
    expect(requestStreamStart).toHaveBeenCalledWith('session-1', {
      ws,
      streamId: 'stream-1',
      clientInstanceId: 'android-session-1-focus-workspace-a/pane-left/content-1',
      purpose: 'focus',
      mediaPlan: 'single-focus' as const,
      mediaPlanVersion: 2 as const,
      target,
      iceServers: undefined,
      iceTransportPolicy: 'all',
      videoProfile: qualityVideoProfile,
      evictStreamId: 'evict-old-stream',
      sendSocketPayload: expect.any(Function),
    });
  });

  it('can start a low-rate preview stream before a high-quality focus stream on one daemon transport', async () => {
    const ws = makeSocket();
    const target = makeTarget();
    const sendSocketPayload = vi.fn();
    const requestStreamStart = vi.fn(async (_sessionId: string, options: {
      streamId: string;
      purpose?: RemoteWindowStreamPurpose;
      mediaPlan: 'single-focus' | 'overview-plus-focus';
      mediaPlanVersion: 1,
      videoProfile: RemoteWindowVideoProfile;
    }) => ({
      requestId: `rw-start-${options.streamId}`,
      streamId: options.streamId,
      purpose: options.purpose,
      targetId: 'pane-1',
      mediaPlan: 'single-focus' as const,
      mediaPlanVersion: 1 as const,
      answer: { type: 'answer' as const, sdp: `answer-${options.streamId}` },
      capture: {
        source: 'ScreenCaptureKit' as const,
        frameWidth: 640,
        frameHeight: 360,
        frameRate: 30,
        targetKind: 'iterm2-pane' as const,
      },
      transport: { kind: 'webrtc-video' as const },
    }));
    const startStream = vi.fn(async (receiverOptions: {
      streamId: string;
      purpose?: 'preview' | 'focus';
      startRemote: (offer: { type: 'offer'; sdp: string }) => Promise<any>;
    }) => {
      const started = await receiverOptions.startRemote({ type: 'offer', sdp: `offer-${receiverOptions.streamId}` });
      return {
        streamId: receiverOptions.streamId,
        purpose: receiverOptions.purpose,
        mediaStream: { id: `media-${receiverOptions.streamId}` } as MediaStream,
        bindings: [],
        commitDecodedFrame: () => false,
        replaceLaneBinding: async () => false,
        started,
      };
    });
    const remoteWindowMessageRuntime = {
      requestTargets: vi.fn(),
      requestStreamStart,
      requestStreamClose: vi.fn(),
      sendStreamQuality: vi.fn(),
      sendStreamUpdateFocus: vi.fn(),
      sendStreamIceCandidate: vi.fn(),
      stopStream: vi.fn(),
      sendInputEvent: vi.fn(),
    };
    const remoteWindowReceiverRuntime = {
      startStream,
      stopStream: vi.fn(),
    };

    await requestRemoteWindowStreamStartRuntime({
      sessionId: 'session-1',
      streamId: 'canvas-stream',
      purpose: 'preview',
      target,
      videoProfile: smoothVideoProfile,
      sessions: [baseSession],
      daemonConnection: makeDaemonConnection(ws),
      remoteWindowMessageRuntime,
      remoteWindowReceiverRuntime,
      sendSocketPayload,
    });
    await requestRemoteWindowStreamStartRuntime({
      sessionId: 'session-1',
      streamId: 'focus-stream',
      purpose: 'focus',
      target,
      videoProfile: qualityVideoProfile,
      sessions: [baseSession],
      daemonConnection: makeDaemonConnection(ws),
      remoteWindowMessageRuntime,
      remoteWindowReceiverRuntime,
      sendSocketPayload,
    });

    expect(startStream.mock.calls.map(([options]) => ({
      streamId: options.streamId,
      purpose: options.purpose,
    }))).toEqual([
      { streamId: 'canvas-stream', purpose: 'preview' },
      { streamId: 'focus-stream', purpose: 'focus' },
    ]);
    expect(requestStreamStart.mock.calls.map(([, options]) => ({
      streamId: options.streamId,
      purpose: options.purpose,
      mediaPlan: options.mediaPlan,
      bitrate: options.videoProfile.maxBitrateBps,
    }))).toEqual([
      { streamId: 'canvas-stream', purpose: 'preview', mediaPlan: 'single-focus' as const, bitrate: 3_000_000 },
      { streamId: 'focus-stream', purpose: 'focus', mediaPlan: 'single-focus' as const, bitrate: 8_000_000 },
    ]);
  });

  it('inherits Relay TURN ice servers from the active session traversal route for remote video', async () => {
    const ws = {
      ...makeSocket(),
      getDiagnostics: () => ({
        mode: 'auto',
        stage: 'open',
        resolvedPath: 'rtc-relay',
        resolvedEndpoint: 'relay:mac-studio',
        attempts: [],
      }),
    };
    const target = makeTarget();
    const sendSocketPayload = vi.fn();
    const bridgeSettings = {
      ...DEFAULT_BRIDGE_SETTINGS,
      traversalRelay: {
        relayBaseUrl: 'https://relay.codewhisper.cc:18443/relay',
        accessToken: 'relay-access',
        userId: 'user-1',
        username: 'jason',
        deviceId: 'device-1',
        deviceName: 'phone',
        platform: 'android',
        wsDevicesUrl: 'wss://relay.codewhisper.cc:18443/relay/ws/devices',
        wsHostUrl: 'wss://relay.codewhisper.cc:18443/relay/ws/host',
        wsClientUrl: 'wss://relay.codewhisper.cc:18443/relay/ws/client',
        turnUrl: 'turn:relay.codewhisper.cc:3479?transport=udp',
        turnUsername: 'turn-user',
        turnCredential: 'turn-credential',
        updatedAt: 1,
      },
    };
    const session = {
      ...baseSession,
      bridgeHost: '100.66.1.82',
      bridgePort: 3333,
      authToken: 'daemon-token',
      daemonHostId: 'mac-studio',
      resolvedPath: 'rtc-relay',
    };
    const requestStreamStart = vi.fn(async () => ({
      requestId: 'rw-start-1',
      streamId: 'stream-1',
      targetId: 'pane-1',
      mediaPlan: 'single-focus' as const,
      mediaPlanVersion: 1 as const,
      answer: { type: 'answer' as const, sdp: 'answer-sdp' },
      capture: {
        source: 'ScreenCaptureKit' as const,
        frameWidth: 640,
        frameHeight: 360,
        frameRate: 5,
        targetKind: 'iterm2-pane' as const,
      },
      transport: { kind: 'webrtc-video' as const },
    }));
    const startStream = vi.fn(async (receiverOptions: {
      iceServers?: RTCIceServer[];
      startRemote: (offer: { type: 'offer'; sdp: string }) => Promise<any>;
    }) => {
      const started = await receiverOptions.startRemote({ type: 'offer', sdp: 'offer-sdp' });
      return {
        streamId: 'stream-1',
        mediaStream: { id: 'media-stream-1' } as MediaStream,
        bindings: [],
        commitDecodedFrame: () => false,
        replaceLaneBinding: async () => false,
        started,
      };
    });

    // Control plane on rtc-relay must NEVER force video media ICE into relay-only in auto mode.
    expect(resolveRemoteWindowStreamIceServers({
      session,
      ws,
      bridgeSettings,
    })).toContainEqual({
      urls: 'turn:relay.codewhisper.cc:3479?transport=udp',
      username: 'turn-user',
      credential: 'turn-credential',
    });
    expect(resolveRemoteWindowStreamIceServers({
      session,
      ws,
      bridgeSettings,
      iceTransportPolicy: 'relay',
    })).toEqual([{
      urls: 'turn:relay.codewhisper.cc:3479?transport=udp',
      username: 'turn-user',
      credential: 'turn-credential',
    }]);
    expect(resolveRemoteWindowStreamIceServers({
      session: { ...session, daemonHostId: undefined, resolvedPath: 'lan' },
      bridgeSettings,
      iceTransportPolicy: 'all',
    })).toContainEqual({
      urls: 'turn:relay.codewhisper.cc:3479?transport=udp',
      username: 'turn-user',
      credential: 'turn-credential',
    });
    for (const resolvedPath of ['tailscale', 'lan', 'rtc-direct', undefined] as const) {
      const resolvedServers = resolveRemoteWindowStreamIceServers({
        session: { ...session, daemonHostId: undefined, resolvedPath },
        bridgeSettings,
      });
      expect(resolvedServers).toBeDefined();
      expect(resolvedServers).toContainEqual({
        urls: 'turn:relay.codewhisper.cc:3479?transport=udp',
        username: 'turn-user',
        credential: 'turn-credential',
      });
    }
    expect(resolveRemoteWindowStreamIceServers({
      session: { ...session, daemonHostId: undefined, resolvedPath: 'tailscale' },
      bridgeSettings,
      iceTransportPolicy: 'relay',
    })).toEqual([{
      urls: 'turn:relay.codewhisper.cc:3479?transport=udp',
      username: 'turn-user',
      credential: 'turn-credential',
    }]);
    expect(resolveRemoteWindowStreamIceServers({
      session: { ...session, daemonHostId: undefined, resolvedPath: 'tailscale' },
      bridgeSettings: undefined,
    })).toBeUndefined();

    await requestRemoteWindowStreamStartRuntime({
      sessionId: 'session-1',
      streamId: 'stream-1',
      target,
      videoProfile: smoothVideoProfile,
      bridgeSettings,
      sessions: [session],
      daemonConnection: makeDaemonConnection(ws),
      remoteWindowMessageRuntime: {
        requestTargets: vi.fn(),
        requestStreamStart,
        requestStreamClose: vi.fn(),
        sendStreamQuality: vi.fn(),
        sendStreamUpdateFocus: vi.fn(),
        sendStreamIceCandidate: vi.fn(),
        stopStream: vi.fn(),
        sendInputEvent: vi.fn(),
      },
      remoteWindowReceiverRuntime: {
        startStream,
        stopStream: vi.fn(),
      },
      sendSocketPayload,
    });

    const expectedIceServers = [{
      urls: 'turn:relay.codewhisper.cc:3479?transport=udp',
      username: 'turn-user',
      credential: 'turn-credential',
    }];
    expect(startStream).toHaveBeenCalledWith(expect.objectContaining({
      iceTransportPolicy: 'all',
      iceServers: expect.arrayContaining(expectedIceServers),
    }));
    expect(requestStreamStart).toHaveBeenCalledWith('session-1', expect.objectContaining({
      iceTransportPolicy: 'all',
      iceServers: expect.arrayContaining(expectedIceServers),
    }));
  });

  it('rejects stream start without an open transport and does not create a receiver stream', async () => {
    const startStream = vi.fn();

    await expect(requestRemoteWindowStreamStartRuntime({
      sessionId: 'session-1',
      streamId: 'stream-1',
      target: makeTarget(),
      videoProfile: smoothVideoProfile,
      sessions: [{ ...baseSession, state: 'connecting' }],
      daemonConnection: makeDaemonConnection({ ...makeSocket(), readyState: 3 }),
      remoteWindowMessageRuntime: {
        requestTargets: vi.fn(),
        requestStreamStart: vi.fn(),
        requestStreamClose: vi.fn(),
        sendStreamQuality: vi.fn(),
        sendStreamUpdateFocus: vi.fn(),
        sendStreamIceCandidate: vi.fn(),
        stopStream: vi.fn(),
        sendInputEvent: vi.fn(),
      },
      remoteWindowReceiverRuntime: {
        startStream,
        stopStream: vi.fn(),
      },
      sendSocketPayload: vi.fn(),
    })).rejects.toThrow('Remote window stream requires an open daemon connection (socket=closed');

    expect(startStream).not.toHaveBeenCalled();
  });

  it('refuses relay-only video before starting any peer when TURN is absent', async () => {
    const startStream = vi.fn();
    const requestStreamStart = vi.fn();
    await expect(requestRemoteWindowStreamStartRuntime({
      sessionId: 'session-1',
      streamId: 'stream-1',
      target: makeTarget(),
      videoProfile: smoothVideoProfile,
      iceTransportPolicy: 'relay',
      iceServers: [{ urls: 'stun:stun.example.test:3478' }],
      sessions: [baseSession],
      daemonConnection: makeDaemonConnection(makeSocket()),
      remoteWindowMessageRuntime: {
        requestTargets: vi.fn(),
        requestStreamStart,
        requestStreamClose: vi.fn(),
        sendStreamQuality: vi.fn(),
        sendStreamUpdateFocus: vi.fn(),
        sendStreamIceCandidate: vi.fn(),
        stopStream: vi.fn(),
        sendInputEvent: vi.fn(),
      },
      remoteWindowReceiverRuntime: { startStream, stopStream: vi.fn() },
      sendSocketPayload: vi.fn(),
    })).rejects.toThrow('仅中继串流需要配置 TURN 服务器');
    expect(startStream).not.toHaveBeenCalled();
    expect(requestStreamStart).not.toHaveBeenCalled();
  });

  it('stops the local receiver before sending daemon stop over the stream transport', async () => {
    const ws = makeSocket();
    const stopReceiver = vi.fn(() => true);
    const stopMessage = vi.fn(async () => ({
      requestId: 'rw-stop-1',
      streamId: 'stream-1',
      phase: 'stopped' as const,
    }));
    const sendSocketPayload = vi.fn();

    const outcome = await stopRemoteWindowStreamRuntime({
      sessionId: 'session-1',
      streamId: 'stream-1',
      sessions: [baseSession],
      daemonConnection: makeDaemonConnection(ws),
      remoteWindowMessageRuntime: {
        requestTargets: vi.fn(),
        requestStreamStart: vi.fn(),
        requestStreamClose: vi.fn(),
        sendStreamQuality: vi.fn(),
        sendStreamUpdateFocus: vi.fn(),
        sendStreamIceCandidate: vi.fn(),
        stopStream: stopMessage,
        sendInputEvent: vi.fn(),
      },
      remoteWindowReceiverRuntime: {
        startStream: vi.fn(),
        stopStream: stopReceiver,
      },
      sendSocketPayload,
    });

    expect(outcome.localStopped).toBe(true);
    // A legacy daemon that reports no cleanup is an explicit `unverified`, never a manufactured `released`.
    expect(outcome.cleanup).toEqual({
      status: 'unverified',
      remainingResources: [],
      errors: [{
        code: 'remote_window_cleanup_unreported',
        message: 'Daemon did not report remote resource cleanup for this stream',
      }],
    });

    expect(stopReceiver).toHaveBeenCalledWith('stream-1');
    expect(stopMessage).toHaveBeenCalledWith('session-1', {
      ws,
      streamId: 'stream-1',
      sendSocketPayload: expect.any(Function),
    });
  });

  it('rejects stop when daemon stop acknowledgement fails', async () => {
    const ws = makeSocket();
    const stopReceiver = vi.fn(() => true);
    const stopMessage = vi.fn(async () => {
      throw new Error('daemon stop failed');
    });

    await expect(stopRemoteWindowStreamRuntime({
      sessionId: 'session-1',
      streamId: 'stream-1',
      sessions: [baseSession],
      daemonConnection: makeDaemonConnection(ws),
      remoteWindowMessageRuntime: {
        requestTargets: vi.fn(),
        requestStreamStart: vi.fn(),
        requestStreamClose: vi.fn(),
        sendStreamQuality: vi.fn(),
        sendStreamUpdateFocus: vi.fn(),
        sendStreamIceCandidate: vi.fn(),
        stopStream: stopMessage,
        sendInputEvent: vi.fn(),
      },
      remoteWindowReceiverRuntime: {
        startStream: vi.fn(),
        stopStream: stopReceiver,
      },
      sendSocketPayload: vi.fn(),
    })).rejects.toThrow('daemon stop failed');

    // Local receiver teardown always runs, even when the daemon stop acknowledgement fails.
    expect(stopReceiver).toHaveBeenCalledWith('stream-1');
  });

  it('sends acknowledged stream quality updates over the existing stream transport', async () => {
    const ws = makeSocket();
    const sendStreamQuality = vi.fn(async () => ({
      requestId: 'quality-1',
      streamId: 'stream-1',
      streamGroupId: 'stream-1',
      mediaPlan: 'single-focus' as const,
      mediaPlanVersion: 1 as const,
      revision: 1,
      targetId: 'target-1',
      status: 'applied' as const,
      requestedVideoProfile: qualityVideoProfile,
      appliedVideoProfile: qualityVideoProfile,
    }));
    const sendSocketPayload = vi.fn();

    await updateRemoteWindowStreamQualityRuntime({
      sessionId: ' session-1 ',
      payload: {
        streamId: 'stream-1',
        streamGroupId: 'stream-1',
        mediaPlan: 'single-focus' as const,
        mediaPlanVersion: 1 as const,
        revision: 1,
        targetId: 'target-1',
        videoProfile: qualityVideoProfile,
      },
      sessions: [baseSession],
      daemonConnection: makeDaemonConnection(ws),
      remoteWindowMessageRuntime: {
        requestTargets: vi.fn(),
        requestStreamStart: vi.fn(),
        requestStreamClose: vi.fn(),
        sendStreamQuality,
        sendStreamUpdateFocus: vi.fn(),
        sendStreamIceCandidate: vi.fn(),
        stopStream: vi.fn(),
        sendInputEvent: vi.fn(),
      },
      sendSocketPayload,
    });

    expect(sendStreamQuality).toHaveBeenCalledWith('session-1', {
      ws,
      payload: {
        streamId: 'stream-1',
        streamGroupId: 'stream-1',
        mediaPlan: 'single-focus' as const,
        mediaPlanVersion: 1 as const,
        revision: 1,
        targetId: 'target-1',
        videoProfile: qualityVideoProfile,
      },
      sendSocketPayload: expect.any(Function),
    });
  });

  it('sends remote-window input over the existing stream transport', () => {
    const ws = makeSocket();
    const sendInputEvent = vi.fn();
    const sendSocketPayload = vi.fn();

    sendRemoteWindowInputRuntime({
      sessionId: ' session-1 ',
      payload: {
        streamId: 'stream-1',
        targetId: 'target-1',
        event: {
          kind: 'pointer',
          phase: 'down',
          pointerId: 1,
          button: 'left',
          buttons: 1,
          x: 100,
          y: 120,
          normalizedX: 0.5,
          normalizedY: 0.6,
        },
      },
      sessions: [baseSession],
      daemonConnection: makeDaemonConnection(ws),
      remoteWindowMessageRuntime: {
        requestTargets: vi.fn(),
        requestStreamStart: vi.fn(),
        requestStreamClose: vi.fn(),
        sendStreamQuality: vi.fn(),
        sendStreamUpdateFocus: vi.fn(),
        sendStreamIceCandidate: vi.fn(),
        stopStream: vi.fn(),
        sendInputEvent,
      },
      sendSocketPayload,
    });

    expect(sendInputEvent).toHaveBeenCalledWith('session-1', {
      ws,
      payload: {
        streamId: 'stream-1',
        targetId: 'target-1',
        event: expect.objectContaining({
          kind: 'pointer',
          x: 100,
        }),
      },
      sendSocketPayload: expect.any(Function),
    });
    const wrappedSender = sendInputEvent.mock.calls[0][1].sendSocketPayload;
    wrappedSender('session-1', ws, JSON.stringify({ type: 'remote-window-input', payload: { streamId: 'stream-1' } }));
    expect(sendSocketPayload).toHaveBeenCalledWith(
      'session-1',
      ws,
      JSON.stringify({
        type: 'mux-target-message',
        payload: { message: { type: 'remote-window-input', payload: { streamId: 'stream-1' } } },
      }),
    );
  });

  it('forwards remote-window input over DataChannel fast path when receiver runtime exposes sendStreamInput', () => {
    const ws = makeSocket();
    const sendInputEvent = vi.fn();
    const sendStreamInput = vi.fn(() => true);
    const sendSocketPayload = vi.fn();

    sendRemoteWindowInputRuntime({
      sessionId: 'session-1',
      payload: {
        streamId: 'stream-1',
        targetId: 'target-1',
        event: { kind: 'key', phase: 'down', key: '你好', code: '', text: '你好' },
      },
      sessions: [baseSession],
      daemonConnection: makeDaemonConnection(ws),
      remoteWindowMessageRuntime: {
        requestTargets: vi.fn(),
        requestStreamStart: vi.fn(),
        requestStreamClose: vi.fn(),
        sendStreamQuality: vi.fn(),
        sendStreamUpdateFocus: vi.fn(),
        sendStreamIceCandidate: vi.fn(),
        stopStream: vi.fn(),
        sendInputEvent,
      },
      remoteWindowReceiverRuntime: {
        startStream: vi.fn(),
        stopStream: vi.fn(() => true),
        sendStreamInput,
      },
      sendSocketPayload,
    });

    const dcSender = sendInputEvent.mock.calls[0][1].sendDataChannelInput;
    expect(typeof dcSender).toBe('function');
    const envelope = { type: 'remote-window-input', control: { sequence: 's1' }, payload: { streamId: 'stream-1' } };
    expect(dcSender('stream-1', envelope, 'reliable')).toBe(true);
    expect(sendStreamInput).toHaveBeenCalledWith('stream-1', envelope, 'reliable');
  });

  it('records remote-window input on receiver runtime to arm input-no-frame stall detection even on fallback path', () => {
    const ws = makeSocket();
    const recordInput = vi.fn(() => true);
    const sendInputEvent = vi.fn(() => 'req-1');

    sendRemoteWindowInputRuntime({
      sessionId: 'session-1',
      payload: {
        streamId: 'stream-1',
        targetId: 'target-1',
        event: { kind: 'key', phase: 'down', key: 'a', code: 'KeyA', text: 'a' },
      },
      sessions: [baseSession],
      daemonConnection: makeDaemonConnection(ws),
      remoteWindowMessageRuntime: {
        requestTargets: vi.fn(),
        requestStreamStart: vi.fn(),
        requestStreamClose: vi.fn(),
        sendStreamQuality: vi.fn(),
        sendStreamUpdateFocus: vi.fn(),
        sendStreamIceCandidate: vi.fn(),
        stopStream: vi.fn(),
        sendInputEvent,
      },
      remoteWindowReceiverRuntime: {
        startStream: vi.fn(),
        stopStream: vi.fn(() => true),
        recordInput,
      },
      sendSocketPayload: vi.fn(),
    });

    expect(recordInput).toHaveBeenCalledWith('stream-1');
    expect(sendInputEvent).toHaveBeenCalledTimes(1);
  });

  it('rejects remote-window input without an open stream transport', () => {
    expect(() => sendRemoteWindowInputRuntime({
      sessionId: 'session-1',
      payload: {
        streamId: 'stream-1',
        targetId: 'target-1',
        event: {
          kind: 'key',
          phase: 'down',
          key: 'a',
          code: 'KeyA',
          text: 'a',
        },
      },
      sessions: [{ ...baseSession, state: 'connecting' }],
      daemonConnection: makeDaemonConnection({ ...makeSocket(), readyState: 3 }),
      remoteWindowMessageRuntime: {
        requestTargets: vi.fn(),
        requestStreamStart: vi.fn(),
        requestStreamClose: vi.fn(),
        sendStreamQuality: vi.fn(),
        sendStreamUpdateFocus: vi.fn(),
        sendStreamIceCandidate: vi.fn(),
        stopStream: vi.fn(),
        sendInputEvent: vi.fn(),
      },
      sendSocketPayload: vi.fn(),
    })).toThrow('Remote window stream requires an open daemon connection (socket=closed');
  });

  it('keeps the local teardown and preserves the exact remaining resources when the daemon reports cleanup failure', async () => {
    const ws = makeSocket();
    const stopReceiver = vi.fn(() => true);
    const stopMessage = vi.fn(async () => ({
      requestId: 'rw-stop-cleanup-failed',
      streamId: 'stream-1',
      phase: 'stopped' as const,
      cleanup: {
        status: 'cleanup_failed' as const,
        remainingResources: ['mirror:stream-1'],
        errors: [{ code: 'tmux_attach_alive', message: 'subscriber still attached' }],
      },
    }));

    const outcome = await stopRemoteWindowStreamRuntime({
      sessionId: 'session-1',
      streamId: 'stream-1',
      sessions: [baseSession],
      daemonConnection: makeDaemonConnection(ws),
      remoteWindowMessageRuntime: {
        requestTargets: vi.fn(),
        requestStreamStart: vi.fn(),
        requestStreamClose: vi.fn(),
        sendStreamQuality: vi.fn(),
        sendStreamUpdateFocus: vi.fn(),
        sendStreamIceCandidate: vi.fn(),
        stopStream: stopMessage,
        sendInputEvent: vi.fn(),
      },
      remoteWindowReceiverRuntime: {
        startStream: vi.fn(),
        stopStream: stopReceiver,
      },
      sendSocketPayload: vi.fn(),
    });

    expect(outcome.localStopped).toBe(true);
    expect(outcome.cleanup).toEqual({
      status: 'cleanup_failed',
      remainingResources: ['mirror:stream-1'],
      errors: [{ code: 'tmux_attach_alive', message: 'subscriber still attached' }],
    });
  });

  it('reports released only when the daemon confirms full remote cleanup', async () => {
    const ws = makeSocket();
    const stopMessage = vi.fn(async () => ({
      requestId: 'rw-stop-released',
      streamId: 'stream-1',
      phase: 'stopped' as const,
      cleanup: {
        status: 'released' as const,
        remainingResources: [],
        errors: [],
      },
    }));

    const outcome = await stopRemoteWindowStreamRuntime({
      sessionId: 'session-1',
      streamId: 'stream-1',
      sessions: [baseSession],
      daemonConnection: makeDaemonConnection(ws),
      remoteWindowMessageRuntime: {
        requestTargets: vi.fn(),
        requestStreamStart: vi.fn(),
        requestStreamClose: vi.fn(),
        sendStreamQuality: vi.fn(),
        sendStreamUpdateFocus: vi.fn(),
        sendStreamIceCandidate: vi.fn(),
        stopStream: stopMessage,
        sendInputEvent: vi.fn(),
      },
      remoteWindowReceiverRuntime: {
        startStream: vi.fn(),
        stopStream: vi.fn(() => true),
      },
      sendSocketPayload: vi.fn(),
    });

    expect(outcome.localStopped).toBe(true);
    expect(outcome.cleanup).toEqual({ status: 'released', remainingResources: [], errors: [] });
  });

  it('sends a correlated remote-window close request over the effective stream transport', async () => {
    const ws = makeSocket();
    const requestStreamClose = vi.fn(async () => ({
      requestId: 'rw-close-1',
      sessionId: 'session-1',
      streamId: 'stream-1',
      targetId: 'target-1',
      status: 'closed' as const,
    }));
    const sendSocketPayload = vi.fn();

    const result = await closeRemoteWindowStreamRuntime({
      sessionId: ' session-1 ',
      streamId: ' stream-1 ',
      targetId: ' target-1 ',
      sessions: [baseSession],
      daemonConnection: makeDaemonConnection(ws),
      remoteWindowMessageRuntime: {
        requestTargets: vi.fn(),
        requestStreamStart: vi.fn(),
        requestStreamClose,
        sendStreamQuality: vi.fn(),
        sendStreamUpdateFocus: vi.fn(),
        sendStreamIceCandidate: vi.fn(),
        stopStream: vi.fn(),
        sendInputEvent: vi.fn(),
      },
      sendSocketPayload,
    });

    expect(requestStreamClose).toHaveBeenCalledWith('session-1', {
      ws,
      streamId: 'stream-1',
      targetId: 'target-1',
      sendSocketPayload: expect.any(Function),
    });
    expect(result.status).toBe('closed');
  });

  it('rejects a remote close without sessionId, streamId, or targetId before touching the transport', async () => {
    const requestStreamClose = vi.fn();
    await expect(closeRemoteWindowStreamRuntime({
      sessionId: 'session-1',
      streamId: 'stream-1',
      targetId: '   ',
      sessions: [baseSession],
      daemonConnection: makeDaemonConnection(makeSocket()),
      remoteWindowMessageRuntime: {
        requestTargets: vi.fn(),
        requestStreamStart: vi.fn(),
        requestStreamClose,
        sendStreamQuality: vi.fn(),
        sendStreamUpdateFocus: vi.fn(),
        sendStreamIceCandidate: vi.fn(),
        stopStream: vi.fn(),
        sendInputEvent: vi.fn(),
      },
      sendSocketPayload: vi.fn(),
    })).rejects.toThrow('Remote window close requires sessionId, streamId, and targetId');
    expect(requestStreamClose).not.toHaveBeenCalled();
  });

  it('awaits a reopening physical daemon connection before starting remote window stream', async () => {
    const connectingSocket = makeSocket(0);
    const openSocket = makeSocket(1);
    const target = makeTarget();
    let targetReady = false;
    let currentTime = 1_000;
    let pollCount = 0;
    const daemonConnection = {
      readSessionResource: vi.fn(() => ({
        sessionId: 'session-1',
        socket: null,
        terminalSocket: targetReady ? openSocket : connectingSocket,
        channel: null,
      })),
      readOpenTargetSocket: vi.fn((_sessionId: string, purpose: string) => {
        if (targetReady) {
          return openSocket;
        }
        throw new Error(`${purpose} requires an open daemon connection (socket=connecting)`);
      }),
    } as unknown as ClientDaemonConnection;

    const sleep = vi.fn(async (ms: number) => {
      currentTime += ms;
      pollCount += 1;
      if (pollCount >= 2) {
        targetReady = true;
      }
    });

    const startStream = vi.fn(async () => ({
      streamId: 'stream-reopen',
      mediaStream: { id: 'media-reopen' } as MediaStream,
      bindings: [],
      commitDecodedFrame: () => false,
      replaceLaneBinding: async () => false,
      started: {
        streamId: 'stream-reopen',
        targetId: 'pane-1',
        videoProfile: qualityVideoProfile,
        transport: { kind: 'webrtc-video' as const },
      } as any,
    }));

    const result = await requestRemoteWindowStreamStartRuntime({
      sessionId: 'session-1',
      streamId: 'stream-reopen',
      purpose: 'focus',
      target,
      videoProfile: qualityVideoProfile,
      sessions: [baseSession],
      daemonConnection,
      remoteWindowMessageRuntime: {
        requestTargets: vi.fn(),
        requestStreamStart: vi.fn(),
        sendStreamAnswerV2: vi.fn(),
        requestStreamClose: vi.fn(),
        sendStreamQuality: vi.fn(),
        sendStreamUpdateFocus: vi.fn(),
        sendStreamIceCandidate: vi.fn(),
        stopStream: vi.fn(),
        sendInputEvent: vi.fn(),
      },
      remoteWindowReceiverRuntime: {
        startStream,
        stopStream: vi.fn(),
      },
      sendSocketPayload: vi.fn(),
      now: () => currentTime,
      sleep,
      streamOpenTimeoutMs: 5_000,
      streamOpenPollIntervalMs: 50,
    });

    expect(sleep).toHaveBeenCalledTimes(2);
    expect(startStream).toHaveBeenCalledTimes(1);
    expect(result.streamId).toBe('stream-reopen');
  });

  it('waits while a foreground probe is pending on an open socket before dispatching stream start', async () => {
    const staleSocket = makeSocket(1);
    const replacementSocket = makeSocket(1);
    const target = makeTarget();
    let probePending = true;
    let currentTime = 1_000;
    let pollCount = 0;
    const daemonConnection = {
      readSessionResource: vi.fn(() => ({
        sessionId: 'session-1',
        socket: null,
        terminalSocket: probePending ? staleSocket : replacementSocket,
        channel: null,
        targetKey: 'target-a',
      })),
      readOpenTargetSocket: vi.fn(() => (probePending ? staleSocket : replacementSocket)),
      isTargetTransportProbePending: vi.fn((_sessionId: string, socket?: unknown) => (
        probePending && socket === staleSocket
      )),
    } as unknown as ClientDaemonConnection;

    const sleep = vi.fn(async (ms: number) => {
      currentTime += ms;
      pollCount += 1;
      if (pollCount >= 2) {
        probePending = false;
      }
    });

    const sendSocketPayload = vi.fn();
    const startStream = vi.fn(async (options: any) => {
      await options.startRemote(undefined);
      return {
        streamId: 'stream-after-probe',
        mediaStream: { id: 'media-after-probe' } as MediaStream,
        bindings: [],
        commitDecodedFrame: () => false,
        replaceLaneBinding: async () => false,
        started: {
          streamId: 'stream-after-probe',
          targetId: 'pane-1',
          videoProfile: qualityVideoProfile,
          transport: { kind: 'webrtc-video' as const },
        } as any,
      };
    });
    const requestStreamStart = vi.fn(async () => ({
      requestId: 'req-1',
      streamId: 'stream-after-probe',
      targetId: 'pane-1',
      mediaPlan: 'single-focus',
      mediaPlanVersion: 2,
      offer: { type: 'offer' as const, sdp: 'v=0' },
      mediaBindings: [],
      videoProfile: qualityVideoProfile,
      transport: { kind: 'webrtc-video' as const },
    } as any));

    const result = await requestRemoteWindowStreamStartRuntime({
      sessionId: 'session-1',
      streamId: 'stream-after-probe',
      purpose: 'focus',
      target,
      videoProfile: qualityVideoProfile,
      sessions: [baseSession],
      daemonConnection,
      remoteWindowMessageRuntime: {
        requestTargets: vi.fn(),
        requestStreamStart,
        sendStreamAnswerV2: vi.fn(),
        requestStreamClose: vi.fn(),
        sendStreamQuality: vi.fn(),
        sendStreamUpdateFocus: vi.fn(),
        sendStreamIceCandidate: vi.fn(),
        stopStream: vi.fn(),
        sendInputEvent: vi.fn(),
      },
      remoteWindowReceiverRuntime: {
        startStream,
        stopStream: vi.fn(),
      },
      sendSocketPayload,
      now: () => currentTime,
      sleep,
      streamOpenTimeoutMs: 5_000,
      streamOpenPollIntervalMs: 50,
    });

    expect(sleep).toHaveBeenCalledTimes(2);
    expect(requestStreamStart).toHaveBeenCalledTimes(1);
    expect(requestStreamStart).toHaveBeenCalledWith(
      'session-1',
      expect.objectContaining({ ws: replacementSocket }),
    );
    expect(result.streamId).toBe('stream-after-probe');
  });
});
