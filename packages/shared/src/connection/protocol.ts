import type {
  BufferHeadPayload,
  BufferSyncRequestPayload,
  TerminalBufferPayload,
} from './types';
import type { ScheduleErrorPayload, ScheduleEventPayload, ScheduleJobDraft, ScheduleStatePayload } from '../schedule/types';
import type { TerminalWidthMode } from './bridge-settings';

import type {
  FileCreateDirectoryRequestPayload,
  FileListRequestPayload,
  FileListResponsePayload,
  FileListErrorPayload,
  FileDownloadRequestPayload,
  FileUploadStartPayload,
  FileUploadChunkPayload,
  FileUploadEndPayload,
  FileUploadProgressPayload,
  FileUploadCompletePayload,
  FileUploadErrorPayload,
  RemoteScreenshotRequestPayload,
  RemoteScreenshotStatusPayload,
  FileDownloadChunkPayload,
  FileDownloadCompletePayload,
  FileDownloadErrorPayload,
  PasteImageStartPayload,
  PasteImagePayload,
  AttachFileStartPayload,
  PasteImageFromUploadPayload,
  AttachmentAssetRequestPayload,
  AttachmentReceiptPayload,
  AttachmentAssetDataPayload,
  PendingAttachmentsPayload,
  AttachmentHistoryPayload,
} from './file-transfer-protocol';
import type {
  RemoteWindowStreamRequestPayload,
  RemoteWindowBrowserUserAgentRequestPayload,
  RemoteWindowBrowserUserAgentResultPayload,
  RemoteWindowStreamTargetsResponsePayload,
  RemoteWindowStreamErrorPayload,
  RemoteWindowStreamStartRequestPayload,
  RemoteWindowStreamStartRequestV2Payload,
  RemoteWindowStreamUpdateFocusRequestPayload,
  RemoteWindowStreamFocusResultPayload,
  RemoteWindowStreamStartedPayload,
  RemoteWindowStreamStartedOfferV2Payload,
  RemoteWindowStreamAnswerV2Payload,
  RemoteWindowStreamIceCandidatePayload,
  RemoteWindowStreamStatusPayload,
  RemoteWindowStreamStopRequestPayload,
  RemoteWindowCloseRequestPayload,
  RemoteWindowCloseResultPayload,
  RemoteWindowStreamQualityRequestPayload,
  RemoteWindowStreamQualityResultPayload,
  RemoteWindowInputEventPayload,
  RemoteWindowInputDeliveryControl,
  RemoteWindowInputAckControl,
  RemoteWindowInputResultPayload,
} from './remote-window-protocol';

export * from './file-transfer-protocol';
export * from './remote-window-protocol';

export interface TerminalReliableInputPayload {
  version: 1;
  seq: string;
  data: string;
  sentAt: number;
  attempt: number;
}

export interface TerminalInputAckPayload {
  version: 1;
  seq: string;
  accepted: boolean;
  bytes: number;
  error?: string;
}

export interface TerminalSessionCapabilitiesPayload {
  reliableInput?: {
    version: 1;
  };
}

export interface HostConfigMessage {
  /**
   * Client-generated one-shot request identity for the control -> session attach handshake.
   * It exists only so the client can match `session-ticket` / `session-open-failed` replies
   * back to its local open intent. It is not daemon-owned business truth.
   */
  openRequestId: string;
  /**
   * Legacy client-owned session identity kept only for wire compatibility with
   * pre-openRequestId clients. Daemon must not promote it into daemon-owned
   * business truth.
   */
  clientSessionId?: string;
  /**
   * One-shot attach proof for the second phase of the transport handshake.
   * It is opaque wire material, not daemon-owned business truth.
   */
  sessionTransportToken?: string;
  sessionName: string;
  backend?: TerminalBackendKind;
  cols?: number;
  rows?: number;
  widthMode?: TerminalWidthMode;
  autoCommand?: string;
}


