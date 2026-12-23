// @policy-table
import { getBrowserStorage } from './browser-storage';
import { DEFAULT_BRIDGE_PORT } from './mobile-config';
import { findReusableManagedSession } from './session-reconnect-helpers';
import {
  buildSessionSemanticOwnerKey,
  buildSessionSemanticReuseKey,
  buildSessionSemanticReuseKeyVariants,
  normalizeSessionTerminalBackend,
  sessionSemanticReuseMatch,
} from './session-semantic-identity';
import { STORAGE_KEYS } from '@zterm/shared/types';
import type { Host, PersistedOpenTab, Session } from './types';

export type PersistedActiveSessionIdState =
  | { status: 'unavailable' | 'empty' | 'available'; activeSessionId: string | null }
  | { status: 'failed'; activeSessionId: null; error: unknown };

export type PersistedOpenTabsState =
  | { status: 'unavailable' | 'empty'; tabs: PersistedOpenTab[]; hasStoredValue: false }
  | { status: 'available'; tabs: PersistedOpenTab[]; hasStoredValue: true }
  | { status: 'invalid' | 'failed'; tabs: PersistedOpenTab[]; hasStoredValue: boolean; error: unknown };

export type PersistOpenTabsStateResult =
  | { ok: true }
  | { ok: false; error: unknown };

const VALID_TERMINAL_BACKENDS: ReadonlySet<string> = new Set(['tmux', 'herdr', 'rex']);
const CLOSED_TAB_REUSE_KEYS_STORAGE_KEY = 'zterm:closed-tab-reuse-keys';

export const LEGACY_TAB_STORAGE_KEYS_TO_CLEAR = Object.freeze([
  STORAGE_KEYS.OPEN_TABS,
  STORAGE_KEYS.ACTIVE_SESSION,
  STORAGE_KEYS.SAVED_TAB_LISTS,
  CLOSED_TAB_REUSE_KEYS_STORAGE_KEY,
] as const);

export function readPersistedActiveSessionId() {
  return readPersistedActiveSessionIdState().activeSessionId;
}

export function readPersistedActiveSessionIdState(): PersistedActiveSessionIdState {
return (typeof window === 'undefined') ? (() => {
    return { status: 'unavailable', activeSessionId: null };
  })() : (() => {
try {
    const raw = getBrowserStorage()?.getItem(STORAGE_KEYS.ACTIVE_SESSION);
    const activeSessionId = typeof raw === 'string' && raw.trim() ? raw.trim() : null;
    return activeSessionId
      ? { status: 'available', activeSessionId }
      : { status: 'empty', activeSessionId: null };
  } catch (error) {
    console.error('[open-tab-persistence] Failed to restore active session:', error);
    return { status: 'failed', activeSessionId: null, error };
  }
})();
}

export function persistActiveSessionId(activeSessionId: string | null): PersistOpenTabsStateResult {
return (typeof window === 'undefined') ? (() => {
    return { ok: true };
  })() : (() => {
try {
    const storage = getBrowserStorage();
    const normalized = typeof activeSessionId === 'string' ? activeSessionId.trim() : '';
    ((normalized) ? (() => {
      storage?.setItem(STORAGE_KEYS.ACTIVE_SESSION, normalized);
    })() : (() => {
      storage?.removeItem(STORAGE_KEYS.ACTIVE_SESSION);
    })());
    return { ok: true };
  } catch (error) {
    console.error('[open-tab-persistence] Failed to persist active session:', error);
    return { ok: false, error };
  }
})();
}

