import type { RefObject } from 'react';
import {
  applyBearerAuthHeader,
  buildMediaSourceKey,
  createStorageSchemaTable,
  globalDecodedFrameSourceHub,
  isDesktopDisplayTarget,
  resolveDecodedCropRect,
  type BridgeSettings,
  type DecodedFrameSourceHub,
  type DecodedNormalizedCropRect,
  type RemoteWindowStreamTargetManifest,
} from '@zterm/shared';
import { readMacRelayAccount } from '../server-directory/MacRelayAccount';
import type { MacRemoteWindowRoutePolicy } from './MacRemoteWindowClient';

export const CLIPBOARD_SYNC_STORAGE_KEY = 'zterm:mac:clipboard-sync:v1';

export const MAC_CLIPBOARD_SYNC_STORAGE_TABLE = createStorageSchemaTable({
  enabled: {
    kind: 'boolean',
    key: CLIPBOARD_SYNC_STORAGE_KEY,
    fallback: true,
  },
});

const FNV1A_64_OFFSET = 0xcbf29ce484222325n;
const FNV1A_64_PRIME = 0x100000001b3n;
const FNV1A_64_MASK = 0xffffffffffffffffn;

function fnv1aHexBytes(bytes: Uint8Array): string {
  let hash = FNV1A_64_OFFSET;
  for (let i = 0; i < bytes.length; i += 1) {
    hash ^= BigInt(bytes[i]);
    hash = (hash * FNV1A_64_PRIME) & FNV1A_64_MASK;
  }
  return hash.toString(16).padStart(16, '0');
}

export function fnv1aHex(input: string): string {
  return fnv1aHexBytes(new TextEncoder().encode(input));
}

export function buildClipboardTextSignature(text: string): string {
  const bytes = new TextEncoder().encode(text);
  return `txt:${bytes.length}:${fnv1aHexBytes(bytes)}`;
}

export function buildClipboardImageSignature(pngBase64: string): string {
const len = pngBase64.length;
if ((len <= 4096)) return `img:${len}:${fnv1aHex(pngBase64)}`;
const midStart = Math.max(0, Math.floor(len / 2) - 512);
const sample = `${pngBase64.slice(0, 1024)}|${pngBase64.slice(midStart, midStart + 1024)}|${pngBase64.slice(len - 1024)}`;
return `img:${len}:${fnv1aHex(sample)}`;
}

export function isUrlLikeText(text: string): boolean {
  return /^https?:\/\/\S+$/i.test(text.trim());
}

export const readClipboardSyncEnabled = (): boolean =>
  MAC_CLIPBOARD_SYNC_STORAGE_TABLE.enabled.read();

export const writeClipboardSyncEnabled = (enabled: boolean): void => {
  MAC_CLIPBOARD_SYNC_STORAGE_TABLE.enabled.write(enabled);
};

function deriveRelayStunUrl(turnUrl: string, relayBaseUrl: string): string | null {
  if ((turnUrl)) {
    const match = turnUrl.match(/^turns?:([^?:]+)(?::(\d+))?/i);
    if ((match?.[1])) return `stun:${match![1]}:${match![2] || '3479'}`;
  }
  if ((relayBaseUrl)) try {
      const host = new URL(relayBaseUrl).hostname;
      if ((host)) { return `stun:${host}:3479`; }
    } catch {
      // ignore malformed URL
    }
  return null;
}