export type BridgeClientMessage =
  | { type: 'session-open'; payload: HostConfigMessage }
  | { type: 'connect'; payload: HostConfigMessage }
  | { type: 'resize'; payload: { cols?: number; rows?: number; widthMode?: TerminalWidthMode } }
  | {
      type: 'body-subscription';
      // Optional geometry carries the subscriber's current `adaptive-phone`
      // request so a false->true reattach can restore tmux width ownership.
      // It is per-message request metadata; the daemon must not store it as
      // long-lived session/mirror truth.
      payload: {
        version: 1;
        subscribed: boolean;
        cols?: number;
        rows?: number;
        widthMode?: TerminalWidthMode;
      };
    }
  | { type: 'buffer-head-request' }
  | { type: 'buffer-sync-request'; payload: BufferSyncRequestPayload }
  | { type: 'list-sessions'; payload?: { terminalBackend?: TerminalSessionBackendKind } }
  | { type: 'terminal-snapshot-request'; payload: TerminalSnapshotRequestPayload }
  | { type: 'schedule-list'; payload: { sessionName: string; idempotencyKey?: string } }
  | { type: 'schedule-upsert'; payload: { job: ScheduleJobDraft; idempotencyKey?: string } }
  | { type: 'schedule-delete'; payload: { jobId: string; idempotencyKey?: string } }
  | { type: 'schedule-toggle'; payload: { jobId: string; enabled: boolean; idempotencyKey?: string } }
  | { type: 'schedule-run-now'; payload: { jobId: string; idempotencyKey?: string } }
  | { type: 'tmux-create-session'; payload: { sessionName: string; cwd?: string; idempotencyKey?: string } }
  | { type: 'tmux-rename-session'; payload: { sessionName: string; nextSessionName: string; idempotencyKey?: string } }
  | { type: 'tmux-kill-session'; payload: { sessionName: string; idempotencyKey?: string } }
  | { type: 'input'; payload: string | TerminalReliableInputPayload }
  | { type: 'paste-image-start'; payload: PasteImageStartPayload }
  | { type: 'paste-image'; payload: PasteImagePayload }
  | { type: 'paste-image-from-upload'; payload: PasteImageFromUploadPayload }
  | { type: 'attach-file-start'; payload: AttachFileStartPayload }
  | { type: 'remote-screenshot-request'; payload: RemoteScreenshotRequestPayload }
  | { type: 'remote-window-targets-request'; payload: RemoteWindowStreamRequestPayload }
  | { type: 'remote-window-browser-user-agent-request'; payload: RemoteWindowBrowserUserAgentRequestPayload }
  | { type: 'remote-window-stream-start-request'; payload: RemoteWindowStreamStartRequestPayload }
  | { type: 'remote-window-stream-start-v2-request'; payload: RemoteWindowStreamStartRequestV2Payload }
  | { type: 'remote-window-stream-answer-v2'; payload: RemoteWindowStreamAnswerV2Payload }
  | { type: 'remote-window-stream-update-focus'; payload: RemoteWindowStreamUpdateFocusRequestPayload }
  | { type: 'remote-window-stream-ice-candidate'; payload: RemoteWindowStreamIceCandidatePayload }
  | { type: 'remote-window-stream-stop-request'; payload: RemoteWindowStreamStopRequestPayload }
  | { type: 'remote-window-close-request'; payload: RemoteWindowCloseRequestPayload }
  | { type: 'remote-window-stream-quality-request'; payload: RemoteWindowStreamQualityRequestPayload }
  | {
      type: 'remote-window-input';
      control: RemoteWindowInputDeliveryControl;
      payload: RemoteWindowInputEventPayload;
    }
  | { type: 'file-list-request'; payload: FileListRequestPayload }
  | { type: 'file-create-directory-request'; payload: FileCreateDirectoryRequestPayload }
  | { type: 'file-download-request'; payload: FileDownloadRequestPayload }
  | { type: 'file-upload-start'; payload: FileUploadStartPayload }
  | { type: 'file-upload-chunk'; payload: FileUploadChunkPayload }
  | { type: 'file-upload-end'; payload: FileUploadEndPayload }
  | { type: 'pending-attachments-query'; payload: { deviceId: string } }
  | { type: 'attachment-history-query'; payload: { deviceId: string } }
  | { type: 'attachment-asset-request'; payload: AttachmentAssetRequestPayload }
  | { type: 'attachment-receipt'; payload: AttachmentReceiptPayload }
  | { type: 'virtual-mic-start'; payload: VirtualMicStartPayload }
  | { type: 'virtual-mic-stop' }
  | { type: 'virtual-mic-audio'; payload: VirtualMicAudioPayload }
  | { type: 'virtual-mic-ptt-down'; payload: { pttKey: VirtualMicPttKey } }
  | { type: 'virtual-mic-ptt-up' }
  | { type: 'remote-clipboard-set'; payload: { text?: string; imagePngBase64?: string } }
  | { type: 'remote-clipboard-get'; payload: { requestId: string; lastSignature?: string } }
  | { type: 'ping' }
  | { type: 'close' };

export type BridgeBufferMessage =
  | { type: 'buffer-sync'; payload: TerminalBufferPayload };

