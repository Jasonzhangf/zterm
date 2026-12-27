import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  decideFileBrowserPreview,
  joinFileBrowserPath,
  normalizeFileBrowserPath,
  projectFileBrowserDirectoryResult,
  resolveFileBrowserParentPath,
  type FileBrowserEntry,
} from '@zterm/shared';

export type WindowsFileSystemApi = NonNullable<NonNullable<Window['ztermWindows']>['fileSystem']>;

type PreviewState =
  | { kind: 'empty'; message: string }
  | { kind: 'loading'; fileName: string }
  | { kind: 'text'; fileName: string; text: string }
  | { kind: 'confirm-large-text'; entry: FileBrowserEntry; message: string }
  | { kind: 'binary-disabled'; fileName: string; message: string }
  | { kind: 'error'; fileName?: string; message: string };

function decodeBase64Text(dataBase64: string) {
  const binary = atob(dataBase64);
  const bytes = Uint8Array.from(binary, (value) => value.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

function formatBytes(bytes: number) {
return (bytes < 1024) ? (`${bytes} B`) : (bytes < 1024 * 1024) ? (`${(bytes / 1024).toFixed(1)} KB`) : (`${(bytes / (1024 * 1024)).toFixed(1)} MB`);
}

export function WindowsFileBrowserPanel({
  open,
  onClose,
  initialPath = '',
  fileSystem,
}: {
  open: boolean;
  onClose: () => void;
  initialPath?: string;
  fileSystem?: WindowsFileSystemApi;
}) {
const fsApi = useMemo(() => fileSystem ?? window.ztermWindows?.fileSystem ?? null, [fileSystem]);
const [pathInput, setPathInput] = useState(initialPath);
const [currentPath, setCurrentPath] = useState('');
const [entries, setEntries] = useState<FileBrowserEntry[]>([]);
const [selectedPath, setSelectedPath] = useState('');
const [loading, setLoading] = useState(false);
const [directoryError, setDirectoryError] = useState('');
const [preview, setPreview] = useState<PreviewState>({ kind: 'empty', message: '从左侧列表点击文本文件以预览内容。' });
const openDirectory = useCallback(async (requestedPath: string) => {
const targetPath = normalizeFileBrowserPath(requestedPath);
if ((!fsApi)) {
setDirectoryError('本地文件系统桥接不可用');
return;
}
if ((!targetPath)) {
setDirectoryError('请输入有效的目录路径');
return;
}
return (async () => {
setLoading(true);
setDirectoryError('');
setSelectedPath('');
setPreview({ kind: 'empty', message: '从左侧列表点击文本文件以预览内容。' });
try {
      const result = await fsApi.readdir(targetPath);
      const projection = projectFileBrowserDirectoryResult(result.ok
        ? {
            ok: true,
            path: result.path || targetPath,
            entries: result.entries.map((entry) => ({
              name: entry.name,
              type: entry.type === 'directory' ? 'directory' : 'file',
              sizeBytes: entry.size,
              modifiedMs: entry.modifiedMs ?? entry.modified * 1000,
              path: entry.path ?? joinFileBrowserPath(result.path || targetPath, entry.name),
            })),
          }
        : { ok: false, path: result.path || targetPath, error: result.error || '无法读取目录' });
      if ((projection.kind === 'error')) {
        setEntries([]);
        setDirectoryError(projection.kind === 'error' ? projection.error : '');
        return;
      }
      const directoryProjection = projection as { path: string; entries: FileBrowserEntry[] };
      setCurrentPath(directoryProjection.path);
      setPathInput(directoryProjection.path);
      setEntries(directoryProjection.entries);
    } catch (error) {
      setEntries([]);
      setDirectoryError(error instanceof Error ? error.message : String(error));
    } finally {
      setLoading(false);
    }
})();
}, [fsApi]);
useEffect(() => {
if ((!open)) return undefined;
setPathInput(initialPath);
if ((initialPath)) void openDirectory(initialPath);
return undefined;
}, [initialPath, open, openDirectory]);
const readPreview = useCallback(async (entry: FileBrowserEntry, confirmedLargeText = false) => {
if ((!fsApi)) {
setPreview({ kind: 'error', fileName: entry.name, message: '本地文件系统桥接不可用' });
return;
}
return (async () => {
const decision = decideFileBrowserPreview(entry, { confirmedLargeText });
if ((decision.kind === 'confirm-large-text')) {
setPreview({ kind: 'confirm-large-text', entry, message: `文件大小 ${formatBytes(decision.sizeBytes)}，确认后预览` });
return;
}
if ((decision.kind === 'binary-disabled')) {
setPreview({ kind: 'binary-disabled', fileName: entry.name, message: decision.reason });
return;
}
if ((decision.kind !== 'text')) return undefined;
return (async () => {
const filePath = entry.path ?? joinFileBrowserPath(currentPath, entry.name);
setPreview({ kind: 'loading', fileName: entry.name });
const result = await fsApi.readFile(filePath);
if ((!result.ok)) {
setPreview({ kind: 'error', fileName: entry.name, message: result.error || '无法读取文件' });
return;
}
return (async () => {
setPreview({ kind: 'text', fileName: entry.name, text: decodeBase64Text(result.dataBase64) });
})();
})();
})();
}, [currentPath, fsApi]);
if ((!open)) return null;
const parentPath = currentPath ? resolveFileBrowserParentPath(currentPath) : null;
const chooseDirectory = async () => {
if ((!fsApi)) {
setDirectoryError('本地文件系统桥接不可用');
return;
}
return (async () => {
const result = await fsApi.selectDirectory();
if ((result.ok && result.path)) void openDirectory(result.path);
else ((!result.canceled) ? (() => { setDirectoryError(result.error || '选择目录失败'); })() : undefined);
})();
};
return (
    <section className="windows-file-browser" role="dialog" aria-label="本地文件浏览器">
      <header className="file-browser-toolbar">
        <input aria-label="本地路径" placeholder="输入本地目录路径" value={pathInput} onChange={(event) => setPathInput(event.target.value)} />
        <button onClick={() => void openDirectory(pathInput)}>打开</button>
        <button onClick={() => void chooseDirectory()}>选择目录</button>
        <button disabled={!parentPath} onClick={() => parentPath && void openDirectory(parentPath)}>上一级</button>
        <button className="file-browser-close" aria-label="关闭文件浏览器" onClick={onClose}>×</button>
      </header>
      <div className="file-browser-current" title={currentPath}>{currentPath || '尚未选择目录'}</div>
      <div className="file-browser-body">
        <div className="file-browser-list">
          {loading ? <div className="file-browser-empty">加载中…</div> : null}
          {!loading && directoryError ? <div className="file-browser-error" data-testid="windows-file-browser-error">{directoryError}</div> : null}
          {!loading && !directoryError && entries.length === 0 ? (
            <div className="file-browser-empty empty-state" data-testid="windows-file-browser-empty">
              <div className="empty-state-title">{currentPath ? '此目录为空' : '尚未打开目录'}</div>
              <div className="empty-state-hint">
                {currentPath ? '当前目录中没有可显示的文件或子目录。' : '在上方输入路径并点击「打开」，或点击「选择目录」浏览本地文件。'}
              </div>
            </div>
          ) : null}
          {!loading && !directoryError ? entries.map((entry) => (
            <button
              key={`${entry.type}:${entry.name}`}
              className="file-browser-entry"
              data-entry-type={entry.type}
              data-selected={selectedPath === entry.path ? 'true' : 'false'}
              onClick={() => {
                const entryPath = entry.path ?? joinFileBrowserPath(currentPath, entry.name);
                setSelectedPath(entryPath);
                                if ((entry.type === 'directory')) void openDirectory(entryPath);
                else void readPreview(entry);
              }}
            >
              <span className="file-browser-kind">{entry.type === 'directory' ? '目录' : '文件'}</span>
              <span className="file-browser-name">{entry.name}</span>
              {entry.type === 'file' ? <span className="file-browser-size">{formatBytes(entry.sizeBytes)}</span> : null}
            </button>
          )) : null}
        </div>
        <div className="file-browser-preview">
          {preview.kind === 'empty' ? (
            <div className="file-browser-empty empty-state" data-testid="windows-file-preview-empty">
              <div className="empty-state-title">未选择文件</div>
              <div className="empty-state-hint">{preview.message}</div>
            </div>
          ) : null}
          {preview.kind === 'loading' ? <span className="file-browser-empty">正在加载 {preview.fileName}…</span> : null}
          {preview.kind === 'text' ? <><h2>{preview.fileName}</h2><pre data-testid="windows-file-preview-text">{preview.text}</pre></> : null}
          {preview.kind === 'confirm-large-text' ? <div className="file-browser-confirm"><span>{preview.message}</span><button data-testid="windows-file-preview-confirm" onClick={() => void readPreview(preview.entry, true)}>继续预览</button></div> : null}
          {preview.kind === 'binary-disabled' ? <button disabled data-testid="windows-file-preview-disabled">{preview.message}</button> : null}
          {preview.kind === 'error' ? <div className="file-browser-error" data-testid="windows-file-preview-error">{preview.message}</div> : null}
        </div>
      </div>
    </section>
  );
}
