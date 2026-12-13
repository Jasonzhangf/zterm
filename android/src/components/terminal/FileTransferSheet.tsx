import { useCallback, useEffect, useRef, useState } from "react";
import {
  projectTransferRowView,
} from "@zterm/shared";
import { MINIMAL_ICON_SPECS } from "@zterm/shared/ui/minimal-icons";
import type { FileTransferSessionRuntime } from "../../lib/file-transfer-session-runtime";

import {
  DEFAULT_LOCAL_DOWNLOAD_DIR,
  VERIFICATION_LOCAL_DOWNLOAD_DIR,
} from "../../lib/file-transfer-sheet-constants";

import {
  formatBytes,
  shortenDisplayPath,
  isTextPreviewFileName,
  normalizeLocalDisplayPath,
  joinLocalDisplayPath,
  getParentLocalDisplayPath,
  compareFileEntries,
} from "../../lib/file-transfer-sheet-helpers";

import {
  claimZtermVerificationDownload,
  onZtermVerificationDownload,
} from "../../lib/zterm-verification-queue";
import {
  sendBoundedFileUploadChunks,
} from "../../lib/file-transfer-throughput-runtime";
import { StoragePermissionPlugin } from "../../plugins/StoragePermissionPlugin";
import { FILE_TRANSFER_WIRE_CHUNK_BYTES, FILE_TRANSFER_WIRE_FRAME_MAX_CHARS } from "@zterm/shared/protocol";
import { AmbientButton } from "../ambient";
import { useFileTransferPreviewDomain } from "./useFileTransferPreviewDomain";
import { FileTransferPreviewPanel } from "./FileTransferPreviewPanel";
import {
  buildTransferSheetContainerStyle,
  buildTransferSheetOverlayStyle,
} from "./transfer-sheet-layout";
import type {
  FileEntry,
  FileListRequestPayload,
  TransferProgress,
} from "../../lib/types";
import type { FileTransferSheetProps } from "../../lib/plugin-file-browser/file-browser-contract";
export type { FileTransferSheetProps } from "../../lib/plugin-file-browser/file-browser-contract";

const FILE_CHUNK_SIZE = FILE_TRANSFER_WIRE_CHUNK_BYTES; // must match daemon wire chunk
// Upload flow control counts acknowledged chunks. Downloads already report bytes.
const progressBytes = {
  upload: (t: TransferProgress) => Math.min(t.totalBytes, t.transferredBytes * FILE_CHUNK_SIZE),
  download: (t: TransferProgress) => t.transferredBytes,
} satisfies Record<TransferProgress["direction"], (t: TransferProgress) => number>;
const SHEET_TEXT = "var(--zterm-panel-text)";
const SHEET_MUTED = "var(--zterm-panel-muted)";
const SHEET_BORDER = "var(--zterm-panel-border)";
const SHEET_SURFACE = "var(--zterm-panel-surface)";
const SHEET_ACCENT = "var(--zterm-panel-accent)";
const SHEET_DANGER = "var(--zterm-panel-danger)";

interface RemoteFileEntry extends FileEntry {}
interface LocalFileEntry {
  name: string;
  type: "file" | "directory";
  size: number;
  modified: number;
  mimeType?: string;
  uri?: string;
}

function FileEntryGlyph({ type }: { type: FileEntry["type"] | LocalFileEntry["type"] }) {
  const directory = type === "directory";
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" style={{ display: "block", flexShrink: 0 }}>
      {directory ? (
        <path d="M3 6.5A1.5 1.5 0 0 1 4.5 5h5l2 2h8A1.5 1.5 0 0 1 21 8.5v8A1.5 1.5 0 0 1 19.5 18h-15A1.5 1.5 0 0 1 3 16.5z" />
      ) : (
        <path d="M6 3.5h8l4 4v13H6zM14 3.5v4h4" />
      )}
    </svg>
  );
}


type FileSortField = "name" | "modified";
type FileSortDirection = "asc" | "desc";

function resolvePrimaryTransferLabel(
  direction: "upload" | "download",
  selectedCount: number,
) {
  return direction === "download"
    ? `下载 ${selectedCount} 项`
    : `上传 ${selectedCount} 项`;
}

const headerStyle = {
  padding: "12px 14px 8px",
  display: "flex",
  alignItems: "center",
  justifyContent: "space-between",
  flexShrink: 0,
};

const fileListContainerStyle = {
  flex: 1,
  minHeight: 0,
  overflowY: "auto" as const,
  WebkitOverflowScrolling: "touch" as const,
  padding: "4px 10px",
};

const fileRowStyle = {
  display: "flex",
  alignItems: "center",
  gap: "8px",
  padding: "8px 10px",
  borderRadius: "10px",
  cursor: "pointer",
};

const fileCheckboxStyle = (checked: boolean) => ({
  width: "18px",
  height: "18px",
  borderRadius: "4px",
  border: checked
    ? `2px solid ${SHEET_ACCENT}`
    : `2px solid ${SHEET_BORDER}`,
  background: checked ? "var(--zterm-panel-active)" : "transparent",
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  padding: 0,
  flexShrink: 0,
  color: SHEET_ACCENT,
  fontSize: "12px",
  fontWeight: 800,
  cursor: "pointer",
});

