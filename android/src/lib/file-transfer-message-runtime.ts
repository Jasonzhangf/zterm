import type {
  FileDownloadChunkPayload,
  FileDownloadCompletePayload,
  FileDownloadErrorPayload,
  RemoteScreenshotStatusPayload,
  ServerMessage,
} from './types';

export interface FileTransferMessageRuntimeCallbacks {
  onRemoteScreenshotStatus?: (payload: RemoteScreenshotStatusPayload) => void;
  onRemoteScreenshotChunk?: (payload: FileDownloadChunkPayload) => void;
  onRemoteScreenshotComplete?: (payload: FileDownloadCompletePayload) => void;
  onRemoteScreenshotError?: (payload: FileDownloadErrorPayload) => void;
  onListenerError?: (phase: string, error: unknown) => void;
}

interface FileTransferDispatchSpec<K extends ServerMessage['type']> {
  readonly phase: 'status' | 'chunk' | 'complete' | 'error' | 'upload';
  readonly forward?: (
    callbacks: FileTransferMessageRuntimeCallbacks,
    msg: Extract<ServerMessage, { type: K }>,
  ) => void;
}

export const FILE_TRANSFER_DISPATCH_TABLE = Object.freeze({
  'file-list-response': { phase: 'status' },
  'file-list-error': { phase: 'status' },
  'remote-screenshot-status': {
    phase: 'status',
    forward: (callbacks, msg) =>
      callbacks.onRemoteScreenshotStatus?.(msg.payload),
  },
  'file-download-chunk': {
    phase: 'chunk',
    forward: (callbacks, msg) =>
      callbacks.onRemoteScreenshotChunk?.(msg.payload),
  },
  'file-download-complete': {
    phase: 'complete',
    forward: (callbacks, msg) =>
      callbacks.onRemoteScreenshotComplete?.(msg.payload),
  },
  'file-download-error': {
    phase: 'error',
    forward: (callbacks, msg) =>
      callbacks.onRemoteScreenshotError?.(msg.payload),
  },
  'file-upload-progress': { phase: 'upload' },
  'file-upload-complete': { phase: 'upload' },
  'file-upload-error': { phase: 'upload' },
} satisfies { [K in ServerMessage['type']]?: FileTransferDispatchSpec<K> });

export type FileTransferMessageType = keyof typeof FILE_TRANSFER_DISPATCH_TABLE;
export type FileTransferMessage = Extract<ServerMessage, { type: FileTransferMessageType }>;
export const FILE_TRANSFER_MESSAGE_TYPES = Object.freeze(
  Object.keys(FILE_TRANSFER_DISPATCH_TABLE) as FileTransferMessageType[],
);

export function isFileTransferMessage(msg: ServerMessage): msg is FileTransferMessage {
  return typeof msg.type === 'string' && Object.hasOwn(FILE_TRANSFER_DISPATCH_TABLE, msg.type);
}

export function createFileTransferMessageRuntime(input: FileTransferMessageRuntimeCallbacks) {
  const listeners = new Set<(msg: FileTransferMessage) => void>();

  const notify = (msg: FileTransferMessage, phase: string) => {
    for (const listener of listeners) {
      try {
        listener(msg);
      } catch (error) {
        input.onListenerError?.(phase, error);
      }
    }
  };

  return {
    subscribe(handler: (msg: FileTransferMessage) => void) {
      listeners.add(handler);
      return () => {
        listeners.delete(handler);
      };
    },

    dispatch(msg: ServerMessage): boolean {
      if (!isFileTransferMessage(msg)) {
        return false;
      }
      const spec = FILE_TRANSFER_DISPATCH_TABLE[msg.type] as FileTransferDispatchSpec<FileTransferMessageType>;
      spec.forward?.(input, msg);
      notify(msg, spec.phase);
      return true;
    },
  };
}

export type FileTransferMessageRuntime = ReturnType<typeof createFileTransferMessageRuntime>;
