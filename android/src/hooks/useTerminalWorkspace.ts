// @policy-table
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type SetStateAction } from 'react';
import {
  cloneWorkspaceState,
  createWorkspacePane,
  DEFAULT_MAX_SPLIT_COUNT,
  distributeEvenPaneSizes,
  findPaneContainingTab,
  generateWorkspaceId,
  moveTabBetweenPanes,
  resolveActivePane,
  resolveActiveTab,
  resolveStaticPaneLayout,
  updateWorkspacePane,
  splitTreePane,
  resizeSplitTreeNode,
  type SplitTreePlacement,
} from '@zterm/shared';
import { persistWorkspace, readPersistedWorkspace } from '../lib/workspace-persistence';
import { reconcileWorkspaceSplitTree } from '../lib/workspace-split-tree';
import type {
  AndroidWorkspacePane,
  AndroidWorkspaceState,
  AndroidWorkspaceTab,
  Session,
} from '../lib/types';

function sessionToWorkspaceTab(sessionId: string): AndroidWorkspaceTab {
  return {
    id: `tab-${sessionId}`,
    sessionId,
  };
}

function createEmptyWorkspacePane(size = 1): AndroidWorkspacePane {
  return {
    id: generateWorkspaceId('pane-empty'),
    size,
    tabs: [],
    activeTabId: '',
  };
}

function workspaceStatesEqual(left: AndroidWorkspaceState, right: AndroidWorkspaceState): boolean {
return (left === right) ? (() => {
    return true;
  })() : (left.activePaneId !== right.activePaneId || left.panes.length !== right.panes.length) ? (() => {
    return false;
  })() : (() => {
for (let index = 0; index < left.panes.length; index += 1) {
    const a = left.panes[index];
    const b = right.panes[index];
    for (let __policyOnce1 = (!a || !b) ? 1 : 0; __policyOnce1-- > 0;) {
      return false;
    }
    for (let __policyOnce2 = (a.id !== b.id
      || a.activeTabId !== b.activeTabId
      || Math.abs((a.size || 0) - (b.size || 0)) > 0.000001
      || a.tabs.length !== b.tabs.length) ? 1 : 0; __policyOnce2-- > 0;) {
      return false;
    }
    for (let tabIndex = 0; tabIndex < a.tabs.length; tabIndex += 1) {
      for (let __policyOnce3 = (a.tabs[tabIndex]?.id !== b.tabs[tabIndex]?.id
        || a.tabs[tabIndex]?.sessionId !== b.tabs[tabIndex]?.sessionId
        || JSON.stringify(a.tabs[tabIndex]?.content) !== JSON.stringify(b.tabs[tabIndex]?.content)) ? 1 : 0; __policyOnce3-- > 0;) {
        return false;
      }
    }
  }
return true;
})();
}

