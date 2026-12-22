// @policy-table
/**
 * `L1` recovery-gate circuits evaluated by `zterm-network` pure Rust circuits.
 *
 * - `shared.reconnect_gate.chips`        guard -> backoff
 * - `shared.keyframe_recovery.chips`     guard -> backoff -> command decision
 *
 * The guarded transition specs, backoff rows and command rows are cold data
 * sent to the zero-import WASM module; the public plan changes when a row is
 * overridden. The legacy function-valued `transitions` stay exported as typed
 * cold-slot data only; policy evaluation lives in the Rust/WASM circuit.
 */
import { createWasmCompositeChip, type CompositeChip } from '../fsm/chips';
import type { FsmTableEvalResult, FsmTransitionRow } from '../fsm/table-engine';
import { evalNetworkWasm } from '../remote-window/zterm-network-wasm';

export interface ReconnectGateBackoffRowSpec<TAction extends string = string> {
  /** First attempt number (inclusive) this row covers. */
  readonly minAttempt: number;
  /** Last attempt number (inclusive); `undefined` means unbounded. */
  readonly maxAttempt: number | undefined;
  readonly action: TAction;
  readonly baseDelayMs: number;
  readonly multiplier: number;
  readonly maxDelayMs: number;
}

export interface RecoveryGateGuardInput<
  TMemory extends { state: string },
  TEvent extends { type: string },
  TCtx = undefined,
> {
  readonly memory: TMemory;
  readonly event: TEvent;
  readonly ctx: TCtx;
}

// ---------------------------------------------------------------------------
// 1. Reconnect gate
// ---------------------------------------------------------------------------

export type ReconnectGateState = 'connected' | 'reconnecting';
export type ReconnectGateAction = 'retry' | 'give-up';

export interface ReconnectGateMemory {
  readonly state: ReconnectGateState;
  readonly attempt: number;
}

export interface ReconnectGateEvent {
  readonly type: 'transport-lost' | 'reconnect-failed' | 'transport-restored';
}

export type ReconnectGateRow = FsmTransitionRow<
  ReconnectGateState,
  ReconnectGateMemory,
  ReconnectGateEvent
>;
export type ReconnectGateBackoffRow = ReconnectGateBackoffRowSpec<ReconnectGateAction>;
export type ReconnectGateRequest = RecoveryGateGuardInput<ReconnectGateMemory, ReconnectGateEvent>;
export type ReconnectGateEvaluation = FsmTableEvalResult<ReconnectGateState, ReconnectGateMemory>;

export interface ReconnectGatePlan {
  readonly matched: boolean;
  readonly refusedReason: string | undefined;
  readonly memory: ReconnectGateMemory;
  readonly action: ReconnectGateAction;
  readonly delayMs: number;
}

export interface ReconnectGateTransitionSpecRow {
  readonly from: readonly ReconnectGateState[];
  readonly on: readonly ReconnectGateEvent['type'][];
  readonly to?: ReconnectGateState;
  readonly reduce?: 'reset' | 'increment';
  readonly refuse?: string;
}

// Serialized cold transition specs consumed by the Rust circuit.
export const RECONNECT_GATE_TRANSITION_SPECS: readonly ReconnectGateTransitionSpecRow[] = [
  { from: ['connected'], on: ['transport-lost'], to: 'reconnecting', reduce: 'reset' },
  { from: ['reconnecting'], on: ['reconnect-failed'], to: 'reconnecting', reduce: 'increment' },
  { from: ['reconnecting'], on: ['transport-restored'], to: 'connected', reduce: 'reset' },
  { from: ['connected'], on: ['reconnect-failed', 'transport-restored'], refuse: 'no reconnect in progress' },
  { from: ['reconnecting'], on: ['transport-lost'], refuse: 'reconnect already in progress' },
];

// Cold FSM transition table evaluated by l0.fsm_guard_transition (guards and refusals are rows).
export const RECONNECT_GATE_TRANSITIONS: readonly ReconnectGateRow[] = [
  {
    from: 'connected',
    on: 'transport-lost',
    to: 'reconnecting',
    reduce: () => ({ state: 'reconnecting', attempt: 0 }),
  },
  {
    from: 'reconnecting',
    on: 'reconnect-failed',
    to: 'reconnecting',
    reduce: (memory) => ({ state: 'reconnecting', attempt: memory.attempt + 1 }),
  },
  {
    from: 'reconnecting',
    on: 'transport-restored',
    to: 'connected',
    reduce: () => ({ state: 'connected', attempt: 0 }),
  },
  {
    from: 'connected',
    on: ['reconnect-failed', 'transport-restored'],
    refuse: 'no reconnect in progress',
  },
  {
    from: 'reconnecting',
    on: 'transport-lost',
    refuse: 'reconnect already in progress',
  },
];

