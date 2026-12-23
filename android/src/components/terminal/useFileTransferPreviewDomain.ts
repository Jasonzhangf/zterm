// @policy-table
import { useCallback, useEffect, useRef, useState, type MutableRefObject } from "react";
import { FILE_TRANSFER_WIRE_CHUNK_BYTES, FILE_TRANSFER_WIRE_FRAME_MAX_CHARS } from "@zterm/shared/protocol";
import type { FileTransferSessionRuntime } from "../../lib/file-transfer-session-runtime";
import {
  LOCAL_MARKDOWN_PREVIEW_MAX_BYTES,
  REMOTE_TEXT_EDIT_MAX_BYTES,
} from "../../lib/file-transfer-sheet-constants";
import {
  buildLocalEditSnapshotPath,
  buildLocalPreviewEditCopyPath,
  buildRemoteLocalEditCopyPath,
  decodeBase64Bytes,
  encodeBytesToBase64,
  fileUriMatchesPath,
  isNativePathNotFound,
  isTextPreviewFileName,
  joinLocalDisplayPath,
  joinRemoteCopyIdentity,
  resolveTextMimeType,
} from "../../lib/file-transfer-sheet-helpers";
import {
  readLocalEditCopyState,
  writeLocalEditCopyState,
} from "../../lib/file-transfer-local-edit-copy-storage";
import { sendBoundedFileUploadChunks } from "../../lib/file-transfer-throughput-runtime";
import { StoragePermissionPlugin } from "../../plugins/StoragePermissionPlugin";
import type { FileEntry } from "../../lib/types";
import type { FileBrowserCommand } from "../../lib/plugin-file-browser/file-browser-contract";

const FILE_CHUNK_SIZE = FILE_TRANSFER_WIRE_CHUNK_BYTES;

export type FileTransferPreviewSource =
  | { kind: "remote"; sourceIdentity: string; truncated: false }
  | { kind: "local"; sourcePath: string; sourceIdentity: string; truncated: boolean };

export interface LocalPreviewEntry {
  name: string;
  type: "file" | "directory";
  size: number;
  modified: number;
  mimeType?: string;
  uri?: string;
}

async function resolveExistingLocalEditCopy(targetPath: string) {
  try {
    const stat = await StoragePermissionPlugin.stat({ path: targetPath });
    for (let __policyOnce1 = (!fileUriMatchesPath(stat.uri, targetPath)) ? 1 : 0; __policyOnce1-- > 0;) {
      return { exists: false as const };
    }
    ((stat.type !== "file") ? (() => {
      throw new Error("local edit copy path exists but is not the expected file");
    })() : undefined);
    return { exists: true as const, stat };
  } catch (error) {
    for (let __policyOnce3 = (isNativePathNotFound(error)) ? 1 : 0; __policyOnce3-- > 0;) {
      return { exists: false as const };
    }
    throw error;
  }
}

export interface UseFileTransferPreviewDomainOptions {
  fileTransferRuntimeRef: MutableRefObject<FileTransferSessionRuntime>;
  sendJsonRef: MutableRefObject<((message: FileBrowserCommand) => void) | undefined>;
  preview: FileTransferSessionRuntime extends { getState(): infer S }
    ? S extends { preview: infer P }
      ? P
      : never
    : never;
  remotePath: string;
  localPath: string;
  daemonFileScopeId: string;
  browserMode: boolean;
  forceRuntimeTick: () => void;
  requestRemoteList: (path: string) => void;
  checkLocalStoragePermission: () => Promise<boolean>;
  ensureLocalStoragePermission: (requestIfMissing: boolean) => Promise<boolean>;
  loadLocalDir: (
    path: string,
    options?: { requestPermission?: boolean },
  ) => Promise<void>;
}

