// @policy-table
/**
 * Pure semantic operators for remote-app launch shortcuts, frequency ranking,
 * and Top-N projection shared across Mac, Android, and HarmonyOS clients.
 */

import { createStorageSchemaTable, type StorageLike } from '../fsm/storage-schema-table';

export const REMOTE_APP_LAUNCH_SHORTCUTS_STORAGE_KEY = 'zterm:remote-app-launch-shortcuts:v1';

export interface RemoteAppLaunchShortcut {
  readonly id: string;
  readonly appName: string;
  readonly label: string;
  readonly shortcutKey?: string;
  readonly launchCount: number;
  readonly lastUsedAt: number;
  readonly builtIn?: boolean;
}

export const DEFAULT_REMOTE_APP_LAUNCH_SHORTCUTS: readonly RemoteAppLaunchShortcut[] = Object.freeze([
  {
    id: 'builtin-safari',
    appName: 'Safari',
    label: 'Safari',
    launchCount: 3,
    lastUsedAt: 0,
    builtIn: true,
  },
  {
    id: 'builtin-chrome',
    appName: 'Google Chrome',
    label: 'Chrome',
    launchCount: 2,
    lastUsedAt: 0,
    builtIn: true,
  },
  {
    id: 'builtin-terminal',
    appName: 'Terminal',
    label: 'Terminal',
    launchCount: 1,
    lastUsedAt: 0,
    builtIn: true,
  },
  {
    id: 'builtin-finder',
    appName: 'Finder',
    label: 'Finder',
    launchCount: 0,
    lastUsedAt: 0,
    builtIn: true,
  },
]);

function normalizeKey(value: string): string {
  return value.trim().toLowerCase();
}

export function createDefaultRemoteAppLaunchShortcuts(): RemoteAppLaunchShortcut[] {
  return DEFAULT_REMOTE_APP_LAUNCH_SHORTCUTS.map((item) => ({ ...item }));
}

export function sortRemoteAppLaunchShortcutsByFrequency(
  items: readonly RemoteAppLaunchShortcut[],
): RemoteAppLaunchShortcut[] {
  return [...items].sort((a, b) => {
return (b.launchCount !== a.launchCount) ? (() => { return b.launchCount - a.launchCount; })() : (b.lastUsedAt !== a.lastUsedAt) ? (() => { return b.lastUsedAt - a.lastUsedAt; })() : (() => {
return a.label.localeCompare(b.label, 'zh-Hans-CN');
})();
});
}

export function projectTopRemoteAppLaunchShortcuts(
  items: readonly RemoteAppLaunchShortcut[],
  topCount = 3,
): {
  readonly top: RemoteAppLaunchShortcut[];
  readonly rest: RemoteAppLaunchShortcut[];
} {
  const sorted = sortRemoteAppLaunchShortcutsByFrequency(items);
  const safeTop = Math.max(1, Math.floor(topCount));
  return {
    top: sorted.slice(0, safeTop),
    rest: sorted.slice(safeTop),
  };
}

export function recordRemoteAppLaunchUse(
  items: readonly RemoteAppLaunchShortcut[],
  appName: string,
  nowMs = Date.now(),
): RemoteAppLaunchShortcut[] {
const trimmed = appName.trim();
return (!trimmed) ? (() => { return [...items]; })() : (() => {
const targetKey = normalizeKey(trimmed);
const index = items.findIndex((item) => normalizeKey(item.appName) === targetKey);
return (index >= 0) ? (() => {
    const existing = items[index]!;
    const next = [...items];
    next[index] = {
      ...existing,
      launchCount: Math.max(0, existing.launchCount) + 1,
      lastUsedAt: nowMs,
    };
    return sortRemoteAppLaunchShortcutsByFrequency(next);
  })() : (() => {
const created: RemoteAppLaunchShortcut = {
    id: `custom-${targetKey.replace(/[^a-z0-9]+/g, '-')}-${nowMs}`,
    appName: trimmed,
    label: trimmed,
    launchCount: 1,
    lastUsedAt: nowMs,
    builtIn: false,
  };
return sortRemoteAppLaunchShortcutsByFrequency([...items, created]);
})();
})();
}