// @table:decisions module=recovery_gate_chips object=ReconnectGateBackoff
export const RECONNECT_GATE_BACKOFF: readonly ReconnectGateBackoffRow[] = Object.freeze([
  { minAttempt: 0, maxAttempt: 5, action: 'retry', baseDelayMs: 500, multiplier: 2, maxDelayMs: 15_000 },
  { minAttempt: 6, maxAttempt: undefined, action: 'give-up', baseDelayMs: 0, multiplier: 1, maxDelayMs: 0 },
]);

export interface ReconnectGateColdSlot {
  readonly transitions: readonly ReconnectGateRow[];
  readonly transitionSpecs?: readonly ReconnectGateTransitionSpecRow[];
  readonly backoff: readonly ReconnectGateBackoffRow[];
}

export const RECONNECT_GATE_DEFAULT_COLD_SLOT: ReconnectGateColdSlot = Object.freeze({
  transitions: RECONNECT_GATE_TRANSITIONS,
  transitionSpecs: RECONNECT_GATE_TRANSITION_SPECS,
  backoff: RECONNECT_GATE_BACKOFF,
});

interface ReconnectGateOutcomeWire {
  readonly matched: boolean;
  readonly refusedReason: string | null;
  readonly memory: ReconnectGateMemory;
  readonly action: ReconnectGateAction;
  readonly delayMs: number;
}

export const RECONNECT_GATE_CHIPS: CompositeChip<
  ReconnectGateColdSlot,
  ReconnectGateRequest,
  ReconnectGatePlan
> = createWasmCompositeChip(
  'reconnect_gate_plan',
  (slot, input): ReconnectGatePlan => {
    const outcome = evalNetworkWasm<{
      transitionSpecs: readonly ReconnectGateTransitionSpecRow[];
      backoff: readonly ReconnectGateBackoffRow[];
      input: ReconnectGateRequest;
    }, ReconnectGateOutcomeWire>('reconnect_gate_plan', {
      transitionSpecs: slot.transitionSpecs ?? RECONNECT_GATE_TRANSITION_SPECS,
      backoff: slot.backoff,
      input,
    });
    return {
      matched: outcome.matched,
      refusedReason: outcome.refusedReason ?? undefined,
      memory: outcome.memory,
      action: outcome.action,
      delayMs: outcome.delayMs,
    };
  },
);

// ---------------------------------------------------------------------------
// 2. Keyframe recovery
// ---------------------------------------------------------------------------

export type KeyframeRecoveryState = 'streaming' | 'awaiting-keyframe';
export type KeyframeRecoveryAction = 'retry' | 'give-up';
export type KeyframeRecoveryCommand = 'none' | 'request-keyframe' | 'reconnect-stream';

export interface KeyframeRecoveryMemory {
  readonly state: KeyframeRecoveryState;
  readonly attempt: number;
}

export interface KeyframeRecoveryEvent {
  readonly type: 'frame-gap' | 'recovery-timeout' | 'keyframe-received';
}

export type KeyframeRecoveryRow = FsmTransitionRow<
  KeyframeRecoveryState,
  KeyframeRecoveryMemory,
  KeyframeRecoveryEvent
>;
export type KeyframeRecoveryBackoffRow = ReconnectGateBackoffRowSpec<KeyframeRecoveryAction>;
export type KeyframeRecoveryRequest = RecoveryGateGuardInput<KeyframeRecoveryMemory, KeyframeRecoveryEvent>;
export type KeyframeRecoveryEvaluation = FsmTableEvalResult<
  KeyframeRecoveryState,
  KeyframeRecoveryMemory
>;

export interface KeyframeRecoveryFolded {
  readonly memory: KeyframeRecoveryMemory;
  readonly refusedReason: string | undefined;
  readonly action: KeyframeRecoveryAction;
  readonly delayMs: number;
}

export interface KeyframeRecoveryCommandRow {
  readonly state: KeyframeRecoveryState | undefined;
  readonly action: KeyframeRecoveryAction;
  readonly command: KeyframeRecoveryCommand;
}

export interface KeyframeRecoveryPlan {
  readonly memory: KeyframeRecoveryMemory;
  readonly refusedReason: string | undefined;
  readonly command: KeyframeRecoveryCommand;
  readonly delayMs: number;
}

export interface KeyframeRecoveryTransitionSpecRow {
  readonly from: readonly KeyframeRecoveryState[];
  readonly on: readonly KeyframeRecoveryEvent['type'][];
  readonly to?: KeyframeRecoveryState;
  readonly reduce?: 'reset' | 'increment';
  readonly refuse?: string;
}

