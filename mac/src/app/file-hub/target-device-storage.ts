// @policy-table
import type { Host } from '@zterm/shared';

export const LAST_FILE_HUB_TARGET_STORAGE_KEY = 'zterm:file-hub:last-target:v1';

export interface FileHubTargetCapsuleOption {
  readonly id: string;
  readonly label: string;
  readonly hostId?: string;
}

export function readLastFileHubTarget(): string {
  try {
    const raw = typeof localStorage !== 'undefined'
      ? localStorage.getItem(LAST_FILE_HUB_TARGET_STORAGE_KEY)
      : null;
    const trimmed = typeof raw === 'string' ? raw.trim() : '';
    return trimmed || 'all';
  } catch {
    return 'all';
  }
}

export function writeLastFileHubTarget(targetId: string): void {
  const normalized = targetId.trim() || 'all';
  try {
    typeof localStorage !== 'undefined'
      ? localStorage.setItem(LAST_FILE_HUB_TARGET_STORAGE_KEY, normalized)
      : undefined;
  } catch {
    // Ignore storage quota/privacy failures
  }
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
