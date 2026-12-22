// @policy-table
import { decideWorkspaceOrdered } from '@zterm/shared/workspace/workspace-policy-wasm';
import {
  DIRECT_HTTP_TRANSFER_ELIGIBILITY_TABLE,
  DIRECT_HTTP_TRANSFER_RESPONSE_TABLE,
  IMAGE_PASTE_MUX_SESSION_TABLE,
  PASTE_TRANSPORT_RECOVERY_TABLE,
  SESSION_HTTP_TRANSFER_ELIGIBILITY_CHIPS,
  SESSION_HTTP_TRANSFER_RESPONSE_CHIPS,
  SESSION_IMAGE_PASTE_LANE_CHIPS,
  SESSION_PASTE_TRANSPORT_RECOVERY_CHIPS,
  SESSION_TARGET_PASTE_RECEIPT_CHIPS,
  TARGET_IMAGE_PASTE_RECEIPT_TABLE,
} from './session-transfer-chips';
import type {
  AttachFileStartPayload,
  ClientMessage,
  PasteImageStartPayload,
  RemoteScreenshotCapture,
  RemoteScreenshotRequestPayload,
  RemoteScreenshotStatusPayload,
  Session,
} from '../lib/types';
import {
  FILE_TRANSFER_WIRE_CHUNK_BYTES,
  buildTerminalMuxTargetMessage,
  type TerminalMuxTargetClientMessage,
  type TerminalMuxTargetServerMessage,
} from '@zterm/shared/protocol';
import { sendBoundedFileUploadChunks } from '../lib/file-transfer-throughput-runtime';
import type { BridgeTransportSocket } from '../lib/traversal/types';
import type { ClientDaemonConnection } from '../lib/client-daemon-connection';
import {
  sendInputThroughSessionTransport,
} from './session-context-input-runtime';
import type { FileTransferMessage } from '../lib/file-transfer-message-runtime';
import {
  isDagpipeNativeCapable,
  runDagpipePhase3Attachment,
  runDagpipePhase3Screenshot,
  runDagpipePhase3Upload,
} from '../lib/dagpipe-native-client';

interface MutableRefObject<T> {
  current: T;
}

interface RuntimeDebugFn {
  (event: string, payload?: Record<string, unknown>): void;
}

const TRANSFER_BINARY_CHUNK_BYTES = 16 * 1024;

function createImageUploadAckRuntime(
  subscribe?: (handler: (message: FileTransferMessage) => void) => () => void,
  requestId?: string,
) {
return (!subscribe) ? (() => {
    throw new Error('image upload progress subscription is required');
  })() : (() => {
let acknowledgedChunks = 0;
let complete = false;
let error: string | null = null;
const waiters = new Set<{
    minimumChunks: number;
    resolve: () => void;
    reject: (error: Error) => void;
    timer: ReturnType<typeof setTimeout>;
  }>();
function settleWaiter(
    waiter: { minimumChunks: number; resolve: () => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> },
    failure?: Error,
  ) {
return (!waiters.delete(waiter)) ? (() => { return; })() : (() => {
clearTimeout(waiter.timer);
((failure) ? (() => { waiter.reject(failure); })() : (() => { waiter.resolve(); })());
})();
}
const unsubscribe = subscribe((message) => {
return (!('requestId' in message.payload) || message.payload.requestId !== requestId) ? (() => {
      return;
    })() : (message.type === 'file-upload-progress') ? (() => {
      acknowledgedChunks = Math.max(acknowledgedChunks, message.payload.chunkIndex);
      for (const waiter of Array.from(waiters)) {
        ((acknowledgedChunks >= waiter.minimumChunks) ? (() => { settleWaiter(waiter); })() : undefined);
      }
      return;
    })() : (message.type === 'file-upload-complete') ? (() => {
      complete = true;
      for (const waiter of Array.from(waiters)) settleWaiter(waiter);
      return;
    })() : (() => {
((message.type === 'file-upload-error') ? (() => {
      error = message.payload.error;
      const failure = new Error(message.payload.error);
      for (const waiter of Array.from(waiters)) settleWaiter(waiter, failure);
    })() : undefined);
})();
});
return {
    waitForProgress(minimumChunks: number, timeoutMs: number) {
return (error) ? (() => { return Promise.reject(new Error(error || 'image upload failed')); })() : (complete || acknowledgedChunks >= minimumChunks) ? (() => { return Promise.resolve(); })() : (() => {
return new Promise<void>((resolve, reject) => {
        const waiter = {
          minimumChunks,
          resolve,
          reject,
          timer: setTimeout(() => {
            waiters.delete(waiter);
            reject(new Error(`image upload ACK timeout at chunk ${minimumChunks}`));
          }, timeoutMs),
        };
        waiters.add(waiter);
      });
})();
},
    getAcknowledgedChunks: () => (error ? null : acknowledgedChunks),
    getError: () => error,
    isComplete: () => complete,
    waitForComplete(timeoutMs: number) {
      return this.waitForProgress(Number.POSITIVE_INFINITY, timeoutMs);
    },
    dispose() {
      unsubscribe();
      for (const waiter of Array.from(waiters)) settleWaiter(waiter, new Error('image upload disposed'));
    },
  };
})();
}

function encodeBytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const step = 0x4000;
  for (let i = 0; i < bytes.length; i += step) {
    binary += String.fromCharCode(...bytes.subarray(i, Math.min(i + step, bytes.length)));
  }
  return btoa(binary);
}

