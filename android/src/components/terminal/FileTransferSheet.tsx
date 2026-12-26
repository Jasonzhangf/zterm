import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  FILE_HUB_SHARE_DIR_NAME,
  FILE_HUB_T2S_PHYSICAL_ROOT,
  projectTransferRowView,
  resolveFileHubShareDir,
} from "@zterm/shared";
import { AmbientButton, AmbientInput, AmbientSelect, MinimalIcon } from "../ambient";
import type { FileTransferSessionRuntime } from "../../lib/file-transfer-session-runtime";
import {
  DEFAULT_LOCAL_DOWNLOAD_DIR,
  VERIFICATION_LOCAL_DOWNLOAD_DIR,
} from "../../lib/file-transfer-sheet-constants";
import {
  formatBytes,
  shortenDisplayPath,
  normalizeLocalDisplayPath,
  compareFileEntries,
} from "../../lib/file-transfer-sheet-helpers";
import {
  base64ToUint8,
  buildHubTargetOptions,
  inferMimeTypeFromFileName,
  normalizeHubTargetIds,
  readLastHubTarget,
  saveLocalFileAndInvoke,
  uint8ToBase64,
  writeLastHubTarget,
} from "../../lib/quick-hub-client";
import {
  claimZtermVerificationDownload,
  onZtermVerificationDownload,
} from "../../lib/zterm-verification-queue";
import {
  sendBoundedFileUploadChunks,
} from "../../lib/file-transfer-throughput-runtime";
import { isAndroidShareIntentSupported, ShareIntent } from "../../plugins/ShareIntentPlugin";
import { StoragePermissionPlugin } from "../../plugins/StoragePermissionPlugin";
import { FILE_TRANSFER_WIRE_CHUNK_BYTES, FILE_TRANSFER_WIRE_FRAME_MAX_CHARS } from "@zterm/shared/protocol";
import { useFileTransferPreviewDomain } from "./useFileTransferPreviewDomain";
import { FileTransferPreviewPanel } from "./FileTransferPreviewPanel";
import {
  buildTransferSheetContainerStyle,
  buildTransferSheetOverlayStyle,
} from "./transfer-sheet-layout";
import {
  decideFileEntryOpenIntent,
  decideFileRemotePanelState,
  decideFileVerificationFastPath,
  type FileEntryOpenIntent,
} from "./file-transfer-sheet-policy";
import type {
  FileEntry,
  FileListRequestPayload,
  TransferProgress,
} from "../../lib/types";
import type {
  FileTransferSheetProps,
} from "../../lib/plugin-file-browser/file-browser-contract";
export type { FileTransferSheetProps } from "../../lib/plugin-file-browser/file-browser-contract";

const FILE_CHUNK_SIZE = FILE_TRANSFER_WIRE_CHUNK_BYTES;
const SHEET_TEXT = "var(--zterm-panel-text)";
const SHEET_MUTED = "var(--zterm-panel-muted)";
const SHEET_BORDER = "var(--zterm-panel-border)";
const SHEET_SURFACE = "var(--zterm-panel-surface)";
const SHEET_ACCENT = "var(--zterm-panel-accent)";
const SHEET_DANGER = "var(--zterm-panel-danger)";

interface RemoteFileEntry extends FileEntry {}
type FileSortField = "name" | "modified";
type FileSortDirection = "asc" | "desc";

interface DownloadToastState {
  readonly id: number;
  readonly message: string;
  readonly tone: "success" | "info" | "error";
  readonly openFile?: () => Promise<void>;
  readonly shareFile?: () => Promise<void>;
}

function FileEntryGlyph({ type }: { type: FileEntry["type"] }) {
  return <MinimalIcon name={type === "directory" ? "folder" : "file"} size={18} />;
}

function joinRemotePath(base: string, name: string): string {
  const cleanBase = base.trim();
  return (!cleanBase || cleanBase === "/") ? `/${name}` : `${cleanBase.replace(/\/+$/, "")}/${name}`;
}

const headerStyle = {
  padding: "12px 14px 8px",
  display: "flex",
  alignItems: "center",
  justifyContent: "space-between",
  gap: "8px",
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
  padding: "9px 10px",
  borderRadius: "10px",
  cursor: "pointer",
};

const pathBreadcrumbStyle = {
  fontSize: "12px",
  color: SHEET_MUTED,
  padding: "2px 10px 6px",
  display: "flex",
  alignItems: "center",
  gap: "6px",
  flexShrink: 0,
  overflowX: "auto" as const,
  whiteSpace: "nowrap" as const,
};

const actionButtonStyle = (bg: string, color: string) => ({
  minHeight: "32px",
  padding: "0 10px",
  borderRadius: "10px",
  border: `1px solid ${SHEET_BORDER}`,
  background: bg,
  color,
  fontWeight: 600,
  fontSize: "12px",
  cursor: "pointer",
  flexShrink: 0,
  whiteSpace: "nowrap" as const,
});

