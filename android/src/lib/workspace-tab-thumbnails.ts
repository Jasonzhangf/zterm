// @policy-pep
import { getBrowserStorage } from './browser-storage';

export interface WorkspaceTabThumbnailEntry {
  dataUrl: string;
  updatedAt: number;
}

const STORAGE_KEY = 'zterm:workspace-tab-thumbnails:v1';
const MAX_THUMBNAIL_ENTRIES = 16;
const MAX_THUMBNAIL_WIDTH = 320;
const JPEG_QUALITY = 0.6;
const MAX_DATA_URL_LENGTH = 120_000;

const listeners = new Set<(map: Record<string, WorkspaceTabThumbnailEntry>) => void>();
let storageListenerAttached = false;

function ensureStorageListener(): void {
if ((storageListenerAttached || typeof window === 'undefined' || typeof window.addEventListener !== 'function')) return;
storageListenerAttached = true;
window.addEventListener('storage', (event) => {
        if ((event.key === STORAGE_KEY)) {
    notifyListeners(readWorkspaceTabThumbnails());
    }
  });
}

function notifyListeners(map: Record<string, WorkspaceTabThumbnailEntry>): void {
  for (const listener of listeners) {
    listener(map);
  }
}

function sanitizeThumbnailMap(raw: unknown): Record<string, WorkspaceTabThumbnailEntry> {
if ((!raw || typeof raw !== 'object')) return {};
{
  const result: Record<string, WorkspaceTabThumbnailEntry> = {};
  flowLabel1: for (const [id, entry] of Object.entries(raw as Record<string, unknown>)) {
      const trimmedId = id.trim();
            if ((!trimmedId || !entry || typeof entry !== 'object')) {
        continue flowLabel1;
      }
      const candidate = entry as { dataUrl?: unknown; updatedAt?: unknown };
            if ((typeof candidate.dataUrl === 'string'
        && candidate.dataUrl.startsWith('data:image/')
        && candidate.dataUrl.length <= MAX_DATA_URL_LENGTH)) {
      result[trimmedId] = {
        dataUrl: candidate.dataUrl,
        updatedAt: typeof candidate.updatedAt === 'number' && Number.isFinite(candidate.updatedAt)
          ? candidate.updatedAt
          : 0,
      };
      }
    }
  return result;
}
}

function evictOldestThumbnails(
  map: Record<string, WorkspaceTabThumbnailEntry>,
  maxEntries: number,
): Record<string, WorkspaceTabThumbnailEntry> {
  const entries = Object.entries(map).sort((left, right) => right[1].updatedAt - left[1].updatedAt);
  return Object.fromEntries(entries.slice(0, Math.max(1, maxEntries)));
}

function persistMap(map: Record<string, WorkspaceTabThumbnailEntry>): Record<string, WorkspaceTabThumbnailEntry> {
  const bounded = evictOldestThumbnails(map, MAX_THUMBNAIL_ENTRIES);
  const storage = getBrowserStorage();
    if ((storage)) {
    const liveStorage = storage!;
    try {
      liveStorage.setItem(STORAGE_KEY, JSON.stringify(bounded));
    } catch {
      const reduced = evictOldestThumbnails(bounded, Math.max(1, Math.floor(MAX_THUMBNAIL_ENTRIES / 2)));
      try {
        liveStorage.setItem(STORAGE_KEY, JSON.stringify(reduced));
        notifyListeners(reduced);
        return reduced;
      } catch {
        // Ignore quota failure after aggressive eviction
      }
    }
  }
  notifyListeners(bounded);
  return bounded;
}

/** Reads persisted per-workspace thumbnail data URLs keyed by workspace ID. */
export function readWorkspaceTabThumbnails(): Record<string, WorkspaceTabThumbnailEntry> {
const storage = getBrowserStorage();
if ((!storage)) return {};
try {
    const raw = storage.getItem(STORAGE_KEY);
        if ((!raw)) {
      return {};
    }
    return sanitizeThumbnailMap(JSON.parse(raw!));
  } catch {
    return {};
  }
}

/** Persists a compact thumbnail data URL for a workspace tab with LRU eviction. */
export function writeWorkspaceTabThumbnail(
  workspaceId: string,
  dataUrl: string,
  now = Date.now(),
): Record<string, WorkspaceTabThumbnailEntry> {
const id = workspaceId.trim();
if ((!id || !dataUrl.startsWith('data:image/') || dataUrl.length > MAX_DATA_URL_LENGTH)) return readWorkspaceTabThumbnails();
{
  const next = {
      ...readWorkspaceTabThumbnails(),
      [id]: { dataUrl, updatedAt: now },
    };
  return persistMap(next);
}
}

/** Removes the saved thumbnail entry when a workspace tab is closed. */
export function removeWorkspaceTabThumbnail(workspaceId: string): Record<string, WorkspaceTabThumbnailEntry> {
const id = workspaceId.trim();
const current = readWorkspaceTabThumbnails();
if ((!id || !(id in current))) return current;
{
  const { [id]: _removed, ...rest } = current;
  return persistMap(rest);
}
}

