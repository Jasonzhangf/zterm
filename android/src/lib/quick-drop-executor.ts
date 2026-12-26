import {
  DEFAULT_FILE_HUB_TTL_MS,
  FILE_HUB_MANIFEST_NAME,
  FILE_HUB_SHARE_DIR_NAME,
  FILE_HUB_T2S_PHYSICAL_ROOT,
  buildFileHubShareRelPath,
  pruneExpiredFileHubManifest,
  resolveFileHubShareDir,
  upsertFileHubManifestItem,
  type FileHubItem,
  type FileHubManifest,
} from '@zterm/shared';
import { dropItemToUploadFile, type ResolvedSuperHubDropItem } from './harmony-drop-bridge';
import { readLocalFileHubConfig } from './file-hub-config-client';
import { normalizeHubTargetIds, uint8ToBase64 } from './quick-hub-client';
import type { FileHubTransportPort } from '../pages/FileHubDrawer';
import { downloadHubBytesViaTransport, uploadHubChunksViaTransport } from '../pages/FileHubDrawer';
import type { Host } from './types';

export const REMOTE_DROP_INBOX_DIR = '~/Downloads/zterm-inbox';

async function readFileSliceBase64(file: File, offset: number, length: number): Promise<string> {
  const buf = await file.slice(offset, offset + length).arrayBuffer();
  return uint8ToBase64(new Uint8Array(buf));
}

