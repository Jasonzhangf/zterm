import { getBrowserStorage } from './browser-storage';
import {
  isAndroidNativeDownloadSupported,
  StoragePermissionPlugin,
} from '../plugins/StoragePermissionPlugin';
import { isAndroidShareIntentSupported } from '../plugins/ShareIntentPlugin';
import type { Host } from './types';

export interface HubTargetOption {
  readonly id: string;
  readonly label: string;
  readonly online?: boolean;
}

export const LAST_HUB_TARGET_STORAGE_KEY = 'zterm:file-hub-last-target:v1';

interface HarmonyFileBridgeNative {
  saveFileBase64?: (fileName: string, dataBase64: string, mimeType: string) => string;
  openOrShareFile?: (filePath: string, mimeType: string, mode: string) => string;
}

type HarmonyFileWindow = Window & {
  ZTermHarmonyFileBridge?: HarmonyFileBridgeNative;
  ZTermHarmonyDropBridge?: unknown;
};

export interface HarmonySaveResult {
  readonly ok: boolean;
  readonly path: string;
  readonly fileName: string;
  readonly error?: string;
}

export interface HarmonyActionResult {
  readonly ok: boolean;
  readonly error?: string;
}

export function getHarmonyFileBridge(): HarmonyFileBridgeNative | null {
  if (typeof window === 'undefined') return null;
  return (window as HarmonyFileWindow).ZTermHarmonyFileBridge ?? null;
}

export function readLastHubTarget(): string {
  try {
    const raw = getBrowserStorage()?.getItem(LAST_HUB_TARGET_STORAGE_KEY)?.trim() ?? '';
    return raw.length > 0 ? raw : 'all';
  } catch {
    return 'all';
  }
}

export function writeLastHubTarget(targetId: string): void {
  const normalized = targetId.trim() || 'all';
  try {
    getBrowserStorage()?.setItem(LAST_HUB_TARGET_STORAGE_KEY, normalized);
  } catch {
    // ignore storage quota errors
  }
}

const MIME_BY_EXTENSION_TABLE: Readonly<Record<string, string>> = Object.freeze({
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  bmp: 'image/bmp',
  svg: 'image/svg+xml',
  heic: 'image/heic',
  pdf: 'application/pdf',
  txt: 'text/plain',
  md: 'text/markdown',
  json: 'application/json',
  csv: 'text/csv',
  html: 'text/html',
  xml: 'application/xml',
  zip: 'application/zip',
  mp4: 'video/mp4',
  mov: 'video/quicktime',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ppt: 'application/vnd.ms-powerpoint',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  apk: 'application/vnd.android.package-archive',
});

export function inferMimeTypeFromFileName(fileName: string): string {
  const clean = fileName.trim();
  const dot = clean.lastIndexOf('.');
  const ext = dot >= 0 && dot + 1 < clean.length ? clean.slice(dot + 1).toLowerCase() : '';
  return MIME_BY_EXTENSION_TABLE[ext] ?? 'application/octet-stream';
}

