import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  applyPermissionCheckResults,
  buildInitialPermissionItems,
  buildLostPermissionSignature,
  detectLostPermissionIds,
  isPermissionSatisfied,
  mergePersistedGrantedIds,
  shouldAutoOpenPermissionChecklist,
  summarizePermissionChecklist,
  type PermissionChecklistAdapter,
  type PermissionChecklistSummary,
  type PermissionItemState,
} from '../domain/permission-checklist';
import { createStorageSchemaTable } from '../fsm/storage-schema-table';

const DISMISSED_STORAGE_PREFIX = 'zterm:permission-checklist-dismissed:v1:';
const GRANTED_STORAGE_PREFIX = 'zterm:permission-checklist-granted:v1:';
const RESUME_REFRESH_THROTTLE_MS = 400;

function parseGrantedIds(raw: string | null): string[] {
  if (!raw) {
    return [];
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((entry): entry is string => typeof entry === 'string' && entry.length > 0)
      : [];
  } catch {
    return [];
  }
}

export function createPermissionChecklistStorageCells(platform: string) {
  return createStorageSchemaTable({
    dismissedVersion: {
      kind: 'custom',
      key: `${DISMISSED_STORAGE_PREFIX}${platform}`,
      fallback: null as string | null,
      parse: (raw) => raw,
      serialize: (version: string | null) => version,
    },
    grantedIds: {
      kind: 'custom',
      key: `${GRANTED_STORAGE_PREFIX}${platform}`,
      fallback: [] as string[],
      parse: parseGrantedIds,
      serialize: (ids: string[]) => JSON.stringify(ids),
    },
  });
}

export function createPermissionChecklistStorageCell(platform: string) {
  return createPermissionChecklistStorageCells(platform).dismissedVersion;
}

export interface UsePermissionChecklistResult {
  items: PermissionItemState[];
  lostPermissionIds: string[];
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
  const storageCells = useMemo(
    () => createPermissionChecklistStorageCells(adapter.platform),
    [adapter.platform],
  );
  const currentVersion = adapter.storageVersionKey ?? 'default';

  const [items, setItems] = useState<PermissionItemState[]>(() =>
    buildInitialPermissionItems(adapter.items),
  );
  const itemsRef = useRef(items);
  itemsRef.current = items;

  const [lostPermissionIds, setLostPermissionIds] = useState<string[]>([]);
  const lostPermissionIdsRef = useRef<string[]>([]);
  lostPermissionIdsRef.current = lostPermissionIds;

  const [hasChecked, setHasChecked] = useState(false);
  const [isChecking, setIsChecking] = useState(false);
  const [isOpen, setIsOpen] = useState(false);
  const [isActivatingAll, setIsActivatingAll] = useState(false);
  const [activeRequestId, setActiveRequestId] = useState<string | null>(null);
  const autoOpenedOnceRef = useRef(false);
  const dismissedLostSignatureRef = useRef<string | null>(null);
  const inFlightRefreshRef = useRef<Promise<PermissionItemState[]> | null>(null);
  const lastEventRefreshAtRef = useRef(0);

  const summary = useMemo(() => summarizePermissionChecklist(items), [items]);

  const updateItemById = useCallback((id: string, patch: Partial<PermissionItemState>) => {
    setItems((prev) => {
      const next = prev.map((item) => (item.id === id ? { ...item, ...patch } : item));
      itemsRef.current = next;
      return next;
    });
  }, []);

