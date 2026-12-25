// @policy-table
import { matchPolicyTable } from '../../../shared/src/operators/table-match.js';

interface WasmCliSlotCliChip<TTable, THotInput, TOutput> {
  run(table: TTable, input: THotInput): TOutput;
}

// ---------------------------------------------------------------------------
// 1. CLI Slot Binding Launch & Server Identity Preflight Policy
//    Chip Spec §2.1 Cold Slot = readonly CliSlotBindingPreflightRow[]
// ---------------------------------------------------------------------------

export type CliSlotBindingPreflightStage =
  | 'binding-shape'
  | 'auth-identity'
  | 'directory-server';

export type CliSlotBindingPreflightOutcome =
  | 'reject-slot-invalid'
  | 'reject-missing-auth'
  | 'reject-auth-mismatch'
  | 'reject-server-identity-changed'
  | 'admit-stage';

export interface CliSlotBindingPreflightRow {
  readonly stage: CliSlotBindingPreflightStage;
  readonly bindingShapeValid: boolean | undefined;
  readonly hasStoredAuth: boolean | undefined;
  readonly authMatchesBinding: boolean | undefined;
  readonly exactServerMatched: boolean | undefined;
  readonly outcome: CliSlotBindingPreflightOutcome;
  readonly errorCode:
    | 'slot_invalid'
    | 'slot_auth_mismatch'
    | 'server_identity_changed'
    | null;
}

// @table:decisions module=cli_slot_cli_chips object=CliSlotBindingLaunchPreflightPolicy
export const CLI_SLOT_BINDING_PREFLIGHT_TABLE: readonly CliSlotBindingPreflightRow[] =
  Object.freeze([
    {
      stage: 'binding-shape',
      bindingShapeValid: false,
      hasStoredAuth: undefined,
      authMatchesBinding: undefined,
      exactServerMatched: undefined,
      outcome: 'reject-slot-invalid',
      errorCode: 'slot_invalid',
    },
    {
      stage: 'binding-shape',
      bindingShapeValid: true,
      hasStoredAuth: undefined,
      authMatchesBinding: undefined,
      exactServerMatched: undefined,
      outcome: 'admit-stage',
      errorCode: null,
    },
    {
      stage: 'auth-identity',
      bindingShapeValid: undefined,
      hasStoredAuth: false,
      authMatchesBinding: undefined,
      exactServerMatched: undefined,
      outcome: 'reject-missing-auth',
      errorCode: null,
    },
    {
      stage: 'auth-identity',
      bindingShapeValid: undefined,
      hasStoredAuth: true,
      authMatchesBinding: false,
      exactServerMatched: undefined,
      outcome: 'reject-auth-mismatch',
      errorCode: 'slot_auth_mismatch',
    },
    {
      stage: 'auth-identity',
      bindingShapeValid: undefined,
      hasStoredAuth: true,
      authMatchesBinding: true,
      exactServerMatched: undefined,
      outcome: 'admit-stage',
      errorCode: null,
    },
    {
      stage: 'directory-server',
      bindingShapeValid: undefined,
      hasStoredAuth: undefined,
      authMatchesBinding: undefined,
      exactServerMatched: false,
      outcome: 'reject-server-identity-changed',
      errorCode: 'server_identity_changed',
    },
    {
      stage: 'directory-server',
      bindingShapeValid: undefined,
      hasStoredAuth: undefined,
      authMatchesBinding: undefined,
      exactServerMatched: true,
      outcome: 'admit-stage',
      errorCode: null,
    },
  ]);

export interface CliSlotBindingPreflightHotInput {
  readonly stage: CliSlotBindingPreflightStage;
  readonly hasCompleteIdentityStrings: boolean;
  readonly backendValid: boolean;
  readonly widthModeValid: boolean;
  readonly hasStoredAuth: boolean;
  readonly authMatchesBinding: boolean;
  readonly matchingDeviceCount: number;
  readonly daemonHostMatches: boolean;
}

interface ClassifiedSlotBindingPreflightFacts {
  readonly stage: CliSlotBindingPreflightStage;
  readonly bindingShapeValid: boolean;
  readonly hasStoredAuth: boolean;
  readonly authMatchesBinding: boolean;
  readonly exactServerMatched: boolean;
}