function readFileChunkBase64(file: Blob, offset: number, length: number) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error || new Error('image chunk read failed'));
    reader.onload = () => {
const result = String(reader.result || '');
const commaIndex = result.indexOf(',');
return (commaIndex < 0) ? (() => {
        reject(new Error('image chunk encoder returned an invalid data URL'));
        return;
      })() : (() => {
resolve(result.slice(commaIndex + 1));
})();
};
    reader.readAsDataURL(file.slice(offset, offset + length));
  });
}

export interface ImagePasteWaiterRuntime {
  wait: (sessionId: string, timeoutMs?: number) => Promise<void>;
  resolve: (sessionId: string) => boolean;
  reject: (sessionId: string, message: string) => boolean;
  dispose: () => void;
  beginTarget: (ws: BridgeTransportSocket, requestId: string, timeoutMs: number) => TargetImagePaste;
  handleTargetReceipt: (ws: BridgeTransportSocket, message: TerminalMuxTargetServerMessage) => boolean;
}

interface TargetImagePaste {
  result: Promise<void>;
  assertActive: () => void;
  markPasteSent: () => void;
  dispose: () => void;
}

interface PendingImagePaste {
  resolve: () => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

export function createImagePasteWaiterRuntime(): ImagePasteWaiterRuntime {
  const pendingBySession = new Map<string, PendingImagePaste>();
  const epochBySession = new Map<string, number>();
  const targetPending = new Map<BridgeTransportSocket, {
    requestId: string;
    pasteSent: boolean;
    settle: (error?: Error) => void;
  }>();
  // An uncorrelated late daemon error cannot safely be assigned after a timeout.
  const uncertainTargets = new WeakSet<BridgeTransportSocket>();

  function rejectPending(sessionId: string, message: string) {
const pending = pendingBySession.get(sessionId);
return (!pending) ? (() => {
      return false;
    })() : (() => {
clearTimeout(pending.timer);
pending.reject(new Error(message));
pendingBySession.delete(sessionId);
return true;
})();
}

  return {
    beginTarget(ws, requestId, timeoutMs) {
return (uncertainTargets.has(ws)) ? (() => { throw new Error('Previous image paste outcome is unknown; a new target connection is required'); })() : (targetPending.has(ws)) ? (() => { throw new Error('An image paste is already in progress on this target'); })() : (() => {
let failure: Error | undefined;
let settled = false;
let timer: ReturnType<typeof setTimeout> | null = null;
let resolve!: () => void;
let reject!: (error: Error) => void;
const result = new Promise<void>((yes, no) => { resolve = yes; reject = no; });
result.catch(() => {});
const pending = {
        requestId,
        pasteSent: false,
        settle(error?: Error) {
return (settled) ? (() => { return; })() : (() => {
settled = true;
failure = error;
((timer) ? (() => {
            clearTimeout(timer);
            timer = null;
          })() : undefined);
((error) ? (() => { reject(error); })() : (() => { resolve(); })());
})();
},
      };
targetPending.set(ws, pending);
return {
        result,
        assertActive() {
return (failure) ? (() => { throw failure; })() : (ws.readyState !== WebSocket.OPEN) ? (() => { throw new Error('Image paste target connection closed'); })() : (() => {
})();
},
        markPasteSent() {
return (settled || pending.pasteSent) ? (() => { return; })() : (() => {
pending.pasteSent = true;
timer = setTimeout(() => {
            uncertainTargets.add(ws);
            pending.settle(new Error(`image paste result timeout after ${timeoutMs}ms`));
          }, timeoutMs);
})();
},
        dispose() {
          ((!settled && pending.pasteSent) ? (() => { uncertainTargets.add(ws); })() : undefined);
          pending.settle(new Error('image paste disposed'));
          targetPending.delete(ws);
        },
      };
})();
},
    handleTargetReceipt(ws, message) {
      const pending = targetPending.get(ws);
      const payload =
        message.type === 'image-pasted'
          ? (message.payload as { requestId?: string })
          : message.type === 'error'
            ? (message.payload as { code?: string; message?: string; requestId?: string })
            : undefined;
      const receiptPlan = SESSION_TARGET_PASTE_RECEIPT_CHIPS.run(
        TARGET_IMAGE_PASTE_RECEIPT_TABLE,
        {
          pasteSent: Boolean(pending?.pasteSent),
          expectedRequestId: pending?.requestId || '',
          frameType: message.type,
          payloadRequestId: payload?.requestId,
          errorCode: payload && 'code' in payload && typeof payload.code === 'string' ? payload.code : undefined,
          errorMessage: payload && 'message' in payload && typeof payload.message === 'string' ? payload.message : undefined,
        },
      );
      ((receiptPlan.action === 'settle-paste-succeeded' && pending) ? (() => {
        pending.settle();
      })() : (() => { ((receiptPlan.action === 'settle-paste-failed' && pending) ? (() => {
        pending.settle(new Error(receiptPlan.resolvedErrorMessage));
      })() : undefined); })());
      return receiptPlan.handled;
    },
    wait(sessionId, timeoutMs = 30_000) {
      const epoch = (epochBySession.get(sessionId) || 0) + 1;
      epochBySession.set(sessionId, epoch);
      rejectPending(sessionId, 'superseded by a newer image paste');

      const pendingPromise = new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => {
const pending = pendingBySession.get(sessionId);
return (pending?.timer !== timer) ? (() => {
            return;
          })() : (() => {
pendingBySession.delete(sessionId);
reject(new Error(`image paste result timeout after ${timeoutMs}ms`));
})();
}, timeoutMs);
        pendingBySession.set(sessionId, {
          resolve: () => {
const pending = pendingBySession.get(sessionId);
return (pending?.timer !== timer) ? (() => {
              return;
            })() : (() => {
clearTimeout(timer);
pendingBySession.delete(sessionId);
resolve();
})();
},
          reject: (error) => {
const pending = pendingBySession.get(sessionId);
return (pending?.timer !== timer) ? (() => {
              return;
            })() : (() => {
clearTimeout(timer);
pendingBySession.delete(sessionId);
reject(error);
})();
},
          timer,
        });
      });
      // The rejection still reaches awaiting callers; this branch only prevents
      // an abandoned in-flight paste from surfacing as an unhandled rejection
      // when the provider unmounts before the caller observes it.
      pendingPromise.catch(() => {});
      return pendingPromise;
    },
    resolve(sessionId) {
const pending = pendingBySession.get(sessionId);
return (!pending) ? (() => {
        return false;
      })() : (() => {
clearTimeout(pending.timer);
pending.resolve();
pendingBySession.delete(sessionId);
return true;
})();
},
    reject: rejectPending,
    dispose() {
      for (const [ws, pending] of targetPending) {
        uncertainTargets.add(ws);
        pending.settle(new Error('image paste runtime disposed'));
      }
      targetPending.clear();
      for (const sessionId of Array.from(pendingBySession.keys())) {
        rejectPending(sessionId, 'image paste runtime disposed');
      }
      pendingBySession.clear();
      epochBySession.clear();
    },
  };
}

