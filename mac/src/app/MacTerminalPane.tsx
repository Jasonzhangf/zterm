import { MAC_PANE_TAB_BAR_VISIBILITY_RULES } from './MacTerminalPane.tables.generated';
// @policy-pep
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { TerminalTabWizardAction as TabAction, TerminalTabWizardStep as TabStep, stepWorkspaceNewTab } from '@zterm/shared/workspace/terminal-tab-wizard';
import {
  DEFAULT_BRIDGE_PORT,
  MacTerminalView,
  PaneTabs,
  REMOTE_WINDOW_STAGE_FONT_TIERS,
  VIRTUAL_DISPLAY_RESOLUTION_PRESETS,
  isDesktopDisplayTarget,
  readSelectedStageFontTier,
  readStageFontTierConfig,
  resolveUiSurfaceLayout,
  supportsRemoteWindowHost,
  validateVirtualDisplayDimensions,
  type BridgeSettings,
  type Host,
  type HostStreamControlField,
  type PanePlatform,
  type PaneProfile,
  type PaneTabDescriptor,
  type RemoteWindowResolutionMode,
  type RemoteWindowStageFontTierConfig,
  type RemoteWindowStageFontTierId,
  type RemoteWindowStreamTargetManifest,
  type WorkspacePane,
} from '@zterm/shared';
import { decideWorkspaceExact } from '@zterm/shared/workspace/workspace-policy-wasm';
import {
  resolveMacPaneHeaderActionSpec,
  resolveMacPaneSwitcherPolicy,
  resolveMacPaneSwitcherTierSpec,
  type MacPaneSwitcherTier,
} from './operators/mac-pane-header-policy';
import { filterOnlineStreamableHosts, type MacLocalHostIdentity } from './operators/mac-host-visibility-policy';
import {
  resolveLocalTmuxSessionName,
  resolveTabRuntimeKey,
  buildMacRemoteStreamScope,
  resolveMacTabRemoteStreamScope,
  resolveTabTarget,
  type MacPaneSplitDirection,
  type MacRemoteStreamAppDescriptor,
  type MacWorkbenchTab,
} from './workbench';
import {
  MacRemoteWindowStage,
  type MacPreStreamFloatingLaunchRequest,
  releaseMacRemoteStreamScope,
  resolveTargetActiveGroupStatus,
  type MacPanelDeliveryHandler,
  type MacQuickDropRequest,
  type MacPanelTargetMenuState,
  type MacRemoteTiledSlotProp,
} from './remote-window/MacRemoteWindowStage';
import type { MacRemoteWindowRoutePolicy } from './remote-window/MacRemoteWindowClient';
import { PanelDropOverlay } from '../components/PanelDropOverlay';
import { uploadFileToRemoteDownloads } from './remote-window/mac-remote-window-stage-helpers';
import { usePanelDropAndPaste } from './remote-window/usePanelDropAndPaste';
import { MacPanelScreenshot, type PanelScreenshotStream } from './MacPanelScreenshot';
import { MinimalIcon } from '../components/MinimalIcon';
import { useMacRuntimeState, type MacRuntimeRegistry } from './runtime/MacRuntimeRegistry';
import { MacNewTabHome } from './workspace/MacNewTabHome';
import {
  resolveMacRemoteStreamSourceKind,
  type MacBindPaneHostMode,
  type MacRemoteStreamSourceKind,
} from '../operators/mac-source-policy';
import type { MacLayoutProfile } from './workspace/layout-profile-operator';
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
import {
  PANE_DOCK_CONFIG,
  resolvePaneDropPreviewStyle,
  resolvePaneDropZone,
  type PaneDropZone,
} from './workspace/pane-dock-operator';
import {
  DEFAULT_MAC_PANE_MICRO_HEADER_POLICY,
  MAC_DUAL_COLUMN_SWITCHER_ROUTE_CHIPS,
  MAC_DUAL_SWITCHER_ROUTE_TABLE,
  MAC_PANE_MICRO_HEADER_PROJECTION_CHIPS,
  type MacDualSwitcherItemKind,
  type MacDualSwitcherPlacementIntent,
} from '../operators/mac-ui-hierarchy-chips';


export function resolveMacPaneInnerTabBarVisible(
  splitVisible: boolean,
  isSoloRemoteStream: boolean,
): boolean {
  return decideWorkspaceExact(MAC_PANE_TAB_BAR_VISIBILITY_RULES, {
    splitVisible,
    isSoloRemoteStream,
  }).showInnerTabBar;
}

const STAGE_WINDOW_DIM_RULES = Object.freeze([
  { check: (w: number, h: number) => !Number.isFinite(w) || !Number.isFinite(h), message: '请输入有效的宽和高' },
  { check: (w: number, _h: number) => w < 240 || w > 2400, message: '宽度范围 240–2400 px' },
  { check: (_w: number, h: number) => h < 288 || h > 2880, message: '高度范围 288–2880 px' },
]);

function validateStageWindowDimensions(width: number, height: number): string | null {
  return STAGE_WINDOW_DIM_RULES.find((rule) => rule.check(width, height))?.message ?? null;
}

export const MAC_TAB_RENAME_KEY_ACTION_TABLE: Readonly<
  Record<string, (actions: { commit: () => void; cancel: () => void }) => void>
> = Object.freeze({
  Enter: ({ commit }) => commit(),
  Escape: ({ cancel }) => cancel(),
});

export const MAC_PANE_DRAG_HIT_TRANSITION_TABLE = Object.freeze([
  {
    id: 'dragOver',
    when: <THit,>(hit: THit | null, _prevHit: THit | null) => hit !== null,
    run: <THit extends { targetPaneId: string; zone: unknown }>(
      hit: THit | null,
      _prevHit: THit | null,
      cb: { over?: (id: string, zone: THit['zone']) => void; leave?: (id: string) => void },
    ) => { if ((hit)) { cb.over?.(hit.targetPaneId, hit.zone); } },
  },
  {
    id: 'dragLeave',
    when: <THit,>(hit: THit | null, prevHit: THit | null) => hit === null && prevHit !== null,
    run: <THit extends { targetPaneId: string; zone: unknown }>(
      _hit: THit | null,
      prevHit: THit | null,
      cb: { over?: (id: string, zone: THit['zone']) => void; leave?: (id: string) => void },
    ) => { if ((prevHit)) { cb.leave?.(prevHit.targetPaneId); } },
  },
] as const);

