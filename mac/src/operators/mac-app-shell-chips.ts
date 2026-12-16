import {
  bindTypedChips,
  chip,
  decideRow,
  type CompositeChip,
} from '@zterm/shared';

// ---------------------------------------------------------------------------
// 1. Mac Shell OTA Install Progress Policy
//    Chip Spec §2.1 Cold Slot = readonly MacShellOtaProgressRow[]
// ---------------------------------------------------------------------------

export type MacShellOtaPhase =
  | 'downloading'
  | 'extracting'
  | 'installing'
  | 'restarting';

export type MacShellOtaFsmEventKind =
  | 'DOWNLOAD_PROGRESS'
  | 'DOWNLOAD_COMPLETE'
  | 'EXTRACT_COMPLETE'
  | 'INSTALL_COMPLETE'
  | null;

export type MacShellOtaLabelFormat =
  | 'downloading-percent'
  | 'downloading-megabytes'
  | 'downloading-generic'
  | 'static-label';

export interface MacShellOtaProgressRow {
  readonly phase: MacShellOtaPhase;
  readonly hasNumericPercent: boolean | undefined;
  readonly hasPositiveBytes: boolean | undefined;
  readonly labelFormat: MacShellOtaLabelFormat;
  readonly staticLabel: string;
  readonly fsmEventKind: MacShellOtaFsmEventKind;
}

// @table:decisions module=mac_app_shell_chips object=MacShellOtaInstallProgressPolicy
export const MAC_SHELL_OTA_PROGRESS_TABLE: readonly MacShellOtaProgressRow[] =
  Object.freeze([
    {
      phase: 'downloading',
      hasNumericPercent: true,
      hasPositiveBytes: undefined,
      labelFormat: 'downloading-percent',
      staticLabel: '下载中…',
      fsmEventKind: 'DOWNLOAD_PROGRESS',
    },
    {
      phase: 'downloading',
      hasNumericPercent: false,
      hasPositiveBytes: true,
      labelFormat: 'downloading-megabytes',
      staticLabel: '下载中…',
      fsmEventKind: null,
    },
    {
      phase: 'downloading',
      hasNumericPercent: false,
      hasPositiveBytes: false,
      labelFormat: 'downloading-generic',
      staticLabel: '下载中…',
      fsmEventKind: null,
    },
    {
      phase: 'extracting',
      hasNumericPercent: undefined,
      hasPositiveBytes: undefined,
      labelFormat: 'static-label',
      staticLabel: '解压中…',
      fsmEventKind: 'DOWNLOAD_COMPLETE',
    },
    {
      phase: 'installing',
      hasNumericPercent: undefined,
      hasPositiveBytes: undefined,
      labelFormat: 'static-label',
      staticLabel: '安装中…',
      fsmEventKind: 'EXTRACT_COMPLETE',
    },
    {
      phase: 'restarting',
      hasNumericPercent: undefined,
      hasPositiveBytes: undefined,
      labelFormat: 'static-label',
      staticLabel: '正在自动重启…',
      fsmEventKind: 'INSTALL_COMPLETE',
    },
  ]);

export interface MacShellOtaProgressHotInput {
  readonly phase: MacShellOtaPhase;
  readonly percent?: number;
  readonly receivedBytes?: number;
}

interface ClassifiedMacShellOtaProgressFacts {
  readonly phase: MacShellOtaPhase;
  readonly hasNumericPercent: boolean;
  readonly hasPositiveBytes: boolean;
  readonly percentValue: number | null;
  readonly receivedMegabytesText: string;
}

export interface MacShellOtaProgressOutput {
  readonly label: string;
  readonly fsmEventKind: MacShellOtaFsmEventKind;
  readonly percent: number | null;
}

export const MAC_SHELL_OTA_PROGRESS_CHIPS: CompositeChip<
  readonly MacShellOtaProgressRow[],
  MacShellOtaProgressHotInput,
  MacShellOtaProgressOutput
