import {
  bindTypedChips,
  chip,
  decideRow,
  type CompositeChip,
} from '@zterm/shared';

// ---------------------------------------------------------------------------
// 1. Mac Workbench Tab Close Disposition
//    Chip Spec §2.1 Cold Slot = readonly MacWorkbenchTabCloseRow[]
// ---------------------------------------------------------------------------

export type MacWorkbenchTabCloseAction =
  | 'noop-missing-tab'
  | 'reset-last-pane-with-empty-tab'
  | 'remove-pane-from-flat-workspace'
  | 'remove-pane-and-collapse-split-tree'
  | 'remove-tab-select-tail-neighbor'
  | 'remove-tab-preserve-active';

export interface MacWorkbenchTabCloseRow {
  readonly paneFound: boolean;
  readonly isOnlyTabInPane: boolean | undefined;
  readonly isOnlyPaneInWorkspace: boolean | undefined;
  readonly hasPaneTreeRoot: boolean | undefined;
  readonly closingActiveTab: boolean | undefined;
  readonly action: MacWorkbenchTabCloseAction;
}

// @table:decisions module=mac_workbench_model_chips object=MacWorkbenchTabCloseDisposition
export const MAC_WORKBENCH_TAB_CLOSE_TABLE: readonly MacWorkbenchTabCloseRow[] =
  Object.freeze([
    {
      paneFound: false,
      isOnlyTabInPane: undefined,
      isOnlyPaneInWorkspace: undefined,
      hasPaneTreeRoot: undefined,
      closingActiveTab: undefined,
      action: 'noop-missing-tab',
    },
    {
      paneFound: true,
      isOnlyTabInPane: true,
      isOnlyPaneInWorkspace: true,
      hasPaneTreeRoot: undefined,
      closingActiveTab: undefined,
      action: 'reset-last-pane-with-empty-tab',
    },
    {
      paneFound: true,
      isOnlyTabInPane: true,
      isOnlyPaneInWorkspace: false,
      hasPaneTreeRoot: false,
      closingActiveTab: undefined,
      action: 'remove-pane-from-flat-workspace',
    },
    {
      paneFound: true,
      isOnlyTabInPane: true,
      isOnlyPaneInWorkspace: false,
      hasPaneTreeRoot: true,
      closingActiveTab: undefined,
      action: 'remove-pane-and-collapse-split-tree',
    },
    {
      paneFound: true,
      isOnlyTabInPane: false,
      isOnlyPaneInWorkspace: undefined,
      hasPaneTreeRoot: undefined,
      closingActiveTab: true,
      action: 'remove-tab-select-tail-neighbor',
    },
    {
      paneFound: true,
      isOnlyTabInPane: false,
      isOnlyPaneInWorkspace: undefined,
      hasPaneTreeRoot: undefined,
      closingActiveTab: false,
      action: 'remove-tab-preserve-active',
    },
  ]);

export interface MacWorkbenchTabCloseHotInput {
  readonly paneFound: boolean;
  readonly paneTabCount: number;
  readonly workspacePaneCount: number;
  readonly hasPaneTreeRoot: boolean;
  readonly closingActiveTab: boolean;
}

interface ClassifiedWorkbenchTabCloseFacts {
  readonly paneFound: boolean;
  readonly isOnlyTabInPane: boolean;
  readonly isOnlyPaneInWorkspace: boolean;
  readonly hasPaneTreeRoot: boolean;
  readonly closingActiveTab: boolean;
}

export const MAC_WORKBENCH_TAB_CLOSE_CHIPS: CompositeChip<
  readonly MacWorkbenchTabCloseRow[],
  MacWorkbenchTabCloseHotInput,
  MacWorkbenchTabCloseAction
