// @policy-table
import { createStorageSchemaTable, type Host } from '@zterm/shared';
import { evalV3ChipCold } from '@zterm/shared/chips/v3-chip-wasm';

export const LAST_FILE_HUB_TARGET_STORAGE_KEY = 'zterm:file-hub:last-target:v1';

function evalMacOps<TRes>(req: Record<string, unknown>): TRes {
  return evalV3ChipCold<Record<string, unknown>, TRes>('mac_ops_eval', req);
}

function parseLastTarget(raw: string | null): string {
  return (typeof raw === 'string' && raw.trim()) || 'all';
}

function serializeLastTarget(value: string): string {
  return value.trim() || 'all';
}

const FILE_HUB_TARGET_STORAGE = createStorageSchemaTable({
  lastTarget: {
    kind: 'custom',
    key: LAST_FILE_HUB_TARGET_STORAGE_KEY,
    fallback: 'all',
    parse: parseLastTarget,
    serialize: serializeLastTarget,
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
  FILE_HUB_TARGET_STORAGE.lastTarget.write(targetId);
}

function extractHostTargetId(host: Host): string {
  return (host.relayDeviceId || host.daemonHostId || host.name || host.id || '').trim();
}

export function buildFileHubTargetOptions(hosts: readonly Host[]): FileHubTargetCapsuleOption[] {
  const targetIds = Array.from(hosts, extractHostTargetId);
  const { indices } = evalMacOps<{ indices: number[] }>({
    op: 'select-file-hub-target-indices',
    targetIds,
  });
  function toOption(idx: number): FileHubTargetCapsuleOption {
    const host = hosts[idx]!;
    const targetId = targetIds[idx]!;
    return {
      id: targetId,
      label: host.name || targetId,
      hostId: host.id,
    };
  }
  return [{ id: 'all', label: '全部设备' }, ...Array.from(indices, toOption)];
}

export function formatFileHubTargetPayload(targetId: string): string[] {
  return [
    evalMacOps<{ targetId: string }>({
      op: 'format-file-hub-target',
      targetId,
    }).targetId,
  ];
}

export function resolveLocalMacAudienceKeys(localHostName?: string | null): string[] {
  return evalMacOps<{ keys: string[] }>({
    op: 'local-desktop-audience-keys',
    localHostName: localHostName ?? null,
  }).keys;
}
