import { describe, expect, it } from 'vitest';
import {
  MAC_SETTINGS_FILE_HUB_VIEW_CHIPS,
  MAC_SETTINGS_FILE_HUB_VIEW_TABLE,
  MAC_SETTINGS_PROFILE_SYNC_VIEW_CHIPS,
  MAC_SETTINGS_PROFILE_SYNC_VIEW_TABLE,
  MAC_SETTINGS_SYNC_STATUS_TABLE,
  resolveSyncStatusLabel,
} from './mac-settings-menu-chips';

describe('mac-settings-menu-chips decision tables & Pure chip circuits', () => {
  it('freezes all @table:decisions tables and exposes 2-stage Pure circuits', () => {
    for (const table of [
      MAC_SETTINGS_FILE_HUB_VIEW_TABLE,
      MAC_SETTINGS_SYNC_STATUS_TABLE,
      MAC_SETTINGS_PROFILE_SYNC_VIEW_TABLE,
    ]) {
      expect(Object.isFrozen(table)).toBe(true);
    }

    for (const circuit of [
      MAC_SETTINGS_FILE_HUB_VIEW_CHIPS,
      MAC_SETTINGS_PROFILE_SYNC_VIEW_CHIPS,
    ]) {
      const inspected = circuit.inspect();
      expect(inspected.execution).toHaveLength(2);
      expect(inspected.execution.every((stage) => stage.effect === 'Pure')).toBe(true);
    }
  });

  it('projects File Hub storage view mode and register form visibility exhaustively', () => {
    expect(
      MAC_SETTINGS_FILE_HUB_VIEW_CHIPS.run(MAC_SETTINGS_FILE_HUB_VIEW_TABLE, {
        storageDeviceCount: 0,
        registerableHostCount: 0,
        registerOpen: true,
      }),
    ).toEqual({
      mode: 'empty',
      showRegisterToggle: false,
      showRegisterForm: false,
      registerToggleLabel: '+ 标注存储设备',
    });

    expect(
      MAC_SETTINGS_FILE_HUB_VIEW_CHIPS.run(MAC_SETTINGS_FILE_HUB_VIEW_TABLE, {
        storageDeviceCount: 1,
        registerableHostCount: 2,
        registerOpen: false,
      }),
    ).toEqual({
      mode: 'single-default',
      showRegisterToggle: true,
      showRegisterForm: false,
      registerToggleLabel: '+ 标注存储设备',
    });

    expect(
      MAC_SETTINGS_FILE_HUB_VIEW_CHIPS.run(MAC_SETTINGS_FILE_HUB_VIEW_TABLE, {
        storageDeviceCount: 3,
        registerableHostCount: 1,
        registerOpen: true,
      }),
    ).toEqual({
      mode: 'multi-select',
      showRegisterToggle: true,
      showRegisterForm: true,
      registerToggleLabel: '收起标注',
    });
  });

  it('projects account CTA, cloud layout list state, and all sync status labels', () => {
    expect(
      MAC_SETTINGS_PROFILE_SYNC_VIEW_CHIPS.run(MAC_SETTINGS_PROFILE_SYNC_VIEW_TABLE, {
        relayUsername: null,
        cloudLayoutCount: 2,
      }),
    ).toEqual({
      signedIn: false,
      accountSubtitle: '未登录，登录后自动同步全部设备',
      accountButtonClass: 'mac-primary-button',
      accountButtonLabel: '登录账号',
      cloudListState: 'signed-out',
      cloudEmptyMessage: '登录 ZTerm 账号后可上传/下载云端布局。',
    });

    expect(
      MAC_SETTINGS_PROFILE_SYNC_VIEW_CHIPS.run(MAC_SETTINGS_PROFILE_SYNC_VIEW_TABLE, {
        relayUsername: 'alice',
        cloudLayoutCount: 0,
      }),
    ).toEqual({
      signedIn: true,
      accountSubtitle: '已登录：alice',
      accountButtonClass: 'mac-secondary-button',
      accountButtonLabel: '管理账号',
      cloudListState: 'empty',
      cloudEmptyMessage: '云端暂无同步布局',
    });

    expect(
      MAC_SETTINGS_PROFILE_SYNC_VIEW_CHIPS.run(MAC_SETTINGS_PROFILE_SYNC_VIEW_TABLE, {
        relayUsername: 'alice',
        cloudLayoutCount: 2,
      }).cloudListState,
    ).toBe('populated');

    for (const row of MAC_SETTINGS_SYNC_STATUS_TABLE) {
      expect(resolveSyncStatusLabel(row.status)).toBe(row.label);
    }
  });
});
