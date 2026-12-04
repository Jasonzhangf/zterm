import { useCallback, useEffect, useRef, useState } from 'react';
import { MinimalIcon } from './MinimalIcon';
import type {
  FileEntry,
  FileListRequestPayload,
  FileListResponsePayload,
  FileDownloadRequestPayload,
  FileDownloadChunkPayload,
  FileDownloadCompletePayload,
  FileUploadStartPayload,
  FileUploadChunkPayload,
  FileUploadEndPayload,
} from '@zterm/shared';
import {
  computeTransferPercent,
  countContiguousChunks,
  reassembleDownloadBase64,
  resolveParentDirectoryPath,
  sliceBase64UploadChunks,
  type ResumableTransferItem,
} from './file-transfer-resume';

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

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function truncateName(name: string, max: number): string {
  if (name.length <= max) return name;
  return `${name.slice(0, max - 2)}…`;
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

  const activeListRequestRef = useRef<string | null>(null);
  const downloadChunksByIdRef = useRef<Map<string, Map<number, string>>>(new Map());
  const uploadChunksByIdRef = useRef<Map<string, string[]>>(new Map());
  const pausedIdsRef = useRef<Set<string>>(new Set());

  const showToast = useCallback((msg: string) => {
    setNotice(msg);
    window.setTimeout(() => setNotice(''), 2400);
  }, []);

  const copyPathToClipboard = useCallback((fullPath: string) => {
    const macClip = (window as unknown as { ztermMac?: { clipboard?: { writeText?: (t: string) => Promise<void> } } }).ztermMac?.clipboard;
    if (macClip?.writeText) {
      void macClip.writeText(fullPath);
    } else {
      void navigator.clipboard?.writeText?.(fullPath).catch(() => {});
    }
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
    if (!macFs) {
      setLocalEntries([]);
      setLocalError('本机文件系统桥接不可用');
      return;
    }
    setLocalLoading(true);
    setLocalError('');
    try {
      const result = await macFs.readdir(dirPath);
      if (!result.ok) {
        setLocalEntries([]);
        setLocalError(result.error || '读取本机目录失败');
      } else {
        if (result.path) setLocalPath(result.path);
        let entries = result.entries;
        if (!showHidden) entries = entries.filter((e) => !e.name.startsWith('.'));
        entries.sort((a, b) => {
          if (a.type !== b.type) return a.type === 'directory' ? -1 : 1;
          return a.name.localeCompare(b.name);
        });
        setLocalEntries(entries);
      }
    } catch (err) {
      setLocalEntries([]);
      setLocalError(err instanceof Error ? err.message : String(err));
    } finally {
      setLocalLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    const initialRemotePath = remoteCwd.trim();
    setSelectedRemote(new Set());
    setSelectedLocal(new Set());
    requestRemoteList(initialRemotePath, showHiddenRemote);
    const macFs = getMacFs();
    if (macFs) {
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
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const finishDownload = useCallback(async (payload: FileDownloadCompletePayload) => {
    const macFs = getMacFs();
    if (!macFs) return;
    const chunks = downloadChunksByIdRef.current.get(payload.requestId);
    if (!chunks) return;
    try {
      const combined = reassembleDownloadBase64(chunks);
      const targetDir = localPath || await macFs.getDownloadDir();
      const result = await macFs.saveFile(targetDir, payload.fileName, combined);
      if (!result.ok) throw new Error(result.error || '保存本地文件失败');
      downloadChunksByIdRef.current.delete(payload.requestId);
      setTransfers((prev) => prev.map((t) =>
        t.id === payload.requestId ? { ...t, completedChunks: t.totalChunks, status: 'done', error: undefined } : t,
      ));
      void loadLocalDir(targetDir, showHiddenLocal);
      showToast(`已下载: ${payload.fileName}`);
    } catch (err) {
      setTransfers((prev) => prev.map((t) =>
        t.id === payload.requestId ? { ...t, status: 'error', error: err instanceof Error ? err.message : String(err) } : t,
      ));
    }
  }, [localPath, showHiddenLocal, loadLocalDir, showToast]);

  useEffect(() => {
    if (!open || !onFileTransferMessage) return;
    return onFileTransferMessage((msg: unknown) => {
      const m = msg as { type?: string; payload?: Record<string, unknown> };
      if (!m?.type || !m.payload) return;
      if (m.type === 'file-list-response') {
        const p = m.payload as unknown as FileListResponsePayload;
        if (activeListRequestRef.current && activeListRequestRef.current !== p.requestId) return;
        activeListRequestRef.current = null;
        setRemotePath(p.path);
        setRemoteParentPath(p.parentPath);
        setRemoteEntries(p.entries);
        setRemoteError('');
        setRemoteLoading(false);
      } else if (m.type === 'file-list-error') {
        const p = m.payload as { requestId?: string; error?: string };
        activeListRequestRef.current = null;
        setRemoteError(p.error || '读取远端目录失败');
        setRemoteLoading(false);
      } else if (m.type === 'file-download-chunk') {
        const p = m.payload as unknown as FileDownloadChunkPayload;
        if (pausedIdsRef.current.has(p.requestId)) return;
        let map = downloadChunksByIdRef.current.get(p.requestId);
        if (!map) {
          map = new Map();
          downloadChunksByIdRef.current.set(p.requestId, map);
        }
        map.set(p.chunkIndex, p.dataBase64);
        const contiguous = countContiguousChunks(map);
        setTransfers((prev) => prev.map((t) =>
          t.id === p.requestId
            ? { ...t, totalChunks: p.totalChunks || t.totalChunks, completedChunks: contiguous, status: 'transferring' }
            : t,
        ));
      } else if (m.type === 'file-download-complete') {
        const p = m.payload as unknown as FileDownloadCompletePayload;
        if (pausedIdsRef.current.has(p.requestId)) return;
        void finishDownload(p);
      } else if (m.type === 'file-download-error') {
        const p = m.payload as { requestId: string; error: string };
        setTransfers((prev) => prev.map((t) =>
          t.id === p.requestId ? { ...t, status: 'error', error: p.error } : t,
        ));
      } else if (m.type === 'file-upload-progress') {
        const p = m.payload as { requestId: string; chunkIndex: number; totalChunks?: number };
        setTransfers((prev) => prev.map((t) =>
          t.id === p.requestId
            ? { ...t, completedChunks: Math.max(t.completedChunks, p.chunkIndex), totalChunks: p.totalChunks || t.totalChunks }
            : t,
        ));
      } else if (m.type === 'file-upload-complete') {
        const p = m.payload as { requestId: string };
        uploadChunksByIdRef.current.delete(p.requestId);
        setTransfers((prev) => prev.map((t) =>
          t.id === p.requestId ? { ...t, completedChunks: t.totalChunks, status: 'done', error: undefined } : t,
        ));
        requestRemoteList(remotePath, showHiddenRemote);
      } else if (m.type === 'file-upload-error') {
        const p = m.payload as { requestId: string; error: string };
        setTransfers((prev) => prev.map((t) =>
          t.id === p.requestId ? { ...t, status: 'error', error: p.error } : t,
        ));
      }
    });
  }, [open, onFileTransferMessage, finishDownload, remotePath, showHiddenRemote, requestRemoteList]);

  const pumpUploadChunks = useCallback(async (item: ResumableTransferItem, startChunkIndex: number) => {
    const chunks = uploadChunksByIdRef.current.get(item.id);
    if (!chunks) return;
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
      // Yield every 4 chunks so pause button remains responsive
      if (i % 4 === 3) {
        await new Promise((r) => window.setTimeout(r, 8));
      }
    }
    sendJsonRef.current({ type: 'file-upload-end', payload: { requestId: item.id } as FileUploadEndPayload });
  }, []);

  const handleDownloadSelected = useCallback(() => {
    if (selectedRemote.size === 0) return;
    for (const name of selectedRemote) {
      const entry = remoteEntries.find((e) => e.name === name);
      if (!entry || entry.type !== 'file') continue;
      const requestId = `fdl-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      const remoteFilePath = remotePath === '/' ? `/${name}` : `${remotePath}/${name}`;
      downloadChunksByIdRef.current.set(requestId, new Map());
      pausedIdsRef.current.delete(requestId);
      const item: ResumableTransferItem = {
        id: requestId,
        fileName: name,
        direction: 'download',
        remotePath: remoteFilePath,
        localDir: localPath,
        totalBytes: entry.size,
        totalChunks: Math.max(1, Math.ceil(entry.size / 16_384)),
        completedChunks: 0,
        status: 'transferring',
      };
      setTransfers((prev) => [item, ...prev]);
      const payload: FileDownloadRequestPayload = {
        requestId,
        remotePath: remoteFilePath,
        fileName: name,
        totalBytes: entry.size,
        startChunkIndex: 0,
      };
      sendJsonRef.current({ type: 'file-download-request', payload });
    }
    setSelectedRemote(new Set());
  }, [selectedRemote, remoteEntries, remotePath, localPath]);

  const handleUploadSelected = useCallback(async () => {
    const macFs = getMacFs();
    if (!macFs || selectedLocal.size === 0) return;
    const targetDir = remotePath.trim();
    if (!targetDir) {
      showToast('远端目录尚未就绪');
      return;
    }
    const names = Array.from(selectedLocal);
    setSelectedLocal(new Set());
    for (const name of names) {
      const entry = localEntries.find((e) => e.name === name);
      if (!entry || entry.type !== 'file') continue;
      const requestId = `ful-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      const fullLocalPath = localPath === '/' ? `/${name}` : `${localPath}/${name}`;
      try {
        const readResult = await macFs.readFile(fullLocalPath);
        if (!readResult.ok) throw new Error(readResult.error || '读取本地文件失败');
        const chunks = sliceBase64UploadChunks(readResult.dataBase64);
        uploadChunksByIdRef.current.set(requestId, chunks);
        const item: ResumableTransferItem = {
          id: requestId,
          fileName: name,
          direction: 'upload',
          remotePath: targetDir,
          localDir: localPath,
          totalBytes: entry.size,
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
          totalBytes: entry.size,
          totalChunks: 1,
          completedChunks: 0,
          status: 'error',
          error: err instanceof Error ? err.message : String(err),
        }, ...prev]);
      }
    }
  }, [selectedLocal, localEntries, localPath, remotePath, pumpUploadChunks, showToast]);

  const handlePauseTransfer = useCallback((id: string) => {
    pausedIdsRef.current.add(id);
    setTransfers((prev) => prev.map((t) => (t.id === id ? { ...t, status: 'paused' } : t)));
  }, []);

  const handleResumeTransfer = useCallback((item: ResumableTransferItem) => {
    pausedIdsRef.current.delete(item.id);
    if (item.direction === 'upload') {
      setTransfers((prev) => prev.map((t) => (t.id === item.id ? { ...t, status: 'transferring', error: undefined } : t)));
      void pumpUploadChunks(item, item.completedChunks);
      return;
    }
    const existingChunks = downloadChunksByIdRef.current.get(item.id) ?? new Map<number, string>();
    downloadChunksByIdRef.current.set(item.id, existingChunks);
    const startChunkIndex = countContiguousChunks(existingChunks);
    setTransfers((prev) => prev.map((t) =>
      t.id === item.id ? { ...t, completedChunks: startChunkIndex, status: 'transferring', error: undefined } : t,
    ));
    const payload: FileDownloadRequestPayload = {
      requestId: item.id,
      remotePath: item.remotePath,
      fileName: item.fileName,
      totalBytes: item.totalBytes,
      startChunkIndex,
    };
    sendJsonRef.current({ type: 'file-download-request', payload });
  }, [pumpUploadChunks]);

  if (!open) return null;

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
                  onDoubleClick={() => { if (isDir) requestRemoteList(fullPath, showHiddenRemote); }}
                  onClick={() => {
                    if (isDir) {
                      requestRemoteList(fullPath, showHiddenRemote);
                    } else {
                      setSelectedRemote((prev) => {
                        const next = new Set(prev);
                        if (next.has(entry.name)) next.delete(entry.name); else next.add(entry.name);
                        return next;
                      });
                    }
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
                    <span style={{ color: t.status === 'error' ? '#fca5a5' : t.status === 'done' ? '#86efac' : '#93c5fd' }}>
                      {t.status === 'done' ? '完成' : t.status === 'paused' ? `已暂停 ${pct}%` : t.status === 'error' ? `中断: ${t.error || '错误'}` : `${pct}%`}
                    </span>
                    {t.status === 'transferring' ? (
                      <button type="button" className="mac-secondary-button" style={{ minHeight: 22, padding: '0 6px', fontSize: 11 }} onClick={() => handlePauseTransfer(t.id)}>
                        ⏸ 暂停
                      </button>
                    ) : null}
                    {(t.status === 'paused' || t.status === 'error') ? (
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
            <button type="button" className="mac-secondary-button" style={{ minHeight: 24, padding: '0 8px', fontSize: 11 }} onClick={() => { void getMacFs()?.getDownloadDir().then((d) => { if (d) { setLocalPath(d); void loadLocalDir(d, showHiddenLocal); } }); }}>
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
                  onDoubleClick={() => { if (isDir) { setLocalPath(fullPath); void loadLocalDir(fullPath, showHiddenLocal); } }}
                  onClick={() => {
                    if (isDir) {
                      setLocalPath(fullPath);
                      void loadLocalDir(fullPath, showHiddenLocal);
                    } else {
                      setSelectedLocal((prev) => {
                        const next = new Set(prev);
                        if (next.has(entry.name)) next.delete(entry.name); else next.add(entry.name);
                        return next;
                      });
                    }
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
