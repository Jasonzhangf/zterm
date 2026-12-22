// @policy-table
export type ChipEffect = 'Pure' | 'Read' | 'Write' | 'External';

export interface ChipNode<C, I = unknown, O = unknown> {
  readonly name: string;
  readonly input: string;
  readonly output: string;
  readonly effect: ChipEffect;
  readonly step: (context: C, input: I) => O;
}

export interface AsyncChipNode<C, I = unknown, O = unknown> {
  readonly name: string;
  readonly input: string;
  readonly output: string;
  readonly effect: ChipEffect;
  readonly step: (context: C, input: I) => O | Promise<O>;
}

export interface ChipExecutionStep {
  readonly order: number;
  readonly chip: string;
  readonly input: string;
  readonly output: string;
  readonly effect: ChipEffect;
}

export interface ChipGraphView {
  readonly id: string;
  readonly entry: string;
  readonly exit: string;
  readonly nodes: readonly string[];
  readonly edges: ReadonlyArray<{ readonly from: string; readonly to: string; readonly port: string }>;
}

export interface ChipInspection {
  readonly graph: ChipGraphView;
  readonly execution: readonly ChipExecutionStep[];
}

export interface CompositeChip<C, I, O> {
  run(context: C, input: I): O;
  inspect(): ChipInspection;
}

export interface AsyncCompositeChip<C, I, O> {
  run(context: C, input: I): Promise<O>;
  inspect(): ChipInspection;
}

interface CompiledTopology<N extends { readonly name: string; readonly input: string; readonly output: string; readonly effect: ChipEffect }> {
  readonly ordered: readonly N[];
  readonly inspection: ChipInspection;
}

function compileChipTopology<
  N extends { readonly name: string; readonly input: string; readonly output: string; readonly effect: ChipEffect },
>(id: string, inputPort: string, outputPort: string, chips: readonly N[]): CompiledTopology<N> {
const graphId = id.trim();
const entry = inputPort.trim();
const exit = outputPort.trim();
return (!graphId) ? (() => {
    throw new Error('CHIP_EMPTY_GRAPH_ID');
  })() : (!entry || !exit) ? (() => {
    throw new Error(`CHIP_EMPTY_PORT:${graphId}`);
  })() : (entry === exit) ? (() => {
    throw new Error(`CHIP_DEGENERATE_BOUNDARY:${graphId}`);
  })() : (chips.length === 0) ? (() => {
    throw new Error(`CHIP_EMPTY_CIRCUIT:${graphId}`);
  })() : (() => {
const byName = new Map<string, N>();
const byInput = new Map<string, N>();
const byOutput = new Map<string, N>();
for (const chip of chips) {
    const name = chip.name.trim();
    const inp = chip.input.trim();
    const out = chip.output.trim();
    ((!name || !inp || !out) ? (() => {
      throw new Error(`CHIP_EMPTY_PORT:${graphId}`);
    })() : undefined);
    ((inp === out) ? (() => {
      throw new Error(`CHIP_SELF_LOOP:${graphId}:${name}`);
    })() : undefined);
    ((byName.has(name)) ? (() => {
      throw new Error(`CHIP_DUPLICATE_NAME:${graphId}:${name}`);
    })() : undefined);
    ((byInput.has(inp)) ? (() => {
      throw new Error(`CHIP_AMBIGUOUS_INPUT_PORT:${graphId}:${inp}`);
    })() : undefined);
    ((byOutput.has(out)) ? (() => {
      throw new Error(`CHIP_DUPLICATE_OUTPUT_PORT:${graphId}:${out}`);
    })() : undefined);
    byName.set(name, chip);
    byInput.set(inp, chip);
    byOutput.set(out, chip);
  }
return (!byInput.has(entry)) ? (() => {
    throw new Error(`CHIP_MISSING_INPUT_PORT:${graphId}:${entry}`);
  })() : (!byOutput.has(exit)) ? (() => {
    throw new Error(`CHIP_MISSING_OUTPUT_PORT:${graphId}:${exit}`);
  })() : (() => {
const ordered: N[] = [];
const edges: Array<{ readonly from: string; readonly to: string; readonly port: string }> = [];
const visited = new Set<string>();
let cursor = entry;
while (cursor !== exit) {
    const next = byInput.get(cursor);
    ((!next) ? (() => {
      throw new Error(`CHIP_BROKEN_WIRE:${graphId}:${cursor}`);
    })() : undefined);
    ((visited.has(next.name)) ? (() => {
      throw new Error(`CHIP_CYCLE_DETECTED:${graphId}:${next.name}`);
    })() : undefined);
    visited.add(next.name);
    ((ordered.length > 0) ? (() => {
      const prev = ordered[ordered.length - 1]!;
      edges.push(Object.freeze({ from: prev.name, to: next.name, port: cursor }));
    })() : undefined);
    ordered.push(next);
    cursor = next.output.trim();
  }
return (ordered.length !== chips.length) ? (() => {
    throw new Error(`CHIP_DISCONNECTED_TOPOLOGY:${graphId}`);
  })() : (() => {
const execution: ChipExecutionStep[] = ordered.map((c, idx) =>
    Object.freeze({
      order: idx,
      chip: c.name,
      input: c.input,
      output: c.output,
      effect: c.effect,
    }),
  );
const inspection: ChipInspection = Object.freeze({
    graph: Object.freeze({
      id: graphId,
      entry,
      exit,
      nodes: Object.freeze(ordered.map((c) => c.name)),
      edges: Object.freeze(edges),
    }),
    execution: Object.freeze(execution),
  });
return { ordered: Object.freeze(ordered), inspection };
})();
})();
})();
}

