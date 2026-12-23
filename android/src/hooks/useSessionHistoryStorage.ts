// @policy-table
import { createStorageSchemaTable } from '@zterm/shared';
import { useCallback, useEffect, useRef, useState } from 'react';
import { normalizeRelayEndpointCandidates, type RelayEndpointCandidate } from '@zterm/shared/relay-directory';
import type { TerminalSessionCatalogEntry, TerminalSessionCollabProjection } from '@zterm/shared/protocol';
import { STORAGE_KEYS } from '@zterm/shared/types';
import { normalizeRemoteTmuxSessionNames } from '../lib/tmux-session-list';
import { resolveRelayDaemonCanonicalHostId } from '../lib/relay-account-directory';
import {
  DEFAULT_BRIDGE_PORT,
  type SessionGroupHistory,
  type TraversalRelayDeviceSnapshot,
} from '../lib/types';
import {
  buildSessionSemanticBackendKeySuffix,
  buildSessionSemanticOwnerKey,
  normalizeSessionTerminalBackend,
  sessionSemanticOwnersMatch,
} from '../lib/session-semantic-identity';
import {
  SESSION_HISTORY_COLLAB_MERGE_CHIPS,
  SESSION_HISTORY_COLLAB_MERGE_TABLE,
  SESSION_HISTORY_GROUP_ADMISSION_CHIPS,
  SESSION_HISTORY_GROUP_ADMISSION_TABLE,
  SESSION_HISTORY_LAST_OPENED_CHIPS,
  SESSION_HISTORY_LAST_OPENED_TABLE,
  SESSION_HISTORY_REMOTE_PRUNE_CHIPS,
  SESSION_HISTORY_REMOTE_PRUNE_TABLE,
} from './session-history-storage-chips';

const MAX_GROUP_ENTRIES = 12;

function mergeRelayEndpointCandidates(
  first: RelayEndpointCandidate[] | undefined,
  second: RelayEndpointCandidate[] | undefined,
) {
  const byId = new Map<string, RelayEndpointCandidate>();
  __policyT1: for (const candidate of [...(first || []), ...(second || [])]) {
    for (let __policyOnce1 = (!candidate.id.trim()) ? 1 : 0; __policyOnce1-- > 0;) {
      continue __policyT1;
    }
    byId.set(candidate.id, candidate);
  }
  return [...byId.values()];
}

function toServerGroupKey(entry: Pick<SessionGroupHistory, 'daemonHostId' | 'bridgeHost' | 'bridgePort' | 'terminalBackend' | 'sessionIdentityByName'>) {
  const ownerKey = buildSessionSemanticOwnerKey({
    daemonHostId: entry.daemonHostId,
    bridgeHost: entry.bridgeHost,
    bridgePort: entry.bridgePort,
  });
  return `${ownerKey}${buildSessionSemanticBackendKeySuffix(entry.terminalBackend)}`;
}

/**
 * Resolve the merged Collab projection for a group update.
 *
 * An authoritative empty catalog (explicit `sessionCollabByNameCleared` with no
 * roles) clears previous roles. An omitted field preserves the existing stored
 * map so a partial refresh cannot resurrect a stale classification.
 */
function buildSessionCollabMerge(
  canonical: { sessionCollabByName?: Record<string, TerminalSessionCollabProjection>; sessionCollabByNameCleared?: boolean },
  existing?: Record<string, TerminalSessionCollabProjection>,
): Partial<SessionGroupHistory> {
const next = { ...(existing || {}), ...(canonical.sessionCollabByName || {}) };
const action = SESSION_HISTORY_COLLAB_MERGE_CHIPS.run(
    SESSION_HISTORY_COLLAB_MERGE_TABLE,
    {
      isExplicitlyCleared: Boolean(canonical.sessionCollabByNameCleared),
      hasCanonicalCollabMap: Boolean(canonical.sessionCollabByName),
      mergedEntryCount: Object.keys(next).length,
    },
  );
return (action === 'clear-authoritative-empty') ? (() => {
    return { sessionCollabByName: {}, sessionCollabByNameCleared: true };
  })() : (action === 'emit-merged-collab') ? (() => {
    return { sessionCollabByName: next };
  })() : (() => {
return {};
})();
}

