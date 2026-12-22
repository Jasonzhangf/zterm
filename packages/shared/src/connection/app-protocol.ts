// @policy-table
/**
 * zterm `/app` cross-machine messaging wire contract.
 *
 * This module owns the versioned frames, payload validation, limits, stable
 * identifiers, and typed errors. It is pure TypeScript with no file, network,
 * WebSocket, or account-directory dependency.
 */

export const APP_PROTOCOL_VERSION = 1;
export const APP_MAX_MESSAGE_BYTES = 1_048_576;
export const APP_MAX_FILE_BYTES = 268_435_456;
export const APP_FILE_CHUNK_BYTES = 16_384;
export const APP_MAX_SAFE_FILE_NAME_BYTES = 255;
export const APP_MAX_PATH_IDENTITY_BYTES = 191;
export const APP_MAX_INBOX_RECORDS = 512;
export const APP_MAX_INBOX_BYTES = 2 * 1024 * 1024 * 1024;
export const APP_STREAM_OUTBOUND_QUEUE_BYTES = 4 * 1024 * 1024;
export const APP_ACKED_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
export const APP_SERVER_NAME = 'zterm.app';
export const DEFAULT_APP_ID = 'zterm';

export type AppMessageContentType = 'application/json' | 'text/plain';
export type AppMessageDeliveryMode = 'fail_fast' | 'durable_queue';
export type AppRole = 'local' | 'peer';

export type AppErrorCode =
  | 'invalid_version'
  | 'invalid_frame'
  | 'missing_identity'
  | 'unauthorized'
  | 'forbidden_role'
  | 'message_id_conflict'
  | 'message_too_large'
  | 'file_too_large'
  | 'invalid_file_name'
  | 'invalid_chunk'
  | 'chunk_conflict'
  | 'transfer_conflict'
  | 'transfer_incomplete'
  | 'integrity_mismatch'
  | 'inbox_full'
  | 'not_found'
  | 'ambiguous_message_id'
  | 'invalid_state'
  | 'slow_consumer'
  | 'unreachable'
  | 'peer_unreachable'
  | 'target_app_offline'
  | 'ttl_expired'
  | 'auth_invalid'
  | 'result_unknown'
  | 'source_changed'
  | 'storage_error'
  | 'cancelled'
  | 'internal_error';

export class AppProtocolError extends Error {
  readonly code: AppErrorCode;
  readonly stage: string;
  readonly requestId?: string;
  readonly messageId?: string;
  readonly transferId?: string;

  constructor(options: {
    code: AppErrorCode;
    message: string;
    stage: string;
    requestId?: string;
    messageId?: string;
    transferId?: string;
  }) {
    super(options.message);
    this.name = 'AppProtocolError';
    this.code = options.code;
    this.stage = options.stage;
    this.requestId = options.requestId;
    this.messageId = options.messageId;
    this.transferId = options.transferId;
  }
}

export interface AppCapabilities {
  serverName: typeof APP_SERVER_NAME;
  protocolVersion: typeof APP_PROTOCOL_VERSION;
  messages: true;
  files: true;
  durableInbox: true;
  push: true;
  ackStates: ['delivered', 'consumed'];
  resumeFileTransfer: true;
  maxMessageBytes: typeof APP_MAX_MESSAGE_BYTES;
  maxFileBytes: typeof APP_MAX_FILE_BYTES;
  fileChunkBytes: typeof APP_FILE_CHUNK_BYTES;
}

export const APP_CAPABILITIES: AppCapabilities = {
  serverName: APP_SERVER_NAME,
  protocolVersion: APP_PROTOCOL_VERSION,
  messages: true,
  files: true,
  durableInbox: true,
  push: true,
  ackStates: ['delivered', 'consumed'],
  resumeFileTransfer: true,
  maxMessageBytes: APP_MAX_MESSAGE_BYTES,
  maxFileBytes: APP_MAX_FILE_BYTES,
  fileChunkBytes: APP_FILE_CHUNK_BYTES,
};

export interface AppHelloPayload {
  protocolVersion: number;
  requestId: string;
  role: AppRole;
  clientInstanceId: string;
  deviceId: string;
  daemonHostId: string;
  capabilities: Record<string, unknown>;
}

