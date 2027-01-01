// @vitest-environment jsdom

import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppUpdateCheckResult } from '../lib/app-update';

vi.mock('../plugins/AppUpdatePlugin', () => ({
  AppUpdatePlugin: {
    canRequestPackageInstalls: vi.fn(),
    openInstallPermissionSettings: vi.fn(),
    downloadAndInstall: vi.fn(),
    startBackgroundDownload: vi.fn(),
    getBackgroundDownloadState: vi.fn(async () => ({
      status: 'idle',
      downloadedBytes: 0,
      totalBytes: 0,
      percent: 0,
    })),
    addListener: vi.fn(async () => ({ remove: async () => undefined })),
    backupCurrentApk: vi.fn(),
    rollbackToBackup: vi.fn(),
    getRollbackBackupInfo: vi.fn(),
  },
  isNativeAppUpdateSupported: () => true,
}));

vi.mock('../lib/dagpipe-native-client', () => ({
  runDagpipePhase7Update: async () => ({ ok: true, outputs: {} }),
}));

vi.stubGlobal('__APP_VERSION__', '0.1.1.1491');
vi.stubGlobal('__APP_BASE_VERSION__', '0.1.1');
vi.stubGlobal('__APP_BUILD_NUMBER__', '1491');
vi.stubGlobal('__APP_VERSION_CODE__', '1011491');
vi.stubGlobal('__APP_PACKAGE_NAME__', 'com.zterm.android');

