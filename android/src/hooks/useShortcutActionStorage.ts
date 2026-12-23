// @policy-table
import { useCallback, useEffect, useState } from 'react';
import { createStorageSchemaTable } from '@zterm/shared';
import type { TerminalShortcutAction } from '../lib/types';
import { DEFAULT_SHORTCUT_ACTIONS, STORAGE_KEYS } from '../lib/types';
import { createDefaultShortcutActions } from '../lib/terminal-shortcut-actions';
import { normalizeShortcutActions, sortShortcutActions } from '../lib/terminal-quickbar-logic';

function loadShortcutActions(input: unknown): TerminalShortcutAction[] {
return (!Array.isArray(input)) ? (() => {
    return DEFAULT_SHORTCUT_ACTIONS;
  })() : (() => {
const filtered = input.filter((item): item is TerminalShortcutAction =>
    Boolean(
      item
      && typeof item === 'object'
      && typeof (item as TerminalShortcutAction).id === 'string'
      && typeof (item as TerminalShortcutAction).label === 'string'
      && typeof (item as TerminalShortcutAction).sequence === 'string'
      && typeof (item as TerminalShortcutAction).order === 'number'
      && ((item as TerminalShortcutAction).row === 'top-scroll' || (item as TerminalShortcutAction).row === 'bottom-scroll'),
    ),
  );
return filtered.length > 0 ? normalizeShortcutActions(filtered) : createDefaultShortcutActions();
})();
}

export const SHORTCUT_ACTION_STORAGE_TABLE = createStorageSchemaTable({
  actions: {
    kind: 'custom',
    key: STORAGE_KEYS.SHORTCUT_ACTIONS,
    fallback: DEFAULT_SHORTCUT_ACTIONS,
    parse: (raw): TerminalShortcutAction[] => (raw ? loadShortcutActions(JSON.parse(raw)) : DEFAULT_SHORTCUT_ACTIONS),
    serialize: (actions: TerminalShortcutAction[]) => JSON.stringify(sortShortcutActions(actions)),
  },
});

export function useShortcutActionStorage() {
  const [shortcutActions, setShortcutActionsState] = useState<TerminalShortcutAction[]>(DEFAULT_SHORTCUT_ACTIONS);

  useEffect(() => {
    setShortcutActionsState(SHORTCUT_ACTION_STORAGE_TABLE.actions.read());
  }, []);

  const setShortcutActions = useCallback((nextShortcutActions: TerminalShortcutAction[]) => {
    const sorted = sortShortcutActions(nextShortcutActions);
    setShortcutActionsState(sorted);
    SHORTCUT_ACTION_STORAGE_TABLE.actions.write(sorted);
  }, []);

  const resetShortcutActions = useCallback(() => {
    setShortcutActions(DEFAULT_SHORTCUT_ACTIONS);
  }, [setShortcutActions]);

  return {
    shortcutActions,
    setShortcutActions,
    resetShortcutActions,
  };
}
