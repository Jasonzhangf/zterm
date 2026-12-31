import {
  REMOTE_WINDOW_SHORTCUTS_STORAGE_KEY,
  createDefaultMacQuickBarShortcuts,
  createStorageSchemaTable,
  createTypedSignalChannel,
  fetchAccountRemoteWindowShortcuts,
  mergeMacQuickBarWithLegacyAndSynced,
  normalizeRemoteWindowShortcutUpdatedAt,
  normalizeSyncedRemoteWindowShortcuts,
  pushAccountRemoteWindowShortcuts,
  readCanonicalRemoteWindowShortcutsCache,
  reconcileRemoteWindowShortcutCatalog,
  resolveDefaultBrowserStorage,
  type SyncedRemoteWindowShortcutCatalogSnapshot,
  type SyncedRemoteWindowShortcutItem,
} from '@zterm/shared';
import {
  readMacRelayAccount,
  type MacRelayAccountState,
} from '../server-directory/MacRelayAccount';

export const MAC_SHORTCUT_CATALOG_STORAGE_KEY = REMOTE_WINDOW_SHORTCUTS_STORAGE_KEY;
export const MAC_LEGACY_CUSTOM_SHORTCUTS_STORAGE_KEY = 'zterm:mac-rw-custom-shortcuts:v1';
export const MAC_LEGACY_SHORTCUT_CATALOG_V2_KEY = 'zterm:mac-rw-shortcut-catalog:v2';
export const MAC_SHORTCUT_DEVICE_ID = 'zterm-mac-client';

interface StoredShortcutCatalogEnvelope {
  schemaVersion: 2;
  items: SyncedRemoteWindowShortcutItem[];
  updatedAt: number;
  updatedByDeviceId?: string;
}

interface LegacyMacShortcutLike {
  id: string;
  label: string;
  key?: string;
  code?: string;
  sequence?: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
  custom?: boolean;
}

const EMPTY_ENVELOPE: StoredShortcutCatalogEnvelope = {
  schemaVersion: 2,
  items: [],
  updatedAt: 0,
};

function parseCatalogEnvelope(raw: string | null): StoredShortcutCatalogEnvelope {
  if (!raw) return EMPTY_ENVELOPE;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (Array.isArray(parsed)) {
      return {
        schemaVersion: 2,
        items: normalizeSyncedRemoteWindowShortcuts(parsed),
        updatedAt: 0,
      };
    }
    if (typeof parsed === 'object' && parsed !== null) {
      const obj = parsed as { items?: unknown; updatedAt?: unknown; updatedByDeviceId?: unknown };
      const updatedByDeviceId = typeof obj.updatedByDeviceId === 'string' && obj.updatedByDeviceId.trim()
        ? obj.updatedByDeviceId.trim().slice(0, 128)
        : undefined;
      return {
        schemaVersion: 2,
        items: normalizeSyncedRemoteWindowShortcuts(obj.items),
        updatedAt: normalizeRemoteWindowShortcutUpdatedAt(obj.updatedAt),
        ...(updatedByDeviceId ? { updatedByDeviceId } : {}),
      };
    }
  } catch {
    // ignore corrupt storage
  }
  return EMPTY_ENVELOPE;
}

export const MAC_SHORTCUT_CATALOG_STORAGE_TABLE = createStorageSchemaTable({
  legacyCustom: {
    kind: 'custom',
    key: MAC_LEGACY_CUSTOM_SHORTCUTS_STORAGE_KEY,
    fallback: [] as LegacyMacShortcutLike[],
    parse(raw) {
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    },
    serialize: (items) => JSON.stringify(items),
  },
  catalog: {
    kind: 'custom',
    key: MAC_SHORTCUT_CATALOG_STORAGE_KEY,
    fallback: EMPTY_ENVELOPE,
    parse: (raw) => parseCatalogEnvelope(raw),
    serialize: (envelope) => JSON.stringify(envelope),
  },
  legacyCatalogV2: {
    kind: 'custom',
    key: MAC_LEGACY_SHORTCUT_CATALOG_V2_KEY,
    fallback: EMPTY_ENVELOPE,
    parse: (raw) => parseCatalogEnvelope(raw),
    serialize: (envelope) => JSON.stringify(envelope),
  },
});

