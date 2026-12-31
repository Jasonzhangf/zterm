// @policy-pep: Generic TypeScript adapter for Rust appsdk-table-engine WASM runtime.
import { wasm } from './table-binding.generated.js';

interface Facts {
  state(index: number): boolean;
  event(index: number): boolean;
  guard(index: number): boolean;
  operation(index: number, requested: number): boolean;
}
interface Binding extends WebAssembly.Exports {
  select_rule(count: number, ordered: boolean): number;
  enabled(count: number, requested: number): number;
}

// Keep the hot path synchronous in WebViews and the Node updater. Nested
// evaluations restore the caller's fact providers even if a guard throws.
let active: Facts;
let binding: Binding | undefined;
let wasmModule: WebAssembly.Module | undefined;
let wasmInstantiationCount = 0;

export function getTableEngineWasmInstantiationCount(): number {
  return wasmInstantiationCount;
}

function ensureBinding(): Binding {
  wasmModule ??= new WebAssembly.Module(
    Uint8Array.from(atob(wasm), c => c.charCodeAt(0)),
  );
  const created = (): Binding => {
    wasmInstantiationCount += 1;
    return new WebAssembly.Instance(wasmModule!, {
      facts: {
        state: (i: number) => active.state(i),
        event: (i: number) => active.event(i),
        guard: (i: number) => active.guard(i),
        operation: (i: number, j: number) => active.operation(i, j),
      },
    }).exports as Binding;
  };
  binding ??= created();
  return binding;
}

function resetBindingOnTrap(error: unknown): void {
  const isTrap = error instanceof WebAssembly.RuntimeError;
  binding = isTrap ? undefined : binding;
}

function withFacts<T>(facts: Facts, run: (engine: Binding) => T): T {
  const previous = active;
  active = facts;
  try {
    return run(ensureBinding());
  } catch (error) {
    resetBindingOnTrap(error);
    throw error;
  } finally {
    active = previous;
  }
}

function raiseError(message: string): never {
  throw new Error(message);
}

function checked(result: number): number {
  return result === -2 ? raiseError('TABLE_RULE_AMBIGUOUS') : result;
}

export function lookupRow<R>(
  rows: readonly R[], predicate: (row: R) => boolean, mode: 'unique' | 'ordered' = 'unique',
): R | undefined {
  const index = withFacts({
    state: () => true, event: () => true, operation: () => false,
    guard: i => predicate(rows[i]),
  }, engine => engine.select_rule(rows.length, mode === 'ordered'));
  return index === -1 ? undefined : rows[checked(index)];
}

export function decideRow<R>(
  rows: readonly R[], predicate: (row: R) => boolean, mode: 'unique' | 'ordered' = 'unique',
): R {
  const row = lookupRow(rows, predicate, mode);
  return row === undefined ? raiseError('TABLE_NO_MATCH') : row;
}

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
  /** Pure predicate called by AppSDK after matching state and event. */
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
  return from === '*'
    ? true
    : Array.isArray(from)
      ? (from as readonly TState[]).includes(currentState)
      : from === currentState;
}

function matchesOn<TEventType extends string>(
  on: TEventType | readonly TEventType[],
  eventType: TEventType,
): boolean {
  return Array.isArray(on)
    ? (on as readonly TEventType[]).includes(eventType)
    : on === eventType;
}

function applyMatchedRow<
  TState extends string,
  TMemory extends { state: TState },
  TEvent extends { type: string },
  TCtx,
  TAction,
>(
  row: FsmTransitionRow<TState, TMemory, TEvent, TCtx, TAction>,
  memory: TMemory,
  event: TEvent,
  ctx: TCtx,
): FsmTableEvalResult<TState, TMemory, TAction> {
  const refused = () => ({
    matched: true,
    memory,
    actions: [] as readonly TAction[],
    refusedReason: typeof row.refuse === 'function' ? row.refuse(memory, event, ctx) : row.refuse,
  });
  const applyTransition = () => {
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
    return { matched: true, memory: nextMemory, actions };
  };
  return row.refuse !== undefined ? refused() : applyTransition();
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
  mode: 'unique' | 'ordered' = 'unique',
): FsmTableEvalResult<TState, TMemory, TAction> {
  const index = withFacts({
    state: i => matchesFrom(table[i].from, memory.state),
    event: i => matchesOn(table[i].on, event.type),
    guard: i => table[i].guard?.(memory, event, ctx) ?? true,
    operation: () => false,
  }, engine => engine.select_rule(table.length, mode === 'ordered'));
  const row = table[checked(index)];
  return row
    ? applyMatchedRow(row, memory, event, ctx)
    : {
        matched: false,
        memory,
        actions: [],
        refusedReason: defaultRefuseReason
          ? defaultRefuseReason(memory, event)
          : 'event ' + event.type + ' refused in state ' + memory.state,
      };
}

function projectEnabledOpRow<
  TState extends string,
  TMemory extends { state: TState },
  TOp extends string,
  TCtx,
>(
  row: FsmEnabledOpRow<TState, TMemory, TOp, TCtx>,
  enabled: boolean,
  memory: TMemory,
  ctx: TCtx,
): FsmTableEnabledOp<TOp> {
  const disabledResult = (): FsmTableEnabledOp<TOp> => ({
    op: row.op,
    enabled: false,
    reason: typeof row.disabledReason === 'function'
      ? row.disabledReason(memory, ctx)
      : row.disabledReason,
  });
  return enabled ? { op: row.op, enabled: true } : disabledResult();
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
  const permissions = withFacts({
    operation: (i, j) => table[i].op === table[j].op,
    state: i => matchesFrom(table[i].allowedStates, memory.state),
    guard: i => table[i].guard?.(memory, ctx) ?? true,
    event: () => true,
  }, engine => table.map((_, i) => checked(engine.enabled(table.length, i))));
  return table.map((row, i) => projectEnabledOpRow(row, permissions[i] === 1, memory, ctx));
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
  return Boolean(ops && ops.some((entry) => entry.op === op && entry.enabled));
}
