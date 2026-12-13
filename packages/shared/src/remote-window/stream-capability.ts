import type { RelayRegisteredApp } from '../connection/relay-directory';
import { createStorageSchemaTable, type StorageLike } from '../fsm/storage-schema-table';
import { evaluateEnabledOpsTable, evaluateFsmTable, type FsmEnabledOpRow, type FsmTransitionRow } from '../fsm/table-engine';

export interface HostStreamCapabilityInput {
  platform?: string | null;
  daemonVersion?: string | null;
  relayApps?: ReadonlyArray<Pick<RelayRegisteredApp, 'appId' | 'status' | 'capabilities'>> | null;
  healthMediaAvailable?: boolean | null;
}

/**
 * Single-owner truth for whether a host can actually serve remote-window video streams.
 *
 * Rules (no optimistic false positives):
 * 1. Live `/health` `mediaAvailable` boolean is authoritative when present.
 * 2. Otherwise, an explicit `zterm-media` (or `remote-window-stream` capability) entry
 *    published in Relay `directory.apps` is authoritative (`status === 'online'`).
 * 3. Fallback for legacy daemons not yet publishing `zterm-media`: only `darwin` and
 *    `win32` desktop daemons (excluding `lite-*`) are eligible. Headless `linux` / VPS /
 *    unknown platforms return `false` unless explicitly confirmed by (1) or (2).
 */
// @table:decisions object=HostStreamCapability module=remote-window
const HOST_STREAM_CAPABILITY = [
  { state: 'observed', fact: 'healthDenied', op: 'disable' },
  { state: 'observed', fact: 'healthAvailable', op: 'enable' },
  { state: 'observed', fact: 'relayUnavailable', op: 'disable' },
  { state: 'observed', fact: 'relayOnline', op: 'enable' },
  { state: 'observed', fact: 'legacyDesktop', op: 'enable' },
  { state: 'observed', fact: 'noMediaEvidence', op: 'disable' },
] as const;

export function resolveHostStreamCapability(input: HostStreamCapabilityInput): boolean {
  const apps = input.relayApps ?? [];
  const mediaApp = apps.find(
    (app) => app.appId === 'zterm-media' || app.capabilities?.includes('remote-window-stream'),
  );
  const platform = (input.platform || '').trim().toLowerCase();
  const version = (input.daemonVersion || '').trim().toLowerCase();
  const facts = {
    healthDenied: input.healthMediaAvailable === false,
    healthAvailable: input.healthMediaAvailable === true,
    relayUnavailable: mediaApp !== undefined && mediaApp.status !== 'online',
    relayOnline: mediaApp?.status === 'online',
    legacyDesktop: !version.startsWith('lite-') && (platform === 'darwin' || platform === 'win32'),
    noMediaEvidence: true,
  };
  return HOST_STREAM_CAPABILITY.find((row) => facts[row.fact])?.op === 'enable';
}

type StreamCatalogState = 'unavailable' | 'discoverable' | 'checking' | 'failed' | 'empty' | 'ready';
type StreamCatalogObservation = {
  available: boolean;
  loading?: boolean;
  failed?: boolean;
  targetCount?: number;
};
type StreamCatalogMemory = { state: StreamCatalogState };
type StreamCatalogOp = 'readCatalog' | 'startStream';

// The existing directory request owns its observation. This table only derives
// the current view and its actions, so an earlier directory cannot authorize Start.
// @table:transitions object=HostStreamCatalog module=remote-window initial=discoverable terminal=unavailable,checking,failed,empty,ready
const STREAM_CATALOG_TRANSITIONS = [
  { from: 'discoverable', op: 'mediaUnavailable', to: 'unavailable' },
  { from: 'discoverable', op: 'catalogPending', to: 'checking' },
  { from: 'discoverable', op: 'catalogFailed', to: 'failed' },
  { from: 'discoverable', op: 'catalogEmpty', to: 'empty' },
  { from: 'discoverable', op: 'targetsObserved', to: 'ready' },
  { from: 'discoverable', op: 'catalogUnrequested', to: 'discoverable' },
] as const;
type StreamCatalogEvent = { type: (typeof STREAM_CATALOG_TRANSITIONS)[number]['op'] };

const STREAM_CATALOG_ENGINE_ROWS: readonly FsmTransitionRow<
  StreamCatalogState, StreamCatalogMemory, StreamCatalogEvent
>[] = STREAM_CATALOG_TRANSITIONS.map(({ from, op, to }) => ({ from, on: op, to }));

const STREAM_CATALOG_OPERATIONS: readonly FsmEnabledOpRow<
  StreamCatalogState, StreamCatalogMemory, StreamCatalogOp
