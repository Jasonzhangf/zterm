import { bindTypedChips, chip, type CompositeChip } from '../fsm/chips.js';
import { decideRow } from '../fsm/table-engine.js';
import type { RelayDirectoryDevice } from '../connection/relay-directory.js';

export const FILE_HUB_T2S_DIR_NAME = 'zterm-hub';
export const FILE_HUB_T2S_PHYSICAL_ROOT = '/tmp/zfsv3/nvme11/18675515367a/data/zterm-hub';
export const FILE_HUB_SHARE_DIR_NAME = 'share';
export const FILE_HUB_STORAGE_APP_ID = 'zterm-storage';
export const FILE_HUB_STORAGE_CAPABILITY = 'file-hub-storage';
export const FILE_HUB_CONFIG_SCHEMA_VERSION = 1 as const;
export const FILE_HUB_MANIFEST_NAME = 'hub-manifest.json';
export const DEFAULT_FILE_HUB_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export type FileHubRoutePreference = 'auto' | 'direct' | 'hub' | 't2s';
export type FileHubTargetScope = 'single-online' | 'multi-or-offline';
export type FileHubDirectPath = 'lan' | 'tailscale' | 'relay-only' | 'none';
export type FileHubSelectedRoute =
  | 'direct-lan-p2p'
  | 't2s-shared-hub'
  | 'direct-tailscale-p2p'
  | 'direct-relay-fallback';

export interface FileHubBestRouteInput {
  readonly preference: FileHubRoutePreference;
  readonly targetScope: FileHubTargetScope;
  readonly t2sAvailable: boolean;
  readonly directPath: FileHubDirectPath;
}

export interface FileHubBestRouteRow {
  readonly preference: FileHubRoutePreference | undefined;
  readonly targetScope: FileHubTargetScope | undefined;
  readonly t2sAvailable: boolean | undefined;
  readonly directPath: FileHubDirectPath | undefined;
  readonly route: FileHubSelectedRoute;
}

export interface FileHubRoutePlan {
  readonly route: FileHubSelectedRoute;
  readonly label: string;
  readonly usesT2sHub: boolean;
}

// @table:decisions module=file_hub_chips object=FileHubBestRoutePolicy
export const FILE_HUB_BEST_ROUTE_TABLE: readonly FileHubBestRouteRow[] = Object.freeze([
  // Explicit user override: force shared storage hub when available
  {
    preference: 'hub',
    targetScope: undefined,
    t2sAvailable: true,
    directPath: undefined,
    route: 't2s-shared-hub',
  },
  {
    preference: 't2s',
    targetScope: undefined,
    t2sAvailable: true,
    directPath: undefined,
    route: 't2s-shared-hub',
  },
  // Explicit user override: force direct peer path
  {
    preference: 'direct',
    targetScope: undefined,
    t2sAvailable: undefined,
    directPath: 'lan',
    route: 'direct-lan-p2p',
  },
  {
    preference: 'direct',
    targetScope: undefined,
    t2sAvailable: undefined,
    directPath: 'tailscale',
    route: 'direct-tailscale-p2p',
  },
  {
    preference: 'direct',
    targetScope: undefined,
    t2sAvailable: undefined,
    directPath: undefined,
    route: 'direct-relay-fallback',
  },
  // Auto best-route: single online peer on same LAN -> lowest-latency LAN P2P
  {
    preference: 'auto',
    targetScope: 'single-online',
    t2sAvailable: undefined,
    directPath: 'lan',
    route: 'direct-lan-p2p',
  },
  // Auto best-route: multi-device broadcast or offline target -> T2S shared hub if reachable
  {
    preference: 'auto',
    targetScope: 'multi-or-offline',
    t2sAvailable: true,
    directPath: undefined,
    route: 't2s-shared-hub',
  },
  // Auto best-route: single online peer on Tailscale -> direct Tailscale P2P
  {
    preference: 'auto',
    targetScope: 'single-online',
    t2sAvailable: undefined,
    directPath: 'tailscale',
    route: 'direct-tailscale-p2p',
  },
  // Auto best-route: any other case with T2S available -> T2S shared hub
  {
    preference: 'auto',
    targetScope: undefined,
    t2sAvailable: true,
    directPath: undefined,
    route: 't2s-shared-hub',
  },
  // Auto best-route: fallback to Tailscale or Relay when T2S is unavailable
  {
    preference: undefined,
    targetScope: undefined,
    t2sAvailable: false,
    directPath: 'tailscale',
    route: 'direct-tailscale-p2p',
  },
  {
    preference: undefined,
    targetScope: undefined,
    t2sAvailable: undefined,
    directPath: undefined,
    route: 'direct-relay-fallback',
  },
]);

