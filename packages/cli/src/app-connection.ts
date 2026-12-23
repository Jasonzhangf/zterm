// @policy-table
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import WebSocket from 'ws';
import {
  APP_PROTOCOL_VERSION,
  type AppClientFrame,
  type AppReadyPayload,
  type AppServerFrame,
  validateAppServerFrame,
} from '../../shared/src/connection/app-protocol.js';
import {
  AppCliError,
  buildLocalAppUrl,
  type LocalAppDaemonConfig,
} from './app-target-resolution.js';

type PendingRequest = {
  resolve: (frame: AppServerFrame) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
  allowedTypes: ReadonlySet<AppServerFrame['type']>;
  expectedMessageId?: string;
};

export interface SettlementContract {
  readonly allowedTypes: ReadonlySet<AppServerFrame['type']>;
  readonly expectedMessageId?: string;
}

const SEND_RESULT_FRAME_TYPES: ReadonlySet<AppServerFrame['type']> = new Set(['app-send-result']);
const STATUS_RESULT_FRAME_TYPES: ReadonlySet<AppServerFrame['type']> = new Set(['app-status-result']);
const PONG_RESULT_FRAME_TYPES: ReadonlySet<AppServerFrame['type']> = new Set(['app-pong']);
const EMPTY_RESULT_FRAME_TYPES: ReadonlySet<AppServerFrame['type']> = new Set();

export const APP_INBOUND_EVENT_FRAME_TYPES: ReadonlySet<AppServerFrame['type']> = new Set([
  'app-inbound-message',
  'app-inbound-file',
  'app-connection-state',
]);

type AppClientSettlementTable = {
  readonly [K in AppClientFrame['type']]: (
    frame: Extract<AppClientFrame, { type: K }>,
  ) => SettlementContract;
};

const settleWithSendResult = (frame: { payload: { messageId: string } }): SettlementContract => ({
  allowedTypes: SEND_RESULT_FRAME_TYPES,
  expectedMessageId: frame.payload.messageId,
});

const settleWithStatusResult = (): SettlementContract => ({
  allowedTypes: STATUS_RESULT_FRAME_TYPES,
});

const RAW_APP_CLIENT_SETTLEMENT_TABLE: AppClientSettlementTable = {
  'app-hello': () => ({ allowedTypes: EMPTY_RESULT_FRAME_TYPES }),
  'app-send-message': settleWithSendResult,
  'app-send-file-start': settleWithSendResult,
  'app-send-file-chunk': settleWithSendResult,
  'app-send-file-commit': settleWithSendResult,
  'app-ack': settleWithStatusResult,
  'app-consume': settleWithStatusResult,
  'app-status': settleWithStatusResult,
  'app-ping': () => ({ allowedTypes: PONG_RESULT_FRAME_TYPES }),
};

export const APP_CLIENT_SETTLEMENT_TABLE: AppClientSettlementTable = Object.freeze(
  RAW_APP_CLIENT_SETTLEMENT_TABLE,
);

/**
 * Bind each outgoing request to the response frame type(s) that may legitimately settle it.
 * A same-requestId frame of any other type must not resolve the request, otherwise a stray
 * `app-pong`/`app-status-result` could be reported as a successful send.
 */
function settlementFor(frame: AppClientFrame): SettlementContract {
return (!Object.prototype.hasOwnProperty.call(APP_CLIENT_SETTLEMENT_TABLE, frame.type)) ? (() => {
    return { allowedTypes: EMPTY_RESULT_FRAME_TYPES };
  })() : (() => {
const resolveContract = APP_CLIENT_SETTLEMENT_TABLE[frame.type] as (
    candidate: AppClientFrame,
  ) => SettlementContract;
return resolveContract(frame);
})();
}

const CONNECT_TIMEOUT_MS = 10_000;

export interface AppClientConnectionOptions {
  config: LocalAppDaemonConfig;
  signal?: AbortSignal;
  clientInstanceId?: string;
  requestTimeoutMs?: number;
  onEvent?: (frame: AppServerFrame) => void;
  createWebSocket?: (url: string, authToken: string) => WebSocket;
}

export class AppClientConnection {
  private readonly ws: WebSocket;
  private readonly pending = new Map<string, PendingRequest>();
  private readonly requestTimeoutMs: number;
  private readonly onEvent?: (frame: AppServerFrame) => void;
  private closed = false;
  readonly ready: AppReadyPayload;

