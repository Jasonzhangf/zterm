import type { EditableHost, Host, SplitTreeNode } from '@zterm/shared';
import {
  activateAppTab,
  activateTab,
  closeWorkspacePane,
  createEmptyTab,
  createRemoteStreamTab,
  ensureAppTabs,
  moveTabToPane,
  resolveTabTarget,
  splitPaneInDirection,
  type MacPaneSplitDirection,
  type MacWorkbenchState,
  type MacWorkbenchTab,
} from '../workbench';

export type PaneDropZone = MacPaneSplitDirection | 'center';

export interface PaneLayoutRect {
  paneId: string;
  title: string;
  left: number;
  top: number;
  width: number;
  height: number;
  isMovedTarget?: boolean;
}

export const PANE_DOCK_CONFIG = {
  edgeThreshold: 0.34,
  previewBackground: 'rgba(59, 130, 246, 0.28)',
  previewBorder: '2px solid #3b82f6',
  previewTransition: 'all 140ms cubic-bezier(0.2, 0, 0, 1)',
} as const;

export function resolvePaneDropZone(
  rect: { left: number; top: number; width: number; height: number },
  clientX: number,
  clientY: number,
): PaneDropZone {
  if (rect.width <= 0 || rect.height <= 0) return 'center';
  const nx = (clientX - rect.left) / rect.width;
  const ny = (clientY - rect.top) / rect.height;
  const t = PANE_DOCK_CONFIG.edgeThreshold;
  if (nx < t) return 'left';
  if (nx > 1 - t) return 'right';
  if (ny < t) return 'up';
  if (ny > 1 - t) return 'down';
  return 'center';
}

export function resolvePaneDropPreviewStyle(zone: PaneDropZone): {
  left: string;
  top: string;
  width: string;
  height: string;
} {
  switch (zone) {
    case 'left':
      return { left: '0%', top: '0%', width: '50%', height: '100%' };
    case 'right':
      return { left: '50%', top: '0%', width: '50%', height: '100%' };
    case 'up':
      return { left: '0%', top: '0%', width: '100%', height: '50%' };
    case 'down':
      return { left: '0%', top: '50%', width: '100%', height: '50%' };
    case 'center':
    default:
      return { left: '0%', top: '0%', width: '100%', height: '100%' };
  }
}

export function applyPaneDockDrop(
  state: MacWorkbenchState,
  sourcePaneId: string,
  sourceTabId: string,
  targetPaneId: string,
  zone: PaneDropZone,
): MacWorkbenchState {
  const sourcePane = state.workspace.panes.find((p) => p.id === sourcePaneId);
  const tab = sourcePane?.tabs.find((t) => t.id === sourceTabId);
  if (!sourcePane || !tab) return state;
  if (sourcePaneId === targetPaneId && zone === 'center') return state;
  if (sourcePaneId === targetPaneId && sourcePane.tabs.length <= 1) return state;

  if (zone === 'center') {
    if (tab.kind === 'empty') {
      // Swapping/merging an empty panel into center is a no-op unless there are multiple panes;
      // close the empty source pane and focus target pane.
      if (state.workspace.panes.length > 1 && sourcePane.tabs.length === 1) {
        const closed = closeWorkspacePane(state, sourcePaneId);
        return {
          ...closed,
          workspace: { ...closed.workspace, activePaneId: targetPaneId },
        };
      }
      return state;
    }
    const moved = moveTabToPane(state, sourcePaneId, sourceTabId, targetPaneId);
    const updatedSource = moved.workspace.panes.find((p) => p.id === sourcePaneId);
    if (updatedSource && updatedSource.tabs.length === 1 && updatedSource.tabs[0]?.kind === 'empty' && moved.workspace.panes.length > 1) {
      return closeWorkspacePane(moved, sourcePaneId);
    }
    return moved;
  }

  let next = state;
  const remaining = sourcePane.tabs.filter((t) => t.id !== sourceTabId);
  if (remaining.length === 0 && sourcePaneId !== targetPaneId && next.workspace.panes.length > 1) {
    next = closeWorkspacePane(next, sourcePaneId);
  } else {
    const fallbackTab = remaining[0] ?? createEmptyTab();
    next = {
      ...next,
      workspace: {
        ...next.workspace,
        panes: next.workspace.panes.map((p) =>
          p.id === sourcePaneId
            ? { ...p, tabs: remaining.length > 0 ? remaining : [fallbackTab], activeTabId: fallbackTab.id }
            : p,
        ),
      },
    };
  }
  return splitPaneInDirection(next, targetPaneId, zone, tab, { allowExceedMaxPanes: true });
}

