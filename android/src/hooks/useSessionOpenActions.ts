import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import type { OpenTabAuditReason } from './useOpenTabLifecycleEffects';
import type { OpenTabRuntimeSwitchReason } from '../lib/open-tab-runtime-switch';
import { upsertBridgeServer, type BridgeSettings } from '../lib/bridge-settings';
import type { OpenTabRuntimeRefs } from './useOpenTabRuntime';
import { runtimeDebug } from '../lib/runtime-debug';
import {
  clearClosedTabReuseKeysForOwner,
} from '../lib/open-tab-persistence';
import {
  deriveCloseOpenTabIntent,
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
  resolveRelayDeviceBridgeTarget,
  resolveRelayWebRtcFirstDeviceBridgeTarget,
  type BridgeTarget,
  type HostDraft,
} from '../lib/session-picker';
import { openConnectionPropertiesPage, type AppPageState } from '../lib/page-state';
import { normalizeRemoteTmuxSessionNames } from '../lib/tmux-session-list';
import { sanitizeTmuxSessionName } from '@zterm/shared/tmux-session-name';
import {
  createTmuxSession,
  fetchTmuxSessionCatalog,
  fetchTmuxSessions,
  killTmuxSession,
  renameTmuxSession,
} from '../lib/tmux-sessions';
import type { TerminalBackendKind, TerminalSessionCatalog, TerminalSessionCatalogEntry, TerminalSessionCollabProjection } from '@zterm/shared/protocol';
import type { Host, PersistedOpenTab, Session, SessionGroupHistory, TraversalRelayDeviceSnapshot } from '../lib/types';
import type { RelayEndpointCandidate } from '@zterm/shared/relay-directory';
import type { TerminalMuxTargetClientMessage } from '@zterm/shared/protocol';
import type { SessionCloseOptions } from '../contexts/session-context-core';
import {
  buildGeneratedSessionName,
  resolveReusableOpenSessionForTarget,
  resolveSessionGroupForTarget,
} from '../lib/session-open-helpers';
import { buildSessionSemanticOwnerKey, sessionSemanticReuseMatch } from '../lib/session-semantic-identity';
import { listOnlineTraversalRelayDaemonDevices } from '../lib/traversal-relay-devices';
import type { BridgeSettingsWriteResult } from '@zterm/shared';

type PickerMode = 'new-connection' | 'quick-tab' | 'edit-group' | null;

interface QuickTabCreateOptions {
  sessionName?: string;
  cwd?: string;
  terminalBackend?: 'tmux' | 'herdr';
}

interface SessionOpenGroupTarget {
  bridgeHost: string;
  bridgePort: number;
  daemonHostId?: string;
  relayHostId?: string;
  terminalBackend?: TerminalBackendKind;
  expectedSessionIdentity?: string;
  authToken?: string;
  relayEndpointCandidates?: RelayEndpointCandidate[];
  transportMode?: Host['transportMode'];
}

interface UseSessionOpenActionsOptions {
  bridgeSettings: BridgeSettings;
  setBridgeSettings: (
    next: BridgeSettings | ((current: BridgeSettings) => BridgeSettings),
  ) => BridgeSettingsWriteResult;
  hosts: Host[];
  sessionGroups?: SessionGroupHistory[];
  relayDevices?: TraversalRelayDeviceSnapshot[];
  deleteSessionGroup: (group: { bridgeHost: string; bridgePort: number; daemonHostId?: string }) => void;
  pruneSessionGroupSelectionToRemoteTruth: (
    target: {
      bridgeHost: string;
      bridgePort: number;
      daemonHostId?: string;
      terminalBackend?: TerminalBackendKind;
    },
    remoteSessionNames: string[],
    remoteSessionCatalog?: Array<Pick<TerminalSessionCatalogEntry, 'name' | 'cwd' | 'collab' | 'backend' | 'stableId'>>,
  ) => void;
  setSessionGroupSelection: (group: {
    name: string;
    bridgeHost: string;
    bridgePort: number;
    daemonHostId?: string;
    terminalBackend?: TerminalBackendKind;
    sessionIdentityByName?: Record<string, string>;
    authToken?: string;
    relayEndpointCandidates?: RelayEndpointCandidate[];
    sessionNames: string[];
    sessionCwdByName?: Record<string, string>;
    sessionCollabByName?: Record<string, TerminalSessionCollabProjection>;
    lastOpenedSessionName?: string;
  }) => void;
  markSessionGroupEntered: (group: {
    name?: string;
    bridgeHost: string;
    bridgePort: number;
    daemonHostId?: string;
    terminalBackend?: TerminalBackendKind;
    expectedSessionIdentity?: string;
    authToken?: string;
    relayEndpointCandidates?: RelayEndpointCandidate[];
  }, sessionName: string) => void;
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
  closeSession: (sessionId: string, options?: SessionCloseOptions) => void;
  switchSession: (sessionId: string) => void;
  renameRemoteSession: (sessionId: string, name: string) => void;
  manageTmuxSessionsOnOpenTransport?: (
    sessionId: string,
    message: TerminalMuxTargetClientMessage,
  ) => Promise<string[] | null>;
  queryTerminalSessionCatalogOnOpenTransport?: (
    sessionId: string,
    message: TerminalMuxTargetClientMessage,
  ) => Promise<TerminalSessionCatalog | null>;
  runtimeActiveSessionId: string | null;
  runtimeRefs: OpenTabRuntimeRefs;
  ensureTerminalPageVisible: () => void;
  applyOpenTabState: (
    nextState: { tabs: PersistedOpenTab[]; activeSessionId: string | null },
    options?: { preserveActiveSessionId?: string | null; switchRuntime?: OpenTabRuntimeSwitchReason },
  ) => { tabs: PersistedOpenTab[]; activeSessionId: string | null };
  onSessionsOpenedInPane?: (sessionIds: string[], paneId: string) => void;
  onError?: (message: string) => void;
  setPageState: Dispatch<SetStateAction<AppPageState>>;
  auditOpenTabsAgainstRemoteSessions: (reason: OpenTabAuditReason) => Promise<void>;
  reconnectSession: (sessionId: string) => void;
}

