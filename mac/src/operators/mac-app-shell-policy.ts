// @policy-table


import { evalNetworkWasm } from '@zterm/shared';

interface WasmMacChip<TTable, TInput, TOutput> {
  run(table: TTable, input: TInput): TOutput;
}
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

// @table:decisions module=mac_app_shell_policy object=MacShellOtaInstallProgressPolicy
export const MAC_SHELL_OTA_PROGRESS_TABLE: readonly MacShellOtaProgressRow[] = Object.freeze([
  { phase: 'downloading', hasNumericPercent: true, hasPositiveBytes: undefined, labelFormat: 'downloading-percent', staticLabel: '下载中…', fsmEventKind: 'DOWNLOAD_PROGRESS' },
  { phase: 'downloading', hasNumericPercent: false, hasPositiveBytes: true, labelFormat: 'downloading-megabytes', staticLabel: '下载中…', fsmEventKind: null },
  { phase: 'downloading', hasNumericPercent: false, hasPositiveBytes: false, labelFormat: 'downloading-generic', staticLabel: '下载中…', fsmEventKind: null },
  { phase: 'extracting', hasNumericPercent: undefined, hasPositiveBytes: undefined, labelFormat: 'static-label', staticLabel: '解压中…', fsmEventKind: 'DOWNLOAD_COMPLETE' },
  { phase: 'installing', hasNumericPercent: undefined, hasPositiveBytes: undefined, labelFormat: 'static-label', staticLabel: '安装中…', fsmEventKind: 'EXTRACT_COMPLETE' },
  { phase: 'restarting', hasNumericPercent: undefined, hasPositiveBytes: undefined, labelFormat: 'static-label', staticLabel: '正在自动重启…', fsmEventKind: 'INSTALL_COMPLETE' },
]);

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

export const MAC_SHELL_OTA_PROGRESS_CHIPS: WasmMacChip<
  readonly MacShellOtaProgressRow[],
  MacShellOtaProgressHotInput,
  MacShellOtaProgressOutput
> = {
    run(table, input) {
      return evalNetworkWasm<{ table: readonly MacShellOtaProgressRow[]; input: MacShellOtaProgressHotInput }, MacShellOtaProgressOutput>('mac_mac_app_shell_ota_progress', { table, input });
    },
  };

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

// @table:decisions module=mac_app_shell_policy object=MacShellOtaCheckOutcomePolicy
export const MAC_SHELL_OTA_CHECK_OUTCOME_TABLE: readonly MacShellOtaCheckOutcomeRow[] = Object.freeze([
  { isUpdateAvailableWithPackage: true, manual: undefined, isErrorStatus: undefined, action: 'apply-check-available' },
  { isUpdateAvailableWithPackage: false, manual: true, isErrorStatus: true, action: 'apply-fail' },
  { isUpdateAvailableWithPackage: false, manual: true, isErrorStatus: false, action: 'apply-up-to-date' },
  { isUpdateAvailableWithPackage: false, manual: false, isErrorStatus: undefined, action: 'retain-base-memory' },
]);

export interface MacShellOtaCheckOutcomeHotInput {
  readonly status: 'up-to-date' | 'update-available' | 'error';
  readonly hasLatestPackage: boolean;
  readonly manual: boolean;
}

export const MAC_SHELL_OTA_CHECK_OUTCOME_CHIPS: WasmMacChip<
  readonly MacShellOtaCheckOutcomeRow[],
  MacShellOtaCheckOutcomeHotInput,
  MacShellOtaCheckAction
> = {
    run(table, input) {
      return evalNetworkWasm<{ table: readonly MacShellOtaCheckOutcomeRow[]; input: MacShellOtaCheckOutcomeHotInput }, MacShellOtaCheckAction>('mac_mac_app_shell_ota_check_outcome', { table, input });
    },
  };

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

// @table:decisions module=mac_app_shell_policy object=MacShellLayoutRestoreDisposition
export const MAC_SHELL_RESTORE_DISPOSITION_TABLE: readonly MacShellRestoreDispositionRow[] = Object.freeze([
  { hasRestorableItems: false, shouldPrompt: undefined, isManualRestoreMode: undefined, disposition: 'clear-empty-restore' },
  { hasRestorableItems: true, shouldPrompt: true, isManualRestoreMode: undefined, disposition: 'pause-all-and-prompt' },
  { hasRestorableItems: true, shouldPrompt: false, isManualRestoreMode: true, disposition: 'pause-all-silent' },
  { hasRestorableItems: true, shouldPrompt: false, isManualRestoreMode: false, disposition: 'auto-restore-checked' },
]);

export interface MacShellRestoreDispositionHotInput {
  readonly restorableCount: number;
  readonly shouldPrompt: boolean;
  readonly startupRestoreMode?: string | null;
}

export const MAC_SHELL_RESTORE_DISPOSITION_CHIPS: WasmMacChip<
  readonly MacShellRestoreDispositionRow[],
  MacShellRestoreDispositionHotInput,
  MacShellRestoreDisposition
> = {
    run(table, input) {
      return evalNetworkWasm<{ table: readonly MacShellRestoreDispositionRow[]; input: MacShellRestoreDispositionHotInput }, MacShellRestoreDisposition>('mac_mac_app_shell_restore_disposition', { table, input });
    },
  };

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

