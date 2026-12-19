import {
  applyAppUpdateOtaEvent,
  createInitialAppUpdateOtaMemory,
  enabledAppUpdateOtaOperations,
  projectOtaButtonView,
  type AppUpdateOtaMemory,
  type AppUpdateOtaState,
  type EnabledAppUpdateOtaOp,
  type OtaButtonView,
} from '@zterm/shared';
import type { BrowserStorageLike } from './browser-storage';
import { DEFAULT_BRIDGE_PORT } from './mobile-config';
import {
  APP_UPDATE_STORAGE_KEY,
  DEFAULT_APP_UPDATE_PREFERENCES,
  DEFAULT_APP_UPDATE_INSTALL_CONTEXT,
  normalizeAppUpdateManifest,
  normalizeAppUpdatePreferences,
  shouldSuppressUpdatePrompt,
  type AppUpdateCheckResult,
  type AppUpdateManifestCandidate,
  type AppUpdateInstallContext,
  type AppUpdateManifest,
  type AppUpdatePreferences,
  type AppUpdateRouteSnapshot,
  type AppUpdateRollbackBackup,
  type AppUpdateRollbackEntry,
} from './app-update';
import {
  buildRelayInjectedAppUpdatePreferences,
  pickPreferredTailscaleManifestCandidate,
} from './app-update-relay-manifest';
import { runDagpipePhase7Update } from './dagpipe-native-client';
import type { DownloadAndInstallOptions } from '../plugins/AppUpdatePlugin';
import {
  APP_UPDATE_CANDIDATE_PRIORITY_CHIPS,
  APP_UPDATE_CANDIDATE_PRIORITY_TABLE,
  APP_UPDATE_CHECK_PROJECTION_CHIPS,
  APP_UPDATE_CHECK_PROJECTION_TABLE,
  APP_UPDATE_OTA_STATE_RESOLVE_CHIPS,
  APP_UPDATE_OTA_STATE_TABLE,
  APP_UPDATE_ROUTE_MANIFEST_CHIPS,
  APP_UPDATE_ROUTE_MANIFEST_TABLE,
} from './app-update-chips';

export type AppUpdateStage =
  | 'idle'
  | 'checking-manifest'
  | 'awaiting-install-target'
  | 'refreshing-manifest'
  | 'validating-native-support'
  | 'checking-install-permission'
  | 'awaiting-install-permission'
  | 'downloading-and-installing'
  | 'completed'
  | 'failed';

export const APP_UPDATE_STAGE_TO_OTA_STATE: Readonly<Record<AppUpdateStage, AppUpdateOtaState>> = {
  idle: 'IDLE',
  'checking-manifest': 'CHECKING',
  'refreshing-manifest': 'CHECKING',
  'awaiting-install-target': 'UPDATE_AVAILABLE',
  'validating-native-support': 'DOWNLOADING',
  'checking-install-permission': 'DOWNLOADING',
  'awaiting-install-permission': 'UPDATE_AVAILABLE',
  'downloading-and-installing': 'DOWNLOADING',
  completed: 'UP_TO_DATE',
  failed: 'ERROR',
};

export function resolveAndroidAppUpdateOtaState(
  snapshot: Pick<AppUpdateRuntimeSnapshot, 'updateStage' | 'availableManifest' | 'checking' | 'installing'>,
): AppUpdateOtaState {
  return APP_UPDATE_OTA_STATE_RESOLVE_CHIPS.run(APP_UPDATE_OTA_STATE_TABLE, {
    installing: snapshot.installing,
    checking: snapshot.checking,
    stageOtaState: APP_UPDATE_STAGE_TO_OTA_STATE[snapshot.updateStage],
    hasAvailableManifest: snapshot.availableManifest !== null,
  }).otaState;
}

