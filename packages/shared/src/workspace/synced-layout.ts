import {
  asyncChip,
  bindAsyncTypedChips,
  bindTypedChips,
  chip,
  type AsyncCompositeChip,
  type CompositeChip,
} from '../fsm/chips';
import { decideRow } from '../fsm/table-engine';
import type { PanePlatform } from '../react/pane-profile';
import type { SplitTreeDirection, SplitTreeNode, SplitTreePane, SplitTreeTab } from './split-tree-workspace';

export const SYNCED_LAYOUT_SCHEMA_VERSION = 1;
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

// @table:decisions object=SyncedWindowGroupSync module=zterm_shared
export const WORKSPACE_ATLAS_GRID_RULES: readonly WorkspaceAtlasGridRow[] = [
  { minSlot: 1, maxSlot: 4, cols: 2, rows: 2 },
  { minSlot: 5, maxSlot: 5, cols: 3, rows: 2 },
];

export function resolveWorkspaceAtlasGrid(maxSlot: number): { cols: number; rows: number } | null {
  if (!Number.isInteger(maxSlot) || maxSlot < 1 || maxSlot > HOST_MAX_ATLAS_SLOTS) return null;
  const matched = decideRow(
    WORKSPACE_ATLAS_GRID_RULES,
    (row) => maxSlot >= row.minSlot && maxSlot <= row.maxSlot,
  );
  return { cols: matched.cols, rows: matched.rows };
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
    }
  | {
      kind: 'display';
      displayName: string;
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

export interface SyncedWindowGroupDraft {
  name: string;
  primaryItemId: string;
  items: SyncedWindowItem[];
  desktopSplitTree?: SyncedSplitTreeNode;
}

export interface SyncedWindowGroup extends SyncedWindowGroupDraft {
  schemaVersion: 1;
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
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new LayoutSyncValidationError(field, 'must be an object');
  }
  return value as Record<string, unknown>;
}

function assertAllowedKeys(
  record: Record<string, unknown>,
  allowed: readonly string[],
  field: string,
): void {
  const allowedSet = new Set(allowed);
  for (const key of Object.keys(record)) {
    if (!allowedSet.has(key)) {
      throw new LayoutSyncValidationError(`${field}.${key}`, 'unknown field');
    }
  }
}

function requireSafeString(
  value: unknown,
  field: string,
  maxBytes = 512,
  trim = false,
): string {
  if (typeof value !== 'string') {
    throw new LayoutSyncValidationError(field, 'must be a string');
  }
  const normalized = trim ? value.trim() : value;
  if (!normalized) {
    throw new LayoutSyncValidationError(field, 'must not be empty');
  }
  if (UNSAFE_CHAR_PATTERN.test(normalized)) {
    throw new LayoutSyncValidationError(field, 'contains unsafe control characters');
  }
  if (utf8Encoder.encode(normalized).byteLength > maxBytes) {
    throw new LayoutSyncValidationError(field, `must be at most ${maxBytes} UTF-8 bytes`);
  }
  return normalized;
}

function optionalSafeString(
  value: unknown,
  field: string,
  maxBytes = 512,
  trim = false,
): string | undefined {
  if (value === undefined) return undefined;
  return requireSafeString(value, field, maxBytes, trim);
}

export function normalizeSyncedLayoutName(rawName: unknown, field = 'name'): string {
  const normalized = requireSafeString(rawName, field, 512, true);
  if (Array.from(normalized).length > SYNCED_LAYOUT_MAX_NAME_LENGTH) {
    throw new LayoutSyncValidationError(
      field,
      `must be at most ${SYNCED_LAYOUT_MAX_NAME_LENGTH} characters`,
    );
  }
  return normalized;
}

export function normalizeDesktopPresentationArrangement(
  raw: unknown,
): DesktopPresentationArrangement {
  if (raw === 'grid' || raw === 'columns' || raw === 'tabs' || raw === 'auto') {
    return raw;
  }
  return 'auto';
}

