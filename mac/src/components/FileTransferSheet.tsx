// @policy-table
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
return (ctx.activeListRequestRef.current && ctx.activeListRequestRef.current !== p.requestId) ? (() => { return; })() : (() => {
ctx.activeListRequestRef.current = null;
ctx.setRemotePath(p.path);
ctx.setRemoteParentPath(p.parentPath);
ctx.setRemoteEntries(p.entries);
ctx.setRemoteError('');
ctx.setRemoteLoading(false);
})();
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
return (!result) ? (() => { return; })() : ('error' in result) ? (() => { ctx.showDownloadError(result); return; })() : (() => {
ctx.setTransfers((prev) => prev.map((t) =>
        t.id === result.id ? { ...t, totalChunks: result.totalChunks, completedChunks: result.completedChunks } : t,
      ));
})();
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
      ((error) ? (() => { ctx.showDownloadError(error); })() : undefined);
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
}

interface LocalFileEntry {
  name: string;
  type: 'file' | 'directory';
  size: number;
  modified: number;
}

function getMacFs() {
  return (window as unknown as { ztermMac?: { fileSystem?: {
    readdir: (dirPath: string) => Promise<{ ok: boolean; path?: string; entries: LocalFileEntry[]; error?: string }>;
    saveFile: (dirPath: string, fileName: string, dataBase64: string) => Promise<{ ok: boolean; path?: string; error?: string }>;
    readFile: (filePath: string) => Promise<{ ok: boolean; dataBase64: string; size: number; error?: string }>;
    mkdir: (dirPath: string) => Promise<{ ok: boolean; error?: string }>;
    getDownloadDir: () => Promise<string>;
  } } }).ztermMac?.fileSystem;
}

