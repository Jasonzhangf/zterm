import type { ChipInspection, CompositeChip } from '@zterm/runtime-contracts';

export {
  asyncChip,
  bindAsyncTypedChips,
  bindTypedChips,
  chip,
  type AsyncChipNode,
  type AsyncCompositeChip,
  type ChipEffect,
  type ChipExecutionStep,
  type ChipGraphView,
  type ChipInspection,
  type ChipNode,
  type CompositeChip,
} from '@zterm/runtime-contracts';

export function createWasmCompositeChip<C, I, O>(
  id: string,
  run: (context: C, input: I) => O,
): CompositeChip<C, I, O> {
  const inspection: ChipInspection = Object.freeze({
    graph: Object.freeze({
      id,
      entry: 'input',
      exit: 'output',
      nodes: Object.freeze([id]),
      edges: Object.freeze([]),
    }),
    execution: Object.freeze([
      Object.freeze({ order: 0, chip: id, input: 'input', output: 'output', effect: 'Pure' }),
    ]),
  });
  return Object.freeze({
    run,
    inspect(): ChipInspection {
      return inspection;
    },
  });
}
