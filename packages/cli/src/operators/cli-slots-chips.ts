// @policy-table
import { matchPolicyTable, tableExpr as E } from '../../../shared/src/operators/table-match.js';

interface WasmCliSlotsChip<TTable, THotInput, TOutput> {
  run(table: TTable, input: THotInput): TOutput;
}

// ---------------------------------------------------------------------------
// 1. CLI Slot Server Choice Matching Policy
//    Chip Spec §2.1 Cold Slot = readonly CliSlotServerMatchRow[]
// ---------------------------------------------------------------------------

export type CliSlotPrefixMatchBucket = 'unique' | 'multiple' | 'none';

export type CliSlotServerMatchAction =
  | 'select-exact-id'
  | 'select-exact-name'
  | 'select-unique-prefix'
  | 'reject-server-ambiguous'
  | 'reject-server-not-found';

export type CliSlotServerMatchErrorCode =
  | 'server_ambiguous'
  | 'server_not_found';

export interface CliSlotServerMatchRow {
  readonly hasExactIdMatch: boolean;
  readonly hasExactNameMatch: boolean | undefined;
  readonly prefixMatchBucket: CliSlotPrefixMatchBucket | undefined;
  readonly action: CliSlotServerMatchAction;
  readonly errorCode: CliSlotServerMatchErrorCode | null;
}

// @table:decisions module=cli_slots_chips object=CliSlotServerMatchPolicy
export const CLI_SLOT_SERVER_MATCH_TABLE: readonly CliSlotServerMatchRow[] =
  Object.freeze([
    {
      hasExactIdMatch: true,
      hasExactNameMatch: undefined,
      prefixMatchBucket: undefined,
      action: 'select-exact-id',
      errorCode: null,
    },
    {
      hasExactIdMatch: false,
      hasExactNameMatch: true,
      prefixMatchBucket: undefined,
      action: 'select-exact-name',
      errorCode: null,
    },
    {
      hasExactIdMatch: false,
      hasExactNameMatch: false,
      prefixMatchBucket: 'unique',
      action: 'select-unique-prefix',
      errorCode: null,
    },
    {
      hasExactIdMatch: false,
      hasExactNameMatch: false,
      prefixMatchBucket: 'multiple',
      action: 'reject-server-ambiguous',
      errorCode: 'server_ambiguous',
    },
    {
      hasExactIdMatch: false,
      hasExactNameMatch: false,
      prefixMatchBucket: 'none',
      action: 'reject-server-not-found',
      errorCode: 'server_not_found',
    },
  ]);

export interface CliSlotServerMatchHotInput {
  readonly exactIdIndex: number;
  readonly exactNameIndex: number;
  readonly prefixMatchCount: number;
  readonly firstPrefixIndex: number;
}

interface ClassifiedSlotServerMatchFacts {
  readonly exactIdIndex: number;
  readonly exactNameIndex: number;
  readonly firstPrefixIndex: number;
  readonly hasExactIdMatch: boolean;
  readonly hasExactNameMatch: boolean;
  readonly prefixMatchBucket: CliSlotPrefixMatchBucket;
}

export interface CliSlotServerMatchOutput {
  readonly action: CliSlotServerMatchAction;
  readonly selectedIndex: number;
  readonly errorCode: CliSlotServerMatchErrorCode | null;
}

export const CLI_SLOT_SERVER_MATCH_CHIPS: WasmCliSlotsChip<
  readonly CliSlotServerMatchRow[],
  CliSlotServerMatchHotInput,
  CliSlotServerMatchOutput
> = {
  run(table, input) {
    return matchPolicyTable<CliSlotServerMatchOutput>({
      table,
      input,
      factExprs: {
        hasExactIdMatch: E.gte(E.get('input.exactIdIndex'), 0),
        hasExactNameMatch: E.gte(E.get('input.exactNameIndex'), 0),
        prefixMatchBucket: E.when(
          E.eq(E.get('input.prefixMatchCount'), 1),
          'unique',
          E.when(E.gt(E.get('input.prefixMatchCount'), 1), 'multiple', 'none'),
        ),
      },
      outputFields: ['action', 'errorCode'],
      outputExprs: {
        selectedIndex: E.when(
          E.eq(E.get('row.action'), 'select-exact-id'),
          E.get('input.exactIdIndex'),
          E.when(
            E.eq(E.get('row.action'), 'select-exact-name'),
            E.get('input.exactNameIndex'),
            E.when(E.eq(E.get('row.action'), 'select-unique-prefix'), E.get('input.firstPrefixIndex'), -1),
          ),
        ),
      },
    });
  },
};

