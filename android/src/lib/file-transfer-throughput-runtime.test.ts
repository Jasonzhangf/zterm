import { describe, expect, it, vi } from 'vitest';
import {
  FILE_TRANSFER_NATIVE_WRITE_BATCH_CHUNKS,
  FILE_TRANSFER_UPLOAD_WINDOW_CHUNKS,
  sendBoundedFileUploadChunks,
  writeFileTransferChunkBatches,
} from './file-transfer-throughput-runtime';

function createProgressGate() {
  const progress = {
    acknowledgedChunks: 0,
  };
  const waiters = new Set<{ minimum: number; resolve: () => void }>();

  return {
    get acknowledgedChunks() {
      return progress.acknowledgedChunks;
    },
    acknowledge(nextAcknowledgedChunks: number) {
      progress.acknowledgedChunks = Math.max(
        progress.acknowledgedChunks,
        nextAcknowledgedChunks,
      );
      for (const waiter of Array.from(waiters)) {
        if (progress.acknowledgedChunks >= waiter.minimum) {
          waiters.delete(waiter);
          waiter.resolve();
        }
      }
    },
    waitForProgress(minimum: number) {
      if (progress.acknowledgedChunks >= minimum) {
        return Promise.resolve();
      }
      return new Promise<void>((resolve) => {
        waiters.add({ minimum, resolve });
      });
    },
  };
}