export function parseSyncedHostRef(value: unknown, field = 'host'): SyncedHostRef {
  const record = requireRecord(value, field);
  assertAllowedKeys(record, ['daemonHostId', 'deviceId', 'hostname', 'displayName'], field);
  const daemonHostId = optionalSafeString(record.daemonHostId, `${field}.daemonHostId`, 256, true);
  const deviceId = optionalSafeString(record.deviceId, `${field}.deviceId`, 256, true);
  const hostname = optionalSafeString(record.hostname, `${field}.hostname`, 256, true);
  const displayName = optionalSafeString(record.displayName, `${field}.displayName`, 256, true);
  if (!daemonHostId && !deviceId && !hostname) {
    throw new LayoutSyncValidationError(
      field,
      'must include at least one of daemonHostId, deviceId, or hostname',
    );
  }
  return {
    ...(daemonHostId ? { daemonHostId } : {}),
    ...(deviceId ? { deviceId } : {}),
    ...(hostname ? { hostname } : {}),
    ...(displayName ? { displayName } : {}),
  };
}

export function parseSyncedWindowTarget(value: unknown, field = 'target'): SyncedWindowTarget {
  const record = requireRecord(value, field);
  if (record.kind === 'window') {
    assertAllowedKeys(record, ['kind', 'appBundleId', 'appName', 'windowTitle'], field);
    const appBundleId = optionalSafeString(record.appBundleId, `${field}.appBundleId`, 256, true);
    const appName = requireSafeString(record.appName, `${field}.appName`, 256, true);
    const windowTitle = optionalSafeString(record.windowTitle, `${field}.windowTitle`, 512, true);
    return {
      kind: 'window',
      ...(appBundleId ? { appBundleId } : {}),
      appName,
      ...(windowTitle ? { windowTitle } : {}),
    };
  }
  if (record.kind === 'display') {
    assertAllowedKeys(record, ['kind', 'displayName'], field);
    return {
      kind: 'display',
      displayName: requireSafeString(record.displayName, `${field}.displayName`, 256, true),
    };
  }
  if (record.kind === 'terminal') {
    assertAllowedKeys(record, ['kind', 'sessionName', 'backend'], field);
    const sessionName = optionalSafeString(record.sessionName, `${field}.sessionName`, 256, true);
    let backend: 'tmux' | 'herdr' | undefined;
    if (record.backend !== undefined) {
      if (record.backend !== 'tmux' && record.backend !== 'herdr') {
        throw new LayoutSyncValidationError(`${field}.backend`, 'must be tmux or herdr');
      }
      backend = record.backend;
    }
    return {
      kind: 'terminal',
      ...(sessionName ? { sessionName } : {}),
      ...(backend ? { backend } : {}),
    };
  }
  throw new LayoutSyncValidationError(`${field}.kind`, 'must be window, display, or terminal');
}

export function parseSyncedWindowItem(value: unknown, field = 'item'): SyncedWindowItem {
  const record = requireRecord(value, field);
  assertAllowedKeys(record, ['id', 'host', 'target', 'widthMode'], field);
  const id = requireSafeString(record.id, `${field}.id`, 128, true);
  const host = parseSyncedHostRef(record.host, `${field}.host`);
  const target = parseSyncedWindowTarget(record.target, `${field}.target`);
  let widthMode: 'adaptive-phone' | 'mirror-fixed' | undefined;
  if (record.widthMode !== undefined) {
    if (record.widthMode !== 'adaptive-phone' && record.widthMode !== 'mirror-fixed') {
      throw new LayoutSyncValidationError(
        `${field}.widthMode`,
        'must be adaptive-phone or mirror-fixed',
      );
    }
    widthMode = record.widthMode;
  }
  return {
    id,
    host,
    target,
    ...(widthMode ? { widthMode } : {}),
  };
}

