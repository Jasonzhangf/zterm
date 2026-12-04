import { mkdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'fs';
import { basename, extname, join } from 'path';
import { runPhase3Upload } from './dagpipe-bridge';
import { revealFileOnHost } from './reveal-file-on-host';
import type {
  AttachFileStartPayload,
  FileUploadChunkPayload,
  FileUploadEndPayload,
  FileUploadStartPayload,
  PasteImageFromUploadPayload,
  PasteImagePayload,
  PasteImageStartPayload,
} from '@zterm/shared/protocol';
import type { TerminalSession, PendingBinaryTransfer } from './terminal-runtime-types';
import type {
  PendingUploadState,
  TerminalFileTransferRuntimeDeps,
} from './terminal-file-transfer-types';

export interface TerminalFileTransferBinaryRuntime {
  handlePasteImage: (session: TerminalSession, payload: PasteImagePayload) => void;
  handlePasteImageFromUpload: (session: TerminalSession, payload: PasteImageFromUploadPayload) => void;
  handleFileUploadStart: (session: TerminalSession, payload: FileUploadStartPayload) => void;
  handleFileUploadChunk: (session: TerminalSession, payload: FileUploadChunkPayload) => void;
  handleFileUploadEnd: (session: TerminalSession, payload: FileUploadEndPayload) => void;
  handleBinaryPayload: (session: TerminalSession, buffer: Buffer) => void;
}

export function createTerminalFileTransferBinaryRuntime(
  deps: TerminalFileTransferRuntimeDeps,
): TerminalFileTransferBinaryRuntime {
  const pendingUploads = new Map<string, PendingUploadState>();
  const pendingRevealUploads = new Set<string>();
  const pendingPasteImages = new Map<string, NonNullable<FileUploadStartPayload['pasteImage']>>();
  const stagedPasteImages = new Map<string, { path: string; metadata: NonNullable<FileUploadStartPayload['pasteImage']>; bytes: number }>();

  function getStagingDir() {
    return join(deps.uploadDir, 'paste-staging');
  }

  function sanitizeUploadFileName(input?: string) {
    const generatedName = `upload-${Date.now()}`;
    const candidate = (input || generatedName).trim() || generatedName;
    return candidate.replace(/[^a-zA-Z0-9._-]/g, '-');
  }

  function ensureUploadDir() {
    mkdirSync(deps.uploadDir, { recursive: true });
  }

  function normalizeImageToPng(inputPath: string, preferredBaseName: string) {
    ensureUploadDir();
    const outputPath = join(deps.uploadDir, `${preferredBaseName}-${Date.now()}.png`);
    deps.runCommand('sips', ['-s', 'format', 'png', inputPath, '--out', outputPath]);
    return outputPath;
  }

  function writeImageToClipboard(pngPath: string) {
    deps.runCommand('osascript', [
      '-e',
      `set f to POSIX file "${pngPath.replace(/"/g, '\\"')}"`,
      '-e',
      'set the clipboard to (read f as «class PNGf»)',
    ]);
  }

  function writeTextToClipboard(textPath: string) {
    if (process.platform === 'darwin') {
      deps.runCommand('osascript', [
        '-e',
        `set f to POSIX file "${textPath.replace(/"/g, '\\"')}"`,
        '-e',
        'set the clipboard to (read f as «class utf8»)',
      ]);
      return;
    }
    deps.runCommand('sh', [
      '-c',
      'xclip -selection clipboard < "$1" || xsel --clipboard --input < "$1" || wl-copy < "$1"',
      'sh',
      textPath,
    ]);
  }

  function logCleanupFailure(scope: string, filePath: string, error: unknown) {
    console.warn(
      `[${deps.logTimePrefix()}] ${scope} cleanup failed for ${filePath}: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }

  function persistClipboardImageBuffer(
    fileMeta: { name: string; mimeType: string },
    buffer: Buffer,
  ) {
    ensureUploadDir();
    const safeName = sanitizeUploadFileName(fileMeta.name || 'upload');
    const explicitExt = extname(safeName);
    const sourceExt =
      explicitExt
      || (fileMeta.mimeType === 'image/jpeg'
        ? '.jpg'
        : fileMeta.mimeType === 'image/png'
          ? '.png'
          : fileMeta.mimeType === 'image/gif'
            ? '.gif'
            : '');
    const sourcePath = join(deps.uploadDir, `${safeName.replace(/\.[^.]+$/u, '')}-${Date.now()}${sourceExt}`);
    writeFileSync(sourcePath, buffer);
    const pngPath = normalizeImageToPng(sourcePath, safeName.replace(/\.[^.]+$/u, ''));
    writeImageToClipboard(pngPath);
    return { sourcePath, pngPath, bytes: buffer.byteLength };
  }

  function persistClipboardImage(payload: PasteImagePayload) {
    return persistClipboardImageBuffer(
      {
        name: payload.name,
        mimeType: payload.mimeType,
      },
      Buffer.from(payload.dataBase64, 'base64'),
    );
  }

  function consumePendingBinaryTransfer<TPayload extends { byteLength: number }>(
    pending: PendingBinaryTransfer<TPayload> | null,
    buffer: Buffer,
  ) {
    if (!pending) {
      return { pending: null, complete: null as Buffer | null, error: null as string | null };
    }

    pending.chunks.push(buffer);
    pending.receivedBytes += buffer.length;
    if (pending.receivedBytes > pending.payload.byteLength) {
      return {
        pending: null,
        complete: null as Buffer | null,
        error: `Binary payload exceeded expected size (${pending.receivedBytes} > ${pending.payload.byteLength})`,
      };
    }

    if (pending.receivedBytes < pending.payload.byteLength) {
      return { pending, complete: null as Buffer | null, error: null as string | null };
    }

    return {
      pending: null,
      complete: Buffer.concat(pending.chunks, pending.payload.byteLength),
      error: null as string | null,
    };
  }

  function cleanupClipboardImageFiles(sourcePath: string, pngPath: string) {
    try {
      unlinkSync(sourcePath);
    } catch (error) {
      logCleanupFailure('paste-image', sourcePath, error);
    }
    try {
      unlinkSync(pngPath);
    } catch (error) {
      logCleanupFailure('paste-image', pngPath, error);
    }
  }

  function sendImagePasted(session: TerminalSession, payload: { name: string; mimeType: string }, bytes: number) {
    deps.sendMessage(session, {
      type: 'image-pasted',
      payload: {
        name: payload.name,
        mimeType: payload.mimeType,
        bytes,
      },
    });
  }

  function sendImagePasteError(session: TerminalSession, message: string) {
    deps.sendMessage(session, {
      type: 'error',
      payload: { message: `Failed to paste image: ${message}`, code: 'paste_image_failed' },
    });
  }

  function emitImagePaste(
    session: TerminalSession,
    payload: {
      name: string;
      mimeType: string;
      clipboardOnly?: boolean;
      pasteSequence?: string;
      pasteTarget?: PasteImageStartPayload['pasteTarget'];
    },
    bufferFactory: () => { sourcePath: string; pngPath: string; bytes: number },
    cleanupInput?: () => void,
  ) {
    try {
      const { sourcePath, pngPath, bytes } = bufferFactory();
      if (payload.clipboardOnly) {
        if (payload.pasteTarget?.kind === 'remote-window' && deps.pastePathToRemoteWindow) {
          mkdirSync(deps.downloadsDir, { recursive: true });
          const savedName = payload.name || `clipboard-${Date.now()}.png`;
          const targetPath = join(deps.downloadsDir, savedName);
          writeFileSync(targetPath, readFileSync(sourcePath));
          void Promise.resolve(deps.pastePathToRemoteWindow(session, payload.pasteTarget, targetPath)).then(() => {
            sendImagePasted(session, payload, bytes);
            cleanupClipboardImageFiles(sourcePath, pngPath);
            cleanupInput?.();
          }).catch((error) => {
            cleanupClipboardImageFiles(sourcePath, pngPath);
            cleanupInput?.();
            sendImagePasteError(session, error instanceof Error ? error.message : String(error));
          });
          return;
        }
        sendImagePasted(session, payload, bytes);
        cleanupClipboardImageFiles(sourcePath, pngPath);
        cleanupInput?.();
        return;
      }
      if (payload.pasteTarget?.kind === 'remote-window') {
        if (!deps.pasteImageToRemoteWindow) {
          cleanupClipboardImageFiles(sourcePath, pngPath);
          cleanupInput?.();
          sendImagePasteError(session, 'remote window image paste is not available');
          return;
        }
        let imagePngBase64: string | undefined;
        try {
          imagePngBase64 = readFileSync(pngPath).toString('base64');
        } catch {
          try {
            imagePngBase64 = readFileSync(sourcePath).toString('base64');
          } catch {
            imagePngBase64 = undefined;
          }
        }
        void Promise.resolve(deps.pasteImageToRemoteWindow(session, payload.pasteTarget, {
          name: payload.name,
          mimeType: payload.mimeType,
          bytes,
          imagePngBase64,
        })).then(() => {
          sendImagePasted(session, payload, bytes);
          cleanupClipboardImageFiles(sourcePath, pngPath);
          cleanupInput?.();
        }).catch((error) => {
          cleanupClipboardImageFiles(sourcePath, pngPath);
          cleanupInput?.();
          sendImagePasteError(session, error instanceof Error ? error.message : String(error));
        });
        return;
      }

      const mirror = deps.getSessionMirror(session);
      if (!mirror || mirror.lifecycle !== 'ready') {
        cleanupClipboardImageFiles(sourcePath, pngPath);
        cleanupInput?.();
        deps.sendMessage(session, {
          type: 'error',
          payload: { message: 'Session is not ready for image paste', code: 'session_not_ready' },
        });
        return;
      }
      if (mirror.backend === 'rex') {
        cleanupClipboardImageFiles(sourcePath, pngPath);
        cleanupInput?.();
        sendImagePasteError(session, 'Rex terminal source does not support image paste in V1');
        return;
      }
      const pasteSequence = payload.pasteSequence || '\x16';
      void deps.enqueueBackendInput(mirror.sessionName, pasteSequence, false, mirror.backend)
        .then((wrote) => {
          if (!wrote) {
            throw new Error('backend input was not accepted');
          }
          deps.scheduleMirrorLiveSync(mirror, 33);
          sendImagePasted(session, payload, bytes);
          cleanupClipboardImageFiles(sourcePath, pngPath);
          cleanupInput?.();
        })
        .catch((error) => {
          cleanupClipboardImageFiles(sourcePath, pngPath);
          cleanupInput?.();
          sendImagePasteError(session, error instanceof Error ? error.message : String(error));
        });
    } catch (error) {
      sendImagePasteError(session, error instanceof Error ? error.message : String(error));
    }
  }

  function handlePasteImage(session: TerminalSession, payload: PasteImagePayload) {
    emitImagePaste(session, payload, () => persistClipboardImage(payload));
  }

  function handlePasteImageFromUpload(session: TerminalSession, payload: PasteImageFromUploadPayload) {
    const staged = stagedPasteImages.get(payload.requestId);
    if (!staged) {
      deps.sendMessage(session, {
        type: 'error',
        payload: {
          message: 'No completed paste-image upload for requestId',
          code: 'paste_image_no_pending',
        },
      });
      return;
    }
    stagedPasteImages.delete(payload.requestId);
    if (staged.metadata.clipboardOnly && staged.metadata.mimeType.startsWith('text/')) {
      try {
        writeTextToClipboard(staged.path);
        sendImagePasted(session, staged.metadata, staged.bytes);
      } catch (error) {
        sendImagePasteError(session, error instanceof Error ? error.message : String(error));
      } finally {
        try {
          unlinkSync(staged.path);
        } catch (error) {
          logCleanupFailure('paste-image-upload', staged.path, error);
        }
      }
      return;
    }
    emitImagePaste(
      session,
      staged.metadata,
      () => persistClipboardImageBuffer(
        { name: staged.metadata.name, mimeType: staged.metadata.mimeType },
        readFileSync(staged.path),
      ),
      () => {
        try {
          unlinkSync(staged.path);
        } catch (error) {
          logCleanupFailure('paste-image-upload', staged.path, error);
        }
      },
    );
  }

  function handleFileUploadStart(session: TerminalSession, payload: FileUploadStartPayload) {
    const { requestId, targetDir, fileName, fileSize, chunkCount } = payload;

    // Thin Phase3 admission gate: policy inputs stay always-allow until the Rust
    // graph owns real permission truth; TS remains the behavior owner on PASS.
    const uploadGate = runPhase3Upload({
      execution_id: 'daemon-file-upload',
      attempt_id: '1',
      inputs: {
        'arc.upload_intent': { uploadId: requestId },
        'arc.transfer_policy': { allowUpload: true },
      },
    });
    if (!uploadGate.ok) {
      deps.sendMessage(session, {
        type: 'file-upload-error',
        payload: { requestId, error: `dagpipe_file_upload_rejected: ${uploadGate.error}` },
      });
      return;
    }

    const isPasteUpload = Boolean(payload.pasteImage);
    const resolvedTargetDir = isPasteUpload
      ? getStagingDir()
      : (targetDir && targetDir.trim() ? targetDir : deps.downloadsDir);
    const resolvedFileName = isPasteUpload
      ? `${requestId}.bin`
      : (basename(fileName || 'attachment').replace(/[/\\]/g, '_') || 'attachment');
    if (payload.revealInFileManager) {
      pendingRevealUploads.add(requestId);
    }

    mkdirSync(resolvedTargetDir, { recursive: true });

    const existing = payload.resume ? pendingUploads.get(requestId) : undefined;
    if (existing && existing.targetDir === resolvedTargetDir && existing.fileName === resolvedFileName) {
      deps.sendMessage(session, {
        type: 'file-upload-progress',
        payload: { requestId, chunkIndex: existing.chunks.size, totalChunks: existing.totalChunks },
      });
      return;
    }

    pendingUploads.set(requestId, {
      targetDir: resolvedTargetDir,
      fileName: resolvedFileName,
      fileSize,
      chunks: new Map(),
      totalChunks: chunkCount,
      receivedChunks: 0,
    });

    console.log(`[file-upload] start requestId=${requestId} session=${session.sessionName} bytes=${fileSize} chunks=${chunkCount} paste=${isPasteUpload}`);
    if (payload.pasteImage) {
      pendingPasteImages.set(requestId, payload.pasteImage);
    }
    deps.sendMessage(session, {
      type: 'file-upload-progress',
      payload: { requestId, chunkIndex: 0, totalChunks: chunkCount },
    });
  }

  function handleFileUploadChunk(session: TerminalSession, payload: FileUploadChunkPayload) {
    const { requestId, chunkIndex, dataBase64 } = payload;
    const upload = pendingUploads.get(requestId);

    if (!upload) {
      deps.sendMessage(session, { type: 'file-upload-error', payload: { requestId, error: 'No pending upload' } });
      return;
    }

    if (!Number.isInteger(chunkIndex) || chunkIndex < 0 || chunkIndex >= upload.totalChunks) {
      pendingUploads.delete(requestId);
      deps.sendMessage(session, {
        type: 'file-upload-error',
        payload: { requestId, error: `Invalid chunk index ${chunkIndex} for ${upload.totalChunks} chunks` },
      });
      return;
    }

    const chunk = Buffer.from(dataBase64, 'base64');
    const existing = upload.chunks.get(chunkIndex);
    if (existing && !existing.equals(chunk)) {
      pendingUploads.delete(requestId);
      deps.sendMessage(session, {
        type: 'file-upload-error',
        payload: { requestId, error: `Conflicting duplicate chunk ${chunkIndex}` },
      });
      return;
    }
    if (!existing) {
      upload.chunks.set(chunkIndex, chunk);
    }
    while (upload.chunks.has(upload.receivedChunks)) {
      upload.receivedChunks += 1;
    }
    if (chunkIndex === 0 || upload.receivedChunks === upload.totalChunks || upload.receivedChunks % 64 === 0) {
      console.log(`[file-upload] progress requestId=${requestId} ack=${upload.receivedChunks}/${upload.totalChunks}`);
    }

    deps.sendMessage(session, {
      type: 'file-upload-progress',
      payload: { requestId, chunkIndex: upload.receivedChunks, totalChunks: upload.totalChunks },
    });
  }

  function handleFileUploadEnd(session: TerminalSession, payload: FileUploadEndPayload) {
    const { requestId } = payload;
    const upload = pendingUploads.get(requestId);

    if (!upload) {
      deps.sendMessage(session, { type: 'file-upload-error', payload: { requestId, error: 'No pending upload' } });
      return;
    }

    try {
      if (upload.receivedChunks !== upload.totalChunks || upload.chunks.size !== upload.totalChunks) {
        throw new Error(
          `Upload incomplete: acknowledged ${upload.receivedChunks} of ${upload.totalChunks} chunks`,
        );
      }
      const sortedChunks: Buffer[] = [];
      for (let i = 0; i < upload.totalChunks; i += 1) {
        const chunk = upload.chunks.get(i);
        if (!chunk) {
          throw new Error(`Missing chunk ${i}`);
        }
        sortedChunks.push(chunk);
      }

      const filePath = join(upload.targetDir, upload.fileName);
      const fileBuffer = Buffer.concat(sortedChunks);
      if (fileBuffer.length !== upload.fileSize) {
        throw new Error(
          `Upload size mismatch: received ${fileBuffer.length} bytes, expected ${upload.fileSize}`,
        );
      }
      writeFileSync(filePath, fileBuffer);
      const persistedBytes = statSync(filePath).size;
      if (persistedBytes !== upload.fileSize) {
        throw new Error(
          `Upload persisted size mismatch: wrote ${persistedBytes} bytes, expected ${upload.fileSize}`,
        );
      }

      console.log(`[file-upload] complete requestId=${requestId} bytes=${persistedBytes} path=${filePath}`);
      if (pendingRevealUploads.delete(requestId)) {
        revealFileOnHost(filePath);
      }
      deps.sendMessage(session, {
        type: 'file-upload-complete',
        payload: { requestId, filePath, bytes: persistedBytes },
      });
      if (upload.targetDir !== getStagingDir()) {
        deps.onFileUploadPersisted?.(upload.targetDir);
      }
      const pasteMetadata = pendingPasteImages.get(requestId);
      if (pasteMetadata) {
        stagedPasteImages.set(requestId, {
          path: filePath,
          metadata: pasteMetadata,
          bytes: persistedBytes,
        });
        pendingPasteImages.delete(requestId);
      }
    } catch (error) {
      pendingPasteImages.delete(requestId);
      deps.sendMessage(session, {
        type: 'file-upload-error',
        payload: { requestId, error: error instanceof Error ? error.message : String(error) },
      });
    } finally {
      pendingUploads.delete(requestId);
    }
  }

  function handleAttachFileBinary(session: TerminalSession, buffer: Buffer) {
    const pendingTransfer = session.pendingAttachFile;
    const consume = consumePendingBinaryTransfer<AttachFileStartPayload>(pendingTransfer, buffer);
    session.pendingAttachFile = consume.pending;

    if (!pendingTransfer) {
      deps.sendMessage(session, {
        type: 'error',
        payload: { message: 'No pending attach-file when binary arrived', code: 'attach_file_no_pending' },
      });
      return;
    }
    if (consume.error) {
      deps.sendMessage(session, {
        type: 'error',
        payload: { message: consume.error, code: 'attach_file_size_mismatch' },
      });
      return;
    }
    if (!consume.complete) {
      return;
    }

    const payload = pendingTransfer.payload;
    if (payload.pasteTarget?.kind === 'downloads-reveal') {
      try {
        mkdirSync(deps.downloadsDir, { recursive: true });
        const safeName = basename(payload.name || 'attachment').replace(/[/\\]/g, '_') || 'attachment';
        const targetPath = join(deps.downloadsDir, safeName);
        writeFileSync(targetPath, consume.complete);
        revealFileOnHost(targetPath);
        deps.sendMessage(session, {
          type: 'file-attached',
          payload: {
            name: safeName,
            path: targetPath,
            bytes: consume.complete?.length ?? 0,
          },
        });
      } catch (error) {
        const err = error instanceof Error ? error.message : String(error);
        deps.sendMessage(session, {
          type: 'error',
          payload: { message: `Failed to save and reveal file: ${err}`, code: 'attach_file_failed' },
        });
      }
      return;
    }
    if (payload.pasteTarget?.kind === 'remote-window') {
      if (!deps.pastePathToRemoteWindow) {
        deps.sendMessage(session, {
          type: 'error',
          payload: { message: 'Remote window file paste is not available', code: 'attach_file_failed' },
        });
        return;
      }
      try {
        mkdirSync(deps.downloadsDir, { recursive: true });
        const targetPath = join(deps.downloadsDir, payload.name);
        writeFileSync(targetPath, consume.complete);
        void Promise.resolve(deps.pastePathToRemoteWindow(session, payload.pasteTarget, targetPath))
          .then(() => {
            deps.sendMessage(session, {
              type: 'file-attached',
              payload: {
                name: payload.name,
                path: targetPath,
                bytes: consume.complete?.length ?? 0,
              },
            });
          })
          .catch((error) => {
            const err = error instanceof Error ? error.message : String(error);
            deps.sendMessage(session, {
              type: 'error',
              payload: { message: `Failed to attach file: ${err}`, code: 'attach_file_failed' },
            });
          });
      } catch (error) {
        const err = error instanceof Error ? error.message : String(error);
        deps.sendMessage(session, {
          type: 'error',
          payload: { message: `Failed to attach file: ${err}`, code: 'attach_file_failed' },
        });
      }
      return;
    }

    const mirror = deps.getSessionMirror(session);
    if (!mirror || mirror.lifecycle !== 'ready') {
      deps.sendMessage(session, {
        type: 'error',
        payload: { message: 'Session is not ready for file attach', code: 'session_not_ready' },
      });
      return;
    }
    if (mirror.backend === 'rex') {
      deps.sendMessage(session, {
        type: 'error',
        payload: {
          message: 'Rex terminal source does not support file attach in V1',
          code: 'rex_file_transfer_unsupported',
        },
      });
      return;
    }

    try {
      const payload = pendingTransfer.payload;
      mkdirSync(deps.downloadsDir, { recursive: true });
      const targetPath = join(deps.downloadsDir, payload.name);
      writeFileSync(targetPath, consume.complete);
      void deps.enqueueBackendInput(mirror.sessionName, targetPath, true, mirror.backend)
        .then((wrote) => {
          if (!wrote) {
            throw new Error('backend input was not accepted');
          }
          deps.scheduleMirrorLiveSync(mirror, 33);
          deps.sendMessage(session, {
            type: 'file-attached',
            payload: {
              name: payload.name,
              path: targetPath,
              bytes: consume.complete?.length ?? 0,
            },
          });
        })
        .catch((error) => {
          const err = error instanceof Error ? error.message : String(error);
          deps.sendMessage(session, {
            type: 'error',
            payload: { message: `Failed to attach file: ${err}`, code: 'attach_file_failed' },
          });
        });
    } catch (error) {
      const err = error instanceof Error ? error.message : String(error);
      deps.sendMessage(session, {
        type: 'error',
        payload: { message: `Failed to attach file: ${err}`, code: 'attach_file_failed' },
      });
    }
  }

  function handlePasteImageBinary(session: TerminalSession, buffer: Buffer) {
    const pendingTransfer = session.pendingPasteImage;
    const consume = consumePendingBinaryTransfer<PasteImageStartPayload>(pendingTransfer, buffer);
    session.pendingPasteImage = consume.pending;

    if (!pendingTransfer) {
      deps.sendMessage(session, {
        type: 'error',
        payload: { message: 'No pending paste-image when binary arrived', code: 'paste_image_no_pending' },
      });
      return;
    }
    if (consume.error) {
      deps.sendMessage(session, {
        type: 'error',
        payload: { message: consume.error, code: 'paste_image_size_mismatch' },
      });
      return;
    }
    if (!consume.complete) {
      return;
    }

    const pending = pendingTransfer.payload;
    emitImagePaste(session, pending, () => persistClipboardImageBuffer(
      {
        name: pending.name,
        mimeType: pending.mimeType,
      },
      consume.complete!,
    ));
  }

  function handleBinaryPayload(session: TerminalSession, buffer: Buffer) {
    if (session.pendingAttachFile) {
      handleAttachFileBinary(session, buffer);
      return;
    }
    handlePasteImageBinary(session, buffer);
  }

  return {
    handlePasteImage,
    handlePasteImageFromUpload,
    handleFileUploadStart,
    handleFileUploadChunk,
    handleFileUploadEnd,
    handleBinaryPayload,
  };
}
