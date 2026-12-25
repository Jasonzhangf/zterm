// @policy-table
import {
  asyncChip,
  bindAsyncTypedChips,
  type AsyncCompositeChip,
} from '../fsm/chips';
import { evalNetworkWasm } from '../remote-window/zterm-network-wasm';
import type { PanePlatform } from '../react/pane-profile';
import type { SplitTreeDirection, SplitTreeNode, SplitTreePane, SplitTreeTab } from './split-tree-workspace';

export const SYNCED_LAYOUT_SCHEMA_VERSION = 2;
export const SYNCED_LAYOUT_LEGACY_SCHEMA_VERSION = 1;
export type SyncedLayoutSchemaVersion = 1 | 2;
export const SYNCED_LAYOUT_MAX_ITEMS = 16;
export const SYNCED_LAYOUT_MAX_NAME_LENGTH = 80;
export const SYNCED_LAYOUT_MAX_CLOUD_COUNT = 64;
export const PHONE_MAX_ACTIVE_STREAM_POOL = 4;
export const HOST_MAX_ATLAS_SLOTS = 5;

export interface WorkspaceAtlasGridRow {
  readonly minSlot: number;
  readonly maxSlot: number;
  readonly cols: number;
  readonly rows: number;
}

// @table:decisions id=zterm_shared.workspace_atlas_grid_rules object=SyncedWindowGroupSync module=zterm_shared
export const WORKSPACE_ATLAS_GRID_RULES: readonly WorkspaceAtlasGridRow[] = [
  { minSlot: 1, maxSlot: 4, cols: 2, rows: 2 },
  { minSlot: 5, maxSlot: 5, cols: 3, rows: 2 },
];

export function resolveWorkspaceAtlasGrid(maxSlot: number): { cols: number; rows: number } | null {
  const outcome = evalNetworkWasm<{ maxSlot: number }, { cols?: number; rows?: number }>(
    'workspace_atlas_grid',
    { maxSlot },
  );
  return typeof outcome.cols === 'number' && typeof outcome.rows === 'number'
    ? { cols: outcome.cols, rows: outcome.rows }
    : null;
}

export type DesktopPresentationArrangement = 'auto' | 'grid' | 'columns' | 'tabs';
export type PhonePresentationMode = 'focus-rail';

export interface SyncedHostRef {
  daemonHostId?: string;
  deviceId?: string;
  hostname?: string;
  displayName?: string;
}

export type SyncedWindowTarget =
  | {
      kind: 'window';
      appBundleId?: string;
      appName: string;
      windowTitle?: string;
      targetId?: string;
      mode?: 'fullscreen-app';
    }
  | {
      kind: 'display';
      displayName: string;
      targetId?: string;
    }
  | {
      kind: 'terminal';
      sessionName?: string;
      backend?: 'tmux' | 'herdr';
    };

export interface SyncedWindowItem {
  id: string;
  host: SyncedHostRef;
  target: SyncedWindowTarget;
  widthMode?: 'adaptive-phone' | 'mirror-fixed';
}

export type SyncedSplitTreeNode =
  | { readonly type: 'leaf'; readonly itemId: string }
  | {
      readonly type: 'split';
      readonly direction: 'row' | 'column';
      readonly ratio: number;
      readonly first: SyncedSplitTreeNode;
      readonly second: SyncedSplitTreeNode;
    };

export interface SyncedLayoutTabWindow {
  id: string;
  title?: string;
  floating?: boolean;
  itemIds: string[];
  activeItemId?: string;
}

export interface SyncedWindowGroupDraft {
  name: string;
  primaryItemId: string;
  items: SyncedWindowItem[];
  windows?: SyncedLayoutTabWindow[];
  desktopSplitTree?: SyncedSplitTreeNode;
}

export interface SyncedWindowGroup extends SyncedWindowGroupDraft {
  schemaVersion: SyncedLayoutSchemaVersion;
  id: string;
  version: number;
  contentHash: string;
  updatedAt: number;
  updatedByDeviceId?: string;
}

export interface LocalSyncedLayoutBinding {
  cloudId: string;
  lastSyncedVersion: number;
  lastSyncedHash: string;
  syncedAt: number;
}

export type SyncedLayoutSyncStatus =
  | 'local-only'
  | 'synced'
  | 'ahead-local'
  | 'behind-cloud'
  | 'diverged'
  | 'cloud-deleted';

export type SyncedLayoutUploadAction =
  | 'create-cloud'
  | 'update-cloud'
  | 'update-cloud-by-name'
  | 'confirm-overwrite-cloud'
  | 'confirm-replace-same-name'
  | 'confirm-recreate-deleted-cloud';

export type SyncedLayoutDownloadAction =
  | 'create-local'
  | 'overwrite-local'
  | 'confirm-overwrite-local';

export class LayoutSyncValidationError extends Error {
  readonly field: string;

  constructor(field: string, message: string) {
    super(`${field}: ${message}`);
    this.name = 'LayoutSyncValidationError';
    this.field = field;
  }
}

export class RelayLayoutSyncError extends Error {
  readonly statusCode: number;
  readonly code: string;
  readonly currentCloud?: SyncedWindowGroup;

  constructor(
    statusCode: number,
    code: string,
    message: string,
    currentCloud?: SyncedWindowGroup,
  ) {
    super(message);
    this.name = 'RelayLayoutSyncError';
    this.statusCode = statusCode;
    this.code = code;
    this.currentCloud = currentCloud;
  }
}

const UNSAFE_CHAR_PATTERN =
  /[\u0000-\u001F\u007F-\u009F\u061C\u200E\u200F\u2028\u2029\u202A-\u202E\u2066-\u206F]/u;

const utf8Encoder = new TextEncoder();

function requireRecord(value: unknown, field: string): Record<string, unknown> {
return (typeof value !== 'object' || value === null || Array.isArray(value)) ? (() => {
    throw new LayoutSyncValidationError(field, 'must be an object');
  })() : (() => {
return value as Record<string, unknown>;
})();
}

function assertAllowedKeys(
  record: Record<string, unknown>,
  allowed: readonly string[],
  field: string,
): void {
  const allowedSet = new Set(allowed);
  for (const key of Object.keys(record)) {
    ((!allowedSet.has(key)) ? (() => {
      throw new LayoutSyncValidationError(`${field}.${key}`, 'unknown field');
    })() : undefined);
  }
}

function requireSafeString(
  value: unknown,
  field: string,
  maxBytes = 512,
  trim = false,
): string {
return (typeof value !== 'string') ? (() => {
    throw new LayoutSyncValidationError(field, 'must be a string');
  })() : (() => {
const normalized = trim ? value.trim() : value;
return (!normalized) ? (() => {
    throw new LayoutSyncValidationError(field, 'must not be empty');
  })() : (UNSAFE_CHAR_PATTERN.test(normalized)) ? (() => {
    throw new LayoutSyncValidationError(field, 'contains unsafe control characters');
  })() : (utf8Encoder.encode(normalized).byteLength > maxBytes) ? (() => {
    throw new LayoutSyncValidationError(field, `must be at most ${maxBytes} UTF-8 bytes`);
  })() : (() => {
return normalized;
})();
})();
}

function optionalSafeString(
  value: unknown,
  field: string,
  maxBytes = 512,
  trim = false,
): string | undefined {
return (value === undefined) ? (() => { return undefined; })() : (() => {
return requireSafeString(value, field, maxBytes, trim);
})();
}

