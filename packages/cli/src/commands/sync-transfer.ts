// @policy-pep: CLI command orchestration/IO only; decisions come from shared chips/tables.
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, mkdtemp, open, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, posix } from 'node:path';
import {
  downloadRemoteFile,
  uploadRemoteFile,
  type TransferConnection,
} from '../remote-transfer.js';

export interface ZtermSyncTarget {
  target: string;
  remotePath: string;
}

export type ZtermTransferResolver = (
  ztermUri: string,
) => Promise<{ connection: TransferConnection; remotePath: string }>;

export function isZtermUri(value: string): boolean {
  return /^zterm:\/\//i.test(value.trim());
}

export function parseZtermUri(value: string): ZtermSyncTarget | null {
  const trimmed = value.trim();
  if (!isZtermUri(trimmed)) return null;
  const rest = trimmed.slice('zterm://'.length);
  const slashIdx = rest.indexOf('/');
  if (slashIdx <= 0) {
    return { target: rest, remotePath: '~/Downloads/zterm' };
  }
  const target = rest.slice(0, slashIdx).trim();
  const rawPath = rest.slice(slashIdx + 1).trim();
  if (!target) return null;
  const remotePath = rawPath.startsWith('~') || rawPath.startsWith('/')
    ? rawPath
    : `/${rawPath}`;
  return { target, remotePath };
}

export interface ResumableDownloadOptions {
  source: string;
  partPath: string;
  expectedSize?: number;
  expectedSha256?: string;
  chunkBytes?: number;
  bandwidthKbps?: number;
  maxRetries?: number;
  authHeader?: string;
  fetchImpl?: typeof fetch;
  ztermResolver?: ZtermTransferResolver;
  signal?: AbortSignal;
}

export interface ResumableDownloadResult {
  totalBytes: number;
  resumedBytes: number;
  transferredBytes: number;
  sha256: string;
  elapsedMs: number;
  throughputKBps: number;
}

export function isHttpUrl(value: string): boolean {
  return /^https?:\/\//i.test(value.trim());
}

export function buildBasicAuthHeader(rawAuth?: string | null): string | undefined {
  const trimmed = (rawAuth ?? '').trim();
  if (!trimmed) return undefined;
  if (/^(Basic|Bearer)\s+/i.test(trimmed)) return trimmed;
  return `Basic ${Buffer.from(trimmed, 'utf8').toString('base64')}`;
}

export async function sha256File(filePath: string): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const hash = createHash('sha256');
    const stream = createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

class BandwidthLimiter {
  private readonly bytesPerMs: number;
  private windowStartMs = Date.now();
  private bytesInWindow = 0;

  constructor(bandwidthKbps?: number) {
    if (bandwidthKbps && Number.isFinite(bandwidthKbps) && bandwidthKbps > 0) {
      this.bytesPerMs = (bandwidthKbps * 1024) / 1000;
    } else {
      this.bytesPerMs = 0;
    }
  }

  async consume(bytes: number, signal?: AbortSignal): Promise<void> {
    if (this.bytesPerMs <= 0 || bytes <= 0) return;
    this.bytesInWindow += bytes;
    const expectedElapsedMs = this.bytesInWindow / this.bytesPerMs;
    const actualElapsedMs = Date.now() - this.windowStartMs;
    const waitMs = Math.ceil(expectedElapsedMs - actualElapsedMs);
    if (waitMs > 2) {
      await sleepWithSignal(waitMs, signal);
    }
    if (Date.now() - this.windowStartMs > 2000) {
      this.windowStartMs = Date.now();
      this.bytesInWindow = 0;
    }
  }
}

async function sleepWithSignal(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    throw new Error('AbortError');
  }
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      const err = new Error('Operation aborted');
      err.name = 'AbortError';
      reject(err);
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Chunked resumable downloader supporting BOTH HTTP/WebDAV (`Range` requests)
 * and mounted/local filesystems, with token-bucket bandwidth pacing, per-chunk
 * exponential retry, persistent `.part` resume, and final SHA-256 verification.
 */
