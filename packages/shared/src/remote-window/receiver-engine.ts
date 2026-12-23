// @policy-table
/**
 * Thin stateful shells over the receiver-engine chips, shared by every client platform.
 *
 * Each helper owns exactly one runtime resource (timers, receiver list, data channel)
 * and forwards facts to the zero-IO circuits in `receiver-engine-chips.ts`. Platform
 * clients (Mac `MacRemoteWindowClient`, Android `remote-window-receiver-runtime`) wire
 * their RTCPeerConnection callbacks to these helpers instead of re-implementing grace
 * timers, ICE trickle staggering, playout-buffer application or stall bookkeeping.
 */
import {
  DEFAULT_RECEIVER_PEER_LIFECYCLE_POLICY,
  INITIAL_RECEIVER_DECODE_STALL_MEMORY,
  RECEIVER_DECODE_STALL_POLICY_TABLE,
  RECEIVER_PEER_LIFECYCLE_CHIPS,
  RECEIVER_STATS_RECOVERY_CHIPS,
  readReceiverInboundCounters,
  type ReceiverDecodeStallMemory,
  type ReceiverDecodeStallPolicyRow,
  type ReceiverPeerLifecycleAction,
  type ReceiverPeerLifecycleMemory,
  type ReceiverPeerLifecyclePolicy,
  type ReceiverPeerLifecycleTrigger,
  type ReceiverRawCounters,
  type ReceiverStatsBaseline,
  type ReceiverStatsTickOutput,
} from './receiver-engine-chips';
import {
  applyVideoReceiverPlayoutBuffer,
  classifyIceCandidateDirectTier,
  resolveDynamicPlayoutDelay,
  type DynamicPlayoutDelayResult,
  type RemoteWindowPlayoutPathKind,
  type RemoteWindowQualityPreset,
} from './remote-window-semantics';
import { classifyPathKindFromLabel } from './network-route-fsm';
import {
  REMOTE_AUDIO_DATA_CHANNEL_LABEL,
  encodeVirtualMicBinaryFrame,
} from './remote-audio-playback';

type TimerHandle = ReturnType<typeof globalThis.setTimeout>;
type SetTimeoutFn = (fn: () => void, ms: number) => TimerHandle;
type ClearTimeoutFn = (handle: TimerHandle) => void;

const defaultSetTimeout: SetTimeoutFn = (fn, ms) => globalThis.setTimeout(fn, ms);
const defaultClearTimeout: ClearTimeoutFn = (handle) => globalThis.clearTimeout(handle);

// ---------------------------------------------------------------------------
// Stats + decode-stall recovery tracker
// ---------------------------------------------------------------------------

/**
 * Aggregates every inbound video report of one peer into a single counter set
 * (desktop single-track receivers). A field stays null when no report carries it.
 */
export function sumReceiverInboundCounters(
  reports: readonly Record<string, unknown>[],
  bytesSent: number | null = null,
): ReceiverRawCounters {
  const keys = [
    'bytesReceived', 'packetsReceived', 'packetsLost', 'framesReceived', 'framesDecoded',
    'framesDropped', 'freezeCount', 'pliCount', 'jitterBufferDelay', 'jitterBufferEmittedCount',
  ] as const;
  const totals: Record<(typeof keys)[number], number | null> = Object.fromEntries(keys.map((k) => [k, null])) as never;
  for (const report of reports) {
    const counters = readReceiverInboundCounters(report);
    for (const key of keys) {
      const value = counters[key];
      ((value !== null) ? (() => { totals[key] = (totals[key] ?? 0) + value; })() : undefined);
    }
  }
  return { ...totals, bytesSent };
}