export const FILE_HUB_ROUTE_LABELS: Readonly<Record<FileHubSelectedRoute, string>> = Object.freeze({
  'direct-lan-p2p': 'LAN 直传',
  't2s-shared-hub': '共享存储中转 (Hub share)',
  'direct-tailscale-p2p': 'Tailscale 直传',
  'direct-relay-fallback': 'Relay 兜底',
});

export const FILE_HUB_BEST_ROUTE_CHIP: CompositeChip<
  readonly FileHubBestRouteRow[],
  FileHubBestRouteInput,
  FileHubRoutePlan
> = bindTypedChips('shared.file_hub.best_route', 'route_facts', 'route_plan', [
  chip(
    'decide_best_route',
    'route_facts',
    'route_decision',
    'Pure',
    (table: readonly FileHubBestRouteRow[], facts: FileHubBestRouteInput): FileHubSelectedRoute =>
      decideRow(
        table,
        (row) =>
          (row.preference === undefined || row.preference === facts.preference) &&
          (row.targetScope === undefined || row.targetScope === facts.targetScope) &&
          (row.t2sAvailable === undefined || row.t2sAvailable === facts.t2sAvailable) &&
          (row.directPath === undefined || row.directPath === facts.directPath),
        'ordered',
      ).route,
  ),
  chip(
    'project_route_plan',
    'route_decision',
    'route_plan',
    'Pure',
    (_table: readonly FileHubBestRouteRow[], route: FileHubSelectedRoute): FileHubRoutePlan =>
      Object.freeze({
        route,
        label: FILE_HUB_ROUTE_LABELS[route],
        usesT2sHub: route === 't2s-shared-hub',
      }),
  ),
]);

export interface FileHubItem {
  readonly itemId: string;
  readonly fileName: string;
  readonly bytes: number;
  readonly sha256: string;
  readonly sourceDevice: string;
  readonly targetDevices: readonly string[];
  readonly route: FileHubSelectedRoute;
  readonly storageKind: 't2s-hub' | 'direct-peer';
  readonly storageDeviceId?: string;
  readonly storageRoot?: string;
  readonly hubRelPath?: string;
  readonly remotePath?: string;
  readonly message?: string;
  readonly agent?: string;
  readonly createdAt: string;
  readonly expiresAt?: string;
}

export interface FileHubManifest {
  readonly schemaVersion: 'zterm-file-hub/v1';
  readonly updatedAt: string;
  readonly items: readonly FileHubItem[];
}

export function pruneExpiredFileHubManifest(
  manifest: FileHubManifest,
  nowMs = Date.now(),
): FileHubManifest {
  const active = manifest.items.filter((item) => {
    if (!item.expiresAt) return true;
    const exp = Date.parse(item.expiresAt);
    return Number.isNaN(exp) || exp > nowMs;
  });
  return {
    schemaVersion: 'zterm-file-hub/v1',
    updatedAt: manifest.updatedAt,
    items: active,
  };
}

export function upsertFileHubManifestItem(
  manifest: FileHubManifest | null,
  item: FileHubItem,
  nowMs = Date.now(),
): FileHubManifest {
  const base = manifest
    ? pruneExpiredFileHubManifest(manifest, nowMs)
    : { schemaVersion: 'zterm-file-hub/v1' as const, updatedAt: new Date(nowMs).toISOString(), items: [] };
  const filtered = base.items.filter((existing) => existing.itemId !== item.itemId);
  return {
    schemaVersion: 'zterm-file-hub/v1',
    updatedAt: new Date(nowMs).toISOString(),
    items: [item, ...filtered],
  };
}

