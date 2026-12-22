// @policy-table
import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import { dirname, join } from 'node:path';
import {
  LayoutSyncValidationError,
  SYNCED_LAYOUT_MAX_CLOUD_COUNT,
  SYNCED_LAYOUT_SCHEMA_VERSION,
  computeSyncedLayoutContentHash,
  parseSyncedWindowGroup,
  parseSyncedWindowGroupDraft,
  type SyncedWindowGroup,
  type SyncedWindowGroupDraft,
} from '@zterm/shared/workspace/synced-layout';

export interface LayoutSyncFileSystem {
  mkdirSync: typeof fs.mkdirSync;
  existsSync: typeof fs.existsSync;
  readFileSync: typeof fs.readFileSync;
  openSync: typeof fs.openSync;
  writeFileSync: typeof fs.writeFileSync;
  fsyncSync: typeof fs.fsyncSync;
  closeSync: typeof fs.closeSync;
  renameSync: typeof fs.renameSync;
  unlinkSync: typeof fs.unlinkSync;
}

const DEFAULT_FS: LayoutSyncFileSystem = {
  mkdirSync: fs.mkdirSync,
  existsSync: fs.existsSync,
  readFileSync: fs.readFileSync,
  openSync: fs.openSync,
  writeFileSync: fs.writeFileSync,
  fsyncSync: fs.fsyncSync,
  closeSync: fs.closeSync,
  renameSync: fs.renameSync,
  unlinkSync: fs.unlinkSync,
};

export class SyncedLayoutNotFoundError extends Error {
  readonly statusCode = 404;
  readonly code = 'layout_not_found';

  constructor(id: string) {
    super(`Synced layout ${id} was not found`);
    this.name = 'SyncedLayoutNotFoundError';
  }
}

export class SyncedLayoutConflictError extends Error {
  readonly statusCode = 409;
  readonly code: 'version_conflict' | 'name_conflict';
  readonly current: SyncedWindowGroup;

  constructor(
    code: 'version_conflict' | 'name_conflict',
    message: string,
    current: SyncedWindowGroup,
  ) {
    super(message);
    this.name = 'SyncedLayoutConflictError';
    this.code = code;
    this.current = current;
  }
}

interface StoredUserLayouts {
  layouts: SyncedWindowGroup[];
}

interface StoredLayoutSyncDocument {
  schemaVersion: 1;
  users: Record<string, StoredUserLayouts>;
}

function normalizeNameKey(name: string): string {
  return name.trim().toLocaleLowerCase();
}

export class RelayLayoutSyncStore {
  private readonly filePath: string;
  private readonly fsImpl: LayoutSyncFileSystem;

  constructor(filePath: string, fsImpl: LayoutSyncFileSystem = DEFAULT_FS) {
    this.filePath = filePath;
    this.fsImpl = fsImpl;
  }

  private readDocument(): StoredLayoutSyncDocument {
return (!this.fsImpl.existsSync(this.filePath)) ? (() => {
      return { schemaVersion: 1, users: {} };
    })() : (() => {
const raw = this.fsImpl.readFileSync(this.filePath, 'utf-8');
return (!raw.trim()) ? (() => {
      return { schemaVersion: 1, users: {} };
    })() : (() => {
const parsed = JSON.parse(raw) as unknown;
return (typeof parsed !== 'object'
      || parsed === null
      || Array.isArray(parsed)
      || (parsed as Record<string, unknown>).schemaVersion !== 1
      || typeof (parsed as Record<string, unknown>).users !== 'object'
      || (parsed as Record<string, unknown>).users === null) ? (() => {
      throw new Error('corrupted synced-layouts store');
    })() : (() => {
const rawUsers = (parsed as { users: Record<string, unknown> }).users;
const users: Record<string, StoredUserLayouts> = {};
for (const [userId, value] of Object.entries(rawUsers)) {
      ((typeof value !== 'object' || value === null) ? (() => {
        throw new Error(`corrupted synced-layouts entry for user ${userId}`);
      })() : undefined);
      const rawLayouts = (value as { layouts?: unknown }).layouts;
      ((!Array.isArray(rawLayouts)) ? (() => {
        throw new Error(`corrupted synced-layouts array for user ${userId}`);
      })() : undefined);
      users[userId] = {
        layouts: rawLayouts.map((entry, idx) =>
          parseSyncedWindowGroup(entry, `users.${userId}.layouts[${idx}]`),
        ),
      };
    }
return { schemaVersion: 1, users };
})();
})();
})();
}

  private writeDocumentAtomic(doc: StoredLayoutSyncDocument): void {
    const parentDir = dirname(this.filePath);
    this.fsImpl.mkdirSync(parentDir, { recursive: true, mode: 0o700 });
    const tempPath = join(
      parentDir,
      `.synced-layouts.${process.pid}.${randomUUID()}.tmp`,
    );
    const payload = `${JSON.stringify(doc, null, 2)}\n`;
    const fd = this.fsImpl.openSync(tempPath, 'wx', 0o600);
    let closed = false;
    try {
      this.fsImpl.writeFileSync(fd, payload, 'utf-8');
      this.fsImpl.fsyncSync(fd);
      this.fsImpl.closeSync(fd);
      closed = true;
      this.fsImpl.renameSync(tempPath, this.filePath);
    } catch (error) {
      ((!closed) ? (() => {
        try { this.fsImpl.closeSync(fd); } catch { /* noop */ }
      })() : undefined);
      try {
        ((this.fsImpl.existsSync(tempPath)) ? (() => { this.fsImpl.unlinkSync(tempPath); })() : undefined);
      } catch { /* noop */ }
      throw error;
    }
  }

