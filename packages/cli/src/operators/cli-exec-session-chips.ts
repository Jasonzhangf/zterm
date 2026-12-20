import {
  bindTypedChips,
  chip,
  type CompositeChip,
} from '../../../shared/src/fsm/chips.js';
import { l0TableDecide } from '../../../shared/src/operators/l0-primitives.js';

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

// @table:decisions module=cli_exec_session_chips object=CliExecSessionSelectPolicy
export const CLI_EXEC_SESSION_SELECT_TABLE: readonly CliExecSessionSelectRow[] =
  Object.freeze([
    {
      targetKind: 'explicit-session',
      explicitMatchBucket: 'unique',
      hasBoundExactMatch: undefined,
      boundNameMatchBucket: undefined,
      catalogBucket: undefined,
      hasMainSession: undefined,
      action: 'use-matched-explicit',
    },
    {
      targetKind: 'explicit-session',
      explicitMatchBucket: 'multiple',
      hasBoundExactMatch: undefined,
      boundNameMatchBucket: undefined,
      catalogBucket: undefined,
      hasMainSession: undefined,
      action: 'reject-explicit-ambiguous',
    },
    {
      targetKind: 'explicit-session',
      explicitMatchBucket: 'none',
      hasBoundExactMatch: undefined,
      boundNameMatchBucket: undefined,
      catalogBucket: undefined,
      hasMainSession: undefined,
      action: 'create-explicit-session',
    },
    {
      targetKind: 'bound-slot',
      explicitMatchBucket: undefined,
      hasBoundExactMatch: true,
      boundNameMatchBucket: undefined,
      catalogBucket: undefined,
      hasMainSession: undefined,
      action: 'use-bound-exact',
    },
    {
      targetKind: 'bound-slot',
      explicitMatchBucket: undefined,
      hasBoundExactMatch: false,
      boundNameMatchBucket: 'unique',
      catalogBucket: undefined,
      hasMainSession: undefined,
      action: 'rebind-bound-by-name',
    },
    {
      targetKind: 'bound-slot',
      explicitMatchBucket: undefined,
      hasBoundExactMatch: false,
      boundNameMatchBucket: 'multiple',
      catalogBucket: undefined,
      hasMainSession: undefined,
      action: 'reject-multiple-ambiguous',
    },
    {
      targetKind: 'bound-slot',
      explicitMatchBucket: undefined,
      hasBoundExactMatch: false,
      boundNameMatchBucket: 'none',
      catalogBucket: undefined,
      hasMainSession: undefined,
      action: 'create-bound-session',
    },
    {
      targetKind: 'device-default',
      explicitMatchBucket: undefined,
      hasBoundExactMatch: undefined,
      boundNameMatchBucket: undefined,
      catalogBucket: 'empty',
      hasMainSession: undefined,
      action: 'create-main',
    },
    {
      targetKind: 'device-default',
      explicitMatchBucket: undefined,
      hasBoundExactMatch: undefined,
      boundNameMatchBucket: undefined,
      catalogBucket: 'single',
      hasMainSession: undefined,
      action: 'use-single',
    },
    {
      targetKind: 'device-default',
      explicitMatchBucket: undefined,
      hasBoundExactMatch: undefined,
      boundNameMatchBucket: undefined,
      catalogBucket: 'multiple',
      hasMainSession: true,
      action: 'use-main',
    },
    {
      targetKind: 'device-default',
      explicitMatchBucket: undefined,
      hasBoundExactMatch: undefined,
      boundNameMatchBucket: undefined,
      catalogBucket: 'multiple',
      hasMainSession: false,
      action: 'reject-multiple-ambiguous',
    },
  ]);

export interface CliExecSessionSelectHotInput {
  readonly targetKind: CliExecTargetKind;
  readonly explicitMatchCount: number;
  readonly hasBoundExactMatch: boolean;
  readonly boundNameMatchCount: number;
  readonly sessionCount: number;
  readonly hasMainSession: boolean;
}

interface ClassifiedExecSessionSelectFacts {
  readonly targetKind: CliExecTargetKind;
  readonly explicitMatchBucket: CliExecMatchBucket;
  readonly hasBoundExactMatch: boolean;
  readonly boundNameMatchBucket: CliExecMatchBucket;
  readonly catalogBucket: CliExecCatalogBucket;
  readonly hasMainSession: boolean;
}

export interface CliExecSessionSelectOutput {
  readonly action: CliExecSessionSelectAction;
}

function toMatchBucket(count: number): CliExecMatchBucket {
  if (count === 1) return 'unique';
  if (count > 1) return 'multiple';
  return 'none';
}

function toCatalogBucket(count: number): CliExecCatalogBucket {
  if (count === 0) return 'empty';
  if (count === 1) return 'single';
  return 'multiple';
}

export const CLI_EXEC_SESSION_SELECT_CHIPS: CompositeChip<
  readonly CliExecSessionSelectRow[],
  CliExecSessionSelectHotInput,
  CliExecSessionSelectOutput
> = bindTypedChips(
  'cli_exec.session_select.chips',
  'cli_exec_session_select_facts',
  'cli_exec_session_select_plan',
  [
    chip<
      readonly CliExecSessionSelectRow[],
      CliExecSessionSelectHotInput,
      ClassifiedExecSessionSelectFacts
    >(
      'classify_cli_exec_session_select_facts',
      'cli_exec_session_select_facts',
      'classified_cli_exec_session_select_facts',
      'Pure',
      (_table, input) => ({
        targetKind: input.targetKind,
        explicitMatchBucket: toMatchBucket(input.explicitMatchCount),
        hasBoundExactMatch: input.hasBoundExactMatch,
        boundNameMatchBucket: toMatchBucket(input.boundNameMatchCount),
        catalogBucket: toCatalogBucket(input.sessionCount),
        hasMainSession: input.hasMainSession,
      }),
    ),
    chip<
      readonly CliExecSessionSelectRow[],
      ClassifiedExecSessionSelectFacts,
      CliExecSessionSelectOutput
    >(
      'decide_cli_exec_session_select_action',
      'classified_cli_exec_session_select_facts',
      'cli_exec_session_select_plan',
      'Pure',
      (table, facts) => {
        const row = l0TableDecide(table, {
          targetKind: facts.targetKind,
          explicitMatchBucket: facts.explicitMatchBucket,
          hasBoundExactMatch: facts.hasBoundExactMatch,
          boundNameMatchBucket: facts.boundNameMatchBucket,
          catalogBucket: facts.catalogBucket,
          hasMainSession: facts.hasMainSession,
        });
        return { action: row.action };
      },
    ),
  ],
);
