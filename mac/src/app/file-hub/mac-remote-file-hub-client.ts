import {
  DEFAULT_FILE_HUB_TTL_MS,
  FILE_HUB_MANIFEST_NAME,
  FILE_HUB_SHARE_DIR_NAME,
  FILE_HUB_T2S_PHYSICAL_ROOT,
  buildFileHubShareRelPath,
  mergeFileHubManifestWithShareEntries,
  parseAccountFileHubConfig,
  pruneExpiredFileHubManifest,
  removeFileHubManifestItem,
  resolveFileHubShareDir,
  upsertFileHubManifestItem,
  formatDirectDaemonHttpOrigin,
  streamFileDownloadOverHttp,
  streamFileUploadOverHttp,
  type AccountFileHubConfig,
  type FileHubDirectoryEntry,
  type FileHubItem,
  type FileHubManifest,
  type FileHubStorageDeviceOption,
  type Host,
} from '@zterm/shared';
import { FILE_TRANSFER_WIRE_CHUNK_BYTES } from '@zterm/shared/protocol';
import type { MacRuntimeRegistry } from '../runtime/MacRuntimeRegistry';
import type { MacRuntimeKey } from '../workspace/workspace-store';
import { normalizeRelayBaseUrl, readMacRelayAccount } from '../server-directory/MacRelayAccount';

export interface MacFsBridgeLike {
  getDownloadDir: () => Promise<string>;
  mkdir: (dirPath: string) => Promise<{ ok: boolean; error?: string }>;
  saveFile: (
    dirPath: string,
    fileName: string,
    dataBase64: string,
    options?: { avoidOverwrite?: boolean },
  ) => Promise<{ ok: boolean; path?: string; error?: string }>;
  readFile: (filePath: string) => Promise<{ ok: boolean; dataBase64: string; size: number; error?: string }>;
  readFileChunk?: (filePath: string, offset: number, length: number) => Promise<{ ok: boolean; data: ArrayBuffer; bytesRead: number; eof: boolean; error?: string }>;
  statFile?: (filePath: string) => Promise<{ ok: boolean; size: number; error?: string }>;
  openWriteFile?: (dirPath: string, fileName: string, options?: { append?: boolean; avoidOverwrite?: boolean }) => Promise<{ ok: boolean; streamId?: string; path?: string; error?: string }>;
  appendWriteFile?: (streamId: string, data: ArrayBuffer | Uint8Array) => Promise<{ ok: boolean; bytesWritten?: number; size?: number; error?: string }>;
  closeWriteFile?: (streamId: string) => Promise<{ ok: boolean; path?: string; size?: number; error?: string }>;
  abortWriteFile?: (streamId: string) => Promise<{ ok: boolean; error?: string }>;
}

interface FileHubHttpContext {
  baseUrl: string;
  token?: string;
}

function resolveFileHubHttpContext(storageHost: Host): FileHubHttpContext | null {
  const baseUrl = formatDirectDaemonHttpOrigin(storageHost.bridgeHost, storageHost.bridgePort);
  if (!baseUrl || typeof fetch !== 'function') return null;
  return {
    baseUrl,
    token: storageHost.authToken?.trim() || undefined,
  };
}

export interface RemoteHubListResult {
  ok: boolean;
  items: FileHubItem[];
  rootDir: string;
  shareDir: string;
  error?: string;
}

export interface RemoteHubDownloadBytesResult {
  ok: boolean;
  bytes?: Uint8Array;
  bytesBase64?: string;
  error?: string;
}

export interface RemoteHubDownloadToLocalResult {
  ok: boolean;
  localPath?: string;
  error?: string;
}

export interface RemoteHubUploadResult {
  ok: boolean;
  item?: FileHubItem;
  error?: string;
}

export interface RemoteHubRemoveResult {
  ok: boolean;
  removedId?: string;
  error?: string;
}

export function uint8ToBase64Chunked(bytes: Uint8Array): string {
  const step = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += step) binary += String.fromCharCode(...bytes.subarray(i, i + step));
  return btoa(binary);
}

