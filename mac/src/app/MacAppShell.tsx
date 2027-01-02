// @policy-pep
import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import ztermAppIcon from '../assets/zterm-app-icon.png';
import { macDiagnosticsStore } from './remote-window/MacNetworkDiagnostics';
import {
  APP_UPDATE_PERIODIC_CHECK_INTERVAL_MS,
  FILE_HUB_SHARE_DIR_NAME,
  applyAppUpdateOtaEvent,
  buildBridgeServerPresetIdentityId,
  createDefaultAccountFileHubConfig,
  createInitialAppUpdateOtaMemory,
  createStorageSchemaTable,
  decideAppUpdateDeliveryAction,
  decideExternalDropOutcome,
  extractCanonicalAppName,
  fetchHostRemoteWindowSharedGroup,
  formatBridgeEndpoint,
  formatDirectDaemonHttpOrigin,
  isLoopbackHost,
  isTailscaleEndpointHost,
  parseEndpointHost,
  formatBridgeSessionTarget,
  projectOtaButtonView,
  resolveDefaultBrowserStorage,
  resolveHostStreamCapability,
  resolvePanelActiveTab,
  resolveUiSurfaceLayout,
  setDefaultBridgeServer,
  supportsRemoteWindowHost,
  upsertBridgeServer,
  type AppUpdateOtaMemory,
  type BridgeSettings,
  type BridgeSettingsWriteResult,
  type EditableHost,
  type Host,
  type HostSharedGroupSummary,
  type PanePlatform,
  DEFAULT_BRIDGE_PORT,
  ZTERM_REMOTE_WINDOW_SHORTCUTS_PUSH_TOPIC,
} from '@zterm/shared';
import { loadWorkspaceProfile, saveWorkspaceProfile } from '@zterm/shared/workspace/workspace-profile';
import { exportMacWorkbenchProfile, restoreMacWorkbenchProfile } from './workspace/workbench-profile';
import { ConnectionLauncher } from '../components/ConnectionLauncher';
import { UnifiedTransferHubDrawer } from '../components/UnifiedTransferHubDrawer';
import {
  downloadRemoteHubFileBytes,
  resolveMacHubRootPath,
  resolveMacStorageHost,
  uploadHubFileWithFallback,
  type MacFileHubCliBridgeLike,
  type MacFsBridgeLike,
} from './file-hub/mac-remote-file-hub-client';
import { formatFileHubTargetPayload } from './file-hub/target-device-storage';
import { QuickDropActionPopover } from '../components/QuickDropActionPopover';
import { ZTERM_PANE_TAB_MIME, ZTERM_TRANSFER_ITEM_MIME } from './operators/panel-drop-policy';
import { FileTransferSheet } from '../components/FileTransferSheet';
import { MacFileBrowserPanel } from './file-browser/MacFileBrowserPanel';
import { MacPaneWorkbench } from './MacPaneWorkbench';
import type {
  MacPanelDeliveryHandler,
  MacPreStreamFloatingLaunchRequest,
  MacQuickDropRequest,
} from './remote-window/MacRemoteWindowStage';
import {
  createMacRuntimeRegistry,
  type MacRuntimeEnsureTarget,
  type MacRuntimeRegistry,
} from './runtime/MacRuntimeRegistry';
import {
  buildMacServerDirectorySessionKey,
  fetchMacHostHealthMediaLoad,
  fetchMacLocalDaemonIdentity,
  fetchMacServerDirectoryLiveSessionSnapshot,
  projectMacServerDirectory,
  resolveMacServerDirectoryOpenIntent,
  type MacServerDirectoryLiveSessionSnapshot,
  type MacServerDirectoryRefreshState,
} from './server-directory/MacServerDirectory';
import {
  isSelfOrLoopbackHost,
  type MacLocalHostIdentity,
} from './operators/mac-host-visibility-policy';
import { clearLegacySharedGroupLayouts, hasClearedLegacySharedGroupLayouts } from './workspace/shared-group-layout-memory';
import { MacServerDirectoryRail } from './server-directory/MacServerDirectoryRail';
import {
  buildMacTraversalSettingsFromRelayAccount,
  fetchGlobalNetworkPolicy,
  loginMacRelayAccount,
  projectRelayDirectoryToHosts,
  readMacRelayAccount,
  refreshMacRelayAccount,
  updateGlobalNetworkPolicy,
  writeMacRelayAccount,
  type GlobalNetworkPriorityPolicy,
  type MacRelayAccountState,
} from './server-directory/MacRelayAccount';
import {
  applyRemoteMacShortcutCatalog,
  pullAccountMacShortcutCatalog,
} from './remote-window/mac-shortcut-catalog-store';
import { MacRelayLoginModal } from './server-directory/MacRelayLoginModal';
import {
  activateAppTab,
  activateTab,
  appendEmptyAppTab,
  closeAppTab,
  closeWorkspacePane,
  createInitialWorkbenchState,
  detachFloatedTabFromWorkbench,
  ensureAppTabs,
  listWorkbenchRuntimeKeys,
  openConnectionInWorkbench,
  renameAppTab,
  createConnectionTab,
  createRemoteStreamTab,
  createWebTab,
  openLocalTmuxInWorkbench,
  resolveActiveTab,
  resolveLocalTmuxSessionName,
  resolveTabTarget,
  resolveTabRuntimeKey,
  setLauncherOpen,
  setPaneContentTab,
  splitActivePaneWithTab,
  splitPaneInDirection,
  type MacWorkbenchState,
  type MacWorkbenchTab,
  createWorkbenchStateFromWorkspaceRecord,
  createWorkspaceRecordFromWorkbenchState,
} from './workbench';
import {
  createMacWorkspaceStore,
  type MacRuntimeKey,
  type MacWorkspaceStore,
} from './workspace/workspace-store';
import {
  openRemoteStreamAsAppTab,
  PANE_DOCK_CONFIG,
  promoteTabToAppTab,
} from './workspace/pane-dock-operator';
import {
  applyMacLayoutProfileToWorkbench,
  computeRestorableLayoutSignature,
  deleteMacLayoutProfile,
  extractRestorableItems,
  loadMacAppPreferences,
  computeMacAdaptivePaneArrangement,
  loadMacLayoutProfiles,
  renameMacLayoutProfile,
  resolveDefaultMacLayoutProfile,
  resolvePausedTabIds,
  saveMacAppPreferences,
  saveMacLayoutProfiles,
  setDefaultMacLayoutProfile,
  shouldPromptStartupRestore,
  shouldUnpauseAllOnLocalProfileRestore,
  updateMacLayoutProfilePresentation,
  mergeMacFloatingLayoutsIntoWorkbench,
  updateMacLayoutProfileSyncBinding,
  upsertMacLayoutProfile,
  type MacAppPreferences,
  type MacLayoutProfile,
  type MacRestorableItem,
} from './workspace/layout-profile-operator';
import {
  RelayLayoutSyncClient,
  SYNCED_LAYOUT_DELETE_CLOUD_CHIP,
  SYNCED_LAYOUT_DOWNLOAD_CHIP,
  SYNCED_LAYOUT_RENAME_CLOUD_CHIP,
  SYNCED_LAYOUT_UPLOAD_CHIP,
  computeSyncedLayoutContentHash,
  type DesktopPresentationArrangement,
  type SyncedWindowGroup,
} from '@zterm/shared/workspace/synced-layout';
import {
  macLayoutProfileToSyncedDraft,
  syncedGroupToMacLayoutProfile,
} from './workspace/layout-sync-operator';
import { MacSettingsMenu, type MacLayoutSyncConflictPrompt } from './workspace/MacSettingsMenu';
import { MacStartupRestoreModal } from './workspace/MacStartupRestoreModal';
import {
  applyInitialDisplayPaneLayout,
  type MacDisplayPaneLayoutPreset,
  type MacLocalDisplayInfo,
  type MacWindowDisplayState,
} from './window/display-projection-operator';
import { MacLocalConnectionHubPopover } from './window/MacLocalConnectionHubPopover';
import type { MacWindowInstanceSummaryInfo, MacWindowPaneSummaryInfo } from '../vite-env.d';
import {
  buildRemoteStreamInstanceTargetKey,
  collectActiveWindowTargetKeys,
  collectPausedDuplicateStreamTabIds,
  findExistingFullscreenTabInWorkbench,
  findOtherActiveWindowForTarget,
  hasOtherLiveMacWindows,
  isEmptySinglePaneAppTab,
  readOtherActiveWindowTargets,
  registerActiveWindowTargets,
  resolveMacWindowInitialRestorePolicy,
  unregisterActiveWindowTargets,
} from './workspace/window-instance-guard';
import { applyMacShellTheme } from '../lib/mac-theme';
import { MinimalIcon } from '../components/MinimalIcon';
import {
  decideMacShellDraftSaveRoute,
  MAC_SHELL_DRAFT_SAVE_ROUTE_TABLE,
  decideMacShellOtaCheckOutcome,
  MAC_SHELL_OTA_CHECK_OUTCOME_TABLE,
  decideMacShellOtaProgress,
  MAC_SHELL_OTA_PROGRESS_TABLE,
  decideMacShellRestoreDisposition,
  MAC_SHELL_RESTORE_DISPOSITION_TABLE,
  MAC_SHELL_SHARED_WORKSPACE_ROUTE_CHIPS,
  MAC_SHELL_SHARED_WORKSPACE_ROUTE_TABLE,
  MAC_SHELL_TAB_RUNTIME_ENSURE_CHIPS,
  MAC_SHELL_TAB_RUNTIME_ENSURE_TABLE,
} from '../operators/mac-app-shell-policy';
import {
  FLOATING_ASPECT_DEADBAND,
  FLOATING_CHROME_HEIGHT,
  prepareTabForFloatingWindow,
  resolveFloatingContentAspect,
  type FloatingContentOrientation,
} from '../operators/mac-floating-window-policy';
import {
  normalizeBindPaneHostMode,
  resolveMacRemoteStreamSourceKind,
  type MacBindPaneHostMode,
} from '../operators/mac-source-policy';
import {
  restoreMacSessionTwoLayer,
  serializeMacSessionTwoLayer,
} from './workspace/mac-session-layout-persistence';
import {
  materializeMultiPaneBatchInWorkbench,
  type MacNewTabBatchItem,
  type MacNewTabBatchPreset,
} from '../operators/mac-new-tab-home-policy';
interface MacAppShellProps {
  windowId?: string;
  initialDisplayLayout?: MacDisplayPaneLayoutPreset | null;
  initialFloating?: boolean;
  initialAspectRatio?: number | null;
  hosts: Host[];
  isLoaded: boolean;
  bridgeSettings: BridgeSettings;
  setBridgeSettings: (next: SetStateAction<BridgeSettings>) => BridgeSettingsWriteResult;
  addHost: (host: EditableHost) => Host;
  updateHost: (id: string, updates: Partial<EditableHost>) => void;
  __initialWorkbench?: MacWorkbenchState;
  __workbenchSetter?: (setter: Dispatch<SetStateAction<MacWorkbenchState>>) => void;
}
const DEFAULT_RENDERER_WINDOW_ID = 'browser-dev-window';
function toEditableHost(host: Host): EditableHost {
  return {
    name: host.name,
    bridgeHost: host.bridgeHost,
    bridgePort: host.bridgePort,
    sessionName: host.sessionName,
    authToken: host.authToken,
    authType: host.authType,
    password: host.password,
    privateKey: host.privateKey,
    tags: host.tags,
    pinned: host.pinned,
    lastConnected: host.lastConnected,
    autoCommand: host.autoCommand,
    relayHostId: host.relayHostId,
    daemonHostId: host.daemonHostId,
    relayDeviceId: host.relayDeviceId,
    relayEndpointCandidates: host.relayEndpointCandidates,
    tailscaleHost: host.tailscaleHost,
    ipv6Host: host.ipv6Host,
    ipv4Host: host.ipv4Host,
    signalUrl: host.signalUrl,
    transportMode: host.transportMode,
    hostCapabilities: host.hostCapabilities,
    streamControl: host.streamControl,
  };
}
function resolveTabRuntimeEnsureTarget(
  tab: MacWorkbenchTab | null,
  hosts: Host[],
): MacRuntimeEnsureTarget | null {
const runtimeKey = tab ? resolveTabRuntimeKey(tab, hosts) : null;
const sessionName = tab?.kind === 'local-tmux' ? resolveLocalTmuxSessionName(tab) : '';
const target = tab && (tab.kind === 'connection' || tab.kind === 'remote-stream') ? resolveTabTarget(tab, hosts) : null;
const plan = MAC_SHELL_TAB_RUNTIME_ENSURE_CHIPS.run(MAC_SHELL_TAB_RUNTIME_ENSURE_TABLE, {
    tabKind: tab?.kind ?? null,
    hasRuntimeKey: Boolean(runtimeKey),
    hasLocalTmuxSession: Boolean(sessionName),
    hasRemoteTarget: Boolean(target),
  });
if ((plan.action === 'admit-local-tmux' && tab && runtimeKey)) return ({ kind: 'local-tmux', runtimeKey, sessionName, title: tab.title }); if (((plan.action === 'admit-remote-control-only' || plan.action === 'admit-remote-terminal') && runtimeKey && target && plan.connectionPlane)) return ({ kind: 'remote', runtimeKey, target, connectionPlane: plan.connectionPlane }); return null;
}
function resolveWorkbenchRuntimeEnsureTargets(
  workbench: MacWorkbenchState,
  hosts: Host[],
): MacRuntimeEnsureTarget[] {
  const seen = new Set<MacRuntimeKey>();
  const targets: MacRuntimeEnsureTarget[] = [];
  workbench.workspace.panes.forEach((pane) => {
    pane.tabs.forEach((tab) => {
const target = resolveTabRuntimeEnsureTarget(tab, hosts);
if ((!target || seen.has(target.runtimeKey))) return;
seen.add(target.runtimeKey);
targets.push(target);
});
  });
  return targets;
}
function recordAlphaP0RuntimeEnsureDecision(target: MacRuntimeEnsureTarget, connect: boolean) {
if ((typeof window === 'undefined')) return;
{
  const smoke = (window as any).__ztermAlphaSmoke;
    if ((!smoke || typeof smoke !== 'object')) return;
  {
    const sessionName = target.kind === 'local-tmux'
        ? target.sessionName
        : target.target.sessionName;
    const calls = Array.isArray(smoke.runtimeEnsureCalls)
        ? smoke.runtimeEnsureCalls
        : [];
    calls.push({
        at: Date.now(),
        runtimeKey: target.runtimeKey,
        kind: target.kind,
        sessionName,
        connect,
      });
    smoke.runtimeEnsureCalls = calls;
  }
}
}
function resolveWorkbenchOpenSessionKeys(workbench: MacWorkbenchState, hosts: Host[]) {
  const sessionKeys = new Set<string>();
  workbench.workspace.panes.forEach((pane) => {
    pane.tabs.forEach((tab) => (tab.kind !== 'connection') ? undefined : (() => {
const target = resolveTabTarget(tab, hosts);
if ((!target)) return;
{
  const serverId = buildBridgeServerPresetIdentityId(target.bridgeHost, target.bridgePort, (target as Host).daemonHostId || (target as Host).relayHostId);
  sessionKeys.add(buildMacServerDirectorySessionKey(serverId, target.sessionName));
}
})());
  });
  return Array.from(sessionKeys);
}
function createBrowserWorkspaceStore(): MacWorkspaceStore | null {
  const storage = resolveDefaultBrowserStorage();
  return storage ? createMacWorkspaceStore(storage) : null;
}
function createInitialWorkbenchForWindow(
  windowId: string,
  hosts: Host[],
  injected?: MacWorkbenchState,
): MacWorkbenchState {
if ((injected)) return injected;
{
  const store = createBrowserWorkspaceStore();
  if ((!store)) return createInitialWorkbenchState(); return createWorkbenchStateFromWorkspaceRecord(store.load(windowId), hosts);
}
}
const MAC_APP_TABS_LAYOUT_PREFIX = 'zterm:mac-app-tabs-layout:v1:';
const MAC_APP_TABS_LAST_SESSION_KEY = `${MAC_APP_TABS_LAYOUT_PREFIX}last-session`;
const lastSavedAppTabsJsonByKey = new Map<string, string>();