function sessionGroupOwnersMatch(
  left: Pick<SessionGroupHistory, 'daemonHostId' | 'bridgeHost' | 'bridgePort' | 'terminalBackend'>,
  right: Pick<SessionGroupHistory, 'daemonHostId' | 'bridgeHost' | 'bridgePort' | 'terminalBackend'>,
) {
  return sessionSemanticOwnersMatch(left, right)
    && normalizeSessionTerminalBackend(left.terminalBackend) === normalizeSessionTerminalBackend(right.terminalBackend);
}

function canonicalizeSessionGroupOwner<T extends {
  daemonHostId?: string;
  bridgeHost: string;
  bridgePort: number;
  authToken?: string;
}>(
  target: T,
  relayDevices: TraversalRelayDeviceSnapshot[],
): T {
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

function normalizeGroupEntry(
  input: unknown,
  relayDevices: TraversalRelayDeviceSnapshot[] = [],
): SessionGroupHistory | null {
return (!input || typeof input !== 'object') ? (() => {
    return null;
  })() : (() => {
const candidate = input as Partial<SessionGroupHistory>;
const bridgeHost = typeof candidate.bridgeHost === 'string' ? candidate.bridgeHost.trim() : '';
const daemonHostId = typeof candidate.daemonHostId === 'string' && candidate.daemonHostId.trim()
    ? candidate.daemonHostId.trim()
    : undefined;
const terminalBackend = normalizeSessionTerminalBackend(candidate.terminalBackend);
const sessionNames = Array.isArray(candidate.sessionNames)
    ? candidate.sessionNames.map((item) => (typeof item === 'string' ? item.trim() : '')).filter(Boolean)
    : [];
const bridgePort =
    typeof candidate.bridgePort === 'number' && Number.isFinite(candidate.bridgePort)
      ? candidate.bridgePort
      : DEFAULT_BRIDGE_PORT;
const canonicalOwner = (bridgeHost || daemonHostId) && sessionNames.length > 0
    ? canonicalizeSessionGroupOwner({
        daemonHostId,
        authToken: typeof candidate.authToken === 'string' ? candidate.authToken : undefined,
        bridgeHost,
        bridgePort,
      }, relayDevices)
    : { daemonHostId };
const canonicalDaemonHostId = canonicalOwner.daemonHostId;
const computedServerGroupKey = toServerGroupKey({
    daemonHostId: canonicalDaemonHostId,
    bridgeHost,
    bridgePort,
    terminalBackend,
  });
const admission = SESSION_HISTORY_GROUP_ADMISSION_CHIPS.run(
    SESSION_HISTORY_GROUP_ADMISSION_TABLE,
    {
      bridgeHost,
      rawDaemonHostId: daemonHostId,
      canonicalDaemonHostId,
      candidateId: typeof candidate.id === 'string' ? candidate.id : undefined,
      computedServerGroupKey,
      sessionCount: sessionNames.length,
    },
  );
return (!admission.admit) ? (() => {
    return null;
  })() : (() => {
const sessionCwdByName = candidate.sessionCwdByName && typeof candidate.sessionCwdByName === 'object'
    ? Object.fromEntries(Object.entries(candidate.sessionCwdByName).filter(([name, cwd]) => (
      sessionNames.includes(name) && typeof cwd === 'string' && cwd.trim()
    )).map(([name, cwd]) => [name, (cwd as string).trim()]))
    : {};
const sessionCollabByName = candidate.sessionCollabByName && typeof candidate.sessionCollabByName === 'object'
    ? Object.fromEntries(Object.entries(candidate.sessionCollabByName).filter(([name, collab]) => (
      sessionNames.includes(name)
      && Boolean(collab && typeof collab === 'object' && (collab.role === 'ceo' || collab.role === 'master' || collab.role === 'worker') && typeof collab.displayName === 'string' && collab.displayName.trim())
    )).map(([name, collab]) => [name, {
      role: collab!.role,
      displayName: collab!.displayName.trim(),
      ...(typeof collab!.agentState === 'string' && collab!.agentState.trim() ? { agentState: collab!.agentState.trim() } : {}),
    }]))
    : {};
const sessionIdentityByName = candidate.sessionIdentityByName && typeof candidate.sessionIdentityByName === 'object'
    ? Object.fromEntries(Object.entries(candidate.sessionIdentityByName).filter(([name, identity]) => (
      sessionNames.includes(name) && typeof identity === 'string' && identity.trim()
    )).map(([name, identity]) => [name, identity as string]))
    : {};
const sessionCollabByNameCleared = Boolean(
    (candidate as { sessionCollabByNameCleared?: boolean }).sessionCollabByNameCleared,
  );
const missingSessionNames = Array.isArray(candidate.missingSessionNames)
    ? candidate.missingSessionNames.map((item) => (typeof item === 'string' ? item.trim() : '')).filter(Boolean)
    : [];
const relayEndpointCandidates = normalizeRelayEndpointCandidates(
    candidate.relayEndpointCandidates,
    new Date().toISOString(),
  );
const sortedSessionNames = [...new Set(sessionNames)].sort((a, b) => a.localeCompare(b));
const sortedMissingSessionNames = [...new Set(missingSessionNames)]
    .filter((item) => sortedSessionNames.includes(item))
    .sort((a, b) => a.localeCompare(b));
const missingSessionNameSet = new Set(sortedMissingSessionNames);
const rawLastOpenedSessionName = typeof candidate.lastOpenedSessionName === 'string'
    ? candidate.lastOpenedSessionName.trim()
    : '';
const resolvedLastOpened = SESSION_HISTORY_LAST_OPENED_CHIPS.run(
    SESSION_HISTORY_LAST_OPENED_TABLE,
    {
      primaryName: rawLastOpenedSessionName,
      primaryInSessionList: sortedSessionNames.includes(rawLastOpenedSessionName),
      primaryIsMissing: missingSessionNameSet.has(rawLastOpenedSessionName),
      fallbackName: undefined,
      fallbackInSessionList: false,
      fallbackIsMissing: false,
    },
  ).lastOpenedSessionName;
const collabProjection = buildSessionCollabMerge({
    sessionCollabByName: Object.keys(sessionCollabByName).length > 0 ? sessionCollabByName : undefined,
    sessionCollabByNameCleared,
  });
return {
    id: admission.resolvedGroupId,
    name: typeof candidate.name === 'string' && candidate.name.trim() ? candidate.name : `${daemonHostId || bridgeHost} · ${sortedSessionNames.length} sessions`,
    bridgeHost,
    bridgePort,
    daemonHostId: canonicalDaemonHostId || undefined,
    terminalBackend,
    authToken: typeof candidate.authToken === 'string' ? candidate.authToken : undefined,
    ...(relayEndpointCandidates.length > 0 ? { relayEndpointCandidates } : {}),
    sessionNames: sortedSessionNames,
    ...(Object.keys(sessionCwdByName).length > 0 ? { sessionCwdByName } : {}),
    ...collabProjection,
    ...(Object.keys(sessionIdentityByName).length > 0 ? { sessionIdentityByName } : {}),
    missingSessionNames: sortedMissingSessionNames,
    lastOpenedSessionName: resolvedLastOpened,
    lastOpenedAt:
      typeof candidate.lastOpenedAt === 'number' && Number.isFinite(candidate.lastOpenedAt)
        ? candidate.lastOpenedAt
        : Date.now(),
  };
})();
})();
}

export const SESSION_HISTORY_STORAGE_TABLE = createStorageSchemaTable({
  rawGroups: {
    kind: 'custom',
    key: STORAGE_KEYS.SESSION_GROUPS,
    fallback: null as string | null,
    parse: (raw) => raw,
    serialize: (val) => val,
  },
});

function saveSessionGroups(groups: SessionGroupHistory[]) {
  SESSION_HISTORY_STORAGE_TABLE.rawGroups.write(JSON.stringify(groups));
}

function mergeSessionGroupEntries(
  primary: SessionGroupHistory,
  supplement: SessionGroupHistory,
) {
  const sessionNames = [...new Set([...primary.sessionNames, ...supplement.sessionNames])]
    .sort((a, b) => a.localeCompare(b));
  const sessionCwdByName = { ...(primary.sessionCwdByName || {}), ...(supplement.sessionCwdByName || {}) };
  const sessionIdentityByName = { ...(primary.sessionIdentityByName || {}), ...(supplement.sessionIdentityByName || {}) };
  const sessionCollabMerge = buildSessionCollabMerge(
    {
      sessionCollabByName: primary.sessionCollabByName,
      sessionCollabByNameCleared: primary.sessionCollabByNameCleared,
    },
    supplement.sessionCollabByName,
  );
  const missingSessionNames = [...new Set([
    ...(primary.missingSessionNames || []),
    ...(supplement.missingSessionNames || []),
  ])]
    .filter((sessionName) => sessionNames.includes(sessionName))
    .sort((a, b) => a.localeCompare(b));
  const missingSessionNameSet = new Set(missingSessionNames);
  const primaryOpened = primary.lastOpenedSessionName?.trim() || '';
  const supplementOpened = supplement.lastOpenedSessionName?.trim() || '';
  const lastOpenedSessionName = SESSION_HISTORY_LAST_OPENED_CHIPS.run(
    SESSION_HISTORY_LAST_OPENED_TABLE,
    {
      primaryName: primaryOpened,
      primaryInSessionList: sessionNames.includes(primaryOpened),
      primaryIsMissing: missingSessionNameSet.has(primaryOpened),
      fallbackName: supplementOpened,
      fallbackInSessionList: sessionNames.includes(supplementOpened),
      fallbackIsMissing: missingSessionNameSet.has(supplementOpened),
    },
  ).lastOpenedSessionName;
  const relayEndpointCandidates = mergeRelayEndpointCandidates(
    primary.relayEndpointCandidates,
    supplement.relayEndpointCandidates,
  );

  return {
    ...supplement,
    ...primary,
    id: toServerGroupKey(primary),
    relayEndpointCandidates: relayEndpointCandidates.length > 0 ? relayEndpointCandidates : undefined,
    sessionNames,
    ...(Object.keys(sessionCwdByName).length > 0 ? { sessionCwdByName } : {}),
    ...(Object.keys(sessionIdentityByName).length > 0 ? { sessionIdentityByName } : {}),
    ...sessionCollabMerge,
    missingSessionNames,
    ...(lastOpenedSessionName ? { lastOpenedSessionName } : { lastOpenedSessionName: undefined }),
    lastOpenedAt: Math.max(primary.lastOpenedAt, supplement.lastOpenedAt),
  };
}

function collapseServerGroups(
  entries: SessionGroupHistory[],
  relayDevices: TraversalRelayDeviceSnapshot[] = [],
) {
  const ordered = entries
    .map((entry) => normalizeGroupEntry(entry, relayDevices))
    .filter((entry): entry is SessionGroupHistory => entry !== null)
    .sort((a, b) => b.lastOpenedAt - a.lastOpenedAt);
  const collapsed: SessionGroupHistory[] = [];

  __policyT2: for (const entry of ordered) {
    const existingIndex = collapsed.findIndex((item) => sessionGroupOwnersMatch(item, entry));
    for (let __policyOnce2 = (existingIndex >= 0) ? 1 : 0; __policyOnce2-- > 0;) {
      collapsed[existingIndex] = mergeSessionGroupEntries(collapsed[existingIndex]!, entry);
      continue __policyT2;
    }
    collapsed.push({
      ...entry,
      id: toServerGroupKey(entry),
    });
  }

  return collapsed
    .sort((a, b) => b.lastOpenedAt - a.lastOpenedAt)
    .slice(0, MAX_GROUP_ENTRIES);
}

export function useSessionHistoryStorage(
  relayDevices: TraversalRelayDeviceSnapshot[] = [],
) {
  const [sessionGroups, setSessionGroups] = useState<SessionGroupHistory[]>([]);
  const relayDevicesRef = useRef(relayDevices);
  relayDevicesRef.current = relayDevices;

  useEffect(() => {
return (typeof window === 'undefined') ? (() => {
      return;
    })() : (() => {
try {
      const rawGroups = SESSION_HISTORY_STORAGE_TABLE.rawGroups.read();
      ((rawGroups) ? (() => {
        const parsed = JSON.parse(rawGroups) as unknown;
        ((!Array.isArray(parsed)) ? (() => {
          throw new Error('stored session groups must be an array');
        })() : undefined);
        const normalized = collapseServerGroups(
          parsed
            .map((item) => normalizeGroupEntry(item, relayDevicesRef.current))
            .filter((item): item is SessionGroupHistory => item !== null),
          relayDevicesRef.current,
        );
        setSessionGroups((current) => {
return (JSON.stringify(current) === JSON.stringify(normalized)) ? (() => {
            return current;
          })() : (() => {
saveSessionGroups(normalized);
return normalized;
})();
});
      })() : undefined);
    } catch (error) {
      console.error('[useSessionHistoryStorage] Failed to load history:', error);
    }
})();
}, [relayDevices]);

  const setSessionGroupSelection = useCallback((group: Omit<SessionGroupHistory, 'id' | 'lastOpenedAt'>) => {
    setSessionGroups((current) => {
const canonicalGroup = normalizeGroupEntry(group, relayDevicesRef.current);
return (!canonicalGroup) ? (() => {
        return current;
      })() : (() => {
const canonicalCurrent = collapseServerGroups(current, relayDevicesRef.current);
const existing = canonicalCurrent.find(
        (item) => sessionGroupOwnersMatch(item, canonicalGroup),
      );
const existingLastOpenedSessionName = existing?.lastOpenedSessionName?.trim() || '';
const mergedSessionNames = [...new Set([
        ...(existing?.sessionNames || []),
        ...canonicalGroup.sessionNames,
      ])];
const groupSessionNameSet = new Set(mergedSessionNames);
const retainedMissingSessionNames = (existing?.missingSessionNames || []).filter((sessionName) => (
        mergedSessionNames.includes(sessionName)
      ));
const retainedMissingSet = new Set(retainedMissingSessionNames);
const incomingLastOpened = canonicalGroup.lastOpenedSessionName?.trim() || '';
const filtered = canonicalCurrent.filter(
        (item) => !sessionGroupOwnersMatch(item, canonicalGroup),
      );
const normalized = normalizeGroupEntry({
        ...(existing || {}),
        ...canonicalGroup,
        id: toServerGroupKey(canonicalGroup),
        relayEndpointCandidates: mergeRelayEndpointCandidates(
          existing?.relayEndpointCandidates,
          canonicalGroup.relayEndpointCandidates,
        ),
        sessionNames: mergedSessionNames,
        sessionCwdByName: { ...(existing?.sessionCwdByName || {}), ...(canonicalGroup.sessionCwdByName || {}) },
        ...buildSessionCollabMerge(canonicalGroup, existing?.sessionCollabByName),
        missingSessionNames: retainedMissingSessionNames,
        lastOpenedSessionName: SESSION_HISTORY_LAST_OPENED_CHIPS.run(
          SESSION_HISTORY_LAST_OPENED_TABLE,
          {
            primaryName: incomingLastOpened,
            primaryInSessionList: groupSessionNameSet.has(incomingLastOpened),
            primaryIsMissing: retainedMissingSet.has(incomingLastOpened),
            fallbackName: existingLastOpenedSessionName,
            fallbackInSessionList: groupSessionNameSet.has(existingLastOpenedSessionName),
            fallbackIsMissing: retainedMissingSet.has(existingLastOpenedSessionName),
          },
        ).lastOpenedSessionName,
        lastOpenedAt: Date.now(),
      }, relayDevicesRef.current);
const next = normalized ? collapseServerGroups([normalized, ...filtered], relayDevicesRef.current) : filtered;
saveSessionGroups(next);
return next;
})();
});
  }, []);

  const deleteSessionGroup = useCallback((target: Pick<SessionGroupHistory, 'daemonHostId' | 'bridgeHost' | 'bridgePort' | 'terminalBackend'>) => {
    setSessionGroups((current) => {
      const canonicalTarget = canonicalizeSessionGroupOwner(target, relayDevicesRef.current);
      const next = collapseServerGroups(current, relayDevicesRef.current).filter(
        (item) => !sessionGroupOwnersMatch(item, canonicalTarget),
      );
      saveSessionGroups(next);
      return next;
    });
  }, []);

  const markSessionGroupEntered = useCallback((target: {
    name?: string;
    bridgeHost: string;
    bridgePort: number;
    daemonHostId?: string;
    terminalBackend?: SessionGroupHistory['terminalBackend'];
    expectedSessionIdentity?: string;
    authToken?: string;
    relayEndpointCandidates?: RelayEndpointCandidate[];
  }, sessionName: string) => {
const normalizedSessionName = sessionName.trim();
return (!normalizedSessionName) ? (() => {
      return;
    })() : (() => {
setSessionGroups((current) => {
      const canonicalTarget = normalizeGroupEntry({
        ...target,
        sessionNames: [normalizedSessionName],
      }, relayDevicesRef.current) || target;
      const canonicalSessionIdentity = ('sessionIdentityByName' in canonicalTarget
        ? canonicalTarget.sessionIdentityByName?.[normalizedSessionName]
        : undefined)
        || target.expectedSessionIdentity;
      const canonicalCurrent = collapseServerGroups(current, relayDevicesRef.current);
      const existing = canonicalCurrent.find((item) => sessionGroupOwnersMatch(item, canonicalTarget));
      const filtered = canonicalCurrent.filter((item) => !sessionGroupOwnersMatch(item, canonicalTarget));
      const normalized = normalizeGroupEntry({
        ...(existing || {}),
        name: canonicalTarget.name?.trim() || existing?.name || canonicalTarget.daemonHostId || canonicalTarget.bridgeHost || normalizedSessionName,
        bridgeHost: canonicalTarget.bridgeHost,
        bridgePort: canonicalTarget.bridgePort,
        daemonHostId: canonicalTarget.daemonHostId,
        terminalBackend: canonicalTarget.terminalBackend,
        authToken: canonicalTarget.authToken ?? existing?.authToken,
        relayEndpointCandidates: mergeRelayEndpointCandidates(
          existing?.relayEndpointCandidates,
          canonicalTarget.relayEndpointCandidates,
        ),
        sessionIdentityByName: {
          ...(existing?.sessionIdentityByName || {}),
          ...(canonicalSessionIdentity?.trim()
            ? { [normalizedSessionName]: canonicalSessionIdentity }
            : {}),
        },
        sessionNames: [...new Set([...(existing?.sessionNames || []), normalizedSessionName])],
        missingSessionNames: (existing?.missingSessionNames || []).filter((item) => item !== normalizedSessionName),
        lastOpenedSessionName: normalizedSessionName,
        lastOpenedAt: Date.now(),
        id: toServerGroupKey(canonicalTarget),
      }, relayDevicesRef.current);
      const next = normalized ? collapseServerGroups([normalized, ...filtered], relayDevicesRef.current) : filtered;
      saveSessionGroups(next);
      return next;
    });
})();
}, []);

  const pruneSessionGroupSelectionToRemoteTruth = useCallback((
    target: Pick<SessionGroupHistory, 'daemonHostId' | 'bridgeHost' | 'bridgePort' | 'terminalBackend'>,
    remoteSessionNames: string[],
    remoteSessionCatalog?: Array<Pick<TerminalSessionCatalogEntry, 'name' | 'cwd' | 'collab' | 'backend' | 'stableId'>>,
  ) => {
    const normalizedRemoteSessionNames = normalizeRemoteTmuxSessionNames(remoteSessionNames);
    const remoteSessionNameSet = new Set(normalizedRemoteSessionNames);
    const hasCatalog = Array.isArray(remoteSessionCatalog);
    const catalogCwdByName = hasCatalog
      ? Object.fromEntries(
        remoteSessionCatalog
          .filter((entry) => normalizeSessionTerminalBackend(entry.backend) === normalizeSessionTerminalBackend(target.terminalBackend)
            && remoteSessionNameSet.has(entry.name.trim()) && entry.cwd?.trim())
          .map((entry) => [entry.name.trim(), entry.cwd!.trim()]),
      )
      : {};
    const catalogCollabByName = hasCatalog
      ? Object.fromEntries(
        remoteSessionCatalog
          .filter((entry) => normalizeSessionTerminalBackend(entry.backend) === normalizeSessionTerminalBackend(target.terminalBackend)
            && remoteSessionNameSet.has(entry.name.trim()) && entry.collab?.role && entry.collab?.displayName?.trim())
          .map((entry) => [entry.name.trim(), {
            role: entry.collab!.role,
            displayName: entry.collab!.displayName.trim(),
            ...(entry.collab!.agentState?.trim() ? { agentState: entry.collab!.agentState.trim() } : {}),
          }]),
      )
      : {};
    const catalogIdentityByName = hasCatalog
      ? Object.fromEntries(
        remoteSessionCatalog
          .filter((entry) => normalizeSessionTerminalBackend(entry.backend) === normalizeSessionTerminalBackend(target.terminalBackend)
            && remoteSessionNameSet.has(entry.name.trim()) && entry.stableId?.trim())
          .map((entry) => [entry.name.trim(), entry.stableId!]),
      )
      : {};
    setSessionGroups((current) => {
const canonicalTarget = canonicalizeSessionGroupOwner(target, relayDevicesRef.current);
let changed = false;
let matchedAny = false;
const next = collapseServerGroups(current, relayDevicesRef.current).flatMap((item) => {
const ownerMatches = sessionGroupOwnersMatch(item, canonicalTarget);
return (!ownerMatches) ? (() => {
          return [item];
        })() : (() => {
matchedAny = true;
const nextLastOpenedSessionName = item.lastOpenedSessionName && remoteSessionNameSet.has(item.lastOpenedSessionName)
          ? item.lastOpenedSessionName
          : undefined;
const nextSessionCwdByName = {
          ...Object.fromEntries(
            Object.entries(item.sessionCwdByName || {}).filter(([name]) => remoteSessionNameSet.has(name)),
          ),
          ...catalogCwdByName,
        };
const nextSessionCollabByName = hasCatalog
          ? catalogCollabByName
          : Object.fromEntries(
            Object.entries(item.sessionCollabByName || {}).filter(([name]) => remoteSessionNameSet.has(name)),
          );
const nextSessionIdentityByName = hasCatalog
          ? Object.fromEntries(
            Object.entries(item.sessionIdentityByName || {}).filter(([name]) => remoteSessionNameSet.has(name) && catalogIdentityByName[name]),
          )
          : Object.fromEntries(
            Object.entries(item.sessionIdentityByName || {}).filter(([name]) => remoteSessionNameSet.has(name)),
          );
Object.assign(nextSessionIdentityByName, catalogIdentityByName);
const projectionUnchanged =
          item.sessionNames.join('\u0000') === normalizedRemoteSessionNames.join('\u0000')
          && (item.missingSessionNames || []).length === 0
          && item.lastOpenedSessionName === nextLastOpenedSessionName
          && JSON.stringify(item.sessionCwdByName || {}) === JSON.stringify(nextSessionCwdByName)
          && JSON.stringify(item.sessionCollabByName || {}) === JSON.stringify(nextSessionCollabByName)
          && JSON.stringify(item.sessionIdentityByName || {}) === JSON.stringify(nextSessionIdentityByName);
const itemPlan = SESSION_HISTORY_REMOTE_PRUNE_CHIPS.run(
          SESSION_HISTORY_REMOTE_PRUNE_TABLE,
          {
            mode: 'item',
            ownerMatches,
            remoteSessionCount: normalizedRemoteSessionNames.length,
            projectionUnchanged,
            matchedAnyGroup: matchedAny,
            hasAuthoritativeCatalog: hasCatalog,
          },
        );
((itemPlan.marksChanged) ? (() => {
          changed = true;
        })() : undefined);
return (itemPlan.action === 'drop-empty-remote-group') ? (() => {
          return [];
        })() : (itemPlan.action === 'keep-synced-group') ? (() => {
          return [item];
        })() : (() => {
return [{
          ...item,
          sessionNames: normalizedRemoteSessionNames,
          sessionCwdByName: nextSessionCwdByName,
          sessionCollabByName: nextSessionCollabByName,
          sessionIdentityByName: nextSessionIdentityByName,
          missingSessionNames: [],
          lastOpenedSessionName: nextLastOpenedSessionName,
        }];
})();
})();
});
const tailPlan = SESSION_HISTORY_REMOTE_PRUNE_CHIPS.run(
        SESSION_HISTORY_REMOTE_PRUNE_TABLE,
        {
          mode: 'unmatched-tail',
          ownerMatches: false,
          remoteSessionCount: normalizedRemoteSessionNames.length,
          projectionUnchanged: false,
          matchedAnyGroup: matchedAny,
          hasAuthoritativeCatalog: hasCatalog,
        },
      );
((tailPlan.action === 'create-catalog-group') ? (() => {
        const created = normalizeGroupEntry({
          name: canonicalTarget.daemonHostId || canonicalTarget.bridgeHost,
          bridgeHost: canonicalTarget.bridgeHost,
          bridgePort: canonicalTarget.bridgePort,
          daemonHostId: canonicalTarget.daemonHostId,
          terminalBackend: canonicalTarget.terminalBackend,
          sessionNames: normalizedRemoteSessionNames,
          sessionCwdByName: catalogCwdByName,
          sessionCollabByName: catalogCollabByName,
          sessionIdentityByName: catalogIdentityByName,
          missingSessionNames: [],
          lastOpenedAt: Date.now(),
        }, relayDevicesRef.current);
        ((created) ? (() => {
          changed = true;
          next.unshift(created);
        })() : undefined);
      })() : undefined);
return (!changed) ? (() => {
        return current;
      })() : (() => {
const collapsed = collapseServerGroups(next, relayDevicesRef.current);
saveSessionGroups(collapsed);
return collapsed;
})();
});
  }, []);

  return {
    sessionGroups,
    setSessionGroupSelection,
    markSessionGroupEntered,
    deleteSessionGroup,
    pruneSessionGroupSelectionToRemoteTruth,
  };
}
