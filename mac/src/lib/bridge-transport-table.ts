// @policy-table
import { isBridgeAuthFailure, type BridgeServerMessage, type SessionScheduleState } from '@zterm/shared';

export interface PendingRemoteScreenshotRecord {
  fileName: string;
  chunks: Map<number, string>;
  totalBytes: number;
  phase: string;
  timeoutId: ReturnType<typeof setTimeout> | null;
  onStatus: (status: { phase: string; fileName?: string; totalBytes?: number; errorMessage?: string }) => void;
  onChunk: (chunk: { requestId: string; fileName?: string; chunkIndex: number; dataBase64: string; totalChunks: number }) => void;
  onComplete: (result: { requestId: string; fileName: string; totalBytes: number; dataBase64Parts: string[] }) => void;
  onError: (error: Error) => void;
}

export interface SavedBridgeServerEntryLike {
  readonly name: string;
  readonly targetHost?: string;
  readonly relayHostId?: string;
}

export interface SiblingServerQueryContext {
  readonly daemonHostId?: string;
  readonly relayHostId?: string;
  readonly bridgeHost: string;
  readonly hostNameLower: string;
}

export interface SiblingServerMatchRuleRow {
  readonly id: 'daemonHostId' | 'relayHostId' | 'targetHost' | 'hostName';
  readonly matches: (server: SavedBridgeServerEntryLike, query: SiblingServerQueryContext) => boolean;
}

export const BRIDGE_SIBLING_SERVER_MATCH_TABLE: readonly SiblingServerMatchRuleRow[] = Object.freeze([
  {
    id: 'daemonHostId',
    matches: (s, q) => Boolean(q.daemonHostId && s.relayHostId === q.daemonHostId),
  },
  {
    id: 'relayHostId',
    matches: (s, q) => Boolean(q.relayHostId && s.relayHostId === q.relayHostId),
  },
  {
    id: 'targetHost',
    matches: (s, q) => Boolean(q.bridgeHost && s.targetHost === q.bridgeHost),
  },
  {
    id: 'hostName',
    matches: (s, q) => Boolean(q.hostNameLower && s.name.trim().toLowerCase() === q.hostNameLower),
  },
]);

export function findMatchingSiblingBridgeServer<T extends SavedBridgeServerEntryLike>(
  servers: readonly T[],
  query: SiblingServerQueryContext,
): T | undefined {
  return servers.find((server) =>
    BRIDGE_SIBLING_SERVER_MATCH_TABLE.some((rule) => rule.matches(server, query)),
  );
}

export const BRIDGE_DIAG_DIRECT_ENDPOINT_KIND_SET: ReadonlySet<string> = new Set([
  'lan',
  'tailscale',
  'ipv4',
  'ipv6',
]);

export const BRIDGE_FILE_TRANSFER_MESSAGE_TYPE_TABLE = Object.freeze([
  'file-list-response',
  'file-list-error',
  'file-download-chunk',
  'file-download-complete',
  'file-download-error',
  'file-upload-progress',
  'file-upload-complete',
  'file-upload-error',
] as const);

const BRIDGE_FILE_TRANSFER_MESSAGE_TYPE_SET: ReadonlySet<string> = new Set(
  BRIDGE_FILE_TRANSFER_MESSAGE_TYPE_TABLE,
);

export function isBridgeFileTransferMessageType(messageType: string): boolean {
  return BRIDGE_FILE_TRANSFER_MESSAGE_TYPE_SET.has(messageType);
}

export interface MacBridgeServerMessageDispatchContext {
  readonly markPongNow: () => void;
  readonly getScheduleState: () => SessionScheduleState;
  readonly setScheduleState: (
    next: SessionScheduleState | ((current: SessionScheduleState) => SessionScheduleState),
  ) => void;
  readonly pendingRemoteScreenshots: Map<string, PendingRemoteScreenshotRecord>;
  readonly armRemoteScreenshotTimeout: (requestId: string) => void;
  readonly clearRemoteScreenshotTimeout: (pending: PendingRemoteScreenshotRecord) => void;
}

