// @policy-table
import {
  createSplitTreeWorkspace,
  closeSplitTreePane,
  findSplitTreeLeaf,
  resizeSplitTreeNode,
  splitTreePane,
  generateWorkspaceId,
  type SplitTreeWorkspace,
  type SplitTreeNode,
  type SplitTreePlacement,
  type WorkspacePane,
  type WorkspaceState,
} from '@zterm/shared';
import type { WindowsTerminalTarget } from './windows-terminal-session';
import {
  WINDOWS_WORKSPACE_CLOSE_PLAN_CHIP,
  WINDOWS_WORKSPACE_MOVE_PLAN_CHIP,
  WINDOWS_WORKSPACE_OPEN_PLAN_CHIP,
} from './operators/workspace-target-chips';

const WINDOWS_WORKSPACE_PLAN_TABLE = Object.freeze({});

export interface WindowsWorkspaceTab {
  id: string;
  title: string;
  target: WindowsTerminalTarget | null;
}

export interface WindowsWorkspaceState extends SplitTreeWorkspace<WindowsWorkspaceTab> {
  readonly panes: WorkspaceState<WindowsWorkspaceTab>['panes'];
  zoomedPaneId: string | null;
}

// The pane list is a read projection. All pane and tab writes commit to the tree.
function projectWorkspace(current: SplitTreeWorkspace<WindowsWorkspaceTab>, zoomedPaneId: string | null = null): WindowsWorkspaceState {
  return {
    ...current,
    zoomedPaneId: zoomedPaneId && findSplitTreeLeaf(current.tree, zoomedPaneId) ? zoomedPaneId : null,
    get panes() {
      const project = (node: SplitTreeNode<WindowsWorkspaceTab>, size: number): WorkspacePane<WindowsWorkspaceTab>[] =>
        node.type === 'leaf' ? [{ ...node.pane, size }]
          : [...project(node.first, size * node.ratio), ...project(node.second, size * (1 - node.ratio))];
      return project(this.tree, 1);
    },
  };
}

function updateWorkspacePane(current: WindowsWorkspaceState, paneId: string, updater: (pane: WorkspacePane<WindowsWorkspaceTab>) => WorkspacePane<WindowsWorkspaceTab>): WindowsWorkspaceState {
return (!findSplitTreeLeaf(current.tree, paneId)) ? (() => { return current; })() : (() => {
const update = (node: SplitTreeNode<WindowsWorkspaceTab>): SplitTreeNode<WindowsWorkspaceTab> => {
return (node.type !== 'leaf') ? (() => { return { ...node, first: update(node.first), second: update(node.second) }; })() : (node.pane.id !== paneId) ? (() => { return node; })() : (() => {
const { size: _size, ...pane } = updater({ ...node.pane, size: 1 });
return { ...node, pane };
})();
};
return projectWorkspace({ tree: update(current.tree), activePaneId: current.activePaneId }, current.zoomedPaneId);
})();
}

function setActivePane(current: WindowsWorkspaceState, paneId: string): WindowsWorkspaceState {
return (current.activePaneId === paneId || !findSplitTreeLeaf(current.tree, paneId)) ? (() => { return current; })() : (() => {
return projectWorkspace({ tree: current.tree, activePaneId: paneId }, current.zoomedPaneId ? paneId : null);
})();
}

export function closeWindowsWorkspacePane(current: WindowsWorkspaceState, paneId: string): WindowsWorkspaceState {
const pane = findSplitTreeLeaf(current.tree, paneId)?.pane;
return (!pane) ? (() => { return current; })() : (current.tree.type === 'leaf') ? (() => {
    const empty = createWindowsEmptyTab();
    return projectWorkspace({ tree: { ...current.tree, pane: { ...pane, tabs: [empty], activeTabId: empty.id } }, activePaneId: pane.id });
  })() : (() => {
const index = current.panes.findIndex((pane) => pane.id === paneId);
const fallbackPaneId = current.panes[Math.max(0, index - 1)]?.id;
return projectWorkspace(closeSplitTreePane(current, paneId, { fallbackPaneId }), current.zoomedPaneId);
})();
}

export function zoomWindowsWorkspacePane(current: WindowsWorkspaceState, paneId: string | null): WindowsWorkspaceState {
return (paneId && !findSplitTreeLeaf(current.tree, paneId)) ? (() => { return current; })() : (() => {
return projectWorkspace({ tree: current.tree, activePaneId: paneId ?? current.activePaneId }, paneId);
})();
}

