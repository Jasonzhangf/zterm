// @policy-table
import { evalNetworkWasm, type EditableHost, type Host, type SplitTreeNode } from '@zterm/shared';
import { resolveMacRemoteStreamSourceKind } from '../../operators/mac-source-policy';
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

export interface PaneDropPreviewStyle {
  left: string;
  top: string;
  width: string;
  height: string;
}

export const PANE_DOCK_CONFIG = {
  edgeThreshold: 0.34,
  previewBackground: 'rgba(59, 130, 246, 0.28)',
  previewBorder: '2px solid #3b82f6',
  previewTransition: 'all 140ms cubic-bezier(0.2, 0, 0, 1)',
} as const;

export const PANE_DROP_ZONE_PREVIEW_STYLE_TABLE: Readonly<
  Record<PaneDropZone, Readonly<PaneDropPreviewStyle>>
> = Object.freeze({
  left: { left: '0%', top: '0%', width: '50%', height: '100%' },
  right: { left: '50%', top: '0%', width: '50%', height: '100%' },
  up: { left: '0%', top: '0%', width: '100%', height: '50%' },
  down: { left: '0%', top: '50%', width: '100%', height: '50%' },
  center: { left: '0%', top: '0%', width: '100%', height: '100%' },
});

export function resolvePaneDropZone(
  rect: { left: number; top: number; width: number; height: number },
  clientX: number,
  clientY: number,
): PaneDropZone {
  return evalNetworkWasm<{
    input: {
      rect: { left: number; top: number; width: number; height: number };
      clientX: number;
      clientY: number;
      edgeThreshold: number;
    };
  }, PaneDropZone>('mac_mac_pane_drop_zone', {
    input: { rect, clientX, clientY, edgeThreshold: PANE_DOCK_CONFIG.edgeThreshold },
  });
}

export function resolvePaneDropPreviewStyle(zone: PaneDropZone): PaneDropPreviewStyle {
  return evalNetworkWasm<{
    input: { zone: PaneDropZone; table: typeof PANE_DROP_ZONE_PREVIEW_STYLE_TABLE };
  }, PaneDropPreviewStyle>('mac_mac_pane_drop_preview_style', {
    input: { zone, table: PANE_DROP_ZONE_PREVIEW_STYLE_TABLE },
  });
}

function detachTabFromSourcePane(
  state: MacWorkbenchState,
  sourcePaneId: string,
  sourceTabId: string,
  allowCloseEmptyPane: boolean,
): MacWorkbenchState {
const sourcePane = state.workspace.panes.find((p) => p.id === sourcePaneId);
return (!sourcePane) ? (() => { return state; })() : (() => {
const remaining = sourcePane.tabs.filter((t) => t.id !== sourceTabId);
return (remaining.length === 0 && allowCloseEmptyPane && state.workspace.panes.length > 1) ? (() => {
    return closeWorkspacePane(state, sourcePaneId);
  })() : (() => {
const fallbackTab = remaining[0] ?? createEmptyTab();
return {
    ...state,
    workspace: {
      ...state.workspace,
      panes: state.workspace.panes.map((p) =>
        p.id === sourcePaneId
          ? { ...p, tabs: remaining.length > 0 ? remaining : [fallbackTab], activeTabId: fallbackTab.id }
          : p,
      ),
    },
  };
})();
})();
}

function appendStandaloneAppTab(
  state: MacWorkbenchState,
  tab: MacWorkbenchTab,
  title: string,
  panePrefix: string,
  appTabPrefix: string,
): MacWorkbenchState {
  const { appTabs } = ensureAppTabs(state);
  const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const newPaneId = `${panePrefix}-${stamp}`;
  const newAppTabId = `${appTabPrefix}-${stamp}`;
  const standaloneWorkspace = {
    panes: [{ id: newPaneId, size: 1, tabs: [tab], activeTabId: tab.id }],
    activePaneId: newPaneId,
    activeTabId: tab.id,
  };
  return {
    ...state,
    workspace: standaloneWorkspace,
    paneTreeRoot: undefined,
    appTabs: [
      ...appTabs,
      {
        id: newAppTabId,
        title,
        customTitle: true,
        workspace: standaloneWorkspace,
      },
    ],
    activeAppTabId: newAppTabId,
  };
}

function activateExistingMatchingAppTab(
  state: MacWorkbenchState,
  predicate: (tab: MacWorkbenchTab) => boolean,
): MacWorkbenchState | null {
  const { appTabs } = ensureAppTabs(state);
  for (const appTab of appTabs) {
    const existing = appTab.workspace.panes.flatMap((p) => p.tabs).find(predicate);
    for (let __policyOnce1 = (existing) ? 1 : 0; __policyOnce1-- > 0;) {
      return activateTab(activateAppTab(state, appTab.id), existing!.id);
    }
  }
  return null;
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
return (!sourcePane || !tab) ? (() => { return state; })() : (sourcePaneId === targetPaneId && zone === 'center') ? (() => { return state; })() : (sourcePaneId === targetPaneId && sourcePane.tabs.length <= 1) ? (() => { return state; })() : (zone === 'center') ? (() => {
return (tab.kind === 'empty') ? (() => {
return (state.workspace.panes.length > 1 && sourcePane.tabs.length === 1) ? (() => {
        const closed = closeWorkspacePane(state, sourcePaneId);
        return {
          ...closed,
          workspace: { ...closed.workspace, activePaneId: targetPaneId },
        };
      })() : (() => {
return state;
})();
})() : (() => {
const moved = moveTabToPane(state, sourcePaneId, sourceTabId, targetPaneId);
const updatedSource = moved.workspace.panes.find((p) => p.id === sourcePaneId);
return (updatedSource
      && updatedSource.tabs.length === 1
      && updatedSource.tabs[0]?.kind === 'empty'
      && moved.workspace.panes.length > 1) ? (() => {
      return closeWorkspacePane(moved, sourcePaneId);
    })() : (() => {
return moved;
})();
})();
})() : (() => {
const next = detachTabFromSourcePane(state, sourcePaneId, sourceTabId, sourcePaneId !== targetPaneId);
return splitPaneInDirection(next, targetPaneId, zone, tab, { allowExceedMaxPanes: true });
})();
}

