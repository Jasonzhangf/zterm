import { Capacitor, registerPlugin } from '@capacitor/core';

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

export interface AndroidDaemonHostPluginInterface {
  getStatus(): Promise<AndroidHostStatus>;
  getRomChecklist(): Promise<AndroidHostRomChecklist>;
  startHost(options: AndroidHostStartOptions): Promise<AndroidHostStatus>;
  stopHost(): Promise<AndroidHostStatus>;
  openPermissionSettings(options: AndroidHostOpenPermissionOptions): Promise<AndroidHostOpenPermissionResult>;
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
      openPermissionSettings: async () => ({ opened: false }),
    }),
  },
);

export function isAndroidHostNativeSupported(): boolean {
  return Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android';
}
