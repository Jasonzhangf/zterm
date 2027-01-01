import { MAC_WINDOW_INITIAL_RESTORE_POLICY_RULES } from './window-instance-guard.tables.generated';
// @policy-table
import { resolveDefaultBrowserStorage, type Host } from '@zterm/shared';
import { evalV3ChipCold } from '@zterm/shared/chips/v3-chip-wasm';
import { resolveMacRemoteStreamSourceKind } from '../../operators/mac-source-policy';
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

function evalWs<TRes>(req: Record<string, unknown>): TRes {
  return evalV3ChipCold<Record<string, unknown>, TRes>('mac_workspace_eval', req);
}

export function resolveMacWindowInitialRestorePolicy(
  input: MacWindowInitialRestoreInput,
): MacWindowInitialRestorePolicy {
  return evalWs<{ policy: MacWindowInitialRestorePolicy }>({
    op: 'window-restore-policy',
    ...input,
    hasLastSessionTabs: Boolean(input.hasLastSessionTabs),
  }).policy;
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

export function buildRemoteStreamInstanceTargetKey(
  tab: RemoteStreamTargetTab,
  hosts: Host[],
): string | null {
  const isRemoteStream = tab.kind === 'remote-stream';
  const sourceKind = resolveMacRemoteStreamSourceKind(tab as MacWorkbenchTab);
  const persistedHostId = tab.persistedHostId?.trim() || '';
  const target = (isRemoteStream && !persistedHostId && resolveTabTarget(tab as MacWorkbenchTab, hosts)) || null;
  const req: Record<string, unknown> = {
    op: 'remote-stream-instance-key',
    isRemoteStream,
    persistedHostId,
    daemonHostId: target?.daemonHostId?.trim() || '',
    relayHostId: target?.relayHostId?.trim() || '',
    bridgeHost: target?.bridgeHost || '',
    bridgePort: target?.bridgePort ?? 0,
    sourceKind,
  };
  return evalWs<{ key: string | null }>(req).key;
}

function collectAllTabs(workbench: MacWorkbenchState): MacWorkbenchTab[] {
  const { appTabs } = ensureAppTabs(workbench);
  function addPaneTabs(acc: MacWorkbenchTab[], pane: { tabs: MacWorkbenchTab[] }): MacWorkbenchTab[] {
    return acc.concat(pane.tabs);
  }
  function addAppTabTabs(acc: MacWorkbenchTab[], appTab: { workspace: { panes: { tabs: MacWorkbenchTab[] }[] } }): MacWorkbenchTab[] {
    return appTab.workspace.panes.reduce(addPaneTabs, acc);
  }
  return appTabs.reduce(addAppTabTabs, []);
}

export function collectActiveWindowTargetKeys(
  workbench: MacWorkbenchState,
  hosts: Host[],
  pausedTabIds: ReadonlySet<string>,
): string[] {
  const keys = new Set<string>();
  function visitTab(tab: MacWorkbenchTab): void {
    const key = (tab.kind === 'remote-stream' && !pausedTabIds.has(tab.id) && buildRemoteStreamInstanceTargetKey(tab, hosts)) || '';
    const add = key && keys.add(key);
    void add;
  }
  collectAllTabs(workbench).forEach(visitTab);
  return Array.from(keys);
}

export function collectPausedDuplicateStreamTabIds(
  workbench: MacWorkbenchState,
  hosts: Host[],
  otherActiveTargets: ReadonlySet<string>,
): Set<string> {
  const paused = new Set<string>();
  function visitTab(tab: MacWorkbenchTab): void {
    const key = (tab.kind === 'remote-stream' && buildRemoteStreamInstanceTargetKey(tab, hosts)) || '';
    const add = key && otherActiveTargets.has(key) && paused.add(tab.id);
    void add;
  }
  const run = otherActiveTargets.size > 0 && collectAllTabs(workbench).forEach(visitTab);
  void run;
  return paused;
}

type RegistryStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

function collectNonEmptyStrings(acc: string[], item: unknown): string[] {
  const push = isNonEmptyString(item) && acc.push(item);
  void push;
  return acc;
}

function parseRegistryEntries(raw: string, nowMs: number): ActiveWindowRegistrySnapshot {
  const parsed = JSON.parse(raw) as Record<string, unknown>;
  function foldEntry(clean: ActiveWindowRegistrySnapshot, pair: [string, unknown]): ActiveWindowRegistrySnapshot {
    const [winId, entry] = pair;
    const typedEntry = ((entry && typeof entry === 'object' && entry) || null) as ActiveWindowRegistryEntry | null;
    const updatedAt = Number(typedEntry?.updatedAt);
    const finiteUpdated = Number.isFinite(updatedAt);
    const fresh = finiteUpdated && evalWs<{ fresh: boolean }>({
      op: 'is-registry-entry-fresh',
      updatedAtMs: updatedAt,
      nowMs,
    }).fresh;
    const targets = typedEntry?.targets;
    const valid = Boolean(typedEntry && fresh && Array.isArray(targets));
    const cleanedTargets = (valid && (targets as unknown[]).reduce(collectNonEmptyStrings, [])) || [];
    const next = (valid && { ...clean, [winId]: { updatedAt, targets: cleanedTargets } }) || clean;
    return next;
  }
  return (parsed && typeof parsed === 'object' && Object.entries(parsed).reduce(foldEntry, {})) || {};
}

function readRegistrySnapshot(
  storage: RegistryStorage | null | undefined,
  nowMs: number,
): ActiveWindowRegistrySnapshot {
  try {
    const raw = storage?.getItem(MAC_ACTIVE_WINDOW_TARGETS_STORAGE_KEY) ?? null;
    return (raw && parseRegistryEntries(raw, nowMs)) || {};
  } catch {
    return {};
  }
}

function writeRegistrySnapshot(
  storage: RegistryStorage | null | undefined,
  snapshot: ActiveWindowRegistrySnapshot,
) {
  function persist(target: RegistryStorage): void {
    try {
      const empty = Object.keys(snapshot).length === 0;
      const rm = empty && target.removeItem(MAC_ACTIVE_WINDOW_TARGETS_STORAGE_KEY);
      const put = !empty && target.setItem(MAC_ACTIVE_WINDOW_TARGETS_STORAGE_KEY, JSON.stringify(snapshot));
      void rm;
      void put;
    } catch {
      // Best-effort cross-window registry; ignore storage quota errors.
    }
  }
  const run = storage && persist(storage);
  void run;
}

export function hasOtherLiveMacWindows(
  currentWindowId: string,
  storage: RegistryStorage | null = resolveDefaultBrowserStorage(),
  nowMs = Date.now(),
): boolean {
  const snapshot = readRegistrySnapshot(storage, nowMs);
  function checkOther(found: boolean, id: string): boolean {
    return found || id !== currentWindowId;
  }
  return Object.keys(snapshot).reduce(checkOther, false);
}

export function readOtherActiveWindowTargets(
  currentWindowId: string,
  storage: RegistryStorage | null = resolveDefaultBrowserStorage(),
  nowMs = Date.now(),
): Set<string> {
  const snapshot = readRegistrySnapshot(storage, nowMs);
  const active = new Set<string>();
  function addKey(key: string): void {
    active.add(key);
  }
  function visitEntry(pair: [string, ActiveWindowRegistryEntry]): void {
    const [winId, entry] = pair;
    const run = winId !== currentWindowId && entry.targets.forEach(addKey);
    void run;
  }
  Object.entries(snapshot).forEach(visitEntry);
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
  const snapshot = (targetKey && readRegistrySnapshot(storage, nowMs)) || null;
  function pickMatch(found: string | null, pair: [string, ActiveWindowRegistryEntry]): string | null {
    const [winId, entry] = pair;
    const isOther = winId !== currentWindowId;
    const isLive = !liveWindowIds || liveWindowIds.size === 0 || liveWindowIds.has(winId);
    const matched = isOther && isLive && Boolean(targetKey && entry.targets.includes(targetKey));
    return found || ((matched && winId) || null);
  }
  return (snapshot && Object.entries(snapshot).reduce(pickMatch, null)) || null;
}

export function buildHostFullscreenIdentityKey(
  host: Pick<Host, 'id' | 'daemonHostId' | 'relayHostId' | 'bridgeHost' | 'bridgePort'>,
): string {
  return evalWs<{ key: string }>({
    op: 'host-fullscreen-identity-key',
    hostId: host.id?.trim() || '',
    daemonHostId: host.daemonHostId?.trim() || '',
    relayHostId: host.relayHostId?.trim() || '',
    bridgeHost: host.bridgeHost || '',
    bridgePort: host.bridgePort ?? 0,
  }).key;
}

export function tabMatchesHostIdentity(
  tab: MacWorkbenchTab,
  host: Host,
  hosts: Host[],
): boolean {
  const target = resolveTabTarget(tab, hosts);
  return evalWs<{ matches: boolean }>({
    op: 'tab-matches-host-identity',
    tabPersistedId: tab.persistedHostId?.trim() || '',
    hostId: host.id?.trim() || '',
    tabDaemonId: target?.daemonHostId?.trim() || '',
    hostDaemonId: host.daemonHostId?.trim() || '',
    tabRelayId: target?.relayHostId?.trim() || '',
    hostRelayId: host.relayHostId?.trim() || '',
    tabBridgeHost: target?.bridgeHost || '',
    tabBridgePort: target?.bridgePort ?? -1,
    hostBridgeHost: host.bridgeHost || '',
    hostBridgePort: host.bridgePort ?? -2,
  }).matches;
}

export function findExistingFullscreenTabInWorkbench(
  workbench: MacWorkbenchState,
  host: Host,
  hosts: Host[],
  excludePaneId?: string,
): { appTabId: string; paneId: string; tabId: string } | null {
  type FoundMatch = { appTabId: string; paneId: string; tabId: string } | null;
  const { appTabs } = ensureAppTabs(workbench);
  function scanAppTab(found: FoundMatch, appTab: (typeof appTabs)[number]): FoundMatch {
    function scanPane(paneFound: FoundMatch, pane: (typeof appTab.workspace.panes)[number]): FoundMatch {
      const skipped = Boolean(excludePaneId && pane.id === excludePaneId);
      function scanTab(tabFound: FoundMatch, candidate: MacWorkbenchTab): FoundMatch {
        const hit = candidate.kind === 'remote-stream'
          && resolveMacRemoteStreamSourceKind(candidate) === 'fullscreen'
          && tabMatchesHostIdentity(candidate, host, hosts);
        return tabFound || ((hit && { appTabId: appTab.id, paneId: pane.id, tabId: candidate.id }) || null);
      }
      return paneFound || ((!skipped && pane.tabs.reduce(scanTab, null)) || null);
    }
    return found || appTab.workspace.panes.reduce(scanPane, null);
  }
  return appTabs.reduce(scanAppTab, null);
}

export function isEmptySinglePaneAppTab(
  appTab: { workspace: { panes: ReadonlyArray<{ tabs: ReadonlyArray<Pick<MacWorkbenchTab, 'kind'>> }> } },
): boolean {
  function checkEmpty(allEmpty: boolean, tab: Pick<MacWorkbenchTab, 'kind'>): boolean {
    return allEmpty && tab.kind === 'empty';
  }
  const firstPane = appTab.workspace.panes[0];
  const allTabsEmpty = Boolean(firstPane && firstPane.tabs.reduce(checkEmpty, true));
  return evalWs<{ empty: boolean }>({
    op: 'is-empty-single-pane-tab',
    paneCount: appTab.workspace.panes.length,
    allTabsEmpty,
  }).empty;
}

export { MAC_WINDOW_INITIAL_RESTORE_POLICY_RULES };
