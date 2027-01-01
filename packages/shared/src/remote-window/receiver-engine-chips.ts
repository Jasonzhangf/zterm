import { RECEIVER_ENGINE_ONTOLOGY_OBJECTS, RECEIVER_DECODE_STALL_POLICY_TABLE, RECEIVER_PEER_HEALTH_TABLE, RECEIVER_PEER_LIFECYCLE_SPEC } from './receiver-engine-chips.tables.generated';
// @policy-table
/**
 * Unified client WebRTC receiver engine: cold policy tables + zero-IO chip circuits.
 * Wave A5: counters, delta folding, and default peer health delegate to zero-import `v3` WASM op `57`.
 */
import { evalV3ChipCold, makeV3Chip } from '../chips/v3-chip-wasm.js';
import { createWasmCompositeChip, type CompositeChip } from '../fsm/chips';
import type { FsmTransitionRow } from '../fsm/table-engine';
import { evalNetworkWasm } from './zterm-network-wasm';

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

export const RECEIVER_STATS_MIN_RATE_WINDOW_MS = 200;

const evalSemanticsMiscChip = makeV3Chip<
  Record<string, unknown>,
  Record<string, unknown>
>('rw_semantics_misc_eval');

function nullableFinite(value: unknown): number | null {
  return (typeof value === 'number' && Number.isFinite(value) && value) || (value === 0 && 0) || null;
}

export function readReceiverInboundCounters(report: Record<string, unknown> | null | undefined): ReceiverRawCounters {
  const raw = {
    bytesReceived: nullableFinite(report?.bytesReceived),
    bytesSent: null,
    packetsReceived: nullableFinite(report?.packetsReceived),
    packetsLost: nullableFinite(report?.packetsLost),
    framesReceived: nullableFinite(report?.framesReceived),
    framesDecoded: nullableFinite(report?.framesDecoded),
    framesDropped: nullableFinite(report?.framesDropped),
    freezeCount: nullableFinite(report?.freezeCount),
    pliCount: nullableFinite(report?.pliCount),
    jitterBufferDelay: nullableFinite(report?.jitterBufferDelay),
    jitterBufferEmittedCount: nullableFinite(report?.jitterBufferEmittedCount),
  };
  const out = evalSemanticsMiscChip({ op: 'read-receiver-counters', raw }) as { counters: ReceiverRawCounters };
  return out.counters;
}

export function foldReceiverStatsDeltas(
  previous: ReceiverStatsBaseline | null,
  counters: ReceiverRawCounters,
  nowMs: number,
): ReceiverStatsDeltas {
  const out = evalSemanticsMiscChip({
    op: 'fold-receiver-deltas',
    previous: previous ?? null,
    counters,
    nowMs,
  }) as { deltas: ReceiverStatsDeltas };
  return out.deltas;
}

export type ReceiverDecodeEvidence = 'decode-progress' | 'decode-unknown' | 'decode-idle' | 'decode-stalled' | 'input-no-frame';
export type ReceiverDecodeRecoveryAction = 'reset' | 'observe' | 'request-keyframe' | 'escalate';

export interface ReceiverDecodeStallPolicyRow {
  readonly id: string;
  readonly evidence: ReceiverDecodeEvidence;
  readonly alreadyEscalated: boolean | null;
  readonly minStalledTicks: number;
  readonly minStallDurationMs: number;
  readonly action: ReceiverDecodeRecoveryAction;
  readonly mediaStalled: boolean;
}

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
  readonly armed: boolean;
  readonly trackEnded: boolean;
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

function runStatsRecoveryPlan(
  table: readonly ReceiverDecodeStallPolicyRow[],
  input: ReceiverStatsTickInput,
): ReceiverStatsTickOutput {
  return evalNetworkWasm<{
    table: readonly ReceiverDecodeStallPolicyRow[];
    input: ReceiverStatsTickInput;
  }, ReceiverStatsTickOutput>('receiver_stats_recovery_plan', { table, input });
}

export const RECEIVER_STATS_RECOVERY_CHIPS: CompositeChip<
  readonly ReceiverDecodeStallPolicyRow[],
  ReceiverStatsTickInput,
  ReceiverStatsTickOutput
> = createWasmCompositeChip('receiver_stats_recovery_plan', runStatsRecoveryPlan);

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

function specToTransitionRow(spec: ReceiverPeerLifecycleSpecRow): ReceiverPeerLifecycleRow {
  return {
    from: spec.from,
    on: spec.op,
    guardHealth: spec.guard,
    to: spec.to,
    actions: spec.actions,
  };
}

export const RECEIVER_PEER_LIFECYCLE_TRANSITIONS: readonly ReceiverPeerLifecycleRow[] = Object.freeze(
  Array.from(RECEIVER_PEER_LIFECYCLE_SPEC, specToTransitionRow),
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

export function resolveReceiverPeerHealth(
  peer: { readonly connectionState?: string | null; readonly iceConnectionState?: string | null },
  table: readonly ReceiverPeerHealthRow[] = RECEIVER_PEER_HEALTH_TABLE,
): ReceiverPeerHealth {
  const useV3 = table === RECEIVER_PEER_HEALTH_TABLE;
  const v3Health = (useV3 && evalV3ChipCold<Record<string, unknown>, { health: ReceiverPeerHealth }>('rw_semantics_misc_eval', {
    op: 'receiver-peer-health',
    connectionState: peer.connectionState ?? null,
    iceConnectionState: peer.iceConnectionState ?? null,
  }).health) || null;
  return v3Health ?? evalNetworkWasm<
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
  }).health;
}

function normalizeTransitionForWasm(row: ReceiverPeerLifecycleRow) {
  return {
    from: ((typeof row.from === 'string') && [row.from]) || (row.from as readonly ReceiverPeerLifecycleState[]),
    on: ((typeof row.on === 'string') && [row.on]) || (row.on as readonly ReceiverPeerLifecycleTrigger[]),
    guard: row.guardHealth,
    to: row.to,
    actions: row.actions,
  };
}

function runPeerLifecyclePlan(
  policy: ReceiverPeerLifecyclePolicy,
  input: ReceiverPeerLifecycleInput,
): ReceiverPeerLifecycleOutput {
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
    transitions: Array.from(policy.transitions, normalizeTransitionForWasm),
    input,
  });
}

export const RECEIVER_PEER_LIFECYCLE_CHIPS: CompositeChip<
  ReceiverPeerLifecyclePolicy,
  ReceiverPeerLifecycleInput,
  ReceiverPeerLifecycleOutput
> = createWasmCompositeChip('receiver_peer_lifecycle_plan', runPeerLifecyclePlan);

export { RECEIVER_ENGINE_ONTOLOGY_OBJECTS, RECEIVER_DECODE_STALL_POLICY_TABLE, RECEIVER_PEER_HEALTH_TABLE, RECEIVER_PEER_LIFECYCLE_SPEC };
