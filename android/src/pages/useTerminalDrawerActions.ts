import { useCallback, type Dispatch, type SetStateAction } from 'react';
import { getBrowserStorage } from '../lib/browser-storage';
import {
  hideHostKey,
  hideSessionName,
  normalizeSessionDrawerFilterConfig,
  restoreAllHiddenHosts,
  restoreAllHiddenSessions,
  restoreHiddenHostKey,
  restoreHiddenSessionName,
  type SessionDrawerFilterConfig,
  type SessionDrawerFilterMode,
} from '../lib/plugin-session-drawer/session-drawer-visibility';
import type { DrawerRemoteSessionTarget } from './useTerminalDrawerProjection';

export interface DrawerCloseDialogState {
  sessionId: string;
  sessionName: string;
  title: string;
  target: DrawerRemoteSessionTarget;
  busy: boolean;
}

export interface TerminalDialogState {
  tone: 'error' | 'success' | 'info' | 'warning';
  title: string;
  message: string;
  detail?: string;
}

export interface UseTerminalDrawerActionsOptions {
  selectedHostStorageKey: string;
  setDrawerSelectedHostKey: Dispatch<SetStateAction<string | null>>;
  resolvedSessionDrawerFilterConfig: SessionDrawerFilterConfig;
  onSessionDrawerFilterConfigChange?: (next: SessionDrawerFilterConfig) => void;
  drawerUnfilteredItems: Array<{ id: string; sessionName?: string }>;
  drawerNonHiddenSessions: Array<{ id: string; sessionName?: string; title?: string }>;
  drawerCloseTargets: Map<string, { target: DrawerRemoteSessionTarget; sessionName: string; localSessionId?: string | null }>;
  drawerCloseDialog: DrawerCloseDialogState | null;
  setDrawerCloseDialog: Dispatch<SetStateAction<DrawerCloseDialogState | null>>;
  setSessionDrawerOpen: Dispatch<SetStateAction<boolean>>;
  setTerminalDialog: Dispatch<SetStateAction<TerminalDialogState | null>>;
  onCloseSession: (sessionId: string, source?: string) => void;
  onCloseDrawerRemoteSession?: (target: DrawerRemoteSessionTarget, sessionName: string) => void | Promise<void>;
}

