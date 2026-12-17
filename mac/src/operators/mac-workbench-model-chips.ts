import { bindTypedChips, chip, decideRow, type CompositeChip } from '@zterm/shared';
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
export const MAC_WORKBENCH_TAB_CLOSE_CHIPS: CompositeChip<
  readonly MacWorkbenchTabCloseRow[],
  MacWorkbenchTabCloseHotInput,
  MacWorkbenchTabCloseAction
> = bindTypedChips('mac_workbench.tab_close.chips', 'workbench_tab_close_facts', 'workbench_tab_close_action', [
  chip<readonly MacWorkbenchTabCloseRow[], MacWorkbenchTabCloseHotInput, {
    readonly paneFound: boolean;
    readonly isOnlyTabInPane: boolean;
    readonly isOnlyPaneInWorkspace: boolean;
    readonly hasPaneTreeRoot: boolean;
    readonly closingActiveTab: boolean;
  }>(
    'classify_workbench_tab_close_facts', 'workbench_tab_close_facts', 'classified_workbench_tab_close_facts', 'Pure',
    (_table, input) => ({
      paneFound: input.paneFound,
      isOnlyTabInPane: input.paneTabCount === 1,
      isOnlyPaneInWorkspace: input.workspacePaneCount === 1,
      hasPaneTreeRoot: input.hasPaneTreeRoot,
      closingActiveTab: input.closingActiveTab,
    }),
  ),
  chip<readonly MacWorkbenchTabCloseRow[], {
    readonly paneFound: boolean;
    readonly isOnlyTabInPane: boolean;
    readonly isOnlyPaneInWorkspace: boolean;
    readonly hasPaneTreeRoot: boolean;
    readonly closingActiveTab: boolean;
  }, MacWorkbenchTabCloseAction>(
    'decide_workbench_tab_close_action', 'classified_workbench_tab_close_facts', 'workbench_tab_close_action', 'Pure',
    (table, facts) => decideRow(table, (c) =>
      c.paneFound === facts.paneFound
      && (c.isOnlyTabInPane === undefined || c.isOnlyTabInPane === facts.isOnlyTabInPane)
      && (c.isOnlyPaneInWorkspace === undefined || c.isOnlyPaneInWorkspace === facts.isOnlyPaneInWorkspace)
      && (c.hasPaneTreeRoot === undefined || c.hasPaneTreeRoot === facts.hasPaneTreeRoot)
      && (c.closingActiveTab === undefined || c.closingActiveTab === facts.closingActiveTab),
    ).action,
  ),
]);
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
export const MAC_WORKBENCH_CONNECTION_OPEN_CHIPS: CompositeChip<
  readonly MacWorkbenchConnectionOpenRow[],
  MacWorkbenchConnectionOpenHotInput,
  MacWorkbenchConnectionOpenAction
