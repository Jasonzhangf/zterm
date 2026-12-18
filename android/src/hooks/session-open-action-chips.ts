import {
  bindTypedChips,
  chip,
  decideRow,
  type CompositeChip,
} from '@zterm/shared';
import type {
  TerminalBackendKind,
  TerminalMuxTargetClientMessage,
  TerminalSessionCatalog,
} from '@zterm/shared/protocol';
import type { OpenTabAuditReason } from './useOpenTabLifecycleEffects';
import {
  buildBridgeTargetFromHost,
  normalizeBridgeTarget,
  resolveRelayDeviceBridgeTarget,
  resolveRelayWebRtcFirstDeviceBridgeTarget,
  type BridgeTarget,
} from '../lib/session-picker';
import { normalizeRemoteTmuxSessionNames } from '../lib/tmux-session-list';
import {
  createTmuxSession,
  fetchTmuxSessionCatalog,
  fetchTmuxSessions,
  killTmuxSession,
  renameTmuxSession,
} from '../lib/tmux-sessions';
import {
  buildGeneratedSessionName,
  resolveReusableOpenSessionForTarget,
  resolveSessionGroupForTarget,
} from '../lib/session-open-helpers';
import {
  buildSessionSemanticOwnerKey,
  sessionSemanticReuseMatch,
} from '../lib/session-semantic-identity';
import { listOnlineTraversalRelayDaemonDevices } from '../lib/traversal-relay-devices';
import { deriveCloseOpenTabIntent } from '../lib/open-tab-intent';
import type { BridgeSettings } from '../lib/bridge-settings';
import type {
  Host,
  PersistedOpenTab,
  Session,
  SessionGroupHistory,
  TraversalRelayDeviceSnapshot,
} from '../lib/types';
import type { SessionCloseOptions } from '../contexts/session-context-core';
import type { UseSessionOpenActionsOptions } from './session-open-actions-types';

type OpenTabIntentState = {
  tabs: PersistedOpenTab[];
  activeSessionId: string | null;
};

// ---------------------------------------------------------------------------
// 1. Saved Connection Open Route (@table:decisions + CompositeChip)
// ---------------------------------------------------------------------------

export type SavedConnectionOpenRouteAction =
  | 'run-explicit-selection'
  | 'activate-reusable-preferred'
  | 'activate-existing-tab'
  | 'connect-saved-draft'
  | 'reject-rex-catalog-required'
  | 'discover-remote-catalog';

export type SavedConnectionOpenRouteRow = {
  readonly hasExplicitSelection: boolean;
  readonly hasReusablePreferredSession: boolean | undefined;
  readonly hasExistingHostSessionName: boolean | undefined;
  readonly hasMatchingOpenTab: boolean | undefined;
  readonly isRexBackend: boolean | undefined;
  readonly action: SavedConnectionOpenRouteAction;
};

// @table:decisions module=session_open_action_chips object=SavedConnectionOpenRoute
export const SAVED_CONNECTION_OPEN_ROUTE_TABLE: readonly SavedConnectionOpenRouteRow[] = Object.freeze([
  {
    hasExplicitSelection: true,
    hasReusablePreferredSession: undefined,
    hasExistingHostSessionName: undefined,
    hasMatchingOpenTab: undefined,
    isRexBackend: undefined,
    action: 'run-explicit-selection',
  },
  {
    hasExplicitSelection: false,
    hasReusablePreferredSession: true,
    hasExistingHostSessionName: undefined,
    hasMatchingOpenTab: undefined,
    isRexBackend: undefined,
    action: 'activate-reusable-preferred',
  },
  {
    hasExplicitSelection: false,
    hasReusablePreferredSession: false,
    hasExistingHostSessionName: true,
    hasMatchingOpenTab: true,
    isRexBackend: undefined,
    action: 'activate-existing-tab',
  },
  {
    hasExplicitSelection: false,
    hasReusablePreferredSession: false,
    hasExistingHostSessionName: true,
    hasMatchingOpenTab: false,
    isRexBackend: undefined,
    action: 'connect-saved-draft',
  },
  {
    hasExplicitSelection: false,
    hasReusablePreferredSession: false,
    hasExistingHostSessionName: false,
    hasMatchingOpenTab: undefined,
    isRexBackend: true,
    action: 'reject-rex-catalog-required',
  },
  {
    hasExplicitSelection: false,
    hasReusablePreferredSession: false,
    hasExistingHostSessionName: false,
    hasMatchingOpenTab: undefined,
    isRexBackend: false,
    action: 'discover-remote-catalog',
  },]);

export interface SavedConnectionOpenRouteInput {
  readonly hasExplicitSelection: boolean;
  readonly hasReusablePreferredSession: boolean;
  readonly existingSessionName: string;
  readonly hasMatchingOpenTab: boolean;
  readonly terminalBackend?: TerminalBackendKind;
}

export interface SavedConnectionOpenRouteChipContext {
  readonly rules: readonly SavedConnectionOpenRouteRow[];
}