export interface CliSlotBindingPreflightOutput {
  readonly outcome: CliSlotBindingPreflightOutcome;
  readonly errorCode:
    | 'slot_invalid'
    | 'slot_auth_mismatch'
    | 'server_identity_changed'
    | null;
}

export const CLI_SLOT_BINDING_PREFLIGHT_CHIPS: WasmCliSlotCliChip<
  readonly CliSlotBindingPreflightRow[],
  CliSlotBindingPreflightHotInput,
  CliSlotBindingPreflightOutput
> = {
  run(table, input) {
    return matchPolicyTable<CliSlotBindingPreflightOutput>({
      table,
      input,
      factExprs: {
        stage: { $get: 'input.stage' },
        bindingShapeValid: {
          $and: [
            { $get: 'input.hasCompleteIdentityStrings' },
            { $get: 'input.backendValid' },
            { $get: 'input.widthModeValid' },
          ],
        },
        hasStoredAuth: { $get: 'input.hasStoredAuth' },
        authMatchesBinding: { $get: 'input.authMatchesBinding' },
        exactServerMatched: {
          $and: [
            { $eq: [{ $get: 'input.matchingDeviceCount' }, 1] },
            { $get: 'input.daemonHostMatches' },
          ],
        },
      },
      outputFields: ['outcome', 'errorCode'],
    });
  },
};

// ---------------------------------------------------------------------------
// 2. CLI Slot List & Relay Device Presence Projection Policy
//    Chip Spec §2.1 Cold Slot = readonly CliSlotListProjectionRow[]
// ---------------------------------------------------------------------------

export type CliSlotRowMode =
  | 'bare-without-directory'
  | 'missing-from-directory'
  | 'directory-device';

export interface CliSlotListProjectionRow {
  readonly hasDirectory: boolean;
  readonly slotFoundInDirectory: boolean | undefined;
  readonly hasDaemon: boolean | undefined;
  readonly daemonConnected: boolean | undefined;
  readonly slotRowMode: CliSlotRowMode;
  readonly slotStatusLabel: 'online' | 'offline' | 'no-daemon' | null;
  readonly daemonBadge: 'daemon:online' | 'daemon:offline' | 'daemon:none';
}

// @table:decisions module=cli_slot_cli_chips object=CliSlotListDeviceProjectionPolicy
export const CLI_SLOT_LIST_PROJECTION_TABLE: readonly CliSlotListProjectionRow[] =
  Object.freeze([
    {
      hasDirectory: false,
      slotFoundInDirectory: undefined,
      hasDaemon: undefined,
      daemonConnected: undefined,
      slotRowMode: 'bare-without-directory',
      slotStatusLabel: null,
      daemonBadge: 'daemon:none',
    },
    {
      hasDirectory: true,
      slotFoundInDirectory: false,
      hasDaemon: undefined,
      daemonConnected: undefined,
      slotRowMode: 'missing-from-directory',
      slotStatusLabel: null,
      daemonBadge: 'daemon:none',
    },
    {
      hasDirectory: true,
      slotFoundInDirectory: true,
      hasDaemon: false,
      daemonConnected: undefined,
      slotRowMode: 'directory-device',
      slotStatusLabel: 'no-daemon',
      daemonBadge: 'daemon:none',
    },
    {
      hasDirectory: true,
      slotFoundInDirectory: true,
      hasDaemon: true,
      daemonConnected: true,
      slotRowMode: 'directory-device',
      slotStatusLabel: 'online',
      daemonBadge: 'daemon:online',
    },
    {
      hasDirectory: true,
      slotFoundInDirectory: true,
      hasDaemon: true,
      daemonConnected: false,
      slotRowMode: 'directory-device',
      slotStatusLabel: 'offline',
      daemonBadge: 'daemon:offline',
    },
  ]);

export interface CliSlotListProjectionHotInput {
  readonly hasDirectory: boolean;
  readonly slotFoundInDirectory: boolean;
  readonly hasDaemon: boolean;
  readonly daemonConnected: boolean;
  readonly clientConnected: boolean;
}