export function MacTerminalPane({
  pane,
  paneIndex,
  isActivePane,
  hosts,
  platform,
  profile,
  runtimeRegistry,
  bridgeSettings,
  onSelectTab,
  onCloseTab,
  onActivatePane,
  onContextMenuTab,
  onNonRenderedContextMenu,
  onRenameTab,
  onEmptyPaneClick,
  onSelectPaneContent,
  onSplitPane,
  onTogglePaneFullscreen,
  onFloatPane,
  onOrbPane,
  isFloatingWindow = false,
  floatingPinnedOnTop = true,
  floatingAspectLabel = null,
  onToggleFloatingPinOnTop,
  onMinimizeFloatingToOrb,
  onExitFloating,
  onPaneContentAspectChange,
  paneFullscreen = false,
  onOpenFiles,
  onOpenTransferHub,
  globalNetworkPriority,
  onGlobalNetworkPriorityChange,
  onRegisterDeliveryHandler,
  onRequestExternalDrop,
  pausedTabIds,
  onResumePausedTab,
  onBindPaneHost,
  onSplitAndBindPaneHost,
  onAutoTitleTab,
  onRemoteStreamTargetChange,
  onRemoteTiledSlotsChange,
  onToggleSplitDirection,
  onOpenDedicatedStreamTab,
  onOpenStandaloneAppPanels,
  onDetachPanelStandaloneApp,
  onRejoinPanelCombinedGroup,
  onAssignPanelAppTarget,
  renamingTab,
  onRenamingTabTitleChange,
  onCommitRenameTab,
  onCancelRenameTab,
  splitVisible,
  switcherMenuOpen,
  onToggleSwitcherMenu,
  dropZone,
  isBeingDragged,
  onDragStartTab,
  onDragEndTab,
  onPaneDragOver,
  onPaneDragLeave,
  onPaneDrop,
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
}: {
  pane: WorkspacePane<MacWorkbenchTab>;
  paneIndex: number;
  isActivePane: boolean;
  hosts: Host[];
  platform: PanePlatform;
  profile: PaneProfile;
  runtimeRegistry: MacRuntimeRegistry;
  bridgeSettings: BridgeSettings;
  onSelectTab: (paneId: string, tabId: string) => void;
  onCloseTab: (paneId: string, tabId: string) => void;
  onActivatePane: (paneId: string) => void;
  onContextMenuTab: (paneId: string, tabId: string, anchor: { left: number; top: number }) => void;
  onNonRenderedContextMenu?: (paneId: string, tabId: string, anchor: { left: number; top: number }) => void;
  onRenameTab: (paneId: string, tabId: string) => void;
  onEmptyPaneClick: (paneId: string) => void;
  onSelectPaneContent: (paneId: string, kind: 'tui' | 'remote-stream' | 'web' | 'local-shell') => void;
  onSplitPane: (paneId: string, direction: MacPaneSplitDirection) => void;
  onTogglePaneFullscreen?: (paneId: string) => void;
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
  paneFullscreen?: boolean;
  onOpenFiles?: () => void;
  onOpenTransferHub?: () => void;
  globalNetworkPriority?: { primaryNetwork: 'lan' | 'wan'; updatedAtMs: number } | null;
  onGlobalNetworkPriorityChange?: (primaryNetwork: 'lan' | 'wan', updatedAtMs: number) => void;
  onRegisterDeliveryHandler?: (paneId: string, handler: MacPanelDeliveryHandler | null) => void;
  onRequestExternalDrop?: (req: MacQuickDropRequest) => void;
  pausedTabIds?: ReadonlySet<string>;
  onResumePausedTab?: (tabId: string) => void;
  onBindPaneHost?: (paneId: string, host: Host, mode: MacBindPaneHostMode) => boolean | void;
  onSplitAndBindPaneHost?: (paneId: string, host: Host, mode: MacBindPaneHostMode) => void;
  onAutoTitleTab?: (paneId: string, tabId: string, title: string) => void;
  onRemoteStreamTargetChange?: (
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
  ) => void;
  onRemoteTiledSlotsChange?: (paneId: string, tabId: string, slots: MacRemoteTiledSlotProp[]) => void;
  onToggleSplitDirection?: (paneId: string) => void;
  onOpenDedicatedStreamTab?: (
    paneId: string,
    tabId: string,
    mode: 'desktop' | 'fullscreen-app',
    appTarget?: { targetId: string; title: string },
  ) => void;
  onOpenStandaloneAppPanels?: (
    paneId: string,
    tabId: string,
    apps: ReadonlyArray<{ targetId: string; title: string; appName?: string; appBundleId?: string }>,
  ) => void;
  onDetachPanelStandaloneApp?: (
    paneId: string,
    tabId: string,
    target: RemoteWindowStreamTargetManifest,
  ) => void;
  onRejoinPanelCombinedGroup?: (
    paneId: string,
    tabId: string,
    target: RemoteWindowStreamTargetManifest,
  ) => void;
  onAssignPanelAppTarget?: (paneId: string, tabId: string, slot: MacRemoteTiledSlotProp) => void;
  renamingTab?: { paneId: string; tabId: string; title: string } | null;
  onRenamingTabTitleChange?: (title: string) => void;
  onCommitRenameTab?: () => void;
  onCancelRenameTab?: () => void;
  splitVisible?: boolean;
  switcherMenuOpen?: boolean;
  onToggleSwitcherMenu?: (open: boolean) => void;
  dropZone?: PaneDropZone | null;
  isBeingDragged?: boolean;
  onDragStartTab?: (paneId: string, tabId: string) => void;
  onDragEndTab?: () => void;
  onPaneDragOver?: (paneId: string, zone: PaneDropZone) => void;
  onPaneDragLeave?: (paneId: string) => void;
  onPaneDrop?: (sourcePaneId: string, sourceTabId: string, targetPaneId: string, zone: PaneDropZone) => void;
  serverDirectoryServers?: readonly MacServerDirectoryServer[];
  localSelfIdentity?: MacLocalHostIdentity | null;
  cloudLayouts?: readonly SyncedWindowGroup[];
  hostSharedGroups?: Readonly<Record<string, import('@zterm/shared').HostSharedGroupSummary>>;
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
}) {
  const activeTab = pane.tabs.find((t) => t.id === pane.activeTabId) ?? pane.tabs[0] ?? null;
  const paneLayout = resolveUiSurfaceLayout({
    platform: 'mac',
    surface: 'terminal-pane',
    presentation: isFloatingWindow ? 'floating' : 'normal',
  });
  const activeTarget = resolveTabTarget(activeTab, hosts);
  const localTmuxSessionName = resolveLocalTmuxSessionName(activeTab);
  const runtimeKey = resolveTabRuntimeKey(activeTab, hosts);
  const runtimeState = useMacRuntimeState(runtimeRegistry, runtimeKey);
  const [tabStep, setTabStep] = useState<ReturnType<typeof stepWorkspaceNewTab>>(TabStep.Type);
  const [choosingWeb, setChoosingWeb] = useState(false);
  const [paneVirtualLaunchFloating, setPaneVirtualLaunchFloating] = useState(false);
  const [pendingStreamHost, setPendingStreamHost] = useState<Host | null>(null);
  const [switchingHost, setSwitchingHost] = useState(false);
  const [bindError, setBindError] = useState('');
  const pendingBindKind = choosingWeb ? 'web' : tabStep === TabStep.Host ? 'tui' : tabStep === TabStep.StreamHost ? 'remote-stream' : null;
  const returnToTabTypes = () => {
    setChoosingWeb(false);
    setPendingStreamHost(null);
    setBindError('');
    setTabStep((current) => stepWorkspaceNewTab(current, TabAction.Back));
  };
  useEffect(() => {
    setSwitchingHost(false);
    setTargetMenuOpen(false);
    setPanelTargetMenuState(null);
  }, [activeTab?.id]);
  const [panelTargetMenuState, setPanelTargetMenuState] = useState<MacPanelTargetMenuState | null>(null);
  const [localTargetMenuOpen, setLocalTargetMenuOpen] = useState(false);
  const targetMenuOpen = switcherMenuOpen ?? localTargetMenuOpen;
  const setTargetMenuOpen = useCallback((value: boolean | ((prev: boolean) => boolean)) => {
    const next = typeof value === 'function' ? value(targetMenuOpen) : value;
        if ((onToggleSwitcherMenu)) onToggleSwitcherMenu(next); else setLocalTargetMenuOpen(next);
  }, [onToggleSwitcherMenu, targetMenuOpen]);
  const [switcherStep, setSwitcherStep] = useState<MacPaneSwitcherTier>('current-stream');
  const visibleHosts = useMemo(
    () => filterOnlineStreamableHosts(hosts, serverDirectoryServers, localSelfIdentity),
    [hosts, localSelfIdentity, serverDirectoryServers],
  );
  const currentPaneHost = useMemo(() => (!activeTab) ? (null) : (() => {
const legacyHostId = (activeTab as { hostId?: string }).hostId;
const lookupId = activeTab.persistedHostId || legacyHostId;
if ((lookupId)) {
  const byId = hosts.find((h) => h.id === lookupId);
    if ((byId)) return byId;
}
return (activeTarget) ? (hosts.find((h) => h.bridgeHost === activeTarget.bridgeHost && h.bridgePort === activeTarget.bridgePort) ?? null) : (null);
})(), [activeTab, activeTarget, hosts]);
  const [selectedSwitcherHostId, setSelectedSwitcherHostId] = useState<string>('');
  useEffect(() => {
        if ((currentPaneHost)) setSelectedSwitcherHostId(currentPaneHost.id); else if ((activeTab?.kind === 'local-tmux')) setSelectedSwitcherHostId('__local__'); else if ((visibleHosts[0])) setSelectedSwitcherHostId(visibleHosts[0].id);
  }, [activeTab?.id, activeTab?.kind, currentPaneHost, visibleHosts]);
  const targetMenuRef = useRef<HTMLDivElement | null>(null);
  const targetSwitcherBtnRef = useRef<HTMLButtonElement | null>(null);
  const [floatingResolutionOpen, setFloatingResolutionOpen] = useState(false);
  const [floatingNetworkOpen, setFloatingNetworkOpen] = useState(false);
  const [floatingResWidth, setFloatingResWidth] = useState('1080');
  const [floatingResHeight, setFloatingResHeight] = useState('1440');
  const [floatingResError, setFloatingResError] = useState<string | null>(null);
  const [floatingFontWidth, setFloatingFontWidth] = useState(() => {
    const tier = readSelectedStageFontTier();
    return String(readStageFontTierConfig()[tier].width);
  });
  const [floatingFontHeight, setFloatingFontHeight] = useState(() => {
    const tier = readSelectedStageFontTier();
    return String(readStageFontTierConfig()[tier].height);
  });
  const [floatingFontError, setFloatingFontError] = useState<string | null>(null);
  const floatingResBtnRef = useRef<HTMLButtonElement | null>(null);
  const floatingResPopoverRef = useRef<HTMLDivElement | null>(null);
  const floatingNetBtnRef = useRef<HTMLButtonElement | null>(null);
  const floatingNetPopoverRef = useRef<HTMLDivElement | null>(null);
  const prevTargetMenuOpenRef = useRef(false);

  useEffect(() => (!switchingHost) ? undefined : (() => {
const onKeyDown = (event: KeyboardEvent) => (event.key !== 'Escape') ? undefined : (() => {
event.preventDefault();
event.stopPropagation();
setSwitchingHost(false);
})();
window.addEventListener('keydown', onKeyDown, true);
return () => window.removeEventListener('keydown', onKeyDown, true);
})(), [switchingHost]);

  const switcherPolicy = resolveMacPaneSwitcherPolicy({
    isSplitPane: Boolean(splitVisible),
    hasSlotCrop: Boolean(activeTab?.remoteStreamSlot),
    hasBoundHost: Boolean(currentPaneHost || activeTab?.kind === 'local-tmux'),
  });
  const switcherTierSpec = resolveMacPaneSwitcherTierSpec(switcherStep);

  useEffect(() => (!targetMenuOpen) ? undefined : (() => {
const onPointerDown = (event: PointerEvent) => {
const target = event.target as Node | null;
if (target && (targetMenuRef.current?.contains(target) || targetSwitcherBtnRef.current?.contains(target))) return undefined;
if (target instanceof Element && target.closest('[data-mac-floating-switcher-trigger="true"]')) return undefined;
setTargetMenuOpen(false);
};
const onKeyDown = (event: KeyboardEvent) => (event.key !== 'Escape') ? undefined : (() => {
event.preventDefault();
event.stopPropagation();
setTargetMenuOpen(false);
})();
window.addEventListener('pointerdown', onPointerDown, true);
window.addEventListener('keydown', onKeyDown, true);
return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown, true);
    };
})(), [targetMenuOpen, setTargetMenuOpen]);

  useEffect(() => {
    const wasOpen = prevTargetMenuOpenRef.current;
    prevTargetMenuOpenRef.current = targetMenuOpen;
    const isOpening = targetMenuOpen && !wasOpen;
    const isDisplayOrVirtual = Boolean(
      isFloatingWindow
      || activeTab?.remoteStreamTargetId?.includes('display:')
      || (panelTargetMenuState?.activeTarget && isDesktopDisplayTarget(panelTargetMenuState.activeTarget)),
    );
    const sameLive = Boolean(activeTab?.kind === 'remote-stream' && currentPaneHost && panelTargetMenuState);
    const nextStep: MacPaneSwitcherTier = isDisplayOrVirtual
      ? (sameLive ? 'host-sources' : (currentPaneHost ? 'host-actions' : 'choose-host'))
      : switcherPolicy.defaultStep;
    const fallbackHostId = currentPaneHost ? currentPaneHost.id : (activeTab?.kind === 'local-tmux' ? '__local__' : null);
    isOpening && setFloatingResolutionOpen(false);
    isOpening && setFloatingNetworkOpen(false);
    isOpening && setSwitcherStep(nextStep);
    isOpening && fallbackHostId && setSelectedSwitcherHostId(fallbackHostId);
    isOpening && panelTargetMenuState?.refreshTargets();
  }, [activeTab?.kind, activeTab?.remoteStreamTargetId, currentPaneHost, isFloatingWindow, panelTargetMenuState, switcherPolicy.defaultStep, targetMenuOpen]);

  useEffect(() => {
    const anyOpen = floatingResolutionOpen || floatingNetworkOpen;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      const inside = Boolean(target && (
        floatingResPopoverRef.current?.contains(target)
        || floatingResBtnRef.current?.contains(target)
        || floatingNetPopoverRef.current?.contains(target)
        || floatingNetBtnRef.current?.contains(target)
      ));
      !inside && setFloatingResolutionOpen(false);
      !inside && setFloatingNetworkOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      const isEsc = event.key === 'Escape';
      isEsc && event.preventDefault();
      isEsc && event.stopPropagation();
      isEsc && setFloatingResolutionOpen(false);
      isEsc && setFloatingNetworkOpen(false);
    };
    anyOpen && window.addEventListener('pointerdown', onPointerDown, true);
    anyOpen && window.addEventListener('keydown', onKeyDown, true);
    return anyOpen
      ? () => {
          window.removeEventListener('pointerdown', onPointerDown, true);
          window.removeEventListener('keydown', onKeyDown, true);
        }
      : undefined;
  }, [floatingNetworkOpen, floatingResolutionOpen]);

  useEffect(() => {
    const dims = panelTargetMenuState?.activeVirtualDisplayDims;
    dims && !floatingResolutionOpen && setFloatingResWidth(String(dims.width));
    dims && !floatingResolutionOpen && setFloatingResHeight(String(dims.height));
  }, [floatingResolutionOpen, panelTargetMenuState?.activeVirtualDisplayDims]);

  const handleRequestSwitchHost = useCallback(() => {
    setBindError('');
    setTargetMenuOpen(false);
    setSwitchingHost((prev) => !prev);
  }, []);

  const deliverTerminalExternalFile = useCallback(async (file: File) => {
if ((!runtimeKey || !file)) return undefined;
if ((activeTab?.kind === 'connection')) return (async () => {
const runtime = runtimeRegistry.getRuntime(runtimeKey);
return (!runtime) ? undefined : (async () => {
const rawHost = activeTarget?.bridgeHost?.trim() || '';
const rawPort = activeTarget?.bridgePort;
const bracketedHost = rawHost.includes(':') && !rawHost.startsWith('[') ? `[${rawHost}]` : rawHost;
const httpBaseUrl = bracketedHost && typeof rawPort === 'number' && rawPort > 0
        ? `http://${bracketedHost}:${rawPort}`
        : undefined;
const httpToken = activeTarget?.authToken?.trim() || bridgeSettings.targetAuthToken?.trim() || undefined;
try {
        const { remotePath } = await uploadFileToRemoteDownloads(
          (msg) => runtime.sendRawJson(msg),
          file,
          { httpBaseUrl, httpToken },
        );
        runtimeRegistry.sendInput(runtimeKey, remotePath);
      } catch {
        // Explicit no-op on upload failure; never fabricate a wrong local path on a remote shell.
      }
return;
})();
})();
return (async () => {
const localPath = (file as File & { path?: string }).path || file.name;
if ((localPath)) runtimeRegistry.sendInput(runtimeKey, localPath);
})();
}, [activeTab?.kind, activeTarget?.authToken, activeTarget?.bridgeHost, activeTarget?.bridgePort, bridgeSettings.targetAuthToken, runtimeKey, runtimeRegistry]);
  const deliverTerminalHubFile = useCallback(async (item: { itemId: string; fileName?: string; mimeType?: string; bytesBase64?: string }) => (!runtimeKey) ? undefined : (item.bytesBase64) ? (async () => {
  const binary = atob(item.bytesBase64!);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  await deliverTerminalExternalFile(new File([bytes], item.fileName || 'transfer-file', { type: item.mimeType || 'application/octet-stream' }));
})() : (async () => {
const fileHubApi = typeof window !== 'undefined'
      ? (window as unknown as {
          ztermMac?: {
            fileHub?: {
              fetchForDelivery?: (payload: { itemId: string; fileName?: string }) => Promise<{
                ok: boolean;
                fileName?: string;
                mimeType?: string;
                bytesBase64?: string;
                localPath?: string;
              }>;
            };
          };
        }).ztermMac?.fileHub
      : undefined;
if ((!fileHubApi?.fetchForDelivery)) return undefined;
return (async () => {
const fetched = await fileHubApi.fetchForDelivery!({ itemId: item.itemId, fileName: item.fileName });
if ((!fetched.ok)) return undefined;
if ((activeTab?.kind === 'connection')) return (async () => (!fetched.bytesBase64) ? undefined : (async () => {
const binary = atob(fetched.bytesBase64!);
const bytes = new Uint8Array(binary.length);
for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
const fileName = fetched.fileName || item.fileName || 'transfer-file';
const mimeType = fetched.mimeType || item.mimeType || 'application/octet-stream';
await deliverTerminalExternalFile(new File([bytes], fileName, { type: mimeType }));
return;
})())();
return (async () => {
const targetPath = fetched.localPath || fetched.fileName || item.fileName;
if ((targetPath)) runtimeRegistry.sendInput(runtimeKey, targetPath);
})();
})();
})(), [activeTab?.kind, deliverTerminalExternalFile, runtimeKey, runtimeRegistry]);
  const executeTerminalExternalDropAction = useCallback(async (files: readonly File[], action: 'open-remote' | 'paste-path-remote') => {
    if (!runtimeKey || files.length === 0) return;
    const runtime = runtimeRegistry.getRuntime(runtimeKey);
    if (!runtime) return;
    const rawHost = activeTarget?.bridgeHost?.trim() || '';
    const rawPort = activeTarget?.bridgePort;
    const bracketedHost = rawHost.includes(':') && !rawHost.startsWith('[') ? `[${rawHost}]` : rawHost;
    const httpBaseUrl = bracketedHost && typeof rawPort === 'number' && rawPort > 0
      ? `http://${bracketedHost}:${rawPort}`
      : undefined;
    const httpToken = activeTarget?.authToken?.trim() || bridgeSettings.targetAuthToken?.trim() || undefined;
    const uploadedPaths: string[] = [];
    for (const file of files) {
      const { remotePath } = await uploadFileToRemoteDownloads(
        (msg) => runtime.sendRawJson(msg),
        file,
        {
          httpBaseUrl,
          httpToken,
          targetDir: '~/Downloads/zterm-inbox',
          avoidOverwrite: true,
          onFileTransferMessage: (handler) =>
            runtime.onServerMessage?.((msg) => handler(msg)) ?? runtime.onFileTransferMessage(handler),
        },
      );
      uploadedPaths.push(remotePath);
      if (action === 'open-remote') {
        runtime.sendRawJson({
          type: 'file-open-request',
          payload: {
            requestId: `fopen-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            path: remotePath,
          },
        });
      }
    }
    if (action === 'paste-path-remote' && uploadedPaths.length > 0) {
      runtimeRegistry.sendInput(runtimeKey, uploadedPaths.join(' '));
    }
  }, [activeTarget?.authToken, activeTarget?.bridgeHost, activeTarget?.bridgePort, bridgeSettings.targetAuthToken, runtimeKey, runtimeRegistry]);
  const terminalDnD = usePanelDropAndPaste({
    targetTitle: activeTab?.title || `P${paneIndex}`,
    disabled: activeTab?.kind === 'remote-stream' || !runtimeKey,
    allowImage: false,
    onFocusTarget: () => {
      if ((!isActivePane)) { onActivatePane(pane.id); }
    },
    onDeliverText: (text) => {
            if ((runtimeKey && text)) runtimeRegistry.sendInput(runtimeKey, text);
    },
    onDeliverExternalFile: (file) => {
      void deliverTerminalExternalFile(file);
    },
    onDeliverExternalFiles: (onRequestExternalDrop && activeTab?.kind === 'connection')
      ? (files) => {
          onRequestExternalDrop({
            files,
            targetTitle: activeTab?.title || `P${paneIndex}`,
            hostId: activeTab?.persistedHostId ?? undefined,
            executePanelAction: (action) => executeTerminalExternalDropAction(files, action),
          });
        }
      : undefined,
    onDeliverHubFile: (itemId, fileName) => {
      void deliverTerminalHubFile({ itemId, fileName });
    },
  });
  const onRegisterDeliveryHandlerRef = useRef(onRegisterDeliveryHandler);
  onRegisterDeliveryHandlerRef.current = onRegisterDeliveryHandler;
  useEffect(() => (activeTab?.kind === 'remote-stream') ? (undefined) : (!runtimeKey || activeTab?.kind === 'empty' || activeTab?.kind === 'web') ? (() => {
      onRegisterDeliveryHandlerRef.current?.(pane.id, null);
      return undefined;
    })() : (() => {
onRegisterDeliveryHandlerRef.current?.(pane.id, {
      targetTitle: activeTab?.title || `P${paneIndex}`,
      canDeliverImage: false,
      deliverText: (text) => {
        if ((text)) { runtimeRegistry.sendInput(runtimeKey, text); }
      },
      deliverImage: () => {},
      deliverFile: deliverTerminalHubFile,
    });
return undefined;
})(), [activeTab?.kind, activeTab?.title, deliverTerminalHubFile, pane.id, paneIndex, runtimeKey, runtimeRegistry]);
  const handleStreamDeliveryHandler = useCallback((handler: MacPanelDeliveryHandler | null) => {
    onRegisterDeliveryHandler?.(pane.id, handler);
  }, [onRegisterDeliveryHandler, pane.id]);

  const tabDescriptors: PaneTabDescriptor[] = pane.tabs.map((tab) => ({
    id: tab.id,
    title: tab.title,
    isActive: tab.id === pane.activeTabId,
    badge: tab.kind === 'connection'
      ? '·'
      : tab.kind === 'local-tmux'
        ? 'tmux'
        : tab.kind === 'remote-stream'
          ? '串流'
          : tab.kind === 'web'
            ? 'web'
            : undefined,
  }));
  const [webUrlDraft, setWebUrlDraft] = useState(activeTab?.webUrl || 'https://www.google.com');
  const [webUrlActive, setWebUrlActive] = useState(activeTab?.webUrl || 'https://www.google.com');
  const [webLoadState, setWebLoadState] = useState<'loading' | 'loaded' | 'error' | 'timeout'>('loading');
  const [webReloadNonce, setWebReloadNonce] = useState(0);
  const paneShotTriggerRef = useRef<(() => void) | null>(null);
  const [statusPopoverOpen, setStatusPopoverOpen] = useState(false);
  const statusPopoverBtnRef = useRef<HTMLButtonElement | null>(null);
  const statusPopoverRef = useRef<HTMLDivElement | null>(null);
  const terminalCanvasRef = useRef<HTMLDivElement | null>(null);
  const [terminalCanvasHeight, setTerminalCanvasHeight] = useState(0);
  const lastLocalResizeRef = useRef<{ runtimeKey: string; cols: number; rows: number } | null>(null);
  const webviewRef = useRef<HTMLElement & {
    goBack?: () => void;
    goForward?: () => void;
    reload?: () => void;
  } | null>(null);
  const isElectronWebviewSupported = typeof window !== 'undefined' && Boolean((window as unknown as { ztermMac?: unknown }).ztermMac);
  const paneSurfaceRef = useRef<HTMLDivElement | null>(null);
  const [screenshotStream, setScreenshotStream] = useState<{ tabId: string; stream: PanelScreenshotStream } | null>(null);
  const [streamContentDims, setStreamContentDims] = useState<{
    width: number;
    height: number;
    source: 'video' | 'slot' | 'target';
    isSmallAppTarget?: boolean;
    appScaleMode?: 'actual' | 'fit';
  } | null>(null);
  useEffect(() => {
    setStreamContentDims(null);
  }, [activeTab?.id, activeTab?.remoteStreamTargetId, activeTab?.remoteStreamSlot?.targetId]);
  const resolvePaneFloatingAspect = useCallback(() => {
    const rect = paneSurfaceRef.current?.getBoundingClientRect();
    const slot = activeTab?.remoteStreamSlot;
    const useSlotDims = streamContentDims?.source === 'slot' || !streamContentDims;
    return resolveFloatingContentAspect({
      slotWidth: useSlotDims ? (streamContentDims?.source === 'slot' ? streamContentDims.width : slot?.origWidth) : undefined,
      slotHeight: useSlotDims ? (streamContentDims?.source === 'slot' ? streamContentDims.height : slot?.origHeight) : undefined,
      videoWidth: streamContentDims?.source === 'video' ? streamContentDims.width : undefined,
      videoHeight: streamContentDims?.source === 'video' ? streamContentDims.height : undefined,
      targetWidth: streamContentDims?.source === 'target' ? streamContentDims.width : undefined,
      targetHeight: streamContentDims?.source === 'target' ? streamContentDims.height : undefined,
      domWidth: rect?.width,
      domHeight: rect?.height,
    });
  }, [activeTab?.remoteStreamSlot, streamContentDims]);
  useEffect(() => (!onPaneContentAspectChange) ? undefined : (() => {
if ((activeTab?.kind === 'remote-stream' && streamContentDims)) {
  const resolved = resolvePaneFloatingAspect();
  onPaneContentAspectChange(pane.id, {
    aspectRatio: resolved.aspectRatio,
    contentWidth: resolved.contentWidth,
    contentHeight: resolved.contentHeight,
    orientation: resolved.orientation,
    label: resolved.label,
    ...(typeof streamContentDims.isSmallAppTarget === 'boolean' ? { isSmallAppTarget: streamContentDims.isSmallAppTarget } : {}),
    ...(streamContentDims.appScaleMode ? { appScaleMode: streamContentDims.appScaleMode } : {}),
  });
}
})(), [activeTab?.kind, onPaneContentAspectChange, pane.id, resolvePaneFloatingAspect, streamContentDims]);
  useEffect(() => {
        if ((activeTab?.kind === 'web' && activeTab.webUrl)) {
    setWebUrlDraft(activeTab.webUrl);
    setWebUrlActive(activeTab.webUrl);
    }
  }, [activeTab?.id, activeTab?.kind, activeTab?.webUrl]);

  useEffect(() => {
    if (activeTab?.kind !== 'web') return undefined;
    setWebLoadState('loading');
    const timer = window.setTimeout(() => {
      setWebLoadState((current) => (current === 'loading' ? 'timeout' : current));
    }, 12_000);
    return () => window.clearTimeout(timer);
  }, [activeTab?.id, activeTab?.kind, webUrlActive, webReloadNonce]);

  useEffect(() => {
const view = webviewRef.current;
if ((!view || !isElectronWebviewSupported || activeTab?.kind !== 'web')) return undefined;
{
  const handleNavigate = (event: Event) => {
        const nextUrl = (event as Event & { url?: string }).url;
                if ((nextUrl)) setWebUrlDraft(nextUrl);
      };
  const handleStartLoad = () => setWebLoadState('loading');
  const handleFinishLoad = () => setWebLoadState('loaded');
  const handleFailLoad = (event: Event) => {
    const errCode = (event as Event & { errorCode?: number }).errorCode;
    if (errCode !== -3) setWebLoadState('error');
  };
  view.addEventListener('did-navigate', handleNavigate);
  view.addEventListener('did-navigate-in-page', handleNavigate);
  view.addEventListener('did-start-loading', handleStartLoad);
  view.addEventListener('did-finish-load', handleFinishLoad);
  view.addEventListener('did-fail-load', handleFailLoad);
  return () => {
        view.removeEventListener('did-navigate', handleNavigate);
        view.removeEventListener('did-navigate-in-page', handleNavigate);
        view.removeEventListener('did-start-loading', handleStartLoad);
        view.removeEventListener('did-finish-load', handleFinishLoad);
        view.removeEventListener('did-fail-load', handleFailLoad);
      };
}
}, [activeTab?.id, activeTab?.kind, isElectronWebviewSupported, webReloadNonce]);

  useEffect(() => {
    if (!statusPopoverOpen) return undefined;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (target && (statusPopoverRef.current?.contains(target) || statusPopoverBtnRef.current?.contains(target))) return;
      setStatusPopoverOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setStatusPopoverOpen(false);
    };
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [statusPopoverOpen]);

  useEffect(() => {
    const el = terminalCanvasRef.current;
    if (!el || activeTab?.kind !== 'local-tmux' || !runtimeKey) return undefined;
    const measureAndResize = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width < 100 || rect.height < 60) return;
      setTerminalCanvasHeight(Math.round(rect.height));
      if (runtimeState.connection.status !== 'connected') return;
      const fontSizeRaw = typeof window !== 'undefined'
        ? Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--mac-terminal-font-size') || '14')
        : 14;
      const fontSize = Number.isFinite(fontSizeRaw) && fontSizeRaw >= 10 ? fontSizeRaw : 14;
      const charW = fontSize * 0.6;
      const lineH = Math.max(17, Math.round(fontSize * 1.22));
      const nextCols = Math.max(80, Math.floor(rect.width / charW));
      const nextRows = Math.max(24, Math.floor(rect.height / lineH));
      const prev = lastLocalResizeRef.current;
      if (!prev || prev.runtimeKey !== runtimeKey || prev.cols !== nextCols || prev.rows !== nextRows) {
        lastLocalResizeRef.current = { runtimeKey, cols: nextCols, rows: nextRows };
        runtimeRegistry.resizeTerminal(runtimeKey, nextCols, nextRows);
      }
    };
    measureAndResize();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(measureAndResize);
    observer.observe(el);
    return () => observer.disconnect();
  }, [activeTab?.kind, runtimeKey, runtimeRegistry, runtimeState.connection.status]);
  const terminalLabel = activeTab?.kind === 'local-tmux'
    ? `Local tmux · ${localTmuxSessionName}`
    : activeTarget
      ? activeTarget.name || activeTarget.sessionName
      : '';
  const hasTerminal = Boolean(activeTarget || localTmuxSessionName);
  const terminalSizeLabel = `${runtimeState.render.cols || 0}x${runtimeState.render.rows || 0}`;
  const isLocalShortBuffer = Boolean(
    activeTab?.kind === 'local-tmux'
    && (runtimeState.render.startIndex ?? 0) === 0
    && (runtimeState.render.lines?.length ?? 0) <= Math.max(24, Math.ceil((terminalCanvasHeight || 720) / 17)),
  );
  const localizedConnectionStatus =
    runtimeState.connection.status === 'connected'
      ? '已连接'
      : runtimeState.connection.status === 'connecting'
        ? '连接中'
        : runtimeState.connection.status === 'error'
          ? '连接错误'
          : '已断开';
  const connectionError = 'error' in runtimeState.connection ? runtimeState.connection.error : '';

  const [paneDragGhost, setPaneDragGhost] = useState<{ x: number; y: number; title: string } | null>(null);
  const startPointerPaneDrag = (e: React.PointerEvent<HTMLDivElement>) => {
if ((e.button !== 0 || !activeTab)) return undefined;
{
  e.preventDefault();
  e.stopPropagation();
  const startX = e.clientX;
  const startY = e.clientY;
  const anchorRect = e.currentTarget.getBoundingClientRect();
  const title = activeTab.remoteStreamSlot?.title || activeTab.title || 'Panel';
  let dragging = false;
  let currentHit: { targetPaneId: string; zone: PaneDropZone } | null = null;
  const prevBodyCursor = document.body.style.cursor;
  const prevBodySelect = document.body.style.userSelect;
  const findHit = (clientX: number, clientY: number): { targetPaneId: string; zone: PaneDropZone } | null => {
  const nodes = document.querySelectorAll<HTMLElement>('[data-pane-id][data-pane-active]');
  let best: { el: HTMLElement; rect: DOMRect; paneId: string } | null = null;
  flowLabel1: for (const el of Array.from(nodes)) {
          const pid = el.getAttribute('data-pane-id');
                    if ((!pid)) continue flowLabel1;
          // Skip leaf wrapper duplicates; prefer the MacTerminalPane root (which has no data-testid="pane-stage-frame")
                    if ((el.getAttribute('data-testid') === 'pane-stage-frame')) continue flowLabel1;
                    if ((pid === pane.id && pane.tabs.length <= 1)) continue flowLabel1;
          const r = el.getBoundingClientRect();
                    if ((clientX >= r.left && clientX <= r.right && clientY >= r.top && clientY <= r.bottom)) if ((!best || (r.width * r.height) < (best.rect.width * best.rect.height))) best = { el, rect: r, paneId: pid! };
        }
  return (!best) ? (null) : ({
          targetPaneId: best.paneId,
          zone: resolvePaneDropZone(best.rect, clientX, clientY),
        });
  };
  const onMove = (ev: PointerEvent) => {
  const dx = ev.clientX - startX;
  const dy = ev.clientY - startY;
    if ((!dragging && Math.hypot(dx, dy) < 5)) return undefined;
  {
        if ((!dragging)) {
    dragging = true;
    document.body.style.cursor = 'grabbing';
    document.body.style.userSelect = 'none';
    onDragStartTab?.(pane.id, activeTab.id);
    }
    setPaneDragGhost({ x: ev.clientX, y: ev.clientY, title });
    const hit = findHit(ev.clientX, ev.clientY);
    const prevHit = currentHit;
    currentHit = hit;
    const dragRule = MAC_PANE_DRAG_HIT_TRANSITION_TABLE.find((r) => r.when(hit, prevHit));
    dragRule?.run(hit, prevHit, { over: onPaneDragOver, leave: onPaneDragLeave });
  }
  };
  const cleanup = () => {
        window.removeEventListener('pointermove', onMove, true);
        window.removeEventListener('pointerup', onUp, true);
        window.removeEventListener('pointercancel', onCancel, true);
        window.removeEventListener('keydown', onKeyDown, true);
        document.body.style.cursor = prevBodyCursor;
        document.body.style.userSelect = prevBodySelect;
        setPaneDragGhost(null);
      };
  const onKeyDown = (ev: KeyboardEvent) => {
                if ((ev.key === 'Escape')) {
        ev.preventDefault();
        cleanup();
        onDragEndTab?.();
        }
      };
  const onUp = () => {
  cleanup();
    if ((!dragging)) {
    onActivatePane(pane.id);
    return;
  }
    if ((currentHit)) onPaneDrop?.(pane.id, activeTab.id, currentHit.targetPaneId, currentHit.zone); else onDragEndTab?.();
  };
  const onCancel = () => {
        cleanup();
        onDragEndTab?.();
      };
  window.addEventListener('pointermove', onMove, true);
  window.addEventListener('pointerup', onUp, true);
  window.addEventListener('pointercancel', onCancel, true);
  window.addEventListener('keydown', onKeyDown, true);
}
};

  const isSoloRemoteStream = activeTab?.kind === 'remote-stream' && pane.tabs.length === 1;
  const showInnerTabBar = resolveMacPaneInnerTabBarVisible(Boolean(splitVisible), isSoloRemoteStream);
  const canDragActiveTab = Boolean(activeTab);
  const isActiveTabPaused = Boolean(activeTab && pausedTabIds?.has(activeTab.id));
  const microHeader = MAC_PANE_MICRO_HEADER_PROJECTION_CHIPS.run(
    DEFAULT_MAC_PANE_MICRO_HEADER_POLICY,
    {
      kind: activeTab?.kind ?? 'empty',
      isPaused: isActiveTabPaused,
      connectionStatus: activeTab?.kind === 'remote-stream' ? 'connected' : runtimeState.connection.status,
      tabCount: pane.tabs.length,
      paneIndex,
      hostName: currentPaneHost?.name || activeTarget?.name || (activeTab?.kind === 'local-tmux' ? '本机' : null),
      sessionOrTargetLabel:
        activeTab?.remoteStreamSlot?.title
        || (activeTab?.kind === 'local-tmux' ? localTmuxSessionName : null)
        || (activeTab?.kind === 'connection' ? activeTarget?.sessionName : null)
        || null,
      fallbackTitle: activeTab?.title ?? null,
    },
  );
  const statusDotColor =
    microHeader.statusTone === 'live'
      ? '#22c55e'
      : microHeader.statusTone === 'connecting'
        ? '#f59e0b'
        : microHeader.statusTone === 'error'
          ? '#ef4444'
          : '#64748b';
  const selectedSwitcherHost = visibleHosts.find((h) => h.id === selectedSwitcherHostId) ?? currentPaneHost ?? visibleHosts[0] ?? null;
  const isSameLiveStreamHost = Boolean(
    activeTab?.kind === 'remote-stream'
    && selectedSwitcherHost
    && currentPaneHost
    && selectedSwitcherHost.id === currentPaneHost.id,
  );
  const rebindCurrentPaneToHost = (targetHost: Host, mode: MacBindPaneHostMode) => {
    const prevScope = activeTab?.kind === 'remote-stream' && runtimeKey
      ? resolveMacTabRemoteStreamScope(runtimeKey, activeTab)
      : null;
    const prevHostKey = currentPaneHost?.id ?? activeTarget?.bridgeHost;
    try {
            if ((onBindPaneHost?.(pane.id, targetHost, mode) === false)) return;
    } catch (error) {
      setBindError(error instanceof Error ? error.message : String(error));
      return;
    }
        if ((prevScope && prevHostKey !== targetHost.id && prevHostKey !== targetHost.bridgeHost)) releaseMacRemoteStreamScope(prevScope);
    setSwitchingHost(false);
    setTargetMenuOpen(false);
  };
  const dispatchDualSwitcherSelection = (
    placement: MacDualSwitcherPlacementIntent,
    itemKind: MacDualSwitcherItemKind,
    targetHost: Host | null,
    payload?: {
      display?: RemoteWindowStreamTargetManifest;
      appWin?: RemoteWindowStreamTargetManifest;
      group?: MacPanelTargetMenuState['activeGroups'][number];
      forceStandalone?: boolean;
    },
  ) => {
const mergeFlag = payload?.forceStandalone ? false : true;
const action = MAC_DUAL_COLUMN_SWITCHER_ROUTE_CHIPS.run(MAC_DUAL_SWITCHER_ROUTE_TABLE, {
      placement,
      itemKind,
      sameServerAsActivePane: Boolean(targetHost && currentPaneHost && targetHost.id === currentPaneHost.id),
      activePaneIsRemoteStream: activeTab?.kind === 'remote-stream',
      hasLiveTargetMenuController: Boolean(panelTargetMenuState),
      mergeAppIntoGroup: mergeFlag,
    });
if ((action === 'hot-switch-live-display' && payload?.display && panelTargetMenuState)) {
  panelTargetMenuState.selectDisplay(payload.display);
  setTargetMenuOpen(false);
  return;
}
if ((action === 'hot-switch-live-app-merged' && payload?.appWin && panelTargetMenuState)) {
  panelTargetMenuState.selectAppTarget(payload.appWin, true);
  setTargetMenuOpen(false);
  return;
}
if ((action === 'hot-switch-live-app-standalone' && payload?.appWin && panelTargetMenuState)) {
    if ((payload.forceStandalone)) panelTargetMenuState.startStandaloneApp(payload.appWin); else panelTargetMenuState.selectAppTarget(payload.appWin, false);
  setTargetMenuOpen(false);
  return;
}
if ((action === 'join-live-encoder-group' && payload?.group && panelTargetMenuState)) {
  panelTargetMenuState.joinGroup(payload.group);
  setTargetMenuOpen(false);
  return;
}
if ((!targetHost)) return undefined;
if ((action === 'rebind-pane-remote-stream')) {
  rebindCurrentPaneToHost(targetHost, 'stream:fullscreen');
  return;
}
if ((action === 'rebind-pane-tui')) {
  rebindCurrentPaneToHost(targetHost, 'tui');
  return;
}
if ((action === 'split-right-remote-stream')) {
    if ((onSplitAndBindPaneHost)) onSplitAndBindPaneHost(pane.id, targetHost, 'stream:fullscreen'); else onSplitPane(pane.id, 'right');
  setTargetMenuOpen(false);
  return;
}
if ((action === 'split-right-tui')) {
    if ((onSplitAndBindPaneHost)) onSplitAndBindPaneHost(pane.id, targetHost, 'tui'); else onSplitPane(pane.id, 'right');
  setTargetMenuOpen(false);
  return;
}
if ((action === 'open-new-window-projection')) {
  void (window as unknown as { ztermMac?: { windowManager?: { createWindow?: () => Promise<unknown> } } })
    .ztermMac?.windowManager?.createWindow?.();
  setTargetMenuOpen(false);
}
};

  const renderFloatingResolutionPopover = () => {
    const btnRect = floatingResBtnRef.current?.getBoundingClientRect();
    const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
    const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
    const popW = Math.min(288, Math.max(232, vw - 16));
    const fixedLeft = btnRect ? Math.max(8, Math.min(btnRect.right - popW, vw - popW - 8)) : 8;
    const fixedTop = btnRect ? Math.max(btnRect.bottom + 4, 8) : 40;
    const presets = (panelTargetMenuState?.virtualDisplayPresets?.length ?? 0) > 0
      ? panelTargetMenuState!.virtualDisplayPresets!
      : VIRTUAL_DISPLAY_RESOLUTION_PRESETS;
    const activeDims = panelTargetMenuState?.activeVirtualDisplayDims ?? null;
    const activeFontTier: RemoteWindowStageFontTierId = panelTargetMenuState?.stageFontTier ?? readSelectedStageFontTier();
    const baseFontTiers: RemoteWindowStageFontTierConfig = panelTargetMenuState?.stageFontTiers ?? readStageFontTierConfig();
    const activeTarget = panelTargetMenuState?.activeTarget ?? null;
    const isCurrentVirtualDisplay = Boolean(
      activeTarget && (
        activeTarget.videoTarget.appBundleId === 'com.zterm.virtual-display'
        || activeTarget.videoTarget.windowId?.startsWith('display:virtual:')
      ),
    );
    const streamResModes: readonly { readonly mode: RemoteWindowResolutionMode; readonly label: string }[] = [
      { mode: 'native', label: '原画' },
      { mode: '720p', label: '720p' },
      { mode: '1080p', label: '1080p' },
      { mode: '2160p', label: '4K' },
    ];
    const renderFontSection = (withDivider: boolean) => panelTargetMenuState?.onChangeStageFontScale ? (
      <div
        key="font-window-section"
        data-testid="mac-floating-font-section"
        style={{
          display: 'flex',
          flexDirection: 'column',
          gap: 6,
          paddingTop: withDivider ? 6 : 0,
          borderTop: withDivider ? '1px solid rgba(148, 163, 184, 0.16)' : undefined,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
          <span style={{ fontSize: 11, fontWeight: 600, color: 'var(--shell-panelMuted)' }}>
            字体大小 / 窗口像素
          </span>
          {panelTargetMenuState.onStageRelayout ? (
            <button
              type="button"
              className="mac-secondary-button"
              data-testid="mac-floating-stage-relayout"
              style={{ fontSize: 11, minHeight: 22, padding: '1px 7px' }}
              onClick={() => {
                panelTargetMenuState.onStageRelayout?.();
                setFloatingResolutionOpen(false);
              }}
            >
              一键重排
            </button>
          ) : null}
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 4 }}>
          {REMOTE_WINDOW_STAGE_FONT_TIERS.map((meta) => {
            const active = activeFontTier === meta.id;
            return (
              <button
                key={meta.id}
                type="button"
                className={active ? 'mac-primary-button' : 'mac-secondary-button'}
                data-testid={`mac-floating-font-tier-${meta.id}`}
                aria-pressed={active}
                style={{ fontSize: 11, minHeight: 24, padding: '2px 4px', whiteSpace: 'nowrap' }}
                onClick={() => {
                  const targetDims = baseFontTiers[meta.id];
                  setFloatingFontWidth(String(targetDims.width));
                  setFloatingFontHeight(String(targetDims.height));
                  setFloatingFontError(null);
                  panelTargetMenuState.onChangeStageFontScale?.(meta.id, baseFontTiers);
                }}
              >
                {meta.label} {meta.ratioLabel}
              </button>
            );
          })}
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
          <input
            type="number"
            min={240}
            max={2400}
            aria-label="窗口自定义宽度"
            data-testid="mac-floating-font-res-width"
            value={floatingFontWidth}
            onChange={(e) => { setFloatingFontWidth(e.target.value); setFloatingFontError(null); }}
            style={{ width: 68, fontSize: 11, padding: '3px 6px', borderRadius: 6, border: '1px solid var(--shell-border, rgba(148, 163, 184, 0.32))', background: 'var(--shell-panelBg)', color: 'var(--shell-panelText)' }}
          />
          <span style={{ fontSize: 11, color: 'var(--shell-panelMuted)' }}>×</span>
          <input
            type="number"
            min={288}
            max={2880}
            aria-label="窗口自定义高度"
            data-testid="mac-floating-font-res-height"
            value={floatingFontHeight}
            onChange={(e) => { setFloatingFontHeight(e.target.value); setFloatingFontError(null); }}
            style={{ width: 68, fontSize: 11, padding: '3px 6px', borderRadius: 6, border: '1px solid var(--shell-border, rgba(148, 163, 184, 0.32))', background: 'var(--shell-panelBg)', color: 'var(--shell-panelText)' }}
          />
          <button
            type="button"
            className="mac-primary-button"
            data-testid="mac-floating-font-res-apply"
            style={{ flex: 1, fontSize: 11, minHeight: 24, padding: '2px 8px' }}
            onClick={() => {
              const w = Math.round(Number(floatingFontWidth));
              const h = Math.round(Number(floatingFontHeight));
              const err = validateStageWindowDimensions(w, h);
              setFloatingFontError(err);
              const nextTiers: RemoteWindowStageFontTierConfig = {
                ...baseFontTiers,
                [activeFontTier]: { width: w, height: h },
              };
              !err && panelTargetMenuState.onChangeStageFontScale?.(activeFontTier, nextTiers);
              !err && setFloatingResolutionOpen(false);
            }}
          >
            应用
          </button>
        </div>
        {floatingFontError ? (
          <div style={{ fontSize: 11, color: '#ee8178' }} role="alert">{floatingFontError}</div>
        ) : (
          <div style={{ fontSize: 11, color: 'var(--shell-panelMuted)' }}>
            像素越小字体越大，像素越大显示越多
          </div>
        )}
      </div>
    ) : null;
    const renderVirtualSection = (withDivider: boolean) => panelTargetMenuState?.launchVirtualDisplay ? (
      <div
        key="virtual-display-section"
        style={{
          display: 'flex',
          flexDirection: 'column',
          gap: 6,
          paddingTop: withDivider ? 6 : 0,
          borderTop: withDivider ? '1px solid rgba(148, 163, 184, 0.16)' : undefined,
        }}
      >
        <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--shell-panelMuted)' }}>
          远端虚拟屏分辨率
        </div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
          {presets.map((preset) => {
            const presetKey = 'id' in preset ? preset.id : `${preset.width}x${preset.height}`;
            const isCurrent = Boolean(
              activeDims
              && activeDims.width === preset.width
              && activeDims.height === preset.height,
            );
            return (
              <button
                key={presetKey}
                type="button"
                className={isCurrent ? 'mac-primary-button' : 'mac-secondary-button'}
                data-testid={`mac-floating-virtual-preset-${presetKey}`}
                aria-pressed={isCurrent}
                style={{ fontSize: 11, minHeight: 24, padding: '2px 7px' }}
                onClick={() => {
                  setFloatingResWidth(String(preset.width));
                  setFloatingResHeight(String(preset.height));
                  setFloatingResError(null);
                  panelTargetMenuState.launchVirtualDisplay?.(preset.width, preset.height, undefined, false);
                  setFloatingResolutionOpen(false);
                }}
              >
                {preset.label}
              </button>
            );
          })}
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
          <input
            type="number"
            aria-label="自定义宽度"
            data-testid="mac-floating-virtual-res-width"
            value={floatingResWidth}
            onChange={(e) => { setFloatingResWidth(e.target.value); setFloatingResError(null); }}
            style={{ width: 64, fontSize: 11, padding: '3px 6px', borderRadius: 6, border: '1px solid var(--shell-border, rgba(148, 163, 184, 0.32))', background: 'var(--shell-panelBg)', color: 'var(--shell-panelText)' }}
          />
          <span style={{ fontSize: 11, color: 'var(--shell-panelMuted)' }}>×</span>
          <input
            type="number"
            aria-label="自定义高度"
            data-testid="mac-floating-virtual-res-height"
            value={floatingResHeight}
            onChange={(e) => { setFloatingResHeight(e.target.value); setFloatingResError(null); }}
            style={{ width: 64, fontSize: 11, padding: '3px 6px', borderRadius: 6, border: '1px solid var(--shell-border, rgba(148, 163, 184, 0.32))', background: 'var(--shell-panelBg)', color: 'var(--shell-panelText)' }}
          />
          <button
            type="button"
            className="mac-primary-button"
            data-testid="mac-floating-virtual-res-apply"
            style={{ flex: 1, fontSize: 11, minHeight: 24, padding: '2px 8px' }}
            onClick={() => {
              const w = Math.round(Number(floatingResWidth));
              const h = Math.round(Number(floatingResHeight));
              const err = validateVirtualDisplayDimensions(w, h);
              setFloatingResError(err);
              !err && panelTargetMenuState.launchVirtualDisplay?.(w, h, undefined, false);
              !err && setFloatingResolutionOpen(false);
            }}
          >
            应用
          </button>
        </div>
        {floatingResError ? (
          <div style={{ fontSize: 11, color: '#ee8178' }} role="alert">{floatingResError}</div>
        ) : null}
      </div>
    ) : null;
    const hasFont = Boolean(panelTargetMenuState?.onChangeStageFontScale);
    const hasVirtual = Boolean(panelTargetMenuState?.launchVirtualDisplay);
    const hasStreamRes = Boolean(panelTargetMenuState?.onChangeResolutionMode);
    const orderedSections = isCurrentVirtualDisplay
      ? [renderVirtualSection(false), renderFontSection(hasVirtual)]
      : [renderFontSection(false), renderVirtualSection(hasFont)];
    return (
      <div
        ref={floatingResPopoverRef}
        data-mac-stage-popover-root="true"
        data-testid="mac-floating-resolution-popover"
        role="region"
        aria-label="字体大小与远端分辨率配置"
        onPointerDown={(e) => e.stopPropagation()}
        onMouseDown={(e) => e.stopPropagation()}
        onClick={(e) => e.stopPropagation()}
        style={{
          position: 'fixed',
          top: fixedTop,
          left: fixedLeft,
          width: popW,
          maxHeight: Math.max(180, vh - fixedTop - 8),
          overflowY: 'auto',
          zIndex: 1420,
          padding: 10,
          borderRadius: 8,
          border: '1px solid var(--shell-border, rgba(148, 163, 184, 0.32))',
          background: 'var(--shell-panelSurface, #161b26)',
          color: 'var(--shell-panelText, #e2e8f0)',
          display: 'flex',
          flexDirection: 'column',
          gap: 8,
        }}
      >
        {orderedSections}
        {hasStreamRes ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 5, paddingTop: (hasFont || hasVirtual) ? 6 : 0, borderTop: (hasFont || hasVirtual) ? '1px solid rgba(148, 163, 184, 0.16)' : undefined }}>
            <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--shell-panelMuted)' }}>
              串流画质分辨率
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: 4 }}>
              {streamResModes.map(({ mode, label }) => {
                const active = panelTargetMenuState?.resolutionMode === mode;
                return (
                  <button
                    key={mode}
                    type="button"
                    className={active ? 'mac-primary-button' : 'mac-secondary-button'}
                    data-testid={`mac-floating-stream-res-${mode}`}
                    aria-pressed={active}
                    style={{ fontSize: 11, minHeight: 24, padding: '2px 4px' }}
                    onClick={() => {
                      panelTargetMenuState?.onChangeResolutionMode?.(mode);
                    }}
                  >
                    {label}
                  </button>
                );
              })}
            </div>
          </div>
        ) : null}
        {!hasFont && !hasVirtual && !hasStreamRes ? (
          <div style={{ fontSize: 11, color: 'var(--shell-panelMuted)' }}>
            正在等待远端串流同步分辨率能力…
          </div>
        ) : null}
      </div>
    );
  };

  const renderFloatingNetworkPopover = () => {
    const btnRect = floatingNetBtnRef.current?.getBoundingClientRect();
    const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
    const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
    const popW = Math.min(300, Math.max(240, vw - 16));
    const fixedLeft = btnRect ? Math.max(8, Math.min(btnRect.right - popW, vw - popW - 8)) : 8;
    const fixedTop = btnRect ? Math.max(btnRect.bottom + 4, 8) : 40;
    const stats = panelTargetMenuState?.netStatsSummary ?? null;
    const routeOptions: readonly { readonly value: MacRemoteWindowRoutePolicy; readonly label: string }[] = [
      { value: 'auto', label: '自动' },
      { value: 'direct-only', label: '直连优先' },
      { value: 'relay-only', label: '中转优先' },
    ];
    const hostFields: readonly HostStreamControlField[] = [
      ...(panelTargetMenuState?.hostGroupControls ?? []),
      ...(panelTargetMenuState?.hostStreamControls ?? []),
    ];
    return (
      <div
        ref={floatingNetPopoverRef}
        data-mac-stage-popover-root="true"
        data-testid="mac-floating-network-popover"
        role="region"
        aria-label="网络与串流配置"
        onPointerDown={(e) => e.stopPropagation()}
        onMouseDown={(e) => e.stopPropagation()}
        onClick={(e) => e.stopPropagation()}
        style={{
          position: 'fixed',
          top: fixedTop,
          left: fixedLeft,
          width: popW,
          maxHeight: Math.max(180, vh - fixedTop - 8),
          overflowY: 'auto',
          zIndex: 1420,
          padding: 10,
          borderRadius: 8,
          border: '1px solid var(--shell-border, rgba(148, 163, 184, 0.32))',
          background: 'var(--shell-panelSurface, #161b26)',
          color: 'var(--shell-panelText, #e2e8f0)',
          display: 'flex',
          flexDirection: 'column',
          gap: 8,
          fontSize: 11,
        }}
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
            <span style={{ fontWeight: 600 }}>链路状态</span>
            <span style={{ color: 'var(--shell-panelMuted)' }}>
              {stats ? `${stats.routeLabel}${stats.statusLabel ? ` · ${stats.statusLabel}` : ''}` : (panelTargetMenuState?.streamPhase ?? '未连接')}
            </span>
          </div>
          {stats ? (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, color: 'var(--shell-panelMuted)', fontVariantNumeric: 'tabular-nums' }}>
              <span>RTT {stats.rttMs !== null ? `${stats.rttMs}ms` : '--'}</span>
              <span>FPS {stats.fps !== null ? stats.fps : '--'}</span>
              <span>{stats.bitrateKbps !== null ? `${(stats.bitrateKbps / 1000).toFixed(1)}Mbps` : '--'}</span>
              {stats.resolutionLabel ? <span>{stats.resolutionLabel}</span> : null}
              {stats.codec ? <span>{stats.codec}</span> : null}
            </div>
          ) : null}
          {panelTargetMenuState?.streamError ? (
            <div style={{ color: '#ee8178', lineHeight: 1.35 }}>{panelTargetMenuState.streamError}</div>
          ) : null}
          <div style={{ display: 'flex', gap: 4, paddingTop: 2 }}>
            {panelTargetMenuState?.onReconnectStream ? (
              <button
                type="button"
                className="mac-secondary-button"
                data-testid="mac-floating-network-reconnect"
                style={{ flex: 1, fontSize: 11, minHeight: 24, padding: '2px 6px' }}
                onClick={() => panelTargetMenuState.onReconnectStream?.()}
              >
                重连
              </button>
            ) : null}
            {panelTargetMenuState?.streamPhase === 'streaming' && panelTargetMenuState.onStopStream ? (
              <button
                type="button"
                className="mac-secondary-button"
                data-testid="mac-floating-network-stop"
                style={{ flex: 1, fontSize: 11, minHeight: 24, padding: '2px 6px' }}
                onClick={() => panelTargetMenuState.onStopStream?.()}
              >
                停止串流
              </button>
            ) : panelTargetMenuState?.onStartStream ? (
              <button
                type="button"
                className="mac-primary-button"
                data-testid="mac-floating-network-start"
                style={{ flex: 1, fontSize: 11, minHeight: 24, padding: '2px 6px' }}
                onClick={() => panelTargetMenuState.onStartStream?.()}
              >
                恢复串流
              </button>
            ) : null}
          </div>
        </div>

        {panelTargetMenuState?.onChangeRoutePolicy ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 5, paddingTop: 6, borderTop: '1px solid rgba(148, 163, 184, 0.16)' }}>
            <div style={{ fontWeight: 600, color: 'var(--shell-panelMuted)' }}>网络路由策略</div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 4 }}>
              {routeOptions.map(({ value, label }) => {
                const active = panelTargetMenuState.routePolicy === value;
                return (
                  <button
                    key={value}
                    type="button"
                    className={active ? 'mac-primary-button' : 'mac-secondary-button'}
                    data-testid={`mac-floating-route-${value}`}
                    aria-pressed={active}
                    style={{ fontSize: 11, minHeight: 24, padding: '2px 4px' }}
                    onClick={() => panelTargetMenuState.onChangeRoutePolicy?.(value)}
                  >
                    {label}
                  </button>
                );
              })}
            </div>
            {panelTargetMenuState.onGlobalNetworkPriorityChange ? (
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 4 }}>
                {(['lan', 'wan'] as const).map((prio) => {
                  const active = panelTargetMenuState.globalNetworkPriority === prio;
                  return (
                    <button
                      key={prio}
                      type="button"
                      className={active ? 'mac-primary-button' : 'mac-secondary-button'}
                      data-testid={`mac-floating-net-priority-${prio}`}
                      aria-pressed={active}
                      style={{ fontSize: 11, minHeight: 24, padding: '2px 6px' }}
                      onClick={() => panelTargetMenuState.onGlobalNetworkPriorityChange?.(prio)}
                    >
                      {prio === 'lan' ? '局域网优先' : '广域网优先'}
                    </button>
                  );
                })}
              </div>
            ) : null}
          </div>
        ) : null}

        {hostFields.length > 0 && panelTargetMenuState?.applyHostControlField && panelTargetMenuState?.readHostControlValue ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 5, paddingTop: 6, borderTop: '1px solid rgba(148, 163, 184, 0.16)' }}>
            <div style={{ fontWeight: 600, color: 'var(--shell-panelMuted)' }}>主机编码与画质参数</div>
            {hostFields.map((field) => (
              <label
                key={field.key}
                style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}
              >
                <span>{field.label}</span>
                <select
                  aria-label={field.label}
                  data-testid={`mac-floating-host-control-${field.key}`}
                  value={panelTargetMenuState.readHostControlValue?.(field) ?? ''}
                  onChange={(e) => panelTargetMenuState.applyHostControlField?.(field, e.target.value)}
                  style={{ fontSize: 11, padding: '3px 6px', borderRadius: 6, background: 'var(--shell-panelBg)', color: 'var(--shell-panelText)', border: '1px solid var(--shell-border, rgba(148, 163, 184, 0.32))', maxWidth: 160 }}
                >
                  {field.options.map((opt) => (
                    <option key={opt.value} value={opt.value} disabled={opt.disabled}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </label>
            ))}
          </div>
        ) : panelTargetMenuState?.onChangeQualityPreset ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 5, paddingTop: 6, borderTop: '1px solid rgba(148, 163, 184, 0.16)' }}>
            <div style={{ fontWeight: 600, color: 'var(--shell-panelMuted)' }}>画质预设</div>
            <select
              aria-label="画质预设"
              data-testid="mac-floating-quality-preset"
              value={panelTargetMenuState.qualityPreset ?? 'balanced'}
              onChange={(e) => panelTargetMenuState.onChangeQualityPreset?.(e.target.value as NonNullable<MacPanelTargetMenuState['qualityPreset']>)}
              style={{ fontSize: 11, padding: '3px 6px', borderRadius: 6, background: 'var(--shell-panelBg)', color: 'var(--shell-panelText)', border: '1px solid var(--shell-border, rgba(148, 163, 184, 0.32))' }}
            >
              <option value="smooth">流畅</option>
              <option value="balanced">均衡</option>
              <option value="quality">高清</option>
              <option value="ultra">超清</option>
            </select>
          </div>
        ) : null}
      </div>
    );
  };

  return (
    <div
      data-pane-id={pane.id}
      data-pane-active={isActivePane ? 'true' : 'false'}
      data-pane-dragging={isBeingDragged ? 'true' : 'false'}
      style={{
        position: 'relative',
        display: 'flex',
        flexDirection: 'column',
        flex: 1,
        minHeight: 0,
        minWidth: 0,
        opacity: isBeingDragged ? 0.42 : 1,
        outline: isBeingDragged ? '1.5px dashed rgba(56, 189, 248, 0.7)' : undefined,
        outlineOffset: isBeingDragged ? '-2px' : undefined,
        transition: 'opacity 120ms ease',
      }}
      onDragOver={(e) => (!onPaneDragOver) ? undefined : (!e.dataTransfer.types.includes('application/x-zterm-pane-tab')) ? undefined : (() => {
e.preventDefault();
e.dataTransfer.dropEffect = 'move';
const zone = resolvePaneDropZone(e.currentTarget.getBoundingClientRect(), e.clientX, e.clientY);
onPaneDragOver(pane.id, zone);
})()}
      onDragLeave={(e) => (!onPaneDragLeave) ? undefined : (e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget)) ? undefined : (() => {
onPaneDragLeave(pane.id);
})()}
      onDrop={(e) => {
const raw = e.dataTransfer.getData('application/x-zterm-pane-tab');
if ((!raw || !onPaneDrop)) return undefined;
{
  e.preventDefault();
  const zone = resolvePaneDropZone(e.currentTarget.getBoundingClientRect(), e.clientX, e.clientY);
  try {
            const payload = JSON.parse(raw) as { sourcePaneId?: string; sourceTabId?: string };
                        if ((payload.sourcePaneId && payload.sourceTabId)) onPaneDrop(payload.sourcePaneId, payload.sourceTabId, pane.id, zone);
          } catch {
            // ignore malformed drag payload
          }
}
}}
      onContextMenu={undefined}
    >
      {(activeTab && activeTab.kind !== 'empty') || splitVisible || paneFullscreen || isFloatingWindow ? (
        <div
          data-testid={isFloatingWindow ? 'mac-floating-window-header' : `mac-pane-rex-header-${pane.id}`}
          className={isFloatingWindow ? 'mac-pane-heading mac-pane-heading--floating' : 'mac-pane-heading'}
          style={{ position: 'relative' }}
          onContextMenu={(event) => (!activeTab) ? undefined : (() => {
event.preventDefault();
event.stopPropagation();
onContextMenuTab(pane.id, activeTab.id, { left: event.clientX, top: event.clientY });
})()}
        >
          <div
            data-testid={`mac-pane-move-handle-${pane.id}`}
            title={paneLayout.allowPaneDragToMerge ? '按住拖拽可移动此面板并预览合并布局' : '按住拖拽可移动浮窗'}
            onPointerDown={activeTab && paneLayout.allowPaneDragToMerge ? startPointerPaneDrag : undefined}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 5,
              minWidth: 0,
              flex: 1,
              height: '100%',
              cursor: isFloatingWindow ? 'default' : activeTab ? (isBeingDragged ? 'grabbing' : 'grab') : 'default',
              fontSize: 11,
              fontWeight: 600,
              touchAction: 'none',
            }}
          >
            {!isFloatingWindow ? (
              <>
                <span style={{ opacity: 0.72, fontSize: 11, letterSpacing: '-1px' }}>⋮⋮</span>
                <span
                  style={{
                    fontSize: 11,
                    fontWeight: 600,
                    padding: '0 4px',
                    borderRadius: 4,
                    background: 'color-mix(in srgb, var(--shell-panelMuted) 20%, transparent)',
                    flexShrink: 0,
                  }}
                >
                  P{paneIndex}
                </span>
              </>
            ) : null}
            <button
              ref={targetSwitcherBtnRef}
              type="button"
              data-mac-stage-popover-root="true"
              data-testid={`mac-pane-target-switcher-${pane.id}`}
              aria-expanded={targetMenuOpen}
              title="跨服务器快速切换显示器、应用窗口或终端会话"
              onPointerDown={(event) => event.stopPropagation()}
              onMouseDown={(event) => event.stopPropagation()}
              onClick={(event) => {
                event.stopPropagation();
                setTargetMenuOpen((prev) => !prev);
              }}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
                minWidth: 0,
                maxWidth: '100%',
                background: targetMenuOpen ? 'color-mix(in srgb, var(--shell-panelText) 14%, transparent)' : 'transparent',
                border: '1px solid transparent',
                borderRadius: 5,
                color: 'inherit',
                padding: '1px 6px',
                fontSize: 11,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              <span
                aria-hidden="true"
                style={{
                  width: 6,
                  height: 6,
                  borderRadius: 999,
                  background: statusDotColor,
                  flexShrink: 0,
                }}
              />
              <span
                style={{
                  fontSize: 11,
                  padding: '0 4px',
                  borderRadius: 4,
                  border: '1px solid color-mix(in srgb, currentColor 28%, transparent)',
                  opacity: 0.85,
                  flexShrink: 0,
                }}
              >
                {microHeader.modeBadge}
              </span>
              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {activeTab?.remoteStreamSlot?.title
                  ? `${microHeader.serverLabel} · ${activeTab.remoteStreamSlot.title}`
                  : `${microHeader.serverLabel} · ${microHeader.targetLabel}`}
              </span>
              {microHeader.extraTabCount > 0 && splitVisible ? (
                <span style={{ fontSize: 11, opacity: 0.72, flexShrink: 0 }}>+{microHeader.extraTabCount}</span>
              ) : null}
              <span aria-hidden="true" style={{ opacity: 0.72, fontSize: 11, flexShrink: 0 }}>▾</span>
            </button>
          </div>
          {targetMenuOpen ? (() => {
            const btnRect = targetSwitcherBtnRef.current?.getBoundingClientRect();
            const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
            const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
            const menuWidth = Math.min(310, Math.max(220, vw - 20));
            const fixedLeft = btnRect ? Math.max(8, Math.min(btnRect.left, vw - menuWidth - 8)) : 8;
            const fixedTop = btnRect ? Math.max(btnRect.bottom + 4, 8) : 40;
            const maxH = Math.max(120, Math.min(380, vh - fixedTop - 8));
            return (
            <div
              ref={targetMenuRef}
              data-mac-stage-popover-root="true"
              data-testid={`mac-pane-target-menu-${pane.id}`}
              role="menu"
              aria-label="切换当前面板内容或机器"
              onPointerDown={(event) => event.stopPropagation()}
              onMouseDown={(event) => event.stopPropagation()}
              onClick={(event) => event.stopPropagation()}
              style={{
                position: btnRect ? 'fixed' : 'absolute',
                top: btnRect ? fixedTop : 'calc(100% + 4px)',
                left: btnRect ? fixedLeft : 6,
                zIndex: 1420,
                width: menuWidth,
                maxHeight: maxH,
                borderRadius: 10,
                border: '1px solid var(--shell-border, rgba(148, 163, 184, 0.32))',
                background: 'var(--shell-panelSurface, #161b26)',
                color: 'var(--shell-panelText, #e2e8f0)',
                display: 'flex',
                flexDirection: 'column',
                overflow: 'hidden',
              }}
            >
              {switcherTierSpec.showHostList ? (
                <div
                  data-testid={`mac-dual-switcher-servers-${pane.id}`}
                  style={{ display: 'flex', flexDirection: 'column', gap: 4, padding: 8, overflowY: 'auto', maxHeight: 378 }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, paddingBottom: 4, borderBottom: '1px solid rgba(148, 163, 184, 0.16)' }}>
                    {switcherTierSpec.backTier && (currentPaneHost || activeTab?.kind === 'local-tmux') ? (
                      <button
                        type="button"
                        className="mac-secondary-button"
                        style={{ minHeight: 22, padding: '0 6px', fontSize: 11 }}
                        onClick={() => setSwitcherStep(switcherTierSpec.backTier!)}
                      >
                        {switcherTierSpec.backLabel}
                      </button>
                    ) : <span />}
                    <span style={{ fontSize: 11, fontWeight: 600, color: 'var(--shell-panelMuted)' }}>
                      {switcherTierSpec.title} ({visibleHosts.length})
                    </span>
                  </div>
                  {visibleHosts.length === 0 ? (
                    <div style={{ fontSize: 11, color: 'var(--shell-panelMuted)', padding: '6px 8px' }}>
                      暂无在线且支持串流的主机
                    </div>
                  ) : null}
                  {visibleHosts.map((host) => {
                    const isCurrent = currentPaneHost?.id === host.id;
                    const canStream = supportsRemoteWindowHost(host);
                    return (
                      <button
                        key={host.id}
                        type="button"
                        data-testid={`mac-dual-server-${host.id}`}
                        onClick={() => {
                          setSelectedSwitcherHostId(host.id);
                          setSwitcherStep(isCurrent ? 'current-stream' : 'host-actions');
                        }}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 6,
                          width: '100%',
                          textAlign: 'left',
                          padding: '6px 8px',
                          borderRadius: 6,
                          fontSize: 11,
                          fontWeight: isCurrent ? 700 : 500,
                          background: isCurrent ? 'var(--shell-panelActive)' : 'transparent',
                          color: isCurrent ? 'var(--shell-panelActiveText)' : 'var(--shell-panelText)',
                          border: isCurrent ? '1px solid currentColor' : '1px solid transparent',
                          cursor: 'pointer',
                        }}
                      >
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: 1 }}>
                          {isCurrent ? <span aria-hidden="true" style={{ width: 6, height: 6, borderRadius: 999, background: 'currentColor', flexShrink: 0 }} /> : null}
                          <span>{host.name || host.bridgeHost}</span>
                        </span>
                        <span style={{ fontSize: 11, opacity: 0.72, flexShrink: 0 }}>
                          {canStream ? '屏 ›' : 'TUI ›'}
                        </span>
                      </button>
                    );
                  })}
                  <button
                    type="button"
                    data-testid="mac-dual-server-local"
                    onClick={() => {
                      setSelectedSwitcherHostId('__local__');
                      setSwitcherStep('current-stream');
                    }}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 6,
                      width: '100%',
                      textAlign: 'left',
                      padding: '6px 8px',
                      borderRadius: 6,
                      fontSize: 11,
                      fontWeight: activeTab?.kind === 'local-tmux' ? 700 : 500,
                      background: activeTab?.kind === 'local-tmux' ? 'var(--shell-panelActive)' : 'transparent',
                      color: activeTab?.kind === 'local-tmux' ? 'var(--shell-panelActiveText)' : 'var(--shell-panelText)',
                      border: '1px solid transparent',
                      cursor: 'pointer',
                    }}
                  >
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                      {activeTab?.kind === 'local-tmux' ? <span aria-hidden="true" style={{ width: 6, height: 6, borderRadius: 999, background: 'currentColor', flexShrink: 0 }} /> : null}
                      <span>本机 Shell</span>
                    </span>
                    <span style={{ fontSize: 11, opacity: 0.72 }}>tmux ›</span>
                  </button>
                </div>
              ) : (
                <div
                  data-testid={`mac-dual-switcher-targets-${pane.id}`}
                  data-switcher-tier={switcherTierSpec.tier}
                  style={{ display: 'flex', flexDirection: 'column', gap: 6, padding: 8, overflowY: 'auto', maxHeight: 378 }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, paddingBottom: 4, borderBottom: '1px solid rgba(148, 163, 184, 0.16)' }}>
                    {switcherTierSpec.backTier ? (
                      <button
                        type="button"
                        className="mac-secondary-button"
                        data-testid={`mac-pane-switcher-back-${pane.id}`}
                        style={{ minHeight: 22, padding: '0 6px', fontSize: 11, flexShrink: 0 }}
                        onClick={() => setSwitcherStep(switcherTierSpec.backTier!)}
                      >
                        {switcherTierSpec.backLabel}
                      </button>
                    ) : (
                      <span style={{ fontSize: 11, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {selectedSwitcherHostId === '__local__'
                          ? '本机终端与浏览器'
                          : (selectedSwitcherHost?.name || switcherTierSpec.title)}
                      </span>
                    )}
                    {isSameLiveStreamHost && panelTargetMenuState && (switcherTierSpec.showCurrentHostApps || switcherTierSpec.showDisplays) ? (
                      <button
                        type="button"
                        className="mac-secondary-button"
                        data-testid={`mac-pane-target-refresh-${pane.id}`}
                        onClick={() => panelTargetMenuState.refreshTargets()}
                        style={{ minHeight: 20, padding: '0 6px', fontSize: 11, flexShrink: 0 }}
                      >
                        刷新
                      </button>
                    ) : null}
                  </div>

                  {selectedSwitcherHostId === '__local__' ? (
                    <>
                      <button
                        type="button"
                        className="mac-secondary-button"
                        onClick={() => {
                          onSelectPaneContent(pane.id, 'local-shell');
                          setTargetMenuOpen(false);
                        }}
                        style={{ width: '100%', justifyContent: 'flex-start', fontSize: 11, minHeight: 28, padding: '4px 8px' }}
                      >
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                          <MinimalIcon name="terminal" size={13} />
                          <span>本屏打开本机 tmux 终端</span>
                        </span>
                      </button>
                      <button
                        type="button"
                        className="mac-secondary-button"
                        onClick={() => {
                          onSelectPaneContent(pane.id, 'web');
                          setTargetMenuOpen(false);
                        }}
                        style={{ width: '100%', justifyContent: 'flex-start', fontSize: 11, minHeight: 28, padding: '4px 8px' }}
                      >
                        🌐 本屏打开内置 Web 浏览器
                      </button>
                      <button
                        type="button"
                        data-testid={`mac-pane-switcher-other-hosts-${pane.id}`}
                        className="mac-secondary-button"
                        style={{ width: '100%', justifyContent: 'space-between', fontSize: 11, minHeight: 26, padding: '4px 8px', marginTop: 2 }}
                        onClick={() => setSwitcherStep('choose-host')}
                      >
                        <span>切换其他机器</span>
                        <span aria-hidden="true">›</span>
                      </button>
                    </>
                  ) : switcherTierSpec.showCurrentHostApps && isSameLiveStreamHost && panelTargetMenuState ? (
                    <>
                      {switcherTierSpec.showDetachFromGroupButton
                      && panelTargetMenuState.isCombinedGroup
                      && panelTargetMenuState.canDetachStandalone
                      && panelTargetMenuState.onDetachStandalone ? (
                        <button
                          type="button"
                          className="mac-primary-button"
                          data-testid={`mac-pane-switcher-detach-standalone-${pane.id}`}
                          onClick={() => {
                            panelTargetMenuState.onDetachStandalone?.();
                            setTargetMenuOpen(false);
                          }}
                          style={{ width: '100%', justifyContent: 'center', fontSize: 11, minHeight: 28, padding: '4px 8px' }}
                        >
                          把当前面板切为独立单流
                        </button>
                      ) : switcherTierSpec.showDetachFromGroupButton
                      && panelTargetMenuState.canRejoinCombinedGroup
                      && panelTargetMenuState.onRejoinCombinedGroup ? (
                        <button
                          type="button"
                          className="mac-primary-button"
                          data-testid={`mac-pane-switcher-rejoin-group-${pane.id}`}
                          onClick={() => {
                            panelTargetMenuState.onRejoinCombinedGroup?.();
                            setTargetMenuOpen(false);
                          }}
                          style={{ width: '100%', justifyContent: 'center', fontSize: 11, minHeight: 28, padding: '4px 8px' }}
                        >
                          把当前窗口加回主机组合
                        </button>
                      ) : null}

                      {panelTargetMenuState.appTargets.length > 0 ? (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                          <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--shell-panelMuted)' }}>
                            本机应用 ({panelTargetMenuState.appTargets.length})
                          </div>
                          {panelTargetMenuState.appTargets.map((win) => {
                            const isCurrent = panelTargetMenuState.activeTarget?.streamTargetId === win.streamTargetId;
                            const winLabel = win.videoTarget.ownerName || win.videoTarget.title || win.videoTarget.windowId;
                            const winSubTitle = win.videoTarget.title && win.videoTarget.title !== winLabel ? win.videoTarget.title : '';
                            const activeStatus = resolveTargetActiveGroupStatus(win.streamTargetId, panelTargetMenuState.activeGroups);
                            return (
                              <button
                                key={win.streamTargetId}
                                type="button"
                                role="menuitem"
                                data-testid={`mac-pane-target-option-${win.streamTargetId}`}
                                className="mac-secondary-button"
                                onClick={() =>
                                  dispatchDualSwitcherSelection('inplace', 'app-window', selectedSwitcherHost, { appWin: win })
                                }
                                style={{
                                  width: '100%',
                                  minWidth: 0,
                                  justifyContent: 'space-between',
                                  textAlign: 'left',
                                  fontSize: 11,
                                  minHeight: 26,
                                  padding: '3px 8px',
                                  borderColor: isCurrent ? 'var(--shell-accent, #6366f1)' : undefined,
                                }}
                              >
                                <span style={{ minWidth: 0, flex: 1 }}>
                                  <span style={{ display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                    {winLabel}
                                  </span>
                                  {winSubTitle ? (
                                    <span style={{ display: 'block', fontSize: 11, color: 'var(--shell-panelMuted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                      {winSubTitle}
                                    </span>
                                  ) : null}
                                </span>
                                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
                                  {activeStatus.label ? (
                                    <span style={{ fontSize: 11, padding: '1px 4px', borderRadius: 4, background: 'rgba(16, 185, 129, 0.18)', color: '#6ee7b7' }}>
                                      {activeStatus.label}
                                    </span>
                                  ) : null}
                                  {isCurrent ? <span>✓</span> : null}
                                </span>
                              </button>
                            );
                          })}
                        </div>
                      ) : (
                        <div style={{ fontSize: 11, color: 'var(--shell-panelMuted)', padding: '6px 2px' }}>
                          暂无可切换的应用窗口，点击右上角刷新。
                        </div>
                      )}

                      <div style={{ display: 'flex', flexDirection: 'column', gap: 4, paddingTop: 4, borderTop: '1px solid rgba(148, 163, 184, 0.16)' }}>
                        {switcherTierSpec.nextTier && switcherTierSpec.nextTierLabel ? (
                          <button
                            type="button"
                            data-testid={`mac-pane-switcher-tier2-${pane.id}`}
                            className="mac-secondary-button"
                            style={{ width: '100%', justifyContent: 'space-between', fontSize: 11, minHeight: 26, padding: '4px 8px' }}
                            onClick={() => setSwitcherStep(switcherTierSpec.nextTier!)}
                          >
                            <span>{switcherTierSpec.nextTierLabel}</span>
                          </button>
                        ) : null}
                        <button
                          type="button"
                          data-testid={`mac-pane-switcher-other-hosts-${pane.id}`}
                          className="mac-secondary-button"
                          style={{ width: '100%', justifyContent: 'space-between', fontSize: 11, minHeight: 26, padding: '4px 8px' }}
                          onClick={() => setSwitcherStep('choose-host')}
                        >
                          <span>切换其他机器 ›</span>
                        </button>
                      </div>
                    </>
                  ) : switcherTierSpec.tier === 'host-sources' && isSameLiveStreamHost && panelTargetMenuState ? (
                    <>
                      {switcherTierSpec.showActiveGroups && switcherPolicy.allowCompositeGroupSwitch && panelTargetMenuState.activeGroups.length > 0 ? (
                        <div
                          data-testid={`mac-pane-active-groups-${pane.id}`}
                          style={{ display: 'flex', flexDirection: 'column', gap: 4, paddingBottom: 4, borderBottom: '1px solid rgba(148, 163, 184, 0.16)' }}
                        >
                          <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--shell-panelMuted)' }}>
                            正在串流的编码组 ({panelTargetMenuState.activeGroups.length})
                          </div>
                          {panelTargetMenuState.activeGroups.map((group) => {
                            const isAppGroup = group.kind === 'app-group';
                            return (
                              <div
                                key={group.groupId}
                                style={{
                                  display: 'flex',
                                  flexDirection: 'column',
                                  gap: 3,
                                  padding: '4px 6px',
                                  borderRadius: 6,
                                  border: '1px solid rgba(148, 163, 184, 0.22)',
                                  background: 'var(--shell-panelBg)',
                                }}
                              >
                                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, fontSize: 11 }}>
                                  <span style={{ fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                    {group.title}
                                  </span>
                                  <span style={{ color: 'var(--shell-panelMuted)', flexShrink: 0 }}>
                                    {group.subscriberCount} 端
                                  </span>
                                </div>
                                {isAppGroup && group.members.length > 0 ? (
                                  <div style={{ fontSize: 11, color: 'var(--shell-panelMuted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                    {group.members.map((m) => m.title).join(' · ')}
                                  </div>
                                ) : null}
                                <div style={{ display: 'flex', gap: 4 }}>
                                  <button
                                    type="button"
                                    className="mac-primary-button"
                                    style={{ flex: 1, fontSize: 11, minHeight: 22, padding: '2px 6px' }}
                                    onClick={() =>
                                      dispatchDualSwitcherSelection('inplace', 'active-group', selectedSwitcherHost, { group })
                                    }
                                  >
                                    {isAppGroup ? '加入组合' : '加入此流'}
                                  </button>
                                  {isAppGroup ? (
                                    <button
                                      type="button"
                                      className="mac-secondary-button"
                                      style={{ fontSize: 11, minHeight: 22, padding: '2px 6px' }}
                                      onClick={() => {
                                        panelTargetMenuState.editGroup(group);
                                        setTargetMenuOpen(false);
                                      }}
                                    >
                                      修改组合
                                    </button>
                                  ) : null}
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      ) : null}

                      {switcherTierSpec.showDisplays && panelTargetMenuState.displays.length > 0 ? (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                          <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--shell-panelMuted)' }}>
                            物理显示器 ({panelTargetMenuState.displays.length})
                          </div>
                          {panelTargetMenuState.displays.map((disp) => {
                            const isCurrent = panelTargetMenuState.activeTarget?.streamTargetId === disp.streamTargetId;
                            return (
                              <button
                                key={disp.streamTargetId}
                                type="button"
                                role="menuitem"
                                data-testid={`mac-pane-target-option-${disp.streamTargetId}`}
                                className="mac-secondary-button"
                                onClick={() =>
                                  dispatchDualSwitcherSelection('inplace', 'display', selectedSwitcherHost, { display: disp })
                                }
                                style={{
                                  width: '100%',
                                  justifyContent: 'space-between',
                                  textAlign: 'left',
                                  fontSize: 11,
                                  minHeight: 25,
                                  padding: '2px 8px',
                                  borderColor: isCurrent ? 'var(--shell-accent, #6366f1)' : undefined,
                                }}
                              >
                                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                  {disp.videoTarget.title || disp.videoTarget.windowId}
                                </span>
                                {isCurrent ? <span>✓</span> : null}
                              </button>
                            );
                          })}
                        </div>
                      ) : null}

                      {switcherTierSpec.showVirtualDisplays
                      && panelTargetMenuState.hasVirtualDisplaySupport
                      && panelTargetMenuState.launchVirtualDisplay
                      && (panelTargetMenuState.virtualDisplayPresets?.length ?? 0) > 0 ? (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 4 }}>
                            <span style={{ fontSize: 11, fontWeight: 600, color: 'var(--shell-panelMuted)' }}>
                              虚拟屏预设
                            </span>
                            {!isFloatingWindow && onLaunchTargetInFloatingWindow ? (
                              <button
                                type="button"
                                data-testid="mac-pane-virtual-launch-floating-toggle"
                                className={paneVirtualLaunchFloating ? 'mac-primary-button' : 'mac-secondary-button'}
                                aria-pressed={paneVirtualLaunchFloating}
                                onClick={() => setPaneVirtualLaunchFloating((v) => !v)}
                                style={{ fontSize: 11, minHeight: 18, padding: '1px 5px' }}
                              >
                                {paneVirtualLaunchFloating ? '✓ 以浮窗启动' : '以浮窗启动'}
                              </button>
                            ) : null}
                          </div>
                          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                            {panelTargetMenuState.virtualDisplayPresets!.map((preset) => {
                              const presetKey = 'id' in preset ? preset.id : `${preset.width}x${preset.height}`;
                              return (
                              <button
                                key={presetKey}
                                type="button"
                                className="mac-secondary-button"
                                data-testid={`mac-pane-virtual-preset-${presetKey}`}
                                onClick={() => {
                                  panelTargetMenuState.launchVirtualDisplay?.(
                                    preset.width,
                                    preset.height,
                                    undefined,
                                    !isFloatingWindow && onLaunchTargetInFloatingWindow ? paneVirtualLaunchFloating : false,
                                  );
                                  setTargetMenuOpen(false);
                                }}
                                style={{ fontSize: 11, minHeight: 24, padding: '2px 6px' }}
                              >
                                {preset.label}
                              </button>
                              );
                            })}
                          </div>
                        </div>
                      ) : null}

                      {selectedSwitcherHost && onBindPaneHost ? (
                        <div style={{ display: 'flex', gap: 4, paddingTop: 4, borderTop: '1px solid rgba(148, 163, 184, 0.16)' }}>
                          <button
                            type="button"
                            className="mac-secondary-button"
                            onClick={() => dispatchDualSwitcherSelection('inplace', 'server-tui', selectedSwitcherHost)}
                            style={{ flex: 1, fontSize: 11, minHeight: 24 }}
                          >
                            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                              <MinimalIcon name="terminal" size={12} />
                              <span>切到终端</span>
                            </span>
                          </button>
                          <button
                            type="button"
                            className="mac-secondary-button"
                            onClick={() => dispatchDualSwitcherSelection('split-right', 'server-stream', selectedSwitcherHost)}
                            style={{ flex: 1, fontSize: 11, minHeight: 24 }}
                          >
                            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                              <MinimalIcon name="split" size={12} />
                              <span>分屏新开应用</span>
                            </span>
                          </button>
                        </div>
                      ) : null}

                      <div style={{ display: 'flex', flexDirection: 'column', gap: 4, paddingTop: 4, borderTop: '1px solid rgba(148, 163, 184, 0.16)' }}>
                        {isSameLiveStreamHost && panelTargetMenuState && panelTargetMenuState.appTargets.length > 0 ? (
                          <button
                            type="button"
                            data-testid={`mac-pane-switcher-apps-${pane.id}`}
                            className="mac-secondary-button"
                            style={{ width: '100%', justifyContent: 'space-between', fontSize: 11, minHeight: 26, padding: '4px 8px' }}
                            onClick={() => setSwitcherStep('current-stream')}
                          >
                            <span>本机应用 ({panelTargetMenuState.appTargets.length}) ›</span>
                          </button>
                        ) : null}
                        <button
                          type="button"
                          data-testid={`mac-pane-switcher-other-hosts-${pane.id}`}
                          className="mac-secondary-button"
                          style={{ width: '100%', justifyContent: 'space-between', fontSize: 11, minHeight: 26, padding: '4px 8px' }}
                          onClick={() => setSwitcherStep('choose-host')}
                        >
                          <span>{switcherTierSpec.nextTierLabel ?? '切换其他机器 ›'}</span>
                        </button>
                      </div>
                    </>
                  ) : selectedSwitcherHost ? (
                    <>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                        <div style={{ fontSize: 12, fontWeight: 600 }}>
                          {selectedSwitcherHost.name || selectedSwitcherHost.bridgeHost}
                        </div>
                        <div style={{ fontSize: 11, color: 'var(--shell-panelMuted)' }}>
                          {selectedSwitcherHost.bridgeHost}:{selectedSwitcherHost.bridgePort}
                        </div>
                      </div>
                      {supportsRemoteWindowHost(selectedSwitcherHost) && onBindPaneHost ? (
                        <>
                          <button
                            type="button"
                            role="menuitem"
                            data-testid={'mac-dual-switch-stream-' + selectedSwitcherHost.id}
                            className="mac-primary-button"
                            onClick={() => rebindCurrentPaneToHost(selectedSwitcherHost, 'stream:fullscreen')}
                            style={{ width: '100%', justifyContent: 'flex-start', fontSize: 11, minHeight: 28, padding: '4px 8px' }}
                          >
                            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                              <MinimalIcon name="display" size={13} />
                              <span>本屏切换：全屏桌面（默认）</span>
                            </span>
                          </button>
                          <button
                            type="button"
                            role="menuitem"
                            data-testid={'mac-dual-switch-standalone-' + selectedSwitcherHost.id}
                            className="mac-secondary-button"
                            onClick={() => rebindCurrentPaneToHost(selectedSwitcherHost, 'stream:standalone')}
                            style={{ width: '100%', justifyContent: 'flex-start', fontSize: 11, minHeight: 28, padding: '4px 8px' }}
                          >
                            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                              <MinimalIcon name="layout-single" size={13} />
                              <span>本屏切换：独立串流（选显示器/窗口）</span>
                            </span>
                          </button>
                          <button
                            type="button"
                            role="menuitem"
                            data-testid={`mac-dual-split-stream-${selectedSwitcherHost.id}`}
                            className="mac-secondary-button"
                            onClick={() => dispatchDualSwitcherSelection('split-right', 'server-stream', selectedSwitcherHost)}
                            style={{ width: '100%', justifyContent: 'flex-start', fontSize: 11, minHeight: 28, padding: '4px 8px' }}
                          >
                            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                              <MinimalIcon name="split" size={13} />
                              <span>右侧分屏：全屏桌面</span>
                            </span>
                          </button>
                        </>
                      ) : null}
                      {onBindPaneHost ? (
                        <>
                          <button
                            type="button"
                            role="menuitem"
                            data-testid={'mac-dual-switch-tui-' + selectedSwitcherHost.id}
                            className="mac-secondary-button"
                            onClick={() => dispatchDualSwitcherSelection('inplace', 'server-tui', selectedSwitcherHost)}
                            style={{ width: '100%', justifyContent: 'flex-start', fontSize: 11, minHeight: 28, padding: '4px 8px' }}
                          >
                            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                              <MinimalIcon name="terminal" size={13} />
                              <span>本屏切换到此机 TUI 终端</span>
                            </span>
                          </button>
                          <button
                            type="button"
                            role="menuitem"
                            data-testid={`mac-dual-split-tui-${selectedSwitcherHost.id}`}
                            className="mac-secondary-button"
                            onClick={() => dispatchDualSwitcherSelection('split-right', 'server-tui', selectedSwitcherHost)}
                            style={{ width: '100%', justifyContent: 'flex-start', fontSize: 11, minHeight: 28, padding: '4px 8px' }}
                          >
                            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                              <MinimalIcon name="split" size={13} />
                              <span>右侧分屏打开此机 TUI 终端</span>
                            </span>
                          </button>
                        </>
                      ) : null}
                      <button
                        type="button"
                        role="menuitem"
                        data-testid={`mac-dual-newwin-${selectedSwitcherHost.id}`}
                        className="mac-secondary-button"
                        onClick={() => dispatchDualSwitcherSelection('new-window', 'server-stream', selectedSwitcherHost)}
                        style={{ width: '100%', justifyContent: 'flex-start', fontSize: 11, minHeight: 26, padding: '4px 8px' }}
                      >
                        ↗ 新建独立窗口（可投到副屏）
                      </button>
                      {switcherTierSpec.tier !== 'host-actions' ? (
                        <button
                          type="button"
                          data-testid={`mac-pane-switcher-other-hosts-${pane.id}`}
                          className="mac-secondary-button"
                          style={{ width: '100%', justifyContent: 'space-between', fontSize: 11, minHeight: 26, padding: '4px 8px' }}
                          onClick={() => setSwitcherStep('choose-host')}
                        >
                          <span>切换其他机器 ›</span>
                        </button>
                      ) : null}
                    </>
                  ) : (
                    <div style={{ fontSize: 11, color: 'var(--shell-panelMuted)' }}>
                      暂无已保存服务器，点击下方新建连接
                    </div>
                  )}
                </div>
              )}
            </div>
            );
          })() : null}
          <div className={paneLayout.showFloatingWindowActions ? 'mac-floating-window-header__actions' : undefined} style={paneLayout.showFloatingWindowActions ? undefined : { display: 'inline-flex', alignItems: 'center', gap: 2, flexShrink: 0, position: 'relative' }}>
            {paneLayout.showFloatingWindowActions ? (
              <>
                {activeTab?.kind === 'remote-stream' || floatingAspectLabel ? (
                  <button
                    ref={floatingResBtnRef}
                    type="button"
                    className="mac-floating-window-header__ratio"
                    data-mac-stage-popover-root="true"
                    data-testid="mac-floating-window-ratio"
                    aria-expanded={floatingResolutionOpen}
                    aria-label="调整字体大小与远端分辨率"
                    title="调整字体大小与远端分辨率"
                    onPointerDown={(e) => e.stopPropagation()}
                    onClick={(e) => {
                      e.stopPropagation();
                      const tier = panelTargetMenuState?.stageFontTier ?? readSelectedStageFontTier();
                      const dims = (panelTargetMenuState?.stageFontTiers ?? readStageFontTierConfig())[tier];
                      setTargetMenuOpen(false);
                      setFloatingNetworkOpen(false);
                      setFloatingResError(null);
                      setFloatingFontError(null);
                      setFloatingFontWidth(String(dims.width));
                      setFloatingFontHeight(String(dims.height));
                      setFloatingResolutionOpen((v) => !v);
                    }}
                  >
                    {floatingAspectLabel || '分辨率'}
                  </button>
                ) : null}
                {floatingResolutionOpen ? renderFloatingResolutionPopover() : null}
                <button
                  type="button"
                  className="mac-secondary-button"
                  data-testid="mac-floating-shot-button"
                  aria-label="截屏"
                  title="截取当前画面"
                  style={{ minHeight: 22, padding: '0 6px', fontSize: 11, display: 'inline-flex', alignItems: 'center', gap: 3 }}
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={(e) => {
                    e.stopPropagation();
                    setTargetMenuOpen(false);
                    setFloatingResolutionOpen(false);
                    setFloatingNetworkOpen(false);
                    paneShotTriggerRef.current?.();
                  }}
                >
                  <MinimalIcon name="screenshot" size={12} />
                </button>
                <button
                  ref={floatingNetBtnRef}
                  type="button"
                  className="mac-secondary-button"
                  data-mac-stage-popover-root="true"
                  data-testid="mac-floating-network-button"
                  aria-label="网络与串流配置"
                  aria-expanded={floatingNetworkOpen}
                  title="网络路由、画质、码率与重连"
                  style={{ minHeight: 22, padding: '0 6px', fontSize: 11 }}
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={(e) => {
                    e.stopPropagation();
                    setTargetMenuOpen(false);
                    setFloatingResolutionOpen(false);
                    setFloatingNetworkOpen((v) => !v);
                  }}
                >
                  网络
                </button>
                {floatingNetworkOpen ? renderFloatingNetworkPopover() : null}
                {onToggleFloatingPinOnTop ? (
                  <button
                    type="button"
                    className={floatingPinnedOnTop ? 'mac-primary-button' : 'mac-secondary-button'}
                    data-testid="mac-floating-pin-button"
                    aria-pressed={floatingPinnedOnTop}
                    title={floatingPinnedOnTop ? '当前已钉在最前，点击取消' : '点击钉在最前（跨全屏应用置顶）'}
                    style={{ minHeight: 22, padding: '0 6px', fontSize: 11 }}
                    onPointerDown={(e) => e.stopPropagation()}
                    onClick={(e) => {
                      e.stopPropagation();
                      onToggleFloatingPinOnTop();
                    }}
                  >
                    {floatingPinnedOnTop ? '已钉最前' : '钉在最前'}
                  </button>
                ) : null}
                {onMinimizeFloatingToOrb ? (
                  <button
                    type="button"
                    className="mac-secondary-button"
                    data-testid="mac-floating-orb-button"
                    title="缩小为悬浮小球"
                    style={{ minHeight: 22, padding: '0 6px', fontSize: 11 }}
                    onPointerDown={(e) => e.stopPropagation()}
                    onClick={(e) => {
                      e.stopPropagation();
                      onMinimizeFloatingToOrb();
                    }}
                  >
                    缩球
                  </button>
                ) : null}
                {onExitFloating ? (
                  <button
                    type="button"
                    className="mac-secondary-button"
                    data-testid="mac-floating-unfloat-button"
                    title="放大并恢复常规窗口尺寸"
                    style={{ minHeight: 22, padding: '0 6px', fontSize: 11 }}
                    onPointerDown={(e) => e.stopPropagation()}
                    onClick={(e) => {
                      e.stopPropagation();
                      onExitFloating();
                    }}
                  >
                    放大
                  </button>
                ) : null}
              </>
            ) : (
              <>
            {panelTargetMenuState?.canDetachStandalone && panelTargetMenuState.onDetachStandalone ? (
              <button
                type="button"
                className="mac-pane-icon-btn"
                data-testid={`mac-pane-header-detach-${pane.id}`}
                aria-label={resolveMacPaneHeaderActionSpec('detach').label}
                data-tooltip={resolveMacPaneHeaderActionSpec('detach').tooltip}
                title={resolveMacPaneHeaderActionSpec('detach').tooltip}
                onPointerDown={(e) => e.stopPropagation()}
                onMouseDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  panelTargetMenuState.onDetachStandalone?.();
                }}
              >
                <MinimalIcon name={resolveMacPaneHeaderActionSpec('detach').icon} size={16} />
              </button>
            ) : panelTargetMenuState?.canRejoinCombinedGroup && panelTargetMenuState.onRejoinCombinedGroup ? (
              <button
                type="button"
                className="mac-pane-icon-btn"
                data-testid={`mac-pane-header-rejoin-${pane.id}`}
                aria-label="加回组合"
                data-tooltip="将当前独立窗口重新加入主机共享组合（保持当前排版）"
                title="将当前独立窗口重新加入主机共享组合（保持当前排版）"
                onPointerDown={(e) => e.stopPropagation()}
                onMouseDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  panelTargetMenuState.onRejoinCombinedGroup?.();
                }}
              >
                <MinimalIcon name="grid" size={16} />
              </button>
            ) : null}
            <button
              type="button"
              className="mac-pane-icon-btn"
              aria-label={resolveMacPaneHeaderActionSpec('split-right').label}
              data-tooltip={resolveMacPaneHeaderActionSpec('split-right').tooltip}
              title={resolveMacPaneHeaderActionSpec('split-right').tooltip}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                onSplitPane(pane.id, 'right');
              }}
            >
              <MinimalIcon name={resolveMacPaneHeaderActionSpec('split-right').icon} size={16} />
            </button>
            <button
              type="button"
              className="mac-pane-icon-btn"
              aria-label={resolveMacPaneHeaderActionSpec('split-down').label}
              data-tooltip={resolveMacPaneHeaderActionSpec('split-down').tooltip}
              title={resolveMacPaneHeaderActionSpec('split-down').tooltip}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                onSplitPane(pane.id, 'down');
              }}
            >
              <MinimalIcon name={resolveMacPaneHeaderActionSpec('split-down').icon} size={16} />
            </button>
            {hasTerminal ? (
              <button
                ref={statusPopoverBtnRef}
                type="button"
                className="mac-pane-icon-btn"
                data-testid={`mac-terminal-status-toggle-${pane.id}`}
                aria-label={`连接状态：${localizedConnectionStatus}`}
                aria-expanded={statusPopoverOpen}
                data-tooltip={`${localizedConnectionStatus} · ${terminalSizeLabel}`}
                title={`${localizedConnectionStatus} · ${terminalSizeLabel}（点击展开重连/断开）`}
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  setStatusPopoverOpen((v) => !v);
                }}
              >
                <span
                  aria-hidden="true"
                  style={{
                    width: 8,
                    height: 8,
                    borderRadius: 999,
                    background: runtimeState.connection.status === 'connected'
                      ? '#22c55e'
                      : runtimeState.connection.status === 'connecting'
                        ? '#f59e0b'
                        : runtimeState.connection.status === 'error'
                          ? '#ef4444'
                          : '#64748b',
                    display: 'inline-block',
                  }}
                />
              </button>
            ) : null}
            {activeTab?.kind === 'web' ? (
              <button
                type="button"
                className="mac-pane-icon-btn"
                data-testid={`mac-pane-shot-trigger-${pane.id}`}
                aria-label="截屏"
                data-tooltip="截取当前网页画面"
                title="截取当前网页画面"
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  paneShotTriggerRef.current?.();
                }}
              >
                <MinimalIcon name="screenshot" size={14} />
              </button>
            ) : null}
            {((onOrbPane && activeTab && activeTab.kind !== 'empty') || (!onOrbPane && onMinimizeFloatingToOrb)) ? (
              <button
                type="button"
                className="mac-pane-icon-btn"
                data-testid={`mac-pane-orb-${pane.id}`}
                aria-label="缩成悬浮球"
                data-tooltip="将当前面板缩成独立悬浮球，主窗口保持不变"
                title="将当前面板缩成独立悬浮球，主窗口保持不变"
                onPointerDown={(event) => event.stopPropagation()}
                onClick={(event) => {
                  event.stopPropagation();
                  const canDetachOrb = Boolean(onOrbPane && activeTab && activeTab.kind !== 'empty');
                  const resolved = canDetachOrb ? resolvePaneFloatingAspect() : null;
                  void (canDetachOrb && resolved
                    ? onOrbPane!(pane.id, {
                        tab: activeTab!,
                        aspectRatio: resolved.aspectRatio,
                        contentWidth: resolved.contentWidth,
                        contentHeight: resolved.contentHeight,
                        orientation: resolved.orientation,
                      })
                    : onMinimizeFloatingToOrb?.());
                }}
              >
                <MinimalIcon name="circle" size={13} />
              </button>
            ) : null}
            {onFloatPane && activeTab && activeTab.kind !== 'empty' ? (
              <button
                type="button"
                className="mac-pane-icon-btn"
                data-testid={`mac-pane-float-${pane.id}`}
                aria-label={resolveMacPaneHeaderActionSpec('float').label}
                data-tooltip={resolveMacPaneHeaderActionSpec('float').tooltip}
                title={resolveMacPaneHeaderActionSpec('float').tooltip}
                onPointerDown={(event) => event.stopPropagation()}
                onClick={(event) => {
                  event.stopPropagation();
                  const resolved = resolvePaneFloatingAspect();
                  onFloatPane(pane.id, {
                    tab: activeTab,
                    aspectRatio: resolved.aspectRatio,
                    contentWidth: resolved.contentWidth,
                    contentHeight: resolved.contentHeight,
                    orientation: resolved.orientation,
                  });
                }}
              >
                <MinimalIcon name={resolveMacPaneHeaderActionSpec('float').icon} size={16} />
              </button>
            ) : null}
            {onTogglePaneFullscreen ? (
              <button
                type="button"
                className="mac-pane-icon-btn"
                data-testid={`mac-pane-fullscreen-${pane.id}`}
                aria-label={paneFullscreen ? '退出单屏全屏' : '单格全屏'}
                data-tooltip={paneFullscreen ? '退出单格全屏 (Esc)' : resolveMacPaneHeaderActionSpec('fullscreen').tooltip}
                title={paneFullscreen ? '退出单格全屏 (Esc)' : resolveMacPaneHeaderActionSpec('fullscreen').tooltip}
                aria-pressed={paneFullscreen}
                onPointerDown={(event) => event.stopPropagation()}
                onClick={(event) => {
                  event.stopPropagation();
                  onTogglePaneFullscreen(pane.id);
                }}
              >
                <MinimalIcon name={paneFullscreen ? 'exit-fullscreen' : resolveMacPaneHeaderActionSpec('fullscreen').icon} size={16} />
              </button>
            ) : null}
            {activeTab ? (
              <button
                type="button"
                className="mac-pane-icon-btn"
                data-testid={`mac-pane-close-${pane.id}`}
                aria-label={resolveMacPaneHeaderActionSpec('close').label}
                data-tooltip={resolveMacPaneHeaderActionSpec('close').tooltip}
                title={resolveMacPaneHeaderActionSpec('close').tooltip}
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  onCloseTab(pane.id, activeTab.id);
                }}
              >
                <MinimalIcon name={resolveMacPaneHeaderActionSpec('close').icon} size={16} />
              </button>
            ) : null}
              </>
            )}
          </div>
        </div>
      ) : null}
      {statusPopoverOpen && hasTerminal ? (
        <div
          ref={statusPopoverRef}
          className="mac-terminal-status-popover"
          data-testid={`mac-terminal-status-popover-${pane.id}`}
          style={{
            top: statusPopoverBtnRef.current ? statusPopoverBtnRef.current.getBoundingClientRect().bottom + 6 : 44,
            left: statusPopoverBtnRef.current
              ? Math.max(8, Math.min(statusPopoverBtnRef.current.getBoundingClientRect().right - 220, (typeof window !== 'undefined' ? window.innerWidth : 1280) - 228))
              : 8,
          }}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => e.stopPropagation()}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <span className={`mac-runtime-pill ${runtimeState.connection.status}`}>{localizedConnectionStatus}</span>
            <span className="mac-terminal-size" style={{ fontSize: 11, color: 'var(--shell-panelMuted)' }}>{terminalSizeLabel}</span>
          </div>
          {terminalLabel ? (
            <div style={{ fontSize: 11, color: 'var(--shell-panelMuted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {terminalLabel}
            </div>
          ) : null}
          {connectionError ? <div className="mac-terminal-error" style={{ fontSize: 11, padding: '6px 8px' }}>{connectionError}</div> : null}
          <div style={{ display: 'flex', gap: 6 }}>
            <button
              className="mac-secondary-button"
              type="button"
              data-testid={`mac-terminal-reconnect-${pane.id}`}
              disabled={!runtimeKey}
              style={{ flex: 1, minHeight: 28, fontSize: 12 }}
              onClick={() => {
                runtimeRegistry.reconnectRuntime(runtimeKey);
                setStatusPopoverOpen(false);
              }}
            >
              重连
            </button>
            <button
              className="mac-secondary-button"
              type="button"
              data-testid={`mac-terminal-disconnect-${pane.id}`}
              disabled={!runtimeKey}
              style={{ flex: 1, minHeight: 28, fontSize: 12 }}
              onClick={() => {
                runtimeRegistry.disconnectRuntime(runtimeKey);
                setStatusPopoverOpen(false);
              }}
            >
              断开
            </button>
          </div>
        </div>
      ) : null}
      {showInnerTabBar ? (
        <div
          data-testid={`mac-pane-drag-handle-${pane.id}`}
          onPointerDown={(e) => ((e.target as HTMLElement | null)?.closest('button,input')) ? undefined : (() => {
startPointerPaneDrag(e);
})()}
          style={{ cursor: canDragActiveTab ? 'grab' : undefined }}
        >
          <PaneTabs
            platform={platform}
            profile={profile}
            paneId={pane.id}
            paneIndex={paneIndex}
            isActivePane={isActivePane}
            tabs={tabDescriptors}
            onSelectTab={(tabId) => onSelectTab(pane.id, tabId)}
            onCloseTab={(tabId) => onCloseTab(pane.id, tabId)}
            onActivatePane={onActivatePane}
            onContextMenuTab={(tabId, anchor) => onContextMenuTab(pane.id, tabId, anchor)}
            onRenameTab={(tabId) => onRenameTab(pane.id, tabId)}
          />
        </div>
      ) : null}
      {renamingTab?.paneId === pane.id ? (
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '4px 8px', background: 'var(--shell-panelSurface)', borderBottom: '1px solid color-mix(in srgb, var(--shell-panelMuted) 30%, transparent)' }}>
          <input
            type="text"
            autoFocus
            data-testid={`mac-pane-tab-rename-input-${pane.id}`}
            value={renamingTab.title}
            onChange={(e) => onRenamingTabTitleChange?.(e.target.value)}
            onBlur={() => onCommitRenameTab?.()}
            onKeyDown={(e) => {
                            if ((Object.prototype.hasOwnProperty.call(MAC_TAB_RENAME_KEY_ACTION_TABLE, e.key))) {
              e.preventDefault();
              MAC_TAB_RENAME_KEY_ACTION_TABLE[e.key]!({
                commit: () => onCommitRenameTab?.(),
                cancel: () => onCancelRenameTab?.(),
              });
              }
            }}
            style={{ flex: 1, background: 'var(--shell-panelBg)', color: 'var(--shell-panelText)', border: '1px solid var(--shell-panelMuted)', borderRadius: 4, padding: '2px 6px', fontSize: 12 }}
          />
        </div>
      ) : null}
      {paneDragGhost ? (
        <div
          data-testid="mac-pane-drag-ghost"
          style={{
            position: 'fixed',
            left: paneDragGhost.x + 12,
            top: paneDragGhost.y + 12,
            zIndex: 9999,
            pointerEvents: 'none',
            padding: '5px 10px',
            borderRadius: 8,
            background: 'rgba(15, 23, 42, 0.94)',
            border: '1px solid rgba(59, 130, 246, 0.75)',
            color: '#e0f2fe',
            fontSize: 12,
            fontWeight: 600,
          }}
        >
          ✥ 移动 · {paneDragGhost.title}
        </div>
      ) : null}
      {dropZone ? (
        <div
          data-testid="mac-pane-drop-preview"
          data-drop-zone={dropZone}
          style={{
            position: 'absolute',
            ...resolvePaneDropPreviewStyle(dropZone),
            background: PANE_DOCK_CONFIG.previewBackground,
            border: PANE_DOCK_CONFIG.previewBorder,
            borderRadius: 6,
            pointerEvents: 'none',
            zIndex: 50,
            transition: PANE_DOCK_CONFIG.previewTransition,
            boxSizing: 'border-box',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          <span
            style={{
              fontSize: 12,
              fontWeight: 600,
              color: '#eff6ff',
              background: 'rgba(30, 64, 175, 0.9)',
              padding: '4px 10px',
              borderRadius: 999,
            }}
          >
            {dropZone === 'up'
              ? '放在上方分屏'
              : dropZone === 'down'
                ? '放在下方分屏'
                : dropZone === 'left'
                  ? '放在左侧分屏'
                  : dropZone === 'right'
                    ? '放在右侧分屏'
                    : '合并到此面板'}
          </span>
        </div>
      ) : null}
      <div
        ref={paneSurfaceRef}
        className="mac-terminal-surface"
        style={{ position: 'relative' }}
        {...(activeTab?.kind !== 'remote-stream' ? terminalDnD.dropHandlers : {})}
        {...(activeTab?.kind !== 'remote-stream' ? terminalDnD.pasteHandler : {})}
        onPointerDownCapture={() => {
                    if ((!isActivePane)) onActivatePane(pane.id);
        }}
      >
        {activeTab?.kind !== 'remote-stream' ? (
          <PanelDropOverlay
            active={terminalDnD.dragActive}
            action={terminalDnD.dragAction}
            label={terminalDnD.dropLabel}
            targetTitle={activeTab?.title || `P${paneIndex}`}
          />
        ) : null}
        <MacPanelScreenshot
          key={activeTab?.id}
          paneId={pane.id}
          surface={paneSurfaceRef}
          hideFloatingTrigger={activeTab?.kind === 'web' || isFloatingWindow}
          triggerRef={activeTab?.kind === 'web' || isFloatingWindow ? paneShotTriggerRef : undefined}
          stream={activeTab?.kind === 'remote-stream' && screenshotStream?.tabId === activeTab.id ? screenshotStream.stream : null}
        />
        {activeTab && pausedTabIds?.has(activeTab.id) ? (
          <div
            data-testid={`mac-paused-tab-${activeTab.id}`}
            style={{
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 12,
              flex: 1,
              width: '100%',
              height: '100%',
              padding: 24,
              background: 'var(--shell-panelBg)',
              color: 'var(--shell-panelText)',
            }}
          >
            <div style={{ fontSize: 15, fontWeight: 600 }}>⏸ 已暂停自动恢复 · {activeTab.title}</div>
            <div style={{ fontSize: 12, color: 'var(--shell-panelMuted)' }}>
              {activeTab.kind === 'remote-stream' ? '桌面串流未自动建立，点击下方按钮立即连接。' : 'TUI 会话未自动建立，点击下方按钮立即恢复。'}
            </div>
            <button
              type="button"
              className="mac-primary-button"
              data-testid={`mac-resume-paused-tab-${activeTab.id}`}
              onClick={() => onResumePausedTab?.(activeTab.id)}
            >
              ▶ 立即恢复连接
            </button>
          </div>
        ) : activeTab?.kind === 'remote-stream' ? (
          <>
            <MacRemoteWindowStage
              key={runtimeKey ? resolveMacTabRemoteStreamScope(runtimeKey, activeTab) : activeTab.id}
              open
              embedded
              isFloatingWindow={isFloatingWindow}
              active={isActivePane && !switchingHost}
              persistKey={runtimeKey ? resolveMacTabRemoteStreamScope(runtimeKey, activeTab) : undefined}
              streamSourceKind={resolveMacRemoteStreamSourceKind(activeTab)}
              sourcePersistKey={runtimeKey && activeTab.remoteStreamSourceKey
                ? buildMacRemoteStreamScope(runtimeKey, activeTab.remoteStreamSourceKey)
                : undefined}
              slotCrop={activeTab.remoteStreamSlot}
              dedicatedStreamMode={activeTab.remoteStreamMode}
              dedicatedTargetId={activeTab.remoteStreamTargetId}
              preferredAppName={activeTab.remoteStreamAppName}
              preferredAppBundleId={activeTab.remoteStreamAppBundleId}
              preferredSelectedTargetIds={activeTab.remoteStreamSelectedTargetIds}
              preferredSelectedApps={activeTab.remoteStreamSelectedApps}
              thumbHostKey={activeTab.persistedHostId || resolveTabTarget(activeTab, hosts)?.bridgeHost}
              hostEndpoint={activeTarget}
              preferBrowserTarget={activeTab.preferredTargetKind === 'browser'}
              transport={runtimeKey ? runtimeRegistry.getRuntime(runtimeKey) : null}
              onReconnectTransport={runtimeKey ? () => { runtimeRegistry.reconnectRuntime(runtimeKey); } : undefined}
              bridgeSettings={bridgeSettings}
              onRemoteStreamTargetChange={(info) => onRemoteStreamTargetChange?.(pane.id, activeTab.id, info)}
              onTiledSlotsChange={(slots) => onRemoteTiledSlotsChange?.(pane.id, activeTab.id, slots)}
              onToggleSplitDirection={() => onToggleSplitDirection?.(pane.id)}
              onOpenDedicatedStreamTab={(mode, appTarget) => onOpenDedicatedStreamTab?.(pane.id, activeTab.id, mode, appTarget)}
              onOpenStandaloneAppPanels={(apps) => onOpenStandaloneAppPanels?.(pane.id, activeTab.id, apps)}
              onDetachPanelStandaloneApp={(target) => onDetachPanelStandaloneApp?.(pane.id, activeTab.id, target)}
              onRejoinPanelCombinedGroup={(target) => onRejoinPanelCombinedGroup?.(pane.id, activeTab.id, target)}
              onAssignPanelAppTarget={(slot) => onAssignPanelAppTarget?.(pane.id, activeTab.id, slot)}
              onStreamSnapshot={(stream) => setScreenshotStream({ tabId: activeTab.id, stream })}
              onContentAspectRatioChange={setStreamContentDims}
              onPanelTargetMenuStateChange={setPanelTargetMenuState}
              onActiveTargetChange={(target) => (!target || !onAutoTitleTab) ? undefined : (() => {
const hostLabel = activeTab.draftTarget?.name?.trim() || activeTab.draftTarget?.bridgeHost?.trim() || 'Remote';
const targetLabel = isDesktopDisplayTarget(target)
                  ? (target.videoTarget.title?.trim() || '显示器')
                  : target.videoTarget.kind === 'iterm2-pane'
                  ? (target.videoTarget.title?.trim() || 'Pane')
                  : target.videoTarget.kind === 'app-window'
                    ? (target.videoTarget.ownerName?.trim() || target.videoTarget.title?.trim() || 'Window')
                    : (target.videoTarget.title?.trim() || '桌面');
const nextTitle = `${hostLabel} · ${targetLabel}`;
if ((nextTitle !== activeTab.title)) onAutoTitleTab(pane.id, activeTab.id, nextTitle);
})()}
              onOpenFiles={onOpenFiles}
              onOpenTransferHub={onOpenTransferHub}
              globalNetworkPriority={globalNetworkPriority}
              onGlobalNetworkPriorityChange={onGlobalNetworkPriorityChange}
              onRegisterDeliveryHandler={handleStreamDeliveryHandler}
              onRequestExternalDrop={onRequestExternalDrop}
              onNonRenderedContextMenu={onNonRenderedContextMenu
                ? (anchor) => onNonRenderedContextMenu(pane.id, activeTab.id, anchor)
                : undefined}
              onSwitchHost={visibleHosts.length > 0 && onBindPaneHost ? handleRequestSwitchHost : undefined}
              onSplitPane={(dir) => onSplitPane(pane.id, dir)}
              onLaunchTargetInFloatingWindow={onLaunchTargetInFloatingWindow
                ? (request) => onLaunchTargetInFloatingWindow(pane.id, activeTab.id, request)
                : undefined}
              onClose={() => onCloseTab(pane.id, activeTab.id)}
            />
            {switchingHost ? (
              <div
                className="mac-terminal-empty"
                data-testid={'mac-pane-switch-host-picker-' + pane.id}
                style={{
                  position: 'absolute',
                  inset: 0,
                  zIndex: 15,
                  background: 'var(--shell-panelBg)',
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  justifyContent: 'safe center',
                  gap: 14,
                  width: '100%',
                  height: '100%',
                  padding: 24,
                  overflowY: 'auto',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 10, width: '100%', maxWidth: 420 }}>
                  <button
                    type="button"
                    className="mac-secondary-button"
                    data-testid={'mac-pane-switch-host-cancel-' + pane.id}
                    onClick={() => setSwitchingHost(false)}
                    style={{ minHeight: 26, padding: '0 8px', fontSize: 11 }}
                  >
                    ← 返回当前画面 (Esc)
                  </button>
                  <div style={{ fontSize: 14, fontWeight: 600 }}>重新选择机器 · 远程桌面串流</div>
                </div>
                <div style={{ width: '100%', maxWidth: 420, display: 'flex', flexDirection: 'column', gap: 6 }}>
                  {visibleHosts.length === 0 ? (
                    <div style={{ fontSize: 12, color: 'var(--shell-panelMuted)' }}>暂无在线且支持串流的主机</div>
                  ) : null}
                  {visibleHosts.map((host) => (
                    <button
                      key={host.id}
                      type="button"
                      className="mac-secondary-button"
                      data-testid={'mac-pane-switch-bind-stream-' + host.id}
                      onClick={() => {
                        try {
                          const prevScope = activeTab?.kind === 'remote-stream' && runtimeKey
                            ? resolveMacTabRemoteStreamScope(runtimeKey, activeTab)
                            : null;
                          const prevHostId = activeTab?.persistedHostId ?? resolveTabTarget(activeTab, hosts)?.bridgeHost;
                                                    if ((onBindPaneHost?.(pane.id, host, 'remote-stream') === false)) return;
                                                    if ((prevScope && prevHostId !== host.id && prevHostId !== host.bridgeHost)) releaseMacRemoteStreamScope(prevScope);
                          setSwitchingHost(false);
                        } catch (error) {
                          setBindError(error instanceof Error ? error.message : String(error));
                        }
                      }}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 8,
                        width: '100%',
                        padding: '10px 12px',
                        minHeight: 44,
                        textAlign: 'left',
                      }}
                    >
                      <span style={{ fontSize: 13, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {host.name || host.bridgeHost}
                      </span>
                      <span style={{ fontSize: 11, color: 'var(--shell-panelMuted)', maxWidth: '55%', overflowWrap: 'anywhere' }}>
                        {host.bridgeHost}:{host.bridgePort}
                      </span>
                    </button>
                  ))}
                </div>
                {bindError && <p role="status">{bindError}</p>}
              </div>
            ) : null}
          </>
        ) : activeTab?.kind === 'web' ? (
          <div style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0, background: 'var(--shell-panelBg)' }}>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const normalized = /^https?:\/\//i.test(webUrlDraft.trim())
                  ? webUrlDraft.trim()
                  : `https://${webUrlDraft.trim()}`;
                setWebUrlDraft(normalized);
                setWebUrlActive(normalized);
                setWebLoadState('loading');
                setWebReloadNonce((n) => n + 1);
              }}
              className="mac-web-controls"
              style={{ minHeight: 34, height: 'auto', padding: '4px 6px' }}
            >
              {isElectronWebviewSupported ? (
                <>
                  <button type="button" className="mac-secondary-button" style={{ fontSize: 12, padding: '2px 7px', minHeight: 26 }} title="后退" onClick={() => webviewRef.current?.goBack?.()}>←</button>
                  <button type="button" className="mac-secondary-button" style={{ fontSize: 12, padding: '2px 7px', minHeight: 26 }} title="前进" onClick={() => webviewRef.current?.goForward?.()}>→</button>
                  <button type="button" className="mac-secondary-button" style={{ fontSize: 12, padding: '2px 7px', minHeight: 26 }} title="刷新" onClick={() => { setWebLoadState('loading'); setWebReloadNonce((n) => n + 1); webviewRef.current?.reload?.(); }}>↻</button>
                </>
              ) : null}
              <input
                type="text"
                placeholder="输入网址"
                value={webUrlDraft}
                onChange={(e) => setWebUrlDraft(e.target.value)}
                style={{
                  flex: 1,
                  minWidth: 0,
                  background: 'var(--shell-panelBg)',
                  color: 'var(--shell-panelText)',
                  border: '1px solid color-mix(in srgb, var(--shell-panelMuted) 42%, transparent)',
                  borderRadius: 6,
                  padding: '4px 8px',
                  fontSize: 12,
                }}
              />
              <button type="submit" className="mac-primary-button" style={{ fontSize: 12, minHeight: 26, padding: '0 10px' }}>
                前往
              </button>
            </form>
            {webLoadState !== 'loaded' ? (
              <div
                data-testid={`mac-web-status-banner-${pane.id}`}
                role="status"
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 8,
                  padding: '5px 10px',
                  fontSize: 11,
                  background: webLoadState === 'loading'
                    ? 'color-mix(in srgb, #2563eb 14%, var(--shell-panelSurface))'
                    : 'color-mix(in srgb, #f59e0b 16%, var(--shell-panelSurface))',
                  color: 'var(--shell-panelText)',
                  borderBottom: '1px solid color-mix(in srgb, var(--shell-panelMuted) 24%, transparent)',
                }}
              >
                <span>
                  {webLoadState === 'loading'
                    ? `正在加载 ${webUrlActive}…`
                    : webLoadState === 'timeout'
                      ? '网页加载超时或受阻，请检查网络后重试。'
                      : '网页加载失败，请检查网址或网络连接。'}
                </span>
                {webLoadState !== 'loading' ? (
                  <button
                    type="button"
                    className="mac-secondary-button"
                    style={{ fontSize: 11, minHeight: 22, padding: '0 8px', whiteSpace: 'nowrap' }}
                    onClick={() => {
                      setWebLoadState('loading');
                      setWebReloadNonce((n) => n + 1);
                      webviewRef.current?.reload?.();
                    }}
                  >
                    重试
                  </button>
                ) : null}
              </div>
            ) : null}
            {isElectronWebviewSupported ? (
              <webview
                key={`wv-${webReloadNonce}`}
                ref={webviewRef}
                src={webUrlActive}
                style={{ flex: 1, width: '100%', height: '100%', border: 'none', background: '#ffffff' }}
              />
            ) : (
              <iframe
                key={`if-${webReloadNonce}`}
                title={activeTab.title}
                src={webUrlActive}
                onLoad={() => setWebLoadState('loaded')}
                onError={() => setWebLoadState('error')}
                style={{ flex: 1, width: '100%', border: 'none', background: '#ffffff' }}
                sandbox="allow-scripts allow-same-origin allow-forms allow-popups"
              />
            )}
          </div>
        ) : hasTerminal ? (
          <>
            <div
              ref={terminalCanvasRef}
              className="mac-terminal-canvas"
              data-short-buffer={isLocalShortBuffer ? 'true' : undefined}
            >
              <MacTerminalView
                projection={runtimeState.render}
                active={isActivePane}
                allowDomFocus
                themeId={bridgeSettings.terminalThemeId}
                onInput={(data: string) => runtimeRegistry.sendInput(runtimeKey, data)}
                onResize={(cols: number, rows: number) => runtimeRegistry.resizeTerminal(runtimeKey, cols, rows)}
                onViewportChange={(viewState) => runtimeRegistry.updateViewport(runtimeKey, viewState as any)}
              />
            </div>
          </>
        ) : pendingBindKind === null && onCommitMultiPaneBatch ? (
          <MacNewTabHome
            paneId={pane.id}
            hosts={hosts}
            serverDirectoryServers={serverDirectoryServers}
            localSelfIdentity={localSelfIdentity}
            cloudLayouts={cloudLayouts}
            hostSharedGroups={hostSharedGroups}
            layoutProfiles={layoutProfiles}
            relayUsername={relayUsername}
            layoutSyncBusy={layoutSyncBusy}
            onSelectTuiQuick={() => {
                            if ((visibleHosts.length > 0 && onBindPaneHost)) setTabStep((current) => stepWorkspaceNewTab(current, TabAction.Terminal)); else onEmptyPaneClick(pane.id);
            }}
            onSelectStreamQuick={() => {
                            if ((visibleHosts.length > 0 && onBindPaneHost)) setTabStep((current) => stepWorkspaceNewTab(current, TabAction.Stream)); else onSelectPaneContent(pane.id, 'remote-stream');
            }}
            onSelectWebQuick={() => {
                            if ((visibleHosts.length > 0 && onBindPaneHost)) setChoosingWeb(true); else onSelectPaneContent(pane.id, 'web');
            }}
            onSelectLocalQuick={() => onSelectPaneContent(pane.id, 'local-shell')}
            onBindHost={(host, mode) => (onBindPaneHost ? onBindPaneHost(pane.id, host, mode) : false)}
            onOpenHostSession={onOpenHostSession}
            onOpenConnectionLauncher={() => onEmptyPaneClick(pane.id)}
            onOpenNewTab={onOpenNewTab}
            onOpenNewWindow={onOpenNewWindow}
            onOpenHostInNewWindow={onOpenHostInNewWindow}
            onOpenHostInFloatingWindow={onOpenHostInFloatingWindow}
            onOpenRelayLogin={onOpenRelayLogin}
            onRefreshCloudLayouts={onRefreshCloudLayouts}
            onRefreshHostSharedGroups={onRefreshHostSharedGroups}
            onOpenCloudLayout={onOpenCloudLayout}
            onOpenLocalProfile={onOpenLocalProfile}
            onCommitMultiPaneBatch={onCommitMultiPaneBatch}
          />
        ) : (
          <div
            className="mac-terminal-empty"
            data-testid={`mac-empty-pane-chooser-${pane.id}`}
            style={{
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'safe center',
              gap: 14,
              flex: 1,
              width: '100%',
              height: '100%',
              padding: 24,
              overflowY: 'auto',
            }}
          >
            {pendingBindKind === null ? (
              <>
                <div style={{ fontSize: 14, fontWeight: 600 }}>选择新建内容类型</div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, justifyContent: 'center' }}>
                  <button
                    className="mac-secondary-button"
                    type="button"
                    data-testid={`mac-empty-pane-select-${pane.id}`}
                    onClick={() => {
                                            if ((visibleHosts.length > 0 && onBindPaneHost)) setTabStep((current) => stepWorkspaceNewTab(current, TabAction.Terminal)); else onEmptyPaneClick(pane.id);
                    }}
                  >
                    终端 TUI
                  </button>
                  <button
                    className="mac-secondary-button"
                    type="button"
                    data-testid={`mac-empty-pane-stream-${pane.id}`}
                    onClick={() => {
                                            if ((visibleHosts.length > 0 && onBindPaneHost)) setTabStep((current) => stepWorkspaceNewTab(current, TabAction.Stream)); else onSelectPaneContent(pane.id, 'remote-stream');
                    }}
                  >
                    远程桌面串流
                  </button>
                  <button
                    className="mac-secondary-button"
                    type="button"
                    data-testid={`mac-empty-pane-web-${pane.id}`}
                    onClick={() => {
                                            if ((visibleHosts.length > 0 && onBindPaneHost)) setChoosingWeb(true); else onSelectPaneContent(pane.id, 'web');
                    }}
                  >
                    浏览器 Web
                  </button>
                  <button
                    className="mac-secondary-button"
                    type="button"
                    data-testid={`mac-empty-pane-local-${pane.id}`}
                    onClick={() => onSelectPaneContent(pane.id, 'local-shell')}
                  >
                    本地终端
                  </button>
                </div>
              </>
            ) : pendingBindKind === 'remote-stream' && pendingStreamHost ? (
              <>
                <div style={{ display: 'flex', alignItems: 'center', gap: 10, width: '100%', maxWidth: 420 }}>
                  <button
                    type="button"
                    className="mac-secondary-button"
                    data-testid={`mac-empty-pane-stream-type-back-${pane.id}`}
                    onClick={() => {
                      setPendingStreamHost(null);
                      setBindError('');
                    }}
                    style={{ minHeight: 26, padding: '0 8px', fontSize: 11 }}
                  >
                    ← 返回选择机器
                  </button>
                  <div style={{ fontSize: 14, fontWeight: 600 }}>
                    选择串流类型 · {pendingStreamHost.name || pendingStreamHost.bridgeHost}
                  </div>
                </div>
                <div
                  data-testid={`mac-empty-pane-stream-type-${pane.id}`}
                  style={{
                    width: '100%',
                    maxWidth: 420,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 8,
                  }}
                >
                  <button
                    type="button"
                    className="mac-primary-button"
                    data-testid={`mac-pane-stream-type-fullscreen-${pane.id}`}
                    onClick={() => {
                      try {
                                                if ((onBindPaneHost?.(pane.id, pendingStreamHost, 'stream:fullscreen') === false)) return;
                        setPendingStreamHost(null);
                        setTabStep((current) => {
                          const next = stepWorkspaceNewTab(current, TabAction.HostCommitted);
                          return next === TabStep.Opened ? TabStep.Type : next;
                        });
                      } catch (error) {
                        setBindError(error instanceof Error ? error.message : String(error));
                      }
                    }}
                    style={{ width: '100%', padding: '10px 12px', minHeight: 44, justifyContent: 'space-between', display: 'flex', alignItems: 'center' }}
                  >
                    <span style={{ fontSize: 13, fontWeight: 600 }}>全屏桌面（默认）</span>
                    <span style={{ fontSize: 11, opacity: 0.8 }}>直接连远程显示器</span>
                  </button>
                  <button
                    type="button"
                    className="mac-secondary-button"
                    data-testid={`mac-pane-stream-type-standalone-${pane.id}`}
                    onClick={() => {
                      try {
                                                if ((onBindPaneHost?.(pane.id, pendingStreamHost, 'stream:standalone') === false)) return;
                        setPendingStreamHost(null);
                        setTabStep((current) => {
                          const next = stepWorkspaceNewTab(current, TabAction.HostCommitted);
                          return next === TabStep.Opened ? TabStep.Type : next;
                        });
                      } catch (error) {
                        setBindError(error instanceof Error ? error.message : String(error));
                      }
                    }}
                    style={{ width: '100%', padding: '10px 12px', minHeight: 44, justifyContent: 'space-between', display: 'flex', alignItems: 'center' }}
                  >
                    <span style={{ fontSize: 13, fontWeight: 600 }}>独立串流（选择显示器 / 窗口）</span>
                    <span style={{ fontSize: 11, color: 'var(--shell-panelMuted)' }}>仅在此面板独立渲染</span>
                  </button>
                  <button
                    type="button"
                    className="mac-secondary-button"
                    data-testid={`mac-pane-stream-type-browser-${pane.id}`}
                    onClick={() => {
                      try {
                                                if ((onBindPaneHost?.(pane.id, pendingStreamHost, 'browser') === false)) return;
                        setPendingStreamHost(null);
                        setTabStep((current) => {
                          const next = stepWorkspaceNewTab(current, TabAction.HostCommitted);
                          return next === TabStep.Opened ? TabStep.Type : next;
                        });
                      } catch (error) {
                        setBindError(error instanceof Error ? error.message : String(error));
                      }
                    }}
                    style={{ width: '100%', padding: '10px 12px', minHeight: 44, justifyContent: 'space-between', display: 'flex', alignItems: 'center' }}
                  >
                    <span style={{ fontSize: 13, fontWeight: 600 }}>远程浏览器</span>
                    <span style={{ fontSize: 11, color: 'var(--shell-panelMuted)' }}>连接目标机器浏览器</span>
                  </button>
                  {hostSharedGroups?.[pendingStreamHost.id]?.status === 'live' ? (
                    <button
                      type="button"
                      className="mac-secondary-button"
                      data-testid={`mac-pane-stream-type-group-${pane.id}`}
                      onClick={() => {
                        try {
                                                    if ((onBindPaneHost?.(pane.id, pendingStreamHost, 'stream:group') === false)) return;
                          setPendingStreamHost(null);
                          setTabStep((current) => {
                            const next = stepWorkspaceNewTab(current, TabAction.HostCommitted);
                            return next === TabStep.Opened ? TabStep.Type : next;
                          });
                        } catch (error) {
                          setBindError(error instanceof Error ? error.message : String(error));
                        }
                      }}
                      style={{ width: '100%', padding: '10px 12px', minHeight: 44, justifyContent: 'space-between', display: 'flex', alignItems: 'center' }}
                    >
                      <span style={{ fontSize: 13, fontWeight: 600 }}>加入实时组合</span>
                      <span style={{ fontSize: 11, color: 'var(--shell-panelMuted)' }}>当前有活跃共享编码</span>
                    </button>
                  ) : null}
                </div>
                {bindError && <p role="status">{bindError}</p>}
              </>
            ) : (
              <>
                <div style={{ display: 'flex', alignItems: 'center', gap: 10, width: '100%', maxWidth: 420 }}>
                  <button
                    type="button"
                    className="mac-secondary-button"
                    data-testid={`mac-empty-pane-back-${pane.id}`}
                    onClick={returnToTabTypes}
                    style={{ minHeight: 26, padding: '0 8px', fontSize: 11 }}
                  >
                    ← 返回
                  </button>
                  <div style={{ fontSize: 14, fontWeight: 600 }}>
                    选择机器 · {pendingBindKind === 'tui' ? '终端 TUI' : pendingBindKind === 'web' ? '浏览器 Web' : '远程桌面串流'}
                  </div>
                </div>
                <div
                  data-testid={`mac-empty-pane-hosts-${pane.id}`}
                  style={{
                    width: '100%',
                    maxWidth: 420,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 6,
                  }}
                >
                  {pendingBindKind === 'web' ? (
                    <button
                      type="button"
                      className="mac-secondary-button"
                      data-testid={`mac-pane-bind-web-local-${pane.id}`}
                      onClick={() => {
                        returnToTabTypes();
                        onSelectPaneContent(pane.id, 'web');
                      }}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 8,
                        width: '100%',
                        padding: '10px 12px',
                        minHeight: 44,
                        textAlign: 'left',
                      }}
                    >
                      <span style={{ fontSize: 13, fontWeight: 600 }}>本机 (Local Browser)</span>
                      <span style={{ fontSize: 11, color: 'var(--shell-panelMuted)' }}>本地内置浏览器</span>
                    </button>
                  ) : null}
                  {visibleHosts.length === 0 ? (
                    <div style={{ fontSize: 12, color: 'var(--shell-panelMuted)' }}>暂无在线且支持串流的远程主机</div>
                  ) : null}
                  {visibleHosts.map((host) => (
                    <button
                      key={host.id}
                      type="button"
                      className="mac-secondary-button"
                      data-testid={`mac-pane-bind-${pendingBindKind === 'tui' ? 'tui' : pendingBindKind === 'web' ? 'web' : 'stream'}-${host.id}`}
                      onClick={() => (pendingBindKind === 'remote-stream') ? (() => {
                          setBindError('');
                          setPendingStreamHost(host);
                          return;
                        })() : (() => {
try {
                                                    if ((onBindPaneHost?.(pane.id, host, pendingBindKind) === false)) return;
                                                    if ((pendingBindKind === 'web')) returnToTabTypes(); else setTabStep((current) => {
                                                     const next = stepWorkspaceNewTab(current, TabAction.HostCommitted);
                                                     return next === TabStep.Opened ? TabStep.Type : next;
                                                   });
                        } catch (error) {
                          setBindError(error instanceof Error ? error.message : String(error));
                        }
})()}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 8,
                        width: '100%',
                        padding: '10px 12px',
                        minHeight: 44,
                        textAlign: 'left',
                      }}
                    >
                      <span style={{ fontSize: 13, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {host.name || host.bridgeHost}
                      </span>
                      <span style={{ fontSize: 11, color: 'var(--shell-panelMuted)', maxWidth: '55%', overflowWrap: 'anywhere' }}>
                        {host.bridgeHost}:{host.bridgePort}
                      </span>
                    </button>
                  ))}
                </div>
                {bindError && <p role="status">{bindError}</p>}
                {pendingBindKind === 'tui' ? (
                  <button
                    className="mac-secondary-button"
                    type="button"
                    data-testid={`mac-empty-pane-new-tui-${pane.id}`}
                    onClick={() => {
                      returnToTabTypes();
                      onEmptyPaneClick(pane.id);
                    }}
                    style={{ fontSize: 12 }}
                  >
                    + 新建 / 配置 TUI 连接
                  </button>
                ) : null}
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

export { MAC_PANE_TAB_BAR_VISIBILITY_RULES };
