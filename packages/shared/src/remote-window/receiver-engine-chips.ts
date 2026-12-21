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
import { bindTypedChips, chip, type CompositeChip } from '../fsm/chips';
import { decideRow, evaluateFsmTable, type FsmTransitionRow } from '../fsm/table-engine';

// @table:objects module=receiver_engine_chips
export const RECEIVER_ENGINE_ONTOLOGY_OBJECTS = Object.freeze([
  { object: 'WebRtcReceiverDecodeStall', idField: 'streamId', authorityStore: 'receiver-engine-chips', derivedViews: 'ReceiverStatsTickOutput', owner: 'receiver_engine_chips', stateful: false },
  { object: 'WebRtcReceiverPeerHealth', idField: 'streamId', authorityStore: 'receiver-engine-chips', derivedViews: 'ReceiverPeerLifecycleOutput', owner: 'receiver_engine_chips', stateful: false },
  { object: 'WebRtcReceiverPeer', idField: 'streamId', authorityStore: 'receiver-engine-chips', derivedViews: 'ReceiverPeerLifecycleMonitor', owner: 'receiver_engine_chips', stateful: true },
]);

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

function counterDelta(current: number | null, previous: number | null): number | null {
  return current === null || previous === null ? null : current - previous;
}

function clampedDelta(current: number | null, previous: number | null): number | null {
  const delta = counterDelta(current, previous);
  return delta === null ? null : Math.max(0, delta);
}

function monotonicDelta(current: number | null, previous: number | null): number | null {
  const delta = counterDelta(current, previous);
  return delta === null || delta < 0 ? null : delta;
}

const EMPTY_DELTAS: ReceiverStatsDeltas = Object.freeze({
  elapsedMs: null,
  receivedBitrateBps: null,
  sentBitrateBps: null,
  packetLossRatio: null,
  framesReceivedDelta: null,
  framesDecodedDelta: null,
  framesDroppedDelta: null,
  freezeDelta: null,
  pliDelta: null,
  jitterBufferDelayMs: null,
});

export function foldReceiverStatsDeltas(
  previous: ReceiverStatsBaseline | null,
  counters: ReceiverRawCounters,
  nowMs: number,
): ReceiverStatsDeltas {
  if (!previous) return EMPTY_DELTAS;
  const prev = previous.counters;
  const elapsedMs = nowMs - previous.sampledAtMs;
  const rateWindowMs = elapsedMs > 0 ? Math.max(RECEIVER_STATS_MIN_RATE_WINDOW_MS, elapsedMs) : null;
  const rate = (current: number | null, before: number | null) => {
    const delta = clampedDelta(current, before);
    return delta === null || rateWindowMs === null ? null : (delta * 8 * 1000) / rateWindowMs;
  };
  const receivedDelta = counterDelta(counters.packetsReceived, prev.packetsReceived);
  const lostDelta = counterDelta(counters.packetsLost, prev.packetsLost);
  const lossTotal = receivedDelta !== null && lostDelta !== null ? receivedDelta + lostDelta : null;
  const packetLossRatio = elapsedMs > 0
    && receivedDelta !== null && lostDelta !== null && lossTotal !== null
    && receivedDelta >= 0 && lostDelta >= 0 && lossTotal > 0
    ? lostDelta / lossTotal
    : null;
  const jitterDelay = clampedDelta(counters.jitterBufferDelay, prev.jitterBufferDelay);
  const jitterEmitted = clampedDelta(counters.jitterBufferEmittedCount, prev.jitterBufferEmittedCount);
  return {
    elapsedMs,
    receivedBitrateBps: rate(counters.bytesReceived, prev.bytesReceived),
    sentBitrateBps: rate(counters.bytesSent, prev.bytesSent),
    packetLossRatio,
    framesReceivedDelta: monotonicDelta(counters.framesReceived, prev.framesReceived),
    framesDecodedDelta: monotonicDelta(counters.framesDecoded, prev.framesDecoded),
    framesDroppedDelta: clampedDelta(counters.framesDropped, prev.framesDropped),
    freezeDelta: clampedDelta(counters.freezeCount, prev.freezeCount),
    pliDelta: clampedDelta(counters.pliCount, prev.pliCount),
    jitterBufferDelayMs: jitterDelay !== null && jitterEmitted !== null && jitterEmitted > 0
      ? (jitterDelay / jitterEmitted) * 1000
      : null,
  };
}

// ---------------------------------------------------------------------------
// 2. Decode-stall recovery policy
// ---------------------------------------------------------------------------

