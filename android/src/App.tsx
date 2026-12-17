import {
  canSessionSendConnectedControl,
  generateWorkspaceId,
  isSessionOpenRuntimeEntry,
} from '@zterm/shared';
import { rememberPlayingStream } from './pages/connections-page-helpers';
/**
 * App - 主应用入口
 * 只负责页面级切换与跨页 orchestration。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { MutableRefObject } from 'react';
import { Capacitor } from '@capacitor/core';
import {
  parseConnectionConfigShareLink,
  usePermissionChecklist,
} from '@zterm/shared';
import { createAndroidPermissionChecklistAdapter } from './lib/android-permission-checklist';
import { buildAppRootContainerStyle, useAppThemeCssVars } from './pages/useAppThemeCssVars';
import { useAppDebugSnapshot } from './pages/useAppDebugSnapshot';
import { useAppUrlAndNotificationListeners } from './pages/useAppUrlAndNotificationListeners';
import { AppOverlaysAndPickers } from './pages/AppOverlaysAndPickers';
import { SessionProvider, useSession } from './contexts/SessionContext';
import { useAppUpdate } from './hooks/useAppUpdate';
import { useScreenOrientationLock } from './hooks/useScreenOrientationLock';
import { useConfigExport } from './hooks/useConfigExport';
import { useBridgeSettingsStorage } from './hooks/useBridgeSettingsStorage';
import { buildBridgeTargetFromHost, type BridgeTarget } from './lib/session-picker';
import { useHostStorage } from './hooks/useHostStorage';
import { useQuickActionStorage } from './hooks/useQuickActionStorage';
import { useShortcutActionStorage } from './hooks/useShortcutActionStorage';
import { useRemoteWindowShortcutStorage } from './hooks/useRemoteWindowShortcutStorage';
import { useShortcutFrequencyStorage } from './hooks/useShortcutFrequencyStorage';
import { useSessionDraftStorage } from './hooks/useSessionDraftStorage';
import { useSessionHistoryStorage } from './hooks/useSessionHistoryStorage';
import { useOpenTabRuntime } from './hooks/useOpenTabRuntime';
import { useSessionOpenActions } from './hooks/useSessionOpenActions';
import { useAppPageState } from './hooks/useAppPageState';
import { useTerminalShellActions } from './hooks/useTerminalShellActions';
import { useRelayDeviceStream } from './hooks/useRelayDeviceStream';
import { buildVerificationSessionTarget, useVerificationSessionOpen, type VerificationSessionOpenOptions } from './hooks/useVerificationSessionOpen';
import { updateBridgeSettingsTerminalWidthMode } from './lib/terminal-width-mode-manager';
import { upsertBridgeServer } from './lib/bridge-settings';
import {
  type ZtermVerificationDownloadTarget,
} from './lib/zterm-verification-queue';
import { applyTraversalRelaySettings } from './lib/traversal-relay-client';
import { APP_VERSION, APP_VERSION_CODE } from './lib/app-version';
import {
  isDagpipeNativeCapable,
  runDagpipePhase6Control,
  runDagpipePhase6Composition,
} from './lib/dagpipe-native-client';
import { useFileBrowserSessionPortOwner } from './lib/plugin-file-browser/file-browser-session-port';
import { buildAppUpdateManifestCandidates } from './lib/app-update-relay-manifest';
import type { AppUpdateManifestCandidate, AppUpdateRouteSnapshot } from './lib/app-update';
import { openConnectionsPage, openTerminalPage } from './lib/page-state';
import { WorkspaceTabStrip } from './pages/WorkspaceTabStrip';
import { ConnectionsPage } from './pages/ConnectionsPage';
import { FileHubDrawer } from './pages/FileHubDrawer';
import {
  isAndroidShareIntentSupported,
  ShareIntent,
  type SharedIntentPayload,
} from './plugins/ShareIntentPlugin';
import { ConnectionPropertiesPage } from './pages/ConnectionPropertiesPage';
import { SettingsPage } from './pages/SettingsPage';
import { TerminalPage } from './pages/TerminalPage';
import { useWorkspaceBook, type WorkspaceStreamSelection } from './hooks/useWorkspaceBook';
import { workspaceStreamHost, workspaceStreamSelection } from './lib/workspace-persistence';
import { useWorkspaceEditor } from './hooks/useWorkspaceEditor';
import { useWorkspaceEditorBack } from './hooks/useWorkspaceEditorBack';
import { WorkspaceLayoutEditor } from './pages/WorkspaceLayoutEditor';
import { WorkspaceControlsProvider, WorkspaceControls } from './components/terminal/WorkspaceControls';
import { projectHomeSavedConnections } from './lib/home-connection-projection';
import type { Host, TerminalWidthMode } from './lib/types';
import { useBackgroundLiveSessionHandoff } from './hooks/useOpenTabLifecycleEffects';
import { useAttachmentNotifications } from './hooks/useAttachmentNotifications';
import { buildTransportTargetKey } from './lib/session-transport-runtime';
import { createNetworkIdentityRuntime } from './lib/network-identity';
import { readNativeNetworkIdentitySnapshot } from './plugins/NetworkIdentityPlugin';
import { projectNetworkIdentitySnapshotError, type NetworkIdentityRuntime } from './lib/network-identity';
import { createPluginHost } from './lib/plugin-host/plugin-host-runtime';
import { NetworkIdentityCapabilityPlugin } from './lib/plugin-host/network-identity-capability-plugin';
import { DebugConsoleUiPlugin } from './lib/plugin-host/debug-console-ui-plugin';
import { SessionDrawerUiPlugin } from './lib/plugin-host/session-drawer-ui-plugin';
import { FileBrowserUiPlugin } from './lib/plugin-host/file-browser-ui-plugin';
import { SettingsUpdateUiPlugin } from './lib/plugin-host/settings-update-ui-plugin';
import { RemoteWindowUiPlugin } from './lib/plugin-host/remote-window-ui-plugin';
import { QuickBarUiPlugin } from './lib/plugin-host/quickbar-ui-plugin';
import { TerminalShellUiPlugin } from './lib/plugin-host/terminal-shell-ui-plugin';
import type { PluginHost } from './lib/plugin-host/plugin-host-runtime';
import { ClientCompositionRoot } from './lib/composition-root/client-composition-root';
import { createControlCommand } from '@zterm/shared/terminal/control-contract';
import { ClientControlCenter } from './lib/control-center/client-control-center';
import { PluginHostControlNode } from './lib/plugin-host/plugin-host-control-node';
import {
  DEBUG_CONSOLE_UI_SLOT_ID,
  type TerminalDebugOverlayProps,
  type TerminalDebugOverlaySlot,
} from './lib/plugin-debug-console/debug-console-contract';
import {
  SESSION_DRAWER_UI_SLOT_ID,
  type SessionDrawerUiProps,
  type TerminalSessionDrawerSlot,
} from './lib/plugin-session-drawer/session-drawer-contract';
import {
  FILE_BROWSER_UI_SLOT_ID,
  type FileBrowserUiProps,
  type TerminalFileBrowserSlot,
} from './lib/plugin-file-browser/file-browser-contract';
import {
  SETTINGS_UPDATE_UI_SLOT_ID,
  type SettingsUpdateUiProps,
  type SettingsUpdateUiSlot,
} from './lib/plugin-settings-update/settings-update-contract';
import {
  REMOTE_WINDOW_UI_SLOT_ID,
  type RemoteWindowUiProps,
  type TerminalRemoteWindowSlot,
} from './lib/plugin-remote-window/remote-window-contract';
import {
  QUICKBAR_UI_SLOT_ID,
  type QuickBarUiProps,
  type TerminalQuickBarSlot,
} from './lib/plugin-quickbar/quickbar-contract';
import {
  TERMINAL_SHELL_UI_SLOT_ID,
  type TerminalShellUiProps,
  type TerminalShellUiSlot,
} from './lib/plugin-terminal-shell/terminal-shell-contract';

interface AppContentProps {
  initialStream?: WorkspaceStreamSelection;
  bridgeSettings: ReturnType<typeof useBridgeSettingsStorage>['settings'];
  setBridgeSettings: ReturnType<typeof useBridgeSettingsStorage>['setSettings'];
  appForegroundActive?: boolean;
  onForegroundActiveChange?: (active: boolean) => void;
  onForegroundResume?: (reason: 'visibilitychange' | 'resume' | 'appStateChange') => void;
  latestSessionHostsRef?: MutableRefObject<Host[] | undefined>;
  networkIdentity?: NetworkIdentityRuntime;
  renderDebugConsole?: TerminalDebugOverlaySlot['render'];
  renderSessionDrawer?: TerminalSessionDrawerSlot['render'];
  renderFileBrowser?: TerminalFileBrowserSlot['render'];
  renderSettingsUpdate?: SettingsUpdateUiSlot['render'];
  renderRemoteWindow?: TerminalRemoteWindowSlot['render'];
  renderQuickBar?: TerminalQuickBarSlot['render'];
  renderTerminalShell?: TerminalShellUiSlot['render'];
}


export function AppContent({
  initialStream,
  bridgeSettings,
  setBridgeSettings,
  appForegroundActive = true,
  onForegroundActiveChange,
  onForegroundResume,
  latestSessionHostsRef,
  networkIdentity,
  renderDebugConsole,
  renderSessionDrawer,
  renderFileBrowser,
  renderSettingsUpdate,
  renderRemoteWindow,
  renderQuickBar,
  renderTerminalShell,
}: AppContentProps) {
  const focusHomeSettings = useRef(false);
  const workspacePickerOriginRef = useRef<{ workspaceId: string; paneId: string; hostId?: string } | null>(null);
  const [pendingPaneAttachIntent, setPendingPaneAttachIntent] = useState<{ sessionIds: string[]; paneId: string; nonce: number } | null>(null);
  const [fileHubOpen, setFileHubOpen] = useState(false);
  const [pendingSharedPayload, setPendingSharedPayload] = useState<SharedIntentPayload | null>(null);
  useEffect(() => {
    if (!isAndroidShareIntentSupported()) return;
    let disposed = false;
    void ShareIntent.getPendingShare()
      .then((res) => {
        if (!disposed && res?.share) {
          setPendingSharedPayload(res.share);
          setFileHubOpen(true);
        }
      })
      .catch(() => undefined);
    const handlePromise = ShareIntent.addListener('shareReceived', (payload) => {
      if (disposed) return;
      setPendingSharedPayload(payload);
      setFileHubOpen(true);
    });
    return () => {
      disposed = true;
      void handlePromise.then((h) => h.remove()).catch(() => undefined);
    };
  }, []);
  const appUpdateRouteRef = useRef<AppUpdateRouteSnapshot | undefined>(undefined);
  const appUpdateManifestCandidatesRef = useRef<AppUpdateManifestCandidate[]>([]);
  const [appDialog, setAppDialog] = useState<{
    tone: 'info' | 'success' | 'warning' | 'error';
    title: string;
    message: string;
    confirmLabel?: string;
    cancelLabel?: string;
    showCancel?: boolean;
    onConfirm?: () => void;
  } | null>(null);
  const openSettingsPageRef = useRef<(() => void) | null>(null);
  const permissionChecklistAdapter = useMemo(
    () => createAndroidPermissionChecklistAdapter(),
    [],
  );
  const permissionChecklist = usePermissionChecklist(permissionChecklistAdapter);
  const reportBridgeSettingsPersistenceFailure = useCallback((error: unknown) => {
    console.error('[App] Failed to persist bridge settings:', error);
    setAppDialog({
      tone: 'error',
      title: '设置保存失败',
      message: error instanceof Error ? error.message : String(error),
    });
  }, [setAppDialog]);
  const persistBridgeSettings = useCallback<typeof setBridgeSettings>((next) => {
    const result = setBridgeSettings(next);
    if (!result || !result.ok) {
      reportBridgeSettingsPersistenceFailure(
        result?.error || new Error('桥接设置持久化未返回结果'),
      );
    }
    return result;
  }, [reportBridgeSettingsPersistenceFailure, setBridgeSettings]);
  const reportRelayAuthenticationInvalidated = useCallback((reason: string) => {
    setAppDialog({
      tone: 'warning',
      title: '账号已登出',
      message: reason?.trim()
        ? `中继账号登录状态已失效（${reason.trim()}），外部 WebRTC 与远程设备暂不可用，请前往设置重新登录。`
        : '中继账号登录状态已失效，外部 WebRTC 与远程设备暂不可用，请前往设置重新登录。',
      confirmLabel: '去登录',
      cancelLabel: '稍后',
      showCancel: true,
      onConfirm: () => {
        openSettingsPageRef.current?.();
      },
    });
  }, []);
  const { relayDevices, refreshControlDirectory } = useRelayDeviceStream({
    bridgeSettings,
    setBridgeSettings,
    onPersistenceError: reportBridgeSettingsPersistenceFailure,
    onAuthenticationInvalidated: reportRelayAuthenticationInvalidated,
  });
  const handleForegroundResumeAfterControlRefresh = useCallback((reason: 'visibilitychange' | 'resume' | 'appStateChange') => {
    void refreshControlDirectory('foreground-resume');
    onForegroundResume?.(reason);
  }, [onForegroundResume, refreshControlDirectory]);
  useEffect(() => {
    const onPipChange = (event: Event) => {
      const active = Boolean((event as CustomEvent<{ active?: boolean }>).detail?.active);
      if (!active) {
        onForegroundActiveChange?.(true);
        handleForegroundResumeAfterControlRefresh('resume');
      }
    };
    window.addEventListener('zterm-pip-change', onPipChange);
    return () => window.removeEventListener('zterm-pip-change', onPipChange);
  }, [handleForegroundResumeAfterControlRefresh, onForegroundActiveChange]);
  const {
    preferences: appUpdatePreferences,
    latestManifest,
    availableManifest,
    checking: updateChecking,
    installing: updateInstalling,
    lastError: updateError,
    updateStage,
    runtimeVersionCode,
    hasNewVersion,
    otaButtonView,
    hasUpdateIgnorePolicy,
    setPreferences: setAppUpdatePreferences,
    checkForUpdates,
    dismissAvailableManifest,
    skipCurrentVersion,
    ignoreUntilManualCheck,
    resetIgnorePolicy,
    startBackgroundUpdate,
    installReadyUpdate,
    dismissReadyUpdate,
    backgroundDownload,
    readyUpdatePromptVisible,
    applyRelayManifestSource,
    rollbackBackup,
    isRollingBack,
    rollbackToPreviousVersion,
    rollbackToPreviousEntry,
  } = useAppUpdate({
    getActiveSessionRoute: () => appUpdateRouteRef.current,
    getManifestCandidates: () => appUpdateManifestCandidatesRef.current,
  });

  const {
    exporting: configExporting,
    importing: configImporting,
    lastError: _configExportError,
    exportConfig,
    importConfig,
  } = useConfigExport();

  useEffect(() => {
    const wsHostUrl = bridgeSettings.traversalRelay?.wsHostUrl?.trim() || '';
    if (!wsHostUrl) {
      return;
    }
    applyRelayManifestSource(wsHostUrl);
  }, [applyRelayManifestSource, bridgeSettings.traversalRelay?.wsHostUrl]);

  // relay-derived manifest URL parsing is handled by app-update runtime only.
  const {
    state,
    scheduleStates = {},
    getSessionDebugMetrics,
    getSessionTraversalDiagnostics,
    createSession,
    closeSession,
    switchSession,
    moveSession,
    renameSession,
    renameRemoteSession,
    reconnectSession,
    setLiveSessionIds,
    setActiveBodySubscriptionSuppressed,
    resumeActiveSessionTransport,
    notifyTargetNetworkSignal,
    reportTargetNetworkProbeError,
    sendTerminalResize,
    sendInput,
    sendImagePaste,
    sendFileAttach,
    requestRemoteScreenshot,
    virtualMicSnapshot,
    toggleVirtualMic,
    startVirtualMicPtt,
    stopVirtualMicPtt,
    requestRemoteClipboardText,
    requestRemoteWindowTargets,
    requestRemoteWindowStreamStart,
    updateRemoteWindowStreamQuality,
    setRemoteWindowBrowserUserAgent,
    updateRemoteWindowFocus,
    stopRemoteWindowStream,
    closeRemoteWindowStream,
    sendRemoteWindowInput,
    resizeRemoteWindowTarget,
    sendMessageRaw,
    manageTmuxSessionsOnOpenTransport,
    queryTerminalSessionCatalogOnOpenTransport,
    onFileTransferMessage,
    onRemoteWindowMessage,
    onRemoteWindowInputOutcome,
    updateSessionViewport,
    requestScheduleList,
    upsertScheduleJob,
    deleteScheduleJob,
    toggleScheduleJob,
    runScheduleJobNow,
    getSessionScheduleState,
    getSessionRenderBufferStore,
    getPendingAttachments,
  } = useSession();
  useEffect(() => {
    if (!networkIdentity) {
      return;
    }
    void networkIdentity.resample().catch((error: unknown) => {
      const snapshotError = projectNetworkIdentitySnapshotError(error);
      reportTargetNetworkProbeError({
        type: 'TargetNetworkProbeError04NativeSnapshot',
        message: snapshotError.message,
      });
    });
  }, [networkIdentity, reportTargetNetworkProbeError]);
  useAttachmentNotifications({ getPendingAttachments });
  const screenOrientationLock = useScreenOrientationLock();
  void sendMessageRaw;
  void onFileTransferMessage;
  const { hosts, isLoaded: hostsLoaded, addHost, upsertHost, updateHost, deleteHost } = useHostStorage();
  const homeSavedConnections = useMemo(
    () => projectHomeSavedConnections(hosts, bridgeSettings, relayDevices),
    [bridgeSettings, hosts, relayDevices],
  );
  // Publish the freshest projection to the session reconnect layer so a
  // network change that rotated the daemon's direct endpoints can refresh the
  // cached host before probing (see mergeHostWithLatestProjection).
  if (latestSessionHostsRef) {
    latestSessionHostsRef.current = homeSavedConnections;
  }
  const { quickActions, setQuickActions } = useQuickActionStorage();
  const { shortcutActions, setShortcutActions } = useShortcutActionStorage();
  const subscribeRemoteWindowShortcuts = useCallback<Parameters<typeof useRemoteWindowShortcutStorage>[0]>((handler) => (
    onRemoteWindowMessage((message) => {
      if (message.type === 'remote-window-shortcuts-state') handler(message.payload.items);
    })
  ), [onRemoteWindowMessage]);
  const { remoteWindowShortcutActions, setRemoteWindowShortcutActions } = useRemoteWindowShortcutStorage(subscribeRemoteWindowShortcuts);
  useEffect(() => {
    const sid = state.activeSessionId;
    if (!sid) return;
    const sess = state.sessions.find((s) => s.id === sid);
    if (!canSessionSendConnectedControl(sess)) return;
    sendMessageRaw(sid, {
      type: 'remote-window-shortcuts-get-request',
      payload: { requestId: `android-shortcuts-get-${Date.now()}` },
    });
  }, [sendMessageRaw, state.activeSessionId, state.sessions]);
  const shortcutFrequencyStorage = useShortcutFrequencyStorage();
  const { drafts: sessionDrafts, setDraft: setSessionDraft, clearDraft: clearSessionDraft, pruneDrafts } = useSessionDraftStorage();
  const { sessionGroups, setSessionGroupSelection, markSessionGroupEntered, deleteSessionGroup, pruneSessionGroupSelectionToRemoteTruth } = useSessionHistoryStorage(relayDevices);
  const sessions = state.sessions;
  const workspaceBook = useWorkspaceBook(sessions.filter(s => s.sessionName !== '__zterm_stream_control__').map(s => s.id), state.activeSessionId, initialStream);
  const { book, activePage } = workspaceBook;
  const hasWorkspace = book.pages.length > 1 || book.pages.some(page =>
    page.layout.panes.length > 1 || page.layout.panes.some(pane => pane.tabs.length > 0));
  const workspaceTabs = useMemo(() => book.pages.map(page => {
    const pane = page.layout.panes.find(item => item.id === page.layout.activePaneId);
    const content = pane?.tabs.find(tab => tab.id === pane.activeTabId)?.content;
    const title = content && content.kind !== 'tui' ? content.title : undefined;
    return { id: page.id, title: title || page.title, active: page.id === activePage.id };
  }), [book.pages, activePage.id]);
  const fileBrowserSessionPortOwner = useFileBrowserSessionPortOwner({
    send: sendMessageRaw,
    subscribe: onFileTransferMessage,
  });

  useBackgroundLiveSessionHandoff({
    appForegroundActive,
    liveSessionIds: state.liveSessionIds || [],
    setActiveBodySubscriptionSuppressed,
    setLiveSessionIds,
  });

  const ensureTerminalPageVisible = useCallback(() => {
    setPageState((current) => (
      current.kind === 'terminal'
        ? current
        : openTerminalPage()
    ));
  }, []);


  const {
    pageState,
    hadPersistedTerminalPage,
    setPageState,
    editingHost,
    editingDraft,
    handleEdit,
    handleAddConnection,
    handleSaveHost,
    handleCancelHostForm,
    handleOpenConnectionsPage,
    handleOpenSettingsPage,
  } = useAppPageState({
    hosts,
    sessions,
    runtimeActiveSessionId: state.activeSessionId,
    addHost,
    updateHost,
    deleteHost,
    ensureTerminalPageVisible,
    restoreWorkspaceOnLaunch: Boolean(initialStream) || (book.autoRestore && hasWorkspace),
    syncSavedHostToServerPreset: (hostData) => {
      persistBridgeSettings((current) => upsertBridgeServer(current, {
        name: hostData.name,
        targetHost: hostData.bridgeHost,
        targetPort: hostData.bridgePort,
        authToken: hostData.authToken,
        relayHostId: hostData.daemonHostId || hostData.relayHostId,
        relayDeviceId: hostData.relayDeviceId,
        relayDeviceName: hostData.name,
      }));
    },
  });
  openSettingsPageRef.current = handleOpenSettingsPage;

  const handleImportConnectionShareLink = useCallback((input: string) => {
    const parsed = parseConnectionConfigShareLink(input);
    if (!parsed.ok) {
      return parsed;
    }
    const importedHosts = parsed.hosts.map((host) => upsertHost(host));
    if (parsed.quickActions.length > 0) {
      setQuickActions(parsed.quickActions);
    }
    if (parsed.shortcutActions.length > 0) {
      setShortcutActions(parsed.shortcutActions);
    }
    const persistenceResult = persistBridgeSettings((current) => importedHosts.reduce((settings, importedHost) => upsertBridgeServer(settings, {
        name: importedHost.name,
        targetHost: importedHost.bridgeHost,
        targetPort: importedHost.bridgePort,
        authToken: importedHost.authToken,
        relayHostId: importedHost.daemonHostId || importedHost.relayHostId,
        relayDeviceId: importedHost.relayDeviceId,
        relayDeviceName: importedHost.name,
      }), current));
    if (!persistenceResult || !persistenceResult.ok) {
      const error = persistenceResult?.error || new Error('桥接设置持久化未返回结果');
      return {
        ok: false as const,
        error: error instanceof Error ? error.message : String(error),
      };
    }
    setPageState(openConnectionsPage());
    return {
      ok: true as const,
      name: [
        importedHosts.length === 1 ? importedHosts[0]!.name : `${importedHosts.length} 个连接`,
        parsed.quickActions.length > 0 ? `${parsed.quickActions.length} 个文本快捷指令` : '',
        parsed.shortcutActions.length > 0 ? `${parsed.shortcutActions.length} 个终端快捷键` : '',
      ].filter(Boolean).join('，'),
    };
  }, [persistBridgeSettings, setPageState, setQuickActions, setShortcutActions, upsertHost]);

  const handleStoppedSessionNotificationRef = useRef<((sessionName: string) => void) | null>(null);
  const openSessionDeepLinkRef = useRef<((targetKey: string, channelId: string, sessionName: string) => void) | null>(null);
  const handleOpenSingleTmuxSessionRef = useRef<((target: BridgeTarget, sessionName: string) => void) | null>(null);
  const openVerificationSessionRef = useRef<((options: VerificationSessionOpenOptions) => void) | null>(null);
  const [pendingVerificationSessionTarget, setPendingVerificationSessionTarget] = useState<ZtermVerificationDownloadTarget | null>(null);

  useAppUrlAndNotificationListeners({
    handleImportConnectionShareLink,
    openSessionDeepLinkRef,
    handleStoppedSessionNotificationRef,
    setPendingVerificationSessionTarget,
    setAppDialog,
  });

  const {
    openTabState,
    terminalSessions,
    terminalActiveSession,
    sessionIds,
    followResetEpoch,
    runtimeRefs,
    applyOpenTabState,
    handleSwitchSession,
    handleMoveSession,
    handleRenameSession,
    handleCloseSession: closeRuntimeTab,
    auditOpenTabsAgainstRemoteSessions,
  } = useOpenTabRuntime({
    fromLiveShell: Boolean(initialStream),
    bridgeSettings,
    hosts: homeSavedConnections,
    hostsLoaded,
    restoreSwitchReason: (pageState.kind === 'terminal' || hadPersistedTerminalPage) ? 'explicit-resume' : 'restore-sync',
    sessions,
    sessionGroups,
    relayDevices,
    runtimeActiveSessionId: state.activeSessionId,
    createSession,
    closeSession,
    switchSession,
    moveSession,
    renameSession,
    reconnectSession,
    resumeActiveSessionTransport,
    notifyTargetNetworkSignal,
    reportTargetNetworkProbeError,
    manageTmuxSessionsOnOpenTransport,
    queryTerminalSessionCatalogOnOpenTransport,
    clearSessionDraft,
    ensureTerminalPageVisible,
    setPageState,
    pruneSessionGroupSelectionToRemoteTruth,
    onForegroundActiveChange,
    onForegroundResume: handleForegroundResumeAfterControlRefresh,
    networkIdentity,
    foregroundResamplesNetworkIdentity: !(
      Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android'
    ),
  });

  const resolveFileBrowserSessionPort = useCallback((sessionId: string) => {
    return fileBrowserSessionPortOwner.resolve({
      session: terminalSessions.find((session) => session.id === sessionId),
    });
  }, [fileBrowserSessionPortOwner, terminalSessions]);

  useEffect(() => {
    fileBrowserSessionPortOwner.reconcile(terminalSessions.map((session) => session.id));
  }, [fileBrowserSessionPortOwner, terminalSessions]);

  appUpdateRouteRef.current = terminalActiveSession
    ? {
        resolvedPath: terminalActiveSession.resolvedPath || null,
        resolvedRelayTransport: terminalActiveSession.resolvedRelayTransport || null,
        resolvedEndpoint: terminalActiveSession.resolvedEndpoint || null,
      }
    : undefined;
  appUpdateManifestCandidatesRef.current = buildAppUpdateManifestCandidates(bridgeSettings, relayDevices);

  const markRuntimeSessionEntered = useCallback((sessionId: string) => {
    const session = runtimeRefs.sessionsRef.current.find((candidate) => candidate.id === sessionId) || null;
    if (!session || !isSessionOpenRuntimeEntry(session) || !session.sessionName.trim()) {
      return;
    }
    markSessionGroupEntered({
      name: session.connectionName || session.bridgeHost || session.daemonHostId || session.sessionName,
      bridgeHost: session.bridgeHost,
      bridgePort: session.bridgePort,
      daemonHostId: session.daemonHostId,
      authToken: session.authToken,
    }, session.sessionName);
  }, [markSessionGroupEntered, runtimeRefs.sessionsRef]);

  const handleCloseSession = useCallback((sessionId: string, source?: string) => {
    closeRuntimeTab(sessionId, source);
    workspaceBook.closeTui(sessionId);
  }, [closeRuntimeTab, workspaceBook.closeTui]);

  const handleSwitchSessionWithHistory = useCallback((sessionId: string) => {
    markRuntimeSessionEntered(sessionId);
    handleSwitchSession(sessionId);
  }, [handleSwitchSession, markRuntimeSessionEntered]);

  useAppDebugSnapshot({
    pageKind: pageState.kind,
    activeRuntimeSessionId: state.activeSessionId,
    sessions: state.sessions,
    sessionIds,
    terminalActiveSession,
    relayAccessToken: bridgeSettings.traversalRelay?.accessToken,
    runtimeVersionCode,
    appUpdatePreferences,
    updateStage,
    updateChecking,
    updateInstalling,
    updateError,
    latestManifest,
    availableManifest,
  });

  const handleOpenConnectionsPageWithAudit = useCallback((entryMode?: 'stream') => {
    handleOpenConnectionsPage(entryMode);
    void auditOpenTabsAgainstRemoteSessions('connections-page-open').catch((error) => {
      console.error('[App] Failed to audit remote session truth on connections page open:', error);
    });
  }, [auditOpenTabsAgainstRemoteSessions, handleOpenConnectionsPage]);

  const handleSettingsBackToConnections = useCallback(() => {
    if (workspacePickerOriginRef.current) ensureTerminalPageVisible();
    else {
      focusHomeSettings.current = true;
      handleOpenConnectionsPageWithAudit();
    }
  }, [handleOpenConnectionsPageWithAudit, ensureTerminalPageVisible]);


  const {
    inputResetEpochBySession,
    handleTerminalInput,
    handleTerminalViewportChange,
    handleTerminalResize,
    handleTerminalWidthModeChange: sendTerminalWidthModeChange,
    handleQuickActionInput,
    handleSessionDraftChange,
    handleSessionDraftSend,
    sessionRenderBufferStore,
    shortcutFrequencyMap,
    handleShortcutUse,
  } = useTerminalShellActions({
    sendInput,
    updateSessionViewport,
    sendTerminalResize,
    getSessionRenderBufferStore,
    setSessionDraft,
    clearSessionDraft,
    pruneDrafts,
    sessionIds,
    runtimeRefs,
    handleSwitchSession: handleSwitchSessionWithHistory,
    bridgeSettings,
    shortcutFrequencyStorage,
  });
  const handleTerminalWidthModeChange = useCallback((sessionId: string, mode: TerminalWidthMode, cols?: number | null) => {
    persistBridgeSettings((current) => updateBridgeSettingsTerminalWidthMode(current, mode));
    sendTerminalWidthModeChange(sessionId, mode, cols);
  }, [persistBridgeSettings, sendTerminalWidthModeChange]);
  const {
    pickerMode,
    pickerTarget,
    pickerInitialSessions,
    listWorkspaceSessions,
    handleOpenSavedConnection,
    handleOpenQuickTabPicker,
    handleOpenSingleTmuxSession,
    handleOpenMultipleTmuxSessions,
    handleOpenGroupSession,
    handleRenameRemoteSession,
    handleCloseGroupSession,
    handleSaveServerGroupSelection,
    handleSelectCleanSession,
    handleRemoteSessionsRefreshed,
    handleForceRelaySession,
    handleUseAutoSession,
    handleUseWebSocketSession,
    handlePrepareStreamHost,
    closePicker,
  } = useSessionOpenActions({
    bridgeSettings,
    setBridgeSettings: persistBridgeSettings,
    hosts,
    sessionGroups,
    relayDevices,
    deleteSessionGroup,
    pruneSessionGroupSelectionToRemoteTruth,
    setSessionGroupSelection,
    markSessionGroupEntered,
    createSession,
    closeSession,
    reconnectSession,
    switchSession,
    renameRemoteSession,
    manageTmuxSessionsOnOpenTransport,
    queryTerminalSessionCatalogOnOpenTransport,
    runtimeActiveSessionId: state.activeSessionId,
    runtimeRefs,
    ensureTerminalPageVisible,
    applyOpenTabState,
    onSessionsOpenedInPane: (sessionIds, paneId) => {
      const normalizedSessionIds = [...new Set(sessionIds.map((sessionId) => sessionId.trim()).filter(Boolean))];
      const normalizedPaneId = paneId.trim();
      if (normalizedSessionIds.length === 0 || !normalizedPaneId) {
        console.error('[App] Refused to queue pane-attach intent without explicit sessionIds/paneId.', {
          sessionIds,
          paneId,
        });
        return;
      }
      setPendingPaneAttachIntent({
        sessionIds: normalizedSessionIds,
        paneId: normalizedPaneId,
        nonce: Date.now(),
      });
    },
    onError: (message) => {
      setAppDialog({
        tone: 'error',
        title: '连接失败',
        message,
      });
    },
    setPageState,
    auditOpenTabsAgainstRemoteSessions,
  });
  const { openVerificationSession } = useVerificationSessionOpen();
  openVerificationSessionRef.current = openVerificationSession;
  handleOpenSingleTmuxSessionRef.current = handleOpenSingleTmuxSession;

  useEffect(() => {
    if (!hostsLoaded || !pendingVerificationSessionTarget?.fileName) {
      return;
    }
    const openVerificationSession = openVerificationSessionRef.current;
    if (!openVerificationSession) {
      return;
    }
    setPendingVerificationSessionTarget(null);
    openVerificationSession({
      hosts,
      sessionName: 'default',
      onOpenSession: (host, sessionName) => {
        handleOpenSingleTmuxSessionRef.current?.(buildVerificationSessionTarget(host), sessionName);
      },
      onError: (message) => {
        setAppDialog({
          tone: 'error',
          title: '验证下载失败',
          message,
        });
      },
    });
    ensureTerminalPageVisible();
  }, [
    ensureTerminalPageVisible,
    hosts,
    hostsLoaded,
    pendingVerificationSessionTarget,
  ]);

  // Wire the session-stopped notification tap handler to the latest
  // session-open actions (avoid stale closures from the mount-only listener).
  handleStoppedSessionNotificationRef.current = (sessionName) => {
    const recentHost = [...hosts]
      .sort((left, right) => (right.lastConnected ?? 0) - (left.lastConnected ?? 0))
      .find((host) => (host.lastConnected ?? 0) > 0)
      || hosts[0];
    if (recentHost) {
      handleOpenSingleTmuxSession(buildBridgeTargetFromHost(recentHost), sessionName);
    }
  };

  openSessionDeepLinkRef.current = (targetKey, channelId, sessionName) => {
    if (!targetKey.trim() || !sessionName.trim()) {
      return;
    }
    const buildKey = (candidate: Pick<Host, 'bridgeHost' | 'bridgePort' | 'authToken'> & Partial<Pick<Host,
      'daemonHostId' | 'relayHostId' | 'relayDeviceId' | 'tailscaleHost' | 'ipv6Host' | 'ipv4Host'
      | 'signalUrl' | 'relayEndpointCandidates' | 'transportMode'>>) => buildTransportTargetKey(candidate);
    const matchingSession = [...state.sessions]
      .sort((left, right) => (
        right.id === state.activeSessionId ? 1 : 0
      ) - (left.id === state.activeSessionId ? 1 : 0))
      .find((candidate) => (
        isSessionOpenRuntimeEntry(candidate)
        && candidate.sessionName === sessionName.trim()
        && buildKey(candidate) === targetKey.trim()
      ));
    if (matchingSession) {
      handleSwitchSessionWithHistory(matchingSession.id);
      ensureTerminalPageVisible();
      return;
    }
    const matchingHost = hosts.find((host) => buildKey(host) === targetKey.trim());
    if (matchingHost) {
      handleOpenSingleTmuxSession(buildBridgeTargetFromHost(matchingHost), sessionName.trim());
      return;
    }
    setAppDialog({
      tone: 'warning',
      title: '会话不可用',
      message: channelId.trim()
        ? `未找到目标 ${targetKey.trim()} 的会话 ${sessionName.trim()}。`
        : `未找到目标 ${targetKey.trim()} 的会话。`,
    });
  };

  const activeStreamSessionId = pageState.kind === 'stream' ? pageState.streamSessionId : null;

  const handleResumeHomeSession = useCallback((sessionId: string) => {
    handleSwitchSessionWithHistory(sessionId);
    ensureTerminalPageVisible();
  }, [ensureTerminalPageVisible, handleSwitchSessionWithHistory]);

  const streamControlSessions = useMemo(
    () => state.sessions.filter((s) => s.sessionName === '__zterm_stream_control__'),
    [state.sessions],
  );
  const activeStreamSession = useMemo(
    () => (activeStreamSessionId ? state.sessions.find((s) => s.id === activeStreamSessionId) ?? null : null),
    [activeStreamSessionId, state.sessions],
  );
  const tuiHomeSessions = useMemo(
    () => terminalSessions.filter((s) => s.sessionName !== '__zterm_stream_control__'),
    [terminalSessions],
  );

  const { editor, liveKey, send: edit, discard, changeLayout, terminalTarget } = useWorkspaceEditor(activePage, (layout, newTab) => {
    if (newTab) workspaceBook.createWorkspace({ id: newTab, layout });
    else workspaceBook.setLayout(activePage.id, layout);
    const pane = layout.panes.find(item => item.id === layout.activePaneId);
    const target = pane?.tabs.find(tab => tab.id === pane.activeTabId)?.content;
    if (target?.kind === 'tui' && target.sessionId !== terminalActiveSession?.id) handleResumeHomeSession(target.sessionId);
  });
  const workspacePickerOpen = Boolean(editor?.pane);
  const sendFocusedTerminalInput = useCallback((sessionId: string, text: string) => {
    const target = terminalTarget(sessionId);
    if (target) handleTerminalInput(target, text);
  }, [handleTerminalInput, terminalTarget]);
  const sendFocusedShortcut = useCallback((sequence: string, sessionId?: string) => {
    const target = terminalTarget(sessionId);
    if (target) handleQuickActionInput(sequence, target);
  }, [handleQuickActionInput, terminalTarget]);
  const handleConnectStreamTarget = (
    sessionId: string,
    target: import('./lib/types').RemoteWindowStreamTargetManifest,
    kind: 'stream' | 'host-browser' = 'stream',
    catalog?: import('./lib/types').RemoteWindowStreamTargetManifest[],
  ) => {
    const origin = workspacePickerOriginRef.current;
    if (!origin || origin.workspaceId !== activePage.id || editor?.pane !== origin.paneId) return;
    const session = runtimeRefs.sessionsRef.current.find(candidate => candidate.id === sessionId);
    const host = session && workspaceStreamHost(homeSavedConnections, session);
    if (!host) throw new Error(`Workspace stream session ${sessionId} is no longer available`);
    edit('bind', { content: workspaceStreamSelection(host.id, target, kind),
      catalog: catalog?.map(item => workspaceStreamSelection(host.id, item, kind)) });
    workspacePickerOriginRef.current = null;
  };

  const dismissWorkspacePicker = () => {
    workspacePickerOriginRef.current = null;
    edit('back');
    if (pageState.kind === 'connection-properties') ensureTerminalPageVisible();
  };
  useWorkspaceEditorBack(Boolean(editor), workspacePickerOpen && pageState.kind !== 'connection-properties',
    pageState.kind === 'connection-properties' ? handleCancelHostForm : dismissWorkspacePicker);
  const openWorkspacePicker = (paneId: string) => {
    workspacePickerOriginRef.current = { workspaceId: activePage.id, paneId };
    edit('choose', { pane: paneId });
    ensureTerminalPageVisible();
  };
  useEffect(() => {
    if (editor && editor.page !== activePage.id) {
      workspacePickerOriginRef.current = null;
      discard();
    }
  }, [activePage.id, editor, discard]);
  const selectWorkspace = (id: string) => {
    workspacePickerOriginRef.current = null;
    discard();
    workspaceBook.selectWorkspace(id);
    ensureTerminalPageVisible();
  };
  const addWorkspace = () => {
    const id = generateWorkspaceId('workspace');
    const pane = `pane-${id}`;
    edit('edit', { page: { id, title: '', layout: {
      activePaneId: pane, panes: [{ id: pane, size: 1, activeTabId: '', tabs: [] }],
    } } });
    ensureTerminalPageVisible();
  };
  const attachTui = (sessionId: string) => {
    const origin = workspacePickerOriginRef.current;
    const session = tuiHomeSessions.find(item => item.id === sessionId);
    if (!origin || !session) return;
    edit('bind', { content: { kind: 'tui', sessionId, connectionRef: session.hostId } });
    workspacePickerOriginRef.current = null;
  };

  const handleStreamPlaying = useCallback((sessionId: string, target: import('./lib/types').RemoteWindowStreamTargetManifest) => {
    const session = runtimeRefs.sessionsRef.current.find(candidate => candidate.id === sessionId);
    const host = session && workspaceStreamHost(homeSavedConnections, session);
    if (host) rememberPlayingStream(host, target);
  }, [runtimeRefs.sessionsRef, homeSavedConnections]);

  const appTheme = useAppThemeCssVars(bridgeSettings.terminalShellSkin, bridgeSettings.raisedControls);
  const appRootStyle = useMemo(() => buildAppRootContainerStyle(appTheme), [appTheme]);
  const hostEditor = pageState.kind === 'connection-properties' ? (
    <ConnectionPropertiesPage
      embedded={workspacePickerOpen}
      host={editingHost}
      draft={editingDraft ?? homeSavedConnections.find(item => item.id === pageState.hostId)}
      shareableHosts={hosts}
      quickActions={quickActions}
      shortcutActions={shortcutActions}
      bridgeSettings={bridgeSettings}
      onImportConnectionLink={handleImportConnectionShareLink}
      onSave={handleSaveHost}
      onCancel={handleCancelHostForm}
    />
  ) : null;

  return (
    <div style={appRootStyle}>
      <div style={{ width: '100%', height: '100%', overflow: 'hidden' }}>
        {pageState.kind === 'connections' && !workspacePickerOpen && (
          <main className="workspace-empty" data-testid="workspace-home">
            <h1>ZTerm</h1>
            {hasWorkspace && <button type="button" className="workspace-primary" onClick={ensureTerminalPageVisible}>恢复上次布局</button>}
            <button type="button" className={hasWorkspace ? undefined : 'workspace-primary'}
              onClick={() => { if (hasWorkspace) addWorkspace(); else { edit('edit'); ensureTerminalPageVisible(); } }}>＋ 新建标签</button>
            {hasWorkspace && <WorkspaceTabStrip tabs={workspaceTabs} onSelect={selectWorkspace} onAdd={addWorkspace} />}
            <label><input type="checkbox" checked={book.autoRestore}
              onChange={event => workspaceBook.setAutoRestore(event.currentTarget.checked)} /> 启动时恢复上次布局</label>
            <button type="button" aria-label="设置和升级" ref={button => {
              if (button && focusHomeSettings.current) {
                focusHomeSettings.current = false;
                button.focus();
              }
            }} onClick={handleOpenSettingsPage}>设置</button>
          </main>
        )}

        {!workspacePickerOpen && hostEditor}

        {pageState.kind === 'settings' && (
          <SettingsPage
            settings={bridgeSettings}
            relayDevices={relayDevices}
            currentVersionName={APP_VERSION}
            currentVersionCode={APP_VERSION_CODE}
            updatePreferences={appUpdatePreferences}
            latestManifest={latestManifest}
            updateChecking={updateChecking}
            updateInstalling={updateInstalling}
            updateError={updateError}
            hasNewVersion={hasNewVersion}
            otaButtonView={otaButtonView}
            hasUpdateIgnorePolicy={hasUpdateIgnorePolicy}
            onSave={(next) => persistBridgeSettings(() => ({
                ...applyTraversalRelaySettings(next, next.traversalRelay),
                signalUrl: '',
                turnServerUrl: '',
                turnUsername: '',
                turnCredential: '',
                terminalWidthMode: updateBridgeSettingsTerminalWidthMode(next, next.terminalWidthMode).terminalWidthMode,
              }))}
            onRelaySettingsChange={(relaySettings) => {
              persistBridgeSettings((current) => applyTraversalRelaySettings(current, relaySettings));
            }}
            onUpdatePreferencesChange={setAppUpdatePreferences}
            onCheckForUpdate={(nextPreferences, manifestCandidates) => {
              const persistenceResult = setAppUpdatePreferences(nextPreferences);
              if (!persistenceResult.ok) {
                setAppDialog({
                  tone: 'error',
                  title: '设置保存失败',
                  message: persistenceResult.error instanceof Error
                    ? persistenceResult.error.message
                    : String(persistenceResult.error),
                });
                return;
              }
              void checkForUpdates({
                manual: true,
                manifestUrlOverride: nextPreferences.manifestUrl,
                activeSessionRoute: appUpdateRouteRef.current,
                manifestCandidates,
              });
            }}
            onInstallUpdate={() => {
              void startBackgroundUpdate();
            }}
            onResetUpdateIgnorePolicy={resetIgnorePolicy}
            onExportConfig={() => {
              void exportConfig().then((result) => {
                if (result.ok) {
                  setAppDialog({
                    tone: 'success',
                    title: '配置已导出',
                    message: result.uri || result.path,
                  });
                  return;
                }
                setAppDialog({
                  tone: 'error',
                  title: '配置导出失败',
                  message: result.error,
                });
              });
            }}
            onImportConfig={() => {
              void importConfig().then((result) => {
                if (result.ok) {
                  setAppDialog({
                    tone: 'success',
                    title: '配置已导入',
                    message: result.path,
                  });
                  globalThis.location?.reload();
                  return;
                }
                setAppDialog({
                  tone: 'error',
                  title: '配置导入失败',
                  message: result.error,
                });
              });
            }}
            configExporting={configExporting}
            configImporting={configImporting}
            rollbackBackup={rollbackBackup}
            isRollingBack={isRollingBack}
            onRollback={() => {
              void rollbackToPreviousVersion();
            }}
            rollbackToPreviousEntry={rollbackToPreviousEntry}
            onRollbackToPrevious={() => {
              void rollbackToPreviousVersion();
            }}
            onTerminalThemeChange={(themeId) => {
              persistBridgeSettings((current) => ({
                ...current,
                terminalThemeId: themeId,
              }));
            }}
            onTerminalShellSkinChange={(skin) => {
              persistBridgeSettings((current) => ({
                ...current,
                terminalShellSkin: skin,
              }));
            }}
            onRaisedControlsChange={(raisedControls) => {
              persistBridgeSettings((current) => ({ ...current, raisedControls }));
            }}
            renderSettingsUpdate={renderSettingsUpdate}
            onBack={handleSettingsBackToConnections}
          />
        )}

        {(pageState.kind === 'terminal' || pageState.kind === 'stream' || (workspacePickerOpen && pageState.kind !== 'settings')) && (
          <WorkspaceControlsProvider blocked={Boolean(editor)} onLayout={() => edit('edit')}>
          <WorkspaceControls />
          {editor && <WorkspaceLayoutEditor layout={editor.layout} editingPaneId={editor.pane}
            onLoad={layout => edit('load', { layout })}
            onChange={layout => edit('change', { layout })} onChoose={openWorkspacePicker}
            onCancel={dismissWorkspacePicker} onApply={() => edit('apply')}
            phase={editor.attempt?.phase} notice={editor.notice} error={editor.error}
            hostName={id => homeSavedConnections.find(host => host.id === id)?.name}
            picker={workspacePickerOpen ? <>
              {hostEditor}
              <div hidden={Boolean(hostEditor)} style={{ height: '100%' }}>
              <ConnectionsPage
              key={workspacePickerOriginRef.current?.paneId}
              workspacePicker
              savedConnections={homeSavedConnections}
              activeSessions={tuiHomeSessions}
              streamControlSessions={streamControlSessions}
              activeSessionId={terminalActiveSession?.id || null}
              relayDevices={relayDevices}
              onResumeSession={attachTui}
              onListWorkspaceSessions={listWorkspaceSessions}
              onCancelWorkspaceSession={() => {
                const origin = workspacePickerOriginRef.current;
                if (origin) workspacePickerOriginRef.current = { workspaceId: origin.workspaceId, paneId: origin.paneId };
              }}
              onOpenSavedConnection={(host, selection) => {
                const origin = workspacePickerOriginRef.current;
                if (!origin) return;
                const request = { ...origin, hostId: host.id };
                workspacePickerOriginRef.current = request;
                handleOpenSavedConnection(host, {
                  selection,
                  current: () => workspacePickerOriginRef.current === request,
                  opened: sessionId => {
                    if (workspacePickerOriginRef.current !== request) return;
                    edit('bind', { content: { kind: 'tui', sessionId, connectionRef: request.hostId } });
                    workspacePickerOriginRef.current = null;
                  },
                });
              }}
              onPrepareStreamHost={handlePrepareStreamHost}
              onRequestStreamTargets={requestRemoteWindowTargets}
              onConnectStreamTarget={handleConnectStreamTarget}
              onOpenSettings={handleOpenSettingsPage}
              onOpenFileHub={() => setFileHubOpen(true)}
              onAddConnection={handleAddConnection}
              onEditConnection={handleEdit}
              onDismissPicker={dismissWorkspacePicker}
              />
              </div>
            </> : null} />}
          {[undefined, ...(editor?.attempt ? [editor.attempt] : [])].map(candidate => (
          <div key={(candidate ? editor?.newTab ?? activePage.id : activePage.id) + '/' + (candidate?.id ?? liveKey)}
            style={candidate ? { position: 'absolute', inset: 0, opacity: 0, pointerEvents: 'none' } : { height: '100%' }}
            aria-hidden={Boolean(editor)} inert={Boolean(editor)}>
          <TerminalPage
            workspaceEditing={Boolean(editor)}
            workspaceCandidate={Boolean(candidate)}
            onWorkspacePrepared={candidate ? (group, control) => edit('prepared', { attempt: candidate.id, group, control }) : undefined}
            onWorkspaceReady={candidate ? group => edit('ready', { attempt: candidate.id, group }) : undefined}
            onWorkspaceFailure={candidate ? error => edit('failed', { attempt: candidate.id, error }) : undefined}
            onEditWorkspace={() => edit('edit')}
            workspaceControls={streamControlSessions}
            workspaceHosts={homeSavedConnections}
            onPrepareStreamHost={handlePrepareStreamHost}
            workspaceAutoRestore={book.autoRestore}
            onWorkspaceAutoRestore={workspaceBook.setAutoRestore}
            onWorkspaceClose={workspaceBook.closeWorkspace}
            onWorkspaceStreamPlaying={candidate ? undefined : workspaceBook.confirmTarget}
            workspaceId={candidate ? editor?.newTab ?? activePage.id : activePage.id}
            workspaceLayout={candidate?.layout ?? workspaceBook.activePage.layout}
            workspaceTabs={workspaceTabs}
            onWorkspaceLayoutChange={changeLayout}
            onWorkspaceSelect={selectWorkspace}
            onWorkspaceAdd={addWorkspace}
            onAddWorkspaceContent={openWorkspacePicker}
            pipBlocked={Boolean(editor || pickerMode || appDialog || permissionChecklist.isOpen || availableManifest || readyUpdatePromptVisible)}
            appForegroundActive={appForegroundActive}
            sessions={terminalSessions}
            sessionGroups={sessionGroups}
            activeSession={terminalActiveSession}
            streamSession={activeStreamSession}
            getSessionDebugMetrics={getSessionDebugMetrics}
            getSessionTraversalDiagnostics={getSessionTraversalDiagnostics}
            sessionBufferStore={sessionRenderBufferStore}
            onSwitchSession={handleSwitchSessionWithHistory}
            onMoveSession={handleMoveSession}
            onRenameSession={handleRenameSession}
            onCloseSession={handleCloseSession}
            onForceRelaySession={handleForceRelaySession}
            onUseAutoSession={handleUseAutoSession}
            onUseWebSocketSession={handleUseWebSocketSession}
            onOpenConnections={handleOpenConnectionsPageWithAudit}
            onOpenQuickTabPicker={handleOpenQuickTabPicker}
            onOpenDrawerRemoteSession={handleOpenGroupSession}
            onRenameRemoteSession={handleRenameRemoteSession}
            onCloseDrawerRemoteSession={handleCloseGroupSession}
            onAuditRemoteSessions={auditOpenTabsAgainstRemoteSessions}
            relayDevices={relayDevices}
            serverIdentityAliasInputs={homeSavedConnections}
            sessionPickerDebugMode={pickerMode}
            pendingPaneAttachIntent={pendingPaneAttachIntent}
            onStreamPlaying={handleStreamPlaying}
            onPaneAttachIntentApplied={(intent) => {
              setPendingPaneAttachIntent((current) => (
                current
                && current.nonce === intent.nonce
                && current.paneId === intent.paneId
                && current.sessionIds.join('||') === intent.sessionIds.join('||')
                  ? null
                  : current
              ));
            }}
            onResize={handleTerminalResize}
            onTerminalInput={sendFocusedTerminalInput}
            onTerminalViewportChange={handleTerminalViewportChange}
            onTerminalWidthModeChange={handleTerminalWidthModeChange}
            onLiveSessionIdsChange={setLiveSessionIds}
            onActiveBodySubscriptionSuppressedChange={setActiveBodySubscriptionSuppressed}
            inputResetEpochBySession={inputResetEpochBySession}
            followResetEpoch={followResetEpoch}
            onImagePaste={sendImagePaste}
            onFileAttach={sendFileAttach}
            onOpenSettings={handleOpenSettingsPage}
            onOpenFileHub={() => setFileHubOpen(true)}
            onRequestRemoteScreenshot={requestRemoteScreenshot}
            virtualMicSupported={virtualMicSnapshot?.supported ?? false}
            virtualMicActive={virtualMicSnapshot?.active ?? false}
            virtualMicPending={virtualMicSnapshot?.pending ?? false}
            virtualMicPttActive={virtualMicSnapshot?.pttActive ?? false}
            onToggleVirtualMic={() => { void toggleVirtualMic?.(); }}
            onStartVirtualMicPtt={(pttKey) => { void startVirtualMicPtt?.(pttKey); }}
            onStopVirtualMicPtt={() => { void stopVirtualMicPtt?.(); }}
            onRequestRemoteClipboardText={requestRemoteClipboardText}
            onRequestRemoteWindowTargets={requestRemoteWindowTargets}
            onRequestRemoteWindowStreamStart={requestRemoteWindowStreamStart}
            onUpdateRemoteWindowStreamQuality={updateRemoteWindowStreamQuality}
            onSetRemoteWindowBrowserUserAgent={setRemoteWindowBrowserUserAgent}
            onUpdateRemoteWindowFocus={updateRemoteWindowFocus}
            onStopRemoteWindowStream={stopRemoteWindowStream}
            onCloseRemoteWindowStream={closeRemoteWindowStream}
            onSendRemoteWindowInput={sendRemoteWindowInput}
            onResizeRemoteWindowTarget={resizeRemoteWindowTarget}
            onSendRemoteWindowStageControl={(sessionId, type, payload) => {
              sendMessageRaw(sessionId, { type, payload });
            }}
            quickActions={quickActions}
            shortcutActions={shortcutActions}
            remoteWindowShortcutActions={remoteWindowShortcutActions}
            onQuickActionInput={sendFocusedShortcut}
            onQuickActionsChange={setQuickActions}
            onShortcutActionsChange={setShortcutActions}
            onRemoteWindowShortcutActionsChange={(nextActions) => {
              setRemoteWindowShortcutActions(nextActions);
              if (terminalActiveSession?.id) {
                const customItems = nextActions.filter((a) => !a.builtIn);
                sendMessageRaw(terminalActiveSession.id, {
                  type: 'remote-window-shortcuts-sync-request',
                  payload: {
                    requestId: `android-shortcuts-sync-${Date.now()}`,
                    items: customItems,
                    updatedAt: Date.now(),
                  },
                });
              }
            }}
            renderDebugConsole={renderDebugConsole}
            renderSessionDrawer={renderSessionDrawer}
            renderFileBrowser={renderFileBrowser}
            renderRemoteWindow={renderRemoteWindow}
            renderQuickBar={renderQuickBar}
            renderTerminalShell={renderTerminalShell}
            sessionDraft={terminalActiveSession ? (sessionDrafts[terminalActiveSession.id] || '') : ''}
            sessionDrafts={sessionDrafts}
            onSessionDraftChange={handleSessionDraftChange}
            onSessionDraftSend={handleSessionDraftSend}
            scheduleState={terminalActiveSession ? scheduleStates[terminalActiveSession.id] || null : null}
            getScheduleState={getSessionScheduleState}
            onRequestScheduleList={requestScheduleList}
            onUpsertScheduleJob={upsertScheduleJob}
            onDeleteScheduleJob={deleteScheduleJob}
            onToggleScheduleJob={toggleScheduleJob}
            onRunScheduleJobNow={runScheduleJobNow}
            terminalThemeId={bridgeSettings.terminalThemeId}
            terminalShellSkin={bridgeSettings.terminalShellSkin}
            terminalFontSize={bridgeSettings.terminalFontSize}
            terminalWidthMode={bridgeSettings.terminalWidthMode}
            terminalSessionGroupLayoutMode={bridgeSettings.terminalSessionGroupLayoutMode}
            sessionDrawerFilterConfig={bridgeSettings.sessionDrawerFilter}
            onSessionDrawerFilterConfigChange={(sessionDrawerFilter) => {
              persistBridgeSettings((current) => ({
                ...current,
                sessionDrawerFilter,
              }));
            }}
            resolveFileBrowserSessionPort={resolveFileBrowserSessionPort}
            onRemoteWindowMessage={onRemoteWindowMessage}
            onRemoteWindowInputOutcome={onRemoteWindowInputOutcome}
            shortcutSmartSort={bridgeSettings.shortcutSmartSort}
            shortcutFrequencyMap={shortcutFrequencyMap}
            onShortcutUse={handleShortcutUse}
          />
          </div>))}
          </WorkspaceControlsProvider>
        )}
      </div>

      <AppOverlaysAndPickers
        screenOrientationLock={screenOrientationLock}
        pickerMode={pickerMode}
        bridgeSettings={bridgeSettings}
        openTabs={openTabState.tabs.map((tab) => ({
          id: tab.sessionId,
          sessionName: tab.sessionName,
          customName: tab.customName,
          bridgeHost: tab.bridgeHost,
          bridgePort: tab.bridgePort,
          daemonHostId: tab.daemonHostId,
        }))}
        activeTabId={openTabState.activeSessionId}
        pickerTarget={pickerTarget}
        pickerInitialSessions={pickerInitialSessions}
        hosts={hosts}
        quickActions={quickActions}
        shortcutActions={shortcutActions}
        onClosePicker={closePicker}
        onSwitchOpenTab={handleSwitchSessionWithHistory}
        onRenameOpenTab={handleRenameSession}
        onCloseOpenTab={handleCloseSession}
        onOpenTmuxSession={handleOpenSingleTmuxSession}
        onOpenMultipleTmuxSessions={handleOpenMultipleTmuxSessions}
        onSelectCleanSession={handleSelectCleanSession}
        onKillTmuxSession={(target, sessionName) => handleCloseGroupSession(target, sessionName)}
        onImportConnectionLink={handleImportConnectionShareLink}
        onSaveGroupSelection={handleSaveServerGroupSelection}
        onRemoteSessionsRefreshed={handleRemoteSessionsRefreshed}
        availableManifest={availableManifest}
        updateError={updateError}
        updateInstalling={updateInstalling}
        backgroundDownload={backgroundDownload}
        readyUpdatePromptVisible={readyUpdatePromptVisible}
        onStartBackgroundUpdate={(manifest) => {
          void startBackgroundUpdate(manifest);
        }}
        onSkipCurrentVersion={skipCurrentVersion}
        onIgnoreUntilManualCheck={ignoreUntilManualCheck}
        onDismissAvailableManifest={dismissAvailableManifest}
        onInstallReadyUpdate={() => {
          void installReadyUpdate();
        }}
        onDismissReadyUpdate={dismissReadyUpdate}
        appDialog={appDialog}
        onDismissAppDialog={() => setAppDialog(null)}
        permissionChecklist={permissionChecklist}
      />
      <FileHubDrawer
        open={fileHubOpen}
        hosts={hosts}
        initialSharedPayload={pendingSharedPayload}
        onConsumeInitialShared={() => setPendingSharedPayload(null)}
        onClose={() => setFileHubOpen(false)}
      />
    </div>
  );
}

export default function App({ initialStream }: Pick<AppContentProps, 'initialStream'> = {}) {
  const { settings: bridgeSettings, setSettings: setBridgeSettings } = useBridgeSettingsStorage();
  const [appForegroundActive, setAppForegroundActive] = useState(
    typeof document === 'undefined' || document.visibilityState !== 'hidden',
  );
  const [foregroundResumeEpoch, setForegroundResumeEpoch] = useState(0);
  const handleForegroundResume = useCallback(() => {
    setForegroundResumeEpoch((current) => current + 1);
  }, []);
  const latestSessionHostsRef = useRef<Host[] | undefined>(undefined);
  const pluginHostRef = useRef<PluginHost | null>(null);
  const controlCenterRef = useRef<ClientControlCenter | null>(null);
  const pluginStartRequestedRef = useRef(false);
  const pluginRuntimeOwnersRef = useRef(0);
  const pluginDisposeQueuedRef = useRef(false);
  const [pluginRuntimeReady, setPluginRuntimeReady] = useState(false);
  const [pluginRuntimeError, setPluginRuntimeError] = useState<Error | null>(null);
  if (
    !pluginHostRef.current
    || pluginHostRef.current.isDisposed()
    || !controlCenterRef.current
  ) {
    const runtimeRoot = new ClientCompositionRoot();
    const nextPluginHost = createAppPluginHost();
    const nextControlCenter = new ClientControlCenter(
      isDagpipeNativeCapable()
        ? {
            dagpipeGate: async ({ commandId, commandType, owner, subject, payload }) => {
              const result = await runDagpipePhase6Control({
                execution_id: `control-gate:${commandId}`,
                attempt_id: '1',
                inputs: {
                  'arc.control_request': {
                    commandId,
                    commandType,
                    owner,
                    subject,
                    payload,
                  },
                  'arc.control_policy': { allowControl: true },
                },
              });
              if (!result.ok) {
                return { ok: false, error: result.error };
              }
              return { ok: true };
            },
          }
        : {},
    );
    runtimeRoot.bind({ portId: 'plugin-host', value: nextPluginHost });
    runtimeRoot.bind({ portId: 'control-center', value: nextControlCenter });
    runtimeRoot.require(['plugin-host', 'control-center']);
    pluginStartRequestedRef.current = false;
    const pluginHost = runtimeRoot.resolve<PluginHost>('plugin-host');
    const controlCenter = runtimeRoot.resolve<ClientControlCenter>('control-center');
    controlCenter.register(
      'plugin-host.dispose',
      new PluginHostControlNode(pluginHost),
      'plugin-host:dispose',
    );
    pluginHostRef.current = pluginHost;
    controlCenterRef.current = controlCenter;
  }
  const pluginHost = pluginHostRef.current;
  const controlCenter = controlCenterRef.current;
  useEffect(() => {
    pluginRuntimeOwnersRef.current += 1;
    return () => {
      pluginRuntimeOwnersRef.current -= 1;
      if (
        pluginRuntimeOwnersRef.current > 0
        || pluginDisposeQueuedRef.current
        || !controlCenter
        || !pluginHost
      ) {
        return;
      }
      pluginDisposeQueuedRef.current = true;
      queueMicrotask(() => {
        pluginDisposeQueuedRef.current = false;
        if (pluginRuntimeOwnersRef.current > 0) {
          return;
        }
        void controlCenter.execute({
          command: createControlCommand(
            'plugin-host.dispose',
            'app-unmount-1',
            'app-unmount',
            { reason: 'app-unmount' },
          ),
          subject: 'app-shell',
          capabilities: ['plugin-host:dispose'],
          idempotencyKey: 'plugin-host.dispose:app-unmount',
        }).then((result) => {
          if (!result.ok) {
            console.error('[zterm:control-center] plugin-host dispose failed', result.error);
          }
        }).catch((error) => {
          console.error('[zterm:control-center] plugin-host dispose failed', error);
        });
      });
    };
  }, [controlCenter, pluginHost]);
  useEffect(() => {
    if (pluginStartRequestedRef.current) {
      return;
    }
    pluginStartRequestedRef.current = true;
    const startPlugins = () => {
      void pluginHost.startAll().then(() => {
        setPluginRuntimeReady(true);
      }).catch((error: unknown) => {
        setPluginRuntimeError(error instanceof Error ? error : new Error(String(error)));
      });
    };
    if (!isDagpipeNativeCapable()) {
      startPlugins();
      return;
    }
    void runDagpipePhase6Composition({
      execution_id: 'app-composition-gate',
      attempt_id: '1',
      inputs: {
        'arc.composition_request': {
          runtimeId: 'app-shell',
          ports: ['plugin-host', 'control-center'],
        },
        'arc.plugin_manifest': {
          pluginId: 'zterm-core',
          capabilities: [],
          uiSlots: [],
        },
      },
    }).then((result) => {
      if (!result.ok) {
        setPluginRuntimeError(new Error(String(result.error)));
        return;
      }
      startPlugins();
    }).catch((error: unknown) => {
      setPluginRuntimeError(error instanceof Error ? error : new Error(String(error)));
    });
  }, [pluginHost]);
  const networkIdentityRuntime = useMemo(() => (
    pluginRuntimeReady && Capacitor.isNativePlatform()
      ? createNetworkIdentityRuntime({
        sampleInterfaces: pluginHost.readCapability<typeof readNativeNetworkIdentitySnapshot>(
          'network:sample-interfaces',
        ),
      })
      : undefined
  ), [pluginHost, pluginRuntimeReady]);
  const debugConsoleRender = pluginRuntimeReady && pluginHost.hasUiSlot(DEBUG_CONSOLE_UI_SLOT_ID)
    ? pluginHost
      .readUiSlot<TerminalDebugOverlayProps>(DEBUG_CONSOLE_UI_SLOT_ID)
      .render
    : undefined;
  const sessionDrawerRender = pluginRuntimeReady && pluginHost.hasUiSlot(SESSION_DRAWER_UI_SLOT_ID)
    ? pluginHost
      .readUiSlot<SessionDrawerUiProps>(SESSION_DRAWER_UI_SLOT_ID)
      .render
    : undefined;
  const fileBrowserRender = pluginRuntimeReady && pluginHost.hasUiSlot(FILE_BROWSER_UI_SLOT_ID)
    ? pluginHost
      .readUiSlot<FileBrowserUiProps>(FILE_BROWSER_UI_SLOT_ID)
      .render
    : undefined;
  const settingsUpdateRender = pluginRuntimeReady && pluginHost.hasUiSlot(SETTINGS_UPDATE_UI_SLOT_ID)
    ? pluginHost
      .readUiSlot<SettingsUpdateUiProps>(SETTINGS_UPDATE_UI_SLOT_ID)
      .render
    : undefined;
  const remoteWindowRender = pluginRuntimeReady && pluginHost.hasUiSlot(REMOTE_WINDOW_UI_SLOT_ID)
    ? pluginHost
      .readUiSlot<RemoteWindowUiProps>(REMOTE_WINDOW_UI_SLOT_ID)
      .render
    : undefined;
  const quickBarRender = pluginRuntimeReady && pluginHost.hasUiSlot(QUICKBAR_UI_SLOT_ID)
    ? pluginHost
      .readUiSlot<QuickBarUiProps>(QUICKBAR_UI_SLOT_ID)
      .render
    : undefined;
  const terminalShellRender = pluginRuntimeReady && pluginHost.hasUiSlot(TERMINAL_SHELL_UI_SLOT_ID)
    ? pluginHost
      .readUiSlot<TerminalShellUiProps>(TERMINAL_SHELL_UI_SLOT_ID)
      .render
    : undefined;
  if (pluginRuntimeError) {
    console.error('[zterm:plugin-runtime-error]', pluginRuntimeError);
    return (
      <main
        style={{
          position: 'fixed',
          inset: 0,
          padding: '16px',
          display: 'grid',
          placeItems: 'center',
          backgroundColor: '#16191f',
          color: '#f5f7fb',
        }}
      >
        <section style={{ width: 'min(100%, 420px)', display: 'grid', gap: '12px' }}>
          <h1 style={{ margin: 0, fontSize: '20px' }}>应用初始化失败</h1>
          <p style={{ margin: 0, lineHeight: 1.5, color: '#9b9da5' }}>
            {pluginRuntimeError.message || String(pluginRuntimeError)}
          </p>
          <button
            type="button"
            onClick={() => window.location.reload()}
            style={{
              minHeight: '44px',
              border: 0,
              borderRadius: '8px',
              background: '#38d47d',
              color: '#07110b',
              fontWeight: 700,
            }}
          >
            重新加载
          </button>
        </section>
      </main>
    );
  }

  return (
    <SessionProvider
      terminalCacheLines={bridgeSettings.terminalCacheLines}
      bridgeSettings={bridgeSettings}
      appForegroundActive={appForegroundActive}
      foregroundResumeEpoch={foregroundResumeEpoch}
      latestSessionHostsRef={latestSessionHostsRef}
      networkIdentity={networkIdentityRuntime}
    >
      <AppContent
        initialStream={initialStream}
        bridgeSettings={bridgeSettings}
        setBridgeSettings={setBridgeSettings}
        appForegroundActive={appForegroundActive}
        onForegroundActiveChange={setAppForegroundActive}
        onForegroundResume={handleForegroundResume}
        latestSessionHostsRef={latestSessionHostsRef}
        networkIdentity={networkIdentityRuntime}
        renderDebugConsole={debugConsoleRender}
        renderSessionDrawer={sessionDrawerRender}
        renderFileBrowser={fileBrowserRender}
        renderSettingsUpdate={settingsUpdateRender}
        renderRemoteWindow={remoteWindowRender}
        renderQuickBar={quickBarRender}
        renderTerminalShell={terminalShellRender}
      />
    </SessionProvider>
  );
}

export function createAppPluginHost(): PluginHost {
  const host = createPluginHost();
  host.provideCapability('network:native-snapshot', readNativeNetworkIdentitySnapshot);
  host.install(
    {
      pluginId: 'network-identity',
      version: '1.0.0',
      requires: ['network:native-snapshot'],
      provides: ['network:sample-interfaces'],
    },
    { create: () => new NetworkIdentityCapabilityPlugin() },
  );
  host.install(
    {
      pluginId: 'debug-console',
      version: '1.0.0',
      requires: [],
      provides: [],
      providesUiSlots: [DEBUG_CONSOLE_UI_SLOT_ID],
    },
    { create: () => new DebugConsoleUiPlugin() },
  );
  host.install(
    {
      pluginId: 'session-drawer',
      version: '1.0.0',
      requires: [],
      provides: [],
      providesUiSlots: [SESSION_DRAWER_UI_SLOT_ID],
    },
    { create: () => new SessionDrawerUiPlugin() },
  );
  host.install(
    {
      pluginId: 'file-browser',
      version: '1.0.0',
      requires: [],
      provides: [],
      providesUiSlots: [FILE_BROWSER_UI_SLOT_ID],
    },
    { create: () => new FileBrowserUiPlugin() },
  );
  host.install(
    {
      pluginId: 'settings-update',
      version: '1.0.0',
      requires: [],
      provides: [],
      providesUiSlots: [SETTINGS_UPDATE_UI_SLOT_ID],
    },
    { create: () => new SettingsUpdateUiPlugin() },
  );
  host.install(
    {
      pluginId: 'remote-window',
      version: '1.0.0',
      requires: [],
      provides: [],
      providesUiSlots: [REMOTE_WINDOW_UI_SLOT_ID],
    },
    { create: () => new RemoteWindowUiPlugin() },
  );
  host.install(
    {
      pluginId: 'quickbar',
      version: '1.0.0',
      requires: [],
      provides: [],
      providesUiSlots: [QUICKBAR_UI_SLOT_ID],
    },
    { create: () => new QuickBarUiPlugin() },
  );
  host.install(
    {
      pluginId: 'terminal-shell',
      version: '1.0.0',
      requires: [],
      provides: [],
      providesUiSlots: [TERMINAL_SHELL_UI_SLOT_ID],
    },
    { create: () => new TerminalShellUiPlugin() },
  );
  return host;
}
