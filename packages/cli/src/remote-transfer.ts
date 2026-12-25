// @policy-pep
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, open, rename, rm, stat } from 'node:fs/promises';
import { basename, dirname, posix } from 'node:path';
import type { TerminalMuxTargetClientMessage } from '../../shared/src/connection/protocol.js';
import type { SessionConnection, SessionConnectionEvent } from './connection.js';
import { sha256File } from './commands/sync-transfer.js';
import { appendTransferLog, type TransferLogEntry } from './transfer-log.js';

export const WS_TRANSFER_CHUNK_BYTES = 16 * 1024;
export const DEFAULT_REMOTE_INBOX_DIR = '~/Downloads/zterm';

export type TransferConnection = Pick<SessionConnection, 'onEvent' | 'sendTargetMessage'>;

export interface TransferLogContext {
  op?: TransferLogEntry['op'];
  target?: string;
  env?: NodeJS.ProcessEnv;
}

export interface RemoteUploadOptions {
  connection: TransferConnection;
  localPath: string;
  remoteDir?: string;
  fileName?: string;
  requestId?: string;
  resume?: boolean;
  bandwidthKbps?: number;
  logContext?: TransferLogContext;
  signal?: AbortSignal;
}

export interface RemoteUploadResult {
  requestId: string;
  remotePath: string;
  bytes: number;
  resumedBytes: number;
  transferredBytes: number;
  sha256: string;
  elapsedMs: number;
}

export interface RemoteDownloadOptions {
  connection: TransferConnection;
  remotePath: string;
  localPath: string;
  resume?: boolean;
  bandwidthKbps?: number;
  logContext?: TransferLogContext;
  signal?: AbortSignal;
}

export interface RemoteDownloadResult {
  requestId: string;
  localPath: string;
  bytes: number;
  resumedBytes: number;
  transferredBytes: number;
  sha256: string;
  elapsedMs: number;
}

function deterministicUploadRequestId(remoteDir: string, fileName: string, fileSize: number): string {
  const digest = createHash('sha256')
    .update(`${remoteDir}\n${fileName}\n${fileSize}`)
    .digest('hex')
    .slice(0, 16);
  return `zterm-up-${digest}`;
}