export const SESSION_SAVED_CONNECTION_ROUTE_DEFAULT_CONTEXT: SavedConnectionOpenRouteChipContext = {
  rules: SAVED_CONNECTION_OPEN_ROUTE_TABLE,
};

export const SESSION_SAVED_CONNECTION_ROUTE_CHIPS: CompositeChip<
  typeof SAVED_CONNECTION_OPEN_ROUTE_TABLE,
  SavedConnectionOpenRouteInput,
  SavedConnectionOpenRouteAction
> = bindTypedChips(
  'session.saved_connection_route.chips',
  'saved_connection_open_request',
  'saved_connection_open_route',
  [
    chip<
      typeof SAVED_CONNECTION_OPEN_ROUTE_TABLE,
      SavedConnectionOpenRouteInput,
      {
        readonly hasExplicitSelection: boolean;
        readonly hasReusablePreferredSession: boolean;
        readonly hasExistingHostSessionName: boolean;
        readonly hasMatchingOpenTab: boolean;
        readonly isRexBackend: boolean;
      }
    >(
      'normalize_saved_connection_facts',
      'saved_connection_open_request',
      'normalized_saved_connection_facts',
      'Pure',
      (_ctx, input) => ({
        hasExplicitSelection: input.hasExplicitSelection,
        hasReusablePreferredSession: input.hasReusablePreferredSession,
        hasExistingHostSessionName: input.existingSessionName.trim().length > 0,
        hasMatchingOpenTab: input.hasMatchingOpenTab,
        isRexBackend: input.terminalBackend === 'rex',
      }),
    ),
    chip<
      typeof SAVED_CONNECTION_OPEN_ROUTE_TABLE,
      {
        readonly hasExplicitSelection: boolean;
        readonly hasReusablePreferredSession: boolean;
        readonly hasExistingHostSessionName: boolean;
        readonly hasMatchingOpenTab: boolean;
        readonly isRexBackend: boolean;
      },
      SavedConnectionOpenRouteAction
    >(
      'decide_saved_connection_route',
      'normalized_saved_connection_facts',
      'saved_connection_open_route',
      'Pure',
      (table, facts) => decideRow(table, (row) => (
        row.hasExplicitSelection === facts.hasExplicitSelection
        && (
          row.hasReusablePreferredSession === undefined
          || row.hasReusablePreferredSession === facts.hasReusablePreferredSession
        )
        && (
          row.hasExistingHostSessionName === undefined
          || row.hasExistingHostSessionName === facts.hasExistingHostSessionName
        )
        && (
          row.hasMatchingOpenTab === undefined
          || row.hasMatchingOpenTab === facts.hasMatchingOpenTab
        )
        && (row.isRexBackend === undefined || row.isRexBackend === facts.isRexBackend)
      )).action,
    ),
  ],
);

// ---------------------------------------------------------------------------
// 2. Remote Catalog Session Pick (@table:decisions + CompositeChip)
// ---------------------------------------------------------------------------

export type RemoteCatalogSessionPickSource =
  | 'reuse-history'
  | 'pick-ceo'
  | 'pick-jenny'
  | 'pick-first-remote'
  | 'create-generated';

export type RemoteCatalogSessionPickRow = {
  readonly hasHistoryMatch: boolean;
  readonly hasCeoMatch: boolean | undefined;
  readonly hasJennyMatch: boolean | undefined;
  readonly hasFirstRemoteSession: boolean | undefined;
  readonly source: RemoteCatalogSessionPickSource;
  readonly requiresRemoteCreate: boolean;
};

// @table:decisions module=session_open_action_chips object=RemoteCatalogSessionPick
export const REMOTE_CATALOG_SESSION_PICK_TABLE: readonly RemoteCatalogSessionPickRow[] = Object.freeze([
  {
    hasHistoryMatch: true,
    hasCeoMatch: undefined,
    hasJennyMatch: undefined,
    hasFirstRemoteSession: undefined,
    source: 'reuse-history',
    requiresRemoteCreate: false,
  },
  {
    hasHistoryMatch: false,
    hasCeoMatch: true,
    hasJennyMatch: undefined,
    hasFirstRemoteSession: undefined,
    source: 'pick-ceo',
    requiresRemoteCreate: false,
  },
  {
    hasHistoryMatch: false,
    hasCeoMatch: false,
    hasJennyMatch: true,
    hasFirstRemoteSession: undefined,
    source: 'pick-jenny',
    requiresRemoteCreate: false,
  },
  {
    hasHistoryMatch: false,
    hasCeoMatch: false,
    hasJennyMatch: false,
    hasFirstRemoteSession: true,
    source: 'pick-first-remote',
    requiresRemoteCreate: false,
  },
  {
    hasHistoryMatch: false,
    hasCeoMatch: false,
    hasJennyMatch: false,
    hasFirstRemoteSession: false,
    source: 'create-generated',
    requiresRemoteCreate: true,
  },]);