describe('file-transfer-throughput-runtime', () => {
  it('resumes from the requested acknowledged chunk instead of resending written chunks', async () => {
    const sentIndexes: number[] = [];

    await sendBoundedFileUploadChunks({
      totalChunks: 5,
      startChunkIndex: 2,
      readChunk: async (chunkIndex) => `chunk-${chunkIndex}`,
      sendChunk: (chunkIndex) => {
        sentIndexes.push(chunkIndex);
      },
      waitForProgress: () => Promise.resolve(),
    });

    expect(sentIndexes).toEqual([2, 3, 4]);
  });

  it('keeps upload in flight at the contract window and opens one slot per cumulative ACK', async () => {
    const progress = createProgressGate();
    const sentIndexes: number[] = [];
    const windowChunks = FILE_TRANSFER_UPLOAD_WINDOW_CHUNKS;
    const totalChunks = windowChunks + 2;
    const run = sendBoundedFileUploadChunks({
      totalChunks,
      readChunk: async (chunkIndex) => `chunk-${chunkIndex}`,
      sendChunk: (chunkIndex) => {
        sentIndexes.push(chunkIndex);
      },
      waitForProgress: progress.waitForProgress,
    });

    await vi.waitFor(() =>
      expect(sentIndexes).toEqual(Array.from({ length: windowChunks }, (_, i) => i)),
    );
    await Promise.resolve();
    expect(sentIndexes).toHaveLength(windowChunks);

    progress.acknowledge(1);
    await vi.waitFor(() =>
      expect(sentIndexes).toEqual(Array.from({ length: windowChunks + 1 }, (_, i) => i)),
    );
    progress.acknowledge(2);
    await vi.waitFor(() => expect(sentIndexes).toHaveLength(totalChunks));

    let settled = false;
    void run.then(() => {
      settled = true;
    });
    await Promise.resolve();
    expect(settled).toBe(false);

    progress.acknowledge(totalChunks);
    await expect(run).resolves.toBeUndefined();
  });

  it('resumes from the latest cumulative acknowledgement after a transient upload wait failure', async () => {
    const progress = createProgressGate();
    const sentIndexes: number[] = [];
    let resumeCount = 0;
    let sawDisconnect = false;

    const run = sendBoundedFileUploadChunks({
      totalChunks: 4,
      readChunk: async (chunkIndex) => `chunk-${chunkIndex}`,
      sendChunk: (chunkIndex) => {
        sentIndexes.push(chunkIndex);
        progress.acknowledge(chunkIndex + 1);
      },
      waitForProgress: async (minimum) => {
        if (minimum >= 2 && !sawDisconnect) {
          sawDisconnect = true;
          throw new Error('transport disconnected');
        }
        return progress.waitForProgress(minimum);
      },
      resume: {
        maxAttempts: 2,
        delayMs: 0,
        getResumeChunkIndex: () => {
          resumeCount += 1;
          return progress.acknowledgedChunks;
        },
      },
    });

    await expect(run).resolves.toBeUndefined();
    expect(sawDisconnect).toBe(true);
    expect(resumeCount).toBe(1);
    expect(sentIndexes).toEqual([0, 1, 2, 3]);
  });

  it('stops after the bounded upload resume window', async () => {
    const sentIndexes: number[] = [];

    const run = sendBoundedFileUploadChunks({
      totalChunks: 4,
      readChunk: async (chunkIndex) => `chunk-${chunkIndex}`,
      sendChunk: (chunkIndex) => {
        sentIndexes.push(chunkIndex);
      },
      waitForProgress: async () => {
        throw new Error('transport disconnected');
      },
      resume: {
        maxAttempts: 1,
        delayMs: 0,
        getResumeChunkIndex: () => 0,
      },
    });

    await expect(run).rejects.toThrow('upload resume window expired');
    expect(sentIndexes).toEqual([0, 1, 2, 3, 0, 1, 2, 3]);
  });

  it('stops when the acknowledged upload resume point is gone', async () => {
    const sentIndexes: number[] = [];

    const run = sendBoundedFileUploadChunks({
      totalChunks: 4,
      readChunk: async (chunkIndex) => `chunk-${chunkIndex}`,
      sendChunk: (chunkIndex) => {
        sentIndexes.push(chunkIndex);
      },
      waitForProgress: async () => {
        throw new Error('transport disconnected');
      },
      resume: {
        maxAttempts: 8,
        delayMs: 0,
        getResumeChunkIndex: () => null,
      },
    });

    await expect(run).rejects.toThrow('upload can no longer be resumed');
    expect(sentIndexes).toEqual([0, 1, 2, 3]);
  });

  it('does not send beyond the bounded window when progress stalls', async () => {
    const progress = createProgressGate();
    const sendChunk = vi.fn();
    void sendBoundedFileUploadChunks({
      totalChunks: 64,
      readChunk: async (chunkIndex) => `chunk-${chunkIndex}`,
      sendChunk,
      waitForProgress: progress.waitForProgress,
    });

    await vi.waitFor(() => expect(sendChunk).toHaveBeenCalledTimes(FILE_TRANSFER_UPLOAD_WINDOW_CHUNKS));
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(sendChunk).toHaveBeenCalledTimes(FILE_TRANSFER_UPLOAD_WINDOW_CHUNKS);
  });

  it('writes eight wire chunks per native bridge call while preserving order and append truth', async () => {
    const chunks = Array.from({ length: 18 }, (_, index) => Buffer.from(`chunk-${index}|`).toString('base64'));
    const writes: Array<{ chunksBase64: string[]; append: boolean }> = [];

    await writeFileTransferChunkBatches({
      chunksBase64: chunks,
      writeBatch: async (chunksBase64, append) => {
        writes.push({ chunksBase64, append });
      },
    });

    expect(writes).toHaveLength(3);
    expect(writes.map((item) => item.append)).toEqual([false, true, true]);
    expect(writes.flatMap((item) => item.chunksBase64).map((item) => Buffer.from(item, 'base64').toString('utf8')).join('')).toBe(
      Array.from({ length: 18 }, (_, index) => `chunk-${index}|`).join(''),
    );
    expect(FILE_TRANSFER_NATIVE_WRITE_BATCH_CHUNKS).toBe(8);
  });

  it('awaits each async chunk dispatch before sending the next chunk', async () => {
    const sentIndexes: number[] = [];
    let releaseFirst: () => void = () => undefined;
    const firstDispatch = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    let settled = false;

    const run = sendBoundedFileUploadChunks({
      totalChunks: 3,
      readChunk: async (chunkIndex) => `chunk-${chunkIndex}`,
      sendChunk: (chunkIndex) => {
        sentIndexes.push(chunkIndex);
        if (chunkIndex === 0) {
          return firstDispatch;
        }
        return undefined;
      },
      waitForProgress: () => Promise.resolve(),
    });
    void run.then(() => {
      settled = true;
    });

    await Promise.resolve();
    expect(sentIndexes).toEqual([0]);
    expect(settled).toBe(false);

    releaseFirst();
    await expect(run).resolves.toBeUndefined();
    expect(sentIndexes).toEqual([0, 1, 2]);
  });

  it('propagates an async chunk dispatch failure into the upload error path', async () => {
    const sentIndexes: number[] = [];

    await expect(sendBoundedFileUploadChunks({
      totalChunks: 3,
      readChunk: async (chunkIndex) => `chunk-${chunkIndex}`,
      sendChunk: (chunkIndex) => {
        sentIndexes.push(chunkIndex);
        if (chunkIndex === 1) {
          return Promise.reject(new Error('transport send rejected'));
        }
        return undefined;
      },
      waitForProgress: () => Promise.resolve(),
    })).rejects.toThrow('transport send rejected');

    expect(sentIndexes).toEqual([0, 1]);
  });
});
