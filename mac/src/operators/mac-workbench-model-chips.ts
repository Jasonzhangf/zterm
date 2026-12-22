// @policy-table

import { evalNetworkWasm } from '@zterm/shared';

interface WasmMacChip<TTable, TInput, TOutput> {
  run(table: TTable, input: TInput): TOutput;
}
export type MacWorkbenchTabCloseAction =
  | 'noop-missing-tab' | 'reset-last-pane-with-empty-tab'
  | 'remove-pane-from-flat-workspace' | 'remove-pane-and-collapse-split-tree'
  | 'remove-tab-select-tail-neighbor' | 'remove-tab-preserve-active';
export interface MacWorkbenchTabCloseRow {
  readonly paneFound: boolean;
  readonly isOnlyTabInPane: boolean | undefined;
  readonly isOnlyPaneInWorkspace: boolean | undefined;
  readonly hasPaneTreeRoot: boolean | undefined;
  readonly closingActiveTab: boolean | undefined;
  readonly action: MacWorkbenchTabCloseAction;
}
// @table:decisions module=mac_workbench_model_chips object=MacWorkbenchTabCloseDisposition
export const MAC_WORKBENCH_TAB_CLOSE_TABLE: readonly MacWorkbenchTabCloseRow[] = Object.freeze([
  { paneFound: false, isOnlyTabInPane: undefined, isOnlyPaneInWorkspace: undefined, hasPaneTreeRoot: undefined, closingActiveTab: undefined, action: 'noop-missing-tab' },
  { paneFound: true, isOnlyTabInPane: true, isOnlyPaneInWorkspace: true, hasPaneTreeRoot: undefined, closingActiveTab: undefined, action: 'reset-last-pane-with-empty-tab' },
  { paneFound: true, isOnlyTabInPane: true, isOnlyPaneInWorkspace: false, hasPaneTreeRoot: false, closingActiveTab: undefined, action: 'remove-pane-from-flat-workspace' },
  { paneFound: true, isOnlyTabInPane: true, isOnlyPaneInWorkspace: false, hasPaneTreeRoot: true, closingActiveTab: undefined, action: 'remove-pane-and-collapse-split-tree' },
  { paneFound: true, isOnlyTabInPane: false, isOnlyPaneInWorkspace: undefined, hasPaneTreeRoot: undefined, closingActiveTab: true, action: 'remove-tab-select-tail-neighbor' },
  { paneFound: true, isOnlyTabInPane: false, isOnlyPaneInWorkspace: undefined, hasPaneTreeRoot: undefined, closingActiveTab: false, action: 'remove-tab-preserve-active' },
]);
export interface MacWorkbenchTabCloseHotInput {
  readonly paneFound: boolean;
  readonly paneTabCount: number;
  readonly workspacePaneCount: number;
  readonly hasPaneTreeRoot: boolean;
  readonly closingActiveTab: boolean;
}
export const MAC_WORKBENCH_TAB_CLOSE_CHIPS: WasmMacChip<
  readonly MacWorkbenchTabCloseRow[],
  MacWorkbenchTabCloseHotInput,
  MacWorkbenchTabCloseAction
> = {
    run(table, input) {
      return evalNetworkWasm<{ table: readonly MacWorkbenchTabCloseRow[]; input: MacWorkbenchTabCloseHotInput }, MacWorkbenchTabCloseAction>('mac_mac_workbench_tab_close', { table, input });
    },
  };
export type MacWorkbenchConnectionOpenAction =
  | 'activate-existing-connection-tab' | 'replace-pending-session-tab'
  | 'clear-stale-pending-replacement' | 'noop-missing-pane'
  | 'replace-active-empty-tab' | 'append-tab-to-pane';