function sendBinaryTransferPayload(
  sessionId: string,
  ws: BridgeTransportSocket,
  fileBuffer: ArrayBuffer,
  sendSocketPayload: (sessionId: string, ws: BridgeTransportSocket, data: string | ArrayBuffer) => void,
) {
  for (let offset = 0; offset < fileBuffer.byteLength; offset += TRANSFER_BINARY_CHUNK_BYTES) {
    sendSocketPayload(
      sessionId,
      ws,
      fileBuffer.slice(offset, Math.min(offset + TRANSFER_BINARY_CHUNK_BYTES, fileBuffer.byteLength)),
    );
  }
}

interface RemoteScreenshotRuntimeLike {
  request: (
    sessionId: string,
    options: {
      ws: BridgeTransportSocket;
      onProgress?: (progress: RemoteScreenshotStatusPayload) => void;
      request?: Omit<RemoteScreenshotRequestPayload, 'requestId'>;
      sendSocketPayload: (sessionId: string, ws: BridgeTransportSocket, data: string | ArrayBuffer) => void;
    },
  ) => Promise<RemoteScreenshotCapture>;
}

export function sendInputRuntime(options: {
  sessionId: string;
  data: string;
  refs: {
    stateRef: MutableRefObject<{ sessions: Session[]; activeSessionId: string | null }>;
  };
  runtimeDebug: RuntimeDebugFn;
  daemonConnection: ClientDaemonConnection;
  isReconnectInFlight: (sessionId: string) => boolean;
  sendSocketPayload: (sessionId: string, ws: BridgeTransportSocket, data: string | ArrayBuffer) => void;
  markPendingInputTailRefresh: (sessionId: string, localRevision: number) => boolean;
  readSessionBufferSnapshot: (sessionId: string) => { revision: number };
  requestSessionBufferHead: (sessionId: string, ws?: BridgeTransportSocket | null, options?: { force?: boolean }) => boolean;
  hasPendingSessionTransportOpen: (sessionId: string) => boolean;
  isPendingSessionTransportOpenStale: (sessionId: string) => boolean;
  scheduleReconnect?: (
    sessionId: string,
    message: string,
    retryable?: boolean,
    options?: { immediate?: boolean; resetAttempt?: boolean; force?: boolean },
  ) => void;
}) {
  const sessionsSnapshotRef = {
    get current() {
      return options.refs.stateRef.current.sessions;
    },
  };
  return sendInputThroughSessionTransport({
    sessionId: options.sessionId,
    data: options.data,
    refs: {
      sessionsRef: sessionsSnapshotRef,
      stateRef: {
        current: { activeSessionId: options.refs.stateRef.current.activeSessionId },
      },
    },
    runtimeDebug: options.runtimeDebug,
    daemonConnection: options.daemonConnection,
    isReconnectInFlight: options.isReconnectInFlight,
    sendSocketPayload: options.sendSocketPayload,
    markPendingInputTailRefresh: options.markPendingInputTailRefresh,
    readSessionBufferSnapshot: options.readSessionBufferSnapshot,
    requestSessionBufferHead: options.requestSessionBufferHead,
    hasPendingSessionTransportOpen: options.hasPendingSessionTransportOpen,
    isPendingSessionTransportOpenStale: options.isPendingSessionTransportOpenStale,
    scheduleReconnect: options.scheduleReconnect,
  });
}