> = bindTypedChips(
  'mac_workbench.tab_close.chips',
  'workbench_tab_close_facts',
  'workbench_tab_close_action',
  [
    chip<
      readonly MacWorkbenchTabCloseRow[],
      MacWorkbenchTabCloseHotInput,
      ClassifiedWorkbenchTabCloseFacts
    >(
      'classify_workbench_tab_close_facts',
      'workbench_tab_close_facts',
      'classified_workbench_tab_close_facts',
      'Pure',
      (_table, input) => ({
        paneFound: input.paneFound,
        isOnlyTabInPane: input.paneTabCount === 1,
        isOnlyPaneInWorkspace: input.workspacePaneCount === 1,
        hasPaneTreeRoot: input.hasPaneTreeRoot,
        closingActiveTab: input.closingActiveTab,
      }),
    ),
    chip<
      readonly MacWorkbenchTabCloseRow[],
      ClassifiedWorkbenchTabCloseFacts,
      MacWorkbenchTabCloseAction
    >(
      'decide_workbench_tab_close_action',
      'classified_workbench_tab_close_facts',
      'workbench_tab_close_action',
      'Pure',
      (table, facts) =>
        decideRow(
          table,
          (candidate) =>
            candidate.paneFound === facts.paneFound
            && (
              candidate.isOnlyTabInPane === undefined
              || candidate.isOnlyTabInPane === facts.isOnlyTabInPane
            )
            && (
              candidate.isOnlyPaneInWorkspace === undefined
              || candidate.isOnlyPaneInWorkspace === facts.isOnlyPaneInWorkspace
            )
            && (
              candidate.hasPaneTreeRoot === undefined
              || candidate.hasPaneTreeRoot === facts.hasPaneTreeRoot
            )
            && (
              candidate.closingActiveTab === undefined
              || candidate.closingActiveTab === facts.closingActiveTab
            ),
        ).action,
    ),
  ],
);

// ---------------------------------------------------------------------------
// 2. Mac Workbench Connection Open Route
//    Chip Spec §2.1 Cold Slot = readonly MacWorkbenchConnectionOpenRow[]
// ---------------------------------------------------------------------------

export type MacWorkbenchConnectionOpenAction =
  | 'activate-existing-connection-tab'
  | 'replace-pending-session-tab'
  | 'clear-stale-pending-replacement'
  | 'noop-missing-pane'
  | 'replace-active-empty-tab'
  | 'append-tab-to-pane';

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
export const MAC_WORKBENCH_CONNECTION_OPEN_TABLE: readonly MacWorkbenchConnectionOpenRow[] =
  Object.freeze([
    {
      forceAppend: false,
      hasExistingMatchingConnectionTab: true,
      hasPendingReplacement: undefined,
      pendingReplacementValid: undefined,
      hasTargetPane: undefined,
      activeTabIsEmpty: undefined,
      action: 'activate-existing-connection-tab',
    },
    {
      forceAppend: false,
      hasExistingMatchingConnectionTab: false,
      hasPendingReplacement: true,
      pendingReplacementValid: true,
      hasTargetPane: undefined,
      activeTabIsEmpty: undefined,
      action: 'replace-pending-session-tab',
    },
    {
      forceAppend: false,
      hasExistingMatchingConnectionTab: false,
      hasPendingReplacement: true,
      pendingReplacementValid: false,
      hasTargetPane: undefined,
      activeTabIsEmpty: undefined,
      action: 'clear-stale-pending-replacement',
    },
    {
      forceAppend: false,
      hasExistingMatchingConnectionTab: false,
      hasPendingReplacement: false,
      pendingReplacementValid: undefined,
      hasTargetPane: false,
      activeTabIsEmpty: undefined,
      action: 'noop-missing-pane',
    },
    {
      forceAppend: false,
      hasExistingMatchingConnectionTab: false,
      hasPendingReplacement: false,
      pendingReplacementValid: undefined,
      hasTargetPane: true,
      activeTabIsEmpty: true,
      action: 'replace-active-empty-tab',
    },
    {
      forceAppend: false,
      hasExistingMatchingConnectionTab: false,
      hasPendingReplacement: false,
      pendingReplacementValid: undefined,
      hasTargetPane: true,
      activeTabIsEmpty: false,
      action: 'append-tab-to-pane',
    },
    {
      forceAppend: true,
      hasExistingMatchingConnectionTab: undefined,
      hasPendingReplacement: undefined,
      pendingReplacementValid: undefined,
      hasTargetPane: false,
      activeTabIsEmpty: undefined,
      action: 'noop-missing-pane',
    },
    {
      forceAppend: true,
      hasExistingMatchingConnectionTab: undefined,
      hasPendingReplacement: undefined,
      pendingReplacementValid: undefined,
      hasTargetPane: true,
      activeTabIsEmpty: undefined,
      action: 'append-tab-to-pane',
    },
  ]);

