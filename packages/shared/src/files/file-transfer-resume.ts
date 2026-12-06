/**
 * Pure resumable chunked file-transfer operator for Mac FileTransferSheet.
 *
 * Uses exact 3-byte aligned raw chunk sizes (16383 bytes = 21844 base64 chars)
 * so every base64 slice decodes cleanly with zero mid-stream padding corruption.
 */

export const RESUMABLE_UPLOAD_RAW_CHUNK_BYTES = 16_383;
export const RESUMABLE_UPLOAD_BASE64_CHUNK_CHARS = (RESUMABLE_UPLOAD_RAW_CHUNK_BYTES / 3) * 4; // 21844

export type ResumableTransferStatus = 'transferring' | 'paused' | 'error' | 'done';

export interface ResumableTransferItem {
  id: string;
  fileName: string;
  direction: 'upload' | 'download';
  remotePath: string;
  localDir: string;
  totalBytes: number;
  totalChunks: number;
  completedChunks: number;
  status: ResumableTransferStatus;
  error?: string;
}

export function sliceBase64UploadChunks(base64: string): string[] {
  if (!base64) return [''];
  const chunks: string[] = [];
  for (let offset = 0; offset < base64.length; offset += RESUMABLE_UPLOAD_BASE64_CHUNK_CHARS) {
    chunks.push(base64.slice(offset, offset + RESUMABLE_UPLOAD_BASE64_CHUNK_CHARS));
  }
  return chunks;
}

export function countContiguousChunks(chunks: ReadonlyMap<number, string>): number {
  let index = 0;
  while (chunks.has(index)) {
    index += 1;
  }
  return index;
}

export function reassembleDownloadBase64(chunks: ReadonlyMap<number, string>, expectedCount?: number): string {
  const count = expectedCount ?? chunks.size;
  const parts: string[] = [];
  for (let i = 0; i < count; i += 1) {
    const part = chunks.get(i);
    if (part === undefined) {
      throw new Error(`Missing download chunk ${i}`);
    }
    parts.push(part);
  }
  // Decode each base64 chunk independently into raw bytes, then re-encode once
  // so intermediate '=' padding from individual chunks never corrupts the file.
  const byteArrays: Uint8Array[] = [];
  let totalLen = 0;
  for (const part of parts) {
    const bin = globalThis.atob(part);
    const arr = new Uint8Array(bin.length);
    for (let j = 0; j < bin.length; j += 1) {
      arr[j] = bin.charCodeAt(j);
    }
    byteArrays.push(arr);
    totalLen += arr.length;
  }
  const merged = new Uint8Array(totalLen);
  let cursor = 0;
  for (const arr of byteArrays) {
    merged.set(arr, cursor);
    cursor += arr.length;
  }
  let binary = '';
  const step = 0x8000;
  for (let i = 0; i < merged.length; i += step) {
    binary += String.fromCharCode(...merged.subarray(i, Math.min(i + step, merged.length)));
  }
  return globalThis.btoa(binary);
}

export function computeTransferPercent(item: Pick<ResumableTransferItem, 'completedChunks' | 'totalChunks' | 'status'>): number {
  if (item.status === 'done') return 100;
  if (item.totalChunks <= 0) return 0;
  return Math.min(99, Math.round((item.completedChunks / item.totalChunks) * 100));
}

export function resolveParentDirectoryPath(dirPath: string): string | null {
  const trimmed = dirPath.replace(/\/+$/, '');
  if (!trimmed || trimmed === '/') return null;
  const idx = trimmed.lastIndexOf('/');
  return idx <= 0 ? '/' : trimmed.slice(0, idx);
}
