// @policy-table
import { memo as ReactMemo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Capacitor } from '@capacitor/core';
import { useTerminalPipEligibility } from '../hooks/useTerminalPipEligibility';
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
import { WorkspaceFloatingWindowOverlay } from './WorkspaceFloatingWindowOverlay';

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
  terminalShellSkin = 'auto',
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
    quickBarEditorFocused,
    viewportWidth,
    currentLayoutViewportHeight,
    headerTopInsetPx,
    rawShellHeight,
    shellHeight,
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
    ? (viewportWidth > 0 && currentLayoutViewportHeight > 0
      ? viewportWidth > currentLayoutViewportHeight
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
    activeSessionId: pane.tabs.find((tab) => tab.id === pane.activeTabId)?.sessionId || null,
    isActivePane: pane.id === workspace.activePaneId,
  }));
  const visiblePaneEntries = splitVisible || workspaceLayout
    ? workspacePanes.map((pane, paneIndex) => {
          const sessionId = pane.tabs.find((tab) => tab.id === pane.activeTabId)?.sessionId || null;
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
    const plan = TERMINAL_WORKSPACE_RESTORE_CHIPS.run(TERMINAL_WORKSPACE_RESTORE_TABLE, {
      workspaceId,
      workspaceEditing,
      restoredSnapshot: restoredWorkspaceRef.current,
      activePaneSessionId,
      interactiveSessionId: interactiveSession?.id ?? null,
      activeSessionId: activeSession?.id ?? null,
    });
    ((plan.nextSnapshot) ? (() => { restoredWorkspaceRef.current = plan.nextSnapshot; })() : undefined);
    ((plan.switchSessionId) ? (() => { onSwitchSession(plan.switchSessionId); })() : undefined);
  }, [activePaneSessionId, activeSession?.id, interactiveSession, onSwitchSession, workspaceId, workspaceEditing]);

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

  useEffect(() => {
return (!pendingPaneAttachIntent) ? (() => {
      return;
    })() : (() => {
const decision = decideTerminalPaneAttach({
      intent: pendingPaneAttachIntent,
      appliedNonce: appliedPaneAttachIntentNonceRef.current,
      knownSessionIds: new Set(sessions.map((session) => session.id)),
      workspacePaneIds: workspace.panes.map((pane) => pane.id),
    });
return (decision.disposition === 'skip-applied' || decision.disposition === 'wait-sessions') ? (() => {
      return;
    })() : (() => {
((decision.markNonceApplied) ? (() => {
      appliedPaneAttachIntentNonceRef.current = pendingPaneAttachIntent.nonce;
    })() : undefined);
return (decision.disposition === 'reject-invalid') ? (() => {
      console.error('[TerminalPage] Refused pane-attach intent without explicit sessionIds/paneId.', pendingPaneAttachIntent);
      onPaneAttachIntentApplied?.(pendingPaneAttachIntent);
      return;
    })() : (decision.disposition === 'reject-missing-pane') ? (() => {
      console.error('[TerminalPage] Refused pane-attach intent because target pane does not exist.', {
        paneId: decision.normalizedPaneId,
        workspacePaneIds: workspace.panes.map((pane) => pane.id),
        sessionIds: decision.normalizedSessionIds,
      });
      onPaneAttachIntentApplied?.(pendingPaneAttachIntent);
      return;
    })() : (() => {
attachSessionsToPane(decision.normalizedSessionIds, decision.normalizedPaneId);
onPaneAttachIntentApplied?.(pendingPaneAttachIntent);
})();
})();
})();
}, [attachSessionsToPane, onPaneAttachIntentApplied, pendingPaneAttachIntent, sessions, workspace.panes]);

  useLayoutEffect(() => {
return (!onLiveSessionIdsChange) ? (() => {
      previousLivePaneSessionIdsKeyRef.current = livePaneSessionIdsKey;
      return;
    })() : (previousLivePaneSessionIdsKeyRef.current === livePaneSessionIdsKey) ? (() => {
      return;
    })() : (() => {
previousLivePaneSessionIdsKeyRef.current = livePaneSessionIdsKey;
onLiveSessionIdsChange(livePaneSessionIds);
})();
}, [livePaneSessionIds, livePaneSessionIdsKey, onLiveSessionIdsChange]);

  useEffect(() => {
    return () => {
      previousLivePaneSessionIdsKeyRef.current = '';
      onLiveSessionIdsChange?.([]);
    };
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
return (!targetSessionId) ? (() => {
      return;
    })() : (() => {
const targetSession = sessionsRef.current.find((session) => session.id === targetSessionId);
return (!targetSession) ? (() => {
      return;
    })() : (() => {
onRequestScheduleList?.(targetSessionId);
setScheduleComposerTarget({
      sessionId: targetSession.id,
      sessionName: targetSession.sessionName,
      nonce: Date.now(),
      seedText: text,
    });
})();
})();
}, [onRequestScheduleList, terminalActionSessionId]);

  useEffect(() => {
    emitTerminalUiIntent({ kind: 'terminal-page-visibility', visible: true });
    return () => {
      emitTerminalUiIntent({ kind: 'terminal-page-visibility', visible: false });
    };
  }, []);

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
    ((route.action === 'switch-pane-tab' && route.targetSessionId) ? (() => {
      const targetPane = splitActive ? findPaneForSession(route.targetSessionId) : null;
      ((splitActive && targetPane) ? (() => {
        switchTabInPane(targetPane.id, `tab-${route.targetSessionId}`);
      })() : undefined);
      onSwitchSession(route.targetSessionId);
    })() : undefined);
  }, [findPaneForSession, getPaneSessionIds, onSwitchSession, switchTabInPane, workspaceLayout]);

  const onOpenConnections = useCallback(() => openConnections(), [openConnections]);
  const handleStreamExit = useCallback(() => openConnections('stream'), [openConnections]);

  const handleRemoteWindowOverlayOpenStateChange = useCallback((open: boolean) => {
    ((open) ? (() => {
      hideTerminalInputForRemoteWindow();
    })() : undefined);
  }, [hideTerminalInputForRemoteWindow]);

  const handleRemoteWindowBodySubscriptionSuppressedChange = useCallback((suppressed: boolean) => {
return (workspaceLayout && suppressed) ? (() => { return; })() : (() => {
onActiveBodySubscriptionSuppressedChange?.(suppressed);
})();
}, [onActiveBodySubscriptionSuppressedChange, workspaceLayout]);

  const handleRemoteWindowInputContextChange = useCallback((context: RemoteWindowInputContext | null) => {
    remoteWindowInputContextRef.current = context;
    remoteWindowInputDebugRef.current = {
      ...remoteWindowInputDebugRef.current,
      ...projectRemoteWindowInputDebugContext(context),
    };
    setRemoteWindowInputContext(context);
  }, []);

  useLayoutEffect(() => {
return (!workspaceId) ? (() => { return; })() : (() => {
handleRemoteWindowInputContextChange(null);
handleRemoteWindowBodySubscriptionSuppressedChange(false);
})();
}, [workspaceId, workspace.activePaneId, handleRemoteWindowInputContextChange, handleRemoteWindowBodySubscriptionSuppressedChange]);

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
    resetKeyboardForSessionChange(terminalActionSessionId);
  }, [resetKeyboardForSessionChange, terminalActionSessionId]);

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
  const effectiveKeyboardLiftPx = resolveKeyboardLiftPx(
    keyboardInset, shellHeight, isAndroid ? keyboardViewportAlreadyResized : undefined,
  );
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

  const quickBarNode = useTerminalPageQuickBarNode({
    renderQuickBar,
    terminalActionSessionBackend: terminalActionSession?.terminalBackend,
    terminalActionSessionId,
    remoteWindowInputContext,
    handleQuickBarRemoteKeyboardInput,
    handleRemoteClipboard,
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

  const effectiveStreamSession = streamSession ?? activeSession;
  const effectiveStreamSessionId = effectiveStreamSession?.id ?? uiSessionId;
  const reportStreamSurface = useTerminalPipEligibility({
    blocked: Boolean(pipBlocked || !renderTerminalShell || sessionPickerDebugMode
      || attachmentDrawerOpen || scheduleOpen || terminalDialog
      || remoteScreenshotPreview || debugOverlayVisible),
    tui: !fileTransferOpen && !streamSession && !pendingStreamLaunchIntent ? uiSession : null,
  });
  const sharedRemoteWindowSlotProps = {
    onPipSurfaceChange: reportStreamSurface,
    onExplicitClose: handleStreamExit,
    onChangeHostOrTarget: onOpenConnections ? () => onOpenConnections() : undefined,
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
      onRemoteClipboard: handleRemoteClipboard,
      onSessionDraftSend: handleQuickBarSessionDraftSend,
      sessionDraft: '',
      onSessionDraftChange: () => {},
    }) : undefined,
  };

  const [visiblePreviewPaneIds, setVisiblePreviewPaneIds] = useState<ReadonlySet<string>>(() => new Set());
  const [floatingTarget, setFloatingTarget] = useState<{
    workspaceId: string;
    paneId: string;
    title: string;
    sourceAspect?: number;
  } | null>(null);
  const [floatingMinimizedToOrb, setFloatingMinimizedToOrb] = useState(false);
  const pendingOrbRestoreRef = useRef<{ workspaceId: string; paneId: string } | null>(null);
  const floatingPaneId = floatingTarget?.paneId ?? null;
  const resolveActivePaneFloatingTarget = () => {
    const activeEntry = stageEntriesRef.current.find((entry) => entry.pane.id === workspace.activePaneId)
      ?? stageEntriesRef.current[0]
      ?? null;
    const targetPaneId = activeEntry?.pane.id ?? workspace.activePaneId;
    const targetTitle = activeEntry?.title || activeEntry?.session?.title || targetPaneId;
    return {
      workspaceId: workspaceId || '',
      paneId: targetPaneId,
      title: targetTitle,
      sourceAspect: activeEntry?.sourceAspect,
    };
  };
  const stageEntriesRef = useRef<Array<{ pane: { id: string }; title?: string; session?: { title?: string } | null; sourceAspect?: number }>>([]);
  const handleToggleFloatingWindow = () => {
    setFloatingTarget((prev) => {
      setFloatingMinimizedToOrb(false);
      return prev ? null : resolveActivePaneFloatingTarget();
    });
  };
  const handleMinimizeActiveToOrb = () => {
    const currentWsId = workspaceId || '';
    const sameActiveOrb = Boolean(
      floatingMinimizedToOrb
      && floatingTarget
      && floatingTarget.workspaceId === currentWsId
      && floatingTarget.paneId === workspace.activePaneId,
    );
    ((sameActiveOrb) ? (() => {
      setFloatingTarget(null);
      setFloatingMinimizedToOrb(false);
    })() : (() => {
      const nextTarget = resolveActivePaneFloatingTarget();
      setFloatingTarget(nextTarget);
      setFloatingMinimizedToOrb(true);
      const neighborTab = workspaceTabs?.find((tab) => tab.id !== currentWsId) ?? null;
      ((neighborTab && onWorkspaceSelect) ? (() => {
        onWorkspaceSelect(neighborTab.id);
      })() : undefined);
    })());
  };
  const handleRestoreFromOrb = (targetPaneId: string) => {
    const target = floatingTarget;
    const targetWsId = target?.workspaceId ?? (workspaceId || '');
    const paneToActivate = target?.paneId ?? targetPaneId;
    setFloatingTarget(null);
    setFloatingMinimizedToOrb(false);
    ((targetWsId && targetWsId !== (workspaceId || '') && onWorkspaceSelect) ? (() => {
      pendingOrbRestoreRef.current = { workspaceId: targetWsId, paneId: paneToActivate };
      onWorkspaceSelect(targetWsId);
    })() : (() => {
      activatePaneAndSession(paneToActivate);
    })());
  };
  useEffect(() => {
    const pending = pendingOrbRestoreRef.current;
    ((pending && pending.workspaceId === (workspaceId || '')) ? (() => {
      pendingOrbRestoreRef.current = null;
      activatePaneAndSession(pending.paneId);
    })() : undefined);
  }, [activatePaneAndSession, workspaceId]);
  const {
    quad,
    splitTree: adaptiveSplitTree,
    panePlatform,
    tabs,
    stageEntries,
    onPreviewRailAdd,
    onPreviewRailReorder,
  } = useTerminalWorkspaceStageProjection({
    floatingWindowActive: Boolean(floatingPaneId && !floatingMinimizedToOrb),
    onToggleFloatingWindow: handleToggleFloatingWindow,
    floatingOrbActive: Boolean(floatingTarget && floatingMinimizedToOrb),
    onMinimizeToOrb: handleMinimizeActiveToOrb,
    workspace,
    workspaceId,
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
    viewportHeight: currentLayoutViewportHeight,
    currentMaxSplitCount,
    sessions,
    activeSessionId: activeSession?.id || null,
    pendingStreamLaunchIntent,
    sharedRemoteWindowSlotProps,
    renderRemoteWindow,
    onRequestRemoteWindowStreamStart,
    onPrepareStreamHost,
    onWorkspaceLayoutChange,
    onWorkspaceSelect,
    onWorkspaceAdd,
    onAddWorkspaceContent,
    onEditWorkspace,
    onWorkspaceClose,
    onWorkspaceExit,
    onWorkspaceAutoRestore,
    onOpenSettings,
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
      {remoteWindowInputNotice ? (
        <RemoteWindowInputNoticeBanner
          notice={remoteWindowInputNotice}
          headerTopInsetPx={headerTopInsetPx}
          hasRemoteWindowInputContext={Boolean(remoteWindowInputContext)}
        />
      ) : null}
      {renderTerminalShell ? renderTerminalShell({
        networkBanner: {
          connectionIssueVisible,
          activeSessionState: uiSession?.state,
          activeSessionLastError: uiSession?.lastError,
          authFailure: connectionAuthFailure,
          onOpenSettings,
        },
        reconnectDialog: {
          visible: reconnectDialogVisible,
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
        renderResourceFileBrowser={(open) => (fileBrowserSessionPort && renderFileBrowser ? renderFileBrowser({
          open,
          remoteCwd: fileTransferRemoteCwd,
          mode: fileTransferMode,
          embedded: true,
          daemonFileScopeId: fileBrowserSessionPort.daemonFileScopeId,
          fileTransferRuntime: fileBrowserSessionPort.fileTransferRuntime,
          onFileTransferStateChange: fileBrowserSessionPort.onFileTransferStateChange,
          terminalShellSkin: effectiveTerminalShellSkin,
          onClose: () => setFileTransferOpen(false),
          sendJson: fileBrowserSessionPort.sendJson,
          onFileTransferMessage: fileBrowserSessionPort.onFileTransferMessage,
        }) : null)}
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
      {(() => {
        stageEntriesRef.current = stageEntries;
        const overlayEntries = stageEntries.map((entry) => ({
          paneId: entry.pane.id,
          title: entry.title || entry.session?.title || entry.pane.id,
          sourceAspect: entry.sourceAspect,
          renderPreview: entry.renderRailPreview,
        }));
        const hasLiveEntry = Boolean(floatingTarget && overlayEntries.some((entry) => entry.paneId === floatingTarget.paneId));
        const shouldRenderOverlay = Boolean(floatingTarget && (floatingMinimizedToOrb || hasLiveEntry));
        const effectiveEntries = hasLiveEntry || !floatingTarget
          ? overlayEntries
          : [
              {
                paneId: floatingTarget.paneId,
                title: floatingTarget.title,
                sourceAspect: floatingTarget.sourceAspect,
              },
              ...overlayEntries,
            ];
        return (shouldRenderOverlay && floatingTarget) ? (
          <WorkspaceFloatingWindowOverlay
            entries={effectiveEntries}
            floatingPaneId={floatingTarget.paneId}
            minimizedToOrb={floatingMinimizedToOrb}
            viewportWidth={viewportWidth}
            viewportHeight={currentLayoutViewportHeight}
            onSelectFloatingPane={(paneId) => {
              const matched = stageEntries.find((entry) => entry.pane.id === paneId);
              setFloatingTarget({
                workspaceId: workspaceId || '',
                paneId,
                title: matched?.title || matched?.session?.title || paneId,
                sourceAspect: matched?.sourceAspect,
              });
            }}
            onToggleMinimizedToOrb={setFloatingMinimizedToOrb}
            onRestoreFromOrb={handleRestoreFromOrb}
            onPromoteToMain={(paneId) => {
              activatePaneAndSession(paneId);
              setFloatingTarget(null);
              setFloatingMinimizedToOrb(false);
            }}
            onCloseFloating={() => {
              setFloatingTarget(null);
              setFloatingMinimizedToOrb(false);
            }}
          />
        ) : null;
      })()}
    </div>
  );
}

export const TerminalPage = ReactMemo(TerminalPageComponent, terminalPagePropsEqual);