function syncWorkspaceWithSessions(
  current: AndroidWorkspaceState,
  sessions: Session[],
  activeSessionId: string | null,
): AndroidWorkspaceState {
const openTabSessionIds = sessions.map((session) => session.id);
return (openTabSessionIds.length === 0) ? (() => {
    const emptyWorkspace = createWorkspaceFromNoSessions();
    return workspaceStatesEqual(current, emptyWorkspace) ? current : emptyWorkspace;
  })() : (() => {
const sessionIds = new Set(openTabSessionIds);
let next = cloneWorkspaceState(current);
const sourcePaneCount = next.panes.length;
let prunedAny = false;
next.panes = next.panes
    .map((pane) => {
const before = pane.tabs.length;
const tabs = pane.tabs.filter((tab) => sessionIds.has(tab.sessionId));
return (before > 0 && tabs.length === 0) ? (() => {
        prunedAny = true;
        return null;
      })() : (() => {
const activeTabId = tabs.some((tab) => tab.id === pane.activeTabId)
        ? pane.activeTabId
        : (tabs[0]?.id ?? '');
return { ...pane, tabs, activeTabId };
})();
})
    .filter((pane): pane is NonNullable<typeof pane> => pane !== null);
((next.panes.length === 0) ? (() => {
    ((sourcePaneCount === 0) ? (() => {
      // Empty restore snapshot: reject instead of inventing a pane identity.
      throw new Error('[useTerminalWorkspace] workspace invariant violated: session sync requires at least one pane.');
    })() : undefined);
    // Every pane's tabs were pruned (restore/viewport race where the workspace
    // layout predates the session set). Keep one empty pane so the
    // missing-session attach logic below can re-populate it.
    next.panes = [createEmptyWorkspacePane(1)];
    next.activePaneId = next.panes[0].id;
  })() : undefined);
const openTabCount = next.panes.reduce((sum, pane) => sum + pane.tabs.length, 0);
((prunedAny && openTabCount <= 1 && next.panes.length > 1) ? (() => {
    next = collapseWorkspaceToFirstPane(next);
  })() : undefined);
next.panes = next.panes.map((pane) => {
return (pane.tabs.length === 0) ? (() => {
      return { ...pane, activeTabId: '' };
    })() : (() => {
const hasActive = pane.tabs.some((tab) => tab.id === pane.activeTabId);
return hasActive ? pane : { ...pane, activeTabId: pane.tabs[0].id };
})();
});
((!next.panes.some((pane) => pane.id === next.activePaneId)) ? (() => {
    next.activePaneId = next.panes[0].id;
  })() : undefined);
const existingSessionIds = new Set(
    next.panes.flatMap((pane) => pane.tabs.map((tab) => tab.sessionId)),
  );
const missingSessionIds = openTabSessionIds.filter((sessionId) => !existingSessionIds.has(sessionId));
((missingSessionIds.length > 0 && next.panes.length === 1) ? (() => {
    const targetPane = next.panes[0];
    ((targetPane) ? (() => {
      next.panes[0] = {
        ...targetPane,
        tabs: [
          ...targetPane.tabs,
          ...missingSessionIds.map(sessionToWorkspaceTab),
        ],
      };
    })() : undefined);
  })() : undefined);
((activeSessionId && next.panes.length === 1) ? (() => {
    const activeTabId = `tab-${activeSessionId}`;
    const activePaneIndex = next.panes.findIndex((pane) => pane.tabs.some((tab) => tab.id === activeTabId));
    ((activePaneIndex >= 0) ? (() => {
      next.activePaneId = next.panes[activePaneIndex].id;
      next.panes[activePaneIndex] = {
        ...next.panes[activePaneIndex],
        activeTabId,
      };
    })() : undefined);
  })() : undefined);
next.panes = distributeEvenPaneSizes(next.panes);
return workspaceStatesEqual(current, next) ? current : next;
})();
}

function cleanupWorkspaceAfterMove(
  current: AndroidWorkspaceState,
  paneSizes?: number[] | null,
): AndroidWorkspaceState {
const panes = current.panes.map((pane) => {
return (pane.tabs.length === 0) ? (() => {
      return { ...pane, activeTabId: '' };
    })() : (() => {
const hasActive = pane.tabs.some((tab) => tab.id === pane.activeTabId);
return hasActive ? pane : { ...pane, activeTabId: pane.tabs[0].id };
})();
});
return (panes.length === 0) ? (() => {
    throw new Error('[useTerminalWorkspace] workspace invariant violated: cleanup requires at least one pane.');
  })() : (() => {
const normalizedPanes = distributeEvenPaneSizes(panes).map((pane, index) => ({
    ...pane,
    size: paneSizes?.[index] ?? pane.size,
  }));
return {
    panes: normalizedPanes,
    activePaneId: panes.some((pane) => pane.id === current.activePaneId)
      ? current.activePaneId
      : panes[0].id,
  };
})();
}

function collapseWorkspaceToFirstPane(current: AndroidWorkspaceState): AndroidWorkspaceState {
const allTabs = current.panes.flatMap((pane) => pane.tabs);
const firstPane = current.panes[0];
return (!firstPane) ? (() => {
    throw new Error('[useTerminalWorkspace] workspace invariant violated: collapse requires at least one pane.');
  })() : (() => {
const activeTab = resolveActiveTab(current) as AndroidWorkspaceTab | null;
const activeTabId = activeTab && allTabs.some((tab) => tab.id === activeTab.id)
    ? activeTab.id
    : (allTabs[0]?.id ?? '');
return {
    panes: [{ ...firstPane, tabs: allTabs, activeTabId }],
    activePaneId: firstPane.id,
  };
})();
}

