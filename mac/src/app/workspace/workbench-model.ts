// @policy-table
import {
  addPaneToWorkspace,
  buildSplitTreeFromPanes,
  closeSplitTreePane,
  cloneWorkspaceState,
  createWorkspacePane,
  findSplitTreeLeaf,
  listSplitTreePaneIds,
  removePaneFromWorkspace,
  resizeSplitTreeNode,
  setActivePane,
  splitTreePane,
  updateWorkspacePane,
  type SplitTreeNode,
  type WorkspacePane,
  type WorkspaceState,
  type WorkspaceTab,
} from '@zterm/shared';
import { DEFAULT_BRIDGE_PORT, extractCanonicalAppName } from '@zterm/shared';

export const MAC_MAX_WORKSPACE_PANES = Number.POSITIVE_INFINITY;
import type { EditableHost, Host } from '@zterm/shared';
import { selectWorkspaceFocus } from '@zterm/shared/workspace/workspace-focus';
import {
  buildLocalTmuxMacRuntimeKey,
  buildRemoteControlMacRuntimeKey,
  buildRemoteMacRuntimeKey,
  createEmptyMacTab,
  createLocalTmuxMacTab,
  createMacWorkspacePane,
  createRemoteMacTab,
  parseMacWorkspaceRecord,
  type MacPaneTreeNode,
  type MacPaneRecord,
  type MacRemoteStreamAppDescriptor,
  type MacRuntimeKey,
  type MacTabRecord,
  type MacWorkspaceRecord,
} from './workspace-store';
export type { MacRemoteStreamAppDescriptor };
import {
  MAC_WORKBENCH_APP_TAB_LIFECYCLE_CHIPS,
  MAC_WORKBENCH_APP_TAB_LIFECYCLE_TABLE,
  MAC_WORKBENCH_CONNECTION_OPEN_CHIPS,
  MAC_WORKBENCH_CONNECTION_OPEN_TABLE,
  DEFAULT_MAC_WORKBENCH_PANE_SPLIT_POLICY,
  MAC_WORKBENCH_PANE_MUTATION_CHIPS,
  MAC_WORKBENCH_PANE_MUTATION_TABLE,
  MAC_WORKBENCH_PANE_SPLIT_CHIPS,
  MAC_WORKBENCH_TAB_MOVE_CHIPS,
  MAC_WORKBENCH_TAB_MOVE_TABLE,
  MAC_WORKBENCH_TAB_CLOSE_CHIPS,
  MAC_WORKBENCH_TAB_CLOSE_TABLE,
  MAC_WORKBENCH_TARGET_RESOLVE_CHIPS,
  MAC_WORKBENCH_TARGET_RESOLVE_TABLE,
  MAC_WORKBENCH_TILED_SYNC_CHIPS,
  MAC_WORKBENCH_TILED_SYNC_TABLE,
} from '../../operators/mac-workbench-model-chips';
import {
  buildTreeFromSavedSharedGroupLayout,
  resolveSharedGroupAppKeys,
  type MacSharedGroupLayoutRecord,
  type SharedGroupLeafCandidate,
} from './shared-group-layout-memory';
import {
  resolveMacRemoteStreamSourceKind,
  resolveMacStreamSourceBehavior,
  type MacRemoteStreamSourceKind,
} from '../../operators/mac-source-policy';
export type { MacRemoteStreamSourceKind };
export interface MacRemoteStreamSlotMeta {
  targetId: string;
  pid: number;
  windowId: number;
  nx: number;
  ny: number;
  nw: number;
  nh: number;
  origWidth?: number;
  origHeight?: number;
  title: string;
}
export interface MacWorkbenchTab extends WorkspaceTab {
  id: string;
  kind: 'empty' | 'connection' | 'local-tmux' | 'remote-stream' | 'web';
  title: string;
  runtimeKey?: MacRuntimeKey;
  persistedHostId?: string;
  sessionName?: string;
  draftTarget?: EditableHost;
  localSessionName?: string;
  webUrl?: string;
  preferredTargetKind?: 'browser' | 'any';
  remoteStreamSourceKey?: string;
  remoteStreamGroupId?: string;
  remoteStreamSourceKind?: MacRemoteStreamSourceKind;
  remoteStreamSlot?: MacRemoteStreamSlotMeta;
  remoteStreamMode?: 'desktop' | 'multi-app' | 'fullscreen-app';
  remoteStreamTargetId?: string;
  remoteStreamAppName?: string;
  remoteStreamAppBundleId?: string;
  remoteStreamIsolation?: 'merged' | 'standalone';
  remoteStreamSelectedTargetIds?: string[];
  remoteStreamSelectedApps?: MacRemoteStreamAppDescriptor[];
}
export type MacPaneSplitDirection = 'up' | 'down' | 'left' | 'right';
export interface MacAppTabContainer {
  id: string;
  title: string;
  customTitle?: boolean;
  floating?: boolean;
  workspace: WorkspaceState<MacWorkbenchTab>;
  paneTreeRoot?: SplitTreeNode<MacWorkbenchTab>;
}
export interface MacWorkbenchState {
  workspace: WorkspaceState<MacWorkbenchTab>;
  paneTreeRoot?: SplitTreeNode<MacWorkbenchTab>;
  appTabs?: MacAppTabContainer[];
  activeAppTabId?: string;
  launcherOpen: boolean;
  pendingSessionReplacement?: {
    paneId: string;
    tabId: string;
  };
}
function convertPaneTreeRecordToWorkbenchTree(
  node: MacPaneTreeNode,
  panes: MacPaneRecord[],
  hosts: Host[],
): SplitTreeNode<MacWorkbenchTab> {
return (node.type === 'leaf') ? (() => {
    const pane = panes.find((candidate) => candidate.id === node.pane.id) ?? node.pane;
    return {
      id: node.id,
      type: 'leaf',
      pane: {
        id: pane.id,
        tabs: pane.tabs.map((tab) => tabRecordToWorkbenchTab(tab, hosts)),
        activeTabId: pane.activeTabId,
      },
    };
  })() : (() => {
return {
    ...node,
    first: convertPaneTreeRecordToWorkbenchTree(node.first, panes, hosts),
    second: convertPaneTreeRecordToWorkbenchTree(node.second, panes, hosts),
  };
})();
}
function materializeWorkbenchTree(
  node: SplitTreeNode<MacWorkbenchTab>,
  panes: MacPaneRecord[],
): MacPaneTreeNode {
return (node.type === 'leaf') ? (() => {
const pane = panes.find((candidate) => candidate.id === node.pane.id);
return (!pane) ? (() => {
      throw new Error(`Mac workbench tree leaf ${node.pane.id} is missing from workspace panes`);
    })() : (() => {
return {
      id: node.id,
      type: 'leaf',
      pane: {
        id: pane.id,
        tabs: pane.tabs,
        activeTabId: pane.activeTabId,
      },
    };
})();
})() : (() => {
return {
    ...node,
    first: materializeWorkbenchTree(node.first, panes),
    second: materializeWorkbenchTree(node.second, panes),
  };
})();
}
function createId(prefix: string) {
return (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') ? (() => {
    return `${prefix}-${crypto.randomUUID()}`;
  })() : (() => {
return `${prefix}-${Math.random().toString(36).slice(2, 10)}`;
})();
}
function projectWorkspacePanesIntoTree(
  node: SplitTreeNode<MacWorkbenchTab>,
  workspace: WorkspaceState<MacWorkbenchTab>,
): SplitTreeNode<MacWorkbenchTab> {
return (node.type === 'leaf') ? (() => {
const pane = workspace.panes.find((p) => p.id === node.pane.id);
return (!pane) ? (() => { return node; })() : (() => {
return { ...node, pane: { id: pane.id, tabs: pane.tabs, activeTabId: pane.activeTabId } };
})();
})() : (() => {
return {
    ...node,
    first: projectWorkspacePanesIntoTree(node.first, workspace),
    second: projectWorkspacePanesIntoTree(node.second, workspace),
  };
})();
}
function deriveAppTabTitle(workspace: WorkspaceState<MacWorkbenchTab>): string {
const activePane = workspace.panes.find((p) => p.id === workspace.activePaneId) ?? workspace.panes[0];
const activeTab = activePane?.tabs.find((t) => t.id === activePane.activeTabId) ?? activePane?.tabs[0];
return (!activeTab || activeTab.kind === 'empty') ? (() => {
    return workspace.panes.length > 1 ? `Split (${workspace.panes.length})` : 'New Tab';
  })() : (() => {
return workspace.panes.length > 1 ? `${activeTab.title} (${workspace.panes.length})` : activeTab.title;
})();
}
export function ensureAppTabs(state: MacWorkbenchState): {
  appTabs: MacAppTabContainer[];
  activeAppTabId: string;
} {
return (state.appTabs && state.appTabs.length > 0) ? (() => {
    const activeId = state.activeAppTabId && state.appTabs.some((t) => t.id === state.activeAppTabId)
      ? state.activeAppTabId
      : state.appTabs[0]!.id;
    const synced = state.appTabs.map((t) => (
      t.id === activeId
        ? {
            ...t,
            title: t.customTitle ? t.title : deriveAppTabTitle(state.workspace),
            workspace: state.workspace,
            paneTreeRoot: state.paneTreeRoot,
          }
        : t
    ));
    return { appTabs: synced, activeAppTabId: activeId };
  })() : (() => {
const initialId = createId('apptab');
return {
    activeAppTabId: initialId,
    appTabs: [{
      id: initialId,
      title: deriveAppTabTitle(state.workspace),
      workspace: state.workspace,
      paneTreeRoot: state.paneTreeRoot,
    }],
  };
})();
}
function withWorkspaceProjection(
  state: MacWorkbenchState,
  workspace: WorkspaceState<MacWorkbenchTab>,
): MacWorkbenchState {
const paneTreeRoot = state.paneTreeRoot
    ? projectWorkspacePanesIntoTree(state.paneTreeRoot, workspace)
    : undefined;
const nextBase: MacWorkbenchState = paneTreeRoot
    ? { ...state, workspace, paneTreeRoot }
    : { ...state, workspace };
return (!state.appTabs?.length) ? (() => {
    return nextBase;
  })() : (() => {
const { appTabs, activeAppTabId } = ensureAppTabs(nextBase);
return { ...nextBase, appTabs, activeAppTabId };
})();
}
function buildConnectionTitle(target: EditableHost) {
  return target.sessionName.trim() || target.name.trim() || target.bridgeHost.trim() || 'Connection';
}
function buildConnectionRuntimeKey(target: EditableHost, persistedHostId?: string): MacRuntimeKey {
  const serverId = persistedHostId?.trim()
    || `${target.bridgeHost.trim()}:${Math.max(1, Math.floor(target.bridgePort || DEFAULT_BRIDGE_PORT))}`;
  const sessionName = target.sessionName.trim();
  return buildRemoteMacRuntimeKey(serverId, sessionName);
}
function buildRemoteControlRuntimeKey(target: EditableHost, persistedHostId?: string): MacRuntimeKey {
  const serverId = persistedHostId?.trim()
    || `${target.bridgeHost.trim()}:${Math.max(1, Math.floor(target.bridgePort || DEFAULT_BRIDGE_PORT))}`;
  return buildRemoteControlMacRuntimeKey(serverId);
}
export function createEmptyTab(): MacWorkbenchTab {
  return {
    id: createId('tab'),
    kind: 'empty',
    title: 'New tab',
  };
}
export function createConnectionTab(target: EditableHost, persistedHostId?: string, kind: 'connection' | 'remote-stream' = 'connection'): MacWorkbenchTab {
return (kind === 'remote-stream') ? (() => {
    return createRemoteStreamTab(target, persistedHostId);
  })() : (() => {
return {
    id: createId('tab'),
    kind,
    title: buildConnectionTitle(target),
    runtimeKey: buildConnectionRuntimeKey(target, persistedHostId),
    persistedHostId,
    sessionName: target.sessionName,
    draftTarget: { ...target },
  };
})();
}
const STREAM_SOURCE_TITLE_SUFFIX_TABLE: Readonly<Record<MacRemoteStreamSourceKind, string>> = Object.freeze({
  group: '共享组合',
  standalone: '独立应用',
  fullscreen: '独立全屏',
  browser: '浏览器',
});
export function createRemoteStreamTab(
  target: EditableHost,
  persistedHostId?: string,
  options?: {
    sourceKind?: MacRemoteStreamSourceKind;
    preferredTargetKind?: 'browser' | 'any';
    targetId?: string;
    appTitle?: string;
  },
): MacWorkbenchTab {
  const hostLabel = target.name.trim() || target.bridgeHost.trim() || 'Desktop';
  const sourceKind: MacRemoteStreamSourceKind = options?.sourceKind
    ?? (options?.preferredTargetKind === 'browser' ? 'browser' : 'group');
  const behavior = resolveMacStreamSourceBehavior(sourceKind);
  const titleSuffix = options?.appTitle?.trim() || STREAM_SOURCE_TITLE_SUFFIX_TABLE[sourceKind];
  return {
    id: createId('tab'),
    kind: 'remote-stream',
    title: `${hostLabel} · ${titleSuffix}`,
    runtimeKey: buildRemoteControlRuntimeKey(target, persistedHostId),
    persistedHostId,
    draftTarget: { ...target },
    remoteStreamSourceKind: sourceKind,
    remoteStreamIsolation: behavior.isolation,
    ...(behavior.defaultMode ? { remoteStreamMode: behavior.defaultMode } : {}),
    ...(behavior.preferBrowserTarget ? { preferredTargetKind: 'browser' as const } : (options?.preferredTargetKind ? { preferredTargetKind: options.preferredTargetKind } : {})),
    ...(options?.targetId ? { remoteStreamTargetId: options.targetId } : {}),
  };
}
export function createWebTab(url = 'https://www.google.com', title?: string): MacWorkbenchTab {
  const cleanUrl = url.trim() || 'https://www.google.com';
  return {
    id: createId('tab'),
    kind: 'web',
    title: title?.trim() || '本机 · 浏览器',
    webUrl: cleanUrl,
  };
}
export function createLocalTmuxTab(sessionName: string): MacWorkbenchTab {
  return {
    id: createId('tab'),
    kind: 'local-tmux',
    title: sessionName.trim() || 'Local tmux',
    localSessionName: sessionName.trim(),
    runtimeKey: buildLocalTmuxMacRuntimeKey(sessionName.trim()),
  };
}
function createPaneWith(initialTab: MacWorkbenchTab): WorkspacePane<MacWorkbenchTab> {
  return createWorkspacePane<MacWorkbenchTab>(initialTab, 1);
}
export function createInitialWorkbenchState(): MacWorkbenchState {
  const empty = createEmptyTab();
  const pane = createPaneWith(empty);
  return {
    workspace: { panes: [pane], activePaneId: pane.id },
    launcherOpen: false,
  };
}
export function setLauncherOpen(state: MacWorkbenchState, launcherOpen: boolean): MacWorkbenchState {
  return {
    ...state,
    launcherOpen,
    ...(launcherOpen ? {} : { pendingSessionReplacement: undefined }),
  };
}
export function activateTab(state: MacWorkbenchState, tabId: string, paneId?: string): MacWorkbenchState {
  __policyT1: for (const pane of state.workspace.panes) {
    for (let __policyOnce1 = (paneId !== undefined && pane.id !== paneId) ? 1 : 0; __policyOnce1-- > 0;) { continue __policyT1; }
    const selectedTab = selectWorkspaceFocus(pane.tabs, (tab) => tab.id, tabId, 'activate');
    for (let __policyOnce2 = (selectedTab) ? 1 : 0; __policyOnce2-- > 0;) {
      const next = updateWorkspacePane(state.workspace, pane.id, (currentPane) => ({
        ...currentPane,
        activeTabId: selectedTab!.id,
      }));
      return withWorkspaceProjection(state, setActivePane(next, pane.id));
    }
  }
  return state;
}
export function appendEmptyTab(state: MacWorkbenchState): MacWorkbenchState {
const empty = createEmptyTab();
const activePane = state.workspace.panes.find((pane) => pane.id === state.workspace.activePaneId)
    ?? state.workspace.panes[0];
return (!activePane) ? (() => {
    return state;
  })() : (() => {
const next = updateWorkspacePane(state.workspace, activePane.id, (pane) => ({
    ...pane,
    tabs: [...pane.tabs, empty],
    activeTabId: empty.id,
  }));
return withWorkspaceProjection(
    { ...state, launcherOpen: true, pendingSessionReplacement: undefined },
    next,
  );
})();
}
function replacePendingSessionTab(
  state: MacWorkbenchState,
  newTab: MacWorkbenchTab,
): MacWorkbenchState | null {
const pending = state.pendingSessionReplacement;
return (!pending) ? (() => {
    return null;
  })() : (() => {
const pendingPane = state.workspace.panes.find((pane) => pane.id === pending.paneId);
return (!pendingPane?.tabs.some((tab) => tab.id === pending.tabId)) ? (() => {
    return { ...state, launcherOpen: false, pendingSessionReplacement: undefined };
  })() : (() => {
const next = updateWorkspacePane(state.workspace, pending.paneId, (pane) => ({
    ...pane,
    tabs: pane.tabs.map((tab) => (tab.id === pending.tabId ? newTab : tab)),
    activeTabId: newTab.id,
  }));
return withWorkspaceProjection(
    { ...state, launcherOpen: false, pendingSessionReplacement: undefined },
    setActivePane(next, pending.paneId),
  );
})();
})();
}
export function closeTab(state: MacWorkbenchState, tabId: string): MacWorkbenchState {
const pane = state.workspace.panes.find((candidate) =>
    candidate.tabs.some((tab) => tab.id === tabId),
  );
const action = MAC_WORKBENCH_TAB_CLOSE_CHIPS.run(MAC_WORKBENCH_TAB_CLOSE_TABLE, {
    paneFound: Boolean(pane),
    paneTabCount: pane?.tabs.length ?? 0,
    workspacePaneCount: state.workspace.panes.length,
    hasPaneTreeRoot: Boolean(state.paneTreeRoot),
    closingActiveTab: pane?.activeTabId === tabId,
  });
return (action === 'noop-missing-tab' || !pane) ? (() => {
    return state;
  })() : (action === 'reset-last-pane-with-empty-tab') ? (() => {
    const replacement = createPaneWith(createEmptyTab());
    const workspace = { panes: [replacement], activePaneId: replacement.id };
    const paneTreeRoot = state.paneTreeRoot
      ? {
          ...state.paneTreeRoot,
          type: 'leaf' as const,
          pane: {
            id: replacement.id,
            tabs: replacement.tabs,
            activeTabId: replacement.activeTabId,
          },
        }
      : undefined;
    return {
      ...state,
      workspace,
      paneTreeRoot,
    };
  })() : (action === 'remove-pane-from-flat-workspace') ? (() => {
    return {
      ...state,
      workspace: removePaneFromWorkspace(state.workspace, pane.id),
    };
  })() : (action === 'remove-pane-and-collapse-split-tree') ? (() => {
    const workspace = removePaneFromWorkspace(state.workspace, pane.id);
    const treeWorkspace = closeSplitTreePane(
      { tree: state.paneTreeRoot!, activePaneId: state.workspace.activePaneId },
      pane.id,
      { fallbackPaneId: workspace.activePaneId },
    );
    return withWorkspaceProjection(
      {
        ...state,
        paneTreeRoot: treeWorkspace.tree,
        workspace,
      },
      setActivePane(workspace, treeWorkspace.activePaneId),
    );
  })() : (() => {
const remaining = pane.tabs.filter((tab) => tab.id !== tabId);
const nextActive =
    action === 'remove-tab-select-tail-neighbor'
      ? (remaining[Math.max(0, remaining.length - 1)]?.id ?? remaining[0]!.id)
      : pane.activeTabId;
const updated = updateWorkspacePane(state.workspace, pane.id, (currentPane) => ({
    ...currentPane,
    tabs: remaining,
    activeTabId: nextActive,
  }));
return withWorkspaceProjection(state, updated);
})();
}
export function detachFloatedTabFromWorkbench(
  state: MacWorkbenchState,
  paneId: string,
  tabId: string,
): MacWorkbenchState {
  const pane = state.workspace.panes.find((candidate) =>
    candidate.id === paneId && candidate.tabs.some((tab) => tab.id === tabId),
  );
  const action = MAC_WORKBENCH_TAB_CLOSE_CHIPS.run(MAC_WORKBENCH_TAB_CLOSE_TABLE, {
    paneFound: Boolean(pane),
    paneTabCount: pane?.tabs.length ?? 0,
    workspacePaneCount: state.workspace.panes.length,
    hasPaneTreeRoot: Boolean(state.paneTreeRoot),
    closingActiveTab: pane?.activeTabId === tabId,
  });
  return (action === 'noop-missing-tab' || !pane) ? (() => {
    return state;
  })() : (action === 'reset-last-pane-with-empty-tab') ? (() => {
    const { appTabs, activeAppTabId } = ensureAppTabs(state);
    return closeAppTab({ ...state, appTabs, activeAppTabId }, activeAppTabId);
  })() : (action === 'remove-pane-from-flat-workspace' || action === 'remove-pane-and-collapse-split-tree') ? (() => {
    return closeWorkspacePane(state, pane.id);
  })() : (() => {
    return closeTab(state, tabId);
  })();
}
export function openConnectionInWorkbench(
  state: MacWorkbenchState,
  target: EditableHost,
  options?: { persistedHostId?: string; append?: boolean; paneId?: string; kind?: 'remote-stream' },
): MacWorkbenchState {
const newTab = createConnectionTab(target, options?.persistedHostId, options?.kind);
let existingConnectionTabId: string | null = null;
__policyT2: for (const pane of state.workspace.panes) {
    const existing = pane.tabs.find(
      (t) => t.kind === 'connection' && t.runtimeKey && t.runtimeKey === newTab.runtimeKey,
    );
    for (let __policyOnce3 = (existing) ? 1 : 0; __policyOnce3-- > 0;) {
      existingConnectionTabId = existing!.id;
      break __policyT2;
    }
  }
const pending = state.pendingSessionReplacement;
const pendingPane = pending
    ? state.workspace.panes.find((pane) => pane.id === pending.paneId)
    : undefined;
const pendingReplacementValid = Boolean(
    pending && pendingPane?.tabs.some((tab) => tab.id === pending.tabId),
  );
const activePane =
    state.workspace.panes.find((pane) => pane.id === (options?.paneId ?? state.workspace.activePaneId))
    ?? state.workspace.panes[0];
const activeTab = activePane?.tabs.find((tab) => tab.id === activePane.activeTabId);
const openRoute = MAC_WORKBENCH_CONNECTION_OPEN_CHIPS.run(
    MAC_WORKBENCH_CONNECTION_OPEN_TABLE,
    {
      forceAppend: Boolean(options?.append),
      hasExistingMatchingConnectionTab: Boolean(existingConnectionTabId),
      hasPendingReplacement: Boolean(pending),
      pendingReplacementValid,
      hasTargetPane: Boolean(activePane),
      activeTabKind: activeTab?.kind ?? null,
    },
  );
return (openRoute === 'activate-existing-connection-tab' && existingConnectionTabId) ? (() => {
    return activateTab(
      { ...state, launcherOpen: false, pendingSessionReplacement: undefined },
      existingConnectionTabId,
    );
  })() : (openRoute === 'replace-pending-session-tab') ? (() => {
    return replacePendingSessionTab(state, newTab) ?? state;
  })() : (openRoute === 'clear-stale-pending-replacement') ? (() => {
    return { ...state, launcherOpen: false, pendingSessionReplacement: undefined };
  })() : (openRoute === 'noop-missing-pane' || !activePane) ? (() => {
    return state;
  })() : (openRoute === 'replace-active-empty-tab' && activeTab) ? (() => {
    const next = updateWorkspacePane(state.workspace, activePane.id, (pane) => ({
      ...pane,
      tabs: pane.tabs.map((tab) => (tab.id === activeTab.id ? newTab : tab)),
      activeTabId: newTab.id,
    }));
    return withWorkspaceProjection(
      { ...state, launcherOpen: false, pendingSessionReplacement: undefined },
      next,
    );
  })() : (() => {
const next = updateWorkspacePane(state.workspace, activePane.id, (pane) => ({
    ...pane,
    tabs: [...pane.tabs, newTab],
    activeTabId: newTab.id,
  }));
return withWorkspaceProjection(
    { ...state, launcherOpen: false, pendingSessionReplacement: undefined },
    next,
  );
})();
}
export function openLocalTmuxInWorkbench(
  state: MacWorkbenchState,
  sessionName: string,
  options?: { append?: boolean; paneId?: string },
): MacWorkbenchState {
const normalizedSessionName = sessionName.trim();
return (!normalizedSessionName) ? (() => {
    return state;
  })() : (() => {
const newTab = createLocalTmuxTab(normalizedSessionName);
for (let __policyOnce1 = (!options?.append) ? 1 : 0; __policyOnce1-- > 0;) {
    const replaced = replacePendingSessionTab(state, newTab);
    for (let __policyOnce4 = (replaced) ? 1 : 0; __policyOnce4-- > 0;) {
      return replaced!;
    }
  }
const activePane = state.workspace.panes.find((pane) => pane.id === (options?.paneId ?? state.workspace.activePaneId))
    ?? state.workspace.panes[0];
return (!activePane) ? (() => {
    return state;
  })() : (() => {
const activeTab = activePane.tabs.find((tab) => tab.id === activePane.activeTabId);
return (!options?.append && activeTab?.kind === 'empty') ? (() => {
    const next = updateWorkspacePane(state.workspace, activePane.id, (pane) => ({
      ...pane,
      tabs: pane.tabs.map((tab) => (tab.id === activeTab.id ? newTab : tab)),
      activeTabId: newTab.id,
    }));
    return withWorkspaceProjection(
      { ...state, launcherOpen: false, pendingSessionReplacement: undefined },
      next,
    );
  })() : (() => {
const next = updateWorkspacePane(state.workspace, activePane.id, (pane) => ({
    ...pane,
    tabs: [...pane.tabs, newTab],
    activeTabId: newTab.id,
  }));
return withWorkspaceProjection(
    { ...state, launcherOpen: false, pendingSessionReplacement: undefined },
    next,
  );
})();
})();
})();
}
export function beginPendingSessionReplacement(
  state: MacWorkbenchState,
  paneId: string,
  tabId: string,
): MacWorkbenchState {
const pane = state.workspace.panes.find((candidate) => candidate.id === paneId);
return (!pane?.tabs.some((tab) => tab.id === tabId)) ? (() => {
    return state;
  })() : (() => {
return {
    ...state,
    workspace: setActivePane(state.workspace, paneId),
    launcherOpen: true,
    pendingSessionReplacement: { paneId, tabId },
  };
})();
}
export function splitActivePaneWithTab(
  state: MacWorkbenchState,
  direction: 'right' | 'down',
  tab?: MacWorkbenchTab,
): MacWorkbenchState {
  return splitPaneInDirection(state, state.workspace.activePaneId, direction, tab);
}
export function splitActivePaneRight(state: MacWorkbenchState): MacWorkbenchState {
  return splitActivePaneWithTab(state, 'right');
}
export function splitActivePaneDown(state: MacWorkbenchState): MacWorkbenchState {
  return splitActivePaneWithTab(state, 'down');
}
function swapSplitNodeContainingPane(
  node: SplitTreeNode<MacWorkbenchTab>,
  createdPaneId: string,
): SplitTreeNode<MacWorkbenchTab> {
return (node.type === 'leaf') ? (() => { return node; })() : (node.second.type === 'leaf' && node.second.pane.id === createdPaneId) ? (() => {
    return {
      ...node,
      first: node.second,
      second: node.first,
    };
  })() : (() => {
return {
    ...node,
    first: swapSplitNodeContainingPane(node.first, createdPaneId),
    second: swapSplitNodeContainingPane(node.second, createdPaneId),
  };
})();
}
export function splitPaneInDirection(
  state: MacWorkbenchState,
  targetPaneId: string,
  direction: MacPaneSplitDirection,
  tab?: MacWorkbenchTab,
  options?: { allowExceedMaxPanes?: boolean },
): MacWorkbenchState {
const splitPlan = MAC_WORKBENCH_PANE_SPLIT_CHIPS.run(
    {
      ...DEFAULT_MAC_WORKBENCH_PANE_SPLIT_POLICY,
      maxWorkspacePanes: Number.isFinite(MAC_MAX_WORKSPACE_PANES)
        ? MAC_MAX_WORKSPACE_PANES
        : Number.MAX_SAFE_INTEGER,
    },
    {
      targetFound: state.workspace.panes.some((p) => p.id === targetPaneId),
      paneCount: state.workspace.panes.length,
      allowExceedMaxPanes: Boolean(options?.allowExceedMaxPanes),
      direction,
    },
  );
return (splitPlan.action === 'noop-missing-pane' || splitPlan.action === 'noop-max-panes-reached') ? (() => { return state; })() : (() => {
const paneTreeRoot = state.paneTreeRoot ?? buildSplitTreeFromPanes(
    state.workspace.panes.map((p) => p.tabs[0]!),
    state.workspace.panes.map((p) => p.id),
    (i) => state.workspace.panes[i]?.activeTabId ?? '',
  )?.tree;
return (!paneTreeRoot) ? (() => { return state; })() : (() => {
const newTab = tab ?? createEmptyTab();
const ws = splitTreePane({ tree: paneTreeRoot, activePaneId: targetPaneId }, targetPaneId, splitPlan.baseDirection, newTab);
return (ws.activePaneId === targetPaneId) ? (() => { return state; })() : (() => {
const finalTree = splitPlan.action === 'split-and-swap-order' ? swapSplitNodeContainingPane(ws.tree, ws.activePaneId) : ws.tree;
const newPane: WorkspacePane<MacWorkbenchTab> = {
    id: ws.activePaneId,
    size: 1,
    tabs: [newTab],
    activeTabId: newTab.id,
  };
const workspace = addPaneToWorkspace(state.workspace, newPane, { maxPanes: MAC_MAX_WORKSPACE_PANES });
return withWorkspaceProjection(
    { ...state, paneTreeRoot: finalTree },
    setActivePane(workspace, ws.activePaneId),
  );
})();
})();
})();
}
function buildBalancedRowSplitTree(
  leaves: SplitTreeNode<MacWorkbenchTab>[],
): SplitTreeNode<MacWorkbenchTab> {
return (leaves.length === 1) ? (() => {
    return leaves[0]!;
  })() : (() => {
const [first, ...rest] = leaves;
return {
    id: createId('split'),
    type: 'split',
    direction: 'row',
    ratio: 1 / leaves.length,
    first: first!,
    second: buildBalancedRowSplitTree(rest),
  };
})();
}
function buildTwoRowNColGridTree(
  leaves: SplitTreeNode<MacWorkbenchTab>[],
): SplitTreeNode<MacWorkbenchTab> {
return (leaves.length <= 1) ? (() => {
    return leaves[0]!;
  })() : (leaves.length <= 2) ? (() => {
    return buildBalancedRowSplitTree(leaves);
  })() : (() => {
const cols = Math.ceil(leaves.length / 2);
const topRow = buildBalancedRowSplitTree(leaves.slice(0, cols));
const bottomRow = buildBalancedRowSplitTree(leaves.slice(cols));
return {
    id: createId('split'),
    type: 'split',
    direction: 'column',
    ratio: 0.5,
    first: topRow,
    second: bottomRow,
  };
})();
}
function replacePaneLeafInSplitTree(
  node: SplitTreeNode<MacWorkbenchTab>,
  targetPaneId: string,
  replacement: SplitTreeNode<MacWorkbenchTab>,
): SplitTreeNode<MacWorkbenchTab> {
return (node.type === 'leaf') ? (() => {
    return node.pane.id === targetPaneId ? replacement : node;
  })() : (() => {
const nextFirst = replacePaneLeafInSplitTree(node.first, targetPaneId, replacement);
const nextSecond = replacePaneLeafInSplitTree(node.second, targetPaneId, replacement);
return (nextFirst === node.first && nextSecond === node.second) ? (() => {
    return node;
  })() : (() => {
return { ...node, first: nextFirst, second: nextSecond };
})();
})();
}
export function syncRemoteTiledPanels(
  state: MacWorkbenchState,
  sourcePaneId: string,
  sourceTabId: string,
  slots: readonly MacRemoteStreamSlotMeta[],
  savedLayoutRecord?: MacSharedGroupLayoutRecord | null,
): MacWorkbenchState {
const sourcePane = state.workspace.panes.find((p) => p.id === sourcePaneId);
const sourceTab = sourcePane?.tabs.find((t) => t.id === sourceTabId);
const primaryTargetId = sourceTab?.remoteStreamSlot?.targetId || sourceTab?.remoteStreamTargetId;
const primaryBundleId = sourceTab?.remoteStreamAppBundleId?.trim().toLowerCase() || '';
const primaryAppName = (
    sourceTab?.remoteStreamAppName
    || (sourceTab ? extractCanonicalAppName(sourceTab.remoteStreamSlot?.title || sourceTab.title || '') : '')
  ).trim().toLowerCase();
const findSlotDescriptor = (slot: MacRemoteStreamSlotMeta) =>
    sourceTab?.remoteStreamSelectedApps?.find((app) => app.targetId === slot.targetId);
const matchedPrimarySlot =
    (primaryTargetId ? slots.find((s) => s.targetId === primaryTargetId) : undefined)
    ?? (primaryBundleId
      ? slots.find((s) => findSlotDescriptor(s)?.appBundleId?.trim().toLowerCase() === primaryBundleId)
      : undefined)
    ?? (primaryAppName
      ? slots.find((s) => {
          const desc = findSlotDescriptor(s);
          const candidate = (desc?.appName || extractCanonicalAppName(s.title)).trim().toLowerCase();
          return candidate === primaryAppName;
        })
      : undefined);
const orderedSlots = matchedPrimarySlot
    ? [matchedPrimarySlot, ...slots.filter((s) => s.targetId !== matchedPrimarySlot.targetId)]
    : slots;
const followerTabs: Array<{ paneId: string; tabId: string; tab: MacWorkbenchTab }> = [];
for (const p of state.workspace.panes) {
    for (const t of p.tabs) {
      ((t.remoteStreamSourceKey === sourceTabId) ? (() => {
        followerTabs.push({ paneId: p.id, tabId: t.id, tab: t });
      })() : undefined);
    }
  }
const followerSlots = orderedSlots.length >= 2 ? orderedSlots.slice(1) : [];
const matchedFollowersByTargetId = new Map<string, { paneId: string; tabId: string; tab: MacWorkbenchTab }>();
const usedFollowerTabIds = new Set<string>();
const takeFollower = (
    predicate: (entry: { paneId: string; tabId: string; tab: MacWorkbenchTab }) => boolean,
  ) => {
    const hit = followerTabs.find((entry) => !usedFollowerTabIds.has(entry.tabId) && predicate(entry));
    ((hit) ? (() => { usedFollowerTabIds.add(hit.tabId); })() : undefined);
    return hit;
  };
for (const slot of followerSlots) {
    const exact = takeFollower(
      (entry) => (entry.tab.remoteStreamSlot?.targetId || entry.tab.remoteStreamTargetId) === slot.targetId,
    );
    ((exact) ? (() => { matchedFollowersByTargetId.set(slot.targetId, exact); })() : undefined);
  }
__policyT3: for (const slot of followerSlots) {
    for (let __policyOnce8 = (matchedFollowersByTargetId.has(slot.targetId)) ? 1 : 0; __policyOnce8-- > 0;) { continue __policyT3; }
    const descriptor = findSlotDescriptor(slot);
    const slotBundle = descriptor?.appBundleId?.trim().toLowerCase() || '';
    const slotAppName = (descriptor?.appName || extractCanonicalAppName(slot.title)).trim().toLowerCase();
    const byIdentity =
      (slotBundle
        ? takeFollower((entry) => entry.tab.remoteStreamAppBundleId?.trim().toLowerCase() === slotBundle)
        : undefined)
      ?? (slotAppName
        ? takeFollower((entry) => {
            const existingName = (entry.tab.remoteStreamAppName || extractCanonicalAppName(entry.tab.remoteStreamSlot?.title || entry.tab.title || '')).trim().toLowerCase();
            return existingName === slotAppName;
          })
        : undefined);
    ((byIdentity) ? (() => { matchedFollowersByTargetId.set(slot.targetId, byIdentity); })() : undefined);
  }
const allFollowerIdsMatch =
    orderedSlots.length >= 2
    && followerTabs.length === followerSlots.length
    && matchedFollowersByTargetId.size === followerSlots.length
    && followerSlots.every((slot) => matchedFollowersByTargetId.has(slot.targetId));
const hasExistingSplitLayout =
    state.workspace.panes.length > 1 || state.paneTreeRoot?.type === 'split';
const syncAction = MAC_WORKBENCH_TILED_SYNC_CHIPS.run(
    MAC_WORKBENCH_TILED_SYNC_TABLE,
    {
      hasSourcePaneAndTab: Boolean(sourcePane && sourceTab),
      slotCount: orderedSlots.length,
      sourceHasSlot: Boolean(sourceTab?.remoteStreamSlot),
      existingFollowerCount: followerTabs.length,
      allFollowerIdsMatch,
      hasExistingSplitLayout,
    },
  );
return (syncAction === 'noop-missing-source'
    || syncAction === 'noop-already-unslotted'
    || !sourcePane
    || !sourceTab) ? (() => {
    return state;
  })() : (() => {
let next = state;
const hostPrefix = sourceTab.draftTarget?.name?.trim() || sourceTab.draftTarget?.bridgeHost?.trim() || '';
return (syncAction === 'clear-slots-in-place') ? (() => {
    const followerTabIds = new Set(followerTabs.map((f) => f.tabId));
    const clearedWorkspace = {
      ...next.workspace,
      panes: next.workspace.panes.map((p) => ({
        ...p,
        tabs: p.tabs.map((t) =>
          t.id === sourceTabId || followerTabIds.has(t.id)
            ? { ...t, remoteStreamSlot: undefined }
            : t,
        ),
      })),
    };
    return withWorkspaceProjection(next, clearedWorkspace);
  })() : (() => {
const firstSlot = orderedSlots[0]!;
const firstDescriptor = findSlotDescriptor(firstSlot);
const firstAppName = firstDescriptor?.appName || extractCanonicalAppName(firstSlot.title) || undefined;
const resolvedGroupId = sourceTab.remoteStreamGroupId || `group:${sourceTab.id}`;
const updatedPrimaryWs = updateWorkspacePane(next.workspace, sourcePaneId, (p) => ({
    ...p,
    tabs: p.tabs.map((t) => (t.id === sourceTabId
      ? {
          ...t,
          remoteStreamGroupId: resolvedGroupId,
          remoteStreamSlot: firstSlot,
          remoteStreamTargetId: firstSlot.targetId,
          ...(firstAppName ? { remoteStreamAppName: firstAppName } : {}),
          ...(firstDescriptor?.appBundleId ? { remoteStreamAppBundleId: firstDescriptor.appBundleId } : {}),
        }
      : t)),
  }));
next = withWorkspaceProjection(next, updatedPrimaryWs);
return (syncAction === 'update-followers-in-place') ? (() => {
    __policyT4: for (const slot of followerSlots) {
      const hit = matchedFollowersByTargetId.get(slot.targetId);
      for (let __policyOnce10 = (!hit) ? 1 : 0; __policyOnce10-- > 0;) { continue __policyT4; }
      const label = hostPrefix ? `${hostPrefix} · ${slot.title}` : slot.title;
      const descriptor = findSlotDescriptor(slot);
      const followerAppName = descriptor?.appName || extractCanonicalAppName(slot.title) || undefined;
      const liveHit = hit!;
      const ws = updateWorkspacePane(next.workspace, liveHit.paneId, (p) => ({
        ...p,
        tabs: p.tabs.map((t) => (t.id === liveHit.tabId
          ? {
              ...t,
              title: label,
              remoteStreamGroupId: resolvedGroupId,
              remoteStreamSlot: slot,
              remoteStreamTargetId: slot.targetId,
              ...(followerAppName ? { remoteStreamAppName: followerAppName } : {}),
              ...(descriptor?.appBundleId ? { remoteStreamAppBundleId: descriptor.appBundleId } : {}),
            }
          : t)),
      }));
      next = withWorkspaceProjection(next, ws);
    }
    return next;
  })() : (() => {
const unmatchedSlots = followerSlots.filter((slot) => !matchedFollowersByTargetId.has(slot.targetId));
const freeFollowers = followerTabs.filter((entry) => !usedFollowerTabIds.has(entry.tabId));
for (let i = 0; i < Math.min(unmatchedSlots.length, freeFollowers.length); i += 1) {
    matchedFollowersByTargetId.set(unmatchedSlots[i]!.targetId, freeFollowers[i]!);
    usedFollowerTabIds.add(freeFollowers[i]!.tabId);
  }
const slotByFollowerTabId = new Map<string, MacRemoteStreamSlotMeta>();
for (const slot of followerSlots) {
    const hit = matchedFollowersByTargetId.get(slot.targetId);
    ((hit) ? (() => { slotByFollowerTabId.set(hit.tabId, slot); })() : undefined);
  }
const reboundWs = {
    ...next.workspace,
    panes: next.workspace.panes.map((p) => ({
      ...p,
      tabs: p.tabs.map((t) => {
return (t.remoteStreamSourceKey !== sourceTabId) ? (() => { return t; })() : (() => {
const slot = slotByFollowerTabId.get(t.id);
return (!slot) ? (() => {
          return { ...t, remoteStreamSlot: undefined };
        })() : (() => {
const label = hostPrefix ? `${hostPrefix} · ${slot.title}` : slot.title;
const descriptor = findSlotDescriptor(slot);
const followerAppName = descriptor?.appName || extractCanonicalAppName(slot.title) || undefined;
return {
          ...t,
          title: label,
          remoteStreamSlot: slot,
          remoteStreamTargetId: slot.targetId,
          ...(followerAppName ? { remoteStreamAppName: followerAppName } : {}),
          ...(descriptor?.appBundleId ? { remoteStreamAppBundleId: descriptor.appBundleId } : {}),
        };
})();
})();
}),
    })),
  };
return withWorkspaceProjection(next, reboundWs);
})();
})();
})();
}
function flipSplitDirectionForPane(
  node: SplitTreeNode<MacWorkbenchTab>,
  paneId: string,
): SplitTreeNode<MacWorkbenchTab> {
return (node.type === 'leaf') ? (() => { return node; })() : (() => {
const inFirst = listSplitTreePaneIds(node.first).includes(paneId);
const inSecond = listSplitTreePaneIds(node.second).includes(paneId);
for (let __policyOnce2 = (inFirst && !inSecond) ? 1 : 0; __policyOnce2-- > 0;) {
    const nextFirst = flipSplitDirectionForPane(node.first, paneId);
    for (let __policyOnce12 = (node.first.type === 'leaf' && node.first.pane.id === paneId) ? 1 : 0; __policyOnce12-- > 0;) {
      return { ...node, direction: node.direction === 'row' ? 'column' : 'row', first: nextFirst };
    }
    for (let __policyOnce13 = (nextFirst !== node.first) ? 1 : 0; __policyOnce13-- > 0;) { return { ...node, first: nextFirst }; }
  }
for (let __policyOnce3 = (inSecond && !inFirst) ? 1 : 0; __policyOnce3-- > 0;) {
    const nextSecond = flipSplitDirectionForPane(node.second, paneId);
    for (let __policyOnce14 = (node.second.type === 'leaf' && node.second.pane.id === paneId) ? 1 : 0; __policyOnce14-- > 0;) {
      return { ...node, direction: node.direction === 'row' ? 'column' : 'row', second: nextSecond };
    }
    for (let __policyOnce15 = (nextSecond !== node.second) ? 1 : 0; __policyOnce15-- > 0;) { return { ...node, second: nextSecond }; }
  }
return node;
})();
}
export function togglePaneSplitDirection(
  state: MacWorkbenchState,
  paneId: string,
): MacWorkbenchState {
return (!state.paneTreeRoot) ? (() => { return state; })() : (() => {
const nextTree = flipSplitDirectionForPane(state.paneTreeRoot, paneId);
return (nextTree === state.paneTreeRoot) ? (() => { return state; })() : (() => {
return { ...state, paneTreeRoot: nextTree };
})();
})();
}
function createFreshEmptyAppTab(): MacAppTabContainer {
  const pane = createPaneWith(createEmptyTab());
  return {
    id: createId('apptab'),
    title: 'New Tab',
    workspace: { panes: [pane], activePaneId: pane.id },
    paneTreeRoot: undefined,
  };
}
function selectAppTabContainer(
  state: MacWorkbenchState,
  appTabs: MacAppTabContainer[],
  active: MacAppTabContainer,
): MacWorkbenchState {
  return {
    ...state,
    appTabs,
    activeAppTabId: active.id,
    workspace: active.workspace,
    paneTreeRoot: active.paneTreeRoot,
    launcherOpen: false,
    pendingSessionReplacement: undefined,
  };
}
export function closeWorkspacePane(
  state: MacWorkbenchState,
  targetPaneId: string,
): MacWorkbenchState {
const panes = state.workspace.panes;
const action = MAC_WORKBENCH_PANE_MUTATION_CHIPS.run(MAC_WORKBENCH_PANE_MUTATION_TABLE, {
    op: 'close-pane',
    paneFound: panes.length <= 1 ? Boolean(panes[0]) : true,
    workspacePaneCount: panes.length,
    hasPaneTreeRoot: Boolean(state.paneTreeRoot),
  });
return (action === 'noop-missing-pane') ? (() => { return state; })() : (action === 'reset-only-pane-to-empty') ? (() => {
    const emptyTab = createEmptyTab();
    const onlyPane = panes[0]!;
    const nextWs = updateWorkspacePane(state.workspace, onlyPane.id, (p) => ({ ...p, tabs: [emptyTab], activeTabId: emptyTab.id }));
    return withWorkspaceProjection(state, setActivePane(nextWs, onlyPane.id));
  })() : (() => {
const closed = action === 'close-split-tree-and-remove-pane' && state.paneTreeRoot
    ? closeSplitTreePane({ tree: state.paneTreeRoot, activePaneId: state.workspace.activePaneId }, targetPaneId)
    : { tree: state.paneTreeRoot, activePaneId: state.workspace.activePaneId };
const nextWs = removePaneFromWorkspace(state.workspace, targetPaneId);
const nextActivePaneId = nextWs.panes.some((p) => p.id === closed.activePaneId) ? closed.activePaneId : (nextWs.panes[0]?.id ?? '');
return withWorkspaceProjection({ ...state, paneTreeRoot: closed.tree }, setActivePane(nextWs, nextActivePaneId));
})();
}
export function setPaneContentTab(
  state: MacWorkbenchState,
  targetPaneId: string,
  tab: MacWorkbenchTab,
): MacWorkbenchState {
const pane = state.workspace.panes.find((p) => p.id === targetPaneId);
const activeTab = pane?.tabs.find((t) => t.id === pane.activeTabId);
const action = MAC_WORKBENCH_PANE_MUTATION_CHIPS.run(MAC_WORKBENCH_PANE_MUTATION_TABLE, {
    op: 'set-content',
    paneFound: Boolean(pane),
    activeTabKind: activeTab?.kind ?? null,
    workspacePaneCount: state.workspace.panes.length,
    hasPaneTreeRoot: Boolean(state.paneTreeRoot),
  });
return (action === 'noop-missing-pane') ? (() => { return state; })() : (() => {
const nextWs = updateWorkspacePane(state.workspace, targetPaneId, (p) => ({
    ...p,
    tabs: action === 'replace-empty-tab-in-place' && activeTab ? p.tabs.map((t) => (t.id === activeTab.id ? tab : t)) : [tab],
    activeTabId: tab.id,
  }));
return withWorkspaceProjection({ ...state, launcherOpen: false, pendingSessionReplacement: undefined }, setActivePane(nextWs, targetPaneId));
})();
}
export function appendEmptyAppTab(state: MacWorkbenchState): MacWorkbenchState {
  const { appTabs } = ensureAppTabs(state);
  const fresh = createFreshEmptyAppTab();
  return selectAppTabContainer(state, [...appTabs, fresh], fresh);
}
export function activateAppTab(state: MacWorkbenchState, appTabId: string): MacWorkbenchState {
const { appTabs, activeAppTabId } = ensureAppTabs(state);
const targetIndex = appTabs.findIndex((t) => t.id === appTabId);
const plan = MAC_WORKBENCH_APP_TAB_LIFECYCLE_CHIPS.run(MAC_WORKBENCH_APP_TAB_LIFECYCLE_TABLE, {
    op: 'activate',
    targetIndex,
    appTabCount: appTabs.length,
    isAlreadyActive: appTabId === activeAppTabId,
  });
return (plan.action === 'sync-active-container') ? (() => { return { ...state, appTabs, activeAppTabId }; })() : (plan.action !== 'switch-to-target-app-tab') ? (() => { return state; })() : (() => {
return selectAppTabContainer(state, appTabs, appTabs[targetIndex]!);
})();
}
export function closeAppTab(state: MacWorkbenchState, appTabId: string): MacWorkbenchState {
const { appTabs, activeAppTabId } = ensureAppTabs(state);
const targetIndex = appTabs.findIndex((t) => t.id === appTabId);
const plan = MAC_WORKBENCH_APP_TAB_LIFECYCLE_CHIPS.run(MAC_WORKBENCH_APP_TAB_LIFECYCLE_TABLE, {
    op: 'close',
    targetIndex,
    appTabCount: appTabs.length,
    isAlreadyActive: appTabId === activeAppTabId,
  });
return (plan.action === 'noop-missing-app-tab') ? (() => { return state; })() : (plan.action === 'reset-single-fresh-app-tab') ? (() => {
    const fresh = createFreshEmptyAppTab();
    return selectAppTabContainer(state, [fresh], fresh);
  })() : (() => {
const remaining = appTabs.filter((t) => t.id !== appTabId);
const nextActive = plan.action === 'remove-and-activate-neighbor'
    ? (remaining[plan.neighborIndex] ?? remaining[0]!)
    : (remaining.find((t) => t.id === activeAppTabId) ?? remaining[0]!);
return selectAppTabContainer(state, remaining, nextActive);
})();
}
export function renameAppTab(state: MacWorkbenchState, appTabId: string, title: string): MacWorkbenchState {
const clean = title.trim();
return (!clean) ? (() => { return state; })() : (() => {
const { appTabs, activeAppTabId } = ensureAppTabs(state);
return {
    ...state,
    activeAppTabId,
    appTabs: appTabs.map((t) => (t.id === appTabId ? { ...t, title: clean, customTitle: true } : t)),
  };
})();
}
export function renamePaneTab(
  state: MacWorkbenchState,
  paneId: string,
  tabId: string,
  title: string,
): MacWorkbenchState {
const clean = title.trim();
return (!clean) ? (() => { return state; })() : (() => {
return withWorkspaceProjection(
    state,
    updateWorkspacePane(state.workspace, paneId, (pane) => ({
      ...pane,
      tabs: pane.tabs.map((t) => (t.id === tabId ? { ...t, title: clean } : t)),
    })),
  );
})();
}
export function moveTabToPane(
  state: MacWorkbenchState,
  sourcePaneId: string,
  tabId: string,
  targetPaneId: string,
): MacWorkbenchState {
const sourcePane = state.workspace.panes.find((c) => c.id === sourcePaneId);
const targetPane = state.workspace.panes.find((c) => c.id === targetPaneId);
const tab = sourcePane?.tabs.find((c) => c.id === tabId);
const plan = MAC_WORKBENCH_TAB_MOVE_CHIPS.run(MAC_WORKBENCH_TAB_MOVE_TABLE, {
    samePane: sourcePaneId === targetPaneId,
    hasSourceAndTargetPane: Boolean(sourcePane && targetPane),
    tabKind: tab?.kind ?? null,
    sourceTabCount: sourcePane?.tabs.length ?? 0,
    targetHasSingleEmptyTab: Boolean(targetPane && targetPane.tabs.length === 1 && targetPane.tabs[0]?.kind === 'empty'),
  });
return (plan.action === 'noop-invalid-move' || !tab) ? (() => { return state; })() : (() => {
let next = updateWorkspacePane(state.workspace, sourcePaneId, (cp) => {
return (plan.refillSourceWithEmpty) ? (() => {
      const empty = createEmptyTab();
      return { ...cp, tabs: [empty], activeTabId: empty.id };
    })() : (() => {
const remaining = cp.tabs.filter((c) => c.id !== tabId);
return { ...cp, tabs: remaining, activeTabId: cp.activeTabId === tabId ? remaining[0]!.id : cp.activeTabId };
})();
});
next = updateWorkspacePane(next, targetPaneId, (cp) => ({
    ...cp,
    tabs: plan.replaceTargetEmpty ? [tab] : [...cp.tabs, tab],
    activeTabId: tab.id,
  }));
return withWorkspaceProjection(state, setActivePane(next, targetPaneId));
})();
}
export function resolveActiveTab(state: MacWorkbenchState): MacWorkbenchTab | null {
  const { panes, activePaneId } = state.workspace;
  const pane = selectWorkspaceFocus(panes, (candidate) => candidate.id, activePaneId, 'restore');
  return pane ? selectWorkspaceFocus(pane.tabs, (tab) => tab.id, pane.activeTabId, 'restore') : null;
}
export function resolveTabTarget(tab: MacWorkbenchTab | null | undefined, hosts: Host[]) {
const persisted =
    tab?.persistedHostId ? hosts.find((host) => host.id === tab.persistedHostId) : undefined;
const source = MAC_WORKBENCH_TARGET_RESOLVE_CHIPS.run(
    MAC_WORKBENCH_TARGET_RESOLVE_TABLE,
    {
      tabKind: tab?.kind ?? null,
      hasPersistedHostId: Boolean(tab?.persistedHostId),
      persistedHostFound: Boolean(persisted),
      hasDraftTarget: Boolean(tab?.draftTarget),
    },
  );
return (source === 'resolve-from-persisted-host' && tab && persisted) ? (() => {
    return {
      name: persisted.name,
      bridgeHost: persisted.bridgeHost,
      bridgePort: persisted.bridgePort,
      sessionName: tab.sessionName ?? tab.draftTarget?.sessionName ?? persisted.sessionName,
      authToken: persisted.authToken,
      authType: persisted.authType,
      password: persisted.password,
      privateKey: persisted.privateKey,
      tags: persisted.tags,
      pinned: persisted.pinned,
      lastConnected: persisted.lastConnected,
      autoCommand: persisted.autoCommand,
      relayHostId: persisted.relayHostId,
      daemonHostId: persisted.daemonHostId,
      relayDeviceId: persisted.relayDeviceId,
      relayEndpointCandidates: persisted.relayEndpointCandidates,
      tailscaleHost: persisted.tailscaleHost,
      ipv6Host: persisted.ipv6Host,
      ipv4Host: persisted.ipv4Host,
      signalUrl: persisted.signalUrl,
      transportMode: persisted.transportMode,
      hostCapabilities: persisted.hostCapabilities,
      streamControl: persisted.streamControl,
    } satisfies EditableHost;
  })() : (source === 'resolve-from-draft-target' && tab?.draftTarget) ? (() => {
    return { ...tab.draftTarget };
  })() : (() => {
return null;
})();
}
export function resolveLocalTmuxSessionName(tab: MacWorkbenchTab | null | undefined) {
  return tab?.kind === 'local-tmux' ? tab.localSessionName?.trim() || '' : '';
}
interface WorkbenchTabKindCodecRow {
  readonly resolveRuntimeKey: (tab: MacWorkbenchTab, hosts: Host[]) => MacRuntimeKey | null;
  readonly fromRecord: (tab: MacTabRecord, hosts: Host[]) => MacWorkbenchTab;
  readonly toRecord: (tab: MacWorkbenchTab, hosts: Host[]) => MacTabRecord;
}
function hydrateRemoteTabFromRecord(
  kind: 'connection' | 'remote-stream',
  tab: MacTabRecord,
  hosts: Host[],
): MacWorkbenchTab {
  const persistedHost = tab.serverId ? hosts.find((host) => host.id === tab.serverId) : undefined;
  const resolvedRuntimeKey = kind === 'remote-stream'
    ? (tab.runtimeKey?.startsWith('remote-control:')
      ? tab.runtimeKey
      : (tab.serverId ? buildRemoteControlMacRuntimeKey(tab.serverId) : tab.runtimeKey))
    : tab.runtimeKey;
  const resolvedSourceKind = kind === 'remote-stream'
    ? resolveMacRemoteStreamSourceKind(tab)
    : undefined;
  const isNonGroupStream = kind === 'remote-stream' && resolvedSourceKind !== 'group';
  return {
    id: tab.id,
    kind,
    title: tab.title,
    runtimeKey: resolvedRuntimeKey,
    persistedHostId: tab.serverId,
    sessionName: tab.sessionName,
    ...(tab.preferredTargetKind ? { preferredTargetKind: tab.preferredTargetKind } : {}),
    ...(resolvedSourceKind ? { remoteStreamSourceKind: resolvedSourceKind } : {}),
    ...(!isNonGroupStream && tab.remoteStreamSourceKey ? { remoteStreamSourceKey: tab.remoteStreamSourceKey } : {}),
    ...(!isNonGroupStream && tab.remoteStreamGroupId ? { remoteStreamGroupId: tab.remoteStreamGroupId } : {}),
    ...(resolvedSourceKind === 'fullscreen'
      ? { remoteStreamMode: 'desktop' as const }
      : (tab.remoteStreamMode ? { remoteStreamMode: tab.remoteStreamMode } : {})),
    ...(tab.remoteStreamTargetId ? { remoteStreamTargetId: tab.remoteStreamTargetId } : {}),
    ...(tab.remoteStreamAppName ? { remoteStreamAppName: tab.remoteStreamAppName } : {}),
    ...(tab.remoteStreamAppBundleId ? { remoteStreamAppBundleId: tab.remoteStreamAppBundleId } : {}),
    ...(isNonGroupStream
      ? { remoteStreamIsolation: 'standalone' as const }
      : (tab.remoteStreamIsolation ? { remoteStreamIsolation: tab.remoteStreamIsolation } : {})),
    ...((!isNonGroupStream || (resolvedSourceKind === 'standalone' && tab.remoteStreamSelectedTargetIds?.length === 1))
      && tab.remoteStreamSelectedTargetIds && tab.remoteStreamSelectedTargetIds.length > 0
      ? { remoteStreamSelectedTargetIds: [...tab.remoteStreamSelectedTargetIds] }
      : {}),
    ...((!isNonGroupStream || (resolvedSourceKind === 'standalone' && tab.remoteStreamSelectedApps?.length === 1))
      && tab.remoteStreamSelectedApps && tab.remoteStreamSelectedApps.length > 0
      ? { remoteStreamSelectedApps: tab.remoteStreamSelectedApps.map((app) => ({ ...app })) }
      : {}),
    draftTarget: persistedHost ? {
      name: persistedHost.name,
      bridgeHost: persistedHost.bridgeHost,
      bridgePort: persistedHost.bridgePort,
      sessionName: tab.sessionName ?? persistedHost.sessionName,
      authToken: persistedHost.authToken,
      authType: persistedHost.authType,
      password: persistedHost.password,
      privateKey: persistedHost.privateKey,
      tags: persistedHost.tags,
      pinned: persistedHost.pinned,
      lastConnected: persistedHost.lastConnected,
      autoCommand: persistedHost.autoCommand,
      relayHostId: persistedHost.relayHostId,
      daemonHostId: persistedHost.daemonHostId,
      relayDeviceId: persistedHost.relayDeviceId,
      relayEndpointCandidates: persistedHost.relayEndpointCandidates,
      tailscaleHost: persistedHost.tailscaleHost,
      ipv6Host: persistedHost.ipv6Host,
      ipv4Host: persistedHost.ipv4Host,
      signalUrl: persistedHost.signalUrl,
      transportMode: persistedHost.transportMode,
      hostCapabilities: persistedHost.hostCapabilities,
      streamControl: persistedHost.streamControl,
    } : undefined,
  };
}
function serializeRemoteTabToRecord(
  recordKind: 'remote' | 'remote-stream',
  tab: MacWorkbenchTab,
  hosts: Host[],
): MacTabRecord {
  const target = resolveTabTarget(tab, hosts);
  const serverId = tab.persistedHostId || (target ? endpointServerId(target) : tab.runtimeKey || tab.id);
  const sessionName = target?.sessionName || tab.title;
  return createRemoteMacTab({
    id: tab.id,
    kind: recordKind,
    title: tab.title,
    serverId,
    sessionName,
    preferredTargetKind: tab.preferredTargetKind,
    remoteStreamSourceKey: tab.remoteStreamSourceKey,
    remoteStreamGroupId: tab.remoteStreamGroupId,
    remoteStreamSourceKind: tab.remoteStreamSourceKind,
    remoteStreamMode: tab.remoteStreamMode,
    remoteStreamTargetId: tab.remoteStreamTargetId,
    remoteStreamAppName: tab.remoteStreamAppName,
    remoteStreamAppBundleId: tab.remoteStreamAppBundleId,
    remoteStreamIsolation: tab.remoteStreamIsolation,
    remoteStreamSelectedTargetIds: tab.remoteStreamSelectedTargetIds,
    remoteStreamSelectedApps: tab.remoteStreamSelectedApps,
  });
}

