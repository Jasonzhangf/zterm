// @policy-table
/**
 * Mac pane workbench — renders shared PaneStage with Mac-specific terminal content.
 *
 * 核心：
 * - 每个 pane 渲染自己的 tab 列表（shared PaneTabs） + terminal surface
 * - PaneStage owns recursive split rendering and divider interaction
 * - Mac owns leaf content and temporary zoom presentation
 * - desktop profile 从 shared pane-profile 读取
 */

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { TerminalTabWizardAction as TabAction, TerminalTabWizardStep as TabStep, stepWorkspaceNewTab } from '@zterm/shared/workspace/terminal-tab-wizard';
import { DEFAULT_BRIDGE_PORT, PaneStage, extractCanonicalAppName, globalRenderPortRegistry, resolvePaneProfile, resizePaneRatio, setActivePane } from '@zterm/shared';
import type {
  BridgeSettings,
  Host,
  HostSharedGroupSummary,
  PanePlatform,
  PaneSlotDefinition,
  RemoteWindowStreamTargetManifest,
} from '@zterm/shared';
import {
  listSplitTreePaneIds,
  resolveSplitTreePaneNumbers,
  resizeSplitTreeNode as resizeSplitTreeWorkspace,
} from '@zterm/shared';
import {
  activateTab,
  resolveLocalTmuxSessionName,
  resolveTabTarget,
  listWorkbenchRemoteStreamScopes,
  closeTab,
  closeWorkspacePane,
  createConnectionTab,
  createLocalTmuxTab,
  createRemoteStreamTab,
  detachSinglePanelFromHostGroup,
  type MacRemoteStreamAppDescriptor,
  createWebTab,
  moveTabToPane,
  openStandaloneAppPanels,
  rejoinPanelToHostGroup,
  renamePaneTab,
  setPaneContentTab,
  splitPaneInDirection,
  syncRemoteTiledPanels,
  togglePaneSplitDirection,
  updateRemoteStreamTabTarget,
  beginPendingSessionReplacement,
  setLauncherOpen,
  type MacPaneSplitDirection,
  type MacWorkbenchTab,
  type MacWorkbenchState,
} from './workbench';
import type { MacRuntimeRegistry } from './runtime/MacRuntimeRegistry';
import {
  normalizeBindPaneHostMode,
  resolveMacRemoteStreamSourceKind,
  type MacBindPaneHostMode,
  type MacRemoteStreamSourceKind,
} from '../operators/mac-source-policy';
import type { MacLocalHostIdentity } from './operators/mac-host-visibility-policy';
import {
  applyPaneDockDrop,
  openDedicatedRemoteStreamTab,
  previewPaneDockLayout,
  type PaneDropZone,
} from './workspace/pane-dock-operator';
import { MacTerminalPane } from './MacTerminalPane';
import { releaseMacRemoteStreamScope, type MacPanelDeliveryHandler } from './remote-window/MacRemoteWindowStage';
import type { MacLayoutProfile } from './workspace/layout-profile-operator';
import {
  extractSharedGroupLayoutRecord,
  loadMacSharedGroupLayout,
  resolveSharedGroupHostKey,
  saveMacSharedGroupLayout,
} from './workspace/shared-group-layout-memory';
import type { MacServerDirectoryServer } from './server-directory/MacServerDirectory';
import type { SyncedWindowGroup } from '@zterm/shared/workspace/synced-layout';
import {
  resolveFloatingContentAspect,
  type FloatingContentOrientation,
} from '../operators/mac-floating-window-policy';
import type {
  MacNewTabBatchItem,
  MacNewTabBatchPreset,
} from '../operators/mac-new-tab-home-policy';

interface MacPaneWorkbenchProps {
  workbench: MacWorkbenchState;
  setWorkbench: (next: MacWorkbenchState | ((prev: MacWorkbenchState) => MacWorkbenchState)) => void;
  hosts: Host[];
  preferredHost?: Host | null;
  platform: PanePlatform;
  splitVisible: boolean;
  runtimeRegistry: MacRuntimeRegistry;
  bridgeSettings: BridgeSettings;
  externalRetainedStreamScopes?: ReadonlySet<string>;
  pausedTabIds?: ReadonlySet<string>;
  onResumePausedTab?: (tabId: string) => void;
  onBindPaneHost?: (paneId: string, host: Host, mode: MacBindPaneHostMode) => boolean | void;
  onSplitAndBindPaneHost?: (paneId: string, host: Host, mode: MacBindPaneHostMode) => void;
  onAutoTitleTab?: (paneId: string, tabId: string, title: string) => void;
  onOpenFiles?: () => void;
  onOpenTransferHub?: () => void;
  globalNetworkPriority?: { primaryNetwork: 'lan' | 'wan'; updatedAtMs: number } | null;
  onGlobalNetworkPriorityChange?: (primaryNetwork: 'lan' | 'wan', updatedAtMs: number) => void;
  onRegisterPaneDelivery?: (paneId: string, handler: MacPanelDeliveryHandler | null) => void;
  onOpenConnectionLauncher?: () => void;
  onToggleConnectionHub?: () => void;
  connectionHubOpen?: boolean;
  connectionSummaryLabel?: string;
  windowFullScreen?: boolean;
  onSetWindowFullScreen?: (fullScreen: boolean) => void;
  onFloatPane?: (paneId: string, info: {
    tab: MacWorkbenchTab;
    aspectRatio: number;
    contentWidth: number;
    contentHeight: number;
    orientation: FloatingContentOrientation;
  }) => void;
  isFloatingWindow?: boolean;
  floatingPinnedOnTop?: boolean;
  floatingAspectLabel?: string | null;
  onToggleFloatingPinOnTop?: () => void;
  onMinimizeFloatingToOrb?: () => void;
  onExitFloating?: () => void;
  onPaneContentAspectChange?: (paneId: string, info: {
    aspectRatio: number;
    contentWidth: number;
    contentHeight: number;
    orientation: FloatingContentOrientation;
    label: string;
  }) => void;
  serverDirectoryServers?: readonly MacServerDirectoryServer[];
  localSelfIdentity?: MacLocalHostIdentity | null;
  cloudLayouts?: readonly SyncedWindowGroup[];
  hostSharedGroups?: Readonly<Record<string, HostSharedGroupSummary>>;
  layoutProfiles?: readonly MacLayoutProfile[];
  relayUsername?: string | null;
  layoutSyncBusy?: boolean;
  onRefreshCloudLayouts?: () => void;
  onRefreshHostSharedGroups?: () => void;
  onOpenCloudLayout?: (cloudId: string) => void;
  onOpenLocalProfile?: (profileId: string) => void;
  onOpenRelayLogin?: () => void;
  onOpenNewTab?: () => void;
  onOpenNewWindow?: () => void;
  onOpenHostInNewWindow?: (host: Host, mode: MacBindPaneHostMode) => void;
  onOpenHostInFloatingPortal?: (
    host: Host,
    options?: { targetId?: string; aspectRatio?: number; contentWidth?: number; contentHeight?: number; title?: string },
  ) => void;
  onOpenHostSession?: (host: Host, sessionName: string) => void;
  onCommitMultiPaneBatch?: (
    items: readonly MacNewTabBatchItem[],
    preset: MacNewTabBatchPreset,
    containerIsPortrait: boolean,
  ) => void;
}


