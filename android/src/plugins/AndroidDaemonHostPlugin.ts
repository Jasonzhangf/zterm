import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core';
import type { RemoteWindowUnlockLockState, RemoteWindowUnlockMethod } from '@zterm/shared';

export type AndroidHostState = 'stopped' | 'starting' | 'running' | 'error';

export type AndroidHostTier = 'standard' | 'shizuku-adb' | 'root';

export type AndroidHostPreferredMode = 'standard' | 'shizuku' | 'root';

export type AndroidHostChecklistItemStatus = 'ok' | 'warn' | 'fail';

export interface AndroidHostStatus {
  supported: boolean;
  apiLevel: number;
  state: AndroidHostState;
  tier: AndroidHostTier;
  preferredMode?: AndroidHostPreferredMode;
  shizukuInstalled?: boolean;
  shizukuBinderAlive?: boolean;
  shizukuPermissionGranted?: boolean;
  writeSecureSettingsGranted?: boolean;
  modeSwitchOk?: boolean;
  modeSwitchError?: string;
  hostId: string;
  port: number;
  pid: number | null;
  restartCount: number;
  errorMessage: string | null;
  binaryPresent: boolean;
  relayConfigured: boolean;
  mediaProjectionGranted: boolean;
  accessibilityEnabled: boolean;
  localPaused: boolean;
  activeStreams: number;
  activeInputLeaseHolder: string | null;
  privilegedWorkerConnected: boolean;
  privacyScreenOffActive: boolean;
  privacyScreenOffSupported: boolean;
  rootAvailable: boolean;
  magiskModuleInstalled: boolean;
  unlockCircuitBroken: boolean;
  unlockConsecutiveFailures: number;
  unlockMaxAttempts: number;
  hasSavedUnlockCredential: boolean;
}

export interface AndroidHostChecklistItem {
  id: string;
  title: string;
  status: AndroidHostChecklistItemStatus;
  detail: string;
  actionKey: string | null;
}

export interface AndroidHostRomChecklist {
  apiLevel: number;
  items: AndroidHostChecklistItem[];
}

export interface AndroidHostStartOptions {
  port?: number;
  hostId?: string;
  deviceName?: string;
  relayUrl?: string;
  relayUsername?: string;
  relayPassword?: string;
  relayAccessToken?: string;
  disableRelay?: boolean;
  tier?: AndroidHostTier;
  shellBackend?: string;
  fullFsEnabled?: boolean;
}

export interface AndroidHostOpenPermissionOptions {
  actionKey: string;
}

export interface AndroidHostOpenPermissionResult {
  opened: boolean;
}

export interface AndroidHostLocalPauseOptions {
  paused: boolean;
}

export interface AndroidHostConnectWorkerOptions {
  port: number;
  token: string;
}

export interface AndroidHostActivationCommandResult {
  command: string;
  port?: number;
  token?: string;
}

export interface AndroidHostUnlockStatus {
  supported: boolean;
  locked: boolean;
  lockState: RemoteWindowUnlockLockState;
  unlockMethodsSupported: RemoteWindowUnlockMethod[];
  hasSavedCredential: boolean;
  autoUnlockEnabled: boolean;
  consecutiveFailures: number;
  maxAttemptsBeforeCircuitBreak: number;
  cooldownUntilMs: number;
  circuitBroken: boolean;
}

export interface AndroidHostConfigureUnlockPolicyOptions {
  maxAttempts?: number;
  clearSaved?: boolean;
}

export interface AndroidHostExportMagiskResult {
  ok: boolean;
  fileName: string;
  path: string;
  sizeBytes: number;
  errorMessage?: string | null;
}

export interface AndroidDaemonHostPluginInterface {
  getStatus(): Promise<AndroidHostStatus>;
  getRomChecklist(): Promise<AndroidHostRomChecklist>;
  startHost(options: AndroidHostStartOptions): Promise<AndroidHostStatus>;
  stopHost(): Promise<AndroidHostStatus>;
  requestMediaProjection(): Promise<AndroidHostStatus>;
  stopMediaProjection(): Promise<AndroidHostStatus>;
  setLocalPause(options: AndroidHostLocalPauseOptions): Promise<AndroidHostStatus>;
  connectPrivilegedWorker(options: AndroidHostConnectWorkerOptions): Promise<AndroidHostStatus>;
  disconnectPrivilegedWorker(): Promise<AndroidHostStatus>;
  getPrivilegedActivationCommand(): Promise<AndroidHostActivationCommandResult>;
  startRootWorker(): Promise<AndroidHostStatus>;
  stopRootWorker(): Promise<AndroidHostStatus>;
  setPreferredMode(options: { mode: AndroidHostPreferredMode }): Promise<AndroidHostStatus>;
  enableAccessibilityAuto(options?: { openSettingsFallback?: boolean }): Promise<{ ok: boolean; enabled: boolean; method?: string; openedSettings?: boolean; error?: string }>;
  requestShizukuPermission(): Promise<{ granted: boolean; error?: string; status: AndroidHostStatus }>;
  startShizukuWorker(): Promise<AndroidHostStatus>;
  stopShizukuWorker(): Promise<AndroidHostStatus>;
  getUnlockStatus(): Promise<AndroidHostUnlockStatus>;
  configureUnlockPolicy(options: AndroidHostConfigureUnlockPolicyOptions): Promise<AndroidHostUnlockStatus>;
  exportMagiskModule(): Promise<AndroidHostExportMagiskResult>;
  openPermissionSettings(options: AndroidHostOpenPermissionOptions): Promise<AndroidHostOpenPermissionResult>;
  addListener(
    eventName: 'hostStatusChanged',
    listenerFunc: (status: AndroidHostStatus) => void,
  ): Promise<PluginListenerHandle>;
}

