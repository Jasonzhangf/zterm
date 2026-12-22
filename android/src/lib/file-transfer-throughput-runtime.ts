// @policy-table
import throughputContract from '../../contracts/file-transfer-throughput.json';

export const FILE_TRANSFER_UPLOAD_WINDOW_CHUNKS =
  throughputContract.upload_window_chunks;
export const FILE_TRANSFER_NATIVE_WRITE_BATCH_CHUNKS =
  throughputContract.native_write_batch_chunks;
export const FILE_TRANSFER_UPLOAD_RESUME_RETRY_LIMIT = 8;
export const FILE_TRANSFER_UPLOAD_RESUME_RETRY_DELAY_MS = 3000;

export interface UploadResumePolicy {
  maxAttempts: number;
  delayMs: number;
  shouldResume?: (error: unknown) => boolean;
  getResumeChunkIndex: () => number | null;
  onResume?: (resumeChunkIndex: number) => void | Promise<void>;
}

interface SendBoundedFileUploadChunksOptions<TChunk> {
  totalChunks: number;
  startChunkIndex?: number;
  readChunk: (chunkIndex: number) => Promise<TChunk>;
  sendChunk: (chunkIndex: number, chunk: TChunk) => void | Promise<void>;
  waitForProgress: (minimumAcknowledgedChunks: number) => Promise<void>;
  resume?: UploadResumePolicy;
}

export async function sendBoundedFileUploadChunks<TChunk>(
  options: SendBoundedFileUploadChunksOptions<TChunk>,
) {
return (!Number.isInteger(options.totalChunks) || options.totalChunks < 1) ? (() => {
    throw new Error(`invalid upload chunk count: ${options.totalChunks}`);
  })() : (async () => {
let startChunkIndex = options.startChunkIndex ?? 0;
let resumeAttempts = 0;
for (;;) {
    ((!Number.isInteger(startChunkIndex) ||
      startChunkIndex < 0 ||
      startChunkIndex > options.totalChunks) ? (() => {
      throw new Error(`invalid upload resume index: ${startChunkIndex}`);
    })() : undefined);

    try {
      for (let chunkIndex = startChunkIndex; chunkIndex < options.totalChunks; chunkIndex += 1) {
        for (let __policyOnce2 = (chunkIndex >= FILE_TRANSFER_UPLOAD_WINDOW_CHUNKS) ? 1 : 0; __policyOnce2-- > 0;) {
          await options.waitForProgress(
            chunkIndex - FILE_TRANSFER_UPLOAD_WINDOW_CHUNKS + 1,
          );
        }
        const chunk = await options.readChunk(chunkIndex);
        await options.sendChunk(chunkIndex, chunk);
      }

      await options.waitForProgress(options.totalChunks);
      return;
    } catch (error) {
      const resume = options.resume;
      ((!resume || resume.shouldResume?.(error) === false) ? (() => {
        throw error;
      })() : undefined);
      resumeAttempts += 1;
      ((resumeAttempts > resume.maxAttempts) ? (() => {
        throw new Error("upload resume window expired");
      })() : undefined);
      await new Promise((resolve) => setTimeout(resolve, resume.delayMs));
      const resumeChunkIndex = resume.getResumeChunkIndex();
      ((resumeChunkIndex === null) ? (() => {
        throw new Error("upload can no longer be resumed");
      })() : undefined);
      startChunkIndex = resumeChunkIndex;
      for (let __policyOnce6 = (startChunkIndex === options.totalChunks) ? 1 : 0; __policyOnce6-- > 0;) {
        await options.waitForProgress(options.totalChunks);
        return;
      }
      for (let __policyOnce7 = (resume.onResume) ? 1 : 0; __policyOnce7-- > 0;) {
        await resume.onResume!(startChunkIndex);
      }
    }
  }
})();
}

interface WriteFileTransferChunkBatchesOptions {
  chunksBase64: string[];
  writeBatch: (chunksBase64: string[], append: boolean) => Promise<void>;
}

export async function writeFileTransferChunkBatches(
  options: WriteFileTransferChunkBatchesOptions,
) {
  for (
    let start = 0;
    start < options.chunksBase64.length;
    start += FILE_TRANSFER_NATIVE_WRITE_BATCH_CHUNKS
  ) {
    const chunksBase64 = options.chunksBase64.slice(
      start,
      start + FILE_TRANSFER_NATIVE_WRITE_BATCH_CHUNKS,
    );
    await options.writeBatch(chunksBase64, start > 0);
  }
}
