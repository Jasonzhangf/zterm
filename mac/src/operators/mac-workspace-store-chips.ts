import { MAC_WORKSPACE_TREE_UPGRADE_TABLE, MAC_WORKSPACE_TAB_CREATION_TABLE, MAC_WORKSPACE_TAB_OPEN_TABLE, MAC_WORKSPACE_STORE_TAB_CLOSE_TABLE } from './mac-workspace-store-chips.tables.generated';
// @policy-table


import { networkWasmChip } from '@zterm/shared';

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

export const MAC_WORKSPACE_TREE_UPGRADE_CHIPS = networkWasmChip<readonly MacWorkspaceTreeUpgradeRow[], MacWorkspaceTreeUpgradeHotInput, MacWorkspaceTreeUpgradeOutput>('mac_mac_workspace_store_tree_upgrade');;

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

export const MAC_WORKSPACE_TAB_CREATION_CHIPS = networkWasmChip<readonly MacWorkspaceTabCreationRow[], MacWorkspaceTabCreationHotInput, MacWorkspaceTabCreationOutput>('mac_mac_workspace_store_tab_creation');;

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

export const MAC_WORKSPACE_TAB_OPEN_CHIPS = networkWasmChip<readonly MacWorkspaceTabOpenRow[], MacWorkspaceTabOpenHotInput, MacWorkspaceTabOpenOutput>('mac_mac_workspace_store_tab_open');;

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

export const MAC_WORKSPACE_STORE_TAB_CLOSE_CHIPS = networkWasmChip<readonly MacWorkspaceStoreTabCloseRow[], MacWorkspaceStoreTabCloseHotInput, MacWorkspaceStoreTabCloseAction>('mac_mac_workspace_store_tab_close');;

export { MAC_WORKSPACE_TREE_UPGRADE_TABLE, MAC_WORKSPACE_TAB_CREATION_TABLE, MAC_WORKSPACE_TAB_OPEN_TABLE, MAC_WORKSPACE_STORE_TAB_CLOSE_TABLE };