function sameRemoteStreamSelectedApps(
  a?: readonly MacRemoteStreamAppDescriptor[],
  b?: readonly MacRemoteStreamAppDescriptor[],
): boolean {
return ((a?.length ?? 0) !== (b?.length ?? 0)) ? (() => { return false; })() : (() => {
return (a ?? []).every((item, idx) => {
    const other = b?.[idx];
    return Boolean(other)
      && item.targetId === other?.targetId
      && item.appName === other?.appName
      && item.appBundleId === other?.appBundleId
      && item.title === other?.title;
  });
})();
}

export function updateRemoteStreamTabTarget(
  state: MacWorkbenchState,
  paneId: string,
  tabId: string,
  patch: {
    targetId?: string;
    appName?: string;
    appBundleId?: string;
    sourceKind?: MacRemoteStreamSourceKind;
    mode?: 'desktop' | 'multi-app' | 'fullscreen-app' | null;
    isolation?: 'merged' | 'standalone';
    selectedTargetIds?: string[];
    selectedApps?: MacRemoteStreamAppDescriptor[];
    title?: string;
    detachSource?: boolean;
  },
): MacWorkbenchState {
let changed = false;
let promoteSiblingsFromDetachedPrimary = false;
const nextWs = updateWorkspacePane(state.workspace, paneId, (pane) => ({
    ...pane,
    tabs: pane.tabs.map((tab) => {
return (tab.id !== tabId) ? (() => { return tab; })() : (() => {
const nextSourceKind = patch.sourceKind !== undefined ? patch.sourceKind : tab.remoteStreamSourceKind;
const switchingToNonGroup = nextSourceKind !== undefined && nextSourceKind !== 'group';
const nextTargetId = patch.targetId !== undefined ? patch.targetId : tab.remoteStreamTargetId;
const nextAppName = patch.appName !== undefined ? patch.appName : tab.remoteStreamAppName;
const nextAppBundleId = patch.appBundleId !== undefined ? patch.appBundleId : tab.remoteStreamAppBundleId;
const nextIsolation = switchingToNonGroup
        ? 'standalone'
        : (patch.isolation !== undefined ? patch.isolation : tab.remoteStreamIsolation);
const nextMode = patch.mode !== undefined
        ? (patch.mode ?? undefined)
        : (switchingToNonGroup
          ? (nextSourceKind === 'fullscreen' ? 'desktop' : undefined)
          : tab.remoteStreamMode);
const nextSelectedIds = switchingToNonGroup
        ? (nextSourceKind === 'standalone' && patch.selectedTargetIds?.length === 1 ? patch.selectedTargetIds : undefined)
        : (patch.selectedTargetIds !== undefined ? patch.selectedTargetIds : tab.remoteStreamSelectedTargetIds);
const nextSelectedApps = switchingToNonGroup
        ? (nextSourceKind === 'standalone' && patch.selectedApps?.length === 1 ? patch.selectedApps : undefined)
        : (patch.selectedApps !== undefined ? patch.selectedApps : tab.remoteStreamSelectedApps);
const nextTitle = patch.title && patch.title.trim() ? patch.title.trim() : tab.title;
const nextSourceKey = (patch.detachSource || switchingToNonGroup) ? undefined : tab.remoteStreamSourceKey;
const nextSlot = (patch.detachSource || switchingToNonGroup) ? undefined : tab.remoteStreamSlot;
const sameSelected = (nextSelectedIds?.length ?? 0) === (tab.remoteStreamSelectedTargetIds?.length ?? 0)
        && (nextSelectedIds ?? []).every((id, i) => id === tab.remoteStreamSelectedTargetIds?.[i]);
return (nextTargetId === tab.remoteStreamTargetId
        && nextAppName === tab.remoteStreamAppName
        && nextAppBundleId === tab.remoteStreamAppBundleId
        && nextSourceKind === tab.remoteStreamSourceKind
        && nextMode === tab.remoteStreamMode
        && nextIsolation === tab.remoteStreamIsolation
        && sameSelected
        && sameRemoteStreamSelectedApps(nextSelectedApps, tab.remoteStreamSelectedApps)
        && nextTitle === tab.title
        && nextSourceKey === tab.remoteStreamSourceKey
        && nextSlot === tab.remoteStreamSlot) ? (() => {
        return tab;
      })() : (() => {
changed = true;
((switchingToNonGroup || patch.detachSource) ? (() => {
        promoteSiblingsFromDetachedPrimary = true;
      })() : undefined);
return {
        ...tab,
        title: nextTitle,
        remoteStreamTargetId: nextTargetId,
        remoteStreamAppName: nextAppName,
        remoteStreamAppBundleId: nextAppBundleId,
        remoteStreamSourceKind: nextSourceKind,
        remoteStreamMode: nextMode,
        remoteStreamIsolation: nextIsolation,
        remoteStreamSelectedTargetIds: nextSelectedIds,
        remoteStreamSelectedApps: nextSelectedApps,
        remoteStreamSourceKey: nextSourceKey,
        remoteStreamSlot: nextSlot,
      };
})();
})();
}),
  }));
return (!changed) ? (() => { return state; })() : (!promoteSiblingsFromDetachedPrimary) ? (() => {
    return withWorkspaceProjection(state, nextWs);
  })() : (() => {
const siblingFollowers = nextWs.panes.flatMap((p) =>
    p.tabs.filter((t) => t.remoteStreamSourceKey === tabId),
  );
return (siblingFollowers.length === 0) ? (() => {
    return withWorkspaceProjection(state, nextWs);
  })() : (() => {
const promotedPrimaryId = siblingFollowers[0]!.id;
const promotedWs = {
    ...nextWs,
    panes: nextWs.panes.map((p) => ({
      ...p,
      tabs: p.tabs.map((t) => {
return (t.remoteStreamSourceKey !== tabId) ? (() => { return t; })() : (t.id === promotedPrimaryId) ? (() => {
          return {
            ...t,
            remoteStreamSourceKey: undefined,
            remoteStreamSourceKind: 'group' as const,
            remoteStreamIsolation: 'merged' as const,
          };
        })() : (() => {
return {
          ...t,
          remoteStreamSourceKey: promotedPrimaryId,
        };
})();
}),
    })),
  };
return withWorkspaceProjection(state, promotedWs);
})();
})();
}

