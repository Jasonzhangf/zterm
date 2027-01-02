import {
  DEFAULT_DIRECT_INBOX_DIR,
  DEFAULT_FILE_HUB_TTL_MS,
  FILE_HUB_MANIFEST_NAME,
  FILE_HUB_SHARE_DIR_NAME,
  FILE_HUB_T2S_PHYSICAL_ROOT,
  buildFileHubShareRelPath,
  decideHubTargetSendMode,
  filterFileHubItemsByAudience,
  pruneExpiredFileHubManifest,
  resolveFileHubShareDir,
  upsertFileHubManifestItem,
  type FileHubItem,
  type FileHubManifest,
  type HubTargetSendMode,
} from '@zterm/shared';
import { dropItemToUploadFile, type ResolvedSuperHubDropItem } from './harmony-drop-bridge';
import { readLocalFileHubConfig } from './file-hub-config-client';
import {
  getCurrentDeviceKeys,
  inferMimeTypeFromFileName,
  normalizeHubTargetIds,
  saveLocalFileAndInvoke,
  uint8ToBase64,
  type HubTargetOption,
} from './quick-hub-client';
import { ShareIntent, type SharedIntentPayload } from '../plugins/ShareIntentPlugin';
import type { FileHubTransportPort } from '../pages/FileHubDrawer';
import { downloadHubBytesViaTransport, uploadHubChunksViaTransport } from '../pages/FileHubDrawer';
import type { Host } from './types';

export const REMOTE_DROP_INBOX_DIR = DEFAULT_DIRECT_INBOX_DIR;

async function readDropItemSliceBase64(item: ResolvedSuperHubDropItem, offset: number, length: number): Promise<string> {
  if (item.cachePath) {
    const chunk = await ShareIntent.readSharedFileChunk({
      cachePath: item.cachePath,
      offset,
      length,
    });
    return chunk.dataBase64;
  }
  const file = dropItemToUploadFile(item);
  return readFileSliceBase64(file, offset, length);
}

function resolveDropItemMeta(item: ResolvedSuperHubDropItem): { fileName: string; size: number } {
  if (item.cachePath) {
    return {
      fileName: item.label || 'shared-file',
      size: Math.max(0, item.size),
    };
  }
  const file = dropItemToUploadFile(item);
  return { fileName: file.name, size: file.size };
}

