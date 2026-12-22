// @policy-table
import type { BridgeSettings } from './bridge-settings';
import { normalizeOpenTabIntentState } from './open-tab-intent';
import { resolveRelayDaemonCanonicalHostId } from './relay-account-directory';
import { buildSessionSemanticOwnerKey, sessionSemanticOwnersMatch } from './session-semantic-identity';
import { fetchTmuxSessionCatalog, fetchTmuxSessions } from './tmux-sessions';
import { normalizeRemoteTmuxSessionNames } from './tmux-session-list';
import type { Host, PersistedOpenTab, Session, TraversalRelayDeviceSnapshot } from './types';
import type {
  TerminalMuxTargetClientMessage,
  TerminalBackendKind,
  TerminalSessionCatalog,
  TerminalSessionCatalogEntry,
} from '@zterm/shared/protocol';

const OPEN_TAB_REMOTE_RESTORE_TIMEOUT_MS = 2500;

export interface RestoreTabAvailabilityResult {
  restorableTabs: PersistedOpenTab[];
  droppedTabs: PersistedOpenTab[];
}

export interface RemoteRestorableOpenTabState {
  tabs: PersistedOpenTab[];
  activeSessionId: string | null;
  droppedTabs: PersistedOpenTab[];
}

interface TraversalSettings {
  signalUrl?: BridgeSettings['signalUrl'];
  turnServerUrl?: BridgeSettings['turnServerUrl'];
  turnUsername?: BridgeSettings['turnUsername'];
  turnCredential?: BridgeSettings['turnCredential'];
  transportMode?: BridgeSettings['transportMode'];
  traversalRelay?: BridgeSettings['traversalRelay'];
}

interface RemoteSessionOwnerTarget {
  daemonHostId?: string;
  bridgeHost: string;
  bridgePort: number;
  authToken?: string;
  terminalBackend?: TerminalBackendKind;
  expectedSessionIdentity?: string;
}

interface ManagedRemoteSessionTarget {
  id: string;
  state: Session['state'];
  daemonHostId?: string;
  bridgeHost: string;
  bridgePort: number;
  createdAt?: number;
  terminalBackend?: TerminalBackendKind;
  expectedSessionIdentity?: string;
}

function normalizeTerminalBackend(value: TerminalBackendKind | undefined) {
  return value === 'herdr' || value === 'rex' ? value : 'tmux';
}

export function buildRemoteSessionOwnerKey(target: Pick<RemoteSessionOwnerTarget, 'daemonHostId' | 'bridgeHost' | 'bridgePort' | 'terminalBackend' | 'expectedSessionIdentity'>) {
  const ownerKey = buildSessionSemanticOwnerKey(target);
  const backend = normalizeTerminalBackend(target.terminalBackend);
  return `${ownerKey}${backend === 'tmux' ? '' : `::backend:${backend}`}${backend === 'rex' && target.expectedSessionIdentity?.trim() ? `::identity:${target.expectedSessionIdentity.trim()}` : ''}`;
}

