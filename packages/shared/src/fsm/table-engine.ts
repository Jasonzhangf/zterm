// @policy-table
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
function withFacts<T>(facts: Facts, run: (engine: Binding) => T): T {
  const previous = active;
  active = facts;
  try {
    ((!binding) ? (() => {
      wasmModule ??= new WebAssembly.Module(
        Uint8Array.from(atob(wasm), c => c.charCodeAt(0)),
      );
      wasmInstantiationCount += 1;
      binding = new WebAssembly.Instance(wasmModule, {
        facts: {
          state: (i: number) => active.state(i),
          event: (i: number) => active.event(i),
          guard: (i: number) => active.guard(i),
          operation: (i: number, j: number) => active.operation(i, j),
        },
      }).exports as Binding;
    })() : undefined);
    return run(binding);
  } catch (error) {
    ((error instanceof WebAssembly.RuntimeError) ? (() => {
      binding = undefined;
    })() : undefined);
    throw error;
  } finally {
    active = previous;
  }
}

function checked(result: number): number {
return (result === -2) ? (() => { throw new Error('TABLE_RULE_AMBIGUOUS'); })() : (() => {
return result;
})();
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

export interface FsmEnabledOp<TOp extends string = string> {
  op: TOp;
  enabled: boolean;
  reason?: string;
}

export function isFsmOpEnabled<TOp extends string>(
  ops: readonly FsmEnabledOp<TOp>[] | undefined | null,
  op: TOp,
): boolean {
return (!ops) ? (() => { return false; })() : (() => {
return ops.some((entry) => entry.op === op && entry.enabled);
})();
}
