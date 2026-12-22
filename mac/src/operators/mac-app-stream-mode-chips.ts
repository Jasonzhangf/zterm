import { evalNetworkWasm } from '@zterm/shared';

export interface MacAppStreamEnabledOpRow {
  op: string;
  allowedStates: '*' | readonly string[];
  disabledReason?: string;
}

export interface MacAppStreamEnabledOp {
  op: string;
  enabled: boolean;
  reason?: string;
}

export function runMacAppStreamModeEnabledOpsChip(
  table: readonly MacAppStreamEnabledOpRow[],
  state: { mode: string },
): MacAppStreamEnabledOp[] {
  return evalNetworkWasm<
    { table: readonly MacAppStreamEnabledOpRow[]; input: { state: { mode: string } } },
    MacAppStreamEnabledOp[]
  >('mac_app_stream_mode_enabled_ops', { table, input: { state } });
}

export function runMacAppStreamModeTransitionChip<S extends { mode: string }, A>(
  state: S,
  action: A,
): { matched: boolean; next: S } {
  return evalNetworkWasm<
    { input: { state: S; action: A } },
    { matched: boolean; next: S }
  >('mac_app_stream_mode_transition', { input: { state, action } });
}
