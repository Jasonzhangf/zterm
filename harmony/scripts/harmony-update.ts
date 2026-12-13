import type { useAppUpdate as androidUseAppUpdate, UseAppUpdateOptions } from '../../android/src/hooks/useAppUpdate';
import { APP_VERSION_CODE } from '../../android/src/lib/app-version';
import { DEFAULT_APP_UPDATE_PREFERENCES } from '../../android/src/lib/app-update';

export const HARMONY_UPDATE_UNAVAILABLE = '鸿蒙版暂不提供应用内升级';
const unavailable = () => { throw new Error(HARMONY_UPDATE_UNAVAILABLE); };
const unavailableAsync = async () => unavailable();

// No updater is installed in this shell. No restore, auto-check, listener,
// download, install or preference write is permitted for this capability.
const update = {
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
  // The composition root broadcasts relay changes even without an updater.
  // Harmony has no update source; do not persist or interpret that broadcast.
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
  return update;
}
