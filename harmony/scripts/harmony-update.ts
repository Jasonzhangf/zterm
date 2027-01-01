import { useCallback, useEffect, useRef, useState } from 'react';
import type { useAppUpdate as androidUseAppUpdate, UseAppUpdateOptions } from '../../android/src/hooks/useAppUpdate';
import { APP_VERSION_CODE } from '../../android/src/lib/app-version';
import { DEFAULT_APP_UPDATE_PREFERENCES, type AppUpdateManifest, type AppUpdatePreferences } from '../../android/src/lib/app-update';
import { normalizeHarmonyManifestUrl, projectHarmonyOtaUi } from '../src/operators/harmony-ota-ui-policy';

export const HARMONY_UPDATE_UNAVAILABLE = '鸿蒙版暂不提供应用内升级';
const unavailable = () => { throw new Error(HARMONY_UPDATE_UNAVAILABLE); };
const unavailableAsync = async () => unavailable();

export interface HarmonyOtaManifestPayload {
  versionName: string;
  versionCode: number;
  buildNumber?: number;
  zipUrl: string;
  sha256: string;
  size?: number;
  publishedAt?: string;
  notes?: string[];
}

export interface HarmonyOtaStatus {
  bundledVersionCode: number;
  bundledVersionName: string;
  activeVersionCode: number;
  activeVersionName: string;
  effectiveVersionCode: number;
  effectiveVersionName: string;
  source: 'ota' | 'bundled';
  canRollback: boolean;
  previousVersionCode: number;
  previousVersionName: string;
  manifestUrl: string;
  autoCheck: boolean;
  checking: boolean;
  downloading: boolean;
  downloadedBytes: number;
  totalBytes: number;
  percent: number;
  readyVersionCode: number;
  readyVersionName: string;
  availableManifest: HarmonyOtaManifestPayload | null;
  lastCheckedAt: number;
  lastError: string;
}

interface HarmonyOtaNativeBridge {
  getStatusJson(): string;
  setManifestUrl(url: string): void;
  setAutoCheck(enabled: boolean): void;
  checkForUpdates(autoDownload: boolean): void;
  downloadAvailableUpdate(): void;
  applyReadyUpdate(): void;
  rollbackToPrevious(): void;
  confirmBootHealthy(): void;
}

type HarmonyWindow = Window & {
  ZTermHarmonyOta?: HarmonyOtaNativeBridge;
  ZTermHarmonyOtaCallback?: (statusJson: string) => void;
};

function getHarmonyBridge(): HarmonyOtaNativeBridge | null {
  if (typeof window === 'undefined') return null;
  return (window as HarmonyWindow).ZTermHarmonyOta ?? null;
}

function parseStatus(raw: string): HarmonyOtaStatus | null {
  try {
    const parsed = JSON.parse(raw) as Partial<HarmonyOtaStatus>;
    if (!parsed || typeof parsed !== 'object') return null;
    return {
      bundledVersionCode: Number(parsed.bundledVersionCode) || 0,
      bundledVersionName: String(parsed.bundledVersionName ?? ''),
      activeVersionCode: Number(parsed.activeVersionCode) || 0,
      activeVersionName: String(parsed.activeVersionName ?? ''),
      effectiveVersionCode: Number(parsed.effectiveVersionCode) || APP_VERSION_CODE,
      effectiveVersionName: String(parsed.effectiveVersionName ?? ''),
      source: parsed.source === 'ota' ? 'ota' : 'bundled',
      canRollback: Boolean(parsed.canRollback),
      previousVersionCode: Number(parsed.previousVersionCode) || 0,
      previousVersionName: String(parsed.previousVersionName ?? ''),
      manifestUrl: String(parsed.manifestUrl ?? ''),
      autoCheck: parsed.autoCheck !== false,
      checking: Boolean(parsed.checking),
      downloading: Boolean(parsed.downloading),
      downloadedBytes: Number(parsed.downloadedBytes) || 0,
      totalBytes: Number(parsed.totalBytes) || 0,
      percent: Number(parsed.percent) || 0,
      readyVersionCode: Number(parsed.readyVersionCode) || 0,
      readyVersionName: String(parsed.readyVersionName ?? ''),
      availableManifest: parsed.availableManifest ?? null,
      lastCheckedAt: Number(parsed.lastCheckedAt) || 0,
      lastError: String(parsed.lastError ?? ''),
    };
  } catch {
    return null;
  }
}

function toAppManifest(payload: HarmonyOtaManifestPayload | null): AppUpdateManifest | null {
  if (!payload) return null;
  return {
    versionCode: payload.versionCode,
    versionName: payload.versionName,
    buildNumber: payload.buildNumber,
    apkUrl: payload.zipUrl,
    sha256: payload.sha256,
    size: payload.size,
    notes: Array.isArray(payload.notes) ? payload.notes : [],
    publishedAt: payload.publishedAt,
  };
}

