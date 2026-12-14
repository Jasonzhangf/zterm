import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { DEFAULT_BRIDGE_SETTINGS, DEFAULT_TRAVERSAL_PATH_PRIORITY, type BridgeSettings } from '../lib/bridge-settings';
import { buildTraversalPlan } from '../lib/traversal/config';
import { TraversalSocket } from '../lib/traversal/socket';
import { defaultClientControlDirectoryRuntime } from '../lib/client-control-directory-runtime';
import type { Host, Session } from '../lib/types';
import { initialSessionManagerState, reduceSessionAction, type SessionAction, type SessionManagerState } from './session-context-core';
import {
  applySessionActionRuntime,
  applyTransportDiagnosticsRuntime,
  buildTraversalSocketForHostRuntime,
  isSessionTransportActiveRuntime,
  resolvePhysicalBodySubscribedSessionIdsRuntime,
  sendSocketPayloadInfraRuntime,
  shouldUseLegacyWsOverrideForHostRuntime,
} from './session-context-infra-runtime';

vi.mock('../lib/traversal/socket', () => ({
  TraversalSocket: vi.fn(function MockTraversalSocket() {
    return {
      readyState: 0,
      onopen: null,
      onmessage: null,
      onerror: null,
      onclose: null,
      send: vi.fn(),
      close: vi.fn(),
      getDiagnostics: vi.fn(() => ({
        mode: 'auto',
        stage: 'connecting',
        attempts: [],
      })),
    };
  }),
}));

function buildSession(id: string): Session {
  return {
    id,
    hostId: 'host-1',
    connectionName: 'local',
    bridgeHost: '127.0.0.1',
    bridgePort: 3333,
    sessionName: id,
    title: id,
    ws: null,
    state: 'connected',
    hasUnread: false,
    createdAt: 1,
  };
}

function buildState(): SessionManagerState {
  return {
    ...initialSessionManagerState,
    sessions: [buildSession('s1')],
    activeSessionId: 's1',
    liveSessionIds: ['s1'],
  };
}

function buildHost(overrides: Partial<Host> = {}): Host {
  return {
    id: 'host-1',
    createdAt: 1,
    name: 'Mac Studio',
    bridgeHost: '100.66.1.82',
    bridgePort: 3333,
    sessionName: 'zterm',
    authToken: 'token-a',
    authType: 'password',
    tags: [],
    pinned: false,
    ...overrides,
  };
}

function buildRelayBridgeSettings(): BridgeSettings {
  return {
    ...DEFAULT_BRIDGE_SETTINGS,
      transportMode: 'auto',
      traversalPathPriority: DEFAULT_TRAVERSAL_PATH_PRIORITY,
    traversalRelay: {
      relayBaseUrl: 'https://relay.codewhisper.cc:18443/relay',
      accessToken: 'access-1',
      userId: 'user-1',
      username: 'jason',
      deviceId: 'android-1',
      deviceName: 'Android',
      platform: 'android',
      wsDevicesUrl: 'wss://relay.codewhisper.cc:18443/relay/ws/devices',
      wsHostUrl: 'wss://relay.codewhisper.cc:18443/relay/ws/host',
      wsClientUrl: 'wss://relay.codewhisper.cc:18443/relay/ws/client',
      turnUrl: 'turn:relay.codewhisper.cc:3479?transport=udp',
      turnUsername: 'turn-user',
      turnCredential: 'turn-secret',
      updatedAt: 1,
    },
  };
}

function readTraversalSocketConstructorCall() {
  const calls = vi.mocked(TraversalSocket).mock.calls;
  expect(calls).toHaveLength(1);
  return calls[0];
}

