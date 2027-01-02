import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_RECEIVER_PEER_LIFECYCLE_POLICY,
  RECEIVER_DECODE_STALL_POLICY_TABLE,
  RECEIVER_PEER_LIFECYCLE_CHIPS,
  RECEIVER_PEER_LIFECYCLE_TRANSITIONS,
  RECEIVER_STATS_RECOVERY_CHIPS,
  foldReceiverStatsDeltas,
  readReceiverInboundCounters,
  type ReceiverDecodeStallPolicyRow,
  type ReceiverPeerLifecycleRow,
  type ReceiverRawCounters,
} from './receiver-engine-chips';
import {
  classifyReceiverCandidatePathKind,
  createLocalIceTrickleGate,
  createReceiverPeerLifecycleMonitor,
  createReceiverPlayoutController,
  createReceiverStatsTracker,
  sendReceiverMediaControl,
  sendVirtualMicBinaryFrame,
  sumReceiverInboundCounters,
} from './receiver-engine';
import { VIRTUAL_MIC_BINARY_MAGIC } from './remote-audio-playback';
import { runWebRtcSelfTestProbes } from '../diagnostics/network-diagnostics';

const counters = (patch: Partial<ReceiverRawCounters>): ReceiverRawCounters => ({
  bytesReceived: null,
  bytesSent: null,
  packetsReceived: null,
  packetsLost: null,
  framesReceived: null,
  framesDecoded: null,
  framesDropped: null,
  freezeCount: null,
  pliCount: null,
  jitterBufferDelay: null,
  jitterBufferEmittedCount: null,
  ...patch,
});

function runStallSequence(policy: readonly ReceiverDecodeStallPolicyRow[]) {
  const tracker = createReceiverStatsTracker(policy);
  const actions: string[] = [];
  let decoded = 10;
  let received = 10;
  for (let tick = 0; tick < 7; tick += 1) {
    received += 30;
    if (tick <= 1) decoded += 30;
    const out = tracker.sample({
      counters: counters({ framesDecoded: decoded, framesReceived: received }),
      nowMs: 1_000 + tick * 2_000,
      armed: true,
    });
    actions.push(out.action);
  }
  return actions;
}

describe('receiver engine stats folding', () => {
  it('derives bitrate, loss ratio, jitter and clamps resets', () => {
    const previous = {
      sampledAtMs: 1_000,
      counters: counters({ bytesReceived: 1_000, packetsReceived: 100, packetsLost: 0, framesDecoded: 50, jitterBufferDelay: 1, jitterBufferEmittedCount: 100, pliCount: 2 }),
    };
    const deltas = foldReceiverStatsDeltas(previous, counters({
      bytesReceived: 251_000, packetsReceived: 190, packetsLost: 10, framesDecoded: 40, jitterBufferDelay: 3, jitterBufferEmittedCount: 200, pliCount: 1,
    }), 3_000);
    expect(deltas.receivedBitrateBps).toBe(1_000_000);
    expect(deltas.packetLossRatio).toBeCloseTo(0.1);
    expect(deltas.jitterBufferDelayMs).toBeCloseTo(20);
    expect(deltas.framesDecodedDelta).toBeNull();
    expect(deltas.pliDelta).toBe(0);
    expect(foldReceiverStatsDeltas(null, counters({}), 1).receivedBitrateBps).toBeNull();
  });

  it('reads nullable inbound counters and sums multiple inbound reports', () => {
    expect(readReceiverInboundCounters({ framesDecoded: 4, bytesReceived: 'x' })).toMatchObject({ framesDecoded: 4, bytesReceived: null });
    const summed = sumReceiverInboundCounters([{ bytesReceived: 10, pliCount: 1 }, { bytesReceived: 5 }], 7);
    expect(summed).toMatchObject({ bytesReceived: 15, pliCount: 1, framesDecoded: null, bytesSent: 7 });
  });
});