export interface ReceiverStatsTracker {
  /** Records a reliable user input event so post-input silent freezes are detected. */
  recordInput(nowMs?: number): void;
  /** Folds one stats sample and returns deltas plus the recovery action key. */
  sample(input: { counters: ReceiverRawCounters; nowMs: number; armed: boolean; trackEnded?: boolean }): ReceiverStatsTickOutput;
  /** Drops the baseline (new binding / new stream) and the stall episode. */
  reset(): void;
  readonly memory: ReceiverDecodeStallMemory;
}

export function createReceiverStatsTracker(
  policy: readonly ReceiverDecodeStallPolicyRow[] = RECEIVER_DECODE_STALL_POLICY_TABLE,
): ReceiverStatsTracker {
  let baseline: ReceiverStatsBaseline | null = null;
  let memory: ReceiverDecodeStallMemory = INITIAL_RECEIVER_DECODE_STALL_MEMORY;
  let lastInputAtMs: number | null = null;
  return {
    recordInput(nowMs = Date.now()) {
      lastInputAtMs = nowMs;
    },
    sample({ counters, nowMs, armed, trackEnded = false }) {
      const output = RECEIVER_STATS_RECOVERY_CHIPS.run(policy, {
        memory,
        previous: baseline,
        counters,
        nowMs,
        armed,
        trackEnded,
        lastInputAtMs,
      });
      baseline = output.baseline;
      memory = output.memory;
      return output;
    },
    reset() {
      baseline = null;
      memory = INITIAL_RECEIVER_DECODE_STALL_MEMORY;
      lastInputAtMs = null;
    },
    get memory() {
      return memory;
    },
  };
}

// ---------------------------------------------------------------------------
// Peer lifecycle monitor (connection + ICE state → grace timer → lost)
// ---------------------------------------------------------------------------

export interface ReceiverPeerStateSource {
  readonly connectionState?: string | null;
  readonly iceConnectionState?: string | null;
}

export interface ReceiverPeerLostEvent {
  readonly cause: 'peer-dead' | 'grace-expired';
  readonly source: 'connection' | 'ice' | 'timer';
  readonly connectionState: string | null;
  readonly iceConnectionState: string | null;
}

export interface ReceiverPeerLifecycleMonitor {
  /** Call from `onconnectionstatechange` / `oniceconnectionstatechange`. */
  observe(source: 'connection' | 'ice'): void;
  readonly state: ReceiverPeerLifecycleMemory['state'];
  dispose(): void;
}

export function createReceiverPeerLifecycleMonitor(options: {
  peer: ReceiverPeerStateSource;
  graceMs: number;
  onLost: (event: ReceiverPeerLostEvent) => void;
  policy?: ReceiverPeerLifecyclePolicy;
  setTimeoutFn?: SetTimeoutFn;
  clearTimeoutFn?: ClearTimeoutFn;
}): ReceiverPeerLifecycleMonitor {
  const policy = options.policy ?? DEFAULT_RECEIVER_PEER_LIFECYCLE_POLICY;
  const setTimeoutFn = options.setTimeoutFn ?? defaultSetTimeout;
  const clearTimeoutFn = options.clearTimeoutFn ?? defaultClearTimeout;
  let memory: ReceiverPeerLifecycleMemory = { state: 'connecting' };
  let graceTimer: TimerHandle | null = null;
  let disposed = false;

  const clearGrace = () => {
    ((graceTimer !== null) ? (() => {
      clearTimeoutFn(graceTimer);
      graceTimer = null;
    })() : undefined);
  };

  const run = (trigger: ReceiverPeerLifecycleTrigger, source: ReceiverPeerLostEvent['source']) => {
return (disposed) ? (() => { return; })() : (() => {
const result = RECEIVER_PEER_LIFECYCLE_CHIPS.run(policy, {
      memory,
      trigger,
      connectionState: options.peer.connectionState,
      iceConnectionState: options.peer.iceConnectionState,
    });
memory = result.memory;
for (const action of result.actions) ACTION_EXECUTORS[action](trigger, source);
})();
};

  const ACTION_EXECUTORS: Readonly<Record<
    ReceiverPeerLifecycleAction,
    (trigger: ReceiverPeerLifecycleTrigger, source: ReceiverPeerLostEvent['source']) => void
  >> = {
    'clear-grace': clearGrace,
    'arm-grace': () => {
return (graceTimer !== null) ? (() => { return; })() : (() => {
graceTimer = setTimeoutFn(() => {
        graceTimer = null;
        run('GRACE_EXPIRED', 'timer');
      }, options.graceMs);
})();
},
    'declare-lost': (trigger, source) => {
      clearGrace();
      options.onLost({
        cause: trigger === 'GRACE_EXPIRED' ? 'grace-expired' : 'peer-dead',
        source,
        connectionState: options.peer.connectionState ?? null,
        iceConnectionState: options.peer.iceConnectionState ?? null,
      });
    },
  };

  return {
    observe(source) {
      run('PEER_STATE', source);
    },
    get state() {
      return memory.state;
    },
    dispose() {
      disposed = true;
      clearGrace();
    },
  };
}

