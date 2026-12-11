import { describe, expect, it } from 'vitest';
import {
  computeTransferPercent,
  countContiguousChunks,
  formatTransferBytes,
  reassembleDownloadBase64,
  RESUMABLE_UPLOAD_BASE64_CHUNK_CHARS,
  resolveParentDirectoryPath,
  sliceBase64UploadChunks,
  truncateTransferName,
} from '@zterm/shared';

describe('file-transfer-resume', () => {
  it('slices upload base64 into exact 3-byte aligned chunks without corruption', () => {
    const raw = 'A'.repeat(25_000) + 'B'.repeat(12_345);
    const b64 = Buffer.from(raw, 'utf8').toString('base64');
    const chunks = sliceBase64UploadChunks(b64);
    expect(chunks.length).toBeGreaterThan(2);
    expect(chunks[0]!.length).toBe(RESUMABLE_UPLOAD_BASE64_CHUNK_CHARS);
    expect(Buffer.from(chunks.join(''), 'base64').toString('utf8')).toBe(raw);
  });

  it('tracks contiguous received chunks for download resume and reassembles cleanly', () => {
    const map = new Map<number, string>();
    map.set(0, Buffer.from('hello ', 'utf8').toString('base64'));
    map.set(1, Buffer.from('world!', 'utf8').toString('base64'));
    expect(countContiguousChunks(map)).toBe(2);

    const combinedB64 = reassembleDownloadBase64(map, 2);
    expect(Buffer.from(combinedB64, 'base64').toString('utf8')).toBe('hello world!');
  });

  it('computes transfer progress and parent directory paths', () => {
    expect(computeTransferPercent({ completedChunks: 3, totalChunks: 4, status: 'transferring' })).toBe(75);
    expect(computeTransferPercent({ completedChunks: 4, totalChunks: 4, status: 'done' })).toBe(100);
    expect(resolveParentDirectoryPath('/Users/fanzhang/Downloads')).toBe('/Users/fanzhang');
    expect(resolveParentDirectoryPath('/Users')).toBe('/');
    expect(resolveParentDirectoryPath('/')).toBeNull();
  });
});