  private constructor(
    ws: WebSocket,
    ready: AppReadyPayload,
    requestTimeoutMs: number,
    onEvent?: (frame: AppServerFrame) => void,
  ) {
    this.ws = ws;
    this.ready = ready;
    this.requestTimeoutMs = requestTimeoutMs;
    this.onEvent = onEvent;

    ws.on('message', (raw) => {
      try {
        const parsed: unknown = JSON.parse(typeof raw === 'string' ? raw : Buffer.from(raw as ArrayBuffer).toString('utf8'));
        this.handleServerFrame(validateAppServerFrame(parsed));
      } catch {
        this.rejectAllPending(new AppCliError('invalid_frame', 'local /app returned an invalid frame'));
      }
    });

    ws.on('close', (code, reason) => {
      const reasonText = reason.toString();
      this.handleSocketDisconnect(code, reasonText, `local /app connection closed: ${reasonText || 'no reason'}`);
    });
    ws.on('error', (error) => {
      this.handleSocketDisconnect(1006, error.message, `local /app connection failed: ${error.message}`);
    });
  }

  private handleSocketDisconnect(code: number, reason: string, errorMessage: string) {
    this.closed = true;
    this.onEvent?.({
      type: 'app-connection-state',
      payload: {
        requestId: `event-${randomUUID()}`,
        state: 'disconnected',
        daemonHostId: this.ready.daemonHostId,
        code,
        reason,
      },
    });
    this.rejectAllPending(new AppCliError('result_unknown', errorMessage));
  }

  private handleServerFrame(frame: AppServerFrame) {
return (APP_INBOUND_EVENT_FRAME_TYPES.has(frame.type)) ? (() => {
      this.onEvent?.(frame);
      return;
    })() : (frame.type === 'app-error' && frame.payload.requestId === undefined) ? (() => {
      this.onEvent?.(frame);
      return;
    })() : (() => {
const requestId = 'payload' in frame && frame.payload && typeof frame.payload === 'object'
      ? (frame.payload as { requestId?: unknown }).requestId
      : undefined;
return (typeof requestId !== 'string') ? (() => { return; })() : (() => {
const pending = this.pending.get(requestId);
return (!pending) ? (() => { return; })() : (() => {
for (let __policyOnce1 = (frame.type !== 'app-error') ? 1 : 0; __policyOnce1-- > 0;) {
      for (let __policyOnce1 = (!pending.allowedTypes.has(frame.type)) ? 1 : 0; __policyOnce1-- > 0;) {
        this.settleReject(requestId, pending, new AppCliError(
          'unexpected_response_type',
          `local /app returned ${frame.type} while waiting for ${[...pending.allowedTypes].join('/')}`,
        ));
        return;
      }
      for (let __policyOnce1 = (pending.expectedMessageId !== undefined) ? 1 : 0; __policyOnce1-- > 0;) {
        const responseMessageId = (frame.payload as { messageId?: unknown }).messageId;
        for (let __policyOnce2 = (responseMessageId !== pending.expectedMessageId) ? 1 : 0; __policyOnce2-- > 0;) {
          this.settleReject(requestId, pending, new AppCliError(
            'response_id_mismatch',
            `local /app returned a response for messageId ${String(responseMessageId)} while waiting for ${pending.expectedMessageId}`,
          ));
          return;
        }
      }
    }
clearTimeout(pending.timer);
this.pending.delete(requestId);
pending.resolve(frame);
})();
})();
})();
}

  private settleReject(requestId: string, pending: PendingRequest, error: AppCliError) {
    clearTimeout(pending.timer);
    this.pending.delete(requestId);
    pending.reject(error);
  }

  private rejectAllPending(error: AppCliError) {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pending.clear();
  }