function parseSyncedSplitTreeNode(
  value: unknown,
  validItemIds: ReadonlySet<string>,
  field: string,
  depth = 0,
): SyncedSplitTreeNode {
  if (depth > 8) {
    throw new LayoutSyncValidationError(field, 'split tree exceeds max depth');
  }
  const record = requireRecord(value, field);
  if (record.type === 'leaf') {
    assertAllowedKeys(record, ['type', 'itemId'], field);
    const itemId = requireSafeString(record.itemId, `${field}.itemId`, 128, true);
    if (!validItemIds.has(itemId)) {
      throw new LayoutSyncValidationError(`${field}.itemId`, 'must reference an item in items');
    }
    return { type: 'leaf', itemId };
  }
  if (record.type === 'split') {
    assertAllowedKeys(record, ['type', 'direction', 'ratio', 'first', 'second'], field);
    if (record.direction !== 'row' && record.direction !== 'column') {
      throw new LayoutSyncValidationError(`${field}.direction`, 'must be row or column');
    }
    if (typeof record.ratio !== 'number' || !Number.isFinite(record.ratio)) {
      throw new LayoutSyncValidationError(`${field}.ratio`, 'must be a finite number');
    }
    const ratio = Math.max(0.05, Math.min(0.95, record.ratio));
    return {
      type: 'split',
      direction: record.direction,
      ratio,
      first: parseSyncedSplitTreeNode(record.first, validItemIds, `${field}.first`, depth + 1),
      second: parseSyncedSplitTreeNode(record.second, validItemIds, `${field}.second`, depth + 1),
    };
  }
  throw new LayoutSyncValidationError(`${field}.type`, 'must be leaf or split');
}

export function parseSyncedWindowGroupDraft(
  value: unknown,
  field = 'layout',
): SyncedWindowGroupDraft {
  const record = requireRecord(value, field);
  assertAllowedKeys(record, ['name', 'primaryItemId', 'items', 'desktopSplitTree'], field);
  const name = normalizeSyncedLayoutName(record.name, `${field}.name`);
  if (!Array.isArray(record.items)) {
    throw new LayoutSyncValidationError(`${field}.items`, 'must be an array');
  }
  if (record.items.length < 1 || record.items.length > SYNCED_LAYOUT_MAX_ITEMS) {
    throw new LayoutSyncValidationError(
      `${field}.items`,
      `must contain between 1 and ${SYNCED_LAYOUT_MAX_ITEMS} items`,
    );
  }
  const items: SyncedWindowItem[] = [];
  const seenIds = new Set<string>();
  for (let i = 0; i < record.items.length; i++) {
    const parsed = parseSyncedWindowItem(record.items[i], `${field}.items[${i}]`);
    if (seenIds.has(parsed.id)) {
      throw new LayoutSyncValidationError(`${field}.items[${i}].id`, 'duplicate item id');
    }
    seenIds.add(parsed.id);
    items.push(parsed);
  }
  const primaryItemId = requireSafeString(record.primaryItemId, `${field}.primaryItemId`, 128, true);
  if (!seenIds.has(primaryItemId)) {
    throw new LayoutSyncValidationError(
      `${field}.primaryItemId`,
      'must match one item id in items',
    );
  }
  const desktopSplitTree = record.desktopSplitTree !== undefined
    ? parseSyncedSplitTreeNode(record.desktopSplitTree, seenIds, `${field}.desktopSplitTree`)
    : undefined;
  return {
    name,
    primaryItemId,
    items,
    ...(desktopSplitTree ? { desktopSplitTree } : {}),
  };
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
      'desktopSplitTree',
      'version',
      'contentHash',
      'updatedAt',
      'updatedByDeviceId',
    ],
    field,
  );
  if (record.schemaVersion !== SYNCED_LAYOUT_SCHEMA_VERSION) {
    throw new LayoutSyncValidationError(
      `${field}.schemaVersion`,
      `must be ${SYNCED_LAYOUT_SCHEMA_VERSION}`,
    );
  }
  const id = requireSafeString(record.id, `${field}.id`, 128, true);
  const draft = parseSyncedWindowGroupDraft(
    {
      name: record.name,
      primaryItemId: record.primaryItemId,
      items: record.items,
      ...(record.desktopSplitTree !== undefined ? { desktopSplitTree: record.desktopSplitTree } : {}),
    },
    field,
  );
  if (typeof record.version !== 'number' || !Number.isInteger(record.version) || record.version < 1) {
    throw new LayoutSyncValidationError(`${field}.version`, 'must be a positive integer');
  }
  const contentHash = requireSafeString(record.contentHash, `${field}.contentHash`, 128, true);
  if (typeof record.updatedAt !== 'number' || !Number.isFinite(record.updatedAt) || record.updatedAt < 0) {
    throw new LayoutSyncValidationError(`${field}.updatedAt`, 'must be a non-negative timestamp');
  }
  const updatedByDeviceId = optionalSafeString(
    record.updatedByDeviceId,
    `${field}.updatedByDeviceId`,
    256,
    true,
  );
  return {
    schemaVersion: SYNCED_LAYOUT_SCHEMA_VERSION,
    id,
    ...draft,
    version: record.version,
    contentHash,
    updatedAt: record.updatedAt,
    ...(updatedByDeviceId ? { updatedByDeviceId } : {}),
  };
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
  if (target.kind === 'window') {
    return {
      kind: 'window',
      appBundleId: target.appBundleId ?? null,
      appName: target.appName,
      windowTitle: target.windowTitle ?? null,
    };
  }
  if (target.kind === 'display') {
    return {
      kind: 'display',
      displayName: target.displayName,
    };
  }
  return {
    kind: 'terminal',
    sessionName: target.sessionName ?? null,
    backend: target.backend ?? null,
  };
}

