import { memo as ReactMemo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Capacitor } from '@capacitor/core';
import { createSessionViewportModeStore } from '../lib/session-viewport-mode-store';
import { SessionScheduleSheet } from '../components/terminal/SessionScheduleSheet';
import { AttachmentDrawer } from '../components/terminal/AttachmentDrawer';
import { ResourceBottomSheet } from '../components/terminal/ResourceBottomSheet';
import { RemoteScreenshotSheet } from '../components/terminal/RemoteScreenshotSheet';
import { TerminalHeader } from '../components/terminal/TerminalHeader';
import { AmbientButton } from '../components/ambient';
import {
  resolveTerminalSessionGroupActiveSessionProjection,
  resolveTerminalSessionGroupSlotIds,
  terminalPageHeaderSessionUiKey,
  terminalPageHeaderSessionsUiKey,
  terminalSessionGroupSlotIdsEqual,
  toTerminalTabChromeItem,
} from './terminal-page-helpers';
import {
  resolveTerminalQuickBarCapabilityProjection,
  TERMINAL_PORTRAIT_STAGE_TOP_OFFSET_PX,
} from './terminal-page-status-helpers';
import type {
  RemoteWindowInputContext,
} from '../lib/plugin-remote-window/remote-window-contract';
import { TabManagerSheet } from '../components/terminal/TabManagerSheet';
import { ZtermDialog } from '../components/terminal/ZtermDialog';
import type {
  TerminalShellUiSlot,
} from '../lib/plugin-terminal-shell/terminal-shell-contract';
import { useSessionViewportModeSnapshot } from '../lib/session-viewport-mode-store';
import { getTwoFingerWheelDebugSnapshot } from '../lib/two-finger-wheel-debug-store';
import {
  toTerminalDebugSessionProjection,
  type TerminalDebugOverlayProps,
} from '../lib/plugin-debug-console/debug-console-contract';
import { useTerminalPageCopyRuntime } from './useTerminalPageCopyRuntime';
import { useTerminalRemoteWindowDebug } from './useTerminalRemoteWindowDebug';
import { useTerminalDrawerProjection } from './useTerminalDrawerProjection';
import { useTerminalDrawerActions } from './useTerminalDrawerActions';
import { useTerminalRemoteScreenshotDomain } from './useTerminalRemoteScreenshotDomain';
import { useTerminalSessionPreviewDomain } from './useTerminalSessionPreviewDomain';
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
import { useTerminalDrawerSessionList } from './useTerminalDrawerSessionList';
import {
  terminalPagePropsEqual,
  type DrawerRemoteSessionTarget,
  type ScheduleComposerTarget,
  type TerminalPageProps,
} from './terminal-page-types';
import { getBrowserStorage } from '../lib/browser-storage';
import { resolveTerminalFontSizePx } from '../lib/bridge-settings';
import {
  resolveEffectiveTerminalShellSkin,
  resolveNextTerminalShellBoundaryDelayMs,
  resolveTerminalRendererThemeForSkin,
} from '../lib/terminal-shell-skin';
import { registerClientDebugSnapshotSource } from '../lib/client-debug-snapshot';
import { runtimeDebug } from '../lib/runtime-debug';
import { useTerminalWorkspace } from '../hooks/useTerminalWorkspace';
import {
  resolveTerminalLayoutProfile,
  resolveTerminalSessionGroupLayoutAxis,
} from '../lib/terminal-layout-profile';
import { resolveTerminalOrientation } from '../lib/terminal-viewport-metrics';
import {
  resolveTerminalBottomChromeLiftPx,
  resolveKeyboardLiftPx,
  resolveLayoutViewportHeight,
  resolveTerminalHeaderTopInsetPx,
} from './terminal-keyboard-lift';
import {
  resolveTerminalSessionGroupSlotReplacement,
  resolveTerminalSessionGroupViewportProjection,
  type TerminalSessionGroupSlotIds,
  type TerminalSessionGroupSlotName,
} from '../lib/session-group-viewport';
export {
  resolveTerminalSessionGroupSlotReplacement,
  resolveTerminalSessionGroupViewportSlots,
  resolveTerminalSessionGroupViewportProjection,
} from '../lib/session-group-viewport';
import type {
  Session,
  TerminalViewportChangeHandler,
} from '../lib/types';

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

// Keep explicit contract type reference for architecture boundary truth.
type _TerminalShellContractCheck = TerminalShellUiSlot;
void (undefined as unknown as _TerminalShellContractCheck);

