import { useCallback, useEffect, useState } from 'react';
import type { SyncedRemoteWindowShortcutItem } from '@zterm/shared';
import { STORAGE_KEYS } from '../lib/types';
import {
  createDefaultRemoteWindowShortcutActions,
  normalizeRemoteWindowShortcutActions,
  sortRemoteWindowShortcutActions,
  type RemoteWindowShortcutAction,
} from '../lib/remote-window-shortcut-actions';

export function readStoredRemoteWindowShortcutActions(): RemoteWindowShortcutAction[] {
  if (typeof window === 'undefined') {
    return createDefaultRemoteWindowShortcutActions();
  }
  try {
    const stored = localStorage.getItem(STORAGE_KEYS.REMOTE_WINDOW_SHORTCUT_ACTIONS);
    if (!stored) {
      return createDefaultRemoteWindowShortcutActions();
    }
    return normalizeRemoteWindowShortcutActions(JSON.parse(stored));
  } catch (error) {
    console.error('[useRemoteWindowShortcutStorage] Failed to load remote window shortcuts:', error);
    return createDefaultRemoteWindowShortcutActions();
  }
}

export function writeStoredRemoteWindowShortcutActions(actions: RemoteWindowShortcutAction[]) {
  const sorted = sortRemoteWindowShortcutActions(actions);
  if (typeof window !== 'undefined') {
    localStorage.setItem(STORAGE_KEYS.REMOTE_WINDOW_SHORTCUT_ACTIONS, JSON.stringify(sorted));
  }
  return sorted;
}

export function useRemoteWindowShortcutStorage(
  subscribe: (handler: (items: SyncedRemoteWindowShortcutItem[]) => void) => () => void,
) {
  const [remoteWindowShortcutActions, setRemoteWindowShortcutActionsState] = useState<RemoteWindowShortcutAction[]>(
    () => readStoredRemoteWindowShortcutActions(),
  );

  useEffect(() => subscribe((items) => {
      if (!Array.isArray(items) || items.length === 0) return;
      setRemoteWindowShortcutActionsState((current) => {
        const builtIns = current.filter((a) => a.builtIn);
        const syncedCustom = normalizeRemoteWindowShortcutActions(items).filter((a) => !a.builtIn);
        const merged = writeStoredRemoteWindowShortcutActions([
          ...builtIns,
          ...syncedCustom.map((item, idx) => ({ ...item, order: builtIns.length + idx })),
        ]);
        return merged;
      });
  }), [subscribe]);

  const setRemoteWindowShortcutActions = useCallback((nextActions: RemoteWindowShortcutAction[]) => {
    const sorted = writeStoredRemoteWindowShortcutActions(nextActions);
    setRemoteWindowShortcutActionsState(sorted);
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
