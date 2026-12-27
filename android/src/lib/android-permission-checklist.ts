import { App as CapacitorApp } from '@capacitor/app';
import { Capacitor } from '@capacitor/core';
import { LocalNotifications } from '@capacitor/local-notifications';
import type {
  PermissionCheckResult,
  PermissionChecklistAdapter,
  PermissionItemConfig,
} from '@zterm/shared';
import {
  decideBatteryOptimizationCheck,
  decideBatteryOptimizationRequest,
  decideHostAccessibilityCheck,
  decideHostCaptureCheck,
  decideHostCaptureRequestStrategy,
  decideNotificationPermissionStatus,
} from './android-permission-checklist-policy';
import { APP_VERSION } from './app-version';
import {
  AndroidDaemonHostPlugin,
  type AndroidHostRomChecklist,
  type AndroidHostStatus,
} from '../plugins/AndroidDaemonHostPlugin';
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
  getRomChecklist?: () => Promise<AndroidHostRomChecklist>;
  openPermissionSettings?: (actionKey: string) => Promise<{ opened: boolean }>;
  getHostStatus?: () => Promise<AndroidHostStatus>;
  requestMediaProjection?: () => Promise<AndroidHostStatus>;
  startRootWorker?: () => Promise<AndroidHostStatus>;
  startShizukuWorker?: () => Promise<AndroidHostStatus>;
  enableAccessibilityAuto?: () => Promise<{ ok: boolean; enabled: boolean }>;
  subscribeAppResume?: (onResume: () => void) => () => void;
  subscribeHostStatusChange?: (onChange: () => void) => () => void;
}

