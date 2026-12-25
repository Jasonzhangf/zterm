// @policy-table
import { useCallback, useEffect, useRef, useState } from 'react';
import type { OpenTabAuditReason } from './useOpenTabLifecycleEffects';
import { upsertBridgeServer } from '../lib/bridge-settings';
import { runtimeDebug } from '../lib/runtime-debug';
import { clearClosedTabReuseKeysForOwner } from '../lib/open-tab-persistence';
import {
  upsertOpenTabIntentSession,
  renameRemoteOpenTabIntentSession,
} from '../lib/open-tab-intent';
import {
  buildCleanDraft,
  buildBridgeTargetFromHost,
  buildDraftFromTmuxSession,
  buildPreferredTarget,
  buildTransientHostFromDraft,
  normalizeBridgeTarget,
  type BridgeTarget,
  type HostDraft,
} from '../lib/session-picker';
import { openConnectionPropertiesPage } from '../lib/page-state';
import { normalizeRemoteTmuxSessionNames } from '../lib/tmux-session-list';
import { sanitizeTmuxSessionName } from '@zterm/shared/tmux-session-name';
import type {
  TerminalBackendKind,
  TerminalMuxTargetClientMessage,
  TerminalSessionCatalog,
} from '@zterm/shared/protocol';
import type { Host, PersistedOpenTab, Session } from '../lib/types';
import type { RelayEndpointCandidate } from '@zterm/shared/relay-directory';
import {
  buildGeneratedSessionName,
  resolveReusableOpenSessionForTarget,
  resolveSessionGroupForTarget,
} from '../lib/session-open-helpers';
import {
  sessionSemanticOwnersMatch,
  sessionSemanticReuseMatch,
} from '../lib/session-semantic-identity';
import { useSessionTransportSwitchActions } from './useSessionTransportSwitchActions';
import {
  SESSION_QUICK_TAB_OPEN_ROUTE_CHIPS,
  QUICK_TAB_OPEN_ROUTE_TABLE,
  SESSION_REMOTE_CATALOG_PICK_CHIPS,
  REMOTE_CATALOG_SESSION_PICK_TABLE,
  SESSION_SAVED_CONNECTION_ROUTE_CHIPS,
  SAVED_CONNECTION_OPEN_ROUTE_TABLE,
  SESSION_STREAM_CONTROL_PREPARE_CHIPS,
  STREAM_CONTROL_HOST_PREP_TABLE,
  dispatchTmuxTargetManagement,
  executeCloseGroupSessionFlow,
  fetchRemoteSessionCatalogOrList,
  resolveSessionOpenTargetByHostKey,
  syncRemoteSessionsCatalogGroups,
} from './session-open-action-chips';
import type {
  PickerMode,
  QuickTabCreateOptions,
  SessionOpenActionsResult,
  SessionOpenGroupTarget,
  UseSessionOpenActionsOptions,
} from './session-open-actions-types';

export type { SessionOpenActionsResult } from './session-open-actions-types';

