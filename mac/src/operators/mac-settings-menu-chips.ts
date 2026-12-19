import {
  bindTypedChips,
  chip,
  l0TableDecide,
  type CompositeChip,
} from '@zterm/shared';
import type { SyncedLayoutSyncStatus } from '@zterm/shared/workspace/synced-layout';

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

// @table:decisions module=mac_settings_menu_chips object=MacSettingsFileHubViewPolicy
export const MAC_SETTINGS_FILE_HUB_VIEW_TABLE: readonly MacSettingsFileHubViewRow[] = Object.freeze([
  { storageCountBucket: 'zero', hasRegisterableHosts: false, registerOpen: undefined, mode: 'empty', showRegisterToggle: false, showRegisterForm: false, registerToggleLabel: '+ 标注存储设备' },
  { storageCountBucket: 'zero', hasRegisterableHosts: true, registerOpen: false, mode: 'empty', showRegisterToggle: true, showRegisterForm: false, registerToggleLabel: '+ 标注存储设备' },
  { storageCountBucket: 'zero', hasRegisterableHosts: true, registerOpen: true, mode: 'empty', showRegisterToggle: true, showRegisterForm: true, registerToggleLabel: '收起标注' },
  { storageCountBucket: 'one', hasRegisterableHosts: false, registerOpen: undefined, mode: 'single-default', showRegisterToggle: false, showRegisterForm: false, registerToggleLabel: '+ 标注存储设备' },
  { storageCountBucket: 'one', hasRegisterableHosts: true, registerOpen: false, mode: 'single-default', showRegisterToggle: true, showRegisterForm: false, registerToggleLabel: '+ 标注存储设备' },
  { storageCountBucket: 'one', hasRegisterableHosts: true, registerOpen: true, mode: 'single-default', showRegisterToggle: true, showRegisterForm: true, registerToggleLabel: '收起标注' },
  { storageCountBucket: 'multi', hasRegisterableHosts: false, registerOpen: undefined, mode: 'multi-select', showRegisterToggle: false, showRegisterForm: false, registerToggleLabel: '+ 标注存储设备' },
  { storageCountBucket: 'multi', hasRegisterableHosts: true, registerOpen: false, mode: 'multi-select', showRegisterToggle: true, showRegisterForm: false, registerToggleLabel: '+ 标注存储设备' },
  { storageCountBucket: 'multi', hasRegisterableHosts: true, registerOpen: true, mode: 'multi-select', showRegisterToggle: true, showRegisterForm: true, registerToggleLabel: '收起标注' },
]);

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

export const MAC_SETTINGS_FILE_HUB_VIEW_CHIPS: CompositeChip<
  readonly MacSettingsFileHubViewRow[],
  MacSettingsFileHubViewInput,
  MacSettingsFileHubViewProjection
> = bindTypedChips(
  'mac_settings_menu.file_hub_view.chips',
  'settings_file_hub_view_input',
  'settings_file_hub_view_projection',
  [
    chip<readonly MacSettingsFileHubViewRow[], MacSettingsFileHubViewInput, ClassifiedMacSettingsFileHubFacts>(
      'classify_settings_file_hub_facts',
      'settings_file_hub_view_input',
      'classified_settings_file_hub_facts',
      'Pure',
      (_table, input) => ({
        storageCountBucket: input.storageDeviceCount === 0 ? 'zero' : input.storageDeviceCount === 1 ? 'one' : 'multi',
        hasRegisterableHosts: input.registerableHostCount > 0,
        registerOpen: input.registerOpen,
      }),
    ),
    chip<readonly MacSettingsFileHubViewRow[], ClassifiedMacSettingsFileHubFacts, MacSettingsFileHubViewProjection>(
      'project_settings_file_hub_view',
      'classified_settings_file_hub_facts',
      'settings_file_hub_view_projection',
      'Pure',
      (table, facts) => {
        const row = l0TableDecide(table, {
          storageCountBucket: facts.storageCountBucket,
          hasRegisterableHosts: facts.hasRegisterableHosts,
          registerOpen: facts.registerOpen,
        });
        return {
          mode: row.mode,
          showRegisterToggle: row.showRegisterToggle,
          showRegisterForm: row.showRegisterForm,
          registerToggleLabel: row.registerToggleLabel,
        };
      },
    ),
  ],
);

