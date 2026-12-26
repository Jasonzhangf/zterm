import { useCallback, useEffect, useRef, useState } from 'react';
import { MinimalIcon } from './MinimalIcon';
import {
  computeTransferPercent,
  createFileDownloadRuntime,
  evaluateFrameDispatchTable,
  formatTransferBytes as formatBytes,
  projectTransferRowView,
  reassembleDownloadBase64,
  resolveParentDirectoryPath,
  sliceBase64UploadChunks,
  streamFileDownloadOverHttp,
  streamFileUploadOverHttp,
  truncateTransferName as truncateName,
  type FileDownloadChunkPayload,
  type FileDownloadCompletePayload,
  type FileEntry,
  type FileListRequestPayload,
  type FileListResponsePayload,
  type FileUploadChunkPayload,
  type FileUploadEndPayload,
  type FileUploadStartPayload,
  type FrameDispatchRow,
  type ResumableTransferItem,
  type UiTone,
} from '@zterm/shared';

const MAC_TRANSFER_TONE_COLOR: Readonly<Record<UiTone, string>> = {
  neutral: '#94a3b8',
  info: '#93c5fd',
  success: '#86efac',
  warning: '#fcd34d',
  danger: '#fca5a5',
};

interface MacFileTransferDispatchContext {
  readonly activeListRequestRef: React.MutableRefObject<string | null>;
  readonly uploadChunksByIdRef: React.MutableRefObject<Map<string, string[]>>;
  readonly download: ReturnType<typeof createFileDownloadRuntime>;
  readonly remotePath: string;
  readonly showHiddenRemote: boolean;
  readonly setRemotePath: React.Dispatch<React.SetStateAction<string>>;
  readonly setRemoteParentPath: React.Dispatch<React.SetStateAction<string | null>>;
  readonly setRemoteEntries: React.Dispatch<React.SetStateAction<FileEntry[]>>;
  readonly setRemoteError: React.Dispatch<React.SetStateAction<string>>;
  readonly setRemoteLoading: React.Dispatch<React.SetStateAction<boolean>>;
  readonly setTransfers: React.Dispatch<React.SetStateAction<ResumableTransferItem[]>>;
  readonly showDownloadError: (err: { id: string; error: string }) => void;
  readonly finishDownload: (payload: FileDownloadCompletePayload) => Promise<void>;
  readonly requestRemoteList: (path: string, showHidden: boolean) => void;
}

interface MacFileTransferWireFrame {
  readonly type: string;
  readonly payload: Record<string, unknown>;
}

const MAC_FILE_TRANSFER_FRAME_DISPATCH_TABLE: readonly FrameDispatchRow<
  MacFileTransferWireFrame,
  MacFileTransferDispatchContext,
  void
>[] = [
  {
    on: 'file-list-response',
    handle: ({ payload: raw }, ctx) => {
const p = raw as unknown as FileListResponsePayload;
if ((ctx.activeListRequestRef.current && ctx.activeListRequestRef.current !== p.requestId)) return undefined;
ctx.activeListRequestRef.current = null;
ctx.setRemotePath(p.path);
ctx.setRemoteParentPath(p.parentPath);
ctx.setRemoteEntries(p.entries);
ctx.setRemoteError('');
ctx.setRemoteLoading(false);
return undefined;
},
  },
  {
    on: 'file-list-error',
    handle: ({ payload: raw }, ctx) => {
      const p = raw as { requestId?: string; error?: string };
      ctx.activeListRequestRef.current = null;
      ctx.setRemoteError(p.error || '读取远端目录失败');
      ctx.setRemoteLoading(false);
    },
  },
  {
    on: 'file-download-chunk',
    handle: ({ payload: raw }, ctx) => {
const result = ctx.download.receive(raw as unknown as FileDownloadChunkPayload);
if ((!result)) return undefined;
if (('error' in result)) {
ctx.showDownloadError(result);
return;
}
ctx.setTransfers((prev) => prev.map((t) =>
        t.id === result.id ? { ...t, totalChunks: result.totalChunks, completedChunks: result.completedChunks } : t,
      ));
return undefined;
},
  },
  {
    on: 'file-download-complete',
    handle: ({ payload: raw }, ctx) => { void ctx.finishDownload(raw as unknown as FileDownloadCompletePayload); },
  },
  {
    on: 'file-download-error',
    handle: ({ payload: raw }, ctx) => {
      const p = raw as { requestId: string; error: string };
      const error = ctx.download.fail(p.requestId, p.error);
            if ((error)) ctx.showDownloadError(error);
    },
  },
  {
    on: 'file-upload-progress',
    handle: ({ payload: raw }, ctx) => {
      const p = raw as { requestId: string; chunkIndex: number; totalChunks?: number };
      ctx.setTransfers((prev) => prev.map((t) =>
        t.id === p.requestId
          ? { ...t, completedChunks: Math.max(t.completedChunks, p.chunkIndex), totalChunks: p.totalChunks || t.totalChunks }
          : t,
      ));
    },
  },
  {
    on: 'file-upload-complete',
    handle: ({ payload: raw }, ctx) => {
      const p = raw as { requestId: string };
      ctx.uploadChunksByIdRef.current.delete(p.requestId);
      ctx.setTransfers((prev) => prev.map((t) =>
        t.id === p.requestId ? { ...t, completedChunks: t.totalChunks, status: 'done', error: undefined } : t,
      ));
      ctx.requestRemoteList(ctx.remotePath, ctx.showHiddenRemote);
    },
  },
  {
    on: 'file-upload-error',
    handle: ({ payload: raw }, ctx) => {
      const p = raw as { requestId: string; error: string };
      ctx.setTransfers((prev) => prev.map((t) =>
        t.id === p.requestId ? { ...t, status: 'error', error: p.error } : t,
      ));
    },
  },
];

