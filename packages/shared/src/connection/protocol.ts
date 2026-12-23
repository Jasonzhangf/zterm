// @policy-table
import type {
  BufferHeadPayload,
  BufferSyncRequestPayload,
  TerminalBufferPayload,
} from './types';
import type { ScheduleErrorPayload, ScheduleEventPayload, ScheduleJobDraft, ScheduleStatePayload } from '../schedule/types';
import type { TerminalWidthMode } from './bridge-settings';
import type { SyncedRemoteWindowShortcutItem } from '../remote-window/remote-window-shortcuts';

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
  RemoteWindowUnlockStatusRequestPayload,
  RemoteWindowUnlockStatusResponsePayload,
  RemoteWindowUnlockRequestPayload,
  RemoteWindowUnlockResponsePayload,
  RemoteWindowStreamStartRequestPayload,
  RemoteWindowStreamStartRequestV2Payload,
  RemoteWindowStreamUpdateFocusRequestPayload,
  RemoteWindowStreamFocusResultPayload,
  RemoteWindowStreamStartedPayload,
  RemoteWindowStreamStartedOfferV2Payload,
  RemoteWindowStreamAnswerV2Payload,
  RemoteWindowStreamIceCandidatePayload,
  RemoteWindowStreamStatusPayload,
  RemoteWindowAtlasExpandingPayload,
  RemoteWindowAtlasLayoutPayload,
  RemoteWindowStreamStopRequestPayload,
  RemoteWindowCloseRequestPayload,
  RemoteWindowCloseResultPayload,
  RemoteWindowLaunchRequestPayload,
  RemoteWindowLaunchResultPayload,
  RemoteWindowStreamQualityRequestPayload,
  RemoteWindowStreamQualityResultPayload,
  RemoteWindowInputEventPayload,
  RemoteWindowInputDeliveryControl,
  RemoteWindowInputAckControl,
  RemoteWindowInputResultPayload,
} from './remote-window-protocol';

export * from './file-transfer-protocol';
import type {
  TerminalReliableInputPayload,
  TerminalInputAckPayload,
  TerminalSessionCapabilitiesPayload,
  HostConfigMessage,
  SessionActivity,
  TerminalSessionCatalogEntry,
  TerminalVirtualMicCapabilities,
  VirtualMicPttKey,
  VirtualMicStartPayload,
  VirtualMicAudioPayload,
  VirtualMicStatePayload,
  TerminalBackendKind,
  TerminalSessionBackendKind,
  TerminalSnapshotRequestPayload,
  TerminalSnapshotResultPayload,
} from './terminal-session-protocol';

export * from './remote-window-protocol';
export * from './terminal-session-protocol';

