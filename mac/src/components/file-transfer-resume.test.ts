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
  it.each([0, 16383, 16384, 16385, 37345])('preserves %i bytes at daemon wire offsets', size => {
    const raw = Buffer.from(Array.from({ length: size }, (_, i) => i % 251 + 1));
    const chunks = sliceBase64UploadChunks(raw.toString('base64'));
    expect(chunks.length).toBe(Math.max(1, Math.ceil(size / 16384)));
    if (size >= 16384) expect(chunks[0]!.length).toBe(RESUMABLE_UPLOAD_BASE64_CHUNK_CHARS);
    const restored = Buffer.alloc(size);
    chunks.forEach((chunk, i) => Buffer.from(chunk, 'base64').copy(restored, i * 16384));
    expect(restored.equals(raw)).toBe(true);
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
