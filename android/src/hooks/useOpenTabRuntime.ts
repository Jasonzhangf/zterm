// @policy-table
import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';
import {
  persistOpenTabsState,
  readPersistedActiveSessionId,
  readPersistedOpenTabsState,
  clearLegacyTabListAndTombstoneStorage,
  resolveHostForPersistedOpenTab,
} from '../lib/open-tab-persistence';
import {
  deriveCloseOpenTabIntent,
  materializeOpenTabRuntimeSessions,
  normalizeOpenTabIntentState,
  openTabIntentStatesEqual,
} from '../lib/open-tab-intent';
import {
  buildOpenTabSessionCreateOptions,
} from '../lib/open-tab-open-policy';
import { createForegroundRefreshRuntime } from '../lib/app-foreground-refresh';
import { openTerminalPage, type AppPageState } from '../lib/page-state';
import { runtimeDebug } from '../lib/runtime-debug';
import type { OpenTabRuntimeSwitchReason } from '../lib/open-tab-runtime-switch';
import type { BridgeSettings } from '../lib/bridge-settings';
import type { Host, PersistedOpenTab, Session, SessionGroupHistory, TraversalRelayDeviceSnapshot } from '../lib/types';
import { useOpenTabLifecycleEffects, type OpenTabAuditReason } from './useOpenTabLifecycleEffects';
import { useOpenTabRestoreRuntimeSync } from './useOpenTabRestoreRuntimeSync';
import { useOpenTabSessionActions } from './useOpenTabSessionActions';
import { auditOpenTabsAgainstRemoteSessions as auditOpenTabsAgainstRemoteSessionsLib } from '../lib/remote-tab-audit';
import type {
  TerminalMuxTargetClientMessage,
  TerminalSessionCatalog,
  TerminalSessionCatalogEntry,
} from '@zterm/shared/protocol';
import type {
  SessionTargetNetworkProbeFailure,
  SessionTargetNetworkSignal,
} from '../contexts/session-context-target-network-probe-runtime';
import type { NetworkIdentityRuntime } from '../lib/network-identity';

function buildSessionStructureSignature(
  sessions: Array<Pick<
    Session,
    'id' | 'hostId' | 'connectionName' | 'bridgeHost' | 'bridgePort' | 'daemonHostId' | 'sessionName' | 'authToken' | 'autoCommand' | 'customName' | 'createdAt'
  >>,
) {
  return JSON.stringify(sessions.map((session) => ({
    id: session.id,
    hostId: session.hostId,
    connectionName: session.connectionName,
    bridgeHost: session.bridgeHost,
    bridgePort: session.bridgePort,
    daemonHostId: session.daemonHostId || '',
    sessionName: session.sessionName,
    authToken: session.authToken || '',
    autoCommand: session.autoCommand || '',
    customName: session.customName || '',
    createdAt: session.createdAt,
  })));
}

interface UseOpenTabRuntimeOptions {
  fromLiveShell?: boolean;
  bridgeSettings: BridgeSettings;
  hosts: Host[];
  hostsLoaded: boolean;
  restoreSwitchReason: OpenTabRuntimeSwitchReason;
  sessions: Session[];
  sessionGroups: SessionGroupHistory[];
  relayDevices?: TraversalRelayDeviceSnapshot[];
  runtimeActiveSessionId: string | null;
  createSession: (
    host: Host,
    options?: {
      activate?: boolean;
      connect?: boolean;
      customName?: string;
      createdAt?: number;
      sessionId?: string;
    },
  ) => string;
  closeSession: (sessionId: string) => void;
  switchSession: (sessionId: string, options?: { refreshSource?: 'explicit-resume' | 'active-reentry' }) => void;
  moveSession: (sessionId: string, toIndex: number) => void;
  renameSession: (sessionId: string, name: string) => void;
  reconnectSession: (sessionId: string) => void;
  resumeActiveSessionTransport: (sessionId: string) => boolean;
  notifyTargetNetworkSignal: (
    signal: SessionTargetNetworkSignal,
  ) => void;
  reportTargetNetworkProbeError: (failure: SessionTargetNetworkProbeFailure) => void;
  manageTmuxSessionsOnOpenTransport?: (
    sessionId: string,
    message: TerminalMuxTargetClientMessage,
  ) => Promise<string[] | null>;
  queryTerminalSessionCatalogOnOpenTransport?: (
    sessionId: string,
    message: TerminalMuxTargetClientMessage,
  ) => Promise<TerminalSessionCatalog | null>;
  clearSessionDraft: (sessionId: string) => void;
  ensureTerminalPageVisible: () => void;
  setPageState: Dispatch<SetStateAction<AppPageState>>;
  pruneSessionGroupSelectionToRemoteTruth: (
    target: { bridgeHost: string; bridgePort: number; daemonHostId?: string },
    remoteSessionNames: string[],
    remoteSessionCatalog?: TerminalSessionCatalogEntry[],
  ) => void;
  onForegroundActiveChange?: (active: boolean) => void;
  onForegroundResume?: (reason: 'visibilitychange' | 'resume' | 'appStateChange') => void;
  /** Client network-generation owner; lifecycle hook stamps status events with
   *  the current generation so the transport owner can retire stale sockets
   *  immediately when WiFi/cellular/VPN/IP changes. */
  networkIdentity?: NetworkIdentityRuntime;
  /** Native Android transport owner suppresses duplicate foreground resampling. */
  foregroundResamplesNetworkIdentity?: boolean;
  /** Gate cold-start TUI session restoration and auto-navigation on workspace TUI usage. */
  allowColdRestoreTui?: boolean;
}