> = bindTypedChips('mac_workbench.connection_open_route.chips', 'workbench_connection_open_facts', 'workbench_connection_open_action', [
  chip<readonly MacWorkbenchConnectionOpenRow[], MacWorkbenchConnectionOpenHotInput, {
    readonly forceAppend: boolean;
    readonly hasExistingMatchingConnectionTab: boolean;
    readonly hasPendingReplacement: boolean;
    readonly pendingReplacementValid: boolean;
    readonly hasTargetPane: boolean;
    readonly activeTabIsEmpty: boolean;
  }>(
    'classify_workbench_connection_open_facts', 'workbench_connection_open_facts', 'classified_workbench_connection_open_facts', 'Pure',
    (_table, input) => ({
      forceAppend: input.forceAppend,
      hasExistingMatchingConnectionTab: input.hasExistingMatchingConnectionTab,
      hasPendingReplacement: input.hasPendingReplacement,
      pendingReplacementValid: input.pendingReplacementValid,
      hasTargetPane: input.hasTargetPane,
      activeTabIsEmpty: input.activeTabKind === 'empty',
    }),
  ),
  chip<readonly MacWorkbenchConnectionOpenRow[], {
    readonly forceAppend: boolean;
    readonly hasExistingMatchingConnectionTab: boolean;
    readonly hasPendingReplacement: boolean;
    readonly pendingReplacementValid: boolean;
    readonly hasTargetPane: boolean;
    readonly activeTabIsEmpty: boolean;
  }, MacWorkbenchConnectionOpenAction>(
    'decide_workbench_connection_open_action', 'classified_workbench_connection_open_facts', 'workbench_connection_open_action', 'Pure',
    (table, facts) => decideRow(table, (c) =>
      c.forceAppend === facts.forceAppend
      && (c.hasExistingMatchingConnectionTab === undefined || c.hasExistingMatchingConnectionTab === facts.hasExistingMatchingConnectionTab)
      && (c.hasPendingReplacement === undefined || c.hasPendingReplacement === facts.hasPendingReplacement)
      && (c.pendingReplacementValid === undefined || c.pendingReplacementValid === facts.pendingReplacementValid)
      && (c.hasTargetPane === undefined || c.hasTargetPane === facts.hasTargetPane)
      && (c.activeTabIsEmpty === undefined || c.activeTabIsEmpty === facts.activeTabIsEmpty),
    ).action,
  ),
]);
export type MacWorkbenchTiledSyncAction =
  | 'noop-missing-source' | 'noop-already-unslotted'
  | 'collapse-followers-and-clear-primary' | 'update-followers-in-place' | 'rebuild-two-row-grid';
export interface MacWorkbenchTiledSyncRow {
  readonly hasSourcePaneAndTab: boolean;
  readonly isMultiSlotLayout: boolean | undefined;
  readonly hasAnySlotOrFollowersToClear: boolean | undefined;
  readonly allFollowerIdsMatch: boolean | undefined;
  readonly action: MacWorkbenchTiledSyncAction;
}
// @table:decisions module=mac_workbench_model_chips object=MacWorkbenchTiledSyncDisposition
export const MAC_WORKBENCH_TILED_SYNC_TABLE: readonly MacWorkbenchTiledSyncRow[] = Object.freeze([
  { hasSourcePaneAndTab: false, isMultiSlotLayout: undefined, hasAnySlotOrFollowersToClear: undefined, allFollowerIdsMatch: undefined, action: 'noop-missing-source' },
  { hasSourcePaneAndTab: true, isMultiSlotLayout: false, hasAnySlotOrFollowersToClear: false, allFollowerIdsMatch: undefined, action: 'noop-already-unslotted' },
  { hasSourcePaneAndTab: true, isMultiSlotLayout: false, hasAnySlotOrFollowersToClear: true, allFollowerIdsMatch: undefined, action: 'collapse-followers-and-clear-primary' },
  { hasSourcePaneAndTab: true, isMultiSlotLayout: true, hasAnySlotOrFollowersToClear: undefined, allFollowerIdsMatch: true, action: 'update-followers-in-place' },
  { hasSourcePaneAndTab: true, isMultiSlotLayout: true, hasAnySlotOrFollowersToClear: undefined, allFollowerIdsMatch: false, action: 'rebuild-two-row-grid' },
]);
export interface MacWorkbenchTiledSyncHotInput {
  readonly hasSourcePaneAndTab: boolean;
  readonly slotCount: number;
  readonly sourceHasSlot: boolean;
  readonly existingFollowerCount: number;
  readonly allFollowerIdsMatch: boolean;
}
export const MAC_WORKBENCH_TILED_SYNC_CHIPS: CompositeChip<
  readonly MacWorkbenchTiledSyncRow[],
  MacWorkbenchTiledSyncHotInput,
  MacWorkbenchTiledSyncAction
