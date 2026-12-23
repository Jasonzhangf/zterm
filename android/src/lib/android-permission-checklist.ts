// @policy-table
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

function mapNotificationStatus(display?: string): PermissionCheckResult {
return (display === 'granted') ? (() => { return { status: 'granted' }; })() : (display === 'denied') ? (() => { return { status: 'denied', detail: '可在系统通知设置中重新开启' }; })() : (() => {
return { status: 'missing' };
})();
}

interface AndroidPermissionSpecRow {
  readonly item: PermissionItemConfig;
  readonly check: (deps: AndroidPermissionChecklistDeps) => Promise<PermissionCheckResult>;
  readonly request: (deps: AndroidPermissionChecklistDeps) => Promise<PermissionCheckResult>;
}

export const ANDROID_PERMISSION_SPEC_TABLE: readonly AndroidPermissionSpecRow[] = [
  {
    item: {
      id: 'notifications',
      title: '通知权限',
      description: '用于保活连接状态提醒与附件/文件消息推送',
      required: true,
    },
    check: async (deps) => mapNotificationStatus((await deps.checkNotifications()).display),
    request: async (deps) => mapNotificationStatus((await deps.requestNotifications()).display),
  },
  {
    item: {
      id: 'microphone',
      title: '麦克风权限',
      description: '用于虚拟麦克风语音输入到远端电脑',
      required: true,
    },
    check: async (deps) => ((await deps.checkMicrophone()).granted ? { status: 'granted' } : { status: 'missing' }),
    request: async (deps) => (
      (await deps.requestMicrophone()).granted
        ? { status: 'granted' }
        : { status: 'denied', detail: '未授予麦克风权限，请在系统设置中开启' }
    ),
  },
  {
    item: {
      id: 'storage',
      title: '文件与存储权限',
      description: '用于本地文件浏览、上传与下载保存',
      required: true,
      opensSystemSettings: true,
    },
    check: async (deps) => (
      (await deps.checkStorage()).granted
        ? { status: 'granted' }
        : { status: 'missing', detail: '点击后将跳转系统所有文件访问授权页' }
    ),
    request: async (deps) => (
      (await deps.requestStorage()).granted
        ? { status: 'granted' }
        : { status: 'missing', detail: '请在系统设置中开启后返回应用' }
    ),
  },
  {
    item: {
      id: 'install-packages',
      title: '应用内安装权限',
      description: '用于在线更新时直接安装新版 APK',
      required: true,
      opensSystemSettings: true,
    },
    check: async (deps) => (
      (await deps.checkInstallPackages()).allowed
        ? { status: 'granted' }
        : { status: 'missing', detail: '点击后将跳转允许安装未知应用设置页' }
    ),
    request: async (deps) => {
      await deps.openInstallPackageSettings();
      return (await deps.checkInstallPackages()).allowed
        ? { status: 'granted' }
        : { status: 'missing', detail: '请在系统设置中开启后返回应用' };
    },
  },
];

export const ANDROID_PERMISSION_ITEMS: readonly PermissionItemConfig[] =
  ANDROID_PERMISSION_SPEC_TABLE.map((row) => row.item);

const ANDROID_PERMISSION_SPEC_BY_ID: ReadonlyMap<string, AndroidPermissionSpecRow> = new Map(
  ANDROID_PERMISSION_SPEC_TABLE.map((row) => [row.item.id, row]),
);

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
        ((active && state.isActive) ? (() => { onResume(); })() : undefined);
      }).then((listener) => {
return (!active) ? (() => {
          void listener.remove();
          return;
        })() : (() => {
handle = listener;
})();
}).catch(() => {});
      return () => {
        active = false;
        ((handle) ? (() => {
          void handle.remove();
          handle = null;
        })() : undefined);
      };
    },
  };
}

export function createAndroidPermissionChecklistAdapter(
  overrides: Partial<AndroidPermissionChecklistDeps> = {},
): PermissionChecklistAdapter {
  const deps: AndroidPermissionChecklistDeps = { ...defaultDeps(), ...overrides };

  const checkOne = async (id: string): Promise<PermissionCheckResult> => {
const spec = ANDROID_PERMISSION_SPEC_BY_ID.get(id);
return (!spec) ? (() => { return { status: 'unsupported' }; })() : (async () => {
try {
      return await spec.check(deps);
    } catch (error) {
      return {
        status: 'denied',
        detail: error instanceof Error ? error.message : String(error),
      };
    }
})();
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
      const spec = ANDROID_PERMISSION_SPEC_BY_ID.get(id);
      return spec ? spec.request(deps) : { status: 'unsupported' };
    },
    subscribeAppResume: deps.subscribeAppResume,
  };
}