export function foldAndroidAppUpdateOtaMemory(
  snapshot: Pick<AppUpdateRuntimeSnapshot, 'updateStage' | 'availableManifest' | 'checking' | 'installing'> & {
    lastError?: string | null;
    runtimeVersionCode?: number;
  },
): AppUpdateOtaMemory {
  const ctx = { nowMs: 0 };
  const currentVersion = snapshot.runtimeVersionCode ? String(snapshot.runtimeVersionCode) : '';
  let mem = createInitialAppUpdateOtaMemory(currentVersion, 0);
  const targetState = resolveAndroidAppUpdateOtaState(snapshot);
  if (targetState === 'IDLE') {
    return mem;
  }
  mem = applyAppUpdateOtaEvent(mem, { type: 'CHECK_START' }, ctx).memory;
  if (targetState === 'CHECKING') {
    return mem;
  }
  if (targetState === 'UP_TO_DATE') {
    return applyAppUpdateOtaEvent(mem, { type: 'CHECK_UP_TO_DATE' }, ctx).memory;
  }
  if (targetState === 'ERROR') {
    return applyAppUpdateOtaEvent(mem, { type: 'FAIL', message: snapshot.lastError || '检查更新失败' }, ctx).memory;
  }
  const manifest = snapshot.availableManifest;
  if (!manifest?.apkUrl) {
    return applyAppUpdateOtaEvent(mem, { type: 'CHECK_UP_TO_DATE' }, ctx).memory;
  }
  mem = applyAppUpdateOtaEvent(
    mem,
    {
      type: 'CHECK_AVAILABLE',
      versionName: manifest.versionName || '',
      versionCode: manifest.versionCode,
      packageUrl: manifest.apkUrl,
    },
    ctx,
  ).memory;
  if (targetState === 'UPDATE_AVAILABLE') {
    return mem;
  }
  return applyAppUpdateOtaEvent(mem, { type: 'DOWNLOAD_START' }, ctx).memory;
}

export function getAndroidAppUpdateEnabledOps(
  snapshot: Pick<AppUpdateRuntimeSnapshot, 'updateStage' | 'availableManifest' | 'checking' | 'installing'>,
): EnabledAppUpdateOtaOp[] {
  return enabledAppUpdateOtaOperations(foldAndroidAppUpdateOtaMemory(snapshot));
}

export function projectAndroidAppUpdateButtonView(
  snapshot: Pick<AppUpdateRuntimeSnapshot, 'updateStage' | 'availableManifest' | 'checking' | 'installing' | 'lastError' | 'runtimeVersionCode'>,
): OtaButtonView {
  return projectOtaButtonView(foldAndroidAppUpdateOtaMemory(snapshot));
}

export interface AppUpdateRuntimeSnapshot {
  preferences: AppUpdatePreferences;
  latestManifest: AppUpdateManifest | null;
  availableManifest: AppUpdateManifest | null;
  checking: boolean;
  installing: boolean;
  lastError: string | null;
  updateStage: AppUpdateStage;
  runtimeVersionCode: number;
  rollbackBackup: AppUpdateRollbackBackup | null;
  rollbackToPreviousEntry: AppUpdateRollbackEntry | null;
  isBackingUp: boolean;
  isRollingBack: boolean;
  lastInstallContext: AppUpdateInstallContext | null;
  activeManifestUrl: string;
}

export interface AppUpdateRuntimeDeps {
  storage: BrowserStorageLike | null;
  fetchFn: typeof fetch;
  now: () => number;
  runtimeVersionCode: number;
  packageName: string;
  isNativeSupported: () => boolean;
  canRequestPackageInstalls: () => Promise<{ allowed: boolean }>;
  openInstallPermissionSettings: () => Promise<void>;
  downloadAndInstall: (options: DownloadAndInstallOptions) => Promise<unknown>;
  backupCurrentApk: () => Promise<AppUpdateRollbackBackup>;
  rollbackToBackup: (options: { filePath: string; sha256?: string }) => Promise<void>;
  getRollbackBackupInfo: () => Promise<AppUpdateRollbackBackup | null>;
  downloadRollbackApk: (options: DownloadAndInstallOptions) => Promise<{
    filePath: string;
    sha256: string;
    versionCode: number;
    versionName: string;
    packageName?: string;
  }>;
  getRollbackApkBaseInfo: () => Promise<{ baseVersionCode: number; baseVersionName: string } | null>;
  onError?: (phase: 'restore-preferences' | 'persist-preferences', error: unknown) => void;
}

export type AppUpdatePreferencesWriteResult =
  | {
      ok: true;
      preferences: AppUpdatePreferences;
      persistedKeys: string[];
    }
  | {
      ok: false;
      error: unknown;
      persistedKeys: string[];
    };

