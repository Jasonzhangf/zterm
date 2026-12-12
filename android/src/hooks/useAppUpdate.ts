import { useCallback, useEffect, useMemo, useRef, useState, type MutableRefObject } from 'react';
import { APP_PACKAGE_NAME, APP_VERSION_CODE } from '../lib/app-version';
import { getBrowserStorage } from '../lib/browser-storage';
import {
  type AppUpdateCheckResult,
  type AppUpdateManifestCandidate,
  type AppUpdateManifest,
  type AppUpdatePreferences,
  type AppUpdateRouteSnapshot,
} from '../lib/app-update';
import {
  createAppUpdateRuntime,
  projectAndroidAppUpdateButtonView,
  type AppUpdatePreferencesWriteResult,
  type AppUpdateRuntimeSnapshot,
  type AppUpdateStage,
  type AppUpdateCheckOptions,
} from '../lib/app-update-runtime';
import { deriveAppUpdateProjection } from '@zterm/shared';
import {
  AppUpdatePlugin,
  isNativeAppUpdateSupported,
  type UpdateDownloadProgressEvent,
} from '../plugins/AppUpdatePlugin';

function useAppUpdateSnapshot(
  runtimeRef: MutableRefObject<ReturnType<typeof createAppUpdateRuntime>>,
) {
  const [snapshot, setSnapshot] = useState<AppUpdateRuntimeSnapshot>(() => runtimeRef.current.getSnapshot());

  const syncSnapshot = useCallback(() => {
    setSnapshot(runtimeRef.current.getSnapshot());
  }, [runtimeRef]);

  return { snapshot, syncSnapshot };
}

export { type AppUpdateStage };

export interface UseAppUpdateOptions {
  getActiveSessionRoute?: () => AppUpdateRouteSnapshot | undefined;
  getManifestCandidates?: () => AppUpdateManifestCandidate[];
}

