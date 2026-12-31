import { useCallback, useEffect, useState } from 'react';
import {
  REMOTE_WINDOW_SHORTCUTS_STORAGE_KEY,
  createTypedSignalChannel,
  isShortcutPinnedToStrip,
  normalizeRemoteWindowShortcutUpdatedAt,
  readCanonicalRemoteWindowShortcutsCache,
  reconcileRemoteWindowShortcutCatalog,
  resolveDefaultBrowserStorage,
  writeCanonicalRemoteWindowShortcutsCache,
  type SyncedRemoteWindowShortcutCatalogSnapshot,
  type SyncedRemoteWindowShortcutItem,
} from '@zterm/shared';
import {
  createDefaultRemoteWindowShortcutActions,
  normalizeRemoteWindowShortcutActions,
  sortRemoteWindowShortcutActions,
  type RemoteWindowShortcutAction,
} from '../lib/remote-window-shortcut-actions';
import { REMOTE_WINDOW_OVERLAY_PREFS_STORAGE_TABLE } from '../lib/mobile-ui';

export const remoteWindowShortcutActionsSignalChannel = createTypedSignalChannel<RemoteWindowShortcutAction[]>();

function browserLocalStorage(): Storage | null {
  return resolveDefaultBrowserStorage('local') as Storage | null;
}

function migratePersistedEnterPin(
  items: RemoteWindowShortcutAction[],
  updatedAt: number,
  storage: Storage | null,
): RemoteWindowShortcutAction[] {
  if (REMOTE_WINDOW_OVERLAY_PREFS_STORAGE_TABLE.enterPinMigrated.read()) {
    return items;
  }
  REMOTE_WINDOW_OVERLAY_PREFS_STORAGE_TABLE.enterPinMigrated.write(true);
  const hasEnterIndex = items.findIndex((item) => item.id === 'rw-preset-enter' || item.id === 'enter');
  let migrated: RemoteWindowShortcutAction[];
  if (hasEnterIndex >= 0) {
    if (items[hasEnterIndex]!.pinnedToStrip === true) {
      return items;
    }
    migrated = items.map((item, idx) => (idx === hasEnterIndex ? { ...item, pinnedToStrip: true } : item));
  } else {
    const defaultEnter = createDefaultRemoteWindowShortcutActions().find((item) => item.id === 'rw-preset-enter');
    if (!defaultEnter) return items;
    const insertAt = items.findIndex((item) => Boolean(item.sequence) && !item.keyInput);
    migrated = insertAt >= 0
      ? [...items.slice(0, insertAt), defaultEnter, ...items.slice(insertAt)]
      : [...items, defaultEnter];
  }
  const sorted = sortRemoteWindowShortcutActions(migrated);
  writeCanonicalRemoteWindowShortcutsCache(
    { items: sorted, updatedAt: Math.max(Date.now(), normalizeRemoteWindowShortcutUpdatedAt(updatedAt) + 1) },
    storage,
  );
  return sorted;
}

export function readStoredRemoteWindowShortcutActions(): RemoteWindowShortcutAction[] {
  const storage = browserLocalStorage();
  const cached = readCanonicalRemoteWindowShortcutsCache(storage);
  if (!cached || cached.items.length === 0) {
    REMOTE_WINDOW_OVERLAY_PREFS_STORAGE_TABLE.enterPinMigrated.write(true);
    return createDefaultRemoteWindowShortcutActions().map((item) => ({ ...item }));
  }
  const normalized = normalizeRemoteWindowShortcutActions(cached.items);
  return migratePersistedEnterPin(normalized, cached.updatedAt, storage).map((item) => ({ ...item }));
}

export function readStoredRemoteWindowShortcutUpdatedAt(): number {
  const cached = readCanonicalRemoteWindowShortcutsCache(browserLocalStorage());
  return normalizeRemoteWindowShortcutUpdatedAt(cached?.updatedAt);
}