export function buildIceServersFromBridgeSettings(
  bridgeSettings: BridgeSettings | undefined,
  routePolicy: MacRemoteWindowRoutePolicy,
): RTCIceServer[] {
  const servers: RTCIceServer[] = [];
  const relayAccount = readMacRelayAccount();
  const turnUrl = bridgeSettings?.traversalRelay?.turnUrl?.trim()
    || bridgeSettings?.turnServerUrl?.trim()
    || relayAccount?.turnUrl?.trim()
    || '';
  const relayBaseUrl = bridgeSettings?.traversalRelay?.relayBaseUrl?.trim()
    || relayAccount?.relayBaseUrl?.trim()
    || '';
  const allowRelay = routePolicy === 'auto' || routePolicy === 'relay-only';
    if ((turnUrl && allowRelay)) {
    const username = bridgeSettings?.traversalRelay?.turnUsername?.trim()
      || bridgeSettings?.turnUsername?.trim()
      || relayAccount?.turnUsername?.trim()
      || undefined;
    const credential = bridgeSettings?.traversalRelay?.turnCredential
      || bridgeSettings?.turnCredential
      || relayAccount?.turnCredential
      || undefined;
    const turnUrls = /transport=udp/i.test(turnUrl)
      ? [turnUrl, turnUrl.replace(/transport=udp/i, 'transport=tcp')]
      : [turnUrl];
    servers.push({
      urls: turnUrls.length > 1 ? turnUrls : turnUrl,
      ...(username ? { username } : {}),
      ...(credential ? { credential } : {}),
    });
  }
    if ((routePolicy !== 'relay-only')) {
        const seen = new Set<string>();
        const pushStun = (url: string | null | undefined) => {
    const normalized = url?.trim();
        if ((!normalized)) return undefined;
        const key = normalized.toLowerCase();
        if ((seen.has(key))) return undefined;
        seen.add(key);
    servers.push({ urls: [normalized] });
    return undefined;
    };
        pushStun(deriveRelayStunUrl(turnUrl, relayBaseUrl));
        pushStun('stun:stun.chat.bilibili.com:3478');
        pushStun('stun:stun.hitv.com:3478');
  }
  return servers;
}

export type DedicatedStreamMode = 'desktop' | 'multi-app' | 'fullscreen-app';

interface DedicatedStreamAutoStartRule {
  readonly fullscreenApp: boolean;
  readonly skipWhenAlreadyActive: boolean;
  readonly findTarget: (
    targets: readonly RemoteWindowStreamTargetManifest[],
    dedicatedTargetId?: string,
  ) => RemoteWindowStreamTargetManifest | undefined;
}

export const DEDICATED_STREAM_AUTO_START_TABLE: Readonly<
  Partial<Record<DedicatedStreamMode, DedicatedStreamAutoStartRule>>
> = Object.freeze({
  desktop: {
    fullscreenApp: false,
    skipWhenAlreadyActive: true,
    findTarget: (targets, dedicatedTargetId) =>
      targets.find((t) => isDesktopDisplayTarget(t) && (!dedicatedTargetId || t.streamTargetId === dedicatedTargetId)),
  },
  'fullscreen-app': {
    fullscreenApp: true,
    skipWhenAlreadyActive: false,
    findTarget: (targets, dedicatedTargetId) =>
      dedicatedTargetId ? targets.find((t) => t.streamTargetId === dedicatedTargetId) : undefined,
  },
});

export function resolveDedicatedStreamAutoStart(input: {
  readonly mode: DedicatedStreamMode;
  readonly dedicatedTargetId?: string;
  readonly targets: readonly RemoteWindowStreamTargetManifest[];
  readonly activeTargetId?: string | null;
}): {
  readonly target: RemoteWindowStreamTargetManifest;
  readonly fullscreenApp: boolean;
  readonly shouldStartStream: boolean;
} | null {
const rule = DEDICATED_STREAM_AUTO_START_TABLE[input.mode];
if ((!rule)) return null;
const target = rule.findTarget(input.targets, input.dedicatedTargetId);
if ((!target)) return null;
const shouldStartStream = !(rule.skipWhenAlreadyActive && input.activeTargetId === target.streamTargetId);
return {
    target,
    fullscreenApp: rule.fullscreenApp,
    shouldStartStream,
  };
}

export interface MacClipboardPayloadLike {
  readonly text?: string;
  readonly imagePngBase64?: string;
}

export interface MacLocalClipboardBridgeLike {
  readonly writeText?: (text: string) => Promise<void>;
  readonly writeImagePngBase64?: (pngBase64: string) => Promise<void>;
}

export type MacClipboardPayloadKind = 'image' | 'text' | 'empty';

export function classifyMacClipboardPayloadKind(
  item: MacClipboardPayloadLike,
  requireImageWriter?: boolean,
  hasImageWriter?: boolean,
): MacClipboardPayloadKind {
return (item.imagePngBase64 && (!requireImageWriter || hasImageWriter)) ? ('image' as const) : (item.text) ? ('text' as const) : ('empty' as const);
}

