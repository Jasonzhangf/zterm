import { MAC_SETTINGS_FILE_HUB_VIEW_TABLE, MAC_SETTINGS_SYNC_STATUS_TABLE, MAC_SETTINGS_PROFILE_SYNC_VIEW_TABLE } from './mac-settings-menu-chips.tables.generated';
// @policy-table

import type { SyncedLayoutSyncStatus } from '@zterm/shared/workspace/synced-layout';

import { networkWasmChip } from '@zterm/shared';
import { decideWorkspaceExact } from '@zterm/shared/workspace/workspace-policy-wasm';

// ---------------------------------------------------------------------------
// 1. File Hub Storage View Mode & Action Guard Policy
// ---------------------------------------------------------------------------

export type MacSettingsFileHubStorageMode = 'empty' | 'single-default' | 'multi-select';

export interface MacSettingsFileHubViewRow {
  readonly storageCountBucket: 'zero' | 'one' | 'multi';
  readonly hasRegisterableHosts: boolean;
  readonly registerOpen: boolean | undefined;
  readonly mode: MacSettingsFileHubStorageMode;
  readonly showRegisterToggle: boolean;
  readonly showRegisterForm: boolean;
  readonly registerToggleLabel: string;
}


export interface MacSettingsFileHubViewInput {
  readonly storageDeviceCount: number;
  readonly registerableHostCount: number;
  readonly registerOpen: boolean;
}

export interface MacSettingsFileHubViewProjection {
  readonly mode: MacSettingsFileHubStorageMode;
  readonly showRegisterToggle: boolean;
  readonly showRegisterForm: boolean;
  readonly registerToggleLabel: string;
}

interface ClassifiedMacSettingsFileHubFacts {
  readonly storageCountBucket: 'zero' | 'one' | 'multi';
  readonly hasRegisterableHosts: boolean;
  readonly registerOpen: boolean;
}

export const MAC_SETTINGS_FILE_HUB_VIEW_CHIPS = networkWasmChip<readonly MacSettingsFileHubViewRow[], MacSettingsFileHubViewInput, MacSettingsFileHubViewProjection>('mac_mac_settings_menu_file_hub_view');;

// ---------------------------------------------------------------------------
// 2. Profile & Cloud Sync View Policy
// ---------------------------------------------------------------------------

export interface MacSettingsSyncStatusLabelRow {
  readonly status: SyncedLayoutSyncStatus;
  readonly label: string;
}


export type MacSettingsCloudListState = 'signed-out' | 'empty' | 'populated';

export interface MacSettingsCloudViewRow {
  readonly signedIn: boolean;
  readonly hasCloudLayouts: boolean | undefined;
  readonly listState: MacSettingsCloudListState;
  readonly accountButtonClass: 'mac-secondary-button' | 'mac-primary-button';
  readonly accountButtonLabel: string;
  readonly emptyMessage: string;
}


export interface MacSettingsProfileSyncViewInput {
  readonly relayUsername: string | null;
  readonly cloudLayoutCount: number;
}

export interface MacSettingsProfileSyncViewProjection {
  readonly signedIn: boolean;
  readonly accountSubtitle: string;
  readonly accountButtonClass: 'mac-secondary-button' | 'mac-primary-button';
  readonly accountButtonLabel: string;
  readonly cloudListState: MacSettingsCloudListState;
  readonly cloudEmptyMessage: string;
}

interface ClassifiedMacSettingsProfileSyncFacts {
  readonly signedIn: boolean;
  readonly hasCloudLayouts: boolean;
  readonly relayUsername: string | null;
}

export const MAC_SETTINGS_PROFILE_SYNC_VIEW_CHIPS = networkWasmChip<readonly MacSettingsCloudViewRow[], MacSettingsProfileSyncViewInput, MacSettingsProfileSyncViewProjection>('mac_mac_settings_menu_profile_sync_view');;

// ---------------------------------------------------------------------------
// 3. Static option lists & lookup helpers for MacSettingsMenu
// ---------------------------------------------------------------------------

export const MAC_SETTINGS_THEME_OPTIONS = Object.freeze([
  ['system', '跟随系统'],
  ['black', '深色'],
  ['light', '浅色'],
] as const);

export const MAC_SETTINGS_RESTORE_MODE_OPTIONS = Object.freeze([
  ['prompt', '弹窗确认'],
  ['auto', '自动恢复'],
  ['manual', '仅恢复布局'],
] as const);

export function resolveSyncStatusLabel(status: SyncedLayoutSyncStatus): string {
  return decideWorkspaceExact(MAC_SETTINGS_SYNC_STATUS_TABLE, { status }).label;
}

export { MAC_SETTINGS_FILE_HUB_VIEW_TABLE, MAC_SETTINGS_SYNC_STATUS_TABLE, MAC_SETTINGS_PROFILE_SYNC_VIEW_TABLE };
