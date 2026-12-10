import { useEffect, useMemo, useRef } from 'react';
import { UNSCOPED_HOST_GROUP_KEY } from '../components/terminal/terminal-session-drawer-helpers';
import type {
  TerminalSessionDrawerHost,
  TerminalSessionDrawerHostSummary,
  TerminalSessionDrawerItem,
} from '../lib/plugin-session-drawer/session-drawer-contract';
import {
  filterSessionsByDrawerVisibility,
  resolveSessionNameForVisibility,
  sessionMatchesDrawerVisibility,
  type SessionDrawerFilterConfig,
} from '../lib/plugin-session-drawer/session-drawer-visibility';
import {
  formatSessionDisplayTitle,
  resolveSessionDisplayBackend,
} from '../lib/session-open-helpers';
import type { TerminalSessionGroupSlotName } from '../lib/session-group-viewport';
import type { Session } from '../lib/types';

export interface UseTerminalDrawerSessionListOptions {
  sessions: Session[];
  activeSession: Session | null;
  renderedPaneSessions: Session[];
  drawerRemoteSessions: {
    unfilteredItems: TerminalSessionDrawerItem[];
    unfilteredItemCount: number;
  };
  drawerHosts: TerminalSessionDrawerHost[];
  drawerHostSummaries: TerminalSessionDrawerHostSummary[];
  resolvedSessionDrawerFilterConfig: SessionDrawerFilterConfig;
  resolveSessionGroupSlot: (sessionId: string) => TerminalSessionGroupSlotName | null;
  portraitSessionDrawerEnabled: boolean;
  sessionDrawerOpen: boolean;
  setSessionDrawerOpen: (open: boolean) => void;
  suppressAutoOpen?: boolean;
}

