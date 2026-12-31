import type { RemoteWindowStreamTargetManifest } from './remote-window-protocol';

// ─── Remote screenshot / file transfer types ───

export interface FileEntry {
  name: string;
  type: 'file' | 'directory';
  size: number;
  modified: number;
}

export type TransferDirection = 'upload' | 'download';

export interface TransferProgress {
  id: string;
  fileName: string;
  direction: TransferDirection;
  totalBytes: number;
  transferredBytes: number;
  status: 'pending' | 'transferring' | 'done' | 'error';
  error?: string;
}

export interface RuntimeDebugLogEntry {
  seq: number;
  ts: string;
  scope: string;
  payload?: string;
}

export interface DebugObservabilityLogRequest {
  entries: RuntimeDebugLogEntry[];
}

export interface DebugObservabilitySnapshotRequest {
  snapshot: unknown;
}

export type DebugObservabilityClientRequest =
  | { kind: 'logs'; payload: DebugObservabilityLogRequest }
  | { kind: 'snapshot'; payload: DebugObservabilitySnapshotRequest };

export interface FileCreateDirectoryRequestPayload {
  requestId: string;
  path: string;
  name: string;
}

export interface FileListRequestPayload {
  requestId: string;
  path: string;
  showHidden?: boolean;
}

export interface FileListResponsePayload {
  requestId: string;
  path: string;
  parentPath: string | null;
  entries: FileEntry[];
}

export interface FileListErrorPayload {
  requestId: string;
  error: string;
}

export interface FileDownloadRequestPayload {
  requestId: string;
  remotePath: string;
  fileName: string;
  totalBytes?: number;
  startChunkIndex?: number;
  /** SHA-256 in lowercase hex of the retained bytes before startChunkIndex. */
  prefixSha256?: string;
}

export interface FileUploadStartPayload {
  requestId: string;
  targetDir: string;
  fileName: string;
  fileSize: number;
  chunkCount: number;
  resume?: boolean;
  avoidOverwrite?: boolean;
  revealInFileManager?: boolean;
  pasteImage?: PasteImageUploadMetadata;
}

/**
 * Wire chunk size for file-upload/download base64 JSON frames.
 * Must stay well under RTC data-channel maxMessageSize after base64 + mux envelope.
 * Native local reads may use the same size for simplicity.
 */
export const FILE_TRANSFER_WIRE_CHUNK_BYTES = 16 * 1024;

/** Soft upper bound for a single base64 file-transfer frame after mux wrapping. */
export const FILE_TRANSFER_WIRE_FRAME_MAX_CHARS = 48 * 1024;

export interface FileUploadChunkPayload {
  requestId: string;
  chunkIndex: number;
  dataBase64: string;
}

export interface FileUploadEndPayload {
  requestId: string;
}

export interface FileUploadProgressPayload {
  requestId: string;
  chunkIndex: number;
  totalChunks: number;
}

export interface FileUploadCompletePayload {
  requestId: string;
  filePath: string;
  path?: string;
  fileName?: string;
  bytes: number;
}

export interface FileUploadErrorPayload {
  requestId: string;
  error: string;
}

export interface RemoteScreenshotRequestPayload {
  requestId: string;
  target?: {
    kind: 'remote-window';
    target: RemoteWindowStreamTargetManifest;
  };
}

export interface RemoteScreenshotStatusPayload {
  requestId: string;
  phase: 'capturing' | 'transferring' | 'failed';
  fileName?: string;
  receivedChunks?: number;
  totalChunks?: number;
  totalBytes?: number;
  errorMessage?: string;
}

export interface FileDownloadChunkPayload {
  requestId: string;
  chunkIndex: number;
  totalChunks: number;
  fileName: string;
  dataBase64: string;
  /** Echoed by the daemon after verifying the requested prefix. */
  prefixSha256?: string;
}

export interface FileDownloadCompletePayload {
  requestId: string;
  fileName: string;
  totalBytes: number;
  prefixSha256?: string;
}