export interface MacWorkbenchConnectionOpenHotInput {
  readonly forceAppend: boolean;
  readonly hasExistingMatchingConnectionTab: boolean;
  readonly hasPendingReplacement: boolean;
  readonly pendingReplacementValid: boolean;
  readonly hasTargetPane: boolean;
  readonly activeTabKind?: string | null;
}

interface ClassifiedWorkbenchConnectionOpenFacts {
  readonly forceAppend: boolean;
  readonly hasExistingMatchingConnectionTab: boolean;
  readonly hasPendingReplacement: boolean;
  readonly pendingReplacementValid: boolean;
  readonly hasTargetPane: boolean;
  readonly activeTabIsEmpty: boolean;
}

export const MAC_WORKBENCH_CONNECTION_OPEN_CHIPS: CompositeChip<
  readonly MacWorkbenchConnectionOpenRow[],
  MacWorkbenchConnectionOpenHotInput,
  MacWorkbenchConnectionOpenAction
> = bindTypedChips(
  'mac_workbench.connection_open_route.chips',
  'workbench_connection_open_facts',
  'workbench_connection_open_action',
  [
    chip<
      readonly MacWorkbenchConnectionOpenRow[],
      MacWorkbenchConnectionOpenHotInput,
      ClassifiedWorkbenchConnectionOpenFacts
    >(
      'classify_workbench_connection_open_facts',
      'workbench_connection_open_facts',
      'classified_workbench_connection_open_facts',
      'Pure',
      (_table, input) => ({
        forceAppend: input.forceAppend,
        hasExistingMatchingConnectionTab: input.hasExistingMatchingConnectionTab,
        hasPendingReplacement: input.hasPendingReplacement,
        pendingReplacementValid: input.pendingReplacementValid,
        hasTargetPane: input.hasTargetPane,
        activeTabIsEmpty: input.activeTabKind === 'empty',
      }),
    ),
    chip<
      readonly MacWorkbenchConnectionOpenRow[],
      ClassifiedWorkbenchConnectionOpenFacts,
      MacWorkbenchConnectionOpenAction
    >(
      'decide_workbench_connection_open_action',
      'classified_workbench_connection_open_facts',
      'workbench_connection_open_action',
      'Pure',
      (table, facts) =>
        decideRow(
          table,
          (candidate) =>
            candidate.forceAppend === facts.forceAppend
            && (
              candidate.hasExistingMatchingConnectionTab === undefined
              || candidate.hasExistingMatchingConnectionTab
                === facts.hasExistingMatchingConnectionTab
            )
            && (
              candidate.hasPendingReplacement === undefined
              || candidate.hasPendingReplacement === facts.hasPendingReplacement
            )
            && (
              candidate.pendingReplacementValid === undefined
              || candidate.pendingReplacementValid === facts.pendingReplacementValid
            )
            && (
              candidate.hasTargetPane === undefined
              || candidate.hasTargetPane === facts.hasTargetPane
            )
            && (
              candidate.activeTabIsEmpty === undefined
              || candidate.activeTabIsEmpty === facts.activeTabIsEmpty
            ),
        ).action,
    ),
  ],
);

// ---------------------------------------------------------------------------
// 3. Mac Workbench Remote Tiled Panels Sync Disposition
//    Chip Spec §2.1 Cold Slot = readonly MacWorkbenchTiledSyncRow[]
// ---------------------------------------------------------------------------

export type MacWorkbenchTiledSyncAction =
  | 'noop-missing-source'
  | 'noop-already-unslotted'
  | 'collapse-followers-and-clear-primary'
  | 'update-followers-in-place'
  | 'rebuild-two-row-grid';

export interface MacWorkbenchTiledSyncRow {
  readonly hasSourcePaneAndTab: boolean;
  readonly isMultiSlotLayout: boolean | undefined;
  readonly hasAnySlotOrFollowersToClear: boolean | undefined;
  readonly allFollowerIdsMatch: boolean | undefined;
  readonly action: MacWorkbenchTiledSyncAction;
}

