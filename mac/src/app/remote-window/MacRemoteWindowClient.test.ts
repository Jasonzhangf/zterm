import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { BridgeServerMessage, RemoteWindowStreamTargetManifest } from '@zterm/shared';
import { writeMacNetworkPolicy } from '../server-directory/MacServerDirectory';
import { MacRemoteWindowClient } from './MacRemoteWindowClient';
import { normalizeBindPaneHostMode } from '../../operators/mac-source-policy';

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
      const slots = [
        { targetId: a.streamTargetId, pid: 42, windowId: Number(a.videoTarget.windowId), nx: 0, ny: 0, nw: 0.6, nh: 1 },
        { targetId: b.streamTargetId, pid: 42, windowId: Number(b.videoTarget.windowId), nx: 0.6, ny: 0, nw: 0.25, nh: 0.5 },
      ];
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
      // Uniform native atlas slot switches locally with 0ms; stopping the stream
      // drops any pending focus receipt so a late reply cannot resurrect a switch.
      client.startStream(a, size);
      expect(client.getSnapshot().activeTarget).toBe(a);
      const cancelled = sent.at(-1).payload;
      client.stopStream();
      await reply(cancelled, true);
      expect(client.getSnapshot().activeTarget).toBe(a);
      expect(client.getSnapshot().phase).toBe('stopping');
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
      maxBitrateBps: 4_074_074,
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
      maxBitrateBps: 5_432_099,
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
      expect(getStartPolicies()).toEqual(['all', 'all', 'relay']);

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

  it('allows explicit retry to escape cleanup-pending back to connecting while keeping plain startStream guarded', () => {
    vi.useFakeTimers();
    const sent: Array<Record<string, unknown>> = [];
    const client = new MacRemoteWindowClient({
      sendRawJson: (msg) => {
        sent.push(msg);
        return true;
      },
      onServerMessage: () => () => {},
    });
    try {
      const appTarget = makeTarget('11', 'app-window');
      client.startStream(appTarget, { width: 1280, height: 800 });
      client.stopStream();
      vi.advanceTimersByTime(12000);
      expect(client.getSnapshot().phase).toBe('cleanup-pending');
      expect(client.getSnapshot().streamState).toBe('CLEANUP_PENDING');

      client.startStream(appTarget, { width: 1280, height: 800 });
      expect(sent.filter((m) => m.type === 'remote-window-stream-start-v2-request')).toHaveLength(1);

      client.startStream(appTarget, { width: 1280, height: 800 }, { retry: true });
      expect(sent.filter((m) => m.type === 'remote-window-stream-start-v2-request')).toHaveLength(2);
      expect(client.getSnapshot().phase).toBe('connecting');
      expect(client.getSnapshot().streamState).toBe('CONNECTING');
    } finally {
      client.dispose();
      vi.useRealTimers();
    }
  });

  it('prompts Windows unlock when interactive display is unavailable and reconnects once unlocked', () => {
    const sent: Array<Record<string, unknown>> = [];
    let onMsg: ((msg: unknown) => void) | null = null;
    const client = new MacRemoteWindowClient({
      sendRawJson: (msg) => {
        sent.push(msg as Record<string, unknown>);
        return true;
      },
      onServerMessage: (handler) => {
        onMsg = handler as (msg: unknown) => void;
        return () => { onMsg = null; };
      },
    });
    try {
      onMsg?.({
        type: 'remote-window-error',
        payload: {
          requestId: 'rw-1',
          code: 'WINDOWS_INTERACTIVE_DISPLAY_UNAVAILABLE',
          message: 'Windows 当前已锁屏或未登录交互桌面',
          unlockSupported: true,
          hasSavedCredential: false,
          autoUnlockEnabled: false,
          username: 'huawei',
        },
      });
      const snapLocked = client.getSnapshot();
      expect(snapLocked.phase).toBe('error');
      expect(snapLocked.hostUnlock).toEqual({
        required: true,
        supported: true,
        hasSavedCredential: false,
        autoUnlockEnabled: false,
        username: 'huawei',
        pending: false,
        feedback: '',
      });

      client.submitRemoteUnlock({ password: 'secret', remember: true, autoUnlock: true });
      const req = sent.find((m) => m.type === 'remote-window-unlock-request') as {
        payload: { requestId: string; password?: string; remember?: boolean; autoUnlock?: boolean };
      };
      expect(req).toBeTruthy();
      expect(req.payload.password).toBe('secret');
      expect(req.payload.remember).toBe(true);
      expect(req.payload.autoUnlock).toBe(true);
      expect(client.getSnapshot().hostUnlock?.pending).toBe(true);

      onMsg?.({
        type: 'remote-window-unlock-response',
        payload: {
          requestId: req.payload.requestId,
          ok: true,
          unlocked: true,
          hasSavedCredential: true,
          autoUnlockEnabled: true,
          username: 'huawei',
          message: 'Windows 已解锁并已启用自动解锁',
        },
      });
      expect(client.getSnapshot().hostUnlock).toBeNull();
      expect(sent.some((m) => m.type === 'remote-window-targets-request')).toBe(true);
    } finally {
      client.dispose();
    }
  });

  it('staggers non-same-subnet ICE candidates and switches receiver buffer to the shared LAN playout target', async () => {
    vi.useFakeTimers();
    const sent: Array<{ type: string; payload?: Record<string, unknown> }> = [];
    let receive: ((msg: BridgeServerMessage) => void) | null = null;
    const videoReceiver = {
      track: { kind: 'video' },
      playoutDelayHint: null as number | null,
      jitterBufferTarget: null as number | null,
    };
    const fakeStats = new Map<string, Record<string, unknown>>([
      ['transport-1', { id: 'transport-1', type: 'transport', selectedCandidatePairId: 'pair-lan' }],
      ['pair-lan', { id: 'pair-lan', type: 'candidate-pair', state: 'succeeded', nominated: true, localCandidateId: 'lc-lan', remoteCandidateId: 'rc-lan', currentRoundTripTime: 0.002 }],
      ['lc-lan', { id: 'lc-lan', type: 'local-candidate', address: '192.168.99.214', candidateType: 'host' }],
      ['rc-lan', { id: 'rc-lan', type: 'remote-candidate', address: '192.168.99.120', candidateType: 'host' }],
    ]);
    let emitIceCandidate: ((ev: { candidate: { candidate: string; toJSON: () => unknown } | null }) => void) | undefined;
    let onTrack: ((ev: unknown) => void) | undefined;
    const peer = {
      connectionState: 'connected',
      iceConnectionState: 'checking',
      close: vi.fn(),
      getTransceivers: () => [],
      getReceivers: () => [videoReceiver],
      getStats: async () => fakeStats,
      setRemoteDescription: async () => {},
      createAnswer: async () => ({ type: 'answer', sdp: 'v=0\r\n' }),
      setLocalDescription: async () => {},
      set onicecandidate(fn: typeof emitIceCandidate) { emitIceCandidate = fn; },
      set ontrack(fn: typeof onTrack) { onTrack = fn; },
    };
    vi.stubGlobal('RTCPeerConnection', class { constructor() { return peer; } });
    vi.stubGlobal('MediaStream', class { constructor(tracks: unknown[]) { return { getTracks: () => tracks }; } });

    const client = new MacRemoteWindowClient({
      sendRawJson: (msg) => {
        sent.push(msg as { type: string; payload?: Record<string, unknown> });
        return true;
      },
      onServerMessage: (fn) => { receive = fn; return () => { receive = null; }; },
      getConnectedHostIp: () => '192.168.99.120',
    });

    try {
      const target = makeTarget('display:1', 'desktop');
      client.startStream(target, { width: 1920, height: 1080 });
      const streamId = client.getSnapshot().streamId!;
      await receive?.({
        type: 'remote-window-stream-offer-v2',
        payload: { requestId: 'r1', streamId, mediaPlanVersion: 2, offer: { type: 'offer', sdp: 'v=0\r\n' } },
      } as unknown as BridgeServerMessage);

      emitIceCandidate?.({
        candidate: {
          candidate: 'candidate:1 1 udp 2122260223 192.168.99.214 53624 typ host',
          toJSON: () => ({ candidate: 'candidate:1 1 udp 2122260223 192.168.99.214 53624 typ host' }),
        },
      });
      emitIceCandidate?.({
        candidate: {
          candidate: 'candidate:2 1 udp 41885439 159.75.134.56 3478 typ relay',
          toJSON: () => ({ candidate: 'candidate:2 1 udp 41885439 159.75.134.56 3478 typ relay' }),
        },
      });

      const iceMsgsImmediate = sent.filter((m) => m.type === 'remote-window-stream-ice-candidate');
      expect(iceMsgsImmediate).toHaveLength(1);
      expect(JSON.stringify(iceMsgsImmediate[0]?.payload)).toContain('192.168.99.214');

      onTrack?.({ receiver: videoReceiver, streams: [{ getTracks: () => [] }], track: { kind: 'video' } });
      await client.getNetworkStats();
      // Shared REMOTE_WINDOW_PLAYOUT_DELAY_TABLE lan/balanced row (applied via receiver-engine playout controller).
      expect(videoReceiver.playoutDelayHint).toBe(0.004);
      expect(videoReceiver.jitterBufferTarget).toBe(4);

      // Connected/ontrack cancelled the delayed relay candidate timer.
      await vi.advanceTimersByTimeAsync(600);
      expect(sent.filter((m) => m.type === 'remote-window-stream-ice-candidate')).toHaveLength(1);
    } finally {
      client.dispose();
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });

  it('restarts stream on resolutionMode/preset shape changes and prevents weak-net policy from overriding explicit 4K or sharp', () => {
    const sent: Array<{ type: string; payload?: Record<string, unknown> }> = [];
    const client = new MacRemoteWindowClient({
      sendRawJson: (msg) => {
        sent.push(msg as { type: string; payload?: Record<string, unknown> });
        return true;
      },
    });
    const display4k: RemoteWindowStreamTargetManifest = {
      ...makeTarget('display:8', 'desktop'),
      videoTarget: {
        kind: 'desktop',
        pid: 0,
        windowId: 'display:8',
        ownerName: 'Display',
        title: '主显示器 (3840×2160)',
        windowBoundsTopLeftPx: { x: 0, y: 0, width: 3840, height: 2160 },
      },
    };

    try {
      // Start in smooth + 1080p lock -> later switch to explicit 2160p then sharp
      client.updateVideoOptions({ qualityPreset: 'smooth', resolutionMode: '1080p' }, { width: 1280, height: 800 });
      client.startStream(display4k, { width: 1280, height: 800 });
      const startReqs = () => sent.filter((m) => m.type === 'remote-window-stream-start-v2-request');
      expect(startReqs()).toHaveLength(1);
      expect((startReqs()[0]?.payload as { videoProfile?: Record<string, unknown> })?.videoProfile).toMatchObject({
        maxCaptureWidth: 1920,
        maxCaptureHeight: 1080,
        preference: 'smooth',
      });

      // Explicit 4K lock overrides smooth preset and restarts stream at 3840x2160
      client.updateVideoOptions({ resolutionMode: '2160p' }, { width: 1280, height: 800 });
      expect(startReqs()).toHaveLength(2);
      expect((startReqs()[1]?.payload as { videoProfile?: Record<string, unknown> })?.videoProfile).toMatchObject({
        maxCaptureWidth: 3840,
        maxCaptureHeight: 2160,
        preference: 'smooth',
      });

      // Switching from smooth -> sharp restarts stream with quality preference & sharp 4K@60 bitrate (44 Mbps)
      client.updateVideoOptions({ qualityPreset: 'sharp' }, { width: 1280, height: 800 });
      expect(startReqs()).toHaveLength(3);
      expect((startReqs()[2]?.payload as { videoProfile?: Record<string, unknown> })?.videoProfile).toMatchObject({
        maxCaptureWidth: 3840,
        maxCaptureHeight: 2160,
        preference: 'quality',
        maxBitrateBps: 44_000_000,
      });

      // weak-net-stable must NOT downgrade explicit sharp or explicit 2160p
      writeMacNetworkPolicy('weak-net-stable');
      client.startStream(display4k, { width: 1280, height: 800 });
      expect((startReqs()[3]?.payload as { videoProfile?: Record<string, unknown> })?.videoProfile).toMatchObject({
        maxCaptureWidth: 3840,
        maxCaptureHeight: 2160,
        preference: 'quality',
        maxBitrateBps: 44_000_000,
      });

      client.updateVideoOptions({ qualityPreset: 'balanced', resolutionMode: '2160p' }, { width: 1280, height: 800 });
      const latestProfile = (startReqs()[startReqs().length - 1]?.payload as { videoProfile?: Record<string, unknown> })?.videoProfile;
      expect(latestProfile).toMatchObject({
        maxCaptureWidth: 3840,
        maxCaptureHeight: 2160,
        preference: 'quality',
      });
      expect(Number(latestProfile?.maxBitrateBps)).toBeGreaterThan(2_500_000);
    } finally {
      writeMacNetworkPolicy('auto');
      client.dispose();
    }
  });

  it('opts 4-app groups into workspaceAtlas with preserve geometry, allocates combined pixel budget, updates focus target, and stops cleanly when subsumed', () => {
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

    const mkApp = (pid: number, wid: number): RemoteWindowStreamTargetManifest => ({
      streamTargetId: `app-window:${pid}:${wid}`,
      capture: { displayId: 0 },
      geometryPolicy: 'adapt',
      workspaceAtlas: true,
      workspaceAtlasSlots: true,
      sourcePixelWidth: 1800,
      sourcePixelHeight: 1000,
      videoTarget: {
        kind: 'app-window',
        pid,
        windowId: String(wid),
        ownerName: `App${pid}`,
        title: `Window${wid}`,
        windowBoundsTopLeftPx: { x: 0, y: 0, width: 900, height: 500 },
      },
      inputTarget: { kind: 'app-window' },
    });

    const apps = [mkApp(11, 101), mkApp(12, 102), mkApp(13, 103), mkApp(14, 104)];
    client.selectStreamTargets(apps, { width: 900, height: 600 });

    const req = sent.filter((m) => m.type === 'remote-window-stream-start-v2-request').at(-1);
    expect(req?.payload?.workspaceAtlas).toBe(true);
    expect(req?.payload?.workspaceAtlasSlots).toEqual([1, 2, 3, 4]);
    expect((req?.payload?.target as RemoteWindowStreamTargetManifest)?.geometryPolicy).toBe('preserve');
    const profile = req?.payload?.videoProfile as Record<string, unknown>;
    expect(profile.maxCaptureWidth).toBe(3840);
    expect(profile.maxCaptureHeight).toBe(2160);
    // Combined 3600x2000 canvas receives full multi-app bitrate (~14+ Mbps), not 1-window ~3.7 Mbps
    expect(Number(profile.maxBitrateBps)).toBeGreaterThanOrEqual(10_000_000);

    // Switching focus to a follower pane updates activeTarget without dropping selectedTargets
    client.focusStreamTarget(apps[2]!.streamTargetId, 13, 103);
    expect(client.getSnapshot().activeTarget?.streamTargetId).toBe(apps[2]!.streamTargetId);
    expect(client.getSnapshot().selectedTargets).toHaveLength(4);
    const focusMsg = sent.filter((m) => m.type === 'remote-window-stream-update-focus').at(-1);
    expect(focusMsg?.payload?.targetId).toBe(apps[2]!.streamTargetId);

    // Subsumption notification stops cleanly with zero silent recovery
    const activeStreamId = client.getSnapshot().streamId;
    onServerMessage!({
      type: 'remote-window-stream-status',
      payload: {
        streamId: activeStreamId,
        phase: 'stopped',
        reason: 'subsumed_by_group',
        message: '窗口已并入 App 组合，独立流已自动取消',
      },
    });
    expect(client.getSnapshot().phase).toBe('stopped');
    expect(client.getSnapshot().streamId).toBeNull();
    client.dispose();
  });

  it('surfaces selectable encoder conflict dialog on remote_window_encoder_budget_exceeded and retries with evictStreamId', () => {
    vi.useFakeTimers();
    const sent: Array<{ type: string; payload?: Record<string, unknown> }> = [];
    let onServerMessage: ((msg: BridgeServerMessage) => void) | null = null;
    const client = new MacRemoteWindowClient({
      sendRawJson: (msg) => {
        sent.push(msg as { type: string; payload?: Record<string, unknown> });
        return true;
      },
      onServerMessage: (h) => {
        onServerMessage = h;
        return () => {
          onServerMessage = null;
        };
      },
      getState: () => ({ connection: { status: 'connected' } }),
      subscribe: () => () => {},
    });

    try {
      const target = makeTarget('display:1', 'desktop');
      client.startStream(target, { width: 1280, height: 800 });
      const failedStreamId = client.getSnapshot().streamId!;

      onServerMessage!({
        type: 'remote-window-error',
        payload: {
          requestId: 'req-conflict',
          streamId: failedStreamId,
          code: 'remote_window_encoder_budget_exceeded',
          message: '硬件编码器已满',
          maxEncoders: 2,
          activeStreams: [
            {
              streamId: 'old-stream-1',
              targetId: 'display:2',
              targetTitle: 'Side Monitor',
              width: 1920,
              height: 1080,
              subscriberCount: 1,
              isDesktop: true,
            },
          ],
        },
      } as unknown as BridgeServerMessage);

      expect(client.getSnapshot().phase).toBe('error');
      expect(client.getSnapshot().encoderConflict).toMatchObject({
        failedStreamId,
        maxEncoders: 2,
        message: '硬件编码器已满',
      });

      const beforeAdvance = sent.filter((m) => m.type === 'remote-window-stream-start-v2-request').length;
      vi.advanceTimersByTime(5000);
      expect(sent.filter((m) => m.type === 'remote-window-stream-start-v2-request')).toHaveLength(beforeAdvance);

      client.resolveEncoderConflictByEvicting('old-stream-1', { width: 1280, height: 800 });
      expect(client.getSnapshot().encoderConflict).toBeNull();
      const latestStart = sent.filter((m) => m.type === 'remote-window-stream-start-v2-request').at(-1);
      expect(latestStart?.payload?.evictStreamId).toBe('old-stream-1');
    } finally {
      client.dispose();
      vi.useRealTimers();
    }
  });

  it('requests compact keyframe on decoder stall then triggers takeover reconnect when framesDecoded stays frozen', async () => {
    vi.useFakeTimers();
    const sent: Array<{ type: string; payload?: Record<string, unknown> }> = [];
    const dcSent: string[] = [];
    let onServerMessage: ((msg: BridgeServerMessage) => void) | null = null;
    let onTrack: ((ev: { receiver: { playoutDelayHint?: number; jitterBufferTarget?: number }; streams: Array<{ getTracks: () => unknown[] }>; track: { kind: string } }) => void) | null = null;
    const channel = {
      label: 'zterm-input',
      readyState: 'open',
      bufferedAmount: 0,
      send: (d: unknown) => { dcSent.push(String(d)); },
      close: () => {},
      onopen: null as (() => void) | null,
      onclose: null as (() => void) | null,
      onmessage: null as (() => void) | null,
    };
    const videoReceiver = { track: { kind: 'video' }, playoutDelayHint: undefined as number | undefined, jitterBufferTarget: undefined as number | undefined };
    let packetsRecv = 10;
    let pliCount = 0;
    const peer = {
      connectionState: 'connected',
      iceConnectionState: 'connected',
      ondatachannel: null as ((ev: { channel: typeof channel }) => void) | null,
      oniceconnectionstatechange: null as (() => void) | null,
      onconnectionstatechange: null as (() => void) | null,
      createDataChannel: () => channel,
      addTransceiver: () => {},
      close: vi.fn(),
      getTransceivers: () => [],
      getReceivers: () => [videoReceiver],
      getStats: async () => {
        packetsRecv += 100;
        pliCount += 1;
        return new Map<string, Record<string, unknown>>([
          ['in1', { type: 'inbound-rtp', kind: 'video', bytesReceived: packetsRecv * 1000, packetsLost: 0, packetsReceived: packetsRecv, freezeCount: 0, pliCount, framesDecoded: 10, framesPerSecond: 0 }],
          ['tr1', { type: 'transport', selectedCandidatePairId: 'cp1' }],
          ['cp1', { type: 'candidate-pair', selected: true, state: 'succeeded', currentRoundTripTime: 0.04, localCandidateId: 'lc1' }],
          ['lc1', { type: 'local-candidate', ip: '100.66.1.82', candidateType: 'host' }],
        ]);
      },
      setRemoteDescription: async () => {},
      createAnswer: async () => ({ type: 'answer', sdp: 'v=0\r\n' }),
      setLocalDescription: async () => {},
      set onicecandidate(_fn: unknown) {},
      set ontrack(fn: typeof onTrack) { onTrack = fn; },
    };
    vi.stubGlobal('RTCPeerConnection', class { constructor() { return peer; } });
    vi.stubGlobal('MediaStream', class { constructor(tracks: unknown[]) { return { getTracks: () => tracks }; } });

    const client = new MacRemoteWindowClient({
      sendRawJson: (msg) => {
        sent.push(msg as { type: string; payload?: Record<string, unknown> });
        return true;
      },
      onServerMessage: (h) => { onServerMessage = h; return () => { onServerMessage = null; }; },
      getState: () => ({ connection: { status: 'connected' } }),
      subscribe: () => () => {},
    });

    try {
      client.startStream(makeTarget('display:1', 'desktop'), { width: 1280, height: 800 });
      const streamId = client.getSnapshot().streamId!;
      await onServerMessage?.({
        type: 'remote-window-stream-offer-v2',
        payload: { requestId: 'r1', streamId, mediaPlanVersion: 2, offer: { type: 'offer', sdp: 'v=0\r\n' } },
      } as unknown as BridgeServerMessage);
      peer.ondatachannel?.({ channel });
      onTrack?.({ receiver: videoReceiver, streams: [{ getTracks: () => [] }], track: { kind: 'video' } });

      // Tick 1 establishes baseline framesDecoded=10; Tick 2 observes; Tick 3 sends compact keyframe
      await vi.advanceTimersByTimeAsync(1100);
      await client.getNetworkStats();
      await vi.advanceTimersByTimeAsync(1100);
      await client.getNetworkStats();
      await vi.advanceTimersByTimeAsync(1100);
      await client.getNetworkStats();
      expect(dcSent).toContain('zterm-media-v1:keyframe');

      const startCountBefore = sent.filter((m) => m.type === 'remote-window-stream-start-v2-request').length;
      // Under the 7s / 5-tick decode-stall gate, ticks through ~5.1s stall duration keep requesting keyframes without killing the stream.
      for (let i = 0; i < 2; i++) {
        await vi.advanceTimersByTimeAsync(2000);
        await client.getNetworkStats();
      }
      expect(sent.filter((m) => m.type === 'remote-window-stream-start-v2-request').length).toBe(startCountBefore);
      // At >= 7s stall duration and >= 5 stalled ticks, escalate once via background Make-Before-Break takeover reconnect.
      await vi.advanceTimersByTimeAsync(2000);
      await client.getNetworkStats();
      const startReqs = sent.filter((m) => m.type === 'remote-window-stream-start-v2-request');
      expect(startReqs.length).toBeGreaterThan(startCountBefore);
      expect(startReqs.at(-1)?.payload?.takeover).toBe(true);
      // Zero-blackout Make-Before-Break: last decoded MediaStream stays frozen on screen during recovery.
      expect(client.getSnapshot().phase).toBe('streaming');
      expect(client.getSnapshot().reconnecting).toBe(true);
      expect(client.getSnapshot().mediaStream).not.toBeNull();
    } finally {
      client.dispose();
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });

  it('rebinds saved single-app and merged multi-app tabs by canonical app name after restart or host switch', async () => {
    const peer = {
      connectionState: 'connected',
      close: vi.fn(),
      getTransceivers: () => [],
      setRemoteDescription: async () => {},
      createAnswer: async () => ({ type: 'answer', sdp: 'ok' }),
      setLocalDescription: async () => {},
      ontrack: undefined as undefined | ((ev: unknown) => void),
    };
    vi.stubGlobal('RTCPeerConnection', class { constructor() { return peer; } });
    const sent: Array<{ type: string; payload?: Record<string, unknown> }> = [];
    let receive: (msg: BridgeServerMessage) => void = () => {};

    const singleClient = new MacRemoteWindowClient(
      {
        sendRawJson: (msg) => { sent.push(msg as { type: string; payload?: Record<string, unknown> }); return true; },
        onServerMessage: (fn) => { receive = fn; return () => {}; },
      },
      true,
      'host-single-rebind',
      'app-window:101:202',
      ['app-window:101:202'],
      { targetRef: 'app-window:101:202', appName: 'Antigravity', appBundleId: 'com.google.antigravity' },
    );

    const desktopTarget = makeTarget('display:1', 'desktop');
    const restartedAntigravity: RemoteWindowStreamTargetManifest = {
      ...makeTarget('app-window:8888:9999', 'app-window'),
      videoTarget: {
        ...makeTarget('app-window:8888:9999', 'app-window').videoTarget,
        pid: 8888,
        ownerName: 'Anti Gravity',
        appBundleId: 'linux.antigravity',
        title: 'zterm workspace',
      },
    };
    const restartedGemini: RemoteWindowStreamTargetManifest = {
      ...makeTarget('app-window:7777:6666', 'app-window'),
      videoTarget: {
        ...makeTarget('app-window:7777:6666', 'app-window').videoTarget,
        pid: 7777,
        ownerName: 'Gemini',
        appBundleId: 'com.gemini.desktop',
        title: 'Main Chat',
      },
    };

    try {
      await receive({
        type: 'remote-window-targets-response',
        payload: {
          requestId: 'req-single',
          targets: [desktopTarget, restartedGemini, restartedAntigravity],
        },
      } as unknown as BridgeServerMessage);

      expect(singleClient.getSnapshot().activeTarget?.streamTargetId).toBe('app-window:8888:9999');
      const startSingle = sent.find((m) => m.type === 'remote-window-stream-start-v2-request');
      expect((startSingle?.payload?.target as { streamTargetId?: string } | undefined)?.streamTargetId).toBe('app-window:8888:9999');
    } finally {
      singleClient.dispose();
    }

    sent.length = 0;
    const multiClient = new MacRemoteWindowClient(
      {
        sendRawJson: (msg) => { sent.push(msg as { type: string; payload?: Record<string, unknown> }); return true; },
        onServerMessage: (fn) => { receive = fn; return () => {}; },
      },
      true,
      'host-multi-rebind',
      'app-window:101:202',
      ['app-window:101:202', 'app-window:303:404'],
      { targetRef: 'app-window:101:202', appName: 'Antigravity' },
      [
        { targetRef: 'app-window:101:202', appName: 'Antigravity' },
        { targetRef: 'app-window:303:404', appName: 'Gemini Desktop' },
      ],
      'group',
    );

    try {
      await receive({
        type: 'remote-window-targets-response',
        payload: {
          requestId: 'req-multi',
          targets: [desktopTarget, restartedAntigravity, restartedGemini],
        },
      } as unknown as BridgeServerMessage);

      expect(multiClient.getSnapshot().selectedTargets.map((t) => t.streamTargetId)).toEqual([
        'app-window:8888:9999',
        'app-window:7777:6666',
      ]);
      const startMulti = sent.find((m) => m.type === 'remote-window-stream-start-v2-request');
      expect(
        (startMulti?.payload?.selectedTargets as RemoteWindowStreamTargetManifest[] | undefined)?.map(
          (t) => t.streamTargetId,
        ),
      ).toEqual([
        'app-window:8888:9999',
        'app-window:7777:6666',
      ]);
    } finally {
      multiClient.dispose();
      vi.unstubAllGlobals();
    }
  });

  it('sends ZVM1 binary virtual mic PCM over active zterm-audio channel and clears ref on dispose', async () => {
    const sentBinary: Array<ArrayBuffer | ArrayBufferView> = [];
    const audioChannel = {
      label: 'zterm-audio',
      readyState: 'open',
      binaryType: 'blob' as BinaryType,
      onmessage: null as ((ev: unknown) => void) | null,
      send: (data: ArrayBuffer | ArrayBufferView) => { sentBinary.push(data); },
      close: vi.fn(),
    };
    const peer = {
      connectionState: 'connected',
      close: vi.fn(),
      getTransceivers: () => [],
      setRemoteDescription: async () => {},
      createAnswer: async () => ({ type: 'answer', sdp: 'ok' }),
      setLocalDescription: async () => {},
      ondatachannel: undefined as undefined | ((ev: { channel: typeof audioChannel }) => void),
    };
    vi.stubGlobal('RTCPeerConnection', class { constructor() { return peer; } });
    let receive: (msg: BridgeServerMessage) => void = () => {};
    const client = new MacRemoteWindowClient({
      sendRawJson: () => true,
      onServerMessage: (fn) => { receive = fn; return () => {}; },
    });
    try {
      const target = makeTarget('11', 'app-window');
      const samples = new Int16Array([10, -20, 300]);
      expect(client.sendVirtualMicPcm(samples, 16000)).toBe(false);

      client.startStream(target, { width: 900, height: 600 });
      const streamId = client.getSnapshot().streamId;
      receive({
        type: 'remote-window-stream-offer-v2',
        payload: { streamId, offer: { type: 'offer', sdp: 'ok' } },
      } as unknown as BridgeServerMessage);
      await vi.waitFor(() => expect(peer.ondatachannel).toBeTypeOf('function'));
      peer.ondatachannel!({ channel: audioChannel });

      expect(client.sendVirtualMicPcm(samples, 16000)).toBe(true);
      expect(sentBinary).toHaveLength(1);
      const frame = sentBinary[0] as Uint8Array;
      expect(Array.from(frame.subarray(0, 4))).toEqual([0x5a, 0x56, 0x4d, 0x31]);
      expect(new DataView(frame.buffer, frame.byteOffset, 8).getUint32(4, true)).toBe(16000);
      expect(Array.from(new Int16Array(frame.buffer, frame.byteOffset + 8, 3))).toEqual([10, -20, 300]);

      client.dispose();
      expect(client.sendVirtualMicPcm(samples, 16000)).toBe(false);
    } finally {
      client.dispose();
      vi.unstubAllGlobals();
    }
  });

  it('drops incoming zterm-audio binary frames when auto-remote-audio is disabled', async () => {
    const { writeAutoRemoteAudioEnabled } = await import('@zterm/shared');
    const audioChannel = {
      label: 'zterm-audio',
      readyState: 'open',
      binaryType: 'blob' as BinaryType,
      onmessage: null as ((ev: { data: unknown }) => void) | null,
      send: vi.fn(),
      close: vi.fn(),
    };
    const peer = {
      connectionState: 'connected',
      close: vi.fn(),
      getTransceivers: () => [],
      setRemoteDescription: async () => {},
      createAnswer: async () => ({ type: 'answer', sdp: 'ok' }),
      setLocalDescription: async () => {},
      ondatachannel: undefined as undefined | ((ev: { channel: typeof audioChannel }) => void),
      ontrack: undefined as undefined | ((ev: { track: { id: string; kind: string }; receiver: object; streams: MediaStream[] }) => void),
    };
    vi.stubGlobal('RTCPeerConnection', class { constructor() { return peer; } });
    let receive: (msg: BridgeServerMessage) => void = () => {};
    const client = new MacRemoteWindowClient({
      sendRawJson: () => true,
      onServerMessage: (fn) => { receive = fn; return () => {}; },
    });
    try {
      const target = makeTarget('12', 'app-window');
      client.startStream(target, { width: 900, height: 600 });
      const streamId = client.getSnapshot().streamId;
      receive({
        type: 'remote-window-stream-offer-v2',
        payload: { streamId, offer: { type: 'offer', sdp: 'ok' } },
      } as unknown as BridgeServerMessage);
      await vi.waitFor(() => expect(peer.ondatachannel).toBeTypeOf('function'));
      peer.ondatachannel!({ channel: audioChannel });
      // zterm-audio DC is reserved for upstream ZVM1; downstream frames are not attached.
      expect(audioChannel.onmessage).toBeNull();

      // WebRTC RTP audio track updates snapshot.audioTrack without clobbering mediaStream.
      const fakeAudioTrack = { id: 'opus-audio-1', kind: 'audio' };
      peer.ontrack?.({ track: fakeAudioTrack, receiver: {}, streams: [] });
      expect(client.getSnapshot().audioTrack).toBe(fakeAudioTrack);
      expect(client.getSnapshot().mediaStream).toBeNull();
    } finally {
      writeAutoRemoteAudioEnabled(true);
      client.dispose();
      vi.unstubAllGlobals();
    }
  });

  it('prefers binary ZVM1 sender in MacVirtualMicController and falls back to JSON only when false', async () => {
    const { MacVirtualMicController } = await import('./MacVirtualMicController');
    const origNav = globalThis.navigator;
    const origAudioCtx = (globalThis as { AudioContext?: unknown }).AudioContext;
    const origWindow = (globalThis as { window?: unknown }).window;
    const btoaSpy = vi.spyOn(globalThis, 'btoa');
    let onAudio: ((ev: { inputBuffer: { getChannelData: () => Float32Array } }) => void) | null = null;
    const fakeProcessor = {
      connect: vi.fn(),
      disconnect: vi.fn(),
      set onaudioprocess(fn: typeof onAudio) { onAudio = fn; },
    };
    const fakeCtx = {
      sampleRate: 16000,
      destination: {},
      createMediaStreamSource: () => ({ connect: vi.fn(), disconnect: vi.fn() }),
      createScriptProcessor: () => fakeProcessor,
      close: vi.fn().mockResolvedValue(undefined),
    };
    const fakeStream = { getTracks: () => [{ stop: vi.fn() }] };
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: { mediaDevices: { getUserMedia: vi.fn().mockResolvedValue(fakeStream) } },
    });
    (globalThis as { AudioContext?: unknown }).AudioContext = class { constructor() { return fakeCtx; } };
    (globalThis as { window?: unknown }).window = { AudioContext: (globalThis as { AudioContext?: unknown }).AudioContext };

    try {
      const sentJson: Array<{ type: string; payload?: unknown }> = [];
      let binaryOk = true;
      const binaryCalls: Array<{ pcm: Int16Array; rate: number }> = [];
      const controller = new MacVirtualMicController(
        { sendRawJson: (msg) => { sentJson.push(msg as { type: string; payload?: unknown }); return true; } },
        (pcm, rate) => {
          binaryCalls.push({ pcm, rate });
          return binaryOk;
        },
      );
      await controller.start();
      expect(onAudio).toBeTypeOf('function');

      onAudio!({ inputBuffer: { getChannelData: () => new Float32Array([0, 0.5, -0.5]) } });
      expect(binaryCalls).toHaveLength(1);
      expect(btoaSpy).not.toHaveBeenCalled();
      expect(sentJson.filter((m) => m.type === 'virtual-mic-audio')).toHaveLength(0);

      binaryOk = false;
      onAudio!({ inputBuffer: { getChannelData: () => new Float32Array([0, 0.25]) } });
      expect(binaryCalls).toHaveLength(2);
      expect(btoaSpy).toHaveBeenCalledTimes(1);
      expect(sentJson.filter((m) => m.type === 'virtual-mic-audio')).toHaveLength(1);

      controller.dispose();
    } finally {
      btoaSpy.mockRestore();
      Object.defineProperty(globalThis, 'navigator', { configurable: true, value: origNav });
      (globalThis as { AudioContext?: unknown }).AudioContext = origAudioCtx;
      (globalThis as { window?: unknown }).window = origWindow;
    }
  });

  it('never applies global weak-net-stable cap to private RFC1918 LAN hosts and excludes Tailscale CGNAT', () => {
    window.localStorage.setItem('zterm:remote-window:network-policy-v1', 'weak-net-stable');
    const makeCapturedStartPayload = (ip: string) => {
      const sent: Array<{ type: string; payload?: { networkPathHint?: string; videoProfile?: { maxBitrateBps: number; maxFrameRateFps: number; preference: string } } }> = [];
      const client = new MacRemoteWindowClient({
        sendRawJson: (msg) => {
          sent.push(msg as typeof sent[number]);
          return true;
        },
        onServerMessage: () => () => {},
        getState: () => ({ connection: { status: 'connected' } }),
        getConnectedHostIp: () => ip,
      });
      try {
        client.startStream({
          streamTargetId: 'display:0',
          capture: { displayId: 0 },
          videoTarget: { kind: 'desktop', pid: 0, windowId: '0', title: 'Main Display' },
          inputTarget: { kind: 'desktop-display' },
        } as any, { width: 1920, height: 1080 });
        return sent.find((m) => m.type === 'remote-window-stream-start-v2-request')?.payload;
      } finally {
        client.dispose();
      }
    };

    const lanPayload = makeCapturedStartPayload('192.168.99.120');
    const tsPayload = makeCapturedStartPayload('100.86.84.63');
    const lanProfile = lanPayload?.videoProfile;
    const tsProfile = tsPayload?.videoProfile;
    expect(lanPayload?.networkPathHint).toBe('lan');
    expect(tsPayload?.networkPathHint).toBe('wan');
    expect(lanProfile).toBeDefined();
    expect(tsProfile).toBeDefined();
    expect(lanProfile!.maxBitrateBps).toBeGreaterThan(2_500_000);
    expect(lanProfile!.maxFrameRateFps).toBeGreaterThan(15);
    expect(tsProfile!.maxBitrateBps).toBeLessThanOrEqual(2_500_000);
    expect(tsProfile!.maxFrameRateFps).toBeLessThanOrEqual(15);
    expect(tsProfile!.preference).toBe('smooth');
  });

  it('surfaces supported groups on conflict error, updates selectedTargets on accept, and syncs shared group member changes', async () => {
    const sent: Array<{ type: string; payload?: Record<string, unknown> }> = [];
    let receive: (msg: BridgeServerMessage) => void | Promise<void> = () => {};
    const makeApp = (pid: number, wid: string, title: string): RemoteWindowStreamTargetManifest => ({
      streamTargetId: `app-window:${pid}:${wid}`,
      workspaceAtlas: true,
      workspaceAtlasSlots: true,
      sourcePixelWidth: 1200,
      sourcePixelHeight: 800,
      videoTarget: {
        kind: 'app-window',
        pid,
        windowId: wid,
        title,
        ownerName: title,
        isOnScreen: true,
        windowBoundsTopLeftPx: { x: 0, y: 0, width: 1200, height: 800 },
      },
      inputTarget: { kind: 'app-window', pid, windowId: wid },
      focusPolicy: 'target-window',
      inputRoute: 'window-native',
      capture: { source: 'ScreenCaptureKit', frameWidth: 1200, frameHeight: 800 },
    } as RemoteWindowStreamTargetManifest);
    const appA = makeApp(10, '100', 'Chrome');
    const appB = makeApp(20, '200', 'iTerm2');
    const appC = makeApp(30, '300', 'Finder');

    const client = new MacRemoteWindowClient(
      {
        sendRawJson: (msg) => { sent.push(msg as { type: string; payload?: Record<string, unknown> }); return true; },
        onServerMessage: (fn) => { receive = fn; return () => {}; },
      },
      false,
      'host-group-conflict',
    );
    try {
      await receive({
        type: 'remote-window-targets-response',
        payload: { requestId: 'r1', targets: [appA, appB, appC] },
      } as unknown as BridgeServerMessage);
      client.startStream(appA, { width: 1280, height: 800 }, { selectedTargets: [appA, appB] });
      const failedStreamId = client.getSnapshot().streamId!;

      const activeGroup = {
        groupId: 'app-group:-11:100:0',
        kind: 'app-group' as const,
        title: 'App 组合 (2 个窗口)',
        subscriberCount: 1,
        streamIds: ['other-s1'],
        width: 1920,
        height: 1080,
        fps: 30,
        bitrateBps: 4_000_000,
        members: [
          { targetId: appA.streamTargetId, pid: 10, windowId: '100', title: 'Chrome' },
          { targetId: appC.streamTargetId, pid: 30, windowId: '300', title: 'Finder' },
        ],
      };
      await receive({
        type: 'remote-window-error',
        payload: {
          requestId: 'req-conflict',
          streamId: failedStreamId,
          code: 'remote_window_group_conflict',
          message: '是否选择已经支持的这个组合？',
          activeGroups: [activeGroup],
        },
      } as unknown as BridgeServerMessage);

      const snapConflict = client.getSnapshot();
      expect(snapConflict.encoderConflict?.activeGroups).toHaveLength(1);
      expect(snapConflict.selectedTargets.map((t) => t.streamTargetId)).toEqual([
        appA.streamTargetId,
        appB.streamTargetId,
      ]);

      // Unrelated source-unavailable errors with activeGroups must never open encoderConflict.
      client.dismissEncoderConflict();
      client.startStream(appA, { width: 1280, height: 800 }, { selectedTargets: [appA, appB] });
      const nonConflictStreamId = client.getSnapshot().streamId!;
      await receive({
        type: 'remote-window-error',
        payload: {
          requestId: 'req-unavailable',
          streamId: nonConflictStreamId,
          code: 'remote_window_source_unavailable',
          message: '无法打开所选来源，请刷新来源列表后重试。',
          activeGroups: [activeGroup],
        },
      } as unknown as BridgeServerMessage);
      expect(client.getSnapshot().encoderConflict).toBeNull();

      // Screen recording permission denial must stop silent recovery and never open encoderConflict.
      client.startStream(appA, { width: 1280, height: 800 }, { selectedTargets: [appA] });
      const tccDeniedStreamId = client.getSnapshot().streamId!;
      await receive({
        type: 'remote-window-error',
        payload: {
          requestId: 'req-tcc',
          streamId: tccDeniedStreamId,
          code: 'remote_window_screen_recording_denied',
          message: '主机未授予“屏幕录制”权限。',
          activeGroups: [activeGroup],
        },
      } as unknown as BridgeServerMessage);
      expect(client.getSnapshot().encoderConflict).toBeNull();
      expect(client.getSnapshot().phase).toBe('error');
      expect(client.getSnapshot().reconnecting).toBe(false);
      expect(client.getSnapshot().error).toContain('屏幕录制');

      sent.length = 0;
      client.acceptSupportedGroupConflict(activeGroup, { width: 1280, height: 800 });
      expect(client.getSnapshot().encoderConflict).toBeNull();
      expect(client.getSnapshot().selectedTargets.map((t) => t.streamTargetId)).toEqual([
        appA.streamTargetId,
        appC.streamTargetId,
      ]);
      const joinStart = sent.find((m) => m.type === 'remote-window-stream-start-v2-request');
      expect(joinStart?.payload?.joinGroupId).toBe(activeGroup.groupId);

      // Shared group member change broadcast drops removed appA, keeps appC, and does NOT inject newly added appB.
      const nextStreamId = client.getSnapshot().streamId!;
      await receive({
        type: 'remote-window-atlas-layout',
        payload: {
          streamId: nextStreamId,
          layoutRev: 2,
          groupId: 'app-group:-11:200:0',
          members: [
            { targetId: appB.streamTargetId, pid: 20, windowId: '200', title: 'iTerm2' },
            { targetId: appC.streamTargetId, pid: 30, windowId: '300', title: 'Finder' },
          ],
          atlasBounds: { x: 0, y: 0, w: 1920, h: 1080 },
          tiledLayout: { cols: 2, rows: 2, slots: [] },
        },
      } as unknown as BridgeServerMessage);
      expect(client.getSnapshot().selectedTargets.map((t) => t.streamTargetId)).toEqual([
        appC.streamTargetId,
      ]);
      expect(client.getSnapshot().activeTarget?.streamTargetId).toBe(appC.streamTargetId);

      // Suggested group omits joinGroupId so the client creates the supported 1+4 atlas.
      sent.length = 0;
      client.acceptSupportedGroupConflict({ ...activeGroup, groupId: 'suggested-app-group:123', suggested: true }, { width: 1280, height: 800 });
      const suggestedStart = sent.find((m) => m.type === 'remote-window-stream-start-v2-request');
      expect(suggestedStart?.payload?.joinGroupId).toBeUndefined();
    } finally {
      client.dispose();
    }
  });

  it('auto-joins live server shared group but never auto-restores saved-app-group', async () => {
    let receive: (msg: BridgeServerMessage) => void | Promise<void> = () => {};
    const sent: Array<Record<string, any>> = [];
    const appA = makeTarget('100', 'app-window');
    appA.videoTarget.pid = 10;
    appA.videoTarget.ownerName = 'Safari';
    appA.videoTarget.title = 'Safari';
    const appB = makeTarget('200', 'app-window');
    appB.videoTarget.pid = 20;
    appB.videoTarget.ownerName = 'iTerm2';
    appB.videoTarget.title = 'iTerm2';

    const client = new MacRemoteWindowClient(
      {
        sendRawJson: (msg) => { sent.push(msg as Record<string, any>); return true; },
        onServerMessage: (fn) => { receive = fn; return () => {}; },
      },
      false,
      'host-shared-auto',
      undefined,
      undefined,
      undefined,
      undefined,
      true,
    );
    try {
      await receive({
        type: 'remote-window-targets-response',
        payload: {
          targets: [appA, appB],
          activeGroups: [{
            groupId: 'app-group:-10:100:0',
            kind: 'app-group',
            members: [
              { targetId: '100', pid: 10, windowId: '100', title: 'Safari' },
              { targetId: '200', pid: 20, windowId: '200', title: 'iTerm2' },
            ],
          }],
        },
      } as unknown as BridgeServerMessage);
      const joinMsg = sent.find((m) => m.type === 'remote-window-stream-start-v2-request');
      expect(joinMsg?.payload?.joinGroupId).toBe('app-group:-10:100:0');
      expect(client.getSnapshot().selectedTargets.map((t) => t.streamTargetId)).toEqual(['100', '200']);
    } finally {
      client.dispose();
    }

    sent.length = 0;
    const restoreClient = new MacRemoteWindowClient(
      {
        sendRawJson: (msg) => { sent.push(msg as Record<string, any>); return true; },
        onServerMessage: (fn) => { receive = fn; return () => {}; },
      },
      false,
      'host-shared-saved',
      undefined,
      undefined,
      undefined,
      undefined,
      true,
    );
    try {
      await receive({
        type: 'remote-window-targets-response',
        payload: {
          targets: [appA, appB],
          activeGroups: [{
            groupId: 'saved-app-group:abc',
            kind: 'app-group',
            suggested: true,
            members: [
              { targetId: '100', pid: 10, windowId: '100', title: 'Safari' },
              { targetId: '200', pid: 20, windowId: '200', title: 'iTerm2' },
            ],
          }],
        },
      } as unknown as BridgeServerMessage);
      const restoreMsg = sent.find((m) => m.type === 'remote-window-stream-start-v2-request');
      expect(restoreMsg).toBeUndefined();
      expect(restoreClient.getSnapshot().phase).toBe('idle');
      expect(restoreClient.getSnapshot().activeTarget).toBeNull();
    } finally {
      restoreClient.dispose();
    }
  });

  it('never hijacks fullscreen or standalone sources into a live or saved shared app group', async () => {
    const display = makeTarget('display:1', 'desktop');
    display.videoTarget.title = '显示器 1';
    const appA = makeTarget('100', 'app-window');
    appA.videoTarget.pid = 10;
    appA.videoTarget.ownerName = 'Safari';
    appA.videoTarget.title = 'Safari';
    const appB = makeTarget('200', 'app-window');
    appB.videoTarget.pid = 20;
    appB.videoTarget.ownerName = 'iTerm2';
    appB.videoTarget.title = 'iTerm2';
    const liveGroup = {
      groupId: 'app-group:-11:999:0',
      kind: 'app-group',
      suggested: false,
      members: [
        { targetId: '100', pid: 10, windowId: '100', title: 'Safari' },
        { targetId: '200', pid: 20, windowId: '200', title: 'iTerm2' },
      ],
    };

    const sent: Array<Record<string, any>> = [];
    let receive: (msg: BridgeServerMessage) => void = () => {};
    const fsClient = new MacRemoteWindowClient(
      {
        sendRawJson: (msg) => { sent.push(msg as Record<string, any>); return true; },
        onServerMessage: (fn) => { receive = fn; return () => {}; },
      },
      false,
      'fullscreen-never-hijacked',
      undefined,
      undefined,
      undefined,
      undefined,
      'fullscreen',
      ['codec:h264', 'codec:hevc'],
    );
    try {
      await receive({
        type: 'remote-window-targets-response',
        payload: { targets: [display, appA, appB], activeGroups: [liveGroup] },
      } as unknown as BridgeServerMessage);
      const startMsg = sent.find((m) => m.type === 'remote-window-stream-start-v2-request');
      expect(startMsg).toBeTruthy();
      expect(startMsg?.payload?.target?.streamTargetId).toBe('display:1');
      expect(startMsg?.payload?.joinGroupId).toBeUndefined();
      // H.264 default + supportedCodecs reported cleanly even when host supports HEVC.
      expect(startMsg?.payload?.videoProfile?.preferredCodec).toBe('h264');
      expect(startMsg?.payload?.videoProfile?.supportedCodecs).toEqual(['h264']);
      expect(fsClient.getSnapshot().selectedTargets.length).toBeLessThanOrEqual(1);
    } finally {
      fsClient.dispose();
    }

    sent.length = 0;
    const standaloneClient = new MacRemoteWindowClient(
      {
        sendRawJson: (msg) => { sent.push(msg as Record<string, any>); return true; },
        onServerMessage: (fn) => { receive = fn; return () => {}; },
      },
      false,
      'standalone-never-hijacked',
      '200',
      undefined,
      { appName: 'iTerm2', title: 'iTerm2' },
      undefined,
      'standalone',
      ['codec:h264'],
    );
    try {
      await receive({
        type: 'remote-window-targets-response',
        payload: { targets: [display, appA, appB], activeGroups: [liveGroup] },
      } as unknown as BridgeServerMessage);
      const startMsg = sent.find((m) => m.type === 'remote-window-stream-start-v2-request');
      expect(startMsg).toBeTruthy();
      expect(startMsg?.payload?.target?.streamTargetId).toBe('200');
      expect(startMsg?.payload?.joinGroupId).toBeUndefined();
      expect(standaloneClient.getSnapshot().selectedTargets.length).toBeLessThanOrEqual(1);
    } finally {
      standaloneClient.dispose();
    }

    // Embedded standalone with NO explicit target stays idle (shows picker, never auto-starts).
    sent.length = 0;
    const standalonePickerClient = new MacRemoteWindowClient(
      {
        sendRawJson: (msg) => { sent.push(msg as Record<string, any>); return true; },
        onServerMessage: (fn) => { receive = fn; return () => {}; },
      },
      false,
      'standalone-picker-idle',
      undefined,
      undefined,
      undefined,
      undefined,
      'standalone',
      ['codec:h264'],
    );
    try {
      await receive({
        type: 'remote-window-targets-response',
        payload: { targets: [display, appA, appB], activeGroups: [liveGroup] },
      } as unknown as BridgeServerMessage);
      expect(sent.find((m) => m.type === 'remote-window-stream-start-v2-request')).toBeUndefined();
      expect(standalonePickerClient.getSnapshot().phase).toBe('idle');
      expect(standalonePickerClient.getSnapshot().activeTarget).toBeNull();
    } finally {
      standalonePickerClient.dispose();
    }

    // Embedded fullscreen with NO display target NEVER falls back to an app window.
    sent.length = 0;
    const fsNoDisplayClient = new MacRemoteWindowClient(
      {
        sendRawJson: (msg) => { sent.push(msg as Record<string, any>); return true; },
        onServerMessage: (fn) => { receive = fn; return () => {}; },
      },
      false,
      'fullscreen-never-app-fallback',
      undefined,
      undefined,
      undefined,
      undefined,
      'fullscreen',
      ['codec:h264'],
    );
    try {
      await receive({
        type: 'remote-window-targets-response',
        payload: { targets: [appA, appB], activeGroups: [liveGroup] },
      } as unknown as BridgeServerMessage);
      expect(sent.find((m) => m.type === 'remote-window-stream-start-v2-request')).toBeUndefined();
      expect(fsNoDisplayClient.getSnapshot().phase).toBe('idle');
      expect(fsNoDisplayClient.getSnapshot().activeTarget).toBeNull();
    } finally {
      fsNoDisplayClient.dispose();
    }

    // Generic 'remote-stream' defaults to 'fullscreen' (never 'group').
    expect(normalizeBindPaneHostMode('remote-stream')).toBe('fullscreen');
  });

  it('keeps setHostCapabilities idempotent and avoids emitting redundant snapshots', () => {
    const client = new MacRemoteWindowClient(
      {
        sendRawJson: () => true,
        onServerMessage: () => () => {},
      },
      false,
      'caps-idempotent-test',
      undefined,
      undefined,
      undefined,
      undefined,
      'standalone',
      ['codec:h264', 'codec:hevc'],
    );
    let emits = 0;
    const unsub = client.subscribe(() => { emits += 1; });
    try {
      expect(emits).toBe(1);
      client.setHostCapabilities(['codec:h264', 'codec:hevc']);
      expect(emits).toBe(1);
      client.setHostCapabilities(['codec:h264']);
      expect(emits).toBe(2);
      client.setHostCapabilities(['codec:h264']);
      expect(emits).toBe(2);
    } finally {
      unsub();
      client.dispose();
    }
  });

  it('allows restored group tabs with preferredTargetId to zero-copy join live shared groups', async () => {
    const appA = makeTarget('100', 'app-window');
    appA.videoTarget.pid = 10;
    appA.videoTarget.ownerName = 'Safari';
    appA.videoTarget.title = 'Safari';
    const appB = makeTarget('200', 'app-window');
    appB.videoTarget.pid = 20;
    appB.videoTarget.ownerName = 'iTerm2';
    appB.videoTarget.title = 'iTerm2';
    const liveGroup = {
      groupId: 'app-group:-11:999:0',
      kind: 'app-group',
      suggested: false,
      members: [
        { targetId: '100', pid: 10, windowId: '100', title: 'Safari' },
        { targetId: '200', pid: 20, windowId: '200', title: 'iTerm2' },
      ],
    };
    const sent: Array<Record<string, any>> = [];
    let receive: (msg: BridgeServerMessage) => void = () => {};
    const groupClient = new MacRemoteWindowClient(
      {
        sendRawJson: (msg) => { sent.push(msg as Record<string, any>); return true; },
        onServerMessage: (fn) => { receive = fn; return () => {}; },
      },
      false,
      'restored-group-joins-live',
      '200',
      undefined,
      { appName: 'iTerm2', title: 'iTerm2' },
      undefined,
      'group',
      ['codec:h264'],
    );
    try {
      await receive({
        type: 'remote-window-targets-response',
        payload: { targets: [appA, appB], activeGroups: [liveGroup] },
      } as unknown as BridgeServerMessage);
      const startMsg = sent.find((m) => m.type === 'remote-window-stream-start-v2-request');
      expect(startMsg).toBeTruthy();
      expect(startMsg?.payload?.joinGroupId).toBe('app-group:-11:999:0');
      expect(startMsg?.payload?.target?.streamTargetId).toBe('200');
      expect(groupClient.getSnapshot().selectedTargets.map((t) => t.streamTargetId)).toEqual(['100', '200']);
    } finally {
      groupClient.dispose();
    }
  });

  it('rebuilds a saved multi-app atlas instead of joining any live app group on restore', async () => {
    const chrome = makeTarget('app-window:10:101', 'app-window');
    chrome.videoTarget.pid = 10;
    chrome.videoTarget.ownerName = 'Google Chrome';
    chrome.videoTarget.appBundleId = 'com.google.Chrome';
    chrome.videoTarget.title = 'HumanAgent V2';
    const antigravity = makeTarget('app-window:20:202', 'app-window');
    antigravity.videoTarget.pid = 20;
    antigravity.videoTarget.ownerName = 'Antigravity';
    antigravity.videoTarget.appBundleId = 'com.google.antigravity';
    antigravity.videoTarget.title = 'Agent core';
    const iterm = makeTarget('app-window:30:303', 'app-window');
    iterm.videoTarget.pid = 30;
    iterm.videoTarget.ownerName = 'iTerm';
    iterm.videoTarget.appBundleId = 'com.googlecode.iterm2';
    iterm.videoTarget.title = 'Default';
    const matchingLiveGroup = {
      groupId: 'app-group:-11:matching:0',
      kind: 'app-group',
      suggested: false,
      members: [
        { targetId: chrome.streamTargetId, pid: 10, windowId: 'app-window:10:101', title: 'Google Chrome' },
        { targetId: antigravity.streamTargetId, pid: 20, windowId: 'app-window:20:202', title: 'Antigravity' },
      ],
    };
    const unrelatedLiveGroup = {
      groupId: 'app-group:-11:unrelated:0',
      kind: 'app-group',
      suggested: false,
      members: [
        { targetId: antigravity.streamTargetId, pid: 20, windowId: 'app-window:20:202', title: 'Antigravity' },
        { targetId: iterm.streamTargetId, pid: 30, windowId: 'app-window:30:303', title: 'iTerm' },
      ],
    };
    const sent: Array<Record<string, any>> = [];
    let receive: (msg: BridgeServerMessage) => void = () => {};
    const client = new MacRemoteWindowClient(
      {
        sendRawJson: (msg) => { sent.push(msg as Record<string, any>); return true; },
        onServerMessage: (fn) => { receive = fn; return () => {}; },
      },
      true,
      'restored-multi-never-joins-unrelated',
      chrome.streamTargetId,
      [chrome.streamTargetId, antigravity.streamTargetId],
      undefined,
      [
        { targetRef: chrome.streamTargetId, appName: 'Google Chrome', appBundleId: 'com.google.Chrome' },
        { targetRef: antigravity.streamTargetId, appName: 'Antigravity', appBundleId: 'com.google.antigravity' },
      ],
      'group',
      ['codec:h264'],
    );
    try {
      await receive({
        type: 'remote-window-targets-response',
        payload: { targets: [chrome, antigravity, iterm], activeGroups: [matchingLiveGroup, unrelatedLiveGroup] },
      } as unknown as BridgeServerMessage);
      const startMsg = sent.find((m) => m.type === 'remote-window-stream-start-v2-request');
      expect(startMsg).toBeTruthy();
      expect(startMsg?.payload?.joinGroupId).toBeUndefined();
      expect(startMsg?.payload?.target?.streamTargetId).toBe(chrome.streamTargetId);
      expect((startMsg?.payload?.selectedTargets ?? []).map((t: any) => t.streamTargetId))
        .toEqual([chrome.streamTargetId, antigravity.streamTargetId]);
    } finally {
      client.dispose();
    }
  });

  it('restores sized virtual display from template without falling back to physical main display', async () => {
    const mainDisplay = makeTarget('app-window:0:display:1', 'desktop');
    mainDisplay.videoTarget.windowId = 'display:1';
    mainDisplay.videoTarget.title = 'Main Display';
    const virtualTemplate = makeTarget('app-window:0:display:virtual:600x800', 'desktop');
    virtualTemplate.videoTarget.windowId = 'display:virtual:600x800';
    virtualTemplate.videoTarget.appBundleId = 'com.zterm.virtual-display';
    virtualTemplate.videoTarget.title = '触控扩展屏';
    virtualTemplate.videoTarget.windowBoundsTopLeftPx = { x: 0, y: 0, width: 600, height: 800 };

    const sent: Array<Record<string, any>> = [];
    let receive: (msg: BridgeServerMessage) => void = () => {};
    const vClient = new MacRemoteWindowClient(
      {
        sendRawJson: (msg) => { sent.push(msg as Record<string, any>); return true; },
        onServerMessage: (fn) => { receive = fn; return () => {}; },
      },
      true,
      'virtual-restore-host',
      'app-window:0:display:virtual:800x1066',
      undefined,
      { appBundleId: 'com.zterm.virtual-display', targetRef: 'app-window:0:display:virtual:800x1066' },
      undefined,
      'fullscreen',
      ['codec:h264'],
    );
    try {
      await receive({
        type: 'remote-window-targets-response',
        payload: { targets: [mainDisplay, virtualTemplate] },
      } as unknown as BridgeServerMessage);
      const startMsg = sent.find((m) => m.type === 'remote-window-stream-start-v2-request');
      expect(startMsg?.payload?.target?.streamTargetId).toBe('app-window:0:display:virtual:800x1066');
      expect(startMsg?.payload?.target?.videoTarget?.windowBoundsTopLeftPx).toMatchObject({ width: 800, height: 1066 });

      // Calling startStream with a new virtual size updates preferredTargetId for subsequent catalog refreshes
      const resizedVirtual: RemoteWindowStreamTargetManifest = {
        ...virtualTemplate,
        streamTargetId: 'app-window:0:display:virtual:1080x1440',
        videoTarget: {
          ...virtualTemplate.videoTarget,
          windowId: 'display:virtual:1080x1440',
          windowBoundsTopLeftPx: { x: 0, y: 0, width: 1080, height: 1440 },
        },
      };
      vClient.startStream(resizedVirtual, { width: 1080, height: 1440 }, { fullscreenApp: false });
      vClient.stopStream(false, false);
      await receive({
        type: 'remote-window-targets-response',
        payload: { targets: [mainDisplay, virtualTemplate] },
      } as unknown as BridgeServerMessage);
      expect(vClient.getSnapshot().activeTarget?.streamTargetId).toBe('app-window:0:display:virtual:1080x1440');
    } finally {
      vClient.dispose();
    }
  });

  it('sends audioEnabled and manualConnect only for manual starts, and drops audio frames without handler', async () => {
    const sent: Array<{ type: string; payload?: Record<string, unknown> }> = [];
    let receive: (msg: unknown) => Promise<void> | void = () => {};
    const transport: MacRemoteWindowTransportPort = {
      sendRawJson: (msg) => {
        sent.push(msg as { type: string; payload?: Record<string, unknown> });
        return true;
      },
      onServerMessage: (cb) => {
        receive = cb as (msg: unknown) => Promise<void> | void;
        return () => {};
      },
      getIceServers: () => [],
      getState: () => ({ connection: { status: 'connected' }, error: '' }),
    };
    const displayTarget: RemoteWindowStreamTargetManifest = {
      streamTargetId: 'display:1',
      videoTarget: {
        kind: 'desktop-display',
        pid: 0,
        windowId: 'display:1',
        title: 'Display 1',
        ownerName: 'Desktop',
      },
      inputTarget: {
        kind: 'desktop-display',
        pid: 0,
        windowId: 'display:1',
      },
    } as RemoteWindowStreamTargetManifest;

    const { writeAutoRemoteAudioEnabled } = await import('@zterm/shared');
    const prevAudioCtor = (window as unknown as { AudioContext?: unknown }).AudioContext;
    const audioCtorSpy = vi.fn();
    (window as unknown as { AudioContext?: unknown }).AudioContext = audioCtorSpy;
    const prevPc = (globalThis as unknown as { RTCPeerConnection?: unknown }).RTCPeerConnection;
    let lastPc: { ondatachannel?: ((ev: { channel: unknown }) => void) | null } | null = null;
    class FakePc {
      iceConnectionState = 'new';
      ondatachannel: ((ev: { channel: unknown }) => void) | null = null;
      onicecandidate: ((ev: { candidate: unknown }) => void) | null = null;
      ontrack: ((ev: unknown) => void) | null = null;
      connectionState = 'new';
      constructor() {
        lastPc = this;
      }
      setRemoteDescription() { return Promise.resolve(); }
      createAnswer() { return Promise.resolve({ type: 'answer', sdp: 'v=0' }); }
      setLocalDescription() { return Promise.resolve(); }
      getStats() { return Promise.resolve(new Map()); }
      close() {}
    }
    (globalThis as unknown as { RTCPeerConnection?: unknown }).RTCPeerConnection = FakePc;

    const client = new MacRemoteWindowClient(transport, {
      hostKey: 'manual-audio-test',
      clientInstanceId: 'mac-test-audio',
    });
    try {
      writeAutoRemoteAudioEnabled(false);
      client.startStream(displayTarget, { width: 1280, height: 720 });
      const autoReq = sent.filter((m) => m.type === 'remote-window-stream-start-v2-request').at(-1);
      expect(autoReq?.payload?.audioEnabled).toBe(false);
      expect(autoReq?.payload?.manualConnect).toBeUndefined();

      writeAutoRemoteAudioEnabled(true);
      client.startStream(displayTarget, { width: 1280, height: 720 }, { manualConnect: true });
      const manualReq = sent.filter((m) => m.type === 'remote-window-stream-start-v2-request').at(-1);
      expect(manualReq?.payload?.audioEnabled).toBe(true);
      expect(manualReq?.payload?.manualConnect).toBe(true);

      // Simulate offer so RTCPeerConnection is created, then deliver a ZAU1 binary audio frame
      // with NO audioBinaryHandler bound — must NOT instantiate AudioContext.
      const onOffer = manualReq?.payload?.streamId as string;
      await receive({
        type: 'remote-window-stream-offer',
        payload: {
          requestId: manualReq?.payload?.requestId,
          streamId: onOffer,
          mediaPlan: 'single-focus',
          mediaPlanVersion: 2,
          targetId: displayTarget.streamTargetId,
          offer: { type: 'offer', sdp: 'v=0' },
          mediaBindings: [],
          capture: { source: 'Screen', frameWidth: 1280, frameHeight: 720, frameRate: 30, targetKind: 'display' },
        },
      });
      await Promise.resolve();
      await Promise.resolve();
      let dcOnMessage: ((ev: { data: ArrayBuffer }) => void) | null = null;
      const fakeChannel = {
        label: 'zterm-audio',
        readyState: 'open',
        binaryType: 'arraybuffer',
        set onmessage(fn: ((ev: { data: ArrayBuffer }) => void) | null) { dcOnMessage = fn; },
        get onmessage() { return dcOnMessage; },
        onclose: null as (() => void) | null,
        close() {},
      };
      lastPc?.ondatachannel?.({ channel: fakeChannel });
      const frame = new Uint8Array(12);
      frame.set([0x5a, 0x41, 0x55, 0x31], 0);
      new DataView(frame.buffer).setUint32(4, 24000, true);
      dcOnMessage?.({ data: frame.buffer });
      expect(audioCtorSpy).not.toHaveBeenCalled();
    } finally {
      writeAutoRemoteAudioEnabled(true);
      client.dispose();
      (window as unknown as { AudioContext?: unknown }).AudioContext = prevAudioCtor;
      (globalThis as unknown as { RTCPeerConnection?: unknown }).RTCPeerConnection = prevPc;
    }
  });

  it('probes stream heartbeat on WS reconnect while streaming and restarts only when ack times out', async () => {
    vi.useFakeTimers();
    const sent: Array<{ type: string; payload?: Record<string, unknown> }> = [];
    let serverHandler: ((msg: BridgeServerMessage) => void) | null = null;
    let connStatus: 'connected' | 'disconnected' | 'error' = 'connected';
    const stateListeners = new Set<() => void>();
    const setConnStatus = (next: typeof connStatus) => {
      connStatus = next;
      stateListeners.forEach((fn) => fn());
    };
    const transport: MacRemoteWindowTransportPort = {
      sendRawJson: (msg) => { sent.push(msg as { type: string; payload?: Record<string, unknown> }); return true; },
      onServerMessage: (fn) => { serverHandler = fn; return () => { serverHandler = null; }; },
      getIceServers: () => [],
      getState: () => ({ connection: { status: connStatus, error: '' } }),
      subscribe: (fn) => { stateListeners.add(fn); return () => { stateListeners.delete(fn); }; },
      reconnect: vi.fn(),
    };
    const prevPc = (globalThis as unknown as { RTCPeerConnection?: unknown }).RTCPeerConnection;
    class HealthyPc {
      iceConnectionState = 'connected';
      connectionState = 'connected';
      remoteDescription: unknown = { type: 'offer' };
      ontrack: ((ev: { streams: unknown[]; track: unknown; receiver: unknown }) => void) | null = null;
      ondatachannel: ((ev: { channel: unknown }) => void) | null = null;
      onicecandidate: ((ev: { candidate: unknown }) => void) | null = null;
      oniceconnectionstatechange: (() => void) | null = null;
      onconnectionstatechange: (() => void) | null = null;
      setRemoteDescription() { return Promise.resolve(); }
      createAnswer() { return Promise.resolve({ type: 'answer', sdp: 'v=0' }); }
      setLocalDescription() { return Promise.resolve(); }
      addIceCandidate() { return Promise.resolve(); }
      getReceivers() { return []; }
      getStats() { return Promise.resolve(new Map()); }
      close() {}
    }
    (globalThis as unknown as { RTCPeerConnection?: unknown }).RTCPeerConnection = HealthyPc;
    const target: RemoteWindowStreamTargetManifest = {
      streamTargetId: 'display:4',
      videoTarget: { kind: 'desktop-display', pid: 0, windowId: 'display:4', title: 'Main', ownerName: 'Desktop' },
      inputTarget: { kind: 'desktop-display', pid: 0, windowId: 'display:4' },
    } as RemoteWindowStreamTargetManifest;
    const client = new MacRemoteWindowClient(transport, { hostKey: 'hb-probe-test', clientInstanceId: 'mac-hb' });
    try {
      client.startStream(target, { width: 1280, height: 720 });
      const firstReq = sent.filter((m) => m.type === 'remote-window-stream-start-v2-request').at(-1)!;
      const firstStreamId = String(firstReq.payload!.streamId);
      serverHandler!({
        type: 'remote-window-stream-offer-v2',
        payload: { requestId: firstReq.payload!.requestId, streamId: firstStreamId, offer: { type: 'offer', sdp: 'v=0' } },
      } as unknown as BridgeServerMessage);
      await Promise.resolve();
      await Promise.resolve();
      const pc = (client as unknown as { pc: HealthyPc }).pc;
      pc.ontrack?.({ streams: [{}], track: {}, receiver: {} });
      expect(client.getSnapshot().phase).toBe('streaming');

      // Case 1: daemon stayed alive -> heartbeat-ack cancels restart.
      sent.length = 0;
      setConnStatus('disconnected');
      setConnStatus('connected');
      const hb1 = sent.find((m) => m.type === 'remote-window-stream-heartbeat');
      expect(hb1?.payload?.streamId).toBe(firstStreamId);
      serverHandler!({
        type: 'remote-window-stream-heartbeat-ack',
        payload: { streamId: firstStreamId, ts: Date.now() },
      } as unknown as BridgeServerMessage);
      vi.advanceTimersByTime(3000);
      expect(sent.filter((m) => m.type === 'remote-window-stream-start-v2-request')).toHaveLength(0);

      // Case 2: daemon restarted -> no heartbeat-ack -> restarts stream after 2500ms.
      sent.length = 0;
      setConnStatus('disconnected');
      setConnStatus('connected');
      expect(sent.find((m) => m.type === 'remote-window-stream-heartbeat')?.payload?.streamId).toBe(firstStreamId);
      vi.advanceTimersByTime(2600);
      const restarted = sent.filter((m) => m.type === 'remote-window-stream-start-v2-request');
      expect(restarted).toHaveLength(1);
    } finally {
      client.dispose();
      (globalThis as unknown as { RTCPeerConnection?: unknown }).RTCPeerConnection = prevPc;
      vi.useRealTimers();
    }
  });

  it('fires offer watchdog when reconnecting with frozen frame and no peer connection', () => {
    vi.useFakeTimers();
    const sent: Array<{ type: string; payload?: Record<string, unknown> }> = [];
    const reconnect = vi.fn();
    const transport: MacRemoteWindowTransportPort = {
      sendRawJson: (msg) => { sent.push(msg as { type: string; payload?: Record<string, unknown> }); return true; },
      onServerMessage: () => () => {},
      getIceServers: () => [],
      getState: () => ({ connection: { status: 'connected', error: '' } }),
      reconnect,
    };
    const target: RemoteWindowStreamTargetManifest = {
      streamTargetId: 'display:4',
      videoTarget: { kind: 'desktop-display', pid: 0, windowId: 'display:4', title: 'Main', ownerName: 'Desktop' },
      inputTarget: { kind: 'desktop-display', pid: 0, windowId: 'display:4' },
    } as RemoteWindowStreamTargetManifest;
    const client = new MacRemoteWindowClient(transport, { hostKey: 'frozen-watchdog-test', clientInstanceId: 'mac-fw' });
    try {
      (client as unknown as { setSnapshot: (p: Record<string, unknown>) => void }).setSnapshot({
        phase: 'streaming',
        activeTarget: target,
        mediaStream: {} as MediaStream,
      });
      client.startStream(target, { width: 1280, height: 720 }, { retry: true, takeover: true });
      expect(client.getSnapshot().reconnecting).toBe(true);
      expect(client.getSnapshot().phase).toBe('streaming');

      vi.advanceTimersByTime(10_000);
      expect(reconnect).toHaveBeenCalled();
    } finally {
      client.dispose();
      vi.useRealTimers();
    }
  });

  it('polls control-plane reconnect when daemon stays down during silent recovery', () => {
    vi.useFakeTimers();
    const reconnect = vi.fn();
    const transport: MacRemoteWindowTransportPort = {
      sendRawJson: () => false,
      onServerMessage: () => () => {},
      getIceServers: () => [],
      getState: () => ({ connection: { status: 'error', error: 'down' } }),
      reconnect,
    };
    const target: RemoteWindowStreamTargetManifest = {
      streamTargetId: 'display:4',
      videoTarget: { kind: 'desktop-display', pid: 0, windowId: 'display:4', title: 'Main', ownerName: 'Desktop' },
      inputTarget: { kind: 'desktop-display', pid: 0, windowId: 'display:4' },
    } as RemoteWindowStreamTargetManifest;
    const client = new MacRemoteWindowClient(transport, { hostKey: 'poll-reconnect-test', clientInstanceId: 'mac-poll' });
    try {
      (client as unknown as { setSnapshot: (p: Record<string, unknown>) => void }).setSnapshot({
        phase: 'streaming',
        activeTarget: target,
      });
      (client as unknown as { scheduleSilentRecovery: (r: string) => void }).scheduleSilentRecovery('down');
      expect(reconnect).toHaveBeenCalledTimes(1);
      vi.advanceTimersByTime(4100);
      expect(reconnect).toHaveBeenCalledTimes(2);
      vi.advanceTimersByTime(4100);
      expect(reconnect).toHaveBeenCalledTimes(3);
    } finally {
      client.dispose();
      vi.useRealTimers();
    }
  });

  it('refreshes targets on transient remote_window_source_unavailable while reconnecting instead of clearing activeTarget', () => {
    vi.useFakeTimers();
    const sent: Array<{ type: string; payload?: Record<string, unknown> }> = [];
    let serverHandler: ((msg: BridgeServerMessage) => void) | null = null;
    const transport: MacRemoteWindowTransportPort = {
      sendRawJson: (msg) => { sent.push(msg as { type: string; payload?: Record<string, unknown> }); return true; },
      onServerMessage: (fn) => { serverHandler = fn; return () => { serverHandler = null; }; },
      getIceServers: () => [],
      getState: () => ({ connection: { status: 'connected', error: '' } }),
    };
    const target: RemoteWindowStreamTargetManifest = {
      streamTargetId: 'display:4',
      videoTarget: { kind: 'desktop-display', pid: 0, windowId: 'display:4', title: 'Main', ownerName: 'Desktop' },
      inputTarget: { kind: 'desktop-display', pid: 0, windowId: 'display:4' },
    } as RemoteWindowStreamTargetManifest;
    const client = new MacRemoteWindowClient(transport, { hostKey: 'src-unavail-rec-test', clientInstanceId: 'mac-su' });
    try {
      (client as unknown as { setSnapshot: (p: Record<string, unknown>) => void }).setSnapshot({
        phase: 'streaming',
        reconnecting: true,
        activeTarget: target,
        streamId: 'old-stream',
        mediaStream: {} as MediaStream,
      });
      serverHandler!({
        type: 'remote-window-error',
        payload: { code: 'remote_window_source_unavailable', streamId: 'old-stream', message: 'catalog reloading' },
      } as unknown as BridgeServerMessage);
      expect(client.getSnapshot().activeTarget?.streamTargetId).toBe('display:4');
      expect(client.getSnapshot().reconnecting).toBe(true);
      vi.advanceTimersByTime(1600);
      expect(sent.some((m) => m.type === 'remote-window-targets-request')).toBe(true);
    } finally {
      client.dispose();
      vi.useRealTimers();
    }
  });

  it('resolves and starts synthesized virtual display in standalone mode without falling back to physical primary display', () => {
    const sent: Array<{ type: string; payload?: Record<string, unknown> }> = [];
    let serverHandler: ((msg: BridgeServerMessage) => void) | null = null;
    const transport: MacRemoteWindowTransportPort = {
      sendRawJson: (msg) => { sent.push(msg as { type: string; payload?: Record<string, unknown> }); return true; },
      onServerMessage: (fn) => { serverHandler = fn; return () => { serverHandler = null; }; },
      getIceServers: () => [],
      getState: () => ({ connection: { status: 'connected', error: '' } }),
    };
    const physicalMain: RemoteWindowStreamTargetManifest = {
      streamTargetId: 'app-window:0:display:1',
      capture: { displayId: 1, displayBoundsTopLeftPx: { x: 0, y: 0, width: 1920, height: 1080 } },
      videoTarget: {
        kind: 'desktop-display',
        pid: 0,
        windowId: 'display:1',
        title: 'Main',
        windowBoundsTopLeftPx: { x: 0, y: 0, width: 1920, height: 1080 },
      },
      inputTarget: { kind: 'desktop-display', pid: 0, windowId: 'display:1' },
    } as RemoteWindowStreamTargetManifest;
    const virtualTemplate: RemoteWindowStreamTargetManifest = {
      streamTargetId: 'app-window:0:display:virtual:600x800',
      capture: { displayId: 0, displayBoundsTopLeftPx: { x: 0, y: 0, width: 600, height: 800 } },
      videoTarget: {
        kind: 'desktop-display',
        pid: 0,
        windowId: 'display:virtual:600x800',
        appBundleId: 'com.zterm.virtual-display',
        title: '触控扩展屏',
        windowBoundsTopLeftPx: { x: 0, y: 0, width: 600, height: 800 },
      },
      inputTarget: { kind: 'desktop-display', pid: 0, windowId: 'display:virtual:600x800' },
    } as RemoteWindowStreamTargetManifest;
    const client = new MacRemoteWindowClient(
      transport,
      true,
      'standalone-virtual-test',
      'app-window:0:display:virtual:1440x900',
      undefined,
      { targetRef: 'app-window:0:display:virtual:1440x900', appBundleId: 'com.zterm.virtual-display' },
      undefined,
      'standalone',
    );
    try {
      serverHandler!({
        type: 'remote-window-targets-response',
        payload: { targets: [physicalMain, virtualTemplate], activeGroups: [] },
      } as unknown as BridgeServerMessage);
      expect(client.getSnapshot().activeTarget?.streamTargetId).toBe('app-window:0:display:virtual:1440x900');
      expect(client.getSnapshot().activeTarget?.videoTarget.windowBoundsTopLeftPx).toMatchObject({ width: 1440, height: 900 });
      const startMsg = sent.find((m) => m.type === 'remote-window-stream-start-v2-request');
      expect(startMsg).toBeDefined();
    } finally {
      client.dispose();
    }
  });

  it('remaps Mac Command chords semantically for Windows hosts while preserving Ctrl, hardware mode, and macOS hosts', () => {
    const sent: Array<Record<string, unknown>> = [];
    let receive: ((msg: BridgeServerMessage) => void) | null = null;
    const client = new MacRemoteWindowClient(
      {
        sendRawJson: (msg) => {
          sent.push(msg as Record<string, unknown>);
          return true;
        },
        onServerMessage: (fn) => {
          receive = fn;
          return () => {
            receive = null;
          };
        },
      },
      true,
      'win-chord-remap-test',
      undefined,
      undefined,
      undefined,
      undefined,
      'fullscreen',
      undefined,
      'Windows x64',
    );
    try {
      const winDesktop = makeTarget('win-desktop-1', 'desktop');
      receive?.({
        type: 'remote-window-targets-response',
        payload: { requestId: 'r1', targets: [winDesktop] },
      } as unknown as BridgeServerMessage);
      client.startStream(winDesktop, { width: 1280, height: 720 });
      sent.length = 0;

      // Bare MetaLeft is dropped on Windows hosts.
      client.sendKeyboardInput({ kind: 'key', phase: 'down', key: 'Meta', code: 'MetaLeft', metaKey: true }, 'reliable');
      expect(sent).toHaveLength(0);

      // Cmd+C / Cmd+V / Cmd+Z -> Ctrl+C / Ctrl+V / Ctrl+Z
      client.sendKeyboardInput({ kind: 'key', phase: 'down', key: 'c', code: 'KeyC', metaKey: true, ctrlKey: false, altKey: false, shiftKey: false }, 'reliable');
      client.sendKeyboardInput({ kind: 'key', phase: 'down', key: 'v', code: 'KeyV', metaKey: true, ctrlKey: false, altKey: false, shiftKey: false }, 'reliable');
      client.sendKeyboardInput({ kind: 'key', phase: 'down', key: 'z', code: 'KeyZ', metaKey: true, ctrlKey: false, altKey: false, shiftKey: true }, 'reliable');

      // Ctrl+C passes through unchanged.
      client.sendKeyboardInput({ kind: 'key', phase: 'down', key: 'c', code: 'KeyC', metaKey: false, ctrlKey: true, altKey: false, shiftKey: false }, 'reliable');

      // hardwareKeycode preserves MetaLeft & Cmd+C verbatim.
      client.sendKeyboardInput({ kind: 'key', phase: 'down', key: 'Meta', code: 'MetaLeft', metaKey: true, hardwareKeycode: true }, 'reliable');

      const events = sent
        .filter((m) => m.type === 'remote-window-input')
        .map((m) => (m.payload as { event: Record<string, unknown> }).event);
      expect(events).toEqual([
        expect.objectContaining({ code: 'KeyC', metaKey: false, ctrlKey: true, shiftKey: false }),
        expect.objectContaining({ code: 'KeyV', metaKey: false, ctrlKey: true, shiftKey: false }),
        expect.objectContaining({ code: 'KeyZ', metaKey: false, ctrlKey: true, shiftKey: true }),
        expect.objectContaining({ code: 'KeyC', metaKey: false, ctrlKey: true, shiftKey: false }),
        expect.objectContaining({ code: 'MetaLeft', metaKey: true, hardwareKeycode: true }),
      ]);

      // Switching hostPlatform to macOS keeps Cmd+C verbatim.
      sent.length = 0;
      client.setHostPlatform('macOS arm64');
      client.sendKeyboardInput({ kind: 'key', phase: 'down', key: 'c', code: 'KeyC', metaKey: true, ctrlKey: false, altKey: false, shiftKey: false }, 'reliable');
      const macEvents = sent
        .filter((m) => m.type === 'remote-window-input')
        .map((m) => (m.payload as { event: Record<string, unknown> }).event);
      expect(macEvents).toEqual([
        expect.objectContaining({ code: 'KeyC', metaKey: true, ctrlKey: false, shiftKey: false }),
      ]);
    } finally {
      client.dispose();
    }
  });

  it('requests an immediate keyframe when reliableInput opens and via requestKeyframe()', async () => {
    const sentDc: string[] = [];
    const dc: {
      label: string;
      readyState: string;
      bufferedAmount: number;
      send: (payload: string) => void;
      onopen?: () => void;
      onclose?: () => void;
    } = {
      label: 'zterm-input',
      readyState: 'connecting',
      bufferedAmount: 0,
      send: (payload) => { sentDc.push(payload); },
    };
    const peer = {
      connectionState: 'connected',
      iceConnectionState: 'connected',
      close: vi.fn(),
      getTransceivers: () => [],
      setRemoteDescription: async () => {},
      createAnswer: async () => ({ type: 'answer', sdp: 'ok' }),
      setLocalDescription: async () => {},
      ondatachannel: undefined as undefined | ((ev: { channel: typeof dc }) => void),
      ontrack: undefined as undefined | ((ev: unknown) => void),
    };
    vi.stubGlobal('RTCPeerConnection', class { constructor() { return peer; } });
    vi.stubGlobal('MediaStream', class { constructor(public tracks: unknown[] = []) {} });
    let receive: ((msg: BridgeServerMessage) => void) | null = null;
    const client = new MacRemoteWindowClient({
      sendRawJson: () => true,
      onServerMessage: (fn) => { receive = fn; return () => { receive = null; }; },
    });
    try {
      const desktop = makeTarget('desktop-kf', 'desktop');
      client.startStream(desktop, { width: 1280, height: 720 });
      const streamId = client.getSnapshot().streamId;
      receive?.({
        type: 'remote-window-stream-offer-v2',
        payload: { streamId, offer: { type: 'offer', sdp: 'ok' } },
      } as unknown as BridgeServerMessage);
      await vi.waitFor(() => expect(peer.ondatachannel).toBeTypeOf('function'));
      peer.ondatachannel!({ channel: dc });
      expect(sentDc).toHaveLength(0);
      dc.readyState = 'open';
      dc.onopen?.();
      expect(sentDc).toEqual(['zterm-media-v1:keyframe']);

      expect(client.requestKeyframe()).toBe(true);
      expect(sentDc).toHaveLength(2);

      // ontrack with open reliableInput also requests an immediate keyframe.
      peer.ontrack?.({ receiver: {}, track: { kind: 'video' }, streams: [] });
      expect(sentDc).toEqual([
        'zterm-media-v1:keyframe',
        'zterm-media-v1:keyframe',
        'zterm-media-v1:keyframe',
      ]);
    } finally {
      client.dispose();
      vi.unstubAllGlobals();
    }
  });

  it('schedules a 400ms in-place restartIce on disconnected and cancels when recovered or disposed', async () => {
    vi.useFakeTimers();
    let connStatus: 'connected' | 'disconnected' = 'connected';
    const restartIce = vi.fn();
    const peer = {
      connectionState: 'connected',
      iceConnectionState: 'connected',
      close: vi.fn(),
      restartIce,
      getTransceivers: () => [],
      getReceivers: () => [],
      setRemoteDescription: async () => {},
      createAnswer: async () => ({ type: 'answer', sdp: 'ok' }),
      setLocalDescription: async () => {},
      onconnectionstatechange: undefined as undefined | (() => void),
      oniceconnectionstatechange: undefined as undefined | (() => void),
      ontrack: undefined as undefined | ((ev: unknown) => void),
    };
    vi.stubGlobal('RTCPeerConnection', class { constructor() { return peer; } });
    vi.stubGlobal('MediaStream', class { constructor(public tracks: unknown[] = []) {} });
    let receive: ((msg: BridgeServerMessage) => void) | null = null;
    const client = new MacRemoteWindowClient({
      sendRawJson: () => true,
      onServerMessage: (fn) => { receive = fn; return () => { receive = null; }; },
      getState: () => ({ connection: { status: connStatus, error: '' } }),
    });
    try {
      const desktop = makeTarget('desktop-ice-restart', 'desktop');
      client.startStream(desktop, { width: 1280, height: 720 });
      const streamId = client.getSnapshot().streamId;
      receive?.({
        type: 'remote-window-stream-offer-v2',
        payload: { streamId, offer: { type: 'offer', sdp: 'ok' } },
      } as unknown as BridgeServerMessage);
      await vi.waitFor(() => expect(peer.onconnectionstatechange).toBeTypeOf('function'));

      // Case 1: transient blip recovers before 400ms -> no restartIce.
      peer.connectionState = 'disconnected';
      peer.onconnectionstatechange?.();
      vi.advanceTimersByTime(300);
      peer.connectionState = 'connected';
      peer.onconnectionstatechange?.();
      vi.advanceTimersByTime(200);
      expect(restartIce).toHaveBeenCalledTimes(0);

      // Case 2: control transport disconnected -> no restartIce.
      connStatus = 'disconnected';
      peer.connectionState = 'disconnected';
      peer.onconnectionstatechange?.();
      vi.advanceTimersByTime(500);
      expect(restartIce).toHaveBeenCalledTimes(0);

      // Case 3: sustained disconnected with connected control transport -> restartIce at 400ms.
      connStatus = 'connected';
      peer.connectionState = 'disconnected';
      peer.onconnectionstatechange?.();
      vi.advanceTimersByTime(399);
      expect(restartIce).toHaveBeenCalledTimes(0);
      vi.advanceTimersByTime(1);
      expect(restartIce).toHaveBeenCalledTimes(1);

      // Case 4: dispose before timer fires cancels restartIce.
      peer.connectionState = 'connected';
      peer.onconnectionstatechange?.();
      peer.connectionState = 'disconnected';
      peer.onconnectionstatechange?.();
      client.dispose();
      vi.advanceTimersByTime(500);
      expect(restartIce).toHaveBeenCalledTimes(1);
    } finally {
      client.dispose();
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });
});