const pathBreadcrumbStyle = {
  fontSize: "12px",
  color: SHEET_MUTED,
  padding: "2px 10px 6px",
  display: "flex",
  alignItems: "center",
  gap: "4px",
  flexShrink: 0,
  overflowX: "auto" as const,
  whiteSpace: "nowrap" as const,
};

const actionButtonStyle = (bg: string, color: string) => ({
  minHeight: "36px",
  padding: "0 14px",
  borderRadius: "12px",
  border: `1px solid ${SHEET_BORDER}`,
  background: bg,
  color,
  fontWeight: 700,
  fontSize: "14px",
  cursor: "pointer",
  flexShrink: 0,
});

const sectionLabelStyle = {
  fontSize: "13px",
  fontWeight: 700,
  color: SHEET_TEXT,
  padding: "6px 10px 2px",
  flexShrink: 0,
  display: "flex",
  alignItems: "center",
  justifyContent: "space-between",
};

const progressRowStyle = {
  display: "flex",
  alignItems: "center",
  gap: "8px",
  padding: "4px 10px",
  fontSize: "12px",
  color: SHEET_MUTED,
};

const sortControlStyle = {
  display: "flex",
  alignItems: "center",
  gap: "6px",
  flexShrink: 0,
};

type FileEntryOpenIntent =
  | 'enter-directory'
  | 'preview-text'
  | 'unsupported-browser-preview'
  | 'toggle-select';

const FILE_ENTRY_OPEN_DECISION_TABLE: ReadonlyArray<{
  readonly intent: FileEntryOpenIntent;
  readonly matches: (ctx: { isDirectory: boolean; canPreviewText: boolean; browserMode: boolean }) => boolean;
}> = [
  { intent: 'enter-directory', matches: (ctx) => ctx.isDirectory },
  { intent: 'preview-text', matches: (ctx) => ctx.canPreviewText },
  { intent: 'unsupported-browser-preview', matches: (ctx) => ctx.browserMode },
  { intent: 'toggle-select', matches: () => true },
];

function resolveFileEntryOpenIntent(ctx: {
  isDirectory: boolean;
  canPreviewText: boolean;
  browserMode: boolean;
}): FileEntryOpenIntent {
  return FILE_ENTRY_OPEN_DECISION_TABLE.find((row) => row.matches(ctx))?.intent ?? 'toggle-select';
}

const TRANSFER_ROW_STATUS_COERCE_TABLE: Readonly<Record<string, 'done' | 'error' | 'transferring'>> = {
  done: 'done',
  error: 'error',
};

