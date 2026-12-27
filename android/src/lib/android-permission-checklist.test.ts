import { describe, expect, it, vi } from 'vitest';
import type { AndroidHostStatus } from '../plugins/AndroidDaemonHostPlugin';
import { createAndroidPermissionChecklistAdapter } from './android-permission-checklist';

function makeHostStatus(overrides: Partial<AndroidHostStatus> = {}): AndroidHostStatus {
  return {
    supported: true,
    apiLevel: 35,
    state: 'stopped',
    tier: 'standard',
    preferredMode: 'standard',
    hostId: 'android-host-1',
    port: 3333,
    pid: null,
    restartCount: 0,
    errorMessage: null,
    binaryPresent: true,
    relayConfigured: true,
    mediaProjectionGranted: false,
    accessibilityEnabled: false,
    localPaused: false,
    activeStreams: 0,
    activeInputLeaseHolder: null,
    privilegedWorkerConnected: false,
    privacyScreenOffActive: false,
    privacyScreenOffSupported: false,
    rootAvailable: false,
    magiskModuleInstalled: false,
    unlockCircuitBroken: false,
    unlockConsecutiveFailures: 0,
    unlockMaxAttempts: 3,
    hasSavedUnlockCredential: false,
    ...overrides,
  };
}

describe('android-permission-checklist adapter', () => {
  it('checks core, battery optimization, and conditional host permissions', async () => {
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
      getRomChecklist: vi.fn().mockResolvedValue({
        apiLevel: 35,
        items: [
          { id: 'battery_optimization', title: 'Battery', status: 'warn', detail: 'restricted', actionKey: 'battery' },
          { id: 'rom_autostart', title: 'ROM', status: 'warn', detail: 'ColorOS: allow background', actionKey: 'app_details' },
        ],
      }),
      openPermissionSettings: vi.fn().mockResolvedValue({ opened: true }),
      getHostStatus: vi.fn().mockResolvedValue(makeHostStatus({ state: 'running', privilegedWorkerConnected: false, mediaProjectionGranted: false, accessibilityEnabled: false })),
      requestMediaProjection: vi.fn().mockResolvedValue(makeHostStatus({ state: 'running', mediaProjectionGranted: true })),
      enableAccessibilityAuto: vi.fn().mockResolvedValue({ ok: true, enabled: true }),
    });

    expect(adapter.enabled).toBe(true);
    const results = await adapter.checkAll();
    expect(results.notifications.status).toBe('granted');
    expect(results['battery-optimization'].status).toBe('missing');
    expect(results['battery-optimization'].detail).toContain('ColorOS');
    expect(results['host-capture'].status).toBe('missing');
    expect(results['host-accessibility'].status).toBe('missing');
    expect(results.microphone.status).toBe('missing');
    expect(results.storage.status).toBe('missing');
    expect(results['install-packages'].status).toBe('missing');

    const micReq = await adapter.requestOne('microphone');
    expect(micReq.status).toBe('granted');

    const storageReq = await adapter.requestOne('storage');
    expect(storageReq.status).toBe('granted');

    const captureReq = await adapter.requestOne('host-capture');
    expect(captureReq.status).toBe('granted');

    const a11yReq = await adapter.requestOne('host-accessibility');
    expect(a11yReq.status).toBe('granted');
  });

  it('marks host-accessibility unsupported when privileged worker is connected and wires host status subscription', async () => {
    const subscribeHostStatusChange = vi.fn().mockReturnValue(() => undefined);
    const adapter = createAndroidPermissionChecklistAdapter({
      isNativeAndroid: () => true,
      checkNotifications: vi.fn().mockResolvedValue({ display: 'granted' }),
      requestNotifications: vi.fn(),
      checkMicrophone: vi.fn().mockResolvedValue({ granted: true }),
      requestMicrophone: vi.fn(),
      checkStorage: vi.fn().mockResolvedValue({ granted: true }),
      requestStorage: vi.fn(),
      checkInstallPackages: vi.fn().mockResolvedValue({ allowed: true }),
      openInstallPackageSettings: vi.fn().mockResolvedValue(undefined),
      getRomChecklist: vi.fn().mockResolvedValue({
        apiLevel: 35,
        items: [
          { id: 'battery_optimization', title: 'Battery', status: 'ok', detail: 'ignored', actionKey: 'battery' },
        ],
      }),
      getHostStatus: vi.fn().mockResolvedValue(makeHostStatus({ state: 'running', privilegedWorkerConnected: true })),
      subscribeHostStatusChange,
    });

    const results = await adapter.checkAll();
    expect(results['battery-optimization'].status).toBe('granted');
    expect(results['host-capture'].status).toBe('granted');
    expect(results['host-accessibility'].status).toBe('unsupported');
    expect(adapter.subscribePermissionChange).toBe(subscribeHostStatusChange);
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
      getRomChecklist: vi.fn().mockResolvedValue({ apiLevel: 35, items: [] }),
      getHostStatus: vi.fn().mockResolvedValue(makeHostStatus()),
    });

    const result = await adapter.requestOne('install-packages');
    expect(openInstallPackageSettings).toHaveBeenCalledTimes(1);
    expect(result.status).toBe('granted');
  });
});