> = bindTypedChips('mac_workbench.tiled_sync.chips', 'workbench_tiled_sync_facts', 'workbench_tiled_sync_action', [
  chip<readonly MacWorkbenchTiledSyncRow[], MacWorkbenchTiledSyncHotInput, {
    readonly hasSourcePaneAndTab: boolean;
    readonly isMultiSlotLayout: boolean;
    readonly hasAnySlotOrFollowersToClear: boolean;
    readonly allFollowerIdsMatch: boolean;
  }>(
    'classify_workbench_tiled_sync_facts', 'workbench_tiled_sync_facts', 'classified_workbench_tiled_sync_facts', 'Pure',
    (_table, input) => ({
      hasSourcePaneAndTab: input.hasSourcePaneAndTab,
      isMultiSlotLayout: input.slotCount >= 2,
      hasAnySlotOrFollowersToClear: input.sourceHasSlot || input.existingFollowerCount > 0,
      allFollowerIdsMatch: input.allFollowerIdsMatch,
    }),
  ),
  chip<readonly MacWorkbenchTiledSyncRow[], {
    readonly hasSourcePaneAndTab: boolean;
    readonly isMultiSlotLayout: boolean;
    readonly hasAnySlotOrFollowersToClear: boolean;
    readonly allFollowerIdsMatch: boolean;
  }, MacWorkbenchTiledSyncAction>(
    'decide_workbench_tiled_sync_action', 'classified_workbench_tiled_sync_facts', 'workbench_tiled_sync_action', 'Pure',
    (table, facts) => decideRow(table, (c) =>
      c.hasSourcePaneAndTab === facts.hasSourcePaneAndTab
      && (c.isMultiSlotLayout === undefined || c.isMultiSlotLayout === facts.isMultiSlotLayout)
      && (c.hasAnySlotOrFollowersToClear === undefined || c.hasAnySlotOrFollowersToClear === facts.hasAnySlotOrFollowersToClear)
      && (c.allFollowerIdsMatch === undefined || c.allFollowerIdsMatch === facts.allFollowerIdsMatch),
    ).action,
  ),
]);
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
export const MAC_WORKBENCH_TARGET_RESOLVE_CHIPS: CompositeChip<
  readonly MacWorkbenchTargetResolveRow[],
  MacWorkbenchTargetResolveHotInput,
  MacWorkbenchTargetResolveSource
> = bindTypedChips('mac_workbench.target_resolve.chips', 'workbench_tab_target_facts', 'workbench_tab_target_source', [
  chip<readonly MacWorkbenchTargetResolveRow[], MacWorkbenchTargetResolveHotInput, {
    readonly isRemoteTargetTabKind: boolean;
    readonly canResolvePersistedHost: boolean;
    readonly hasDraftTarget: boolean;
  }>(
    'classify_workbench_tab_target_facts', 'workbench_tab_target_facts', 'classified_workbench_tab_target_facts', 'Pure',
    (_table, input) => ({
      isRemoteTargetTabKind: input.tabKind === 'connection' || input.tabKind === 'remote-stream',
      canResolvePersistedHost: input.hasPersistedHostId && input.persistedHostFound,
      hasDraftTarget: input.hasDraftTarget,
    }),
  ),
  chip<readonly MacWorkbenchTargetResolveRow[], {
    readonly isRemoteTargetTabKind: boolean;
    readonly canResolvePersistedHost: boolean;
    readonly hasDraftTarget: boolean;
  }, MacWorkbenchTargetResolveSource>(
    'decide_workbench_tab_target_source', 'classified_workbench_tab_target_facts', 'workbench_tab_target_source', 'Pure',
    (table, facts) => decideRow(table, (c) =>
      c.isRemoteTargetTabKind === facts.isRemoteTargetTabKind
      && (c.canResolvePersistedHost === undefined || c.canResolvePersistedHost === facts.canResolvePersistedHost)
      && (c.hasDraftTarget === undefined || c.hasDraftTarget === facts.hasDraftTarget),
    ).source,
  ),
]);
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
export const MAC_WORKBENCH_APP_TAB_LIFECYCLE_CHIPS: CompositeChip<
  readonly MacWorkbenchAppTabLifecycleRow[],
  MacWorkbenchAppTabLifecycleHotInput,
  MacWorkbenchAppTabLifecycleOutput