export function computePaneLayoutRects(
  state: MacWorkbenchState,
  movedTabId?: string,
): PaneLayoutRect[] {
  return evalNetworkWasm<{
    input: { state: { paneTreeRoot: SplitTreeNode<MacWorkbenchTab> | undefined; workspace: { panes: readonly { id: string; size: number; activeTabId: string; tabs: readonly { id: string; title: string; remoteStreamSlot?: { title?: string } }[] }[] } }; movedTabId: string | undefined };
  }, PaneLayoutRect[]>('mac_mac_pane_layout_rects', {
    input: {
      movedTabId,
      state: {
        paneTreeRoot: state.paneTreeRoot,
        workspace: {
          panes: state.workspace.panes.map((pane) => ({
            id: pane.id,
            size: pane.size,
            activeTabId: pane.activeTabId,
            tabs: pane.tabs.map((tab) => ({
              id: tab.id,
              title: tab.title,
              ...(tab.remoteStreamSlot ? { remoteStreamSlot: { title: tab.remoteStreamSlot.title } } : {}),
            })),
          })),
        },
      },
    },
  });
}

export function previewPaneDockLayout(
  state: MacWorkbenchState,
  sourcePaneId: string,
  sourceTabId: string,
  targetPaneId: string,
  zone: PaneDropZone,
): PaneLayoutRect[] | null {
const next = applyPaneDockDrop(state, sourcePaneId, sourceTabId, targetPaneId, zone);
return (next === state) ? (() => { return null; })() : (() => {
return computePaneLayoutRects(next, sourceTabId);
})();
}

export function promoteTabToAppTab(
  state: MacWorkbenchState,
  sourcePaneId: string,
  sourceTabId: string,
): MacWorkbenchState {
const sourcePane = state.workspace.panes.find((p) => p.id === sourcePaneId);
const tab = sourcePane?.tabs.find((t) => t.id === sourceTabId);
return (!sourcePane || !tab || tab.kind === 'empty') ? (() => { return state; })() : (() => {
const cleaned = detachTabFromSourcePane(state, sourcePaneId, sourceTabId, true);
return appendStandaloneAppTab(cleaned, tab, tab.title || 'Panel', 'pane-promoted', 'app-tab');
})();
}

export function openRemoteStreamAsAppTab(
  state: MacWorkbenchState,
  target: EditableHost,
  hosts: Host[],
  persistedHostId?: string,
): MacWorkbenchState {
const existingState = activateExistingMatchingAppTab(state, (t) => {
return (t.kind !== 'remote-stream') ? (() => { return false; })() : (resolveMacRemoteStreamSourceKind(t) !== 'fullscreen') ? (() => { return false; })() : (persistedHostId && t.persistedHostId === persistedHostId) ? (() => { return true; })() : (() => {
const tt = resolveTabTarget(t, hosts);
return tt?.bridgeHost === target.bridgeHost && tt?.bridgePort === target.bridgePort;
})();
});
return (existingState) ? (() => { return existingState; })() : (() => {
const streamTab = createRemoteStreamTab(target, persistedHostId, { sourceKind: 'fullscreen' });
return appendStandaloneAppTab(
    state,
    streamTab,
    `🖥 ${target.name || target.bridgeHost}`,
    'pane-stream',
    'app-tab-stream',
  );
})();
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
const existingState = activateExistingMatchingAppTab(state, (t) => {
return (t.kind !== 'remote-stream') ? (() => { return false; })() : (t.remoteStreamMode !== options.mode) ? (() => { return false; })() : (options.mode === 'fullscreen-app' && t.remoteStreamTargetId !== options.targetId) ? (() => { return false; })() : (options.persistedHostId && t.persistedHostId === options.persistedHostId) ? (() => { return true; })() : (() => {
const tt = resolveTabTarget(t, hosts);
return tt?.bridgeHost === target.bridgeHost && tt?.bridgePort === target.bridgePort;
})();
});
return (existingState) ? (() => { return existingState; })() : (() => {
const hostLabel = target.name || target.bridgeHost;
const sourceKind = options.mode === 'desktop' ? 'fullscreen' : 'standalone';
const tabTitle = options.mode === 'desktop'
    ? `🖥 ${hostLabel} · 全屏桌面`
    : `🗖 ${options.appTitle || 'App'} (16:9)`;
const streamTab: MacWorkbenchTab = {
    ...createRemoteStreamTab(target, options.persistedHostId, {
      sourceKind,
      targetId: options.targetId,
      appTitle: options.appTitle,
    }),
    title: tabTitle,
    ...(options.appTitle?.trim() ? { remoteStreamAppName: options.appTitle.trim() } : {}),
    remoteStreamMode: options.mode,
    remoteStreamSourceKind: sourceKind,
    remoteStreamIsolation: 'standalone',
    ...(options.targetId ? { remoteStreamTargetId: options.targetId } : {}),
  };
return appendStandaloneAppTab(state, streamTab, tabTitle, 'pane-stream', 'app-tab-stream');
})();
}