export type BridgeServerControlMessage =
  | {
      /**
       * Compatibility-only control reply for opening a session transport.
       * The payload may be echoed back by the client, but it must not become
       * daemon-side client/session state truth.
       */
      type: 'session-ticket';
      payload: {
        openRequestId: string;
        clientSessionId?: string;
        sessionTransportToken: string;
        sessionName: string;
      };
    }
  | {
      /**
       * Compatibility-only handshake failure for the two-phase attach flow.
       */
      type: 'session-open-failed';
      payload: {
        openRequestId: string;
        clientSessionId?: string;
        message: string;
        code?: string;
      };
    }
  | {
      type: 'connected';
      payload: {
        sessionId: string;
        daemonHostId?: string;
        capabilities?: TerminalSessionCapabilitiesPayload;
        appUpdate?: {
          versionCode: number;
          versionName: string;
          manifestUrl?: string;
        };
      };
    }
  | { type: 'buffer-head'; payload: BufferHeadPayload }
  | { type: 'sessions'; payload: { sessions: string[]; sessionCatalog?: TerminalSessionCatalogEntry[] } }
  | { type: 'terminal-snapshot-result'; payload: TerminalSnapshotResultPayload }
  | { type: 'session-activity'; payload: { activities: SessionActivity[] } }
  | { type: 'schedule-state'; payload: ScheduleStatePayload }
  | { type: 'schedule-event'; payload: ScheduleEventPayload }
  | { type: 'schedule-error'; payload: ScheduleErrorPayload }
  | { type: 'debug-control'; payload: { enabled: boolean; reason?: string } }
  | { type: 'image-pasted'; payload: { name: string; mimeType: string; bytes: number } }
  | { type: 'file-attached'; payload: { name: string; path: string; bytes: number } }
  | { type: 'file-create-directory-complete'; payload: { requestId: string; path: string; name: string } }
  | { type: 'file-create-directory-error'; payload: { requestId: string; error: string } }
  | { type: 'remote-screenshot-status'; payload: RemoteScreenshotStatusPayload }
  | { type: 'remote-window-targets-response'; payload: RemoteWindowStreamTargetsResponsePayload }
  | { type: 'remote-window-browser-user-agent-result'; payload: RemoteWindowBrowserUserAgentResultPayload }
  | { type: 'remote-window-stream-started'; payload: RemoteWindowStreamStartedPayload }
  | { type: 'remote-window-stream-offer-v2'; payload: RemoteWindowStreamStartedOfferV2Payload }
  | { type: 'remote-window-stream-ice-candidate'; payload: RemoteWindowStreamIceCandidatePayload }
  | { type: 'remote-window-stream-status'; payload: RemoteWindowStreamStatusPayload }
  | { type: 'remote-window-close-result'; payload: RemoteWindowCloseResultPayload }
  | { type: 'remote-window-stream-focus-result'; payload: RemoteWindowStreamFocusResultPayload }
  | { type: 'remote-window-stream-quality-result'; payload: RemoteWindowStreamQualityResultPayload }
  | {
      type: 'remote-window-input-ack';
      control: RemoteWindowInputAckControl;
      payload: RemoteWindowInputResultPayload;
    }
  | { type: 'input-ack'; payload: TerminalInputAckPayload }
  | { type: 'remote-window-error'; payload: RemoteWindowStreamErrorPayload }
  | { type: 'file-download-chunk'; payload: FileDownloadChunkPayload }
  | { type: 'file-download-complete'; payload: FileDownloadCompletePayload }
  | { type: 'file-download-error'; payload: FileDownloadErrorPayload }
  | { type: 'file-list-response'; payload: FileListResponsePayload }
  | { type: 'file-list-error'; payload: FileListErrorPayload }
  | { type: 'file-upload-progress'; payload: FileUploadProgressPayload }
  | { type: 'file-upload-complete'; payload: FileUploadCompletePayload }
  | { type: 'file-upload-error'; payload: FileUploadErrorPayload }
  | { type: 'error'; payload: { message: string; code?: string } }
  | { type: 'title'; payload: string }
  | { type: 'closed'; payload: { reason: string } }
  | { type: 'pong' }
  | { type: 'pending-attachments'; payload: PendingAttachmentsPayload }
  | { type: 'attachment-history'; payload: AttachmentHistoryPayload }
  | { type: 'attachment-asset-data'; payload: AttachmentAssetDataPayload }
  | { type: 'virtual-mic-state'; payload: VirtualMicStatePayload }
  | { type: 'remote-clipboard-data'; payload: { requestId?: string; signature: string; text?: string; imagePngBase64?: string; unchanged?: boolean } };

export type BridgeServerMessage = BridgeBufferMessage | BridgeServerControlMessage;

export function isBridgeBufferMessage(message: BridgeServerMessage): message is BridgeBufferMessage {
  return message.type === 'buffer-sync';
}

export interface SessionActivity {
  /** tmux session name */
  name: string;
  /** unix ms timestamp of last live screen activity, 0 means never updated */
  lastLiveActivityAt: number;
  /** true if no activity for SESSION_IDLE_STOPPED_THRESHOLD_MS (60s) */
  stopped: boolean;
}

export interface TerminalSessionCatalogEntry {
  name: string;
  backend: TerminalSessionBackendKind;
  stableId?: string;
  /** daemon-owned pane working directory; UI must render, never infer */
  cwd?: string;
  observation?: TerminalSessionObservation;
  /**
   * Read-only Collab projection resolved by the daemon from the registered
   * tmux transport. Absence means unclassified; the client must not infer a
   * role from the session name.
   */
  collab?: TerminalSessionCollabProjection;
}

export interface TerminalSessionCollabProjection {
  role: 'ceo' | 'master' | 'worker';
  displayName: string;
  agentState?: string;
}

export type TerminalSessionAgentStatus = 'running' | 'idle' | 'unknown' | 'error';

export type TerminalSessionObservationStatusReason =
  | 'evidence-confirmed'
  | 'insufficient-evidence'
  | 'observation-error';

export interface TerminalSessionObservation {
  observedAt: number;
  foregroundProcess?: string;
  processGroupAlive?: boolean;
  recentOutput: boolean;
  oscTitleSeen: boolean;
  oscProgressSeen: boolean;
  status: TerminalSessionAgentStatus;
  statusReason: TerminalSessionObservationStatusReason;
  stableRefreshDue?: boolean;
}

export interface TerminalSessionCatalog {
  sessionNames: string[];
  sessionCatalog: TerminalSessionCatalogEntry[];
}

export const TERMINAL_MUX_PROTOCOL_VERSION = 1 as const;
export const TERMINAL_MUX_BULK_CHANNEL_LABEL = 'zterm-bulk' as const;

export type TerminalMuxErrorCode =
  | 'daemon_multiplex_upgrade_required'
  | 'mux_version_unsupported'
  | 'mux_protocol_invalid'
  | 'mux_unwrapped_session_message'
  | 'mux_unknown_channel'
  | 'mux_channel_mismatch'
  | 'mux_duplicate_channel'
  | 'mux_channel_closed';

export interface TerminalVirtualMicCapabilities {
  supported: boolean;
  backend: 'blackhole' | 'coreaudio' | 'wasapi' | 'none';
  deviceName?: string;
  sampleRate: number;
  channels: 1;
}

export type VirtualMicPttKey =
  | 'fn'
  | 'right-ctrl'
  | 'right-option'
  | 'right-command'
  | 'left-ctrl'
  | 'left-option'
  | 'f5'
  | 'space';

export interface VirtualMicStartPayload {
  codec: 'pcm_s16le';
  sampleRate: number;
  channels: 1;
  pttKey?: VirtualMicPttKey;
}

export interface VirtualMicAudioPayload {
  seq: number;
  dataBase64: string;
}