export interface RemoteCatalogSessionPickInput {
  readonly remoteSessionNames: readonly string[];
  readonly historySessionName: string;
  readonly remoteCatalog?: TerminalSessionCatalog;
  readonly historyCollabByName?: Record<string, { role?: string; displayName?: string }>;
  readonly generateSessionName?: () => string;
}

export interface RemoteCatalogSessionPickOutput {
  readonly source: RemoteCatalogSessionPickSource;
  readonly sessionName: string;
  readonly requiresRemoteCreate: boolean;
}

interface NormalizedRemoteCatalogCandidates {
  readonly historyMatch: string;
  readonly ceoMatch: string;
  readonly jennyMatch: string;
  readonly firstRemote: string;
  readonly generateSessionName: () => string;
}

export interface RemoteCatalogSessionPickChipContext {
  readonly rules: readonly RemoteCatalogSessionPickRow[];
}

export const SESSION_REMOTE_CATALOG_PICK_DEFAULT_CONTEXT: RemoteCatalogSessionPickChipContext = {
  rules: REMOTE_CATALOG_SESSION_PICK_TABLE,
};

export const SESSION_REMOTE_CATALOG_PICK_CHIPS: CompositeChip<
  typeof REMOTE_CATALOG_SESSION_PICK_TABLE,
  RemoteCatalogSessionPickInput,
  RemoteCatalogSessionPickOutput
> = bindTypedChips(
  'session.remote_catalog_pick.chips',
  'remote_catalog_candidates',
  'remote_catalog_session_pick',
  [
    chip<
      typeof REMOTE_CATALOG_SESSION_PICK_TABLE, RemoteCatalogSessionPickInput, NormalizedRemoteCatalogCandidates>(
      'extract_catalog_role_candidates',
      'remote_catalog_candidates',
      'extracted_catalog_candidates',
      'Pure',
      (_ctx, input) => {
        const remoteSet = new Set(input.remoteSessionNames);
        const findPreferred = (
          predicate: (entry: {
            name: string;
            title?: string;
            collab?: { role?: string; displayName?: string };
          }) => boolean,
        ) => (
          input.remoteCatalog?.sessionCatalog
            ?.find((entry) => remoteSet.has(entry.name.trim()) && predicate(entry))
            ?.name.trim()
          || Object.entries(input.historyCollabByName || {})
            .find(([name, collab]) => remoteSet.has(name.trim()) && predicate({ name, collab }))?.[0]?.trim()
          || ''
        );
        const trimmedHistory = input.historySessionName.trim();
        return {
          historyMatch: trimmedHistory && remoteSet.has(trimmedHistory) ? trimmedHistory : '',
          ceoMatch: findPreferred((entry) => entry.collab?.role === 'ceo'),
          jennyMatch: findPreferred((entry) => (
            /^jenny\b/i.test(entry.collab?.displayName?.trim() || '')
            || /^jenny\b/i.test(entry.title?.trim() || '')
            || /\bjenny\b/i.test(entry.name)
          )),
          firstRemote: input.remoteSessionNames[0]?.trim() || '',
          generateSessionName: input.generateSessionName ?? buildGeneratedSessionName,
        };
      },
    ),
    chip<
      typeof REMOTE_CATALOG_SESSION_PICK_TABLE, NormalizedRemoteCatalogCandidates, RemoteCatalogSessionPickOutput>(
      'decide_preferred_remote_session',
      'extracted_catalog_candidates',
      'remote_catalog_session_pick',
      'Pure',
      (table, candidates) => {
        const row = decideRow(table, (candidate) => (
          candidate.hasHistoryMatch === Boolean(candidates.historyMatch)
          && (candidate.hasCeoMatch === undefined || candidate.hasCeoMatch === Boolean(candidates.ceoMatch))
          && (candidate.hasJennyMatch === undefined || candidate.hasJennyMatch === Boolean(candidates.jennyMatch))
          && (
            candidate.hasFirstRemoteSession === undefined
            || candidate.hasFirstRemoteSession === Boolean(candidates.firstRemote)
          )
        ));
        const sessionName =
          row.source === 'reuse-history'
            ? candidates.historyMatch
            : row.source === 'pick-ceo'
              ? candidates.ceoMatch
              : row.source === 'pick-jenny'
                ? candidates.jennyMatch
                : row.source === 'pick-first-remote'
                  ? candidates.firstRemote
                  : candidates.generateSessionName();
        return {
          source: row.source,
          sessionName,
          requiresRemoteCreate: row.requiresRemoteCreate,
        };
      },
    ),
  ],
);

// ---------------------------------------------------------------------------
// 3. Quick Tab Open Route (@table:decisions + CompositeChip)
// ---------------------------------------------------------------------------

export type QuickTabOpenRouteAction =
  | 'reject-rex-create'
  | 'open-herdr-picker'
  | 'create-and-open-tmux'
  | 'open-generic-picker';

export type QuickTabOpenRouteRow = {
  readonly hasResolvedTarget: boolean;
  readonly isRexTarget: boolean | undefined;
  readonly isHerdrRequest: boolean | undefined;
  readonly action: QuickTabOpenRouteAction;
};