function TerminalPageComponent({
  appForegroundActive = true,
  sessions,
  sessionGroups = [],
  activeSession,
  getSessionDebugMetrics,
  getSessionTraversalDiagnostics,
  sessionBufferStore = null,
  inputResetEpochBySession,
  followResetEpoch = 0,
  onSwitchSession,
  onMoveSession,
  onRenameSession,
  onRenameRemoteSession,
  onCloseSession,
  onForceRelaySession,
  onUseAutoSession,
  onUseWebSocketSession,
  renderDebugConsole,
  renderSessionDrawer,
  renderFileBrowser,
  renderRemoteWindow,
  openRemoteWindowInResourceDrawer = false,
  renderQuickBar,
  renderTerminalShell,
  onOpenConnections,
  onOpenQuickTabPicker,
  onOpenDrawerRemoteSession,
  onCloseDrawerRemoteSession,
  relayDevices = [],
  serverIdentityAliasInputs = [],
  sessionPickerDebugMode = null,
  pendingPaneAttachIntent = null,
  onPaneAttachIntentApplied,
  pendingStreamLaunchIntent = null,
  onStreamLaunchIntentConsumed,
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
  onRequestRemoteWindowTargets,
  onRequestRemoteWindowStreamStart,
  onUpdateRemoteWindowStreamQuality,
  onSetRemoteWindowBrowserUserAgent,
  onUpdateRemoteWindowFocus,
  onStopRemoteWindowStream,
  onCloseRemoteWindowStream,
  onSendRemoteWindowInput,
  onResizeRemoteWindowTarget,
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
  terminalSessionGroupLayoutMode = 'auto',
  onTerminalWidthModeChange,
  resolveFileBrowserSessionPort,
  onAuditRemoteSessions,
  shortcutSmartSort,
  shortcutFrequencyMap,
  onShortcutUse,
  sessionDrawerFilterConfig,
  onSessionDrawerFilterConfigChange,
}: TerminalPageProps) {
  const isAndroid = Capacitor.getPlatform() === 'android';
  const [terminalShellNow, setTerminalShellNow] = useState(() => new Date());
  const effectiveTerminalShellSkin = resolveEffectiveTerminalShellSkin(terminalShellSkin, terminalShellNow);
  const effectiveTerminalThemeId = resolveTerminalRendererThemeForSkin(
    terminalThemeId,
    effectiveTerminalShellSkin,
  );
  useEffect(() => {
    if (terminalShellSkin && terminalShellSkin !== 'auto') {
      return;
    }
    let boundaryTimer: number | null = null;
    const scheduleBoundary = () => {
      const now = new Date();
      setTerminalShellNow(now);
      boundaryTimer = window.setTimeout(
        scheduleBoundary,
        resolveNextTerminalShellBoundaryDelayMs(now) + 50,
      );
    };
    scheduleBoundary();
    return () => {
      if (boundaryTimer !== null) {
        window.clearTimeout(boundaryTimer);
      }
    };
  }, [terminalShellSkin]);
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
    terminalKeyboardRequestedRef,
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
  const [sessionDrawerOpen, setSessionDrawerOpen] = useState(false);
  const previousSessionDrawerOpenRef = useRef(false);
  useEffect(() => {
    const wasOpen = previousSessionDrawerOpenRef.current;
    previousSessionDrawerOpenRef.current = sessionDrawerOpen;
    if (!wasOpen && sessionDrawerOpen) {
      void Promise.resolve(onAuditRemoteSessions?.('drawer-open')).catch((error) => {
        console.error('[TerminalPage] Failed to audit remote session truth on drawer open:', error);
      });
    }
  }, [onAuditRemoteSessions, sessionDrawerOpen]);
  const [drawerCloseDialog, setDrawerCloseDialog] = useState<{
    sessionId: string;
    sessionName: string;
    title: string;
    target: DrawerRemoteSessionTarget;
    busy: boolean;
  } | null>(null);
  // Render-side projection only; the source of truth for the actual backend is
  // `drawerCloseDialog.target.terminalBackend`. We keep a derived label here so
  // the confirm-close dialog can surface the right backend to the user without
  // the drawer needing to know the catalog target's backend.
  const drawerCloseDialogBackendLabel = drawerCloseDialog?.target.terminalBackend === 'herdr'
    ? 'Herdr'
    : 'tmux';
  const [terminalDialog, setTerminalDialog] = useState<{
    tone: 'info' | 'success' | 'warning' | 'error';
    title: string;
    message: string;
    detail?: string;
  } | null>(null);
  const [sessionDrawerDebug, setSessionDrawerDebug] = useState({
    lastEvent: '-',
    eventSeq: 0,
    callbackSeq: 0,
    pageCallbackSeq: 0,
  });
  const [tabManagerOpen, setTabManagerOpen] = useState(false);
  const [tabManagerScopePaneId, setTabManagerScopePaneId] = useState<string | null>(null);
  const [scheduleComposerTarget, setScheduleComposerTarget] = useState<ScheduleComposerTarget | null>(null);
  const [remoteWindowQuickBarSuppressed, setRemoteWindowQuickBarSuppressed] = useState(false);
  const [debugOverlayVisible, setDebugOverlayVisible] = useState(false);
  const [absoluteLineNumbersVisible, setAbsoluteLineNumbersVisible] = useState(false);
  const [sessionGroupSlotIds, setSessionGroupSlotIds] = useState<TerminalSessionGroupSlotIds>(() => ({
    top: null,
    center: activeSession?.id || null,
    bottom: null,
  }));
  const [sessionGroupFocusSlot, setSessionGroupFocusSlot] = useState<TerminalSessionGroupSlotName>('center');
  const landscape = typeof window !== 'undefined' ? resolveTerminalOrientation() === 'landscape' : false;
  const portraitSessionDrawerEnabled = !landscape;
  const sessionViewportModeStoreRef = useRef(createSessionViewportModeStore());
  const [debugOverlayPos, setDebugOverlayPos] = useState({ x: -1, y: -1 }); // -1 means use defaults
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

  const sessionGroupLayoutAxis = resolveTerminalSessionGroupLayoutAxis({
    viewportWidth,
    viewportHeight: shellHeight,
    landscape,
    mode: terminalSessionGroupLayoutMode,
  });

  const {
    workspace,
    splitAvailable,
    splitVisible,
    activePaneSessionId,
    currentMaxSplitCount,
    findPaneForSession,
    getPaneSessionIds,
    setSplitCount,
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
  const visiblePaneEntries = splitVisible
    ? workspacePanes.map((pane, paneIndex) => {
          const sessionId = pane.tabs.find((tab) => tab.id === pane.activeTabId)?.sessionId || null;
          const session = sessionId ? sessions.find((candidate) => candidate.id === sessionId) || null : null;
          return { pane, paneIndex, session };
        })
    : [];
  const activePaneGroup = splitVisible
    ? paneGroups.find((group) => group.paneId === workspace.activePaneId) || null
    : null;
  const interactiveSessionId = splitVisible
    ? (activePaneGroup?.activeSessionId || null)
    : (activeSession?.id || activePaneSessionId);
  const interactiveSession = interactiveSessionId
    ? sessions.find((session) => session.id === interactiveSessionId) || null
    : null;
  const uiSession = splitVisible ? interactiveSession : (interactiveSession || activeSession || null);

  const handleCopyRuntimeSwitchSession = useCallback((sessionId: string) => {
    onSwitchSession?.(sessionId);
  }, [onSwitchSession]);
  const handleCopyRuntimeSetActivePane = useCallback((paneId: string) => {
    setActivePane(paneId);
  }, [setActivePane]);
  const copyRuntime = useTerminalPageCopyRuntime({
    uiSessionId: uiSession?.id || null,
    activeSessionId: activeSession?.id || null,
    splitVisible,
    findPaneForSession,
    onSwitchSession: handleCopyRuntimeSwitchSession,
    setActivePane: handleCopyRuntimeSetActivePane,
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
  const effectiveSessionGroupSlotIds = useMemo(() => resolveTerminalSessionGroupSlotIds({
    slots: sessionGroupSlotIds,
    sessions,
    centerSessionId: uiSessionId,
  }), [sessionGroupSlotIds, sessions, uiSessionId]);
  const sessionGroupViewportProjection = useMemo(() => resolveTerminalSessionGroupViewportProjection(
    effectiveSessionGroupSlotIds,
    sessionGroupFocusSlot,
  ), [effectiveSessionGroupSlotIds, sessionGroupFocusSlot]);
  const resolveSessionGroupSlot = useCallback((sessionId: string): TerminalSessionGroupSlotName | null => {
    if (effectiveSessionGroupSlotIds.top === sessionId) {
      return 'top';
    }
    if (effectiveSessionGroupSlotIds.center === sessionId) {
      return 'center';
    }
    if (effectiveSessionGroupSlotIds.bottom === sessionId) {
      return 'bottom';
    }
    return null;
  }, [effectiveSessionGroupSlotIds]);
  const sessionGroupViewportSlotSessions = useMemo(() => ({
    slots: {
      top: sessionGroupViewportProjection.slots.top
        ? sessions.find((session) => session.id === sessionGroupViewportProjection.slots.top) || null
        : null,
      center: sessionGroupViewportProjection.slots.center
        ? sessions.find((session) => session.id === sessionGroupViewportProjection.slots.center) || null
        : null,
      bottom: sessionGroupViewportProjection.slots.bottom
        ? sessions.find((session) => session.id === sessionGroupViewportProjection.slots.bottom) || null
        : null,
    },
    visible: sessionGroupViewportProjection.visible,
  }), [sessionGroupViewportProjection, sessions]);
  const renderedPaneSessions = useMemo(() => (
    splitVisible
      ? visiblePaneEntries
          .map((entry) => entry.session)
          .filter((session): session is Session => Boolean(session))
      : (interactiveSession ? [interactiveSession] : [])
  ), [interactiveSession, splitVisible, visiblePaneEntries]);
  const headerSessionsUiKey = useMemo(() => terminalPageHeaderSessionsUiKey(sessions), [sessions]);
  const activeHeaderSessionUiKey = useMemo(() => terminalPageHeaderSessionUiKey(interactiveSession), [interactiveSession]);
  const chromeSessions = useMemo(() => sessions.map(toTerminalTabChromeItem), [headerSessionsUiKey]);
  const activeChromeSession = useMemo(() => (
    interactiveSession ? toTerminalTabChromeItem(interactiveSession) : null
  ), [activeHeaderSessionUiKey, interactiveSession]);
  const {
    resolvedSessionDrawerFilterConfig,
    drawerRemoteSessions,
    drawerHosts,
    drawerHostSummaries,
  } = useTerminalDrawerProjection({
    relayDevices,
    serverIdentityAliasInputs,
    sessionDrawerFilterConfig,
    sessions,
    activeSession,
    renderedPaneSessions,
    sessionGroups,
    resolveSessionGroupSlot,
  });
  const drawerRemoteSessionsRef = useRef(drawerRemoteSessions);
  drawerRemoteSessionsRef.current = drawerRemoteSessions;
  const switchSessionFromChromeBridge = useCallback((sessionId: string) => {
    handleSwitchSessionFromChromeRef.current(sessionId);
  }, []);
  const {
    sessionPreviewOpen,
    sessionPreviewLattice,
    sessionPreviewFocus,
    sessionPreviewSideEdge,
    sessionPreviewFocusSession,
    sessionPreviewCandidates,
    livePaneSessionIds,
    handleOpenSessionPreview,
    handleCancelSessionPreview,
    handleSetSessionPreviewCell,
    handleAssignFocusCellFromDrawer,
    handleClearSessionPreviewCell,
    handlePreviewFocusChange,
    handleCyclePreviewSession,
    handlePinchVerticalCwdStep,
  } = useTerminalSessionPreviewDomain({
    sessions,
    activeSession,
    uiSessionId,
    renderedPaneSessions,
    viewportWidth,
    currentLayoutViewportHeight,
    terminalFontSize,
    keyboardInset,
    terminalKeyboardRequestedRef,
    effectiveSessionGroupSlotIds,
    sessionGroupFocusSlot,
    setSessionGroupSlotIds,
    setSessionGroupFocusSlot,
    drawerRemoteSessionsRef,
    drawerRemoteSessionsItems: drawerRemoteSessions.items,
    onOpenDrawerRemoteSession,
    onSwitchSessionFromChrome: switchSessionFromChromeBridge,
    showDialog: setTerminalDialog,
  });
  const sessionDrawerGestureEnabled = portraitSessionDrawerEnabled || sessionPreviewOpen;
  useLayoutEffect(() => {
    if (sessionPreviewOpen) {
      return;
    }
    const projection = resolveTerminalSessionGroupActiveSessionProjection({
      slots: sessionGroupSlotIds,
      sessions,
      activeSessionId: uiSessionId,
    });
    if (!projection) {
      return;
    }
    if (!terminalSessionGroupSlotIdsEqual(sessionGroupSlotIds, projection.slots)) {
      setSessionGroupSlotIds(projection.slots);
    }
    if (sessionGroupFocusSlot !== projection.focusSlot) {
      setSessionGroupFocusSlot(projection.focusSlot);
    }
  }, [sessionGroupFocusSlot, sessionGroupSlotIds, sessionPreviewOpen, sessions, uiSessionId]);
  const terminalActionSessionId = sessionPreviewOpen && sessionPreviewFocusSession
    ? sessionPreviewFocusSession.id
    : uiSessionId;
  const terminalActionSession = terminalActionSessionId
    ? sessions.find((session) => session.id === terminalActionSessionId) || null
    : null;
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
  const {
    drawerNonHiddenSessions,
    drawerSessions,
    drawerUnfilteredSessionCount,
    drawerEffectiveHostSummaries,
  } = useTerminalDrawerSessionList({
    sessions,
    activeSession,
    renderedPaneSessions,
    drawerRemoteSessions,
    drawerHosts,
    drawerHostSummaries,
    resolvedSessionDrawerFilterConfig,
    resolveSessionGroupSlot,
    portraitSessionDrawerEnabled,
    sessionDrawerOpen,
    setSessionDrawerOpen,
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
    activeSessionIdRef.current = sessionPreviewOpen
      ? terminalActionSessionId
      : (interactiveSession?.id || null);
  }, [interactiveSession?.id, sessionPreviewOpen, terminalActionSessionId]);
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
    getPendingAttachmentCount,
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
    if (!sessionDrawerGestureEnabled && sessionDrawerOpen) {
      setSessionDrawerOpen(false);
    }
  }, [sessionDrawerGestureEnabled, sessionDrawerOpen]);

  useEffect(() => {
    setSessionDrawerOpen(false);
  }, [interactiveSession?.id]);

  useEffect(() => {
    if (!pendingPaneAttachIntent) {
      return;
    }
    if (appliedPaneAttachIntentNonceRef.current === pendingPaneAttachIntent.nonce) {
      return;
    }
    const normalizedSessionIds = [...new Set(pendingPaneAttachIntent.sessionIds.map((sessionId) => sessionId.trim()).filter(Boolean))];
    const normalizedPaneId = pendingPaneAttachIntent.paneId.trim();
    if (normalizedSessionIds.length === 0 || !normalizedPaneId) {
      console.error('[TerminalPage] Refused pane-attach intent without explicit sessionIds/paneId.', pendingPaneAttachIntent);
      appliedPaneAttachIntentNonceRef.current = pendingPaneAttachIntent.nonce;
      onPaneAttachIntentApplied?.(pendingPaneAttachIntent);
      return;
    }
    const knownSessionIds = new Set(sessions.map((session) => session.id));
    const allSessionsPresent = normalizedSessionIds.every((sessionId) => knownSessionIds.has(sessionId));
    const paneExists = workspace.panes.some((pane) => pane.id === normalizedPaneId);
    if (!paneExists) {
      console.error('[TerminalPage] Refused pane-attach intent because target pane does not exist.', {
        paneId: normalizedPaneId,
        workspacePaneIds: workspace.panes.map((pane) => pane.id),
        sessionIds: normalizedSessionIds,
      });
      appliedPaneAttachIntentNonceRef.current = pendingPaneAttachIntent.nonce;
      onPaneAttachIntentApplied?.(pendingPaneAttachIntent);
      return;
    }
    if (!allSessionsPresent) {
      return;
    }
    appliedPaneAttachIntentNonceRef.current = pendingPaneAttachIntent.nonce;
    attachSessionsToPane(normalizedSessionIds, normalizedPaneId);
    onPaneAttachIntentApplied?.(pendingPaneAttachIntent);
  }, [attachSessionsToPane, onPaneAttachIntentApplied, pendingPaneAttachIntent, sessions, workspace.panes]);

  useLayoutEffect(() => {
    if (!onLiveSessionIdsChange) {
      previousLivePaneSessionIdsKeyRef.current = livePaneSessionIdsKey;
      return;
    }
    if (previousLivePaneSessionIdsKeyRef.current === livePaneSessionIdsKey) {
      return;
    }
    previousLivePaneSessionIdsKeyRef.current = livePaneSessionIdsKey;
    onLiveSessionIdsChange(livePaneSessionIds);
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
    onQuickActionInput,
    onSessionDraftChange,
    onSessionDraftSend,
    recordRemoteWindowInputDebug,
  });

  const handleQuickBarOpenScheduleComposer = useCallback((text: string) => {
    const targetSessionId = terminalActionSessionId;
    if (!targetSessionId) {
      return;
    }
    const targetSession = sessionsRef.current.find((session) => session.id === targetSessionId);
    if (!targetSession) {
      return;
    }
    onRequestScheduleList?.(targetSessionId);
    setScheduleComposerTarget({
      sessionId: targetSession.id,
      sessionName: targetSession.sessionName,
      nonce: Date.now(),
      seedText: text,
    });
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
    if (sessionDrawerGestureEnabled && direction === 'previous') {
      setSessionDrawerDebug((current) => ({
        ...current,
        lastEvent: 'page:drawer-open',
        eventSeq: current.eventSeq + 1,
      }));
      setSessionDrawerOpen(true);
      return;
    }
    const currentSplitVisible = splitVisibleRef.current;
    const currentSessions = sessionsRef.current;
    const currentActivePaneId = activePaneIdRef.current;
    const paneScopedSessions = currentSplitVisible
      ? getPaneSessionIds(currentActivePaneId)
          .map((paneSessionId) => currentSessions.find((session) => session.id === paneSessionId) || null)
          .filter((session): session is Session => Boolean(session))
      : currentSessions;
    const currentIndex = paneScopedSessions.findIndex((session) => session.id === sessionId);
    if (currentIndex < 0) {
      return;
    }
    const targetIndex = direction === 'previous' ? currentIndex - 1 : currentIndex + 1;
    const targetSession = paneScopedSessions[targetIndex] || null;
    if (!targetSession || targetSession.id === sessionId) {
      return;
    }
    const targetPane = currentSplitVisible ? findPaneForSession(targetSession.id) : null;
    if (currentSplitVisible && targetPane) {
      switchTabInPane(targetPane.id, `tab-${targetSession.id}`);
    }
    onSwitchSession(targetSession.id);
  }, [findPaneForSession, getPaneSessionIds, onSwitchSession, sessionDrawerGestureEnabled, switchTabInPane]);

  const launchedDirectStreamRef = useRef(false);
  useEffect(() => {
    if (pendingStreamLaunchIntent) {
      launchedDirectStreamRef.current = true;
    }
  }, [pendingStreamLaunchIntent]);

  const handleRemoteWindowOverlayOpenStateChange = useCallback((open: boolean) => {
    setRemoteWindowQuickBarSuppressed(open);
    if (open) {
      hideTerminalInputForRemoteWindow();
    }
  }, [hideTerminalInputForRemoteWindow]);

  const handleRemoteWindowExplicitClose = useCallback(() => {
    if (launchedDirectStreamRef.current) {
      launchedDirectStreamRef.current = false;
      onOpenConnections?.();
    }
  }, [onOpenConnections]);

  const handleRemoteWindowBodySubscriptionSuppressedChange = useCallback((suppressed: boolean) => {
    onActiveBodySubscriptionSuppressedChange?.(suppressed);
  }, [onActiveBodySubscriptionSuppressedChange]);

  const handleRemoteWindowInputContextChange = useCallback((context: RemoteWindowInputContext | null) => {
    remoteWindowInputContextRef.current = context;
    remoteWindowInputDebugRef.current = {
      ...remoteWindowInputDebugRef.current,
      ...projectRemoteWindowInputDebugContext(context),
    };
    setRemoteWindowInputContext(context);
  }, []);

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
    activeSessionId: sessionPreviewOpen ? terminalActionSessionId : (interactiveSession?.id || null),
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
  const effectiveKeyboardLiftPx = resolveKeyboardLiftPx(keyboardInset, shellHeight);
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
  const terminalStageTopPx = portraitSessionDrawerEnabled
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
  // Use a ref to hold the live snapshot lambda so the registration useEffect
  // never needs to re-run. The producer reads ref.current, which is kept fresh
  // every render. This decouples the snapshot source from all reactive deps,
  // stopping the 27-item useEffect dep chain that fires on every keyboard/tick change.
  const terminalPageSnapshotProducerRef = useRef<() => Record<string, unknown>>(() => ({}));
  terminalPageSnapshotProducerRef.current = () => ({
    activeSessionId: uiSessionId,
    activeSessionState: uiSession?.state || null,
    activeSessionRoute: {
      resolvedPath: uiSession?.resolvedPath || null,
      resolvedRelayTransport: uiSession?.resolvedRelayTransport || null,
      resolvedEndpoint: uiSession?.resolvedEndpoint || null,
      selectedIcePair: uiSession?.selectedIcePair || null,
      lastConnectStage: uiSession?.lastConnectStage || null,
      lastError: uiSession?.lastError || null,
    },
    sessionCount: sessions.length,
    splitVisible,
    layoutProfile,
    headerTopInsetPx,
    quickBarHeight,
    terminalChromeBottomPx,
    shellHeight,
    layoutViewportHeight: shellHeight,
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
    connectionIssueVisible,
    isAndroid,
    widthMode: terminalWidthMode,
  });
  useEffect(() => registerClientDebugSnapshotSource(
    'terminal-page',
    () => terminalPageSnapshotProducerRef.current(),
  ), []);
  const handleSetSplitCount = useCallback((count: number) => {
    setSplitCount(count);
  }, [setSplitCount]);

  const toggleSplitLayout = useCallback(() => {
    setSplitCount(splitVisible ? 1 : 2);
  }, [setSplitCount, splitVisible]);

  const cycleSecondaryPane = useCallback(() => {
    if (!splitVisible || workspace.panes.length < 2) {
      return;
    }
    const activePaneId = workspace.activePaneId;
    const passivePane = workspace.panes.find((pane) => pane.id !== activePaneId) || null;
    if (!passivePane || passivePane.tabs.length <= 1) {
      return;
    }
    const currentIndex = passivePane.tabs.findIndex((tab) => tab.id === passivePane.activeTabId);
    const nextIndex = (currentIndex + 1) % passivePane.tabs.length;
    const nextTab = passivePane.tabs[nextIndex];
    if (!nextTab) {
      return;
    }
    switchTabInPane(passivePane.id, nextTab.id);
  }, [splitVisible, switchTabInPane, workspace.activePaneId, workspace.panes]);

  const moveSessionToOtherPane = useCallback((sessionId: string) => {
    const pane = findPaneForSession(sessionId);
    if (!pane || workspace.panes.length < 2) {
      return;
    }
    const targetPane = workspace.panes.find((candidate) => candidate.id !== pane.id);
    if (!targetPane) {
      return;
    }
    assignSessionToPane(sessionId, targetPane.id);
  }, [assignSessionToPane, findPaneForSession, workspace.panes]);

  const activatePaneAndSession = useCallback((paneId: string) => {
    const normalizedPaneId = paneId.trim();
    if (!normalizedPaneId) {
      return;
    }
    const targetPane = workspace.panes.find((pane) => pane.id === normalizedPaneId) || null;
    if (!targetPane) {
      console.error('[TerminalPage] Refused to activate missing pane.', {
        paneId: normalizedPaneId,
        workspacePaneIds: workspace.panes.map((pane) => pane.id),
      });
      return;
    }
    const targetSessionId = targetPane.tabs.find((tab) => tab.id === targetPane.activeTabId)?.sessionId || null;
    setActivePane(normalizedPaneId);
    runtimeDebug('terminal.pane.activate', {
      paneId: normalizedPaneId,
      sessionId: targetSessionId,
      workspacePaneIds: workspace.panes.map((pane) => pane.id),
    });
    if (targetSessionId && targetSessionId !== activeSessionRef.current?.id) {
      onSwitchSession(targetSessionId);
    }
  }, [onSwitchSession, setActivePane, workspace.panes]);

  const handleSwitchSessionFromChrome = useCallback((sessionId: string) => {
    if (splitVisibleRef.current) {
      const targetPane = findPaneForSession(sessionId);
      if (!targetPane) {
        console.error('[TerminalPage] Refused to switch split tab without a pane owner.', {
          sessionId,
          workspacePaneIds: workspace.panes.map((pane) => pane.id),
        });
        return;
      }
      switchTabInPane(targetPane.id, `tab-${sessionId}`);
    }
    onSwitchSession(sessionId);
  }, [findPaneForSession, onSwitchSession, switchTabInPane, workspace.panes]);
  handleSwitchSessionFromChromeRef.current = handleSwitchSessionFromChrome;

  const activateSessionInViewportSlot = useCallback((sessionId: string) => {
    setSessionGroupSlotIds((current) => resolveTerminalSessionGroupSlotReplacement(
      current,
      sessionId,
      sessionGroupFocusSlot,
    ));
  }, [sessionGroupFocusSlot]);

  const handleActivateOpenSessionInViewport = useCallback((sessionId: string) => {
    activateSessionInViewportSlot(sessionId);
    handleSwitchSessionFromChrome(sessionId);
  }, [activateSessionInViewportSlot, handleSwitchSessionFromChrome]);

  const handleOpenSessionDrawer = useCallback(() => {
    setSessionDrawerOpen(true);
  }, []);

  const handleSelectSessionFromDrawer = useCallback((sessionId: string) => {
    if (sessionPreviewOpen) {
      handleAssignFocusCellFromDrawer(sessionId);
      setSessionDrawerOpen(false);
      return;
    }
    const remoteTarget = drawerRemoteSessionsRef.current.targets.get(sessionId);
    if (remoteTarget) {
      const openedSessionId = onOpenDrawerRemoteSession?.(remoteTarget.target, remoteTarget.sessionName);
      if (typeof openedSessionId === 'string' && openedSessionId.trim()) {
        activateSessionInViewportSlot(openedSessionId.trim());
      }
      setSessionDrawerOpen(false);
      return;
    }
    handleActivateOpenSessionInViewport(sessionId);
    setSessionDrawerOpen(false);
  }, [
    activateSessionInViewportSlot,
    handleActivateOpenSessionInViewport,
    handleAssignFocusCellFromDrawer,
    onOpenDrawerRemoteSession,
    sessionPreviewOpen,
  ]);

  const handleAssignSessionGroupSlot = useCallback((sessionId: string, slot: TerminalSessionGroupSlotName) => {
    setSessionGroupSlotIds((current) => {
      const next: TerminalSessionGroupSlotIds = {
        top: current.top === sessionId ? null : current.top,
        center: current.center === sessionId ? null : current.center,
        bottom: current.bottom === sessionId ? null : current.bottom,
      };
      next[slot] = sessionId;
      return next;
    });
    if (slot === 'center') {
      setSessionGroupFocusSlot('center');
      handleSwitchSessionFromChrome(sessionId);
    }
  }, [handleSwitchSessionFromChrome]);

  const SESSION_DRAWER_SELECTED_HOST_STORAGE_KEY = 'zterm:session-drawer-selected-host:v1';
  const [drawerSelectedHostKey, setDrawerSelectedHostKey] = useState<string | null>(() => {
    try {
      return getBrowserStorage()?.getItem(SESSION_DRAWER_SELECTED_HOST_STORAGE_KEY)?.trim() || null;
    } catch {
      return null;
    }
  });
  const {
    handleSelectDrawerHost,
    handleHideSessionFromDrawer,
    handleRestoreAllHiddenSessions,
    handleRestoreHiddenSessionFromDrawer,
    handleHideHostFromDrawer,
    handleRestoreHiddenHostFromDrawer,
    handleRestoreAllHiddenHosts,
    handleSessionDrawerFilterModeChange,
    handleCloseSessionFromDrawer,
    handleConfirmDrawerClose,
  } = useTerminalDrawerActions({
    selectedHostStorageKey: SESSION_DRAWER_SELECTED_HOST_STORAGE_KEY,
    setDrawerSelectedHostKey,
    resolvedSessionDrawerFilterConfig,
    onSessionDrawerFilterConfigChange,
    drawerUnfilteredItems: drawerRemoteSessions.unfilteredItems,
    drawerNonHiddenSessions,
    drawerCloseTargets: drawerRemoteSessions.closeTargets,
    drawerCloseDialog,
    setDrawerCloseDialog,
    setSessionDrawerOpen,
    setTerminalDialog,
    onCloseSession,
    onCloseDrawerRemoteSession,
  });

  const handleActivateSessionGroupSlot = useCallback((sessionId: string, sourceSlot?: TerminalSessionGroupSlotName) => {
    void sourceSlot;
    const fixedSlot = resolveSessionGroupSlot(sessionId);
    if (fixedSlot) {
      setSessionGroupFocusSlot(fixedSlot);
    }
    handleSwitchSessionFromChrome(sessionId);
  }, [handleSwitchSessionFromChrome, resolveSessionGroupSlot]);

  const handleOpenQuickTabPickerForPane = useCallback((paneId?: string, hostKey?: string, createOptions?: { sessionName?: string; cwd?: string; terminalBackend?: 'tmux' | 'herdr' }) => {
    if (paneId) {
      activatePaneAndSession(paneId);
    }
    setSessionDrawerDebug((current) => ({
      ...current,
      lastEvent: 'page:open-picker',
      eventSeq: current.eventSeq + 1,
      pageCallbackSeq: current.pageCallbackSeq + 1,
    }));
    onOpenQuickTabPicker(paneId, hostKey, createOptions);
  }, [activatePaneAndSession, onOpenQuickTabPicker]);

  const handleOpenQuickTabPickerFromDrawer = useCallback((hostKey?: string, createOptions?: { sessionName?: string; cwd?: string; terminalBackend?: 'tmux' | 'herdr' }) => {
    setSessionDrawerDebug((current) => ({
      ...current,
      lastEvent: 'page:drawer-callback',
      eventSeq: current.eventSeq + 1,
      callbackSeq: current.callbackSeq + 1,
    }));
    setSessionDrawerOpen(false);
    handleOpenQuickTabPickerForPane(splitVisible ? workspace.activePaneId : undefined, hostKey, createOptions);
  }, [handleOpenQuickTabPickerForPane, splitVisible, workspace.activePaneId]);

  // 抽屉调试事件节流：cap:start/cap:end 每次 touch 都会触发，直接 setState 会让
  // TerminalPage 全树 re-render（真机实测 swipe 一次列表 DOM 重建 2 轮 = 用户感知的
  // 抽屉狂闪）。只在上一次事件不同时才记录，且 DebugOverlay 关闭时不记录。
  const lastDrawerDebugEventRef = useRef<string | null>(null);
  const handleSessionDrawerDebugAddEvent = useCallback((eventName: string) => {
    if (!debugOverlayVisible) {
      lastDrawerDebugEventRef.current = eventName;
      return;
    }
    if (lastDrawerDebugEventRef.current === eventName) {
      return;
    }
    lastDrawerDebugEventRef.current = eventName;
    setSessionDrawerDebug((current) => ({
      ...current,
      lastEvent: eventName,
      eventSeq: current.eventSeq + 1,
    }));
  }, [debugOverlayVisible]);

  const handleCloseSessionDrawer = useCallback(() => {
    setSessionDrawerOpen(false);
  }, []);

  const handleOpenTabManager = useCallback((paneId?: string) => {
    setTabManagerScopePaneId(paneId || null);
    if (paneId) {
      activatePaneAndSession(paneId);
    }
    setTabManagerOpen(true);
  }, [activatePaneAndSession]);

  const handleTerminalViewportChange = useCallback<TerminalViewportChangeHandler>((sessionId, viewState) => {
    sessionViewportModeStoreRef.current.setMode(sessionId, viewState.mode);
    onTerminalViewportChange?.(sessionId, viewState);
  }, [onTerminalViewportChange]);

  const quickBarNode = useMemo(() => {
    if (!renderQuickBar) {
      return null;
    }
    const quickBarCapabilityProjection = resolveTerminalQuickBarCapabilityProjection(
      terminalActionSession?.terminalBackend,
      Boolean(remoteWindowInputContext),
    );
    return renderQuickBar({
      remoteWindowMode: Boolean(remoteWindowInputContext),
      onSendRemoteKeyboardInput: handleQuickBarRemoteKeyboardInput,
      activeSessionId: terminalActionSessionId,
      quickActions,
      shortcutActions,
      remoteWindowShortcutActions,
      onMeasuredHeightChange: handleQuickBarMeasuredHeightChange,
      onSendSequence: handleQuickBarSendSequence,
      onImagePaste: handleQuickBarImagePaste,
      onFileAttach: handleQuickBarFileAttach,
      fileTransferSupported: quickBarCapabilityProjection.fileTransferSupported,
      imagePasteSupported: quickBarCapabilityProjection.imagePasteSupported,
      remoteScreenshotSupported: quickBarCapabilityProjection.remoteScreenshotSupported,
      keyboardVisible: terminalImeActive && effectiveKeyboardLiftPx > 0,
      keyboardInsetPx: quickBarShellKeyboardLiftPx,
      onToggleKeyboard: handleToggleKeyboard,
      onQuickActionsChange,
      onShortcutActionsChange,
      onRemoteWindowShortcutActionsChange,
      sessionDraft: activeDraft,
      onSessionDraftChange: handleQuickBarSessionDraftChange,
      onSessionDraftSend: handleQuickBarSessionDraftSend,
      onOpenScheduleComposer: handleQuickBarOpenScheduleComposer,
      splitAvailable,
      splitVisible,
      shellMode: layoutProfile.quickBar.shellMode,
      collapseAvailable: true,
      collapsed: quickBarCollapsed,
      onCollapsedChange: setQuickBarCollapsed,
      currentSplitCount: workspacePanes.length,
      splitCountOptions,
      onSetSplitCount: handleSetSplitCount,
      onToggleSplitLayout: toggleSplitLayout,
      onCycleSplitPane: cycleSecondaryPane,
      onEditorDomFocusChange: handleQuickBarEditorDomFocusChange,
      onOpenFileTransfer: handleQuickBarOpenFileTransfer,
      onOpenAttachment: () => setAttachmentDrawerOpen(true),
      onToggleDebugOverlay: handleQuickBarToggleDebugOverlay,
      copyModeActive: copySelection.active,
      onToggleCopyMode: handleQuickBarToggleCopyMode,
      copyDebugLabel: `IME KB:${keyboardInset} L:${effectiveKeyboardLiftPx} ST:${terminalStageBottomPx} VV:${visualViewportDebugWidth}x${visualViewportDebugHeight} SH:${shellHeight} R:${keyboardViewportAlreadyResized ? 'Y' : 'N'}`,
      onToggleAbsoluteLineNumbers: handleQuickBarToggleAbsoluteLineNumbers,
      onRequestRemoteScreenshot: handleQuickBarRequestRemoteScreenshot,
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
      remoteWindowInputActive: Boolean(remoteWindowInputContext),
      shortcutSmartSort,
      shortcutFrequencyMap,
      onShortcutUse,
    });
  }, [
    absoluteLineNumbersVisible,
    activeDraft,
    terminalActionSessionId,
    terminalActionSession?.terminalBackend,
    debugOverlayVisible,
    effectiveKeyboardLiftPx,
    handleSetSplitCount,
    handleQuickBarMeasuredHeightChange,
    handleQuickBarOpenFileTransfer,
    handleQuickBarOpenScheduleComposer,
    handleQuickBarRequestRemoteScreenshot,
    handleQuickBarSendSequence,
    handleQuickBarRemoteKeyboardInput,
    handleQuickBarSessionDraftChange,
    handleQuickBarSessionDraftSend,
    handleQuickBarToggleAbsoluteLineNumbers,
    handleQuickBarToggleDebugOverlay,
    handleToggleKeyboard,
    handleQuickBarImagePaste,
    landscape,
    handleQuickBarEditorDomFocusChange,
    keyboardInset,
    keyboardViewportAlreadyResized,
    handleQuickBarFileAttach,
    onFileAttach,
    onQuickActionsChange,
    onShortcutActionsChange,
    onRemoteWindowShortcutActionsChange,
    onShortcutUse,
    quickActions,
    quickBarShellKeyboardLiftPx,
    remoteScreenshotPreview?.phase,
    remoteWindowInputContext,
    shortcutActions,
    remoteWindowShortcutActions,
    shortcutFrequencyMap,
    shortcutSmartSort,
    virtualMicSupported,
    virtualMicActive,
    virtualMicPending,
    virtualMicPttActive,
    onToggleVirtualMic,
    onStartVirtualMicPtt,
    onStopVirtualMicPtt,
    splitCountOptions,
    splitAvailable,
    splitVisible,
    quickBarCollapsed,
    cycleSecondaryPane,
    terminalImeActive,
    keyboardInset,
    terminalKeyboardRequested,
    terminalStageBottomPx,
    toggleSplitLayout,
    visualViewportDebugHeight,
    visualViewportDebugWidth,
    workspacePanes.length,
    shellHeight,
    layoutProfile.stage.containerRadius,
    layoutProfile.stage.outerMargin,
    layoutProfile.stage.paneGap,
    layoutProfile.stage.paneRadius,
    layoutProfile.stage.rowBottomPadding,
    copySelection.active,
    handleQuickBarToggleCopyMode,
    renderQuickBar,
  ]);

  const debugOverlayProps: TerminalDebugOverlayProps = {
    visible: debugOverlayVisible,
    session: toTerminalDebugSessionProjection(interactiveSession),
    visiblePaneCount: renderedPaneSessions.length,
    viewportMode: viewportModeSnapshot.mode,
    wheelDebug: getTwoFingerWheelDebugSnapshot(),
    getSessionDebugMetrics,
    debugOverlayPos,
    debugOverlayDragRef,
    onClose: () => setDebugOverlayVisible(false),
    onMove: setDebugOverlayPos,
    keyboardInset,
    shellHeight,
    rawShellHeight,
    visualViewportHeight: visualViewportDebugHeight,
    visualViewportWidth: visualViewportDebugWidth,
    visualViewportOffsetTop: visualViewportDebugOffsetTop,
    currentLayoutViewportHeight: currentLayoutViewportDebugHeight,
    terminalKeyboardRequested,
    keyboardViewportAlreadyResized,
    containerHeightPx: undefined,
    viewportRows: undefined,
    effectiveKeyboardLiftPx,
    terminalImeLiftPx,
    quickBarShellKeyboardLiftPx,
    quickBarHeight,
    terminalChromeBottomPx: terminalStageBottomPx,
    layoutMode: layoutProfile.mode,
    landscape,
    splitVisible,
    quickBarCollapsed,
    copySelection,
    sessionDrawerDebug: {
      open: sessionDrawerOpen,
      lastEvent: sessionDrawerDebug.lastEvent,
      eventSeq: sessionDrawerDebug.eventSeq,
      callbackSeq: sessionDrawerDebug.callbackSeq,
      pageCallbackSeq: sessionDrawerDebug.pageCallbackSeq,
      pickerMode: sessionPickerDebugMode,
    },
    getRemoteWindowInputDebug,
  };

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
    >
      {remoteWindowInputNotice ? (
        <div
          data-testid="remote-window-input-notice"
          data-tone={remoteWindowInputNotice.tone}
          role="status"
          style={{
            position: 'fixed',
            top: `calc(env(safe-area-inset-top, 0px) + ${headerTopInsetPx + (remoteWindowInputContext ? 50 : 8)}px)`,
            left: 12,
            right: 12,
            zIndex: 141,
            pointerEvents: 'none',
            padding: '9px 12px',
            borderRadius: '12px',
            border: `1px solid ${remoteWindowInputNotice.tone === 'error'
              ? 'var(--zterm-settings-danger-border)'
              : 'var(--zterm-settings-border)'}`,
            background: remoteWindowInputNotice.tone === 'error'
              ? 'var(--zterm-settings-danger-soft)'
              : 'var(--zterm-settings-surface)',
            color: 'var(--zterm-settings-text)',
            boxShadow: 'var(--zterm-settings-shadow)',
          }}
        >
          <div
            style={{
              fontSize: '13px',
              fontWeight: 800,
              color: remoteWindowInputNotice.tone === 'error'
                ? 'var(--zterm-settings-danger)'
                : 'var(--zterm-settings-warning, var(--zterm-settings-text))',
            }}
          >
            {remoteWindowInputNotice.title}
          </div>
          <div
            style={{
              marginTop: '3px',
              fontSize: '12px',
              lineHeight: 1.35,
              color: 'var(--zterm-settings-muted)',
            }}
          >
            {remoteWindowInputNotice.message}
          </div>
        </div>
      ) : null}
      {!portraitSessionDrawerEnabled ? (
        <div>
          <TerminalHeader
            sessions={chromeSessions}
            activeSession={activeChromeSession}
            topInsetPx={headerTopInsetPx}
            showBackButton
            onBack={onOpenConnections}
            onOpenQuickTabPicker={handleOpenQuickTabPickerForPane}
            onOpenTabManager={handleOpenTabManager}
            onSwitchSession={handleSwitchSessionFromChrome}
            onRenameSession={onRenameSession}
            onCloseSession={onCloseSession}
            onForceRelaySession={onForceRelaySession}
            onUseAutoSession={onUseAutoSession}
            splitVisible={splitVisible}
            paneGroups={paneGroups}
            onAssignSessionToPane={assignSessionToPane}
            onMoveSessionToOtherPane={moveSessionToOtherPane}
            onActivatePane={activatePaneAndSession}
            attachmentBadge={getPendingAttachmentCount() > 0 ? String(getPendingAttachmentCount()) : undefined}
            onAttachmentBadgeClick={() => setAttachmentDrawerOpen(true)}
          />
        </div>
      ) : null}
      {renderTerminalShell ? renderTerminalShell({
        networkBanner: {
          connectionIssueVisible,
          activeSessionState: uiSession?.state,
          activeSessionLastError: uiSession?.lastError,
        },
        reconnectDialog: {
          visible: reconnectDialogVisible,
          onRetry: uiSession && onUseAutoSession ? () => onUseAutoSession(uiSession.id) : undefined,
          onOpenConnections,
        },
        topProjection: {
          statusStrip: portraitSessionDrawerEnabled && !sessionDrawerOpen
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
          controls: (portraitSessionDrawerEnabled || sessionDrawerGestureEnabled) ? (
            <>
              {portraitSessionDrawerEnabled && !sessionDrawerOpen ? (
                <>
                  <AmbientButton
                    type="button"
                    aria-label="打开会话抽屉"
                    data-testid="terminal-portrait-session-drawer-button"
                    onClick={() => setSessionDrawerOpen(true)}
                    style={{
                      position: 'absolute',
                      top: `${Math.max(8, headerTopInsetPx + 8)}px`,
                      left: '10px',
                      zIndex: 15,
                      width: '34px',
                      height: '34px',
                      borderRadius: '12px',
                      border: '1px solid var(--zterm-panel-border)',
                      background: 'var(--zterm-panel-surface)',
                      color: 'var(--zterm-panel-text)',
                      fontSize: '17px',
                      lineHeight: 1,
                      boxShadow: 'var(--zterm-settings-shadow)',
                    }}
                  >
                    ☰
                  </AmbientButton>
                  <AmbientButton
                    type="button"
                    aria-label="返回连接列表"
                    data-testid="terminal-portrait-back-button"
                    onClick={onOpenConnections}
                    style={{
                      position: 'absolute',
                      top: `${Math.max(8, headerTopInsetPx + 8)}px`,
                      left: '52px',
                      zIndex: 15,
                      width: '34px',
                      height: '34px',
                      borderRadius: '12px',
                      border: '1px solid var(--zterm-panel-border)',
                      background: 'var(--zterm-panel-surface)',
                      color: 'var(--zterm-panel-text)',
                      fontSize: '18px',
                      lineHeight: 1,
                      boxShadow: 'var(--zterm-settings-shadow)',
                      backdropFilter: 'blur(8px)',
                    }}
                  >
                    ←
                  </AmbientButton>
                  {onOpenSettings ? (
                    <AmbientButton
                      type="button"
                      aria-label="设置和升级"
                      data-testid="terminal-portrait-settings-button"
                      onClick={onOpenSettings}
                      style={{
                        position: 'absolute',
                        top: `${Math.max(8, headerTopInsetPx + 8)}px`,
                        right: '10px',
                        zIndex: 15,
                        minWidth: '64px',
                        height: '34px',
                        padding: '0 10px',
                        borderRadius: '12px',
                        border: '1px solid var(--zterm-panel-border)',
                        background: 'var(--zterm-panel-surface)',
                        color: 'var(--zterm-panel-text)',
                        fontSize: '13px',
                        fontWeight: 850,
                        lineHeight: 1,
                        boxShadow: 'var(--zterm-settings-shadow)',
                        backdropFilter: 'blur(8px)',
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        gap: '5px',
                      }}
                    >
                      <span aria-hidden="true" style={{ fontSize: '15px', lineHeight: 1 }}>⚙</span>
                      <span>设置</span>
                    </AmbientButton>
                  ) : null}
                </>
              ) : null}
              {sessionDrawerGestureEnabled && renderSessionDrawer ? renderSessionDrawer({
                open: sessionDrawerOpen,
                topInsetPx: headerTopInsetPx,
                bottomInsetPx: keyboardInset,
                sessions: drawerSessions,
                unfilteredSessions: drawerNonHiddenSessions,
                hosts: drawerHosts,
                onClose: handleCloseSessionDrawer,
                onSelectSession: handleSelectSessionFromDrawer,
                onCloseSession: handleCloseSessionFromDrawer,
                onAssignSessionGroupSlot: handleAssignSessionGroupSlot,
                onHideSession: handleHideSessionFromDrawer,
                onRestoreAllHiddenSessions: handleRestoreAllHiddenSessions,
                hiddenSessionCount: resolvedSessionDrawerFilterConfig.hiddenSessionNames.length,
                hiddenSessionNames: resolvedSessionDrawerFilterConfig.hiddenSessionNames,
                onRestoreHiddenSession: handleRestoreHiddenSessionFromDrawer,
                selectedHostKey: drawerSelectedHostKey,
                onSelectHost: handleSelectDrawerHost,
                hiddenHostKeys: resolvedSessionDrawerFilterConfig.hiddenHostKeys ?? [],
                onHideHost: handleHideHostFromDrawer,
                onRestoreHiddenHost: handleRestoreHiddenHostFromDrawer,
                onRestoreAllHiddenHosts: handleRestoreAllHiddenHosts,
                unfilteredSessionCount: drawerUnfilteredSessionCount,
                hostSummaries: drawerEffectiveHostSummaries,
                filterMode: resolvedSessionDrawerFilterConfig.mode,
                onFilterModeChange: handleSessionDrawerFilterModeChange,
                sessionGroupLayoutAxis,
                onOpenQuickTabPicker: handleOpenQuickTabPickerFromDrawer,
                onDebugAddEvent: handleSessionDrawerDebugAddEvent,
                terminalShellSkin: effectiveTerminalShellSkin,
              }) : null}
            </>
          ) : null,
        },
        stage: {
          interactiveSession,
          sessionBufferStore,
          renderedPaneSessions,
          sessionGroupViewport: sessionGroupViewportSlotSessions,
          sessionGroupLayoutAxis,
          visiblePaneEntries,
          splitVisible,
          activePaneId: workspace.activePaneId,
          terminalChromeTopPx: terminalStageTopPx,
          terminalChromeBottomPx: terminalStageBottomPx,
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
          onActivateSession: handleActivateSessionGroupSlot,
          onTerminalFocusOwnerActivate: handleTerminalFocusOwnerActivate,
          focusNonce,
          terminalFontSize,
          terminalThemeId: effectiveTerminalThemeId,
          terminalShellSkin: effectiveTerminalShellSkin,
          terminalWidthMode,
          allowSessionDrawerSwipe: portraitSessionDrawerEnabled,
          absoluteLineNumbersVisible,
          copySelection,
          onLongPressRow: handleLongPressCopyRow,
          onCopySelectionDismiss: handleCloseCopyMenu,
          sessionPreviewOpen,
          sessionPreviewLattice,
          sessionPreviewFocus,
          sessionPreviewCandidates,
          sessionPreviewSlotMenuCandidates: drawerSessions,
          sessionPreviewSideEdge,
          sessionPreviewViewportWidth: viewportWidth,
          sessionPreviewViewportHeight: currentLayoutViewportHeight,
          onOpenSessionPreview: handleOpenSessionPreview,
          onCloseSessionPreview: handleCancelSessionPreview,
          onPreviewFocusChange: handlePreviewFocusChange,
          onSetPreviewCell: handleSetSessionPreviewCell,
          onClearPreviewCell: handleClearSessionPreviewCell,
          onCycleSession: handleCyclePreviewSession,
          onPinchVerticalCwdStep: handlePinchVerticalCwdStep,
          onOpenSessionDrawer: sessionDrawerGestureEnabled ? handleOpenSessionDrawer : undefined,
        },
        copyMenu: copySelection.menu && !sessionDrawerOpen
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
            {!sessionDrawerOpen && renderDebugConsole ? renderDebugConsole(debugOverlayProps) : null}
            {!fileTransferOpen && renderRemoteWindow ? renderRemoteWindow({
              activeSessionId: uiSessionId,
              sessionTransportReady: activeSession?.state === 'connected',
              appForegroundActive,
              streamInvalidation: remoteWindowStreamInvalidation,
              routeLatencyFacts: uiSessionRouteLatencyFacts,
              requestTargets: onRequestRemoteWindowTargets,
              startStream: onRequestRemoteWindowStreamStart,
              updateStreamQuality: onUpdateRemoteWindowStreamQuality,
              setBrowserUserAgentRequest: onSetRemoteWindowBrowserUserAgent,
              updateFocus: onUpdateRemoteWindowFocus,
              stopStream: onStopRemoteWindowStream,
              closeRemoteWindowStream: onCloseRemoteWindowStream,
              requestScreenshot: handleRequestRemoteWindowScreenshot,
              sendInput: onSendRemoteWindowInput,
              resizeTargetWindow: onResizeRemoteWindowTarget,
              onInputDebug: recordRemoteWindowInputDebug,
              bottomInsetPx: terminalChromeBottomPx + terminalImeLiftPx,
              bottomChromeInsetPx: terminalChromeBottomPx,
              onOpenResourceDrawer: openRemoteWindowInResourceDrawer && Boolean(fileBrowserSessionPort && renderFileBrowser)
                ? handleOpenResourceDrawer
                : undefined,
              onOpenStateChange: handleRemoteWindowOverlayOpenStateChange,
              onExplicitClose: handleRemoteWindowExplicitClose,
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
              pendingStreamLaunchIntent,
              onStreamLaunchIntentConsumed,
              renderStreamQuickBar: renderQuickBar ? (streamQuickBarProps) => renderQuickBar({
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
                onSessionDraftSend: handleQuickBarSessionDraftSend,
                sessionDraft: '',
                onSessionDraftChange: () => {},
              }) : undefined,
            }) : null}
          </>
        ),
        quickBarShell: {
          visible: !sessionDrawerOpen && !remoteWindowQuickBarSuppressed && Boolean(quickBarNode),
          bottomPx:
            quickBarShellKeyboardLiftPx
            + layoutProfile.quickBar.touchSafeOffsetPx
            + terminalBottomChromeLiftPx,
          zIndex: remoteWindowInputContext ? 96 : 10,
          centered: Boolean(remoteWindowInputContext),
          children: quickBarNode || null,
        },
      }) : null}
      <TabManagerSheet
        open={tabManagerOpen}
        sessions={
          tabManagerScopePaneId
            ? chromeSessions.filter((session) => {
                const pane = findPaneForSession(session.id);
                return pane?.id === tabManagerScopePaneId;
              })
            : chromeSessions
        }
        activeSessionId={interactiveSession?.id}
        onClose={() => {
          setTabManagerOpen(false);
          setTabManagerScopePaneId(null);
        }}
        onSwitchSession={handleSwitchSessionFromChrome}
        onRenameSession={onRenameSession}
        onCloseSession={onCloseSession}
        onMoveSession={onMoveSession}
        onOpenQuickTabPicker={() => {
          setTabManagerOpen(false);
          const targetPaneId = tabManagerScopePaneId || undefined;
          setTabManagerScopePaneId(null);
          handleOpenQuickTabPickerForPane(targetPaneId);
        }}
      />
      {scheduleComposerTarget ? (
        <SessionScheduleSheet
          open={scheduleOpen}
          sessionName={scheduleComposerTarget.sessionName}
          scheduleState={frozenScheduleState || { sessionName: scheduleComposerTarget.sessionName, jobs: [], loading: false }}
          composerSeedText={scheduleComposerTarget.seedText}
          composerSeedNonce={scheduleComposerTarget.nonce}
          keyboardInset={keyboardInset}
          onClose={() => {
            setScheduleComposerTarget(null);
          }}
          onRefresh={() => onRequestScheduleList?.(scheduleComposerTarget.sessionId)}
          onSave={(job) => onUpsertScheduleJob?.(scheduleComposerTarget.sessionId, job)}
          onDelete={(jobId) => onDeleteScheduleJob?.(scheduleComposerTarget.sessionId, jobId)}
          onToggle={(jobId, enabled) => onToggleScheduleJob?.(scheduleComposerTarget.sessionId, jobId, enabled)}
          onRunNow={(jobId) => onRunScheduleJobNow?.(scheduleComposerTarget.sessionId, jobId)}
        />
      ) : null}
      {terminalActionSession && fileBrowserSessionPort && renderFileBrowser ? (
        <ResourceBottomSheet
          open={fileTransferOpen}
          initialTab={resourceInitialTab}
          webUrl={resourceWebUrl}
          onWebUrlChange={setResourceWebUrl}
          onClose={() => setFileTransferOpen(false)}
          renderRemoteWindow={(open, resourceTab, expanded, onExitFullscreen) => open && renderRemoteWindow ? renderRemoteWindow({
            activeSessionId: uiSessionId,
            appForegroundActive,
            streamInvalidation: remoteWindowStreamInvalidation,
            requestTargets: onRequestRemoteWindowTargets,
            startStream: onRequestRemoteWindowStreamStart,
            updateStreamQuality: onUpdateRemoteWindowStreamQuality,
            setBrowserUserAgentRequest: onSetRemoteWindowBrowserUserAgent,
            updateFocus: onUpdateRemoteWindowFocus,
            stopStream: onStopRemoteWindowStream,
            closeRemoteWindowStream: onCloseRemoteWindowStream,
            requestScreenshot: handleRequestRemoteWindowScreenshot,
            sendInput: onSendRemoteWindowInput,
            resizeTargetWindow: onResizeRemoteWindowTarget,
            onInputDebug: recordRemoteWindowInputDebug,
            bottomInsetPx: terminalChromeBottomPx + terminalImeLiftPx,
            bottomChromeInsetPx: terminalChromeBottomPx,
            embedded: true,
            embeddedFullscreen: Boolean(expanded && resourceTab === 'stream'),
            onExitEmbeddedFullscreen: onExitFullscreen,
            onCloseEmbedded: () => setFileTransferOpen(false),
            browserOnly: resourceTab === 'web',
            browserEntryEnabled: false,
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
            renderStreamQuickBar: renderQuickBar ? (streamQuickBarProps) => renderQuickBar({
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
              onSessionDraftSend: handleQuickBarSessionDraftSend,
              sessionDraft: '',
              onSessionDraftChange: () => {},
            }) : undefined,
          }) : null}
          renderFileBrowser={(open) => renderFileBrowser({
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
          })}
        />
      ) : null}
      <AttachmentDrawer
        open={attachmentDrawerOpen}
        topInsetPx={headerTopInsetPx}
        bottomInsetPx={keyboardInset}
        getPendingAttachments={getPendingAttachments}
        queryAttachmentHistory={queryAttachmentHistory}
        fetchAttachmentAsset={fetchAttachmentAsset}
        requestedPreview={requestedAttachmentPreview}
        onClose={() => setAttachmentDrawerOpen(false)}
        terminalShellSkin={effectiveTerminalShellSkin}
      />
      <RemoteScreenshotSheet
        state={remoteScreenshotPreview}
        onSave={() => {
          void handleSaveRemoteScreenshot();
        }}
        onDiscard={closeRemoteScreenshotPreview}
      />
      <ZtermDialog
        open={Boolean(drawerCloseDialog)}
        tone="info"
        title={drawerCloseDialog ? `关闭 ${drawerCloseDialog.title}` : '关闭 session'}
        message={drawerCloseDialog
          ? `将先断开当前连接，再终止 ${drawerCloseDialogBackendLabel} session "${drawerCloseDialog.sessionName}"。`
          : ''}
        showCancel
        busy={Boolean(drawerCloseDialog?.busy)}
        confirmLabel="断开并关闭"
        cancelLabel="取消"
        onCancel={() => setDrawerCloseDialog(null)}
        onConfirm={handleConfirmDrawerClose}
      />
      <ZtermDialog
        open={Boolean(terminalDialog)}
        tone={terminalDialog?.tone || 'error'}
        title={terminalDialog?.title || '操作失败'}
        message={terminalDialog?.message}
        detail={terminalDialog?.detail}
        confirmLabel="知道了"
        onConfirm={() => setTerminalDialog(null)}
      />
    </div>
  );
}

export const TerminalPage = ReactMemo(TerminalPageComponent, terminalPagePropsEqual);