// ---------------------------------------------------------------------------
// 2. CLI Slot Session Choice & Selection Mode Policy
//    Chip Spec §2.1 Cold Slot = readonly CliSlotSessionMatchRow[]
// ---------------------------------------------------------------------------

export type CliSlotSessionMatchAction =
  | 'reject-no-stable-sessions'
  | 'select-query-match'
  | 'reject-session-ambiguous'
  | 'reject-session-not-found'
  | 'auto-select-first-session'
  | 'prompt-session-select';

export type CliSlotSessionMatchErrorCode =
  | 'stable_session_unavailable'
  | 'session_ambiguous'
  | 'session_not_found';

export interface CliSlotSessionMatchRow {
  readonly catalogEmptyBlocked: boolean;
  readonly hasSessionQuery: boolean | undefined;
  readonly queryMatchBucket: CliSlotPrefixMatchBucket | undefined;
  readonly canAutoPickSingleDeviceSession: boolean | undefined;
  readonly action: CliSlotSessionMatchAction;
  readonly errorCode: CliSlotSessionMatchErrorCode | null;
}

// @table:decisions module=cli_slots_chips object=CliSlotSessionMatchPolicy
export const CLI_SLOT_SESSION_MATCH_TABLE: readonly CliSlotSessionMatchRow[] =
  Object.freeze([
    {
      catalogEmptyBlocked: true,
      hasSessionQuery: undefined,
      queryMatchBucket: undefined,
      canAutoPickSingleDeviceSession: undefined,
      action: 'reject-no-stable-sessions',
      errorCode: 'stable_session_unavailable',
    },
    {
      catalogEmptyBlocked: false,
      hasSessionQuery: true,
      queryMatchBucket: 'unique',
      canAutoPickSingleDeviceSession: undefined,
      action: 'select-query-match',
      errorCode: null,
    },
    {
      catalogEmptyBlocked: false,
      hasSessionQuery: true,
      queryMatchBucket: 'multiple',
      canAutoPickSingleDeviceSession: undefined,
      action: 'reject-session-ambiguous',
      errorCode: 'session_ambiguous',
    },
    {
      catalogEmptyBlocked: false,
      hasSessionQuery: true,
      queryMatchBucket: 'none',
      canAutoPickSingleDeviceSession: undefined,
      action: 'reject-session-not-found',
      errorCode: 'session_not_found',
    },
    {
      catalogEmptyBlocked: false,
      hasSessionQuery: false,
      queryMatchBucket: undefined,
      canAutoPickSingleDeviceSession: true,
      action: 'auto-select-first-session',
      errorCode: null,
    },
    {
      catalogEmptyBlocked: false,
      hasSessionQuery: false,
      queryMatchBucket: undefined,
      canAutoPickSingleDeviceSession: false,
      action: 'prompt-session-select',
      errorCode: null,
    },
  ]);

export interface CliSlotSessionMatchHotInput {
  readonly enforceNonEmptyCatalog: boolean;
  readonly availableSessionCount: number;
  readonly hasSessionQuery: boolean;
  readonly queryMatchCount: number;
  readonly firstMatchedIndex: number;
  readonly hasDeviceFlag: boolean;
}

interface ClassifiedSlotSessionMatchFacts {
  readonly catalogEmptyBlocked: boolean;
  readonly hasSessionQuery: boolean;
  readonly queryMatchBucket: CliSlotPrefixMatchBucket;
  readonly canAutoPickSingleDeviceSession: boolean;
  readonly firstMatchedIndex: number;
}

export interface CliSlotSessionMatchOutput {
  readonly action: CliSlotSessionMatchAction;
  readonly selectedIndex: number;
  readonly errorCode: CliSlotSessionMatchErrorCode | null;
}