export type ReceiverDecodeEvidence = 'decode-progress' | 'decode-unknown' | 'decode-idle' | 'decode-stalled';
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
// @table:decisions object=WebRtcReceiverDecodeStall module=receiver_engine_chips
export const RECEIVER_DECODE_STALL_POLICY_TABLE: readonly ReceiverDecodeStallPolicyRow[] = Object.freeze([
  { id: 'decode-progress-resets', evidence: 'decode-progress', alreadyEscalated: null, minStalledTicks: 0, minStallDurationMs: 0, action: 'reset', mediaStalled: false },
  { id: 'decode-unknown-resets', evidence: 'decode-unknown', alreadyEscalated: null, minStalledTicks: 0, minStallDurationMs: 0, action: 'reset', mediaStalled: false },
  { id: 'decode-idle-static-vfr', evidence: 'decode-idle', alreadyEscalated: null, minStalledTicks: 0, minStallDurationMs: 0, action: 'reset', mediaStalled: false },
  { id: 'stall-after-escalation-observes', evidence: 'decode-stalled', alreadyEscalated: true, minStalledTicks: 1, minStallDurationMs: 0, action: 'observe', mediaStalled: true },
  { id: 'stall-confirmed-escalates', evidence: 'decode-stalled', alreadyEscalated: false, minStalledTicks: 6, minStallDurationMs: 10_000, action: 'escalate', mediaStalled: true },
  { id: 'stall-repeated-requests-keyframe', evidence: 'decode-stalled', alreadyEscalated: false, minStalledTicks: 2, minStallDurationMs: 0, action: 'request-keyframe', mediaStalled: true },
  { id: 'stall-first-tick-observes', evidence: 'decode-stalled', alreadyEscalated: false, minStalledTicks: 1, minStallDurationMs: 0, action: 'observe', mediaStalled: false },
]);

export interface ReceiverDecodeStallMemory {
  readonly stalledTicks: number;
  readonly stallStartedAtMs: number | null;
  readonly escalated: boolean;
}