export function chip<C, I, O>(
  name: string,
  input: string,
  output: string,
  effect: ChipEffect,
  step: (context: C, input: I) => O,
): ChipNode<C, I, O> {
  return Object.freeze({ name, input, output, effect, step });
}

export function asyncChip<C, I, O>(
  name: string,
  input: string,
  output: string,
  effect: ChipEffect,
  step: (context: C, input: I) => O | Promise<O>,
): AsyncChipNode<C, I, O> {
  return Object.freeze({ name, input, output, effect, step });
}

/**
 * Public call signatures of {@link bindTypedChips}: one overload per fixed chain
 * length, so adjacent chip ports are type-checked at compile time.
 */
export interface BindTypedChips {
  <C, I, M1, O>(
    id: string,
    inputPort: string,
    outputPort: string,
    chips: readonly [ChipNode<C, I, M1>, ChipNode<C, M1, O>],
  ): CompositeChip<C, I, O>;
  <C, I, M1, M2, O>(
    id: string,
    inputPort: string,
    outputPort: string,
    chips: readonly [
      ChipNode<C, I, M1>,
      ChipNode<C, M1, M2>,
      ChipNode<C, M2, O>,
    ],
  ): CompositeChip<C, I, O>;
  <C, I, M1, M2, M3, O>(
    id: string,
    inputPort: string,
    outputPort: string,
    chips: readonly [
      ChipNode<C, I, M1>,
      ChipNode<C, M1, M2>,
      ChipNode<C, M2, M3>,
      ChipNode<C, M3, O>,
    ],
  ): CompositeChip<C, I, O>;
  <C, I, M1, M2, M3, M4, O>(
    id: string,
    inputPort: string,
    outputPort: string,
    chips: readonly [
      ChipNode<C, I, M1>,
      ChipNode<C, M1, M2>,
      ChipNode<C, M2, M3>,
      ChipNode<C, M3, M4>,
      ChipNode<C, M4, O>,
    ],
  ): CompositeChip<C, I, O>;
}

function compileSyncTypedChips<C, I, O>(
  id: string,
  inputPort: string,
  outputPort: string,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  chips: ReadonlyArray<ChipNode<C, any, any>>,
): CompositeChip<C, I, O> {
  const { ordered, inspection } = compileChipTopology(id, inputPort, outputPort, chips);
  return Object.freeze({
    run(context: C, input: I): O {
      let state: unknown = input;
      for (const node of ordered) {
        state = node.step(context, state);
      }
      return state as O;
    },
    inspect(): ChipInspection {
      return inspection;
    },
  });
}

export const bindTypedChips: BindTypedChips = compileSyncTypedChips;

export function bindAsyncTypedChips<C, I, M1, O>(
  id: string,
  inputPort: string,
  outputPort: string,
  chips: readonly [AsyncChipNode<C, I, M1>, AsyncChipNode<C, M1, O>],
): AsyncCompositeChip<C, I, O>;
export function bindAsyncTypedChips<C, I, M1, M2, O>(
  id: string,
  inputPort: string,
  outputPort: string,
  chips: readonly [
    AsyncChipNode<C, I, M1>,
    AsyncChipNode<C, M1, M2>,
    AsyncChipNode<C, M2, O>,
  ],
): AsyncCompositeChip<C, I, O>;
export function bindAsyncTypedChips<C, I, M1, M2, M3, O>(
  id: string,
  inputPort: string,
  outputPort: string,
  chips: readonly [
    AsyncChipNode<C, I, M1>,
    AsyncChipNode<C, M1, M2>,
    AsyncChipNode<C, M2, M3>,
    AsyncChipNode<C, M3, O>,
  ],
): AsyncCompositeChip<C, I, O>;
export function bindAsyncTypedChips<C, I, M1, M2, M3, M4, O>(
  id: string,
  inputPort: string,
  outputPort: string,
  chips: readonly [
    AsyncChipNode<C, I, M1>,
    AsyncChipNode<C, M1, M2>,
    AsyncChipNode<C, M2, M3>,
    AsyncChipNode<C, M3, M4>,
    AsyncChipNode<C, M4, O>,
  ],
): AsyncCompositeChip<C, I, O>;
export function bindAsyncTypedChips<C, I, O>(
  id: string,
  inputPort: string,
  outputPort: string,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  chips: ReadonlyArray<AsyncChipNode<C, any, any>>,
): AsyncCompositeChip<C, I, O> {
  const { ordered, inspection } = compileChipTopology(id, inputPort, outputPort, chips);
  return Object.freeze({
    async run(context: C, input: I): Promise<O> {
      let state: unknown = input;
      for (const node of ordered) {
        state = await node.step(context, state);
      }
      return state as O;
    },
    inspect(): ChipInspection {
      return inspection;
    },
  });
}