async function sleepMs(ms: number, signal?: AbortSignal): Promise<void> {
if ((signal?.aborted)) throw new Error('Operation aborted');
return (async () => {
await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error('Operation aborted'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
})();
}

async function computePrefixSha256(filePath: string, bytes: number): Promise<string> {
  const hash = createHash('sha256');
  const fh = await open(filePath, 'r');
  try {
    const buf = Buffer.allocUnsafe(WS_TRANSFER_CHUNK_BYTES);
    let remaining = bytes;
    let offset = 0;
    flowLabel1: while (remaining > 0) {
      const toRead = Math.min(remaining, WS_TRANSFER_CHUNK_BYTES);
      const { bytesRead } = await fh.read(buf, 0, toRead, offset);
            if ((bytesRead <= 0)) {
        break flowLabel1; 
      }
      hash.update(buf.subarray(0, bytesRead));
      remaining -= bytesRead;
      offset += bytesRead;
    }
    return hash.digest('hex');
  } finally {
    await fh.close();
  }
}

function targetMessageType(event: SessionConnectionEvent): {
  type?: string;
  payload?: Record<string, unknown>;
} | null {
if ((event.type !== 'target-message')) return null;
{
  const msg = event.message as unknown as { type?: unknown; payload?: unknown };
    if ((!msg || typeof msg.type !== 'string')) return null;
  return {
      type: msg.type,
      payload: (msg.payload && typeof msg.payload === 'object' ? msg.payload : {}) as Record<string, unknown>,
    };
}
}

export async function uploadRemoteFile(options: RemoteUploadOptions): Promise<RemoteUploadResult> {
const startedAt = Date.now();
const info = await stat(options.localPath);
if ((!info.isFile())) throw new Error(`不是普通文件：${options.localPath}`);
if ((info.size <= 0)) throw new Error(`无法传输空文件（0 字节）：${options.localPath}`);
return (async () => {
const remoteDir = (options.remoteDir || DEFAULT_REMOTE_INBOX_DIR).trim();
const fileName = (options.fileName || basename(options.localPath)).trim();
const fileSize = info.size;
const chunkCount = Math.max(1, Math.ceil(fileSize / WS_TRANSFER_CHUNK_BYTES));
const resume = options.resume !== false;
const requestId = options.requestId || (resume
    ? deterministicUploadRequestId(remoteDir, fileName, fileSize)
    : `zterm-up-${randomUUID().slice(0, 12)}`);
const sha256 = await sha256File(options.localPath);
let resumedChunks = 0;
let ackedChunks = 0;
let resolveProgress: ((chunkIndex: number) => void) | null = null;
let resolveDone!: (result: { filePath: string; bytes: number }) => void;
let rejectDone!: (error: Error) => void;
const donePromise = new Promise<{ filePath: string; bytes: number }>((resolve, reject) => {
    resolveDone = resolve;
    rejectDone = reject;
  });
const onAbort = () => rejectDone(new Error('文件上传已取消。'));
if ((options.signal?.aborted)) throw new Error('文件上传已取消。');
return (async () => {
options.signal?.addEventListener('abort', onAbort, { once: true });
const unsubscribe = options.connection.onEvent((event) => {
if ((event.type === 'closed')) {
  rejectDone(new Error('与远端 daemon 的连接已断开。'));
  return;
}
if ((event.type === 'error')) {
  rejectDone(new Error(event.error.message));
  return;
}
{
  const msg = targetMessageType(event);
    if ((!msg || msg.payload?.requestId !== requestId)) return;
  if ((msg.type === 'file-upload-progress')) {
    const idx = Number(msg.payload.chunkIndex ?? 0);
        if ((Number.isFinite(idx) && idx > ackedChunks)) {
    ackedChunks = idx;
    }
        if ((resumedChunks === 0 && idx > 0)) {
    resumedChunks = Math.min(idx, chunkCount);
    }
    resolveProgress?.(ackedChunks);
    resolveProgress = null;
    return;
  }
  if ((msg.type === 'file-upload-complete')) {
    const remotePath = String(msg.payload.filePath || posix.join(remoteDir, fileName));
    const bytes = Number(msg.payload.bytes ?? fileSize);
    resolveDone({ filePath: remotePath, bytes });
    return;
  }
    if ((msg.type === 'file-upload-error')) {
  rejectDone(new Error(String(msg.payload.error || '远端文件写入失败。')));
  }
}
});
try {
    options.connection.sendTargetMessage({
      type: 'file-upload-start',
      payload: {
        requestId,
        targetDir: remoteDir,
        fileName,
        fileSize,
        chunkCount,
        resume,
      },
    } as unknown as TerminalMuxTargetClientMessage);

    // Give daemon-lite a brief window to report existing `.part` resumed chunks if resuming.
        if ((resume)) {
      await Promise.race([
        new Promise<void>((resolve) => {
          resolveProgress = () => resolve();
        }),
        sleepMs(120, options.signal),
      ]);
      resolveProgress = null;
    }

    const startChunk = Math.min(resumedChunks, chunkCount);
    const bytesPerMs = options.bandwidthKbps && options.bandwidthKbps > 0
      ? (options.bandwidthKbps * 1024) / 1000
      : 0;
    let windowStart = Date.now();
    let windowBytes = 0;

    const fh = await open(options.localPath, 'r');
    try {
      const buf = Buffer.allocUnsafe(WS_TRANSFER_CHUNK_BYTES);
      flowLabel2: for (let chunkIndex = startChunk; chunkIndex < chunkCount; chunkIndex += 1) {
        if ((options.signal?.aborted)) { throw new Error('文件上传已取消。'); }
        const offset = chunkIndex * WS_TRANSFER_CHUNK_BYTES;
        const toRead = Math.min(WS_TRANSFER_CHUNK_BYTES, fileSize - offset);
        const { bytesRead } = await fh.read(buf, 0, toRead, offset);
                if ((bytesRead <= 0)) {
          break flowLabel2; 
        }

        options.connection.sendTargetMessage({
          type: 'file-upload-chunk',
          payload: {
            requestId,
            chunkIndex,
            dataBase64: buf.subarray(0, bytesRead).toString('base64'),
          },
        } as unknown as TerminalMuxTargetClientMessage);

        // Simple flow-control window: wait for ack every 8 chunks.
                if (((chunkIndex + 1 - startChunk) % 8 === 0 && ackedChunks < chunkIndex + 1)) {
          await Promise.race([
            new Promise<void>((resolve) => {
              resolveProgress = () => resolve();
            }),
            donePromise,
            sleepMs(5000, options.signal),
          ]);
          resolveProgress = null;
        }

                if ((bytesPerMs > 0)) {
          windowBytes += bytesRead;
          const waitMs = Math.ceil(windowBytes / bytesPerMs - (Date.now() - windowStart));
                    if ((waitMs > 2)) {
            await sleepMs(waitMs, options.signal); 
          }
                    if ((Date.now() - windowStart > 2000)) {
          windowStart = Date.now();
          windowBytes = 0;
          }
        }
      }
    } finally {
      await fh.close();
    }

    options.connection.sendTargetMessage({
      type: 'file-upload-end',
      payload: { requestId },
    } as unknown as TerminalMuxTargetClientMessage);

    const completed = await donePromise;
    const resumedBytes = Math.min(fileSize, startChunk * WS_TRANSFER_CHUNK_BYTES);
    const result: RemoteUploadResult = {
      requestId,
      remotePath: completed.filePath,
      bytes: completed.bytes,
      resumedBytes,
      transferredBytes: Math.max(0, fileSize - resumedBytes),
      sha256,
      elapsedMs: Math.max(1, Date.now() - startedAt),
    };
    await appendTransferLog({
      op: options.logContext?.op ?? 'upload',
      status: 'completed',
      target: options.logContext?.target,
      requestId,
      localPath: options.localPath,
      remotePath: result.remotePath,
      bytes: result.bytes,
      resumedBytes: result.resumedBytes,
      transferredBytes: result.transferredBytes,
      sha256: result.sha256,
      elapsedMs: result.elapsedMs,
    }, options.logContext?.env);
    return result;
  } catch (error) {
    await appendTransferLog({
      op: options.logContext?.op ?? 'upload',
      status: 'failed',
      target: options.logContext?.target,
      requestId,
      localPath: options.localPath,
      remotePath: posix.join(remoteDir, fileName),
      bytes: fileSize,
      elapsedMs: Math.max(1, Date.now() - startedAt),
      error: error instanceof Error ? error.message : String(error),
    }, options.logContext?.env);
    throw error;
  } finally {
    options.signal?.removeEventListener('abort', onAbort);
    unsubscribe();
  }
})();
})();
}

export async function downloadRemoteFile(options: RemoteDownloadOptions): Promise<RemoteDownloadResult> {
const startedAt = Date.now();
const resume = options.resume !== false;
const partPath = `${options.localPath}.part`;
await mkdir(dirname(options.localPath), { recursive: true });
let startChunkIndex = 0;
let prefixSha256: string | undefined;
let partExists = false;
if ((resume)) {
  const existing = await stat(partPath).catch(() => null);
    if ((existing && existing.isFile())) {
    const liveExisting = existing!;
    partExists = true;
        if ((liveExisting.size >= WS_TRANSFER_CHUNK_BYTES)) {
      startChunkIndex = Math.floor(liveExisting.size / WS_TRANSFER_CHUNK_BYTES);
      prefixSha256 = await computePrefixSha256(
        partPath,
        startChunkIndex * WS_TRANSFER_CHUNK_BYTES,
      );
    }
  }
} else {
  await rm(partPath, { force: true });
}
const requestId = `zterm-dl-${randomUUID().slice(0, 12)}`;
const fileName = basename(options.localPath);
let transferredBytes = 0;
let totalBytes = 0;
let resolveDone!: () => void;
let rejectDone!: (error: Error) => void;
const donePromise = new Promise<void>((resolve, reject) => {
    resolveDone = resolve;
    rejectDone = reject;
  });
const onAbort = () => rejectDone(new Error('文件下载已取消。'));
if ((options.signal?.aborted)) throw new Error('文件下载已取消。');
return (async () => {
options.signal?.addEventListener('abort', onAbort, { once: true });
const fh = await open(partPath, partExists ? 'r+' : 'w+');
let writeChain = Promise.resolve();
const unsubscribe = options.connection.onEvent((event) => {
if ((event.type === 'closed')) {
  rejectDone(new Error('与远端 daemon 的连接已断开。'));
  return;
}
if ((event.type === 'error')) {
  rejectDone(new Error(event.error.message));
  return;
}
{
  const msg = targetMessageType(event);
    if ((!msg || msg.payload?.requestId !== requestId)) return;
  if ((msg.type === 'file-download-chunk')) {
    const chunkIndex = Number(msg.payload.chunkIndex ?? 0);
    const dataB64 = String(msg.payload.dataBase64 || '');
    const bytes = Buffer.from(dataB64, 'base64');
    transferredBytes += bytes.length;
    writeChain = writeChain.then(async () => {
      await fh.write(bytes, 0, bytes.length, chunkIndex * WS_TRANSFER_CHUNK_BYTES);
    });
    return;
  }
  if ((msg.type === 'file-download-complete')) {
    totalBytes = Number(msg.payload.totalBytes ?? 0);
    writeChain.then(() => resolveDone(), rejectDone);
    return;
  }
    if ((msg.type === 'file-download-error')) {
  rejectDone(new Error(String(msg.payload.error || '远端文件读取失败。')));
  }
}
});
try {
    options.connection.sendTargetMessage({
      type: 'file-download-request',
      payload: {
        requestId,
        remotePath: options.remotePath,
        fileName,
        startChunkIndex,
        ...(prefixSha256 ? { prefixSha256 } : {}),
      },
    } as unknown as TerminalMuxTargetClientMessage);

    await donePromise;
    await fh.truncate(totalBytes);
    await fh.close();
    await rename(partPath, options.localPath);
    const sha256 = await sha256File(options.localPath);
    const resumedBytes = Math.min(totalBytes, startChunkIndex * WS_TRANSFER_CHUNK_BYTES);
    const result: RemoteDownloadResult = {
      requestId,
      localPath: options.localPath,
      bytes: totalBytes,
      resumedBytes,
      transferredBytes,
      sha256,
      elapsedMs: Math.max(1, Date.now() - startedAt),
    };
    await appendTransferLog({
      op: options.logContext?.op ?? 'download',
      status: 'completed',
      target: options.logContext?.target,
      requestId,
      localPath: options.localPath,
      remotePath: options.remotePath,
      bytes: result.bytes,
      resumedBytes: result.resumedBytes,
      transferredBytes: result.transferredBytes,
      sha256: result.sha256,
      elapsedMs: result.elapsedMs,
    }, options.logContext?.env);
    return result;
  } catch (error) {
    await fh.close().catch(() => {});
    await appendTransferLog({
      op: options.logContext?.op ?? 'download',
      status: 'failed',
      target: options.logContext?.target,
      requestId,
      localPath: options.localPath,
      remotePath: options.remotePath,
      elapsedMs: Math.max(1, Date.now() - startedAt),
      error: error instanceof Error ? error.message : String(error),
    }, options.logContext?.env);
    throw error;
  } finally {
    options.signal?.removeEventListener('abort', onAbort);
    unsubscribe();
  }
})();
}