export function useAppUpdate(options: UseAppUpdateOptions = {}) {
  const runtimeRef = useRef(createAppUpdateRuntime({
    storage: getBrowserStorage(),
    fetchFn: (...args) => globalThis.fetch(...args),
    now: () => Date.now(),
    runtimeVersionCode: APP_VERSION_CODE,
    packageName: APP_PACKAGE_NAME,
    isNativeSupported: isNativeAppUpdateSupported,
    canRequestPackageInstalls: () => AppUpdatePlugin.canRequestPackageInstalls(),
    openInstallPermissionSettings: () => AppUpdatePlugin.openInstallPermissionSettings(),
    downloadAndInstall: (options) => AppUpdatePlugin.downloadAndInstall(options),
    backupCurrentApk: () => AppUpdatePlugin.backupCurrentApk(),
    rollbackToBackup: (options) => AppUpdatePlugin.rollbackToBackup(options),
    getRollbackBackupInfo: () => AppUpdatePlugin.getRollbackBackupInfo(),
    downloadRollbackApk: (options) => AppUpdatePlugin.downloadRollbackApk(options),
    getRollbackApkBaseInfo: () => AppUpdatePlugin.getRollbackApkBaseInfo(),
    onError: (phase, error) => {
      const prefix = phase === 'restore-preferences'
        ? '[useAppUpdate] Failed to restore preferences:'
        : '[useAppUpdate] Failed to persist preferences:';
      console.error(prefix, error);
    },
  }));
  const { snapshot, syncSnapshot } = useAppUpdateSnapshot(runtimeRef);
  const didAutoCheckRef = useRef(false);
  const [backgroundDownload, setBackgroundDownload] = useState<UpdateDownloadProgressEvent>({
    status: 'idle',
    downloadedBytes: 0,
    totalBytes: 0,
    percent: 0,
  });
  const [readyPromptDismissedVersion, setReadyPromptDismissedVersion] = useState<number | null>(null);
  const lastBgManifestRef = useRef<AppUpdateManifest | null>(null);

  useEffect(() => {
    runtimeRef.current.restorePreferences();
    syncSnapshot();
  }, [syncSnapshot]);

  useEffect(() => {
    if (!isNativeAppUpdateSupported()) {
      return undefined;
    }
    let disposed = false;
    let listenerHandle: { remove: () => Promise<void> } | null = null;
    void AppUpdatePlugin.getBackgroundDownloadState?.()
      .then((state) => {
        if (!disposed && state && state.status) {
          setBackgroundDownload(state);
        }
      })
      .catch((err) => { console.warn('[useAppUpdate] native update bridge error:', err); });
    if (typeof AppUpdatePlugin.addListener === 'function') {
      void AppUpdatePlugin.addListener('updateDownloadProgress', (event) => {
        if (!disposed && event && event.status) {
          setBackgroundDownload(event);
          if (event.status === 'ready') {
            setReadyPromptDismissedVersion(null);
          }
        }
      })
        .then((handle) => {
          if (disposed) {
            void handle.remove();
          } else {
            listenerHandle = handle;
          }
        })
        .catch((err) => { console.warn('[useAppUpdate] native update bridge error:', err); });
    }
    return () => {
      disposed = true;
      void listenerHandle?.remove();
    };
  }, []);

  const setPreferences = useCallback(
    (next: AppUpdatePreferences | ((current: AppUpdatePreferences) => AppUpdatePreferences)) => {
      const result: AppUpdatePreferencesWriteResult = runtimeRef.current.setPreferences(next);
      syncSnapshot();
      return result;
    },
    [syncSnapshot],
  );

  const applyRelayManifestSource = useCallback((wsHostUrl: string) => {
    runtimeRef.current.applyRelayManifestSource(wsHostUrl);
    syncSnapshot();
  }, [syncSnapshot]);

  const checkForUpdates = useCallback(async (checkOptions?: AppUpdateCheckOptions): Promise<AppUpdateCheckResult> => {
    const result = await runtimeRef.current.checkForUpdates({
      ...checkOptions,
      activeSessionRoute: checkOptions?.activeSessionRoute || options.getActiveSessionRoute?.(),
      manifestCandidates: checkOptions?.manifestCandidates || options.getManifestCandidates?.(),
    });
    syncSnapshot();
    return result;
  }, [options, syncSnapshot]);

  const dismissAvailableManifest = useCallback(() => {
    runtimeRef.current.dismissAvailableManifest();
    syncSnapshot();
  }, [syncSnapshot]);

  const skipCurrentVersion = useCallback((manifest: AppUpdateManifest | null) => {
    runtimeRef.current.skipCurrentVersion(manifest);
    syncSnapshot();
  }, [syncSnapshot]);

  const ignoreUntilManualCheck = useCallback(() => {
    runtimeRef.current.ignoreUntilManualCheck();
    syncSnapshot();
  }, [syncSnapshot]);

  const resetIgnorePolicy = useCallback(() => {
    runtimeRef.current.resetIgnorePolicy();
    syncSnapshot();
  }, [syncSnapshot]);

  const startUpdate = useCallback(async (manifest?: AppUpdateManifest | null) => {
    const result = await runtimeRef.current.startUpdate(manifest);
    syncSnapshot();
    return result;
  }, [syncSnapshot]);

  const startBackgroundUpdate = useCallback(async (manifest?: AppUpdateManifest | null) => {
    const target = manifest || snapshot.availableManifest || snapshot.latestManifest || lastBgManifestRef.current;
    if (!target || !target.apkUrl) {
      return false;
    }
    lastBgManifestRef.current = target;
    runtimeRef.current.dismissAvailableManifest();
    syncSnapshot();
    if (!isNativeAppUpdateSupported() || typeof AppUpdatePlugin.startBackgroundDownload !== 'function') {
      return startUpdate(target);
    }
    setReadyPromptDismissedVersion(null);
    setBackgroundDownload((prev) => ({
      ...prev,
      status: 'downloading',
      versionCode: target.versionCode,
      versionName: target.versionName,
      error: undefined,
    }));
    try {
      await AppUpdatePlugin.startBackgroundDownload({
        url: target.apkUrl,
        sha256: target.sha256,
        expectedPackageName: APP_PACKAGE_NAME,
        expectedVersionCode: target.versionCode,
        expectedVersionName: target.versionName,
      });
      return true;
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      setBackgroundDownload((prev) => ({ ...prev, status: 'error', error: msg }));
      return false;
    }
  }, [snapshot.availableManifest, snapshot.latestManifest, startUpdate, syncSnapshot]);

  const installReadyUpdate = useCallback(async () => {
    if (!isNativeAppUpdateSupported() || typeof AppUpdatePlugin.installDownloadedApk !== 'function') {
      return false;
    }
    try {
      await AppUpdatePlugin.installDownloadedApk({
        filePath: backgroundDownload.filePath,
        sha256: backgroundDownload.sha256,
      });
      return true;
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      setBackgroundDownload((prev) => ({ ...prev, status: 'error', error: msg }));
      return false;
    }
  }, [backgroundDownload.filePath, backgroundDownload.sha256]);

  const dismissReadyUpdate = useCallback(() => {
    setReadyPromptDismissedVersion(backgroundDownload.versionCode ?? -1);
  }, [backgroundDownload.versionCode]);

  const rollbackToPreviousVersion = useCallback(async () => {
    const result = await runtimeRef.current.rollbackToPreviousVersion();
    syncSnapshot();
    return result;
  }, [syncSnapshot]);

  const projection = deriveAppUpdateProjection({
    preferences: snapshot.preferences,
    latestManifest: snapshot.latestManifest,
    availableManifest: snapshot.availableManifest,
    checking: snapshot.checking,
    installing: snapshot.installing,
    lastError: snapshot.lastError,
    updateStage: snapshot.updateStage,
    runtimeVersionCode: snapshot.runtimeVersionCode,
  });

  useEffect(() => {
    if (didAutoCheckRef.current) {
      return;
    }
    if (!snapshot.preferences.autoCheckOnLaunch || !snapshot.preferences.manifestUrl.trim()) {
      return;
    }

    didAutoCheckRef.current = true;
    void checkForUpdates();
  }, [checkForUpdates, snapshot.preferences.autoCheckOnLaunch, snapshot.preferences.manifestUrl]);

  return useMemo(() => ({
    preferences: projection.preferences,
    runtimeVersionCode: projection.runtimeVersionCode,
    latestManifest: projection.latestManifest,
    availableManifest: projection.availableManifest,
    checking: projection.checking,
    installing: projection.installing,
    lastError: projection.lastError,
    updateStage: projection.updateStage,
    rollbackBackup: snapshot.rollbackBackup,
    isBackingUp: snapshot.isBackingUp,
    isRollingBack: snapshot.isRollingBack,
    rollbackToPreviousEntry: snapshot.rollbackToPreviousEntry,
    hasNewVersion: projection.hasNewVersion,
    otaButtonView: projectAndroidAppUpdateButtonView({
      ...projection,
      updateStage: projection.updateStage as AppUpdateStage,
    }),
    hasUpdateIgnorePolicy: projection.hasUpdateIgnorePolicy,
    updateManifestUrlConfigured: projection.updateManifestUrlConfigured,
    setPreferences,
    applyRelayManifestSource,
    checkForUpdates,
    dismissAvailableManifest,
    skipCurrentVersion,
    ignoreUntilManualCheck,
    resetIgnorePolicy,
    startUpdate,
    startBackgroundUpdate,
    installReadyUpdate,
    dismissReadyUpdate,
    backgroundDownload,
    readyUpdatePromptVisible:
      backgroundDownload.status === 'ready'
      && Boolean(backgroundDownload.filePath)
      && readyPromptDismissedVersion !== (backgroundDownload.versionCode ?? -1),
    rollbackToPreviousVersion,
  }), [
    projection.preferences,
    projection.runtimeVersionCode,
    projection.latestManifest,
    projection.availableManifest,
    projection.checking,
    projection.installing,
    projection.lastError,
    projection.updateStage,
    projection.hasNewVersion,
    projection.hasUpdateIgnorePolicy,
    projection.updateManifestUrlConfigured,
    setPreferences,
    applyRelayManifestSource,
    checkForUpdates,
    dismissAvailableManifest,
    skipCurrentVersion,
    ignoreUntilManualCheck,
    resetIgnorePolicy,
    startUpdate,
    startBackgroundUpdate,
    installReadyUpdate,
    dismissReadyUpdate,
    backgroundDownload,
    readyPromptDismissedVersion,
    snapshot.rollbackBackup,
    snapshot.isBackingUp,
    snapshot.isRollingBack,
    snapshot.rollbackToPreviousEntry,
    rollbackToPreviousVersion,
  ]);
}
