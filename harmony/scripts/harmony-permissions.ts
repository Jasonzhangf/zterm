import type { PermissionChecklistAdapter } from '../../packages/shared/src/domain/permission-checklist';

// Android's startup permission checklist (including APK installation) is not
// a Harmony permission implementation. No platform request is made here.
export function createAndroidPermissionChecklistAdapter(): PermissionChecklistAdapter {
  return {
    // Existing adapter contract only labels android/mac. This disabled legacy
    // Android checklist never reads/writes its dismissal state or requests OS IO.
    platform: 'android',
    enabled: false,
    items: [],
    async checkAll() { return {}; },
    async requestOne() { throw new Error('鸿蒙原生权限桥尚未接入'); },
  };
}