export const APP_TARGET_DIRECT_ENDPOINT_KINDS = ['lan', 'ipv6', 'ipv4', 'tailscale'] as const;
export type AppTargetDirectEndpointKind = (typeof APP_TARGET_DIRECT_ENDPOINT_KINDS)[number];
const APP_TARGET_DIRECT_ENDPOINT_KIND_SET: ReadonlySet<string> = new Set(APP_TARGET_DIRECT_ENDPOINT_KINDS);

export interface AppTargetEndpoint {
  kind?: AppTargetDirectEndpointKind;
  wsUrl: string;
  authToken: string;
}

export interface AppTarget {
  deviceId: string;
  daemonHostId: string;
  wsUrl: string;
  authToken: string;
  endpoints?: AppTargetEndpoint[];
}

export interface AppSendMessagePayload {
  requestId: string;
  messageId: string;
  target?: AppTarget;
  subject: string;
  body: string;
  sourceAppId?: string;
  targetAppId?: string;
  topic?: string;
  contentType?: AppMessageContentType;
  correlationId?: string;
  deliveryMode?: AppMessageDeliveryMode;
  ttlMs?: number;
}

export interface AppFileMetadata {
  transferId: string;
  fileName: string;
  totalBytes: number;
  chunkCount: number;
  sha256: string;
}

export interface AppSendFileStartPayload {
  requestId: string;
  messageId: string;
  target?: AppTarget;
  subject: string;
  file: AppFileMetadata;
}

export interface AppSendFileChunkPayload {
  requestId: string;
  messageId: string;
  transferId: string;
  offset: number;
  chunkIndex: number;
  dataBase64: string;
}

export interface AppSendFileCommitPayload {
  requestId: string;
  messageId: string;
  transferId: string;
}

export interface AppAckPayload {
  requestId: string;
  messageId: string;
  senderDaemonHostId?: string;
}

export interface AppConsumePayload {
  requestId: string;
  messageId: string;
  senderDaemonHostId?: string;
}

export interface AppStatusPayload {
  requestId: string;
  messageId: string;
  senderDaemonHostId?: string;
  remote?: boolean;
  target?: AppTarget;
}

export interface AppPingPayload {
  requestId: string;
  sentAt: number;
}

export type AppClientFrame =
  | { type: 'app-hello'; payload: AppHelloPayload }
  | { type: 'app-send-message'; payload: AppSendMessagePayload }
  | { type: 'app-send-file-start'; payload: AppSendFileStartPayload }
  | { type: 'app-send-file-chunk'; payload: AppSendFileChunkPayload }
  | { type: 'app-send-file-commit'; payload: AppSendFileCommitPayload }
  | { type: 'app-ack'; payload: AppAckPayload }
  | { type: 'app-consume'; payload: AppConsumePayload }
  | { type: 'app-status'; payload: AppStatusPayload }
  | { type: 'app-ping'; payload: AppPingPayload };

export interface AppReadyPayload {
  requestId: string;
  protocolVersion: typeof APP_PROTOCOL_VERSION;
  deviceId: string;
  daemonHostId: string;
  capabilities: AppCapabilities;
}

export const APP_RECORD_STATES = ['received', 'delivered', 'consumed', 'rejected'] as const;
export type AppRecordState = (typeof APP_RECORD_STATES)[number];

export const APP_SEND_STATUSES = [
  'received',
  'delivered',
  'consumed',
  'rejected',
  'resultUnknown',
  'unreachable',
  'receiving',
] as const;
export type AppSendResultStatus = (typeof APP_SEND_STATUSES)[number];

export interface AppInboundMessagePayload {
  messageId: string;
  senderDeviceId: string;
  senderDaemonHostId: string;
  receiverDeviceId: string;
  receiverDaemonHostId: string;
  subject: string;
  body: string;
  sourceAppId?: string;
  targetAppId?: string;
  topic?: string;
  contentType?: AppMessageContentType;
  correlationId?: string;
  deliveryMode?: AppMessageDeliveryMode;
  ttlMs?: number;
  state: AppRecordState;
  receivedAt: string;
}

export interface AppInboundFilePayload {
  messageId: string;
  transferId: string;
  senderDeviceId: string;
  senderDaemonHostId: string;
  receiverDeviceId: string;
  receiverDaemonHostId: string;
  subject: string;
  fileName: string;
  totalBytes: number;
  sha256: string;
  absolutePath: string;
  state: AppRecordState;
  receivedAt: string;
}

