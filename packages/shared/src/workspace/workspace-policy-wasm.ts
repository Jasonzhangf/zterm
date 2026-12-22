// @policy-table
import { type CompositeChip, type ChipInspection } from '@zterm/runtime-contracts';
import { evalNetworkWasm } from '../remote-window/zterm-network-wasm.js';

export function decideWorkspaceExact<Row>(table: readonly Row[], facts: Record<string, unknown>): Row {
  return evalNetworkWasm<{ table: readonly Row[]; input: Record<string, unknown> }, Row>(
    'android_workspace_decide_exact', { table, input: facts },
  );
}

export function decideWorkspaceOrdered<Row>(table: readonly Row[], facts: Record<string, unknown>): Row {
  return evalNetworkWasm<{ table: readonly Row[]; input: Record<string, unknown> }, Row>(
    'android_workspace_decide_ordered', { table, input: facts },
  );
}

export function decideMacExactStrictNull<Row>(table: readonly Row[], facts: Record<string, unknown>): Row {
  return evalNetworkWasm<{ table: readonly Row[]; input: Record<string, unknown> }, Row>(
    'mac_mac_rule_exact_strict_null', { table, input: facts },
  );
}

export function decideMacRangeRow<Row>(table: readonly Row[], value: number): Row {
  return evalNetworkWasm<{ table: readonly Row[]; input: { value: number } }, Row>(
    'mac_mac_rule_numeric_range', { table, input: { value } },
  );
}

export function decideWorkspaceStateFact<Row>(
  table: readonly Row[],
  state: string,
  flags: Record<string, boolean>,
): Row {
  return evalNetworkWasm<{ table: readonly Row[]; input: { state: string; facts: Record<string, boolean> } }, Row>(
    'android_workspace_state_fact', { table, input: { state, facts: flags } },
  );
}

export function decideWorkspaceStateFactUnique<Row>(
  table: readonly Row[],
  state: string,
  flags: Record<string, boolean>,
): Row {
  return evalNetworkWasm<{ table: readonly Row[]; input: { state: string; facts: Record<string, boolean> } }, Row>(
    'android_workspace_state_fact_unique', { table, input: { state, facts: flags } },
  );
}

export function decideWorkspaceFact<Row>(table: readonly Row[], flags: Record<string, boolean>): Row {
  return evalNetworkWasm<{ table: readonly Row[]; input: Record<string, boolean> }, Row>(
    'android_workspace_decide_fact', { table, input: flags },
  );
}

export function decideWorkspaceRange<Row>(
  table: readonly Row[],
  facts: Record<string, unknown>,
  value: number,
  minField: string,
  maxField: string,
): Row {
  return evalNetworkWasm<{
    table: readonly Row[];
    input: { facts: Record<string, unknown>; value: number; minField: string; maxField: string };
  }, Row>('android_workspace_decide_range', { table, input: { facts, value, minField, maxField } });
}

export function decideWorkspaceStreamMember<Row>(table: readonly Row[], input: Record<string, unknown>): Row {
  return evalNetworkWasm<{ table: readonly Row[]; input: Record<string, unknown> }, Row>(
    'android_workspace_stream_member', { table, input },
  );
}

export function decideWorkspaceFocusTable<Row>(table: readonly Row[], facts: unknown): Row {
  return evalNetworkWasm<{ table: readonly Row[]; input: unknown }, Row>(
    'android_workspace_focus', { table, input: facts },
  );
}

type WasmDecisionTableContext = {
  readonly table?: readonly unknown[];
  readonly rules?: readonly unknown[];
};

function wasmDecisionTableOf(context: unknown): readonly unknown[] {
  const typed = context && typeof context === 'object' ? context as WasmDecisionTableContext : undefined;
  const candidates: readonly unknown[] = [
    Array.isArray(context) ? context as readonly unknown[] : undefined,
    typed?.table,
    typed?.rules,
  ].flatMap((candidate) => Array.isArray(candidate) ? [candidate as readonly unknown[]] : []);
  return (candidates[0] as readonly unknown[] | undefined) ?? [];
}

export function bindWasmDecisionChips<C, I, F extends object, R, O>(
  id: string,
  inputPort: string,
  outputPort: string,
  classify: (context: C, input: I) => F,
  project: (row: R, context: C, facts: F) => O,
): CompositeChip<C, I, O> {
  const classifyName = `${id}.classify`;
  const decideName = `${id}.decide`;
  const midPort = `${id}.classified`;
  const inspection: ChipInspection = Object.freeze({
    graph: Object.freeze({
      id,
      entry: inputPort,
      exit: outputPort,
      nodes: Object.freeze([classifyName, decideName]),
      edges: Object.freeze([Object.freeze({ from: classifyName, to: decideName, port: midPort })]),
    }),
    execution: Object.freeze([
      Object.freeze({ order: 0, chip: classifyName, input: inputPort, output: midPort, effect: 'Pure' as const }),
      Object.freeze({ order: 1, chip: decideName, input: midPort, output: outputPort, effect: 'Pure' as const }),
    ]),
  });
  return Object.freeze({
    run(context: C, input: I): O {
      const facts = classify(context, input);
      const row = decideWorkspaceExact(
        wasmDecisionTableOf(context) as readonly R[],
        facts as Record<string, unknown>,
      );
      return project(row, context, facts);
    },
    inspect(): ChipInspection {
      return inspection;
    },
  });
}
