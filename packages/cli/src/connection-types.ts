import type { AuthenticatedAccount } from './account-client.js';
import type {
  RelayAccountDirectory,
  RelayDirectoryDaemon,
  RelayDirectoryDevice,
} from '../../shared/src/connection/relay-directory.js';
import type { TerminalWidthMode } from '../../shared/src/connection/bridge-settings.js';
import { DEFAULT_BRIDGE_PORT } from '../../shared/src/connection/mobile-config.js';
import type { TraversalRouteHealthScope } from '../../shared/src/connection/traversal/route-health-cache.js';
import type {
  AttemptFailure,
  AttemptId,
  InitialAttemptControl,
  InitialAttemptEvent,
  InitialAttemptPort,
  TraversalRtcIceTransportPolicy,
  TraversalSettingsSource,
  TraversalTargetSource,
  TraversalTimerHandle,
  TraversalDiagnostics,
} from '../../shared/src/connection/traversal/types.js';
import {
  buildTerminalMuxChannelBinary,
  buildTerminalMuxChannelMessage,
  buildTerminalMuxChannelOpen,
  buildTerminalMuxHello,
  buildTerminalMuxTargetMessage,
  isTerminalMuxServerFrame,
  classifyTerminalMuxClientFrameLane,
  type TerminalBackendKind,
  type TerminalInputAckPayload,
  type TerminalMuxChannelClientMessage,
  type TerminalMuxChannelServerMessage,
  type TerminalMuxCapabilities,
  type TerminalMuxClientFrame,
  type TerminalMuxServerFrame,
  type TerminalMuxTargetClientMessage,
  type TerminalSessionCatalogEntry,
  type TerminalSessionCapabilitiesPayload,
  type TerminalSnapshotRequestPayload,
  type TerminalSnapshotResultPayload,
} from '../../shared/src/connection/protocol.js';


export type SessionConnectionFrame = TerminalMuxClientFrame | TerminalMuxServerFrame;

export type SessionConnectionState =
  | 'idle'
  | 'socket-connecting'
  | 'mux-hello'
  | 'awaiting-mux-ready'
  | 'ready'
  | 'closing'
  | 'closed'
  | 'failed';

export type SessionConnectionStage =
  | 'resolution'
  | 'socket-connect'
  | 'mux-ready'
  | 'list-sessions'
  | 'create-session'
  | 'update-session-ttl'
  | 'rename-session'
  | 'kill-session'
  | 'snapshot'
  | 'channel-open'
  | 'channel-send'
  | 'closed';

export type SessionConnectionErrorCode =
  | 'invalid_context'
  | 'invalid_input'
  | 'auth_failed'
  | 'socket_error'
  | 'service_error'
  | 'unknown_failure'
  | 'protocol_error'
  | 'handshake_timeout'
  | 'server_error'
  | 'timeout'
  | 'cancelled'
  | 'socket_closed'
  | 'identity_mismatch'
  | 'channel_closed'
  | 'send_failed'
  | 'closed';

export function asNonEmptyString(value: unknown) {
  return typeof value === 'string' && value.trim() ? value.trim() : '';
}

export class SessionConnectionError extends Error {
  readonly stage: SessionConnectionStage;
  readonly code: SessionConnectionErrorCode;
  readonly serverCode?: string;
  readonly requestId?: string;
  readonly channelId?: string;

  constructor(
    message: string,
    options: {
      stage: SessionConnectionStage;
      code: SessionConnectionErrorCode;
      serverCode?: string;
      requestId?: string;
      channelId?: string;
      cause?: unknown;
    },
  ) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'SessionConnectionError';
    this.stage = options.stage;
    this.code = options.code;
    this.serverCode = asNonEmptyString(options.serverCode) || undefined;
    this.requestId = options.requestId;
    this.channelId = options.channelId;
  }
}

export interface SessionConnectionServer {
  deviceId: string;
  daemonHostId: string;
}

export interface SessionConnectionRouteContext {
  device: RelayDirectoryDevice;
  daemon: RelayDirectoryDaemon;
  target: TraversalTargetSource;
  settings: TraversalSettingsSource;
  routeHealthScope: TraversalRouteHealthScope;
}

export interface SessionConnectionTraversalSocket extends InitialAttemptControl {
  onclose: ((event?: { code?: number; reason?: string }) => void) | null;
  send(data: string | ArrayBuffer, lane?: 'control' | 'bulk'): void;
  close(code?: number, reason?: string): void;
  getDiagnostics(): TraversalDiagnostics;
  enableBulkChannel?(): boolean;
  bufferedAmountForLane?(lane: 'control' | 'bulk'): number;
}