export function normalizePersistedOpenTab(input: unknown): PersistedOpenTab | null {
return (!input || typeof input !== 'object') ? (() => {
    return null;
  })() : (() => {
const candidate = input as Partial<PersistedOpenTab>;
return (candidate.terminalBackend !== undefined && !VALID_TERMINAL_BACKENDS.has(candidate.terminalBackend)) ? (() => {
    return null;
  })() : (() => {
const sessionId = typeof candidate.sessionId === 'string' ? candidate.sessionId.trim() : '';
const hostId = typeof candidate.hostId === 'string' ? candidate.hostId.trim() : '';
const bridgeHost = typeof candidate.bridgeHost === 'string' ? candidate.bridgeHost.trim() : '';
const sessionName = typeof candidate.sessionName === 'string' ? candidate.sessionName.trim() : '';
const connectionName = typeof candidate.connectionName === 'string' ? candidate.connectionName.trim() : '';
const daemonHostId = typeof candidate.daemonHostId === 'string' ? candidate.daemonHostId.trim() : '';
return (!sessionId || !bridgeHost || !sessionName) ? (() => {
    return null;
  })() : (() => {
return {
    sessionId,
    hostId,
    connectionName: connectionName || sessionName,
    bridgeHost,
    bridgePort:
      typeof candidate.bridgePort === 'number' && Number.isFinite(candidate.bridgePort)
        ? candidate.bridgePort
        : DEFAULT_BRIDGE_PORT,
    daemonHostId: daemonHostId || undefined,
    sessionName,
    terminalBackend:
      candidate.terminalBackend === 'herdr' || candidate.terminalBackend === 'rex'
        ? candidate.terminalBackend
        : 'tmux',
    expectedSessionIdentity:
      candidate.terminalBackend === 'rex'
      && typeof candidate.expectedSessionIdentity === 'string'
      && candidate.expectedSessionIdentity.trim()
        ? candidate.expectedSessionIdentity
        : undefined,
    authToken: typeof candidate.authToken === 'string' ? candidate.authToken : undefined,
    autoCommand: typeof candidate.autoCommand === 'string' ? candidate.autoCommand : undefined,
    customName:
      typeof candidate.customName === 'string' && candidate.customName.trim()
        ? candidate.customName.trim()
        : undefined,
    createdAt:
      typeof candidate.createdAt === 'number' && Number.isFinite(candidate.createdAt)
        ? candidate.createdAt
        : Date.now(),
  };
})();
})();
})();
}

type PersistedTabSemanticKeySource = Pick<
  PersistedOpenTab,
  'daemonHostId' | 'bridgeHost' | 'bridgePort' | 'sessionName' | 'terminalBackend' | 'expectedSessionIdentity'
>;

export function buildPersistedOpenTabReuseKey(tab: PersistedTabSemanticKeySource) {
  return buildSessionSemanticReuseKey(tab);
}

export function buildPersistedOpenTabReuseKeyVariants(tab: PersistedTabSemanticKeySource) {
  return buildSessionSemanticReuseKeyVariants(tab);
}

export function buildPersistedOpenTabReuseKeyFromSession(session: PersistedTabSemanticKeySource) {
  return buildSessionSemanticReuseKey(session);
}

export function buildPersistedOpenTabReuseKeyVariantsFromSession(session: PersistedTabSemanticKeySource) {
  return buildSessionSemanticReuseKeyVariants(session);
}

export function persistedOpenTabsSemanticallyMatch(
  left: PersistedTabSemanticKeySource,
  right: PersistedTabSemanticKeySource,
) {
  return sessionSemanticReuseMatch(left, right);
}

export function persistedOpenTabMatchesSession(
  tab: PersistedTabSemanticKeySource,
  session: PersistedTabSemanticKeySource,
) {
  return sessionSemanticReuseMatch(tab, session);
}

export function readPersistedOpenTabs() {
  return readPersistedOpenTabsState().tabs;
}

export function readPersistedOpenTabsState(): PersistedOpenTabsState {
return (typeof window === 'undefined') ? (() => {
    return { status: 'unavailable', tabs: [], hasStoredValue: false };
  })() : (() => {
try {
    const raw = getBrowserStorage()?.getItem(STORAGE_KEYS.OPEN_TABS);
    for (let __policyOnce2 = (!raw) ? 1 : 0; __policyOnce2-- > 0;) {
      return { status: 'empty', tabs: [], hasStoredValue: false };
    }
    const parsed = JSON.parse(raw!) as unknown;
    for (let __policyOnce3 = (!Array.isArray(parsed)) ? 1 : 0; __policyOnce3-- > 0;) {
      return {
        status: 'invalid',
        tabs: [],
        hasStoredValue: true,
        error: new Error('Persisted OPEN_TABS value is not an array'),
      };
    }
    return {
      status: 'available',
      tabs: (parsed as unknown[]).map(normalizePersistedOpenTab).filter((item): item is PersistedOpenTab => item !== null),
      hasStoredValue: true,
    };
  } catch (error) {
    console.error('[open-tab-persistence] Failed to restore open tabs:', error);
    return { status: 'failed', tabs: [], hasStoredValue: false, error };
  }
})();
}