interface FileTransferSheetProps {
  open: boolean;
  docked?: boolean;
  remoteCwd: string;
  onClose: () => void;
  sendJson: (msg: unknown) => void;
  onFileTransferMessage?: (handler: (msg: unknown) => void) => () => void;
  onSendPathToAgent?: (fullPath: string) => void;
  httpBaseUrl?: string;
  httpToken?: string;
}

interface HttpDownloadState {
  streamId: string;
  receivedBytes: number;
  paused: boolean;
  controller: AbortController | null;
}

interface HttpUploadState {
  uploadedBytes: number;
  paused: boolean;
  controller: AbortController | null;
}

const HTTP_PROGRESS_CHUNK_BYTES = 16_384;

function transferProgressChunks(transferredBytes: number, totalBytes: number): number {
  const totalChunks = Math.max(1, Math.ceil(totalBytes / HTTP_PROGRESS_CHUNK_BYTES));
  return Math.max(0, Math.min(totalChunks, Math.ceil(transferredBytes / HTTP_PROGRESS_CHUNK_BYTES)));
}

interface LocalFileEntry {
  name: string;
  type: 'file' | 'directory';
  size: number;
  modified: number;
}

interface MacFsBridge {
  readdir: (dirPath: string) => Promise<{ ok: boolean; path?: string; entries: LocalFileEntry[]; error?: string }>;
  saveFile: (dirPath: string, fileName: string, dataBase64: string) => Promise<{ ok: boolean; path?: string; error?: string }>;
  readFile: (filePath: string) => Promise<{ ok: boolean; dataBase64: string; size: number; error?: string }>;
  mkdir: (dirPath: string) => Promise<{ ok: boolean; error?: string }>;
  getDownloadDir: () => Promise<string>;
  readFileChunk?: (filePath: string, offset: number, length: number) => Promise<{ ok: boolean; data: ArrayBuffer; bytesRead: number; eof: boolean; error?: string }>;
  openWriteFile?: (dirPath: string, fileName: string, options?: { append?: boolean }) => Promise<{ ok: boolean; streamId?: string; path?: string; error?: string }>;
  appendWriteFile?: (streamId: string, data: ArrayBuffer | Uint8Array) => Promise<{ ok: boolean; bytesWritten?: number; size?: number; error?: string }>;
  closeWriteFile?: (streamId: string) => Promise<{ ok: boolean; path?: string; size?: number; error?: string }>;
  abortWriteFile?: (streamId: string) => Promise<{ ok: boolean; error?: string }>;
}

function getMacFs(): MacFsBridge | undefined {
  return (window as unknown as { ztermMac?: { fileSystem?: MacFsBridge } }).ztermMac?.fileSystem;
}