const WEB_UNSUPPORTED_ERROR_MESSAGE = '仅 Android 10+（API 29+）原生客户端支持本机被控端 / Daemon 模式。';

function createWebUnsupportedStatus(): AndroidHostStatus {
  return {
    supported: false,
    apiLevel: 0,
    state: 'stopped',
    tier: 'standard',
    preferredMode: 'standard',
    shizukuInstalled: false,
    shizukuBinderAlive: false,
    shizukuPermissionGranted: false,
    writeSecureSettingsGranted: false,
    hostId: '',
    port: 3333,
    pid: null,
    restartCount: 0,
    errorMessage: WEB_UNSUPPORTED_ERROR_MESSAGE,
    binaryPresent: false,
    relayConfigured: false,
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
  };
}

function createWebUnsupportedUnlockStatus(): AndroidHostUnlockStatus {
  return {
    supported: false,
    locked: false,
    lockState: 'unlocked',
    unlockMethodsSupported: [],
    hasSavedCredential: false,
    autoUnlockEnabled: false,
    consecutiveFailures: 0,
    maxAttemptsBeforeCircuitBreak: 3,
    cooldownUntilMs: 0,
    circuitBroken: false,
  };
}

export const AndroidDaemonHostPlugin = registerPlugin<AndroidDaemonHostPluginInterface>(
  'AndroidDaemonHost',
  {
    web: () => ({
      getStatus: async () => createWebUnsupportedStatus(),
      getRomChecklist: async () => ({
        apiLevel: 0,
        items: [],
      }),
      startHost: async () => {
        throw new Error(WEB_UNSUPPORTED_ERROR_MESSAGE);
      },
      stopHost: async () => createWebUnsupportedStatus(),
      requestMediaProjection: async () => {
        throw new Error(WEB_UNSUPPORTED_ERROR_MESSAGE);
      },
      stopMediaProjection: async () => createWebUnsupportedStatus(),
      setLocalPause: async () => createWebUnsupportedStatus(),
      connectPrivilegedWorker: async () => {
        throw new Error(WEB_UNSUPPORTED_ERROR_MESSAGE);
      },
      disconnectPrivilegedWorker: async () => createWebUnsupportedStatus(),
      getPrivilegedActivationCommand: async () => ({ command: '' }),
      startRootWorker: async () => {
        throw new Error(WEB_UNSUPPORTED_ERROR_MESSAGE);
      },
      stopRootWorker: async () => createWebUnsupportedStatus(),
      setPreferredMode: async () => {
        throw new Error(WEB_UNSUPPORTED_ERROR_MESSAGE);
      },
      enableAccessibilityAuto: async () => ({ ok: false, enabled: false, error: WEB_UNSUPPORTED_ERROR_MESSAGE }),
      requestShizukuPermission: async () => ({
        granted: false,
        error: WEB_UNSUPPORTED_ERROR_MESSAGE,
        status: createWebUnsupportedStatus(),
      }),
      startShizukuWorker: async () => {
        throw new Error(WEB_UNSUPPORTED_ERROR_MESSAGE);
      },
      stopShizukuWorker: async () => createWebUnsupportedStatus(),
      getUnlockStatus: async () => createWebUnsupportedUnlockStatus(),
      configureUnlockPolicy: async () => createWebUnsupportedUnlockStatus(),
      exportMagiskModule: async () => {
        throw new Error(WEB_UNSUPPORTED_ERROR_MESSAGE);
      },
      openPermissionSettings: async () => ({ opened: false }),
      addListener: async () => ({ remove: async () => undefined }),
    }),
  },
);

export function isAndroidHostNativeSupported(): boolean {
  return Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android';
}