export function buildPersistedOpenTabFromSession(
  session: Pick<
    Session,
    | 'id'
    | 'hostId'
    | 'connectionName'
    | 'bridgeHost'
    | 'bridgePort'
    | 'daemonHostId'
    | 'sessionName'
    | 'terminalBackend'
    | 'expectedSessionIdentity'
    | 'authToken'
    | 'autoCommand'
    | 'customName'
    | 'createdAt'
  >,
): PersistedOpenTab {
  return {
    sessionId: session.id,
    hostId: session.hostId,
    connectionName: session.connectionName,
    bridgeHost: session.bridgeHost,
    bridgePort: session.bridgePort,
    daemonHostId: session.daemonHostId,
    sessionName: session.sessionName,
    terminalBackend: session.terminalBackend || 'tmux',
    expectedSessionIdentity: session.expectedSessionIdentity,
    authToken: session.authToken,
    autoCommand: session.autoCommand,
    customName: session.customName,
    createdAt: session.createdAt,
  };
}

export function buildPersistedOpenTabFromHostSession(options: {
  sessionId: string;
  host: Pick<
    Host,
    | 'id'
    | 'name'
    | 'bridgeHost'
    | 'bridgePort'
    | 'daemonHostId'
    | 'relayHostId'
    | 'sessionName'
    | 'terminalBackend'
    | 'expectedSessionIdentity'
    | 'authToken'
    | 'autoCommand'
  >;
  customName?: string;
  createdAt: number;
}): PersistedOpenTab {
  const { host } = options;
  return {
    sessionId: options.sessionId,
    hostId: host.id,
    connectionName: host.name,
    bridgeHost: host.bridgeHost,
    bridgePort: host.bridgePort,
    daemonHostId: host.daemonHostId || host.relayHostId,
    sessionName: host.sessionName,
    terminalBackend: host.terminalBackend || 'tmux',
    expectedSessionIdentity: host.expectedSessionIdentity,
    authToken: host.authToken,
    autoCommand: host.autoCommand,
    customName: options.customName?.trim() || undefined,
    createdAt: options.createdAt,
  };
}

export function persistOpenTabsState(
  tabs: PersistedOpenTab[],
  activeSessionId: string | null,
): PersistOpenTabsStateResult {
return (typeof window === 'undefined') ? (() => {
    return { ok: true };
  })() : (() => {
try {
    const storage = getBrowserStorage();
    const previousTabs = storage?.getItem(STORAGE_KEYS.OPEN_TABS) ?? null;
    ((tabs.length === 0) ? (() => {
      storage?.removeItem(STORAGE_KEYS.OPEN_TABS);
    })() : (() => {
      storage?.setItem(STORAGE_KEYS.OPEN_TABS, JSON.stringify(tabs));
    })());
    const activeSessionResult = persistActiveSessionId(tabs.length === 0 ? null : activeSessionId);
    for (let __policyOnce1 = (!activeSessionResult.ok) ? 1 : 0; __policyOnce1-- > 0;) {
      try {
        ((previousTabs === null) ? (() => {
          storage?.removeItem(STORAGE_KEYS.OPEN_TABS);
        })() : (() => {
          storage?.setItem(STORAGE_KEYS.OPEN_TABS, previousTabs);
        })());
      } catch (rollbackError) {
        return {
          ok: false,
          error: new AggregateError(
            [(activeSessionResult as { error: unknown }).error, rollbackError],
            '无法写入当前工作台，也无法还原此前的 Tab 记录。',
          ),
        };
      }
      return activeSessionResult;
    }
    return { ok: true };
  } catch (error) {
    console.error('[open-tab-persistence] Failed to persist open tabs:', error);
    return { ok: false, error };
  }
})();
}

export function clearLegacyTabListAndTombstoneStorage(): PersistOpenTabsStateResult {
return (typeof window === 'undefined') ? (() => {
    return { ok: true };
  })() : (() => {
try {
    const storage = getBrowserStorage();
    for (const key of LEGACY_TAB_STORAGE_KEYS_TO_CLEAR) {
      storage?.removeItem(key);
    }
    return { ok: true };
  } catch (error) {
    console.error('[open-tab-persistence] Failed to migrate legacy tab-list storage:', error);
    return { ok: false, error };
  }
})();
}

function pickPreferredPersistedHost(left: Host, right: Host) {
return (left.pinned !== right.pinned) ? (() => {
    return right.pinned ? right : left;
  })() : (() => {
const leftRecency = Math.max(left.lastConnected || 0, left.createdAt || 0);
const rightRecency = Math.max(right.lastConnected || 0, right.createdAt || 0);
return rightRecency >= leftRecency ? right : left;
})();
}

