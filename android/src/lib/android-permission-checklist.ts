import { App as CapacitorApp } from '@capacitor/app';
import { Capacitor } from '@capacitor/core';
import { LocalNotifications } from '@capacitor/local-notifications';
import type {
  PermissionCheckResult,
  PermissionChecklistAdapter,
  PermissionItemConfig,
} from '@zterm/shared';
import { APP_VERSION } from './app-version';
import { AppUpdatePlugin } from '../plugins/AppUpdatePlugin';
import { StoragePermissionPlugin } from '../plugins/StoragePermissionPlugin';
import { VirtualMicAudioPlugin } from '../plugins/VirtualMicAudioPlugin';

export const ANDROID_PERMISSION_ITEMS: readonly PermissionItemConfig[] = [
  {
    id: 'notifications',
    title: '通知权限',
    description: '用于保活连接状态提醒与附件/文件消息推送',
    required: true,
  },
  {
    id: 'microphone',
    title: '麦克风权限',
    description: '用于虚拟麦克风语音输入到远端电脑',
    required: true,
  },
  {
    id: 'storage',
    title: '文件与存储权限',
    description: '用于本地文件浏览、上传与下载保存',
    required: true,
    opensSystemSettings: true,
  },
  {
    id: 'install-packages',
    title: '应用内安装权限',
    description: '用于在线更新时直接安装新版 APK',
    required: true,
    opensSystemSettings: true,
  },
];

export interface AndroidPermissionChecklistDeps {
  isNativeAndroid: () => boolean;
  versionKey?: string;
  checkNotifications: () => Promise<{ display?: string }>;
  requestNotifications: () => Promise<{ display?: string }>;
  checkMicrophone: () => Promise<{ granted: boolean }>;
  requestMicrophone: () => Promise<{ granted: boolean }>;
  checkStorage: () => Promise<{ granted: boolean }>;
  requestStorage: () => Promise<{ granted: boolean }>;
  checkInstallPackages: () => Promise<{ allowed: boolean }>;
  openInstallPackageSettings: () => Promise<void>;
  subscribeAppResume?: (onResume: () => void) => () => void;
}

function defaultDeps(): AndroidPermissionChecklistDeps {
  return {
    isNativeAndroid: () => Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android',
    versionKey: APP_VERSION,
    checkNotifications: () => LocalNotifications.checkPermissions(),
    requestNotifications: () => LocalNotifications.requestPermissions(),
    checkMicrophone: () => VirtualMicAudioPlugin.checkPermission(),
    requestMicrophone: () => VirtualMicAudioPlugin.ensurePermission(),
    checkStorage: () => StoragePermissionPlugin.check(),
    requestStorage: () => StoragePermissionPlugin.request(),
    checkInstallPackages: () => AppUpdatePlugin.canRequestPackageInstalls(),
    openInstallPackageSettings: () => AppUpdatePlugin.openInstallPermissionSettings(),
    subscribeAppResume: (onResume) => {
      let active = true;
      let handle: { remove: () => Promise<void> } | null = null;
      void CapacitorApp.addListener('appStateChange', (state) => {
        if (active && state.isActive) {
          onResume();
        }
      }).then((listener) => {
        if (!active) {
          void listener.remove();
          return;
        }
        handle = listener;
      }).catch(() => {});
      return () => {
        active = false;
        if (handle) {
          void handle.remove();
          handle = null;
        }
      };
    },
  };
}

function mapNotificationStatus(display?: string): PermissionCheckResult {
  if (display === 'granted') return { status: 'granted' };
  if (display === 'denied') return { status: 'denied', detail: '可在系统通知设置中重新开启' };
  return { status: 'missing' };
}

export function createAndroidPermissionChecklistAdapter(
  overrides: Partial<AndroidPermissionChecklistDeps> = {},
): PermissionChecklistAdapter {
  const deps: AndroidPermissionChecklistDeps = { ...defaultDeps(), ...overrides };

  const checkOne = async (id: string): Promise<PermissionCheckResult> => {
    try {
      switch (id) {
        case 'notifications': {
          const res = await deps.checkNotifications();
          return mapNotificationStatus(res.display);
        }
        case 'microphone': {
          const res = await deps.checkMicrophone();
          return res.granted ? { status: 'granted' } : { status: 'missing' };
        }
        case 'storage': {
          const res = await deps.checkStorage();
          return res.granted
            ? { status: 'granted' }
            : { status: 'missing', detail: '点击后将跳转系统所有文件访问授权页' };
        }
        case 'install-packages': {
          const res = await deps.checkInstallPackages();
          return res.allowed
            ? { status: 'granted' }
            : { status: 'missing', detail: '点击后将跳转允许安装未知应用设置页' };
        }
        default:
          return { status: 'unsupported' };
      }
    } catch (error) {
      return {
        status: 'denied',
        detail: error instanceof Error ? error.message : String(error),
      };
    }
  };

  return {
    platform: 'android',
    enabled: deps.isNativeAndroid(),
    storageVersionKey: deps.versionKey,
    items: ANDROID_PERMISSION_ITEMS,
    async checkAll() {
      const entries = await Promise.all(
        ANDROID_PERMISSION_ITEMS.map(async (item) => [item.id, await checkOne(item.id)] as const),
      );
      return Object.fromEntries(entries);
    },
    async requestOne(id: string) {
      switch (id) {
        case 'notifications': {
          const res = await deps.requestNotifications();
          return mapNotificationStatus(res.display);
        }
        case 'microphone': {
          const res = await deps.requestMicrophone();
          return res.granted
            ? { status: 'granted' }
            : { status: 'denied', detail: '未授予麦克风权限，请在系统设置中开启' };
        }
        case 'storage': {
          const res = await deps.requestStorage();
          return res.granted
            ? { status: 'granted' }
            : { status: 'missing', detail: '请在系统设置中开启后返回应用' };
        }
        case 'install-packages': {
          await deps.openInstallPackageSettings();
          const refreshed = await deps.checkInstallPackages();
          return refreshed.allowed
            ? { status: 'granted' }
            : { status: 'missing', detail: '请在系统设置中开启后返回应用' };
        }
        default:
          return { status: 'unsupported' };
      }
    },
    subscribeAppResume: deps.subscribeAppResume,
  };
}