export const CLI_SLOT_SESSION_MATCH_CHIPS: WasmCliSlotsChip<
  readonly CliSlotSessionMatchRow[],
  CliSlotSessionMatchHotInput,
  CliSlotSessionMatchOutput
> = {
  run(table, input) {
    return matchPolicyTable<CliSlotSessionMatchOutput>({
      table,
      input,
      factExprs: {
        catalogEmptyBlocked: E.and(
          E.get('input.enforceNonEmptyCatalog'),
          E.eq(E.get('input.availableSessionCount'), 0),
        ),
        hasSessionQuery: E.get('input.hasSessionQuery'),
        queryMatchBucket: E.when(
          E.eq(E.get('input.queryMatchCount'), 1),
          'unique',
          E.when(E.gt(E.get('input.queryMatchCount'), 1), 'multiple', 'none'),
        ),
        canAutoPickSingleDeviceSession: E.and(
          E.ne(E.get('input.hasSessionQuery'), true),
          E.get('input.hasDeviceFlag'),
          E.eq(E.get('input.availableSessionCount'), 1),
        ),
      },
      outputFields: ['action', 'errorCode'],
      outputExprs: {
        selectedIndex: E.when(
          E.eq(E.get('row.action'), 'select-query-match'),
          E.get('input.firstMatchedIndex'),
          E.when(E.eq(E.get('row.action'), 'auto-select-first-session'), 0, -1),
        ),
      },
    });
  },
};

// ---------------------------------------------------------------------------
// 3. CLI Slot Preview Snapshot Verification Policy
//    Chip Spec §2.1 Cold Slot = readonly CliSlotPreviewVerifyRow[]
// ---------------------------------------------------------------------------

export type CliSlotPreviewVerifyAction =
  | 'fail-preview-session-missing'
  | 'fail-preview-identity-changed'
  | 'fail-snapshot-identity-mismatch'
  | 'render-verified-preview';

export interface CliSlotPreviewVerifyRow {
  readonly isFailedStatus: boolean;
  readonly isSessionNotFoundFailure: boolean | undefined;
  readonly snapshotIdentityMatches: boolean | undefined;
  readonly action: CliSlotPreviewVerifyAction;
  readonly defaultErrorCode: string | null;
}

// @table:decisions module=cli_slots_chips object=CliSlotPreviewVerificationPolicy
export const CLI_SLOT_PREVIEW_VERIFY_TABLE: readonly CliSlotPreviewVerifyRow[] =
  Object.freeze([
    {
      isFailedStatus: true,
      isSessionNotFoundFailure: true,
      snapshotIdentityMatches: undefined,
      action: 'fail-preview-session-missing',
      defaultErrorCode: 'session_not_found',
    },
    {
      isFailedStatus: true,
      isSessionNotFoundFailure: false,
      snapshotIdentityMatches: undefined,
      action: 'fail-preview-identity-changed',
      defaultErrorCode: 'session_identity_changed',
    },
    {
      isFailedStatus: false,
      isSessionNotFoundFailure: undefined,
      snapshotIdentityMatches: false,
      action: 'fail-snapshot-identity-mismatch',
      defaultErrorCode: 'snapshot_identity_mismatch',
    },
    {
      isFailedStatus: false,
      isSessionNotFoundFailure: undefined,
      snapshotIdentityMatches: true,
      action: 'render-verified-preview',
      defaultErrorCode: null,
    },
  ]);

export interface CliSlotPreviewVerifyHotInput {
  readonly previewStatus: 'failed' | 'available' | 'unavailable';
  readonly failureCode?: string;
  readonly previewBackend?: string;
  readonly expectedBackend: string;
  readonly previewStableId?: string;
  readonly expectedStableId: string;
}

interface ClassifiedSlotPreviewVerifyFacts {
  readonly isFailedStatus: boolean;
  readonly isSessionNotFoundFailure: boolean;
  readonly snapshotIdentityMatches: boolean;
  readonly failureCode?: string;
}

export interface CliSlotPreviewVerifyOutput {
  readonly action: CliSlotPreviewVerifyAction;
  readonly errorCode: string | null;
}