export function FileTransferSheet({
  open,
  remoteCwd,
  onClose,
  sendJson,
  onFileTransferMessage,
  onSendPathToAgent,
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
const showToast = useCallback((msg: string) => {
    setNotice(msg);
    window.setTimeout(() => setNotice(''), 2400);
  }, []);
const copyPathToClipboard = useCallback((fullPath: string) => {
    const macClip = (window as unknown as { ztermMac?: { clipboard?: { writeText?: (t: string) => Promise<void> } } }).ztermMac?.clipboard;
    ((macClip?.writeText) ? (() => {
      void macClip.writeText(fullPath);
    })() : (() => {
      void navigator.clipboard?.writeText?.(fullPath).catch(() => {});
    })());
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
return (!macFs) ? (() => {
      setLocalEntries([]);
      setLocalError('本机文件系统桥接不可用');
      return;
    })() : (async () => {
setLocalLoading(true);
setLocalError('');
try {
      const result = await macFs.readdir(dirPath);
      ((!result.ok) ? (() => {
        setLocalEntries([]);
        setLocalError(result.error || '读取本机目录失败');
      })() : (() => {
        ((result.path) ? (() => { setLocalPath(result.path); })() : undefined);
        let entries = result.entries;
        ((!showHidden) ? (() => { entries = entries.filter((e) => !e.name.startsWith('.')); })() : undefined);
        entries.sort((a, b) => {
return (a.type !== b.type) ? (() => { return a.type === 'directory' ? -1 : 1; })() : (() => {
return a.name.localeCompare(b.name);
})();
});
        setLocalEntries(entries);
      })());
    } catch (err) {
      setLocalEntries([]);
      setLocalError(err instanceof Error ? err.message : String(err));
    } finally {
      setLocalLoading(false);
    }
})();
}, []);
useEffect(() => {
return (!open) ? (() => { return; })() : (() => {
const initialRemotePath = remoteCwd.trim();
setSelectedRemote(new Set());
setSelectedLocal(new Set());
requestRemoteList(initialRemotePath, showHiddenRemote);
const macFs = getMacFs();
((macFs) ? (() => {
      void macFs.getDownloadDir()
        .then((dir) => {
          const targetDir = dir || '/';
          setLocalPath(targetDir);
          void loadLocalDir(targetDir, showHiddenLocal);
        })
        .catch(() => {
          setLocalPath('/');
          void loadLocalDir('/', showHiddenLocal);
        });
    })() : undefined);
})();
}, [open]);
useEffect(() => {
return (open) ? (() => { return download.dispose; })() : (() => {
})();
}, [download, open]);
const showDownloadError = useCallback(({ id, error }: { id: string; error: string }) => {
    setTransfers((prev) => prev.map((t) => t.id === id ? { ...t, status: 'error', error } : t));
  }, []);
const finishDownload = useCallback(async (payload: FileDownloadCompletePayload) => {
const result = download.complete(payload);
return (!result) ? (() => { return; })() : ('error' in result) ? (() => {
      showDownloadError(result);
      return;
    })() : (async () => {
const { id, chunks, fileName, localDir } = result;
const { requestId } = payload;
setTransfers((prev) => prev.map((t) => t.id === id ? { ...t, status: 'saving' } : t));
try {
      const macFs = getMacFs();
      ((!macFs) ? (() => { throw new Error('本机文件系统桥接不可用'); })() : undefined);
      const combined = reassembleDownloadBase64(chunks);
      const targetDir = localDir || await macFs.getDownloadDir();
      for (let __policyOnce7 = (!download.isSaving(requestId)) ? 1 : 0; __policyOnce7-- > 0;) { return; }
      const saved = await macFs.saveFile(targetDir, fileName, combined);
      ((!saved.ok) ? (() => { throw new Error(saved.error || '保存本地文件失败'); })() : undefined);
      for (let __policyOnce9 = (!download.saved(requestId)) ? 1 : 0; __policyOnce9-- > 0;) { return; }
      setTransfers((prev) => prev.map((t) =>
        t.id === id ? { ...t, completedChunks: t.totalChunks, status: 'done', error: undefined } : t,
      ));
      ((!localPath || targetDir === localPath) ? (() => { void loadLocalDir(targetDir, showHiddenLocal); })() : undefined);
      showToast(`已下载: ${fileName}`);
    } catch (err) {
      const error = download.fail(requestId, err instanceof Error ? err.message : String(err), 'saving');
      ((error) ? (() => { showDownloadError(error); })() : undefined);
    }
})();
}, [download, localPath, showHiddenLocal, loadLocalDir, showToast, showDownloadError]);
useEffect(() => {
return (!open || !onFileTransferMessage) ? (() => { return; })() : (() => {
const dispatchCtx: MacFileTransferDispatchContext = {
      activeListRequestRef, uploadChunksByIdRef, download, remotePath, showHiddenRemote,
      setRemotePath, setRemoteParentPath, setRemoteEntries, setRemoteError, setRemoteLoading,
      setTransfers, showDownloadError, finishDownload, requestRemoteList,
    };
return onFileTransferMessage((msg: unknown) => {
const m = msg as { type?: string; payload?: Record<string, unknown> };
return (!m?.type || !m.payload) ? (() => { return; })() : (() => {
evaluateFrameDispatchTable(
        MAC_FILE_TRANSFER_FRAME_DISPATCH_TABLE,
        { type: m.type, payload: m.payload },
        dispatchCtx,
      );
})();
});
})();
}, [open, onFileTransferMessage, download, finishDownload, remotePath, showHiddenRemote, requestRemoteList, showDownloadError]);
const pumpUploadChunks = useCallback(async (item: ResumableTransferItem, startChunkIndex: number) => {
const chunks = uploadChunksByIdRef.current.get(item.id);
return (!chunks) ? (() => { return; })() : (async () => {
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
      for (let __policyOnce12 = (pausedIdsRef.current.has(item.id)) ? 1 : 0; __policyOnce12-- > 0;) {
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
      for (let __policyOnce13 = (i % 4 === 3) ? 1 : 0; __policyOnce13-- > 0;) {
        await new Promise((r) => window.setTimeout(r, 8));
      }
    }
sendJsonRef.current({ type: 'file-upload-end', payload: { requestId: item.id } as FileUploadEndPayload });
})();
}, []);
const handleDownloadSelected = useCallback(() => {
return (selectedRemote.size === 0) ? (() => { return; })() : (() => {
__policyT1: for (const name of selectedRemote) {
      const entry = remoteEntries.find((e) => e.name === name);
      for (let __policyOnce14 = (!entry || entry.type !== 'file') ? 1 : 0; __policyOnce14-- > 0;) { continue __policyT1; }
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
      sendJsonRef.current({ type: 'file-download-request', payload: download.start(item) });
    }
setSelectedRemote(new Set());
})();
}, [download, selectedRemote, remoteEntries, remotePath, localPath]);
const handleUploadSelected = useCallback(async () => {
const macFs = getMacFs();
return (!macFs || selectedLocal.size === 0) ? (() => { return; })() : (async () => {
const targetDir = remotePath.trim();
return (!targetDir) ? (() => {
      showToast('远端目录尚未就绪');
      return;
    })() : (async () => {
const names = Array.from(selectedLocal);
setSelectedLocal(new Set());
__policyT2: for (const name of names) {
      const entry = localEntries.find((e) => e.name === name);
      for (let __policyOnce15 = (!entry || entry.type !== 'file') ? 1 : 0; __policyOnce15-- > 0;) { continue __policyT2; }
      const liveEntry = entry!;
      const requestId = `ful-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      const fullLocalPath = localPath === '/' ? `/${name}` : `${localPath}/${name}`;
      try {
        const readResult = await macFs.readFile(fullLocalPath);
        ((!readResult.ok) ? (() => { throw new Error(readResult.error || '读取本地文件失败'); })() : undefined);
        const chunks = sliceBase64UploadChunks(readResult.dataBase64);
        uploadChunksByIdRef.current.set(requestId, chunks);
        const item: ResumableTransferItem = {
          id: requestId,
          fileName: name,
          direction: 'upload',
          remotePath: targetDir,
          localDir: localPath,
          totalBytes: liveEntry.size,
          totalChunks: chunks.length,
          completedChunks: 0,
          status: 'transferring',
        };
        setTransfers((prev) => [item, ...prev]);
        await pumpUploadChunks(item, 0);
      } catch (err) {
        setTransfers((prev) => [{
          id: requestId,
          fileName: name,
          direction: 'upload',
          remotePath: targetDir,
          localDir: localPath,
          totalBytes: liveEntry.size,
          totalChunks: 1,
          completedChunks: 0,
          status: 'error',
          error: err instanceof Error ? err.message : String(err),
        }, ...prev]);
      }
    }
})();
})();
}, [selectedLocal, localEntries, localPath, remotePath, pumpUploadChunks, showToast]);
const handlePauseTransfer = useCallback((item: ResumableTransferItem) => {
    for (const __policyCond2 of [(item.direction === 'download')]) { for (let __policyOnce2 = __policyCond2 ? 1 : 0; __policyOnce2-- > 0;) {
      for (let __policyOnce17 = (!download.pause(item.id)) ? 1 : 0; __policyOnce17-- > 0;) { return; }
    } for (let __policyElse2 = __policyCond2 ? 0 : 1; __policyElse2-- > 0;) {
      pausedIdsRef.current.add(item.id);
    } }
    setTransfers((prev) => prev.map((t) => (t.id === item.id ? { ...t, status: 'paused' } : t)));
  }, [download]);
const handleResumeTransfer = useCallback((item: ResumableTransferItem) => {
return (item.direction === 'upload') ? (() => {
      pausedIdsRef.current.delete(item.id);
      setTransfers((prev) => prev.map((t) => (t.id === item.id ? { ...t, status: 'transferring', error: undefined } : t)));
      void pumpUploadChunks(item, item.completedChunks);
      return;
    })() : (() => {
void download.resume(item.id).then((payload) => {
return (!payload) ? (() => { return; })() : (() => {
setTransfers((prev) => prev.map((t) =>
        t.id === item.id ? { ...t, completedChunks: payload.startChunkIndex ?? 0, status: 'transferring', error: undefined } : t,
      ));
sendJsonRef.current({ type: 'file-download-request', payload });
})();
}).catch((error) => {
      showDownloadError({ id: item.id, error: error instanceof Error ? error.message : String(error) });
    });
})();
}, [download, pumpUploadChunks, showDownloadError]);
return (!open) ? (() => { return null; })() : (() => {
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
                  onDoubleClick={() => { ((isDir) ? (() => { requestRemoteList(fullPath, showHiddenRemote); })() : undefined); }}
                  onClick={() => {
                    ((isDir) ? (() => {
                      requestRemoteList(fullPath, showHiddenRemote);
                    })() : (() => {
                      setSelectedRemote((prev) => {
                        const next = new Set(prev);
                        ((next.has(entry.name)) ? (() => { next.delete(entry.name); })() : (() => { next.add(entry.name); })());
                        return next;
                      });
                    })());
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
            <button type="button" className="mac-secondary-button" style={{ minHeight: 24, padding: '0 8px', fontSize: 11 }} onClick={() => { void getMacFs()?.getDownloadDir().then((d) => { ((d) ? (() => { setLocalPath(d); void loadLocalDir(d, showHiddenLocal); })() : undefined); }); }}>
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
                  onDoubleClick={() => { ((isDir) ? (() => { setLocalPath(fullPath); void loadLocalDir(fullPath, showHiddenLocal); })() : undefined); }}
                  onClick={() => {
                    ((isDir) ? (() => {
                      setLocalPath(fullPath);
                      void loadLocalDir(fullPath, showHiddenLocal);
                    })() : (() => {
                      setSelectedLocal((prev) => {
                        const next = new Set(prev);
                        ((next.has(entry.name)) ? (() => { next.delete(entry.name); })() : (() => { next.add(entry.name); })());
                        return next;
                      });
                    })());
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
})();
}