export function upsertRemoteAppLaunchShortcut(
  items: readonly RemoteAppLaunchShortcut[],
  input: {
    appName: string;
    label?: string;
    shortcutKey?: string;
  },
  nowMs = Date.now(),
): RemoteAppLaunchShortcut[] {
const appName = input.appName.trim();
return (!appName) ? (() => { return [...items]; })() : (() => {
const label = (input.label ?? '').trim() || appName;
const shortcutKey = input.shortcutKey?.trim() || undefined;
const targetKey = normalizeKey(appName);
const index = items.findIndex((item) => normalizeKey(item.appName) === targetKey);
return (index >= 0) ? (() => {
    const existing = items[index]!;
    const next = [...items];
    next[index] = {
      ...existing,
      appName,
      label,
      ...(shortcutKey ? { shortcutKey } : { shortcutKey: undefined }),
    };
    return sortRemoteAppLaunchShortcutsByFrequency(next);
  })() : (() => {
const created: RemoteAppLaunchShortcut = {
    id: `custom-${targetKey.replace(/[^a-z0-9]+/g, '-')}-${nowMs}`,
    appName,
    label,
    ...(shortcutKey ? { shortcutKey } : {}),
    launchCount: 1,
    lastUsedAt: nowMs,
    builtIn: false,
  };
return sortRemoteAppLaunchShortcutsByFrequency([...items, created]);
})();
})();
}

export function removeRemoteAppLaunchShortcut(
  items: readonly RemoteAppLaunchShortcut[],
  idOrAppName: string,
): RemoteAppLaunchShortcut[] {
  const needle = normalizeKey(idOrAppName);
  return items.filter(
    (item) => normalizeKey(item.id) !== needle && normalizeKey(item.appName) !== needle,
  );
}

export function normalizeRemoteAppLaunchShortcuts(raw: unknown): RemoteAppLaunchShortcut[] {
return (!Array.isArray(raw)) ? (() => {
    return createDefaultRemoteAppLaunchShortcuts();
  })() : (() => {
const valid = raw.filter((item): item is RemoteAppLaunchShortcut => {
return (!item || typeof item !== 'object') ? (() => { return false; })() : (() => {
const candidate = item as Partial<RemoteAppLaunchShortcut>;
return (
      typeof candidate.id === 'string'
      && candidate.id.trim().length > 0
      && typeof candidate.appName === 'string'
      && candidate.appName.trim().length > 0
      && typeof candidate.label === 'string'
      && candidate.label.trim().length > 0
      && typeof candidate.launchCount === 'number'
      && Number.isFinite(candidate.launchCount)
      && typeof candidate.lastUsedAt === 'number'
      && Number.isFinite(candidate.lastUsedAt)
    );
})();
});
return valid.length > 0
    ? sortRemoteAppLaunchShortcutsByFrequency(valid)
    : createDefaultRemoteAppLaunchShortcuts();
})();
}


const REMOTE_APP_LAUNCH_SHORTCUTS_STORAGE_TABLE = createStorageSchemaTable({
  shortcuts: {
    kind: 'custom',
    key: REMOTE_APP_LAUNCH_SHORTCUTS_STORAGE_KEY,
    fallback: createDefaultRemoteAppLaunchShortcuts(),
    parse: (raw): RemoteAppLaunchShortcut[] => (
      raw ? normalizeRemoteAppLaunchShortcuts(JSON.parse(raw)) : createDefaultRemoteAppLaunchShortcuts()
    ),
    serialize: (value) => JSON.stringify(value),
  },
});

export function readRemoteAppLaunchShortcuts(storage?: StorageLike | null): RemoteAppLaunchShortcut[] {
  return REMOTE_APP_LAUNCH_SHORTCUTS_STORAGE_TABLE.shortcuts.read(storage);
}

export function writeRemoteAppLaunchShortcuts(
  items: readonly RemoteAppLaunchShortcut[],
  storage?: StorageLike | null,
): boolean {
  return REMOTE_APP_LAUNCH_SHORTCUTS_STORAGE_TABLE.shortcuts.write([...items], storage);
}
