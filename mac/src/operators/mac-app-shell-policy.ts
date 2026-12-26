import { MAC_SHELL_OTA_PROGRESS_TABLE, MAC_SHELL_OTA_CHECK_OUTCOME_TABLE, MAC_SHELL_RESTORE_DISPOSITION_TABLE, MAC_SHELL_DRAFT_SAVE_ROUTE_TABLE, MAC_SHELL_TAB_RUNTIME_ENSURE_TABLE, MAC_SHELL_SHARED_WORKSPACE_ROUTE_TABLE } from './mac-app-shell-policy.tables.generated';
// @policy-table


import { networkWasmChip } from '@zterm/shared';

// 1. Mac Shell OTA Install Progress Policy (4-Slot CompositeChip)
export type MacShellOtaPhase = 'downloading' | 'extracting' | 'installing' | 'restarting';
export type MacShellOtaFsmEventKind = 'DOWNLOAD_PROGRESS' | 'DOWNLOAD_COMPLETE' | 'EXTRACT_COMPLETE' | 'INSTALL_COMPLETE' | null;
export type MacShellOtaLabelFormat = 'downloading-percent' | 'downloading-megabytes' | 'downloading-generic' | 'static-label';

export interface MacShellOtaProgressRow {
  readonly phase: MacShellOtaPhase;
  readonly hasNumericPercent: boolean | undefined;
  readonly hasPositiveBytes: boolean | undefined;
  readonly labelFormat: MacShellOtaLabelFormat;
  readonly staticLabel: string;
  readonly fsmEventKind: MacShellOtaFsmEventKind;
}


export interface MacShellOtaProgressHotInput {
  readonly phase: MacShellOtaPhase;
  readonly percent?: number;
  readonly receivedBytes?: number;
}

export interface MacShellOtaProgressOutput {
  readonly label: string;
  readonly fsmEventKind: MacShellOtaFsmEventKind;
  readonly percent: number | null;
}

export const MAC_SHELL_OTA_PROGRESS_CHIPS = networkWasmChip<readonly MacShellOtaProgressRow[], MacShellOtaProgressHotInput, MacShellOtaProgressOutput>('mac_mac_app_shell_ota_progress');;

export function decideMacShellOtaProgress(
  table: readonly MacShellOtaProgressRow[],
  input: MacShellOtaProgressHotInput,
): MacShellOtaProgressOutput {
  return MAC_SHELL_OTA_PROGRESS_CHIPS.run(table, input);
}

// 2. Mac Shell OTA Check Outcome Policy (4-Slot CompositeChip)
export type MacShellOtaCheckAction = 'apply-check-available' | 'apply-fail' | 'apply-up-to-date' | 'retain-base-memory';

export interface MacShellOtaCheckOutcomeRow {
  readonly isUpdateAvailableWithPackage: boolean;
  readonly manual: boolean | undefined;
  readonly isErrorStatus: boolean | undefined;
  readonly action: MacShellOtaCheckAction;
}


export interface MacShellOtaCheckOutcomeHotInput {
  readonly status: 'up-to-date' | 'update-available' | 'error';
  readonly hasLatestPackage: boolean;
  readonly manual: boolean;
}

export const MAC_SHELL_OTA_CHECK_OUTCOME_CHIPS = networkWasmChip<readonly MacShellOtaCheckOutcomeRow[], MacShellOtaCheckOutcomeHotInput, MacShellOtaCheckAction>('mac_mac_app_shell_ota_check_outcome');;

export function decideMacShellOtaCheckOutcome(
  table: readonly MacShellOtaCheckOutcomeRow[],
  input: MacShellOtaCheckOutcomeHotInput,
): MacShellOtaCheckAction {
  return MAC_SHELL_OTA_CHECK_OUTCOME_CHIPS.run(table, input);
}

// 3. Mac Shell Layout Restore Disposition Policy (4-Slot CompositeChip)
export type MacShellRestoreDisposition =
  | 'clear-empty-restore' | 'pause-all-and-prompt' | 'pause-all-silent' | 'auto-restore-checked';

export interface MacShellRestoreDispositionRow {
  readonly hasRestorableItems: boolean;
  readonly shouldPrompt: boolean | undefined;
  readonly isManualRestoreMode: boolean | undefined;
  readonly disposition: MacShellRestoreDisposition;
}


export interface MacShellRestoreDispositionHotInput {
  readonly restorableCount: number;
  readonly shouldPrompt: boolean;
  readonly startupRestoreMode?: string | null;
}

export const MAC_SHELL_RESTORE_DISPOSITION_CHIPS = networkWasmChip<readonly MacShellRestoreDispositionRow[], MacShellRestoreDispositionHotInput, MacShellRestoreDisposition>('mac_mac_app_shell_restore_disposition');;

export function decideMacShellRestoreDisposition(
  table: readonly MacShellRestoreDispositionRow[],
  input: MacShellRestoreDispositionHotInput,
): MacShellRestoreDisposition {
  return MAC_SHELL_RESTORE_DISPOSITION_CHIPS.run(table, input);
}

