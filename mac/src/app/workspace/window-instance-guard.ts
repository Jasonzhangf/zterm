// @policy-table
import { resolveDefaultBrowserStorage, type Host } from '@zterm/shared';
import { resolveMacRemoteStreamSourceKind } from '../../operators/mac-source-policy';
import { decideWorkspaceOrdered } from '@zterm/shared/workspace/workspace-policy-wasm';
import {
  ensureAppTabs,
  resolveTabTarget,
  type MacWorkbenchState,
  type MacWorkbenchTab,
} from '../workbench';

export const MAC_ACTIVE_WINDOW_TARGETS_STORAGE_KEY = 'zterm:mac:active-targets:v1';
export const MAC_ACTIVE_WINDOW_HEARTBEAT_TTL_MS = 30_000;

export type MacWindowInitialRestorePolicy =
  | 'restore-own-tabs'
  | 'restore-last-session'
  | 'fresh-empty-window'
  | 'apply-default-profile';

export interface MacWindowInitialRestoreInput {
  hasOwnSavedTabs: boolean;
  hasLastSessionTabs?: boolean;
  hasInitialDisplayLayout: boolean;
  hasOtherLiveWindow: boolean;
}

// @table:decisions object=MacWorkbench module=window_instance_guard
export const MAC_WINDOW_INITIAL_RESTORE_POLICY_RULES = Object.freeze([
  { id: 'restore-own-tabs' as const, hasOwnSavedTabs: true },
  { id: 'restore-last-session' as const, hasOwnSavedTabs: false, hasInitialDisplayLayout: false, hasOtherLiveWindow: false, hasLastSessionTabs: true },
  { id: 'fresh-empty-window' as const, hasOwnSavedTabs: false, hasInitialDisplayLayout: true },
  { id: 'fresh-empty-window' as const, hasOwnSavedTabs: false, hasInitialDisplayLayout: false, hasOtherLiveWindow: true },
  { id: 'apply-default-profile' as const, hasOwnSavedTabs: false, hasInitialDisplayLayout: false, hasOtherLiveWindow: false, hasLastSessionTabs: false },
]);

export function resolveMacWindowInitialRestorePolicy(
  input: MacWindowInitialRestoreInput,
): MacWindowInitialRestorePolicy {
  return decideWorkspaceOrdered(MAC_WINDOW_INITIAL_RESTORE_POLICY_RULES, {
    hasOwnSavedTabs: input.hasOwnSavedTabs,
    hasInitialDisplayLayout: input.hasInitialDisplayLayout,
    hasOtherLiveWindow: input.hasOtherLiveWindow,
    hasLastSessionTabs: Boolean(input.hasLastSessionTabs),
  }).id;
}

export interface ActiveWindowRegistryEntry {
  updatedAt: number;
  targets: string[];
}

export type ActiveWindowRegistrySnapshot = Record<string, ActiveWindowRegistryEntry>;

export function buildRemoteStreamInstanceTargetKey(
  tab: Pick<
    MacWorkbenchTab,
    | 'kind'
    | 'persistedHostId'
    | 'sessionName'
    | 'draftTarget'
    | 'remoteStreamSourceKind'
    | 'remoteStreamMode'
    | 'remoteStreamTargetId'
    | 'remoteStreamIsolation'
    | 'preferredTargetKind'
  >,
  hosts: Host[],
): string | null {
  return tab.kind !== 'remote-stream' ? null : (() => {
    const sourceKind = resolveMacRemoteStreamSourceKind(tab);
    const persistedHostId = tab.persistedHostId?.trim();
    const target = persistedHostId ? null : resolveTabTarget(tab as MacWorkbenchTab, hosts);
    const daemonHostId = target?.daemonHostId?.trim();
    const relayHostId = target?.relayHostId?.trim();
    return persistedHostId
      ? `remote-stream:${persistedHostId}:${sourceKind}`
      : !target
        ? null
        : daemonHostId
          ? `remote-stream:daemon:${daemonHostId}:${sourceKind}`
          : relayHostId
            ? `remote-stream:relay:${relayHostId}:${sourceKind}`
            : `remote-stream:${target.bridgeHost}:${target.bridgePort}:${sourceKind}`;
  })();
}

export function collectActiveWindowTargetKeys(
  workbench: MacWorkbenchState,
  hosts: Host[],
  pausedTabIds: ReadonlySet<string>,
): string[] {
  const keys = new Set<string>();
  const { appTabs } = ensureAppTabs(workbench);
  for (const appTab of appTabs) {
    for (const pane of appTab.workspace.panes) {
      for (const tab of pane.tabs) {
        tab.kind === 'remote-stream' && !pausedTabIds.has(tab.id) ? (() => {
          const key = buildRemoteStreamInstanceTargetKey(tab, hosts);
          key ? keys.add(key) : undefined;
        })() : undefined;
      }
    }
  }
  return Array.from(keys);
}

