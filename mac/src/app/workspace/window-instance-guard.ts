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
  if (tab.kind !== 'remote-stream') return null;
  const sourceKind = resolveMacRemoteStreamSourceKind(tab);
  if (tab.persistedHostId?.trim()) {
    return `remote-stream:${tab.persistedHostId.trim()}:${sourceKind}`;
  }
  const target = resolveTabTarget(tab as MacWorkbenchTab, hosts);
  if (!target) return null;
  if (target.daemonHostId?.trim()) {
    return `remote-stream:daemon:${target.daemonHostId.trim()}:${sourceKind}`;
  }
  if (target.relayHostId?.trim()) {
    return `remote-stream:relay:${target.relayHostId.trim()}:${sourceKind}`;
  }
  return `remote-stream:${target.bridgeHost}:${target.bridgePort}:${sourceKind}`;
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
        if (tab.kind !== 'remote-stream' || pausedTabIds.has(tab.id)) continue;
        const key = buildRemoteStreamInstanceTargetKey(tab, hosts);
        if (key) {
          keys.add(key);
        }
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
  if (otherActiveTargets.size === 0) return paused;
  const { appTabs } = ensureAppTabs(workbench);
  for (const appTab of appTabs) {
    for (const pane of appTab.workspace.panes) {
      for (const tab of pane.tabs) {
        if (tab.kind !== 'remote-stream') continue;
        const key = buildRemoteStreamInstanceTargetKey(tab, hosts);
        if (key && otherActiveTargets.has(key)) {
          paused.add(tab.id);
        }
      }
    }
  }
  return paused;
}

type RegistryStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

function readRegistrySnapshot(
  storage: RegistryStorage | null | undefined,
  nowMs: number,
): ActiveWindowRegistrySnapshot {
  if (!storage) return {};
  try {
    const raw = storage.getItem(MAC_ACTIVE_WINDOW_TARGETS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object') return {};
    const clean: ActiveWindowRegistrySnapshot = {};
    for (const [winId, entry] of Object.entries(parsed)) {
      if (!entry || typeof entry !== 'object') continue;
      const updatedAt = Number((entry as ActiveWindowRegistryEntry).updatedAt);
      const targets = (entry as ActiveWindowRegistryEntry).targets;
      if (
        !Number.isFinite(updatedAt)
        || nowMs - updatedAt > MAC_ACTIVE_WINDOW_HEARTBEAT_TTL_MS
        || !Array.isArray(targets)
      ) {
        continue;
      }
      clean[winId] = {
        updatedAt,
        targets: targets.filter((t): t is string => typeof t === 'string' && t.length > 0),
      };
    }
    return clean;
  } catch {
    return {};
  }
}

function writeRegistrySnapshot(
  storage: RegistryStorage | null | undefined,
  snapshot: ActiveWindowRegistrySnapshot,
) {
  if (!storage) return;
  try {
    if (Object.keys(snapshot).length === 0) {
      storage.removeItem(MAC_ACTIVE_WINDOW_TARGETS_STORAGE_KEY);
    } else {
      storage.setItem(MAC_ACTIVE_WINDOW_TARGETS_STORAGE_KEY, JSON.stringify(snapshot));
    }
  } catch {
    // Best-effort cross-window registry; ignore storage quota errors.
  }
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
  for (const [winId, entry] of Object.entries(snapshot)) {
    if (winId === currentWindowId) continue;
    for (const key of entry.targets) {
      active.add(key);
    }
  }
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
  if (!(windowId in snapshot)) return;
  delete snapshot[windowId];
  writeRegistrySnapshot(storage, snapshot);
}
