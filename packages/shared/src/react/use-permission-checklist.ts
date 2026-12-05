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

const DISMISSED_STORAGE_PREFIX = 'zterm:permission-checklist-dismissed:v1:';

function readDismissedVersion(storageKey: string): string | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage.getItem(storageKey) : null;
  } catch {
    return null;
  }
}

function writeDismissedVersion(storageKey: string, version: string): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(storageKey, version);
    }
  } catch {
    // ignore storage errors
  }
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
  const storageKey = `${DISMISSED_STORAGE_PREFIX}${adapter.platform}`;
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

  const refresh = useCallback(async (): Promise<PermissionItemState[]> => {
    if (!adapter.enabled) {
      return itemsRef.current;
    }
    setIsChecking(true);
    try {
      const results = await adapter.checkAll();
      const nextItems = applyPermissionCheckResults(itemsRef.current, results);
      itemsRef.current = nextItems;
      setItems(nextItems);
      setHasChecked(true);
      const nextSummary = summarizePermissionChecklist(nextItems);
      const dismissedForCurrentInstall = readDismissedVersion(storageKey) === currentVersion;
      if (
        !autoOpenedOnceRef.current
        && shouldAutoOpenPermissionChecklist({
          enabled: adapter.enabled,
          hasChecked: true,
          allGranted: nextSummary.allGranted,
          dismissedForCurrentInstall,
        })
      ) {
        autoOpenedOnceRef.current = true;
        setIsOpen(true);
      }
      return nextItems;
    } finally {
      setIsChecking(false);
    }
  }, [adapter, currentVersion, storageKey]);

  const requestPermission = useCallback(
    async (id: string): Promise<void> => {
      if (!adapter.enabled) return;
      setActiveRequestId(id);
      setItems((prev) =>
        prev.map((item) => (item.id === id ? { ...item, requesting: true } : item)),
      );
      try {
        const result = await adapter.requestOne(id);
        setItems((prev) => {
          const next = prev.map((item) =>
            item.id === id
              ? {
                  ...item,
                  status: result.status,
                  detail: result.detail,
                  requesting: false,
                }
              : item,
          );
          itemsRef.current = next;
          return next;
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        setItems((prev) => {
          const next = prev.map((item) =>
            item.id === id
              ? {
                  ...item,
                  status: 'denied' as const,
                  detail: message,
                  requesting: false,
                }
              : item,
          );
          itemsRef.current = next;
          return next;
        });
      } finally {
        setActiveRequestId((curr) => (curr === id ? null : curr));
      }
    },
    [adapter],
  );

  const activateAllPending = useCallback(async (): Promise<void> => {
    if (!adapter.enabled || isActivatingAll) return;
    setIsActivatingAll(true);
    try {
      const currentItems = await refresh();
      const pending = currentItems.filter((item) => !isPermissionSatisfied(item.status));
      for (const item of pending) {
        await requestPermission(item.id);
        // If an item opens an external system settings screen, pause sequential loop
        // so the user can toggle the switch and return; app resume will refresh statuses.
        if (item.opensSystemSettings) {
          break;
        }
      }
      await refresh();
    } finally {
      setIsActivatingAll(false);
    }
  }, [adapter.enabled, isActivatingAll, refresh, requestPermission]);

  const open = useCallback(() => {
    setIsOpen(true);
    void refresh();
  }, [refresh]);

  const close = useCallback(() => {
    setIsOpen(false);
  }, []);

  const dismiss = useCallback(() => {
    writeDismissedVersion(storageKey, currentVersion);
    setIsOpen(false);
  }, [currentVersion, storageKey]);

  // Initial check right after startup
  useEffect(() => {
    if (!adapter.enabled) return;
    void refresh();
  }, [adapter.enabled, refresh]);

  // Auto-refresh when returning from OS permission dialog or system settings
  useEffect(() => {
    if (!adapter.enabled || !isOpen) return;
    const handleResume = () => {
      void refresh();
    };
    const handleVisibility = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
        void refresh();
      }
    };
    if (typeof window !== 'undefined') {
      window.addEventListener('focus', handleResume);
    }
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibility);
    }
    const unsubscribeAdapter = adapter.subscribeAppResume?.(handleResume);
    return () => {
      if (typeof window !== 'undefined') {
        window.removeEventListener('focus', handleResume);
      }
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleVisibility);
      }
      unsubscribeAdapter?.();
    };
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