export async function downloadFileResumable(
  options: ResumableDownloadOptions,
): Promise<ResumableDownloadResult> {
  if (isZtermUri(options.source)) {
    if (!options.ztermResolver) {
      throw new Error(`缺少 ZTerm 设备传输上下文，无法拉取：${options.source}`);
    }
    const { connection, remotePath } = await options.ztermResolver(options.source);
    const dl = await downloadRemoteFile({
      connection,
      remotePath,
      localPath: options.partPath,
      resume: true,
      bandwidthKbps: options.bandwidthKbps,
      signal: options.signal,
    });
    if (options.expectedSha256 && dl.sha256 !== options.expectedSha256) {
      throw new Error(
        `SHA-256 mismatch for ${options.source}: expected ${options.expectedSha256}, got ${dl.sha256}`,
      );
    }
    const throughputKBps = Math.round(((dl.transferredBytes / 1024) / (dl.elapsedMs / 1000)) * 10) / 10;
    return {
      totalBytes: dl.bytes,
      resumedBytes: dl.resumedBytes,
      transferredBytes: dl.transferredBytes,
      sha256: dl.sha256,
      elapsedMs: dl.elapsedMs,
      throughputKBps,
    };
  }

  const startedAt = Date.now();
  const chunkBytes = Math.max(16 * 1024, Math.min(8 * 1024 * 1024, options.chunkBytes ?? 1024 * 1024));
  const maxRetries = Math.max(1, options.maxRetries ?? 5);
  const limiter = new BandwidthLimiter(options.bandwidthKbps);

  await mkdir(dirname(options.partPath), { recursive: true });

  let existingSize = 0;
  try {
    const st = await stat(options.partPath);
    if (st.isFile()) existingSize = st.size;
  } catch {
    existingSize = 0;
  }

  let totalBytes = options.expectedSize ?? 0;
  let resumedBytes = 0;
  let transferredBytes = 0;

  if (isHttpUrl(options.source)) {
    const fetchFn = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
    const baseHeaders: Record<string, string> = {};
    if (options.authHeader) {
      baseHeaders.Authorization = options.authHeader;
    }

    if (totalBytes <= 0) {
      const headResp = await fetchFn(options.source, {
        method: 'HEAD',
        headers: baseHeaders,
        signal: options.signal,
      });
      if (headResp.ok) {
        const len = Number(headResp.headers.get('content-length') || '0');
        if (Number.isFinite(len) && len > 0) totalBytes = len;
      }
    }

    if (totalBytes > 0 && existingSize > totalBytes) {
      await rm(options.partPath, { force: true });
      existingSize = 0;
    }

    let offset = existingSize;
    resumedBytes = offset;

    if (totalBytes > 0 && offset < totalBytes) {
      const fh = await open(options.partPath, offset > 0 ? 'r+' : 'w');
      try {
        while (offset < totalBytes) {
          const end = Math.min(totalBytes - 1, offset + chunkBytes - 1);
          let chunkBuf: Buffer | null = null;
          let fullPayload = false;
          let lastError: unknown = null;

          for (let attempt = 1; attempt <= maxRetries; attempt += 1) {
            try {
              const resp = await fetchFn(options.source, {
                method: 'GET',
                headers: {
                  ...baseHeaders,
                  Range: `bytes=${offset}-${end}`,
                },
                signal: options.signal,
              });
              if (resp.status === 206) {
                chunkBuf = Buffer.from(await resp.arrayBuffer());
                break;
              }
              if (resp.status === 200) {
                // Server ignored Range header; write entire body cleanly from 0
                chunkBuf = Buffer.from(await resp.arrayBuffer());
                fullPayload = true;
                break;
              }
              throw new Error(`HTTP ${resp.status} while fetching bytes ${offset}-${end}`);
            } catch (err) {
              lastError = err;
              if (options.signal?.aborted) throw err;
              if (attempt < maxRetries) {
                await sleepWithSignal(Math.min(4000, 250 * 2 ** (attempt - 1)), options.signal);
              }
            }
          }

          if (!chunkBuf) {
            throw lastError instanceof Error
              ? lastError
              : new Error(`下载分片失败 (${offset}-${end})`);
          }

          if (fullPayload) {
            await fh.truncate(0);
            await fh.write(chunkBuf, 0, chunkBuf.length, 0);
            resumedBytes = 0;
            transferredBytes = chunkBuf.length;
            offset = chunkBuf.length;
            totalBytes = chunkBuf.length;
            await limiter.consume(chunkBuf.length, options.signal);
            break;
          }

          await fh.write(chunkBuf, 0, chunkBuf.length, offset);
          offset += chunkBuf.length;
          transferredBytes += chunkBuf.length;
          await limiter.consume(chunkBuf.length, options.signal);
        }
      } finally {
        await fh.close();
      }
    } else if (totalBytes === 0) {
      const resp = await fetchFn(options.source, {
        method: 'GET',
        headers: baseHeaders,
        signal: options.signal,
      });
      if (!resp.ok) {
        throw new Error(`HTTP ${resp.status} downloading ${options.source}`);
      }
      const buf = Buffer.from(await resp.arrayBuffer());
      await writeFile(options.partPath, buf);
      resumedBytes = 0;
      transferredBytes = buf.length;
      totalBytes = buf.length;
      await limiter.consume(buf.length, options.signal);
    }
  } else {
    // Mounted / local filesystem chunked resumable copy
    const srcStat = await stat(options.source);
    totalBytes = srcStat.size;
    if (existingSize > totalBytes) {
      await rm(options.partPath, { force: true });
      existingSize = 0;
    }
    let offset = existingSize;
    resumedBytes = offset;
    if (offset < totalBytes) {
      const srcFh = await open(options.source, 'r');
      const dstFh = await open(options.partPath, offset > 0 ? 'r+' : 'w');
      const buf = Buffer.allocUnsafe(chunkBytes);
      try {
        while (offset < totalBytes) {
          const toRead = Math.min(chunkBytes, totalBytes - offset);
          const { bytesRead } = await srcFh.read(buf, 0, toRead, offset);
          if (bytesRead <= 0) break;
          await dstFh.write(buf, 0, bytesRead, offset);
          offset += bytesRead;
          transferredBytes += bytesRead;
          await limiter.consume(bytesRead, options.signal);
        }
      } finally {
        await srcFh.close();
        await dstFh.close();
      }
    }
  }

  const sha256 = await sha256File(options.partPath);
  if (options.expectedSha256 && sha256 !== options.expectedSha256) {
    // Corrupted partial file: remove so next retry starts cleanly
    await rm(options.partPath, { force: true });
    throw new Error(
      `校验和不匹配（期望 ${options.expectedSha256.slice(0, 12)}，实际 ${sha256.slice(0, 12)}），已清理损坏分片，请重试`,
    );
  }

  const elapsedMs = Math.max(1, Date.now() - startedAt);
  const throughputKBps = Math.round(((transferredBytes / 1024) / (elapsedMs / 1000)) * 10) / 10;
  return {
    totalBytes,
    resumedBytes,
    transferredBytes,
    sha256,
    elapsedMs,
    throughputKBps,
  };
}

