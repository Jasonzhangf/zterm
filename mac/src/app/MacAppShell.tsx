import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { macDiagnosticsStore } from './remote-window/MacNetworkDiagnostics';
import {
  applyAppUpdateOtaEvent,
  buildBridgeServerPresetIdentityId,
  createInitialAppUpdateOtaMemory,
  createStorageSchemaTable,
  formatBridgeEndpoint,
  formatBridgeSessionTarget,
  projectOtaButtonView,
  resolveDefaultBrowserStorage,
  setDefaultBridgeServer,
  upsertBridgeServer,
  type AppUpdateOtaMemory,
  type BridgeSettings,
  type BridgeSettingsWriteResult,
  type EditableHost,
  type Host,
  type PanePlatform,
  DEFAULT_BRIDGE_PORT,
  MAX_WORKSPACE_PANES,
} from '@zterm/shared';
import { loadWorkspaceProfile, saveWorkspaceProfile } from '@zterm/shared/workspace/workspace-profile';
import { exportMacWorkbenchProfile, restoreMacWorkbenchProfile } from './workspace/workbench-profile';
import { ConnectionLauncher } from '../components/ConnectionLauncher';
import { ClipboardDrawer } from '../components/ClipboardDrawer';
import { FileHubDrawer } from '../components/FileHubDrawer';
import { FileTransferSheet } from '../components/FileTransferSheet';
import { MacFileBrowserPanel } from './file-browser/MacFileBrowserPanel';
import { MacPaneWorkbench } from './MacPaneWorkbench';
import {
  createMacRuntimeRegistry,
  type MacRuntimeEnsureTarget,
  type MacRuntimeRegistry,
} from './runtime/MacRuntimeRegistry';
import {
  buildMacServerDirectorySessionKey,
  fetchMacServerDirectoryLiveSessionSnapshot,
  projectMacServerDirectory,
  resolveMacServerDirectoryOpenIntent,
  type MacServerDirectoryLiveSessionSnapshot,
  type MacServerDirectoryRefreshState,
} from './server-directory/MacServerDirectory';
import { MacServerDirectoryRail } from './server-directory/MacServerDirectoryRail';
import {
  loginMacRelayAccount,
  projectRelayDirectoryToHosts,
  readMacRelayAccount,
  refreshMacRelayAccount,
  writeMacRelayAccount,
  type MacRelayAccountState,
} from './server-directory/MacRelayAccount';
import { MacRelayLoginModal } from './server-directory/MacRelayLoginModal';
import {
  activateAppTab,
  activateTab,
  appendEmptyAppTab,
  closeAppTab,
  createInitialWorkbenchState,
  ensureAppTabs,
  listWorkbenchRuntimeKeys,
  openConnectionInWorkbench,
  renameAppTab,
  createRemoteStreamTab,
  createWebTab,
  openLocalTmuxInWorkbench,
  resolveActiveTab,
  resolveLocalTmuxSessionName,
  resolveTabTarget,
  resolveTabRuntimeKey,
  setLauncherOpen,
  setPaneContentTab,
  splitActivePaneRight,
  splitActivePaneWithTab,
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
  resolveDefaultMacLayoutProfile,
  resolvePausedTabIds,
  saveMacAppPreferences,
  saveMacLayoutProfiles,
  setDefaultMacLayoutProfile,
  shouldPromptStartupRestore,
  upsertMacLayoutProfile,
  type MacAppPreferences,
  type MacLayoutProfile,
  type MacRestorableItem,
} from './workspace/layout-profile-operator';
import { MacSettingsMenu } from './workspace/MacSettingsMenu';
import { MacStartupRestoreModal } from './workspace/MacStartupRestoreModal';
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
interface MacAppShellProps {
  windowId?: string;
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
  if (plan.action === 'admit-local-tmux' && tab && runtimeKey) {
    return { kind: 'local-tmux', runtimeKey, sessionName, title: tab.title };
  }
  if ((plan.action === 'admit-remote-control-only' || plan.action === 'admit-remote-terminal') && runtimeKey && target && plan.connectionPlane) {
    return { kind: 'remote', runtimeKey, target, connectionPlane: plan.connectionPlane };
  }
  return null;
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
      if (!target || seen.has(target.runtimeKey)) {
        return;
      }
      seen.add(target.runtimeKey);
      targets.push(target);
    });
  });
  return targets;
}
function recordAlphaP0RuntimeEnsureDecision(target: MacRuntimeEnsureTarget, connect: boolean) {
  if (typeof window === 'undefined') {
    return;
  }
  const smoke = (window as any).__ztermAlphaSmoke;
  if (!smoke || typeof smoke !== 'object') {
    return;
  }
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
function resolveWorkbenchOpenSessionKeys(workbench: MacWorkbenchState, hosts: Host[]) {
  const sessionKeys = new Set<string>();
  workbench.workspace.panes.forEach((pane) => {
    pane.tabs.forEach((tab) => {
      if (tab.kind !== 'connection') {
        return;
      }
      const target = resolveTabTarget(tab, hosts);
      if (!target) {
        return;
      }
      const serverId = buildBridgeServerPresetIdentityId(target.bridgeHost, target.bridgePort, (target as Host).daemonHostId || (target as Host).relayHostId);
      sessionKeys.add(buildMacServerDirectorySessionKey(serverId, target.sessionName));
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
  if (injected) {
    return injected;
  }
  const store = createBrowserWorkspaceStore();
  if (!store) {
    return createInitialWorkbenchState();
  }
  return createWorkbenchStateFromWorkspaceRecord(store.load(windowId), hosts);
}
const MAC_APP_TABS_LAYOUT_PREFIX = 'zterm:mac-app-tabs-layout:v1:';
function sanitizeRestoredAppTabs(appTabs: NonNullable<MacWorkbenchState['appTabs']>): NonNullable<MacWorkbenchState['appTabs']> {
  return appTabs.map((appTab) => ({
    ...appTab,
    workspace: {
      ...appTab.workspace,
      panes: appTab.workspace.panes.map((pane) => ({
        ...pane,
        tabs: pane.tabs.map((tab) => (
          tab.kind === 'remote-stream'
            ? {
                ...tab,
                remoteStreamSlot: undefined,
                remoteStreamMode: tab.remoteStreamMode === 'fullscreen-app' ? undefined : tab.remoteStreamMode,
              }
            : tab
        )),
      })),
    },
  }));
}
function createMacAppTabsLayoutCell(windowId: string) {
  return createStorageSchemaTable({
    layout: {
      kind: 'custom',
      key: `${MAC_APP_TABS_LAYOUT_PREFIX}${windowId}`,
      fallback: null as { appTabs: MacWorkbenchState['appTabs']; activeAppTabId?: string } | null,
      parse: (raw) => {
        if (!raw) return null;
        const parsed = JSON.parse(raw) as { appTabs?: MacWorkbenchState['appTabs']; activeAppTabId?: string };
        if (!Array.isArray(parsed?.appTabs) || parsed.appTabs.length === 0) return null;
        return { appTabs: sanitizeRestoredAppTabs(parsed.appTabs), activeAppTabId: parsed.activeAppTabId };
      },
      serialize: (value) => (value ? JSON.stringify(value) : null),
    },
  }).layout;
}
function loadMacAppTabsLayout(windowId: string): { appTabs: MacWorkbenchState['appTabs']; activeAppTabId?: string } | null {
  return createMacAppTabsLayoutCell(windowId).read();
}
function saveMacAppTabsLayout(windowId: string, workbench: MacWorkbenchState): void {
  createMacAppTabsLayoutCell(windowId).write(ensureAppTabs(workbench));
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
  if (workspaceStoreRef.current === null) {
    workspaceStoreRef.current = createBrowserWorkspaceStore();
  }
  const [layoutProfiles, setLayoutProfiles] = useState<MacLayoutProfile[]>(() => loadMacLayoutProfiles());
  const [appPreferences, setAppPreferences] = useState<MacAppPreferences>(() => loadMacAppPreferences());
  const [settingsMenuOpen, setSettingsMenuOpen] = useState(false);
  const [workbench, setWorkbench] = useState<MacWorkbenchState>(() => {
    const initial = createInitialWorkbenchForWindow(windowId, hosts, props.__initialWorkbench);
    const base = { ...initial, ...ensureAppTabs(initial) };
    if (props.__initialWorkbench) return base;
    const profiles = loadMacLayoutProfiles();
    const prefs = loadMacAppPreferences();
    const defaultProfile = resolveDefaultMacLayoutProfile(profiles, prefs);
    if (defaultProfile && defaultProfile.appTabs.length > 0) {
      return applyMacLayoutProfileToWorkbench(base, defaultProfile);
    }
    const savedTabs = loadMacAppTabsLayout(windowId);
    if (!savedTabs?.appTabs?.length) return base;
    const active = savedTabs.appTabs.find((t) => t.id === savedTabs.activeAppTabId) ?? savedTabs.appTabs[0]!;
    return {
      ...base,
      workspace: active.workspace,
      paneTreeRoot: active.paneTreeRoot,
      appTabs: savedTabs.appTabs,
      activeAppTabId: active.id,
    };
  });
  const [pausedTabIds, setPausedTabIds] = useState<Set<string>>(() => {
    if (props.__initialWorkbench) return new Set();
    const prefs = loadMacAppPreferences();
    const profiles = loadMacLayoutProfiles();
    const base = createInitialWorkbenchForWindow(windowId, hosts);
    const defaultProfile = resolveDefaultMacLayoutProfile(profiles, prefs);
    const initialWb = defaultProfile ? applyMacLayoutProfileToWorkbench(base, defaultProfile) : base;
    const items = extractRestorableItems(initialWb, hosts, prefs);
    const disposition = decideMacShellRestoreDisposition(MAC_SHELL_RESTORE_DISPOSITION_TABLE,
      {
        restorableCount: items.length,
        shouldPrompt: shouldPromptStartupRestore(items, prefs),
        startupRestoreMode: prefs.startupRestoreMode,
      },
    );
    if (disposition === 'clear-empty-restore') return new Set();
    if (disposition === 'pause-all-and-prompt' || disposition === 'pause-all-silent') {
      return new Set(items.map((i) => i.tabId));
    }
    return resolvePausedTabIds(items, new Set(items.filter((i) => i.defaultChecked).map((i) => i.tabId)));
  });
  const [startupRestoreItems, setStartupRestoreItems] = useState<MacRestorableItem[]>(() => {
    if (props.__initialWorkbench) return [];
    const prefs = loadMacAppPreferences();
    const profiles = loadMacLayoutProfiles();
    const base = createInitialWorkbenchForWindow(windowId, hosts);
    const defaultProfile = resolveDefaultMacLayoutProfile(profiles, prefs);
    const initialWb = defaultProfile ? applyMacLayoutProfileToWorkbench(base, defaultProfile) : base;
    const items = extractRestorableItems(initialWb, hosts, prefs);
    return shouldPromptStartupRestore(items, prefs) ? items : [];
  });
  const [fileBrowserOpen, setFileBrowserOpen] = useState(false);
  const [fileHubOpen, setFileHubOpen] = useState(false);
  const [clipboardDrawerOpen, setClipboardDrawerOpen] = useState(false);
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
  const [appTabMenu, setAppTabMenu] = useState<{ appTabId: string; left: number; top: number } | null>(null);
  const [renamingAppTabId, setRenamingAppTabId] = useState<string | null>(null);
  const [renamingAppTabTitle, setRenamingAppTabTitle] = useState('');
  const [selectedServerId, setSelectedServerId] = useState<string | null>(null);
  const [tabBarDragOver, setTabBarDragOver] = useState(false);
  const [layoutSavedToast, setLayoutSavedToast] = useState(false);
  const [macOtaMemory, setMacOtaMemory] = useState<AppUpdateOtaMemory>(() => createInitialAppUpdateOtaMemory(''));
  const [macOtaProgressLabel, setMacOtaProgressLabel] = useState<string>('');
  const [serverLiveSessions, setServerLiveSessions] = useState<Record<string, MacServerDirectoryLiveSessionSnapshot>>({});
  const [serverRefreshStates, setServerRefreshStates] = useState<Record<string, MacServerDirectoryRefreshState>>({});
  const [, setRuntimeEnsureRevision] = useState(0);
  useEffect(() => {
    if (props.__workbenchSetter) {
      props.__workbenchSetter(setWorkbench);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const runtimeRegistryRef = useRef<MacRuntimeRegistry | null>(null);
  if (!runtimeRegistryRef.current) {
    runtimeRegistryRef.current = createMacRuntimeRegistry();
  }
  const runtimeRegistry = runtimeRegistryRef.current;
  const previousRuntimeKeysRef = useRef<Set<MacRuntimeKey>>(new Set());
  const activeTab = useMemo(() => resolveActiveTab(workbench), [workbench]);
  const appTabView = useMemo(() => ensureAppTabs(workbench), [workbench]);
  const switchWindow = (id: string) => setWorkbench(current => activateAppTab(current, id));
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
    openSessionKeys,
    selectedServerId,
  }), [bridgeSettings, hosts, openSessionKeys, relayAccount?.directory?.devices, selectedServerId, serverLiveSessions, serverRefreshStates]);
  useEffect(() => {
    const off = (window as unknown as { ztermMac?: { menu?: { onNewTab?: (cb: () => void) => () => void } } })
      .ztermMac?.menu?.onNewTab?.(() => {
        setWorkbench((current) => appendEmptyAppTab(current));
      });
    return () => { off?.(); };
  }, []);
  useEffect(() => {
    if (!appTabMenu) return;
    const dismiss = () => setAppTabMenu(null);
    window.addEventListener('pointerdown', dismiss);
    return () => window.removeEventListener('pointerdown', dismiss);
  }, [appTabMenu]);
  useEffect(() => {
    if (props.__initialWorkbench) {
      return;
    }
    const store = workspaceStoreRef.current;
    if (!store) {
      return;
    }
    const previousRecord = store.load(windowId);
    store.save(createWorkspaceRecordFromWorkbenchState(workbench, {
      windowId,
      hosts,
      previousRecord,
    }));
    saveMacAppTabsLayout(windowId, workbench);
  }, [hosts, props.__initialWorkbench, windowId, workbench]);
  useEffect(() => () => runtimeRegistry.dispose(), [runtimeRegistry]);
  const visibleStreamRuntimeKeys = useMemo(() => {
    const keys = new Set<MacRuntimeKey>();
    workbench.workspace.panes.forEach((pane) => {
      const tab = pane.tabs.find((t) => t.id === pane.activeTabId) ?? pane.tabs[0];
      if (tab?.kind === 'remote-stream' && !pausedTabIds.has(tab.id)) {
        const key = resolveTabRuntimeKey(tab, hosts);
        if (key) keys.add(key);
      }
    });
    return keys;
  }, [hosts, pausedTabIds, workbench.workspace.panes]);
  useEffect(() => {
    let createdAny = false;
    const activeTabPaused = Boolean(activeTab && pausedTabIds.has(activeTab.id));
    runtimeEnsureTargets.forEach((target) => {
      if (!runtimeRegistry.getRuntime(target.runtimeKey)) {
        createdAny = true;
      }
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
      if (!liveRuntimeKeys.has(runtimeKey)) {
        runtimeRegistry.releaseRuntime(runtimeKey);
      }
    });
    previousRuntimeKeysRef.current = liveRuntimeKeys;
    if (createdAny) {
      setRuntimeEnsureRevision((r) => r + 1);
    }
  }, [activeRuntimeEnsureTarget, activeTab, liveRuntimeKeys, pausedTabIds, runtimeEnsureTargets, runtimeRegistry, visibleStreamRuntimeKeys]);
  useEffect(() => {
    if (activeRuntimeKey && !liveRuntimeKeys.has(activeRuntimeKey)) {
      runtimeRegistry.setActiveRuntimeKey(null);
      return;
    }
    runtimeRegistry.setActiveRuntimeKey(activeRuntimeKey);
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
    if (intent.persistedHostId) {
      updateHost(intent.persistedHostId, { lastConnected: Date.now() });
    }
    rememberTarget(intent.target);
    setWorkbench((current) => openConnectionInWorkbench(current, intent.target, {
      persistedHostId: intent.persistedHostId,
      append,
    }));
  };
  const upsertDirectoryServerHost = (server: (typeof serverDirectoryProjection.servers)[number], patch: { name?: string; pinned?: boolean }) => {
    if (server.primaryHostId) {
      updateHost(server.primaryHostId, patch);
      return;
    }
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
  };
  const handleTogglePinServer = (serverId: string, pinned: boolean) => {
    const server = serverDirectoryProjection.servers.find((item) => item.id === serverId);
    if (server) upsertDirectoryServerHost(server, { pinned });
  };
  const handleRenameServer = (serverId: string, nextName: string) => {
    const server = serverDirectoryProjection.servers.find((item) => item.id === serverId);
    if (!server) return;
    setBridgeSettings((current) => upsertBridgeServer(current, {
      name: nextName, targetHost: server.targetHost, targetPort: server.targetPort, authToken: server.authToken,
    }));
    upsertDirectoryServerHost(server, { name: nextName });
  };
  const openUnifiedRemoteStream = (target: EditableHost, persistedHostId?: string) => {
    setWorkbench((current) => openRemoteStreamAsAppTab(current, target, hosts, persistedHostId));
  };
  const handleBindPaneHost = (paneId: string, host: Host, mode: 'tui' | 'remote-stream' | 'web') => {
    const target = toEditableHost(host);
    const persisted = rememberTarget(target);
    if (persisted?.ok === false) throw persisted.error;
    if (mode === 'remote-stream' || mode === 'web') {
      setWorkbench((current) => setPaneContentTab(
        current,
        paneId,
        createRemoteStreamTab(target, host.id, mode === 'web' ? { preferredTargetKind: 'browser' } : undefined),
      ));
      return;
    }
    setWorkbench((current) => {
      const focused = { ...current, workspace: { ...current.workspace, activePaneId: paneId } };
      return openConnectionInWorkbench(focused, target, { persistedHostId: host.id, append: false });
    });
  };
  const runMacUpdateCheck = useCallback(async (manual = false) => {
    const updater = (window.ztermMac as {
      appUpdate?: {
        checkForUpdates: () => Promise<{
          status: 'up-to-date' | 'update-available' | 'error';
          currentVersionName: string;
          latest?: { versionName: string; resolvedPackageUrl: string };
          error?: string;
        }>;
      };
    } | undefined)?.appUpdate;
    if (!updater) return;
    if (manual) {
      setMacOtaMemory((prev) => applyAppUpdateOtaEvent(prev, { type: 'CHECK_START' }, { nowMs: Date.now() }).memory);
    }
    try {
      const res = await updater.checkForUpdates();
      const nowMs = Date.now();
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
        if (checkAction === 'apply-check-available' && res.latest) {
          return applyAppUpdateOtaEvent(
            checking,
            {
              type: 'CHECK_AVAILABLE',
              versionName: res.latest.versionName,
              versionCode: 0,
              packageUrl: res.latest.resolvedPackageUrl,
            },
            { nowMs },
          ).memory;
        }
        if (checkAction === 'apply-fail') {
          return applyAppUpdateOtaEvent(checking, { type: 'FAIL', message: res.error || '检查更新失败' }, { nowMs }).memory;
        }
        if (checkAction === 'apply-up-to-date') {
          return applyAppUpdateOtaEvent(checking, { type: 'CHECK_UP_TO_DATE' }, { nowMs }).memory;
        }
        return base;
      });
    } catch (err) {
      if (manual) {
        const msg = err instanceof Error ? err.message : String(err);
        setMacOtaMemory((prev) => applyAppUpdateOtaEvent(prev, { type: 'FAIL', message: msg }, { nowMs: Date.now() }).memory);
      }
    }
  }, []);
  useEffect(() => {
    void runMacUpdateCheck(false);
    const timer = window.setInterval(() => {
      void runMacUpdateCheck(false);
    }, 30 * 60 * 1000);
    return () => window.clearInterval(timer);
  }, [runMacUpdateCheck]);
  const handleSaveLayoutProfile = (name: string) => {
    const { profiles: nextProfiles } = upsertMacLayoutProfile(layoutProfiles, name, workbench);
    setLayoutProfiles(nextProfiles);
    saveMacLayoutProfiles(nextProfiles);
    saveMacAppTabsLayout(windowId, workbench);
    setLayoutSavedToast(true);
    window.setTimeout(() => setLayoutSavedToast(false), 2000);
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
      if (route.routeAction === 'reject-no-storage' || route.routeAction === 'reject-missing-profile') {
        setSharedWorkspaceStatus(route.statusMessage);
        return;
      }
      if (route.routeAction === 'export-and-save-profile' && storage) {
        const record = createWorkspaceRecordFromWorkbenchState(workbench, { windowId, hosts });
        saveWorkspaceProfile(storage, exportMacWorkbenchProfile(record, hosts));
        setSharedWorkspaceStatus(route.statusMessage);
        return;
      }
      setRestoringSharedWorkspace(true);
      const restored = await restoreMacWorkbenchProfile(profile!, hosts, () => {
        if (!window.ztermMac?.localTmux) throw new Error('Local tmux is unavailable.');
        return window.ztermMac.localTmux.listSessions();
      });
      if (workbenchRef.current !== workbench) throw new Error('当前工作台在恢复期间已更改。');
      const next = { ...workbench, ...restored };
      setWorkbench({ ...next, ...ensureAppTabs(next) });
      setSharedWorkspaceStatus(route.statusMessage);
    } catch (error) {
      setSharedWorkspaceStatus(error instanceof Error ? error.message : String(error));
    } finally {
      if (action === 'restore') setRestoringSharedWorkspace(false);
    }
  };
  const handleRestoreLayoutProfile = (profileId: string) => {
    const target = layoutProfiles.find((p) => p.id === profileId);
    if (!target) return;
    const nextWb = applyMacLayoutProfileToWorkbench(workbench, target);
    setWorkbench(nextWb);
    const items = extractRestorableItems(nextWb, hosts, appPreferences);
    const restoreDisposition = decideMacShellRestoreDisposition(MAC_SHELL_RESTORE_DISPOSITION_TABLE,
      {
        restorableCount: items.length,
        shouldPrompt: items.length > 0 && shouldPromptStartupRestore(items, appPreferences),
        startupRestoreMode: appPreferences.startupRestoreMode,
      },
    );
    if (restoreDisposition === 'clear-empty-restore') {
      setPausedTabIds(new Set());
      setStartupRestoreItems([]);
    } else if (restoreDisposition === 'pause-all-and-prompt') {
      setPausedTabIds(new Set(items.map((i) => i.tabId)));
      setStartupRestoreItems(items);
    } else if (restoreDisposition === 'pause-all-silent') {
      setPausedTabIds(new Set(items.map((i) => i.tabId)));
      setStartupRestoreItems([]);
    } else {
      setPausedTabIds(resolvePausedTabIds(items, new Set(items.filter((i) => i.defaultChecked).map((i) => i.tabId))));
      setStartupRestoreItems([]);
    }
  };
  const handleUpdatePreferences = (next: MacAppPreferences) => {
    setAppPreferences(next);
    saveMacAppPreferences(next);
  };
  const handleConfirmStartupRestore = (selectedTabIds: Set<string>, rememberAsDefault: boolean) => {
    if (rememberAsDefault) {
      const nextItemAutoRestore = { ...appPreferences.itemAutoRestore };
      for (const item of startupRestoreItems) {
        nextItemAutoRestore[item.key] = selectedTabIds.has(item.tabId);
      }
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
    setPausedTabIds((prev) => {
      if (!prev.has(tabId)) return prev;
      const next = new Set(prev);
      next.delete(tabId);
      return next;
    });
  };
  const handleLaunchTui = (serverId: string) => {
    const server = serverDirectoryProjection.servers.find((item) => item.id === serverId);
    const sessionName = server?.sessions[0]?.sessionName || 'main';
    handleOpenServerDirectorySession(serverId, sessionName, false);
  };
  const handleLaunchStream = (serverId: string) => {
    const server = serverDirectoryProjection.servers.find((item) => item.id === serverId);
    if (!server) return;
    const host = hosts.find((h) => h.id === server.id || h.bridgeHost === server.endpointLabel.split(':')[0]);
    if (host) {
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
  };
  const handleRefreshServerDirectoryServer = (serverId: string) => {
    const server = serverDirectoryProjection.servers.find((item) => item.id === serverId);
    if (!server) {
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
    for (const item of projected) {
      const existing = hosts.find(
        (h) =>
          (item.relayHostId && (h.relayHostId === item.relayHostId || h.daemonHostId === item.relayHostId))
          || (h.bridgeHost === item.bridgeHost && h.bridgePort === item.bridgePort)
          || Boolean(item.relayEndpointCandidates?.some((c) => c.host && c.host === h.bridgeHost && (c.port || DEFAULT_BRIDGE_PORT) === h.bridgePort)),
      );
      if (existing) {
        updateHost(existing.id, {
          name: item.name,
          bridgeHost: item.bridgeHost || existing.bridgeHost,
          bridgePort: item.bridgePort || existing.bridgePort,
          authToken: item.authToken || existing.authToken,
          transportMode: item.transportMode || existing.transportMode || 'auto',
          relayDeviceId: item.relayDeviceId,
          relayHostId: item.relayHostId,
          daemonHostId: item.daemonHostId,
          relayEndpointCandidates: item.relayEndpointCandidates,
        });
      } else {
        addHost(item);
      }
    }
  };
  useEffect(() => {
    if (!isLoaded || !relayAccount) return;
    syncRelayHosts(relayAccount);
    void refreshMacRelayAccount(relayAccount)
      .then((fresh) => {
        setRelayAccount(fresh);
        syncRelayHosts(fresh);
      })
      .catch((err) => { console.warn('[MacAppShell] relay account refresh failed:', err); });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isLoaded]);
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
    if (saveAction === 'reject-missing-endpoint') {
      return;
    }
    rememberTarget(normalized);
    if (saveAction === 'update-host-and-open-connection' && editingHostId) {
      updateHost(editingHostId, normalized);
      setWorkbench((current) => openConnectionInWorkbench(current, normalized, { persistedHostId: editingHostId }));
      return;
    }
    if (saveAction === 'update-host-and-close-launcher' && editingHostId) {
      updateHost(editingHostId, normalized);
      setWorkbench((current) => setLauncherOpen(current, false));
      return;
    }
    const saved = addHost(normalized);
    if (saveAction === 'create-host-and-open-connection') {
      setWorkbench((current) => openConnectionInWorkbench(current, toEditableHost(saved), { persistedHostId: saved.id }));
      return;
    }
    setWorkbench((current) => setLauncherOpen(current, false));
  };
  if (!isLoaded) {
    return <div className="mac-shell-loading">Loading workspace…</div>;
  }
  return (
    <div className="mac-shell-root" data-window-id={windowId}>
      <header className="mac-shell-header mac-tab-strip" data-split-visible={splitVisible ? 'true' : 'false'}>
        <button
          className="mac-secondary-button"
          type="button"
          data-testid="mac-settings-button"
          title="项目设置、默认配置与布局 Profile"
          aria-label="布局与设置"
          aria-expanded={settingsMenuOpen}
          onClick={() => {
            setFileBrowserOpen(false);
            setSettingsMenuOpen(v => !v);
          }}
        >
          <MinimalIcon name="settings" /><span className="mac-action-label">布局与设置</span>
        </button>
        <button
          className="mac-secondary-button"
          type="button"
          onClick={() => setWorkbench(current => splitActivePaneRight(current))}
          disabled={workbench.workspace.panes.length >= MAX_WORKSPACE_PANES}
          aria-label="向右分屏"
          title="Split pane right"
        >
          <MinimalIcon name="split" /><span className="mac-action-label">Split</span>
        </button>
        <button
          className="mac-secondary-button"
          type="button"
          data-testid="mac-file-hub-button"
          onClick={() => {
            setFileBrowserOpen(false);
            setSettingsMenuOpen(false);
            setFileHubOpen(true);
          }}
          aria-label="文件中转站"
          title="跨端文件中转站 (T2S Hub)"
        >
          <span className="mac-action-label">中转站</span>
        </button>
        <button
          className="mac-secondary-button"
          type="button"
          data-testid="mac-clipboard-hub-button"
          onClick={() => {
            setFileBrowserOpen(false);
            setSettingsMenuOpen(false);
            setFileHubOpen(false);
            setClipboardDrawerOpen(true);
          }}
          aria-label="剪贴板与快捷短语"
          title="本机/共享剪贴板与快捷短语"
        >
          <span className="mac-action-label">剪贴板</span>
        </button>
        <div
          data-testid="mac-app-tab-bar"
          onDragOver={(e) => {
            if (e.dataTransfer.types.includes('application/x-zterm-pane-tab')) {
              e.preventDefault();
              e.dataTransfer.dropEffect = 'move';
              if (!tabBarDragOver) setTabBarDragOver(true);
            }
          }}
          onDragLeave={() => setTabBarDragOver(false)}
          onDrop={(e) => {
            setTabBarDragOver(false);
            const raw = e.dataTransfer.getData('application/x-zterm-pane-tab');
            if (!raw) return;
            e.preventDefault();
            try {
              const payload = JSON.parse(raw) as { sourcePaneId?: string; sourceTabId?: string };
              if (payload.sourcePaneId && payload.sourceTabId) {
                setWorkbench((current) => promoteTabToAppTab(current, payload.sourcePaneId!, payload.sourceTabId!));
              }
            } catch {
            }
          }}
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 4,
            flex: 1,
            minWidth: 0,
            overflowX: 'auto',
            borderRadius: 8,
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
                      if (next) setWorkbench((current) => renameAppTab(current, appTab.id, next));
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === 'Escape') {
                        e.preventDefault();
                        const next = e.key === 'Enter' ? renamingAppTabTitle.trim() : '';
                        setRenamingAppTabId(null);
                        if (next) setWorkbench((current) => renameAppTab(current, appTab.id, next));
                      }
                    }}
                    style={{
                      width: Math.max(80, renamingAppTabTitle.length * 8 + 16),
                      background: 'var(--shell-panelSurface)',
                      color: 'var(--shell-panelText)',
                      border: '1px solid currentColor',
                      borderRadius: 4,
                      padding: '1px 5px',
                      fontSize: 12,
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
                      fontSize: 12,
                      lineHeight: 1,
                    }}
                  >
                    ×
                  </button>
                ) : null}
              </div>
            );
          })}
        </div>
        <button
          className="mac-secondary-button"
          type="button"
          data-testid="mac-app-tab-add"
          aria-label="新建标签页"
          title="新建标签页 (Cmd+T)"
          onClick={() => setWorkbench((current) => appendEmptyAppTab(current))}
        >
          +
        </button>
        <select
          className="mac-window-chooser"
          aria-label="切换窗口"
          title="切换窗口"
          value={appTabView.activeAppTabId}
          onChange={event => switchWindow(event.currentTarget.value)}
        >
          {appTabView.appTabs.map((tab, index) => (
            <option key={tab.id} value={tab.id}>{index + 1} · {tab.title}</option>
          ))}
        </select>
      </header>
      <main className="mac-workspace-main">
        <section className="mac-terminal-stage">
          <MacPaneWorkbench
            workbench={workbench}
            setWorkbench={setWorkbench}
            hosts={hosts}
            preferredHost={(() => {
              const onlineServer = serverDirectoryProjection.servers.find(
                (s) => s.id === serverDirectoryProjection.selectedServerId,
              ) ?? serverDirectoryProjection.servers.find((s) => s.sessions.length > 0)
                ?? serverDirectoryProjection.servers[0];
              if (!onlineServer) return hosts[0] ?? null;
              return hosts.find((h) => h.id === onlineServer.id || h.bridgeHost === onlineServer.endpointLabel.split(':')[0]) ?? hosts[0] ?? null;
            })()}
            platform={platform}
            splitVisible={splitVisible}
            runtimeRegistry={runtimeRegistry}
            bridgeSettings={bridgeSettings}
            pausedTabIds={pausedTabIds}
            onResumePausedTab={handleResumePausedTab}
            onBindPaneHost={handleBindPaneHost}
            onOpenFiles={openFiles}
            onOpenConnectionLauncher={openLauncher}
          />
        </section>
      </main>
      <MacSettingsMenu
        open={settingsMenuOpen}
        onClose={() => setSettingsMenuOpen(false)}
        profiles={layoutProfiles}
        preferences={appPreferences}
        relayUsername={relayAccount?.username ?? null}
        onSaveProfile={handleSaveLayoutProfile}
        onSharedWorkspace={handleSharedWorkspace}
        sharedWorkspaceStatus={sharedWorkspaceStatus}
        restoringSharedWorkspace={restoringSharedWorkspace}
        onRestoreProfile={handleRestoreLayoutProfile}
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
          className="mac-secondary-button"
          type="button"
          data-testid="mac-save-layout-button"
          onClick={() => {
            const store = workspaceStoreRef.current;
            if (store) {
              const previousRecord = store.load(windowId);
              store.save(createWorkspaceRecordFromWorkbenchState(workbench, { windowId, hosts, previousRecord }));
            }
            const defaultProfile = resolveDefaultMacLayoutProfile(layoutProfiles, appPreferences);
            handleSaveLayoutProfile(defaultProfile?.name || '默认布局');
          }}
        >
          {layoutSavedToast ? '✓ 已保存' : '保存布局'}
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
                    if (!macOtaMemory.packageUrl) return;
                    const updater = (window.ztermMac as {
                      appUpdate?: {
                        installUpdate: (url: string) => Promise<{ ok: boolean; error?: string }>;
                        onProgress?: (listener: (p: MacOtaProgressSample) => void) => () => void;
                      };
                    } | undefined)?.appUpdate;
                    if (!updater) return;
                    const startRes = applyAppUpdateOtaEvent(macOtaMemory, { type: 'DOWNLOAD_START' }, { nowMs: Date.now() });
                    if (startRes.refusedReason) return;
                    setMacOtaMemory(startRes.memory);
                    setMacOtaProgressLabel('连接下载…');
                    const offProgress = updater.onProgress?.((p) => {
                      if (
                        p.phase !== 'downloading'
                        && p.phase !== 'extracting'
                        && p.phase !== 'installing'
                        && p.phase !== 'restarting'
                      ) {
                        return;
                      }
                      const projection = decideMacShellOtaProgress(MAC_SHELL_OTA_PROGRESS_TABLE,
                        {
                          phase: p.phase,
                          percent: p.percent,
                          receivedBytes: p.receivedBytes,
                        },
                      );
                      const nowMs = Date.now();
                      setMacOtaProgressLabel(projection.label);
                      if (projection.fsmEventKind === 'DOWNLOAD_PROGRESS' && projection.percent !== null) {
                        setMacOtaMemory((prev) =>
                          applyAppUpdateOtaEvent(
                            prev,
                            { type: 'DOWNLOAD_PROGRESS', percent: projection.percent! },
                            { nowMs },
                          ).memory,
                        );
                      } else if (
                        projection.fsmEventKind === 'DOWNLOAD_COMPLETE'
                        || projection.fsmEventKind === 'EXTRACT_COMPLETE'
                        || projection.fsmEventKind === 'INSTALL_COMPLETE'
                      ) {
                        const kind = projection.fsmEventKind;
                        setMacOtaMemory((prev) =>
                          applyAppUpdateOtaEvent(prev, { type: kind }, { nowMs }).memory,
                        );
                      }
                    });
                    void updater.installUpdate(macOtaMemory.packageUrl).then((res) => {
                      offProgress?.();
                      if (!res.ok) {
                        setMacOtaMemory((prev) => applyAppUpdateOtaEvent(prev, { type: 'FAIL', message: res.error || '更新失败' }, { nowMs: Date.now() }).memory);
                      }
                    }).catch((err: unknown) => {
                      offProgress?.();
                      const msg = err instanceof Error ? err.message : String(err);
                      setMacOtaMemory((prev) => applyAppUpdateOtaEvent(prev, { type: 'FAIL', message: msg }, { nowMs: Date.now() }).memory);
                    });
                  },
                };
                if (otaView.action) otaActionHandlers[otaView.action]?.();
              }}
              title={otaView.tooltip}
              style={otaView.tone === 'info' && otaView.action === 'downloadAndInstall' ? { borderColor: 'currentColor' } : undefined}
            >
              {otaView.label}
            </button>
          );
        })()}
      </MacSettingsMenu>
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
        if (fileBrowserOpen && activeRuntime) {
          return (
            <FileTransferSheet
              open
              remoteCwd=""
              onClose={() => setFileBrowserOpen(false)}
              sendJson={(msg) => activeRuntime.sendRawJson(msg)}
              onFileTransferMessage={(handler) => activeRuntime.onServerMessage?.((msg) => handler(msg)) ?? activeRuntime.onFileTransferMessage(handler)}
            />
          );
        }
        return (
          <MacFileBrowserPanel
            open={fileBrowserOpen}
            onClose={() => setFileBrowserOpen(false)}
          />
        );
      })()}
      <FileHubDrawer
        open={fileHubOpen}
        onClose={() => setFileHubOpen(false)}
      />
      <ClipboardDrawer
        open={clipboardDrawerOpen}
        onClose={() => setClipboardDrawerOpen(false)}
        hasActiveRemoteTarget={Boolean(activeRuntimeKey)}
        onSendTextToRemote={(text) => {
          if (activeRuntimeKey) {
            runtimeRegistry.sendInput(activeRuntimeKey, text);
          }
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
          if (!relayAccount) return;
          const next = await refreshMacRelayAccount(relayAccount);
          setRelayAccount(next);
          syncRelayHosts(next);
        }}
        onLogout={() => {
          writeMacRelayAccount(null);
          setRelayAccount(null);
        }}
      />
      {appTabMenu ? (
        <div
          className="mac-pane-context-menu"
          data-testid="mac-app-tab-context-menu"
          style={{
            left: `min(${appTabMenu.left}px, 100vw - var(--menu-width) - 4px)`,
            top: `min(${appTabMenu.top}px, 100vh - 104px)`,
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
    </div>
  );
}
