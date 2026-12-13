import { FILE_TRANSFER_WIRE_CHUNK_BYTES } from '../connection/file-transfer-protocol';
import type {
  FileDownloadChunkPayload,
  FileDownloadCompletePayload,
  FileDownloadRequestPayload,
  FileUploadCompletePayload,
  FileUploadErrorPayload,
  FileUploadProgressPayload,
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
export const RESUMABLE_UPLOAD_RAW_CHUNK_BYTES = FILE_TRANSFER_WIRE_CHUNK_BYTES;
export const RESUMABLE_UPLOAD_BASE64_CHUNK_CHARS = Math.ceil(FILE_TRANSFER_WIRE_CHUNK_BYTES / 3) * 4;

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
  if (!base64) return [''];
  const chunks: string[] = [];
  const bytes = globalThis.atob(base64);
  for (let offset = 0; offset < bytes.length; offset += FILE_TRANSFER_WIRE_CHUNK_BYTES) {
    chunks.push(globalThis.btoa(bytes.slice(offset, offset + FILE_TRANSFER_WIRE_CHUNK_BYTES)));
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

function decodeDownloadBytes(chunks: ReadonlyMap<number, string>, count: number): Uint8Array<ArrayBuffer> {
  // Decode each base64 chunk independently into raw bytes, then re-encode once
  // so intermediate '=' padding from individual chunks never corrupts the file.
  const byteArrays: Uint8Array[] = [];
  let totalLen = 0;
  for (let index = 0; index < count; index += 1) {
    const part = chunks.get(index);
    if (part === undefined) throw new Error(`Missing download chunk ${index}`);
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

function acceptDownloadProof(attempt: DownloadAttempt, proof: string | undefined): boolean {
  const echoed = proof === attempt.prefixSha256;
  if (!echoed && (proof !== undefined || attempt.prefixSha256 !== EMPTY_PREFIX_SHA256)) return false;
  if (attempt.proofEchoed !== undefined && attempt.proofEchoed !== echoed) return false;
  attempt.proofEchoed = echoed;
  return true;
}

function rejectDownload(attempt: DownloadAttempt, error: string) {
  resetDownload(attempt);
  attempt.resumingInFlight = false;
  attempt.fsm = applyFileTransferEvent(attempt.fsm, { type: 'FAIL', message: error }, { nowMs: Date.now() }).memory;
  return { id: attempt.item.id, error };
}

// Rows are snapshots. Rendering one must never replay a transport or filesystem event.
const TRANSFER_ROW_STATUS_FOLD_TABLE = {
  transferring: 'TRANSFERRING',
  paused: 'PAUSED',
  saving: 'SAVING',
  done: 'DONE',
  error: 'ERROR',
} as const satisfies Record<ResumableTransferStatus, FileTransferMemory['state']>;

export function foldFileTransferRowMemory(input: {
  id: string;
  direction: 'upload' | 'download';
  totalBytes: number;
  bytesTransferred?: number;
  status: ResumableTransferStatus;
  error?: string | null;
}): FileTransferMemory {
  const state = TRANSFER_ROW_STATUS_FOLD_TABLE[input.status];
  return {
    ...createInitialFileTransferMemory(input.id, input.direction, 0),
    state,
    totalBytes: input.totalBytes,
    bytesTransferred: state === 'DONE' ? input.totalBytes : input.bytesTransferred ?? 0,
    errorMessage: state === 'ERROR' ? input.error ?? null : null,
  };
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

export function acceptsUploadProgress(p: FileUploadProgressPayload, count: number | undefined, acknowledged: number) {
  return p.totalChunks === count && Number.isSafeInteger(p.chunkIndex)
    && p.chunkIndex > acknowledged && p.chunkIndex <= p.totalChunks;
}

export function uploadReceiptError(bytes: number, expected: number) {
  return Number.isSafeInteger(bytes) && bytes === expected ? undefined
    : new Error(`upload size mismatch: remote confirmed ${bytes} bytes, expected ${expected}`);
}

export function createFileUploadRuntime(publish: (row: ResumableTransferItem) => void) {
  type Attempt = {
    row: ResumableTransferItem;
    memory: FileTransferMemory;
    chunks: string[];
    ended: boolean;
    generation: number;
  };
  const active = new Map<string, Attempt>();
  const retained = new Map<string, string[]>();
  let sequence = 0;
  function pump(requestId: string, task: Attempt, start: number) {
    const generation = ++task.generation;
    publish(task.row);
    return {
      requestId, chunks: task.chunks, start,
      current: () => active.get(requestId) === task && generation === task.generation,
      end: () => { task.ended = true; },
    };
  }
  function fail({ requestId, error }: FileUploadErrorPayload) {
    const task = active.get(requestId);
    if (!task) return;
    const result = applyFileTransferEvent(task.memory, { type: 'FAIL', message: error }, { nowMs: Date.now() });
    if (result.refusedReason) return;
    active.delete(requestId);
    publish({ ...task.row, status: 'error', error });
  }
  return {
    begin(item: ResumableTransferItem, data?: string[]) {
      const existing = [...active].find(([, t]) => t.row.id === item.id);
      if (existing) {
        const [requestId, task] = existing;
        if (task.memory.state !== 'PAUSED') return null;
        task.memory = applyFileTransferEvent(task.memory, { type: 'RESUME' }, { nowMs: Date.now() }).memory;
        task.row = { ...task.row, status: 'transferring' };
        return pump(requestId, task, task.row.completedChunks);
      }
      const chunks = data ?? retained.get(item.id);
      if (!chunks || item.direction !== 'upload') return null;
      const requestId = `${item.id}-upload-${++sequence}`;
      const row = { ...item, status: 'transferring' as const, completedChunks: 0, error: undefined };
      const memory = applyFileTransferEvent(createInitialFileTransferMemory(item.id, 'upload'),
        { type: 'START', totalBytes: item.totalBytes }, { nowMs: Date.now() }).memory;
      const task: Attempt = { row, memory, chunks, ended: false, generation: 0 };
      retained.set(item.id, chunks);
      active.set(requestId, task);
      return pump(requestId, task, 0);
    },
    pause(id: string) {
      const task = [...active.values()].find(t => t.row.id === id);
      if (!task || task.ended) return;
      const paused = applyFileTransferEvent(task.memory, { type: 'PAUSE' }, { nowMs: Date.now() });
      if (paused.refusedReason) return;
      task.memory = paused.memory;
      task.generation++;
      task.row = { ...task.row, status: 'paused' };
      publish(task.row);
    },
    progress(p: FileUploadProgressPayload) {
      const task = active.get(p.requestId);
      if (!task || !acceptsUploadProgress(p, task.chunks.length, task.row.completedChunks)) return;
      task.row = { ...task.row, completedChunks: p.chunkIndex };
      publish(task.row);
    },
    complete({ requestId, bytes }: FileUploadCompletePayload) {
      const task = active.get(requestId);
      if (!task || !task.ended) return false;
      const error = uploadReceiptError(bytes, task.row.totalBytes);
      if (error) {
        fail({ requestId, error: error.message });
        return false;
      }
      const ctx = { nowMs: Date.now() };
      const progress = applyFileTransferEvent(task.memory, { type: 'CHUNK_PROGRESS', bytesTransferred: bytes }, ctx);
      const done = applyFileTransferEvent(progress.memory, { type: 'COMPLETE' }, ctx);
      if (done.refusedReason) return false;
      active.delete(requestId);
      retained.delete(task.row.id);
      publish({ ...task.row, completedChunks: task.chunks.length, status: 'done' });
      return true;
    },
    fail,
    dispose() { active.clear(); retained.clear(); },
  };
}

export function createFileDownloadRuntime() {
  const requests = new Map<string, DownloadAttempt>();
  let requestSequence = 0;
  const nextRequestId = (id: string) => `${id}-download-${++requestSequence}`;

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
      for (const [key, previous] of requests) {
        if (previous.item.id === item.id) requests.delete(key);
      }
      const requestId = nextRequestId(item.id);
      requests.set(requestId, attempt);
      return downloadRequest(requestId, attempt);
    },

    pause(id: string) {
      const attempt = [...requests.values()].find((entry) => entry.item.id === id);
      if (!attempt || attempt.resumingInFlight) return false;
      const res = applyFileTransferEvent(attempt.fsm, { type: 'PAUSE' }, { nowMs: Date.now() });
      if (res.refusedReason) return false;
      attempt.fsm = res.memory;
      return true;
    },

    async resume(id: string) {
      const entry = [...requests].find(([, attempt]) => attempt.item.id === id);
      if (!entry) return null;
      const [oldId, attempt] = entry;
      if (attempt.resumingInFlight) return null;
      const resumeEvent = attempt.fsm.state === 'PAUSED'
        ? ({ type: 'RESUME' } as const)
        : attempt.fsm.state === 'ERROR'
          ? ({ type: 'RETRY' } as const)
          : null;
      if (!resumeEvent) return null;
      attempt.resumingInFlight = true;
      if (attempt.proofEchoed && attempt.completedChunks > 0) {
        try {
          const prefix = decodeDownloadBytes(attempt.chunks, attempt.completedChunks);
          const digest = await globalThis.crypto.subtle.digest('SHA-256', prefix);
          attempt.prefixSha256 = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
          for (const index of attempt.chunks.keys()) {
            if (index >= attempt.completedChunks) attempt.chunks.delete(index);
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
      } else {
        resetDownload(attempt);
      }
      if (requests.get(oldId) !== attempt) {
        attempt.resumingInFlight = false;
        return null;
      }
      const next = applyFileTransferEvent(attempt.fsm, resumeEvent, { nowMs: Date.now() });
      attempt.resumingInFlight = false;
      if (next.refusedReason) return null;
      const requestId = nextRequestId(id);
      requests.delete(oldId);
      requests.set(requestId, attempt);
      attempt.fsm = next.memory;
      attempt.proofEchoed = undefined;
      return downloadRequest(requestId, attempt);
    },

    receive(payload: FileDownloadChunkPayload) {
      const attempt = requests.get(payload.requestId);
      if (!attempt || attempt.resumingInFlight || attempt.fsm.state !== 'TRANSFERRING') return null;
      if (!acceptDownloadProof(attempt, payload.prefixSha256)) {
        return rejectDownload(attempt, '下载前缀校验失败，请从头重试。');
      }
      const { chunkIndex, totalChunks, dataBase64 } = payload;
      if (!Number.isSafeInteger(totalChunks) || !Number.isSafeInteger(chunkIndex)
        || chunkIndex < 0 || chunkIndex >= totalChunks
        || (attempt.totalChunks !== undefined && attempt.totalChunks !== totalChunks)) {
        return rejectDownload(attempt, '下载分块序号或总数无效。');
      }
      const previous = attempt.chunks.get(chunkIndex);
      if (previous !== undefined) {
        return previous === dataBase64 ? null : rejectDownload(attempt, '下载分块内容冲突。');
      }
      try {
        if (typeof dataBase64 !== 'string') throw new Error('Invalid download data');
        attempt.receivedBytes += globalThis.atob(dataBase64).length;
      } catch {
        return rejectDownload(attempt, '下载分块内容无效。');
      }
      if (attempt.receivedBytes > attempt.item.totalBytes) {
        return rejectDownload(attempt, '下载数据超过预期长度。');
      }
      attempt.totalChunks = totalChunks;
      attempt.chunks.set(chunkIndex, dataBase64);
      while (attempt.chunks.has(attempt.completedChunks)) attempt.completedChunks += 1;
      attempt.fsm = applyFileTransferEvent(
        attempt.fsm,
        { type: 'CHUNK_PROGRESS', bytesTransferred: attempt.receivedBytes },
        { nowMs: Date.now() },
      ).memory;
      return { id: attempt.item.id, totalChunks, completedChunks: attempt.completedChunks };
    },

    complete(payload: FileDownloadCompletePayload) {
      const attempt = requests.get(payload.requestId);
      if (!attempt || attempt.resumingInFlight || attempt.fsm.state !== 'TRANSFERRING') return null;
      if (!acceptDownloadProof(attempt, payload.prefixSha256)) {
        return rejectDownload(attempt, '下载前缀校验失败，请从头重试。');
      }
      if (payload.totalBytes !== attempt.item.totalBytes || payload.totalBytes !== attempt.receivedBytes
        || attempt.completedChunks !== (attempt.totalChunks ?? 0)) {
        return rejectDownload(attempt, '下载未收齐或文件长度已变化。');
      }
      const saving = applyFileTransferEvent(attempt.fsm, { type: 'BEGIN_SAVE' }, { nowMs: Date.now() });
      if (saving.refusedReason) return null;
      attempt.fsm = saving.memory;
      // A filesystem callback belongs to this save, even if the request ID is reused.
      const { requestId } = payload;
      const isSaving = () => requests.get(requestId) === attempt && attempt.fsm === saving.memory;
      return {
        id: attempt.item.id,
        fileName: attempt.item.fileName,
        localDir: attempt.item.localDir,
        chunks: attempt.chunks,
        isSaving,
        fail: (error: string) => isSaving() ? rejectDownload(attempt, error) : null,
        saved: () => {
          if (!isSaving()) return false;
          const done = applyFileTransferEvent(attempt.fsm, { type: 'COMPLETE' }, { nowMs: Date.now() });
          if (done.refusedReason) return false;
          attempt.fsm = done.memory;
          return requests.delete(requestId);
        },
      };
    },

    fail(requestId: string, error: string) {
      const attempt = requests.get(requestId);
      if (!attempt || attempt.resumingInFlight) return null;
      return attempt.fsm.state === 'TRANSFERRING' ? rejectDownload(attempt, error) : null;
    },

    dispose: () => requests.clear(),
  };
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

export function formatTransferBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function truncateTransferName(name: string, max: number): string {
  return name.length <= max ? name : `${name.slice(0, max - 2)}…`;
}
