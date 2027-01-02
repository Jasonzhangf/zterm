// @policy-pep
import {
  ZTERM_REMOTE_WINDOW_SHORTCUTS_PUSH_TOPIC,
  androidPipStateSignalChannel,
  canSessionSendConnectedControl,
  decideRemoteWindowShortcutSyncAction,
  fetchAccountRemoteWindowShortcuts,
  nativeImeInsetsChangeSignalChannel,
  type RemoteWindowShortcutSyncAction,
  generateWorkspaceId,
  isSessionOpenRuntimeEntry,
  pushAccountRemoteWindowShortcuts,
  resolveAndroidStageAspectRatio,
  resolvePanelActiveTab,
  resolvePanelContent,
  sessionSemanticOwnersMatch,
  writeSavedVirtualDisplayDimensions,
  type SyncedRemoteWindowShortcutItem } from '@zterm/shared';
import {
  APP_DEEP_LINK_SESSION_ROUTE_CHIPS,
  APP_DEEP_LINK_SESSION_ROUTE_TABLE } from './live-tui-runtime-chips';
import { rememberPlayingStream } from './pages/connections-page-helpers';
import { createFileHubTransportPort, FileHubDrawer, type FileHubActiveTargetContext } from './pages/FileHubDrawer';
import { QuickDropChoiceModal, type PendingQuickDropState } from './components/hub/QuickDropChoiceModal';
import { QuickDropToast, type QuickDropToastState } from './components/hub/QuickDropToast';
import {
  buildHubTargetOptions,
  readHubLastSeenMs,
  readLastHubTarget,
  readQuickShareAutoHub,
  writeHubLastSeenMs } from './lib/quick-hub-client';
import {
  isAndroidShareIntentSupported,
  ShareIntent,
  type SharedIntentPayload } from './plugins/ShareIntentPlugin';
import {
  harmonyDropSignalChannel,
  openFileHubSignalChannel,
  resolveHarmonyDropItems,
  resolveHtml5DroppedFiles,
  type ResolvedSuperHubDropItem } from './lib/harmony-drop-bridge';