export function collectPausedDuplicateStreamTabIds(
  workbench: MacWorkbenchState,
  hosts: Host[],
  otherActiveTargets: ReadonlySet<string>,
): Set<string> {
  const paused = new Set<string>();
  return otherActiveTargets.size === 0 ? paused : (() => {
    const { appTabs } = ensureAppTabs(workbench);
    for (const appTab of appTabs) {
      for (const pane of appTab.workspace.panes) {
        for (const tab of pane.tabs) {
          tab.kind === 'remote-stream' ? (() => {
            const key = buildRemoteStreamInstanceTargetKey(tab, hosts);
            key && otherActiveTargets.has(key) ? paused.add(tab.id) : undefined;
          })() : undefined;
        }
      }
    }
    return paused;
  })();
}

type RegistryStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

function readRegistrySnapshot(
  storage: RegistryStorage | null | undefined,
  nowMs: number,
): ActiveWindowRegistrySnapshot {
  return !storage ? {} : (() => {
    try {
      const raw = storage.getItem(MAC_ACTIVE_WINDOW_TARGETS_STORAGE_KEY);
      return !raw ? {} : (() => {
        const parsed = JSON.parse(raw) as Record<string, unknown>;
        return !parsed || typeof parsed !== 'object'
          ? {}
          : Object.entries(parsed).reduce<ActiveWindowRegistrySnapshot>((clean, [winId, entry]) => {
            const typedEntry = entry && typeof entry === 'object' ? entry as ActiveWindowRegistryEntry : null;
            const updatedAt = Number(typedEntry?.updatedAt);
            const targets = typedEntry?.targets;
            return !typedEntry
              || !Number.isFinite(updatedAt)
              || nowMs - updatedAt > MAC_ACTIVE_WINDOW_HEARTBEAT_TTL_MS
              || !Array.isArray(targets)
              ? clean
              : {
                ...clean,
                [winId]: {
                  updatedAt,
                  targets: targets.filter((t): t is string => typeof t === 'string' && t.length > 0),
                },
              };
          }, {});
      })();
    } catch {
      return {};
    }
  })();
}

function writeRegistrySnapshot(
  storage: RegistryStorage | null | undefined,
  snapshot: ActiveWindowRegistrySnapshot,
) {
  !storage ? undefined : (() => {
    try {
      Object.keys(snapshot).length === 0
        ? storage.removeItem(MAC_ACTIVE_WINDOW_TARGETS_STORAGE_KEY)
        : storage.setItem(MAC_ACTIVE_WINDOW_TARGETS_STORAGE_KEY, JSON.stringify(snapshot));
    } catch {
      // Best-effort cross-window registry; ignore storage quota errors.
    }
  })();
}

export function hasOtherLiveMacWindows(
  currentWindowId: string,
  storage: RegistryStorage | null = resolveDefaultBrowserStorage(),
  nowMs = Date.now(),
): boolean {
  const snapshot = readRegistrySnapshot(storage, nowMs);
  return Object.keys(snapshot).some((id) => id !== currentWindowId);
}

export function readOtherActiveWindowTargets(
  currentWindowId: string,
  storage: RegistryStorage | null = resolveDefaultBrowserStorage(),
  nowMs = Date.now(),
): Set<string> {
  const snapshot = readRegistrySnapshot(storage, nowMs);
  const active = new Set<string>();
  Object.entries(snapshot).forEach(([winId, entry]) => {
    winId === currentWindowId ? undefined : entry.targets.forEach((key) => {
      active.add(key);
    });
  });
  return active;
}

export function registerActiveWindowTargets(
  windowId: string,
  targets: string[],
  storage: RegistryStorage | null = resolveDefaultBrowserStorage(),
  nowMs = Date.now(),
): void {
  const snapshot = readRegistrySnapshot(storage, nowMs);
  snapshot[windowId] = {
    updatedAt: nowMs,
    targets: Array.from(new Set(targets)),
  };
  writeRegistrySnapshot(storage, snapshot);
}

export function unregisterActiveWindowTargets(
  windowId: string,
  storage: RegistryStorage | null = resolveDefaultBrowserStorage(),
  nowMs = Date.now(),
): void {
  const snapshot = readRegistrySnapshot(storage, nowMs);
  windowId in snapshot ? (() => {
    delete snapshot[windowId];
    writeRegistrySnapshot(storage, snapshot);
  })() : undefined;
}