export async function ensureSessionReadyForPasteRuntime(options: {
  sessionId: string;
  timeoutMs: number;
  sessions: Session[];
  daemonConnection: ClientDaemonConnection;
  requestReconnect?: (sessionId: string, reason: string) => void;
  requestReopen?: (sessionId: string, reason: string) => void;
}) {
const sessionId = options.sessionId;
const readSocket = () => {
    try {
      const ws = options.daemonConnection.readOpenSessionSocket(sessionId, 'image paste');
      return ws.readyState === WebSocket.OPEN ? ws : null;
    } catch {
      return null;
    }
  };
const initial = readSocket();
return (initial) ? (() => { return initial; })() : (async () => {
const session = options.sessions.find((item) => item.id === sessionId);
return (!session) ? (() => {
    const missingPlan = SESSION_PASTE_TRANSPORT_RECOVERY_CHIPS.run(
      PASTE_TRANSPORT_RECOVERY_TABLE,
      {
        sessionExists: false,
        physicalSocketOpen: false,
        hasRequestReopen: Boolean(options.requestReopen),
        hasRequestReconnect: Boolean(options.requestReconnect),
      },
    );
    throw new Error(missingPlan.reasonMessage || 'Active session no longer exists');
  })() : (async () => {
const startedAt = Date.now();
const initialResource = options.daemonConnection.readSessionResource(sessionId) || null;
for (let __policyOnce2 = (initialResource?.terminalSocket?.readyState === WebSocket.CONNECTING) ? 1 : 0; __policyOnce2-- > 0;) {
    const resumeGraceDeadline = startedAt + Math.min(1200, options.timeoutMs);
    while (Date.now() < resumeGraceDeadline) {
      await new Promise((resolve) => window.setTimeout(resolve, 100));
      const resumed = readSocket();
      for (let __policyOnce8 = (resumed) ? 1 : 0; __policyOnce8-- > 0;) { return resumed!; }
    }
  }
const resource = options.daemonConnection.readSessionResource(sessionId) || null;
const recoveryPlan = SESSION_PASTE_TRANSPORT_RECOVERY_CHIPS.run(
    PASTE_TRANSPORT_RECOVERY_TABLE,
    {
      sessionExists: true,
      physicalSocketOpen: resource?.terminalSocket?.readyState === WebSocket.OPEN,
      hasRequestReopen: Boolean(options.requestReopen),
      hasRequestReconnect: Boolean(options.requestReconnect),
    },
  );
((recoveryPlan.action === 'request-channel-reopen-and-poll') ? (() => {
    options.requestReopen?.(sessionId, recoveryPlan.reasonMessage || 'transfer terminal channel unavailable');
  })() : (() => { ((recoveryPlan.action === 'request-transport-reconnect-and-poll') ? (() => {
    options.requestReconnect?.(sessionId, recoveryPlan.reasonMessage || 'transfer transport unavailable');
  })() : undefined); })());
while (Date.now() - startedAt < options.timeoutMs) {
    await new Promise((resolve) => window.setTimeout(resolve, 120));
    const socket = readSocket();
    for (let __policyOnce10 = (socket) ? 1 : 0; __policyOnce10-- > 0;) { return socket!; }
  }
throw new Error('Transfer transport did not recover before timeout');
})();
})();
}

const HTTP_RESUMABLE_CHUNK_BYTES = 512 * 1024;
const HTTP_RESUMABLE_MAX_RETRIES = 6;
const HTTP_STATUS_QUERY_TIMEOUT_MS = 3_000;

// @table:decisions object=FileTransferSession module=android-session-transfer
const HTTP_TRANSFER_TIMEOUT_POLICY = [
  {
    state: 'final-chunk',
    isFinal: true,
    timeoutMs: 25_000,
  },
  {
    state: 'initial-chunk',
    isInitialAttempt: true,
    timeoutMs: 10_000,
  },
  {
    state: 'resume-chunk',
    timeoutMs: 20_000,
  },
] as const;

function resolveHttpTransferTimeoutMs(facts: { isInitialAttempt: boolean; isFinal: boolean }): number {
  return decideWorkspaceOrdered(HTTP_TRANSFER_TIMEOUT_POLICY, facts).timeoutMs;
}

function isDirectTcpTransferPath(resolvedPath: Session['resolvedPath'] | undefined): boolean {
return (!resolvedPath) ? (() => { return true; })() : (() => {
return resolvedPath === 'lan' || resolvedPath === 'ipv4' || resolvedPath === 'ipv6' || resolvedPath === 'tailscale';
})();
}

function resolveDirectHttpTransferOrigin(session: Session | null | undefined): string | null {
return (!session || typeof fetch !== 'function' || !isDirectTcpTransferPath(session.resolvedPath)) ? (() => {
    return null;
  })() : (() => {
const endpoint = session.resolvedEndpoint?.trim();
return (endpoint && /^(\[[^\]]+\]|[^:\s]+):\d{1,5}$/.test(endpoint)) ? (() => {
    return `http://${endpoint}`;
  })() : (!session.bridgeHost || !Number.isFinite(session.bridgePort) || session.bridgePort <= 0) ? (() => {
    return null;
  })() : (() => {
const host = session.bridgeHost.includes(':') && !session.bridgeHost.startsWith('[')
    ? `[${session.bridgeHost}]`
    : session.bridgeHost;
return `http://${host}:${session.bridgePort}`;
})();
})();
}

async function fetchWithTimeout(url: string, init: RequestInit, timeoutMs: number): Promise<Response> {
return (typeof AbortController !== 'function') ? (() => {
    return fetch(url, init);
  })() : (async () => {
const controller = new AbortController();
const timer = setTimeout(() => controller.abort(), timeoutMs);
try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
})();
}

async function queryHttpUploadReceivedBytes(
  baseOrigin: string,
  uploadId: string,
  authToken?: string,
): Promise<number | null> {
  try {
    const statusUrl = new URL('/api/v1/remote-transfer/status', baseOrigin);
    statusUrl.searchParams.set('uploadId', uploadId);
    ((authToken) ? (() => {
      statusUrl.searchParams.set('token', authToken);
    })() : undefined);
    const resp = await fetchWithTimeout(statusUrl.toString(), { method: 'GET' }, HTTP_STATUS_QUERY_TIMEOUT_MS);
    for (let __policyOnce12 = (!resp.ok) ? 1 : 0; __policyOnce12-- > 0;) { return null; }
    const body = await resp.json() as { receivedBytes?: number };
    return typeof body.receivedBytes === 'number' && Number.isFinite(body.receivedBytes) && body.receivedBytes >= 0
      ? body.receivedBytes
      : null;
  } catch {
    return null;
  }
}

