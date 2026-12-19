/**
 * `L1` recovery-gate circuits composed only from `L0` primitives.
 *
 * - `shared.reconnect_gate.chips`        guard -> backoff
 * - `shared.keyframe_recovery.chips`     guard -> backoff -> command decision
 *
 * Both circuits take every discrete rule from a cold table: change a row of
 * the transition, backoff or command table and the public plan changes.
 */
import { bindTypedChips, chip, type CompositeChip } from '../fsm/chips';
import type { FsmTableEvalResult, FsmTransitionRow } from '../fsm/table-engine';
import {
  l0FsmGuardTransition,
  l0RetryBackoffFold,
  l0TableDecide,
  type L0FsmGuardInput,
  type L0RetryBackoffRow,
} from './l0-primitives';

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
export type ReconnectGateBackoffRow = L0RetryBackoffRow<ReconnectGateAction>;
export type ReconnectGateRequest = L0FsmGuardInput<ReconnectGateMemory, ReconnectGateEvent>;
export type ReconnectGateEvaluation = FsmTableEvalResult<ReconnectGateState, ReconnectGateMemory>;

export interface ReconnectGatePlan {
  readonly matched: boolean;
  readonly refusedReason: string | undefined;
  readonly memory: ReconnectGateMemory;
  readonly action: ReconnectGateAction;
  readonly delayMs: number;
}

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
  readonly backoff: readonly ReconnectGateBackoffRow[];
}

export const RECONNECT_GATE_DEFAULT_COLD_SLOT: ReconnectGateColdSlot = Object.freeze({
  transitions: RECONNECT_GATE_TRANSITIONS,
  backoff: RECONNECT_GATE_BACKOFF,
});

export const RECONNECT_GATE_CHIPS: CompositeChip<
  ReconnectGateColdSlot,
  ReconnectGateRequest,
  ReconnectGatePlan
> = bindTypedChips(
  'shared.reconnect_gate.chips',
  'reconnect_gate_request',
  'reconnect_gate_plan',
  [
    chip<ReconnectGateColdSlot, ReconnectGateRequest, ReconnectGateEvaluation>(
      'l0.fsm_guard_transition',
      'reconnect_gate_request',
      'reconnect_gate_evaluation',
      'Pure',
      (ctx, input) => l0FsmGuardTransition(ctx.transitions, input),
    ),
    chip<ReconnectGateColdSlot, ReconnectGateEvaluation, ReconnectGatePlan>(
      'l0.retry_backoff_fold',
      'reconnect_gate_evaluation',
      'reconnect_gate_plan',
      'Pure',
      (ctx, evaluation) => ({
        matched: evaluation.matched && evaluation.refusedReason === undefined,
        refusedReason: evaluation.refusedReason,
        memory: evaluation.memory,
        ...l0RetryBackoffFold(ctx.backoff, { attempt: evaluation.memory.attempt }),
      }),
    ),
  ],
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
export type KeyframeRecoveryBackoffRow = L0RetryBackoffRow<KeyframeRecoveryAction>;
export type KeyframeRecoveryRequest = L0FsmGuardInput<KeyframeRecoveryMemory, KeyframeRecoveryEvent>;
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
  readonly backoff: readonly KeyframeRecoveryBackoffRow[];
  readonly commands: readonly KeyframeRecoveryCommandRow[];
}

export const KEYFRAME_RECOVERY_DEFAULT_COLD_SLOT: KeyframeRecoveryColdSlot = Object.freeze({
  transitions: KEYFRAME_RECOVERY_TRANSITIONS,
  backoff: KEYFRAME_RECOVERY_BACKOFF,
  commands: KEYFRAME_RECOVERY_COMMANDS,
});

export const KEYFRAME_RECOVERY_CHIPS: CompositeChip<
  KeyframeRecoveryColdSlot,
  KeyframeRecoveryRequest,
  KeyframeRecoveryPlan
> = bindTypedChips(
  'shared.keyframe_recovery.chips',
  'keyframe_recovery_request',
  'keyframe_recovery_plan',
  [
    chip<KeyframeRecoveryColdSlot, KeyframeRecoveryRequest, KeyframeRecoveryEvaluation>(
      'l0.fsm_guard_transition',
      'keyframe_recovery_request',
      'keyframe_recovery_evaluation',
      'Pure',
      (ctx, input) => l0FsmGuardTransition(ctx.transitions, input),
    ),
    chip<KeyframeRecoveryColdSlot, KeyframeRecoveryEvaluation, KeyframeRecoveryFolded>(
      'l0.retry_backoff_fold',
      'keyframe_recovery_evaluation',
      'keyframe_recovery_folded',
      'Pure',
      (ctx, evaluation) => ({
        memory: evaluation.memory,
        refusedReason: evaluation.refusedReason,
        ...l0RetryBackoffFold(ctx.backoff, { attempt: evaluation.memory.attempt }),
      }),
    ),
    chip<KeyframeRecoveryColdSlot, KeyframeRecoveryFolded, KeyframeRecoveryPlan>(
      'l0.table_decide',
      'keyframe_recovery_folded',
      'keyframe_recovery_plan',
      'Pure',
      (ctx, folded) => ({
        memory: folded.memory,
        refusedReason: folded.refusedReason,
        delayMs: folded.delayMs,
        command: l0TableDecide(ctx.commands, {
          state: folded.memory.state,
          action: folded.action,
        }).command,
      }),
    ),
  ],
);
