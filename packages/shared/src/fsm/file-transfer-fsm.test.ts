import { describe, expect, it } from 'vitest';
import {
  FILE_TRANSFER_TRANSITION_TABLE,
  applyFileTransferEvent,
  createInitialFileTransferMemory,
  enabledFileTransferOperations,
} from './file-transfer-fsm';

describe('file-transfer-fsm', () => {
  it('projects the chunk row destination into the transfer plan', () => {
    const row = FILE_TRANSFER_TRANSITION_TABLE.find(r => r.on === 'CHUNK_PROGRESS')!;
    const original = row.to;
    const memory = { ...createInitialFileTransferMemory('tx', 'upload', 0), state: 'TRANSFERRING' as const };
    try {
      Object.assign(row, { to: 'PAUSED' });
      expect(applyFileTransferEvent(memory, { type: 'CHUNK_PROGRESS', bytesTransferred: 5 }, { nowMs: 1 }).memory.state)
        .toBe('PAUSED');
    } finally {
      Object.assign(row, { to: original });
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