> = bindTypedChips(
  'mac_app_shell.ota_progress.chips',
  'mac_ota_progress_sample_facts',
  'mac_ota_progress_projection',
  [
    chip<
      readonly MacShellOtaProgressRow[],
      MacShellOtaProgressHotInput,
      ClassifiedMacShellOtaProgressFacts
    >(
      'classify_mac_ota_progress_sample',
      'mac_ota_progress_sample_facts',
      'classified_mac_ota_progress_facts',
      'Pure',
      (_table, input) => {
        const hasNumericPercent = typeof input.percent === 'number';
        const receivedBytes =
          typeof input.receivedBytes === 'number' ? input.receivedBytes : 0;
        const hasPositiveBytes = receivedBytes > 0;
        return {
          phase: input.phase,
          hasNumericPercent,
          hasPositiveBytes,
          percentValue: hasNumericPercent ? input.percent! : null,
          receivedMegabytesText: hasPositiveBytes
            ? (receivedBytes / (1024 * 1024)).toFixed(1)
            : '0.0',
        };
      },
    ),
    chip<
      readonly MacShellOtaProgressRow[],
      ClassifiedMacShellOtaProgressFacts,
      MacShellOtaProgressOutput
    >(
      'decide_mac_ota_progress_projection',
      'classified_mac_ota_progress_facts',
      'mac_ota_progress_projection',
      'Pure',
      (table, facts) => {
        const row = decideRow(
          table,
          (candidate) =>
            candidate.phase === facts.phase
            && (
              candidate.hasNumericPercent === undefined
              || candidate.hasNumericPercent === facts.hasNumericPercent
            )
            && (
              candidate.hasPositiveBytes === undefined
              || candidate.hasPositiveBytes === facts.hasPositiveBytes
            ),
        );
        const label =
          row.labelFormat === 'downloading-percent'
            ? `下载中 ${facts.percentValue}%`
            : row.labelFormat === 'downloading-megabytes'
              ? `下载中 ${facts.receivedMegabytesText}MB`
              : row.staticLabel;
        return {
          label,
          fsmEventKind: row.fsmEventKind,
          percent: row.fsmEventKind === 'DOWNLOAD_PROGRESS' ? facts.percentValue : null,
        };
      },
    ),
  ],
);

// ---------------------------------------------------------------------------
// 2. Mac Shell OTA Check Outcome Policy
//    Chip Spec §2.1 Cold Slot = readonly MacShellOtaCheckOutcomeRow[]
// ---------------------------------------------------------------------------

export type MacShellOtaCheckAction =
  | 'apply-check-available'
  | 'apply-fail'
  | 'apply-up-to-date'
  | 'retain-base-memory';

export interface MacShellOtaCheckOutcomeRow {
  readonly isUpdateAvailableWithPackage: boolean;
  readonly manual: boolean | undefined;
  readonly isErrorStatus: boolean | undefined;
  readonly action: MacShellOtaCheckAction;
}

// @table:decisions module=mac_app_shell_chips object=MacShellOtaCheckOutcomePolicy
export const MAC_SHELL_OTA_CHECK_OUTCOME_TABLE: readonly MacShellOtaCheckOutcomeRow[] =
  Object.freeze([
    {
      isUpdateAvailableWithPackage: true,
      manual: undefined,
      isErrorStatus: undefined,
      action: 'apply-check-available',
    },
    {
      isUpdateAvailableWithPackage: false,
      manual: true,
      isErrorStatus: true,
      action: 'apply-fail',
    },
    {
      isUpdateAvailableWithPackage: false,
      manual: true,
      isErrorStatus: false,
      action: 'apply-up-to-date',
    },
    {
      isUpdateAvailableWithPackage: false,
      manual: false,
      isErrorStatus: undefined,
      action: 'retain-base-memory',
    },
  ]);

export interface MacShellOtaCheckOutcomeHotInput {
  readonly status: 'up-to-date' | 'update-available' | 'error';
  readonly hasLatestPackage: boolean;
  readonly manual: boolean;
}

interface ClassifiedMacShellOtaCheckFacts {
  readonly isUpdateAvailableWithPackage: boolean;
  readonly manual: boolean;
  readonly isErrorStatus: boolean;
}

export const MAC_SHELL_OTA_CHECK_OUTCOME_CHIPS: CompositeChip<
  readonly MacShellOtaCheckOutcomeRow[],
  MacShellOtaCheckOutcomeHotInput,
  MacShellOtaCheckAction