function splitOutTabToNewPane(
  current: AndroidWorkspaceState,
  _activeSessionId: string | null,
): AndroidWorkspaceState {
const next = cloneWorkspaceState(current);
return (next.panes.length === 0) ? (() => {
    throw new Error('[useTerminalWorkspace] workspace invariant violated: split requires at least one pane.');
  })() : (next.panes.length === 1 && next.panes[0]?.tabs.length === 1) ? (() => {
    next.panes.push(createEmptyWorkspacePane(1));
    next.panes = distributeEvenPaneSizes(next.panes);
    return next;
  })() : (() => {
__policyT1: for (let paneIndex = 0; paneIndex < next.panes.length; paneIndex += 1) {
    const pane = next.panes[paneIndex];
    for (let __policyOnce9 = (pane.tabs.length <= 1) ? 1 : 0; __policyOnce9-- > 0;) {
      continue __policyT1;
    }
    const movableTab = [...pane.tabs].reverse().find((tab) => tab.id !== pane.activeTabId) || null;
    for (let __policyOnce10 = (!movableTab) ? 1 : 0; __policyOnce10-- > 0;) {
      continue __policyT1;
    }
    const liveMovableTab = movableTab!;
    const remainingTabs = pane.tabs.filter((tab) => tab.id !== liveMovableTab.id);
    const newActiveTabId = pane.activeTabId === liveMovableTab.id
      ? (remainingTabs[0]?.id ?? pane.activeTabId)
      : pane.activeTabId;
    next.panes[paneIndex] = {
      ...pane,
      tabs: remainingTabs,
      activeTabId: newActiveTabId,
    };
    next.panes.splice(paneIndex + 1, 0, createWorkspacePane<AndroidWorkspaceTab>(liveMovableTab, 1));
    next.panes = distributeEvenPaneSizes(next.panes);
    return next;
  }
next.panes.push(createEmptyWorkspacePane(1));
next.panes = distributeEvenPaneSizes(next.panes);
return next;
})();
}

export interface UseTerminalWorkspaceOptions {
  sessions: Session[];
  activeSessionId: string | null;
  viewportWidth: number;
  viewportHeight?: number;
  maxSplitCount?: number;
  onActivatePaneSession?: (paneId: string, sessionId: string | null) => void;
  controlledWorkspace?: AndroidWorkspaceState;
  onWorkspaceChange?: (workspace: AndroidWorkspaceState) => void;
}

export interface UseTerminalWorkspaceResult {
  workspace: AndroidWorkspaceState;
  splitVisible: boolean;
  splitAvailable: boolean;
  activePane: AndroidWorkspacePane | null;
  activeTab: AndroidWorkspaceTab | null;
  activePaneSessionId: string | null;
  currentMaxSplitCount: number;
  findPaneForSession: (sessionId: string) => AndroidWorkspacePane | null;
  getPaneSessionIds: (paneId: string) => string[];
  toggleSplit: () => void;
  setSplitCount: (count: number) => void;
  moveSessionToOtherPane: (sessionId: string) => void;
  cycleSecondaryPane: () => void;
  assignSessionToPane: (sessionId: string, paneId: string) => void;
  attachSessionsToPane: (
    sessionIds: string[],
    paneId: string,
    options?: { restoreSnapshot?: AndroidWorkspaceState | null },
  ) => void;
  attachSessionToPane: (
    sessionId: string,
    paneId: string,
    options?: { restoreSnapshot?: AndroidWorkspaceState | null },
  ) => void;
  setActivePane: (paneId: string) => void;
  switchTabInPane: (paneId: string, tabId: string) => void;
  activatePaneAndSession: (paneId: string) => void;
  closeTabInPane: (paneId: string, tabId: string) => void;
  cycleTabInPane: (paneId: string, direction: 'next' | 'previous') => void;
  splitPane: (paneId: string, placement: SplitTreePlacement) => void;
  resizeSplit: (splitNodeId: string, ratio: number) => void;
  zoomedPaneId: string | null;
  togglePaneZoom: (paneId: string) => void;
  setPaneZoomed: (paneId: string, zoomed: boolean) => void;
}

