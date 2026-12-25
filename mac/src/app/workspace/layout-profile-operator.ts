import { MAC_LOCAL_PROFILE_RESTORE_RULES } from './layout-profile-operator.tables.generated';
// @policy-table
import {
  createStorageSchemaTable,
  resolveDefaultBrowserStorage,
  type Host,
  type StorageLike,
  type SplitTreeNode,
  type WorkspacePane,
} from '@zterm/shared';
import { decideWorkspaceExact } from '@zterm/shared/workspace/workspace-policy-wasm';
import type { ShellThemeMode } from '@zterm/shared/react/shell-palette';
import {
  planDesktopGroupArrangement,
  type DesktopPresentationArrangement,
  type LocalSyncedLayoutBinding,
} from '@zterm/shared/workspace/synced-layout';
import {
  ensureAppTabs,
  resolveTabTarget,
  type MacWorkbenchState,
  type MacWorkbenchTab,
} from '../workbench';

export type MacAppTab = NonNullable<MacWorkbenchState['appTabs']>[number];

export type MacStartupRestoreMode = 'prompt' | 'auto' | 'manual';

export interface MacLayoutProfile {
  id: string;
  name: string;
  updatedAt: number;
  isDefault?: boolean;
  appTabs: MacAppTab[];
  activeAppTabId: string;
  presentation?: DesktopPresentationArrangement;
  syncBinding?: LocalSyncedLayoutBinding;
}

export interface MacAppPreferences {
  startupRestoreMode: MacStartupRestoreMode;
  autoRestoreTui: boolean;
  autoRestoreStream: boolean;
  /** Per-item remembered selection keyed by `${kind}:${hostEndpoint}:${sessionOrTitle}` */
  itemAutoRestore: Record<string, boolean>;
  /** Signature of restorable items when user last confirmed; unchanged layout skips prompt automatically */
  lastConfirmedLayoutSignature: string | null;
  defaultProfileId: string | null;
  themeMode: ShellThemeMode;
}

export interface MacRestorableItem {
  key: string;
  appTabId: string;
  appTabTitle: string;
  paneId: string;
  tabId: string;
  kind: 'connection' | 'remote-stream';
  title: string;
  hostLabel: string;
  defaultChecked: boolean;
}

export const MAC_LAYOUT_PROFILES_STORAGE_KEY = 'zterm:mac-layout-profiles:v1';
export const LEGACY_MAC_APP_PREFERENCES_STORAGE_KEY = 'zterm:mac-app-preferences:v1';
export const MAC_APP_PREFERENCES_STORAGE_KEY = 'zterm:mac-app-preferences:v2';

export const DEFAULT_MAC_APP_PREFERENCES: MacAppPreferences = {
  startupRestoreMode: 'auto',
  autoRestoreTui: true,
  autoRestoreStream: true,
  itemAutoRestore: {},
  lastConfirmedLayoutSignature: null,
  defaultProfileId: null,
  themeMode: 'system',
};

export const MAC_WORKSPACE_LAYOUT_STORAGE_TABLE = createStorageSchemaTable({
  appPreferences: {
    kind: 'custom',
    key: MAC_APP_PREFERENCES_STORAGE_KEY,
    fallback: DEFAULT_MAC_APP_PREFERENCES,
    parse: (raw): MacAppPreferences => (!raw) ? (DEFAULT_MAC_APP_PREFERENCES) : (() => {
const parsed = JSON.parse(raw) as Partial<MacAppPreferences>;
const mode = parsed.startupRestoreMode;
const themeMode = parsed.themeMode;
return {
        startupRestoreMode: mode === 'auto' || mode === 'manual' || mode === 'prompt' ? mode : 'auto',
        autoRestoreTui: typeof parsed.autoRestoreTui === 'boolean' ? parsed.autoRestoreTui : true,
        autoRestoreStream: typeof parsed.autoRestoreStream === 'boolean' ? parsed.autoRestoreStream : true,
        itemAutoRestore: parsed.itemAutoRestore && typeof parsed.itemAutoRestore === 'object' ? { ...parsed.itemAutoRestore } : {},
        lastConfirmedLayoutSignature: typeof parsed.lastConfirmedLayoutSignature === 'string' ? parsed.lastConfirmedLayoutSignature : null,
        defaultProfileId: typeof parsed.defaultProfileId === 'string' ? parsed.defaultProfileId : null,
        themeMode: themeMode === 'light' || themeMode === 'black' || themeMode === 'system' ? themeMode : 'system',
      };
})(),
    serialize: (value) => JSON.stringify(value),
  },
  layoutProfiles: {
    kind: 'custom',
    key: MAC_LAYOUT_PROFILES_STORAGE_KEY,
    fallback: [] as MacLayoutProfile[],
    parse: (raw): MacLayoutProfile[] => (!raw) ? ([]) : (() => {
const parsed = JSON.parse(raw) as unknown;
return (!Array.isArray(parsed)) ? ([]) : (parsed.filter(
        (item): item is MacLayoutProfile =>
          Boolean(item && typeof item === 'object' && typeof (item as MacLayoutProfile).id === 'string' && Array.isArray((item as MacLayoutProfile).appTabs)),
      ));
})(),
    serialize: (value) => JSON.stringify(value),
  },
});

