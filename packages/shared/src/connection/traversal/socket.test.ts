import { afterEach, describe, expect, it, vi } from 'vitest';
import { TraversalSocket } from './socket';
import { clearTraversalPlanCache } from './config';
import { TraversalRouteHealthCache } from './route-health-cache';
import {
  DIRECT_FIRST_STAGGER_WINDOW_MS,
  WS_CANDIDATE_TIMEOUT_MS,
} from './socket-helpers';
import type {
  AttemptFailure,
  TraversalPlatform,
  TraversalSettingsSource,
  TraversalTargetSource,
  TraversalTimerHandle,
  TraversalTimerPort,
  TraversalWebSocketLike,
} from './types';

const CONNECTING = 0;
const OPEN = 1;
const CLOSED = 3;

class ManualTimers implements TraversalTimerPort {
  private nextId = 1;
  readonly tasks = new Map<number, { callback: () => void; delayMs: number }>();

  setTimeout(callback: () => void, delayMs: number) {
    const id = this.nextId;
    this.nextId += 1;
    this.tasks.set(id, { callback, delayMs });
    return id;
  }

  clearTimeout(handle: TraversalTimerHandle) {
    this.tasks.delete(Number(handle));
  }

  pendingDelays() {
    return [...this.tasks.values()].map((task) => task.delayMs);
  }

  runDelay(delayMs: number) {
    const due = [...this.tasks.entries()]
      .filter(([, task]) => task.delayMs === delayMs)
      .sort(([left], [right]) => left - right);
    for (const [id, task] of due) {
      if (!this.tasks.delete(id)) continue;
      task.callback();
    }
  }
}

class ControlledWebSocket implements TraversalWebSocketLike {
  static instances: ControlledWebSocket[] = [];
  readyState = CONNECTING;
  binaryType?: string;
  bufferedAmount = 0;
  onopen: ((event?: unknown) => void) | null = null;
  onmessage: ((event: { data: string | ArrayBuffer | Uint8Array }) => void) | null = null;
  onerror: ((event?: unknown) => void) | null = null;
  onfailure: ((failure: AttemptFailure) => void) | null = null;
  onclose: ((event?: { code?: number; reason?: string }) => void) | null = null;
  readonly sent: Array<string | ArrayBuffer> = [];
  readonly closeCalls: Array<{ code?: number; reason?: string }> = [];

  constructor(readonly url: string) {
    ControlledWebSocket.instances.push(this);
  }

  send(data: string | ArrayBuffer) {
    if (this.readyState !== OPEN) throw new Error('controlled websocket is not open');
    this.sent.push(data);
  }

  close(code?: number, reason?: string) {
    this.closeCalls.push({ code, reason });
    if (this.readyState === CLOSED) return;
    this.readyState = CLOSED;
    this.onclose?.({ code, reason });
  }

  triggerOpen() {
    this.readyState = OPEN;
    this.onopen?.();
  }

  static reset() {
    ControlledWebSocket.instances = [];
  }
}

function createPlatform(timers: ManualTimers): TraversalPlatform {
  return {
    timers,
    createWebSocket: (url) => new ControlledWebSocket(url),
    createPeerConnection: () => {
      throw new Error('PeerConnection should not be created in WS stagger tests');
    },
  };
}

async function flushMicrotasks() {
  await Promise.resolve();
  await Promise.resolve();
}

const multiTierTarget: TraversalTargetSource = {
  bridgeHost: '192.168.1.50',
  bridgePort: 3333,
  authToken: 'daemon-token',
  lanHost: '192.168.1.50',
  tailscaleHost: '100.64.0.50',
  ipv4Host: '203.0.113.50',
  transportMode: 'websocket',
};

const wsSettings: TraversalSettingsSource = {
  transportMode: 'websocket',
};

afterEach(() => {
  ControlledWebSocket.reset();
  clearTraversalPlanCache();
});