export async function readRemoteText(
  source: string,
  options: {
    authHeader?: string;
    fetchImpl?: typeof fetch;
    ztermResolver?: ZtermTransferResolver;
    signal?: AbortSignal;
  } = {},
): Promise<string | null> {
  if (isZtermUri(source)) {
    if (!options.ztermResolver) {
      throw new Error(`缺少 ZTerm 设备传输上下文，无法读取：${source}`);
    }
    const { connection, remotePath } = await options.ztermResolver(source);
    const tmpDir = await mkdtemp(join(tmpdir(), 'zterm-sync-read-'));
    try {
      const localPath = join(tmpDir, basename(remotePath) || 'manifest.json');
      await downloadRemoteFile({
        connection,
        remotePath,
        localPath,
        resume: false,
        signal: options.signal,
      });
      return await readFile(localPath, 'utf8');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/no such file|not found|ENOENT/i.test(msg)) return null;
      throw err;
    } finally {
      await rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    }
  }
  if (isHttpUrl(source)) {
    const fetchFn = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
    const headers: Record<string, string> = {};
    if (options.authHeader) headers.Authorization = options.authHeader;
    const resp = await fetchFn(source, { method: 'GET', headers, signal: options.signal });
    if (resp.status === 404) return null;
    if (!resp.ok) throw new Error(`HTTP ${resp.status} reading ${source}`);
    return resp.text();
  }
  try {
    return await readFile(source, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') return null;
    throw err;
  }
}