// ---------------------------------------------------------------------------
// Local ICE candidate trickle gate (direct-first staggered release)
// ---------------------------------------------------------------------------

export interface LocalIceTrickleGate {
  submit(candidate: string, emit: () => void, options: { staggered: boolean; preferredHostIp?: string | null }): void;
  clear(): void;
}

const ICE_ESTABLISHED_STATES = new Set(['connected', 'completed']);

export function createLocalIceTrickleGate(options: {
  readIceConnectionState: () => string | null | undefined;
  setTimeoutFn?: SetTimeoutFn;
  clearTimeoutFn?: ClearTimeoutFn;
}): LocalIceTrickleGate {
  const setTimeoutFn = options.setTimeoutFn ?? defaultSetTimeout;
  const clearTimeoutFn = options.clearTimeoutFn ?? defaultClearTimeout;
  const timers = new Set<TimerHandle>();
  return {
    submit(candidate, emit, { staggered, preferredHostIp }) {
const delayMs = staggered && candidate
        ? classifyIceCandidateDirectTier(candidate, preferredHostIp).delayMs
        : 0;
return (delayMs <= 0) ? (() => {
        emit();
        return;
      })() : (() => {
const timer = setTimeoutFn(() => {
timers.delete(timer);
return (ICE_ESTABLISHED_STATES.has(options.readIceConnectionState() ?? '')) ? (() => { return; })() : (() => {
emit();
})();
}, delayMs);
timers.add(timer);
})();
},
    clear() {
      for (const timer of timers) clearTimeoutFn(timer);
      timers.clear();
    },
  };
}

// ---------------------------------------------------------------------------
// Playout buffer controller (single caller of applyVideoReceiverPlayoutBuffer)
// ---------------------------------------------------------------------------

interface PlayoutReceiverLike {
  readonly track?: { readonly kind?: string } | null;
}

export interface ReceiverPlayoutNetworkSample {
  readonly jitterMs?: number | null;
  readonly lossPct?: number | null;
  readonly freezeDelta?: number | null;
  readonly pliDelta?: number | null;
  readonly framesDroppedDelta?: number | null;
  readonly isMobileClient?: boolean;
}

export interface ReceiverPlayoutController {
  readonly pathKind: RemoteWindowPlayoutPathKind;
  readonly currentDelayMs: number;
  /** `ontrack`: apply to the freshly negotiated video receiver. */
  applyToReceiver(receiver: unknown): void;
  /** Preset / game-mode change: re-apply to every live video receiver. */
  reapply(): void;
  /** Path change from stats; re-applies only when the path kind changes. */
  observePathKind(kind: RemoteWindowPlayoutPathKind): boolean;
  /** Feeds one stats sample to the table-driven elastic playout buffer chip. */
  observeNetworkSample(sample: ReceiverPlayoutNetworkSample): DynamicPlayoutDelayResult;
}