// @table:decisions module=session_open_action_chips object=QuickTabOpenRoute
export const QUICK_TAB_OPEN_ROUTE_TABLE: readonly QuickTabOpenRouteRow[] = Object.freeze([
  {
    hasResolvedTarget: true,
    isRexTarget: true,
    isHerdrRequest: undefined,
    action: 'reject-rex-create',
  },
  {
    hasResolvedTarget: true,
    isRexTarget: false,
    isHerdrRequest: true,
    action: 'open-herdr-picker',
  },
  {
    hasResolvedTarget: true,
    isRexTarget: false,
    isHerdrRequest: false,
    action: 'create-and-open-tmux',
  },
  {
    hasResolvedTarget: false,
    isRexTarget: undefined,
    isHerdrRequest: undefined,
    action: 'open-generic-picker',
  },]);

export interface QuickTabOpenRouteInput {
  readonly target: BridgeTarget | null;
  readonly requestedBackend?: TerminalBackendKind;
}

export interface QuickTabOpenRouteChipContext {
  readonly rules: readonly QuickTabOpenRouteRow[];
}

export const SESSION_QUICK_TAB_OPEN_ROUTE_DEFAULT_CONTEXT: QuickTabOpenRouteChipContext = {
  rules: QUICK_TAB_OPEN_ROUTE_TABLE,
};

export const SESSION_QUICK_TAB_OPEN_ROUTE_CHIPS: CompositeChip<
  typeof QUICK_TAB_OPEN_ROUTE_TABLE,
  QuickTabOpenRouteInput,
  QuickTabOpenRouteAction
> = bindTypedChips(
  'session.quick_tab_open_route.chips',
  'quick_tab_request',
  'quick_tab_route_action',
  [
    chip<
      typeof QUICK_TAB_OPEN_ROUTE_TABLE,
      QuickTabOpenRouteInput,
      {
        readonly hasResolvedTarget: boolean;
        readonly isRexTarget: boolean;
        readonly isHerdrRequest: boolean;
      }
    >(
      'inspect_quick_tab_target',
      'quick_tab_request',
      'normalized_quick_tab_facts',
      'Pure',
      (_ctx, input) => ({
        hasResolvedTarget: input.target !== null,
        isRexTarget: input.target?.terminalBackend === 'rex',
        isHerdrRequest: input.requestedBackend === 'herdr',
      }),
    ),
    chip<
      typeof QUICK_TAB_OPEN_ROUTE_TABLE,
      {
        readonly hasResolvedTarget: boolean;
        readonly isRexTarget: boolean;
        readonly isHerdrRequest: boolean;
      },
      QuickTabOpenRouteAction
    >(
      'decide_quick_tab_route',
      'normalized_quick_tab_facts',
      'quick_tab_route_action',
      'Pure',
      (table, facts) => decideRow(table, (row) => (
        row.hasResolvedTarget === facts.hasResolvedTarget
        && (row.isRexTarget === undefined || row.isRexTarget === facts.isRexTarget)
        && (row.isHerdrRequest === undefined || row.isHerdrRequest === facts.isHerdrRequest)
      )).action,
    ),
  ],
);

// ---------------------------------------------------------------------------
// 4. Stream Control Host Preparation (@table:decisions + CompositeChip)
// ---------------------------------------------------------------------------

export type StreamControlHostPrepAction =
  | 'close-errored-and-create'
  | 'reconnect-existing'
  | 'reuse-healthy-existing'
  | 'create-new-control';

export type StreamControlHostPrepRow = {
  readonly hasExisting: boolean;
  readonly isErrorState: boolean | undefined;
  readonly needsReconnect: boolean | undefined;
  readonly action: StreamControlHostPrepAction;
};

// @table:decisions module=session_open_action_chips object=StreamControlHostPreparation
export const STREAM_CONTROL_HOST_PREP_TABLE: readonly StreamControlHostPrepRow[] = Object.freeze([
  {
    hasExisting: false,
    isErrorState: undefined,
    needsReconnect: undefined,
    action: 'create-new-control',
  },
  {
    hasExisting: true,
    isErrorState: true,
    needsReconnect: undefined,
    action: 'close-errored-and-create',
  },
  {
    hasExisting: true,
    isErrorState: false,
    needsReconnect: true,
    action: 'reconnect-existing',
  },
  {
    hasExisting: true,
    isErrorState: false,
    needsReconnect: false,
    action: 'reuse-healthy-existing',
  },]);

export interface StreamControlHostPrepInput {
  readonly existingState: Session['state'] | null;
}

export interface StreamControlHostPrepChipContext {
  readonly rules: readonly StreamControlHostPrepRow[];
}

export const SESSION_STREAM_CONTROL_PREPARE_DEFAULT_CONTEXT: StreamControlHostPrepChipContext = {
  rules: STREAM_CONTROL_HOST_PREP_TABLE,
};