export interface MacWorkbenchConnectionOpenRow {
  readonly forceAppend: boolean;
  readonly hasExistingMatchingConnectionTab: boolean | undefined;
  readonly hasPendingReplacement: boolean | undefined;
  readonly pendingReplacementValid: boolean | undefined;
  readonly hasTargetPane: boolean | undefined;
  readonly activeTabIsEmpty: boolean | undefined;
  readonly action: MacWorkbenchConnectionOpenAction;
}
// @table:decisions module=mac_workbench_model_chips object=MacWorkbenchConnectionOpenRoute
export const MAC_WORKBENCH_CONNECTION_OPEN_TABLE: readonly MacWorkbenchConnectionOpenRow[] = Object.freeze([
  { forceAppend: false, hasExistingMatchingConnectionTab: true, hasPendingReplacement: undefined, pendingReplacementValid: undefined, hasTargetPane: undefined, activeTabIsEmpty: undefined, action: 'activate-existing-connection-tab' },
  { forceAppend: false, hasExistingMatchingConnectionTab: false, hasPendingReplacement: true, pendingReplacementValid: true, hasTargetPane: undefined, activeTabIsEmpty: undefined, action: 'replace-pending-session-tab' },
  { forceAppend: false, hasExistingMatchingConnectionTab: false, hasPendingReplacement: true, pendingReplacementValid: false, hasTargetPane: undefined, activeTabIsEmpty: undefined, action: 'clear-stale-pending-replacement' },
  { forceAppend: false, hasExistingMatchingConnectionTab: false, hasPendingReplacement: false, pendingReplacementValid: undefined, hasTargetPane: false, activeTabIsEmpty: undefined, action: 'noop-missing-pane' },
  { forceAppend: false, hasExistingMatchingConnectionTab: false, hasPendingReplacement: false, pendingReplacementValid: undefined, hasTargetPane: true, activeTabIsEmpty: true, action: 'replace-active-empty-tab' },
  { forceAppend: false, hasExistingMatchingConnectionTab: false, hasPendingReplacement: false, pendingReplacementValid: undefined, hasTargetPane: true, activeTabIsEmpty: false, action: 'append-tab-to-pane' },
  { forceAppend: true, hasExistingMatchingConnectionTab: undefined, hasPendingReplacement: undefined, pendingReplacementValid: undefined, hasTargetPane: false, activeTabIsEmpty: undefined, action: 'noop-missing-pane' },
  { forceAppend: true, hasExistingMatchingConnectionTab: undefined, hasPendingReplacement: undefined, pendingReplacementValid: undefined, hasTargetPane: true, activeTabIsEmpty: undefined, action: 'append-tab-to-pane' },
]);
export interface MacWorkbenchConnectionOpenHotInput {
  readonly forceAppend: boolean;
  readonly hasExistingMatchingConnectionTab: boolean;
  readonly hasPendingReplacement: boolean;
  readonly pendingReplacementValid: boolean;
  readonly hasTargetPane: boolean;
  readonly activeTabKind?: string | null;
}
export const MAC_WORKBENCH_CONNECTION_OPEN_CHIPS: WasmMacChip<
  readonly MacWorkbenchConnectionOpenRow[],
  MacWorkbenchConnectionOpenHotInput,
  MacWorkbenchConnectionOpenAction
> = {
    run(table, input) {
      return evalNetworkWasm<{ table: readonly MacWorkbenchConnectionOpenRow[]; input: MacWorkbenchConnectionOpenHotInput }, MacWorkbenchConnectionOpenAction>('mac_mac_workbench_connection_open_route', { table, input });
    },
  };
export type MacWorkbenchTiledSyncAction =
  | 'noop-missing-source' | 'noop-already-unslotted'
  | 'clear-slots-in-place' | 'update-followers-in-place' | 'rebind-existing-panes-in-place';