export interface CliSlotListProjectionOutput {
  readonly slotRowMode: CliSlotRowMode;
  readonly slotStatusLabel: 'online' | 'offline' | 'no-daemon' | null;
  readonly daemonBadge: 'daemon:online' | 'daemon:offline' | 'daemon:none';
  readonly clientBadge: 'client:online' | 'client:offline';
}

export const CLI_SLOT_LIST_PROJECTION_CHIPS: WasmCliSlotCliChip<
  readonly CliSlotListProjectionRow[],
  CliSlotListProjectionHotInput,
  CliSlotListProjectionOutput
> = {
  run(table, input) {
    return matchPolicyTable<CliSlotListProjectionOutput>({
      table,
      input,
      factExprs: {
        hasDirectory: { $get: 'input.hasDirectory' },
        slotFoundInDirectory: { $get: 'input.slotFoundInDirectory' },
        hasDaemon: { $get: 'input.hasDaemon' },
        daemonConnected: { $get: 'input.daemonConnected' },
      },
      outputFields: ['slotRowMode', 'slotStatusLabel', 'daemonBadge'],
      outputExprs: {
        clientBadge: {
          $if: [{ $get: 'input.clientConnected' }, 'client:online', 'client:offline'],
        },
      },
    });
  },
};

// ---------------------------------------------------------------------------
// 3. CLI Slot Sync Scope Parsing & Success Copy Selection Policy
//    Chip Spec §2.1 Cold Slot = readonly CliSlotSyncScopeRow[]
// ---------------------------------------------------------------------------

export type CliSlotSyncScopeOutcome =
  | 'invalid-arity'
  | 'invalid-slot-number'
  | 'all'
  | 'one-slot';

export type CliSlotSyncMessageTemplate =
  | 'none'
  | 'pull-one'
  | 'push-one'
  | 'pull-all-empty'
  | 'pull-all-count'
  | 'push-all-empty'
  | 'push-all-count';

export interface CliSlotSyncScopeRow {
  readonly isSingleArg: boolean;
  readonly firstArgIsAllFlag: boolean | undefined;
  readonly hasValidPositiveSlot: boolean | undefined;
  readonly direction: 'pull' | 'push' | undefined;
  readonly hasZeroSyncedCount: boolean | undefined;
  readonly scopeOutcome: CliSlotSyncScopeOutcome;
  readonly messageTemplate: CliSlotSyncMessageTemplate;
}

// @table:decisions module=cli_slot_cli_chips object=CliSlotSyncScopeAndMessagePolicy
export const CLI_SLOT_SYNC_SCOPE_TABLE: readonly CliSlotSyncScopeRow[] =
  Object.freeze([
    {
      isSingleArg: false,
      firstArgIsAllFlag: undefined,
      hasValidPositiveSlot: undefined,
      direction: undefined,
      hasZeroSyncedCount: undefined,
      scopeOutcome: 'invalid-arity',
      messageTemplate: 'none',
    },
    {
      isSingleArg: true,
      firstArgIsAllFlag: true,
      hasValidPositiveSlot: undefined,
      direction: 'pull',
      hasZeroSyncedCount: true,
      scopeOutcome: 'all',
      messageTemplate: 'pull-all-empty',
    },
    {
      isSingleArg: true,
      firstArgIsAllFlag: true,
      hasValidPositiveSlot: undefined,
      direction: 'pull',
      hasZeroSyncedCount: false,
      scopeOutcome: 'all',
      messageTemplate: 'pull-all-count',
    },
    {
      isSingleArg: true,
      firstArgIsAllFlag: true,
      hasValidPositiveSlot: undefined,
      direction: 'push',
      hasZeroSyncedCount: true,
      scopeOutcome: 'all',
      messageTemplate: 'push-all-empty',
    },
    {
      isSingleArg: true,
      firstArgIsAllFlag: true,
      hasValidPositiveSlot: undefined,
      direction: 'push',
      hasZeroSyncedCount: false,
      scopeOutcome: 'all',
      messageTemplate: 'push-all-count',
    },
    {
      isSingleArg: true,
      firstArgIsAllFlag: false,
      hasValidPositiveSlot: false,
      direction: undefined,
      hasZeroSyncedCount: undefined,
      scopeOutcome: 'invalid-slot-number',
      messageTemplate: 'none',
    },
    {
      isSingleArg: true,
      firstArgIsAllFlag: false,
      hasValidPositiveSlot: true,
      direction: 'pull',
      hasZeroSyncedCount: undefined,
      scopeOutcome: 'one-slot',
      messageTemplate: 'pull-one',
    },
    {
      isSingleArg: true,
      firstArgIsAllFlag: false,
      hasValidPositiveSlot: true,
      direction: 'push',
      hasZeroSyncedCount: undefined,
      scopeOutcome: 'one-slot',
      messageTemplate: 'push-one',
    },
  ]);

