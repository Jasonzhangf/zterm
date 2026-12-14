import { useCallback, useRef, useState } from 'react';
import type { Dispatch, MutableRefObject, SetStateAction } from 'react';
import { getBrowserStorage } from '../lib/browser-storage';
import { runtimeDebug } from '../lib/runtime-debug';
import {
  resolveTerminalSessionGroupSlotReplacement,
  type TerminalSessionGroupSlotIds,
  type TerminalSessionGroupSlotName,
} from '../lib/session-group-viewport';
import type { SessionViewportModeStore } from '../lib/session-viewport-mode-store';
import type { AndroidWorkspaceTab, Session, TerminalViewportChangeHandler } from '../lib/types';
import type {
  TerminalSessionDrawerItem,
} from '../lib/plugin-session-drawer/session-drawer-contract';
import { useTerminalDrawerActions } from './useTerminalDrawerActions';
import type { DrawerRemoteSessionTarget, TerminalPageProps } from './terminal-page-types';

const SESSION_DRAWER_SELECTED_HOST_STORAGE_KEY = 'zterm:session-drawer-selected-host:v1';

interface WorkspacePaneLike {
  id: string;
  activeTabId: string | null;
  tabs: AndroidWorkspaceTab[];
}

interface DrawerCloseDialogState {
  sessionId: string;
  sessionName: string;
  title: string;
  target: DrawerRemoteSessionTarget;
  busy: boolean;
}

export interface UseTerminalPagePaneAndDrawerActionsParams {
  splitVisible: boolean;
  splitVisibleRef: MutableRefObject<boolean>;
  workspace: {
    activePaneId: string;
    panes: WorkspacePaneLike[];
  };
  setSplitCount: (count: number) => void;
  attachWorkspaceSessions?: (ids: string[], paneId: string) => void;
  switchTabInPane: (paneId: string, tabId: string) => void;
  findPaneForSession: (sessionId: string) => WorkspacePaneLike | null;
  assignSessionToPane: (sessionId: string, paneId: string) => void;
  setActivePane: (paneId: string) => void;
  activeSessionRef: MutableRefObject<Session | null>;
  onSwitchSession: (sessionId: string) => void;
  handleSwitchSessionFromChromeRef: MutableRefObject<(sessionId: string) => void>;
  sessionGroupFocusSlot: TerminalSessionGroupSlotName;
  setSessionGroupSlotIds: Dispatch<SetStateAction<TerminalSessionGroupSlotIds>>;
  setSessionGroupFocusSlot: Dispatch<SetStateAction<TerminalSessionGroupSlotName>>;
  resolveSessionGroupSlot: (sessionId: string) => TerminalSessionGroupSlotName | null;
  sessionPreviewOpen: boolean;
  handleAssignFocusCellFromDrawer: (sessionId: string) => void;
  setSessionDrawerOpen: Dispatch<SetStateAction<boolean>>;
  drawerRemoteSessions: {
    unfilteredItems: TerminalSessionDrawerItem[];
    targets: Map<string, { target: DrawerRemoteSessionTarget; sessionName: string }>;
    closeTargets: Map<string, { target: DrawerRemoteSessionTarget; sessionName: string }>;
  };
  drawerRemoteSessionsRef: MutableRefObject<{
    targets: Map<string, { target: DrawerRemoteSessionTarget; sessionName: string }>;
  }>;
  drawerNonHiddenSessions: TerminalSessionDrawerItem[];
  resolvedSessionDrawerFilterConfig: Parameters<typeof useTerminalDrawerActions>[0]['resolvedSessionDrawerFilterConfig'];
  onSessionDrawerFilterConfigChange: Parameters<typeof useTerminalDrawerActions>[0]['onSessionDrawerFilterConfigChange'];
  drawerCloseDialog: DrawerCloseDialogState | null;
  setDrawerCloseDialog: Dispatch<SetStateAction<DrawerCloseDialogState | null>>;
  setTerminalDialog: Parameters<typeof useTerminalDrawerActions>[0]['setTerminalDialog'];
  onCloseSession: (sessionId: string) => void;
  onOpenDrawerRemoteSession?: TerminalPageProps['onOpenDrawerRemoteSession'];
  onCloseDrawerRemoteSession?: TerminalPageProps['onCloseDrawerRemoteSession'];
  onOpenQuickTabPicker: TerminalPageProps['onOpenQuickTabPicker'];
  debugOverlayVisible: boolean;
  setSessionDrawerDebug: Dispatch<SetStateAction<{
    lastEvent: string;
    eventSeq: number;
    callbackSeq: number;
    pageCallbackSeq: number;
  }>>;
  setTabManagerScopePaneId: Dispatch<SetStateAction<string | null>>;
  setTabManagerOpen: Dispatch<SetStateAction<boolean>>;
  sessionViewportModeStoreRef: MutableRefObject<SessionViewportModeStore>;
  onTerminalViewportChange?: TerminalViewportChangeHandler;
}

