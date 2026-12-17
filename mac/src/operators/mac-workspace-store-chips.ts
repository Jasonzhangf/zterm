import {
  bindTypedChips,
  chip,
  decideRow,
  type CompositeChip,
} from '@zterm/shared';

// ---------------------------------------------------------------------------
// 1. Mac Workspace Store Pane Tree Upgrade & Active-Pane Resolution Policy
//    Chip Spec §2.1 Cold Slot = readonly MacWorkspaceTreeUpgradeRow[]
// ---------------------------------------------------------------------------

export type MacWorkspaceTreeResolution =
  | 'reject-empty-panes'
  | 'reuse-previous-tree'
  | 'rebuild-from-flat-panes';

export type MacWorkspaceActivePaneSource =
  | 'override'
  | 'workspace-active'
  | 'first-pane-fallback';

export interface MacWorkspaceTreeUpgradeRow {
  readonly hasPanes: boolean;
  readonly canReusePreviousTree: boolean | undefined;
  readonly treeResolution: MacWorkspaceTreeResolution;
}

// @table:decisions module=mac_workspace_store_chips object=MacWorkspaceStoreTreeUpgradePolicy
export const MAC_WORKSPACE_TREE_UPGRADE_TABLE: readonly MacWorkspaceTreeUpgradeRow[] =
  Object.freeze([
    {
      hasPanes: false,
      canReusePreviousTree: undefined,
      treeResolution: 'reject-empty-panes',
    },
    {
      hasPanes: true,
      canReusePreviousTree: true,
      treeResolution: 'reuse-previous-tree',
    },
    {
      hasPanes: true,
      canReusePreviousTree: false,
      treeResolution: 'rebuild-from-flat-panes',
    },
  ]);

export interface MacWorkspaceTreeUpgradeHotInput {
  readonly paneCount: number;
  readonly hasPreviousTree: boolean;
  readonly previousTreeLeafIdsMatchPanes: boolean;
  readonly hasPreviousLastSplit: boolean;
  readonly previousLastSplitNewPanePresent: boolean;
  readonly hasActivePaneIdOverride: boolean;
  readonly workspaceActivePanePresent: boolean;
}

interface ClassifiedMacWorkspaceTreeUpgradeFacts {
  readonly hasPanes: boolean;
  readonly canReusePreviousTree: boolean;
  readonly retainLastSplitBreadcrumb: boolean;
  readonly activePaneSource: MacWorkspaceActivePaneSource;
}

export interface MacWorkspaceTreeUpgradeOutput {
  readonly treeResolution: MacWorkspaceTreeResolution;
  readonly retainLastSplitBreadcrumb: boolean;
  readonly activePaneSource: MacWorkspaceActivePaneSource;
}

export const MAC_WORKSPACE_TREE_UPGRADE_CHIPS: CompositeChip<
  readonly MacWorkspaceTreeUpgradeRow[],
  MacWorkspaceTreeUpgradeHotInput,
  MacWorkspaceTreeUpgradeOutput
> = bindTypedChips(
  'mac_workspace_store.tree_upgrade.chips',
  'mac_workspace_tree_upgrade_facts',
  'mac_workspace_tree_upgrade_plan',
  [
    chip<
      readonly MacWorkspaceTreeUpgradeRow[],
      MacWorkspaceTreeUpgradeHotInput,
      ClassifiedMacWorkspaceTreeUpgradeFacts
    >(
      'classify_mac_workspace_tree_upgrade_facts',
      'mac_workspace_tree_upgrade_facts',
      'classified_mac_workspace_tree_upgrade_facts',
      'Pure',
      (_table, input) => ({
        hasPanes: input.paneCount > 0,
        canReusePreviousTree:
          input.hasPreviousTree && input.previousTreeLeafIdsMatchPanes,
        retainLastSplitBreadcrumb:
          input.hasPreviousLastSplit && input.previousLastSplitNewPanePresent,
        activePaneSource: input.hasActivePaneIdOverride
          ? 'override'
          : input.workspaceActivePanePresent
            ? 'workspace-active'
            : 'first-pane-fallback',
      }),
    ),
    chip<
      readonly MacWorkspaceTreeUpgradeRow[],
      ClassifiedMacWorkspaceTreeUpgradeFacts,
      MacWorkspaceTreeUpgradeOutput
    >(
      'decide_mac_workspace_tree_upgrade',
      'classified_mac_workspace_tree_upgrade_facts',
      'mac_workspace_tree_upgrade_plan',
      'Pure',
      (table, facts) => {
        const row = decideRow(
          table,
          (candidate) =>
            candidate.hasPanes === facts.hasPanes
            && (
              candidate.canReusePreviousTree === undefined
              || candidate.canReusePreviousTree === facts.canReusePreviousTree
            ),
        );
        return {
          treeResolution: row.treeResolution,
          retainLastSplitBreadcrumb: facts.retainLastSplitBreadcrumb,
          activePaneSource: facts.activePaneSource,
        };
      },
    ),
  ],
);

