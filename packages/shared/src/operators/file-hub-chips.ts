import { bindTypedChips, chip, type CompositeChip } from '../fsm/chips.js';
import { decideRow } from '../fsm/table-engine.js';

export const FILE_HUB_T2S_DIR_NAME = 'zterm-hub';
export const FILE_HUB_T2S_PHYSICAL_ROOT = '/tmp/zfsv3/nvme11/18675515367a/data/zterm-hub';
export const FILE_HUB_MANIFEST_NAME = 'hub-manifest.json';
export const DEFAULT_FILE_HUB_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export type FileHubRoutePreference = 'auto' | 'direct' | 't2s';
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
  // Explicit user override: force T2S shared hub when available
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
  't2s-shared-hub': 'T2S 共享中转',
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
