/**
 * Generic zero-IO declarative FSM table engine for zterm.
 *
 * Every domain object declares:
 * 1. A static `TRANSITION_TABLE: readonly FsmTransitionRow<...>[]`
 * 2. A static `ENABLED_OPS_TABLE: readonly FsmEnabledOpRow<...>[]`
 *
 * This eliminates hand-written procedural `switch/if` drift across backend,
 * shared domain, and UI projection layers.
 */

export interface FsmTableEnabledOp<TOp extends string = string> {
  op: TOp;
  enabled: boolean;
  reason?: string;
}

export interface FsmTransitionRow<
  TState extends string,
  TMemory extends { state: TState },
  TEvent extends { type: string },
  TCtx = undefined,
  TAction = never,
> {
  /** Source state, list of source states, or '*' for any state. */
  readonly from: TState | readonly TState[] | '*';
  /** Event type or list of event types handled by this row. */
  readonly on: TEvent['type'] | readonly TEvent['type'][];
  /** Optional pure guard predicate; first matching row whose guard returns true wins. */
  readonly guard?: (memory: TMemory, event: TEvent, ctx: TCtx) => boolean;
  /** Target state (static or pure derivation). Ignored if `refuse` is set. */
  readonly to?: TState | ((memory: TMemory, event: TEvent, ctx: TCtx) => TState);
  /** Pure memory transform applied when this row fires. */
  readonly reduce?: (memory: TMemory, event: TEvent, ctx: TCtx, nextState: TState) => TMemory;
  /** Optional pure action list emitted for the thin skeleton executor. */
  readonly actions?:
    | readonly TAction[]
    | ((memory: TMemory, event: TEvent, ctx: TCtx, nextState: TState) => readonly TAction[]);
  /** Explicit refusal row: matches and rejects without mutating state. */
  readonly refuse?: string | ((memory: TMemory, event: TEvent, ctx: TCtx) => string);
}

export interface FsmTableEvalResult<
  TState extends string,
  TMemory extends { state: TState },
  TAction = never,
> {
  readonly matched: boolean;
  readonly memory: TMemory;
  readonly actions: readonly TAction[];
  readonly refusedReason?: string;
}

export interface FsmEnabledOpRow<
  TState extends string,
  TMemory extends { state: TState },
  TOp extends string,
  TCtx = undefined,
> {
  readonly op: TOp;
  readonly allowedStates: readonly TState[] | '*';
  readonly guard?: (memory: TMemory, ctx: TCtx) => boolean;
  readonly disabledReason: string | ((memory: TMemory, ctx: TCtx) => string);
}

function matchesFrom<TState extends string>(
  from: TState | readonly TState[] | '*',
  currentState: TState,
): boolean {
  if (from === '*') return true;
  if (Array.isArray(from)) return (from as readonly TState[]).includes(currentState);
  return from === currentState;
}

function matchesOn<TEventType extends string>(
  on: TEventType | readonly TEventType[],
  eventType: TEventType,
): boolean {
  if (Array.isArray(on)) return (on as readonly TEventType[]).includes(eventType);
  return on === eventType;
}

export function evaluateFsmTable<
  TState extends string,
  TMemory extends { state: TState },
  TEvent extends { type: string },
  TCtx = undefined,
  TAction = never,
>(
  table: readonly FsmTransitionRow<TState, TMemory, TEvent, TCtx, TAction>[],
  memory: TMemory,
  event: TEvent,
  ctx: TCtx,
  defaultRefuseReason?: (memory: TMemory, event: TEvent) => string,
): FsmTableEvalResult<TState, TMemory, TAction> {
  for (const row of table) {
    if (!matchesFrom(row.from, memory.state)) continue;
    if (!matchesOn(row.on, event.type)) continue;
    if (row.guard && !row.guard(memory, event, ctx)) continue;

    if (row.refuse !== undefined) {
      const reason = typeof row.refuse === 'function' ? row.refuse(memory, event, ctx) : row.refuse;
      return {
        matched: true,
        memory,
        actions: [],
        refusedReason: reason,
      };
    }

    const nextState: TState = row.to === undefined
      ? memory.state
      : typeof row.to === 'function'
        ? (row.to as (m: TMemory, e: TEvent, c: TCtx) => TState)(memory, event, ctx)
        : row.to;

    const nextMemory = row.reduce
      ? row.reduce(memory, event, ctx, nextState)
      : ({ ...memory, state: nextState } as TMemory);

    const actions = row.actions === undefined
      ? []
      : typeof row.actions === 'function'
        ? row.actions(nextMemory, event, ctx, nextState)
        : row.actions;

    return {
      matched: true,
      memory: nextMemory,
      actions,
    };
  }

  return {
    matched: false,
    memory,
    actions: [],
    refusedReason: defaultRefuseReason
      ? defaultRefuseReason(memory, event)
      : `event ${event.type} refused in state ${memory.state}`,
  };
}

export function evaluateEnabledOpsTable<
  TState extends string,
  TMemory extends { state: TState },
  TOp extends string,
  TCtx = undefined,
>(
  table: readonly FsmEnabledOpRow<TState, TMemory, TOp, TCtx>[],
  memory: TMemory,
  ctx: TCtx,
): FsmTableEnabledOp<TOp>[] {
  return table.map((row) => {
    const stateOk = row.allowedStates === '*' || row.allowedStates.includes(memory.state);
    const guardOk = !row.guard || row.guard(memory, ctx);
    const enabled = stateOk && guardOk;
    if (enabled) {
      return { op: row.op, enabled: true };
    }
    const reason = typeof row.disabledReason === 'function'
      ? row.disabledReason(memory, ctx)
      : row.disabledReason;
    return { op: row.op, enabled: false, reason };
  });
}

export interface FsmEnabledOp<TOp extends string = string> {
  op: TOp;
  enabled: boolean;
  reason?: string;
}

export function isFsmOpEnabled<TOp extends string>(
  ops: readonly FsmEnabledOp<TOp>[] | undefined | null,
  op: TOp,
): boolean {
  if (!ops) return false;
  return ops.some((entry) => entry.op === op && entry.enabled);
}