function resolveUniqueEndpointSessionHost(hosts: Host[]) {
return (hosts.length === 0) ? (() => { return null; })() : (() => {
const ownerKeys = new Set(hosts.map((host) => buildSessionSemanticOwnerKey(host)));
return (ownerKeys.size !== 1) ? (() => { return null; })() : (() => {
return hosts.reduce(
    (current, candidate) => (current ? pickPreferredPersistedHost(current, candidate) : candidate),
    null as Host | null,
  );
})();
})();
}

export function clearClosedTabReuseKeysForOwner(keys: Set<string>, target: PersistedTabSemanticKeySource) {
  let deletedAny = false;
  for (const key of buildPersistedOpenTabReuseKeyVariants(target)) {
    ((keys.delete(key)) ? (() => {
      deletedAny = true;
    })() : undefined);
  }
  return deletedAny;
}

export interface FindReusableOpenTabSessionOptions {
  sessionId: string;
  sessions: Session[];
  activeSessionId: string | null;
}

export function findReusableOpenTabSession(options: FindReusableOpenTabSessionOptions) {
  return findReusableManagedSession({
    sessionId: options.sessionId,
    sessions: options.sessions,
    activeSessionId: options.activeSessionId,
  });
}

export function resolveHostForPersistedOpenTab(options: {
  tab: PersistedOpenTab;
  hosts: Host[];
  fallbackCreatedAt?: number;
  fallbackLastConnected?: number;
  fallbackIdPrefix?: string;
}) {
const { tab, hosts } = options;
const exactPersistedHost = tab.hostId ? hosts.find((host) => host.id === tab.hostId) || null : null;
const semanticHost = hosts
    .filter((host) => persistedOpenTabsSemanticallyMatch(host, tab))
    .reduce(
      (current, candidate) => (current ? pickPreferredPersistedHost(current, candidate) : candidate),
      null as Host | null,
    );
const normalizedTabBackend = normalizeSessionTerminalBackend(tab.terminalBackend);
const endpointSessionMatches = hosts.filter(
    (host) =>
      host.bridgeHost.trim() === tab.bridgeHost.trim()
      && host.bridgePort === tab.bridgePort
      && normalizeSessionTerminalBackend(host.terminalBackend) === normalizedTabBackend
      && (normalizedTabBackend !== 'rex' || host.expectedSessionIdentity === tab.expectedSessionIdentity)
      && (host.sessionName.trim() === tab.sessionName.trim() || host.sessionName.trim() === ''),
  );
const existingHost = exactPersistedHost || semanticHost || resolveUniqueEndpointSessionHost(endpointSessionMatches);
return (existingHost) ? (() => {
    return {
      ...existingHost,
      name: existingHost.name || tab.connectionName,
      bridgeHost: existingHost.bridgeHost || tab.bridgeHost,
      bridgePort: existingHost.bridgePort || tab.bridgePort,
      daemonHostId: existingHost.daemonHostId || tab.daemonHostId || existingHost.relayHostId,
      sessionName: tab.sessionName,
      terminalBackend: tab.terminalBackend || existingHost.terminalBackend || 'tmux',
      expectedSessionIdentity: tab.expectedSessionIdentity,
      authToken: existingHost.authToken || tab.authToken,
      autoCommand: tab.terminalBackend === 'rex' ? undefined : existingHost.autoCommand || tab.autoCommand,
    };
  })() : (() => {
return {
    id: tab.hostId || `${options.fallbackIdPrefix || 'persisted'}:${tab.bridgeHost}:${tab.bridgePort}:${tab.sessionName}`,
    createdAt: options.fallbackCreatedAt ?? tab.createdAt,
    name: tab.connectionName,
    bridgeHost: tab.bridgeHost,
    bridgePort: tab.bridgePort,
    daemonHostId: tab.daemonHostId,
    relayHostId: tab.daemonHostId,
    sessionName: tab.sessionName,
    terminalBackend: tab.terminalBackend || 'tmux',
    expectedSessionIdentity: tab.expectedSessionIdentity,
    authToken: tab.authToken,
    autoCommand: tab.autoCommand,
    authType: 'password' as const,
    password: undefined,
    privateKey: undefined,
    tags: [],
    pinned: false,
    lastConnected: options.fallbackLastConnected ?? tab.createdAt,
  };
})();
}
