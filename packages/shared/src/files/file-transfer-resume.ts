// @policy-table
import { evalNetworkWasm } from '../remote-window/zterm-network-wasm';
import type {
  FileDownloadChunkPayload,
  FileDownloadCompletePayload,
  FileDownloadRequestPayload,
} from '../connection/file-transfer-protocol';
import {
  applyFileTransferEvent,
  createInitialFileTransferMemory,
  enabledFileTransferOperations,
  type EnabledFileTransferOp,
  type FileTransferMemory,
} from '../fsm/file-transfer-fsm';
import {
  projectFileTransferView,
  type FileTransferView,
} from '../fsm/ui-projection-tables';

const EMPTY_PREFIX_SHA256 = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';
export const RESUMABLE_UPLOAD_RAW_CHUNK_BYTES = 16_383;
export const RESUMABLE_UPLOAD_BASE64_CHUNK_CHARS = (RESUMABLE_UPLOAD_RAW_CHUNK_BYTES / 3) * 4; // 21844

export type ResumableTransferStatus = 'transferring' | 'paused' | 'saving' | 'error' | 'done';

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
return (!base64) ? (() => { return ['']; })() : (() => {
const chunks: string[] = [];
for (let offset = 0; offset < base64.length; offset += RESUMABLE_UPLOAD_BASE64_CHUNK_CHARS) {
    chunks.push(base64.slice(offset, offset + RESUMABLE_UPLOAD_BASE64_CHUNK_CHARS));
  }
return chunks;
})();
}

export function countContiguousChunks(chunks: ReadonlyMap<number, string>): number {
  let index = 0;
  while (chunks.has(index)) {
    index += 1;
  }
  return index;
}

