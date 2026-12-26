// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  AndroidHostActivationCommandResult,
  AndroidHostConfigureUnlockPolicyOptions,
  AndroidHostConnectWorkerOptions,
  AndroidHostExportMagiskResult,
  AndroidHostLocalPauseOptions,
  AndroidHostRomChecklist,
  AndroidHostStatus,
  AndroidHostUnlockStatus,
} from '../../plugins/AndroidDaemonHostPlugin';

const listenerState = vi.hoisted(() => ({
  handler: null as ((status: AndroidHostStatus) => void) | null,
  remove: vi.fn<[], Promise<void>>(),
}));

const mockPlugin = vi.hoisted(() => ({
  getStatus: vi.fn<[], Promise<AndroidHostStatus>>(),
  getRomChecklist: vi.fn<[], Promise<AndroidHostRomChecklist>>(),
  startHost: vi.fn(),
  stopHost: vi.fn(),
  requestMediaProjection: vi.fn<[], Promise<AndroidHostStatus>>(),
  stopMediaProjection: vi.fn<[], Promise<AndroidHostStatus>>(),
  setLocalPause: vi.fn<[AndroidHostLocalPauseOptions], Promise<AndroidHostStatus>>(),
  connectPrivilegedWorker: vi.fn<[AndroidHostConnectWorkerOptions], Promise<AndroidHostStatus>>(),
  disconnectPrivilegedWorker: vi.fn<[], Promise<AndroidHostStatus>>(),
  getPrivilegedActivationCommand: vi.fn<[], Promise<AndroidHostActivationCommandResult>>(),
  startRootWorker: vi.fn<[], Promise<AndroidHostStatus>>(),
  stopRootWorker: vi.fn<[], Promise<AndroidHostStatus>>(),
  setPreferredMode: vi.fn(),
  enableAccessibilityAuto: vi.fn(),
  requestShizukuPermission: vi.fn(),
  startShizukuWorker: vi.fn<[], Promise<AndroidHostStatus>>(),
  stopShizukuWorker: vi.fn<[], Promise<AndroidHostStatus>>(),
  getUnlockStatus: vi.fn<[], Promise<AndroidHostUnlockStatus>>(),
  configureUnlockPolicy: vi.fn<[AndroidHostConfigureUnlockPolicyOptions], Promise<AndroidHostUnlockStatus>>(),
  exportMagiskModule: vi.fn<[], Promise<AndroidHostExportMagiskResult>>(),
  openPermissionSettings: vi.fn(),
  addListener: vi.fn<[string, (status: AndroidHostStatus) => void], Promise<{ remove: () => Promise<void> }>>(),
}));

const mockReadRelayAccountState = vi.hoisted(() => vi.fn());

vi.mock('../../plugins/AndroidDaemonHostPlugin', () => ({
  AndroidDaemonHostPlugin: mockPlugin,
}));

vi.mock('../../lib/traversal-relay-client', () => ({
  readTraversalRelayAccountState: mockReadRelayAccountState,
}));

import { AndroidHostSettingsSection } from './AndroidHostSettingsSection';