// ---------------------------------------------------------------------------
// 2. Mac Workspace Store Tab Creation Title & Kind Fallback Policy
//    Chip Spec §2.1 Cold Slot = readonly MacWorkspaceTabCreationRow[]
// ---------------------------------------------------------------------------

export type MacWorkspaceTabCreationMode = 'remote' | 'local-tmux';
export type MacWorkspaceTabTitleSource =
  | 'explicit-title'
  | 'session-name'
  | 'server-id'
  | 'default-fallback';

export interface MacWorkspaceTabCreationRow {
  readonly mode: MacWorkspaceTabCreationMode;
  readonly hasExplicitTitle: boolean;
  readonly hasSessionName: boolean | undefined;
  readonly hasServerId: boolean | undefined;
  readonly titleSource: MacWorkspaceTabTitleSource;
  readonly defaultFallbackTitle: string;
}

// @table:decisions module=mac_workspace_store_chips object=MacWorkspaceStoreTabCreationPolicy
export const MAC_WORKSPACE_TAB_CREATION_TABLE: readonly MacWorkspaceTabCreationRow[] =
  Object.freeze([
    {
      mode: 'remote',
      hasExplicitTitle: true,
      hasSessionName: undefined,
      hasServerId: undefined,
      titleSource: 'explicit-title',
      defaultFallbackTitle: 'Remote session',
    },
    {
      mode: 'remote',
      hasExplicitTitle: false,
      hasSessionName: true,
      hasServerId: undefined,
      titleSource: 'session-name',
      defaultFallbackTitle: 'Remote session',
    },
    {
      mode: 'remote',
      hasExplicitTitle: false,
      hasSessionName: false,
      hasServerId: true,
      titleSource: 'server-id',
      defaultFallbackTitle: 'Remote session',
    },
    {
      mode: 'remote',
      hasExplicitTitle: false,
      hasSessionName: false,
      hasServerId: false,
      titleSource: 'default-fallback',
      defaultFallbackTitle: 'Remote session',
    },
    {
      mode: 'local-tmux',
      hasExplicitTitle: true,
      hasSessionName: undefined,
      hasServerId: undefined,
      titleSource: 'explicit-title',
      defaultFallbackTitle: 'Local tmux',
    },
    {
      mode: 'local-tmux',
      hasExplicitTitle: false,
      hasSessionName: true,
      hasServerId: undefined,
      titleSource: 'session-name',
      defaultFallbackTitle: 'Local tmux',
    },
    {
      mode: 'local-tmux',
      hasExplicitTitle: false,
      hasSessionName: false,
      hasServerId: undefined,
      titleSource: 'default-fallback',
      defaultFallbackTitle: 'Local tmux',
    },
  ]);

export interface MacWorkspaceTabCreationHotInput {
  readonly mode: MacWorkspaceTabCreationMode;
  readonly requestedRemoteKind?: 'remote' | 'remote-stream' | null;
  readonly trimmedTitleLength: number;
  readonly trimmedSessionNameLength: number;
  readonly trimmedServerIdLength: number;
}

interface ClassifiedMacWorkspaceTabCreationFacts {
  readonly mode: MacWorkspaceTabCreationMode;
  readonly isRemoteStreamKind: boolean;
  readonly hasExplicitTitle: boolean;
  readonly hasSessionName: boolean;
  readonly hasServerId: boolean;
}

