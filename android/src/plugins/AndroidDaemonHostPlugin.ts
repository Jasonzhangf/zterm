import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core';

export type AndroidHostState = 'stopped' | 'starting' | 'running' | 'error';

export type AndroidHostTier = 'standard' | 'shizuku-adb' | 'root';

export type AndroidHostChecklistItemStatus = 'ok' | 'warn' | 'fail';

export interface AndroidHostStatus {
  supported: boolean;
  apiLevel: number;
  state: AndroidHostState;
  tier: AndroidHostTier;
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
      openPermissionSettings: async () => ({ opened: false }),
      addListener: async () => ({ remove: async () => undefined }),
    }),
  },
);

export function isAndroidHostNativeSupported(): boolean {
  return Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android';
}