export interface VirtualMicStatePayload {
  active: boolean;
  ownerSelf: boolean;
  backend?: 'blackhole' | 'coreaudio' | 'wasapi' | 'none';
  deviceName?: string;
  sampleRate?: number;
  pttActive?: boolean;
  pttKey?: VirtualMicPttKey;
  error?: string;
}

export interface TerminalMuxCapabilities {
  version: typeof TERMINAL_MUX_PROTOCOL_VERSION;
  channelEnvelope: true;
  targetMessages: true;
  boundedBodyScheduler: true;
  bulkChannel?: {
    version: 1;
    label: typeof TERMINAL_MUX_BULK_CHANNEL_LABEL;
  };
  reliableInput?: TerminalSessionCapabilitiesPayload['reliableInput'];
  relayPeerResume?: {
    version: 1;
    idleTimeoutMs: number;
  };
  virtualMic?: TerminalVirtualMicCapabilities;
}

export type TerminalMuxTargetClientMessageType =
  | 'list-sessions'
  | 'tmux-create-session'
  | 'tmux-rename-session'
  | 'tmux-kill-session'
  | 'pending-attachments-query'
  | 'attachment-history-query'
  | 'attachment-asset-request'
  | 'attachment-receipt'
  | 'terminal-snapshot-request'
  | 'virtual-mic-start'
  | 'virtual-mic-stop'
  | 'virtual-mic-audio'
  | 'virtual-mic-ptt-down'
  | 'virtual-mic-ptt-up'
  | 'remote-clipboard-set'
  | 'remote-clipboard-get';

export type TerminalBackendKind = 'tmux' | 'herdr' | 'rex';
export type TerminalSessionBackendKind = TerminalBackendKind;

export type TerminalSnapshotUnavailableReason = 'mirror_not_ready' | 'mirror_not_present';

export type TerminalSnapshotFailureCode = 'session_not_found' | 'session_identity_mismatch';

export interface TerminalSnapshotRequestPayload {
  version: 1;
  backend: TerminalBackendKind;
  stableId: string;
  maxLines: number;
}

export type TerminalSnapshotResultPayload =
  | {
      status: 'available';
      backend: TerminalBackendKind;
      stableId: string;
      head: BufferHeadPayload;
      body: TerminalBufferPayload;
    }
  | {
      status: 'unavailable';
      reason: TerminalSnapshotUnavailableReason;
    }
  | {
      status: 'failed';
      code: TerminalSnapshotFailureCode;
    };

export type TerminalMuxLegacyClientMessageType =
  | 'session-open'
  | 'connect'
  | 'ping'
  | 'close';

export type TerminalMuxTargetClientMessage = Extract<
  BridgeClientMessage,
  { type: TerminalMuxTargetClientMessageType }
>;

export type TerminalMuxLegacyClientMessage = Extract<
  BridgeClientMessage,
  { type: TerminalMuxLegacyClientMessageType }
>;

export type TerminalMuxChannelClientMessage = Exclude<
  BridgeClientMessage,
  TerminalMuxTargetClientMessage | TerminalMuxLegacyClientMessage
>;

export type TerminalMuxTargetServerMessageType =
  | 'sessions'
  | 'debug-control'
  | 'error'
  | 'pong'
  | 'session-activity'
  | 'pending-attachments'
  | 'attachment-history'
  | 'attachment-asset-data'
  | 'terminal-snapshot-result'
  | 'virtual-mic-state'
  | 'remote-clipboard-data';

export type TerminalMuxTargetServerMessage = Extract<
  BridgeServerMessage,
  { type: TerminalMuxTargetServerMessageType }
>;

export type TerminalMuxChannelServerMessage = Exclude<
  BridgeServerMessage,
  { type: 'terminal-snapshot-result' }
>;

export type TerminalMuxClientFrame =
  | { type: 'mux-hello'; payload: { version: typeof TERMINAL_MUX_PROTOCOL_VERSION; clientInstanceId: string; deviceId?: string } }
  | { type: 'mux-target-message'; payload: { requestId?: string; message: TerminalMuxTargetClientMessage } }
  | { type: 'mux-channel-open'; payload: { channelId: string; sessionName: string; backend?: TerminalSessionBackendKind; expectedSessionIdentity?: string; existingOnly?: true; cols?: number; rows?: number; widthMode?: TerminalWidthMode; autoCommand?: string; bodySubscribed?: boolean } }
  | { type: 'mux-channel-message'; payload: { channelId: string; message: TerminalMuxChannelClientMessage } }
  | { type: 'mux-channel-binary'; payload: { channelId: string; dataBase64: string } }
  | { type: 'mux-channel-close'; payload: { channelId: string; reason?: string } }
  | { type: 'mux-ping'; payload: { sentAt: number } };

export type TerminalMuxServerFrame =
  | { type: 'mux-ready'; payload: { version: typeof TERMINAL_MUX_PROTOCOL_VERSION; daemonHostId?: string; capabilities: TerminalMuxCapabilities } }
  | { type: 'mux-target-message'; payload: { requestId?: string; message: TerminalMuxTargetServerMessage } }
  | { type: 'mux-channel-opened'; payload: { channelId: string; sessionName: string; stableId?: string; capabilities?: TerminalSessionCapabilitiesPayload } }
  | { type: 'mux-channel-message'; payload: { channelId: string; message: TerminalMuxChannelServerMessage } }
  | { type: 'mux-channel-closed'; payload: { channelId: string; reason: string; code?: string } }
  | { type: 'mux-pong'; payload: { sentAt: number; receivedAt: number } }
  | { type: 'mux-error'; payload: { code: TerminalMuxErrorCode; message: string; channelId?: string } };

export type TerminalTransportServerFrame = BridgeServerMessage | TerminalMuxServerFrame;

