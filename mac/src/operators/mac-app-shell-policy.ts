import { bindTypedChips, chip, decideRow, type CompositeChip } from '@zterm/shared';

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

export const MAC_SHELL_OTA_PROGRESS_CHIPS: CompositeChip<
  readonly MacShellOtaProgressRow[],
  MacShellOtaProgressHotInput,
  MacShellOtaProgressOutput
> = bindTypedChips('mac_app_shell.ota_progress.chips', 'ota_progress_input', 'ota_progress_projection', [
  chip<readonly MacShellOtaProgressRow[], MacShellOtaProgressHotInput, {
    readonly phase: MacShellOtaPhase;
    readonly hasNumericPercent: boolean;
    readonly hasPositiveBytes: boolean;
    readonly percentValue: number | null;
    readonly receivedMegabytesText: string;
  }>(
    'classify_mac_ota_progress_facts', 'ota_progress_input', 'classified_ota_progress_facts', 'Pure',
    (_table, input) => {
      const hasNumericPercent = typeof input.percent === 'number';
      const receivedBytes = typeof input.receivedBytes === 'number' ? input.receivedBytes : 0;
      const hasPositiveBytes = receivedBytes > 0;
      return {
        phase: input.phase,
        hasNumericPercent,
        hasPositiveBytes,
        percentValue: hasNumericPercent ? input.percent! : null,
        receivedMegabytesText: hasPositiveBytes ? (receivedBytes / (1024 * 1024)).toFixed(1) : '0.0',
      };
    },
  ),
  chip<readonly MacShellOtaProgressRow[], {
    readonly phase: MacShellOtaPhase;
    readonly hasNumericPercent: boolean;
    readonly hasPositiveBytes: boolean;
    readonly percentValue: number | null;
    readonly receivedMegabytesText: string;
  }, MacShellOtaProgressOutput>(
    'project_mac_ota_progress_output', 'classified_ota_progress_facts', 'ota_progress_projection', 'Pure',
    (table, facts) => {
      const row = decideRow(table, (c) =>
        c.phase === facts.phase
        && (c.hasNumericPercent === undefined || c.hasNumericPercent === facts.hasNumericPercent)
        && (c.hasPositiveBytes === undefined || c.hasPositiveBytes === facts.hasPositiveBytes),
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
]);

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

export const MAC_SHELL_OTA_CHECK_OUTCOME_CHIPS: CompositeChip<
  readonly MacShellOtaCheckOutcomeRow[],
  MacShellOtaCheckOutcomeHotInput,
  MacShellOtaCheckAction
> = bindTypedChips('mac_app_shell.ota_check_outcome.chips', 'ota_check_input', 'ota_check_action', [
  chip<readonly MacShellOtaCheckOutcomeRow[], MacShellOtaCheckOutcomeHotInput, { readonly isUpdateAvailableWithPackage: boolean; readonly manual: boolean; readonly isErrorStatus: boolean }>(
    'classify_mac_ota_check_facts', 'ota_check_input', 'classified_ota_check_facts', 'Pure',
    (_table, input) => ({
      isUpdateAvailableWithPackage: input.status === 'update-available' && input.hasLatestPackage,
      manual: input.manual,
      isErrorStatus: input.status === 'error',
    }),
  ),
  chip<readonly MacShellOtaCheckOutcomeRow[], { readonly isUpdateAvailableWithPackage: boolean; readonly manual: boolean; readonly isErrorStatus: boolean }, MacShellOtaCheckAction>(
    'decide_mac_ota_check_action', 'classified_ota_check_facts', 'ota_check_action', 'Pure',
    (table, facts) => decideRow(table, (c) =>
      c.isUpdateAvailableWithPackage === facts.isUpdateAvailableWithPackage
      && (c.manual === undefined || c.manual === facts.manual)
      && (c.isErrorStatus === undefined || c.isErrorStatus === facts.isErrorStatus),
    ).action,
  ),
]);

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

export const MAC_SHELL_RESTORE_DISPOSITION_CHIPS: CompositeChip<
  readonly MacShellRestoreDispositionRow[],
  MacShellRestoreDispositionHotInput,
  MacShellRestoreDisposition
> = bindTypedChips('mac_app_shell.restore_disposition.chips', 'restore_disposition_input', 'restore_disposition_plan', [
  chip<readonly MacShellRestoreDispositionRow[], MacShellRestoreDispositionHotInput, { readonly hasRestorableItems: boolean; readonly shouldPrompt: boolean; readonly isManualRestoreMode: boolean }>(
    'classify_mac_restore_facts', 'restore_disposition_input', 'classified_restore_facts', 'Pure',
    (_table, input) => ({
      hasRestorableItems: input.restorableCount > 0,
      shouldPrompt: input.shouldPrompt,
      isManualRestoreMode: input.startupRestoreMode === 'manual',
    }),
  ),
  chip<readonly MacShellRestoreDispositionRow[], { readonly hasRestorableItems: boolean; readonly shouldPrompt: boolean; readonly isManualRestoreMode: boolean }, MacShellRestoreDisposition>(
    'decide_mac_restore_disposition', 'classified_restore_facts', 'restore_disposition_plan', 'Pure',
    (table, facts) => decideRow(table, (c) =>
      c.hasRestorableItems === facts.hasRestorableItems
      && (c.shouldPrompt === undefined || c.shouldPrompt === facts.shouldPrompt)
      && (c.isManualRestoreMode === undefined || c.isManualRestoreMode === facts.isManualRestoreMode),
    ).disposition,
  ),
]);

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

export const MAC_SHELL_DRAFT_SAVE_ROUTE_CHIPS: CompositeChip<
  readonly MacShellDraftSaveRouteRow[],
  MacShellDraftSaveRouteHotInput,
  MacShellDraftSaveAction
> = bindTypedChips('mac_app_shell.draft_save_route.chips', 'draft_save_input', 'draft_save_action', [
  chip<readonly MacShellDraftSaveRouteRow[], MacShellDraftSaveRouteHotInput, { readonly hasRequiredEndpointAndSession: boolean; readonly isEditingExistingHost: boolean; readonly connectAfterSave: boolean }>(
    'classify_mac_draft_save_facts', 'draft_save_input', 'classified_draft_save_facts', 'Pure',
    (_table, input) => ({
      hasRequiredEndpointAndSession: input.bridgeHost.trim().length > 0 && input.sessionName.trim().length > 0,
      isEditingExistingHost: typeof input.editingHostId === 'string' && input.editingHostId.trim().length > 0,
      connectAfterSave: input.connectAfterSave,
    }),
  ),
  chip<readonly MacShellDraftSaveRouteRow[], { readonly hasRequiredEndpointAndSession: boolean; readonly isEditingExistingHost: boolean; readonly connectAfterSave: boolean }, MacShellDraftSaveAction>(
    'decide_mac_draft_save_action', 'classified_draft_save_facts', 'draft_save_action', 'Pure',
    (table, facts) => decideRow(table, (c) =>
      c.hasRequiredEndpointAndSession === facts.hasRequiredEndpointAndSession
      && (c.isEditingExistingHost === undefined || c.isEditingExistingHost === facts.isEditingExistingHost)
      && (c.connectAfterSave === undefined || c.connectAfterSave === facts.connectAfterSave),
    ).action,
  ),
]);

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

export const MAC_SHELL_TAB_RUNTIME_ENSURE_CHIPS: CompositeChip<
  readonly MacShellTabRuntimeEnsureRow[],
  MacShellTabRuntimeEnsureHotInput,
  MacShellTabRuntimeEnsureOutput
> = bindTypedChips('mac_app_shell.tab_runtime_ensure.chips', 'tab_runtime_ensure_input', 'tab_runtime_ensure_plan', [
  chip<readonly MacShellTabRuntimeEnsureRow[], MacShellTabRuntimeEnsureHotInput, {
    readonly hasRuntimeKey: boolean;
    readonly tabKindCategory: 'local-tmux' | 'remote-stream' | 'connection' | 'other';
    readonly hasTargetPayload: boolean;
    readonly shouldConnect: boolean;
  }>(
    'classify_mac_tab_runtime_ensure_facts', 'tab_runtime_ensure_input', 'classified_tab_runtime_ensure_facts', 'Pure',
    (_table, input) => {
      const tabKindCategory =
        input.tabKind === 'local-tmux' || input.tabKind === 'remote-stream' || input.tabKind === 'connection'
          ? input.tabKind
          : 'other';
      return {
        hasRuntimeKey: input.hasRuntimeKey,
        tabKindCategory,
        hasTargetPayload: tabKindCategory === 'local-tmux' ? input.hasLocalTmuxSession : input.hasRemoteTarget,
        shouldConnect: Boolean((!input.activeTabPaused && input.isActiveTarget) || input.isVisibleStream),
      };
    },
  ),
  chip<readonly MacShellTabRuntimeEnsureRow[], {
    readonly hasRuntimeKey: boolean;
    readonly tabKindCategory: 'local-tmux' | 'remote-stream' | 'connection' | 'other';
    readonly hasTargetPayload: boolean;
    readonly shouldConnect: boolean;
  }, MacShellTabRuntimeEnsureOutput>(
    'decide_mac_tab_runtime_ensure_plan', 'classified_tab_runtime_ensure_facts', 'tab_runtime_ensure_plan', 'Pure',
    (table, facts) => {
      const row = decideRow(table, (c) =>
        c.hasRuntimeKey === facts.hasRuntimeKey
        && (c.tabKindCategory === undefined || c.tabKindCategory === facts.tabKindCategory)
        && (c.hasTargetPayload === undefined || c.hasTargetPayload === facts.hasTargetPayload),
      );
      return { action: row.action, connectionPlane: row.connectionPlane, shouldConnect: facts.shouldConnect };
    },
  ),
]);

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

export const MAC_SHELL_SHARED_WORKSPACE_ROUTE_CHIPS: CompositeChip<
  readonly MacShellSharedWorkspaceRouteRow[],
  MacShellSharedWorkspaceRouteInput,
  MacShellSharedWorkspaceRouteOutput
> = bindTypedChips('mac_app_shell.shared_workspace_route.chips', 'shared_workspace_input', 'shared_workspace_plan', [
  chip<readonly MacShellSharedWorkspaceRouteRow[], MacShellSharedWorkspaceRouteInput, { readonly hasStorage: boolean; readonly isSaveAction: boolean; readonly hasSavedProfile: boolean }>(
    'classify_shared_workspace_facts', 'shared_workspace_input', 'classified_shared_workspace_facts', 'Pure',
    (_table, input) => ({
      hasStorage: input.hasStorage,
      isSaveAction: input.action === 'save',
      hasSavedProfile: input.hasSavedProfile,
    }),
  ),
  chip<readonly MacShellSharedWorkspaceRouteRow[], { readonly hasStorage: boolean; readonly isSaveAction: boolean; readonly hasSavedProfile: boolean }, MacShellSharedWorkspaceRouteOutput>(
    'decide_shared_workspace_route', 'classified_shared_workspace_facts', 'shared_workspace_plan', 'Pure',
    (table, facts) => {
      const row = decideRow(table, (c) =>
        c.hasStorage === facts.hasStorage
        && (c.isSaveAction === undefined || c.isSaveAction === facts.isSaveAction)
        && (c.hasSavedProfile === undefined || c.hasSavedProfile === facts.hasSavedProfile),
      );
      return { routeAction: row.routeAction, statusMessage: row.statusMessage };
    },
  ),
]);