type HandledMacBridgeMessageType =
  | 'pong'
  | 'schedule-state'
  | 'schedule-event'
  | 'remote-screenshot-status'
  | 'file-download-chunk'
  | 'file-download-complete'
  | 'file-download-error';

type SpecificBridgeMessage<K extends HandledMacBridgeMessageType> = Extract<
  BridgeServerMessage,
  { type: K }
>;

// @table:protocols dir=resp_in protocol=mac_bridge_server_message module=bridge-transport-table
export const MAC_BRIDGE_SERVER_MESSAGE_PROTOCOL_SPEC = [
  { wireKey: 'connected', canonical: 'session.connected', targetOp: 'handleConnected' },
  { wireKey: 'sessions', canonical: 'catalog.sessions', targetOp: 'handleSessions' },
  { wireKey: 'terminal-buffer-head', canonical: 'buffer.head', targetOp: 'handleBufferHead' },
  { wireKey: 'terminal-buffer', canonical: 'buffer.range', targetOp: 'handleBufferRange' },
  { wireKey: 'output', canonical: 'terminal.output', targetOp: 'handleOutput' },
  { wireKey: 'error', canonical: 'transport.error', targetOp: 'handleError' },
] as const;

export const MAC_BRIDGE_SERVER_MESSAGE_DISPATCH_TABLE: {
  readonly [K in HandledMacBridgeMessageType]: (
    message: SpecificBridgeMessage<K>,
    ctx: MacBridgeServerMessageDispatchContext,
  ) => void;
} = Object.freeze({
  pong: (_message, ctx) => {
    ctx.markPongNow();
  },
  'schedule-state': (message, ctx) => {
    ctx.setScheduleState({
      sessionName: message.payload.sessionName,
      jobs: message.payload.jobs,
      loading: false,
      lastEvent: ctx.getScheduleState().lastEvent,
      error: '',
    });
  },
  'schedule-event': (message, ctx) => {
    ctx.setScheduleState((current) => ({
      ...current,
      sessionName: message.payload.sessionName,
      lastEvent: message.payload,
    }));
  },
  'remote-screenshot-status': (message, ctx) => {
    const payload = message.payload;
    const pending = ctx.pendingRemoteScreenshots.get(payload.requestId);
    pending ? (() => {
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
      payload.phase === 'failed' ? (() => {
        ctx.pendingRemoteScreenshots.delete(payload.requestId);
        ctx.clearRemoteScreenshotTimeout(pending);
        pending.onError(new Error(payload.errorMessage || 'Remote screenshot failed'));
      })() : undefined;
    })() : undefined;
  },
  'file-download-chunk': (message, ctx) => {
    const payload = message.payload;
    const pending = ctx.pendingRemoteScreenshots.get(payload.requestId);
    pending ? (() => {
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
    })() : undefined;
  },
  'file-download-complete': (message, ctx) => {
    const payload = message.payload;
    const pending = ctx.pendingRemoteScreenshots.get(payload.requestId);
    pending ? (() => {
      ctx.pendingRemoteScreenshots.delete(payload.requestId);
      ctx.clearRemoteScreenshotTimeout(pending);
      const ordered: string[] = [];
      for (let index = 0; index < pending.chunks.size; index += 1) {
        const chunk = pending.chunks.get(index);
        chunk ? ordered.push(chunk) : undefined;
      }
      pending.onComplete({
        requestId: payload.requestId,
        fileName: payload.fileName || pending.fileName || `remote-screenshot-${Date.now()}.png`,
        totalBytes: Math.max(0, Math.floor(payload.totalBytes || pending.totalBytes || 0)),
        dataBase64Parts: ordered,
      });
    })() : undefined;
  },
  'file-download-error': (message, ctx) => {
    const payload = message.payload;
    const pending = ctx.pendingRemoteScreenshots.get(payload.requestId);
    pending ? (() => {
      ctx.pendingRemoteScreenshots.delete(payload.requestId);
      ctx.clearRemoteScreenshotTimeout(pending);
      pending.onError(new Error(payload.error || 'File download failed'));
    })() : undefined;
  },
});