  static async connect(options: AppClientConnectionOptions): Promise<AppClientConnection> {
const createSocket = options.createWebSocket ?? ((url: string, authToken: string) => new WebSocket(url, {
      headers: { Authorization: `Bearer ${authToken}` },
    }));
const ws = createSocket(buildLocalAppUrl(options.config), options.config.authToken);
let connectTimeout: ReturnType<typeof setTimeout> | null = null;
try {
      ((options.signal?.aborted) ? (() => { throw new AppCliError('cancelled', 'operation cancelled'); })() : undefined);
      await Promise.race([
        once(ws, 'open').then(() => undefined),
        new Promise<never>((_resolve, reject) => {
          connectTimeout = setTimeout(() => {
            reject(new AppCliError('unreachable', 'local /app connection timed out'));
          }, options.requestTimeoutMs ?? CONNECT_TIMEOUT_MS);
          connectTimeout.unref?.();
          ws.once('unexpected-response', (_request, response) => {
            ((connectTimeout) ? (() => {
              clearTimeout(connectTimeout);
              connectTimeout = null;
            })() : undefined);
            response.resume();
            reject(new AppCliError(
              response.statusCode === 401 ? 'unauthorized' : 'unreachable',
              `local /app upgrade rejected with HTTP ${response.statusCode}`,
            ));
          });
          ws.once('error', (error) => reject(new AppCliError('unreachable', `cannot connect to local daemon /app: ${error.message}`)));
          options.signal?.addEventListener('abort', () => reject(new AppCliError('cancelled', 'operation cancelled')), { once: true });
        }),
      ]);
    } catch (error) {
      ((connectTimeout) ? (() => {
        clearTimeout(connectTimeout);
        connectTimeout = null;
      })() : undefined);
      try {
        ws.terminate();
      } catch {
        // Ignore a socket that never opened.
      }
      throw error;
    }
const requestId = `hello-${randomUUID()}`;
const timeoutMs = options.requestTimeoutMs ?? 30_000;
const ready = await new Promise<AppReadyPayload>((resolve, reject) => {
      const timer = setTimeout(() => {
        cleanup();
        reject(new AppCliError('result_unknown', 'local /app handshake timed out'));
      }, timeoutMs);
      timer.unref?.();
      const onMessage = (raw: WebSocket.RawData) => {
        try {
          const parsed: unknown = JSON.parse(typeof raw === 'string' ? raw : Buffer.from(raw as ArrayBuffer).toString('utf8'));
          const frame = validateAppServerFrame(parsed);
          ((frame.type === 'app-ready' && frame.payload.requestId === requestId) ? (() => {
            cleanup();
            resolve(frame.payload);
          })() : undefined);
          ((frame.type === 'app-error' && frame.payload.requestId === requestId) ? (() => {
            cleanup();
            reject(new AppCliError(frame.payload.code, frame.payload.message));
          })() : undefined);
        } catch {
          cleanup();
          reject(new AppCliError('invalid_frame', 'local /app returned an invalid handshake frame'));
        }
      };
      const onClose = () => {
        cleanup();
        reject(new AppCliError('result_unknown', 'local /app closed during handshake'));
      };
      const cleanup = () => {
        clearTimeout(timer);
        ws.removeListener('message', onMessage);
        ws.removeListener('close', onClose);
      };
      ws.on('message', onMessage);
      ws.on('close', onClose);
      ws.send(JSON.stringify({
        type: 'app-hello',
        payload: {
          protocolVersion: APP_PROTOCOL_VERSION,
          requestId,
          role: 'local',
          clientInstanceId: options.clientInstanceId ?? `cli-${randomUUID()}`,
          deviceId: options.config.deviceId,
          daemonHostId: options.config.daemonHostId,
          capabilities: {},
        },
      }));
    });
return (ready.daemonHostId !== options.config.daemonHostId || ready.deviceId !== options.config.deviceId) ? (() => {
      ws.close(4003, 'local identity mismatch');
      throw new AppCliError('local_identity_mismatch', 'local daemon identity does not match the configured identity');
    })() : (async () => {
return new AppClientConnection(ws, ready, timeoutMs, options.onEvent);
})();
}

  request(frame: AppClientFrame): Promise<AppServerFrame> {
return (this.closed || this.ws.readyState !== WebSocket.OPEN) ? (() => {
      return Promise.reject(new AppCliError('result_unknown', 'local /app connection is closed'));
    })() : (() => {
const requestId = 'requestId' in frame.payload ? frame.payload.requestId : '';
return (!requestId) ? (() => {
      return Promise.reject(new AppCliError('invalid_frame', 'requestId is required', 2));
    })() : (() => {
return new Promise<AppServerFrame>((resolve, reject) => {
      const contract = settlementFor(frame);
      const timer = setTimeout(() => {
        this.pending.delete(requestId);
        reject(new AppCliError('result_unknown', 'local /app request timed out'));
      }, this.requestTimeoutMs);
      timer.unref?.();
      this.pending.set(requestId, { resolve, reject, timer, allowedTypes: contract.allowedTypes, expectedMessageId: contract.expectedMessageId });
      this.ws.send(JSON.stringify(frame), (error) => {
return (!error) ? (() => { return; })() : (() => {
const pending = this.pending.get(requestId);
return (!pending) ? (() => { return; })() : (() => {
clearTimeout(pending.timer);
this.pending.delete(requestId);
reject(new AppCliError('result_unknown', `local /app send failed: ${error.message}`));
})();
})();
});
    });
})();
})();
}

  close() {
return (this.closed) ? (() => { return; })() : (() => {
this.closed = true;
try {
      this.ws.close(1000, 'cli close');
    } catch {
      // Ignore a socket that is already closed.
    }
})();
}

  get isClosed() {
    return this.closed;
  }
}