export function computeSyncedLayoutContentHash(draft: SyncedWindowGroupDraft): string {
  const canonical = {
    schemaVersion: SYNCED_LAYOUT_SCHEMA_VERSION,
    name: draft.name.trim(),
    primaryItemId: draft.primaryItemId,
    items: draft.items.map(item => ({
      id: item.id,
      host: canonicalHost(item.host),
      target: canonicalTarget(item.target),
      widthMode: item.widthMode ?? null,
    })),
  };
  return sha256HexUtf8(JSON.stringify(canonical));
}

export function toSyncedHostRef(host: SyncedHostRef): SyncedHostRef {
  const out: SyncedHostRef = {};
  if (host.daemonHostId?.trim()) out.daemonHostId = host.daemonHostId.trim();
  if (host.deviceId?.trim()) out.deviceId = host.deviceId.trim();
  if (host.hostname?.trim()) out.hostname = host.hostname.trim();
  if (host.displayName?.trim()) out.displayName = host.displayName.trim();
  return out;
}

export interface HostResolutionPriorityRow {
  readonly rank: number;
  readonly field: 'daemonHostId' | 'deviceId' | 'hostname';
}

// @table:decisions object=SyncedWindowGroupSync module=zterm_shared
export const HOST_RESOLUTION_PRIORITY_ROWS: readonly HostResolutionPriorityRow[] = [
  { rank: 1, field: 'daemonHostId' },
  { rank: 2, field: 'deviceId' },
  { rank: 3, field: 'hostname' },
];

export interface HostResolutionContext {
  readonly priorityRows: readonly HostResolutionPriorityRow[];
  readonly localHosts: readonly SyncedHostRef[];
}

export const HOST_RESOLUTION_CHIP: CompositeChip<
  HostResolutionContext,
  SyncedHostRef,
  SyncedHostRef | null
> = bindTypedChips('workspace.synced_layout.host_resolve', 'host_ref', 'resolved_host', [
  chip('normalize_host_ref', 'host_ref', 'normalized_host_ref', 'Pure', (_ctx, ref: SyncedHostRef) =>
    toSyncedHostRef(ref),
  ),
  chip(
    'match_host_by_priority',
    'normalized_host_ref',
    'resolved_host',
    'Read',
    (ctx: HostResolutionContext, ref: SyncedHostRef) => {
      const ordered = [...ctx.priorityRows].sort((a, b) => a.rank - b.rank);
      for (const rule of ordered) {
        if (rule.field === 'daemonHostId' && ref.daemonHostId) {
          const matched = ctx.localHosts.find(
            host => host.daemonHostId && host.daemonHostId === ref.daemonHostId,
          );
          if (matched) return matched;
        } else if (rule.field === 'deviceId' && ref.deviceId) {
          const matched = ctx.localHosts.find(
            host => host.deviceId && host.deviceId === ref.deviceId,
          );
          if (matched) return matched;
        } else if (rule.field === 'hostname' && ref.hostname) {
          const targetHostname = ref.hostname.trim().toLowerCase();
          const matched = ctx.localHosts.find(
            host => host.hostname && host.hostname.trim().toLowerCase() === targetHostname,
          );
          if (matched) return matched;
        }
      }
      return null;
    },
  ),
]);