export function createWindowsEmptyTab(): WindowsWorkspaceTab {
  return { id: generateWorkspaceId('win-tab'), title: 'New terminal', target: null };
}

export function createWindowsWorkspaceState(): WindowsWorkspaceState {
  return projectWorkspace(createSplitTreeWorkspace(createWindowsEmptyTab()));
}

export function createWindowsTargetTab(target: WindowsTerminalTarget): WindowsWorkspaceTab {
  return {
    id: generateWorkspaceId('win-tab'),
    title: target.sessionName,
    target: { ...target },
  };
}

export function openWindowsWorkspaceTab(
  workspace: WindowsWorkspaceState,
  target: WindowsTerminalTarget,
): WindowsWorkspaceState {
  const tab = createWindowsTargetTab(target);
  return updateWorkspacePane(workspace, workspace.activePaneId, (pane) => {
    const plan = WINDOWS_WORKSPACE_OPEN_PLAN_CHIP.run(WINDOWS_WORKSPACE_PLAN_TABLE, {
      tabCount: pane.tabs.length,
      firstTargetNull: pane.tabs[0]?.target === null,
    });
    return {
      ...pane,
      tabs: plan.replaceEmpty ? [tab] : [...pane.tabs, tab],
      activeTabId: tab.id,
    };
  });
}

export function splitWindowsWorkspace(
  workspace: WindowsWorkspaceState,
  target: WindowsTerminalTarget,
  placement: SplitTreePlacement = 'right',
  paneId = workspace.activePaneId,
): WindowsWorkspaceState {
const next = splitTreePane(workspace, paneId, placement, createWindowsTargetTab(target));
return (next === workspace) ? (() => { return workspace; })() : (() => {
return projectWorkspace(next, workspace.zoomedPaneId ? next.activePaneId : null);
})();
}

export function splitWindowsWorkspaceEmpty(workspace: WindowsWorkspaceState, placement: SplitTreePlacement = 'right'): WindowsWorkspaceState {
const next = splitTreePane(workspace, workspace.activePaneId, placement, createWindowsEmptyTab());
return (next === workspace) ? (() => { return workspace; })() : (() => {
return projectWorkspace(next, workspace.zoomedPaneId ? next.activePaneId : null);
})();
}

export function openWindowsWorkspaceTabInPane(
  workspace: WindowsWorkspaceState,
  paneId: string,
  target: WindowsTerminalTarget,
): WindowsWorkspaceState {
const pane = workspace.panes.find((candidate) => candidate.id === paneId);
return (!pane) ? (() => { return workspace; })() : (() => {
const tab = createWindowsTargetTab(target);
const next = updateWorkspacePane(workspace, pane.id, (current) => {
    const plan = WINDOWS_WORKSPACE_OPEN_PLAN_CHIP.run(WINDOWS_WORKSPACE_PLAN_TABLE, {
      tabCount: current.tabs.length,
      firstTargetNull: current.tabs[0]?.target === null,
    });
    return {
      ...current,
      tabs: plan.replaceEmpty ? [tab] : [...current.tabs, tab],
      activeTabId: tab.id,
    };
  });
return setActivePane(next, pane.id);
})();
}

export function activateWindowsWorkspacePane(workspace: WindowsWorkspaceState, paneId: string) {
  return setActivePane(workspace, paneId);
}

export function activateWindowsWorkspaceTab(
  workspace: WindowsWorkspaceState,
  paneId: string,
  tabId: string,
): WindowsWorkspaceState {
const pane = workspace.panes.find((candidate) => candidate.id === paneId);
return (!pane?.tabs.some((tab) => tab.id === tabId)) ? (() => { return workspace; })() : (() => {
return setActivePane(updateWorkspacePane(workspace, paneId, (current) => ({ ...current, activeTabId: tabId })), paneId);
})();
}

export function changeWindowsWorkspaceTabSession(
  workspace: WindowsWorkspaceState,
  paneId: string,
  tabId: string,
  target: WindowsTerminalTarget,
): WindowsWorkspaceState {
const pane = workspace.panes.find((candidate) => candidate.id === paneId);
return (!pane?.tabs.some((tab) => tab.id === tabId)) ? (() => { return workspace; })() : (() => {
const replacement = createWindowsTargetTab(target);
const next = updateWorkspacePane(workspace, paneId, (current) => ({
    ...current,
    tabs: current.tabs.map((tab) => (tab.id === tabId ? replacement : tab)),
    activeTabId: replacement.id,
  }));
return setActivePane(next, paneId);
})();
}

