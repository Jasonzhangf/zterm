import { MAC_BRIDGE_SERVER_MESSAGE_PROTOCOL_SPEC } from './bridge-transport-table.tables.generated';
// @policy-table
import { isBridgeAuthFailure, type BridgeServerMessage, type SessionScheduleState } from '@zterm/shared';
import { evalV3ChipCold } from '@zterm/shared/chips/v3-chip-wasm';
import { handleFileDownloadChunk, handleFileDownloadComplete, handleFileDownloadError, handleRemoteScreenshotStatus } from './mac-bridge-screenshot-dispatch';

function evalMacOps<TRes>(req: Record<string, unknown>): TRes {
  return evalV3ChipCold<Record<string, unknown>, TRes>('mac_ops_eval', req);
}

interface ScreenshotStatusCb {
  (status: { phase: string; fileName?: string; totalBytes?: number; errorMessage?: string }): void;
}
interface ScreenshotChunkCb {
  (chunk: { requestId: string; fileName?: string; chunkIndex: number; dataBase64: string; totalChunks: number }): void;
}
interface ScreenshotCompleteCb {
  (result: { requestId: string; fileName: string; totalBytes: number; dataBase64Parts: string[] }): void;
}
interface ScreenshotErrorCb {
  (error: Error): void;
}