export function detachSinglePanelFromHostGroup(
  state: MacWorkbenchState,
  paneId: string,
  tabId: string,
  info: {
    targetId: string;
    appName?: string;
    appBundleId?: string;
    title?: string;
  },
): MacWorkbenchState {
const targetPane = state.workspace.panes.find((p) => p.id === paneId);
const targetTab = targetPane?.tabs.find((t) => t.id === tabId);
return (!targetPane || !targetTab || targetTab.kind !== 'remote-stream') ? (() => {
    return state;
  })() : (() => {
const groupPrimaryId = targetTab.remoteStreamSourceKey || targetTab.id;
const groupId = targetTab.remoteStreamGroupId || `group:${groupPrimaryId}`;
const isSameGroupMember = (other: MacWorkbenchTab) =>
    other.kind === 'remote-stream'
    && other.remoteStreamIsolation !== 'standalone'
    && resolveMacRemoteStreamSourceKind(other) === 'group'
    && (
      (Boolean(targetTab.remoteStreamGroupId) && other.remoteStreamGroupId === targetTab.remoteStreamGroupId)
      || other.id === groupPrimaryId
      || other.remoteStreamSourceKey === groupPrimaryId
    );
const remainingGroupTabs = state.workspace.panes.flatMap((p) =>
    p.tabs.filter((t) => t.id !== tabId && isSameGroupMember(t)),
  );
const detachedDescriptor: MacRemoteStreamAppDescriptor = {
    targetId: info.targetId,
    ...(info.appName ? { appName: info.appName } : {}),
    ...(info.appBundleId ? { appBundleId: info.appBundleId } : {}),
    title: info.title || info.appName || info.targetId,
  };
const nextTitle = info.title && info.title.trim() ? info.title.trim() : targetTab.title;
const oldPrimary = state.workspace.panes
    .flatMap((p) => p.tabs)
    .find((t) => t.id === groupPrimaryId);
const promotedPrimaryId = targetTab.id === groupPrimaryId
    ? remainingGroupTabs[0]?.id
    : groupPrimaryId;
const remainingMemberTargetIds = remainingGroupTabs
    .map((t) => t.remoteStreamSlot?.targetId || t.remoteStreamTargetId)
    .filter((id): id is string => Boolean(id && id !== info.targetId));
const nextGroupSelectedIds = (() => {
    const fromOld = (oldPrimary?.remoteStreamSelectedTargetIds ?? []).filter((id) => id !== info.targetId);
    const merged = Array.from(new Set([...fromOld, ...remainingMemberTargetIds]));
    return merged.length > 0 ? merged : undefined;
  })();
const nextGroupSelectedApps = (() => {
const fromOld = (oldPrimary?.remoteStreamSelectedApps ?? []).filter((app) => app.targetId !== info.targetId);
return (fromOld.length > 0) ? (() => { return fromOld; })() : (() => {
const derived = remainingGroupTabs
      .map((t): MacRemoteStreamAppDescriptor | null => {
const tid = t.remoteStreamSlot?.targetId || t.remoteStreamTargetId;
return (!tid || tid === info.targetId) ? (() => { return null; })() : (() => {
return {
          targetId: tid,
          ...(t.remoteStreamAppName ? { appName: t.remoteStreamAppName } : {}),
          ...(t.remoteStreamAppBundleId ? { appBundleId: t.remoteStreamAppBundleId } : {}),
          title: t.remoteStreamSlot?.title || t.remoteStreamAppName || t.title,
        };
})();
})
      .filter((item): item is MacRemoteStreamAppDescriptor => Boolean(item));
return derived.length > 0 ? derived : undefined;
})();
})();
const nextWs = {
    ...state.workspace,
    panes: state.workspace.panes.map((p) => ({
      ...p,
      tabs: p.tabs.map((t) => {
return (t.id === tabId) ? (() => {
          return {
            ...t,
            title: nextTitle,
            remoteStreamSourceKind: 'standalone' as const,
            remoteStreamIsolation: 'standalone' as const,
            remoteStreamMode: undefined,
            remoteStreamSourceKey: undefined,
            remoteStreamGroupId: undefined,
            remoteStreamSlot: undefined,
            remoteStreamTargetId: info.targetId,
            ...(info.appName ? { remoteStreamAppName: info.appName } : {}),
            ...(info.appBundleId ? { remoteStreamAppBundleId: info.appBundleId } : {}),
            remoteStreamSelectedTargetIds: [info.targetId],
            remoteStreamSelectedApps: [detachedDescriptor],
          };
        })() : (remainingGroupTabs.some((member) => member.id === t.id)) ? (() => {
          const isPromotedPrimary = t.id === promotedPrimaryId;
          return {
            ...t,
            remoteStreamGroupId: groupId,
            remoteStreamSourceKind: 'group' as const,
            remoteStreamIsolation: 'merged' as const,
            remoteStreamSourceKey: isPromotedPrimary ? undefined : promotedPrimaryId,
            ...(isPromotedPrimary
              ? {
                  remoteStreamSelectedTargetIds: nextGroupSelectedIds,
                  remoteStreamSelectedApps: nextGroupSelectedApps,
                }
              : {}),
          };
        })() : (() => {
return t;
})();
}),
    })),
  };
return withWorkspaceProjection(state, nextWs);
})();
}