export function useTerminalDrawerSessionList({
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
  suppressAutoOpen = false,
}: UseTerminalDrawerSessionListOptions) {
  const autoOpenedForEmptyRef = useRef(false);
  const drawerNonHiddenSessions = useMemo(() => {
    const activeSessionIds = new Set(renderedPaneSessions.map((session) => session.id));

    const catalogItems = drawerRemoteSessions.unfilteredItems.map((item) => {
      const liveSession = sessions.find((session) => session.id === item.id) || null;
      if (!liveSession) {
        return item;
      }
      const resolvedSessionName = liveSession.sessionName || item.sessionName || '';
      const displayBackend = resolveSessionDisplayBackend({
        terminalBackend: liveSession.terminalBackend || item.terminalBackend,
        expectedSessionIdentity: liveSession.expectedSessionIdentity,
        sessionName: resolvedSessionName,
      });
      return {
        ...item,
        title: formatSessionDisplayTitle({
          sessionName: resolvedSessionName,
          customName: liveSession.customName,
          title: liveSession.title,
          terminalBackend: displayBackend,
          expectedSessionIdentity: liveSession.expectedSessionIdentity,
          collab: item.collab,
        }),
        sessionName: resolvedSessionName,
        subtitle: displayBackend === 'rex'
          ? `${item.hostLabel || item.hostKey || 'unknown server'} · rex`
          : `${item.hostLabel || item.hostKey || 'unknown server'} · ${liveSession.sessionName}`,
        paneLabel: undefined,
        sessionGroupSlot: resolveSessionGroupSlot(liveSession.id),
        active: activeSessionIds.has(liveSession.id),
        terminalBackend: displayBackend,
      };
    });

    const projectedItems = new Map(catalogItems.map((item) => [item.id, item]));
    if (drawerRemoteSessions.unfilteredItemCount === 0 && activeSession && activeSession.state !== 'closed') {
      const displayBackend = resolveSessionDisplayBackend(activeSession);
      projectedItems.set(activeSession.id, {
        id: activeSession.id,
        stableKey: activeSession.id,
        title: formatSessionDisplayTitle({
          sessionName: activeSession.sessionName,
          customName: activeSession.customName,
          terminalBackend: displayBackend,
          expectedSessionIdentity: activeSession.expectedSessionIdentity,
        }),
        sessionName: activeSession.sessionName,
        subtitle: displayBackend === 'rex'
          ? `${activeSession.connectionName || activeSession.hostId || 'unknown server'} · rex`
          : `${activeSession.connectionName || activeSession.hostId || 'unknown server'} · ${activeSession.sessionName}`,
        sessionGroupSlot: resolveSessionGroupSlot(activeSession.id),
        active: activeSessionIds.has(activeSession.id),
        hostKey: activeSession.hostId,
        hostLabel: activeSession.connectionName || activeSession.hostId,
        terminalBackend: displayBackend,
        ...(activeSession.expectedSessionIdentity ? { expectedSessionIdentity: activeSession.expectedSessionIdentity } : {}),
      });
    }

    return filterSessionsByDrawerVisibility(
      [...projectedItems.values()],
      {
        ...resolvedSessionDrawerFilterConfig,
        mode: 'all',
      },
      (item) => resolveSessionNameForVisibility(item),
      (item) => item.collab,
    );
  }, [
    activeSession,
    drawerRemoteSessions.unfilteredItemCount,
    drawerRemoteSessions.unfilteredItems,
    renderedPaneSessions,
    resolveSessionGroupSlot,
    resolvedSessionDrawerFilterConfig,
    sessions,
  ]);

  const drawerSessions = useMemo(() => (
    filterSessionsByDrawerVisibility(
      drawerNonHiddenSessions,
      resolvedSessionDrawerFilterConfig,
      (item) => resolveSessionNameForVisibility(item),
      (item) => item.collab,
    )
  ), [drawerNonHiddenSessions, resolvedSessionDrawerFilterConfig]);

  const drawerUnfilteredSessionCount = useMemo(() => {
    const preFilterCount = drawerRemoteSessions.unfilteredItemCount;
    if (preFilterCount > 0) {
      return preFilterCount;
    }
    return activeSession && activeSession.state !== 'closed' ? 1 : 0;
  }, [activeSession, drawerRemoteSessions.unfilteredItemCount]);

  const drawerEffectiveHostSummaries = useMemo<TerminalSessionDrawerHostSummary[]>(() => {
    if (drawerHostSummaries.length > 0) {
      return drawerHostSummaries;
    }
    const hostKey = drawerHosts[0]?.hostKey || UNSCOPED_HOST_GROUP_KEY;
    const unfiltered = drawerUnfilteredSessionCount;
    const mode = resolvedSessionDrawerFilterConfig.mode;
    const hidden = resolvedSessionDrawerFilterConfig.hiddenSessionNames.length;
    const roleFiltered = hidden > 0
      ? 0
      : (unfiltered > 0 && !sessionMatchesDrawerVisibility('unclassified', mode) ? unfiltered : 0);
    return [{
      hostKey,
      unfilteredSessionCount: unfiltered,
      hiddenSessionCount: hidden,
      roleFilteredSessionCount: roleFiltered,
    }];
  }, [
    drawerHostSummaries,
    drawerHosts,
    drawerUnfilteredSessionCount,
    resolvedSessionDrawerFilterConfig,
  ]);

  useEffect(() => {
    if (sessions.length > 0 || suppressAutoOpen) {
      autoOpenedForEmptyRef.current = false;
      return;
    }
    if (!portraitSessionDrawerEnabled || sessionDrawerOpen || drawerHosts.length === 0 || autoOpenedForEmptyRef.current) {
      return;
    }
    autoOpenedForEmptyRef.current = true;
    setSessionDrawerOpen(true);
  }, [drawerHosts.length, portraitSessionDrawerEnabled, sessionDrawerOpen, sessions.length, setSessionDrawerOpen, suppressAutoOpen]);

  return {
    drawerNonHiddenSessions,
    drawerSessions,
    drawerUnfilteredSessionCount,
    drawerEffectiveHostSummaries,
  };
}