export function normalizeSyncedLayoutName(rawName: unknown, field = 'name'): string {
const normalized = requireSafeString(rawName, field, 512, true);
return (Array.from(normalized).length > SYNCED_LAYOUT_MAX_NAME_LENGTH) ? (() => {
    throw new LayoutSyncValidationError(
      field,
      `must be at most ${SYNCED_LAYOUT_MAX_NAME_LENGTH} characters`,
    );
  })() : (() => {
return normalized;
})();
}

export function normalizeDesktopPresentationArrangement(
  raw: unknown,
): DesktopPresentationArrangement {
return (raw === 'grid' || raw === 'columns' || raw === 'tabs' || raw === 'auto') ? (() => {
    return raw as DesktopPresentationArrangement;
  })() : (() => {
return 'auto' as DesktopPresentationArrangement;
})();
}

export function parseSyncedHostRef(value: unknown, field = 'host'): SyncedHostRef {
const record = requireRecord(value, field);
assertAllowedKeys(record, ['daemonHostId', 'deviceId', 'hostname', 'displayName'], field);
const daemonHostId = optionalSafeString(record.daemonHostId, `${field}.daemonHostId`, 256, true);
const deviceId = optionalSafeString(record.deviceId, `${field}.deviceId`, 256, true);
const hostname = optionalSafeString(record.hostname, `${field}.hostname`, 256, true);
const displayName = optionalSafeString(record.displayName, `${field}.displayName`, 256, true);
return (!daemonHostId && !deviceId && !hostname) ? (() => {
    throw new LayoutSyncValidationError(
      field,
      'must include at least one of daemonHostId, deviceId, or hostname',
    );
  })() : (() => {
return {
    ...(daemonHostId ? { daemonHostId } : {}),
    ...(deviceId ? { deviceId } : {}),
    ...(hostname ? { hostname } : {}),
    ...(displayName ? { displayName } : {}),
  };
})();
}

export function parseSyncedWindowTarget(value: unknown, field = 'target'): SyncedWindowTarget {
const record = requireRecord(value, field);
return (record.kind === 'window') ? (() => {
    assertAllowedKeys(record, ['kind', 'appBundleId', 'appName', 'windowTitle', 'targetId', 'mode'], field);
    const appBundleId = optionalSafeString(record.appBundleId, `${field}.appBundleId`, 256, true);
    const appName = requireSafeString(record.appName, `${field}.appName`, 256, true);
    const windowTitle = optionalSafeString(record.windowTitle, `${field}.windowTitle`, 512, true);
    const targetId = optionalSafeString(record.targetId, `${field}.targetId`, 256, true);
    const mode = (record.mode === undefined)
      ? undefined
      : (record.mode === 'fullscreen-app')
        ? 'fullscreen-app' as const
        : (() => {
            throw new LayoutSyncValidationError(`${field}.mode`, 'must be fullscreen-app');
          })();
    return {
      kind: 'window',
      ...(appBundleId ? { appBundleId } : {}),
      appName,
      ...(windowTitle ? { windowTitle } : {}),
      ...(targetId ? { targetId } : {}),
      ...(mode ? { mode } : {}),
    };
  })() : (record.kind === 'display') ? (() => {
    assertAllowedKeys(record, ['kind', 'displayName', 'targetId'], field);
    const targetId = optionalSafeString(record.targetId, `${field}.targetId`, 256, true);
    return {
      kind: 'display',
      displayName: requireSafeString(record.displayName, `${field}.displayName`, 256, true),
      ...(targetId ? { targetId } : {}),
    };
  })() : (record.kind === 'terminal') ? (() => {
    assertAllowedKeys(record, ['kind', 'sessionName', 'backend'], field);
    const sessionName = optionalSafeString(record.sessionName, `${field}.sessionName`, 256, true);
    let backend: 'tmux' | 'herdr' | undefined;
    ((record.backend !== undefined) ? (() => {
      ((record.backend !== 'tmux' && record.backend !== 'herdr') ? (() => {
        throw new LayoutSyncValidationError(`${field}.backend`, 'must be tmux or herdr');
      })() : undefined);
      backend = record.backend;
    })() : undefined);
    return {
      kind: 'terminal',
      ...(sessionName ? { sessionName } : {}),
      ...(backend ? { backend } : {}),
    };
  })() : (() => {
throw new LayoutSyncValidationError(`${field}.kind`, 'must be window, display, or terminal');
})();
}

export function parseSyncedWindowItem(value: unknown, field = 'item'): SyncedWindowItem {
  const record = requireRecord(value, field);
  assertAllowedKeys(record, ['id', 'host', 'target', 'widthMode'], field);
  const id = requireSafeString(record.id, `${field}.id`, 128, true);
  const host = parseSyncedHostRef(record.host, `${field}.host`);
  const target = parseSyncedWindowTarget(record.target, `${field}.target`);
  let widthMode: 'adaptive-phone' | 'mirror-fixed' | undefined;
  ((record.widthMode !== undefined) ? (() => {
    ((record.widthMode !== 'adaptive-phone' && record.widthMode !== 'mirror-fixed') ? (() => {
      throw new LayoutSyncValidationError(
        `${field}.widthMode`,
        'must be adaptive-phone or mirror-fixed',
      );
    })() : undefined);
    widthMode = record.widthMode;
  })() : undefined);
  return {
    id,
    host,
    target,
    ...(widthMode ? { widthMode } : {}),
  };
}

function parseSyncedLayoutTabWindow(
  value: unknown,
  validItemIds: ReadonlySet<string>,
  field: string,
): SyncedLayoutTabWindow {
  const record = requireRecord(value, field);
  assertAllowedKeys(record, ['id', 'title', 'floating', 'itemIds', 'activeItemId'], field);
  const id = requireSafeString(record.id, `${field}.id`, 128, true);
  const title = optionalSafeString(record.title, `${field}.title`, 512, true);
  ((record.floating !== undefined && typeof record.floating !== 'boolean') ? (() => {
    throw new LayoutSyncValidationError(`${field}.floating`, 'must be a boolean');
  })() : undefined);
  const rawItemIds = Array.isArray(record.itemIds)
    ? (record.itemIds.length >= 1 && record.itemIds.length <= SYNCED_LAYOUT_MAX_ITEMS
        ? record.itemIds
        : (() => {
            throw new LayoutSyncValidationError(
              `${field}.itemIds`,
              `must contain between 1 and ${SYNCED_LAYOUT_MAX_ITEMS} item ids`,
            );
          })())
    : (() => {
        throw new LayoutSyncValidationError(
          `${field}.itemIds`,
          `must contain between 1 and ${SYNCED_LAYOUT_MAX_ITEMS} item ids`,
        );
      })();
  const localSeen = new Set<string>();
  const itemIds = rawItemIds.map((rawItem, i) => {
    const itemId = requireSafeString(rawItem, `${field}.itemIds[${i}]`, 128, true);
    ((!validItemIds.has(itemId)) ? (() => {
      throw new LayoutSyncValidationError(`${field}.itemIds[${i}]`, 'must reference an item in items');
    })() : undefined);
    (localSeen.has(itemId) ? (() => {
      throw new LayoutSyncValidationError(`${field}.itemIds[${i}]`, 'duplicate item id');
    })() : undefined);
    localSeen.add(itemId);
    return itemId;
  });
  const activeItemId = optionalSafeString(record.activeItemId, `${field}.activeItemId`, 128, true);
  ((activeItemId !== undefined && !localSeen.has(activeItemId)) ? (() => {
    throw new LayoutSyncValidationError(`${field}.activeItemId`, 'must be one of the window itemIds');
  })() : undefined);
  return {
    id,
    ...(title ? { title } : {}),
    ...(record.floating === true ? { floating: true } : {}),
    itemIds,
    ...(activeItemId ? { activeItemId } : {}),
  };
}