export interface AppSendResultPayload {
  requestId: string;
  messageId: string;
  transferId?: string;
  absolutePath?: string;
  status: AppSendResultStatus;
  stage: 'prepared' | 'sent' | 'received' | 'result_unknown';
  persistedOffset?: number;
}

export interface AppStatusResultPayload {
  requestId: string;
  messageId: string;
  found: boolean;
  kind?: 'inbox' | 'outbox';
  senderDaemonHostId?: string;
  targetDaemonHostId?: string;
  state?: AppRecordState;
  transferId?: string;
  absolutePath?: string;
  outboxState?: 'pending' | 'sent' | 'received' | 'result_unknown' | 'failed';
  ambiguous?: boolean;
}

export interface AppConnectionStatePayload {
  requestId: string;
  state: 'connected' | 'disconnected' | 'peer-connected' | 'peer-disconnected';
  daemonHostId?: string;
  code?: number;
  reason?: string;
}

export interface AppErrorPayload {
  requestId?: string;
  messageId?: string;
  transferId?: string;
  code: AppErrorCode;
  stage: string;
  message: string;
}

export interface AppPongPayload {
  requestId: string;
  sentAt: number;
  receivedAt: number;
}

export type AppServerFrame =
  | { type: 'app-ready'; payload: AppReadyPayload }
  | { type: 'app-inbound-message'; payload: AppInboundMessagePayload }
  | { type: 'app-inbound-file'; payload: AppInboundFilePayload }
  | { type: 'app-send-result'; payload: AppSendResultPayload }
  | { type: 'app-status-result'; payload: AppStatusResultPayload }
  | { type: 'app-connection-state'; payload: AppConnectionStatePayload }
  | { type: 'app-error'; payload: AppErrorPayload }
  | { type: 'app-pong'; payload: AppPongPayload };

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function throwInvalidFrame(message: string, stage: string, requestId?: string): never {
  throw new AppProtocolError({ code: 'invalid_frame', message, stage, requestId });
}

function requiredString(value: unknown, field: string, stage: string): string {
  ((typeof value !== 'string' || !value.trim()) ? (() => {
    throwInvalidFrame(`${field} must be a non-empty string`, stage);
  })() : undefined);
  return value;
}

function stringValue(value: unknown, field: string, stage: string): string {
  ((typeof value !== 'string') ? (() => {
    throwInvalidFrame(`${field} must be a string`, stage);
  })() : undefined);
  return value;
}

function requiredInteger(value: unknown, field: string, stage: string, min: number): number {
  ((typeof value !== 'number' || !Number.isInteger(value) || value < min) ? (() => {
    throwInvalidFrame(`${field} must be an integer >= ${min}`, stage);
  })() : undefined);
  return value;
}

function requiredBoolean(value: unknown, field: string, stage: string): boolean {
  ((typeof value !== 'boolean') ? (() => {
    throwInvalidFrame(`${field} must be a boolean`, stage);
  })() : undefined);
  return value;
}

function requiredFiniteNumber(value: unknown, field: string, stage: string): number {
  ((typeof value !== 'number' || !Number.isFinite(value)) ? (() => {
    throwInvalidFrame(`${field} must be a finite number`, stage);
  })() : undefined);
  return value;
}

function optionalIntegerValue(value: unknown, field: string, stage: string, min: number): number | undefined {
  return value === undefined ? undefined : requiredInteger(value, field, stage, min);
}

function optionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value : undefined;
}

