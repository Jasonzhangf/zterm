// @policy-table
/**
 * 平台无关的 terminal workspace 真源模型。
 *
 * 设计原则：
 * - pane 是第一等公民，tab 是 pane 的子级
 * - 每个 pane 维护自己的 tab 列表和 activeTabId
 * - workspace 维护 panes 列表和 activePaneId
 * - tab 的具体内容由平台侧通过泛型扩展
 */

export interface WorkspaceTab {
  id: string;
}

export interface WorkspacePane<TTab extends WorkspaceTab = WorkspaceTab> {
  id: string;
  size: number;
  tabs: TTab[];
  activeTabId: string;
}

export interface WorkspaceState<TTab extends WorkspaceTab = WorkspaceTab> {
  panes: WorkspacePane<TTab>[];
  activePaneId: string;
}

export const MAX_WORKSPACE_PANES = 4;
export const MIN_PANE_RATIO = 0.18;
export const DEFAULT_MAX_SPLIT_COUNT = 2;

export interface StaticPaneLayout {
  orientation: 'landscape' | 'portrait';
  baselineHeightPx: number;
  layoutSourceKey: string;
  maxSplitCount: number;
  paneRatios: number[];
}

export function generateWorkspaceId(prefix: string): string {
return (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') ? (() => {
    return `${prefix}-${crypto.randomUUID()}`;
  })() : (() => {
return `${prefix}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
})();
}

export function createWorkspacePane<TTab extends WorkspaceTab>(
  initialTab: TTab,
  size = 1,
): WorkspacePane<TTab> {
  return {
    id: generateWorkspaceId('pane'),
    size,
    tabs: [initialTab],
    activeTabId: initialTab.id,
  };
}

export function createDefaultWorkspaceState<TTab extends WorkspaceTab>(
  initialTab: TTab,
): WorkspaceState<TTab> {
  const pane = createWorkspacePane(initialTab, 1);
  return {
    panes: [pane],
    activePaneId: pane.id,
  };
}

export function cloneWorkspaceState<TTab extends WorkspaceTab>(
  state: WorkspaceState<TTab>,
): WorkspaceState<TTab> {
  return {
    activePaneId: state.activePaneId,
    panes: state.panes.map((pane) => ({
      ...pane,
      tabs: [...pane.tabs],
    })),
  };
}

export function normalizePaneSizes<TTab extends WorkspaceTab>(
  panes: WorkspacePane<TTab>[],
): WorkspacePane<TTab>[] {
  const safe = panes.map((pane) => ({
    ...pane,
    size: Number.isFinite(pane.size) && pane.size > 0 ? pane.size : 1,
  }));
  const total = safe.reduce((sum, pane) => sum + pane.size, 0) || safe.length || 1;
  return safe.map((pane) => ({ ...pane, size: pane.size / total }));
}

export function distributeEvenPaneSizes<TTab extends WorkspaceTab>(
  panes: WorkspacePane<TTab>[],
): WorkspacePane<TTab>[] {
return (panes.length === 0) ? (() => {
    return [];
  })() : (() => {
const size = 1 / panes.length;
return panes.map((pane) => ({
    ...pane,
    size,
  }));
})();
}

export function resolveActivePane<TTab extends WorkspaceTab>(
  workspace: WorkspaceState<TTab>,
): WorkspacePane<TTab> | null {
  return (
    workspace.panes.find((pane) => pane.id === workspace.activePaneId)
    ?? workspace.panes[0]
    ?? null
  );
}

export function resolveActiveTab<TTab extends WorkspaceTab>(
  workspace: WorkspaceState<TTab>,
): TTab | null {
const pane = resolveActivePane(workspace);
return (!pane) ? (() => {
    return null;
  })() : (() => {
return pane.tabs.find((tab) => tab.id === pane.activeTabId) ?? pane.tabs[0] ?? null;
})();
}

export function findPaneContainingTab<TTab extends WorkspaceTab>(
  workspace: WorkspaceState<TTab>,
  tabId: string,
): WorkspacePane<TTab> | null {
  return workspace.panes.find((pane) => pane.tabs.some((tab) => tab.id === tabId)) ?? null;
}

export function updateWorkspacePane<TTab extends WorkspaceTab>(
  current: WorkspaceState<TTab>,
  paneId: string,
  updater: (pane: WorkspacePane<TTab>) => WorkspacePane<TTab>,
): WorkspaceState<TTab> {
const index = current.panes.findIndex((pane) => pane.id === paneId);
return (index === -1) ? (() => {
    return current;
  })() : (() => {
const existingPane = current.panes[index]!;
const updatedPane = updater({ ...existingPane, tabs: [...existingPane.tabs] });
return (updatedPane === existingPane) ? (() => {
    return current;
  })() : (() => {
const panes = current.panes.slice();
panes[index] = updatedPane;
return {
    ...current,
    panes,
  };
})();
})();
}

export function addPaneToWorkspace<TTab extends WorkspaceTab>(
  current: WorkspaceState<TTab>,
  newPane: WorkspacePane<TTab>,
  options?: { maxPanes?: number },
): WorkspaceState<TTab> {
const maxPanes = options?.maxPanes ?? MAX_WORKSPACE_PANES;
return (current.panes.length >= maxPanes) ? (() => {
    return current;
  })() : (() => {
const index = Math.max(0, current.panes.findIndex((pane) => pane.id === current.activePaneId));
const panes = current.panes.slice();
panes.splice(index + 1, 0, newPane);
return {
    panes: normalizePaneSizes(panes),
    activePaneId: newPane.id,
  };
})();
}

export function removePaneFromWorkspace<TTab extends WorkspaceTab>(
  current: WorkspaceState<TTab>,
  paneId: string,
): WorkspaceState<TTab> {
return (current.panes.length <= 1) ? (() => {
    return current;
  })() : (() => {
const index = current.panes.findIndex((pane) => pane.id === paneId);
return (index === -1) ? (() => {
    return current;
  })() : (() => {
const panes = current.panes.slice();
panes.splice(index, 1);
const normalized = normalizePaneSizes(panes);
return {
    panes: normalized,
    activePaneId:
      current.activePaneId === paneId
        ? (normalized[Math.max(0, index - 1)]?.id || normalized[0]!.id)
        : current.activePaneId,
  };
})();
})();
}

export function setActivePane<TTab extends WorkspaceTab>(
  current: WorkspaceState<TTab>,
  paneId: string,
): WorkspaceState<TTab> {
return (current.activePaneId === paneId) ? (() => {
    return current;
  })() : (!current.panes.some((pane) => pane.id === paneId)) ? (() => {
    return current;
  })() : (() => {
return {
    ...current,
    activePaneId: paneId,
  };
})();
}

export function resizePaneRatio<TTab extends WorkspaceTab>(
  current: WorkspaceState<TTab>,
  sourcePaneId: string,
  targetPaneId: string,
  sourceRatio: number,
): WorkspaceState<TTab> {
return (sourcePaneId === targetPaneId) ? (() => {
    return current;
  })() : (() => {
const srcIndex = current.panes.findIndex((pane) => pane.id === sourcePaneId);
const tgtIndex = current.panes.findIndex((pane) => pane.id === targetPaneId);
return (srcIndex === -1 || tgtIndex === -1) ? (() => {
    return current;
  })() : (() => {
const sourcePane = current.panes[srcIndex]!;
const targetPane = current.panes[tgtIndex]!;
const safeRatio = Math.max(0.1, Math.min(0.9, sourceRatio));
const targetRatio = Math.max(0.1, sourcePane.size + targetPane.size - safeRatio);
const panes = current.panes.slice();
panes[srcIndex] = { ...sourcePane, size: safeRatio };
panes[tgtIndex] = { ...targetPane, size: targetRatio };
return {
    ...current,
    panes: normalizePaneSizes(panes),
  };
})();
})();
}

export function moveTabBetweenPanes<TTab extends WorkspaceTab>(
  current: WorkspaceState<TTab>,
  sourcePaneId: string,
  tabId: string,
  targetPaneId: string,
): WorkspaceState<TTab> {
return (sourcePaneId === targetPaneId) ? (() => {
    return current;
  })() : (() => {
const srcIndex = current.panes.findIndex((pane) => pane.id === sourcePaneId);
const tgtIndex = current.panes.findIndex((pane) => pane.id === targetPaneId);
return (srcIndex === -1 || tgtIndex === -1) ? (() => {
    return current;
  })() : (() => {
const sourcePane = current.panes[srcIndex]!;
const targetPane = current.panes[tgtIndex]!;
const tab = sourcePane.tabs.find((item) => item.id === tabId);
return (!tab) ? (() => {
    return current;
  })() : (() => {
const panes = current.panes.slice();
const nextSourceTabs = sourcePane.tabs.filter((item) => item.id !== tabId);
panes[srcIndex] = {
    ...sourcePane,
    tabs: nextSourceTabs,
    activeTabId:
      sourcePane.activeTabId === tabId
        ? (nextSourceTabs[0]?.id ?? '')
        : sourcePane.activeTabId,
  };
panes[tgtIndex] = {
    ...targetPane,
    tabs: [...targetPane.tabs, tab],
    activeTabId: tab.id,
  };
return {
    panes,
    activePaneId: targetPaneId,
  };
})();
})();
})();
}

export function resolveStaticPaneLayout(options: {
  viewportWidth: number;
  viewportHeight: number;
  minAspect?: number;
  hardCap?: number;
  paneCount?: number;
  previousLayout?: StaticPaneLayout | null;
}): StaticPaneLayout {
  const safeWidth = Math.max(0, Number.isFinite(options.viewportWidth) ? options.viewportWidth : 0);
  const safeHeight = Math.max(1, Number.isFinite(options.viewportHeight) ? options.viewportHeight : 1);
  const orientation = safeWidth >= safeHeight ? 'landscape' : 'portrait';
  const baselineHeightPx = options.previousLayout?.orientation === orientation
    ? options.previousLayout.baselineHeightPx
    : safeHeight;
  const maxSplitCount = resolveMaxSplitCount(
    safeWidth,
    baselineHeightPx,
    options.minAspect,
    options.hardCap,
  );
  const paneCount = Math.max(1, Math.min(options.paneCount ?? 1, maxSplitCount));
  const paneRatios = Array.from({ length: paneCount }, () => 1 / paneCount);
  return {
    orientation,
    baselineHeightPx,
    layoutSourceKey: `${orientation}:${Math.round(safeWidth)}:${baselineHeightPx}:${options.hardCap ?? MAX_WORKSPACE_PANES}:${paneCount}`,
    maxSplitCount,
    paneRatios,
  };
}

export function resolveMaxSplitCount(
  availableWidth: number,
  availableHeight: number,
  minAspect = 0.6,
  hardCap = MAX_WORKSPACE_PANES,
): number {
  const safeWidth = Math.max(0, Number.isFinite(availableWidth) ? availableWidth : 0);
  const safeHeight = Math.max(1, Number.isFinite(availableHeight) ? availableHeight : 1);
  const computed = Math.max(1, Math.floor(safeWidth / (safeHeight * minAspect)));
  const widenedComputed = computed >= 3 ? computed + 1 : computed;
  return Math.max(1, Math.min(hardCap, widenedComputed));
}