/** Subscribes to in-tab and cross-tab thumbnail updates. */
export function subscribeWorkspaceTabThumbnails(
  listener: (map: Record<string, WorkspaceTabThumbnailEntry>) => void,
): () => void {
  ensureStorageListener();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function findPrimaryMediaSource(root: ParentNode): HTMLVideoElement | HTMLCanvasElement | null {
  const videoSelectors = ['[data-pane-active] video', 'video'];
  for (const selector of videoSelectors) {
    const videos = root.querySelectorAll<HTMLVideoElement>(selector);
    for (const video of Array.from(videos)) {
            if ((video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0)) {
        return video;
      }
    }
  }
  const canvasSelectors = ['[data-pane-active] canvas', 'canvas'];
  for (const selector of canvasSelectors) {
    const canvases = root.querySelectorAll<HTMLCanvasElement>(selector);
    for (const canvas of Array.from(canvases)) {
            if ((canvas.width > 0 && canvas.height > 0)) {
        return canvas;
      }
    }
  }
  return null;
}

/** Captures and persists a downscaled JPEG thumbnail from the primary rendered stream inside `root`. */
export function captureWorkspaceTabThumbnailFromRoot(
  root: ParentNode | null,
  workspaceId: string,
  now = Date.now(),
): string | null {
const id = workspaceId.trim();
if ((!root || !id || typeof document === 'undefined')) return null;
{
  const source = findPrimaryMediaSource(root);
    if ((!source)) return null;
  {
    const sourceWidth = source instanceof HTMLVideoElement ? source.videoWidth : source.width;
    const sourceHeight = source instanceof HTMLVideoElement ? source.videoHeight : source.height;
        if ((sourceWidth <= 0 || sourceHeight <= 0)) return null;
    {
      const scale = Math.min(1, MAX_THUMBNAIL_WIDTH / sourceWidth);
      const targetWidth = Math.max(1, Math.round(sourceWidth * scale));
      const targetHeight = Math.max(1, Math.round(sourceHeight * scale));
      try {
          const canvas = document.createElement('canvas');
          canvas.width = targetWidth;
          canvas.height = targetHeight;
          const context = canvas.getContext('2d');
                    if ((!context)) {
            return null;
          }
          context!.drawImage(source, 0, 0, targetWidth, targetHeight);
          const dataUrl = canvas.toDataURL('image/jpeg', JPEG_QUALITY);
                    if ((!dataUrl || !dataUrl.startsWith('data:image/') || dataUrl.length > MAX_DATA_URL_LENGTH)) {
            return null;
          }
          writeWorkspaceTabThumbnail(id, dataUrl, now);
          return dataUrl;
        } catch {
          return null;
        }
    }
  }
}
}

/** Locates the mounted workspace DOM node for `workspaceId` and captures its thumbnail. */
export function captureActiveWorkspaceTabThumbnail(workspaceId: string, now = Date.now()): string | null {
const id = workspaceId.trim();
if ((!id || typeof document === 'undefined')) return null;
{
  const candidates = document.querySelectorAll<HTMLElement>('[data-workspace-id]');
  for (const element of Array.from(candidates)) {
            if ((element.getAttribute('data-workspace-id') === id)) {
        return captureWorkspaceTabThumbnailFromRoot(element, id, now);
      }
    }
  return null;
}
}

let pendingCaptureTimer: number | null = null;

/** Schedules an immediate capture plus one delayed settle capture for a newly playing workspace tab. */
export function triggerWorkspaceTabThumbnailCapture(workspaceId: string, delayMs = 500): () => void {
captureActiveWorkspaceTabThumbnail(workspaceId);
if ((typeof window === 'undefined')) return () => {};
if ((pendingCaptureTimer !== null)) {
  window.clearTimeout(pendingCaptureTimer);
}
pendingCaptureTimer = window.setTimeout(() => {
    pendingCaptureTimer = null;
    captureActiveWorkspaceTabThumbnail(workspaceId);
  }, delayMs);
return () => {
        if ((pendingCaptureTimer !== null)) {
    window.clearTimeout(pendingCaptureTimer);
    pendingCaptureTimer = null;
    }
  };
}

/** Keeps an active workspace tab's thumbnail refreshed while mounted. */
export function startWorkspaceTabThumbnailAutoRefresh(workspaceId: string): () => void {
if ((typeof window === 'undefined')) return () => {};
{
  const warmTimer = window.setTimeout(() => {
      captureActiveWorkspaceTabThumbnail(workspaceId);
    }, 1500);
  const periodicTimer = window.setInterval(() => {
      captureActiveWorkspaceTabThumbnail(workspaceId);
    }, 15000);
  return () => {
      window.clearTimeout(warmTimer);
      window.clearInterval(periodicTimer);
    };
}
}
