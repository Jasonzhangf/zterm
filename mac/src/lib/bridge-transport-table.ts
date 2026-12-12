import type { BridgeServerMessage, SessionScheduleState } from '@zterm/shared';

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
    if (payload.phase === 'failed') {
      ctx.pendingRemoteScreenshots.delete(payload.requestId);
      ctx.clearRemoteScreenshotTimeout(pending);
      pending.onError(new Error(payload.errorMessage || 'Remote screenshot failed'));
    }
  },
  'file-download-chunk': (message, ctx) => {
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
  },
  'file-download-complete': (message, ctx) => {
    const payload = message.payload;
    const pending = ctx.pendingRemoteScreenshots.get(payload.requestId);
    if (!pending) return;
    ctx.pendingRemoteScreenshots.delete(payload.requestId);
    ctx.clearRemoteScreenshotTimeout(pending);
    const ordered: string[] = [];
    for (let index = 0; index < pending.chunks.size; index += 1) {
      const chunk = pending.chunks.get(index);
      if (chunk) ordered.push(chunk);
    }
    pending.onComplete({
      requestId: payload.requestId,
      fileName: payload.fileName || pending.fileName || `remote-screenshot-${Date.now()}.png`,
      totalBytes: Math.max(0, Math.floor(payload.totalBytes || pending.totalBytes || 0)),
      dataBase64Parts: ordered,
    });
  },
  'file-download-error': (message, ctx) => {
    const payload = message.payload;
    const pending = ctx.pendingRemoteScreenshots.get(payload.requestId);
    if (!pending) return;
    ctx.pendingRemoteScreenshots.delete(payload.requestId);
    ctx.clearRemoteScreenshotTimeout(pending);
    pending.onError(new Error(payload.error || 'File download failed'));
  },
});

export function dispatchMacBridgeServerMessage(
  message: BridgeServerMessage,
  ctx: MacBridgeServerMessageDispatchContext,
): boolean {
  if (!Object.prototype.hasOwnProperty.call(MAC_BRIDGE_SERVER_MESSAGE_DISPATCH_TABLE, message.type)) {
    return false;
  }
  const key = message.type as HandledMacBridgeMessageType;
  const handler = MAC_BRIDGE_SERVER_MESSAGE_DISPATCH_TABLE[key] as (
    msg: BridgeServerMessage,
    context: MacBridgeServerMessageDispatchContext,
  ) => void;
  handler(message, ctx);
  return true;
}