export function removeFileHubManifestItem(
  manifest: FileHubManifest,
  itemId: string,
  nowMs = Date.now(),
): FileHubManifest {
  return {
    schemaVersion: 'zterm-file-hub/v1',
    updatedAt: new Date(nowMs).toISOString(),
    items: manifest.items.filter((item) => item.itemId !== itemId),
  };
}

export type FileHubStorageKind = 'nas' | 'server' | 'custom';

export interface FileHubStorageDeviceOption {
  readonly deviceId: string;
  readonly daemonHostId?: string;
  readonly displayName: string;
  readonly storageKind: FileHubStorageKind;
  readonly defaultRootPath: string;
  readonly shareDirName: string;
  readonly localMountPath?: string;
  readonly connected?: boolean;
  readonly source: 'daemon-registered' | 'account-configured';
}

export interface AccountFileHubConfig {
  readonly schemaVersion: 1;
  readonly defaultStorageDeviceId?: string;
  readonly defaultStorageRoot?: string;
  readonly shareDirName: string;
  readonly localMountRoot?: string;
  readonly registeredStorageDevices: readonly FileHubStorageDeviceOption[];
  readonly updatedAt: string;
}

export type FileHubStorageSelectionKind =
  | 'explicit-mount-override'
  | 'configured-storage-device'
  | 'first-registered-storage-device'
  | 'local-mount-hint'
  | 'unconfigured';

export interface FileHubStorageSelectionInput {
  readonly hasExplicitMountOverride: boolean;
  readonly hasAccountDefaultDevice: boolean;
  readonly hasRegisteredStorageDevice: boolean;
  readonly hasLocalMountHint: boolean;
}

export interface FileHubStorageSelectionRow {
  readonly hasExplicitMountOverride: boolean | undefined;
  readonly hasAccountDefaultDevice: boolean | undefined;
  readonly hasRegisteredStorageDevice: boolean | undefined;
  readonly hasLocalMountHint: boolean | undefined;
  readonly selection: FileHubStorageSelectionKind;
}

// @table:decisions module=file_hub_chips object=FileHubStorageSelectionPolicy
export const FILE_HUB_STORAGE_SELECTION_TABLE: readonly FileHubStorageSelectionRow[] = Object.freeze([
  {
    hasExplicitMountOverride: true,
    hasAccountDefaultDevice: undefined,
    hasRegisteredStorageDevice: undefined,
    hasLocalMountHint: undefined,
    selection: 'explicit-mount-override',
  },
  {
    hasExplicitMountOverride: false,
    hasAccountDefaultDevice: true,
    hasRegisteredStorageDevice: undefined,
    hasLocalMountHint: undefined,
    selection: 'configured-storage-device',
  },
  {
    hasExplicitMountOverride: false,
    hasAccountDefaultDevice: false,
    hasRegisteredStorageDevice: true,
    hasLocalMountHint: undefined,
    selection: 'first-registered-storage-device',
  },
  {
    hasExplicitMountOverride: false,
    hasAccountDefaultDevice: false,
    hasRegisteredStorageDevice: false,
    hasLocalMountHint: true,
    selection: 'local-mount-hint',
  },
  {
    hasExplicitMountOverride: undefined,
    hasAccountDefaultDevice: undefined,
    hasRegisteredStorageDevice: undefined,
    hasLocalMountHint: undefined,
    selection: 'unconfigured',
  },
]);

export const FILE_HUB_STORAGE_SELECTION_CHIP: CompositeChip<
  readonly FileHubStorageSelectionRow[],
  FileHubStorageSelectionInput,
  FileHubStorageSelectionKind