export function resolveHostForSyncedRef<
  THost extends SyncedHostRef,
>(ref: SyncedHostRef, localHosts: readonly THost[]): THost | null {
  return HOST_RESOLUTION_CHIP.run(
    { priorityRows: HOST_RESOLUTION_PRIORITY_ROWS, localHosts },
    ref,
  ) as THost | null;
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

// @table:decisions object=SyncedWindowGroupSync module=zterm_shared
export const DESKTOP_ARRANGEMENT_ROWS: readonly DesktopArrangementRow[] = [
  { preference: 'tabs', minCount: 1, maxCount: 16, arrangement: 'tabs', geometry: 'fixed-1x1' },
  { preference: 'columns', minCount: 1, maxCount: 16, arrangement: 'columns', geometry: 'single-row' },
  { preference: 'auto', minCount: 1, maxCount: 1, arrangement: 'grid', geometry: 'square-grid' },
  { preference: 'auto', minCount: 2, maxCount: 3, arrangement: 'columns', geometry: 'single-row' },
  { preference: 'auto', minCount: 4, maxCount: 16, arrangement: 'grid', geometry: 'square-grid' },
  { preference: 'grid', minCount: 1, maxCount: 16, arrangement: 'grid', geometry: 'square-grid' },
];

export const DESKTOP_ARRANGEMENT_PLAN_CHIP: CompositeChip<
  { readonly rows: readonly DesktopArrangementRow[] },
  { readonly itemCount: number; readonly preference: DesktopPresentationArrangement },
  DesktopGroupArrangementPlan
> = bindTypedChips('workspace.synced_layout.desktop_arrangement', 'arrangement_request', 'arrangement_plan', [
  chip(
    'clamp_arrangement_request',
    'arrangement_request',
    'clamped_request',
    'Pure',
    (_ctx, req: { readonly itemCount: number; readonly preference: DesktopPresentationArrangement }) => ({
      count: Math.max(1, Math.min(SYNCED_LAYOUT_MAX_ITEMS, Math.trunc(req.itemCount))),
      preference: req.preference,
    }),
  ),
  chip(
    'evaluate_arrangement_table',
    'clamped_request',
    'arrangement_plan',
    'Pure',
    (
      ctx: { readonly rows: readonly DesktopArrangementRow[] },
      req: { readonly count: number; readonly preference: DesktopPresentationArrangement },
    ) => {
      const rule = decideRow(
        ctx.rows,
        candidate =>
          candidate.preference === req.preference
          && req.count >= candidate.minCount
          && req.count <= candidate.maxCount,
      );
      if (rule.geometry === 'fixed-1x1') {
        return { arrangement: rule.arrangement, rows: 1, cols: 1 };
      }
      if (rule.geometry === 'single-row') {
        return { arrangement: rule.arrangement, rows: 1, cols: req.count };
      }
      const cols = Math.ceil(Math.sqrt(req.count));
      const rows = Math.ceil(req.count / cols);
      return { arrangement: rule.arrangement, rows, cols };
    },
  ),
]);

export function planDesktopGroupArrangement(
  itemCount: number,
  preference: DesktopPresentationArrangement,
): DesktopGroupArrangementPlan {
  return DESKTOP_ARRANGEMENT_PLAN_CHIP.run(
    { rows: DESKTOP_ARRANGEMENT_ROWS },
    { itemCount, preference },
  );
}

export function selectActivePhoneWindowPool<T extends { id: string }>(
  items: readonly T[],
  focusedId: string,
  maxActive = PHONE_MAX_ACTIVE_STREAM_POOL,
): T[] {
  if (items.length === 0 || maxActive <= 0) return [];
  if (items.length <= maxActive) return [...items];
  const focusIdx = Math.max(0, items.findIndex(item => item.id === focusedId));
  const chosenIndices = new Set<number>([focusIdx]);
  for (let offset = 1; chosenIndices.size < maxActive && offset < items.length; offset++) {
    const right = focusIdx + offset;
    if (right < items.length && chosenIndices.size < maxActive) chosenIndices.add(right);
    const left = focusIdx - offset;
    if (left >= 0 && chosenIndices.size < maxActive) chosenIndices.add(left);
  }
  return items.filter((_, index) => chosenIndices.has(index));
}

interface SyncStatusRow {
  readonly hasBinding: boolean | '*';
  readonly hasCloud: boolean | '*';
  readonly localChanged: boolean | '*';
  readonly cloudChanged: boolean | '*';
  readonly sameContent: boolean | '*';
  readonly status: SyncedLayoutSyncStatus;
}

// @table:decisions object=SyncedWindowGroupSync module=zterm_shared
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
  const { localHash, binding, cloud } = params;
  const hasBinding = Boolean(binding);
  const hasCloud = Boolean(cloud);
  const localChanged = binding ? localHash !== binding.lastSyncedHash : false;
  const cloudChanged = binding && cloud
    ? cloud.version !== binding.lastSyncedVersion || cloud.contentHash !== binding.lastSyncedHash
    : false;
  const sameContent = cloud ? localHash === cloud.contentHash : false;

  const row = decideRow(
    SYNCED_LAYOUT_STATUS_ROWS,
    candidate =>
      (candidate.hasBinding === '*' || candidate.hasBinding === hasBinding)
      && (candidate.hasCloud === '*' || candidate.hasCloud === hasCloud)
      && (candidate.localChanged === '*' || candidate.localChanged === localChanged)
      && (candidate.cloudChanged === '*' || candidate.cloudChanged === cloudChanged)
      && (candidate.sameContent === '*' || candidate.sameContent === sameContent),
  );
  return row.status;
}

