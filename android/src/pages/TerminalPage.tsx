import { memo as ReactMemo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Capacitor } from '@capacitor/core';
import { formatRemoteWindowAppName } from '@zterm/shared';
import { useTerminalPipEligibility } from '../hooks/useTerminalPipEligibility';
import { createSessionViewportModeStore } from '../lib/session-viewport-mode-store';
import { TerminalHeader } from '../components/terminal/TerminalHeader';
import {
  RemoteWindowInputNoticeBanner,
} from './TerminalPageChromePrimitives';
import { TerminalCornerActions } from '../components/terminal/TerminalCornerActions';
import { TerminalPageOverlays } from './TerminalPageOverlays';
import {
  resolveTerminalSessionGroupActiveSessionProjection,
  resolveTerminalSessionGroupSlotIds,
  terminalPageHeaderSessionUiKey,
  terminalPageHeaderSessionsUiKey,
  terminalSessionGroupSlotIdsEqual,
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
import { useTerminalDrawerProjection } from './useTerminalDrawerProjection';
import { useTerminalPageDebugSnapshot } from './useTerminalPageDebugSnapshot';
import { useTerminalPagePaneAndDrawerActions } from './useTerminalPagePaneAndDrawerActions';
import { useTerminalPageQuickBarNode } from './useTerminalPageQuickBarNode';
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
import { resolveTerminalFontSizePx } from '../lib/bridge-settings';
import { WorkspaceTabStrip } from './WorkspaceTabStrip';
import { WorkspaceStreamPane } from './WorkspaceStreamPane';
import { closeQuadPane, reconcileWorkspaceSplitTree } from '../lib/workspace-split-tree';
import { workspaceComposition } from '../lib/workspace-composition';
import {
  useEffectiveTerminalShellSkin,
  resolveTerminalRendererThemeForSkin,
} from '../lib/terminal-shell-skin';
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
  sessionGroups = [],
  activeSession,
  streamSession = null,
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
  workspaceEditing,
  workspaceCandidate,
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
  onWorkspaceStreamPlaying,
  openRemoteWindowInResourceDrawer = false,
  renderQuickBar,
  renderTerminalShell,
  onOpenConnections: openConnections,
  pipBlocked = false,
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
  terminalSessionGroupLayoutMode = 'auto',
  onTerminalWidthModeChange,
  resolveFileBrowserSessionPort,
  onAuditRemoteSessions,
  shortcutSmartSort,
  shortcutFrequencyMap,
  onShortcutUse,
  sessionDrawerFilterConfig,
  onSessionDrawerFilterConfigChange,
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
  // Pages remount on selection. Runtime sessions can arrive after the saved layout.
  const restoredWorkspaceRef = useRef<{ workspaceId: string; sessionId: string | null } | null>(null);
  useLayoutEffect(() => {
    if (!workspaceId || workspaceEditing) return;
    const restored = restoredWorkspaceRef.current;
    if (restored?.workspaceId === workspaceId && restored.sessionId === activePaneSessionId) return;
    if (activePaneSessionId && !interactiveSession) return;
    restoredWorkspaceRef.current = { workspaceId, sessionId: activePaneSessionId };
    if (interactiveSession && activeSession?.id !== interactiveSession.id) onSwitchSession(interactiveSession.id);
  }, [activePaneSessionId, activeSession?.id, interactiveSession, onSwitchSession, workspaceId, workspaceEditing]);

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
  const chromeSessions = useMemo(() => {
    const ids = workspaceLayout && new Set(workspaceLayout.panes.flatMap(pane => pane.tabs.map(tab => tab.sessionId)));
    return sessions.filter(session => !ids || ids.has(session.id)).map(toTerminalTabChromeItem);
  }, [headerSessionsUiKey, workspaceLayout]);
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
  const sessionDrawerGestureEnabled = !workspaceEditing && (portraitSessionDrawerEnabled || sessionPreviewOpen);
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
    const currentSplitVisible = splitVisibleRef.current || Boolean(workspaceLayout);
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
  }, [findPaneForSession, getPaneSessionIds, onSwitchSession, sessionDrawerGestureEnabled, switchTabInPane, workspaceLayout]);

  const onOpenConnections = useCallback(() => openConnections(), [openConnections]);
  const handleStreamExit = useCallback(() => openConnections('stream'), [openConnections]);

  const handleRemoteWindowOverlayOpenStateChange = useCallback((open: boolean) => {
    if (open) {
      hideTerminalInputForRemoteWindow();
    }
  }, [hideTerminalInputForRemoteWindow]);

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

  useLayoutEffect(() => {
    if (!workspaceId) return;
    handleRemoteWindowInputContextChange(null);
    handleRemoteWindowBodySubscriptionSuppressedChange(false);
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
  const {
    handleSetSplitCount,
    toggleSplitLayout,
    cycleSecondaryPane,
    moveSessionToOtherPane,
    activatePaneAndSession,
    handleSwitchSessionFromChrome,
    handleOpenSessionDrawer,
    handleSelectSessionFromDrawer,
    handleAssignSessionGroupSlot,
    drawerSelectedHostKey,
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
    handleActivateSessionGroupSlot,
    handleOpenQuickTabPickerForPane,
    handleOpenQuickTabPickerFromDrawer,
    handleSessionDrawerDebugAddEvent,
    handleCloseSessionDrawer,
    handleOpenTabManager,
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
    sessionGroupFocusSlot,
    setSessionGroupSlotIds,
    setSessionGroupFocusSlot,
    resolveSessionGroupSlot,
    sessionPreviewOpen,
    handleAssignFocusCellFromDrawer,
    setSessionDrawerOpen,
    drawerRemoteSessions,
    drawerRemoteSessionsRef,
    drawerNonHiddenSessions,
    resolvedSessionDrawerFilterConfig,
    onSessionDrawerFilterConfigChange,
    drawerCloseDialog,
    setDrawerCloseDialog,
    setTerminalDialog,
    onCloseSession,
    onOpenDrawerRemoteSession,
    onCloseDrawerRemoteSession,
    onOpenQuickTabPicker,
    debugOverlayVisible,
    setSessionDrawerDebug,
    setTabManagerScopePaneId,
    setTabManagerOpen,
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
    sessionDrawerOpen,
    sessionDrawerDebug,
    sessionPickerDebugMode,
    getRemoteWindowInputDebug,
  });

  const effectiveStreamSession = streamSession ?? activeSession;
  const effectiveStreamSessionId = effectiveStreamSession?.id ?? uiSessionId;
  const reportStreamSurface = useTerminalPipEligibility({
    blocked: Boolean(pipBlocked || !renderTerminalShell || sessionPickerDebugMode || sessionDrawerOpen
      || sessionPreviewOpen || tabManagerOpen || attachmentDrawerOpen || scheduleOpen || terminalDialog
      || drawerCloseDialog || remoteScreenshotPreview || debugOverlayVisible),
    tui: !fileTransferOpen && !streamSession && !pendingStreamLaunchIntent ? uiSession : null,
  });
  const sharedRemoteWindowSlotProps = {
    onPipSurfaceChange: reportStreamSurface,
    onExplicitClose: handleStreamExit,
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

  const [singleHosts, setSingleHosts] = useState<ReadonlySet<string>>(() => new Set());
  const composition = workspaceComposition(workspace);
  const canvases = useMemo(() => new Map(composition.groups.map(group =>
    [group.id, new Map<string, HTMLCanvasElement>()])), [workspaceId, composition.signature]);
  const quad = workspace.quadLayout;
  const usePresets = Boolean(quad || composition.groups.length || viewportWidth < 1024 || workspace.panes.every(pane => !pane.tabs.length));
  const closePane = (id: string) => {
    if (quad) {
      onWorkspaceLayoutChange?.(reconcileWorkspaceSplitTree(closeQuadPane(workspace, id)));
      return;
    }
    const panes = workspace.panes.length === 1
      ? workspace.panes.map(pane => ({ ...pane, tabs: [], activeTabId: '' }))
      : workspace.panes.filter(pane => pane.id !== id);
    const next = panes.find(pane => pane.id === workspace.activePaneId) ?? panes[0]!;
    const retained = panes.length === 1 ? [{ ...next, size: 1 }] : panes;
    onWorkspaceLayoutChange?.(reconcileWorkspaceSplitTree({ ...workspace, panes: retained, activePaneId: next.id }));
    const tab = next.tabs.find(item => item.id === next.activeTabId);
    if (tab && (!tab.content || tab.content.kind === 'tui') && tab.sessionId !== activeSession?.id
      && sessions.some(session => session.id === tab.sessionId)) onSwitchSession(tab.sessionId);
  };
  const tabs = workspaceTabs && onWorkspaceSelect && onWorkspaceAdd && workspaceId && onAddWorkspaceContent
    ? <WorkspaceTabStrip tabs={workspaceTabs} onSelect={onWorkspaceSelect} onAdd={onWorkspaceAdd}
      actions={<>
      <button type="button" onClick={onEditWorkspace}>分区布局</button>
      {splitVisible && <button type="button" onClick={() => closePane(workspace.activePaneId)}>关闭当前面板</button>}
      {workspaceTabs.length > 1 && <button type="button" onClick={() => onWorkspaceClose?.(workspaceId)}>关闭当前标签</button>}
      <label><input type="checkbox" checked={Boolean(workspaceAutoRestore)}
        onChange={event => onWorkspaceAutoRestore?.(event.currentTarget.checked)} /> 启动时恢复上次布局</label>
      <button type="button" onClick={onOpenSettings}>设置和升级</button>
    </>}/> : null;
  const stageEntries = !workspaceLayout ? visiblePaneEntries : visiblePaneEntries.map(entry => {
    const { pane, session } = entry;
    const focused = pane.id === workspace.activePaneId;
    const tab = pane.tabs.find(item => item.id === pane.activeTabId);
    const binding = tab?.content;
    const select = () => onAddWorkspaceContent?.(pane.id);
    const actions = <div className="workspace-pane-actions" role="toolbar" aria-label={`面板 ${entry.paneIndex + 1} 布局`}
      onPointerDown={event => { event.preventDefault(); event.stopPropagation(); }}
      onClick={event => event.stopPropagation()}>
      {!usePresets && workspace.panes.length < currentMaxSplitCount && (['right', 'down'] as const).map(direction =>
        <button key={direction} type="button" aria-label={direction === 'right' ? '左右分屏' : '上下分屏'}
          onClick={() => splitPane(pane.id, direction)}>
          <svg aria-hidden="true" width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4">
            <rect x="1.5" y="2" width="13" height="12" rx="2" />
            <path d={direction === 'right' ? 'M8 2v12' : 'M2 8h12'} />
          </svg>
        </button>)}
      {splitVisible && <button type="button" aria-label={`关闭面板 ${entry.paneIndex + 1}`} onClick={() => closePane(pane.id)}>×</button>}
    </div>;
    if (session) return { ...entry, actions };
    const stream = binding && binding.kind !== 'tui' ? binding : null;
    const group = composition.groups.find(item => item.members.some(member => member.paneId === pane.id));
    const previews = group && canvases.get(group.id);
    const grouped = group && group.members.length > 1 && group.primary === pane.id;
    const preview = group && group.primary !== pane.id;
    const single = stream && singleHosts.has(stream.connectionRef);
    const slot = `${workspaceId}/${group?.id ?? pane.id}`;
    const mountKey = preview ? `preview-${pane.id}` : group?.id ?? pane.id;
    return { ...entry, actions, mountKey, content: <div className="workspace-pane" data-workspace-pane={pane.id}
      data-preview={quad && !focused || undefined}
      onPointerDown={event => { if (quad && !focused) event.stopPropagation(); }}
      onPointerDownCapture={() => { if (!quad && !focused) setActivePane(pane.id); }}>
      {composition.error ? <span role="alert">{composition.error}</span> : preview && stream ? <button type="button" className="workspace-preview"
        data-single-window={single || undefined}
        onClick={() => setActivePane(pane.id)} aria-label={`切换到${stream.title || stream.targetRef}`}>
        {single ? <small>更新主机可实时预览</small> : <canvas key={JSON.stringify([stream.connectionRef, stream.targetRef])} ref={canvas => {
          if (!previews) return;
          if (canvas) previews.set(stream.targetRef, canvas);
          else previews.delete(stream.targetRef);
        }} />}
        <span>{stream.title || stream.targetRef}</span>
      </button> : stream ? <WorkspaceStreamPane key={JSON.stringify([slot, grouped
        ? group.members.map(item => workspace.panes.find(p => p.id === item.paneId)?.activeTabId)
        : pane.activeTabId])}
        onSingleWindowMode={grouped ? active => setSingleHosts(previous => {
          if (previous.has(stream.connectionRef) === active) return previous;
          const next = new Set(previous);
          if (active) next.add(stream.connectionRef);
          else next.delete(stream.connectionRef);
          return next;
        }) : undefined}
        atlasKinds={grouped ? group.members.map(item => item.kind) : undefined}
        workspaceCandidate={workspaceCandidate}
        onWorkspacePrepared={group && onWorkspacePrepared ? control => onWorkspacePrepared(group.id, control) : undefined}
        onWorkspaceReady={group && onWorkspaceReady ? () => onWorkspaceReady(group.id) : undefined}
        onWorkspaceFailure={onWorkspaceFailure}
        atlasTargets={grouped ? group.members.map(item => item.targetRef) : undefined}
        atlasBindings={grouped ? group.members.map(item => {
          const member = workspace.panes.find(p => p.id === item.paneId);
          const saved = member?.tabs.find(t => t.id === member.activeTabId)?.content;
          return saved && saved.kind !== 'tui' ? saved : {};
        }) : undefined}
        atlasSlots={grouped ? group.members.map(item => item.slot) : undefined}
        atlasFocus={grouped ? stream.targetRef : undefined}
        slot={slot} content={stream} workspaceControls={workspaceControls} workspaceHosts={workspaceHosts}
        onPrepareStreamHost={onPrepareStreamHost} renderRemoteWindow={renderRemoteWindow}
        onRequestRemoteWindowStreamStart={onRequestRemoteWindowStreamStart}
        onStreamLaunchIntentConsumed={onStreamLaunchIntentConsumed} select={select}
        overlay={{ ...sharedRemoteWindowSlotProps, workspaceFocused: focused, workspaceSplit: splitVisible,
          workspaceQuad: Boolean(quad && splitVisible),
          workspaceAtlasPreviews: grouped ? previews : undefined,
          workspaceAtlasSelect: grouped ? (id: string) => {
            const member = group.members.find(item => item.targetRef === id);
            if (member) setActivePane(member.paneId);
          } : undefined,
          pendingStreamLaunchIntent: focused ? pendingStreamLaunchIntent : null,
          onStreamPlaying: (sessionId, target) => {
            const app = formatRemoteWindowAppName(target);
            const title = target.videoTarget.title?.trim();
            if (workspaceId && (!grouped || stream.targetRef === target.streamTargetId)) onWorkspaceStreamPlaying?.(workspaceId, pane.id, tab!.id, target.streamTargetId,
              title && title !== app ? `${app} · ${title}` : app, target.videoTarget.appBundleId, target.videoTarget.ownerName);
            onStreamPlaying?.(sessionId, target);
          },
          onExplicitClose: () => closePane(pane.id),
          onInputContextChange: focused ? handleRemoteWindowInputContextChange : undefined,
          onPipSurfaceChange: focused ? reportStreamSurface : undefined,
          onOpenStateChange: focused ? handleRemoteWindowOverlayOpenStateChange : undefined,
          onBodySubscriptionSuppressedChange: focused ? handleRemoteWindowBodySubscriptionSuppressedChange : undefined,
        }} /> : <div className="workspace-empty">
          {tab && <span role="status">上次的终端会话暂不可用</span>}
          <button type="button" className="workspace-primary" onClick={select} aria-label="添加内容">{quad && !focused ? '＋' : '＋ 添加内容'}</button>
        </div>}
      {quad && stream && !focused && !preview && !composition.error && <button type="button"
        className="workspace-promote" aria-label={`切换到${stream.title || stream.targetRef}`}
        onClick={event => { event.stopPropagation(); setActivePane(pane.id); }} />}
    </div> };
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
      {!portraitSessionDrawerEnabled && (!workspaceLayout || uiSession) ? (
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
          authFailure: connectionAuthFailure,
          onOpenSettings,
        },
        reconnectDialog: {
          visible: reconnectDialogVisible,
          onRetry: uiSession && onUseAutoSession ? () => onUseAutoSession(uiSession.id) : undefined,
          onOpenConnections,
        },
        topProjection: {
          statusStrip: portraitSessionDrawerEnabled && !sessionDrawerOpen && (!workspaceLayout || uiSession)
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
              {!sessionDrawerOpen && (!workspaceLayout || (uiSession && !workspaceEditing)) ? (
                <TerminalCornerActions
                  bottomOffsetPx={terminalStageBottomPx}
                  splitCountOptions={splitCountOptions}
                  onSetSplitCount={handleSetSplitCount}
                  hasZoomedPane={Boolean(zoomedPaneId)}
                  onRestoreLayout={zoomedPaneId ? () => togglePaneZoom(zoomedPaneId) : undefined}
                  onOpenSessionDrawer={handleOpenSessionDrawer}
                  landscape={landscape}
                  onOpenTargetPicker={() => handleOpenQuickTabPickerForPane(workspace.activePaneId)}
                  onOpenTabManager={handleOpenTabManager}
                  onOpenConnections={() => onOpenConnections?.()}
                  onOpenSettings={onOpenSettings}
                  onOpenTools={() => setAttachmentDrawerOpen(true)}
                  onOpenFileBrowser={() => handleQuickBarOpenFileTransfer('browser')}
                  toolsContent={quickBarNode}
                  onRequestScreenshot={streamSession ? handleQuickBarRequestRemoteScreenshot : undefined}
                  onToggleKeyboard={handleToggleKeyboard}
                />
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
          ),
        },
        stage: {
          interactiveSession,
          sessionBufferStore,
          renderedPaneSessions,
          sessionGroupViewport: workspaceLayout && !interactiveSession ? undefined : sessionGroupViewportSlotSessions,
          sessionGroupLayoutAxis,
          visiblePaneEntries: stageEntries,
          splitVisible,
          splitTree: workspace.splitTree,
          quadLayout: quad,
          onSplitResize: resizeSplit,
          zoomedPaneId,
          onSplitPane: splitPane,
          canSplitPane: splitAvailable && workspace.panes.length < currentMaxSplitCount,
          onTogglePaneZoom: togglePaneZoom,
          activePaneId: workspace.activePaneId,
          terminalChromeTopPx: workspaceLayout && !uiSession ? 0 : terminalStageTopPx,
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
          onActivateSession: handleActivateSessionGroupSlot,
          onTerminalFocusOwnerActivate: handleTerminalFocusOwnerActivate,
          focusNonce,
          terminalFontSize,
          terminalThemeId: effectiveTerminalThemeId,
          terminalShellSkin: effectiveTerminalShellSkin,
          terminalWidthMode,
          allowSessionDrawerSwipe: !workspaceEditing && portraitSessionDrawerEnabled && (!workspaceLayout || Boolean(uiSession)),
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
            {!workspaceLayout && pendingStreamLaunchIntent ? (
              <div
                data-testid="remote-window-direct-launch-shield"
                style={{
                  position: 'fixed',
                  inset: 0,
                  zIndex: 90,
                  background: '#0b0f17',
                  color: '#e5edf7',
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 12,
                  pointerEvents: 'auto',
                }}
              >
                <span style={{ fontSize: 14, fontWeight: 600 }}>正在连接远程串流…</span>
                <button
                  type="button"
                  data-testid="remote-window-direct-launch-cancel"
                  onClick={() => {
                    onStreamLaunchIntentConsumed?.(pendingStreamLaunchIntent.nonce);
                    handleStreamExit();
                  }}
                  style={{
                    padding: '6px 14px',
                    borderRadius: 8,
                    border: '1px solid rgba(255,255,255,0.28)',
                    background: 'rgba(24, 34, 48, 0.92)',
                    color: '#f3f6fb',
                    fontSize: 12,
                    fontWeight: 700,
                    cursor: 'pointer',
                  }}
                >
                  取消
                </button>
              </div>
            ) : null}
            {!sessionDrawerOpen && renderDebugConsole ? renderDebugConsole(debugOverlayProps) : null}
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
        tabManagerOpen={tabManagerOpen}
        tabManagerSessions={
          tabManagerScopePaneId
            ? chromeSessions.filter((session) => {
                const pane = findPaneForSession(session.id);
                return pane?.id === tabManagerScopePaneId;
              })
            : chromeSessions
        }
        activeSessionId={interactiveSession?.id}
        onCloseTabManager={() => {
          setTabManagerOpen(false);
          setTabManagerScopePaneId(null);
        }}
        onSwitchSession={handleSwitchSessionFromChrome}
        onRenameSession={onRenameSession}
        onCloseSession={onCloseSession}
        onMoveSession={onMoveSession}
        onOpenQuickTabPickerFromTabManager={() => {
          setTabManagerOpen(false);
          const targetPaneId = tabManagerScopePaneId || undefined;
          setTabManagerScopePaneId(null);
          handleOpenQuickTabPickerForPane(targetPaneId);
        }}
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
        drawerCloseDialog={drawerCloseDialog}
        drawerCloseDialogBackendLabel={drawerCloseDialogBackendLabel}
        onCancelDrawerClose={() => setDrawerCloseDialog(null)}
        onConfirmDrawerClose={handleConfirmDrawerClose}
        terminalDialog={terminalDialog}
        onCloseTerminalDialog={() => setTerminalDialog(null)}
      />
    </div>
  );
}

export const TerminalPage = ReactMemo(TerminalPageComponent, terminalPagePropsEqual);