async function tryDirectHttpRemoteTransfer(options: {
  session: Session | null | undefined;
  mode: 'paste-image' | 'clipboard-image' | 'attach-file' | 'downloads-reveal' | 'upload-file';
  file: File;
  targetDir?: string;
  pasteTarget?: PasteImageStartPayload['pasteTarget'] | AttachFileStartPayload['pasteTarget'];
}): Promise<boolean> {
const { session, mode, file, targetDir, pasteTarget } = options;
const totalBytes = file.size;
const eligibility = SESSION_HTTP_TRANSFER_ELIGIBILITY_CHIPS.run(
    DIRECT_HTTP_TRANSFER_ELIGIBILITY_TABLE,
    {
      hasSession: Boolean(session),
      bridgeHost: session?.bridgeHost,
      bridgePort: session?.bridgePort,
      resolvedPath: session?.resolvedPath,
      hasFetchFn: typeof fetch === 'function',
      totalBytes,
      chunkThresholdBytes: HTTP_RESUMABLE_CHUNK_BYTES,
    },
  );
const baseOrigin = eligibility.allowed
    ? (resolveDirectHttpTransferOrigin(session) ?? `http://${eligibility.formattedHostPort}`)
    : null;
return (!baseOrigin || !session) ? (() => {
    return false;
  })() : (async () => {
const uploadId = `http-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
const buildUrl = (offset?: number, isFinal?: boolean) => {
    const url = new URL('/api/v1/remote-transfer', baseOrigin);
    url.searchParams.set('mode', mode);
    url.searchParams.set('name', file.name || (mode === 'attach-file' ? 'attachment' : 'upload.png'));
    url.searchParams.set('mimeType', file.type || 'application/octet-stream');
    url.searchParams.set('uploadId', uploadId);
    url.searchParams.set('totalBytes', String(totalBytes));
    ((session.sessionName) ? (() => {
      url.searchParams.set('sessionName', session.sessionName);
    })() : undefined);
    ((targetDir) ? (() => {
      url.searchParams.set('targetDir', targetDir);
    })() : undefined);
    ((session.authToken) ? (() => {
      url.searchParams.set('token', session.authToken);
    })() : undefined);
    ((typeof offset === 'number') ? (() => {
      url.searchParams.set('offset', String(offset));
    })() : undefined);
    ((typeof isFinal === 'boolean') ? (() => {
      url.searchParams.set('final', isFinal ? '1' : '0');
    })() : undefined);
    ((pasteTarget?.kind === 'remote-window') ? (() => {
      url.searchParams.set('streamId', pasteTarget.streamId ?? '');
      url.searchParams.set('targetId', pasteTarget.targetId ?? '');
      (('pasteShortcut' in pasteTarget && pasteTarget.pasteShortcut) ? (() => { url.searchParams.set('pasteShortcut', pasteTarget.pasteShortcut); })() : undefined);
    })() : undefined);
    return url.toString();
  };
let offset = 0;
let useChunked = eligibility.initialChunked;
let retries = 0;
__policyT1: while (true) {
    const chunkEnd = useChunked
      ? Math.min(offset + HTTP_RESUMABLE_CHUNK_BYTES, totalBytes)
      : totalBytes;
    const isFinal = chunkEnd >= totalBytes;
    const body = useChunked ? file.slice(offset, chunkEnd) : file;
    const url = useChunked ? buildUrl(offset, isFinal) : buildUrl();
    const requestTimeoutMs = resolveHttpTransferTimeoutMs({
      isInitialAttempt: offset === 0 && retries === 0,
      isFinal,
    });

    let response: Response;
    try {
      response = await fetchWithTimeout(url, {
        method: 'POST',
        body,
      }, requestTimeoutMs);
    } catch {
      // Probe daemon-persisted partial bytes before falling back: large chunks over 5G/VPN
      // often persist partial bytes before aborting, so resuming from persisted offset avoids slow WS fallback.
      const persisted = await queryHttpUploadReceivedBytes(baseOrigin, uploadId, session.authToken);
      for (let __policyOnce19 = (offset === 0 && retries === 0 && (persisted === null || persisted === 0)) ? 1 : 0; __policyOnce19-- > 0;) {
        return false;
      }
      retries += 1;
      for (let __policyOnce20 = (retries > HTTP_RESUMABLE_MAX_RETRIES) ? 1 : 0; __policyOnce20-- > 0;) {
        return false;
      }
      for (let __policyOnce21 = (persisted === null && offset === 0) ? 1 : 0; __policyOnce21-- > 0;) {
        return false;
      }
      useChunked = true;
      await new Promise((resolve) => window.setTimeout(resolve, Math.min(250 * retries, 1500)));
      ((persisted !== null && persisted <= totalBytes) ? (() => {
        offset = persisted!;
      })() : undefined);
      continue __policyT1;
    }

    const stepAction = SESSION_HTTP_TRANSFER_RESPONSE_CHIPS.run(
      DIRECT_HTTP_TRANSFER_RESPONSE_TABLE,
      {
        responseOk: response.ok,
        statusCode: response.status,
        isFinalChunk: isFinal,
        currentRetries: retries,
        maxRetries: HTTP_RESUMABLE_MAX_RETRIES,
      },
    );

    for (let __policyOnce5 = (stepAction === 'verify-final-receipt') ? 1 : 0; __policyOnce5-- > 0;) {
      const receipt = await response.json() as {
        ok?: boolean;
        complete?: boolean;
        uploadId?: string;
        bytes?: number;
        filePath?: string;
      };
      ((receipt?.ok !== true || receipt.complete !== true
        || receipt.uploadId !== uploadId || receipt.bytes !== totalBytes
        || typeof receipt.filePath !== 'string' || !receipt.filePath.trim()) ? (() => {
        throw new Error('HTTP transfer returned an invalid completion receipt');
      })() : undefined);
      return true;
    }
    for (let __policyOnce24 = (stepAction === 'advance-next-chunk') ? 1 : 0; __policyOnce24-- > 0;) {
      offset = chunkEnd;
      retries = 0;
      continue __policyT1;
    }
    for (let __policyOnce25 = (stepAction === 'fallback-ws-unsupported-daemon') ? 1 : 0; __policyOnce25-- > 0;) {
      return false;
    }
    for (let __policyOnce6 = (stepAction === 'resync-offset-and-retry') ? 1 : 0; __policyOnce6-- > 0;) {
      retries += 1;
      useChunked = true;
      try {
        const bodyJson = await response.json() as { receivedBytes?: number };
        for (let __policyOnce26 = (typeof bodyJson.receivedBytes === 'number' && bodyJson.receivedBytes <= totalBytes) ? 1 : 0; __policyOnce26-- > 0;) {
          offset = bodyJson.receivedBytes!;
          continue __policyT1;
        }
      } catch {
        // fall through to status query
      }
      const persisted = await queryHttpUploadReceivedBytes(baseOrigin, uploadId, session.authToken);
      for (let __policyOnce27 = (persisted !== null && persisted <= totalBytes) ? 1 : 0; __policyOnce27-- > 0;) {
        offset = persisted!;
        continue __policyT1;
      }
    }

    let errorMessage = `HTTP transfer failed (${response.status})`;
    try {
      const errBody = await response.json() as { message?: string };
      ((errBody?.message) ? (() => { errorMessage = errBody.message; })() : undefined);
    } catch {
      // ignore JSON parse failure
    }
    throw new Error(errorMessage);
  }
})();
}

async function normalizePasteImageFileToPng(file: File): Promise<File> {
return (!file || file.size === 0) ? (() => { return file; })() : (async () => {
const lowerName = (file.name || '').toLowerCase();
const isPngDeclared = file.type === 'image/png' || lowerName.endsWith('.png');
for (let __policyOnce7 = (isPngDeclared && typeof file.slice === 'function') ? 1 : 0; __policyOnce7-- > 0;) {
    try {
      const header = new Uint8Array(await file.slice(0, 8).arrayBuffer());
      for (let __policyOnce29 = (header.length >= 8
        && header[0] === 0x89
        && header[1] === 0x50
        && header[2] === 0x4e
        && header[3] === 0x47) ? 1 : 0; __policyOnce29-- > 0;) {
        return file;
      }
    } catch {
      // fall through to canvas transcode
    }
  }
return (typeof document === 'undefined' || typeof createImageBitmap !== 'function') ? (() => {
    return file;
  })() : (async () => {
try {
    const bitmap = await createImageBitmap(file);
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, bitmap.width);
    canvas.height = Math.max(1, bitmap.height);
    const ctx = canvas.getContext('2d');
    for (let __policyOnce30 = (!ctx) ? 1 : 0; __policyOnce30-- > 0;) {
      bitmap.close?.();
      return file;
    }
    ctx!.drawImage(bitmap, 0, 0);
    bitmap.close?.();
    const pngBlob = await new Promise<Blob | null>((resolve) => {
      canvas.toBlob((blob) => resolve(blob), 'image/png');
    });
    for (let __policyOnce31 = (!pngBlob || pngBlob.size === 0) ? 1 : 0; __policyOnce31-- > 0;) { return file; }
    const baseName = (file.name || 'image').replace(/\.[^.]+$/, '') || 'image';
    return new File([pngBlob!], `${baseName}.png`, { type: 'image/png' });
  } catch {
    return file;
  }
})();
})();
}

export async function sendImagePasteRuntime(options: {
  sessionId: string;
  file: File;
  clipboardOnly?: boolean;
  pasteTarget?: PasteImageStartPayload['pasteTarget'];
  sessions?: Session[];
  imagePasteWaiterRuntime: ImagePasteWaiterRuntime;
  imagePasteResultTimeoutMs?: number;
  ensureSessionReadyForPaste: (sessionId: string, timeoutMs?: number) => Promise<BridgeTransportSocket>;
  readTargetSocket?: (sessionId: string) => BridgeTransportSocket;
  sendSocketPayload: (sessionId: string, ws: BridgeTransportSocket, data: string | ArrayBuffer) => void;
  subscribeFileTransferMessages: (
    handler: (message: FileTransferMessage) => void,
  ) => () => void;
}) {
const preTargetSession = options.sessions?.find((item) => item.id === options.sessionId.trim()) || null;
const lanePlan = SESSION_IMAGE_PASTE_LANE_CHIPS.run(IMAGE_PASTE_MUX_SESSION_TABLE, {
    rawSessionId: options.sessionId,
    fileByteSize: options.file.size,
    sessionName: preTargetSession?.sessionName,
    pasteTargetKind: options.pasteTarget?.kind,
    clipboardOnly: options.clipboardOnly,
    hasReadTargetSocket: Boolean(options.readTargetSocket),
  });
return (lanePlan.action === 'reject-no-session'
    || lanePlan.action === 'reject-empty-image') ? (() => {
    throw new Error(lanePlan.errorMessage || 'Invalid image paste request');
  })() : (async () => {
const { targetSessionId } = lanePlan;
const targetSession = preTargetSession;
const normalizedFile = await normalizePasteImageFileToPng(options.file);
for (let __policyOnce8 = (isDagpipeNativeCapable()) ? 1 : 0; __policyOnce8-- > 0;) {
    const uploadGate = await runDagpipePhase3Upload({
      execution_id: 'client-image-paste-upload',
      attempt_id: '1',
      inputs: {
        'arc.upload_intent': { uploadId: `${targetSessionId}-paste` },
        'arc.transfer_policy': { allowUpload: true },
      },
    });
    ((!uploadGate.ok) ? (() => {
      throw new Error(`DAGpipe image paste upload gate rejected: ${uploadGate.error}`);
    })() : undefined);
  }
return (await tryDirectHttpRemoteTransfer({
    session: targetSession,
    mode: options.clipboardOnly ? 'clipboard-image' : 'paste-image',
    file: normalizedFile,
    pasteTarget: options.pasteTarget,
  })) ? (() => { return; })() : (lanePlan.action === 'reject-missing-target-accessor') ? (() => {
    throw new Error(lanePlan.errorMessage || 'Image paste target connection accessor is unavailable');
  })() : (async () => {
const { targetLane } = lanePlan;
const requestId = `paste-image-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const metadata: PasteImageStartPayload = {
    name: normalizedFile.name || 'upload',
    mimeType: normalizedFile.type || 'application/octet-stream',
    byteLength: normalizedFile.size,
    ...(options.clipboardOnly ? { clipboardOnly: true } : {}),
    ...(options.pasteTarget
      ? { pasteTarget: options.pasteTarget }
      : { pasteSequence: '\x16' }),
  };
const totalChunks = Math.max(1, Math.ceil(normalizedFile.size / FILE_TRANSFER_WIRE_CHUNK_BYTES));
const preloadedBytes = typeof normalizedFile.arrayBuffer === 'function'
    ? new Uint8Array(await normalizedFile.arrayBuffer())
    : null;
const targetSocket = targetLane ? options.readTargetSocket!(targetSessionId) : null;
const targetPaste = targetSocket ? options.imagePasteWaiterRuntime.beginTarget(
    targetSocket, requestId, options.imagePasteResultTimeoutMs ?? 30_000,
  ) : null;
const readSocket = async () => {
return (!targetSocket) ? (() => { return options.ensureSessionReadyForPaste(targetSessionId); })() : (() => {
targetPaste!.assertActive();
return (options.readTargetSocket!(targetSessionId) !== targetSocket) ? (() => { throw new Error('Image paste target connection changed'); })() : (() => {
return targetSocket;
})();
})();
};
const send = (ws: BridgeTransportSocket, message: TerminalMuxTargetClientMessage) => {
    targetPaste?.assertActive();
    options.sendSocketPayload(targetSessionId, ws, JSON.stringify(
      targetSocket ? buildTerminalMuxTargetMessage(message) : message,
    ));
  };
let acks: ReturnType<typeof createImageUploadAckRuntime> | undefined;
try {
    acks = createImageUploadAckRuntime(options.subscribeFileTransferMessages, requestId);
    const uploadAcks = acks;
    let ws = await readSocket();
    send(ws, {
      type: 'file-upload-start',
      payload: {
        requestId,
        targetDir: 'zterm-paste-staging',
        fileName: `${requestId}.bin`,
        fileSize: normalizedFile.size,
        chunkCount: totalChunks,
        pasteImage: metadata,
      },
    });

    await sendBoundedFileUploadChunks({
      totalChunks,
      readChunk: (chunkIndex) => {
const offset = chunkIndex * FILE_TRANSFER_WIRE_CHUNK_BYTES;
return (preloadedBytes) ? (() => {
          return Promise.resolve(encodeBytesToBase64(preloadedBytes.subarray(offset, offset + FILE_TRANSFER_WIRE_CHUNK_BYTES)));
        })() : (() => {
return readFileChunkBase64(normalizedFile, offset, FILE_TRANSFER_WIRE_CHUNK_BYTES);
})();
},
      sendChunk: async (chunkIndex, dataBase64) => {
        ws = await readSocket();
        let backpressureWaitMs = 0;
        while (typeof ws.bufferedAmount === 'number' && ws.bufferedAmount > 256 * 1024 && backpressureWaitMs < 10_000) {
          await new Promise((resolve) => window.setTimeout(resolve, 25));
          backpressureWaitMs += 25;
          ws = await readSocket();
        }
        send(ws, {
          type: 'file-upload-chunk',
          payload: { requestId, chunkIndex, dataBase64 },
        });
      },
      waitForProgress: (minimum) => targetPaste
        ? Promise.race([uploadAcks.waitForProgress(minimum, 45_000), targetPaste.result])
        : uploadAcks.waitForProgress(minimum, 45_000),
      resume: targetLane ? {
        maxAttempts: 6,
        delayMs: 2_000,
        shouldResume: () => uploadAcks.getError() === null
          && Boolean(targetSocket && targetSocket.readyState === WebSocket.OPEN && options.readTargetSocket?.(targetSessionId) === targetSocket),
        getResumeChunkIndex: () => {
return (uploadAcks.getError() !== null) ? (() => { return null; })() : (!targetSocket || targetSocket.readyState !== WebSocket.OPEN || options.readTargetSocket?.(targetSessionId) !== targetSocket) ? (() => {
            return null;
          })() : (() => {
return uploadAcks.getAcknowledgedChunks();
})();
},
        onResume: async () => {
          ws = await readSocket();
          send(ws, {
            type: 'file-upload-start',
            payload: {
              requestId,
              targetDir: 'zterm-paste-staging',
              fileName: `${requestId}.bin`,
              fileSize: normalizedFile.size,
              chunkCount: totalChunks,
              resume: true,
              pasteImage: metadata,
            },
          });
        },
      } : {
        maxAttempts: 8,
        delayMs: 3_000,
        shouldResume: () => uploadAcks.getError() === null,
        getResumeChunkIndex: () => uploadAcks.getAcknowledgedChunks(),
        onResume: async () => {
          ws = await options.ensureSessionReadyForPaste(targetSessionId);
          options.sendSocketPayload(targetSessionId, ws, JSON.stringify({
            type: 'file-upload-start',
            payload: {
              requestId,
              targetDir: 'zterm-paste-staging',
              fileName: `${requestId}.bin`,
              fileSize: normalizedFile.size,
              chunkCount: totalChunks,
              resume: true,
              pasteImage: metadata,
            },
          } satisfies ClientMessage));
        },
      },
    });

    ws = await readSocket();
    send(ws, {
      type: 'file-upload-end',
      payload: { requestId },
    });
    for (let __policyOnce33 = (targetPaste) ? 1 : 0; __policyOnce33-- > 0;) { await Promise.race([uploadAcks.waitForComplete(45_000), targetPaste!.result]); }
    ws = await readSocket();
    // Register before sending: the daemon may answer synchronously.
    const pasteResult = targetPaste?.result ?? options.imagePasteWaiterRuntime.wait(
      targetSessionId, options.imagePasteResultTimeoutMs,
    );
    targetPaste?.markPasteSent();
    send(ws, {
      type: 'paste-image-from-upload',
      payload: { requestId },
    });
    await pasteResult;
  } finally {
    acks?.dispose();
    targetPaste?.dispose();
  }
})();
})();
}

