// @policy-table
import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import ztermAppIcon from '../assets/zterm-app-icon.png';
import { macDiagnosticsStore } from './remote-window/MacNetworkDiagnostics';
import {
  APP_UPDATE_PERIODIC_CHECK_INTERVAL_MS,
  applyAppUpdateOtaEvent,
  buildBridgeServerPresetIdentityId,
  createInitialAppUpdateOtaMemory,
  createStorageSchemaTable,
  decideAppUpdateDeliveryAction,
  fetchHostRemoteWindowSharedGroup,
  formatBridgeEndpoint,
  isLoopbackHost,
  isTailscaleEndpointHost,
  parseEndpointHost,
  formatBridgeSessionTarget,
  projectOtaButtonView,
  resolveDefaultBrowserStorage,
  resolveHostStreamCapability,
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
} from '@zterm/shared';
import { loadWorkspaceProfile, saveWorkspaceProfile } from '@zterm/shared/workspace/workspace-profile';
import { exportMacWorkbenchProfile, restoreMacWorkbenchProfile } from './workspace/workbench-profile';
import { ConnectionLauncher } from '../components/ConnectionLauncher';
import { UnifiedTransferHubDrawer } from '../components/UnifiedTransferHubDrawer';
import {
  downloadRemoteHubFileBytes,
  resolveMacHubRootPath,
  resolveMacStorageHost,
} from './file-hub/mac-remote-file-hub-client';
import { FileTransferSheet } from '../components/FileTransferSheet';
import { MacFileBrowserPanel } from './file-browser/MacFileBrowserPanel';
import { MacPaneWorkbench } from './MacPaneWorkbench';
import type { MacPanelDeliveryHandler } from './remote-window/MacRemoteWindowStage';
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
import { MacRelayLoginModal } from './server-directory/MacRelayLoginModal';
import {
  MacFloatingPortalHost,
  FLOATING_PORTAL_HEADER_HEIGHT,
  resolveMacFloatingPortalSize,
  syncPortalDocumentStyles,
  type MacFloatingPortalItem,
} from './window/MacFloatingPortalHost';
import { releaseMacRemoteStreamScope } from './remote-window/MacRemoteWindowStage';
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
  resolveMacTabRemoteStreamScope,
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
  DEFAULT_DESKTOP_FLOATING_ASPECT_RATIO,
  DEFAULT_TOUCH_FLOATING_ASPECT_RATIO,
  isTouchScreenHostOrTarget,
} from '@zterm/shared';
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
return (plan.action === 'admit-local-tmux' && tab && runtimeKey) ? (() => {
    return { kind: 'local-tmux', runtimeKey, sessionName, title: tab.title };
  })() : ((plan.action === 'admit-remote-control-only' || plan.action === 'admit-remote-terminal') && runtimeKey && target && plan.connectionPlane) ? (() => {
    return { kind: 'remote', runtimeKey, target, connectionPlane: plan.connectionPlane };
  })() : (() => {
return null;
})();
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
return (!target || seen.has(target.runtimeKey)) ? (() => {
        return;
      })() : (() => {
seen.add(target.runtimeKey);
targets.push(target);
})();
});
  });
  return targets;
}
function recordAlphaP0RuntimeEnsureDecision(target: MacRuntimeEnsureTarget, connect: boolean) {
return (typeof window === 'undefined') ? (() => {
    return;
  })() : (() => {
const smoke = (window as any).__ztermAlphaSmoke;
return (!smoke || typeof smoke !== 'object') ? (() => {
    return;
  })() : (() => {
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
})();
})();
}
function resolveWorkbenchOpenSessionKeys(workbench: MacWorkbenchState, hosts: Host[]) {
  const sessionKeys = new Set<string>();
  workbench.workspace.panes.forEach((pane) => {
    pane.tabs.forEach((tab) => {
return (tab.kind !== 'connection') ? (() => {
        return;
      })() : (() => {
const target = resolveTabTarget(tab, hosts);
return (!target) ? (() => {
        return;
      })() : (() => {
const serverId = buildBridgeServerPresetIdentityId(target.bridgeHost, target.bridgePort, (target as Host).daemonHostId || (target as Host).relayHostId);
sessionKeys.add(buildMacServerDirectorySessionKey(serverId, target.sessionName));
})();
})();
});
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
return (injected) ? (() => {
    return injected;
  })() : (() => {
const store = createBrowserWorkspaceStore();
return (!store) ? (() => {
    return createInitialWorkbenchState();
  })() : (() => {
return createWorkbenchStateFromWorkspaceRecord(store.load(windowId), hosts);
})();
})();
}
const MAC_APP_TABS_LAYOUT_PREFIX = 'zterm:mac-app-tabs-layout:v1:';
const MAC_APP_TABS_LAST_SESSION_KEY = `${MAC_APP_TABS_LAYOUT_PREFIX}last-session`;
const MAC_FLOATING_PORTALS_PREFIX = 'zterm:mac-floating-portals:v1:';
const lastSavedAppTabsJsonByKey = new Map<string, string>();

interface PersistedFloatingPortalEntry {
  readonly tab: MacWorkbenchTab;
  readonly title: string;
  readonly initialAspectRatio: number;
}

function createMacFloatingPortalsCell(key: string) {
  return createStorageSchemaTable({
    portals: {
      kind: 'custom',
      key: `${MAC_FLOATING_PORTALS_PREFIX}${key}`,
      fallback: [] as PersistedFloatingPortalEntry[],
      parse: (raw) => (!raw)
        ? []
        : (() => {
            try {
              const parsed = JSON.parse(raw);
              return Array.isArray(parsed)
                ? parsed.filter(
                    (entry): entry is PersistedFloatingPortalEntry =>
                      Boolean(entry)
                      && typeof entry === 'object'
                      && typeof entry.title === 'string'
                      && entry.tab
                      && typeof entry.tab === 'object',
                  )
                : [];
            } catch {
              return [];
            }
          })(),
      serialize: (value) => (value.length > 0 ? JSON.stringify(value) : null),
    },
  }).portals;
}

function loadPersistedFloatingPortals(
  windowId: string,
  allowLastSessionFallback = true,
): PersistedFloatingPortalEntry[] {
  const own = createMacFloatingPortalsCell(windowId).read();
  return own.length > 0
    ? own
    : (allowLastSessionFallback && !hasOtherLiveMacWindows(windowId)
      ? createMacFloatingPortalsCell('last-session').read()
      : []);
}

function savePersistedFloatingPortals(
  windowId: string,
  portals: readonly MacFloatingPortalItem[],
  options?: { explicitUpdate?: boolean },
): void {
  const entries: PersistedFloatingPortalEntry[] = portals.map((item) => ({
    tab: item.tab,
    title: item.title,
    initialAspectRatio:
      typeof item.initialAspectRatio === 'number' && Number.isFinite(item.initialAspectRatio) && item.initialAspectRatio > 0
        ? item.initialAspectRatio
        : DEFAULT_DESKTOP_FLOATING_ASPECT_RATIO,
  }));
  createMacFloatingPortalsCell(windowId).write(entries);
  (Boolean(options?.explicitUpdate) || !hasOtherLiveMacWindows(windowId) || entries.length > 0)
    && createMacFloatingPortalsCell('last-session').write(entries);
}

export function sanitizeRestoredAppTabs(appTabs: NonNullable<MacWorkbenchState['appTabs']>): NonNullable<MacWorkbenchState['appTabs']> {
  return restoreMacSessionTwoLayer({ appTabs })?.appTabs ?? [];
}
function createMacAppTabsLayoutCell(windowId: string) {
  return createStorageSchemaTable({
    layout: {
      kind: 'custom',
      key: `${MAC_APP_TABS_LAYOUT_PREFIX}${windowId}`,
      fallback: null as { appTabs: MacWorkbenchState['appTabs']; activeAppTabId?: string } | null,
      parse: (raw) => {
return (!raw) ? (() => { return null; })() : (() => {
return restoreMacSessionTwoLayer(JSON.parse(raw));
})();
},
      serialize: (value) => {
return (!value?.appTabs?.length) ? (() => { return null; })() : (() => {
return JSON.stringify(serializeMacSessionTwoLayer({
          appTabs: value.appTabs,
          activeAppTabId: value.activeAppTabId,
        }));
})();
},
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
  options?: { updateLastSession?: boolean; force?: boolean; allowClearLastSession?: boolean },
): void {
  const payload = ensureAppTabs(workbench);
  const serialized = JSON.stringify(payload);
  const windowKey = `${MAC_APP_TABS_LAYOUT_PREFIX}${windowId}`;
  ((options?.force || lastSavedAppTabsJsonByKey.get(windowKey) !== serialized) ? (() => {
    lastSavedAppTabsJsonByKey.set(windowKey, serialized);
    createMacAppTabsLayoutCell(windowId).write(payload);
  })() : undefined);
  const hasNonEmpty = hasAnyNonEmptyWorkbenchTab(payload.appTabs);
  const existingLastSession = loadLastSessionMacAppTabsLayout();
  const existingLastSessionHasContent = Boolean(
    existingLastSession?.appTabs?.length && hasAnyNonEmptyWorkbenchTab(existingLastSession.appTabs),
  );
  const canUpdateLastSession = options?.updateLastSession !== false
    && (hasNonEmpty || Boolean(options?.allowClearLastSession) || (!hasOtherLiveMacWindows(windowId) && !existingLastSessionHasContent));
  ((canUpdateLastSession && (options?.force || lastSavedAppTabsJsonByKey.get(MAC_APP_TABS_LAST_SESSION_KEY) !== serialized)) ? (() => {
    lastSavedAppTabsJsonByKey.set(MAC_APP_TABS_LAST_SESSION_KEY, serialized);
    createMacAppTabsLayoutCell('last-session').write(payload);
  })() : undefined);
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
((workspaceStoreRef.current === null) ? (() => {
    workspaceStoreRef.current = createBrowserWorkspaceStore();
  })() : undefined);
const [layoutProfiles, setLayoutProfiles] = useState<MacLayoutProfile[]>(() => loadMacLayoutProfiles());
const [appPreferences, setAppPreferences] = useState<MacAppPreferences>(() => loadMacAppPreferences());
useEffect(() => {
    applyMacShellTheme(appPreferences.themeMode);
  }, [appPreferences.themeMode]);
const [settingsMenuOpen, setSettingsMenuOpen] = useState(false);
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
const terminalStageRef = useRef<HTMLElement | null>(null);
const [floatingPortals, setFloatingPortals] = useState<MacFloatingPortalItem[]>([]);
const floatingPortalsRef = useRef<MacFloatingPortalItem[]>([]);
floatingPortalsRef.current = floatingPortals;
const dockingBackIdsRef = useRef<Set<string>>(new Set());
const isWindowUnloadingRef = useRef(false);
const explicitUserTabCloseRef = useRef(false);
const floatingPortalStreamScopes = useMemo(
  () => new Set(floatingPortals.map((item) => item.sourceScope)),
  [floatingPortals],
);
const floatingPortalRuntimeKeys = useMemo(
  () => new Set(floatingPortals.map((item) => item.runtimeKey).filter((k): k is MacRuntimeKey => Boolean(k))),
  [floatingPortals],
);
useEffect(() => () => {
  floatingPortalsRef.current.forEach((item) => {
    dockingBackIdsRef.current.add(item.id);
    try { item.childWindow.close(); } catch {}
  });
}, []);
const openSameProcessFloatingPortal = useCallback((
  tab: MacWorkbenchTab,
  info: { title: string; aspectRatio: number; contentWidth?: number; contentHeight?: number },
  onDetached: () => void,
): boolean => {
  const isStream = tab.kind === 'remote-stream';
  const openFn = typeof window !== 'undefined' ? window.open : undefined;
  const runtimeKey = isStream ? resolveTabRuntimeKey(tab, hostsRef.current) : null;
  const hostEndpoint = isStream ? resolveTabTarget(tab, hostsRef.current) : null;
  const isTouchTarget = isTouchScreenHostOrTarget({
    hostCapabilities: hostEndpoint?.hostCapabilities,
    target: tab.remoteStreamTargetId?.startsWith('android-display:')
      ? { videoTarget: { kind: 'android-display' } }
      : null,
  });
  const safeRatio = Number.isFinite(info.aspectRatio) && info.aspectRatio > 0
    ? info.aspectRatio
    : (isTouchTarget ? DEFAULT_TOUCH_FLOATING_ASPECT_RATIO : DEFAULT_DESKTOP_FLOATING_ASPECT_RATIO);
  const size = resolveMacFloatingPortalSize({
    aspectRatio: safeRatio,
    isTouchTarget,
    contentWidth: info.contentWidth,
    contentHeight: info.contentHeight,
  });
  const portalId = `fp-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const childWin = isStream && openFn
    ? openFn(
        'about:blank',
        `zterm-float-${portalId}`,
        `width=${size.width},height=${size.height},aspectRatio=${safeRatio.toFixed(4)},chromeHeight=${FLOATING_PORTAL_HEADER_HEIGHT},resizable=yes`,
      )
    : null;
  return (!childWin || !childWin.document?.body) ? false : (() => {
    syncPortalDocumentStyles(document, childWin.document, info.title || tab.title || 'ZTerm Float');
    const portalRoot = childWin.document.createElement('div');
    portalRoot.id = 'zterm-floating-portal-root';
    portalRoot.style.width = '100vw';
    portalRoot.style.height = '100vh';
    portalRoot.style.overflow = 'hidden';
    childWin.document.body.innerHTML = '';
    childWin.document.body.appendChild(portalRoot);
    const sourceScope = runtimeKey ? resolveMacTabRemoteStreamScope(runtimeKey, tab) : tab.id;
    const item: MacFloatingPortalItem = {
      id: portalId,
      title: info.title || tab.title || 'ZTerm Float',
      tab,
      sourceScope,
      runtimeKey,
      hostEndpoint,
      childWindow: childWin,
      portalRoot,
      initialAspectRatio: safeRatio,
    };
    setFloatingPortals((prev) => {
      const next = [...prev, item];
      savePersistedFloatingPortals(windowId, next);
      return next;
    });
    onDetached();
    return true;
  })();
}, [windowId]);
const handleDockBackFloatingPortal = useCallback((portalId: string) => {
  const item = floatingPortalsRef.current.find((entry) => entry.id === portalId);
  return (!item) ? undefined : (() => {
    dockingBackIdsRef.current.add(portalId);
    setWorkbench((current) => {
      const withTab = appendEmptyAppTab(current);
      const activePane = withTab.workspace.panes.find((p) => p.id === withTab.workspace.activePaneId)
        ?? withTab.workspace.panes[0];
      return activePane ? setPaneContentTab(withTab, activePane.id, item.tab) : withTab;
    });
    setFloatingPortals((prev) => {
      const next = prev.filter((entry) => entry.id !== portalId);
      savePersistedFloatingPortals(windowId, next, { explicitUpdate: true });
      return next;
    });
    try { item.childWindow.close(); } catch {}
  })();
}, [windowId]);
const handleCloseFloatingPortal = useCallback((portalId: string) => {
  const item = floatingPortalsRef.current.find((entry) => entry.id === portalId);
  return (!item) ? undefined : (() => {
    dockingBackIdsRef.current.add(portalId);
    setFloatingPortals((prev) => {
      const next = prev.filter((entry) => entry.id !== portalId);
      (!isWindowUnloadingRef.current) && savePersistedFloatingPortals(windowId, next, { explicitUpdate: true });
      return next;
    });
    try { (!item.childWindow.closed) && item.childWindow.close(); } catch {}
    releaseMacRemoteStreamScope(item.sourceScope);
  })();
}, [windowId]);
const restoredFloatingPortalsRef = useRef(false);
useEffect(() => {
  const shouldRestore = Boolean(
    isLoaded
    && !restoredFloatingPortalsRef.current
    && !props.initialFloating
    && !props.__initialWorkbench,
  );
  shouldRestore && (() => {
    restoredFloatingPortalsRef.current = true;
    const saved = loadPersistedFloatingPortals(windowId, !props.initialDisplayLayout);
    saved.forEach((entry) => {
      openSameProcessFloatingPortal(
        entry.tab,
        {
          title: entry.title,
          aspectRatio: entry.initialAspectRatio,
        },
        () => {},
      );
    });
  })();
}, [isLoaded, openSameProcessFloatingPortal, props.__initialWorkbench, props.initialDisplayLayout, props.initialFloating, windowId]);
const refreshLocalDisplays = useCallback(async () => {
    const [dispRes, instRes] = await Promise.all([
      window.ztermMac?.windowManager?.listDisplays?.(),
      window.ztermMac?.windowManager?.listInstances?.(),
    ]);
    const liveInstRes = instRes!;
    for (let __policyOnce1 = (instRes?.ok) ? 1 : 0; __policyOnce1-- > 0;) {
      ((Array.isArray(liveInstRes.instances)) ? (() => { setWindowInstances(liveInstRes.instances!); })() : undefined);
      for (let __policyOnce5 = (Array.isArray(liveInstRes.displays)) ? 1 : 0; __policyOnce5-- > 0;) {
        setLocalDisplays(liveInstRes.displays!);
        return;
      }
    }
    ((dispRes?.ok && Array.isArray(dispRes.displays)) ? (() => {
      setLocalDisplays(dispRes.displays);
    })() : undefined);
  }, []);
useEffect(() => {
    void refreshLocalDisplays();
    const unsubDisplays = window.ztermMac?.windowManager?.onDisplaysChanged?.((displays) => {
      ((Array.isArray(displays)) ? (() => {
        setLocalDisplays(displays);
      })() : undefined);
    });
    const unsubInstances = window.ztermMac?.windowManager?.onInstancesChanged?.((instances) => {
      ((Array.isArray(instances)) ? (() => {
        setWindowInstances(instances);
      })() : undefined);
    });
    const unsubHighlight = window.ztermMac?.windowManager?.onHighlightFlash?.((payload) => {
return (payload?.windowId !== windowId) ? (() => { return; })() : (() => {
((highlightTimerRef.current !== null) ? (() => {
        window.clearTimeout(highlightTimerRef.current);
      })() : undefined);
setHighlightFlashing(true);
highlightTimerRef.current = window.setTimeout(() => {
        highlightTimerRef.current = null;
        setHighlightFlashing(false);
      }, 1400);
})();
});
    const unsubApplyLayout = window.ztermMac?.windowManager?.onApplyLayoutPreset?.((payload) => {
return (payload?.windowId !== windowId) ? (() => { return; })() : (() => {
const preset = payload.layoutPreset;
setWorkbench((current) => {
return (preset === 'single') ? (() => {
const activePane = current.workspace.panes.find((p) => p.id === current.workspace.activePaneId)
            ?? current.workspace.panes[0];
return (!activePane || current.workspace.panes.length <= 1) ? (() => { return current; })() : (() => {
return {
            ...current,
            workspace: {
              ...current.workspace,
              activePaneId: activePane.id,
              panes: [{ ...activePane }],
              splitTree: { kind: 'pane', paneId: activePane.id },
            },
          };
})();
})() : (() => {
return applyInitialDisplayPaneLayout(current, preset);
})();
});
})();
});
    return () => {
      unsubDisplays?.();
      unsubInstances?.();
      unsubHighlight?.();
      unsubApplyLayout?.();
      ((highlightTimerRef.current !== null) ? (() => {
        window.clearTimeout(highlightTimerRef.current);
        highlightTimerRef.current = null;
      })() : undefined);
    };
  }, [refreshLocalDisplays, windowId]);
useEffect(() => {
    let active = true;
    void window.ztermMac?.windowManager?.getDisplayState?.().then((res) => {
      ((active && res?.ok && res.state) ? (() => {
        setWindowDisplayState(res.state);
      })() : undefined);
    });
    const unsub = window.ztermMac?.windowManager?.onDisplayStateChanged?.((next) => {
      ((active && next) ? (() => {
        setWindowDisplayState(next);
      })() : undefined);
    });
    return () => {
      active = false;
      unsub?.();
    };
  }, [windowId]);
const handleToggleWindowCollapse = useCallback(() => {
    void window.ztermMac?.windowManager?.toggleCollapse?.().then((res) => {
      ((res?.ok && res.state) ? (() => { setWindowDisplayState(res.state); })() : undefined);
    });
  }, []);
const handleFitWindowToDisplay = useCallback(() => {
    void window.ztermMac?.windowManager?.fitToDisplay?.().then((res) => {
      ((res?.ok && res.state) ? (() => { setWindowDisplayState(res.state); })() : undefined);
    });
  }, []);
const handleSetWindowFullScreen = useCallback((fullScreen?: boolean) => {
    void window.ztermMac?.windowManager?.toggleFullScreen?.(fullScreen).then((res) => {
      ((res?.ok && res.state) ? (() => { setWindowDisplayState(res.state); })() : undefined);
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
const handleDetachAppTabToFloating = useCallback((targetAppTabId: string) => {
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
  const portalOpened = targetTab && primaryTab
    ? openSameProcessFloatingPortal(
        primaryTab,
        {
          title: targetTab.title || primaryTab.title || 'ZTerm Float',
          aspectRatio: resolved.aspectRatio,
          contentWidth: resolved.contentWidth,
          contentHeight: resolved.contentHeight,
        },
        () => setWorkbench((current) => closeAppTab(current, targetAppTabId)),
      )
    : false;
  const layout = !portalOpened && targetTab
    ? serializeMacSessionTwoLayer({ appTabs: [targetTab], activeAppTabId: targetTab.id })
    : null;
  !portalOpened && detachFloat && targetTab && preparedTab && layout && void detachFloat({
    tab: preparedTab,
    title: targetTab.title || preparedTab.title || 'ZTerm Float',
    aspectRatio: resolved.aspectRatio,
    chromeHeight: FLOATING_CHROME_HEIGHT,
    preferredContentWidth: Math.min(820, resolved.contentWidth),
    preferredContentHeight: Math.min(540, resolved.contentHeight),
    layout,
  }).then((res) => {
    res?.ok && setWorkbench((current) => closeAppTab(current, targetAppTabId));
  });
}, [activeContentAspect, openSameProcessFloatingPortal]);
const handleToggleWindowFloating = useCallback((floating?: boolean) => {
    const view = ensureAppTabs(workbenchRef.current);
    const activeApp = view.appTabs.find((t) => t.id === view.activeAppTabId) ?? view.appTabs[0];
    const activePaneRef = activeApp?.workspace.panes.find((p) => p.id === activeApp.workspace.activePaneId)
      ?? activeApp?.workspace.panes[0];
    const activeLeafTab = activePaneRef?.tabs.find((t) => t.id === activePaneRef.activeTabId)
      ?? activePaneRef?.tabs[0];
    const wantsEnterFloating = floating !== false && !windowDisplayState.floating;
    const detachActiveTab = wantsEnterFloating
      && (view.appTabs.length > 1 || activeLeafTab?.kind === 'remote-stream')
      && (Boolean(window.ztermMac?.windowManager?.detachPaneToFloatingWindow) || activeLeafTab?.kind === 'remote-stream');
    const rect = terminalStageRef.current?.getBoundingClientRect();
    const resolved = activeContentAspect ?? resolveFloatingContentAspect({
      domWidth: rect?.width,
      domHeight: rect?.height,
    });
    detachActiveTab
      ? handleDetachAppTabToFloating(view.activeAppTabId)
      : void window.ztermMac?.windowManager?.toggleFloating?.({
          ...(typeof floating === 'boolean' ? { floating } : {}),
          aspectRatio: resolved.aspectRatio,
          chromeHeight: FLOATING_CHROME_HEIGHT,
        }).then((res) => {
          ((res?.ok && res.state) ? (() => {
            lastSyncedFloatAspectRef.current = res.state.aspectRatio ?? resolved.aspectRatio;
            setWindowDisplayState(res.state);
          })() : undefined);
        });
  }, [activeContentAspect, handleDetachAppTabToFloating, windowDisplayState.floating]);
const handleToggleFloatingPinOnTop = useCallback((alwaysOnTop?: boolean) => {
    const nextPinned = typeof alwaysOnTop === 'boolean'
      ? alwaysOnTop
      : !Boolean(windowDisplayState.alwaysOnTop);
    void window.ztermMac?.windowManager?.setFloatingAlwaysOnTop?.({
      alwaysOnTop: nextPinned,
    }).then((res) => {
      ((res?.ok && res.state) ? (() => {
        setWindowDisplayState(res.state);
      })() : undefined);
    });
  }, [windowDisplayState.alwaysOnTop]);
const handleToggleFloatingOrb = useCallback((orb: boolean) => {
    void window.ztermMac?.windowManager?.setFloatingOrb?.({
      orb,
    }).then((res) => {
      ((res?.ok && res.state) ? (() => {
        setWindowDisplayState(res.state);
      })() : undefined);
    });
  }, []);
const handlePaneContentAspectChange = useCallback((_paneId: string, info: {
    aspectRatio: number;
    contentWidth: number;
    contentHeight: number;
    orientation: FloatingContentOrientation;
    label: string;
  }) => {
    setActiveContentAspect((prev) => {
return (prev
        && Math.abs(prev.aspectRatio - info.aspectRatio) <= 0.005
        && prev.contentWidth === info.contentWidth
        && prev.contentHeight === info.contentHeight) ? (() => {
        return prev;
      })() : (() => {
return info;
})();
});
  }, []);
useEffect(() => {
  const ratio = activeContentAspect?.aspectRatio;
  const shouldSync = Boolean(
    windowDisplayState.floating
    && !windowDisplayState.collapsed
    && !windowDisplayState.floatingOrb
    && typeof ratio === 'number'
    && Number.isFinite(ratio)
    && ratio > 0
    && (lastSyncedFloatAspectRef.current === null
      || Math.abs(ratio - lastSyncedFloatAspectRef.current) > FLOATING_ASPECT_DEADBAND),
  );
  shouldSync && (() => {
    lastSyncedFloatAspectRef.current = ratio!;
    void window.ztermMac?.windowManager?.setFloatingAspectRatio?.({
      aspectRatio: ratio!,
      chromeHeight: FLOATING_CHROME_HEIGHT,
    }).then((res) => {
      res?.ok && res.state && setWindowDisplayState(res.state);
    });
  })();
}, [activeContentAspect, windowDisplayState.collapsed, windowDisplayState.floating, windowDisplayState.floatingOrb]);
const handleCreateIndependentWindow = useCallback(() => {
    void window.ztermMac?.windowManager?.createWindow?.();
  }, []);
const initialStartupRef = useRef<{
    workbench: MacWorkbenchState;
    pausedTabIds: Set<string>;
    startupRestoreItems: MacRestorableItem[];
  } | null>(null);
((!initialStartupRef.current) ? (() => {
    const initial = createInitialWorkbenchForWindow(windowId, hosts, props.__initialWorkbench);
    const base = { ...initial, ...ensureAppTabs(initial) };
    ((props.__initialWorkbench) ? (() => {
      initialStartupRef.current = {
        workbench: base,
        pausedTabIds: new Set(),
        startupRestoreItems: [],
      };
    })() : (() => { ((props.initialFloating) ? (() => {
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
    })() : (() => {
      const savedTabs = loadMacAppTabsLayout(windowId);
      const hasOwnSavedTabs = Boolean(savedTabs?.appTabs?.length);
      const lastSessionTabs = !hasOwnSavedTabs ? loadLastSessionMacAppTabsLayout() : null;
      const policy = resolveMacWindowInitialRestorePolicy({
        hasOwnSavedTabs,
        hasLastSessionTabs: Boolean(lastSessionTabs?.appTabs?.length),
        hasInitialDisplayLayout: Boolean(props.initialDisplayLayout),
        hasOtherLiveWindow: hasOtherLiveMacWindows(windowId),
      });
      ((policy === 'fresh-empty-window') ? (() => {
        const projected = props.initialDisplayLayout
          ? applyInitialDisplayPaneLayout(base, props.initialDisplayLayout)
          : base;
        initialStartupRef.current = {
          workbench: { ...projected, ...ensureAppTabs(projected) },
          pausedTabIds: new Set(),
          startupRestoreItems: [],
        };
      })() : (() => {
        const prefs = loadMacAppPreferences();
        let resolvedWorkbench: MacWorkbenchState = base;
        const tabsToRestore = policy === 'restore-own-tabs'
          ? savedTabs
          : policy === 'restore-last-session'
            ? lastSessionTabs
            : null;
        ((tabsToRestore?.appTabs?.length) ? (() => {
          const active = tabsToRestore.appTabs.find((t) => t.id === tabsToRestore.activeAppTabId) ?? tabsToRestore.appTabs[0]!;
          resolvedWorkbench = {
            ...base,
            workspace: active.workspace,
            paneTreeRoot: active.paneTreeRoot,
            appTabs: tabsToRestore.appTabs,
            activeAppTabId: active.id,
          };
        })() : (() => { ((policy === 'apply-default-profile') ? (() => {
          const profiles = loadMacLayoutProfiles();
          const defaultProfile = resolveDefaultMacLayoutProfile(profiles, prefs);
          ((defaultProfile && defaultProfile.appTabs.length > 0) ? (() => {
            resolvedWorkbench = applyMacLayoutProfileToWorkbench(base, defaultProfile);
          })() : undefined);
        })() : undefined); })());
        const otherActive = readOtherActiveWindowTargets(windowId);
        const duplicatePaused = collectPausedDuplicateStreamTabIds(resolvedWorkbench, hosts, otherActive);
        const items = extractRestorableItems(resolvedWorkbench, hosts, prefs).map((item) => (
          duplicatePaused.has(item.tabId) ? { ...item, defaultChecked: false } : item
        ));
        const nonDuplicateItems = items.filter((item) => !duplicatePaused.has(item.tabId));
        ((nonDuplicateItems.length === 0) ? (() => {
          initialStartupRef.current = {
            workbench: resolvedWorkbench,
            pausedTabIds: duplicatePaused,
            startupRestoreItems: [],
          };
        })() : (() => { ((shouldPromptStartupRestore(items, prefs) || prefs.startupRestoreMode === 'manual') ? (() => {
          const paused = new Set(items.map((i) => i.tabId));
          duplicatePaused.forEach((id) => paused.add(id));
          initialStartupRef.current = {
            workbench: resolvedWorkbench,
            pausedTabIds: paused,
            startupRestoreItems: shouldPromptStartupRestore(items, prefs) ? items : [],
          };
        })() : (() => {
          const selected = new Set(nonDuplicateItems.filter((i) => i.defaultChecked).map((i) => i.tabId));
          const paused = resolvePausedTabIds(items, selected);
          duplicatePaused.forEach((id) => paused.add(id));
          initialStartupRef.current = {
            workbench: resolvedWorkbench,
            pausedTabIds: paused,
            startupRestoreItems: [],
          };
        })()); })());
      })());
    })()); })());
  })() : undefined);
const [workbench, setWorkbench] = useState<MacWorkbenchState>(() => initialStartupRef.current!.workbench);
const [pausedTabIds, setPausedTabIds] = useState<Set<string>>(() => initialStartupRef.current!.pausedTabIds);
const [startupRestoreItems, setStartupRestoreItems] = useState<MacRestorableItem[]>(() => initialStartupRef.current!.startupRestoreItems);
const [fileBrowserOpen, setFileBrowserOpen] = useState(false);
const [transferHubOpen, setTransferHubOpen] = useState(false);
const [transferHubRequestedTab, setTransferHubRequestedTab] = useState<{ tab: 'text' | 'image' | 'file'; seq: number } | null>(null);
const [deliveryRevision, setDeliveryRevision] = useState(0);
const paneDeliveryHandlersRef = useRef(new Map<string, MacPanelDeliveryHandler>());
const handleRegisterPaneDelivery = useCallback((paneId: string, handler: MacPanelDeliveryHandler | null) => {
const prev = paneDeliveryHandlersRef.current.get(paneId) ?? null;
return (prev === handler) ? (() => { return; })() : (() => {
((handler) ? (() => {
      paneDeliveryHandlersRef.current.set(paneId, handler);
    })() : (() => {
      paneDeliveryHandlersRef.current.delete(paneId);
    })());
setDeliveryRevision((r) => r + 1);
})();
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
const relayAccountRef = useRef<MacRelayAccountState | null>(relayAccount);
relayAccountRef.current = relayAccount;
const relayRefreshInFlightRef = useRef(false);
const [globalNetworkPriority, setGlobalNetworkPriority] = useState<{ primaryNetwork: 'lan' | 'wan'; updatedAtMs: number } | null>(null);
const applyGlobalNetworkPriorityLww = useCallback((primaryNetwork: 'lan' | 'wan', updatedAtMs: number) => {
    setGlobalNetworkPriority((prev) => {
return (prev && updatedAtMs > 0 && updatedAtMs < prev.updatedAtMs) ? (() => {
        return prev;
      })() : (prev && prev.primaryNetwork === primaryNetwork && prev.updatedAtMs === updatedAtMs) ? (() => {
        return prev;
      })() : (() => {
return { primaryNetwork, updatedAtMs: updatedAtMs > 0 ? updatedAtMs : Date.now() };
})();
});
  }, []);
const handleGlobalNetworkPriorityChange = useCallback((primaryNetwork: 'lan' | 'wan', updatedAtMs: number) => {
    applyGlobalNetworkPriorityLww(primaryNetwork, updatedAtMs);
    ((relayAccount?.relayBaseUrl && relayAccount?.accessToken) ? (() => {
      void updateGlobalNetworkPolicy(relayAccount, primaryNetwork, updatedAtMs)
        .then((saved) => applyGlobalNetworkPriorityLww(saved.primaryNetwork, saved.updatedAtMs))
        .catch((err) => { console.warn('[MacAppShell] failed syncing global network policy to relay:', err); });
    })() : undefined);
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
useEffect(() => {
return (typeof window === 'undefined') ? (() => { return undefined; })() : (() => {
((!hasClearedLegacySharedGroupLayouts()) ? (() => { clearLegacySharedGroupLayouts(); })() : undefined);
let cancelled = false;
void fetchMacLocalDaemonIdentity(1200).then((identity) => {
      ((!cancelled && identity) ? (() => {
        setLocalSelfIdentity(identity);
      })() : undefined);
    });
return () => {
      cancelled = true;
    };
})();
}, []);
const [, setRuntimeEnsureRevision] = useState(0);
useEffect(() => {
    ((props.__workbenchSetter) ? (() => {
      props.__workbenchSetter(setWorkbench);
    })() : undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
const runtimeRegistryRef = useRef<MacRuntimeRegistry | null>(null);
((!runtimeRegistryRef.current) ? (() => {
    runtimeRegistryRef.current = createMacRuntimeRegistry();
  })() : undefined);
const runtimeRegistry = runtimeRegistryRef.current;
const previousRuntimeKeysRef = useRef<Set<MacRuntimeKey>>(new Set());
const activeTab = useMemo(() => resolveActiveTab(workbench), [workbench]);
const appTabView = useMemo(() => ensureAppTabs(workbench), [workbench]);
const switchWindow = (id: string) => setWorkbench(current => activateAppTab(current, id));
useEffect(() => {
const report = window.ztermMac?.windowManager?.reportSummary;
return (!report) ? (() => { return; })() : (() => {
const panes: MacWindowPaneSummaryInfo[] = workbench.workspace.panes.map((pane, index) => {
const tab = pane.tabs.find((t) => t.id === pane.activeTabId) ?? pane.tabs[0];
return (!tab) ? (() => {
        return { paneId: pane.id, tabId: '', kind: 'empty', title: `分屏 ${index + 1}` };
      })() : (() => {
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
})();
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
})();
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
const runtimeEnsureTargets = useMemo(() => {
  const base = resolveWorkbenchRuntimeEnsureTargets(workbench, hosts);
  const seen = new Set(base.map((t) => t.runtimeKey));
  const extra = floatingPortals.flatMap((portal) => {
    const target = resolveTabRuntimeEnsureTarget(portal.tab, hosts);
    return target && !seen.has(target.runtimeKey) ? (seen.add(target.runtimeKey), [target]) : [];
  });
  return extra.length > 0 ? [...base, ...extra] : base;
}, [floatingPortals, hosts, workbench]);
const liveRuntimeKeys = useMemo(() => {
  const keys = new Set(listWorkbenchRuntimeKeys(workbench, hosts));
  floatingPortalRuntimeKeys.forEach((key) => keys.add(key));
  return keys;
}, [floatingPortalRuntimeKeys, hosts, workbench]);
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
useEffect(() => {
return (typeof window === 'undefined' || typeof fetch !== 'function' || !healthProbeKeySig) ? (() => { return undefined; })() : (() => {
const probeTargets = serverDirectoryServersRef.current.filter(
      (server) => server.isOnline && Boolean(server.targetHost?.trim()),
    );
return (probeTargets.length === 0) ? (() => { return undefined; })() : (() => {
let cancelled = false;
const probeAll = async () => {
const updates: Record<string, boolean> = {};
await Promise.all(
        probeTargets.map(async (server) => {
          const load = (await fetchMacHostHealthMediaLoad(server.targetHost, server.targetPort, 1500))
            ?? (server.tailscaleHost?.trim() && server.tailscaleHost.trim() !== server.targetHost.trim()
              ? await fetchMacHostHealthMediaLoad(server.tailscaleHost, server.targetPort, 1500)
              : null);
          ((typeof load?.mediaAvailable === 'boolean') ? (() => {
            updates[server.id] = load.mediaAvailable;
          })() : undefined);
        }),
      );
return (cancelled || Object.keys(updates).length === 0) ? (() => { return; })() : (async () => {
setHealthMediaAvailableByServerId((prev) => {
        let changed = false;
        const next = { ...prev };
        for (const [id, available] of Object.entries(updates)) {
          ((next[id] !== available) ? (() => {
            next[id] = available;
            changed = true;
          })() : undefined);
        }
        return changed ? next : prev;
      });
})();
};
void probeAll();
return () => {
      cancelled = true;
    };
})();
})();
}, [healthProbeKeySig]);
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
  !props.__initialWorkbench && fetchPayload && void fetchPayload(windowId).then((res) => {
    const payload = res?.ok ? res.payload : null;
    active && payload && (payload.tab || payload.layout) && applyHydratedPayload(payload);
  });
  return () => { active = false; };
}, [props.__initialWorkbench, props.initialFloating, windowId]);
const hostsRef = useRef(hosts);
hostsRef.current = hosts;
const flushWorkbenchPersistence = useCallback((snapshotWorkbench: MacWorkbenchState = workbenchRef.current, force = false) => {
  return (props.__initialWorkbench) ? (() => {
    return;
  })() : (() => {
    const store = workspaceStoreRef.current;
    return (!store) ? (() => {
      return;
    })() : (() => {
      const isFloating = Boolean(props.initialFloating);
      const hasNonEmpty = hasAnyNonEmptyWorkbenchTab(ensureAppTabs(snapshotWorkbench).appTabs);
      return (isFloating && !hasNonEmpty) ? (() => {
        return;
      })() : (() => {
        const previousRecord = store.load(windowId);
        store.save(createWorkspaceRecordFromWorkbenchState(snapshotWorkbench, {
          windowId,
          hosts: hostsRef.current,
          previousRecord,
        }));
        const allowClearLastSession = explicitUserTabCloseRef.current;
        explicitUserTabCloseRef.current = false;
        saveMacAppTabsLayout(windowId, snapshotWorkbench, {
          ...(isFloating ? { updateLastSession: false } : {}),
          ...(force ? { force: true } : {}),
          ...(allowClearLastSession ? { allowClearLastSession: true } : {}),
        });
      })();
    })();
  })();
}, [props.__initialWorkbench, props.initialFloating, windowId]);
useEffect(() => {
  flushWorkbenchPersistence(workbench);
}, [flushWorkbenchPersistence, hosts, workbench]);
useEffect(() => {
  const onFlush = () => {
    isWindowUnloadingRef.current = true;
    flushWorkbenchPersistence(workbenchRef.current, true);
    savePersistedFloatingPortals(windowId, floatingPortalsRef.current);
    floatingPortalsRef.current.forEach((item) => {
      dockingBackIdsRef.current.add(item.id);
    });
  };
  const onVisibilityChange = () => {
    ((document.visibilityState === 'hidden') ? flushWorkbenchPersistence(workbenchRef.current, true) : undefined);
  };
  window.addEventListener('beforeunload', onFlush);
  window.addEventListener('pagehide', onFlush);
  document.addEventListener('visibilitychange', onVisibilityChange);
  return () => {
    window.removeEventListener('beforeunload', onFlush);
    window.removeEventListener('pagehide', onFlush);
    document.removeEventListener('visibilitychange', onVisibilityChange);
  };
}, [flushWorkbenchPersistence, windowId]);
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
      const tab = pane.tabs.find((t) => t.id === pane.activeTabId) ?? pane.tabs[0];
      ((tab?.kind === 'remote-stream' && !pausedTabIds.has(tab.id)) ? (() => {
        const key = resolveTabRuntimeKey(tab, hosts);
        ((key) ? (() => { keys.add(key); })() : undefined);
      })() : undefined);
    });
    floatingPortalRuntimeKeys.forEach((key) => keys.add(key));
    return keys;
  }, [floatingPortalRuntimeKeys, hosts, pausedTabIds, workbench.workspace.panes]);
useEffect(() => {
    let createdAny = false;
    const activeTabPaused = Boolean(activeTab && pausedTabIds.has(activeTab.id));
    runtimeEnsureTargets.forEach((target) => {
      ((!runtimeRegistry.getRuntime(target.runtimeKey)) ? (() => {
        createdAny = true;
      })() : undefined);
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
      ((!liveRuntimeKeys.has(runtimeKey)) ? (() => {
        runtimeRegistry.releaseRuntime(runtimeKey);
      })() : undefined);
    });
    previousRuntimeKeysRef.current = liveRuntimeKeys;
    ((createdAny) ? (() => {
      setRuntimeEnsureRevision((r) => r + 1);
    })() : undefined);
  }, [activeRuntimeEnsureTarget, activeTab, liveRuntimeKeys, pausedTabIds, runtimeEnsureTargets, runtimeRegistry, visibleStreamRuntimeKeys]);
const relayOnlineDaemonIds = useMemo(() => {
  const ids = new Set<string>();
  (relayAccount?.directory?.devices ?? []).forEach((device) => {
    const isOnline = device.daemon?.presence?.connected === true && (device.daemon?.endpoints?.length ?? 0) > 0;
    ((isOnline) ? (() => {
      ((device.daemon?.hostId?.trim()) ? (() => { ids.add(device.daemon!.hostId!.trim()); })() : undefined);
      ((device.deviceId?.trim()) ? (() => { ids.add(device.deviceId!.trim()); })() : undefined);
    })() : undefined);
  });
  return ids;
}, [relayAccount?.directory?.devices]);
useEffect(() => {
  ((relayOnlineDaemonIds.size > 0) ? (() => {
    runtimeRegistry.recoverOnlineHosts(relayOnlineDaemonIds);
  })() : undefined);
}, [relayAccount?.updatedAt, relayOnlineDaemonIds, runtimeEnsureTargets, runtimeRegistry]);
useEffect(() => {
return (activeRuntimeKey && !liveRuntimeKeys.has(activeRuntimeKey)) ? (() => {
      runtimeRegistry.setActiveRuntimeKey(null);
      return;
    })() : (() => {
runtimeRegistry.setActiveRuntimeKey(activeRuntimeKey);
})();
}, [activeRuntimeKey, liveRuntimeKeys, runtimeRegistry]);
const rememberTarget = (target: EditableHost) => {
    return setBridgeSettings((current) => {
      const next = upsertBridgeServer(current, {
        name: target.name,
        targetHost: target.bridgeHost,
        targetPort: target.bridgePort,
        authToken: target.authToken,
      });
      return setDefaultBridgeServer(next, buildBridgeServerPresetIdentityId(target.bridgeHost, target.bridgePort));
    });
  };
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
    ((intent.persistedHostId) ? (() => {
      updateHost(intent.persistedHostId, { lastConnected: Date.now() });
    })() : undefined);
    rememberTarget(intent.target);
    setWorkbench((current) => openConnectionInWorkbench(current, intent.target, {
      persistedHostId: intent.persistedHostId,
      append,
    }));
  };
const upsertDirectoryServerHost = (server: (typeof serverDirectoryProjection.servers)[number], patch: { name?: string; pinned?: boolean }) => {
return (server.primaryHostId) ? (() => {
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
};
const handleTogglePinServer = (serverId: string, pinned: boolean) => {
    const server = serverDirectoryProjection.servers.find((item) => item.id === serverId);
    ((server) ? (() => { upsertDirectoryServerHost(server, { pinned }); })() : undefined);
  };
const handleRenameServer = (serverId: string, nextName: string) => {
const server = serverDirectoryProjection.servers.find((item) => item.id === serverId);
return (!server) ? (() => { return; })() : (() => {
setBridgeSettings((current) => upsertBridgeServer(current, {
      name: nextName, targetHost: server.targetHost, targetPort: server.targetPort, authToken: server.authToken,
    }));
upsertDirectoryServerHost(server, { name: nextName });
})();
};
const openUnifiedRemoteStream = (target: EditableHost, persistedHostId?: string) => {
return (isSelfOrLoopbackHost(target, localSelfIdentity)) ? (() => {
      throw new Error('不允许本机回环串流自己，请选择其他在线机器');
    })() : (() => {
setWorkbench((current) => openRemoteStreamAsAppTab(current, target, hosts, persistedHostId));
})();
};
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
return (normalized !== 'tui' && isSelfOrLoopbackHost(host, localSelfIdentity)) ? (() => {
      throw new Error('不允许本机回环串流自己，请选择其他在线机器');
    })() : (normalized === 'fullscreen' && tryFocusExistingFullscreenInstance(host, paneId)) ? true : (() => {
const target = toEditableHost(host);
const persisted = rememberTarget(target);
return (persisted?.ok === false) ? (() => { throw persisted.error; })() : (normalized !== 'tui') ? (() => {
      setWorkbench((current) => setPaneContentTab(
        current,
        paneId,
        createRemoteStreamTab(target, host.id, {
          sourceKind: normalized,
          ...(normalized === 'browser' ? { preferredTargetKind: 'browser' } : {}),
        }),
      ));
      return;
    })() : (() => {
setWorkbench((current) => {
      const focused = { ...current, workspace: { ...current.workspace, activePaneId: paneId } };
      return openConnectionInWorkbench(focused, target, { persistedHostId: host.id, append: false });
    });
})();
})();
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
const handleOpenHostInFloatingPortal = useCallback((
  host: Host,
  options?: { targetId?: string; aspectRatio?: number; contentWidth?: number; contentHeight?: number; title?: string },
) => {
  const isLoopback = isSelfOrLoopbackHost(host, localSelfIdentity);
  return isLoopback
    ? (showShellNotice('不允许本机回环串流自己，请选择其他在线机器'), false)
    : (() => {
        const target = toEditableHost(host);
        rememberTarget(target);
        const tab = createRemoteStreamTab(target, host.id, {
          sourceKind: 'fullscreen',
          ...(options?.targetId ? { targetId: options.targetId } : {}),
        });
        const isTouch = isTouchScreenHostOrTarget({ hostCapabilities: host.hostCapabilities });
        const aspectRatio = typeof options?.aspectRatio === 'number' && Number.isFinite(options.aspectRatio) && options.aspectRatio > 0
          ? options.aspectRatio
          : (isTouch ? DEFAULT_TOUCH_FLOATING_ASPECT_RATIO : DEFAULT_DESKTOP_FLOATING_ASPECT_RATIO);
        const opened = openSameProcessFloatingPortal(
          tab,
          {
            title: options?.title || host.name || host.bridgeHost,
            aspectRatio,
            contentWidth: options?.contentWidth,
            contentHeight: options?.contentHeight,
          },
          () => {},
        );
        return opened;
      })();
}, [localSelfIdentity, openSameProcessFloatingPortal, showShellNotice]);
const handleSplitAndBindPaneHost = (paneId: string, host: Host, mode: MacBindPaneHostMode) => {
const normalized = normalizeBindPaneHostMode(mode);
return (normalized !== 'tui' && isSelfOrLoopbackHost(host, localSelfIdentity)) ? (() => {
      throw new Error('不允许本机回环串流自己，请选择其他在线机器');
    })() : (normalized === 'fullscreen' && tryFocusExistingFullscreenInstance(host)) ? undefined : (() => {
const target = toEditableHost(host);
const persisted = rememberTarget(target);
return (persisted?.ok === false) ? (() => { throw persisted.error; })() : (() => {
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
})();
})();
};
const resolveHostForServer = (server: (typeof serverDirectoryProjection.servers)[number]): Host => {
const matched = hosts.find(
      (h) =>
        h.id === server.primaryHostId
        || h.id === server.id
        || (server.targetHost && h.bridgeHost === server.targetHost && h.bridgePort === server.targetPort),
    );
return (matched) ? (() => { return matched; })() : (() => {
return {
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
    };
})();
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
return (!updater) ? (() => { return; })() : (async () => {
((manual) ? (() => {
      setMacOtaMemory((prev) => applyAppUpdateOtaEvent(prev, { type: 'CHECK_START' }, { nowMs: Date.now() }).memory);
    })() : undefined);
try {
      const res = await updater.checkForUpdates();
      const nowMs = Date.now();
      ((!manual && res.status === 'update-available' && res.latest) ? (() => {
        const latest = res.latest;
        const deliveryAction = decideAppUpdateDeliveryAction({
          trigger: 'periodic-background',
          suppressed: false,
          hasStagedReadyPackage: stagedVersionCodeRef.current >= latest.versionCode,
          updateAvailable: true,
          alreadyDownloading: false,
        });
        ((deliveryAction === 'silent-background-download') ? (() => {
          void updater.stageSilentUpdate?.(latest).then((staged) => {
            ((staged && staged.versionCode > stagedVersionCodeRef.current) ? (() => {
              stagedVersionCodeRef.current = staged.versionCode;
            })() : undefined);
          });
        })() : undefined);
      })() : undefined);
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
return (checkAction === 'apply-check-available' && res.latest) ? (() => {
          return applyAppUpdateOtaEvent(
            checking,
            {
              type: 'CHECK_AVAILABLE',
              versionName: res.latest.versionName,
              versionCode: res.latest.versionCode,
              packageUrl: res.latest.resolvedPackageUrl,
            },
            { nowMs },
          ).memory;
        })() : (checkAction === 'apply-fail') ? (() => {
          return applyAppUpdateOtaEvent(checking, { type: 'FAIL', message: res.error || '检查更新失败' }, { nowMs }).memory;
        })() : (checkAction === 'apply-up-to-date') ? (() => {
          return applyAppUpdateOtaEvent(checking, { type: 'CHECK_UP_TO_DATE' }, { nowMs }).memory;
        })() : (() => {
return base;
})();
});
    } catch (err) {
      ((manual) ? (() => {
        const msg = err instanceof Error ? err.message : String(err);
        setMacOtaMemory((prev) => applyAppUpdateOtaEvent(prev, { type: 'FAIL', message: msg }, { nowMs: Date.now() }).memory);
      })() : undefined);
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
    ((updater?.getStagedUpdate) ? (() => {
      void updater.getStagedUpdate().then((staged) => {
return (!staged) ? (() => { return; })() : (() => {
stagedVersionCodeRef.current = staged.versionCode;
const action = decideAppUpdateDeliveryAction({
          trigger: 'startup',
          suppressed: false,
          hasStagedReadyPackage: true,
          updateAvailable: true,
          alreadyDownloading: false,
        });
((action === 'prompt-staged-upgrade') ? (() => {
          setStagedStartupUpdate(staged);
        })() : undefined);
})();
}).catch(() => undefined);
    })() : undefined);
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
const createSyncClient = () => {
return (!relayAccount?.relayBaseUrl || !relayAccount?.accessToken) ? (() => { return null; })() : (() => {
return new RelayLayoutSyncClient({
      relayBaseUrl: relayAccount.relayBaseUrl,
      accessToken: relayAccount.accessToken,
    });
})();
};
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
  ): boolean => {
return (!prev) ? (() => { return false; })() : (prev.status !== next.status
      || prev.groupId !== next.groupId
      || prev.subscriberCount !== next.subscriberCount
      || prev.members.length !== next.members.length) ? (() => {
      return false;
    })() : (() => {
return prev.members.every((m, idx) => m.targetId === next.members[idx]?.targetId);
})();
};
const probeAllHostSharedGroups = useCallback((manual = false) => {
const currentHosts = hostsRef.current;
const currentDirServers = serverDirectoryServersRef.current;
const reachability = macDiagnosticsStore.getReachabilityByHost();
const resolveProbeHost = (host: Host): string | null => {
const candidates = [host.tailscaleHost?.trim(), host.bridgeHost?.trim()].filter(
        (v): v is string => Boolean(v),
      );
return (candidates.length === 0) ? (() => { return null; })() : (() => {
const reachable = candidates.find((ip) => reachability.get(ip.toLowerCase())?.ok === true);
return (reachable) ? (() => { return reachable; })() : (host.tailscaleHost?.trim()) ? (() => { return host.tailscaleHost.trim(); })() : (() => {
const first = candidates[0]!;
const obs = reachability.get(first.toLowerCase());
return (!manual && obs && !obs.ok) ? (() => { return null; })() : (() => {
return first;
})();
})();
})();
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
      .filter(({ probeHost, dirOnline }) => {
return (!probeHost) ? (() => { return false; })() : (manual) ? (() => { return true; })() : (() => {
return dirOnline || isLocalOrTailscale(probeHost);
})();
});
return (targets.length === 0) ? (() => { return; })() : (() => {
setHostSharedGroups((prev) => {
      let changed = false;
      const next = { ...prev };
      for (const { host } of targets) {
        ((!next[host.id]) ? (() => {
          next[host.id] = { status: 'loading', subscriberCount: 0, members: [], checkedAt: Date.now() };
          changed = true;
        })() : undefined);
      }
      return changed ? next : prev;
    });
for (const { host, probeHost } of targets) {
      void fetchHostRemoteWindowSharedGroup(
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
    }
})();
}, [probeHostKeySig]);
const hasEmptyHomePane = useMemo(
    () => workbench.workspace.panes.some((pane) => pane.tabs.every((t) => t.kind === 'empty') || pane.tabs.find((t) => t.id === pane.activeTabId)?.kind === 'empty'),
    [workbench.workspace.panes],
  );
useEffect(() => {
return (!hasEmptyHomePane) ? (() => { return; })() : (() => {
probeAllHostSharedGroups(false);
})();
}, [hasEmptyHomePane, probeAllHostSharedGroups]);
const handleRefreshCloudLayouts = async () => {
const client = createSyncClient();
return (!client) ? (() => {
      setLayoutSyncMessage('请先登录 ZTerm 账号。');
      return;
    })() : (async () => {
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
return (!relayAccount?.accessToken || !relayAccount?.relayBaseUrl) ? (() => { return; })() : (() => {
const client = new RelayLayoutSyncClient({
      relayBaseUrl: relayAccount.relayBaseUrl,
      accessToken: relayAccount.accessToken,
    });
let cancelled = false;
void client.listLayouts()
      .then((list) => {
        ((!cancelled) ? (() => { setCloudLayouts(list); })() : undefined);
      })
      .catch(() => {
        /* ignore background refresh failure; user can click manual refresh */
      });
return () => { cancelled = true; };
})();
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
    ((updated) ? (() => {
      setLayoutSyncMessage(`已将「${updated.name}」桌面排版设为 ${presentation}（恢复时生效）。`);
    })() : undefined);
  };
const handleUploadProfile = async (profileId: string, forceOverwrite = false) => {
const client = createSyncClient();
return (!client) ? (() => {
      setLayoutSyncMessage('请先登录 ZTerm 账号。');
      return;
    })() : (async () => {
const profile = layoutProfiles.find((p) => p.id === profileId);
return (!profile) ? (() => { return; })() : (async () => {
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
      for (let __policyOnce43 = (outcome.kind === 'conflict') ? 1 : 0; __policyOnce43-- > 0;) {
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
return (!client) ? (() => { return; })() : (async () => {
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
return (!existingLocal) ? (() => { return null; })() : (() => {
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
})();
},
        },
      );
      const conflictDownload = outcome as Extract<typeof outcome, { kind: 'conflict' }>;
      for (let __policyOnce44 = (outcome.kind === 'conflict') ? 1 : 0; __policyOnce44-- > 0;) {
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
return (!client || !target) ? (() => { return; })() : (async () => {
setLayoutSyncBusy(true);
try {
      const updated = await SYNCED_LAYOUT_RENAME_CLOUD_CHIP.run(
        { client, deviceId: 'mac-desktop' },
        { cloud: target, nextName },
      );
      setCloudLayouts((prev) => prev.map((item) => (item.id === cloudId ? updated : item)));
      const bound = layoutProfiles.find((p) => p.syncBinding?.cloudId === cloudId);
      ((bound) ? (() => {
        const renamed = renameMacLayoutProfile(layoutProfiles, bound.id, updated.name).profiles;
        const synced = updateMacLayoutProfileSyncBinding(renamed, bound.id, {
          cloudId: updated.id,
          lastSyncedVersion: updated.version,
          lastSyncedHash: updated.contentHash,
          syncedAt: Date.now(),
        });
        setLayoutProfiles(synced);
        saveMacLayoutProfiles(synced);
      })() : undefined);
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
return (!client || !target) ? (() => { return; })() : (async () => {
setLayoutSyncBusy(true);
try {
      await SYNCED_LAYOUT_DELETE_CLOUD_CHIP.run(
        { client },
        { cloudId, expectedVersion: target.version },
      );
      setCloudLayouts((prev) => prev.filter((item) => item.id !== cloudId));
      const bound = layoutProfiles.find((p) => p.syncBinding?.cloudId === cloudId);
      ((bound) ? (() => {
        const nextProfiles = updateMacLayoutProfileSyncBinding(layoutProfiles, bound.id, undefined);
        setLayoutProfiles(nextProfiles);
        saveMacLayoutProfiles(nextProfiles);
      })() : undefined);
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
      for (let __policyOnce47 = (route.routeAction === 'reject-no-storage' || route.routeAction === 'reject-missing-profile') ? 1 : 0; __policyOnce47-- > 0;) {
        setSharedWorkspaceStatus(route.statusMessage);
        return;
      }
      for (let __policyOnce48 = (route.routeAction === 'export-and-save-profile' && storage) ? 1 : 0; __policyOnce48-- > 0;) {
        const record = createWorkspaceRecordFromWorkbenchState(workbench, { windowId, hosts });
        saveWorkspaceProfile(storage!, exportMacWorkbenchProfile(record, hosts));
        setSharedWorkspaceStatus(route.statusMessage);
        return;
      }
      setRestoringSharedWorkspace(true);
      const restored = await restoreMacWorkbenchProfile(profile!, hosts, () => {
return (!window.ztermMac?.localTmux) ? (() => { throw new Error('Local tmux is unavailable.'); })() : (() => {
return window.ztermMac.localTmux.listSessions();
})();
});
      ((workbenchRef.current !== workbench) ? (() => { throw new Error('当前工作台在恢复期间已更改。'); })() : undefined);
      const next = { ...workbench, ...restored };
      setWorkbench({ ...next, ...ensureAppTabs(next) });
      setSharedWorkspaceStatus(route.statusMessage);
    } catch (error) {
      setSharedWorkspaceStatus(error instanceof Error ? error.message : String(error));
    } finally {
      ((action === 'restore') ? (() => { setRestoringSharedWorkspace(false); })() : undefined);
    }
  };
const handleRestoreLayoutProfile = (profileId: string) => {
const target = layoutProfiles.find((p) => p.id === profileId);
return (!target) ? (() => { return; })() : (() => {
const floatingAppTabs = target.appTabs.filter((tab) => tab.floating === true);
const dockedAppTabs = target.appTabs.filter((tab) => tab.floating !== true);
const mainAppTabs = dockedAppTabs.length > 0 ? dockedAppTabs : target.appTabs;
const activeMainTab = mainAppTabs.find((tab) => tab.id === target.activeAppTabId) ?? mainAppTabs[0];
const profileForMain = {
  ...target,
  appTabs: mainAppTabs,
  ...(activeMainTab ? { activeAppTabId: activeMainTab.id } : {}),
};
const nextWb = applyMacLayoutProfileToWorkbench(workbench, profileForMain);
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
return (shouldUnpauseAllOnLocalProfileRestore(true)) ? (() => {
      setPausedTabIds(new Set());
      setStartupRestoreItems([]);
      return;
    })() : (() => {
const items = extractRestorableItems(nextWb, hosts, appPreferences);
const restoreDisposition = decideMacShellRestoreDisposition(MAC_SHELL_RESTORE_DISPOSITION_TABLE,
      {
        restorableCount: items.length,
        shouldPrompt: items.length > 0 && shouldPromptStartupRestore(items, appPreferences),
        startupRestoreMode: appPreferences.startupRestoreMode,
      },
    );
((restoreDisposition === 'clear-empty-restore') ? (() => {
      setPausedTabIds(new Set());
      setStartupRestoreItems([]);
    })() : (() => { ((restoreDisposition === 'pause-all-and-prompt') ? (() => {
      setPausedTabIds(new Set(items.map((i) => i.tabId)));
      setStartupRestoreItems(items);
    })() : (() => { ((restoreDisposition === 'pause-all-silent') ? (() => {
      setPausedTabIds(new Set(items.map((i) => i.tabId)));
      setStartupRestoreItems([]);
    })() : (() => {
      setPausedTabIds(resolvePausedTabIds(items, new Set(items.filter((i) => i.defaultChecked).map((i) => i.tabId))));
      setStartupRestoreItems([]);
    })()); })()); })());
})();
})();
};
const handleUpdatePreferences = (next: MacAppPreferences) => {
    setAppPreferences(next);
    saveMacAppPreferences(next);
  };
const handleConfirmStartupRestore = (selectedTabIds: Set<string>, rememberAsDefault: boolean) => {
    ((rememberAsDefault) ? (() => {
      const nextItemAutoRestore = { ...appPreferences.itemAutoRestore };
      for (const item of startupRestoreItems) {
        nextItemAutoRestore[item.key] = selectedTabIds.has(item.tabId);
      }
      handleUpdatePreferences({
        ...appPreferences,
        itemAutoRestore: nextItemAutoRestore,
        lastConfirmedLayoutSignature: computeRestorableLayoutSignature(startupRestoreItems),
      });
    })() : undefined);
    setPausedTabIds(resolvePausedTabIds(startupRestoreItems, selectedTabIds));
    setStartupRestoreItems([]);
  };
const handleResumePausedTab = (tabId: string) => {
    setPausedTabIds((prev) => {
return (!prev.has(tabId)) ? (() => { return prev; })() : (() => {
const next = new Set(prev);
next.delete(tabId);
return next;
})();
});
  };
const handleLaunchTui = (serverId: string) => {
    const server = serverDirectoryProjection.servers.find((item) => item.id === serverId);
    const sessionName = server?.sessions[0]?.sessionName || 'main';
    handleOpenServerDirectorySession(serverId, sessionName, false);
  };
const handleLaunchStream = (serverId: string) => {
const server = serverDirectoryProjection.servers.find((item) => item.id === serverId);
return (!server) ? (() => { return; })() : (() => {
const host = hosts.find((h) => h.id === server.id || h.bridgeHost === parseEndpointHost(server.endpointLabel));
return (host) ? (() => {
      openUnifiedRemoteStream({
        ...toEditableHost(host),
        sessionName: '',
        authType: host.authType ?? 'none',
        tags: host.tags ?? [],
        pinned: host.pinned ?? false,
      }, host.id);
      return;
    })() : (() => {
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
})();
})();
};
const handleRefreshServerDirectoryServer = (serverId: string) => {
const server = serverDirectoryProjection.servers.find((item) => item.id === serverId);
return (!server) ? (() => {
      setServerRefreshStates((current) => ({
        ...current,
        [serverId]: {
          status: 'error',
          error: `Unknown Mac server: ${serverId}`,
          refreshedAt: Date.now(),
        },
      }));
      return;
    })() : (() => {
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
})();
};
const syncRelayHosts = useCallback((nextAccount: MacRelayAccountState) => {
    const projected = projectRelayDirectoryToHosts(nextAccount.directory);
    const knownHosts: Host[] = [...hostsRef.current];
    __policyT1: for (const item of projected) {
      const cs = item.streamControl?.currentState as { networkPriority?: unknown; networkPriorityUpdatedAtMs?: unknown } | undefined;
      ((cs && (cs.networkPriority === 'lan' || cs.networkPriority === 'wan')) ? (() => {
        const ts = typeof cs.networkPriorityUpdatedAtMs === 'number' ? cs.networkPriorityUpdatedAtMs : 0;
        ((ts > 0) ? (() => { applyGlobalNetworkPriorityLww(cs.networkPriority, ts); })() : undefined);
      })() : undefined);
      const existing = knownHosts.find(
        (h) =>
          (item.relayHostId && (h.relayHostId === item.relayHostId || h.daemonHostId === item.relayHostId))
          || (h.bridgeHost === item.bridgeHost && h.bridgePort === item.bridgePort)
          || Boolean(item.relayEndpointCandidates?.some((c) => c.host && c.host === h.bridgeHost && (c.port || DEFAULT_BRIDGE_PORT) === h.bridgePort)),
      );
      for (const __policyCond9 of [(existing)]) { for (let __policyOnce9 = __policyCond9 ? 1 : 0; __policyOnce9-- > 0;) {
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
          && sameStreamControl) ? 1 : 0; __policyOnce54-- > 0;) {
          continue __policyT1;
        }
        updateHost(liveExisting.id, nextUpdates);
        const existingIdx = knownHosts.findIndex((h) => h.id === liveExisting.id);
        ((existingIdx >= 0) ? (() => { knownHosts[existingIdx] = { ...liveExisting, ...nextUpdates }; })() : undefined);
      } for (let __policyElse9 = __policyCond9 ? 0 : 1; __policyElse9-- > 0;) {
        const added = addHost(item);
        ((added) ? (() => { knownHosts.push(added); })() : undefined);
      } }
    }
  }, [addHost, applyGlobalNetworkPriorityLww, updateHost]);
const hasRelaySession = Boolean(relayAccount?.accessToken);
useEffect(() => {
return (!isLoaded || !hasRelaySession) ? (() => { return undefined; })() : (() => {
const initialAccount = relayAccountRef.current;
((initialAccount) ? (() => { syncRelayHosts(initialAccount); })() : undefined);
let disposed = false;
const refreshNow = (force: boolean) => {
  const current = relayAccountRef.current;
  const hidden = !force && typeof document !== 'undefined' && document.visibilityState === 'hidden';
  ((!current?.accessToken || hidden || relayRefreshInFlightRef.current) ? undefined : (() => {
    relayRefreshInFlightRef.current = true;
    void refreshMacRelayAccount(current)
      .then((fresh) => {
        ((disposed) ? undefined : (() => {
          relayAccountRef.current = fresh;
          setRelayAccount(fresh);
          syncRelayHosts(fresh);
        })());
        return fetchGlobalNetworkPolicy(fresh);
      })
      .then((policy: GlobalNetworkPriorityPolicy | null) => {
        ((!disposed && policy) ? (() => {
          applyGlobalNetworkPriorityLww(policy.primaryNetwork, policy.updatedAtMs);
        })() : undefined);
      })
      .catch((err) => { console.warn('[MacAppShell] relay account refresh failed:', err); })
      .finally(() => {
        relayRefreshInFlightRef.current = false;
      });
  })());
};
refreshNow(true);
const onFocus = () => refreshNow(false);
const onVisibility = () => {
  ((typeof document !== 'undefined' && document.visibilityState === 'visible') ? (() => { refreshNow(false); })() : undefined);
};
const timer = window.setInterval(() => refreshNow(false), 15_000);
window.addEventListener('focus', onFocus);
document.addEventListener('visibilitychange', onVisibility);
return () => {
  disposed = true;
  window.clearInterval(timer);
  window.removeEventListener('focus', onFocus);
  document.removeEventListener('visibilitychange', onVisibility);
};
})();
}, [applyGlobalNetworkPriorityLww, hasRelaySession, isLoaded, syncRelayHosts]);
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
        sessionName: normalized.sessionName || (!connectAfterSave ? '__stream_host__' : ''),
        editingHostId,
        connectAfterSave: Boolean(connectAfterSave),
      },
    );
return (saveAction === 'reject-missing-endpoint') ? (() => {
      return;
    })() : (() => {
rememberTarget(normalized);
return (saveAction === 'update-host-and-open-connection' && editingHostId) ? (() => {
      updateHost(editingHostId, normalized);
      setWorkbench((current) => openConnectionInWorkbench(current, normalized, { persistedHostId: editingHostId }));
      return;
    })() : (saveAction === 'update-host-and-close-launcher' && editingHostId) ? (() => {
      updateHost(editingHostId, normalized);
      setWorkbench((current) => setLauncherOpen(current, false));
      return;
    })() : (() => {
const saved = addHost(normalized);
return (saveAction === 'create-host-and-open-connection') ? (() => {
      setWorkbench((current) => openConnectionInWorkbench(current, toEditableHost(saved), { persistedHostId: saved.id }));
      return;
    })() : (() => {
setWorkbench((current) => setLauncherOpen(current, false));
})();
})();
})();
};
const handleFloatPane = useCallback((paneId: string, info: {
    tab: MacWorkbenchTab;
    aspectRatio: number;
    contentWidth: number;
    contentHeight: number;
    orientation: FloatingContentOrientation;
  }) => {
  const portalOpened = openSameProcessFloatingPortal(
    info.tab,
    {
      title: info.tab.title || 'ZTerm Float',
      aspectRatio: info.aspectRatio,
      contentWidth: info.contentWidth,
      contentHeight: info.contentHeight,
    },
    () => setWorkbench((current) => detachFloatedTabFromWorkbench(current, paneId, info.tab.id)),
  );
  const detach = !portalOpened ? window.ztermMac?.windowManager?.detachPaneToFloatingWindow : undefined;
  return (!detach) ? undefined : (() => {
    const preparedTab = prepareTabForFloatingWindow(info.tab);
    void detach({
      tab: preparedTab,
      title: preparedTab.title || 'ZTerm Float',
      aspectRatio: info.aspectRatio,
      chromeHeight: FLOATING_CHROME_HEIGHT,
      preferredContentWidth: info.contentWidth,
      preferredContentHeight: info.contentHeight,
    }).then((res) => {
      return (!res?.ok) ? undefined : setWorkbench((current) => detachFloatedTabFromWorkbench(current, paneId, info.tab.id));
    });
  })();
}, [openSameProcessFloatingPortal]);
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
return (!group) ? (() => { return; })() : (() => {
const profile = syncedGroupToMacLayoutProfile(group, hosts);
const targetTab = profile.appTabs[0];
return (!targetTab) ? (() => { return; })() : (() => {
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
})();
})();
}, [cloudLayouts, hosts]);
const handleOpenHostSession = useCallback((host: Host, sessionName: string) => {
    const target = { ...toEditableHost(host), sessionName };
    rememberTarget(target);
    setWorkbench((current) => openConnectionInWorkbench(current, target, { persistedHostId: host.id, append: false }));
  }, [hosts]);
const shellLayout = resolveUiSurfaceLayout({
  platform: 'mac',
  surface: 'shell',
  presentation: windowDisplayState.floatingOrb
    ? 'floating-orb'
    : windowDisplayState.collapsed
      ? 'collapsed'
      : windowDisplayState.floating
        ? 'floating'
        : 'normal',
});
return (!isLoaded) ? (() => {
    return <div className="mac-shell-loading">Loading workspace…</div>;
  })() : (() => {
return (
    <div
      className="mac-shell-root"
      data-window-id={windowId}
      data-display-collapsed={windowDisplayState.collapsed ? 'true' : 'false'}
      data-floating={windowDisplayState.floating ? 'true' : 'false'}
      data-floating-orb={windowDisplayState.floatingOrb ? 'true' : 'false'}
      data-highlighted={highlightFlashing ? 'true' : 'false'}
      style={highlightFlashing ? { outline: '3px solid #6366f1', outlineOffset: -3, boxShadow: 'inset 0 0 0 3px rgba(99, 102, 241, 0.45)' } : undefined}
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
              ((e.dataTransfer.types.includes('application/x-zterm-pane-tab')) ? (() => {
                e.preventDefault();
                e.dataTransfer.dropEffect = 'move';
                ((!tabBarDragOver) ? (() => { setTabBarDragOver(true); })() : undefined);
              })() : undefined);
            }}
            onDragLeave={() => setTabBarDragOver(false)}
            onDrop={(e) => {
setTabBarDragOver(false);
const raw = e.dataTransfer.getData('application/x-zterm-pane-tab');
return (!raw) ? (() => { return; })() : (() => {
e.preventDefault();
try {
                const payload = JSON.parse(raw) as { sourcePaneId?: string; sourceTabId?: string };
                ((payload.sourcePaneId && payload.sourceTabId) ? (() => {
                  setWorkbench((current) => promoteTabToAppTab(current, payload.sourcePaneId!, payload.sourceTabId!));
                })() : undefined);
              } catch {
              }
})();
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
                  onClick={() => switchWindow(appTab.id)}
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
                        ((next) ? (() => { setWorkbench((current) => renameAppTab(current, appTab.id, next)); })() : undefined);
                      }}
                      onKeyDown={(e) => {
                        ((e.key === 'Enter' || e.key === 'Escape') ? (() => {
                          e.preventDefault();
                          const next = e.key === 'Enter' ? renamingAppTabTitle.trim() : '';
                          setRenamingAppTabId(null);
                          ((next) ? (() => { setWorkbench((current) => renameAppTab(current, appTab.id, next)); })() : undefined);
                        })() : undefined);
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
                  {appTabView.appTabs.length > 1 || appTab.workspace.panes.some((p) => p.tabs.some((t) => t.kind !== 'empty')) ? (
                    <button
                      type="button"
                      aria-label={`Close ${appTab.title}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        explicitUserTabCloseRef.current = true;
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
            className="mac-secondary-button"
            type="button"
            data-testid="mac-server-drawer-toggle"
            aria-expanded={serverDrawerOpen}
            title="展开或收起服务器目录与网络策略抽屉"
            onClick={() => {
              setSettingsMenuOpen(false);
              setServerDrawerOpen((v) => !v);
            }}
          >
            <span className="mac-action-label">主机</span>
            <span aria-hidden="true" style={{ fontSize: 9, opacity: 0.75 }}>▾</span>
          </button>
        </div>

        <span className="mac-topbar-divider" aria-hidden="true" />

        <div className="mac-topbar-zone mac-topbar-zone--tools">
          <button
            className="mac-secondary-button"
            type="button"
            data-testid="mac-files-button"
            aria-label="文件浏览"
            title="本机与远端文件浏览 (Files)"
            onClick={() => {
              setSettingsMenuOpen(false);
                        openFiles();
            }}
          >
            <MinimalIcon name="folder" /><span className="mac-action-label">文件</span>
            <span className="mac-sr-only">Files</span>
          </button>
          <button
            className="mac-secondary-button"
            type="button"
            data-testid="mac-file-hub-button"
            onClick={() => {
              ((transferHubOpen && transferHubRequestedTab?.tab === 'file') ? (() => {
                setTransferHubOpen(false);
              })() : (() => {
                openTransferHubTab('file');
              })());
            }}
            aria-label="统一中转站"
            title="全局文字 · 全局图片 · 中转文件 (非模态可拖拽到任意面板)"
          >
            <span className="mac-action-label">中转</span>
          </button>
          <button
            className="mac-secondary-button"
            type="button"
            data-testid="mac-clipboard-hub-button"
            onClick={() => {
              ((transferHubOpen && transferHubRequestedTab?.tab === 'text') ? (() => {
                setTransferHubOpen(false);
              })() : (() => {
                openTransferHubTab('text');
              })());
            }}
            aria-label="剪贴板与快捷短语"
            title="本机/共享剪贴板与快捷短语"
          >
            <span className="mac-action-label">剪贴板</span>
          </button>
          <button
            className={windowDisplayState.alwaysOnTop ? 'mac-primary-button' : 'mac-secondary-button'}
            type="button"
            data-testid="mac-window-pin-button"
            title={windowDisplayState.alwaysOnTop ? '当前窗口已置顶，点击取消置顶' : '将当前窗口钉在最前'}
            aria-pressed={Boolean(windowDisplayState.alwaysOnTop)}
            onClick={() => handleToggleFloatingPinOnTop()}
          >
            <span className="mac-action-label">{windowDisplayState.alwaysOnTop ? '已钉最前' : '钉最前'}</span>
          </button>
          <button
            className="mac-secondary-button"
            type="button"
            data-testid="mac-window-float-button"
            title={windowDisplayState.floating ? '解除浮窗并恢复常规窗口' : '切换为紧凑浮窗模式'}
            aria-pressed={Boolean(windowDisplayState.floating)}
            onClick={() => handleToggleWindowFloating()}
          >
            <span className="mac-action-label">{windowDisplayState.floating ? '解浮' : '浮窗'}</span>
          </button>
          <button
            className="mac-secondary-button"
            type="button"
            data-testid="mac-window-orb-button"
            title="一键缩成悬浮球，点击立即展开回到原位"
            onClick={() => handleToggleFloatingOrb(true)}
          >
            <span className="mac-action-label">缩球</span>
          </button>
          <button
            className="mac-secondary-button"
            type="button"
            data-testid="mac-window-collapse-button"
            title="收起成当前屏幕顶部悬浮小按钮，再次点击即可放大还原"
            onClick={handleToggleWindowCollapse}
          >
            <span className="mac-action-label">收起</span>
          </button>
          <button
            className="mac-secondary-button"
            type="button"
            data-testid="mac-window-fit-display-button"
            title="按当前所在屏幕工作区尺寸放回铺满"
            onClick={handleFitWindowToDisplay}
          >
            <span className="mac-action-label">铺满</span>
          </button>
          <button
            className="mac-secondary-button"
            type="button"
            data-testid="mac-window-fullscreen-button"
            title={windowDisplayState.fullScreen ? '退出全屏并还原到当前屏幕' : '将本窗口在本屏幕进入全屏'}
            onClick={() => handleSetWindowFullScreen()}
          >
            <span className="mac-action-label">{windowDisplayState.fullScreen ? '退全屏' : '全屏'}</span>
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
              setSettingsMenuOpen((v) => !v);
            }}
          >
            <MinimalIcon name="settings" />
          </button>
        </div>
      </header>
      <div
        data-testid="mac-server-drawer-overlay"
        style={{
          position: 'fixed',
          top: 38,
          left: 8,
          zIndex: 1320,
          maxHeight: 'calc(100vh - 48px)',
          display: serverDrawerOpen && !windowDisplayState.collapsed ? 'flex' : 'none',
          boxShadow: '0 18px 44px rgba(0, 0, 0, 0.48)',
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
return (!onlineServer) ? (() => { return hosts[0] ?? null; })() : (() => {
return hosts.find((h) => h.id === onlineServer.id || h.bridgeHost === parseEndpointHost(onlineServer.endpointLabel)) ?? hosts[0] ?? null;
})();
})()}
            platform={platform}
            splitVisible={splitVisible}
            runtimeRegistry={runtimeRegistry}
            bridgeSettings={bridgeSettings}
            externalRetainedStreamScopes={floatingPortalStreamScopes}
            pausedTabIds={pausedTabIds}
            onResumePausedTab={handleResumePausedTab}
            onBindPaneHost={handleBindPaneHost}
            onSplitAndBindPaneHost={handleSplitAndBindPaneHost}
            onOpenFiles={openFiles}
            onOpenTransferHub={() => setTransferHubOpen(true)}
            globalNetworkPriority={globalNetworkPriority}
            onGlobalNetworkPriorityChange={handleGlobalNetworkPriorityChange}
            onRegisterPaneDelivery={handleRegisterPaneDelivery}
            onOpenConnectionLauncher={openLauncher}
            onToggleConnectionHub={() => setConnectionHubOpen((prev) => !prev)}
            connectionHubOpen={connectionHubOpen}
            windowFullScreen={windowDisplayState.fullScreen}
            onSetWindowFullScreen={handleSetWindowFullScreen}
            onFloatPane={handleFloatPane}
            isFloatingWindow={Boolean(windowDisplayState.floating && !windowDisplayState.collapsed)}
            floatingPinnedOnTop={Boolean(windowDisplayState.alwaysOnTop)}
            floatingAspectLabel={activeContentAspect?.label ?? null}
            onToggleFloatingPinOnTop={handleToggleFloatingPinOnTop}
            onMinimizeFloatingToOrb={() => handleToggleFloatingOrb(true)}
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
            onOpenHostInFloatingPortal={handleOpenHostInFloatingPortal}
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
      >
        <button
          className="mac-secondary-button mac-toolbar-tooltip-btn"
          type="button"
          data-testid="mac-save-layout-button"
          data-tooltip="保存当前窗口全部机器的串流组合与终端布局"
          title="保存当前窗口全部机器的串流组合与终端布局"
          onClick={() => {
            const store = workspaceStoreRef.current;
            ((store) ? (() => {
              const previousRecord = store.load(windowId);
              store.save(createWorkspaceRecordFromWorkbenchState(workbench, { windowId, hosts, previousRecord }));
            })() : undefined);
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
                  downloadAndInstall: () => {
return (!macOtaMemory.packageUrl) ? (() => { return; })() : (() => {
const updater = (window.ztermMac as {
                      appUpdate?: {
                        installUpdate: (url: string) => Promise<{ ok: boolean; error?: string }>;
                        onProgress?: (listener: (p: MacOtaProgressSample) => void) => () => void;
                      };
                    } | undefined)?.appUpdate;
return (!updater) ? (() => { return; })() : (() => {
const startRes = applyAppUpdateOtaEvent(macOtaMemory, { type: 'DOWNLOAD_START' }, { nowMs: Date.now() });
return (startRes.refusedReason) ? (() => { return; })() : (() => {
setMacOtaMemory(startRes.memory);
setMacOtaProgressLabel('连接下载…');
const offProgress = updater.onProgress?.((p) => {
return (p.phase !== 'downloading'
                        && p.phase !== 'extracting'
                        && p.phase !== 'installing'
                        && p.phase !== 'restarting') ? (() => {
                        return;
                      })() : (() => {
const projection = decideMacShellOtaProgress(MAC_SHELL_OTA_PROGRESS_TABLE,
                        {
                          phase: p.phase,
                          percent: p.percent,
                          receivedBytes: p.receivedBytes,
                        },
                      );
const nowMs = Date.now();
setMacOtaProgressLabel(projection.label);
((projection.fsmEventKind === 'DOWNLOAD_PROGRESS' && projection.percent !== null) ? (() => {
                        setMacOtaMemory((prev) =>
                          applyAppUpdateOtaEvent(
                            prev,
                            { type: 'DOWNLOAD_PROGRESS', percent: projection.percent! },
                            { nowMs },
                          ).memory,
                        );
                      })() : (() => { ((projection.fsmEventKind === 'DOWNLOAD_COMPLETE'
                        || projection.fsmEventKind === 'EXTRACT_COMPLETE'
                        || projection.fsmEventKind === 'INSTALL_COMPLETE') ? (() => {
                        const kind = projection.fsmEventKind;
                        setMacOtaMemory((prev) =>
                          applyAppUpdateOtaEvent(prev, { type: kind }, { nowMs }).memory,
                        );
                      })() : undefined); })());
})();
});
void updater.installUpdate(macOtaMemory.packageUrl).then((res) => {
                      offProgress?.();
                      ((!res.ok) ? (() => {
                        setMacOtaMemory((prev) => applyAppUpdateOtaEvent(prev, { type: 'FAIL', message: res.error || '更新失败' }, { nowMs: Date.now() }).memory);
                      })() : undefined);
                    }).catch((err: unknown) => {
                      offProgress?.();
                      const msg = err instanceof Error ? err.message : String(err);
                      setMacOtaMemory((prev) => applyAppUpdateOtaEvent(prev, { type: 'FAIL', message: msg }, { nowMs: Date.now() }).memory);
                    });
})();
})();
})();
},
                };
                ((otaView.action) ? (() => { otaActionHandlers[otaView.action]?.(); })() : undefined);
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
            ((res?.ok && Array.isArray(res.instances)) ? (() => { setWindowInstances(res.instances); })() : undefined);
          });
        }}
        onApplyWindowLayoutPreset={(targetWindowId, preset) => {
          void window.ztermMac?.windowManager?.applyLayoutPreset?.(targetWindowId, preset).then((res) => {
            ((res?.ok && Array.isArray(res.instances)) ? (() => { setWindowInstances(res.instances); })() : undefined);
          });
        }}
        onCreateWindowOnDisplay={(displayId, layoutPreset) => {
          void window.ztermMac?.windowManager?.createWindowOnDisplay?.(displayId, layoutPreset).then((res) => {
            ((res?.ok && Array.isArray(res.displays)) ? (() => { setLocalDisplays(res.displays); })() : undefined);
            void refreshLocalDisplays();
          });
        }}
        onCloseProjectedDisplay={(displayId) => {
          void window.ztermMac?.windowManager?.closeProjectedDisplay?.(displayId).then((res) => {
            ((res?.ok && Array.isArray(res.displays)) ? (() => { setLocalDisplays(res.displays); })() : undefined);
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
return (fileBrowserOpen && activeRuntime) ? (() => {
          return (
            <FileTransferSheet
              open
              remoteCwd=""
              onClose={() => setFileBrowserOpen(false)}
              sendJson={(msg) => activeRuntime.sendRawJson(msg)}
              onFileTransferMessage={(handler) => activeRuntime.onServerMessage?.((msg) => handler(msg)) ?? activeRuntime.onFileTransferMessage(handler)}
            />
          );
        })() : (() => {
return (
          <MacFileBrowserPanel
            open={fileBrowserOpen}
            onClose={() => setFileBrowserOpen(false)}
          />
        );
})();
})()}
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
return (handler) ? (() => {
            handler.deliverText(text);
            return true;
          })() : (activeRuntimeKey) ? (() => {
            runtimeRegistry.sendInput(activeRuntimeKey, text);
            return true;
          })() : (() => {
return false;
})();
}}
        onDeliverImage={(pngBase64) => {
const handler = getActivePaneDelivery();
return (!handler) ? (() => { return false; })() : (handler.canDeliverImage === false) ? (() => { return false; })() : (() => {
handler.deliverImage(pngBase64);
return true;
})();
}}
        onDeliverFile={(item) => {
const handler = getActivePaneDelivery();
return (!handler) ? (() => { return false; })() : (() => {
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
})();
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
        }}
        onRefresh={async () => {
return (!relayAccount) ? (() => { return; })() : (async () => {
const next = await refreshMacRelayAccount(relayAccount);
setRelayAccount(next);
syncRelayHosts(next);
})();
}}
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
            background: 'rgba(15, 23, 42, 0.92)',
            color: '#f8fafc',
            border: '1px solid rgba(148, 163, 184, 0.32)',
            borderRadius: 999,
            padding: '6px 14px',
            fontSize: 12,
            boxShadow: '0 8px 24px rgba(0, 0, 0, 0.35)',
            pointerEvents: 'none',
            whiteSpace: 'nowrap',
          }}
        >
          {shellNotice}
        </div>
      ) : null}
      <MacFloatingPortalHost
        portals={floatingPortals}
        hosts={hosts}
        runtimeRegistry={runtimeRegistry}
        bridgeSettings={bridgeSettings}
        onDockBack={handleDockBackFloatingPortal}
        onClosePortal={handleCloseFloatingPortal}
        dockingBackIdsRef={dockingBackIdsRef}
      />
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
              explicitUserTabCloseRef.current = true;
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
              borderRadius: 16,
              background: '#161b22',
              color: '#f0f6fc',
              border: '1px solid rgba(255,255,255,0.12)',
              padding: 20,
              display: 'flex',
              flexDirection: 'column',
              gap: 12,
            }}
          >
            <div style={{ fontSize: 18, fontWeight: 700 }}>新版本已就绪</div>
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
                  ((updater) ? (() => {
                    void updater.installUpdate(pkgUrl);
                  })() : undefined);
                }}
                style={{ padding: '8px 16px', borderRadius: 10, border: 'none', background: '#2563eb', color: '#ffffff', fontWeight: 600, cursor: 'pointer' }}
              >
                立即升级并重启
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
})();
}