export function computePaneLayoutRects(
  state: MacWorkbenchState,
  movedTabId?: string,
): PaneLayoutRect[] {
  const paneMap = new Map(state.workspace.panes.map((p) => [p.id, p]));
  const resolveTitle = (paneId: string): string => {
    const pane = paneMap.get(paneId);
    const active = pane?.tabs.find((t) => t.id === pane.activeTabId) ?? pane?.tabs[0];
    return active?.remoteStreamSlot?.title || active?.title || 'Panel';
  };
  const hasMovedTab = (paneId: string): boolean => {
    if (!movedTabId) return false;
    const pane = paneMap.get(paneId);
    return Boolean(pane?.tabs.some((t) => t.id === movedTabId));
  };

  const results: PaneLayoutRect[] = [];
  const walk = (
    node: SplitTreeNode<MacWorkbenchTab>,
    left: number,
    top: number,
    width: number,
    height: number,
  ) => {
    if (node.type === 'leaf') {
      results.push({
        paneId: node.pane.id,
        title: resolveTitle(node.pane.id),
        left,
        top,
        width,
        height,
        isMovedTarget: hasMovedTab(node.pane.id),
      });
      return;
    }
    const ratio = Math.max(0.1, Math.min(0.9, node.ratio));
    if (node.direction === 'row') {
      const w1 = width * ratio;
      walk(node.first, left, top, w1, height);
      walk(node.second, left + w1, top, width - w1, height);
    } else {
      const h1 = height * ratio;
      walk(node.first, left, top, width, h1);
      walk(node.second, left, top + h1, width, height - h1);
    }
  };

  if (state.paneTreeRoot) {
    walk(state.paneTreeRoot, 0, 0, 1, 1);
    return results;
  }

  const panes = state.workspace.panes;
  const totalSize = panes.reduce((sum, p) => sum + (p.size > 0 ? p.size : 1), 0) || 1;
  let cursorX = 0;
  for (const pane of panes) {
    const w = (pane.size > 0 ? pane.size : 1) / totalSize;
    results.push({
      paneId: pane.id,
      title: resolveTitle(pane.id),
      left: cursorX,
      top: 0,
      width: w,
      height: 1,
      isMovedTarget: hasMovedTab(pane.id),
    });
    cursorX += w;
  }
  return results;
}

export function previewPaneDockLayout(
  state: MacWorkbenchState,
  sourcePaneId: string,
  sourceTabId: string,
  targetPaneId: string,
  zone: PaneDropZone,
): PaneLayoutRect[] | null {
  const next = applyPaneDockDrop(state, sourcePaneId, sourceTabId, targetPaneId, zone);
  if (next === state) return null;
  return computePaneLayoutRects(next, sourceTabId);
}

export function promoteTabToAppTab(
  state: MacWorkbenchState,
  sourcePaneId: string,
  sourceTabId: string,
): MacWorkbenchState {
  const sourcePane = state.workspace.panes.find((p) => p.id === sourcePaneId);
  const tab = sourcePane?.tabs.find((t) => t.id === sourceTabId);
  if (!sourcePane || !tab || tab.kind === 'empty') return state;

  let cleaned = state;
  const remaining = sourcePane.tabs.filter((t) => t.id !== sourceTabId);
  if (remaining.length === 0 && cleaned.workspace.panes.length > 1) {
    cleaned = closeWorkspacePane(cleaned, sourcePaneId);
  } else {
    const fallbackTab = remaining[0] ?? createEmptyTab();
    cleaned = {
      ...cleaned,
      workspace: {
        ...cleaned.workspace,
        panes: cleaned.workspace.panes.map((p) =>
          p.id === sourcePaneId
            ? { ...p, tabs: remaining.length > 0 ? remaining : [fallbackTab], activeTabId: fallbackTab.id }
            : p,
        ),
      },
    };
  }

  const { appTabs } = ensureAppTabs(cleaned);
  const newPaneId = `pane-promoted-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const newAppTabId = `app-tab-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const standaloneWorkspace = {
    panes: [{ id: newPaneId, size: 1, tabs: [tab], activeTabId: tab.id }],
    activePaneId: newPaneId,
    activeTabId: tab.id,
  };
  const newAppTab = {
    id: newAppTabId,
    title: tab.title || 'Panel',
    customTitle: true,
    workspace: standaloneWorkspace,
  };
  return {
    ...cleaned,
    workspace: standaloneWorkspace,
    paneTreeRoot: undefined,
    appTabs: [...appTabs, newAppTab],
    activeAppTabId: newAppTabId,
  };
}

