import {
  existsSync,
  type FSWatcher,
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync,
  unlinkSync,
  watch,
} from 'fs';
import { join, resolve } from 'path';
import { WebSocket } from 'ws';
import type {
  FileCreateDirectoryRequestPayload,
  FileDownloadRequestPayload,
  FileListRequestPayload,
  RemoteScreenshotRequestPayload,
  RemoteWindowStreamRect,
} from '@zterm/shared/protocol';
import { resolveFileTransferListPath } from './file-transfer-path';
import { resolveRemoteScreenshotErrorMessage } from './remote-screenshot';
import { runPhase3FileBrowse, runPhase3Download } from './dagpipe-bridge';
import {
  TRANSPORT_BACKPRESSURE_BUFFERED_BYTES,
  TRANSPORT_BACKPRESSURE_LOW_WATER_BYTES,
} from './terminal-runtime-types';
import type { TerminalSession } from './terminal-runtime-types';
import {
  FILE_CHUNK_SIZE,
  REMOTE_SCREENSHOT_CAPTURE_TIMEOUT_MS,
  type TerminalFileTransferRuntimeDeps,
} from './terminal-file-transfer-types';

function logFileTransferRuntimeError(scope: string, error: unknown, context?: Record<string, unknown>) {
  console.error(`[terminal-file-transfer-list-runtime] ${scope}`, {
    error: error instanceof Error ? error.message : String(error),
    ...context,
  });
}

export interface TerminalFileTransferListRuntime {
  handleFileListRequest: (session: TerminalSession, payload: FileListRequestPayload) => void;
  handleFileCreateDirectoryRequest: (session: TerminalSession, payload: FileCreateDirectoryRequestPayload) => void;
  handleFileDownloadRequest: (session: TerminalSession, payload: FileDownloadRequestPayload) => void;
  handleRemoteScreenshotRequest: (session: TerminalSession, payload: RemoteScreenshotRequestPayload) => Promise<void>;
  refreshDirectoryCache: (path: string) => void;
  dispose: () => void;
}

type RemoteDirectoryEntry = { name: string; type: 'file' | 'directory'; size: number; modified: number };
const MAX_REMOTE_DIRECTORY_CACHE_ENTRIES = 32;

interface RemoteDirectoryCacheEntry {
  path: string;
  parentPath: string | null;
  entries: RemoteDirectoryEntry[];
  watcher: FSWatcher | null;
  refreshTimer: ReturnType<typeof setTimeout> | null;
  lastAccessedAt: number;
}