function resolveReusableManagedRemoteSessionForTarget(
  sessions: ManagedRemoteSessionTarget[],
  target: RemoteSessionOwnerTarget,
  prioritySessionIds: Array<string | null | undefined> = [],
) {
const matches = sessions.filter((session) => (
    session.state !== 'closed'
    && sessionSemanticOwnersMatch(session, target)
    && normalizeTerminalBackend(session.terminalBackend) === normalizeTerminalBackend(target.terminalBackend)
    && (normalizeTerminalBackend(target.terminalBackend) !== 'rex'
      || (target.expectedSessionIdentity?.trim() && session.expectedSessionIdentity === target.expectedSessionIdentity))
  ));
return (matches.length === 0) ? (() => {
    return null;
  })() : (() => {
__policyT1: for (const prioritySessionId of prioritySessionIds) {
    const normalizedPrioritySessionId = prioritySessionId?.trim();
    for (let __policyOnce1 = (!normalizedPrioritySessionId) ? 1 : 0; __policyOnce1-- > 0;) {
      continue __policyT1;
    }
    const matched = matches.find((session) => session.id === normalizedPrioritySessionId);
    for (let __policyOnce2 = (matched) ? 1 : 0; __policyOnce2-- > 0;) {
      return matched;
    }
  }
return [...matches].sort((left, right) => {
const stateScore = (session: ManagedRemoteSessionTarget) => (session.state === 'connected' ? 2 : session.state === 'connecting' ? 1 : 0);
const scoreDelta = stateScore(right) - stateScore(left);
return (scoreDelta !== 0) ? (() => {
      return scoreDelta;
    })() : (() => {
return (right.createdAt || 0) - (left.createdAt || 0);
})();
})[0] || null;
})();
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${label} timeout after ${timeoutMs}ms`)), timeoutMs);
      }),
    ]);
  } finally {
    ((timer) ? (() => {
      clearTimeout(timer);
    })() : undefined);
  }
}

function pickPreferredOwnerHost(current: Host | null, candidate: Host) {
return (!current) ? (() => {
    return candidate;
  })() : (candidate.pinned !== current.pinned) ? (() => {
    return candidate.pinned ? candidate : current;
  })() : (() => {
const candidateRecency = Math.max(candidate.lastConnected || 0, candidate.createdAt || 0);
const currentRecency = Math.max(current.lastConnected || 0, current.createdAt || 0);
return candidateRecency >= currentRecency ? candidate : current;
})();
}

function resolveOwnerHostId(
  host: Pick<Host, 'daemonHostId' | 'relayHostId'>,
) {
  return host.daemonHostId?.trim() || host.relayHostId?.trim() || '';
}

function resolveCanonicalRemoteSessionOwnerHost(
  target: RemoteSessionOwnerTarget,
  hosts: Array<Pick<Host, 'daemonHostId' | 'relayHostId' | 'bridgeHost' | 'bridgePort' | 'authToken' | 'pinned' | 'lastConnected' | 'createdAt'>>,
) {
const endpointMatches = hosts.filter((host) => (
    host.bridgeHost.trim() === target.bridgeHost.trim()
    && host.bridgePort === target.bridgePort
    && normalizeTerminalBackend((host as Pick<Host, 'terminalBackend'>).terminalBackend) === normalizeTerminalBackend(target.terminalBackend)
    && (normalizeTerminalBackend(target.terminalBackend) !== 'rex' || (host as Pick<Host, 'expectedSessionIdentity'>).expectedSessionIdentity === target.expectedSessionIdentity)
  ));
const targetOwnerId = target.daemonHostId?.trim() || '';
for (let __policyOnce1 = (targetOwnerId) ? 1 : 0; __policyOnce1-- > 0;) {
    const exactOwnerMatches = endpointMatches.filter((host) => resolveOwnerHostId(host) === targetOwnerId);
    for (let __policyOnce4 = (exactOwnerMatches.length > 0) ? 1 : 0; __policyOnce4-- > 0;) {
      return exactOwnerMatches.reduce<Host | null>((current, candidate) => (
        pickPreferredOwnerHost(current, candidate as Host)
      ), null);
    }
  }
const endpointOwnerIds = new Set(
    endpointMatches.map(resolveOwnerHostId).filter(Boolean),
  );
return (endpointOwnerIds.size > 1) ? (() => {
    return null;
  })() : (endpointOwnerIds.size === 0 && endpointMatches.length !== 1) ? (() => {
    const authToken = target.authToken?.trim() || '';
    for (let __policyOnce2 = (authToken) ? 1 : 0; __policyOnce2-- > 0;) {
      const authMatches = hosts.filter((host) => (
        (host.authToken || '').trim() === authToken
        && resolveOwnerHostId(host)
      ));
      const authOwnerIds = new Set(authMatches.map(resolveOwnerHostId).filter(Boolean));
      for (let __policyOnce5 = (authOwnerIds.size === 1) ? 1 : 0; __policyOnce5-- > 0;) {
        return authMatches.reduce<Host | null>((current, candidate) => (
          pickPreferredOwnerHost(current, candidate as Host)
        ), null);
      }
    }
    return null;
  })() : (() => {
return endpointMatches.reduce<Host | null>((current, candidate) => (
    pickPreferredOwnerHost(current, candidate as Host)
  ), null);
})();
}

function canonicalizeRemoteSessionOwnerTarget(
  target: RemoteSessionOwnerTarget,
  relayDevices: TraversalRelayDeviceSnapshot[],
) {
  const canonicalDaemonHostId = resolveRelayDaemonCanonicalHostId({
    daemonHostId: target.daemonHostId,
    authToken: target.authToken,
    bridgeHost: target.bridgeHost,
    bridgePort: target.bridgePort,
  }, relayDevices);
  return canonicalDaemonHostId && canonicalDaemonHostId !== target.daemonHostId?.trim()
    ? { ...target, daemonHostId: canonicalDaemonHostId }
    : target;
}

export function resolveRemoteSessionOwnerTargets(options: {
  targets: Array<Pick<PersistedOpenTab, 'daemonHostId' | 'bridgeHost' | 'bridgePort' | 'authToken' | 'terminalBackend' | 'expectedSessionIdentity'>>;
  hosts?: Array<Pick<Host, 'daemonHostId' | 'relayHostId' | 'bridgeHost' | 'bridgePort' | 'authToken' | 'terminalBackend' | 'pinned' | 'lastConnected' | 'createdAt'>>;
  relayDevices?: TraversalRelayDeviceSnapshot[];
}) {
  const resolvedTargetsByOwner = new Map<string, RemoteSessionOwnerTarget>();
  const preferredHostsByOwner = new Map<string, Pick<Host, 'daemonHostId' | 'relayHostId' | 'bridgeHost' | 'bridgePort' | 'authToken' | 'pinned' | 'lastConnected' | 'createdAt'>>();

  for (const host of options.hosts || []) {
    const ownerKey = buildRemoteSessionOwnerKey({
      daemonHostId: host.daemonHostId || host.relayHostId,
      bridgeHost: host.bridgeHost,
      bridgePort: host.bridgePort,
      terminalBackend: host.terminalBackend,
    });
    const current = preferredHostsByOwner.get(ownerKey) || null;
    preferredHostsByOwner.set(ownerKey, pickPreferredOwnerHost(current as Host | null, host as Host));
  }

  __policyT2: for (const target of options.targets) {
    const canonicalTarget = canonicalizeRemoteSessionOwnerTarget(target, options.relayDevices || []);
    const canonicalHost = resolveCanonicalRemoteSessionOwnerHost(canonicalTarget, options.hosts || []);
    const ownerTarget = canonicalHost ? {
      daemonHostId: canonicalHost.daemonHostId || canonicalHost.relayHostId || canonicalTarget.daemonHostId,
      bridgeHost: canonicalHost.bridgeHost,
      bridgePort: canonicalHost.bridgePort,
      authToken: canonicalHost.authToken || canonicalTarget.authToken,
      terminalBackend: canonicalTarget.terminalBackend,
      expectedSessionIdentity: canonicalTarget.expectedSessionIdentity,
    } : canonicalTarget;
    const ownerKey = buildRemoteSessionOwnerKey({
      daemonHostId: ownerTarget.daemonHostId,
      bridgeHost: ownerTarget.bridgeHost,
      bridgePort: ownerTarget.bridgePort,
      terminalBackend: ownerTarget.terminalBackend,
      expectedSessionIdentity: ownerTarget.expectedSessionIdentity,
    });
    for (let __policyOnce6 = (resolvedTargetsByOwner.has(ownerKey)) ? 1 : 0; __policyOnce6-- > 0;) {
      continue __policyT2;
    }
    const preferredHost = preferredHostsByOwner.get(ownerKey);
    for (let __policyOnce7 = (preferredHost) ? 1 : 0; __policyOnce7-- > 0;) {
      const livePreferredHost = preferredHost!;
      resolvedTargetsByOwner.set(ownerKey, {
        daemonHostId: livePreferredHost.daemonHostId || livePreferredHost.relayHostId || canonicalTarget.daemonHostId,
        bridgeHost: livePreferredHost.bridgeHost,
        bridgePort: livePreferredHost.bridgePort,
        authToken: livePreferredHost.authToken || ownerTarget.authToken,
        terminalBackend: ownerTarget.terminalBackend,
        expectedSessionIdentity: target.expectedSessionIdentity,
      });
      continue __policyT2;
    }
    resolvedTargetsByOwner.set(ownerKey, {
      daemonHostId: ownerTarget.daemonHostId,
      bridgeHost: ownerTarget.bridgeHost,
      bridgePort: ownerTarget.bridgePort,
      authToken: ownerTarget.authToken,
      terminalBackend: ownerTarget.terminalBackend,
      expectedSessionIdentity: ownerTarget.expectedSessionIdentity,
    });
  }

  return [...resolvedTargetsByOwner.values()];
}

export async function fetchRemoteTmuxSessionNamesByOwner(options: {
  targets: Array<Pick<PersistedOpenTab, 'daemonHostId' | 'bridgeHost' | 'bridgePort' | 'authToken' | 'terminalBackend' | 'expectedSessionIdentity'>>;
  bridgeSettings: TraversalSettings;
  hosts?: Array<Pick<Host, 'daemonHostId' | 'relayHostId' | 'bridgeHost' | 'bridgePort' | 'authToken' | 'terminalBackend' | 'pinned' | 'lastConnected' | 'createdAt'>>;
  relayDevices?: TraversalRelayDeviceSnapshot[];
  openSessions?: Array<Pick<Session, 'id' | 'state' | 'daemonHostId' | 'bridgeHost' | 'bridgePort' | 'terminalBackend' | 'expectedSessionIdentity' | 'createdAt'>>;
  prioritySessionIds?: Array<string | null | undefined>;
  manageTmuxSessionsOnOpenTransport?: (
    sessionId: string,
    message: TerminalMuxTargetClientMessage,
  ) => Promise<string[] | null>;
  queryTerminalSessionCatalogOnOpenTransport?: (
    sessionId: string,
    message: TerminalMuxTargetClientMessage,
  ) => Promise<TerminalSessionCatalog | null>;
  onSessionCatalogFetched?: (
    targetKey: string,
    sessionCatalog: TerminalSessionCatalogEntry[],
  ) => void;
}): Promise<Map<string, string[] | null>> {
  const traversalSettings = buildTraversalSettings(options.bridgeSettings);
  const sessionNamesByTarget = new Map<string, string[] | null>();
  const resolvedTargets = resolveRemoteSessionOwnerTargets({
    targets: options.targets,
    hosts: options.hosts,
    relayDevices: options.relayDevices,
  });

  const fetchResults = await Promise.all(resolvedTargets.map(async (target) => {
    const targetKey = buildRemoteSessionOwnerKey({
      daemonHostId: target.daemonHostId,
      bridgeHost: target.bridgeHost,
      bridgePort: target.bridgePort,
      terminalBackend: target.terminalBackend,
      expectedSessionIdentity: target.expectedSessionIdentity,
    });
    const reusableSession = (
      options.queryTerminalSessionCatalogOnOpenTransport || options.manageTmuxSessionsOnOpenTransport
    ) && options.openSessions
      ? resolveReusableManagedRemoteSessionForTarget(
        options.openSessions,
        target,
        options.prioritySessionIds,
      )
      : null;
    for (let __policyOnce1 = (reusableSession && options.queryTerminalSessionCatalogOnOpenTransport) ? 1 : 0; __policyOnce1-- > 0;) {
      try {
        const liveReusableSession = reusableSession!;
        const managedCatalog = await options.queryTerminalSessionCatalogOnOpenTransport!(
          liveReusableSession.id,
          { type: 'list-sessions' },
        );
        for (let __policyOnce3 = (managedCatalog !== null) ? 1 : 0; __policyOnce3-- > 0;) {
          const liveManagedCatalog = managedCatalog!;
          ((liveManagedCatalog.sessionCatalog.length > 0) ? (() => {
            options.onSessionCatalogFetched?.(targetKey, liveManagedCatalog.sessionCatalog);
          })() : undefined);
          const sessionNames = normalizeRemoteTmuxSessionNames(liveManagedCatalog.sessionNames);
          return { targetKey, sessionNames, ok: true as const };
        }
        for (let __policyOnce9 = (!options.manageTmuxSessionsOnOpenTransport) ? 1 : 0; __policyOnce9-- > 0;) {
          return { targetKey, sessionNames: [] as string[], ok: false as const };
        }
      } catch (_error) {
        return { targetKey, sessionNames: [] as string[], ok: false as const };
      }
    }
    for (let __policyOnce4 = (reusableSession && options.manageTmuxSessionsOnOpenTransport) ? 1 : 0; __policyOnce4-- > 0;) {
      try {
        const liveReusableSession = reusableSession!;
        const managedSessionNames = await options.manageTmuxSessionsOnOpenTransport!(
          liveReusableSession.id,
          { type: 'list-sessions' },
        );
        for (let __policyOnce10 = (managedSessionNames === null) ? 1 : 0; __policyOnce10-- > 0;) {
          return { targetKey, sessionNames: [] as string[], ok: false as const };
        }
        const sessionNames = normalizeRemoteTmuxSessionNames(managedSessionNames);
        return { targetKey, sessionNames, ok: true as const };
      } catch (_error) {
        return { targetKey, sessionNames: [] as string[], ok: false as const };
      }
    }
    try {
      for (let __policyOnce5 = (options.onSessionCatalogFetched && typeof fetchTmuxSessionCatalog === 'function') ? 1 : 0; __policyOnce5-- > 0;) {
        let catalog: TerminalSessionCatalog;
        try {
          catalog = await withTimeout(fetchTmuxSessionCatalog(
            {
              bridgeHost: target.bridgeHost,
              bridgePort: target.bridgePort,
              daemonHostId: target.daemonHostId,
              authToken: target.authToken,
              relayHostId: target.daemonHostId,
              terminalBackend: target.terminalBackend,
              expectedSessionIdentity: target.expectedSessionIdentity,
            },
            traversalSettings,
          ), OPEN_TAB_REMOTE_RESTORE_TIMEOUT_MS, `fetchTmuxSessions:${targetKey}`);
        } catch (primaryError) {
          const relayDevice = target.daemonHostId
            ? (options.relayDevices || []).find((device) => device.daemon.connected && device.daemon.hostId.trim() === target.daemonHostId?.trim())
            : undefined;
          const directEndpoint = (relayDevice?.daemon.endpoints || []).find((endpoint) => (
            endpoint.kind === 'tailscale' && endpoint.host?.trim() && endpoint.port
          )) || (relayDevice?.daemon.endpoints || []).find((endpoint) => endpoint.host?.trim() && endpoint.port);
          ((!relayDevice || (!directEndpoint?.host?.trim() && !relayDevice.daemon.endpoints?.length)) ? (() => {
            throw primaryError;
          })() : undefined);
          catalog = await withTimeout(fetchTmuxSessionCatalog(
            {
              bridgeHost: directEndpoint?.host?.trim() || target.bridgeHost,
              bridgePort: directEndpoint?.port || target.bridgePort,
              daemonHostId: target.daemonHostId,
              authToken: directEndpoint?.authToken || target.authToken,
              relayHostId: target.daemonHostId,
              terminalBackend: target.terminalBackend,
              expectedSessionIdentity: target.expectedSessionIdentity,
              ...(relayDevice.daemon.endpoints?.length ? { relayEndpointCandidates: relayDevice.daemon.endpoints } : {}),
            },
            traversalSettings,
          ), OPEN_TAB_REMOTE_RESTORE_TIMEOUT_MS, `fetchTmuxSessions:${targetKey}:relay`);
        }
        ((catalog.sessionCatalog.length > 0) ? (() => {
          options.onSessionCatalogFetched!(targetKey, catalog.sessionCatalog);
        })() : undefined);
        const sessionNames = normalizeRemoteTmuxSessionNames(catalog.sessionNames);
        return { targetKey, sessionNames, ok: true as const };
      }
      const sessionNames = normalizeRemoteTmuxSessionNames(await withTimeout(fetchTmuxSessions(
        {
          bridgeHost: target.bridgeHost,
          bridgePort: target.bridgePort,
          daemonHostId: target.daemonHostId,
          authToken: target.authToken,
          relayHostId: target.daemonHostId,
          terminalBackend: target.terminalBackend,
        },
        traversalSettings,
      ), OPEN_TAB_REMOTE_RESTORE_TIMEOUT_MS, `fetchTmuxSessions:${targetKey}`));
      return { targetKey, sessionNames, ok: true as const };
    } catch (_error) {
      return { targetKey, sessionNames: [] as string[], ok: false as const };
    }
  }));

  // Track which targets were successfully fetched
  const fetchedOwnerKeys = new Set<string>();
  __policyT3: for (const result of fetchResults) {
    for (let __policyOnce13 = (!result.ok) ? 1 : 0; __policyOnce13-- > 0;) {
      continue __policyT3;
    }
    fetchedOwnerKeys.add(result.targetKey);
    ((!sessionNamesByTarget.has(result.targetKey)) ? (() => {
      sessionNamesByTarget.set(result.targetKey, result.sessionNames);
    })() : undefined);
  }

  // null marks failed/unknown targets so callers can distinguish them from a
  // confirmed empty catalog.
  for (const resolvedTarget of resolvedTargets) {
    const targetKey = buildRemoteSessionOwnerKey({
      daemonHostId: resolvedTarget.daemonHostId,
      bridgeHost: resolvedTarget.bridgeHost,
      bridgePort: resolvedTarget.bridgePort,
      terminalBackend: resolvedTarget.terminalBackend,
      expectedSessionIdentity: resolvedTarget.expectedSessionIdentity,
    });
    ((!fetchedOwnerKeys.has(targetKey) && !sessionNamesByTarget.has(targetKey)) ? (() => {
      sessionNamesByTarget.set(targetKey, null);
    })() : undefined);
  }

  return sessionNamesByTarget;
}

function buildTraversalSettings(settings: TraversalSettings): TraversalSettings & {
  signalUrl: string;
  turnServerUrl: string;
  turnUsername: string;
  turnCredential: string;
  transportMode: NonNullable<BridgeSettings['transportMode']>;
} {
  return {
    signalUrl: settings.signalUrl?.trim() || '',
    turnServerUrl: settings.turnServerUrl?.trim() || '',
    turnUsername: settings.turnUsername?.trim() || '',
    turnCredential: settings.turnCredential || '',
    transportMode: settings.transportMode || 'auto',
    traversalRelay: settings.traversalRelay,
  };
}


export function filterRestorableOpenTabsByRemoteSessionNames(options: {
  tabs: PersistedOpenTab[];
  sessionNamesByTarget: ReadonlyMap<string, ReadonlySet<string> | readonly string[] | null>;
}): RestoreTabAvailabilityResult {
  return {
    restorableTabs: options.tabs,
    droppedTabs: [],
  };
}

export async function filterRestorableOpenTabsByRemoteTmuxSessions(options: {
  tabs: PersistedOpenTab[];
  bridgeSettings: TraversalSettings;
  hosts?: Array<Pick<Host, 'daemonHostId' | 'relayHostId' | 'bridgeHost' | 'bridgePort' | 'authToken' | 'terminalBackend' | 'pinned' | 'lastConnected' | 'createdAt'>>;
  relayDevices?: TraversalRelayDeviceSnapshot[];
}): Promise<RestoreTabAvailabilityResult> {
return (options.tabs.length === 0) ? (() => {
    return {
      restorableTabs: [],
      droppedTabs: [],
    };
  })() : (async () => {
const sessionNamesByTarget = await fetchRemoteTmuxSessionNamesByOwner({
    targets: options.tabs,
    bridgeSettings: options.bridgeSettings,
    hosts: options.hosts,
    relayDevices: options.relayDevices,
  });
return filterRestorableOpenTabsByRemoteSessionNames({
    tabs: options.tabs,
    sessionNamesByTarget,
  });
})();
}

export async function resolveRemoteRestorableOpenTabState(options: {
  tabs: PersistedOpenTab[];
  activeSessionId: string | null;
  bridgeSettings: TraversalSettings;
  hosts?: Array<Pick<Host, 'daemonHostId' | 'relayHostId' | 'bridgeHost' | 'bridgePort' | 'authToken' | 'terminalBackend' | 'pinned' | 'lastConnected' | 'createdAt'>>;
  relayDevices?: TraversalRelayDeviceSnapshot[];
}): Promise<RemoteRestorableOpenTabState> {
  const availability = await filterRestorableOpenTabsByRemoteTmuxSessions({
    tabs: options.tabs,
    bridgeSettings: options.bridgeSettings,
    hosts: options.hosts,
    relayDevices: options.relayDevices,
  });
  const normalizedState = normalizeOpenTabIntentState(
    availability.restorableTabs,
    options.activeSessionId,
  );
  return {
    tabs: normalizedState.tabs,
    activeSessionId: normalizedState.activeSessionId,
    droppedTabs: availability.droppedTabs,
  };
}
