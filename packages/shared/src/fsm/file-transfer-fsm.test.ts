import { describe, expect, it } from 'vitest';
import {
  applyFileTransferEvent,
  createInitialFileTransferMemory,
  enabledFileTransferOperations,
} from './file-transfer-fsm';

describe('file-transfer-fsm', () => {
  const ctx = { nowMs: 1 };
  const start = (direction: 'download' | 'upload', totalBytes: number) =>
    applyFileTransferEvent(createInitialFileTransferMemory('test', direction), { type: 'START', totalBytes }, ctx).memory;

  it('requires all download bytes before saving and a successful save before completion', () => {
    const started = start('download', 4);
    for (const bytesTransferred of [0, 3, 5]) {
      const partial = applyFileTransferEvent(started, { type: 'CHUNK_PROGRESS', bytesTransferred }, ctx).memory;
      for (const type of ['BEGIN_SAVE', 'COMPLETE'] as const) {
        const result = applyFileTransferEvent(partial, { type }, ctx);
        expect(result.memory).toBe(partial);
        expect(result.refusedReason).toBeTruthy();
      }
    }
    const full = applyFileTransferEvent(started, { type: 'CHUNK_PROGRESS', bytesTransferred: 4 }, ctx).memory;
    expect(applyFileTransferEvent(full, { type: 'COMPLETE' }, ctx).memory).toBe(full);
    const saving = applyFileTransferEvent(full, { type: 'BEGIN_SAVE' }, ctx).memory;
    const failed = applyFileTransferEvent(saving, { type: 'FAIL', message: 'disk full' }, ctx).memory;
    expect(failed.state).toBe('ERROR');
    expect(applyFileTransferEvent(failed, { type: 'COMPLETE' }, ctx).memory).toBe(failed);
  });

  it('accepts upload confirmation without a local save and preserves empty transfers', () => {
    const upload = start('upload', 4);
    expect(applyFileTransferEvent(upload, { type: 'BEGIN_SAVE' }, ctx).memory).toBe(upload);
    expect(applyFileTransferEvent(upload, { type: 'COMPLETE' }, ctx).memory).toBe(upload);
    const acked = applyFileTransferEvent(upload, { type: 'CHUNK_PROGRESS', bytesTransferred: 4 }, ctx).memory;
    expect(applyFileTransferEvent(acked, { type: 'COMPLETE' }, ctx).memory.state).toBe('DONE');
    const saving = applyFileTransferEvent(start('download', 0), { type: 'BEGIN_SAVE' }, ctx).memory;
    for (const ready of [saving, start('upload', 0)]) {
      const done = applyFileTransferEvent(ready, { type: 'COMPLETE' }, ctx).memory;
      expect(done.state).toBe('DONE');
      expect(applyFileTransferEvent(done, { type: 'COMPLETE' }, ctx).memory).toBe(done);
    }
  });

  it('separates PAUSED resume from ERROR retry and locks DONE/CANCELLED as terminal', () => {
    let mem = createInitialFileTransferMemory('tx-1', 'download', 100);
    mem = applyFileTransferEvent(mem, { type: 'START', totalBytes: 1024 }, { nowMs: 200 }).memory;
    mem = applyFileTransferEvent(mem, { type: 'PAUSE' }, { nowMs: 300 }).memory;
    expect(mem.state).toBe('PAUSED');
    expect(enabledFileTransferOperations(mem).find((o) => o.op === 'resume')?.enabled).toBe(true);
    expect(enabledFileTransferOperations(mem).find((o) => o.op === 'retry')?.enabled).toBe(false);

    mem = applyFileTransferEvent(mem, { type: 'RESUME' }, { nowMs: 400 }).memory;
    mem = applyFileTransferEvent(mem, { type: 'FAIL', message: 'timeout' }, { nowMs: 500 }).memory;
    expect(mem.state).toBe('ERROR');
    expect(enabledFileTransferOperations(mem).find((o) => o.op === 'resume')?.enabled).toBe(false);
    expect(enabledFileTransferOperations(mem).find((o) => o.op === 'retry')?.enabled).toBe(true);

    mem = applyFileTransferEvent(mem, { type: 'RETRY' }, { nowMs: 600 }).memory;
    mem = applyFileTransferEvent(mem, { type: 'CHUNK_PROGRESS', bytesTransferred: 1024 }, { nowMs: 650 }).memory;
    mem = applyFileTransferEvent(mem, { type: 'BEGIN_SAVE' }, { nowMs: 700 }).memory;
    expect(enabledFileTransferOperations(mem).find((o) => o.op === 'pause')?.enabled).toBe(false);

    const done = applyFileTransferEvent(mem, { type: 'COMPLETE' }, { nowMs: 800 });
    expect(done.memory.state).toBe('DONE');
    expect(done.plan?.shouldFinalizeHandle).toBe(true);

    // Terminal state refuses cancel with zero mutation
    const refused = applyFileTransferEvent(done.memory, { type: 'CANCEL' }, { nowMs: 900 });
    expect(refused.refusedReason).toBeTruthy();
    expect(refused.memory).toBe(done.memory);
  });
});