export interface CliSlotSyncScopeHotInput {
  readonly direction: 'pull' | 'push';
  readonly argCount: number;
  readonly firstArgIsAllFlag: boolean;
  readonly parsedSlotNumber: number | null;
  readonly syncedCount: number;
}

interface ClassifiedSlotSyncScopeFacts {
  readonly direction: 'pull' | 'push';
  readonly isSingleArg: boolean;
  readonly firstArgIsAllFlag: boolean;
  readonly hasValidPositiveSlot: boolean;
  readonly hasZeroSyncedCount: boolean;
}

export interface CliSlotSyncScopeOutput {
  readonly scopeOutcome: CliSlotSyncScopeOutcome;
  readonly messageTemplate: CliSlotSyncMessageTemplate;
}

export const CLI_SLOT_SYNC_SCOPE_CHIPS: WasmCliSlotCliChip<
  readonly CliSlotSyncScopeRow[],
  CliSlotSyncScopeHotInput,
  CliSlotSyncScopeOutput
> = {
  run(table, input) {
    return matchPolicyTable<CliSlotSyncScopeOutput>({
      table,
      input,
      factExprs: {
        isSingleArg: { $eq: [{ $get: 'input.argCount' }, 1] },
        firstArgIsAllFlag: { $get: 'input.firstArgIsAllFlag' },
        hasValidPositiveSlot: { $gte: [{ $get: 'input.parsedSlotNumber' }, 1] },
        direction: { $get: 'input.direction' },
        hasZeroSyncedCount: { $eq: [{ $get: 'input.syncedCount' }, 0] },
      },
      outputFields: ['scopeOutcome', 'messageTemplate'],
    });
  },
};

// ---------------------------------------------------------------------------
// 4. CLI Slot Set Flag Validation & Snapshot Preview Render Policy
//    Chip Spec §2.1 Cold Slot = readonly CliSlotSetAndPreviewRow[]
// ---------------------------------------------------------------------------

export type CliSlotSetAndPreviewMode = 'validate-set-args' | 'preview-snapshot';

export type CliSlotSetAndPreviewAction =
  | 'reject-invalid-slot'
  | 'reject-option-syntax'
  | 'reject-unsupported-width-mode'
  | 'reject-unexpected-extra-args'
  | 'admit-slot-set'
  | 'print-preview-failed'
  | 'print-preview-unavailable'
  | 'render-ansi-preview';

export interface CliSlotSetAndPreviewRow {
  readonly mode: CliSlotSetAndPreviewMode;
  readonly hasValidSlot: boolean | undefined;
  readonly hasOptionSyntaxError: boolean | undefined;
  readonly widthModeSupported: boolean | undefined;
  readonly optionArgsMatchExpectedLength: boolean | undefined;
  readonly snapshotStatus: 'available' | 'failed' | 'unavailable' | undefined;
  readonly action: CliSlotSetAndPreviewAction;
}