export function writeStoredRemoteWindowShortcutActions(
  actions: RemoteWindowShortcutAction[],
  updatedAtOverride?: number,
) {
  const sorted = sortRemoteWindowShortcutActions(actions);
  const currentUpdatedAt = readStoredRemoteWindowShortcutUpdatedAt();
  const nextUpdatedAt = updatedAtOverride !== undefined
    ? normalizeRemoteWindowShortcutUpdatedAt(updatedAtOverride)
    : Math.max(Date.now(), currentUpdatedAt + 1);
  writeCanonicalRemoteWindowShortcutsCache(
    { items: sorted, updatedAt: nextUpdatedAt },
    browserLocalStorage(),
  );
  remoteWindowShortcutActionsSignalChannel.publish(sorted.map((item) => ({ ...item })));
  return sorted;
}

export { REMOTE_WINDOW_SHORTCUTS_STORAGE_KEY };

export function applyRemoteSyncedRemoteWindowShortcuts(
  remote: SyncedRemoteWindowShortcutCatalogSnapshot,
): { changed: boolean; actions: RemoteWindowShortcutAction[]; updatedAt: number } {
  const currentActions = readStoredRemoteWindowShortcutActions();
  const currentUpdatedAt = readStoredRemoteWindowShortcutUpdatedAt();
  const reconciled = reconcileRemoteWindowShortcutCatalog(
    { items: currentActions, updatedAt: currentUpdatedAt },
    remote,
    'mobile',
  );
  if (!reconciled.changed) {
    return { changed: false, actions: currentActions, updatedAt: currentUpdatedAt };
  }
  const normalized = normalizeRemoteWindowShortcutActions(reconciled.snapshot.items);
  const written = writeStoredRemoteWindowShortcutActions(normalized, reconciled.snapshot.updatedAt);
  return { changed: true, actions: written, updatedAt: reconciled.snapshot.updatedAt };
}

export function useStoredRemoteWindowQuickPhrases(): RemoteWindowShortcutAction[] {
  const [actions, setActions] = useState<RemoteWindowShortcutAction[]>(() => readStoredRemoteWindowShortcutActions());

  useEffect(() => remoteWindowShortcutActionsSignalChannel.subscribe((next) => {
    setActions(next.map((item) => ({ ...item })));
  }), []);

  return actions.filter((action) => Boolean(action.sequence) && !action.keyInput);
}

export function useStoredRemoteWindowStripActions(): {
  allActions: RemoteWindowShortcutAction[];
  stripActions: RemoteWindowShortcutAction[];
} {
  const [allActions, setAllActions] = useState<RemoteWindowShortcutAction[]>(() => readStoredRemoteWindowShortcutActions());

  useEffect(() => remoteWindowShortcutActionsSignalChannel.subscribe((next) => {
    setAllActions(next.map((item) => ({ ...item })));
  }), []);

  const stripActions = allActions.filter((action) => isShortcutPinnedToStrip(action));
  return { allActions, stripActions };
}

export function useRemoteWindowShortcutStorage(
  subscribe: (handler: (items: SyncedRemoteWindowShortcutItem[], updatedAt?: number) => void) => () => void,
) {
  const [remoteWindowShortcutActions, setRemoteWindowShortcutActionsState] = useState<RemoteWindowShortcutAction[]>(
    () => readStoredRemoteWindowShortcutActions(),
  );

  useEffect(() => remoteWindowShortcutActionsSignalChannel.subscribe((next) => {
    setRemoteWindowShortcutActionsState(next.map((item) => ({ ...item })));
  }), []);

  useEffect(
    () =>
      subscribe((items, updatedAt) => {
        const ts = normalizeRemoteWindowShortcutUpdatedAt(updatedAt);
        if ((!Array.isArray(items) || (items.length === 0 && ts === 0))) return undefined;
        applyRemoteSyncedRemoteWindowShortcuts({ items, updatedAt: ts });
        return undefined;
      }),
    [subscribe],
  );

  const setRemoteWindowShortcutActions = useCallback((nextActions: RemoteWindowShortcutAction[]) => {
    const written = writeStoredRemoteWindowShortcutActions(nextActions);
    setRemoteWindowShortcutActionsState(written);
  }, []);

  const resetRemoteWindowShortcutActions = useCallback(() => {
    setRemoteWindowShortcutActions(createDefaultRemoteWindowShortcutActions());
  }, [setRemoteWindowShortcutActions]);

  return {
    remoteWindowShortcutActions,
    setRemoteWindowShortcutActions,
    resetRemoteWindowShortcutActions,
  };
}