describe('useAppUpdate', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.resetModules();
    vi.stubGlobal('__APP_VERSION__', '0.1.1.1491');
    vi.stubGlobal('__APP_BASE_VERSION__', '0.1.1');
    vi.stubGlobal('__APP_BUILD_NUMBER__', '1491');
    vi.stubGlobal('__APP_VERSION_CODE__', '1011491');
    vi.stubGlobal('__APP_PACKAGE_NAME__', 'com.zterm.android');
    const storageState = new Map<string, string>();
    const storage = {
      getItem: (key: string) => storageState.get(key) ?? null,
      setItem: (key: string, value: string) => {
        storageState.set(key, value);
      },
      removeItem: (key: string) => {
        storageState.delete(key);
      },
      clear: () => {
        storageState.clear();
      },
    };
    vi.stubGlobal('localStorage', storage);
  });

  it('does not prompt when manifest versionCode equals installed Android versionCode', async () => {
    globalThis.localStorage.setItem('zterm:app-update-settings', JSON.stringify({
      manifestUrl: 'https://example.com/updates/latest.json',
      autoCheckOnLaunch: false,
      ignoreUntilManualCheck: false,
    }));

    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        versionName: '0.1.1.1491',
        versionCode: 1011491,
        buildNumber: 1491,
        apkUrl: 'zterm-0.1.1.1491.apk',
        sha256: 'abc123',
        notes: [],
      }),
    }) as typeof fetch);

    const { useAppUpdate } = await import('./useAppUpdate');
    const { result } = renderHook(() => useAppUpdate());

    await waitFor(() => expect(result.current.runtimeVersionCode).toBe(1011491));

    let checkResultPromiseValue: AppUpdateCheckResult | undefined;
    await act(async () => {
      checkResultPromiseValue = await result.current.checkForUpdates({ manual: true });
    });

    if (!checkResultPromiseValue) {
      throw new Error('expected check result');
    }
    expect(checkResultPromiseValue.updateAvailable).toBe(false);
    expect(result.current.availableManifest).toBeNull();
    expect(result.current.latestManifest?.versionCode).toBe(1011491);
  });

  it('does not re-prompt after relaunch when manifest matches installed Android versionCode even if buildNumber is shorter', async () => {
    globalThis.localStorage.setItem('zterm:app-update-settings', JSON.stringify({
      manifestUrl: 'https://example.com/updates/latest.json',
      autoCheckOnLaunch: false,
      ignoreUntilManualCheck: false,
    }));

    vi.stubGlobal('__APP_VERSION__', '0.1.1.1551');
    vi.stubGlobal('__APP_BASE_VERSION__', '0.1.1');
    vi.stubGlobal('__APP_BUILD_NUMBER__', '1551');
    vi.stubGlobal('__APP_VERSION_CODE__', '1011551');
    vi.resetModules();

    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        versionName: '0.1.1.1551',
        versionCode: 1011551,
        buildNumber: 1551,
        apkUrl: 'zterm-0.1.1.1551.apk',
        sha256: 'abc123',
        notes: [],
      }),
    }) as typeof fetch);

    const { useAppUpdate } = await import('./useAppUpdate');
    const { result } = renderHook(() => useAppUpdate());

    await waitFor(() => expect(result.current.runtimeVersionCode).toBe(1011551));

    let checkResultPromiseValue: AppUpdateCheckResult | undefined;
    await act(async () => {
      checkResultPromiseValue = await result.current.checkForUpdates({ manual: true });
    });

    if (!checkResultPromiseValue) {
      throw new Error('expected check result');
    }
    expect(checkResultPromiseValue.updateAvailable).toBe(false);
    expect(result.current.availableManifest).toBeNull();
  });

  it('tracks explicit update stage truth across install completion', async () => {
    globalThis.localStorage.setItem('zterm:app-update-settings', JSON.stringify({
      manifestUrl: 'https://example.com/updates/latest.json',
      autoCheckOnLaunch: false,
      ignoreUntilManualCheck: false,
    }));
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        versionName: '0.1.1.1493',
        versionCode: 1011493,
        buildNumber: 1493,
        apkUrl: 'zterm-0.1.1.1493.apk',
        sha256: 'abc123',
        notes: [],
      }),
    }) as typeof fetch);

    const { AppUpdatePlugin } = await import('../plugins/AppUpdatePlugin');
    vi.mocked(AppUpdatePlugin.canRequestPackageInstalls).mockResolvedValue({ allowed: true } as any);
    vi.mocked(AppUpdatePlugin.downloadAndInstall).mockResolvedValue({
      filePath: '/tmp/zterm.apk',
      sha256: 'abc123',
      packageName: 'com.zterm.android',
    } as any);

    const { useAppUpdate } = await import('./useAppUpdate');
    const { result } = renderHook(() => useAppUpdate());

    await waitFor(() => expect(result.current.runtimeVersionCode).toBe(1011491));

    let installed = false;
    await act(async () => {
      installed = await result.current.startUpdate({
        versionName: '0.1.1.1493',
        versionCode: 1011493,
        buildNumber: 1493,
        apkUrl: 'https://example.com/zterm-0.1.1.1493.apk',
        sha256: 'abc123',
        notes: [],
      });
    });

    expect(installed).toBe(true);
    expect(AppUpdatePlugin.canRequestPackageInstalls).toHaveBeenCalledTimes(1);
    expect(AppUpdatePlugin.downloadAndInstall).toHaveBeenCalledTimes(1);
    expect(result.current.updateStage).toBe('completed');
  });

  it('binds fetch to the global owner so WebView-style fetch implementations do not throw illegal invocation', async () => {
    globalThis.localStorage.setItem('zterm:app-update-settings', JSON.stringify({
      manifestUrl: 'https://example.com/updates/latest.json',
      autoCheckOnLaunch: false,
      ignoreUntilManualCheck: false,
    }));

    const ownerSensitiveFetch = vi.fn(function (this: typeof globalThis, _input: RequestInfo | URL, _init?: RequestInit) {
      if (this !== globalThis) {
        throw new TypeError("Failed to execute 'fetch' on 'Window': Illegal invocation");
      }
      return Promise.resolve({
        ok: true,
        json: async () => ({
          versionName: '0.1.1.1569',
          versionCode: 1011569,
          buildNumber: 1569,
          apkUrl: 'zterm-0.1.1.1569.apk',
          sha256: 'abc123',
          notes: [],
        }),
      } as Response);
    });
    vi.stubGlobal('fetch', ownerSensitiveFetch as typeof fetch);

    const { useAppUpdate } = await import('./useAppUpdate');
    const { result } = renderHook(() => useAppUpdate());

    await waitFor(() => expect(result.current.runtimeVersionCode).toBe(1011491));

    let checkResultPromiseValue: AppUpdateCheckResult | undefined;
    await act(async () => {
      checkResultPromiseValue = await result.current.checkForUpdates({ manual: true });
    });

    if (!checkResultPromiseValue) {
      throw new Error('expected check result');
    }
    expect(ownerSensitiveFetch).toHaveBeenCalledTimes(1);
    expect(result.current.lastError).toBeNull();
    expect(checkResultPromiseValue.updateAvailable).toBe(true);
    expect(result.current.latestManifest?.versionCode).toBe(1011569);
  });

  it('exposes relay manifest injection without app-layer URL derivation', async () => {
    globalThis.localStorage.setItem('zterm:app-update-settings', JSON.stringify({
      manifestUrl: 'http://100.66.1.82:3333/updates/latest.json',
      manifestSource: 'server-connected',
      autoCheckOnLaunch: false,
      ignoreUntilManualCheck: false,
    }));

    vi.stubGlobal('fetch', vi.fn() as unknown as typeof fetch);

    const { useAppUpdate } = await import('./useAppUpdate');
    const { result } = renderHook(() => useAppUpdate());

    await waitFor(() => expect(result.current.runtimeVersionCode).toBe(1011491));

    await act(async () => {
      result.current.applyRelayManifestSource('wss://relay.codewhisper.cc:18443/relay/ws/host?token=abc');
    });

    expect(result.current.preferences.manifestUrl).toBe('https://relay.codewhisper.cc:18443/relay/updates/latest.json');
    expect(result.current.preferences.manifestSource).toBe('relay-injected');
    expect(JSON.parse(globalThis.localStorage.getItem('zterm:app-update-settings') || '{}')).toMatchObject({
      manifestUrl: 'https://relay.codewhisper.cc:18443/relay/updates/latest.json',
      manifestSource: 'relay-injected',
    });
  });

  it('returns update preference persistence failure to the caller', async () => {
    vi.stubGlobal('localStorage', {
      getItem: () => null,
      setItem: () => {
        throw new Error('update storage failed');
      },
      removeItem: () => undefined,
    });
    vi.stubGlobal('fetch', vi.fn() as unknown as typeof fetch);

    const { useAppUpdate } = await import('./useAppUpdate');
    const { result } = renderHook(() => useAppUpdate());
    await waitFor(() => expect(result.current.runtimeVersionCode).toBe(1011491));

    let saveResult: any;
    await act(async () => {
      saveResult = result.current.setPreferences((current) => ({
        ...current,
        manifestUrl: 'https://updates.example.test/latest.json',
      }));
    });

    expect(saveResult).toMatchObject({ ok: false });
    expect(result.current.preferences.manifestUrl).toBe('');
  });

  it('restores a staged ready package on startup to prompt the user for upgrade choice', async () => {
    const { AppUpdatePlugin } = await import('../plugins/AppUpdatePlugin');
    vi.mocked(AppUpdatePlugin.getBackgroundDownloadState).mockResolvedValueOnce({
      status: 'ready',
      versionCode: 1011600,
      versionName: '0.1.1.1600',
      downloadedBytes: 1000,
      totalBytes: 1000,
      percent: 100,
      stagedFromDisk: true,
      filePath: '/cache/updates/apk-abc.apk',
      sha256: 'abc123',
    });

    const { useAppUpdate } = await import('./useAppUpdate');
    const { result } = renderHook(() => useAppUpdate());
    await waitFor(() => expect(result.current.readyUpdatePromptVisible).toBe(true));
    expect(result.current.backgroundDownload.versionCode).toBe(1011600);
  });

  it('checks periodically every 30 min, downloads silently without modal, and prompts only for manual ready completion', async () => {
    vi.useFakeTimers();
    try {
      globalThis.localStorage.setItem('zterm:app-update-settings', JSON.stringify({
        manifestUrl: 'https://example.com/updates/latest.json',
        autoCheckOnLaunch: true,
        ignoreUntilManualCheck: false,
      }));
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          versionName: '0.1.1.1601',
          versionCode: 1011601,
          buildNumber: 1601,
          apkUrl: 'zterm-0.1.1.1601.apk',
          sha256: 'def456',
          notes: [],
        }),
      }) as typeof fetch);

      const { AppUpdatePlugin } = await import('../plugins/AppUpdatePlugin');
      let progressListener: ((event: any) => void) | null = null;
      vi.mocked(AppUpdatePlugin.addListener!).mockImplementation(async (_name, fn) => {
        progressListener = fn;
        return { remove: async () => undefined };
      });
      vi.mocked(AppUpdatePlugin.startBackgroundDownload).mockResolvedValue({ started: true });

      const { useAppUpdate } = await import('./useAppUpdate');
      const { result } = renderHook(() => useAppUpdate());
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(AppUpdatePlugin.startBackgroundDownload).toHaveBeenCalledWith(expect.objectContaining({
        expectedVersionCode: 1011601,
        silent: true,
      }));
      expect(result.current.availableManifest).toBeNull();

      // Silent completion stages for next startup without interrupting the active session.
      act(() => {
        progressListener?.({
          status: 'ready',
          versionCode: 1011601,
          versionName: '0.1.1.1601',
          downloadedBytes: 500,
          totalBytes: 500,
          percent: 100,
          silent: true,
          filePath: '/cache/updates/apk-def.apk',
          sha256: 'def456',
        });
      });
      expect(result.current.readyUpdatePromptVisible).toBe(false);

      // Advance 30 minutes to confirm periodic background check runs cleanly (no re-download since staged).
      await act(async () => {
        vi.advanceTimersByTime(30 * 60 * 1000);
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(vi.mocked(globalThis.fetch).mock.calls.length).toBeGreaterThanOrEqual(2);
      expect(AppUpdatePlugin.startBackgroundDownload).toHaveBeenCalledTimes(1);

      // Manual download completion prompts immediately.
      act(() => {
        progressListener?.({
          status: 'ready',
          versionCode: 1011601,
          versionName: '0.1.1.1601',
          downloadedBytes: 500,
          totalBytes: 500,
          percent: 100,
          silent: false,
          filePath: '/cache/updates/apk-def.apk',
          sha256: 'def456',
        });
      });
      expect(result.current.readyUpdatePromptVisible).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('dismisses availableManifest immediately on startBackgroundUpdate and keeps it suppressed while downloading', async () => {
    const manifest = {
      versionName: '0.1.1.1602',
      versionCode: 1011602,
      buildNumber: 1602,
      apkUrl: 'zterm-0.1.1.1602.apk',
      sha256: 'abc999',
      notes: [],
    };
    globalThis.localStorage.setItem('zterm:app-update-settings', JSON.stringify({
      manifestUrl: 'https://example.com/updates/latest.json',
      autoCheckOnLaunch: false,
      ignoreUntilManualCheck: false,
    }));
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true,
      json: async () => manifest,
    }) as typeof fetch);

    const { AppUpdatePlugin } = await import('../plugins/AppUpdatePlugin');
    let progressListener: ((event: any) => void) | null = null;
    vi.mocked(AppUpdatePlugin.addListener!).mockImplementation(async (_name, fn) => {
      progressListener = fn;
      return { remove: async () => undefined };
    });
    vi.mocked(AppUpdatePlugin.startBackgroundDownload).mockResolvedValue({ started: true });

    const { useAppUpdate } = await import('./useAppUpdate');
    const { result } = renderHook(() => useAppUpdate());
    await act(async () => {
      await result.current.checkForUpdates({ manual: true });
    });
    expect(result.current.availableManifest?.versionCode).toBe(1011602);

    await act(async () => {
      await result.current.startBackgroundUpdate(result.current.availableManifest);
    });
    expect(result.current.availableManifest).toBeNull();
    expect(result.current.backgroundDownload.status).toBe('downloading');

    // Even if a manifest check resolves while downloading the same version, modal stays closed.
    await act(async () => {
      await result.current.checkForUpdates({ manual: true });
      progressListener?.({
        status: 'downloading',
        versionCode: 1011602,
        versionName: '0.1.1.1602',
        downloadedBytes: 200,
        totalBytes: 1000,
        percent: 20,
        silent: false,
      });
    });
    expect(result.current.availableManifest).toBeNull();
  });

});
