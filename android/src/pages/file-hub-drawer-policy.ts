import { FILE_HUB_T2S_PHYSICAL_ROOT } from '@zterm/shared';
import { decideWorkspaceExact } from '@zterm/shared/workspace/workspace-policy-wasm';

export type FileHubRootSourceKind =
  | 'storage-option-root'
  | 'host-profile-root'
  | 'config-default-root'
  | 't2s-default-root'
  | 'fallback-home-root';

export interface FileHubRootSourceRow {
  readonly hasStorageOptionRoot: boolean;
  readonly hasHostProfileRoot: boolean | undefined;
  readonly hasMatchingConfigRoot: boolean | undefined;
  readonly isT2s: boolean | undefined;
  readonly source: FileHubRootSourceKind;
}

// @table:objects module=file_hub_drawer_policy
export const FILE_HUB_DRAWER_POLICY_OBJECTS = Object.freeze([
  { object: 'FileHubRootSourcePolicy', idField: 'source', authorityStore: 'file-hub-drawer-policy', derivedViews: 'activeHubRoot', owner: 'file_hub_drawer_policy', stateful: false },
  { object: 'FileHubSourceDevicePolicy', idField: 'label', authorityStore: 'file-hub-drawer-policy', derivedViews: 'sourceDeviceLabel', owner: 'file_hub_drawer_policy', stateful: false },
  { object: 'FileHubPreferredHostPolicy', idField: 'source', authorityStore: 'file-hub-drawer-policy', derivedViews: 'preferredConfiguredHost', owner: 'file_hub_drawer_policy', stateful: false },
]);

// @table:decisions module=file_hub_drawer_policy object=FileHubRootSourcePolicy
export const FILE_HUB_ROOT_SOURCE_TABLE: readonly FileHubRootSourceRow[] = Object.freeze([
  { hasStorageOptionRoot: true, hasHostProfileRoot: undefined, hasMatchingConfigRoot: undefined, isT2s: undefined, source: 'storage-option-root' },
  { hasStorageOptionRoot: false, hasHostProfileRoot: true, hasMatchingConfigRoot: undefined, isT2s: undefined, source: 'host-profile-root' },
  { hasStorageOptionRoot: false, hasHostProfileRoot: false, hasMatchingConfigRoot: true, isT2s: undefined, source: 'config-default-root' },
  { hasStorageOptionRoot: false, hasHostProfileRoot: false, hasMatchingConfigRoot: false, isT2s: true, source: 't2s-default-root' },
  { hasStorageOptionRoot: false, hasHostProfileRoot: false, hasMatchingConfigRoot: false, isT2s: false, source: 'fallback-home-root' },
]);

export interface FileHubRootResolutionInput {
  readonly storageOptionRoot?: string | null;
  readonly hostProfileRoot?: string | null;
  readonly matchingConfigRoot?: string | null;
  readonly isT2s: boolean;
}

function trimTrailingSlashes(path: string): string {
  return path.trim().replace(/\/+$/, '');
}

export function decideFileHubRootPath(input: FileHubRootResolutionInput): string {
  const storageOptionRoot = input.storageOptionRoot?.trim() || '';
  const hostProfileRoot = input.hostProfileRoot?.trim() || '';
  const matchingConfigRoot = input.matchingConfigRoot?.trim() || '';
  const row = decideWorkspaceExact(FILE_HUB_ROOT_SOURCE_TABLE, {
    hasStorageOptionRoot: storageOptionRoot.length > 0,
    hasHostProfileRoot: hostProfileRoot.length > 0,
    hasMatchingConfigRoot: matchingConfigRoot.length > 0,
    isT2s: input.isT2s,
  });
  switch (row.source) {
    case 'storage-option-root':
      return trimTrailingSlashes(storageOptionRoot);
    case 'host-profile-root':
      return trimTrailingSlashes(hostProfileRoot);
    case 'config-default-root':
      return trimTrailingSlashes(matchingConfigRoot);
    case 't2s-default-root':
      return FILE_HUB_T2S_PHYSICAL_ROOT;
    case 'fallback-home-root':
      return '~/zterm-hub';
  }
}

export type FileHubSourceDeviceLabel = 'HarmonyOS' | 'Android' | 'Web';