export function base64ToUint8(base64: string): Uint8Array {
  const binary = atob(base64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
  return out;
}

export function joinPosixPath(base: string, segment: string): string {
  const left = base.replace(/\/+$/, '');
  const right = segment.replace(/^\/+/, '');
  return left ? `${left}/${right}` : `/${right}`;
}

function sanitizeLeafFileName(fileName: string): string {
  const trimmed = fileName.trim();
  const base = trimmed.split(/[/\\]/).pop() ?? trimmed;
  return base || 'transfer-file';
}

function createEmptyManifest(): FileHubManifest {
  return {
    schemaVersion: 'zterm-file-hub/v1',
    updatedAt: new Date().toISOString(),
    items: [],
  };
}

function isT2sStorageHost(host: Host): boolean {
  const names = [host.name, host.id, host.daemonHostId, host.relayDeviceId]
    .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
    .map((v) => v.trim().toLowerCase());
  if (names.some((v) => v.includes('t2s'))) return true;
  const addrs = [host.bridgeHost, host.tailscaleHost, host.ipv4Host]
    .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
    .map((v) => v.trim());
  return addrs.some((addr) => addr === '100.77.11.8' || addr === '192.168.0.13');
}

function hostMatchesDeviceKey(host: Host, deviceKey: string): boolean {
  const target = deviceKey.trim().toLowerCase();
  if (!target) return false;
  const candidates = [host.relayDeviceId, host.daemonHostId, host.id, host.name]
    .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
    .map((v) => v.trim().toLowerCase());
  return candidates.includes(target);
}

export function resolveMacStorageHost(
  hosts: readonly Host[],
  selectedStorageId?: string | null,
  hubConfig?: AccountFileHubConfig | null,
): Host | null {
  if (hosts.length === 0) return null;
  const preferredKeys = [selectedStorageId, hubConfig?.defaultStorageDeviceId]
    .filter((v): v is string => typeof v === 'string' && v.trim().length > 0);
  for (const key of preferredKeys) {
    const matched = hosts.find((h) => hostMatchesDeviceKey(h, key));
    if (matched) return matched;
  }
  const markedStorage = hosts.find((h) => Boolean(h.isStorageDevice && h.storageProfile));
  if (markedStorage) return markedStorage;
  return hosts.find((h) => isT2sStorageHost(h)) ?? null;
}

export function resolveMacHubRootPath(
  storageHost: Host | null,
  activeStorage?: FileHubStorageDeviceOption | null,
  hubConfig?: AccountFileHubConfig | null,
): string {
  const candidates = [
    activeStorage?.defaultRootPath,
    storageHost?.storageProfile?.defaultRootPath,
    hubConfig?.defaultStorageRoot,
  ];
  for (const candidate of candidates) if (typeof candidate === 'string' && candidate.trim().length > 0) return candidate.trim().replace(/\/+$/, '');
  return FILE_HUB_T2S_PHYSICAL_ROOT;
}

export async function fetchMacRelayFileHubConfig(): Promise<AccountFileHubConfig | null> {
  try {
    const account = readMacRelayAccount();
    if (!account?.accessToken || !account.relayBaseUrl) return null;
    const url = new URL('api/file-hub/config', normalizeRelayBaseUrl(account.relayBaseUrl)).toString();
    const res = await fetch(url, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${account.accessToken}`,
        Accept: 'application/json',
      },
    });
    if (!res.ok) return null;
    const json = (await res.json()) as { config?: unknown; ok?: boolean } & Record<string, unknown>;
    const raw = json && typeof json === 'object' && 'config' in json && json.config ? json.config : json;
    return parseAccountFileHubConfig(raw);
  } catch {
    return null;
  }
}

export async function ensureStorageControlRuntime(
  runtimeRegistry: MacRuntimeRegistry,
  storageHost: Host,
  timeoutMs = 12_000,
) {
  const runtimeKey = `file-hub:${storageHost.id}` as MacRuntimeKey;
  const runtime = runtimeRegistry.ensureRuntime(
    {
      kind: 'remote',
      runtimeKey,
      target: storageHost,
      connectionPlane: 'control-only',
    },
    { connect: true },
  );
  if (runtime.getState().connection.status === 'connected') return runtime;
  await new Promise<void>((resolvePromise, rejectPromise) => {
    let settled = false;
    let unsub: (() => void) | null = null;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      unsub?.();
      rejectPromise(new Error(`连接存储主机 ${storageHost.name} 超时`));
    }, timeoutMs);

    const check = () => {
      if (settled) return;
      const conn = runtime.getState().connection;
      if (conn.status === 'connected') {
        settled = true;
        clearTimeout(timer);
        unsub?.();
        resolvePromise();
      } else if (conn.status === 'error') {
        settled = true;
        clearTimeout(timer);
        unsub?.();
        rejectPromise(new Error(conn.error || `连接存储主机 ${storageHost.name} 失败`));
      }
    };

    unsub = runtimeRegistry.subscribeRuntime(runtimeKey, check);
    check();
  });
  return runtime;
}

function sendListDirRequest(
  runtime: ReturnType<MacRuntimeRegistry['ensureRuntime']>,
  remotePath: string,
  timeoutMs = 15_000,
): Promise<FileHubDirectoryEntry[]> {
  const requestId = `hub-ls-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  return new Promise<FileHubDirectoryEntry[]>((resolvePromise, rejectPromise) => {
    let settled = false;
    let unsub: (() => void) | null = null;
    const finish = (ok: boolean, payload: FileHubDirectoryEntry[] | string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      unsub?.();
      if (ok) resolvePromise(payload as FileHubDirectoryEntry[]); else rejectPromise(new Error(payload as string));
    };

    const timer = setTimeout(() => finish(false, `读取共享目录超时 (${remotePath})`), timeoutMs);
    unsub = runtime.onFileTransferMessage((raw) => {
      const msg = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
      const msgType = typeof msg.type === 'string' ? msg.type : '';
      const payload = (msg.payload && typeof msg.payload === 'object' ? msg.payload : {}) as Record<string, unknown>;
      if (payload.requestId !== requestId) return;
      if (msgType === 'file-list-response') {
        const rawEntries = Array.isArray(payload.entries) ? payload.entries : [];
        const entries: FileHubDirectoryEntry[] = rawEntries
          .filter((e): e is Record<string, unknown> => Boolean(e && typeof e === 'object'))
          .map((e) => ({
            name: typeof e.name === 'string' ? e.name : '',
            isDir: e.type === 'directory',
            size: Number(e.size ?? 0),
            mtimeMs: Number(e.modified ?? 0),
          }))
          .filter((e) => e.name.length > 0);
        finish(true, entries);
      } else if (msgType === 'file-list-error' || msgType === 'file-download-error' || msgType === 'file-transfer-error') finish(false, String(payload.error ?? payload.message ?? '读取共享目录失败'));
    });

    const sent = runtime.sendRawJson({
      type: 'file-list-request',
      payload: { requestId, path: remotePath },
    });
    if (!sent) finish(false, '文件传输连接未就绪');
  });
}

function downloadBytesFromRuntime(
  runtime: ReturnType<MacRuntimeRegistry['ensureRuntime']>,
  remotePath: string,
  fileName: string,
  timeoutMs = 60_000,
): Promise<Uint8Array> {
  const requestId = `hub-dl-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  return new Promise<Uint8Array>((resolvePromise, rejectPromise) => {
    let settled = false;
    let unsub: (() => void) | null = null;
    const chunks = new Map<number, Uint8Array>();

    const finishOk = (bytes: Uint8Array) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      unsub?.();
      resolvePromise(bytes);
    };
    const finishErr = (msg: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      unsub?.();
      rejectPromise(new Error(msg));
    };

    const timer = setTimeout(() => finishErr(`下载文件超时 (${fileName})`), timeoutMs);
    unsub = runtime.onFileTransferMessage((raw) => {
      const msg = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
      const msgType = typeof msg.type === 'string' ? msg.type : '';
      const payload = (msg.payload && typeof msg.payload === 'object' ? msg.payload : {}) as Record<string, unknown>;
      if (payload.requestId !== requestId) return;
      if (msgType === 'file-download-chunk') {
        const chunkIndex = typeof payload.chunkIndex === 'number' ? payload.chunkIndex : chunks.size;
        const dataBase64 = typeof payload.dataBase64 === 'string' ? payload.dataBase64 : '';
        chunks.set(chunkIndex, dataBase64 ? base64ToUint8(dataBase64) : new Uint8Array(0));
      } else if (msgType === 'file-download-complete') {
        const ordered = [...chunks.keys()].sort((a, b) => a - b);
        const total = ordered.reduce((sum, idx) => sum + (chunks.get(idx)?.length ?? 0), 0);
        const merged = new Uint8Array(total);
        let offset = 0;
        for (const idx of ordered) {
          const part = chunks.get(idx)!;
          merged.set(part, offset);
          offset += part.length;
        }
        finishOk(merged);
      } else if (msgType === 'file-download-error') finishErr(String(payload.error ?? payload.message ?? '拉取文件失败'));
    });

    const sent = runtime.sendRawJson({
      type: 'file-download-request',
      payload: {
        requestId,
        remotePath,
        fileName,
        totalBytes: 0,
      },
    });
    if (!sent) finishErr('文件传输连接未就绪');
  });
}

function uploadBytesToRuntime(
  runtime: ReturnType<MacRuntimeRegistry['ensureRuntime']>,
  remoteDir: string,
  fileName: string,
  bytes: Uint8Array,
  timeoutMs = 60_000,
): Promise<string> {
  const requestId = `hub-ul-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const totalBytes = bytes.length;
  const chunkCount = Math.max(1, Math.ceil(totalBytes / FILE_TRANSFER_WIRE_CHUNK_BYTES));

  return new Promise<string>((resolvePromise, rejectPromise) => {
    let settled = false;
    let unsub: (() => void) | null = null;

    const finishOk = (remotePath: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      unsub?.();
      resolvePromise(remotePath);
    };
    const finishErr = (msg: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      unsub?.();
      rejectPromise(new Error(msg));
    };

    const timer = setTimeout(() => finishErr(`上传文件超时 (${fileName})`), timeoutMs);
    unsub = runtime.onFileTransferMessage((raw) => {
      const msg = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
      const msgType = typeof msg.type === 'string' ? msg.type : '';
      const payload = (msg.payload && typeof msg.payload === 'object' ? msg.payload : {}) as Record<string, unknown>;
      if (payload.requestId !== requestId) return;
      if (msgType === 'file-upload-complete') finishOk(
          typeof payload.filePath === 'string' && payload.filePath.trim()
            ? payload.filePath
            : joinPosixPath(remoteDir, fileName),
        ); else if (msgType === 'file-upload-error') finishErr(String(payload.error ?? payload.message ?? '上传文件失败'));
    });

    const started = runtime.sendRawJson({
      type: 'file-upload-start',
      payload: {
        requestId,
        targetDir: remoteDir,
        fileName,
        fileSize: totalBytes,
        chunkCount,
        resume: false,
      },
    });
    if (!started) {
      finishErr('文件传输连接未就绪');
      return;
    }

    for (let chunkIndex = 0; chunkIndex < chunkCount && !settled; chunkIndex += 1) {
      const offset = chunkIndex * FILE_TRANSFER_WIRE_CHUNK_BYTES;
      const end = Math.min(totalBytes, offset + FILE_TRANSFER_WIRE_CHUNK_BYTES);
      const dataBase64 = totalBytes === 0 ? '' : uint8ToBase64Chunked(bytes.subarray(offset, end));
      const ok = runtime.sendRawJson({
        type: 'file-upload-chunk',
        payload: { requestId, chunkIndex, dataBase64 },
      });
      if (!ok) {
        finishErr('传输分片失败：连接已断开');
        return;
      }
    }

    if (!settled) {
      const ended = runtime.sendRawJson({
        type: 'file-upload-end',
        payload: { requestId },
      });
      if (!ended) finishErr('提交上传失败：连接已断开');
    }
  });
}

async function downloadBytesOverHttp(
  http: FileHubHttpContext,
  remotePath: string,
): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  let total = 0;
  await streamFileDownloadOverHttp({
    baseUrl: http.baseUrl,
    token: http.token,
    remotePath,
    maxRetries: 2,
    onChunk: (chunk) => {
      chunks.push(chunk.slice());
      total += chunk.byteLength;
    },
  });
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
}

async function uploadBytesOverHttp(
  http: FileHubHttpContext,
  remoteDir: string,
  fileName: string,
  bytes: Uint8Array,
  requestId: string,
): Promise<string> {
  await streamFileUploadOverHttp({
    baseUrl: http.baseUrl,
    token: http.token,
    requestId,
    fileName,
    targetDir: remoteDir,
    totalBytes: bytes.byteLength,
    maxRetries: 2,
    readChunk: (offset, length) => bytes.subarray(offset, offset + length),
  });
  return joinPosixPath(remoteDir, fileName);
}

async function readRemoteManifestOrEmpty(
  runtime: ReturnType<MacRuntimeRegistry['ensureRuntime']>,
  rootDir: string,
): Promise<FileHubManifest> {
  try {
    const raw = await downloadBytesFromRuntime(
      runtime,
      joinPosixPath(rootDir, FILE_HUB_MANIFEST_NAME),
      FILE_HUB_MANIFEST_NAME,
      10_000,
    );
    const text = new TextDecoder('utf-8').decode(raw);
    const parsed = JSON.parse(text) as Partial<FileHubManifest>;
    if (parsed && Array.isArray(parsed.items)) return {
        schemaVersion: 'zterm-file-hub/v1',
        updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : new Date().toISOString(),
        items: parsed.items as FileHubItem[],
      };
  } catch {
    // Missing or unreadable manifest falls back to empty manifest + share dir scan
  }
  return createEmptyManifest();
}

async function writeRemoteManifest(
  runtime: ReturnType<MacRuntimeRegistry['ensureRuntime']>,
  rootDir: string,
  manifest: FileHubManifest,
): Promise<void> {
  const bytes = new TextEncoder().encode(JSON.stringify(manifest, null, 2));
  await uploadBytesToRuntime(runtime, rootDir, FILE_HUB_MANIFEST_NAME, bytes, 15_000);
}

export async function listRemoteHubFiles(
  runtimeRegistry: MacRuntimeRegistry,
  storageHost: Host,
  rootDir: string,
  shareDirName = FILE_HUB_SHARE_DIR_NAME,
): Promise<RemoteHubListResult> {
  const shareDir = resolveFileHubShareDir(rootDir, shareDirName);
  try {
    const runtime = await ensureStorageControlRuntime(runtimeRegistry, storageHost);
    const [manifest, entries] = await Promise.all([
      readRemoteManifestOrEmpty(runtime, rootDir),
      sendListDirRequest(runtime, shareDir).catch(() => [] as FileHubDirectoryEntry[]),
    ]);
    const pruned = pruneExpiredFileHubManifest(manifest, Date.now());
    const mergedItems = mergeFileHubManifestWithShareEntries(pruned.items, entries, {
      storageDeviceId: storageHost.relayDeviceId ?? storageHost.id,
      storageRoot: rootDir,
      shareDirName,
    });
    return {
      ok: true,
      items: mergedItems,
      rootDir,
      shareDir,
    };
  } catch (err) {
    return {
      ok: false,
      items: [],
      rootDir,
      shareDir,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function downloadRemoteHubFileBytes(
  runtimeRegistry: MacRuntimeRegistry,
  storageHost: Host,
  rootDir: string,
  item: Pick<FileHubItem, 'fileName' | 'hubRelPath'>,
): Promise<RemoteHubDownloadBytesResult> {
  try {
    const runtime = await ensureStorageControlRuntime(runtimeRegistry, storageHost);
    const relPath = item.hubRelPath?.trim() || `${FILE_HUB_SHARE_DIR_NAME}/${sanitizeLeafFileName(item.fileName)}`;
    const remotePath = joinPosixPath(rootDir, relPath);
    const http = resolveFileHubHttpContext(storageHost);
    if (http) try {
        const bytes = await downloadBytesOverHttp(http, remotePath);
        return {
          ok: true,
          bytes,
          bytesBase64: uint8ToBase64Chunked(bytes),
        };
      } catch {
        // Direct HTTP binary streaming is unavailable; fall back to the WebSocket chunk protocol.
      }
    const bytes = await downloadBytesFromRuntime(runtime, remotePath, item.fileName);
    return {
      ok: true,
      bytes,
      bytesBase64: uint8ToBase64Chunked(bytes),
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function downloadRemoteHubFileToLocal(
  runtimeRegistry: MacRuntimeRegistry,
  storageHost: Host,
  rootDir: string,
  item: Pick<FileHubItem, 'fileName' | 'hubRelPath'>,
  fsApi: MacFsBridgeLike,
): Promise<RemoteHubDownloadToLocalResult> {
  try {
    const runtime = await ensureStorageControlRuntime(runtimeRegistry, storageHost);
    const relPath = item.hubRelPath?.trim() || `${FILE_HUB_SHARE_DIR_NAME}/${sanitizeLeafFileName(item.fileName)}`;
    const remotePath = joinPosixPath(rootDir, relPath);
    const baseDownloadDir = await fsApi.getDownloadDir();
    const targetDir = joinPosixPath(baseDownloadDir, 'zterm');
    const mk = await fsApi.mkdir(targetDir);
    if (!mk.ok) return { ok: false, error: mk.error ?? `无法创建下载目录：${targetDir}` };
    const safeName = sanitizeLeafFileName(item.fileName);
    const http = resolveFileHubHttpContext(storageHost);
    const canStreamHttp = Boolean(
      http
      && typeof fetch === 'function'
      && fsApi.openWriteFile
      && fsApi.appendWriteFile
      && fsApi.closeWriteFile,
    );
    if (http && canStreamHttp) {
      let streamId: string | undefined;
      try {
        const opened = await fsApi.openWriteFile!(targetDir, safeName, { avoidOverwrite: true });
        if (!opened.ok || !opened.streamId) throw new Error(opened.error ?? '无法创建本地下载文件');
        streamId = opened.streamId;
        const activeStreamId = streamId;
        await streamFileDownloadOverHttp({
          baseUrl: http.baseUrl,
          token: http.token,
          remotePath,
          maxRetries: 2,
          onChunk: async (chunk) => {
            const appended = await fsApi.appendWriteFile!(activeStreamId, chunk);
            if (!appended.ok) throw new Error(appended.error ?? '写入本地文件失败');
          },
        });
        const closed = await fsApi.closeWriteFile!(activeStreamId);
        if (!closed.ok) throw new Error(closed.error ?? '保存本地文件失败');
        return {
          ok: true,
          localPath: closed.path ?? joinPosixPath(targetDir, safeName),
        };
      } catch {
        if (streamId) await fsApi.abortWriteFile?.(streamId).catch(() => undefined);
        // Direct HTTP binary streaming failed; fall back to the WebSocket chunk protocol.
      }
    }
    const bytes = await downloadBytesFromRuntime(runtime, remotePath, item.fileName);
    const saved = await fsApi.saveFile(targetDir, safeName, uint8ToBase64Chunked(bytes), { avoidOverwrite: true });
    if (!saved.ok) return { ok: false, error: saved.error ?? `保存文件失败：${safeName}` };
    return {
      ok: true,
      localPath: saved.path ?? joinPosixPath(targetDir, safeName),
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

async function registerRemoteHubItem(
  runtime: ReturnType<MacRuntimeRegistry['ensureRuntime']>,
  storageHost: Host,
  rootDir: string,
  shareDirName: string,
  safeName: string,
  sizeBytes: number,
  sourceDevice: string,
  targetDevices: string[] = ['*'],
): Promise<RemoteHubUploadResult> {
  const nowMs = Date.now();
  const itemId = `hub-${nowMs.toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  const currentManifest = await readRemoteManifestOrEmpty(runtime, rootDir);
  const prunedManifest = pruneExpiredFileHubManifest(currentManifest, nowMs);
  const item: FileHubItem = {
    itemId,
    fileName: safeName,
    bytes: typeof sizeBytes === 'number' && Number.isFinite(sizeBytes) ? sizeBytes : 0,
    sha256: '',
    sourceDevice,
    targetDevices,
    route: 't2s-shared-hub',
    storageKind: 't2s-hub',
    storageDeviceId: storageHost.relayDeviceId ?? storageHost.id,
    storageRoot: rootDir,
    hubRelPath: buildFileHubShareRelPath(safeName, prunedManifest.items, itemId, shareDirName),
    createdAt: new Date(nowMs).toISOString(),
    expiresAt: new Date(nowMs + DEFAULT_FILE_HUB_TTL_MS).toISOString(),
  };

  const nextManifest = upsertFileHubManifestItem(
    prunedManifest,
    item,
    nowMs,
  );
  await writeRemoteManifest(runtime, rootDir, nextManifest);
  return { ok: true, item };
}

export async function uploadLocalFileToRemoteHub(
  runtimeRegistry: MacRuntimeRegistry,
  storageHost: Host,
  rootDir: string,
  shareDirName: string,
  localFile: { fileName: string; bytesBase64: string; size?: number },
  sourceDevice = 'macOS',
  targetDevices: string[] = ['*'],
): Promise<RemoteHubUploadResult> {
  try {
    const runtime = await ensureStorageControlRuntime(runtimeRegistry, storageHost);
    const safeName = sanitizeLeafFileName(localFile.fileName);
    const bytes = base64ToUint8(localFile.bytesBase64);
    const shareDir = resolveFileHubShareDir(rootDir, shareDirName);
    await uploadBytesToRuntime(runtime, shareDir, safeName, bytes);
    return await registerRemoteHubItem(
      runtime,
      storageHost,
      rootDir,
      shareDirName,
      safeName,
      typeof localFile.size === 'number' && Number.isFinite(localFile.size) ? localFile.size : bytes.length,
      sourceDevice,
      targetDevices,
    );
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function sendFileHubDeleteRequest(
  runtime: ReturnType<MacRuntimeRegistry['ensureRuntime']>,
  input: { itemId: string; rootDir: string; shareDirName?: string },
): Promise<RemoteHubRemoveResult> {
  const requestId = `fhdel-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  return new Promise((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      unsub();
      resolve({ ok: false, error: '删除请求超时' });
    }, 10_000);
    const unsub = runtime.onFileTransferMessage((raw) => {
      if (settled) return;
      const msg = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
      if (msg.type !== 'file-hub-delete-response') return;
      const payload = (msg.payload && typeof msg.payload === 'object' ? msg.payload : {}) as Record<string, unknown>;
      if (String(payload.requestId ?? '') !== requestId) return;
      settled = true;
      clearTimeout(timer);
      unsub();
      if (payload.ok === true) {
        resolve({ ok: true, removedId: typeof payload.removedId === 'string' ? payload.removedId : input.itemId });
      } else {
        resolve({ ok: false, error: typeof payload.error === 'string' ? payload.error : '删除失败' });
      }
    });
    const sent = runtime.sendRawJson({
      type: 'file-hub-delete-request',
      payload: {
        requestId,
        itemId: input.itemId,
        rootDir: input.rootDir,
        ...(input.shareDirName ? { shareDirName: input.shareDirName } : {}),
      },
    });
    if (!sent && !settled) {
      settled = true;
      clearTimeout(timer);
      unsub();
      resolve({ ok: false, error: '文件传输连接未就绪' });
    }
  });
}

export async function removeRemoteHubItem(
  runtimeRegistry: MacRuntimeRegistry,
  storageHost: Host,
  rootDir: string,
  itemId: string,
  shareDirName?: string,
): Promise<RemoteHubRemoveResult> {
  let httpError: string | undefined;
  const origin = formatDirectDaemonHttpOrigin(storageHost.bridgeHost, storageHost.bridgePort);
  if (origin && typeof fetch === 'function') {
    try {
      const headers: Record<string, string> = storageHost.authToken
        ? { Authorization: `Bearer ${storageHost.authToken}` }
        : {};
      const resp = await fetch(
        `${origin}/v1/file-hub/items/${encodeURIComponent(itemId)}`,
        {
          method: 'DELETE',
          headers,
          signal: typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
            ? AbortSignal.timeout(4000)
            : undefined,
        },
      );
      if (resp.ok) {
        return { ok: true, removedId: itemId };
      }
      httpError = `HTTP ${resp.status}`;
    } catch (err) {
      httpError = err instanceof Error ? err.message : String(err);
    }
  }
  try {
    const runtime = await ensureStorageControlRuntime(runtimeRegistry, storageHost);
    const wsRes = await sendFileHubDeleteRequest(runtime, { itemId, rootDir, shareDirName });
    if (wsRes.ok) {
      return wsRes;
    }
    if (itemId.startsWith('share:')) {
      return { ok: false, error: wsRes.error ?? httpError ?? '删除失败' };
    }
    const currentManifest = await readRemoteManifestOrEmpty(runtime, rootDir);
    const nextManifest = removeFileHubManifestItem(currentManifest, itemId);
    await writeRemoteManifest(runtime, rootDir, nextManifest);
    return { ok: true, removedId: itemId };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : (httpError ?? String(err)),
    };
  }
}

export interface MacFileHubCliBridgeLike {
  selectFiles?: () => Promise<{ ok: boolean; paths: string[]; canceled?: boolean; error?: string }>;
  list?: () => Promise<{ ok: boolean; manifest?: { items?: unknown[] }; error?: string }>;
  put?: (payload: {
    filePath: string;
    targets?: string[];
    route?: 'auto' | 'direct' | 'hub' | 't2s';
    device?: string;
    message?: string;
    agent?: string;
  }) => Promise<{ ok: boolean; error?: string }>;
  get?: (payload: { itemId: string; outDir?: string }) => Promise<{ ok: boolean; localPath?: string; error?: string }>;
  fetchForDelivery?: (payload: { itemId: string; fileName?: string }) => Promise<{
    ok: boolean;
    fileName?: string;
    mimeType?: string;
    bytesBase64?: string;
    localPath?: string;
    error?: string;
  }>;
  rm?: (payload: { itemId: string }) => Promise<{ ok: boolean; removedId?: string; error?: string }>;
  revealPath?: (localPath: string) => Promise<{ ok: boolean; localPath?: string; error?: string }>;
  openPath?: (localPath: string) => Promise<{ ok: boolean; localPath?: string; error?: string }>;
  storageList?: () => Promise<{
    ok: boolean;
    defaultStorageDeviceId?: string | null;
    defaultStorageRoot?: string | null;
    shareDirName?: string;
    devices?: FileHubStorageDeviceOption[];
  }>;
  configGet?: () => Promise<{
    ok: boolean;
    config?: unknown;
    storageDevices?: FileHubStorageDeviceOption[];
  }>;
}

export interface HubFileRefreshInput {
  fileHubApi?: MacFileHubCliBridgeLike;
  runtimeRegistry?: MacRuntimeRegistry | null;
  hosts: readonly Host[];
  selectedStorageId?: string;
  hubConfig: AccountFileHubConfig;
  activeStorage: FileHubStorageDeviceOption | null;
}

export interface HubFileRefreshOutput {
  ok: boolean;
  items: FileHubItem[];
  source: 'cli' | 'remote' | 'none';
  error?: string;
  relayConfig?: AccountFileHubConfig | null;
}

export async function refreshHubFilesWithFallback(input: HubFileRefreshInput): Promise<HubFileRefreshOutput> {
  let cliError: string | undefined;
  let relayConfig: AccountFileHubConfig | null = null;
  if (input.fileHubApi?.list) try {
      const cliRes = await input.fileHubApi.list();
      if (cliRes?.ok) return {
          ok: true,
          items: (cliRes.manifest?.items ?? []) as FileHubItem[],
          source: 'cli',
        };
      cliError = cliRes?.error ?? '读取中转站列表失败';
    } catch (err) {
      cliError = err instanceof Error ? err.message : String(err);
    }

  relayConfig = await fetchMacRelayFileHubConfig();
  const effectiveConfig = relayConfig ?? input.hubConfig;
  const storageHost = resolveMacStorageHost(input.hosts, input.selectedStorageId, effectiveConfig);
  if (!input.runtimeRegistry || !storageHost) return {
      ok: false,
      items: [],
      source: 'none',
      relayConfig,
      error: cliError
        ? `${cliError}（且未找到可用的存储主机，请先登录或添加 T2S 主机）`
        : '未找到可用的中转站存储主机，请先登录或配置存储设备',
    };
  const rootDir = resolveMacHubRootPath(storageHost, input.activeStorage, effectiveConfig);
  const shareDirName = effectiveConfig.shareDirName || input.activeStorage?.shareDirName || FILE_HUB_SHARE_DIR_NAME;
  const remoteRes = await listRemoteHubFiles(input.runtimeRegistry, storageHost, rootDir, shareDirName);
  if (remoteRes.ok) return {
      ok: true,
      items: remoteRes.items,
      source: 'remote',
      relayConfig,
    };
  return {
    ok: false,
    items: [],
    source: 'none',
    relayConfig,
    error: remoteRes.error ?? cliError ?? '读取中转站文件失败',
  };
}

export interface HubUploadInput {
  fileHubApi?: MacFileHubCliBridgeLike;
  fsApi?: MacFsBridgeLike;
  runtimeRegistry?: MacRuntimeRegistry | null;
  hosts: readonly Host[];
  selectedStorageId?: string;
  hubConfig: AccountFileHubConfig;
  activeStorage: FileHubStorageDeviceOption | null;
  filePath?: string;
  browserFile?: File;
  targets?: string[];
}

export async function uploadHubFileWithFallback(input: HubUploadInput): Promise<{ ok: boolean; fileName: string; error?: string }> {
  const displayName = input.browserFile?.name
    || sanitizeLeafFileName(input.filePath ?? 'transfer-file');
  const resolvedTargets = input.targets && input.targets.length > 0 ? input.targets : ['all'];
  let cliError: string | undefined;
  if (input.filePath && input.fileHubApi?.put) try {
      const cliRes = await input.fileHubApi.put({
        filePath: input.filePath,
        targets: resolvedTargets,
        route: 'auto',
        ...(input.selectedStorageId ? { device: input.selectedStorageId } : {}),
      });
      if (cliRes?.ok) return { ok: true, fileName: displayName };
      cliError = cliRes?.error ?? `上传失败：${displayName}`;
    } catch (err) {
      cliError = err instanceof Error ? err.message : String(err);
    }

  const storageHost = resolveMacStorageHost(input.hosts, input.selectedStorageId, input.hubConfig);
  if (!input.runtimeRegistry || !storageHost) return {
      ok: false,
      fileName: displayName,
      error: cliError ?? '未找到可用的中转站存储主机',
    };

  const rootDir = resolveMacHubRootPath(storageHost, input.activeStorage, input.hubConfig);
  const shareDirName = input.hubConfig.shareDirName || input.activeStorage?.shareDirName || FILE_HUB_SHARE_DIR_NAME;
  const http = resolveFileHubHttpContext(storageHost);
  if (http && typeof fetch === 'function') {
    try {
      const runtime = await ensureStorageControlRuntime(input.runtimeRegistry, storageHost);
      const shareDir = resolveFileHubShareDir(rootDir, shareDirName);
      const safeName = sanitizeLeafFileName(displayName);
      const requestId = `hub-http-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
      if (input.browserFile) {
        const totalBytes = input.browserFile.size;
        await streamFileUploadOverHttp({
          baseUrl: http.baseUrl,
          token: http.token,
          requestId,
          fileName: safeName,
          targetDir: shareDir,
          totalBytes,
          maxRetries: 2,
          readChunk: async (offset, length) => new Uint8Array(
            await input.browserFile!.slice(offset, offset + length).arrayBuffer(),
          ),
        });
        const registered = await registerRemoteHubItem(
          runtime,
          storageHost,
          rootDir,
          shareDirName,
          safeName,
          totalBytes,
          'macOS',
        );
        if (registered.ok) return { ok: true, fileName: displayName };
      } else if (input.filePath && input.fsApi?.readFileChunk && input.fsApi.statFile) {
        const stat = await input.fsApi.statFile(input.filePath);
        if (stat.ok) {
          await streamFileUploadOverHttp({
            baseUrl: http.baseUrl,
            token: http.token,
            requestId,
            fileName: safeName,
            targetDir: shareDir,
            totalBytes: stat.size,
            maxRetries: 2,
            readChunk: async (offset, length) => {
              const read = await input.fsApi!.readFileChunk!(input.filePath!, offset, length);
              if (!read.ok) throw new Error(read.error ?? '读取本地文件失败');
              return read.data;
            },
          });
          const registered = await registerRemoteHubItem(
            runtime,
            storageHost,
            rootDir,
            shareDirName,
            safeName,
            stat.size,
            'macOS',
          );
          if (registered.ok) return { ok: true, fileName: displayName };
        }
      }
    } catch {
      // Direct HTTP binary streaming failed; fall back to the WebSocket chunk protocol.
    }
  }

  let bytesBase64 = '';
  let size: number | undefined;
  try {
    if (input.browserFile) {
      const buf = new Uint8Array(await input.browserFile.arrayBuffer());
      bytesBase64 = uint8ToBase64Chunked(buf);
      size = input.browserFile.size;
    } else if (input.filePath && input.fsApi?.readFile) {
      const readRes = await input.fsApi.readFile(input.filePath);
      if (!readRes.ok) return { ok: false, fileName: displayName, error: readRes.error ?? cliError ?? '读取本地文件失败' };
      bytesBase64 = readRes.dataBase64;
      size = readRes.size;
    } else return { ok: false, fileName: displayName, error: cliError ?? '当前环境不支持读取该本地文件' };
  } catch (err) {
    return { ok: false, fileName: displayName, error: err instanceof Error ? err.message : String(err) };
  }

  const remoteRes = await uploadLocalFileToRemoteHub(
    input.runtimeRegistry,
    storageHost,
    rootDir,
    shareDirName,
    { fileName: displayName, bytesBase64, size },
    'macOS',
    resolvedTargets,
  );
  if (remoteRes.ok) return { ok: true, fileName: displayName };
  return { ok: false, fileName: displayName, error: remoteRes.error ?? cliError ?? '上传到中转站失败' };
}

export interface HubDownloadInput {
  fileHubApi?: MacFileHubCliBridgeLike;
  fsApi?: MacFsBridgeLike;
  runtimeRegistry?: MacRuntimeRegistry | null;
  hosts: readonly Host[];
  selectedStorageId?: string;
  hubConfig: AccountFileHubConfig;
  activeStorage: FileHubStorageDeviceOption | null;
  item: FileHubItem;
}

export async function downloadHubFileToLocalWithFallback(input: HubDownloadInput): Promise<RemoteHubDownloadToLocalResult> {
  let cliError: string | undefined;
  if (input.fileHubApi?.get) try {
      const cliRes = await input.fileHubApi.get({ itemId: input.item.itemId });
      if (cliRes?.ok) return { ok: true, localPath: cliRes.localPath };
      cliError = cliRes?.error ?? '下载失败';
    } catch (err) {
      cliError = err instanceof Error ? err.message : String(err);
    }

  const storageHost = resolveMacStorageHost(input.hosts, input.selectedStorageId, input.hubConfig);
  if (!input.runtimeRegistry || !storageHost || !input.fsApi) return {
      ok: false,
      error: cliError ?? '未找到可用的存储主机或本地下载桥接',
    };
  const rootDir = resolveMacHubRootPath(storageHost, input.activeStorage, input.hubConfig);
  const remoteRes = await downloadRemoteHubFileToLocal(
    input.runtimeRegistry,
    storageHost,
    rootDir,
    input.item,
    input.fsApi,
  );
  if (remoteRes.ok) return remoteRes;
  return { ok: false, error: remoteRes.error ?? cliError ?? '下载中转文件失败' };
}

export async function removeHubFileWithFallback(input: HubDownloadInput): Promise<RemoteHubRemoveResult> {
  let cliError: string | undefined;
  if (input.fileHubApi?.rm) try {
      const cliRes = await input.fileHubApi.rm({ itemId: input.item.itemId });
      if (cliRes?.ok) return { ok: true, removedId: cliRes.removedId ?? input.item.itemId };
      cliError = cliRes?.error ?? '移除失败';
    } catch (err) {
      cliError = err instanceof Error ? err.message : String(err);
    }

  const storageHost = resolveMacStorageHost(input.hosts, input.selectedStorageId, input.hubConfig);
  if (!input.runtimeRegistry || !storageHost) return { ok: false, error: cliError ?? '未找到可用的存储主机' };
  const rootDir = resolveMacHubRootPath(storageHost, input.activeStorage, input.hubConfig);
  const remoteRes = await removeRemoteHubItem(input.runtimeRegistry, storageHost, rootDir, input.item.itemId);
  if (remoteRes.ok) return remoteRes;
  return { ok: false, error: remoteRes.error ?? cliError ?? '移除中转文件失败' };
}