interface UploadDecisionRow {
  readonly hasBinding: boolean | '*';
  readonly cloudExistsById: boolean | '*';
  readonly cloudExistsByName: boolean | '*';
  readonly needsConflictConfirm: boolean | '*';
  readonly forceOverwrite: boolean | '*';
  readonly action: SyncedLayoutUploadAction;
}

// @table:decisions object=SyncedWindowGroupSync module=zterm_shared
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
  const needsConflictConfirm = params.status === 'behind-cloud' || params.status === 'diverged';
  const row = decideRow(
    SYNCED_LAYOUT_UPLOAD_ROWS,
    candidate =>
      (candidate.hasBinding === '*' || candidate.hasBinding === params.hasBinding)
      && (candidate.cloudExistsById === '*' || candidate.cloudExistsById === params.cloudExistsById)
      && (candidate.cloudExistsByName === '*' || candidate.cloudExistsByName === params.cloudExistsByName)
      && (candidate.needsConflictConfirm === '*' || candidate.needsConflictConfirm === needsConflictConfirm)
      && (candidate.forceOverwrite === '*' || candidate.forceOverwrite === params.forceOverwrite),
    'ordered',
  );
  return row.action;
}

interface DownloadDecisionRow {
  readonly hasLocalMatch: boolean;
  readonly localDirty: boolean | '*';
  readonly forceOverwrite: boolean | '*';
  readonly action: SyncedLayoutDownloadAction;
}