export function useTerminalDrawerActions({
  selectedHostStorageKey,
  setDrawerSelectedHostKey,
  resolvedSessionDrawerFilterConfig,
  onSessionDrawerFilterConfigChange,
  drawerUnfilteredItems,
  drawerNonHiddenSessions,
  drawerCloseTargets,
  drawerCloseDialog,
  setDrawerCloseDialog,
  setSessionDrawerOpen,
  setTerminalDialog,
  onCloseSession,
  onCloseDrawerRemoteSession,
}: UseTerminalDrawerActionsOptions) {
  const handleSelectDrawerHost = useCallback((hostKey: string) => {
    const trimmed = hostKey.trim();
    if (!trimmed) return;
    setDrawerSelectedHostKey(trimmed);
    try {
      getBrowserStorage()?.setItem(selectedHostStorageKey, trimmed);
    } catch {
      // Ignore storage failures
    }
  }, [selectedHostStorageKey, setDrawerSelectedHostKey]);

  const handleHideSessionFromDrawer = useCallback((sessionId: string) => {
    const sessionName = drawerUnfilteredItems
      .concat(drawerNonHiddenSessions)
      .find((item) => item.id === sessionId)?.sessionName?.trim();
    if (!sessionName || !onSessionDrawerFilterConfigChange) {
      return;
    }
    onSessionDrawerFilterConfigChange(
      hideSessionName(resolvedSessionDrawerFilterConfig, sessionName),
    );
  }, [drawerNonHiddenSessions, drawerUnfilteredItems, onSessionDrawerFilterConfigChange, resolvedSessionDrawerFilterConfig]);

  const handleRestoreAllHiddenSessions = useCallback(() => {
    onSessionDrawerFilterConfigChange?.(
      restoreAllHiddenHosts(restoreAllHiddenSessions(resolvedSessionDrawerFilterConfig)),
    );
  }, [onSessionDrawerFilterConfigChange, resolvedSessionDrawerFilterConfig]);

  const handleRestoreHiddenSessionFromDrawer = useCallback((sessionName: string) => {
    onSessionDrawerFilterConfigChange?.(
      restoreHiddenSessionName(resolvedSessionDrawerFilterConfig, sessionName),
    );
  }, [onSessionDrawerFilterConfigChange, resolvedSessionDrawerFilterConfig]);

  const handleHideHostFromDrawer = useCallback((hostKey: string) => {
    const trimmed = hostKey.trim();
    if (!trimmed || !onSessionDrawerFilterConfigChange) {
      return;
    }
    onSessionDrawerFilterConfigChange(
      hideHostKey(resolvedSessionDrawerFilterConfig, trimmed),
    );
  }, [onSessionDrawerFilterConfigChange, resolvedSessionDrawerFilterConfig]);

  const handleRestoreHiddenHostFromDrawer = useCallback((hostKey: string) => {
    onSessionDrawerFilterConfigChange?.(
      restoreHiddenHostKey(resolvedSessionDrawerFilterConfig, hostKey),
    );
  }, [onSessionDrawerFilterConfigChange, resolvedSessionDrawerFilterConfig]);

  const handleRestoreAllHiddenHosts = useCallback(() => {
    onSessionDrawerFilterConfigChange?.(
      restoreAllHiddenHosts(resolvedSessionDrawerFilterConfig),
    );
  }, [onSessionDrawerFilterConfigChange, resolvedSessionDrawerFilterConfig]);

  const handleSessionDrawerFilterModeChange = useCallback((mode: SessionDrawerFilterMode) => {
    onSessionDrawerFilterConfigChange?.(
      normalizeSessionDrawerFilterConfig({
        ...resolvedSessionDrawerFilterConfig,
        mode,
      }),
    );
  }, [onSessionDrawerFilterConfigChange, resolvedSessionDrawerFilterConfig]);

  const handleCloseSessionFromDrawer = useCallback((sessionId: string) => {
    const remoteCloseTarget = drawerCloseTargets.get(sessionId);
    if (remoteCloseTarget?.target.terminalBackend === 'rex' && !remoteCloseTarget.localSessionId) {
      return;
    }
    if (remoteCloseTarget && remoteCloseTarget.localSessionId !== sessionId) {
      if (!onCloseDrawerRemoteSession) {
        setTerminalDialog({
          tone: 'error',
          title: '远程关闭不可用',
          message: '当前连接不支持关闭远程 tmux session。',
        });
        return;
      }
      const title = drawerNonHiddenSessions.find((item) => item.id === sessionId)?.title
        || remoteCloseTarget.sessionName;
      setDrawerCloseDialog({
        sessionId,
        sessionName: remoteCloseTarget.sessionName,
        title,
        target: remoteCloseTarget.target,
        busy: false,
      });
      return;
    }
    onCloseSession(sessionId, 'terminal-session-drawer-close-button');
  }, [drawerCloseTargets, drawerNonHiddenSessions, onCloseDrawerRemoteSession, onCloseSession, setDrawerCloseDialog, setTerminalDialog]);

  const handleConfirmDrawerClose = useCallback(() => {
    if (!drawerCloseDialog) {
      return;
    }
    const pending = drawerCloseDialog;
    setDrawerCloseDialog((current) => current ? { ...current, busy: true } : current);
    void (async () => {
      try {
        await onCloseDrawerRemoteSession?.(pending.target, pending.sessionName);
        setDrawerCloseDialog(null);
        setSessionDrawerOpen(false);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        console.error('[TerminalPage] Failed to close remote tmux session from drawer:', error);
        setDrawerCloseDialog(null);
        setTerminalDialog({
          tone: 'error',
          title: '关闭失败',
          message: `无法关闭 ${pending.sessionName}`,
          detail: message,
        });
      }
    })();
  }, [drawerCloseDialog, onCloseDrawerRemoteSession, setDrawerCloseDialog, setSessionDrawerOpen, setTerminalDialog]);

  return {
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
  };
}