export interface MacWorkbenchTiledSyncRow {
  readonly hasSourcePaneAndTab: boolean;
  readonly isMultiSlotLayout: boolean | undefined;
  readonly hasAnySlotOrFollowersToClear: boolean | undefined;
  readonly allFollowerIdsMatch: boolean | undefined;
  readonly hasExistingSplitLayout: boolean | undefined;
  readonly action: MacWorkbenchTiledSyncAction;
}
// @table:decisions module=mac_workbench_model_chips object=MacWorkbenchTiledSyncDisposition
export const MAC_WORKBENCH_TILED_SYNC_TABLE: readonly MacWorkbenchTiledSyncRow[] = Object.freeze([
  { hasSourcePaneAndTab: false, isMultiSlotLayout: undefined, hasAnySlotOrFollowersToClear: undefined, allFollowerIdsMatch: undefined, hasExistingSplitLayout: undefined, action: 'noop-missing-source' },
  { hasSourcePaneAndTab: true, isMultiSlotLayout: false, hasAnySlotOrFollowersToClear: false, allFollowerIdsMatch: undefined, hasExistingSplitLayout: undefined, action: 'noop-already-unslotted' },
  { hasSourcePaneAndTab: true, isMultiSlotLayout: false, hasAnySlotOrFollowersToClear: true, allFollowerIdsMatch: undefined, hasExistingSplitLayout: undefined, action: 'clear-slots-in-place' },
  { hasSourcePaneAndTab: true, isMultiSlotLayout: true, hasAnySlotOrFollowersToClear: undefined, allFollowerIdsMatch: true, hasExistingSplitLayout: undefined, action: 'update-followers-in-place' },
  { hasSourcePaneAndTab: true, isMultiSlotLayout: true, hasAnySlotOrFollowersToClear: undefined, allFollowerIdsMatch: false, hasExistingSplitLayout: true, action: 'rebind-existing-panes-in-place' },
  { hasSourcePaneAndTab: true, isMultiSlotLayout: true, hasAnySlotOrFollowersToClear: undefined, allFollowerIdsMatch: false, hasExistingSplitLayout: false, action: 'update-followers-in-place' },
]);
export interface MacWorkbenchTiledSyncHotInput {
  readonly hasSourcePaneAndTab: boolean;
  readonly slotCount: number;
  readonly sourceHasSlot: boolean;
  readonly existingFollowerCount: number;
  readonly allFollowerIdsMatch: boolean;
  readonly hasExistingSplitLayout: boolean;
}
export const MAC_WORKBENCH_TILED_SYNC_CHIPS: WasmMacChip<
  readonly MacWorkbenchTiledSyncRow[],
  MacWorkbenchTiledSyncHotInput,
  MacWorkbenchTiledSyncAction
> = {
    run(table, input) {
      return evalNetworkWasm<{ table: readonly MacWorkbenchTiledSyncRow[]; input: MacWorkbenchTiledSyncHotInput }, MacWorkbenchTiledSyncAction>('mac_mac_workbench_tiled_sync', { table, input });
    },
  };
export type MacWorkbenchTargetResolveSource =
  | 'reject-unsupported-tab-kind' | 'resolve-from-persisted-host'
  | 'resolve-from-draft-target' | 'reject-missing-target';
export interface MacWorkbenchTargetResolveRow {
  readonly isRemoteTargetTabKind: boolean;
  readonly canResolvePersistedHost: boolean | undefined;
  readonly hasDraftTarget: boolean | undefined;
  readonly source: MacWorkbenchTargetResolveSource;
}
// @table:decisions module=mac_workbench_model_chips object=MacWorkbenchTabTargetResolution
export const MAC_WORKBENCH_TARGET_RESOLVE_TABLE: readonly MacWorkbenchTargetResolveRow[] = Object.freeze([
  { isRemoteTargetTabKind: false, canResolvePersistedHost: undefined, hasDraftTarget: undefined, source: 'reject-unsupported-tab-kind' },
  { isRemoteTargetTabKind: true, canResolvePersistedHost: true, hasDraftTarget: undefined, source: 'resolve-from-persisted-host' },
  { isRemoteTargetTabKind: true, canResolvePersistedHost: false, hasDraftTarget: true, source: 'resolve-from-draft-target' },
  { isRemoteTargetTabKind: true, canResolvePersistedHost: false, hasDraftTarget: false, source: 'reject-missing-target' },
]);
export interface MacWorkbenchTargetResolveHotInput {
  readonly tabKind?: string | null;
  readonly hasPersistedHostId: boolean;
  readonly persistedHostFound: boolean;
  readonly hasDraftTarget: boolean;
}
export const MAC_WORKBENCH_TARGET_RESOLVE_CHIPS: WasmMacChip<
  readonly MacWorkbenchTargetResolveRow[],
  MacWorkbenchTargetResolveHotInput,
  MacWorkbenchTargetResolveSource
