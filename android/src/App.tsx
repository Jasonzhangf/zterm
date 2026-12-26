// @policy-table
import {
  canSessionSendConnectedControl,
  generateWorkspaceId,
  isSessionOpenRuntimeEntry,
  resolveAndroidStageAspectRatio,
  sessionSemanticOwnersMatch,
} from '@zterm/shared';
import {
  APP_DEEP_LINK_SESSION_ROUTE_CHIPS,
  APP_DEEP_LINK_SESSION_ROUTE_TABLE,
} from './live-tui-runtime-chips';
import { rememberPlayingStream } from './pages/connections-page-helpers';
import { MinimalIcon } from './components/ambient';
import { createFileHubTransportPort, FileHubDrawer } from './pages/FileHubDrawer';
import {
  isAndroidShareIntentSupported,
  ShareIntent,
  type SharedIntentPayload,
} from './plugins/ShareIntentPlugin';
import {
  decideSuperHubDropRoute,
  harmonyDropSignalChannel,
  hasActiveRemoteWindowDropTarget,
  openFileHubSignalChannel,
  remoteWindowDirectDropChannel,
  resolveHarmonyDropItems,
  type ResolvedSuperHubDropItem,
} from './lib/harmony-drop-bridge';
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
import { SessionProvider, subscribeSessionStatusSignal, useSession } from './contexts/SessionContext';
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
import { openConnectionsPage, openStreamPage, openTerminalPage } from './lib/page-state';
import {
  buildHarmonyContinuationSnapshot,
  consumeHarmonyContinuationSnapshot,
  publishHarmonyContinuationSnapshot,
} from './lib/harmony-continuation';
import { subscribeNativeForegroundResume } from './lib/native-lifecycle-channel';
import { formatCompactWorkspaceTabLabel } from './pages/workspace-tab-label';
import {
  captureActiveWorkspaceTabThumbnail,
  readWorkspaceTabThumbnails,
  removeWorkspaceTabThumbnail,
  startWorkspaceTabThumbnailAutoRefresh,
  subscribeWorkspaceTabThumbnails,
  triggerWorkspaceTabThumbnailCapture,
} from './lib/workspace-tab-thumbnails';
import { ConnectionsPage } from './pages/ConnectionsPage';
import { ClipboardHubDrawer } from './pages/ClipboardHubDrawer';
import { HubFloatingOrb } from './components/hub/HubFloatingOrb';
import { readLocalFileHubConfig } from './lib/file-hub-config-client';
import { ConnectionPropertiesPage } from './pages/ConnectionPropertiesPage';
import { SettingsPage } from './pages/SettingsPage';
import { TerminalPage } from './pages/TerminalPage';
import { useWorkspaceBook, type WorkspaceStreamSelection } from './hooks/useWorkspaceBook';
import { resolveWorkspaceHostByConnectionRef, workspaceStreamHost, workspaceStreamSelection } from './lib/workspace-persistence';
import { replaceHostGroupInWorkspaceLayout, resolveCanonicalMachineGroupKey } from './lib/workspace-composition';
import { useWorkspaceEditor } from './hooks/useWorkspaceEditor';
import { dispatchWorkspaceEditorBack, useWorkspaceEditorBack } from './hooks/useWorkspaceEditorBack';
import { WorkspaceLayoutEditor } from './pages/WorkspaceLayoutEditor';
import { WorkspaceHomeCloudLayouts } from './pages/WorkspaceLayoutLibrary';
import type { WorkspacePickerBatchItem } from './pages/ConnectionsWorkspacePickerSection';
import { setQuadLayout } from './lib/workspace-split-tree';
import { getFloatingLiveSurface } from './lib/floating-live-surface-registry';
import { FloatingLiveStreamMirror } from './pages/FloatingLiveStreamMirror';
import { DetachedFloatingStreamHost } from './pages/DetachedFloatingStreamHost';
import {
  CLOSED_BUSINESS_FLOATING_STATE,
  WorkspaceFloatingWindowOverlay,
  extractFloatingTargetIdentity,
  matchFloatingCandidate,
  readPersistedBusinessFloatingState,
  reduceBusinessFloatingWindowMode,
  writePersistedBusinessFloatingState,
  type BusinessFloatingEvent,
  type PersistedBusinessFloatingState,
} from './pages/WorkspaceFloatingWindowOverlay';
import { WorkspaceControlsProvider, WorkspaceControls, decideWorkspaceBack, useWorkspaceNavigation } from './components/terminal/WorkspaceControls';
import { projectHomeSavedConnections } from './lib/home-connection-projection';
import type { AndroidWorkspaceState, Host, TerminalWidthMode, TraversalRelayDeviceSnapshot, WorkspaceContent } from './lib/types';
import { useBackgroundLiveSessionHandoff } from './hooks/useOpenTabLifecycleEffects';
import { useAttachmentNotifications } from './hooks/useAttachmentNotifications';
import { buildTransportTargetKey } from './lib/session-transport-runtime';
import { createNetworkIdentityRuntime } from './lib/network-identity';
import { readNativeNetworkIdentitySnapshot } from './plugins/NetworkIdentityPlugin';
import { projectNetworkIdentitySnapshotError, type NetworkIdentityRuntime } from './lib/network-identity';
import { createPluginHost } from './lib/plugin-host/plugin-host-runtime';
import { NetworkIdentityCapabilityPlugin } from './lib/plugin-host/network-identity-capability-plugin';
import { DebugConsoleUiPlugin } from './lib/plugin-host/debug-console-ui-plugin';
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
  shellOverlayBlocked?: boolean;
  onOpenMonitor?: () => void;
  onRelayDevicesSnapshot?: (devices: TraversalRelayDeviceSnapshot[]) => void;
  renderDebugConsole?: TerminalDebugOverlaySlot['render'];
  renderFileBrowser?: TerminalFileBrowserSlot['render'];
  renderSettingsUpdate?: SettingsUpdateUiSlot['render'];
  renderRemoteWindow?: TerminalRemoteWindowSlot['render'];
  renderQuickBar?: TerminalQuickBarSlot['render'];
  renderTerminalShell?: TerminalShellUiSlot['render'];
}