function parseSyncedLayoutTabWindows(
  value: unknown,
  validItemIds: ReadonlySet<string>,
  field: string,
): SyncedLayoutTabWindow[] | undefined {
  return value === undefined ? undefined : (() => {
    const rawWindows = Array.isArray(value)
      ? (value.length >= 1 && value.length <= SYNCED_LAYOUT_MAX_ITEMS
          ? value
          : (() => {
              throw new LayoutSyncValidationError(
                field,
                `must contain between 1 and ${SYNCED_LAYOUT_MAX_ITEMS} tab windows`,
              );
            })())
      : (() => {
          throw new LayoutSyncValidationError(
            field,
            `must contain between 1 and ${SYNCED_LAYOUT_MAX_ITEMS} tab windows`,
          );
        })();
    const seenWindowIds = new Set<string>();
    const assignedItemIds = new Set<string>();
    const windows = rawWindows.map((rawWindow, i) => {
      const parsed = parseSyncedLayoutTabWindow(rawWindow, validItemIds, `${field}[${i}]`);
      (seenWindowIds.has(parsed.id) ? (() => {
        throw new LayoutSyncValidationError(`${field}[${i}].id`, 'duplicate window id');
      })() : undefined);
      seenWindowIds.add(parsed.id);
      parsed.itemIds.forEach((itemId) => {
        (assignedItemIds.has(itemId) ? (() => {
          throw new LayoutSyncValidationError(`${field}[${i}].itemIds`, `item ${itemId} is assigned to multiple windows`);
        })() : undefined);
        assignedItemIds.add(itemId);
      });
      return parsed;
    });
    ((assignedItemIds.size !== validItemIds.size) ? (() => {
      throw new LayoutSyncValidationError(field, 'every item must belong to exactly one tab window');
    })() : undefined);
    return windows;
  })();
}

function parseSyncedSplitTreeNode(
  value: unknown,
  validItemIds: ReadonlySet<string>,
  field: string,
  depth = 0,
): SyncedSplitTreeNode {
return (depth > 8) ? (() => {
    throw new LayoutSyncValidationError(field, 'split tree exceeds max depth');
  })() : (() => {
const record = requireRecord(value, field);
return (record.type === 'leaf') ? (() => {
assertAllowedKeys(record, ['type', 'itemId'], field);
const itemId = requireSafeString(record.itemId, `${field}.itemId`, 128, true);
return (!validItemIds.has(itemId)) ? (() => {
      throw new LayoutSyncValidationError(`${field}.itemId`, 'must reference an item in items');
    })() : (() => {
return { type: 'leaf', itemId };
})();
})() : (record.type === 'split') ? (() => {
assertAllowedKeys(record, ['type', 'direction', 'ratio', 'first', 'second'], field);
return (record.direction !== 'row' && record.direction !== 'column') ? (() => {
      throw new LayoutSyncValidationError(`${field}.direction`, 'must be row or column');
    })() : (typeof record.ratio !== 'number' || !Number.isFinite(record.ratio)) ? (() => {
      throw new LayoutSyncValidationError(`${field}.ratio`, 'must be a finite number');
    })() : (() => {
const ratio = Math.max(0.05, Math.min(0.95, record.ratio));
return {
      type: 'split',
      direction: record.direction,
      ratio,
      first: parseSyncedSplitTreeNode(record.first, validItemIds, `${field}.first`, depth + 1),
      second: parseSyncedSplitTreeNode(record.second, validItemIds, `${field}.second`, depth + 1),
    };
})();
})() : (() => {
throw new LayoutSyncValidationError(`${field}.type`, 'must be leaf or split');
})();
})();
}

export function parseSyncedWindowGroupDraft(
  value: unknown,
  field = 'layout',
): SyncedWindowGroupDraft {
const record = requireRecord(value, field);
assertAllowedKeys(record, ['name', 'primaryItemId', 'items', 'windows', 'desktopSplitTree'], field);
const name = normalizeSyncedLayoutName(record.name, `${field}.name`);
return (!Array.isArray(record.items)) ? (() => {
    throw new LayoutSyncValidationError(`${field}.items`, 'must be an array');
  })() : (record.items.length < 1 || record.items.length > SYNCED_LAYOUT_MAX_ITEMS) ? (() => {
    throw new LayoutSyncValidationError(
      `${field}.items`,
      `must contain between 1 and ${SYNCED_LAYOUT_MAX_ITEMS} items`,
    );
  })() : (() => {
const items: SyncedWindowItem[] = [];
const seenIds = new Set<string>();
for (let i = 0; i < record.items.length; i++) {
    const parsed = parseSyncedWindowItem(record.items[i], `${field}.items[${i}]`);
    ((seenIds.has(parsed.id)) ? (() => {
      throw new LayoutSyncValidationError(`${field}.items[${i}].id`, 'duplicate item id');
    })() : undefined);
    seenIds.add(parsed.id);
    items.push(parsed);
  }
const primaryItemId = requireSafeString(record.primaryItemId, `${field}.primaryItemId`, 128, true);
return (!seenIds.has(primaryItemId)) ? (() => {
    throw new LayoutSyncValidationError(
      `${field}.primaryItemId`,
      'must match one item id in items',
    );
  })() : (() => {
const windows = parseSyncedLayoutTabWindows(record.windows, seenIds, `${field}.windows`);
const desktopSplitTree = record.desktopSplitTree !== undefined
    ? parseSyncedSplitTreeNode(record.desktopSplitTree, seenIds, `${field}.desktopSplitTree`)
    : undefined;
return {
    name,
    primaryItemId,
    items,
    ...(windows ? { windows } : {}),
    ...(desktopSplitTree ? { desktopSplitTree } : {}),
  };
})();
})();
}