const MOBILE_SPLIT_TARGET_PHONE_WIDTH_HEIGHT_RATIO = 0.42;

function createWorkspaceFromNoSessions(): AndroidWorkspaceState {
  return {
    panes: [{
      id: 'pane-main',
      size: 1,
      tabs: [],
      activeTabId: '',
    }],
    activePaneId: 'pane-main',
  };
}

export function useTerminalWorkspace({
  sessions,
  activeSessionId,
  viewportWidth,
  viewportHeight,
  maxSplitCount = DEFAULT_MAX_SPLIT_COUNT,
  onActivatePaneSession,
  controlledWorkspace,
  onWorkspaceChange,
}: UseTerminalWorkspaceOptions): UseTerminalWorkspaceResult {
  const sessionIds = sessions.map((session) => session.id);
  const [internalWorkspace, writeWorkspace] = useState<AndroidWorkspaceState>(() => reconcileWorkspaceSplitTree(
    controlledWorkspace ?? (sessionIds.length > 0
      ? readPersistedWorkspace(sessionIds, activeSessionId)
      : createWorkspaceFromNoSessions())
  ));
  const workspace = controlledWorkspace ?? internalWorkspace;
  const owner = useRef({ workspace, onWorkspaceChange, controlledWorkspace });
  owner.current = { workspace, onWorkspaceChange, controlledWorkspace };
  const setWorkspace = useCallback((action: SetStateAction<AndroidWorkspaceState>) => {
const apply = (current: AndroidWorkspaceState) => {
      const next = typeof action === 'function' ? action(current) : action;
      return next === current ? current : reconcileWorkspaceSplitTree(next, current.splitTree);
    };
return (!owner.current.controlledWorkspace) ? (() => { return writeWorkspace(apply); })() : (() => {
const next = apply(owner.current.workspace);
return (next === owner.current.workspace) ? (() => { return; })() : (() => {
owner.current.workspace = next;
owner.current.onWorkspaceChange?.(next);
})();
})();
}, []);
  const [zoomedPaneId, setZoomedPaneId] = useState<string | null>(null);
  const layoutSnapshotRef = useRef(resolveStaticPaneLayout({
    viewportWidth,
    viewportHeight: viewportHeight ?? (typeof window !== 'undefined' ? window.innerHeight : 800),
    minAspect: MOBILE_SPLIT_TARGET_PHONE_WIDTH_HEIGHT_RATIO,
    hardCap: maxSplitCount,
    paneCount: workspace.panes.length,
  }));
  const [layoutSnapshot, setLayoutSnapshot] = useState(layoutSnapshotRef.current);
  const currentMaxSplitCount = Math.max(1, maxSplitCount);

  useLayoutEffect(() => {
    ((!controlledWorkspace) ? (() => { setWorkspace((current) => syncWorkspaceWithSessions(current, sessions, activeSessionId)); })() : undefined);
  }, [controlledWorkspace, sessions, activeSessionId, setWorkspace]);

  useEffect(() => {
    ((!controlledWorkspace && !onWorkspaceChange) ? (() => { persistWorkspace(workspace); })() : undefined);
  }, [controlledWorkspace, onWorkspaceChange, workspace]);
  useEffect(() => {
    return (controlledWorkspace || onWorkspaceChange) ? (() => { return undefined; })() : (() => {
      const flushWorkspace = () => { persistWorkspace(owner.current.workspace); };
      const onVisibilityChange = () => {
        ((document.visibilityState === 'hidden') ? flushWorkspace() : undefined);
      };
      window.addEventListener('beforeunload', flushWorkspace);
      window.addEventListener('pagehide', flushWorkspace);
      document.addEventListener('visibilitychange', onVisibilityChange);
      return () => {
        window.removeEventListener('beforeunload', flushWorkspace);
        window.removeEventListener('pagehide', flushWorkspace);
        document.removeEventListener('visibilitychange', onVisibilityChange);
      };
    })();
  }, [controlledWorkspace, onWorkspaceChange]);

  useEffect(() => {
const nextLayout = resolveStaticPaneLayout({
      viewportWidth,
      viewportHeight: viewportHeight ?? (typeof window !== 'undefined' ? window.innerHeight : 800),
      minAspect: MOBILE_SPLIT_TARGET_PHONE_WIDTH_HEIGHT_RATIO,
      hardCap: maxSplitCount,
      paneCount: workspace.panes.length,
      previousLayout: layoutSnapshotRef.current,
    });
return (nextLayout.layoutSourceKey === layoutSnapshotRef.current.layoutSourceKey) ? (() => {
      return;
    })() : (() => {
layoutSnapshotRef.current = nextLayout;
setLayoutSnapshot(nextLayout);
})();
}, [maxSplitCount, viewportHeight, viewportWidth, workspace.panes.length]);

  useEffect(() => {
    ((zoomedPaneId && (workspace.panes.length < 2 || workspace.activePaneId !== zoomedPaneId || !workspace.panes.some((pane) => pane.id === zoomedPaneId))) ? (() => { setZoomedPaneId(null); })() : undefined);
  }, [workspace.activePaneId, workspace.panes, zoomedPaneId]);

  const splitAvailable = Boolean(controlledWorkspace) || sessions.length > 0;
  const splitVisible = workspace.panes.length >= 2;
  const activePane = resolveActivePane(workspace) as AndroidWorkspacePane | null;
  const activeTab = resolveActiveTab(workspace) as AndroidWorkspaceTab | null;
  const activePaneSessionId = activeTab?.sessionId || null;

  const findPaneForSession = useCallback((sessionId: string) => {
    const tabId = `tab-${sessionId}`;
    return findPaneContainingTab(workspace, tabId) as AndroidWorkspacePane | null;
  }, [workspace]);

  const getPaneSessionIds = useCallback((paneId: string) => {
    const pane = workspace.panes.find((candidate) => candidate.id === paneId);
    return pane ? pane.tabs.map((tab) => tab.sessionId) : [];
  }, [workspace]);

  const toggleSplit = useCallback(() => {
    setWorkspace((current) => {
return (current.panes.length >= 2) ? (() => {
        return collapseWorkspaceToFirstPane(current);
      })() : (() => {
const expanded = splitOutTabToNewPane(current, activeSessionId);
return {
        ...expanded,
        activePaneId: current.activePaneId,
      };
})();
});
  }, [activeSessionId]);

  const setSplitCount = useCallback((count: number) => {
    setWorkspace((current) => {
const safeCount = Math.max(1, Math.min(count, currentMaxSplitCount));
return (safeCount === current.panes.length) ? (() => {
        return current;
      })() : (safeCount === 1) ? (() => {
        return collapseWorkspaceToFirstPane(current);
      })() : (() => {
let next = cloneWorkspaceState(current);
while (next.panes.length < safeCount) {
        const expanded = splitOutTabToNewPane(next, activeSessionId);
        next = { ...expanded, activePaneId: next.activePaneId };
      }
while (next.panes.length > safeCount) {
        const removedPane = next.panes[next.panes.length - 1];
        const keptPane = next.panes[next.panes.length - 2];
        next = {
          panes: [
            ...next.panes.slice(0, -2),
            { ...keptPane, tabs: [...keptPane.tabs, ...removedPane.tabs] },
          ],
          activePaneId: next.activePaneId === removedPane.id ? keptPane.id : next.activePaneId,
        };
      }
next.panes = distributeEvenPaneSizes(next.panes).map((pane) => ({
        ...pane,
        size: 1 / next.panes.length,
      }));
return next;
})();
});
  }, [activeSessionId, currentMaxSplitCount, layoutSnapshot.paneRatios]);

  const moveSessionToOtherPane = useCallback((sessionId: string) => {
    setWorkspace((current) => {
const tabId = `tab-${sessionId}`;
const sourcePane = findPaneContainingTab(current, tabId) as AndroidWorkspacePane | null;
return (!sourcePane || current.panes.length < 2) ? (() => {
        return current;
      })() : (() => {
const targetPane = current.panes.find((pane) => pane.id !== sourcePane.id);
return (!targetPane) ? (() => {
        return current;
      })() : (() => {
return cleanupWorkspaceAfterMove(moveTabBetweenPanes(current, sourcePane.id, tabId, targetPane.id), layoutSnapshot.paneRatios);
})();
})();
});
  }, [layoutSnapshot.paneRatios]);


  const cycleSecondaryPane = useCallback(() => {
    setWorkspace((current) => {
return (current.panes.length < 2) ? (() => {
        return current;
      })() : (() => {
const activePaneId = current.activePaneId;
const passivePane = current.panes.find((pane) => pane.id !== activePaneId) || null;
return (!passivePane || passivePane.tabs.length <= 1) ? (() => {
        return current;
      })() : (() => {
const currentIndex = passivePane.tabs.findIndex((tab) => tab.id === passivePane.activeTabId);
const nextIndex = (currentIndex + 1) % passivePane.tabs.length;
const nextTab = passivePane.tabs[nextIndex];
return (!nextTab) ? (() => {
        return current;
      })() : (() => {
return {
        ...updateWorkspacePane(current, passivePane.id, (pane) => ({
          ...pane,
          activeTabId: nextTab.id,
        })),
        activePaneId,
      };
})();
})();
})();
});
  }, []);

  const assignSessionToPane = useCallback((sessionId: string, paneId: string) => {
    setWorkspace((current) => {
const tabId = `tab-${sessionId}`;
const sourcePane = findPaneContainingTab(current, tabId) as AndroidWorkspacePane | null;
return (!sourcePane || sourcePane.id === paneId) ? (() => {
        return current;
      })() : (() => {
const moved = cleanupWorkspaceAfterMove(moveTabBetweenPanes(current, sourcePane.id, tabId, paneId), layoutSnapshot.paneRatios);
return {
        ...moved,
        activePaneId: paneId,
        panes: moved.panes.map((pane) => (pane.id === paneId ? { ...pane, activeTabId: tabId } : pane)),
      };
})();
});
  }, [layoutSnapshot.paneRatios]);

  const attachSessionsToPane = useCallback((
    sessionIdsToAttach: string[],
    paneId: string,
    options?: { restoreSnapshot?: AndroidWorkspaceState | null },
  ) => {
    setWorkspace((current) => {
const normalizedSessionIds = [...new Set(sessionIdsToAttach.map((sessionId) => sessionId.trim()).filter(Boolean))];
return (normalizedSessionIds.length === 0) ? (() => {
        return current;
      })() : (() => {
const restoreSnapshot = options?.restoreSnapshot || null;
const targetPaneId = paneId.trim();
return (!targetPaneId) ? (() => {
        console.error('[useTerminalWorkspace] Refused to attach sessions without an explicit paneId.', {
          sessionIds: normalizedSessionIds,
        });
        return current;
      })() : (() => {
let next = restoreSnapshot && !owner.current.controlledWorkspace
        ? syncWorkspaceWithSessions(restoreSnapshot, sessions, activeSessionId)
        : cloneWorkspaceState(restoreSnapshot ?? current);
let targetPane = next.panes.find((pane) => pane.id === targetPaneId) || null;
((!targetPane) ? (() => {
        targetPane = current.panes.find((pane) => pane.id === targetPaneId) || null;
        ((targetPane) ? (() => {
          next.panes.push({
            ...targetPane,
            tabs: targetPane.tabs.filter((tab) => sessions.some((session) => session.id === tab.sessionId)),
          });
        })() : undefined);
      })() : undefined);
return (!targetPane) ? (() => {
        console.error('[useTerminalWorkspace] Refused to attach sessions to a missing pane.', {
          paneId: targetPaneId,
          sessionIds: normalizedSessionIds,
          workspacePaneIds: next.panes.map((pane) => pane.id),
        });
        return current;
      })() : (() => {
normalizedSessionIds.forEach((sessionId) => {
const tabId = `tab-${sessionId}`;
const sourcePane = findPaneContainingTab(next, tabId) as AndroidWorkspacePane | null;
return (sourcePane && sourcePane.id !== targetPaneId) ? (() => {
          next = cleanupWorkspaceAfterMove(moveTabBetweenPanes(next, sourcePane.id, tabId, targetPaneId), layoutSnapshot.paneRatios);
          return;
        })() : (() => {
((!sourcePane) ? (() => {
          next = updateWorkspacePane(next, targetPaneId, (pane) => ({
            ...pane,
            tabs: pane.tabs.some((tab) => tab.id === tabId)
              ? pane.tabs
              : [...pane.tabs, sessionToWorkspaceTab(sessionId)],
          }));
        })() : undefined);
})();
});
const activeSessionIdToAttach = normalizedSessionIds[0]!;
const activeTabId = `tab-${activeSessionIdToAttach}`;
next = updateWorkspacePane(next, targetPaneId, (pane) => ({
        ...pane,
        activeTabId,
      }));
next = cleanupWorkspaceAfterMove({
        ...next,
        activePaneId: targetPaneId,
      }, layoutSnapshot.paneRatios);
return next;
})();
})();
})();
});
  }, [activeSessionId, layoutSnapshot.paneRatios, sessions]);

  const attachSessionToPane = useCallback((
    sessionId: string,
    paneId: string,
    options?: { restoreSnapshot?: AndroidWorkspaceState | null },
  ) => {
    attachSessionsToPane([sessionId], paneId, options);
  }, [attachSessionsToPane]);

  const setActivePane = useCallback((paneId: string) => {
    setWorkspace((current) => {
return (current.activePaneId === paneId) ? (() => {
        return current;
      })() : (() => {
return { ...current, activePaneId: paneId };
})();
});
  }, [layoutSnapshot.paneRatios]);

  const activatePaneAndSession = useCallback((paneId: string) => {
    setWorkspace((current) => {
const normalized = paneId.trim();
return (!normalized) ? (() => {
        return current;
      })() : (() => {
const targetPane = current.panes.find((p) => p.id === normalized) || null;
return (!targetPane) ? (() => {
        console.error("[useTerminalWorkspace] Refused to activate missing pane.", {
          paneId: normalized,
          workspacePaneIds: current.panes.map((p) => p.id),
        });
        return current;
      })() : (() => {
const newActivePaneId = normalized;
const targetSessionId =
        targetPane.tabs.find((tab) => tab.id === targetPane.activeTabId)?.sessionId || null;
const nextState = { ...current, activePaneId: newActivePaneId };
onActivatePaneSession?.(normalized, targetSessionId);
return nextState;
})();
})();
});
  }, [onActivatePaneSession]);


  const switchTabInPane = useCallback((paneId: string, tabId: string) => {
    setWorkspace((current) => ({
      ...updateWorkspacePane(current, paneId, (pane) => ({
        ...pane,
        activeTabId: tabId,
      })),
      activePaneId: paneId,
    }));
  }, []);

  const closeTabInPane = useCallback((paneId: string, tabId: string) => {
    setWorkspace((current) => {
const next = updateWorkspacePane(current, paneId, (pane) => {
const remaining = pane.tabs.filter((tab) => tab.id !== tabId);
return (remaining.length === 0) ? (() => {
          return pane;
        })() : (() => {
const newActiveId = pane.activeTabId === tabId ? remaining[0].id : pane.activeTabId;
return { ...pane, tabs: remaining, activeTabId: newActiveId };
})();
});
const nonEmptyPanes = next.panes.filter((pane) => pane.tabs.length > 0);
return (nonEmptyPanes.length === 0) ? (() => {
        return current;
      })() : (() => {
return {
        ...next,
        panes: distributeEvenPaneSizes(nonEmptyPanes.length > 0 ? nonEmptyPanes : next.panes).map((pane, index) => ({
          ...pane,
          size: layoutSnapshotRef.current.paneRatios[index] ?? pane.size,
        })),
        activePaneId: nonEmptyPanes.some((pane) => pane.id === next.activePaneId)
          ? next.activePaneId
          : nonEmptyPanes[0]?.id || next.activePaneId,
      };
})();
});
  }, []);

  const cycleTabInPane = useCallback((paneId: string, direction: 'next' | 'previous') => {
    setWorkspace((current) => {
const pane = current.panes.find((candidate) => candidate.id === paneId);
return (!pane || pane.tabs.length <= 1) ? (() => {
        return current;
      })() : (() => {
const currentIndex = pane.tabs.findIndex((tab) => tab.id === pane.activeTabId);
const nextIndex = direction === 'next'
        ? (currentIndex + 1) % pane.tabs.length
        : (currentIndex - 1 + pane.tabs.length) % pane.tabs.length;
return {
        ...updateWorkspacePane(current, paneId, (targetPane) => ({
          ...targetPane,
          activeTabId: targetPane.tabs[nextIndex]?.id || targetPane.activeTabId,
        })),
        activePaneId: paneId,
      };
})();
});
  }, []);

  const splitPane = useCallback((paneId: string, placement: SplitTreePlacement) => {
return (workspace.panes.length >= currentMaxSplitCount || !workspace.panes.some((pane) => pane.id === paneId)) ? (() => { return; })() : (() => {
setZoomedPaneId(null);
setWorkspace((current) => {
const source = current.panes.find((pane) => pane.id === paneId);
return (!source || current.panes.length >= currentMaxSplitCount || !current.splitTree) ? (() => { return current; })() : (() => {
const movable = controlledWorkspace ? undefined : [...source.tabs].reverse().find((tab) => tab.id !== source.activeTabId);
const newPane = movable ? createWorkspacePane(movable, 1) : createEmptyWorkspacePane();
const panes = [...current.panes.map((pane) => pane.id === paneId && movable
        ? { ...pane, tabs: pane.tabs.filter((tab) => tab.id !== movable.id) } : pane), newPane];
const split = splitTreePane({ tree: current.splitTree, activePaneId: current.activePaneId }, paneId,
        placement, movable ?? null, newPane.id);
return { ...current, activePaneId: controlledWorkspace ? newPane.id : current.activePaneId,
        panes: distributeEvenPaneSizes(panes), splitTree: split.tree };
})();
});
})();
}, [controlledWorkspace, currentMaxSplitCount, setWorkspace, workspace.panes]);
  const resizeSplit = useCallback((splitNodeId: string, ratio: number) => {
    setWorkspace((current) => current.splitTree ? {
      ...current,
      splitTree: resizeSplitTreeNode({ tree: current.splitTree, activePaneId: current.activePaneId }, splitNodeId, ratio).tree,
    } : current);
  }, [setWorkspace]);
  const togglePaneZoom = useCallback((paneId: string) => {
    ((workspace.panes.some((pane) => pane.id === paneId)) ? (() => { setZoomedPaneId((current) => current === paneId ? null : paneId); })() : undefined);
  }, [workspace.panes]);
  const setPaneZoomed = useCallback((paneId: string, zoomed: boolean) => {
return (!zoomed) ? (() => {
      setZoomedPaneId((current) => (current === paneId ? null : current));
      return;
    })() : (() => {
((workspace.panes.length >= 2 && workspace.panes.some((pane) => pane.id === paneId)) ? (() => {
      setZoomedPaneId((current) => (current === paneId ? current : paneId));
    })() : undefined);
})();
}, [workspace.panes]);

  return {
    splitPane,
    resizeSplit,
    zoomedPaneId,
    togglePaneZoom,
    setPaneZoomed,
    workspace,
    splitVisible,
    splitAvailable,
    activePane,
    activeTab,
    activePaneSessionId,
    currentMaxSplitCount,
    findPaneForSession,
    getPaneSessionIds,
    toggleSplit,
    setSplitCount,
    moveSessionToOtherPane,
    cycleSecondaryPane,
    assignSessionToPane,
    attachSessionsToPane,
    attachSessionToPane,
    activatePaneAndSession,
    setActivePane,
    switchTabInPane,
    closeTabInPane,
    cycleTabInPane,
  };
}