> = bindTypedChips('shared.file_hub.storage_selection', 'storage_facts', 'storage_selection', [
  chip(
    'normalize_storage_facts',
    'storage_facts',
    'normalized_storage_facts',
    'Pure',
    (_table: readonly FileHubStorageSelectionRow[], facts: FileHubStorageSelectionInput): FileHubStorageSelectionInput =>
      Object.freeze({
        hasExplicitMountOverride: Boolean(facts.hasExplicitMountOverride),
        hasAccountDefaultDevice: Boolean(facts.hasAccountDefaultDevice),
        hasRegisteredStorageDevice: Boolean(facts.hasRegisteredStorageDevice),
        hasLocalMountHint: Boolean(facts.hasLocalMountHint),
      }),
  ),
  chip(
    'decide_storage_selection',
    'normalized_storage_facts',
    'storage_selection',
    'Pure',
    (table: readonly FileHubStorageSelectionRow[], facts: FileHubStorageSelectionInput): FileHubStorageSelectionKind =>
      decideRow(
        table,
        (row) =>
          (row.hasExplicitMountOverride === undefined || row.hasExplicitMountOverride === facts.hasExplicitMountOverride) &&
          (row.hasAccountDefaultDevice === undefined || row.hasAccountDefaultDevice === facts.hasAccountDefaultDevice) &&
          (row.hasRegisteredStorageDevice === undefined || row.hasRegisteredStorageDevice === facts.hasRegisteredStorageDevice) &&
          (row.hasLocalMountHint === undefined || row.hasLocalMountHint === facts.hasLocalMountHint),
        'ordered',
      ).selection,
  ),
]);

function normalizeShareSegment(shareDirName?: string | null): string {
  const cleaned = (shareDirName ?? '').trim().replace(/^[/\\]+|[/\\]+$/g, '');
  if (!cleaned || cleaned === '.' || cleaned === '..' || cleaned.includes('/') || cleaned.includes('\\')) {
    return FILE_HUB_SHARE_DIR_NAME;
  }
  return cleaned;
}

function normalizeStorageKind(kind: unknown): FileHubStorageKind {
  return kind === 'nas' || kind === 'server' || kind === 'custom' ? kind : 'nas';
}

function trimOptionalText(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

export function createDefaultAccountFileHubConfig(
  nowIso = new Date().toISOString(),
): AccountFileHubConfig {
  return {
    schemaVersion: FILE_HUB_CONFIG_SCHEMA_VERSION,
    shareDirName: FILE_HUB_SHARE_DIR_NAME,
    registeredStorageDevices: [],
    updatedAt: nowIso,
  };
}

function normalizeStorageDeviceOption(
  raw: unknown,
  fallbackSource: 'daemon-registered' | 'account-configured' = 'account-configured',
): FileHubStorageDeviceOption | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const deviceId = trimOptionalText(obj.deviceId);
  const defaultRootPath = trimOptionalText(obj.defaultRootPath);
  if (!deviceId || !defaultRootPath) return null;
  const displayName = trimOptionalText(obj.displayName) ?? deviceId;
  const daemonHostId = trimOptionalText(obj.daemonHostId);
  const localMountPath = trimOptionalText(obj.localMountPath);
  const source =
    obj.source === 'daemon-registered' || obj.source === 'account-configured'
      ? obj.source
      : fallbackSource;
  return {
    deviceId,
    ...(daemonHostId ? { daemonHostId } : {}),
    displayName,
    storageKind: normalizeStorageKind(obj.storageKind),
    defaultRootPath,
    shareDirName: normalizeShareSegment(trimOptionalText(obj.shareDirName)),
    ...(localMountPath ? { localMountPath } : {}),
    ...(typeof obj.connected === 'boolean' ? { connected: obj.connected } : {}),
    source,
  };
}