export interface MacWorkspaceTabCreationOutput {
  readonly resolvedKind: 'remote' | 'remote-stream' | 'local-tmux';
  readonly titleSource: MacWorkspaceTabTitleSource;
  readonly defaultFallbackTitle: string;
}

export const MAC_WORKSPACE_TAB_CREATION_CHIPS: CompositeChip<
  readonly MacWorkspaceTabCreationRow[],
  MacWorkspaceTabCreationHotInput,
  MacWorkspaceTabCreationOutput
> = bindTypedChips(
  'mac_workspace_store.tab_creation.chips',
  'mac_workspace_tab_creation_facts',
  'mac_workspace_tab_creation_plan',
  [
    chip<
      readonly MacWorkspaceTabCreationRow[],
      MacWorkspaceTabCreationHotInput,
      ClassifiedMacWorkspaceTabCreationFacts
    >(
      'classify_mac_workspace_tab_creation_facts',
      'mac_workspace_tab_creation_facts',
      'classified_mac_workspace_tab_creation_facts',
      'Pure',
      (_table, input) => ({
        mode: input.mode,
        isRemoteStreamKind:
          input.mode === 'remote'
          && input.requestedRemoteKind === 'remote-stream',
        hasExplicitTitle: input.trimmedTitleLength > 0,
        hasSessionName: input.trimmedSessionNameLength > 0,
        hasServerId: input.trimmedServerIdLength > 0,
      }),
    ),
    chip<
      readonly MacWorkspaceTabCreationRow[],
      ClassifiedMacWorkspaceTabCreationFacts,
      MacWorkspaceTabCreationOutput
    >(
      'decide_mac_workspace_tab_creation',
      'classified_mac_workspace_tab_creation_facts',
      'mac_workspace_tab_creation_plan',
      'Pure',
      (table, facts) => {
        const row = decideRow(
          table,
          (candidate) =>
            candidate.mode === facts.mode
            && candidate.hasExplicitTitle === facts.hasExplicitTitle
            && (
              candidate.hasSessionName === undefined
              || candidate.hasSessionName === facts.hasSessionName
            )
            && (
              candidate.hasServerId === undefined
              || candidate.hasServerId === facts.hasServerId
            ),
        );
        return {
          resolvedKind:
            facts.mode === 'local-tmux'
              ? 'local-tmux'
              : facts.isRemoteStreamKind
                ? 'remote-stream'
                : 'remote',
          titleSource: row.titleSource,
          defaultFallbackTitle: row.defaultFallbackTitle,
        };
      },
    ),
  ],
);

// ---------------------------------------------------------------------------
// 3. Mac Workspace Store Tab Open Target & Empty-Tab Replacement Policy
//    Chip Spec §2.1 Cold Slot = readonly MacWorkspaceTabOpenRow[]
// ---------------------------------------------------------------------------

export type MacWorkspaceTabOpenPaneSource =
  | 'none'
  | 'requested-pane'
  | 'first-pane-fallback';

export type MacWorkspaceTabOpenAction =
  | 'noop-no-pane'
  | 'replace-single-empty-tab'
  | 'append-tab';

export interface MacWorkspaceTabOpenRow {
  readonly requestedPaneFound: boolean;
  readonly hasFallbackFirstPane: boolean | undefined;
  readonly canReplaceSingleEmptyTab: boolean | undefined;
  readonly paneSource: MacWorkspaceTabOpenPaneSource;
  readonly openAction: MacWorkspaceTabOpenAction;
}