interface MacPaneContextMenuState {
  mode: 'tab' | 'split-surface';
  paneId: string;
  tabId: string;
  left: number;
  top: number;
}

export function MacPaneWorkbench({
  workbench,
  setWorkbench,
  hosts,
  preferredHost,
  platform,
  splitVisible,
  runtimeRegistry,
  bridgeSettings,
  externalRetainedStreamScopes,
  pausedTabIds,
  onResumePausedTab,
  onBindPaneHost,
  onSplitAndBindPaneHost,
  onOpenFiles,
  onOpenTransferHub,
  globalNetworkPriority,
  onGlobalNetworkPriorityChange,
  onRegisterPaneDelivery,
  windowFullScreen = false,
  onSetWindowFullScreen,
  onFloatPane,
  isFloatingWindow = false,
  floatingPinnedOnTop = true,
  floatingAspectLabel = null,
  onToggleFloatingPinOnTop,
  onMinimizeFloatingToOrb,
  onExitFloating,
  onPaneContentAspectChange,
  serverDirectoryServers,
  localSelfIdentity,
  cloudLayouts,
  hostSharedGroups,
  layoutProfiles,
  relayUsername,
  layoutSyncBusy,
  onRefreshCloudLayouts,
  onRefreshHostSharedGroups,
  onOpenCloudLayout,
  onOpenLocalProfile,
  onOpenRelayLogin,
  onOpenNewTab,
  onOpenNewWindow,
  onOpenHostInNewWindow,
  onOpenHostInFloatingPortal,
  onOpenHostSession,
  onCommitMultiPaneBatch,
}: MacPaneWorkbenchProps) {
  const retainedStreamScopes = useRef(new Set<string>());
  const externalRetainedRef = useRef<ReadonlySet<string> | undefined>(externalRetainedStreamScopes);
  externalRetainedRef.current = externalRetainedStreamScopes;
  useLayoutEffect(() => {
    const nextScopes = listWorkbenchRemoteStreamScopes(workbench, hosts);
    for (const scope of retainedStreamScopes.current) {
      !nextScopes.has(scope)
        && !externalRetainedStreamScopes?.has(scope)
        && !globalRenderPortRegistry.isScopeRetained(scope)
        && releaseMacRemoteStreamScope(scope);
    }
    retainedStreamScopes.current = nextScopes;
  }, [externalRetainedStreamScopes, hosts, workbench]);
  useLayoutEffect(() => () => {
    for (const scope of retainedStreamScopes.current) {
      !externalRetainedRef.current?.has(scope)
        && !globalRenderPortRegistry.isScopeRetained(scope)
        && releaseMacRemoteStreamScope(scope);
    }
    retainedStreamScopes.current.clear();
  }, []);
  const profile = resolvePaneProfile({ platform, splitVisible });
  const { activePaneId } = workbench.workspace;
  const handleActivatePane = useCallback((paneId: string) => {
    setWorkbench(prev => {
      const workspace = setActivePane(prev.workspace, paneId);
      return workspace === prev.workspace ? prev : { ...prev, workspace };
    });
  }, [setWorkbench]);
  const [fullscreenPaneId, setFullscreenPaneId] = useState<string | null>(null);
  const activeFullscreenPaneId = fullscreenPaneId === activePaneId ? activePaneId : null;
  const prevWindowFullScreenRef = useRef(windowFullScreen);
  useEffect(() => {
    ((fullscreenPaneId !== activeFullscreenPaneId) ? (() => { setFullscreenPaneId(null); })() : undefined);
  }, [fullscreenPaneId, activeFullscreenPaneId]);
  useEffect(() => {
    ((prevWindowFullScreenRef.current && !windowFullScreen && fullscreenPaneId !== null) ? (() => {
      setFullscreenPaneId(null);
    })() : undefined);
    prevWindowFullScreenRef.current = windowFullScreen;
  }, [windowFullScreen, fullscreenPaneId]);
  const handleTogglePaneFullscreen = useCallback((paneId: string) => {
return (fullscreenPaneId === paneId) ? (() => {
      setFullscreenPaneId(null);
      onSetWindowFullScreen?.(false);
      return;
    })() : (() => {
handleActivatePane(paneId);
setFullscreenPaneId(paneId);
onSetWindowFullScreen?.(true);
})();
}, [fullscreenPaneId, handleActivatePane, onSetWindowFullScreen]);
  useEffect(() => {
return (!activeFullscreenPaneId) ? (() => { return; })() : (() => {
const restoreOnEscape = (event: KeyboardEvent) => {
      ((event.key === 'Escape' && !event.defaultPrevented) ? (() => {
        setFullscreenPaneId(null);
        onSetWindowFullScreen?.(false);
      })() : undefined);
    };
window.addEventListener('keydown', restoreOnEscape);
return () => window.removeEventListener('keydown', restoreOnEscape);
})();
}, [activeFullscreenPaneId, onSetWindowFullScreen]);
  const [contextMenu, setContextMenu] = useState<MacPaneContextMenuState | null>(null);
  const [openSwitcherPaneId, setOpenSwitcherPaneId] = useState<string | null>(null);
  const handleToggleSwitcherPane = useCallback((paneId: string, open: boolean) => {
    setOpenSwitcherPaneId((prev) => (open ? paneId : prev === paneId ? null : prev));
  }, []);
  const [dragSession, setDragSession] = useState<{ sourcePaneId: string; sourceTabId: string } | null>(null);
  const [dropPreview, setDropPreview] = useState<{ targetPaneId: string; zone: PaneDropZone } | null>(null);
  const contextMenuRef = useRef<HTMLDivElement | null>(null);

  const handleDragStartTab = useCallback((paneId: string, tabId: string) => {
    setDragSession({ sourcePaneId: paneId, sourceTabId: tabId });
    setDropPreview(null);
  }, []);

  const handleDragEndTab = useCallback(() => {
    setDragSession(null);
    setDropPreview(null);
  }, []);

  const handlePaneDragOver = useCallback((paneId: string, zone: PaneDropZone) => {
    setDropPreview((prev) => (prev?.targetPaneId === paneId && prev.zone === zone ? prev : { targetPaneId: paneId, zone }));
  }, []);

  const handlePaneDragLeave = useCallback((paneId: string) => {
    setDropPreview((prev) => (prev?.targetPaneId === paneId ? null : prev));
  }, []);

  const handlePaneDrop = useCallback((
    sourcePaneId: string,
    sourceTabId: string,
    targetPaneId: string,
    zone: PaneDropZone,
  ) => {
    setDragSession(null);
    setDropPreview(null);
    setWorkbench((prev) => applyPaneDockDrop(prev, sourcePaneId, sourceTabId, targetPaneId, zone));
  }, [setWorkbench]);

  const layoutPreviewRects = useMemo(() => {
return (!dragSession || !dropPreview) ? (() => { return null; })() : (() => {
return previewPaneDockLayout(
      workbench,
      dragSession.sourcePaneId,
      dragSession.sourceTabId,
      dropPreview.targetPaneId,
      dropPreview.zone,
    );
})();
}, [workbench, dragSession, dropPreview]);

  useEffect(() => {
return (!contextMenu) ? (() => { return; })() : (() => {
const dismissOnPointerDown = (event: PointerEvent) => {
const target = event.target;
return (target instanceof Node && contextMenuRef.current?.contains(target)) ? (() => {
        return;
      })() : (() => {
setContextMenu(null);
})();
};
const dismissOnEscape = (event: KeyboardEvent) => {
      ((event.key === 'Escape') ? (() => {
        setContextMenu(null);
      })() : undefined);
    };
window.addEventListener('pointerdown', dismissOnPointerDown, true);
window.addEventListener('keydown', dismissOnEscape);
return () => {
      window.removeEventListener('pointerdown', dismissOnPointerDown, true);
      window.removeEventListener('keydown', dismissOnEscape);
    };
})();
}, [contextMenu]);

  useEffect(() => {
return (!contextMenu) ? (() => { return; })() : (() => {
const stillExists = workbench.workspace.panes.some((pane) => (
      pane.id === contextMenu.paneId && pane.tabs.some((tab) => tab.id === contextMenu.tabId)
    ));
((!stillExists) ? (() => {
      setContextMenu(null);
    })() : undefined);
})();
}, [contextMenu, workbench.workspace.panes]);

  const handleSelectTab = useCallback((paneId: string, tabId: string) => {
    setWorkbench((prev) => activateTab(prev, tabId, paneId));
  }, [setWorkbench]);

  const handleCloseTab = useCallback((paneId: string, tabId: string) => {
    setWorkbench((prev) => {
return (!prev.workspace.panes.some((pane) => pane.id === paneId && pane.tabs.some((tab) => tab.id === tabId))) ? (() => {
        return prev;
      })() : (() => {
return closeTab(prev, tabId);
})();
});
  }, [setWorkbench]);

  const handleContextMenuTab = useCallback((paneId: string, tabId: string, anchor: { left: number; top: number }) => {
    setContextMenu({ mode: 'tab', paneId, tabId, left: anchor.left, top: anchor.top });
  }, []);

  const handleNonRenderedStreamContextMenu = useCallback((paneId: string, tabId: string, anchor: { left: number; top: number }) => {
    setContextMenu({ mode: 'split-surface', paneId, tabId, left: anchor.left, top: anchor.top });
  }, []);

  const [renamingPaneTab, setRenamingPaneTab] = useState<{ paneId: string; tabId: string; title: string } | null>(null);

  const handleRenameTab = useCallback((paneId: string, tabId: string) => {
const pane = workbench.workspace.panes.find((p) => p.id === paneId);
const tab = pane?.tabs.find((t) => t.id === tabId);
return (!tab) ? (() => { return; })() : (() => {
setRenamingPaneTab({ paneId, tabId, title: tab.title });
})();
}, [workbench.workspace.panes]);

  const handleCommitRenamePaneTab = useCallback(() => {
return (!renamingPaneTab) ? (() => { return; })() : (() => {
const { paneId, tabId, title } = renamingPaneTab;
setRenamingPaneTab(null);
((title.trim()) ? (() => {
      setWorkbench((prev) => renamePaneTab(prev, paneId, tabId, title));
    })() : undefined);
})();
}, [renamingPaneTab, setWorkbench]);

  const handleCancelRenamePaneTab = useCallback(() => {
    setRenamingPaneTab(null);
  }, []);

  const handleAutoTitleTab = useCallback((paneId: string, tabId: string, title: string) => {
    setWorkbench((prev) => renamePaneTab(prev, paneId, tabId, title));
  }, [setWorkbench]);

  const handleRemoteStreamTargetChange = useCallback((
    paneId: string,
    tabId: string,
    info: {
      targetId: string;
      appName?: string;
      appBundleId?: string;
      sourceKind?: MacRemoteStreamSourceKind;
      mode?: 'desktop' | 'multi-app' | 'fullscreen-app' | null;
      isolation?: 'merged' | 'standalone';
      selectedTargetIds?: string[];
      selectedApps?: MacRemoteStreamAppDescriptor[];
    },
  ) => {
    setWorkbench((prev) => updateRemoteStreamTabTarget(prev, paneId, tabId, info));
  }, [setWorkbench]);

  const handleOpenStandaloneAppPanels = useCallback((
    paneId: string,
    tabId: string,
    apps: ReadonlyArray<{ targetId: string; title: string; appName?: string; appBundleId?: string }>,
  ) => {
    setWorkbench((prev) => openStandaloneAppPanels(prev, paneId, tabId, apps));
  }, [setWorkbench]);

  const handleDetachPanelStandaloneApp = useCallback((
    paneId: string,
    tabId: string,
    target: RemoteWindowStreamTargetManifest,
  ) => {
    const label = target.videoTarget.ownerName?.trim() || target.videoTarget.title?.trim() || target.streamTargetId;
    const appName = extractCanonicalAppName(
      target.videoTarget.ownerName || target.videoTarget.title,
      target.videoTarget.appBundleId,
    ) || undefined;
    const appBundleId = target.videoTarget.appBundleId?.trim() || undefined;
    setWorkbench((prev) => {
      const pane = prev.workspace.panes.find((p) => p.id === paneId);
      const tab = pane?.tabs.find((t) => t.id === tabId);
      const hostPrefix = tab?.draftTarget?.name?.trim() || tab?.draftTarget?.bridgeHost?.trim() || '';
      const nextTitle = hostPrefix ? `${hostPrefix} · ${label}` : label;
      return detachSinglePanelFromHostGroup(prev, paneId, tabId, {
        targetId: target.streamTargetId,
        ...(appName ? { appName } : {}),
        ...(appBundleId ? { appBundleId } : {}),
        title: nextTitle,
      });
    });
  }, [setWorkbench]);

  const handleRejoinPanelCombinedGroup = useCallback((
    paneId: string,
    tabId: string,
    target: RemoteWindowStreamTargetManifest,
  ) => {
    const label = target.videoTarget.ownerName?.trim() || target.videoTarget.title?.trim() || target.streamTargetId;
    const appName = extractCanonicalAppName(
      target.videoTarget.ownerName || target.videoTarget.title,
      target.videoTarget.appBundleId,
    ) || undefined;
    const appBundleId = target.videoTarget.appBundleId?.trim() || undefined;
    setWorkbench((prev) => rejoinPanelToHostGroup(prev, paneId, tabId, {
      targetId: target.streamTargetId,
      ...(appName ? { appName } : {}),
      ...(appBundleId ? { appBundleId } : {}),
      title: target.videoTarget.title || label,
    }));
  }, [setWorkbench]);

  const persistSharedGroupLayouts = useCallback((state: MacWorkbenchState, targetSourceTabId?: string) => {
    const primaryTabs = state.workspace.panes.flatMap((pane) =>
      pane.tabs.filter((tab) =>
        targetSourceTabId
          ? tab.id === targetSourceTabId
          : state.workspace.panes.some((p) => p.tabs.some((t) => t.remoteStreamSourceKey === tab.id)),
      ),
    );
    __policyT1: for (const primary of primaryTabs) {
      const hostKey = resolveSharedGroupHostKey(primary);
      for (let __policyOnce8 = (!hostKey) ? 1 : 0; __policyOnce8-- > 0;) { continue __policyT1; }
      const record = extractSharedGroupLayoutRecord(state, primary.id, hostKey!);
      ((record) ? (() => { saveMacSharedGroupLayout(record); })() : undefined);
    }
  }, []);

  const handleRemoteTiledSlotsChange = useCallback((
    paneId: string,
    tabId: string,
    slots: NonNullable<MacWorkbenchTab['remoteStreamSlot']>[],
  ) => {
    setWorkbench((prev) => {
const sourceTab = prev.workspace.panes.find((p) => p.id === paneId)?.tabs.find((t) => t.id === tabId);
return (resolveMacRemoteStreamSourceKind(sourceTab) !== 'group') ? (() => {
        return prev;
      })() : (() => {
const hostKey = resolveSharedGroupHostKey(sourceTab);
const savedLayout = hostKey ? loadMacSharedGroupLayout(hostKey) : null;
const next = syncRemoteTiledPanels(prev, paneId, tabId, slots, savedLayout);
((next !== prev && slots.length >= 2) ? (() => {
        persistSharedGroupLayouts(next, tabId);
      })() : undefined);
return next;
})();
});
  }, [persistSharedGroupLayouts, setWorkbench]);

  const handleToggleSplitDirection = useCallback((paneId: string) => {
    setWorkbench((prev) => {
      const next = togglePaneSplitDirection(prev, paneId);
      ((next !== prev) ? (() => { persistSharedGroupLayouts(next); })() : undefined);
      return next;
    });
  }, [persistSharedGroupLayouts, setWorkbench]);

  const handleOpenDedicatedStreamTab = useCallback((
    paneId: string,
    tabId: string,
    mode: 'desktop' | 'fullscreen-app',
    appTarget?: { targetId: string; title: string },
  ) => {
    setWorkbench((prev) => {
const pane = prev.workspace.panes.find((p) => p.id === paneId);
const tab = pane?.tabs.find((t) => t.id === tabId);
const target = tab ? resolveTabTarget(tab, hosts) : null;
return (!target) ? (() => { return prev; })() : (() => {
return openDedicatedRemoteStreamTab(prev, target, hosts, {
        persistedHostId: tab?.persistedHostId,
        mode,
        targetId: appTarget?.targetId,
        appTitle: appTarget?.title,
      });
})();
});
  }, [hosts, setWorkbench]);

  const handleAssignPanelAppTarget = useCallback((
    paneId: string,
    tabId: string,
    slot: NonNullable<MacWorkbenchTab['remoteStreamSlot']>,
  ) => {
    setWorkbench((prev) => {
const pane = prev.workspace.panes.find((p) => p.id === paneId);
const tab = pane?.tabs.find((t) => t.id === tabId);
return (!pane || !tab) ? (() => { return prev; })() : (() => {
const hostPrefix = tab.draftTarget?.name?.trim() || tab.draftTarget?.bridgeHost?.trim() || '';
const label = hostPrefix ? `${hostPrefix} · ${slot.title}` : slot.title;
return {
        ...prev,
        workspace: {
          ...prev.workspace,
          panes: prev.workspace.panes.map((p) =>
            p.id === paneId
              ? {
                  ...p,
                  tabs: p.tabs.map((t) => (t.id === tabId ? {
                    ...t,
                    title: label,
                    remoteStreamSlot: slot,
                    remoteStreamTargetId: slot.targetId,
                    remoteStreamIsolation: 'merged',
                  } : t)),
                }
              : p,
          ),
        },
      };
})();
});
  }, [setWorkbench]);

  const handleEmptyPaneClick = useCallback((paneId: string) => {
    setContextMenu(null);
    setWorkbench((prev) => ({
      ...setLauncherOpen(prev, true),
      workspace: { ...prev.workspace, activePaneId: paneId },
    }));
  }, [setWorkbench]);

  const handleSelectPaneContent = useCallback((paneId: string, kind: 'tui' | 'remote-stream' | 'web' | 'local-shell') => {
setContextMenu(null);
return (kind === 'tui') ? (() => {
      handleEmptyPaneClick(paneId);
      return;
    })() : (kind === 'local-shell') ? (() => {
      const isWindowsHost = typeof navigator !== 'undefined' && /win/i.test(navigator.platform || navigator.userAgent);
      const sessionName = `zterm-local-${Date.now().toString(36).slice(-5)}`;
      ((isWindowsHost) ? (() => {
        const localHost = hosts.find((h) => h.bridgeHost === '127.0.0.1' || h.bridgeHost === 'localhost');
        const target = localHost
          ? { ...localHost, sessionName }
          : {
              id: 'local-windows',
              name: '本机 (Windows)',
              bridgeHost: '127.0.0.1',
              bridgePort: DEFAULT_BRIDGE_PORT,
              sessionName,
              authType: 'password' as const,
              tags: [],
              pinned: false,
            };
        setWorkbench((prev) => setPaneContentTab(prev, paneId, createConnectionTab(target, localHost?.id)));
      })() : (() => {
        setWorkbench((prev) => setPaneContentTab(prev, paneId, createLocalTmuxTab(sessionName)));
      })());
      return;
    })() : (kind === 'web') ? (() => {
      setWorkbench((prev) => setPaneContentTab(prev, paneId, createWebTab('https://www.google.com', 'Web')));
      return;
    })() : (() => {
const existingTab = workbench.workspace.panes
      .flatMap((p) => p.tabs)
      .find((t) => Boolean(resolveTabTarget(t, hosts)));
const existingTarget = existingTab ? resolveTabTarget(existingTab, hosts) : undefined;
const fallbackHost = preferredHost ?? hosts[0];
return (fallbackHost) ? (() => {
const existingPrimary = workbench.workspace.panes
        .flatMap((p) => p.tabs)
        .find((t) => {
return (t.kind !== 'remote-stream' || t.remoteStreamSourceKey) ? (() => { return false; })() : (t.persistedHostId === fallbackHost.id) ? (() => { return true; })() : (() => {
const tt = resolveTabTarget(t, hosts);
return tt?.bridgeHost === fallbackHost.bridgeHost && tt?.bridgePort === fallbackHost.bridgePort;
})();
});
return (existingPrimary) ? (() => {
        // Open an unassigned follower panel bound to the existing primary stream so the user
        // can pick an App directly inside this new panel without jumping away.
        const followerTab: MacWorkbenchTab = {
          id: `tab-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          kind: 'remote-stream',
          title: `${fallbackHost.name || fallbackHost.bridgeHost} · 选择应用`,
          runtimeKey: existingPrimary.runtimeKey,
          persistedHostId: existingPrimary.persistedHostId,
          draftTarget: existingPrimary.draftTarget,
          preferredTargetKind: existingPrimary.preferredTargetKind,
          remoteStreamSourceKey: existingPrimary.id,
          remoteStreamSlot: undefined,
        };
        setWorkbench((prev) => setPaneContentTab(prev, paneId, followerTab));
        return;
      })() : (() => {
setWorkbench((prev) => setPaneContentTab(
        prev,
        paneId,
        createRemoteStreamTab(
          {
            name: fallbackHost.name,
            bridgeHost: fallbackHost.bridgeHost,
            bridgePort: fallbackHost.bridgePort,
            sessionName: fallbackHost.sessionName || 'main',
            authToken: fallbackHost.authToken,
            authType: fallbackHost.authType ?? 'none',
            tags: fallbackHost.tags ?? [],
            pinned: fallbackHost.pinned ?? false,
          },
          fallbackHost.id,
          { sourceKind: 'fullscreen' },
        ),
      ));
return;
})();
})() : (existingTarget) ? (() => {
      setWorkbench((prev) => setPaneContentTab(
        prev,
        paneId,
        createRemoteStreamTab(existingTarget, existingTab?.persistedHostId, { sourceKind: 'fullscreen' }),
      ));
      return;
    })() : (() => {
handleEmptyPaneClick(paneId);
})();
})();
}, [handleEmptyPaneClick, hosts, setWorkbench, workbench.workspace.panes]);

  const handleSplitPaneDirect = useCallback((paneId: string, direction: MacPaneSplitDirection) => {
    setContextMenu(null);
    setWorkbench((prev) => splitPaneInDirection(prev, paneId, direction));
  }, [setWorkbench]);

  const handleSplitAndBindPaneHost = useCallback((paneId: string, host: Host, mode: MacBindPaneHostMode) => {
setContextMenu(null);
return (onSplitAndBindPaneHost) ? (() => {
      onSplitAndBindPaneHost(paneId, host, mode);
      return;
    })() : (() => {
const editableTarget = {
      name: host.name,
      bridgeHost: host.bridgeHost,
      bridgePort: host.bridgePort,
      sessionName: host.sessionName || 'main',
      authToken: host.authToken,
      authType: host.authType ?? ('none' as const),
      tags: host.tags ?? [],
      pinned: host.pinned ?? false,
      relayHostId: host.relayHostId,
      daemonHostId: host.daemonHostId,
      relayDeviceId: host.relayDeviceId,
      relayEndpointCandidates: host.relayEndpointCandidates,
      tailscaleHost: host.tailscaleHost,
      ipv6Host: host.ipv6Host,
      ipv4Host: host.ipv4Host,
      signalUrl: host.signalUrl,
      transportMode: host.transportMode,
    };
const normalized = normalizeBindPaneHostMode(mode);
const nextTab = normalized === 'tui'
      ? createConnectionTab(editableTarget, host.id)
      : createRemoteStreamTab(editableTarget, host.id, {
          sourceKind: normalized,
          ...(normalized === 'browser' ? { preferredTargetKind: 'browser' } : {}),
        });
setWorkbench((prev) => {
      const afterSplit = splitPaneInDirection(prev, paneId, 'right');
      return setPaneContentTab(afterSplit, afterSplit.workspace.activePaneId, nextTab);
    });
})();
}, [onSplitAndBindPaneHost, setWorkbench]);

  const handleSplitContextPane = useCallback((direction: MacPaneSplitDirection) => {
const current = contextMenu;
return (!current) ? (() => { return; })() : (() => {
setContextMenu(null);
setWorkbench((prev) => splitPaneInDirection(prev, current.paneId, direction));
})();
}, [contextMenu, setWorkbench]);

  const handleCloseContextPane = useCallback(() => {
const current = contextMenu;
return (!current) ? (() => { return; })() : (() => {
setContextMenu(null);
setWorkbench((prev) => closeWorkspacePane(prev, current.paneId));
})();
}, [contextMenu, setWorkbench]);

  const handleChangeContextSession = useCallback(() => {
const current = contextMenu;
return (!current) ? (() => { return; })() : (() => {
setContextMenu(null);
setWorkbench((prev) => beginPendingSessionReplacement(prev, current.paneId, current.tabId));
})();
}, [contextMenu, setWorkbench]);

  const handleMoveContextTab = useCallback((targetPaneId: string) => {
const current = contextMenu;
return (!current) ? (() => { return; })() : (() => {
setContextMenu(null);
setWorkbench((prev) => moveTabToPane(prev, current.paneId, current.tabId, targetPaneId));
})();
}, [contextMenu, setWorkbench]);

  const paneIndexLookup = useMemo(() => {
    const map = new Map<string, number>();
    ((workbench.paneTreeRoot) ? (() => {
      const numbers = resolveSplitTreePaneNumbers({
        tree: workbench.paneTreeRoot,
        activePaneId: workbench.workspace.activePaneId,
      });
      for (const { paneId, index } of numbers) {
        map.set(paneId, index);
      }
    })() : (() => {
      workbench.workspace.panes.forEach((pane, index) => {
        map.set(pane.id, index + 1);
      });
    })());
    return map;
  }, [workbench.paneTreeRoot, workbench.workspace.activePaneId, workbench.workspace.panes]);

  const handleTreePaneRatioChange = useCallback((splitNodeId: string, ratio: number) => {
    setWorkbench((prev) => {
return (!prev.paneTreeRoot) ? (() => { return prev; })() : (() => {
const next = resizeSplitTreeWorkspace(
        { tree: prev.paneTreeRoot, activePaneId: prev.workspace.activePaneId },
        splitNodeId,
        ratio,
      );
const updated = { ...prev, paneTreeRoot: next.tree };
persistSharedGroupLayouts(updated);
return updated;
})();
});
  }, [persistSharedGroupLayouts, setWorkbench]);

  const moveTargetLookup = useMemo(() => {
return (!workbench.paneTreeRoot) ? (() => { return new Map<string, number>(); })() : (() => {
return new Map(
      listSplitTreePaneIds(workbench.paneTreeRoot).map((paneId, index) => [paneId, index + 1]),
    );
})();
}, [workbench.paneTreeRoot]);

  const slots: PaneSlotDefinition[] = workbench.workspace.panes.map((pane, index) => ({
    id: pane.id,
    title: `Pane ${index + 1}`,
    size: pane.size,
    isActive: pane.id === workbench.workspace.activePaneId,
    tabIds: pane.tabs.map((t) => t.id),
    activeTabId: pane.activeTabId,
    render: () => (
      <MacTerminalPane
        pane={pane}
        paneIndex={paneIndexLookup.get(pane.id) ?? index + 1}
        isActivePane={pane.id === workbench.workspace.activePaneId}
        hosts={hosts}
        platform={platform}
        profile={profile}
        runtimeRegistry={runtimeRegistry}
        bridgeSettings={bridgeSettings}
        onSelectTab={handleSelectTab}
        onCloseTab={handleCloseTab}
        onActivatePane={handleActivatePane}
        onContextMenuTab={handleContextMenuTab}
        onNonRenderedContextMenu={handleNonRenderedStreamContextMenu}
        onRenameTab={handleRenameTab}
        onEmptyPaneClick={handleEmptyPaneClick}
        onSelectPaneContent={handleSelectPaneContent}
        onSplitPane={handleSplitPaneDirect}
        onTogglePaneFullscreen={handleTogglePaneFullscreen}
        onFloatPane={onFloatPane}
        isFloatingWindow={isFloatingWindow}
        floatingPinnedOnTop={floatingPinnedOnTop}
        floatingAspectLabel={floatingAspectLabel}
        onToggleFloatingPinOnTop={onToggleFloatingPinOnTop}
        onMinimizeFloatingToOrb={onMinimizeFloatingToOrb}
        onExitFloating={onExitFloating}
        onPaneContentAspectChange={onPaneContentAspectChange}
        paneFullscreen={activeFullscreenPaneId === pane.id}
        onOpenFiles={onOpenFiles}
        onOpenTransferHub={onOpenTransferHub}
        globalNetworkPriority={globalNetworkPriority}
        onGlobalNetworkPriorityChange={onGlobalNetworkPriorityChange}
        onRegisterDeliveryHandler={onRegisterPaneDelivery}
        pausedTabIds={pausedTabIds}
        onResumePausedTab={onResumePausedTab}
        onBindPaneHost={onBindPaneHost}
        onSplitAndBindPaneHost={handleSplitAndBindPaneHost}
        onAutoTitleTab={handleAutoTitleTab}
        onRemoteStreamTargetChange={handleRemoteStreamTargetChange}
        onRemoteTiledSlotsChange={handleRemoteTiledSlotsChange}
        onToggleSplitDirection={handleToggleSplitDirection}
        onOpenDedicatedStreamTab={handleOpenDedicatedStreamTab}
        onOpenStandaloneAppPanels={handleOpenStandaloneAppPanels}
        onDetachPanelStandaloneApp={handleDetachPanelStandaloneApp}
        onRejoinPanelCombinedGroup={handleRejoinPanelCombinedGroup}
        onAssignPanelAppTarget={handleAssignPanelAppTarget}
        renamingTab={renamingPaneTab}
        onRenamingTabTitleChange={(title) => setRenamingPaneTab((prev) => (prev ? { ...prev, title } : null))}
        onCommitRenameTab={handleCommitRenamePaneTab}
        onCancelRenameTab={handleCancelRenamePaneTab}
        splitVisible={splitVisible}
        switcherMenuOpen={openSwitcherPaneId === pane.id}
        onToggleSwitcherMenu={(open) => handleToggleSwitcherPane(pane.id, open)}
        dropZone={layoutPreviewRects ? null : (dropPreview?.targetPaneId === pane.id ? dropPreview.zone : null)}
        isBeingDragged={dragSession?.sourcePaneId === pane.id}
        onDragStartTab={handleDragStartTab}
        onDragEndTab={handleDragEndTab}
        onPaneDragOver={handlePaneDragOver}
        onPaneDragLeave={handlePaneDragLeave}
        onPaneDrop={handlePaneDrop}
        serverDirectoryServers={serverDirectoryServers}
        localSelfIdentity={localSelfIdentity}
        cloudLayouts={cloudLayouts}
        hostSharedGroups={hostSharedGroups}
        layoutProfiles={layoutProfiles}
        relayUsername={relayUsername}
        layoutSyncBusy={layoutSyncBusy}
        onRefreshCloudLayouts={onRefreshCloudLayouts}
        onRefreshHostSharedGroups={onRefreshHostSharedGroups}
        onOpenCloudLayout={onOpenCloudLayout}
        onOpenLocalProfile={onOpenLocalProfile}
        onOpenRelayLogin={onOpenRelayLogin}
        onOpenNewTab={onOpenNewTab}
        onOpenNewWindow={onOpenNewWindow}
        onOpenHostInNewWindow={onOpenHostInNewWindow}
        onOpenHostInFloatingPortal={onOpenHostInFloatingPortal}
        onOpenHostSession={onOpenHostSession}
        onCommitMultiPaneBatch={onCommitMultiPaneBatch}
      />
    ),
  }));

  return (
    <>
      <div
        data-testid="mac-pane-workbench-surface"
        className={splitVisible && !workbench.paneTreeRoot ? 'mac-flat-stage' : undefined}
        data-zoomed={Boolean(activeFullscreenPaneId)}
        style={{ position: 'relative', display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0, minWidth: 0, width: '100%', height: '100%' }}
      >
        <PaneStage
          platform={platform}
          splitVisible={splitVisible}
          slots={slots}
          splitTree={splitVisible ? workbench.paneTreeRoot ?? undefined : undefined}
          onSplitResize={handleTreePaneRatioChange}
          zoomedPaneId={activeFullscreenPaneId}
          onActivatePane={handleActivatePane}
          onPaneRatioChange={(event) => {
            setWorkbench((prev) => ({
              ...prev,
              workspace: resizePaneRatio(prev.workspace, event.sourcePaneId, event.targetPaneId, event.ratio),
            }));
          }}
        />
        {layoutPreviewRects && layoutPreviewRects.length > 0 ? (
          <div
            data-testid="mac-pane-layout-preview-overlay"
            style={{
              position: 'absolute',
              inset: 0,
              zIndex: 80,
              pointerEvents: 'none',
            }}
          >
            {layoutPreviewRects.map((rect) => (
              <div
                key={rect.paneId}
                data-testid={rect.isMovedTarget ? 'mac-pane-layout-preview-moved' : 'mac-pane-layout-preview-sibling'}
                data-preview-pane-id={rect.paneId}
                style={{
                  position: 'absolute',
                  left: `${(rect.left * 100).toFixed(3)}%`,
                  top: `${(rect.top * 100).toFixed(3)}%`,
                  width: `${(rect.width * 100).toFixed(3)}%`,
                  height: `${(rect.height * 100).toFixed(3)}%`,
                  padding: 4,
                  boxSizing: 'border-box',
                  transition: 'all 140ms cubic-bezier(0.2, 0, 0, 1)',
                }}
              >
                <div
                  style={{
                    width: '100%',
                    height: '100%',
                    borderRadius: 8,
                    boxSizing: 'border-box',
                    background: rect.isMovedTarget
                      ? 'rgba(59, 130, 246, 0.30)'
                      : 'rgba(15, 23, 42, 0.38)',
                    border: rect.isMovedTarget
                      ? '2px solid #38bdf8'
                      : '1.5px dashed rgba(148, 163, 184, 0.72)',
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: 4,
                    padding: 8,
                  }}
                >
                  <span
                    style={{
                      fontSize: 12,
                      fontWeight: 700,
                      color: rect.isMovedTarget ? '#eff6ff' : '#cbd5e1',
                      background: rect.isMovedTarget ? 'rgba(30, 64, 175, 0.92)' : 'rgba(15, 23, 42, 0.84)',
                      padding: '4px 10px',
                      borderRadius: 999,
                      maxWidth: '90%',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {rect.isMovedTarget
                      ? `${rect.title} · ${
                          dropPreview?.zone === 'up'
                            ? '上方分屏'
                            : dropPreview?.zone === 'down'
                              ? '下方分屏'
                              : dropPreview?.zone === 'left'
                                ? '左侧分屏'
                                : dropPreview?.zone === 'right'
                                  ? '右侧分屏'
                                  : '合并此格'
                        }`
                      : rect.title}
                  </span>
                </div>
              </div>
            ))}
          </div>
        ) : null}
      </div>
      {contextMenu && contextMenu.mode === 'split-surface' ? (
        <div
          ref={contextMenuRef}
          className="mac-pane-context-menu"
          data-testid="mac-stream-split-context-menu"
          style={{
            left: `min(${contextMenu.left}px, 100vw - var(--menu-width) - 4px)`,
            top: `min(${contextMenu.top}px, 100vh - var(--menu-height) - 4px)`,
          }}
          role="menu"
        >
          <button
            type="button"
            role="menuitem"
            data-testid="mac-stream-context-split-right"
            onClick={() => {
const current = contextMenu;
return (!current) ? (() => { return; })() : (() => {
setContextMenu(null);
handleSplitPaneDirect(current.paneId, 'right');
})();
}}
          >
            向右分屏
          </button>
          <button
            type="button"
            role="menuitem"
            data-testid="mac-stream-context-split-down"
            onClick={() => {
const current = contextMenu;
return (!current) ? (() => { return; })() : (() => {
setContextMenu(null);
handleSplitPaneDirect(current.paneId, 'down');
})();
}}
          >
            向下分屏
          </button>
          {onFloatPane ? (
            <button
              type="button"
              role="menuitem"
              data-testid="mac-stream-context-float"
              onClick={() => {
const current = contextMenu;
return (!current) ? (() => { return; })() : (() => {
setContextMenu(null);
const pane = workbench.workspace.panes.find((p) => p.id === current.paneId);
const tab = pane?.tabs.find((t) => t.id === current.tabId);
return (!tab || tab.kind === 'empty') ? (() => { return; })() : (() => {
const el = document.querySelector<HTMLElement>(`[data-pane-id="${current.paneId}"] .mac-terminal-surface`);
const rect = el?.getBoundingClientRect();
const resolved = resolveFloatingContentAspect({
                  slotWidth: tab.remoteStreamSlot?.origWidth,
                  slotHeight: tab.remoteStreamSlot?.origHeight,
                  domWidth: rect?.width,
                  domHeight: rect?.height,
                });
onFloatPane(current.paneId, {
                  tab,
                  aspectRatio: resolved.aspectRatio,
                  contentWidth: resolved.contentWidth,
                  contentHeight: resolved.contentHeight,
                  orientation: resolved.orientation,
                });
})();
})();
}}
            >
              弹出为独立浮窗
            </button>
          ) : null}
          <button
            type="button"
            role="menuitem"
            data-testid="mac-stream-context-close"
            onClick={() => {
const current = contextMenu;
return (!current) ? (() => { return; })() : (() => {
setContextMenu(null);
handleCloseTab(current.paneId, current.tabId);
})();
}}
          >
            关闭面板
          </button>
        </div>
      ) : contextMenu ? (
        <div
          ref={contextMenuRef}
          className="mac-pane-context-menu"
          data-testid="mac-pane-context-menu"
          style={{
            left: `min(${contextMenu.left}px, 100vw - var(--menu-width) - 4px)`,
            top: `min(${contextMenu.top}px, 100vh - var(--menu-height) - 4px)`,
          }}
          role="menu"
        >
          <button
            type="button"
            role="menuitem"
            data-testid="mac-pane-rename-tab"
            onClick={() => {
const current = contextMenu;
return (!current) ? (() => { return; })() : (() => {
setContextMenu(null);
handleRenameTab(current.paneId, current.tabId);
})();
}}
          >
            重命名面板 (Rename)
          </button>
          <button type="button" role="menuitem" data-testid="mac-pane-change-session" onClick={handleChangeContextSession}>
            Change session
          </button>
          {onFloatPane ? (
            <button
              type="button"
              role="menuitem"
              data-testid="mac-pane-context-float"
              onClick={() => {
const current = contextMenu;
return (!current) ? (() => { return; })() : (() => {
setContextMenu(null);
const pane = workbench.workspace.panes.find((p) => p.id === current.paneId);
const tab = pane?.tabs.find((t) => t.id === current.tabId);
return (!tab || tab.kind === 'empty') ? (() => { return; })() : (() => {
const el = document.querySelector<HTMLElement>(`[data-pane-id="${current.paneId}"] .mac-terminal-surface`);
const rect = el?.getBoundingClientRect();
const resolved = resolveFloatingContentAspect({
                  slotWidth: tab.remoteStreamSlot?.origWidth,
                  slotHeight: tab.remoteStreamSlot?.origHeight,
                  domWidth: rect?.width,
                  domHeight: rect?.height,
                });
onFloatPane(current.paneId, {
                  tab,
                  aspectRatio: resolved.aspectRatio,
                  contentWidth: resolved.contentWidth,
                  contentHeight: resolved.contentHeight,
                  orientation: resolved.orientation,
                });
})();
})();
}}
            >
              弹出为独立浮窗
            </button>
          ) : null}
          <button type="button" role="menuitem" data-testid="mac-pane-close" onClick={handleCloseContextPane}>
            关闭面板 (Close Pane)
          </button>
          {workbench.workspace.panes
            .filter((pane) => pane.id !== contextMenu.paneId)
            .map((pane, index) => {
              const numberLabel = moveTargetLookup.get(pane.id)
                ?? paneIndexLookup.get(pane.id)
                ?? index + 1;
              return (
                <button
                  key={pane.id}
                  type="button"
                  role="menuitem"
                  onClick={() => handleMoveContextTab(pane.id)}
                >
                  Move to P{numberLabel}
                </button>
              );
            })}
        </div>
      ) : null}
    </>
  );
}
