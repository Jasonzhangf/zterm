import { RECEIVER_ENGINE_ONTOLOGY_OBJECTS, RECEIVER_DECODE_STALL_POLICY_TABLE, RECEIVER_PEER_HEALTH_TABLE, RECEIVER_PEER_LIFECYCLE_SPEC } from './receiver-engine-chips.tables.generated';
// @policy-table
/**
 * Unified client WebRTC receiver engine: cold policy tables + zero-IO chip circuits.
 *
 * Single owner for every client-side receiver decision shared by Mac
 * (`MacRemoteWindowClient`) and Android (`remote-window-receiver-runtime`):
 *   1. Stats delta folding (bitrate / loss / freeze / PLI / decode progress / jitter buffer).
 *   2. Decode-stall recovery (observe → keyframe → escalate once per episode).
 *   3. Peer transport lifecycle (healthy → grace → lost) driven by connection + ICE state.
 *
 * Platform shells only feed raw counters / peer states and execute the returned
 * action keys. They never re-decide thresholds, grace windows or keyframe cadence.
 * Server-side `VideoQosController` remains the single bitrate owner; nothing here
 * sends quality requests or runs a second ABR/slow-start loop.
 */
import { createWasmCompositeChip, type CompositeChip } from '../fsm/chips';
import type { FsmTransitionRow } from '../fsm/table-engine';
import { evalNetworkWasm } from './zterm-network-wasm';


// ---------------------------------------------------------------------------
// 1. Stats delta folding (pure arithmetic, no policy)
// ---------------------------------------------------------------------------

export interface ReceiverRawCounters {
  readonly bytesReceived: number | null;
  readonly bytesSent: number | null;
  readonly packetsReceived: number | null;
  readonly packetsLost: number | null;
  readonly framesReceived: number | null;
  readonly framesDecoded: number | null;
  readonly framesDropped: number | null;
  readonly freezeCount: number | null;
  readonly pliCount: number | null;
  readonly jitterBufferDelay: number | null;
  readonly jitterBufferEmittedCount: number | null;
}

export interface ReceiverStatsBaseline {
  readonly sampledAtMs: number;
  readonly counters: ReceiverRawCounters;
}

export interface ReceiverStatsDeltas {
  readonly elapsedMs: number | null;
  readonly receivedBitrateBps: number | null;
  readonly sentBitrateBps: number | null;
  readonly packetLossRatio: number | null;
  readonly framesReceivedDelta: number | null;
  readonly framesDecodedDelta: number | null;
  readonly framesDroppedDelta: number | null;
  readonly freezeDelta: number | null;
  readonly pliDelta: number | null;
  readonly jitterBufferDelayMs: number | null;
}

/** Shortest window used to convert byte deltas into bitrates (guards burst samples). */
export const RECEIVER_STATS_MIN_RATE_WINDOW_MS = 200;

const finite = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? value : null;

/** Reads one `inbound-rtp` report into nullable raw counters (missing ≠ zero). */
export function readReceiverInboundCounters(report: Record<string, unknown> | null | undefined): ReceiverRawCounters {
  return {
    bytesReceived: finite(report?.bytesReceived),
    bytesSent: null,
    packetsReceived: finite(report?.packetsReceived),
    packetsLost: finite(report?.packetsLost),
    framesReceived: finite(report?.framesReceived),
    framesDecoded: finite(report?.framesDecoded),
    framesDropped: finite(report?.framesDropped),
    freezeCount: finite(report?.freezeCount),
    pliCount: finite(report?.pliCount),
    jitterBufferDelay: finite(report?.jitterBufferDelay),
    jitterBufferEmittedCount: finite(report?.jitterBufferEmittedCount),
  };
}

export function foldReceiverStatsDeltas(
  previous: ReceiverStatsBaseline | null,
  counters: ReceiverRawCounters,
  nowMs: number,
): ReceiverStatsDeltas {
  return evalNetworkWasm<
    { previous: ReceiverStatsBaseline | null; counters: ReceiverRawCounters; nowMs: number },
    ReceiverStatsDeltas
  >('receiver_stats_fold', { previous, counters, nowMs });
}

// ---------------------------------------------------------------------------
// 2. Decode-stall recovery policy
// ---------------------------------------------------------------------------

export type ReceiverDecodeEvidence = 'decode-progress' | 'decode-unknown' | 'decode-idle' | 'decode-stalled' | 'input-no-frame';
export type ReceiverDecodeRecoveryAction = 'reset' | 'observe' | 'request-keyframe' | 'escalate';