// @table:decisions module=cli_slot_cli_chips object=CliSlotSetValidationAndPreviewPolicy
export const CLI_SLOT_SET_AND_PREVIEW_TABLE: readonly CliSlotSetAndPreviewRow[] =
  Object.freeze([
    {
      mode: 'validate-set-args',
      hasValidSlot: false,
      hasOptionSyntaxError: undefined,
      widthModeSupported: undefined,
      optionArgsMatchExpectedLength: undefined,
      snapshotStatus: undefined,
      action: 'reject-invalid-slot',
    },
    {
      mode: 'validate-set-args',
      hasValidSlot: true,
      hasOptionSyntaxError: true,
      widthModeSupported: undefined,
      optionArgsMatchExpectedLength: undefined,
      snapshotStatus: undefined,
      action: 'reject-option-syntax',
    },
    {
      mode: 'validate-set-args',
      hasValidSlot: true,
      hasOptionSyntaxError: false,
      widthModeSupported: false,
      optionArgsMatchExpectedLength: undefined,
      snapshotStatus: undefined,
      action: 'reject-unsupported-width-mode',
    },
    {
      mode: 'validate-set-args',
      hasValidSlot: true,
      hasOptionSyntaxError: false,
      widthModeSupported: true,
      optionArgsMatchExpectedLength: false,
      snapshotStatus: undefined,
      action: 'reject-unexpected-extra-args',
    },
    {
      mode: 'validate-set-args',
      hasValidSlot: true,
      hasOptionSyntaxError: false,
      widthModeSupported: true,
      optionArgsMatchExpectedLength: true,
      snapshotStatus: undefined,
      action: 'admit-slot-set',
    },
    {
      mode: 'preview-snapshot',
      hasValidSlot: undefined,
      hasOptionSyntaxError: undefined,
      widthModeSupported: undefined,
      optionArgsMatchExpectedLength: undefined,
      snapshotStatus: 'failed',
      action: 'print-preview-failed',
    },
    {
      mode: 'preview-snapshot',
      hasValidSlot: undefined,
      hasOptionSyntaxError: undefined,
      widthModeSupported: undefined,
      optionArgsMatchExpectedLength: undefined,
      snapshotStatus: 'unavailable',
      action: 'print-preview-unavailable',
    },
    {
      mode: 'preview-snapshot',
      hasValidSlot: undefined,
      hasOptionSyntaxError: undefined,
      widthModeSupported: undefined,
      optionArgsMatchExpectedLength: undefined,
      snapshotStatus: 'available',
      action: 'render-ansi-preview',
    },
  ]);

export interface CliSlotSetAndPreviewHotInput {
  readonly mode: CliSlotSetAndPreviewMode;
  readonly hasValidSlot: boolean;
  readonly hasOptionSyntaxError: boolean;
  readonly widthModeSupported: boolean;
  readonly optionArgsLength: number;
  readonly expectedOptionArgsLength: number;
  readonly snapshotStatus?: 'available' | 'failed' | 'unavailable';
}

interface ClassifiedSlotSetAndPreviewFacts {
  readonly mode: CliSlotSetAndPreviewMode;
  readonly hasValidSlot: boolean;
  readonly hasOptionSyntaxError: boolean;
  readonly widthModeSupported: boolean;
  readonly optionArgsMatchExpectedLength: boolean;
  readonly snapshotStatus: 'available' | 'failed' | 'unavailable';
}

export const CLI_SLOT_SET_AND_PREVIEW_CHIPS: WasmCliSlotCliChip<
  readonly CliSlotSetAndPreviewRow[],
  CliSlotSetAndPreviewHotInput,
  CliSlotSetAndPreviewAction
> = {
  run(table, input) {
    return matchPolicyTable<CliSlotSetAndPreviewAction>({
      table,
      input,
      factExprs: {
        mode: { $get: 'input.mode' },
        hasValidSlot: { $get: 'input.hasValidSlot' },
        hasOptionSyntaxError: { $get: 'input.hasOptionSyntaxError' },
        widthModeSupported: { $get: 'input.widthModeSupported' },
        optionArgsMatchExpectedLength: {
          $eq: [{ $get: 'input.optionArgsLength' }, { $get: 'input.expectedOptionArgsLength' }],
        },
        snapshotStatus: {
          $if: [
            { $ne: [{ $get: 'input.snapshotStatus' }, null] },
            { $get: 'input.snapshotStatus' },
            'available',
          ],
        },
      },
      scalarField: 'action',
    });
  },
};