function migrateLegacyMacAppPreferences(raw: string): MacAppPreferences {
  try {
    const parsedV1 = JSON.parse(raw) as Partial<MacAppPreferences>;
    const themeMode = parsedV1.themeMode;
    return {
      startupRestoreMode: parsedV1.startupRestoreMode === 'manual' ? 'manual' : 'auto',
      autoRestoreTui: typeof parsedV1.autoRestoreTui === 'boolean' ? parsedV1.autoRestoreTui : true,
      autoRestoreStream: true,
      itemAutoRestore: parsedV1.itemAutoRestore && typeof parsedV1.itemAutoRestore === 'object'
        ? { ...parsedV1.itemAutoRestore }
        : {},
      lastConfirmedLayoutSignature: typeof parsedV1.lastConfirmedLayoutSignature === 'string'
        ? parsedV1.lastConfirmedLayoutSignature
        : null,
      defaultProfileId: typeof parsedV1.defaultProfileId === 'string' ? parsedV1.defaultProfileId : null,
      themeMode: themeMode === 'light' || themeMode === 'black' || themeMode === 'system' ? themeMode : 'system',
    };
  } catch {
    return DEFAULT_MAC_APP_PREFERENCES;
  }
}

export function loadMacAppPreferences(storage?: StorageLike | null): MacAppPreferences {
  const targetStorage = storage === undefined
    ? resolveDefaultBrowserStorage()
    : storage;
  const rawV2 = targetStorage?.getItem(MAC_APP_PREFERENCES_STORAGE_KEY) ?? null;
  const rawV1 = rawV2 === null ? (targetStorage?.getItem(LEGACY_MAC_APP_PREFERENCES_STORAGE_KEY) ?? null) : null;
  const loaded = rawV2 === null && rawV1 !== null
    ? migrateLegacyMacAppPreferences(rawV1)
    : MAC_WORKSPACE_LAYOUT_STORAGE_TABLE.appPreferences.read(storage);
  ((rawV2 === null && rawV1 !== null && targetStorage) ? (() => {
    saveMacAppPreferences(loaded, targetStorage);
  })() : undefined);
  return { ...loaded, itemAutoRestore: { ...loaded.itemAutoRestore } };
}

export function saveMacAppPreferences(prefs: MacAppPreferences, storage?: StorageLike | null): void {
  MAC_WORKSPACE_LAYOUT_STORAGE_TABLE.appPreferences.write(prefs, storage);
}

export function loadMacLayoutProfiles(storage?: StorageLike | null): MacLayoutProfile[] {
  return [...MAC_WORKSPACE_LAYOUT_STORAGE_TABLE.layoutProfiles.read(storage)];
}

export function saveMacLayoutProfiles(profiles: MacLayoutProfile[], storage?: StorageLike | null): void {
  MAC_WORKSPACE_LAYOUT_STORAGE_TABLE.layoutProfiles.write(profiles, storage);
}

export interface MacLocalProfileRestoreRule {
  readonly explicitLocalRestore: boolean;
  readonly unpauseAllTabs: boolean;
}


export function shouldUnpauseAllOnLocalProfileRestore(explicitLocalRestore: boolean): boolean {
  return decideWorkspaceExact(MAC_LOCAL_PROFILE_RESTORE_RULES, { explicitLocalRestore }).unpauseAllTabs;
}

export interface MacLayoutProfileSummary {
  readonly hostLabels: string[];
  readonly paneCount: number;
  readonly streamCount: number;
  readonly tuiCount: number;
  readonly summaryText: string;
}

