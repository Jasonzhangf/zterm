// @policy-table
import { useCallback, useEffect, useState } from 'react';
import { createStorageSchemaTable } from '@zterm/shared';
import type { QuickAction } from '../lib/types';
import { DEFAULT_QUICK_ACTIONS, STORAGE_KEYS } from '../lib/types';

function sortQuickActions(actions: QuickAction[]) {
  return [...actions].sort((left, right) => left.order - right.order);
}

export const QUICK_ACTION_STORAGE_TABLE = createStorageSchemaTable({
  actions: {
    kind: 'custom',
    key: STORAGE_KEYS.QUICK_ACTIONS,
    fallback: DEFAULT_QUICK_ACTIONS,
    parse: (raw): QuickAction[] => {
return (!raw) ? (() => { return DEFAULT_QUICK_ACTIONS; })() : (() => {
const parsed = JSON.parse(raw) as unknown;
return Array.isArray(parsed) ? sortQuickActions(parsed as QuickAction[]) : DEFAULT_QUICK_ACTIONS;
})();
},
    serialize: (actions: QuickAction[]) => JSON.stringify(sortQuickActions(actions)),
  },
});

export function useQuickActionStorage() {
  const [quickActions, setQuickActionsState] = useState<QuickAction[]>(DEFAULT_QUICK_ACTIONS);

  useEffect(() => {
    setQuickActionsState(QUICK_ACTION_STORAGE_TABLE.actions.read());
  }, []);

  const setQuickActions = useCallback((nextQuickActions: QuickAction[]) => {
    const sorted = sortQuickActions(nextQuickActions);
    setQuickActionsState(sorted);
    QUICK_ACTION_STORAGE_TABLE.actions.write(sorted);
  }, []);

  const resetQuickActions = useCallback(() => {
    setQuickActions(DEFAULT_QUICK_ACTIONS);
  }, [setQuickActions]);

  return {
    quickActions,
    setQuickActions,
    resetQuickActions,
  };
}