// @table:decisions object=SyncedWindowGroupSync module=zterm_shared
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
  const row = decideRow(
    SYNCED_LAYOUT_DOWNLOAD_ROWS,
    candidate =>
      candidate.hasLocalMatch === params.hasLocalMatch
      && (candidate.localDirty === '*' || candidate.localDirty === params.localDirty)
      && (candidate.forceOverwrite === '*' || candidate.forceOverwrite === params.forceOverwrite),
  );
  return row.action;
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
    if (!this.baseUrl || !this.accessToken) {
      throw new RelayLayoutSyncError(401, 'unauthorized', 'Relay account is not signed in');
    }
    const headers = new Headers(init.headers ?? {});
    headers.set('Authorization', `Bearer ${this.accessToken}`);
    if (init.body !== undefined && !headers.has('Content-Type')) {
      headers.set('Content-Type', 'application/json');
    }
    const response = await fetch(`${this.baseUrl}${path}`, {
      ...init,
      headers,
    });
    const text = await response.text();
    let payload: Record<string, unknown> | undefined;
    if (text) {
      try {
        payload = JSON.parse(text) as Record<string, unknown>;
      } catch {
        payload = undefined;
      }
    }
    if (!response.ok) {
      const errorObj = payload?.error && typeof payload.error === 'object'
        ? (payload.error as Record<string, unknown>)
        : undefined;
      const code = typeof errorObj?.code === 'string' ? errorObj.code : 'request_failed';
      const message = typeof errorObj?.message === 'string'
        ? errorObj.message
        : `Relay request failed (${response.status})`;
      let currentCloud: SyncedWindowGroup | undefined;
      if (payload?.current !== undefined) {
        try {
          currentCloud = parseSyncedWindowGroup(payload.current, 'current');
        } catch {
          currentCloud = undefined;
        }
      }
      throw new RelayLayoutSyncError(response.status, code, message, currentCloud);
    }
    return (payload ?? {}) as T;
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
      const hasBinding = Boolean(stage.binding);
      const hasCloud = Boolean(matchedCloud);
      const localChanged = stage.binding ? stage.localHash !== stage.binding.lastSyncedHash : false;
      const cloudChanged = stage.binding && matchedCloud
        ? matchedCloud.version !== stage.binding.lastSyncedVersion
          || matchedCloud.contentHash !== stage.binding.lastSyncedHash
        : false;
      const sameContent = matchedCloud ? stage.localHash === matchedCloud.contentHash : false;
      const status = decideRow(
        ctx.statusRows,
        candidate =>
          (candidate.hasBinding === '*' || candidate.hasBinding === hasBinding)
          && (candidate.hasCloud === '*' || candidate.hasCloud === hasCloud)
          && (candidate.localChanged === '*' || candidate.localChanged === localChanged)
          && (candidate.cloudChanged === '*' || candidate.cloudChanged === cloudChanged)
          && (candidate.sameContent === '*' || candidate.sameContent === sameContent),
      ).status;
      const needsConflictConfirm = status === 'behind-cloud' || status === 'diverged';
      const action = decideRow(
        ctx.uploadRows,
        candidate =>
          (candidate.hasBinding === '*' || candidate.hasBinding === hasBinding)
          && (candidate.cloudExistsById === '*' || candidate.cloudExistsById === Boolean(cloudById))
          && (candidate.cloudExistsByName === '*' || candidate.cloudExistsByName === Boolean(cloudByName))
          && (candidate.needsConflictConfirm === '*' || candidate.needsConflictConfirm === needsConflictConfirm)
          && (candidate.forceOverwrite === '*' || candidate.forceOverwrite === stage.forceOverwrite),
        'ordered',
      ).action;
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
      if (plan.action === 'confirm-replace-same-name') {
        return {
          kind: 'conflict',
          reason: 'replace-same-name',
          actionLabel: '覆盖云端',
          message: `云端已有同名布局「${plan.draft.name}」，是否用本地布局覆盖云端？`,
          cloudLayouts: plan.latestList,
        };
      }
      if (plan.action === 'confirm-recreate-deleted-cloud') {
        return {
          kind: 'conflict',
          reason: 'recreate-deleted-cloud',
          actionLabel: '覆盖云端',
          message: `原云端布局「${plan.draft.name}」已删除，是否重新创建到云端？`,
          cloudLayouts: plan.latestList,
        };
      }
      if (plan.action === 'confirm-overwrite-cloud') {
        return {
          kind: 'conflict',
          reason: 'overwrite-cloud',
          actionLabel: '覆盖云端',
          message: `云端「${plan.draft.name}」有更新或分歧，是否覆盖云端版本？`,
          cloudLayouts: plan.latestList,
        };
      }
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
        if (error instanceof RelayLayoutSyncError && error.statusCode === 409) {
          const cloudLayouts = await ctx.client.listLayouts().catch(() => plan.latestList);
          return {
            kind: 'conflict',
            reason: 'version-conflict',
            actionLabel: '强制覆盖云端',
            message: `上传「${plan.draft.name}」发生云端版本冲突（${error.message}），请确认覆盖。`,
            cloudLayouts,
          };
        }
        throw error;
      }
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
      ctx: SyncedLayoutDownloadContext,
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
      const action = decideRow(
        ctx.downloadRows,
        candidate =>
          candidate.hasLocalMatch === Boolean(localMatch)
          && (candidate.localDirty === '*' || candidate.localDirty === localDirty)
          && (candidate.forceOverwrite === '*' || candidate.forceOverwrite === stage.input.forceOverwrite),
      ).action;
      if (action === 'confirm-overwrite-local' && localMatch) {
        return {
          kind: 'conflict',
          existingName: localMatch.existingName,
          actionLabel: '覆盖本地',
          message: `本地布局「${localMatch.existingName}」有未上传修改，是否用云端版本覆盖本地？`,
          cloud: stage.cloud,
        };
      }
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