export function moveWindowsWorkspaceTab(
  workspace: WindowsWorkspaceState,
  sourcePaneId: string,
  tabId: string,
  targetPaneId: string,
): WindowsWorkspaceState {
const sourcePane = workspace.panes.find((candidate) => candidate.id === sourcePaneId);
const targetPane = workspace.panes.find((candidate) => candidate.id === targetPaneId);
const tab = sourcePane?.tabs.find((candidate) => candidate.id === tabId);
const remainingSource = sourcePane?.tabs.filter((candidate) => candidate.id !== tabId) ?? [];
const plan = WINDOWS_WORKSPACE_MOVE_PLAN_CHIP.run(WINDOWS_WORKSPACE_PLAN_TABLE, {
    samePane: sourcePaneId === targetPaneId,
    sourceFound: sourcePane !== undefined,
    targetFound: targetPane !== undefined,
    tabFound: tab !== undefined,
    tabHasTarget: tab?.target != null,
    remainingSourceCount: remainingSource.length,
    targetTabCount: targetPane?.tabs.length ?? 0,
    targetFirstTabIsEmpty: targetPane?.tabs.length === 1 && targetPane.tabs[0]?.target === null,
  });
return (!plan.allowed || !tab) ? (() => { return workspace; })() : (() => {
let next = updateWorkspacePane(workspace, sourcePaneId, (current) => {
const remaining = current.tabs.filter((candidate) => candidate.id !== tabId);
return (plan.sourceNeedsEmpty) ? (() => {
      const empty = createWindowsEmptyTab();
      return { ...current, tabs: [empty], activeTabId: empty.id };
    })() : (() => {
return {
      ...current,
      tabs: remaining,
      activeTabId: current.activeTabId === tabId ? remaining[0]!.id : current.activeTabId,
    };
})();
});
next = updateWorkspacePane(next, targetPaneId, (current) => {
    const tabs = plan.replaceTargetEmpty ? [tab] : [...current.tabs, tab];
    return { ...current, tabs, activeTabId: tab.id };
  });
return setActivePane(next, targetPaneId);
})();
}

export function closeWindowsWorkspaceTab(
  workspace: WindowsWorkspaceState,
  paneId: string,
  tabId: string,
): WindowsWorkspaceState {
const pane = workspace.panes.find((candidate) => candidate.id === paneId);
return (!pane?.tabs.some((tab) => tab.id === tabId)) ? (() => { return workspace; })() : (pane.tabs.length === 1) ? (() => {
    return closeWindowsWorkspacePane(workspace, paneId);
  })() : (() => {
return updateWorkspacePane(workspace, paneId, (current) => {
    const index = current.tabs.findIndex((tab) => tab.id === tabId);
    const tabs = current.tabs.filter((tab) => tab.id !== tabId);
    const plan = WINDOWS_WORKSPACE_CLOSE_PLAN_CHIP.run(WINDOWS_WORKSPACE_PLAN_TABLE, {
      paneTabCount: current.tabs.length,
      closingActive: current.activeTabId === tabId,
      closingIndex: index,
      remainingCount: tabs.length,
    });
    const activeTabId = plan.nextActiveIndex >= 0 ? tabs[plan.nextActiveIndex]!.id : current.activeTabId;
    return { ...current, tabs, activeTabId };
  });
})();
}

export function closeWindowsWorkspaceTarget(
  workspace: WindowsWorkspaceState,
  target: WindowsTerminalTarget,
): WindowsWorkspaceState {
  const matchingTabs = workspace.panes.flatMap((pane) => pane.tabs
    .filter((tab) => tab.target
      && tab.target.bridgeHost === target.bridgeHost
      && tab.target.bridgePort === target.bridgePort
      && tab.target.sessionName === target.sessionName
      && (tab.target.authToken ?? '') === (target.authToken ?? ''))
    .map((tab) => ({ paneId: pane.id, tabId: tab.id })));
  return matchingTabs.reduce(
    (current, match) => closeWindowsWorkspaceTab(current, match.paneId, match.tabId),
    workspace,
  );
}

export function resizeWindowsWorkspaceSplit(workspace: WindowsWorkspaceState, splitNodeId: string, ratio: number): WindowsWorkspaceState {
  return projectWorkspace(resizeSplitTreeNode(workspace, splitNodeId, ratio), workspace.zoomedPaneId);
}

export function listWindowsWorkspaceRuntimeTabs(workspace: WindowsWorkspaceState) {
  return workspace.panes.flatMap((pane) => pane.tabs).filter((tab) => tab.target !== null);
}