export function createTerminalFileTransferListRuntime(
  deps: TerminalFileTransferRuntimeDeps,
): TerminalFileTransferListRuntime {
  const directoryCache = new Map<string, RemoteDirectoryCacheEntry>();
  const cancelActiveDownloads = new Set<() => void>();

  function readDirectorySnapshot(resolvedPath: string) {
    const entries = readdirSync(resolvedPath, { withFileTypes: true });
    const fileEntries: RemoteDirectoryEntry[] = [];

    for (const entry of entries) {
      try {
        const stats = statSync(join(resolvedPath, entry.name));
        fileEntries.push({
          name: entry.name,
          type: entry.isDirectory() ? 'directory' : 'file',
          size: entry.isDirectory() ? 0 : stats.size,
          modified: stats.mtimeMs,
        });
      } catch (error) {
        logFileTransferRuntimeError('stat entry failed', error, {
          path: resolvedPath,
          entryName: entry.name,
        });
      }
    }

    fileEntries.sort((a, b) => {
      if (a.type !== b.type) {
        return a.type === 'directory' ? -1 : 1;
      }
      return a.name.localeCompare(b.name);
    });

    return {
      path: resolvedPath,
      parentPath: resolvedPath === '/' ? null : resolve(resolvedPath, '..'),
      entries: fileEntries,
    };
  }

  function refreshDirectoryCache(resolvedPath: string) {
    const previous = directoryCache.get(resolvedPath);
    const snapshot = readDirectorySnapshot(resolvedPath);
    const next: RemoteDirectoryCacheEntry = {
      ...snapshot,
      watcher: previous?.watcher ?? null,
      refreshTimer: previous?.refreshTimer ?? null,
      lastAccessedAt: Date.now(),
    };
    directoryCache.set(resolvedPath, next);
    evictStaleDirectoryCacheEntries();
    return next;
  }

  function closeDirectoryCacheEntry(entry: RemoteDirectoryCacheEntry) {
    if (entry.refreshTimer) {
      clearTimeout(entry.refreshTimer);
      entry.refreshTimer = null;
    }
    if (entry.watcher) {
      entry.watcher.close();
      entry.watcher = null;
    }
  }

  function evictStaleDirectoryCacheEntries() {
    while (directoryCache.size > MAX_REMOTE_DIRECTORY_CACHE_ENTRIES) {
      let oldestPath: string | null = null;
      let oldestAccessedAt = Number.POSITIVE_INFINITY;
      for (const [path, entry] of directoryCache.entries()) {
        if (entry.lastAccessedAt < oldestAccessedAt) {
          oldestPath = path;
          oldestAccessedAt = entry.lastAccessedAt;
        }
      }
      if (!oldestPath) {
        return;
      }
      const oldest = directoryCache.get(oldestPath);
      if (oldest) {
        closeDirectoryCacheEntry(oldest);
      }
      directoryCache.delete(oldestPath);
    }
  }

  function scheduleDirectoryCacheRefresh(resolvedPath: string) {
    const current = directoryCache.get(resolvedPath);
    if (!current || current.refreshTimer) {
      return;
    }
    current.refreshTimer = setTimeout(() => {
      const pending = directoryCache.get(resolvedPath);
      if (pending) {
        pending.refreshTimer = null;
      }
      try {
        refreshDirectoryCache(resolvedPath);
      } catch (error) {
        const failed = directoryCache.get(resolvedPath);
        if (failed) {
          closeDirectoryCacheEntry(failed);
        }
        directoryCache.delete(resolvedPath);
        logFileTransferRuntimeError('refresh cached directory failed', error, {
          path: resolvedPath,
        });
      }
    }, 50);
  }

  function watchDirectoryCache(resolvedPath: string) {
    const current = directoryCache.get(resolvedPath);
    if (!current || current.watcher) {
      return true;
    }
    try {
      const watcher = watch(resolvedPath, { persistent: false }, () => {
        scheduleDirectoryCacheRefresh(resolvedPath);
      });
      watcher.on('error', (error) => {
        const cached = directoryCache.get(resolvedPath);
        if (cached?.watcher === watcher) {
          closeDirectoryCacheEntry(cached);
          directoryCache.delete(resolvedPath);
        }
        logFileTransferRuntimeError('directory watcher failed', error, {
          path: resolvedPath,
        });
      });
      current.watcher = watcher;
      return true;
    } catch (error) {
      closeDirectoryCacheEntry(current);
      directoryCache.delete(resolvedPath);
      logFileTransferRuntimeError('watch cached directory failed', error, {
        path: resolvedPath,
      });
      return false;
    }
  }

  function getDirectoryCache(resolvedPath: string) {
    const cached = directoryCache.get(resolvedPath) ?? refreshDirectoryCache(resolvedPath);
    cached.lastAccessedAt = Date.now();
    const watchReady = watchDirectoryCache(resolvedPath);
    if (!watchReady) {
      return cached;
    }
    return directoryCache.get(resolvedPath) ?? cached;
  }

  function refreshDirectoryCacheFromPath(path: string) {
    const resolvedPath = resolveFileTransferListPath(path, () => path);
    try {
      refreshDirectoryCache(resolvedPath);
      watchDirectoryCache(resolvedPath);
    } catch (error) {
      const failed = directoryCache.get(resolvedPath);
      if (failed) {
        closeDirectoryCacheEntry(failed);
      }
      directoryCache.delete(resolvedPath);
      logFileTransferRuntimeError('refresh cached directory on demand failed', error, {
        path: resolvedPath,
      });
    }
  }

  function dispose() {
    for (const cancel of cancelActiveDownloads) {
      cancel();
    }
    cancelActiveDownloads.clear();
    for (const entry of directoryCache.values()) {
      closeDirectoryCacheEntry(entry);
    }
    directoryCache.clear();
  }

  function projectDirectoryEntries(cacheEntry: RemoteDirectoryCacheEntry, showHidden: boolean) {
    return showHidden
      ? cacheEntry.entries
      : cacheEntry.entries.filter((entry) => !entry.name.startsWith('.'));
  }

  function sendFileDownloadBuffer(
    session: TerminalSession,
    requestId: string,
    fileName: string,
    fileBuffer: Buffer,
    startChunkIndex = 0,
  ) {
    const totalChunks = Math.ceil(fileBuffer.length / FILE_CHUNK_SIZE);
    // The transport identity captured at dispatch time is the request's
    // physical destination. A retired/rotated transport must not receive a
    // late chunk from this request.
    const requestTransportId = session.transportId;
    let index = Math.max(0, Math.min(totalChunks, Math.floor(startChunkIndex || 0)));
    let cancelled = false;
    let waitTimer: ReturnType<typeof setTimeout> | null = null;
    // Hysteresis: once the high watermark is crossed, hold until the physical
    // queue drains to the low watermark, then resume from the same index.
    let draining = false;

    function stop() {
      cancelled = true;
      if (waitTimer) {
        clearTimeout(waitTimer);
        waitTimer = null;
      }
      cancelActiveDownloads.delete(stop);
    }

    function fail(error: unknown) {
      stop();
      deps.sendMessage(session, {
        type: 'file-download-error',
        payload: {
          requestId,
          error: error instanceof Error ? error.message : String(error),
        },
      });
    }

    function pump() {
      if (cancelled) {
        return;
      }
      if (session.transportId !== requestTransportId) {
        // Transport retired mid-download; drop this request rather than
        // forwarding its remaining bytes onto the replacement transport.
        stop();
        return;
      }
      const transport = session.transport;
      if (transport) {
        if (transport.readyState !== WebSocket.OPEN) {
          stop();
          return;
        }
        if (transport.flowUnknown) {
          // No valid flow observation yet (Android service projection has not
          // received the first native bufferedAmount snapshot). A missing
          // observation is not proof of an empty queue, so hold the same chunk
          // until a real flow value arrives.
          draining = true;
          waitTimer = setTimeout(() => {
            waitTimer = null;
            pump();
          }, 20);
          return;
        }
        const laneBufferedBytes = transport.bufferedAmountForLane
          ? transport.bufferedAmountForLane('bulk')
          : transport.bufferedAmount || 0;
        const bufferedBytes = Math.max(0, Math.floor(laneBufferedBytes));
        const holding = draining
          ? bufferedBytes > TRANSPORT_BACKPRESSURE_LOW_WATER_BYTES
          : bufferedBytes >= TRANSPORT_BACKPRESSURE_BUFFERED_BYTES;
        if (holding) {
          draining = true;
          // Single cancellable wait; no busy setImmediate polling under pressure.
          waitTimer = setTimeout(() => {
            waitTimer = null;
            pump();
          }, 20);
          return;
        }
        draining = false;
      }
      if (index >= totalChunks) {
        try {
          deps.sendMessage(session, {
            type: 'file-download-complete',
            payload: { requestId, fileName, totalBytes: fileBuffer.length },
          });
        } catch (error) {
          fail(error);
          return;
        }
        stop();
        return;
      }
      const start = index * FILE_CHUNK_SIZE;
      const end = Math.min(start + FILE_CHUNK_SIZE, fileBuffer.length);
      const chunk = fileBuffer.subarray(start, end);
      try {
        deps.sendMessage(session, {
          type: 'file-download-chunk',
          payload: {
            requestId,
            chunkIndex: index,
            totalChunks,
            fileName,
            dataBase64: chunk.toString('base64'),
          },
        });
      } catch (error) {
        // A send throw must not advance the chunk index nor emit complete.
        fail(error);
        return;
      }
      index += 1;
      setImmediate(pump);
    }

    cancelActiveDownloads.add(stop);
    pump();
  }

  function buildRemoteScreenshotFileName(prefix = 'remote-screenshot') {
    const now = new Date();
    const pad = (value: number) => String(value).padStart(2, '0');
    const safePrefix = prefix
      .trim()
      .replace(/[^A-Za-z0-9._-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 80) || 'remote-screenshot';
    return `${safePrefix}-${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}.png`;
  }

  function normalizeRemoteScreenshotRect(rect: RemoteWindowStreamRect | undefined, label: string): RemoteWindowStreamRect {
    if (!rect) {
      throw new Error(`${label} requires a capture rectangle`);
    }
    const values = [rect.x, rect.y, rect.width, rect.height];
    if (!values.every((value) => Number.isFinite(value))) {
      throw new Error(`${label} capture rectangle is invalid`);
    }
    const normalized = {
      x: Math.round(rect.x),
      y: Math.round(rect.y),
      width: Math.round(rect.width),
      height: Math.round(rect.height),
    };
    if (normalized.width <= 0 || normalized.height <= 0) {
      throw new Error(`${label} capture rectangle must have positive size`);
    }
    if (normalized.width > 20000 || normalized.height > 20000) {
      throw new Error(`${label} capture rectangle is too large`);
    }
    return normalized;
  }

  function resolveRemoteScreenshotCaptureRequest(payload: RemoteScreenshotRequestPayload): {
    fileName: string;
    windowId?: string;
    rect?: RemoteWindowStreamRect;
  } {
    const targetPayload = payload.target;
    if (!targetPayload) {
      return {
        fileName: buildRemoteScreenshotFileName(),
      };
    }
    if (targetPayload.kind !== 'remote-window' || !targetPayload.target) {
      throw new Error('remote screenshot target is invalid');
    }
    const target = targetPayload.target;
    const title = target.videoTarget.title || target.videoTarget.appBundleId || target.streamTargetId || 'window';
    if (target.videoTarget.kind === 'app-window') {
      const windowId = String(target.videoTarget.windowId || '').trim();
      if (!/^\d+$/u.test(windowId)) {
        throw new Error('remote window screenshot requires a numeric macOS window id');
      }
      return {
        fileName: buildRemoteScreenshotFileName(`remote-window-screenshot-${title}`),
        windowId,
      };
    }
    return {
      fileName: buildRemoteScreenshotFileName(`remote-window-screenshot-${title}`),
      rect: normalizeRemoteScreenshotRect(
        target.videoTarget.cropRectTopLeftPx,
        'remote window pane screenshot',
      ),
    };
  }

  function handleFileListRequest(session: TerminalSession, payload: FileListRequestPayload) {
    const { requestId, path: requestedPath, showHidden } = payload;
    const backend = session.backend;

    if (backend === 'rex') {
      deps.sendMessage(session, {
        type: 'file-list-error',
        payload: { requestId, error: 'Rex terminal source does not support file browsing in V1' },
      });
      return;
    }

    let resolvedPath: string;
    try {
      resolvedPath = resolveFileTransferListPath(
        requestedPath,
        () => deps.readTmuxPaneCurrentPath(session.sessionName, backend),
      );
    } catch (error) {
      deps.sendMessage(session, {
        type: 'file-list-error',
        payload: { requestId, error: error instanceof Error ? error.message : String(error) },
      });
      return;
    }

    // Thin Phase3 admission gate: policy inputs stay always-allow until the Rust
    // graph owns real permission truth; TS remains the behavior owner on PASS.
    const browseGate = runPhase3FileBrowse({
      execution_id: 'daemon-file-browse',
      attempt_id: '1',
      inputs: {
        'arc.file_browse_request': { path: resolvedPath },
        'arc.fs_permission_policy': { allowRead: true },
      },
    });
    if (!browseGate.ok) {
      deps.sendMessage(session, {
        type: 'file-list-error',
        payload: { requestId, error: `dagpipe_file_browse_rejected: ${browseGate.error}` },
      });
      return;
    }

    try {
      const cacheEntry = getDirectoryCache(resolvedPath);

      deps.sendMessage(session, {
        type: 'file-list-response',
        payload: {
          requestId,
          path: cacheEntry.path,
          parentPath: cacheEntry.parentPath,
          entries: projectDirectoryEntries(cacheEntry, showHidden),
        },
      });
    } catch (error) {
      deps.sendMessage(session, {
        type: 'file-list-error',
        payload: { requestId, error: error instanceof Error ? error.message : String(error) },
      });
    }
  }

  function handleFileCreateDirectoryRequest(session: TerminalSession, payload: FileCreateDirectoryRequestPayload) {
    const { requestId, path: requestedPath, name: requestedName } = payload;
    const backend = session.backend;

    if (backend === 'rex') {
      deps.sendMessage(session, {
        type: 'file-create-directory-error',
        payload: { requestId, error: 'Rex terminal source does not support file browsing in V1' },
      });
      return;
    }

    try {
      const resolvedPath = resolveFileTransferListPath(
        requestedPath,
        () => deps.readTmuxPaneCurrentPath(session.sessionName, backend),
      );
      const directoryName = requestedName.trim();
      if (!directoryName) {
        throw new Error('directory name required');
      }
      if (directoryName === '.' || directoryName === '..' || directoryName.includes('/') || directoryName.includes('\\')) {
        throw new Error('invalid directory name');
      }
      mkdirSync(join(resolvedPath, directoryName), { recursive: false });
      try {
        refreshDirectoryCache(resolvedPath);
        watchDirectoryCache(resolvedPath);
      } catch (error) {
        logFileTransferRuntimeError('refresh cached directory after mkdir failed', error, {
          path: resolvedPath,
        });
      }
      deps.sendMessage(session, {
        type: 'file-create-directory-complete',
        payload: { requestId, path: resolvedPath, name: directoryName },
      });
    } catch (error) {
      deps.sendMessage(session, {
        type: 'file-create-directory-error',
        payload: { requestId, error: error instanceof Error ? error.message : String(error) },
      });
    }
  }

  function handleFileDownloadRequest(session: TerminalSession, payload: FileDownloadRequestPayload) {
    const { requestId, remotePath, fileName } = payload;

    // Thin Phase3 admission gate: policy inputs stay always-allow until the Rust
    // graph owns real permission truth; TS remains the behavior owner on PASS.
    const downloadGate = runPhase3Download({
      execution_id: 'daemon-file-download',
      attempt_id: '1',
      inputs: {
        'arc.download_intent': { downloadId: requestId, path: remotePath },
        'arc.transfer_policy': { allowDownload: true },
      },
    });
    if (!downloadGate.ok) {
      deps.sendMessage(session, {
        type: 'file-download-error',
        payload: { requestId, error: `dagpipe_file_download_rejected: ${downloadGate.error}` },
      });
      return;
    }

    try {
      if (!existsSync(remotePath)) {
        deps.sendMessage(session, {
          type: 'file-download-error',
          payload: { requestId, error: 'File not found' },
        });
        return;
      }

      const fileBuffer = readFileSync(remotePath);
      sendFileDownloadBuffer(session, requestId, fileName, fileBuffer, payload.startChunkIndex);
    } catch (error) {
      deps.sendMessage(session, {
        type: 'file-download-error',
        payload: { requestId, error: error instanceof Error ? error.message : String(error) },
      });
    }
  }

  async function handleRemoteScreenshotRequest(session: TerminalSession, payload: RemoteScreenshotRequestPayload) {
    const requestId = typeof payload.requestId === 'string' ? payload.requestId.trim() : '';
    if (!requestId) {
      deps.sendMessage(session, {
        type: 'file-download-error',
        payload: { requestId: '', error: 'remote-screenshot-request missing requestId' },
      });
      return;
    }

    if (deps.platform !== 'darwin') {
      deps.sendMessage(session, {
        type: 'file-download-error',
        payload: { requestId, error: `Remote screenshot unsupported on platform: ${deps.platform}` },
      });
      return;
    }

    let captureRequest: ReturnType<typeof resolveRemoteScreenshotCaptureRequest>;
    try {
      captureRequest = resolveRemoteScreenshotCaptureRequest(payload);
    } catch (error) {
      deps.sendMessage(session, {
        type: 'file-download-error',
        payload: { requestId, error: error instanceof Error ? error.message : String(error) },
      });
      return;
    }

    const fileName = captureRequest.fileName;
    const tempPath = join(deps.wtermHomeDir, fileName);

    deps.sendMessage(session, {
      type: 'remote-screenshot-status',
      payload: { requestId, phase: 'capturing', fileName },
    });

    mkdirSync(deps.wtermHomeDir, { recursive: true });

    try {
      const captureResult = await deps.captureRemoteScreenshot({
        outputPath: tempPath,
        timeoutMs: REMOTE_SCREENSHOT_CAPTURE_TIMEOUT_MS,
        ...(captureRequest.windowId ? { windowId: captureRequest.windowId } : {}),
        ...(captureRequest.rect ? { rect: captureRequest.rect } : {}),
      });
      const fileBuffer = readFileSync(captureResult.outputPath);
      deps.sendMessage(session, {
        type: 'remote-screenshot-status',
        payload: {
          requestId,
          phase: 'transferring',
          fileName,
          receivedChunks: 0,
          totalChunks: Math.max(1, Math.ceil(fileBuffer.length / FILE_CHUNK_SIZE)),
          totalBytes: fileBuffer.length,
        },
      });
      sendFileDownloadBuffer(session, requestId, fileName, fileBuffer);
    } catch (error) {
      deps.sendMessage(session, {
        type: 'file-download-error',
        payload: {
          requestId,
          error: resolveRemoteScreenshotErrorMessage(error, REMOTE_SCREENSHOT_CAPTURE_TIMEOUT_MS),
        },
      });
    } finally {
      try {
        if (existsSync(tempPath)) {
          unlinkSync(tempPath);
        }
      } catch (error) {
        logFileTransferRuntimeError('remote screenshot cleanup failed', error, {
          sessionName: session.sessionName,
          path: tempPath,
        });
      }
    }
  }

  return {
    handleFileListRequest,
    handleFileCreateDirectoryRequest,
    handleFileDownloadRequest,
    handleRemoteScreenshotRequest,
    refreshDirectoryCache: refreshDirectoryCacheFromPath,
    dispose,
  };
}