/**
 * App - 主应用入口
 * 只负责页面级切换与跨页 orchestration。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { MutableRefObject } from 'react';
import { Capacitor } from '@capacitor/core';
import { Keyboard } from '@capacitor/keyboard';
import { ImeAnchor } from './plugins/ImeAnchorPlugin';
import {
  parseConnectionConfigShareLink,
  usePermissionChecklist } from '@zterm/shared';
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
import {
  applyRemoteSyncedRemoteWindowShortcuts,
  readStoredRemoteWindowShortcutActions,
  readStoredRemoteWindowShortcutUpdatedAt,
  useRemoteWindowShortcutStorage,
} from './hooks/useRemoteWindowShortcutStorage';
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
  type ZtermVerificationDownloadTarget } from './lib/zterm-verification-queue';
import { applyTraversalRelaySettings, subscribeAppTopicPush } from './lib/traversal-relay-client';
import { APP_VERSION, APP_VERSION_CODE } from './lib/app-version';
import {
  isDagpipeNativeCapable,
  runDagpipePhase6Control,
  runDagpipePhase6Composition } from './lib/dagpipe-native-client';
import { useFileBrowserSessionPortOwner } from './lib/plugin-file-browser/file-browser-session-port';
import { buildAppUpdateManifestCandidates } from './lib/app-update-relay-manifest';
import type { AppUpdateManifestCandidate, AppUpdateRouteSnapshot } from './lib/app-update';
import { openConnectionsPage, openStreamPage, openTerminalPage } from './lib/page-state';
import { SETTINGS_NAVIGATION_HANDOFF_SESSION_TABLE } from './lib/mobile-ui';
import {
  adaptHarmonyContinuationSnapshotForTarget,
  buildHarmonyContinuationSnapshot,
  consumeHarmonyContinuationSnapshot,
  decideHarmonyContinuationRouteAction,
  publishHarmonyContinuationSnapshot,
  readHarmonyDeviceProfile,
  scheduleDeferredHarmonyContinuation,
  subscribeHarmonyContinuation } from './lib/harmony-continuation';
import { subscribeNativeForegroundResume } from './lib/native-lifecycle-channel';
import { formatCompactWorkspaceTabLabel } from './pages/workspace-tab-label';
import { VIRTUAL_DISPLAY_TARGET_BUNDLE_ID, VIRTUAL_DISPLAY_TARGET_TITLE } from './pages/workspace-stream-target';
import {
  capturePanelScreenshotToGlobalClipboard,
  clipboardImageBase64ToFile,
} from './lib/panel-screenshot-clipboard';
import {
  dispatchQuickDropToTarget,
  pullHubItemAndOpenOnDevice,
  sharedPayloadToDropItems,
  startFileHubArrivalPoll,
  uploadItemsToFileHubTarget } from './lib/quick-drop-executor';
import {
  captureActiveWorkspaceTabThumbnail,
  readWorkspaceTabThumbnails,
  removeWorkspaceTabThumbnail,
  startWorkspaceTabThumbnailAutoRefresh,
  subscribeWorkspaceTabThumbnails,
  triggerWorkspaceTabThumbnailCapture } from './lib/workspace-tab-thumbnails';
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
import { resolveWindowKeyboardViewportProjection } from './pages/terminal-keyboard-lift';
import { FloatingLiveStreamMirror } from './pages/FloatingLiveStreamMirror';
import { DetachedFloatingStreamHost } from './pages/DetachedFloatingStreamHost';
import { reduceFloatingInputFocus } from './components/terminal/floating-input-focus-policy';
import { parseRemoteWindowQuickPhraseSequence } from './components/terminal/remote-window-bottom-docks-policy';
import {
  dispatchRemoteWindowStandaloneEnter,
  dispatchRemoteWindowStandaloneText,
} from './components/terminal/remote-window-overlay-helpers';
import {
  readRemoteWindowResolutionScale,
  remoteWindowResolutionScaleSignalChannel,
  writeRemoteWindowResolutionScale,
  type RemoteWindowResolutionScale,
} from './lib/remote-window-video-quality';
import {
  CLOSED_BUSINESS_FLOATING_STATE,
  WorkspaceFloatingWindowOverlay,
  extractFloatingTargetIdentity,
  matchFloatingCandidate,
  readPersistedBusinessFloatingState,
  reduceBusinessFloatingWindowMode,
  writePersistedBusinessFloatingState,
  type BusinessFloatingEvent,
  type PersistedBusinessFloatingState } from './pages/WorkspaceFloatingWindowOverlay';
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
  type TerminalDebugOverlaySlot } from './lib/plugin-debug-console/debug-console-contract';
import {
  FILE_BROWSER_UI_SLOT_ID,
  type FileBrowserUiProps,
  type TerminalFileBrowserSlot } from './lib/plugin-file-browser/file-browser-contract';
import {
  SETTINGS_UPDATE_UI_SLOT_ID,
  type SettingsUpdateUiProps,
  type SettingsUpdateUiSlot } from './lib/plugin-settings-update/settings-update-contract';
import {
  REMOTE_WINDOW_UI_SLOT_ID,
  type RemoteWindowUiProps,
  type TerminalRemoteWindowSlot } from './lib/plugin-remote-window/remote-window-contract';
import {
  QUICKBAR_UI_SLOT_ID,
  type QuickBarUiProps,
  type TerminalQuickBarSlot } from './lib/plugin-quickbar/quickbar-contract';
import {
  TERMINAL_SHELL_UI_SLOT_ID,
  type TerminalShellUiProps,
  type TerminalShellUiSlot } from './lib/plugin-terminal-shell/terminal-shell-contract';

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
  onRegisterOpenSettings?: (openSettings: () => void) => void;
  onRelayDevicesSnapshot?: (devices: TraversalRelayDeviceSnapshot[]) => void;
  renderDebugConsole?: TerminalDebugOverlaySlot['render'];
  renderFileBrowser?: TerminalFileBrowserSlot['render'];
  renderSettingsUpdate?: SettingsUpdateUiSlot['render'];
  renderRemoteWindow?: TerminalRemoteWindowSlot['render'];
  renderQuickBar?: TerminalQuickBarSlot['render'];
  renderTerminalShell?: TerminalShellUiSlot['render'];
}


export function WorkspaceBackController({
  picking,
  editorOpen,
  hasOverlayToDismiss,
  onDismissOverlay,
  onEditorBack,
  onExit,
}: {
  picking: boolean;
  editorOpen: boolean;
  hasOverlayToDismiss: boolean;
  onDismissOverlay: () => void;
  onEditorBack: () => void;
  onExit: () => void;
}) {
  const navigation = useWorkspaceNavigation();
  // Keep one Android/WebView Back owner as the editor opens and closes.
  useWorkspaceEditorBack(
    Boolean(onExit),
    picking,
    () => {
      if (hasOverlayToDismiss) return onDismissOverlay();
      const corner = navigation?.corner[0];
      __policySw1: {
const __policyDisc1 = (decideWorkspaceBack(editorOpen, Boolean(corner)));
let __policyActive1 = false;
__policyActive1 = __policyActive1 || __policyDisc1 === ('editor');
for (let __policyRun1 = __policyActive1 ? 1 : 0; __policyRun1-- > 0;) return onEditorBack();
__policyActive1 = __policyActive1 || __policyDisc1 === ('dismiss');
for (let __policyRun1 = __policyActive1 ? 1 : 0; __policyRun1-- > 0;) return navigation?.corner[1](null);
__policyActive1 = __policyActive1 || __policyDisc1 === ('exit');
for (let __policyRun1 = __policyActive1 ? 1 : 0; __policyRun1-- > 0;) return onExit();
}
    },
    Boolean(hasOverlayToDismiss || editorOpen || navigation?.corner[0]),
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
  onRegisterOpenSettings,
  onRelayDevicesSnapshot,
  renderDebugConsole,
  renderFileBrowser,
  renderSettingsUpdate,
  renderRemoteWindow,
  renderQuickBar,
  renderTerminalShell }: AppContentProps) {
  const focusHomeSettings = useRef(false);
  const workspacePickerOriginRef = useRef<{ workspaceId: string; paneId: string; hostId?: string; multiSelect?: boolean; autoApplySingle?: boolean; keepFloating?: boolean } | null>(null);
  const [pendingPaneAttachIntent, setPendingPaneAttachIntent] = useState<{ sessionIds: string[]; paneId: string; nonce: number } | null>(null);
  const [fileHubOpen, setFileHubOpen] = useState(false);
  const [fileHubContextPaneKey, setFileHubContextPaneKey] = useState<string | null>(null);
  const [clipboardHubOpen, setClipboardHubOpen] = useState(false);
  const [pendingSharedPayload, setPendingSharedPayload] = useState<SharedIntentPayload | null>(null);
  const [pendingDroppedHubItems, setPendingDroppedHubItems] = useState<ResolvedSuperHubDropItem[] | null>(null);
  const [pendingSuperHubDrop, setPendingSuperHubDrop] = useState<PendingQuickDropState | null>(null);
  const [quickDropLastTarget, setQuickDropLastTarget] = useState<string>(() => readLastHubTarget());
  const [quickDropBusy, setQuickDropBusy] = useState(false);
  const [hubUnreadCount, setHubUnreadCount] = useState(0);
  const lastNotifiedDirectItemIdRef = useRef('');
  const incomingShareHandlerRef = useRef<((payload: SharedIntentPayload) => void) | null>(null);
  const [quickDropToast, setQuickDropToast] = useState<QuickDropToastState | null>(null);
  const showQuickDropToast = useCallback((
    message: string,
    tone: 'info' | 'success' | 'error',
    autoHideMs = 4500,
    action?: { readonly label: string; readonly onAction: () => void },
  ) => {
    setQuickDropToast({
      message,
      tone,
      autoHideMs,
      ...(action ? { actionLabel: action.label, onAction: action.onAction } : {}),
    });
  }, []);
  const dismissQuickDropToast = useCallback((message: string) => {
    setQuickDropToast((cur) => (cur?.message === message ? null : cur));
  }, []);
  useEffect(() => (!isAndroidShareIntentSupported()) ? undefined : (() => {
let disposed = false;
void ShareIntent.getPendingShare()
      .then((res) => {
                if ((!disposed && res?.share)) {
          incomingShareHandlerRef.current?.(res.share);
        }
      })
      .catch(() => undefined);
const handlePromise = ShareIntent.addListener('shareReceived', (payload) => (disposed) ? undefined : (() => {
  incomingShareHandlerRef.current?.(payload);
})()).catch(() => null);
return () => {
      disposed = true;
      void handlePromise.then((h) => h?.remove()).catch(() => undefined);
    };
})(), []);
  useEffect(() => {
    let disposed = false;
    const unsubDrop = harmonyDropSignalChannel.subscribe((rawItems) => (rawItems.length === 0) ? undefined : (() => {
void resolveHarmonyDropItems(rawItems)
        .then((resolved) => (disposed || resolved.length === 0) ? undefined : (() => {
setPendingSuperHubDrop({
  items: resolved,
  forceHubOnly: false,
  showHubPicker: false });
})())
        .catch(() => undefined);
})());
    const unsubOpenHub = openFileHubSignalChannel.subscribe((payload) => {
            if ((payload?.stagedItems && payload.stagedItems.length > 0)) setPendingDroppedHubItems(payload.stagedItems);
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
      message: error instanceof Error ? error.message : String(error) });
  }, [setAppDialog]);
  const persistBridgeSettings = useCallback<typeof setBridgeSettings>((next) => {
    const result = setBridgeSettings(next);
        if ((!result || !result.ok)) reportBridgeSettingsPersistenceFailure(
      result?.error || new Error('桥接设置持久化未返回结果'),
    );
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
      } });
  }, []);
  const { relayDevices, refreshControlDirectory } = useRelayDeviceStream({
    bridgeSettings,
    setBridgeSettings,
    onPersistenceError: reportBridgeSettingsPersistenceFailure,
    onAuthenticationInvalidated: reportRelayAuthenticationInvalidated });
  useEffect(() => {
    onRelayDevicesSnapshot?.(relayDevices);
  }, [onRelayDevicesSnapshot, relayDevices]);
  const handleForegroundResumeAfterControlRefresh = useCallback((reason: 'visibilitychange' | 'resume' | 'appStateChange') => {
    void refreshControlDirectory('foreground-resume');
    onForegroundResume?.(reason);
  }, [onForegroundResume, refreshControlDirectory]);
  useEffect(() => {
    return androidPipStateSignalChannel.subscribe(({ active }) => {
      if (!active) {
        onForegroundActiveChange?.(true);
        handleForegroundResumeAfterControlRefresh('resume');
      }
    });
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
    rollbackToPreviousEntry } = useAppUpdate({
    getActiveSessionRoute: () => appUpdateRouteRef.current,
    getManifestCandidates: () => appUpdateManifestCandidatesRef.current });

  const {
    exporting: configExporting,
    importing: configImporting,
    lastError: _configExportError,
    exportConfig,
    importConfig } = useConfigExport();

  useEffect(() => {
const wsHostUrl = bridgeSettings.traversalRelay?.wsHostUrl?.trim() || '';
if ((!wsHostUrl)) return;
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
    getPendingAttachments } = useSession();
  useEffect(() => (!networkIdentity) ? undefined : (() => {
void networkIdentity.resample().catch((error: unknown) => {
      const snapshotError = projectNetworkIdentitySnapshotError(error);
      reportTargetNetworkProbeError({
        type: 'TargetNetworkProbeError04NativeSnapshot',
        message: snapshotError.message });
    });
})(), [networkIdentity, reportTargetNetworkProbeError]);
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
    if ((latestSessionHostsRef)) latestSessionHostsRef.current = homeSavedConnections;
  const { quickActions, setQuickActions } = useQuickActionStorage();
  const { shortcutActions, setShortcutActions } = useShortcutActionStorage();
  const subscribeRemoteWindowShortcuts = useCallback<Parameters<typeof useRemoteWindowShortcutStorage>[0]>((handler) => (
    onRemoteWindowMessage((message) => {
      if ((message.type === 'remote-window-shortcuts-state')) {
        handler(message.payload.items, message.payload.updatedAt);
      }
    })
  ), [onRemoteWindowMessage]);
  const { remoteWindowShortcutActions, setRemoteWindowShortcutActions } = useRemoteWindowShortcutStorage(subscribeRemoteWindowShortcuts);
  useEffect(() => {
    const relayBaseUrl = bridgeSettings.traversalRelay?.relayBaseUrl?.trim() || '';
    const accessToken = bridgeSettings.traversalRelay?.accessToken?.trim() || '';
    if (!relayBaseUrl || !accessToken) return undefined;
    let cancelled = false;
    void fetchAccountRemoteWindowShortcuts({ relayBaseUrl, accessToken })
      .then((remote) => {
        if (cancelled || !remote) return;
        const localUpdatedAt = readStoredRemoteWindowShortcutUpdatedAt();
        const syncAction = decideRemoteWindowShortcutSyncAction({
          remoteUpdatedAt: remote.updatedAt,
          localUpdatedAt,
        });
        const syncHandlers: Record<RemoteWindowShortcutSyncAction, () => void> = {
          'apply-remote': () => applyRemoteSyncedRemoteWindowShortcuts(remote),
          'push-local': () => {
            void pushAccountRemoteWindowShortcuts({
              relayBaseUrl,
              accessToken,
              items: readStoredRemoteWindowShortcutActions(),
              updatedAt: localUpdatedAt,
              updatedByDeviceId: bridgeSettings.traversalRelay?.deviceId,
            }).catch(() => {});
          },
          noop: () => undefined,
        };
        syncHandlers[syncAction]();
      })
      .catch(() => {});
    const unsubPush = subscribeAppTopicPush((push) => {
      if (push.topic !== ZTERM_REMOTE_WINDOW_SHORTCUTS_PUSH_TOPIC) return;
      const body = push.body as { items?: unknown; updatedAt?: unknown; updatedByDeviceId?: unknown };
      if (body && Array.isArray(body.items) && typeof body.updatedAt === 'number') {
        applyRemoteSyncedRemoteWindowShortcuts({
          items: body.items as SyncedRemoteWindowShortcutItem[],
          updatedAt: body.updatedAt,
          ...(typeof body.updatedByDeviceId === 'string' ? { updatedByDeviceId: body.updatedByDeviceId } : {}),
        });
      }
    });
    return () => {
      cancelled = true;
      unsubPush();
    };
  }, [bridgeSettings.traversalRelay?.accessToken, bridgeSettings.traversalRelay?.deviceId, bridgeSettings.traversalRelay?.relayBaseUrl]);
  useEffect(() => {
const controlSession = state.sessions.find(
  (s) => s.sessionName === '__zterm_stream_control__' && canSessionSendConnectedControl(s),
);
const sid = controlSession?.id ?? state.activeSessionId;
if (!sid) return;
{
  const sess = state.sessions.find((s) => s.id === sid);
  if (!canSessionSendConnectedControl(sess)) return;
  sendMessageRaw(sid, {
    type: 'remote-window-shortcuts-get-request',
    payload: { requestId: `android-shortcuts-get-${Date.now()}` } });
}
}, [sendMessageRaw, state.activeSessionId, state.sessions]);
  const shortcutFrequencyStorage = useShortcutFrequencyStorage();
  const { drafts: sessionDrafts, setDraft: setSessionDraft, clearDraft: clearSessionDraft, pruneDrafts } = useSessionDraftStorage();
  const { sessionGroups, setSessionGroupSelection, markSessionGroupEntered, deleteSessionGroup, pruneSessionGroupSelectionToRemoteTruth } = useSessionHistoryStorage(relayDevices);
  const sessions = state.sessions;
  const workspaceBook = useWorkspaceBook(sessions.filter(s => s.sessionName !== '__zterm_stream_control__').map(s => s.id), state.activeSessionId, initialStream);
  const { book, activePage } = workspaceBook;
  const [exitedWorkspace, setExitedWorkspace] = useState(false);
  const [floatingEntity, setFloatingEntity] = useState<PersistedBusinessFloatingState>(() => readPersistedBusinessFloatingState());
  const [floatingInputFocused, setFloatingInputFocused] = useState<boolean>(() => {
    const initial = readPersistedBusinessFloatingState();
    return initial.mode === 'window' || initial.mode === 'expanded';
  });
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
  const [floatingDockOcclusionPx, setFloatingDockOcclusionPx] = useState<number>(0);
  const [detachedFloatingRetryNonce, setDetachedFloatingRetryNonce] = useState(0);
  useEffect(() => {
    setFloatingMeasuredAspect(null);
  }, [floatingEntity.targetKey]);
  const [floatingViewport, setFloatingViewport] = useState<{ width: number; height: number }>(() => ({
    width: typeof window !== 'undefined' ? window.innerWidth : 390,
    height: typeof window !== 'undefined' ? window.innerHeight : 844 }));
  const [reportedFloatingKeyboardInsetPx, setReportedFloatingKeyboardInsetPx] = useState<number>(() => {
    const win = typeof window !== 'undefined'
      ? (window as Window & { __ZTERM_HARMONY_KEYBOARD_INSET_PX?: number; __ztermNativeImeBottomPx?: number })
      : null;
    const harmonyInset = typeof win?.__ZTERM_HARMONY_KEYBOARD_INSET_PX === 'number'
      ? win.__ZTERM_HARMONY_KEYBOARD_INSET_PX
      : 0;
    const nativeImeInset = typeof win?.__ztermNativeImeBottomPx === 'number'
      ? win.__ztermNativeImeBottomPx
      : 0;
    return Math.max(0, Math.round(harmonyInset || nativeImeInset || 0));
  });
  const stableFloatingViewportHeightRef = useRef<number>(
    typeof window !== 'undefined' ? window.innerHeight : 844,
  );
  const reportedFloatingKeyboardInsetRef = useRef<number>(reportedFloatingKeyboardInsetPx);
  reportedFloatingKeyboardInsetRef.current = reportedFloatingKeyboardInsetPx;
  useEffect(() => {
    const syncViewport = () => {
      const nextHeight = window.innerHeight;
      stableFloatingViewportHeightRef.current = reportedFloatingKeyboardInsetRef.current <= 0
        ? nextHeight
        : Math.max(stableFloatingViewportHeightRef.current, nextHeight);
      setFloatingViewport({
        width: window.innerWidth,
        height: nextHeight });
    };
    const harmonyWin = window as Window & { __ZTERM_HARMONY_KEYBOARD_INSET_PX?: number; __ztermNativeImeBottomPx?: number };
    const applyKeyboardInset = (rawHeight: unknown) => {
      const nextInset = Math.max(0, Math.round(Number(rawHeight) || 0));
      nextInset <= 0 && (stableFloatingViewportHeightRef.current = Math.max(stableFloatingViewportHeightRef.current, window.innerHeight));
      reportedFloatingKeyboardInsetRef.current = nextInset;
      setReportedFloatingKeyboardInsetPx((prev) => (prev === nextInset ? prev : nextInset));
    };
    const unsubscribeImeInsets = nativeImeInsetsChangeSignalChannel.subscribe(({ bottomPx }) => {
      applyKeyboardInset(bottomPx);
    });
    const visualViewport = window.visualViewport;
    const onVisualViewportResize = () => {
      syncViewport();
      const canUseFallback = Boolean(visualViewport) && typeof harmonyWin.__ZTERM_HARMONY_KEYBOARD_INSET_PX !== 'number';
      const occluded = canUseFallback
        ? Math.max(
            0,
            Math.round((window.innerHeight || 0) - ((visualViewport!.height || 0) + (visualViewport!.offsetTop || 0))),
          )
        : -1;
      canUseFallback && (occluded > 80 ? applyKeyboardInset(occluded) : occluded <= 20 && applyKeyboardInset(0));
    };
    syncViewport();
    const initialHarmony = typeof harmonyWin.__ZTERM_HARMONY_KEYBOARD_INSET_PX === 'number' && harmonyWin.__ZTERM_HARMONY_KEYBOARD_INSET_PX > 0
      ? harmonyWin.__ZTERM_HARMONY_KEYBOARD_INSET_PX
      : null;
    const initialNative = initialHarmony === null && typeof harmonyWin.__ztermNativeImeBottomPx === 'number' && harmonyWin.__ztermNativeImeBottomPx > 0
      ? harmonyWin.__ztermNativeImeBottomPx
      : null;
    initialHarmony !== null
      ? applyKeyboardInset(initialHarmony)
      : initialNative !== null && applyKeyboardInset(initialNative);
    let disposed = false;
    const showListenerPromise = Capacitor.isNativePlatform()
      ? Keyboard.addListener('keyboardDidShow', (info) => {
          !disposed && applyKeyboardInset(info.keyboardHeight || 0);
        }).catch(() => null)
      : null;
    const hideListenerPromise = Capacitor.isNativePlatform()
      ? Keyboard.addListener('keyboardDidHide', () => {
          !disposed && applyKeyboardInset(0);
        }).catch(() => null)
      : null;
    window.addEventListener('resize', syncViewport);
    visualViewport?.addEventListener('resize', onVisualViewportResize);
    return () => {
      disposed = true;
      void showListenerPromise?.then((l) => l?.remove()).catch(() => undefined);
      void hideListenerPromise?.then((l) => l?.remove()).catch(() => undefined);
      window.removeEventListener('resize', syncViewport);
      unsubscribeImeInsets();
      visualViewport?.removeEventListener('resize', onVisualViewportResize);
    };
  }, []);
  const floatingKeyboardProjection = resolveWindowKeyboardViewportProjection({
    reportedKeyboardInsetPx: reportedFloatingKeyboardInsetPx,
    stableLayoutViewportHeightOverride: stableFloatingViewportHeightRef.current,
  });
  const floatingKeyboardLiftPx = floatingKeyboardProjection.keyboardLiftPx;
  const floatingKeyboardOcclusionPx = floatingKeyboardProjection.keyboardOcclusionPx;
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
      active: page.id === activePage.id };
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
        if ((boundContents.length > 0)) {
    const hostLabel = hostLabels.join(' / ');
        if ((hostLabel && boundContents.length > 1)) subtitle = `${hostLabel} · ${boundContents.length} 个窗口`; else if ((hostLabel)) subtitle = hostLabel; else if ((boundContents.length > 1)) subtitle = `${boundContents.length} 个窗口`; else subtitle = boundContents[0]?.kind === 'tui' ? '终端会话' : '远程窗口';
    }
    return {
      id: page.id,
      title,
      active: page.id === activePage.id,
      subtitle,
      thumbnailUrl: workspaceTabThumbnails[page.id]?.dataUrl ?? null };
  }), [activePage.id, book.pages, homeSavedConnections, workspaceTabThumbnails]);
  const fileBrowserSessionPortOwner = useFileBrowserSessionPortOwner({
    send: sendMessageRaw,
    subscribe: onFileTransferMessage });

  useBackgroundLiveSessionHandoff({
    appForegroundActive,
    liveSessionIds: state.liveSessionIds || [],
    setActiveBodySubscriptionSuppressed,
    setLiveSessionIds });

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
    handleOpenSettingsPage } = useAppPageState({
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
        relayHostId: hostData.daemonHostId || hostData.relayHostId, relayDeviceId: hostData.relayDeviceId, relayDeviceName: hostData.name }));
    } });
  openSettingsPageRef.current = handleOpenSettingsPage;
  useEffect(() => {
    onRegisterOpenSettings?.(handleOpenSettingsPage);
  }, [handleOpenSettingsPage, onRegisterOpenSettings]);
  const handleOpenRelayLoginSettings = useCallback(() => {
    SETTINGS_NAVIGATION_HANDOFF_SESSION_TABLE.initialCategory.write('connection');
    SETTINGS_NAVIGATION_HANDOFF_SESSION_TABLE.expandRelayLogin.write(true);
    handleOpenSettingsPage();
  }, [handleOpenSettingsPage]);

  const handleImportConnectionShareLink = useCallback((input: string) => {
const parsed = parseConnectionConfigShareLink(input);
if ((!parsed.ok)) return parsed;
{
  const importedHosts = parsed.hosts.map((host) => upsertHost(host));
  if ((parsed.quickActions.length > 0)) { setQuickActions(parsed.quickActions); }
  if ((parsed.shortcutActions.length > 0)) { setShortcutActions(parsed.shortcutActions); }
  const persistenceResult = persistBridgeSettings((current) => importedHosts.reduce((settings, importedHost) => upsertBridgeServer(settings, {
        name: importedHost.name, targetHost: importedHost.bridgeHost, targetPort: importedHost.bridgePort, authToken: importedHost.authToken,
        relayHostId: importedHost.daemonHostId || importedHost.relayHostId, relayDeviceId: importedHost.relayDeviceId, relayDeviceName: importedHost.name }), current));
    if ((!persistenceResult || !persistenceResult.ok)) {
    const error = persistenceResult?.error || new Error('桥接设置持久化未返回结果');
    return { ok: false as const, error: error instanceof Error ? error.message : String(error) };
  }
  setPageState(openConnectionsPage());
  return {
        ok: true as const,
        name: [
          importedHosts.length === 1 ? importedHosts[0]!.name : `${importedHosts.length} 个连接`,
          parsed.quickActions.length > 0 ? `${parsed.quickActions.length} 个文本快捷指令` : '',
          parsed.shortcutActions.length > 0 ? `${parsed.shortcutActions.length} 个终端快捷键` : '',
        ].filter(Boolean).join('，') };
}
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
    setAppDialog });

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
    auditOpenTabsAgainstRemoteSessions } = useOpenTabRuntime({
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
    ) });

  const resolveFileBrowserSessionPort = useCallback((sessionId: string) => fileBrowserSessionPortOwner.resolve({
      session: terminalSessions.find((session) => session.id === sessionId) }), [fileBrowserSessionPortOwner, terminalSessions]);

  useEffect(() => {
    fileBrowserSessionPortOwner.reconcile(terminalSessions.map((session) => session.id));
  }, [fileBrowserSessionPortOwner, terminalSessions]);

  appUpdateRouteRef.current = terminalActiveSession
    ? {
        resolvedPath: terminalActiveSession.resolvedPath || null,
        resolvedRelayTransport: terminalActiveSession.resolvedRelayTransport || null,
        resolvedEndpoint: terminalActiveSession.resolvedEndpoint || null }
    : undefined;
  appUpdateManifestCandidatesRef.current = buildAppUpdateManifestCandidates(bridgeSettings, relayDevices);

  const markRuntimeSessionEntered = useCallback((sessionId: string) => {
const session = runtimeRefs.sessionsRef.current.find((candidate) => candidate.id === sessionId) || null;
if ((!session || !isSessionOpenRuntimeEntry(session) || !session.sessionName.trim())) return;
markSessionGroupEntered({
      name: session.connectionName || session.bridgeHost || session.daemonHostId || session.sessionName,
      bridgeHost: session.bridgeHost,
      bridgePort: session.bridgePort,
      daemonHostId: session.daemonHostId,
      authToken: session.authToken }, session.sessionName);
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
    availableManifest });

  const handleOpenConnectionsPageWithAudit = useCallback((entryMode?: 'stream') => {
    handleOpenConnectionsPage(entryMode);
    void auditOpenTabsAgainstRemoteSessions('connections-page-open').catch((error) => {
      console.error('[App] Failed to audit remote session truth on connections page open:', error);
    });
  }, [auditOpenTabsAgainstRemoteSessions, handleOpenConnectionsPage]);

  const handleSettingsBackToConnections = useCallback(() => {
        if ((workspacePickerOriginRef.current)) ensureTerminalPageVisible(); else {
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
    handleShortcutUse } = useTerminalShellActions({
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
    shortcutFrequencyStorage });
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
    closePicker } = useSessionOpenActions({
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
if ((normalizedSessionIds.length === 0 || !normalizedPaneId)) {
  console.error('[App] Refused to queue pane-attach intent without explicit sessionIds/paneId.', {
    sessionIds,
    paneId });
  return;
}
setPendingPaneAttachIntent({
        sessionIds: normalizedSessionIds,
        paneId: normalizedPaneId,
        nonce: Date.now() });
},
    onError: (message) => {
      setAppDialog({
        tone: 'error',
        title: '连接失败',
        message });
    },
    setPageState,
    auditOpenTabsAgainstRemoteSessions });
  const fileHubTransport = useMemo(() => createFileHubTransportPort({
    findConnectedSessionId: (host) =>
      runtimeRefs.sessionsRef.current.find(
        (s) => s.state === 'connected' && sessionSemanticOwnersMatch(host, s),
      )?.id ?? null,
    prepareHost: handlePrepareStreamHost,
    getSessionState: (sid) => getSession(sid),
    subscribeSessionStatus: subscribeSessionStatusSignal,
    sendMessage: (sessionId, msg) => sendMessageRaw(sessionId, {
      type: 'mux-target-message',
      payload: { message: msg },
    }),
    subscribeFileTransferMessages: onFileTransferMessage }), [getSession, handlePrepareStreamHost, onFileTransferMessage, runtimeRefs.sessionsRef, sendMessageRaw]);
  const { openVerificationSession } = useVerificationSessionOpen();
  openVerificationSessionRef.current = openVerificationSession;
  handleOpenSingleTmuxSessionRef.current = handleOpenSingleTmuxSession;

  useEffect(() => (!hostsLoaded || !pendingVerificationSessionTarget?.fileName) ? undefined : (() => {
const openVerificationSession = openVerificationSessionRef.current;
if ((!openVerificationSession)) return;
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
          message });
      } });
ensureTerminalPageVisible();
})(), [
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
        if ((recentHost)) handleOpenSingleTmuxSession(buildBridgeTargetFromHost(recentHost), sessionName);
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
      targetKey, channelId, sessionName, matchingSessionId: matchingSession?.id ?? null, matchingHostFound: Boolean(matchingHost) });
        if ((route.action === 'switch-existing-session' && route.matchingSessionId)) {
    handleSwitchSessionWithHistory(route.matchingSessionId);
    ensureTerminalPageVisible();
    } else if ((route.action === 'open-host-tmux-session' && matchingHost)) handleOpenSingleTmuxSession(buildBridgeTargetFromHost(matchingHost), route.sessionName); else if ((route.warningMessage)) setAppDialog({ tone: 'warning', title: route.warningTitle, message: route.warningMessage });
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
    if ((newTab)) { workspaceBook.createWorkspace({ id: newTab, layout }); } else { workspaceBook.setLayout(activePage.id, layout); }
    const pane = layout.panes.find(item => item.id === layout.activePaneId);
    const target = pane?.tabs.find(tab => tab.id === pane.activeTabId)?.content;
    if ((target?.kind === 'tui' && target.sessionId !== terminalActiveSession?.id)) { handleResumeHomeSession(target.sessionId); }
    flowLabel1: for (const entryPane of layout.panes) {
      const entryContent = entryPane.tabs.find(tab => tab.id === entryPane.activeTabId)?.content;
            if ((entryContent?.kind !== 'tui')) continue flowLabel1;
      const tuiEntry = entryContent as Extract<WorkspaceContent, { kind: 'tui' }>;
      const tuiSession = runtimeRefs.sessionsRef.current.find(candidate => candidate.id === tuiEntry.sessionId);
            if ((tuiSession && (tuiSession.state === 'closed' || tuiSession.state === 'disconnected' || tuiSession.state === 'error'))) reconnectSession(tuiSession.id);
    }
  }, homeSavedConnections, { directCommit: true });
  const workspacePageHasRemoteStream = (page: typeof activePage) =>
    page.layout.panes.some((pane) => {
      const content = resolvePanelContent(pane, { fallbackToFirst: false });
      return Boolean(content && content.kind !== 'tui');
    });
  const [retainedWorkspaceIds, setRetainedWorkspaceIds] = useState<string[]>(() => (
    workspacePageHasRemoteStream(activePage) ? [activePage.id] : []
  ));
  const [pageLiveKeys, setPageLiveKeys] = useState<Record<string, string>>(() => ({ [activePage.id]: 'initial' }));
  useEffect(() => {
    const streamPageIds = new Set(book.pages.filter(workspacePageHasRemoteStream).map((p) => p.id));
    setRetainedWorkspaceIds((prev) => {
      const keptPrev = prev.filter((id) => id !== activePage.id && streamPageIds.has(id));
      const next = (streamPageIds.has(activePage.id) ? [activePage.id, ...keptPrev] : keptPrev).slice(0, 4);
      return next.length === prev.length && next.every((id, i) => id === prev[i]) ? prev : next;
    });
  }, [activePage.id, book.pages]);
  useEffect(() => {
    setPageLiveKeys((prev) => (prev[activePage.id] === liveKey ? prev : { ...prev, [activePage.id]: liveKey }));
  }, [activePage.id, liveKey]);
  const workspaceTuiAutoConnectedRef = useRef<Set<string>>(new Set());
  useEffect(() => (!activePage?.layout) ? (() => {
      workspaceTuiAutoConnectedRef.current.clear();
      return;
    })() : (() => {
const activeKeys = new Set<string>();
flowLabel2: for (const entryPane of activePage.layout.panes) {
      const entryContent = entryPane.tabs.find(tab => tab.id === entryPane.activeTabId)?.content;
            if ((entryContent?.kind !== 'tui')) continue flowLabel2;
      const tuiEntry = entryContent as Extract<WorkspaceContent, { kind: 'tui' }>;
      const key = `${activePage.id}:${tuiEntry.sessionId}`;
      activeKeys.add(key);
            if ((workspaceTuiAutoConnectedRef.current.has(key))) continue flowLabel2;
      const tuiSession = state.sessions.find(candidate => candidate.id === tuiEntry.sessionId);
            if ((!tuiSession)) continue flowLabel2;
      workspaceTuiAutoConnectedRef.current.add(key);
      const liveTuiSession = tuiSession!;
            if ((liveTuiSession.state === 'closed' || liveTuiSession.state === 'disconnected' || liveTuiSession.state === 'error')) reconnectSession(liveTuiSession.id);
    }
for (const key of workspaceTuiAutoConnectedRef.current) if ((!activeKeys.has(key))) workspaceTuiAutoConnectedRef.current.delete(key);
})(), [activePage?.id, activePage?.layout, reconnectSession, state.sessions]);
  const workspacePickerOpen = Boolean(editor?.pane);
  const sendFocusedTerminalInput = useCallback((sessionId: string, text: string) => {
    const target = terminalTarget(sessionId);
    if ((target)) { handleTerminalInput(target, text); }
  }, [handleTerminalInput, terminalTarget]);
  const sendFocusedShortcut = useCallback((sequence: string, sessionId?: string) => {
    const target = terminalTarget(sessionId);
    if ((target)) { handleQuickActionInput(sequence, target); }
  }, [handleQuickActionInput, terminalTarget]);
  const workspaceExistingHostApps = useMemo(() => {
    const layout = editor?.layout;
    const editingPaneId = editor?.pane;
    const otherPanes = (layout?.panes ?? []).filter((pane) => pane.id !== editingPaneId);
    const hostContents = (host: Host) => {
      const targetHostKey = resolveCanonicalMachineGroupKey(host.id, homeSavedConnections);
      return otherPanes.flatMap((pane) => {
const content = resolvePanelContent(pane, { fallbackToFirst: false });
if ((!content || content.kind === 'tui')) return []; if ((resolveCanonicalMachineGroupKey(content.connectionRef, homeSavedConnections) !== targetHostKey)) return []; return [content];
});
    };
    return {
      hostAppCount: (host: Host) =>
        hostContents(host).filter((content) => (/^(?:app-window:0:display:(?!virtual:)|display:(?!virtual:))/.test(content.targetRef)) ? (false) : (/^(?:app-window:0:display:virtual:|display:virtual:)/.test(content.targetRef) && !content.adaptedAppRef) ? (false) : (true)).length,
      hostVirtualDisplayInUse: (host: Host) =>
        hostContents(host).some((content) => /^(?:app-window:0:display:virtual:|display:virtual:)/.test(content.targetRef)) };
  }, [editor?.layout, editor?.pane, homeSavedConnections]);

  const handleConnectStreamTarget = (
    sessionId: string,
    target: import('./lib/types').RemoteWindowStreamTargetManifest,
    kind: 'stream' | 'host-browser' = 'stream',
    catalog?: import('./lib/types').RemoteWindowStreamTargetManifest[],
    options?: {
      routingMode?: 'merge-multi-app' | 'standalone-virtual-display' | 'direct-solo-app';
      openInFloatingWindow?: boolean;
      launchAsFloating?: boolean;
      virtualDisplaySizeMode?: 'manual' | 'adaptive';
      explicitVirtualSize?: boolean;
    },
  ) => {
const origin = workspacePickerOriginRef.current;
if ((!origin || origin.workspaceId !== activePage.id || editor?.pane !== origin.paneId)) return;
{
  const session = runtimeRefs.sessionsRef.current.find(candidate => candidate.id === sessionId);
  const host = session && workspaceStreamHost(homeSavedConnections, session);
    if ((!host)) throw new Error(`Workspace stream session ${sessionId} is no longer available`);
  {
    if ((options?.routingMode === 'merge-multi-app' && editor?.layout)) {
      const targetHostKey = resolveCanonicalMachineGroupKey(host.id, homeSavedConnections);
      let updatedAny = false;
      const nextPanes = editor.layout.panes.map((pane) => (pane.id === editor.pane) ? (pane) : (() => {
        const nextTabs = pane.tabs.map((tab) => {
          const content = tab.content;
          if (!content || content.kind === 'tui') return tab;
          if (resolveCanonicalMachineGroupKey(content.connectionRef, homeSavedConnections) !== targetHostKey) return tab;
          const isDisplayRef = /^(?:app-window:0:display:|display:)/.test(content.targetRef);
          const shouldUnwrap = Boolean(content.adaptedAppRef);
          const shouldClearSolo = !isDisplayRef && content.streamIsolation === 'solo';
          if (!shouldUnwrap && !shouldClearSolo) return tab;
          updatedAny = true;
          if (shouldUnwrap) {
            return {
              ...tab,
              content: {
                kind: content.kind,
                connectionRef: content.connectionRef,
                targetRef: content.adaptedAppRef!,
                ...(content.adaptedAppBundleId ? { appBundleId: content.adaptedAppBundleId } : {}),
                ...(content.adaptedAppOwnerName ? { ownerName: content.adaptedAppOwnerName } : {}),
                ...(content.adaptedAppTitle ? { title: content.adaptedAppTitle } : {}),
              },
            };
          }
          const { streamIsolation: _clearedSolo, ...restContent } = content;
          return { ...tab, content: restContent };
        });
        return { ...pane, tabs: nextTabs };
      })());
      if (updatedAny) edit('change', { layout: { ...editor.layout, panes: nextPanes } });
    }
    const existingHostAppCount = workspaceExistingHostApps.hostAppCount(host);
    const baseSelection = workspaceStreamSelection(host.id, target, kind, {
          streamIsolation: options?.launchAsFloating || options?.openInFloatingWindow || (options?.routingMode === 'direct-solo-app' && existingHostAppCount > 0) ? 'solo' : undefined,
          virtualDisplaySizeMode: options?.virtualDisplaySizeMode });
    const selection = options?.explicitVirtualSize
      ? { ...baseSelection, explicitVirtualSize: true as const }
      : baseSelection;
    if ((options?.launchAsFloating)) {
      pendingFloatAfterCommitRef.current = {
        workspaceId: editor?.newTab ?? activePage.id,
        connectionRef: selection.connectionRef,
        targetRef: selection.targetRef };
    }
    edit('bind', {
          content: selection,
          catalog: catalog?.map(item => workspaceStreamSelection(host.id, item, kind)),
          autoApply: Boolean(origin.autoApplySingle || options?.launchAsFloating || origin.keepFloating) });
    if (options?.openInFloatingWindow || origin.keepFloating) {
      const targetKey = `${origin.workspaceId}::${editor.pane}`;
      const canonicalHostId = resolveCanonicalMachineGroupKey(host.id, homeSavedConnections);
      setFloatingMeasuredAspect(resolveAndroidStageAspectRatio(target));
      setFloatingEntity((prev) => {
        const next = prev.mode === 'window' || prev.mode === 'expanded'
          ? { mode: prev.mode, lastOpenMode: prev.lastOpenMode }
          : reduceBusinessFloatingWindowMode({ mode: 'closed', lastOpenMode: 'window' }, 'detach');
        return {
          mode: next.mode,
          lastOpenMode: next.lastOpenMode,
          targetKey,
          targetIdentity: extractFloatingTargetIdentity({
            key: targetKey,
            hostId: canonicalHostId,
            title: formatCompactWorkspaceTabLabel(selection, selection.ownerName || selection.title || target.videoTarget.title || host.name),
            content: selection,
          }),
        };
      });
    }
    workspacePickerOriginRef.current = null;
  }
}
};

  const dismissWorkspacePicker = () => {
    workspacePickerOriginRef.current = null;
    edit('back');
    if (pageState.kind !== 'terminal' && pageState.kind !== 'stream') { ensureWorkspacePageVisible(editor?.layout); }
  };
  const exitWorkspace = useCallback(() => {
    // Capture current frame before unmounting receivers, keeping tabs intact.
    captureActiveWorkspaceTabThumbnail(activePage.id);
    setExitedWorkspace(true);
    handleOpenConnectionsPage();
  }, [activePage.id, handleOpenConnectionsPage]);
  const requestExitWorkspace = useCallback(() => {
    setAppDialog({
      tone: 'warning',
      title: '确认返回主界面？',
      message: '返回主界面会暂停当前工作区连接，再次进入需重新恢复。',
      confirmLabel: '返回主界面',
      cancelLabel: '继续留在工作区',
      showCancel: true,
      onConfirm: exitWorkspace,
    });
  }, [exitWorkspace]);
  const handleCloseWorkspace = useCallback((id: string) => {
    removeWorkspaceTabThumbnail(id);
    const closingLast = book.pages.length <= 1 && book.pages[0]?.id === id;
    workspaceBook.closeWorkspace(id);
        if ((closingLast)) {
    setExitedWorkspace(false);
    handleOpenConnectionsPage();
    }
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
if ((!origin || items.length === 0)) return;
return (async () => {
const contents: WorkspaceContent[] = [];
const catalogMap = new Map<string, Exclude<WorkspaceContent, { kind: 'tui' }>>();
const hostsToUnwrap = new Set<string>();
flowLabel3: for (const item of items) {
            if ((item.kind === 'tui-existing')) {
        const existingItem = item as Extract<typeof item, { kind: 'tui-existing' }>;
        contents.push({ kind: 'tui', sessionId: existingItem.sessionId, connectionRef: existingItem.host.id });
        continue flowLabel3;
      }
            if ((item.kind === 'tui-remote' || item.kind === 'tui-create')) {
        const openedSessionId = await new Promise<string>((resolve, reject) => {
          handleOpenSavedConnection(item.host, {
            selection: item.kind === 'tui-remote' ? { name: item.sessionName } : { create: true },
            current: () => workspacePickerOriginRef.current === origin,
            opened: (sessionId) => resolve(sessionId),
            onFailed: (message) => reject(new Error(message)) });
        });
                if ((workspacePickerOriginRef.current !== origin)) return;
        contents.push({ kind: 'tui', sessionId: openedSessionId, connectionRef: item.host.id });
        continue flowLabel3;
      }
      const streamItem = item as Extract<typeof item, { kind: 'stream' | 'host-browser' }>;
      const selection = workspaceStreamSelection(streamItem.host.id, streamItem.target, streamItem.kind, {
        virtualDisplaySizeMode: streamItem.virtualDisplaySizeMode,
      });
      contents.push(selection);
            if ((streamItem.catalog)) for (const candidate of streamItem.catalog) {
        const entry = workspaceStreamSelection(streamItem.host.id, candidate, streamItem.kind);
        catalogMap.set(`${entry.connectionRef}::${entry.targetRef}`, entry);
      }
            if ((!/^(?:app-window:0:display:|display:)/.test(selection.targetRef))) hostsToUnwrap.add(resolveCanonicalMachineGroupKey(item.host.id, homeSavedConnections));
    }
if ((workspacePickerOriginRef.current !== origin)) return;
return (async () => {
if ((hostsToUnwrap.size > 0 && editor?.layout)) {
  let updatedAny = false;
  const nextPanes = editor.layout.panes.map((pane) => {
    const nextTabs = pane.tabs.map((tab) => {
      const content = tab.content;
      if (!content || content.kind === 'tui') return tab;
      if (!hostsToUnwrap.has(resolveCanonicalMachineGroupKey(content.connectionRef, homeSavedConnections))) return tab;
      const isDisplayRef = /^(?:app-window:0:display:|display:)/.test(content.targetRef);
      const shouldUnwrap = Boolean(content.adaptedAppRef);
      const shouldClearSolo = !isDisplayRef && content.streamIsolation === 'solo';
      if (!shouldUnwrap && !shouldClearSolo) return tab;
      updatedAny = true;
      if (shouldUnwrap) {
        return {
          ...tab,
          content: {
            kind: content.kind,
            connectionRef: content.connectionRef,
            targetRef: content.adaptedAppRef!,
            ...(content.adaptedAppBundleId ? { appBundleId: content.adaptedAppBundleId } : {}),
            ...(content.adaptedAppOwnerName ? { ownerName: content.adaptedAppOwnerName } : {}),
            ...(content.adaptedAppTitle ? { title: content.adaptedAppTitle } : {}),
          },
        };
      }
      const { streamIsolation: _clearedSolo, ...restContent } = content;
      return { ...tab, content: restContent };
    });
    return { ...pane, tabs: nextTabs };
  });
  if (updatedAny) edit('change', { layout: { ...editor.layout, panes: nextPanes } });
}
edit('bind-batch', {
      contents,
      catalog: catalogMap.size > 0 ? Array.from(catalogMap.values()) : undefined,
      autoApply: options?.autoApply });
workspacePickerOriginRef.current = null;
})();
})();
};

  const openWorkspacePicker = (
    paneId: string,
    layoutOverride?: AndroidWorkspaceState,
    options?: { multiSelect?: boolean; mode?: import('./hooks/useWorkspaceEditor').WorkspaceEditorMode },
  ) => {
    workspacePickerOriginRef.current = {
      workspaceId: activePage.id,
      paneId,
      multiSelect: options?.multiSelect };
    if (layoutOverride) edit('choose', { page: { ...activePage, layout: layoutOverride }, pane: paneId, mode: options?.mode }); else edit('choose', { pane: paneId, mode: options?.mode });
    ensureWorkspacePageVisible(layoutOverride ?? activePage.layout);
  };
  useEffect(() => {
        if ((editor && editor.page !== activePage.id)) {
    workspacePickerOriginRef.current = null;
    discard();
    }
  }, [activePage.id, editor, discard]);
  const selectWorkspace = (id: string) => {
        if ((pageState.kind !== 'connections' && activePage.id !== id)) captureActiveWorkspaceTabThumbnail(activePage.id);
    workspacePickerOriginRef.current = null;
    discard();
    workspaceBook.selectWorkspace(id);
    const targetPage = book.pages.find((page) => page.id === id);
    ensureWorkspacePageVisible(targetPage?.layout);
  };
  const addWorkspace = () => {
        if ((pageState.kind !== 'connections')) captureActiveWorkspaceTabThumbnail(activePage.id);
    const id = generateWorkspaceId('workspace');
    const pane = `pane-${id}`;
    const starter = setQuadLayout({
      activePaneId: pane,
      panes: [{ id: pane, size: 1, activeTabId: '', tabs: [] }] }, 'auto');
    edit('edit', { page: { id, title: '', layout: starter }, mode: 'new-tab' });
    ensureWorkspacePageVisible(starter);
  };
  const handleChooseNewTabArrangement = (quadLayout: AndroidWorkspaceState['quadLayout']) => {
    if (!editor) return;
    const nextLayout: AndroidWorkspaceState = {
      ...editor.layout,
      quadLayout,
      quadFlip: undefined };
    workspacePickerOriginRef.current = {
      workspaceId: activePage.id,
      paneId: nextLayout.activePaneId,
      multiSelect: quadLayout !== undefined,
      autoApplySingle: quadLayout === undefined };
    edit('change', { layout: nextLayout, mode: 'new-tab' });
    edit('choose', { pane: nextLayout.activePaneId, mode: 'new-tab' });
    ensureWorkspacePageVisible(nextLayout);
  };
  const chooseHostFromHome = () => {
    const id = generateWorkspaceId('workspace');
    const pane = `pane-${id}`;
    const starter = setQuadLayout({
      activePaneId: pane,
      panes: [{ id: pane, size: 1, activeTabId: '', tabs: [] }] }, 'auto');
    workspacePickerOriginRef.current = { workspaceId: activePage.id, paneId: pane, multiSelect: true };
    edit('choose', {
      page: {
        id,
        title: '',
        layout: starter },
      pane });
    ensureWorkspacePageVisible(starter);
  };
  const applySavedLayoutFromHome = (layout: AndroidWorkspaceState, name: string) => {
    const id = hasWorkspace ? generateWorkspaceId('workspace') : activePage.id;
    edit('load', {
      page: { id, title: name, layout },
      layout });
    ensureWorkspacePageVisible(layout);
  };
  const attachTui = (sessionId: string) => {
const origin = workspacePickerOriginRef.current;
const session = tuiHomeSessions.find(item => item.id === sessionId);
if ((!origin || !session)) return;
edit('bind', { content: { kind: 'tui', sessionId, connectionRef: session.hostId }, autoApply: Boolean(origin.autoApplySingle) });
workspacePickerOriginRef.current = null;
};

  const handleStreamPlaying = useCallback((sessionId: string, target: import('./lib/types').RemoteWindowStreamTargetManifest) => {
    const session = runtimeRefs.sessionsRef.current.find(candidate => candidate.id === sessionId);
    const host = session && workspaceStreamHost(homeSavedConnections, session);
    if ((host)) { rememberPlayingStream(host, target); }
    thumbnailCaptureCleanupRef.current?.();
    thumbnailCaptureCleanupRef.current = triggerWorkspaceTabThumbnailCapture(activePage.id);
  }, [activePage.id, runtimeRefs.sessionsRef, homeSavedConnections]);

  useEffect(() => (pageState.kind !== 'terminal' && pageState.kind !== 'stream') ? undefined : (startWorkspaceTabThumbnailAutoRefresh(activePage.id)), [activePage.id, pageState.kind]);

  useEffect(() => {
    publishHarmonyContinuationSnapshot(buildHarmonyContinuationSnapshot({
      route: pageState.kind,
      workspaceId: activePage.id,
      workspace: activePage.layout,
      sourceDevice: readHarmonyDeviceProfile() }));
  }, [pageState.kind, activePage.id, activePage.layout]);

  const applyPendingHarmonyContinuation = useCallback(() => {
    const snapshot = consumeHarmonyContinuationSnapshot();
    if ((!snapshot)) return;
    const adapted = adaptHarmonyContinuationSnapshotForTarget(snapshot, readHarmonyDeviceProfile());
    workspaceBook.restoreWorkspace(adapted.workspaceId, adapted.workspace);
    const routeAction = decideHarmonyContinuationRouteAction(adapted.route);
    const routeHandlers: Record<typeof routeAction, () => void> = {
      'open-terminal': () => {
        setExitedWorkspace(false);
        ensureTerminalPageVisible();
      },
      'open-settings': () => {
        setExitedWorkspace(true);
        handleOpenSettingsPage();
      },
      'open-connections': () => {
        setExitedWorkspace(true);
        handleOpenConnectionsPage();
      } };
    routeHandlers[routeAction]();
  }, [ensureTerminalPageVisible, handleOpenConnectionsPage, handleOpenSettingsPage, workspaceBook.restoreWorkspace]);

  useEffect(() => {
    applyPendingHarmonyContinuation();
    let cancelDeferred: (() => void) | null = null;
    const unsubResume = subscribeNativeForegroundResume(() => {
      cancelDeferred?.();
      cancelDeferred = scheduleDeferredHarmonyContinuation(() => {
        cancelDeferred = null;
        applyPendingHarmonyContinuation();
      });
    });
    const unsubContinuation = subscribeHarmonyContinuation(applyPendingHarmonyContinuation);
    return () => {
      cancelDeferred?.();
      unsubResume();
      unsubContinuation();
    };
  }, [applyPendingHarmonyContinuation]);

  const appTheme = useAppThemeCssVars(bridgeSettings.terminalShellSkin);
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
      const tab = resolvePanelActiveTab(pane, { fallbackToFirst: false });
      const content = tab?.content;
      const session = tab?.sessionId ? terminalSessions.find((item) => item.id === tab.sessionId) ?? null : null;
      const title = content && content.kind !== 'tui'
        ? formatCompactWorkspaceTabLabel(content, content.ownerName || content.title || page.title)
        : (session?.customName || session?.sessionName || session?.connectionName || page.title);
      const sourceAspect = content && content.kind !== 'tui'
        ? (content.kind === 'host-browser' ? 1.25 : 16 / 10)
        : 1.33;
      const hostId = content && content.kind !== 'tui'
        ? resolveCanonicalMachineGroupKey(content.connectionRef, homeSavedConnections)
        : session?.daemonHostId?.trim()
          ? `daemon:${session.daemonHostId.trim()}`
          : session?.hostId?.trim()
            ? resolveCanonicalMachineGroupKey(session.hostId, homeSavedConnections)
            : content?.connectionRef
              ? resolveCanonicalMachineGroupKey(content.connectionRef, homeSavedConnections)
              : session?.bridgeHost?.trim() && session.bridgePort
                ? `endpoint:${session.bridgeHost.trim()}:${session.bridgePort}`
                : undefined;
      return (!content && !session) ? [] : [{
        key: `${page.id}::${pane.id}`,
        workspaceId: page.id,
        paneId: pane.id,
        hostId,
        title,
        content: content ?? null,
        session,
        sourceAspect }];
    }));
  }, [activePage.id, book.pages, homeSavedConnections, terminalSessions]);

  const activeFloatingCandidate = useMemo(
    () => (floatingEntity.mode !== 'closed' && (floatingEntity.targetKey || floatingEntity.targetIdentity))
      ? matchFloatingCandidate(allFloatingCandidates, floatingEntity.targetKey, floatingEntity.targetIdentity)
      : null,
    [allFloatingCandidates, floatingEntity.mode, floatingEntity.targetIdentity, floatingEntity.targetKey],
  );

  useEffect(() => {
        if ((floatingEntity.mode !== 'closed' && activeFloatingCandidate)) {
    const nextIdentity = extractFloatingTargetIdentity(activeFloatingCandidate);
    const needsReanchor = floatingEntity.targetKey !== activeFloatingCandidate.key
      || !floatingEntity.targetIdentity
      || (!floatingEntity.targetIdentity.hostId && Boolean(nextIdentity.hostId))
      || (!floatingEntity.targetIdentity.targetId && Boolean(nextIdentity.targetId))
      || (!floatingEntity.targetIdentity.ownerName && Boolean(nextIdentity.ownerName));
        if ((needsReanchor)) setFloatingEntity((prev) => ({
      ...prev,
      targetKey: activeFloatingCandidate.key,
      targetIdentity: nextIdentity }));
    }
  }, [activeFloatingCandidate, floatingEntity.mode, floatingEntity.targetIdentity, floatingEntity.targetKey]);

  const waitingForInitialFloatingSessions = floatingEntity.targetIdentity?.kind === 'tui' && terminalSessions.length === 0;
  useEffect(() => {
        if ((floatingEntity.mode !== 'closed'
      && (floatingEntity.targetKey || floatingEntity.targetIdentity)
      && !activeFloatingCandidate
      && allFloatingCandidates.length > 0
      && !waitingForInitialFloatingSessions)) setFloatingEntity(CLOSED_BUSINESS_FLOATING_STATE);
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
        if ((floatingEntity.mode !== 'closed'
      && activeFloatingCandidate
      && activePage.id === activeFloatingCandidate.workspaceId
      && activePage.layout.activePaneId === activeFloatingCandidate.paneId)) switchBackgroundAwayFromDetachedPane(activeFloatingCandidate.workspaceId, activeFloatingCandidate.paneId);
  }, [activeFloatingCandidate, activePage.id, activePage.layout.activePaneId, floatingEntity.mode, switchBackgroundAwayFromDetachedPane]);

  const dispatchFloatingEvent = useCallback((event: Exclude<BusinessFloatingEvent, 'detach' | 'detach-orb' | 'switch-source'>) => {
    const prevTargetKey = floatingEntity.targetKey;
    const prevIdentity = floatingEntity.targetIdentity;
    const next = reduceBusinessFloatingWindowMode(floatingEntity, event);
    setFloatingEntity({
      mode: next.mode,
      lastOpenMode: next.lastOpenMode,
      targetKey: next.clearTarget ? null : prevTargetKey,
      targetIdentity: next.clearTarget ? null : prevIdentity });
    setFloatingInputFocused((prev) => reduceFloatingInputFocus(
      prev,
      event === 'expand'
        ? 'expand'
        : event === 'minimize-orb'
          ? 'minimize-orb'
          : event === 'close'
            ? 'close'
            : 'open-floating',
      next.mode,
    ));
        if ((next.clearTarget && prevTargetKey)) {
    const [wsId, paneId] = prevTargetKey.split('::');
    const page = wsId ? book.pages.find((item) => item.id === wsId) : null;
        if ((wsId && paneId && page && page.layout.panes.some((pane) => pane.id === paneId))) workspaceBook.setLayout(wsId, { ...page.layout, activePaneId: paneId });
    }
  }, [book.pages, floatingEntity, workspaceBook]);

  const pendingFloatAfterCommitRef = useRef<{ workspaceId: string; connectionRef: string; targetRef: string } | null>(null);
  const detachPaneToFloating = useCallback((workspaceId: string, paneId: string) => {
    const targetKey = `${workspaceId}::${paneId}`;
    const candidate = allFloatingCandidates.find((item) => item.key === targetKey) ?? null;
        if ((!candidate)) return undefined;
    {
      const next = reduceBusinessFloatingWindowMode({ mode: 'closed', lastOpenMode: 'window' }, 'detach');
      setFloatingEntity({
        mode: next.mode,
        lastOpenMode: next.lastOpenMode,
        targetKey,
        targetIdentity: extractFloatingTargetIdentity(candidate) });
      setFloatingInputFocused((prev) => reduceFloatingInputFocus(prev, 'open-floating', next.mode));
      switchBackgroundAwayFromDetachedPane(workspaceId, paneId);
    }
  }, [allFloatingCandidates, switchBackgroundAwayFromDetachedPane]);

  useEffect(() => {
    const pending = pendingFloatAfterCommitRef.current;
    if (!pending) return;
    const matched = allFloatingCandidates.find(
      (item) =>
        item.workspaceId === pending.workspaceId
        && item.content
        && item.content.kind !== 'tui'
        && item.content.connectionRef === pending.connectionRef
        && item.content.targetRef === pending.targetRef,
    );
    if (!matched) return;
    pendingFloatAfterCommitRef.current = null;
    detachPaneToFloating(matched.workspaceId, matched.paneId);
  }, [allFloatingCandidates, detachPaneToFloating]);

  const handleToggleTopBarFloating = useCallback(() => floatingEntity.mode === 'closed'
      ? detachPaneToFloating(activePage.id, activePage.layout.activePaneId)
      : floatingEntity.mode === 'orb'
        ? dispatchFloatingEvent('tap-orb')
        : dispatchFloatingEvent('close'), [activePage.id, activePage.layout.activePaneId, detachPaneToFloating, dispatchFloatingEvent, floatingEntity.mode]);

  const [floatingResolutionScale, setFloatingResolutionScale] = useState<RemoteWindowResolutionScale>(() => readRemoteWindowResolutionScale());
  useEffect(() => remoteWindowResolutionScaleSignalChannel.subscribe(setFloatingResolutionScale), []);
  const handleSelectFloatingResolutionScale = useCallback((scale: RemoteWindowResolutionScale) => {
    setFloatingResolutionScale(scale);
    writeRemoteWindowResolutionScale(scale);
  }, []);
  const activeFloatingVirtualDisplayDims = useMemo(() => {
    const content = activeFloatingCandidate?.content;
    if (!content || content.kind === 'tui') return null;
    const match = /display:virtual:(\d+)x(\d+)/.exec(content.targetRef);
    return match ? { width: Number(match[1]), height: Number(match[2]) } : null;
  }, [activeFloatingCandidate]);
  const activeFloatingVirtualDisplaySizeMode = useMemo<'manual' | 'adaptive' | null>(() => {
    const content = activeFloatingCandidate?.content;
    if (!content || content.kind === 'tui' || !/display:virtual:\d+x\d+/.test(content.targetRef)) return null;
    return content.virtualDisplaySizeMode === 'manual' ? 'manual' : 'adaptive';
  }, [activeFloatingCandidate]);
  const [floatingScreenshotBusy, setFloatingScreenshotBusy] = useState(false);
  const [floatingToast, setFloatingToast] = useState<{ readonly tone: 'success' | 'error'; readonly message: string } | null>(null);
  const showFloatingToast = useCallback((tone: 'success' | 'error', message: string) => {
    setFloatingToast({ tone, message });
  }, []);
  const clearFloatingToast = useCallback(() => {
    setFloatingToast(null);
  }, []);
  const handleApplyFloatingVirtualDisplayResolution = useCallback((width: number, height: number) => {
    if (!activeFloatingCandidate) return;
    const targetPage = book.pages.find((page) => page.id === activeFloatingCandidate.workspaceId);
    const targetPane = targetPage?.layout.panes.find((pane) => pane.id === activeFloatingCandidate.paneId);
    const activeTab = targetPane?.tabs.find((tab) => tab.id === targetPane.activeTabId);
    const content = activeTab?.content;
    if (!targetPage || !targetPane || !activeTab || !content || content.kind === 'tui' || !content.connectionRef) return;
    writeSavedVirtualDisplayDimensions(width, height);
    const nextTargetRef = `app-window:0:display:virtual:${width}x${height}`;
    const nextTitle = `${VIRTUAL_DISPLAY_TARGET_TITLE} ${width}×${height}`;
    const nextContent: WorkspaceContent = {
      kind: 'stream',
      connectionRef: content.connectionRef,
      targetRef: nextTargetRef,
      appBundleId: VIRTUAL_DISPLAY_TARGET_BUNDLE_ID,
      ownerName: VIRTUAL_DISPLAY_TARGET_TITLE,
      title: nextTitle,
      streamIsolation: 'solo',
      virtualDisplaySizeMode: 'manual',
      explicitVirtualSize: true,
      ...(content.adaptedAppRef ? { adaptedAppRef: content.adaptedAppRef } : {}),
      ...(content.adaptedAppBundleId ? { adaptedAppBundleId: content.adaptedAppBundleId } : {}),
      ...(content.adaptedAppOwnerName ? { adaptedAppOwnerName: content.adaptedAppOwnerName } : {}),
      ...(content.adaptedAppTitle ? { adaptedAppTitle: content.adaptedAppTitle } : {}),
    };
    const nextLayout: AndroidWorkspaceState = {
      ...targetPage.layout,
      panes: targetPage.layout.panes.map((pane) => (
        pane.id !== targetPane.id
          ? pane
          : {
              ...pane,
              tabs: pane.tabs.map((tab) => (tab.id === activeTab.id ? { ...tab, content: nextContent } : tab)),
            }
      )),
    };
    workspaceBook.setLayout(targetPage.id, nextLayout);
    setFloatingMeasuredAspect(null);
    const canonicalHostId = resolveCanonicalMachineGroupKey(content.connectionRef, homeSavedConnections);
    setFloatingEntity((prev) => ({
      ...prev,
      targetIdentity: {
        kind: 'stream',
        hostId: canonicalHostId,
        targetId: nextTargetRef,
        ownerName: VIRTUAL_DISPLAY_TARGET_TITLE,
        title: nextTitle,
      },
    }));
    showFloatingToast('success', `已切换触控扩展屏：${width}×${height}`);
  }, [activeFloatingCandidate, book.pages, homeSavedConnections, showFloatingToast, workspaceBook]);
  const handleResetFloatingVirtualDisplayAdaptive = useCallback(() => {
    if (!activeFloatingCandidate) return;
    const targetPage = book.pages.find((page) => page.id === activeFloatingCandidate.workspaceId);
    const targetPane = targetPage?.layout.panes.find((pane) => pane.id === activeFloatingCandidate.paneId);
    const activeTab = targetPane?.tabs.find((tab) => tab.id === targetPane.activeTabId);
    const content = activeTab?.content;
    if (!targetPage || !targetPane || !activeTab || !content || content.kind === 'tui' || !content.connectionRef) return;
    const nextContent: WorkspaceContent = {
      ...content,
      virtualDisplaySizeMode: 'adaptive',
      explicitVirtualSize: undefined,
    };
    const nextLayout: AndroidWorkspaceState = {
      ...targetPage.layout,
      panes: targetPage.layout.panes.map((pane) => (
        pane.id !== targetPane.id
          ? pane
          : {
              ...pane,
              tabs: pane.tabs.map((tab) => (tab.id === activeTab.id ? { ...tab, content: nextContent } : tab)),
            }
      )),
    };
    workspaceBook.setLayout(targetPage.id, nextLayout);
    setFloatingMeasuredAspect(null);
    showFloatingToast('success', '已恢复触控扩展屏自适应');
  }, [activeFloatingCandidate, book.pages, showFloatingToast, workspaceBook]);
  const handleScreenshotFloating = useCallback(() => {
    if (!activeFloatingCandidate || floatingScreenshotBusy) return;
    setFloatingScreenshotBusy(true);
    const content = activeFloatingCandidate.content;
    const isStream = Boolean(content && content.kind !== 'tui');
    const hubHost = isStream && content && content.kind !== 'tui'
      ? (resolveWorkspaceHostByConnectionRef(homeSavedConnections, content.connectionRef) ?? homeSavedConnections[0] ?? null)
      : activeFloatingCandidate.session
        ? (homeSavedConnections.find((host) => sessionSemanticOwnersMatch(host, activeFloatingCandidate.session!)) ?? homeSavedConnections[0] ?? null)
        : (homeSavedConnections[0] ?? null);
    const paneElement = typeof document !== 'undefined'
      ? (document.querySelector('[data-testid="floating-live-mirror"]') as HTMLElement | null)
      : null;
    void capturePanelScreenshotToGlobalClipboard({
      panelKind: isStream ? 'stream' : 'tui',
      paneKey: activeFloatingCandidate.key,
      paneElement,
      hubHost,
      sourceDevice: 'Android',
    }).then((result) => {
      showFloatingToast(result.ok ? 'success' : 'error', result.toastMessage);
    }).catch(() => {
      showFloatingToast('error', '浮窗截屏失败');
    }).finally(() => {
      setFloatingScreenshotBusy(false);
    });
  }, [activeFloatingCandidate, floatingScreenshotBusy, homeSavedConnections, showFloatingToast]);
  const handleUploadScreenshotFileToHub = useCallback(async (file: File): Promise<{ ok: boolean; message: string }> => {
    try {
      const sourceDevice = typeof navigator !== 'undefined' && /OpenHarmony|HarmonyOS/i.test(navigator.userAgent)
        ? 'HarmonyOS'
        : (isAndroidShareIntentSupported() ? 'Android' : 'Web');
      await uploadItemsToFileHubTarget({
        transport: fileHubTransport,
        hosts: homeSavedConnections,
        items: [{
          id: `shot-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          kind: 'image',
          label: file.name,
          file,
          mimeType: file.type || 'image/png',
          size: file.size,
        }],
        targetId: 'all',
        sourceDevice,
      });
      return { ok: true, message: `已传到中转站：${file.name}` };
    } catch (error) {
      return { ok: false, message: `传到中转站失败：${error instanceof Error ? error.message : String(error)}` };
    }
  }, [fileHubTransport, homeSavedConnections]);
  const handleScreenshotFloatingToHub = useCallback(() => {
    if (!activeFloatingCandidate || floatingScreenshotBusy) return;
    setFloatingScreenshotBusy(true);
    const content = activeFloatingCandidate.content;
    const isStream = Boolean(content && content.kind !== 'tui');
    const hubHost = isStream && content && content.kind !== 'tui'
      ? (resolveWorkspaceHostByConnectionRef(homeSavedConnections, content.connectionRef) ?? homeSavedConnections[0] ?? null)
      : activeFloatingCandidate.session
        ? (homeSavedConnections.find((host) => sessionSemanticOwnersMatch(host, activeFloatingCandidate.session!)) ?? homeSavedConnections[0] ?? null)
        : (homeSavedConnections[0] ?? null);
    const paneElement = typeof document !== 'undefined'
      ? (document.querySelector('[data-testid="floating-live-mirror"]') as HTMLElement | null)
      : null;
    void capturePanelScreenshotToGlobalClipboard({
      panelKind: isStream ? 'stream' : 'tui',
      paneKey: activeFloatingCandidate.key,
      paneElement,
      hubHost,
      sourceDevice: 'Android',
    }).then(async (result) => {
      if (!result.ok || !result.imagePngBase64) {
        showFloatingToast('error', result.toastMessage);
        return;
      }
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      const file = clipboardImageBase64ToFile(result.imagePngBase64, `zterm-shot-${stamp}.png`);
      const uploaded = await handleUploadScreenshotFileToHub(file);
      showFloatingToast(uploaded.ok ? 'success' : 'error', uploaded.message);
    }).catch(() => {
      showFloatingToast('error', '浮窗截屏传到中转站失败');
    }).finally(() => {
      setFloatingScreenshotBusy(false);
    });
  }, [activeFloatingCandidate, floatingScreenshotBusy, handleUploadScreenshotFileToHub, homeSavedConnections, showFloatingToast]);
  const handleOpenFileHubForPane = useCallback((paneId: string) => {
    setFileHubContextPaneKey(`${activePage.id}::${paneId}`);
    setFileHubOpen(true);
  }, [activePage.id]);
  const handleOpenFileHubFromFloating = useCallback(() => {
    setFileHubContextPaneKey(activeFloatingCandidate?.key ?? null);
    setFileHubOpen(true);
  }, [activeFloatingCandidate]);
  const handleOpenFloatingTargetPicker = useCallback(() => {
    if (!activeFloatingCandidate) return;
    const targetPage = book.pages.find((page) => page.id === activeFloatingCandidate.workspaceId) ?? activePage;
    if (targetPage.id !== activePage.id) {
      selectWorkspace(targetPage.id);
    }
    workspacePickerOriginRef.current = {
      workspaceId: targetPage.id,
      paneId: activeFloatingCandidate.paneId,
      autoApplySingle: true,
      keepFloating: true,
    };
    edit('choose', { page: targetPage, pane: activeFloatingCandidate.paneId });
    ensureWorkspacePageVisible(targetPage.layout);
  }, [activeFloatingCandidate, activePage, book.pages, edit, ensureWorkspacePageVisible, selectWorkspace]);
  const handleSwitchFloatingSource = useCallback((nextKey: string) => {
    const nextCandidate = allFloatingCandidates.find((item) => item.key === nextKey);
        if ((!nextCandidate)) return undefined;
    setFloatingEntity((prev) => {
      const next = reduceBusinessFloatingWindowMode(prev, 'switch-source');
      setFloatingInputFocused((focused) => reduceFloatingInputFocus(focused, 'switch-source', next.mode));
      return {
        mode: next.mode,
        lastOpenMode: next.lastOpenMode,
        targetKey: nextKey,
        targetIdentity: extractFloatingTargetIdentity(nextCandidate) };
    });
    switchBackgroundAwayFromDetachedPane(nextCandidate.workspaceId, nextCandidate.paneId);
  }, [allFloatingCandidates, switchBackgroundAwayFromDetachedPane]);

  const handleSendRemoteWindowStageControl = useCallback((
    sessionId: string,
    type:
      | 'remote-window-stage-relayout-request'
      | 'remote-window-stage-font-scale-request'
      | 'remote-window-atlas-bandwidth-set'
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
      sourceAspect: getFloatingLiveSurface(item.key)?.getSourceAspect?.() ?? item.sourceAspect })),
    [allFloatingCandidates],
  );

  const handleFocusFloating = useCallback(() => {
    setFloatingInputFocused((prev) => reduceFloatingInputFocus(prev, 'interact-floating', floatingEntityRef.current.mode));
  }, []);
  const handleFocusWorkspace = useCallback(() => {
    setFloatingInputFocused((prev) => reduceFloatingInputFocus(prev, 'interact-workspace', floatingEntityRef.current.mode));
  }, []);
  const workspaceActive = pageState.kind === 'terminal' || pageState.kind === 'stream' || (workspacePickerOpen && pageState.kind !== 'settings');
  const floatingInputActive = (floatingEntity.mode === 'window' || floatingEntity.mode === 'expanded')
    && Boolean(activeFloatingCandidate)
    && pageState.kind !== 'settings';

  const detachedCrossTabStreamActive = floatingEntity.mode !== 'closed'
    && Boolean(activeFloatingCandidate)
    && (!workspaceActive || activeFloatingCandidate!.workspaceId !== activePage.id)
    && Boolean(activeFloatingCandidate!.content && activeFloatingCandidate!.content.kind !== 'tui')
    && pageState.kind !== 'settings';

  const handleFloatingRequestKeyboard = useCallback((owner?: 'composer') => {
    if (owner === 'composer') return;
    const bridge = (window as Window & { ZTermHarmonyKeyboard?: { showRemoteIme?: () => void; show?: () => void } }).ZTermHarmonyKeyboard;
    if (typeof bridge?.showRemoteIme === 'function') {
      bridge.showRemoteIme();
      return;
    }
    if (Capacitor.isNativePlatform()) {
      void ImeAnchor.show().catch(() => undefined);
      return;
    }
    void Keyboard.show().catch(() => undefined);
  }, []);

  const floatingStreamContent = useMemo(() => (!activeFloatingCandidate || floatingEntity.mode === 'closed')
      ? null
      : (activeFloatingCandidate.content && activeFloatingCandidate.content.kind !== 'tui')
        ? (
          <FloatingLiveStreamMirror
            paneKey={activeFloatingCandidate.key}
            mode={floatingEntity.mode}
            title={activeFloatingCandidate.title}
            onActiveWorkspace={workspaceActive && activeFloatingCandidate.workspaceId === activePage.id}
            connectingLiveHost={detachedCrossTabStreamActive}
            onJumpToWorkspace={() => {
              const targetWorkspaceId = activeFloatingCandidate.workspaceId;
              dispatchFloatingEvent('close');
              selectWorkspace(targetWorkspaceId);
            }}
            onRetryFloating={detachedCrossTabStreamActive ? () => setDetachedFloatingRetryNonce((n) => n + 1) : undefined}
            onCloseFloating={() => dispatchFloatingEvent('close')}
            onMeasuredAspect={setFloatingMeasuredAspect}
            onFocusFloating={handleFocusFloating}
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
        ), [
    activeFloatingCandidate,
    activePage.id,
    detachedCrossTabStreamActive,
    dispatchFloatingEvent,
    floatingEntity.mode,
    handleFocusFloating,
    selectWorkspace,
    sendRemoteWindowInput,
  ]);

  const activeFileHubTarget = useMemo<FileHubActiveTargetContext | null>(() => {
    const preferredKey = fileHubContextPaneKey
      ?? (floatingEntity.mode !== 'closed' && floatingEntity.mode !== 'orb' ? activeFloatingCandidate?.key ?? null : null)
      ?? `${activePage.id}::${activePage.layout.activePaneId}`;
    const candidate = allFloatingCandidates.find((item) => item.key === preferredKey)
      ?? activeFloatingCandidate
      ?? null;
    if (!candidate) return null;
    const content = candidate.content;
    const isStream = Boolean(content && content.kind !== 'tui');
    const targetHost = isStream && content && content.kind !== 'tui'
      ? (resolveWorkspaceHostByConnectionRef(homeSavedConnections, content.connectionRef) ?? null)
      : candidate.session
        ? (homeSavedConnections.find((host) => sessionSemanticOwnersMatch(host, candidate.session!)) ?? null)
        : null;
    return {
      label: targetHost ? `${candidate.title} · ${targetHost.name}` : candidate.title,
      targetHost,
      pastePathText: (path: string) => {
        if (!isStream && candidate.session) {
          sendFocusedTerminalInput(candidate.session.id, path);
          return { ok: true };
        }
        const surfaceCtx = getFloatingLiveSurface(candidate.key)?.getSessionContext() ?? null;
        if (!surfaceCtx) {
          return { ok: false, error: '当前远端窗口未连接就绪' };
        }
        const sent = sendRemoteWindowInput(surfaceCtx.sessionId, {
          streamId: surfaceCtx.streamId,
          targetId: surfaceCtx.targetId,
          event: { kind: 'key', phase: 'down', key: path, code: '', text: path },
        });
        return sent
          ? { ok: true }
          : { ok: false, error: '远端窗口输入发送失败' };
      },
    };
  }, [
    activeFloatingCandidate,
    activePage.id,
    activePage.layout.activePaneId,
    allFloatingCandidates,
    fileHubContextPaneKey,
    floatingEntity.mode,
    homeSavedConnections,
    sendFocusedTerminalInput,
    sendRemoteWindowInput,
    workspaceActive,
  ]);

  const workspaceBackHasOverlayToDismiss = Boolean(
    appDialog || fileHubOpen || clipboardHubOpen || floatingEntity.mode === 'expanded',
  );
  const currentSourceDeviceLabel = typeof navigator !== 'undefined' && /OpenHarmony|HarmonyOS/i.test(navigator.userAgent)
    ? 'HarmonyOS'
    : (isAndroidShareIntentSupported() ? 'Android' : 'Web');
  const hubRelayDeviceOptions = useMemo(
    () => relayDevices.map((d) => ({
      deviceId: d.deviceId,
      deviceName: d.deviceName,
      connected: Boolean(d.client?.connected || d.daemon?.connected),
    })),
    [relayDevices],
  );
  const hubTargetOptions = useMemo(
    () => buildHubTargetOptions(homeSavedConnections, hubRelayDeviceOptions),
    [homeSavedConnections, hubRelayDeviceOptions],
  );
  incomingShareHandlerRef.current = (payload: SharedIntentPayload) => {
    const items = sharedPayloadToDropItems(payload);
    if (items.length === 0) return;
    if (readQuickShareAutoHub()) {
      setQuickDropBusy(true);
      showQuickDropToast(`正在发 ${items.length} 项到中转站...`, 'info', 0);
      void dispatchQuickDropToTarget({
        transport: fileHubTransport,
        hosts: homeSavedConnections,
        targetOptions: hubTargetOptions,
        items,
        targetId: 'all',
        sourceDevice: currentSourceDeviceLabel,
        onProgress: (text) => showQuickDropToast(text, 'info', 0),
      }).then((res) => {
        showQuickDropToast(
          `已发 ${res.count} 项到中转站`,
          'success',
          5000,
          { label: '打开中转站', onAction: () => { setFileHubOpen(true); writeHubLastSeenMs(Date.now()); setHubUnreadCount(0); } },
        );
      }).catch((err: unknown) => {
        showQuickDropToast(`发送失败：${err instanceof Error ? err.message : String(err)}`, 'error', 6000);
      }).finally(() => {
        setQuickDropBusy(false);
      });
      return;
    }
    setPendingSuperHubDrop({
      items,
      forceHubOnly: true,
      showHubPicker: true,
      origin: 'os-share',
    });
  };
  useEffect(() => {
    if (fileHubOpen) {
      writeHubLastSeenMs(Date.now());
      setHubUnreadCount(0);
    }
  }, [fileHubOpen]);
  useEffect(() => {
    if (fileHubOpen || homeSavedConnections.length === 0) return undefined;
    return startFileHubArrivalPoll({
      transport: fileHubTransport,
      hosts: homeSavedConnections,
      getLastSeenMs: readHubLastSeenMs,
      subscribeForeground: subscribeNativeForegroundResume,
      onResult: (res) => {
        setHubUnreadCount(res.unreadCount);
        const direct = res.latestDirectItem;
        if (direct && res.storageHost && direct.itemId !== lastNotifiedDirectItemIdRef.current) {
          lastNotifiedDirectItemIdRef.current = direct.itemId;
          const host = res.storageHost;
          const root = res.hubRoot;
          showQuickDropToast(
            `收到 ${direct.sourceDevice} 发来的 ${direct.fileName}`,
            'info',
            8000,
            {
              label: '保存并打开',
              onAction: () => {
                showQuickDropToast(`正在接收 ${direct.fileName}...`, 'info', 0);
                void pullHubItemAndOpenOnDevice({
                  transport: fileHubTransport,
                  storageHost: host,
                  hubRoot: root,
                  item: direct,
                }).then((openRes) => {
                  showQuickDropToast(
                    openRes.ok ? `已保存并打开：${direct.fileName}` : `打开失败：${openRes.error || '未知错误'}`,
                    openRes.ok ? 'success' : 'error',
                  );
                }).catch((err: unknown) => {
                  showQuickDropToast(`接收失败：${err instanceof Error ? err.message : String(err)}`, 'error', 6000);
                });
              },
            },
          );
        }
      },
    });
  }, [fileHubOpen, fileHubTransport, homeSavedConnections, showQuickDropToast]);
  const handleDismissWorkspaceBackOverlay = useCallback(() => {
    if (appDialog) {
      setAppDialog(null);
      return;
    }
    if (fileHubOpen) {
      setFileHubOpen(false);
      return;
    }
    if (clipboardHubOpen) {
      setClipboardHubOpen(false);
      return;
    }
    if (floatingEntity.mode === 'expanded') {
      dispatchFloatingEvent('shrink-window');
    }
  }, [appDialog, clipboardHubOpen, dispatchFloatingEvent, fileHubOpen, floatingEntity.mode]);

  return (
    <div
      style={appRootStyle}
      onDragOver={(event) => {
        const hasFiles = Array.from(event.dataTransfer?.types ?? []).includes('Files');
        ((hasFiles) ? event.preventDefault() : undefined);
      }}
      onDrop={(event) => {
        const dropped = resolveHtml5DroppedFiles(event.dataTransfer);
        if (dropped.length > 0) {
          event.preventDefault();
          setPendingSuperHubDrop({
            items: dropped,
            forceHubOnly: false,
            showHubPicker: false });
        }
      }}
    >
      <div style={{ position: 'relative', width: '100%', height: '100%', overflow: 'hidden' }}>
        {pageState.kind === 'connections' && !workspacePickerOpen && (
          <main className="workspace-empty" data-testid="workspace-home">
            <h1>ZTerm</h1>
            <WorkspaceHomeCloudLayouts
              hosts={homeSavedConnections}
              relayBaseUrl={bridgeSettings.traversalRelay?.relayBaseUrl}
              relayAccessToken={bridgeSettings.traversalRelay?.accessToken}
              onApplyLayout={applySavedLayoutFromHome}
              onOpenSettings={handleOpenRelayLoginSettings}
            />
            {hasWorkspace && <button type="button" className="workspace-secondary" onClick={() => ensureWorkspacePageVisible()}>恢复上次布局</button>}
            <button
              type="button"
              data-testid="workspace-home-choose-host"
              className="workspace-primary"
              onClick={chooseHostFromHome}
            >
              选择主机 / 切换机器
            </button>
            <button type="button"
              onClick={() => { if ((hasWorkspace)) { addWorkspace(); } else { edit('edit'); ensureTerminalPageVisible(); } }}>＋ 新建标签</button>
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
                            <span className="workspace-home-tab-placeholder">
                              {card.subtitle === '空白标签' ? '待添加内容' : '暂无缩略图'}
                            </span>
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
            <button type="button" data-testid="workspace-home-file-hub" onClick={() => setFileHubOpen(true)}>文件中转站</button>
            {onOpenMonitor ? (
              <button type="button" data-testid="workspace-home-monitor" onClick={onOpenMonitor}>系统监控</button>
            ) : null}
            <button type="button" aria-label="设置和升级" ref={button => {
                            if ((button && focusHomeSettings.current)) {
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
            savedConnections={homeSavedConnections}
            relayDevices={relayDevices}
            currentVersionName={APP_VERSION}
            currentVersionCode={APP_VERSION_CODE}
            permissionPendingCount={permissionChecklist.summary.pendingCount}
            onOpenPermissionChecklist={permissionChecklist.open}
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
                terminalWidthMode: updateBridgeSettingsTerminalWidthMode(next, next.terminalWidthMode).terminalWidthMode }))}
            onRelaySettingsChange={(relaySettings) => {
              const wasSignedIn = Boolean(bridgeSettings.traversalRelay?.accessToken?.trim());
              const nowSignedIn = Boolean(relaySettings?.accessToken?.trim());
              persistBridgeSettings((current) => applyTraversalRelaySettings(current, relaySettings));
                            if ((!wasSignedIn && nowSignedIn)) handleSettingsBackToConnections();
            }}
            onUpdatePreferencesChange={setAppUpdatePreferences}
            onCheckForUpdate={(nextPreferences, manifestCandidates) => {
const persistenceResult = setAppUpdatePreferences(nextPreferences);
if ((!persistenceResult.ok)) {
  setAppDialog({
    tone: 'error',
    title: '设置保存失败',
    message: persistenceResult.error instanceof Error
      ? persistenceResult.error.message
      : String(persistenceResult.error) });
  return;
}
void checkForUpdates({
                manual: true,
                manifestUrlOverride: nextPreferences.manifestUrl,
                activeSessionRoute: appUpdateRouteRef.current,
                manifestCandidates });
}}
            onInstallUpdate={() => {
              void startBackgroundUpdate();
            }}
            onResetUpdateIgnorePolicy={resetIgnorePolicy}
            onExportConfig={() => {
              void exportConfig().then((result) => (result.ok) ? (() => {
                  setAppDialog({
                    tone: 'success',
                    title: '配置已导出',
                    message: result.uri || result.path });
                  return;
                })() : (() => {
setAppDialog({
                  tone: 'error',
                  title: '配置导出失败',
                  message: result.error });
})());
            }}
            onImportConfig={() => {
              void importConfig().then((result) => (result.ok) ? (() => {
                  setAppDialog({
                    tone: 'success',
                    title: '配置已导入',
                    message: result.path });
                  globalThis.location?.reload();
                  return;
                })() : (() => {
setAppDialog({
                  tone: 'error',
                  title: '配置导入失败',
                  message: result.error });
})());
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
                terminalThemeId: themeId }));
            }}
            onTerminalShellSkinChange={(skin) => {
              persistBridgeSettings((current) => ({
                ...current,
                terminalShellSkin: skin }));
            }}
            renderSettingsUpdate={renderSettingsUpdate}
            onBack={handleSettingsBackToConnections}
          />
        )}

        {(() => {
          const floatingVisible = floatingEntity.mode !== 'closed' && Boolean(activeFloatingCandidate) && pageState.kind !== 'settings';
          return (workspaceActive || floatingVisible) ? (
          <WorkspaceControlsProvider
            blocked={Boolean(editor)}
            shellOverlayBlocked={Boolean(shellOverlayBlocked)}
            floatingMode={floatingEntity.mode}
            floatingFocused={floatingInputFocused}
            onLayout={() => edit('edit')}
          >
          <WorkspaceControls onFloatingDockOcclusionChange={setFloatingDockOcclusionPx} />
          {workspaceActive && (
          <>
          <WorkspaceBackController
            editorOpen={Boolean(editor || pageState.kind === 'connection-properties')}
            hasOverlayToDismiss={workspaceBackHasOverlayToDismiss}
            onDismissOverlay={handleDismissWorkspaceBackOverlay}
            onExit={requestExitWorkspace}
            picking={workspacePickerOpen && pageState.kind !== 'connection-properties'}
            onEditorBack={pageState.kind === 'connection-properties' ? handleCancelHostForm : dismissWorkspacePicker} />
          {editor && <WorkspaceLayoutEditor layout={editor.layout} editingPaneId={editor.pane}
            editingMultiSelect={Boolean(workspacePickerOriginRef.current?.multiSelect)}
            editorMode={editor.mode ?? 'manage'}
            onChooseNewTabArrangement={handleChooseNewTabArrangement}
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
            hostRouteKind={id => {
              const host = resolveWorkspaceHostByConnectionRef(homeSavedConnections, id);
              const ctrl = (host && streamControlSessions.find((item) => sessionSemanticOwnersMatch(host, item)))
                || streamControlSessions.find((item) => item.id === id);
              return ctrl?.resolvedPath;
            }}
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
              workspacePickerCommitMode={editor.mode ?? 'manage'}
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
                if ((origin)) { workspacePickerOriginRef.current = { workspaceId: origin.workspaceId, paneId: origin.paneId }; }
              }}
              onOpenSavedConnection={(host, selection) => {
const origin = workspacePickerOriginRef.current;
if ((!origin)) return;
{
  const request = { ...origin, hostId: host.id };
  workspacePickerOriginRef.current = request;
  handleOpenSavedConnection(host, {
                    selection,
                    current: () => workspacePickerOriginRef.current === request,
                    opened: sessionId => (workspacePickerOriginRef.current !== request) ? undefined : (() => {
  edit('bind', { content: { kind: 'tui', sessionId, connectionRef: request.hostId }, autoApply: Boolean(request.autoApplySingle) });
  workspacePickerOriginRef.current = null;
  })() });
}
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
          {[
            ...book.pages
              .filter((p) => p.id === activePage.id || retainedWorkspaceIds.includes(p.id))
              .map((p) => ({ page: p, candidate: undefined as typeof editor extends { attempt?: infer A } ? A : never })),
            ...(editor?.attempt ? [{ page: activePage, candidate: editor.attempt }] : []),
          ].map(({ page: entryPage, candidate }) => {
          const isHiddenTab = !candidate && entryPage.id !== activePage.id;
          const entryKey = (candidate ? editor?.newTab ?? entryPage.id : entryPage.id)
            + '/'
            + (candidate?.id ?? (entryPage.id === activePage.id ? liveKey : (pageLiveKeys[entryPage.id] ?? 'initial')));
          return (
          <div key={entryKey}
            data-workspace-tab-hidden={isHiddenTab ? 'true' : undefined}
            style={candidate
              ? { position: 'absolute', inset: 0, opacity: 0.01, zIndex: 0, pointerEvents: 'none' }
              : isHiddenTab
                ? { position: 'absolute', inset: 0, opacity: 0.001, zIndex: -1, pointerEvents: 'none', contain: 'strict' }
                : { height: '100%' }}
            aria-hidden={Boolean(editor) || isHiddenTab} inert={Boolean(editor) || isHiddenTab}>
          <TerminalPage
            workspaceTabHidden={isHiddenTab}
            workspaceEditing={Boolean(editor)}
            workspaceCandidate={Boolean(candidate)}
            workspaceCandidateGroupIds={candidate ? candidate.candidateGroupIds : undefined}
            workspaceGroupRevisions={candidate || isHiddenTab ? undefined : groupRevisions}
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
            workspaceId={candidate ? editor?.newTab ?? entryPage.id : entryPage.id}
            workspaceLayout={candidate?.layout ?? entryPage.layout}
            workspaceTabs={workspaceTabs}
            onWorkspaceLayoutChange={isHiddenTab ? undefined : changeLayout}
            onWorkspaceSelect={selectWorkspace}
            onWorkspaceAdd={addWorkspace}
            onAddWorkspaceContent={openWorkspacePicker}
            floatingWindowActive={floatingEntity.mode !== 'closed'}
            floatingPaneId={activeFloatingCandidate && activeFloatingCandidate.workspaceId === entryPage.id ? activeFloatingCandidate.paneId : null}
            floatingInputActive={floatingInputActive && !isHiddenTab}
            onFocusWorkspace={handleFocusWorkspace}
            onToggleFloatingWindow={handleToggleTopBarFloating}
            onDetachPaneToFloating={(paneId) => detachPaneToFloating(entryPage.id, paneId)}
            onUploadScreenshotToFileHub={handleUploadScreenshotFileToHub}
            onOpenFileHubForPane={handleOpenFileHubForPane}
            pipBlocked={isHiddenTab || Boolean(editor || pickerMode || appDialog || permissionChecklist.isOpen || availableManifest || readyUpdatePromptVisible)}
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
            onStreamPlaying={isHiddenTab ? undefined : handleStreamPlaying}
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
            onLiveSessionIdsChange={isHiddenTab ? undefined : setLiveSessionIds}
            onActiveBodySubscriptionSuppressedChange={isHiddenTab ? undefined : setActiveBodySubscriptionSuppressed}
            inputResetEpochBySession={inputResetEpochBySession}
            followResetEpoch={followResetEpoch}
            onImagePaste={isHiddenTab ? undefined : sendImagePaste}
            onFileAttach={isHiddenTab ? undefined : sendFileAttach}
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
              const updatedAt = readStoredRemoteWindowShortcutUpdatedAt() || Date.now();
              const shortcutControlId = activeStreamSession?.id
                ?? streamControlSessions.find((s) => s.state === 'connected')?.id
                ?? terminalActiveSession?.id
                ?? null;
              if (shortcutControlId) {
                sendMessageRaw(shortcutControlId, {
                  type: 'remote-window-shortcuts-sync-request',
                  payload: {
                    requestId: `android-shortcuts-sync-${Date.now()}`,
                    items: nextActions,
                    updatedAt } });
              }
              const relayBaseUrl = bridgeSettings.traversalRelay?.relayBaseUrl?.trim() || '';
              const accessToken = bridgeSettings.traversalRelay?.accessToken?.trim() || '';
              if (relayBaseUrl && accessToken) {
                void pushAccountRemoteWindowShortcuts({
                  relayBaseUrl,
                  accessToken,
                  items: nextActions,
                  updatedAt,
                  updatedByDeviceId: bridgeSettings.traversalRelay?.deviceId,
                }).catch(() => {});
              }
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
          </div>
          );
          })}
          </>
          )}
        {detachedCrossTabStreamActive && activeFloatingCandidate?.content && activeFloatingCandidate.content.kind !== 'tui' ? (
          <DetachedFloatingStreamHost
            key={`${activeFloatingCandidate.key}::${detachedFloatingRetryNonce}`}
            paneKey={activeFloatingCandidate.key}
            content={activeFloatingCandidate.content}
            floatingInputOwner={floatingInputActive}
            bottomInsetPx={floatingKeyboardLiftPx}
            bottomChromeInsetPx={0}
            keyboardOcclusionPx={floatingKeyboardOcclusionPx}
            onRequestKeyboard={handleFloatingRequestKeyboard}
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
            onImagePaste={sendImagePaste}
            onFileAttach={sendFileAttach}
            renderStreamQuickBar={renderQuickBar ? (streamQuickBarProps) => renderQuickBar({
              ...streamQuickBarProps,
              remoteWindowMode: true,
              shortcutsOnly: true,
              quickActions,
              onQuickActionsChange: setQuickActions,
              shortcutActions,
              onShortcutActionsChange: setShortcutActions,
              remoteWindowShortcutActions,
              onRemoteWindowShortcutActionsChange: setRemoteWindowShortcutActions,
              shortcutSmartSort: bridgeSettings.shortcutSmartSort,
              shortcutFrequencyMap,
              onShortcutUse: handleShortcutUse,
              onMeasuredHeightChange: () => {},
              onSendSequence: (sequence) => {
                const ctx = getFloatingLiveSurface(activeFloatingCandidate.key)?.getSessionContext();
                if (!ctx || !sequence) return;
                const { text, hasTrailingEnter } = parseRemoteWindowQuickPhraseSequence(sequence);
                if (text) {
                  dispatchRemoteWindowStandaloneText({
                    activeSessionId: ctx.sessionId,
                    streamId: ctx.streamId,
                    targetId: ctx.targetId,
                    text,
                    sendInput: sendRemoteWindowInput,
                  });
                }
                if (hasTrailingEnter) {
                  dispatchRemoteWindowStandaloneEnter({
                    activeSessionId: ctx.sessionId,
                    streamId: ctx.streamId,
                    targetId: ctx.targetId,
                    sendInput: sendRemoteWindowInput,
                  });
                }
              },
              onSendRemoteKeyboardInput: (keyInput) => {
                const ctx = getFloatingLiveSurface(activeFloatingCandidate.key)?.getSessionContext();
                if (!ctx) return;
                sendRemoteWindowInput(ctx.sessionId, {
                  streamId: ctx.streamId,
                  targetId: ctx.targetId,
                  event: { kind: 'key', phase: 'down', key: keyInput.key, code: keyInput.code, ctrlKey: keyInput.ctrlKey, shiftKey: keyInput.shiftKey, altKey: keyInput.altKey, metaKey: keyInput.metaKey },
                });
                sendRemoteWindowInput(ctx.sessionId, {
                  streamId: ctx.streamId,
                  targetId: ctx.targetId,
                  event: { kind: 'key', phase: 'up', key: keyInput.key, code: keyInput.code, ctrlKey: keyInput.ctrlKey, shiftKey: keyInput.shiftKey, altKey: keyInput.altKey, metaKey: keyInput.metaKey },
                });
              },
              onRemoteClipboard: async (direction) => {
                const ctx = getFloatingLiveSurface(activeFloatingCandidate.key)?.getSessionContext();
                if (!ctx) return;
                const text = await requestRemoteClipboardText(ctx.sessionId);
                if (direction === 'paste' && text) {
                  dispatchRemoteWindowStandaloneText({
                    activeSessionId: ctx.sessionId,
                    streamId: ctx.streamId,
                    targetId: ctx.targetId,
                    text,
                    sendInput: sendRemoteWindowInput,
                  });
                }
              },
              onSessionDraftSend: () => {},
              sessionDraft: '',
              onSessionDraftChange: () => {},
            }) : undefined}
          />
        ) : null}
        {floatingVisible && activeFloatingCandidate ? (
          <div style={shellOverlayBlocked ? { display: 'none' } : undefined}>
            <WorkspaceFloatingWindowOverlay
              entries={floatingOverlayEntries}
              activeKey={activeFloatingCandidate.key}
              mode={floatingEntity.mode}
              viewportWidth={floatingViewport.width}
              viewportHeight={floatingViewport.height}
              stableViewportHeight={stableFloatingViewportHeightRef.current}
              keyboardInsetPx={floatingKeyboardLiftPx}
              bottomDockOcclusionPx={floatingDockOcclusionPx}
              measuredAspect={floatingMeasuredAspect}
              onSelectSource={handleSwitchFloatingSource}
              onOpenTargetPicker={handleOpenFloatingTargetPicker}
              resolutionScale={floatingResolutionScale}
              onSelectResolutionScale={handleSelectFloatingResolutionScale}
              activeVirtualDisplayDims={activeFloatingVirtualDisplayDims}
              virtualDisplaySizeMode={activeFloatingVirtualDisplaySizeMode}
              onApplyVirtualDisplayResolution={activeFloatingCandidate.content && activeFloatingCandidate.content.kind !== 'tui' ? handleApplyFloatingVirtualDisplayResolution : undefined}
              onResetVirtualDisplayAdaptive={activeFloatingVirtualDisplayDims ? handleResetFloatingVirtualDisplayAdaptive : undefined}
              onScreenshotFloating={handleScreenshotFloating}
              onScreenshotToFileHub={handleScreenshotFloatingToHub}
              onOpenFileHubFromFloating={handleOpenFileHubFromFloating}
              screenshotBusy={floatingScreenshotBusy}
              floatingToast={floatingToast}
              onDismissFloatingToast={clearFloatingToast}
              onRefreshFloating={() => setDetachedFloatingRetryNonce((n) => n + 1)}
              onDispatchEvent={dispatchFloatingEvent}
              streamContent={floatingStreamContent}
            />
          </div>
        ) : null}
          </WorkspaceControlsProvider>
          ) : null;
        })()}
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
          daemonHostId: tab.daemonHostId }))}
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
      <QuickDropToast toast={quickDropToast} onDismiss={dismissQuickDropToast} />
      {pendingSuperHubDrop ? (
        <QuickDropChoiceModal
          state={pendingSuperHubDrop}
          activeRemoteSessionId={(activeStreamSession ?? terminalActiveSession)?.id ?? null}
          hosts={homeSavedConnections}
          targetOptions={hubTargetOptions}
          lastTargetId={quickDropLastTarget}
          busy={quickDropBusy}
          sourceDevice={currentSourceDeviceLabel}
          transport={fileHubTransport}
          onUpdateState={setPendingSuperHubDrop}
          onUpdateLastTarget={setQuickDropLastTarget}
          onSetBusy={setQuickDropBusy}
          onShowToast={showQuickDropToast}
          onSendTerminalText={sendFocusedTerminalInput}
        />
      ) : null}
      {!workspacePickerOpen && !fileHubOpen && !clipboardHubOpen && !shellOverlayBlocked && (
        <HubFloatingOrb
          badgeCount={hubUnreadCount}
          onOpenHub={() => {
            writeHubLastSeenMs(Date.now());
            setHubUnreadCount(0);
            setFileHubOpen(true);
          }}
          onDropFiles={(files) => {
            const dropped: ResolvedSuperHubDropItem[] = files.map((file, idx) => ({
              id: `orb-drop-${Date.now()}-${idx}`,
              kind: file.type.startsWith('image/') ? 'image' : 'file',
              label: file.name,
              file,
              mimeType: file.type || 'application/octet-stream',
              size: file.size }));
            setPendingSuperHubDrop({
              items: dropped,
              forceHubOnly: true,
              showHubPicker: true,
              origin: 'orb-drop' });
          }}
        />
      )}
      <FileHubDrawer
        open={fileHubOpen}
        hosts={homeSavedConnections}
        relayDevices={hubRelayDeviceOptions}
        transport={fileHubTransport}
        activeTarget={activeFileHubTarget}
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
        onClose={() => {
          setFileHubOpen(false);
          setFileHubContextPaneKey(null);
        }}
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
                    if ((terminalActiveSession)) sendFocusedTerminalInput(terminalActiveSession.id, text);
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
if ((!pluginHostRef.current
    || pluginHostRef.current.isDisposed()
    || !controlCenterRef.current)) {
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
                      payload },
                    'arc.control_policy': { allowControl: true } } });
  if ((!result.ok)) return ({ ok: false, error: result.error }); return (async () => ({ ok: true }))();
  } }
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
if ((pluginRuntimeOwnersRef.current > 0
        || pluginDisposeQueuedRef.current
        || !controlCenter
        || !pluginHost)) return;
pluginDisposeQueuedRef.current = true;
queueMicrotask(() => {
pluginDisposeQueuedRef.current = false;
if ((pluginRuntimeOwnersRef.current > 0)) return;
void controlCenter.execute({
          command: createControlCommand(
            'plugin-host.dispose',
            'app-unmount-1',
            'app-unmount',
            { reason: 'app-unmount' },
          ),
          subject: 'app-shell',
          capabilities: ['plugin-host:dispose'],
          idempotencyKey: 'plugin-host.dispose:app-unmount' }).then((result) => {
                    if ((!result.ok)) console.error('[zterm:control-center] plugin-host dispose failed', result.error);
        }).catch((error) => {
          console.error('[zterm:control-center] plugin-host dispose failed', error);
        });
});
};
  }, [controlCenter, pluginHost]);
useEffect(() => (pluginStartRequestedRef.current) ? undefined : (() => {
pluginStartRequestedRef.current = true;
const startPlugins = () => {
      void pluginHost.startAll().then(() => {
        setPluginRuntimeReady(true);
      }).catch((error: unknown) => {
        setPluginRuntimeError(error instanceof Error ? error : new Error(String(error)));
      });
    };
if ((!isDagpipeNativeCapable())) {
  startPlugins();
  return;
}
void runDagpipePhase6Composition({
      execution_id: 'app-composition-gate',
      attempt_id: '1',
      inputs: {
        'arc.composition_request': {
          runtimeId: 'app-shell',
          ports: ['plugin-host', 'control-center'] },
        'arc.plugin_manifest': {
          pluginId: 'zterm-core',
          capabilities: [],
          uiSlots: [] } } }).then((result) => (!result.ok) ? (() => {
        setPluginRuntimeError(new Error(String(result.error)));
        return;
      })() : (() => {
startPlugins();
})()).catch((error: unknown) => {
      setPluginRuntimeError(error instanceof Error ? error : new Error(String(error)));
    });
})(), [pluginHost]);
const networkIdentityRuntime = useMemo(() => (
    pluginRuntimeReady && Capacitor.isNativePlatform()
      ? createNetworkIdentityRuntime({
        sampleInterfaces: pluginHost.readCapability<typeof readNativeNetworkIdentitySnapshot>(
          'network:sample-interfaces',
        ) })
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
  terminalShellRender };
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
        color: '#f5f7fb' }}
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
            fontWeight: 600 }}
        >
          重新加载
        </button>
      </section>
    </main>
  );
}

export default function App({ initialStream }: Pick<AppContentProps, 'initialStream'> = {}) {
const runtime = useAppRuntimeHost();
if ((runtime.pluginRuntimeError)) return <AppPluginRuntimeErrorView error={runtime.pluginRuntimeError} />;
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
  for (const [pluginId, slotId, create] of uiPlugins) host.install({ pluginId, version: '1.0.0', requires: [], provides: [], providesUiSlots: [slotId] }, { create });
  return host;
}
