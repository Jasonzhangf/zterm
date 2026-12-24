// @policy-pep
import { useCallback } from 'react';
import type { MutableRefObject } from 'react';
import { runtimeDebug } from '../lib/runtime-debug';
import type { SessionViewportModeStore } from '../lib/session-viewport-mode-store';
import type { AndroidWorkspaceTab, Session, TerminalViewportChangeHandler } from '../lib/types';
import type { TerminalPageProps } from './terminal-page-types';

interface WorkspacePaneLike {
  id: string;
  activeTabId: string | null;
  tabs: AndroidWorkspaceTab[];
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
  onOpenQuickTabPicker: TerminalPageProps['onOpenQuickTabPicker'];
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
    onOpenQuickTabPicker,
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
if ((!splitVisible || workspace.panes.length < 2)) {
      return;
    } else {
const activePaneId = workspace.activePaneId;
const passivePane = workspace.panes.find((pane) => pane.id !== activePaneId) || null;
if ((!passivePane || passivePane.tabs.length <= 1)) {
      return;
    } else {
const currentIndex = passivePane.tabs.findIndex((tab) => tab.id === passivePane.activeTabId);
const nextIndex = (currentIndex + 1) % passivePane.tabs.length;
const nextTab = passivePane.tabs[nextIndex];
return (!nextTab) ? (() => {
      return;
    })() : (() => {
switchTabInPane(passivePane.id, nextTab.id);
})();
}
}
}, [splitVisible, switchTabInPane, workspace.activePaneId, workspace.panes]);

  const moveSessionToOtherPane = useCallback((sessionId: string) => {
const pane = findPaneForSession(sessionId);
if ((!pane || workspace.panes.length < 2)) {
      return;
    } else {
const targetPane = workspace.panes.find((candidate) => candidate.id !== pane.id);
return (!targetPane) ? (() => {
      return;
    })() : (() => {
assignSessionToPane(sessionId, targetPane.id);
})();
}
}, [assignSessionToPane, findPaneForSession, workspace.panes]);

  const activatePaneAndSession = useCallback((paneId: string) => {
const normalizedPaneId = paneId.trim();
if ((!normalizedPaneId)) {
      return;
    } else {
const targetPane = workspace.panes.find((pane) => pane.id === normalizedPaneId) || null;
return (!targetPane) ? (() => {
      console.error('[TerminalPage] Refused to activate missing pane.', {
        paneId: normalizedPaneId,
        workspacePaneIds: workspace.panes.map((pane) => pane.id),
      });
      return;
    })() : (() => {
const targetSessionId = targetPane.tabs.find((tab) => tab.id === targetPane.activeTabId)?.sessionId || null;
setActivePane(normalizedPaneId);
runtimeDebug('terminal.pane.activate', {
      paneId: normalizedPaneId,
      sessionId: targetSessionId,
      workspacePaneIds: workspace.panes.map((pane) => pane.id),
    });
const binding = targetPane.tabs.find(tab => tab.id === targetPane.activeTabId)?.content;
if ((targetSessionId && (!binding || binding.kind === 'tui') && targetSessionId !== activeSessionRef.current?.id)) {
      onSwitchSession(targetSessionId);
    }
})();
}
}, [activeSessionRef, onSwitchSession, setActivePane, workspace.panes]);

  const focusWorkspaceSession = useCallback((sessionId: string) => {
const targetPane = findPaneForSession(sessionId);
if ((!targetPane && attachWorkspaceSessions)) {
      attachWorkspaceSessions([sessionId], workspace.activePaneId);
      return true;
    } else {
if ((splitVisibleRef.current || targetPane)) {
      if ((!targetPane)) {
        console.error('[TerminalPage] Refused to switch split tab without a pane owner.', {
          sessionId,
          workspacePaneIds: workspace.panes.map((pane) => pane.id),
        });
        return false;
      }
      switchTabInPane(targetPane!.id, `tab-${sessionId}`);
    }
return true;
}
}, [attachWorkspaceSessions, findPaneForSession, splitVisibleRef, switchTabInPane, workspace.activePaneId, workspace.panes]);
  const handleSwitchSessionFromChrome = useCallback((sessionId: string) => {
    if ((focusWorkspaceSession(sessionId))) { onSwitchSession(sessionId); }
  }, [focusWorkspaceSession, onSwitchSession]);
  handleSwitchSessionFromChromeRef.current = handleSwitchSessionFromChrome;

  const handleOpenQuickTabPickerForPane = useCallback((
    paneId?: string,
    hostKey?: string,
    createOptions?: { sessionName?: string; cwd?: string; terminalBackend?: 'tmux' | 'herdr' },
  ) => {
    if ((paneId)) {
      activatePaneAndSession(paneId);
    }
    onOpenQuickTabPicker(paneId, hostKey, createOptions);
  }, [activatePaneAndSession, onOpenQuickTabPicker]);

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
    handleOpenQuickTabPickerForPane,
    handleTerminalViewportChange,
  };
}