// @table:decisions module=mac_workbench_model_chips object=MacWorkbenchTiledSyncDisposition
export const MAC_WORKBENCH_TILED_SYNC_TABLE: readonly MacWorkbenchTiledSyncRow[] =
  Object.freeze([
    {
      hasSourcePaneAndTab: false,
      isMultiSlotLayout: undefined,
      hasAnySlotOrFollowersToClear: undefined,
      allFollowerIdsMatch: undefined,
      action: 'noop-missing-source',
    },
    {
      hasSourcePaneAndTab: true,
      isMultiSlotLayout: false,
      hasAnySlotOrFollowersToClear: false,
      allFollowerIdsMatch: undefined,
      action: 'noop-already-unslotted',
    },
    {
      hasSourcePaneAndTab: true,
      isMultiSlotLayout: false,
      hasAnySlotOrFollowersToClear: true,
      allFollowerIdsMatch: undefined,
      action: 'collapse-followers-and-clear-primary',
    },
    {
      hasSourcePaneAndTab: true,
      isMultiSlotLayout: true,
      hasAnySlotOrFollowersToClear: undefined,
      allFollowerIdsMatch: true,
      action: 'update-followers-in-place',
    },
    {
      hasSourcePaneAndTab: true,
      isMultiSlotLayout: true,
      hasAnySlotOrFollowersToClear: undefined,
      allFollowerIdsMatch: false,
      action: 'rebuild-two-row-grid',
    },
  ]);

export interface MacWorkbenchTiledSyncHotInput {
  readonly hasSourcePaneAndTab: boolean;
  readonly slotCount: number;
  readonly sourceHasSlot: boolean;
  readonly existingFollowerCount: number;
  readonly allFollowerIdsMatch: boolean;
}

interface ClassifiedWorkbenchTiledSyncFacts {
  readonly hasSourcePaneAndTab: boolean;
  readonly isMultiSlotLayout: boolean;
  readonly hasAnySlotOrFollowersToClear: boolean;
  readonly allFollowerIdsMatch: boolean;
}

export const MAC_WORKBENCH_TILED_SYNC_CHIPS: CompositeChip<
  readonly MacWorkbenchTiledSyncRow[],
  MacWorkbenchTiledSyncHotInput,
  MacWorkbenchTiledSyncAction
> = bindTypedChips(
  'mac_workbench.tiled_sync.chips',
  'workbench_tiled_sync_facts',
  'workbench_tiled_sync_action',
  [
    chip<
      readonly MacWorkbenchTiledSyncRow[],
      MacWorkbenchTiledSyncHotInput,
      ClassifiedWorkbenchTiledSyncFacts
    >(
      'classify_workbench_tiled_sync_facts',
      'workbench_tiled_sync_facts',
      'classified_workbench_tiled_sync_facts',
      'Pure',
      (_table, input) => ({
        hasSourcePaneAndTab: input.hasSourcePaneAndTab,
        isMultiSlotLayout: input.slotCount >= 2,
        hasAnySlotOrFollowersToClear:
          input.sourceHasSlot || input.existingFollowerCount > 0,
        allFollowerIdsMatch: input.allFollowerIdsMatch,
      }),
    ),
    chip<
      readonly MacWorkbenchTiledSyncRow[],
      ClassifiedWorkbenchTiledSyncFacts,
      MacWorkbenchTiledSyncAction
    >(
      'decide_workbench_tiled_sync_action',
      'classified_workbench_tiled_sync_facts',
      'workbench_tiled_sync_action',
      'Pure',
      (table, facts) =>
        decideRow(
          table,
          (candidate) =>
            candidate.hasSourcePaneAndTab === facts.hasSourcePaneAndTab
            && (
              candidate.isMultiSlotLayout === undefined
              || candidate.isMultiSlotLayout === facts.isMultiSlotLayout
            )
            && (
              candidate.hasAnySlotOrFollowersToClear === undefined
              || candidate.hasAnySlotOrFollowersToClear
                === facts.hasAnySlotOrFollowersToClear
            )
            && (
              candidate.allFollowerIdsMatch === undefined
              || candidate.allFollowerIdsMatch === facts.allFollowerIdsMatch
            ),
        ).action,
    ),
  ],
);

