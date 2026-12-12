import { createStorageSchemaTable, type Host } from '@zterm/shared';
import {
  ensureAppTabs,
  resolveTabTarget,
  type MacWorkbenchState,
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
export const MAC_APP_PREFERENCES_STORAGE_KEY = 'zterm:mac-app-preferences:v1';

export const DEFAULT_MAC_APP_PREFERENCES: MacAppPreferences = {
  startupRestoreMode: 'prompt',
  autoRestoreTui: true,
  autoRestoreStream: false,
  itemAutoRestore: {},
  lastConfirmedLayoutSignature: null,
  defaultProfileId: null,
};

export const MAC_WORKSPACE_LAYOUT_STORAGE_TABLE = createStorageSchemaTable({
  appPreferences: {
    kind: 'custom',
    key: MAC_APP_PREFERENCES_STORAGE_KEY,
    fallback: DEFAULT_MAC_APP_PREFERENCES,
    parse: (raw): MacAppPreferences => {
      if (!raw) return DEFAULT_MAC_APP_PREFERENCES;
      const parsed = JSON.parse(raw) as Partial<MacAppPreferences>;
      const mode = parsed.startupRestoreMode;
      return {
        startupRestoreMode: mode === 'auto' || mode === 'manual' || mode === 'prompt' ? mode : 'prompt',
        autoRestoreTui: typeof parsed.autoRestoreTui === 'boolean' ? parsed.autoRestoreTui : true,
        autoRestoreStream: typeof parsed.autoRestoreStream === 'boolean' ? parsed.autoRestoreStream : false,
        itemAutoRestore: parsed.itemAutoRestore && typeof parsed.itemAutoRestore === 'object' ? { ...parsed.itemAutoRestore } : {},
        lastConfirmedLayoutSignature: typeof parsed.lastConfirmedLayoutSignature === 'string' ? parsed.lastConfirmedLayoutSignature : null,
        defaultProfileId: typeof parsed.defaultProfileId === 'string' ? parsed.defaultProfileId : null,
      };
    },
    serialize: (value) => JSON.stringify(value),
  },
  layoutProfiles: {
    kind: 'custom',
    key: MAC_LAYOUT_PROFILES_STORAGE_KEY,
    fallback: [] as MacLayoutProfile[],
    parse: (raw): MacLayoutProfile[] => {
      if (!raw) return [];
      const parsed = JSON.parse(raw) as unknown;
      if (!Array.isArray(parsed)) return [];
      return parsed.filter(
        (item): item is MacLayoutProfile =>
          Boolean(item && typeof item === 'object' && typeof (item as MacLayoutProfile).id === 'string' && Array.isArray((item as MacLayoutProfile).appTabs)),
      );
    },
    serialize: (value) => JSON.stringify(value),
  },
});

export function loadMacAppPreferences(storage?: Storage | null): MacAppPreferences {
  const loaded = MAC_WORKSPACE_LAYOUT_STORAGE_TABLE.appPreferences.read(storage);
  return { ...loaded, itemAutoRestore: { ...loaded.itemAutoRestore } };
}

export function saveMacAppPreferences(prefs: MacAppPreferences, storage?: Storage | null): void {
  MAC_WORKSPACE_LAYOUT_STORAGE_TABLE.appPreferences.write(prefs, storage);
}

export function loadMacLayoutProfiles(storage?: Storage | null): MacLayoutProfile[] {
  return [...MAC_WORKSPACE_LAYOUT_STORAGE_TABLE.layoutProfiles.read(storage)];
}

export function saveMacLayoutProfiles(profiles: MacLayoutProfile[], storage?: Storage | null): void {
  MAC_WORKSPACE_LAYOUT_STORAGE_TABLE.layoutProfiles.write(profiles, storage);
}

export function upsertMacLayoutProfile(
  profiles: MacLayoutProfile[],
  name: string,
  workbench: MacWorkbenchState,
  options?: { id?: string; setAsDefault?: boolean },
): { profiles: MacLayoutProfile[]; saved: MacLayoutProfile } {
  const trimmed = name.trim() || `布局 ${profiles.length + 1}`;
  const synced = ensureAppTabs(workbench);
  const existingIndex = options?.id
    ? profiles.findIndex((p) => p.id === options.id)
    : profiles.findIndex((p) => p.name === trimmed);
  const id = existingIndex >= 0
    ? profiles[existingIndex]!.id
    : `profile-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const isDefault = options?.setAsDefault ?? (existingIndex >= 0 ? Boolean(profiles[existingIndex]!.isDefault) : profiles.length === 0);
  const saved: MacLayoutProfile = {
    id,
    name: trimmed,
    updatedAt: Date.now(),
    isDefault,
    appTabs: synced.appTabs,
    activeAppTabId: synced.activeAppTabId,
  };
  const next = existingIndex >= 0
    ? profiles.map((p, idx) => (idx === existingIndex ? saved : isDefault ? { ...p, isDefault: false } : p))
    : [...profiles.map((p) => (isDefault ? { ...p, isDefault: false } : p)), saved];
  return { profiles: next, saved };
}

export function deleteMacLayoutProfile(profiles: MacLayoutProfile[], profileId: string): MacLayoutProfile[] {
  const remaining = profiles.filter((p) => p.id !== profileId);
  if (remaining.length > 0 && !remaining.some((p) => p.isDefault)) {
    return remaining.map((p, idx) => (idx === 0 ? { ...p, isDefault: true } : p));
  }
  return remaining;
}

export function setDefaultMacLayoutProfile(profiles: MacLayoutProfile[], profileId: string): MacLayoutProfile[] {
  return profiles.map((p) => ({ ...p, isDefault: p.id === profileId }));
}

export function resolveDefaultMacLayoutProfile(
  profiles: MacLayoutProfile[],
  prefs: MacAppPreferences,
): MacLayoutProfile | null {
  if (prefs.defaultProfileId) {
    const byPref = profiles.find((p) => p.id === prefs.defaultProfileId);
    if (byPref) return byPref;
  }
  return profiles.find((p) => p.isDefault) ?? profiles[0] ?? null;
}

export function applyMacLayoutProfileToWorkbench(
  current: MacWorkbenchState,
  profile: MacLayoutProfile,
): MacWorkbenchState {
  if (!profile.appTabs.length) return current;
  const activeAppTab = profile.appTabs.find((t) => t.id === profile.activeAppTabId) ?? profile.appTabs[0]!;
  return {
    ...current,
    workspace: activeAppTab.workspace,
    paneTreeRoot: undefined,
    appTabs: profile.appTabs,
    activeAppTabId: activeAppTab.id,
  };
}

export function extractRestorableItems(
  workbench: MacWorkbenchState,
  hosts: Host[],
  prefs: MacAppPreferences,
): MacRestorableItem[] {
  const { appTabs } = ensureAppTabs(workbench);
  const items: MacRestorableItem[] = [];
  for (const appTab of appTabs) {
    for (const pane of appTab.workspace.panes) {
      for (const tab of pane.tabs) {
        if (tab.kind !== 'connection' && tab.kind !== 'remote-stream') continue;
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
          kind: tab.kind,
          title: tab.title,
          hostLabel,
          defaultChecked,
        });
      }
    }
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
  if (items.length === 0) return false;
  if (prefs.startupRestoreMode !== 'prompt') return false;
  const sig = computeRestorableLayoutSignature(items);
  // If user already confirmed this exact layout and saved their preference, do NOT prompt again.
  if (prefs.lastConfirmedLayoutSignature && prefs.lastConfirmedLayoutSignature === sig) {
    return false;
  }
  return true;
}

export function resolvePausedTabIds(
  items: MacRestorableItem[],
  selectedTabIds: ReadonlySet<string>,
): Set<string> {
  const paused = new Set<string>();
  for (const item of items) {
    if (!selectedTabIds.has(item.tabId)) {
      paused.add(item.tabId);
    }
  }
  return paused;
}
