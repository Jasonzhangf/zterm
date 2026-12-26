import { FILE_HUB_DRAWER_POLICY_OBJECTS, FILE_HUB_ROOT_SOURCE_TABLE, FILE_HUB_SOURCE_DEVICE_TABLE, FILE_HUB_PREFERRED_HOST_TABLE } from './file-hub-drawer-policy.tables.generated';
// @policy-table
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
  const rootBySource: Record<typeof row.source, string> = {
    'storage-option-root': trimTrailingSlashes(storageOptionRoot),
    'host-profile-root': trimTrailingSlashes(hostProfileRoot),
    'config-default-root': trimTrailingSlashes(matchingConfigRoot),
    't2s-default-root': FILE_HUB_T2S_PHYSICAL_ROOT,
    'fallback-home-root': '~/zterm-hub',
  };
  return rootBySource[row.source];
}

export type FileHubSourceDeviceLabel = 'HarmonyOS' | 'Android' | 'Web';

export interface FileHubSourceDeviceRow {
  readonly hasHarmonyBridge: boolean;
  readonly hasHarmonyUserAgent: boolean | undefined;
  readonly androidShareSupported: boolean | undefined;
  readonly label: FileHubSourceDeviceLabel;
}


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
  const preferredBySource: Record<typeof row.source, T | null> = {
    'configured-option': candidates.configuredMatch,
    'first-option': candidates.optionMatch,
    'storage-flagged': candidates.storageFlagged,
    't2s': candidates.t2s,
    'first-host': candidates.firstHost,
    'none': null,
  };
  return preferredBySource[row.source];
}

export { FILE_HUB_DRAWER_POLICY_OBJECTS, FILE_HUB_ROOT_SOURCE_TABLE, FILE_HUB_SOURCE_DEVICE_TABLE, FILE_HUB_PREFERRED_HOST_TABLE };