export const TERMINAL_MUX_TARGET_CLIENT_MESSAGE_TYPES: readonly TerminalMuxTargetClientMessageType[] = [
  'list-sessions',
  'tmux-create-session',
  'tmux-rename-session',
  'tmux-kill-session',
  'pending-attachments-query',
  'attachment-history-query',
  'attachment-asset-request',
  'attachment-receipt',
  'terminal-snapshot-request',
  'virtual-mic-start',
  'virtual-mic-stop',
  'virtual-mic-audio',
  'virtual-mic-ptt-down',
  'virtual-mic-ptt-up',
  'remote-clipboard-set',
  'remote-clipboard-get',
] as const;

export const TERMINAL_MUX_LEGACY_CLIENT_MESSAGE_TYPES: readonly TerminalMuxLegacyClientMessageType[] = [
  'session-open',
  'connect',
  'ping',
  'close',
] as const;

export const TERMINAL_MUX_CHANNEL_CLIENT_MESSAGE_TYPES = [
  'resize',
  'body-subscription',
  'buffer-head-request',
  'buffer-sync-request',
  'schedule-list',
  'schedule-upsert',
  'schedule-delete',
  'schedule-toggle',
  'schedule-run-now',
  'input',
  'paste-image-start',
  'paste-image',
  'paste-image-from-upload',
  'attach-file-start',
  'remote-screenshot-request',
  'remote-window-targets-request',
  'remote-window-browser-user-agent-request',
  'remote-window-stream-start-request',
  'remote-window-stream-start-v2-request',
  'remote-window-stream-answer-v2',
  'remote-window-stream-update-focus',
  'remote-window-stream-ice-candidate',
  'remote-window-stream-stop-request',
  'remote-window-close-request',
  'remote-window-stream-quality-request',
  'remote-window-input',
  'file-list-request',
  'file-create-directory-request',
  'file-download-request',
  'file-upload-start',
  'file-upload-chunk',
  'file-upload-end',
] as const satisfies readonly TerminalMuxChannelClientMessage['type'][];

type RegisteredTerminalMuxChannelClientMessageType = typeof TERMINAL_MUX_CHANNEL_CLIENT_MESSAGE_TYPES[number];
type AssertTerminalMuxChannelClientMessageTypesRegistered = Exclude<
  TerminalMuxChannelClientMessage['type'],
  RegisteredTerminalMuxChannelClientMessageType
> extends never ? true : never;
void (true satisfies AssertTerminalMuxChannelClientMessageTypesRegistered);

const TERMINAL_MUX_TARGET_CLIENT_MESSAGE_SET = new Set<string>(TERMINAL_MUX_TARGET_CLIENT_MESSAGE_TYPES);
const TERMINAL_MUX_LEGACY_CLIENT_MESSAGE_SET = new Set<string>(TERMINAL_MUX_LEGACY_CLIENT_MESSAGE_TYPES);
const TERMINAL_MUX_DEBUG_CLIENT_MESSAGE_SET = new Set<string>(['debug-log', 'debug-snapshot']);
const TERMINAL_MUX_CHANNEL_CLIENT_MESSAGE_SET = new Set<string>(TERMINAL_MUX_CHANNEL_CLIENT_MESSAGE_TYPES);

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function asNonEmptyString(value: unknown) {
  return typeof value === 'string' && value.trim() ? value.trim() : '';
}

function hasFiniteNumber(value: unknown) {
  return typeof value === 'number' && Number.isFinite(value);
}

function isTerminalBackendKind(value: unknown): value is TerminalBackendKind {
  return value === 'tmux' || value === 'herdr' || value === 'rex';
}

function isTerminalSessionBackendKind(value: unknown): value is TerminalSessionBackendKind {
  return value === 'tmux' || value === 'herdr' || value === 'rex';
}

function isTerminalSnapshotRequestPayload(value: unknown): value is TerminalSnapshotRequestPayload {
  return isRecord(value)
    && value.version === 1
    && isTerminalBackendKind(value.backend)
    && Boolean(asNonEmptyString(value.stableId))
    && typeof value.maxLines === 'number'
    && Number.isSafeInteger(value.maxLines)
    && value.maxLines > 0;
}

function isTerminalSnapshotResultPayload(value: unknown): value is TerminalSnapshotResultPayload {
  if (!isRecord(value)) {
    return false;
  }
  switch (value.status) {
    case 'available':
      return isTerminalBackendKind(value.backend)
        && Boolean(asNonEmptyString(value.stableId))
        && isRecord(value.head)
        && isRecord(value.body);
    case 'unavailable':
      return value.reason === 'mirror_not_ready' || value.reason === 'mirror_not_present';
    case 'failed':
      return value.code === 'session_not_found' || value.code === 'session_identity_mismatch';
    default:
      return false;
  }
}

export function isTerminalMuxTargetClientMessageType(type: string): type is TerminalMuxTargetClientMessageType {
  return TERMINAL_MUX_TARGET_CLIENT_MESSAGE_SET.has(type);
}

export function isTerminalMuxLegacyClientMessageType(type: string): type is TerminalMuxLegacyClientMessageType {
  return TERMINAL_MUX_LEGACY_CLIENT_MESSAGE_SET.has(type);
}

export function isTerminalMuxDebugClientMessageType(type: string) {
  return TERMINAL_MUX_DEBUG_CLIENT_MESSAGE_SET.has(type);
}

export function isTerminalMuxChannelClientMessageType(
  type: string,
): type is RegisteredTerminalMuxChannelClientMessageType {
  return TERMINAL_MUX_CHANNEL_CLIENT_MESSAGE_SET.has(type);
}

