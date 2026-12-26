import { MAC_WORKBENCH_TAB_CLOSE_TABLE, MAC_WORKBENCH_CONNECTION_OPEN_TABLE, MAC_WORKBENCH_TILED_SYNC_TABLE, MAC_WORKBENCH_TARGET_RESOLVE_TABLE, MAC_WORKBENCH_APP_TAB_LIFECYCLE_TABLE, MAC_WORKBENCH_PANE_MUTATION_TABLE, MAC_WORKBENCH_PANE_SPLIT_TABLE, MAC_WORKBENCH_TAB_MOVE_TABLE } from './mac-workbench-model-chips.tables.generated';
// @policy-table

import { networkWasmChip } from '@zterm/shared';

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
export interface MacWorkbenchTabCloseHotInput {
  readonly paneFound: boolean;
  readonly paneTabCount: number;
  readonly workspacePaneCount: number;
  readonly hasPaneTreeRoot: boolean;
  readonly closingActiveTab: boolean;
}
export const MAC_WORKBENCH_TAB_CLOSE_CHIPS = networkWasmChip<readonly MacWorkbenchTabCloseRow[], MacWorkbenchTabCloseHotInput, MacWorkbenchTabCloseAction>('mac_mac_workbench_tab_close');;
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
export interface MacWorkbenchConnectionOpenHotInput {
  readonly forceAppend: boolean;
  readonly hasExistingMatchingConnectionTab: boolean;
  readonly hasPendingReplacement: boolean;
  readonly pendingReplacementValid: boolean;
  readonly hasTargetPane: boolean;
  readonly activeTabKind?: string | null;
}
export const MAC_WORKBENCH_CONNECTION_OPEN_CHIPS = networkWasmChip<readonly MacWorkbenchConnectionOpenRow[], MacWorkbenchConnectionOpenHotInput, MacWorkbenchConnectionOpenAction>('mac_mac_workbench_connection_open_route');;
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
export interface MacWorkbenchTiledSyncHotInput {
  readonly hasSourcePaneAndTab: boolean;
  readonly slotCount: number;
  readonly sourceHasSlot: boolean;
  readonly existingFollowerCount: number;
  readonly allFollowerIdsMatch: boolean;
  readonly hasExistingSplitLayout: boolean;
}
export const MAC_WORKBENCH_TILED_SYNC_CHIPS = networkWasmChip<readonly MacWorkbenchTiledSyncRow[], MacWorkbenchTiledSyncHotInput, MacWorkbenchTiledSyncAction>('mac_mac_workbench_tiled_sync');;
export type MacWorkbenchTargetResolveSource =
  | 'reject-unsupported-tab-kind' | 'resolve-from-persisted-host'
  | 'resolve-from-draft-target' | 'reject-missing-target';
export interface MacWorkbenchTargetResolveRow {
  readonly isRemoteTargetTabKind: boolean;
  readonly canResolvePersistedHost: boolean | undefined;
  readonly hasDraftTarget: boolean | undefined;
  readonly source: MacWorkbenchTargetResolveSource;
}
export interface MacWorkbenchTargetResolveHotInput {
  readonly tabKind?: string | null;
  readonly hasPersistedHostId: boolean;
  readonly persistedHostFound: boolean;
  readonly hasDraftTarget: boolean;
}
export const MAC_WORKBENCH_TARGET_RESOLVE_CHIPS = networkWasmChip<readonly MacWorkbenchTargetResolveRow[], MacWorkbenchTargetResolveHotInput, MacWorkbenchTargetResolveSource>('mac_mac_workbench_target_resolve');;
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
export const MAC_WORKBENCH_APP_TAB_LIFECYCLE_CHIPS = networkWasmChip<readonly MacWorkbenchAppTabLifecycleRow[], MacWorkbenchAppTabLifecycleHotInput, MacWorkbenchAppTabLifecycleOutput>('mac_mac_workbench_app_tab_lifecycle');;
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
export interface MacWorkbenchPaneMutationHotInput {
  readonly op: 'set-content' | 'close-pane';
  readonly paneFound: boolean;
  readonly activeTabKind?: string | null;
  readonly workspacePaneCount: number;
  readonly hasPaneTreeRoot: boolean;
}
export const MAC_WORKBENCH_PANE_MUTATION_CHIPS = networkWasmChip<readonly MacWorkbenchPaneMutationRow[], MacWorkbenchPaneMutationHotInput, MacWorkbenchPaneMutationAction>('mac_mac_workbench_pane_mutation');;
export type MacWorkbenchPaneSplitAction = 'noop-missing-pane' | 'noop-max-panes-reached' | 'split-and-swap-order' | 'split-keep-order';
export interface MacWorkbenchPaneSplitRow {
  readonly targetFound: boolean;
  readonly exceedsLimit: boolean | undefined;
  readonly prependInSplitNode: boolean | undefined;
  readonly action: MacWorkbenchPaneSplitAction;
}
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
export const MAC_WORKBENCH_PANE_SPLIT_CHIPS = networkWasmChip<MacWorkbenchPaneSplitColdPolicy, MacWorkbenchPaneSplitHotInput, MacWorkbenchPaneSplitOutput>('mac_mac_workbench_pane_split');;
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
export const MAC_WORKBENCH_TAB_MOVE_CHIPS = networkWasmChip<readonly MacWorkbenchTabMoveRow[], MacWorkbenchTabMoveHotInput, MacWorkbenchTabMoveOutput>('mac_mac_workbench_tab_move');;

export { MAC_WORKBENCH_TAB_CLOSE_TABLE, MAC_WORKBENCH_CONNECTION_OPEN_TABLE, MAC_WORKBENCH_TILED_SYNC_TABLE, MAC_WORKBENCH_TARGET_RESOLVE_TABLE, MAC_WORKBENCH_APP_TAB_LIFECYCLE_TABLE, MAC_WORKBENCH_PANE_MUTATION_TABLE, MAC_WORKBENCH_PANE_SPLIT_TABLE, MAC_WORKBENCH_TAB_MOVE_TABLE };