function WorkspaceBackController({ picking, onEditorBack, onExit }: {
  picking: boolean; onEditorBack: () => void; onExit: () => void;
}) {
  const navigation = useWorkspaceNavigation();
  // Keep one Android/WebView Back owner as the editor opens and closes.
  useWorkspaceEditorBack(
    Boolean(onExit),
    picking,
    () => {
      const corner = navigation?.corner[0];
      __policySw1: {
const __policyDisc1 = (decideWorkspaceBack(Boolean(navigation?.blocked), Boolean(corner)));
let __policyActive1 = false;
__policyActive1 = __policyActive1 || __policyDisc1 === ('editor');
for (let __policyRun1 = __policyActive1 ? 1 : 0; __policyRun1-- > 0;) {
return onEditorBack();
}
__policyActive1 = __policyActive1 || __policyDisc1 === ('dismiss');
for (let __policyRun1 = __policyActive1 ? 1 : 0; __policyRun1-- > 0;) {
return navigation?.corner[1](null);
}
__policyActive1 = __policyActive1 || __policyDisc1 === ('exit');
for (let __policyRun1 = __policyActive1 ? 1 : 0; __policyRun1-- > 0;) {
return onExit();
}
}
    },
    Boolean(navigation?.blocked || navigation?.corner[0]),
  );
  return null;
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
  shellOverlayBlocked = false,
  onOpenMonitor,
  onRelayDevicesSnapshot,
  renderDebugConsole,
  renderFileBrowser,
  renderSettingsUpdate,
  renderRemoteWindow,
  renderQuickBar,
  renderTerminalShell,
}: AppContentProps) {
  const focusHomeSettings = useRef(false);
  const workspacePickerOriginRef = useRef<{ workspaceId: string; paneId: string; hostId?: string; multiSelect?: boolean } | null>(null);
  const [pendingPaneAttachIntent, setPendingPaneAttachIntent] = useState<{ sessionIds: string[]; paneId: string; nonce: number } | null>(null);
  const [fileHubOpen, setFileHubOpen] = useState(false);
  const [clipboardHubOpen, setClipboardHubOpen] = useState(false);
  const [pendingSharedPayload, setPendingSharedPayload] = useState<SharedIntentPayload | null>(null);
  const [pendingDroppedHubItems, setPendingDroppedHubItems] = useState<ResolvedSuperHubDropItem[] | null>(null);
  const [pendingSuperHubDrop, setPendingSuperHubDrop] = useState<ResolvedSuperHubDropItem[] | null>(null);
  useEffect(() => {
return (!isAndroidShareIntentSupported()) ? (() => { return; })() : (() => {
let disposed = false;
void ShareIntent.getPendingShare()
      .then((res) => {
        ((!disposed && res?.share) ? (() => {
          setPendingSharedPayload(res.share);
          setFileHubOpen(true);
        })() : undefined);
      })
      .catch(() => undefined);
const handlePromise = ShareIntent.addListener('shareReceived', (payload) => {
return (disposed) ? (() => { return; })() : (() => {
setPendingSharedPayload(payload);
setFileHubOpen(true);
})();
}).catch(() => null);
return () => {
      disposed = true;
      void handlePromise.then((h) => h?.remove()).catch(() => undefined);
    };
})();
}, []);
  useEffect(() => {
    let disposed = false;
    const unsubDrop = harmonyDropSignalChannel.subscribe((rawItems) => {
return (rawItems.length === 0) ? (() => { return; })() : (() => {
void resolveHarmonyDropItems(rawItems)
        .then((resolved) => {
return (disposed || resolved.length === 0) ? (() => { return; })() : (() => {
setPendingSuperHubDrop(resolved);
})();
})
        .catch(() => undefined);
})();
});
    const unsubOpenHub = openFileHubSignalChannel.subscribe((payload) => {
      ((payload?.stagedItems && payload.stagedItems.length > 0) ? (() => {
        setPendingDroppedHubItems(payload.stagedItems);
      })() : undefined);
      setFileHubOpen(true);
    });
    return () => {
      disposed = true;
      unsubDrop();
      unsubOpenHub();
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
    ((!result || !result.ok) ? (() => {
      reportBridgeSettingsPersistenceFailure(
        result?.error || new Error('桥接设置持久化未返回结果'),
      );
    })() : undefined);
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
  useEffect(() => {
    onRelayDevicesSnapshot?.(relayDevices);
  }, [onRelayDevicesSnapshot, relayDevices]);
  const handleForegroundResumeAfterControlRefresh = useCallback((reason: 'visibilitychange' | 'resume' | 'appStateChange') => {
    void refreshControlDirectory('foreground-resume');
    onForegroundResume?.(reason);
  }, [onForegroundResume, refreshControlDirectory]);
  useEffect(() => {
    const onPipChange = (event: Event) => {
      const active = Boolean((event as CustomEvent<{ active?: boolean }>).detail?.active);
      ((!active) ? (() => {
        onForegroundActiveChange?.(true);
        handleForegroundResumeAfterControlRefresh('resume');
      })() : undefined);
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
return (!wsHostUrl) ? (() => {
      return;
    })() : (() => {
applyRelayManifestSource(wsHostUrl);
})();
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
    launchRemoteWindowTarget,
    unlockRemoteWindowHost,
    sendRemoteWindowInput,
    resizeRemoteWindowTarget,
    sendMessageRaw,
    manageTmuxSessionsOnOpenTransport,
    queryTerminalSessionCatalogOnOpenTransport,
    onFileTransferMessage,
    getSession,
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
return (!networkIdentity) ? (() => {
      return;
    })() : (() => {
void networkIdentity.resample().catch((error: unknown) => {
      const snapshotError = projectNetworkIdentitySnapshotError(error);
      reportTargetNetworkProbeError({
        type: 'TargetNetworkProbeError04NativeSnapshot',
        message: snapshotError.message,
      });
    });
})();
}, [networkIdentity, reportTargetNetworkProbeError]);
  useAttachmentNotifications({ getPendingAttachments });
  const screenOrientationLock = useScreenOrientationLock();
  const { hosts, isLoaded: hostsLoaded, addHost, upsertHost, updateHost, deleteHost } = useHostStorage();
  const homeSavedConnections = useMemo(
    () => projectHomeSavedConnections(hosts, bridgeSettings, relayDevices),
    [bridgeSettings, hosts, relayDevices],
  );
  // Publish the freshest projection to the session reconnect layer so a
  // network change that rotated the daemon's direct endpoints can refresh the
  // cached host before probing (see mergeHostWithLatestProjection).
  ((latestSessionHostsRef) ? (() => {
    latestSessionHostsRef.current = homeSavedConnections;
  })() : undefined);
  const { quickActions, setQuickActions } = useQuickActionStorage();
  const { shortcutActions, setShortcutActions } = useShortcutActionStorage();
  const subscribeRemoteWindowShortcuts = useCallback<Parameters<typeof useRemoteWindowShortcutStorage>[0]>((handler) => (
    onRemoteWindowMessage((message) => {
      ((message.type === 'remote-window-shortcuts-state') ? (() => { handler(message.payload.items); })() : undefined);
    })
  ), [onRemoteWindowMessage]);
  const { remoteWindowShortcutActions, setRemoteWindowShortcutActions } = useRemoteWindowShortcutStorage(subscribeRemoteWindowShortcuts);
  useEffect(() => {
const controlSession = state.sessions.find(
  (s) => s.sessionName === '__zterm_stream_control__' && canSessionSendConnectedControl(s),
);
const sid = controlSession?.id ?? state.activeSessionId;
return (!sid) ? (() => { return; })() : (() => {
const sess = state.sessions.find((s) => s.id === sid);
return (!canSessionSendConnectedControl(sess)) ? (() => { return; })() : (() => {
sendMessageRaw(sid, {
      type: 'remote-window-shortcuts-get-request',
      payload: { requestId: `android-shortcuts-get-${Date.now()}` },
    });
})();
})();
}, [sendMessageRaw, state.activeSessionId, state.sessions]);
  const shortcutFrequencyStorage = useShortcutFrequencyStorage();
  const { drafts: sessionDrafts, setDraft: setSessionDraft, clearDraft: clearSessionDraft, pruneDrafts } = useSessionDraftStorage();
  const { sessionGroups, setSessionGroupSelection, markSessionGroupEntered, deleteSessionGroup, pruneSessionGroupSelectionToRemoteTruth } = useSessionHistoryStorage(relayDevices);
  const sessions = state.sessions;
  const workspaceBook = useWorkspaceBook(sessions.filter(s => s.sessionName !== '__zterm_stream_control__').map(s => s.id), state.activeSessionId, initialStream);
  const { book, activePage } = workspaceBook;
  const [exitedWorkspace, setExitedWorkspace] = useState(false);
  const [floatingEntity, setFloatingEntity] = useState<PersistedBusinessFloatingState>(() => readPersistedBusinessFloatingState());
  const floatingEntityRef = useRef(floatingEntity);
  floatingEntityRef.current = floatingEntity;
  useEffect(() => {
    writePersistedBusinessFloatingState(floatingEntity);
  }, [floatingEntity]);
  useEffect(() => {
    const flushFloatingEntity = () => {
      writePersistedBusinessFloatingState(floatingEntityRef.current);
    };
    const onVisibilityChange = () => {
      ((document.visibilityState === 'hidden') ? flushFloatingEntity() : undefined);
    };
    window.addEventListener('beforeunload', flushFloatingEntity);
    window.addEventListener('pagehide', flushFloatingEntity);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      window.removeEventListener('beforeunload', flushFloatingEntity);
      window.removeEventListener('pagehide', flushFloatingEntity);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, []);
  const [floatingMeasuredAspect, setFloatingMeasuredAspect] = useState<number | null>(null);
  const [detachedFloatingRetryNonce, setDetachedFloatingRetryNonce] = useState(0);
  useEffect(() => {
    setFloatingMeasuredAspect(null);
  }, [floatingEntity.targetKey]);
  const [floatingViewport, setFloatingViewport] = useState<{ width: number; height: number }>(() => ({
    width: typeof window !== 'undefined' ? window.innerWidth : 390,
    height: typeof window !== 'undefined' ? window.innerHeight : 844,
  }));
  useEffect(() => {
    const syncViewport = () => {
      setFloatingViewport({
        width: window.innerWidth,
        height: window.innerHeight,
      });
    };
    window.addEventListener('resize', syncViewport);
    return () => window.removeEventListener('resize', syncViewport);
  }, []);
  const [workspaceTabThumbnails, setWorkspaceTabThumbnails] = useState(() => readWorkspaceTabThumbnails());
  const thumbnailCaptureCleanupRef = useRef<(() => void) | null>(null);
  useEffect(() => {
    const unsubscribe = subscribeWorkspaceTabThumbnails(setWorkspaceTabThumbnails);
    return () => {
      unsubscribe();
      thumbnailCaptureCleanupRef.current?.();
      thumbnailCaptureCleanupRef.current = null;
    };
  }, []);
  const hasWorkspace = exitedWorkspace || book.pages.length > 1 || book.pages.some(page =>
    page.layout.panes.length > 1 || page.layout.panes.some(pane => pane.tabs.length > 0));
  const hasWorkspaceTuiPane = book.pages.some(page =>
    page.layout.panes.some(pane => pane.tabs.some(tab => tab.content?.kind === 'tui')));
  const activeWorkspaceHasTuiPane = activePage.layout.panes.some(pane =>
    pane.tabs.some(tab => tab.content?.kind === 'tui'));
  const hasWorkspaceStreamOnly = !hasWorkspaceTuiPane && book.pages.some(page =>
    page.layout.panes.some(pane => pane.tabs.some(tab => tab.content && tab.content.kind !== 'tui')));
  const activeWorkspaceStreamOnly = !activeWorkspaceHasTuiPane && activePage.layout.panes.some(pane =>
    pane.tabs.some(tab => tab.content && tab.content.kind !== 'tui'));
  const workspaceTabs = useMemo(() => book.pages.map(page => {
    const pane = page.layout.panes.find(item => item.id === page.layout.activePaneId);
    const content = pane?.tabs.find(tab => tab.id === pane.activeTabId)?.content;
    return {
      id: page.id,
      title: formatCompactWorkspaceTabLabel(content, page.title),
      active: page.id === activePage.id,
    };
  }), [book.pages, activePage.id]);
  const homeWorkspaceCards = useMemo(() => book.pages.map((page) => {
    const pane = page.layout.panes.find((item) => item.id === page.layout.activePaneId);
    const content = pane?.tabs.find((tab) => tab.id === pane.activeTabId)?.content;
    const title = formatCompactWorkspaceTabLabel(content, page.title);
    const boundContents = page.layout.panes
      .map((item) => item.tabs.find((tab) => tab.id === item.activeTabId)?.content)
      .filter((item): item is NonNullable<typeof item> => Boolean(item));
    const connectionRefs = [...new Set(
      boundContents
        .map((item) => item.connectionRef)
        .filter((ref): ref is string => Boolean(ref)),
    )];
    const hostLabels = connectionRefs.map((ref) => (
      resolveWorkspaceHostByConnectionRef(homeSavedConnections, ref)?.name || ref
    ));
    let subtitle = '空白标签';
    ((boundContents.length > 0) ? (() => {
      const hostLabel = hostLabels.join(' / ');
      ((hostLabel && boundContents.length > 1) ? (() => {
        subtitle = `${hostLabel} · ${boundContents.length} 个窗口`;
      })() : (() => { ((hostLabel) ? (() => {
        subtitle = hostLabel;
      })() : (() => { ((boundContents.length > 1) ? (() => {
        subtitle = `${boundContents.length} 个窗口`;
      })() : (() => {
        subtitle = boundContents[0]?.kind === 'tui' ? '终端会话' : '远程窗口';
      })()); })()); })());
    })() : undefined);
    return {
      id: page.id,
      title,
      active: page.id === activePage.id,
      subtitle,
      thumbnailUrl: workspaceTabThumbnails[page.id]?.dataUrl ?? null,
    };
  }), [activePage.id, book.pages, homeSavedConnections, workspaceTabThumbnails]);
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

  const ensureWorkspacePageVisible = useCallback((layoutOverride?: AndroidWorkspaceState) => {
    const layout = layoutOverride ?? activePage.layout;
    const layoutHasTui = layout.panes.some((pane) => pane.tabs.some((tab) => tab.content?.kind === 'tui'));
    setPageState((current) => (
      layoutHasTui
        ? (current.kind === 'terminal' ? current : openTerminalPage())
        : (current.kind === 'stream' ? current : openStreamPage())
    ));
  }, [activePage.layout]);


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
    allowPersistedTerminalAutoJump: !initialStream && !activeWorkspaceStreamOnly,
    syncSavedHostToServerPreset: (hostData) => {
      persistBridgeSettings((current) => upsertBridgeServer(current, {
        name: hostData.name, targetHost: hostData.bridgeHost, targetPort: hostData.bridgePort, authToken: hostData.authToken,
        relayHostId: hostData.daemonHostId || hostData.relayHostId, relayDeviceId: hostData.relayDeviceId, relayDeviceName: hostData.name,
      }));
    },
  });
  openSettingsPageRef.current = handleOpenSettingsPage;

  const handleImportConnectionShareLink = useCallback((input: string) => {
const parsed = parseConnectionConfigShareLink(input);
return (!parsed.ok) ? (() => { return parsed; })() : (() => {
const importedHosts = parsed.hosts.map((host) => upsertHost(host));
((parsed.quickActions.length > 0) ? (() => { setQuickActions(parsed.quickActions); })() : undefined);
((parsed.shortcutActions.length > 0) ? (() => { setShortcutActions(parsed.shortcutActions); })() : undefined);
const persistenceResult = persistBridgeSettings((current) => importedHosts.reduce((settings, importedHost) => upsertBridgeServer(settings, {
      name: importedHost.name, targetHost: importedHost.bridgeHost, targetPort: importedHost.bridgePort, authToken: importedHost.authToken,
      relayHostId: importedHost.daemonHostId || importedHost.relayHostId, relayDeviceId: importedHost.relayDeviceId, relayDeviceName: importedHost.name,
    }), current));
return (!persistenceResult || !persistenceResult.ok) ? (() => {
      const error = persistenceResult?.error || new Error('桥接设置持久化未返回结果');
      return { ok: false as const, error: error instanceof Error ? error.message : String(error) };
    })() : (() => {
setPageState(openConnectionsPage());
return {
      ok: true as const,
      name: [
        importedHosts.length === 1 ? importedHosts[0]!.name : `${importedHosts.length} 个连接`,
        parsed.quickActions.length > 0 ? `${parsed.quickActions.length} 个文本快捷指令` : '',
        parsed.shortcutActions.length > 0 ? `${parsed.shortcutActions.length} 个终端快捷键` : '',
      ].filter(Boolean).join('，'),
    };
})();
})();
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
    allowColdRestoreTui: !initialStream && !hasWorkspaceStreamOnly,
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
return (!session || !isSessionOpenRuntimeEntry(session) || !session.sessionName.trim()) ? (() => {
      return;
    })() : (() => {
markSessionGroupEntered({
      name: session.connectionName || session.bridgeHost || session.daemonHostId || session.sessionName,
      bridgeHost: session.bridgeHost,
      bridgePort: session.bridgePort,
      daemonHostId: session.daemonHostId,
      authToken: session.authToken,
    }, session.sessionName);
})();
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
    ((workspacePickerOriginRef.current) ? (() => { ensureTerminalPageVisible(); })() : (() => {
      focusHomeSettings.current = true;
      handleOpenConnectionsPageWithAudit();
    })());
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
return (normalizedSessionIds.length === 0 || !normalizedPaneId) ? (() => {
        console.error('[App] Refused to queue pane-attach intent without explicit sessionIds/paneId.', {
          sessionIds,
          paneId,
        });
        return;
      })() : (() => {
setPendingPaneAttachIntent({
        sessionIds: normalizedSessionIds,
        paneId: normalizedPaneId,
        nonce: Date.now(),
      });
})();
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
  const fileHubTransport = useMemo(() => createFileHubTransportPort({
    findConnectedSessionId: (host) =>
      runtimeRefs.sessionsRef.current.find(
        (s) => s.state === 'connected' && sessionSemanticOwnersMatch(host, s),
      )?.id ?? null,
    prepareHost: handlePrepareStreamHost,
    getSessionState: (sid) => getSession(sid),
    subscribeSessionStatus: subscribeSessionStatusSignal,
    sendMessage: (sessionId, msg) => sendMessageRaw(sessionId, msg),
    subscribeFileTransferMessages: onFileTransferMessage,
  }), [getSession, handlePrepareStreamHost, onFileTransferMessage, runtimeRefs.sessionsRef, sendMessageRaw]);
  const { openVerificationSession } = useVerificationSessionOpen();
  openVerificationSessionRef.current = openVerificationSession;
  handleOpenSingleTmuxSessionRef.current = handleOpenSingleTmuxSession;

  useEffect(() => {
return (!hostsLoaded || !pendingVerificationSessionTarget?.fileName) ? (() => {
      return;
    })() : (() => {
const openVerificationSession = openVerificationSessionRef.current;
return (!openVerificationSession) ? (() => {
      return;
    })() : (() => {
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
})();
})();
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
    ((recentHost) ? (() => {
      handleOpenSingleTmuxSession(buildBridgeTargetFromHost(recentHost), sessionName);
    })() : undefined);
  };

  openSessionDeepLinkRef.current = (targetKey, channelId, sessionName) => {
    const trimmedTarget = targetKey.trim();
    const trimmedSession = sessionName.trim();
    const matchingSession = trimmedTarget && trimmedSession
      ? [...state.sessions]
          .sort((l, r) => (r.id === state.activeSessionId ? 1 : 0) - (l.id === state.activeSessionId ? 1 : 0))
          .find((c) => isSessionOpenRuntimeEntry(c) && c.sessionName === trimmedSession && buildTransportTargetKey(c) === trimmedTarget)
      : undefined;
    const matchingHost = trimmedTarget ? hosts.find((h) => buildTransportTargetKey(h) === trimmedTarget) : undefined;
    const route = APP_DEEP_LINK_SESSION_ROUTE_CHIPS.run(APP_DEEP_LINK_SESSION_ROUTE_TABLE, {
      targetKey, channelId, sessionName, matchingSessionId: matchingSession?.id ?? null, matchingHostFound: Boolean(matchingHost),
    });
    ((route.action === 'switch-existing-session' && route.matchingSessionId) ? (() => {
      handleSwitchSessionWithHistory(route.matchingSessionId);
      ensureTerminalPageVisible();
    })() : (() => { ((route.action === 'open-host-tmux-session' && matchingHost) ? (() => {
      handleOpenSingleTmuxSession(buildBridgeTargetFromHost(matchingHost), route.sessionName);
    })() : (() => { ((route.warningMessage) ? (() => {
      setAppDialog({ tone: 'warning', title: route.warningTitle, message: route.warningMessage });
    })() : undefined); })()); })());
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

  const { editor, liveKey, groupRevisions, send: edit, discard, changeLayout, terminalTarget } = useWorkspaceEditor(activePage, (layout, newTab) => {
    ((newTab) ? (() => { workspaceBook.createWorkspace({ id: newTab, layout }); })() : (() => { workspaceBook.setLayout(activePage.id, layout); })());
    const pane = layout.panes.find(item => item.id === layout.activePaneId);
    const target = pane?.tabs.find(tab => tab.id === pane.activeTabId)?.content;
    ((target?.kind === 'tui' && target.sessionId !== terminalActiveSession?.id) ? (() => { handleResumeHomeSession(target.sessionId); })() : undefined);
    __policyT1: for (const entryPane of layout.panes) {
      const entryContent = entryPane.tabs.find(tab => tab.id === entryPane.activeTabId)?.content;
      for (let __policyOnce15 = (entryContent?.kind !== 'tui') ? 1 : 0; __policyOnce15-- > 0;) { continue __policyT1; }
      const tuiEntry = entryContent as Extract<WorkspaceContent, { kind: 'tui' }>;
      const tuiSession = runtimeRefs.sessionsRef.current.find(candidate => candidate.id === tuiEntry.sessionId);
      ((tuiSession && (tuiSession.state === 'closed' || tuiSession.state === 'disconnected' || tuiSession.state === 'error')) ? (() => {
        reconnectSession(tuiSession.id);
      })() : undefined);
    }
  }, homeSavedConnections);
  const workspaceTuiAutoConnectedRef = useRef<Set<string>>(new Set());
  useEffect(() => {
return (!activePage?.layout) ? (() => {
      workspaceTuiAutoConnectedRef.current.clear();
      return;
    })() : (() => {
const activeKeys = new Set<string>();
__policyT2: for (const entryPane of activePage.layout.panes) {
      const entryContent = entryPane.tabs.find(tab => tab.id === entryPane.activeTabId)?.content;
      for (let __policyOnce17 = (entryContent?.kind !== 'tui') ? 1 : 0; __policyOnce17-- > 0;) { continue __policyT2; }
      const tuiEntry = entryContent as Extract<WorkspaceContent, { kind: 'tui' }>;
      const key = `${activePage.id}:${tuiEntry.sessionId}`;
      activeKeys.add(key);
      for (let __policyOnce18 = (workspaceTuiAutoConnectedRef.current.has(key)) ? 1 : 0; __policyOnce18-- > 0;) { continue __policyT2; }
      const tuiSession = state.sessions.find(candidate => candidate.id === tuiEntry.sessionId);
      for (let __policyOnce19 = (!tuiSession) ? 1 : 0; __policyOnce19-- > 0;) { continue __policyT2; }
      workspaceTuiAutoConnectedRef.current.add(key);
      const liveTuiSession = tuiSession!;
      ((liveTuiSession.state === 'closed' || liveTuiSession.state === 'disconnected' || liveTuiSession.state === 'error') ? (() => {
        reconnectSession(liveTuiSession.id);
      })() : undefined);
    }
for (const key of workspaceTuiAutoConnectedRef.current) {
      ((!activeKeys.has(key)) ? (() => {
        workspaceTuiAutoConnectedRef.current.delete(key);
      })() : undefined);
    }
})();
}, [activePage?.id, activePage?.layout, reconnectSession, state.sessions]);
  const workspacePickerOpen = Boolean(editor?.pane);
  const sendFocusedTerminalInput = useCallback((sessionId: string, text: string) => {
    const target = terminalTarget(sessionId);
    ((target) ? (() => { handleTerminalInput(target, text); })() : undefined);
  }, [handleTerminalInput, terminalTarget]);
  const sendFocusedShortcut = useCallback((sequence: string, sessionId?: string) => {
    const target = terminalTarget(sessionId);
    ((target) ? (() => { handleQuickActionInput(sequence, target); })() : undefined);
  }, [handleQuickActionInput, terminalTarget]);
  const workspaceExistingHostApps = useMemo(() => {
    const layout = editor?.layout;
    const editingPaneId = editor?.pane;
    const otherPanes = (layout?.panes ?? []).filter((pane) => pane.id !== editingPaneId);
    const hostContents = (host: Host) => {
      const targetHostKey = resolveCanonicalMachineGroupKey(host.id, homeSavedConnections);
      return otherPanes.flatMap((pane) => {
const content = pane.tabs.find((tab) => tab.id === pane.activeTabId)?.content;
return (!content || content.kind === 'tui') ? (() => { return []; })() : (resolveCanonicalMachineGroupKey(content.connectionRef, homeSavedConnections) !== targetHostKey) ? (() => { return []; })() : (() => {
return [content];
})();
});
    };
    return {
      hostAppCount: (host: Host) =>
        hostContents(host).filter((content) => {
return (/^(?:app-window:0:display:(?!virtual:)|display:(?!virtual:))/.test(content.targetRef)) ? (() => { return false; })() : (/^(?:app-window:0:display:virtual:|display:virtual:)/.test(content.targetRef) && !content.adaptedAppRef) ? (() => {
            return false;
          })() : (() => {
return true;
})();
}).length,
      hostVirtualDisplayInUse: (host: Host) =>
        hostContents(host).some((content) => /^(?:app-window:0:display:virtual:|display:virtual:)/.test(content.targetRef)),
    };
  }, [editor?.layout, editor?.pane, homeSavedConnections]);

  const handleConnectStreamTarget = (
    sessionId: string,
    target: import('./lib/types').RemoteWindowStreamTargetManifest,
    kind: 'stream' | 'host-browser' = 'stream',
    catalog?: import('./lib/types').RemoteWindowStreamTargetManifest[],
    options?: {
      routingMode?: 'merge-multi-app' | 'standalone-virtual-display' | 'direct-solo-app';
      openInFloatingWindow?: boolean;
    },
  ) => {
const origin = workspacePickerOriginRef.current;
return (!origin || origin.workspaceId !== activePage.id || editor?.pane !== origin.paneId) ? (() => { return; })() : (() => {
const session = runtimeRefs.sessionsRef.current.find(candidate => candidate.id === sessionId);
const host = session && workspaceStreamHost(homeSavedConnections, session);
return (!host) ? (() => { throw new Error(`Workspace stream session ${sessionId} is no longer available`); })() : (() => {
((options?.routingMode === 'merge-multi-app' && editor?.layout) ? (() => {
      const targetHostKey = resolveCanonicalMachineGroupKey(host.id, homeSavedConnections);
      let unwrappedAny = false;
      const nextPanes = editor.layout.panes.map((pane) => {
return (pane.id === editor.pane) ? (() => { return pane; })() : (() => {
const nextTabs = pane.tabs.map((tab) => {
const content = tab.content;
return (!content || content.kind === 'tui' || !content.adaptedAppRef) ? (() => { return tab; })() : (resolveCanonicalMachineGroupKey(content.connectionRef, homeSavedConnections) !== targetHostKey) ? (() => { return tab; })() : (() => {
unwrappedAny = true;
return {
            ...tab,
            content: {
              kind: content.kind,
              connectionRef: content.connectionRef,
              targetRef: content.adaptedAppRef,
              ...(content.adaptedAppBundleId ? { appBundleId: content.adaptedAppBundleId } : {}),
              ...(content.adaptedAppOwnerName ? { ownerName: content.adaptedAppOwnerName } : {}),
              ...(content.adaptedAppTitle ? { title: content.adaptedAppTitle } : {}),
            },
          };
})();
});
return { ...pane, tabs: nextTabs };
})();
});
      ((unwrappedAny) ? (() => {
        edit('change', { layout: { ...editor.layout, panes: nextPanes } });
      })() : undefined);
    })() : undefined);
const selection = workspaceStreamSelection(host.id, target, kind, {
      streamIsolation: options?.routingMode === 'direct-solo-app' ? 'solo' : undefined,
    });
edit('bind', {
      content: selection,
      catalog: catalog?.map(item => workspaceStreamSelection(host.id, item, kind)),
    });
options?.openInFloatingWindow && (() => {
  const next = reduceBusinessFloatingWindowMode({ mode: 'closed', lastOpenMode: 'window' }, 'detach');
  setFloatingMeasuredAspect(resolveAndroidStageAspectRatio(target));
  setFloatingEntity({
    mode: next.mode,
    lastOpenMode: next.lastOpenMode,
    targetKey: `${activePage.id}::${editor.pane}`,
    targetIdentity: {
      kind: selection.kind,
      hostId: host.id,
      targetId: target.streamTargetId,
      title: target.videoTarget.title || host.name,
    },
  });
})();
workspacePickerOriginRef.current = null;
})();
})();
};

  const dismissWorkspacePicker = () => {
    workspacePickerOriginRef.current = null;
    edit('back');
    ((pageState.kind !== 'terminal' && pageState.kind !== 'stream') ? (() => { ensureWorkspacePageVisible(editor?.layout); })() : undefined);
  };
  const exitWorkspace = useCallback(() => {
    // Capture current frame before unmounting receivers, keeping tabs intact.
    captureActiveWorkspaceTabThumbnail(activePage.id);
    setExitedWorkspace(true);
    handleOpenConnectionsPage();
  }, [activePage.id, handleOpenConnectionsPage]);
  const handleCloseWorkspace = useCallback((id: string) => {
    removeWorkspaceTabThumbnail(id);
    const closingLast = book.pages.length <= 1 && book.pages[0]?.id === id;
    workspaceBook.closeWorkspace(id);
    ((closingLast) ? (() => {
      setExitedWorkspace(false);
      handleOpenConnectionsPage();
    })() : undefined);
  }, [book.pages, handleOpenConnectionsPage, workspaceBook.closeWorkspace]);
  const exitWorkspaceEditor = () => {
    workspacePickerOriginRef.current = null;
    discard();
    exitWorkspace();
  };
  const handleCommitWorkspaceBatch = async (
    items: readonly WorkspacePickerBatchItem[],
    options?: { autoApply?: boolean },
  ) => {
const origin = workspacePickerOriginRef.current;
return (!origin || items.length === 0) ? (() => { return; })() : (async () => {
const contents: WorkspaceContent[] = [];
const catalogMap = new Map<string, Exclude<WorkspaceContent, { kind: 'tui' }>>();
const hostsToUnwrap = new Set<string>();
__policyT3: for (const item of items) {
      for (let __policyOnce27 = (item.kind === 'tui-existing') ? 1 : 0; __policyOnce27-- > 0;) {
        const existingItem = item as Extract<typeof item, { kind: 'tui-existing' }>;
        contents.push({ kind: 'tui', sessionId: existingItem.sessionId, connectionRef: existingItem.host.id });
        continue __policyT3;
      }
      for (let __policyOnce4 = (item.kind === 'tui-remote' || item.kind === 'tui-create') ? 1 : 0; __policyOnce4-- > 0;) {
        const openedSessionId = await new Promise<string>((resolve, reject) => {
          handleOpenSavedConnection(item.host, {
            selection: item.kind === 'tui-remote' ? { name: item.sessionName } : { create: true },
            current: () => workspacePickerOriginRef.current === origin,
            opened: (sessionId) => resolve(sessionId),
            onFailed: (message) => reject(new Error(message)),
          });
        });
        for (let __policyOnce28 = (workspacePickerOriginRef.current !== origin) ? 1 : 0; __policyOnce28-- > 0;) { return; }
        contents.push({ kind: 'tui', sessionId: openedSessionId, connectionRef: item.host.id });
        continue __policyT3;
      }
      const streamItem = item as Extract<typeof item, { kind: 'stream' | 'host-browser' }>;
      const selection = workspaceStreamSelection(streamItem.host.id, streamItem.target, streamItem.kind);
      contents.push(selection);
      ((streamItem.catalog) ? (() => {
        for (const candidate of streamItem.catalog) {
          const entry = workspaceStreamSelection(streamItem.host.id, candidate, streamItem.kind);
          catalogMap.set(`${entry.connectionRef}::${entry.targetRef}`, entry);
        }
      })() : undefined);
      ((!/^(?:app-window:0:display:|display:)/.test(selection.targetRef)) ? (() => {
        hostsToUnwrap.add(resolveCanonicalMachineGroupKey(item.host.id, homeSavedConnections));
      })() : undefined);
    }
return (workspacePickerOriginRef.current !== origin) ? (() => { return; })() : (async () => {
((hostsToUnwrap.size > 0 && editor?.layout) ? (() => {
      let unwrappedAny = false;
      const nextPanes = editor.layout.panes.map((pane) => {
        const nextTabs = pane.tabs.map((tab) => {
const content = tab.content;
return (!content || content.kind === 'tui' || !content.adaptedAppRef) ? (() => { return tab; })() : (!hostsToUnwrap.has(resolveCanonicalMachineGroupKey(content.connectionRef, homeSavedConnections))) ? (() => { return tab; })() : (() => {
unwrappedAny = true;
return {
            ...tab,
            content: {
              kind: content.kind,
              connectionRef: content.connectionRef,
              targetRef: content.adaptedAppRef,
              ...(content.adaptedAppBundleId ? { appBundleId: content.adaptedAppBundleId } : {}),
              ...(content.adaptedAppOwnerName ? { ownerName: content.adaptedAppOwnerName } : {}),
              ...(content.adaptedAppTitle ? { title: content.adaptedAppTitle } : {}),
            },
          };
})();
});
        return { ...pane, tabs: nextTabs };
      });
      ((unwrappedAny) ? (() => {
        edit('change', { layout: { ...editor.layout, panes: nextPanes } });
      })() : undefined);
    })() : undefined);
edit('bind-batch', {
      contents,
      catalog: catalogMap.size > 0 ? Array.from(catalogMap.values()) : undefined,
      autoApply: options?.autoApply,
    });
workspacePickerOriginRef.current = null;
})();
})();
};

  const openWorkspacePicker = (
    paneId: string,
    layoutOverride?: AndroidWorkspaceState,
    options?: { multiSelect?: boolean },
  ) => {
    workspacePickerOriginRef.current = {
      workspaceId: activePage.id,
      paneId,
      multiSelect: options?.multiSelect,
    };
    ((layoutOverride) ? (() => {
      edit('choose', { page: { ...activePage, layout: layoutOverride }, pane: paneId });
    })() : (() => {
      edit('choose', { pane: paneId });
    })());
    ensureWorkspacePageVisible(layoutOverride ?? activePage.layout);
  };
  useEffect(() => {
    ((editor && editor.page !== activePage.id) ? (() => {
      workspacePickerOriginRef.current = null;
      discard();
    })() : undefined);
  }, [activePage.id, editor, discard]);
  const selectWorkspace = (id: string) => {
    ((pageState.kind !== 'connections' && activePage.id !== id) ? (() => {
      captureActiveWorkspaceTabThumbnail(activePage.id);
    })() : undefined);
    workspacePickerOriginRef.current = null;
    discard();
    workspaceBook.selectWorkspace(id);
    const targetPage = book.pages.find((page) => page.id === id);
    ensureWorkspacePageVisible(targetPage?.layout);
  };
  const addWorkspace = () => {
    ((pageState.kind !== 'connections') ? (() => {
      captureActiveWorkspaceTabThumbnail(activePage.id);
    })() : undefined);
    const id = generateWorkspaceId('workspace');
    const pane = `pane-${id}`;
    const starter = setQuadLayout({
      activePaneId: pane,
      panes: [{ id: pane, size: 1, activeTabId: '', tabs: [] }],
    }, 'bottom');
    edit('edit', { page: { id, title: '', layout: starter } });
    ensureWorkspacePageVisible(starter);
  };
  const chooseHostFromHome = () => {
    const id = generateWorkspaceId('workspace');
    const pane = `pane-${id}`;
    const starter = setQuadLayout({
      activePaneId: pane,
      panes: [{ id: pane, size: 1, activeTabId: '', tabs: [] }],
    }, 'bottom');
    workspacePickerOriginRef.current = { workspaceId: activePage.id, paneId: pane, multiSelect: true };
    edit('choose', {
      page: {
        id,
        title: '',
        layout: starter,
      },
      pane,
    });
    ensureWorkspacePageVisible(starter);
  };
  const applySavedLayoutFromHome = (layout: AndroidWorkspaceState, name: string) => {
    const id = hasWorkspace ? generateWorkspaceId('workspace') : activePage.id;
    edit('load', {
      page: { id, title: name, layout },
      layout,
    });
    ensureWorkspacePageVisible(layout);
  };
  const attachTui = (sessionId: string) => {
const origin = workspacePickerOriginRef.current;
const session = tuiHomeSessions.find(item => item.id === sessionId);
return (!origin || !session) ? (() => { return; })() : (() => {
edit('bind', { content: { kind: 'tui', sessionId, connectionRef: session.hostId } });
workspacePickerOriginRef.current = null;
})();
};

  const handleStreamPlaying = useCallback((sessionId: string, target: import('./lib/types').RemoteWindowStreamTargetManifest) => {
    const session = runtimeRefs.sessionsRef.current.find(candidate => candidate.id === sessionId);
    const host = session && workspaceStreamHost(homeSavedConnections, session);
    ((host) ? (() => { rememberPlayingStream(host, target); })() : undefined);
    thumbnailCaptureCleanupRef.current?.();
    thumbnailCaptureCleanupRef.current = triggerWorkspaceTabThumbnailCapture(activePage.id);
  }, [activePage.id, runtimeRefs.sessionsRef, homeSavedConnections]);

  useEffect(() => {
return (pageState.kind !== 'terminal' && pageState.kind !== 'stream') ? (() => {
      return;
    })() : (() => {
return startWorkspaceTabThumbnailAutoRefresh(activePage.id);
})();
}, [activePage.id, pageState.kind]);

  useEffect(() => {
    publishHarmonyContinuationSnapshot(buildHarmonyContinuationSnapshot({
      route: pageState.kind,
      workspaceId: activePage.id,
      workspace: activePage.layout,
    }));
  }, [pageState.kind, activePage.id, activePage.layout]);

  const applyPendingHarmonyContinuation = useCallback(() => {
const snapshot = consumeHarmonyContinuationSnapshot();
return (!snapshot) ? (() => { return; })() : (() => {
workspaceBook.restoreWorkspace(snapshot.workspaceId, snapshot.workspace);
setExitedWorkspace(false);
((snapshot.route === 'terminal' || snapshot.route === 'stream') ? (() => {
      ensureTerminalPageVisible();
    })() : undefined);
})();
}, [ensureTerminalPageVisible, workspaceBook.restoreWorkspace]);

  useEffect(() => {
    applyPendingHarmonyContinuation();
    return subscribeNativeForegroundResume(applyPendingHarmonyContinuation);
  }, [applyPendingHarmonyContinuation]);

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

  const allFloatingCandidates = useMemo(() => {
    const orderedPages = [
      ...book.pages.filter((page) => page.id === activePage.id),
      ...book.pages.filter((page) => page.id !== activePage.id),
    ];
    return orderedPages.flatMap((page) => page.layout.panes.flatMap((pane) => {
      const tab = pane.tabs.find((item) => item.id === pane.activeTabId);
      const content = tab?.content;
      const session = tab?.sessionId ? terminalSessions.find((item) => item.id === tab.sessionId) ?? null : null;
      const title = content && content.kind !== 'tui'
        ? formatCompactWorkspaceTabLabel(content, content.ownerName || content.title || page.title)
        : (session?.customName || session?.sessionName || session?.connectionName || page.title);
      const sourceAspect = content && content.kind !== 'tui'
        ? (content.kind === 'host-browser' ? 1.25 : 16 / 10)
        : 1.33;
      return (!content && !session) ? [] : [{
        key: `${page.id}::${pane.id}`,
        workspaceId: page.id,
        paneId: pane.id,
        title,
        content: content ?? null,
        session,
        sourceAspect,
      }];
    }));
  }, [activePage.id, book.pages, terminalSessions]);

  const activeFloatingCandidate = useMemo(
    () => (floatingEntity.mode !== 'closed' && (floatingEntity.targetKey || floatingEntity.targetIdentity))
      ? matchFloatingCandidate(allFloatingCandidates, floatingEntity.targetKey, floatingEntity.targetIdentity)
      : null,
    [allFloatingCandidates, floatingEntity.mode, floatingEntity.targetIdentity, floatingEntity.targetKey],
  );

  useEffect(() => {
    ((floatingEntity.mode !== 'closed' && activeFloatingCandidate)
      ? (() => {
          const nextIdentity = extractFloatingTargetIdentity(activeFloatingCandidate);
          const needsReanchor = floatingEntity.targetKey !== activeFloatingCandidate.key || !floatingEntity.targetIdentity;
          ((needsReanchor)
            ? (() => {
                setFloatingEntity((prev) => ({
                  ...prev,
                  targetKey: activeFloatingCandidate.key,
                  targetIdentity: nextIdentity,
                }));
              })()
            : undefined);
        })()
      : undefined);
  }, [activeFloatingCandidate, floatingEntity.mode, floatingEntity.targetIdentity, floatingEntity.targetKey]);

  const waitingForInitialFloatingSessions = floatingEntity.targetIdentity?.kind === 'tui' && terminalSessions.length === 0;
  useEffect(() => {
    ((floatingEntity.mode !== 'closed'
      && (floatingEntity.targetKey || floatingEntity.targetIdentity)
      && !activeFloatingCandidate
      && allFloatingCandidates.length > 0
      && !waitingForInitialFloatingSessions) ? (() => {
      setFloatingEntity(CLOSED_BUSINESS_FLOATING_STATE);
    })() : undefined);
  }, [activeFloatingCandidate, allFloatingCandidates.length, floatingEntity.mode, floatingEntity.targetIdentity, floatingEntity.targetKey, waitingForInitialFloatingSessions]);

  const switchBackgroundAwayFromDetachedPane = useCallback((workspaceId: string, paneId: string) => {
    const page = book.pages.find((item) => item.id === workspaceId);
    const otherPane = page?.layout.panes.find((item) => item.id !== paneId) ?? null;
    const neighborPage = book.pages.find((item) => item.id !== workspaceId) ?? null;
    return (otherPane && page && page.layout.activePaneId === paneId)
      ? workspaceBook.setLayout(workspaceId, { ...page.layout, activePaneId: otherPane.id })
      : (!otherPane && neighborPage)
        ? selectWorkspace(neighborPage.id)
        : undefined;
  }, [book.pages, selectWorkspace, workspaceBook]);

  useEffect(() => {
    ((floatingEntity.mode !== 'closed'
      && activeFloatingCandidate
      && activePage.id === activeFloatingCandidate.workspaceId
      && activePage.layout.activePaneId === activeFloatingCandidate.paneId)
      ? (() => {
          switchBackgroundAwayFromDetachedPane(activeFloatingCandidate.workspaceId, activeFloatingCandidate.paneId);
        })()
      : undefined);
  }, [activeFloatingCandidate, activePage.id, activePage.layout.activePaneId, floatingEntity.mode, switchBackgroundAwayFromDetachedPane]);

  const dispatchFloatingEvent = useCallback((event: Exclude<BusinessFloatingEvent, 'detach' | 'detach-orb' | 'switch-source'>) => {
    const prevTargetKey = floatingEntity.targetKey;
    const prevIdentity = floatingEntity.targetIdentity;
    const next = reduceBusinessFloatingWindowMode(floatingEntity, event);
    setFloatingEntity({
      mode: next.mode,
      lastOpenMode: next.lastOpenMode,
      targetKey: next.clearTarget ? null : prevTargetKey,
      targetIdentity: next.clearTarget ? null : prevIdentity,
    });
    ((next.clearTarget && prevTargetKey)
      ? (() => {
          const [wsId, paneId] = prevTargetKey.split('::');
          const page = wsId ? book.pages.find((item) => item.id === wsId) : null;
          ((wsId && paneId && page && page.layout.panes.some((pane) => pane.id === paneId))
            ? (() => {
                workspaceBook.setLayout(wsId, { ...page.layout, activePaneId: paneId });
              })()
            : undefined);
        })()
      : undefined);
  }, [book.pages, floatingEntity, workspaceBook]);

  const detachPaneToFloating = useCallback((workspaceId: string, paneId: string) => {
    const targetKey = `${workspaceId}::${paneId}`;
    const candidate = allFloatingCandidates.find((item) => item.key === targetKey) ?? null;
    return (!candidate) ? undefined : (() => {
      const next = reduceBusinessFloatingWindowMode({ mode: 'closed', lastOpenMode: 'window' }, 'detach');
      setFloatingEntity({
        mode: next.mode,
        lastOpenMode: next.lastOpenMode,
        targetKey,
        targetIdentity: extractFloatingTargetIdentity(candidate),
      });
      switchBackgroundAwayFromDetachedPane(workspaceId, paneId);
    })();
  }, [allFloatingCandidates, switchBackgroundAwayFromDetachedPane]);

  const handleToggleTopBarFloating = useCallback(() => {
    return floatingEntity.mode === 'closed'
      ? detachPaneToFloating(activePage.id, activePage.layout.activePaneId)
      : floatingEntity.mode === 'orb'
        ? dispatchFloatingEvent('tap-orb')
        : dispatchFloatingEvent('close');
  }, [activePage.id, activePage.layout.activePaneId, detachPaneToFloating, dispatchFloatingEvent, floatingEntity.mode]);

  const handleSwitchFloatingSource = useCallback((nextKey: string) => {
    const nextCandidate = allFloatingCandidates.find((item) => item.key === nextKey);
    return (!nextCandidate) ? undefined : (() => {
      setFloatingEntity((prev) => {
        const next = reduceBusinessFloatingWindowMode(prev, 'switch-source');
        return {
          mode: next.mode,
          lastOpenMode: next.lastOpenMode,
          targetKey: nextKey,
          targetIdentity: extractFloatingTargetIdentity(nextCandidate),
        };
      });
      switchBackgroundAwayFromDetachedPane(nextCandidate.workspaceId, nextCandidate.paneId);
    })();
  }, [allFloatingCandidates, switchBackgroundAwayFromDetachedPane]);

  const handleSendRemoteWindowStageControl = useCallback((
    sessionId: string,
    type:
      | 'remote-window-stage-relayout-request'
      | 'remote-window-stage-font-scale-request'
      | 'remote-window-move-app-to-display-request'
      | 'remote-window-stream-heartbeat'
      | 'remote-window-encoder-priority-request'
      | 'remote-audio-start'
      | 'remote-audio-stop'
      | 'remote-window-host-privacy-set',
    payload: Record<string, unknown>,
  ) => {
    try {
      return sendMessageRaw(sessionId, { type, payload }) !== false;
    } catch {
      return false;
    }
  }, [sendMessageRaw]);

  const floatingOverlayEntries = useMemo(
    () => allFloatingCandidates.map((item) => ({
      key: item.key,
      workspaceId: item.workspaceId,
      paneId: item.paneId,
      title: item.title,
      sourceAspect: getFloatingLiveSurface(item.key)?.getSourceAspect?.() ?? item.sourceAspect,
    })),
    [allFloatingCandidates],
  );

  const floatingControlsActive = floatingEntity.mode === 'expanded'
    && Boolean(activeFloatingCandidate)
    && pageState.kind !== 'settings';

  const detachedCrossTabStreamActive = floatingEntity.mode !== 'closed'
    && Boolean(activeFloatingCandidate)
    && activeFloatingCandidate!.workspaceId !== activePage.id
    && Boolean(activeFloatingCandidate!.content && activeFloatingCandidate!.content.kind !== 'tui')
    && pageState.kind !== 'settings';

  const floatingStreamContent = useMemo(() => {
    return (!activeFloatingCandidate || floatingEntity.mode === 'closed')
      ? null
      : (activeFloatingCandidate.content && activeFloatingCandidate.content.kind !== 'tui')
        ? (
          <FloatingLiveStreamMirror
            paneKey={activeFloatingCandidate.key}
            mode={floatingEntity.mode}
            title={activeFloatingCandidate.title}
            onActiveWorkspace={activeFloatingCandidate.workspaceId === activePage.id}
            connectingLiveHost={detachedCrossTabStreamActive}
            onJumpToWorkspace={() => {
              const targetWorkspaceId = activeFloatingCandidate.workspaceId;
              dispatchFloatingEvent('close');
              selectWorkspace(targetWorkspaceId);
            }}
            onRetryFloating={detachedCrossTabStreamActive ? () => setDetachedFloatingRetryNonce((n) => n + 1) : undefined}
            onCloseFloating={() => dispatchFloatingEvent('close')}
            onMeasuredAspect={setFloatingMeasuredAspect}
            sendInput={sendRemoteWindowInput}
          />
        )
        : (
          <div style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 6, padding: 12, color: '#cbd5e1', fontSize: 12, textAlign: 'center' }}>
            <strong>{activeFloatingCandidate.title}</strong>
            <span style={{ opacity: 0.72, fontSize: 11 }}>
              {activeFloatingCandidate.session?.connectionName || activeFloatingCandidate.session?.sessionName || '独立终端浮窗'}
            </span>
          </div>
        );
  }, [
    activeFloatingCandidate,
    activePage.id,
    detachedCrossTabStreamActive,
    dispatchFloatingEvent,
    floatingEntity.mode,
    selectWorkspace,
    sendRemoteWindowInput,
  ]);

  return (
    <div style={appRootStyle}>
      <div style={{ width: '100%', height: '100%', overflow: 'hidden' }}>
        {pageState.kind === 'connections' && !workspacePickerOpen && (
          <main className="workspace-empty" data-testid="workspace-home">
            <h1>ZTerm</h1>
            <WorkspaceHomeCloudLayouts
              hosts={homeSavedConnections}
              relayBaseUrl={bridgeSettings.traversalRelay?.relayBaseUrl}
              relayAccessToken={bridgeSettings.traversalRelay?.accessToken}
              onApplyLayout={applySavedLayoutFromHome}
              onOpenSettings={handleOpenSettingsPage}
            />
            {hasWorkspace && <button type="button" className="workspace-primary" onClick={() => ensureWorkspacePageVisible()}>恢复上次布局</button>}
            <button
              type="button"
              data-testid="workspace-home-choose-host"
              className="workspace-primary"
              onClick={chooseHostFromHome}
            >
              选择主机 / 切换机器
            </button>
            <button type="button"
              onClick={() => { ((hasWorkspace) ? (() => { addWorkspace(); })() : (() => { edit('edit'); ensureTerminalPageVisible(); })()); }}>＋ 新建标签</button>
            {hasWorkspace && (
              <section className="workspace-home-tabs" data-testid="workspace-home-tabs" aria-label="已有标签页">
                <div className="workspace-home-tabs-heading">{`已有标签页 (${homeWorkspaceCards.length})`}</div>
                <div className="workspace-home-tab-grid">
                  {homeWorkspaceCards.map((card) => (
                    <div
                      key={card.id}
                      className="workspace-home-tab-card"
                      data-testid={`workspace-home-tab-card-${card.id}`}
                      data-active={card.active ? 'true' : 'false'}
                    >
                      <button
                        type="button"
                        className="workspace-home-tab-open"
                        data-testid={`workspace-home-tab-open-${card.id}`}
                        onClick={() => selectWorkspace(card.id)}
                      >
                        <div className="workspace-home-tab-thumb">
                          {card.thumbnailUrl ? (
                            <img src={card.thumbnailUrl} alt={`${card.title} 缩略图`} />
                          ) : (
                            <span className="workspace-home-tab-placeholder">{card.title}</span>
                          )}
                        </div>
                        <div className="workspace-home-tab-meta">
                          <div className="workspace-home-tab-title-row">
                            <span className="workspace-home-tab-title">{card.title}</span>
                            {card.active ? <span className="workspace-home-tab-badge">当前</span> : null}
                          </div>
                          <span className="workspace-home-tab-subtitle">{card.subtitle}</span>
                        </div>
                      </button>
                      <button
                        type="button"
                        className="workspace-home-tab-close"
                        data-testid={`workspace-home-tab-close-${card.id}`}
                        aria-label={`关闭标签 ${card.title}`}
                        title={`关闭标签 ${card.title}`}
                        onClick={(event) => {
                          event.stopPropagation();
                          handleCloseWorkspace(card.id);
                        }}
                      >
                        ×
                      </button>
                    </div>
                  ))}
                </div>
              </section>
            )}
            <label><input type="checkbox" checked={book.autoRestore}
              onChange={event => workspaceBook.setAutoRestore(event.currentTarget.checked)} /> 启动时恢复上次布局</label>
            <button type="button" data-testid="workspace-home-file-hub" onClick={() => setFileHubOpen(true)}>文件中转站 (T2S Hub)</button>
            {onOpenMonitor ? (
              <button type="button" data-testid="workspace-home-monitor" onClick={onOpenMonitor}>系统监控</button>
            ) : null}
            <button type="button" aria-label="设置和升级" ref={button => {
              ((button && focusHomeSettings.current) ? (() => {
                focusHomeSettings.current = false;
                button.focus();
              })() : undefined);
            }} onClick={handleOpenSettingsPage}>设置</button>
          </main>
        )}

        {!workspacePickerOpen && hostEditor}

        {pageState.kind === 'settings' && (
          <SettingsPage
            settings={bridgeSettings}
            savedConnections={homeSavedConnections}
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
              const wasSignedIn = Boolean(bridgeSettings.traversalRelay?.accessToken?.trim());
              const nowSignedIn = Boolean(relaySettings?.accessToken?.trim());
              persistBridgeSettings((current) => applyTraversalRelaySettings(current, relaySettings));
              ((!wasSignedIn && nowSignedIn) ? (() => {
                handleSettingsBackToConnections();
              })() : undefined);
            }}
            onUpdatePreferencesChange={setAppUpdatePreferences}
            onCheckForUpdate={(nextPreferences, manifestCandidates) => {
const persistenceResult = setAppUpdatePreferences(nextPreferences);
return (!persistenceResult.ok) ? (() => {
                setAppDialog({
                  tone: 'error',
                  title: '设置保存失败',
                  message: persistenceResult.error instanceof Error
                    ? persistenceResult.error.message
                    : String(persistenceResult.error),
                });
                return;
              })() : (() => {
void checkForUpdates({
                manual: true,
                manifestUrlOverride: nextPreferences.manifestUrl,
                activeSessionRoute: appUpdateRouteRef.current,
                manifestCandidates,
              });
})();
}}
            onInstallUpdate={() => {
              void startBackgroundUpdate();
            }}
            onResetUpdateIgnorePolicy={resetIgnorePolicy}
            onExportConfig={() => {
              void exportConfig().then((result) => {
return (result.ok) ? (() => {
                  setAppDialog({
                    tone: 'success',
                    title: '配置已导出',
                    message: result.uri || result.path,
                  });
                  return;
                })() : (() => {
setAppDialog({
                  tone: 'error',
                  title: '配置导出失败',
                  message: result.error,
                });
})();
});
            }}
            onImportConfig={() => {
              void importConfig().then((result) => {
return (result.ok) ? (() => {
                  setAppDialog({
                    tone: 'success',
                    title: '配置已导入',
                    message: result.path,
                  });
                  globalThis.location?.reload();
                  return;
                })() : (() => {
setAppDialog({
                  tone: 'error',
                  title: '配置导入失败',
                  message: result.error,
                });
})();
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
          <WorkspaceControlsProvider blocked={Boolean(editor || floatingControlsActive || shellOverlayBlocked)} onLayout={() => edit('edit')}>
          <WorkspaceBackController onExit={exitWorkspace}
            picking={workspacePickerOpen && pageState.kind !== 'connection-properties'}
            onEditorBack={pageState.kind === 'connection-properties' ? handleCancelHostForm : dismissWorkspacePicker} />
          <WorkspaceControls />
          {editor && <WorkspaceLayoutEditor layout={editor.layout} editingPaneId={editor.pane}
            editingMultiSelect={Boolean(workspacePickerOriginRef.current?.multiSelect)}
            onLoad={layout => edit('load', { layout })}
            onChange={layout => edit('change', { layout })}
            onChoose={(paneId, options) => openWorkspacePicker(paneId, undefined, options)}
            onBack={dispatchWorkspaceEditorBack} onExit={exitWorkspaceEditor}
            onCancel={dismissWorkspacePicker} onApply={() => edit('apply')}
            phase={editor.attempt?.phase} notice={editor.notice} error={editor.error}
            conflict={editor.conflict}
            onAcceptConflictGroup={(group, conflict) => {
              const nextLayout = replaceHostGroupInWorkspaceLayout(
                editor.layout,
                conflict.connectionRef,
                homeSavedConnections,
                group.members,
                conflict.catalogTargets,
              );
              edit('load', { layout: nextLayout });
            }}
            hostName={id => resolveWorkspaceHostByConnectionRef(homeSavedConnections, id)?.name}
            hosts={homeSavedConnections}
            relayBaseUrl={bridgeSettings.traversalRelay?.relayBaseUrl}
            relayAccessToken={bridgeSettings.traversalRelay?.accessToken}
            picker={workspacePickerOpen ? <>
              {hostEditor}
              <div hidden={Boolean(hostEditor)} style={{ height: '100%' }}>
              <ConnectionsPage
              key={workspacePickerOriginRef.current?.paneId}
              workspacePicker
              workspacePickerMultiSelect={Boolean(workspacePickerOriginRef.current?.multiSelect)}
              onCommitWorkspaceBatch={handleCommitWorkspaceBatch}
              savedConnections={homeSavedConnections}
              activeSessions={tuiHomeSessions}
              streamControlSessions={streamControlSessions}
              activeSessionId={terminalActiveSession?.id || null}
              relayDevices={relayDevices}
              onResumeSession={attachTui}
              onListWorkspaceSessions={listWorkspaceSessions}
              onCancelWorkspaceSession={() => {
                const origin = workspacePickerOriginRef.current;
                ((origin) ? (() => { workspacePickerOriginRef.current = { workspaceId: origin.workspaceId, paneId: origin.paneId }; })() : undefined);
              }}
              onOpenSavedConnection={(host, selection) => {
const origin = workspacePickerOriginRef.current;
return (!origin) ? (() => { return; })() : (() => {
const request = { ...origin, hostId: host.id };
workspacePickerOriginRef.current = request;
handleOpenSavedConnection(host, {
                  selection,
                  current: () => workspacePickerOriginRef.current === request,
                  opened: sessionId => {
return (workspacePickerOriginRef.current !== request) ? (() => { return; })() : (() => {
edit('bind', { content: { kind: 'tui', sessionId, connectionRef: request.hostId } });
workspacePickerOriginRef.current = null;
})();
},
                });
})();
}}
              onPrepareStreamHost={handlePrepareStreamHost}
              onRequestStreamTargets={requestRemoteWindowTargets}
              onCloseStreamTarget={(sessionId, target) => closeRemoteWindowStream(sessionId, 'catalog-close', target.streamTargetId)}
              onLaunchStreamTarget={launchRemoteWindowTarget ? (sessionId, request) => launchRemoteWindowTarget(sessionId, request) : undefined}
              onCloseWorkspaceTuiSession={(host, sessionName) => handleCloseGroupSession(buildBridgeTargetFromHost(host), sessionName)}
              onConnectStreamTarget={handleConnectStreamTarget}
              workspaceExistingHostApps={workspaceExistingHostApps}
              onOpenSettings={handleOpenSettingsPage}
              onOpenFileHub={() => setFileHubOpen(true)}
              onOpenClipboardHub={() => setClipboardHubOpen(true)}
              onAddConnection={handleAddConnection}
              onEditConnection={handleEdit}
              onDismissPicker={dismissWorkspacePicker}
              />
              </div>
            </> : null} />}
          {[undefined, ...(editor?.attempt ? [editor.attempt] : [])].map(candidate => (
          <div key={(candidate ? editor?.newTab ?? activePage.id : activePage.id) + '/' + (candidate?.id ?? liveKey)}
            style={candidate ? { position: 'absolute', inset: 0, opacity: 0.01, zIndex: 0, pointerEvents: 'none' } : { height: '100%' }}
            aria-hidden={Boolean(editor)} inert={Boolean(editor)}>
          <TerminalPage
            workspaceEditing={Boolean(editor)}
            workspaceCandidate={Boolean(candidate)}
            workspaceCandidateGroupIds={candidate ? candidate.candidateGroupIds : undefined}
            workspaceGroupRevisions={candidate ? undefined : groupRevisions}
            onWorkspacePrepared={candidate ? (group, control) => edit('prepared', { attempt: candidate.id, group, control }) : undefined}
            onWorkspaceReady={candidate ? group => edit('ready', { attempt: candidate.id, group }) : undefined}
            onWorkspaceFailure={candidate ? (error, conflict) => edit('failed', { attempt: candidate.id, error, conflict }) : undefined}
            onEditWorkspace={() => edit('edit')}
            workspaceControls={streamControlSessions}
            workspaceHosts={homeSavedConnections}
            onPrepareStreamHost={handlePrepareStreamHost}
            workspaceAutoRestore={book.autoRestore}
            onWorkspaceAutoRestore={workspaceBook.setAutoRestore}
            onWorkspaceClose={handleCloseWorkspace}
            onWorkspaceExit={editor ? undefined : exitWorkspace}
            onWorkspaceStreamPlaying={candidate ? undefined : workspaceBook.confirmTarget}
            workspaceId={candidate ? editor?.newTab ?? activePage.id : activePage.id}
            workspaceLayout={candidate?.layout ?? activePage.layout}
            workspaceTabs={workspaceTabs}
            onWorkspaceLayoutChange={changeLayout}
            onWorkspaceSelect={selectWorkspace}
            onWorkspaceAdd={addWorkspace}
            onAddWorkspaceContent={openWorkspacePicker}
            floatingWindowActive={floatingEntity.mode !== 'closed'}
            floatingPaneId={activeFloatingCandidate && activeFloatingCandidate.workspaceId === activePage.id ? activeFloatingCandidate.paneId : null}
            onToggleFloatingWindow={handleToggleTopBarFloating}
            onDetachPaneToFloating={(paneId) => detachPaneToFloating(activePage.id, paneId)}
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
            onOpenMonitor={onOpenMonitor}
            onOpenFileHub={() => setFileHubOpen(true)}
            onOpenClipboardHub={() => setClipboardHubOpen(true)}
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
            onUnlockRemoteWindowHost={unlockRemoteWindowHost}
            onSendRemoteWindowInput={sendRemoteWindowInput}
            onResizeRemoteWindowTarget={resizeRemoteWindowTarget}
            onSendRemoteWindowStageControl={handleSendRemoteWindowStageControl}
            quickActions={quickActions}
            shortcutActions={shortcutActions}
            remoteWindowShortcutActions={remoteWindowShortcutActions}
            onQuickActionInput={sendFocusedShortcut}
            onQuickActionsChange={setQuickActions}
            onShortcutActionsChange={setShortcutActions}
            onRemoteWindowShortcutActionsChange={(nextActions) => {
              setRemoteWindowShortcutActions(nextActions);
              const shortcutControlId = activeStreamSession?.id
                ?? streamControlSessions.find((s) => s.state === 'connected')?.id
                ?? terminalActiveSession?.id
                ?? null;
              ((shortcutControlId) ? (() => {
                const customItems = nextActions.filter((a) => !a.builtIn);
                sendMessageRaw(shortcutControlId, {
                  type: 'remote-window-shortcuts-sync-request',
                  payload: {
                    requestId: `android-shortcuts-sync-${Date.now()}`,
                    items: customItems,
                    updatedAt: Date.now(),
                  },
                });
              })() : undefined);
            }}
            renderDebugConsole={renderDebugConsole}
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
        {detachedCrossTabStreamActive && activeFloatingCandidate?.content && activeFloatingCandidate.content.kind !== 'tui' ? (
          <DetachedFloatingStreamHost
            key={`${activeFloatingCandidate.key}::${detachedFloatingRetryNonce}`}
            paneKey={activeFloatingCandidate.key}
            content={activeFloatingCandidate.content}
            workspaceControls={streamControlSessions}
            workspaceHosts={homeSavedConnections}
            onPrepareStreamHost={handlePrepareStreamHost}
            renderRemoteWindow={renderRemoteWindow}
            onRequestRemoteWindowStreamStart={requestRemoteWindowStreamStart}
            appForegroundActive={appForegroundActive}
            requestTargets={requestRemoteWindowTargets}
            updateStreamQuality={updateRemoteWindowStreamQuality}
            setBrowserUserAgentRequest={setRemoteWindowBrowserUserAgent}
            updateFocus={updateRemoteWindowFocus}
            stopStream={stopRemoteWindowStream}
            closeRemoteWindowStream={closeRemoteWindowStream}
            unlockRemoteHost={unlockRemoteWindowHost}
            sendInput={sendRemoteWindowInput}
            resizeTargetWindow={resizeRemoteWindowTarget}
            sendStageControl={handleSendRemoteWindowStageControl}
            onRemoteWindowMessage={onRemoteWindowMessage}
          />
        ) : null}
        {floatingEntity.mode !== 'closed' && activeFloatingCandidate && pageState.kind !== 'settings' ? (
          <div style={shellOverlayBlocked ? { display: 'none' } : undefined}>
            <WorkspaceFloatingWindowOverlay
              entries={floatingOverlayEntries}
              activeKey={activeFloatingCandidate.key}
              mode={floatingEntity.mode}
              viewportWidth={floatingViewport.width}
              viewportHeight={floatingViewport.height}
              measuredAspect={floatingMeasuredAspect}
              onSelectSource={handleSwitchFloatingSource}
              onDispatchEvent={dispatchFloatingEvent}
              streamContent={floatingStreamContent}
            />
          </div>
        ) : null}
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
      {pendingSuperHubDrop ? (
        <div
          data-testid="superhub-drop-choice-modal"
          role="dialog"
          aria-modal="true"
          aria-label="选择中转站发送去向"
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 960,
            background: 'rgba(6, 10, 18, 0.72)',
            display: 'grid',
            placeItems: 'center',
            padding: 16,
          }}
        >
          <div
            style={{
              width: 'min(100%, 360px)',
              borderRadius: 16,
              border: '1px solid var(--zterm-panel-border, rgba(255,255,255,0.16))',
              background: 'var(--zterm-panel-surface, #111827)',
              color: 'var(--zterm-panel-text, #f8fafc)',
              padding: 16,
              display: 'flex',
              flexDirection: 'column',
              gap: 12,
            }}
          >
            <div style={{ fontSize: 15, fontWeight: 700 }}>
              {`中转站内容已拖入（共 ${pendingSuperHubDrop.length} 项）`}
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6, maxHeight: 160, overflowY: 'auto' }}>
              {pendingSuperHubDrop.map((item) => (
                <div key={item.id} style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12 }}>
                  {item.previewUrl ? (
                    <img src={item.previewUrl} alt={item.label} style={{ width: 28, height: 28, borderRadius: 6, objectFit: 'cover' }} />
                  ) : (
                    <MinimalIcon name={item.kind === 'text' ? 'file-text' : 'file'} size={15} style={{ flexShrink: 0, color: 'var(--zterm-panel-muted)' }} />
                  )}
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{item.label}</span>
                </div>
              ))}
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {hasActiveRemoteWindowDropTarget() ? (
                <button
                  type="button"
                  data-testid="superhub-drop-direct-remote"
                  onClick={() => {
                    const items = pendingSuperHubDrop;
                    const outcome = decideSuperHubDropRoute(hasActiveRemoteWindowDropTarget(), 'direct-remote');
                    setPendingSuperHubDrop(null);
                    ((outcome === 'dispatch-remote-paste') ? (() => {
                      remoteWindowDirectDropChannel.publish(items);
                    })() : (() => {
                      setPendingDroppedHubItems(items);
                      setFileHubOpen(true);
                    })());
                  }}
                  style={{ padding: '10px 12px', borderRadius: 10, fontWeight: 700, background: '#2563eb', color: '#fff', border: 'none' }}
                >
                  直接发送到当前远端（粘贴 / 直传）
                </button>
              ) : null}
              <button
                type="button"
                data-testid="superhub-drop-to-file-hub"
                onClick={() => {
                  const items = pendingSuperHubDrop;
                  const outcome = decideSuperHubDropRoute(hasActiveRemoteWindowDropTarget(), 'file-hub');
                  setPendingSuperHubDrop(null);
                  ((outcome === 'stage-file-hub') ? (() => {
                    setPendingDroppedHubItems(items);
                    setFileHubOpen(true);
                  })() : undefined);
                }}
                style={{ padding: '10px 12px', borderRadius: 10, fontWeight: 600 }}
              >
                投放到 File Hub（其他机器可拉取）
              </button>
              <button
                type="button"
                data-testid="superhub-drop-cancel"
                onClick={() => {
                  const items = pendingSuperHubDrop;
                  decideSuperHubDropRoute(hasActiveRemoteWindowDropTarget(), 'cancel');
                  items.forEach((item) => {
                    ((item.previewUrl) ? (() => {
                      try { URL.revokeObjectURL(item.previewUrl); } catch { /* ignore */ }
                    })() : undefined);
                  });
                  setPendingSuperHubDrop(null);
                }}
                style={{ padding: '8px 12px', borderRadius: 10 }}
              >
                取消
              </button>
            </div>
          </div>
        </div>
      ) : null}
      {!fileHubOpen && !clipboardHubOpen && !shellOverlayBlocked && (
        <HubFloatingOrb
          onOpenHub={() => setFileHubOpen(true)}
          onDropFiles={(files) => {
            const dropped: ResolvedSuperHubDropItem[] = files.map((file, idx) => ({
              id: `orb-drop-${Date.now()}-${idx}`,
              kind: file.type.startsWith('image/') ? 'image' : 'file',
              label: file.name,
              file,
              mimeType: file.type || 'application/octet-stream',
              size: file.size,
            }));
            setPendingDroppedHubItems(dropped);
            setFileHubOpen(true);
          }}
        />
      )}
      <FileHubDrawer
        open={fileHubOpen}
        hosts={homeSavedConnections}
        transport={fileHubTransport}
        initialSharedPayload={pendingSharedPayload}
        onConsumeInitialShared={() => setPendingSharedPayload(null)}
        initialDroppedItems={pendingDroppedHubItems}
        onConsumeInitialDropped={() => setPendingDroppedHubItems(null)}
        onOpenClipboard={() => {
          setFileHubOpen(false);
          setClipboardHubOpen(true);
        }}
        onOpenSettings={() => {
          setFileHubOpen(false);
          handleOpenSettingsPage();
        }}
        onClose={() => setFileHubOpen(false)}
      />
      <ClipboardHubDrawer
        open={clipboardHubOpen}
        onClose={() => setClipboardHubOpen(false)}
        defaultTab="shared"
        hubHost={(() => {
          const cfg = readLocalFileHubConfig();
          return homeSavedConnections.find(
            (h) => h.daemonHostId === cfg.defaultStorageDeviceId || h.id === cfg.defaultStorageDeviceId,
          ) ?? homeSavedConnections[0] ?? null;
        })()}
        hubHosts={homeSavedConnections}
        onOpenFiles={() => {
          setClipboardHubOpen(false);
          setFileHubOpen(true);
        }}
        hasActiveRemoteTarget={Boolean(terminalActiveSession)}
        onSendTextToRemote={(text) => {
          ((terminalActiveSession) ? (() => {
            sendFocusedTerminalInput(terminalActiveSession.id, text);
          })() : undefined);
        }}
      />
    </div>
  );
}

export function useAppRuntimeHost() {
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
((!pluginHostRef.current
    || pluginHostRef.current.isDisposed()
    || !controlCenterRef.current) ? (() => {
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
return (!result.ok) ? (() => {
                return { ok: false, error: result.error };
              })() : (async () => {
return { ok: true };
})();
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
  })() : undefined);
const pluginHost = pluginHostRef.current;
const controlCenter = controlCenterRef.current;
useEffect(() => {
    pluginRuntimeOwnersRef.current += 1;
    return () => {
pluginRuntimeOwnersRef.current -= 1;
return (pluginRuntimeOwnersRef.current > 0
        || pluginDisposeQueuedRef.current
        || !controlCenter
        || !pluginHost) ? (() => {
        return;
      })() : (() => {
pluginDisposeQueuedRef.current = true;
queueMicrotask(() => {
pluginDisposeQueuedRef.current = false;
return (pluginRuntimeOwnersRef.current > 0) ? (() => {
          return;
        })() : (() => {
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
          ((!result.ok) ? (() => {
            console.error('[zterm:control-center] plugin-host dispose failed', result.error);
          })() : undefined);
        }).catch((error) => {
          console.error('[zterm:control-center] plugin-host dispose failed', error);
        });
})();
});
})();
};
  }, [controlCenter, pluginHost]);
useEffect(() => {
return (pluginStartRequestedRef.current) ? (() => {
      return;
    })() : (() => {
pluginStartRequestedRef.current = true;
const startPlugins = () => {
      void pluginHost.startAll().then(() => {
        setPluginRuntimeReady(true);
      }).catch((error: unknown) => {
        setPluginRuntimeError(error instanceof Error ? error : new Error(String(error)));
      });
    };
return (!isDagpipeNativeCapable()) ? (() => {
      startPlugins();
      return;
    })() : (() => {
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
return (!result.ok) ? (() => {
        setPluginRuntimeError(new Error(String(result.error)));
        return;
      })() : (() => {
startPlugins();
})();
}).catch((error: unknown) => {
      setPluginRuntimeError(error instanceof Error ? error : new Error(String(error)));
    });
})();
})();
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
const readReadyUiSlot = <P,>(slotId: string) =>
    pluginRuntimeReady && pluginHost.hasUiSlot(slotId) ? pluginHost.readUiSlot<P>(slotId).render : undefined;
const debugConsoleRender = readReadyUiSlot<TerminalDebugOverlayProps>(DEBUG_CONSOLE_UI_SLOT_ID);
const fileBrowserRender = readReadyUiSlot<FileBrowserUiProps>(FILE_BROWSER_UI_SLOT_ID);
const settingsUpdateRender = readReadyUiSlot<SettingsUpdateUiProps>(SETTINGS_UPDATE_UI_SLOT_ID);
const remoteWindowRender = readReadyUiSlot<RemoteWindowUiProps>(REMOTE_WINDOW_UI_SLOT_ID);
const quickBarRender = readReadyUiSlot<QuickBarUiProps>(QUICKBAR_UI_SLOT_ID);
const terminalShellRender = readReadyUiSlot<TerminalShellUiProps>(TERMINAL_SHELL_UI_SLOT_ID);
return {
  bridgeSettings,
  setBridgeSettings,
  appForegroundActive,
  setAppForegroundActive,
  foregroundResumeEpoch,
  handleForegroundResume,
  latestSessionHostsRef,
  pluginRuntimeReady,
  pluginRuntimeError,
  networkIdentityRuntime,
  debugConsoleRender,
  fileBrowserRender,
  settingsUpdateRender,
  remoteWindowRender,
  quickBarRender,
  terminalShellRender,
};
}

export function AppPluginRuntimeErrorView({ error }: { error: Error }) {
  console.error('[zterm:plugin-runtime-error]', error);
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
          {error.message || String(error)}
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

export default function App({ initialStream }: Pick<AppContentProps, 'initialStream'> = {}) {
const runtime = useAppRuntimeHost();
return (runtime.pluginRuntimeError) ? (() => {
    return <AppPluginRuntimeErrorView error={runtime.pluginRuntimeError} />;
  })() : (() => {
return (
    <SessionProvider
      terminalCacheLines={runtime.bridgeSettings.terminalCacheLines}
      bridgeSettings={runtime.bridgeSettings}
      appForegroundActive={runtime.appForegroundActive}
      foregroundResumeEpoch={runtime.foregroundResumeEpoch}
      latestSessionHostsRef={runtime.latestSessionHostsRef}
      networkIdentity={runtime.networkIdentityRuntime}
    >
      <AppContent
        initialStream={initialStream}
        bridgeSettings={runtime.bridgeSettings}
        setBridgeSettings={runtime.setBridgeSettings}
        appForegroundActive={runtime.appForegroundActive}
        onForegroundActiveChange={runtime.setAppForegroundActive}
        onForegroundResume={runtime.handleForegroundResume}
        latestSessionHostsRef={runtime.latestSessionHostsRef}
        networkIdentity={runtime.networkIdentityRuntime}
        renderDebugConsole={runtime.debugConsoleRender}
        renderFileBrowser={runtime.fileBrowserRender}
        renderSettingsUpdate={runtime.settingsUpdateRender}
        renderRemoteWindow={runtime.remoteWindowRender}
        renderQuickBar={runtime.quickBarRender}
        renderTerminalShell={runtime.terminalShellRender}
      />
    </SessionProvider>
  );
})();
}

export function createAppPluginHost(): PluginHost {
  const host = createPluginHost();
  host.provideCapability('network:native-snapshot', readNativeNetworkIdentitySnapshot);
  host.install(
    { pluginId: 'network-identity', version: '1.0.0', requires: ['network:native-snapshot'], provides: ['network:sample-interfaces'] },
    { create: () => new NetworkIdentityCapabilityPlugin() },
  );
  const uiPlugins = [
    ['debug-console', DEBUG_CONSOLE_UI_SLOT_ID, () => new DebugConsoleUiPlugin()],
    ['file-browser', FILE_BROWSER_UI_SLOT_ID, () => new FileBrowserUiPlugin()],
    ['settings-update', SETTINGS_UPDATE_UI_SLOT_ID, () => new SettingsUpdateUiPlugin()],
    ['remote-window', REMOTE_WINDOW_UI_SLOT_ID, () => new RemoteWindowUiPlugin()],
    ['quickbar', QUICKBAR_UI_SLOT_ID, () => new QuickBarUiPlugin()],
    ['terminal-shell', TERMINAL_SHELL_UI_SLOT_ID, () => new TerminalShellUiPlugin()],
  ] as const;
  for (const [pluginId, slotId, create] of uiPlugins) {
    host.install({ pluginId, version: '1.0.0', requires: [], provides: [], providesUiSlots: [slotId] }, { create });
  }
  return host;
}