export interface AppUpdateCheckOptions {
  manual?: boolean;
  silentBackground?: boolean;
  manifestUrlOverride?: string;
  activeSessionRoute?: AppUpdateRouteSnapshot;
  manifestCandidates?: AppUpdateManifestCandidate[];
}

function createDefaultSnapshot(runtimeVersionCode: number): AppUpdateRuntimeSnapshot {
  return {
    preferences: DEFAULT_APP_UPDATE_PREFERENCES,
    latestManifest: null,
    availableManifest: null,
    checking: false,
    installing: false,
    lastError: null,
    updateStage: 'idle',
    runtimeVersionCode,
    rollbackBackup: null,
    rollbackToPreviousEntry: null,
    isBackingUp: false,
    isRollingBack: false,
    lastInstallContext: null,
    activeManifestUrl: '',
  };
}

function persistPreferences(
  storage: BrowserStorageLike | null,
  preferences: AppUpdatePreferences,
  onError?: (phase: 'restore-preferences' | 'persist-preferences', error: unknown) => void,
) : AppUpdatePreferencesWriteResult {
  if (!storage) {
    const error = new Error('应用更新偏好持久化不可用');
    onError?.('persist-preferences', error);
    return {
      ok: false,
      error,
      persistedKeys: [],
    };
  }
  try {
    storage.setItem(APP_UPDATE_STORAGE_KEY, JSON.stringify(preferences));
    return {
      ok: true,
      preferences,
      persistedKeys: [APP_UPDATE_STORAGE_KEY],
    };
  } catch (error) {
    onError?.('persist-preferences', error);
    return {
      ok: false,
      error,
      persistedKeys: [],
    };
  }
}

function routeEndpointKey(endpoint: string) {
  const raw = endpoint.trim();
  if (!raw || raw.startsWith('relay:') || raw.startsWith('rtc-')) {
    return '';
  }
  try {
    const parsed = raw.includes('://') ? new URL(raw) : new URL(`ws://${raw}`);
    return `${parsed.hostname.toLowerCase()}:${parsed.port || String(DEFAULT_BRIDGE_PORT)}`;
  } catch {
    return raw.toLowerCase();
  }
}

function manifestEndpointKey(manifestUrl: string) {
  try {
    const parsed = new URL(manifestUrl);
    return `${parsed.hostname.toLowerCase()}:${parsed.port || (parsed.protocol === 'https:' ? '443' : '80')}`;
  } catch {
    return '';
  }
}

function classifyManifestCandidate(candidate: AppUpdateManifestCandidate) {
  return APP_UPDATE_CANDIDATE_PRIORITY_CHIPS.run(
    APP_UPDATE_CANDIDATE_PRIORITY_TABLE,
    {
      manifestUrl: candidate.manifestUrl,
      manifestSource: candidate.manifestSource,
    },
  ).rank;
}

function resolveRouteAwareManifestUrl(
  preferences: AppUpdatePreferences,
  route: AppUpdateRouteSnapshot | undefined,
  candidates: AppUpdateManifestCandidate[] | undefined,
) {
  const persistedUrl = preferences.manifestUrl.trim();
  const tailscaleCandidateUrl =
    pickPreferredTailscaleManifestCandidate(candidates)?.manifestUrl.trim() || '';
  const relayCandidateUrl =
    candidates?.find((candidate) => candidate.manifestSource === 'relay-injected')?.manifestUrl.trim()
    || '';
  const endpointKey = route ? routeEndpointKey(route.resolvedEndpoint || '') : '';
  const exactEndpointCandidateUrl =
    endpointKey && candidates?.length
      ? candidates.find((candidate) => manifestEndpointKey(candidate.manifestUrl) === endpointKey)?.manifestUrl.trim()
        || ''
      : '';
  return APP_UPDATE_ROUTE_MANIFEST_CHIPS.run(APP_UPDATE_ROUTE_MANIFEST_TABLE, {
    persistedUrl,
    manifestSource: preferences.manifestSource ?? '',
    explicitlySelected: Boolean(preferences.explicitlySelected),
    hasActiveRoute: Boolean(route),
    routeResolvedPath: route?.resolvedPath ?? undefined,
    hasCandidates: Boolean(candidates?.length),
    tailscaleCandidateUrl,
    relayCandidateUrl,
    exactEndpointCandidateUrl,
  }).resolvedUrl;
}