export function parseSyncedWindowGroup(value: unknown, field = 'layout'): SyncedWindowGroup {
const record = requireRecord(value, field);
assertAllowedKeys(
    record,
    [
      'schemaVersion',
      'id',
      'name',
      'primaryItemId',
      'items',
      'windows',
      'desktopSplitTree',
      'version',
      'contentHash',
      'updatedAt',
      'updatedByDeviceId',
    ],
    field,
  );
return (record.schemaVersion !== SYNCED_LAYOUT_LEGACY_SCHEMA_VERSION && record.schemaVersion !== SYNCED_LAYOUT_SCHEMA_VERSION) ? (() => {
    throw new LayoutSyncValidationError(
      `${field}.schemaVersion`,
      `must be ${SYNCED_LAYOUT_LEGACY_SCHEMA_VERSION} or ${SYNCED_LAYOUT_SCHEMA_VERSION}`,
    );
  })() : (() => {
const id = requireSafeString(record.id, `${field}.id`, 128, true);
const draft = parseSyncedWindowGroupDraft(
    {
      name: record.name,
      primaryItemId: record.primaryItemId,
      items: record.items,
      ...(record.windows !== undefined ? { windows: record.windows } : {}),
      ...(record.desktopSplitTree !== undefined ? { desktopSplitTree: record.desktopSplitTree } : {}),
    },
    field,
  );
return (typeof record.version !== 'number' || !Number.isInteger(record.version) || record.version < 1) ? (() => {
    throw new LayoutSyncValidationError(`${field}.version`, 'must be a positive integer');
  })() : (() => {
const contentHash = requireSafeString(record.contentHash, `${field}.contentHash`, 128, true);
return (typeof record.updatedAt !== 'number' || !Number.isFinite(record.updatedAt) || record.updatedAt < 0) ? (() => {
    throw new LayoutSyncValidationError(`${field}.updatedAt`, 'must be a non-negative timestamp');
  })() : (() => {
const updatedByDeviceId = optionalSafeString(
    record.updatedByDeviceId,
    `${field}.updatedByDeviceId`,
    256,
    true,
  );
return {
    schemaVersion: record.schemaVersion,
    id,
    ...draft,
    version: record.version,
    contentHash,
    updatedAt: record.updatedAt,
    ...(updatedByDeviceId ? { updatedByDeviceId } : {}),
  };
})();
})();
})();
}

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function sha256HexUtf8(text: string): string {
  const bytes = utf8Encoder.encode(text);
  const bitLen = bytes.length * 8;
  const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64;
  const buf = new Uint8Array(paddedLen);
  buf.set(bytes);
  buf[bytes.length] = 0x80;
  const view = new DataView(buf.buffer);
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(paddedLen - 4, bitLen >>> 0, false);

  const hash = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
    0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ]);
  const w = new Uint32Array(64);
  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(offset + i * 4, false);
    for (let i = 16; i < 64; i++) {
      const s0 = ((w[i - 15] >>> 7) | (w[i - 15] << 25)) ^ ((w[i - 15] >>> 18) | (w[i - 15] << 14)) ^ (w[i - 15] >>> 3);
      const s1 = ((w[i - 2] >>> 17) | (w[i - 2] << 15)) ^ ((w[i - 2] >>> 19) | (w[i - 2] << 13)) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, h] = hash;
    for (let i = 0; i < 64; i++) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;
      h = g; g = f; f = e; e = (d + temp1) >>> 0;
      d = c; c = b; b = a; a = (temp1 + temp2) >>> 0;
    }
    hash[0] = (hash[0] + a) >>> 0;
    hash[1] = (hash[1] + b) >>> 0;
    hash[2] = (hash[2] + c) >>> 0;
    hash[3] = (hash[3] + d) >>> 0;
    hash[4] = (hash[4] + e) >>> 0;
    hash[5] = (hash[5] + f) >>> 0;
    hash[6] = (hash[6] + g) >>> 0;
    hash[7] = (hash[7] + h) >>> 0;
  }
  return Array.from(hash, v => v.toString(16).padStart(8, '0')).join('');
}

function canonicalHost(host: SyncedHostRef) {
  return {
    daemonHostId: host.daemonHostId ?? null,
    deviceId: host.deviceId ?? null,
    hostname: host.hostname?.trim().toLowerCase() ?? null,
  };
}

function canonicalTarget(target: SyncedWindowTarget) {
return (target.kind === 'window') ? (() => {
    return {
      kind: 'window',
      appBundleId: target.appBundleId ?? null,
      appName: target.appName,
      windowTitle: target.windowTitle ?? null,
      ...(target.targetId ? { targetId: target.targetId } : {}),
      ...(target.mode ? { mode: target.mode } : {}),
    };
  })() : (target.kind === 'display') ? (() => {
    return {
      kind: 'display',
      displayName: target.displayName,
      ...(target.targetId ? { targetId: target.targetId } : {}),
    };
  })() : (() => {
return {
    kind: 'terminal',
    sessionName: target.sessionName ?? null,
    backend: target.backend ?? null,
  };
})();
}

export function computeSyncedLayoutContentHash(draft: SyncedWindowGroupDraft): string {
  const canonical = {
    schemaVersion: SYNCED_LAYOUT_LEGACY_SCHEMA_VERSION,
    name: draft.name.trim(),
    primaryItemId: draft.primaryItemId,
    items: draft.items.map(item => ({
      id: item.id,
      host: canonicalHost(item.host),
      target: canonicalTarget(item.target),
      widthMode: item.widthMode ?? null,
    })),
    ...(draft.windows ? {
      windows: draft.windows.map(win => ({
        id: win.id,
        title: win.title ?? null,
        floating: win.floating ?? false,
        itemIds: [...win.itemIds],
        activeItemId: win.activeItemId ?? null,
      })),
    } : {}),
  };
  return sha256HexUtf8(JSON.stringify(canonical));
}

export function toSyncedHostRef(host: SyncedHostRef): SyncedHostRef {
  const out: SyncedHostRef = {};
  ((host.daemonHostId?.trim()) ? (() => { out.daemonHostId = host.daemonHostId.trim(); })() : undefined);
  ((host.deviceId?.trim()) ? (() => { out.deviceId = host.deviceId.trim(); })() : undefined);
  ((host.hostname?.trim()) ? (() => { out.hostname = host.hostname.trim(); })() : undefined);
  ((host.displayName?.trim()) ? (() => { out.displayName = host.displayName.trim(); })() : undefined);
  return out;
}

export interface HostResolutionPriorityRow {
  readonly rank: number;
  readonly field: 'daemonHostId' | 'deviceId' | 'hostname';
}

// @table:decisions id=zterm_shared.host_resolution_priority_rows object=SyncedWindowGroupSync module=zterm_shared
export const HOST_RESOLUTION_PRIORITY_ROWS: readonly HostResolutionPriorityRow[] = [
  { rank: 1, field: 'daemonHostId' },
  { rank: 2, field: 'deviceId' },
  { rank: 3, field: 'hostname' },
];

export interface HostResolutionContext {
  readonly priorityRows: readonly HostResolutionPriorityRow[];
  readonly localHosts: readonly SyncedHostRef[];
}

export function resolveHostForSyncedRef<
  THost extends SyncedHostRef,
>(ref: SyncedHostRef, localHosts: readonly THost[]): THost | null {
  const outcome = evalNetworkWasm<
    { hostRef: SyncedHostRef; localHosts: readonly THost[] },
    { hostIndex?: number }
  >('workspace_host_resolve', { hostRef: ref, localHosts });
  return typeof outcome.hostIndex === 'number' ? localHosts[outcome.hostIndex] ?? null : null;
}

export interface DesktopGroupArrangementPlan {
  arrangement: 'grid' | 'columns' | 'tabs';
  rows: number;
  cols: number;
}

export interface DesktopArrangementRow {
  readonly preference: DesktopPresentationArrangement;
  readonly minCount: number;
  readonly maxCount: number;
  readonly arrangement: 'grid' | 'columns' | 'tabs';
  readonly geometry: 'fixed-1x1' | 'single-row' | 'square-grid';
}

// @table:decisions id=zterm_shared.desktop_arrangement_rows object=SyncedWindowGroupSync module=zterm_shared
export const DESKTOP_ARRANGEMENT_ROWS: readonly DesktopArrangementRow[] = [
  { preference: 'tabs', minCount: 1, maxCount: 16, arrangement: 'tabs', geometry: 'fixed-1x1' },
  { preference: 'columns', minCount: 1, maxCount: 16, arrangement: 'columns', geometry: 'single-row' },
  { preference: 'auto', minCount: 1, maxCount: 1, arrangement: 'grid', geometry: 'square-grid' },
  { preference: 'auto', minCount: 2, maxCount: 3, arrangement: 'columns', geometry: 'single-row' },
  { preference: 'auto', minCount: 4, maxCount: 16, arrangement: 'grid', geometry: 'square-grid' },
  { preference: 'grid', minCount: 1, maxCount: 16, arrangement: 'grid', geometry: 'square-grid' },
];