function isHostActive(status: AndroidHostStatus | null | undefined): boolean {
  return Boolean(status && (status.state === 'running' || status.state === 'starting'));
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
    check: async (deps) => decideNotificationPermissionStatus((await deps.checkNotifications()).display),
    request: async (deps) => decideNotificationPermissionStatus((await deps.requestNotifications()).display),
  },
  {
    item: {
      id: 'battery-optimization',
      title: '后台保活与电池优化',
      description: '防止系统冻结后台推流进程导致视频卡顿、延迟或断连',
      required: true,
      opensSystemSettings: true,
    },
    check: async (deps) => {
      const checklist = deps.getRomChecklist ? await deps.getRomChecklist() : null;
      const battery = checklist?.items.find((entry) => entry.id === 'battery_optimization');
      const romHint = checklist?.items.find((entry) => entry.id === 'rom_autostart');
      const action = decideBatteryOptimizationCheck({
        hasRomChecklist: Boolean(checklist),
        hasBatteryItem: Boolean(battery),
        batteryOk: battery?.status === 'ok',
        hasRomHint: Boolean(romHint?.detail),
      });
      switch (action) {
        case 'unsupported':
          return { status: 'unsupported' };
        case 'granted':
          return { status: 'granted' };
        case 'missing-with-rom-hint':
          return { status: 'missing', detail: `未忽略电池优化。${romHint?.detail ?? ''}` };
        case 'missing-default':
          return { status: 'missing', detail: '点击后将请求忽略电池优化，避免后台冻结或被杀' };
      }
    },
    request: async (deps) => {
      await deps.openPermissionSettings?.('battery');
      const checklist = deps.getRomChecklist ? await deps.getRomChecklist() : null;
      const battery = checklist?.items.find((entry) => entry.id === 'battery_optimization');
      const action = decideBatteryOptimizationRequest({
        hasRomChecklist: Boolean(checklist),
        batteryOk: battery?.status === 'ok',
      });
      switch (action) {
        case 'unsupported':
          return { status: 'unsupported' };
        case 'granted':
          return { status: 'granted' };
        case 'missing':
          return { status: 'missing', detail: '请在系统电池设置中设为无限制/允许完全后台行为后返回' };
      }
    },
  },
  {
    item: {
      id: 'host-capture',
      title: '本机被控画面采集',
      description: '用于开启本机被控端时的硬件视频采集与屏幕镜像',
      required: false,
      opensSystemSettings: true,
    },
    check: async (deps) => {
      const status = deps.getHostStatus ? await deps.getHostStatus() : null;
      const action = decideHostCaptureCheck({
        hasGetHostStatus: Boolean(deps.getHostStatus),
        hostActive: isHostActive(status),
        hasCaptureReady: Boolean(status?.privilegedWorkerConnected || status?.mediaProjectionGranted),
      });
      switch (action) {
        case 'unsupported':
          return { status: 'unsupported' };
        case 'granted':
          return { status: 'granted' };
        case 'missing':
          return { status: 'missing', detail: '特权采集服务或屏幕采集授权已中断，请重新激活' };
      }
    },
    request: async (deps) => {
      const status = deps.getHostStatus ? await deps.getHostStatus() : null;
      const strategy = decideHostCaptureRequestStrategy({
        hasGetHostStatus: Boolean(deps.getHostStatus),
        prefersRoot: Boolean(status && (status.preferredMode === 'root' || status.rootAvailable)),
        prefersShizukuReady: Boolean(status && status.preferredMode === 'shizuku' && status.shizukuPermissionGranted),
      });
      if (strategy === 'unsupported') {
        return { status: 'unsupported' };
      }
      if (strategy === 'try-root-then-projection') {
        const next = await deps.startRootWorker?.();
        if (next?.privilegedWorkerConnected) {
          return { status: 'granted' };
        }
      }
      if (strategy === 'try-shizuku-then-projection') {
        const next = await deps.startShizukuWorker?.();
        if (next?.privilegedWorkerConnected) {
          return { status: 'granted' };
        }
      }
      const fallback = await deps.requestMediaProjection?.();
      if (fallback?.privilegedWorkerConnected || fallback?.mediaProjectionGranted) {
        return { status: 'granted' };
      }
      return {
        status: 'missing',
        detail: '未完成采集授权，请在弹窗中允许屏幕共享或重连特权服务',
      };
    },
  },
  {
    item: {
      id: 'host-accessibility',
      title: '本机无障碍控制',
      description: '非特权模式下用于远端触摸与按键注入',
      required: false,
      opensSystemSettings: true,
    },
    check: async (deps) => {
      const status = deps.getHostStatus ? await deps.getHostStatus() : null;
      const action = decideHostAccessibilityCheck({
        hasGetHostStatus: Boolean(deps.getHostStatus),
        hostActive: isHostActive(status),
        privilegedWorkerConnected: Boolean(status?.privilegedWorkerConnected),
        accessibilityEnabled: Boolean(status?.accessibilityEnabled),
      });
      switch (action) {
        case 'unsupported':
          return { status: 'unsupported' };
        case 'granted':
          return { status: 'granted' };
        case 'missing':
          return { status: 'missing', detail: '无障碍服务已被系统关闭，请重新开启以恢复触摸控制' };
      }
    },
    request: async (deps) => {
      const result = await deps.enableAccessibilityAuto?.();
      if (result?.enabled) {
        return { status: 'granted' };
      }
      return {
        status: 'missing',
        detail: '请在系统无障碍设置中启用 zterm 后返回应用',
      };
    },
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
    getRomChecklist: () => AndroidDaemonHostPlugin.getRomChecklist(),
    openPermissionSettings: (actionKey) => AndroidDaemonHostPlugin.openPermissionSettings({ actionKey }),
    getHostStatus: () => AndroidDaemonHostPlugin.getStatus(),
    requestMediaProjection: () => AndroidDaemonHostPlugin.requestMediaProjection(),
    startRootWorker: () => AndroidDaemonHostPlugin.startRootWorker(),
    startShizukuWorker: () => AndroidDaemonHostPlugin.startShizukuWorker(),
    enableAccessibilityAuto: () => AndroidDaemonHostPlugin.enableAccessibilityAuto({ openSettingsFallback: true }),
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
    subscribeHostStatusChange: (onChange) => {
      let active = true;
      let handle: { remove: () => Promise<void> } | null = null;
      void AndroidDaemonHostPlugin.addListener('hostStatusChanged', () => {
        if (active) {
          onChange();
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

async function runPermissionCheck(
  deps: AndroidPermissionChecklistDeps,
  spec: AndroidPermissionSpecRow | undefined,
): Promise<PermissionCheckResult> {
  if (!spec) {
    return { status: 'unsupported' };
  }
  try {
    return await spec.check(deps);
  } catch (error) {
    return {
      status: 'denied',
      detail: error instanceof Error ? error.message : String(error),
    };
  }
}

export function createAndroidPermissionChecklistAdapter(
  overrides: Partial<AndroidPermissionChecklistDeps> = {},
): PermissionChecklistAdapter {
  const deps: AndroidPermissionChecklistDeps = { ...defaultDeps(), ...overrides };

  return {
    platform: 'android',
    enabled: deps.isNativeAndroid(),
    storageVersionKey: deps.versionKey,
    items: ANDROID_PERMISSION_ITEMS,
    async checkAll() {
      const entries = await Promise.all(
        ANDROID_PERMISSION_ITEMS.map(async (item) => [
          item.id,
          await runPermissionCheck(deps, ANDROID_PERMISSION_SPEC_BY_ID.get(item.id)),
        ] as const),
      );
      return Object.fromEntries(entries);
    },
    async requestOne(id: string) {
      const spec = ANDROID_PERMISSION_SPEC_BY_ID.get(id);
      return spec ? spec.request(deps) : { status: 'unsupported' };
    },
    subscribeAppResume: deps.subscribeAppResume,
    subscribePermissionChange: deps.subscribeHostStatusChange,
  };
}