export function createAppUpdateRuntime(deps: AppUpdateRuntimeDeps) {
  let snapshot = createDefaultSnapshot(deps.runtimeVersionCode);

  const setSnapshot = (
    next:
      | AppUpdateRuntimeSnapshot
      | ((current: AppUpdateRuntimeSnapshot) => AppUpdateRuntimeSnapshot),
  ) => {
    snapshot = typeof next === 'function' ? next(snapshot) : next;
    return snapshot;
  };

  const setPreferences = (
    next: AppUpdatePreferences | ((current: AppUpdatePreferences) => AppUpdatePreferences),
  ): AppUpdatePreferencesWriteResult => {
    const resolved = normalizeAppUpdatePreferences(
      typeof next === 'function' ? next(snapshot.preferences) : next,
    );
    const result = persistPreferences(deps.storage, resolved, deps.onError);
    if (!result.ok) {
      return result;
    }
    setSnapshot((current) => ({
      ...current,
      preferences: resolved,
      rollbackBackup: resolved.rollbackBackup || null,
    }));
    return result;
  };

  return {
    getSnapshot() {
      return snapshot;
    },

    restorePreferences() {
      if (!deps.storage) {
        return snapshot;
      }
      try {
        const raw = deps.storage.getItem(APP_UPDATE_STORAGE_KEY);
        if (!raw) {
          return snapshot;
        }
        return setSnapshot((current) => ({
          ...current,
          preferences: normalizeAppUpdatePreferences(JSON.parse(raw)),
          rollbackBackup: normalizeAppUpdatePreferences(JSON.parse(raw)).rollbackBackup || null,
        }));
      } catch (error) {
        deps.onError?.('restore-preferences', error);
        return snapshot;
      }
    },

    setPreferences,

    applyRelayManifestSource(wsHostUrl: string) {
      const nextPreferences = buildRelayInjectedAppUpdatePreferences(snapshot.preferences, wsHostUrl);
      if (
        nextPreferences.manifestUrl === snapshot.preferences.manifestUrl
        && nextPreferences.manifestSource === snapshot.preferences.manifestSource
      ) {
        return snapshot;
      }
      const result = persistPreferences(deps.storage, nextPreferences, deps.onError);
      if (!result.ok) {
        setSnapshot((current) => ({
          ...current,
          lastError: result.error instanceof Error ? result.error.message : '保存升级偏好失败',
          updateStage: 'failed',
        }));
        return snapshot;
      }
      setSnapshot((current) => ({
        ...current,
        preferences: nextPreferences,
      }));
      return snapshot;
    },

    async checkForUpdates(options?: AppUpdateCheckOptions): Promise<AppUpdateCheckResult> {
      let manifestUrl = (
        options?.manifestUrlOverride?.trim()
        || resolveRouteAwareManifestUrl(
          snapshot.preferences,
          options?.activeSessionRoute,
          options?.manifestCandidates,
        )
      ).trim();
      if (!manifestUrl) {
        setSnapshot((current) => ({
          ...current,
          lastError: '未配置升级 manifest URL',
          updateStage: 'failed',
          lastInstallContext: DEFAULT_APP_UPDATE_INSTALL_CONTEXT,
          availableManifest: null,
        }));
        return { manifest: null, updateAvailable: false, suppressedReason: 'none' };
      }

      setSnapshot((current) => ({
        ...current,
        checking: true,
        lastError: null,
        updateStage: 'checking-manifest',
      }));

      try {
        let response: Response | null = null;
        if (!options?.manifestUrlOverride && !options?.activeSessionRoute && options?.manifestCandidates?.length) {
          const candidates = [...options.manifestCandidates].sort((left, right) => (
            classifyManifestCandidate(left) - classifyManifestCandidate(right)
          ));
          for (const candidate of candidates) {
            try {
              const candidateResponse = await deps.fetchFn(candidate.manifestUrl.trim(), {
                cache: 'no-store',
                headers: { Accept: 'application/json' },
              });
              if (candidateResponse.ok) {
                manifestUrl = candidate.manifestUrl.trim();
                response = candidateResponse;
                break;
              }
            } catch {
              // An unavailable route is only a probe failure; the next route is authoritative.
            }
          }
          if (!response) {
            throw new Error('LAN 与 Tailscale 升级路径均不可达');
          }
        } else {
          response = await deps.fetchFn(manifestUrl, {
            cache: 'no-store',
            headers: { Accept: 'application/json' },
          });
        }
        if (!response.ok) {
          throw new Error(`升级清单请求失败：HTTP ${response.status}`);
        }

        const payload = normalizeAppUpdateManifest(await response.json());
        if (!payload) {
          throw new Error('升级清单格式无效');
        }

        const resolvedManifest: AppUpdateManifest = {
          ...payload,
          apkUrl: new URL(payload.apkUrl, manifestUrl).toString(),
        };
        const rawUpdateAvailable = resolvedManifest.versionCode > snapshot.runtimeVersionCode;
        const suppressedReason = rawUpdateAvailable
          ? shouldSuppressUpdatePrompt(resolvedManifest, snapshot.preferences, options)
          : 'none';
        const projection = APP_UPDATE_CHECK_PROJECTION_CHIPS.run(
          APP_UPDATE_CHECK_PROJECTION_TABLE,
          {
            manifestVersionCode: resolvedManifest.versionCode,
            runtimeVersionCode: snapshot.runtimeVersionCode,
            suppressedReason,
            manualCheck: Boolean(options?.manual),
            rollbackSourceVersionCode:
              resolvedManifest.rollbackToPrevious?.sourceVersionCode ?? null,
          },
        );
        const { updateAvailable } = projection;
        const rollbackEntry =
          projection.exposeRollbackToPrevious && resolvedManifest.rollbackToPrevious
            ? resolvedManifest.rollbackToPrevious
            : null;

        const nextPreferences = normalizeAppUpdatePreferences({
          ...snapshot.preferences,
          lastCheckedAt: deps.now(),
          lastSeenVersionCode: resolvedManifest.versionCode,
        });

        const finalPersistenceResult = persistPreferences(deps.storage, nextPreferences, deps.onError);
        if (!finalPersistenceResult.ok) {
          throw finalPersistenceResult.error;
        }

        setSnapshot((current) => ({
          ...current,
          preferences: nextPreferences,
          activeManifestUrl: manifestUrl,
          latestManifest: resolvedManifest,
          availableManifest:
            options?.silentBackground
              ? current.availableManifest
              : projection.availableDisposition === 'expose-resolved-manifest'
                ? resolvedManifest
                : projection.availableDisposition === 'clear-available-manifest'
                  ? null
                  : current.availableManifest,
          rollbackToPreviousEntry: rollbackEntry,
          checking: false,
          updateStage: 'idle',
        }));

        return {
          manifest: resolvedManifest,
          updateAvailable,
          suppressedReason,
        };
      } catch (error) {
        setSnapshot((current) => ({
          ...current,
          checking: false,
          lastError: error instanceof Error ? error.message : '检查更新失败',
          updateStage: 'failed',
          lastInstallContext: DEFAULT_APP_UPDATE_INSTALL_CONTEXT,
          availableManifest: null,
        }));
        return { manifest: null, updateAvailable: false, suppressedReason: 'none' };
      }
    },

    dismissAvailableManifest() {
      return setSnapshot((current) => ({
        ...current,
        availableManifest: null,
      }));
    },

    skipCurrentVersion(manifest: AppUpdateManifest | null) {
      if (!manifest) {
        return snapshot;
      }
      const nextPreferences = normalizeAppUpdatePreferences({
        ...snapshot.preferences,
        skippedVersionCode: manifest.versionCode,
        ignoreUntilManualCheck: false,
      });
      const result = persistPreferences(deps.storage, nextPreferences, deps.onError);
      if (!result.ok) {
        return setSnapshot((current) => ({
          ...current,
          lastError: result.error instanceof Error ? result.error.message : '保存升级偏好失败',
          updateStage: 'failed',
        }));
      }
      return setSnapshot((current) => ({
        ...current,
        preferences: nextPreferences,
        availableManifest: null,
      }));
    },

    ignoreUntilManualCheck() {
      const nextPreferences = normalizeAppUpdatePreferences({
        ...snapshot.preferences,
        ignoreUntilManualCheck: true,
      });
      const result = persistPreferences(deps.storage, nextPreferences, deps.onError);
      if (!result.ok) {
        return setSnapshot((current) => ({
          ...current,
          lastError: result.error instanceof Error ? result.error.message : '保存升级偏好失败',
          updateStage: 'failed',
        }));
      }
      return setSnapshot((current) => ({
        ...current,
        preferences: nextPreferences,
        availableManifest: null,
      }));
    },

    resetIgnorePolicy() {
      const nextPreferences = normalizeAppUpdatePreferences({
        ...snapshot.preferences,
        skippedVersionCode: undefined,
        ignoreUntilManualCheck: false,
      });
      const result = persistPreferences(deps.storage, nextPreferences, deps.onError);
      if (!result.ok) {
        return setSnapshot((current) => ({
          ...current,
          lastError: result.error instanceof Error ? result.error.message : '保存升级偏好失败',
          updateStage: 'failed',
        }));
      }
      return setSnapshot((current) => ({
        ...current,
        preferences: nextPreferences,
      }));
    },

    async rollbackToPreviousVersion() {
      const entry = snapshot.rollbackToPreviousEntry;
      if (!entry) {
        setSnapshot((current) => ({
          ...current,
          lastError: '当前没有可用的回退版本',
          updateStage: 'failed',
          lastInstallContext: DEFAULT_APP_UPDATE_INSTALL_CONTEXT,
        }));
        return false;
      }

      setSnapshot((current) => ({
        ...current,
        isRollingBack: true,
        lastError: null,
        updateStage: 'downloading-and-installing',
      }));

      try {
        const apkUrl = new URL(entry.apkUrl, snapshot.activeManifestUrl || snapshot.preferences.manifestUrl || entry.apkUrl).toString();
        const result = await deps.downloadRollbackApk({
          url: apkUrl,
          sha256: entry.sha256,
          expectedPackageName: deps.packageName,
          expectedVersionCode: entry.versionCode,
          expectedVersionName: entry.versionName,
        });

        setSnapshot((current) => ({
          ...current,
          isRollingBack: false,
          updateStage: 'completed',
          rollbackToPreviousEntry: null,
        }));
        return Boolean(result);
      } catch (error) {
        setSnapshot((current) => ({
          ...current,
          isRollingBack: false,
          lastError: error instanceof Error ? error.message : '回退到上一版本失败',
          updateStage: 'failed',
          lastInstallContext: {
          manifestUrl: snapshot.activeManifestUrl || snapshot.preferences.manifestUrl,
            apkUrl: entry.apkUrl,
            versionCode: entry.versionCode,
            versionName: entry.versionName,
            sha256Expected: entry.sha256,
            capturedAt: deps.now(),
            reason: error instanceof Error ? error.message : '回退到上一版本失败',
          },
        }));
        return false;
      }
    },

    async rollbackToLocalBackup() {
      const backup = snapshot.rollbackBackup;
      if (!backup) {
        setSnapshot((current) => ({
          ...current,
          lastError: '没有可回退的旧版本备份',
          updateStage: 'failed',
          lastInstallContext: DEFAULT_APP_UPDATE_INSTALL_CONTEXT,
        }));
        return false;
      }

      setSnapshot((current) => ({
        ...current,
        isRollingBack: true,
        lastError: null,
      }));

      try {
        await deps.rollbackToBackup({
          filePath: backup.filePath,
          sha256: backup.sha256,
        });

        const nextPreferences = normalizeAppUpdatePreferences({
          ...snapshot.preferences,
          rollbackBackup: null,
        });
        const finalPersistenceResult = persistPreferences(deps.storage, nextPreferences, deps.onError);
        if (!finalPersistenceResult.ok) {
          throw finalPersistenceResult.error;
        }

        setSnapshot((current) => ({
          ...current,
          preferences: nextPreferences,
          rollbackBackup: null,
          isRollingBack: false,
          updateStage: 'completed',
        }));
        return true;
      } catch (error) {
        setSnapshot((current) => ({
          ...current,
          isRollingBack: false,
          lastError: error instanceof Error ? error.message : '回滚失败',
          updateStage: 'failed',
          lastInstallContext: {
          manifestUrl: snapshot.activeManifestUrl || snapshot.preferences.manifestUrl,
            apkUrl: backup.filePath,
            capturedAt: deps.now(),
            reason: error instanceof Error ? error.message : '回滚失败',
          },
        }));
        return false;
      }
    },

    async startUpdate(manifest?: AppUpdateManifest | null) {
      setSnapshot((current) => ({
        ...current,
        updateStage: 'awaiting-install-target',
      }));

      const target = manifest || snapshot.availableManifest || snapshot.latestManifest;
      if (!target) {
        setSnapshot((current) => ({
          ...current,
          lastError: '没有可安装的升级包',
          updateStage: 'failed',
          lastInstallContext: DEFAULT_APP_UPDATE_INSTALL_CONTEXT,
        }));
        return false;
      }

      let installTarget: AppUpdateManifest;
      const activeManifestUrl = snapshot.activeManifestUrl || snapshot.preferences.manifestUrl;
      if (manifest) {
        installTarget = {
          ...manifest,
          apkUrl: new URL(manifest.apkUrl, snapshot.activeManifestUrl || snapshot.preferences.manifestUrl || manifest.apkUrl).toString(),
        };
        setSnapshot((current) => ({
          ...current,
          latestManifest: installTarget,
          availableManifest: installTarget,
          lastInstallContext: {
            manifestUrl: snapshot.activeManifestUrl || snapshot.preferences.manifestUrl,
            apkUrl: installTarget.apkUrl,
            versionCode: installTarget.versionCode,
            versionName: installTarget.versionName,
            sha256Expected: installTarget.sha256,
            capturedAt: deps.now(),
          },
        }));
      } else {
        if (!activeManifestUrl.trim()) {
          setSnapshot((current) => ({
            ...current,
            lastError: '未配置升级 manifest URL',
            updateStage: 'failed',
            lastInstallContext: DEFAULT_APP_UPDATE_INSTALL_CONTEXT,
          }));
          return false;
        }

        setSnapshot((current) => ({
          ...current,
          updateStage: 'refreshing-manifest',
        }));

        try {
          const response = await deps.fetchFn(activeManifestUrl, {
            cache: 'no-store',
            headers: { Accept: 'application/json' },
          });
          if (!response.ok) {
            throw new Error(`升级清单请求失败：HTTP ${response.status}`);
          }

          const payload = normalizeAppUpdateManifest(await response.json());
          if (!payload) {
            throw new Error('升级清单格式无效');
          }

          installTarget = {
            ...payload,
            apkUrl: new URL(payload.apkUrl, activeManifestUrl).toString(),
          };
          if (
            installTarget.versionCode !== target.versionCode
            || installTarget.sha256 !== target.sha256.toLowerCase()
          ) {
            throw new Error('升级清单已变更，请重新检查更新');
          }

          setSnapshot((current) => ({
            ...current,
            latestManifest: installTarget,
            availableManifest: installTarget,
            lastInstallContext: {
              manifestUrl: activeManifestUrl,
              apkUrl: installTarget.apkUrl,
              versionCode: installTarget.versionCode,
              versionName: installTarget.versionName,
              sha256Expected: installTarget.sha256,
              capturedAt: deps.now(),
            },
          }));
        } catch (error) {
          setSnapshot((current) => ({
            ...current,
            lastError: error instanceof Error ? error.message : '升级清单复核失败',
            updateStage: 'failed',
            lastInstallContext: {
            manifestUrl: snapshot.activeManifestUrl || snapshot.preferences.manifestUrl,
              apkUrl: target.apkUrl,
              versionCode: target.versionCode,
              versionName: target.versionName,
              sha256Expected: target.sha256,
              capturedAt: deps.now(),
              reason: error instanceof Error ? error.message : '升级清单复核失败',
            },
          }));
          return false;
        }
      }

      setSnapshot((current) => ({
        ...current,
        updateStage: 'validating-native-support',
      }));
      if (!deps.isNativeSupported()) {
        setSnapshot((current) => ({
          ...current,
          lastError: '当前环境不支持应用内安装',
          updateStage: 'failed',
          lastInstallContext: {
            manifestUrl: activeManifestUrl,
            apkUrl: target.apkUrl,
            versionCode: target.versionCode,
            versionName: target.versionName,
            sha256Expected: target.sha256,
            capturedAt: deps.now(),
            reason: '当前环境不支持应用内安装',
          },
        }));
        return false;
      }

      try {
        const updateGate = await runDagpipePhase7Update({
          execution_id: `app-update:${installTarget.versionCode}`,
          attempt_id: '1',
          inputs: {
            'arc.update_check': {
              version: installTarget.versionName,
              sha256: installTarget.sha256,
            },
            'arc.update_policy': { allowUpdate: true },
          },
        });
        if (!updateGate.ok) {
          setSnapshot((current) => ({
            ...current,
            lastError: updateGate.error,
            updateStage: 'failed',
            lastInstallContext: {
              manifestUrl: activeManifestUrl,
              apkUrl: installTarget.apkUrl,
              versionCode: installTarget.versionCode,
              versionName: installTarget.versionName,
              sha256Expected: installTarget.sha256,
              capturedAt: deps.now(),
              reason: updateGate.error,
            },
          }));
          return false;
        }
      } catch (error) {
        setSnapshot((current) => ({
          ...current,
          lastError: error instanceof Error ? error.message : 'DAGpipe 更新 gate 失败',
          updateStage: 'failed',
          lastInstallContext: {
            manifestUrl: activeManifestUrl,
            apkUrl: installTarget.apkUrl,
            versionCode: installTarget.versionCode,
            versionName: installTarget.versionName,
            sha256Expected: installTarget.sha256,
            capturedAt: deps.now(),
            reason: error instanceof Error ? error.message : 'DAGpipe 更新 gate 失败',
          },
        }));
        return false;
      }

      setSnapshot((current) => ({
        ...current,
        installing: true,
        isBackingUp: true,
        lastError: null,
      }));

      try {
        const rollbackBackup = await deps.backupCurrentApk();
        const backupPreferences = normalizeAppUpdatePreferences({
          ...snapshot.preferences,
          rollbackBackup,
        });
        const persistenceResult = persistPreferences(deps.storage, backupPreferences, deps.onError);
        if (!persistenceResult.ok) {
          throw persistenceResult.error;
        }
        setSnapshot((current) => ({
          ...current,
          preferences: backupPreferences,
          rollbackBackup,
          isBackingUp: false,
        }));
        setSnapshot((current) => ({
          ...current,
          updateStage: 'checking-install-permission',
        }));
        const permission = await deps.canRequestPackageInstalls();
        if (!permission.allowed) {
          setSnapshot((current) => ({
            ...current,
            updateStage: 'awaiting-install-permission',
          }));
          await deps.openInstallPermissionSettings();
          throw new Error('需要先允许本应用安装未知来源应用');
        }

        setSnapshot((current) => ({
          ...current,
          updateStage: 'downloading-and-installing',
        }));
        await deps.downloadAndInstall({
          url: installTarget.apkUrl,
          sha256: installTarget.sha256,
          expectedPackageName: deps.packageName,
          expectedVersionCode: installTarget.versionCode,
          expectedVersionName: installTarget.versionName,
        });

        const nextPreferences = normalizeAppUpdatePreferences({
          ...snapshot.preferences,
          skippedVersionCode: installTarget.versionCode,
          ignoreUntilManualCheck: false,
        });
        const finalPersistenceResult = persistPreferences(deps.storage, nextPreferences, deps.onError);
        if (!finalPersistenceResult.ok) {
          throw finalPersistenceResult.error;
        }

        setSnapshot((current) => ({
          ...current,
          preferences: nextPreferences,
          latestManifest: installTarget,
          availableManifest: null,
          installing: false,
          isBackingUp: false,
          updateStage: 'completed',
        }));
        return true;
      } catch (error) {
        setSnapshot((current) => ({
          ...current,
          installing: false,
          isBackingUp: false,
          lastError: error instanceof Error ? error.message : '下载或安装升级包失败',
          updateStage: 'failed',
          lastInstallContext: {
            manifestUrl: activeManifestUrl,
            apkUrl: installTarget?.apkUrl || target.apkUrl,
            versionCode: installTarget?.versionCode || target.versionCode,
            versionName: installTarget?.versionName || target.versionName,
            sha256Expected: installTarget?.sha256 || target.sha256,
            capturedAt: deps.now(),
            reason: error instanceof Error ? error.message : '下载或安装升级包失败',
          },
        }));
        return false;
      }
    },
  };
}
