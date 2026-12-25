// @policy-pep
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  applyPermissionCheckResults,
  buildInitialPermissionItems,
  isPermissionSatisfied,
  shouldAutoOpenPermissionChecklist,
  summarizePermissionChecklist,
  type PermissionChecklistAdapter,
  type PermissionChecklistSummary,
  type PermissionItemState,
} from '../domain/permission-checklist';
import { createStorageSchemaTable } from '../fsm/storage-schema-table';

const DISMISSED_STORAGE_PREFIX = 'zterm:permission-checklist-dismissed:v1:';

export function createPermissionChecklistStorageCell(platform: string) {
  return createStorageSchemaTable({
    dismissedVersion: {
      kind: 'custom',
      key: `${DISMISSED_STORAGE_PREFIX}${platform}`,
      fallback: null as string | null,
      parse: (raw) => raw,
      serialize: (version: string | null) => version,
    },
  }).dismissedVersion;
}

export interface UsePermissionChecklistResult {
  items: PermissionItemState[];
  summary: PermissionChecklistSummary;
  isOpen: boolean;
  hasChecked: boolean;
  isChecking: boolean;
  isActivatingAll: boolean;
  activeRequestId: string | null;
  open: () => void;
  close: () => void;
  dismiss: () => void;
  refresh: () => Promise<PermissionItemState[]>;
  requestPermission: (id: string) => Promise<void>;
  activateAllPending: () => Promise<void>;
}

export function usePermissionChecklist(
  adapter: PermissionChecklistAdapter,
): UsePermissionChecklistResult {
  const dismissedCell = useMemo(
    () => createPermissionChecklistStorageCell(adapter.platform),
    [adapter.platform],
  );
  const currentVersion = adapter.storageVersionKey ?? 'default';

  const [items, setItems] = useState<PermissionItemState[]>(() =>
    buildInitialPermissionItems(adapter.items),
  );
  const itemsRef = useRef(items);
  itemsRef.current = items;

  const [hasChecked, setHasChecked] = useState(false);
  const [isChecking, setIsChecking] = useState(false);
  const [isOpen, setIsOpen] = useState(false);
  const [isActivatingAll, setIsActivatingAll] = useState(false);
  const [activeRequestId, setActiveRequestId] = useState<string | null>(null);
  const autoOpenedOnceRef = useRef(false);

  const summary = useMemo(() => summarizePermissionChecklist(items), [items]);

  const updateItemById = useCallback((id: string, patch: Partial<PermissionItemState>) => {
    setItems((prev) => {
      const next = prev.map((item) => (item.id === id ? { ...item, ...patch } : item));
      itemsRef.current = next;
      return next;
    });
  }, []);

  const refresh = useCallback(async (): Promise<PermissionItemState[]> => {
if ((!adapter.enabled)) return itemsRef.current;
return (async () => {
setIsChecking(true);
try {
      const results = await adapter.checkAll();
      const nextItems = applyPermissionCheckResults(itemsRef.current, results);
      itemsRef.current = nextItems;
      setItems(nextItems);
      setHasChecked(true);
      const nextSummary = summarizePermissionChecklist(nextItems);
      const dismissedForCurrentInstall = dismissedCell.read() === currentVersion;
      if ((!autoOpenedOnceRef.current
        && shouldAutoOpenPermissionChecklist({
          enabled: adapter.enabled,
          hasChecked: true,
          allGranted: nextSummary.allGranted,
          dismissedForCurrentInstall,
        }))) {
        autoOpenedOnceRef.current = true;
        setIsOpen(true);
      }
      return nextItems;
    } finally {
      setIsChecking(false);
    }
})();
}, [adapter, currentVersion, dismissedCell]);

  const requestPermission = useCallback(
    async (id: string): Promise<void> => {
if ((!adapter.enabled)) return;
return (async () => {
setActiveRequestId(id);
updateItemById(id, { requesting: true });
try {
        const result = await adapter.requestOne(id);
        updateItemById(id, { status: result.status, detail: result.detail, requesting: false });
      } catch (error) {
        updateItemById(id, {
          status: 'denied',
          detail: error instanceof Error ? error.message : String(error),
          requesting: false,
        });
      } finally {
        setActiveRequestId((curr) => (curr === id ? null : curr));
      }
})();
},
    [adapter, updateItemById],
  );

  const activateAllPending = useCallback(async (): Promise<void> => {
if ((!adapter.enabled || isActivatingAll)) return;
return (async () => {
setIsActivatingAll(true);
try {
      const currentItems = await refresh();
      const pending = currentItems.filter((item) => !isPermissionSatisfied(item.status));
      flowLabel1: for (const item of pending) {
        await requestPermission(item.id);
                if ((item.opensSystemSettings)) {
          break flowLabel1;
        }
      }
      await refresh();
    } finally {
      setIsActivatingAll(false);
    }
})();
}, [adapter.enabled, isActivatingAll, refresh, requestPermission]);

  const open = useCallback(() => {
    setIsOpen(true);
    void refresh();
  }, [refresh]);

  const close = useCallback(() => {
    setIsOpen(false);
  }, []);

  const dismiss = useCallback(() => {
    dismissedCell.write(currentVersion);
    setIsOpen(false);
  }, [currentVersion, dismissedCell]);

  useEffect(() => {
if ((!adapter.enabled)) return;
void refresh();
}, [adapter.enabled, refresh]);

  useEffect(() => {
if ((!adapter.enabled || !isOpen)) { return; } else {
const handleResume = () => {
      void refresh();
    };
const handleVisibility = () => {
      if ((typeof document !== 'undefined' && document.visibilityState === 'visible')) {
        void refresh();
      }
    };
if ((typeof window !== 'undefined')) { window.addEventListener('focus', handleResume); }
if ((typeof document !== 'undefined')) { document.addEventListener('visibilitychange', handleVisibility); }
const unsubscribeAdapter = adapter.subscribeAppResume?.(handleResume);
return () => {
      if ((typeof window !== 'undefined')) { window.removeEventListener('focus', handleResume); }
      if ((typeof document !== 'undefined')) { document.removeEventListener('visibilitychange', handleVisibility); }
      unsubscribeAdapter?.();
    };
}
}, [adapter, isOpen, refresh]);

  return {
    items,
    summary,
    isOpen,
    hasChecked,
    isChecking,
    isActivatingAll,
    activeRequestId,
    open,
    close,
    dismiss,
    refresh,
    requestPermission,
    activateAllPending,
  };
}