export function classifyTerminalMuxClientMessage(message: Pick<BridgeClientMessage, 'type'>) {
  if (isTerminalMuxDebugClientMessageType(message.type)) {
    return 'observability' as const;
  }
  if (isTerminalMuxTargetClientMessageType(message.type)) {
    return 'target' as const;
  }
  if (isTerminalMuxLegacyClientMessageType(message.type)) {
    return 'legacy' as const;
  }
  if (isTerminalMuxChannelClientMessageType(message.type)) {
    return 'channel' as const;
  }
  return 'invalid' as const;
}

export function isTerminalMuxChannelClientMessage(value: unknown): value is TerminalMuxChannelClientMessage {
  return isRecord(value)
    && typeof value.type === 'string'
    && isTerminalMuxChannelClientMessageType(value.type);
}

export const TERMINAL_MUX_BULK_MESSAGE_TYPES = [
  'buffer-sync',
  'file-download-chunk',
  'file-download-complete',
  'file-download-error',
  'file-upload-chunk',
  'file-upload-start',
  'file-upload-end',
  'attachment-asset-data',
  'attach-file-start',
  'paste-image-start',
  'terminal-snapshot-result',
] as const;

export type TerminalMuxBulkMessageType = typeof TERMINAL_MUX_BULK_MESSAGE_TYPES[number];
export type TerminalTransportLane = 'control' | 'bulk';

const TERMINAL_MUX_BULK_MESSAGE_SET = new Set<string>(TERMINAL_MUX_BULK_MESSAGE_TYPES);

/**
 * Single lane classifier for the physical DataChannel split. High-volume
 * payload frames ride `zterm-bulk`; every other frame (mux handshake, target
 * control, channel lifecycle, reliable input, ACKs, requests, and file
 * transfer control) stays on the control `zterm` lane.
 */
export function isTerminalMuxBulkMessageType(type: string): type is TerminalMuxBulkMessageType {
  return TERMINAL_MUX_BULK_MESSAGE_SET.has(type);
}

export function classifyTerminalMuxMessageLane(
  message: Pick<BridgeClientMessage | BridgeServerMessage, 'type'>,
): TerminalTransportLane {
  return isTerminalMuxBulkMessageType(message.type) ? 'bulk' : 'control';
}

export function classifyTerminalMuxClientFrameLane(
  frame: Pick<TerminalMuxClientFrame, 'type'> & { payload?: unknown },
): TerminalTransportLane {
  if (frame.type === 'mux-channel-binary') {
    return 'bulk';
  }
  if (frame.type === 'mux-channel-message') {
    const inner = (frame.payload as { message?: { type?: string } } | undefined)?.message;
    return inner && isTerminalMuxBulkMessageType(inner.type ?? '') ? 'bulk' : 'control';
  }
  return 'control';
}

export function classifyTerminalMuxServerFrameLane(
  frame: Pick<TerminalMuxServerFrame, 'type'> & { payload?: unknown },
): TerminalTransportLane {
  if (frame.type === 'mux-channel-message' || frame.type === 'mux-target-message') {
    const inner = (frame.payload as { message?: { type?: string } } | undefined)?.message;
    return inner && isTerminalMuxBulkMessageType(inner.type ?? '') ? 'bulk' : 'control';
  }
  return 'control';
}

export function buildTerminalMuxCapabilities(
  options: Partial<Omit<TerminalMuxCapabilities, 'version' | 'channelEnvelope' | 'targetMessages' | 'boundedBodyScheduler'>> = {},
): TerminalMuxCapabilities {
  return {
    version: TERMINAL_MUX_PROTOCOL_VERSION,
    channelEnvelope: true,
    targetMessages: true,
    boundedBodyScheduler: true,
    bulkChannel: {
      version: 1,
      label: TERMINAL_MUX_BULK_CHANNEL_LABEL,
    },
    ...options,
  };
}

export function buildTerminalMuxHello(clientInstanceId: string, deviceId?: string): TerminalMuxClientFrame {
  const normalizedClientInstanceId = asNonEmptyString(clientInstanceId);
  if (!normalizedClientInstanceId) {
    throw new Error('terminal mux clientInstanceId is required');
  }
  return {
    type: 'mux-hello',
    payload: {
      version: TERMINAL_MUX_PROTOCOL_VERSION,
      clientInstanceId: normalizedClientInstanceId,
      ...(asNonEmptyString(deviceId) ? { deviceId: asNonEmptyString(deviceId)! } : {}),
    },
  };
}

export function buildTerminalMuxReady(options: {
  daemonHostId?: string;
  capabilities?: TerminalMuxCapabilities;
} = {}): TerminalMuxServerFrame {
  return {
    type: 'mux-ready',
    payload: {
      version: TERMINAL_MUX_PROTOCOL_VERSION,
      ...(asNonEmptyString(options.daemonHostId) ? { daemonHostId: asNonEmptyString(options.daemonHostId) } : {}),
      capabilities: options.capabilities || buildTerminalMuxCapabilities(),
    },
  };
}

export function buildTerminalMuxTargetMessage(
  message: TerminalMuxTargetClientMessage,
  requestId?: string,
): TerminalMuxClientFrame {
  if (classifyTerminalMuxClientMessage(message) !== 'target') {
    throw new Error(`terminal mux target message cannot carry ${message.type}`);
  }
  return {
    type: 'mux-target-message',
    payload: {
      ...(asNonEmptyString(requestId) ? { requestId: asNonEmptyString(requestId) } : {}),
      message,
    },
  };
}