export function uint8ToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export function base64ToUint8(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function getCurrentDeviceKeys(): string[] {
  const hasHarmonyBridge =
    typeof window !== 'undefined'
    && Boolean((window as HarmonyFileWindow).ZTermHarmonyDropBridge || getHarmonyFileBridge());
  const hasHarmonyUa =
    typeof navigator !== 'undefined' && /OpenHarmony|HarmonyOS/i.test(navigator.userAgent);
  const isAndroid = isAndroidShareIntentSupported();
  if (hasHarmonyBridge || hasHarmonyUa) {
    return ['harmonyos', 'harmony'];
  }
  return isAndroid ? ['android'] : ['web'];
}

export function buildHubTargetOptions(
  hosts: readonly Host[],
  relayDeviceNames?: readonly { readonly deviceId: string; readonly deviceName: string; readonly connected?: boolean }[],
): HubTargetOption[] {
  const seen = new Set<string>(['all']);
  const options: HubTargetOption[] = [{ id: 'all', label: '全部设备', online: true }];
  for (const host of hosts) {
    const label = host.name.trim() || host.daemonHostId?.trim() || host.id.trim();
    const id = host.relayDeviceId?.trim() || host.daemonHostId?.trim() || host.name.trim() || host.id.trim();
    const dedupeKey = id.toLowerCase();
    if (id && label && !seen.has(dedupeKey)) {
      seen.add(dedupeKey);
      options.push({ id, label, online: true });
    }
  }
  for (const dev of relayDeviceNames ?? []) {
    const id = dev.deviceName.trim() || dev.deviceId.trim();
    const dedupeKey = id.toLowerCase();
    if (dev.connected !== false && id && !seen.has(dedupeKey)) {
      seen.add(dedupeKey);
      options.push({ id, label: dev.deviceName.trim() || dev.deviceId.trim(), online: true });
    }
  }
  return options;
}

function parseJsonSafe<T>(raw: string | undefined): T | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export async function saveLocalFileAndInvoke(options: {
  fileName: string;
  bytes: Uint8Array;
  mimeType?: string;
  mode: 'open' | 'share';
  invokeImmediately: boolean;
}): Promise<{
  ok: boolean;
  path?: string;
  fileName: string;
  error?: string;
  openFile?: () => Promise<void>;
  shareFile?: () => Promise<void>;
}> {
  const mimeType = options.mimeType?.trim() || inferMimeTypeFromFileName(options.fileName);
  const harmonyBridge = getHarmonyFileBridge();
  if (harmonyBridge?.saveFileBase64) {
    const rawSave = harmonyBridge.saveFileBase64(
      options.fileName,
      uint8ToBase64(options.bytes),
      mimeType,
    );
    const saved = parseJsonSafe<HarmonySaveResult>(rawSave);
    if (!saved || !saved.ok || !saved.path) {
      return {
        ok: false,
        fileName: options.fileName,
        error: saved?.error || 'HarmonyOS 保存文件失败',
      };
    }
    const invoke = async (mode: 'open' | 'share') => {
      const rawAction = harmonyBridge.openOrShareFile?.(saved.path, mimeType, mode);
      const actionRes = parseJsonSafe<HarmonyActionResult>(rawAction);
      if (actionRes && !actionRes.ok) {
        throw new Error(actionRes.error || 'HarmonyOS 打开/分享失败');
      }
    };
    if (options.invokeImmediately) {
      await invoke(options.mode);
    }
    return {
      ok: true,
      path: saved.path,
      fileName: saved.fileName || options.fileName,
      openFile: () => invoke('open'),
      shareFile: () => invoke('share'),
    };
  }
  if (isAndroidShareIntentSupported() || isAndroidNativeDownloadSupported()) {
    const saved = await StoragePermissionPlugin.saveToDownloads({
      dataBase64: uint8ToBase64(options.bytes),
      fileName: options.fileName,
      mimeType,
    });
    const invoke = async (invokeMode: 'open' | 'share') => {
      await StoragePermissionPlugin.openFile({
        path: saved.path,
        mimeType,
        mode: invokeMode,
      });
    };
    if (options.invokeImmediately) {
      await invoke(options.mode);
    }
    return {
      ok: true,
      path: saved.path,
      fileName: options.fileName,
      openFile: () => invoke('open'),
      shareFile: () => invoke('share'),
    };
  }
  const blob = new Blob([options.bytes.buffer.slice(
    options.bytes.byteOffset,
    options.bytes.byteOffset + options.bytes.byteLength,
  ) as ArrayBuffer], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = options.fileName;
  a.click();
  URL.revokeObjectURL(url);
  return {
    ok: true,
    fileName: options.fileName,
  };
}

export function normalizeHubTargetIds(targetId: string): string[] {
  const clean = targetId.trim();
  return (!clean || clean === 'all' || clean === '*') ? ['*'] : [clean];
}

export function formatHubBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 1024) return `${Math.max(0, bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}