export function dispatchMacBridgeServerMessage(
  message: BridgeServerMessage,
  ctx: MacBridgeServerMessageDispatchContext,
): boolean {
  return Object.prototype.hasOwnProperty.call(MAC_BRIDGE_SERVER_MESSAGE_DISPATCH_TABLE, message.type)
    ? (() => {
        const key = message.type as HandledMacBridgeMessageType;
        const handler = MAC_BRIDGE_SERVER_MESSAGE_DISPATCH_TABLE[key] as (
          msg: BridgeServerMessage,
          context: MacBridgeServerMessageDispatchContext,
        ) => void;
        handler(message, ctx);
        return true;
      })()
    : false;
}

export type MacBridgeErrorDisposition = 'fatal-error' | 'business-error' | 'recoverable-error';

export interface MacBridgeErrorRecoveryDecision {
  readonly disposition: MacBridgeErrorDisposition;
  readonly closeSocket: boolean;
  readonly scheduleReconnect: boolean;
  readonly preserveConnectedStatus: boolean;
}

const FATAL_AUTH_ERROR_CODES: ReadonlySet<string> = new Set([
  'unauthorized',
  'forbidden',
  'auth_failed',
]);

const FATAL_SESSION_ERROR_CODES: ReadonlySet<string> = new Set([
  'session_identity_mismatch',
  'tmux_session_unavailable',
  'session_not_found',
]);

const BUSINESS_NON_TRANSPORT_ERROR_CODES: ReadonlySet<string> = new Set([
  'paste_image_failed',
  'herdr_file_transfer_unsupported',
  'paste_image_no_pending',
  'attachment_read_failed',
  'attach_file_failed',
  'attach_file_size_mismatch',
]);

export interface MacBridgeErrorRecoveryRuleRow {
  readonly id: 'auth-failure' | 'session-missing-or-mismatch' | 'business-error' | 'default-recoverable';
  readonly matches: (input: { message: string; code?: string }) => boolean;
  readonly decision: MacBridgeErrorRecoveryDecision;
}

// @table:decisions id=bridge-transport-table.mac_bridge_error_recovery_table module=bridge-transport-table object=MacBridgeTransport
export const MAC_BRIDGE_ERROR_RECOVERY_TABLE: readonly MacBridgeErrorRecoveryRuleRow[] = Object.freeze([
  {
    id: 'auth-failure',
    matches: (input) =>
      Boolean((input.code && FATAL_AUTH_ERROR_CODES.has(input.code)) || isBridgeAuthFailure(input.message, input.code)),
    decision: Object.freeze({
      disposition: 'fatal-error',
      closeSocket: true,
      scheduleReconnect: false,
      preserveConnectedStatus: false,
    }),
  },
  {
    id: 'session-missing-or-mismatch',
    matches: (input) => Boolean(input.code && FATAL_SESSION_ERROR_CODES.has(input.code)),
    decision: Object.freeze({
      disposition: 'fatal-error',
      closeSocket: true,
      scheduleReconnect: false,
      preserveConnectedStatus: false,
    }),
  },
  {
    id: 'business-error',
    matches: (input) => Boolean(input.code && BUSINESS_NON_TRANSPORT_ERROR_CODES.has(input.code)),
    decision: Object.freeze({
      disposition: 'business-error',
      closeSocket: false,
      scheduleReconnect: false,
      preserveConnectedStatus: true,
    }),
  },
  {
    id: 'default-recoverable',
    matches: () => true,
    decision: Object.freeze({
      disposition: 'recoverable-error',
      closeSocket: true,
      scheduleReconnect: true,
      preserveConnectedStatus: false,
    }),
  },
]);