export interface FileDownloadErrorPayload {
  requestId: string;
  error: string;
}

export interface RemoteScreenshotCapture {
  fileName: string;
  mimeType: 'image/png';
  dataBase64: string;
  dataBytes?: Uint8Array;
  totalBytes: number;
}


export interface PasteImageStartPayload {
  name: string;
  mimeType: string;
  byteLength: number;
  clipboardOnly?: boolean;
  pasteSequence?: string;
  pasteTarget?: {
    kind: 'remote-window';
    streamId: string;
    targetId: string;
    pasteShortcut?: 'cmd+v' | 'ctrl+v';
  };
}

export interface PasteImagePayload {
  name: string;
  mimeType: string;
  dataBase64: string;
  clipboardOnly?: boolean;
  pasteSequence?: string;
  pasteTarget?: {
    kind: 'remote-window';
    streamId: string;
    targetId: string;
    pasteShortcut?: 'cmd+v' | 'ctrl+v';
  };
}

export interface FileOpenRequestPayload {
  requestId: string;
  path: string;
}

export interface FileOpenResponsePayload {
  requestId: string;
  ok: boolean;
  mode?: 'opened' | 'revealed';
  path?: string;
  error?: string;
}

export interface FileHubPushRemoteRequestPayload {
  requestId: string;
  path: string;
  targets?: string[];
  device?: string;
  sourceDevice?: string;
  message?: string;
}

export interface FileHubPushRemoteResponsePayload {
  requestId: string;
  ok: boolean;
  item?: unknown;
  error?: string;
}

export interface FileHubDeleteRequestPayload {
  requestId: string;
  itemId: string;
  device?: string;
  rootDir?: string;
  shareDirName?: string;
}

export interface FileHubDeleteResponsePayload {
  requestId: string;
  ok: boolean;
  removedId?: string;
  fileName?: string;
  error?: string;
}

export interface AttachFileStartPayload {
  name: string;
  mimeType: string;
  byteLength: number;
  avoidOverwrite?: boolean;
  pasteTarget?:
    | {
        kind: 'remote-window';
        streamId: string;
        targetId: string;
      }
    | {
        kind: 'downloads-reveal';
      };
}

export interface PasteImageUploadMetadata {
  name: string;
  mimeType: string;
  clipboardOnly?: boolean;
  pasteSequence?: string;
  pasteTarget?: {
    kind: 'remote-window';
    streamId: string;
    targetId: string;
  };
}

export interface PasteImageFromUploadPayload {
  requestId: string;
}

export interface AttachmentAssetRequestPayload {
  attachmentId: string;
  deviceId: string;
  asset: 'preview' | 'original';
}

export interface AttachmentReceiptPayload {
  attachmentId: string;
  deviceId: string;
  asset: 'preview' | 'original';
  sha256: string;
}

export interface AttachmentAssetDataPayload {
  attachmentId: string;
  deviceId: string;
  asset: 'preview' | 'original';
  dataBase64: string;
  sha256: string;
  mimeType: string;
}

export interface PendingAttachmentsPayload {
  schemaVersion: 1;
  pending: Array<{
    attachmentId: string;
    kind: 'image';
    senderName: string;
    /** Optional tmux session name the sender was working in. */
    sourceSession?: string;
    fileName: string;
    mimeType: string;
    previewSize: number;
    originalSize: number;
    message?: string;
    createdAt: string;
    expiresAt: string;
  }>;
}

export interface AttachmentHistoryPayload {
  schemaVersion: 1;
  items: Array<{
    attachmentId: string;
    kind: 'image';
    senderName: string;
    /** Optional tmux session name the sender was working in. */
    sourceSession?: string;
    fileName: string;
    mimeType: string;
    previewSize: number;
    originalSize: number;
    message?: string;
    createdAt: string;
    expiresAt: string;
    previewStatus: 'pending' | 'acknowledged';
    originalStatus: 'pending' | 'acknowledged';
  }>;
}
