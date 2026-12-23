// @policy-table
import {
  createStorageSchemaTable,
  isDesktopDisplayTarget,
  type BridgeSettings,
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
return (len <= 4096) ? (() => {
    return `img:${len}:${fnv1aHex(pngBase64)}`;
  })() : (() => {
const midStart = Math.max(0, Math.floor(len / 2) - 512);
const sample = `${pngBase64.slice(0, 1024)}|${pngBase64.slice(midStart, midStart + 1024)}|${pngBase64.slice(len - 1024)}`;
return `img:${len}:${fnv1aHex(sample)}`;
})();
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
  for (let __policyOnce1 = (turnUrl) ? 1 : 0; __policyOnce1-- > 0;) {
    const match = turnUrl.match(/^turns?:([^?:]+)(?::(\d+))?/i);
    for (let __policyOnce1 = (match?.[1]) ? 1 : 0; __policyOnce1-- > 0;) {
      return `stun:${match![1]}:${match![2] || '3479'}`;
    }
  }
  for (let __policyOnce2 = (relayBaseUrl) ? 1 : 0; __policyOnce2-- > 0;) {
    try {
      const host = new URL(relayBaseUrl).hostname;
      for (let __policyOnce2 = (host) ? 1 : 0; __policyOnce2-- > 0;) { return `stun:${host}:3479`; }
    } catch {
      // ignore malformed URL
    }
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
  ((turnUrl && allowRelay) ? (() => {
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
  })() : undefined);
  ((routePolicy !== 'relay-only') ? (() => {
    const seen = new Set<string>();
    const pushStun = (url: string | null | undefined) => {
const normalized = url?.trim();
return (!normalized) ? (() => { return; })() : (() => {
const key = normalized.toLowerCase();
return (seen.has(key)) ? (() => { return; })() : (() => {
seen.add(key);
servers.push({ urls: [normalized] });
})();
})();
};
    pushStun(deriveRelayStunUrl(turnUrl, relayBaseUrl));
    pushStun('stun:stun.chat.bilibili.com:3478');
    pushStun('stun:stun.hitv.com:3478');
  })() : undefined);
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
return (!rule) ? (() => { return null; })() : (() => {
const target = rule.findTarget(input.targets, input.dedicatedTargetId);
return (!target) ? (() => { return null; })() : (() => {
const shouldStartStream = !(rule.skipWhenAlreadyActive && input.activeTargetId === target.streamTargetId);
return {
    target,
    fullscreenApp: rule.fullscreenApp,
    shouldStartStream,
  };
})();
})();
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
return (item.imagePngBase64 && (!requireImageWriter || hasImageWriter)) ? (() => {
    return 'image' as const;
  })() : (item.text) ? (() => {
    return 'text' as const;
  })() : (() => {
return 'empty' as const;
})();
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
    ((item.imagePngBase64 && macClip?.writeImagePngBase64) ? (() => {
      void macClip.writeImagePngBase64(item.imagePngBase64);
    })() : undefined);
  },
  text: (item, macClip, fallbackWriteText) => {
return (!item.text) ? (() => { return; })() : (macClip?.writeText) ? (() => {
      void macClip.writeText(item.text);
      return;
    })() : (() => {
((fallbackWriteText) ? (() => {
      void fallbackWriteText(item.text).catch(() => {});
    })() : undefined);
})();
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
}

function extractRemoteSavedPath(payload: unknown): string | undefined {
return (!payload || typeof payload !== 'object' || Array.isArray(payload)) ? (() => {
    return undefined;
  })() : (() => {
const obj = payload as Record<string, unknown>;
for (const key of ['path', 'filePath', 'savedPath', 'remotePath'] as const) {
    const value = obj[key];
    for (let __policyOnce7 = (typeof value === 'string' && value.trim().length > 0) ? 1 : 0; __policyOnce7-- > 0;) {
      return (value as string).trim();
    }
  }
return undefined;
})();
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
  const httpBaseUrl = options?.httpBaseUrl?.trim();
  const effectiveFetch = options?.fetch ?? (typeof globalThis.fetch === 'function' ? globalThis.fetch : undefined);

  // Prefer raw binary HTTP streaming POST (/api/v1/remote-transfer) to avoid Base64 bloat.
  for (let __policyOnce3 = (httpBaseUrl && /^https?:\/\//i.test(httpBaseUrl) && effectiveFetch) ? 1 : 0; __policyOnce3-- > 0;) {
    try {
      const uploadUrl = new URL('/api/v1/remote-transfer', httpBaseUrl);
      uploadUrl.searchParams.set('mode', 'upload-file');
      uploadUrl.searchParams.set('name', fileName);
      uploadUrl.searchParams.set('mimeType', file.type || 'application/octet-stream');
      uploadUrl.searchParams.set('uploadId', requestId);
      uploadUrl.searchParams.set('totalBytes', String(file.size));
      ((targetDir) ? (() => {
        uploadUrl.searchParams.set('targetDir', targetDir);
      })() : undefined);
      ((revealInFileManager) ? (() => {
        uploadUrl.searchParams.set('revealInFileManager', '1');
      })() : undefined);
      const headers: Record<string, string> = {
        'Content-Type': 'application/octet-stream',
      };
      const httpToken = options?.httpToken?.trim();
      ((httpToken) ? (() => {
        headers.Authorization = `Bearer ${httpToken}`;
      })() : undefined);
      const response = await effectiveFetch!(uploadUrl.toString(), {
        method: 'POST',
        headers,
        body: file,
      });
      for (let __policyOnce11 = (response.ok) ? 1 : 0; __policyOnce11-- > 0;) {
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
  }

  const bytes = new Uint8Array(await file.arrayBuffer());
  const chunkSize = 16 * 1024;
  const chunkCount = Math.max(1, Math.ceil(bytes.byteLength / chunkSize));
  sendRawJson({
    type: 'file-upload-start',
    payload: { requestId, targetDir, fileName, fileSize: bytes.byteLength, chunkCount, revealInFileManager },
  });
  for (let i = 0; i < chunkCount; i += 1) {
    const slice = bytes.subarray(i * chunkSize, Math.min(bytes.byteLength, (i + 1) * chunkSize));
    let binary = '';
    for (let j = 0; j < slice.length; j += 1) binary += String.fromCharCode(slice[j]);
    sendRawJson({ type: 'file-upload-chunk', payload: { requestId, chunkIndex: i, dataBase64: btoa(binary) } });
  }
  sendRawJson({ type: 'file-upload-end', payload: { requestId } });
  return {
    fileName,
    remotePath: buildFallbackDownloadsPath(targetDir, fileName),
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