export function resolveMacBridgeErrorRecoveryAction(input: {
  message: string;
  code?: string;
}): MacBridgeErrorRecoveryDecision {
  const matched = MAC_BRIDGE_ERROR_RECOVERY_TABLE.find((row) => row.matches(input));
  return matched ? matched.decision : MAC_BRIDGE_ERROR_RECOVERY_TABLE[3]!.decision;
}

export type MacBridgeHeartbeatAction = 'noop' | 'timeout-reconnect' | 'send-ping';

export interface MacBridgeHeartbeatInput {
  readonly socketOpen: boolean;
  readonly nowMs: number;
  readonly lastPongAtMs: number;
  readonly pongTimeoutMs: number;
}

export interface MacBridgeHeartbeatRuleRow {
  readonly id: 'socket-closed' | 'pong-timeout' | 'send-ping';
  readonly matches: (input: MacBridgeHeartbeatInput) => boolean;
  readonly action: MacBridgeHeartbeatAction;
}

// @table:decisions id=bridge-transport-table.mac_bridge_heartbeat_action_table module=bridge-transport-table object=MacBridgeTransport
export const MAC_BRIDGE_HEARTBEAT_ACTION_TABLE: readonly MacBridgeHeartbeatRuleRow[] = Object.freeze([
  {
    id: 'socket-closed',
    matches: (input) => !input.socketOpen,
    action: 'noop',
  },
  {
    id: 'pong-timeout',
    matches: (input) => input.lastPongAtMs > 0 && input.nowMs - input.lastPongAtMs > input.pongTimeoutMs,
    action: 'timeout-reconnect',
  },
  {
    id: 'send-ping',
    matches: () => true,
    action: 'send-ping',
  },
]);

export function resolveMacBridgeHeartbeatAction(input: MacBridgeHeartbeatInput): MacBridgeHeartbeatAction {
  const matched = MAC_BRIDGE_HEARTBEAT_ACTION_TABLE.find((row) => row.matches(input));
  return matched ? matched.action : 'send-ping';
}

export type MacBridgeInputAction = 'send' | 'reconnect-now' | 'drop';

export interface MacBridgeInputRecoveryInput {
  readonly status: 'idle' | 'connecting' | 'connected' | 'error';
  readonly socketOpen: boolean;
  readonly hasLastConnectArgs: boolean;
  readonly isNonRetryableError: boolean;
  readonly reconnectPending: boolean;
}

export interface MacBridgeInputRecoveryRuleRow {
  readonly id: 'send-live' | 'reconnect-on-error-or-closed' | 'drop';
  readonly matches: (input: MacBridgeInputRecoveryInput) => boolean;
  readonly action: MacBridgeInputAction;
}

// @table:decisions id=bridge-transport-table.mac_bridge_input_recovery_table module=bridge-transport-table object=MacBridgeTransport
export const MAC_BRIDGE_INPUT_RECOVERY_TABLE: readonly MacBridgeInputRecoveryRuleRow[] = Object.freeze([
  {
    id: 'send-live',
    matches: (input) => input.status === 'connected' && input.socketOpen,
    action: 'send',
  },
  {
    id: 'reconnect-on-error-or-closed',
    matches: (input) =>
      input.hasLastConnectArgs
      && !input.isNonRetryableError
      && !input.reconnectPending
      && input.status !== 'connecting'
      && (input.status === 'error' || input.status === 'idle' || !input.socketOpen),
    action: 'reconnect-now',
  },
  {
    id: 'drop',
    matches: () => true,
    action: 'drop',
  },
]);

export function resolveMacBridgeInputAction(input: MacBridgeInputRecoveryInput): MacBridgeInputAction {
  const matched = MAC_BRIDGE_INPUT_RECOVERY_TABLE.find((row) => row.matches(input));
  return matched ? matched.action : 'drop';
}
