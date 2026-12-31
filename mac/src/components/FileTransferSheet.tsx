import { useCallback, useEffect, useRef, useState } from 'react';
import {
  computeTransferPercent,
  createFileDownloadRuntime,
  evaluateFrameDispatchTable,
  formatTransferBytes as formatBytes,
  projectTransferRowView,
  reassembleDownloadBase64,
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
  type Host,
  type ResumableTransferItem,
  type UiTone,
} from '@zterm/shared';
import { MinimalIcon } from './MinimalIcon';
import { TargetDeviceCapsuleBar } from './TargetDeviceCapsuleBar';
import { formatFileHubTargetPayload } from '../app/file-hub/target-device-storage';
import {
  joinPosixPath as joinPosix,
  uint8ToBase64Chunked as uint8ToBase64,
} from '../app/file-hub/mac-remote-file-hub-client';

const MAC_TRANSFER_TONE_COLOR: Readonly<Record<UiTone, string>> = {
  neutral: '#94a3b8',
  info: '#93c5fd',
  success: '#86efac',
  warning: '#fcd34d',
  danger: '#fca5a5',
};

const HTTP_PROGRESS_CHUNK_BYTES = 16_384;

function transferProgressChunks(transferredBytes: number, totalBytes: number): number {
  const totalChunks = Math.max(1, Math.ceil(totalBytes / HTTP_PROGRESS_CHUNK_BYTES));
  return Math.max(0, Math.min(totalChunks, Math.ceil(transferredBytes / HTTP_PROGRESS_CHUNK_BYTES)));
}

interface DownloadToastState {
  readonly message: string;
  readonly localPath?: string;
}