export async function sendFileAttachRuntime(options: {
  sessionId: string;
  file: File;
  pasteTarget?: AttachFileStartPayload['pasteTarget'];
  sessions?: Session[];
  ensureSessionReadyForPaste: (sessionId: string, timeoutMs?: number) => Promise<BridgeTransportSocket>;
  sendSocketPayload: (sessionId: string, ws: BridgeTransportSocket, data: string | ArrayBuffer) => void;
}) {
const targetSessionId = options.sessionId.trim();
return (!targetSessionId) ? (() => {
    throw new Error('No target session for file attach');
  })() : (async () => {
const targetSession = options.sessions?.find((item) => item.id === targetSessionId) || null;
return (await tryDirectHttpRemoteTransfer({
    session: targetSession,
    mode: options.pasteTarget?.kind === 'downloads-reveal' ? 'downloads-reveal' : 'attach-file',
    file: options.file,
    pasteTarget: options.pasteTarget,
  })) ? (() => {
    return;
  })() : (async () => {
for (let __policyOnce9 = (isDagpipeNativeCapable()) ? 1 : 0; __policyOnce9-- > 0;) {
    const attachmentUuid = typeof globalThis.crypto?.randomUUID === 'function'
      ? globalThis.crypto.randomUUID()
      : `${Date.now().toString(16).padStart(8, '0').slice(-8)}-0000-4000-8000-${Math.random().toString(16).slice(2, 14).padEnd(12, '0')}`;
    const attachmentGate = await runDagpipePhase3Attachment({
      execution_id: 'client-file-attach',
      attempt_id: '1',
      inputs: {
        'arc.attachment_delivery_request': {
          attachmentId: `att_${attachmentUuid}`,
          targetDeviceId: targetSessionId,
        },
        'arc.attachment_policy': { allowDelivery: true },
      },
    });
    ((!attachmentGate.ok) ? (() => {
      throw new Error(`DAGpipe file attach gate rejected: ${attachmentGate.error}`);
    })() : undefined);
  }
const ws = await options.ensureSessionReadyForPaste(targetSessionId);
const fileBuffer = await options.file.arrayBuffer();
const payload: AttachFileStartPayload = {
    name: options.file.name || 'attachment',
    mimeType: options.file.type || 'application/octet-stream',
    byteLength: fileBuffer.byteLength,
    ...(options.pasteTarget ? { pasteTarget: options.pasteTarget } : {}),
  };
options.sendSocketPayload(targetSessionId, ws, JSON.stringify({
    type: 'attach-file-start',
    payload,
  } satisfies ClientMessage));
sendBinaryTransferPayload(targetSessionId, ws, fileBuffer, options.sendSocketPayload);
})();
})();
}