export function sanitizeRestoredAppTabs(appTabs: NonNullable<MacWorkbenchState['appTabs']>): NonNullable<MacWorkbenchState['appTabs']> {
  return restoreMacSessionTwoLayer({ appTabs })?.appTabs ?? [];
}
function createMacAppTabsLayoutCell(windowId: string) {
  return createStorageSchemaTable({
    layout: {
      kind: 'custom',
      key: `${MAC_APP_TABS_LAYOUT_PREFIX}${windowId}`,
      fallback: null as { appTabs: MacWorkbenchState['appTabs']; activeAppTabId?: string } | null,
      parse: (raw) => (!raw) ? (null) : (restoreMacSessionTwoLayer(JSON.parse(raw))),
      serialize: (value) => (!value?.appTabs?.length) ? (null) : (JSON.stringify(serializeMacSessionTwoLayer({
          appTabs: value.appTabs,
          activeAppTabId: value.activeAppTabId,
        }))),
    },
  }).layout;
}
function loadMacAppTabsLayout(windowId: string): { appTabs: MacWorkbenchState['appTabs']; activeAppTabId?: string } | null {
  return createMacAppTabsLayoutCell(windowId).read();
}
function loadLastSessionMacAppTabsLayout(): { appTabs: MacWorkbenchState['appTabs']; activeAppTabId?: string } | null {
  return createMacAppTabsLayoutCell('last-session').read();
}
function hasAnyNonEmptyWorkbenchTab(appTabs: NonNullable<MacWorkbenchState['appTabs']>): boolean {
  return appTabs.some((appTab) =>
    appTab.workspace.panes.some((pane) => pane.tabs.some((tab) => tab.kind !== 'empty')),
  );
}
function saveMacAppTabsLayout(
  windowId: string,
  workbench: MacWorkbenchState,
  options?: { updateLastSession?: boolean; force?: boolean },
): void {
  const payload = ensureAppTabs(workbench);
  const serialized = JSON.stringify(payload);
  const windowKey = `${MAC_APP_TABS_LAYOUT_PREFIX}${windowId}`;
    if ((options?.force || lastSavedAppTabsJsonByKey.get(windowKey) !== serialized)) {
  lastSavedAppTabsJsonByKey.set(windowKey, serialized);
  createMacAppTabsLayoutCell(windowId).write(payload);
  }
  const canUpdateLastSession = options?.updateLastSession !== false
    && (!hasOtherLiveMacWindows(windowId) || hasAnyNonEmptyWorkbenchTab(payload.appTabs));
    if ((canUpdateLastSession && (options?.force || lastSavedAppTabsJsonByKey.get(MAC_APP_TABS_LAST_SESSION_KEY) !== serialized))) {
  lastSavedAppTabsJsonByKey.set(MAC_APP_TABS_LAST_SESSION_KEY, serialized);
  createMacAppTabsLayoutCell('last-session').write(payload);
  }
}
type MacOtaProgressPhase = 'downloading' | 'extracting' | 'installing' | 'restarting';
interface MacOtaProgressSample {
  readonly phase: MacOtaProgressPhase;
  readonly receivedBytes?: number;
  readonly totalBytes?: number;
  readonly percent?: number;
}
export function MacAppShell(props: MacAppShellProps) {
const {
    hosts,
    isLoaded,
    bridgeSettings,
    setBridgeSettings,
    addHost,
    updateHost,
  } = props;
const windowId = props.windowId?.trim() || DEFAULT_RENDERER_WINDOW_ID;
useEffect(() => {
    macDiagnosticsStore.maybeRunInitialAutoProbe(bridgeSettings);
  }, [bridgeSettings]);
const workspaceStoreRef = useRef<MacWorkspaceStore | null>(null);
if ((workspaceStoreRef.current === null)) workspaceStoreRef.current = createBrowserWorkspaceStore();
const [layoutProfiles, setLayoutProfiles] = useState<MacLayoutProfile[]>(() => loadMacLayoutProfiles());
const [appPreferences, setAppPreferences] = useState<MacAppPreferences>(() => loadMacAppPreferences());
useEffect(() => {
    applyMacShellTheme(appPreferences.themeMode);
  }, [appPreferences.themeMode]);
const [settingsMenuOpen, setSettingsMenuOpen] = useState(false);
const [layoutMenuOpen, setLayoutMenuOpen] = useState(false);
const serverDrawerBtnRef = useRef<HTMLButtonElement | null>(null);
const layoutMenuBtnRef = useRef<HTMLButtonElement | null>(null);
const layoutMenuRef = useRef<HTMLDivElement | null>(null);
const [serverDrawerAnchor, setServerDrawerAnchor] = useState<{ top: number; right: number }>({ top: 44, right: 8 });
const [layoutMenuAnchor, setLayoutMenuAnchor] = useState<{ top: number; right: number }>({ top: 44, right: 8 });
useEffect(() => {
  if (!layoutMenuOpen) return undefined;
  const onPointerDown = (event: PointerEvent) => {
    const target = event.target as Node | null;
    if (target && (layoutMenuRef.current?.contains(target) || layoutMenuBtnRef.current?.contains(target))) return;
    setLayoutMenuOpen(false);
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Escape') setLayoutMenuOpen(false);
  };
  window.addEventListener('pointerdown', onPointerDown, true);
  window.addEventListener('keydown', onKeyDown, true);
  return () => {
    window.removeEventListener('pointerdown', onPointerDown, true);
    window.removeEventListener('keydown', onKeyDown, true);
  };
}, [layoutMenuOpen]);
const [connectionHubOpen, setConnectionHubOpen] = useState(false);
const [localDisplays, setLocalDisplays] = useState<MacLocalDisplayInfo[]>([]);
const [windowInstances, setWindowInstances] = useState<MacWindowInstanceSummaryInfo[]>([]);
const [highlightFlashing, setHighlightFlashing] = useState(false);
const highlightTimerRef = useRef<number | null>(null);
const [windowDisplayState, setWindowDisplayState] = useState<MacWindowDisplayState>({
    windowId,
    displayId: null,
    displayLabel: '当前屏幕',
    collapsed: false,
    fullScreen: false,
    floating: Boolean(props.initialFloating),
    alwaysOnTop: Boolean(props.initialFloating),
    floatingOrb: false,
    aspectRatio: props.initialAspectRatio ?? null,
    chromeHeight: props.initialFloating ? FLOATING_CHROME_HEIGHT : undefined,
  });
const [activeContentAspect, setActiveContentAspect] = useState<{
    aspectRatio: number;
    contentWidth: number;
    contentHeight: number;
    orientation: FloatingContentOrientation;
    label: string;
  } | null>(null);
const lastSyncedFloatAspectRef = useRef<number | null>(props.initialAspectRatio ?? null);
const [floatingSwitcherOpen, setFloatingSwitcherOpen] = useState(false);
const terminalStageRef = useRef<HTMLElement | null>(null);
useEffect(() => {
  !windowDisplayState.floating && setFloatingSwitcherOpen(false);
}, [windowDisplayState.floating]);
useEffect(() => {
  const isLiveFloating = Boolean(windowDisplayState.floating && !windowDisplayState.floatingOrb && !windowDisplayState.collapsed);
  const nextRatio = activeContentAspect?.aspectRatio;
  const validRatio = isLiveFloating && typeof nextRatio === 'number' && Number.isFinite(nextRatio) && nextRatio > 0;
  const prevRatio = lastSyncedFloatAspectRef.current;
  const changed = validRatio && !(typeof prevRatio === 'number' && Math.abs(prevRatio - nextRatio) <= 0.01);
  changed && (() => {
    lastSyncedFloatAspectRef.current = nextRatio;
    void window.ztermMac?.windowManager?.setFloatingAspectRatio?.({
      aspectRatio: nextRatio,
      chromeHeight: FLOATING_CHROME_HEIGHT,
    }).then((res) => {
      res?.ok && res.state && setWindowDisplayState(res.state);
    });
  })();
}, [activeContentAspect?.aspectRatio, windowDisplayState.collapsed, windowDisplayState.floating, windowDisplayState.floatingOrb]);
const refreshLocalDisplays = useCallback(async () => {
    const [dispRes, instRes] = await Promise.all([
      window.ztermMac?.windowManager?.listDisplays?.(),
      window.ztermMac?.windowManager?.listInstances?.(),
    ]);
    const liveInstRes = instRes!;
        if ((instRes?.ok)) {
      if ((Array.isArray(liveInstRes.instances))) { setWindowInstances(liveInstRes.instances!); }
            if ((Array.isArray(liveInstRes.displays))) {
        setLocalDisplays(liveInstRes.displays!);
        return;
      }
    }
        if ((dispRes?.ok && Array.isArray(dispRes.displays))) setLocalDisplays(dispRes.displays);
  }, []);
useEffect(() => {
    void refreshLocalDisplays();
    const unsubDisplays = window.ztermMac?.windowManager?.onDisplaysChanged?.((displays) => {
            if ((Array.isArray(displays))) setLocalDisplays(displays);
    });
    const unsubInstances = window.ztermMac?.windowManager?.onInstancesChanged?.((instances) => {
            if ((Array.isArray(instances))) setWindowInstances(instances);
    });
    const unsubHighlight = window.ztermMac?.windowManager?.onHighlightFlash?.((payload) => (payload?.windowId !== windowId) ? undefined : (() => {
if ((highlightTimerRef.current !== null)) window.clearTimeout(highlightTimerRef.current);
setHighlightFlashing(true);
highlightTimerRef.current = window.setTimeout(() => {
        highlightTimerRef.current = null;
        setHighlightFlashing(false);
      }, 1400);
})());
    const unsubApplyLayout = window.ztermMac?.windowManager?.onApplyLayoutPreset?.((payload) => (payload?.windowId !== windowId) ? undefined : (() => {
const preset = payload.layoutPreset;
setWorkbench((current) => (preset === 'single') ? (() => {
const activePane = current.workspace.panes.find((p) => p.id === current.workspace.activePaneId)
            ?? current.workspace.panes[0];
if ((!activePane || current.workspace.panes.length <= 1)) return current;
return ({
            ...current,
            workspace: {
              ...current.workspace,
              activePaneId: activePane.id,
              panes: [{ ...activePane }],
              splitTree: { kind: 'pane', paneId: activePane.id },
            },
          });
})() : (applyInitialDisplayPaneLayout(current, preset)));
})());
    return () => {
      unsubDisplays?.();
      unsubInstances?.();
      unsubHighlight?.();
      unsubApplyLayout?.();
            if ((highlightTimerRef.current !== null)) {
      window.clearTimeout(highlightTimerRef.current);
      highlightTimerRef.current = null;
      }
    };
  }, [refreshLocalDisplays, windowId]);
useEffect(() => {
    let active = true;
    void window.ztermMac?.windowManager?.getDisplayState?.().then((res) => {
            if ((active && res?.ok && res.state)) setWindowDisplayState(res.state);
    });
    const unsub = window.ztermMac?.windowManager?.onDisplayStateChanged?.((next) => {
            if ((active && next)) setWindowDisplayState(next);
    });
    return () => {
      active = false;
      unsub?.();
    };
  }, [windowId]);
const handleToggleWindowCollapse = useCallback(() => {
    void window.ztermMac?.windowManager?.toggleCollapse?.().then((res) => {
      if ((res?.ok && res.state)) { setWindowDisplayState(res.state); }
    });
  }, []);
const handleFitWindowToDisplay = useCallback(() => {
    void window.ztermMac?.windowManager?.fitToDisplay?.().then((res) => {
      if ((res?.ok && res.state)) { setWindowDisplayState(res.state); }
    });
  }, []);
const handleSnapWindowHalf = useCallback((side: 'left' | 'right') => {
    void window.ztermMac?.windowManager?.snapHalf?.(side).then((res) => {
      if (res?.ok && res.state) setWindowDisplayState(res.state);
    });
  }, []);
const handleAutoFitWindowToTargets = useCallback(() => {
    const view = ensureAppTabs(workbenchRef.current);
    const activeTab = view.appTabs.find((t) => t.id === view.activeAppTabId) ?? view.appTabs[0];
    const panes = activeTab?.workspace.panes ?? [];
    const targetAspects = panes.map((pane) => {
      const video = document.querySelector(`[data-pane-id="${pane.id}"] video`);
      if (video instanceof HTMLVideoElement && video.videoWidth > 0 && video.videoHeight > 0) {
        return video.videoWidth / video.videoHeight;
      }
      return 16 / 10;
    });
    const safeAspects = targetAspects.length > 0 ? targetAspects : [16 / 10];
    void window.ztermMac?.windowManager?.autoFitTargets?.({
      targetCount: Math.max(1, panes.length),
      targetAspects: safeAspects,
    }).then((res) => {
      if (res?.ok && res.state) setWindowDisplayState(res.state);
    });
    if (activeTab && panes.length >= 2) {
      const containerW = window.innerWidth || 1280;
      const containerH = Math.max(320, (window.innerHeight || 800) - 68);
      const nextRoot = computeMacAdaptivePaneArrangement({
        panes,
        targetAspects: safeAspects,
        containerWidth: containerW,
        containerHeight: containerH,
      });
      if (nextRoot) {
        setWorkbench((current) => {
          const ensured = ensureAppTabs(current);
          const nextTabs = ensured.appTabs.map((tab) =>
            tab.id === activeTab.id ? { ...tab, paneTreeRoot: nextRoot } : tab,
          );
          return {
            ...current,
            ...ensured,
            appTabs: nextTabs,
            paneTreeRoot: nextRoot,
          };
        });
      }
    }
  }, []);
const handleSetWindowFullScreen = useCallback((fullScreen?: boolean) => {
    void window.ztermMac?.windowManager?.toggleFullScreen?.(fullScreen).then((res) => {
      if ((res?.ok && res.state)) { setWindowDisplayState(res.state); }
    });
  }, []);
const handleDetachAppTabToWindow = useCallback((targetAppTabId: string, displayId?: number) => {
  const detachWindow = window.ztermMac?.windowManager?.detachTabToWindow;
  const view = ensureAppTabs(workbenchRef.current);
  const targetTab = view.appTabs.find((t) => t.id === targetAppTabId);
  const layout = targetTab
    ? serializeMacSessionTwoLayer({ appTabs: [targetTab], activeAppTabId: targetTab.id })
    : null;
  const firstTab = targetTab?.workspace.panes[0]?.tabs.find((t) => t.id === targetTab.workspace.panes[0]?.activeTabId)
    ?? targetTab?.workspace.panes[0]?.tabs[0];
  detachWindow && targetTab && layout && void detachWindow({
    title: targetTab.title || 'ZTerm',
    ...(firstTab ? { tab: firstTab } : {}),
    layout,
    ...(typeof displayId === 'number' ? { displayId } : {}),
  }).then((res) => {
    res?.ok && setWorkbench((current) => closeAppTab(current, targetAppTabId));
  });
}, []);
const handleDetachAppTabToFloating = useCallback((
  targetAppTabId: string,
  options?: { initialOrb?: boolean },
) => {
  const detachFloat = window.ztermMac?.windowManager?.detachPaneToFloatingWindow;
  const view = ensureAppTabs(workbenchRef.current);
  const targetTab = view.appTabs.find((t) => t.id === targetAppTabId);
  const primaryPane = targetTab?.workspace.panes.find((p) => p.id === targetTab.workspace.activePaneId)
    ?? targetTab?.workspace.panes[0];
  const primaryTab = primaryPane?.tabs.find((t) => t.id === primaryPane.activeTabId)
    ?? primaryPane?.tabs[0];
  const preparedTab = primaryTab ? prepareTabForFloatingWindow(primaryTab) : null;
  const rect = terminalStageRef.current?.getBoundingClientRect();
  const resolved = activeContentAspect ?? resolveFloatingContentAspect({
    domWidth: rect?.width,
    domHeight: rect?.height,
  });
  const layout = targetTab
    ? serializeMacSessionTwoLayer({ appTabs: [targetTab], activeAppTabId: targetTab.id })
    : null;
  detachFloat && targetTab && preparedTab && layout && void detachFloat({
    tab: preparedTab,
    title: targetTab.title || preparedTab.title || 'ZTerm Float',
    aspectRatio: resolved.aspectRatio,
    chromeHeight: FLOATING_CHROME_HEIGHT,
    preferredContentWidth: Math.min(820, resolved.contentWidth),
    preferredContentHeight: Math.min(540, resolved.contentHeight),
    layout,
    ...(options?.initialOrb ? { initialOrb: true } : {}),
  }).then((res) => {
    res?.ok && setWorkbench((current) => closeAppTab(current, targetAppTabId));
  });
}, [activeContentAspect]);
const handleToggleWindowFloating = useCallback((
  floating?: boolean,
  aspectOverride?: { aspectRatio?: number; contentWidth?: number; contentHeight?: number },
) => {
    const rect = terminalStageRef.current?.getBoundingClientRect();
    const resolved = activeContentAspect ?? resolveFloatingContentAspect({
      domWidth: rect?.width,
      domHeight: rect?.height,
    });
    const nextAspectRatio = aspectOverride?.aspectRatio ?? resolved.aspectRatio;
    const nextContentWidth = aspectOverride?.contentWidth ?? resolved.contentWidth;
    const nextContentHeight = aspectOverride?.contentHeight ?? resolved.contentHeight;
    void window.ztermMac?.windowManager?.toggleFloating?.({
      ...(typeof floating === 'boolean' ? { floating } : {}),
      aspectRatio: nextAspectRatio,
      chromeHeight: FLOATING_CHROME_HEIGHT,
      ...(typeof nextContentWidth === 'number' && Number.isFinite(nextContentWidth) && nextContentWidth > 0
        ? { preferredContentWidth: Math.round(nextContentWidth) }
        : {}),
      ...(typeof nextContentHeight === 'number' && Number.isFinite(nextContentHeight) && nextContentHeight > 0
        ? { preferredContentHeight: Math.round(nextContentHeight) }
        : {}),
    }).then((res) => {
      res?.ok && res.state && (() => {
        lastSyncedFloatAspectRef.current = res.state.aspectRatio ?? nextAspectRatio;
        setWindowDisplayState(res.state);
      })();
    });
  }, [activeContentAspect]);
const handleToggleFloatingPinOnTop = useCallback((alwaysOnTop?: boolean) => {
    const nextPinned = typeof alwaysOnTop === 'boolean'
      ? alwaysOnTop
      : !Boolean(windowDisplayState.alwaysOnTop);
    void window.ztermMac?.windowManager?.setFloatingAlwaysOnTop?.({
      alwaysOnTop: nextPinned,
    }).then((res) => {
            if ((res?.ok && res.state)) setWindowDisplayState(res.state);
    });
  }, [windowDisplayState.alwaysOnTop]);
const handleToggleFloatingOrb = useCallback((orb: boolean) => {
    void window.ztermMac?.windowManager?.setFloatingOrb?.({
      orb,
    }).then((res) => {
            if ((res?.ok && res.state)) setWindowDisplayState(res.state);
    });
  }, []);
const handlePaneContentAspectChange = useCallback((_paneId: string, info: {
    aspectRatio: number;
    contentWidth: number;
    contentHeight: number;
    orientation: FloatingContentOrientation;
    label: string;
  }) => {
    setActiveContentAspect((prev) => (prev
        && Math.abs(prev.aspectRatio - info.aspectRatio) <= 0.005
        && prev.contentWidth === info.contentWidth
        && prev.contentHeight === info.contentHeight) ? (prev) : (info));
  }, []);
const handleCreateIndependentWindow = useCallback(() => {
    void window.ztermMac?.windowManager?.createWindow?.();
  }, []);
const initialStartupRef = useRef<{
    workbench: MacWorkbenchState;
    pausedTabIds: Set<string>;
    startupRestoreItems: MacRestorableItem[];
  } | null>(null);
if ((!initialStartupRef.current)) {
  const initial = createInitialWorkbenchForWindow(windowId, hosts, props.__initialWorkbench);
  const base = { ...initial, ...ensureAppTabs(initial) };
    if ((props.__initialWorkbench)) initialStartupRef.current = {
    workbench: base,
    pausedTabIds: new Set(),
    startupRestoreItems: [],
  }; else if ((props.initialFloating)) {
  const savedFloatingTabs = loadMacAppTabsLayout(windowId);
  const activeSaved = savedFloatingTabs?.appTabs?.length
    ? (savedFloatingTabs.appTabs.find((t) => t.id === savedFloatingTabs.activeAppTabId) ?? savedFloatingTabs.appTabs[0]!)
    : null;
  const resolvedFloatingWorkbench: MacWorkbenchState = activeSaved && savedFloatingTabs?.appTabs?.length
    ? {
        ...base,
        workspace: activeSaved.workspace,
        paneTreeRoot: activeSaved.paneTreeRoot,
        appTabs: savedFloatingTabs.appTabs,
        activeAppTabId: activeSaved.id,
      }
    : base;
  initialStartupRef.current = {
    workbench: resolvedFloatingWorkbench,
    pausedTabIds: new Set(),
    startupRestoreItems: [],
  };
  } else {
  const savedTabs = loadMacAppTabsLayout(windowId);
  const hasOwnSavedTabs = Boolean(savedTabs?.appTabs?.length);
  const lastSessionTabs = !hasOwnSavedTabs ? loadLastSessionMacAppTabsLayout() : null;
  const policy = resolveMacWindowInitialRestorePolicy({
    hasOwnSavedTabs,
    hasLastSessionTabs: Boolean(lastSessionTabs?.appTabs?.length),
    hasInitialDisplayLayout: Boolean(props.initialDisplayLayout),
    hasOtherLiveWindow: hasOtherLiveMacWindows(windowId),
  });
    if ((policy === 'fresh-empty-window')) {
  const projected = props.initialDisplayLayout
    ? applyInitialDisplayPaneLayout(base, props.initialDisplayLayout)
    : base;
  initialStartupRef.current = {
    workbench: { ...projected, ...ensureAppTabs(projected) },
    pausedTabIds: new Set(),
    startupRestoreItems: [],
  };
  } else {
  const prefs = loadMacAppPreferences();
  let resolvedWorkbench: MacWorkbenchState = base;
  const tabsToRestore = policy === 'restore-own-tabs'
    ? savedTabs
    : policy === 'restore-last-session'
      ? lastSessionTabs
      : null;
    if ((tabsToRestore?.appTabs?.length)) {
  const active = tabsToRestore.appTabs.find((t) => t.id === tabsToRestore.activeAppTabId) ?? tabsToRestore.appTabs[0]!;
  resolvedWorkbench = {
    ...base,
    workspace: active.workspace,
    paneTreeRoot: active.paneTreeRoot,
    appTabs: tabsToRestore.appTabs,
    activeAppTabId: active.id,
  };
  } else if ((policy === 'apply-default-profile')) {
  const profiles = loadMacLayoutProfiles();
  const defaultProfile = resolveDefaultMacLayoutProfile(profiles, prefs);
    if ((defaultProfile && defaultProfile.appTabs.length > 0)) resolvedWorkbench = applyMacLayoutProfileToWorkbench(base, defaultProfile);
  }
  const otherActive = readOtherActiveWindowTargets(windowId);
  const duplicatePaused = collectPausedDuplicateStreamTabIds(resolvedWorkbench, hosts, otherActive);
  const items = extractRestorableItems(resolvedWorkbench, hosts, prefs).map((item) => (
    duplicatePaused.has(item.tabId) ? { ...item, defaultChecked: false } : item
  ));
  const nonDuplicateItems = items.filter((item) => !duplicatePaused.has(item.tabId));
    if ((nonDuplicateItems.length === 0)) initialStartupRef.current = {
    workbench: resolvedWorkbench,
    pausedTabIds: duplicatePaused,
    startupRestoreItems: [],
  }; else if ((shouldPromptStartupRestore(items, prefs) || prefs.startupRestoreMode === 'manual')) {
  const paused = new Set(items.map((i) => i.tabId));
  duplicatePaused.forEach((id) => paused.add(id));
  initialStartupRef.current = {
    workbench: resolvedWorkbench,
    pausedTabIds: paused,
    startupRestoreItems: shouldPromptStartupRestore(items, prefs) ? items : [],
  };
  } else {
  const selected = new Set(nonDuplicateItems.filter((i) => i.defaultChecked).map((i) => i.tabId));
  const paused = resolvePausedTabIds(items, selected);
  duplicatePaused.forEach((id) => paused.add(id));
  initialStartupRef.current = {
    workbench: resolvedWorkbench,
    pausedTabIds: paused,
    startupRestoreItems: [],
  };
  }
  }
  }
}
const [workbench, setWorkbench] = useState<MacWorkbenchState>(() => initialStartupRef.current!.workbench);
const [pausedTabIds, setPausedTabIds] = useState<Set<string>>(() => initialStartupRef.current!.pausedTabIds);
const [startupRestoreItems, setStartupRestoreItems] = useState<MacRestorableItem[]>(() => initialStartupRef.current!.startupRestoreItems);
const [fileBrowserOpen, setFileBrowserOpen] = useState(false);
const [fileBrowserHostId, setFileBrowserHostId] = useState<string | null>(null);
const [fileBrowserCwd, setFileBrowserCwd] = useState('');
const [pendingQuickDrop, setPendingQuickDrop] = useState<{
  readonly mode: 'panel' | 'hub-only';
  readonly files: readonly File[];
  readonly targetTitle?: string;
  readonly hostId?: string;
  readonly executePanelAction?: (action: 'open-remote' | 'paste-path-remote') => Promise<void>;
} | null>(null);
const [quickDropBusy, setQuickDropBusy] = useState(false);
const [quickDropToast, setQuickDropToast] = useState<string | null>(null);
const quickDropToastTimerRef = useRef<number | null>(null);
const flashQuickDropToast = useCallback((message: string, durationMs = 3200) => {
  if (quickDropToastTimerRef.current !== null) window.clearTimeout(quickDropToastTimerRef.current);
  setQuickDropToast(message);
  quickDropToastTimerRef.current = window.setTimeout(() => {
    setQuickDropToast(null);
    quickDropToastTimerRef.current = null;
  }, durationMs);
}, []);
useEffect(() => () => {
  if (quickDropToastTimerRef.current !== null) window.clearTimeout(quickDropToastTimerRef.current);
}, []);
const handleRequestExternalDrop = useCallback((req: MacQuickDropRequest) => {
  setPendingQuickDrop({
    mode: 'panel',
    files: req.files,
    targetTitle: req.targetTitle,
    hostId: req.hostId,
    executePanelAction: req.executePanelAction,
  });
}, []);
const [transferHubOpen, setTransferHubOpen] = useState(false);
const [transferHubRequestedTab, setTransferHubRequestedTab] = useState<{ tab: 'text' | 'image' | 'file'; seq: number } | null>(null);
const [deliveryRevision, setDeliveryRevision] = useState(0);
const paneDeliveryHandlersRef = useRef(new Map<string, MacPanelDeliveryHandler>());
const handleRegisterPaneDelivery = useCallback((paneId: string, handler: MacPanelDeliveryHandler | null) => {
const prev = paneDeliveryHandlersRef.current.get(paneId) ?? null;
if ((prev === handler)) return;
if ((handler)) paneDeliveryHandlersRef.current.set(paneId, handler); else paneDeliveryHandlersRef.current.delete(paneId);
setDeliveryRevision((r) => r + 1);
}, []);
const getActivePaneDelivery = useCallback((): MacPanelDeliveryHandler | null => {
    const activeId = workbenchRef.current.workspace.activePaneId;
    return paneDeliveryHandlersRef.current.get(activeId) ?? null;
  }, []);
const openTransferHubTab = useCallback((tab: 'text' | 'image' | 'file') => {
    setFileBrowserOpen(false);
    setSettingsMenuOpen(false);
    setTransferHubRequestedTab((prev) => ({ tab, seq: (prev?.seq ?? 0) + 1 }));
    setTransferHubOpen(true);
  }, []);
const [serverDrawerOpen, setServerDrawerOpen] = useState(false);
const openFiles = () => setFileBrowserOpen(true);
const openLauncher = () => {
    setFileBrowserOpen(false);
    setWorkbench(current => setLauncherOpen(current, true));
  };
const [sharedWorkspaceStatus, setSharedWorkspaceStatus] = useState('');
const [restoringSharedWorkspace, setRestoringSharedWorkspace] = useState(false);
const workbenchRef = useRef(workbench);
workbenchRef.current = workbench;
const [relayLoginOpen, setRelayLoginOpen] = useState(false);
const [relayAccount, setRelayAccount] = useState<MacRelayAccountState | null>(() => readMacRelayAccount());
const [globalNetworkPriority, setGlobalNetworkPriority] = useState<{ primaryNetwork: 'lan' | 'wan'; updatedAtMs: number } | null>(null);
const applyGlobalNetworkPriorityLww = useCallback((primaryNetwork: 'lan' | 'wan', updatedAtMs: number) => {
    setGlobalNetworkPriority((prev) => (prev && updatedAtMs > 0 && updatedAtMs < prev.updatedAtMs) ? (prev) : (prev && prev.primaryNetwork === primaryNetwork && prev.updatedAtMs === updatedAtMs) ? (prev) : (({ primaryNetwork, updatedAtMs: updatedAtMs > 0 ? updatedAtMs : Date.now() })));
  }, []);
const handleGlobalNetworkPriorityChange = useCallback((primaryNetwork: 'lan' | 'wan', updatedAtMs: number) => {
    applyGlobalNetworkPriorityLww(primaryNetwork, updatedAtMs);
        if ((relayAccount?.relayBaseUrl && relayAccount?.accessToken)) void updateGlobalNetworkPolicy(relayAccount, primaryNetwork, updatedAtMs)
      .then((saved) => applyGlobalNetworkPriorityLww(saved.primaryNetwork, saved.updatedAtMs))
      .catch((err) => { console.warn('[MacAppShell] failed syncing global network policy to relay:', err); });
  }, [applyGlobalNetworkPriorityLww, relayAccount]);
const [appTabMenu, setAppTabMenu] = useState<{ appTabId: string; left: number; top: number } | null>(null);
const [addTabMenu, setAddTabMenu] = useState<{ left: number; top: number } | null>(null);
const [shellNotice, setShellNotice] = useState<string | null>(null);
const shellNoticeTimerRef = useRef<number | null>(null);
const showShellNotice = useCallback((message: string) => {
  setShellNotice(message);
  shellNoticeTimerRef.current !== null && window.clearTimeout(shellNoticeTimerRef.current);
  shellNoticeTimerRef.current = window.setTimeout(() => {
    shellNoticeTimerRef.current = null;
    setShellNotice(null);
  }, 3500);
}, []);
useEffect(() => () => {
  shellNoticeTimerRef.current !== null && window.clearTimeout(shellNoticeTimerRef.current);
}, []);
const [renamingAppTabId, setRenamingAppTabId] = useState<string | null>(null);
const [renamingAppTabTitle, setRenamingAppTabTitle] = useState('');
const [selectedServerId, setSelectedServerId] = useState<string | null>(null);
const [tabBarDragOver, setTabBarDragOver] = useState(false);
const [layoutSavedToast, setLayoutSavedToast] = useState(false);
const [macOtaMemory, setMacOtaMemory] = useState<AppUpdateOtaMemory>(() => createInitialAppUpdateOtaMemory(''));
const [stagedStartupUpdate, setStagedStartupUpdate] = useState<{
    versionName: string;
    versionCode: number;
    packageUrl: string;
    releaseNotes?: string;
  } | null>(null);
const stagedVersionCodeRef = useRef(0);
const [macOtaProgressLabel, setMacOtaProgressLabel] = useState<string>('');
const [serverLiveSessions, setServerLiveSessions] = useState<Record<string, MacServerDirectoryLiveSessionSnapshot>>({});
const [serverRefreshStates, setServerRefreshStates] = useState<Record<string, MacServerDirectoryRefreshState>>({});
const [healthMediaAvailableByServerId, setHealthMediaAvailableByServerId] = useState<Record<string, boolean>>({});
const [localSelfIdentity, setLocalSelfIdentity] = useState<MacLocalHostIdentity | null>(null);
useEffect(() => (typeof window === 'undefined') ? (undefined) : (() => {
if ((!hasClearedLegacySharedGroupLayouts())) { clearLegacySharedGroupLayouts(); }
let cancelled = false;
void fetchMacLocalDaemonIdentity(1200).then((identity) => {
            if ((!cancelled && identity)) setLocalSelfIdentity(identity);
    });
return () => {
      cancelled = true;
    };
})(), []);
const [, setRuntimeEnsureRevision] = useState(0);
useEffect(() => {
        if ((props.__workbenchSetter)) props.__workbenchSetter(setWorkbench);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
const runtimeRegistryRef = useRef<MacRuntimeRegistry | null>(null);
if ((!runtimeRegistryRef.current)) runtimeRegistryRef.current = createMacRuntimeRegistry();
const runtimeRegistry = runtimeRegistryRef.current;
const previousRuntimeKeysRef = useRef<Set<MacRuntimeKey>>(new Set());
const activeTab = useMemo(() => resolveActiveTab(workbench), [workbench]);
const appTabView = useMemo(() => ensureAppTabs(workbench), [workbench]);
const switchWindow = (id: string) => setWorkbench(current => activateAppTab(current, id));
useEffect(() => {
const report = window.ztermMac?.windowManager?.reportSummary;
if ((!report)) return;
{
  const panes: MacWindowPaneSummaryInfo[] = workbench.workspace.panes.map((pane, index) => {
  const tab = resolvePanelActiveTab(pane, { fallbackToFirst: true });
    if ((!tab)) return ({ paneId: pane.id, tabId: '', kind: 'empty', title: `分屏 ${index + 1}` });
  {
    const resolvedHost = tab.persistedHostId ? hosts.find((h) => h.id === tab.persistedHostId) : undefined;
    const hostName = resolvedHost?.name || tab.draftTarget?.name || resolvedHost?.bridgeHost || tab.draftTarget?.bridgeHost;
    const bridgeHost = resolvedHost?.bridgeHost || tab.draftTarget?.bridgeHost;
    const bridgePort = resolvedHost?.bridgePort || tab.draftTarget?.bridgePort;
    const kind: MacWindowPaneSummaryInfo['kind'] =
            tab.kind === 'remote-stream' || tab.kind === 'web' ? tab.kind : 'tui';
    return {
            paneId: pane.id,
            tabId: tab.id,
            kind,
            title: tab.remoteStreamSlot?.title || tab.title || `分屏 ${index + 1}`,
            ...(hostName ? { hostName } : {}),
            ...(bridgeHost && bridgePort ? { hostEndpoint: `${bridgeHost}:${bridgePort}` } : {}),
            ...(tab.remoteStreamTargetId ? { targetLabel: tab.remoteStreamTargetId } : {}),
            streamActive: tab.kind === 'remote-stream',
          };
  }
  });
  const activeAppTab = appTabView.appTabs.find((t) => t.id === appTabView.activeAppTabId);
  const layoutPreset =
        workbench.workspace.panes.length <= 1
          ? 'single'
          : workbench.workspace.panes.length === 2
            ? 'split-horizontal'
            : 'grid-2x2';
  void report({
        windowId,
        panes,
        layoutPreset,
        ...(activeAppTab?.title ? { activeAppTabTitle: activeAppTab.title } : {}),
      });
}
}, [appTabView.activeAppTabId, appTabView.appTabs, hosts, windowId, workbench]);
const activeWindow = useRef<HTMLDivElement>(null);
useEffect(() => {
    activeWindow.current?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }, [appTabView.activeAppTabId]);
const splitVisible = workbench.workspace.panes.length > 1;
const platform: PanePlatform = 'desktop';
const activeTarget = useMemo(() => resolveTabTarget(activeTab, hosts), [activeTab, hosts]);
const activeRuntimeKey = useMemo(() => resolveTabRuntimeKey(activeTab, hosts), [activeTab, hosts]);
const activeRuntimeEnsureTarget = useMemo(() => resolveTabRuntimeEnsureTarget(activeTab, hosts), [activeTab, hosts]);
const runtimeEnsureTargets = useMemo(() => resolveWorkbenchRuntimeEnsureTargets(workbench, hosts), [workbench, hosts]);
const liveRuntimeKeys = useMemo(() => new Set(listWorkbenchRuntimeKeys(workbench, hosts)), [workbench, hosts]);
const openSessionKeys = useMemo(() => resolveWorkbenchOpenSessionKeys(workbench, hosts), [workbench, hosts]);
const serverDirectoryProjection = useMemo(() => projectMacServerDirectory({
    bridgeSettings,
    hosts,
    relayDevices: relayAccount?.directory?.devices,
    liveSessions: Object.values(serverLiveSessions),
    refreshStates: serverRefreshStates,
    healthMediaAvailableByServerId,
    localSelfIdentity,
    openSessionKeys,
    selectedServerId,
  }), [bridgeSettings, healthMediaAvailableByServerId, hosts, localSelfIdentity, openSessionKeys, relayAccount?.directory?.devices, selectedServerId, serverLiveSessions, serverRefreshStates]);
const healthProbeKeySig = useMemo(
    () => serverDirectoryProjection.servers
      .filter((server) => server.isOnline && Boolean(server.targetHost?.trim()))
      .map((server) => `${server.id}:${server.targetHost.trim()}:${server.targetPort || DEFAULT_BRIDGE_PORT}`)
      .join('|'),
    [serverDirectoryProjection.servers],
  );
useEffect(() => (typeof window === 'undefined' || typeof fetch !== 'function' || !healthProbeKeySig) ? (undefined) : (() => {
const probeTargets = serverDirectoryServersRef.current.filter(
      (server) => server.isOnline && Boolean(server.targetHost?.trim()),
    );
if ((probeTargets.length === 0)) return undefined;
{
  let cancelled = false;
  const probeAll = async () => {
  const updates: Record<string, boolean> = {};
  await Promise.all(
          probeTargets.map(async (server) => {
            const load = (await fetchMacHostHealthMediaLoad(server.targetHost, server.targetPort, 1500))
              ?? (server.tailscaleHost?.trim() && server.tailscaleHost.trim() !== server.targetHost.trim()
                ? await fetchMacHostHealthMediaLoad(server.tailscaleHost, server.targetPort, 1500)
                : null);
                        if ((typeof load?.mediaAvailable === 'boolean')) updates[server.id] = load.mediaAvailable;
          }),
        );
    if ((cancelled || Object.keys(updates).length === 0)) return;
  return (async () => {
  setHealthMediaAvailableByServerId((prev) => {
          let changed = false;
          const next = { ...prev };
          for (const [id, available] of Object.entries(updates))           if ((next[id] !== available)) {
          next[id] = available;
          changed = true;
          }
          return changed ? next : prev;
        });
  })();
  };
  void probeAll();
  return () => {
        cancelled = true;
      };
}
})(), [healthProbeKeySig]);
useEffect(() => {
    const off = (window as unknown as { ztermMac?: { menu?: { onNewTab?: (cb: () => void) => () => void } } })
      .ztermMac?.menu?.onNewTab?.(() => {
        setWorkbench((current) => appendEmptyAppTab(current));
      });
    return () => { off?.(); };
  }, []);
useEffect(() => {
  const dismiss = () => {
    setAppTabMenu(null);
    setAddTabMenu(null);
  };
  return (appTabMenu || addTabMenu)
    ? (window.addEventListener('pointerdown', dismiss), () => window.removeEventListener('pointerdown', dismiss))
    : undefined;
}, [appTabMenu, addTabMenu]);
useEffect(() => {
  const fetchPayload = window.ztermMac?.windowManager?.getFloatingPayload;
  let active = true;
  const applyHydratedPayload = (payload: {
    tab: unknown;
    aspectRatio: number;
    layout?: unknown;
  }) => {
    const detachedTab = (payload.tab ?? null) as MacWorkbenchTab | null;
    const isFloatingPayload = Boolean(props.initialFloating);
    const shouldSeedAspect = isFloatingPayload && payload.aspectRatio > 0;
    const aspect = shouldSeedAspect ? payload.aspectRatio : 0;
    const orient: FloatingContentOrientation = aspect < 0.95 ? 'portrait' : aspect > 1.05 ? 'landscape' : 'square';
    shouldSeedAspect && setActiveContentAspect((prev) => prev ?? {
      aspectRatio: aspect,
      contentWidth: orient === 'portrait' ? 420 : 760,
      contentHeight: Math.round((orient === 'portrait' ? 420 : 760) / aspect),
      orientation: orient,
      label: orient === 'portrait' ? '竖屏' : orient === 'landscape' ? '横屏' : '方屏',
    });
    const restoredLayout = payload.layout ? restoreMacSessionTwoLayer(payload.layout) : null;
    const restoredActiveTab = restoredLayout?.appTabs?.length
      ? (restoredLayout.appTabs.find((t) => t.id === restoredLayout.activeAppTabId) ?? restoredLayout.appTabs[0]!)
      : null;
    setWorkbench((current) => {
      const firstPane = current.workspace.panes[0];
      return restoredActiveTab
        ? {
            ...current,
            workspace: restoredActiveTab.workspace,
            paneTreeRoot: restoredActiveTab.paneTreeRoot,
            appTabs: restoredLayout!.appTabs,
            activeAppTabId: restoredActiveTab.id,
          }
        : firstPane && detachedTab
          ? setPaneContentTab(current, firstPane.id, detachedTab)
          : current;
    });
    restoredLayout?.appTabs?.length && setPausedTabIds((prev) => {
      const next = new Set(prev);
      restoredLayout.appTabs.forEach((appTab) => {
        appTab.workspace.panes.forEach((pane) => {
          pane.tabs.forEach((tab) => { next.delete(tab.id); });
        });
      });
      return next;
    });
  };
  const savedOwnTabs = loadMacAppTabsLayout(windowId);
  const hasOwnSavedContent = Boolean(
    savedOwnTabs?.appTabs?.length && hasAnyNonEmptyWorkbenchTab(savedOwnTabs.appTabs),
  );
  !props.__initialWorkbench && !hasOwnSavedContent && fetchPayload && void fetchPayload(windowId).then((res) => {
    const payload = res?.ok ? res.payload : null;
    const staleFloatOnNormalWindow = Boolean(payload && !props.initialFloating && payload.aspectRatio > 0);
    active && payload && !staleFloatOnNormalWindow && (payload.tab || payload.layout) && applyHydratedPayload(payload);
  });
  return () => { active = false; };
}, [props.__initialWorkbench, props.initialFloating, windowId]);
const hostsRef = useRef(hosts);
hostsRef.current = hosts;
const flushWorkbenchPersistence = useCallback((snapshotWorkbench: MacWorkbenchState = workbenchRef.current, force = false) => (props.__initialWorkbench) ? undefined : (() => {
    const store = workspaceStoreRef.current;
        if ((!store)) return;
    {
      const isFloating = Boolean(props.initialFloating);
      const hasNonEmpty = hasAnyNonEmptyWorkbenchTab(ensureAppTabs(snapshotWorkbench).appTabs);
            if ((isFloating && !hasNonEmpty)) return;
      {
        const previousRecord = store.load(windowId);
        store.save(createWorkspaceRecordFromWorkbenchState(snapshotWorkbench, {
          windowId,
          hosts: hostsRef.current,
          previousRecord,
        }));
        saveMacAppTabsLayout(windowId, snapshotWorkbench, {
          ...(isFloating ? { updateLastSession: false } : {}),
          ...(force ? { force: true } : {}),
        });
      }
    }
  })(), [props.__initialWorkbench, props.initialFloating, windowId]);
useEffect(() => {
  flushWorkbenchPersistence(workbench);
}, [flushWorkbenchPersistence, hosts, workbench]);
useEffect(() => {
  const onFlush = () => flushWorkbenchPersistence(workbenchRef.current, true);
  const onVisibilityChange = () => {
    ((document.visibilityState === 'hidden') ? onFlush() : undefined);
  };
  window.addEventListener('beforeunload', onFlush);
  window.addEventListener('pagehide', onFlush);
  document.addEventListener('visibilitychange', onVisibilityChange);
  return () => {
    window.removeEventListener('beforeunload', onFlush);
    window.removeEventListener('pagehide', onFlush);
    document.removeEventListener('visibilitychange', onVisibilityChange);
  };
}, [flushWorkbenchPersistence]);
useEffect(() => () => runtimeRegistry.dispose(), [runtimeRegistry]);
useEffect(() => {
    const syncActiveTargets = () => {
      registerActiveWindowTargets(
        windowId,
        collectActiveWindowTargetKeys(workbenchRef.current, hosts, pausedTabIds),
      );
    };
    syncActiveTargets();
    const timer = window.setInterval(syncActiveTargets, 10_000);
    const onUnload = () => unregisterActiveWindowTargets(windowId);
    window.addEventListener('beforeunload', onUnload);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('beforeunload', onUnload);
      unregisterActiveWindowTargets(windowId);
    };
  }, [hosts, pausedTabIds, windowId, workbench]);
const visibleStreamRuntimeKeys = useMemo(() => {
    const keys = new Set<MacRuntimeKey>();
    workbench.workspace.panes.forEach((pane) => {
      const tab = resolvePanelActiveTab(pane, { fallbackToFirst: true });
            if ((tab?.kind === 'remote-stream' && !pausedTabIds.has(tab.id))) {
      const key = resolveTabRuntimeKey(tab, hosts);
      if ((key)) { keys.add(key); }
      }
    });
    return keys;
  }, [hosts, pausedTabIds, workbench.workspace.panes]);
useEffect(() => {
    let createdAny = false;
    const activeTabPaused = Boolean(activeTab && pausedTabIds.has(activeTab.id));
    runtimeEnsureTargets.forEach((target) => {
            if ((!runtimeRegistry.getRuntime(target.runtimeKey))) createdAny = true;
      const { shouldConnect: connect } = MAC_SHELL_TAB_RUNTIME_ENSURE_CHIPS.run(MAC_SHELL_TAB_RUNTIME_ENSURE_TABLE, {
        tabKind: target.kind === 'local-tmux' ? 'local-tmux' : 'connection',
        hasRuntimeKey: true,
        hasLocalTmuxSession: true,
        hasRemoteTarget: true,
        activeTabPaused,
        isActiveTarget: Boolean(activeRuntimeEnsureTarget && target.runtimeKey === activeRuntimeEnsureTarget.runtimeKey),
        isVisibleStream: visibleStreamRuntimeKeys.has(target.runtimeKey),
      });
      recordAlphaP0RuntimeEnsureDecision(target, connect);
      runtimeRegistry.ensureRuntime(target, { connect });
    });
    previousRuntimeKeysRef.current.forEach((runtimeKey) => {
            if ((!liveRuntimeKeys.has(runtimeKey))) runtimeRegistry.releaseRuntime(runtimeKey);
    });
    previousRuntimeKeysRef.current = liveRuntimeKeys;
        if ((createdAny)) setRuntimeEnsureRevision((r) => r + 1);
  }, [activeRuntimeEnsureTarget, activeTab, liveRuntimeKeys, pausedTabIds, runtimeEnsureTargets, runtimeRegistry, visibleStreamRuntimeKeys]);
useEffect(() => (activeRuntimeKey && !liveRuntimeKeys.has(activeRuntimeKey)) ? (() => {
      runtimeRegistry.setActiveRuntimeKey(null);
      return;
    })() : (() => {
runtimeRegistry.setActiveRuntimeKey(activeRuntimeKey);
})(), [activeRuntimeKey, liveRuntimeKeys, runtimeRegistry]);
const rememberTarget = (target: EditableHost) => setBridgeSettings((current) => {
      const next = upsertBridgeServer(current, {
        name: target.name,
        targetHost: target.bridgeHost,
        targetPort: target.bridgePort,
        authToken: target.authToken,
      });
      return setDefaultBridgeServer(next, buildBridgeServerPresetIdentityId(target.bridgeHost, target.bridgePort));
    });
const handleOpenHost = (host: Host, append: boolean) => {
    const target = toEditableHost(host);
    rememberTarget(target);
    setWorkbench((current) => openConnectionInWorkbench(current, target, { persistedHostId: host.id, append }));
  };
const handleOpenLocalTmuxSession = (sessionName: string, append: boolean) => {
    setWorkbench((current) => openLocalTmuxInWorkbench(current, sessionName, { append }));
  };
const handleOpenServerDirectorySession = (serverId: string, sessionName: string, append: boolean) => {
    setSelectedServerId(serverId);
    const intent = resolveMacServerDirectoryOpenIntent(serverDirectoryProjection, serverId, sessionName);
        if ((intent.persistedHostId)) updateHost(intent.persistedHostId, { lastConnected: Date.now() });
    rememberTarget(intent.target);
    setWorkbench((current) => openConnectionInWorkbench(current, intent.target, {
      persistedHostId: intent.persistedHostId,
      append,
    }));
  };
const upsertDirectoryServerHost = (server: (typeof serverDirectoryProjection.servers)[number], patch: { name?: string; pinned?: boolean }) => (server.primaryHostId) ? (() => {
      updateHost(server.primaryHostId, patch);
      return;
    })() : (() => {
addHost({
      name: patch.name ?? server.name,
      bridgeHost: server.targetHost,
      bridgePort: server.targetPort,
      sessionName: server.sessions[0]?.sessionName || 'main',
      authToken: server.authToken || '',
      authType: 'password',
      tags: [],
      pinned: patch.pinned ?? server.pinned,
    });
})();
const handleTogglePinServer = (serverId: string, pinned: boolean) => {
    const server = serverDirectoryProjection.servers.find((item) => item.id === serverId);
    if ((server)) { upsertDirectoryServerHost(server, { pinned }); }
  };
const handleRenameServer = (serverId: string, nextName: string) => {
const server = serverDirectoryProjection.servers.find((item) => item.id === serverId);
if ((!server)) return;
setBridgeSettings((current) => upsertBridgeServer(current, {
      name: nextName, targetHost: server.targetHost, targetPort: server.targetPort, authToken: server.authToken,
    }));
upsertDirectoryServerHost(server, { name: nextName });
};
const openUnifiedRemoteStream = (target: EditableHost, persistedHostId?: string) => (isSelfOrLoopbackHost(target, localSelfIdentity)) ? (() => {
      throw new Error('不允许本机回环串流自己，请选择其他在线机器');
    })() : (() => {
setWorkbench((current) => openRemoteStreamAsAppTab(current, target, hosts, persistedHostId));
})();
const focusInWindowFullscreenTab = (
  existingInWindow: { appTabId: string; paneId: string; tabId: string },
  hostName: string,
) => {
  const current = workbenchRef.current;
  const view = ensureAppTabs(current);
  const prevActiveTab = view.appTabs.find((t) => t.id === view.activeAppTabId);
  const shouldCloseBlankActive = Boolean(
    prevActiveTab
    && prevActiveTab.id !== existingInWindow.appTabId
    && isEmptySinglePaneAppTab(prevActiveTab)
    && view.appTabs.length > 1,
  );
  setWorkbench((prev) => {
    const base = shouldCloseBlankActive && prevActiveTab ? closeAppTab(prev, prevActiveTab.id) : prev;
    const activated = activateAppTab(base, existingInWindow.appTabId);
    const nextWorkspace = {
      ...activated.workspace,
      activePaneId: existingInWindow.paneId,
      panes: activated.workspace.panes.map((pane) => (
        pane.id === existingInWindow.paneId ? { ...pane, activeTabId: existingInWindow.tabId } : pane
      )),
    };
    return { ...activated, workspace: nextWorkspace };
  });
  showShellNotice(`已切换到「${hostName}」全屏桌面（同一主机全屏默认单实例）`);
  return true;
};
const focusOtherWindowFullscreenTab = (otherWindowId: string, hostName: string) => {
  const view = ensureAppTabs(workbenchRef.current);
  const prevActiveTab = view.appTabs.find((t) => t.id === view.activeAppTabId);
  void window.ztermMac?.windowManager?.highlightWindow?.(otherWindowId);
  prevActiveTab && isEmptySinglePaneAppTab(prevActiveTab) && view.appTabs.length > 1
    && setWorkbench((prev) => closeAppTab(prev, prevActiveTab.id));
  showShellNotice(`已切换到其他窗口中的「${hostName}」全屏桌面（同一主机全屏默认单实例）`);
  return true;
};
const tryFocusExistingFullscreenInstance = (host: Host, sourcePaneId?: string): boolean => {
  const hostName = host.name || host.bridgeHost;
  const existingInWindow = findExistingFullscreenTabInWorkbench(workbenchRef.current, host, hosts, sourcePaneId);
  const targetKey = existingInWindow
    ? null
    : buildRemoteStreamInstanceTargetKey(
        createRemoteStreamTab(toEditableHost(host), host.id, { sourceKind: 'fullscreen' }),
        hosts,
      );
  const liveWindowIds = new Set(windowInstances.map((inst) => inst.windowId));
  const otherWindowId = existingInWindow ? null : findOtherActiveWindowForTarget(windowId, targetKey, liveWindowIds);
  return existingInWindow
    ? focusInWindowFullscreenTab(existingInWindow, hostName)
    : otherWindowId
      ? focusOtherWindowFullscreenTab(otherWindowId, hostName)
      : false;
};
const handleBindPaneHost = (paneId: string, host: Host, mode: MacBindPaneHostMode) => {
const normalized = normalizeBindPaneHostMode(mode);
if ((normalized !== 'tui' && isSelfOrLoopbackHost(host, localSelfIdentity))) throw new Error('不允许本机回环串流自己，请选择其他在线机器');
if ((normalized === 'fullscreen' && tryFocusExistingFullscreenInstance(host, paneId))) return true;
{
  const target = toEditableHost(host);
  const persisted = rememberTarget(target);
    if ((persisted?.ok === false)) throw persisted.error;
  if ((normalized !== 'tui')) {
    setWorkbench((current) => setPaneContentTab(
      current,
      paneId,
      createRemoteStreamTab(target, host.id, {
        sourceKind: normalized,
        ...(normalized === 'browser' ? { preferredTargetKind: 'browser' } : {}),
      }),
    ));
    return;
  }
  setWorkbench((current) => {
        const focused = { ...current, workspace: { ...current.workspace, activePaneId: paneId } };
        return openConnectionInWorkbench(focused, target, { persistedHostId: host.id, append: false });
      });
}
};
const dispatchOpenHostInNewWindow = (host: Host, normalized: ReturnType<typeof normalizeBindPaneHostMode>) => {
  const detachWindow = window.ztermMac?.windowManager?.detachTabToWindow;
  const target = toEditableHost(host);
  const nextTab = normalized !== 'tui'
    ? createRemoteStreamTab(target, host.id, {
        sourceKind: normalized,
        ...(normalized === 'browser' ? { preferredTargetKind: 'browser' } : {}),
      })
    : createConnectionTab(target, host.id);
  const tempBase = createInitialWorkbenchState();
  const tempWithTab = setPaneContentTab(tempBase, tempBase.workspace.activePaneId, nextTab);
  const tempAppTab = ensureAppTabs(tempWithTab).appTabs[0]!;
  const layout = serializeMacSessionTwoLayer({
    appTabs: [{ ...tempAppTab, title: host.name || host.bridgeHost }],
    activeAppTabId: tempAppTab.id,
  });
  detachWindow ? (rememberTarget(target), void detachWindow({
    title: host.name || host.bridgeHost,
    tab: nextTab,
    layout,
  })) : handleCreateIndependentWindow();
};
const handleOpenHostInNewWindow = (host: Host, mode: MacBindPaneHostMode) => {
  const normalized = normalizeBindPaneHostMode(mode);
  const isLoopback = normalized !== 'tui' && isSelfOrLoopbackHost(host, localSelfIdentity);
  const focusedExisting = !isLoopback && normalized === 'fullscreen' && tryFocusExistingFullscreenInstance(host);
  isLoopback
    ? showShellNotice('不允许本机回环串流自己，请选择其他在线机器')
    : !focusedExisting && dispatchOpenHostInNewWindow(host, normalized);
};
const handleOpenHostInFloatingWindow = (host: Host, mode: MacBindPaneHostMode) => {
  const normalized = normalizeBindPaneHostMode(mode);
  const detachFloat = window.ztermMac?.windowManager?.detachPaneToFloatingWindow;
  const target = toEditableHost(host);
  const isLoopback = normalized !== 'tui' && isSelfOrLoopbackHost(host, localSelfIdentity);
  isLoopback
    ? showShellNotice('不允许本机回环串流自己，请选择其他在线机器')
    : !detachFloat
      ? dispatchOpenHostInNewWindow(host, normalized)
      : (() => {
          rememberTarget(target);
          const nextTab = normalized !== 'tui'
            ? createRemoteStreamTab(target, host.id, {
                sourceKind: normalized === 'fullscreen' ? 'standalone' : normalized,
                ...(normalized === 'browser' ? { preferredTargetKind: 'browser' } : {}),
              })
            : createConnectionTab(target, host.id);
          const tempBase = createInitialWorkbenchState();
          const tempWithTab = setPaneContentTab(tempBase, tempBase.workspace.activePaneId, nextTab);
          const tempAppTab = ensureAppTabs(tempWithTab).appTabs[0]!;
          const layout = serializeMacSessionTwoLayer({
            appTabs: [{ ...tempAppTab, title: host.name || host.bridgeHost }],
            activeAppTabId: tempAppTab.id,
          });
          void detachFloat({
            tab: nextTab,
            title: host.name || host.bridgeHost,
            aspectRatio: 16 / 10,
            chromeHeight: FLOATING_CHROME_HEIGHT,
            preferredContentWidth: 760,
            preferredContentHeight: 540,
            layout,
          });
        })();
};
const handleLaunchTargetInFloatingWindow = useCallback((
  paneId: string,
  tabId: string,
  request: MacPreStreamFloatingLaunchRequest,
) => {
  const detachFloat = window.ztermMac?.windowManager?.detachPaneToFloatingWindow;
  const view = ensureAppTabs(workbenchRef.current);
  const currentAppTab = view.appTabs.find((t) => t.id === view.activeAppTabId);
  const sourcePane = workbenchRef.current.workspace.panes.find((p) => p.id === paneId);
  const sourceTab = sourcePane?.tabs.find((t) => t.id === tabId);
  const targetEndpoint = sourceTab ? resolveTabTarget(sourceTab, hosts) : null;
  detachFloat && sourceTab && targetEndpoint && (() => {
    const selected = request.selectedTargets && request.selectedTargets.length > 0
      ? request.selectedTargets
      : [];
    const selectedApps = selected.map((t) => ({
      targetId: t.streamTargetId,
      appName: extractCanonicalAppName(t.videoTarget.ownerName || t.videoTarget.title, t.videoTarget.appBundleId) || undefined,
      appBundleId: t.videoTarget.appBundleId || undefined,
      title: t.videoTarget.title || undefined,
    }));
    const primaryAppName = extractCanonicalAppName(
      request.target.videoTarget.ownerName || request.target.videoTarget.title,
      request.target.videoTarget.appBundleId,
    ) || undefined;
    const baseTab = createRemoteStreamTab(targetEndpoint, sourceTab.persistedHostId, {
      sourceKind: request.sourceKind === 'group' ? 'group' : 'standalone',
    });
    const floatingTab: MacWorkbenchTab = {
      ...baseTab,
      title: request.title || baseTab.title,
      remoteStreamTargetId: request.target.streamTargetId,
      remoteStreamIsolation: request.sourceKind === 'group' ? 'merged' : 'standalone',
      ...(primaryAppName ? { remoteStreamAppName: primaryAppName } : {}),
      ...(request.target.videoTarget.appBundleId ? { remoteStreamAppBundleId: request.target.videoTarget.appBundleId } : {}),
      ...(selected.length > 0 ? { remoteStreamSelectedTargetIds: selected.map((t) => t.streamTargetId) } : {}),
      ...(selectedApps.length > 0 ? { remoteStreamSelectedApps: selectedApps } : {}),
    };
    const tempBase = createInitialWorkbenchState();
    const tempWithTab = setPaneContentTab(tempBase, tempBase.workspace.activePaneId, floatingTab);
    const tempAppTab = ensureAppTabs(tempWithTab).appTabs[0]!;
    const layout = serializeMacSessionTwoLayer({
      appTabs: [{ ...tempAppTab, title: request.title || tempAppTab.title }],
      activeAppTabId: tempAppTab.id,
    });
    void detachFloat({
      tab: floatingTab,
      title: request.title || 'ZTerm Float',
      aspectRatio: request.aspectRatio,
      chromeHeight: FLOATING_CHROME_HEIGHT,
      preferredContentWidth: Math.round(request.contentWidth),
      preferredContentHeight: Math.round(request.contentHeight),
      layout,
    }).then((res) => {
      const shouldClosePlaceholder = Boolean(
        res?.ok
        && currentAppTab
        && view.appTabs.length > 1
        && !sourceTab.remoteStreamTargetId,
      );
      shouldClosePlaceholder && currentAppTab && setWorkbench((current) => closeAppTab(current, currentAppTab.id));
    });
  })();
}, [hosts]);
const handleSplitAndBindPaneHost = (paneId: string, host: Host, mode: MacBindPaneHostMode) => {
const normalized = normalizeBindPaneHostMode(mode);
if ((normalized !== 'tui' && isSelfOrLoopbackHost(host, localSelfIdentity))) throw new Error('不允许本机回环串流自己，请选择其他在线机器');
if ((normalized === 'fullscreen' && tryFocusExistingFullscreenInstance(host))) return undefined;
{
  const target = toEditableHost(host);
  const persisted = rememberTarget(target);
    if ((persisted?.ok === false)) throw persisted.error;
  {
    const nextTab = normalized !== 'tui'
          ? createRemoteStreamTab(target, host.id, {
              sourceKind: normalized,
              ...(normalized === 'browser' ? { preferredTargetKind: 'browser' } : {}),
            })
          : createConnectionTab(target, host.id);
    setWorkbench((current) => {
          const afterSplit = splitPaneInDirection(current, paneId, 'right');
          return setPaneContentTab(afterSplit, afterSplit.workspace.activePaneId, nextTab);
        });
  }
}
};
const resolveHostForServer = (server: (typeof serverDirectoryProjection.servers)[number]): Host => {
const matched = hosts.find(
      (h) =>
        h.id === server.primaryHostId
        || h.id === server.id
        || (server.targetHost && h.bridgeHost === server.targetHost && h.bridgePort === server.targetPort),
    );
if ((matched)) return matched;
return ({
      id: server.primaryHostId ?? server.id,
      createdAt: 0,
      name: server.name || server.endpointLabel || server.id,
      bridgeHost: server.targetHost || '127.0.0.1',
      bridgePort: server.targetPort || DEFAULT_BRIDGE_PORT,
      sessionName: server.sessions[0]?.sessionName || 'main',
      authToken: server.authToken || '',
      authType: 'password',
      tags: [],
      pinned: server.pinned,
      relayHostId: server.relayHostId,
      daemonHostId: server.daemonHostId,
      relayDeviceId: server.relayDeviceId,
      relayEndpointCandidates: server.relayEndpointCandidates,
      tailscaleHost: server.tailscaleHost,
      ipv6Host: server.ipv6Host,
      ipv4Host: server.ipv4Host,
      signalUrl: server.signalUrl,
      transportMode: server.transportMode,
    });
};
const runMacUpdateCheck = useCallback(async (manual = false) => {
const updater = (window.ztermMac as {
      appUpdate?: {
        checkForUpdates: () => Promise<{
          status: 'up-to-date' | 'update-available' | 'error';
          currentVersionName: string;
          latest?: { versionName: string; versionCode: number; resolvedPackageUrl: string; releaseNotes?: string };
          error?: string;
        }>;
        stageSilentUpdate?: (manifest: {
          versionName: string;
          versionCode: number;
          resolvedPackageUrl: string;
          releaseNotes?: string;
        }) => Promise<{ versionCode: number } | null>;
      };
    } | undefined)?.appUpdate;
if ((!updater)) return;
return (async () => {
if ((manual)) setMacOtaMemory((prev) => applyAppUpdateOtaEvent(prev, { type: 'CHECK_START' }, { nowMs: Date.now() }).memory);
try {
      const res = await updater.checkForUpdates();
      const nowMs = Date.now();
            if ((!manual && res.status === 'update-available' && res.latest)) {
      const latest = res.latest;
      const deliveryAction = decideAppUpdateDeliveryAction({
        trigger: 'periodic-background',
        suppressed: false,
        hasStagedReadyPackage: stagedVersionCodeRef.current >= latest.versionCode,
        updateAvailable: true,
        alreadyDownloading: false,
      });
            if ((deliveryAction === 'silent-background-download')) void updater.stageSilentUpdate?.(latest).then((staged) => {
                if ((staged && staged.versionCode > stagedVersionCodeRef.current)) stagedVersionCodeRef.current = staged.versionCode;
      });
      }
      setMacOtaMemory((prev) => {
const base = res.currentVersionName ? { ...prev, currentVersion: res.currentVersionName } : prev;
const checking = base.state === 'CHECKING'
          ? base
          : applyAppUpdateOtaEvent(base, { type: 'CHECK_START' }, { nowMs }).memory;
const checkAction = decideMacShellOtaCheckOutcome(MAC_SHELL_OTA_CHECK_OUTCOME_TABLE,
          {
            status: res.status,
            hasLatestPackage: Boolean(res.latest),
            manual,
          },
        );
if ((checkAction === 'apply-check-available' && res.latest)) return applyAppUpdateOtaEvent(
            checking,
            {
              type: 'CHECK_AVAILABLE',
              versionName: res.latest.versionName,
              versionCode: res.latest.versionCode,
              packageUrl: res.latest.resolvedPackageUrl,
            },
            { nowMs },
          ).memory;
if ((checkAction === 'apply-fail')) return applyAppUpdateOtaEvent(checking, { type: 'FAIL', message: res.error || '检查更新失败' }, { nowMs }).memory;
if ((checkAction === 'apply-up-to-date')) return applyAppUpdateOtaEvent(checking, { type: 'CHECK_UP_TO_DATE' }, { nowMs }).memory;
return base;
});
    } catch (err) {
            if ((manual)) {
      const msg = err instanceof Error ? err.message : String(err);
      setMacOtaMemory((prev) => applyAppUpdateOtaEvent(prev, { type: 'FAIL', message: msg }, { nowMs: Date.now() }).memory);
      }
    }
})();
}, []);
useEffect(() => {
    const updater = (window.ztermMac as {
      appUpdate?: {
        getStagedUpdate?: () => Promise<{
          versionName: string;
          versionCode: number;
          packageUrl: string;
          releaseNotes?: string;
        } | null>;
      };
    } | undefined)?.appUpdate;
        if ((updater?.getStagedUpdate)) void updater.getStagedUpdate().then((staged) => (!staged) ? undefined : (() => {
    stagedVersionCodeRef.current = staged.versionCode;
    const action = decideAppUpdateDeliveryAction({
              trigger: 'startup',
              suppressed: false,
              hasStagedReadyPackage: true,
              updateAvailable: true,
              alreadyDownloading: false,
            });
        if ((action === 'prompt-staged-upgrade')) setStagedStartupUpdate(staged);
    })()).catch(() => undefined);
    void runMacUpdateCheck(false);
    const timer = window.setInterval(() => {
      void runMacUpdateCheck(false);
    }, APP_UPDATE_PERIODIC_CHECK_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [runMacUpdateCheck]);
const handleSaveLayoutProfile = (name: string) => {
    const floatingLayouts = windowInstances
      .filter((instance) => instance.windowId !== windowId && instance.floating === true)
      .map((instance) => ({
        windowId: instance.windowId,
        layout: loadMacAppTabsLayout(instance.windowId),
      }));
    const profileWorkbench = mergeMacFloatingLayoutsIntoWorkbench(workbench, floatingLayouts);
    const { profiles: nextProfiles } = upsertMacLayoutProfile(layoutProfiles, name, profileWorkbench);
    setLayoutProfiles(nextProfiles);
    saveMacLayoutProfiles(nextProfiles);
    saveMacAppTabsLayout(windowId, workbench);
    setLayoutSavedToast(true);
    window.setTimeout(() => setLayoutSavedToast(false), 2000);
  };
const [cloudLayouts, setCloudLayouts] = useState<SyncedWindowGroup[]>([]);
const [hostSharedGroups, setHostSharedGroups] = useState<Record<string, HostSharedGroupSummary>>({});
const [layoutSyncBusy, setLayoutSyncBusy] = useState(false);
const [layoutSyncMessage, setLayoutSyncMessage] = useState<string | null>(null);
const [pendingLayoutConflict, setPendingLayoutConflict] = useState<MacLayoutSyncConflictPrompt | null>(null);
const createSyncClient = () => (!relayAccount?.relayBaseUrl || !relayAccount?.accessToken) ? (null) : (new RelayLayoutSyncClient({
      relayBaseUrl: relayAccount.relayBaseUrl,
      accessToken: relayAccount.accessToken,
    }));
const serverDirectoryServersRef = useRef(serverDirectoryProjection.servers);
serverDirectoryServersRef.current = serverDirectoryProjection.servers;
const probeHostKeySig = useMemo(
    () => hosts
      .filter((host) => supportsRemoteWindowHost(host))
      .map((host) => {
        const dirOnline = Boolean(
          serverDirectoryProjection.servers.find(
            (s) => s.primaryHostId === host.id || s.id === host.id,
          )?.isOnline,
        );
        return `${host.id}:${host.tailscaleHost?.trim() ?? ''}:${host.bridgeHost?.trim() ?? ''}:${host.bridgePort || DEFAULT_BRIDGE_PORT}:${dirOnline ? 1 : 0}`;
      })
      .join('|'),
    [hosts, serverDirectoryProjection.servers],
  );
const areHostSharedGroupSummariesEqual = (
    prev: HostSharedGroupSummary | undefined,
    next: HostSharedGroupSummary,
  ): boolean => (!prev) ? (false) : (prev.status !== next.status
      || prev.groupId !== next.groupId
      || prev.subscriberCount !== next.subscriberCount
      || prev.members.length !== next.members.length) ? (false) : (prev.members.every((m, idx) => m.targetId === next.members[idx]?.targetId));
const probeAllHostSharedGroups = useCallback((manual = false) => {
const currentHosts = hostsRef.current;
const currentDirServers = serverDirectoryServersRef.current;
const reachability = macDiagnosticsStore.getReachabilityByHost();
const resolveProbeHost = (host: Host): string | null => {
const candidates = [host.tailscaleHost?.trim(), host.bridgeHost?.trim()].filter(
        (v): v is string => Boolean(v),
      );
if ((candidates.length === 0)) return null;
{
  const reachable = candidates.find((ip) => reachability.get(ip.toLowerCase())?.ok === true);
    if ((reachable)) return reachable;
  if ((host.tailscaleHost?.trim())) return host.tailscaleHost.trim();
  {
    const first = candidates[0]!;
    const obs = reachability.get(first.toLowerCase());
    if ((!manual && obs && !obs.ok)) return null; return first;
  }
}
};
const isLocalOrTailscale = (ip: string) =>
      isLoopbackHost(ip) || isTailscaleEndpointHost(ip);
const targets = currentHosts
      .filter((host) => supportsRemoteWindowHost(host))
      .map((host) => {
        const probeHost = resolveProbeHost(host);
        const dirOnline = Boolean(
          currentDirServers.find(
            (s) => s.primaryHostId === host.id || s.id === host.id,
          )?.isOnline,
        );
        return { host, probeHost, dirOnline };
      })
      .filter(({ probeHost, dirOnline }) => (!probeHost) ? (false) : (manual) ? (true) : (dirOnline || isLocalOrTailscale(probeHost)));
if ((targets.length === 0)) return;
setHostSharedGroups((prev) => {
      let changed = false;
      const next = { ...prev };
      for (const { host } of targets)       if ((!next[host.id])) {
      next[host.id] = { status: 'loading', subscriberCount: 0, members: [], checkedAt: Date.now() };
      changed = true;
      }
      return changed ? next : prev;
    });
for (const { host, probeHost } of targets) void fetchHostRemoteWindowSharedGroup(
        {
          bridgeHost: probeHost!,
          bridgePort: host.bridgePort || DEFAULT_BRIDGE_PORT,
          authToken: host.authToken,
        },
        2000,
      )
        .then((summary) => {
          setHostSharedGroups((prev) => (
            areHostSharedGroupSummariesEqual(prev[host.id], summary)
              ? prev
              : { ...prev, [host.id]: summary }
          ));
        })
        .catch(() => {
          const errorSummary: HostSharedGroupSummary = {
            status: 'error',
            subscriberCount: 0,
            members: [],
            checkedAt: Date.now(),
          };
          setHostSharedGroups((prev) => (
            areHostSharedGroupSummariesEqual(prev[host.id], errorSummary)
              ? prev
              : { ...prev, [host.id]: errorSummary }
          ));
        });
}, [probeHostKeySig]);
const hasEmptyHomePane = useMemo(
    () => workbench.workspace.panes.some((pane) => pane.tabs.every((t) => t.kind === 'empty') || resolvePanelActiveTab(pane, { fallbackToFirst: false })?.kind === 'empty'),
    [workbench.workspace.panes],
  );
useEffect(() => (!hasEmptyHomePane) ? undefined : (() => {
probeAllHostSharedGroups(false);
})(), [hasEmptyHomePane, probeAllHostSharedGroups]);
const handleRefreshCloudLayouts = async () => {
const client = createSyncClient();
if ((!client)) {
  setLayoutSyncMessage('请先登录 ZTerm 账号。');
  return;
}
return (async () => {
setLayoutSyncBusy(true);
try {
      const list = await client.listLayouts();
      setCloudLayouts(list);
      setLayoutSyncMessage(`已获取 ${list.length} 个云端布局。`);
    } catch (error) {
      setLayoutSyncMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setLayoutSyncBusy(false);
    }
})();
};
useEffect(() => {
if ((!relayAccount?.accessToken || !relayAccount?.relayBaseUrl)) return;
{
  const client = new RelayLayoutSyncClient({
        relayBaseUrl: relayAccount.relayBaseUrl,
        accessToken: relayAccount.accessToken,
      });
  let cancelled = false;
  void client.listLayouts()
        .then((list) => {
          if ((!cancelled)) { setCloudLayouts(list); }
        })
        .catch(() => {
          /* ignore background refresh failure; user can click manual refresh */
        });
  return () => { cancelled = true; };
}
}, [settingsMenuOpen, relayAccount?.accessToken, relayAccount?.relayBaseUrl]);
const handleRenameLayoutProfile = (profileId: string, nextName: string) => {
    try {
      const { profiles: nextProfiles } = renameMacLayoutProfile(layoutProfiles, profileId, nextName);
      setLayoutProfiles(nextProfiles);
      saveMacLayoutProfiles(nextProfiles);
      setLayoutSyncMessage(`已重命名本地布局为「${nextName.trim()}」。`);
    } catch (error) {
      setLayoutSyncMessage(error instanceof Error ? error.message : String(error));
    }
  };
const handleChangeProfilePresentation = (
    profileId: string,
    presentation: DesktopPresentationArrangement,
  ) => {
    const nextProfiles = updateMacLayoutProfilePresentation(layoutProfiles, profileId, presentation);
    setLayoutProfiles(nextProfiles);
    saveMacLayoutProfiles(nextProfiles);
    const updated = nextProfiles.find((p) => p.id === profileId);
        if ((updated)) setLayoutSyncMessage(`已将「${updated.name}」桌面排版设为 ${presentation}（恢复时生效）。`);
  };
const handleUploadProfile = async (profileId: string, forceOverwrite = false) => {
const client = createSyncClient();
if ((!client)) {
  setLayoutSyncMessage('请先登录 ZTerm 账号。');
  return;
}
return (async () => {
const profile = layoutProfiles.find((p) => p.id === profileId);
if ((!profile)) return;
return (async () => {
setLayoutSyncBusy(true);
setPendingLayoutConflict(null);
try {
      const draft = macLayoutProfileToSyncedDraft(profile, hosts);
      const outcome = await SYNCED_LAYOUT_UPLOAD_CHIP.run(
        {
          client,
          deviceId: 'mac-desktop',
        },
        { draft, binding: profile.syncBinding, forceOverwrite },
      );
      setCloudLayouts(outcome.cloudLayouts);
      const conflictUpload = outcome as Extract<typeof outcome, { kind: 'conflict' }>;
            if ((outcome.kind === 'conflict')) {
        setPendingLayoutConflict({
          kind: 'upload',
          targetName: draft.name,
          actionLabel: conflictUpload.actionLabel,
          message: conflictUpload.message,
          onConfirm: () => { void handleUploadProfile(profileId, true); },
          onCancel: () => setPendingLayoutConflict(null),
        });
        return;
      }
      const uploadedOutcome = outcome as Extract<typeof outcome, { kind: 'uploaded' }>;
      const nextProfiles = updateMacLayoutProfileSyncBinding(layoutProfiles, profileId, uploadedOutcome.binding);
      setLayoutProfiles(nextProfiles);
      saveMacLayoutProfiles(nextProfiles);
      setLayoutSyncMessage(`已同步上传「${uploadedOutcome.cloud.name}」（v${uploadedOutcome.cloud.version}）。`);
    } catch (error) {
      setLayoutSyncMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setLayoutSyncBusy(false);
    }
})();
})();
};
const handleDownloadCloudLayout = async (cloudId: string, forceOverwrite = false) => {
const client = createSyncClient();
if ((!client)) return;
return (async () => {
setLayoutSyncBusy(true);
setPendingLayoutConflict(null);
try {
      let existingLocal: MacLayoutProfile | undefined;
      const outcome = await SYNCED_LAYOUT_DOWNLOAD_CHIP.run(
        { client },
        {
          cloudId,
          forceOverwrite,
          matchLocal: (cloud) => {
existingLocal =
              layoutProfiles.find((p) => p.syncBinding?.cloudId === cloud.id)
              ?? layoutProfiles.find((p) => p.name.trim().toLowerCase() === cloud.name.trim().toLowerCase());
if ((!existingLocal)) return null;
{
  let localHash: string | undefined;
  try {
                const localDraft = macLayoutProfileToSyncedDraft(existingLocal, hosts);
                localHash = computeSyncedLayoutContentHash(
                  cloud.schemaVersion === 1 ? { ...localDraft, windows: undefined } : localDraft,
                );
              } catch {
                localHash = undefined;
              }
  return {
                existingName: existingLocal.name,
                localHash,
                binding: existingLocal.syncBinding,
              };
}
},
        },
      );
      const conflictDownload = outcome as Extract<typeof outcome, { kind: 'conflict' }>;
            if ((outcome.kind === 'conflict')) {
        setPendingLayoutConflict({
          kind: 'download',
          targetName: conflictDownload.cloud.name,
          actionLabel: conflictDownload.actionLabel,
          message: conflictDownload.message,
          onConfirm: () => { void handleDownloadCloudLayout(cloudId, true); },
          onCancel: () => setPendingLayoutConflict(null),
        });
        return;
      }
      const nextProfile = syncedGroupToMacLayoutProfile(outcome.cloud, hosts, existingLocal);
      const nextProfiles = existingLocal
        ? layoutProfiles.map((p) => (p.id === existingLocal!.id ? nextProfile : p))
        : [...layoutProfiles, nextProfile];
      setLayoutProfiles(nextProfiles);
      saveMacLayoutProfiles(nextProfiles);
      setLayoutSyncMessage(`已下载「${outcome.cloud.name}」（v${outcome.cloud.version}），可点击「恢复」打开。`);
    } catch (error) {
      setLayoutSyncMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setLayoutSyncBusy(false);
    }
})();
};
const handleRenameCloudLayout = async (cloudId: string, nextName: string) => {
const client = createSyncClient();
const target = cloudLayouts.find((item) => item.id === cloudId);
if ((!client || !target)) return;
return (async () => {
setLayoutSyncBusy(true);
try {
      const updated = await SYNCED_LAYOUT_RENAME_CLOUD_CHIP.run(
        { client, deviceId: 'mac-desktop' },
        { cloud: target, nextName },
      );
      setCloudLayouts((prev) => prev.map((item) => (item.id === cloudId ? updated : item)));
      const bound = layoutProfiles.find((p) => p.syncBinding?.cloudId === cloudId);
            if ((bound)) {
      const renamed = renameMacLayoutProfile(layoutProfiles, bound.id, updated.name).profiles;
      const synced = updateMacLayoutProfileSyncBinding(renamed, bound.id, {
        cloudId: updated.id,
        lastSyncedVersion: updated.version,
        lastSyncedHash: updated.contentHash,
        syncedAt: Date.now(),
      });
      setLayoutProfiles(synced);
      saveMacLayoutProfiles(synced);
      }
      setLayoutSyncMessage(`已重命名云端布局为「${updated.name}」。`);
    } catch (error) {
      setLayoutSyncMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setLayoutSyncBusy(false);
    }
})();
};
const handleDeleteCloudLayout = async (cloudId: string) => {
const client = createSyncClient();
const target = cloudLayouts.find((item) => item.id === cloudId);
if ((!client || !target)) return;
return (async () => {
setLayoutSyncBusy(true);
try {
      await SYNCED_LAYOUT_DELETE_CLOUD_CHIP.run(
        { client },
        { cloudId, expectedVersion: target.version },
      );
      setCloudLayouts((prev) => prev.filter((item) => item.id !== cloudId));
      const bound = layoutProfiles.find((p) => p.syncBinding?.cloudId === cloudId);
            if ((bound)) {
      const nextProfiles = updateMacLayoutProfileSyncBinding(layoutProfiles, bound.id, undefined);
      setLayoutProfiles(nextProfiles);
      saveMacLayoutProfiles(nextProfiles);
      }
      setLayoutSyncMessage(`已删除云端布局「${target.name}」。`);
    } catch (error) {
      setLayoutSyncMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setLayoutSyncBusy(false);
    }
})();
};
const handleSharedWorkspace = async (action: 'save' | 'restore') => {
    try {
      const storage = resolveDefaultBrowserStorage();
      const profile = storage && action === 'restore' ? loadWorkspaceProfile(storage) : null;
      const route = MAC_SHELL_SHARED_WORKSPACE_ROUTE_CHIPS.run(MAC_SHELL_SHARED_WORKSPACE_ROUTE_TABLE, {
        action,
        hasStorage: Boolean(storage),
        hasSavedProfile: Boolean(profile),
      });
            if ((route.routeAction === 'reject-no-storage' || route.routeAction === 'reject-missing-profile')) {
        setSharedWorkspaceStatus(route.statusMessage);
        return;
      }
            if ((route.routeAction === 'export-and-save-profile' && storage)) {
        const record = createWorkspaceRecordFromWorkbenchState(workbench, { windowId, hosts });
        saveWorkspaceProfile(storage!, exportMacWorkbenchProfile(record, hosts));
        setSharedWorkspaceStatus(route.statusMessage);
        return;
      }
      setRestoringSharedWorkspace(true);
      const restored = await restoreMacWorkbenchProfile(profile!, hosts, () => (!window.ztermMac?.localTmux) ? (() => { throw new Error('Local tmux is unavailable.'); })() : (window.ztermMac.localTmux.listSessions()));
      if ((workbenchRef.current !== workbench)) { throw new Error('当前工作台在恢复期间已更改。'); }
      const next = { ...workbench, ...restored };
      setWorkbench({ ...next, ...ensureAppTabs(next) });
      setSharedWorkspaceStatus(route.statusMessage);
    } catch (error) {
      setSharedWorkspaceStatus(error instanceof Error ? error.message : String(error));
    } finally {
      if ((action === 'restore')) { setRestoringSharedWorkspace(false); }
    }
  };
const handleRestoreLayoutProfile = (profileId: string) => {
const target = layoutProfiles.find((p) => p.id === profileId);
if ((!target)) return;
{
  const floatingAppTabs = target.appTabs.filter((tab) => tab.floating === true);
  const nextWb = applyMacLayoutProfileToWorkbench(workbench, target);
  setWorkbench(nextWb);
  floatingAppTabs.forEach((appTab) => {
    const detach = window.ztermMac?.windowManager?.detachPaneToFloatingWindow;
    const firstTab = appTab.workspace.panes.flatMap((pane) => pane.tabs)[0];
    detach ? void detach({
      tab: firstTab ?? {},
      title: appTab.title || 'ZTerm Float',
      aspectRatio: 16 / 10,
      chromeHeight: FLOATING_CHROME_HEIGHT,
      layout: serializeMacSessionTwoLayer({ appTabs: [appTab], activeAppTabId: appTab.id }),
    }) : undefined;
  });
    if ((shouldUnpauseAllOnLocalProfileRestore(true))) {
    setPausedTabIds(new Set());
    setStartupRestoreItems([]);
    return;
  }
  {
    const items = extractRestorableItems(nextWb, hosts, appPreferences);
    const restoreDisposition = decideMacShellRestoreDisposition(MAC_SHELL_RESTORE_DISPOSITION_TABLE,
          {
            restorableCount: items.length,
            shouldPrompt: items.length > 0 && shouldPromptStartupRestore(items, appPreferences),
            startupRestoreMode: appPreferences.startupRestoreMode,
          },
        );
        if ((restoreDisposition === 'clear-empty-restore')) {
    setPausedTabIds(new Set());
    setStartupRestoreItems([]);
    } else if ((restoreDisposition === 'pause-all-and-prompt')) {
    setPausedTabIds(new Set(items.map((i) => i.tabId)));
    setStartupRestoreItems(items);
    } else if ((restoreDisposition === 'pause-all-silent')) {
    setPausedTabIds(new Set(items.map((i) => i.tabId)));
    setStartupRestoreItems([]);
    } else {
    setPausedTabIds(resolvePausedTabIds(items, new Set(items.filter((i) => i.defaultChecked).map((i) => i.tabId))));
    setStartupRestoreItems([]);
    }
  }
}
};
const handleUpdatePreferences = (next: MacAppPreferences) => {
    setAppPreferences(next);
    saveMacAppPreferences(next);
  };
const handleConfirmStartupRestore = (selectedTabIds: Set<string>, rememberAsDefault: boolean) => {
        if ((rememberAsDefault)) {
    const nextItemAutoRestore = { ...appPreferences.itemAutoRestore };
    for (const item of startupRestoreItems) nextItemAutoRestore[item.key] = selectedTabIds.has(item.tabId);
    handleUpdatePreferences({
      ...appPreferences,
      itemAutoRestore: nextItemAutoRestore,
      lastConfirmedLayoutSignature: computeRestorableLayoutSignature(startupRestoreItems),
    });
    }
    setPausedTabIds(resolvePausedTabIds(startupRestoreItems, selectedTabIds));
    setStartupRestoreItems([]);
  };
const handleResumePausedTab = (tabId: string) => {
    setPausedTabIds((prev) => (!prev.has(tabId)) ? (prev) : (() => {
const next = new Set(prev);
next.delete(tabId);
return next;
})());
  };
const handleLaunchTui = (serverId: string) => {
    const server = serverDirectoryProjection.servers.find((item) => item.id === serverId);
    const sessionName = server?.sessions[0]?.sessionName || 'main';
    handleOpenServerDirectorySession(serverId, sessionName, false);
  };
const handleLaunchStream = (serverId: string) => {
const server = serverDirectoryProjection.servers.find((item) => item.id === serverId);
if ((!server)) return;
{
  const host = hosts.find((h) => h.id === server.id || h.bridgeHost === parseEndpointHost(server.endpointLabel));
    if ((host)) {
    openUnifiedRemoteStream({
      ...toEditableHost(host),
      sessionName: '',
      authType: host.authType ?? 'none',
      tags: host.tags ?? [],
      pinned: host.pinned ?? false,
    }, host.id);
    return;
  }
  openUnifiedRemoteStream({
        name: server.endpointLabel || server.id,
        bridgeHost: server.targetHost || '127.0.0.1',
        bridgePort: server.targetPort || DEFAULT_BRIDGE_PORT,
        sessionName: '',
        authToken: server.authToken || '',
        authType: 'password',
        tags: [],
        pinned: server.pinned,
        relayHostId: server.relayHostId,
        daemonHostId: server.daemonHostId,
        relayDeviceId: server.relayDeviceId,
        relayEndpointCandidates: server.relayEndpointCandidates,
        tailscaleHost: server.tailscaleHost,
        ipv6Host: server.ipv6Host,
        ipv4Host: server.ipv4Host,
        signalUrl: server.signalUrl,
        transportMode: server.transportMode,
      }, server.primaryHostId ?? server.id);
}
};
const handleRefreshServerDirectoryServer = (serverId: string) => {
const server = serverDirectoryProjection.servers.find((item) => item.id === serverId);
if ((!server)) {
  setServerRefreshStates((current) => ({
    ...current,
    [serverId]: {
      status: 'error',
      error: `Unknown Mac server: ${serverId}`,
      refreshedAt: Date.now(),
    },
  }));
  return;
}
setServerRefreshStates((current) => ({
      ...current,
      [serverId]: {
        status: 'loading',
        refreshedAt: current[serverId]?.refreshedAt,
      },
    }));
void fetchMacServerDirectoryLiveSessionSnapshot(server)
      .then((snapshot) => {
        setServerLiveSessions((current) => ({
          ...current,
          [snapshot.serverId]: snapshot,
        }));
        setServerRefreshStates((current) => ({
          ...current,
          [serverId]: {
            status: 'ready',
            refreshedAt: Date.now(),
          },
        }));
      })
      .catch((error: unknown) => {
        setServerRefreshStates((current) => ({
          ...current,
          [serverId]: {
            status: 'error',
            error: error instanceof Error ? error.message : String(error),
            refreshedAt: Date.now(),
          },
        }));
      });
};
const syncRelayHosts = (nextAccount: MacRelayAccountState) => {
    const projected = projectRelayDirectoryToHosts(nextAccount.directory);
    flowLabel1: for (const item of projected) {
      const cs = item.streamControl?.currentState as { networkPriority?: unknown; networkPriorityUpdatedAtMs?: unknown } | undefined;
            if ((cs && (cs.networkPriority === 'lan' || cs.networkPriority === 'wan'))) {
      const ts = typeof cs.networkPriorityUpdatedAtMs === 'number' ? cs.networkPriorityUpdatedAtMs : 0;
      if ((ts > 0)) { applyGlobalNetworkPriorityLww(cs.networkPriority, ts); }
      }
      const existing = hosts.find(
        (h) =>
          (item.relayHostId && (h.relayHostId === item.relayHostId || h.daemonHostId === item.relayHostId))
          || (h.bridgeHost === item.bridgeHost && h.bridgePort === item.bridgePort)
          || Boolean(item.relayEndpointCandidates?.some((c) => c.host && c.host === h.bridgeHost && (c.port || DEFAULT_BRIDGE_PORT) === h.bridgePort)),
      );
            if ((existing)) {
        const liveExisting = existing!;
        const relayManagedTags = new Set(['relay', 'online', 'offline', 'lite']);
        const userTags = (liveExisting.tags ?? []).filter((tag) => !relayManagedTags.has(tag));
        const mergedTags = Array.from(new Set([...userTags, ...(item.tags ?? [])]));
        const nextUpdates = {
          name: item.name,
          bridgeHost: item.bridgeHost || liveExisting.bridgeHost,
          bridgePort: item.bridgePort || liveExisting.bridgePort,
          authToken: item.authToken || liveExisting.authToken,
          transportMode: item.transportMode || liveExisting.transportMode || 'auto',
          relayDeviceId: item.relayDeviceId,
          relayHostId: item.relayHostId,
          daemonHostId: item.daemonHostId,
          tailscaleHost: item.tailscaleHost || liveExisting.tailscaleHost,
          hostPlatform: item.hostPlatform || liveExisting.hostPlatform,
          hostAppVersion: item.hostAppVersion || liveExisting.hostAppVersion,
          tags: mergedTags,
          relayEndpointCandidates: item.relayEndpointCandidates,
          hostCapabilities: item.hostCapabilities,
          streamControl: item.streamControl,
        };
        const prevCaps = liveExisting.hostCapabilities ?? [];
        const nextCaps = nextUpdates.hostCapabilities ?? [];
        const sameCaps = prevCaps.length === nextCaps.length && prevCaps.every((c, i) => c === nextCaps[i]);
        const prevTags = liveExisting.tags ?? [];
        const sameTags = prevTags.length === mergedTags.length && prevTags.every((t, i) => t === mergedTags[i]);
        const sameCandidates = JSON.stringify(liveExisting.relayEndpointCandidates ?? []) === JSON.stringify(nextUpdates.relayEndpointCandidates ?? []);
        const sameStreamControl = (
          liveExisting.streamControl?.digest === nextUpdates.streamControl?.digest
          && liveExisting.streamControl?.revision === nextUpdates.streamControl?.revision
        );
        for (let __policyOnce54 = (liveExisting.name === nextUpdates.name
          && liveExisting.bridgeHost === nextUpdates.bridgeHost
          && liveExisting.bridgePort === nextUpdates.bridgePort
          && (liveExisting.authToken || '') === (nextUpdates.authToken || '')
          && (liveExisting.transportMode || 'auto') === nextUpdates.transportMode
          && liveExisting.relayDeviceId === nextUpdates.relayDeviceId
          && liveExisting.relayHostId === nextUpdates.relayHostId
          && liveExisting.daemonHostId === nextUpdates.daemonHostId
          && liveExisting.tailscaleHost === nextUpdates.tailscaleHost
          && liveExisting.hostPlatform === nextUpdates.hostPlatform
          && liveExisting.hostAppVersion === nextUpdates.hostAppVersion
          && sameTags
          && sameCaps
          && sameCandidates
          && sameStreamControl) ? 1 : 0; __policyOnce54-- > 0;) continue flowLabel1;
        updateHost(liveExisting.id, nextUpdates);
      } else addHost(item);
    }
  };
useEffect(() => (!isLoaded || !relayAccount) ? undefined : (() => {
syncRelayHosts(relayAccount);
void pullAccountMacShortcutCatalog(relayAccount).catch(() => {});
void refreshMacRelayAccount(relayAccount)
      .then((fresh) => {
        setRelayAccount(fresh);
        syncRelayHosts(fresh);
        void pullAccountMacShortcutCatalog(fresh).catch(() => {});
        return fetchGlobalNetworkPolicy(fresh);
      })
      .then((policy: GlobalNetworkPriorityPolicy | null) => {
                if ((policy)) applyGlobalNetworkPriorityLww(policy.primaryNetwork, policy.updatedAtMs);
      })
      .catch((err) => { console.warn('[MacAppShell] relay account refresh failed:', err); });
})(), [isLoaded]);
useEffect(() => {
  if (!relayAccount?.accessToken || !relayAccount?.relayBaseUrl) return undefined;
  const traversal = buildMacTraversalSettingsFromRelayAccount(relayAccount)?.traversalRelay;
  const wsBase = (relayAccount.wsDevicesUrl || traversal?.wsDevicesUrl || '').trim();
  if (!wsBase || typeof WebSocket === 'undefined') return undefined;

  let disposed = false;
  let socket: WebSocket | null = null;
  let reconnectTimer: number | null = null;
  let attempt = 0;

  const scheduleReconnect = () => {
    if (disposed) return;
    const delay = Math.min(30_000, 1500 * (2 ** Math.min(attempt, 5)));
    attempt += 1;
    reconnectTimer = window.setTimeout(() => {
      reconnectTimer = null;
      connect();
    }, delay);
  };

  const connect = () => {
    if (disposed) return;
    let url: URL;
    try {
      url = new URL(wsBase);
    } catch {
      return;
    }
    url.searchParams.set('token', relayAccount.accessToken);
    url.searchParams.set('deviceId', 'zterm-mac-client');
    url.searchParams.set('deviceName', 'ZTerm Mac');
    url.searchParams.set('platform', 'macos');
    try {
      socket = new WebSocket(url.toString());
    } catch {
      scheduleReconnect();
      return;
    }
    socket.onopen = () => {
      attempt = 0;
    };
    socket.onmessage = (event) => {
      try {
        const msg = JSON.parse(String(event.data)) as {
          type?: string;
          payload?: {
            topic?: unknown;
            body?: { items?: unknown; updatedAt?: unknown; updatedByDeviceId?: unknown };
          };
        };
        if (msg.type === 'app-topic-push' && msg.payload?.topic === ZTERM_REMOTE_WINDOW_SHORTCUTS_PUSH_TOPIC) {
          const body = msg.payload.body;
          if (body && Array.isArray(body.items) && typeof body.updatedAt === 'number') {
            applyRemoteMacShortcutCatalog({
              items: body.items as never,
              updatedAt: body.updatedAt,
              ...(typeof body.updatedByDeviceId === 'string' ? { updatedByDeviceId: body.updatedByDeviceId } : {}),
            });
          }
        }
      } catch {
        // ignore non-json frames
      }
    };
    socket.onclose = () => {
      socket = null;
      scheduleReconnect();
    };
    socket.onerror = () => {
      // onclose handles reconnect
    };
  };

  connect();

  const onVisibilityOrFocus = () => {
    if (document.visibilityState === 'visible') {
      void pullAccountMacShortcutCatalog(relayAccount).catch(() => {});
    }
  };
  window.addEventListener('focus', onVisibilityOrFocus);
  document.addEventListener('visibilitychange', onVisibilityOrFocus);

  return () => {
    disposed = true;
    window.removeEventListener('focus', onVisibilityOrFocus);
    document.removeEventListener('visibilitychange', onVisibilityOrFocus);
    if (reconnectTimer !== null) {
      window.clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    if (socket) {
      socket.onclose = null;
      socket.close();
      socket = null;
    }
  };
}, [relayAccount?.accessToken, relayAccount?.relayBaseUrl, relayAccount?.wsDevicesUrl]);
const handleCreateWindow = () => {
    void window.ztermMac?.windowManager?.createWindow();
  };
const handleSaveDraft = (draft: EditableHost, editingHostId?: string, connectAfterSave?: boolean) => {
const normalized: EditableHost = {
      ...draft,
      name: draft.name.trim(),
      bridgeHost: draft.bridgeHost.trim(),
      bridgePort: Math.max(1, Math.floor(draft.bridgePort || bridgeSettings.targetPort || DEFAULT_BRIDGE_PORT)),
      sessionName: draft.sessionName.trim(),
      authToken: draft.authToken?.trim() || '',
      autoCommand: draft.autoCommand?.trim() || '',
      authType: draft.authType || 'password',
      password: draft.password || '',
      privateKey: draft.privateKey || '',
      tags: draft.tags || [],
      pinned: Boolean(draft.pinned),
    };
const saveAction = decideMacShellDraftSaveRoute(MAC_SHELL_DRAFT_SAVE_ROUTE_TABLE,
      {
        bridgeHost: normalized.bridgeHost,
        sessionName: normalized.sessionName,
        editingHostId,
        connectAfterSave: Boolean(connectAfterSave),
      },
    );
if ((saveAction === 'reject-missing-endpoint')) return;
rememberTarget(normalized);
if ((saveAction === 'update-host-and-open-connection' && editingHostId)) {
  updateHost(editingHostId, normalized);
  setWorkbench((current) => openConnectionInWorkbench(current, normalized, { persistedHostId: editingHostId }));
  return;
}
if ((saveAction === 'update-host-and-close-launcher' && editingHostId)) {
  updateHost(editingHostId, normalized);
  setWorkbench((current) => setLauncherOpen(current, false));
  return;
}
{
  const saved = addHost(normalized);
    if ((saveAction === 'create-host-and-open-connection')) {
    setWorkbench((current) => openConnectionInWorkbench(current, toEditableHost(saved), { persistedHostId: saved.id }));
    return;
  }
  setWorkbench((current) => setLauncherOpen(current, false));
}
};
const executeDetachPaneToFloating = (
  detachFloat: NonNullable<NonNullable<typeof window.ztermMac>['windowManager']>['detachPaneToFloatingWindow'],
  paneId: string,
  info: {
    tab: MacWorkbenchTab;
    aspectRatio: number;
    contentWidth: number;
    contentHeight: number;
    orientation: FloatingContentOrientation;
  },
  options?: { initialOrb?: boolean },
) => {
  const preparedTab = prepareTabForFloatingWindow(info.tab);
  const tempBase = createInitialWorkbenchState();
  const tempWithTab = setPaneContentTab(tempBase, tempBase.workspace.activePaneId, preparedTab);
  const tempAppTab = ensureAppTabs(tempWithTab).appTabs[0]!;
  const title = info.tab.title || 'ZTerm Float';
  const layout = serializeMacSessionTwoLayer({
    appTabs: [{ ...tempAppTab, title }],
    activeAppTabId: tempAppTab.id,
  });
  void detachFloat!({
    tab: preparedTab,
    title,
    aspectRatio: info.aspectRatio,
    chromeHeight: FLOATING_CHROME_HEIGHT,
    preferredContentWidth: Math.round(info.contentWidth),
    preferredContentHeight: Math.round(info.contentHeight),
    layout,
    ...(options?.initialOrb ? { initialOrb: true } : {}),
  }).then((res) => {
    res?.ok && setWorkbench((current) => detachFloatedTabFromWorkbench(current, paneId, info.tab.id));
  });
};
const handleDetachPaneToFloating = useCallback((
  paneId: string,
  info: {
    tab: MacWorkbenchTab;
    aspectRatio: number;
    contentWidth: number;
    contentHeight: number;
    orientation: FloatingContentOrientation;
  },
  options?: { initialOrb?: boolean },
) => {
  const detachFloat = window.ztermMac?.windowManager?.detachPaneToFloatingWindow;
  void (detachFloat && info.tab.kind !== 'empty'
    && executeDetachPaneToFloating(detachFloat, paneId, info, options));
}, []);
const handleFloatPane = useCallback((paneId: string, info: {
    tab: MacWorkbenchTab;
    aspectRatio: number;
    contentWidth: number;
    contentHeight: number;
    orientation: FloatingContentOrientation;
  }) => {
  handleDetachPaneToFloating(paneId, info, { initialOrb: false });
}, [handleDetachPaneToFloating]);
const handleOrbPane = useCallback((paneId: string, info: {
    tab: MacWorkbenchTab;
    aspectRatio: number;
    contentWidth: number;
    contentHeight: number;
    orientation: FloatingContentOrientation;
  }) => {
  handleDetachPaneToFloating(paneId, info, { initialOrb: true });
}, [handleDetachPaneToFloating]);
const handleDetachActiveTabToFloating = useCallback((initialOrb: boolean) => {
  const current = workbenchRef.current;
  const activePane = current.workspace.panes.find((p) => p.id === current.workspace.activePaneId)
    ?? current.workspace.panes[0];
  const activeTab = activePane?.tabs.find((t) => t.id === activePane.activeTabId)
    ?? activePane?.tabs[0];
  const canDetach = Boolean(activePane && activeTab && activeTab.kind !== 'empty');
  const rect = canDetach ? terminalStageRef.current?.getBoundingClientRect() : undefined;
  const resolved = canDetach
    ? (activeContentAspect ?? resolveFloatingContentAspect({
      domWidth: rect?.width,
      domHeight: rect?.height,
    }))
    : null;
  void (canDetach && resolved && handleDetachPaneToFloating(activePane!.id, {
    tab: activeTab!,
    aspectRatio: resolved.aspectRatio,
    contentWidth: resolved.contentWidth,
    contentHeight: resolved.contentHeight,
    orientation: resolved.orientation,
  }, { initialOrb }));
}, [activeContentAspect, handleDetachPaneToFloating]);
const handleCommitMultiPaneBatch = useCallback((
    items: readonly MacNewTabBatchItem[],
    preset: MacNewTabBatchPreset,
    containerIsPortrait: boolean,
  ) => {
    setWorkbench((current) => materializeMultiPaneBatchInWorkbench(current, items, {
      preset,
      containerIsPortrait,
    }));
  }, []);
const handleOpenCloudLayoutInCurrentTab = useCallback((cloudId: string) => {
const group = cloudLayouts.find((item) => item.id === cloudId);
if ((!group)) return;
{
  const profile = syncedGroupToMacLayoutProfile(group, hosts);
  const targetTab = profile.appTabs[0];
    if ((!targetTab)) return;
  setWorkbench((current) => {
        const { appTabs, activeAppTabId } = ensureAppTabs(current);
        const nextAppTabs = appTabs.map((t) => (
          t.id === activeAppTabId
            ? { ...t, title: group.name, workspace: targetTab.workspace, paneTreeRoot: targetTab.paneTreeRoot }
            : t
        ));
        return {
          ...current,
          appTabs: nextAppTabs,
          activeAppTabId,
          workspace: targetTab.workspace,
          paneTreeRoot: targetTab.paneTreeRoot,
          launcherOpen: false,
        };
      });
}
}, [cloudLayouts, hosts]);
const handleOpenHostSession = useCallback((host: Host, sessionName: string) => {
    const target = { ...toEditableHost(host), sessionName };
    rememberTarget(target);
    setWorkbench((current) => openConnectionInWorkbench(current, target, { persistedHostId: host.id, append: false }));
  }, [hosts]);
const shellLayout = resolveUiSurfaceLayout({
  platform: 'mac',
  surface: 'shell',
  presentation: windowDisplayState.floatingOrb && !windowDisplayState.floatingOrbOverlay
    ? 'floating-orb'
    : windowDisplayState.collapsed
      ? 'collapsed'
      : windowDisplayState.floating
        ? 'floating'
        : 'normal',
});
const handleQuickDropHubUpload = useCallback(async (targetDeviceId: string) => {
  const current = pendingQuickDrop;
  setPendingQuickDrop(null);
  if (!current || current.files.length === 0) return;
  setQuickDropBusy(true);
  const fileHubApi = typeof window !== 'undefined' ? (window.ztermMac?.fileHub as MacFileHubCliBridgeLike | undefined) : undefined;
  const fsApi = typeof window !== 'undefined' ? ((window.ztermMac?.fileSystem ?? window.ztermMac?.fs) as MacFsBridgeLike | undefined) : undefined;
  const hubConfig = createDefaultAccountFileHubConfig();
  const targets = formatFileHubTargetPayload(targetDeviceId);
  try {
    for (const [index, file] of current.files.entries()) {
      const filePath = (file as File & { path?: string }).path;
      flashQuickDropToast(`正在上传到中转站 (${index + 1}/${current.files.length})：${file.name}`, 8000);
      const res = await uploadHubFileWithFallback({
        fileHubApi,
        fsApi,
        runtimeRegistry,
        hosts,
        hubConfig,
        activeStorage: null,
        filePath: typeof filePath === 'string' && filePath.length > 0 ? filePath : undefined,
        browserFile: file,
        targets,
      });
      if (!res.ok) {
        flashQuickDropToast(`上传失败：${res.error ?? file.name}`, 4500);
        return;
      }
    }
    flashQuickDropToast(`已上传到中转站 (${current.files.length} 个文件)`, 3200);
  } catch (err) {
    flashQuickDropToast(`上传失败：${err instanceof Error ? err.message : String(err)}`, 4500);
  } finally {
    setQuickDropBusy(false);
  }
}, [flashQuickDropToast, hosts, pendingQuickDrop, runtimeRegistry]);
const handleQuickDropPanelAction = useCallback(async (action: 'open-remote' | 'paste-path-remote') => {
  const current = pendingQuickDrop;
  const outcome = decideExternalDropOutcome(Boolean(current?.executePanelAction), action);
  if (outcome === 'open-hub-target-picker' && current) {
    setPendingQuickDrop({ mode: 'hub-only', files: current.files });
    return;
  }
  setPendingQuickDrop(null);
  if (!current?.executePanelAction || outcome === 'cancel') return;
  setQuickDropBusy(true);
  try {
    flashQuickDropToast(
      outcome === 'upload-and-open-remote' ? '正在上传并请求远端打开…' : '正在上传并贴入远端路径…',
      6000,
    );
    await current.executePanelAction!(action);
    flashQuickDropToast(
      outcome === 'upload-and-open-remote' ? '已发送远端打开请求' : '已贴入远端文件路径',
      2800,
    );
  } catch (err) {
    flashQuickDropToast(`投递失败：${err instanceof Error ? err.message : String(err)}`, 4500);
  } finally {
    setQuickDropBusy(false);
  }
}, [flashQuickDropToast, pendingQuickDrop]);
const handleWindowExternalDragOver = useCallback((e: React.DragEvent<HTMLDivElement>) => {
  const types = Array.from(e.dataTransfer?.types ?? []).map((t) => t.toLowerCase());
  const isExternalFile = types.includes('files')
    && !types.includes(ZTERM_PANE_TAB_MIME.toLowerCase())
    && !types.includes(ZTERM_TRANSFER_ITEM_MIME.toLowerCase());
  if (!isExternalFile) return;
  e.preventDefault();
  e.dataTransfer.dropEffect = 'copy';
}, []);
const handleWindowExternalDrop = useCallback((e: React.DragEvent<HTMLDivElement>) => {
  const types = Array.from(e.dataTransfer?.types ?? []).map((t) => t.toLowerCase());
  const isExternalFile = types.includes('files')
    && !types.includes(ZTERM_PANE_TAB_MIME.toLowerCase())
    && !types.includes(ZTERM_TRANSFER_ITEM_MIME.toLowerCase());
  const files = isExternalFile ? Array.from(e.dataTransfer?.files ?? []).filter((f): f is File => Boolean(f)) : [];
  if (!isExternalFile || files.length === 0) return;
  e.preventDefault();
  setPendingQuickDrop({
    mode: 'hub-only',
    files,
  });
}, []);
if ((!isLoaded)) return <div className="mac-shell-loading">Loading workspace…</div>;
const activePaneForMenu = workbench.workspace.panes.find((p) => p.id === workbench.workspace.activePaneId)
  ?? workbench.workspace.panes[0];
const activeTabForMenu = activePaneForMenu?.tabs.find((t) => t.id === activePaneForMenu.activeTabId)
  ?? activePaneForMenu?.tabs[0];
const canDetachActiveTabForMenu = Boolean(activeTabForMenu && activeTabForMenu.kind !== 'empty');
const isFloatingWinForMenu = Boolean(windowDisplayState.floating);
return (
    <div
      className="mac-shell-root"
      data-window-id={windowId}
      data-display-collapsed={windowDisplayState.collapsed ? 'true' : 'false'}
      data-floating={windowDisplayState.floating ? 'true' : 'false'}
      data-floating-orb={windowDisplayState.floatingOrb ? 'true' : 'false'}
      data-highlighted={highlightFlashing ? 'true' : 'false'}
      onDragOver={handleWindowExternalDragOver}
      onDrop={handleWindowExternalDrop}
      style={highlightFlashing ? { outline: '3px solid #6366f1', outlineOffset: -3 } : undefined}
    >
      {shellLayout.showFloatingOrb ? (
        <div
          className="mac-floating-orb"
          data-testid="mac-floating-orb"
          title="拖拽边缘可移动悬浮球"
        >
          <button
            type="button"
            className="mac-floating-orb__btn"
            data-testid="mac-floating-orb-restore"
            aria-label="恢复悬浮窗"
            title={`点击展开回到 ${activeTab?.title || 'ZTerm'} 原位`}
            onClick={() => handleToggleFloatingOrb(false)}
          >
            <img
              className="mac-floating-orb__icon"
              src={ztermAppIcon}
              alt="ZTerm"
              draggable={false}
            />
          </button>
        </div>
      ) : null}
      {shellLayout.showCollapsedPill ? (
        <div
          data-testid="mac-display-collapsed-pill"
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
            width: '100%',
            height: '100%',
            padding: '0 10px',
            boxSizing: 'border-box',
            background: 'var(--shell-panelSurface, #0f172a)',
            color: 'var(--shell-panelText, #f8fafc)',
          }}
        >
          <button
            type="button"
            data-testid="mac-display-collapsed-expand"
            onClick={handleToggleWindowCollapse}
            style={{
              flex: 1,
              minWidth: 0,
              border: 'none',
              background: 'transparent',
              color: 'inherit',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 6,
              cursor: 'pointer',
              fontSize: 12,
              fontWeight: 600,
              padding: 0,
            }}
          >
            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {windowDisplayState.displayLabel || '当前屏幕'}
            </span>
            <span style={{ color: '#38bdf8', flexShrink: 0 }}>展开</span>
          </button>
          <button
            type="button"
            className="mac-secondary-button"
            data-testid="mac-display-collapsed-fullscreen"
            onClick={() => handleSetWindowFullScreen(true)}
            style={{ minHeight: 24, fontSize: 11, padding: '2px 6px', flexShrink: 0 }}
          >
            全屏
          </button>
        </div>
      ) : null}
      <header
        className="mac-shell-header mac-tab-strip"
        data-split-visible={splitVisible ? 'true' : 'false'}
        style={!shellLayout.showTopShellHeader ? { display: 'none' } : undefined}
      >
        <div className="mac-topbar-zone mac-topbar-zone--tabs">
          <div
            data-testid="mac-app-tab-bar"
            onDragOver={(e) => {
                            if ((e.dataTransfer.types.includes('application/x-zterm-pane-tab'))) {
              e.preventDefault();
              e.dataTransfer.dropEffect = 'move';
              if ((!tabBarDragOver)) { setTabBarDragOver(true); }
              }
            }}
            onDragLeave={() => setTabBarDragOver(false)}
            onDrop={(e) => {
setTabBarDragOver(false);
const raw = e.dataTransfer.getData('application/x-zterm-pane-tab');
if ((!raw)) return;
e.preventDefault();
try {
                const payload = JSON.parse(raw) as { sourcePaneId?: string; sourceTabId?: string };
                                if ((payload.sourcePaneId && payload.sourceTabId)) setWorkbench((current) => promoteTabToAppTab(current, payload.sourcePaneId!, payload.sourceTabId!));
              } catch {
              }
}}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 3,
              flex: 1,
              minWidth: 0,
              overflowX: 'auto',
              scrollbarWidth: 'none',
              borderRadius: 6,
              padding: tabBarDragOver ? '2px 4px' : 0,
              background: tabBarDragOver ? PANE_DOCK_CONFIG.previewBackground : 'transparent',
              outline: tabBarDragOver ? PANE_DOCK_CONFIG.previewBorder : 'none',
              transition: PANE_DOCK_CONFIG.previewTransition,
            }}
          >
            {appTabView.appTabs.map((appTab) => {
              const isActive = appTab.id === appTabView.activeAppTabId;
              return (
                <div
                  key={appTab.id}
                  ref={isActive ? activeWindow : undefined}
                  className="mac-window-card"
                  data-testid={`mac-app-tab-${appTab.id}`}
                  data-active={isActive ? 'true' : 'false'}
                  data-mac-floating-switcher-trigger={windowDisplayState.floating && !windowDisplayState.collapsed && isActive ? 'true' : undefined}
                  onClick={() => (
                    windowDisplayState.floating && !windowDisplayState.collapsed && isActive
                      ? setFloatingSwitcherOpen((prev) => !prev)
                      : switchWindow(appTab.id)
                  )}
                  onDoubleClick={(e) => {
                    e.stopPropagation();
                    setRenamingAppTabId(appTab.id);
                    setRenamingAppTabTitle(appTab.title);
                  }}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    setAppTabMenu({ appTabId: appTab.id, left: e.clientX, top: e.clientY });
                  }}
                >
                  {renamingAppTabId === appTab.id ? (
                    <input
                      type="text"
                      autoFocus
                      data-testid={`mac-app-tab-rename-input-${appTab.id}`}
                      value={renamingAppTabTitle}
                      onClick={(e) => e.stopPropagation()}
                      onChange={(e) => setRenamingAppTabTitle(e.target.value)}
                      onBlur={() => {
                        const next = renamingAppTabTitle.trim();
                        setRenamingAppTabId(null);
                        if ((next)) { setWorkbench((current) => renameAppTab(current, appTab.id, next)); }
                      }}
                      onKeyDown={(e) => {
                                                if ((e.key === 'Enter' || e.key === 'Escape')) {
                        e.preventDefault();
                        const next = e.key === 'Enter' ? renamingAppTabTitle.trim() : '';
                        setRenamingAppTabId(null);
                        if ((next)) { setWorkbench((current) => renameAppTab(current, appTab.id, next)); }
                        }
                      }}
                      style={{
                        width: Math.max(72, renamingAppTabTitle.length * 8 + 14),
                        background: 'var(--shell-panelSurface)',
                        color: 'var(--shell-panelText)',
                        border: '1px solid currentColor',
                        borderRadius: 4,
                        padding: '1px 5px',
                        fontSize: 11,
                        outline: 'none',
                      }}
                    />
                  ) : (
                    <button type="button" title={appTab.title} aria-pressed={isActive}>{appTab.title}</button>
                  )}
                  {appTabView.appTabs.length > 1 ? (
                    <button
                      type="button"
                      aria-label={`Close ${appTab.title}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        setWorkbench((current) => closeAppTab(current, appTab.id));
                      }}
                      style={{
                        background: 'transparent',
                        border: 'none',
                        color: 'var(--shell-panelMuted)',
                        cursor: 'pointer',
                        padding: '0 2px',
                        fontSize: 11,
                        lineHeight: 1,
                      }}
                    >
                      ×
                    </button>
                  ) : null}
                </div>
              );
            })}
            <button
              className="mac-secondary-button"
              type="button"
              data-testid="mac-app-tab-add"
              aria-label="新建标签页"
              title="新建标签页 (Cmd+T)，右键可新建独立窗口"
              style={{ flexShrink: 0 }}
              onClick={() => setWorkbench((current) => appendEmptyAppTab(current))}
              onContextMenu={(e) => {
                e.preventDefault();
                setAppTabMenu(null);
                setAddTabMenu({ left: e.clientX, top: e.clientY });
              }}
            >
              +
            </button>
          </div>
        </div>

        <span className="mac-topbar-divider" aria-hidden="true" />

        <div className="mac-topbar-zone mac-topbar-zone--servers" data-testid="mac-topbar-server-pills">
          <button
            ref={serverDrawerBtnRef}
            className="mac-secondary-button"
            type="button"
            data-testid="mac-server-drawer-toggle"
            aria-expanded={serverDrawerOpen}
            title="展开或收起服务器目录与网络策略抽屉"
            onClick={() => {
              setSettingsMenuOpen(false);
              setLayoutMenuOpen(false);
              const rect = serverDrawerBtnRef.current?.getBoundingClientRect();
              if (rect && typeof window !== 'undefined') {
                setServerDrawerAnchor({
                  top: Math.max(40, Math.round(rect.bottom + 6)),
                  right: Math.max(8, Math.round(window.innerWidth - rect.right)),
                });
              }
              setServerDrawerOpen((v) => !v);
            }}
          >
            <span className="mac-action-label">主机</span>
            <MinimalIcon name="chevron-down" size={12} />
          </button>
        </div>

        <span className="mac-topbar-divider" aria-hidden="true" />

        <div className="mac-topbar-zone mac-topbar-zone--tools">
          <button
            className="mac-secondary-button"
            type="button"
            data-testid="mac-files-button"
            aria-label="文件浏览"
            title="远端文件浏览"
            onClick={() => {
              setSettingsMenuOpen(false);
              setLayoutMenuOpen(false);
                        openFiles();
            }}
          >
            <MinimalIcon name="folder" /><span className="mac-action-label">文件</span>
          </button>
          <button
            className="mac-secondary-button"
            type="button"
            data-testid="mac-file-hub-button"
            onClick={() => {
              setLayoutMenuOpen(false);
              if (transferHubOpen) setTransferHubOpen(false); else openTransferHubTab('file');
            }}
            aria-label="中转站"
            title="全局中转站 · 文字 · 图片 · 文件 (可拖拽到任意面板)"
          >
            <span className="mac-action-label">中转站</span>
          </button>
          <button
            ref={layoutMenuBtnRef}
            className="mac-secondary-button"
            type="button"
            data-testid="mac-window-layout-menu-toggle"
            aria-expanded={layoutMenuOpen}
            title="窗口置顶、浮窗、分屏贴靠与全屏布局"
            onClick={() => {
              setSettingsMenuOpen(false);
              setServerDrawerOpen(false);
              const rect = layoutMenuBtnRef.current?.getBoundingClientRect();
              if (rect && typeof window !== 'undefined') {
                setLayoutMenuAnchor({
                  top: Math.max(40, Math.round(rect.bottom + 6)),
                  right: Math.max(8, Math.round(window.innerWidth - rect.right)),
                });
              }
              setLayoutMenuOpen((v) => !v);
            }}
          >
            <MinimalIcon name="layout-quad" size={13} />
            <span className="mac-action-label">布局</span>
            <MinimalIcon name="chevron-down" size={12} />
          </button>
          <button
            className="mac-secondary-button"
            type="button"
            data-testid="mac-settings-button"
            title="项目设置、默认配置与布局 Profile"
            aria-label="布局与设置"
            aria-expanded={settingsMenuOpen}
            onClick={() => {
              setFileBrowserOpen(false);
              setServerDrawerOpen(false);
              setLayoutMenuOpen(false);
              setSettingsMenuOpen((v) => !v);
            }}
          >
            <MinimalIcon name="settings" /><span className="mac-action-label">设置</span>
          </button>
        </div>
      </header>
      {layoutMenuOpen && !windowDisplayState.collapsed ? (
        <div
          ref={layoutMenuRef}
          className="mac-topbar-popover"
          data-testid="mac-window-layout-menu"
          role="menu"
          style={{ top: layoutMenuAnchor.top, right: layoutMenuAnchor.right, width: 228 }}
        >
          <div style={{ fontSize: 11, color: 'var(--shell-panelMuted)', padding: '0 4px' }}>窗口形态</div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 5 }}>
            <button
              className={windowDisplayState.alwaysOnTop ? 'mac-primary-button' : 'mac-secondary-button'}
              type="button"
              data-testid="mac-window-pin-button"
              aria-pressed={Boolean(windowDisplayState.alwaysOnTop)}
              style={{ minHeight: 28, fontSize: 11 }}
              onClick={() => { handleToggleFloatingPinOnTop(); setLayoutMenuOpen(false); }}
            >
              {windowDisplayState.alwaysOnTop ? '已钉最前' : '钉最前'}
            </button>
            <button
              className="mac-secondary-button"
              type="button"
              data-testid="mac-window-float-button"
              disabled={!isFloatingWinForMenu && !canDetachActiveTabForMenu}
              title={isFloatingWinForMenu ? '解除浮窗并恢复常规窗口' : '将当前标签/面板移出为独立浮窗，主窗口保持不变'}
              aria-pressed={isFloatingWinForMenu}
              style={{ minHeight: 28, fontSize: 11 }}
              onClick={() => { void (isFloatingWinForMenu ? handleToggleWindowFloating(false) : handleDetachActiveTabToFloating(false)); setLayoutMenuOpen(false); }}
            >
              {isFloatingWinForMenu ? '解浮' : '浮窗'}
            </button>
            <button
              className="mac-secondary-button"
              type="button"
              data-testid="mac-window-orb-button"
              disabled={!isFloatingWinForMenu && !canDetachActiveTabForMenu}
              title={isFloatingWinForMenu ? '将当前浮窗缩成悬浮球' : '将当前标签/面板缩成独立悬浮球，主窗口保持不变'}
              style={{ minHeight: 28, fontSize: 11 }}
              onClick={() => { void (isFloatingWinForMenu ? handleToggleFloatingOrb(true) : handleDetachActiveTabToFloating(true)); setLayoutMenuOpen(false); }}
            >
              缩球
            </button>
            <button
              className="mac-secondary-button"
              type="button"
              data-testid="mac-window-collapse-button"
              style={{ minHeight: 28, fontSize: 11 }}
              onClick={() => { handleToggleWindowCollapse(); setLayoutMenuOpen(false); }}
            >
              收起
            </button>
          </div>
          <div style={{ fontSize: 11, color: 'var(--shell-panelMuted)', padding: '4px 4px 0' }}>屏幕位置与尺寸</div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 5 }}>
            <button
              className="mac-secondary-button"
              type="button"
              data-testid="mac-window-snap-half-left-button"
              style={{ minHeight: 28, fontSize: 11 }}
              onClick={() => { handleSnapWindowHalf('left'); setLayoutMenuOpen(false); }}
            >
              左半屏
            </button>
            <button
              className="mac-secondary-button"
              type="button"
              data-testid="mac-window-snap-half-right-button"
              style={{ minHeight: 28, fontSize: 11 }}
              onClick={() => { handleSnapWindowHalf('right'); setLayoutMenuOpen(false); }}
            >
              右半屏
            </button>
            <button
              className="mac-secondary-button"
              type="button"
              data-testid="mac-window-auto-fit-button"
              style={{ minHeight: 28, fontSize: 11 }}
              onClick={() => { handleAutoFitWindowToTargets(); setLayoutMenuOpen(false); }}
            >
              自适应
            </button>
            <button
              className="mac-secondary-button"
              type="button"
              data-testid="mac-window-fit-display-button"
              style={{ minHeight: 28, fontSize: 11 }}
              onClick={() => { handleFitWindowToDisplay(); setLayoutMenuOpen(false); }}
            >
              铺满
            </button>
          </div>
          <button
            className="mac-secondary-button"
            type="button"
            data-testid="mac-window-fullscreen-button"
            style={{ minHeight: 28, fontSize: 11, width: '100%' }}
            onClick={() => { handleSetWindowFullScreen(); setLayoutMenuOpen(false); }}
          >
            {windowDisplayState.fullScreen ? '退出全屏' : '全屏'}
          </button>
        </div>
      ) : null}
      <div
        data-testid="mac-server-drawer-overlay"
        style={{
          position: 'fixed',
          top: serverDrawerAnchor.top,
          right: serverDrawerAnchor.right,
          left: 'auto',
          zIndex: 1320,
          maxHeight: 'calc(100vh - 54px)',
          display: serverDrawerOpen && !windowDisplayState.collapsed ? 'flex' : 'none',
          borderRadius: 10,
        }}
      >
        <MacServerDirectoryRail
          projection={serverDirectoryProjection}
          localSelfIdentity={localSelfIdentity}
          onOpenSession={(srvId, sessName, append) => {
            handleOpenServerDirectorySession(srvId, sessName, append);
            setServerDrawerOpen(false);
          }}
          onRefreshServer={handleRefreshServerDirectoryServer}
          onOpenConnectionLauncher={() => {
            setServerDrawerOpen(false);
            openLauncher();
          }}
          onSelectServer={setSelectedServerId}
          onLaunchTui={(srvId) => {
            handleLaunchTui(srvId);
            setServerDrawerOpen(false);
          }}
          onLaunchStream={(srvId) => {
            handleLaunchStream(srvId);
            setServerDrawerOpen(false);
          }}
          onTogglePinServer={handleTogglePinServer}
          onRenameServer={handleRenameServer}
        />
      </div>
      <main className="mac-workspace-main" style={!shellLayout.showMainStage ? { display: 'none' } : undefined}>
        <section className="mac-terminal-stage" ref={terminalStageRef}>
          <MacPaneWorkbench
            workbench={workbench}
            setWorkbench={setWorkbench}
            hosts={hosts}
            preferredHost={(() => {
const onlineServer = serverDirectoryProjection.servers.find(
                (s) => s.id === serverDirectoryProjection.selectedServerId,
              ) ?? serverDirectoryProjection.servers.find((s) => s.sessions.length > 0)
                ?? serverDirectoryProjection.servers[0];
if ((!onlineServer)) return hosts[0] ?? null; return hosts.find((h) => h.id === onlineServer.id || h.bridgeHost === parseEndpointHost(onlineServer.endpointLabel)) ?? hosts[0] ?? null;
})()}
            platform={platform}
            splitVisible={splitVisible}
            runtimeRegistry={runtimeRegistry}
            bridgeSettings={bridgeSettings}
            pausedTabIds={pausedTabIds}
            onResumePausedTab={handleResumePausedTab}
            onBindPaneHost={handleBindPaneHost}
            onSplitAndBindPaneHost={handleSplitAndBindPaneHost}
            onOpenFiles={openFiles}
            onOpenTransferHub={() => setTransferHubOpen(true)}
            globalNetworkPriority={globalNetworkPriority}
            onGlobalNetworkPriorityChange={handleGlobalNetworkPriorityChange}
            onRegisterPaneDelivery={handleRegisterPaneDelivery}
            onRequestExternalDrop={handleRequestExternalDrop}
            onOpenConnectionLauncher={openLauncher}
            onToggleConnectionHub={() => setConnectionHubOpen((prev) => !prev)}
            connectionHubOpen={connectionHubOpen}
            windowFullScreen={windowDisplayState.fullScreen}
            onSetWindowFullScreen={handleSetWindowFullScreen}
            onFloatPane={handleFloatPane}
            onOrbPane={!windowDisplayState.floating ? handleOrbPane : undefined}
            isFloatingWindow={Boolean(windowDisplayState.floating && !windowDisplayState.collapsed)}
            floatingPinnedOnTop={Boolean(windowDisplayState.alwaysOnTop)}
            floatingAspectLabel={activeContentAspect?.label ?? null}
            floatingSwitcherOpen={Boolean(windowDisplayState.floating && !windowDisplayState.collapsed && floatingSwitcherOpen)}
            onToggleFloatingSwitcherMenu={windowDisplayState.floating && !windowDisplayState.collapsed ? setFloatingSwitcherOpen : undefined}
            onToggleFloatingPinOnTop={handleToggleFloatingPinOnTop}
            onMinimizeFloatingToOrb={windowDisplayState.floating ? () => handleToggleFloatingOrb(true) : undefined}
            onExitFloating={() => handleToggleWindowFloating(false)}
            onPaneContentAspectChange={handlePaneContentAspectChange}
            serverDirectoryServers={serverDirectoryProjection.servers}
            localSelfIdentity={localSelfIdentity}
            cloudLayouts={cloudLayouts}
            hostSharedGroups={hostSharedGroups}
            layoutProfiles={layoutProfiles}
            relayUsername={relayAccount?.username ?? null}
            layoutSyncBusy={layoutSyncBusy}
            onRefreshCloudLayouts={() => { void handleRefreshCloudLayouts(); }}
            onRefreshHostSharedGroups={() => probeAllHostSharedGroups(true)}
            onOpenCloudLayout={handleOpenCloudLayoutInCurrentTab}
            onOpenLocalProfile={handleRestoreLayoutProfile}
            onOpenRelayLogin={() => setRelayLoginOpen(true)}
            onOpenNewTab={() => setWorkbench((current) => appendEmptyAppTab(current))}
            onOpenNewWindow={handleCreateIndependentWindow}
            onOpenHostInNewWindow={handleOpenHostInNewWindow}
            onOpenHostInFloatingWindow={handleOpenHostInFloatingWindow}
            onLaunchTargetInFloatingWindow={handleLaunchTargetInFloatingWindow}
            onOpenHostSession={handleOpenHostSession}
            onCommitMultiPaneBatch={handleCommitMultiPaneBatch}
          />
        </section>
      </main>
      <MacSettingsMenu
        open={settingsMenuOpen}
        onClose={() => setSettingsMenuOpen(false)}
        profiles={layoutProfiles}
        hosts={hosts}
        preferences={appPreferences}
        relayUsername={relayAccount?.username ?? null}
        cloudLayouts={cloudLayouts}
        syncBusy={layoutSyncBusy}
        syncMessage={layoutSyncMessage}
        pendingSyncConflict={pendingLayoutConflict}
        onSaveProfile={handleSaveLayoutProfile}
        onRenameProfile={handleRenameLayoutProfile}
        onChangeProfilePresentation={handleChangeProfilePresentation}
        onSharedWorkspace={handleSharedWorkspace}
        sharedWorkspaceStatus={sharedWorkspaceStatus}
        restoringSharedWorkspace={restoringSharedWorkspace}
        onRestoreProfile={handleRestoreLayoutProfile}
        onRefreshCloudLayouts={() => { void handleRefreshCloudLayouts(); }}
        onUploadProfile={(profileId) => { void handleUploadProfile(profileId); }}
        onDownloadCloudLayout={(cloudId) => { void handleDownloadCloudLayout(cloudId); }}
        onRenameCloudLayout={(cloudId, nextName) => { void handleRenameCloudLayout(cloudId, nextName); }}
        onDeleteCloudLayout={(cloudId) => { void handleDeleteCloudLayout(cloudId); }}
        onSetDefaultProfile={(profileId) => {
          const next = setDefaultMacLayoutProfile(layoutProfiles, profileId);
          setLayoutProfiles(next);
          saveMacLayoutProfiles(next);
          handleUpdatePreferences({ ...appPreferences, defaultProfileId: profileId });
        }}
        onDeleteProfile={(profileId) => {
          const next = deleteMacLayoutProfile(layoutProfiles, profileId);
          setLayoutProfiles(next);
          saveMacLayoutProfiles(next);
        }}
        onUpdatePreferences={handleUpdatePreferences}
        onOpenRelayLogin={() => setRelayLoginOpen(true)}
        onOpenFiles={openFiles}
        onNewWindow={handleCreateWindow}
        onOpenConnectionLauncher={openLauncher}
        terminalThemeId={bridgeSettings.terminalThemeId}
        onChangeTerminalThemeId={(nextThemeId) => {
          setBridgeSettings((current) => ({ ...current, terminalThemeId: nextThemeId }));
        }}
      >
        <button
          className="mac-secondary-button mac-toolbar-tooltip-btn"
          type="button"
          data-testid="mac-save-layout-button"
          data-tooltip="保存当前窗口全部机器的串流组合与终端布局"
          title="保存当前窗口全部机器的串流组合与终端布局"
          onClick={() => {
            const store = workspaceStoreRef.current;
                        if ((store)) {
            const previousRecord = store.load(windowId);
            store.save(createWorkspaceRecordFromWorkbenchState(workbench, { windowId, hosts, previousRecord }));
            }
            const defaultProfile = resolveDefaultMacLayoutProfile(layoutProfiles, appPreferences);
            handleSaveLayoutProfile(defaultProfile?.name || '默认布局');
          }}
        >
          {layoutSavedToast ? '✓ 已保存' : '保存工作区'}
        </button>
        {(() => {
          const otaView = projectOtaButtonView(macOtaMemory, macOtaProgressLabel);
          return (
            <button
              className="mac-secondary-button"
              type="button"
              data-testid="mac-check-update-button"
              disabled={otaView.disabled}
              onClick={() => {
                const otaActionHandlers: Partial<Record<string, () => void>> = {
                  check: () => { void runMacUpdateCheck(true); },
                  downloadAndInstall: () => (!macOtaMemory.packageUrl) ? undefined : (() => {
const updater = (window.ztermMac as {
                      appUpdate?: {
                        installUpdate: (url: string) => Promise<{ ok: boolean; error?: string }>;
                        onProgress?: (listener: (p: MacOtaProgressSample) => void) => () => void;
                      };
                    } | undefined)?.appUpdate;
if ((!updater)) return;
{
  const startRes = applyAppUpdateOtaEvent(macOtaMemory, { type: 'DOWNLOAD_START' }, { nowMs: Date.now() });
    if ((startRes.refusedReason)) return;
  {
    setMacOtaMemory(startRes.memory);
    setMacOtaProgressLabel('连接下载…');
    const offProgress = updater.onProgress?.((p) => (p.phase !== 'downloading'
                            && p.phase !== 'extracting'
                            && p.phase !== 'installing'
                            && p.phase !== 'restarting') ? undefined : (() => {
    const projection = decideMacShellOtaProgress(MAC_SHELL_OTA_PROGRESS_TABLE,
                            {
                              phase: p.phase,
                              percent: p.percent,
                              receivedBytes: p.receivedBytes,
                            },
                          );
    const nowMs = Date.now();
    setMacOtaProgressLabel(projection.label);
        if ((projection.fsmEventKind === 'DOWNLOAD_PROGRESS' && projection.percent !== null)) setMacOtaMemory((prev) =>
      applyAppUpdateOtaEvent(
        prev,
        { type: 'DOWNLOAD_PROGRESS', percent: projection.percent! },
        { nowMs },
      ).memory,
    ); else if ((projection.fsmEventKind === 'DOWNLOAD_COMPLETE'
                               || projection.fsmEventKind === 'EXTRACT_COMPLETE'
                               || projection.fsmEventKind === 'INSTALL_COMPLETE')) {
    const kind = projection.fsmEventKind;
    setMacOtaMemory((prev) =>
      applyAppUpdateOtaEvent(prev, { type: kind }, { nowMs }).memory,
    );
    }
    })());
    void updater.installUpdate(macOtaMemory.packageUrl).then((res) => {
                          offProgress?.();
                                                    if ((!res.ok)) setMacOtaMemory((prev) => applyAppUpdateOtaEvent(prev, { type: 'FAIL', message: res.error || '更新失败' }, { nowMs: Date.now() }).memory);
                        }).catch((err: unknown) => {
                          offProgress?.();
                          const msg = err instanceof Error ? err.message : String(err);
                          setMacOtaMemory((prev) => applyAppUpdateOtaEvent(prev, { type: 'FAIL', message: msg }, { nowMs: Date.now() }).memory);
                        });
  }
}
})(),
                };
                if ((otaView.action)) { otaActionHandlers[otaView.action]?.(); }
              }}
              title={otaView.tooltip}
              style={otaView.tone === 'info' && otaView.action === 'downloadAndInstall' ? { borderColor: 'currentColor' } : undefined}
            >
              {otaView.label}
            </button>
          );
        })()}
      </MacSettingsMenu>
      <MacLocalConnectionHubPopover
        open={connectionHubOpen}
        currentWindowId={windowId}
        currentDisplayId={windowDisplayState.displayId}
        displays={localDisplays}
        instances={windowInstances}
        profiles={layoutProfiles}
        hosts={hosts}
        relayUsername={relayAccount?.username ?? null}
        cloudLayouts={cloudLayouts}
        syncBusy={layoutSyncBusy}
        syncMessage={layoutSyncMessage}
        pendingSyncConflict={pendingLayoutConflict}
        onClose={() => setConnectionHubOpen(false)}
        onRefresh={() => {
          void refreshLocalDisplays();
        }}
        onHighlightWindow={(targetWindowId) => {
          void window.ztermMac?.windowManager?.highlightWindow?.(targetWindowId).then((res) => {
            if ((res?.ok && Array.isArray(res.instances))) { setWindowInstances(res.instances); }
          });
        }}
        onApplyWindowLayoutPreset={(targetWindowId, preset) => {
          void window.ztermMac?.windowManager?.applyLayoutPreset?.(targetWindowId, preset).then((res) => {
            if ((res?.ok && Array.isArray(res.instances))) { setWindowInstances(res.instances); }
          });
        }}
        onCreateWindowOnDisplay={(displayId, layoutPreset) => {
          void window.ztermMac?.windowManager?.createWindowOnDisplay?.(displayId, layoutPreset).then((res) => {
            if ((res?.ok && Array.isArray(res.displays))) { setLocalDisplays(res.displays); }
            void refreshLocalDisplays();
          });
        }}
        onCloseProjectedDisplay={(displayId) => {
          void window.ztermMac?.windowManager?.closeProjectedDisplay?.(displayId).then((res) => {
            if ((res?.ok && Array.isArray(res.displays))) { setLocalDisplays(res.displays); }
            void refreshLocalDisplays();
          });
        }}
        onOpenConnectionLauncher={openLauncher}
        onSaveProfile={handleSaveLayoutProfile}
        onRestoreProfile={handleRestoreLayoutProfile}
        onDeleteProfile={(profileId) => {
          const next = deleteMacLayoutProfile(layoutProfiles, profileId);
          setLayoutProfiles(next);
          saveMacLayoutProfiles(next);
        }}
        onRefreshCloudLayouts={() => { void handleRefreshCloudLayouts(); }}
        onUploadProfile={(profileId) => { void handleUploadProfile(profileId); }}
        onDownloadCloudLayout={(cloudId) => { void handleDownloadCloudLayout(cloudId); }}
        onDeleteCloudLayout={(cloudId) => { void handleDeleteCloudLayout(cloudId); }}
        onOpenRelayLogin={() => setRelayLoginOpen(true)}
      />
      <MacStartupRestoreModal
        items={startupRestoreItems}
        onConfirm={handleConfirmStartupRestore}
        onLayoutOnly={() => {
          setPausedTabIds(new Set(startupRestoreItems.map((i) => i.tabId)));
          setStartupRestoreItems([]);
        }}
      />
      <ConnectionLauncher
        open={workbench.launcherOpen}
        hosts={hosts}
        bridgeSettings={bridgeSettings}
        onClose={() => setWorkbench((current) => setLauncherOpen(current, false))}
        onOpenHost={handleOpenHost}
        onOpenLocalTmuxSession={handleOpenLocalTmuxSession}
        onSaveDraft={handleSaveDraft}
      />
      {(() => {
const activeRuntime = activeRuntimeKey ? runtimeRegistry.getRuntime(activeRuntimeKey) : null;
const storageHost = resolveMacStorageHost(hosts, null, null);
const hubRoot = resolveMacHubRootPath(storageHost, null, null);
const hubShareDir = `${hubRoot.replace(/\/+$/, '')}/${FILE_HUB_SHARE_DIR_NAME}`;
const selectedHost = (fileBrowserHostId ? hosts.find((h) => h.id === fileBrowserHostId) : null) ?? null;
const browserRuntime = selectedHost && fileBrowserOpen
  ? runtimeRegistry.ensureRuntime(
      {
        kind: 'remote',
        runtimeKey: `file-browser:${selectedHost.id}` as typeof activeRuntimeKey & string,
        target: selectedHost,
        connectionPlane: 'control-only',
      },
      { connect: true },
    )
  : activeRuntime;
const effectiveTarget = selectedHost ?? activeTarget;
if ((fileBrowserOpen && browserRuntime)) return (
            <FileTransferSheet
              open
              remoteCwd={fileBrowserCwd}
              httpBaseUrl={formatDirectDaemonHttpOrigin(effectiveTarget?.bridgeHost, effectiveTarget?.bridgePort)}
              httpToken={effectiveTarget?.authToken?.trim() || bridgeSettings.targetAuthToken?.trim() || undefined}
              hosts={hosts}
              activeHostId={selectedHost?.id ?? null}
              hubShareDir={hubShareDir}
              onSelectHost={(hostId) => {
                setFileBrowserCwd('');
                setFileBrowserHostId(hostId);
              }}
              onNavigateHubDir={() => {
                setFileBrowserCwd(hubShareDir);
                if (storageHost) setFileBrowserHostId(storageHost.id);
              }}
              onClose={() => {
                setFileBrowserOpen(false);
                setFileBrowserCwd('');
              }}
              sendJson={(msg) => browserRuntime.sendRawJson(msg)}
              onFileTransferMessage={(handler) => browserRuntime.onServerMessage?.((msg) => handler(msg)) ?? browserRuntime.onFileTransferMessage(handler)}
            />
          );
return (
          <MacFileBrowserPanel
            open={fileBrowserOpen}
            onClose={() => setFileBrowserOpen(false)}
          />
        );
})()}
      <QuickDropActionPopover
        open={Boolean(pendingQuickDrop)}
        mode={pendingQuickDrop?.mode ?? 'hub-only'}
        targetTitle={pendingQuickDrop?.targetTitle}
        files={pendingQuickDrop?.files ?? []}
        hosts={hosts}
        busy={quickDropBusy}
        onChooseAction={(action) => { void handleQuickDropPanelAction(action); }}
        onSendToHub={(targetId) => { void handleQuickDropHubUpload(targetId); }}
        onCancel={() => setPendingQuickDrop(null)}
      />
      {quickDropToast ? (
        <div
          data-testid="mac-quick-drop-toast"
          style={{
            position: 'fixed',
            bottom: 18,
            right: 18,
            zIndex: 1600,
            padding: '8px 14px',
            borderRadius: 10,
            border: '1px solid var(--design-outline-strong, color-mix(in srgb, var(--shell-panelMuted) 40%, transparent))',
            background: 'var(--design-surface-raised, var(--shell-panelSurface))',
            color: 'var(--design-text, var(--shell-panelText))',
            fontSize: 12,
          }}
        >
          {quickDropToast}
        </div>
      ) : null}
      <UnifiedTransferHubDrawer
        open={transferHubOpen}
        requestedTab={transferHubRequestedTab}
        hosts={hosts}
        runtimeRegistry={runtimeRegistry}
        hasActiveTarget={Boolean(deliveryRevision >= 0 && (getActivePaneDelivery() || activeRuntimeKey))}
        activeTargetTitle={deliveryRevision >= 0 ? getActivePaneDelivery()?.targetTitle : undefined}
        onOpenSettings={() => {
          setTransferHubOpen(false);
          setSettingsMenuOpen(true);
        }}
        onClose={() => setTransferHubOpen(false)}
        onDeliverText={(text) => {
const handler = getActivePaneDelivery();
if ((handler)) {
  handler.deliverText(text);
  return true;
}
if ((activeRuntimeKey)) {
  runtimeRegistry.sendInput(activeRuntimeKey, text);
  return true;
}
return false;
}}
        onDeliverImage={(pngBase64) => {
const handler = getActivePaneDelivery();
if ((!handler)) return false;
if ((handler.canDeliverImage === false)) return false;
handler.deliverImage(pngBase64);
return true;
}}
        onDeliverFile={(item) => {
const handler = getActivePaneDelivery();
if ((!handler)) return false;
void (async () => {
  const fileHubApi = typeof window !== 'undefined' ? window.ztermMac?.fileHub : undefined;
  const fetched = fileHubApi?.fetchForDelivery
    ? await fileHubApi.fetchForDelivery({ itemId: item.itemId, fileName: item.fileName }).catch(() => null)
    : null;
  const remoteBytes = (!fetched?.ok || !fetched.bytesBase64)
    ? await (() => {
        const storageHost = resolveMacStorageHost(hosts, item.storageDeviceId ?? null, null);
        return (!storageHost) ? Promise.resolve(null) : downloadRemoteHubFileBytes(
          runtimeRegistry,
          storageHost,
          resolveMacHubRootPath(storageHost, null, null),
          item,
        );
      })()
    : null;
  const bytesBase64 = (fetched?.ok && fetched.bytesBase64) ? fetched.bytesBase64 : remoteBytes?.bytesBase64;
  await handler.deliverFile({
    itemId: item.itemId,
    fileName: fetched?.fileName || item.fileName,
    ...(fetched?.mimeType ? { mimeType: fetched.mimeType } : {}),
    ...(bytesBase64 ? { bytesBase64 } : {}),
  });
})();
return true;
}}
      />
      <MacRelayLoginModal
        open={relayLoginOpen}
        account={relayAccount}
        onClose={() => setRelayLoginOpen(false)}
        onLogin={async (input) => {
          const next = await loginMacRelayAccount(input);
          setRelayAccount(next);
          syncRelayHosts(next);
          void pullAccountMacShortcutCatalog(next).catch(() => {});
        }}
        onRefresh={async () => (!relayAccount) ? undefined : (async () => {
const next = await refreshMacRelayAccount(relayAccount);
setRelayAccount(next);
syncRelayHosts(next);
void pullAccountMacShortcutCatalog(next).catch(() => {});
})()}
        onLogout={() => {
          writeMacRelayAccount(null);
          setRelayAccount(null);
        }}
      />
      {shellNotice ? (
        <div
          data-testid="mac-shell-notice"
          role="status"
          style={{
            position: 'fixed',
            top: 44,
            left: '50%',
            transform: 'translateX(-50%)',
            zIndex: 1700,
            background: 'var(--design-surface-raised, var(--shell-panelSurface))',
            color: 'var(--design-text, var(--shell-panelText))',
            border: '1px solid var(--design-outline-strong, color-mix(in srgb, var(--shell-panelMuted) 40%, transparent))',
            borderRadius: 999,
            padding: '6px 14px',
            fontSize: 12,
            pointerEvents: 'none',
            whiteSpace: 'nowrap',
          }}
        >
          {shellNotice}
        </div>
      ) : null}
      {addTabMenu ? (
        <div
          className="mac-pane-context-menu"
          data-testid="mac-app-tab-add-context-menu"
          style={{
            left: `min(${addTabMenu.left}px, 100vw - var(--menu-width) - 4px)`,
            top: `min(${addTabMenu.top}px, 100vh - 96px)`,
          }}
          role="menu"
          onPointerDown={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setAddTabMenu(null);
              setWorkbench((current) => appendEmptyAppTab(current));
            }}
          >
            新建标签页 (New Tab)
          </button>
          <button
            type="button"
            role="menuitem"
            data-testid="mac-app-tab-add-new-window"
            onClick={() => {
              setAddTabMenu(null);
              handleCreateIndependentWindow();
            }}
          >
            新建独立窗口
          </button>
        </div>
      ) : null}
      {appTabMenu ? (
        <div
          className="mac-pane-context-menu"
          data-testid="mac-app-tab-context-menu"
          style={{
            left: `min(${appTabMenu.left}px, 100vw - var(--menu-width) - 4px)`,
            top: `min(${appTabMenu.top}px, 100vh - 260px)`,
          }}
          role="menu"
          onPointerDown={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setAppTabMenu(null);
              setWorkbench((current) => appendEmptyAppTab(current));
            }}
          >
            新建标签页 (New Tab)
          </button>
          <button
            type="button"
            role="menuitem"
            data-testid="mac-app-tab-detach-window"
            onClick={() => {
              const targetId = appTabMenu.appTabId;
              setAppTabMenu(null);
              handleDetachAppTabToWindow(targetId);
            }}
          >
            移出为独立窗口
          </button>
          {localDisplays.length > 1 ? localDisplays.map((display) => (
            <button
              key={display.displayId}
              type="button"
              role="menuitem"
              data-testid={`mac-app-tab-detach-display-${display.displayId}`}
              onClick={() => {
                const targetId = appTabMenu.appTabId;
                setAppTabMenu(null);
                handleDetachAppTabToWindow(targetId, display.displayId);
              }}
            >
              {`移到「${display.label}」新窗口`}
            </button>
          )) : null}
          <button
            type="button"
            role="menuitem"
            data-testid="mac-app-tab-detach-floating"
            onClick={() => {
              const targetId = appTabMenu.appTabId;
              setAppTabMenu(null);
              handleDetachAppTabToFloating(targetId);
            }}
          >
            移出为独立浮窗
          </button>
          <button
            type="button"
            role="menuitem"
            data-testid="mac-app-tab-detach-orb"
            onClick={() => {
              const targetId = appTabMenu.appTabId;
              setAppTabMenu(null);
              handleDetachAppTabToFloating(targetId, { initialOrb: true });
            }}
          >
            缩成悬浮球
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              const targetId = appTabMenu.appTabId;
              const targetTab = appTabView.appTabs.find((t) => t.id === targetId);
              setAppTabMenu(null);
              setRenamingAppTabId(targetId);
              setRenamingAppTabTitle(targetTab?.title ?? '');
            }}
          >
            重命名标签页
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              const targetId = appTabMenu.appTabId;
              setAppTabMenu(null);
              setWorkbench((current) => closeAppTab(current, targetId));
            }}
          >
            关闭标签页
          </button>
        </div>
      ) : null}
      {stagedStartupUpdate ? (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="发现已下载的新版本"
          data-testid="mac-startup-update-modal"
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 900,
            background: 'rgba(8, 12, 18, 0.52)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 24,
          }}
        >
          <div
            style={{
              width: 'min(420px, calc(100vw - 32px))',
              borderRadius: 10,
              background: '#161b22',
              color: '#f0f6fc',
              border: '1px solid rgba(255,255,255,0.12)',
              padding: 20,
              display: 'flex',
              flexDirection: 'column',
              gap: 12,
            }}
          >
            <div style={{ fontSize: 18, fontWeight: 600 }}>新版本已就绪</div>
            <div style={{ fontSize: 13, color: '#9ca3af', lineHeight: 1.5 }}>
              ZTerm {stagedStartupUpdate.versionName} 已在后台静默下载完成，是否现在升级并重启？
            </div>
            {stagedStartupUpdate.releaseNotes ? (
              <div style={{ fontSize: 12, color: '#d1d5db', whiteSpace: 'pre-wrap' }}>
                {stagedStartupUpdate.releaseNotes}
              </div>
            ) : null}
            <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end', marginTop: 6 }}>
              <button
                type="button"
                onClick={() => setStagedStartupUpdate(null)}
                style={{ padding: '8px 14px', borderRadius: 10, border: '1px solid rgba(255,255,255,0.16)', background: 'transparent', color: '#e5e7eb', cursor: 'pointer' }}
              >
                稍后升级
              </button>
              <button
                type="button"
                onClick={() => {
                  const pkgUrl = stagedStartupUpdate.packageUrl;
                  setStagedStartupUpdate(null);
                  const updater = (window.ztermMac as {
                    appUpdate?: {
                      installUpdate: (url: string) => Promise<{ ok: boolean; error?: string }>;
                    };
                  } | undefined)?.appUpdate;
                                    if ((updater)) void updater.installUpdate(pkgUrl);
                }}
                style={{ padding: '8px 16px', borderRadius: 10, border: 'none', background: 'var(--shell-panelText)', color: 'var(--shell-panelBg)', fontWeight: 600, cursor: 'pointer' }}
              >
                立即升级并重启
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