describe('receiver engine decode-stall recovery policy', () => {
  it('observes and requests keyframes across transient congestion without escalating before 10s', () => {
    expect(runStallSequence(RECEIVER_DECODE_STALL_POLICY_TABLE)).toEqual([
      'reset', 'reset', 'observe', 'request-keyframe', 'request-keyframe', 'request-keyframe', 'request-keyframe',
    ]);
  });

  it('treats PLI/freeze distress without decode progress as stall evidence and static VFR as healthy', () => {
    const run = (pli: number) => RECEIVER_STATS_RECOVERY_CHIPS.run(RECEIVER_DECODE_STALL_POLICY_TABLE, {
      memory: { stalledTicks: 1, stallStartedAtMs: 0, escalated: false },
      previous: { sampledAtMs: 0, counters: counters({ framesDecoded: 10, pliCount: 0 }) },
      counters: counters({ framesDecoded: 10, pliCount: pli }),
      nowMs: 1_000,
      armed: true,
      trackEnded: false,
    });
    expect(run(1)).toMatchObject({ action: 'request-keyframe', mediaStalled: true, decisionId: 'stall-repeated-requests-keyframe' });
    expect(run(0)).toMatchObject({ action: 'reset', mediaStalled: false, decisionId: 'decode-idle-static-vfr' });
  });

  it('disarmed sessions never accumulate stall evidence', () => {
    const tracker = createReceiverStatsTracker();
    tracker.sample({ counters: counters({ framesDecoded: 1, framesReceived: 1 }), nowMs: 0, armed: false });
    const out = tracker.sample({ counters: counters({ framesDecoded: 1, framesReceived: 99 }), nowMs: 1_000, armed: false });
    expect(out.action).toBe('reset');
    expect(tracker.memory.stalledTicks).toBe(0);
  });

  it('overriding a cold policy row changes the observable recovery action', () => {
    const aggressive = RECEIVER_DECODE_STALL_POLICY_TABLE.map((row) => (
      row.id === 'stall-confirmed-escalates' ? { ...row, minStalledTicks: 1, minStallDurationMs: 0 } : row
    ));
    expect(runStallSequence(aggressive)).toEqual([
      'reset', 'reset', 'escalate', 'observe', 'observe', 'observe', 'observe',
    ]);
  });

  it('detects post-input silent freezes, requests keyframes, escalates, and resets on frame progress', () => {
    const tracker = createReceiverStatsTracker();
    tracker.sample({ counters: counters({ framesDecoded: 10 }), nowMs: 0, armed: true });
    expect(tracker.sample({ counters: counters({ framesDecoded: 12 }), nowMs: 1_000, armed: true }).action).toBe('reset');

    // Idle screen without input stays healthy.
    expect(tracker.sample({ counters: counters({ framesDecoded: 12 }), nowMs: 3_000, armed: true })).toMatchObject({
      action: 'reset',
      mediaStalled: false,
      decisionId: 'decode-idle-static-vfr',
    });

    // Reliable user input with zero subsequent frames triggers observe -> request-keyframe -> escalate.
    tracker.recordInput(3_500);
    const actions: string[] = [];
    for (const nowMs of [5_000, 7_000, 9_000, 11_000, 13_000]) {
      actions.push(tracker.sample({ counters: counters({ framesDecoded: 12 }), nowMs, armed: true }).action);
    }
    expect(actions).toEqual(['observe', 'request-keyframe', 'request-keyframe', 'request-keyframe', 'escalate']);

    // Frame progress after recovery clears the pending input stall.
    expect(tracker.sample({ counters: counters({ framesDecoded: 13 }), nowMs: 14_000, armed: true }).action).toBe('reset');
    expect(tracker.sample({ counters: counters({ framesDecoded: 13 }), nowMs: 16_000, armed: true })).toMatchObject({
      action: 'reset',
      mediaStalled: false,
      decisionId: 'decode-idle-static-vfr',
    });
  });

  it('classifies advancing bytesReceived or packet loss with flat framesDecoded as decode-stalled and keeps static VFR healthy', () => {
    const tracker = createReceiverStatsTracker();
    tracker.sample({
      counters: counters({ bytesReceived: 1_000, packetsReceived: 10, packetsLost: 0, framesReceived: 5, framesDecoded: 5 }),
      nowMs: 0,
      armed: true,
    });
    const actions: string[] = [];
    for (let i = 1; i <= 6; i += 1) {
      actions.push(tracker.sample({
        counters: counters({
          bytesReceived: 1_000 + i * 4_096,
          packetsReceived: 10 + i * 4,
          packetsLost: 0,
          framesReceived: 5,
          framesDecoded: 5,
        }),
        nowMs: i * 2_000,
        armed: true,
      }).action);
    }
    expect(actions).toEqual(['observe', 'request-keyframe', 'request-keyframe', 'request-keyframe', 'request-keyframe', 'escalate']);

    const lossTracker = createReceiverStatsTracker();
    lossTracker.sample({
      counters: counters({ bytesReceived: 1_000, packetsReceived: 10, packetsLost: 0, framesReceived: 5, framesDecoded: 5 }),
      nowMs: 0,
      armed: true,
    });
    expect(lossTracker.sample({
      counters: counters({ bytesReceived: 1_000, packetsReceived: 10, packetsLost: 5, framesReceived: 5, framesDecoded: 5 }),
      nowMs: 1_000,
      armed: true,
    })).toMatchObject({ action: 'observe', mediaStalled: false, decisionId: 'stall-first-tick-observes' });
    expect(lossTracker.sample({
      counters: counters({ bytesReceived: 1_000, packetsReceived: 10, packetsLost: 10, framesReceived: 5, framesDecoded: 5 }),
      nowMs: 2_000,
      armed: true,
    })).toMatchObject({ action: 'request-keyframe', mediaStalled: true, decisionId: 'stall-repeated-requests-keyframe' });

    const staticTracker = createReceiverStatsTracker();
    staticTracker.sample({
      counters: counters({ bytesReceived: 1_000, packetsReceived: 10, packetsLost: 0, framesReceived: 5, framesDecoded: 5 }),
      nowMs: 0,
      armed: true,
    });
    expect(staticTracker.sample({
      counters: counters({ bytesReceived: 1_000, packetsReceived: 10, packetsLost: 0, framesReceived: 5, framesDecoded: 5 }),
      nowMs: 2_000,
      armed: true,
    })).toMatchObject({ action: 'reset', mediaStalled: false, decisionId: 'decode-idle-static-vfr' });
  });
});

