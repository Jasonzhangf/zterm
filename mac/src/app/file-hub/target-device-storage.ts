// @policy-table
import { createStorageSchemaTable, type Host } from '@zterm/shared';

export const LAST_FILE_HUB_TARGET_STORAGE_KEY = 'zterm:file-hub:last-target:v1';

const FILE_HUB_TARGET_STORAGE = createStorageSchemaTable({
  lastTarget: {
    kind: 'custom',
    key: LAST_FILE_HUB_TARGET_STORAGE_KEY,
    fallback: 'all',
    parse: (raw: string | null) => {
      const trimmed = typeof raw === 'string' ? raw.trim() : '';
      return trimmed || 'all';
    },
    serialize: (value: string) => value.trim() || 'all',
    onWriteError: 'ignore',
  },
});

export interface FileHubTargetCapsuleOption {
  readonly id: string;
  readonly label: string;
  readonly hostId?: string;
}

export function readLastFileHubTarget(): string {
  return FILE_HUB_TARGET_STORAGE.lastTarget.read();
}

export function writeLastFileHubTarget(targetId: string): void {
  FILE_HUB_TARGET_STORAGE.lastTarget.write(targetId.trim() || 'all');
}

export function buildFileHubTargetOptions(hosts: readonly Host[]): FileHubTargetCapsuleOption[] {
  const byKey = new Map<string, FileHubTargetCapsuleOption>([
    ['all', { id: 'all', label: '全部设备' }],
  ]);
  for (const host of hosts) {
    const targetId = (host.relayDeviceId || host.daemonHostId || host.name || host.id || '').trim();
    const key = targetId.toLowerCase();
    const shouldAdd = Boolean(key) && !byKey.has(key);
    void (shouldAdd && byKey.set(key, {
      id: targetId,
      label: host.name || targetId,
      hostId: host.id,
    }));
  }
  return Array.from(byKey.values());
}

export function formatFileHubTargetPayload(targetId: string): string[] {
  const normalized = targetId.trim();
  return !normalized || normalized === 'all' || normalized === '*' ? ['all'] : [normalized];
}

export function resolveLocalMacAudienceKeys(localHostName?: string | null): string[] {
  const keys = ['mac', 'macos', 'darwin'];
  const trimmed = typeof localHostName === 'string' ? localHostName.trim() : '';
  return trimmed ? [trimmed, ...keys] : keys;
}
