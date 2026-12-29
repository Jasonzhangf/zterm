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
import { DEFAULT_BRIDGE_PORT, PaneStage, extractCanonicalAppName, resolvePaneProfile, resizePaneRatio, setActivePane } from '@zterm/shared';
import type { MacPreStreamFloatingLaunchRequest } from './remote-window/MacRemoteWindowStage';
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
import { releaseMacRemoteStreamScope, type MacPanelDeliveryHandler, type MacQuickDropRequest } from './remote-window/MacRemoteWindowStage';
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
  onRequestExternalDrop?: (req: MacQuickDropRequest) => void;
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
  onOrbPane?: (paneId: string, info: {
    tab: MacWorkbenchTab;
    aspectRatio: number;
    contentWidth: number;
    contentHeight: number;
    orientation: FloatingContentOrientation;
  }) => void;
  isFloatingWindow?: boolean;
  floatingPinnedOnTop?: boolean;
  floatingAspectLabel?: string | null;
  floatingSwitcherOpen?: boolean;
  onToggleFloatingSwitcherMenu?: (open: boolean) => void;
  onToggleFloatingPinOnTop?: () => void;
  onMinimizeFloatingToOrb?: () => void;
  onExitFloating?: () => void;
  onPaneContentAspectChange?: (paneId: string, info: {
    aspectRatio: number;
    contentWidth: number;
    contentHeight: number;
    orientation: FloatingContentOrientation;
    label: string;
    isSmallAppTarget?: boolean;
    appScaleMode?: 'actual' | 'fit';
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
  onOpenHostInFloatingWindow?: (host: Host, mode: MacBindPaneHostMode) => void;
  onLaunchTargetInFloatingWindow?: (paneId: string, tabId: string, request: MacPreStreamFloatingLaunchRequest) => void;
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

export function resolveMacSmallAppPanelStyle(
  natural: {
    width: number;
    height: number;
    isSmallAppTarget: boolean;
    appScaleMode: 'actual' | 'fit';
  } | undefined,
  options: { paneFullscreen: boolean; isFloatingWindow: boolean; chromeHeight?: number },
): { width: string; height: string; maxWidth: number; maxHeight: number } | null {
  const chrome = options.chromeHeight ?? 36;
  return natural
    && natural.isSmallAppTarget
    && natural.appScaleMode !== 'fit'
    && !options.paneFullscreen
    && !options.isFloatingWindow
    && natural.width > 0
    && natural.height > 0
    ? {
        width: `min(100%, ${natural.width}px)`,
        height: `min(100%, ${natural.height + chrome}px)`,
        maxWidth: natural.width,
        maxHeight: natural.height + chrome,
      }
    : null;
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
  pausedTabIds,
  onResumePausedTab,
  onBindPaneHost,
  onSplitAndBindPaneHost,
  onOpenFiles,
  onOpenTransferHub,
  globalNetworkPriority,
  onGlobalNetworkPriorityChange,
  onRegisterPaneDelivery,
  onRequestExternalDrop,
  windowFullScreen = false,
  onSetWindowFullScreen,
  onFloatPane,
  onOrbPane,
  isFloatingWindow = false,
  floatingPinnedOnTop = true,
  floatingAspectLabel = null,
  floatingSwitcherOpen = false,
  onToggleFloatingSwitcherMenu,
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
  onOpenHostInFloatingWindow,
  onLaunchTargetInFloatingWindow,
  onOpenHostSession,
  onCommitMultiPaneBatch,
}: MacPaneWorkbenchProps) {
  const retainedStreamScopes = useRef(new Set<string>());
  useLayoutEffect(() => {
    const nextScopes = listWorkbenchRemoteStreamScopes(workbench, hosts);
    for (const scope of retainedStreamScopes.current) if ((!nextScopes.has(scope))) releaseMacRemoteStreamScope(scope);
    retainedStreamScopes.current = nextScopes;
  }, [hosts, workbench]);
  useLayoutEffect(() => () => {
    for (const scope of retainedStreamScopes.current) releaseMacRemoteStreamScope(scope);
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
  const [pinchAddBarOpen, setPinchAddBarOpen] = useState(false);
  const [addWindowOpen, setAddWindowOpen] = useState(false);
  const [addWindowHostId, setAddWindowHostId] = useState<string>('');
  const [addWindowFloating, setAddWindowFloating] = useState(false);
  const [paneNaturalSizeById, setPaneNaturalSizeById] = useState<Record<string, {
    width: number;
    height: number;
    isSmallAppTarget: boolean;
    appScaleMode: 'actual' | 'fit';
  }>>({});
  const handlePaneContentAspectReported = useCallback((paneId: string, info: {
    aspectRatio: number;
    contentWidth: number;
    contentHeight: number;
    orientation: FloatingContentOrientation;
    label: string;
    isSmallAppTarget?: boolean;
    appScaleMode?: 'actual' | 'fit';
  }) => {
    const nextIsSmall = Boolean(info.isSmallAppTarget);
    const nextScaleMode = info.appScaleMode ?? 'actual';
    const nextW = Math.round(info.contentWidth);
    const nextH = Math.round(info.contentHeight);
    setPaneNaturalSizeById((prev) => {
      const existing = prev[paneId];
      return existing
        && existing.width === nextW
        && existing.height === nextH
        && existing.isSmallAppTarget === nextIsSmall
        && existing.appScaleMode === nextScaleMode
        ? prev
        : {
            ...prev,
            [paneId]: { width: nextW, height: nextH, isSmallAppTarget: nextIsSmall, appScaleMode: nextScaleMode },
          };
    });
    onPaneContentAspectChange?.(paneId, info);
  }, [onPaneContentAspectChange]);
  const selectedAddWindowHost = hosts.find((h) => h.id === addWindowHostId) ?? preferredHost ?? hosts[0] ?? null;
  const openAddWindowFlow = useCallback(() => {
    !addWindowHostId && (preferredHost?.id ?? hosts[0]?.id) && setAddWindowHostId(preferredHost?.id ?? hosts[0]!.id);
    setAddWindowOpen(true);
  }, [addWindowHostId, hosts, preferredHost]);
  const submitAddWindowTarget = useCallback((mode: MacBindPaneHostMode) => {
    selectedAddWindowHost && (() => {
      addWindowFloating && onOpenHostInFloatingWindow
        ? onOpenHostInFloatingWindow(selectedAddWindowHost, mode)
        : onSplitAndBindPaneHost?.(workbench.workspace.activePaneId, selectedAddWindowHost, mode);
      setAddWindowOpen(false);
    })();
  }, [addWindowFloating, onOpenHostInFloatingWindow, onSplitAndBindPaneHost, selectedAddWindowHost, workbench.workspace.activePaneId]);
  const activeFullscreenPaneId = fullscreenPaneId === activePaneId ? activePaneId : null;
  const prevWindowFullScreenRef = useRef(windowFullScreen);
  useEffect(() => {
        if ((fullscreenPaneId !== activeFullscreenPaneId)) setFullscreenPaneId(null);
  }, [fullscreenPaneId, activeFullscreenPaneId]);
  useEffect(() => {
        if ((prevWindowFullScreenRef.current && !windowFullScreen && fullscreenPaneId !== null)) setFullscreenPaneId(null);
    prevWindowFullScreenRef.current = windowFullScreen;
  }, [windowFullScreen, fullscreenPaneId]);
  const handleTogglePaneFullscreen = useCallback((paneId: string) => {
if ((fullscreenPaneId === paneId)) {
setFullscreenPaneId(null);
onSetWindowFullScreen?.(false);
return;
}
handleActivatePane(paneId);
setFullscreenPaneId(paneId);
onSetWindowFullScreen?.(true);
return undefined;
}, [fullscreenPaneId, handleActivatePane, onSetWindowFullScreen]);
  useEffect(() => {
if ((!activeFullscreenPaneId)) return undefined;
const restoreOnEscape = (event: KeyboardEvent) => {
            if ((event.key === 'Escape' && !event.defaultPrevented)) {
        setFullscreenPaneId(null);
        onSetWindowFullScreen?.(false);
      }
    };
window.addEventListener('keydown', restoreOnEscape);
return () => window.removeEventListener('keydown', restoreOnEscape);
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

  const layoutPreviewRects = useMemo(() => (!dragSession || !dropPreview) ? (null) : (previewPaneDockLayout(
      workbench,
      dragSession.sourcePaneId,
      dragSession.sourceTabId,
      dropPreview.targetPaneId,
      dropPreview.zone,
    )), [workbench, dragSession, dropPreview]);

  useEffect(() => {
if ((!contextMenu)) return undefined;
const dismissOnPointerDown = (event: PointerEvent) => {
const target = event.target;
if ((target instanceof Node && contextMenuRef.current?.contains(target))) return undefined;
setContextMenu(null);
return undefined;
};
const dismissOnEscape = (event: KeyboardEvent) => {
            if ((event.key === 'Escape')) setContextMenu(null);
    };
window.addEventListener('pointerdown', dismissOnPointerDown, true);
window.addEventListener('keydown', dismissOnEscape);
return () => {
      window.removeEventListener('pointerdown', dismissOnPointerDown, true);
      window.removeEventListener('keydown', dismissOnEscape);
    };
}, [contextMenu]);

  useEffect(() => {
if ((!contextMenu)) return undefined;
const stillExists = workbench.workspace.panes.some((pane) => (
      pane.id === contextMenu.paneId && pane.tabs.some((tab) => tab.id === contextMenu.tabId)
    ));
if ((!stillExists)) setContextMenu(null);
return undefined;
}, [contextMenu, workbench.workspace.panes]);

  const handleSelectTab = useCallback((paneId: string, tabId: string) => {
    setWorkbench((prev) => activateTab(prev, tabId, paneId));
  }, [setWorkbench]);

  const handleCloseTab = useCallback((paneId: string, tabId: string) => {
    setWorkbench((prev) => (!prev.workspace.panes.some((pane) => pane.id === paneId && pane.tabs.some((tab) => tab.id === tabId))) ? (prev) : (closeTab(prev, tabId)));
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
if ((!tab)) return undefined;
setRenamingPaneTab({ paneId, tabId, title: tab.title });
return undefined;
}, [workbench.workspace.panes]);

  const handleCommitRenamePaneTab = useCallback(() => {
if ((!renamingPaneTab)) return undefined;
const { paneId, tabId, title } = renamingPaneTab;
setRenamingPaneTab(null);
if ((title.trim())) setWorkbench((prev) => renamePaneTab(prev, paneId, tabId, title));
return undefined;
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
      if ((!hostKey)) { continue __policyT1; }
      const record = extractSharedGroupLayoutRecord(state, primary.id, hostKey!);
            if ((record)) saveMacSharedGroupLayout(record);
    }
  }, []);

  const handleRemoteTiledSlotsChange = useCallback((
    paneId: string,
    tabId: string,
    slots: NonNullable<MacWorkbenchTab['remoteStreamSlot']>[],
  ) => {
    setWorkbench((prev) => {
const sourceTab = prev.workspace.panes.find((p) => p.id === paneId)?.tabs.find((t) => t.id === tabId);
if ((resolveMacRemoteStreamSourceKind(sourceTab) !== 'group')) return prev;
const hostKey = resolveSharedGroupHostKey(sourceTab);
const savedLayout = hostKey ? loadMacSharedGroupLayout(hostKey) : null;
const next = syncRemoteTiledPanels(prev, paneId, tabId, slots, savedLayout);
if ((next !== prev && slots.length >= 2)) persistSharedGroupLayouts(next, tabId);
return next;
});
  }, [persistSharedGroupLayouts, setWorkbench]);

  const handleToggleSplitDirection = useCallback((paneId: string) => {
    setWorkbench((prev) => {
      const next = togglePaneSplitDirection(prev, paneId);
            if ((next !== prev)) persistSharedGroupLayouts(next);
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
return (!target) ? (prev) : (openDedicatedRemoteStreamTab(prev, target, hosts, {
        persistedHostId: tab?.persistedHostId,
        mode,
        targetId: appTarget?.targetId,
        appTitle: appTarget?.title,
      }));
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
if ((!pane || !tab)) return prev;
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
if ((kind === 'tui')) {
handleEmptyPaneClick(paneId);
return;
}
if ((kind === 'local-shell')) {
const isWindowsHost = typeof navigator !== 'undefined' && /win/i.test(navigator.platform || navigator.userAgent);
const sessionName = `zterm-local-${Date.now().toString(36).slice(-5)}`;
if ((isWindowsHost)) {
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
}
else setWorkbench((prev) => setPaneContentTab(prev, paneId, createLocalTmuxTab(sessionName)));
return;
}
if ((kind === 'web')) {
setWorkbench((prev) => setPaneContentTab(prev, paneId, createWebTab('https://www.google.com', 'Web')));
return;
}
const existingTab = workbench.workspace.panes
      .flatMap((p) => p.tabs)
      .find((t) => Boolean(resolveTabTarget(t, hosts)));
const existingTarget = existingTab ? resolveTabTarget(existingTab, hosts) : undefined;
const fallbackHost = preferredHost ?? hosts[0];
if ((fallbackHost)) {
const existingPrimary = workbench.workspace.panes
        .flatMap((p) => p.tabs)
        .find((t) => {
if ((t.kind !== 'remote-stream' || t.remoteStreamSourceKey)) return false;
if ((t.persistedHostId === fallbackHost.id)) return true;
const tt = resolveTabTarget(t, hosts);
return tt?.bridgeHost === fallbackHost.bridgeHost && tt?.bridgePort === fallbackHost.bridgePort;
});
if ((existingPrimary)) {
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
}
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
}
if ((existingTarget)) {
setWorkbench((prev) => setPaneContentTab(
  prev,
  paneId,
  createRemoteStreamTab(existingTarget, existingTab?.persistedHostId, { sourceKind: 'fullscreen' }),
));
return;
}
handleEmptyPaneClick(paneId);
return undefined;
}, [handleEmptyPaneClick, hosts, setWorkbench, workbench.workspace.panes]);

  const handleSplitPaneDirect = useCallback((paneId: string, direction: MacPaneSplitDirection) => {
    setContextMenu(null);
    setWorkbench((prev) => splitPaneInDirection(prev, paneId, direction));
  }, [setWorkbench]);

  const handleSplitAndBindPaneHost = useCallback((paneId: string, host: Host, mode: MacBindPaneHostMode) => {
setContextMenu(null);
if ((onSplitAndBindPaneHost)) {
onSplitAndBindPaneHost(paneId, host, mode);
return;
}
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
return undefined;
}, [onSplitAndBindPaneHost, setWorkbench]);

  const handleSplitContextPane = useCallback((direction: MacPaneSplitDirection) => {
const current = contextMenu;
if ((!current)) return undefined;
setContextMenu(null);
setWorkbench((prev) => splitPaneInDirection(prev, current.paneId, direction));
return undefined;
}, [contextMenu, setWorkbench]);

  const handleCloseContextPane = useCallback(() => {
const current = contextMenu;
if ((!current)) return undefined;
setContextMenu(null);
setWorkbench((prev) => closeWorkspacePane(prev, current.paneId));
return undefined;
}, [contextMenu, setWorkbench]);

  const handleChangeContextSession = useCallback(() => {
const current = contextMenu;
if ((!current)) return undefined;
setContextMenu(null);
setWorkbench((prev) => beginPendingSessionReplacement(prev, current.paneId, current.tabId));
return undefined;
}, [contextMenu, setWorkbench]);

  const handleMoveContextTab = useCallback((targetPaneId: string) => {
const current = contextMenu;
if ((!current)) return undefined;
setContextMenu(null);
setWorkbench((prev) => moveTabToPane(prev, current.paneId, current.tabId, targetPaneId));
return undefined;
}, [contextMenu, setWorkbench]);

  const paneIndexLookup = useMemo(() => {
    const map = new Map<string, number>();
        if ((workbench.paneTreeRoot)) {
      const numbers = resolveSplitTreePaneNumbers({
        tree: workbench.paneTreeRoot,
        activePaneId: workbench.workspace.activePaneId,
      });
      for (const { paneId, index } of numbers) map.set(paneId, index);
    }
    else workbench.workspace.panes.forEach((pane, index) => {
        map.set(pane.id, index + 1);
      });
    return map;
  }, [workbench.paneTreeRoot, workbench.workspace.activePaneId, workbench.workspace.panes]);

  const handleTreePaneRatioChange = useCallback((splitNodeId: string, ratio: number) => {
    setWorkbench((prev) => {
if ((!prev.paneTreeRoot)) return prev;
const next = resizeSplitTreeWorkspace(
        { tree: prev.paneTreeRoot, activePaneId: prev.workspace.activePaneId },
        splitNodeId,
        ratio,
      );
const updated = { ...prev, paneTreeRoot: next.tree };
persistSharedGroupLayouts(updated);
return updated;
});
  }, [persistSharedGroupLayouts, setWorkbench]);

  const moveTargetLookup = useMemo(() => (!workbench.paneTreeRoot) ? (new Map<string, number>()) : (new Map(
      listSplitTreePaneIds(workbench.paneTreeRoot).map((paneId, index) => [paneId, index + 1]),
    )), [workbench.paneTreeRoot]);

  const slots: PaneSlotDefinition[] = workbench.workspace.panes.map((pane, index) => {
    const natural = paneNaturalSizeById[pane.id];
    const smallAppPanelStyle = resolveMacSmallAppPanelStyle(natural, {
      paneFullscreen: activeFullscreenPaneId === pane.id,
      isFloatingWindow,
      chromeHeight: 36,
    });
    const panelNode = (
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
        onOrbPane={onOrbPane}
        isFloatingWindow={isFloatingWindow}
        floatingPinnedOnTop={floatingPinnedOnTop}
        floatingAspectLabel={floatingAspectLabel}
        onToggleFloatingPinOnTop={onToggleFloatingPinOnTop}
        onMinimizeFloatingToOrb={onMinimizeFloatingToOrb}
        onExitFloating={onExitFloating}
        onPaneContentAspectChange={handlePaneContentAspectReported}
        paneFullscreen={activeFullscreenPaneId === pane.id}
        onOpenFiles={onOpenFiles}
        onOpenTransferHub={onOpenTransferHub}
        globalNetworkPriority={globalNetworkPriority}
        onGlobalNetworkPriorityChange={onGlobalNetworkPriorityChange}
        onRegisterDeliveryHandler={onRegisterPaneDelivery}
        onRequestExternalDrop={onRequestExternalDrop}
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
        switcherMenuOpen={
          isFloatingWindow && onToggleFloatingSwitcherMenu && pane.id === workbench.workspace.activePaneId
            ? floatingSwitcherOpen
            : openSwitcherPaneId === pane.id
        }
        onToggleSwitcherMenu={(open) => (
          isFloatingWindow && onToggleFloatingSwitcherMenu && pane.id === workbench.workspace.activePaneId
            ? onToggleFloatingSwitcherMenu(open)
            : handleToggleSwitcherPane(pane.id, open)
        )}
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
        onOpenHostInFloatingWindow={onOpenHostInFloatingWindow}
        onLaunchTargetInFloatingWindow={onLaunchTargetInFloatingWindow}
        onOpenHostSession={onOpenHostSession}
        onCommitMultiPaneBatch={onCommitMultiPaneBatch}
      />
    );
    return {
      id: pane.id,
      title: `Pane ${index + 1}`,
      size: pane.size,
      isActive: pane.id === workbench.workspace.activePaneId,
      tabIds: pane.tabs.map((t) => t.id),
      activeTabId: pane.activeTabId,
      render: () => smallAppPanelStyle ? (
        <div
          style={{
            display: 'flex',
            width: '100%',
            height: '100%',
            alignItems: 'center',
            justifyContent: 'center',
            overflow: 'auto',
          }}
        >
          <div
            data-small-app-panel="true"
            data-testid={`mac-small-app-panel-${pane.id}`}
            style={{
              width: smallAppPanelStyle.width,
              height: smallAppPanelStyle.height,
              maxWidth: smallAppPanelStyle.maxWidth,
              maxHeight: smallAppPanelStyle.maxHeight,
              margin: 'auto',
              display: 'flex',
              flexDirection: 'column',
              borderRadius: 8,
              overflow: 'hidden',
              border: '1px solid rgba(148, 163, 184, 0.28)',
              flexShrink: 0,
            }}
          >
            {panelNode}
          </div>
        </div>
      ) : panelNode,
    };
  });

  return (
    <>
      <div
        data-testid="mac-pane-workbench-surface"
        className={splitVisible && !workbench.paneTreeRoot ? 'mac-flat-stage' : undefined}
        data-zoomed={Boolean(activeFullscreenPaneId)}
        onWheel={(event) => {
          event.ctrlKey && event.deltaY > 12 && setPinchAddBarOpen(true);
          event.ctrlKey && event.deltaY < -12 && pinchAddBarOpen && setPinchAddBarOpen(false);
        }}
        style={{ position: 'relative', display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0, minWidth: 0, width: '100%', height: '100%' }}
      >
        {pinchAddBarOpen ? (
          <div
            data-testid="mac-stage-pinch-add-bar"
            role="toolbar"
            aria-label="排版快捷栏"
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 8,
              padding: '6px 12px',
              background: 'color-mix(in srgb, var(--shell-panelBg, #111827) 94%, transparent)',
              borderBottom: '1px solid rgba(148, 163, 184, 0.24)',
              flexShrink: 0,
              zIndex: 40,
            }}
          >
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <span
                data-testid="mac-stage-layout-mode-pill"
                style={{ fontSize: 12, fontWeight: 600, color: 'var(--shell-panelMuted, #94a3b8)' }}
              >
                {workbench.workspace.panes.length > 1 ? `多窗口 (${workbench.workspace.panes.length})` : '单窗口'}
              </span>
              <button
                type="button"
                className="mac-primary-button"
                data-testid="mac-stage-pinch-add-button"
                onClick={openAddWindowFlow}
                style={{ fontSize: 12, minHeight: 26, padding: '2px 10px' }}
              >
                ＋ 添加窗口
              </button>
              {layoutProfiles && layoutProfiles.length > 0 && onOpenLocalProfile
                ? layoutProfiles.slice(0, 3).map((profile) => (
                    <button
                      key={profile.id}
                      type="button"
                      className="mac-secondary-button"
                      data-testid={`mac-stage-restore-profile-${profile.id}`}
                      onClick={() => {
                        onOpenLocalProfile(profile.id);
                        setPinchAddBarOpen(false);
                      }}
                      style={{ fontSize: 11, minHeight: 24, padding: '2px 8px' }}
                    >
                      恢复：{profile.name}
                    </button>
                  ))
                : null}
            </div>
            <button
              type="button"
              className="mac-secondary-button"
              data-testid="mac-stage-pinch-add-done"
              onClick={() => {
                setAddWindowOpen(false);
                setPinchAddBarOpen(false);
              }}
              style={{ fontSize: 11, minHeight: 24, padding: '2px 8px' }}
            >
              完成
            </button>
          </div>
        ) : null}
        {addWindowOpen ? (
          <div
            data-testid="mac-add-window-popover"
            role="dialog"
            aria-label="添加窗口"
            style={{
              position: 'absolute',
              top: 44,
              left: 12,
              zIndex: 90,
              width: 'min(420px, calc(100% - 24px))',
              padding: 12,
              borderRadius: 10,
              background: 'var(--shell-panelBg, #111827)',
              border: '1px solid rgba(148, 163, 184, 0.32)',
              display: 'flex',
              flexDirection: 'column',
              gap: 10,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--shell-panelText, #e5e7eb)' }}>
                添加窗口
              </span>
              <button
                type="button"
                className="mac-secondary-button"
                onClick={() => setAddWindowOpen(false)}
                style={{ fontSize: 11, minHeight: 22, padding: '2px 6px' }}
              >
                关闭
              </button>
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <span style={{ fontSize: 11, color: 'var(--shell-panelMuted, #94a3b8)' }}>1. 选择机器</span>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                {hosts.map((h) => (
                  <button
                    key={h.id}
                    type="button"
                    data-testid={`mac-add-window-host-${h.id}`}
                    className={selectedAddWindowHost?.id === h.id ? 'mac-primary-button' : 'mac-secondary-button'}
                    aria-pressed={selectedAddWindowHost?.id === h.id}
                    onClick={() => setAddWindowHostId(h.id)}
                    style={{ fontSize: 11, minHeight: 24, padding: '2px 8px' }}
                  >
                    {h.name || h.bridgeHost}
                  </button>
                ))}
              </div>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
              <span style={{ fontSize: 11, color: 'var(--shell-panelMuted, #94a3b8)' }}>2. 是否浮窗</span>
              <button
                type="button"
                data-testid="mac-add-window-floating-toggle"
                className={addWindowFloating ? 'mac-primary-button' : 'mac-secondary-button'}
                aria-pressed={addWindowFloating}
                onClick={() => setAddWindowFloating((v) => !v)}
                style={{ fontSize: 11, minHeight: 24, padding: '2px 10px' }}
              >
                {addWindowFloating ? '独立浮窗' : '嵌入当前排版'}
              </button>
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <span style={{ fontSize: 11, color: 'var(--shell-panelMuted, #94a3b8)' }}>3. 选择目标</span>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                <button
                  type="button"
                  data-testid="mac-add-window-target-app"
                  className="mac-primary-button"
                  disabled={!selectedAddWindowHost}
                  onClick={() => submitAddWindowTarget('stream:standalone')}
                  style={{ fontSize: 11, minHeight: 26, padding: '2px 10px' }}
                >
                  应用 / 虚拟屏
                </button>
                <button
                  type="button"
                  data-testid="mac-add-window-target-fullscreen"
                  className="mac-secondary-button"
                  disabled={!selectedAddWindowHost}
                  onClick={() => submitAddWindowTarget('stream:fullscreen')}
                  style={{ fontSize: 11, minHeight: 26, padding: '2px 10px' }}
                >
                  全屏桌面
                </button>
                <button
                  type="button"
                  data-testid="mac-add-window-target-tui"
                  className="mac-secondary-button"
                  disabled={!selectedAddWindowHost}
                  onClick={() => submitAddWindowTarget('tui')}
                  style={{ fontSize: 11, minHeight: 26, padding: '2px 10px' }}
                >
                  终端 TUI
                </button>
              </div>
            </div>
          </div>
        ) : null}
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
                      ? '2px solid var(--shell-panelMuted)'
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
                      fontWeight: 600,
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
if ((!current)) return undefined;
setContextMenu(null);
handleSplitPaneDirect(current.paneId, 'right');
return undefined;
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
if ((!current)) return undefined;
setContextMenu(null);
handleSplitPaneDirect(current.paneId, 'down');
return undefined;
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
if ((!current)) return undefined;
setContextMenu(null);
const pane = workbench.workspace.panes.find((p) => p.id === current.paneId);
const tab = pane?.tabs.find((t) => t.id === current.tabId);
if ((!tab || tab.kind === 'empty')) return undefined;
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
return undefined;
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
if ((!current)) return undefined;
setContextMenu(null);
handleCloseTab(current.paneId, current.tabId);
return undefined;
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
if ((!current)) return undefined;
setContextMenu(null);
handleRenameTab(current.paneId, current.tabId);
return undefined;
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
if ((!current)) return undefined;
setContextMenu(null);
const pane = workbench.workspace.panes.find((p) => p.id === current.paneId);
const tab = pane?.tabs.find((t) => t.id === current.tabId);
if ((!tab || tab.kind === 'empty')) return undefined;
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
return undefined;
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