// Fail-closed fallback when the native ArkTS bridge is absent (e.g. non-Harmony unit sandboxes).
const unavailableUpdate = {
  preferences: { ...DEFAULT_APP_UPDATE_PREFERENCES, autoCheckOnLaunch: false },
  runtimeVersionCode: APP_VERSION_CODE,
  latestManifest: null,
  availableManifest: null,
  checking: false,
  installing: false,
  lastError: HARMONY_UPDATE_UNAVAILABLE,
  updateStage: 'idle',
  rollbackBackup: null,
  isBackingUp: false,
  isRollingBack: false,
  rollbackToPreviousEntry: null,
  hasNewVersion: false,
  hasUpdateIgnorePolicy: false,
  updateManifestUrlConfigured: false,
  otaButtonView: { label: HARMONY_UPDATE_UNAVAILABLE, tone: 'neutral', disabled: true, action: 'none', tooltip: HARMONY_UPDATE_UNAVAILABLE },
  setPreferences: () => ({ ok: false, error: new Error(HARMONY_UPDATE_UNAVAILABLE), persistedKeys: [] }),
  applyRelayManifestSource: () => undefined,
  checkForUpdates: unavailableAsync,
  dismissAvailableManifest: unavailable,
  skipCurrentVersion: unavailable,
  ignoreUntilManualCheck: unavailable,
  resetIgnorePolicy: unavailable,
  startUpdate: unavailableAsync,
  startBackgroundUpdate: unavailableAsync,
  installReadyUpdate: unavailableAsync,
  dismissReadyUpdate: unavailable,
  backgroundDownload: { status: 'idle', downloadedBytes: 0, totalBytes: 0, percent: 0 },
  readyUpdatePromptVisible: false,
  rollbackToPreviousVersion: unavailableAsync,
} satisfies ReturnType<typeof androidUseAppUpdate>;

