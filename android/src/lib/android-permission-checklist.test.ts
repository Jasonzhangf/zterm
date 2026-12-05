import { describe, expect, it, vi } from 'vitest';
import { createAndroidPermissionChecklistAdapter } from './android-permission-checklist';

describe('android-permission-checklist adapter', () => {
  it('checks all four Android permissions and reports missing items', async () => {
    const adapter = createAndroidPermissionChecklistAdapter({
      isNativeAndroid: () => true,
      checkNotifications: vi.fn().mockResolvedValue({ display: 'granted' }),
      requestNotifications: vi.fn(),
      checkMicrophone: vi.fn().mockResolvedValue({ granted: false }),
      requestMicrophone: vi.fn().mockResolvedValue({ granted: true }),
      checkStorage: vi.fn().mockResolvedValue({ granted: false }),
      requestStorage: vi.fn().mockResolvedValue({ granted: true }),
      checkInstallPackages: vi.fn().mockResolvedValue({ allowed: false }),
      openInstallPackageSettings: vi.fn().mockResolvedValue(undefined),
    });

    expect(adapter.enabled).toBe(true);
    const results = await adapter.checkAll();
    expect(results.notifications.status).toBe('granted');
    expect(results.microphone.status).toBe('missing');
    expect(results.storage.status).toBe('missing');
    expect(results['install-packages'].status).toBe('missing');

    const micReq = await adapter.requestOne('microphone');
    expect(micReq.status).toBe('granted');

    const storageReq = await adapter.requestOne('storage');
    expect(storageReq.status).toBe('granted');
  });

  it('opens install permission settings and re-checks allowed state', async () => {
    const openInstallPackageSettings = vi.fn().mockResolvedValue(undefined);
    const checkInstallPackages = vi
      .fn()
      .mockResolvedValueOnce({ allowed: true });

    const adapter = createAndroidPermissionChecklistAdapter({
      isNativeAndroid: () => true,
      checkNotifications: vi.fn().mockResolvedValue({ display: 'granted' }),
      requestNotifications: vi.fn(),
      checkMicrophone: vi.fn().mockResolvedValue({ granted: true }),
      requestMicrophone: vi.fn(),
      checkStorage: vi.fn().mockResolvedValue({ granted: true }),
      requestStorage: vi.fn(),
      checkInstallPackages,
      openInstallPackageSettings,
    });

    const result = await adapter.requestOne('install-packages');
    expect(openInstallPackageSettings).toHaveBeenCalledTimes(1);
    expect(result.status).toBe('granted');
  });
});