export function rejoinPanelToHostGroup(
  state: MacWorkbenchState,
  paneId: string,
  tabId: string,
  info: {
    targetId: string;
    appName?: string;
    appBundleId?: string;
    title?: string;
    slot?: MacRemoteStreamSlotMeta;
  },
): MacWorkbenchState {
const pane = state.workspace.panes.find((p) => p.id === paneId);
const tab = pane?.tabs.find((t) => t.id === tabId);
return (!pane || !tab || tab.kind !== 'remote-stream') ? (() => { return state; })() : (() => {
const matchesSameHost = (other: MacWorkbenchTab) =>
    other.id !== tabId
    && other.kind === 'remote-stream'
    && !other.remoteStreamSourceKey
    && resolveMacRemoteStreamSourceKind(other) === 'group'
    && ((Boolean(tab.runtimeKey) && other.runtimeKey === tab.runtimeKey)
      || (Boolean(tab.persistedHostId) && other.persistedHostId === tab.persistedHostId));
const existingGroupPrimary = state.workspace.panes
    .flatMap((p) => p.tabs)
    .find(matchesSameHost);
const resolvedGroupId = existingGroupPrimary
    ? (existingGroupPrimary.remoteStreamGroupId || `group:${existingGroupPrimary.id}`)
    : (tab.remoteStreamGroupId || `group:${tab.id}`);
const nextPrimarySelectedIds = existingGroupPrimary
    ? Array.from(new Set([
        ...(existingGroupPrimary.remoteStreamSelectedTargetIds ?? []),
        ...(existingGroupPrimary.remoteStreamTargetId ? [existingGroupPrimary.remoteStreamTargetId] : []),
        info.targetId,
      ]))
    : undefined;
const rejoinedAppDesc: MacRemoteStreamAppDescriptor = {
    targetId: info.targetId,
    ...(info.appName ? { appName: info.appName } : {}),
    ...(info.appBundleId ? { appBundleId: info.appBundleId } : {}),
    title: info.title || info.appName || info.targetId,
  };
const nextPrimarySelectedApps = existingGroupPrimary
    ? [
        ...(existingGroupPrimary.remoteStreamSelectedApps ?? []).filter((a) => a.targetId !== info.targetId),
        rejoinedAppDesc,
      ]
    : undefined;
const nextWs = {
    ...state.workspace,
    panes: state.workspace.panes.map((p) => ({
      ...p,
      tabs: p.tabs.map((t) => {
return (t.id === existingGroupPrimary?.id) ? (() => {
          return {
            ...t,
            remoteStreamGroupId: resolvedGroupId,
            ...(nextPrimarySelectedIds && nextPrimarySelectedIds.length > 0
              ? { remoteStreamSelectedTargetIds: nextPrimarySelectedIds }
              : {}),
            ...(nextPrimarySelectedApps && nextPrimarySelectedApps.length > 0
              ? { remoteStreamSelectedApps: nextPrimarySelectedApps }
              : {}),
          };
        })() : (t.id !== tabId) ? (() => { return t; })() : (() => {
const nextSlot: MacRemoteStreamSlotMeta = info.slot ?? {
          targetId: info.targetId,
          pid: 0,
          windowId: 0,
          nx: 0,
          ny: 0,
          nw: 1,
          nh: 1,
          title: info.title || info.appName || info.targetId,
        };
return {
          ...t,
          remoteStreamGroupId: resolvedGroupId,
          remoteStreamSourceKind: 'group' as const,
          remoteStreamIsolation: 'merged' as const,
          remoteStreamSourceKey: existingGroupPrimary?.id,
          remoteStreamSlot: nextSlot,
          remoteStreamTargetId: info.targetId,
          ...(info.appName ? { remoteStreamAppName: info.appName } : {}),
          ...(info.appBundleId ? { remoteStreamAppBundleId: info.appBundleId } : {}),
        };
})();
}),
    })),
  };
return withWorkspaceProjection(state, nextWs);
})();
}

