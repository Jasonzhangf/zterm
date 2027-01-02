import { memo as ReactMemo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Capacitor } from '@capacitor/core';
import {
  FILE_HUB_SHARE_DIR_NAME,
  FILE_HUB_T2S_PHYSICAL_ROOT,
  resolveFileHubShareDir,
  resolvePanelActiveTab,
  resolvePanelSessionId,
  sessionSemanticOwnersMatch,
} from '@zterm/shared';
import { readLocalFileHubConfig } from '../lib/file-hub-config-client';
import type { Host } from '../lib/types';
import { useTerminalPipEligibility } from '../hooks/useTerminalPipEligibility';
import { SETTINGS_NAVIGATION_HANDOFF_SESSION_TABLE } from '../lib/mobile-ui';
import { REMOTE_WINDOW_PERSISTENT_BOTTOM_DOCK_RESERVE_PX } from '../components/terminal/remote-window-overlay-projection';
import { createSessionViewportModeStore } from '../lib/session-viewport-mode-store';
import {
  RemoteWindowInputNoticeBanner,
} from './TerminalPageChromePrimitives';
import { TerminalCornerActions } from '../components/terminal/TerminalCornerActions';
import { TerminalPageOverlays } from './TerminalPageOverlays';
import {
  toTerminalTabChromeItem,
} from './terminal-page-helpers';
import {
  TERMINAL_PORTRAIT_STAGE_TOP_OFFSET_PX,
} from './terminal-page-status-helpers';
import type {
  RemoteWindowInputContext,
} from '../lib/plugin-remote-window/remote-window-contract';
import type {
  TerminalFileBrowserSlot,
} from '../lib/plugin-file-browser/file-browser-contract';
import type {
  TerminalQuickBarSlot,
} from '../lib/plugin-quickbar/quickbar-contract';
import type {
  TerminalShellUiSlot,
} from '../lib/plugin-terminal-shell/terminal-shell-contract';
import type {
  TerminalDebugOverlayProps,
} from '../lib/plugin-debug-console/debug-console-contract';
import { useSessionViewportModeSnapshot } from '../lib/session-viewport-mode-store';
import { useTerminalPageCopyRuntime } from './useTerminalPageCopyRuntime';
import { useTerminalRemoteWindowDebug } from './useTerminalRemoteWindowDebug';
import { useTerminalPageDebugSnapshot } from './useTerminalPageDebugSnapshot';
import { useTerminalPagePaneAndDrawerActions } from './useTerminalPagePaneAndDrawerActions';
import { useTerminalPageQuickBarNode } from './useTerminalPageQuickBarNode';
import { useTerminalRemoteScreenshotDomain } from './useTerminalRemoteScreenshotDomain';
import {
  useTerminalKeyboardViewportDomain,
  type TerminalKeyboardViewportBridge,
} from './useTerminalKeyboardViewportDomain';
import {
  NETWORK_BANNER_GRACE_MS,
  resolveConnectionIssueActionable,
  resolveConnectionIssueActionableKey,
  useTerminalConnectionBannerDomain,
} from './useTerminalConnectionBannerDomain';
import {
  projectRemoteWindowInputDebugContext,
} from './terminal-page-debug-helpers';
import { useTerminalFileAndResourceDomain } from './useTerminalFileAndResourceDomain';
import { emitTerminalUiIntent } from './terminal-ui-intent-channel';
import { useTerminalRemoteWindowInputBridge } from './useTerminalRemoteWindowInputBridge';
import {
  terminalPagePropsEqual,
  type ScheduleComposerTarget,
  type TerminalPageProps,
} from './terminal-page-types';
import { resolveTerminalFontSizePx } from '../lib/bridge-settings';
import { reconcileWorkspaceSplitTree } from '../lib/workspace-split-tree';
import {
  useEffectiveTerminalShellSkin,
  resolveTerminalRendererThemeForSkin,
} from '../lib/terminal-shell-skin';
import { runtimeDebug } from '../lib/runtime-debug';
import { useTerminalWorkspace } from '../hooks/useTerminalWorkspace';
import { APPEND_WORKSPACE_PANE_ID } from '../hooks/useWorkspaceEditor';
import {
  resolveTerminalLayoutProfile,
} from '../lib/terminal-layout-profile';
import { resolveTerminalOrientation } from '../lib/terminal-viewport-metrics';
import {
  resolveTerminalBottomChromeLiftPx,
  resolveKeyboardLiftPx,
  resolveLayoutViewportHeight,
  resolveTerminalHeaderTopInsetPx,
} from './terminal-keyboard-lift';
import type {
  Session,
} from '../lib/types';
import {
  decideTerminalPaneAttach,
  decideTerminalTabSwipe,
  TERMINAL_WORKSPACE_RESTORE_CHIPS,
  TERMINAL_WORKSPACE_RESTORE_TABLE,
} from './terminal-page-policy';
import {
  RemoteWindowDirectLaunchShield,
  useTerminalWorkspaceStageProjection,
} from './TerminalWorkspaceStageProjection';
import { bindGlobalClipboardImagePasteListener, resolveGlobalClipboardPastePlan } from '../lib/panel-screenshot-clipboard';

export {
  NETWORK_BANNER_GRACE_MS,
  resolveConnectionIssueActionable,
  resolveConnectionIssueActionableKey,
};

export {
  resolveTerminalBottomChromeLiftPx,
  resolveKeyboardLiftPx,
  resolveLayoutViewportHeight,
  resolveTerminalHeaderTopInsetPx,
};

// Keep explicit contract type references for plugin ownership gates.
type _TerminalPluginContractsCheck = [
  TerminalShellUiSlot,
  TerminalFileBrowserSlot,
  TerminalQuickBarSlot,
  TerminalDebugOverlayProps,
];
void (undefined as unknown as _TerminalPluginContractsCheck);

