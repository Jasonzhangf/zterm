import {
  normalizeRemoteWindowShortcutUpdatedAt,
  normalizeSyncedRemoteWindowShortcuts,
  type SyncedRemoteWindowShortcutCatalogSnapshot,
  type SyncedRemoteWindowShortcutItem,
} from '@zterm/shared';
import { RelayUserJsonSidecarStore } from './json-sidecar-store';

export const RELAY_REMOTE_WINDOW_SHORTCUTS_SCHEMA_VERSION = 1 as const;

export interface RemoteWindowShortcutsWriteResult extends SyncedRemoteWindowShortcutCatalogSnapshot {
  readonly applied: boolean;
}

interface StoredRemoteWindowShortcutsRecord {
  items: SyncedRemoteWindowShortcutItem[];
  updatedAt: number;
  updatedByDeviceId?: string;
}

function normalizeOptionalDeviceId(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, 128) : undefined;
}

function normalizeRecord(raw: unknown): StoredRemoteWindowShortcutsRecord {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return { items: [], updatedAt: 0 };
  }
  const obj = raw as Record<string, unknown>;
  const updatedByDeviceId = normalizeOptionalDeviceId(obj.updatedByDeviceId);
  return {
    items: normalizeSyncedRemoteWindowShortcuts(obj.items),
    updatedAt: normalizeRemoteWindowShortcutUpdatedAt(obj.updatedAt),
    ...(updatedByDeviceId ? { updatedByDeviceId } : {}),
  };
}

/**
 * JSON-file fallback for account-scoped remote-window shortcuts when the relay
 * runs without SQLite. LWW semantics match `RelaySqliteStore`.
 */
export class RelayRemoteWindowShortcutsStore {
  private readonly sidecar: RelayUserJsonSidecarStore<StoredRemoteWindowShortcutsRecord>;

  constructor(filePath: string) {
    this.sidecar = new RelayUserJsonSidecarStore({
      filePath,
      tempPrefix: 'remote-window-shortcuts',
      normalizeValue: normalizeRecord,
    });
  }

  read(userId: string): SyncedRemoteWindowShortcutCatalogSnapshot {
    const existing = this.sidecar.readDocument().users[userId];
    return existing ? { ...existing, items: existing.items.map((item) => ({ ...item })) } : { items: [], updatedAt: 0 };
  }

  write(userId: string, rawIncoming: unknown): RemoteWindowShortcutsWriteResult {
    const obj = (typeof rawIncoming === 'object' && rawIncoming !== null && !Array.isArray(rawIncoming))
      ? (rawIncoming as Record<string, unknown>)
      : (() => { throw new Error('invalid remote-window shortcuts payload'); })();
    if (!Array.isArray(obj.items)) {
      throw new Error('items must be an array');
    }
    const items = normalizeSyncedRemoteWindowShortcuts(obj.items);
    const updatedAt = normalizeRemoteWindowShortcutUpdatedAt(obj.updatedAt) || Math.max(1, Date.now());
    const updatedByDeviceId = normalizeOptionalDeviceId(obj.updatedByDeviceId);

    const doc = this.sidecar.readDocument();
    const current = doc.users[userId] ?? { items: [], updatedAt: 0 };
    if (updatedAt < current.updatedAt) {
      return {
        applied: false,
        items: current.items.map((item) => ({ ...item })),
        updatedAt: current.updatedAt,
        ...(current.updatedByDeviceId ? { updatedByDeviceId: current.updatedByDeviceId } : {}),
      };
    }

    const next: StoredRemoteWindowShortcutsRecord = {
      items,
      updatedAt,
      ...(updatedByDeviceId ? { updatedByDeviceId } : {}),
    };
    doc.users[userId] = next;
    this.sidecar.writeDocumentAtomic(doc);
    return {
      applied: true,
      items: next.items.map((item) => ({ ...item })),
      updatedAt: next.updatedAt,
      ...(next.updatedByDeviceId ? { updatedByDeviceId: next.updatedByDeviceId } : {}),
    };
  }
}