export function sendFileOpenRequest(
  transport: FileHubTransportPort,
  sessionId: string,
  remotePath: string,
): Promise<{ ok: boolean; mode?: 'opened' | 'revealed'; path?: string; error?: string }> {
  const requestId = `fop-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
  return new Promise((resolve, reject) => {
    const unsub = transport.subscribeFileTransferMessages((msg) => {
      const payload = (msg.payload && typeof msg.payload === 'object' ? msg.payload : {}) as Record<string, unknown>;
      if (String(msg.type) !== 'file-open-response' || payload.requestId !== requestId) {
        return;
      }
      clearTimeout(timer);
      unsub();
      resolve({
        ok: payload.ok === true,
        mode: payload.mode === 'revealed' ? 'revealed' : (payload.mode === 'opened' ? 'opened' : undefined),
        path: typeof payload.path === 'string' ? payload.path : remotePath,
        error: typeof payload.error === 'string' ? payload.error : undefined,
      });
    });
    const timer = setTimeout(() => {
      unsub();
      reject(new Error('远端打开请求超时'));
    }, 15_000);
    const sent = transport.sendMessage(sessionId, {
      type: 'file-open-request',
      payload: { requestId, path: remotePath },
    });
    if (!sent) {
      clearTimeout(timer);
      unsub();
      reject(new Error('远端连接未就绪'));
    }
  });
}

export async function uploadItemsToRemoteInboxAndOpen(options: {
  transport: FileHubTransportPort;
  sessionId: string;
  items: readonly ResolvedSuperHubDropItem[];
  onProgress?: (text: string) => void;
}): Promise<{ opened: number; revealed: number; errors: string[] }> {
  let opened = 0;
  let revealed = 0;
  const errors: string[] = [];
  for (let i = 0; i < options.items.length; i += 1) {
    const file = dropItemToUploadFile(options.items[i]!);
    options.onProgress?.(`正在发送并打开 (${i + 1}/${options.items.length})：${file.name}`);
    try {
      const uploaded = await uploadHubChunksViaTransport(
        options.transport,
        options.sessionId,
        REMOTE_DROP_INBOX_DIR,
        file.name,
        file.size,
        (offset, length) => readFileSliceBase64(file, offset, length),
        { avoidOverwrite: true },
      );
      const res = await sendFileOpenRequest(options.transport, options.sessionId, uploaded.filePath);
      if (!res.ok) {
        errors.push(res.error || `打开失败：${file.name}`);
      } else if (res.mode === 'revealed') {
        revealed += 1;
      } else {
        opened += 1;
      }
    } catch (err) {
      errors.push(err instanceof Error ? err.message : String(err));
    }
  }
  return { opened, revealed, errors };
}

export async function uploadItemsToRemoteInboxAndGetPaths(options: {
  transport: FileHubTransportPort;
  sessionId: string;
  items: readonly ResolvedSuperHubDropItem[];
  onProgress?: (text: string) => void;
}): Promise<{ paths: string[]; errors: string[] }> {
  const paths: string[] = [];
  const errors: string[] = [];
  for (let i = 0; i < options.items.length; i += 1) {
    const file = dropItemToUploadFile(options.items[i]!);
    options.onProgress?.(`正在上传 (${i + 1}/${options.items.length})：${file.name}`);
    try {
      const uploaded = await uploadHubChunksViaTransport(
        options.transport,
        options.sessionId,
        REMOTE_DROP_INBOX_DIR,
        file.name,
        file.size,
        (offset, length) => readFileSliceBase64(file, offset, length),
        { avoidOverwrite: true },
      );
      paths.push(uploaded.filePath);
    } catch (err) {
      errors.push(err instanceof Error ? err.message : String(err));
    }
  }
  return { paths, errors };
}

export async function uploadItemsToFileHubTarget(options: {
  transport: FileHubTransportPort;
  hosts: readonly Host[];
  items: readonly ResolvedSuperHubDropItem[];
  targetId: string;
  sourceDevice: string;
  onProgress?: (text: string) => void;
}): Promise<{ count: number; targetHostName: string }> {
  const cfg = readLocalFileHubConfig();
  const storageHost =
    options.hosts.find((h) => h.relayDeviceId === cfg.defaultStorageDeviceId || h.id === cfg.defaultStorageDeviceId)
    ?? options.hosts.find((h) => h.isStorageDevice)
    ?? options.hosts.find((h) => h.name.toLowerCase().includes('t2s') || h.bridgeHost.trim() === '100.77.11.8')
    ?? options.hosts[0];
  if (!storageHost) {
    throw new Error('尚未配置中转站存储设备，请前往设置配置');
  }
  const hubRoot = (cfg.defaultStorageRoot?.trim() || storageHost.storageProfile?.defaultRootPath?.trim() || FILE_HUB_T2S_PHYSICAL_ROOT).replace(/\/+$/, '');
  const shareDirName = cfg.shareDirName?.trim() || FILE_HUB_SHARE_DIR_NAME;
  const shareDir = resolveFileHubShareDir(hubRoot, shareDirName);
  const sessionId = await options.transport.prepareHostSession(storageHost);
  let manifest: FileHubManifest | null = null;
  try {
    const bytes = await downloadHubBytesViaTransport(
      options.transport,
      sessionId,
      `${hubRoot}/${FILE_HUB_MANIFEST_NAME}`,
      FILE_HUB_MANIFEST_NAME,
    );
    manifest = JSON.parse(new TextDecoder().decode(bytes)) as FileHubManifest;
  } catch {
    manifest = null;
  }
  const normalizedTargets = normalizeHubTargetIds(options.targetId);
  for (let i = 0; i < options.items.length; i += 1) {
    const file = dropItemToUploadFile(options.items[i]!);
    options.onProgress?.(`正在传到中转站 (${i + 1}/${options.items.length})：${file.name}`);
    const nowMs = Date.now();
    const itemId = `hub-${nowMs.toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    const activeExisting = manifest ? pruneExpiredFileHubManifest(manifest, nowMs).items : [];
    const hubRelPath = buildFileHubShareRelPath(file.name, activeExisting, itemId, shareDirName);
    const uploadFileName = hubRelPath.split('/').pop() || file.name;
    await uploadHubChunksViaTransport(
      options.transport,
      sessionId,
      shareDir,
      uploadFileName,
      file.size,
      (offset, length) => readFileSliceBase64(file, offset, length),
    );
    const newItem: FileHubItem = {
      itemId,
      fileName: file.name,
      bytes: file.size,
      sha256: '',
      sourceDevice: options.sourceDevice,
      targetDevices: normalizedTargets,
      route: 't2s-shared-hub',
      storageKind: 't2s-hub',
      storageDeviceId: storageHost.relayDeviceId || storageHost.id,
      storageRoot: hubRoot,
      hubRelPath,
      createdAt: new Date(nowMs).toISOString(),
      expiresAt: new Date(nowMs + DEFAULT_FILE_HUB_TTL_MS).toISOString(),
    };
    manifest = upsertFileHubManifestItem(manifest, newItem, nowMs);
  }
  if (manifest) {
    const encoded = new TextEncoder().encode(`${JSON.stringify(manifest, null, 2)}\n`);
    await uploadHubChunksViaTransport(
      options.transport,
      sessionId,
      hubRoot,
      FILE_HUB_MANIFEST_NAME,
      encoded.length,
      async (offset, length) => uint8ToBase64(encoded.subarray(offset, offset + length)),
    );
  }
  return { count: options.items.length, targetHostName: storageHost.name };
}