export function FileTransferSheet({
  open,
  remoteCwd,
  onClose,
  sendJson,
  onFileTransferMessage,
  onSendPathToAgent,
  httpBaseUrl,
  httpToken,
}: FileTransferSheetProps) {
const sendJsonRef = useRef(sendJson);
useEffect(() => { sendJsonRef.current = sendJson; }, [sendJson]);
const [notice, setNotice] = useState('');
const [remotePath, setRemotePath] = useState('');
const [remoteEntries, setRemoteEntries] = useState<FileEntry[]>([]);
const [remoteParentPath, setRemoteParentPath] = useState<string | null>(null);
const [remoteLoading, setRemoteLoading] = useState(false);
const [remoteError, setRemoteError] = useState('');
const [showHiddenRemote, setShowHiddenRemote] = useState(false);
const [selectedRemote, setSelectedRemote] = useState<Set<string>>(new Set());
const [localPath, setLocalPath] = useState('');
const [localEntries, setLocalEntries] = useState<LocalFileEntry[]>([]);
const [localLoading, setLocalLoading] = useState(false);
const [localError, setLocalError] = useState('');
const [showHiddenLocal, setShowHiddenLocal] = useState(false);
const [selectedLocal, setSelectedLocal] = useState<Set<string>>(new Set());
const [transfers, setTransfers] = useState<ResumableTransferItem[]>([]);
const [download] = useState(createFileDownloadRuntime);
const activeListRequestRef = useRef<string | null>(null);
const uploadChunksByIdRef = useRef<Map<string, string[]>>(new Map());
const pausedIdsRef = useRef<Set<string>>(new Set());
const httpDownloadStatesRef = useRef<Map<string, HttpDownloadState>>(new Map());
const httpUploadStatesRef = useRef<Map<string, HttpUploadState>>(new Map());
const httpBaseUrlRef = useRef(httpBaseUrl?.trim() || '');
const httpTokenRef = useRef(httpToken?.trim() || undefined);
useEffect(() => { httpBaseUrlRef.current = httpBaseUrl?.trim() || ''; }, [httpBaseUrl]);
useEffect(() => { httpTokenRef.current = httpToken?.trim() || undefined; }, [httpToken]);
const showToast = useCallback((msg: string) => {
    setNotice(msg);
    window.setTimeout(() => setNotice(''), 2400);
  }, []);
const copyPathToClipboard = useCallback((fullPath: string) => {
    const macClip = (window as unknown as { ztermMac?: { clipboard?: { writeText?: (t: string) => Promise<void> } } }).ztermMac?.clipboard;
        if ((macClip?.writeText)) void macClip.writeText(fullPath);
    else void navigator.clipboard?.writeText?.(fullPath).catch(() => {});
    showToast(`已复制路径: ${truncateName(fullPath, 34)}`);
  }, [showToast]);
const requestRemoteList = useCallback((path: string, showHidden: boolean) => {
    const requestId = `flist-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    activeListRequestRef.current = requestId;
    setRemoteLoading(true);
    setRemoteError('');
    const payload: FileListRequestPayload = { requestId, path, showHidden };
    sendJsonRef.current({ type: 'file-list-request', payload });
  }, []);
const loadLocalDir = useCallback(async (dirPath: string, showHidden: boolean) => {
const macFs = getMacFs();
if ((!macFs)) {
setLocalEntries([]);
setLocalError('本机文件系统桥接不可用');
return;
}
return (async () => {
setLocalLoading(true);
setLocalError('');
try {
      const result = await macFs.readdir(dirPath);
            if ((!result.ok)) {
        setLocalEntries([]);
        setLocalError(result.error || '读取本机目录失败');
      }
      else {
                                if ((result.path)) setLocalPath(result.path);
                let entries = result.entries;
                                if ((!showHidden)) entries = entries.filter((e) => !e.name.startsWith('.'));
                entries.sort((a, b) => (a.type !== b.type) ? (a.type === 'directory' ? -1 : 1) : (a.name.localeCompare(b.name)));
                setLocalEntries(entries);
      }
    } catch (err) {
      setLocalEntries([]);
      setLocalError(err instanceof Error ? err.message : String(err));
    } finally {
      setLocalLoading(false);
    }
})();
}, []);
useEffect(() => {
if ((!open)) return undefined;
const initialRemotePath = remoteCwd.trim();
setSelectedRemote(new Set());
setSelectedLocal(new Set());
requestRemoteList(initialRemotePath, showHiddenRemote);
const macFs = getMacFs();
if ((macFs)) void macFs.getDownloadDir()
    .then((dir) => {
      const targetDir = dir || '/';
      setLocalPath(targetDir);
      void loadLocalDir(targetDir, showHiddenLocal);
    })
    .catch(() => {
      setLocalPath('/');
      void loadLocalDir('/', showHiddenLocal);
    });
return undefined;
}, [open]);
useEffect(() => {
if ((open)) return download.dispose;
return undefined;
}, [download, open]);
const showDownloadError = useCallback(({ id, error }: { id: string; error: string }) => {
    setTransfers((prev) => prev.map((t) => t.id === id ? { ...t, status: 'error', error } : t));
  }, []);
const finishDownload = useCallback(async (payload: FileDownloadCompletePayload) => {
const result = download.complete(payload);
if ((!result)) return undefined;
if (('error' in result)) {
showDownloadError(result);
return;
}
return (async () => {
const { id, chunks, fileName, localDir } = result;
const { requestId } = payload;
setTransfers((prev) => prev.map((t) => t.id === id ? { ...t, status: 'saving' } : t));
try {
      const macFs = getMacFs();
            if ((!macFs)) throw new Error('本机文件系统桥接不可用');
      const combined = reassembleDownloadBase64(chunks);
      const targetDir = localDir || await macFs.getDownloadDir();
      if ((!download.isSaving(requestId))) { return; }
      const saved = await macFs.saveFile(targetDir, fileName, combined);
            if ((!saved.ok)) throw new Error(saved.error || '保存本地文件失败');
      if ((!download.saved(requestId))) { return; }
      setTransfers((prev) => prev.map((t) =>
        t.id === id ? { ...t, completedChunks: t.totalChunks, status: 'done', error: undefined } : t,
      ));
            if ((!localPath || targetDir === localPath)) void loadLocalDir(targetDir, showHiddenLocal);
      showToast(`已下载: ${fileName}`);
    } catch (err) {
      const error = download.fail(requestId, err instanceof Error ? err.message : String(err), 'saving');
            if ((error)) showDownloadError(error);
    }
})();
}, [download, localPath, showHiddenLocal, loadLocalDir, showToast, showDownloadError]);
useEffect(() => {
if ((!open || !onFileTransferMessage)) return undefined;
const dispatchCtx: MacFileTransferDispatchContext = {
      activeListRequestRef, uploadChunksByIdRef, download, remotePath, showHiddenRemote,
      setRemotePath, setRemoteParentPath, setRemoteEntries, setRemoteError, setRemoteLoading,
      setTransfers, showDownloadError, finishDownload, requestRemoteList,
    };
return onFileTransferMessage((msg: unknown) => {
const m = msg as { type?: string; payload?: Record<string, unknown> };
if ((!m?.type || !m.payload)) return undefined;
evaluateFrameDispatchTable(
        MAC_FILE_TRANSFER_FRAME_DISPATCH_TABLE,
        { type: m.type, payload: m.payload },
        dispatchCtx,
      );
return undefined;
});
}, [open, onFileTransferMessage, download, finishDownload, remotePath, showHiddenRemote, requestRemoteList, showDownloadError]);
const pumpUploadChunks = useCallback(async (item: ResumableTransferItem, startChunkIndex: number) => {
const chunks = uploadChunksByIdRef.current.get(item.id);
return (!chunks) ? undefined : (async () => {
pausedIdsRef.current.delete(item.id);
const startPayload: FileUploadStartPayload = {
      requestId: item.id,
      targetDir: item.remotePath,
      fileName: item.fileName,
      fileSize: item.totalBytes,
      chunkCount: chunks.length,
      resume: startChunkIndex > 0,
    };
sendJsonRef.current({ type: 'file-upload-start', payload: startPayload });
for (let i = startChunkIndex; i < chunks.length; i += 1) {
      if ((pausedIdsRef.current.has(item.id))) {
        setTransfers((prev) => prev.map((t) =>
          t.id === item.id ? { ...t, completedChunks: i, status: 'paused' } : t,
        ));
        return;
      }
      sendJsonRef.current({
        type: 'file-upload-chunk',
        payload: { requestId: item.id, chunkIndex: i, dataBase64: chunks[i]! } as FileUploadChunkPayload,
      });
      setTransfers((prev) => prev.map((t) =>
        t.id === item.id ? { ...t, completedChunks: i + 1, status: 'transferring' } : t,
      ));
      // Yield every 4 chunks so pause button remains responsive
      if ((i % 4 === 3)) await new Promise((r) => window.setTimeout(r, 8));
    }
sendJsonRef.current({ type: 'file-upload-end', payload: { requestId: item.id } as FileUploadEndPayload });
})();
}, []);
const supportsHttpDownload = useCallback(() => {
  const fs = getMacFs();
  return Boolean(
    httpBaseUrlRef.current
    && typeof fetch === 'function'
    && fs?.openWriteFile
    && fs?.appendWriteFile
    && fs?.closeWriteFile,
  );
}, []);
const supportsHttpUpload = useCallback(() => {
  const fs = getMacFs();
  return Boolean(httpBaseUrlRef.current && typeof fetch === 'function' && fs?.readFileChunk);
}, []);
const updateTransferHttpProgress = useCallback((id: string, transferredBytes: number, totalBytes: number) => {
  setTransfers((prev) => prev.map((t) => t.id === id
    ? {
        ...t,
        totalChunks: Math.max(1, Math.ceil(totalBytes / HTTP_PROGRESS_CHUNK_BYTES)),
        completedChunks: transferProgressChunks(transferredBytes, totalBytes),
        status: t.status === 'paused' ? 'paused' : 'transferring',
      }
    : t));
}, []);
const runHttpDownload = useCallback(async (item: ResumableTransferItem): Promise<boolean> => {
  const macFs = getMacFs();
  const baseUrl = httpBaseUrlRef.current;
  if (!baseUrl || typeof fetch !== 'function' || !macFs?.openWriteFile || !macFs.appendWriteFile || !macFs.closeWriteFile) {
    return false;
  }
  let state = httpDownloadStatesRef.current.get(item.id);
  if (!state) {
    try {
      const opened = await macFs.openWriteFile(item.localDir, item.fileName);
      if (!opened.ok || !opened.streamId) throw new Error(opened.error || '无法创建本地下载文件');
      state = { streamId: opened.streamId, receivedBytes: 0, paused: false, controller: null };
      httpDownloadStatesRef.current.set(item.id, state);
    } catch {
      return false;
    }
  }
  const streamState = state;
  const controller = new AbortController();
  streamState.controller = controller;
  streamState.paused = false;
  try {
    await streamFileDownloadOverHttp({
      baseUrl,
      token: httpTokenRef.current,
      remotePath: item.remotePath,
      expectedBytes: item.totalBytes,
      startOffset: streamState.receivedBytes,
      maxRetries: 2,
      signal: controller.signal,
      onChunk: async (chunk) => {
        const appended = await macFs.appendWriteFile!(streamState.streamId, chunk);
        if (!appended.ok) throw new Error(appended.error || '写入本地文件失败');
        streamState.receivedBytes += chunk.byteLength;
        updateTransferHttpProgress(item.id, streamState.receivedBytes, item.totalBytes);
      },
    });
    if (streamState.paused) return true;
    const closed = await macFs.closeWriteFile(streamState.streamId);
    httpDownloadStatesRef.current.delete(item.id);
    if (!closed.ok) throw new Error(closed.error || '保存本地文件失败');
    const totalChunks = Math.max(1, Math.ceil(item.totalBytes / HTTP_PROGRESS_CHUNK_BYTES));
    setTransfers((prev) => prev.map((t) => (t.id === item.id
      ? { ...t, totalChunks, completedChunks: totalChunks, status: 'done', error: undefined }
      : t)));
    if (!localPath || item.localDir === localPath) void loadLocalDir(item.localDir, showHiddenLocal);
    showToast(`已下载: ${item.fileName}`);
    return true;
  } catch {
    if (streamState.paused) return true;
    httpDownloadStatesRef.current.delete(item.id);
    await macFs.abortWriteFile?.(streamState.streamId).catch(() => undefined);
    return false;
  }
}, [loadLocalDir, localPath, showHiddenLocal, showToast, updateTransferHttpProgress]);
const runHttpUpload = useCallback(async (item: ResumableTransferItem, fullLocalPath: string): Promise<boolean> => {
  const macFs = getMacFs();
  const baseUrl = httpBaseUrlRef.current;
  if (!baseUrl || typeof fetch !== 'function' || !macFs?.readFileChunk) {
    return false;
  }
  let state = httpUploadStatesRef.current.get(item.id);
  if (!state) {
    state = { uploadedBytes: 0, paused: false, controller: null };
    httpUploadStatesRef.current.set(item.id, state);
  }
  const uploadState = state;
  const controller = new AbortController();
  uploadState.controller = controller;
  uploadState.paused = false;
  try {
    await streamFileUploadOverHttp({
      baseUrl,
      token: httpTokenRef.current,
      requestId: item.id,
      fileName: item.fileName,
      targetDir: item.remotePath,
      totalBytes: item.totalBytes,
      startOffset: uploadState.uploadedBytes,
      maxRetries: 2,
      signal: controller.signal,
      readChunk: async (offset, length) => {
        const read = await macFs.readFileChunk!(fullLocalPath, offset, length);
        if (!read.ok) throw new Error(read.error || '读取本地文件失败');
        return read.data;
      },
      onProgress: ({ transferredBytes }) => {
        uploadState.uploadedBytes = transferredBytes;
        updateTransferHttpProgress(item.id, transferredBytes, item.totalBytes);
      },
    });
    if (uploadState.paused) return true;
    httpUploadStatesRef.current.delete(item.id);
    const totalChunks = Math.max(1, Math.ceil(item.totalBytes / HTTP_PROGRESS_CHUNK_BYTES));
    setTransfers((prev) => prev.map((t) => (t.id === item.id
      ? { ...t, totalChunks, completedChunks: totalChunks, status: 'done', error: undefined }
      : t)));
    requestRemoteList(remotePath, showHiddenRemote);
    showToast(`已上传: ${item.fileName}`);
    return true;
  } catch {
    if (uploadState.paused) return true;
    httpUploadStatesRef.current.delete(item.id);
    return false;
  }
}, [remotePath, showHiddenRemote, requestRemoteList, showToast, updateTransferHttpProgress]);
const runLegacyUpload = useCallback(async (
  liveEntry: LocalFileEntry,
  fullLocalPath: string,
  targetDir: string,
  existingItem?: ResumableTransferItem,
) => {
  const macFs = getMacFs();
  const requestId = existingItem?.id || `ful-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  try {
    if (!macFs) throw new Error('本机文件系统桥接不可用');
    const readResult = await macFs.readFile(fullLocalPath);
    if (!readResult.ok) throw new Error(readResult.error || '读取本地文件失败');
    const chunks = sliceBase64UploadChunks(readResult.dataBase64);
    uploadChunksByIdRef.current.set(requestId, chunks);
    const item: ResumableTransferItem = {
      id: requestId,
      fileName: liveEntry.name,
      direction: 'upload',
      remotePath: targetDir,
      localDir: localPath,
      totalBytes: liveEntry.size,
      totalChunks: chunks.length,
      completedChunks: 0,
      status: 'transferring',
    };
    if (existingItem) {
      setTransfers((prev) => prev.map((t) => (t.id === requestId
        ? { ...t, totalChunks: chunks.length, completedChunks: 0, status: 'transferring', error: undefined }
        : t)));
    } else {
      setTransfers((prev) => [item, ...prev]);
    }
    await pumpUploadChunks(item, 0);
  } catch (err) {
    const errorItem: ResumableTransferItem = {
      id: requestId,
      fileName: liveEntry.name,
      direction: 'upload',
      remotePath: targetDir,
      localDir: localPath,
      totalBytes: liveEntry.size,
      totalChunks: existingItem?.totalChunks || 1,
      completedChunks: 0,
      status: 'error',
      error: err instanceof Error ? err.message : String(err),
    };
    setTransfers((prev) => (existingItem
      ? prev.map((t) => (t.id === requestId ? { ...t, status: 'error', error: errorItem.error } : t))
      : [errorItem, ...prev]));
  }
}, [localPath, pumpUploadChunks]);
const handleDownloadSelected = useCallback(() => {
if ((selectedRemote.size === 0)) return undefined;
const useHttp = supportsHttpDownload();
__policyT1: for (const name of selectedRemote) {
      const entry = remoteEntries.find((e) => e.name === name);
      if ((!entry || entry.type !== 'file')) { continue __policyT1; }
      const liveEntry = entry!;
      const requestId = `fdl-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      const remoteFilePath = remotePath === '/' ? `/${name}` : `${remotePath}/${name}`;
      const item: ResumableTransferItem = {
        id: requestId,
        fileName: name,
        direction: 'download',
        remotePath: remoteFilePath,
        localDir: localPath,
        totalBytes: liveEntry.size,
        totalChunks: Math.max(1, Math.ceil(liveEntry.size / 16_384)),
        completedChunks: 0,
        status: 'transferring',
      };
      setTransfers((prev) => [item, ...prev]);
      if (useHttp) {
        void runHttpDownload(item).then((ok) => {
          if (!ok) sendJsonRef.current({ type: 'file-download-request', payload: download.start(item) });
        });
      } else {
        sendJsonRef.current({ type: 'file-download-request', payload: download.start(item) });
      }
    }
setSelectedRemote(new Set());
return undefined;
}, [download, runHttpDownload, selectedRemote, remoteEntries, remotePath, localPath, supportsHttpDownload]);
const handleUploadSelected = useCallback(async () => {
const macFs = getMacFs();
return (!macFs || selectedLocal.size === 0) ? undefined : (async () => {
const targetDir = remotePath.trim();
if ((!targetDir)) {
showToast('远端目录尚未就绪');
return;
}
return (async () => {
const names = Array.from(selectedLocal);
setSelectedLocal(new Set());
const useHttp = supportsHttpUpload();
__policyT2: for (const name of names) {
      const entry = localEntries.find((e) => e.name === name);
      if ((!entry || entry.type !== 'file')) { continue __policyT2; }
      const liveEntry = entry!;
      const fullLocalPath = localPath === '/' ? `/${name}` : `${localPath}/${name}`;
      if (useHttp) {
        const requestId = `ful-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
        const item: ResumableTransferItem = {
          id: requestId,
          fileName: name,
          direction: 'upload',
          remotePath: targetDir,
          localDir: localPath,
          totalBytes: liveEntry.size,
          totalChunks: Math.max(1, Math.ceil(liveEntry.size / HTTP_PROGRESS_CHUNK_BYTES)),
          completedChunks: 0,
          status: 'transferring',
        };
        setTransfers((prev) => [item, ...prev]);
        void runHttpUpload(item, fullLocalPath).then((ok) => {
          if (!ok) void runLegacyUpload(liveEntry, fullLocalPath, targetDir, item);
        });
      } else {
        await runLegacyUpload(liveEntry, fullLocalPath, targetDir);
      }
    }
})();
})();
}, [selectedLocal, localEntries, localPath, remotePath, runHttpUpload, runLegacyUpload, showToast, supportsHttpUpload]);
const handlePauseTransfer = useCallback((item: ResumableTransferItem) => {
    const httpDownload = httpDownloadStatesRef.current.get(item.id);
    if (httpDownload) {
      httpDownload.paused = true;
      httpDownload.controller?.abort();
      setTransfers((prev) => prev.map((t) => (t.id === item.id ? { ...t, status: 'paused' } : t)));
      return;
    }
    const httpUpload = httpUploadStatesRef.current.get(item.id);
    if (item.direction === 'upload' && httpUpload) {
      httpUpload.paused = true;
      httpUpload.controller?.abort();
      setTransfers((prev) => prev.map((t) => (t.id === item.id ? { ...t, status: 'paused' } : t)));
      return;
    }
    for (const __policyCond2 of [(item.direction === 'download')]) { if (__policyCond2) if ((!download.pause(item.id))) { return; } for (let __policyElse2 = __policyCond2 ? 0 : 1; __policyElse2-- > 0;) pausedIdsRef.current.add(item.id); }
    setTransfers((prev) => prev.map((t) => (t.id === item.id ? { ...t, status: 'paused' } : t)));
  }, [download]);
