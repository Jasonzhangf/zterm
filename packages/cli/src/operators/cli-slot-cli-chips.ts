import {
  bindTypedChips,
  chip,
  type CompositeChip,
} from '../../../shared/src/fsm/chips.js';
import { decideRow } from '../../../shared/src/fsm/table-engine.js';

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

export const CLI_SLOT_BINDING_PREFLIGHT_CHIPS: CompositeChip<
  readonly CliSlotBindingPreflightRow[],
  CliSlotBindingPreflightHotInput,
  CliSlotBindingPreflightOutput
> = bindTypedChips(
  'cli_slot_cli.binding_preflight.chips',
  'cli_slot_binding_preflight_facts',
  'cli_slot_binding_preflight_plan',
  [
    chip<
      readonly CliSlotBindingPreflightRow[],
      CliSlotBindingPreflightHotInput,
      ClassifiedSlotBindingPreflightFacts
    >(
      'classify_cli_slot_binding_preflight_facts',
      'cli_slot_binding_preflight_facts',
      'classified_cli_slot_binding_preflight_facts',
      'Pure',
      (_table, input) => ({
        stage: input.stage,
        bindingShapeValid:
          input.hasCompleteIdentityStrings
          && input.backendValid
          && input.widthModeValid,
        hasStoredAuth: input.hasStoredAuth,
        authMatchesBinding: input.authMatchesBinding,
        exactServerMatched:
          input.matchingDeviceCount === 1 && input.daemonHostMatches,
      }),
    ),
    chip<
      readonly CliSlotBindingPreflightRow[],
      ClassifiedSlotBindingPreflightFacts,
      CliSlotBindingPreflightOutput
    >(
      'decide_cli_slot_binding_preflight',
      'classified_cli_slot_binding_preflight_facts',
      'cli_slot_binding_preflight_plan',
      'Pure',
      (table, facts) => {
        const row = decideRow(
          table,
          (candidate) =>
            candidate.stage === facts.stage
            && (
              candidate.bindingShapeValid === undefined
              || candidate.bindingShapeValid === facts.bindingShapeValid
            )
            && (
              candidate.hasStoredAuth === undefined
              || candidate.hasStoredAuth === facts.hasStoredAuth
            )
            && (
              candidate.authMatchesBinding === undefined
              || candidate.authMatchesBinding === facts.authMatchesBinding
            )
            && (
              candidate.exactServerMatched === undefined
              || candidate.exactServerMatched === facts.exactServerMatched
            ),
        );
        return {
          outcome: row.outcome,
          errorCode: row.errorCode,
        };
      },
    ),
  ],
);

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

export const CLI_SLOT_LIST_PROJECTION_CHIPS: CompositeChip<
  readonly CliSlotListProjectionRow[],
  CliSlotListProjectionHotInput,
  CliSlotListProjectionOutput
> = bindTypedChips(
  'cli_slot_cli.list_projection.chips',
  'cli_slot_list_projection_facts',
  'cli_slot_list_projection_plan',
  [
    chip<
      readonly CliSlotListProjectionRow[],
      CliSlotListProjectionHotInput,
      CliSlotListProjectionHotInput
    >(
      'classify_cli_slot_list_projection_facts',
      'cli_slot_list_projection_facts',
      'classified_cli_slot_list_projection_facts',
      'Pure',
      (_table, input) => ({
        hasDirectory: input.hasDirectory,
        slotFoundInDirectory: input.slotFoundInDirectory,
        hasDaemon: input.hasDaemon,
        daemonConnected: input.daemonConnected,
        clientConnected: input.clientConnected,
      }),
    ),
    chip<
      readonly CliSlotListProjectionRow[],
      CliSlotListProjectionHotInput,
      CliSlotListProjectionOutput
    >(
      'decide_cli_slot_list_projection',
      'classified_cli_slot_list_projection_facts',
      'cli_slot_list_projection_plan',
      'Pure',
      (table, facts) => {
        const row = decideRow(
          table,
          (candidate) =>
            candidate.hasDirectory === facts.hasDirectory
            && (
              candidate.slotFoundInDirectory === undefined
              || candidate.slotFoundInDirectory === facts.slotFoundInDirectory
            )
            && (
              candidate.hasDaemon === undefined
              || candidate.hasDaemon === facts.hasDaemon
            )
            && (
              candidate.daemonConnected === undefined
              || candidate.daemonConnected === facts.daemonConnected
            ),
        );
        return {
          slotRowMode: row.slotRowMode,
          slotStatusLabel: row.slotStatusLabel,
          daemonBadge: row.daemonBadge,
          clientBadge: facts.clientConnected ? 'client:online' : 'client:offline',
        };
      },
    ),
  ],
);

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