export function openStandaloneAppPanels(
  state: MacWorkbenchState,
  sourcePaneId: string,
  sourceTabId: string,
  apps: ReadonlyArray<{ targetId: string; title: string; appName?: string; appBundleId?: string }>,
): MacWorkbenchState {
return (apps.length === 0) ? (() => { return state; })() : (() => {
const sourcePane = state.workspace.panes.find((p) => p.id === sourcePaneId);
const sourceTab = sourcePane?.tabs.find((t) => t.id === sourceTabId);
return (!sourcePane || !sourceTab || sourceTab.kind !== 'remote-stream') ? (() => { return state; })() : (() => {
const hostPrefix = sourceTab.draftTarget?.name?.trim() || sourceTab.draftTarget?.bridgeHost?.trim() || '';
const formatTitle = (appTitle: string) => (hostPrefix ? `${hostPrefix} · ${appTitle}` : appTitle);
const firstApp = apps[0]!;
const firstCanonicalName = firstApp.appName || extractCanonicalAppName(firstApp.title, firstApp.appBundleId) || undefined;
let next = updateRemoteStreamTabTarget(state, sourcePaneId, sourceTabId, {
    targetId: firstApp.targetId,
    sourceKind: 'standalone',
    ...(firstCanonicalName ? { appName: firstCanonicalName } : {}),
    ...(firstApp.appBundleId ? { appBundleId: firstApp.appBundleId } : {}),
    isolation: 'standalone',
    selectedTargetIds: [firstApp.targetId],
    selectedApps: [{
      targetId: firstApp.targetId,
      ...(firstCanonicalName ? { appName: firstCanonicalName } : {}),
      ...(firstApp.appBundleId ? { appBundleId: firstApp.appBundleId } : {}),
      title: firstApp.title,
    }],
    title: formatTitle(firstApp.title),
    detachSource: true,
  });
const followerIds: string[] = [];
for (const p of next.workspace.panes) {
    for (const t of p.tabs) {
      ((t.remoteStreamSourceKey === sourceTabId) ? (() => {
        followerIds.push(t.id);
      })() : undefined);
    }
  }
for (const id of followerIds) {
    next = closeTab(next, id);
  }
let insertTargetPaneId = sourcePaneId;
for (let i = 1; i < apps.length; i += 1) {
    const app = apps[i]!;
    const canonicalAppName = app.appName || extractCanonicalAppName(app.title, app.appBundleId) || undefined;
    const newTab: MacWorkbenchTab = {
      id: createId('tab'),
      kind: 'remote-stream',
      title: formatTitle(app.title),
      runtimeKey: sourceTab.runtimeKey,
      persistedHostId: sourceTab.persistedHostId,
      draftTarget: sourceTab.draftTarget,
      preferredTargetKind: sourceTab.preferredTargetKind,
      remoteStreamTargetId: app.targetId,
      remoteStreamSourceKind: 'standalone',
      ...(canonicalAppName ? { remoteStreamAppName: canonicalAppName } : {}),
      ...(app.appBundleId ? { remoteStreamAppBundleId: app.appBundleId } : {}),
      remoteStreamIsolation: 'standalone',
      remoteStreamSelectedTargetIds: [app.targetId],
      remoteStreamSelectedApps: [{
        targetId: app.targetId,
        ...(canonicalAppName ? { appName: canonicalAppName } : {}),
        ...(app.appBundleId ? { appBundleId: app.appBundleId } : {}),
        title: app.title,
      }],
    };
    const direction: MacPaneSplitDirection = i % 2 === 1 ? 'right' : 'down';
    const prevActive = next.workspace.activePaneId;
    next = splitPaneInDirection(next, insertTargetPaneId, direction, newTab, { allowExceedMaxPanes: true });
    ((next.workspace.activePaneId !== prevActive) ? (() => {
      insertTargetPaneId = next.workspace.activePaneId;
    })() : undefined);
  }
return withWorkspaceProjection(next, setActivePane(next.workspace, sourcePaneId));
})();
})();
}
export const WORKBENCH_TAB_KIND_CODEC_TABLE: Readonly<Record<MacWorkbenchTab['kind'], WorkbenchTabKindCodecRow>> = {
  empty: {
    resolveRuntimeKey: () => null,
    fromRecord: (tab) => ({ id: tab.id, kind: 'empty', title: tab.title }),
    toRecord: (tab) => ({ ...createEmptyMacTab(tab.id), title: tab.title }),
  },
  'local-tmux': {
    resolveRuntimeKey: (tab) => {
      const sessionName = resolveLocalTmuxSessionName(tab);
      return sessionName ? buildLocalTmuxMacRuntimeKey(sessionName) : null;
    },
    fromRecord: (tab) => ({
      id: tab.id,
      kind: 'local-tmux',
      title: tab.title,
      localSessionName: tab.localSessionName || tab.sessionName || tab.title,
      runtimeKey: tab.runtimeKey,
    }),
    toRecord: (tab) => createLocalTmuxMacTab({
      id: tab.id,
      title: tab.title,
      sessionName: resolveLocalTmuxSessionName(tab),
    }),
  },
  web: {
    resolveRuntimeKey: () => null,
    fromRecord: (tab) => ({
      id: tab.id,
      kind: 'web',
      title: tab.title,
      webUrl: tab.webUrl || 'https://www.google.com',
    }),
    toRecord: (tab) => ({ id: tab.id, kind: 'web', title: tab.title, webUrl: tab.webUrl }),
  },
  connection: {
    resolveRuntimeKey: (tab, hosts) => {
      const target = resolveTabTarget(tab, hosts);
      return target ? buildConnectionRuntimeKey(target, tab.persistedHostId) : null;
    },
    fromRecord: (tab, hosts) => hydrateRemoteTabFromRecord('connection', tab, hosts),
    toRecord: (tab, hosts) => serializeRemoteTabToRecord('remote', tab, hosts),
  },
  'remote-stream': {
    resolveRuntimeKey: (tab, hosts) => {
      const target = resolveTabTarget(tab, hosts);
      return target ? buildRemoteControlRuntimeKey(target, tab.persistedHostId) : null;
    },
    fromRecord: (tab, hosts) => hydrateRemoteTabFromRecord('remote-stream', tab, hosts),
    toRecord: (tab, hosts) => serializeRemoteTabToRecord('remote-stream', tab, hosts),
  },
};
const RECORD_KIND_TO_WORKBENCH_KIND_TABLE: Readonly<Record<MacTabRecord['kind'], MacWorkbenchTab['kind']>> = {
  empty: 'empty',
  'local-tmux': 'local-tmux',
  web: 'web',
  remote: 'connection',
  'remote-stream': 'remote-stream',
};
export function resolveTabRuntimeKey(tab: MacWorkbenchTab | null | undefined, hosts: Host[]): MacRuntimeKey | null {
return (!tab || tab.kind === 'empty') ? (() => { return null; })() : (tab.kind === 'remote-stream' && (!tab.runtimeKey || !tab.runtimeKey.startsWith('remote-control:'))) ? (() => {
    return WORKBENCH_TAB_KIND_CODEC_TABLE['remote-stream'].resolveRuntimeKey(tab, hosts)
      ?? (tab.persistedHostId ? buildRemoteControlMacRuntimeKey(tab.persistedHostId) : tab.runtimeKey ?? null);
  })() : (() => {
return tab.runtimeKey ?? WORKBENCH_TAB_KIND_CODEC_TABLE[tab.kind].resolveRuntimeKey(tab, hosts);
})();
}
export function listWorkbenchRuntimeKeys(state: MacWorkbenchState, hosts: Host[]): MacRuntimeKey[] {
  const runtimeKeys = new Set<MacRuntimeKey>();
  const collectPanes = (panes: WorkspacePane<MacWorkbenchTab>[]) => {
    for (const pane of panes) {
      for (const tab of pane.tabs) {
        const runtimeKey = resolveTabRuntimeKey(tab, hosts);
        ((runtimeKey) ? (() => { runtimeKeys.add(runtimeKey); })() : undefined);
      }
    }
  };
  collectPanes(state.workspace.panes);
  state.appTabs?.forEach((appTab) => collectPanes(appTab.workspace.panes));
  return Array.from(runtimeKeys);
}
export function buildMacRemoteStreamScope(runtimeKey: MacRuntimeKey, sourceTabId: string): string {
  return JSON.stringify([runtimeKey, sourceTabId]);
}
export function resolveMacTabRemoteStreamScope(
  runtimeKey: MacRuntimeKey,
  tab: Pick<MacWorkbenchTab, 'id' | 'remoteStreamSourceKind'>,
): string {
  const scopeId = tab.remoteStreamSourceKind === 'standalone' ? `${tab.id}:standalone` : tab.id;
  return buildMacRemoteStreamScope(runtimeKey, scopeId);
}
export function listWorkbenchRemoteStreamScopes(state: MacWorkbenchState, hosts: Host[]): Set<string> {
  const scopes = new Set<string>();
  const workspaces = [
    state.workspace,
    ...(state.appTabs ?? []).filter((tab) => tab.id !== state.activeAppTabId).map((tab) => tab.workspace),
  ];
  for (const workspace of workspaces) {
    for (const pane of workspace.panes) {
      __policyT5: for (const tab of pane.tabs) {
        for (let __policyOnce20 = (tab.kind !== 'remote-stream' || tab.remoteStreamSourceKey) ? 1 : 0; __policyOnce20-- > 0;) { continue __policyT5; }
        const runtimeKey = resolveTabRuntimeKey(tab, hosts);
        ((runtimeKey) ? (() => { scopes.add(resolveMacTabRemoteStreamScope(runtimeKey, tab)); })() : undefined);
      }
    }
  }
  return scopes;
}
export function cloneWorkbenchState(state: MacWorkbenchState): MacWorkbenchState {
  return {
    ...state,
    workspace: cloneWorkspaceState(state.workspace),
    paneTreeRoot: state.paneTreeRoot
      ? JSON.parse(JSON.stringify(state.paneTreeRoot)) as SplitTreeNode<MacWorkbenchTab>
      : undefined,
    pendingSessionReplacement: state.pendingSessionReplacement ? { ...state.pendingSessionReplacement } : undefined,
  };
}
function endpointServerId(target: EditableHost) {
  return `${target.bridgeHost.trim()}:${Math.max(1, Math.floor(target.bridgePort || DEFAULT_BRIDGE_PORT))}`;
}
function tabRecordToWorkbenchTab(tab: MacTabRecord, hosts: Host[]): MacWorkbenchTab {
  return WORKBENCH_TAB_KIND_CODEC_TABLE[RECORD_KIND_TO_WORKBENCH_KIND_TABLE[tab.kind]].fromRecord(tab, hosts);
}
function workbenchTabToRecord(tab: MacWorkbenchTab, hosts: Host[]): MacTabRecord {
  return WORKBENCH_TAB_KIND_CODEC_TABLE[tab.kind].toRecord(tab, hosts);
}
export function createWorkbenchStateFromWorkspaceRecord(
  record: MacWorkspaceRecord,
  hosts: Host[],
): MacWorkbenchState {
  return {
    workspace: {
      panes: record.panes.map((pane) => ({
        ...pane,
        tabs: pane.tabs.map((tab) => tabRecordToWorkbenchTab(tab, hosts)),
      })),
      activePaneId: record.activePaneId,
    },
    paneTreeRoot: record.paneTreeRoot
      ? convertPaneTreeRecordToWorkbenchTree(record.paneTreeRoot, record.panes, hosts)
      : undefined,
    launcherOpen: false,
    pendingSessionReplacement: undefined,
  };
}
export function createWorkspaceRecordFromWorkbenchState(
  state: MacWorkbenchState,
  options: {
    windowId: string;
    hosts: Host[];
    previousRecord?: MacWorkspaceRecord;
    updatedAt?: number;
  },
): MacWorkspaceRecord {
  const panes = state.workspace.panes.map((sourcePane): MacPaneRecord => {
    const tabs = sourcePane.tabs.map((tab) => workbenchTabToRecord(tab, options.hosts));
    const basePane = createMacWorkspacePane(tabs[0], sourcePane.size) as MacPaneRecord;
    return {
      ...basePane,
      id: sourcePane.id,
      tabs,
      activeTabId: sourcePane.activeTabId,
    };
  });
  return parseMacWorkspaceRecord({
    workspaceId: options.previousRecord?.workspaceId || `workspace:${options.windowId}`,
    windowId: options.windowId,
    paneTree: options.previousRecord
      ? { kind: 'row', paneIds: panes.map((pane) => pane.id), lastSplit: options.previousRecord.paneTree.lastSplit }
      : { kind: 'row', paneIds: panes.map((pane) => pane.id) },
    paneTreeRoot: state.paneTreeRoot
      ? materializeWorkbenchTree(state.paneTreeRoot, panes)
      : options.previousRecord?.paneTreeRoot,
    panes,
    activePaneId: state.workspace.activePaneId,
    updatedAt: options.updatedAt ?? Date.now(),
  });
}