> = bindTypedChips(
  'mac_app_shell.ota_check_outcome.chips',
  'mac_ota_check_response_facts',
  'mac_ota_check_action',
  [
    chip<
      readonly MacShellOtaCheckOutcomeRow[],
      MacShellOtaCheckOutcomeHotInput,
      ClassifiedMacShellOtaCheckFacts
    >(
      'classify_mac_ota_check_response',
      'mac_ota_check_response_facts',
      'classified_mac_ota_check_facts',
      'Pure',
      (_table, input) => ({
        isUpdateAvailableWithPackage:
          input.status === 'update-available' && input.hasLatestPackage,
        manual: input.manual,
        isErrorStatus: input.status === 'error',
      }),
    ),
    chip<
      readonly MacShellOtaCheckOutcomeRow[],
      ClassifiedMacShellOtaCheckFacts,
      MacShellOtaCheckAction
    >(
      'decide_mac_ota_check_action',
      'classified_mac_ota_check_facts',
      'mac_ota_check_action',
      'Pure',
      (table, facts) =>
        decideRow(
          table,
          (candidate) =>
            candidate.isUpdateAvailableWithPackage
              === facts.isUpdateAvailableWithPackage
            && (candidate.manual === undefined || candidate.manual === facts.manual)
            && (
              candidate.isErrorStatus === undefined
              || candidate.isErrorStatus === facts.isErrorStatus
            ),
        ).action,
    ),
  ],
);

// ---------------------------------------------------------------------------
// 3. Mac Shell Layout Restore Disposition Policy
//    Chip Spec §2.1 Cold Slot = readonly MacShellRestoreDispositionRow[]
// ---------------------------------------------------------------------------

export type MacShellRestoreDisposition =
  | 'clear-empty-restore'
  | 'pause-all-and-prompt'
  | 'pause-all-silent'
  | 'auto-restore-checked';

export interface MacShellRestoreDispositionRow {
  readonly hasRestorableItems: boolean;
  readonly shouldPrompt: boolean | undefined;
  readonly isManualRestoreMode: boolean | undefined;
  readonly disposition: MacShellRestoreDisposition;
}

// @table:decisions module=mac_app_shell_chips object=MacShellLayoutRestoreDisposition
export const MAC_SHELL_RESTORE_DISPOSITION_TABLE: readonly MacShellRestoreDispositionRow[] =
  Object.freeze([
    {
      hasRestorableItems: false,
      shouldPrompt: undefined,
      isManualRestoreMode: undefined,
      disposition: 'clear-empty-restore',
    },
    {
      hasRestorableItems: true,
      shouldPrompt: true,
      isManualRestoreMode: undefined,
      disposition: 'pause-all-and-prompt',
    },
    {
      hasRestorableItems: true,
      shouldPrompt: false,
      isManualRestoreMode: true,
      disposition: 'pause-all-silent',
    },
    {
      hasRestorableItems: true,
      shouldPrompt: false,
      isManualRestoreMode: false,
      disposition: 'auto-restore-checked',
    },
  ]);

export interface MacShellRestoreDispositionHotInput {
  readonly restorableCount: number;
  readonly shouldPrompt: boolean;
  readonly startupRestoreMode?: string | null;
}

interface ClassifiedMacShellRestoreFacts {
  readonly hasRestorableItems: boolean;
  readonly shouldPrompt: boolean;
  readonly isManualRestoreMode: boolean;
}

export const MAC_SHELL_RESTORE_DISPOSITION_CHIPS: CompositeChip<
  readonly MacShellRestoreDispositionRow[],
  MacShellRestoreDispositionHotInput,
  MacShellRestoreDisposition
> = bindTypedChips(
  'mac_app_shell.restore_disposition.chips',
  'mac_layout_restore_facts',
  'mac_layout_restore_disposition',
  [
    chip<
      readonly MacShellRestoreDispositionRow[],
      MacShellRestoreDispositionHotInput,
      ClassifiedMacShellRestoreFacts
    >(
      'classify_mac_layout_restore_facts',
      'mac_layout_restore_facts',
      'classified_mac_layout_restore_facts',
      'Pure',
      (_table, input) => ({
        hasRestorableItems: input.restorableCount > 0,
        shouldPrompt: input.shouldPrompt,
        isManualRestoreMode: input.startupRestoreMode === 'manual',
      }),
    ),
    chip<
      readonly MacShellRestoreDispositionRow[],
      ClassifiedMacShellRestoreFacts,
      MacShellRestoreDisposition
    >(
      'decide_mac_layout_restore_disposition',
      'classified_mac_layout_restore_facts',
      'mac_layout_restore_disposition',
      'Pure',
      (table, facts) =>
        decideRow(
          table,
          (candidate) =>
            candidate.hasRestorableItems === facts.hasRestorableItems
            && (
              candidate.shouldPrompt === undefined
              || candidate.shouldPrompt === facts.shouldPrompt
            )
            && (
              candidate.isManualRestoreMode === undefined
              || candidate.isManualRestoreMode === facts.isManualRestoreMode
            ),
        ).disposition,
    ),
  ],
);

