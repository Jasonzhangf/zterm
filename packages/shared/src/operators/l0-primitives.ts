/**
 * Domain-agnostic `L0` chip primitives (zero IO, no domain strings).
 *
 * Each primitive takes its discrete rules as a cold table (`&C`) and the
 * changing facts as hot input, and is evaluated by the one shared
 * `appsdk-table-engine` binding in `../fsm/table-engine`. Changing a table row
 * changes the public result; no primitive owns a private `if/switch` policy.
 *
 * Registered in `config/chip-registry.ts` as:
 * - `l0.table_decide`          cold: `DecisionRowTable`
 * - `l0.fsm_guard_transition`  cold: `FsmTransitionTable`
 * - `l0.retry_backoff_fold`    cold: `RetryBackoffTable`
 */
import {
  decideRow,
  evaluateFsmTable,
  type FsmTableEvalResult,
  type FsmTransitionRow,
} from '../fsm/table-engine.js';

// ---------------------------------------------------------------------------
// l0.table_decide
// ---------------------------------------------------------------------------

/**
 * Select the matching row of a decision table for a set of facts.
 *
 * A row field set to `undefined` is a wildcard for that fact. Only the keys
 * present in `facts` are compared, so data columns (`outcome`, `mode`, limits)
 * never take part in matching.
 */
export function l0TableDecide<R extends object, F extends Partial<R>>(
  rows: readonly R[],
  facts: F,
  mode: 'unique' | 'ordered' = 'unique',
): R {
  const keys = Object.keys(facts) as Array<keyof F & keyof R>;
  return decideRow(
    rows,
    (row) => keys.every((key) => row[key] === undefined || row[key] === facts[key]),
    mode,
  );
}

// ---------------------------------------------------------------------------
// l0.fsm_guard_transition
// ---------------------------------------------------------------------------

export interface L0FsmGuardInput<
  TMemory extends { state: string },
  TEvent extends { type: string },
  TCtx = undefined,
> {
  readonly memory: TMemory;
  readonly event: TEvent;
  readonly ctx: TCtx;
}

/**
 * Guarded FSM transition: evaluate one event against a transition table.
 * A refusal row or an unmatched event returns `matched/refusedReason` and the
 * unchanged memory; no state is written here.
 */
export function l0FsmGuardTransition<
  TState extends string,
  TMemory extends { state: TState },
  TEvent extends { type: string },
  TCtx = undefined,
  TAction = never,
>(
  table: readonly FsmTransitionRow<TState, TMemory, TEvent, TCtx, TAction>[],
  input: L0FsmGuardInput<TMemory, TEvent, TCtx>,
): FsmTableEvalResult<TState, TMemory, TAction> {
  return evaluateFsmTable(table, input.memory, input.event, input.ctx);
}

// ---------------------------------------------------------------------------
// l0.retry_backoff_fold
// ---------------------------------------------------------------------------

export interface L0RetryBackoffRow<TAction extends string = string> {
  /** First attempt number (inclusive) this row covers. */
  readonly minAttempt: number;
  /** Last attempt number (inclusive); `undefined` means unbounded. */
  readonly maxAttempt: number | undefined;
  readonly action: TAction;
  readonly baseDelayMs: number;
  readonly multiplier: number;
  readonly maxDelayMs: number;
}

export interface L0RetryBackoffInput {
  readonly attempt: number;
}

export interface L0RetryBackoffResult<TAction extends string = string> {
  readonly action: TAction;
  readonly delayMs: number;
}

/**
 * Fold an attempt counter into `{ action, delayMs }` with exponential backoff.
 * The band (`action`, base, multiplier, cap) comes from the cold table; only
 * the arithmetic lives here.
 */
export function l0RetryBackoffFold<TAction extends string>(
  rows: readonly L0RetryBackoffRow<TAction>[],
  input: L0RetryBackoffInput,
): L0RetryBackoffResult<TAction> {
  const row = decideRow(
    rows,
    (candidate) =>
      input.attempt >= candidate.minAttempt
      && (candidate.maxAttempt === undefined || input.attempt <= candidate.maxAttempt),
  );
  const raw = row.baseDelayMs * row.multiplier ** (input.attempt - row.minAttempt);
  return { action: row.action, delayMs: Math.round(Math.min(row.maxDelayMs, raw)) };
}