function makeStatus(overrides: Partial<AndroidHostStatus> = {}): AndroidHostStatus {
  return {
    supported: true,
    apiLevel: 34,
    state: 'stopped',
    tier: 'standard',
    hostId: 'host-android-1',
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

function makeChecklist(overrides: Partial<AndroidHostRomChecklist> = {}): AndroidHostRomChecklist {
  return {
    apiLevel: 34,
    items: [
      {
        id: 'api_level',
        title: 'Android 版本',
        status: 'ok',
        detail: 'API 34（符合 Android 10+ 要求）',
        actionKey: null,
      },
      {
        id: 'battery_optimization',
        title: '忽略电池优化',
        status: 'warn',
        detail: '建议加入白名单以防止后台被杀',
        actionKey: 'battery',
      },
      {
        id: 'notifications',
        title: '通知权限',
        status: 'fail',
        detail: '未授予前台服务通知权限',
        actionKey: 'notifications',
      },
    ],
    ...overrides,
  };
}

describe('AndroidHostSettingsSection', () => {
  beforeEach(() => {
    window.localStorage.clear();
    vi.clearAllMocks();
    listenerState.handler = null;
    listenerState.remove.mockResolvedValue(undefined);
    mockReadRelayAccountState.mockReturnValue({
      username: 'alice',
      password: 'secret-password',
      relayBaseUrl: 'https://relay.example.com/relay/',
      accessToken: 'tok-123',
      user: null,
      deviceId: 'dev-android-1',
      deviceName: 'Pixel-Test',
      platform: 'android',
      devices: [],
      directory: null,
      updatedAt: 1,
    });
    mockPlugin.getRomChecklist.mockResolvedValue(makeChecklist());
    mockPlugin.openPermissionSettings.mockResolvedValue({ opened: true });
    mockPlugin.addListener.mockImplementation(async (_eventName, cb) => {
      listenerState.handler = cb;
      return { remove: listenerState.remove };
    });
  });

  afterEach(() => {
    cleanup();
  });

  it('fails closed with disabled toggle and explicit message on API < 29 or unsupported platform', async () => {
    mockPlugin.getStatus.mockResolvedValue(makeStatus({
      supported: true,
      apiLevel: 28,
      binaryPresent: true,
    }));

    render(<AndroidHostSettingsSection mutedColor="#94a3b8" />);

    const notice = await screen.findByTestId('android-host-unsupported-notice');
    expect(notice.textContent).toContain('API 28');
    expect(notice.textContent).toContain('API 29+');

    const toggle = screen.getByTestId('android-host-toggle') as HTMLButtonElement;
    expect(toggle.disabled).toBe(true);
    fireEvent.click(toggle);
    expect(mockPlugin.startHost).not.toHaveBeenCalled();

    const projectionBtn = screen.getByTestId('android-host-media-projection-btn') as HTMLButtonElement;
    expect(projectionBtn.disabled).toBe(true);
  });

  it('fails closed when daemon binary is missing', async () => {
    mockPlugin.getStatus.mockResolvedValue(makeStatus({
      supported: true,
      apiLevel: 34,
      binaryPresent: false,
    }));

    render(<AndroidHostSettingsSection mutedColor="#94a3b8" />);

    const notice = await screen.findByTestId('android-host-unsupported-notice');
    expect(notice.textContent).toContain('libzterm_daemon_lite.so');
    expect((screen.getByTestId('android-host-toggle') as HTMLButtonElement).disabled).toBe(true);
  });

  it('starts host with Relay account options, then stops host cleanly', async () => {
    mockPlugin.getStatus.mockResolvedValue(makeStatus({ state: 'stopped' }));
    mockPlugin.startHost.mockResolvedValue(makeStatus({ state: 'running', pid: 12345, port: 4444 }));
    mockPlugin.stopHost.mockResolvedValue(makeStatus({ state: 'stopped', pid: null, port: 4444 }));

    render(<AndroidHostSettingsSection mutedColor="#94a3b8" />);
    await screen.findByTestId('android-host-status');

    fireEvent.change(screen.getByTestId('android-host-port-input'), { target: { value: '4444' } });
    fireEvent.change(screen.getByTestId('android-host-device-name-input'), { target: { value: 'My-Phone-Host' } });

    const toggle = screen.getByTestId('android-host-toggle') as HTMLButtonElement;
    expect(toggle.disabled).toBe(false);
    fireEvent.click(toggle);

    await waitFor(() => {
      expect(mockPlugin.startHost).toHaveBeenCalledTimes(1);
    });
    expect(mockPlugin.startHost).toHaveBeenCalledWith({
      port: 4444,
      hostId: 'android-host-dev-android-1',
      deviceName: 'My-Phone-Host',
      relayUrl: 'https://relay.example.com/relay/',
      relayUsername: 'alice',
      relayPassword: 'secret-password',
      relayAccessToken: 'tok-123',
      disableRelay: false,
      tier: 'standard',
      shellBackend: 'sh',
      fullFsEnabled: false,
    });

    await waitFor(() => {
      expect(screen.getByTestId('android-host-state-badge').textContent).toBe('运行中');
    });
    expect(screen.getByTestId('android-host-status').textContent).toContain('12345');

    fireEvent.click(screen.getByTestId('android-host-toggle'));
    await waitFor(() => {
      expect(mockPlugin.stopHost).toHaveBeenCalledTimes(1);
    });
    await waitFor(() => {
      expect(screen.getByTestId('android-host-state-badge').textContent).toBe('已停止');
    });
  });

  it('does not let stale synchronous stopHost snapshot overwrite newer hostStatusChanged stopped event', async () => {
    mockPlugin.getStatus.mockResolvedValue(makeStatus({ state: 'running', pid: 333 }));
    let resolveStop: ((value: AndroidHostStatus) => void) | null = null;
    mockPlugin.stopHost.mockImplementation(() => new Promise((resolve) => {
      resolveStop = resolve;
    }));

    render(<AndroidHostSettingsSection mutedColor="#94a3b8" />);
    await waitFor(() => {
      expect(screen.getByTestId('android-host-state-badge').textContent).toBe('运行中');
    });

    fireEvent.click(screen.getByTestId('android-host-toggle'));
    act(() => {
      listenerState.handler?.(makeStatus({ state: 'stopped', pid: null }));
    });
    expect(screen.getByTestId('android-host-state-badge').textContent).toBe('已停止');

    await act(async () => {
      resolveStop?.(makeStatus({ state: 'running', pid: 333 }));
    });
    expect(screen.getByTestId('android-host-state-badge').textContent).toBe('已停止');
  });

  it('passes disableRelay: true and omits relay credentials when local-only mode is toggled', async () => {
    mockPlugin.getStatus.mockResolvedValue(makeStatus({ state: 'stopped' }));
    mockPlugin.startHost.mockResolvedValue(makeStatus({ state: 'running', pid: 777, relayConfigured: false }));

    render(<AndroidHostSettingsSection mutedColor="#94a3b8" />);
    await screen.findByTestId('android-host-status');

    fireEvent.click(screen.getByTestId('android-host-relay-toggle'));
    fireEvent.click(screen.getByTestId('android-host-toggle'));

    await waitFor(() => {
      expect(mockPlugin.startHost).toHaveBeenCalledTimes(1);
    });
    expect(mockPlugin.startHost).toHaveBeenCalledWith({
      port: 3333,
      tier: 'standard',
      shellBackend: 'sh',
      fullFsEnabled: false,
      disableRelay: true,
    });
  });

  it('renders ROM checklist badges and triggers openPermissionSettings on action tap', async () => {
    mockPlugin.getStatus.mockResolvedValue(makeStatus());

    render(<AndroidHostSettingsSection mutedColor="#94a3b8" />);

    const checklist = await screen.findByTestId('android-host-checklist');
    expect(checklist.textContent).toContain('通过');
    expect(checklist.textContent).toContain('警告');
    expect(checklist.textContent).toContain('未通过');
    expect(screen.queryByTestId('android-host-checklist-action-api_level')).toBeNull();

    fireEvent.click(screen.getByTestId('android-host-checklist-action-battery_optimization'));
    await waitFor(() => {
      expect(mockPlugin.openPermissionSettings).toHaveBeenCalledWith({ actionKey: 'battery' });
    });

    fireEvent.click(screen.getByTestId('android-host-checklist-action-notifications'));
    await waitFor(() => {
      expect(mockPlugin.openPermissionSettings).toHaveBeenCalledWith({ actionKey: 'notifications' });
    });
  });

  it('keeps Root Full-FS toggle default off and disabled unless tier is root', async () => {
    mockPlugin.getStatus.mockResolvedValue(makeStatus({ tier: 'shizuku-adb' }));
    const { unmount } = render(<AndroidHostSettingsSection mutedColor="#94a3b8" />);

    await screen.findByTestId('android-host-tier-badge');
    expect(screen.getByTestId('android-host-tier-badge').textContent).toBe('Tier 1 Shizuku-ADB');

    const nonRootToggle = screen.getByTestId('android-host-full-fs-toggle') as HTMLButtonElement;
    expect(nonRootToggle.disabled).toBe(true);
    expect(nonRootToggle.getAttribute('aria-pressed')).toBe('false');
    unmount();

    mockPlugin.getStatus.mockResolvedValue(makeStatus({ tier: 'root' }));
    mockPlugin.startHost.mockResolvedValue(makeStatus({ tier: 'root', state: 'running', pid: 999 }));
    render(<AndroidHostSettingsSection mutedColor="#94a3b8" />);

    await waitFor(() => {
      expect(screen.getByTestId('android-host-tier-badge').textContent).toBe('Tier 2 Root');
    });
    const rootToggle = screen.getByTestId('android-host-full-fs-toggle') as HTMLButtonElement;
    expect(rootToggle.disabled).toBe(false);
    expect(rootToggle.getAttribute('aria-pressed')).toBe('false');

    fireEvent.click(rootToggle);
    expect(rootToggle.getAttribute('aria-pressed')).toBe('true');

    fireEvent.click(screen.getByTestId('android-host-toggle'));
    await waitFor(() => {
      expect(mockPlugin.startHost).toHaveBeenCalledWith(expect.objectContaining({
        tier: 'root',
        shellBackend: 'su',
        fullFsEnabled: true,
      }));
    });
  });

  it('updates live status immediately on hostStatusChanged event and cleans up listener', async () => {
    mockPlugin.getStatus.mockResolvedValue(makeStatus({ state: 'stopped' }));
    const { unmount } = render(<AndroidHostSettingsSection mutedColor="#94a3b8" />);

    await waitFor(() => {
      expect(mockPlugin.addListener).toHaveBeenCalledWith('hostStatusChanged', expect.any(Function));
    });
    expect(screen.getByTestId('android-host-state-badge').textContent).toBe('已停止');

    act(() => {
      listenerState.handler?.(makeStatus({
        state: 'running',
        pid: 4242,
        mediaProjectionGranted: true,
        accessibilityEnabled: true,
        activeStreams: 2,
        activeInputLeaseHolder: 'mac-controller-1',
        localPaused: false,
      }));
    });

    expect(screen.getByTestId('android-host-state-badge').textContent).toBe('运行中');
    expect(screen.getByTestId('android-host-status').textContent).toContain('4242');
    expect(screen.getByTestId('android-host-active-streams').textContent).toContain('2');
    expect(screen.getByTestId('android-host-active-streams').textContent).toContain('mac-controller-1');
    expect(screen.getByTestId('android-host-status').textContent).toContain('已授权');
    expect(screen.getByTestId('android-host-status').textContent).toContain('已启用');

    unmount();
    expect(listenerState.remove).toHaveBeenCalledTimes(1);
  });

  it('requests and stops MediaProjection and toggles local emergency pause', async () => {
    mockPlugin.getStatus.mockResolvedValue(makeStatus({ state: 'running', pid: 555 }));
    mockPlugin.requestMediaProjection.mockResolvedValue(makeStatus({
      state: 'running',
      pid: 555,
      mediaProjectionGranted: true,
    }));
    mockPlugin.stopMediaProjection.mockResolvedValue(makeStatus({
      state: 'running',
      pid: 555,
      mediaProjectionGranted: false,
    }));
    mockPlugin.setLocalPause
      .mockResolvedValueOnce(makeStatus({
        state: 'running',
        pid: 555,
        mediaProjectionGranted: true,
        localPaused: true,
      }))
      .mockResolvedValueOnce(makeStatus({
        state: 'running',
        pid: 555,
        mediaProjectionGranted: true,
        localPaused: false,
      }));

    render(<AndroidHostSettingsSection mutedColor="#94a3b8" />);
    await screen.findByTestId('android-host-media-projection-btn');

    const projectionBtn = screen.getByTestId('android-host-media-projection-btn') as HTMLButtonElement;
    expect(projectionBtn.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(projectionBtn);
    await waitFor(() => {
      expect(mockPlugin.requestMediaProjection).toHaveBeenCalledTimes(1);
    });
    expect(projectionBtn.getAttribute('aria-pressed')).toBe('true');

    const pauseToggle = screen.getByTestId('android-host-local-pause-toggle') as HTMLButtonElement;
    expect(pauseToggle.disabled).toBe(false);
    fireEvent.click(pauseToggle);
    await waitFor(() => {
      expect(mockPlugin.setLocalPause).toHaveBeenCalledWith({ paused: true });
    });
    expect(pauseToggle.getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByTestId('android-host-active-streams').textContent).toContain('已暂停');

    fireEvent.click(pauseToggle);
    await waitFor(() => {
      expect(mockPlugin.setLocalPause).toHaveBeenCalledWith({ paused: false });
    });
    expect(pauseToggle.getAttribute('aria-pressed')).toBe('false');

    fireEvent.click(projectionBtn);
    await waitFor(() => {
      expect(mockPlugin.stopMediaProjection).toHaveBeenCalledTimes(1);
    });
    expect(projectionBtn.getAttribute('aria-pressed')).toBe('false');
  });

  it('generates Tier 1 activation command, connects worker, displays privacy state, and disconnects', async () => {
    mockPlugin.getStatus.mockResolvedValue(makeStatus({ state: 'running', pid: 888 }));
    mockPlugin.getPrivilegedActivationCommand.mockResolvedValue({
      command: 'app_process /system/bin com.zterm.android.AndroidShellWorkerMain --port 45123 --token tok-w1',
      port: 45123,
      token: 'tok-w1',
    });
    mockPlugin.connectPrivilegedWorker.mockResolvedValue(makeStatus({
      state: 'running',
      pid: 888,
      tier: 'shizuku-adb',
      privilegedWorkerConnected: true,
      privacyScreenOffSupported: true,
      privacyScreenOffActive: false,
    }));
    mockPlugin.disconnectPrivilegedWorker.mockResolvedValue(makeStatus({
      state: 'running',
      pid: 888,
      tier: 'standard',
      privilegedWorkerConnected: false,
      privacyScreenOffSupported: false,
      privacyScreenOffActive: false,
    }));

    render(<AndroidHostSettingsSection mutedColor="#94a3b8" />);
    await screen.findByTestId('android-host-tier1-card');

    fireEvent.click(screen.getByTestId('android-host-get-activation-cmd'));
    const cmdBox = await screen.findByTestId('android-host-activation-cmd');
    expect(cmdBox.textContent).toContain('AndroidShellWorkerMain');
    expect((screen.getByTestId('android-host-worker-port-input') as HTMLInputElement).value).toBe('45123');

    fireEvent.click(screen.getByTestId('android-host-worker-connect-btn'));
    await waitFor(() => {
      expect(mockPlugin.connectPrivilegedWorker).toHaveBeenCalledWith({ port: 45123, token: 'tok-w1' });
    });
    expect(screen.getByTestId('android-host-worker-badge').textContent).toBe('Worker 已连接');
    expect(screen.getByTestId('android-host-tier-badge').textContent).toBe('Tier 1 Shizuku-ADB');
    expect(screen.getByTestId('android-host-tier1-card').textContent).toContain('支持（未开启）');

    fireEvent.click(screen.getByTestId('android-host-worker-disconnect-btn'));
    await waitFor(() => {
      expect(mockPlugin.disconnectPrivilegedWorker).toHaveBeenCalledTimes(1);
    });
    expect(screen.getByTestId('android-host-worker-badge').textContent).toBe('Worker 未连接');
  });

  it('starts/stops Tier 2 Root worker, exports Magisk module, and configures unlock security policy', async () => {
    mockPlugin.getStatus.mockResolvedValue(makeStatus({
      state: 'running',
      pid: 1001,
      rootAvailable: true,
      magiskModuleInstalled: true,
      unlockCircuitBroken: true,
      unlockConsecutiveFailures: 3,
      unlockMaxAttempts: 3,
      hasSavedUnlockCredential: true,
    }));
    mockPlugin.startRootWorker.mockResolvedValue(makeStatus({
      state: 'running',
      pid: 1001,
      tier: 'root',
      rootAvailable: true,
      privilegedWorkerConnected: true,
      magiskModuleInstalled: true,
    }));
    mockPlugin.stopRootWorker.mockResolvedValue(makeStatus({
      state: 'running',
      pid: 1001,
      tier: 'standard',
      rootAvailable: true,
      privilegedWorkerConnected: false,
      magiskModuleInstalled: true,
    }));
    mockPlugin.exportMagiskModule.mockResolvedValue({
      ok: true,
      fileName: 'zterm-android-daemon-magisk-v0.1.6.zip',
      path: '/sdcard/Download/zterm-android-daemon-magisk-v0.1.6.zip',
      sizeBytes: 4096,
    });
    mockPlugin.configureUnlockPolicy
      .mockResolvedValueOnce({
        supported: true,
        locked: false,
        lockState: 'unlocked',
        unlockMethodsSupported: ['pin'],
        hasSavedCredential: true,
        autoUnlockEnabled: false,
        consecutiveFailures: 3,
        maxAttemptsBeforeCircuitBreak: 2,
        cooldownUntilMs: 0,
        circuitBroken: true,
      })
      .mockResolvedValueOnce({
        supported: true,
        locked: false,
        lockState: 'unlocked',
        unlockMethodsSupported: ['pin'],
        hasSavedCredential: false,
        autoUnlockEnabled: false,
        consecutiveFailures: 3,
        maxAttemptsBeforeCircuitBreak: 2,
        cooldownUntilMs: 0,
        circuitBroken: true,
      });

    render(<AndroidHostSettingsSection mutedColor="#94a3b8" />);
    await screen.findByTestId('android-host-tier2-card');

    expect(screen.getByTestId('android-host-magisk-badge').textContent).toBe('模块已安装');
    expect(screen.getByTestId('android-host-unlock-circuit-badge').textContent).toContain('已熔断');

    fireEvent.click(screen.getByTestId('android-host-root-worker-btn'));
    await waitFor(() => {
      expect(mockPlugin.startRootWorker).toHaveBeenCalledTimes(1);
    });
    expect(screen.getByTestId('android-host-tier-badge').textContent).toBe('Tier 2 Root');

    fireEvent.click(screen.getByTestId('android-host-export-magisk-btn'));
    const exportResult = await screen.findByTestId('android-host-magisk-export-result');
    expect(exportResult.textContent).toContain('zterm-android-daemon-magisk-v0.1.6.zip');

    fireEvent.click(screen.getByTestId('android-host-unlock-max-attempts-2'));
    await waitFor(() => {
      expect(mockPlugin.configureUnlockPolicy).toHaveBeenCalledWith({ maxAttempts: 2 });
    });

    fireEvent.click(screen.getByTestId('android-host-clear-unlock-cred-btn'));
    await waitFor(() => {
      expect(mockPlugin.configureUnlockPolicy).toHaveBeenCalledWith({ clearSaved: true });
    });

    fireEvent.click(screen.getByTestId('android-host-root-worker-btn'));
    await waitFor(() => {
      expect(mockPlugin.stopRootWorker).toHaveBeenCalledTimes(1);
    });
  });

  it('switches across standard, shizuku, and root modes and exposes auto-enable and Shizuku controls', async () => {
    mockPlugin.getStatus.mockResolvedValue(makeStatus({
      preferredMode: 'standard',
      shizukuInstalled: true,
      shizukuBinderAlive: true,
      shizukuPermissionGranted: false,
      writeSecureSettingsGranted: false,
      rootAvailable: true,
    }));
    mockPlugin.getRomChecklist.mockResolvedValue(makeChecklist());
    mockPlugin.enableAccessibilityAuto.mockResolvedValue({ ok: true, enabled: true, method: 'secure-settings' });
    mockPlugin.requestShizukuPermission.mockResolvedValue({
      granted: true,
      status: makeStatus({
        preferredMode: 'standard',
        shizukuInstalled: true,
        shizukuBinderAlive: true,
        shizukuPermissionGranted: true,
        rootAvailable: true,
      }),
    });
    mockPlugin.startShizukuWorker.mockResolvedValue(makeStatus({
      preferredMode: 'shizuku',
      tier: 'shizuku-adb',
      privilegedWorkerConnected: true,
      shizukuInstalled: true,
      shizukuBinderAlive: true,
      shizukuPermissionGranted: true,
      rootAvailable: true,
    }));
    mockPlugin.setPreferredMode.mockResolvedValue(makeStatus({
      preferredMode: 'root',
      tier: 'root',
      privilegedWorkerConnected: true,
      rootAvailable: true,
      modeSwitchOk: true,
    }));

    render(<AndroidHostSettingsSection mutedColor="#94a3b8" />);
    await screen.findByTestId('android-host-mode-selector');
    expect(screen.getByTestId('android-host-shizuku-badge').textContent).toBe('待授权');

    fireEvent.click(screen.getByTestId('android-host-enable-a11y-auto-btn'));
    await waitFor(() => {
      expect(mockPlugin.enableAccessibilityAuto).toHaveBeenCalledWith({ openSettingsFallback: true });
    });

    fireEvent.click(screen.getByTestId('android-host-shizuku-perm-btn'));
    await waitFor(() => {
      expect(mockPlugin.requestShizukuPermission).toHaveBeenCalledTimes(1);
    });
    expect(screen.getByTestId('android-host-shizuku-badge').textContent).toBe('已就绪');

    fireEvent.click(screen.getByTestId('android-host-shizuku-worker-btn'));
    await waitFor(() => {
      expect(mockPlugin.startShizukuWorker).toHaveBeenCalledTimes(1);
    });
    expect(screen.getByTestId('android-host-shizuku-badge').textContent).toBe('Shizuku Worker 运行中');

    fireEvent.click(screen.getByTestId('android-host-mode-root'));
    await waitFor(() => {
      expect(mockPlugin.setPreferredMode).toHaveBeenCalledWith({ mode: 'root' });
    });
  });
});