// ---------------------------------------------------------------------------
// 4. Mac Workbench Tab Target Resolution
//    Chip Spec §2.1 Cold Slot = readonly MacWorkbenchTargetResolveRow[]
// ---------------------------------------------------------------------------

export type MacWorkbenchTargetResolveSource =
  | 'reject-unsupported-tab-kind'
  | 'resolve-from-persisted-host'
  | 'resolve-from-draft-target'
  | 'reject-missing-target';

export interface MacWorkbenchTargetResolveRow {
  readonly isRemoteTargetTabKind: boolean;
  readonly canResolvePersistedHost: boolean | undefined;
  readonly hasDraftTarget: boolean | undefined;
  readonly source: MacWorkbenchTargetResolveSource;
}

// @table:decisions module=mac_workbench_model_chips object=MacWorkbenchTabTargetResolution
export const MAC_WORKBENCH_TARGET_RESOLVE_TABLE: readonly MacWorkbenchTargetResolveRow[] =
  Object.freeze([
    {
      isRemoteTargetTabKind: false,
      canResolvePersistedHost: undefined,
      hasDraftTarget: undefined,
      source: 'reject-unsupported-tab-kind',
    },
    {
      isRemoteTargetTabKind: true,
      canResolvePersistedHost: true,
      hasDraftTarget: undefined,
      source: 'resolve-from-persisted-host',
    },
    {
      isRemoteTargetTabKind: true,
      canResolvePersistedHost: false,
      hasDraftTarget: true,
      source: 'resolve-from-draft-target',
    },
    {
      isRemoteTargetTabKind: true,
      canResolvePersistedHost: false,
      hasDraftTarget: false,
      source: 'reject-missing-target',
    },
  ]);

export interface MacWorkbenchTargetResolveHotInput {
  readonly tabKind?: string | null;
  readonly hasPersistedHostId: boolean;
  readonly persistedHostFound: boolean;
  readonly hasDraftTarget: boolean;
}

interface ClassifiedWorkbenchTargetResolveFacts {
  readonly isRemoteTargetTabKind: boolean;
  readonly canResolvePersistedHost: boolean;
  readonly hasDraftTarget: boolean;
}

export const MAC_WORKBENCH_TARGET_RESOLVE_CHIPS: CompositeChip<
  readonly MacWorkbenchTargetResolveRow[],
  MacWorkbenchTargetResolveHotInput,
  MacWorkbenchTargetResolveSource
> = bindTypedChips(
  'mac_workbench.target_resolve.chips',
  'workbench_tab_target_facts',
  'workbench_tab_target_source',
  [
    chip<
      readonly MacWorkbenchTargetResolveRow[],
      MacWorkbenchTargetResolveHotInput,
      ClassifiedWorkbenchTargetResolveFacts
    >(
      'classify_workbench_tab_target_facts',
      'workbench_tab_target_facts',
      'classified_workbench_tab_target_facts',
      'Pure',
      (_table, input) => ({
        isRemoteTargetTabKind:
          input.tabKind === 'connection' || input.tabKind === 'remote-stream',
        canResolvePersistedHost:
          input.hasPersistedHostId && input.persistedHostFound,
        hasDraftTarget: input.hasDraftTarget,
      }),
    ),
    chip<
      readonly MacWorkbenchTargetResolveRow[],
      ClassifiedWorkbenchTargetResolveFacts,
      MacWorkbenchTargetResolveSource
    >(
      'decide_workbench_tab_target_source',
      'classified_workbench_tab_target_facts',
      'workbench_tab_target_source',
      'Pure',
      (table, facts) =>
        decideRow(
          table,
          (candidate) =>
            candidate.isRemoteTargetTabKind === facts.isRemoteTargetTabKind
            && (
              candidate.canResolvePersistedHost === undefined
              || candidate.canResolvePersistedHost === facts.canResolvePersistedHost
            )
            && (
              candidate.hasDraftTarget === undefined
              || candidate.hasDraftTarget === facts.hasDraftTarget
            ),
        ).source,
    ),
  ],
);