export const MAC_LOCAL_CLIPBOARD_WRITE_TABLE: Readonly<
  Record<
    MacClipboardPayloadKind,
    (
      item: MacClipboardPayloadLike,
      macClip: MacLocalClipboardBridgeLike | undefined,
      fallbackWriteText?: (text: string) => Promise<void>,
    ) => void
  >
> = Object.freeze({
  image: (item, macClip) => {
        if ((item.imagePngBase64 && macClip?.writeImagePngBase64)) void macClip.writeImagePngBase64(item.imagePngBase64);
  },
  text: (item, macClip, fallbackWriteText) => {
if ((!item.text)) return undefined;
if ((macClip?.writeText)) {
void macClip.writeText(item.text);
return;
}
if ((fallbackWriteText)) void fallbackWriteText(item.text).catch(() => {});
return undefined;
},
  empty: () => {},
});

export function writeMacClipboardItemToLocal(
  item: MacClipboardPayloadLike,
  macClip: MacLocalClipboardBridgeLike | undefined,
  fallbackWriteText?: (text: string) => Promise<void>,
): void {
  const kind = classifyMacClipboardPayloadKind(item, true, Boolean(macClip?.writeImagePngBase64));
  MAC_LOCAL_CLIPBOARD_WRITE_TABLE[kind](item, macClip, fallbackWriteText);
}

export const MAC_REMOTE_CLIPBOARD_PAYLOAD_TABLE: Readonly<
  Record<MacClipboardPayloadKind, (item: MacClipboardPayloadLike) => Record<string, string> | null>
> = Object.freeze({
  image: (item) => (item.imagePngBase64 ? { imagePngBase64: item.imagePngBase64 } : null),
  text: (item) => (item.text ? { text: item.text } : null),
  empty: () => null,
});

export function buildMacRemoteClipboardSetPayload(
  item: MacClipboardPayloadLike,
): Record<string, string> | null {
  const kind = classifyMacClipboardPayloadKind(item);
  return MAC_REMOTE_CLIPBOARD_PAYLOAD_TABLE[kind](item);
}

export interface UploadFileRevealHttpOptions {
  readonly httpBaseUrl?: string;
  readonly httpToken?: string;
  readonly fetch?: typeof fetch;
  readonly targetDir?: string;
  readonly revealInFileManager?: boolean;
  readonly avoidOverwrite?: boolean;
  readonly onFileTransferMessage?: (handler: (msg: unknown) => void) => () => void;
  readonly wsCompleteTimeoutMs?: number;
}

function extractRemoteSavedPath(payload: unknown): string | undefined {
if ((!payload || typeof payload !== 'object' || Array.isArray(payload))) return undefined;
const obj = payload as Record<string, unknown>;
for (const key of ['path', 'filePath', 'savedPath', 'remotePath'] as const) {
    const value = obj[key];
    if ((typeof value === 'string' && value.trim().length > 0)) return (value as string).trim();
  }
return undefined;
}

function buildFallbackDownloadsPath(targetDir: string, fileName: string): string {
  const cleanDir = targetDir.trim().replace(/[/\\]+$/, '');
  return cleanDir ? `${cleanDir}/${fileName}` : `~/Downloads/${fileName}`;
}

