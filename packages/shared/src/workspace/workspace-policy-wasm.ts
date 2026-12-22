import { evalNetworkWasm } from '@zterm/shared';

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