function writeReceiverDelayMs(receiver: unknown, delayMs: number): void {
return (!receiver || typeof receiver !== 'object') ? (() => {
    return;
  })() : (() => {
const rtpReceiver = receiver as {
    playoutDelayHint?: number | null;
    jitterBufferTarget?: number | null;
  };
try {
    (('playoutDelayHint' in rtpReceiver) ? (() => {
      rtpReceiver.playoutDelayHint = delayMs / 1000;
    })() : undefined);
  } catch {
    // ignore unsupported WebRTC implementation
  }
try {
    (('jitterBufferTarget' in rtpReceiver) ? (() => {
      rtpReceiver.jitterBufferTarget = Math.round(delayMs);
    })() : undefined);
  } catch {
    // ignore unsupported WebRTC implementation
  }
})();
}

export function createReceiverPlayoutController(options: {
  getReceivers: () => readonly unknown[] | null | undefined;
  readPreset: () => RemoteWindowQualityPreset | 'quality';
  readGameMode: () => boolean;
}): ReceiverPlayoutController {
  let pathKind: RemoteWindowPlayoutPathKind = 'unknown';
  let currentDelayMs = 0;
  let cleanStreakTicks = 0;
  const applyToReceiver = (receiver: unknown) => {
    const delaySec = applyVideoReceiverPlayoutBuffer(receiver, options.readPreset(), pathKind, options.readGameMode());
    currentDelayMs = Math.max(0, Math.round(delaySec * 1000));
    cleanStreakTicks = 0;
  };
  const reapply = () => {
    for (const receiver of options.getReceivers() ?? []) {
      (((receiver as PlayoutReceiverLike | null)?.track?.kind === 'video') ? (() => { applyToReceiver(receiver); })() : undefined);
    }
  };
  return {
    get pathKind() {
      return pathKind;
    },
    get currentDelayMs() {
      return currentDelayMs;
    },
    applyToReceiver,
    reapply,
    observePathKind(kind) {
return (kind === pathKind) ? (() => { return false; })() : (() => {
pathKind = kind;
reapply();
return true;
})();
},
    observeNetworkSample(sample) {
      const outcome = resolveDynamicPlayoutDelay({
        pathKind,
        isMobileClient: sample.isMobileClient === true,
        gameMode: options.readGameMode(),
        currentDelayMs,
        cleanStreakTicks,
        jitterMs: Number.isFinite(sample.jitterMs) ? Number(sample.jitterMs) : 0,
        lossPct: Number.isFinite(sample.lossPct) ? Number(sample.lossPct) : 0,
        freezeDelta: Number.isFinite(sample.freezeDelta) ? Math.max(0, Math.round(Number(sample.freezeDelta))) : 0,
        pliDelta: Number.isFinite(sample.pliDelta) ? Math.max(0, Math.round(Number(sample.pliDelta))) : 0,
        framesDroppedDelta: Number.isFinite(sample.framesDroppedDelta) ? Math.max(0, Math.round(Number(sample.framesDroppedDelta))) : 0,
      });
      cleanStreakTicks = outcome.nextCleanStreakTicks;
      ((outcome.nextDelayMs !== currentDelayMs) ? (() => {
        currentDelayMs = outcome.nextDelayMs;
        for (const receiver of options.getReceivers() ?? []) {
          (((receiver as PlayoutReceiverLike | null)?.track?.kind === 'video') ? (() => {
            writeReceiverDelayMs(receiver, currentDelayMs);
          })() : undefined);
        }
      })() : undefined);
      return outcome;
    },
  };
}

/** Classifies the selected candidate pair into the playout path kind (relay dominates). */
export function classifyReceiverCandidatePathKind(
  local: { readonly candidateType?: string; readonly ip?: string; readonly address?: string } | null | undefined,
  remote: { readonly candidateType?: string; readonly ip?: string; readonly address?: string } | null | undefined,
): RemoteWindowPlayoutPathKind {
return (local?.candidateType === 'relay' || remote?.candidateType === 'relay') ? (() => { return 'relay' as RemoteWindowPlayoutPathKind; })() : (() => {
return classifyPathKindFromLabel(`${local?.ip ?? local?.address ?? ''} ${remote?.ip ?? remote?.address ?? ''}`);
})();
}

