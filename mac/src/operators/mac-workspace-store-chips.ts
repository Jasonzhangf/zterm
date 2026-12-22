// @policy-table


import { evalNetworkWasm } from '@zterm/shared';

interface WasmMacChip<TTable, TInput, TOutput> {
  run(table: TTable, input: TInput): TOutput;
}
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

export const MAC_WORKSPACE_TREE_UPGRADE_CHIPS: WasmMacChip<
  readonly MacWorkspaceTreeUpgradeRow[],
  MacWorkspaceTreeUpgradeHotInput,
  MacWorkspaceTreeUpgradeOutput
> = {
    run(table, input) {
      return evalNetworkWasm<{ table: readonly MacWorkspaceTreeUpgradeRow[]; input: MacWorkspaceTreeUpgradeHotInput }, MacWorkspaceTreeUpgradeOutput>('mac_mac_workspace_store_tree_upgrade', { table, input });
    },
  };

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

export const MAC_WORKSPACE_TAB_CREATION_CHIPS: WasmMacChip<
  readonly MacWorkspaceTabCreationRow[],
  MacWorkspaceTabCreationHotInput,
  MacWorkspaceTabCreationOutput
> = {
    run(table, input) {
      return evalNetworkWasm<{ table: readonly MacWorkspaceTabCreationRow[]; input: MacWorkspaceTabCreationHotInput }, MacWorkspaceTabCreationOutput>('mac_mac_workspace_store_tab_creation', { table, input });
    },
  };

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

export const MAC_WORKSPACE_TAB_OPEN_CHIPS: WasmMacChip<
  readonly MacWorkspaceTabOpenRow[],
  MacWorkspaceTabOpenHotInput,
  MacWorkspaceTabOpenOutput
> = {
    run(table, input) {
      return evalNetworkWasm<{ table: readonly MacWorkspaceTabOpenRow[]; input: MacWorkspaceTabOpenHotInput }, MacWorkspaceTabOpenOutput>('mac_mac_workspace_store_tab_open', { table, input });
    },
  };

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

export const MAC_WORKSPACE_STORE_TAB_CLOSE_CHIPS: WasmMacChip<
  readonly MacWorkspaceStoreTabCloseRow[],
  MacWorkspaceStoreTabCloseHotInput,
  MacWorkspaceStoreTabCloseAction
> = {
    run(table, input) {
      return evalNetworkWasm<{ table: readonly MacWorkspaceStoreTabCloseRow[]; input: MacWorkspaceStoreTabCloseHotInput }, MacWorkspaceStoreTabCloseAction>('mac_mac_workspace_store_tab_close', { table, input });
    },
  };