> = bindTypedChips('mac_workbench.app_tab_lifecycle.chips', 'app_tab_lifecycle_facts', 'app_tab_lifecycle_plan', [
  chip<readonly MacWorkbenchAppTabLifecycleRow[], MacWorkbenchAppTabLifecycleHotInput, {
    readonly op: 'activate' | 'close';
    readonly targetFound: boolean;
    readonly isAlreadyActive: boolean;
    readonly isSingleAppTab: boolean;
    readonly neighborIndex: number;
  }>(
    'classify_app_tab_lifecycle_facts', 'app_tab_lifecycle_facts', 'classified_app_tab_lifecycle_facts', 'Pure',
    (_table, input) => ({
      op: input.op,
      targetFound: input.targetIndex >= 0,
      isAlreadyActive: input.isAlreadyActive,
      isSingleAppTab: input.appTabCount <= 1,
      neighborIndex: Math.max(0, Math.min(input.targetIndex, Math.max(0, input.appTabCount - 2))),
    }),
  ),
  chip<readonly MacWorkbenchAppTabLifecycleRow[], {
    readonly op: 'activate' | 'close';
    readonly targetFound: boolean;
    readonly isAlreadyActive: boolean;
    readonly isSingleAppTab: boolean;
    readonly neighborIndex: number;
  }, MacWorkbenchAppTabLifecycleOutput>(
    'decide_app_tab_lifecycle_plan', 'classified_app_tab_lifecycle_facts', 'app_tab_lifecycle_plan', 'Pure',
    (table, facts) => ({
      action: decideRow(table, (c) =>
        c.op === facts.op
        && (c.targetFound === undefined || c.targetFound === facts.targetFound)
        && (c.isAlreadyActive === undefined || c.isAlreadyActive === facts.isAlreadyActive)
        && (c.isSingleAppTab === undefined || c.isSingleAppTab === facts.isSingleAppTab),
      ).action,
      neighborIndex: facts.neighborIndex,
    }),
  ),
]);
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
export const MAC_WORKBENCH_PANE_MUTATION_CHIPS: CompositeChip<
  readonly MacWorkbenchPaneMutationRow[],
  MacWorkbenchPaneMutationHotInput,
  MacWorkbenchPaneMutationAction