export interface ReceiverDecodeStallPolicyRow {
  readonly id: string;
  readonly evidence: ReceiverDecodeEvidence;
  /** null = any. */
  readonly alreadyEscalated: boolean | null;
  readonly minStalledTicks: number;
  readonly minStallDurationMs: number;
  readonly action: ReceiverDecodeRecoveryAction;
  readonly mediaStalled: boolean;
}

// Ordered: first matching row wins. Escalation fires once per stall episode.

export interface ReceiverDecodeStallMemory {
  readonly stalledTicks: number;
  readonly stallStartedAtMs: number | null;
  readonly escalated: boolean;
  readonly lastDecodeProgressAtMs?: number | null;
}

export const INITIAL_RECEIVER_DECODE_STALL_MEMORY: ReceiverDecodeStallMemory = Object.freeze({
  stalledTicks: 0,
  stallStartedAtMs: null,
  escalated: false,
  lastDecodeProgressAtMs: null,
});

export interface ReceiverStatsTickInput {
  readonly memory: ReceiverDecodeStallMemory;
  readonly previous: ReceiverStatsBaseline | null;
  readonly counters: ReceiverRawCounters;
  readonly nowMs: number;
  /** false while the platform session is not yet rendering (stall evidence disabled). */
  readonly armed: boolean;
  /** true when the receiving track has ended (frames-received evidence ignored). */
  readonly trackEnded: boolean;
  /** Timestamp of the most recent reliable user input sent to the host. */
  readonly lastInputAtMs?: number | null;
}

export interface ReceiverStatsTickOutput {
  readonly deltas: ReceiverStatsDeltas;
  readonly baseline: ReceiverStatsBaseline;
  readonly memory: ReceiverDecodeStallMemory;
  readonly decisionId: string;
  readonly action: ReceiverDecodeRecoveryAction;
  readonly mediaStalled: boolean;
}

export const RECEIVER_STATS_RECOVERY_CHIPS: CompositeChip<
  readonly ReceiverDecodeStallPolicyRow[],
  ReceiverStatsTickInput,
  ReceiverStatsTickOutput
> = createWasmCompositeChip(
  'receiver_stats_recovery_plan',
  (table, input): ReceiverStatsTickOutput => {
    return evalNetworkWasm<{
      table: readonly ReceiverDecodeStallPolicyRow[];
      input: ReceiverStatsTickInput;
    }, ReceiverStatsTickOutput>('receiver_stats_recovery_plan', { table, input });
  },
);

// ---------------------------------------------------------------------------
// 3. Peer transport lifecycle (connection + ICE state → healthy / grace / lost)
// ---------------------------------------------------------------------------

export type ReceiverPeerHealth = 'dead' | 'disconnected' | 'healthy' | 'pending';
export type ReceiverPeerLifecycleState = 'connecting' | 'healthy' | 'grace' | 'lost';
export type ReceiverPeerLifecycleAction = 'arm-grace' | 'clear-grace' | 'declare-lost';
export type ReceiverPeerLifecycleTrigger = 'PEER_STATE' | 'GRACE_EXPIRED';

export interface ReceiverPeerHealthRow {
  readonly id: string;
  readonly anyDead: boolean | null;
  readonly anyDisconnected: boolean | null;
  readonly anyConnected: boolean | null;
  readonly health: ReceiverPeerHealth;
}

// Ordered: dead dominates disconnected, which dominates connected.

export interface ReceiverPeerLifecycleMemory {
  readonly state: ReceiverPeerLifecycleState;
}

export interface ReceiverPeerLifecycleEvent {
  readonly type: ReceiverPeerLifecycleTrigger;
  readonly health: ReceiverPeerHealth;
}

export interface ReceiverPeerLifecycleRow extends FsmTransitionRow<
  ReceiverPeerLifecycleState,
  ReceiverPeerLifecycleMemory,
  ReceiverPeerLifecycleEvent,
  undefined,
  ReceiverPeerLifecycleAction
> {
  readonly from: ReceiverPeerLifecycleState | readonly ReceiverPeerLifecycleState[];
  readonly on: ReceiverPeerLifecycleTrigger | readonly ReceiverPeerLifecycleTrigger[];
  /** Serializable guard facts copied into the pure Rust transition matcher. */
  readonly guardHealth: readonly ReceiverPeerHealth[];
  readonly to: ReceiverPeerLifecycleState;
  readonly actions: readonly ReceiverPeerLifecycleAction[];
}

