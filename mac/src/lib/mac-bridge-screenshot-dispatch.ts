// Runtime handlers for remote-screenshot/file-download bridge messages; transport dispatch table lives in bridge-transport-table.ts.
import type { BridgeServerMessage } from '@zterm/shared';
import type { MacBridgeServerMessageDispatchContext } from './bridge-transport-table';

type RemoteScreenshotStatusMessage = Extract<BridgeServerMessage, { type: 'remote-screenshot-status' }>;
type FileDownloadChunkMessage = Extract<BridgeServerMessage, { type: 'file-download-chunk' }>;
type FileDownloadCompleteMessage = Extract<BridgeServerMessage, { type: 'file-download-complete' }>;
type FileDownloadErrorMessage = Extract<BridgeServerMessage, { type: 'file-download-error' }>;

export function handleRemoteScreenshotStatus(
  message: RemoteScreenshotStatusMessage,
  ctx: MacBridgeServerMessageDispatchContext,
): void {
  const payload = message.payload;
  const pending = ctx.pendingRemoteScreenshots.get(payload.requestId);
  if (!pending) return;
  pending.phase = payload.phase;
  pending.fileName = payload.fileName || pending.fileName;
  pending.totalBytes = Math.max(0, Math.floor(payload.totalBytes || pending.totalBytes || 0));
  ctx.armRemoteScreenshotTimeout(payload.requestId);
  pending.onStatus({
    phase: payload.phase,
    fileName: payload.fileName || pending.fileName || undefined,
    totalBytes: pending.totalBytes,
    errorMessage: payload.errorMessage,
  });
  if (payload.phase !== 'failed') return;
  ctx.pendingRemoteScreenshots.delete(payload.requestId);
  ctx.clearRemoteScreenshotTimeout(pending);
  pending.onError(new Error(payload.errorMessage || 'Remote screenshot failed'));
}

export function handleFileDownloadChunk(
  message: FileDownloadChunkMessage,
  ctx: MacBridgeServerMessageDispatchContext,
): void {
  const payload = message.payload;
  const pending = ctx.pendingRemoteScreenshots.get(payload.requestId);
  if (!pending) return;
  pending.phase = 'transferring';
  pending.fileName = payload.fileName || pending.fileName;
  pending.chunks.set(payload.chunkIndex, payload.dataBase64);
  ctx.armRemoteScreenshotTimeout(payload.requestId);
  pending.onChunk({
    requestId: payload.requestId,
    fileName: payload.fileName || pending.fileName || undefined,
    chunkIndex: payload.chunkIndex,
    dataBase64: payload.dataBase64,
    totalChunks: payload.totalChunks,
  });
}

export function handleFileDownloadComplete(
  message: FileDownloadCompleteMessage,
  ctx: MacBridgeServerMessageDispatchContext,
): void {
  const payload = message.payload;
  const pending = ctx.pendingRemoteScreenshots.get(payload.requestId);
  if (!pending) return;
  ctx.pendingRemoteScreenshots.delete(payload.requestId);
  ctx.clearRemoteScreenshotTimeout(pending);
  const ordered: string[] = [];
  const keys = Array.from(pending.chunks.keys()).sort((a, b) => a - b);
  for (const key of keys) {
    const chunk = pending.chunks.get(key);
    if (chunk) ordered.push(chunk);
  }
  pending.onComplete({
    requestId: payload.requestId,
    fileName: payload.fileName || pending.fileName || 'remote-screenshot-' + String(Date.now()) + '.png',
    totalBytes: Math.max(0, Math.floor(payload.totalBytes || pending.totalBytes || 0)),
    dataBase64Parts: ordered,
  });
}

export function handleFileDownloadError(
  message: FileDownloadErrorMessage,
  ctx: MacBridgeServerMessageDispatchContext,
): void {
  const payload = message.payload;
  const pending = ctx.pendingRemoteScreenshots.get(payload.requestId);
  if (!pending) return;
  ctx.pendingRemoteScreenshots.delete(payload.requestId);
  ctx.clearRemoteScreenshotTimeout(pending);
  pending.onError(new Error(payload.error || 'File download failed'));
}
