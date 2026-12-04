import { beforeEach, describe, expect, it, vi } from 'vitest';
import { buildTerminalMuxReady } from '@zterm/shared/protocol';

const plugin = vi.hoisted(() => ({
  readSnapshot: vi.fn(),
  addListener: vi.fn(),
  sendCommand: vi.fn(),
}));

const dagpipe = vi.hoisted(() => ({
  runDagpipeConnection: vi.fn(),
  runDagpipeBufferManagement: vi.fn(),
  runDagpipeBufferRender: vi.fn(),
  runDagpipeInputDispatch: vi.fn(),
  runDagpipePhase8Connection: vi.fn(),
}));

vi.mock('../plugins/AndroidConnectionServicePlugin', () => ({
  readAndroidConnectionServiceSnapshot: (targetKey: string) => plugin.readSnapshot(targetKey),
  addAndroidConnectionServiceListener: (eventName: string, callback: (event: unknown) => void) => (
    plugin.addListener(eventName, callback)
  ),
  sendAndroidConnectionCommand: (command: unknown) => plugin.sendCommand(command),
}));

vi.mock('../lib/dagpipe-native-client', () => ({
  ...dagpipe,
}));

import {
  AndroidConnectionServiceTransportSocket,
} from './android-connection-service-socket';
import {
  openAndroidConnectionServiceTransportSocket,
} from './android-connection-service-factory';

function listenerMock() {
  const listeners = new Map<string, (event: unknown) => void>();
  const removes = new Map<string, ReturnType<typeof vi.fn>>();
  const add = vi.fn((eventName: string, callback: (event: unknown) => void) => {
    listeners.set(eventName, callback);
    const remove = vi.fn(async () => undefined);
    removes.set(eventName, remove as ReturnType<typeof vi.fn>);
    return Promise.resolve({ remove });
  });
  return { listeners, removes, add };
}

const target = {
  targetKey: 'daemon:mac-studio',
  bridgeHost: '100.66.1.82',
  bridgePort: 3333,
  authToken: 'token',
};

// The factory derives its target key via buildTransportTargetKey (daemon id),
// which differs from the direct-socket fixture above. Reattach-mode decisions
// compare the snapshot target to the factory-built key.
const factoryTarget = {
  ...target,
  targetKey: 'daemon=mac-studio',
  daemonHostId: 'mac-studio',
};

const muxReadyPayload = buildTerminalMuxReady({ daemonHostId: 'daemon-host' }).payload;