export function useTerminalPagePaneAndDrawerActions(
  params: UseTerminalPagePaneAndDrawerActionsParams,
) {
  const {
    splitVisible,
    splitVisibleRef,
    workspace,
    attachWorkspaceSessions,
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
  } = params;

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
    const binding = targetPane.tabs.find(tab => tab.id === targetPane.activeTabId)?.content;
    if (targetSessionId && (!binding || binding.kind === 'tui') && targetSessionId !== activeSessionRef.current?.id) {
      onSwitchSession(targetSessionId);
    }
  }, [activeSessionRef, onSwitchSession, setActivePane, workspace.panes]);

  const focusWorkspaceSession = useCallback((sessionId: string) => {
    const targetPane = findPaneForSession(sessionId);
    if (!targetPane && attachWorkspaceSessions) {
      attachWorkspaceSessions([sessionId], workspace.activePaneId);
      return true;
    }
    if (splitVisibleRef.current || targetPane) {
      if (!targetPane) {
        console.error('[TerminalPage] Refused to switch split tab without a pane owner.', {
          sessionId,
          workspacePaneIds: workspace.panes.map((pane) => pane.id),
        });
        return false;
      }
      switchTabInPane(targetPane.id, `tab-${sessionId}`);
    }
    return true;
  }, [attachWorkspaceSessions, findPaneForSession, splitVisibleRef, switchTabInPane, workspace.activePaneId, workspace.panes]);
  const handleSwitchSessionFromChrome = useCallback((sessionId: string) => {
    if (focusWorkspaceSession(sessionId)) onSwitchSession(sessionId);
  }, [focusWorkspaceSession, onSwitchSession]);
  handleSwitchSessionFromChromeRef.current = handleSwitchSessionFromChrome;

  const activateSessionInViewportSlot = useCallback((sessionId: string) => {
    setSessionGroupSlotIds((current) => resolveTerminalSessionGroupSlotReplacement(
      current,
      sessionId,
      sessionGroupFocusSlot,
    ));
  }, [sessionGroupFocusSlot, setSessionGroupSlotIds]);

  const handleActivateOpenSessionInViewport = useCallback((sessionId: string) => {
    activateSessionInViewportSlot(sessionId);
    handleSwitchSessionFromChrome(sessionId);
  }, [activateSessionInViewportSlot, handleSwitchSessionFromChrome]);

  const handleOpenSessionDrawer = useCallback(() => {
    setSessionDrawerOpen(true);
  }, [setSessionDrawerOpen]);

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
        if (attachWorkspaceSessions) focusWorkspaceSession(openedSessionId.trim());
      }
      setSessionDrawerOpen(false);
      return;
    }
    handleActivateOpenSessionInViewport(sessionId);
    setSessionDrawerOpen(false);
  }, [
    activateSessionInViewportSlot,
    attachWorkspaceSessions,
    focusWorkspaceSession,
    drawerRemoteSessionsRef,
    handleActivateOpenSessionInViewport,
    handleAssignFocusCellFromDrawer,
    onOpenDrawerRemoteSession,
    sessionPreviewOpen,
    setSessionDrawerOpen,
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
  }, [handleSwitchSessionFromChrome, setSessionGroupFocusSlot, setSessionGroupSlotIds]);

  const [drawerSelectedHostKey, setDrawerSelectedHostKey] = useState<string | null>(() => {
    try {
      return getBrowserStorage()?.getItem(SESSION_DRAWER_SELECTED_HOST_STORAGE_KEY)?.trim() || null;
    } catch {
      return null;
    }
  });

  const drawerActions = useTerminalDrawerActions({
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
  }, [handleSwitchSessionFromChrome, resolveSessionGroupSlot, setSessionGroupFocusSlot]);

  const handleOpenQuickTabPickerForPane = useCallback((
    paneId?: string,
    hostKey?: string,
    createOptions?: { sessionName?: string; cwd?: string; terminalBackend?: 'tmux' | 'herdr' },
  ) => {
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
  }, [activatePaneAndSession, onOpenQuickTabPicker, setSessionDrawerDebug]);

  const handleOpenQuickTabPickerFromDrawer = useCallback((
    hostKey?: string,
    createOptions?: { sessionName?: string; cwd?: string; terminalBackend?: 'tmux' | 'herdr' },
  ) => {
    setSessionDrawerDebug((current) => ({
      ...current,
      lastEvent: 'page:drawer-callback',
      eventSeq: current.eventSeq + 1,
      callbackSeq: current.callbackSeq + 1,
    }));
    setSessionDrawerOpen(false);
    handleOpenQuickTabPickerForPane(splitVisible ? workspace.activePaneId : undefined, hostKey, createOptions);
  }, [handleOpenQuickTabPickerForPane, setSessionDrawerDebug, setSessionDrawerOpen, splitVisible, workspace.activePaneId]);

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
  }, [debugOverlayVisible, setSessionDrawerDebug]);

  const handleCloseSessionDrawer = useCallback(() => {
    setSessionDrawerOpen(false);
  }, [setSessionDrawerOpen]);

  const handleOpenTabManager = useCallback((paneId?: string) => {
    setTabManagerScopePaneId(paneId || null);
    if (paneId) {
      activatePaneAndSession(paneId);
    }
    setTabManagerOpen(true);
  }, [activatePaneAndSession, setTabManagerOpen, setTabManagerScopePaneId]);

  const handleTerminalViewportChange = useCallback<TerminalViewportChangeHandler>((sessionId, viewState) => {
    sessionViewportModeStoreRef.current.setMode(sessionId, viewState.mode);
    onTerminalViewportChange?.(sessionId, viewState);
  }, [onTerminalViewportChange, sessionViewportModeStoreRef]);

  return {
    handleSetSplitCount,
    toggleSplitLayout,
    cycleSecondaryPane,
    moveSessionToOtherPane,
    activatePaneAndSession,
    handleSwitchSessionFromChrome,
    activateSessionInViewportSlot,
    handleActivateOpenSessionInViewport,
    handleOpenSessionDrawer,
    handleSelectSessionFromDrawer,
    handleAssignSessionGroupSlot,
    drawerSelectedHostKey,
    ...drawerActions,
    handleActivateSessionGroupSlot,
    handleOpenQuickTabPickerForPane,
    handleOpenQuickTabPickerFromDrawer,
    handleSessionDrawerDebugAddEvent,
    handleCloseSessionDrawer,
    handleOpenTabManager,
    handleTerminalViewportChange,
  };
}