// @table:decisions module=mac_app_shell_policy object=MacShellHostDraftSaveRoute
export const MAC_SHELL_DRAFT_SAVE_ROUTE_TABLE: readonly MacShellDraftSaveRouteRow[] = Object.freeze([
  { hasRequiredEndpointAndSession: false, isEditingExistingHost: undefined, connectAfterSave: undefined, action: 'reject-missing-endpoint' },
  { hasRequiredEndpointAndSession: true, isEditingExistingHost: true, connectAfterSave: true, action: 'update-host-and-open-connection' },
  { hasRequiredEndpointAndSession: true, isEditingExistingHost: true, connectAfterSave: false, action: 'update-host-and-close-launcher' },
  { hasRequiredEndpointAndSession: true, isEditingExistingHost: false, connectAfterSave: true, action: 'create-host-and-open-connection' },
  { hasRequiredEndpointAndSession: true, isEditingExistingHost: false, connectAfterSave: false, action: 'create-host-and-close-launcher' },
]);

export interface MacShellDraftSaveRouteHotInput {
  readonly bridgeHost: string;
  readonly sessionName: string;
  readonly editingHostId?: string | null;
  readonly connectAfterSave: boolean;
}

export const MAC_SHELL_DRAFT_SAVE_ROUTE_CHIPS: WasmMacChip<
  readonly MacShellDraftSaveRouteRow[],
  MacShellDraftSaveRouteHotInput,
  MacShellDraftSaveAction
> = {
    run(table, input) {
      return evalNetworkWasm<{ table: readonly MacShellDraftSaveRouteRow[]; input: MacShellDraftSaveRouteHotInput }, MacShellDraftSaveAction>('mac_mac_app_shell_draft_save_route', { table, input });
    },
  };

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

// @table:decisions module=mac_app_shell_policy object=MacShellTabRuntimeEnsurePolicy
export const MAC_SHELL_TAB_RUNTIME_ENSURE_TABLE: readonly MacShellTabRuntimeEnsureRow[] = Object.freeze([
  { hasRuntimeKey: false, tabKindCategory: undefined, hasTargetPayload: undefined, action: 'reject-no-runtime', connectionPlane: null },
  { hasRuntimeKey: true, tabKindCategory: 'local-tmux', hasTargetPayload: true, action: 'admit-local-tmux', connectionPlane: null },
  { hasRuntimeKey: true, tabKindCategory: 'local-tmux', hasTargetPayload: false, action: 'reject-missing-tmux-session', connectionPlane: null },
  { hasRuntimeKey: true, tabKindCategory: 'remote-stream', hasTargetPayload: true, action: 'admit-remote-control-only', connectionPlane: 'control-only' },
  { hasRuntimeKey: true, tabKindCategory: 'remote-stream', hasTargetPayload: false, action: 'reject-unsupported-kind', connectionPlane: null },
  { hasRuntimeKey: true, tabKindCategory: 'connection', hasTargetPayload: true, action: 'admit-remote-terminal', connectionPlane: 'terminal' },
  { hasRuntimeKey: true, tabKindCategory: 'connection', hasTargetPayload: false, action: 'reject-unsupported-kind', connectionPlane: null },
  { hasRuntimeKey: true, tabKindCategory: 'other', hasTargetPayload: undefined, action: 'reject-unsupported-kind', connectionPlane: null },
]);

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

export const MAC_SHELL_TAB_RUNTIME_ENSURE_CHIPS: WasmMacChip<
  readonly MacShellTabRuntimeEnsureRow[],
  MacShellTabRuntimeEnsureHotInput,
  MacShellTabRuntimeEnsureOutput
> = {
    run(table, input) {
      return evalNetworkWasm<{ table: readonly MacShellTabRuntimeEnsureRow[]; input: MacShellTabRuntimeEnsureHotInput }, MacShellTabRuntimeEnsureOutput>('mac_mac_app_shell_tab_runtime_ensure', { table, input });
    },
  };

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

// @table:decisions module=mac_app_shell_policy object=MacShellSharedWorkspaceRoutePolicy
export const MAC_SHELL_SHARED_WORKSPACE_ROUTE_TABLE: readonly MacShellSharedWorkspaceRouteRow[] = Object.freeze([
  { hasStorage: false, isSaveAction: undefined, hasSavedProfile: undefined, routeAction: 'reject-no-storage', statusMessage: '当前环境不支持本地存储。' },
  { hasStorage: true, isSaveAction: true, hasSavedProfile: undefined, routeAction: 'export-and-save-profile', statusMessage: '已保存当前应用标签页的共享工作台。' },
  { hasStorage: true, isSaveAction: false, hasSavedProfile: false, routeAction: 'reject-missing-profile', statusMessage: '还没有已保存的共享工作台。' },
  { hasStorage: true, isSaveAction: false, hasSavedProfile: true, routeAction: 'restore-saved-profile', statusMessage: '已恢复当前应用标签页的共享工作台。' },
]);

export interface MacShellSharedWorkspaceRouteInput {
  readonly action: 'save' | 'restore';
  readonly hasStorage: boolean;
  readonly hasSavedProfile: boolean;
}

export interface MacShellSharedWorkspaceRouteOutput {
  readonly routeAction: MacShellSharedWorkspaceAction;
  readonly statusMessage: string;
}

export const MAC_SHELL_SHARED_WORKSPACE_ROUTE_CHIPS: WasmMacChip<
  readonly MacShellSharedWorkspaceRouteRow[],
  MacShellSharedWorkspaceRouteInput,
  MacShellSharedWorkspaceRouteOutput
> = {
    run(table, input) {
      return evalNetworkWasm<{ table: readonly MacShellSharedWorkspaceRouteRow[]; input: MacShellSharedWorkspaceRouteInput }, MacShellSharedWorkspaceRouteOutput>('mac_mac_app_shell_shared_workspace_route', { table, input });
    },
  };