export function planDesktopGroupArrangement(
  itemCount: number,
  preference: DesktopPresentationArrangement,
): DesktopGroupArrangementPlan {
  return evalNetworkWasm<
    { itemCount: number; preference: DesktopPresentationArrangement },
    DesktopGroupArrangementPlan
  >('workspace_desktop_arrangement', { itemCount, preference });
}

export function selectActivePhoneWindowPool<T extends { id: string }>(
  items: readonly T[],
  focusedId: string,
  maxActive = PHONE_MAX_ACTIVE_STREAM_POOL,
): T[] {
  const outcome = evalNetworkWasm<
    { ids: string[]; focusedId: string; maxActive: number },
    { selectedIndices: number[] }
  >('workspace_phone_window_pool', {
    ids: items.map(item => item.id),
    focusedId,
    maxActive,
  });
  return outcome.selectedIndices
    .map(index => items[index])
    .filter((item): item is T => Boolean(item));
}

interface SyncStatusRow {
  readonly hasBinding: boolean | '*';
  readonly hasCloud: boolean | '*';
  readonly localChanged: boolean | '*';
  readonly cloudChanged: boolean | '*';
  readonly sameContent: boolean | '*';
  readonly status: SyncedLayoutSyncStatus;
}

// @table:decisions id=zterm_shared.synced_layout_status_rows object=SyncedWindowGroupSync module=zterm_shared
export const SYNCED_LAYOUT_STATUS_ROWS: readonly SyncStatusRow[] = [
  { hasBinding: false, hasCloud: false, localChanged: '*', cloudChanged: '*', sameContent: '*', status: 'local-only' },
  { hasBinding: true, hasCloud: false, localChanged: '*', cloudChanged: '*', sameContent: '*', status: 'cloud-deleted' },
  { hasBinding: false, hasCloud: true, localChanged: '*', cloudChanged: '*', sameContent: true, status: 'synced' },
  { hasBinding: false, hasCloud: true, localChanged: '*', cloudChanged: '*', sameContent: false, status: 'diverged' },
  { hasBinding: true, hasCloud: true, localChanged: false, cloudChanged: false, sameContent: '*', status: 'synced' },
  { hasBinding: true, hasCloud: true, localChanged: true, cloudChanged: false, sameContent: '*', status: 'ahead-local' },
  { hasBinding: true, hasCloud: true, localChanged: false, cloudChanged: true, sameContent: '*', status: 'behind-cloud' },
  { hasBinding: true, hasCloud: true, localChanged: true, cloudChanged: true, sameContent: true, status: 'synced' },
  { hasBinding: true, hasCloud: true, localChanged: true, cloudChanged: true, sameContent: false, status: 'diverged' },
];

export function computeSyncedLayoutSyncStatus(params: {
  localHash: string;
  binding?: LocalSyncedLayoutBinding;
  cloud?: SyncedWindowGroup;
}): SyncedLayoutSyncStatus {
  return evalNetworkWasm<
    {
      localHash: string;
      binding?: { lastSyncedVersion: number; lastSyncedHash: string } | null;
      cloud?: { version: number; contentHash: string } | null;
    },
    { status: SyncedLayoutSyncStatus }
  >('workspace_sync_status', {
    localHash: params.localHash,
    binding: params.binding
      ? {
          lastSyncedVersion: params.binding.lastSyncedVersion,
          lastSyncedHash: params.binding.lastSyncedHash,
        }
      : null,
    cloud: params.cloud
      ? { version: params.cloud.version, contentHash: params.cloud.contentHash }
      : null,
  }).status;
}

interface UploadDecisionRow {
  readonly hasBinding: boolean | '*';
  readonly cloudExistsById: boolean | '*';
  readonly cloudExistsByName: boolean | '*';
  readonly needsConflictConfirm: boolean | '*';
  readonly forceOverwrite: boolean | '*';
  readonly action: SyncedLayoutUploadAction;
}

// @table:decisions id=zterm_shared.synced_layout_upload_rows object=SyncedWindowGroupSync module=zterm_shared
export const SYNCED_LAYOUT_UPLOAD_ROWS: readonly UploadDecisionRow[] = [
  { hasBinding: true, cloudExistsById: true, cloudExistsByName: '*', needsConflictConfirm: false, forceOverwrite: '*', action: 'update-cloud' },
  { hasBinding: true, cloudExistsById: true, cloudExistsByName: '*', needsConflictConfirm: true, forceOverwrite: true, action: 'update-cloud' },
  { hasBinding: true, cloudExistsById: true, cloudExistsByName: '*', needsConflictConfirm: true, forceOverwrite: false, action: 'confirm-overwrite-cloud' },
  { hasBinding: true, cloudExistsById: false, cloudExistsByName: false, needsConflictConfirm: '*', forceOverwrite: true, action: 'create-cloud' },
  { hasBinding: true, cloudExistsById: false, cloudExistsByName: false, needsConflictConfirm: '*', forceOverwrite: false, action: 'confirm-recreate-deleted-cloud' },
  { hasBinding: '*', cloudExistsById: false, cloudExistsByName: true, needsConflictConfirm: '*', forceOverwrite: true, action: 'update-cloud-by-name' },
  { hasBinding: '*', cloudExistsById: false, cloudExistsByName: true, needsConflictConfirm: '*', forceOverwrite: false, action: 'confirm-replace-same-name' },
  { hasBinding: false, cloudExistsById: '*', cloudExistsByName: false, needsConflictConfirm: '*', forceOverwrite: '*', action: 'create-cloud' },
];

export function decideSyncedLayoutUploadAction(params: {
  hasBinding: boolean;
  cloudExistsById: boolean;
  cloudExistsByName: boolean;
  status: SyncedLayoutSyncStatus;
  forceOverwrite: boolean;
}): SyncedLayoutUploadAction {
  return evalNetworkWasm<typeof params, { action: SyncedLayoutUploadAction }>(
    'workspace_upload_action',
    params,
  ).action;
}

interface DownloadDecisionRow {
  readonly hasLocalMatch: boolean;
  readonly localDirty: boolean | '*';
  readonly forceOverwrite: boolean | '*';
  readonly action: SyncedLayoutDownloadAction;
}

// @table:decisions id=zterm_shared.synced_layout_download_rows object=SyncedWindowGroupSync module=zterm_shared
export const SYNCED_LAYOUT_DOWNLOAD_ROWS: readonly DownloadDecisionRow[] = [
  { hasLocalMatch: false, localDirty: '*', forceOverwrite: '*', action: 'create-local' },
  { hasLocalMatch: true, localDirty: false, forceOverwrite: '*', action: 'overwrite-local' },
  { hasLocalMatch: true, localDirty: true, forceOverwrite: true, action: 'overwrite-local' },
  { hasLocalMatch: true, localDirty: true, forceOverwrite: false, action: 'confirm-overwrite-local' },
];

export function decideSyncedLayoutDownloadAction(params: {
  hasLocalMatch: boolean;
  localDirty: boolean;
  forceOverwrite: boolean;
}): SyncedLayoutDownloadAction {
  return evalNetworkWasm<typeof params, { action: SyncedLayoutDownloadAction }>(
    'workspace_download_action',
    params,
  ).action;
}