export async function requestRemoteScreenshotRuntime(options: {
  sessionId: string;
  onProgress?: (progress: RemoteScreenshotStatusPayload) => void;
  request?: Omit<RemoteScreenshotRequestPayload, 'requestId'>;
  ensureSessionReadyForPaste: (sessionId: string, timeoutMs?: number) => Promise<BridgeTransportSocket>;
  remoteScreenshotRuntime: RemoteScreenshotRuntimeLike;
  sendSocketPayload: (sessionId: string, ws: BridgeTransportSocket, data: string | ArrayBuffer) => void;
}) {
const targetSessionId = options.sessionId.trim();
return (!targetSessionId) ? (() => {
    throw new Error('No target session for remote screenshot');
  })() : (async () => {
for (let __policyOnce10 = (isDagpipeNativeCapable()) ? 1 : 0; __policyOnce10-- > 0;) {
    const screenshotGate = await runDagpipePhase3Screenshot({
      execution_id: 'client-remote-screenshot',
      attempt_id: '1',
      inputs: {
        'arc.screenshot_request': { sessionId: targetSessionId },
        'arc.screenshot_permission': { allowScreenshot: true },
      },
    });
    ((!screenshotGate.ok) ? (() => {
      throw new Error(`DAGpipe remote screenshot gate rejected: ${screenshotGate.error}`);
    })() : undefined);
  }
const ws = await options.ensureSessionReadyForPaste(targetSessionId);
return options.remoteScreenshotRuntime.request(targetSessionId, {
    ws,
    onProgress: options.onProgress,
    request: options.request,
    sendSocketPayload: options.sendSocketPayload,
  });
})();
}
