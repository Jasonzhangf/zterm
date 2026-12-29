import type { Dispatch, SetStateAction } from 'react';
import type { OpenTabAuditReason } from './useOpenTabLifecycleEffects';
import type { OpenTabRuntimeSwitchReason } from '../lib/open-tab-runtime-switch';
import type { BridgeSettings } from '../lib/bridge-settings';
import type { OpenTabRuntimeRefs } from './useOpenTabRuntime';
import type { BridgeTarget } from '../lib/session-picker';
import type { AppPageState } from '../lib/page-state';
import type {
  TerminalBackendKind,
  TerminalMuxTargetClientMessage,
  TerminalSessionCatalog,
  TerminalSessionCatalogEntry,
  TerminalSessionCollabProjection,
} from '@zterm/shared/protocol';
import type {
  Host,
  PersistedOpenTab,
  SessionGroupHistory,
  TraversalRelayDeviceSnapshot,
} from '../lib/types';
import type { RelayEndpointCandidate } from '@zterm/shared/relay-directory';
import type { SessionCloseOptions } from '../contexts/session-context-core';
import type { BridgeSettingsWriteResult } from '@zterm/shared';

export type PickerMode = 'new-connection' | 'quick-tab' | 'edit-group' | null;

export interface QuickTabCreateOptions {
  sessionName?: string;
  cwd?: string;
  terminalBackend?: 'tmux' | 'herdr';
}

export interface SessionOpenGroupTarget {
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

export interface UseSessionOpenActionsOptions {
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
  reconnectSession: (
    sessionId: string,
    options?: { preserveAttempt?: boolean; force?: boolean; probeOnly?: boolean },
  ) => void;
}

export interface SessionOpenActionsResult {
  pickerMode: PickerMode;
  pickerTarget: BridgeTarget | null;
  pickerInitialSessions: string[];
  pickerScopePaneId: string | null;
  handleAddNew: () => void;
  listWorkspaceSessions: (host: Host) => Promise<string[]>;
  handleOpenSavedConnection: (host: Host, destination?: {
    selection?: { name: string } | { create: true };
    current: () => boolean;
    opened: (sessionId: string) => void;
    onFailed?: (message: string) => void;
  }) => boolean | void;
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
