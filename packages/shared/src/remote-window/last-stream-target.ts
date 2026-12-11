import type { RemoteWindowStreamTargetManifest } from '../connection/remote-window-protocol';
import { isDesktopDisplayTarget } from './remote-window-semantics';

export const LAST_STREAM_TARGET_STORAGE_KEY = 'zterm:last-stream-target-by-host:v1';

export interface RememberedStreamTarget {
  streamTargetId: string;
  ownerName?: string;
  title?: string;
  isDesktop?: boolean;
  updatedAtMs: number;
}

function normalizeKey(raw: string | null | undefined): string {
  return (raw || '').trim().toLowerCase();
}

function readStore(): Record<string, RememberedStreamTarget> {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return {};
    const raw = window.localStorage.getItem(LAST_STREAM_TARGET_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, RememberedStreamTarget>) : {};
  } catch {
    return {};
  }
}

export function readRememberedStreamTarget(hostKey: string | null | undefined): RememberedStreamTarget | null {
  const key = normalizeKey(hostKey);
  if (!key) return null;
  const entry = readStore()[key];
  if (!entry || typeof entry.streamTargetId !== 'string' || !entry.streamTargetId) {
    return null;
  }
  return entry;
}

export function writeRememberedStreamTarget(
  hostKey: string | null | undefined,
  target: RemoteWindowStreamTargetManifest | null | undefined,
): void {
  const key = normalizeKey(hostKey);
  if (!key || !target?.streamTargetId) return;
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    const store = readStore();
    store[key] = {
      streamTargetId: target.streamTargetId,
      ownerName: target.videoTarget?.ownerName?.trim() || undefined,
      title: target.videoTarget?.title?.trim() || undefined,
      isDesktop: isDesktopDisplayTarget(target),
      updatedAtMs: Date.now(),
    };
    window.localStorage.setItem(LAST_STREAM_TARGET_STORAGE_KEY, JSON.stringify(store));
  } catch {
    // ignore storage quota errors
  }
}

type MatchRule = {
  id: string;
  match: (target: RemoteWindowStreamTargetManifest, remembered: RememberedStreamTarget) => boolean;
};

/**
 * Declarative priority-ordered target matcher table:
 * 1. Exact streamTargetId
 * 2. Desktop display (when last target was desktop)
 * 3. Same ownerName + title (case-insensitive)
 * 4. Same ownerName (handles app restart with new pid/windowId)
 */
const REMEMBERED_TARGET_MATCH_TABLE: readonly MatchRule[] = [
  {
    id: 'exact-id',
    match: (t, r) => t.streamTargetId === r.streamTargetId,
  },
  {
    id: 'desktop-display',
    match: (t, r) => Boolean(r.isDesktop) && isDesktopDisplayTarget(t),
  },
  {
    id: 'owner-and-title',
    match: (t, r) => {
      const ro = normalizeKey(r.ownerName);
      const rt = normalizeKey(r.title);
      return Boolean(ro && rt)
        && normalizeKey(t.videoTarget?.ownerName) === ro
        && normalizeKey(t.videoTarget?.title) === rt;
    },
  },
  {
    id: 'owner-only',
    match: (t, r) => {
      const ro = normalizeKey(r.ownerName);
      return Boolean(ro) && !r.isDesktop && normalizeKey(t.videoTarget?.ownerName) === ro;
    },
  },
];

export function matchRememberedStreamTarget(
  targets: readonly RemoteWindowStreamTargetManifest[],
  remembered: RememberedStreamTarget | null | undefined,
): RemoteWindowStreamTargetManifest | null {
  if (!remembered || targets.length === 0) return null;
  for (const rule of REMEMBERED_TARGET_MATCH_TABLE) {
    const found = targets.find((target) => rule.match(target, remembered));
    if (found) return found;
  }
  return null;
}