const sectionLabelStyle = {
  fontSize: "13px",
  fontWeight: 700,
  color: SHEET_TEXT,
  padding: "4px 10px 2px",
  flexShrink: 0,
  display: "flex",
  alignItems: "center",
  justifyContent: "space-between",
  gap: "8px",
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

function resolveFileEntryOpenIntent(ctx: {
  isDirectory: boolean;
  canPreviewText: boolean;
  browserMode: boolean;
}): FileEntryOpenIntent {
  return decideFileEntryOpenIntent(ctx).intent;
}

const TRANSFER_ROW_STATUS_COERCE_TABLE: Readonly<Record<string, "done" | "error" | "transferring">> = {
  done: "done",
  error: "error",
};

function resolveDefaultHubShareDir(explicitShareDir?: string): string {
  const trimmed = explicitShareDir?.trim();
  if (trimmed) return trimmed;
  return resolveFileHubShareDir(FILE_HUB_T2S_PHYSICAL_ROOT, FILE_HUB_SHARE_DIR_NAME);
}

function detectPlatformSourceLabel(): string {
  const hasHarmony =
    typeof window !== "undefined"
    && Boolean((window as Window & { ZTermHarmonyFileBridge?: unknown; ZTermHarmonyDropBridge?: unknown }).ZTermHarmonyFileBridge
      || (window as Window & { ZTermHarmonyDropBridge?: unknown }).ZTermHarmonyDropBridge);
  return hasHarmony ? "HarmonyOS" : (isAndroidShareIntentSupported() ? "Android" : "Web");
}

export function FileTransferSheet({
  open,
  remoteCwd,
  onClose,
  sendJson,
  onFileTransferMessage,
  fileTransferRuntime,
  onFileTransferStateChange,
  avoidSide = null,
  mode = "browser",
  daemonFileScopeId = "",
  terminalShellSkin = "light",
  embedded = false,
  hosts,
  activeHostId,
  onSwitchHost,
  hubShareDir,
  hubTargetOptions,
}: FileTransferSheetProps) {
  const browserMode = mode === "browser" || true;
  const sendJsonRef = useRef(sendJson);
  const onFileTransferMessageRef = useRef(onFileTransferMessage);
  const resetPreviewStateRef = useRef<() => void>(() => {});
  useEffect(() => {
    sendJsonRef.current = sendJson;
  }, [sendJson]);
  useEffect(() => {
    onFileTransferMessageRef.current = onFileTransferMessage;
  }, [onFileTransferMessage]);

  const fileTransferRuntimeRef = useRef(fileTransferRuntime);
  fileTransferRuntimeRef.current = fileTransferRuntime;
  const [, forceRuntimeTick] = useState(0);
  const runtimeState = fileTransferRuntimeRef.current.getState();
  const remotePath = runtimeState.remotePath;
  const remoteEntries = runtimeState.remoteEntries as RemoteFileEntry[];
  const remoteParentPath = runtimeState.remoteParentPath;
  const remoteLoading = runtimeState.remoteLoading;
  const remoteError = runtimeState.remoteError;
  const [remoteSortField, setRemoteSortField] = useState<FileSortField>("name");
  const [remoteSortDirection, setRemoteSortDirection] = useState<FileSortDirection>("asc");
  const [pushHubEntry, setPushHubEntry] = useState<RemoteFileEntry | null>(null);
  const [pushHubBusy, setPushHubBusy] = useState(false);
  const [downloadingName, setDownloadingName] = useState<string | null>(null);
  const [lastTargetId, setLastTargetId] = useState<string>(() => readLastHubTarget());
  const [toast, setToast] = useState<DownloadToastState | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const uploadInputRef = useRef<HTMLInputElement | null>(null);

  const showToast = useCallback((next: Omit<DownloadToastState, "id">) => {
    ((toastTimerRef.current !== null) ? clearTimeout(toastTimerRef.current) : undefined);
    const id = Date.now();
    setToast({ id, ...next });
    toastTimerRef.current = setTimeout(() => {
      setToast((cur) => (cur?.id === id ? null : cur));
    }, 6000);
  }, []);

  useEffect(() => () => {
    ((toastTimerRef.current !== null) ? clearTimeout(toastTimerRef.current) : undefined);
  }, []);

  const resolvedHubShareDir = useMemo(() => resolveDefaultHubShareDir(hubShareDir), [hubShareDir]);
  const targetOptions = useMemo(
    () => (hubTargetOptions && hubTargetOptions.length > 0 ? hubTargetOptions : buildHubTargetOptions(hosts ?? [])),
    [hubTargetOptions, hosts],
  );

  const resetScopeKey = `${open ? "open" : "closed"}\u0000${remoteCwd}\u0000${daemonFileScopeId}`;
  const transfers = runtimeState.transfers as TransferProgress[];
  const preview = runtimeState.preview;
  const visibleRemoteEntries = [...remoteEntries].sort((a, b) =>
    compareFileEntries(a, b, remoteSortField, remoteSortDirection),
  );

  const requestRemoteList = useCallback((path: string) => {
    const request = fileTransferRuntimeRef.current.requestRemoteList(path, true);
    const payload: FileListRequestPayload = request.message.payload;
    sendJsonRef.current?.({ type: "file-list-request", payload });
    forceRuntimeTick((value) => value + 1);
  }, []);

  useEffect(() => {
    if (!open) return;
    const initialRemotePath = remoteCwd.trim();
    fileTransferRuntimeRef.current.open(initialRemotePath, daemonFileScopeId);
    setPushHubEntry(null);
    resetPreviewStateRef.current();
    forceRuntimeTick((value) => value + 1);
    requestRemoteList(initialRemotePath);
  }, [open, remoteCwd, resetScopeKey, requestRemoteList]);

  useEffect(() => {
    return onFileTransferStateChange(() => {
      forceRuntimeTick((value) => value + 1);
    });
  }, [onFileTransferStateChange]);

  const checkLocalStoragePermission = useCallback(async () => {
    try {
      const status = await StoragePermissionPlugin.check();
      return status.granted;
    } catch {
      return false;
    }
  }, []);

  const ensureLocalStoragePermission = useCallback(async (requestIfMissing: boolean) => {
    const granted = await checkLocalStoragePermission();
    return (granted || !requestIfMissing) ? granted : (async () => {
      try {
        const status = await StoragePermissionPlugin.request();
        return status.granted;
      } catch {
        return false;
      }
    })();
  }, [checkLocalStoragePermission]);

  const noopLoadLocalDir = useCallback(async () => {}, []);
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
    localPath: DEFAULT_LOCAL_DOWNLOAD_DIR,
    daemonFileScopeId,
    browserMode,
    forceRuntimeTick: bumpRuntimeTick,
    requestRemoteList,
    checkLocalStoragePermission,
    ensureLocalStoragePermission,
    loadLocalDir: noopLoadLocalDir,
  });
  resetPreviewStateRef.current = resetPreviewState;

  const navigateRemotePath = useCallback((path: string) => {
    setPushHubEntry(null);
    requestRemoteList(path);
  }, [requestRemoteList]);

  const requestDirectoryEntriesRaw = useCallback((targetPath: string): Promise<RemoteFileEntry[]> => {
    const send = sendJsonRef.current;
    const subscribe = onFileTransferMessageRef.current;
    return (!send || !subscribe) ? Promise.reject(new Error("文件传输通道未就绪")) : new Promise<RemoteFileEntry[]>((resolve, reject) => {
      const requestId = `fls-rec-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
      const unsub = subscribe((msg) => {
        const payload = (msg.payload && typeof msg.payload === "object" ? msg.payload : {}) as Record<string, unknown>;
        if (payload.requestId !== requestId) return;
        if (msg.type === "file-list-response") {
          clearTimeout(timer);
          unsub();
          const list = Array.isArray(payload.entries) ? payload.entries : [];
          resolve(list as RemoteFileEntry[]);
        } else if (msg.type === "file-list-error") {
          clearTimeout(timer);
          unsub();
          reject(new Error(String(payload.error ?? "读取远端目录失败")));
        }
      });
      const timer = setTimeout(() => {
        unsub();
        reject(new Error(`读取远端目录超时 (${targetPath})`));
      }, 15_000);
      send({ type: "file-list-request", payload: { requestId, path: targetPath, showHidden: true } });
    });
  }, []);

  const downloadRemoteBytesRaw = useCallback((fullPath: string, fileName: string, size: number): Promise<Uint8Array> => {
    const send = sendJsonRef.current;
    const subscribe = onFileTransferMessageRef.current;
    return (!send || !subscribe) ? Promise.reject(new Error("文件传输通道未就绪")) : new Promise<Uint8Array>((resolve, reject) => {
      const requestId = `fdl-raw-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
      const chunks = new Map<number, Uint8Array>();
      const unsub = subscribe((msg) => {
        const payload = (msg.payload && typeof msg.payload === "object" ? msg.payload : {}) as Record<string, unknown>;
        if (payload.requestId !== requestId) return;
        if (msg.type === "file-download-chunk") {
          const idx = typeof payload.chunkIndex === "number" ? payload.chunkIndex : chunks.size;
          const b64 = typeof payload.dataBase64 === "string" ? payload.dataBase64 : "";
          chunks.set(idx, b64 ? base64ToUint8(b64) : new Uint8Array(0));
        } else if (msg.type === "file-download-complete") {
          clearTimeout(timer);
          unsub();
          const ordered = [...chunks.keys()].sort((a, b) => a - b);
          const total = ordered.reduce((acc, idx) => acc + (chunks.get(idx)?.length ?? 0), 0);
          const merged = new Uint8Array(total);
          let offset = 0;
          for (const idx of ordered) {
            const part = chunks.get(idx)!;
            merged.set(part, offset);
            offset += part.length;
          }
          resolve(merged);
        } else if (msg.type === "file-download-error") {
          clearTimeout(timer);
          unsub();
          reject(new Error(String(payload.error ?? "下载失败")));
        }
      });
      const timer = setTimeout(() => {
        unsub();
        reject(new Error(`下载超时 (${fileName})`));
      }, 45_000);
      send({
        type: "file-download-request",
        payload: { requestId, remotePath: fullPath, fileName, totalBytes: size },
      });
    });
  }, []);

  const handleDownloadFile = useCallback(async (entry: RemoteFileEntry) => {
    setDownloadingName(entry.name);
    try {
      const fullPath = joinRemotePath(remotePath, entry.name);
      const bytes = await downloadRemoteBytesRaw(fullPath, entry.name, entry.size);
      const saved = await saveLocalFileAndInvoke({
        fileName: entry.name,
        bytes,
        mimeType: inferMimeTypeFromFileName(entry.name),
        mode: "open",
        invokeImmediately: false,
      });
      if (!saved.ok) {
        showToast({ tone: "error", message: saved.error || `下载失败：${entry.name}` });
      } else {
        showToast({
          tone: "success",
          message: `已保存：${saved.fileName}`,
          openFile: saved.openFile,
          shareFile: saved.shareFile,
        });
      }
    } catch (err) {
      showToast({ tone: "error", message: `下载失败：${err instanceof Error ? err.message : String(err)}` });
    } finally {
      setDownloadingName((cur) => (cur === entry.name ? null : cur));
    }
  }, [downloadRemoteBytesRaw, remotePath, showToast]);

  const handleDownloadFolder = useCallback(async (folder: RemoteFileEntry) => {
    setDownloadingName(folder.name);
    try {
      const rootRemote = joinRemotePath(remotePath, folder.name);
      const queue: Array<{ remoteDir: string; relDir: string }> = [{ remoteDir: rootRemote, relDir: folder.name }];
      const filesToPull: Array<{ fullPath: string; relPath: string; name: string; size: number }> = [];
      for (let cursor = 0; cursor < queue.length && cursor < 200; cursor += 1) {
        const current = queue[cursor]!;
        const entries = await requestDirectoryEntriesRaw(current.remoteDir);
        for (const item of entries) {
          const itemPath = joinRemotePath(current.remoteDir, item.name);
          const itemRel = `${current.relDir}/${item.name}`;
          ((item.type === "directory")
            ? queue.push({ remoteDir: itemPath, relDir: itemRel })
            : filesToPull.push({ fullPath: itemPath, relPath: itemRel, name: item.name, size: item.size }));
        }
      }
      let savedCount = 0;
      for (const file of filesToPull) {
        const bytes = await downloadRemoteBytesRaw(file.fullPath, file.name, file.size);
        const relParent = file.relPath.slice(0, Math.max(0, file.relPath.lastIndexOf("/")));
        const targetDir = normalizeLocalDisplayPath(`${DEFAULT_LOCAL_DOWNLOAD_DIR}/${relParent}`);
        const hasNativeMkdir = typeof StoragePermissionPlugin.mkdir === "function"
          && typeof StoragePermissionPlugin.writeFile === "function";
        ((hasNativeMkdir && isAndroidShareIntentSupported()) ? (async () => {
          await StoragePermissionPlugin.mkdir({ path: targetDir, recursive: true });
          await StoragePermissionPlugin.writeFile({
            path: `${targetDir}/${file.name}`,
            data: uint8ToBase64(bytes),
          });
        })() : await saveLocalFileAndInvoke({
          fileName: file.name,
          bytes,
          mimeType: inferMimeTypeFromFileName(file.name),
          mode: "open",
          invokeImmediately: false,
        }));
        savedCount += 1;
      }
      showToast({
        tone: "success",
        message: `文件夹已下载：${folder.name}（共 ${savedCount} 个文件）`,
      });
    } catch (err) {
      showToast({ tone: "error", message: `下载文件夹失败：${err instanceof Error ? err.message : String(err)}` });
    } finally {
      setDownloadingName((cur) => (cur === folder.name ? null : cur));
    }
  }, [downloadRemoteBytesRaw, remotePath, requestDirectoryEntriesRaw, showToast]);

  const handlePushRemoteToHub = useCallback(async (entry: RemoteFileEntry, targetId: string) => {
    const send = sendJsonRef.current;
    const subscribe = onFileTransferMessageRef.current;
    if (!send || !subscribe) {
      showToast({ tone: "error", message: "文件传输通道未就绪" });
      return;
    }
    writeLastHubTarget(targetId);
    setLastTargetId(targetId);
    setPushHubBusy(true);
    const targetLabel = targetOptions.find((t) => t.id === targetId)?.label ?? targetId;
    const fullPath = joinRemotePath(remotePath, entry.name);
    const requestId = `fh-push-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
    try {
      await new Promise<void>((resolve, reject) => {
        const unsub = subscribe((msg) => {
          const payload = (msg.payload && typeof msg.payload === "object" ? msg.payload : {}) as Record<string, unknown>;
          if (msg.type !== "file-hub-push-remote-response" || payload.requestId !== requestId) return;
          clearTimeout(timer);
          unsub();
          if (payload.ok === true) resolve();
          else reject(new Error(String(payload.error ?? "转存中转站失败")));
        });
        const timer = setTimeout(() => {
          unsub();
          reject(new Error("转存中转站超时"));
        }, 30_000);
        send({
          type: "file-hub-push-remote-request",
          payload: {
            requestId,
            path: fullPath,
            targets: normalizeHubTargetIds(targetId),
            sourceDevice: detectPlatformSourceLabel(),
          },
        });
      });
      setPushHubEntry(null);
      showToast({ tone: "success", message: `已从远端直转至中转站（${targetLabel}）：${entry.name}` });
    } catch (err) {
      showToast({ tone: "error", message: err instanceof Error ? err.message : String(err) });
    } finally {
      setPushHubBusy(false);
    }
  }, [remotePath, showToast, targetOptions]);

  const uploadPickedFiles = useCallback(async (items: Array<{
    fileName: string;
    size: number;
    readSlice: (offset: number, length: number) => Promise<string>;
    cleanup?: () => Promise<void>;
  }>) => {
    const targetDir = remotePath.trim();
    return (!targetDir || items.length === 0) ? undefined : (async () => {
      for (const item of items) {
        let uploadRequest: ReturnType<FileTransferSessionRuntime["startUpload"]> | null = null;
        try {
          const chunkCount = Math.max(1, Math.ceil(item.size / FILE_CHUNK_SIZE));
          uploadRequest = fileTransferRuntimeRef.current.startUpload(
            { name: item.fileName, size: item.size },
            targetDir,
            chunkCount,
            { avoidOverwrite: true },
          );
          const currentUploadRequest = uploadRequest;
          forceRuntimeTick((value) => value + 1);
          sendJsonRef.current?.(currentUploadRequest.startMessage);
          await sendBoundedFileUploadChunks({
            totalChunks: chunkCount,
            waitForProgress: currentUploadRequest.waitForProgress,
            resume: currentUploadRequest.resumePolicy,
            readChunk: async (chunkIndex) => {
              const offset = chunkIndex * FILE_CHUNK_SIZE;
              const length = item.size === 0 ? 0 : Math.min(FILE_CHUNK_SIZE, Math.max(0, item.size - offset));
              return item.size === 0 ? "" : item.readSlice(offset, length);
            },
            sendChunk: (chunkIndex, dataBase64) => {
              const chunkMessage = currentUploadRequest.buildChunkMessage(chunkIndex, dataBase64);
              const encodedFrameChars = JSON.stringify(chunkMessage).length;
              if (encodedFrameChars > FILE_TRANSFER_WIRE_FRAME_MAX_CHARS) {
                throw new Error(`upload chunk ${chunkIndex} wire frame too large: ${encodedFrameChars} chars`);
              }
              sendJsonRef.current?.(chunkMessage);
            },
          });
          sendJsonRef.current?.(currentUploadRequest.endMessage);
          await currentUploadRequest.waitForDone();
          showToast({ tone: "success", message: `已上传：${item.fileName}` });
        } catch (err) {
          ((uploadRequest) ? (() => {
            sendJsonRef.current?.(uploadRequest.endMessage);
            fileTransferRuntimeRef.current.markTransferError(
              uploadRequest.requestId,
              err instanceof Error ? err.message : String(err),
            );
          })() : undefined);
          showToast({ tone: "error", message: `上传失败：${err instanceof Error ? err.message : String(err)}` });
        } finally {
          await item.cleanup?.().catch(() => undefined);
          forceRuntimeTick((value) => value + 1);
        }
      }
      requestRemoteList(targetDir);
    })();
  }, [remotePath, requestRemoteList, showToast]);

  const handleTriggerUploadPicker = useCallback(async () => {
    return (isAndroidShareIntentSupported()) ? (async () => {
      try {
        const res = await ShareIntent.pickAnyFiles();
        ((!res.canceled && res.items.length > 0) ? await uploadPickedFiles(
          res.items.map((item) => ({
            fileName: item.fileName,
            size: item.bytes,
            readSlice: async (offset, length) => {
              const chunk = await ShareIntent.readSharedFileChunk({
                cachePath: item.cachePath,
                offset,
                length,
              });
              return chunk.dataBase64;
            },
            cleanup: () => ShareIntent.clearSharedFile({ cachePath: item.cachePath }),
          })),
        ) : undefined);
      } catch (err) {
        showToast({ tone: "error", message: err instanceof Error ? err.message : String(err) });
      }
    })() : (async () => {
      uploadInputRef.current?.click();
    })();
  }, [showToast, uploadPickedFiles]);

  const [fastPathTarget, setFastPathTarget] = useState<{
    remotePath: string;
    fileName: string;
    size?: number;
  } | null>(null);
  useEffect(() => {
    return (!open) ? (() => {
      setFastPathTarget(null);
    })() : undefined;
  }, [open, remoteCwd]);

  useEffect(() => {
    const handleVerificationIntent = () => {
      const target = claimZtermVerificationDownload();
      return (!target?.fileName) ? undefined : setFastPathTarget({
        remotePath: target.remotePath || remoteCwd,
        fileName: target.fileName,
        size: target.size,
      });
    };
    handleVerificationIntent();
    return onZtermVerificationDownload(handleVerificationIntent);
  }, [remoteCwd]);

  useEffect(() => {
    const fastPathPlan = decideFileVerificationFastPath({
      open,
      fastPathTarget,
      daemonFileScopeId,
      currentRemotePath: remotePath,
      remoteEntries,
    });
    return (fastPathPlan.action === "noop-inactive") ? undefined
      : (fastPathPlan.action === "abort-missing-daemon-scope") ? (() => {
          console.error("[FileTransferSheet] fast-path download failed: missing daemon file scope", fastPathTarget);
        })()
      : (fastPathPlan.action === "navigate-target-remote-path" && fastPathTarget) ? (() => {
          requestRemoteList(fastPathTarget.remotePath);
        })()
      : (fastPathPlan.action === "schedule-remote-list-retry") ? (() => {
          const retry = window.setTimeout(() => requestRemoteList(remotePath), fastPathPlan.retryDelayMs);
          return () => window.clearTimeout(retry);
        })()
      : (() => {
          ((fastPathPlan.downloadSpec) ? (() => {
            const spec = fastPathPlan.downloadSpec;
            setFastPathTarget(null);
            void (async () => {
              const batchGeneration = fileTransferRuntimeRef.current.getCurrentDownloadGeneration();
              const request = fileTransferRuntimeRef.current.startDownload(
                { name: spec.fileName, size: spec.size },
                spec.remoteDir,
                {
                  scopeId: daemonFileScopeId,
                  downloadDir: VERIFICATION_LOCAL_DOWNLOAD_DIR,
                },
                { generation: batchGeneration },
              );
              forceRuntimeTick((value) => value + 1);
              ((request.message) ? sendJson?.(request.message) : undefined);
              await request.waitForDone();
              forceRuntimeTick((value) => value + 1);
            })().catch((error: unknown) => {
              console.error("[FileTransferSheet] fast-path download failed", error);
            });
          })() : undefined);
        })();
  }, [daemonFileScopeId, fastPathTarget, open, remoteEntries, remotePath, requestRemoteList, sendJson]);

  if (!open) return null;
  const remotePanelProjection = decideFileRemotePanelState({
    remoteLoading,
    remoteError,
    visibleEntryCount: visibleRemoteEntries.length,
  });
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
            ? { ...buildTransferSheetContainerStyle(null, "browser"), width: "100%", height: "100%", maxHeight: "none", border: 0, borderRadius: 0, boxShadow: "none" }
            : buildTransferSheetContainerStyle(avoidSide, "browser")}
          onClick={(e) => e.stopPropagation()}
        >
          {/* Header */}
          <div style={headerStyle}>
            <div style={{ fontSize: "17px", fontWeight: 800, color: SHEET_TEXT }}>
              远程文件
            </div>
            <AmbientButton
              type="button"
              onClick={onClose}
              style={actionButtonStyle(SHEET_SURFACE, SHEET_TEXT)}
            >
              ✕
            </AmbientButton>
          </div>

          {/* Pure remote top bar */}
          <div
            data-testid="file-transfer-topbar"
            style={{
              display: "flex",
              alignItems: "center",
              gap: "8px",
              padding: "0 10px 8px",
              flexWrap: "wrap",
              flexShrink: 0,
            }}
          >
            {hosts && hosts.length > 0 ? (
              <AmbientSelect
                data-testid="file-transfer-host-select"
                value={activeHostId ?? hosts[0]?.id ?? ""}
                onChange={(e) => {
                  const chosen = hosts.find((h) => h.id === e.target.value);
                  ((chosen) ? onSwitchHost?.(chosen) : undefined);
                }}
                style={{ minHeight: "32px", fontSize: "12px", padding: "0 8px", width: "auto", minWidth: "110px" }}
              >
                {hosts.map((host) => (
                  <option key={host.id} value={host.id}>
                    {host.name}
                  </option>
                ))}
              </AmbientSelect>
            ) : null}
            <AmbientButton
              type="button"
              data-testid="file-transfer-hub-dir-btn"
              disabled={!sendJson}
              onClick={() => navigateRemotePath(resolvedHubShareDir)}
              style={actionButtonStyle(SHEET_SURFACE, SHEET_ACCENT)}
            >
              中转站目录
            </AmbientButton>
            <AmbientButton
              type="button"
              data-testid="file-transfer-upload-btn"
              disabled={!sendJson || !remotePath}
              onClick={() => void handleTriggerUploadPicker()}
              style={actionButtonStyle("var(--zterm-panel-accent-soft)", SHEET_ACCENT)}
            >
              上传到此目录
            </AmbientButton>
            <AmbientInput
              ref={uploadInputRef}
              type="file"
              multiple
              style={{ display: "none" }}
              onChange={(e) => {
                const files = Array.from(e.target.files ?? []);
                ((files.length > 0) ? void uploadPickedFiles(
                  files.map((file) => ({
                    fileName: file.name,
                    size: file.size,
                    readSlice: async (offset, length) => {
                      const buf = await file.slice(offset, offset + length).arrayBuffer();
                      return uint8ToBase64(new Uint8Array(buf));
                    },
                  })),
                ) : undefined);
                e.target.value = "";
              }}
            />
          </div>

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
              文件浏览通道未就绪，请先等待当前 session 连接完成。
            </div>
          ) : null}

          <div style={sectionLabelStyle}>
            <span style={{ display: "inline-flex", alignItems: "center", gap: 5, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
              <MinimalIcon name="display" size={14} />
              {shortenDisplayPath(remotePath) || "/"}
            </span>
            <div style={sortControlStyle}>
              <AmbientButton
                type="button"
                onClick={() => setRemoteSortField(remoteSortField === "name" ? "modified" : "name")}
                style={{ ...actionButtonStyle("transparent", SHEET_MUTED), minHeight: "24px", padding: "0 8px", fontSize: "11px" }}
              >
                {remoteSortField === "name" ? "按名称" : "按时间"}
              </AmbientButton>
              <AmbientButton
                type="button"
                onClick={() => setRemoteSortDirection(remoteSortDirection === "asc" ? "desc" : "asc")}
                style={{ ...actionButtonStyle("transparent", SHEET_MUTED), minHeight: "24px", padding: "0 8px", fontSize: "11px" }}
              >
                {remoteSortDirection === "asc" ? "正序" : "倒序"}
              </AmbientButton>
            </div>
          </div>

          <div style={pathBreadcrumbStyle}>
            <AmbientButton
              type="button"
              onClick={() => ((remoteParentPath) ? navigateRemotePath(remoteParentPath) : undefined)}
              style={{ ...actionButtonStyle("transparent", SHEET_ACCENT), minHeight: "24px", padding: "0 6px", fontSize: "12px" }}
            >
              ← 上级
            </AmbientButton>
            <span style={{ color: SHEET_MUTED }}>{remotePath || "/"}</span>
          </div>

          {pushHubEntry ? (
            <div style={{ padding: "0 10px 8px", flexShrink: 0 }}>
              <div
                data-testid="file-transfer-push-hub-bar"
                style={{
                  display: "flex",
                  flexDirection: "column",
                  gap: 8,
                  padding: "10px 12px",
                  borderRadius: 12,
                  background: "rgba(37, 99, 235, 0.14)",
                  border: "1px solid rgba(96, 165, 250, 0.38)",
                }}
              >
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                  <span style={{ fontSize: 12, fontWeight: 600, color: "var(--zterm-panel-text, #f8fafc)" }}>
                    {`将「${pushHubEntry.name}」直转至中转站`}
                  </span>
                  <AmbientButton
                    type="button"
                    variant="option"
                    data-testid="file-transfer-push-hub-bar-cancel"
                    disabled={pushHubBusy}
                    onClick={() => setPushHubEntry(null)}
                    style={{ minHeight: 24, padding: "0 8px", borderRadius: 999, fontSize: 11 }}
                  >
                    取消
                  </AmbientButton>
                </div>
                <div style={{ display: "flex", flexWrap: "wrap", gap: 6, alignItems: "center" }}>
                  {targetOptions.map((target) => {
                    const isLast = target.id === lastTargetId;
                    return (
                      <AmbientButton
                        key={target.id}
                        type="button"
                        variant={isLast ? "accent" : "option"}
                        data-testid={`hub-target-capsule-${target.id}`}
                        data-last-target={isLast ? "true" : undefined}
                        disabled={pushHubBusy}
                        onClick={() => void handlePushRemoteToHub(pushHubEntry, target.id)}
                        style={{ minHeight: 30, padding: "0 12px", borderRadius: 999, fontSize: 12, fontWeight: isLast ? 700 : 500 }}
                      >
                        {target.label}
                      </AmbientButton>
                    );
                  })}
                </div>
              </div>
            </div>
          ) : null}

          {toast ? (
            <div
              data-testid="file-transfer-toast"
              style={{
                margin: "0 10px 8px",
                padding: "8px 10px",
                borderRadius: "10px",
                background: toast.tone === "error" ? "rgba(239,68,68,0.16)" : "rgba(34,197,94,0.14)",
                border: `1px solid ${toast.tone === "error" ? "rgba(239,68,68,0.4)" : "rgba(34,197,94,0.4)"}`,
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: "8px",
                fontSize: "12px",
                flexShrink: 0,
              }}
            >
              <span style={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                {toast.message}
              </span>
              <div style={{ display: "flex", gap: "6px", flexShrink: 0 }}>
                {toast.openFile ? (
                  <AmbientButton
                    type="button"
                    data-testid="file-transfer-toast-open"
                    onClick={() => void toast.openFile?.()}
                    style={{ ...actionButtonStyle("var(--zterm-panel-accent-soft)", SHEET_ACCENT), minHeight: "26px", padding: "0 8px", fontSize: "11px" }}
                  >
                    打开
                  </AmbientButton>
                ) : null}
                {toast.shareFile ? (
                  <AmbientButton
                    type="button"
                    data-testid="file-transfer-toast-share"
                    onClick={() => void toast.shareFile?.()}
                    style={{ ...actionButtonStyle(SHEET_SURFACE, SHEET_TEXT), minHeight: "26px", padding: "0 8px", fontSize: "11px" }}
                  >
                    分享
                  </AmbientButton>
                ) : null}
              </div>
            </div>
          ) : null}

          <div style={{ ...fileListContainerStyle, maxHeight: "62vh" }}>
            {remotePanelProjection.viewState === "loading" ? (
              <div style={{ padding: "20px", textAlign: "center", color: SHEET_MUTED }}>
                加载中…
              </div>
            ) : remotePanelProjection.viewState === "error" ? (
              <div
                data-testid="file-transfer-remote-error"
                style={{ padding: "20px", textAlign: "center", color: SHEET_DANGER, lineHeight: 1.5 }}
              >
                {remotePanelProjection.errorText}
              </div>
            ) : remotePanelProjection.viewState === "empty" ? (
              <div style={{ padding: "20px", textAlign: "center", color: SHEET_MUTED }}>
                空目录
              </div>
            ) : (
              visibleRemoteEntries.map((entry) => (
                <div
                  key={entry.name}
                  data-testid={`remote-file-row-${entry.name}`}
                  style={fileRowStyle}
                  onClick={() => {
                    const intent = resolveFileEntryOpenIntent({
                      isDirectory: entry.type === "directory",
                      canPreviewText: entry.type !== "directory" && previewRemoteTextFile(entry),
                      browserMode: true,
                    });
                    const handlers: Record<FileEntryOpenIntent, () => void> = {
                      "enter-directory": () => navigateRemotePath(joinRemotePath(remotePath, entry.name)),
                      "preview-text": () => {},
                      "unsupported-browser-preview": () => setUnsupportedRemotePreviewError(entry),
                      "toggle-select": () => {},
                    };
                    handlers[intent]();
                  }}
                >
                  <FileEntryGlyph type={entry.type} />
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: "13px", color: SHEET_TEXT, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                      {entry.name}
                    </div>
                    {entry.type === "file" ? (
                      <div style={{ fontSize: "11px", color: SHEET_MUTED }}>
                        {formatBytes(entry.size)}
                      </div>
                    ) : null}
                  </div>
                  <div style={{ display: "flex", gap: "6px", flexShrink: 0 }}>
                    <AmbientButton
                      type="button"
                      data-testid={`file-transfer-download-${entry.name}`}
                      disabled={downloadingName === entry.name}
                      onClick={(event) => {
                        event.stopPropagation();
                        void (entry.type === "directory" ? handleDownloadFolder(entry) : handleDownloadFile(entry));
                      }}
                      style={actionButtonStyle("var(--zterm-panel-accent-soft)", SHEET_ACCENT)}
                    >
                      {downloadingName === entry.name ? "..." : "下载"}
                    </AmbientButton>
                    {entry.type === "file" ? (
                      <AmbientButton
                        type="button"
                        data-testid={`file-transfer-push-hub-${entry.name}`}
                        disabled={pushHubBusy}
                        onClick={(event) => {
                          event.stopPropagation();
                          setPushHubEntry(entry);
                        }}
                        style={actionButtonStyle(SHEET_SURFACE, SHEET_TEXT)}
                      >
                        转存中转站
                      </AmbientButton>
                    ) : null}
                  </div>
                </div>
              ))
            )}
          </div>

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

          {transfers.length > 0 ? (
            <div style={{ flexShrink: 0, padding: "6px 0", borderTop: `1px solid ${SHEET_BORDER}` }}>
              <div style={{ fontSize: "12px", fontWeight: 700, color: SHEET_MUTED, padding: "2px 10px 4px" }}>
                传输进度
              </div>
              {transfers.map((t) => {
                const rowStatus = TRANSFER_ROW_STATUS_COERCE_TABLE[t.status] ?? "transferring";
                const view = projectTransferRowView({
                  id: t.id,
                  direction: t.direction,
                  totalBytes: t.totalBytes,
                  bytesTransferred: t.transferredBytes * FILE_CHUNK_SIZE,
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
                    <span style={{ flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                      {t.fileName}
                    </span>
                    <span style={{ flexShrink: 0, color: statusColor }}>
                      {rowStatus === "done"
                        ? `✓ ${view.statusLabel}`
                        : rowStatus === "error"
                          ? `✗ ${t.error || view.statusLabel}`
                          : `${formatBytes(t.transferredBytes * FILE_CHUNK_SIZE)} / ${formatBytes(t.totalBytes)}`}
                    </span>
                  </div>
                );
              })}
            </div>
          ) : null}
        </div>
      </div>
    );
}
