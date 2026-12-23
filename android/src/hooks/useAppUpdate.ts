// @policy-table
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
import {
  APP_UPDATE_PERIODIC_CHECK_INTERVAL_MS,
  decideAppUpdateDeliveryAction,
  decideAppUpdateDownloadCompletionAction,
  deriveAppUpdateProjection,
} from '@zterm/shared';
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
  const [readyPromptRequested, setReadyPromptRequested] = useState(false);
  const backgroundDownloadRef = useRef<UpdateDownloadProgressEvent>(backgroundDownload);
  backgroundDownloadRef.current = backgroundDownload;
  const lastBgManifestRef = useRef<AppUpdateManifest | null>(null);

  useEffect(() => {
    runtimeRef.current.restorePreferences();
    syncSnapshot();
  }, [syncSnapshot]);

  useEffect(() => {
return (!isNativeAppUpdateSupported()) ? (() => {
      return undefined;
    })() : (() => {
let disposed = false;
let listenerHandle: { remove: () => Promise<void> } | null = null;
void AppUpdatePlugin.getBackgroundDownloadState?.()
      .then((state) => {
        ((!disposed && state && state.status) ? (() => {
          setBackgroundDownload(state);
          backgroundDownloadRef.current = state;
          const prefs = runtimeRef.current.getSnapshot().preferences;
          const stagedVersion = state.versionCode ?? 0;
          const suppressed =
            prefs.ignoreUntilManualCheck || prefs.skippedVersionCode === stagedVersion;
          ((state.status === 'ready'
            && Boolean(state.filePath)
            && stagedVersion > APP_VERSION_CODE
            && decideAppUpdateDeliveryAction({
              trigger: 'startup',
              suppressed,
              hasStagedReadyPackage: true,
              updateAvailable: true,
              alreadyDownloading: false,
            }) === 'prompt-staged-upgrade') ? (() => {
            setReadyPromptRequested(true);
            setReadyPromptDismissedVersion(null);
          })() : undefined);
        })() : undefined);
      })
      .catch((err) => { console.warn('[useAppUpdate] native update bridge error:', err); });
((typeof AppUpdatePlugin.addListener === 'function') ? (() => {
      void AppUpdatePlugin.addListener('updateDownloadProgress', (event) => {
        ((!disposed && event && event.status) ? (() => {
          setBackgroundDownload(event);
          backgroundDownloadRef.current = event;
          ((event.status === 'ready') ? (() => {
            ((decideAppUpdateDownloadCompletionAction(Boolean(event.silent)) === 'prompt-install-immediately') ? (() => {
              setReadyPromptRequested(true);
              setReadyPromptDismissedVersion(null);
            })() : undefined);
          })() : undefined);
        })() : undefined);
      })
        .then((handle) => {
          ((disposed) ? (() => {
            void handle.remove();
          })() : (() => {
            listenerHandle = handle;
          })());
        })
        .catch((err) => { console.warn('[useAppUpdate] native update bridge error:', err); });
    })() : undefined);
return () => {
      disposed = true;
      void listenerHandle?.remove();
    };
})();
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

  const startSilentBackgroundDownload = useCallback(async (manifest: AppUpdateManifest) => {
return (!manifest.apkUrl
      || !isNativeAppUpdateSupported()
      || typeof AppUpdatePlugin.startBackgroundDownload !== 'function') ? (() => {
      return false;
    })() : (async () => {
lastBgManifestRef.current = manifest;
try {
      await AppUpdatePlugin.startBackgroundDownload({
        url: manifest.apkUrl,
        sha256: manifest.sha256,
        expectedPackageName: APP_PACKAGE_NAME,
        expectedVersionCode: manifest.versionCode,
        expectedVersionName: manifest.versionName,
        silent: true,
      });
      return true;
    } catch (error) {
      console.warn('[useAppUpdate] silent background download failed:', error);
      return false;
    }
})();
}, []);

  const startBackgroundUpdate = useCallback(async (manifest?: AppUpdateManifest | null) => {
const target = manifest || snapshot.availableManifest || snapshot.latestManifest || lastBgManifestRef.current;
return (!target || !target.apkUrl) ? (() => {
      return false;
    })() : (async () => {
lastBgManifestRef.current = target;
runtimeRef.current.dismissAvailableManifest();
syncSnapshot();
return (!isNativeAppUpdateSupported() || typeof AppUpdatePlugin.startBackgroundDownload !== 'function') ? (() => {
      return startUpdate(target);
    })() : (async () => {
setReadyPromptDismissedVersion(null);
setReadyPromptRequested(true);
setBackgroundDownload((prev) => ({
      ...prev,
      status: 'downloading',
      versionCode: target.versionCode,
      versionName: target.versionName,
      silent: false,
      error: undefined,
    }));
try {
      await AppUpdatePlugin.startBackgroundDownload({
        url: target.apkUrl,
        sha256: target.sha256,
        expectedPackageName: APP_PACKAGE_NAME,
        expectedVersionCode: target.versionCode,
        expectedVersionName: target.versionName,
        silent: false,
      });
      return true;
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      setBackgroundDownload((prev) => ({ ...prev, status: 'error', error: msg }));
      return false;
    }
})();
})();
}, [snapshot.availableManifest, snapshot.latestManifest, startUpdate, syncSnapshot]);

  const installReadyUpdate = useCallback(async () => {
return (!isNativeAppUpdateSupported() || typeof AppUpdatePlugin.installDownloadedApk !== 'function') ? (() => {
      return false;
    })() : (async () => {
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
})();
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
return (!snapshot.preferences.autoCheckOnLaunch || !snapshot.preferences.manifestUrl.trim()) ? (() => {
      return undefined;
    })() : (() => {
const runBackgroundCycle = async (trigger: 'startup' | 'periodic-background') => {
      const res = await checkForUpdates({ manual: false, silentBackground: true });
      const currentBg = backgroundDownloadRef.current;
      const manifestVersionCode = res.manifest?.versionCode ?? 0;
      const hasStagedReadyPackage =
        currentBg.status === 'ready'
        && Boolean(currentBg.filePath)
        && (currentBg.versionCode ?? 0) >= manifestVersionCode
        && manifestVersionCode > APP_VERSION_CODE;
      const alreadyDownloading =
        currentBg.status === 'downloading' || currentBg.status === 'verifying';
      const action = decideAppUpdateDeliveryAction({
        trigger,
        suppressed: res.suppressedReason !== 'none',
        hasStagedReadyPackage,
        updateAvailable: res.updateAvailable,
        alreadyDownloading,
      });
      ((action === 'silent-background-download' && res.manifest?.apkUrl) ? (() => {
        void startSilentBackgroundDownload(res.manifest);
      })() : (() => { ((trigger === 'startup' && action === 'prompt-staged-upgrade') ? (() => {
        setReadyPromptRequested(true);
        setReadyPromptDismissedVersion(null);
      })() : undefined); })());
    };
((!didAutoCheckRef.current) ? (() => {
      didAutoCheckRef.current = true;
      void runBackgroundCycle('startup');
    })() : undefined);
const timer = window.setInterval(() => {
      void runBackgroundCycle('periodic-background');
    }, APP_UPDATE_PERIODIC_CHECK_INTERVAL_MS);
return () => {
      window.clearInterval(timer);
    };
})();
}, [
    checkForUpdates,
    snapshot.preferences.autoCheckOnLaunch,
    snapshot.preferences.manifestUrl,
    startSilentBackgroundDownload,
  ]);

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
      readyPromptRequested
      && backgroundDownload.status === 'ready'
      && Boolean(backgroundDownload.filePath)
      && (backgroundDownload.versionCode ?? 0) > APP_VERSION_CODE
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
    readyPromptRequested,
    readyPromptDismissedVersion,
    snapshot.rollbackBackup,
    snapshot.isBackingUp,
    snapshot.isRollingBack,
    snapshot.rollbackToPreviousEntry,
    rollbackToPreviousVersion,
  ]);
}