export const SESSION_STREAM_CONTROL_PREPARE_CHIPS: CompositeChip<
  typeof STREAM_CONTROL_HOST_PREP_TABLE,
  StreamControlHostPrepInput,
  StreamControlHostPrepAction
> = bindTypedChips(
  'session.stream_control_prepare.chips',
  'stream_control_session_state',
  'stream_control_prep_action',
  [
    chip<
      typeof STREAM_CONTROL_HOST_PREP_TABLE,
      StreamControlHostPrepInput,
      {
        readonly hasExisting: boolean;
        readonly isErrorState: boolean;
        readonly needsReconnect: boolean;
      }
    >(
      'classify_stream_control_session',
      'stream_control_session_state',
      'classified_stream_control_state',
      'Pure',
      (_ctx, input) => ({
        hasExisting: input.existingState !== null,
        isErrorState: input.existingState === 'error',
        needsReconnect:
          input.existingState === 'disconnected'
          || input.existingState === 'idle'
          || input.existingState === 'closed',
      }),
    ),
    chip<
      typeof STREAM_CONTROL_HOST_PREP_TABLE,
      {
        readonly hasExisting: boolean;
        readonly isErrorState: boolean;
        readonly needsReconnect: boolean;
      },
      StreamControlHostPrepAction
    >(
      'decide_stream_control_prep',
      'classified_stream_control_state',
      'stream_control_prep_action',
      'Pure',
      (table, facts) => decideRow(table, (row) => (
        row.hasExisting === facts.hasExisting
        && (row.isErrorState === undefined || row.isErrorState === facts.isErrorState)
        && (row.needsReconnect === undefined || row.needsReconnect === facts.needsReconnect)
      )).action,
    ),
  ],
);

// ---------------------------------------------------------------------------
// Pure Target Resolution, Catalog Group Sync & Tmux Management Executors
// ---------------------------------------------------------------------------

export function enrichSessionTargetFromSavedHosts(
  hosts: readonly Host[],
  target: BridgeTarget,
): BridgeTarget {
  const daemonHostId = (target.daemonHostId || target.relayHostId || '').trim();
  if (!daemonHostId) {
    return target;
  }
  const matchedHost = [...hosts]
    .filter((host) => (host.daemonHostId || host.relayHostId || '').trim() === daemonHostId)
    .sort(
      (a, b) =>
        Math.max(b.lastConnected || 0, b.createdAt || 0)
        - Math.max(a.lastConnected || 0, a.createdAt || 0),
    )[0];
  if (!matchedHost) {
    return target;
  }
  return normalizeBridgeTarget({
    ...target,
    bridgeHost: target.bridgeHost || matchedHost.bridgeHost,
    bridgePort: target.bridgePort || matchedHost.bridgePort,
    daemonHostId,
    relayHostId:
      target.relayHostId || target.daemonHostId || matchedHost.relayHostId || matchedHost.daemonHostId,
    authToken: target.authToken || matchedHost.authToken,
    relayEndpointCandidates:
      target.relayEndpointCandidates || matchedHost.relayEndpointCandidates || [],
  });
}

export function resolveSessionOpenTargetByHostKey(options: {
  hostKey?: string;
  relayDevices: readonly TraversalRelayDeviceSnapshot[];
  hosts: readonly Host[];
  bridgeServers: BridgeSettings['servers'];
  sessions: readonly Session[];
}): BridgeTarget | null {
  const normalizedHostKey = options.hostKey?.trim();
  if (!normalizedHostKey) {
    return null;
  }
  const matchedDevice = listOnlineTraversalRelayDaemonDevices([...options.relayDevices]).find(
    (device) =>
      device.daemon.hostId.trim() === normalizedHostKey
      || device.deviceId.trim() === normalizedHostKey
      || device.deviceName.trim() === normalizedHostKey
      || (device.daemon.endpoints || []).some(
        (endpoint) =>
          endpoint.host?.trim() === normalizedHostKey
          || `${endpoint.host?.trim() || ''}:${endpoint.port || 0}` === normalizedHostKey,
      ),
  );
  if (matchedDevice) {
    return enrichSessionTargetFromSavedHosts(
      options.hosts,
      resolveRelayWebRtcFirstDeviceBridgeTarget(options.bridgeServers, matchedDevice)
        || resolveRelayDeviceBridgeTarget(options.bridgeServers, matchedDevice),
    );
  }
  const matchedHost = [...options.hosts]
    .filter(
      (host) =>
        host.id.trim() === normalizedHostKey
        || host.name.trim() === normalizedHostKey
        || host.daemonHostId?.trim() === normalizedHostKey
        || host.relayHostId?.trim() === normalizedHostKey
        || buildSessionSemanticOwnerKey(host) === normalizedHostKey
        || host.bridgeHost.trim() === normalizedHostKey
        || `${host.bridgeHost.trim()}:${host.bridgePort}` === normalizedHostKey,
    )
    .sort(
      (left, right) =>
        Math.max(right.lastConnected || 0, right.createdAt)
        - Math.max(left.lastConnected || 0, left.createdAt),
    )[0];
  if (matchedHost) {
    return buildBridgeTargetFromHost(matchedHost);
  }
  const matchedPreset = options.bridgeServers.find(
    (server) =>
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
      }) === normalizedHostKey,
  );
  if (matchedPreset) {
    return normalizeBridgeTarget({
      bridgeHost: matchedPreset.targetHost,
      bridgePort: matchedPreset.targetPort,
      daemonHostId: matchedPreset.relayHostId,
      relayHostId: matchedPreset.relayHostId,
      authToken: matchedPreset.authToken,
    });
  }
  const matchedSession = options.sessions.find(
    (session) =>
      session.daemonHostId?.trim() === normalizedHostKey
      || session.connectionName?.trim() === normalizedHostKey
      || buildSessionSemanticOwnerKey(session) === normalizedHostKey
      || session.bridgeHost.trim() === normalizedHostKey
      || `${session.bridgeHost.trim()}:${session.bridgePort}` === normalizedHostKey,
  );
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
}

