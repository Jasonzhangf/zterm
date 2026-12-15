import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { BridgeServerMessage, RemoteWindowStreamTargetManifest } from '@zterm/shared';
import { MacRemoteWindowClient } from './MacRemoteWindowClient';

function makeTarget(id: string, kind: 'desktop' | 'app-window'): RemoteWindowStreamTargetManifest {
  return {
    streamTargetId: id,
    inputTarget: { kind: kind === 'desktop' ? 'desktop-display' : 'macos-window', targetId: id },
    inputRoute: 'os-event',
    focusPolicy: 'bring-to-focus',
    videoTarget: {
      kind: kind as RemoteWindowStreamTargetManifest['videoTarget']['kind'],
      pid: kind === 'desktop' ? 0 : 42,
      windowId: id,
      appBundleId: kind === 'desktop' ? undefined : 'com.apple.TextEdit',
      ownerName: kind === 'desktop' ? 'Display' : 'TextEdit',
      title: id,
      windowBoundsTopLeftPx: { x: 0, y: 0, width: 1280, height: 800 },
    },
  };
}

describe('MacRemoteWindowClient', () => {
  beforeEach(() => {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.clear();
    }
  });

  it('keeps the current crop and input owner until the exact host focus receipt', async () => {
    const peer = {
      connectionState: 'connected', close: vi.fn(), getTransceivers: () => [],
      setRemoteDescription: async () => {}, createAnswer: async () => ({ type: 'answer', sdp: 'ok' }),
      setLocalDescription: async () => {}, ontrack: undefined as undefined | ((ev: unknown) => void),
    };
    vi.stubGlobal('RTCPeerConnection', class { constructor() { return peer; } });
    let receive: (msg: BridgeServerMessage) => void = () => {};
    const sent: any[] = [];
    const client = new MacRemoteWindowClient({
      sendRawJson: msg => { sent.push(msg); return true; },
      onServerMessage: fn => { receive = fn; return () => {}; },
    });
    try {
      const a = makeTarget('11', 'app-window'), b = makeTarget('12', 'app-window');
      const size = { width: 900, height: 600 };
      client.startStream(a, size);
      const streamId = client.getSnapshot().streamId;
      const slots = [a, b].map(t => ({ targetId: t.streamTargetId, pid: 42, windowId: Number(t.videoTarget.windowId) }));
      receive({ type: 'remote-window-stream-offer-v2', payload: {
        streamId, offer: { type: 'offer', sdp: 'ok' }, tiledLayout: { slots },
      } } as unknown as BridgeServerMessage);
      await vi.waitFor(() => expect(peer.ontrack).toBeTypeOf('function'));
      peer.ontrack!({ receiver: {}, streams: [{}] });
      const select = () => {
        client.startStream(b, size);
        expect(sent.at(-1).type).toBe('remote-window-stream-update-focus');
        return sent.at(-1).payload;
      };
      const reply = async (payload: any, switched: boolean) => {
        receive({ type: 'remote-window-stream-switched', payload: { ...payload, switched, reason: switched ? 'ok_roi_focus' : 'workspace_focus_failed' } });
        await Promise.resolve();
      };
      const liveRoute = client.getSnapshot().routeState;
      const first = select();
      expect(client.getSnapshot().routeState).toBe(liveRoute);
      expect(client.getSnapshot().activeTarget).toBe(a);
      client.sendKeyTap('x');
      expect(sent.some(m => m.type === 'remote-window-input')).toBe(false);
      await reply(first, false);
      expect(client.getSnapshot().error).toContain('workspace_focus_failed');
      expect(client.getSnapshot().activeTarget).toBe(a);
      vi.useFakeTimers();
      const timedOut = select();
      await vi.advanceTimersByTimeAsync(5000);
      expect(client.getSnapshot().error).toContain('未确认窗口焦点');
      const replaced = select();
      const second = select();
      await reply(replaced, true);
      await reply(timedOut, true);
      await reply(first, true);
      await reply({ ...second, targetWindowId: 99 }, true);
      expect(client.getSnapshot().activeTarget).toBe(a);
      await reply(second, true);
      expect(client.getSnapshot().activeTarget).toBe(b);
      expect(client.getSnapshot().selectedTargets).toEqual([b]);
      client.sendKeyTap('x');
      expect(sent.at(-1).payload.targetId).toBe('12');
      expect(sent.filter(m => m.type === 'remote-window-stream-start-v2-request')).toHaveLength(1);
      client.startStream(a, size);
      const cancelled = sent.at(-1).payload;
      client.stopStream();
      await reply(cancelled, true);
      expect(client.getSnapshot().activeTarget).toBe(b);
    } finally { client.dispose(); vi.useRealTimers(); vi.unstubAllGlobals(); }
  });

  it('requests targets, defaults to fullscreen desktop stream, and switches to single app window', () => {
    let listener: ((msg: BridgeServerMessage) => void) | null = null;
    const sent: Array<Record<string, unknown>> = [];
    const client = new MacRemoteWindowClient({
      sendRawJson: (msg) => {
        sent.push(msg as Record<string, unknown>);
        return true;
      },
      onServerMessage: (fn) => {
        listener = fn;
        return () => {
          listener = null;
        };
      },
    });

    client.requestTargets();
    expect(sent[0]?.type).toBe('remote-window-targets-request');

    const desktop = makeTarget('desktop-1', 'desktop');
    const app = makeTarget('app-1', 'app-window');
    listener?.({
      type: 'remote-window-targets-response',
      payload: { requestId: 'r1', targets: [app, desktop] },
    } as unknown as BridgeServerMessage);

    expect(client.getSnapshot().activeTarget?.streamTargetId).toBe('desktop-1');
    const startReq = sent.find((m) => m.type === 'remote-window-stream-start-v2-request') as { payload?: { target?: { streamTargetId?: string }; mediaPlanVersion?: number } } | undefined;
    expect(startReq?.payload?.mediaPlanVersion).toBe(2);
    expect(startReq?.payload?.target?.streamTargetId).toBe('desktop-1');

    listener?.({
      type: 'remote-window-targets-response',
      payload: { requestId: 'refresh-without-current-source', targets: [app] },
    } as unknown as BridgeServerMessage);
    expect(client.getSnapshot().activeTarget?.streamTargetId).toBe('desktop-1');
    expect(client.getSnapshot().targets).toEqual([app]);

    client.startStream(app, { width: 1280, height: 800 });
    expect(client.getSnapshot().activeTarget?.streamTargetId).toBe('app-1');
    expect(sent.some((m) => m.type === 'remote-window-stream-stop-request')).toBe(true);

    client.setQualityPreset('sharp', { width: 1280, height: 800 });
    expect(sent.some((m) => m.type === 'remote-window-stream-quality-request')).toBe(true);

    client.sendInput({
      kind: 'click',
      pointerId: 1,
      button: 'left',
      clickCount: 1,
      moveCursor: true,
      x: 100,
      y: 200,
      normalizedX: 0.25,
      normalizedY: 0.25,
    }, 'reliable');
    const inputMsg = sent.find((m) => m.type === 'remote-window-input');
    expect(inputMsg).toBeTruthy();

    client.dispose();
  });

  it('waits for zero-arg subscribe() connection transition and starts native 4K desktop stream in sharp preset', () => {
    let serverListener: ((msg: BridgeServerMessage) => void) | null = null;
    const connListeners = new Set<() => void>();
    let connStatus: 'connecting' | 'connected' | 'error' = 'connecting';
    const sent: Array<Record<string, unknown>> = [];

    const client = new MacRemoteWindowClient({
      getState: () => ({ connection: { status: connStatus } }),
      subscribe: (fn) => {
        connListeners.add(fn);
        return () => connListeners.delete(fn);
      },
      sendRawJson: (msg) => {
        sent.push(msg as Record<string, unknown>);
        return connStatus === 'connected';
      },
      onServerMessage: (fn) => {
        serverListener = fn;
        return () => { serverListener = null; };
      },
    });

    // Starting while still connecting must not throw or send prematurely
    client.startOrWaitForConnection();
    expect(client.getSnapshot().phase).toBe('loading-targets');
    expect(sent.length).toBe(0);

    // Transition to connected with zero-argument listener callback (matching TerminalRuntimeController)
    connStatus = 'connected';
    connListeners.forEach((fn) => fn());
    expect(sent[0]?.type).toBe('remote-window-targets-request');

    const desktop = makeTarget('desktop-1', 'desktop');
    serverListener?.({
      type: 'remote-window-targets-response',
      payload: { requestId: 'r1', targets: [desktop] },
    } as unknown as BridgeServerMessage);

    const startReq = sent.find((m) => m.type === 'remote-window-stream-start-v2-request') as {
      payload?: { videoProfile?: { maxCaptureWidth: number; maxCaptureHeight: number; maxBitrateBps: number; preferredCodec?: string; keyframeIntervalSec?: number } };
    } | undefined;
    expect(startReq?.payload?.videoProfile).toMatchObject({
      maxCaptureWidth: 3840,
      maxCaptureHeight: 2160,
      maxBitrateBps: 3_000_000,
      preferredCodec: 'h264',
      keyframeIntervalSec: 12,
    });
    client.updateVideoOptions({ qualityPreset: 'sharp', maxBitrateBps: null, keyframeIntervalSec: null, preferredCodec: null }, { width: 900, height: 650 });
    const qualityReq = sent.find((m) => m.type === 'remote-window-stream-quality-request') as {
      payload?: { videoProfile?: { maxCaptureWidth: number; maxCaptureHeight: number; maxBitrateBps: number; preferredCodec?: string; keyframeIntervalSec?: number } };
    } | undefined;
    expect(qualityReq?.payload?.videoProfile).toMatchObject({
      maxCaptureWidth: 3840,
      maxCaptureHeight: 2160,
      maxBitrateBps: 4_000_000,
      preferredCodec: 'h264',
      keyframeIntervalSec: 15,
    });
    client.dispose();
  });

  it('surfaces transport connection error instead of hanging in loading-targets', () => {
    const connListeners = new Set<() => void>();
    let connStatus: 'connecting' | 'error' = 'connecting';
    const client = new MacRemoteWindowClient({
      getState: () => ({ connection: { status: connStatus, error: 'bridge unreachable' } }),
      subscribe: (fn) => {
        connListeners.add(fn);
        return () => connListeners.delete(fn);
      },
      sendRawJson: () => false,
    });

    client.startOrWaitForConnection();
    expect(client.getSnapshot().phase).toBe('loading-targets');
    connStatus = 'error';
    connListeners.forEach((fn) => fn());
    expect(client.getSnapshot()).toMatchObject({ phase: 'error', error: 'bridge unreachable' });
    client.dispose();
  });

  it('auto-recovers silently without takeover prompt when daemon stops stream', () => {
    let serverListener: ((msg: BridgeServerMessage) => void) | null = null;
    const client = new MacRemoteWindowClient({
      sendRawJson: () => true,
      onServerMessage: (fn) => {
        serverListener = fn;
        return () => { serverListener = null; };
      },
    });

    const desktop = makeTarget('desktop-1', 'desktop');
    client.startStream(desktop, { width: 1920, height: 1080 });
    const streamId = client.getSnapshot().streamId;
    expect(streamId).toBeTruthy();

    serverListener?.({
      type: 'remote-window-stream-status',
      payload: { streamId, phase: 'stopped', message: 'remote_window_takeover' },
    } as unknown as BridgeServerMessage);

    expect(client.getSnapshot()).toMatchObject({
      phase: 'connecting',
      streamId: null,
      occupied: false,
      error: '',
    });
    client.dispose();
  });

  it('uses transport.selectedCandidatePairId so stats do not jump between succeeded IPv6 and Tailscale pairs', async () => {
    const client = new MacRemoteWindowClient({
      sendRawJson: () => true,
    });
    const fakeStats = new Map<string, Record<string, unknown>>([
      ['transport-1', { id: 'transport-1', type: 'transport', selectedCandidatePairId: 'pair-ts' }],
      ['pair-ts', {
        id: 'pair-ts',
        type: 'candidate-pair',
        state: 'succeeded',
        nominated: true,
        currentRoundTripTime: 0.014,
        localCandidateId: 'cand-local-ts',
        remoteCandidateId: 'cand-remote-ts',
      }],
      ['pair-v6', {
        id: 'pair-v6',
        type: 'candidate-pair',
        state: 'succeeded',
        nominated: false,
        currentRoundTripTime: 0.042,
        localCandidateId: 'cand-local-v6',
        remoteCandidateId: 'cand-remote-v6',
      }],
      ['cand-local-ts', { id: 'cand-local-ts', type: 'local-candidate', address: '100.86.84.63', candidateType: 'host' }],
      ['cand-remote-ts', { id: 'cand-remote-ts', type: 'remote-candidate', address: '100.66.1.82', candidateType: 'host' }],
      ['cand-local-v6', { id: 'cand-local-v6', type: 'local-candidate', address: 'fd7a:115c:a1e0::1', candidateType: 'host' }],
      ['cand-remote-v6', { id: 'cand-remote-v6', type: 'remote-candidate', address: 'fd7a:115c:a1e0::2', candidateType: 'host' }],
    ]);
    (client as unknown as { pc: { getStats: () => Promise<typeof fakeStats> } }).pc = {
      getStats: async () => fakeStats,
    };

    const stats = await client.getNetworkStats();
    expect(stats).toMatchObject({
      localIp: '100.86.84.63',
      remoteIp: '100.66.1.82',
      pathLabel: 'Tailscale',
      rttMs: 14,
    });
    expect(client.getConnectionHistory()[0]?.detail).toContain('Tailscale');
    client.dispose();
  });

  it('keeps the replacement stream when the transport reconnects synchronously', () => {
    let status = 'connected';
    let notify = () => {};
    const client = new MacRemoteWindowClient({
      sendRawJson: () => true,
      getState: () => ({ connection: { status } }),
      subscribe: (fn) => { notify = fn; return () => {}; },
      reconnect: () => { status = 'connected'; notify(); },
    });
    try {
      client.startStream(makeTarget('display', 'desktop'), {width:1200,height:800});
      const old = client.getSnapshot().streamId;
      expect(old).toBeTruthy();
      status = 'disconnected';
      notify();
      client.forceReconnectNow({width:1200,height:800});
      expect(client.getSnapshot().streamId).toBeTruthy();
      expect(client.getSnapshot().streamId).not.toBe(old);
    } finally { client.dispose(); }
  });

  it.each(['connected','connecting','closed','failed'])('checks the actual %s peer after control returns', async (peerState) => {
    let status = 'connected';
    let notify = () => {};
    let receive: (msg:BridgeServerMessage) => void = () => {};
    let starts=0;
    const peer = {
      connectionState:peerState, close:vi.fn(), getTransceivers:()=>[],
      setRemoteDescription:async()=>{}, createAnswer:async()=>({type:'answer',sdp:'ok'}),
      setLocalDescription:async()=>{},
    };
    vi.stubGlobal('RTCPeerConnection', class { constructor(){ return peer; } });
    const client = new MacRemoteWindowClient({
      sendRawJson: (msg) => { if ((msg as {type:string}).type==='remote-window-stream-start-v2-request') starts++; return true; },
      onServerMessage: (fn) => { receive=fn; return ()=>{}; },
      getState: () => ({ connection: { status } }),
      subscribe: (fn) => { notify = fn; return () => {}; },
    });
    try {
      client.startStream(makeTarget('display', 'desktop'), {width:1200,height:800});
      const streamId=client.getSnapshot().streamId;
      receive({type:'remote-window-stream-offer-v2',payload:{streamId,offer:{type:'offer',sdp:'ok'}}} as unknown as BridgeServerMessage);
      await vi.waitFor(()=>expect(peer).toHaveProperty('ontrack'));
      status='disconnected'; notify();
      status='connected'; notify(); notify();
      const invalid=peerState==='failed'||peerState==='closed';
      expect(starts).toBe(invalid ? 2 : 1);
      expect(client.getSnapshot().streamId===streamId).toBe(!invalid);
    } finally { client.dispose(); vi.unstubAllGlobals(); }
  });

  it('waits for transport reconnect in forceReconnectNow and auto-recovers when transport reconnects', () => {
    let status: 'connected' | 'disconnected' | 'error' = 'connected';
    const subscribers = new Set<() => void>();
    const sent: Array<{ type: string }> = [];
    let reconnectCalls = 0;
    let onServerMessage: ((msg: { type: string; payload?: Record<string, unknown> }) => void) | null = null;

    const client = new MacRemoteWindowClient({
      sendRawJson: (msg) => {
        if (status !== 'connected') return false;
        sent.push(msg as { type: string });
        return true;
      },
      onServerMessage: (h) => {
        onServerMessage = h as (msg: { type: string; payload?: Record<string, unknown> }) => void;
        return () => {
          onServerMessage = null;
        };
      },
      getState: () => ({ connection: { status } }),
      subscribe: (listener) => {
        subscribers.add(listener);
        return () => subscribers.delete(listener);
      },
      reconnect: () => {
        reconnectCalls += 1;
      },
    });

    client.startOrWaitForConnection();
    onServerMessage!({
      type: 'remote-window-targets-response',
      payload: {
        targets: [
          {
            streamTargetId: 'display-0',
            capture: { displayId: 0 },
            videoTarget: { kind: 'desktop', pid: 0, title: 'Main Display' },
            inputTarget: { kind: 'desktop-display' },
          },
        ],
      },
    });
    expect(sent.map((m) => m.type)).toEqual(['remote-window-targets-request', 'remote-window-stream-start-v2-request']);

    // Simulate transport drop + manual forceReconnectNow
    status = 'disconnected';
    for (const l of subscribers) l();
    client.forceReconnectNow({ width: 1280, height: 800 });
    expect(reconnectCalls).toBe(1);
    expect(client.getSnapshot().phase).toBe('connecting');
    expect(client.getSnapshot().error).toBe('');

    // Transport comes back online -> should automatically send takeover start-v2-request
    status = 'connected';
    for (const l of subscribers) l();
    expect(sent.map((m) => m.type)).toEqual([
      'remote-window-targets-request',
      'remote-window-stream-start-v2-request',
      'remote-window-stream-start-v2-request',
    ]);
    client.dispose();
  });

  it('always defaults to Fullscreen Desktop on startup even with stale app prefs, and keeps single-app non-fullscreen', () => {
    window.localStorage.setItem(
      'zterm:mac-rw-video-prefs:v1',
      JSON.stringify({ lastStreamMode: 'app', lastAppKeys: ['Codex'] }),
    );
    const sent: Array<{ type: string; payload?: Record<string, unknown> }> = [];
    let onServerMessage: ((msg: { type: string; payload?: Record<string, unknown> }) => void) | null = null;
    const client = new MacRemoteWindowClient({
      sendRawJson: (msg) => {
        sent.push(msg as { type: string; payload?: Record<string, unknown> });
        return true;
      },
      onServerMessage: (h) => {
        onServerMessage = h as (msg: { type: string; payload?: Record<string, unknown> }) => void;
        return () => {
          onServerMessage = null;
        };
      },
      getState: () => ({ connection: { status: 'connected' } }),
      subscribe: () => () => {},
    });

    const desktopTarget = {
      streamTargetId: 'display:0',
      capture: { displayId: 0 },
      videoTarget: { kind: 'desktop', pid: 0, windowId: '0', title: 'Main Display' },
      inputTarget: { kind: 'desktop-display' },
    };
    const appTarget = {
      streamTargetId: 'win-42',
      capture: { displayId: 0 },
      videoTarget: { kind: 'app-window', pid: 42, windowId: '42', ownerName: 'Codex', title: 'Codex' },
      inputTarget: { kind: 'app-window' },
    };

    client.startOrWaitForConnection();
    onServerMessage!({
      type: 'remote-window-targets-response',
      payload: { targets: [desktopTarget, appTarget] },
    });

    // Startup MUST default to Fullscreen Desktop, ignoring stale lastStreamMode='app'
    expect(client.getSnapshot().activeTarget?.streamTargetId).toBe('display:0');

    // Selecting a single app MUST NOT set fullscreenApp=true
    client.selectStreamTargets([appTarget as any], { width: 900, height: 600 });
    const startReqs = sent.filter((m) => m.type === 'remote-window-stream-start-v2-request');
    const lastStart = startReqs[startReqs.length - 1];
    expect(lastStart?.payload?.fullscreenApp).toBeUndefined();
    client.dispose();
  });

  it('clears relay-only autoRouteOverride on fresh startStream and transport reconnect so LAN streams do not stay trapped on TURN', () => {
    vi.useFakeTimers();
    try {
      const sent: Array<{ type: string; payload?: Record<string, unknown> }> = [];
      let onServerMessage: ((msg: { type: string; payload?: Record<string, unknown> }) => void) | null = null;
      let status: 'connected' | 'disconnected' = 'connected';
      const subscribers = new Set<() => void>();
      const client = new MacRemoteWindowClient({
        sendRawJson: (msg) => {
          sent.push(msg as { type: string; payload?: Record<string, unknown> });
          return true;
        },
        onServerMessage: (h) => {
          onServerMessage = h as (msg: { type: string; payload?: Record<string, unknown> }) => void;
          return () => {
            onServerMessage = null;
          };
        },
        getState: () => ({ connection: { status } }),
        subscribe: (l) => {
          subscribers.add(l);
          return () => subscribers.delete(l);
        },
      });

      const desktopTarget = {
        streamTargetId: 'display:0',
        capture: { displayId: 0 },
        videoTarget: { kind: 'desktop', pid: 0, windowId: '0', title: 'Main Display' },
        inputTarget: { kind: 'desktop-display' },
      } as any;

      client.startStream(desktopTarget, { width: 1920, height: 1080 });
      const getStartPolicies = () =>
        sent
          .filter((m) => m.type === 'remote-window-stream-start-v2-request')
          .map((m) => m.payload?.iceTransportPolicy);

      expect(getStartPolicies()).toEqual(['all']);

      // Control-plane/stream errors keep direct-first (#461): recovery must restart with 'all', never force relay-only
      onServerMessage!({
        type: 'remote-window-error',
        payload: { message: 'transient host restart' },
      });
      vi.advanceTimersByTime(500);
      expect(getStartPolicies()).toEqual(['all', 'all']);

      // Another recovery, then simulate transport disconnect + reconnect
      onServerMessage!({
        type: 'remote-window-error',
        payload: { message: 'daemon restart' },
      });
      vi.advanceTimersByTime(500);
      expect(getStartPolicies()).toEqual(['all', 'all', 'all']);

      const getStartRequests = () =>
        sent.filter((m) => m.type === 'remote-window-stream-start-v2-request');
      const beforeReconnectCount = getStartRequests().length;
      const beforeReconnectStreamId = getStartRequests()[beforeReconnectCount - 1]?.payload?.streamId;

      status = 'disconnected';
      for (const l of subscribers) l();
      status = 'connected';
      for (const l of subscribers) l();
      // Transport recovery MUST issue a fresh takeover start-v2 with 'all' so LAN streams never stay trapped on TURN
      const afterReconnectRequests = getStartRequests();
      expect(afterReconnectRequests).toHaveLength(beforeReconnectCount + 1);
      const reconnectStart = afterReconnectRequests[afterReconnectRequests.length - 1];
      expect(reconnectStart?.payload?.iceTransportPolicy).toBe('all');
      expect(reconnectStart?.payload?.takeover).toBe(true);
      expect(reconnectStart?.payload?.streamId).toBeTruthy();
      expect(reconnectStart?.payload?.streamId).not.toBe(beforeReconnectStreamId);

      client.dispose();
    } finally {
      vi.useRealTimers();
    }
  });
});