// @table:decisions module=mac_workspace_store_chips object=MacWorkspaceStoreTabOpenPolicy
export const MAC_WORKSPACE_TAB_OPEN_TABLE: readonly MacWorkspaceTabOpenRow[] =
  Object.freeze([
    {
      requestedPaneFound: false,
      hasFallbackFirstPane: false,
      canReplaceSingleEmptyTab: undefined,
      paneSource: 'none',
      openAction: 'noop-no-pane',
    },
    {
      requestedPaneFound: false,
      hasFallbackFirstPane: true,
      canReplaceSingleEmptyTab: true,
      paneSource: 'first-pane-fallback',
      openAction: 'replace-single-empty-tab',
    },
    {
      requestedPaneFound: false,
      hasFallbackFirstPane: true,
      canReplaceSingleEmptyTab: false,
      paneSource: 'first-pane-fallback',
      openAction: 'append-tab',
    },
    {
      requestedPaneFound: true,
      hasFallbackFirstPane: undefined,
      canReplaceSingleEmptyTab: true,
      paneSource: 'requested-pane',
      openAction: 'replace-single-empty-tab',
    },
    {
      requestedPaneFound: true,
      hasFallbackFirstPane: undefined,
      canReplaceSingleEmptyTab: false,
      paneSource: 'requested-pane',
      openAction: 'append-tab',
    },
  ]);

export interface MacWorkspaceTabOpenHotInput {
  readonly requestedPaneFound: boolean;
  readonly workspacePaneCount: number;
  readonly appendRequested: boolean;
  readonly targetPaneTabCount: number;
  readonly firstTabKind?: string | null;
}

interface ClassifiedMacWorkspaceTabOpenFacts {
  readonly requestedPaneFound: boolean;
  readonly hasFallbackFirstPane: boolean;
  readonly canReplaceSingleEmptyTab: boolean;
}

export interface MacWorkspaceTabOpenOutput {
  readonly paneSource: MacWorkspaceTabOpenPaneSource;
  readonly openAction: MacWorkspaceTabOpenAction;
}

export const MAC_WORKSPACE_TAB_OPEN_CHIPS: CompositeChip<
  readonly MacWorkspaceTabOpenRow[],
  MacWorkspaceTabOpenHotInput,
  MacWorkspaceTabOpenOutput
> = bindTypedChips(
  'mac_workspace_store.tab_open.chips',
  'mac_workspace_tab_open_facts',
  'mac_workspace_tab_open_plan',
  [
    chip<
      readonly MacWorkspaceTabOpenRow[],
      MacWorkspaceTabOpenHotInput,
      ClassifiedMacWorkspaceTabOpenFacts
    >(
      'classify_mac_workspace_tab_open_facts',
      'mac_workspace_tab_open_facts',
      'classified_mac_workspace_tab_open_facts',
      'Pure',
      (_table, input) => ({
        requestedPaneFound: input.requestedPaneFound,
        hasFallbackFirstPane: input.workspacePaneCount > 0,
        canReplaceSingleEmptyTab:
          !input.appendRequested
          && input.targetPaneTabCount === 1
          && input.firstTabKind === 'empty',
      }),
    ),
    chip<
      readonly MacWorkspaceTabOpenRow[],
      ClassifiedMacWorkspaceTabOpenFacts,
      MacWorkspaceTabOpenOutput
    >(
      'decide_mac_workspace_tab_open',
      'classified_mac_workspace_tab_open_facts',
      'mac_workspace_tab_open_plan',
      'Pure',
      (table, facts) => {
        const row = decideRow(
          table,
          (candidate) =>
            candidate.requestedPaneFound === facts.requestedPaneFound
            && (
              candidate.hasFallbackFirstPane === undefined
              || candidate.hasFallbackFirstPane === facts.hasFallbackFirstPane
            )
            && (
              candidate.canReplaceSingleEmptyTab === undefined
              || candidate.canReplaceSingleEmptyTab
                === facts.canReplaceSingleEmptyTab
            ),
        );
        return {
          paneSource: row.paneSource,
          openAction: row.openAction,
        };
      },
    ),
  ],
);

// ---------------------------------------------------------------------------
// 4. Mac Workspace Store Tab Close & Split Collapse Policy
//    Chip Spec §2.1 Cold Slot = readonly MacWorkspaceStoreTabCloseRow[]
// ---------------------------------------------------------------------------

export type MacWorkspaceStoreTabCloseAction =
  | 'noop-tab-not-found'
  | 'reset-last-pane-to-empty'
  | 'remove-pane-and-collapse-split'
  | 'remove-tab-focus-tail-remaining'
  | 'remove-tab-preserve-active';