export interface SessionOpenActionsResult {
  pickerMode: PickerMode;
  pickerTarget: BridgeTarget | null;
  pickerInitialSessions: string[];
  pickerScopePaneId: string | null;
  handleAddNew: () => void;
  handleOpenSavedConnection: (host: Host) => boolean | void;
  handlePrepareStreamHost: (host: Host) => string;
  handleOpenQuickTabPicker: (paneId?: string, hostKey?: string, createOptions?: QuickTabCreateOptions) => void;
  handleOpenSingleTmuxSession: (target: BridgeTarget, sessionName: string) => void;
  handleOpenMultipleTmuxSessions: (target: BridgeTarget, sessionNames: string[]) => void;
  handleOpenGroupSession: (group: SessionOpenGroupTarget, sessionName: string, options?: { activate?: boolean; navigate?: boolean }) => string;
  handleRenameRemoteSession: (sessionId: string, nextSessionName: string) => Promise<void>;
  handleCloseGroupSession: (group: BridgeTarget & { name?: string; sessionNames?: string[] }, sessionName: string) => Promise<void>;
  handleOpenServerGroups: (groups: Array<{
    name: string;
    bridgeHost: string;
    bridgePort: number;
    daemonHostId?: string;
    authToken?: string;
    relayEndpointCandidates?: RelayEndpointCandidate[];
    sessionNames: string[];
  }>) => void;
  handleEditServerGroup: (group: {
    bridgeHost: string;
    bridgePort: number;
    daemonHostId?: string;
    authToken?: string;
    relayEndpointCandidates?: RelayEndpointCandidate[];
  }, sessionNames: string[]) => void;
  handleSaveServerGroupSelection: (group: {
    bridgeHost: string;
    bridgePort: number;
    daemonHostId?: string;
    authToken?: string;
  }, sessionNames: string[]) => void;
  handleDeleteServerGroup: (group: {
    bridgeHost: string;
    bridgePort: number;
    daemonHostId?: string;
  }) => void;
  handleSelectCleanSession: (target: BridgeTarget) => void;
  handleRemoteSessionsRefreshed: (target: BridgeTarget, sessionNames: string[], catalog?: TerminalSessionCatalog, auditReason?: OpenTabAuditReason) => void;
  handleForceRelaySession: (sessionId: string) => void;
  handleUseAutoSession: (sessionId: string) => void;
  handleUseWebSocketSession: (sessionId: string) => void;
  closePicker: () => void;
}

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
  const openDraftAsSessionRef = useRef<((host: HostDraft, options?: {
    rememberName?: string;
    activate?: boolean;
    navigate?: boolean;
    sessionId?: string;
  }) => { sessionId: string; host: Host }) | null>(null);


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
    if (!result || !result.ok) {
      const error = result?.error || new Error('桥接设置持久化未返回结果');
      if (requirePersistence) throw error;
      onError?.(error instanceof Error ? error.message : String(error));
    }
  }, [onError, setBridgeSettings]);

  useEffect(() => {
    sessionGroupsRef.current = sessionGroups;
  }, [sessionGroups]);

  useEffect(() => {
    relayDevicesRef.current = relayDevices;
  }, [relayDevices]);

  const openDraftAsSession = useCallback((
    draft: HostDraft,
    options?: { rememberName?: string; activate?: boolean; navigate?: boolean; sessionId?: string; savedHost?: Pick<Host, 'id' | 'createdAt'> },
  ) => {
    rememberBridgeTarget(
      normalizeBridgeTarget(draft),
      options?.rememberName || draft.name || draft.bridgeHost,
      Boolean(options?.savedHost),
    );
    const routeDraft = { ...draft, lastConnected: Date.now() };
    const sessionHost = options?.savedHost
      ? { ...routeDraft, id: options.savedHost.id, createdAt: options.savedHost.createdAt }
      : buildTransientHostFromDraft(routeDraft);
    const shouldActivate = options?.activate !== false;
    runtimeDebug('app.session.open-draft', {
      requestedSessionId: options?.sessionId || null,
      bridgeHost: draft.bridgeHost,
      bridgePort: draft.bridgePort,
      sessionName: draft.sessionName,
      activate: shouldActivate,
      navigate: options?.navigate !== false,
    });

    const shouldDeferConnectUntilActivated = shouldActivate && (
      !options?.sessionId
      || !sessionsRef.current.some(
        (session) => session.id === options.sessionId && (session.state === 'connected' || session.state === 'connecting'),
      )
    );
    const sessionId = createSession(sessionHost, {
      activate: false,
      ...(shouldDeferConnectUntilActivated ? { connect: false } : {}),
      ...(options?.sessionId ? { sessionId: options.sessionId } : {}),
    });
    pendingMaterializedOpenTabSessionIdsRef.current.add(sessionId);
    closedOpenTabSessionIdsRef.current.delete(sessionId);
    const deletedAnyReuseKey = clearClosedTabReuseKeysForOwner(closedOpenTabReuseKeysRef.current, {
      daemonHostId: sessionHost.daemonHostId || sessionHost.relayHostId,
      bridgeHost: sessionHost.bridgeHost,
      bridgePort: sessionHost.bridgePort,
      sessionName: sessionHost.sessionName,
      terminalBackend: sessionHost.terminalBackend,
      expectedSessionIdentity: sessionHost.expectedSessionIdentity,
    });
    void deletedAnyReuseKey;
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
    if (options?.navigate === false && runtimeRefs.suppressAutoTerminalNavigationRef) {
      runtimeRefs.suppressAutoTerminalNavigationRef.current = true;
    }
    applyOpenTabState(nextOpenTabState, shouldActivate ? {
      switchRuntime: 'explicit-resume',
    } : undefined);
    if (shouldActivate && sessionHost.sessionName.trim()) {
      markSessionGroupEntered({
        name: options?.rememberName || draft.name || draft.bridgeHost,
        bridgeHost: sessionHost.bridgeHost,
        bridgePort: sessionHost.bridgePort,
        daemonHostId: sessionHost.daemonHostId || sessionHost.relayHostId,
        terminalBackend: sessionHost.terminalBackend || 'tmux',
        authToken: sessionHost.authToken,
        relayEndpointCandidates: sessionHost.relayEndpointCandidates || [],
      }, sessionHost.sessionName);
    }
    if (options?.navigate !== false) {
      ensureTerminalPageVisible();
    }
    return { sessionId, host: sessionHost };
  }, [
    closedOpenTabReuseKeysRef,
    closedOpenTabSessionIdsRef,
    createSession,
    ensureTerminalPageVisible,
    openTabStateRef,
    pendingMaterializedOpenTabSessionIdsRef,
    applyOpenTabState,
    markSessionGroupEntered,
    rememberBridgeTarget,
    runtimeActiveSessionId,
  ]);

  useEffect(() => {
    openDraftAsSessionRef.current = openDraftAsSession;
  }, [openDraftAsSession]);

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

  const handleQuickConnectDraft = useCallback((draft: HostDraft, rememberName?: string, options?: { activate?: boolean; navigate?: boolean; savedHost?: Pick<Host, 'id' | 'createdAt'> }) => {
    const opened = openDraftAsSession(draft, {
      rememberName,
      activate: options?.activate !== false,
      navigate: options?.navigate !== false,
      savedHost: options?.savedHost,
    });
    if (pickerScopePaneId) {
      onSessionsOpenedInPane?.([opened.sessionId], pickerScopePaneId);
    }
    return opened.sessionId;
  }, [onSessionsOpenedInPane, openDraftAsSession, pickerScopePaneId]);

  const handleOpenMultipleTmuxSessions = useCallback((target: BridgeTarget, sessionNames: string[]) => {
    const uniqueSessionNames = [...new Set(sessionNames.map((name) => name.trim()).filter(Boolean))];
    if (uniqueSessionNames.length === 0) {
      return;
    }
    const openedSessionIds: string[] = [];
    uniqueSessionNames.forEach((sessionName, index) => {
      const draft = buildDraftFromTmuxSession(hosts, bridgeSettings.servers, target, sessionName);
      const sessionId = openDraftAsSession(draft, {
        rememberName: target.bridgeHost,
        activate: index === 0,
        navigate: false,
      }).sessionId;
      openedSessionIds.push(sessionId);
    });
    if (pickerScopePaneId && openedSessionIds.length > 0) {
      onSessionsOpenedInPane?.(openedSessionIds, pickerScopePaneId);
    }
    setPickerMode(null);
    setPickerScopePaneId(null);
    ensureTerminalPageVisible();
  }, [bridgeSettings.servers, ensureTerminalPageVisible, hosts, onSessionsOpenedInPane, openDraftAsSession, pickerScopePaneId]);

  const handleOpenSingleTmuxSession = useCallback((target: BridgeTarget, sessionName: string) => {
    const draft = buildDraftFromTmuxSession(hosts, bridgeSettings.servers, target, sessionName);
    setPickerMode(null);
    handleQuickConnectDraft(draft, target.bridgeHost);
  }, [bridgeSettings.servers, handleQuickConnectDraft, hosts]);

  const handleOpenGroupSession = useCallback((group: SessionOpenGroupTarget, sessionName: string, options?: { activate?: boolean; navigate?: boolean }) => {
    const terminalBackend = group.terminalBackend || 'tmux';
    if (terminalBackend === 'rex' && (typeof group.expectedSessionIdentity !== 'string' || !group.expectedSessionIdentity.trim())) {
      throw new Error('Rex exact session identity is required; refresh the catalog and select the session again');
    }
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
      options,
    );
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
      if (uniqueSessionNames.length === 0) {
        return;
      }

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
        if (!activeSessionId) {
          activeSessionId = sessionId;
        }
      });

    });

    if (pickerScopePaneId && openedSessionIds.length > 0) {
      onSessionsOpenedInPane?.(openedSessionIds, pickerScopePaneId);
    }
    if (activeSessionId) {
      ensureTerminalPageVisible();
    }
  }, [bridgeSettings.servers, ensureTerminalPageVisible, hosts, onSessionsOpenedInPane, openDraftAsSession, pickerScopePaneId]);

  const handleRemoteSessionsRefreshed = useCallback((
    target: BridgeTarget,
    sessionNames: string[],
    catalog?: TerminalSessionCatalog,
    auditReason: OpenTabAuditReason = 'session-picker-refresh',
  ) => {
    const normalizedSessionNames = normalizeRemoteTmuxSessionNames(sessionNames);
    const existingTmuxGroup = resolveSessionGroupForTarget(
      sessionGroupsRef.current,
      { ...target, terminalBackend: target.terminalBackend || 'tmux' },
      relayDevicesRef.current,
    );
    const preservedTmuxCwdByName = Object.fromEntries(
      Object.entries(existingTmuxGroup?.sessionCwdByName || {})
        .filter(([name, cwd]) => normalizedSessionNames.includes(name) && cwd?.trim()),
    );
    const preservedTmuxCollabByName = Object.fromEntries(
      Object.entries(existingTmuxGroup?.sessionCollabByName || {})
        .filter(([name, collab]) => normalizedSessionNames.includes(name) && Boolean(collab?.role && collab?.displayName)),
    );
    const baseGroup = {
      name: target.daemonHostId || target.relayHostId || target.bridgeHost,
      bridgeHost: target.bridgeHost,
      bridgePort: target.bridgePort,
      daemonHostId: target.daemonHostId || target.relayHostId,
      authToken: target.authToken,
      ...(target.relayEndpointCandidates?.length
        ? { relayEndpointCandidates: target.relayEndpointCandidates }
        : {}),
    };
    if (catalog) {
      const entriesByBackend = new Map<TerminalBackendKind, TerminalSessionCatalog['sessionCatalog']>();
      for (const entry of catalog.sessionCatalog) {
        const entries = entriesByBackend.get(entry.backend) || [];
        entries.push(entry);
        entriesByBackend.set(entry.backend, entries);
      }
      const currentTmuxHasNoCollab = Boolean(
        entriesByBackend.get('tmux')?.length
        && (entriesByBackend.get('tmux') || []).every((entry) => !entry.collab?.role),
      );
      for (const backend of ['tmux', 'herdr', 'rex'] as const) {
        const backendNames = normalizeRemoteTmuxSessionNames(
          (entriesByBackend.get(backend) || []).map((entry) => entry.name),
        );
        if (backendNames.length > 0) {
          setSessionGroupSelection({
            ...baseGroup,
            terminalBackend: backend,
            sessionNames: backendNames,
            sessionIdentityByName: Object.fromEntries((entriesByBackend.get(backend) || [])
              .filter((entry) => entry.stableId?.trim()).map((entry) => [entry.name.trim(), entry.stableId!])),
            ...(() => {
              const sessionCwdByName = Object.fromEntries(
                [
                  ...(backend === 'tmux' ? Object.entries(preservedTmuxCwdByName).map(([name, cwd]) => ({ name, cwd })) : []),
                  ...(entriesByBackend.get(backend) || []),
                ]
                  .filter((entry) => entry.cwd?.trim())
                  .map((entry) => [entry.name.trim(), entry.cwd!.trim()]),
              );
              return Object.keys(sessionCwdByName).length > 0 ? { sessionCwdByName } : {};
            })(),
            sessionCollabByName: Object.fromEntries(
              (entriesByBackend.get(backend) || [])
                .filter((entry) => entry.name.trim() && entry.collab?.role && entry.collab?.displayName)
                .map((entry) => [entry.name.trim(), entry.collab!]),
            ),
            ...(backend === 'tmux' && currentTmuxHasNoCollab
              ? { sessionCollabByNameCleared: true }
              : {}),
          });
        }
        pruneSessionGroupSelectionToRemoteTruth({
          bridgeHost: target.bridgeHost,
          bridgePort: target.bridgePort,
          daemonHostId: target.daemonHostId || target.relayHostId,
          terminalBackend: backend,
        }, backendNames, entriesByBackend.get(backend) || []);
      }
    } else if (target.terminalBackend !== 'rex') {
      if (normalizedSessionNames.length > 0) {
        setSessionGroupSelection({
          ...baseGroup,
          ...(target.terminalBackend === 'herdr' ? { terminalBackend: 'herdr' as const } : {}),
          sessionNames: normalizedSessionNames,
          ...(target.terminalBackend !== 'herdr' && Object.keys(preservedTmuxCwdByName).length > 0
            ? { sessionCwdByName: preservedTmuxCwdByName }
            : {}),
          ...(target.terminalBackend !== 'herdr' && Object.keys(preservedTmuxCollabByName).length > 0
            ? { sessionCollabByName: preservedTmuxCollabByName }
            : {}),
        });
      }
      pruneSessionGroupSelectionToRemoteTruth({
        bridgeHost: target.bridgeHost,
        bridgePort: target.bridgePort,
        daemonHostId: target.daemonHostId || target.relayHostId,
        ...(target.terminalBackend === 'herdr' ? { terminalBackend: 'herdr' as const } : {}),
      }, normalizedSessionNames);
    }
    void auditOpenTabsAgainstRemoteSessions(auditReason).catch((error) => {
      console.error('[App] Failed to audit remote session truth after session picker refresh:', error);
    });
  }, [auditOpenTabsAgainstRemoteSessions, pruneSessionGroupSelectionToRemoteTruth, relayDevicesRef, sessionGroupsRef, setSessionGroupSelection]);

  const manageTmuxSessionsForTarget = useCallback(async (
    target: BridgeTarget,
    message: TerminalMuxTargetClientMessage,
    fallbackOptions?: { includeEmptyCreateOptions?: boolean },
    excludedSessionIds: string[] = [],
  ) => {
    const routedMessage: TerminalMuxTargetClientMessage = message;
    const excludedSessionIdSet = new Set(
      excludedSessionIds.map((sessionId) => sessionId.trim()).filter(Boolean),
    );
    const reusableSessions = sessionsRef.current.filter(
      (session) => !excludedSessionIdSet.has(session.id),
    );
    const reusableSession = resolveReusableOpenSessionForTarget(
      reusableSessions,
      target,
      '',
      [terminalActiveSessionIdRef.current, runtimeActiveSessionId],
      false,
    );
    if (reusableSession && manageTmuxSessionsOnOpenTransport) {
      const result = await manageTmuxSessionsOnOpenTransport(reusableSession.id, routedMessage);
      if (result === null) {
        throw new Error('Existing terminal transport is unavailable for tmux management');
      }
      return result;
    }

    const settings = bridgeSettingsRef.current;
    switch (routedMessage.type) {
      case 'list-sessions':
        return fetchTmuxSessions(target, settings);
      case 'tmux-create-session':
        if (routedMessage.payload.cwd) {
          return createTmuxSession(target, settings, routedMessage.payload.sessionName, { cwd: routedMessage.payload.cwd });
        }
        return fallbackOptions?.includeEmptyCreateOptions
          ? createTmuxSession(target, settings, routedMessage.payload.sessionName, undefined)
          : createTmuxSession(target, settings, routedMessage.payload.sessionName);
      case 'tmux-rename-session':
        return renameTmuxSession(
          target,
          settings,
          routedMessage.payload.sessionName,
          routedMessage.payload.nextSessionName,
        );
      case 'tmux-kill-session':
        return killTmuxSession(target, settings, routedMessage.payload.sessionName);
      default:
        return Promise.resolve([]);
    }
  }, [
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
    if (!session) {
      throw new Error('Terminal session is unavailable');
    }
    if (session.terminalBackend === 'rex') throw new Error('Rex remote rename is unsupported');
    const currentSessionName = session.sessionName.trim();
    const requestedNextSessionName = nextSessionName.trim();
    if (!requestedNextSessionName) {
      return;
    }
    const normalizedNextSessionName = sanitizeTmuxSessionName(requestedNextSessionName);
    if (normalizedNextSessionName === currentSessionName) {
      return;
    }

    const target = normalizeBridgeTarget({
      bridgeHost: session.bridgeHost,
      bridgePort: session.bridgePort,
      daemonHostId: session.daemonHostId,
      relayHostId: session.daemonHostId,
      authToken: session.authToken,
      terminalBackend: session.terminalBackend || 'tmux',
    });
    if (!manageTmuxSessionsOnOpenTransport) {
      throw new Error('Existing terminal transport is unavailable for tmux management');
    }
    const sessionNames = await manageTmuxSessionsOnOpenTransport(sessionId, {
      type: 'tmux-rename-session',
      payload: {
        sessionName: currentSessionName,
        nextSessionName: normalizedNextSessionName,
      },
    });
    if (sessionNames === null) {
      throw new Error('Existing terminal transport is unavailable for tmux management');
    }

    renameRemoteSession(sessionId, normalizedNextSessionName);
    applyOpenTabState(renameRemoteOpenTabIntentSession(
      openTabStateRef.current,
      sessionId,
      normalizedNextSessionName,
    ));
    handleRemoteSessionsRefreshed(target, sessionNames ?? []);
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
  ) => {
    const target = normalizeBridgeTarget(group);
    if (target.terminalBackend === 'rex') throw new Error('Rex remote close is unsupported');
    const stoppedSessionIds: string[] = [];
    const stoppedSessionIdSet = new Set<string>();
    for (const session of sessionsRef.current) {
      if (session.state === 'closed') {
        continue;
      }
      if (sessionSemanticReuseMatch(session, {
        daemonHostId: target.daemonHostId || target.relayHostId,
        bridgeHost: target.bridgeHost,
        bridgePort: target.bridgePort,
        sessionName,
        terminalBackend: target.terminalBackend || 'tmux',
      })) {
        stoppedSessionIds.push(session.id);
        stoppedSessionIdSet.add(session.id);
        closeSession(session.id, { preserveTargetTransport: true });
      }
    }
    const finalizeStoppedSession = (sessionId: string) => {
      closeSession(sessionId);
      const closeResult = deriveCloseOpenTabIntent(openTabStateRef.current, sessionId, {
        runtimeActiveSessionId: runtimeActiveSessionIdRef.current,
        nextActiveCandidateSessionIds: sessionsRef.current
          .filter((candidate) => candidate.id !== sessionId)
          .map((candidate) => candidate.id),
        runtimeSessions: sessionsRef.current,
      });
      if (closeResult.closedReuseKeyVariants.length > 0) {
        for (const key of closeResult.closedReuseKeyVariants) {
          closedOpenTabReuseKeysRef.current.add(key);
        }
      }
      closedOpenTabSessionIdsRef.current.add(sessionId);
      const activeSessionWasStopped = (
        runtimeActiveSessionIdRef.current === sessionId
        || terminalActiveSessionIdRef.current === sessionId
      );
      applyOpenTabState(
        closeResult.nextState,
        activeSessionWasStopped && closeResult.nextState.activeSessionId
          ? { switchRuntime: 'explicit-resume' }
          : undefined,
      );
    };
    const hasHealthyReusableSession = Boolean(resolveReusableOpenSessionForTarget(
      sessionsRef.current.filter((candidate) => !stoppedSessionIdSet.has(candidate.id)),
      target,
      '',
      [terminalActiveSessionIdRef.current, runtimeActiveSessionId],
      false,
    ));
    let sessionNames: string[] | null | undefined;
    try {
      sessionNames = await manageTmuxSessionsForTarget(
        target,
        {
          type: 'tmux-kill-session',
          payload: {
            sessionName,
          },
        },
        undefined,
        hasHealthyReusableSession ? stoppedSessionIds : [],
      );
    } catch (killError) {
      for (const sessionId of stoppedSessionIds) {
        reconnectSession(sessionId);
      }
      throw killError;
    }
    for (const sessionId of stoppedSessionIds) {
      finalizeStoppedSession(sessionId);
    }
    handleRemoteSessionsRefreshed(target, sessionNames ?? []);
  }, [
    applyOpenTabState,
    closeSession,
    closedOpenTabReuseKeysRef,
    closedOpenTabSessionIdsRef,
    handleRemoteSessionsRefreshed,
    manageTmuxSessionsForTarget,
    openTabStateRef,
    reconnectSession,
    resolveReusableOpenSessionForTarget,
    runtimeActiveSessionIdRef,
    sessionsRef,
    terminalActiveSessionIdRef,
  ]);

  const handleSelectCleanSession = useCallback((target: BridgeTarget) => {
    rememberBridgeTarget(target, target.bridgeHost);
    const draft = buildCleanDraft(target);
    setPickerMode(null);
    if (pickerMode === 'quick-tab') {
      handleQuickConnectDraft(draft, target.bridgeHost);
      setPickerScopePaneId(null);
      return;
    }
    if (pickerMode === 'edit-group') {
      setPickerMode('edit-group');
      setPickerTarget(target);
      setPickerInitialSessions([]);
      return;
    }
    setPageState(openConnectionPropertiesPage({ draft }));
  }, [handleQuickConnectDraft, pickerMode, rememberBridgeTarget, setPageState]);

  const handleAddNew = useCallback(() => {
    openSessionPicker('new-connection', {
      initialSelectedSessions: [],
      paneId: null,
    });
  }, [openSessionPicker]);

  const handleOpenSavedConnection = useCallback((host: Host) => {
    const target = buildBridgeTargetFromHost(host);
    const existingSessionName = host.sessionName.trim();
    const historyGroup = resolveSessionGroupForTarget(
      sessionGroupsRef.current,
      target,
      relayDevicesRef.current,
    );
    const historySessionName = historyGroup?.lastOpenedSessionName?.trim() || '';
    const preferredExistingSessionName = existingSessionName || historySessionName;
    setPickerMode(null);
    setPickerScopePaneId(null);

    const activateReusableSession = (reusableSession: Pick<Session, 'id' | 'sessionName' | 'createdAt' | 'customName'>) => {
      const routeDraft = buildDraftFromTmuxSession(
        hosts,
        bridgeSettingsRef.current.servers,
        target,
        reusableSession.sessionName,
      );
      const reboundDraft = {
        ...routeDraft,
        lastConnected: Date.now(),
      };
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
      const deletedAnyReuseKey = clearClosedTabReuseKeysForOwner(closedOpenTabReuseKeysRef.current, {
        daemonHostId: routeHost.daemonHostId || routeHost.relayHostId,
        bridgeHost: routeHost.bridgeHost,
        bridgePort: routeHost.bridgePort,
        sessionName: routeHost.sessionName,
        terminalBackend: routeHost.terminalBackend,
        expectedSessionIdentity: routeHost.expectedSessionIdentity,
      });
      void deletedAnyReuseKey;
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
      applyOpenTabState(nextOpenTabState, {
        switchRuntime: 'explicit-resume',
      });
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
    };

    if (preferredExistingSessionName) {
      const reusableSession = resolveReusableOpenSessionForTarget(
        sessionsRef.current,
        target,
        preferredExistingSessionName,
        [terminalActiveSessionIdRef.current, runtimeActiveSessionId],
      );
      if (reusableSession) {
        activateReusableSession(reusableSession);
        return true;
      }
    }

    if (existingSessionName) {
      try {
        const existingTab = openTabStateRef.current.tabs.find((tab) => (
          (tab.terminalBackend || 'tmux') === (target.terminalBackend || 'tmux')
          && sessionSemanticReuseMatch(tab, { ...target, sessionName: existingSessionName })
        ));
        if (existingTab) {
          activateReusableSession({ ...existingTab, id: existingTab.sessionId });
          return true;
        }
        const draft = buildDraftFromTmuxSession(hosts, bridgeSettingsRef.current.servers, target, existingSessionName);
        handleQuickConnectDraft(draft, host.name || target.bridgeHost || target.daemonHostId || target.relayHostId, {
          savedHost: host,
        });
        return true;
      } catch (error) {
        onError?.(error instanceof Error ? error.message : String(error));
        return false;
      }
    }

    if (target.terminalBackend === 'rex') {
      onError?.('Select a Rex session from the refreshed catalog');
      return;
    }

    void (async () => {
      try {
        const reusableCatalogSession = resolveReusableOpenSessionForTarget(
          sessionsRef.current,
          target,
          '',
          [terminalActiveSessionIdRef.current, runtimeActiveSessionId],
          false,
        );
        let remoteCatalog: TerminalSessionCatalog | undefined;
        let listedSessionNames: string[] | null | undefined;
        if (reusableCatalogSession && queryTerminalSessionCatalogOnOpenTransport) {
          const catalogResult = await queryTerminalSessionCatalogOnOpenTransport(
            reusableCatalogSession.id,
            { type: 'list-sessions' },
          );
          if (catalogResult) {
            remoteCatalog = catalogResult;
            listedSessionNames = catalogResult.sessionNames;
          }
        }
        if (!listedSessionNames) {
          if (reusableCatalogSession && manageTmuxSessionsOnOpenTransport) {
            listedSessionNames = await manageTmuxSessionsForTarget(target, { type: 'list-sessions' });
          } else {
            if (typeof fetchTmuxSessionCatalog === 'function') {
              const catalogResult = await fetchTmuxSessionCatalog(target, bridgeSettingsRef.current);
              if (catalogResult && Array.isArray(catalogResult.sessionNames)) {
                remoteCatalog = catalogResult;
                listedSessionNames = catalogResult.sessionNames;
              }
            }
            if (!listedSessionNames) {
              listedSessionNames = await manageTmuxSessionsForTarget(target, { type: 'list-sessions' });
            }
          }
        }
        const remoteSessionNames = normalizeRemoteTmuxSessionNames(listedSessionNames ?? []);
        handleRemoteSessionsRefreshed(target, remoteSessionNames ?? [], remoteCatalog);
        const remoteSessionNameSet = new Set(remoteSessionNames);
        const findPreferredSessionName = (
          predicate: (entry: { name: string; title?: string; collab?: { role?: string; displayName?: string } }) => boolean,
        ) => (
          remoteCatalog?.sessionCatalog
            ?.find((entry) => remoteSessionNameSet.has(entry.name.trim()) && predicate(entry))
            ?.name.trim()
          || Object.entries(historyGroup?.sessionCollabByName || {})
            .find(([name, collab]) => remoteSessionNameSet.has(name.trim()) && predicate({ name, collab }))?.[0]?.trim()
          || ''
        );
        const ceoSessionName = findPreferredSessionName((entry) => entry.collab?.role === 'ceo');
        const jennySessionName = findPreferredSessionName((entry) => (
          /^jenny\b/i.test(entry.collab?.displayName?.trim() || '')
          || /^jenny\b/i.test(entry.title?.trim() || '')
          || /\bjenny\b/i.test(entry.name)
        ));
        let sessionName = historySessionName && remoteSessionNameSet.has(historySessionName)
          ? historySessionName
          : ceoSessionName || jennySessionName || remoteSessionNames[0] || '';
        if (!sessionName) {
          sessionName = buildGeneratedSessionName();
          await manageTmuxSessionsForTarget(target, {
            type: 'tmux-create-session',
            payload: { sessionName },
          });
        }
        const reusableSession = resolveReusableOpenSessionForTarget(
          sessionsRef.current,
          target,
          sessionName,
          [terminalActiveSessionIdRef.current, runtimeActiveSessionId],
        );
        if (reusableSession) {
          activateReusableSession(reusableSession);
          return;
        }
        const matchedCatalogEntry = remoteCatalog?.sessionCatalog?.find(
          (entry) => entry.name.trim() === sessionName,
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
        const draft = buildDraftFromTmuxSession(hosts, bridgeSettingsRef.current.servers, draftTarget, sessionName);
        handleQuickConnectDraft(draft, host.name || target.bridgeHost || target.daemonHostId || target.relayHostId);
      } catch (error) {
        onError?.(error instanceof Error ? error.message : String(error));
      }
    })();
  }, [applyOpenTabState, bridgeSettingsRef, closedOpenTabReuseKeysRef, closedOpenTabSessionIdsRef, createSession, ensureTerminalPageVisible, handleQuickConnectDraft, handleRemoteSessionsRefreshed, hosts, manageTmuxSessionsForTarget, manageTmuxSessionsOnOpenTransport, markSessionGroupEntered, openTabStateRef, pendingMaterializedOpenTabSessionIdsRef, queryTerminalSessionCatalogOnOpenTransport, runtimeActiveSessionId, sessionsRef, terminalActiveSessionIdRef]);

  const enrichTargetFromSavedHosts = useCallback((target: BridgeTarget) => {
    const daemonHostId = (target.daemonHostId || target.relayHostId || '').trim();
    if (!daemonHostId) {
      return target;
    }
    const matchedHost = hosts
      .filter((host) => (host.daemonHostId || host.relayHostId || '').trim() === daemonHostId)
      .sort((a, b) => Math.max(b.lastConnected || 0, b.createdAt || 0) - Math.max(a.lastConnected || 0, a.createdAt || 0))[0];
    if (!matchedHost) {
      return target;
    }
    return normalizeBridgeTarget({
      ...target,
      bridgeHost: target.bridgeHost || matchedHost.bridgeHost,
      bridgePort: target.bridgePort || matchedHost.bridgePort,
      daemonHostId,
      relayHostId: target.relayHostId || target.daemonHostId || matchedHost.relayHostId || matchedHost.daemonHostId,
      authToken: target.authToken || matchedHost.authToken,
      relayEndpointCandidates: target.relayEndpointCandidates || matchedHost.relayEndpointCandidates || [],
    });
  }, [hosts]);

  const resolveTargetByHostKey = useCallback((hostKey?: string) => {
    const normalizedHostKey = hostKey?.trim();
    if (!normalizedHostKey) {
      return null;
    }
    const matchedDevice = listOnlineTraversalRelayDaemonDevices(relayDevices).find((device) => (
      device.daemon.hostId.trim() === normalizedHostKey
      || device.deviceId.trim() === normalizedHostKey
      || device.deviceName.trim() === normalizedHostKey
      || (device.daemon.endpoints || []).some((endpoint) => (
        endpoint.host?.trim() === normalizedHostKey
        || `${endpoint.host?.trim() || ''}:${endpoint.port || 0}` === normalizedHostKey
      ))
    ));
    if (matchedDevice) {
      return enrichTargetFromSavedHosts(
        resolveRelayWebRtcFirstDeviceBridgeTarget(bridgeSettings.servers, matchedDevice)
          || resolveRelayDeviceBridgeTarget(bridgeSettings.servers, matchedDevice),
      );
    }
    const matchedHost = hosts
      .filter((host) => (
        host.id.trim() === normalizedHostKey
        || host.name.trim() === normalizedHostKey
        || host.daemonHostId?.trim() === normalizedHostKey
        || host.relayHostId?.trim() === normalizedHostKey
        || buildSessionSemanticOwnerKey(host) === normalizedHostKey
        || host.bridgeHost.trim() === normalizedHostKey
        || `${host.bridgeHost.trim()}:${host.bridgePort}` === normalizedHostKey
      ))
      .sort((left, right) => Math.max(right.lastConnected || 0, right.createdAt) - Math.max(left.lastConnected || 0, left.createdAt))[0];
    if (matchedHost) {
      return buildBridgeTargetFromHost(matchedHost);
    }
    const matchedPreset = bridgeSettings.servers.find((server) => (
      server.id.trim() === normalizedHostKey
      || server.name.trim() === normalizedHostKey
      || server.targetHost.trim() === normalizedHostKey
      || `${server.targetHost.trim()}:${server.targetPort}` === normalizedHostKey
      || server.relayHostId?.trim() === normalizedHostKey
      || buildSessionSemanticOwnerKey({
        daemonHostId: server.relayHostId,
        relayHostId: server.relayHostId,
        bridgeHost: server.targetHost,
        bridgePort: server.targetPort,
      }) === normalizedHostKey
    ));
    if (matchedPreset) {
      return normalizeBridgeTarget({
        bridgeHost: matchedPreset.targetHost,
        bridgePort: matchedPreset.targetPort,
        daemonHostId: matchedPreset.relayHostId,
        relayHostId: matchedPreset.relayHostId,
        authToken: matchedPreset.authToken,
      });
    }
    const matchedSession = sessionsRef.current.find((session) => (
      session.daemonHostId?.trim() === normalizedHostKey
      || session.connectionName?.trim() === normalizedHostKey
      || buildSessionSemanticOwnerKey(session) === normalizedHostKey
      || session.bridgeHost.trim() === normalizedHostKey
      || `${session.bridgeHost.trim()}:${session.bridgePort}` === normalizedHostKey
    ));
    if (matchedSession) {
      return normalizeBridgeTarget({
        bridgeHost: matchedSession.bridgeHost,
        bridgePort: matchedSession.bridgePort,
        daemonHostId: matchedSession.daemonHostId,
        relayHostId: matchedSession.daemonHostId,
        authToken: matchedSession.authToken,
      });
    }
    return null;
  }, [bridgeSettings.servers, enrichTargetFromSavedHosts, hosts, relayDevices, sessionsRef]);

  const buildBlankSessionName = useCallback(() => {
    return buildGeneratedSessionName();
  }, []);

  const handleOpenQuickTabPicker = useCallback((paneId?: string, hostKey?: string, createOptions?: QuickTabCreateOptions) => {
    const target = resolveTargetByHostKey(hostKey);
    if (target?.terminalBackend === 'rex') {
      onError?.('Rex session creation is unsupported');
      return;
    }
    if (target) {
      if (createOptions?.terminalBackend === 'herdr') {
        openSessionPicker('quick-tab', {
          target: { ...target, terminalBackend: 'herdr' },
          paneId: paneId || null,
        });
        return;
      }
      const sessionName = createOptions?.sessionName?.trim() || buildBlankSessionName();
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
          if (paneId) {
            onSessionsOpenedInPane?.([opened.sessionId], paneId);
          }
        } catch (error) {
          onError?.(error instanceof Error ? error.message : String(error));
        }
      })();
      return;
    }
    openSessionPicker('quick-tab', {
      paneId: paneId || null,
    });
  }, [
    bridgeSettings,
    buildBlankSessionName,
    hosts,
    onSessionsOpenedInPane,
    openDraftAsSession,
    openSessionPicker,
    manageTmuxSessionsForTarget,
    resolveTargetByHostKey,
  ]);

  const resolveCanonicalRelayHostId = useCallback((tab: PersistedOpenTab) => {
    const currentBridgeSettings = bridgeSettingsRef.current;
    return (
      currentBridgeSettings.servers.find((server) => (
        server.id === currentBridgeSettings.defaultServerId
        && server.targetHost === tab.bridgeHost
        && server.targetPort === tab.bridgePort
        && server.relayHostId?.trim()
      ))?.relayHostId?.trim()
      || currentBridgeSettings.servers.find((server) => (
        server.targetHost === tab.bridgeHost
        && server.targetPort === tab.bridgePort
        && server.relayHostId?.trim()
        && server.relayDeviceId?.trim()
      ))?.relayHostId?.trim()
      || ''
    );
  }, [bridgeSettingsRef]);

  const reconnectOpenTabWithHost = useCallback((sessionId: string, host: Host, tab: PersistedOpenTab, eventName: string, payload: Record<string, unknown>) => {
    runtimeDebug(eventName, payload);
    closeSession(sessionId);
    createSession(host, {
      sessionId,
      createdAt: tab.createdAt,
      customName: tab.customName,
    });
    switchSession(sessionId);
    ensureTerminalPageVisible();
  }, [closeSession, createSession, ensureTerminalPageVisible, switchSession]);

  const handleForceRelaySession = useCallback((sessionId: string) => {
    const normalizedSessionId = sessionId.trim();
    const tab = openTabStateRef.current.tabs.find((item) => item.sessionId === normalizedSessionId);
    const liveSession = sessionsRef.current.find((item) => item.id === normalizedSessionId) || null;
    const relayAccessToken = bridgeSettingsRef.current.traversalRelay?.accessToken?.trim();
    if (!relayAccessToken) {
      onError?.('请先在 Settings 登录 Relay 控制面。');
      return;
    }
    if (!tab) {
      onError?.('当前 tab 缺少连接信息，无法强制 Relay。请从 Relay Daemon 设备重新打开。');
      return;
    }
    const relayHostId = resolveCanonicalRelayHostId(tab) || tab.daemonHostId?.trim() || liveSession?.daemonHostId?.trim() || '';
    if (!relayHostId) {
      onError?.('当前 tab 缺少 daemonHostId，无法强制 Relay。请从 Relay Daemon 设备重新打开。');
      return;
    }

    const relayHost: Host = {
      id: tab.hostId || `force-relay:${tab.bridgeHost}:${tab.bridgePort}:${tab.sessionName}`,
      createdAt: tab.createdAt || Date.now(),
      name: tab.connectionName || tab.sessionName,
      bridgeHost: tab.bridgeHost,
      bridgePort: tab.bridgePort,
      daemonHostId: relayHostId,
      relayHostId,
      sessionName: tab.sessionName,
      terminalBackend: tab.terminalBackend,
      expectedSessionIdentity: tab.expectedSessionIdentity,
      authToken: tab.authToken,
      autoCommand: tab.autoCommand,
      transportMode: 'webrtc',
      authType: 'password',
      tags: [],
      pinned: false,
      lastConnected: Date.now(),
    };
    reconnectOpenTabWithHost(normalizedSessionId, relayHost, tab, 'app.session.force-relay', {
      sessionId: normalizedSessionId,
      relayHostId,
      sessionName: relayHost.sessionName,
      bridgeHost: relayHost.bridgeHost,
      bridgePort: relayHost.bridgePort,
    });
  }, [
    bridgeSettingsRef,
    openTabStateRef,
    reconnectOpenTabWithHost,
    resolveCanonicalRelayHostId,
    sessionsRef,
  ]);

  const handleUseAutoSession = useCallback((sessionId: string) => {
    const normalizedSessionId = sessionId.trim();
    const tab = openTabStateRef.current.tabs.find((item) => item.sessionId === normalizedSessionId);
    const liveSession = sessionsRef.current.find((item) => item.id === normalizedSessionId) || null;
    if (!tab) {
      onError?.('当前 tab 缺少连接信息，无法切回 Auto。请从连接列表重新打开。');
      return;
    }
    const relayHostId = tab.daemonHostId?.trim() || liveSession?.daemonHostId?.trim() || '';
    const autoHost: Host = {
      id: tab.hostId || `auto:${tab.bridgeHost}:${tab.bridgePort}:${tab.sessionName}`,
      createdAt: tab.createdAt || Date.now(),
      name: tab.connectionName || tab.sessionName,
      bridgeHost: tab.bridgeHost,
      bridgePort: tab.bridgePort,
      daemonHostId: relayHostId || undefined,
      relayHostId: relayHostId || undefined,
      sessionName: tab.sessionName,
      terminalBackend: tab.terminalBackend,
      expectedSessionIdentity: tab.expectedSessionIdentity,
      authToken: tab.authToken,
      autoCommand: tab.autoCommand,
      transportMode: 'auto',
      authType: 'password',
      tags: [],
      pinned: false,
      lastConnected: Date.now(),
    };
    reconnectOpenTabWithHost(normalizedSessionId, autoHost, tab, 'app.session.use-auto', {
      sessionId: normalizedSessionId,
      relayHostId: relayHostId || null,
      sessionName: autoHost.sessionName,
      bridgeHost: autoHost.bridgeHost,
      bridgePort: autoHost.bridgePort,
    });
  }, [openTabStateRef, reconnectOpenTabWithHost, sessionsRef]);

  const handleUseWebSocketSession = useCallback((sessionId: string) => {
    const normalizedSessionId = sessionId.trim();
    const tab = openTabStateRef.current.tabs.find((item) => item.sessionId === normalizedSessionId);
    const liveSession = sessionsRef.current.find((item) => item.id === normalizedSessionId) || null;
    if (!tab) {
      onError?.('当前 tab 缺少连接信息，无法切到直连。请从连接列表重新打开。');
      return;
    }
    const relayHostId = tab.daemonHostId?.trim() || liveSession?.daemonHostId?.trim() || '';
    const directHost: Host = {
      id: tab.hostId || `websocket:${tab.bridgeHost}:${tab.bridgePort}:${tab.sessionName}`,
      createdAt: tab.createdAt || Date.now(),
      name: tab.connectionName || tab.sessionName,
      bridgeHost: tab.bridgeHost,
      bridgePort: tab.bridgePort,
      daemonHostId: relayHostId || undefined,
      relayHostId: relayHostId || undefined,
      sessionName: tab.sessionName,
      terminalBackend: tab.terminalBackend,
      expectedSessionIdentity: tab.expectedSessionIdentity,
      authToken: tab.authToken,
      autoCommand: tab.autoCommand,
      transportMode: 'websocket',
      authType: 'password',
      tags: [],
      pinned: false,
      lastConnected: Date.now(),
    };
    reconnectOpenTabWithHost(normalizedSessionId, directHost, tab, 'app.session.use-websocket', {
      sessionId: normalizedSessionId,
      relayHostId: relayHostId || null,
      sessionName: directHost.sessionName,
      bridgeHost: directHost.bridgeHost,
      bridgePort: directHost.bridgePort,
    });
  }, [openTabStateRef, reconnectOpenTabWithHost, sessionsRef]);

  const handlePrepareStreamHost = useCallback((host: Host) => {
    const openTabSessionIds = new Set(openTabStateRef.current.tabs.map((tab) => tab.sessionId));
    const existing = sessionsRef.current.find((session) => (
      openTabSessionIds.has(session.id)
      && (
        (host.daemonHostId && session.daemonHostId === host.daemonHostId)
        || (host.bridgeHost && session.bridgeHost === host.bridgeHost && session.bridgePort === host.bridgePort)
      )
    ));
    if (existing) {
      if (existing.state !== 'connected') {
        switchSession(existing.id);
        if (existing.state !== 'connecting') {
          reconnectSession(existing.id);
        }
      }
      return existing.id;
    }
    const target = buildBridgeTargetFromHost(host);
    const preferredSessionName = host.sessionName.trim() || 'main';
    const draft = buildDraftFromTmuxSession(
      hosts,
      bridgeSettingsRef.current.servers,
      target,
      preferredSessionName,
    );
    return openDraftAsSession(draft, {
      rememberName: host.name || target.bridgeHost || target.daemonHostId || target.relayHostId,
      activate: true,
      navigate: false,
    }).sessionId;
  }, [hosts, openDraftAsSession, openTabStateRef, reconnectSession, sessionsRef, switchSession]);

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
