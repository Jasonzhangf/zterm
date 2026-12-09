import type { RelayRegisteredApp } from '../connection/relay-directory';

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
export function resolveHostStreamCapability(input: HostStreamCapabilityInput): boolean {
  if (typeof input.healthMediaAvailable === 'boolean') {
    return input.healthMediaAvailable;
  }
  const apps = input.relayApps ?? [];
  const mediaApp = apps.find(
    (app) => app.appId === 'zterm-media' || app.capabilities?.includes('remote-window-stream'),
  );
  if (mediaApp) {
    return mediaApp.status === 'online';
  }
  const platform = (input.platform || '').trim().toLowerCase();
  const version = (input.daemonVersion || '').trim().toLowerCase();
  if (version.startsWith('lite-')) {
    return false;
  }
  return platform === 'darwin' || platform === 'win32';
}

export interface RemoteStreamHistoryEntry {
  id: string;
  hostKey: string;
  hostId?: string;
  hostLabel: string;
  targetId?: string;
  targetTitle: string;
  targetKind?: 'desktop' | 'app-window' | 'browser';
  updatedAt: number;
}

export const REMOTE_STREAM_HISTORY_STORAGE_KEY = 'zterm:remote-window:stream-history:v1';
const MAX_STREAM_HISTORY_ENTRIES = 8;

export function readRemoteStreamHistory(
  storage: Pick<Storage, 'getItem'> | null | undefined = typeof window !== 'undefined' ? window.localStorage : null,
): RemoteStreamHistoryEntry[] {
  if (!storage) return [];
  try {
    const raw = storage.getItem(REMOTE_STREAM_HISTORY_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item): item is RemoteStreamHistoryEntry => (
        Boolean(item)
        && typeof item === 'object'
        && typeof item.id === 'string'
        && typeof item.hostKey === 'string'
        && typeof item.hostLabel === 'string'
        && typeof item.targetTitle === 'string'
        && typeof item.updatedAt === 'number'
      ))
      .slice(0, MAX_STREAM_HISTORY_ENTRIES);
  } catch {
    return [];
  }
}

export function recordRemoteStreamHistory(
  entry: Omit<RemoteStreamHistoryEntry, 'id' | 'updatedAt'> & { updatedAt?: number },
  storage: Pick<Storage, 'getItem' | 'setItem'> | null | undefined = typeof window !== 'undefined' ? window.localStorage : null,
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
  const existing = readRemoteStreamHistory(storage).filter((item) => item.id !== id);
  const next = [nextItem, ...existing].slice(0, MAX_STREAM_HISTORY_ENTRIES);
  if (storage) {
    try {
      storage.setItem(REMOTE_STREAM_HISTORY_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // ignore storage quota errors
    }
  }
  return next;
}