export function syncRemoteSessionsCatalogGroups(options: {
  target: BridgeTarget;
  sessionNames: string[];
  catalog?: TerminalSessionCatalog;
  auditReason?: OpenTabAuditReason;
  sessionGroups: SessionGroupHistory[];
  relayDevices: TraversalRelayDeviceSnapshot[];
  setSessionGroupSelection: UseSessionOpenActionsOptions['setSessionGroupSelection'];
  pruneSessionGroupSelectionToRemoteTruth: UseSessionOpenActionsOptions['pruneSessionGroupSelectionToRemoteTruth'];
  auditOpenTabsAgainstRemoteSessions: (reason: OpenTabAuditReason) => Promise<void>;
}) {
  const {
    target,
    sessionNames,
    catalog,
    auditReason = 'session-picker-refresh',
    sessionGroups,
    relayDevices,
    setSessionGroupSelection,
    pruneSessionGroupSelectionToRemoteTruth,
    auditOpenTabsAgainstRemoteSessions,
  } = options;

  const normalizedSessionNames = normalizeRemoteTmuxSessionNames(sessionNames);
  const existingTmuxGroup = resolveSessionGroupForTarget(
    sessionGroups,
    { ...target, terminalBackend: target.terminalBackend || 'tmux' },
    relayDevices,
  );
  const preservedTmuxCwdByName = Object.fromEntries(
    Object.entries(existingTmuxGroup?.sessionCwdByName || {}).filter(
      ([name, cwd]) => normalizedSessionNames.includes(name) && cwd?.trim(),
    ),
  );
  const preservedTmuxCollabByName = Object.fromEntries(
    Object.entries(existingTmuxGroup?.sessionCollabByName || {}).filter(
      ([name, collab]) =>
        normalizedSessionNames.includes(name) && Boolean(collab?.role && collab?.displayName),
    ),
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
    const entriesByBackend = new Map<
      TerminalBackendKind,
      TerminalSessionCatalog['sessionCatalog']
    >();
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
        const sessionCwdByName = Object.fromEntries(
          [
            ...(backend === 'tmux'
              ? Object.entries(preservedTmuxCwdByName).map(([name, cwd]) => ({ name, cwd }))
              : []),
            ...(entriesByBackend.get(backend) || []),
          ]
            .filter((entry) => entry.cwd?.trim())
            .map((entry) => [entry.name.trim(), entry.cwd!.trim()]),
        );
        setSessionGroupSelection({
          ...baseGroup,
          terminalBackend: backend,
          sessionNames: backendNames,
          sessionIdentityByName: Object.fromEntries(
            (entriesByBackend.get(backend) || [])
              .filter((entry) => entry.stableId?.trim())
              .map((entry) => [entry.name.trim(), entry.stableId!]),
          ),
          ...(Object.keys(sessionCwdByName).length > 0 ? { sessionCwdByName } : {}),
          sessionCollabByName: Object.fromEntries(
            (entriesByBackend.get(backend) || [])
              .filter(
                (entry) =>
                  entry.name.trim() && entry.collab?.role && entry.collab?.displayName,
              )
              .map((entry) => [entry.name.trim(), entry.collab!]),
          ),
          ...(backend === 'tmux' && currentTmuxHasNoCollab
            ? { sessionCollabByNameCleared: true }
            : {}),
        });
      }
      pruneSessionGroupSelectionToRemoteTruth(
        {
          bridgeHost: target.bridgeHost,
          bridgePort: target.bridgePort,
          daemonHostId: target.daemonHostId || target.relayHostId,
          terminalBackend: backend,
        },
        backendNames,
        entriesByBackend.get(backend) || [],
      );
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
        ...(target.terminalBackend !== 'herdr'
        && Object.keys(preservedTmuxCollabByName).length > 0
          ? { sessionCollabByName: preservedTmuxCollabByName }
          : {}),
      });
    }
    pruneSessionGroupSelectionToRemoteTruth(
      {
        bridgeHost: target.bridgeHost,
        bridgePort: target.bridgePort,
        daemonHostId: target.daemonHostId || target.relayHostId,
        ...(target.terminalBackend === 'herdr' ? { terminalBackend: 'herdr' as const } : {}),
      },
      normalizedSessionNames,
    );
  }

  void auditOpenTabsAgainstRemoteSessions(auditReason).catch((error) => {
    console.error('[App] Failed to audit remote session truth after session picker refresh:', error);
  });
}