const macShortcutCatalogChannel = createTypedSignalChannel<SyncedRemoteWindowShortcutCatalogSnapshot>();

let cachedSnapshot: SyncedRemoteWindowShortcutCatalogSnapshot | null = null;

function materializeSnapshot(envelope: StoredShortcutCatalogEnvelope): SyncedRemoteWindowShortcutCatalogSnapshot {
  if (envelope.updatedAt > 0) {
    return {
      items: envelope.items,
      updatedAt: envelope.updatedAt,
      ...(envelope.updatedByDeviceId ? { updatedByDeviceId: envelope.updatedByDeviceId } : {}),
    };
  }
  const legacyCustom = MAC_SHORTCUT_CATALOG_STORAGE_TABLE.legacyCustom.read();
  const merged = envelope.items.length > 0 || legacyCustom.length > 0
    ? mergeMacQuickBarWithLegacyAndSynced(envelope.items, legacyCustom)
    : createDefaultMacQuickBarShortcuts();
  return {
    items: merged,
    updatedAt: 0,
  };
}

function persistAndPublish(snapshot: SyncedRemoteWindowShortcutCatalogSnapshot): SyncedRemoteWindowShortcutCatalogSnapshot {
  const normalized: SyncedRemoteWindowShortcutCatalogSnapshot = {
    items: normalizeSyncedRemoteWindowShortcuts(snapshot.items),
    updatedAt: normalizeRemoteWindowShortcutUpdatedAt(snapshot.updatedAt),
    ...(snapshot.updatedByDeviceId ? { updatedByDeviceId: snapshot.updatedByDeviceId } : {}),
  };
  const envelope: StoredShortcutCatalogEnvelope = {
    schemaVersion: 2,
    items: normalized.items,
    updatedAt: normalized.updatedAt,
    ...(normalized.updatedByDeviceId ? { updatedByDeviceId: normalized.updatedByDeviceId } : {}),
  };
  cachedSnapshot = normalized;
  MAC_SHORTCUT_CATALOG_STORAGE_TABLE.catalog.write(envelope);
  macShortcutCatalogChannel.publish(normalized);
  return normalized;
}

export function resetMacShortcutCatalogCacheForTests(): void {
  cachedSnapshot = null;
}

export function readMacShortcutCatalogSnapshot(): SyncedRemoteWindowShortcutCatalogSnapshot {
  const stored = MAC_SHORTCUT_CATALOG_STORAGE_TABLE.catalog.read();
  if (stored.items.length === 0 && stored.updatedAt === 0 && resolveDefaultBrowserStorage('local')) {
    const legacyV2 = MAC_SHORTCUT_CATALOG_STORAGE_TABLE.legacyCatalogV2.read();
    if (legacyV2.items.length > 0 || legacyV2.updatedAt > 0) {
      const migrated = materializeSnapshot(legacyV2);
      cachedSnapshot = migrated;
      return migrated;
    }
    const canonicalFallback = readCanonicalRemoteWindowShortcutsCache(resolveDefaultBrowserStorage('local'));
    if (canonicalFallback && canonicalFallback.items.length > 0) {
      cachedSnapshot = canonicalFallback;
      return canonicalFallback;
    }
  }
  const next = materializeSnapshot(stored);
  cachedSnapshot = next;
  return next;
}

export function subscribeMacShortcutCatalog(
  listener: (snapshot: SyncedRemoteWindowShortcutCatalogSnapshot) => void,
): () => void {
  const unsubChannel = macShortcutCatalogChannel.subscribe(listener);
  const onStorage = (event: StorageEvent) => {
    if (event.key !== MAC_SHORTCUT_CATALOG_STORAGE_KEY) return;
    const next = materializeSnapshot(parseCatalogEnvelope(event.newValue));
    cachedSnapshot = next;
    listener(next);
  };
  if (typeof window !== 'undefined') {
    window.addEventListener('storage', onStorage);
  }
  return () => {
    unsubChannel();
    if (typeof window !== 'undefined') {
      window.removeEventListener('storage', onStorage);
    }
  };
}