export function buildTerminalMuxChannelOpen(
  payload: Extract<TerminalMuxClientFrame, { type: 'mux-channel-open' }>['payload'],
): TerminalMuxClientFrame {
  const channelId = asNonEmptyString(payload.channelId);
  const sessionName = asNonEmptyString(payload.sessionName);
  if (!channelId) {
    throw new Error('terminal mux channelId is required');
  }
  if (!sessionName) {
    throw new Error('terminal mux sessionName is required');
  }
  return {
    type: 'mux-channel-open',
    payload: {
      ...payload,
      channelId,
      sessionName,
    },
  };
}

export function buildTerminalMuxChannelMessage(
  channelId: string,
  message: TerminalMuxChannelClientMessage,
): TerminalMuxClientFrame {
  const normalizedChannelId = asNonEmptyString(channelId);
  if (!normalizedChannelId) {
    throw new Error('terminal mux channelId is required');
  }
  if (!isTerminalMuxChannelClientMessage(message)) {
    const invalidMessage: unknown = message;
    const invalidType = isRecord(invalidMessage) && typeof invalidMessage.type === 'string'
      ? invalidMessage.type
      : '<missing>';
    const lane = invalidType === '<missing>'
      ? 'invalid'
      : classifyTerminalMuxClientMessage(invalidMessage as Pick<BridgeClientMessage, 'type'>);
    if (lane !== 'invalid') {
      throw new Error(`terminal mux channel message cannot carry ${invalidType}`);
    }
    throw new Error(`terminal mux channel message type ${invalidType} is not registered`);
  }
  return {
    type: 'mux-channel-message',
    payload: {
      channelId: normalizedChannelId,
      message,
    },
  };
}

export function buildTerminalMuxChannelBinary(
  channelId: string,
  dataBase64: string,
): TerminalMuxClientFrame {
  const normalizedChannelId = asNonEmptyString(channelId);
  if (!normalizedChannelId) {
    throw new Error('terminal mux channelId is required');
  }
  if (typeof dataBase64 !== 'string') {
    throw new Error('terminal mux channel binary dataBase64 is required');
  }
  return {
    type: 'mux-channel-binary',
    payload: {
      channelId: normalizedChannelId,
      dataBase64,
    },
  };
}

export function buildTerminalMuxPing(sentAt: number): TerminalMuxClientFrame {
  if (!Number.isSafeInteger(sentAt) || sentAt < 0) {
    throw new Error('terminal mux ping sentAt must be a non-negative safe integer');
  }
  return {
    type: 'mux-ping',
    payload: {
      sentAt,
    },
  };
}

export function buildTerminalMuxServerChannelMessage(
  channelId: string,
  message: BridgeServerMessage,
): TerminalMuxServerFrame {
  const normalizedChannelId = asNonEmptyString(channelId);
  if (!normalizedChannelId) {
    throw new Error('terminal mux channelId is required');
  }
  if (message.type === 'terminal-snapshot-result') {
    throw new Error('terminal mux channel message cannot carry terminal-snapshot-result');
  }
  return {
    type: 'mux-channel-message',
    payload: {
      channelId: normalizedChannelId,
      message,
    },
  };
}

export function buildTerminalMuxServerTargetMessage(
  message: TerminalMuxTargetServerMessage,
  requestId?: string,
): TerminalMuxServerFrame {
  return {
    type: 'mux-target-message',
    payload: {
      ...(asNonEmptyString(requestId) ? { requestId: asNonEmptyString(requestId) } : {}),
      message,
    },
  };
}

export function buildTerminalMuxError(
  code: TerminalMuxErrorCode,
  message: string,
  channelId?: string,
): TerminalMuxServerFrame {
  return {
    type: 'mux-error',
    payload: {
      code,
      message,
      ...(asNonEmptyString(channelId) ? { channelId: asNonEmptyString(channelId) } : {}),
    },
  };
}

export function buildTerminalMuxUnwrappedSessionMessageError(messageType: string): TerminalMuxServerFrame {
  return buildTerminalMuxError(
    'mux_unwrapped_session_message',
    `session-bound message ${messageType} must be sent inside mux-channel-message`,
  );
}

export function isTerminalMuxClientFrame(value: unknown): value is TerminalMuxClientFrame {
  if (!isRecord(value) || typeof value.type !== 'string' || !isRecord(value.payload)) {
    return false;
  }
  switch (value.type) {
    case 'mux-hello':
      return value.payload.version === TERMINAL_MUX_PROTOCOL_VERSION
        && Boolean(asNonEmptyString(value.payload.clientInstanceId));
    case 'mux-target-message':
      return isRecord(value.payload.message)
        && typeof value.payload.message.type === 'string'
        && isTerminalMuxTargetClientMessageType(value.payload.message.type)
        && (
          value.payload.message.type !== 'terminal-snapshot-request'
          || isTerminalSnapshotRequestPayload(value.payload.message.payload)
        );
    case 'mux-channel-open':
      return Boolean(asNonEmptyString(value.payload.channelId))
        && Boolean(asNonEmptyString(value.payload.sessionName))
        && (
          typeof value.payload.backend === 'undefined'
          || isTerminalSessionBackendKind(value.payload.backend)
        )
        && (
          typeof value.payload.expectedSessionIdentity === 'undefined'
          || Boolean(asNonEmptyString(value.payload.expectedSessionIdentity))
        )
        && (
          typeof value.payload.existingOnly === 'undefined'
          || value.payload.existingOnly === true
        )
        && (typeof value.payload.bodySubscribed === 'undefined' || typeof value.payload.bodySubscribed === 'boolean');
    case 'mux-channel-message':
      return Boolean(asNonEmptyString(value.payload.channelId))
        && isRecord(value.payload.message)
        && typeof value.payload.message.type === 'string'
        && classifyTerminalMuxClientMessage(value.payload.message as Pick<BridgeClientMessage, 'type'>) === 'channel';
    case 'mux-channel-binary':
      return Boolean(asNonEmptyString(value.payload.channelId))
        && typeof value.payload.dataBase64 === 'string';
    case 'mux-channel-close':
      return Boolean(asNonEmptyString(value.payload.channelId));
    case 'mux-ping':
      return hasFiniteNumber(value.payload.sentAt);
    default:
      return false;
  }
}