export interface OpenTabRuntimeRefs {
  runtimeActiveSessionIdRef: MutableRefObject<string | null>;
  sessionsRef: MutableRefObject<Session[]>;
  hostsRef: MutableRefObject<Host[]>;
  bridgeSettingsRef: MutableRefObject<BridgeSettings>;
  openTabStateRef: MutableRefObject<{
    tabs: PersistedOpenTab[];
    activeSessionId: string | null;
  }>;
  closedOpenTabSessionIdsRef: MutableRefObject<Set<string>>;
  closedOpenTabReuseKeysRef: MutableRefObject<Set<string>>;
  pendingMaterializedOpenTabSessionIdsRef: MutableRefObject<Set<string>>;
  terminalActiveSessionIdRef: MutableRefObject<string | null>;
  ensureTerminalPageVisibleRef: MutableRefObject<() => void>;
  renameSessionRef: MutableRefObject<(sessionId: string, name: string) => void>;
  suppressAutoTerminalNavigationRef: MutableRefObject<boolean>;
}

interface ApplyOpenTabOptions {
  preserveActiveSessionId?: string | null;
  switchRuntime?: OpenTabRuntimeSwitchReason;
  markExplicitTruth?: boolean;
  requirePersistence?: boolean;
}

export interface OpenTabRuntimeResult {
  openTabState: {
    tabs: PersistedOpenTab[];
    activeSessionId: string | null;
  };
  terminalSessions: Session[];
  terminalActiveSession: Session | null;
  sessionIds: string[];
  followResetEpoch: number;
  runtimeRefs: OpenTabRuntimeRefs;
  applyOpenTabState: (
    nextState: { tabs: PersistedOpenTab[]; activeSessionId: string | null },
    options?: ApplyOpenTabOptions,
  ) => { tabs: PersistedOpenTab[]; activeSessionId: string | null };
  handleSwitchSession: (sessionId: string) => void;
  handleMoveSession: (sessionId: string, toIndex: number) => void;
  handleRenameSession: (sessionId: string, name: string) => void;
  handleCloseSession: (sessionId: string, source?: string) => void;
  handleResumeSession: (sessionId: string) => void;
  auditOpenTabsAgainstRemoteSessions: (reason: OpenTabAuditReason) => Promise<void>;
}

