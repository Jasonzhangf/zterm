import { MAC_WINDOW_INITIAL_RESTORE_POLICY_RULES } from './window-instance-guard.tables.generated';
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

type RemoteStreamTargetTab = Pick<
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
>;

function resolveRemoteStreamKey(tab: RemoteStreamTargetTab, hosts: Host[]): string | null {
  const sourceKind = resolveMacRemoteStreamSourceKind(tab as MacWorkbenchTab);
  const persistedHostId = tab.persistedHostId?.trim();
  const target = persistedHostId ? null : resolveTabTarget(tab as MacWorkbenchTab, hosts);
  const daemonHostId = target?.daemonHostId?.trim();
  const relayHostId = target?.relayHostId?.trim();
  return persistedHostId
    ? 'remote-stream:' + persistedHostId + ':' + sourceKind
    : !target
      ? null
      : daemonHostId
        ? 'remote-stream:daemon:' + daemonHostId + ':' + sourceKind
        : relayHostId
          ? 'remote-stream:relay:' + relayHostId + ':' + sourceKind
          : 'remote-stream:' + target.bridgeHost + ':' + String(target.bridgePort) + ':' + sourceKind;
}

export function buildRemoteStreamInstanceTargetKey(
  tab: RemoteStreamTargetTab,
  hosts: Host[],
): string | null {
  if (tab.kind !== 'remote-stream') return null;
  return resolveRemoteStreamKey(tab, hosts);
}

export function collectActiveWindowTargetKeys(
  workbench: MacWorkbenchState,
  hosts: Host[],
  pausedTabIds: ReadonlySet<string>,
): string[] {
  const { appTabs } = ensureAppTabs(workbench);
  return Array.from(new Set(
    appTabs
      .flatMap((appTab) => appTab.workspace.panes)
      .flatMap((pane) => pane.tabs)
      .filter((tab) => tab.kind === 'remote-stream' && !pausedTabIds.has(tab.id))
      .map((tab) => buildRemoteStreamInstanceTargetKey(tab, hosts))
      .filter((key): key is string => Boolean(key)),
  ));
}

export function collectPausedDuplicateStreamTabIds(
  workbench: MacWorkbenchState,
  hosts: Host[],
  otherActiveTargets: ReadonlySet<string>,
): Set<string> {
  const { appTabs } = ensureAppTabs(workbench);
  return otherActiveTargets.size === 0
    ? new Set()
    : new Set(
        appTabs
          .flatMap((appTab) => appTab.workspace.panes)
          .flatMap((pane) => pane.tabs)
          .filter((tab) => {
            const key = tab.kind === 'remote-stream' ? buildRemoteStreamInstanceTargetKey(tab, hosts) : null;
            return Boolean(key && otherActiveTargets.has(key));
          })
          .map((tab) => tab.id),
      );
}

type RegistryStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