export function openRemoteStreamAsAppTab(
  state: MacWorkbenchState,
  target: EditableHost,
  hosts: Host[],
  persistedHostId?: string,
): MacWorkbenchState {
  const { appTabs } = ensureAppTabs(state);
  const matchesTarget = (t: MacWorkbenchTab) => {
    if (t.kind !== 'remote-stream') return false;
    if (persistedHostId && t.persistedHostId === persistedHostId) return true;
    const tt = resolveTabTarget(t, hosts);
    return tt?.bridgeHost === target.bridgeHost && tt?.bridgePort === target.bridgePort;
  };

  for (const appTab of appTabs) {
    const existing = appTab.workspace.panes.flatMap((p) => p.tabs).find(matchesTarget);
    if (existing) {
      const switched = activateAppTab(state, appTab.id);
      return activateTab(switched, existing.id);
    }
  }

  const streamTab = createRemoteStreamTab(target, persistedHostId);
  const newPaneId = `pane-stream-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const newAppTabId = `app-tab-stream-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const streamWorkspace = {
    panes: [{ id: newPaneId, size: 1, tabs: [streamTab], activeTabId: streamTab.id }],
    activePaneId: newPaneId,
    activeTabId: streamTab.id,
  };
  const newAppTab = {
    id: newAppTabId,
    title: `🖥 ${target.name || target.bridgeHost}`,
    customTitle: true,
    workspace: streamWorkspace,
  };
  return {
    ...state,
    workspace: streamWorkspace,
    paneTreeRoot: undefined,
    appTabs: [...appTabs, newAppTab],
    activeAppTabId: newAppTabId,
  };
}

/**
 * Opens (or activates) a dedicated top-level App Tab for either:
 * - Fullscreen Desktop (`mode: 'desktop'`)
 * - Fullscreen Single-App 16:9 (`mode: 'fullscreen-app'`, scoped by `targetId`)
 * Switching App Tabs isolates encoders so Desktop, Multi-App, and Fullscreen App never contend.
 */
export function openDedicatedRemoteStreamTab(
  state: MacWorkbenchState,
  target: EditableHost,
  hosts: Host[],
  options: {
    persistedHostId?: string;
    mode: 'desktop' | 'fullscreen-app';
    targetId?: string;
    appTitle?: string;
  },
): MacWorkbenchState {
  const { appTabs } = ensureAppTabs(state);
  const matches = (t: MacWorkbenchTab) => {
    if (t.kind !== 'remote-stream') return false;
    if (t.remoteStreamMode !== options.mode) return false;
    if (options.mode === 'fullscreen-app' && t.remoteStreamTargetId !== options.targetId) return false;
    if (options.persistedHostId && t.persistedHostId === options.persistedHostId) return true;
    const tt = resolveTabTarget(t, hosts);
    return tt?.bridgeHost === target.bridgeHost && tt?.bridgePort === target.bridgePort;
  };

  for (const appTab of appTabs) {
    const existing = appTab.workspace.panes.flatMap((p) => p.tabs).find(matches);
    if (existing) {
      const switched = activateAppTab(state, appTab.id);
      return activateTab(switched, existing.id);
    }
  }

  const hostLabel = target.name || target.bridgeHost;
  const tabTitle = options.mode === 'desktop'
    ? `🖥 ${hostLabel} · 全屏桌面`
    : `🗖 ${options.appTitle || 'App'} (16:9)`;
  const baseTab = createRemoteStreamTab(target, options.persistedHostId);
  const streamTab: MacWorkbenchTab = {
    ...baseTab,
    title: tabTitle,
    remoteStreamMode: options.mode,
    ...(options.targetId ? { remoteStreamTargetId: options.targetId } : {}),
  };
  const newPaneId = `pane-stream-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const newAppTabId = `app-tab-stream-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const streamWorkspace = {
    panes: [{ id: newPaneId, size: 1, tabs: [streamTab], activeTabId: streamTab.id }],
    activePaneId: newPaneId,
    activeTabId: streamTab.id,
  };
  const newAppTab = {
    id: newAppTabId,
    title: tabTitle,
    customTitle: true,
    workspace: streamWorkspace,
  };
  return {
    ...state,
    workspace: streamWorkspace,
    paneTreeRoot: undefined,
    appTabs: [...appTabs, newAppTab],
    activeAppTabId: newAppTabId,
  };
}