>[] = [
  { op: 'readCatalog', allowedStates: ['discoverable', 'failed', 'empty', 'ready'], disabledReason: 'catalog_unavailable_or_loading' },
  { op: 'startStream', allowedStates: ['ready'], disabledReason: 'current_catalog_has_no_selectable_targets' },
];

export function projectHostStreamCatalog(observation: StreamCatalogObservation) {
  const facts = {
    mediaUnavailable: !observation.available,
    catalogPending: observation.loading === true,
    catalogFailed: observation.failed === true,
    catalogEmpty: observation.targetCount === 0,
    targetsObserved: (observation.targetCount ?? 0) > 0,
    catalogUnrequested: observation.targetCount === undefined,
  };
  const event = STREAM_CATALOG_TRANSITIONS.find((row) => facts[row.op]);
  const initial: StreamCatalogMemory = { state: 'discoverable' };
  const memory = event
    ? evaluateFsmTable(STREAM_CATALOG_ENGINE_ROWS, initial, { type: event.op }, undefined).memory
    : { state: 'unavailable' } as const;
  const availableOperations = evaluateEnabledOpsTable(STREAM_CATALOG_OPERATIONS, memory, undefined)
    .filter((operation) => operation.enabled)
    .map((operation) => operation.op);
  return { state: memory.state, availableOperations };
}

export interface RemoteStreamHistoryEntry {
  id: string;
  hostKey: string;
  appBundleId?: string;
  hostId?: string;
  hostLabel: string;
  targetId?: string;
  targetTitle: string;
  windowTitle?: string;
  targetKind?: 'desktop' | 'app-window' | 'browser';
  updatedAt: number;
}

export const REMOTE_STREAM_HISTORY_STORAGE_KEY = 'zterm:remote-window:stream-history:v1';
const MAX_STREAM_HISTORY_ENTRIES = 8;

const isRemoteStreamHistoryEntry = (item: unknown): item is RemoteStreamHistoryEntry => (
  Boolean(item)
  && typeof item === 'object'
  && typeof (item as RemoteStreamHistoryEntry).id === 'string'
  && typeof (item as RemoteStreamHistoryEntry).hostKey === 'string'
  && typeof (item as RemoteStreamHistoryEntry).hostLabel === 'string'
  && typeof (item as RemoteStreamHistoryEntry).targetTitle === 'string'
  && ['targetId', 'appBundleId', 'windowTitle'].every(key =>
    !(key in item!) || typeof (item as Record<string, unknown>)[key] === 'string')
  && typeof (item as RemoteStreamHistoryEntry).updatedAt === 'number'
);

export const REMOTE_STREAM_HISTORY_STORAGE_TABLE = createStorageSchemaTable({
  entries: {
    kind: 'custom',
    key: REMOTE_STREAM_HISTORY_STORAGE_KEY,
    fallback: [] as RemoteStreamHistoryEntry[],
    parse(raw) {
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed)
        ? parsed.filter(isRemoteStreamHistoryEntry).slice(0, MAX_STREAM_HISTORY_ENTRIES)
        : [];
    },
    serialize: (entries) => JSON.stringify(entries),
  },
});

const toStorageLike = (
  storage: Pick<Storage, 'getItem'> | Pick<Storage, 'getItem' | 'setItem'> | null | undefined,
): StorageLike | null | undefined => (
  storage === undefined
    ? undefined
    : storage
      ? {
          getItem: (key) => storage.getItem(key),
          setItem: (key, value) => {
            if ('setItem' in storage && typeof storage.setItem === 'function') {
              storage.setItem(key, value);
            }
          },
          removeItem: () => {},
        }
      : null
);

export function readRemoteStreamHistory(
  storage?: Pick<Storage, 'getItem'> | null,
): RemoteStreamHistoryEntry[] {
  return REMOTE_STREAM_HISTORY_STORAGE_TABLE.entries.read(toStorageLike(storage));
}

export function recordRemoteStreamHistory(
  entry: Omit<RemoteStreamHistoryEntry, 'id' | 'updatedAt'> & { updatedAt?: number },
  storage?: Pick<Storage, 'getItem' | 'setItem'> | null,
): RemoteStreamHistoryEntry[] {
  const hostKey = entry.hostKey.trim();
  const targetTitle = entry.targetTitle.trim() || '桌面';
  const id = `${hostKey}::${entry.targetId?.trim() || targetTitle}`;
  const nextItem: RemoteStreamHistoryEntry = {
    ...entry,
    id,
    hostKey,
    targetTitle,
    updatedAt: entry.updatedAt ?? Date.now(),
  };
  const next = [nextItem, ...readRemoteStreamHistory(storage).filter((item) => item.id !== id)].slice(
    0,
    MAX_STREAM_HISTORY_ENTRIES,
  );
  REMOTE_STREAM_HISTORY_STORAGE_TABLE.entries.write(next, toStorageLike(storage));
  return next;
}