export function summarizeMacLayoutProfile(
  profile: MacLayoutProfile,
  hosts: readonly Host[],
): MacLayoutProfileSummary {
  const hostSet = new Set<string>();
  let paneCount = 0;
  let streamCount = 0;
  let tuiCount = 0;
  for (const appTab of profile.appTabs) for (const pane of appTab.workspace.panes) {
      paneCount += 1;
      __policyT1: for (const tab of pane.tabs) {
        ((tab.kind === 'remote-stream') ? (() => { streamCount += 1; })() : (() => { ((tab.kind === 'connection' || tab.kind === 'local-tmux') ? (() => { tuiCount += 1; })() : undefined); })());
        for (let __policyOnce2 = (tab.kind === 'local-tmux') ? 1 : 0; __policyOnce2-- > 0;) {
          hostSet.add('本机');
          continue __policyT1;
        }
        const resolved = resolveTabTarget(tab, [...hosts]);
        const matchedHost = tab.persistedHostId
          ? hosts.find((h) => h.id === tab.persistedHostId)
          : undefined;
        const label = (matchedHost?.name || resolved?.name || resolved?.bridgeHost || '').trim();
        ((label) ? (() => { hostSet.add(label); })() : undefined);
      }
    }
  const hostLabels = Array.from(hostSet);
  const parts: string[] = [];
  ((hostLabels.length > 0) ? (() => { parts.push(hostLabels.join(' + ')); })() : undefined);
  ((paneCount > 0) ? (() => { parts.push(`${paneCount} 窗`); })() : undefined);
  ((streamCount > 0) ? (() => { parts.push(`${streamCount} 串流`); })() : undefined);
  ((tuiCount > 0) ? (() => { parts.push(`${tuiCount} TUI`); })() : undefined);
  return {
    hostLabels,
    paneCount,
    streamCount,
    tuiCount,
    summaryText: parts.join(' · ') || '空工作区',
  };
}

function cloneAppTabsForSnapshot(appTabs: MacAppTab[]): MacAppTab[] {
  return JSON.parse(JSON.stringify(appTabs)) as MacAppTab[];
}