describe('TraversalSocket staggered direct + fallback racing', () => {
  it('launches fallback in parallel at DIRECT_FIRST_STAGGER_WINDOW_MS (600ms) when LAN stalls and settles cleanly on fallback', async () => {
    const timers = new ManualTimers();
    const healthCache = new TraversalRouteHealthCache();
    const onopen = vi.fn();

    const socket = new TraversalSocket(multiTierTarget, wsSettings, {
      platform: createPlatform(timers),
      routeHealthCache: healthCache,
    });
    socket.onopen = onopen;
    await flushMicrotasks();

    expect(DIRECT_FIRST_STAGGER_WINDOW_MS).toBe(600);
    expect(ControlledWebSocket.instances).toHaveLength(1);
    expect(ControlledWebSocket.instances[0]!.url).toContain('192.168.1.50');
    expect(timers.pendingDelays()).toContain(WS_CANDIDATE_TIMEOUT_MS);
    expect(timers.pendingDelays()).toContain(DIRECT_FIRST_STAGGER_WINDOW_MS);

    // Trigger stagger window before the 1800ms WS connect timeout expires.
    timers.runDelay(DIRECT_FIRST_STAGGER_WINDOW_MS);
    expect(ControlledWebSocket.instances).toHaveLength(2);
    const lanWs = ControlledWebSocket.instances[0]!;
    const fallbackWs = ControlledWebSocket.instances[1]!;
    expect(fallbackWs.url).toContain('100.64.0.50');

    // Fallback wins while LAN is still blackholed.
    fallbackWs.triggerOpen();
    expect(onopen).toHaveBeenCalledTimes(1);
    expect(lanWs.closeCalls).toEqual([{ code: 4000, reason: 'superseded by faster candidate' }]);
    expect(timers.pendingDelays()).toEqual([]);

    const diagnostics = socket.getDiagnostics();
    expect(diagnostics.stage).toBe('open');
    expect(diagnostics.resolvedPath).toBe('tailscale');
    expect(diagnostics.attempts.find((a) => a.path === 'lan')?.stage).toBe('skipped');
    expect(diagnostics.attempts.find((a) => a.path === 'tailscale')?.stage).toBe('open');

    // Superseded LAN must not be recorded as a failure, and a late LAN open must not re-fire onopen.
    expect(healthCache.get({}, { id: diagnostics.attempts[0]!.candidateId, kind: 'ws', path: 'lan', endpoint: diagnostics.attempts[0]!.endpoint, url: lanWs.url })).toBeNull();
    lanWs.triggerOpen();
    expect(onopen).toHaveBeenCalledTimes(1);
  });

  it('cancels the stagger timer when the primary LAN candidate opens before 600ms', async () => {
    const timers = new ManualTimers();
    const onopen = vi.fn();

    const socket = new TraversalSocket(multiTierTarget, wsSettings, {
      platform: createPlatform(timers),
      routeHealthCache: new TraversalRouteHealthCache(),
    });
    socket.onopen = onopen;
    await flushMicrotasks();

    expect(ControlledWebSocket.instances).toHaveLength(1);
    expect(timers.pendingDelays()).toContain(DIRECT_FIRST_STAGGER_WINDOW_MS);

    ControlledWebSocket.instances[0]!.triggerOpen();
    expect(onopen).toHaveBeenCalledTimes(1);
    expect(timers.pendingDelays()).toEqual([]);

    timers.runDelay(DIRECT_FIRST_STAGGER_WINDOW_MS);
    expect(ControlledWebSocket.instances).toHaveLength(1);
    expect(socket.getDiagnostics().resolvedPath).toBe('lan');
  });

  it('cleans up all concurrent staggered batches and timers when LAN wins late or client closes', async () => {
    const timers = new ManualTimers();
    const onopen = vi.fn();

    const socket = new TraversalSocket(multiTierTarget, wsSettings, {
      platform: createPlatform(timers),
      routeHealthCache: new TraversalRouteHealthCache(),
    });
    socket.onopen = onopen;
    await flushMicrotasks();

    // Advance stagger once so LAN + Tailscale are both active and a second stagger timer is armed for IPv4.
    timers.runDelay(DIRECT_FIRST_STAGGER_WINDOW_MS);
    expect(ControlledWebSocket.instances).toHaveLength(2);
    expect(timers.pendingDelays()).toContain(DIRECT_FIRST_STAGGER_WINDOW_MS);

    // Late LAN win supersedes Tailscale and cancels the pending IPv4 stagger timer.
    ControlledWebSocket.instances[0]!.triggerOpen();
    expect(onopen).toHaveBeenCalledTimes(1);
    expect(ControlledWebSocket.instances[1]!.closeCalls).toEqual([{ code: 4000, reason: 'superseded by faster candidate' }]);
    expect(timers.pendingDelays()).toEqual([]);

    // Separate client close test while two batches are active.
    ControlledWebSocket.reset();
    const closeTimers = new ManualTimers();
    const closingSocket = new TraversalSocket(multiTierTarget, wsSettings, {
      platform: createPlatform(closeTimers),
      routeHealthCache: new TraversalRouteHealthCache(),
    });
    await flushMicrotasks();
    closeTimers.runDelay(DIRECT_FIRST_STAGGER_WINDOW_MS);
    expect(ControlledWebSocket.instances).toHaveLength(2);

    closingSocket.close(1000, 'user cancelled');
    expect(ControlledWebSocket.instances[0]!.closeCalls).toEqual([{ code: 1000, reason: 'user cancelled' }]);
    expect(ControlledWebSocket.instances[1]!.closeCalls).toEqual([{ code: 1000, reason: 'user cancelled' }]);
    expect(closeTimers.pendingDelays()).toEqual([]);
  });

  it('never calls onopen twice when requireOpenConfirmation is enabled and a staggered fallback opens', async () => {
    const timers = new ManualTimers();
    const onopen = vi.fn();

    const socket = new TraversalSocket(multiTierTarget, wsSettings, {
      platform: createPlatform(timers),
      routeHealthCache: new TraversalRouteHealthCache(),
      requireOpenConfirmation: true,
    });
    socket.onopen = onopen;
    await flushMicrotasks();

    const lanWs = ControlledWebSocket.instances[0]!;
    lanWs.triggerOpen();
    expect(onopen).toHaveBeenCalledTimes(1);

    timers.runDelay(DIRECT_FIRST_STAGGER_WINDOW_MS);
    expect(ControlledWebSocket.instances).toHaveLength(2);
    const fallbackWs = ControlledWebSocket.instances[1]!;
    fallbackWs.triggerOpen();
    expect(onopen).toHaveBeenCalledTimes(1);

    socket.confirmTransportReady();
    expect(fallbackWs.closeCalls).toEqual([{ code: 4000, reason: 'superseded by faster candidate' }]);
    expect(timers.pendingDelays()).toEqual([]);
    expect(socket.getDiagnostics().resolvedPath).toBe('lan');
  });

  it('preserves strict sequential semantics without stagger timers for bound-initial', async () => {
    const timers = new ManualTimers();
    const socket = new TraversalSocket(multiTierTarget, wsSettings, {
      platform: createPlatform(timers),
      candidateScope: 'bound-initial',
      initialAttemptPort: { onEvent: () => {} },
      routeHealthCache: new TraversalRouteHealthCache(),
      requireOpenConfirmation: true,
    });
    await flushMicrotasks();

    expect(ControlledWebSocket.instances).toHaveLength(1);
    expect(timers.pendingDelays()).not.toContain(DIRECT_FIRST_STAGGER_WINDOW_MS);
    socket.close();
  });

  it('skips dead tailscale candidate immediately when platform.fetch liveness probe fails', async () => {
    const timers = new ManualTimers();
    const fetchMock = vi.fn(async () => ({ ok: false, status: 503 } as Response));
    const tailscaleOnlyTarget: TraversalTargetSource = {
      bridgeHost: '100.64.0.50',
      bridgePort: 3333,
      authToken: 'daemon-token',
      tailscaleHost: '100.64.0.50',
      ipv4Host: '203.0.113.50',
      transportMode: 'websocket',
    };
    const socket = new TraversalSocket(tailscaleOnlyTarget, wsSettings, {
      platform: { ...createPlatform(timers), fetch: fetchMock as typeof fetch },
      routeHealthCache: new TraversalRouteHealthCache(),
    });
    for (let i = 0; i < 6; i += 1) {
      await flushMicrotasks();
    }

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe('http://100.64.0.50:3333/health');
    expect(ControlledWebSocket.instances.some((ws) => ws.url.includes('100.64.0.50'))).toBe(false);
    const tsAttempt = socket.getDiagnostics().attempts.find((a) => a.path === 'tailscale');
    expect(tsAttempt?.stage).toBe('error');
    expect(tsAttempt?.reason).toContain('tailscale liveness probe');
    socket.close();
  });
});