// @table:decisions object=SyncedWindowGroupSync module=zterm_shared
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
  if (nodes.length === 1) {
    return nodes[0]!;
  }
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
}

export function buildAdaptiveSplitTreeFromPanes<TTab extends SplitTreeTab = SplitTreeTab>(
  panes: readonly SplitTreePane<TTab>[],
): SplitTreeNode<TTab> | undefined {
  if (panes.length < 2) {
    return panes[0]
      ? {
          id: `adaptive-leaf-${panes[0].id}`,
          type: 'leaf',
          pane: panes[0],
        }
      : undefined;
  }
  const arrangement = planDesktopGroupArrangement(panes.length, 'auto');
  const rowNodes: SplitTreeNode<TTab>[] = [];
  for (let r = 0; r < arrangement.rows; r += 1) {
    const start = r * arrangement.cols;
    const rowPanes = panes.slice(start, start + arrangement.cols);
    if (rowPanes.length === 0) continue;
    const leaves: SplitTreeNode<TTab>[] = rowPanes.map((pane) => ({
      id: `adaptive-leaf-${pane.id}`,
      type: 'leaf',
      pane,
    }));
    rowNodes.push(combineBalancedSplitNodes(leaves, 'row', `adaptive-row-${r}`));
  }
  return combineBalancedSplitNodes(rowNodes, 'column', 'adaptive-col');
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
  const safeW = Number.isFinite(params.viewportWidth) && params.viewportWidth > 0 ? params.viewportWidth : 390;
  const safeH = Number.isFinite(params.viewportHeight) && params.viewportHeight > 0 ? params.viewportHeight : 844;
  const landscape = safeW > safeH;
  const widthClass: AdaptiveStageLayoutRow['widthClass'] = safeW >= 1024
    ? 'desktop'
    : (safeW >= 768 || (safeW >= 600 && safeH >= 420))
      ? 'tablet'
      : 'phone';
  const hasQuad = params.savedQuadLayout === 'left' || params.savedQuadLayout === 'bottom';
  const tiledEligible = hasQuad && params.panes.length >= 2;
  const rule = decideRow(
    ADAPTIVE_STAGE_LAYOUT_ROWS,
    candidate =>
      candidate.widthClass === widthClass
      && (candidate.landscape === '*' || candidate.landscape === landscape)
      && candidate.tiledEligible === tiledEligible,
  );
  if (rule.mode === 'tiled-grid') {
    return {
      platform: rule.platform,
      quadLayout: undefined,
      splitTree: buildAdaptiveSplitTreeFromPanes(params.panes),
      tiledFromQuad: true,
    };
  }
  if (rule.mode === 'quad-left') {
    return {
      platform: rule.platform,
      quadLayout: 'left',
      splitTree: undefined,
      tiledFromQuad: false,
    };
  }
  if (rule.mode === 'quad-bottom') {
    return {
      platform: rule.platform,
      quadLayout: 'bottom',
      splitTree: undefined,
      tiledFromQuad: false,
    };
  }
  return {
    platform: rule.platform,
    quadLayout: params.savedQuadLayout,
    splitTree: params.savedQuadLayout ? undefined : params.savedSplitTree,
    tiledFromQuad: false,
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