export interface FileHubSourceDeviceRow {
  readonly hasHarmonyBridge: boolean;
  readonly hasHarmonyUserAgent: boolean | undefined;
  readonly androidShareSupported: boolean | undefined;
  readonly label: FileHubSourceDeviceLabel;
}

// @table:decisions module=file_hub_drawer_policy object=FileHubSourceDevicePolicy
export const FILE_HUB_SOURCE_DEVICE_TABLE: readonly FileHubSourceDeviceRow[] = Object.freeze([
  { hasHarmonyBridge: true, hasHarmonyUserAgent: undefined, androidShareSupported: undefined, label: 'HarmonyOS' },
  { hasHarmonyBridge: false, hasHarmonyUserAgent: true, androidShareSupported: undefined, label: 'HarmonyOS' },
  { hasHarmonyBridge: false, hasHarmonyUserAgent: false, androidShareSupported: true, label: 'Android' },
  { hasHarmonyBridge: false, hasHarmonyUserAgent: false, androidShareSupported: false, label: 'Web' },
]);

export function decideFileHubSourceDeviceLabel(facts: {
  readonly hasHarmonyBridge: boolean;
  readonly hasHarmonyUserAgent: boolean;
  readonly androidShareSupported: boolean;
}): FileHubSourceDeviceLabel {
  return decideWorkspaceExact(FILE_HUB_SOURCE_DEVICE_TABLE, facts).label;
}

export type FileHubPreferredHostSource =
  | 'configured-option'
  | 'first-option'
  | 'storage-flagged'
  | 't2s'
  | 'first-host'
  | 'none';

export interface FileHubPreferredHostRow {
  readonly hasConfiguredMatch: boolean;
  readonly hasOptionMatch: boolean | undefined;
  readonly hasStorageFlagged: boolean | undefined;
  readonly hasT2s: boolean | undefined;
  readonly hasAnyHost: boolean | undefined;
  readonly source: FileHubPreferredHostSource;
}

// @table:decisions module=file_hub_drawer_policy object=FileHubPreferredHostPolicy
export const FILE_HUB_PREFERRED_HOST_TABLE: readonly FileHubPreferredHostRow[] = Object.freeze([
  { hasConfiguredMatch: true, hasOptionMatch: undefined, hasStorageFlagged: undefined, hasT2s: undefined, hasAnyHost: undefined, source: 'configured-option' },
  { hasConfiguredMatch: false, hasOptionMatch: true, hasStorageFlagged: undefined, hasT2s: undefined, hasAnyHost: undefined, source: 'first-option' },
  { hasConfiguredMatch: false, hasOptionMatch: false, hasStorageFlagged: true, hasT2s: undefined, hasAnyHost: undefined, source: 'storage-flagged' },
  { hasConfiguredMatch: false, hasOptionMatch: false, hasStorageFlagged: false, hasT2s: true, hasAnyHost: undefined, source: 't2s' },
  { hasConfiguredMatch: false, hasOptionMatch: false, hasStorageFlagged: false, hasT2s: false, hasAnyHost: true, source: 'first-host' },
  { hasConfiguredMatch: false, hasOptionMatch: false, hasStorageFlagged: false, hasT2s: false, hasAnyHost: false, source: 'none' },
]);

export function decideFileHubPreferredHost<T>(candidates: {
  readonly configuredMatch: T | null;
  readonly optionMatch: T | null;
  readonly storageFlagged: T | null;
  readonly t2s: T | null;
  readonly firstHost: T | null;
}): T | null {
  const row = decideWorkspaceExact(FILE_HUB_PREFERRED_HOST_TABLE, {
    hasConfiguredMatch: candidates.configuredMatch !== null,
    hasOptionMatch: candidates.optionMatch !== null,
    hasStorageFlagged: candidates.storageFlagged !== null,
    hasT2s: candidates.t2s !== null,
    hasAnyHost: candidates.firstHost !== null,
  });
  switch (row.source) {
    case 'configured-option':
      return candidates.configuredMatch;
    case 'first-option':
      return candidates.optionMatch;
    case 'storage-flagged':
      return candidates.storageFlagged;
    case 't2s':
      return candidates.t2s;
    case 'first-host':
      return candidates.firstHost;
    case 'none':
      return null;
  }
}