// 4. Mac Shell Host Draft Save Route (4-Slot CompositeChip)
export type MacShellDraftSaveAction =
  | 'reject-missing-endpoint'
  | 'update-host-and-open-connection' | 'update-host-and-close-launcher'
  | 'create-host-and-open-connection' | 'create-host-and-close-launcher';

export interface MacShellDraftSaveRouteRow {
  readonly hasRequiredEndpointAndSession: boolean;
  readonly isEditingExistingHost: boolean | undefined;
  readonly connectAfterSave: boolean | undefined;
  readonly action: MacShellDraftSaveAction;
}


export interface MacShellDraftSaveRouteHotInput {
  readonly bridgeHost: string;
  readonly sessionName: string;
  readonly editingHostId?: string | null;
  readonly connectAfterSave: boolean;
}

export const MAC_SHELL_DRAFT_SAVE_ROUTE_CHIPS = networkWasmChip<readonly MacShellDraftSaveRouteRow[], MacShellDraftSaveRouteHotInput, MacShellDraftSaveAction>('mac_mac_app_shell_draft_save_route');;

export function decideMacShellDraftSaveRoute(
  table: readonly MacShellDraftSaveRouteRow[],
  input: MacShellDraftSaveRouteHotInput,
): MacShellDraftSaveAction {
  return MAC_SHELL_DRAFT_SAVE_ROUTE_CHIPS.run(table, input);
}

// 5. Mac Shell Tab Runtime Ensure & Connect Eligibility Policy (4-Slot CompositeChip for MacAppShell.tsx)
export type MacShellTabRuntimeEnsureAction =
  | 'reject-no-runtime' | 'admit-local-tmux' | 'reject-missing-tmux-session'
  | 'admit-remote-control-only' | 'admit-remote-terminal' | 'reject-unsupported-kind';

export interface MacShellTabRuntimeEnsureRow {
  readonly hasRuntimeKey: boolean;
  readonly tabKindCategory: 'local-tmux' | 'remote-stream' | 'connection' | 'other' | undefined;
  readonly hasTargetPayload: boolean | undefined;
  readonly action: MacShellTabRuntimeEnsureAction;
  readonly connectionPlane: 'control-only' | 'terminal' | null;
}


export interface MacShellTabRuntimeEnsureHotInput {
  readonly tabKind?: string | null;
  readonly hasRuntimeKey: boolean;
  readonly hasLocalTmuxSession: boolean;
  readonly hasRemoteTarget: boolean;
  readonly activeTabPaused?: boolean;
  readonly isActiveTarget?: boolean;
  readonly isVisibleStream?: boolean;
}

export interface MacShellTabRuntimeEnsureOutput {
  readonly action: MacShellTabRuntimeEnsureAction;
  readonly connectionPlane: 'control-only' | 'terminal' | null;
  readonly shouldConnect: boolean;
}

export const MAC_SHELL_TAB_RUNTIME_ENSURE_CHIPS = networkWasmChip<readonly MacShellTabRuntimeEnsureRow[], MacShellTabRuntimeEnsureHotInput, MacShellTabRuntimeEnsureOutput>('mac_mac_app_shell_tab_runtime_ensure');;

// 6. Mac Shell Shared Workspace Save/Restore Route Policy (4-Slot CompositeChip for MacAppShell.tsx)
export type MacShellSharedWorkspaceAction =
  | 'reject-no-storage' | 'export-and-save-profile' | 'reject-missing-profile' | 'restore-saved-profile';

export interface MacShellSharedWorkspaceRouteRow {
  readonly hasStorage: boolean;
  readonly isSaveAction: boolean | undefined;
  readonly hasSavedProfile: boolean | undefined;
  readonly routeAction: MacShellSharedWorkspaceAction;
  readonly statusMessage: string;
}


export interface MacShellSharedWorkspaceRouteInput {
  readonly action: 'save' | 'restore';
  readonly hasStorage: boolean;
  readonly hasSavedProfile: boolean;
}

export interface MacShellSharedWorkspaceRouteOutput {
  readonly routeAction: MacShellSharedWorkspaceAction;
  readonly statusMessage: string;
}

export const MAC_SHELL_SHARED_WORKSPACE_ROUTE_CHIPS = networkWasmChip<readonly MacShellSharedWorkspaceRouteRow[], MacShellSharedWorkspaceRouteInput, MacShellSharedWorkspaceRouteOutput>('mac_mac_app_shell_shared_workspace_route');;

export { MAC_SHELL_OTA_PROGRESS_TABLE, MAC_SHELL_OTA_CHECK_OUTCOME_TABLE, MAC_SHELL_RESTORE_DISPOSITION_TABLE, MAC_SHELL_DRAFT_SAVE_ROUTE_TABLE, MAC_SHELL_TAB_RUNTIME_ENSURE_TABLE, MAC_SHELL_SHARED_WORKSPACE_ROUTE_TABLE };