export const CLI_SLOT_PREVIEW_VERIFY_CHIPS: WasmCliSlotsChip<
  readonly CliSlotPreviewVerifyRow[],
  CliSlotPreviewVerifyHotInput,
  CliSlotPreviewVerifyOutput
> = {
  run(table, input) {
    return matchPolicyTable<CliSlotPreviewVerifyOutput>({
      table,
      input,
      factExprs: {
        isFailedStatus: E.eq(E.get('input.previewStatus'), 'failed'),
        isSessionNotFoundFailure: E.eq(E.get('input.failureCode'), 'session_not_found'),
        snapshotIdentityMatches: E.or(
          E.ne(E.get('input.previewStatus'), 'available'),
          E.and(
            E.eq(E.get('input.previewBackend'), E.get('input.expectedBackend')),
            E.eq(E.get('input.previewStableId'), E.get('input.expectedStableId')),
          ),
        ),
      },
      outputExprs: {
        action: E.get('row.action'),
        errorCode: E.when(
          E.and(
            E.eq(E.get('row.action'), 'fail-preview-identity-changed'),
            E.ne(E.get('input.failureCode'), null),
            E.ne(E.get('input.failureCode'), ''),
          ),
          E.get('input.failureCode'),
          E.get('row.defaultErrorCode'),
        ),
      },
    });
  },
};

// ---------------------------------------------------------------------------
// 4. CLI Slot Store CAS Mutation Outcome Policy
//    Chip Spec §2.1 Cold Slot = readonly CliSlotMutationOutcomeRow[]
// ---------------------------------------------------------------------------

export type CliSlotMutationOutcomeKind =
  | 'slot_missing'
  | 'slot_changed'
  | 'committed';

export type CliSlotMutationAction =
  | 'fail-slot-not-found'
  | 'fail-slot-changed'
  | 'return-committed-binding';

export interface CliSlotMutationOutcomeRow {
  readonly outcomeKind: CliSlotMutationOutcomeKind;
  readonly action: CliSlotMutationAction;
  readonly stage: 'rename' | 'save';
  readonly errorCode: 'slot_not_found' | 'slot_changed' | null;
}

// @table:decisions module=cli_slots_chips object=CliSlotMutationOutcomePolicy
export const CLI_SLOT_MUTATION_OUTCOME_TABLE: readonly CliSlotMutationOutcomeRow[] =
  Object.freeze([
    {
      outcomeKind: 'slot_missing',
      action: 'fail-slot-not-found',
      stage: 'rename',
      errorCode: 'slot_not_found',
    },
    {
      outcomeKind: 'slot_changed',
      action: 'fail-slot-changed',
      stage: 'save',
      errorCode: 'slot_changed',
    },
    {
      outcomeKind: 'committed',
      action: 'return-committed-binding',
      stage: 'save',
      errorCode: null,
    },
  ]);

export interface CliSlotMutationOutcomeHotInput {
  readonly storeResultKind: string;
}

interface ClassifiedSlotMutationOutcomeFacts {
  readonly outcomeKind: CliSlotMutationOutcomeKind;
}

export interface CliSlotMutationOutcomeOutput {
  readonly action: CliSlotMutationAction;
  readonly stage: 'rename' | 'save';
  readonly errorCode: 'slot_not_found' | 'slot_changed' | null;
}

export const CLI_SLOT_MUTATION_OUTCOME_CHIPS: WasmCliSlotsChip<
  readonly CliSlotMutationOutcomeRow[],
  CliSlotMutationOutcomeHotInput,
  CliSlotMutationOutcomeOutput
> = {
  run(table, input) {
    return matchPolicyTable<CliSlotMutationOutcomeOutput>({
      table,
      input,
      factExprs: {
        outcomeKind: E.when(
          E.eq(E.get('input.storeResultKind'), 'slot_missing'),
          'slot_missing',
          E.when(E.eq(E.get('input.storeResultKind'), 'slot_changed'), 'slot_changed', 'committed'),
        ),
      },
      outputFields: ['action', 'stage', 'errorCode'],
    });
  },
};