async function ensureWebDavDirs(
  fileUrl: string,
  authHeader: string | undefined,
  fetchFn: typeof fetch,
  signal?: AbortSignal,
): Promise<void> {
  const parsed = new URL(fileUrl);
  const segments = parsed.pathname.split('/').filter(Boolean);
  segments.pop(); // remove filename
  let prefix = '';
  for (const seg of segments) {
    prefix += `/${seg}`;
    const dirUrl = `${parsed.origin}${prefix}/`;
    try {
      await fetchFn(dirUrl, {
        method: 'MKCOL',
        headers: authHeader ? { Authorization: authHeader } : undefined,
        signal,
      });
    } catch {
      // ignore if already exists or server doesn't require MKCOL
    }
  }
}

export async function writeTargetFileAtomic(options: {
  localSourcePath?: string;
  textContent?: string;
  target: string;
  authHeader?: string;
  fetchImpl?: typeof fetch;
  ztermResolver?: ZtermTransferResolver;
  signal?: AbortSignal;
}): Promise<void> {
  if (isZtermUri(options.target)) {
    if (!options.ztermResolver) {
      throw new Error(`缺少 ZTerm 设备传输上下文，无法写入：${options.target}`);
    }
    const { connection, remotePath } = await options.ztermResolver(options.target);
    const remoteDir = posix.dirname(remotePath);
    const fileName = posix.basename(remotePath);
    if (options.localSourcePath) {
      await uploadRemoteFile({
        connection,
        localPath: options.localSourcePath,
        remoteDir,
        fileName,
        resume: true,
        signal: options.signal,
      });
      return;
    }
    const tmpDir = await mkdtemp(join(tmpdir(), 'zterm-sync-write-'));
    try {
      const tmpLocal = join(tmpDir, fileName || 'payload.json');
      await writeFile(tmpLocal, options.textContent ?? '', 'utf8');
      await uploadRemoteFile({
        connection,
        localPath: tmpLocal,
        remoteDir,
        fileName,
        resume: false,
        signal: options.signal,
      });
      return;
    } finally {
      await rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    }
  }
  if (isHttpUrl(options.target)) {
    const fetchFn = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
    await ensureWebDavDirs(options.target, options.authHeader, fetchFn, options.signal);
    const body = options.localSourcePath
      ? await readFile(options.localSourcePath)
      : Buffer.from(options.textContent ?? '', 'utf8');
    const headers: Record<string, string> = {
      'Content-Type': options.localSourcePath ? 'application/gzip' : 'application/json',
    };
    if (options.authHeader) headers.Authorization = options.authHeader;
    const resp = await fetchFn(options.target, {
      method: 'PUT',
      headers,
      body,
      signal: options.signal,
    });
    if (!resp.ok) {
      throw new Error(`HTTP ${resp.status} uploading to ${options.target}`);
    }
    return;
  }

  await mkdir(dirname(options.target), { recursive: true });
  const tmpTarget = `${options.target}.tmp-${process.pid}-${Date.now()}`;
  try {
    if (options.localSourcePath) {
      const data = await readFile(options.localSourcePath);
      await writeFile(tmpTarget, data);
    } else {
      await writeFile(tmpTarget, options.textContent ?? '', 'utf8');
    }
    await rename(tmpTarget, options.target);
  } catch (err) {
    await rm(tmpTarget, { force: true }).catch(() => {});
    throw err;
  }
}

export async function deleteTargetFile(options: {
  target: string;
  authHeader?: string;
  fetchImpl?: typeof fetch;
  ztermResolver?: ZtermTransferResolver;
  signal?: AbortSignal;
}): Promise<void> {
  if (isHttpUrl(options.target)) {
    const fetchFn = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
    await fetchFn(options.target, {
      method: 'DELETE',
      headers: options.authHeader ? { Authorization: options.authHeader } : undefined,
      signal: options.signal,
    }).catch(() => {});
    return;
  }
  await rm(options.target, { force: true }).catch(() => {});
}