describe('AndroidConnectionServiceTransportSocket', () => {
  beforeEach(() => {
    plugin.readSnapshot.mockReset();
    plugin.addListener.mockReset();
    plugin.sendCommand.mockReset();
    dagpipe.runDagpipeBufferManagement.mockReset();
    dagpipe.runDagpipeBufferRender.mockReset();
    dagpipe.runDagpipeConnection.mockReset();
    dagpipe.runDagpipeInputDispatch.mockReset();
    dagpipe.runDagpipePhase8Connection.mockReset();
    dagpipe.runDagpipeConnection.mockResolvedValue({ ok: true, outputs: {} });
    dagpipe.runDagpipeBufferManagement.mockResolvedValue({ ok: true, outputs: {} });
    dagpipe.runDagpipeBufferRender.mockResolvedValue({ ok: true, outputs: {} });
    dagpipe.runDagpipeInputDispatch.mockResolvedValue({ ok: true, outputs: {} });
    dagpipe.runDagpipePhase8Connection.mockResolvedValue({ ok: true, outputs: {} });
    plugin.readSnapshot.mockResolvedValue({
      state: 'connecting',
      generation: null,
      target,
      route: { mode: 'auto' },
      channels: [],
      lastHeartbeatAt: null,
      lastActivityAt: 1,
      nextRetryAt: null,
      error: null,
      muxReadyPayload: null,
    });
  });

  it('projects mux-ready from native service events', async () => {
    const { listeners, add } = listenerMock();
    plugin.addListener.mockImplementation(add);
    const socket = new AndroidConnectionServiceTransportSocket(target);
    const opened = vi.fn();
    socket.onopen = opened;

    await socket.start();
    listeners.get('androidConnectionSnapshot')?.({
      state: 'mux-ready',
      generation: 'g1',
      target,
      route: { mode: 'auto' },
      channels: [],
      lastHeartbeatAt: null,
      lastActivityAt: 2,
      nextRetryAt: null,
      error: null,
      muxReadyPayload,
    });
    await Promise.resolve();

    expect(opened).toHaveBeenCalledTimes(1);
    expect(socket.readyState).toBe(WebSocket.OPEN);
  });

  it('projects a mux-ready frame while the initial service snapshot is still connecting', async () => {
    const { listeners, add } = listenerMock();
    plugin.addListener.mockImplementation(add);
    const socket = new AndroidConnectionServiceTransportSocket(target);
    const opened = vi.fn();
    const closed = vi.fn();
    const messages: string[] = [];
    socket.onopen = opened;
    socket.onclose = closed;
    socket.onmessage = (event) => messages.push(String(event.data));

    await socket.start();
    listeners.get('androidConnectionServerFrame')?.({
      targetKey: target.targetKey,
      type: 'mux-ready',
      generation: 'g-frame-first',
      receivedAt: 2,
      payload: buildTerminalMuxReady().payload,
    });
    await Promise.resolve();

    expect(socket.readyState).toBe(WebSocket.OPEN);
    expect(opened).toHaveBeenCalledTimes(1);
    expect(messages.map((message) => JSON.parse(message).type)).toEqual(['mux-ready']);
  });

  it('reads the initial snapshot for its own target', async () => {
    const { add } = listenerMock();
    plugin.addListener.mockImplementation(add);
    const socket = new AndroidConnectionServiceTransportSocket(target);

    await socket.start();

    expect(plugin.readSnapshot).toHaveBeenCalledWith('daemon:mac-studio');
  });

  it('replays the exact native mux-ready payload after JS listeners attach late', async () => {
    const { add } = listenerMock();
    plugin.addListener.mockImplementation(add);
    const muxReadyPayload = {
      ...buildTerminalMuxReady({ daemonHostId: 'daemon-host-exact' }).payload,
      serviceCapability: 'exact-native-value',
    };
    plugin.readSnapshot.mockResolvedValue({
      state: 'healthy',
      generation: 'g-late',
      target,
      route: { mode: 'auto' },
      channels: [],
      lastHeartbeatAt: 3,
      lastActivityAt: 3,
      nextRetryAt: null,
      error: null,
      muxReadyPayload,
    });
    const socket = new AndroidConnectionServiceTransportSocket(target);
    const opened = vi.fn();
    const messages: string[] = [];

    await socket.start();
    socket.onmessage = (event) => messages.push(String(event.data));
    socket.onopen = opened;
    await Promise.resolve();

    expect(opened).toHaveBeenCalledTimes(1);
    expect(messages.map((message) => JSON.parse(message))).toEqual([{
      type: 'mux-ready',
      payload: muxReadyPayload,
    }]);
    expect(socket.readyState).toBe(WebSocket.OPEN);
  });

  it('replays already-open native channels after a WebView adapter is recreated', async () => {
    const { add } = listenerMock();
    plugin.addListener.mockImplementation(add);
    const snapshot = {
      state: 'channels-ready' as const,
      generation: 'g-restored-channel',
      target,
      route: { mode: 'auto' as const },
      channels: [{ channelId: 'channel-restored', state: 'open' as const, sessionName: 'shell' }],
      lastHeartbeatAt: 3,
      lastActivityAt: 3,
      nextRetryAt: null,
      error: null,
      muxReadyPayload,
    };
    plugin.readSnapshot.mockResolvedValue(snapshot);
    const socket = new AndroidConnectionServiceTransportSocket(target);
    const messages: string[] = [];

    await socket.start();
    socket.onopen = vi.fn();
    socket.onmessage = (event) => messages.push(String(event.data));
    await Promise.resolve();

    expect(messages.map((message) => JSON.parse(message))).toEqual([
      { type: 'mux-ready', payload: muxReadyPayload },
      {
        type: 'mux-channel-opened',
        payload: {
          channelId: 'channel-restored',
          sessionName: 'shell',
          snapshot,
        },
      },
    ]);
  });

  it('does not duplicate a channel opened event already recovered from the same snapshot', async () => {
    const { listeners, add } = listenerMock();
    plugin.addListener.mockImplementation(add);
    const snapshot = {
      state: 'channels-ready' as const,
      generation: 'g-channel-dedupe',
      target,
      route: { mode: 'auto' as const },
      channels: [{ channelId: 'channel-dedupe', state: 'open' as const, sessionName: 'shell' }],
      lastHeartbeatAt: 3,
      lastActivityAt: 3,
      nextRetryAt: null,
      error: null,
      muxReadyPayload,
    };
    plugin.readSnapshot.mockResolvedValue(snapshot);
    const socket = new AndroidConnectionServiceTransportSocket(target);
    const messages: string[] = [];

    await socket.start();
    socket.onopen = vi.fn();
    socket.onmessage = (event) => messages.push(String(event.data));
    await Promise.resolve();
    listeners.get('androidConnectionChannelOpened')?.({
      kind: 'channel-opened',
      targetKey: target.targetKey,
      generation: snapshot.generation,
      channelId: 'channel-dedupe',
      sessionName: 'shell',
      snapshot,
    });

    expect(messages.map((message) => JSON.parse(message).type)).toEqual([
      'mux-ready',
      'mux-channel-opened',
    ]);
  });

  it('does not expose a native service socket as a JS heartbeat owner', async () => {
    const { listeners, add } = listenerMock();
    plugin.addListener.mockImplementation(add);
    const socket = new AndroidConnectionServiceTransportSocket(target);
    const opened = vi.fn();
    socket.onopen = opened;

    await socket.start();
    listeners.get('androidConnectionSnapshot')?.({
      state: 'healthy',
      generation: 'g-service',
      target,
      route: { mode: 'auto' },
      channels: [],
      lastHeartbeatAt: 4,
      lastActivityAt: 4,
      nextRetryAt: null,
      error: null,
      muxReadyPayload,
    });
    await Promise.resolve();

    expect(socket.transportOwnership).toBe('service');
    expect(plugin.sendCommand).not.toHaveBeenCalledWith(expect.objectContaining({
      type: 'channel-message',
      message: expect.objectContaining({ type: 'mux-ping' }),
    }));
    expect(opened).toHaveBeenCalledTimes(1);
  });

  it('does not replay a duplicate native mux-ready generation', async () => {
    const { listeners, add } = listenerMock();
    plugin.addListener.mockImplementation(add);
    const socket = new AndroidConnectionServiceTransportSocket(target);
    const messages: string[] = [];
    socket.onmessage = (event) => messages.push(String(event.data));

    await socket.start();
    listeners.get('androidConnectionSnapshot')?.({
      state: 'healthy',
      generation: 'g-duplicate',
      target,
      route: { mode: 'auto' },
      channels: [],
      lastHeartbeatAt: 5,
      lastActivityAt: 5,
      nextRetryAt: null,
      error: null,
      muxReadyPayload,
    });
    socket.onopen = vi.fn();
    await Promise.resolve();
    listeners.get('androidConnectionServerFrame')?.({
      targetKey: target.targetKey,
      type: 'mux-ready',
      generation: 'g-duplicate',
      receivedAt: 6,
      payload: {
        version: 1,
        capabilities: {
          version: 1,
          channelEnvelope: true,
          targetMessages: true,
          boundedBodyScheduler: true,
        },
      },
    });

    expect(messages).toHaveLength(1);
  });

  it('does not synthesize mux-ready when the native snapshot lacks exact protocol truth', async () => {
    const { add } = listenerMock();
    plugin.addListener.mockImplementation(add);
    plugin.readSnapshot.mockResolvedValue({
      state: 'healthy',
      generation: 'g-shared',
      target,
      route: { mode: 'auto' },
      channels: [],
      lastHeartbeatAt: 6,
      lastActivityAt: 6,
      nextRetryAt: null,
      error: null,
      muxReadyPayload: null,
    });
    const socket = new AndroidConnectionServiceTransportSocket(target);
    const messages: string[] = [];
    socket.onmessage = (event) => messages.push(String(event.data));
    socket.onopen = vi.fn();

    await socket.start();

    expect(messages).toEqual([]);
    expect(socket.readyState).toBe(WebSocket.CONNECTING);
  });

  it('replays mux-ready when the native frame is observed before JS listeners attach', async () => {
    const { listeners, add } = listenerMock();
    plugin.addListener.mockImplementation(add);
    plugin.readSnapshot.mockResolvedValue({
      state: 'connecting',
      generation: 'g-frame-late',
      target,
      route: { mode: 'auto' },
      channels: [],
      lastHeartbeatAt: null,
      lastActivityAt: 7,
      nextRetryAt: null,
      error: null,
      muxReadyPayload: null,
    });
    const socket = new AndroidConnectionServiceTransportSocket(target);
    await socket.start();
    listeners.get('androidConnectionServerFrame')?.({
      targetKey: target.targetKey,
      type: 'mux-ready',
      generation: 'g-frame-late',
      receivedAt: 8,
      payload: {
        version: 1,
        capabilities: {
          version: 1,
          channelEnvelope: true,
          targetMessages: true,
          boundedBodyScheduler: true,
        },
      },
    });
    const opened = vi.fn();
    const messages: string[] = [];
    socket.onmessage = (event) => messages.push(String(event.data));
    socket.onopen = opened;
    await Promise.resolve();

    expect(opened).toHaveBeenCalledTimes(1);
    expect(messages).toEqual([JSON.stringify({
      type: 'mux-ready',
      payload: {
        version: 1,
        capabilities: {
          version: 1,
          channelEnvelope: true,
          targetMessages: true,
          boundedBodyScheduler: true,
        },
      },
    })]);
  });

  it('replays mux-ready when onopen binds before onmessage in the runtime listener order', async () => {
    const { add } = listenerMock();
    plugin.addListener.mockImplementation(add);
    plugin.readSnapshot.mockResolvedValue({
      state: 'healthy',
      generation: 'g-binding-order',
      target,
      route: { mode: 'auto' },
      channels: [],
      lastHeartbeatAt: 9,
      lastActivityAt: 9,
      nextRetryAt: null,
      error: null,
      muxReadyPayload,
    });
    const socket = new AndroidConnectionServiceTransportSocket(target);
    const opened = vi.fn();
    const messages: string[] = [];

    await socket.start();
    socket.onopen = opened;
    socket.onmessage = (event) => messages.push(String(event.data));
    await Promise.resolve();

    expect(opened).toHaveBeenCalledTimes(1);
    expect(messages).toEqual([JSON.stringify({ type: 'mux-ready', payload: muxReadyPayload })]);
  });

  it('projects open once per healthy native generation', async () => {
    const { listeners, add } = listenerMock();
    plugin.addListener.mockImplementation(add);
    const socket = new AndroidConnectionServiceTransportSocket(target);
    const opened = vi.fn();
    const closed = vi.fn();
    const messages: string[] = [];
    socket.onopen = opened;
    socket.onclose = closed;
    socket.onmessage = (event) => messages.push(String(event.data));

    await socket.start();
    const emitHealthy = (generation: string) => listeners.get('androidConnectionSnapshot')?.({
      state: 'healthy',
      generation,
      target,
      route: { mode: 'auto' },
      channels: [],
      lastHeartbeatAt: 10,
      lastActivityAt: 10,
      nextRetryAt: null,
      error: null,
      muxReadyPayload,
    });
    emitHealthy('g-once');
    await Promise.resolve();
    emitHealthy('g-once');
    await Promise.resolve();
    listeners.get('androidConnectionSnapshot')?.({
      state: 'connecting',
      generation: 'g-next',
      target,
      route: { mode: 'auto' },
      channels: [],
      lastHeartbeatAt: null,
      lastActivityAt: 11,
      nextRetryAt: null,
      error: null,
      muxReadyPayload: null,
    });
    emitHealthy('g-next');
    await Promise.resolve();

    expect(opened).toHaveBeenCalledTimes(2);
    expect(messages).toHaveLength(2);
  });

  it('closes projected channels before retiring a native generation during reconnect', async () => {
    const { listeners, add } = listenerMock();
    plugin.addListener.mockImplementation(add);
    const socket = new AndroidConnectionServiceTransportSocket(target);
    const messages: string[] = [];
    socket.onopen = vi.fn();
    socket.onmessage = (event) => messages.push(String(event.data));

    await socket.start();
    listeners.get('androidConnectionSnapshot')?.({
      state: 'healthy',
      generation: 'g-ready',
      target,
      route: { mode: 'auto' },
      channels: [{ channelId: 'channel-1', state: 'open', sessionName: 'shell' }],
      lastHeartbeatAt: 10,
      lastActivityAt: 10,
      nextRetryAt: null,
      error: null,
      muxReadyPayload,
    });
    await Promise.resolve();
    messages.length = 0;

    listeners.get('androidConnectionSnapshot')?.({
      state: 'connecting',
      generation: 'g-reconnecting',
      target,
      route: { mode: 'auto' },
      channels: [],
      lastHeartbeatAt: null,
      lastActivityAt: 11,
      nextRetryAt: null,
      error: null,
      muxReadyPayload: null,
    });

    expect(messages.map((message) => JSON.parse(message))).toEqual([{
      type: 'mux-channel-closed',
      payload: {
        channelId: 'channel-1',
        reason: 'service-reconnect',
        code: 'native_reconnect',
      },
    }]);
  });

  it('closes projected channels when the native service enters backoff reconnect', async () => {
    const { listeners, add } = listenerMock();
    plugin.addListener.mockImplementation(add);
    const socket = new AndroidConnectionServiceTransportSocket(target);
    const messages: string[] = [];
    socket.onopen = vi.fn();
    socket.onmessage = (event) => messages.push(String(event.data));

    await socket.start();
    listeners.get('androidConnectionSnapshot')?.({
      state: 'healthy',
      generation: 'g-ready',
      target,
      route: { mode: 'auto' },
      channels: [{ channelId: 'channel-1', state: 'open', sessionName: 'shell' }],
      lastHeartbeatAt: 10,
      lastActivityAt: 10,
      nextRetryAt: null,
      error: null,
      muxReadyPayload,
    });
    await Promise.resolve();
    messages.length = 0;

    listeners.get('androidConnectionSnapshot')?.({
      state: 'backoff-reconnect',
      generation: null,
      target,
      route: { mode: 'auto' },
      channels: [],
      lastHeartbeatAt: null,
      lastActivityAt: 11,
      nextRetryAt: 12,
      error: null,
      muxReadyPayload: null,
    });

    expect(messages.map((message) => JSON.parse(message))).toEqual([{
      type: 'mux-channel-closed',
      payload: {
        channelId: 'channel-1',
        reason: 'service-reconnect',
        code: 'native_reconnect',
      },
    }]);
  });

  it('rejects stale mux-ready and payload frames after a new generation is ready', async () => {
    const { listeners, add } = listenerMock();
    plugin.addListener.mockImplementation(add);
    const socket = new AndroidConnectionServiceTransportSocket(target);
    const messages: string[] = [];
    socket.onopen = vi.fn();
    socket.onmessage = (event) => messages.push(String(event.data));

    await socket.start();
    listeners.get('androidConnectionSnapshot')?.({
      state: 'healthy',
      generation: 'g-current',
      target,
      route: { mode: 'auto' },
      channels: [],
      lastHeartbeatAt: 11,
      lastActivityAt: 11,
      nextRetryAt: null,
      error: null,
      muxReadyPayload,
    });
    await Promise.resolve();
    messages.length = 0;

    listeners.get('androidConnectionServerFrame')?.({
      targetKey: target.targetKey,
      type: 'mux-ready',
      generation: 'g-stale',
      receivedAt: 12,
      payload: buildTerminalMuxReady().payload,
    });
    listeners.get('androidConnectionServerFrame')?.({
      targetKey: target.targetKey,
      type: 'mux-target-message',
      generation: 'g-stale',
      receivedAt: 13,
      payload: { message: { type: 'session-list', payload: { sessions: [] } } },
    });
    listeners.get('androidConnectionServerFrame')?.({
      targetKey: target.targetKey,
      type: 'mux-pong',
      generation: 'g-current',
      receivedAt: 14,
      payload: { sentAt: 13, receivedAt: 14 },
    });

    expect(messages.map((message) => JSON.parse(message).type)).toEqual(['mux-pong']);
  });

  it('rejects stale channel events after a new generation is ready', async () => {
    const { listeners, add } = listenerMock();
    plugin.addListener.mockImplementation(add);
    const socket = new AndroidConnectionServiceTransportSocket(target);
    const messages: string[] = [];
    socket.onopen = vi.fn();
    socket.onmessage = (event) => messages.push(String(event.data));

    await socket.start();
    const snapshot = (state: 'connecting' | 'healthy', generation: string) => ({
      state,
      generation,
      target,
      route: { mode: 'auto' as const },
      channels: [],
      lastHeartbeatAt: state === 'healthy' ? 15 : null,
      lastActivityAt: 15,
      nextRetryAt: null,
      error: null,
      muxReadyPayload: state === 'healthy' ? muxReadyPayload : null,
    });
    listeners.get('androidConnectionSnapshot')?.(snapshot('healthy', 'g-old'));
    await Promise.resolve();
    listeners.get('androidConnectionSnapshot')?.(snapshot('connecting', 'g-current'));
    listeners.get('androidConnectionSnapshot')?.(snapshot('healthy', 'g-current'));
    await Promise.resolve();
    messages.length = 0;

    listeners.get('androidConnectionChannelOpened')?.({
      kind: 'channel-opened',
      targetKey: target.targetKey,
      generation: 'g-old',
      channelId: 'channel-1',
      sessionName: 'shell',
      snapshot: snapshot('healthy', 'g-old'),
    });
    listeners.get('androidConnectionChannelMessage')?.({
      targetKey: target.targetKey,
      generation: 'g-old',
      channelId: 'channel-1',
      message: { type: 'buffer-head', payload: { revision: 1 } },
    });
    listeners.get('androidConnectionChannelClosed')?.({
      kind: 'channel-closed',
      targetKey: target.targetKey,
      generation: 'g-old',
      channelId: 'channel-1',
    });

    expect(messages).toEqual([]);
  });

  it('keeps a projected channel open when a healthy native snapshot is stale', async () => {
    const { listeners, add } = listenerMock();
    plugin.addListener.mockImplementation(add);
    const socket = new AndroidConnectionServiceTransportSocket(target);
    const messages: string[] = [];
    socket.onopen = vi.fn();
    socket.onmessage = (event) => messages.push(String(event.data));

    await socket.start();
    listeners.get('androidConnectionSnapshot')?.({
      state: 'healthy',
      generation: 'g-channel-truth',
      target,
      route: { mode: 'auto' },
      channels: [{ channelId: 'channel-1', state: 'open', sessionName: 'shell' }],
      lastHeartbeatAt: 20,
      lastActivityAt: 20,
      nextRetryAt: null,
      error: null,
      muxReadyPayload,
    });
    await Promise.resolve();
    messages.length = 0;

    listeners.get('androidConnectionSnapshot')?.({
      state: 'healthy',
      generation: 'g-channel-truth',
      target,
      route: { mode: 'auto' },
      channels: [{ channelId: 'channel-1', state: 'closed', sessionName: 'shell' }],
      lastHeartbeatAt: 21,
      lastActivityAt: 21,
      nextRetryAt: null,
      error: null,
      muxReadyPayload,
    });

    expect(messages).toEqual([]);
  });

  it('closes the affected projected channel when native rejects its command', async () => {
    const { listeners, add } = listenerMock();
    plugin.addListener.mockImplementation(add);
    const socket = new AndroidConnectionServiceTransportSocket(target);
    const messages: string[] = [];
    socket.onopen = vi.fn();
    socket.onmessage = (event) => messages.push(String(event.data));

    await socket.start();
    listeners.get('androidConnectionSnapshot')?.({
      state: 'healthy',
      generation: 'g-command-rejected',
      target,
      route: { mode: 'auto' },
      channels: [{ channelId: 'channel-1', state: 'open', sessionName: 'shell' }],
      lastHeartbeatAt: 22,
      lastActivityAt: 22,
      nextRetryAt: null,
      error: null,
      muxReadyPayload,
    });
    await Promise.resolve();
    messages.length = 0;

    listeners.get('androidConnectionError')?.({
      kind: 'command-rejected',
      targetKey: target.targetKey,
      errorCode: 'frame-dropped-channel-not-open',
      errorMessage: 'terminal channel is not open',
      command: {
        type: 'channel-message',
        channelId: 'channel-1',
        message: { type: 'buffer-head-request' },
      },
    });

    expect(messages.map((message) => JSON.parse(message))).toEqual([{
      type: 'mux-channel-closed',
      payload: {
        channelId: 'channel-1',
        reason: 'frame-dropped-channel-not-open',
        code: 'frame-dropped-channel-not-open',
      },
    }]);
  });

  it('keeps the service projection alive when a channel command promise rejects', async () => {
    const { listeners, removes, add } = listenerMock();
    plugin.addListener.mockImplementation(add);
    const socket = new AndroidConnectionServiceTransportSocket(target);
    const opened = vi.fn();
    const closed = vi.fn();
    const messages: string[] = [];
    socket.onopen = opened;
    socket.onclose = closed;
    socket.onmessage = (event) => messages.push(String(event.data));

    await socket.start();
    listeners.get('androidConnectionSnapshot')?.({
      state: 'healthy',
      generation: 'g-promise-reject',
      target,
      route: { mode: 'auto' },
      channels: [{ channelId: 'channel-1', state: 'open', sessionName: 'shell' }],
      lastHeartbeatAt: 30,
      lastActivityAt: 30,
      nextRetryAt: null,
      error: null,
      muxReadyPayload,
    });
    await Promise.resolve();
    messages.length = 0;

    plugin.sendCommand.mockRejectedValueOnce(new Error('tmux channel not open for this session'));

    socket.send(JSON.stringify({
      type: 'mux-channel-message',
      payload: {
        channelId: 'channel-1',
        message: { type: 'buffer-head-request' },
      },
    }));
    await new Promise((resolve) => setTimeout(resolve, 0));
    await Promise.resolve();

    // A rejected channel command is a channel fact, not a physical transport
    // fact: the service-owned projection must stay attached and re-usable.
    expect(closed).not.toHaveBeenCalled();
    expect(socket.readyState).toBe(WebSocket.OPEN);
    expect([...removes.values()].some((remove) => remove.mock.calls.length > 0)).toBe(false);
    expect(messages.map((message) => JSON.parse(message))).toEqual([{
      type: 'mux-channel-closed',
      payload: {
        channelId: 'channel-1',
        reason: 'tmux channel not open for this session',
        code: 'native_command_rejected',
      },
    }]);
  });

  it('does not tear down the projection when a rejected channel command targets an already-closed channel', async () => {
    const { listeners, removes, add } = listenerMock();
    plugin.addListener.mockImplementation(add);
    const socket = new AndroidConnectionServiceTransportSocket(target);
    const closed = vi.fn();
    const messages: string[] = [];
    socket.onopen = vi.fn();
    socket.onclose = closed;
    socket.onmessage = (event) => messages.push(String(event.data));

    await socket.start();
    listeners.get('androidConnectionSnapshot')?.({
      state: 'healthy',
      generation: 'g-closed-reject',
      target,
      route: { mode: 'auto' },
      channels: [{ channelId: 'channel-1', state: 'open', sessionName: 'shell' }],
      lastHeartbeatAt: 31,
      lastActivityAt: 31,
      nextRetryAt: null,
      error: null,
      muxReadyPayload,
    });
    await Promise.resolve();
    messages.length = 0;

    // Foreground-resume shape: native closes the channel first, then a frame
    // that raced the close is rejected because the channel is gone.
    listeners.get('androidConnectionChannelClosed')?.({
      kind: 'channel-closed',
      targetKey: target.targetKey,
      generation: 'g-closed-reject',
      channelId: 'channel-1',
      reason: 'service-reconnect',
      code: 'native_reconnect',
    });
    await Promise.resolve();
    const messagesAfterClose = messages.length;

    plugin.sendCommand.mockRejectedValueOnce(new Error('tmux channel not open for this session'));
    socket.send(JSON.stringify({
      type: 'mux-channel-message',
      payload: {
        channelId: 'channel-1',
        message: { type: 'buffer-head-request' },
      },
    }));
    await Promise.resolve();
    await Promise.resolve();

    expect(closed).not.toHaveBeenCalled();
    expect(socket.readyState).toBe(WebSocket.OPEN);
    expect([...removes.values()].some((remove) => remove.mock.calls.length > 0)).toBe(false);
    expect(messages).toHaveLength(messagesAfterClose);
  });

  it('forwards native channel-close reason and code into the mux frame', async () => {
    const { listeners, add } = listenerMock();
    plugin.addListener.mockImplementation(add);
    const socket = new AndroidConnectionServiceTransportSocket(target);
    const messages: string[] = [];
    socket.onmessage = (event) => messages.push(String(event.data));

    await socket.start();
    listeners.get('androidConnectionSnapshot')?.({
      state: 'healthy',
      generation: 'g-one',
      target,
      route: { mode: 'auto' },
      channels: [],
      lastHeartbeatAt: 15,
      lastActivityAt: 15,
      nextRetryAt: null,
      error: null,
      muxReadyPayload,
    });
    await Promise.resolve();
    messages.length = 0;

    listeners.get('androidConnectionChannelClosed')?.({
      kind: 'channel-closed',
      targetKey: target.targetKey,
      generation: 'g-one',
      channelId: 'channel-1',
      reason: 'body subscription released',
      code: 'no_body_demand',
    });

    expect(messages.map((message) => JSON.parse(message))).toEqual([{
      type: 'mux-channel-closed',
      payload: {
        channelId: 'channel-1',
        reason: 'body subscription released',
        code: 'no_body_demand',
      },
    }]);
  });

  it('accepts the next mux generation after native backoff reconnect', async () => {
    const { listeners, add } = listenerMock();
    plugin.addListener.mockImplementation(add);
    const socket = new AndroidConnectionServiceTransportSocket(target);
    const opened = vi.fn();
    const closed = vi.fn();
    const messages: string[] = [];
    socket.onopen = opened;
    socket.onclose = closed;
    socket.onmessage = (event) => messages.push(String(event.data));

    await socket.start();
    listeners.get('androidConnectionSnapshot')?.({
      state: 'healthy',
      generation: 'g-one',
      target,
      route: { mode: 'auto' },
      channels: [],
      lastHeartbeatAt: 15,
      lastActivityAt: 15,
      nextRetryAt: null,
      error: null,
      muxReadyPayload,
    });
    await Promise.resolve();
    listeners.get('androidConnectionSnapshot')?.({
      state: 'backoff-reconnect',
      generation: null,
      target,
      route: { mode: 'auto' },
      channels: [],
      lastHeartbeatAt: null,
      lastActivityAt: 16,
      nextRetryAt: 17,
      error: null,
      muxReadyPayload: null,
    });
    listeners.get('androidConnectionSnapshot')?.({
      state: 'connecting',
      generation: 'g-two',
      target,
      route: { mode: 'auto' },
      channels: [],
      lastHeartbeatAt: null,
      lastActivityAt: 18,
      nextRetryAt: null,
      error: null,
      muxReadyPayload: null,
    });
    listeners.get('androidConnectionServerFrame')?.({
      targetKey: target.targetKey,
      type: 'mux-ready',
      generation: 'g-two',
      receivedAt: 19,
      payload: buildTerminalMuxReady().payload,
    });
    await Promise.resolve();

    expect(socket.readyState).toBe(WebSocket.OPEN);
    expect(opened).toHaveBeenCalledTimes(2);
    expect(closed).toHaveBeenCalledTimes(1);
    expect(closed).toHaveBeenCalledWith({ code: 1000, reason: 'service-reconnect' });
    expect(messages.map((message) => JSON.parse(message).type)).toEqual(['mux-ready', 'mux-ready']);
  });

  it('removes native listeners when projection failure disposes the socket', async () => {
    const { removes, add } = listenerMock();
    plugin.addListener.mockImplementation(add);
    const socket = new AndroidConnectionServiceTransportSocket(target);

    await socket.start();
    socket.reportFailure('terminal failure');
    await Promise.resolve();

    expect([...removes.values()]).toHaveLength(6);
    for (const remove of removes.values()) {
      expect(remove).toHaveBeenCalledTimes(1);
    }
  });

  it('keeps the projection attached while the native service retries a physical error', async () => {
    const { listeners, add } = listenerMock();
    plugin.addListener.mockImplementation(add);
    const socket = new AndroidConnectionServiceTransportSocket(target);
    const closed = vi.fn();
    socket.onclose = closed;

    await socket.start();
    listeners.get('androidConnectionError')?.({
      kind: 'physical-error',
      targetKey: 'daemon:other',
      errorCode: 'websocket-send',
      errorMessage: 'other target failed',
    });
    expect(closed).not.toHaveBeenCalled();

    listeners.get('androidConnectionError')?.({
      kind: 'physical-error',
      targetKey: target.targetKey,
      errorCode: 'websocket-send',
      errorMessage: 'target failed',
    });
    expect(closed).not.toHaveBeenCalled();
  });

  it('keeps target release explicit instead of releasing the service on UI close', async () => {
    const { add } = listenerMock();
    plugin.addListener.mockImplementation(add);
    const socket = new AndroidConnectionServiceTransportSocket(target);

    await socket.start();
    socket.close(1000, 'ui-detach');

    expect(plugin.sendCommand).not.toHaveBeenCalledWith(expect.objectContaining({
      type: 'release-target',
      targetKey: target.targetKey,
    }));
  });

  it('re-attaches the projection after a UI detach without recreating the transport', async () => {
    const { listeners, add, removes } = listenerMock();
    plugin.addListener.mockImplementation(add);
    const socket = new AndroidConnectionServiceTransportSocket(target);

    await socket.start();
    expect(add).toHaveBeenCalledTimes(6);

    socket.close(1000, 'ui-detach');
    await Promise.resolve();
    expect([...removes.values()]).toHaveLength(6);
    expect(socket.readyState).toBe(WebSocket.CLOSED);

    const reattached = await socket.reattach();

    expect(reattached).toBe(true);
    expect(add).toHaveBeenCalledTimes(12);
    expect(listeners.get('androidConnectionSnapshot')).toBeTruthy();
    expect(plugin.sendCommand).not.toHaveBeenCalledWith(expect.objectContaining({
      type: 'bind-target',
    }));
    // A second reattach is a no-op while the projection is attached.
    expect(await socket.reattach()).toBe(false);
  });

  it('does not bind when an already-bound OPEN target is resumed in reattach mode', async () => {
    const { add } = listenerMock();
    plugin.addListener.mockImplementation(add);
    plugin.readSnapshot.mockResolvedValue({
      state: 'mux-ready',
      generation: 'g-live',
      target: factoryTarget,
      route: { mode: 'auto' },
      channels: [{ channelId: 'channel-1', state: 'open', sessionName: 'shell' }],
      lastHeartbeatAt: 1,
      lastActivityAt: 1,
      nextRetryAt: null,
      error: null,
      muxReadyPayload,
    });
    plugin.sendCommand.mockResolvedValue({ ok: true, outputs: {} });
    const socket = openAndroidConnectionServiceTransportSocket({
      id: 'host-1',
      createdAt: 1,
      name: 'mac-studio',
      bridgeHost: target.bridgeHost,
      bridgePort: target.bridgePort,
      authToken: target.authToken,
      daemonHostId: 'mac-studio',
      sessionName: 'shell',
      authType: 'password',
      tags: [],
      pinned: false,
    }, undefined, { mode: 'reattach' });
    const opened = vi.fn();
    const messages: string[] = [];
    socket.onopen = opened;
    socket.onmessage = (event) => messages.push(String(event.data));

    await new Promise((resolve) => setTimeout(resolve, 0));
    await Promise.resolve();

    expect(plugin.sendCommand).not.toHaveBeenCalledWith(expect.objectContaining({
      type: 'bind-target',
    }));
    expect(opened).toHaveBeenCalled();
    expect(messages.map((message) => JSON.parse(message).type)).toEqual(['mux-ready', 'mux-channel-opened']);
  });

  it.each([
    { field: 'authToken', value: 'rotated-token' },
    { field: 'tailscaleHost', value: '100.66.1.83' },
  ] as const)('rebinds a resumed target for a changed $field and only projects the new route', async ({ field, value }) => {
    const { add, listeners } = listenerMock();
    plugin.addListener.mockImplementation(add);
    const oldSnapshot = {
      state: 'mux-ready' as const,
      generation: 'route-old',
      target: factoryTarget,
      route: { mode: 'auto' as const },
      channels: [],
      lastHeartbeatAt: 1,
      lastActivityAt: 1,
      nextRetryAt: null,
      error: null,
      muxReadyPayload,
    };
    plugin.readSnapshot.mockResolvedValue(oldSnapshot);
    plugin.sendCommand.mockResolvedValue({ ok: true, outputs: {} });
    const socket = openAndroidConnectionServiceTransportSocket({
      id: 'host-1',
      createdAt: 1,
      name: 'mac-studio',
      bridgeHost: target.bridgeHost,
      bridgePort: target.bridgePort,
      authToken: target.authToken,
      [field]: value,
      daemonHostId: 'mac-studio',
      sessionName: 'shell',
      authType: 'password',
      tags: [],
      pinned: false,
    }, undefined, { mode: 'reattach' });
    const opened = vi.fn();
    socket.onopen = opened;
    socket.onmessage = vi.fn();

    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(plugin.sendCommand).toHaveBeenCalledWith(expect.objectContaining({
      type: 'bind-target',
      target: expect.objectContaining({
        targetKey: factoryTarget.targetKey,
        [field]: value,
      }),
    }));
    expect(opened).not.toHaveBeenCalled();
    listeners.get('androidConnectionSnapshot')?.({
      ...oldSnapshot,
      generation: 'route-new',
      target: { ...factoryTarget, [field]: value },
    });
    await Promise.resolve();
    expect(opened).toHaveBeenCalledTimes(1);
  });

  it('binds when the native service has no target for the resumed key', async () => {
    const { add } = listenerMock();
    plugin.addListener.mockImplementation(add);
    plugin.readSnapshot.mockResolvedValue({
      state: 'idle',
      generation: null,
      target: null,
      route: null,
      channels: [],
      lastHeartbeatAt: null,
      lastActivityAt: null,
      nextRetryAt: null,
      error: null,
      muxReadyPayload: null,
    });
    plugin.sendCommand.mockResolvedValue({ ok: true, outputs: {} });
    void openAndroidConnectionServiceTransportSocket({
      id: 'host-1',
      createdAt: 1,
      name: 'mac-studio',
      bridgeHost: target.bridgeHost,
      bridgePort: target.bridgePort,
      authToken: target.authToken,
      daemonHostId: 'mac-studio',
      sessionName: 'shell',
      authType: 'password',
      tags: [],
      pinned: false,
    }, undefined, { mode: 'reattach' });

    await new Promise((resolve) => setTimeout(resolve, 0));
    await Promise.resolve();

    expect(plugin.sendCommand).toHaveBeenCalledWith(expect.objectContaining({
      type: 'bind-target',
      target: expect.objectContaining({ targetKey: 'daemon=mac-studio' }),
    }));
  });

  it('does not bind when the resumed snapshot read fails', async () => {
    const { add } = listenerMock();
    plugin.addListener.mockImplementation(add);
    plugin.readSnapshot.mockRejectedValue(new Error('snapshot read unavailable'));
    plugin.sendCommand.mockResolvedValue({ ok: true, outputs: {} });
    void openAndroidConnectionServiceTransportSocket({
      id: 'host-1',
      createdAt: 1,
      name: 'mac-studio',
      bridgeHost: target.bridgeHost,
      bridgePort: target.bridgePort,
      authToken: target.authToken,
      daemonHostId: 'mac-studio',
      sessionName: 'shell',
      authType: 'password',
      tags: [],
      pinned: false,
    }, undefined, { mode: 'reattach' });

    await new Promise((resolve) => setTimeout(resolve, 0));
    await Promise.resolve();

    expect(plugin.sendCommand).not.toHaveBeenCalledWith(expect.objectContaining({
      type: 'bind-target',
    }));
  });

  it('keeps native backoff and does not bind when a resumed target is in backoff-reconnect', async () => {
    const { listeners, add } = listenerMock();
    plugin.addListener.mockImplementation(add);
    plugin.readSnapshot.mockResolvedValue({
      state: 'backoff-reconnect',
      generation: null,
      target: factoryTarget,
      route: { mode: 'auto' },
      channels: [],
      lastHeartbeatAt: null,
      lastActivityAt: 1,
      nextRetryAt: 2,
      error: { code: 'transport', message: 'recovering' },
      muxReadyPayload: null,
    });
    plugin.sendCommand.mockResolvedValue({ ok: true, outputs: {} });
    const socket = openAndroidConnectionServiceTransportSocket({
      id: 'host-1',
      createdAt: 1,
      name: 'mac-studio',
      bridgeHost: target.bridgeHost,
      bridgePort: target.bridgePort,
      authToken: target.authToken,
      daemonHostId: 'mac-studio',
      sessionName: 'shell',
      authType: 'password',
      tags: [],
      pinned: false,
    }, undefined, { mode: 'reattach' });
    const opened = vi.fn();
    socket.onopen = opened;

    await new Promise((resolve) => setTimeout(resolve, 0));
    await Promise.resolve();

    expect(plugin.sendCommand).not.toHaveBeenCalledWith(expect.objectContaining({
      type: 'bind-target',
    }));
    expect(socket.readyState).toBe(WebSocket.CLOSED);

    // Native recovers on its own; the reattached projection restores exactly once.
    listeners.get('androidConnectionServerFrame')?.({
      targetKey: factoryTarget.targetKey,
      type: 'mux-ready',
      generation: 'g-recovered',
      receivedAt: 3,
      payload: muxReadyPayload,
    });
    await Promise.resolve();
    listeners.get('androidConnectionServerFrame')?.({
      targetKey: factoryTarget.targetKey,
      type: 'mux-ready',
      generation: 'g-recovered',
      receivedAt: 4,
      payload: muxReadyPayload,
    });
    await Promise.resolve();

    expect(opened).toHaveBeenCalledTimes(1);
  });

  it('still reaches the native owner for an explicit config change even when a target is bound', async () => {
    const { add } = listenerMock();
    plugin.addListener.mockImplementation(add);
    plugin.readSnapshot.mockResolvedValue({
      state: 'mux-ready',
      generation: 'g-live',
      target: factoryTarget,
      route: { mode: 'auto' },
      channels: [{ channelId: 'channel-1', state: 'open', sessionName: 'shell' }],
      lastHeartbeatAt: 1,
      lastActivityAt: 1,
      nextRetryAt: null,
      error: null,
      muxReadyPayload,
    });
    plugin.sendCommand.mockResolvedValue({ ok: true, outputs: {} });
    void openAndroidConnectionServiceTransportSocket({
      id: 'host-1',
      createdAt: 1,
      name: 'mac-studio',
      bridgeHost: target.bridgeHost,
      bridgePort: target.bridgePort,
      authToken: target.authToken,
      daemonHostId: 'mac-studio',
      sessionName: 'shell',
      authType: 'password',
      tags: [],
      pinned: false,
    });

    await new Promise((resolve) => setTimeout(resolve, 0));
    await Promise.resolve();

    // Default opens are typed connect/config path; the native owner still
    // receives the bind so it can apply its own equality/replacement policy.
    expect(plugin.sendCommand).toHaveBeenCalledWith(expect.objectContaining({
      type: 'bind-target',
      target: expect.objectContaining({ targetKey: 'daemon=mac-studio' }),
    }));
  });

  it('maps channel frames to typed service commands without owning transport', () => {
    const socket = new AndroidConnectionServiceTransportSocket(target);
    socket.send(JSON.stringify({
      type: 'mux-channel-message',
      payload: {
        channelId: 'channel-1',
        message: { type: 'buffer-sync-request', payload: { startIndex: 0, endIndex: 10 } },
      },
    }));
    expect(plugin.sendCommand).toHaveBeenCalledWith({
      type: 'channel-message',
      targetKey: 'daemon:mac-studio',
      channelId: 'channel-1',
      message: expect.objectContaining({ type: 'buffer-sync-request' }),
    });
    expect(plugin.sendCommand).not.toHaveBeenCalledWith(expect.objectContaining({
      type: 'bind-target',
    }));
  });

  it('maps mux-target-message frames to typed service commands without closing the transport', () => {
    const socket = new AndroidConnectionServiceTransportSocket(target);
    socket.send(JSON.stringify({
      type: 'mux-target-message',
      payload: {
        requestId: 'request-1',
        message: { type: 'list-sessions' },
      },
    }));

    expect(plugin.sendCommand).toHaveBeenCalledWith({
      type: 'target-message',
      targetKey: 'daemon:mac-studio',
      requestId: 'request-1',
      message: { type: 'list-sessions' },
    });
    expect(socket.readyState).not.toBe(WebSocket.CLOSED);
  });

  it('carries inline mux-channel-open options into the native open-channel command', () => {
    const socket = new AndroidConnectionServiceTransportSocket(target);
    socket.send(JSON.stringify({
      type: 'mux-channel-open',
      payload: {
        channelId: 'channel-1',
        sessionName: 'default',
        backend: 'tmux',
        cols: 56,
        widthMode: 'adaptive-phone',
        bodySubscribed: true,
      },
    }));

    expect(plugin.sendCommand).toHaveBeenCalledWith({
      type: 'open-channel',
      targetKey: 'daemon:mac-studio',
      channelId: 'channel-1',
      sessionName: 'default',
      options: {
        backend: 'tmux',
        cols: 56,
        widthMode: 'adaptive-phone',
        bodySubscribed: true,
      },
    });
  });

  it('preserves exact-open identity options at the native socket entry', () => {
    const socket = new AndroidConnectionServiceTransportSocket(target);
    socket.send(JSON.stringify({
      type: 'mux-channel-open',
      payload: {
        channelId: 'channel-exact',
        sessionName: 'shell',
        expectedSessionIdentity: 'rex:v1:block-1',
        existingOnly: true,
      },
    }));

    expect(plugin.sendCommand).toHaveBeenCalledWith({
      type: 'open-channel',
      targetKey: 'daemon:mac-studio',
      channelId: 'channel-exact',
      sessionName: 'shell',
      options: {
        expectedSessionIdentity: 'rex:v1:block-1',
        existingOnly: true,
      },
    });
  });

  it('ignores events projected for a different target', async () => {
    const { listeners, add } = listenerMock();
    plugin.addListener.mockImplementation(add);
    const socket = new AndroidConnectionServiceTransportSocket(target);
    const opened = vi.fn();
    socket.onopen = opened;

    await socket.start();
    listeners.get('androidConnectionSnapshot')?.({
      state: 'mux-ready',
      generation: 'other-generation',
      target: {
        ...target,
        targetKey: 'daemon:other',
      },
      route: { mode: 'auto' },
      channels: [],
      lastHeartbeatAt: null,
      lastActivityAt: 2,
      nextRetryAt: null,
      error: null,
    });
    listeners.get('androidConnectionServerFrame')?.({
      targetKey: 'daemon:other',
      type: 'mux-ready',
      generation: 'other-generation',
      receivedAt: 2,
      payload: {},
    });

    expect(opened).not.toHaveBeenCalled();
    expect(socket.readyState).toBe(WebSocket.CONNECTING);
  });

  it('routes auth terminal errors as close events instead of scheduling reconnect', async () => {
    const { listeners, add } = listenerMock();
    plugin.addListener.mockImplementation(add);
    const socket = new AndroidConnectionServiceTransportSocket(target);
    const closed = vi.fn();
    socket.onclose = closed;

    await socket.start();
    listeners.get('androidConnectionSnapshot')?.({
      state: 'authentication-error',
      generation: null,
      target,
      route: { mode: 'auto' },
      channels: [],
      lastHeartbeatAt: null,
      lastActivityAt: 3,
      nextRetryAt: null,
      error: { code: 'authentication', message: '401 unauthorized' },
    });

    expect(closed).toHaveBeenCalledWith(expect.objectContaining({ code: 4001 }));
    expect(socket.readyState).toBe(WebSocket.CLOSED);
  });

  it('projects bind-target rejection into the service socket error chain', async () => {
    const { add } = listenerMock();
    plugin.addListener.mockImplementation(add);
    plugin.readSnapshot.mockResolvedValue({
      state: 'connecting',
      generation: null,
      target,
      route: { mode: 'auto' },
      channels: [],
      lastHeartbeatAt: null,
      lastActivityAt: 1,
      nextRetryAt: null,
      error: null,
      muxReadyPayload: null,
    });
    plugin.sendCommand.mockResolvedValue({ ok: false, error: 'target not authorized' });
    const socket = openAndroidConnectionServiceTransportSocket({
      id: 'host-1',
      createdAt: 1,
      name: 'mac-studio',
      bridgeHost: target.bridgeHost,
      bridgePort: target.bridgePort,
      authToken: target.authToken,
      daemonHostId: 'mac-studio',
      sessionName: 'shell',
      authType: 'password',
      tags: [],
      pinned: false,
    });
    const closed = vi.fn();
    socket.onclose = closed;
    socket.onerror = vi.fn();

    await new Promise((resolve) => setTimeout(resolve, 0));
    await Promise.resolve();

    expect(plugin.sendCommand).toHaveBeenCalledWith({
      type: 'bind-target',
      target: expect.objectContaining({ targetKey: 'daemon=mac-studio' }),
    });
    expect(closed).toHaveBeenCalledWith(expect.objectContaining({
      code: 4000,
      reason: 'bind-target rejected by connection service',
    }));
  });

  it('stops before bind when the connection admission gate rejects', async () => {
    const { add } = listenerMock();
    plugin.addListener.mockImplementation(add);
    dagpipe.runDagpipeConnection.mockResolvedValue({
      ok: false,
      error: 'connection admission denied',
    });
    const socket = openAndroidConnectionServiceTransportSocket({
      id: 'host-1',
      createdAt: 1,
      name: 'mac-studio',
      bridgeHost: target.bridgeHost,
      bridgePort: target.bridgePort,
      authToken: target.authToken,
      daemonHostId: 'mac-studio',
      sessionName: 'shell',
      authType: 'password',
      tags: [],
      pinned: false,
    });
    const closed = vi.fn();
    socket.onclose = closed;
    socket.onerror = vi.fn();

    await new Promise((resolve) => setTimeout(resolve, 0));
    await Promise.resolve();

    expect(plugin.sendCommand).not.toHaveBeenCalledWith(expect.objectContaining({
      type: 'bind-target',
    }));
    expect(closed).toHaveBeenCalledWith(expect.objectContaining({
      code: 4000,
      reason: 'dagpipe client admission rejected: connection admission denied',
    }));
  });

  it('stops before bind when the buffer management admission gate rejects', async () => {
    const { add } = listenerMock();
    plugin.addListener.mockImplementation(add);
    dagpipe.runDagpipeBufferManagement.mockResolvedValue({
      ok: false,
      error: 'buffer management admission denied',
    });
    const socket = openAndroidConnectionServiceTransportSocket({
      id: 'host-1',
      createdAt: 1,
      name: 'mac-studio',
      bridgeHost: target.bridgeHost,
      bridgePort: target.bridgePort,
      authToken: target.authToken,
      daemonHostId: 'mac-studio',
      sessionName: 'shell',
      authType: 'password',
      tags: [],
      pinned: false,
    });
    const closed = vi.fn();
    socket.onclose = closed;
    socket.onerror = vi.fn();

    await new Promise((resolve) => setTimeout(resolve, 0));
    await Promise.resolve();

    expect(plugin.sendCommand).not.toHaveBeenCalledWith(expect.objectContaining({
      type: 'bind-target',
    }));
    expect(closed).toHaveBeenCalledWith(expect.objectContaining({
      code: 4000,
      reason: 'dagpipe client admission rejected: buffer management admission denied',
    }));
  });

  it('stops before bind when the buffer render admission gate rejects', async () => {
    const { add } = listenerMock();
    plugin.addListener.mockImplementation(add);
    dagpipe.runDagpipeBufferRender.mockResolvedValue({
      ok: false,
      error: 'buffer render admission denied',
    });
    const socket = openAndroidConnectionServiceTransportSocket({
      id: 'host-1',
      createdAt: 1,
      name: 'mac-studio',
      bridgeHost: target.bridgeHost,
      bridgePort: target.bridgePort,
      authToken: target.authToken,
      daemonHostId: 'mac-studio',
      sessionName: 'shell',
      authType: 'password',
      tags: [],
      pinned: false,
    });
    const closed = vi.fn();
    socket.onclose = closed;
    socket.onerror = vi.fn();

    await new Promise((resolve) => setTimeout(resolve, 0));
    await Promise.resolve();

    expect(plugin.sendCommand).not.toHaveBeenCalledWith(expect.objectContaining({
      type: 'bind-target',
    }));
    expect(closed).toHaveBeenCalledWith(expect.objectContaining({
      code: 4000,
      reason: 'dagpipe client admission rejected: buffer render admission denied',
    }));
  });

  it('stops before bind when the input dispatch admission gate rejects', async () => {
    const { add } = listenerMock();
    plugin.addListener.mockImplementation(add);
    dagpipe.runDagpipeInputDispatch.mockResolvedValue({
      ok: false,
      error: 'input dispatch admission denied',
    });
    const socket = openAndroidConnectionServiceTransportSocket({
      id: 'host-1',
      createdAt: 1,
      name: 'mac-studio',
      bridgeHost: target.bridgeHost,
      bridgePort: target.bridgePort,
      authToken: target.authToken,
      daemonHostId: 'mac-studio',
      sessionName: 'shell',
      authType: 'password',
      tags: [],
      pinned: false,
    });
    const closed = vi.fn();
    socket.onclose = closed;
    socket.onerror = vi.fn();

    await new Promise((resolve) => setTimeout(resolve, 0));
    await Promise.resolve();

    expect(plugin.sendCommand).not.toHaveBeenCalledWith(expect.objectContaining({
      type: 'bind-target',
    }));
    expect(closed).toHaveBeenCalledWith(expect.objectContaining({
      code: 4000,
      reason: 'dagpipe client admission rejected: input dispatch admission denied',
    }));
  });

  it('projects startup failure into the service socket error chain', async () => {
    plugin.addListener.mockRejectedValue(new Error('bridge unavailable'));
    const socket = openAndroidConnectionServiceTransportSocket({
      id: 'host-1',
      createdAt: 1,
      name: 'mac-studio',
      bridgeHost: target.bridgeHost,
      bridgePort: target.bridgePort,
      authToken: target.authToken,
      daemonHostId: 'mac-studio',
      sessionName: 'shell',
      authType: 'password',
      tags: [],
      pinned: false,
    });
    const closed = vi.fn();
    socket.onclose = closed;
    socket.onerror = vi.fn();

    await new Promise((resolve) => setTimeout(resolve, 0));
    await Promise.resolve();

    expect(closed).toHaveBeenCalledWith(expect.objectContaining({
      code: 4000,
      reason: 'connection service startup failed: bridge unavailable',
    }));
  });

  it('projects auto rtc-direct path, endpoint and selected ICE pair from native snapshot', async () => {
    const { add } = listenerMock();
    plugin.addListener.mockImplementation(add);
    plugin.readSnapshot.mockResolvedValue({
      state: 'healthy',
      generation: 'g-rtc-direct-diag',
      target,
      route: { mode: 'auto' },
      channels: [],
      lastHeartbeatAt: 12,
      lastActivityAt: 12,
      nextRetryAt: null,
      error: null,
      muxReadyPayload,
      resolvedPath: 'rtc-direct',
      resolvedRelayTransport: 'direct',
      resolvedEndpoint: 'relay.example',
      selectedIcePair: {
        roundTripTimeMs: 12,
        local: { candidateType: 'srflx', address: '203.0.113.5', port: 5000, protocol: 'udp' },
        remote: { candidateType: 'srflx', address: '198.51.100.7', port: 4000, protocol: 'udp' },
      },
    });
    const socket = new AndroidConnectionServiceTransportSocket(target);
    await socket.start();
    socket.onopen = vi.fn();
    await Promise.resolve();

    expect(socket.getDiagnostics()).toEqual(expect.objectContaining({
      mode: 'webrtc',
      resolvedPath: 'rtc-direct',
      resolvedRelayTransport: 'direct',
      resolvedEndpoint: 'relay.example',
      selectedIcePair: expect.objectContaining({
        local: expect.objectContaining({ candidateType: 'srflx', address: '203.0.113.5' }),
        remote: expect.objectContaining({ candidateType: 'srflx', address: '198.51.100.7' }),
      }),
    }));
  });

  it('projects auto rtc-relay path and turn metadata from native snapshot', async () => {
    const { add } = listenerMock();
    plugin.addListener.mockImplementation(add);
    plugin.readSnapshot.mockResolvedValue({
      state: 'healthy',
      generation: 'g-rtc-relay-diag',
      target,
      route: { mode: 'auto' },
      channels: [],
      lastHeartbeatAt: 13,
      lastActivityAt: 13,
      nextRetryAt: null,
      error: null,
      muxReadyPayload,
      resolvedPath: 'rtc-relay',
      resolvedRelayTransport: 'turn',
      resolvedEndpoint: 'relay.example',
      selectedIcePair: {
        local: { candidateType: 'relay', address: '203.0.113.6', port: 5011, protocol: 'udp', relayProtocol: 'turn' },
        remote: { candidateType: 'relay', address: '198.51.100.8', port: 3478, protocol: 'udp', relayProtocol: 'turn' },
      },
    });
    const socket = new AndroidConnectionServiceTransportSocket(target);
    await socket.start();
    socket.onopen = vi.fn();
    await Promise.resolve();

    expect(socket.getDiagnostics()).toEqual(expect.objectContaining({
      mode: 'webrtc',
      resolvedPath: 'rtc-relay',
      resolvedRelayTransport: 'turn',
      resolvedEndpoint: 'relay.example',
      selectedIcePair: expect.objectContaining({
        local: expect.objectContaining({ candidateType: 'relay', relayProtocol: 'turn' }),
        remote: expect.objectContaining({ candidateType: 'relay', relayProtocol: 'turn' }),
      }),
    }));
  });

  it('projects non-zero native and service buffered bytes into bufferedAmount', async () => {
    const { add } = listenerMock();
    plugin.addListener.mockImplementation(add);
    plugin.readSnapshot.mockResolvedValue({
      state: 'healthy',
      generation: 'g-flow-nonzero',
      target,
      route: { mode: 'auto' },
      channels: [],
      lastHeartbeatAt: 20,
      lastActivityAt: 20,
      nextRetryAt: null,
      error: null,
      muxReadyPayload,
      transportFlow: {
        nativeBufferedBytes: 100_000,
        serviceQueuedBytes: 8_000,
        serviceQueuedFrames: 3,
        backpressured: false,
        sampledAt: 20,
      },
    });
    const socket = new AndroidConnectionServiceTransportSocket(target);
    socket.onopen = vi.fn();
    await socket.start();

    expect(socket.bufferedAmount).toBe(108_000);
    expect(socket.getTransportFlowDiagnostics()).toEqual({
      nativeBufferedBytes: 100_000,
      serviceQueuedBytes: 8_000,
      serviceQueuedFrames: 3,
      backpressured: false,
      sendStalled: false,
      sampledAt: 20,
    });
  });

  it('projects sendStalled and clears it on snapshot update', async () => {
    const { listeners, add } = listenerMock();
    plugin.addListener.mockImplementation(add);
    plugin.readSnapshot.mockResolvedValue({
      state: 'healthy',
      generation: 'g-stalled',
      target,
      route: { mode: 'auto' },
      channels: [],
      lastHeartbeatAt: 30,
      lastActivityAt: 30,
      nextRetryAt: null,
      error: null,
      muxReadyPayload,
      transportFlow: {
        nativeBufferedBytes: 0,
        serviceQueuedBytes: 120,
        serviceQueuedFrames: 2,
        backpressured: false,
        sendStalled: true,
        sampledAt: 30,
      },
    });
    const socket = new AndroidConnectionServiceTransportSocket(target);
    socket.onopen = vi.fn();
    await socket.start();

    expect(socket.getTransportFlowDiagnostics()).toEqual({
      nativeBufferedBytes: 0,
      serviceQueuedBytes: 120,
      serviceQueuedFrames: 2,
      backpressured: false,
      sendStalled: true,
      sampledAt: 30,
    });

    listeners.get('androidConnectionSnapshot')?.({
      state: 'healthy',
      generation: 'g-stalled',
      target,
      route: { mode: 'auto' },
      channels: [],
      lastHeartbeatAt: 31,
      lastActivityAt: 31,
      nextRetryAt: null,
      error: null,
      muxReadyPayload,
      transportFlow: {
        nativeBufferedBytes: 0,
        serviceQueuedBytes: 0,
        serviceQueuedFrames: 0,
        backpressured: false,
        sendStalled: false,
        sampledAt: 31,
      },
    });
    await Promise.resolve();

    expect(socket.getTransportFlowDiagnostics()?.sendStalled).toBe(false);
  });

  it('does not leak an old-generation transport flow into the current generation', async () => {
    const { listeners, add } = listenerMock();
    plugin.addListener.mockImplementation(add);
    plugin.readSnapshot.mockResolvedValue({
      state: 'healthy',
      generation: 'g-old',
      target,
      route: { mode: 'auto' },
      channels: [],
      lastHeartbeatAt: 21,
      lastActivityAt: 21,
      nextRetryAt: null,
      error: null,
      muxReadyPayload,
      transportFlow: {
        nativeBufferedBytes: 200_000,
        serviceQueuedBytes: 16_000,
        serviceQueuedFrames: 4,
        backpressured: true,
        sampledAt: 21,
      },
    });
    const socket = new AndroidConnectionServiceTransportSocket(target);
    socket.onopen = vi.fn();
    await socket.start();
    expect(socket.bufferedAmount).toBe(216_000);

    listeners.get('androidConnectionSnapshot')?.({
      state: 'backoff-reconnect',
      generation: null,
      target,
      route: { mode: 'auto' },
      channels: [],
      lastHeartbeatAt: null,
      lastActivityAt: null,
      nextRetryAt: 30_000,
      error: { code: 'transport', message: 'physical loss' },
      muxReadyPayload: null,
      transportFlow: null,
    });
    listeners.get('androidConnectionSnapshot')?.({
      state: 'connecting',
      generation: 'g-new',
      target,
      route: { mode: 'auto' },
      channels: [],
      lastHeartbeatAt: null,
      lastActivityAt: null,
      nextRetryAt: null,
      error: null,
      muxReadyPayload: null,
      transportFlow: null,
    });
    listeners.get('androidConnectionSnapshot')?.({
      state: 'healthy',
      generation: 'g-new',
      target,
      route: { mode: 'auto' },
      channels: [],
      lastHeartbeatAt: 22,
      lastActivityAt: 22,
      nextRetryAt: null,
      error: null,
      muxReadyPayload,
      transportFlow: {
        nativeBufferedBytes: 1_000,
        serviceQueuedBytes: 0,
        serviceQueuedFrames: 0,
        backpressured: false,
        sampledAt: 22,
      },
    });
    await Promise.resolve();

    expect(socket.bufferedAmount).toBe(1_000);
    expect(socket.getTransportFlowDiagnostics()?.nativeBufferedBytes).toBe(1_000);
  });

  it('reports flowUnknown true when no transport flow observation exists', async () => {
    const { add } = listenerMock();
    plugin.addListener.mockImplementation(add);
    plugin.readSnapshot.mockResolvedValue({
      state: 'healthy',
      generation: 'g-no-flow',
      target,
      route: { mode: 'auto' },
      channels: [],
      lastHeartbeatAt: 30,
      lastActivityAt: 30,
      nextRetryAt: null,
      error: null,
      muxReadyPayload,
      transportFlow: null,
    });
    const socket = new AndroidConnectionServiceTransportSocket(target);
    socket.onopen = vi.fn();
    await socket.start();

    expect(socket.bufferedAmount).toBe(0);
    expect(socket.flowUnknown).toBe(true);
  });
});