> = bindTypedChips('mac_workbench.pane_mutation.chips', 'pane_mutation_facts', 'pane_mutation_action', [
  chip<readonly MacWorkbenchPaneMutationRow[], MacWorkbenchPaneMutationHotInput, {
    readonly op: 'set-content' | 'close-pane';
    readonly paneFound: boolean;
    readonly activeTabIsEmpty: boolean;
    readonly isOnlyPane: boolean;
    readonly hasPaneTreeRoot: boolean;
  }>(
    'classify_pane_mutation_facts', 'pane_mutation_facts', 'classified_pane_mutation_facts', 'Pure',
    (_table, input) => ({
      op: input.op,
      paneFound: input.paneFound,
      activeTabIsEmpty: input.activeTabKind === 'empty',
      isOnlyPane: input.workspacePaneCount <= 1,
      hasPaneTreeRoot: input.hasPaneTreeRoot,
    }),
  ),
  chip<readonly MacWorkbenchPaneMutationRow[], {
    readonly op: 'set-content' | 'close-pane';
    readonly paneFound: boolean;
    readonly activeTabIsEmpty: boolean;
    readonly isOnlyPane: boolean;
    readonly hasPaneTreeRoot: boolean;
  }, MacWorkbenchPaneMutationAction>(
    'decide_pane_mutation_action', 'classified_pane_mutation_facts', 'pane_mutation_action', 'Pure',
    (table, facts) => decideRow(table, (c) =>
      c.paneFound === facts.paneFound
      && (c.op === undefined || c.op === facts.op)
      && (c.activeTabIsEmpty === undefined || c.activeTabIsEmpty === facts.activeTabIsEmpty)
      && (c.isOnlyPane === undefined || c.isOnlyPane === facts.isOnlyPane)
      && (c.hasPaneTreeRoot === undefined || c.hasPaneTreeRoot === facts.hasPaneTreeRoot),
    ).action,
  ),
]);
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
export const MAC_WORKBENCH_PANE_SPLIT_CHIPS: CompositeChip<MacWorkbenchPaneSplitColdPolicy, MacWorkbenchPaneSplitHotInput, MacWorkbenchPaneSplitOutput> =
  bindTypedChips('mac_workbench.pane_split.chips', 'pane_split_facts', 'pane_split_plan', [
    chip('classify_pane_split_facts', 'pane_split_facts', 'classified_pane_split', 'Pure',
      (cold: MacWorkbenchPaneSplitColdPolicy, h: MacWorkbenchPaneSplitHotInput) => ({
        targetFound: h.targetFound,
        exceedsLimit: !h.allowExceedMaxPanes && h.paneCount >= cold.maxWorkspacePanes,
        prependInSplitNode: h.direction === 'left' || h.direction === 'up',
        baseDirection: (h.direction === 'left' || h.direction === 'right' ? 'right' : 'down') as 'right' | 'down',
      })),
    chip('decide_pane_split_plan', 'classified_pane_split', 'pane_split_plan', 'Pure',
      (cold: MacWorkbenchPaneSplitColdPolicy, f: { targetFound: boolean; exceedsLimit: boolean; prependInSplitNode: boolean; baseDirection: 'right' | 'down' }): MacWorkbenchPaneSplitOutput => ({
        action: decideRow(cold.rules, (r) =>
          r.targetFound === f.targetFound
          && (r.exceedsLimit === undefined || r.exceedsLimit === f.exceedsLimit)
          && (r.prependInSplitNode === undefined || r.prependInSplitNode === f.prependInSplitNode)).action,
        baseDirection: f.baseDirection,
      })),
  ]);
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
export const MAC_WORKBENCH_TAB_MOVE_CHIPS: CompositeChip<readonly MacWorkbenchTabMoveRow[], MacWorkbenchTabMoveHotInput, MacWorkbenchTabMoveOutput> =
  bindTypedChips('mac_workbench.tab_move.chips', 'tab_move_facts', 'tab_move_plan', [
    chip('classify_tab_move', 'tab_move_facts', 'classified_tab_move', 'Pure',
      (_t: readonly MacWorkbenchTabMoveRow[], h: MacWorkbenchTabMoveHotInput) => ({
        validMove: !h.samePane && h.hasSourceAndTargetPane && h.tabKind !== null && h.tabKind !== 'empty',
        sourceBecomesEmpty: h.sourceTabCount <= 1,
        targetHasSingleEmptyTab: h.targetHasSingleEmptyTab,
      })),
    chip('decide_tab_move', 'classified_tab_move', 'tab_move_plan', 'Pure',
      (table: readonly MacWorkbenchTabMoveRow[], f: { validMove: boolean; sourceBecomesEmpty: boolean; targetHasSingleEmptyTab: boolean }): MacWorkbenchTabMoveOutput => {
        const row = decideRow(table, (r) =>
          r.validMove === f.validMove
          && (r.sourceBecomesEmpty === undefined || r.sourceBecomesEmpty === f.sourceBecomesEmpty)
          && (r.targetHasSingleEmptyTab === undefined || r.targetHasSingleEmptyTab === f.targetHasSingleEmptyTab));
        return { action: row.action, refillSourceWithEmpty: row.refillSourceWithEmpty, replaceTargetEmpty: row.replaceTargetEmpty };
      }),
  ]);
