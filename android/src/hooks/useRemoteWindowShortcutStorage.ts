import { useCallback, useEffect, useState } from 'react';
import {
  createStorageSchemaTable,
  createTypedSignalChannel,
  isShortcutPinnedToStrip,
  resolveShortcutCategory,
  type SyncedRemoteWindowShortcutItem,
} from '@zterm/shared';
import { STORAGE_KEYS } from '../lib/types';
import {
  createDefaultRemoteWindowShortcutActions,
  normalizeRemoteWindowShortcutActions,
  sortRemoteWindowShortcutActions,
  type RemoteWindowShortcutAction,
} from '../lib/remote-window-shortcut-actions';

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
});

export function readStoredRemoteWindowShortcutActions(): RemoteWindowShortcutAction[] {
  return REMOTE_WINDOW_SHORTCUT_STORAGE_TABLE.actions.read().map((item) => ({ ...item }));
}

export function writeStoredRemoteWindowShortcutActions(actions: RemoteWindowShortcutAction[]) {
  const sorted = sortRemoteWindowShortcutActions(actions);
  REMOTE_WINDOW_SHORTCUT_STORAGE_TABLE.actions.write(sorted);
  remoteWindowShortcutActionsSignalChannel.publish(sorted.map((item) => ({ ...item })));
  return sorted;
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
  subscribe: (handler: (items: SyncedRemoteWindowShortcutItem[]) => void) => () => void,
) {
  const [remoteWindowShortcutActions, setRemoteWindowShortcutActionsState] = useState<RemoteWindowShortcutAction[]>(
    () => readStoredRemoteWindowShortcutActions(),
  );

  useEffect(
    () =>
      subscribe((items) => {
        if ((!Array.isArray(items) || items.length === 0)) return undefined;
        setRemoteWindowShortcutActionsState((current) => {
          const normalizedIncoming = normalizeRemoteWindowShortcutActions(items);
          const byId = new Map(current.map((a) => [a.id, a]));
          const next = current.map((existing) => {
            const incoming = normalizedIncoming.find((item) => item.id === existing.id);
            if (!incoming) return existing;
            return {
              ...existing,
              ...incoming,
              category: resolveShortcutCategory(incoming, 'mobile'),
              inQuickPanel: incoming.inQuickPanel ?? existing.inQuickPanel ?? true,
              ...(typeof incoming.pinnedToStrip === 'boolean'
                ? { pinnedToStrip: incoming.pinnedToStrip }
                : (typeof existing.pinnedToStrip === 'boolean' ? { pinnedToStrip: existing.pinnedToStrip } : {})),
            };
          });
          for (const incoming of normalizedIncoming) {
            if (!byId.has(incoming.id)) {
              next.push({
                ...incoming,
                category: resolveShortcutCategory(incoming, 'mobile'),
                order: next.length,
                inQuickPanel: incoming.inQuickPanel ?? true,
              });
            }
          }
          return writeStoredRemoteWindowShortcutActions(next);
        });
        return undefined;
      }),
    [subscribe],
  );

  const setRemoteWindowShortcutActions = useCallback((nextActions: RemoteWindowShortcutAction[]) => {
    setRemoteWindowShortcutActionsState(writeStoredRemoteWindowShortcutActions(nextActions));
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