// ---------------------------------------------------------------------------
// 2. Profile & Cloud Sync View Policy
// ---------------------------------------------------------------------------

export interface MacSettingsSyncStatusLabelRow {
  readonly status: SyncedLayoutSyncStatus;
  readonly label: string;
}

// @table:decisions module=mac_settings_menu_chips object=MacSettingsSyncStatusLabels
export const MAC_SETTINGS_SYNC_STATUS_TABLE: readonly MacSettingsSyncStatusLabelRow[] = Object.freeze([
  { status: 'local-only', label: '仅本地' },
  { status: 'synced', label: '已同步' },
  { status: 'ahead-local', label: '本地较新' },
  { status: 'behind-cloud', label: '云端较新' },
  { status: 'diverged', label: '冲突' },
  { status: 'cloud-deleted', label: '云端已删' },
]);

export type MacSettingsCloudListState = 'signed-out' | 'empty' | 'populated';

export interface MacSettingsCloudViewRow {
  readonly signedIn: boolean;
  readonly hasCloudLayouts: boolean | undefined;
  readonly listState: MacSettingsCloudListState;
  readonly accountButtonClass: 'mac-secondary-button' | 'mac-primary-button';
  readonly accountButtonLabel: string;
  readonly emptyMessage: string;
}

// @table:decisions module=mac_settings_menu_chips object=MacSettingsProfileSyncPolicy
export const MAC_SETTINGS_PROFILE_SYNC_VIEW_TABLE: readonly MacSettingsCloudViewRow[] = Object.freeze([
  {
    signedIn: false,
    hasCloudLayouts: undefined,
    listState: 'signed-out',
    accountButtonClass: 'mac-primary-button',
    accountButtonLabel: '登录账号',
    emptyMessage: '登录 ZTerm 账号后可上传/下载云端布局。',
  },
  {
    signedIn: true,
    hasCloudLayouts: false,
    listState: 'empty',
    accountButtonClass: 'mac-secondary-button',
    accountButtonLabel: '管理账号',
    emptyMessage: '云端暂无同步布局',
  },
  {
    signedIn: true,
    hasCloudLayouts: true,
    listState: 'populated',
    accountButtonClass: 'mac-secondary-button',
    accountButtonLabel: '管理账号',
    emptyMessage: '',
  },
]);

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

export const MAC_SETTINGS_PROFILE_SYNC_VIEW_CHIPS: CompositeChip<
  readonly MacSettingsCloudViewRow[],
  MacSettingsProfileSyncViewInput,
  MacSettingsProfileSyncViewProjection
> = bindTypedChips(
  'mac_settings_menu.profile_sync_view.chips',
  'settings_profile_sync_input',
  'settings_profile_sync_projection',
  [
    chip<readonly MacSettingsCloudViewRow[], MacSettingsProfileSyncViewInput, ClassifiedMacSettingsProfileSyncFacts>(
      'classify_settings_profile_sync_facts',
      'settings_profile_sync_input',
      'classified_settings_profile_sync_facts',
      'Pure',
      (_table, input) => ({
        signedIn: Boolean(input.relayUsername),
        hasCloudLayouts: input.cloudLayoutCount > 0,
        relayUsername: input.relayUsername,
      }),
    ),
    chip<readonly MacSettingsCloudViewRow[], ClassifiedMacSettingsProfileSyncFacts, MacSettingsProfileSyncViewProjection>(
      'project_settings_profile_sync_view',
      'classified_settings_profile_sync_facts',
      'settings_profile_sync_projection',
      'Pure',
      (table, facts) => {
        const row = l0TableDecide(table, {
          signedIn: facts.signedIn,
          hasCloudLayouts: facts.hasCloudLayouts,
        });
        return {
          signedIn: facts.signedIn,
          accountSubtitle: facts.relayUsername
            ? `已登录：${facts.relayUsername}`
            : '未登录，登录后自动同步全部设备',
          accountButtonClass: row.accountButtonClass,
          accountButtonLabel: row.accountButtonLabel,
          cloudListState: row.listState,
          cloudEmptyMessage: row.emptyMessage,
        };
      },
    ),
  ],
);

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
  return l0TableDecide(MAC_SETTINGS_SYNC_STATUS_TABLE, { status }).label;
}