  listLayouts(userId: string): SyncedWindowGroup[] {
    const doc = this.readDocument();
    const list = doc.users[userId]?.layouts ?? [];
    return [...list].sort((a, b) => b.updatedAt - a.updatedAt || a.name.localeCompare(b.name));
  }

  getLayout(userId: string, layoutId: string): SyncedWindowGroup {
const doc = this.readDocument();
const found = (doc.users[userId]?.layouts ?? []).find(entry => entry.id === layoutId);
return (!found) ? (() => {
      throw new SyncedLayoutNotFoundError(layoutId);
    })() : (() => {
return found;
})();
}

  createLayout(
    userId: string,
    input: { draft: SyncedWindowGroupDraft; updatedByDeviceId?: string },
  ): SyncedWindowGroup {
const draft = parseSyncedWindowGroupDraft(input.draft, 'layout');
const doc = this.readDocument();
const userBucket = doc.users[userId] ?? { layouts: [] };
const existingByName = userBucket.layouts.find(
      entry => normalizeNameKey(entry.name) === normalizeNameKey(draft.name),
    );
return (existingByName) ? (() => {
      throw new SyncedLayoutConflictError(
        'name_conflict',
        `Cloud layout named "${draft.name}" already exists`,
        existingByName,
      );
    })() : (userBucket.layouts.length >= SYNCED_LAYOUT_MAX_CLOUD_COUNT) ? (() => {
      throw new LayoutSyncValidationError(
        'layouts',
        `cannot store more than ${SYNCED_LAYOUT_MAX_CLOUD_COUNT} cloud layouts per user`,
      );
    })() : (() => {
const created: SyncedWindowGroup = {
      schemaVersion: SYNCED_LAYOUT_SCHEMA_VERSION,
      id: randomUUID(),
      ...draft,
      version: 1,
      contentHash: computeSyncedLayoutContentHash(draft),
      updatedAt: Date.now(),
      ...(input.updatedByDeviceId?.trim()
        ? { updatedByDeviceId: input.updatedByDeviceId.trim() }
        : {}),
    };
doc.users[userId] = {
      layouts: [...userBucket.layouts, created],
    };
this.writeDocumentAtomic(doc);
return created;
})();
}

  updateLayout(
    userId: string,
    layoutId: string,
    input: {
      draft: SyncedWindowGroupDraft;
      expectedVersion?: number;
      updatedByDeviceId?: string;
    },
  ): SyncedWindowGroup {
const draft = parseSyncedWindowGroupDraft(input.draft, 'layout');
const doc = this.readDocument();
const userBucket = doc.users[userId] ?? { layouts: [] };
const index = userBucket.layouts.findIndex(entry => entry.id === layoutId);
return (index < 0) ? (() => {
      throw new SyncedLayoutNotFoundError(layoutId);
    })() : (() => {
const current = userBucket.layouts[index];
return (input.expectedVersion !== undefined && current.version !== input.expectedVersion) ? (() => {
      throw new SyncedLayoutConflictError(
        'version_conflict',
        `Cloud layout version changed (expected ${input.expectedVersion}, actual ${current.version})`,
        current,
      );
    })() : (() => {
const nameCollision = userBucket.layouts.find(
      entry =>
        entry.id !== layoutId
        && normalizeNameKey(entry.name) === normalizeNameKey(draft.name),
    );
return (nameCollision) ? (() => {
      throw new SyncedLayoutConflictError(
        'name_conflict',
        `Another cloud layout named "${draft.name}" already exists`,
        nameCollision,
      );
    })() : (() => {
const updated: SyncedWindowGroup = {
      schemaVersion: SYNCED_LAYOUT_SCHEMA_VERSION,
      id: current.id,
      ...draft,
      version: current.version + 1,
      contentHash: computeSyncedLayoutContentHash(draft),
      updatedAt: Math.max(Date.now(), current.updatedAt + 1),
      ...(input.updatedByDeviceId?.trim()
        ? { updatedByDeviceId: input.updatedByDeviceId.trim() }
        : {}),
    };
const nextLayouts = [...userBucket.layouts];
nextLayouts[index] = updated;
doc.users[userId] = { layouts: nextLayouts };
this.writeDocumentAtomic(doc);
return updated;
})();
})();
})();
}

  deleteLayout(
    userId: string,
    layoutId: string,
    options?: { expectedVersion?: number },
  ): { deletedId: string } {
const doc = this.readDocument();
const userBucket = doc.users[userId] ?? { layouts: [] };
const existing = userBucket.layouts.find(entry => entry.id === layoutId);
return (!existing) ? (() => {
      throw new SyncedLayoutNotFoundError(layoutId);
    })() : (options?.expectedVersion !== undefined
      && existing.version !== options.expectedVersion) ? (() => {
      throw new SyncedLayoutConflictError(
        'version_conflict',
        `Cloud layout version changed (expected ${options.expectedVersion}, actual ${existing.version})`,
        existing,
      );
    })() : (() => {
doc.users[userId] = {
      layouts: userBucket.layouts.filter(entry => entry.id !== layoutId),
    };
this.writeDocumentAtomic(doc);
return { deletedId: layoutId };
})();
}
}