// Serialized cold transition specs consumed by the Rust circuit.
export const KEYFRAME_RECOVERY_TRANSITION_SPECS: readonly KeyframeRecoveryTransitionSpecRow[] = [
  { from: ['streaming'], on: ['frame-gap'], to: 'awaiting-keyframe', reduce: 'reset' },
  { from: ['awaiting-keyframe'], on: ['recovery-timeout'], to: 'awaiting-keyframe', reduce: 'increment' },
  { from: ['awaiting-keyframe'], on: ['keyframe-received'], to: 'streaming', reduce: 'reset' },
  { from: ['streaming'], on: ['recovery-timeout', 'keyframe-received'], refuse: 'no keyframe recovery in progress' },
  { from: ['awaiting-keyframe'], on: ['frame-gap'], refuse: 'keyframe recovery already in progress' },
];

// Cold FSM transition table evaluated by l0.fsm_guard_transition (guards and refusals are rows).
export const KEYFRAME_RECOVERY_TRANSITIONS: readonly KeyframeRecoveryRow[] = [
  {
    from: 'streaming',
    on: 'frame-gap',
    to: 'awaiting-keyframe',
    reduce: () => ({ state: 'awaiting-keyframe', attempt: 0 }),
  },
  {
    from: 'awaiting-keyframe',
    on: 'recovery-timeout',
    to: 'awaiting-keyframe',
    reduce: (memory) => ({ state: 'awaiting-keyframe', attempt: memory.attempt + 1 }),
  },
  {
    from: 'awaiting-keyframe',
    on: 'keyframe-received',
    to: 'streaming',
    reduce: () => ({ state: 'streaming', attempt: 0 }),
  },
  {
    from: 'streaming',
    on: ['recovery-timeout', 'keyframe-received'],
    refuse: 'no keyframe recovery in progress',
  },
  {
    from: 'awaiting-keyframe',
    on: 'frame-gap',
    refuse: 'keyframe recovery already in progress',
  },
];

// @table:decisions module=recovery_gate_chips object=KeyframeRecoveryBackoff
export const KEYFRAME_RECOVERY_BACKOFF: readonly KeyframeRecoveryBackoffRow[] = Object.freeze([
  { minAttempt: 0, maxAttempt: 2, action: 'retry', baseDelayMs: 250, multiplier: 2, maxDelayMs: 2_000 },
  { minAttempt: 3, maxAttempt: undefined, action: 'give-up', baseDelayMs: 0, multiplier: 1, maxDelayMs: 0 },
]);

// @table:decisions module=recovery_gate_chips object=KeyframeRecoveryCommand
export const KEYFRAME_RECOVERY_COMMANDS: readonly KeyframeRecoveryCommandRow[] = Object.freeze([
  { state: undefined, action: 'give-up', command: 'reconnect-stream' },
  { state: 'awaiting-keyframe', action: 'retry', command: 'request-keyframe' },
  { state: 'streaming', action: 'retry', command: 'none' },
]);

export interface KeyframeRecoveryColdSlot {
  readonly transitions: readonly KeyframeRecoveryRow[];
  readonly transitionSpecs?: readonly KeyframeRecoveryTransitionSpecRow[];
  readonly backoff: readonly KeyframeRecoveryBackoffRow[];
  readonly commands: readonly KeyframeRecoveryCommandRow[];
}

export const KEYFRAME_RECOVERY_DEFAULT_COLD_SLOT: KeyframeRecoveryColdSlot = Object.freeze({
  transitions: KEYFRAME_RECOVERY_TRANSITIONS,
  transitionSpecs: KEYFRAME_RECOVERY_TRANSITION_SPECS,
  backoff: KEYFRAME_RECOVERY_BACKOFF,
  commands: KEYFRAME_RECOVERY_COMMANDS,
});

interface KeyframeRecoveryOutcomeWire {
  readonly memory: KeyframeRecoveryMemory;
  readonly refusedReason: string | null;
  readonly command: KeyframeRecoveryCommand;
  readonly delayMs: number;
}

export const KEYFRAME_RECOVERY_CHIPS: CompositeChip<
  KeyframeRecoveryColdSlot,
  KeyframeRecoveryRequest,
  KeyframeRecoveryPlan
> = createWasmCompositeChip(
  'keyframe_recovery_plan',
  (slot, input): KeyframeRecoveryPlan => {
    const outcome = evalNetworkWasm<{
      transitionSpecs: readonly KeyframeRecoveryTransitionSpecRow[];
      backoff: readonly KeyframeRecoveryBackoffRow[];
      commands: readonly KeyframeRecoveryCommandRow[];
      input: KeyframeRecoveryRequest;
    }, KeyframeRecoveryOutcomeWire>('keyframe_recovery_plan', {
      transitionSpecs: slot.transitionSpecs ?? KEYFRAME_RECOVERY_TRANSITION_SPECS,
      backoff: slot.backoff,
      commands: slot.commands,
      input,
    });
    return {
      memory: outcome.memory,
      refusedReason: outcome.refusedReason ?? undefined,
      command: outcome.command,
      delayMs: outcome.delayMs,
    };
  },
);