export interface PendingRemoteScreenshotRecord {
  fileName: string;
  chunks: Map<number, string>;
  totalBytes: number;
  phase: string;
  timeoutId: ReturnType<typeof setTimeout> | null;
  onStatus: ScreenshotStatusCb;
  onChunk: ScreenshotChunkCb;
  onComplete: ScreenshotCompleteCb;
  onError: ScreenshotErrorCb;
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

interface SiblingRuleMatchFn {
  (server: SavedBridgeServerEntryLike, query: SiblingServerQueryContext): boolean;
}

export interface SiblingServerMatchRuleRow {
  readonly id: 'daemonHostId' | 'relayHostId' | 'targetHost' | 'hostName';
  readonly matches: SiblingRuleMatchFn;
}

function matchByDaemonHostId(s: SavedBridgeServerEntryLike, q: SiblingServerQueryContext): boolean {
  return Boolean(q.daemonHostId && s.relayHostId === q.daemonHostId);
}
function matchByRelayHostId(s: SavedBridgeServerEntryLike, q: SiblingServerQueryContext): boolean {
  return Boolean(q.relayHostId && s.relayHostId === q.relayHostId);
}
function matchByTargetHost(s: SavedBridgeServerEntryLike, q: SiblingServerQueryContext): boolean {
  return Boolean(q.bridgeHost && s.targetHost === q.bridgeHost);
}
function matchByHostName(s: SavedBridgeServerEntryLike, q: SiblingServerQueryContext): boolean {
  return Boolean(q.hostNameLower && s.name.trim().toLowerCase() === q.hostNameLower);
}

export const BRIDGE_SIBLING_SERVER_MATCH_TABLE: readonly SiblingServerMatchRuleRow[] = Object.freeze([
  { id: 'daemonHostId', matches: matchByDaemonHostId },
  { id: 'relayHostId', matches: matchByRelayHostId },
  { id: 'targetHost', matches: matchByTargetHost },
  { id: 'hostName', matches: matchByHostName },
]);

export function findMatchingSiblingBridgeServer<T extends SavedBridgeServerEntryLike>(
  servers: readonly T[],
  query: SiblingServerQueryContext,
): T | undefined {
  function pickServer(found: T | undefined, server: T): T | undefined {
    const matches = evalMacOps<{ matches: boolean }>({
      op: 'match-sibling-server',
      serverName: server.name,
      serverTargetHost: server.targetHost ?? null,
      serverRelayHostId: server.relayHostId ?? null,
      queryDaemonHostId: query.daemonHostId ?? null,
      queryRelayHostId: query.relayHostId ?? null,
      queryBridgeHost: query.bridgeHost,
      queryHostNameLower: query.hostNameLower,
    }).matches;
    return found ?? ((matches && server) || undefined);
  }
  return servers.reduce(pickServer, undefined);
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

export function isBridgeFileTransferMessageType(messageType: string): boolean {
  return evalMacOps<{ isFileTransfer: boolean }>({
    op: 'is-file-transfer-msg',
    messageType,
  }).isFileTransfer;
}

interface VoidNoArgFn {
  (): void;
}
interface GetScheduleStateFn {
  (): SessionScheduleState;
}
interface ScheduleStateUpdater {
  (current: SessionScheduleState): SessionScheduleState;
}
interface SetScheduleStateFn {
  (next: SessionScheduleState | ScheduleStateUpdater): void;
}
interface ArmScreenshotTimeoutFn {
  (requestId: string): void;
}
interface ClearScreenshotTimeoutFn {
  (pending: PendingRemoteScreenshotRecord): void;
}

export interface MacBridgeServerMessageDispatchContext {
  readonly markPongNow: VoidNoArgFn;
  readonly getScheduleState: GetScheduleStateFn;
  readonly setScheduleState: SetScheduleStateFn;
  readonly pendingRemoteScreenshots: Map<string, PendingRemoteScreenshotRecord>;
  readonly armRemoteScreenshotTimeout: ArmScreenshotTimeoutFn;
  readonly clearRemoteScreenshotTimeout: ClearScreenshotTimeoutFn;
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

interface BridgeMessageHandler<K extends HandledMacBridgeMessageType> {
  (message: SpecificBridgeMessage<K>, ctx: MacBridgeServerMessageDispatchContext): void;
}

interface AnyBridgeMessageHandler {
  (msg: BridgeServerMessage, context: MacBridgeServerMessageDispatchContext): void;
}

function handlePong(_message: SpecificBridgeMessage<'pong'>, ctx: MacBridgeServerMessageDispatchContext): void {
  ctx.markPongNow();
}

function handleScheduleState(
  message: SpecificBridgeMessage<'schedule-state'>,
  ctx: MacBridgeServerMessageDispatchContext,
): void {
  ctx.setScheduleState({
    sessionName: message.payload.sessionName,
    jobs: message.payload.jobs,
    loading: false,
    lastEvent: ctx.getScheduleState().lastEvent,
    error: '',
  });
}

function handleScheduleEvent(
  message: SpecificBridgeMessage<'schedule-event'>,
  ctx: MacBridgeServerMessageDispatchContext,
): void {
  function applyEvent(current: SessionScheduleState): SessionScheduleState {
    return {
      ...current,
      sessionName: message.payload.sessionName,
      lastEvent: message.payload,
    };
  }
  ctx.setScheduleState(applyEvent);
}

export const MAC_BRIDGE_SERVER_MESSAGE_DISPATCH_TABLE: {
  readonly [K in HandledMacBridgeMessageType]: BridgeMessageHandler<K>;
} = Object.freeze({
  pong: handlePong,
  'schedule-state': handleScheduleState,
  'schedule-event': handleScheduleEvent,
  'remote-screenshot-status': handleRemoteScreenshotStatus,
  'file-download-chunk': handleFileDownloadChunk,
  'file-download-complete': handleFileDownloadComplete,
  'file-download-error': handleFileDownloadError,
});

export function dispatchMacBridgeServerMessage(
  message: BridgeServerMessage,
  ctx: MacBridgeServerMessageDispatchContext,
): boolean {
  const known = evalMacOps<{ isDispatch: boolean }>({
    op: 'is-dispatch-msg',
    messageType: message.type,
  }).isDispatch;
  function invoke(): boolean {
    const key = message.type as HandledMacBridgeMessageType;
    const handler = MAC_BRIDGE_SERVER_MESSAGE_DISPATCH_TABLE[key] as AnyBridgeMessageHandler;
    handler(message, ctx);
    return true;
  }
  return known && invoke();
}

export type MacBridgeErrorDisposition = 'fatal-error' | 'business-error' | 'recoverable-error';

export interface MacBridgeErrorRecoveryDecision {
  readonly disposition: MacBridgeErrorDisposition;
  readonly closeSocket: boolean;
  readonly scheduleReconnect: boolean;
  readonly preserveConnectedStatus: boolean;
}

interface ErrorMatchFn {
  (input: { message: string; code?: string }): boolean;
}

export interface MacBridgeErrorRecoveryRuleRow {
  readonly id: 'auth-failure' | 'session-missing-or-mismatch' | 'business-error' | 'default-recoverable';
  readonly matches: ErrorMatchFn;
  readonly decision: MacBridgeErrorRecoveryDecision;
}

function queryErrorRecovery(input: { message: string; code?: string }): MacBridgeErrorRecoveryDecision {
  return evalMacOps<MacBridgeErrorRecoveryDecision>({
    op: 'bridge-error-recovery',
    code: input.code ?? null,
    isAuthFailureHint: isBridgeAuthFailure(input.message, input.code),
  });
}

function isAuthErrorMatch(input: { message: string; code?: string }): boolean {
  return queryErrorRecovery(input).disposition === 'fatal-error' && isBridgeAuthFailure(input.message, input.code);
}
function isFatalSessionErrorMatch(input: { message: string; code?: string }): boolean {
  const d = queryErrorRecovery(input);
  return d.disposition === 'fatal-error' && !isBridgeAuthFailure(input.message, input.code);
}
function isBusinessErrorMatch(input: { message: string; code?: string }): boolean {
  return queryErrorRecovery(input).disposition === 'business-error';
}
function alwaysMatch(): boolean {
  return true;
}

// @table:decisions id=bridge-transport-table.mac_bridge_error_recovery_table module=bridge-transport-table object=ConnectionRoute
export const MAC_BRIDGE_ERROR_RECOVERY_TABLE: readonly MacBridgeErrorRecoveryRuleRow[] = Object.freeze([
  { id: 'auth-failure', matches: isAuthErrorMatch, decision: Object.freeze({ disposition: 'fatal-error', closeSocket: true, scheduleReconnect: false, preserveConnectedStatus: false }) },
  { id: 'session-missing-or-mismatch', matches: isFatalSessionErrorMatch, decision: Object.freeze({ disposition: 'fatal-error', closeSocket: true, scheduleReconnect: false, preserveConnectedStatus: false }) },
  { id: 'business-error', matches: isBusinessErrorMatch, decision: Object.freeze({ disposition: 'business-error', closeSocket: false, scheduleReconnect: false, preserveConnectedStatus: true }) },
  { id: 'default-recoverable', matches: alwaysMatch, decision: Object.freeze({ disposition: 'recoverable-error', closeSocket: true, scheduleReconnect: true, preserveConnectedStatus: false }) },
]);

export function resolveMacBridgeErrorRecoveryAction(input: {
  message: string;
  code?: string;
}): MacBridgeErrorRecoveryDecision {
  return queryErrorRecovery(input);
}

export type MacBridgeHeartbeatAction = 'noop' | 'timeout-reconnect' | 'send-ping';

export interface MacBridgeHeartbeatInput {
  readonly socketOpen: boolean;
  readonly nowMs: number;
  readonly lastPongAtMs: number;
  readonly pongTimeoutMs: number;
}

interface HeartbeatMatchFn {
  (input: MacBridgeHeartbeatInput): boolean;
}

export interface MacBridgeHeartbeatRuleRow {
  readonly id: 'socket-closed' | 'pong-timeout' | 'send-ping';
  readonly matches: HeartbeatMatchFn;
  readonly action: MacBridgeHeartbeatAction;
}

function isSocketClosed(input: MacBridgeHeartbeatInput): boolean {
  return resolveMacBridgeHeartbeatAction(input) === 'noop';
}
function isPongTimeout(input: MacBridgeHeartbeatInput): boolean {
  return resolveMacBridgeHeartbeatAction(input) === 'timeout-reconnect';
}

// @table:decisions id=bridge-transport-table.mac_bridge_heartbeat_action_table module=bridge-transport-table object=ConnectionRoute
export const MAC_BRIDGE_HEARTBEAT_ACTION_TABLE: readonly MacBridgeHeartbeatRuleRow[] = Object.freeze([
  { id: 'socket-closed', matches: isSocketClosed, action: 'noop' },
  { id: 'pong-timeout', matches: isPongTimeout, action: 'timeout-reconnect' },
  { id: 'send-ping', matches: alwaysMatch, action: 'send-ping' },
]);

export function resolveMacBridgeHeartbeatAction(input: MacBridgeHeartbeatInput): MacBridgeHeartbeatAction {
  return evalMacOps<{ action: MacBridgeHeartbeatAction }>({
    op: 'bridge-heartbeat-action',
    ...input,
  }).action;
}

export type MacBridgeInputAction = 'send' | 'reconnect-now' | 'drop';

export interface MacBridgeInputRecoveryInput {
  readonly status: 'idle' | 'connecting' | 'connected' | 'error';
  readonly socketOpen: boolean;
  readonly hasLastConnectArgs: boolean;
  readonly isNonRetryableError: boolean;
  readonly reconnectPending: boolean;
}

interface InputRecoveryMatchFn {
  (input: MacBridgeInputRecoveryInput): boolean;
}

export interface MacBridgeInputRecoveryRuleRow {
  readonly id: 'send-live' | 'reconnect-on-error-or-closed' | 'drop';
  readonly matches: InputRecoveryMatchFn;
  readonly action: MacBridgeInputAction;
}

function isInputSendLive(input: MacBridgeInputRecoveryInput): boolean {
  return resolveMacBridgeInputAction(input) === 'send';
}
function isInputReconnect(input: MacBridgeInputRecoveryInput): boolean {
  return resolveMacBridgeInputAction(input) === 'reconnect-now';
}

// @table:decisions id=bridge-transport-table.mac_bridge_input_recovery_table module=bridge-transport-table object=ConnectionRoute
export const MAC_BRIDGE_INPUT_RECOVERY_TABLE: readonly MacBridgeInputRecoveryRuleRow[] = Object.freeze([
  { id: 'send-live', matches: isInputSendLive, action: 'send' },
  { id: 'reconnect-on-error-or-closed', matches: isInputReconnect, action: 'reconnect-now' },
  { id: 'drop', matches: alwaysMatch, action: 'drop' },
]);

export function resolveMacBridgeInputAction(input: MacBridgeInputRecoveryInput): MacBridgeInputAction {
  const { status, socketOpen, hasLastConnectArgs, isNonRetryableError, reconnectPending } = input;
  return evalMacOps<{ action: MacBridgeInputAction }>({
    op: 'bridge-input-action',
    status,
    socketOpen,
    hasLastConnectArgs,
    isNonRetryable: isNonRetryableError,
    reconnectPending,
  }).action;
}

export { MAC_BRIDGE_SERVER_MESSAGE_PROTOCOL_SPEC };