function decodeDownloadBytes(chunks: ReadonlyMap<number, string>, count: number): Uint8Array<ArrayBuffer> {
  // Decode each base64 chunk independently into raw bytes, then re-encode once
  // so intermediate '=' padding from individual chunks never corrupts the file.
  const byteArrays: Uint8Array[] = [];
  let totalLen = 0;
  for (let index = 0; index < count; index += 1) {
    const part = chunks.get(index);
    ((part === undefined) ? (() => { throw new Error(`Missing download chunk ${index}`); })() : undefined);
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
  return merged;
}

export function reassembleDownloadBase64(chunks: ReadonlyMap<number, string>, expectedCount = chunks.size): string {
  const merged = decodeDownloadBytes(chunks, expectedCount);
  let binary = '';
  const step = 0x8000;
  for (let i = 0; i < merged.length; i += step) {
    binary += String.fromCharCode(...merged.subarray(i, Math.min(i + step, merged.length)));
  }
  return globalThis.btoa(binary);
}

interface DownloadAttempt {
  item: Pick<ResumableTransferItem, 'id' | 'fileName' | 'remotePath' | 'localDir' | 'totalBytes'>;
  fsm: FileTransferMemory;
  resumingInFlight: boolean;
  chunks: Map<number, string>;
  completedChunks: number;
  totalChunks?: number;
  receivedBytes: number;
  prefixSha256: string;
  proofEchoed?: boolean;
}

function resetDownload(attempt: DownloadAttempt) {
  attempt.chunks.clear();
  attempt.completedChunks = 0;
  attempt.totalChunks = undefined;
  attempt.receivedBytes = 0;
  attempt.prefixSha256 = EMPTY_PREFIX_SHA256;
  attempt.proofEchoed = undefined;
}

function downloadRequest(requestId: string, attempt: DownloadAttempt): FileDownloadRequestPayload {
  const { fileName, remotePath, totalBytes } = attempt.item;
  return { requestId, fileName, remotePath, totalBytes, startChunkIndex: attempt.completedChunks, prefixSha256: attempt.prefixSha256 };
}

function finiteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function acceptDownloadProof(attempt: DownloadAttempt, proof: string | undefined): boolean {
const outcome = evalNetworkWasm<
    { proof: string | null; prefixSha256: string; proofEchoed: boolean | null },
    { accepted: boolean; proofEchoed?: boolean }
  >('file_transfer_resume_accept_proof', {
    proof: proof ?? null,
    prefixSha256: attempt.prefixSha256,
    proofEchoed: attempt.proofEchoed ?? null,
  });
return (!outcome.accepted) ? (() => { return false; })() : (() => {
attempt.proofEchoed = outcome.proofEchoed ?? false;
return true;
})();
}

function rejectDownload(attempt: DownloadAttempt, error: string) {
  resetDownload(attempt);
  attempt.resumingInFlight = false;
  attempt.fsm = applyFileTransferEvent(attempt.fsm, { type: 'FAIL', message: error }, { nowMs: Date.now() }).memory;
  return { id: attempt.item.id, error };
}

const TRANSFER_ROW_STATUS_FOLD_TABLE: Readonly<
  Record<ResumableTransferStatus, (mem: FileTransferMemory, error?: string | null) => FileTransferMemory>
> = {
  transferring: (mem) => mem,
  paused: (mem) => applyFileTransferEvent(mem, { type: 'PAUSE' }, { nowMs: 0 }).memory,
  saving: (mem) => applyFileTransferEvent(mem, { type: 'BEGIN_SAVE' }, { nowMs: 0 }).memory,
  done: (mem) => {
    const saving = applyFileTransferEvent(mem, { type: 'BEGIN_SAVE' }, { nowMs: 0 }).memory;
    return applyFileTransferEvent(saving, { type: 'COMPLETE' }, { nowMs: 0 }).memory;
  },
  error: (mem, error) =>
    applyFileTransferEvent(mem, { type: 'FAIL', message: error || 'transfer failed' }, { nowMs: 0 }).memory,
};

export function foldFileTransferRowMemory(input: {
  id: string;
  direction: 'upload' | 'download';
  totalBytes: number;
  bytesTransferred?: number;
  status: ResumableTransferStatus;
  error?: string | null;
}): FileTransferMemory {
  const ctx = { nowMs: 0 };
  let mem = createInitialFileTransferMemory(input.id, input.direction, 0);
  mem = applyFileTransferEvent(mem, { type: 'START', totalBytes: input.totalBytes }, ctx).memory;
  (((input.bytesTransferred ?? 0) > 0) ? (() => {
    mem = applyFileTransferEvent(
      mem,
      { type: 'CHUNK_PROGRESS', bytesTransferred: input.bytesTransferred! },
      ctx,
    ).memory;
  })() : undefined);
  return TRANSFER_ROW_STATUS_FOLD_TABLE[input.status](mem, input.error);
}

export function getResumableTransferEnabledOps(
  item: Pick<ResumableTransferItem, 'id' | 'direction' | 'totalBytes' | 'status'>,
): EnabledFileTransferOp[] {
  return enabledFileTransferOperations(foldFileTransferRowMemory(item));
}

export function projectTransferRowView(input: {
  id: string;
  direction: 'upload' | 'download';
  totalBytes: number;
  bytesTransferred?: number;
  status: ResumableTransferStatus;
  error?: string | null;
}): FileTransferView {
  const mem = foldFileTransferRowMemory(input);
  return projectFileTransferView(mem, enabledFileTransferOperations(mem));
}

export function createFileDownloadRuntime() {
  const requests = new Map<string, DownloadAttempt>();
  let resumeSequence = 0;

  return {
    start(item: DownloadAttempt['item']) {
      const nowMs = Date.now();
      const initial = createInitialFileTransferMemory(item.id, 'download', nowMs);
      const started = applyFileTransferEvent(initial, { type: 'START', totalBytes: item.totalBytes }, { nowMs }).memory;
      const attempt: DownloadAttempt = {
        item,
        fsm: started,
        resumingInFlight: false,
        chunks: new Map(),
        completedChunks: 0,
        receivedBytes: 0,
        prefixSha256: EMPTY_PREFIX_SHA256,
      };
      requests.set(item.id, attempt);
      return downloadRequest(item.id, attempt);
    },

    pause(id: string) {
const attempt = [...requests.values()].find((entry) => entry.item.id === id);
return (!attempt || attempt.resumingInFlight) ? (() => { return false; })() : (() => {
const res = applyFileTransferEvent(attempt.fsm, { type: 'PAUSE' }, { nowMs: Date.now() });
return (res.refusedReason) ? (() => { return false; })() : (() => {
attempt.fsm = res.memory;
return true;
})();
})();
},

    async resume(id: string) {
const entry = [...requests].find(([, attempt]) => attempt.item.id === id);
return (!entry) ? (() => { return null; })() : (async () => {
const [oldId, attempt] = entry;
return (attempt.resumingInFlight) ? (() => { return null; })() : (async () => {
const resumeEventName = evalNetworkWasm<
        { state: string },
        { event?: 'RESUME' | 'RETRY' }
      >('file_transfer_resume_select_resume_event', { state: attempt.fsm.state }).event;
return (!resumeEventName) ? (() => { return null; })() : (async () => {
const resumeEvent = { type: resumeEventName } as const;
attempt.resumingInFlight = true;
for (const __policyCond1 of [(attempt.proofEchoed && attempt.completedChunks > 0)]) { for (let __policyOnce1 = __policyCond1 ? 1 : 0; __policyOnce1-- > 0;) {
        try {
          const prefix = decodeDownloadBytes(attempt.chunks, attempt.completedChunks);
          const digest = await globalThis.crypto.subtle.digest('SHA-256', prefix);
          attempt.prefixSha256 = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
          for (const index of attempt.chunks.keys()) {
            ((index >= attempt.completedChunks) ? (() => { attempt.chunks.delete(index); })() : undefined);
          }
          attempt.receivedBytes = prefix.length;
        } catch (error) {
          resetDownload(attempt);
          attempt.resumingInFlight = false;
          attempt.fsm = applyFileTransferEvent(
            attempt.fsm,
            { type: 'FAIL', message: error instanceof Error ? error.message : String(error) },
            { nowMs: Date.now() },
          ).memory;
          throw error;
        }
      } for (let __policyElse1 = __policyCond1 ? 0 : 1; __policyElse1-- > 0;) {
        resetDownload(attempt);
      } }
return (requests.get(oldId) !== attempt) ? (() => {
        attempt.resumingInFlight = false;
        return null;
      })() : (async () => {
const next = applyFileTransferEvent(attempt.fsm, resumeEvent, { nowMs: Date.now() });
attempt.resumingInFlight = false;
return (next.refusedReason) ? (() => { return null; })() : (() => {
const requestId = `${id}-resume-${++resumeSequence}`;
requests.delete(oldId);
requests.set(requestId, attempt);
attempt.fsm = next.memory;
attempt.proofEchoed = undefined;
return downloadRequest(requestId, attempt);
})();
})();
})();
})();
})();
},

    receive(payload: FileDownloadChunkPayload) {
const attempt = requests.get(payload.requestId);
return (!attempt || attempt.resumingInFlight || attempt.fsm.state !== 'TRANSFERRING') ? (() => { return null; })() : (!acceptDownloadProof(attempt, payload.prefixSha256)) ? (() => {
        return rejectDownload(attempt, '下载前缀校验失败，请从头重试。');
      })() : (() => {
const { chunkIndex, totalChunks, dataBase64 } = payload;
const previous = attempt.chunks.get(chunkIndex);
let decodedLength: number | null = null;
try {
        decodedLength = typeof dataBase64 === 'string' ? globalThis.atob(dataBase64).length : null;
      } catch {
        decodedLength = null;
      }
const gate = evalNetworkWasm<
        {
          chunkIndex: number | null;
          totalChunks: number | null;
          knownTotalChunks: number | null;
          existingData: string | null;
          incomingData: string | null;
          decodedLength: number | null;
          receivedBytes: number | null;
          totalBytes: number | null;
        },
        { action: 'accept' | 'ignore' | 'reject'; message?: string }
      >('file_transfer_resume_download_chunk_gate', {
        chunkIndex: finiteNumber(chunkIndex),
        totalChunks: finiteNumber(totalChunks),
        knownTotalChunks: finiteNumber(attempt.totalChunks),
        existingData: previous ?? null,
        incomingData: typeof dataBase64 === 'string' ? dataBase64 : null,
        decodedLength: finiteNumber(decodedLength),
        receivedBytes: finiteNumber(attempt.receivedBytes),
        totalBytes: finiteNumber(attempt.item.totalBytes),
      });
return (gate.action === 'ignore') ? (() => { return null; })() : (gate.action === 'reject') ? (() => {
        return rejectDownload(attempt, gate.message ?? '下载分块内容无效。');
      })() : (() => {
attempt.receivedBytes += decodedLength ?? 0;
attempt.totalChunks = totalChunks;
attempt.chunks.set(chunkIndex, dataBase64);
while (attempt.chunks.has(attempt.completedChunks)) attempt.completedChunks += 1;
attempt.fsm = applyFileTransferEvent(
        attempt.fsm,
        { type: 'CHUNK_PROGRESS', bytesTransferred: attempt.receivedBytes },
        { nowMs: Date.now() },
      ).memory;
return { id: attempt.item.id, totalChunks, completedChunks: attempt.completedChunks };
})();
})();
},

    complete(payload: FileDownloadCompletePayload) {
const attempt = requests.get(payload.requestId);
return (!attempt || attempt.resumingInFlight || attempt.fsm.state !== 'TRANSFERRING') ? (() => { return null; })() : (!acceptDownloadProof(attempt, payload.prefixSha256)) ? (() => {
        return rejectDownload(attempt, '下载前缀校验失败，请从头重试。');
      })() : (() => {
const completeValid = evalNetworkWasm<
        {
          totalBytes: number | null;
          expectedTotalBytes: number | null;
          receivedBytes: number | null;
          completedChunks: number | null;
          totalChunks: number | null;
        },
        { valid: boolean }
      >('file_transfer_resume_validate_complete', {
        totalBytes: finiteNumber(payload.totalBytes),
        expectedTotalBytes: finiteNumber(attempt.item.totalBytes),
        receivedBytes: finiteNumber(attempt.receivedBytes),
        completedChunks: finiteNumber(attempt.completedChunks),
        totalChunks: finiteNumber(attempt.totalChunks),
      }).valid;
return (!completeValid) ? (() => {
        return rejectDownload(attempt, '下载未收齐或文件长度已变化。');
      })() : (() => {
const saving = applyFileTransferEvent(attempt.fsm, { type: 'BEGIN_SAVE' }, { nowMs: Date.now() });
return (saving.refusedReason) ? (() => { return null; })() : (() => {
attempt.fsm = saving.memory;
return {
        id: attempt.item.id,
        fileName: attempt.item.fileName,
        localDir: attempt.item.localDir,
        chunks: attempt.chunks,
      };
})();
})();
})();
},

    fail(requestId: string, error: string, activeStatus: 'receiving' | 'saving' = 'receiving') {
const attempt = requests.get(requestId);
return (!attempt || attempt.resumingInFlight) ? (() => { return null; })() : (() => {
const expectedFsmState = activeStatus === 'saving' ? 'SAVING' : 'TRANSFERRING';
return attempt.fsm.state === expectedFsmState ? rejectDownload(attempt, error) : null;
})();
},

    isSaving: (requestId: string) => requests.get(requestId)?.fsm.state === 'SAVING',
    saved: (requestId: string) => {
      const attempt = requests.get(requestId);
      ((attempt) ? (() => {
        attempt.fsm = applyFileTransferEvent(attempt.fsm, { type: 'COMPLETE' }, { nowMs: Date.now() }).memory;
      })() : undefined);
      return requests.delete(requestId);
    },
    dispose: () => requests.clear(),
  };
}

export function computeTransferPercent(item: Pick<ResumableTransferItem, 'completedChunks' | 'totalChunks' | 'status'>): number {
  return evalNetworkWasm<
    { status: string; completedChunks: number; totalChunks: number },
    { percent: number }
  >('file_transfer_resume_compute_percent', {
    status: item.status,
    completedChunks: item.completedChunks,
    totalChunks: item.totalChunks,
  }).percent;
}

export function resolveParentDirectoryPath(dirPath: string): string | null {
  return evalNetworkWasm<
    { dirPath: string },
    { path?: string }
  >('file_transfer_resume_resolve_parent_directory', { dirPath }).path ?? null;
}

export function formatTransferBytes(bytes: number): string {
return (bytes < 1024) ? (() => { return `${bytes} B`; })() : (bytes < 1024 * 1024) ? (() => { return `${(bytes / 1024).toFixed(1)} KB`; })() : (() => {
return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
})();
}

export function truncateTransferName(name: string, max: number): string {
  return name.length <= max ? name : `${name.slice(0, max - 2)}…`;
}