export class RelayLayoutSyncClient {
  private readonly baseUrl: string;
  private readonly accessToken: string;

  constructor(options: { relayBaseUrl: string; accessToken: string }) {
    this.baseUrl = options.relayBaseUrl.replace(/\/+$/g, '');
    this.accessToken = options.accessToken.trim();
  }

  private async requestJson<T>(
    path: string,
    init: RequestInit = {},
  ): Promise<T> {
return (!this.baseUrl || !this.accessToken) ? (() => {
      throw new RelayLayoutSyncError(401, 'unauthorized', 'Relay account is not signed in');
    })() : (async () => {
const headers = new Headers(init.headers ?? {});
headers.set('Authorization', `Bearer ${this.accessToken}`);
((init.body !== undefined && !headers.has('Content-Type')) ? (() => {
      headers.set('Content-Type', 'application/json');
    })() : undefined);
const response = await fetch(`${this.baseUrl}${path}`, {
      ...init,
      headers,
    });
const text = await response.text();
let payload: Record<string, unknown> | undefined;
((text) ? (() => {
      try {
        payload = JSON.parse(text) as Record<string, unknown>;
      } catch {
        payload = undefined;
      }
    })() : undefined);
return (!response.ok) ? (() => {
      const errorObj = payload?.error && typeof payload.error === 'object'
        ? (payload.error as Record<string, unknown>)
        : undefined;
      const code = typeof errorObj?.code === 'string' ? errorObj.code : 'request_failed';
      const message = typeof errorObj?.message === 'string'
        ? errorObj.message
        : `Relay request failed (${response.status})`;
      let currentCloud: SyncedWindowGroup | undefined;
      ((payload?.current !== undefined) ? (() => {
        try {
          currentCloud = parseSyncedWindowGroup(payload.current, 'current');
        } catch {
          currentCloud = undefined;
        }
      })() : undefined);
      throw new RelayLayoutSyncError(response.status, code, message, currentCloud);
    })() : (async () => {
return (payload ?? {}) as T;
})();
})();
}

  async listLayouts(): Promise<SyncedWindowGroup[]> {
    const payload = await this.requestJson<{ layouts: unknown[] }>('/api/layouts', { method: 'GET' });
    const rawList = Array.isArray(payload.layouts) ? payload.layouts : [];
    return rawList.map((entry, idx) => parseSyncedWindowGroup(entry, `layouts[${idx}]`));
  }

  async getLayout(id: string): Promise<SyncedWindowGroup> {
    const payload = await this.requestJson<{ layout: unknown }>(
      `/api/layouts/${encodeURIComponent(id)}`,
      { method: 'GET' },
    );
    return parseSyncedWindowGroup(payload.layout, 'layout');
  }

  async createLayout(input: {
    draft: SyncedWindowGroupDraft;
    updatedByDeviceId?: string;
  }): Promise<SyncedWindowGroup> {
    const draft = parseSyncedWindowGroupDraft(input.draft, 'draft');
    const payload = await this.requestJson<{ layout: unknown }>('/api/layouts', {
      method: 'POST',
      body: JSON.stringify({
        ...draft,
        ...(input.updatedByDeviceId ? { updatedByDeviceId: input.updatedByDeviceId } : {}),
      }),
    });
    return parseSyncedWindowGroup(payload.layout, 'layout');
  }

  async updateLayout(
    id: string,
    input: {
      draft: SyncedWindowGroupDraft;
      expectedVersion?: number;
      updatedByDeviceId?: string;
    },
  ): Promise<SyncedWindowGroup> {
    const draft = parseSyncedWindowGroupDraft(input.draft, 'draft');
    const payload = await this.requestJson<{ layout: unknown }>(
      `/api/layouts/${encodeURIComponent(id)}`,
      {
        method: 'PUT',
        body: JSON.stringify({
          ...draft,
          ...(input.expectedVersion !== undefined ? { expectedVersion: input.expectedVersion } : {}),
          ...(input.updatedByDeviceId ? { updatedByDeviceId: input.updatedByDeviceId } : {}),
        }),
      },
    );
    return parseSyncedWindowGroup(payload.layout, 'layout');
  }

  async deleteLayout(
    id: string,
    input: { expectedVersion?: number } = {},
  ): Promise<{ deletedId: string }> {
    const suffix = input.expectedVersion !== undefined
      ? `?expectedVersion=${encodeURIComponent(String(input.expectedVersion))}`
      : '';
    const payload = await this.requestJson<{ deletedId: string }>(
      `/api/layouts/${encodeURIComponent(id)}${suffix}`,
      { method: 'DELETE' },
    );
    return { deletedId: String(payload.deletedId ?? id) };
  }
}

export interface SyncedLayoutUploadContext {
  readonly client: RelayLayoutSyncClient;
  readonly statusRows: readonly SyncStatusRow[];
  readonly uploadRows: readonly UploadDecisionRow[];
  readonly deviceId?: string;
}

export interface SyncedLayoutUploadInput {
  readonly draft: SyncedWindowGroupDraft;
  readonly binding?: LocalSyncedLayoutBinding;
  readonly forceOverwrite: boolean;
}

export type SyncedLayoutUploadOutcome =
  | {
      readonly kind: 'uploaded';
      readonly cloud: SyncedWindowGroup;
      readonly binding: LocalSyncedLayoutBinding;
      readonly cloudLayouts: SyncedWindowGroup[];
    }
  | {
      readonly kind: 'conflict';
      readonly reason: 'overwrite-cloud' | 'replace-same-name' | 'recreate-deleted-cloud' | 'version-conflict';
      readonly actionLabel: string;
      readonly message: string;
      readonly cloudLayouts: SyncedWindowGroup[];
    };

export const SYNCED_LAYOUT_UPLOAD_CHIP: AsyncCompositeChip<
  SyncedLayoutUploadContext,
  SyncedLayoutUploadInput,
  SyncedLayoutUploadOutcome