export interface ReceiverPeerLifecycleSpecRow {
  readonly from: ReceiverPeerLifecycleState | readonly ReceiverPeerLifecycleState[];
  readonly op: ReceiverPeerLifecycleTrigger | readonly ReceiverPeerLifecycleTrigger[];
  readonly guard: readonly ReceiverPeerHealth[];
  readonly to: ReceiverPeerLifecycleState;
  readonly actions: readonly ReceiverPeerLifecycleAction[];
}


export const RECEIVER_PEER_LIFECYCLE_TRANSITIONS: readonly ReceiverPeerLifecycleRow[] = Object.freeze(
  RECEIVER_PEER_LIFECYCLE_SPEC.map((spec) => ({
    from: spec.from,
    on: spec.op,
    guardHealth: spec.guard,
    to: spec.to,
    actions: spec.actions,
  })),
);

export interface ReceiverPeerLifecyclePolicy {
  readonly health: readonly ReceiverPeerHealthRow[];
  readonly transitions: readonly ReceiverPeerLifecycleRow[];
}

export const DEFAULT_RECEIVER_PEER_LIFECYCLE_POLICY: ReceiverPeerLifecyclePolicy = Object.freeze({
  health: RECEIVER_PEER_HEALTH_TABLE,
  transitions: RECEIVER_PEER_LIFECYCLE_TRANSITIONS,
});

export interface ReceiverPeerLifecycleInput {
  readonly memory: ReceiverPeerLifecycleMemory;
  readonly trigger: ReceiverPeerLifecycleTrigger;
  readonly connectionState: string | null | undefined;
  readonly iceConnectionState: string | null | undefined;
}

export interface ReceiverPeerLifecycleOutput {
  readonly memory: ReceiverPeerLifecycleMemory;
  readonly health: ReceiverPeerHealth;
  readonly actions: readonly ReceiverPeerLifecycleAction[];
}

/** Folds connection + ICE state into one health fact via the cold health table. */
export function resolveReceiverPeerHealth(
  peer: { readonly connectionState?: string | null; readonly iceConnectionState?: string | null },
  table: readonly ReceiverPeerHealthRow[] = RECEIVER_PEER_HEALTH_TABLE,
): ReceiverPeerHealth {
  const outcome = evalNetworkWasm<
    {
      connectionState: string | null;
      iceConnectionState: string | null;
      table: readonly ReceiverPeerHealthRow[];
    },
    { health: ReceiverPeerHealth }
  >('receiver_peer_health_resolve', {
    connectionState: peer.connectionState ?? null,
    iceConnectionState: peer.iceConnectionState ?? null,
    table,
  });
  return outcome.health;
}

export const RECEIVER_PEER_LIFECYCLE_CHIPS: CompositeChip<
  ReceiverPeerLifecyclePolicy,
  ReceiverPeerLifecycleInput,
  ReceiverPeerLifecycleOutput
> = createWasmCompositeChip(
  'receiver_peer_lifecycle_plan',
  (policy, input): ReceiverPeerLifecycleOutput => {
    return evalNetworkWasm<{
      health: readonly ReceiverPeerHealthRow[];
      transitions: readonly {
        from: readonly ReceiverPeerLifecycleState[];
        on: readonly ReceiverPeerLifecycleTrigger[];
        guard: readonly ReceiverPeerHealth[];
        to: ReceiverPeerLifecycleState;
        actions: readonly ReceiverPeerLifecycleAction[];
      }[];
      input: ReceiverPeerLifecycleInput;
    }, ReceiverPeerLifecycleOutput>('receiver_peer_lifecycle_plan', {
      health: policy.health,
      transitions: policy.transitions.map((row) => ({
        from: typeof row.from === 'string' ? [row.from] : row.from,
        on: typeof row.on === 'string' ? [row.on] : row.on,
        guard: row.guardHealth,
        to: row.to,
        actions: row.actions,
      })),
      input,
    });
  },
);

export { RECEIVER_ENGINE_ONTOLOGY_OBJECTS, RECEIVER_DECODE_STALL_POLICY_TABLE, RECEIVER_PEER_HEALTH_TABLE, RECEIVER_PEER_LIFECYCLE_SPEC };
