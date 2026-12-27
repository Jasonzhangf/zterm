import { describe, expect, it } from 'vitest';
import {
  applyPermissionCheckResults,
  buildInitialPermissionItems,
  buildLostPermissionSignature,
  detectLostPermissionIds,
  formatPermissionStatusLabel,
  mergePersistedGrantedIds,
  shouldAutoOpenPermissionChecklist,
  summarizePermissionChecklist,
} from './permission-checklist';

describe('permission-checklist domain operator', () => {
  const configs = [
    { id: 'notifications', title: '通知', description: '接收消息通知' },
    { id: 'microphone', title: '麦克风', description: '虚拟麦克风语音输入' },
    { id: 'storage', title: '存储', description: '文件传输与保存', opensSystemSettings: true },
  ];

  it('tracks missing items and computes summary + next pending item', () => {
    const initial = buildInitialPermissionItems(configs);
    expect(initial.every((item) => item.status === 'checking')).toBe(true);

    const updated = applyPermissionCheckResults(initial, {
      notifications: { status: 'granted' },
      microphone: { status: 'missing' },
      storage: { status: 'denied', detail: '需要开启所有文件访问' },
    });

    const summary = summarizePermissionChecklist(updated);
    expect(summary).toEqual({
      total: 3,
      grantedCount: 1,
      pendingCount: 2,
      allGranted: false,
      nextPendingId: 'microphone',
    });
  });

  it('treats granted and unsupported as satisfied', () => {
    const updated = applyPermissionCheckResults(buildInitialPermissionItems(configs), {
      notifications: { status: 'granted' },
      microphone: { status: 'granted' },
      storage: { status: 'unsupported' },
    });

    const summary = summarizePermissionChecklist(updated);
    expect(summary.allGranted).toBe(true);
    expect(summary.pendingCount).toBe(0);
    expect(summary.nextPendingId).toBeNull();
  });

  it('auto-opens only when enabled, checked, missing permissions, and not dismissed for current install', () => {
    expect(
      shouldAutoOpenPermissionChecklist({
        enabled: true,
        hasChecked: true,
        allGranted: false,
        dismissedForCurrentInstall: false,
      }),
    ).toBe(true);

    expect(
      shouldAutoOpenPermissionChecklist({
        enabled: true,
        hasChecked: true,
        allGranted: true,
        dismissedForCurrentInstall: false,
      }),
    ).toBe(false);

    expect(
      shouldAutoOpenPermissionChecklist({
        enabled: true,
        hasChecked: true,
        allGranted: false,
        dismissedForCurrentInstall: true,
      }),
    ).toBe(false);

    expect(
      shouldAutoOpenPermissionChecklist({
        enabled: false,
        hasChecked: true,
        allGranted: false,
        dismissedForCurrentInstall: false,
      }),
    ).toBe(false);
  });

  it('detects lost permissions and re-opens even when dismissed for current install', () => {
    const items = applyPermissionCheckResults(buildInitialPermissionItems(configs), {
      notifications: { status: 'granted' },
      microphone: { status: 'missing' },
      storage: { status: 'checking' },
    });

    const lost = detectLostPermissionIds(['microphone', 'storage'], items);
    expect(lost).toEqual(['microphone']);
    expect(mergePersistedGrantedIds(['microphone'], items)).toEqual(['microphone', 'notifications']);
    expect(buildLostPermissionSignature(['storage', 'microphone'])).toBe('microphone,storage');

    expect(
      shouldAutoOpenPermissionChecklist({
        enabled: true,
        hasChecked: true,
        allGranted: false,
        dismissedForCurrentInstall: true,
        lostPermissionCount: 1,
        currentLostSignature: 'microphone',
        dismissedLostSignature: null,
      }),
    ).toBe(true);

    expect(
      shouldAutoOpenPermissionChecklist({
        enabled: true,
        hasChecked: true,
        allGranted: false,
        dismissedForCurrentInstall: true,
        lostPermissionCount: 1,
        currentLostSignature: 'microphone',
        dismissedLostSignature: 'microphone',
      }),
    ).toBe(false);
  });

  it('formats status labels clearly', () => {
    expect(formatPermissionStatusLabel('granted', false)).toBe('已授权');
    expect(formatPermissionStatusLabel('missing', false)).toBe('未授权');
    expect(formatPermissionStatusLabel('denied', false)).toBe('未通过（需前往设置）');
    expect(formatPermissionStatusLabel('missing', true)).toBe('申请中…');
  });
});