export interface MacWorkspaceStoreTabCloseRow {
  readonly paneFound: boolean;
  readonly isLastTabInPane: boolean | undefined;
  readonly isLastPaneInWorkspace: boolean | undefined;
  readonly closingActiveTab: boolean | undefined;
  readonly closeAction: MacWorkspaceStoreTabCloseAction;
}

// @table:decisions module=mac_workspace_store_chips object=MacWorkspaceStoreTabClosePolicy
export const MAC_WORKSPACE_STORE_TAB_CLOSE_TABLE: readonly MacWorkspaceStoreTabCloseRow[] =
  Object.freeze([
    {
      paneFound: false,
      isLastTabInPane: undefined,
      isLastPaneInWorkspace: undefined,
      closingActiveTab: undefined,
      closeAction: 'noop-tab-not-found',
    },
    {
      paneFound: true,
      isLastTabInPane: true,
      isLastPaneInWorkspace: true,
      closingActiveTab: undefined,
      closeAction: 'reset-last-pane-to-empty',
    },
    {
      paneFound: true,
      isLastTabInPane: true,
      isLastPaneInWorkspace: false,
      closingActiveTab: undefined,
      closeAction: 'remove-pane-and-collapse-split',
    },
    {
      paneFound: true,
      isLastTabInPane: false,
      isLastPaneInWorkspace: undefined,
      closingActiveTab: true,
      closeAction: 'remove-tab-focus-tail-remaining',
    },
    {
      paneFound: true,
      isLastTabInPane: false,
      isLastPaneInWorkspace: undefined,
      closingActiveTab: false,
      closeAction: 'remove-tab-preserve-active',
    },
  ]);

export interface MacWorkspaceStoreTabCloseHotInput {
  readonly paneFound: boolean;
  readonly paneTabCount: number;
  readonly workspacePaneCount: number;
  readonly closingActiveTab: boolean;
}

interface ClassifiedMacWorkspaceStoreTabCloseFacts {
  readonly paneFound: boolean;
  readonly isLastTabInPane: boolean;
  readonly isLastPaneInWorkspace: boolean;
  readonly closingActiveTab: boolean;
}

export const MAC_WORKSPACE_STORE_TAB_CLOSE_CHIPS: CompositeChip<
  readonly MacWorkspaceStoreTabCloseRow[],
  MacWorkspaceStoreTabCloseHotInput,
  MacWorkspaceStoreTabCloseAction
> = bindTypedChips(
  'mac_workspace_store.tab_close.chips',
  'mac_workspace_store_tab_close_facts',
  'mac_workspace_store_tab_close_action',
  [
    chip<
      readonly MacWorkspaceStoreTabCloseRow[],
      MacWorkspaceStoreTabCloseHotInput,
      ClassifiedMacWorkspaceStoreTabCloseFacts
    >(
      'classify_mac_workspace_store_tab_close_facts',
      'mac_workspace_store_tab_close_facts',
      'classified_mac_workspace_store_tab_close_facts',
      'Pure',
      (_table, input) => ({
        paneFound: input.paneFound,
        isLastTabInPane: input.paneTabCount === 1,
        isLastPaneInWorkspace: input.workspacePaneCount === 1,
        closingActiveTab: input.closingActiveTab,
      }),
    ),
    chip<
      readonly MacWorkspaceStoreTabCloseRow[],
      ClassifiedMacWorkspaceStoreTabCloseFacts,
      MacWorkspaceStoreTabCloseAction
    >(
      'decide_mac_workspace_store_tab_close_action',
      'classified_mac_workspace_store_tab_close_facts',
      'mac_workspace_store_tab_close_action',
      'Pure',
      (table, facts) =>
        decideRow(
          table,
          (candidate) =>
            candidate.paneFound === facts.paneFound
            && (
              candidate.isLastTabInPane === undefined
              || candidate.isLastTabInPane === facts.isLastTabInPane
            )
            && (
              candidate.isLastPaneInWorkspace === undefined
              || candidate.isLastPaneInWorkspace
                === facts.isLastPaneInWorkspace
            )
            && (
              candidate.closingActiveTab === undefined
              || candidate.closingActiveTab === facts.closingActiveTab
            ),
        ).closeAction,
    ),
  ],
);