export function parseAccountFileHubConfig(input: unknown): AccountFileHubConfig {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('AccountFileHubConfig must be an object');
  }
  const obj = input as Record<string, unknown>;
  if (obj.schemaVersion !== undefined && obj.schemaVersion !== FILE_HUB_CONFIG_SCHEMA_VERSION) {
    throw new Error(`Unsupported FileHubConfig schemaVersion: ${String(obj.schemaVersion)}`);
  }
  const defaultStorageDeviceId = trimOptionalText(obj.defaultStorageDeviceId);
  const defaultStorageRoot = trimOptionalText(obj.defaultStorageRoot);
  const localMountRoot = trimOptionalText(obj.localMountRoot);
  const shareDirName = normalizeShareSegment(trimOptionalText(obj.shareDirName));
  const rawDevices = Array.isArray(obj.registeredStorageDevices) ? obj.registeredStorageDevices : [];
  const deduped = new Map<string, FileHubStorageDeviceOption>();
  for (const item of rawDevices) {
    const normalized = normalizeStorageDeviceOption(item, 'account-configured');
    if (normalized) {
      deduped.set(normalized.deviceId, normalized);
    }
  }
  const updatedAt = trimOptionalText(obj.updatedAt) ?? new Date().toISOString();
  return {
    schemaVersion: FILE_HUB_CONFIG_SCHEMA_VERSION,
    ...(defaultStorageDeviceId ? { defaultStorageDeviceId } : {}),
    ...(defaultStorageRoot ? { defaultStorageRoot } : {}),
    shareDirName,
    ...(localMountRoot ? { localMountRoot } : {}),
    registeredStorageDevices: [...deduped.values()],
    updatedAt,
  };
}

export function extractStorageDeviceFromRelayDevice(
  device: RelayDirectoryDevice,
): FileHubStorageDeviceOption | null {
  const apps = device.daemon?.apps ?? [];
  const storageApp = apps.find(
    (app) =>
      app.appId === FILE_HUB_STORAGE_APP_ID ||
      (Array.isArray(app.capabilities) && app.capabilities.includes(FILE_HUB_STORAGE_CAPABILITY)),
  );
  if (!storageApp) return null;
  const meta = (storageApp.metadata && typeof storageApp.metadata === 'object' ? storageApp.metadata : {}) as Record<string, unknown>;
  const defaultRootPath =
    trimOptionalText(meta.defaultStorageRoot) ??
    trimOptionalText(meta.defaultRootPath) ??
    trimOptionalText(meta.rootPath);
  if (!defaultRootPath) return null;
  const label = trimOptionalText(meta.label);
  const mountHint = trimOptionalText(meta.mountHint) ?? trimOptionalText(meta.localMountPath);
  return {
    deviceId: device.deviceId,
    ...(device.daemon?.hostId ? { daemonHostId: device.daemon.hostId } : {}),
    displayName: label ?? (device.deviceName?.trim() || device.deviceId),
    storageKind: normalizeStorageKind(meta.storageKind),
    defaultRootPath,
    shareDirName: normalizeShareSegment(trimOptionalText(meta.shareSubdir) ?? trimOptionalText(meta.shareDirName)),
    ...(mountHint ? { localMountPath: mountHint } : {}),
    connected: Boolean(device.daemon?.presence.connected),
    source: 'daemon-registered',
  };
}

export function mergeFileHubStorageDeviceOptions(
  directoryDevices: readonly RelayDirectoryDevice[],
  config?: AccountFileHubConfig | null,
): FileHubStorageDeviceOption[] {
  const merged = new Map<string, FileHubStorageDeviceOption>();
  const directoryById = new Map<string, RelayDirectoryDevice>(
    directoryDevices.map((device) => [device.deviceId, device]),
  );

  for (const device of directoryDevices) {
    const extracted = extractStorageDeviceFromRelayDevice(device);
    if (extracted) {
      merged.set(extracted.deviceId, extracted);
    }
  }

  for (const configured of config?.registeredStorageDevices ?? []) {
    const liveDevice = directoryById.get(configured.deviceId);
    const liveExtracted = merged.get(configured.deviceId);
    merged.set(configured.deviceId, {
      ...(liveExtracted ?? {}),
      ...configured,
      daemonHostId: configured.daemonHostId ?? liveDevice?.daemon?.hostId ?? liveExtracted?.daemonHostId,
      connected: liveDevice ? Boolean(liveDevice.daemon?.presence.connected) : configured.connected,
      shareDirName: normalizeShareSegment(configured.shareDirName || liveExtracted?.shareDirName),
      source: liveExtracted ? 'daemon-registered' : configured.source,
    });
  }

  return [...merged.values()];
}