export const INITIAL_RECEIVER_DECODE_STALL_MEMORY: ReceiverDecodeStallMemory = Object.freeze({
  stalledTicks: 0,
  stallStartedAtMs: null,
  escalated: false,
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
}

interface ReceiverStatsFolded {
  readonly input: ReceiverStatsTickInput;
  readonly deltas: ReceiverStatsDeltas;
  readonly baseline: ReceiverStatsBaseline;
}

interface ReceiverDecodeFacts extends ReceiverStatsFolded {
  readonly evidence: ReceiverDecodeEvidence;
  readonly stalledTicks: number;
  readonly stallStartedAtMs: number | null;
  readonly stallDurationMs: number;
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
> = bindTypedChips(
  'receiver_engine.stats_recovery.chips',
  'receiver_stats_tick',
  'receiver_recovery_plan',
  [
    chip<readonly ReceiverDecodeStallPolicyRow[], ReceiverStatsTickInput, ReceiverStatsFolded>(
      'fold_receiver_stats_deltas',
      'receiver_stats_tick',
      'receiver_stats_folded',
      'Pure',
      (table, input) => {
        if (table.length === 0) throw new Error('RECEIVER_DECODE_STALL_EMPTY_COLD_TABLE');
        return {
          input,
          deltas: foldReceiverStatsDeltas(input.previous, input.counters, input.nowMs),
          baseline: { sampledAtMs: input.nowMs, counters: input.counters },
        };
      },
    ),
    chip<readonly ReceiverDecodeStallPolicyRow[], ReceiverStatsFolded, ReceiverDecodeFacts>(
      'classify_receiver_decode_evidence',
      'receiver_stats_folded',
      'receiver_decode_facts',
      'Pure',
      (_table, folded) => {
        const { input, deltas } = folded;
        const decoded = input.armed ? deltas.framesDecodedDelta : null;
        const receiveProgressed = !input.trackEnded && (deltas.framesReceivedDelta ?? 0) > 0;
        const distress = (deltas.pliDelta ?? 0) > 0 || (deltas.freezeDelta ?? 0) > 0;
        const evidence: ReceiverDecodeEvidence = decoded === null
          ? 'decode-unknown'
          : decoded > 0
            ? 'decode-progress'
            : receiveProgressed || distress ? 'decode-stalled' : 'decode-idle';
        const stalled = evidence === 'decode-stalled';
        const stallStartedAtMs = stalled
          ? input.memory.stallStartedAtMs ?? input.previous?.sampledAtMs ?? input.nowMs
          : null;
        return {
          ...folded,
          evidence,
          stalledTicks: stalled ? input.memory.stalledTicks + 1 : 0,
          stallStartedAtMs,
          stallDurationMs: stallStartedAtMs === null ? 0 : Math.max(0, input.nowMs - stallStartedAtMs),
        };
      },
    ),
    chip<readonly ReceiverDecodeStallPolicyRow[], ReceiverDecodeFacts, ReceiverStatsTickOutput>(
      'decide_receiver_decode_recovery',
      'receiver_decode_facts',
      'receiver_recovery_plan',
      'Pure',
      (table, facts) => {
        const alreadyEscalated = facts.input.memory.escalated;
        const row = decideRow(table, (candidate) =>
          candidate.evidence === facts.evidence
          && (candidate.alreadyEscalated === null || candidate.alreadyEscalated === alreadyEscalated)
          && facts.stalledTicks >= candidate.minStalledTicks
          && facts.stallDurationMs >= candidate.minStallDurationMs,
        'ordered');
        const memory: ReceiverDecodeStallMemory = row.action === 'reset'
          ? INITIAL_RECEIVER_DECODE_STALL_MEMORY
          : {
              stalledTicks: facts.stalledTicks,
              stallStartedAtMs: facts.stallStartedAtMs,
              escalated: alreadyEscalated || row.action === 'escalate',
            };
        return {
          deltas: facts.deltas,
          baseline: facts.baseline,
          memory,
          decisionId: row.id,
          action: row.action,
          mediaStalled: row.mediaStalled,
        };
      },
    ),
  ],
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
// @table:decisions object=WebRtcReceiverPeerHealth module=receiver_engine_chips
export const RECEIVER_PEER_HEALTH_TABLE: readonly ReceiverPeerHealthRow[] = Object.freeze([
  { id: 'any-failed-or-closed', anyDead: true, anyDisconnected: null, anyConnected: null, health: 'dead' },
  { id: 'any-disconnected', anyDead: false, anyDisconnected: true, anyConnected: null, health: 'disconnected' },
  { id: 'connected-or-completed', anyDead: false, anyDisconnected: false, anyConnected: true, health: 'healthy' },
  { id: 'new-or-connecting', anyDead: false, anyDisconnected: false, anyConnected: false, health: 'pending' },
]);

export interface ReceiverPeerLifecycleMemory {
  readonly state: ReceiverPeerLifecycleState;
}

export interface ReceiverPeerLifecycleEvent {
  readonly type: ReceiverPeerLifecycleTrigger;
  readonly health: ReceiverPeerHealth;
}

export type ReceiverPeerLifecycleRow = FsmTransitionRow<
  ReceiverPeerLifecycleState,
  ReceiverPeerLifecycleMemory,
  ReceiverPeerLifecycleEvent,
  undefined,
  ReceiverPeerLifecycleAction
>;

const healthIs = (...values: ReceiverPeerHealth[]) =>
  (_memory: ReceiverPeerLifecycleMemory, event: ReceiverPeerLifecycleEvent) => values.includes(event.health);

export interface ReceiverPeerLifecycleSpecRow {
  readonly from: ReceiverPeerLifecycleState | readonly ReceiverPeerLifecycleState[];
  readonly op: ReceiverPeerLifecycleTrigger | readonly ReceiverPeerLifecycleTrigger[];
  readonly guard: readonly ReceiverPeerHealth[];
  readonly to: ReceiverPeerLifecycleState;
  readonly actions: readonly ReceiverPeerLifecycleAction[];
}

// @table:transitions object=WebRtcReceiverPeer module=receiver_engine_chips initial=connecting terminal=lost
export const RECEIVER_PEER_LIFECYCLE_SPEC: readonly ReceiverPeerLifecycleSpecRow[] = Object.freeze([
  { from: ['connecting', 'healthy', 'grace'], op: 'PEER_STATE', guard: ['dead'], to: 'lost', actions: ['clear-grace', 'declare-lost'] },
  { from: ['connecting', 'healthy'], op: 'PEER_STATE', guard: ['disconnected'], to: 'grace', actions: ['arm-grace'] },
  { from: 'grace', op: 'PEER_STATE', guard: ['disconnected'], to: 'grace', actions: [] },
  { from: ['connecting', 'healthy', 'grace'], op: 'PEER_STATE', guard: ['healthy'], to: 'healthy', actions: ['clear-grace'] },
  { from: 'connecting', op: 'PEER_STATE', guard: ['pending'], to: 'connecting', actions: [] },
  { from: 'healthy', op: 'PEER_STATE', guard: ['pending'], to: 'healthy', actions: [] },
  { from: 'grace', op: 'PEER_STATE', guard: ['pending'], to: 'grace', actions: [] },
  { from: 'grace', op: 'GRACE_EXPIRED', guard: ['dead', 'disconnected'], to: 'lost', actions: ['declare-lost'] },
  { from: 'grace', op: 'GRACE_EXPIRED', guard: ['healthy', 'pending'], to: 'healthy', actions: [] },
  { from: 'connecting', op: 'GRACE_EXPIRED', guard: ['dead', 'disconnected', 'healthy', 'pending'], to: 'connecting', actions: [] },
  { from: 'healthy', op: 'GRACE_EXPIRED', guard: ['dead', 'disconnected', 'healthy', 'pending'], to: 'healthy', actions: [] },
  { from: 'lost', op: ['PEER_STATE', 'GRACE_EXPIRED'], guard: ['dead', 'disconnected', 'healthy', 'pending'], to: 'lost', actions: [] },
]);

export const RECEIVER_PEER_LIFECYCLE_TRANSITIONS: readonly ReceiverPeerLifecycleRow[] = Object.freeze(
  RECEIVER_PEER_LIFECYCLE_SPEC.map((spec) => ({
    from: spec.from,
    on: spec.op,
    guard: healthIs(...spec.guard),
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

interface ReceiverPeerLifecycleFacts {
  readonly memory: ReceiverPeerLifecycleMemory;
  readonly event: ReceiverPeerLifecycleEvent;
}

export interface ReceiverPeerLifecycleOutput {
  readonly memory: ReceiverPeerLifecycleMemory;
  readonly health: ReceiverPeerHealth;
  readonly actions: readonly ReceiverPeerLifecycleAction[];
}

const PEER_DEAD_STATES = new Set(['failed', 'closed']);
const PEER_CONNECTED_STATES = new Set(['connected', 'completed']);

/** Folds connection + ICE state into one health fact via the cold health table. */
export function resolveReceiverPeerHealth(
  peer: { readonly connectionState?: string | null; readonly iceConnectionState?: string | null },
  table: readonly ReceiverPeerHealthRow[] = RECEIVER_PEER_HEALTH_TABLE,
): ReceiverPeerHealth {
  const states = [peer.connectionState ?? '', peer.iceConnectionState ?? ''];
  const facts = {
    anyDead: states.some((s) => PEER_DEAD_STATES.has(s)),
    anyDisconnected: states.some((s) => s === 'disconnected'),
    anyConnected: states.some((s) => PEER_CONNECTED_STATES.has(s)),
  };
  return decideRow(table, (candidate) =>
    (candidate.anyDead === null || candidate.anyDead === facts.anyDead)
    && (candidate.anyDisconnected === null || candidate.anyDisconnected === facts.anyDisconnected)
    && (candidate.anyConnected === null || candidate.anyConnected === facts.anyConnected),
  'ordered').health;
}

export const RECEIVER_PEER_LIFECYCLE_CHIPS: CompositeChip<
  ReceiverPeerLifecyclePolicy,
  ReceiverPeerLifecycleInput,
  ReceiverPeerLifecycleOutput
> = bindTypedChips(
  'receiver_engine.peer_lifecycle.chips',
  'receiver_peer_states',
  'receiver_peer_plan',
  [
    chip<ReceiverPeerLifecyclePolicy, ReceiverPeerLifecycleInput, ReceiverPeerLifecycleFacts>(
      'classify_receiver_peer_health',
      'receiver_peer_states',
      'receiver_peer_facts',
      'Pure',
      (policy, input) => ({
        memory: input.memory,
        event: { type: input.trigger, health: resolveReceiverPeerHealth(input, policy.health) },
      }),
    ),
    chip<ReceiverPeerLifecyclePolicy, ReceiverPeerLifecycleFacts, ReceiverPeerLifecycleOutput>(
      'transition_receiver_peer_lifecycle',
      'receiver_peer_facts',
      'receiver_peer_plan',
      'Pure',
      (policy, facts) => {
        const result = evaluateFsmTable(policy.transitions, facts.memory, facts.event, undefined);
        if (!result.matched) {
          throw new Error(`RECEIVER_PEER_LIFECYCLE_UNMAPPED:${facts.memory.state}:${facts.event.type}:${facts.event.health}`);
        }
        return { memory: result.memory, health: facts.event.health, actions: result.actions };
      },
    ),
  ],
);