// ---------------------------------------------------------------------------
// 4. Mac Shell Host Draft Save Route
//    Chip Spec §2.1 Cold Slot = readonly MacShellDraftSaveRouteRow[]
// ---------------------------------------------------------------------------

export type MacShellDraftSaveAction =
  | 'reject-missing-endpoint'
  | 'update-host-and-open-connection'
  | 'update-host-and-close-launcher'
  | 'create-host-and-open-connection'
  | 'create-host-and-close-launcher';

export interface MacShellDraftSaveRouteRow {
  readonly hasRequiredEndpointAndSession: boolean;
  readonly isEditingExistingHost: boolean | undefined;
  readonly connectAfterSave: boolean | undefined;
  readonly action: MacShellDraftSaveAction;
}

// @table:decisions module=mac_app_shell_chips object=MacShellHostDraftSaveRoute
export const MAC_SHELL_DRAFT_SAVE_ROUTE_TABLE: readonly MacShellDraftSaveRouteRow[] =
  Object.freeze([
    {
      hasRequiredEndpointAndSession: false,
      isEditingExistingHost: undefined,
      connectAfterSave: undefined,
      action: 'reject-missing-endpoint',
    },
    {
      hasRequiredEndpointAndSession: true,
      isEditingExistingHost: true,
      connectAfterSave: true,
      action: 'update-host-and-open-connection',
    },
    {
      hasRequiredEndpointAndSession: true,
      isEditingExistingHost: true,
      connectAfterSave: false,
      action: 'update-host-and-close-launcher',
    },
    {
      hasRequiredEndpointAndSession: true,
      isEditingExistingHost: false,
      connectAfterSave: true,
      action: 'create-host-and-open-connection',
    },
    {
      hasRequiredEndpointAndSession: true,
      isEditingExistingHost: false,
      connectAfterSave: false,
      action: 'create-host-and-close-launcher',
    },
  ]);

export interface MacShellDraftSaveRouteHotInput {
  readonly bridgeHost: string;
  readonly sessionName: string;
  readonly editingHostId?: string | null;
  readonly connectAfterSave: boolean;
}

interface ClassifiedMacShellDraftSaveFacts {
  readonly hasRequiredEndpointAndSession: boolean;
  readonly isEditingExistingHost: boolean;
  readonly connectAfterSave: boolean;
}

export const MAC_SHELL_DRAFT_SAVE_ROUTE_CHIPS: CompositeChip<
  readonly MacShellDraftSaveRouteRow[],
  MacShellDraftSaveRouteHotInput,
  MacShellDraftSaveAction
> = bindTypedChips(
  'mac_app_shell.draft_save_route.chips',
  'mac_host_draft_save_facts',
  'mac_host_draft_save_action',
  [
    chip<
      readonly MacShellDraftSaveRouteRow[],
      MacShellDraftSaveRouteHotInput,
      ClassifiedMacShellDraftSaveFacts
    >(
      'classify_mac_host_draft_save_facts',
      'mac_host_draft_save_facts',
      'classified_mac_host_draft_save_facts',
      'Pure',
      (_table, input) => ({
        hasRequiredEndpointAndSession:
          input.bridgeHost.trim().length > 0 && input.sessionName.trim().length > 0,
        isEditingExistingHost:
          typeof input.editingHostId === 'string'
          && input.editingHostId.trim().length > 0,
        connectAfterSave: input.connectAfterSave,
      }),
    ),
    chip<
      readonly MacShellDraftSaveRouteRow[],
      ClassifiedMacShellDraftSaveFacts,
      MacShellDraftSaveAction
    >(
      'decide_mac_host_draft_save_action',
      'classified_mac_host_draft_save_facts',
      'mac_host_draft_save_action',
      'Pure',
      (table, facts) =>
        decideRow(
          table,
          (candidate) =>
            candidate.hasRequiredEndpointAndSession
              === facts.hasRequiredEndpointAndSession
            && (
              candidate.isEditingExistingHost === undefined
              || candidate.isEditingExistingHost === facts.isEditingExistingHost
            )
            && (
              candidate.connectAfterSave === undefined
              || candidate.connectAfterSave === facts.connectAfterSave
            ),
        ).action,
    ),
  ],
);