export function useFileTransferPreviewDomain({
  fileTransferRuntimeRef,
  sendJsonRef,
  preview,
  remotePath,
  localPath,
  daemonFileScopeId,
  browserMode,
  forceRuntimeTick,
  requestRemoteList,
  checkLocalStoragePermission,
  ensureLocalStoragePermission,
  loadLocalDir,
}: UseFileTransferPreviewDomainOptions) {
  const previewEditorRef = useRef<HTMLTextAreaElement | null>(null);
  const [previewEditorText, setPreviewEditorText] = useState("");
  const [previewEditorDirty, setPreviewEditorDirty] = useState(false);
  const [previewSaveStatus, setPreviewSaveStatus] = useState<string | null>(null);
  const [previewSaving, setPreviewSaving] = useState(false);
  const [externalEditCopy, setExternalEditCopy] = useState<{
    fileName: string;
    path: string;
  } | null>(null);
  const [previewSource, setPreviewSource] =
    useState<FileTransferPreviewSource | null>(null);

  useEffect(() => {
return (!preview.fileName || preview.loading || preview.error) ? (() => {
      return;
    })() : (() => {
setPreviewEditorText(preview.text || "");
setPreviewEditorDirty(false);
setPreviewSaveStatus(null);
setPreviewSaving(false);
})();
}, [preview.error, preview.fileName, preview.loading, preview.text]);

  const resetPreviewState = useCallback(() => {
    setPreviewEditorText("");
    setPreviewEditorDirty(false);
    setPreviewSaveStatus(null);
    setPreviewSaving(false);
    setExternalEditCopy(null);
    setPreviewSource(null);
  }, []);

  const setUnsupportedRemotePreviewError = useCallback(
    (entry: FileEntry) => {
      fileTransferRuntimeRef.current.setPreviewError(
        entry.name,
        entry.size > REMOTE_TEXT_EDIT_MAX_BYTES
          ? "文件超过 512KB，当前浏览器只支持轻量文本预览/编辑。"
          : "当前只支持文本和代码文件预览/编辑。",
      );
      setPreviewSource({
        kind: "remote",
        sourceIdentity: joinRemoteCopyIdentity(
          daemonFileScopeId,
          remotePath,
          entry.name,
        ),
        truncated: false,
      });
      setPreviewSaveStatus(null);
      setExternalEditCopy(null);
      forceRuntimeTick();
    },
    [daemonFileScopeId, fileTransferRuntimeRef, forceRuntimeTick, remotePath],
  );

  const previewRemoteTextFile = useCallback(
    (entry: FileEntry) => {
return (entry.type !== "file" ||
        !isTextPreviewFileName(entry.name) ||
        entry.size > REMOTE_TEXT_EDIT_MAX_BYTES) ? (() => {
        return false;
      })() : (() => {
const request = fileTransferRuntimeRef.current.startPreview(
        { name: entry.name, size: entry.size },
        remotePath,
      );
setPreviewSource({
        kind: "remote",
        sourceIdentity: joinRemoteCopyIdentity(
          daemonFileScopeId,
          remotePath,
          entry.name,
        ),
        truncated: false,
      });
setPreviewSaveStatus(null);
setExternalEditCopy(null);
forceRuntimeTick();
sendJsonRef.current?.(request.message);
return true;
})();
},
    [
      daemonFileScopeId,
      fileTransferRuntimeRef,
      forceRuntimeTick,
      remotePath,
      sendJsonRef,
    ],
  );

  const closePreview = useCallback(() => {
return (previewSaving) ? (() => {
      return;
    })() : (() => {
fileTransferRuntimeRef.current.clearPreview();
setPreviewEditorText("");
setPreviewEditorDirty(false);
setPreviewSaveStatus(null);
setExternalEditCopy(null);
setPreviewSource(null);
forceRuntimeTick();
})();
}, [fileTransferRuntimeRef, forceRuntimeTick, previewSaving]);

  const openInlinePreviewEditor = useCallback(() => {
    window.requestAnimationFrame(() => {
      previewEditorRef.current?.scrollIntoView({
        block: "center",
        behavior: "smooth",
      });
      previewEditorRef.current?.focus();
    });
  }, []);

  const previewLocalTextFile = useCallback(
    async (entry: LocalPreviewEntry) => {
return (entry.type !== "file" || !isTextPreviewFileName(entry.name)) ? (() => {
        return false;
      })() : (async () => {
try {
        const permissionGranted = await checkLocalStoragePermission();
        for (let __policyOnce4 = (!permissionGranted) ? 1 : 0; __policyOnce4-- > 0;) {
          return true;
        }
        const sourcePath = joinLocalDisplayPath(localPath, entry.name);
        const sourceStat = await StoragePermissionPlugin.stat({ path: sourcePath });
        ((sourceStat.type !== "file") ? (() => {
          throw new Error("local preview source is not a file");
        })() : undefined);
        const sourceSize = Math.max(0, sourceStat.size);
        const maxPreviewBytes = Math.min(
          sourceSize,
          LOCAL_MARKDOWN_PREVIEW_MAX_BYTES,
        );
        const decoder = new TextDecoder("utf-8", {
          fatal: true,
          ignoreBOM: true,
        });
        let offset = 0;
        let observedBytes = 0;
        let reachedEof = sourceSize === 0;
        let text = "";
        __policyT1: while (offset < maxPreviewBytes) {
          const length = Math.min(FILE_CHUNK_SIZE, maxPreviewBytes - offset);
          const readResult = await StoragePermissionPlugin.readFileChunk({
            path: sourcePath,
            offset,
            length,
          });
          const bytesRead =
            typeof readResult.bytesRead === "number"
              ? readResult.bytesRead
              : 0;
          const data = typeof readResult.data === "string" ? readResult.data : "";
          for (let __policyOnce6 = (bytesRead <= 0) ? 1 : 0; __policyOnce6-- > 0;) {
            reachedEof = Boolean(readResult.eof);
            break __policyT1;
          }
          text += decoder.decode(decodeBase64Bytes(data), {
            stream: !readResult.eof,
          });
          observedBytes += bytesRead;
          offset += bytesRead;
          for (let __policyOnce7 = (readResult.eof) ? 1 : 0; __policyOnce7-- > 0;) {
            reachedEof = true;
            break __policyT1;
          }
        }
        ((reachedEof) ? (() => {
          text += decoder.decode();
        })() : undefined);
        const truncated =
          sourceSize > LOCAL_MARKDOWN_PREVIEW_MAX_BYTES ||
          observedBytes < maxPreviewBytes ||
          (!reachedEof && sourceSize <= LOCAL_MARKDOWN_PREVIEW_MAX_BYTES);
        fileTransferRuntimeRef.current.setPreviewText(entry.name, text);
        setPreviewSource({
          kind: "local",
          sourcePath,
          sourceIdentity: sourcePath,
          truncated,
        });
        setPreviewSaveStatus(null);
        setExternalEditCopy(null);
        forceRuntimeTick();
      } catch (error) {
        fileTransferRuntimeRef.current.setPreviewError(
          entry.name,
          error instanceof Error ? error.message : String(error),
        );
        setPreviewSource({
          kind: "local",
          sourcePath: joinLocalDisplayPath(localPath, entry.name),
          sourceIdentity: joinLocalDisplayPath(localPath, entry.name),
          truncated: false,
        });
        forceRuntimeTick();
      }
return true;
})();
},
    [checkLocalStoragePermission, fileTransferRuntimeRef, forceRuntimeTick, localPath],
  );

  const uploadChunksToRemote = useCallback(
    async (options: {
      fileName: string;
      totalBytes: number;
      totalChunks: number;
      readChunk: (chunkIndex: number) => Promise<string>;
      savingStatus: string;
      successStatus: string;
    }) => {
const sendUploadMessage = sendJsonRef.current;
return (!sendUploadMessage) ? (() => {
        setPreviewSaveStatus("保存失败：文件传输通道未就绪，请等待连接恢复后重试。");
        return false;
      })() : (async () => {
let uploadRequest: ReturnType<FileTransferSessionRuntime["startUpload"]> | null =
        null;
let endSent = false;
try {
        const targetDir = remotePath.trim();
        ((!targetDir) ? (() => {
          throw new Error("remote path unavailable");
        })() : undefined);
        setPreviewSaveStatus(options.savingStatus);
        uploadRequest = fileTransferRuntimeRef.current.startUpload(
          { name: options.fileName, size: options.totalBytes },
          targetDir,
          options.totalChunks,
        );
        const currentUploadRequest = uploadRequest;
        forceRuntimeTick();
        sendUploadMessage(currentUploadRequest.startMessage);
        await sendBoundedFileUploadChunks({
          totalChunks: options.totalChunks,
          waitForProgress: currentUploadRequest.waitForProgress,
          resume: currentUploadRequest.resumePolicy,
          readChunk: options.readChunk,
          sendChunk: (chunkIndex, dataBase64) => {
const chunkMessage = currentUploadRequest.buildChunkMessage(
              chunkIndex,
              dataBase64,
            );
const encodedFrameChars = JSON.stringify(chunkMessage).length;
return (encodedFrameChars > FILE_TRANSFER_WIRE_FRAME_MAX_CHARS) ? (() => {
              throw new Error(
                `edited text chunk ${chunkIndex} wire frame too large: ${encodedFrameChars} chars`,
              );
            })() : (() => {
sendUploadMessage(chunkMessage);
})();
},
        });
        sendUploadMessage(currentUploadRequest.endMessage);
        endSent = true;
        await currentUploadRequest.waitForDone();
        setPreviewSaveStatus(options.successStatus);
        requestRemoteList(remotePath);
        return true;
      } catch (error) {
        ((uploadRequest) ? (() => {
          ((!endSent) ? (() => {
            sendUploadMessage(uploadRequest.endMessage);
          })() : undefined);
          fileTransferRuntimeRef.current.markTransferError(
            uploadRequest.requestId,
            error instanceof Error ? error.message : String(error),
          );
        })() : undefined);
        setPreviewSaveStatus(
          `保存失败：${error instanceof Error ? error.message : String(error)}`,
        );
        forceRuntimeTick();
        return false;
      }
})();
},
    [fileTransferRuntimeRef, forceRuntimeTick, remotePath, requestRemoteList, sendJsonRef],
  );

  const savePreviewToRemote = useCallback(async () => {
const fileName = preview.fileName;
return (!fileName || previewSaving) ? (() => {
      return;
    })() : (previewSource?.kind === "local" && previewSource.truncated) ? (() => {
      setPreviewSaveStatus(
        "保存失败：本地预览已截断，请先本地打开完整副本后再同步。",
      );
      return;
    })() : (async () => {
const textToSave = previewEditorDirty
      ? previewEditorText
      : preview.text ?? previewEditorText;
const encoded = new TextEncoder().encode(textToSave);
const chunkCount = Math.max(1, Math.ceil(encoded.length / FILE_CHUNK_SIZE));
setPreviewSaving(true);
try {
      await uploadChunksToRemote({
        fileName,
        totalBytes: encoded.length,
        totalChunks: chunkCount,
        savingStatus: "保存到远端中…",
        successStatus: "已保存到远端",
        readChunk: async (chunkIndex) => {
          const start = chunkIndex * FILE_CHUNK_SIZE;
          const end = Math.min(start + FILE_CHUNK_SIZE, encoded.length);
          return encodeBytesToBase64(encoded.subarray(start, end));
        },
      });
    } finally {
      setPreviewSaving(false);
    }
})();
}, [
    preview.fileName,
    preview.text,
    previewSource,
    previewEditorDirty,
    previewEditorText,
    previewSaving,
    uploadChunksToRemote,
  ]);

  const openPreviewInLocalEditor = useCallback(async () => {
const fileName = preview.fileName;
return (!fileName) ? (() => {
      return;
    })() : (async () => {
try {
      const permissionGranted = await ensureLocalStoragePermission(true);
      for (let __policyOnce11 = (!permissionGranted) ? 1 : 0; __policyOnce11-- > 0;) {
        setPreviewSaveStatus("本地打开失败：未获得本地存储权限。");
        return;
      }
      const existingEditCopy =
        externalEditCopy?.fileName === fileName ? externalEditCopy : null;
      const sourceKind = previewSource?.kind || "remote";
      const sourceIdentity =
        previewSource?.sourceIdentity ||
        joinRemoteCopyIdentity(daemonFileScopeId, remotePath || localPath, fileName);
      const targetPath = existingEditCopy
        ? existingEditCopy.path
        : sourceKind === "local" && previewSource?.kind === "local"
        ? buildLocalPreviewEditCopyPath(previewSource.sourcePath, fileName)
        : buildRemoteLocalEditCopyPath(sourceIdentity, fileName);
      const existingCopy = existingEditCopy
        ? null
        : await resolveExistingLocalEditCopy(targetPath);
      const copyState = existingCopy?.exists
        ? readLocalEditCopyState(sourceKind, sourceIdentity, targetPath)
        : null;
      const shouldReuseExistingCopy = Boolean(
        existingEditCopy ||
        (existingCopy?.exists &&
          copyState &&
          (copyState.state === "unsynced" ||
            copyState.size !== existingCopy.stat.size ||
            copyState.modified !== existingCopy.stat.modified)),
      );
      ((existingCopy?.exists && !copyState) ? (() => {
        throw new Error(
          "本地编辑副本状态未知，已停止覆盖；请手动同步或删除该副本后重试。",
        );
      })() : undefined);
      for (const __policyCond2 of [(shouldReuseExistingCopy)]) { for (let __policyOnce2 = __policyCond2 ? 1 : 0; __policyOnce2-- > 0;) {
        // Preserve unsynced external-editor changes; this path only reopens the existing copy.
      } for (let __policyElse2 = __policyCond2 ? 0 : 1; __policyElse2-- > 0;) { for (const __policyCond13 of [(previewSource?.kind === "local" && previewSource.truncated)]) { for (let __policyOnce13 = __policyCond13 ? 1 : 0; __policyOnce13-- > 0;) {
        const livePreviewSource = previewSource as Extract<NonNullable<typeof previewSource>, { kind: "local" }>;
        await StoragePermissionPlugin.copyFile({
          sourcePath: livePreviewSource.sourcePath,
          targetPath,
        });
      } for (let __policyElse13 = __policyCond13 ? 0 : 1; __policyElse13-- > 0;) {
        const textToOpen = previewEditorDirty
          ? previewEditorText
          : preview.text ?? previewEditorText;
        const encoded = new TextEncoder().encode(textToOpen);
        await StoragePermissionPlugin.writeFile({
          path: targetPath,
          data: encodeBytesToBase64(encoded),
        });
      } } } }
      writeLocalEditCopyState(sourceKind, sourceIdentity, {
        state: "unsynced",
        path: targetPath,
        fileName,
        size: existingCopy?.exists ? existingCopy.stat.size : -1,
        modified: existingCopy?.exists ? existingCopy.stat.modified : -1,
      });
      await StoragePermissionPlugin.openFile({
        path: targetPath,
        mimeType: resolveTextMimeType(fileName),
      });
      setExternalEditCopy({ fileName, path: targetPath });
      setPreviewSaveStatus(
        shouldReuseExistingCopy
          ? "已重新打开本地副本，编辑后点“同步本地副本”"
          : "已写入本地副本，编辑后点“同步本地副本”",
      );
      for (let __policyOnce14 = (!browserMode) ? 1 : 0; __policyOnce14-- > 0;) {
        await loadLocalDir(localPath, { requestPermission: false });
      }
    } catch (error) {
      setPreviewSaveStatus(
        `本地打开失败：${error instanceof Error ? error.message : String(error)}`,
      );
    }
})();
}, [
    ensureLocalStoragePermission,
    browserMode,
    loadLocalDir,
    localPath,
    preview.fileName,
    preview.text,
    previewSource,
    externalEditCopy,
    previewEditorDirty,
    previewEditorText,
    daemonFileScopeId,
    remotePath,
  ]);

  const syncExternalEditCopyToRemote = useCallback(async () => {
const fileName = preview.fileName;
const localCopy = externalEditCopy;
return (!fileName || !localCopy || localCopy.fileName !== fileName || previewSaving) ? (() => {
      return;
    })() : (async () => {
setPreviewSaving(true);
try {
      const permissionGranted = await ensureLocalStoragePermission(true);
      for (let __policyOnce15 = (!permissionGranted) ? 1 : 0; __policyOnce15-- > 0;) {
        setPreviewSaveStatus("同步失败：未获得本地存储权限。");
        return;
      }
      const snapshotPath = buildLocalEditSnapshotPath(localCopy.path);
      const snapshot = await StoragePermissionPlugin.createStableFileSnapshot({
        sourcePath: localCopy.path,
        snapshotPath,
      });
      const totalBytes = Math.max(0, snapshot.size);
      const totalChunks = Math.max(1, Math.ceil(totalBytes / FILE_CHUNK_SIZE));
      const uploaded = await uploadChunksToRemote({
        fileName,
        totalBytes,
        totalChunks,
        savingStatus: "同步本地副本到远端中…",
        successStatus: "本地副本已同步到远端",
        readChunk: async (chunkIndex) => {
const offset = chunkIndex * FILE_CHUNK_SIZE;
const length =
            totalBytes === 0
              ? 0
              : Math.min(FILE_CHUNK_SIZE, Math.max(0, totalBytes - offset));
return (length === 0) ? (() => {
            return "";
          })() : (async () => {
const readResult = await StoragePermissionPlugin.readFileChunk({
            path: snapshot.path,
            offset,
            length,
          });
return (readResult.bytesRead !== length) ? (() => {
            throw new Error(
              `local edit snapshot chunk ${chunkIndex} read ${readResult.bytesRead} bytes, expected ${length}`,
            );
          })() : (async () => {
return typeof readResult.data === "string" ? readResult.data : "";
})();
})();
},
      });
      for (let __policyOnce3 = (uploaded) ? 1 : 0; __policyOnce3-- > 0;) {
        const sourceKind = previewSource?.kind || "remote";
        const sourceIdentity =
          previewSource?.sourceIdentity ||
          joinRemoteCopyIdentity(daemonFileScopeId, remotePath || localPath, fileName);
        const sourceStat = await StoragePermissionPlugin.stat({ path: localCopy.path });
        ((sourceStat.type !== "file") ? (() => {
          throw new Error("local edit copy path is no longer a file after sync");
        })() : undefined);
        writeLocalEditCopyState(sourceKind, sourceIdentity, {
          state: "synced",
          path: localCopy.path,
          fileName,
          size: sourceStat.size,
          modified: sourceStat.modified,
        });
      }
      try {
        await StoragePermissionPlugin.deleteFile({ path: snapshot.path });
      } catch (cleanupError) {
        ((uploaded) ? (() => {
          setPreviewSaveStatus(
            `本地副本已同步到远端；临时快照清理失败：${
              cleanupError instanceof Error ? cleanupError.message : String(cleanupError)
            }`,
          );
        })() : (() => {
          throw cleanupError;
        })());
      }
      for (let __policyOnce18 = (!browserMode) ? 1 : 0; __policyOnce18-- > 0;) {
        await loadLocalDir(localPath, { requestPermission: false });
      }
    } catch (error) {
      setPreviewSaveStatus(
        `同步失败：${error instanceof Error ? error.message : String(error)}`,
      );
    } finally {
      setPreviewSaving(false);
    }
})();
}, [
    ensureLocalStoragePermission,
    browserMode,
    externalEditCopy,
    loadLocalDir,
    localPath,
    daemonFileScopeId,
    preview.fileName,
    previewSource,
    previewSaving,
    remotePath,
    uploadChunksToRemote,
  ]);

  const handlePreviewEditorTextChange = useCallback((nextValue: string) => {
    setPreviewEditorText(nextValue);
    setPreviewEditorDirty(true);
    setPreviewSaveStatus(null);
  }, []);

  const previewOpen = Boolean(preview.fileName);
  const previewActionUnavailable = Boolean(preview.loading || preview.error);
  const saveDisabledForPreview = Boolean(
    previewActionUnavailable ||
    previewSaving ||
    (previewSource?.kind === "local" && previewSource.truncated),
  );
  const localOpenDisabledForPreview = previewActionUnavailable || previewSaving;
  const syncCopyDisabledForPreview = previewActionUnavailable || previewSaving;

  return {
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
  };
}
