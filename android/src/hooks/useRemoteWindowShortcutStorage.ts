import { useCallback, useEffect, useState } from 'react';
import {
  REMOTE_WINDOW_SHORTCUTS_STORAGE_KEY,
  createTypedSignalChannel,
  isShortcutPinnedToStrip,
  normalizeRemoteWindowShortcutUpdatedAt,
  readCanonicalRemoteWindowShortcutsCache,
  reconcileRemoteWindowShortcutCatalog,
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

export const remoteWindowShortcutActionsSignalChannel = createTypedSignalChannel<RemoteWindowShortcutAction[]>();

function browserLocalStorage(): Storage | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null;
  }
}

export function readStoredRemoteWindowShortcutActions(): RemoteWindowShortcutAction[] {
  const cached = readCanonicalRemoteWindowShortcutsCache(browserLocalStorage());
  if (!cached || cached.items.length === 0) {
    return createDefaultRemoteWindowShortcutActions().map((item) => ({ ...item }));
  }
  return normalizeRemoteWindowShortcutActions(cached.items).map((item) => ({ ...item }));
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