// @table:decisions module=session_open_action_chips object=TerminalSessionChannel
const TMUX_OPEN_TRANSPORT_NULL_FALLBACK_TABLE = [
  { messageType: 'list-sessions', action: 'fallback-direct' },
  { messageType: '*', action: 'throw-unavailable' },
] as const;

export async function dispatchTmuxTargetManagement(options: {
  target: BridgeTarget;
  message: TerminalMuxTargetClientMessage;
  fallbackOptions?: { includeEmptyCreateOptions?: boolean };
  excludedSessionIds?: string[];
  sessions: Session[];
  preferredSessionIds: Array<string | null | undefined>;
  manageTmuxSessionsOnOpenTransport?: (
    sessionId: string,
    message: TerminalMuxTargetClientMessage,
  ) => Promise<string[] | null>;
  settings: BridgeSettings;
}): Promise<string[]> {
  const excludedSessionIdSet = new Set(
    (options.excludedSessionIds || []).map((sessionId) => sessionId.trim()).filter(Boolean),
  );
  const reusableSessions = options.sessions.filter(
    (session) => !excludedSessionIdSet.has(session.id),
  );
  const reusableSession = resolveReusableOpenSessionForTarget(
    reusableSessions,
    options.target,
    '',
    options.preferredSessionIds,
    false,
  );
  const fallbackDecision = decideRow(
    TMUX_OPEN_TRANSPORT_NULL_FALLBACK_TABLE,
    (row) => row.messageType === options.message.type || row.messageType === '*',
    'ordered',
  );
  if (reusableSession && options.manageTmuxSessionsOnOpenTransport) {
    try {
      const result = await options.manageTmuxSessionsOnOpenTransport(
        reusableSession.id,
        options.message,
      );
      if (result !== null) {
        return result;
      }
      if (fallbackDecision.action === 'throw-unavailable') {
        throw new Error('Existing terminal transport is unavailable for tmux management');
      }
    } catch (error) {
      if (fallbackDecision.action === 'throw-unavailable') {
        throw error;
      }
    }
  }

  const fallbackHandlers: {
    readonly [K in TerminalMuxTargetClientMessage['type']]?: (
      msg: Extract<TerminalMuxTargetClientMessage, { type: K }>,
    ) => Promise<string[]>;
  } = {
    'list-sessions': () => fetchTmuxSessions(options.target, options.settings),
    'tmux-create-session': (msg) =>
      msg.payload.cwd
        ? createTmuxSession(options.target, options.settings, msg.payload.sessionName, {
            cwd: msg.payload.cwd,
          })
        : options.fallbackOptions?.includeEmptyCreateOptions
          ? createTmuxSession(options.target, options.settings, msg.payload.sessionName, undefined)
          : createTmuxSession(options.target, options.settings, msg.payload.sessionName),
    'tmux-rename-session': (msg) =>
      renameTmuxSession(
        options.target,
        options.settings,
        msg.payload.sessionName,
        msg.payload.nextSessionName,
      ),
    'tmux-kill-session': (msg) =>
      killTmuxSession(options.target, options.settings, msg.payload.sessionName),
  };
  const handler = fallbackHandlers[options.message.type] as
    | ((msg: TerminalMuxTargetClientMessage) => Promise<string[]>)
    | undefined;
  return handler ? handler(options.message) : Promise.resolve([]);
}

