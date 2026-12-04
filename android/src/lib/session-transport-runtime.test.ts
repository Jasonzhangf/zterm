import { describe, expect, it, vi } from 'vitest';
import type { Host } from './types';
import {
  buildTransportRouteCandidateKey,
  isSessionTransportRouteCompatible,
  retireIncompatibleTargetTransport,
  buildTransportTargetKey,
  clearSessionSupersededSockets,
  createSessionTransportRuntimeStore,
  getSessionTargetTerminalTransport,
  getSessionTargetTerminalMuxReady,
  getSessionTargetControlTransport,
  getSessionTargetTransportRuntime,
  getSessionTransportTargetKey,
  getTargetTerminalTransport,
  getTargetTransportTraversalDiagnostics,
  getTargetControlTransport,
  getTargetTransportRuntime,
  listTargetTransportRuntimes,
  getSessionTransportHost,
  getSessionTransportResource,
  getSessionTransportRuntime,
  getSessionTransportSocket,
  moveSessionTransportSocketToSuperseded,
  removeSessionTransportRuntime,
  setSessionTargetTerminalMuxReady,
  setSessionTargetControlTransport,
  setTargetControlTransport,
  setTargetTerminalTransport,
  setSessionTransportSocket,
  upsertSessionTransportRuntime,
} from './session-transport-runtime';
import {
  ensureSessionTerminalChannel,
  getOpeningSessionTerminalChannelsForTarget,
  getSessionIdForTerminalChannel,
  getSessionTerminalChannel,
  getTerminalChannelsForTarget,
  removeSessionTerminalChannel,
  setSessionChannelBodySubscribed,
  updateSessionTerminalChannelState,
} from './terminal-channel-mux-runtime';
import { createClientDaemonConnection } from './client-daemon-connection';

function makeHost(overrides?: Partial<Host>): Host {
  return {
    id: 'host-1',
    createdAt: 1,
    name: 'conn',
    bridgeHost: '100.64.0.1',
    bridgePort: 3333,
    sessionName: 'alpha',
    authToken: 'token-a',
    authType: 'password',
    tags: [],
    pinned: false,
    ...overrides,
  };
}

function makeSocket(name: string) {
  return {
    name,
    readyState: 1,
    closeCalls: 0,
    send() {},
    close() {
      this.closeCalls += 1;
      this.readyState = 3;
    },
    getDiagnostics() {
      return { transport: 'ws', reason: null };
    },
  };
}