export function useOpenTabRuntime(options: UseOpenTabRuntimeOptions): OpenTabRuntimeResult {
  const {
    bridgeSettings,
    hosts,
    hostsLoaded,
    restoreSwitchReason,
    sessions,
    sessionGroups,
    relayDevices = [],
    runtimeActiveSessionId,
    createSession,
    closeSession,
    switchSession,
    moveSession,
    renameSession,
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
    onForegroundResume,
    allowColdRestoreTui = true,
  } = options;
  const networkIdentity = options.networkIdentity;

  const persistedOpenTabsBootstrapRef = useRef<{
    tabs: PersistedOpenTab[];
    activeSessionId: string | null;
    hasStoredValue: boolean;
  } | null>(null);
  ((persistedOpenTabsBootstrapRef.current === null) ? (() => {
    const persisted = readPersistedOpenTabsState();
    persistedOpenTabsBootstrapRef.current = {
      tabs: persisted.tabs,
      activeSessionId: readPersistedActiveSessionId(),
      hasStoredValue: persisted.hasStoredValue,
    };
  })() : undefined);
  useEffect(() => {
    const result = clearLegacyTabListAndTombstoneStorage();
    ((!result.ok) ? (() => {
      runtimeDebug('open-tabs.persistence.legacy-migration-failed', {
        error: result.error instanceof Error ? result.error.message : String(result.error),
      });
    })() : undefined);
  }, []);
  const [openTabState, setOpenTabState] = useState(() => normalizeOpenTabIntentState(
    persistedOpenTabsBootstrapRef.current!.tabs,
    persistedOpenTabsBootstrapRef.current!.activeSessionId,
  ));
  const openTabStateRef = useRef(openTabState);
  useEffect(() => {
    const flushOpenTabs = () => {
      ((hasPersistedOpenTabsTruthRef.current || openTabStateRef.current.tabs.length > 0)
        ? persistOpenTabsState(openTabStateRef.current.tabs, openTabStateRef.current.activeSessionId)
        : undefined);
    };
    const onVisibilityChange = () => {
      ((document.visibilityState === 'hidden') ? flushOpenTabs() : undefined);
    };
    window.addEventListener('beforeunload', flushOpenTabs);
    window.addEventListener('pagehide', flushOpenTabs);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      window.removeEventListener('beforeunload', flushOpenTabs);
      window.removeEventListener('pagehide', flushOpenTabs);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, []);
  const hasPersistedOpenTabsTruthRef = useRef(persistedOpenTabsBootstrapRef.current!.hasStoredValue);
  const closedOpenTabSessionIdsRef = useRef(new Set<string>());
  const closedOpenTabReuseKeysRef = useRef(new Set<string>());
  const pendingMaterializedOpenTabSessionIdsRef = useRef(new Set<string>());
  const restoredTabsHandledRef = useRef(false);
  const foregroundRefreshRuntimeRef = useRef(createForegroundRefreshRuntime());
  const sessionsRef = useRef(sessions);
  const runtimeActiveSessionIdRef = useRef<string | null>(runtimeActiveSessionId);
  const bridgeSettingsRef = useRef(bridgeSettings);
  const hostsRef = useRef(hosts);
  const ensureTerminalPageVisibleRef = useRef<() => void>(() => undefined);
  const renameSessionRef = useRef(renameSession);
  const suppressAutoTerminalNavigationRef = useRef(false);
  const remoteOpenTabAuditTokenRef = useRef(0);
  const connectedSessionIdsRef = useRef<Set<string>>(new Set(
    sessions
      .filter((session) => session.state === 'connected')
      .map((session) => session.id),
  ));
  const [followResetEpoch, setFollowResetEpoch] = useState(0);

  const sessionStructureSignature = useMemo(
    () => buildSessionStructureSignature(sessions),
    [sessions],
  );
  const sessionIdsSignature = useMemo(
    () => sessions.map((session) => session.id).join('||'),
    [sessionStructureSignature],
  );
  const sessionIds = useMemo(
    () => sessions.map((session) => session.id),
    [sessionIdsSignature, sessions],
  );

  const terminalSessions = useMemo(() => {
return (openTabState.tabs.length === 0) ? (() => {
      return [] as Session[];
    })() : (() => {
return materializeOpenTabRuntimeSessions(openTabState.tabs, sessions);
})();
}, [openTabState.tabs, sessions]);
  const terminalActiveSession = useMemo(() => {
return (terminalSessions.length === 0) ? (() => {
      return null;
    })() : (() => {
const runtimeSessionsById = new Map(terminalSessions.map((session) => [session.id, session]));
const explicitActiveSessionId = hasPersistedOpenTabsTruthRef.current
      ? openTabState.activeSessionId
      : null;
return runtimeSessionsById.get(explicitActiveSessionId || '')
      || runtimeSessionsById.get(runtimeActiveSessionId || '')
      || runtimeSessionsById.get(openTabState.activeSessionId || '')
      || terminalSessions[0]
      || null;
})();
}, [openTabState.activeSessionId, runtimeActiveSessionId, terminalSessions]);

  const terminalActiveSessionIdRef = useRef<string | null>(terminalActiveSession?.id || null);

  const persistExplicitOpenTabs = useCallback((
    tabs: PersistedOpenTab[],
    activeSessionId: string | null,
    persistOptions?: Pick<ApplyOpenTabOptions, 'markExplicitTruth' | 'requirePersistence'>,
  ) => {
    const nextState = normalizeOpenTabIntentState(tabs, activeSessionId);
    const persistResult = persistOpenTabsState(nextState.tabs, nextState.activeSessionId);
    ((!persistResult.ok) ? (() => {
      ((persistOptions?.requirePersistence) ? (() => { throw persistResult.error; })() : undefined);
      runtimeDebug('open-tabs.persistence.write-failed', {
        error: persistResult.error instanceof Error ? persistResult.error.message : String(persistResult.error),
      });
    })() : undefined);
    ((!openTabIntentStatesEqual(openTabStateRef.current, nextState)) ? (() => {
      setOpenTabState(nextState);
    })() : undefined);
    openTabStateRef.current = nextState;
    ((persistOptions?.markExplicitTruth !== false) ? (() => {
      hasPersistedOpenTabsTruthRef.current = true;
    })() : undefined);
    return nextState;
  }, []);

  const requestRuntimeActiveSessionSwitch = useCallback((
    nextActiveSessionId: string | null,
    switchReason: OpenTabRuntimeSwitchReason,
  ) => {
return (!nextActiveSessionId) ? (() => {
      return;
    })() : (() => {
const targetRuntimeSession = sessionsRef.current.find(
      (session) => session.id === nextActiveSessionId,
    ) || null;
((switchReason === 'explicit-resume'
      && !targetRuntimeSession
      && !pendingMaterializedOpenTabSessionIdsRef.current.has(nextActiveSessionId)) ? (() => {
      const tab = openTabStateRef.current.tabs.find((item) => item.sessionId === nextActiveSessionId) || null;
      ((tab) ? (() => {
        runtimeDebug('app.open-tabs.materialize-explicit-resume', {
          sessionId: nextActiveSessionId,
          bridgeHost: tab.bridgeHost,
          bridgePort: tab.bridgePort,
          daemonHostId: tab.daemonHostId || null,
          sessionName: tab.sessionName,
        });
        createSession(
          resolveHostForPersistedOpenTab({
            tab,
            hosts: hostsRef.current,
          }),
          buildOpenTabSessionCreateOptions('explicit-open', {
            customName: tab.customName,
            createdAt: tab.createdAt,
            sessionId: tab.sessionId,
          }),
        );
        pendingMaterializedOpenTabSessionIdsRef.current.add(nextActiveSessionId);
      })() : undefined);
    })() : undefined);
((nextActiveSessionId !== runtimeActiveSessionIdRef.current || switchReason === 'explicit-resume') ? (() => {
      switchSession(nextActiveSessionId, {
        refreshSource: switchReason === 'explicit-resume' ? 'explicit-resume' : 'active-reentry',
      });
    })() : undefined);
const shouldResumeUnavailableRuntime = (
      switchReason === 'explicit-resume'
      && (
        !targetRuntimeSession
        || targetRuntimeSession.state === 'idle'
        || targetRuntimeSession.state === 'closed'
        || targetRuntimeSession.state === 'disconnected'
        || targetRuntimeSession.state === 'error'
      )
    );
((shouldResumeUnavailableRuntime) ? (() => {
      resumeActiveSessionTransport(nextActiveSessionId);
    })() : undefined);
})();
}, [createSession, resumeActiveSessionTransport, switchSession]);

  const applyOpenTabState = useCallback((nextState: {
    tabs: PersistedOpenTab[];
    activeSessionId: string | null;
  }, persistOptions?: ApplyOpenTabOptions) => {
    const normalizedActiveSessionId = nextState.activeSessionId ?? persistOptions?.preserveActiveSessionId ?? null;
    const committed = persistExplicitOpenTabs(nextState.tabs, normalizedActiveSessionId, {
      markExplicitTruth: persistOptions?.switchRuntime ? true : persistOptions?.markExplicitTruth,
      requirePersistence: persistOptions?.requirePersistence,
    });
    ((persistOptions?.switchRuntime) ? (() => {
      requestRuntimeActiveSessionSwitch(committed.activeSessionId, persistOptions.switchRuntime);
    })() : undefined);
    return committed;
  }, [persistExplicitOpenTabs, requestRuntimeActiveSessionSwitch]);

  const applyClosedOpenTabIntent = useCallback((sessionId: string, closeOptions?: {
    runtimeActiveSessionId?: string | null;
    nextActiveCandidateSessionIds?: string[];
    runtimeSessions?: Array<Pick<Session, 'id' | 'bridgeHost' | 'bridgePort' | 'daemonHostId' | 'sessionName' | 'authToken'>>;
    closeRuntimeSession?: boolean;
    clearDraft?: boolean;
    source?: string;
  }) => {
const normalizedSessionId = typeof sessionId === 'string' ? sessionId.trim() : '';
return (!normalizedSessionId) ? (() => {
      return openTabStateRef.current;
    })() : (() => {
const runtimeSessions = closeOptions?.runtimeSessions || sessionsRef.current;
const closeResult = deriveCloseOpenTabIntent(openTabStateRef.current, normalizedSessionId, {
      runtimeActiveSessionId: closeOptions?.runtimeActiveSessionId ?? runtimeActiveSessionIdRef.current,
      nextActiveCandidateSessionIds: closeOptions?.nextActiveCandidateSessionIds ?? runtimeSessions.map((session) => session.id),
      runtimeSessions,
    });
((closeResult.closedReuseKeyVariants.length > 0) ? (() => {
      closeResult.closedReuseKeyVariants.forEach((key) => {
        closedOpenTabReuseKeysRef.current.add(key);
      });
    })() : undefined);
const nextOpenTabState = closeResult.nextState;
const previousActiveSessionId = openTabStateRef.current.activeSessionId;
closedOpenTabSessionIdsRef.current.add(normalizedSessionId);
const closingActiveSession = previousActiveSessionId === normalizedSessionId;
const shouldResumeSurvivor = closingActiveSession && nextOpenTabState.activeSessionId !== null;
((closeOptions?.closeRuntimeSession) ? (() => {
      closeSession(normalizedSessionId);
    })() : undefined);
applyOpenTabState(
      nextOpenTabState,
      shouldResumeSurvivor ? { switchRuntime: 'explicit-resume' } : undefined,
    );
((closeOptions?.clearDraft) ? (() => {
      clearSessionDraft(normalizedSessionId);
    })() : undefined);
setPageState((current) => {
return (current.kind !== 'terminal') ? (() => {
        return current;
      })() : (previousActiveSessionId !== normalizedSessionId) ? (() => {
        return current;
      })() : (() => {
return openTerminalPage();
})();
});
return nextOpenTabState;
})();
}, [applyOpenTabState, clearSessionDraft, closeSession, setPageState]);

  const auditOpenTabsAgainstRemoteSessions = useCallback(async (reason: OpenTabAuditReason) => {
    await auditOpenTabsAgainstRemoteSessionsLib(reason, {
      openTabStateRef,
      sessionGroups,
      bridgeSettingsRef,
      hostsRef,
      relayDevices,
      sessionsRef,
      prioritySessionIdsRef: {
        current: [terminalActiveSessionIdRef.current, runtimeActiveSessionIdRef.current],
      },
      manageTmuxSessionsOnOpenTransport,
      queryTerminalSessionCatalogOnOpenTransport,
      remoteOpenTabAuditTokenRef,
      pruneSessionGroupSelectionToRemoteTruth,
    });
  }, [manageTmuxSessionsOnOpenTransport, pruneSessionGroupSelectionToRemoteTruth, queryTerminalSessionCatalogOnOpenTransport, relayDevices, sessionGroups]);
  useEffect(() => {
    sessionsRef.current = sessions;
    runtimeActiveSessionIdRef.current = runtimeActiveSessionId;
    bridgeSettingsRef.current = bridgeSettings;
    hostsRef.current = hosts;
    terminalActiveSessionIdRef.current = terminalActiveSession?.id || null;
    sessions.forEach((session) => {
      pendingMaterializedOpenTabSessionIdsRef.current.delete(session.id);
    });
  }, [
    bridgeSettings,
    hosts,
    openTabState.activeSessionId,
    runtimeActiveSessionId,
    sessions,
    terminalActiveSession,
  ]);

  useEffect(() => {
const nextConnectedSessionIds = new Set(
      sessions
        .filter((session) => session.state === 'connected')
        .map((session) => session.id),
    );
const hasNewConnectedSession = [...nextConnectedSessionIds].some((sessionId) => !connectedSessionIdsRef.current.has(sessionId));
connectedSessionIdsRef.current = nextConnectedSessionIds;
return (!hasNewConnectedSession) ? (() => {
      return;
    })() : (() => {
void auditOpenTabsAgainstRemoteSessions('connect').catch((error) => {
      console.error('[App] Failed to audit remote session truth on connect:', error);
    });
})();
}, [auditOpenTabsAgainstRemoteSessions, sessions]);

  useEffect(() => {
    ensureTerminalPageVisibleRef.current = ensureTerminalPageVisible;
  }, [ensureTerminalPageVisible]);

  useEffect(() => {
    renameSessionRef.current = renameSession;
  }, [renameSession]);

  // Hidden stream control sessions live in SessionContext alongside TUI tabs;
  // excluding them lets persisted TUI tabs cold-restore normally on startup.
  const runtimeSessionStructure = useMemo(
    () => sessions
      .filter((session) => session.sessionName !== '__zterm_stream_control__')
      .map((session) => ({
        id: session.id,
        hostId: session.hostId,
        connectionName: session.connectionName,
        bridgeHost: session.bridgeHost,
        bridgePort: session.bridgePort,
        daemonHostId: session.daemonHostId,
        sessionName: session.sessionName,
        authToken: session.authToken,
        autoCommand: session.autoCommand,
        customName: session.customName,
        createdAt: session.createdAt,
      })),
    [sessionStructureSignature],
  );
  const runtimeTuiActiveSessionId = useMemo(
    () => (
      runtimeActiveSessionId
      && sessions.some(
        (session) => session.id === runtimeActiveSessionId && session.sessionName !== '__zterm_stream_control__',
      )
        ? runtimeActiveSessionId
        : null
    ),
    [runtimeActiveSessionId, sessionStructureSignature],
  );

  useOpenTabRestoreRuntimeSync({
    bridgeSettings,
    hosts,
    hostsLoaded,
    allowColdRestoreTui,
    restoreSwitchReason,
    runtimeActiveSessionId: runtimeTuiActiveSessionId,
    runtimeSessionStructure,
    openTabStateRef,
    restoredTabsHandledRef,
    hasPersistedOpenTabsTruthRef,
    closedOpenTabSessionIdsRef,
    closedOpenTabReuseKeysRef,
    pendingMaterializedOpenTabSessionIdsRef,
    applyOpenTabState,
    createSession,
  });

  useEffect(() => {
return (!openTabState.activeSessionId || allowColdRestoreTui === false) ? (() => {
      return;
    })() : (suppressAutoTerminalNavigationRef.current) ? (() => {
      suppressAutoTerminalNavigationRef.current = false;
      return;
    })() : (() => {
ensureTerminalPageVisible();
})();
}, [allowColdRestoreTui, ensureTerminalPageVisible, openTabState.activeSessionId]);

  const bumpFollowResetEpoch = useCallback(() => {
    setFollowResetEpoch((current) => current + 1);
  }, []);

  useOpenTabLifecycleEffects({
    sessionsRef,
    openTabStateRef,
    foregroundRefreshRuntimeRef,
    onForegroundActiveChange,
    onForegroundResume,
    auditOpenTabsAgainstRemoteSessions,
    notifyTargetNetworkSignal,
    reportTargetNetworkProbeError,
    bumpFollowResetEpoch,
    networkIdentity,
    foregroundResamplesNetworkIdentity: options.foregroundResamplesNetworkIdentity,
  });

  const {
    handleSwitchSession,
    handleMoveSession,
    handleRenameSession,
    handleCloseSession,
    handleResumeSession,
  } = useOpenTabSessionActions({
    openTabStateRef,
    sessionsRef,
    runtimeActiveSessionIdRef,
    applyOpenTabState,
    ensureTerminalPageVisible,
    moveSession,
    renameSession,
    applyClosedOpenTabIntent,
  });

  const runtimeRefs = useMemo<OpenTabRuntimeRefs>(() => ({
    runtimeActiveSessionIdRef,
    sessionsRef,
    hostsRef,
    bridgeSettingsRef,
    openTabStateRef,
    closedOpenTabSessionIdsRef,
    closedOpenTabReuseKeysRef,
    pendingMaterializedOpenTabSessionIdsRef,
    terminalActiveSessionIdRef,
    ensureTerminalPageVisibleRef,
    renameSessionRef,
    suppressAutoTerminalNavigationRef,
  }), []);

  return {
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
    handleCloseSession,
    handleResumeSession,
    auditOpenTabsAgainstRemoteSessions,
  };
}