function parseRegistryEntries(raw: string, nowMs: number): ActiveWindowRegistrySnapshot {
  const parsed = JSON.parse(raw) as Record<string, unknown>;
  return !parsed || typeof parsed !== 'object'
    ? {}
    : Object.entries(parsed).reduce<ActiveWindowRegistrySnapshot>((clean, [winId, entry]) => {
        const typedEntry = entry && typeof entry === 'object' ? (entry as ActiveWindowRegistryEntry) : null;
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
}

function readRegistrySnapshot(
  storage: RegistryStorage | null | undefined,
  nowMs: number,
): ActiveWindowRegistrySnapshot {
  try {
    const raw = storage?.getItem(MAC_ACTIVE_WINDOW_TARGETS_STORAGE_KEY) ?? null;
    return raw ? parseRegistryEntries(raw, nowMs) : {};
  } catch {
    return {};
  }
}

function writeRegistrySnapshot(
  storage: RegistryStorage | null | undefined,
  snapshot: ActiveWindowRegistrySnapshot,
) {
  const persist = (target: RegistryStorage) => {
    try {
      const action = Object.keys(snapshot).length === 0
        ? () => target.removeItem(MAC_ACTIVE_WINDOW_TARGETS_STORAGE_KEY)
        : () => target.setItem(MAC_ACTIVE_WINDOW_TARGETS_STORAGE_KEY, JSON.stringify(snapshot));
      action();
    } catch {
      // Best-effort cross-window registry; ignore storage quota errors.
    }
  };
  const step = storage ? () => persist(storage) : () => undefined;
  step();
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
  const exists = windowId in snapshot;
  void (exists && delete snapshot[windowId]);
  void (exists && writeRegistrySnapshot(storage, snapshot));
}

export function findOtherActiveWindowForTarget(
  currentWindowId: string,
  targetKey: string | null,
  liveWindowIds?: ReadonlySet<string> | null,
  storage: RegistryStorage | null = resolveDefaultBrowserStorage(),
  nowMs = Date.now(),
): string | null {
  const snapshot = targetKey ? readRegistrySnapshot(storage, nowMs) : null;
  const match = snapshot ? Object.entries(snapshot).find(([winId, entry]) => {
    const isOther = winId !== currentWindowId;
    const isLive = !liveWindowIds || liveWindowIds.size === 0 || liveWindowIds.has(winId);
    return isOther && isLive && entry.targets.includes(targetKey!);
  }) : undefined;
  return match ? match[0] : null;
}

export function buildHostFullscreenIdentityKey(
  host: Pick<Host, 'id' | 'daemonHostId' | 'relayHostId' | 'bridgeHost' | 'bridgePort'>,
): string {
  const daemonHostId = host.daemonHostId?.trim();
  const relayHostId = host.relayHostId?.trim();
  return daemonHostId
    ? `daemon:${daemonHostId}`
    : relayHostId
      ? `relay:${relayHostId}`
      : host.id?.trim()
        ? `id:${host.id.trim()}`
        : `endpoint:${host.bridgeHost}:${host.bridgePort}`;
}

export function tabMatchesHostIdentity(
  tab: MacWorkbenchTab,
  host: Host,
  hosts: Host[],
): boolean {
  const target = resolveTabTarget(tab, hosts);
  const tabPersistedId = tab.persistedHostId?.trim();
  const hostId = host.id?.trim();
  const tabDaemonId = target?.daemonHostId?.trim();
  const hostDaemonId = host.daemonHostId?.trim();
  const tabRelayId = target?.relayHostId?.trim();
  const hostRelayId = host.relayHostId?.trim();
  return Boolean(
    (tabPersistedId && hostId && tabPersistedId === hostId)
    || (tabDaemonId && hostDaemonId && tabDaemonId === hostDaemonId)
    || (tabRelayId && hostRelayId && tabRelayId === hostRelayId)
    || (target && target.bridgeHost === host.bridgeHost && target.bridgePort === host.bridgePort),
  );
}

export function findExistingFullscreenTabInWorkbench(
  workbench: MacWorkbenchState,
  host: Host,
  hosts: Host[],
  excludePaneId?: string,
): { appTabId: string; paneId: string; tabId: string } | null {
  const { appTabs } = ensureAppTabs(workbench);
  const match = appTabs.reduce<{ appTabId: string; paneId: string; tabId: string } | null>((found, appTab) => found ?? appTab.workspace.panes.reduce<{ appTabId: string; paneId: string; tabId: string } | null>((paneFound, pane) => paneFound ?? ((excludePaneId && pane.id === excludePaneId)
        ? null
        : (() => {
            const tab = pane.tabs.find(
              (candidate) => candidate.kind === 'remote-stream'
                && resolveMacRemoteStreamSourceKind(candidate) === 'fullscreen'
                && tabMatchesHostIdentity(candidate, host, hosts),
            );
            return tab ? { appTabId: appTab.id, paneId: pane.id, tabId: tab.id } : null;
          })()), null), null);
  return match;
}

export function isEmptySinglePaneAppTab(
  appTab: { workspace: { panes: ReadonlyArray<{ tabs: ReadonlyArray<Pick<MacWorkbenchTab, 'kind'>> }> } },
): boolean {
  return appTab.workspace.panes.length === 1
    && appTab.workspace.panes[0]!.tabs.every((tab) => tab.kind === 'empty');
}

export { MAC_WINDOW_INITIAL_RESTORE_POLICY_RULES };
