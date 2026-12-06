/**
 * App - 主应用入口
 * 只负责页面级切换与跨页 orchestration。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { MutableRefObject } from 'react';
import { App as CapacitorApp } from '@capacitor/app';
import { Capacitor } from '@capacitor/core';
import { LocalNotifications } from '@capacitor/local-notifications';
import {
  PermissionChecklistModal,
  parseConnectionConfigShareLink,
  usePermissionChecklist,
} from '@zterm/shared';
import { createAndroidPermissionChecklistAdapter } from './lib/android-permission-checklist';
import { TmuxSessionPickerSheet } from './components/tmux/TmuxSessionPickerSheet';
import { ZtermDialog } from './components/terminal/ZtermDialog';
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
  setZtermVerificationDownload,
  type ZtermVerificationDownloadTarget,
} from './lib/zterm-verification-queue';
import { parseZtermVerificationDownloadLink } from './lib/zterm-verification-download-link';
import { applyTraversalRelaySettings } from './lib/traversal-relay-client';
import { APP_VERSION, APP_VERSION_CODE } from './lib/app-version';
import {
  compileDagpipeAllPhases,
  isDagpipeNativeCapable,
  runDagpipePhase6Control,
  runDagpipePhase6Composition,
} from './lib/dagpipe-native-client';
import { useFileBrowserSessionPortOwner } from './lib/plugin-file-browser/file-browser-session-port';
import { buildAppUpdateManifestCandidates } from './lib/app-update-relay-manifest';
import { resolveSettingsTheme } from './lib/mobile-ui';
import type { AppUpdateManifestCandidate, AppUpdateRouteSnapshot } from './lib/app-update';
import { registerClientDebugSnapshotSource } from './lib/client-debug-snapshot';
import { openConnectionsPage, openTerminalPage } from './lib/page-state';
import { ConnectionsPage } from './pages/ConnectionsPage';
import { ConnectionPropertiesPage } from './pages/ConnectionPropertiesPage';
import { AmbientButton } from './components/ambient';
import { SettingsPage } from './pages/SettingsPage';
import { TerminalPage } from './pages/TerminalPage';
import { emitTerminalUiIntent } from './pages/terminal-ui-intent-channel';
import { projectHomeSavedConnections } from './lib/home-connection-projection';
import type { Host, TerminalWidthMode } from './lib/types';
import { useBackgroundLiveSessionHandoff } from './hooks/useOpenTabLifecycleEffects';
import { useAttachmentNotifications } from './hooks/useAttachmentNotifications';
import { buildTransportTargetKey } from './lib/session-transport-runtime';
import { parseAndroidNotificationDeepLink } from './lib/android-notification-deep-link';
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
  const [connectionsFocusNonce, setConnectionsFocusNonce] = useState(0);
  const [pendingPaneAttachIntent, setPendingPaneAttachIntent] = useState<{ sessionIds: string[]; paneId: string; nonce: number } | null>(null);
  const appUpdateRouteRef = useRef<AppUpdateRouteSnapshot | undefined>(undefined);
  const appUpdateManifestCandidatesRef = useRef<AppUpdateManifestCandidate[]>([]);
  const [appDialog, setAppDialog] = useState<{
    tone: 'info' | 'success' | 'warning' | 'error';
    title: string;
    message: string;
  } | null>(null);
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
  const { relayDevices, refreshControlDirectory } = useRelayDeviceStream({
    bridgeSettings,
    setBridgeSettings,
    onPersistenceError: reportBridgeSettingsPersistenceFailure,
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
    recordBackgroundEnteredAt,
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
  const { remoteWindowShortcutActions, setRemoteWindowShortcutActions } = useRemoteWindowShortcutStorage();
  const shortcutFrequencyStorage = useShortcutFrequencyStorage();
  const { drafts: sessionDrafts, setDraft: setSessionDraft, clearDraft: clearSessionDraft, pruneDrafts } = useSessionDraftStorage();
  const { sessionGroups, setSessionGroupSelection, markSessionGroupEntered, deleteSessionGroup, pruneSessionGroupSelectionToRemoteTruth } = useSessionHistoryStorage(relayDevices);
  const sessions = state.sessions;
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

  useEffect(() => {
    let disposed = false;
    let listenerHandle: { remove: () => Promise<void> | void } | null = null;
    const handleAppUrl = (url: unknown) => {
      if (typeof url !== 'string' || !url.trim()) {
        return;
      }
      if (url.startsWith('zterm://file-download-verification')) {
        const parsed = parseZtermVerificationDownloadLink(url);
        const remoteCwd = parsed.remotePath;
        const fileName = parsed.fileName;
        const size = parsed.size;
        console.log('[zterm:file-download-verification]', { remoteCwd, fileName, size, url });
        setZtermVerificationDownload({
          remotePath: remoteCwd,
          fileName: fileName || '',
          size,
        });
        setPendingVerificationSessionTarget((current) => {
          if (
            current?.remotePath === remoteCwd
            && current.fileName === fileName
            && current.size === size
          ) {
            return current;
          }
          return {
            remotePath: remoteCwd,
            fileName: fileName || '',
            size,
          };
        });
        return;
      }
      const deepLink = parseAndroidNotificationDeepLink(url);
      if (deepLink.kind === 'session-open') {
        openSessionDeepLinkRef.current?.(
          deepLink.value.targetKey,
          deepLink.value.channelId,
          deepLink.value.sessionName,
        );
        return;
      }
      if (deepLink.kind === 'invalid') {
          setAppDialog({
            tone: 'error',
            title: '会话入口无效',
            message: deepLink.message,
          });
          return;
      }
      if (!url.startsWith('zterm://connection/import') && !url.startsWith('https://zterm.app/connection/import')) {
        return;
      }
      const result = handleImportConnectionShareLink(url);
      if (!result.ok) {
        setAppDialog({
          tone: 'error',
          title: '导入失败',
          message: result.error,
        });
        return;
      }
      setAppDialog({
        tone: 'success',
        title: '导入成功',
        message: `已导入连接：${result.name}`,
      });
    };
    const listenerResult = CapacitorApp.addListener('appUrlOpen', (event) => {
      handleAppUrl(event.url);
    });
    void Promise.resolve(listenerResult).then((handle) => {
      if (!handle) {
        return;
      }
      if (disposed) {
        void handle.remove();
        return;
      }
      listenerHandle = handle;
    }).catch((error) => {
      setAppDialog({
        tone: 'error',
        title: '会话入口监听失败',
        message: error instanceof Error ? error.message : String(error),
      });
    });
    void (typeof CapacitorApp.getLaunchUrl === 'function'
      ? CapacitorApp.getLaunchUrl()
      : Promise.resolve({ url: undefined })).then((launch) => {
      if (!disposed && launch?.url) {
        handleAppUrl(launch.url);
      }
    }).catch((error) => {
      if (!disposed) {
        setAppDialog({
          tone: 'error',
          title: '读取启动入口失败',
          message: error instanceof Error ? error.message : String(error),
        });
      }
    });
      return () => {
        disposed = true;
        if (listenerHandle) {
          void listenerHandle.remove();
        }
      };
  }, [handleImportConnectionShareLink]);

  // Notification tap: open the attachment drawer when the user taps an
  // attachment notification. The drawer lives in TerminalPage, so bridge via
  // a window event (same pattern as SESSION_STATUS_EVENT). Tapping a
  // session-stopped notification jumps straight into that tmux session.
  const handleStoppedSessionNotificationRef = useRef<((sessionName: string) => void) | null>(null);
  const openSessionDeepLinkRef = useRef<((targetKey: string, channelId: string, sessionName: string) => void) | null>(null);
  const handleOpenSingleTmuxSessionRef = useRef<((target: BridgeTarget, sessionName: string) => void) | null>(null);
  const openVerificationSessionRef = useRef<((options: VerificationSessionOpenOptions) => void) | null>(null);
  const [pendingVerificationSessionTarget, setPendingVerificationSessionTarget] = useState<ZtermVerificationDownloadTarget | null>(null);

  useEffect(() => {
    if (!Capacitor.isNativePlatform()) {
      return;
    }
    let handle: { remove: () => Promise<void> } | null = null;
    let disposed = false;
    void LocalNotifications.addListener('localNotificationActionPerformed', (data: { actionId: string; notification?: { title?: string | null; extra?: Record<string, unknown> | null } }) => {
      const { notification } = data;
      const title = notification?.title;
      const extra = notification?.extra as { kind?: string; sessionName?: string; attachmentId?: string } | undefined;
      const isAttachmentNotification = extra?.kind === 'attachment'
        || (typeof title === 'string' && title.includes('附件'));
      if (isAttachmentNotification) {
        emitTerminalUiIntent({
          kind: 'open-attachment-drawer',
          ...(extra?.kind === 'attachment' && typeof extra.attachmentId === 'string'
            ? { previewAttachmentId: extra.attachmentId }
            : {}),
        });
        return;
      }
      if (extra?.kind === 'session-stopped'
        && typeof extra.sessionName === 'string'
        && extra.sessionName.trim()) {
        handleStoppedSessionNotificationRef.current?.(extra.sessionName.trim());
      }
    }).then((listener) => {
      if (disposed) {
        void listener.remove();
        return;
      }
      handle = listener;
    });
    return () => {
      disposed = true;
      if (handle) {
        void handle.remove();
      }
    };
  }, []);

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
    handleCloseSession,
    auditOpenTabsAgainstRemoteSessions,
  } = useOpenTabRuntime({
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
    recordBackgroundEnteredAt,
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
    if (!session || session.state === 'closed' || !session.sessionName.trim()) {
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

  const handleSwitchSessionWithHistory = useCallback((sessionId: string) => {
    markRuntimeSessionEntered(sessionId);
    handleSwitchSession(sessionId);
  }, [handleSwitchSession, markRuntimeSessionEntered]);

  useEffect(() => registerClientDebugSnapshotSource('app-shell', () => ({
    page: pageState.kind,
    activeRuntimeSessionId: state.activeSessionId,
    runtimeSessionIds: state.sessions.map((session) => session.id),
    terminalSessionIds: sessionIds,
    terminalActiveSessionId: terminalActiveSession?.id || null,
    terminalActiveSessionRoute: {
      resolvedPath: terminalActiveSession?.resolvedPath || null,
      resolvedRelayTransport: terminalActiveSession?.resolvedRelayTransport || null,
      resolvedEndpoint: terminalActiveSession?.resolvedEndpoint || null,
      selectedIcePair: terminalActiveSession?.selectedIcePair || null,
      lastConnectStage: terminalActiveSession?.lastConnectStage || null,
      lastError: terminalActiveSession?.lastError || null,
    },
    relayConfigured: Boolean(bridgeSettings.traversalRelay?.accessToken),
    runtimeVersionCode,
    appUpdateStage: appUpdatePreferences.manifestUrl.trim() ? updateStage : 'idle',
    updateChecking,
    updateInstalling,
    updateError,
    updateManifestUrlConfigured: Boolean(appUpdatePreferences.manifestUrl.trim()),
    updateManifestSource: appUpdatePreferences.manifestSource || 'none',
    updateAutoCheckOnLaunch: Boolean(appUpdatePreferences.autoCheckOnLaunch),
    latestManifestVersionCode: latestManifest?.versionCode || null,
    latestManifestVersionName: latestManifest?.versionName || null,
    availableManifestVersionCode: availableManifest?.versionCode || null,
    availableManifestVersionName: availableManifest?.versionName || null,
  })), [
    appUpdatePreferences.autoCheckOnLaunch,
    appUpdatePreferences.manifestUrl,
    availableManifest?.versionCode,
    availableManifest?.versionName,
    bridgeSettings.traversalRelay?.accessToken,
    latestManifest?.versionCode,
    latestManifest?.versionName,
    pageState.kind,
    runtimeVersionCode,
    sessionIds,
    state.activeSessionId,
    state.sessions,
    terminalActiveSession?.id,
    updateChecking,
    updateError,
    updateInstalling,
    updateStage,
  ]);

  useEffect(() => {
    if (!isDagpipeNativeCapable()) {
      return;
    }
    let cancelled = false;
    void compileDagpipeAllPhases().then((result) => {
      if (cancelled) {
        return;
      }
      if (!result.ok) {
        // eslint-disable-next-line no-console
        console.error('[dagpipe] all-phase native compile failed', result.error);
        return;
      }
      // Real native entry on device: the Rust core compiles all four approved
      // Android/daemon graphs in the installed runtime before the app proceeds. The
      // current Android client still uses TS graph owners until the
      // operational DAGpipe parity gate passes; this probe proves the native
      // bridge is present and loaded.
      // eslint-disable-next-line no-console
      console.log('[dagpipe] all-phase native compiled', {
        graphs: result.graphs,
      });
    }).catch((error: unknown) => {
      if (cancelled) {
        return;
      }
      // eslint-disable-next-line no-console
      console.error('[dagpipe] all-phase native compile failed', error);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const handleOpenConnectionsPageWithAudit = useCallback(() => {
    handleOpenConnectionsPage();
    void auditOpenTabsAgainstRemoteSessions('connections-page-open').catch((error) => {
      console.error('[App] Failed to audit remote session truth on connections page open:', error);
    });
  }, [auditOpenTabsAgainstRemoteSessions, handleOpenConnectionsPage]);

  const handleSettingsBackToConnections = useCallback(() => {
    setConnectionsFocusNonce((current) => current + 1);
    handleOpenConnectionsPageWithAudit();
  }, [handleOpenConnectionsPageWithAudit]);
  const handleConsumeConnectionsFocus = useCallback(() => {
    setConnectionsFocusNonce(0);
  }, []);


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
        candidate.state !== 'closed'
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

  const [pendingStreamLaunchIntent, setPendingStreamLaunchIntent] = useState<{
    nonce: number;
    sessionId: string;
    target: import('./lib/types').RemoteWindowStreamTargetManifest;
  } | null>(null);

  const handleResumeHomeSession = useCallback((sessionId: string) => {
    handleSwitchSessionWithHistory(sessionId);
    ensureTerminalPageVisible();
  }, [ensureTerminalPageVisible, handleSwitchSessionWithHistory]);

  const handleConnectStreamTarget = useCallback((
    sessionId: string,
    target: import('./lib/types').RemoteWindowStreamTargetManifest,
  ) => {
    handleSwitchSessionWithHistory(sessionId);
    ensureTerminalPageVisible();
    setPendingStreamLaunchIntent({ nonce: Date.now(), sessionId, target });
  }, [ensureTerminalPageVisible, handleSwitchSessionWithHistory]);

  const appTheme = useMemo(
    () => resolveSettingsTheme(bridgeSettings.terminalShellSkin),
    [bridgeSettings.terminalShellSkin],
  );

  useEffect(() => {
    const root = document.documentElement;
    const isBlack = appTheme.isDark;
    const themeVariables: Record<string, string> = {
      '--zterm-settings-background': appTheme.background,
      '--zterm-settings-surface': appTheme.surface,
      '--zterm-settings-field': appTheme.field,
      '--zterm-settings-text': appTheme.text,
      '--zterm-settings-muted': appTheme.muted,
      '--zterm-settings-border': appTheme.border,
      '--zterm-settings-accent': appTheme.accent,
      '--zterm-settings-accent-text': appTheme.accentText,
      '--zterm-settings-accent-soft': `color-mix(in srgb, ${appTheme.accent} 14%, transparent)`,
      '--zterm-settings-accent-border': `color-mix(in srgb, ${appTheme.accent} 38%, transparent)`,
      '--zterm-settings-success': isBlack ? '#d9f0e4' : '#1f8f55',
      '--zterm-settings-success-soft': isBlack
        ? 'rgba(217,240,228,0.14)'
        : 'rgba(31,143,85,0.12)',
      '--zterm-settings-warning': isBlack ? '#ffb454' : '#8f5b00',
      '--zterm-settings-warning-soft': isBlack
        ? 'rgba(255,180,84,0.14)'
        : 'rgba(143,91,0,0.12)',
      '--zterm-settings-danger': appTheme.danger,
      '--zterm-settings-danger-soft': isBlack
        ? 'rgba(255,122,134,0.14)'
        : 'rgba(180,35,58,0.10)',
      '--zterm-settings-danger-border': isBlack
        ? 'rgba(255,122,134,0.38)'
        : 'rgba(180,35,58,0.30)',
      '--zterm-settings-video-bg': isBlack ? '#10141a' : '#050608',
      '--zterm-settings-shadow': appTheme.shadow,
      '--zterm-dialog-info': appTheme.accent,
      '--zterm-dialog-info-soft': `color-mix(in srgb, ${appTheme.accent} 14%, transparent)`,
      '--zterm-dialog-info-border': `color-mix(in srgb, ${appTheme.accent} 38%, transparent)`,
      '--zterm-dialog-success': isBlack ? '#d9f0e4' : '#1f8f55',
      '--zterm-dialog-success-soft': isBlack
        ? 'rgba(217,240,228,0.14)'
        : 'rgba(31,143,85,0.12)',
      '--zterm-dialog-success-border': isBlack
        ? 'rgba(217,240,228,0.38)'
        : 'rgba(31,143,85,0.30)',
      '--zterm-dialog-warning': isBlack ? '#ffb454' : '#8f5b00',
      '--zterm-dialog-warning-soft': isBlack
        ? 'rgba(255,180,84,0.14)'
        : 'rgba(143,91,0,0.12)',
      '--zterm-dialog-warning-border': isBlack
        ? 'rgba(255,180,84,0.38)'
        : 'rgba(143,91,0,0.30)',
      '--zterm-dialog-error': appTheme.danger,
      '--zterm-dialog-error-soft': isBlack
        ? 'rgba(255,122,134,0.14)'
        : 'rgba(180,35,58,0.10)',
      '--zterm-dialog-error-border': isBlack
        ? 'rgba(255,122,134,0.38)'
        : 'rgba(180,35,58,0.30)',
      '--zterm-dialog-accent-text': isBlack ? '#111315' : '#ffffff',
    };
    for (const [name, value] of Object.entries(themeVariables)) {
      root.style.setProperty(name, value);
    }
    root.style.colorScheme = isBlack ? 'dark' : 'light';
    root.dataset.terminalShellSkin = isBlack ? 'black' : 'light';
    try {
      (window as unknown as { ZTermSystemBars?: { setLight?: (light: boolean) => void } })
        .ZTermSystemBars?.setLight?.(!isBlack);
    } catch {
      // ignore outside Android WebView
    }
  }, [appTheme]);

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        backgroundColor: appTheme.background,
        color: appTheme.text,
        ['--zterm-settings-background' as string]: appTheme.background,
        ['--zterm-settings-surface' as string]: appTheme.surface,
        ['--zterm-settings-field' as string]: appTheme.field,
        ['--zterm-settings-text' as string]: appTheme.text,
        ['--zterm-settings-muted' as string]: appTheme.muted,
        ['--zterm-settings-border' as string]: appTheme.border,
        ['--zterm-settings-accent' as string]: appTheme.accent,
        ['--zterm-settings-accent-text' as string]: appTheme.accentText,
        ['--zterm-settings-accent-soft' as string]: `color-mix(in srgb, ${appTheme.accent} 14%, transparent)`,
        ['--zterm-settings-accent-border' as string]: `color-mix(in srgb, ${appTheme.accent} 38%, transparent)`,
        ['--zterm-settings-success' as string]: appTheme.isDark ? '#d9f0e4' : '#1f8f55',
        ['--zterm-settings-success-soft' as string]: appTheme.isDark
          ? 'rgba(217,240,228,0.14)'
          : 'rgba(31,143,85,0.12)',
        ['--zterm-settings-warning' as string]: appTheme.isDark ? '#ffb454' : '#8f5b00',
        ['--zterm-settings-warning-soft' as string]: appTheme.isDark
          ? 'rgba(255,180,84,0.14)'
          : 'rgba(143,91,0,0.12)',
        ['--zterm-settings-danger' as string]: appTheme.danger,
        ['--zterm-settings-danger-soft' as string]: appTheme.isDark
          ? 'rgba(255,122,134,0.14)'
          : 'rgba(180,35,58,0.10)',
        ['--zterm-settings-danger-border' as string]: appTheme.isDark
          ? 'rgba(255,122,134,0.38)'
          : 'rgba(180,35,58,0.30)',
        ['--zterm-settings-video-bg' as string]: appTheme.isDark ? '#10141a' : '#050608',
        ['--zterm-settings-shadow' as string]: appTheme.shadow,
        display: 'flex',
        justifyContent: 'center',
        overflow: 'hidden',
        overscrollBehavior: 'none',
      }}
    >
      <div style={{ width: '100%', height: '100%', overflow: 'hidden' }}>
        {pageState.kind === 'connections' && (
          <ConnectionsPage
            savedConnections={homeSavedConnections}
            activeSessions={terminalSessions}
            activeSessionId={terminalActiveSession?.id || null}
            relayDevices={relayDevices}
            onResumeSession={handleResumeHomeSession}
            onOpenSavedConnection={handleOpenSavedConnection}
            onRequestStreamTargets={requestRemoteWindowTargets}
            onConnectStreamTarget={handleConnectStreamTarget}
            onPrepareStreamHost={handlePrepareStreamHost}
            onOpenSettings={handleOpenSettingsPage}
            focusSettingsButtonNonce={connectionsFocusNonce}
            onFocusSettingsButtonConsumed={handleConsumeConnectionsFocus}
          />
        )}

        {pageState.kind === 'connection-properties' && (
          <ConnectionPropertiesPage
            host={editingHost}
            draft={editingDraft}
            shareableHosts={hosts}
            quickActions={quickActions}
            shortcutActions={shortcutActions}
            bridgeSettings={bridgeSettings}
            onImportConnectionLink={handleImportConnectionShareLink}
            onSave={handleSaveHost}
            onCancel={handleCancelHostForm}
          />
        )}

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
            renderSettingsUpdate={renderSettingsUpdate}
            onBack={handleSettingsBackToConnections}
          />
        )}

        {pageState.kind === 'terminal' && (
          <TerminalPage
            appForegroundActive={appForegroundActive}
            sessions={terminalSessions}
            sessionGroups={sessionGroups}
            activeSession={terminalActiveSession}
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
            pendingStreamLaunchIntent={pendingStreamLaunchIntent}
            onStreamLaunchIntentConsumed={(nonce) => {
              setPendingStreamLaunchIntent((current) => (current?.nonce === nonce ? null : current));
            }}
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
            onTerminalInput={handleTerminalInput}
            onTerminalViewportChange={handleTerminalViewportChange}
            onTerminalWidthModeChange={handleTerminalWidthModeChange}
            onLiveSessionIdsChange={setLiveSessionIds}
            onActiveBodySubscriptionSuppressedChange={setActiveBodySubscriptionSuppressed}
            inputResetEpochBySession={inputResetEpochBySession}
            followResetEpoch={followResetEpoch}
            onImagePaste={sendImagePaste}
            onFileAttach={sendFileAttach}
            onOpenSettings={handleOpenSettingsPage}
            onRequestRemoteScreenshot={requestRemoteScreenshot}
            virtualMicSupported={virtualMicSnapshot?.supported ?? false}
            virtualMicActive={virtualMicSnapshot?.active ?? false}
            virtualMicPending={virtualMicSnapshot?.pending ?? false}
            virtualMicPttActive={virtualMicSnapshot?.pttActive ?? false}
            onToggleVirtualMic={() => { void toggleVirtualMic?.(); }}
            onStartVirtualMicPtt={(pttKey) => { void startVirtualMicPtt?.(pttKey); }}
            onStopVirtualMicPtt={() => { void stopVirtualMicPtt?.(); }}
            onRequestRemoteWindowTargets={requestRemoteWindowTargets}
            onRequestRemoteWindowStreamStart={requestRemoteWindowStreamStart}
            onUpdateRemoteWindowStreamQuality={updateRemoteWindowStreamQuality}
            onSetRemoteWindowBrowserUserAgent={setRemoteWindowBrowserUserAgent}
            onUpdateRemoteWindowFocus={updateRemoteWindowFocus}
            onStopRemoteWindowStream={stopRemoteWindowStream}
            onCloseRemoteWindowStream={closeRemoteWindowStream}
            onSendRemoteWindowInput={sendRemoteWindowInput}
            onResizeRemoteWindowTarget={resizeRemoteWindowTarget}
            quickActions={quickActions}
            shortcutActions={shortcutActions}
            remoteWindowShortcutActions={remoteWindowShortcutActions}
            onQuickActionInput={handleQuickActionInput}
            onQuickActionsChange={setQuickActions}
            onShortcutActionsChange={setShortcutActions}
            onRemoteWindowShortcutActionsChange={setRemoteWindowShortcutActions}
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
        )}
      </div>

      {/* 屏幕方向转换按钮（视频播放器式）：默认锁定方向不随手机姿势自动切换；
          物理姿态与锁定方向不一致时在此角落弹出小按钮，点击锁定姿态方向。
          垂直居中右侧——不覆盖顶部/底部浮动标签（quickbar 固定簇等） */}
      {screenOrientationLock.showSwitchButton &&
        screenOrientationLock.pendingTarget && (
          <AmbientButton
            type="button"
            data-testid="screen-orientation-switch-button"
            aria-label={`切换到${screenOrientationLock.pendingTarget === 'landscape' ? '横屏' : '竖屏'}`}
            onClick={() => {
              screenOrientationLock.requestOrientationSwitch();
            }}
            style={{
              position: 'fixed',
              right: 14,
              top: '50%',
              transform: 'translateY(-50%)',
              width: 40,
              height: 40,
              borderRadius: 20,
              border: 'none',
              backgroundColor: 'var(--zterm-settings-surface)',
              color: 'var(--zterm-settings-text)',
              fontSize: 18,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              boxShadow: 'var(--zterm-settings-shadow)',
              zIndex: 2147483000,
              cursor: 'pointer',
              padding: 0,
            }}
          >
            ↻
          </AmbientButton>
        )}

      <TmuxSessionPickerSheet
        mode={pickerMode === 'quick-tab' ? 'quick-tab' : pickerMode === 'edit-group' ? 'edit-group' : 'new-connection'}
        open={pickerMode !== null}
        servers={bridgeSettings.servers}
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
        initialTarget={pickerTarget}
        initialSelectedSessions={pickerInitialSessions}
        onClose={closePicker}
        onSwitchOpenTab={handleSwitchSessionWithHistory}
        onRenameOpenTab={handleRenameSession}
        onCloseOpenTab={handleCloseSession}
        onOpenTmuxSession={handleOpenSingleTmuxSession}
        onOpenMultipleTmuxSessions={handleOpenMultipleTmuxSessions}
        onSelectCleanSession={handleSelectCleanSession}
        onKillTmuxSession={(target, sessionName) => handleCloseGroupSession(target, sessionName)}
        shareableHosts={hosts}
        quickActions={quickActions}
            shortcutActions={shortcutActions}
            onImportConnectionLink={handleImportConnectionShareLink}
            onSaveGroupSelection={(target, sessionNames) => {
              handleSaveServerGroupSelection(target, sessionNames);
              closePicker();
        }}
        onRemoteSessionsRefreshed={(target, sessionNames) => {
          handleRemoteSessionsRefreshed(target, sessionNames);
        }}
      />

      {availableManifest && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 300,
            backgroundColor: 'var(--zterm-sheet-overlay, rgba(8, 12, 18, 0.48))',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '24px',
          }}
        >
          <div
            style={{
              width: 'min(420px, calc(100vw - 24px))',
              borderRadius: '24px',
              backgroundColor: 'var(--zterm-settings-surface)',
              color: 'var(--zterm-settings-text)',
              border: '1px solid var(--zterm-settings-border)',
              boxShadow: 'var(--zterm-settings-shadow)',
              padding: '22px',
              display: 'flex',
              flexDirection: 'column',
              gap: '14px',
            }}
          >
            <div>
              <div style={{ fontSize: '22px', fontWeight: 800 }}>发现新版本</div>
              <div style={{ marginTop: '6px', fontSize: '14px', lineHeight: 1.6, color: 'var(--zterm-settings-muted)' }}>
                支持后台断点续传下载，无需停留在此界面，下载完成后会自动提示安装。
              </div>
            </div>

            <div
              style={{
                borderRadius: '18px',
                backgroundColor: 'var(--zterm-settings-field)',
                padding: '14px 16px',
                display: 'flex',
                flexDirection: 'column',
                gap: '6px',
              }}
            >
              <div style={{ fontSize: '14px', fontWeight: 700 }}>Remote: {availableManifest.versionName}</div>
              <div style={{ fontSize: '13px', color: 'var(--zterm-settings-muted)' }}>versionCode {availableManifest.versionCode}</div>
              {availableManifest.notes.map((item, index) => (
                <div key={`${item}-${index}`} style={{ fontSize: '13px', color: 'var(--zterm-settings-text)' }}>
                  - {item}
                </div>
              ))}
            </div>

            {updateError ? (
              <div style={{ fontSize: '13px', lineHeight: 1.5, color: 'var(--zterm-settings-danger)' }}>
                {updateError}
              </div>
            ) : null}

            <div style={{ display: 'grid', gap: '10px' }}>
              <AmbientButton
                onClick={() => {
                  void startBackgroundUpdate(availableManifest);
                }}
                disabled={updateInstalling || backgroundDownload.status === 'downloading'}
                style={{
                  minHeight: '46px',
                  borderRadius: '16px',
                  border: '1px solid var(--zterm-settings-accent-border)',
                  backgroundColor: 'var(--zterm-skeu-material)',
                  color: 'var(--zterm-settings-accent)',
                  fontWeight: 800,
                  cursor: updateInstalling ? 'wait' : 'pointer',
                }}
              >
                {backgroundDownload.status === 'downloading'
                  ? `后台下载中 ${backgroundDownload.percent}%`
                  : '后台下载更新'}
              </AmbientButton>
              <AmbientButton
                onClick={() => skipCurrentVersion(availableManifest)}
                style={{
                  minHeight: '42px',
                  borderRadius: '14px',
                  border: 'none',
                  backgroundColor: 'var(--zterm-settings-field)',
                  color: 'var(--zterm-settings-text)',
                  fontWeight: 700,
                }}
              >
                跳过当前版本
              </AmbientButton>
              <AmbientButton
                onClick={ignoreUntilManualCheck}
                style={{
                  minHeight: '42px',
                  borderRadius: '14px',
                  border: 'none',
                  backgroundColor: 'var(--zterm-settings-field)',
                  color: 'var(--zterm-settings-text)',
                  fontWeight: 700,
                }}
              >
                一直忽略，直到手动检查
              </AmbientButton>
              <AmbientButton
                onClick={dismissAvailableManifest}
                style={{
                  minHeight: '40px',
                  borderRadius: '14px',
                  border: '1px solid var(--zterm-settings-border)',
                  backgroundColor: 'var(--zterm-settings-surface)',
                  color: 'var(--zterm-settings-muted)',
                  fontWeight: 700,
                }}
              >
                先不处理
              </AmbientButton>
            </div>
          </div>
        </div>
      )}
      {readyUpdatePromptVisible && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="新版本已下载完成"
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 130,
            backgroundColor: 'var(--zterm-settings-overlay)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '24px',
          }}
        >
          <div
            style={{
              width: 'min(420px, calc(100vw - 24px))',
              borderRadius: '24px',
              backgroundColor: 'var(--zterm-settings-surface)',
              color: 'var(--zterm-settings-text)',
              border: '1px solid var(--zterm-settings-border)',
              boxShadow: 'var(--zterm-settings-shadow)',
              padding: '22px',
              display: 'flex',
              flexDirection: 'column',
              gap: '14px',
            }}
          >
            <div>
              <div style={{ fontSize: '20px', fontWeight: 800 }}>新版本已下载完成</div>
              <div style={{ marginTop: '6px', fontSize: '14px', lineHeight: 1.6, color: 'var(--zterm-settings-muted)' }}>
                ZTerm {backgroundDownload.versionName || ''} 已通过 SHA-256 校验，可立即安装升级。
              </div>
            </div>
            <div style={{ display: 'grid', gap: '10px' }}>
              <AmbientButton
                onClick={() => {
                  void installReadyUpdate();
                }}
                style={{
                  minHeight: '46px',
                  borderRadius: '16px',
                  border: '1px solid var(--zterm-settings-accent-border)',
                  backgroundColor: 'var(--zterm-skeu-material)',
                  color: 'var(--zterm-settings-accent)',
                  fontWeight: 800,
                }}
              >
                立即安装
              </AmbientButton>
              <AmbientButton
                onClick={dismissReadyUpdate}
                style={{
                  minHeight: '40px',
                  borderRadius: '14px',
                  border: '1px solid var(--zterm-settings-border)',
                  backgroundColor: 'var(--zterm-settings-surface)',
                  color: 'var(--zterm-settings-muted)',
                  fontWeight: 700,
                }}
              >
                稍后安装
              </AmbientButton>
            </div>
          </div>
        </div>
      )}
      <ZtermDialog
        open={Boolean(appDialog)}
        tone={appDialog?.tone || 'info'}
        title={appDialog?.title || ''}
        message={appDialog?.message}
        confirmLabel="知道了"
        onConfirm={() => setAppDialog(null)}
      />
      <PermissionChecklistModal
        open={permissionChecklist.isOpen}
        platformLabel="Android"
        items={permissionChecklist.items}
        summary={permissionChecklist.summary}
        isChecking={permissionChecklist.isChecking}
        isActivatingAll={permissionChecklist.isActivatingAll}
        onRequestItem={(id) => {
          void permissionChecklist.requestPermission(id);
        }}
        onActivateAll={() => {
          void permissionChecklist.activateAllPending();
        }}
        onRefresh={() => {
          void permissionChecklist.refresh();
        }}
        onDismiss={permissionChecklist.dismiss}
        onComplete={permissionChecklist.close}
      />
    </div>
  );
}

export default function App() {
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