> = {
    run(table, input) {
      return evalNetworkWasm<{ table: readonly MacWorkbenchTargetResolveRow[]; input: MacWorkbenchTargetResolveHotInput }, MacWorkbenchTargetResolveSource>('mac_mac_workbench_target_resolve', { table, input });
    },
  };
export type MacWorkbenchAppTabLifecycleAction =
  | 'sync-active-container' | 'noop-missing-app-tab' | 'switch-to-target-app-tab'
  | 'reset-single-fresh-app-tab' | 'remove-and-activate-neighbor' | 'remove-and-retain-active';
export interface MacWorkbenchAppTabLifecycleRow {
  readonly op: 'activate' | 'close';
  readonly targetFound: boolean | undefined;
  readonly isAlreadyActive: boolean | undefined;
  readonly isSingleAppTab: boolean | undefined;
  readonly action: MacWorkbenchAppTabLifecycleAction;
}
// @table:decisions module=mac_workbench_model_chips object=MacWorkbenchAppTabLifecyclePolicy
export const MAC_WORKBENCH_APP_TAB_LIFECYCLE_TABLE: readonly MacWorkbenchAppTabLifecycleRow[] = Object.freeze([
  { op: 'activate', targetFound: undefined, isAlreadyActive: true, isSingleAppTab: undefined, action: 'sync-active-container' },
  { op: 'activate', targetFound: false, isAlreadyActive: false, isSingleAppTab: undefined, action: 'noop-missing-app-tab' },
  { op: 'activate', targetFound: true, isAlreadyActive: false, isSingleAppTab: undefined, action: 'switch-to-target-app-tab' },
  { op: 'close', targetFound: false, isAlreadyActive: undefined, isSingleAppTab: undefined, action: 'noop-missing-app-tab' },
  { op: 'close', targetFound: true, isAlreadyActive: undefined, isSingleAppTab: true, action: 'reset-single-fresh-app-tab' },
  { op: 'close', targetFound: true, isAlreadyActive: true, isSingleAppTab: false, action: 'remove-and-activate-neighbor' },
  { op: 'close', targetFound: true, isAlreadyActive: false, isSingleAppTab: false, action: 'remove-and-retain-active' },
]);
export interface MacWorkbenchAppTabLifecycleHotInput {
  readonly op: 'activate' | 'close';
  readonly targetIndex: number;
  readonly appTabCount: number;
  readonly isAlreadyActive: boolean;
}
export interface MacWorkbenchAppTabLifecycleOutput {
  readonly action: MacWorkbenchAppTabLifecycleAction;
  readonly neighborIndex: number;
}
export const MAC_WORKBENCH_APP_TAB_LIFECYCLE_CHIPS: WasmMacChip<
  readonly MacWorkbenchAppTabLifecycleRow[],
  MacWorkbenchAppTabLifecycleHotInput,
  MacWorkbenchAppTabLifecycleOutput
> = {
    run(table, input) {
      return evalNetworkWasm<{ table: readonly MacWorkbenchAppTabLifecycleRow[]; input: MacWorkbenchAppTabLifecycleHotInput }, MacWorkbenchAppTabLifecycleOutput>('mac_mac_workbench_app_tab_lifecycle', { table, input });
    },
  };
export type MacWorkbenchPaneMutationAction =
  | 'noop-missing-pane'
  | 'replace-empty-tab-in-place' | 'reset-pane-to-single-tab'
  | 'reset-only-pane-to-empty' | 'close-split-tree-and-remove-pane' | 'remove-flat-pane';
