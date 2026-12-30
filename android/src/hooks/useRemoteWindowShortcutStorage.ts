import { useCallback, useEffect, useState } from 'react';
import {
  createStorageSchemaTable,
  createTypedSignalChannel,
  isShortcutPinnedToStrip,
  normalizeRemoteWindowShortcutUpdatedAt,
  reconcileRemoteWindowShortcutCatalog,
  type SyncedRemoteWindowShortcutCatalogSnapshot,
  type SyncedRemoteWindowShortcutItem,
} from '@zterm/shared';
import { STORAGE_KEYS } from '../lib/types';
import {
  createDefaultRemoteWindowShortcutActions,
  normalizeRemoteWindowShortcutActions,
  sortRemoteWindowShortcutActions,
  type RemoteWindowShortcutAction,
} from '../lib/remote-window-shortcut-actions';

const REMOTE_WINDOW_SHORTCUTS_UPDATED_AT_KEY = `${STORAGE_KEYS.REMOTE_WINDOW_SHORTCUT_ACTIONS}:updated-at`;

export const remoteWindowShortcutActionsSignalChannel = createTypedSignalChannel<RemoteWindowShortcutAction[]>();

export const REMOTE_WINDOW_SHORTCUT_STORAGE_TABLE = createStorageSchemaTable({
  actions: {
    kind: 'custom',
    key: STORAGE_KEYS.REMOTE_WINDOW_SHORTCUT_ACTIONS,
    fallback: createDefaultRemoteWindowShortcutActions(),
    parse: (raw): RemoteWindowShortcutAction[] =>
      raw ? normalizeRemoteWindowShortcutActions(JSON.parse(raw)) : createDefaultRemoteWindowShortcutActions(),
    serialize: (actions: RemoteWindowShortcutAction[]) =>
      JSON.stringify(sortRemoteWindowShortcutActions(actions)),
  },
  updatedAt: {
    kind: 'custom',
    key: REMOTE_WINDOW_SHORTCUTS_UPDATED_AT_KEY,
    fallback: 0,
    parse: (raw): number => {
      if (!raw) return 0;
      const n = Number(raw);
      return normalizeRemoteWindowShortcutUpdatedAt(n);
    },
    serialize: (value: number) => String(normalizeRemoteWindowShortcutUpdatedAt(value)),
  },
});

export function readStoredRemoteWindowShortcutActions(): RemoteWindowShortcutAction[] {
  return REMOTE_WINDOW_SHORTCUT_STORAGE_TABLE.actions.read().map((item) => ({ ...item }));
}

export function readStoredRemoteWindowShortcutUpdatedAt(): number {
  return REMOTE_WINDOW_SHORTCUT_STORAGE_TABLE.updatedAt.read();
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
  REMOTE_WINDOW_SHORTCUT_STORAGE_TABLE.actions.write(sorted);
  REMOTE_WINDOW_SHORTCUT_STORAGE_TABLE.updatedAt.write(nextUpdatedAt);
  remoteWindowShortcutActionsSignalChannel.publish(sorted.map((item) => ({ ...item })));
  return sorted;
}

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