async function cleanupDropItemCache(items: readonly ResolvedSuperHubDropItem[]): Promise<void> {
  for (const item of items) {
    if (item.cachePath) {
      await ShareIntent.clearSharedFile({ cachePath: item.cachePath }).catch(() => undefined);
    }
  }
}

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
    const item = options.items[i]!;
    const meta = resolveDropItemMeta(item);
    options.onProgress?.(`正在传到中转站 (${i + 1}/${options.items.length})：${meta.fileName}`);
    const nowMs = Date.now();
    const itemId = `hub-${nowMs.toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    const activeExisting = manifest ? pruneExpiredFileHubManifest(manifest, nowMs).items : [];
    const hubRelPath = buildFileHubShareRelPath(meta.fileName, activeExisting, itemId, shareDirName);
    const uploadFileName = hubRelPath.split('/').pop() || meta.fileName;
    await uploadHubChunksViaTransport(
      options.transport,
      sessionId,
      shareDir,
      uploadFileName,
      meta.size,
      (offset, length) => readDropItemSliceBase64(item, offset, length),
    );
    const newItem: FileHubItem = {
      itemId,
      fileName: meta.fileName,
      bytes: meta.size,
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
  await cleanupDropItemCache(options.items);
  return { count: options.items.length, targetHostName: storageHost.name };
}

export interface QuickDropDispatchResult {
  readonly mode: HubTargetSendMode;
  readonly count: number;
  readonly targetLabel: string;
  readonly targetHostName?: string;
  readonly remotePaths?: readonly string[];
  readonly fallbackFromDirectError?: boolean;
}

export function resolveDirectHostForTarget(
  hosts: readonly Host[],
  targetId: string,
  targetOption?: HubTargetOption | null,
): Host | null {
  const cleanId = targetId.trim().toLowerCase();
  if (targetOption?.hostId) {
    const byId = hosts.find((h) => h.id === targetOption.hostId);
    if (byId) return byId;
  }
  return hosts.find((h) => {
    const keys = [h.relayDeviceId, h.daemonHostId, h.id, h.name]
      .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
      .map((v) => v.trim().toLowerCase());
    return keys.includes(cleanId);
  }) ?? null;
}

export async function dispatchQuickDropToTarget(options: {
  transport: FileHubTransportPort;
  hosts: readonly Host[];
  targetOptions: readonly HubTargetOption[];
  items: readonly ResolvedSuperHubDropItem[];
  targetId: string;
  sourceDevice: string;
  onProgress?: (text: string) => void;
}): Promise<QuickDropDispatchResult> {
  const targetOption = options.targetOptions.find((t) => t.id === options.targetId) ?? null;
  const targetLabel = targetOption?.label ?? options.targetId;
  const isHubTarget = Boolean(targetOption?.isHub) || options.targetId === 'all' || options.targetId === '*';
  const directHost = isHubTarget ? null : resolveDirectHostForTarget(options.hosts, options.targetId, targetOption);
  const targetOnline = isHubTarget ? true : targetOption?.online !== false;

  const decision = decideHubTargetSendMode({
    isHubTarget,
    targetOnline,
    hasDirectHost: Boolean(directHost),
  });

  if (decision.mode === 'direct-peer-host' && directHost) {
    try {
      const sessionId = await options.transport.prepareHostSession(directHost);
      const remotePaths: string[] = [];
      for (let i = 0; i < options.items.length; i += 1) {
        const item = options.items[i]!;
        const meta = resolveDropItemMeta(item);
        options.onProgress?.(`正在直传至 ${targetLabel} (${i + 1}/${options.items.length})：${meta.fileName}`);
        const uploaded = await uploadHubChunksViaTransport(
          options.transport,
          sessionId,
          REMOTE_DROP_INBOX_DIR,
          meta.fileName,
          meta.size,
          (offset, length) => readDropItemSliceBase64(item, offset, length),
          { avoidOverwrite: true },
        );
        remotePaths.push(uploaded.filePath);
      }
      await cleanupDropItemCache(options.items);
      return {
        mode: 'direct-peer-host',
        count: options.items.length,
        targetLabel,
        targetHostName: directHost.name,
        remotePaths,
      };
    } catch {
      const hubResult = await uploadItemsToFileHubTarget({
        transport: options.transport,
        hosts: options.hosts,
        items: options.items,
        targetId: options.targetId,
        sourceDevice: options.sourceDevice,
        onProgress: (text) => options.onProgress?.(`直传未通，改存中转站：${text}`),
      });
      return {
        mode: 'hub-offline-stage',
        count: hubResult.count,
        targetLabel,
        targetHostName: hubResult.targetHostName,
        fallbackFromDirectError: true,
      };
    }
  }

  const hubResult = await uploadItemsToFileHubTarget({
    transport: options.transport,
    hosts: options.hosts,
    items: options.items,
    targetId: options.targetId,
    sourceDevice: options.sourceDevice,
    onProgress: options.onProgress,
  });
  return {
    mode: decision.mode,
    count: hubResult.count,
    targetLabel,
    targetHostName: hubResult.targetHostName,
  };
}

export function sharedPayloadToDropItems(payload: SharedIntentPayload): ResolvedSuperHubDropItem[] {
  const items: ResolvedSuperHubDropItem[] = (payload.items ?? []).map((item, idx) => ({
    id: `os-share-${payload.receivedAt ?? Date.now()}-${idx}`,
    kind: (item.mimeType || '').startsWith('image/') ? 'image' : 'file',
    label: item.fileName || `shared-${idx}`,
    cachePath: item.cachePath,
    mimeType: item.mimeType || 'application/octet-stream',
    size: Number.isFinite(item.bytes) ? item.bytes : 0,
  }));
  if (items.length === 0 && payload.text) {
    const file = new File([payload.text], `share-${Date.now()}.txt`, {
      type: 'text/plain;charset=utf-8',
    });
    items.push({
      id: `os-share-txt-${payload.receivedAt ?? Date.now()}`,
      kind: 'text',
      label: file.name,
      text: payload.text,
      file,
      mimeType: file.type,
      size: file.size,
    });
  }
  return items;
}

export function findConfiguredHubStorageHost(hosts: readonly Host[]): { host: Host; hubRoot: string } | null {
  const cfg = readLocalFileHubConfig();
  const host =
    hosts.find((h) => h.relayDeviceId === cfg.defaultStorageDeviceId || h.id === cfg.defaultStorageDeviceId)
    ?? hosts.find((h) => h.isStorageDevice)
    ?? hosts.find((h) => h.name.toLowerCase().includes('t2s') || h.bridgeHost.trim() === '100.77.11.8')
    ?? null;
  if (!host) return null;
  const hubRoot = (cfg.defaultStorageRoot?.trim() || host.storageProfile?.defaultRootPath?.trim() || FILE_HUB_T2S_PHYSICAL_ROOT).replace(/\/+$/, '');
  return { host, hubRoot };
}

export async function pollFileHubUnreadAndLatestTarget(options: {
  transport: FileHubTransportPort;
  hosts: readonly Host[];
  lastSeenMs: number;
}): Promise<{
  unreadCount: number;
  latestDirectItem: FileHubItem | null;
  storageHost: Host | null;
  hubRoot: string;
}> {
  const target = findConfiguredHubStorageHost(options.hosts);
  if (!target) {
    return { unreadCount: 0, latestDirectItem: null, storageHost: null, hubRoot: '' };
  }
  const sessionId = await options.transport.prepareHostSession(target.host);
  const bytes = await downloadHubBytesViaTransport(
    options.transport,
    sessionId,
    `${target.hubRoot}/${FILE_HUB_MANIFEST_NAME}`,
    FILE_HUB_MANIFEST_NAME,
  );
  const parsed = JSON.parse(new TextDecoder().decode(bytes)) as FileHubManifest;
  const active = pruneExpiredFileHubManifest(parsed).items;
  const deviceKeys = getCurrentDeviceKeys();
  const forMe = filterFileHubItemsByAudience(
    active.map((item) => ({ ...item, targets: item.targetDevices })),
    deviceKeys,
    false,
  );
  const unread = forMe.filter((item) => {
    const ts = Date.parse(item.createdAt || '');
    return Number.isFinite(ts) && ts > options.lastSeenMs;
  });
  const latestDirect = unread
    .filter((item) => item.targetDevices.length > 0 && !item.targetDevices.includes('*') && !item.targetDevices.includes('all'))
    .sort((a, b) => Date.parse(b.createdAt || '') - Date.parse(a.createdAt || ''))[0] ?? null;
  return {
    unreadCount: unread.length,
    latestDirectItem: latestDirect,
    storageHost: target.host,
    hubRoot: target.hubRoot,
  };
}

export async function pullHubItemAndOpenOnDevice(options: {
  transport: FileHubTransportPort;
  storageHost: Host;
  hubRoot: string;
  item: FileHubItem;
}): Promise<{ ok: boolean; error?: string }> {
  const relPath = options.item.hubRelPath;
  const remotePath = relPath ? `${options.item.storageRoot || options.hubRoot}/${relPath}` : options.item.remotePath;
  if (!remotePath) {
    return { ok: false, error: '文件远端路径缺失' };
  }
  const sessionId = await options.transport.prepareHostSession(options.storageHost);
  const bytes = await downloadHubBytesViaTransport(
    options.transport,
    sessionId,
    remotePath,
    options.item.fileName,
  );
  const saved = await saveLocalFileAndInvoke({
    fileName: options.item.fileName,
    bytes,
    mimeType: inferMimeTypeFromFileName(options.item.fileName),
    mode: 'open',
    invokeImmediately: true,
  });
  return saved.ok ? { ok: true } : { ok: false, error: saved.error };
}

export function startFileHubArrivalPoll(options: {
  transport: FileHubTransportPort;
  hosts: readonly Host[];
  getLastSeenMs: () => number;
  subscribeForeground: (cb: () => void) => () => void;
  onResult: (res: {
    unreadCount: number;
    latestDirectItem: FileHubItem | null;
    storageHost: Host | null;
    hubRoot: string;
  }) => void;
}): () => void {
  let disposed = false;
  const poll = () => {
    if (disposed) return;
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
    void pollFileHubUnreadAndLatestTarget({
      transport: options.transport,
      hosts: options.hosts,
      lastSeenMs: options.getLastSeenMs(),
    }).then((res) => {
      if (!disposed) options.onResult(res);
    }).catch(() => undefined);
  };
  const initTimer = window.setTimeout(poll, 4000);
  const interval = window.setInterval(poll, 30_000);
  const unsubFg = options.subscribeForeground(poll);
  return () => {
    disposed = true;
    window.clearTimeout(initTimer);
    window.clearInterval(interval);
    unsubFg();
  };
}