const handleResumeTransfer = useCallback((item: ResumableTransferItem) => {
if ((item.direction === 'upload')) {
const httpUpload = httpUploadStatesRef.current.get(item.id);
if (httpUpload) {
  httpUpload.paused = false;
  setTransfers((prev) => prev.map((t) => (t.id === item.id ? { ...t, status: 'transferring', error: undefined } : t)));
  const fullLocalPath = item.localDir === '/' ? `/${item.fileName}` : `${item.localDir}/${item.fileName}`;
  const liveEntry: LocalFileEntry = { name: item.fileName, type: 'file', size: item.totalBytes, modified: 0 };
  void runHttpUpload(item, fullLocalPath).then((ok) => {
    if (!ok) void runLegacyUpload(liveEntry, fullLocalPath, item.remotePath, item);
  });
  return;
}
pausedIdsRef.current.delete(item.id);
setTransfers((prev) => prev.map((t) => (t.id === item.id ? { ...t, status: 'transferring', error: undefined } : t)));
void pumpUploadChunks(item, item.completedChunks);
return;
}
const httpDownload = httpDownloadStatesRef.current.get(item.id);
if (httpDownload) {
  httpDownload.paused = false;
  setTransfers((prev) => prev.map((t) => (t.id === item.id ? { ...t, status: 'transferring', error: undefined } : t)));
  void runHttpDownload(item).then((ok) => {
    if (!ok) {
      const fallbackItem: ResumableTransferItem = { ...item, completedChunks: 0 };
      const payload = download.start(fallbackItem);
      sendJsonRef.current({ type: 'file-download-request', payload });
    }
  });
  return;
}
void download.resume(item.id).then((payload) => {
if ((!payload)) return undefined;
setTransfers((prev) => prev.map((t) =>
        t.id === item.id ? { ...t, completedChunks: payload.startChunkIndex ?? 0, status: 'transferring', error: undefined } : t,
      ));
sendJsonRef.current({ type: 'file-download-request', payload });
return undefined;
}).catch((error) => {
      showDownloadError({ id: item.id, error: error instanceof Error ? error.message : String(error) });
    });
return undefined;
}, [download, pumpUploadChunks, runHttpDownload, runHttpUpload, runLegacyUpload, showDownloadError]);
if ((!open)) return null;
const localParent = resolveParentDirectoryPath(localPath);
return (
    <div
      data-testid="mac-unified-file-transfer-modal"
      onClick={onClose}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 1450,
        background: 'rgba(2, 6, 23, 0.72)',
        display: 'grid',
        placeItems: 'center',
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          width: 780,
          maxWidth: '94vw',
          height: '86vh',
          background: '#0f172a',
          border: '1px solid rgba(148, 163, 184, 0.28)',
          borderRadius: 14,
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
          color: '#f1f5f9',
          boxShadow: '0 24px 64px rgba(0,0,0,0.75)',
        }}
      >
        {/* Header */}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '10px 14px', borderBottom: '1px solid rgba(255,255,255,0.1)', background: '#111827' }}>
          <div style={{ fontSize: 14, fontWeight: 600, display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <MinimalIcon name="file-transfer" size={16} /> 文件浏览与双向传输（支持断点续传）
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            {notice ? <span style={{ fontSize: 12, color: '#60a5fa' }}>{notice}</span> : null}
            <button type="button" className="mac-secondary-button" onClick={onClose} style={{ minHeight: 26, padding: '0 10px', fontSize: 12 }}>
              关闭
            </button>
          </div>
        </div>

        {/* TOP PANE: REMOTE FILES */}
        <div data-testid="mac-file-remote-pane" style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', borderBottom: '1px solid rgba(255,255,255,0.1)' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '6px 12px', background: 'rgba(30,41,59,0.7)', fontSize: 12 }}>
            <span style={{ fontWeight: 600, color: '#93c5fd' }}>远端文件</span>
            <span style={{ flex: 1, color: '#cbd5e1', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {remotePath || '加载中…'}
            </span>
            <button type="button" className="mac-secondary-button" style={{ minHeight: 24, padding: '0 8px', fontSize: 11 }} disabled={!remoteParentPath} onClick={() => remoteParentPath && requestRemoteList(remoteParentPath, showHiddenRemote)}>
              ↑ 上级
            </button>
            <button type="button" className="mac-secondary-button" style={{ minHeight: 24, padding: '0 8px', fontSize: 11 }} onClick={() => requestRemoteList('~', showHiddenRemote)}>
              ~ 主目录
            </button>
            <button type="button" className="mac-secondary-button" style={{ minHeight: 24, padding: '0 8px', fontSize: 11 }} onClick={() => requestRemoteList(remotePath, showHiddenRemote)}>
              刷新
            </button>
            <button type="button" className="mac-secondary-button" style={{ minHeight: 24, padding: '0 8px', fontSize: 11 }} onClick={() => { const next = !showHiddenRemote; setShowHiddenRemote(next); requestRemoteList(remotePath, next); }}>
              {showHiddenRemote ? '隐藏点文件' : '显示点文件'}
            </button>
          </div>
          <div style={{ flex: 1, overflowY: 'auto', padding: '4px 8px' }}>
            {remoteLoading ? <div style={{ padding: 14, color: '#94a3b8', fontSize: 12 }}>正在读取远端目录…</div> : null}
            {!remoteLoading && remoteError ? <div style={{ padding: 14, color: '#fca5a5', fontSize: 12 }}>{remoteError}</div> : null}
            {!remoteLoading && !remoteError && remoteEntries.length === 0 ? <div style={{ padding: 14, color: '#94a3b8', fontSize: 12 }}>目录为空</div> : null}
            {remoteEntries.map((entry) => {
              const isDir = entry.type === 'directory';
              const fullPath = remotePath === '/' ? `/${entry.name}` : `${remotePath}/${entry.name}`;
              const checked = selectedRemote.has(entry.name);
              return (
                <div
                  key={entry.name}
                  onDoubleClick={() => {                   if ((isDir)) requestRemoteList(fullPath, showHiddenRemote); }}
                  onClick={() => {
                                        if ((isDir)) requestRemoteList(fullPath, showHiddenRemote);
                    else setSelectedRemote((prev) => {
                        const next = new Set(prev);
                                                if ((next.has(entry.name))) next.delete(entry.name);
                        else next.add(entry.name);
                        return next;
                      });
                  }}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 8,
                    padding: '5px 8px',
                    borderRadius: 6,
                    cursor: 'pointer',
                    fontSize: 12,
                    background: checked ? 'rgba(59,130,246,0.2)' : 'transparent',
                  }}
                >
                  {isDir ? <MinimalIcon name="folder" size={15} style={{ color: '#94a3b8' }} /> : <input type="checkbox" checked={checked} readOnly />}
                  <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{entry.name}</span>
                  <span style={{ color: '#94a3b8', fontSize: 11 }}>{isDir ? '' : formatBytes(entry.size)}</span>
                  <button type="button" className="mac-secondary-button" title="复制远端路径" style={{ minHeight: 22, padding: '0 6px', fontSize: 11, display: 'inline-flex', alignItems: 'center' }} onClick={(e) => { e.stopPropagation(); copyPathToClipboard(fullPath); }}>
                    <MinimalIcon name="copy" size={12} />
                  </button>
                  {onSendPathToAgent ? (
                    <button type="button" className="mac-secondary-button" title="发送路径给 Agent" style={{ minHeight: 22, padding: '0 6px', fontSize: 11, display: 'inline-flex', alignItems: 'center' }} onClick={(e) => { e.stopPropagation(); onSendPathToAgent(fullPath); }}>
                      <MinimalIcon name="bolt" size={12} />
                    </button>
                  ) : null}
                </div>
              );
            })}
          </div>
        </div>

        {/* MIDDLE ACTION BAR: UPLOAD / DOWNLOAD + RESUMABLE QUEUE */}
        <div
          data-testid="mac-file-transfer-action-bar"
          style={{
            padding: '8px 12px',
            background: '#111827',
            borderBottom: '1px solid rgba(255,255,255,0.1)',
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 12 }}>
            <button
              type="button"
              className="mac-primary-button"
              data-testid="mac-file-upload-btn"
              disabled={selectedLocal.size === 0 || !remotePath}
              onClick={() => void handleUploadSelected()}
              style={{ minHeight: 30, fontSize: 12, opacity: selectedLocal.size === 0 ? 0.5 : 1 }}
            >
              ↑ 传到远端 ({selectedLocal.size})
            </button>
            <button
              type="button"
              className="mac-primary-button"
              data-testid="mac-file-download-btn"
              disabled={selectedRemote.size === 0 || !localPath}
              onClick={handleDownloadSelected}
              style={{ minHeight: 30, fontSize: 12, opacity: selectedRemote.size === 0 ? 0.5 : 1 }}
            >
              ↓ 拉到本地 ({selectedRemote.size})
            </button>
          </div>

          {transfers.length > 0 ? (
            <div style={{ maxHeight: 110, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 4 }}>
              {transfers.map((t) => {
                const pct = computeTransferPercent(t);
                const view = projectTransferRowView({
                  id: t.id,
                  direction: t.direction,
                  totalBytes: t.totalBytes,
                  bytesTransferred: Math.round((pct / 100) * t.totalBytes),
                  status: t.status,
                  error: t.error,
                });
                const statusText = t.status === 'done'
                  ? '完成'
                  : t.status === 'paused'
                    ? `${view.statusLabel} ${pct}%`
                    : t.status === 'error'
                      ? `中断: ${t.error || '错误'}`
                      : `${pct}%`;
                return (
                  <div
                    key={t.id}
                    data-testid={`mac-transfer-row-${t.id}`}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 8,
                      padding: '4px 8px',
                      borderRadius: 6,
                      background: 'rgba(255,255,255,0.04)',
                      fontSize: 11,
                    }}
                  >
                    <span>{t.direction === 'upload' ? '↑' : '↓'}</span>
                    <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{t.fileName}</span>
                    <span style={{ color: MAC_TRANSFER_TONE_COLOR[view.tone] }}>
                      {statusText}
                    </span>
                    {view.canPause ? (
                      <button type="button" className="mac-secondary-button" style={{ minHeight: 22, padding: '0 6px', fontSize: 11 }} onClick={() => handlePauseTransfer(t)}>
                        ⏸ 暂停
                      </button>
                    ) : null}
                    {(view.canResume || view.canRetry) ? (
                      <button type="button" className="mac-primary-button" style={{ minHeight: 22, padding: '0 8px', fontSize: 11 }} onClick={() => handleResumeTransfer(t)}>
                        ▶ 断点续传
                      </button>
                    ) : null}
                  </div>
                );
              })}
            </div>
          ) : null}
        </div>

        {/* BOTTOM PANE: LOCAL FILES */}
        <div data-testid="mac-file-local-pane" style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '6px 12px', background: 'rgba(30,41,59,0.7)', fontSize: 12 }}>
            <span style={{ fontWeight: 600, color: '#86efac' }}>本地文件</span>
            <span style={{ flex: 1, color: '#cbd5e1', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {localPath || '加载中…'}
            </span>
            <button type="button" className="mac-secondary-button" style={{ minHeight: 24, padding: '0 8px', fontSize: 11 }} disabled={!localParent} onClick={() => localParent && void loadLocalDir(localParent, showHiddenLocal)}>
              ↑ 上级
            </button>
            <button type="button" className="mac-secondary-button" style={{ minHeight: 24, padding: '0 8px', fontSize: 11 }} onClick={() => { void getMacFs()?.getDownloadDir().then((d) => {             if ((d)) {
              setLocalPath(d);
              void loadLocalDir(d, showHiddenLocal);
            } }); }}>
              ⬇ Downloads
            </button>
            <button type="button" className="mac-secondary-button" style={{ minHeight: 24, padding: '0 8px', fontSize: 11 }} onClick={() => void loadLocalDir(localPath, showHiddenLocal)}>
              刷新
            </button>
            <button type="button" className="mac-secondary-button" style={{ minHeight: 24, padding: '0 8px', fontSize: 11 }} onClick={() => { const next = !showHiddenLocal; setShowHiddenLocal(next); void loadLocalDir(localPath, next); }}>
              {showHiddenLocal ? '隐藏点文件' : '显示点文件'}
            </button>
          </div>
          <div style={{ flex: 1, overflowY: 'auto', padding: '4px 8px' }}>
            {localLoading ? <div style={{ padding: 14, color: '#94a3b8', fontSize: 12 }}>正在读取本地目录…</div> : null}
            {!localLoading && localError ? <div style={{ padding: 14, color: '#fca5a5', fontSize: 12 }}>{localError}</div> : null}
            {!localLoading && !localError && localEntries.length === 0 ? <div style={{ padding: 14, color: '#94a3b8', fontSize: 12 }}>目录为空</div> : null}
            {localEntries.map((entry) => {
              const isDir = entry.type === 'directory';
              const fullPath = localPath === '/' ? `/${entry.name}` : `${localPath}/${entry.name}`;
              const checked = selectedLocal.has(entry.name);
              return (
                <div
                  key={entry.name}
                  onDoubleClick={() => {                   if ((isDir)) {
                    setLocalPath(fullPath);
                    void loadLocalDir(fullPath, showHiddenLocal);
                  } }}
                  onClick={() => {
                                        if ((isDir)) {
                      setLocalPath(fullPath);
                      void loadLocalDir(fullPath, showHiddenLocal);
                    }
                    else setSelectedLocal((prev) => {
                        const next = new Set(prev);
                                                if ((next.has(entry.name))) next.delete(entry.name);
                        else next.add(entry.name);
                        return next;
                      });
                  }}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 8,
                    padding: '5px 8px',
                    borderRadius: 6,
                    cursor: 'pointer',
                    fontSize: 12,
                    background: checked ? 'rgba(34,197,94,0.18)' : 'transparent',
                  }}
                >
                  {isDir ? <MinimalIcon name="folder" size={15} style={{ color: '#94a3b8' }} /> : <input type="checkbox" checked={checked} readOnly />}
                  <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{entry.name}</span>
                  <span style={{ color: '#94a3b8', fontSize: 11 }}>{isDir ? '' : formatBytes(entry.size)}</span>
                  <button type="button" className="mac-secondary-button" title="复制本地路径" style={{ minHeight: 22, padding: '0 6px', fontSize: 11, display: 'inline-flex', alignItems: 'center' }} onClick={(e) => { e.stopPropagation(); copyPathToClipboard(fullPath); }}>
                    <MinimalIcon name="copy" size={12} />
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}