export const CLI_SLOT_SYNC_SCOPE_CHIPS: CompositeChip<
  readonly CliSlotSyncScopeRow[],
  CliSlotSyncScopeHotInput,
  CliSlotSyncScopeOutput
> = bindTypedChips(
  'cli_slot_cli.sync_scope.chips',
  'cli_slot_sync_scope_facts',
  'cli_slot_sync_scope_plan',
  [
    chip<
      readonly CliSlotSyncScopeRow[],
      CliSlotSyncScopeHotInput,
      ClassifiedSlotSyncScopeFacts
    >(
      'classify_cli_slot_sync_scope_facts',
      'cli_slot_sync_scope_facts',
      'classified_cli_slot_sync_scope_facts',
      'Pure',
      (_table, input) => ({
        direction: input.direction,
        isSingleArg: input.argCount === 1,
        firstArgIsAllFlag: input.firstArgIsAllFlag,
        hasValidPositiveSlot:
          input.parsedSlotNumber !== null && input.parsedSlotNumber >= 1,
        hasZeroSyncedCount: input.syncedCount === 0,
      }),
    ),
    chip<
      readonly CliSlotSyncScopeRow[],
      ClassifiedSlotSyncScopeFacts,
      CliSlotSyncScopeOutput
    >(
      'decide_cli_slot_sync_scope',
      'classified_cli_slot_sync_scope_facts',
      'cli_slot_sync_scope_plan',
      'Pure',
      (table, facts) => {
        const row = decideRow(
          table,
          (candidate) =>
            candidate.isSingleArg === facts.isSingleArg
            && (
              candidate.firstArgIsAllFlag === undefined
              || candidate.firstArgIsAllFlag === facts.firstArgIsAllFlag
            )
            && (
              candidate.hasValidPositiveSlot === undefined
              || candidate.hasValidPositiveSlot === facts.hasValidPositiveSlot
            )
            && (
              candidate.direction === undefined
              || candidate.direction === facts.direction
            )
            && (
              candidate.hasZeroSyncedCount === undefined
              || candidate.hasZeroSyncedCount === facts.hasZeroSyncedCount
            ),
        );
        return {
          scopeOutcome: row.scopeOutcome,
          messageTemplate: row.messageTemplate,
        };
      },
    ),
  ],
);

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

export const CLI_SLOT_SET_AND_PREVIEW_CHIPS: CompositeChip<
  readonly CliSlotSetAndPreviewRow[],
  CliSlotSetAndPreviewHotInput,
  CliSlotSetAndPreviewAction
> = bindTypedChips(
  'cli_slot_cli.set_and_preview.chips',
  'cli_slot_set_and_preview_facts',
  'cli_slot_set_and_preview_action',
  [
    chip<
      readonly CliSlotSetAndPreviewRow[],
      CliSlotSetAndPreviewHotInput,
      ClassifiedSlotSetAndPreviewFacts
    >(
      'classify_cli_slot_set_and_preview_facts',
      'cli_slot_set_and_preview_facts',
      'classified_cli_slot_set_and_preview_facts',
      'Pure',
      (_table, input) => ({
        mode: input.mode,
        hasValidSlot: input.hasValidSlot,
        hasOptionSyntaxError: input.hasOptionSyntaxError,
        widthModeSupported: input.widthModeSupported,
        optionArgsMatchExpectedLength:
          input.optionArgsLength === input.expectedOptionArgsLength,
        snapshotStatus: input.snapshotStatus ?? 'available',
      }),
    ),
    chip<
      readonly CliSlotSetAndPreviewRow[],
      ClassifiedSlotSetAndPreviewFacts,
      CliSlotSetAndPreviewAction
    >(
      'decide_cli_slot_set_and_preview_action',
      'classified_cli_slot_set_and_preview_facts',
      'cli_slot_set_and_preview_action',
      'Pure',
      (table, facts) =>
        decideRow(
          table,
          (candidate) =>
            candidate.mode === facts.mode
            && (
              candidate.hasValidSlot === undefined
              || candidate.hasValidSlot === facts.hasValidSlot
            )
            && (
              candidate.hasOptionSyntaxError === undefined
              || candidate.hasOptionSyntaxError === facts.hasOptionSyntaxError
            )
            && (
              candidate.widthModeSupported === undefined
              || candidate.widthModeSupported === facts.widthModeSupported
            )
            && (
              candidate.optionArgsMatchExpectedLength === undefined
              || candidate.optionArgsMatchExpectedLength
                === facts.optionArgsMatchExpectedLength
            )
            && (
              candidate.snapshotStatus === undefined
              || candidate.snapshotStatus === facts.snapshotStatus
            ),
        ).action,
    ),
  ],
);