> = bindAsyncTypedChips('workspace.synced_layout.upload', 'upload_request', 'upload_outcome', [
  asyncChip(
    'validate_upload_draft',
    'upload_request',
    'validated_upload',
    'Pure',
    (_ctx, input: SyncedLayoutUploadInput) => {
      const draft = parseSyncedWindowGroupDraft(input.draft, 'draft');
      return {
        draft,
        localHash: computeSyncedLayoutContentHash(draft),
        binding: input.binding,
        forceOverwrite: input.forceOverwrite,
      };
    },
  ),
  asyncChip(
    'inspect_cloud_and_decide_upload',
    'validated_upload',
    'upload_plan',
    'Read',
    async (
      ctx: SyncedLayoutUploadContext,
      stage: {
        readonly draft: SyncedWindowGroupDraft;
        readonly localHash: string;
        readonly binding?: LocalSyncedLayoutBinding;
        readonly forceOverwrite: boolean;
      },
    ) => {
      const latestList = await ctx.client.listLayouts();
      const cloudById = stage.binding?.cloudId
        ? latestList.find(item => item.id === stage.binding!.cloudId)
        : undefined;
      const cloudByName = latestList.find(
        item => item.name.trim().toLowerCase() === stage.draft.name.trim().toLowerCase(),
      );
      const matchedCloud = cloudById ?? cloudByName;
      const status = computeSyncedLayoutSyncStatus({
        localHash: stage.localHash,
        binding: stage.binding,
        cloud: matchedCloud,
      });
      const action = decideSyncedLayoutUploadAction({
        hasBinding: Boolean(stage.binding),
        cloudExistsById: Boolean(cloudById),
        cloudExistsByName: Boolean(cloudByName),
        status,
        forceOverwrite: stage.forceOverwrite,
      });
      return {
        draft: stage.draft,
        binding: stage.binding,
        forceOverwrite: stage.forceOverwrite,
        latestList,
        targetCloud: cloudById ?? cloudByName,
        action,
      };
    },
  ),
  asyncChip(
    'commit_cloud_upload',
    'upload_plan',
    'upload_outcome',
    'External',
    async (
      ctx: SyncedLayoutUploadContext,
      plan: {
        readonly draft: SyncedWindowGroupDraft;
        readonly binding?: LocalSyncedLayoutBinding;
        readonly forceOverwrite: boolean;
        readonly latestList: SyncedWindowGroup[];
        readonly targetCloud?: SyncedWindowGroup;
        readonly action: SyncedLayoutUploadAction;
      },
    ): Promise<SyncedLayoutUploadOutcome> => {
return (plan.action === 'confirm-replace-same-name') ? (() => {
        return {
          kind: 'conflict',
          reason: 'replace-same-name',
          actionLabel: '覆盖云端',
          message: `云端已有同名布局「${plan.draft.name}」，是否用本地布局覆盖云端？`,
          cloudLayouts: plan.latestList,
        };
      })() : (plan.action === 'confirm-recreate-deleted-cloud') ? (() => {
        return {
          kind: 'conflict',
          reason: 'recreate-deleted-cloud',
          actionLabel: '覆盖云端',
          message: `原云端布局「${plan.draft.name}」已删除，是否重新创建到云端？`,
          cloudLayouts: plan.latestList,
        };
      })() : (plan.action === 'confirm-overwrite-cloud') ? (() => {
        return {
          kind: 'conflict',
          reason: 'overwrite-cloud',
          actionLabel: '覆盖云端',
          message: `云端「${plan.draft.name}」有更新或分歧，是否覆盖云端版本？`,
          cloudLayouts: plan.latestList,
        };
      })() : (async () => {
try {
        const savedCloud = plan.action === 'create-cloud'
          ? await ctx.client.createLayout({
              draft: plan.draft,
              updatedByDeviceId: ctx.deviceId,
            })
          : await ctx.client.updateLayout(plan.targetCloud!.id, {
              draft: plan.draft,
              expectedVersion: plan.forceOverwrite
                ? plan.targetCloud?.version
                : plan.binding?.lastSyncedVersion,
              updatedByDeviceId: ctx.deviceId,
            });
        const cloudLayouts = await ctx.client.listLayouts();
        return {
          kind: 'uploaded',
          cloud: savedCloud,
          binding: {
            cloudId: savedCloud.id,
            lastSyncedVersion: savedCloud.version,
            lastSyncedHash: savedCloud.contentHash,
            syncedAt: Date.now(),
          },
          cloudLayouts,
        };
      } catch (error) {
        for (let __policyOnce12 = (error instanceof RelayLayoutSyncError && error.statusCode === 409) ? 1 : 0; __policyOnce12-- > 0;) {
          const cloudLayouts = await ctx.client.listLayouts().catch(() => plan.latestList);
          return {
            kind: 'conflict',
            reason: 'version-conflict',
            actionLabel: '强制覆盖云端',
            message: `上传「${plan.draft.name}」发生云端版本冲突（${(error as RelayLayoutSyncError).message}），请确认覆盖。`,
            cloudLayouts,
          };
        }
        throw error;
      }
})();
},
  ),
]);

export interface SyncedLayoutDownloadContext {
  readonly client: RelayLayoutSyncClient;
  readonly downloadRows: readonly DownloadDecisionRow[];
}

export interface SyncedLayoutDownloadInput {
  readonly cloudId: string;
  readonly forceOverwrite: boolean;
  readonly matchLocal: (cloud: SyncedWindowGroup) => {
    readonly existingName: string;
    readonly localHash?: string;
    readonly binding?: LocalSyncedLayoutBinding;
  } | null;
}

export type SyncedLayoutDownloadOutcome =
  | {
      readonly kind: 'ready';
      readonly cloud: SyncedWindowGroup;
      readonly binding: LocalSyncedLayoutBinding;
      readonly existingName: string | null;
    }
  | {
      readonly kind: 'conflict';
      readonly existingName: string;
      readonly actionLabel: string;
      readonly message: string;
      readonly cloud: SyncedWindowGroup;
    };

export const SYNCED_LAYOUT_DOWNLOAD_CHIP: AsyncCompositeChip<
  SyncedLayoutDownloadContext,
  SyncedLayoutDownloadInput,
  SyncedLayoutDownloadOutcome
> = bindAsyncTypedChips('workspace.synced_layout.download', 'download_request', 'download_outcome', [
  asyncChip(
    'fetch_cloud_layout',
    'download_request',
    'fetched_cloud',
    'Read',
    async (ctx: SyncedLayoutDownloadContext, input: SyncedLayoutDownloadInput) => ({
      cloud: await ctx.client.getLayout(input.cloudId),
      input,
    }),
  ),
  asyncChip(
    'evaluate_download_policy',
    'fetched_cloud',
    'download_outcome',
    'Pure',
    (
      _ctx: SyncedLayoutDownloadContext,
      stage: { readonly cloud: SyncedWindowGroup; readonly input: SyncedLayoutDownloadInput },
    ): SyncedLayoutDownloadOutcome => {
const localMatch = stage.input.matchLocal(stage.cloud);
const localDirty = Boolean(
        localMatch?.localHash
        && (localMatch.binding
          ? localMatch.localHash !== localMatch.binding.lastSyncedHash
            && localMatch.localHash !== stage.cloud.contentHash
          : localMatch.localHash !== stage.cloud.contentHash),
      );
const action = decideSyncedLayoutDownloadAction({
        hasLocalMatch: Boolean(localMatch),
        localDirty,
        forceOverwrite: stage.input.forceOverwrite,
      });
return (action === 'confirm-overwrite-local' && localMatch) ? (() => {
        return {
          kind: 'conflict',
          existingName: localMatch.existingName,
          actionLabel: '覆盖本地',
          message: `本地布局「${localMatch.existingName}」有未上传修改，是否用云端版本覆盖本地？`,
          cloud: stage.cloud,
        };
      })() : (() => {
return {
        kind: 'ready',
        cloud: stage.cloud,
        binding: {
          cloudId: stage.cloud.id,
          lastSyncedVersion: stage.cloud.version,
          lastSyncedHash: stage.cloud.contentHash,
          syncedAt: Date.now(),
        },
        existingName: localMatch?.existingName ?? null,
      };
})();
},
  ),
]);

export interface SyncedLayoutMutateContext {
  readonly client: RelayLayoutSyncClient;
  readonly deviceId?: string;
}

export const SYNCED_LAYOUT_RENAME_CLOUD_CHIP: AsyncCompositeChip<
  SyncedLayoutMutateContext,
  { readonly cloud: SyncedWindowGroup; readonly nextName: string },
  SyncedWindowGroup