export function useAppUpdate(_options: UseAppUpdateOptions = {}): ReturnType<typeof androidUseAppUpdate> {
  const bridge = getHarmonyBridge();
  if (!bridge) {
    return unavailableUpdate;
  }

  const [status, setStatus] = useState<HarmonyOtaStatus | null>(() => parseStatus(bridge.getStatusJson()));
  const [dismissedReadyCode, setDismissedReadyCode] = useState<number>(0);
  const [dismissedAvailableCode, setDismissedAvailableCode] = useState<number>(0);
  const confirmedRef = useRef(false);

  useEffect(() => {
    const win = window as HarmonyWindow;
    win.ZTermHarmonyOtaCallback = (statusJson: string) => {
      const next = parseStatus(statusJson);
      if (next) setStatus(next);
    };
    if (!confirmedRef.current) {
      confirmedRef.current = true;
      bridge.confirmBootHealthy();
    }
    const latest = parseStatus(bridge.getStatusJson());
    if (latest) setStatus(latest);
    return () => {
      if (win.ZTermHarmonyOtaCallback) {
        delete win.ZTermHarmonyOtaCallback;
      }
    };
  }, [bridge]);

  const effectiveVersionCode = status?.effectiveVersionCode || APP_VERSION_CODE;
  const manifest = toAppManifest(status?.availableManifest ?? null);
  const hasNewVersion = Boolean(manifest && manifest.versionCode > effectiveVersionCode);
  const dismissedAvailable = Boolean(manifest && manifest.versionCode === dismissedAvailableCode);
  const readyCode = status?.readyVersionCode ?? 0;
  const readyUpdatePromptVisible = Boolean(readyCode > 0 && readyCode !== dismissedReadyCode);

  const preferences: AppUpdatePreferences = {
    ...DEFAULT_APP_UPDATE_PREFERENCES,
    manifestUrl: status?.manifestUrl ?? '',
    manifestSource: status?.manifestUrl ? 'relay-injected' : 'none',
    autoCheckOnLaunch: status?.autoCheck ?? true,
    lastCheckedAt: status?.lastCheckedAt || undefined,
    lastSeenVersionCode: manifest?.versionCode,
  };

  const setPreferences = useCallback((
    updater: Partial<AppUpdatePreferences> | ((current: AppUpdatePreferences) => AppUpdatePreferences),
  ) => {
    const next = typeof updater === 'function' ? updater(preferences) : { ...preferences, ...updater };
    if (typeof next.autoCheckOnLaunch === 'boolean') {
      bridge.setAutoCheck(next.autoCheckOnLaunch);
    }
    if (typeof next.manifestUrl === 'string' && next.manifestUrl.trim() && next.manifestUrl !== preferences.manifestUrl) {
      const normalized = normalizeHarmonyManifestUrl(next.manifestUrl);
      if (normalized) bridge.setManifestUrl(normalized);
    }
    const refreshed = parseStatus(bridge.getStatusJson());
    if (refreshed) setStatus(refreshed);
    return { ok: true as const, preferences: next, persistedKeys: ['autoCheckOnLaunch', 'manifestUrl'] };
  }, [bridge, preferences]);

  const applyRelayManifestSource = useCallback((relayBaseOrUrl: string) => {
    const normalized = normalizeHarmonyManifestUrl(relayBaseOrUrl);
    if (!normalized) return;
    bridge.setManifestUrl(normalized);
  }, [bridge]);

  const checkForUpdates = useCallback(async () => {
    setDismissedAvailableCode(0);
    setDismissedReadyCode(0);
    bridge.checkForUpdates(false);
    const refreshed = parseStatus(bridge.getStatusJson());
    if (refreshed) setStatus(refreshed);
    return {
      manifest: toAppManifest(refreshed?.availableManifest ?? null),
      updateAvailable: Boolean(refreshed?.availableManifest && refreshed.availableManifest.versionCode > (refreshed.effectiveVersionCode || APP_VERSION_CODE)),
      suppressedReason: 'none' as const,
    };
  }, [bridge]);

  const startUpdate = useCallback(async () => {
    if (readyCode > 0) {
      setDismissedReadyCode(readyCode);
      bridge.applyReadyUpdate();
      return true;
    }
    if (manifest?.versionCode) {
      setDismissedAvailableCode(manifest.versionCode);
    }
    setDismissedReadyCode(0);
    bridge.downloadAvailableUpdate();
    const refreshed = parseStatus(bridge.getStatusJson());
    if (refreshed) setStatus(refreshed);
    return true;
  }, [bridge, manifest?.versionCode, readyCode]);

  const startBackgroundUpdate = useCallback(async (target?: AppUpdateManifest | null) => {
    const targetCode = target?.versionCode || manifest?.versionCode || 0;
    if (readyCode > 0 && (targetCode === 0 || readyCode >= targetCode)) {
      if (targetCode > 0) setDismissedAvailableCode(targetCode);
      setDismissedReadyCode(readyCode);
      bridge.applyReadyUpdate();
      return true;
    }
    if (targetCode > 0) setDismissedAvailableCode(targetCode);
    setDismissedReadyCode(0);
    bridge.downloadAvailableUpdate();
    const refreshed = parseStatus(bridge.getStatusJson());
    if (refreshed) setStatus(refreshed);
    return true;
  }, [bridge, manifest?.versionCode, readyCode]);

  const installReadyUpdate = useCallback(async () => {
    bridge.applyReadyUpdate();
    return true;
  }, [bridge]);

  const rollbackToPreviousVersion = useCallback(async () => {
    bridge.rollbackToPrevious();
    return true;
  }, [bridge]);

  const uiProjection = projectHarmonyOtaUi({
    hasBridge: true,
    checking: Boolean(status?.checking),
    downloading: Boolean(status?.downloading),
    downloadedBytes: status?.downloadedBytes ?? 0,
    totalBytes: status?.totalBytes ?? 0,
    percent: status?.percent ?? 0,
    readyVersionCode: readyCode,
    readyVersionName: status?.readyVersionName ?? '',
    hasNewVersion,
    availableVersionCode: manifest?.versionCode ?? 0,
    availableVersionName: manifest?.versionName ?? '',
    dismissedAvailable,
    lastCheckedAt: status?.lastCheckedAt ?? 0,
    hasError: Boolean(status?.lastError),
  });
  const backgroundDownload = uiProjection.backgroundDownload;
  const otaButtonView = uiProjection.otaButtonView;

  const rollbackToPreviousEntry = status?.canRollback
    ? {
        versionCode: status.previousVersionCode || status.bundledVersionCode,
        versionName: status.previousVersionName || status.bundledVersionName || '内置版本',
        apkUrl: '',
        sha256: '',
        sourceVersionCode: status.effectiveVersionCode,
        sourceVersionName: status.effectiveVersionName,
      }
    : null;

  return {
    preferences,
    runtimeVersionCode: effectiveVersionCode,
    latestManifest: manifest,
    availableManifest: uiProjection.showAvailableModal ? manifest : null,
    checking: Boolean(status?.checking),
    installing: Boolean(status?.downloading),
    lastError: status?.lastError || null,
    updateStage: uiProjection.updateStage,
    rollbackBackup: null,
    isBackingUp: false,
    isRollingBack: false,
    rollbackToPreviousEntry,
    hasNewVersion,
    hasUpdateIgnorePolicy: false,
    updateManifestUrlConfigured: Boolean(status?.manifestUrl),
    otaButtonView,
    setPreferences,
    applyRelayManifestSource,
    checkForUpdates,
    dismissAvailableManifest: () => {
      if (manifest) setDismissedAvailableCode(manifest.versionCode);
    },
    skipCurrentVersion: (target: AppUpdateManifest | null) => {
      if (target) setDismissedAvailableCode(target.versionCode);
    },
    ignoreUntilManualCheck: () => {
      bridge.setAutoCheck(false);
      if (manifest) setDismissedAvailableCode(manifest.versionCode);
      const refreshed = parseStatus(bridge.getStatusJson());
      if (refreshed) setStatus(refreshed);
    },
    resetIgnorePolicy: () => {
      setDismissedAvailableCode(0);
      setDismissedReadyCode(0);
    },
    startUpdate,
    startBackgroundUpdate,
    installReadyUpdate,
    dismissReadyUpdate: () => {
      if (readyCode > 0) setDismissedReadyCode(readyCode);
    },
    backgroundDownload,
    readyUpdatePromptVisible,
    rollbackToPreviousVersion,
  } satisfies ReturnType<typeof androidUseAppUpdate>;
}