export type BridgeClientMessage =
  | { type: 'session-open'; payload: HostConfigMessage }
  | { type: 'connect'; payload: HostConfigMessage }
  | { type: 'resize'; payload: { cols?: number; rows?: number; widthMode?: TerminalWidthMode } }
  | {
      type: 'body-subscription';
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
  | { type: 'tmux-update-session-ttl'; payload: { sessionName: string; ttlMs?: number; idempotencyKey?: string } }
  | { type: 'tmux-rename-session'; payload: { sessionName: string; nextSessionName: string; idempotencyKey?: string } }
  | { type: 'tmux-kill-session'; payload: { sessionName: string; idempotencyKey?: string } }
  | { type: 'input'; payload: string | TerminalReliableInputPayload }
  | { type: 'paste-image-start'; payload: PasteImageStartPayload }
  | { type: 'paste-image'; payload: PasteImagePayload }
  | { type: 'paste-image-from-upload'; payload: PasteImageFromUploadPayload }
  | { type: 'attach-file-start'; payload: AttachFileStartPayload }
  | { type: 'remote-screenshot-request'; payload: RemoteScreenshotRequestPayload }
  | { type: 'remote-window-targets-request'; payload: RemoteWindowStreamRequestPayload }
  | { type: 'remote-window-shortcuts-get-request'; payload: { requestId: string } }
  | { type: 'remote-window-shortcuts-sync-request'; payload: { requestId: string; items: SyncedRemoteWindowShortcutItem[]; updatedAt: number } }
  | { type: 'remote-window-stage-relayout-request'; payload: { requestId: string } }
  | { type: 'remote-window-stage-font-scale-request'; payload: { requestId: string; tier: string; tiers?: unknown } }
  | { type: 'remote-window-move-app-to-display-request'; payload: { requestId: string; streamId: string; targetPid: number; targetWindowId: number; fullscreen?: boolean } }
  | { type: 'remote-audio-start'; payload?: Record<string, unknown> }
  | { type: 'remote-audio-stop'; payload?: Record<string, unknown> }
  | { type: 'remote-window-host-privacy-set'; payload?: { privacyScreen?: boolean; muteLocalAudio?: boolean } }
  | { type: 'remote-cu-status-request'; payload?: Record<string, unknown> }
  | { type: 'remote-cu-config-set'; payload?: Record<string, unknown> }
  | { type: 'remote-cu-claim-request'; payload?: Record<string, unknown> }
  | { type: 'remote-cu-heartbeat'; payload?: Record<string, unknown> }
  | { type: 'remote-cu-handoff-request'; payload?: Record<string, unknown> }
  | { type: 'remote-cu-release-request'; payload?: Record<string, unknown> }
  | { type: 'remote-cu-abort-request'; payload?: Record<string, unknown> }
  | { type: 'remote-cu-screenshot-request'; payload?: Record<string, unknown> }
  | { type: 'remote-cu-tree-request'; payload?: Record<string, unknown> }
  | { type: 'remote-cu-act-request'; payload?: Record<string, unknown> }
  | { type: 'remote-window-browser-user-agent-request'; payload: RemoteWindowBrowserUserAgentRequestPayload }
  | { type: 'remote-window-stream-start-request'; payload: RemoteWindowStreamStartRequestPayload }
  | { type: 'remote-window-stream-start-v2-request'; payload: RemoteWindowStreamStartRequestV2Payload }
  | { type: 'remote-window-stream-answer-v2'; payload: RemoteWindowStreamAnswerV2Payload }
  | { type: 'remote-window-stream-update-focus'; payload: RemoteWindowStreamUpdateFocusRequestPayload }
  | { type: 'remote-window-stream-ice-candidate'; payload: RemoteWindowStreamIceCandidatePayload }
  | { type: 'remote-window-stream-stop-request'; payload: RemoteWindowStreamStopRequestPayload }
  | { type: 'remote-window-close-request'; payload: RemoteWindowCloseRequestPayload }
  | { type: 'remote-window-launch-request'; payload: RemoteWindowLaunchRequestPayload }
  | { type: 'remote-window-unlock-status-request'; payload: RemoteWindowUnlockStatusRequestPayload }
  | { type: 'remote-window-unlock-request'; payload: RemoteWindowUnlockRequestPayload }
  | { type: 'remote-window-stream-quality-request'; payload: RemoteWindowStreamQualityRequestPayload }
  | { type: 'remote-window-encoder-priority-request'; payload: { streamId: string; primaryNetwork: 'lan' | 'wan'; updatedAtMs?: number } }
  | { type: 'remote-window-stream-heartbeat'; payload: { streamId: string; ts?: number } }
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
  | { type: 'remote-clipboard-get'; payload: { requestId: string; lastSignature?: string; explicitText?: boolean } }
  | { type: 'ping' }
  | { type: 'close' };

export type BridgeBufferMessage =
  | { type: 'buffer-sync'; payload: TerminalBufferPayload };

export type BridgeServerControlMessage =
  | {
      type: 'session-ticket';
      payload: {
        openRequestId: string;
        clientSessionId?: string;
        sessionTransportToken: string;
        sessionName: string;
      };
    }
  | {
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
  | { type: 'image-pasted'; payload: { requestId?: string; filePath?: string; name?: string; mimeType?: string; bytes: number } }
  | { type: 'file-attached'; payload: { name: string; path: string; bytes: number } }
  | { type: 'file-create-directory-complete'; payload: { requestId: string; path: string; name: string } }
  | { type: 'file-create-directory-error'; payload: { requestId: string; error: string } }
  | { type: 'remote-screenshot-status'; payload: RemoteScreenshotStatusPayload }
  | { type: 'remote-window-targets-response'; payload: RemoteWindowStreamTargetsResponsePayload }
  | { type: 'remote-cu-status-response'; payload?: Record<string, unknown> }
  | { type: 'remote-cu-config-result'; payload?: Record<string, unknown> }
  | { type: 'remote-cu-claim-result'; payload?: Record<string, unknown> }
  | { type: 'remote-cu-heartbeat-ack'; payload?: Record<string, unknown> }
  | { type: 'remote-cu-handoff-result'; payload?: Record<string, unknown> }
  | { type: 'remote-cu-release-result'; payload?: Record<string, unknown> }
  | { type: 'remote-cu-abort-result'; payload?: Record<string, unknown> }
  | { type: 'remote-cu-screenshot-response'; payload?: Record<string, unknown> }
  | { type: 'remote-cu-tree-response'; payload?: Record<string, unknown> }
  | { type: 'remote-cu-act-response'; payload?: Record<string, unknown> }
  | { type: 'remote-cu-event'; payload?: Record<string, unknown> }
  | { type: 'remote-window-shortcuts-state'; payload: { requestId: string; items: SyncedRemoteWindowShortcutItem[]; updatedAt: number } }
  | { type: 'remote-window-move-app-to-display-result'; payload: { requestId: string; ok: boolean; fullscreen?: boolean; error?: string } }
  | { type: 'remote-window-browser-user-agent-result'; payload: RemoteWindowBrowserUserAgentResultPayload }
  | { type: 'remote-window-stream-started'; payload: RemoteWindowStreamStartedPayload }
  | { type: 'remote-window-stream-offer-v2'; payload: RemoteWindowStreamStartedOfferV2Payload }
  | { type: 'remote-window-stream-ice-candidate'; payload: RemoteWindowStreamIceCandidatePayload }
  | { type: 'remote-window-stream-status'; payload: RemoteWindowStreamStatusPayload }
  | { type: 'remote-window-atlas-expanding'; payload: RemoteWindowAtlasExpandingPayload }
  | { type: 'remote-window-atlas-layout'; payload: RemoteWindowAtlasLayoutPayload }
  | { type: 'remote-window-close-result'; payload: RemoteWindowCloseResultPayload }
  | { type: 'remote-window-launch-result'; payload: RemoteWindowLaunchResultPayload }
  | { type: 'remote-window-unlock-status-response'; payload: RemoteWindowUnlockStatusResponsePayload }
  | { type: 'remote-window-unlock-response'; payload: RemoteWindowUnlockResponsePayload }
  | { type: 'remote-window-stream-focus-result'; payload: RemoteWindowStreamFocusResultPayload }
  | { type: 'remote-window-stream-switched'; payload: {
      requestId: string; streamId: string; targetId: string; targetPid: number; targetWindowId: number;
      switched: boolean; reason: string;
    } }
  | { type: 'remote-window-stream-quality-result'; payload: RemoteWindowStreamQualityResultPayload }
  | { type: 'remote-window-encoder-priority-result'; payload: { streamId: string; ok: boolean; primaryNetwork: 'lan' | 'wan'; updatedAtMs?: number; global?: boolean; reason?: string } }
  | { type: 'remote-window-stream-heartbeat-ack'; payload: { streamId: string; ts: number } }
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

export const TERMINAL_MUX_TARGET_CLIENT_MESSAGE_TYPES = [
  'list-sessions',
  'tmux-create-session',
  'tmux-update-session-ttl',
  'tmux-rename-session',
  'tmux-kill-session',
  'pending-attachments-query',
  'attachment-history-query',
  'attachment-asset-request',
  'attachment-receipt',
  'terminal-snapshot-request',
  'remote-window-shortcuts-get-request',
  'remote-window-shortcuts-sync-request',
  'remote-window-stage-relayout-request',
  'remote-window-stage-font-scale-request',
  'remote-window-move-app-to-display-request',
  'remote-window-encoder-priority-request',
  'remote-window-stream-heartbeat',
  'remote-audio-start',
  'remote-audio-stop',
  'remote-window-host-privacy-set',
  'remote-cu-status-request',
  'remote-cu-config-set',
  'remote-cu-claim-request',
  'remote-cu-heartbeat',
  'remote-cu-handoff-request',
  'remote-cu-release-request',
  'remote-cu-abort-request',
  'remote-cu-screenshot-request',
  'remote-cu-tree-request',
  'remote-cu-act-request',
  'virtual-mic-start',
  'virtual-mic-stop',
  'virtual-mic-audio',
  'virtual-mic-ptt-down',
  'virtual-mic-ptt-up',
  'remote-clipboard-set',
  'remote-clipboard-get',
] as const;

export type TerminalMuxTargetClientMessageType =
  (typeof TERMINAL_MUX_TARGET_CLIENT_MESSAGE_TYPES)[number];

// Uploads support both explicit target envelopes and existing terminal channels.
const TARGET_TRANSFER_PAYLOAD_VALIDATORS = {
  'file-upload-start': (payload: Record<string, unknown>) => Boolean(asNonEmptyString(payload.targetDir))
    && Boolean(asNonEmptyString(payload.fileName))
    && Number.isSafeInteger(payload.fileSize) && Number(payload.fileSize) > 0
    && Number.isSafeInteger(payload.chunkCount) && Number(payload.chunkCount) > 0,
  'file-upload-chunk': (payload: Record<string, unknown>) => Number.isSafeInteger(payload.chunkIndex)
    && Number(payload.chunkIndex) >= 0 && typeof payload.dataBase64 === 'string',
  'file-upload-end': (_payload: Record<string, unknown>) => true,
  'file-list-request': (payload: Record<string, unknown>) => Boolean(asNonEmptyString(payload.path)),
  'file-download-request': (payload: Record<string, unknown>) => Boolean(asNonEmptyString(payload.remotePath)),
  'paste-image-from-upload': (_payload: Record<string, unknown>) => true,
} satisfies Partial<Record<BridgeClientMessage['type'], (payload: Record<string, unknown>) => boolean>>;
type TerminalMuxTargetTransferMessage = Extract<BridgeClientMessage, {
  type: keyof typeof TARGET_TRANSFER_PAYLOAD_VALIDATORS;
}>;

export const TERMINAL_MUX_LEGACY_CLIENT_MESSAGE_TYPES = [
  'session-open',
  'connect',
  'ping',
  'close',
] as const;

export type TerminalMuxLegacyClientMessageType =
  (typeof TERMINAL_MUX_LEGACY_CLIENT_MESSAGE_TYPES)[number];

export type TerminalMuxTargetClientMessage =
  | Extract<BridgeClientMessage, { type: TerminalMuxTargetClientMessageType | 'remote-window-targets-request' }>
  | TerminalMuxTargetTransferMessage;

export type TerminalMuxLegacyClientMessage = Extract<
  BridgeClientMessage,
  { type: TerminalMuxLegacyClientMessageType }
>;

export type TerminalMuxChannelClientMessage = Exclude<
  BridgeClientMessage,
  Extract<BridgeClientMessage, { type: TerminalMuxTargetClientMessageType }> | TerminalMuxLegacyClientMessage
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
  | 'remote-window-shortcuts-state'
  | 'remote-window-move-app-to-display-result'
  | 'remote-window-targets-response'
  | 'remote-cu-status-response'
  | 'remote-cu-config-result'
  | 'remote-cu-claim-result'
  | 'remote-cu-heartbeat-ack'
  | 'remote-cu-handoff-result'
  | 'remote-cu-release-result'
  | 'remote-cu-abort-result'
  | 'remote-cu-screenshot-response'
  | 'remote-cu-tree-response'
  | 'remote-cu-act-response'
  | 'remote-cu-event'
  | 'remote-window-browser-user-agent-result'
  | 'remote-window-stream-started'
  | 'remote-window-stream-offer-v2'
  | 'remote-window-stream-ice-candidate'
  | 'remote-window-stream-status'
  | 'remote-window-atlas-expanding'
  | 'remote-window-atlas-layout'
  | 'remote-window-close-result'
  | 'remote-window-launch-result'
  | 'remote-window-stream-focus-result'
  | 'remote-window-stream-switched'
  | 'remote-window-stream-quality-result'
  | 'remote-window-encoder-priority-result'
  | 'remote-window-stream-heartbeat-ack'
  | 'remote-window-input-ack'
  | 'remote-window-error'
  | 'virtual-mic-state'
  | 'remote-clipboard-data'
  | 'file-upload-progress'
  | 'file-upload-complete'
  | 'file-upload-error'
  | 'image-pasted';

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
  'remote-window-launch-request',
  'remote-window-unlock-status-request',
  'remote-window-unlock-request',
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
const TERMINAL_BACKEND_KIND_SET: ReadonlySet<TerminalBackendKind> = new Set(['tmux', 'herdr', 'rex']);

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function asNonEmptyString(value: unknown) {
  return typeof value === 'string' && value.trim() ? value.trim() : '';
}

function hasFiniteNumber(value: unknown) {
  return typeof value === 'number' && Number.isFinite(value);
}

function isTargetTransferMessage(value: unknown): value is TerminalMuxTargetTransferMessage {
return (!isRecord(value) || typeof value.type !== 'string'
    || !Object.prototype.hasOwnProperty.call(TARGET_TRANSFER_PAYLOAD_VALIDATORS, value.type)
    || !isRecord(value.payload) || !asNonEmptyString(value.payload.requestId)) ? (() => { return false; })() : (() => {
return TARGET_TRANSFER_PAYLOAD_VALIDATORS[value.type as TerminalMuxTargetTransferMessage['type']](value.payload);
})();
}

export function isTerminalBackendKind(value: unknown): value is TerminalBackendKind {
  return typeof value === 'string' && TERMINAL_BACKEND_KIND_SET.has(value as TerminalBackendKind);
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

type TerminalSnapshotResultStatus = TerminalSnapshotResultPayload['status'];

const RAW_TERMINAL_SNAPSHOT_RESULT_VALIDATOR_TABLE: {
  readonly [K in TerminalSnapshotResultStatus]: (value: Record<string, unknown>) => boolean;
} = {
  available: (value) =>
    isTerminalBackendKind(value.backend)
    && Boolean(asNonEmptyString(value.stableId))
    && isRecord(value.head)
    && isRecord(value.body),
  unavailable: (value) =>
    value.reason === 'mirror_not_ready' || value.reason === 'mirror_not_present',
  failed: (value) =>
    value.code === 'session_not_found' || value.code === 'session_identity_mismatch',
};

export const TERMINAL_SNAPSHOT_RESULT_VALIDATOR_TABLE = Object.freeze(
  RAW_TERMINAL_SNAPSHOT_RESULT_VALIDATOR_TABLE,
);

function isTerminalSnapshotResultPayload(value: unknown): value is TerminalSnapshotResultPayload {
return (!isRecord(value) || typeof value.status !== 'string') ? (() => {
    return false;
  })() : (!Object.prototype.hasOwnProperty.call(TERMINAL_SNAPSHOT_RESULT_VALIDATOR_TABLE, value.status)) ? (() => {
    return false;
  })() : (() => {
return TERMINAL_SNAPSHOT_RESULT_VALIDATOR_TABLE[value.status as TerminalSnapshotResultStatus](value);
})();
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

export type TerminalMuxClientMessageClass =
  | 'observability'
  | 'target'
  | 'legacy'
  | 'channel'
  | 'invalid';

export const TERMINAL_MUX_CLIENT_MESSAGE_CLASSIFIER_TABLE: ReadonlyArray<{
  readonly kind: Exclude<TerminalMuxClientMessageClass, 'invalid'>;
  readonly matches: (type: string) => boolean;
}> = Object.freeze([
  { kind: 'observability', matches: isTerminalMuxDebugClientMessageType },
  { kind: 'target', matches: isTerminalMuxTargetClientMessageType },
  { kind: 'legacy', matches: isTerminalMuxLegacyClientMessageType },
  { kind: 'channel', matches: isTerminalMuxChannelClientMessageType },
]);

export function classifyTerminalMuxClientMessage(
  message: Pick<BridgeClientMessage, 'type'>,
): TerminalMuxClientMessageClass {
  for (const rule of TERMINAL_MUX_CLIENT_MESSAGE_CLASSIFIER_TABLE) {
    for (let __policyOnce1 = (rule.matches(message.type)) ? 1 : 0; __policyOnce1-- > 0;) {
      return rule.kind;
    }
  }
  return 'invalid';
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
return (frame.type === 'mux-channel-binary') ? (() => {
    return 'bulk' as TerminalTransportLane;
  })() : (frame.type === 'mux-channel-message' || frame.type === 'mux-target-message') ? (() => {
    const inner = (frame.payload as { message?: { type?: string } } | undefined)?.message;
    return inner && isTerminalMuxBulkMessageType(inner.type ?? '') ? 'bulk' : 'control';
  })() : (() => {
return 'control' as TerminalTransportLane;
})();
}

export function classifyTerminalMuxServerFrameLane(
  frame: Pick<TerminalMuxServerFrame, 'type'> & { payload?: unknown },
): TerminalTransportLane {
return (frame.type === 'mux-channel-message' || frame.type === 'mux-target-message') ? (() => {
    const inner = (frame.payload as { message?: { type?: string } } | undefined)?.message;
    return inner && isTerminalMuxBulkMessageType(inner.type ?? '') ? 'bulk' : 'control';
  })() : (() => {
return 'control' as TerminalTransportLane;
})();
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
return (!normalizedClientInstanceId) ? (() => {
    throw new Error('terminal mux clientInstanceId is required');
  })() : (() => {
const normalizedDeviceId = asNonEmptyString(deviceId);
return {
    type: 'mux-hello',
    payload: {
      version: TERMINAL_MUX_PROTOCOL_VERSION,
      clientInstanceId: normalizedClientInstanceId,
      ...(normalizedDeviceId ? { deviceId: normalizedDeviceId } : {}),
    },
  };
})();
}

export function buildTerminalMuxReady(options: {
  daemonHostId?: string;
  capabilities?: TerminalMuxCapabilities;
} = {}): TerminalMuxServerFrame {
  const daemonHostId = asNonEmptyString(options.daemonHostId);
  return {
    type: 'mux-ready',
    payload: {
      version: TERMINAL_MUX_PROTOCOL_VERSION,
      ...(daemonHostId ? { daemonHostId } : {}),
      capabilities: options.capabilities || buildTerminalMuxCapabilities(),
    },
  };
}

export function buildTerminalMuxTargetMessage(
  message: TerminalMuxTargetClientMessage,
  requestId?: string,
): TerminalMuxClientFrame {
return (classifyTerminalMuxClientMessage(message) !== 'target'
  && !isTargetTransferMessage(message)
  && message.type !== 'remote-window-targets-request') ? (() => {
    throw new Error(`terminal mux target message cannot carry ${message.type}`);
  })() : (() => {
const normalizedRequestId = asNonEmptyString(requestId);
return {
    type: 'mux-target-message',
    payload: {
      ...(normalizedRequestId ? { requestId: normalizedRequestId } : {}),
      message,
    },
  };
})();
}

export function buildTerminalMuxChannelOpen(
  payload: Extract<TerminalMuxClientFrame, { type: 'mux-channel-open' }>['payload'],
): TerminalMuxClientFrame {
const channelId = asNonEmptyString(payload.channelId);
const sessionName = asNonEmptyString(payload.sessionName);
return (!channelId) ? (() => {
    throw new Error('terminal mux channelId is required');
  })() : (!sessionName) ? (() => {
    throw new Error('terminal mux sessionName is required');
  })() : (() => {
return {
    type: 'mux-channel-open',
    payload: {
      ...payload,
      channelId,
      sessionName,
    },
  };
})();
}

export function buildTerminalMuxChannelMessage(
  channelId: string,
  message: TerminalMuxChannelClientMessage,
): TerminalMuxClientFrame {
const normalizedChannelId = asNonEmptyString(channelId);
return (!normalizedChannelId) ? (() => {
    throw new Error('terminal mux channelId is required');
  })() : (!isTerminalMuxChannelClientMessage(message)) ? (() => {
const invalidMessage: unknown = message;
const invalidType = isRecord(invalidMessage) && typeof invalidMessage.type === 'string'
      ? invalidMessage.type
      : '<missing>';
const lane = invalidType === '<missing>'
      ? 'invalid'
      : classifyTerminalMuxClientMessage(invalidMessage as Pick<BridgeClientMessage, 'type'>);
return (lane !== 'invalid') ? (() => {
      throw new Error(`terminal mux channel message cannot carry ${invalidType}`);
    })() : (() => {
throw new Error(`terminal mux channel message type ${invalidType} is not registered`);
})();
})() : (() => {
return {
    type: 'mux-channel-message',
    payload: {
      channelId: normalizedChannelId,
      message,
    },
  };
})();
}

export function buildTerminalMuxChannelBinary(
  channelId: string,
  dataBase64: string,
): TerminalMuxClientFrame {
const normalizedChannelId = asNonEmptyString(channelId);
return (!normalizedChannelId) ? (() => {
    throw new Error('terminal mux channelId is required');
  })() : (typeof dataBase64 !== 'string') ? (() => {
    throw new Error('terminal mux channel binary dataBase64 is required');
  })() : (() => {
return {
    type: 'mux-channel-binary',
    payload: {
      channelId: normalizedChannelId,
      dataBase64,
    },
  };
})();
}

export function buildTerminalMuxPing(sentAt: number): TerminalMuxClientFrame {
return (!Number.isSafeInteger(sentAt) || sentAt < 0) ? (() => {
    throw new Error('terminal mux ping sentAt must be a non-negative safe integer');
  })() : (() => {
return {
    type: 'mux-ping',
    payload: { sentAt },
  };
})();
}

export function buildTerminalMuxServerChannelMessage(
  channelId: string,
  message: BridgeServerMessage,
): TerminalMuxServerFrame {
const normalizedChannelId = asNonEmptyString(channelId);
return (!normalizedChannelId) ? (() => {
    throw new Error('terminal mux channelId is required');
  })() : (message.type === 'terminal-snapshot-result') ? (() => {
    throw new Error('terminal mux channel message cannot carry terminal-snapshot-result');
  })() : (() => {
return {
    type: 'mux-channel-message',
    payload: {
      channelId: normalizedChannelId,
      message,
    },
  };
})();
}

export function buildTerminalMuxServerTargetMessage(
  message: TerminalMuxTargetServerMessage,
  requestId?: string,
): TerminalMuxServerFrame {
  const normalizedRequestId = asNonEmptyString(requestId);
  return {
    type: 'mux-target-message',
    payload: {
      ...(normalizedRequestId ? { requestId: normalizedRequestId } : {}),
      message,
    },
  };
}

export function buildTerminalMuxError(
  code: TerminalMuxErrorCode,
  message: string,
  channelId?: string,
): TerminalMuxServerFrame {
  const normalizedChannelId = asNonEmptyString(channelId);
  return {
    type: 'mux-error',
    payload: {
      code,
      message,
      ...(normalizedChannelId ? { channelId: normalizedChannelId } : {}),
    },
  };
}

export function buildTerminalMuxUnwrappedSessionMessageError(messageType: string): TerminalMuxServerFrame {
  return buildTerminalMuxError(
    'mux_unwrapped_session_message',
    `session-bound message ${messageType} must be sent inside mux-channel-message`,
  );
}

type TerminalMuxClientFrameValidatorTable = {
  readonly [K in TerminalMuxClientFrame['type']]: (payload: Record<string, unknown>) => boolean;
};

const RAW_TERMINAL_MUX_CLIENT_FRAME_VALIDATOR_TABLE: TerminalMuxClientFrameValidatorTable = {
  'mux-hello': (payload) =>
    payload.version === TERMINAL_MUX_PROTOCOL_VERSION
    && Boolean(asNonEmptyString(payload.clientInstanceId)),
  'mux-target-message': (payload) =>
    isRecord(payload.message)
    && typeof payload.message.type === 'string'
    && (isTerminalMuxTargetClientMessageType(payload.message.type) || isTargetTransferMessage(payload.message))
    && (
      payload.message.type !== 'terminal-snapshot-request'
      || isTerminalSnapshotRequestPayload(payload.message.payload)
    ),
  'mux-channel-open': (payload) =>
    Boolean(asNonEmptyString(payload.channelId))
    && Boolean(asNonEmptyString(payload.sessionName))
    && (typeof payload.backend === 'undefined' || isTerminalBackendKind(payload.backend))
    && (typeof payload.expectedSessionIdentity === 'undefined' || Boolean(asNonEmptyString(payload.expectedSessionIdentity)))
    && (typeof payload.existingOnly === 'undefined' || payload.existingOnly === true)
    && (typeof payload.bodySubscribed === 'undefined' || typeof payload.bodySubscribed === 'boolean'),
  'mux-channel-message': (payload) =>
    Boolean(asNonEmptyString(payload.channelId))
    && isRecord(payload.message)
    && typeof payload.message.type === 'string'
    && classifyTerminalMuxClientMessage(payload.message as Pick<BridgeClientMessage, 'type'>) === 'channel',
  'mux-channel-binary': (payload) =>
    Boolean(asNonEmptyString(payload.channelId)) && typeof payload.dataBase64 === 'string',
  'mux-channel-close': (payload) => Boolean(asNonEmptyString(payload.channelId)),
  'mux-ping': (payload) => hasFiniteNumber(payload.sentAt),
};

export const TERMINAL_MUX_CLIENT_FRAME_VALIDATOR_TABLE: TerminalMuxClientFrameValidatorTable =
  Object.freeze(RAW_TERMINAL_MUX_CLIENT_FRAME_VALIDATOR_TABLE);

export function isTerminalMuxClientFrame(value: unknown): value is TerminalMuxClientFrame {
return (!isRecord(value) || typeof value.type !== 'string' || !isRecord(value.payload)) ? (() => {
    return false;
  })() : (!Object.prototype.hasOwnProperty.call(TERMINAL_MUX_CLIENT_FRAME_VALIDATOR_TABLE, value.type)) ? (() => {
    return false;
  })() : (() => {
return TERMINAL_MUX_CLIENT_FRAME_VALIDATOR_TABLE[value.type as TerminalMuxClientFrame['type']](value.payload);
})();
}

type TerminalMuxServerFrameValidatorTable = {
  readonly [K in TerminalMuxServerFrame['type']]: (payload: Record<string, unknown>) => boolean;
};

const RAW_TERMINAL_MUX_SERVER_FRAME_VALIDATOR_TABLE: TerminalMuxServerFrameValidatorTable = {
  'mux-ready': (payload) =>
    payload.version === TERMINAL_MUX_PROTOCOL_VERSION
    && isRecord(payload.capabilities)
    && payload.capabilities.version === TERMINAL_MUX_PROTOCOL_VERSION
    && payload.capabilities.channelEnvelope === true
    && payload.capabilities.targetMessages === true,
  'mux-target-message': (payload) =>
    isRecord(payload.message)
    && typeof payload.message.type === 'string'
    && (
      payload.message.type !== 'terminal-snapshot-result'
      || isTerminalSnapshotResultPayload(payload.message.payload)
    ),
  'mux-channel-opened': (payload) =>
    Boolean(asNonEmptyString(payload.channelId))
    && Boolean(asNonEmptyString(payload.sessionName))
    && (typeof payload.stableId === 'undefined' || Boolean(asNonEmptyString(payload.stableId))),
  'mux-channel-message': (payload) =>
    Boolean(asNonEmptyString(payload.channelId))
    && isRecord(payload.message)
    && typeof payload.message.type === 'string'
    && payload.message.type !== 'terminal-snapshot-result',
  'mux-channel-closed': (payload) =>
    Boolean(asNonEmptyString(payload.channelId)) && typeof payload.reason === 'string',
  'mux-pong': (payload) =>
    hasFiniteNumber(payload.sentAt) && hasFiniteNumber(payload.receivedAt),
  'mux-error': (payload) =>
    typeof payload.code === 'string' && typeof payload.message === 'string',
};

export const TERMINAL_MUX_SERVER_FRAME_VALIDATOR_TABLE: TerminalMuxServerFrameValidatorTable =
  Object.freeze(RAW_TERMINAL_MUX_SERVER_FRAME_VALIDATOR_TABLE);

export function isTerminalMuxServerFrame(value: unknown): value is TerminalMuxServerFrame {
return (!isRecord(value) || typeof value.type !== 'string' || !isRecord(value.payload)) ? (() => {
    return false;
  })() : (!Object.prototype.hasOwnProperty.call(TERMINAL_MUX_SERVER_FRAME_VALIDATOR_TABLE, value.type)) ? (() => {
    return false;
  })() : (() => {
return TERMINAL_MUX_SERVER_FRAME_VALIDATOR_TABLE[value.type as TerminalMuxServerFrame['type']](value.payload);
})();
}

export function validateTerminalMuxChannelEnvelope(
  frame: Pick<TerminalMuxClientFrame | TerminalMuxServerFrame, 'type' | 'payload'>,
  options: {
    hasChannel: (channelId: string) => boolean;
    expectedChannelId?: string;
  },
): { ok: true; channelId: string } | { ok: false; error: TerminalMuxServerFrame } {
return (!isRecord(frame.payload) || !('channelId' in frame.payload)) ? (() => {
    return {
      ok: false,
      error: buildTerminalMuxError('mux_protocol_invalid', 'mux frame is missing channelId'),
    };
  })() : (() => {
const channelId = asNonEmptyString(frame.payload.channelId);
return (!channelId) ? (() => {
    return {
      ok: false,
      error: buildTerminalMuxError('mux_protocol_invalid', 'mux frame has empty channelId'),
    };
  })() : (() => {
const expectedChannelId = asNonEmptyString(options.expectedChannelId);
return (expectedChannelId && expectedChannelId !== channelId) ? (() => {
    return {
      ok: false,
      error: buildTerminalMuxError('mux_channel_mismatch', `mux channel ${channelId} does not match expected channel ${expectedChannelId}`, channelId),
    };
  })() : (!options.hasChannel(channelId)) ? (() => {
    return {
      ok: false,
      error: buildTerminalMuxError('mux_unknown_channel', `mux channel ${channelId} is not open`, channelId),
    };
  })() : (() => {
return { ok: true, channelId };
})();
})();
})();
}