function TerminalPageComponent({
  appForegroundActive = true,
  sessions,
  activeSession,
  streamSession = null,
  getSessionDebugMetrics,
  getSessionTraversalDiagnostics,
  sessionBufferStore = null,
  inputResetEpochBySession,
  followResetEpoch = 0,
  onSwitchSession,
  onRenameRemoteSession,
  onForceRelaySession,
  onUseAutoSession,
  onUseWebSocketSession,
  renderDebugConsole,
  renderFileBrowser,
  renderRemoteWindow,
  workspaceTabHidden = false,
  workspaceEditing,
  workspaceCandidate,
  workspaceCandidateGroupIds,
  workspaceGroupRevisions,
  onWorkspaceReady,
  onWorkspacePrepared,
  onWorkspaceFailure,
  onEditWorkspace,
  workspaceHosts,
  workspaceControls,
  onPrepareStreamHost,
  workspaceAutoRestore,
  onWorkspaceAutoRestore,
  onWorkspaceClose,
  onWorkspaceExit,
  onWorkspaceStreamPlaying,
  openRemoteWindowInResourceDrawer = false,
  renderQuickBar,
  renderTerminalShell,
  onOpenConnections: openConnections,
  onOpenFileHub,
  onUploadScreenshotToFileHub,
  onOpenFileHubForPane,
  onOpenClipboardHub,
  pipBlocked = false,
  onOpenQuickTabPicker,
  sessionPickerDebugMode = null,
  pendingPaneAttachIntent = null,
  onPaneAttachIntentApplied,
  pendingStreamLaunchIntent = null,
  onStreamLaunchIntentConsumed,
  onStreamPlaying,
  onResize,
  onTerminalInput,
  onTerminalViewportChange,
  onLiveSessionIdsChange,
  onActiveBodySubscriptionSuppressedChange,
  onImagePaste,
  onFileAttach,
  onOpenSettings,
  onOpenMonitor,
  onRequestRemoteScreenshot,
  virtualMicSupported = false,
  virtualMicActive = false,
  virtualMicPending = false,
  virtualMicPttActive = false,
  onToggleVirtualMic,
  onStartVirtualMicPtt,
  onStopVirtualMicPtt,
  onRequestRemoteClipboardText,
  onRequestRemoteWindowTargets,
  onRequestRemoteWindowStreamStart,
  onUpdateRemoteWindowStreamQuality,
  onSetRemoteWindowBrowserUserAgent,
  onUpdateRemoteWindowFocus,
  onStopRemoteWindowStream,
  onCloseRemoteWindowStream,
  onUnlockRemoteWindowHost,
  onSendRemoteWindowInput,
  onResizeRemoteWindowTarget,
  onSendRemoteWindowStageControl,
  onRemoteWindowMessage,
  onRemoteWindowInputOutcome,
  quickActions,
  shortcutActions,
  remoteWindowShortcutActions,
  onQuickActionInput,
  onQuickActionsChange,
  onShortcutActionsChange,
  onRemoteWindowShortcutActionsChange,
  sessionDraft,
  sessionDrafts,
  onSessionDraftChange,
  onSessionDraftSend,
  scheduleState,
  getScheduleState,
  onRequestScheduleList,
  onUpsertScheduleJob,
  onDeleteScheduleJob,
  onToggleScheduleJob,
  onRunScheduleJobNow,
  terminalThemeId,
  terminalShellSkin = 'black',
  terminalFontSize: terminalFontSizeSetting = 'minimum',
  terminalWidthMode = 'adaptive-phone',
  onTerminalWidthModeChange,
  resolveFileBrowserSessionPort,
  shortcutSmartSort,
  shortcutFrequencyMap,
  onShortcutUse,
  workspaceId,
  workspaceLayout,
  workspaceTabs,
  onWorkspaceLayoutChange,
  onWorkspaceSelect,
  onWorkspaceAdd,
  onAddWorkspaceContent,
  floatingWindowActive = false,
  floatingPaneId = null,
  floatingInputActive = false,
  onFocusWorkspace,
  onToggleFloatingWindow,
  onDetachPaneToFloating,
}: TerminalPageProps) {
  const isAndroid = Capacitor.getPlatform() === 'android';
  const effectiveTerminalShellSkin = useEffectiveTerminalShellSkin(terminalShellSkin);
  const effectiveTerminalThemeId = resolveTerminalRendererThemeForSkin(
    terminalThemeId,
    effectiveTerminalShellSkin,
  );
  const terminalFontSize = resolveTerminalFontSizePx(terminalFontSizeSetting);
  const [quickBarHeight, setQuickBarHeight] = useState(0);
  const [quickBarCollapsed, setQuickBarCollapsed] = useState(false);
  const [remoteWindowInputContext, setRemoteWindowInputContext] = useState<RemoteWindowInputContext | null>(null);
  const keyboardViewportBridgeRef = useRef<TerminalKeyboardViewportBridge>({
    terminalActionSessionId: null,
    activeSessionId: activeSession?.id || null,
    splitVisible: false,
    activePaneId: null,
    remoteWindowInputContext: null,
    sessionBufferStore,
    onTerminalInput,
    emitRemoteWindowInputEvents: () => false,
  });
  const {
    focusNonce,
    inputIntentFollowResetEpoch,
    terminalKeyboardRequested,
    androidImeVisible,
    keyboardInset,
    keyboardOcclusionPx,
    keyboardLiftPx,
    quickBarEditorFocused,
    viewportWidth,
    currentLayoutViewportHeight,
    headerTopInsetPx,
    rawShellHeight,
    shellHeight,
    orientationViewportHeight,
    isLandscape,
    actualLayoutShrinkPx,
    keyboardViewportAlreadyResized,
    keepTerminalInputFocusedRef,
    alignActiveTerminalToFollowForInput,
    keepTerminalInputFocused,
    handleToggleKeyboard,
    handleRemoteWindowRequestKeyboard,
    hideTerminalInputForRemoteWindow,
    handleQuickBarEditorDomFocusChange,
    resetKeyboardForSessionChange,
  } = useTerminalKeyboardViewportDomain({
    isAndroid,
    bridgeRef: keyboardViewportBridgeRef,
  });
  const [terminalDialog, setTerminalDialog] = useState<{
    tone: 'info' | 'success' | 'warning' | 'error';
    title: string;
    message: string;
    detail?: string;
  } | null>(null);
  const [scheduleComposerTarget, setScheduleComposerTarget] = useState<ScheduleComposerTarget | null>(null);
  const [debugOverlayVisible, setDebugOverlayVisible] = useState(false);
  const [absoluteLineNumbersVisible, setAbsoluteLineNumbersVisible] = useState(false);
  const landscape = typeof window !== 'undefined'
    ? (viewportWidth > 0 && orientationViewportHeight > 0
      ? isLandscape
      : resolveTerminalOrientation() === 'landscape')
    : false;
  const sessionViewportModeStoreRef = useRef(createSessionViewportModeStore());
  const [debugOverlayPos, setDebugOverlayPos] = useState({ x: -1, y: -1 });
  const debugOverlayDragRef = useRef<{ startX: number; startY: number; startPosX: number; startPosY: number; dragging: boolean }>({ startX: 0, startY: 0, startPosX: 0, startPosY: 0, dragging: false });
  const activeSessionIdRef = useRef<string | null>(activeSession?.id || null);
  const remoteWindowInputContextRef = useRef<RemoteWindowInputContext | null>(null);
  const appliedPaneAttachIntentNonceRef = useRef<number | null>(null);
  const handleSwitchSessionFromChromeRef = useRef<(sessionId: string) => void>(() => {});

  const {
    remoteWindowStreamInvalidation,
    remoteWindowInputNotice,
    remoteWindowInputDebugRef,
    recordRemoteWindowInputDebug,
    recordRemoteWindowVideoDebug,
    getRemoteWindowInputDebug,
  } = useTerminalRemoteWindowDebug({
    remoteWindowInputContext,
    remoteWindowInputContextRef,
    onRemoteWindowMessage,
    onRemoteWindowInputOutcome,
  });

  const controlledWorkspace = useMemo(() => workspaceLayout && reconcileWorkspaceSplitTree(workspaceLayout), [workspaceLayout]);
  const {
    workspace,
    splitAvailable,
    splitVisible,
    activePaneSessionId,
    currentMaxSplitCount,
    findPaneForSession,
    getPaneSessionIds,
    setSplitCount,
    splitPane,
    resizeSplit,
    zoomedPaneId,
    togglePaneZoom,
    setPaneZoomed,
    assignSessionToPane,
    attachSessionsToPane,
    setActivePane,
    switchTabInPane,
  } = useTerminalWorkspace({
    sessions,
    activeSessionId: activeSession?.id || null,
    viewportWidth,
    viewportHeight: shellHeight,
    maxSplitCount: 4,
    controlledWorkspace,
    onWorkspaceChange: onWorkspaceLayoutChange,
  });
  const availableSplitCount = splitAvailable
    ? Math.max(1, currentMaxSplitCount)
    : 1;
  const splitCountOptions = useMemo(
    () => (
      splitAvailable
        ? Array.from({ length: availableSplitCount }, (_, index) => index + 1)
        : []
    ),
    [availableSplitCount, splitAvailable],
  );
  const workspacePanes = splitVisible ? workspace.panes : workspace.panes.slice(0, 1);
  const paneGroups = workspacePanes.map((pane) => ({
    paneId: pane.id,
    size: pane.size,
    sessions: pane.tabs
      .map((tab) => sessions.find((session) => session.id === tab.sessionId) || null)
      .filter((session): session is Session => Boolean(session))
      .map(toTerminalTabChromeItem),
    activeSessionId: resolvePanelSessionId(pane, { fallbackToFirst: false }),
    isActivePane: pane.id === workspace.activePaneId,
  }));
  const visiblePaneEntries = splitVisible || workspaceLayout
    ? workspacePanes.map((pane, paneIndex) => {
          const sessionId = resolvePanelSessionId(pane, { fallbackToFirst: false });
          const session = sessionId ? sessions.find((candidate) => candidate.id === sessionId) || null : null;
          return { pane, paneIndex, session };
        })
    : [];
  const activePaneGroup = splitVisible
    ? paneGroups.find((group) => group.paneId === workspace.activePaneId) || null
    : null;
  const interactiveSessionId = workspaceLayout ? activePaneSessionId : splitVisible
    ? (activePaneGroup?.activeSessionId || null)
    : (activeSession?.id || activePaneSessionId);
  const interactiveSession = interactiveSessionId
    ? sessions.find((session) => session.id === interactiveSessionId) || null
    : null;
  const uiSession = splitVisible || workspaceLayout ? interactiveSession : (interactiveSession || activeSession || null);
  const restoredWorkspaceRef = useRef<{ workspaceId: string; sessionId: string | null } | null>(null);
  useLayoutEffect(() => {
    if (workspaceTabHidden) return;
    const plan = TERMINAL_WORKSPACE_RESTORE_CHIPS.run(TERMINAL_WORKSPACE_RESTORE_TABLE, {
      workspaceId,
      workspaceEditing,
      restoredSnapshot: restoredWorkspaceRef.current,
      activePaneSessionId,
      interactiveSessionId: interactiveSession?.id ?? null,
      activeSessionId: activeSession?.id ?? null,
    });
        if ((plan.nextSnapshot)) restoredWorkspaceRef.current = plan.nextSnapshot;
        if ((plan.switchSessionId)) onSwitchSession(plan.switchSessionId);
  }, [activePaneSessionId, activeSession?.id, interactiveSession, onSwitchSession, workspaceId, workspaceEditing, workspaceTabHidden]);

  const copyRuntime = useTerminalPageCopyRuntime({
    uiSessionId: uiSession?.id || null,
    activeSessionId: activeSession?.id || null,
    splitVisible,
    findPaneForSession,
    onSwitchSession: useCallback((sessionId: string) => onSwitchSession?.(sessionId), [onSwitchSession]),
    setActivePane,
    keepTerminalInputFocused: keepTerminalInputFocusedRef.current,
    sessionBufferStore,
  });
  const {
    copySelection,
    handleLongPressCopyRow,
    handleCopySelectionStart,
    handleCopySelectionEnd,
    handleCopySelectedText,
    handleCloseCopyMenu,
    handleQuickBarToggleCopyMode,
  } = copyRuntime;
  const uiSessionId = uiSession?.id || null;
  const viewportModeSnapshot = useSessionViewportModeSnapshot(
    sessionViewportModeStoreRef.current,
    uiSessionId,
  );
  const renderedPaneSessions = useMemo(() => (
    (splitVisible || Boolean(workspaceLayout))
      ? visiblePaneEntries
          .map((entry) => entry.session)
          .filter((session): session is Session => Boolean(session))
      : (interactiveSession ? [interactiveSession] : [])
  ), [interactiveSession, splitVisible, visiblePaneEntries, workspaceLayout]);
  const terminalActionSessionId = uiSessionId;
  const terminalActionSession = terminalActionSessionId
    ? sessions.find((session) => session.id === terminalActionSessionId) || null
    : null;
  const livePaneSessionIds = useMemo(
    () => renderedPaneSessions.map((session) => session.id),
    [renderedPaneSessions],
  );
  const livePaneSessionIdsKey = useMemo(
    () => livePaneSessionIds.join('||'),
    [livePaneSessionIds],
  );
  const {
    remoteScreenshotPreview,
    remoteScreenshotStatus,
    closeRemoteScreenshotPreview,
    handleRequestRemoteWindowScreenshot,
    handleSaveRemoteScreenshot,
    handleQuickBarRequestRemoteScreenshot,
  } = useTerminalRemoteScreenshotDomain({
    terminalActionSessionId,
    onRequestRemoteScreenshot,
    showDialog: setTerminalDialog,
  });
  const activeDraft = terminalActionSessionId
    ? (sessionDrafts?.[terminalActionSessionId]
      ?? (terminalActionSessionId === activeSession?.id ? sessionDraft : ''))
    : sessionDraft;
  const activeScheduleState = scheduleState || null;
  const scheduleOpen = scheduleComposerTarget !== null;
  const frozenScheduleState = scheduleComposerTarget
    ? getScheduleState?.(scheduleComposerTarget.sessionId)
      || (activeScheduleState?.sessionName === scheduleComposerTarget.sessionName ? activeScheduleState : null)
    : null;
  const activeSessionRef = useRef(activeSession);
  const sessionsRef = useRef(sessions);
  const splitVisibleRef = useRef(splitVisible);
  const activePaneIdRef = useRef<string>(workspace.activePaneId);
  const previousLivePaneSessionIdsKeyRef = useRef<string>('');
  activeSessionRef.current = activeSession;
  sessionsRef.current = sessions;
  splitVisibleRef.current = splitVisible;
  activePaneIdRef.current = workspace.activePaneId;

  useEffect(() => {
    activeSessionIdRef.current = interactiveSession?.id || null;
  }, [interactiveSession?.id]);
  const {
    attachmentDrawerOpen,
    setAttachmentDrawerOpen,
    requestedAttachmentPreview,
    fileTransferOpen,
    setFileTransferOpen,
    resourceInitialTab,
    fileTransferMode,
    fileTransferRemoteCwd,
    resourceWebUrl,
    setResourceWebUrl,
    fileBrowserSessionPort,
    getPendingAttachments,
    queryAttachmentHistory,
    fetchAttachmentAsset,
    handleQuickBarImagePaste,
    handleQuickBarFileAttach,
    handleQuickBarOpenFileTransfer,
    handleOpenResourceDrawer,
  } = useTerminalFileAndResourceDomain({
    terminalActionSessionId,
    resolveFileBrowserSessionPort,
    remoteWindowInputContextRef,
    onImagePaste,
    onFileAttach,
  });
  const [fileBrowserHostOverride, setFileBrowserHostOverride] = useState<{
    hostId: string;
    sessionId: string | null;
  } | null>(null);
  useEffect(() => {
    if (!fileTransferOpen) {
      setFileBrowserHostOverride(null);
    }
  }, [fileTransferOpen]);
  const handleSwitchFileBrowserHost = useCallback((host: Host) => {
    const existingSession = sessions.find(
      (s) => s.state === 'connected' && sessionSemanticOwnersMatch(host, s),
    ) ?? sessions.find((s) => sessionSemanticOwnersMatch(host, s)) ?? null;
    const preparedId = existingSession ? null : (onPrepareStreamHost?.(host) ?? null);
    setFileBrowserHostOverride({
      hostId: host.id,
      sessionId: existingSession?.id ?? preparedId,
    });
  }, [onPrepareStreamHost, sessions]);
  const overrideHost = useMemo(
    () => (fileBrowserHostOverride && workspaceHosts
      ? workspaceHosts.find((h) => h.id === fileBrowserHostOverride.hostId) ?? null
      : null),
    [fileBrowserHostOverride, workspaceHosts],
  );
  const browsedFileBrowserSession = useMemo(() => {
    if (!fileBrowserHostOverride) return terminalActionSession;
    if (fileBrowserHostOverride.sessionId) {
      const byId = sessions.find((s) => s.id === fileBrowserHostOverride.sessionId);
      if (byId) return byId;
    }
    if (overrideHost) {
      return sessions.find((s) => s.state === 'connected' && sessionSemanticOwnersMatch(overrideHost, s))
        ?? sessions.find((s) => sessionSemanticOwnersMatch(overrideHost, s))
        ?? null;
    }
    return null;
  }, [fileBrowserHostOverride, overrideHost, sessions, terminalActionSession]);
  const activeFileBrowserPort = useMemo(() => {
    if (!fileBrowserHostOverride) return fileBrowserSessionPort;
    const targetSessionId = browsedFileBrowserSession?.id ?? fileBrowserHostOverride.sessionId;
    return targetSessionId && resolveFileBrowserSessionPort
      ? resolveFileBrowserSessionPort(targetSessionId)
      : null;
  }, [browsedFileBrowserSession?.id, fileBrowserHostOverride, fileBrowserSessionPort, resolveFileBrowserSessionPort]);
  const normalizedActiveFileBrowserHostId = useMemo(() => {
    if (fileBrowserHostOverride) return fileBrowserHostOverride.hostId;
    if (browsedFileBrowserSession && workspaceHosts) {
      const matched = workspaceHosts.find((h) => sessionSemanticOwnersMatch(h, browsedFileBrowserSession));
      if (matched) return matched.id;
    }
    return workspaceHosts?.[0]?.id;
  }, [browsedFileBrowserSession, fileBrowserHostOverride, workspaceHosts]);

  useEffect(() => {
if ((!pendingPaneAttachIntent)) return undefined;
const decision = decideTerminalPaneAttach({
      intent: pendingPaneAttachIntent,
      appliedNonce: appliedPaneAttachIntentNonceRef.current,
      knownSessionIds: new Set(sessions.map((session) => session.id)),
      workspacePaneIds: workspace.panes.map((pane) => pane.id),
    });
if ((decision.disposition === 'skip-applied' || decision.disposition === 'wait-sessions')) return undefined;
if ((decision.markNonceApplied)) appliedPaneAttachIntentNonceRef.current = pendingPaneAttachIntent.nonce;
if ((decision.disposition === 'reject-invalid')) {
console.error('[TerminalPage] Refused pane-attach intent without explicit sessionIds/paneId.', pendingPaneAttachIntent);
onPaneAttachIntentApplied?.(pendingPaneAttachIntent);
return;
}
if ((decision.disposition === 'reject-missing-pane')) {
console.error('[TerminalPage] Refused pane-attach intent because target pane does not exist.', {
  paneId: decision.normalizedPaneId,
  workspacePaneIds: workspace.panes.map((pane) => pane.id),
  sessionIds: decision.normalizedSessionIds,
});
onPaneAttachIntentApplied?.(pendingPaneAttachIntent);
return;
}
attachSessionsToPane(decision.normalizedSessionIds, decision.normalizedPaneId);
onPaneAttachIntentApplied?.(pendingPaneAttachIntent);
return undefined;
}, [attachSessionsToPane, onPaneAttachIntentApplied, pendingPaneAttachIntent, sessions, workspace.panes]);

  useLayoutEffect(() => {
if ((!onLiveSessionIdsChange)) {
previousLivePaneSessionIdsKeyRef.current = livePaneSessionIdsKey;
return;
}
if ((previousLivePaneSessionIdsKeyRef.current === livePaneSessionIdsKey)) return undefined;
previousLivePaneSessionIdsKeyRef.current = livePaneSessionIdsKey;
onLiveSessionIdsChange(livePaneSessionIds);
return undefined;
}, [livePaneSessionIds, livePaneSessionIdsKey, onLiveSessionIdsChange]);

  useEffect(() => () => {
      previousLivePaneSessionIdsKeyRef.current = '';
      onLiveSessionIdsChange?.([]);
    }, [onLiveSessionIdsChange]);

  const handleQuickBarMeasuredHeightChange = useCallback((height: number) => {
    runtimeDebug('terminal.quickbar.measure', {
      measuredHeight: height,
      keyboardInset,
      timestamp: Date.now(),
    });
    setQuickBarHeight(Math.max(0, height));
  }, [keyboardInset]);

  const {
    handleRemoteClipboard,
    emitRemoteWindowInputEvents,
    handleQuickBarSendSequence,
    handleQuickBarRemoteKeyboardInput,
    handleQuickBarSessionDraftChange,
    handleQuickBarSessionDraftSend,
  } = useTerminalRemoteWindowInputBridge({
    remoteWindowInputContextRef,
    terminalActionSessionId,
    terminalKeyboardRequested,
    keepTerminalInputFocused,
    onSendRemoteWindowInput,
    onRequestRemoteClipboardText,
    onQuickActionInput,
    onSessionDraftChange,
    onSessionDraftSend,
    recordRemoteWindowInputDebug,
  });

  const handleQuickBarOpenScheduleComposer = useCallback((text: string) => {
const targetSessionId = terminalActionSessionId;
if ((!targetSessionId)) return undefined;
const targetSession = sessionsRef.current.find((session) => session.id === targetSessionId);
if ((!targetSession)) return undefined;
onRequestScheduleList?.(targetSessionId);
setScheduleComposerTarget({
      sessionId: targetSession.id,
      sessionName: targetSession.sessionName,
      nonce: Date.now(),
      seedText: text,
    });
return undefined;
}, [onRequestScheduleList, terminalActionSessionId]);

  useEffect(() => {
    if (workspaceTabHidden) return undefined;
    emitTerminalUiIntent({ kind: 'terminal-page-visibility', visible: true });
    return () => {
      emitTerminalUiIntent({ kind: 'terminal-page-visibility', visible: false });
    };
  }, [workspaceTabHidden]);

  const handleQuickBarToggleDebugOverlay = useCallback(() => {
    setDebugOverlayVisible((v) => !v);
  }, []);

  const handleQuickBarToggleAbsoluteLineNumbers = useCallback(() => {
    setAbsoluteLineNumbersVisible((v) => !v);
  }, []);

  const handleActiveTerminalActivateInput = useCallback(() => {
    alignActiveTerminalToFollowForInput();
  }, [alignActiveTerminalToFollowForInput]);

  const handleSwipeTab = useCallback((sessionId: string, direction: 'previous' | 'next') => {
    const splitActive = splitVisibleRef.current || Boolean(workspaceLayout);
    const route = decideTerminalTabSwipe({
      sessionId,
      direction,
      sessionDrawerGestureEnabled: false,
      splitActive,
      allSessions: sessionsRef.current,
      activePaneSessionIds: splitActive ? getPaneSessionIds(activePaneIdRef.current) : [],
    });
        if ((route.action === 'switch-pane-tab' && route.targetSessionId)) {
      const targetPane = splitActive ? findPaneForSession(route.targetSessionId) : null;
            if ((splitActive && targetPane)) switchTabInPane(targetPane.id, `tab-${route.targetSessionId}`);
      onSwitchSession(route.targetSessionId);
    }
  }, [findPaneForSession, getPaneSessionIds, onSwitchSession, switchTabInPane, workspaceLayout]);

  const onOpenConnections = useCallback(() => openConnections(), [openConnections]);
  const handleStreamExit = useCallback(() => openConnections('stream'), [openConnections]);

  const handleRemoteWindowOverlayOpenStateChange = useCallback((open: boolean) => {
        if ((open)) hideTerminalInputForRemoteWindow();
  }, [hideTerminalInputForRemoteWindow]);

  const handleRemoteWindowBodySubscriptionSuppressedChange = useCallback((suppressed: boolean) => {
if ((workspaceLayout && suppressed)) return undefined;
onActiveBodySubscriptionSuppressedChange?.(suppressed);
return undefined;
}, [onActiveBodySubscriptionSuppressedChange, workspaceLayout]);

  const handleRemoteWindowInputContextChange = useCallback((context: RemoteWindowInputContext | null) => {
    if (workspaceTabHidden && context !== null) {
      return;
    }
    remoteWindowInputContextRef.current = context;
    remoteWindowInputDebugRef.current = {
      ...remoteWindowInputDebugRef.current,
      ...projectRemoteWindowInputDebugContext(context),
    };
    setRemoteWindowInputContext(context);
  }, [workspaceTabHidden]);

  useLayoutEffect(() => {
if ((!workspaceId || workspaceTabHidden)) return undefined;
handleRemoteWindowInputContextChange(null);
handleRemoteWindowBodySubscriptionSuppressedChange(false);
return undefined;
}, [workspaceId, workspaceTabHidden, workspace.activePaneId, handleRemoteWindowInputContextChange, handleRemoteWindowBodySubscriptionSuppressedChange]);

  const handleTerminalFocusOwnerActivate = useCallback(() => {
    remoteWindowInputContextRef.current = null;
    remoteWindowInputDebugRef.current = {
      ...remoteWindowInputDebugRef.current,
      ...projectRemoteWindowInputDebugContext(null),
    };
    setRemoteWindowInputContext(null);
  }, []);

  useEffect(() => () => {
    onActiveBodySubscriptionSuppressedChange?.(false);
  }, [onActiveBodySubscriptionSuppressedChange]);

  keyboardViewportBridgeRef.current = {
    terminalActionSessionId,
    activeSessionId: interactiveSession?.id || null,
    splitVisible,
    activePaneId: workspace.activePaneId,
    remoteWindowInputContext,
    sessionBufferStore,
    onTerminalInput,
    emitRemoteWindowInputEvents,
  };
  useEffect(() => {
    if (workspaceTabHidden) return;
    resetKeyboardForSessionChange(terminalActionSessionId);
  }, [resetKeyboardForSessionChange, terminalActionSessionId, workspaceTabHidden]);

  const {
    connectionIssueVisible,
    connectionAuthFailure,
    reconnectDialogVisible,
    uiSessionRouteLatencyFacts,
  } = useTerminalConnectionBannerDomain({
    uiSession,
    getSessionDebugMetrics,
    getSessionTraversalDiagnostics,
  });

  const layoutProfile = useMemo(() => resolveTerminalLayoutProfile({
    splitVisible,
    topInsetPx: headerTopInsetPx,
    landscape,
  }), [headerTopInsetPx, landscape, splitVisible]);
  const effectiveKeyboardLiftPx = keyboardLiftPx;
  const terminalImeActive = (isAndroid ? androidImeVisible : terminalKeyboardRequested) && !quickBarEditorFocused;
  const quickBarShellKeyboardLiftPx = keyboardInset > 0 ? effectiveKeyboardLiftPx : 0;
  const terminalImeLiftPx = quickBarShellKeyboardLiftPx;
  const terminalBottomChromeLiftPx = resolveTerminalBottomChromeLiftPx({
    viewportWidth,
    viewportHeight: shellHeight,
    landscape,
  });
  const terminalChromeBottomPx = Math.max(
    0,
    quickBarHeight
      + layoutProfile.quickBar.touchSafeOffsetPx
      + terminalBottomChromeLiftPx,
  );
  const terminalStageBottomPx = terminalChromeBottomPx + terminalImeLiftPx;
  const terminalStageTopPx = !workspaceLayout && !landscape
    ? Math.max(0, headerTopInsetPx + TERMINAL_PORTRAIT_STAGE_TOP_OFFSET_PX)
    : 0;
  const visualViewportDebugWidth = typeof window !== 'undefined'
    ? Math.round(window.visualViewport?.width || 0)
    : 0;
  const visualViewportDebugHeight = typeof window !== 'undefined'
    ? Math.round(window.visualViewport?.height || 0)
    : 0;
  const visualViewportDebugOffsetTop = typeof window !== 'undefined'
    ? Math.round(window.visualViewport?.offsetTop || 0)
    : 0;
  const currentLayoutViewportDebugHeight = currentLayoutViewportHeight;
  const {
    handleSetSplitCount,
    toggleSplitLayout,
    cycleSecondaryPane,
    activatePaneAndSession,
    handleOpenQuickTabPickerForPane,
    handleTerminalViewportChange,
  } = useTerminalPagePaneAndDrawerActions({
    splitVisible,
    attachWorkspaceSessions: workspaceLayout ? attachSessionsToPane : undefined,
    splitVisibleRef,
    workspace,
    setSplitCount,
    switchTabInPane,
    findPaneForSession,
    assignSessionToPane,
    setActivePane,
    activeSessionRef,
    onSwitchSession,
    handleSwitchSessionFromChromeRef,
    onOpenQuickTabPicker,
    sessionViewportModeStoreRef,
    onTerminalViewportChange,
  });

  const handleOpenAttachmentDrawer = useCallback(() => {
    setAttachmentDrawerOpen(true);
  }, []);

  const handleRemoteClipboardWithGlobalImage = useCallback(async (direction: 'pull' | 'paste') => {
    const context = remoteWindowInputContextRef.current;
    const plan = direction === 'paste' && onImagePaste
      ? resolveGlobalClipboardPastePlan(context ? 'remote-window' : 'tui')
      : null;
    const targetSessionId = context?.sessionId ?? terminalActionSessionId;
    return plan?.kind === 'paste-image' && targetSessionId
      ? Promise.resolve(handleQuickBarImagePaste(targetSessionId, plan.file))
      : handleRemoteClipboard(direction);
  }, [handleQuickBarImagePaste, handleRemoteClipboard, onImagePaste, terminalActionSessionId]);

  useEffect(() => (
    onImagePaste
      ? bindGlobalClipboardImagePasteListener(window, () => {
          const context = remoteWindowInputContextRef.current;
          const plan = resolveGlobalClipboardPastePlan(context ? 'remote-window' : 'tui');
          const targetSessionId = context?.sessionId ?? terminalActionSessionId;
          return plan.kind === 'paste-image' && Boolean(targetSessionId) && (
            void handleQuickBarImagePaste(targetSessionId!, plan.file),
            true
          );
        })
      : undefined
  ), [handleQuickBarImagePaste, onImagePaste, terminalActionSessionId]);

  const quickBarNode = useTerminalPageQuickBarNode({
    renderQuickBar,
    terminalActionSessionBackend: terminalActionSession?.terminalBackend,
    terminalActionSessionId,
    remoteWindowInputContext,
    handleQuickBarRemoteKeyboardInput,
    handleRemoteClipboard: handleRemoteClipboardWithGlobalImage,
    quickActions,
    shortcutActions,
    remoteWindowShortcutActions,
    handleQuickBarMeasuredHeightChange,
    handleQuickBarSendSequence,
    handleQuickBarImagePaste,
    handleQuickBarFileAttach,
    terminalImeActive,
    effectiveKeyboardLiftPx,
    quickBarShellKeyboardLiftPx,
    handleToggleKeyboard,
    onQuickActionsChange,
    onShortcutActionsChange,
    onRemoteWindowShortcutActionsChange,
    activeDraft,
    handleQuickBarSessionDraftChange,
    handleQuickBarSessionDraftSend,
    handleQuickBarOpenScheduleComposer,
    splitAvailable,
    splitVisible,
    shellMode: layoutProfile.quickBar.shellMode,
    cornerDocked: true,
    quickBarCollapsed,
    setQuickBarCollapsed,
    currentSplitCount: workspacePanes.length,
    splitCountOptions,
    handleSetSplitCount,
    toggleSplitLayout,
    cycleSecondaryPane,
    handleQuickBarEditorDomFocusChange,
    handleQuickBarOpenFileTransfer,
    onOpenAttachment: handleOpenAttachmentDrawer,
    handleQuickBarToggleDebugOverlay,
    copyModeActive: copySelection.active,
    handleQuickBarToggleCopyMode,
    keyboardInset,
    terminalStageBottomPx,
    visualViewportDebugWidth,
    visualViewportDebugHeight,
    shellHeight,
    keyboardViewportAlreadyResized,
    handleQuickBarToggleAbsoluteLineNumbers,
    handleQuickBarRequestRemoteScreenshot,
    debugOverlayVisible,
    absoluteLineNumbersVisible,
    remoteScreenshotStatus,
    virtualMicSupported,
    virtualMicActive,
    virtualMicPending,
    virtualMicPttActive,
    onToggleVirtualMic,
    onStartVirtualMicPtt,
    onStopVirtualMicPtt,
    shortcutSmartSort,
    shortcutFrequencyMap,
    onShortcutUse,
  });

  const debugOverlayProps = useTerminalPageDebugSnapshot({
    workspaceCandidate,
    uiSessionId,
    uiSession,
    interactiveSession,
    sessionCount: sessions.length,
    renderedPaneCount: renderedPaneSessions.length,
    viewportMode: viewportModeSnapshot.mode,
    getSessionDebugMetrics,
    debugOverlayVisible,
    setDebugOverlayVisible,
    debugOverlayPos,
    setDebugOverlayPos,
    debugOverlayDragRef,
    splitVisible,
    layoutProfile,
    landscape,
    quickBarCollapsed,
    headerTopInsetPx,
    quickBarHeight,
    terminalChromeBottomPx,
    shellHeight,
    rawShellHeight,
    keyboardInset,
    keyboardViewportAlreadyResized,
    effectiveKeyboardLiftPx,
    terminalKeyboardRequested,
    quickBarEditorFocused,
    terminalImeActive,
    terminalImeLiftPx,
    quickBarShellKeyboardLiftPx,
    terminalBottomChromeLiftPx,
    terminalStageBottomPx,
    visualViewportDebugHeight,
    visualViewportDebugWidth,
    visualViewportDebugOffsetTop,
    currentLayoutViewportDebugHeight,
    connectionIssueVisible,
    isAndroid,
    terminalWidthMode,
    copySelection,
    sessionPickerDebugMode,
    getRemoteWindowInputDebug,
  });

  const effectiveStreamSession = workspaceLayout ? streamSession : (streamSession ?? activeSession);
  const effectiveStreamSessionId = effectiveStreamSession?.id ?? (workspaceLayout ? null : uiSessionId);
  const reportStreamSurface = useTerminalPipEligibility({
    blocked: Boolean(pipBlocked || !renderTerminalShell || sessionPickerDebugMode
      || attachmentDrawerOpen || scheduleOpen || terminalDialog
      || remoteScreenshotPreview || debugOverlayVisible),
    tui: !fileTransferOpen && !streamSession && !pendingStreamLaunchIntent ? uiSession : null,
  });
  const handleOpenAppSettingsFromStream = useCallback((section?: 'all' | 'connection') => {
    if (section === 'connection') {
      SETTINGS_NAVIGATION_HANDOFF_SESSION_TABLE.initialCategory.write('connection');
    }
    onOpenSettings?.();
  }, [onOpenSettings]);
  const sharedRemoteWindowSlotProps = {
    onPipSurfaceChange: reportStreamSurface,
    onExplicitClose: handleStreamExit,
    onChangeHostOrTarget: onOpenConnections ? () => onOpenConnections() : undefined,
    onOpenAppSettings: onOpenSettings ? handleOpenAppSettingsFromStream : undefined,
    networkRouteControls: effectiveStreamSession ? {
      resolvedPath: effectiveStreamSession.resolvedPath,
      onUseAuto: onUseAutoSession ? () => onUseAutoSession(effectiveStreamSession.id) : undefined,
      onForceRelay: onForceRelaySession ? () => onForceRelaySession(effectiveStreamSession.id) : undefined,
      onUseWebSocket: onUseWebSocketSession ? () => onUseWebSocketSession(effectiveStreamSession.id) : undefined,
    } : undefined,
    activeSessionId: effectiveStreamSessionId,
    hostId: effectiveStreamSession?.daemonHostId || effectiveStreamSession?.hostId,
    appForegroundActive,
    streamInvalidation: remoteWindowStreamInvalidation,
    requestTargets: onRequestRemoteWindowTargets,
    startStream: onRequestRemoteWindowStreamStart,
    updateStreamQuality: onUpdateRemoteWindowStreamQuality,
    setBrowserUserAgentRequest: onSetRemoteWindowBrowserUserAgent,
    updateFocus: onUpdateRemoteWindowFocus,
    stopStream: onStopRemoteWindowStream,
    closeRemoteWindowStream: onCloseRemoteWindowStream,
    unlockRemoteHost: onUnlockRemoteWindowHost,
    requestScreenshot: handleRequestRemoteWindowScreenshot,
    sendInput: onSendRemoteWindowInput,
    resizeTargetWindow: onResizeRemoteWindowTarget,
    sendStageControl: onSendRemoteWindowStageControl,
    onInputDebug: recordRemoteWindowInputDebug,
    bottomInsetPx: terminalChromeBottomPx + terminalImeLiftPx,
    bottomChromeInsetPx: terminalChromeBottomPx,
    keyboardOcclusionPx,
    actualLayoutShrinkPx,
    orientationLandscape: landscape,
    onOpenStateChange: handleRemoteWindowOverlayOpenStateChange,
    onBodySubscriptionSuppressedChange: handleRemoteWindowBodySubscriptionSuppressedChange,
    onInputContextChange: handleRemoteWindowInputContextChange,
    onRequestKeyboard: handleRemoteWindowRequestKeyboard,
    onVideoDebug: recordRemoteWindowVideoDebug,
    onRemoteWindowMessage,
    onImagePaste,
    onFileAttach,
    virtualMicActive,
    virtualMicPending,
    onToggleVirtualMic,
    renderStreamQuickBar: renderQuickBar ? (
      streamQuickBarProps: Parameters<NonNullable<Parameters<NonNullable<typeof renderRemoteWindow>>[0]['renderStreamQuickBar']>>[0],
    ) => renderQuickBar({
      ...streamQuickBarProps,
      remoteWindowMode: true,
      shortcutsOnly: true,
      quickActions,
      onQuickActionsChange,
      shortcutActions,
      onShortcutActionsChange,
      remoteWindowShortcutActions,
      onRemoteWindowShortcutActionsChange,
      shortcutSmartSort,
      shortcutFrequencyMap,
      onShortcutUse,
      onMeasuredHeightChange: () => {},
      onSendSequence: handleQuickBarSendSequence,
      onSendRemoteKeyboardInput: handleQuickBarRemoteKeyboardInput,
      onRemoteClipboard: handleRemoteClipboardWithGlobalImage,
      onSessionDraftSend: handleQuickBarSessionDraftSend,
      sessionDraft: '',
      onSessionDraftChange: () => {},
    }) : undefined,
  };

  const [visiblePreviewPaneIds, setVisiblePreviewPaneIds] = useState<ReadonlySet<string>>(() => new Set());
  const [workspaceAddBarOpen, setWorkspaceAddBarOpen] = useState(false);
  useEffect(() => {
    setWorkspaceAddBarOpen(false);
  }, [workspaceId]);
  const {
    quad,
    quadMainPaneIds,
    onSelectPreviewRailPane,
    splitTree: adaptiveSplitTree,
    panePlatform,
    tabs,
    standaloneNetworkHud,
    screenshotToastNode,
    stageEntries,
    onPreviewRailAdd,
    onPreviewRailReorder,
    onQuadLayoutEdgeDrop,
  } = useTerminalWorkspaceStageProjection({
    floatingWindowActive: Boolean(floatingWindowActive),
    floatingPaneId,
    floatingInputActive: Boolean(floatingInputActive),
    onFocusWorkspace,
    onToggleFloatingWindow,
    onDetachPaneToFloating,
    onUploadScreenshotToFileHub,
    onOpenFileHubForPane,
    workspace,
    workspaceId,
    workspaceTabHidden,
    workspaceLayout,
    workspaceTabs,
    workspaceAutoRestore,
    workspaceCandidate,
    workspaceCandidateGroupIds,
    workspaceGroupRevisions,
    workspaceHosts,
    workspaceControls,
    visiblePaneEntries,
    visiblePreviewPaneIds,
    splitVisible,
    viewportWidth,
    viewportHeight: orientationViewportHeight || currentLayoutViewportHeight,
    currentMaxSplitCount,
    sessions,
    activeSessionId: activeSession?.id || null,
    pendingStreamLaunchIntent,
    sharedRemoteWindowSlotProps,
    renderRemoteWindow,
    onRequestRemoteWindowStreamStart,
    onRequestRemoteWindowScreenshot: handleRequestRemoteWindowScreenshot,
    onPrepareStreamHost,
    onWorkspaceLayoutChange,
    onWorkspaceSelect,
    onWorkspaceAdd,
    onAddWorkspaceContent,
    onEditWorkspace,
    onRevealWorkspaceAddBar: workspaceLayout && !workspaceCandidate ? () => setWorkspaceAddBarOpen(true) : undefined,
    onWorkspaceClose,
    onWorkspaceExit,
    onWorkspaceAutoRestore,
    onOpenSettings,
    onOpenMonitor,
    onWorkspacePrepared,
    onWorkspaceReady,
    onWorkspaceFailure,
    onWorkspaceStreamPlaying,
    onStreamPlaying,
    onStreamLaunchIntentConsumed,
    onSwitchSession,
    onForceRelaySession,
    onUseAutoSession,
    onUseWebSocketSession,
    splitPane,
    setActivePane,
    zoomedPaneId,
    setPaneZoomed,
    handleRemoteWindowInputContextChange,
    handleRemoteWindowOverlayOpenStateChange,
    handleRemoteWindowBodySubscriptionSuppressedChange,
    reportStreamSurface,
  });

  return (
    <div
      style={{
        position: 'relative',
        height: shellHeight ? `${shellHeight}px` : '100dvh',
        minHeight: '100%',
        overflow: 'hidden',
        display: 'flex',
        flexDirection: 'column',
        backgroundColor: 'var(--zterm-shell-bg)',
      }}
      className="zterm-terminal-shell"
      data-terminal-shell-skin={effectiveTerminalShellSkin}
      data-workspace-id={workspaceId}
    >
      {tabs ? (
        <div className="workspace-header" style={isAndroid ? { paddingTop: headerTopInsetPx + 4 } : undefined}>
          {tabs}
        </div>
      ) : null}
      {standaloneNetworkHud ? (
        <div style={{ position: 'relative', height: 0, width: '100%', zIndex: 142 }}>
          {standaloneNetworkHud}
        </div>
      ) : null}
      {screenshotToastNode}
      {workspaceAddBarOpen && workspaceLayout && !workspaceCandidate ? (
        <div
          className="workspace-pinch-top-add-bar"
          data-testid="workspace-pinch-top-add-bar"
          role="toolbar"
          aria-label="布局快捷操作"
        >
          <button
            type="button"
            className="workspace-pinch-top-add-btn"
            data-testid="workspace-pinch-top-add-button"
            onClick={() => onAddWorkspaceContent?.(APPEND_WORKSPACE_PANE_ID, undefined, { multiSelect: true, mode: 'add-pane' })}
          >
            ＋ 添加窗口
          </button>
          {onEditWorkspace ? (
            <button
              type="button"
              className="workspace-pinch-top-secondary-btn"
              data-testid="workspace-pinch-top-restore-button"
              onClick={onEditWorkspace}
            >
              恢复排版
            </button>
          ) : null}
          <button
            type="button"
            className="workspace-pinch-top-done-btn"
            data-testid="workspace-pinch-top-done-button"
            onClick={() => setWorkspaceAddBarOpen(false)}
          >
            完成
          </button>
        </div>
      ) : null}
      {remoteWindowInputNotice ? (
        <RemoteWindowInputNoticeBanner
          notice={remoteWindowInputNotice}
          headerTopInsetPx={headerTopInsetPx}
          hasRemoteWindowInputContext={Boolean(remoteWindowInputContext)}
        />
      ) : null}
      {renderTerminalShell ? renderTerminalShell({
        networkBanner: {
          connectionIssueVisible: Boolean(uiSession && connectionIssueVisible),
          activeSessionState: uiSession?.state,
          activeSessionLastError: uiSession?.lastError,
          authFailure: connectionAuthFailure,
          onOpenSettings,
        },
        reconnectDialog: {
          visible: Boolean(uiSession && reconnectDialogVisible),
          onRetry: uiSession && onUseAutoSession ? () => onUseAutoSession(uiSession.id) : undefined,
          onOpenConnections,
        },
        topProjection: {
          statusStrip: !workspaceLayout && !landscape && uiSession
            ? {
                session: uiSession,
                getSessionDebugMetrics,
                topInsetPx: headerTopInsetPx,
                onForceRelaySession,
                onUseAutoSession,
                onUseWebSocketSession,
                onRenameRemoteSession,
              }
            : null,
          controls: (
            <>
              {!workspaceLayout || (uiSession && !workspaceEditing) ? (
                <TerminalCornerActions
                  bottomOffsetPx={terminalStageBottomPx}
                  onOpenFileHub={onOpenFileHub}
                  onOpenClipboardHub={onOpenClipboardHub}
                  onOpenTools={() => setAttachmentDrawerOpen(true)}
                  onOpenFileBrowser={() => handleQuickBarOpenFileTransfer('browser')}
                  toolsContent={quickBarNode}
                  onRequestScreenshot={streamSession ? handleQuickBarRequestRemoteScreenshot : undefined}
                  onToggleKeyboard={handleToggleKeyboard}
                />
              ) : null}
            </>
          ),
        },
        stage: {
          interactiveSession,
          sessionBufferStore,
          renderedPaneSessions,
          visiblePaneEntries: stageEntries,
          splitVisible,
          splitTree: adaptiveSplitTree,
          panePlatform,
          quadLayout: quad,
          quadMainPaneIds,
          landscape,
          previewRailBottomReservePx: workspaceLayout
            && !pipBlocked
            && !zoomedPaneId
            && stageEntries.some((entry) => {
              const activeTab = resolvePanelActiveTab(entry.pane, { fallbackToFirst: false });
              return Boolean(activeTab?.content && activeTab.content.kind !== 'tui');
            })
            ? REMOTE_WINDOW_PERSISTENT_BOTTOM_DOCK_RESERVE_PX
            : 0,
          onSelectPreviewRailPane,
          onSplitResize: workspace.splitTree ? resizeSplit : undefined,
          zoomedPaneId,
          onSplitPane: splitPane,
          canSplitPane: splitAvailable && workspace.panes.length < currentMaxSplitCount,
          onTogglePaneZoom: togglePaneZoom,
          activePaneId: workspace.activePaneId,
          terminalChromeTopPx: workspaceLayout && (!uiSession || quad) ? 0 : terminalStageTopPx,
          terminalChromeBottomPx: workspaceLayout && !uiSession ? 0 : terminalStageBottomPx,
          inputResetEpochBySession,
          followResetEpoch,
          inputIntentFollowResetEpoch,
          terminalKeyboardRequested,
          isAndroid,
          onResize,
          onTerminalInput,
          onTerminalWidthModeChange,
          handleTerminalViewportChange,
          handleSwipeTab,
          handleActiveTerminalActivateInput,
          onActivatePane: activatePaneAndSession,
          onOpenPaneSessionPicker: handleOpenQuickTabPickerForPane,
          onTerminalFocusOwnerActivate: handleTerminalFocusOwnerActivate,
          focusNonce,
          terminalFontSize,
          terminalThemeId: effectiveTerminalThemeId,
          terminalShellSkin: effectiveTerminalShellSkin,
          terminalWidthMode,
          absoluteLineNumbersVisible,
          copySelection,
          onLongPressRow: handleLongPressCopyRow,
          onCopySelectionDismiss: handleCloseCopyMenu,
          onPreviewRailAdd,
          onPreviewRailReorder,
          onQuadLayoutEdgeDrop,
          onVisiblePreviewPanesChange: setVisiblePreviewPaneIds,
        },
        copyMenu: copySelection.menu
          ? {
              menu: copySelection.menu,
              viewportWidth,
              headerTopInsetPx,
              startRowIndex: copySelection.startRowIndex,
              onSetStart: handleCopySelectionStart,
              onSetEnd: handleCopySelectionEnd,
              onCopy: handleCopySelectedText,
              onClose: handleCloseCopyMenu,
            }
          : null,
        bottomProjection: (
          <>
            {!workspaceLayout && pendingStreamLaunchIntent ? (
              <RemoteWindowDirectLaunchShield
                nonce={pendingStreamLaunchIntent.nonce}
                onConsumed={onStreamLaunchIntentConsumed}
                onStreamExit={handleStreamExit}
              />
            ) : null}
            {renderDebugConsole ? renderDebugConsole(debugOverlayProps) : null}
            {!workspaceLayout && !fileTransferOpen && renderRemoteWindow ? renderRemoteWindow({
              ...sharedRemoteWindowSlotProps,
              sessionTransportReady: effectiveStreamSession?.state === 'connected',
              routeLatencyFacts: uiSessionRouteLatencyFacts,
              onOpenResourceDrawer: openRemoteWindowInResourceDrawer && Boolean(fileBrowserSessionPort && renderFileBrowser)
                ? handleOpenResourceDrawer
                : undefined,
              pendingStreamLaunchIntent,
              onStreamPlaying,
              onStreamLaunchIntentConsumed,
            }) : null}
          </>
        ),
        quickBarShell: {
          visible: false,
          bottomPx:
            quickBarShellKeyboardLiftPx
            + layoutProfile.quickBar.touchSafeOffsetPx
            + terminalBottomChromeLiftPx,
          zIndex: remoteWindowInputContext ? 96 : 10,
          centered: Boolean(remoteWindowInputContext),
          children: quickBarNode || null,
        },
      }) : null}
      <TerminalPageOverlays
        scheduleComposerTarget={scheduleComposerTarget}
        scheduleOpen={scheduleOpen}
        frozenScheduleState={frozenScheduleState}
        keyboardInset={keyboardInset}
        onCloseSchedule={() => setScheduleComposerTarget(null)}
        onRequestScheduleList={onRequestScheduleList}
        onUpsertScheduleJob={onUpsertScheduleJob}
        onDeleteScheduleJob={onDeleteScheduleJob}
        onToggleScheduleJob={onToggleScheduleJob}
        onRunScheduleJobNow={onRunScheduleJobNow}
        resourceSheetAvailable={Boolean(terminalActionSession && fileBrowserSessionPort && renderFileBrowser)}
        fileTransferOpen={fileTransferOpen}
        resourceInitialTab={resourceInitialTab}
        resourceWebUrl={resourceWebUrl}
        onResourceWebUrlChange={setResourceWebUrl}
        onCloseResourceSheet={() => setFileTransferOpen(false)}
        renderResourceRemoteWindow={(open, resourceTab, expanded, onExitFullscreen) => open && renderRemoteWindow ? renderRemoteWindow({
          ...sharedRemoteWindowSlotProps,
          embedded: true,
          embeddedFullscreen: Boolean(expanded && resourceTab === 'stream'),
          onExitEmbeddedFullscreen: onExitFullscreen,
          onCloseEmbedded: () => setFileTransferOpen(false),
          browserOnly: resourceTab === 'web',
          browserEntryEnabled: false,
        }) : null}
        renderResourceFileBrowser={(open) => {
          const runtimePort = activeFileBrowserPort ?? fileBrowserSessionPort;
          const hubCfg = readLocalFileHubConfig();
          const localHubShareDir = resolveFileHubShareDir(
            hubCfg.defaultStorageRoot?.trim() || FILE_HUB_T2S_PHYSICAL_ROOT,
            hubCfg.shareDirName?.trim() || FILE_HUB_SHARE_DIR_NAME,
          );
          return (runtimePort && renderFileBrowser ? renderFileBrowser({
            open,
            remoteCwd: fileBrowserHostOverride ? '' : fileTransferRemoteCwd,
            mode: fileTransferMode,
            embedded: true,
            daemonFileScopeId: activeFileBrowserPort?.daemonFileScopeId ?? '',
            fileTransferRuntime: runtimePort.fileTransferRuntime,
            onFileTransferStateChange: runtimePort.onFileTransferStateChange,
            terminalShellSkin: effectiveTerminalShellSkin,
            onClose: () => setFileTransferOpen(false),
            sendJson: activeFileBrowserPort?.sendJson,
            onFileTransferMessage: activeFileBrowserPort?.onFileTransferMessage,
            hosts: workspaceHosts,
            activeHostId: normalizedActiveFileBrowserHostId,
            onSwitchHost: handleSwitchFileBrowserHost,
            hubShareDir: localHubShareDir,
          }) : null);
        }}
        attachmentDrawerOpen={attachmentDrawerOpen}
        headerTopInsetPx={headerTopInsetPx}
        getPendingAttachments={getPendingAttachments}
        queryAttachmentHistory={queryAttachmentHistory}
        fetchAttachmentAsset={fetchAttachmentAsset}
        requestedAttachmentPreview={requestedAttachmentPreview}
        onCloseAttachmentDrawer={() => setAttachmentDrawerOpen(false)}
        effectiveTerminalShellSkin={effectiveTerminalShellSkin}
        remoteScreenshotPreview={remoteScreenshotPreview}
        onSaveRemoteScreenshot={() => {
          void handleSaveRemoteScreenshot();
        }}
        onDiscardRemoteScreenshot={closeRemoteScreenshotPreview}
        terminalDialog={terminalDialog}
        onCloseTerminalDialog={() => setTerminalDialog(null)}
      />
    </div>
  );
}

export const TerminalPage = ReactMemo(TerminalPageComponent, terminalPagePropsEqual);