interface PendingFolderScan {
  readonly rootLocalDir: string;
  readonly remoteDir: string;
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

interface MacFileTransferDispatchContext {
  readonly activeListRequestRef: React.MutableRefObject<string | null>;
  readonly folderScanRequestsRef: React.MutableRefObject<Map<string, PendingFolderScan>>;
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
  readonly handleFolderScanResponse: (scan: PendingFolderScan, payload: FileListResponsePayload) => void;
  readonly showToast: (msg: string, localPath?: string) => void;
}

interface MacFileTransferWireFrame {
  readonly type: string;
  readonly payload: Record<string, unknown>;
}

function withOptionalPrefixSha256<T extends object>(
  raw: Record<string, unknown>,
  base: T,
): T & { prefixSha256?: string } {
  return typeof raw.prefixSha256 === 'string'
    ? { ...base, prefixSha256: raw.prefixSha256 }
    : base;
}

function asFileListResponse(raw: Record<string, unknown>): FileListResponsePayload | null {
  return typeof raw.requestId === 'string'
    && typeof raw.path === 'string'
    && Array.isArray(raw.entries)
    ? {
        requestId: raw.requestId,
        path: raw.path,
        parentPath: typeof raw.parentPath === 'string' ? raw.parentPath : null,
        entries: raw.entries as FileEntry[],
      }
    : null;
}

function parseDownloadPayload(
  kind: 'chunk',
  raw: Record<string, unknown>,
): FileDownloadChunkPayload | null;
function parseDownloadPayload(
  kind: 'complete',
  raw: Record<string, unknown>,
): FileDownloadCompletePayload | null;
function parseDownloadPayload(
  kind: 'chunk' | 'complete',
  raw: Record<string, unknown>,
): FileDownloadChunkPayload | FileDownloadCompletePayload | null {
  if (typeof raw.requestId !== 'string' || typeof raw.fileName !== 'string') return null;
  if (kind === 'chunk') {
    if (typeof raw.chunkIndex !== 'number' || typeof raw.totalChunks !== 'number' || typeof raw.dataBase64 !== 'string') {
      return null;
    }
    return withOptionalPrefixSha256(raw, {
      requestId: raw.requestId,
      chunkIndex: raw.chunkIndex,
      totalChunks: raw.totalChunks,
      fileName: raw.fileName,
      dataBase64: raw.dataBase64,
    });
  }
  if (typeof raw.totalBytes !== 'number') return null;
  return withOptionalPrefixSha256(raw, {
    requestId: raw.requestId,
    fileName: raw.fileName,
    totalBytes: raw.totalBytes,
  });
}

const MAC_FILE_TRANSFER_FRAME_DISPATCH_TABLE: readonly FrameDispatchRow<
  MacFileTransferWireFrame,
  MacFileTransferDispatchContext,
  void
>[] = [
  {
    on: 'file-list-response',
    handle: ({ payload: raw }, ctx) => {
      const p = asFileListResponse(raw);
      if (!p) return;
      const folderScan = ctx.folderScanRequestsRef.current.get(p.requestId);
      if (folderScan) {
        ctx.folderScanRequestsRef.current.delete(p.requestId);
        ctx.handleFolderScanResponse(folderScan, p);
        return;
      }
      if (ctx.activeListRequestRef.current && ctx.activeListRequestRef.current !== p.requestId) return;
      ctx.activeListRequestRef.current = null;
      ctx.setRemotePath(p.path);
      ctx.setRemoteParentPath(p.parentPath);
      ctx.setRemoteEntries(p.entries);
      ctx.setRemoteError('');
      ctx.setRemoteLoading(false);
    },
  },
  {
    on: 'file-list-error',
    handle: ({ payload: raw }, ctx) => {
      const p = raw as { requestId?: string; error?: string };
      const scanReqId = typeof p.requestId === 'string' ? p.requestId : '';
      if (scanReqId && ctx.folderScanRequestsRef.current.has(scanReqId)) {
        ctx.folderScanRequestsRef.current.delete(scanReqId);
        ctx.showToast(p.error || '递归读取目录失败');
        return;
      }
      ctx.activeListRequestRef.current = null;
      ctx.setRemoteError(p.error || '读取远端目录失败');
      ctx.setRemoteLoading(false);
    },
  },
  {
    on: 'file-download-chunk',
    handle: ({ payload: raw }, ctx) => {
      const chunk = parseDownloadPayload('chunk', raw);
      if (!chunk) return;
      const result = ctx.download.receive(chunk);
      if (!result) return;
      if ('error' in result) {
        ctx.showDownloadError(result);
        return;
      }
      ctx.setTransfers((prev) => prev.map((t) =>
        t.id === result.id ? { ...t, totalChunks: result.totalChunks, completedChunks: result.completedChunks } : t,
      ));
    },
  },
  {
    on: 'file-download-complete',
    handle: ({ payload: raw }, ctx) => {
      const complete = parseDownloadPayload('complete', raw);
      if (!complete) return;
      void ctx.finishDownload(complete);
    },
  },
  {
    on: 'file-download-error',
    handle: ({ payload: raw }, ctx) => {
      const p = raw as { requestId: string; error: string };
      const error = ctx.download.fail(p.requestId, p.error);
      if (error) ctx.showDownloadError(error);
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
  {
    on: 'file-hub-push-remote-response',
    handle: ({ payload: raw }, ctx) => {
      const p = raw as { ok?: boolean; item?: { fileName?: string }; error?: string };
      ctx.showToast(
        p.ok
          ? `已转存到中转站：${p.item?.fileName || '文件'}`
          : `转存中转站失败：${p.error || '未知错误'}`,
      );
    },
  },
  {
    on: 'file-open-response',
    handle: ({ payload: raw }, ctx) => {
      const p = raw as { ok?: boolean; mode?: 'opened' | 'revealed'; path?: string; error?: string };
      ctx.showToast(
        !p.ok
          ? `远端打开失败：${p.error || '未知错误'}`
          : p.mode === 'revealed'
            ? `已自动改为远端目录定位：${p.path || ''}`
            : `已在远端打开：${p.path || ''}`,
      );
    },
  },
];

export interface FileTransferSheetProps {
  open: boolean;
  docked?: boolean;
  remoteCwd: string;
  onClose: () => void;
  sendJson: (msg: unknown) => void;
  onFileTransferMessage?: (handler: (msg: unknown) => void) => () => void;
  onSendPathToAgent?: (fullPath: string) => void;
  httpBaseUrl?: string;
  httpToken?: string;
  hosts?: readonly Host[];
  activeHostId?: string | null;
  onSelectHost?: (hostId: string) => void;
  hubShareDir?: string | null;
  onNavigateHubDir?: () => void;
}

interface MacFsBridge {
  saveFile: (
    dirPath: string,
    fileName: string,
    dataBase64: string,
    options?: { avoidOverwrite?: boolean },
  ) => Promise<{ ok: boolean; path?: string; error?: string }>;
  readFile: (filePath: string) => Promise<{ ok: boolean; dataBase64: string; size: number; error?: string }>;
  mkdir: (dirPath: string) => Promise<{ ok: boolean; error?: string }>;
  getDownloadDir: () => Promise<string>;
  selectUploadEntries?: () => Promise<{
    ok: boolean;
    entries: Array<{ localPath: string; relativePath: string; fileName: string; size: number }>;
    canceled?: boolean;
    error?: string;
  }>;
  enumerateUploadEntries?: (paths: string[]) => Promise<{
    ok: boolean;
    entries: Array<{ localPath: string; relativePath: string; fileName: string; size: number }>;
    error?: string;
  }>;
  readFileChunk?: (filePath: string, offset: number, length: number) => Promise<{ ok: boolean; data: ArrayBuffer; bytesRead: number; eof: boolean; error?: string }>;
  openWriteFile?: (dirPath: string, fileName: string, options?: { append?: boolean; avoidOverwrite?: boolean }) => Promise<{ ok: boolean; streamId?: string; path?: string; error?: string }>;
  appendWriteFile?: (streamId: string, data: ArrayBuffer | Uint8Array) => Promise<{ ok: boolean; bytesWritten?: number; size?: number; error?: string }>;
  closeWriteFile?: (streamId: string) => Promise<{ ok: boolean; path?: string; size?: number; error?: string }>;
  abortWriteFile?: (streamId: string) => Promise<{ ok: boolean; error?: string }>;
}

function getMacFs(): MacFsBridge | undefined {
  return (window as unknown as { ztermMac?: { fileSystem?: MacFsBridge } }).ztermMac?.fileSystem;
}

function getMacHubActions() {
  return (window as unknown as {
    ztermMac?: {
      fileHub?: {
        openPath?: (localPath: string) => Promise<{ ok: boolean; localPath?: string; error?: string }>;
        revealPath?: (localPath: string) => Promise<{ ok: boolean; localPath?: string; error?: string }>;
      };
    };
  }).ztermMac?.fileHub;
}

function dirnamePosix(relPath: string): string {
  const normalized = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
  const slash = normalized.lastIndexOf('/');
  return slash > 0 ? normalized.slice(0, slash) : '';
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
  hosts = [],
  activeHostId = null,
  onSelectHost,
  hubShareDir = null,
  onNavigateHubDir,
}: FileTransferSheetProps) {
  const sendJsonRef = useRef(sendJson);
  useEffect(() => { sendJsonRef.current = sendJson; }, [sendJson]);

  const [toast, setToast] = useState<DownloadToastState | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const [remotePath, setRemotePath] = useState('');
  const [remoteEntries, setRemoteEntries] = useState<FileEntry[]>([]);
  const [remoteParentPath, setRemoteParentPath] = useState<string | null>(null);
  const [remoteLoading, setRemoteLoading] = useState(false);
  const [remoteError, setRemoteError] = useState('');
  const [showHiddenRemote, setShowHiddenRemote] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [pushHubTarget, setPushHubTarget] = useState<{ remotePath: string; fileName: string } | null>(null);
  const [transfers, setTransfers] = useState<ResumableTransferItem[]>([]);
  const [download] = useState(createFileDownloadRuntime);

  const activeListRequestRef = useRef<string | null>(null);
  const defaultDownloadDirRef = useRef<string>('');
  const folderScanRequestsRef = useRef<Map<string, PendingFolderScan>>(new Map());
  const uploadChunksByIdRef = useRef<Map<string, string[]>>(new Map());
  const pausedIdsRef = useRef<Set<string>>(new Set());
  const httpDownloadStatesRef = useRef<Map<string, HttpDownloadState>>(new Map());
  const httpUploadStatesRef = useRef<Map<string, HttpUploadState>>(new Map());
  const httpBaseUrlRef = useRef(httpBaseUrl?.trim() || '');
  const httpTokenRef = useRef(httpToken?.trim() || undefined);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => { httpBaseUrlRef.current = httpBaseUrl?.trim() || ''; }, [httpBaseUrl]);
  useEffect(() => { httpTokenRef.current = httpToken?.trim() || undefined; }, [httpToken]);

  const showToast = useCallback((message: string, localPath?: string) => {
    if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    setToast({ message, localPath });
    toastTimerRef.current = window.setTimeout(() => {
      setToast(null);
      toastTimerRef.current = null;
    }, localPath ? 5000 : 2800);
  }, []);

  useEffect(() => () => {
    if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
  }, []);

  const resolveZtermDownloadDir = useCallback(async () => {
    const macFs = getMacFs();
    const base = macFs ? await macFs.getDownloadDir().catch(() => '') : '';
    const ztermDir = base ? joinPosix(base, 'zterm') : '';
    if (macFs && ztermDir) {
      defaultDownloadDirRef.current = ztermDir;
      void macFs.mkdir(ztermDir).catch(() => {});
    }
    return ztermDir || base || '/';
  }, []);

  useEffect(() => {
    if (!open) return;
    void resolveZtermDownloadDir();
  }, [open, resolveZtermDownloadDir]);

  const copyPathToClipboard = useCallback((fullPath: string) => {
    const macClip = (window as unknown as { ztermMac?: { clipboard?: { writeText?: (t: string) => Promise<void> } } }).ztermMac?.clipboard;
    if (macClip?.writeText) void macClip.writeText(fullPath);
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

  const updateTransferHttpProgress = useCallback((id: string, transferredBytes: number, totalBytes: number) => {
    setTransfers((prev) => prev.map((t) => (t.id === id
      ? {
          ...t,
          totalChunks: Math.max(1, Math.ceil(totalBytes / HTTP_PROGRESS_CHUNK_BYTES)),
          completedChunks: transferProgressChunks(transferredBytes, totalBytes),
          status: t.status === 'paused' ? 'paused' : 'transferring',
        }
      : t)));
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

  const runHttpDownload = useCallback(async (item: ResumableTransferItem): Promise<boolean> => {
    const macFs = getMacFs();
    const baseUrl = httpBaseUrlRef.current;
    if (!baseUrl || typeof fetch !== 'function' || !macFs?.openWriteFile || !macFs.appendWriteFile || !macFs.closeWriteFile) {
      return false;
    }
    let state = httpDownloadStatesRef.current.get(item.id);
    if (!state) {
      try {
        const opened = await macFs.openWriteFile(item.localDir, item.fileName, { avoidOverwrite: true });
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
      showToast(`已下载: ${item.fileName}`, closed.path ?? joinPosix(item.localDir, item.fileName));
      return true;
    } catch {
      if (streamState.paused) return true;
      httpDownloadStatesRef.current.delete(item.id);
      await macFs.abortWriteFile?.(streamState.streamId).catch(() => undefined);
      return false;
    }
  }, [showToast, updateTransferHttpProgress]);

  const runHttpUpload = useCallback(async (item: ResumableTransferItem, fullLocalPath: string): Promise<boolean> => {
    const macFs = getMacFs();
    const baseUrl = httpBaseUrlRef.current;
    if (!baseUrl || typeof fetch !== 'function' || !macFs?.readFileChunk) return false;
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
        fetch: (input, init) => {
          const rawUrl = typeof input === 'string'
            ? input
            : input instanceof URL
              ? input.toString()
              : input.url;
          const uploadUrl = new URL(rawUrl);
          uploadUrl.searchParams.set('avoidOverwrite', '1');
          return fetch(uploadUrl.toString(), init);
        },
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

  const startSingleFileDownload = useCallback((remoteFilePath: string, fileName: string, size: number, localDir: string) => {
    const requestId = `fdl-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const item: ResumableTransferItem = {
      id: requestId,
      fileName,
      direction: 'download',
      remotePath: remoteFilePath,
      localDir,
      totalBytes: size,
      totalChunks: Math.max(1, Math.ceil(size / HTTP_PROGRESS_CHUNK_BYTES)),
      completedChunks: 0,
      status: 'transferring',
    };
    setTransfers((prev) => [item, ...prev]);
    if (supportsHttpDownload()) {
      void runHttpDownload(item).then((handled) => {
        if (!handled) sendJsonRef.current({ type: 'file-download-request', payload: download.start(item) });
      });
      return;
    }
    sendJsonRef.current({ type: 'file-download-request', payload: download.start(item) });
  }, [download, runHttpDownload, supportsHttpDownload]);

  const handleFolderScanResponse = useCallback((scan: PendingFolderScan, payload: FileListResponsePayload) => {
    const macFs = getMacFs();
    if (macFs) void macFs.mkdir(scan.rootLocalDir).catch(() => {});
    for (const entry of payload.entries) {
      const childRemotePath = joinPosix(payload.path, entry.name);
      if (entry.type === 'directory') {
        const subReqId = `fscan-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
        folderScanRequestsRef.current.set(subReqId, {
          rootLocalDir: joinPosix(scan.rootLocalDir, entry.name),
          remoteDir: childRemotePath,
        });
        sendJsonRef.current({
          type: 'file-list-request',
          payload: { requestId: subReqId, path: childRemotePath, showHidden: showHiddenRemote },
        });
      } else {
        startSingleFileDownload(childRemotePath, entry.name, entry.size, scan.rootLocalDir);
      }
    }
  }, [showHiddenRemote, startSingleFileDownload]);

  useEffect(() => {
    if (!open) return;
    setPushHubTarget(null);
    requestRemoteList(remoteCwd.trim(), showHiddenRemote);
  }, [open, activeHostId]);

  useEffect(() => (open ? download.dispose : undefined), [download, open]);

  const showDownloadError = useCallback(({ id, error }: { id: string; error: string }) => {
    setTransfers((prev) => prev.map((t) => t.id === id ? { ...t, status: 'error', error } : t));
  }, []);

  const finishDownload = useCallback(async (payload: FileDownloadCompletePayload) => {
    const result = download.complete(payload);
    if (!result) return;
    if ('error' in result) {
      showDownloadError(result);
      return;
    }
    const { id, chunks, fileName, localDir } = result;
    const { requestId } = payload;
    setTransfers((prev) => prev.map((t) => t.id === id ? { ...t, status: 'saving' } : t));
    try {
      const macFs = getMacFs();
      if (!macFs) throw new Error('本机文件系统桥接不可用');
      const combined = reassembleDownloadBase64(chunks);
      const targetDir = localDir || await resolveZtermDownloadDir();
      if (!download.isSaving(requestId)) return;
      const saved = await macFs.saveFile(targetDir, fileName, combined, { avoidOverwrite: true });
      if (!saved.ok) throw new Error(saved.error || '保存本地文件失败');
      if (!download.saved(requestId)) return;
      setTransfers((prev) => prev.map((t) =>
        t.id === id ? { ...t, completedChunks: t.totalChunks, status: 'done', error: undefined } : t,
      ));
      showToast(`已下载: ${fileName}`, saved.path ?? joinPosix(targetDir, fileName));
    } catch (err) {
      const error = download.fail(requestId, err instanceof Error ? err.message : String(err), 'saving');
      if (error) showDownloadError(error);
    }
  }, [download, resolveZtermDownloadDir, showToast, showDownloadError]);

  useEffect(() => {
    if (!open || !onFileTransferMessage) return undefined;
    const dispatchCtx: MacFileTransferDispatchContext = {
      activeListRequestRef,
      folderScanRequestsRef,
      uploadChunksByIdRef,
      download,
      remotePath,
      showHiddenRemote,
      setRemotePath,
      setRemoteParentPath,
      setRemoteEntries,
      setRemoteError,
      setRemoteLoading,
      setTransfers,
      showDownloadError,
      finishDownload,
      requestRemoteList,
      handleFolderScanResponse,
      showToast,
    };
    return onFileTransferMessage((msg: unknown) => {
      const m = msg as { type?: string; payload?: Record<string, unknown> };
      if (!m?.type || !m.payload) return;
      evaluateFrameDispatchTable(
        MAC_FILE_TRANSFER_FRAME_DISPATCH_TABLE,
        { type: m.type, payload: m.payload },
        dispatchCtx,
      );
    });
  }, [
    open,
    onFileTransferMessage,
    download,
    finishDownload,
    remotePath,
    showHiddenRemote,
    requestRemoteList,
    showDownloadError,
    handleFolderScanResponse,
    showToast,
  ]);

  const pumpUploadChunks = useCallback(async (item: ResumableTransferItem, startChunkIndex: number) => {
    const chunks = uploadChunksByIdRef.current.get(item.id);
    if (!chunks) return;
    pausedIdsRef.current.delete(item.id);
    const startPayload: FileUploadStartPayload & { avoidOverwrite?: boolean } = {
      requestId: item.id,
      targetDir: item.remotePath,
      fileName: item.fileName,
      fileSize: item.totalBytes,
      chunkCount: chunks.length,
      resume: startChunkIndex > 0,
      avoidOverwrite: true,
    };
    sendJsonRef.current({ type: 'file-upload-start', payload: startPayload });
    for (let i = startChunkIndex; i < chunks.length; i += 1) {
      if (pausedIdsRef.current.has(item.id)) {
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
      if (i % 4 === 3) await new Promise((r) => window.setTimeout(r, 8));
    }
    sendJsonRef.current({ type: 'file-upload-end', payload: { requestId: item.id } as FileUploadEndPayload });
  }, []);

  const uploadLocalEntries = useCallback(async (
    entries: ReadonlyArray<{ localPath: string; relativePath: string; fileName: string; size: number }>,
  ) => {
    const macFs = getMacFs();
    const baseTargetDir = remotePath.trim();
    if (!baseTargetDir) {
      showToast('远端目录尚未就绪');
      return;
    }
    if (!macFs) {
      showToast('本机文件系统桥接不可用');
      return;
    }
    for (const entry of entries) {
      const subDir = dirnamePosix(entry.relativePath);
      const targetDir = subDir ? joinPosix(baseTargetDir, subDir) : baseTargetDir;
      const requestId = `ful-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      const item: ResumableTransferItem = {
        id: requestId,
        fileName: entry.fileName,
        direction: 'upload',
        remotePath: targetDir,
        localDir: '',
        totalBytes: entry.size,
        totalChunks: Math.max(1, Math.ceil(entry.size / HTTP_PROGRESS_CHUNK_BYTES)),
        completedChunks: 0,
        status: 'transferring',
      };
      setTransfers((prev) => [item, ...prev]);
      if (supportsHttpUpload()) {
        const handled = await runHttpUpload(item, entry.localPath);
        if (handled) continue;
      }
      try {
        const readResult = await macFs.readFile(entry.localPath);
        if (!readResult.ok) throw new Error(readResult.error || '读取本地文件失败');
        const chunks = sliceBase64UploadChunks(readResult.dataBase64);
        uploadChunksByIdRef.current.set(requestId, chunks);
        const wsItem: ResumableTransferItem = {
          ...item,
          totalBytes: entry.size || readResult.size,
          totalChunks: chunks.length,
        };
        setTransfers((prev) => prev.map((t) => (t.id === requestId ? wsItem : t)));
        await pumpUploadChunks(wsItem, 0);
      } catch (err) {
        setTransfers((prev) => prev.map((t) => (t.id === requestId
          ? { ...t, status: 'error', error: err instanceof Error ? err.message : String(err) }
          : t)));
      }
    }
  }, [remotePath, pumpUploadChunks, runHttpUpload, showToast, supportsHttpUpload]);

  const uploadBrowserFiles = useCallback(async (files: readonly File[]) => {
    const baseTargetDir = remotePath.trim();
    if (!baseTargetDir || files.length === 0) return;
    for (const file of files) {
      const rel = (file as File & { webkitRelativePath?: string }).webkitRelativePath || '';
      const subDir = dirnamePosix(rel);
      const targetDir = subDir ? joinPosix(baseTargetDir, subDir) : baseTargetDir;
      const requestId = `ful-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      try {
        const bytes = new Uint8Array(await file.arrayBuffer());
        const chunks = sliceBase64UploadChunks(uint8ToBase64(bytes));
        uploadChunksByIdRef.current.set(requestId, chunks);
        const item: ResumableTransferItem = {
          id: requestId,
          fileName: file.name,
          direction: 'upload',
          remotePath: targetDir,
          localDir: '',
          totalBytes: file.size,
          totalChunks: chunks.length,
          completedChunks: 0,
          status: 'transferring',
        };
        setTransfers((prev) => [item, ...prev]);
        await pumpUploadChunks(item, 0);
      } catch (err) {
        setTransfers((prev) => [{
          id: requestId,
          fileName: file.name,
          direction: 'upload',
          remotePath: targetDir,
          localDir: '',
          totalBytes: file.size,
          totalChunks: 1,
          completedChunks: 0,
          status: 'error',
          error: err instanceof Error ? err.message : String(err),
        }, ...prev]);
      }
    }
  }, [remotePath, pumpUploadChunks]);

  const handlePickUpload = async () => {
    const macFs = getMacFs();
    if (macFs?.selectUploadEntries) {
      const picked = await macFs.selectUploadEntries();
      if (!picked.ok || picked.entries.length === 0) return;
      await uploadLocalEntries(picked.entries);
      return;
    }
    fileInputRef.current?.click();
  };

  const handleDownloadEntry = useCallback(async (entry: FileEntry) => {
    const baseDir = defaultDownloadDirRef.current || await resolveZtermDownloadDir();
    const remoteFilePath = joinPosix(remotePath, entry.name);
    if (entry.type === 'directory') {
      const scanId = `fscan-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      folderScanRequestsRef.current.set(scanId, {
        rootLocalDir: joinPosix(baseDir, entry.name),
        remoteDir: remoteFilePath,
      });
      sendJsonRef.current({
        type: 'file-list-request',
        payload: { requestId: scanId, path: remoteFilePath, showHidden: showHiddenRemote },
      });
      showToast(`正在扫描目录：${entry.name}`);
      return;
    }
    startSingleFileDownload(remoteFilePath, entry.name, entry.size, baseDir);
  }, [remotePath, resolveZtermDownloadDir, showHiddenRemote, startSingleFileDownload, showToast]);

  const handlePushRemoteToHub = useCallback((targetDeviceId: string) => {
    const pending = pushHubTarget;
    setPushHubTarget(null);
    if (!pending) return;
    const requestId = `fhubpush-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    sendJsonRef.current({
      type: 'file-hub-push-remote-request',
      payload: {
        requestId,
        path: pending.remotePath,
        targets: formatFileHubTargetPayload(targetDeviceId),
      },
    });
    showToast(`已请求远端直接转存：${pending.fileName}`);
  }, [pushHubTarget, showToast]);

  const handlePauseTransfer = useCallback((item: ResumableTransferItem) => {
    if (item.direction === 'download') {
      const httpState = httpDownloadStatesRef.current.get(item.id);
      if (httpState) {
        httpState.paused = true;
        httpState.controller?.abort();
      } else if (!download.pause(item.id)) {
        return;
      }
    } else {
      const httpState = httpUploadStatesRef.current.get(item.id);
      if (httpState) {
        httpState.paused = true;
        httpState.controller?.abort();
      }
      pausedIdsRef.current.add(item.id);
    }
    setTransfers((prev) => prev.map((t) => (t.id === item.id ? { ...t, status: 'paused' } : t)));
  }, [download]);

  const handleResumeTransfer = useCallback((item: ResumableTransferItem) => {
    if (item.direction === 'upload') {
      pausedIdsRef.current.delete(item.id);
      setTransfers((prev) => prev.map((t) => (t.id === item.id ? { ...t, status: 'transferring', error: undefined } : t)));
      void pumpUploadChunks(item, item.completedChunks);
      return;
    }
    const httpState = httpDownloadStatesRef.current.get(item.id);
    if (httpState) {
      setTransfers((prev) => prev.map((t) => (t.id === item.id ? { ...t, status: 'transferring', error: undefined } : t)));
      void runHttpDownload(item);
      return;
    }
    void download.resume(item.id).then((payload) => {
      if (!payload) return;
      setTransfers((prev) => prev.map((t) =>
        t.id === item.id ? { ...t, completedChunks: payload.startChunkIndex ?? 0, status: 'transferring', error: undefined } : t,
      ));
      sendJsonRef.current({ type: 'file-download-request', payload });
    }).catch((error) => {
      showDownloadError({ id: item.id, error: error instanceof Error ? error.message : String(error) });
    });
  }, [download, pumpUploadChunks, runHttpDownload, showDownloadError]);

  const macHubActions = getMacHubActions();

  if (!open) return null;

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
          height: '82vh',
          background: '#0f172a',
          border: '1px solid rgba(148, 163, 184, 0.28)',
          borderRadius: 10,
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
          color: '#f1f5f9',
        }}
      >
        <input
          ref={fileInputRef}
          type="file"
          multiple
          style={{ display: 'none' }}
          onChange={(e) => {
            const picked = Array.from(e.target.files ?? []);
            e.target.value = '';
            if (picked.length > 0) void uploadBrowserFiles(picked);
          }}
        />

        {/* Header */}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '10px 14px', borderBottom: '1px solid rgba(255,255,255,0.1)', background: '#111827', gap: 10 }}>
          <div style={{ fontSize: 14, fontWeight: 600, display: 'inline-flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
            <MinimalIcon name="file-transfer" size={16} /> 远端文件浏览器
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
            {hosts.length > 0 && onSelectHost ? (
              <select
                data-testid="mac-file-host-switcher"
                value={activeHostId ?? ''}
                onChange={(e) => onSelectHost(e.target.value)}
                style={{
                  padding: '3px 8px',
                  borderRadius: 6,
                  border: '1px solid rgba(255,255,255,0.18)',
                  background: '#1e293b',
                  color: '#f1f5f9',
                  fontSize: 12,
                }}
              >
                {hosts.map((h) => (
                  <option key={h.id} value={h.id}>{h.name}</option>
                ))}
              </select>
            ) : null}
            <button
              type="button"
              data-testid="mac-file-hub-dir-btn"
              className="mac-secondary-button"
              style={{ minHeight: 26, padding: '0 10px', fontSize: 12, whiteSpace: 'nowrap' }}
              onClick={() => {
                if (onNavigateHubDir) onNavigateHubDir();
                else requestRemoteList(hubShareDir || '~', showHiddenRemote);
              }}
            >
              中转站目录
            </button>
            <button
              type="button"
              data-testid="mac-file-upload-btn"
              className="mac-primary-button"
              style={{ minHeight: 26, padding: '0 10px', fontSize: 12, whiteSpace: 'nowrap' }}
              disabled={!remotePath}
              onClick={() => void handlePickUpload()}
            >
              上传到此目录
            </button>
            <button type="button" className="mac-secondary-button" onClick={onClose} style={{ minHeight: 26, padding: '0 10px', fontSize: 12, whiteSpace: 'nowrap' }}>
              关闭
            </button>
          </div>
        </div>

        {/* Navigation toolbar */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '6px 12px', background: 'rgba(30,41,59,0.7)', fontSize: 12, borderBottom: '1px solid rgba(255,255,255,0.08)' }}>
          <span style={{ fontWeight: 600, color: '#93c5fd', flexShrink: 0 }}>远端</span>
          <span data-testid="mac-file-remote-path" style={{ flex: 1, color: '#cbd5e1', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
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

        {/* Push-to-hub target capsule bar */}
        {pushHubTarget ? (
          <div style={{ padding: '8px 12px', borderBottom: '1px solid rgba(255,255,255,0.08)', background: 'rgba(15,23,42,0.92)' }}>
            <TargetDeviceCapsuleBar
              hosts={hosts}
              heading={`将远端「${pushHubTarget.fileName}」转存到中转站（零本机绕行）`}
              testIdPrefix="mac-file-push-hub-target"
              onSelectTarget={handlePushRemoteToHub}
              onCancel={() => setPushHubTarget(null)}
            />
          </div>
        ) : null}

        {/* Non-blocking download toast */}
        {toast ? (
          <div
            data-testid="mac-file-toast"
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 8,
              padding: '6px 12px',
              background: 'rgba(30, 64, 175, 0.28)',
              borderBottom: '1px solid rgba(96, 165, 250, 0.35)',
              fontSize: 12,
              color: '#dbeafe',
            }}
          >
            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{toast.message}</span>
            {toast.localPath ? (
              <div style={{ display: 'flex', gap: 6, flexShrink: 0 }}>
                {macHubActions?.openPath ? (
                  <button
                    type="button"
                    data-testid="mac-file-toast-open-btn"
                    className="mac-primary-button"
                    style={{ minHeight: 22, padding: '0 8px', fontSize: 11 }}
                    onClick={() => void macHubActions.openPath!(toast.localPath!)}
                  >
                    打开
                  </button>
                ) : null}
                {macHubActions?.revealPath ? (
                  <button
                    type="button"
                    data-testid="mac-file-toast-reveal-btn"
                    className="mac-secondary-button"
                    style={{ minHeight: 22, padding: '0 8px', fontSize: 11 }}
                    onClick={() => void macHubActions.revealPath!(toast.localPath!)}
                  >
                    Finder 定位
                  </button>
                ) : null}
              </div>
            ) : null}
          </div>
        ) : null}

        {/* Pure Remote File List (supports direct Finder drag-drop upload) */}
        <div
          data-testid="mac-file-remote-pane"
          onDragOver={(e) => {
            e.preventDefault();
            setDragOver(true);
          }}
          onDragLeave={() => setDragOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragOver(false);
            const droppedFiles = Array.from(e.dataTransfer.files);
            const droppedPaths = droppedFiles
              .map((f) => (f as File & { path?: string }).path)
              .filter((p): p is string => typeof p === 'string' && p.length > 0);
            const macFs = getMacFs();
            if (droppedPaths.length > 0 && macFs?.enumerateUploadEntries) {
              void macFs.enumerateUploadEntries(droppedPaths).then((res) => {
                if (res.ok && res.entries.length > 0) void uploadLocalEntries(res.entries);
              });
              return;
            }
            if (droppedFiles.length > 0) void uploadBrowserFiles(droppedFiles);
          }}
          style={{
            flex: 1,
            minHeight: 0,
            overflowY: 'auto',
            padding: '6px 10px',
            border: dragOver ? '2px dashed var(--shell-panelMuted)' : '2px solid transparent',
            background: dragOver ? 'rgba(59,130,246,0.1)' : 'transparent',
          }}
        >
          {remoteLoading ? <div style={{ padding: 16, color: '#94a3b8', fontSize: 12 }}>正在读取远端目录…</div> : null}
          {!remoteLoading && remoteError ? <div style={{ padding: 16, color: '#fca5a5', fontSize: 12 }}>{remoteError}</div> : null}
          {!remoteLoading && !remoteError && remoteEntries.length === 0 ? (
            <div style={{ padding: 28, color: '#94a3b8', fontSize: 12, textAlign: 'center' }}>
              目录为空 · 可直接拖入 Finder 文件或文件夹上传到此目录
            </div>
          ) : null}
          {remoteEntries.map((entry) => {
            const isDir = entry.type === 'directory';
            const fullPath = joinPosix(remotePath, entry.name);
            return (
              <div
                key={entry.name}
                data-testid={`mac-file-row-${entry.name}`}
                onDoubleClick={() => { if (isDir) requestRemoteList(fullPath, showHiddenRemote); }}
                onClick={() => { if (isDir) requestRemoteList(fullPath, showHiddenRemote); }}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                  padding: '6px 8px',
                  borderRadius: 6,
                  cursor: isDir ? 'pointer' : 'default',
                  fontSize: 12,
                }}
              >
                {isDir ? <MinimalIcon name="folder" size={15} style={{ color: '#93c5fd', flexShrink: 0 }} /> : null}
                <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{entry.name}</span>
                <span style={{ color: '#94a3b8', fontSize: 11, flexShrink: 0 }}>{isDir ? '目录' : formatBytes(entry.size)}</span>
                <div style={{ display: 'flex', gap: 4, flexShrink: 0 }} onClick={(e) => e.stopPropagation()}>
                  <button
                    type="button"
                    data-testid={`mac-file-row-download-${entry.name}`}
                    className="mac-secondary-button"
                    style={{ minHeight: 22, padding: '0 7px', fontSize: 11 }}
                    onClick={() => void handleDownloadEntry(entry)}
                  >
                    下载
                  </button>
                  {!isDir ? (
                    <button
                      type="button"
                      data-testid={`mac-file-row-push-hub-${entry.name}`}
                      className="mac-secondary-button"
                      style={{ minHeight: 22, padding: '0 7px', fontSize: 11 }}
                      onClick={() => setPushHubTarget({ remotePath: fullPath, fileName: entry.name })}
                    >
                      转存中转站
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className="mac-secondary-button"
                    title="复制远端路径"
                    style={{ minHeight: 22, padding: '0 6px', fontSize: 11, display: 'inline-flex', alignItems: 'center' }}
                    onClick={() => copyPathToClipboard(fullPath)}
                  >
                    <MinimalIcon name="copy" size={12} />
                  </button>
                  {onSendPathToAgent ? (
                    <button
                      type="button"
                      className="mac-secondary-button"
                      title="发送路径给 Agent"
                      style={{ minHeight: 22, padding: '0 6px', fontSize: 11, display: 'inline-flex', alignItems: 'center' }}
                      onClick={() => onSendPathToAgent(fullPath)}
                    >
                      <MinimalIcon name="bolt" size={12} />
                    </button>
                  ) : null}
                </div>
              </div>
            );
          })}
        </div>

        {/* Transfer progress queue */}
        {transfers.length > 0 ? (
          <div
            data-testid="mac-file-transfer-queue"
            style={{
              maxHeight: 132,
              overflowY: 'auto',
              padding: '8px 12px',
              background: '#111827',
              borderTop: '1px solid rgba(255,255,255,0.1)',
              display: 'flex',
              flexDirection: 'column',
              gap: 4,
            }}
          >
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
    </div>
  );
}