describe('applySessionActionRuntime', () => {
  beforeEach(() => {
    vi.mocked(TraversalSocket).mockClear();
    defaultClientControlDirectoryRuntime.clear();
  });

  it.each([
    { bridgeHost: '100.66.1.82' },
    { bridgeHost: '', tailscaleHost: '100.66.1.82' },
    { bridgeHost: '', relayEndpointCandidates: [{ id: 'ts', kind: 'tailscale' as const, host: '100.66.1.82',
        port: 3333, authRequired: true, lastSeenAt: '2026-07-18T00:00:00.000Z' }] },
  ])('opens saved Tailscale alongside RTC without waiting for a stalled Relay directory: %j', async route => {
    const socket = buildTraversalSocketForHostRuntime({
      host: buildHost({ ...route, daemonHostId: 'mac-studio', relayHostId: 'mac-studio', transportMode: 'auto' }),
      bridgeSettings: buildRelayBridgeSettings(), transportRole: 'session',
    });
    await Promise.resolve();
    const [target, settings, options] = readTraversalSocketConstructorCall();
    expect(options).toMatchObject({ requireOpenConfirmation: true, monitorStandby: true });
    expect(buildTraversalPlan(target, settings).candidates.map(c => c.path)).toEqual(
      expect.arrayContaining(['tailscale', 'rtc-direct']));
    socket.close();
  });

  it('uses a directory confirmed before the first dispatch in preference to stale saved candidates', async () => {
    const host = buildHost({
      daemonHostId: 'mac-studio',
      relayHostId: 'mac-studio',
      transportMode: 'auto',
      relayEndpointCandidates: [
        {
          id: 'direct:tailscale:mac-studio',
          kind: 'tailscale',
          host: '100.66.1.82',
          port: 3333,
          authRequired: true,
          lastSeenAt: '2026-07-18T00:00:00.000Z',
        },
        {
          id: 'relay-rtc:mac-studio',
          kind: 'relay-rtc',
          relayHostId: 'mac-studio',
          authRequired: true,
          lastSeenAt: '2026-07-18T00:00:00.000Z',
        },
      ],
    });

    const gatedSocket = buildTraversalSocketForHostRuntime({
      host,
      bridgeSettings: buildRelayBridgeSettings(),
      wsUrl: 'ws://100.66.1.82:3333/?token=legacy',
      transportRole: 'session',
    });

    expect(gatedSocket.readyState).toBe(WebSocket.CONNECTING);
    expect(vi.mocked(TraversalSocket)).not.toHaveBeenCalled();
    const freshEndpoints = [
      {
        id: 'direct:tailscale:mac-studio:fresh',
        kind: 'tailscale' as const,
        host: '100.66.1.83',
        port: 3333,
        authRequired: true,
        authToken: 'fresh-token',
        lastSeenAt: '2026-08-01T00:00:00.000Z',
      },
      {
        id: 'relay-rtc:mac-studio:fresh',
        kind: 'relay-rtc' as const,
        relayHostId: 'mac-studio',
        authRequired: true,
        authToken: 'fresh-token',
        lastSeenAt: '2026-08-01T00:00:00.000Z',
      },
    ];
    const confirmedRelaySettings = {
      ...buildRelayBridgeSettings().traversalRelay!,
      accessToken: 'access-2',
    };
    defaultClientControlDirectoryRuntime.replaceFromDevices([{
      deviceId: 'mac-studio',
      deviceName: 'Mac Studio',
      platform: 'darwin',
      appVersion: '0.1.3',
      updatedAt: '2026-08-01T00:00:00.000Z',
      client: { connected: false, lastSeenAt: '' },
      daemon: {
        connected: true,
        lastSeenAt: '2026-08-01T00:00:00.000Z',
        hostId: 'mac-studio',
        version: '0.1.3',
        endpoints: freshEndpoints,
        sessions: [],
      },
    }], confirmedRelaySettings);
    await Promise.resolve();

    const [target, settings, options] = readTraversalSocketConstructorCall();
    expect(settings.traversalRelay?.accessToken).toBe('access-2');
    expect(options).toMatchObject({
      overrideUrl: undefined,
      autoReconnect: false,
    });
    const plan = buildTraversalPlan(target, settings, options?.overrideUrl);
    expect(plan.candidates.map((candidate) => candidate.path)).toEqual([
      'rtc-direct',
      'tailscale',
      'tailscale',
      'rtc-relay',
    ]);
    expect(plan.candidates[0]).toMatchObject({
      kind: 'rtc',
      endpoint: 'rtc-direct:mac-studio',
      iceTransportPolicy: 'all',
    });
    expect(plan.candidates[1]).toMatchObject({
      kind: 'ws',
      path: 'tailscale',
      endpoint: '100.66.1.83:3333',
    });
    expect(plan.candidates[2]).toMatchObject({
      kind: 'ws',
      path: 'tailscale',
      endpoint: '100.66.1.82:3333',
    });
    expect(plan.candidates[3]).toMatchObject({
      kind: 'rtc',
      endpoint: 'relay:mac-studio',
      iceTransportPolicy: 'relay',
    });
  });

  it('waits for Relay control directory when the target has only relay route evidence', async () => {
    const host = buildHost({
      bridgeHost: '',
      daemonHostId: 'mac-studio',
      relayHostId: 'mac-studio',
      transportMode: 'webrtc',
      relayEndpointCandidates: [
        {
          id: 'relay-rtc:mac-studio',
          kind: 'relay-rtc',
          relayHostId: 'mac-studio',
          authRequired: true,
          lastSeenAt: '2026-07-18T00:00:00.000Z',
        },
      ],
    });

    const gatedSocket = buildTraversalSocketForHostRuntime({
      host,
      bridgeSettings: buildRelayBridgeSettings(),
      transportRole: 'session',
    });

    expect(gatedSocket.readyState).toBe(WebSocket.CONNECTING);
    expect(vi.mocked(TraversalSocket)).not.toHaveBeenCalled();
    const confirmedRelaySettings = {
      ...buildRelayBridgeSettings().traversalRelay!,
      accessToken: 'access-2',
    };
    defaultClientControlDirectoryRuntime.replaceFromDevices([{
      deviceId: 'mac-studio',
      deviceName: 'Mac Studio',
      platform: 'darwin',
      appVersion: '0.1.3',
      updatedAt: '2026-08-01T00:00:00.000Z',
      client: { connected: false, lastSeenAt: '' },
      daemon: {
        connected: true,
        lastSeenAt: '2026-08-01T00:00:00.000Z',
        hostId: 'mac-studio',
        version: '0.1.3',
        endpoints: host.relayEndpointCandidates,
        sessions: [],
      },
    }], confirmedRelaySettings);
    await Promise.resolve();

    const [target, settings, options] = readTraversalSocketConstructorCall();
    expect(settings.traversalRelay?.accessToken).toBe('access-2');
    expect(options).toMatchObject({
      overrideUrl: undefined,
      autoReconnect: false,
    });
    const plan = buildTraversalPlan(target, settings, options?.overrideUrl);
    expect(plan.candidates.map((candidate) => candidate.path)).toEqual([
      'rtc-direct',
      'rtc-relay',
    ]);
    expect(plan.candidates[0]).toMatchObject({
      kind: 'rtc',
      path: 'rtc-direct',
      endpoint: 'rtc-direct:mac-studio',
      iceTransportPolicy: 'all',
      iceServers: expect.arrayContaining([{ urls: 'stun:relay.codewhisper.cc:3479' }]),
    });
  });

  it('opens a saved direct daemon immediately when identity has no Relay route evidence', () => {
    buildTraversalSocketForHostRuntime({
      host: buildHost({
        daemonHostId: 'saved-mac-studio',
        relayHostId: undefined,
        relayEndpointCandidates: [],
        signalUrl: undefined,
        transportMode: 'auto',
      }),
      bridgeSettings: buildRelayBridgeSettings(),
      wsUrl: 'ws://100.66.1.82:3333/?token=direct',
      transportRole: 'session',
    });

    const [target, , options] = readTraversalSocketConstructorCall();
    expect(target).toMatchObject({
      bridgeHost: '100.66.1.82',
    });
    expect(options).toMatchObject({
      autoReconnect: false,
    });
  });

  it('keeps wsUrl override only for legacy non-relay hosts', () => {
    buildTraversalSocketForHostRuntime({
      host: buildHost({
        daemonHostId: undefined,
        relayHostId: undefined,
        relayEndpointCandidates: [],
        signalUrl: undefined,
        transportMode: 'auto',
      }),
      bridgeSettings: {
        ...DEFAULT_BRIDGE_SETTINGS,
        transportMode: 'auto',
      },
      wsUrl: 'ws://127.0.0.1:3333/?token=legacy',
      transportRole: 'control',
    });

    const [, , options] = readTraversalSocketConstructorCall();
    expect(options?.overrideUrl).toBe('ws://127.0.0.1:3333/?token=legacy&ztermTransport=control');
  });

  it('treats relay route identity as incompatible with legacy wsUrl override', () => {
    expect(shouldUseLegacyWsOverrideForHostRuntime(buildHost({
      relayEndpointCandidates: [{
        id: 'relay-rtc:mac-studio',
        kind: 'relay-rtc',
        relayHostId: 'mac-studio',
        authRequired: true,
        lastSeenAt: '2026-07-18T00:00:00.000Z',
      }],
    }))).toBe(false);
    expect(shouldUseLegacyWsOverrideForHostRuntime(buildHost({
      relayEndpointCandidates: [],
      daemonHostId: undefined,
      relayHostId: undefined,
      signalUrl: undefined,
      transportMode: 'auto',
    }))).toBe(true);
  });

  it('does not dispatch when reducer returns the same state object', () => {
    const state = buildState();
    const stateRef = { current: state };
    const dispatch = vi.fn();
    const action: SessionAction = {
      type: 'UPDATE_SESSION',
      id: 's1',
      updates: {
        state: 'connected',
        title: 's1',
      },
    };

    const changed = applySessionActionRuntime({
      stateRef,
      action,
      reduceSessionAction,
      dispatch,
    });

    expect(changed).toBe(false);
    expect(stateRef.current).toBe(state);
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('dispatches when reducer produces a new state object', () => {
    const state = buildState();
    const stateRef = { current: state };
    const dispatch = vi.fn();
    const action: SessionAction = {
      type: 'UPDATE_SESSION',
      id: 's1',
      updates: {
        title: 'renamed',
      },
    };

    const changed = applySessionActionRuntime({
      stateRef,
      action,
      reduceSessionAction,
      dispatch,
    });

    expect(changed).toBe(true);
    expect(stateRef.current).not.toBe(state);
    expect(stateRef.current.sessions[0]?.title).toBe('renamed');
    expect(dispatch).toHaveBeenCalledOnce();
    expect(dispatch).toHaveBeenCalledWith(action);
  });

  it('treats the active session as transport-active even before live pane ids catch up', () => {
    const state: SessionManagerState = {
      ...initialSessionManagerState,
      sessions: [buildSession('s1'), buildSession('s2')],
      activeSessionId: 's2',
      liveSessionIds: ['s1'],
      liveSessionIdsExplicit: true,
    };
    const stateRef = { current: state };

    expect(isSessionTransportActiveRuntime({ sessionId: 's2', stateRef })).toBe(true);
    expect(isSessionTransportActiveRuntime({ sessionId: 's1', stateRef })).toBe(true);
    expect(isSessionTransportActiveRuntime({ sessionId: 'missing', stateRef })).toBe(false);
  });

  it('can suppress active terminal body push without closing live pane subscriptions', () => {
    expect([...resolvePhysicalBodySubscribedSessionIdsRuntime({
      activeSessionId: 's1',
      liveSessionIds: ['s2', 's2', ''],
      activeBodySubscriptionSuppressed: false,
    })]).toEqual(['s1', 's2']);

    expect([...resolvePhysicalBodySubscribedSessionIdsRuntime({
      activeSessionId: 's1',
      liveSessionIds: ['s2'],
      activeBodySubscriptionSuppressed: true,
    })]).toEqual(['s2']);
  });
});

describe('sendSocketPayloadInfraRuntime lane classification', () => {
  it('routes bulk client frames and binary payloads to bulk while control frames stay on control', () => {
    const sent: Array<{ data: string | ArrayBuffer; lane?: string }> = [];
    const ws = {
      readyState: WebSocket.OPEN,
      onopen: null,
      onmessage: null,
      onerror: null,
      onclose: null,
      send: (data: string | ArrayBuffer, lane?: string) => {
        sent.push({ data, lane });
      },
      close: vi.fn(),
    } as unknown as Parameters<typeof sendSocketPayloadInfraRuntime>[0]['ws'];
    const recordSessionTx = vi.fn();

    sendSocketPayloadInfraRuntime({
      sessionId: 's1',
      ws,
      data: JSON.stringify({
        type: 'mux-channel-message',
        payload: { message: { type: 'input', payload: 'ls' } },
      }),
      recordSessionTx,
    });
    sendSocketPayloadInfraRuntime({
      sessionId: 's1',
      ws,
      data: JSON.stringify({
        type: 'mux-channel-message',
        payload: { message: { type: 'file-upload-chunk', payload: {} } },
      }),
      recordSessionTx,
    });
    sendSocketPayloadInfraRuntime({
      sessionId: 's1',
      ws,
      data: new ArrayBuffer(8),
      recordSessionTx,
    });

    expect(sent.map((entry) => entry.lane)).toEqual(['control', 'bulk', 'bulk']);
    expect(recordSessionTx).toHaveBeenCalledTimes(3);
  });
});

describe('applyTransportDiagnosticsRuntime', () => {
  it('projects a control-directory wait into Session lifecycle truth before data transport opens', () => {
    const updateSessionSync = vi.fn();
    applyTransportDiagnosticsRuntime({
      sessionId: 's1',
      socket: {
        readyState: WebSocket.CONNECTING,
        onopen: null,
        onmessage: null,
        onerror: null,
        onclose: null,
        send: vi.fn(),
        close: vi.fn(),
        reportFailure: vi.fn(),
        getDiagnostics: () => ({
          mode: 'auto',
          stage: 'connecting',
          reason: 'waiting for confirmed control directory',
          attempts: [],
        }),
      },
      updateSessionSync,
    });

    expect(updateSessionSync).toHaveBeenCalledWith('s1', expect.objectContaining({
      lastConnectStage: 'connecting',
      lastError: 'waiting for confirmed control directory',
    }));
  });
});

describe('buildTraversalSocketForHostRuntime direct fallback after network change', () => {
  it('keeps Android service routing outside the platform-neutral transport runtime', () => {
    const source = readFileSync(resolve(import.meta.dirname, 'session-context-infra-runtime.ts'), 'utf8');

    expect(source).not.toContain('openAndroidConnectionServiceTransportSocket');
    expect(source).not.toContain("Capacitor.getPlatform() === 'android'");
  });

  it('keeps successfully-connected direct endpoints as fallback candidates when the control directory entry is stale', () => {
    const host = buildHost({
      daemonHostId: 'mac-studio',
      transportMode: 'auto',
      // 成功连接过的直连 IP（网络切换后 daemon 侧 IP 未变，仍可达）
      bridgeHost: '192.168.1.50',
      tailscaleHost: '100.66.1.50',
      ipv4Host: '192.168.1.50',
      authToken: 'token-a',
    });
    // 目录 entry 存在（daemon 注册过 relay），但 endpoints 是切换前的旧值
    defaultClientControlDirectoryRuntime.replaceFromDevices([{
      deviceId: 'mac-studio',
      deviceName: 'Mac Studio',
      platform: 'darwin',
      appVersion: '0.1.3',
      updatedAt: '2026-07-18T00:00:00.000Z',
      client: { connected: false, lastSeenAt: '' },
      daemon: {
        connected: true,
        lastSeenAt: '2026-07-18T00:00:00.000Z',
        hostId: 'mac-studio',
        version: '0.1.3',
        endpoints: [{
          id: 'direct:tailscale:mac-studio:old',
          kind: 'tailscale' as const,
          host: '100.66.1.82',
          port: 3333,
          authRequired: true,
          lastSeenAt: '2026-07-18T00:00:00.000Z',
        }],
        sessions: [],
      },
    }], buildRelayBridgeSettings().traversalRelay);

    const socket = buildTraversalSocketForHostRuntime({
      host,
      bridgeSettings: buildRelayBridgeSettings(),
      transportRole: 'session',
    });
    expect(socket.readyState).toBe(WebSocket.CONNECTING);
    const [target, settings, options] = readTraversalSocketConstructorCall();
    const plan = buildTraversalPlan(target, settings, options?.overrideUrl);

    // 修复后：候选应保留成功连接过的直连 IP 作为兜底，目录 stale 时仍可直连恢复
    expect(plan.candidates.map((candidate) => candidate.path)).toContain('tailscale');
    expect(plan.candidates.some((candidate) => (
      candidate.path === 'tailscale' && candidate.endpoint.includes('100.66.1.50')
    ))).toBe(true);
  });
});
