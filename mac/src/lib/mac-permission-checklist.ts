// @policy-table
import type {
  PermissionCheckResult,
  PermissionChecklistAdapter,
  PermissionItemConfig,
} from '@zterm/shared';

export const MAC_PERMISSION_ITEMS: readonly PermissionItemConfig[] = [
  {
    id: 'screen-recording',
    title: '屏幕录制权限',
    description: '用于远程窗口画面采集与截屏，点击后自动注册到系统设置列表',
    required: true,
    opensSystemSettings: true,
  },
  {
    id: 'accessibility',
    title: '辅助功能权限',
    description: '用于远程窗口键鼠控制与快捷键透传，点击后自动注册到系统设置列表',
    required: true,
    opensSystemSettings: true,
  },
  {
    id: 'microphone',
    title: '麦克风权限',
    description: '用于虚拟麦克风语音采集与传输',
    required: true,
  },
];

export interface MacPermissionsBridge {
  checkAll: () => Promise<Record<string, PermissionCheckResult>>;
  request: (id: 'screen-recording' | 'accessibility' | 'microphone') => Promise<PermissionCheckResult>;
}

function resolveDefaultBridge(): MacPermissionsBridge | null {
return (typeof window === 'undefined') ? (() => { return null; })() : (() => {
const macApi = (window as unknown as { ztermMac?: { permissions?: MacPermissionsBridge } }).ztermMac;
return macApi?.permissions ?? null;
})();
}

export function createMacPermissionChecklistAdapter(
  bridge: MacPermissionsBridge | null = resolveDefaultBridge(),
): PermissionChecklistAdapter {
  return {
    platform: 'mac',
    enabled: Boolean(bridge),
    storageVersionKey: 'mac-v1',
    items: MAC_PERMISSION_ITEMS,
    async checkAll() {
return (!bridge) ? (() => {
        return {};
      })() : (() => {
return bridge.checkAll();
})();
},
    async requestOne(id: string) {
return (!bridge) ? (() => {
        return { status: 'unsupported' };
      })() : (id === 'screen-recording' || id === 'accessibility' || id === 'microphone') ? (() => {
        return bridge.request(id);
      })() : (() => {
return { status: 'unsupported' };
})();
},
  };
}