  const refresh = useCallback(async (): Promise<PermissionItemState[]> => {
    if (!adapter.enabled) {
      return itemsRef.current;
    }
    if (inFlightRefreshRef.current) {
      return inFlightRefreshRef.current;
    }
    const task = (async () => {
      setIsChecking(true);
      try {
        const results = await adapter.checkAll();
        const nextItems = applyPermissionCheckResults(itemsRef.current, results);
        itemsRef.current = nextItems;
        setItems(nextItems);
        setHasChecked(true);
        const persistedGranted = storageCells.grantedIds.read();
        const lostIds = detectLostPermissionIds(persistedGranted, nextItems);
        const mergedGranted = mergePersistedGrantedIds(persistedGranted, nextItems);
        if (mergedGranted.length !== persistedGranted.length) {
          storageCells.grantedIds.write(mergedGranted);
        }
        lostPermissionIdsRef.current = lostIds;
        setLostPermissionIds(lostIds);
        const lostSig = buildLostPermissionSignature(lostIds);
        if (lostIds.length === 0) {
          dismissedLostSignatureRef.current = null;
        }
        const nextSummary = summarizePermissionChecklist(nextItems);
        const dismissedForCurrentInstall = storageCells.dismissedVersion.read() === currentVersion;
        const shouldAutoOpen = shouldAutoOpenPermissionChecklist({
          enabled: adapter.enabled,
          hasChecked: true,
          allGranted: nextSummary.allGranted,
          dismissedForCurrentInstall,
          lostPermissionCount: lostIds.length,
          currentLostSignature: lostSig,
          dismissedLostSignature: dismissedLostSignatureRef.current,
        });
        if (shouldAutoOpen && (!autoOpenedOnceRef.current || lostIds.length > 0)) {
          autoOpenedOnceRef.current = true;
          setIsOpen(true);
        }
        return nextItems;
      } finally {
        setIsChecking(false);
        inFlightRefreshRef.current = null;
      }
    })();
    inFlightRefreshRef.current = task;
    return task;
  }, [adapter, currentVersion, storageCells]);

  const requestPermission = useCallback(
    async (id: string): Promise<void> => {
      if (!adapter.enabled) {
        return;
      }
      setActiveRequestId(id);
      updateItemById(id, { requesting: true });
      try {
        const result = await adapter.requestOne(id);
        updateItemById(id, { status: result.status, detail: result.detail, requesting: false });
        if (result.status === 'granted') {
          const persistedGranted = storageCells.grantedIds.read();
          const mergedGranted = mergePersistedGrantedIds(persistedGranted, itemsRef.current);
          if (mergedGranted.length !== persistedGranted.length) {
            storageCells.grantedIds.write(mergedGranted);
          }
          const remainingLost = detectLostPermissionIds(mergedGranted, itemsRef.current);
          lostPermissionIdsRef.current = remainingLost;
          setLostPermissionIds(remainingLost);
          if (remainingLost.length === 0) {
            dismissedLostSignatureRef.current = null;
          }
        }
      } catch (error) {
        updateItemById(id, {
          status: 'denied',
          detail: error instanceof Error ? error.message : String(error),
          requesting: false,
        });
      } finally {
        setActiveRequestId((curr) => (curr === id ? null : curr));
      }
    },
    [adapter, storageCells, updateItemById],
  );

  const activateAllPending = useCallback(async (): Promise<void> => {
    if (!adapter.enabled || isActivatingAll) {
      return;
    }
    setIsActivatingAll(true);
    try {
      const currentItems = await refresh();
      const pending = currentItems.filter((item) => !isPermissionSatisfied(item.status));
      for (const item of pending) {
        await requestPermission(item.id);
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
    storageCells.dismissedVersion.write(currentVersion);
    dismissedLostSignatureRef.current = buildLostPermissionSignature(lostPermissionIdsRef.current);
    setIsOpen(false);
  }, [currentVersion, storageCells]);

  useEffect(() => {
    if (!adapter.enabled) {
      return undefined;
    }
    void refresh();
    return undefined;
  }, [adapter.enabled, refresh]);

  useEffect(() => {
    if (!adapter.enabled) {
      return undefined;
    }
    const triggerRefreshThrottled = () => {
      const now = Date.now();
      if (now - lastEventRefreshAtRef.current < RESUME_REFRESH_THROTTLE_MS) {
        return;
      }
      lastEventRefreshAtRef.current = now;
      void refresh();
    };
    const handleVisibility = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
        triggerRefreshThrottled();
      }
    };
    if (typeof window !== 'undefined') {
      window.addEventListener('focus', triggerRefreshThrottled);
    }
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibility);
    }
    const unsubscribeResume = adapter.subscribeAppResume?.(triggerRefreshThrottled);
    const unsubscribePermChange = adapter.subscribePermissionChange?.(triggerRefreshThrottled);
    return () => {
      if (typeof window !== 'undefined') {
        window.removeEventListener('focus', triggerRefreshThrottled);
      }
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleVisibility);
      }
      unsubscribeResume?.();
      unsubscribePermChange?.();
    };
  }, [adapter, refresh]);

  return {
    items,
    lostPermissionIds,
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