export interface MacWorkbenchPaneMutationRow {
  readonly paneFound: boolean;
  readonly op: 'set-content' | 'close-pane' | undefined;
  readonly activeTabIsEmpty: boolean | undefined;
  readonly isOnlyPane: boolean | undefined;
  readonly hasPaneTreeRoot: boolean | undefined;
  readonly action: MacWorkbenchPaneMutationAction;
}
// @table:decisions module=mac_workbench_model_chips object=MacWorkbenchPaneMutationPolicy
export const MAC_WORKBENCH_PANE_MUTATION_TABLE: readonly MacWorkbenchPaneMutationRow[] = Object.freeze([
  { paneFound: false, op: undefined, activeTabIsEmpty: undefined, isOnlyPane: undefined, hasPaneTreeRoot: undefined, action: 'noop-missing-pane' },
  { paneFound: true, op: 'set-content', activeTabIsEmpty: true, isOnlyPane: undefined, hasPaneTreeRoot: undefined, action: 'replace-empty-tab-in-place' },
  { paneFound: true, op: 'set-content', activeTabIsEmpty: false, isOnlyPane: undefined, hasPaneTreeRoot: undefined, action: 'reset-pane-to-single-tab' },
  { paneFound: true, op: 'close-pane', activeTabIsEmpty: undefined, isOnlyPane: true, hasPaneTreeRoot: undefined, action: 'reset-only-pane-to-empty' },
  { paneFound: true, op: 'close-pane', activeTabIsEmpty: undefined, isOnlyPane: false, hasPaneTreeRoot: true, action: 'close-split-tree-and-remove-pane' },
  { paneFound: true, op: 'close-pane', activeTabIsEmpty: undefined, isOnlyPane: false, hasPaneTreeRoot: false, action: 'remove-flat-pane' },
]);
export interface MacWorkbenchPaneMutationHotInput {
  readonly op: 'set-content' | 'close-pane';
  readonly paneFound: boolean;
  readonly activeTabKind?: string | null;
  readonly workspacePaneCount: number;
  readonly hasPaneTreeRoot: boolean;
}
export const MAC_WORKBENCH_PANE_MUTATION_CHIPS: WasmMacChip<
  readonly MacWorkbenchPaneMutationRow[],
  MacWorkbenchPaneMutationHotInput,
  MacWorkbenchPaneMutationAction
> = {
    run(table, input) {
      return evalNetworkWasm<{ table: readonly MacWorkbenchPaneMutationRow[]; input: MacWorkbenchPaneMutationHotInput }, MacWorkbenchPaneMutationAction>('mac_mac_workbench_pane_mutation', { table, input });
    },
  };
export type MacWorkbenchPaneSplitAction = 'noop-missing-pane' | 'noop-max-panes-reached' | 'split-and-swap-order' | 'split-keep-order';
export interface MacWorkbenchPaneSplitRow {
  readonly targetFound: boolean;
  readonly exceedsLimit: boolean | undefined;
  readonly prependInSplitNode: boolean | undefined;
  readonly action: MacWorkbenchPaneSplitAction;
}
// @table:decisions module=mac_workbench_model_chips object=MacWorkbenchPaneSplitPolicy
export const MAC_WORKBENCH_PANE_SPLIT_TABLE: readonly MacWorkbenchPaneSplitRow[] = Object.freeze([
  { targetFound: false, exceedsLimit: undefined, prependInSplitNode: undefined, action: 'noop-missing-pane' },
  { targetFound: true, exceedsLimit: true, prependInSplitNode: undefined, action: 'noop-max-panes-reached' },
  { targetFound: true, exceedsLimit: false, prependInSplitNode: true, action: 'split-and-swap-order' },
  { targetFound: true, exceedsLimit: false, prependInSplitNode: false, action: 'split-keep-order' },
]);
export interface MacWorkbenchPaneSplitColdPolicy { readonly rules: readonly MacWorkbenchPaneSplitRow[]; readonly maxWorkspacePanes: number; }
export const DEFAULT_MAC_WORKBENCH_PANE_SPLIT_POLICY: MacWorkbenchPaneSplitColdPolicy = Object.freeze({ rules: MAC_WORKBENCH_PANE_SPLIT_TABLE, maxWorkspacePanes: 4 });
export interface MacWorkbenchPaneSplitHotInput {
  readonly targetFound: boolean;
  readonly paneCount: number;
  readonly allowExceedMaxPanes: boolean;
  readonly direction: 'up' | 'down' | 'left' | 'right';
}
export interface MacWorkbenchPaneSplitOutput {
  readonly action: MacWorkbenchPaneSplitAction;
  readonly baseDirection: 'right' | 'down';
}
export const MAC_WORKBENCH_PANE_SPLIT_CHIPS: WasmMacChip<MacWorkbenchPaneSplitColdPolicy, MacWorkbenchPaneSplitHotInput, MacWorkbenchPaneSplitOutput> =
  {
    run(table, input) {
      return evalNetworkWasm<{ table: MacWorkbenchPaneSplitColdPolicy; input: MacWorkbenchPaneSplitHotInput }, MacWorkbenchPaneSplitOutput>('mac_mac_workbench_pane_split', { table, input });
    },
  };