describe('receiver engine peer lifecycle', () => {
  it('arms a grace window on disconnect and declares loss only when it expires unhealed', () => {
    vi.useFakeTimers();
    try {
      const peer = { connectionState: 'connected', iceConnectionState: 'connected' };
      const onLost = vi.fn();
      const monitor = createReceiverPeerLifecycleMonitor({ peer, graceMs: 4_000, onLost });
      monitor.observe('connection');
      expect(monitor.state).toBe('healthy');
      peer.iceConnectionState = 'disconnected';
      monitor.observe('ice');
      expect(monitor.state).toBe('grace');
      vi.advanceTimersByTime(2_000);
      peer.iceConnectionState = 'connected';
      monitor.observe('ice');
      vi.advanceTimersByTime(5_000);
      expect(onLost).not.toHaveBeenCalled();
      peer.connectionState = 'disconnected';
      monitor.observe('connection');
      vi.advanceTimersByTime(4_000);
      expect(onLost).toHaveBeenCalledTimes(1);
      expect(onLost.mock.calls[0]![0]).toMatchObject({ cause: 'grace-expired', source: 'timer', connectionState: 'disconnected' });
      peer.connectionState = 'failed';
      monitor.observe('connection');
      expect(onLost).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('declares failed or closed peers lost immediately', () => {
    const peer = { connectionState: 'connected', iceConnectionState: 'failed' };
    const onLost = vi.fn();
    createReceiverPeerLifecycleMonitor({ peer, graceMs: 4_000, onLost }).observe('ice');
    expect(onLost).toHaveBeenCalledWith(expect.objectContaining({ cause: 'peer-dead', source: 'ice', iceConnectionState: 'failed' }));
  });

  it('overriding a transition row changes the observable lifecycle decision', () => {
    const strict: ReceiverPeerLifecycleRow[] = RECEIVER_PEER_LIFECYCLE_TRANSITIONS.map((row) => (
      row.to === 'grace' && Array.isArray(row.actions) && row.actions.includes('arm-grace')
        ? { ...row, to: 'lost', actions: ['declare-lost'] }
        : row
    ));
    const input = { memory: { state: 'healthy' as const }, trigger: 'PEER_STATE' as const, connectionState: 'disconnected', iceConnectionState: 'connected' };
    expect(RECEIVER_PEER_LIFECYCLE_CHIPS.run(DEFAULT_RECEIVER_PEER_LIFECYCLE_POLICY, input).actions).toEqual(['arm-grace']);
    expect(RECEIVER_PEER_LIFECYCLE_CHIPS.run({ ...DEFAULT_RECEIVER_PEER_LIFECYCLE_POLICY, transitions: strict }, input))
      .toMatchObject({ memory: { state: 'lost' }, actions: ['declare-lost'] });
    const onLost = vi.fn();
    createReceiverPeerLifecycleMonitor({
      peer: { connectionState: 'disconnected', iceConnectionState: 'connected' },
      graceMs: 60_000,
      onLost,
      policy: { ...DEFAULT_RECEIVER_PEER_LIFECYCLE_POLICY, transitions: strict },
    }).observe('connection');
    expect(onLost).toHaveBeenCalledTimes(1);
  });
});

describe('receiver engine shells', () => {
  it('staggers non-preferred local ICE candidates and drops them once ICE connected', () => {
    vi.useFakeTimers();
    try {
      let ice = 'checking';
      const gate = createLocalIceTrickleGate({ readIceConnectionState: () => ice });
      const emitted: string[] = [];
      gate.submit('candidate:1 1 udp 1 192.168.0.9 5000 typ host', () => emitted.push('lan'), { staggered: true, preferredHostIp: '192.168.0.3' });
      gate.submit('candidate:2 1 udp 1 8.8.8.8 5000 typ relay', () => emitted.push('relay'), { staggered: true });
      gate.submit('candidate:3 1 udp 1 8.8.4.4 5000 typ relay', () => emitted.push('relay-unstaggered'), { staggered: false });
      expect(emitted).toEqual(['lan', 'relay-unstaggered']);
      ice = 'connected';
      vi.advanceTimersByTime(1_000);
      expect(emitted).toEqual(['lan', 'relay-unstaggered']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('re-applies the shared playout buffer only when the path kind changes', () => {
    const receiver = { track: { kind: 'video' }, playoutDelayHint: 0, jitterBufferTarget: 0 };
    const controller = createReceiverPlayoutController({
      getReceivers: () => [receiver, { track: { kind: 'audio' } }],
      readPreset: () => 'balanced',
      readGameMode: () => false,
    });
    controller.applyToReceiver(receiver);
    expect(receiver.jitterBufferTarget).toBe(50);
    expect(controller.observePathKind('lan')).toBe(true);
    expect(receiver.jitterBufferTarget).toBe(4);
    expect(controller.observePathKind('lan')).toBe(false);
    expect(classifyReceiverCandidatePathKind({ candidateType: 'host', ip: '10.0.0.2' }, { candidateType: 'relay' })).toBe('relay');
  });

  it('expands dynamic elastic playout buffer on jitter/loss and recovers after clean ticks', () => {
    const receiver = { track: { kind: 'video' }, playoutDelayHint: 0, jitterBufferTarget: 0 };
    const controller = createReceiverPlayoutController({
      getReceivers: () => [receiver],
      readPreset: () => 'balanced',
      readGameMode: () => false,
    });
    controller.observePathKind('relay');
    expect(receiver.jitterBufferTarget).toBe(55);
    controller.observeNetworkSample({ jitterMs: 22, lossPct: 0.0, isMobileClient: false });
    expect(receiver.jitterBufferTarget).toBe(65);
    controller.observeNetworkSample({ jitterMs: 2, lossPct: 3.5, isMobileClient: false });
    expect(receiver.jitterBufferTarget).toBe(105);
    expect(receiver.playoutDelayHint).toBe(0.105);
    for (let i = 0; i < 3; i += 1) {
      controller.observeNetworkSample({ jitterMs: 2, lossPct: 0, isMobileClient: false });
    }
    expect(receiver.jitterBufferTarget).toBe(105);
    controller.observeNetworkSample({ jitterMs: 2, lossPct: 0, isMobileClient: false });
    expect(receiver.jitterBufferTarget).toBe(97);
  });

  it('sends media control only on an open drained channel', () => {
    const send = vi.fn();
    expect(sendReceiverMediaControl({ readyState: 'open', bufferedAmount: 0, send }, 'keyframe')).toBe(true);
    expect(send).toHaveBeenCalledWith('zterm-media-v1:keyframe');
    expect(sendReceiverMediaControl({ readyState: 'open', bufferedAmount: 10, send }, 'sample')).toBe(false);
    expect(sendReceiverMediaControl(null, 'sample')).toBe(false);
  });

  it('sends ZVM1 binary virtual mic frames only on an open zterm-audio channel and handles throws', () => {
    const sent: Array<ArrayBuffer | ArrayBufferView> = [];
    const openAudio = {
      label: 'zterm-audio',
      readyState: 'open',
      onmessage: null,
      send: (data: ArrayBuffer | ArrayBufferView) => { sent.push(data); },
    };
    const samples = new Int16Array([100, -200, 32767]);
    expect(sendVirtualMicBinaryFrame(openAudio, samples, 16000)).toBe(true);
    expect(sent).toHaveLength(1);
    const frame = sent[0] as Uint8Array;
    expect(Array.from(frame.subarray(0, 4))).toEqual(Array.from(VIRTUAL_MIC_BINARY_MAGIC));
    expect(new DataView(frame.buffer, frame.byteOffset, 8).getUint32(4, true)).toBe(16000);
    expect(Array.from(new Int16Array(frame.buffer, frame.byteOffset + 8, 3))).toEqual([100, -200, 32767]);

    expect(sendVirtualMicBinaryFrame(null, samples, 16000)).toBe(false);
    expect(sendVirtualMicBinaryFrame({ ...openAudio, label: 'zterm-input' }, samples, 16000)).toBe(false);
    expect(sendVirtualMicBinaryFrame({ ...openAudio, readyState: 'connecting' }, samples, 16000)).toBe(false);
    expect(sendVirtualMicBinaryFrame({
      ...openAudio,
      send: () => { throw new Error('channel closing'); },
    }, samples, 16000)).toBe(false);
  });
});

describe('shared WebRTC self-test probe', () => {
  it('reports relay signalling plus STUN/IPv6/TURN channel checks from one probe owner', async () => {
    const gather = vi.fn(async (_servers: RTCIceServer[], policy: RTCIceTransportPolicy) => (
      policy === 'relay'
        ? { candidates: ['candidate:1 1 udp 1 1.2.3.4 3478 typ relay'], firstCandidateMs: 30, error: null }
        : { candidates: ['candidate:1 1 udp 1 5.6.7.8 5000 typ srflx', 'candidate:2 1 udp 1 192.168.0.2 5000 typ host'], firstCandidateMs: 12, error: null }
    ));
    const fetchImpl = vi.fn(async () => new Response('{}', { status: 200 })) as unknown as typeof fetch;
    const checks = await runWebRtcSelfTestProbes({
      relayBaseUrl: 'https://relay.example/',
      relayIceServers: [{ urls: 'turn:relay.example' }],
      gatherIceCandidates: gather,
      fetchImpl,
    });
    expect(checks.map((c) => [c.id, c.ok])).toEqual([
      ['relay-https', true],
      ['webrtc-stun-ipv4', true],
      ['webrtc-stun-ipv6', false],
      ['webrtc-turn-relay', true],
    ]);
    const missing = await runWebRtcSelfTestProbes({ gatherIceCandidates: gather });
    expect(missing[0]).toMatchObject({ id: 'relay-https', ok: false, detail: '未配置 Relay 地址' });
    expect(missing[3]).toMatchObject({ id: 'webrtc-turn-relay', ok: false });
  });
});