export interface SessionConnectionTraversalOptions {
  autoReconnect: false;
  requireOpenConfirmation: true;
  routeHealthScope: TraversalRouteHealthScope;
  candidateScope: 'bound-initial';
  initialAttemptPort: InitialAttemptPort;
}

export interface SessionConnectionTraversalFactory {
  createSocket(
    target: TraversalTargetSource,
    settings: TraversalSettingsSource,
    options: SessionConnectionTraversalOptions,
  ): SessionConnectionTraversalSocket;
}

export interface SessionConnectionTimerPort {
  setTimeout(callback: () => void, delayMs: number): TraversalTimerHandle;
  clearTimeout(handle: TraversalTimerHandle): void;
}

export interface SessionConnectionOptions {
  account: AuthenticatedAccount;
  server: SessionConnectionServer;
  routeHealthScope: TraversalRouteHealthScope;
  traversalFactory: SessionConnectionTraversalFactory;
  clientInstanceId: string;
  rtcIceTransportPolicy?: TraversalRtcIceTransportPolicy;
  requestTimeoutMs?: number;
  handshakeTimeoutMs?: number;
  timers?: SessionConnectionTimerPort;
}

export interface SessionConnectionRouteOptions {
  rtcIceTransportPolicy?: TraversalRtcIceTransportPolicy;
}

export interface SessionListResult {
  sessions: string[];
  sessionCatalog?: TerminalSessionCatalogEntry[];
}

export interface SessionSnapshotInput {
  backend: TerminalBackendKind;
  stableId: string;
  maxLines: number;
}

export interface SessionOpenExistingInput {
  sessionName: string;
  backend: TerminalBackendKind;
  stableId: string;
  cols?: number;
  rows?: number;
  widthMode?: TerminalWidthMode;
  autoCommand?: string;
  bodySubscribed?: boolean;
}

export interface SessionChannel {
  readonly id: string;
  readonly sessionName: string;
  readonly stableId: string;
  readonly capabilities?: TerminalSessionCapabilitiesPayload;
  send(message: TerminalMuxChannelClientMessage): void;
  sendBinary(dataBase64: string): void;
  close(reason?: string): void;
}

export type SessionConnectionEvent =
  | { type: 'state'; state: SessionConnectionState }
  | {
      type: 'ready';
      daemonHostId?: string;
      capabilities: TerminalMuxCapabilities;
    }
  | { type: 'target-message'; requestId?: string; message: Extract<
      TerminalMuxServerFrame,
      { type: 'mux-target-message' }
    >['payload']['message'] }
  | {
      type: 'channel-opened';
      channelId: string;
      sessionName: string;
      stableId: string;
      capabilities?: TerminalSessionCapabilitiesPayload;
    }
  | {
      type: 'channel-message';
      channelId: string;
      message: TerminalMuxChannelServerMessage;
    }
  | {
      type: 'channel-binary';
      channelId: string;
      dataBase64: string;
    }
  | {
      type: 'input-ack';
      channelId: string;
      payload: TerminalInputAckPayload;
    }
  | {
      type: 'channel-closed';
      channelId: string;
      reason: string;
      code?: string;
    }
  | { type: 'closed'; reason: string }
  | { type: 'error'; error: SessionConnectionError };

export interface PendingTargetRequest {
  kind: 'list-sessions' | 'create-session' | 'update-session-ttl' | 'rename-session' | 'kill-session' | 'snapshot';
  stage: 'list-sessions' | 'create-session' | 'update-session-ttl' | 'rename-session' | 'kill-session' | 'snapshot';
  expectedStableId?: string;
  expectedBackend?: TerminalBackendKind;
  timer: TraversalTimerHandle;
  signal?: AbortSignal;
  abortListener?: () => void;
  resolve(payload: SessionListResult | TerminalSnapshotResultPayload): void;
  reject(error: SessionConnectionError): void;
}

export interface PendingChannelOpen {
  channelId: string;
  sessionName: string;
  expectedStableId: string;
  timer: TraversalTimerHandle;
  signal?: AbortSignal;
  abortListener?: () => void;
  resolve(channel: SessionChannel): void;
  reject(error: SessionConnectionError): void;
}