function optionalTrimmedString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function optionalStringValue(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

const APP_SEND_STAGES: readonly AppSendResultPayload['stage'][] = [
  'prepared',
  'sent',
  'received',
  'result_unknown',
];
const APP_ERROR_CODES: readonly AppErrorCode[] = [
  'invalid_version',
  'invalid_frame',
  'missing_identity',
  'unauthorized',
  'forbidden_role',
  'message_id_conflict',
  'message_too_large',
  'file_too_large',
  'invalid_file_name',
  'invalid_chunk',
  'chunk_conflict',
  'transfer_conflict',
  'transfer_incomplete',
  'integrity_mismatch',
  'inbox_full',
  'not_found',
  'ambiguous_message_id',
  'invalid_state',
  'slow_consumer',
  'unreachable',
  'result_unknown',
  'source_changed',
  'storage_error',
  'cancelled',
  'internal_error',
];

function oneOf<T extends string>(value: unknown, allowed: readonly T[], field: string, stage: string): T {
  ((typeof value !== 'string' || !(allowed as readonly string[]).includes(value)) ? (() => {
    throwInvalidFrame(`${field} must be one of ${allowed.join(', ')}`, stage);
  })() : undefined);
  return value as T;
}

export function assertAppProtocolVersion(value: unknown): 1 {
return (value !== APP_PROTOCOL_VERSION) ? (() => {
    throw new AppProtocolError({
      code: 'invalid_version',
      message: `unsupported protocol version: ${String(value)}`,
      stage: 'admission',
    });
  })() : (() => {
return APP_PROTOCOL_VERSION as 1;
})();
}

export function validateAppHello(value: unknown): AppHelloPayload {
  ((!isRecord(value)) ? (() => {
    throwInvalidFrame('hello must be an object', 'admission');
  })() : undefined);
  const requestId = requiredString(value.requestId, 'requestId', 'admission');
  const role = value.role;
  ((role !== 'local' && role !== 'peer') ? (() => {
    throwInvalidFrame('role must be local or peer', 'admission', requestId);
  })() : undefined);
  assertAppProtocolVersion(value.protocolVersion);
  return {
    protocolVersion: APP_PROTOCOL_VERSION,
    requestId,
    role,
    clientInstanceId: requiredString(value.clientInstanceId, 'clientInstanceId', 'admission'),
    deviceId: requiredString(value.deviceId, 'deviceId', 'admission'),
    daemonHostId: requiredString(value.daemonHostId, 'daemonHostId', 'admission'),
    capabilities: isRecord(value.capabilities) ? value.capabilities : {},
  };
}

export function validateAppTarget(value: unknown, stage: string): AppTarget {
  ((!isRecord(value)) ? (() => {
    throwInvalidFrame('target must be an object', stage);
  })() : undefined);
  const target: AppTarget = {
    deviceId: requiredString(value.deviceId, 'target.deviceId', stage),
    daemonHostId: requiredString(value.daemonHostId, 'target.daemonHostId', stage),
    wsUrl: requiredString(value.wsUrl, 'target.wsUrl', stage),
    authToken: typeof value.authToken === 'string' ? value.authToken : '',
  };
  ((value.endpoints !== undefined) ? (() => {
    ((!Array.isArray(value.endpoints)) ? (() => {
      throwInvalidFrame('target.endpoints must be an array', stage);
    })() : undefined);
    target.endpoints = value.endpoints.map((endpoint, index) => {
      ((!isRecord(endpoint)) ? (() => {
        throwInvalidFrame(`target.endpoints[${index}] must be an object`, stage);
      })() : undefined);
      const kind = endpoint.kind;
      ((kind !== undefined && (typeof kind !== 'string' || !APP_TARGET_DIRECT_ENDPOINT_KIND_SET.has(kind))) ? (() => {
        throwInvalidFrame(`target.endpoints[${index}].kind must be one of lan, ipv6, ipv4, tailscale`, stage);
      })() : undefined);
      ((typeof endpoint.authToken !== 'string') ? (() => {
        throwInvalidFrame(`target.endpoints[${index}].authToken must be a string`, stage);
      })() : undefined);
      return {
        ...(kind === undefined ? {} : { kind: kind as AppTargetDirectEndpointKind }),
        wsUrl: requiredString(endpoint.wsUrl, `target.endpoints[${index}].wsUrl`, stage),
        authToken: endpoint.authToken,
      };
    });
  })() : undefined);
  return target;
}

function optionalAppTarget(value: unknown, stage: string): AppTarget | undefined {
  return value === undefined ? undefined : validateAppTarget(value, stage);
}

function parseAckOrConsumePayload(payload: Record<string, unknown>, stage: string): AppAckPayload {
  return {
    requestId: requiredString(payload.requestId, 'requestId', stage),
    messageId: requiredString(payload.messageId, 'messageId', stage),
    senderDaemonHostId: optionalString(payload.senderDaemonHostId),
  };
}

function parseInboundCommonFields(payload: Record<string, unknown>) {
  return {
    messageId: requiredString(payload.messageId, 'messageId', 'inbound'),
    senderDeviceId: requiredString(payload.senderDeviceId, 'senderDeviceId', 'inbound'),
    senderDaemonHostId: requiredString(payload.senderDaemonHostId, 'senderDaemonHostId', 'inbound'),
    receiverDeviceId: requiredString(payload.receiverDeviceId, 'receiverDeviceId', 'inbound'),
    receiverDaemonHostId: requiredString(payload.receiverDaemonHostId, 'receiverDaemonHostId', 'inbound'),
    subject: stringValue(payload.subject, 'subject', 'inbound'),
    state: oneOf(payload.state, APP_RECORD_STATES, 'state', 'inbound'),
    receivedAt: requiredString(payload.receivedAt, 'receivedAt', 'inbound'),
  };
}

type AppClientFrameValidatorTable = {
  readonly [K in AppClientFrame['type']]: (
    payload: Record<string, unknown>,
  ) => Extract<AppClientFrame, { type: K }>;
};

const RAW_APP_CLIENT_FRAME_VALIDATOR_TABLE: AppClientFrameValidatorTable = {
  'app-hello': (payload) => ({ type: 'app-hello', payload: validateAppHello(payload) }),
  'app-send-message': (payload) => {
    const body = validateMessageBody(payload.body);
    const sourceAppId = optionalTrimmedString(payload.sourceAppId);
    const targetAppId = optionalTrimmedString(payload.targetAppId);
    const topic = optionalTrimmedString(payload.topic);
    const contentType: AppMessageContentType | undefined =
      payload.contentType === 'application/json' || payload.contentType === 'text/plain'
        ? payload.contentType
        : undefined;
    const correlationId = optionalTrimmedString(payload.correlationId);
    const deliveryMode: AppMessageDeliveryMode | undefined =
      payload.deliveryMode === 'fail_fast' || payload.deliveryMode === 'durable_queue'
        ? payload.deliveryMode
        : undefined;
    const ttlMs = typeof payload.ttlMs === 'number' && Number.isFinite(payload.ttlMs) && payload.ttlMs > 0
      ? Math.floor(payload.ttlMs)
      : undefined;
    return {
      type: 'app-send-message',
      payload: {
        requestId: requiredString(payload.requestId, 'requestId', 'send-message'),
        messageId: requiredString(payload.messageId, 'messageId', 'send-message'),
        subject: requiredString(payload.subject, 'subject', 'send-message'),
        body,
        target: optionalAppTarget(payload.target, 'send-message'),
        ...(sourceAppId ? { sourceAppId } : {}),
        ...(targetAppId ? { targetAppId } : {}),
        ...(topic ? { topic } : {}),
        ...(contentType ? { contentType } : {}),
        ...(correlationId ? { correlationId } : {}),
        ...(deliveryMode ? { deliveryMode } : {}),
        ...(ttlMs ? { ttlMs } : {}),
      },
    };
  },
  'app-send-file-start': (payload) => ({
    type: 'app-send-file-start',
    payload: {
      requestId: requiredString(payload.requestId, 'requestId', 'file-start'),
      messageId: requiredString(payload.messageId, 'messageId', 'file-start'),
      subject: stringValue(payload.subject, 'subject', 'file-start'),
      file: validateAppFileMetadata(payload.file, 'file-start'),
      target: optionalAppTarget(payload.target, 'file-start'),
    },
  }),
  'app-send-file-chunk': (payload) => ({
    type: 'app-send-file-chunk',
    payload: {
      requestId: requiredString(payload.requestId, 'requestId', 'file-chunk'),
      messageId: requiredString(payload.messageId, 'messageId', 'file-chunk'),
      transferId: requiredString(payload.transferId, 'transferId', 'file-chunk'),
      offset: validateOffset(payload.offset, 'file-chunk'),
      chunkIndex: validateChunkIndex(payload.chunkIndex, 'file-chunk'),
      dataBase64: requiredString(payload.dataBase64, 'dataBase64', 'file-chunk'),
    },
  }),
  'app-send-file-commit': (payload) => ({
    type: 'app-send-file-commit',
    payload: {
      requestId: requiredString(payload.requestId, 'requestId', 'file-commit'),
      messageId: requiredString(payload.messageId, 'messageId', 'file-commit'),
      transferId: requiredString(payload.transferId, 'transferId', 'file-commit'),
    },
  }),
  'app-ack': (payload) => ({ type: 'app-ack', payload: parseAckOrConsumePayload(payload, 'ack') }),
  'app-consume': (payload) => ({ type: 'app-consume', payload: parseAckOrConsumePayload(payload, 'consume') }),
  'app-status': (payload) => ({
    type: 'app-status',
    payload: {
      ...parseAckOrConsumePayload(payload, 'status'),
      remote: payload.remote === true,
      target: optionalAppTarget(payload.target, 'status'),
    },
  }),
  'app-ping': (payload) => ({
    type: 'app-ping',
    payload: {
      sentAt: requiredFiniteNumber(payload.sentAt, 'sentAt', 'ping'),
      requestId: requiredString(payload.requestId, 'requestId', 'ping'),
    },
  }),
};

export const APP_CLIENT_FRAME_VALIDATOR_TABLE: AppClientFrameValidatorTable = Object.freeze(
  RAW_APP_CLIENT_FRAME_VALIDATOR_TABLE,
);

export function validateAppClientFrame(value: unknown): AppClientFrame {
  ((!isRecord(value) || typeof value.type !== 'string' || !isRecord(value.payload)) ? (() => {
    throwInvalidFrame('frame must have a type and payload object', 'frame');
  })() : undefined);
  ((!Object.prototype.hasOwnProperty.call(APP_CLIENT_FRAME_VALIDATOR_TABLE, value.type)) ? (() => {
    throwInvalidFrame(`unsupported frame: ${value.type}`, 'frame');
  })() : undefined);
  const validate = APP_CLIENT_FRAME_VALIDATOR_TABLE[value.type as AppClientFrame['type']] as (
    payload: Record<string, unknown>,
  ) => AppClientFrame;
  return validate(value.payload);
}

type AppServerFrameValidatorTable = {
  readonly [K in AppServerFrame['type']]: (
    payload: Record<string, unknown>,
  ) => Extract<AppServerFrame, { type: K }>;
};

const RAW_APP_SERVER_FRAME_VALIDATOR_TABLE: AppServerFrameValidatorTable = {
  'app-ready': (payload) => {
    const requestId = requiredString(payload.requestId, 'requestId', 'ready');
    assertAppProtocolVersion(payload.protocolVersion);
    const deviceId = requiredString(payload.deviceId, 'deviceId', 'ready');
    const daemonHostId = requiredString(payload.daemonHostId, 'daemonHostId', 'ready');
    ((!isRecord(payload.capabilities)) ? (() => {
      throwInvalidFrame('capabilities must be an object', 'ready', requestId);
    })() : undefined);
    return {
      type: 'app-ready',
      payload: {
        requestId,
        protocolVersion: APP_PROTOCOL_VERSION,
        deviceId,
        daemonHostId,
        capabilities: payload.capabilities as unknown as AppCapabilities,
      },
    };
  },
  'app-inbound-message': (payload) => {
    const common = parseInboundCommonFields(payload);
    return {
      type: 'app-inbound-message',
      payload: {
        messageId: common.messageId,
        senderDeviceId: common.senderDeviceId,
        senderDaemonHostId: common.senderDaemonHostId,
        receiverDeviceId: common.receiverDeviceId,
        receiverDaemonHostId: common.receiverDaemonHostId,
        subject: common.subject,
        body: stringValue(payload.body, 'body', 'inbound'),
        state: common.state,
        receivedAt: common.receivedAt,
      },
    };
  },
  'app-inbound-file': (payload) => {
    const { messageId, senderDeviceId, senderDaemonHostId, receiverDeviceId, receiverDaemonHostId, subject, state, receivedAt } =
      parseInboundCommonFields(payload);
    return {
      type: 'app-inbound-file',
      payload: {
        messageId,
        transferId: requiredString(payload.transferId, 'transferId', 'inbound'),
        senderDeviceId,
        senderDaemonHostId,
        receiverDeviceId,
        receiverDaemonHostId,
        subject,
        fileName: validateSafeFileName(payload.fileName, 'inbound'),
        totalBytes: requiredInteger(payload.totalBytes, 'totalBytes', 'inbound', 0),
        sha256: requiredString(payload.sha256, 'sha256', 'inbound'),
        absolutePath: requiredString(payload.absolutePath, 'absolutePath', 'inbound'),
        state,
        receivedAt,
      },
    };
  },
  'app-send-result': (payload) => ({
    type: 'app-send-result',
    payload: {
      requestId: requiredString(payload.requestId, 'requestId', 'send-result'),
      messageId: requiredString(payload.messageId, 'messageId', 'send-result'),
      transferId: optionalStringValue(payload.transferId),
      absolutePath: optionalStringValue(payload.absolutePath),
      status: oneOf(payload.status, APP_SEND_STATUSES, 'status', 'send-result'),
      stage: oneOf(payload.stage, APP_SEND_STAGES, 'stage', 'send-result'),
      persistedOffset: optionalIntegerValue(payload.persistedOffset, 'persistedOffset', 'send-result', 0),
    },
  }),
  'app-status-result': (payload) => ({
    type: 'app-status-result',
    payload: {
      requestId: requiredString(payload.requestId, 'requestId', 'status-result'),
      messageId: requiredString(payload.messageId, 'messageId', 'status-result'),
      found: requiredBoolean(payload.found, 'found', 'status-result'),
      kind: payload.kind === undefined ? undefined : oneOf(payload.kind, ['inbox', 'outbox'] as const, 'kind', 'status-result'),
      senderDaemonHostId: optionalStringValue(payload.senderDaemonHostId),
      targetDaemonHostId: optionalStringValue(payload.targetDaemonHostId),
      state: payload.state === undefined ? undefined : oneOf(payload.state, APP_RECORD_STATES, 'state', 'status-result'),
      transferId: optionalStringValue(payload.transferId),
      absolutePath: optionalStringValue(payload.absolutePath),
      outboxState: payload.outboxState === undefined
        ? undefined
        : oneOf(payload.outboxState, ['pending', 'sent', 'received', 'result_unknown', 'failed'] as const, 'outboxState', 'status-result'),
      ambiguous: payload.ambiguous === undefined ? undefined : requiredBoolean(payload.ambiguous, 'ambiguous', 'status-result'),
    },
  }),
  'app-connection-state': (payload) => ({
    type: 'app-connection-state',
    payload: {
      requestId: requiredString(payload.requestId, 'requestId', 'connection-state'),
      state: oneOf(
        payload.state,
        ['connected', 'disconnected', 'peer-connected', 'peer-disconnected'] as const,
        'state',
        'connection-state',
      ),
      daemonHostId: optionalStringValue(payload.daemonHostId),
      code: optionalIntegerValue(payload.code, 'code', 'connection-state', 1000),
      reason: optionalStringValue(payload.reason),
    },
  }),
  'app-error': (payload) => ({
    type: 'app-error',
    payload: {
      requestId: optionalStringValue(payload.requestId),
      messageId: optionalStringValue(payload.messageId),
      transferId: optionalStringValue(payload.transferId),
      code: oneOf(payload.code, APP_ERROR_CODES, 'code', 'error'),
      stage: stringValue(payload.stage, 'stage', 'error'),
      message: stringValue(payload.message, 'message', 'error'),
    },
  }),
  'app-pong': (payload) => ({
    type: 'app-pong',
    payload: {
      requestId: requiredString(payload.requestId, 'requestId', 'pong'),
      sentAt: requiredFiniteNumber(payload.sentAt, 'sentAt', 'pong'),
      receivedAt: requiredFiniteNumber(payload.receivedAt, 'receivedAt', 'pong'),
    },
  }),
};

export const APP_SERVER_FRAME_VALIDATOR_TABLE: AppServerFrameValidatorTable = Object.freeze(
  RAW_APP_SERVER_FRAME_VALIDATOR_TABLE,
);

export function validateAppServerFrame(value: unknown): AppServerFrame {
  ((!isRecord(value) || typeof value.type !== 'string' || !isRecord(value.payload)) ? (() => {
    throwInvalidFrame('server frame must have a type and payload object', 'frame');
  })() : undefined);
  ((!Object.prototype.hasOwnProperty.call(APP_SERVER_FRAME_VALIDATOR_TABLE, value.type)) ? (() => {
    throwInvalidFrame(`unsupported server frame: ${value.type}`, 'frame');
  })() : undefined);
  const validate = APP_SERVER_FRAME_VALIDATOR_TABLE[value.type as AppServerFrame['type']] as (
    payload: Record<string, unknown>,
  ) => AppServerFrame;
  return validate(value.payload);
}

export function validateMessageBody(value: unknown): string {
((typeof value !== 'string') ? (() => {
    throwInvalidFrame('body must be a string', 'validate');
  })() : undefined);
const bytes = new TextEncoder().encode(value).length;
return (bytes > APP_MAX_MESSAGE_BYTES) ? (() => {
    throw new AppProtocolError({ code: 'message_too_large', message: 'message body exceeds 1 MiB', stage: 'validate' });
  })() : (() => {
return value;
})();
}

export function validateAppFileMetadata(value: unknown, stage: string): AppFileMetadata {
((!isRecord(value)) ? (() => {
    throwInvalidFrame('file metadata must be an object', stage);
  })() : undefined);
const transferId = requiredString(value.transferId, 'transferId', stage);
const fileName = validateSafeFileName(value.fileName, stage);
const totalBytes = requiredInteger(value.totalBytes, 'totalBytes', stage, 0);
const chunkCount = requiredInteger(value.chunkCount, 'chunkCount', stage, 0);
const sha256 = requiredString(value.sha256, 'sha256', stage);
return (totalBytes > APP_MAX_FILE_BYTES) ? (() => {
    throw new AppProtocolError({ code: 'file_too_large', message: 'file exceeds 256 MiB', stage, transferId });
  })() : (() => {
const expectedChunks = computeAppChunkCount(totalBytes);
return (chunkCount !== expectedChunks) ? (() => {
    throw new AppProtocolError({
      code: 'invalid_frame',
      message: `chunkCount ${chunkCount} does not match ${expectedChunks} for ${totalBytes} bytes`,
      stage,
      transferId,
    });
  })() : (!/^[0-9a-f]{64}$/.test(sha256)) ? (() => {
    throw new AppProtocolError({ code: 'invalid_frame', message: 'sha256 must be a 64 hex digest', stage, transferId });
  })() : (() => {
return { transferId, fileName, totalBytes, chunkCount, sha256 };
})();
})();
}

export function computeAppChunkCount(totalBytes: number): number {
  return totalBytes <= 0 ? 0 : Math.ceil(totalBytes / APP_FILE_CHUNK_BYTES);
}

export function validateSafeFileName(value: unknown, stage: string): string {
return (typeof value !== 'string') ? (() => {
    throw new AppProtocolError({ code: 'invalid_file_name', message: 'fileName must be a string', stage });
  })() : (value.length === 0 || value === '.' || value === '..') ? (() => {
    throw new AppProtocolError({ code: 'invalid_file_name', message: 'fileName is not a valid basename', stage });
  })() : (value.includes('/') || value.includes('\\') || value.includes('\0')) ? (() => {
    throw new AppProtocolError({ code: 'invalid_file_name', message: 'fileName must be a single basename', stage });
  })() : (() => {
const bytes = new TextEncoder().encode(value).length;
return (bytes > APP_MAX_SAFE_FILE_NAME_BYTES) ? (() => {
    throw new AppProtocolError({ code: 'invalid_file_name', message: 'fileName exceeds 255 UTF-8 bytes', stage });
  })() : (() => {
return value;
})();
})();
}

export function validateChunkIndex(value: unknown, stage: string): number {
  return requiredInteger(value, 'chunkIndex', stage, 0);
}

export function validateOffset(value: unknown, stage: string): number {
  return requiredInteger(value, 'offset', stage, 0);
}

export function encodeAppPathSegment(value: string): string {
  ((value.length === 0) ? (() => {
    throwInvalidFrame('identity segment is empty', 'storage');
  })() : undefined);
  const bytes = new TextEncoder().encode(value);
  ((bytes.length > APP_MAX_PATH_IDENTITY_BYTES) ? (() => {
    throwInvalidFrame('identity segment exceeds 191 UTF-8 bytes', 'storage');
  })() : undefined);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  const base64 = (globalThis as unknown as { btoa?: (input: string) => string }).btoa?.(binary)
    ?? Buffer.from(bytes).toString('base64');
  return base64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

export function decodeAppPathSegment(value: string): string {
  const normalized = value.replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, '=');
  const binary = (globalThis as unknown as { atob?: (input: string) => string }).atob?.(padded)
    ?? Buffer.from(padded, 'base64').toString('binary');
  const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

export function appErrorPayload(options: {
  code: AppErrorCode;
  stage: string;
  message: string;
  requestId?: string;
  messageId?: string;
  transferId?: string;
}): AppErrorPayload {
  return {
    requestId: options.requestId,
    messageId: options.messageId,
    transferId: options.transferId,
    code: options.code,
    stage: options.stage,
    message: options.message,
  };
}