export type MacWorkbenchTabMoveAction =
  | 'noop-invalid-move'
  | 'move-refill-source-replace-target'
  | 'move-refill-source-append-target'
  | 'move-keep-source-replace-target'
  | 'move-keep-source-append-target';
export interface MacWorkbenchTabMoveRow {
  readonly validMove: boolean;
  readonly sourceBecomesEmpty: boolean | undefined;
  readonly targetHasSingleEmptyTab: boolean | undefined;
  readonly action: MacWorkbenchTabMoveAction;
  readonly refillSourceWithEmpty: boolean;
  readonly replaceTargetEmpty: boolean;
}
// @table:decisions module=mac_workbench_model_chips object=MacWorkbenchTabMovePolicy
export const MAC_WORKBENCH_TAB_MOVE_TABLE: readonly MacWorkbenchTabMoveRow[] = Object.freeze([
  { validMove: false, sourceBecomesEmpty: undefined, targetHasSingleEmptyTab: undefined, action: 'noop-invalid-move', refillSourceWithEmpty: false, replaceTargetEmpty: false },
  { validMove: true, sourceBecomesEmpty: true, targetHasSingleEmptyTab: true, action: 'move-refill-source-replace-target', refillSourceWithEmpty: true, replaceTargetEmpty: true },
  { validMove: true, sourceBecomesEmpty: true, targetHasSingleEmptyTab: false, action: 'move-refill-source-append-target', refillSourceWithEmpty: true, replaceTargetEmpty: false },
  { validMove: true, sourceBecomesEmpty: false, targetHasSingleEmptyTab: true, action: 'move-keep-source-replace-target', refillSourceWithEmpty: false, replaceTargetEmpty: true },
  { validMove: true, sourceBecomesEmpty: false, targetHasSingleEmptyTab: false, action: 'move-keep-source-append-target', refillSourceWithEmpty: false, replaceTargetEmpty: false },
]);
export interface MacWorkbenchTabMoveHotInput {
  readonly samePane: boolean;
  readonly hasSourceAndTargetPane: boolean;
  readonly tabKind: string | null;
  readonly sourceTabCount: number;
  readonly targetHasSingleEmptyTab: boolean;
}
export interface MacWorkbenchTabMoveOutput {
  readonly action: MacWorkbenchTabMoveAction;
  readonly refillSourceWithEmpty: boolean;
  readonly replaceTargetEmpty: boolean;
}
export const MAC_WORKBENCH_TAB_MOVE_CHIPS: WasmMacChip<readonly MacWorkbenchTabMoveRow[], MacWorkbenchTabMoveHotInput, MacWorkbenchTabMoveOutput> =
  {
    run(table, input) {
      return evalNetworkWasm<{ table: readonly MacWorkbenchTabMoveRow[]; input: MacWorkbenchTabMoveHotInput }, MacWorkbenchTabMoveOutput>('mac_mac_workbench_tab_move', { table, input });
    },
  };
