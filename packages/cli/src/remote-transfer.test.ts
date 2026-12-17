import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { SessionConnectionEvent } from './connection.js';
import {
  downloadRemoteFile,
  uploadRemoteFile,
  WS_TRANSFER_CHUNK_BYTES,
  type TransferConnection,
} from './remote-transfer.js';
import { resolveUploadDestination } from './commands/cp.js';

describe('remote-transfer WS chunked resumable adapter', () => {
  const dirs: string[] = [];

  function tempDir() {
    const dir = mkdtempSync(join(tmpdir(), 'zterm-rt-'));
    dirs.push(dir);
    return dir;
  }

  afterEach(() => {
    while (dirs.length > 0) {
      rmSync(dirs.pop()!, { recursive: true, force: true });
    }
  });

  it('resumes upload from daemon file-upload-progress and only sends remaining chunks', async () => {
    const dir = tempDir();
    const filePath = join(dir, 'sample.bin');
    const payload = Buffer.alloc(WS_TRANSFER_CHUNK_BYTES * 2 + 123, 0x41);
    payload[WS_TRANSFER_CHUNK_BYTES + 10] = 0x5a;
    writeFileSync(filePath, payload);

    const listeners = new Set<(event: SessionConnectionEvent) => void>();
    const sentChunks: number[] = [];

    const connection: TransferConnection = {
      onEvent(listener) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      sendTargetMessage(msg) {
        const m = msg as unknown as { type: string; payload: Record<string, unknown> };
        const emit = (type: string, p: Record<string, unknown>) => {
          for (const l of listeners) {
            l({ type: 'target-message', message: { type, payload: p } as never });
          }
        };
        if (m.type === 'file-upload-start') {
          queueMicrotask(() => emit('file-upload-progress', {
            requestId: m.payload.requestId,
            chunkIndex: 1,
            totalChunks: 3,
          }));
        } else if (m.type === 'file-upload-chunk') {
          sentChunks.push(Number(m.payload.chunkIndex));
        } else if (m.type === 'file-upload-end') {
          queueMicrotask(() => emit('file-upload-complete', {
            requestId: m.payload.requestId,
            filePath: '/home/user/Downloads/zterm/sample.bin',
            bytes: payload.length,
          }));
        }
      },
    };

    const res = await uploadRemoteFile({
      connection,
      localPath: filePath,
      remoteDir: '~/Downloads/zterm',
      logContext: { op: 'cp-upload', target: 'claw', env: { ZTERM_HOME: dir } },
    });

    expect(sentChunks).toEqual([1, 2]);
    expect(res.resumedBytes).toBe(WS_TRANSFER_CHUNK_BYTES);
    expect(res.transferredBytes).toBe(payload.length - WS_TRANSFER_CHUNK_BYTES);
    expect(res.bytes).toBe(payload.length);
    expect(res.sha256).toBe(createHash('sha256').update(payload).digest('hex'));

    const logLines = readFileSync(join(dir, 'logs', 'transfer.jsonl'), 'utf8').trim().split('\n');
    expect(logLines).toHaveLength(1);
    expect(JSON.parse(logLines[0]!)).toMatchObject({
      op: 'cp-upload',
      status: 'completed',
      target: 'claw',
      resumedBytes: WS_TRANSFER_CHUNK_BYTES,
      bytes: payload.length,
      sha256: res.sha256,
    });
  });

  it('resumes download from .part with prefixSha256 and produces exact file', async () => {
    const dir = tempDir();
    const localPath = join(dir, 'downloaded.bin');
    const partPath = `${localPath}.part`;
    const payload = Buffer.alloc(WS_TRANSFER_CHUNK_BYTES * 2 + 77, 0x33);
    payload[0] = 0x11;
    payload[WS_TRANSFER_CHUNK_BYTES + 5] = 0x77;
    writeFileSync(partPath, payload.subarray(0, WS_TRANSFER_CHUNK_BYTES + 19));

    const listeners = new Set<(event: SessionConnectionEvent) => void>();
    let observedStartChunk = -1;
    let observedPrefixSha = '';

    const connection: TransferConnection = {
      onEvent(listener) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      sendTargetMessage(msg) {
        const m = msg as unknown as { type: string; payload: Record<string, unknown> };
        const emit = (type: string, p: Record<string, unknown>) => {
          for (const l of listeners) {
            l({ type: 'target-message', message: { type, payload: p } as never });
          }
        };
        if (m.type === 'file-download-request') {
          observedStartChunk = Number(m.payload.startChunkIndex);
          observedPrefixSha = String(m.payload.prefixSha256 || '');
          queueMicrotask(() => {
            emit('file-download-chunk', {
              requestId: m.payload.requestId,
              chunkIndex: 1,
              totalChunks: 3,
              fileName: 'downloaded.bin',
              dataBase64: payload.subarray(WS_TRANSFER_CHUNK_BYTES, WS_TRANSFER_CHUNK_BYTES * 2).toString('base64'),
            });
            emit('file-download-chunk', {
              requestId: m.payload.requestId,
              chunkIndex: 2,
              totalChunks: 3,
              fileName: 'downloaded.bin',
              dataBase64: payload.subarray(WS_TRANSFER_CHUNK_BYTES * 2).toString('base64'),
            });
            emit('file-download-complete', {
              requestId: m.payload.requestId,
              fileName: 'downloaded.bin',
              totalBytes: payload.length,
            });
          });
        }
      },
    };

    const res = await downloadRemoteFile({
      connection,
      remotePath: '~/Downloads/zterm/downloaded.bin',
      localPath,
    });

    expect(observedStartChunk).toBe(1);
    expect(observedPrefixSha).toBe(
      createHash('sha256').update(payload.subarray(0, WS_TRANSFER_CHUNK_BYTES)).digest('hex'),
    );
    expect(res.resumedBytes).toBe(WS_TRANSFER_CHUNK_BYTES);
    expect(readFileSync(localPath)).toEqual(payload);
    expect(res.sha256).toBe(createHash('sha256').update(payload).digest('hex'));
  });

  it('disambiguates remote directory vs full file path in zterm cp upload destination', async () => {
    const listeners = new Set<(event: SessionConnectionEvent) => void>();
    const connection: TransferConnection = {
      onEvent(listener) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      sendTargetMessage(msg) {
        const m = msg as unknown as { type: string; payload: Record<string, unknown> };
        if (m.type === 'file-list-request') {
          const isExistingDir = m.payload.path === '/existing/dir';
          queueMicrotask(() => {
            for (const l of listeners) {
              l({
                type: 'target-message',
                message: {
                  type: isExistingDir ? 'file-list-response' : 'file-list-error',
                  payload: { requestId: m.payload.requestId },
                } as never,
              });
            }
          });
        }
      },
    };

    expect(
      await resolveUploadDestination(connection, '/tmp/report.md', '/existing/dir'),
    ).toEqual({ remoteDir: '/existing/dir', fileName: 'report.md' });

    expect(
      await resolveUploadDestination(connection, '/tmp/report.md', '/existing/dir/report.md'),
    ).toEqual({ remoteDir: '/existing/dir', fileName: 'report.md' });

    expect(
      await resolveUploadDestination(connection, '/tmp/report.md', '/existing/dir/renamed.md'),
    ).toEqual({ remoteDir: '/existing/dir', fileName: 'renamed.md' });

    expect(
      await resolveUploadDestination(connection, '/tmp/report.md', '/new/dir/'),
    ).toEqual({ remoteDir: '/new/dir/', fileName: 'report.md' });
  });
});