export function applyRemoteMacShortcutCatalog(
  remote: SyncedRemoteWindowShortcutCatalogSnapshot,
): SyncedRemoteWindowShortcutCatalogSnapshot {
  const current = readMacShortcutCatalogSnapshot();
  const reconciled = reconcileRemoteWindowShortcutCatalog(current, remote, 'mac');
  if (!reconciled.changed) return current;
  return persistAndPublish(reconciled.snapshot);
}

export interface CommitMacShortcutCatalogOptions {
  relayAccount?: MacRelayAccountState | null;
  onDaemonSync?: (snapshot: SyncedRemoteWindowShortcutCatalogSnapshot) => void;
  fetchFn?: typeof fetch;
}

export function commitMacShortcutCatalog(
  nextItems: readonly SyncedRemoteWindowShortcutItem[],
  options: CommitMacShortcutCatalogOptions = {},
): SyncedRemoteWindowShortcutCatalogSnapshot {
  const current = cachedSnapshot ?? readMacShortcutCatalogSnapshot();
  const updatedAt = Math.max(Date.now(), current.updatedAt + 1);
  const snapshot = persistAndPublish({
    items: normalizeSyncedRemoteWindowShortcuts(nextItems),
    updatedAt,
    updatedByDeviceId: MAC_SHORTCUT_DEVICE_ID,
  });

  options.onDaemonSync?.(snapshot);

  const account = options.relayAccount !== undefined ? options.relayAccount : readMacRelayAccount();
  if (account?.relayBaseUrl && account?.accessToken) {
    void pushAccountRemoteWindowShortcuts({
      relayBaseUrl: account.relayBaseUrl,
      accessToken: account.accessToken,
      items: snapshot.items,
      updatedAt: snapshot.updatedAt,
      updatedByDeviceId: MAC_SHORTCUT_DEVICE_ID,
      fetchFn: options.fetchFn,
    })
      .then((result) => {
        if (!result) return;
        if (!result.applied || result.updatedAt > snapshot.updatedAt) {
          applyRemoteMacShortcutCatalog({
            items: result.items,
            updatedAt: result.updatedAt,
            updatedByDeviceId: result.updatedByDeviceId,
          });
        }
      })
      .catch((error) => {
        console.warn('[mac-shortcut-catalog-store] failed pushing shortcuts to relay:', error);
      });
  }

  return snapshot;
}

export async function pullAccountMacShortcutCatalog(
  account?: MacRelayAccountState | null,
  fetchFn?: typeof fetch,
): Promise<SyncedRemoteWindowShortcutCatalogSnapshot | null> {
  const resolved = account !== undefined ? account : readMacRelayAccount();
  if (!resolved?.relayBaseUrl || !resolved?.accessToken) return null;
  const remote = await fetchAccountRemoteWindowShortcuts({
    relayBaseUrl: resolved.relayBaseUrl,
    accessToken: resolved.accessToken,
    fetchFn,
  });
  if (!remote) return null;

  const local = readMacShortcutCatalogSnapshot();
  if (remote.updatedAt > local.updatedAt) {
    return applyRemoteMacShortcutCatalog(remote);
  }
  if (remote.updatedAt === 0 && local.updatedAt > 0) {
    await pushAccountRemoteWindowShortcuts({
      relayBaseUrl: resolved.relayBaseUrl,
      accessToken: resolved.accessToken,
      items: local.items,
      updatedAt: local.updatedAt,
      updatedByDeviceId: local.updatedByDeviceId || MAC_SHORTCUT_DEVICE_ID,
      fetchFn,
    });
    return local;
  }
  return local;
}