describe('session transport runtime store', () => {
  it('keeps host endpoint in stable target key truth when no daemon identity exists', () => {
    expect(buildTransportTargetKey(makeHost())).toContain('host=100.64.0.1');
    expect(buildTransportTargetKey(makeHost())).toContain('port=3333');
    expect(buildTransportTargetKey(makeHost({ bridgePort: 4444 }))).not.toBe(buildTransportTargetKey(makeHost()));
    expect(buildTransportTargetKey(makeHost({ authToken: 'token-b' }))).toBe(buildTransportTargetKey(makeHost()));
  });

  it('separates stable daemon target identity from route candidate identity', () => {
    const directOnly = makeHost({
      transportMode: 'websocket',
      daemonHostId: 'mac-studio',
      tailscaleHost: '100.66.1.82',
      relayHostId: undefined,
      relayEndpointCandidates: [],
    });
    const relayAware = makeHost({
      transportMode: 'auto',
      daemonHostId: 'mac-studio',
      relayHostId: 'mac-studio',
      tailscaleHost: '100.66.1.82',
      relayEndpointCandidates: [
        {
          id: 'direct:tailscale:mac-studio',
          kind: 'tailscale',
          host: '100.66.1.82',
          port: 3333,
          authRequired: true,
          lastSeenAt: '2026-07-20T00:00:00.000Z',
        },
        {
          id: 'relay-rtc:mac-studio',
          kind: 'relay-rtc',
          relayHostId: 'mac-studio',
          authRequired: true,
          lastSeenAt: '2026-07-20T00:00:00.000Z',
        },
      ],
    });

    expect(buildTransportTargetKey(relayAware)).toBe(buildTransportTargetKey(directOnly));
    expect(buildTransportRouteCandidateKey(relayAware)).not.toBe(buildTransportRouteCandidateKey(directOnly));
  });

  it('ignores cross-path ordering and display metadata when comparing routes', () => {
    const [firstLan, secondLan] = ['192.168.50.10', '192.168.50.11'].map(host => ({
      id: `lan:${host}`, kind: 'lan' as const, host, port: 3333,
      authRequired: true, lastSeenAt: '2026-12-03T00:00:00Z',
    }));
    const tailscale = { ...firstLan, id: 'tailscale', kind: 'tailscale' as const, host: '100.64.0.1' };
    const host = makeHost({ daemonHostId: 'studio', relayEndpointCandidates: [firstLan, tailscale, secondLan] });
    const reordered = {
      ...host,
      name: 'Renamed host',
      relayEndpointCandidates: [tailscale, firstLan, secondLan].map(candidate => ({
        ...candidate, lastSeenAt: '2026-12-03T01:00:00Z',
      })),
    };

    expect(buildTransportRouteCandidateKey(reordered)).toBe(buildTransportRouteCandidateKey(host));
    expect(host.relayEndpointCandidates).toEqual([firstLan, tailscale, secondLan]);
  });

  it('does not reuse a direct target runtime for an explicit WebRTC session', () => {
    const directTarget = makeHost({
      daemonHostId: 'mac-studio',
      transportMode: 'websocket',
    });
    const relayTarget = makeHost({
      daemonHostId: 'mac-studio',
      transportMode: 'webrtc',
    });

    expect(buildTransportTargetKey(relayTarget)).not.toBe(buildTransportTargetKey(directTarget));
  });

  it('does not churn target keys when only relay directory lastSeenAt changes', () => {
    const base = makeHost({
      transportMode: 'auto',
      daemonHostId: 'mac-studio',
      relayHostId: 'mac-studio',
      relayEndpointCandidates: [
        {
          id: 'relay-rtc:mac-studio',
          kind: 'relay-rtc',
          relayHostId: 'mac-studio',
          authRequired: true,
          lastSeenAt: '2026-07-20T00:00:00.000Z',
        },
      ],
    });

    expect(buildTransportTargetKey(base)).toBe(buildTransportTargetKey({
      ...base,
      relayEndpointCandidates: [
        {
          ...base.relayEndpointCandidates![0],
          lastSeenAt: '2026-07-20T00:10:00.000Z',
        },
      ],
    }));
    expect(buildTransportRouteCandidateKey(base)).toBe(buildTransportRouteCandidateKey({
      ...base,
      relayEndpointCandidates: [
        {
          ...base.relayEndpointCandidates![0],
          lastSeenAt: '2026-07-20T00:10:00.000Z',
        },
      ],
    }));
  });

  it('updates route generation without creating another physical target runtime', () => {
    const store = createSessionTransportRuntimeStore();
    const directHost = makeHost({
      sessionName: 'alpha',
      transportMode: 'websocket',
      daemonHostId: 'mac-studio',
      tailscaleHost: '100.66.1.82',
    });
    const relayAwareHost = makeHost({
      sessionName: 'alpha',
      transportMode: 'auto',
      daemonHostId: 'mac-studio',
      relayHostId: 'mac-studio',
      tailscaleHost: '100.66.1.82',
      relayEndpointCandidates: [{
        id: 'relay-rtc:mac-studio',
        kind: 'relay-rtc',
        relayHostId: 'mac-studio',
        authRequired: true,
        lastSeenAt: '2026-07-20T00:00:00.000Z',
      }],
    });

    upsertSessionTransportRuntime(store, 'session-1', directHost);
    const targetKey = getSessionTransportTargetKey(store, 'session-1')!;
    const routeKey = getTargetTransportRuntime(store, targetKey)?.routeCandidateKey;

    upsertSessionTransportRuntime(store, 'session-1', relayAwareHost);

    expect(store.targets.size).toBe(1);
    expect(getSessionTransportTargetKey(store, 'session-1')).toBe(targetKey);
    expect(getTargetTransportRuntime(store, targetKey)?.routeCandidateKey).not.toBe(routeKey);
    expect(getTargetTransportRuntime(store, targetKey)?.routeGeneration).toBe(1);
  });

  it('retires changed-credential physical resources without putting credentials in target identity', () => {
    const store = createSessionTransportRuntimeStore();
    const host = makeHost({ daemonHostId: 'stable-daemon' });
    upsertSessionTransportRuntime(store, 'session-1', host);
    const targetKey = getSessionTransportTargetKey(store, 'session-1')!;
    const socket = makeSocket('old-auth');
    setTargetTerminalTransport(store, targetKey, socket as any);
    setTargetControlTransport(store, targetKey, socket as any);
    setSessionTargetTerminalMuxReady(store, 'session-1', true);
    ensureSessionTerminalChannel(store.terminalChannels, 'session-1');
    updateSessionTerminalChannelState(store.terminalChannels, 'session-1', 'open');
    const changed = { ...host, authToken: 'new-token' };
    const retired = vi.fn();
    expect(isSessionTransportRouteCompatible(store, 'session-1', changed)).toBe(false);
    retireIncompatibleTargetTransport(store, changed, retired);
    expect(retired).toHaveBeenCalledWith(targetKey);
    expect(socket.closeCalls).toBe(1);
    expect(getSessionTargetTerminalTransport(store, 'session-1')).toBeNull();
    expect(getSessionTargetControlTransport(store, 'session-1')).toBeNull();
    expect(getSessionTargetTerminalMuxReady(store, 'session-1')).toBe(false);
    expect(getSessionTerminalChannel(store.terminalChannels, 'session-1')?.state).toBe('closed');
    expect(buildTransportTargetKey(changed)).toBe(targetKey);
    expect(getSessionTransportHost(store, 'session-1')?.authToken).toBe('token-a');
  });

  it('leaves compatible route resources and directory-only freshness changes untouched', () => {
    const store = createSessionTransportRuntimeStore();
    const host = makeHost({ daemonHostId: 'stable-daemon' });
    upsertSessionTransportRuntime(store, 'session-1', host);
    const key = getSessionTransportTargetKey(store, 'session-1')!;
    const socket = makeSocket('healthy');
    setTargetTerminalTransport(store, key, socket as any);
    const retired = vi.fn();
    const renamedHost = { ...host, name: 'New title' };
    expect(isSessionTransportRouteCompatible(store, 'session-1', renamedHost)).toBe(true);
    retireIncompatibleTargetTransport(store, renamedHost, retired);
    expect(retired).not.toHaveBeenCalled();
    expect(socket.closeCalls).toBe(0);
    expect(getTargetTerminalTransport(store, key)).toBe(socket);
  });

  it('groups same-target sessions under one target runtime while keeping per-session runtime truth', () => {
    const store = createSessionTransportRuntimeStore();

    upsertSessionTransportRuntime(store, 'session-1', makeHost({ sessionName: 'alpha' }));
    upsertSessionTransportRuntime(store, 'session-2', makeHost({ id: 'host-2', sessionName: 'beta' }));

    expect(store.targets.size).toBe(1);
    expect(store.targets.values().next().value?.sessionIds).toEqual(['session-1', 'session-2']);
    expect(getSessionTransportRuntime(store, 'session-1')?.targetKey).toBe(getSessionTransportRuntime(store, 'session-2')?.targetKey);
    expect(getSessionTransportTargetKey(store, 'session-1')).toBe(getSessionTransportRuntime(store, 'session-1')?.targetKey);
    expect(getSessionTransportHost(store, 'session-2')?.sessionName).toBe('beta');
    expect(getSessionTargetTransportRuntime(store, 'session-1')).toBe(getSessionTargetTransportRuntime(store, 'session-2'));
    expect(listTargetTransportRuntimes(store)).toEqual([
      getSessionTargetTransportRuntime(store, 'session-1'),
    ]);
  });

  it('keeps one target-level control transport truth shared by same-target sessions', () => {
    const store = createSessionTransportRuntimeStore();
    upsertSessionTransportRuntime(store, 'session-1', makeHost({ sessionName: 'alpha' }));
    upsertSessionTransportRuntime(store, 'session-2', makeHost({ id: 'host-2', sessionName: 'beta' }));

    const targetKey = getSessionTransportRuntime(store, 'session-1')!.targetKey;
    const controlSocket = makeSocket('control-a');

    setTargetControlTransport(store, targetKey, controlSocket as any);

    expect(getTargetTransportRuntime(store, targetKey)?.controlTransport).toBe(controlSocket);
    expect(getTargetControlTransport(store, targetKey)).toBe(controlSocket);
    expect(getSessionTargetControlTransport(store, 'session-1')).toBe(controlSocket);
    expect(getSessionTargetControlTransport(store, 'session-2')).toBe(controlSocket);
  });

  it('session-side helper can update the shared target control transport without touching per-session sockets', () => {
    const store = createSessionTransportRuntimeStore();
    upsertSessionTransportRuntime(store, 'session-1', makeHost({ sessionName: 'alpha' }));
    upsertSessionTransportRuntime(store, 'session-2', makeHost({ id: 'host-2', sessionName: 'beta' }));

    const sessionSocket = makeSocket('session-a');
    const controlSocket = makeSocket('control-a');

    setSessionTransportSocket(store, 'session-1', sessionSocket as any);
    setSessionTargetControlTransport(store, 'session-2', controlSocket as any);

    expect(getSessionTransportSocket(store, 'session-1')).toBe(sessionSocket);
    expect(getSessionTransportSocket(store, 'session-2')).toBeNull();
    expect(getSessionTargetControlTransport(store, 'session-1')).toBe(controlSocket);
    expect(getSessionTargetControlTransport(store, 'session-2')).toBe(controlSocket);
  });

  it('moves replaced session sockets into superseded truth without affecting siblings', () => {
    const store = createSessionTransportRuntimeStore();
    upsertSessionTransportRuntime(store, 'session-1', makeHost({ sessionName: 'alpha' }));
    upsertSessionTransportRuntime(store, 'session-2', makeHost({ id: 'host-2', sessionName: 'beta' }));

    const socketA = makeSocket('a');
    const socketB = makeSocket('b');
    setSessionTransportSocket(store, 'session-1', socketA as any);
    setSessionTransportSocket(store, 'session-2', socketB as any);

    moveSessionTransportSocketToSuperseded(store, 'session-1');

    expect(getSessionTransportSocket(store, 'session-1')).toBeNull();
    expect(getSessionTransportRuntime(store, 'session-1')?.supersededSockets).toEqual([socketA]);
    expect(getSessionTransportSocket(store, 'session-2')).toBe(socketB);
    expect(getSessionTransportRuntime(store, 'session-2')?.supersededSockets).toEqual([]);
  });

  it('clears superseded sockets and drops empty target runtimes only when the last session leaves', () => {
    const store = createSessionTransportRuntimeStore();
    upsertSessionTransportRuntime(store, 'session-1', makeHost({ sessionName: 'alpha' }));
    upsertSessionTransportRuntime(store, 'session-2', makeHost({ id: 'host-2', sessionName: 'beta' }));

    const socketA = makeSocket('a');
    setSessionTransportSocket(store, 'session-1', socketA as any);
    moveSessionTransportSocketToSuperseded(store, 'session-1');

    expect(clearSessionSupersededSockets(store, 'session-1')).toEqual([socketA]);
    expect(getSessionTransportRuntime(store, 'session-1')?.supersededSockets).toEqual([]);

    removeSessionTransportRuntime(store, 'session-1');
    expect(store.targets.size).toBe(1);
    expect(store.targets.values().next().value?.sessionIds).toEqual(['session-2']);

    removeSessionTransportRuntime(store, 'session-2');
    expect(store.targets.size).toBe(0);
    expect(store.sessions.size).toBe(0);
  });

  it('retains target runtime while control transport exists and drops it only after control closes', () => {
    const store = createSessionTransportRuntimeStore();
    upsertSessionTransportRuntime(store, 'session-1', makeHost({ sessionName: 'alpha' }));

    const targetKey = getSessionTransportRuntime(store, 'session-1')!.targetKey;
    const controlSocket = makeSocket('control-a');

    setTargetControlTransport(store, targetKey, controlSocket as any);
    removeSessionTransportRuntime(store, 'session-1');

    expect(store.sessions.size).toBe(0);
    expect(store.targets.size).toBe(1);
    expect(getTargetTransportRuntime(store, targetKey)?.controlTransport).toBe(controlSocket);

    setTargetControlTransport(store, targetKey, null);

    expect(getTargetTransportRuntime(store, targetKey)).toBeNull();
    expect(store.targets.size).toBe(0);
  });

  it('drops empty old target on session retarget only when that old target has no control transport', () => {
    const store = createSessionTransportRuntimeStore();
    upsertSessionTransportRuntime(store, 'session-1', makeHost({ sessionName: 'alpha' }));

    const oldTargetKey = getSessionTransportRuntime(store, 'session-1')!.targetKey;
    const oldControlSocket = makeSocket('old-control');
    setTargetControlTransport(store, oldTargetKey, oldControlSocket as any);

    upsertSessionTransportRuntime(
      store,
      'session-1',
      makeHost({
        bridgeHost: '100.64.0.2',
        authToken: 'token-b',
        sessionName: 'alpha',
      }),
    );

    const newTargetKey = getSessionTransportRuntime(store, 'session-1')!.targetKey;
    expect(newTargetKey).not.toBe(oldTargetKey);
    expect(getTargetTransportRuntime(store, oldTargetKey)?.sessionIds).toEqual([]);
    expect(getTargetTransportRuntime(store, oldTargetKey)?.controlTransport).toBe(oldControlSocket);
    expect(getTargetTransportRuntime(store, newTargetKey)?.sessionIds).toEqual(['session-1']);

    setTargetControlTransport(store, oldTargetKey, null);

    expect(getTargetTransportRuntime(store, oldTargetKey)).toBeNull();
    expect(getTargetTransportRuntime(store, newTargetKey)?.sessionIds).toEqual(['session-1']);
  });

  it('preserves the active socket across a route candidate update for the same daemon target', () => {
    const store = createSessionTransportRuntimeStore();
    const directHost = makeHost({
      sessionName: 'alpha',
      transportMode: 'websocket',
      daemonHostId: 'mac-studio',
      tailscaleHost: '100.66.1.82',
    });
    const relayAwareHost = makeHost({
      sessionName: 'alpha',
      transportMode: 'auto',
      daemonHostId: 'mac-studio',
      relayHostId: 'mac-studio',
      tailscaleHost: '100.66.1.82',
      relayEndpointCandidates: [{
        id: 'relay-rtc:mac-studio',
        kind: 'relay-rtc',
        relayHostId: 'mac-studio',
        authRequired: true,
        lastSeenAt: '2026-07-20T00:00:00.000Z',
      }],
    });
    const directSocket = makeSocket('direct-open');

    upsertSessionTransportRuntime(store, 'session-1', directHost);
    setSessionTransportSocket(store, 'session-1', directSocket as any);
    const oldTargetKey = getSessionTransportTargetKey(store, 'session-1');

    upsertSessionTransportRuntime(store, 'session-1', relayAwareHost);

    const runtime = getSessionTransportRuntime(store, 'session-1');
    const newTargetKey = getSessionTransportTargetKey(store, 'session-1');
    expect(newTargetKey).toBe(oldTargetKey);
    expect(runtime?.activeSocket).toBe(directSocket);
    expect(runtime?.supersededSockets).toEqual([]);
    expect(getSessionTransportSocket(store, 'session-1')).toBe(directSocket);
    expect(getTargetTransportRuntime(store, newTargetKey!)?.sessionIds).toEqual(['session-1']);
  });

  it('preserves the active socket when upserting the same target route', () => {
    const store = createSessionTransportRuntimeStore();
    const socket = makeSocket('same-target-open');

    upsertSessionTransportRuntime(store, 'session-1', makeHost({ sessionName: 'alpha' }));
    setSessionTransportSocket(store, 'session-1', socket as any);

    upsertSessionTransportRuntime(store, 'session-1', makeHost({ sessionName: 'alpha', name: 'Renamed' }));

    const runtime = getSessionTransportRuntime(store, 'session-1');
    expect(runtime?.activeSocket).toBe(socket);
    expect(runtime?.supersededSockets).toEqual([]);
  });

  it('keeps one target-level terminal transport shared by same-target channels', () => {
    const store = createSessionTransportRuntimeStore();
    upsertSessionTransportRuntime(store, 'session-1', makeHost({ sessionName: 'alpha' }));
    upsertSessionTransportRuntime(store, 'session-2', makeHost({ id: 'host-2', sessionName: 'beta' }));

    const targetKey = getSessionTransportRuntime(store, 'session-1')!.targetKey;
    const targetSocket = makeSocket('target-terminal');
    setTargetTerminalTransport(store, targetKey, targetSocket as any);

    const channelA = ensureSessionTerminalChannel(store.terminalChannels, 'session-1', { channelId: 'channel-a', now: 10 });
    const channelB = ensureSessionTerminalChannel(store.terminalChannels, 'session-2', { channelId: 'channel-b', now: 20 });

    expect(getTargetTerminalTransport(store, targetKey)).toBe(targetSocket);
    expect(getSessionTargetTerminalTransport(store, 'session-1')).toBe(targetSocket);
    expect(getSessionTargetTerminalTransport(store, 'session-2')).toBe(targetSocket);
    expect(channelA).toMatchObject({
      channelId: 'channel-a',
      sessionId: 'session-1',
      sessionName: 'alpha',
      state: 'opening',
      bodySubscribed: true,
      openedAt: 10,
    });
    expect(channelB).toMatchObject({
      channelId: 'channel-b',
      sessionId: 'session-2',
      sessionName: 'beta',
      state: 'opening',
      bodySubscribed: true,
      openedAt: 20,
    });
    expect(getTerminalChannelsForTarget(store.terminalChannels, targetKey).length).toBe(2);
  });

  it('exposes an open mux target transport as the effective session resource without changing legacy active socket truth', () => {
    const store = createSessionTransportRuntimeStore();
    upsertSessionTransportRuntime(store, 'session-1', makeHost({ sessionName: 'alpha' }));
    const targetKey = getSessionTransportRuntime(store, 'session-1')!.targetKey;
    const targetSocket = makeSocket('target-terminal');

    setTargetTerminalTransport(store, targetKey, targetSocket as any);
    ensureSessionTerminalChannel(store.terminalChannels, 'session-1', { channelId: 'channel-a' });

    expect(getSessionTransportResource(store, 'session-1').socket).toBeNull();
    expect(getSessionTransportSocket(store, 'session-1')).toBeNull();

    setSessionTargetTerminalMuxReady(store, 'session-1', true);

    const resource = getSessionTransportResource(store, 'session-1');
    expect(resource.socket).toBe(targetSocket);
    expect(resource.terminalSocket).toBe(targetSocket);
    expect(resource.socketState).toBe('open');
    expect(getSessionTransportSocket(store, 'session-1')).toBeNull();
  });

  it('prefers the ready mux target transport over a legacy per-session active socket', () => {
    const store = createSessionTransportRuntimeStore();
    upsertSessionTransportRuntime(store, 'session-1', makeHost({ sessionName: 'alpha' }));
    const targetKey = getSessionTransportRuntime(store, 'session-1')!.targetKey;
    const legacySessionSocket = makeSocket('legacy-session');
    const targetSocket = makeSocket('target-terminal');

    setSessionTransportSocket(store, 'session-1', legacySessionSocket as any);
    setTargetTerminalTransport(store, targetKey, targetSocket as any);
    ensureSessionTerminalChannel(store.terminalChannels, 'session-1', { channelId: 'channel-a' });
    setSessionTargetTerminalMuxReady(store, 'session-1', true);

    const resource = getSessionTransportResource(store, 'session-1');
    expect(resource.socket).toBe(targetSocket);
    expect(resource.terminalSocket).toBe(targetSocket);
    expect(resource.runtime?.activeSocket).toBe(legacySessionSocket);
    expect(getSessionTransportSocket(store, 'session-1')).toBe(legacySessionSocket);
  });

  it('does not expose a legacy per-session active socket as effective truth once a mux channel exists but is not ready', () => {
    const store = createSessionTransportRuntimeStore();
    upsertSessionTransportRuntime(store, 'session-1', makeHost({ sessionName: 'alpha' }));
    const targetKey = getSessionTransportRuntime(store, 'session-1')!.targetKey;
    const legacySessionSocket = makeSocket('legacy-session');
    const targetSocket = makeSocket('target-terminal');

    setSessionTransportSocket(store, 'session-1', legacySessionSocket as any);
    setTargetTerminalTransport(store, targetKey, targetSocket as any);
    ensureSessionTerminalChannel(store.terminalChannels, 'session-1', { channelId: 'channel-a' });
    setSessionTargetTerminalMuxReady(store, 'session-1', false);

    const resource = getSessionTransportResource(store, 'session-1');
    expect(resource.socket).toBeNull();
    expect(resource.socketState).toBe('missing');
    expect(resource.terminalSocket).toBe(targetSocket);
    expect(resource.runtime?.activeSocket).toBe(legacySessionSocket);
  });

  it('does not project a ready mux target socket when the session channel is closed or closing', () => {
    for (const channelState of ['closed', 'closing'] as const) {
      const store = createSessionTransportRuntimeStore();
      upsertSessionTransportRuntime(store, 'session-1', makeHost({ sessionName: 'alpha' }));
      const targetKey = getSessionTransportRuntime(store, 'session-1')!.targetKey;
      const targetSocket = makeSocket(`target-terminal-${channelState}`);

      setTargetTerminalTransport(store, targetKey, targetSocket as any);
      ensureSessionTerminalChannel(store.terminalChannels, 'session-1', { channelId: `channel-${channelState}` });
      setSessionTargetTerminalMuxReady(store, 'session-1', true);
      updateSessionTerminalChannelState(store.terminalChannels, 'session-1', channelState);

      const resource = getSessionTransportResource(store, 'session-1');
      expect(resource.socket).toBeNull();
      expect(resource.socketState).toBe('missing');
      expect(resource.terminalSocket).toBe(targetSocket);
      expect(resource.channel?.state).toBe(channelState);

      const connection = createClientDaemonConnection({
        readSessionTransportResource: (sessionId) => getSessionTransportResource(store, sessionId),
        sendSocketPayload: vi.fn(),
      });
      expect(connection.readSessionSocket('session-1')).toBeNull();
    }
  });

  it('keeps channel state and body subscription isolated per session', () => {
    const store = createSessionTransportRuntimeStore();
    upsertSessionTransportRuntime(store, 'session-1', makeHost({ sessionName: 'alpha' }));
    upsertSessionTransportRuntime(store, 'session-2', makeHost({ id: 'host-2', sessionName: 'beta' }));
    ensureSessionTerminalChannel(store.terminalChannels, 'session-1', { channelId: 'channel-a' });
    ensureSessionTerminalChannel(store.terminalChannels, 'session-2', { channelId: 'channel-b' });

    updateSessionTerminalChannelState(store.terminalChannels, 'session-1', 'open');
    setSessionChannelBodySubscribed(store.terminalChannels, 'session-1', false);

    expect(getSessionTerminalChannel(store.terminalChannels, 'session-1')).toMatchObject({
      channelId: 'channel-a',
      state: 'open',
      bodySubscribed: false,
    });
    expect(getSessionTerminalChannel(store.terminalChannels, 'session-2')).toMatchObject({
      channelId: 'channel-b',
      state: 'opening',
      bodySubscribed: true,
    });
    const targetKey = getSessionTransportRuntime(store, 'session-1')!.targetKey;
    expect(getSessionIdForTerminalChannel(store.terminalChannels, targetKey, 'channel-a')).toBe('session-1');
    expect(getSessionIdForTerminalChannel(store.terminalChannels, targetKey, 'channel-b')).toBe('session-2');
    expect(getOpeningSessionTerminalChannelsForTarget(store.terminalChannels, targetKey).map((channel) => channel.channelId)).toEqual(['channel-b']);
  });

  it('can prioritize the anchor session when reading opening channels for a shared mux target', () => {
    const store = createSessionTransportRuntimeStore();
    const host = makeHost({ sessionName: 'alpha' });
    upsertSessionTransportRuntime(store, 'session-1', host);
    upsertSessionTransportRuntime(store, 'session-2', host);
    const targetKey = getSessionTransportRuntime(store, 'session-1')!.targetKey;
    ensureSessionTerminalChannel(store.terminalChannels, 'session-1', { channelId: 'channel-a' });
    ensureSessionTerminalChannel(store.terminalChannels, 'session-2', { channelId: 'channel-b' });

    expect(getOpeningSessionTerminalChannelsForTarget(store.terminalChannels, targetKey, 'session-2').map((channel) => channel.channelId)).toEqual([
      'channel-b',
      'channel-a',
    ]);
  });

  it('removes a closed session channel without closing sibling channels or target transport truth', () => {
    const store = createSessionTransportRuntimeStore();
    upsertSessionTransportRuntime(store, 'session-1', makeHost({ sessionName: 'alpha' }));
    upsertSessionTransportRuntime(store, 'session-2', makeHost({ id: 'host-2', sessionName: 'beta' }));
    const targetKey = getSessionTransportRuntime(store, 'session-1')!.targetKey;
    const targetSocket = makeSocket('target-terminal');
    setTargetTerminalTransport(store, targetKey, targetSocket as any);
    ensureSessionTerminalChannel(store.terminalChannels, 'session-1', { channelId: 'channel-a' });
    ensureSessionTerminalChannel(store.terminalChannels, 'session-2', { channelId: 'channel-b' });

    const removed = removeSessionTerminalChannel(store.terminalChannels, 'session-1');

    expect(removed?.channelId).toBe('channel-a');
    expect(getSessionTerminalChannel(store.terminalChannels, 'session-1')).toBeNull();
    expect(getSessionTerminalChannel(store.terminalChannels, 'session-2')?.channelId).toBe('channel-b');
    expect(getTerminalChannelsForTarget(store.terminalChannels, targetKey).length).toBe(1);
    expect(getTargetTerminalTransport(store, targetKey)).toBe(targetSocket);
  });

  it('keeps a session channel on route update for the same daemon target', () => {
    const store = createSessionTransportRuntimeStore();
    const oldHost = makeHost({ sessionName: 'alpha', transportMode: 'websocket', daemonHostId: 'mac-studio' });
    const newHost = makeHost({
      sessionName: 'alpha',
      transportMode: 'auto',
      daemonHostId: 'mac-studio',
      relayHostId: 'mac-studio',
    });

    upsertSessionTransportRuntime(store, 'session-1', oldHost);
    const oldTargetKey = getSessionTransportRuntime(store, 'session-1')!.targetKey;
    const oldTargetSocket = makeSocket('old-target-terminal');
    setTargetTerminalTransport(store, oldTargetKey, oldTargetSocket as any);
    ensureSessionTerminalChannel(store.terminalChannels, 'session-1', { channelId: 'old-channel' });

    upsertSessionTransportRuntime(store, 'session-1', newHost);

    const newTargetKey = getSessionTransportRuntime(store, 'session-1')!.targetKey;
    expect(newTargetKey).toBe(oldTargetKey);
    expect(getTerminalChannelsForTarget(store.terminalChannels, oldTargetKey).length).toBe(1);
    expect(getTargetTerminalTransport(store, oldTargetKey)).toBe(oldTargetSocket);
    expect(getSessionTerminalChannel(store.terminalChannels, 'session-1')?.channelId).toBe('old-channel');
    expect(getTargetTransportRuntime(store, newTargetKey)?.sessionIds).toEqual(['session-1']);
  });

  it('keeps mux-ready truth on the target runtime instead of each session', () => {
    const store = createSessionTransportRuntimeStore();
    upsertSessionTransportRuntime(store, 'session-1', makeHost({ sessionName: 'alpha' }));
    upsertSessionTransportRuntime(store, 'session-2', makeHost({ id: 'host-2', sessionName: 'beta' }));

    expect(getSessionTargetTerminalMuxReady(store, 'session-1')).toBe(false);
    setSessionTargetTerminalMuxReady(store, 'session-1', true);

    expect(getSessionTargetTerminalMuxReady(store, 'session-1')).toBe(true);
    expect(getSessionTargetTerminalMuxReady(store, 'session-2')).toBe(true);

    setSessionTargetTerminalMuxReady(store, 'session-2', false);

    expect(getSessionTargetTerminalMuxReady(store, 'session-1')).toBe(false);
    expect(getSessionTargetTerminalMuxReady(store, 'session-2')).toBe(false);
  });

  it('projects traversal route and round-trip facts from the physical transport', () => {
    const store = createSessionTransportRuntimeStore();
    upsertSessionTransportRuntime(store, 'session-diag', makeHost());
    const targetKey = getSessionTransportRuntime(store, 'session-diag')!.targetKey;
    const controlDiagnostics = {
      mode: 'auto' as const,
      resolvedPath: 'lan' as const,
      stage: 'open' as const,
      attempts: [],
      selectedIcePair: { roundTripTimeMs: 12 },
    };
    const terminalDiagnostics = { ...controlDiagnostics, resolvedPath: 'rtc-relay' as const };

    // No transport yet: the caller must treat this as unknown, not as a default.
    expect(getTargetTransportTraversalDiagnostics(store, targetKey)).toBeNull();
    expect(getTargetTransportTraversalDiagnostics(store, 'missing-target')).toBeNull();

    setTargetControlTransport(store, targetKey, {
      ...makeSocket('control-diag'),
      getDiagnostics: () => controlDiagnostics,
    } as any);
    expect(getTargetTransportTraversalDiagnostics(store, targetKey)).toBe(controlDiagnostics);

    setTargetTerminalTransport(store, targetKey, {
      ...makeSocket('terminal-diag'),
      getDiagnostics: () => terminalDiagnostics,
    } as any);
    expect(getTargetTransportTraversalDiagnostics(store, targetKey)).toBe(terminalDiagnostics);
  });
});