export function isTerminalMuxServerFrame(value: unknown): value is TerminalMuxServerFrame {
  if (!isRecord(value) || typeof value.type !== 'string' || !isRecord(value.payload)) {
    return false;
  }
  switch (value.type) {
    case 'mux-ready':
      return value.payload.version === TERMINAL_MUX_PROTOCOL_VERSION
        && isRecord(value.payload.capabilities)
        && value.payload.capabilities.version === TERMINAL_MUX_PROTOCOL_VERSION
        && value.payload.capabilities.channelEnvelope === true
        && value.payload.capabilities.targetMessages === true;
    case 'mux-target-message':
      return isRecord(value.payload.message)
        && typeof value.payload.message.type === 'string'
        && (
          value.payload.message.type !== 'terminal-snapshot-result'
          || isTerminalSnapshotResultPayload(value.payload.message.payload)
        );
    case 'mux-channel-opened':
      return Boolean(asNonEmptyString(value.payload.channelId))
        && Boolean(asNonEmptyString(value.payload.sessionName))
        && (
          typeof value.payload.stableId === 'undefined'
          || Boolean(asNonEmptyString(value.payload.stableId))
        );
    case 'mux-channel-message':
      return Boolean(asNonEmptyString(value.payload.channelId))
        && isRecord(value.payload.message)
        && typeof value.payload.message.type === 'string'
        && value.payload.message.type !== 'terminal-snapshot-result';
    case 'mux-channel-closed':
      return Boolean(asNonEmptyString(value.payload.channelId))
        && typeof value.payload.reason === 'string';
    case 'mux-pong':
      return hasFiniteNumber(value.payload.sentAt)
        && hasFiniteNumber(value.payload.receivedAt);
    case 'mux-error':
      return typeof value.payload.code === 'string' && typeof value.payload.message === 'string';
    default:
      return false;
  }
}

export function validateTerminalMuxChannelEnvelope(
  frame: Pick<TerminalMuxClientFrame | TerminalMuxServerFrame, 'type' | 'payload'>,
  options: {
    hasChannel: (channelId: string) => boolean;
    expectedChannelId?: string;
  },
): { ok: true; channelId: string } | { ok: false; error: TerminalMuxServerFrame } {
  if (!isRecord(frame.payload) || !('channelId' in frame.payload)) {
    return {
      ok: false,
      error: buildTerminalMuxError('mux_protocol_invalid', 'mux frame is missing channelId'),
    };
  }
  const channelId = asNonEmptyString(frame.payload.channelId);
  if (!channelId) {
    return {
      ok: false,
      error: buildTerminalMuxError('mux_protocol_invalid', 'mux frame has empty channelId'),
    };
  }
  const expectedChannelId = asNonEmptyString(options.expectedChannelId);
  if (expectedChannelId && expectedChannelId !== channelId) {
    return {
      ok: false,
      error: buildTerminalMuxError('mux_channel_mismatch', `mux channel ${channelId} does not match expected channel ${expectedChannelId}`, channelId),
    };
  }
  if (!options.hasChannel(channelId)) {
    return {
      ok: false,
      error: buildTerminalMuxError('mux_unknown_channel', `mux channel ${channelId} is not open`, channelId),
    };
  }
  return { ok: true, channelId };
}

export function resolveSessionDisplayBackend(input: {
  terminalBackend?: TerminalBackendKind | null;
  expectedSessionIdentity?: string | null;
  sessionName?: string | null;
}): TerminalBackendKind {
  if (input.terminalBackend === 'rex' || input.terminalBackend === 'herdr') {
    return input.terminalBackend;
  }
  const stableId = input.expectedSessionIdentity?.trim() || '';
  if (stableId.startsWith('rex:v1:')) return 'rex';
  if (stableId.startsWith('herdr:v1:')) return 'herdr';
  const name = input.sessionName?.trim() || '';
  if (name.startsWith('rex-') && /-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(name)) {
    return 'rex';
  }
  return input.terminalBackend || 'tmux';
}

export function formatSessionDisplayTitle(input: {
  sessionName: string;
  customName?: string | null;
  title?: string | null;
  terminalBackend?: TerminalBackendKind | null;
  expectedSessionIdentity?: string | null;
  collab?: { displayName?: string | null } | null;
}): string {
  const custom = input.customName?.trim();
  if (custom) return custom;
  const rawName = input.sessionName.trim();
  const backend = resolveSessionDisplayBackend(input);
  if (backend !== 'rex') {
    return input.title?.trim() || rawName;
  }
  const collabName = input.collab?.displayName?.trim();
  const blockMatch = rawName.match(/^rex-(.+)-([0-9a-f]{8})(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i);
  const shortId = blockMatch?.[2]?.slice(0, 4) || '';
  if (collabName) {
    return shortId ? `${collabName} · ${shortId}` : collabName;
  }
  const body = (blockMatch ? blockMatch[1] : rawName.replace(/^rex-/u, ''))
    .replace(/-Window-[0-9a-f]{8}(?=-|$)/iu, '')
    .replace(/-Terminal(?=-|$)/iu, '')
    .replace(/-shell$/iu, '')
    .trim();
  const cleanBody = body || rawName;
  return shortId ? `${cleanBody} (${shortId})` : cleanBody;
}