export function FileTransferSheet({
  open,
  remoteCwd,
  onClose,
  sendJson,
  onFileTransferMessage,
  fileTransferRuntime,
  onFileTransferStateChange,
  avoidSide = null,
  mode = "sync",
  daemonFileScopeId = "",
  terminalShellSkin = "light",
  embedded = false,
}: FileTransferSheetProps) {
  const browserMode = mode === "browser";
  const sendJsonRef = useRef(sendJson);
  const resetPreviewStateRef = useRef<() => void>(() => {});
  useEffect(() => {
    sendJsonRef.current = sendJson;
  }, [sendJson]);
  const localPathRef = useRef(DEFAULT_LOCAL_DOWNLOAD_DIR);

  // Remote state
  const fileTransferRuntimeRef = useRef(fileTransferRuntime);
  const openSheetRef = useRef<AbortController | null>(null);
  fileTransferRuntimeRef.current = fileTransferRuntime;
  const [, forceRuntimeTick] = useState(0);
  const runtimeState = fileTransferRuntimeRef.current.getState();
  const remotePath = runtimeState.remotePath;
  const remoteEntries = runtimeState.remoteEntries as RemoteFileEntry[];
  const remoteParentPath = runtimeState.remoteParentPath;
  const remoteLoading = runtimeState.remoteLoading;
  const remoteError = runtimeState.remoteError;
  const [selectedRemote, setSelectedRemote] = useState<Set<string>>(new Set());
  const [remoteSortField, setRemoteSortField] =
    useState<FileSortField>("name");
  const [remoteSortDirection, setRemoteSortDirection] =
    useState<FileSortDirection>("asc");

  // Local state
  const [localPath, setLocalPath] = useState(DEFAULT_LOCAL_DOWNLOAD_DIR);
  const [localEntries, setLocalEntries] = useState<LocalFileEntry[]>([]);
  const [localLoading, setLocalLoading] = useState(false);
  const [localPermissionGranted, setLocalPermissionGranted] = useState<
    boolean | null
  >(null);
  const [localPermissionError, setLocalPermissionError] = useState<
    string | null
  >(null);
  const [localListError, setLocalListError] = useState<string | null>(null);
  const [selectedLocal, setSelectedLocal] = useState<Set<string>>(new Set());
  const [localSortField, setLocalSortField] = useState<FileSortField>("name");
  const [localSortDirection, setLocalSortDirection] =
    useState<FileSortDirection>("asc");
  const resetScopeKey = `${open ? "open" : "closed"}\u0000${remoteCwd}\u0000${daemonFileScopeId}`;

  useEffect(() => {
    localPathRef.current = localPath;
  }, [localPath]);

  // Direction
  const [direction, setDirection] = useState<"upload" | "download">("download");

  // Transfers
  const transfers = runtimeState.transfers as TransferProgress[];
  const preview = runtimeState.preview;
  const visibleRemoteEntries = [...remoteEntries].sort((a, b) =>
    compareFileEntries(a, b, remoteSortField, remoteSortDirection),
  );
  const visibleLocalEntries = [...localEntries].sort((a, b) =>
    compareFileEntries(a, b, localSortField, localSortDirection),
  );

  const renderSortControls = (
    sortField: FileSortField,
    setSortField: (field: FileSortField) => void,
    sortDirection: FileSortDirection,
    setSortDirection: (direction: FileSortDirection) => void,
  ) => (
    <div style={sortControlStyle}>
      <AmbientButton
        type="button"
        onClick={() =>
          setSortField(sortField === "name" ? "modified" : "name")
        }
        style={{
          ...actionButtonStyle("transparent", SHEET_MUTED),
          minHeight: "24px",
          padding: "0 8px",
          fontSize: "11px",
        }}
      >
        {sortField === "name" ? "按名称" : "按时间"}
      </AmbientButton>
      <AmbientButton
        type="button"
        onClick={() =>
          setSortDirection(sortDirection === "asc" ? "desc" : "asc")
        }
        style={{
          ...actionButtonStyle("transparent", SHEET_MUTED),
          minHeight: "24px",
          padding: "0 8px",
          fontSize: "11px",
        }}
      >
        {sortDirection === "asc" ? "正序" : "倒序"}
      </AmbientButton>
    </div>
  );

  // Request remote file list
  const requestRemoteList = useCallback((path: string) => {
    const request = fileTransferRuntimeRef.current.requestRemoteList(
      path,
      true,
    );
    const payload: FileListRequestPayload = request.message.payload;
    sendJsonRef.current?.({ type: "file-list-request", payload });
    forceRuntimeTick((value) => value + 1);
  }, []);

  useEffect(() => {
    if (!open) {
      return;
    }

    const initialRemotePath = remoteCwd.trim();
    const sheet = new AbortController();
    openSheetRef.current = sheet;
    fileTransferRuntimeRef.current.open(initialRemotePath, daemonFileScopeId);
    setSelectedRemote(new Set());
    setSelectedLocal(new Set());
    resetPreviewStateRef.current();
    setDirection("download");
    forceRuntimeTick((value) => value + 1);
    requestRemoteList(initialRemotePath);
    return () => sheet.abort();
  }, [open, remoteCwd, resetScopeKey, requestRemoteList, fileTransferRuntime]);

  const checkLocalStoragePermission = useCallback(async () => {
    try {
      const status = await StoragePermissionPlugin.check();
      setLocalPermissionGranted(status.granted);
      setLocalPermissionError(
        status.granted
          ? null
          : "本地文件同步需要存储权限；已尝试拉起授权页，请完成授权后返回此页面。",
      );
      return status.granted;
    } catch (error) {
      setLocalPermissionGranted(false);
      setLocalPermissionError(
        error instanceof Error ? error.message : String(error),
      );
      return false;
    }
  }, []);

  const ensureLocalStoragePermission = useCallback(
    async (requestIfMissing: boolean) => {
      const granted = await checkLocalStoragePermission();
      if (granted || !requestIfMissing) {
        return granted;
      }
      try {
        const requestedStatus = await StoragePermissionPlugin.request();
        setLocalPermissionGranted(requestedStatus.granted);
        setLocalPermissionError(
          requestedStatus.granted
            ? null
            : "本地文件同步需要存储权限；已尝试拉起授权页，请完成授权后返回此页面。",
        );
        return requestedStatus.granted;
      } catch (error) {
        setLocalPermissionGranted(false);
        setLocalPermissionError(
          error instanceof Error ? error.message : String(error),
        );
        return false;
      }
    },
    [checkLocalStoragePermission],
  );

  // Load local directory
  const loadLocalDir = useCallback(
    async (path: string, options?: { requestPermission?: boolean }) => {
      const normalizedPath = normalizeLocalDisplayPath(path);
      setLocalLoading(true);
      setLocalListError(null);
      try {
        const permissionGranted = await ensureLocalStoragePermission(
          options?.requestPermission ?? false,
        );
        if (!permissionGranted) {
          setLocalEntries([]);
          return;
        }
        const result = await StoragePermissionPlugin.readdir({
          path: normalizedPath,
        });
        const entries: LocalFileEntry[] = [];
        for (const entry of result.files) {
          const type = entry.type === "directory" ? "directory" : "file";
          entries.push({
            name: entry.name,
            type,
            size: entry.size,
            modified: entry.modified,
            uri: entry.uri,
          });
        }
        entries.sort((a, b) => {
          if (a.type !== b.type) return a.type === "directory" ? -1 : 1;
          return a.name.localeCompare(b.name);
        });
        setLocalEntries(entries);
        setLocalPath(normalizedPath);
      } catch (err) {
        console.warn("[FileTransferSheet] local readdir failed:", err);
        setLocalEntries([]);
        setLocalListError(
          `本地目录读取失败：${err instanceof Error ? err.message : String(err)}`,
        );
      } finally {
        setLocalLoading(false);
      }
    },
    [ensureLocalStoragePermission],
  );

  useEffect(() => {
    if (open && !browserMode && localPath) {
      loadLocalDir(localPath, { requestPermission: true });
    }
  }, [browserMode, open, localPath, loadLocalDir]);

  useEffect(() => {
    if (!open || browserMode) {
      return;
    }
    const refreshLocalAccess = () => {
      void loadLocalDir(localPath, { requestPermission: false });
    };
    const handleVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        refreshLocalAccess();
      }
    };
    window.addEventListener("focus", refreshLocalAccess);
    document.addEventListener("visibilitychange", handleVisibilityChange);
    return () => {
      window.removeEventListener("focus", refreshLocalAccess);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  }, [browserMode, open, localPath, loadLocalDir]);

  // Listen for daemon file-transfer messages
  useEffect(() => {
    return onFileTransferStateChange(() => {
      forceRuntimeTick((value) => value + 1);
    });
  }, [onFileTransferStateChange]);

  const bumpRuntimeTick = useCallback(() => {
    forceRuntimeTick((value) => value + 1);
  }, []);

  const {
    previewEditorRef,
    previewOpen,
    previewEditorText,
    previewSaveStatus,
    previewSaving,
    previewSource,
    externalEditCopy,
    saveDisabledForPreview,
    localOpenDisabledForPreview,
    syncCopyDisabledForPreview,
    resetPreviewState,
    setUnsupportedRemotePreviewError,
    previewRemoteTextFile,
    previewLocalTextFile,
    closePreview,
    openInlinePreviewEditor,
    savePreviewToRemote,
    openPreviewInLocalEditor,
    syncExternalEditCopyToRemote,
    handlePreviewEditorTextChange,
  } = useFileTransferPreviewDomain({
    fileTransferRuntimeRef,
    sendJsonRef,
    preview,
    remotePath,
    localPath,
    daemonFileScopeId,
    browserMode,
    forceRuntimeTick: bumpRuntimeTick,
    requestRemoteList,
    checkLocalStoragePermission,
    ensureLocalStoragePermission,
    loadLocalDir,
  });
  resetPreviewStateRef.current = resetPreviewState;

  // Toggle selection
  const toggleRemote = useCallback((name: string) => {
    setSelectedRemote((prev) => {
      const next = new Set(prev);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });
  }, []);

  const toggleLocal = useCallback((name: string) => {
    setSelectedLocal((prev) => {
      const next = new Set(prev);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });
  }, []);

  const navigateRemotePath = useCallback(
    (path: string) => {
      setSelectedRemote(new Set());
      requestRemoteList(path);
    },
    [requestRemoteList],
  );

  // Start transfer
  const startTransfer = useCallback(async () => {
    if (direction === "download") {
      // Download selected remote files
      const batchGeneration =
        fileTransferRuntimeRef.current.getCurrentDownloadGeneration();
      for (const name of selectedRemote) {
        if (
          fileTransferRuntimeRef.current.getCurrentDownloadGeneration() !==
          batchGeneration
        ) {
          break;
        }
        const entry = remoteEntries.find((e) => e.name === name);
        if (!entry || entry.type !== "file") continue;
        const request = fileTransferRuntimeRef.current.startDownload(
          { name, size: entry.size },
          remotePath,
          {
            scopeId: daemonFileScopeId,
            downloadDir: normalizeLocalDisplayPath(
              localPathRef.current || DEFAULT_LOCAL_DOWNLOAD_DIR,
            ),
          },
          { generation: batchGeneration },
        );
        forceRuntimeTick((value) => value + 1);
        if (request.message) sendJson?.(request.message);
        try {
          await request.waitForDone();
        } catch (error) {
          forceRuntimeTick((value) => value + 1);
          break;
        }
        if (!request.isCurrentSession()) {
          break;
        }
      }
      setSelectedRemote(new Set());
    } else {
      // Upload selected local files
      const runtime = fileTransferRuntimeRef.current;
      const sheet = openSheetRef.current;
      const generation = runtime.getCurrentDownloadGeneration();
      const currentBatch = () => sheet?.signal.aborted === false && runtime === fileTransferRuntimeRef.current
        && generation === runtime.getCurrentDownloadGeneration();
      if (!(await checkLocalStoragePermission()) || !currentBatch()) {
        return;
      }
      for (const name of selectedLocal) {
        if (!currentBatch()) return;
        const entry = localEntries.find((e) => e.name === name);
        if (!entry || entry.type !== "file") continue;
        let uploadRequest: ReturnType<FileTransferSessionRuntime["startUpload"]> | null = null;
        try {
          const targetDir = remotePath.trim();
          if (!targetDir) {
            throw new Error("remote path unavailable");
          }
          const sourcePath = joinLocalDisplayPath(localPath, name);
          const chunkCount = Math.max(1, Math.ceil(entry.size / FILE_CHUNK_SIZE));
          uploadRequest = runtime.startUpload(
            { name, size: entry.size },
            targetDir,
            chunkCount,
          );
          const currentUploadRequest = uploadRequest;
          forceRuntimeTick((value) => value + 1);
          sendJson?.(currentUploadRequest.startMessage);

          const dispatchUploadChunk = (
            chunkIndex: number,
            dataBase64: string,
          ) => {
            const chunkMessage = currentUploadRequest.buildChunkMessage(
              chunkIndex,
              dataBase64,
            );
            const encodedFrameChars = JSON.stringify(chunkMessage).length;
            if (encodedFrameChars > FILE_TRANSFER_WIRE_FRAME_MAX_CHARS) {
              throw new Error(
                `upload chunk ${chunkIndex} wire frame too large: ${encodedFrameChars} chars`,
              );
            }
            sendJson?.(chunkMessage);
          };
          await sendBoundedFileUploadChunks({
            isActive: () => currentBatch() && currentUploadRequest.isActive(),
            totalChunks: chunkCount,
            waitForProgress: currentUploadRequest.waitForProgress,
            resume: currentUploadRequest.resumePolicy,
            readChunk: async (chunkIndex) => {
              const offset = chunkIndex * FILE_CHUNK_SIZE;
              const length =
                entry.size === 0
                  ? 0
                  : Math.min(FILE_CHUNK_SIZE, Math.max(0, entry.size - offset));
              const readResult = await StoragePermissionPlugin.readFileChunk({
                path: sourcePath,
                offset,
                length,
              });
              if (readResult.bytesRead !== length) {
                throw new Error(`local upload chunk ${chunkIndex} returned ${readResult.bytesRead} of ${length} bytes`);
              }
              return typeof readResult.data === "string" ? readResult.data : "";
            },
            sendChunk: dispatchUploadChunk,
          });
          if (!currentBatch()) return;
          if (currentUploadRequest.isActive()) sendJson?.(currentUploadRequest.endMessage);
          await currentUploadRequest.waitForDone();
        } catch (err) {
          if (!currentBatch()) return;
          if (uploadRequest) {
            runtime.markTransferError(
              uploadRequest.requestId,
              err instanceof Error ? err.message : String(err),
            );
          } else {
            const requestId = `ful-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
            runtime.appendTransferError({
              id: requestId,
              fileName: name,
              direction: "upload",
              totalBytes: entry.size,
              transferredBytes: 0,
              status: "error",
              error: String(err),
            });
          }
          forceRuntimeTick((value) => value + 1);
        }
      }
      if (!currentBatch()) return;
      setSelectedLocal(new Set());
      // Refresh remote list
      requestRemoteList(remotePath);
    }
  }, [
    checkLocalStoragePermission,
    direction,
    selectedRemote,
    selectedLocal,
    remoteEntries,
    localEntries,
    remotePath,
    localPath,
    sendJson,
    requestRemoteList,
  ]);

  // Verification fast-path automation used only for installed-app download
  // replay evidence. The sheet owns the one-shot claim so launch-time intent
  // cannot be consumed before the file browser is mounted.
  const [fastPathTarget, setFastPathTarget] = useState<{
    remotePath: string;
    fileName: string;
    size?: number;
  } | null>(null);

  useEffect(() => {
    if (!open) {
      setFastPathTarget(null);
      return;
    }
  }, [open, remoteCwd]);

  useEffect(() => {
    const handleVerificationIntent = () => {
      const target = claimZtermVerificationDownload();
      if (!target?.fileName) {
        return;
      }
      setFastPathTarget({
        remotePath: target.remotePath || remoteCwd,
        fileName: target.fileName,
        size: target.size,
      });
    };

    handleVerificationIntent();
    return onZtermVerificationDownload(handleVerificationIntent);
  }, [remoteCwd]);

  useEffect(() => {
    if (!open || !fastPathTarget) {
      return;
    }
    if (!daemonFileScopeId) {
      console.error('[FileTransferSheet] fast-path download failed: missing daemon file scope', fastPathTarget);
      return;
    }
    if (typeof fastPathTarget.size === 'number') {
      setFastPathTarget(null);
      void (async () => {
        if (!fastPathTarget) {
          return;
        }
        const batchGeneration =
          fileTransferRuntimeRef.current.getCurrentDownloadGeneration();
        const request = fileTransferRuntimeRef.current.startDownload(
          { name: fastPathTarget.fileName, size: fastPathTarget.size! },
          fastPathTarget.remotePath,
          {
            scopeId: daemonFileScopeId,
            downloadDir: fastPathTarget
              ? VERIFICATION_LOCAL_DOWNLOAD_DIR
              : normalizeLocalDisplayPath(
                  localPathRef.current || DEFAULT_LOCAL_DOWNLOAD_DIR,
                ),
          },
          { generation: batchGeneration },
        );
        forceRuntimeTick((value) => value + 1);
        if (request.message) {
          sendJson?.(request.message);
        }
        await request.waitForDone();
        forceRuntimeTick((value) => value + 1);
      })().catch((error: unknown) => {
        console.error('[FileTransferSheet] fast-path download failed', error);
      });
      return;
    }
    if (fastPathTarget.remotePath !== remotePath) {
      requestRemoteList(fastPathTarget.remotePath);
      return;
    }
    const entry = remoteEntries.find((candidate) => (
      candidate.name === fastPathTarget.fileName
    ));
    if (!entry || entry.type !== 'file') {
      const retry = window.setTimeout(() => {
        requestRemoteList(remotePath);
      }, 350);
      return () => {
        window.clearTimeout(retry);
      };
    }
    setFastPathTarget(null);
    void (async () => {
      const batchGeneration =
        fileTransferRuntimeRef.current.getCurrentDownloadGeneration();
      const request = fileTransferRuntimeRef.current.startDownload(
        { name: entry.name, size: entry.size },
        remotePath,
        {
          scopeId: daemonFileScopeId,
          downloadDir: VERIFICATION_LOCAL_DOWNLOAD_DIR,
        },
        { generation: batchGeneration },
      );
      forceRuntimeTick((value) => value + 1);
      if (request.message) {
        sendJson?.(request.message);
      }
      await request.waitForDone();
      forceRuntimeTick((value) => value + 1);
    })().catch((error: unknown) => {
      console.error('[FileTransferSheet] fast-path download failed', error);
    });
  }, [
    daemonFileScopeId,
    fastPathTarget,
    open,
    remoteEntries,
    remotePath,
    requestRemoteList,
    sendJson,
    ensureLocalStoragePermission,
  ]);

  if (!open) return null;

  return (
    <div
      className="zterm-terminal-shell zterm-file-sheet-overlay"
      data-testid="file-transfer-overlay"
      data-avoid-side={avoidSide || undefined}
      data-terminal-shell-skin={terminalShellSkin}
      style={embedded
        ? { position: "static", inset: "auto", zIndex: "auto", background: "transparent", display: "flex", alignItems: "stretch", justifyContent: "stretch", height: "100%" }
        : buildTransferSheetOverlayStyle(avoidSide)}
      onClick={onClose}
    >
      <div
        className="zterm-file-sheet"
        data-testid="file-transfer-sheet"
        data-layout={avoidSide ? "side" : "bottom"}
        data-preview-open={previewOpen ? "true" : undefined}
        style={embedded
          ? { ...buildTransferSheetContainerStyle(null, mode), width: "100%", height: "100%", maxHeight: "none", border: 0, borderRadius: 0, boxShadow: "none" }
          : buildTransferSheetContainerStyle(avoidSide, mode)}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div style={headerStyle}>
          <div
            style={{
              fontSize: "17px",
              fontWeight: 800,
              color: SHEET_TEXT,
            }}
          >
            {browserMode ? "文件浏览" : "文件同步"}
          </div>
          <AmbientButton
            type="button"
            onClick={onClose}
            style={actionButtonStyle(SHEET_SURFACE, SHEET_TEXT)}
          >
            ✕
          </AmbientButton>
        </div>

        {/* Remote panel */}
        {!sendJson || !onFileTransferMessage ? (
          <div
            data-testid="file-transfer-unavailable"
            style={{
              margin: "0 10px 8px",
              padding: "10px 12px",
              borderRadius: "12px",
              border: `1px solid ${SHEET_BORDER}`,
              color: SHEET_MUTED,
              background: SHEET_SURFACE,
              fontSize: "13px",
              lineHeight: 1.45,
            }}
          >
            {browserMode
              ? "文件浏览通道未就绪，请先等待当前 session 连接完成。"
              : "文件同步通道未就绪，请先等待当前 session 连接完成。"}
          </div>
        ) : null}

        <>
          <div style={sectionLabelStyle}>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
              <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" style={{ width: 14, height: 14, flexShrink: 0 }}>
                {MINIMAL_ICON_SPECS.display.rects?.map((r, i) => <rect key={i} x={r.x} y={r.y} width={r.width} height={r.height} rx={r.rx} />)}
                {MINIMAL_ICON_SPECS.display.paths.map((d, i) => <path key={i} d={d} />)}
              </svg>
              远程: {shortenDisplayPath(remotePath)}
            </span>
            {renderSortControls(
              remoteSortField,
              setRemoteSortField,
              remoteSortDirection,
              setRemoteSortDirection,
            )}
          </div>
          <div style={pathBreadcrumbStyle}>
            <AmbientButton
              type="button"
              onClick={() =>
                remoteParentPath && navigateRemotePath(remoteParentPath)
              }
              style={{
                ...actionButtonStyle("transparent", SHEET_ACCENT),
                minHeight: "24px",
                padding: "0 6px",
                fontSize: "12px",
              }}
            >
              ← 上级
            </AmbientButton>
            <span style={{ color: SHEET_MUTED }}>
              {shortenDisplayPath(remotePath)}
            </span>
          </div>
          <div
            style={{
              ...fileListContainerStyle,
              maxHeight: browserMode ? "60vh" : "28vh",
              flex: "none",
            }}
          >
            {remoteLoading ? (
              <div
                style={{
                  padding: "20px",
                  textAlign: "center",
                  color: SHEET_MUTED,
                }}
              >
                加载中…
              </div>
            ) : remoteError ? (
              <div
                data-testid="file-transfer-remote-error"
                style={{
                  padding: "20px",
                  textAlign: "center",
                  color: SHEET_DANGER,
                  lineHeight: 1.5,
                }}
              >
                远程目录读取失败：{remoteError}
              </div>
            ) : visibleRemoteEntries.length === 0 ? (
              <div
                style={{
                  padding: "20px",
                  textAlign: "center",
                  color: SHEET_MUTED,
                }}
              >
                空目录
              </div>
            ) : (
              visibleRemoteEntries.map((entry) => (
                <div
                  key={entry.name}
                  style={fileRowStyle}
                  onClick={() => {
                    const intent = resolveFileEntryOpenIntent({
                      isDirectory: entry.type === "directory",
                      canPreviewText: entry.type !== "directory" && previewRemoteTextFile(entry),
                      browserMode,
                    });
                    const handlers: Record<FileEntryOpenIntent, () => void> = {
                      'enter-directory': () => navigateRemotePath(remotePath === "/" ? `/${entry.name}` : `${remotePath}/${entry.name}`),
                      'preview-text': () => {},
                      'unsupported-browser-preview': () => setUnsupportedRemotePreviewError(entry),
                      'toggle-select': () => toggleRemote(entry.name),
                    };
                    handlers[intent]();
                  }}
                >
                  {entry.type === "file" ? (
                    <AmbientButton
                      type="button"
                      aria-label={`选择远程 ${entry.name}`}
                      onClick={(event) => {
                        event.stopPropagation();
                        toggleRemote(entry.name);
                      }}
                      style={fileCheckboxStyle(selectedRemote.has(entry.name))}
                    >
                      {selectedRemote.has(entry.name) ? "✓" : ""}
                    </AmbientButton>
                  ) : <span style={{ width: "18px", flexShrink: 0 }} />}
                  <FileEntryGlyph type={entry.type} />
                  <span
                    style={{
                      flex: 1,
                      fontSize: "13px",
                      color: SHEET_TEXT,
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                    }}
                  >
                    {entry.name}
                  </span>
                  {entry.type === "file" && (
                    <span
                      style={{
                        fontSize: "11px",
                        color: SHEET_MUTED,
                        flexShrink: 0,
                      }}
                    >
                      {formatBytes(entry.size)}
                    </span>
                  )}
                </div>
              ))
            )}
          </div>
          {browserMode ? (
            <div style={{ display: "flex", gap: "8px", padding: "8px 10px", flexShrink: 0 }}>
              <AmbientButton type="button" disabled={selectedRemote.size === 0} onClick={() => { setDirection("download"); void startTransfer(); }} style={actionButtonStyle("var(--zterm-panel-accent-soft)", selectedRemote.size ? SHEET_ACCENT : SHEET_MUTED)}>
                下载选中 ({selectedRemote.size})
              </AmbientButton>
            </div>
          ) : null}
        </>

        <FileTransferPreviewPanel
          preview={preview}
          previewEditorRef={previewEditorRef}
          previewEditorText={previewEditorText}
          previewSaveStatus={previewSaveStatus}
          previewSaving={previewSaving}
          previewSource={previewSource}
          externalEditCopy={externalEditCopy}
          saveDisabled={saveDisabledForPreview}
          localOpenDisabled={localOpenDisabledForPreview}
          syncCopyDisabled={syncCopyDisabledForPreview}
          onClosePreview={closePreview}
          onCloseSheet={onClose}
          onOpenInlineEditor={openInlinePreviewEditor}
          onOpenInLocalEditor={() => {
            void openPreviewInLocalEditor();
          }}
          onSaveToRemote={() => {
            void savePreviewToRemote();
          }}
          onSyncExternalEditCopy={() => {
            void syncExternalEditCopyToRemote();
          }}
          onEditorTextChange={handlePreviewEditorTextChange}
        />

        {!browserMode ? (
          <>
            {/* Direction controls */}
            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                gap: "12px",
                padding: "8px 10px",
                flexShrink: 0,
              }}
            >
              <AmbientButton
                type="button"
                onClick={() => setDirection("download")}
                style={actionButtonStyle(
                  direction === "download"
                    ? "var(--zterm-panel-accent-soft)"
                    : SHEET_SURFACE,
                  direction === "download" ? SHEET_ACCENT : SHEET_TEXT,
                )}
              >
                ⬇ 下载到本地
              </AmbientButton>
              <AmbientButton
                type="button"
                onClick={startTransfer}
                style={actionButtonStyle(
                  "var(--zterm-skeu-material)",
                  SHEET_ACCENT,
                )}
              >
                {resolvePrimaryTransferLabel(
                  direction,
                  direction === "download"
                    ? selectedRemote.size
                    : selectedLocal.size,
                )}
              </AmbientButton>
              <AmbientButton
                type="button"
                onClick={() => setDirection("upload")}
                style={actionButtonStyle(
                  direction === "upload"
                    ? "var(--zterm-panel-accent-soft)"
                    : SHEET_SURFACE,
                  direction === "upload" ? SHEET_ACCENT : SHEET_TEXT,
                )}
              >
                ⬆ 上传到远程
              </AmbientButton>
            </div>

            {/* Local panel */}
            <div style={sectionLabelStyle}>
              <span>📱 本地: {shortenDisplayPath(localPath)}</span>
              {renderSortControls(
                localSortField,
                setLocalSortField,
                localSortDirection,
                setLocalSortDirection,
              )}
            </div>
            <div style={pathBreadcrumbStyle}>
              <AmbientButton
                type="button"
                onClick={() => {
                  setLocalPath(getParentLocalDisplayPath(localPath));
                  setSelectedLocal(new Set());
                }}
                style={{
                  ...actionButtonStyle("transparent", SHEET_ACCENT),
                  minHeight: "24px",
                  padding: "0 6px",
                  fontSize: "12px",
                }}
              >
                ← 上级
              </AmbientButton>
              <span style={{ color: SHEET_MUTED }}>
                {shortenDisplayPath(localPath)}
              </span>
            </div>
            <div
              style={{ ...fileListContainerStyle, maxHeight: "22vh", flex: "none" }}
            >
              {localLoading ? (
                <div
                  style={{
                    padding: "20px",
                    textAlign: "center",
                    color: SHEET_MUTED,
                  }}
                >
                  加载中…
                </div>
              ) : localPermissionGranted === false ? (
                <div
                  style={{
                    padding: "20px",
                    textAlign: "center",
                    color: SHEET_MUTED,
                    lineHeight: 1.5,
                  }}
                >
                  {localPermissionError || "本地文件同步需要先授权存储权限。"}
                </div>
              ) : localListError ? (
                <div
                  style={{
                    padding: "20px",
                    textAlign: "center",
                    color: SHEET_MUTED,
                    lineHeight: 1.5,
                  }}
                >
                  {localListError}
                </div>
              ) : visibleLocalEntries.length === 0 ? (
                <div
                  style={{
                    padding: "20px",
                    textAlign: "center",
                    color: SHEET_MUTED,
                  }}
                >
                  空目录
                </div>
              ) : (
                visibleLocalEntries.map((entry) => (
              <div
                key={entry.name}
                style={fileRowStyle}
                onClick={() => {
                  const intent = resolveFileEntryOpenIntent({
                    isDirectory: entry.type === "directory",
                    canPreviewText: entry.type !== "directory" && isTextPreviewFileName(entry.name),
                    browserMode: false,
                  });
                  const handlers: Record<FileEntryOpenIntent, () => void> = {
                    'enter-directory': () => {
                      setLocalPath(joinLocalDisplayPath(localPath, entry.name));
                      setSelectedLocal(new Set());
                    },
                    'preview-text': () => { void previewLocalTextFile(entry); },
                    'unsupported-browser-preview': () => {},
                    'toggle-select': () => toggleLocal(entry.name),
                  };
                  handlers[intent]();
                }}
              >
                <AmbientButton
                  type="button"
                  aria-label={`选择本地 ${entry.name}`}
                  onClick={(event) => {
                    event.stopPropagation();
                    toggleLocal(entry.name);
                  }}
                  style={fileCheckboxStyle(selectedLocal.has(entry.name))}
                >
                  {selectedLocal.has(entry.name) ? "✓" : ""}
                </AmbientButton>
                <FileEntryGlyph type={entry.type} />
                <span
                  style={{
                    flex: 1,
                    fontSize: "13px",
                    color: SHEET_TEXT,
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap",
                  }}
                >
                  {entry.name}
                </span>
                  {entry.type === "file" && (
                    <span
                    style={{
                      fontSize: "11px",
                      color: SHEET_MUTED,
                      flexShrink: 0,
                    }}
                  >
                    {formatBytes(entry.size)}
                  </span>
                  )}
                </div>
                ))
              )}
            </div>
          </>
        ) : null}

        {/* Transfer progress */}
        {transfers.length > 0 && (
          <div
            style={{
              flexShrink: 0,
              padding: "6px 0",
              borderTop: `1px solid ${SHEET_BORDER}`,
            }}
          >
            <div
              style={{
                fontSize: "12px",
                fontWeight: 700,
                color: SHEET_MUTED,
                padding: "2px 10px 4px",
              }}
            >
              传输进度
            </div>
            {transfers.map((t) => {
              const bytesTransferred = progressBytes[t.direction](t);
              const rowStatus = TRANSFER_ROW_STATUS_COERCE_TABLE[t.status] ?? "transferring";
              const view = projectTransferRowView({
                id: t.id,
                direction: t.direction,
                totalBytes: t.totalBytes,
                bytesTransferred,
                status: rowStatus,
                error: t.error,
              });
              const statusColor = view.tone === "success"
                ? SHEET_ACCENT
                : view.tone === "danger"
                  ? SHEET_DANGER
                  : SHEET_MUTED;
              return (
              <div key={t.id} style={progressRowStyle}>
                <span style={{ fontSize: "14px", flexShrink: 0 }}>
                  {t.direction === "download" ? "⬇" : "⬆"}
                </span>
                <span
                  style={{
                    flex: 1,
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap",
                  }}
                >
                  {t.fileName}
                </span>
                <span
                  style={{
                    flexShrink: 0,
                    color: statusColor,
                  }}
                >
                  {rowStatus === "done"
                    ? `✓ ${view.statusLabel}`
                    : rowStatus === "error"
                      ? `✗ ${t.error || view.statusLabel}`
                      : `${formatBytes(bytesTransferred)} / ${formatBytes(t.totalBytes)}`}
                </span>
              </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
