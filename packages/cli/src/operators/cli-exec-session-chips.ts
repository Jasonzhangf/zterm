// @policy-table
import { makeV3Chip } from '../../../shared/src/chips/v3-chip-wasm.js';
import { matchPolicyTable, tableExpr as E } from '../../../shared/src/operators/table-match.js';

interface WasmCliClientChip<TTable, THotInput, TOutput> {
  run(table: TTable, input: THotInput): TOutput;
}

const evalCliPolicy = makeV3Chip<Record<string, unknown>, Record<string, unknown>>('cli_policy_eval');

// ---------------------------------------------------------------------------
// CLI Exec Session Selection & Stale Slot Rebind Policy
//   Chip Spec §2.1 Cold Slot = readonly CliExecSessionSelectRow[]
// ---------------------------------------------------------------------------

export type CliExecTargetKind =
  | 'explicit-session'
  | 'bound-slot'
  | 'device-default';

export type CliExecCatalogBucket = 'empty' | 'single' | 'multiple';

export type CliExecMatchBucket = 'unique' | 'multiple' | 'none';

export type CliExecSessionSelectAction =
  | 'use-matched-explicit'
  | 'reject-explicit-ambiguous'
  | 'create-explicit-session'
  | 'use-bound-exact'
  | 'rebind-bound-by-name'
  | 'create-bound-session'
  | 'create-main'
  | 'use-single'
  | 'use-main'
  | 'reject-multiple-ambiguous';

export interface CliExecSessionSelectRow {
  readonly targetKind: CliExecTargetKind;
  readonly explicitMatchBucket: CliExecMatchBucket | undefined;
  readonly hasBoundExactMatch: boolean | undefined;
  readonly boundNameMatchBucket: CliExecMatchBucket | undefined;
  readonly catalogBucket: CliExecCatalogBucket | undefined;
  readonly hasMainSession: boolean | undefined;
  readonly action: CliExecSessionSelectAction;
}

// @table:decisions id=cli_exec_session_chips.cli_exec_session_select_table module=cli_exec_session_chips object=TerminalSession
export const CLI_EXEC_SESSION_SELECT_TABLE: readonly CliExecSessionSelectRow[] =
  Object.freeze([
    { targetKind: 'explicit-session', explicitMatchBucket: 'unique', hasBoundExactMatch: undefined, boundNameMatchBucket: undefined, catalogBucket: undefined, hasMainSession: undefined, action: 'use-matched-explicit' },
    { targetKind: 'explicit-session', explicitMatchBucket: 'multiple', hasBoundExactMatch: undefined, boundNameMatchBucket: undefined, catalogBucket: undefined, hasMainSession: undefined, action: 'reject-explicit-ambiguous' },
    { targetKind: 'explicit-session', explicitMatchBucket: 'none', hasBoundExactMatch: undefined, boundNameMatchBucket: undefined, catalogBucket: undefined, hasMainSession: undefined, action: 'create-explicit-session' },
    { targetKind: 'bound-slot', explicitMatchBucket: undefined, hasBoundExactMatch: true, boundNameMatchBucket: undefined, catalogBucket: undefined, hasMainSession: undefined, action: 'use-bound-exact' },
    { targetKind: 'bound-slot', explicitMatchBucket: undefined, hasBoundExactMatch: false, boundNameMatchBucket: 'unique', catalogBucket: undefined, hasMainSession: undefined, action: 'rebind-bound-by-name' },
    { targetKind: 'bound-slot', explicitMatchBucket: undefined, hasBoundExactMatch: false, boundNameMatchBucket: 'multiple', catalogBucket: undefined, hasMainSession: undefined, action: 'reject-multiple-ambiguous' },
    { targetKind: 'bound-slot', explicitMatchBucket: undefined, hasBoundExactMatch: false, boundNameMatchBucket: 'none', catalogBucket: undefined, hasMainSession: undefined, action: 'create-bound-session' },
    { targetKind: 'device-default', explicitMatchBucket: undefined, hasBoundExactMatch: undefined, boundNameMatchBucket: undefined, catalogBucket: 'empty', hasMainSession: undefined, action: 'create-main' },
    { targetKind: 'device-default', explicitMatchBucket: undefined, hasBoundExactMatch: undefined, boundNameMatchBucket: undefined, catalogBucket: 'single', hasMainSession: undefined, action: 'use-single' },
    { targetKind: 'device-default', explicitMatchBucket: undefined, hasBoundExactMatch: undefined, boundNameMatchBucket: undefined, catalogBucket: 'multiple', hasMainSession: true, action: 'use-main' },
    { targetKind: 'device-default', explicitMatchBucket: undefined, hasBoundExactMatch: undefined, boundNameMatchBucket: undefined, catalogBucket: 'multiple', hasMainSession: false, action: 'reject-multiple-ambiguous' },
  ]);

export interface CliExecSessionSelectHotInput {
  readonly targetKind: CliExecTargetKind;
  readonly explicitMatchCount: number;
  readonly hasBoundExactMatch: boolean;
  readonly boundNameMatchCount: number;
  readonly sessionCount: number;
  readonly hasMainSession: boolean;
}

export interface CliExecSessionSelectOutput {
  readonly action: CliExecSessionSelectAction;
}

function matchBucketExpr(path: string) {
  return E.when(
    E.eq(E.get(path), 1),
    'unique',
    E.when(E.gt(E.get(path), 1), 'multiple', 'none'),
  );
}

function evalExecSessionSelectTable(
  table: readonly CliExecSessionSelectRow[],
  input: CliExecSessionSelectHotInput,
): CliExecSessionSelectOutput {
  return matchPolicyTable<CliExecSessionSelectOutput>({
    table,
    input,
    factExprs: {
      targetKind: E.get('input.targetKind'),
      explicitMatchBucket: matchBucketExpr('input.explicitMatchCount'),
      hasBoundExactMatch: E.get('input.hasBoundExactMatch'),
      boundNameMatchBucket: matchBucketExpr('input.boundNameMatchCount'),
      catalogBucket: E.when(
        E.eq(E.get('input.sessionCount'), 0),
        'empty',
        E.when(E.eq(E.get('input.sessionCount'), 1), 'single', 'multiple'),
      ),
      hasMainSession: E.get('input.hasMainSession'),
    },
    outputFields: ['action'],
  });
}

export const CLI_EXEC_SESSION_SELECT_CHIPS: WasmCliClientChip<
  readonly CliExecSessionSelectRow[],
  CliExecSessionSelectHotInput,
  CliExecSessionSelectOutput
> = {
  run(table, input) {
    const useWasm = table === CLI_EXEC_SESSION_SELECT_TABLE;
    const out = useWasm && evalCliPolicy({
      op: 'exec-session-select',
      targetKind: input.targetKind,
      explicitMatchCount: input.explicitMatchCount,
      hasBoundExactMatch: Boolean(input.hasBoundExactMatch),
      boundNameMatchCount: input.boundNameMatchCount,
      sessionCount: input.sessionCount,
      hasMainSession: Boolean(input.hasMainSession),
    });
    return (out as CliExecSessionSelectOutput | false) || evalExecSessionSelectTable(table, input);
  },
};