export function useSessionOpenActions(options: UseSessionOpenActionsOptions): SessionOpenActionsResult {
  const {
    bridgeSettings,
    setBridgeSettings,
    hosts,
    sessionGroups = [],
    relayDevices = [],
    deleteSessionGroup,
    pruneSessionGroupSelectionToRemoteTruth,
    setSessionGroupSelection,
    markSessionGroupEntered,
    createSession,
    closeSession,
    switchSession,
    renameRemoteSession,
    manageTmuxSessionsOnOpenTransport,
    queryTerminalSessionCatalogOnOpenTransport,
    runtimeActiveSessionId,
    runtimeRefs,
    ensureTerminalPageVisible,
    applyOpenTabState,
    onSessionsOpenedInPane,
    onError,
    setPageState,
    auditOpenTabsAgainstRemoteSessions,
    reconnectSession,
  } = options;

  const {
    sessionsRef,
    bridgeSettingsRef,
    openTabStateRef,
    closedOpenTabSessionIdsRef,
    closedOpenTabReuseKeysRef,
    pendingMaterializedOpenTabSessionIdsRef,
    terminalActiveSessionIdRef,
    runtimeActiveSessionIdRef,
  } = runtimeRefs;

  const [pickerMode, setPickerMode] = useState<PickerMode>(null);
  const [pickerTarget, setPickerTarget] = useState<BridgeTarget | null>(null);
  const [pickerInitialSessions, setPickerInitialSessions] = useState<string[]>([]);
  const [pickerScopePaneId, setPickerScopePaneId] = useState<string | null>(null);
  const sessionGroupsRef = useRef(sessionGroups);
  const relayDevicesRef = useRef(relayDevices);

  const rememberBridgeTarget = useCallback((target: BridgeTarget, name?: string, requirePersistence = false) => {
    const result = setBridgeSettings((current) =>
      upsertBridgeServer(current, {
        name: name || target.bridgeHost,
        targetHost: target.bridgeHost,
        targetPort: target.bridgePort,
        authToken: target.authToken,
        relayHostId: target.relayHostId,
        relayDeviceId: target.relayDeviceId,
      }),
    );
    ((!result || !result.ok) ? (() => {
      const error = result?.error || new Error('桥接设置持久化未返回结果');
      ((requirePersistence) ? (() => { throw error; })() : undefined);
      onError?.(error instanceof Error ? error.message : String(error));
    })() : undefined);
  }, [onError, setBridgeSettings]);

  useEffect(() => {
    sessionGroupsRef.current = sessionGroups;
  }, [sessionGroups]);

  useEffect(() => {
    relayDevicesRef.current = relayDevices;
  }, [relayDevices]);

  const openDraftAsSession = useCallback((
    draft: HostDraft,
    draftOptions?: { rememberName?: string; activate?: boolean; navigate?: boolean; sessionId?: string; savedHost?: Pick<Host, 'id' | 'createdAt'> },
  ) => {
    rememberBridgeTarget(
      normalizeBridgeTarget(draft),
      draftOptions?.rememberName || draft.name || draft.bridgeHost,
      Boolean(draftOptions?.savedHost),
    );
    const routeDraft = { ...draft, lastConnected: Date.now() };
    const sessionHost = draftOptions?.savedHost
      ? { ...routeDraft, id: draftOptions.savedHost.id, createdAt: draftOptions.savedHost.createdAt }
      : buildTransientHostFromDraft(routeDraft);
    const shouldActivate = draftOptions?.activate !== false;
    runtimeDebug('app.session.open-draft', {
      requestedSessionId: draftOptions?.sessionId || null,
      bridgeHost: draft.bridgeHost,
      bridgePort: draft.bridgePort,
      sessionName: draft.sessionName,
      activate: shouldActivate,
      navigate: draftOptions?.navigate !== false,
    });

    const shouldDeferConnectUntilActivated = shouldActivate && draftOptions?.navigate !== false && (
      !draftOptions?.sessionId
      || !sessionsRef.current.some(
        (session) => session.id === draftOptions.sessionId && (session.state === 'connected' || session.state === 'connecting'),
      )
    );
    const sessionId = createSession(sessionHost, {
      activate: false,
      ...(shouldDeferConnectUntilActivated ? { connect: false } : {}),
      ...(draftOptions?.sessionId ? { sessionId: draftOptions.sessionId } : {}),
    });
    pendingMaterializedOpenTabSessionIdsRef.current.add(sessionId);
    closedOpenTabSessionIdsRef.current.delete(sessionId);
    clearClosedTabReuseKeysForOwner(closedOpenTabReuseKeysRef.current, {
      daemonHostId: sessionHost.daemonHostId || sessionHost.relayHostId,
      bridgeHost: sessionHost.bridgeHost,
      bridgePort: sessionHost.bridgePort,
      sessionName: sessionHost.sessionName,
      terminalBackend: sessionHost.terminalBackend,
      expectedSessionIdentity: sessionHost.expectedSessionIdentity,
    });
    const openedTab: PersistedOpenTab = {
      sessionId,
      hostId: sessionHost.id,
      connectionName: sessionHost.name,
      bridgeHost: sessionHost.bridgeHost,
      bridgePort: sessionHost.bridgePort,
      daemonHostId: sessionHost.daemonHostId || sessionHost.relayHostId,
      sessionName: sessionHost.sessionName,
      terminalBackend: sessionHost.terminalBackend || 'tmux',
      expectedSessionIdentity: sessionHost.expectedSessionIdentity,
      authToken: sessionHost.authToken,
      autoCommand: sessionHost.autoCommand,
      createdAt: Date.now(),
    };
    const nextOpenTabState = upsertOpenTabIntentSession(
      openTabStateRef.current,
      openedTab,
      {
        activate: shouldActivate,
        preserveActiveSessionId: runtimeActiveSessionId,
      },
    );
    ((draftOptions?.navigate === false && runtimeRefs.suppressAutoTerminalNavigationRef) ? (() => {
      runtimeRefs.suppressAutoTerminalNavigationRef.current = true;
    })() : undefined);
    applyOpenTabState(nextOpenTabState, shouldActivate ? {
      switchRuntime: 'explicit-resume',
    } : undefined);
    ((shouldActivate && sessionHost.sessionName.trim()) ? (() => {
      markSessionGroupEntered({
        name: draftOptions?.rememberName || draft.name || draft.bridgeHost,
        bridgeHost: sessionHost.bridgeHost,
        bridgePort: sessionHost.bridgePort,
        daemonHostId: sessionHost.daemonHostId || sessionHost.relayHostId,
        terminalBackend: sessionHost.terminalBackend || 'tmux',
        authToken: sessionHost.authToken,
        relayEndpointCandidates: sessionHost.relayEndpointCandidates || [],
      }, sessionHost.sessionName);
    })() : undefined);
    ((draftOptions?.navigate !== false) ? (() => {
      ensureTerminalPageVisible();
    })() : undefined);
    return { sessionId, host: sessionHost };
  }, [
    applyOpenTabState,
    closedOpenTabReuseKeysRef,
    closedOpenTabSessionIdsRef,
    createSession,
    ensureTerminalPageVisible,
    markSessionGroupEntered,
    openTabStateRef,
    pendingMaterializedOpenTabSessionIdsRef,
    rememberBridgeTarget,
    runtimeActiveSessionId,
    runtimeRefs.suppressAutoTerminalNavigationRef,
    sessionsRef,
  ]);

  const openSessionPicker = useCallback((mode: Exclude<PickerMode, null>, pickerOptions?: {
    target?: BridgeTarget | null;
    initialSelectedSessions?: string[];
    paneId?: string | null;
  }) => {
    setPickerMode(mode);
    setPickerInitialSessions(pickerOptions?.initialSelectedSessions || []);
    setPickerScopePaneId(pickerOptions?.paneId || null);
    const currentBridgeSettings = bridgeSettingsRef.current;
    setPickerTarget(
      pickerOptions?.target || buildPreferredTarget(
        currentBridgeSettings.servers,
        {
          bridgeHost: currentBridgeSettings.targetHost,
          bridgePort: currentBridgeSettings.targetPort,
          authToken: currentBridgeSettings.targetAuthToken,
        },
        mode === 'quick-tab'
          ? (sessionsRef.current.find((session) => session.id === terminalActiveSessionIdRef.current) || null)
          : null,
      ),
    );
  }, [bridgeSettingsRef, sessionsRef, terminalActiveSessionIdRef]);

  const handleQuickConnectDraft = useCallback((draft: HostDraft, rememberName?: string, connectOptions?: { activate?: boolean; navigate?: boolean; savedHost?: Pick<Host, 'id' | 'createdAt'> }) => {
    const opened = openDraftAsSession(draft, {
      rememberName,
      activate: connectOptions?.activate !== false,
      navigate: connectOptions?.navigate !== false,
      savedHost: connectOptions?.savedHost,
    });
    ((pickerScopePaneId) ? (() => {
      onSessionsOpenedInPane?.([opened.sessionId], pickerScopePaneId);
    })() : undefined);
    return opened.sessionId;
  }, [onSessionsOpenedInPane, openDraftAsSession, pickerScopePaneId]);

  const handleOpenMultipleTmuxSessions = useCallback((target: BridgeTarget, sessionNames: string[]) => {
const uniqueSessionNames = [...new Set(sessionNames.map((name) => name.trim()).filter(Boolean))];
return (uniqueSessionNames.length === 0) ? (() => { return; })() : (() => {
const openedSessionIds = uniqueSessionNames.map((sessionName, index) => {
      const draft = buildDraftFromTmuxSession(hosts, bridgeSettings.servers, target, sessionName);
      return openDraftAsSession(draft, {
        rememberName: target.bridgeHost,
        activate: index === 0,
        navigate: false,
      }).sessionId;
    });
((pickerScopePaneId && openedSessionIds.length > 0) ? (() => {
      onSessionsOpenedInPane?.(openedSessionIds, pickerScopePaneId);
    })() : undefined);
setPickerMode(null);
setPickerScopePaneId(null);
ensureTerminalPageVisible();
})();
}, [bridgeSettings.servers, ensureTerminalPageVisible, hosts, onSessionsOpenedInPane, openDraftAsSession, pickerScopePaneId]);

  const handleOpenSingleTmuxSession = useCallback((target: BridgeTarget, sessionName: string) => {
    const draft = buildDraftFromTmuxSession(hosts, bridgeSettings.servers, target, sessionName);
    setPickerMode(null);
    handleQuickConnectDraft(draft, target.bridgeHost);
  }, [bridgeSettings.servers, handleQuickConnectDraft, hosts]);

  const handleOpenGroupSession = useCallback((group: SessionOpenGroupTarget, sessionName: string, groupOptions?: { activate?: boolean; navigate?: boolean }) => {
const terminalBackend = group.terminalBackend || 'tmux';
return (terminalBackend === 'rex' && (typeof group.expectedSessionIdentity !== 'string' || !group.expectedSessionIdentity.trim())) ? (() => {
      throw new Error('Rex exact session identity is required; refresh the catalog and select the session again');
    })() : (() => {
return handleQuickConnectDraft(
      {
        name: `${group.bridgeHost} · ${sessionName}`,
        bridgeHost: group.bridgeHost,
        bridgePort: group.bridgePort,
        daemonHostId: group.daemonHostId,
        relayHostId: group.relayHostId || group.daemonHostId,
        terminalBackend,
        expectedSessionIdentity: group.expectedSessionIdentity,
        sessionName,
        authToken: group.authToken || '',
        relayEndpointCandidates: group.relayEndpointCandidates || [],
        transportMode: group.transportMode || 'auto',
        authType: 'password',
        password: undefined,
        privateKey: undefined,
        autoCommand: '',
        tags: [terminalBackend, sessionName],
        pinned: false,
        lastConnected: Date.now(),
      },
      group.bridgeHost,
      groupOptions,
    );
})();
}, [handleQuickConnectDraft]);

  const handleEditServerGroup = useCallback((group: {
    bridgeHost: string;
    bridgePort: number;
    daemonHostId?: string;
    relayHostId?: string;
    authToken?: string;
    relayEndpointCandidates?: RelayEndpointCandidate[];
    transportMode?: Host['transportMode'];
  }, sessionNames: string[]) => {
    openSessionPicker('edit-group', {
      target: {
        bridgeHost: group.bridgeHost,
        bridgePort: group.bridgePort,
        daemonHostId: group.daemonHostId,
        relayHostId: group.relayHostId || group.daemonHostId,
        authToken: group.authToken,
        relayEndpointCandidates: group.relayEndpointCandidates || [],
        transportMode: group.transportMode,
      },
      initialSelectedSessions: sessionNames,
    });
  }, [openSessionPicker]);

  const handleSaveServerGroupSelection = useCallback((group: {
    bridgeHost: string;
    bridgePort: number;
    daemonHostId?: string;
    terminalBackend?: TerminalBackendKind;
    authToken?: string;
    relayEndpointCandidates?: RelayEndpointCandidate[];
  }, sessionNames: string[]) => {
    setSessionGroupSelection({
      name: `${group.bridgeHost} · ${sessionNames.length} sessions`,
      bridgeHost: group.bridgeHost,
      bridgePort: group.bridgePort,
      daemonHostId: group.daemonHostId,
      terminalBackend: group.terminalBackend,
      authToken: group.authToken,
      ...(group.relayEndpointCandidates?.length
        ? { relayEndpointCandidates: group.relayEndpointCandidates }
        : {}),
      sessionNames,
    });
  }, [setSessionGroupSelection]);

  const handleDeleteServerGroup = useCallback((group: {
    bridgeHost: string;
    bridgePort: number;
    daemonHostId?: string;
  }) => {
    deleteSessionGroup(group);
  }, [deleteSessionGroup]);

  const handleOpenServerGroups = useCallback((groups: Array<{
    name: string;
    bridgeHost: string;
    bridgePort: number;
    daemonHostId?: string;
    terminalBackend?: TerminalBackendKind;
    relayHostId?: string;
    authToken?: string;
    relayEndpointCandidates?: RelayEndpointCandidate[];
    transportMode?: Host['transportMode'];
    sessionNames: string[];
  }>) => {
    let activeSessionId: string | null = null;
    const openedSessionIds: string[] = [];
    groups.forEach((group) => {
      const uniqueSessionNames = [...new Set(group.sessionNames.filter((item) => item.trim().length > 0))];
      uniqueSessionNames.forEach((sessionName, index) => {
        const draft = buildDraftFromTmuxSession(
          hosts,
          bridgeSettings.servers,
          {
            bridgeHost: group.bridgeHost,
            bridgePort: group.bridgePort,
            daemonHostId: group.daemonHostId,
            relayHostId: group.relayHostId || group.daemonHostId,
            terminalBackend: group.terminalBackend,
            authToken: group.authToken,
            relayEndpointCandidates: group.relayEndpointCandidates || [],
            transportMode: group.transportMode,
          },
          sessionName,
        );
        const sessionId = openDraftAsSession(draft, {
          rememberName: group.bridgeHost,
          activate: !activeSessionId && index === 0,
          navigate: false,
        }).sessionId;
        openedSessionIds.push(sessionId);
        ((!activeSessionId) ? (() => { activeSessionId = sessionId; })() : undefined);
      });
    });
    ((pickerScopePaneId && openedSessionIds.length > 0) ? (() => {
      onSessionsOpenedInPane?.(openedSessionIds, pickerScopePaneId);
    })() : undefined);
    ((activeSessionId) ? (() => {
      ensureTerminalPageVisible();
    })() : undefined);
  }, [bridgeSettings.servers, ensureTerminalPageVisible, hosts, onSessionsOpenedInPane, openDraftAsSession, pickerScopePaneId]);

  const handleRemoteSessionsRefreshed = useCallback((
    target: BridgeTarget,
    sessionNames: string[],
    catalog?: TerminalSessionCatalog,
    auditReason: OpenTabAuditReason = 'session-picker-refresh',
  ) => {
    syncRemoteSessionsCatalogGroups({
      target,
      sessionNames,
      catalog,
      auditReason,
      sessionGroups: sessionGroupsRef.current,
      relayDevices: relayDevicesRef.current,
      setSessionGroupSelection,
      pruneSessionGroupSelectionToRemoteTruth,
      auditOpenTabsAgainstRemoteSessions,
    });
  }, [auditOpenTabsAgainstRemoteSessions, pruneSessionGroupSelectionToRemoteTruth, setSessionGroupSelection]);

  const manageTmuxSessionsForTarget = useCallback(async (
    target: BridgeTarget,
    message: TerminalMuxTargetClientMessage,
    fallbackOptions?: { includeEmptyCreateOptions?: boolean },
    excludedSessionIds: string[] = [],
  ) => dispatchTmuxTargetManagement({
    target,
    message,
    fallbackOptions,
    excludedSessionIds,
    sessions: sessionsRef.current,
    preferredSessionIds: [terminalActiveSessionIdRef.current, runtimeActiveSessionId],
    manageTmuxSessionsOnOpenTransport,
    settings: bridgeSettingsRef.current,
  }), [
    bridgeSettingsRef,
    manageTmuxSessionsOnOpenTransport,
    runtimeActiveSessionId,
    sessionsRef,
    terminalActiveSessionIdRef,
  ]);

  const handleRenameRemoteSession = useCallback(async (
    sessionId: string,
    nextSessionName: string,
  ) => {
const session = sessionsRef.current.find((candidate) => candidate.id === sessionId);
return (!session) ? (() => { throw new Error('Terminal session is unavailable'); })() : (session.terminalBackend === 'rex') ? (() => { throw new Error('Rex remote rename is unsupported'); })() : (async () => {
const currentSessionName = session.sessionName.trim();
const requestedNextSessionName = nextSessionName.trim();
return (!requestedNextSessionName) ? (() => { return; })() : (async () => {
const normalizedNextSessionName = sanitizeTmuxSessionName(requestedNextSessionName);
return (normalizedNextSessionName === currentSessionName) ? (() => { return; })() : (async () => {
const target = normalizeBridgeTarget({
      bridgeHost: session.bridgeHost,
      bridgePort: session.bridgePort,
      daemonHostId: session.daemonHostId,
      relayHostId: session.daemonHostId,
      authToken: session.authToken,
      terminalBackend: session.terminalBackend || 'tmux',
    });
return (!manageTmuxSessionsOnOpenTransport) ? (() => {
      throw new Error('Existing terminal transport is unavailable for tmux management');
    })() : (async () => {
const sessionNames = await manageTmuxSessionsOnOpenTransport(sessionId, {
      type: 'tmux-rename-session',
      payload: {
        sessionName: currentSessionName,
        nextSessionName: normalizedNextSessionName,
      },
    });
return (sessionNames === null) ? (() => {
      throw new Error('Existing terminal transport is unavailable for tmux management');
    })() : (async () => {
renameRemoteSession(sessionId, normalizedNextSessionName);
applyOpenTabState(renameRemoteOpenTabIntentSession(
      openTabStateRef.current,
      sessionId,
      normalizedNextSessionName,
    ));
handleRemoteSessionsRefreshed(target, sessionNames ?? []);
})();
})();
})();
})();
})();
}, [
    applyOpenTabState,
    handleRemoteSessionsRefreshed,
    manageTmuxSessionsOnOpenTransport,
    openTabStateRef,
    renameRemoteSession,
    sessionsRef,
  ]);

  const handleCloseGroupSession = useCallback(async (
    group: BridgeTarget & { name?: string; sessionNames?: string[] },
    sessionName: string,
  ) => executeCloseGroupSessionFlow({
    group,
    sessionName,
    readSessions: () => sessionsRef.current,
    readOpenTabState: () => openTabStateRef.current,
    readRuntimeActiveSessionId: () => runtimeActiveSessionIdRef.current,
    readTerminalActiveSessionId: () => terminalActiveSessionIdRef.current,
    runtimeActiveSessionId,
    closedOpenTabReuseKeys: closedOpenTabReuseKeysRef.current,
    closedOpenTabSessionIds: closedOpenTabSessionIdsRef.current,
    closeSession,
    reconnectSession,
    applyOpenTabState,
    manageTmuxSessionsForTarget,
    handleRemoteSessionsRefreshed,
  }), [
    applyOpenTabState,
    closeSession,
    closedOpenTabReuseKeysRef,
    closedOpenTabSessionIdsRef,
    handleRemoteSessionsRefreshed,
    manageTmuxSessionsForTarget,
    openTabStateRef,
    reconnectSession,
    runtimeActiveSessionId,
    runtimeActiveSessionIdRef,
    sessionsRef,
    terminalActiveSessionIdRef,
  ]);

  const handleSelectCleanSession = useCallback((target: BridgeTarget) => {
rememberBridgeTarget(target, target.bridgeHost);
const draft = buildCleanDraft(target);
setPickerMode(null);
return (pickerMode === 'quick-tab') ? (() => {
      handleQuickConnectDraft(draft, target.bridgeHost);
      setPickerScopePaneId(null);
      return;
    })() : (pickerMode === 'edit-group') ? (() => {
      setPickerMode('edit-group');
      setPickerTarget(target);
      setPickerInitialSessions([]);
      return;
    })() : (() => {
setPageState(openConnectionPropertiesPage({ draft }));
})();
}, [handleQuickConnectDraft, pickerMode, rememberBridgeTarget, setPageState]);

  const handleAddNew = useCallback(() => {
    openSessionPicker('new-connection', {
      initialSelectedSessions: [],
      paneId: null,
    });
  }, [openSessionPicker]);

  const handleOpenSavedConnection = useCallback<SessionOpenActionsResult['handleOpenSavedConnection']>((host, destination) => {
const target = buildBridgeTargetFromHost(host);
const selection = destination?.selection;
const existingSessionName = host.sessionName.trim();
const historyGroup = !selection
      ? resolveSessionGroupForTarget(sessionGroupsRef.current, target, relayDevicesRef.current)
      : null;
const historySessionName = historyGroup?.lastOpenedSessionName?.trim() || '';
const preferredExistingSessionName = existingSessionName || historySessionName;
const preferredReusableSession = !selection && preferredExistingSessionName
      ? resolveReusableOpenSessionForTarget(
          sessionsRef.current,
          target,
          preferredExistingSessionName,
          [terminalActiveSessionIdRef.current, runtimeActiveSessionId],
        )
      : null;
const matchingExistingTab = !selection && !preferredReusableSession && existingSessionName
      ? openTabStateRef.current.tabs.find((tab) => (
          (tab.terminalBackend || 'tmux') === (target.terminalBackend || 'tmux')
          && sessionSemanticReuseMatch(tab, { ...target, sessionName: existingSessionName })
        ))
      : undefined;
const routeAction = SESSION_SAVED_CONNECTION_ROUTE_CHIPS.run(SAVED_CONNECTION_OPEN_ROUTE_TABLE, {
      hasExplicitSelection: Boolean(selection),
      hasReusablePreferredSession: Boolean(preferredReusableSession),
      existingSessionName,
      hasMatchingOpenTab: Boolean(matchingExistingTab),
      terminalBackend: target.terminalBackend,
    });
return (routeAction === 'run-explicit-selection' && selection && destination) ? (() => {
      void (async () => {
return (!destination.current()) ? (() => { return; })() : (async () => {
const name = 'name' in selection ? selection.name : buildGeneratedSessionName();
for (let __policyOnce2 = ('create' in selection) ? 1 : 0; __policyOnce2-- > 0;) {
          ((target.terminalBackend === 'rex') ? (() => { throw new Error('Rex 不支持创建终端会话'); })() : undefined);
          await manageTmuxSessionsForTarget(target, { type: 'tmux-create-session', payload: { sessionName: name } });
          for (let __policyOnce11 = (!destination.current()) ? 1 : 0; __policyOnce11-- > 0;) { return; }
        }
destination.opened(handleOpenGroupSession(target, name, { activate: true, navigate: false }));
})();
})().catch((error) => {
return (!destination.current()) ? (() => { return; })() : (() => {
const message = error instanceof Error ? error.message : String(error);
((destination.onFailed) ? (() => { destination.onFailed(message); })() : (() => { onError?.(message); })());
})();
});
      return;
    })() : (() => {
setPickerMode(null);
setPickerScopePaneId(null);
const activateReusableSession = (reusableSession: Pick<Session, 'id' | 'sessionName' | 'createdAt' | 'customName'>) => {
      const routeDraft = buildDraftFromTmuxSession(
        hosts,
        bridgeSettingsRef.current.servers,
        target,
        reusableSession.sessionName,
      );
      const reboundDraft = { ...routeDraft, lastConnected: Date.now() };
      const routeHost = existingSessionName === reusableSession.sessionName
        ? { ...reboundDraft, id: host.id, createdAt: host.createdAt }
        : buildTransientHostFromDraft(reboundDraft);
      const reboundSessionId = createSession(routeHost, {
        activate: false,
        connect: false,
        sessionId: reusableSession.id,
        createdAt: reusableSession.createdAt,
        customName: reusableSession.customName,
      });
      pendingMaterializedOpenTabSessionIdsRef.current.add(reboundSessionId);
      closedOpenTabSessionIdsRef.current.delete(reboundSessionId);
      clearClosedTabReuseKeysForOwner(closedOpenTabReuseKeysRef.current, {
        daemonHostId: routeHost.daemonHostId || routeHost.relayHostId,
        bridgeHost: routeHost.bridgeHost,
        bridgePort: routeHost.bridgePort,
        sessionName: routeHost.sessionName,
        terminalBackend: routeHost.terminalBackend,
        expectedSessionIdentity: routeHost.expectedSessionIdentity,
      });
      const nextOpenTabState = upsertOpenTabIntentSession(
        openTabStateRef.current,
        {
          sessionId: reusableSession.id,
          hostId: routeHost.id,
          connectionName: routeHost.name,
          bridgeHost: routeHost.bridgeHost,
          bridgePort: routeHost.bridgePort,
          daemonHostId: routeHost.daemonHostId || routeHost.relayHostId,
          sessionName: routeHost.sessionName,
          terminalBackend: routeHost.terminalBackend || 'tmux',
          expectedSessionIdentity: routeHost.expectedSessionIdentity,
          authToken: routeHost.authToken,
          autoCommand: routeHost.autoCommand,
          customName: reusableSession.customName,
          createdAt: reusableSession.createdAt || Date.now(),
        },
        {
          activate: true,
          preserveActiveSessionId: runtimeActiveSessionId,
        },
      );
      applyOpenTabState(nextOpenTabState, { switchRuntime: 'explicit-resume' });
      markSessionGroupEntered({
        name: host.name || target.bridgeHost || target.daemonHostId || target.relayHostId,
        bridgeHost: target.bridgeHost,
        bridgePort: target.bridgePort,
        daemonHostId: target.daemonHostId || target.relayHostId,
        terminalBackend: target.terminalBackend || 'tmux',
        expectedSessionIdentity: target.expectedSessionIdentity,
        authToken: target.authToken,
        relayEndpointCandidates: target.relayEndpointCandidates || [],
      }, reusableSession.sessionName);
      ensureTerminalPageVisible();
      destination?.opened(reusableSession.id);
    };
return (routeAction === 'activate-reusable-preferred' && preferredReusableSession) ? (() => {
      activateReusableSession(preferredReusableSession);
      return true;
    })() : (() => {
for (let __policyOnce3 = (routeAction === 'activate-existing-tab' || routeAction === 'connect-saved-draft') ? 1 : 0; __policyOnce3-- > 0;) {
      try {
        for (let __policyOnce13 = (routeAction === 'activate-existing-tab' && matchingExistingTab) ? 1 : 0; __policyOnce13-- > 0;) {
          activateReusableSession({ ...matchingExistingTab!, id: matchingExistingTab!.sessionId });
          return true;
        }
        const draft = buildDraftFromTmuxSession(hosts, bridgeSettingsRef.current.servers, target, existingSessionName);
        const openedId = handleQuickConnectDraft(draft, host.name || target.bridgeHost || target.daemonHostId || target.relayHostId, {
          savedHost: host,
        });
        destination?.opened(openedId);
        return true;
      } catch (error) {
        onError?.(error instanceof Error ? error.message : String(error));
        return false;
      }
    }
return (routeAction === 'reject-rex-catalog-required') ? (() => {
      onError?.('Select a Rex session from the refreshed catalog');
      return;
    })() : (() => {
void (async () => {
      try {
        const reusableCatalogSession = resolveReusableOpenSessionForTarget(
          sessionsRef.current,
          target,
          '',
          [terminalActiveSessionIdRef.current, runtimeActiveSessionId],
          false,
        );
        const { remoteCatalog, remoteSessionNames } = await fetchRemoteSessionCatalogOrList({
          target,
          reusableCatalogSessionId: reusableCatalogSession?.id ?? null,
          settings: bridgeSettingsRef.current,
          queryTerminalSessionCatalogOnOpenTransport,
          hasOpenTransportTmuxManager: Boolean(manageTmuxSessionsOnOpenTransport),
          manageTmuxSessionsForTarget,
        });
        for (let __policyOnce14 = (destination && !destination.current()) ? 1 : 0; __policyOnce14-- > 0;) { return; }
        handleRemoteSessionsRefreshed(target, remoteSessionNames, remoteCatalog);

        const picked = SESSION_REMOTE_CATALOG_PICK_CHIPS.run(REMOTE_CATALOG_SESSION_PICK_TABLE, {
          remoteSessionNames,
          historySessionName,
          remoteCatalog,
          historyCollabByName: historyGroup?.sessionCollabByName,
        });
        for (let __policyOnce4 = (picked.requiresRemoteCreate) ? 1 : 0; __policyOnce4-- > 0;) {
          await manageTmuxSessionsForTarget(target, {
            type: 'tmux-create-session',
            payload: { sessionName: picked.sessionName },
          });
          for (let __policyOnce15 = (destination && !destination.current()) ? 1 : 0; __policyOnce15-- > 0;) { return; }
        }
        const reusableSession = resolveReusableOpenSessionForTarget(
          sessionsRef.current,
          target,
          picked.sessionName,
          [terminalActiveSessionIdRef.current, runtimeActiveSessionId],
        );
        for (let __policyOnce16 = (reusableSession) ? 1 : 0; __policyOnce16-- > 0;) {
          activateReusableSession(reusableSession!);
          return;
        }
        const matchedCatalogEntry = remoteCatalog?.sessionCatalog?.find(
          (entry) => entry.name.trim() === picked.sessionName,
        );
        const draftTarget: BridgeTarget = matchedCatalogEntry
          ? {
              ...target,
              terminalBackend: matchedCatalogEntry.backend || target.terminalBackend,
              ...(matchedCatalogEntry.stableId
                ? { expectedSessionIdentity: matchedCatalogEntry.stableId }
                : {}),
            }
          : target;
        const draft = buildDraftFromTmuxSession(hosts, bridgeSettingsRef.current.servers, draftTarget, picked.sessionName);
        const openedId = handleQuickConnectDraft(draft, host.name || target.bridgeHost || target.daemonHostId || target.relayHostId);
        destination?.opened(openedId);
      } catch (error) {
        for (let __policyOnce17 = (destination && !destination.current()) ? 1 : 0; __policyOnce17-- > 0;) { return; }
        onError?.(error instanceof Error ? error.message : String(error));
      }
    })();
})();
})();
})();
}, [applyOpenTabState, bridgeSettingsRef, closedOpenTabReuseKeysRef, closedOpenTabSessionIdsRef, createSession, ensureTerminalPageVisible, handleOpenGroupSession, handleQuickConnectDraft, handleRemoteSessionsRefreshed, hosts, manageTmuxSessionsForTarget, manageTmuxSessionsOnOpenTransport, markSessionGroupEntered, onError, openTabStateRef, pendingMaterializedOpenTabSessionIdsRef, queryTerminalSessionCatalogOnOpenTransport, runtimeActiveSessionId, sessionsRef, terminalActiveSessionIdRef]);

  const handleOpenQuickTabPicker = useCallback((paneId?: string, hostKey?: string, createOptions?: QuickTabCreateOptions) => {
const target = resolveSessionOpenTargetByHostKey({
      hostKey,
      relayDevices,
      hosts,
      bridgeServers: bridgeSettings.servers,
      sessions: sessionsRef.current,
    });
const quickRoute = SESSION_QUICK_TAB_OPEN_ROUTE_CHIPS.run(QUICK_TAB_OPEN_ROUTE_TABLE, {
      target,
      requestedBackend: createOptions?.terminalBackend,
    });
return (quickRoute === 'reject-rex-create') ? (() => {
      onError?.('Rex session creation is unsupported');
      return;
    })() : (quickRoute === 'open-herdr-picker' && target) ? (() => {
      openSessionPicker('quick-tab', {
        target: { ...target, terminalBackend: 'herdr' },
        paneId: paneId || null,
      });
      return;
    })() : (quickRoute === 'create-and-open-tmux' && target) ? (() => {
      const sessionName = createOptions?.sessionName?.trim() || buildGeneratedSessionName();
      const cwd = createOptions?.cwd?.trim();
      void (async () => {
        try {
          await manageTmuxSessionsForTarget(target, {
            type: 'tmux-create-session',
            payload: {
              sessionName,
              ...(cwd ? { cwd } : {}),
            },
          }, { includeEmptyCreateOptions: true });
          const draft = buildDraftFromTmuxSession(hosts, bridgeSettings.servers, target, sessionName);
          const opened = openDraftAsSession(draft, {
            rememberName: target.bridgeHost || target.daemonHostId || target.relayHostId || hostKey,
            activate: true,
            navigate: true,
          });
          ((paneId) ? (() => {
            onSessionsOpenedInPane?.([opened.sessionId], paneId);
          })() : undefined);
        } catch (error) {
          onError?.(error instanceof Error ? error.message : String(error));
        }
      })();
      return;
    })() : (() => {
openSessionPicker('quick-tab', {
      paneId: paneId || null,
    });
})();
}, [
    bridgeSettings.servers,
    hosts,
    manageTmuxSessionsForTarget,
    onError,
    onSessionsOpenedInPane,
    openDraftAsSession,
    openSessionPicker,
    relayDevices,
    sessionsRef,
  ]);

  const {
    handleForceRelaySession,
    handleUseAutoSession,
    handleUseWebSocketSession,
  } = useSessionTransportSwitchActions({
    bridgeSettingsRef,
    openTabStateRef,
    sessionsRef,
    closeSession,
    createSession,
    switchSession,
    ensureTerminalPageVisible,
    onError,
  });

  const handlePrepareStreamHost = useCallback((host: Host, options?: { forceReconnect?: boolean }) => {
    const existing = sessionsRef.current.find((session) => (
      sessionSemanticOwnersMatch(host, session)
      && session.sessionName === '__zterm_stream_control__'
    ));
    const prepAction = SESSION_STREAM_CONTROL_PREPARE_CHIPS.run(STREAM_CONTROL_HOST_PREP_TABLE, {
      existingState: existing?.state ?? null,
      forceReconnect: Boolean(options?.forceReconnect),
    });
    const liveExisting = existing!;
    for (const __policyCond1 of [(prepAction === 'close-errored-and-create' && existing)]) { for (let __policyOnce1 = __policyCond1 ? 1 : 0; __policyOnce1-- > 0;) {
      closeSession(liveExisting.id);
    } for (let __policyElse1 = __policyCond1 ? 0 : 1; __policyElse1-- > 0;) { for (const __policyCond5 of [(prepAction === 'reconnect-existing' && existing)]) { for (let __policyOnce5 = __policyCond5 ? 1 : 0; __policyOnce5-- > 0;) {
      reconnectSession(liveExisting.id);
      return liveExisting.id;
    } for (let __policyElse5 = __policyCond5 ? 0 : 1; __policyElse5-- > 0;) { for (let __policyOnce19 = (prepAction === 'reuse-healthy-existing' && existing) ? 1 : 0; __policyOnce19-- > 0;) {
      return liveExisting.id;
    } } } } }
    const target = buildBridgeTargetFromHost(host);
    const draft = buildDraftFromTmuxSession(
      hosts,
      bridgeSettingsRef.current.servers,
      target,
      '__zterm_stream_control__',
    );
    const streamControlHost = buildTransientHostFromDraft({
      ...draft,
      name: host.name || target.bridgeHost || target.daemonHostId || target.relayHostId || 'Stream',
      sessionName: '__zterm_stream_control__',
      lastConnected: Date.now(),
    });
    return createSession(streamControlHost, {
      activate: false,
      connect: true,
    });
  }, [bridgeSettingsRef, closeSession, createSession, hosts, reconnectSession, sessionsRef]);

  const closePicker = useCallback(() => {
    setPickerMode(null);
    setPickerScopePaneId(null);
  }, []);

  return {
    pickerMode,
    pickerTarget,
    pickerInitialSessions,
    pickerScopePaneId,
    handleAddNew,
    listWorkspaceSessions: async (host) => normalizeRemoteTmuxSessionNames(
      await manageTmuxSessionsForTarget(buildBridgeTargetFromHost(host), { type: 'list-sessions' }),
    ),
    handleOpenSavedConnection,
    handleOpenQuickTabPicker,
    handleOpenSingleTmuxSession,
    handleOpenMultipleTmuxSessions,
    handleOpenGroupSession,
    handleRenameRemoteSession,
    handleCloseGroupSession,
    handleOpenServerGroups,
    handleEditServerGroup,
    handleSaveServerGroupSelection,
    handleDeleteServerGroup,
    handleSelectCleanSession,
    handleRemoteSessionsRefreshed,
    handleForceRelaySession,
    handleUseAutoSession,
    handleUseWebSocketSession,
    handlePrepareStreamHost,
    closePicker,
  };
}
