import type {
  FileDownloadChunkPayload,
  FileDownloadCompletePayload,
  FileDownloadErrorPayload,
  RemoteScreenshotStatusPayload,
  ServerMessage,
} from './types';

export const FILE_TRANSFER_MESSAGE_TYPES = Object.freeze([
  'file-list-response',
  'file-list-error',
  'remote-screenshot-status',
  'file-download-chunk',
  'file-download-complete',
  'file-download-error',
  'file-upload-progress',
  'file-upload-complete',
  'file-upload-error',
  'file-open-response',
  'file-hub-push-remote-response',
  'file-hub-delete-response',
] as const);

export type FileTransferMessageType = (typeof FILE_TRANSFER_MESSAGE_TYPES)[number];

export type FileTransferMessage = Extract<ServerMessage, { type: FileTransferMessageType }>;

const FILE_TRANSFER_MESSAGE_TYPE_SET: ReadonlySet<string> = new Set(FILE_TRANSFER_MESSAGE_TYPES);

export function isFileTransferMessage(msg: ServerMessage): msg is FileTransferMessage {
  return FILE_TRANSFER_MESSAGE_TYPE_SET.has(msg.type);
}

export interface FileTransferMessageRuntimeCallbacks {
  onRemoteScreenshotStatus?: (payload: RemoteScreenshotStatusPayload) => void;
  onRemoteScreenshotChunk?: (payload: FileDownloadChunkPayload) => void;
  onRemoteScreenshotComplete?: (payload: FileDownloadCompletePayload) => void;
  onRemoteScreenshotError?: (payload: FileDownloadErrorPayload) => void;
  onListenerError?: (phase: string, error: unknown) => void;
}

interface FileTransferDispatchSpec<K extends FileTransferMessageType> {
  readonly phase: 'status' | 'chunk' | 'complete' | 'error' | 'upload';
  readonly forward?: (
    callbacks: FileTransferMessageRuntimeCallbacks,
    msg: Extract<FileTransferMessage, { type: K }>,
  ) => void;
}

export const FILE_TRANSFER_DISPATCH_TABLE: {
  readonly [K in FileTransferMessageType]: FileTransferDispatchSpec<K>;
} = Object.freeze({
  'remote-screenshot-status': {
    phase: 'status',
    forward: (callbacks, msg) =>
      callbacks.onRemoteScreenshotStatus?.(msg.payload as RemoteScreenshotStatusPayload),
  },
  'file-download-chunk': {
    phase: 'chunk',
    forward: (callbacks, msg) =>
      callbacks.onRemoteScreenshotChunk?.(msg.payload as FileDownloadChunkPayload),
  },
  'file-download-complete': {
    phase: 'complete',
    forward: (callbacks, msg) =>
      callbacks.onRemoteScreenshotComplete?.(msg.payload as FileDownloadCompletePayload),
  },
  'file-download-error': {
    phase: 'error',
    forward: (callbacks, msg) =>
      callbacks.onRemoteScreenshotError?.(msg.payload as FileDownloadErrorPayload),
  },
  'file-list-response': { phase: 'status' },
  'file-list-error': { phase: 'status' },
  'file-upload-progress': { phase: 'upload' },
  'file-upload-complete': { phase: 'upload' },
  'file-upload-error': { phase: 'upload' },
  'file-open-response': { phase: 'status' },
  'file-hub-push-remote-response': { phase: 'status' },
  'file-hub-delete-response': { phase: 'status' },
});

export function createFileTransferMessageRuntime(input: FileTransferMessageRuntimeCallbacks) {
  const listeners = new Set<(msg: FileTransferMessage) => void>();

  const notify = (msg: FileTransferMessage, phase: string) => {
    for (const listener of listeners) try {
        listener(msg);
      } catch (error) {
        input.onListenerError?.(phase, error);
      }
  };

  return {
    subscribe(handler: (msg: FileTransferMessage) => void) {
      listeners.add(handler);
      return () => {
        listeners.delete(handler);
      };
    },

    dispatch(msg: FileTransferMessage): boolean {
const spec = FILE_TRANSFER_DISPATCH_TABLE[msg.type] as
        | FileTransferDispatchSpec<FileTransferMessageType>
        | undefined;
if ((!spec)) return false;
spec.forward?.(input, msg as never);
notify(msg, spec.phase);
return true;
},
  };
}

export type FileTransferMessageRuntime = ReturnType<typeof createFileTransferMessageRuntime>;