// ---------------------------------------------------------------------------
// Receiver → sender media control over the reliable input data channel
// ---------------------------------------------------------------------------

export type ReceiverMediaControlOp = 'sample' | 'keyframe';

interface MediaControlChannelLike {
  readonly readyState?: string;
  readonly bufferedAmount?: number;
  send(data: string): void;
}

/** Sends `zterm-media-v1:<op>` only on an open, drained channel. */
export function sendReceiverMediaControl(
  channel: MediaControlChannelLike | null | undefined,
  op: ReceiverMediaControlOp,
): boolean {
return (!channel || channel.readyState !== 'open' || (channel.bufferedAmount ?? 0) > 0) ? (() => { return false; })() : (() => {
try {
    channel.send(`zterm-media-v1:${op}`);
    return true;
  } catch {
    return false;
  }
})();
}

// ---------------------------------------------------------------------------
// Remote audio binary DataChannel (`zterm-audio`) attachment helper
// ---------------------------------------------------------------------------

export interface AudioDataChannelLike {
  readonly label?: string;
  readonly readyState?: string;
  binaryType?: BinaryType;
  onmessage: ((ev: any) => any) | null;
  send?: (data: any) => void;
}

/**
 * Sends a single `"ZVM1"` binary virtual mic frame over the existing `"zterm-audio"` DataChannel.
 * Returns `true` only when the channel is `"zterm-audio"`, `"open"`, and `send` succeeds without throwing.
 */
export function sendVirtualMicBinaryFrame(
  channel: AudioDataChannelLike | null | undefined,
  pcm16: Int16Array | Uint8Array,
  sampleRate: number,
): boolean {
return (!channel
    || channel.label !== REMOTE_AUDIO_DATA_CHANNEL_LABEL
    || channel.readyState !== 'open'
    || typeof channel.send !== 'function') ? (() => {
    return false;
  })() : (() => {
try {
    channel.send(encodeVirtualMicBinaryFrame(pcm16, sampleRate));
    return true;
  } catch {
    return false;
  }
})();
}

/**
 * Attaches a binary listener to the `"zterm-audio"` DataChannel.
 * Returns a detach callback when attached, or `null` if the channel is not `"zterm-audio"`.
 */
export function attachRemoteAudioBinaryChannel(
  channel: AudioDataChannelLike | null | undefined,
  onBinaryFrame: (frame: ArrayBuffer | Uint8Array) => void,
  isCurrent: () => boolean = () => true,
): (() => void) | null {
return (!channel || channel.label !== REMOTE_AUDIO_DATA_CHANNEL_LABEL) ? (() => {
    return null;
  })() : (() => {
channel.binaryType = 'arraybuffer';
let disposed = false;
const handleMessage = (ev: { readonly data: unknown }) => {
return (disposed || !isCurrent()) ? (() => { return; })() : (() => {
const { data } = ev;
return (data instanceof ArrayBuffer || data instanceof Uint8Array) ? (() => {
      onBinaryFrame(data);
      return;
    })() : (() => {
((typeof Blob !== 'undefined' && data instanceof Blob) ? (() => {
      void data.arrayBuffer().then((buf) => {
        ((!disposed && isCurrent()) ? (() => {
          onBinaryFrame(buf);
        })() : undefined);
      }).catch(() => {});
    })() : undefined);
})();
})();
};
channel.onmessage = handleMessage;
return () => {
    disposed = true;
    ((channel.onmessage === handleMessage) ? (() => {
      channel.onmessage = null;
    })() : undefined);
  };
})();
}