export function upsertMacLayoutProfile(
  profiles: MacLayoutProfile[],
  name: string,
  workbench: MacWorkbenchState,
  options?: {
    id?: string;
    setAsDefault?: boolean;
    presentation?: DesktopPresentationArrangement;
    syncBinding?: LocalSyncedLayoutBinding;
  },
): { profiles: MacLayoutProfile[]; saved: MacLayoutProfile } {
  const trimmed = name.trim() || `布局 ${profiles.length + 1}`;
  const synced = ensureAppTabs(workbench);
  const existingIndex = options?.id
    ? profiles.findIndex((p) => p.id === options.id)
    : profiles.findIndex((p) => p.name === trimmed);
  const existing = existingIndex >= 0 ? profiles[existingIndex] : undefined;
  const id = existing
    ? existing.id
    : `profile-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const isDefault = options?.setAsDefault ?? (existing ? Boolean(existing.isDefault) : profiles.length === 0);
  const presentation = options?.presentation ?? existing?.presentation;
  const syncBinding = options?.syncBinding ?? existing?.syncBinding;
  const saved: MacLayoutProfile = {
    id,
    name: trimmed,
    updatedAt: Date.now(),
    isDefault,
    appTabs: cloneAppTabsForSnapshot(synced.appTabs),
    activeAppTabId: synced.activeAppTabId,
    ...(presentation ? { presentation } : {}),
    ...(syncBinding ? { syncBinding } : {}),
  };
  const next = existingIndex >= 0
    ? profiles.map((p, idx) => (idx === existingIndex ? saved : isDefault ? { ...p, isDefault: false } : p))
    : [...profiles.map((p) => (isDefault ? { ...p, isDefault: false } : p)), saved];
  return { profiles: next, saved };
}

export function renameMacLayoutProfile(
  profiles: MacLayoutProfile[],
  profileId: string,
  rawName: string,
): { profiles: MacLayoutProfile[]; renamed: MacLayoutProfile } {
const nextName = rawName.trim();
return (!nextName) ? (() => {
    throw new Error('请输入有效的布局名称');
  })() : (() => {
const target = profiles.find((p) => p.id === profileId);
return (!target) ? (() => {
    throw new Error('未找到需要重命名的布局');
  })() : (() => {
const duplicate = profiles.find(
    (p) => p.id !== profileId && p.name.trim().toLowerCase() === nextName.toLowerCase(),
  );
return (duplicate) ? (() => {
    throw new Error(`已存在同名布局：${duplicate.name}`);
  })() : (() => {
const renamed: MacLayoutProfile = {
    ...target,
    name: nextName,
    updatedAt: Date.now(),
  };
return {
    profiles: profiles.map((p) => (p.id === profileId ? renamed : p)),
    renamed,
  };
})();
})();
})();
}

export function updateMacLayoutProfilePresentation(
  profiles: MacLayoutProfile[],
  profileId: string,
  presentation: DesktopPresentationArrangement,
): MacLayoutProfile[] {
  return profiles.map((p) =>
    p.id === profileId ? { ...p, presentation, updatedAt: Date.now() } : p,
  );
}

export function updateMacLayoutProfileSyncBinding(
  profiles: MacLayoutProfile[],
  profileId: string,
  syncBinding: LocalSyncedLayoutBinding | undefined,
): MacLayoutProfile[] {
  return profiles.map((p) => (p.id !== profileId) ? (p) : (() => {
const next: MacLayoutProfile = { ...p };
((syncBinding) ? (() => { next.syncBinding = syncBinding; })() : (() => { delete next.syncBinding; })());
return next;
})());
}

export function deleteMacLayoutProfile(profiles: MacLayoutProfile[], profileId: string): MacLayoutProfile[] {
const remaining = profiles.filter((p) => p.id !== profileId);
return (remaining.length > 0 && !remaining.some((p) => p.isDefault)) ? (remaining.map((p, idx) => (idx === 0 ? { ...p, isDefault: true } : p))) : (remaining);
}

export function setDefaultMacLayoutProfile(profiles: MacLayoutProfile[], profileId: string): MacLayoutProfile[] {
  return profiles.map((p) => ({ ...p, isDefault: p.id === profileId }));
}

export function resolveDefaultMacLayoutProfile(
  profiles: MacLayoutProfile[],
  prefs: MacAppPreferences,
): MacLayoutProfile | null {
  const byPref = prefs.defaultProfileId ? profiles.find((p) => p.id === prefs.defaultProfileId) : undefined;
  return byPref ?? profiles.find((p) => p.isDefault) ?? profiles[0] ?? null;
}

function joinSplitNodes(
  nodes: readonly SplitTreeNode<MacWorkbenchTab>[],
  direction: 'row' | 'column',
  keyPrefix: string,
): SplitTreeNode<MacWorkbenchTab> {
return (nodes.length === 1) ? (nodes[0]!) : (() => {
const [head, ...tail] = nodes;
return {
    id: `${keyPrefix}-${direction}-${nodes.length}`,
    type: 'split',
    direction,
    ratio: 1 / nodes.length,
    first: head!,
    second: joinSplitNodes(tail, direction, keyPrefix),
  };
})();
}

export function arrangeMacAppTabForPresentation(
  appTab: MacAppTab,
  preference: DesktopPresentationArrangement,
): MacAppTab {
const existingPanes = appTab.workspace.panes;
return (!existingPanes.length) ? (appTab) : (() => {
const expandedPanes: WorkspacePane<MacWorkbenchTab>[] =
    existingPanes.length === 1 && existingPanes[0]!.tabs.length > 1 && preference !== 'tabs'
      ? existingPanes[0]!.tabs.map((tab, idx) => ({
          id: `${existingPanes[0]!.id}-tile-${idx + 1}`,
          size: 1 / existingPanes[0]!.tabs.length,
          tabs: [tab],
          activeTabId: tab.id,
        }))
      : existingPanes;
const plan = planDesktopGroupArrangement(expandedPanes.length, preference);
return (plan.arrangement === 'tabs') ? (() => {
    const allTabs = expandedPanes.flatMap((pane) => pane.tabs);
    const activePane = expandedPanes.find((p) => p.id === appTab.workspace.activePaneId) ?? expandedPanes[0]!;
    const activeTabId = activePane.activeTabId || allTabs[0]?.id || '';
    const mergedPane: WorkspacePane<MacWorkbenchTab> = {
      id: activePane.id,
      size: 1,
      tabs: allTabs,
      activeTabId,
    };
    return {
      ...appTab,
      workspace: { panes: [mergedPane], activePaneId: mergedPane.id },
      paneTreeRoot: undefined,
    };
  })() : (() => {
const normalizedPanes = expandedPanes.map((pane) => ({
    ...pane,
    size: 1 / expandedPanes.length,
  }));
const activePaneId = normalizedPanes.some((p) => p.id === appTab.workspace.activePaneId)
    ? appTab.workspace.activePaneId
    : normalizedPanes[0]!.id;
return (normalizedPanes.length === 1) ? ({
      ...appTab,
      workspace: { panes: normalizedPanes, activePaneId },
      paneTreeRoot: {
        id: `leaf-${normalizedPanes[0]!.id}`,
        type: 'leaf',
        pane: normalizedPanes[0]!,
      },
    }) : (() => {
const leaves: SplitTreeNode<MacWorkbenchTab>[] = normalizedPanes.map((pane) => ({
    id: `leaf-${pane.id}`,
    type: 'leaf',
    pane,
  }));
return (plan.arrangement === 'columns') ? ({
      ...appTab,
      workspace: { panes: normalizedPanes, activePaneId },
      paneTreeRoot: joinSplitNodes(leaves, 'row', appTab.id),
    }) : (() => {
const rowNodes: SplitTreeNode<MacWorkbenchTab>[] = [];
for (let r = 0; r < leaves.length; r += plan.cols) {
    const chunk = leaves.slice(r, r + plan.cols);
    rowNodes.push(joinSplitNodes(chunk, 'row', `${appTab.id}-r${Math.floor(r / plan.cols)}`));
  }
return {
    ...appTab,
    workspace: { panes: normalizedPanes, activePaneId },
    paneTreeRoot: joinSplitNodes(rowNodes, 'column', appTab.id),
  };
})();
})();
})();
})();
}

export function applyMacLayoutProfileToWorkbench(
  current: MacWorkbenchState,
  profile: MacLayoutProfile,
): MacWorkbenchState {
return (!profile.appTabs.length) ? (current) : (() => {
const arrangedAppTabs = profile.presentation
    ? profile.appTabs.map((tab) => arrangeMacAppTabForPresentation(tab, profile.presentation!))
    : profile.appTabs;
const activeAppTab =
    arrangedAppTabs.find((t) => t.id === profile.activeAppTabId) ?? arrangedAppTabs[0]!;
return {
    ...current,
    workspace: activeAppTab.workspace,
    paneTreeRoot: activeAppTab.paneTreeRoot,
    appTabs: arrangedAppTabs,
    activeAppTabId: activeAppTab.id,
  };
})();
}

export interface MacFloatingLayoutSnapshot {
  windowId: string;
  layout: {
    appTabs?: MacAppTab[];
    activeAppTabId?: string;
  } | null;
}

export function mergeMacFloatingLayoutsIntoWorkbench(
  workbench: MacWorkbenchState,
  floatingLayouts: readonly MacFloatingLayoutSnapshot[],
): MacWorkbenchState {
  const current = ensureAppTabs(workbench);
  const seenIds = new Set(current.appTabs.map((tab) => tab.id));
  const floatingTabs = floatingLayouts.flatMap(({ windowId, layout }) =>
    (layout?.appTabs ?? []).map((tab, idx) => {
      const baseId = tab.id || `${windowId}-float-${idx + 1}`;
      const id = seenIds.has(baseId) ? `${baseId}-${windowId}` : baseId;
      seenIds.add(id);
      return { ...tab, id, floating: true };
    }),
  );
  return {
    ...workbench,
    ...current,
    appTabs: [...current.appTabs, ...floatingTabs],
  };
}

export function extractRestorableItems(
  workbench: MacWorkbenchState,
  hosts: Host[],
  prefs: MacAppPreferences,
): MacRestorableItem[] {
  const { appTabs } = ensureAppTabs(workbench);
  const items: MacRestorableItem[] = [];
  for (const appTab of appTabs) for (const pane of appTab.workspace.panes) __policyT2: for (const tab of pane.tabs) {
        for (let __policyOnce10 = (tab.kind !== 'connection' && tab.kind !== 'remote-stream') ? 1 : 0; __policyOnce10-- > 0;) { continue __policyT2; }
        const target = resolveTabTarget(tab, hosts);
        const hostLabel = target
          ? `${target.name || target.bridgeHost} (${target.bridgeHost}:${target.bridgePort})`
          : tab.title;
        const key = `${tab.kind}:${target?.bridgeHost ?? tab.id}:${target?.bridgePort ?? 0}:${target?.sessionName ?? tab.title}`;
        const remembered = prefs.itemAutoRestore[key];
        const defaultChecked = typeof remembered === 'boolean'
          ? remembered
          : tab.kind === 'remote-stream'
            ? prefs.autoRestoreStream
            : prefs.autoRestoreTui;
        items.push({
          key,
          appTabId: appTab.id,
          appTabTitle: appTab.title,
          paneId: pane.id,
          tabId: tab.id,
          kind: tab.kind as MacRestorableItem['kind'],
          title: tab.title,
          hostLabel,
          defaultChecked,
        });
      }
  return items;
}

export function computeRestorableLayoutSignature(items: MacRestorableItem[]): string {
  return items.map((item) => item.key).sort().join('|');
}

export function shouldPromptStartupRestore(
  items: MacRestorableItem[],
  prefs: MacAppPreferences,
): boolean {
return (items.length === 0) ? (false) : (prefs.startupRestoreMode !== 'prompt') ? (false) : (() => {
const sig = computeRestorableLayoutSignature(items);
return (prefs.lastConfirmedLayoutSignature && prefs.lastConfirmedLayoutSignature === sig) ? (false) : (true);
})();
}

export function resolvePausedTabIds(
  items: MacRestorableItem[],
  selectedTabIds: ReadonlySet<string>,
): Set<string> {
  const paused = new Set<string>();
  for (const item of items) ((!selectedTabIds.has(item.tabId)) ? (() => {
      paused.add(item.tabId);
    })() : undefined);
  return paused;
}

export function computeMacAdaptivePaneArrangement(params: {
  panes: readonly WorkspacePane<MacWorkbenchTab>[];
  targetAspects: readonly number[];
  containerWidth: number;
  containerHeight: number;
  idPrefix?: string;
}): SplitTreeNode<MacWorkbenchTab> | undefined {
  const { panes, targetAspects, containerWidth, containerHeight, idPrefix = 'mac-adaptive' } = params;
  const clampRatio = (raw: number) => Math.max(0.3, Math.min(0.7, raw));
  const normAspect = (raw: number | undefined) => (typeof raw === 'number' && Number.isFinite(raw) && raw > 0 ? Math.max(0.35, Math.min(3.5, raw)) : 16 / 10);
  const leaves: SplitTreeNode<MacWorkbenchTab>[] = panes.map((pane) => ({
    id: `leaf-${pane.id}`,
    type: 'leaf',
    pane,
  }));
  const safeW = Math.max(1, containerWidth);
  const safeH = Math.max(1, containerHeight);
  const containerAspect = safeW / safeH;
  const aspects = panes.map((_pane, idx) => normAspect(targetAspects[idx]));
  const avgAspect = aspects.length > 0 ? aspects.reduce((sum, v) => sum + v, 0) / aspects.length : 16 / 10;
  const buildTwo = (): SplitTreeNode<MacWorkbenchTab> => {
    const direction: 'row' | 'column' = containerAspect < 1.15 && avgAspect > 1.25 ? 'column' : 'row';
    const ratio = direction === 'row'
      ? clampRatio(aspects[0]! / (aspects[0]! + aspects[1]!))
      : clampRatio((1 / aspects[0]!) / ((1 / aspects[0]!) + (1 / aspects[1]!)));
    return {
      id: `${idPrefix}-2-${direction}`,
      type: 'split',
      direction,
      ratio,
      first: leaves[0]!,
      second: leaves[1]!,
    };
  };
  const buildThree = (): SplitTreeNode<MacWorkbenchTab> => (
    containerAspect < 1.15
      ? {
          id: `${idPrefix}-3-col`,
          type: 'split',
          direction: 'column',
          ratio: 0.5,
          first: leaves[0]!,
          second: {
            id: `${idPrefix}-3-row-sub`,
            type: 'split',
            direction: 'row',
            ratio: clampRatio(aspects[1]! / (aspects[1]! + aspects[2]!)),
            first: leaves[1]!,
            second: leaves[2]!,
          },
        }
      : joinSplitNodes(leaves, 'row', idPrefix)
  );
  const buildGrid = (): SplitTreeNode<MacWorkbenchTab> => {
    const plan = planDesktopGroupArrangement(leaves.length, 'auto');
    const rowNodes: SplitTreeNode<MacWorkbenchTab>[] = [];
    for (let r = 0; r < leaves.length; r += plan.cols) {
      const chunk = leaves.slice(r, r + plan.cols);
      rowNodes.push(joinSplitNodes(chunk, 'row', `${idPrefix}-r${Math.floor(r / plan.cols)}`));
    }
    return joinSplitNodes(rowNodes, 'column', idPrefix);
  };
  return leaves.length === 0
    ? undefined
    : leaves.length === 1
      ? leaves[0]!
      : leaves.length === 2
        ? buildTwo()
        : leaves.length === 3
          ? buildThree()
          : buildGrid();
}

export { MAC_LOCAL_PROFILE_RESTORE_RULES };