> = bindAsyncTypedChips('workspace.synced_layout.rename_cloud', 'rename_request', 'renamed_cloud', [
  asyncChip(
    'validate_cloud_rename',
    'rename_request',
    'validated_rename',
    'Pure',
    (_ctx, req: { readonly cloud: SyncedWindowGroup; readonly nextName: string }) => {
      const normalizedName = normalizeSyncedLayoutName(req.nextName, 'name');
      return {
        cloudId: req.cloud.id,
        expectedVersion: req.cloud.version,
        draft: parseSyncedWindowGroupDraft(
          {
            name: normalizedName,
            primaryItemId: req.cloud.primaryItemId,
            items: req.cloud.items,
          },
          'draft',
        ),
      };
    },
  ),
  asyncChip(
    'commit_cloud_rename',
    'validated_rename',
    'renamed_cloud',
    'External',
    (
      ctx: SyncedLayoutMutateContext,
      req: { readonly cloudId: string; readonly expectedVersion: number; readonly draft: SyncedWindowGroupDraft },
    ) =>
      ctx.client.updateLayout(req.cloudId, {
        draft: req.draft,
        expectedVersion: req.expectedVersion,
        updatedByDeviceId: ctx.deviceId,
      }),
  ),
]);

export interface AdaptiveStageLayoutRow {
  readonly widthClass: 'phone' | 'tablet' | 'desktop';
  readonly landscape: boolean | '*';
  readonly tiledEligible: boolean;
  readonly platform: PanePlatform;
  readonly mode: 'tiled-grid' | 'quad-left' | 'quad-bottom' | 'preserve';
}

// @table:decisions id=zterm_shared.adaptive_stage_layout_rows object=SyncedWindowGroupSync module=zterm_shared
export const ADAPTIVE_STAGE_LAYOUT_ROWS: readonly AdaptiveStageLayoutRow[] = [
  { widthClass: 'desktop', landscape: '*', tiledEligible: true, platform: 'desktop', mode: 'preserve' },
  { widthClass: 'desktop', landscape: '*', tiledEligible: false, platform: 'desktop', mode: 'preserve' },
  { widthClass: 'tablet', landscape: '*', tiledEligible: true, platform: 'tablet', mode: 'preserve' },
  { widthClass: 'tablet', landscape: '*', tiledEligible: false, platform: 'tablet', mode: 'preserve' },
  { widthClass: 'phone', landscape: true, tiledEligible: true, platform: 'phone', mode: 'preserve' },
  { widthClass: 'phone', landscape: false, tiledEligible: true, platform: 'phone', mode: 'preserve' },
  { widthClass: 'phone', landscape: '*', tiledEligible: false, platform: 'phone', mode: 'preserve' },
];

function combineBalancedSplitNodes<TTab extends SplitTreeTab>(
  nodes: readonly SplitTreeNode<TTab>[],
  direction: SplitTreeDirection,
  idPrefix: string,
): SplitTreeNode<TTab> {
return (nodes.length === 1) ? (() => {
    return nodes[0]!;
  })() : (() => {
const first = nodes[0]!;
const rest = nodes.slice(1);
return {
    id: `${idPrefix}-${nodes.length}`,
    type: 'split',
    direction,
    ratio: 1 / nodes.length,
    first,
    second: combineBalancedSplitNodes(rest, direction, idPrefix),
  };
})();
}

export function buildAdaptiveSplitTreeFromPanes<TTab extends SplitTreeTab = SplitTreeTab>(
  panes: readonly SplitTreePane<TTab>[],
): SplitTreeNode<TTab> | undefined {
return (panes.length < 2) ? (() => {
    return panes[0]
      ? {
          id: `adaptive-leaf-${panes[0].id}`,
          type: 'leaf',
          pane: panes[0],
        }
      : undefined;
  })() : (() => {
const arrangement = planDesktopGroupArrangement(panes.length, 'auto');
const rowNodes: SplitTreeNode<TTab>[] = [];
__policyT1: for (let r = 0; r < arrangement.rows; r += 1) {
    const start = r * arrangement.cols;
    const rowPanes = panes.slice(start, start + arrangement.cols);
    for (let __policyOnce13 = (rowPanes.length === 0) ? 1 : 0; __policyOnce13-- > 0;) { continue __policyT1; }
    const leaves: SplitTreeNode<TTab>[] = rowPanes.map((pane) => ({
      id: `adaptive-leaf-${pane.id}`,
      type: 'leaf',
      pane,
    }));
    rowNodes.push(combineBalancedSplitNodes(leaves, 'row', `adaptive-row-${r}`));
  }
return combineBalancedSplitNodes(rowNodes, 'column', 'adaptive-col');
})();
}

export function resolveAdaptiveStagePresentation<TTab extends SplitTreeTab = SplitTreeTab>(params: {
  viewportWidth: number;
  viewportHeight: number;
  panes: readonly SplitTreePane<TTab>[];
  savedQuadLayout?: 'left' | 'bottom';
  savedSplitTree?: SplitTreeNode<TTab>;
}): {
  platform: PanePlatform;
  quadLayout?: 'left' | 'bottom';
  splitTree?: SplitTreeNode<TTab>;
  tiledFromQuad: boolean;
} {
  const outcome = evalNetworkWasm<
    {
      viewportWidth: number;
      viewportHeight: number;
      paneCount: number;
      savedQuadLayout?: 'left' | 'bottom' | null;
    },
    {
      platform: PanePlatform;
      widthClass: 'phone' | 'tablet' | 'desktop';
      landscape: boolean;
      tiledEligible: boolean;
      mode: 'tiled-grid' | 'quad-left' | 'quad-bottom' | 'preserve';
      quadLayout?: 'left' | 'bottom';
      useSavedSplitTree: boolean;
      tiledFromQuad: boolean;
    }
  >('workspace_adaptive_stage', {
    viewportWidth: params.viewportWidth,
    viewportHeight: params.viewportHeight,
    paneCount: params.panes.length,
    savedQuadLayout: params.savedQuadLayout ?? null,
  });
  const splitTree = outcome.tiledFromQuad
    ? buildAdaptiveSplitTreeFromPanes(params.panes)
    : (outcome.useSavedSplitTree ? params.savedSplitTree : undefined);
  return {
    platform: outcome.platform,
    ...(outcome.quadLayout ? { quadLayout: outcome.quadLayout } : {}),
    ...(splitTree ? { splitTree } : {}),
    tiledFromQuad: outcome.tiledFromQuad,
  };
}

export const SYNCED_LAYOUT_DELETE_CLOUD_CHIP: AsyncCompositeChip<
  SyncedLayoutMutateContext,
  { readonly cloudId: string; readonly expectedVersion?: number },
  { readonly deletedId: string }
> = bindAsyncTypedChips('workspace.synced_layout.delete_cloud', 'delete_request', 'deleted_cloud', [
  asyncChip(
    'validate_cloud_delete',
    'delete_request',
    'validated_delete',
    'Pure',
    (_ctx, req: { readonly cloudId: string; readonly expectedVersion?: number }) => {
      const cloudId = requireSafeString(req.cloudId, 'cloudId', 128, true);
      return { cloudId, expectedVersion: req.expectedVersion };
    },
  ),
  asyncChip(
    'commit_cloud_delete',
    'validated_delete',
    'deleted_cloud',
    'External',
    (ctx: SyncedLayoutMutateContext, req: { readonly cloudId: string; readonly expectedVersion?: number }) =>
      ctx.client.deleteLayout(req.cloudId, {
        ...(req.expectedVersion !== undefined ? { expectedVersion: req.expectedVersion } : {}),
      }),
  ),
]);