export async function executeCloseGroupSessionFlow(options: {
  group: BridgeTarget & { name?: string; sessionNames?: string[] };
  sessionName: string;
  readSessions: () => Session[];
  readOpenTabState: () => OpenTabIntentState;
  readRuntimeActiveSessionId: () => string | null;
  readTerminalActiveSessionId: () => string | null;
  runtimeActiveSessionId: string | null;
  closedOpenTabReuseKeys: Set<string>;
  closedOpenTabSessionIds: Set<string>;
  closeSession: (sessionId: string, options?: SessionCloseOptions) => void;
  reconnectSession: (sessionId: string) => void;
  applyOpenTabState: (
    nextState: OpenTabIntentState,
    options?: { switchRuntime?: 'explicit-resume' },
  ) => void;
  manageTmuxSessionsForTarget: (
    target: BridgeTarget,
    message: TerminalMuxTargetClientMessage,
    fallbackOptions?: { includeEmptyCreateOptions?: boolean },
    excludedSessionIds?: string[],
  ) => Promise<string[]>;
  handleRemoteSessionsRefreshed: (target: BridgeTarget, sessionNames: string[]) => void;
}) {
  const target = normalizeBridgeTarget(options.group);
  if (target.terminalBackend === 'rex') {
    throw new Error('Rex remote close is unsupported');
  }
  const stoppedSessionIds: string[] = [];
  const stoppedSessionIdSet = new Set<string>();
  for (const session of options.readSessions()) {
    if (session.state === 'closed') {
      continue;
    }
    if (
      sessionSemanticReuseMatch(session, {
        daemonHostId: target.daemonHostId || target.relayHostId,
        bridgeHost: target.bridgeHost,
        bridgePort: target.bridgePort,
        sessionName: options.sessionName,
        terminalBackend: target.terminalBackend || 'tmux',
      })
    ) {
      stoppedSessionIds.push(session.id);
      stoppedSessionIdSet.add(session.id);
      options.closeSession(session.id, { preserveTargetTransport: true });
    }
  }

  const hasHealthyReusableSession = Boolean(
    resolveReusableOpenSessionForTarget(
      options.readSessions().filter((candidate) => !stoppedSessionIdSet.has(candidate.id)),
      target,
      '',
      [options.readTerminalActiveSessionId(), options.runtimeActiveSessionId],
      false,
    ),
  );

  let sessionNames: string[] | null | undefined;
  try {
    sessionNames = await options.manageTmuxSessionsForTarget(
      target,
      {
        type: 'tmux-kill-session',
        payload: { sessionName: options.sessionName },
      },
      undefined,
      hasHealthyReusableSession ? stoppedSessionIds : [],
    );
  } catch (killError) {
    for (const sessionId of stoppedSessionIds) {
      options.reconnectSession(sessionId);
    }
    throw killError;
  }

  for (const sessionId of stoppedSessionIds) {
    options.closeSession(sessionId);
    const currentSessions = options.readSessions();
    const closeResult = deriveCloseOpenTabIntent(options.readOpenTabState(), sessionId, {
      runtimeActiveSessionId: options.readRuntimeActiveSessionId(),
      nextActiveCandidateSessionIds: currentSessions
        .filter((candidate) => candidate.id !== sessionId)
        .map((candidate) => candidate.id),
      runtimeSessions: currentSessions,
    });
    for (const key of closeResult.closedReuseKeyVariants) {
      options.closedOpenTabReuseKeys.add(key);
    }
    options.closedOpenTabSessionIds.add(sessionId);
    const activeSessionWasStopped =
      options.readRuntimeActiveSessionId() === sessionId
      || options.readTerminalActiveSessionId() === sessionId;
    options.applyOpenTabState(
      closeResult.nextState,
      activeSessionWasStopped && closeResult.nextState.activeSessionId
        ? { switchRuntime: 'explicit-resume' }
        : undefined,
    );
  }
  options.handleRemoteSessionsRefreshed(target, sessionNames ?? []);
}

export async function fetchRemoteSessionCatalogOrList(options: {
  target: BridgeTarget;
  reusableCatalogSessionId: string | null;
  settings: BridgeSettings;
  queryTerminalSessionCatalogOnOpenTransport?: (
    sessionId: string,
    message: { type: 'list-sessions' },
  ) => Promise<TerminalSessionCatalog | null>;
  hasOpenTransportTmuxManager: boolean;
  manageTmuxSessionsForTarget: (
    target: BridgeTarget,
    message: TerminalMuxTargetClientMessage,
  ) => Promise<string[]>;
}): Promise<{
  remoteCatalog?: TerminalSessionCatalog;
  remoteSessionNames: string[];
}> {
  let remoteCatalog: TerminalSessionCatalog | undefined;
  let listedSessionNames: string[] | null | undefined;

  if (options.reusableCatalogSessionId && options.queryTerminalSessionCatalogOnOpenTransport) {
    const catalogResult = await options.queryTerminalSessionCatalogOnOpenTransport(
      options.reusableCatalogSessionId,
      { type: 'list-sessions' },
    );
    if (catalogResult) {
      remoteCatalog = catalogResult;
      listedSessionNames = catalogResult.sessionNames;
    }
  }
  if (!listedSessionNames) {
    if (options.reusableCatalogSessionId && options.hasOpenTransportTmuxManager) {
      listedSessionNames = await options.manageTmuxSessionsForTarget(options.target, {
        type: 'list-sessions',
      });
    } else {
      if (typeof fetchTmuxSessionCatalog === 'function') {
        const catalogResult = await fetchTmuxSessionCatalog(options.target, options.settings);
        if (catalogResult && Array.isArray(catalogResult.sessionNames)) {
          remoteCatalog = catalogResult;
          listedSessionNames = catalogResult.sessionNames;
        }
      }
      if (!listedSessionNames) {
        listedSessionNames = await options.manageTmuxSessionsForTarget(options.target, {
          type: 'list-sessions',
        });
      }
    }
  }
  return {
    remoteCatalog,
    remoteSessionNames: normalizeRemoteTmuxSessionNames(listedSessionNames ?? []),
  };
}