export function resolveFileHubShareDir(storageRoot: string, shareDirName?: string | null): string {
  const trimmedRoot = storageRoot.trim().replace(/[/\\]+$/, '');
  const shareSegment = normalizeShareSegment(shareDirName);
  if (!trimmedRoot) return shareSegment;
  return `${trimmedRoot}/${shareSegment}`;
}

export function buildFileHubShareRelPath(
  fileName: string,
  existingItems: readonly FileHubItem[],
  itemId: string,
  shareDirName?: string | null,
): string {
  const shareSegment = normalizeShareSegment(shareDirName);
  const rawBase = fileName.trim().split(/[/\\]/).pop() ?? 'file';
  const safeBase = rawBase === '.' || rawBase === '..' || !rawBase ? `file-${itemId.slice(-6)}` : rawBase;
  const candidate = `${shareSegment}/${safeBase}`;
  const conflict = existingItems.some((item) => item.hubRelPath === candidate);
  if (!conflict) {
    return candidate;
  }
  const dotIdx = safeBase.lastIndexOf('.');
  const suffix = itemId.replace(/[^a-zA-Z0-9]/g, '').slice(-6) || 'dup';
  if (dotIdx > 0) {
    const stem = safeBase.slice(0, dotIdx);
    const ext = safeBase.slice(dotIdx);
    return `${shareSegment}/${stem}-${suffix}${ext}`;
  }
  return `${shareSegment}/${safeBase}-${suffix}`;
}

export interface FileHubDirectoryEntry {
  readonly name: string;
  readonly isDir?: boolean;
  readonly size?: number;
  readonly mtimeMs?: number;
}

export function mergeFileHubManifestWithShareEntries(
  manifestItems: readonly FileHubItem[],
  entries: readonly FileHubDirectoryEntry[],
  options: {
    readonly shareDirName?: string | null;
    readonly storageDeviceId?: string;
    readonly storageRoot?: string;
    readonly nowMs?: number;
  } = {},
): FileHubItem[] {
  const shareSegment = normalizeShareSegment(options.shareDirName);
  const nowMs = options.nowMs ?? Date.now();
  const byRelPath = new Set<string>();
  const merged: FileHubItem[] = [...manifestItems];
  for (const item of manifestItems) {
    if (item.hubRelPath) {
      byRelPath.add(item.hubRelPath);
    }
  }
  for (const entry of entries) {
    if (entry.isDir) continue;
    const rawName = entry.name?.trim().split(/[/\\]/).pop() ?? '';
    if (!rawName || rawName === '.' || rawName === '..' || rawName === FILE_HUB_MANIFEST_NAME) {
      continue;
    }
    const relPath = `${shareSegment}/${rawName}`;
    if (byRelPath.has(relPath)) continue;
    byRelPath.add(relPath);
    const mtimeMs = typeof entry.mtimeMs === 'number' && Number.isFinite(entry.mtimeMs) && entry.mtimeMs > 0
      ? entry.mtimeMs
      : nowMs;
    merged.push({
      itemId: `share:${rawName}`,
      fileName: rawName,
      bytes: typeof entry.size === 'number' && Number.isFinite(entry.size) && entry.size >= 0 ? entry.size : 0,
      sha256: '',
      sourceDevice: options.storageDeviceId?.trim() || '共享目录',
      targetDevices: ['*'],
      route: 't2s-shared-hub',
      storageKind: 't2s-hub',
      ...(options.storageDeviceId ? { storageDeviceId: options.storageDeviceId } : {}),
      ...(options.storageRoot ? { storageRoot: options.storageRoot } : {}),
      hubRelPath: relPath,
      createdAt: new Date(mtimeMs).toISOString(),
    });
  }
  return merged.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
}