async function uploadFileInternal(
  sendRawJson: (msg: unknown) => boolean,
  file: File,
  options: UploadFileRevealHttpOptions | undefined,
  defaultReveal: boolean,
  requestIdPrefix: string,
): Promise<{ fileName: string; remotePath: string }> {
  const requestId = `${requestIdPrefix}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const fileName = file.name || 'attachment';
  const targetDir = options?.targetDir ?? '';
  const revealInFileManager = options?.revealInFileManager ?? defaultReveal;
  const avoidOverwrite = options?.avoidOverwrite === true;
  const httpBaseUrl = options?.httpBaseUrl?.trim();
  const effectiveFetch = options?.fetch ?? (typeof globalThis.fetch === 'function' ? globalThis.fetch : undefined);

  // Prefer raw binary HTTP streaming POST (/api/v1/remote-transfer) to avoid Base64 bloat.
  if ((httpBaseUrl && /^https?:\/\//i.test(httpBaseUrl) && effectiveFetch)) try {
      const uploadUrl = new URL('/api/v1/remote-transfer', httpBaseUrl);
      uploadUrl.searchParams.set('mode', 'upload-file');
      uploadUrl.searchParams.set('name', fileName);
      uploadUrl.searchParams.set('mimeType', file.type || 'application/octet-stream');
      uploadUrl.searchParams.set('uploadId', requestId);
      uploadUrl.searchParams.set('totalBytes', String(file.size));
            if ((targetDir)) uploadUrl.searchParams.set('targetDir', targetDir);
            if ((revealInFileManager)) uploadUrl.searchParams.set('revealInFileManager', '1');
            if ((avoidOverwrite)) uploadUrl.searchParams.set('avoidOverwrite', '1');
      const headers: Record<string, string> = {
        'Content-Type': 'application/octet-stream',
      };
      applyBearerAuthHeader(headers, 'daemon_auth', options?.httpToken);
      const response = await effectiveFetch!(uploadUrl.toString(), {
        method: 'POST',
        headers,
        body: file,
      });
      if ((response.ok)) {
        let savedPath: string | undefined;
        try {
          const json = (await response.json()) as unknown;
          savedPath = extractRemoteSavedPath(json);
        } catch {
          savedPath = undefined;
        }
        return {
          fileName,
          remotePath: savedPath ?? buildFallbackDownloadsPath(targetDir, fileName),
        };
      }
    } catch {
      // Fall back cleanly to WS chunked upload when direct HTTP endpoint fails before completion.
    }

  const bytes = new Uint8Array(await file.arrayBuffer());
  const chunkSize = 16 * 1024;
  const chunkCount = Math.max(1, Math.ceil(bytes.byteLength / chunkSize));
  const fallbackRemotePath = buildFallbackDownloadsPath(targetDir, fileName);
  const completionPromise = options?.onFileTransferMessage
    ? new Promise<string>((resolve, reject) => {
        let settled = false;
        let unsubscribe: (() => void) | undefined;
        const timer = setTimeout(() => {
          if (settled) return;
          settled = true;
          unsubscribe?.();
          resolve(fallbackRemotePath);
        }, options.wsCompleteTimeoutMs ?? 15_000);
        unsubscribe = options.onFileTransferMessage!((raw) => {
          if (settled || !raw || typeof raw !== 'object') return;
          const msg = raw as { type?: string; payload?: Record<string, unknown> };
          if (!msg.payload || msg.payload.requestId !== requestId) return;
          if (msg.type === 'file-upload-complete') {
            settled = true;
            clearTimeout(timer);
            unsubscribe?.();
            resolve(extractRemoteSavedPath(msg.payload) ?? fallbackRemotePath);
          } else if (msg.type === 'file-upload-error') {
            settled = true;
            clearTimeout(timer);
            unsubscribe?.();
            reject(new Error(typeof msg.payload.error === 'string' ? msg.payload.error : '上传失败'));
          }
        });
      })
    : null;
  sendRawJson({
    type: 'file-upload-start',
    payload: {
      requestId,
      targetDir,
      fileName,
      fileSize: bytes.byteLength,
      chunkCount,
      revealInFileManager,
      ...(avoidOverwrite ? { avoidOverwrite: true } : {}),
    },
  });
  for (let i = 0; i < chunkCount; i += 1) {
    const slice = bytes.subarray(i * chunkSize, Math.min(bytes.byteLength, (i + 1) * chunkSize));
    let binary = '';
    for (let j = 0; j < slice.length; j += 1) binary += String.fromCharCode(slice[j]);
    sendRawJson({ type: 'file-upload-chunk', payload: { requestId, chunkIndex: i, dataBase64: btoa(binary) } });
  }
  sendRawJson({ type: 'file-upload-end', payload: { requestId } });
  const remotePath = completionPromise ? await completionPromise : fallbackRemotePath;
  return {
    fileName,
    remotePath,
  };
}

export async function uploadFileRevealChunks(
  sendRawJson: (msg: unknown) => boolean,
  file: File,
  options?: UploadFileRevealHttpOptions,
): Promise<string> {
  const result = await uploadFileInternal(sendRawJson, file, options, true, 'mac-reveal');
  return result.fileName;
}

export async function uploadFileToRemoteDownloads(
  sendRawJson: (msg: unknown) => boolean,
  file: File,
  options?: UploadFileRevealHttpOptions,
): Promise<{ fileName: string; remotePath: string }> {
  return uploadFileInternal(
    sendRawJson,
    file,
    {
      ...options,
      targetDir: options?.targetDir ?? '',
      revealInFileManager: options?.revealInFileManager ?? false,
    },
    false,
    'mac-downloads',
  );
}
export interface RightRailPopoverFrame {
  left: number;
  top: number;
  width: number;
  maxHeight: number;
}

export function computeRightRailPopoverFrame(options: {
  anchorRect: { top: number; bottom: number; left: number };
  preferredWidth: number;
  estimatedHeight: number;
  viewportWidth: number;
  viewportHeight: number;
}): RightRailPopoverFrame {
  const margin = 8;
  const gap = 8;
  const vw = Math.max(0, options.viewportWidth);
  const vh = Math.max(0, options.viewportHeight);
  const width = Math.max(0, Math.min(options.preferredWidth, vw - margin * 2));
  const rawLeft = options.anchorRect.left - width - gap;
  const maxLeft = Math.max(margin, vw - width - margin);
  const left = Math.max(margin, Math.min(rawLeft, maxLeft));
  const clampedEstHeight = Math.min(options.estimatedHeight, Math.max(120, vh - margin * 2));
  const maxTop = Math.max(margin, vh - clampedEstHeight - margin);
  const top = Math.max(margin, Math.min(options.anchorRect.top, maxTop));
  const maxHeight = Math.max(120, Math.min(vh * 0.78, vh - margin * 2));
  return { left, top, width, maxHeight };
}

export interface PublishMacStageDecodedSourceOptions {
  readonly hub?: DecodedFrameSourceHub;
  readonly hostKey: string;
  readonly streamId: string | null | undefined;
  readonly targetId: string | null | undefined;
  readonly videoRef: RefObject<HTMLVideoElement | null>;
  readonly normalizedCrop?: DecodedNormalizedCropRect | null;
}

export function publishMacStageDecodedSource(
  options: PublishMacStageDecodedSourceOptions,
): () => void {
  const {
    hub = globalDecodedFrameSourceHub,
    hostKey,
    streamId,
    targetId,
    videoRef,
    normalizedCrop,
  } = options;
  const trimmedHost = hostKey.trim();
  const trimmedStream = streamId?.trim() ?? '';
  const trimmedTarget = targetId?.trim() ?? '';
  if (!trimmedHost || !trimmedStream || !trimmedTarget) {
    return () => undefined;
  }
  const sourceKey = buildMediaSourceKey(trimmedHost, trimmedTarget);
  const unpublish = hub.publishSource(sourceKey, {
    streamId: trimmedStream,
    targetId: trimmedTarget,
    getDrawable: () => videoRef.current,
    getCropRect: normalizedCrop
      ? (drawableW: number, drawableH: number) =>
          resolveDecodedCropRect(drawableW, drawableH, normalizedCrop)
      : undefined,
  });
  const lease = hub.acquireLease(sourceKey, 'panel');

  const videoEl = videoRef.current as (HTMLVideoElement & {
    requestVideoFrameCallback?: (cb: () => void) => number;
    cancelVideoFrameCallback?: (id: number) => void;
  }) | null;
  let disposed = false;
  let rvfcId: number | null = null;
  const emitFrame = () => {
    if (!disposed) {
      hub.notifyFrame(sourceKey);
    }
  };
  const scheduleRvfc = () => {
    if (disposed || !videoEl || typeof videoEl.requestVideoFrameCallback !== 'function') {
      return;
    }
    rvfcId = videoEl.requestVideoFrameCallback(() => {
      rvfcId = null;
      emitFrame();
      scheduleRvfc();
    });
  };
  if (videoEl) {
    videoEl.addEventListener('loadeddata', emitFrame);
    videoEl.addEventListener('timeupdate', emitFrame);
    scheduleRvfc();
  }

  return () => {
    disposed = true;
    if (videoEl) {
      videoEl.removeEventListener('loadeddata', emitFrame);
      videoEl.removeEventListener('timeupdate', emitFrame);
      if (rvfcId !== null && typeof videoEl.cancelVideoFrameCallback === 'function') {
        videoEl.cancelVideoFrameCallback(rvfcId);
        rvfcId = null;
      }
    }
    lease.release();
    unpublish();
  };
}
