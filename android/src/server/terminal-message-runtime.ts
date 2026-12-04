import type { RawData } from 'ws';
import {
  buildTerminalMuxError,
  buildTerminalMuxServerChannelMessage,
  buildTerminalMuxServerTargetMessage,
  buildTerminalMuxUnwrappedSessionMessageError,
  classifyTerminalMuxClientMessage,
} from '@zterm/shared/protocol';
import type {
  BridgeClientMessage as ClientMessage,
  BridgeServerMessage as ServerMessage,
  HostConfigMessage,
  TerminalSessionBackendKind,
  TerminalSnapshotRequestPayload,
  TerminalTransportServerFrame,
} from '@zterm/shared/protocol';
import type {
  BufferSyncRequestPayload,
} from '@zterm/shared/types';
import type {
  TerminalTransportSubscriber,
  TerminalSession,
  TerminalSessionTransport,
  SessionMirror,
  TerminalTransportConnection,
} from './terminal-runtime-types';
import type { DaemonTransportConnection } from './terminal-transport-runtime';
import {
  createDaemonControlGateway,
  type DaemonControlGatewayDeps,
  type DaemonControlGatewayRuntime,
} from './daemon-control-gateway-runtime';
import {
  clearSessionAttachHeartbeat,
  markSessionAttachHeartbeat,
} from './terminal-session-attach-lease-runtime';
import type { RemoteWindowCatalogRuntime } from './remote-window-catalog-runtime';
import {
  closeRustMediaBridgeSession,
  isRustMediaBridgeEligibleMessage,
  tryForwardToRustMediaService,
} from './rust-media-bridge';
import type { DaemonInputQueueRuntime } from './daemon-input-queue-runtime';
import { createTerminalMuxChannelRuntime } from './terminal-mux-channel-runtime';
import { createTerminalSnapshotReadRuntime } from './terminal-snapshot-read-runtime';
import {
  buildBufferHeadPayload,
  buildRequestedRangeBufferPayload,
} from './buffer-sync-contract';
import type {
  TerminalAttachmentClientMessage,
  TerminalAttachmentMessageRuntime,
} from './terminal-attachment-message-runtime';
import type {
  TerminalFileTransferClientMessage,
  TerminalFileTransferMessageRuntime,
} from './terminal-file-transfer-message-runtime';
import type {
  ResolvedTerminalSession,
  TerminalSourceMirrorSnapshot,
} from './terminal-source-adapter';

const TERMINAL_FILE_TRANSFER_MESSAGE_TYPES = new Set<TerminalFileTransferClientMessage['type']>([
  'paste-image-start',
  'paste-image',
  'paste-image-from-upload',
  'attach-file-start',
  'remote-screenshot-request',
  'file-list-request',
  'file-create-directory-request',
  'file-download-request',
  'file-upload-start',
  'file-upload-chunk',
  'file-upload-end',
]);

function isTerminalFileTransferMessageType(
  value: string,
): value is TerminalFileTransferClientMessage['type'] {
  return TERMINAL_FILE_TRANSFER_MESSAGE_TYPES.has(value as TerminalFileTransferClientMessage['type']);
}

export interface TerminalMessageRuntimeDeps {
  daemonHostId?: string;
  sessions: Map<string, TerminalTransportSubscriber>;
  sendTransportMessage: (transport: TerminalSessionTransport | null | undefined, message: TerminalTransportServerFrame) => void;
  sendMessage: (session: TerminalSession, message: ServerMessage) => void;
  normalizeBufferSyncRequestPayload: (
    session: TerminalSession,
    request: BufferSyncRequestPayload,
  ) => BufferSyncRequestPayload;
  getSessionMirror: (session: TerminalSession) => SessionMirror | null;
  sendBufferHeadToSession: (session: TerminalSession, mirror: SessionMirror) => void;
  enqueueRangeBufferSyncResponse: (
    session: TerminalSession,
    mirror: SessionMirror,
    request: BufferSyncRequestPayload,
  ) => 'queued' | 'missing-subscriber' | 'transport-not-open' | 'queue-full';
  scheduleMirrorLiveSync: (mirror: SessionMirror, delayMs?: number) => void;
  refreshMirrorHeadForSession: (session: TerminalSession, mirror: SessionMirror) => Promise<boolean>;
  releaseMirrorIfNoBodyDemand: (mirror: SessionMirror, reason: string) => boolean;
  captureSessionSnapshot: (
    session: ResolvedTerminalSession,
  ) => Promise<TerminalSourceMirrorSnapshot>;
  daemonInputQueue: DaemonInputQueueRuntime;
  closeSession: (session: TerminalSession, reason: string, notifyClient?: boolean) => void;
  fileTransferMessageRuntime: TerminalFileTransferMessageRuntime;
  attachmentMessageRuntime: TerminalAttachmentMessageRuntime;
  remoteWindowCatalogRuntime: Pick<RemoteWindowCatalogRuntime, 'listTargets' | 'setBrowserUserAgent'>;
  controlRuntimeDeps: DaemonControlGatewayDeps;
  channelMuxRuntime: {
    createMuxChannelSubscriber: (
      connection: TerminalTransportConnection,
      channelId: string,
    ) => TerminalTransportSubscriber;
    ensureMuxChannels: (connection: TerminalTransportConnection) => Map<string, string>;
    releaseMuxChannelSubscriber: (
      connection: TerminalTransportConnection,
      channelId: string,
    ) => void;
  };
}

export interface TerminalMessageRuntime {
  handleSessionOpen: (connection: TerminalTransportConnection, payload: HostConfigMessage) => TerminalTransportSubscriber | null;
  handleSessionTransportConnect: (
    connection: TerminalTransportConnection,
    payload: HostConfigMessage,
  ) => TerminalTransportSubscriber | null;
  handleMessage: (connection: TerminalTransportConnection, rawData: RawData, isBinary?: boolean) => Promise<void>;
  /** WS/传输断开时调用：停掉该连接发起的全部 remote-window 流，避免残留占用 capture */
  closeConnection: (connection: TerminalTransportConnection) => Promise<void>;
}

export function createGuardedBindResolvedSession(deps: {
  mirrors: ReadonlyMap<string, SessionMirror>;
  getMirrorKey: (sessionName: string, backend?: TerminalSessionBackendKind) => string;
  bindResolvedSession: (session: ResolvedTerminalSession) => void;
}): (session: ResolvedTerminalSession) => void {
  return (session) => {
    const mirror = deps.mirrors.get(
      deps.getMirrorKey(session.identity.sessionName, session.identity.backend),
    );
    if (mirror?.sessionIdentity && mirror.sessionIdentity !== session.identity.stableId) {
      throw new Error(
        `session name ${session.identity.sessionName} is already bound to a different live stable identity; refusing to rebind`,
      );
    }
    if (mirror && !mirror.sessionIdentity) {
      throw new Error(
        `session name ${session.identity.sessionName} has a mirror without established stable identity; refusing to adopt a new identity`,
      );
    }
    deps.bindResolvedSession(session);
  };
}

export function createTerminalMessageRuntime(
  deps: TerminalMessageRuntimeDeps,
): TerminalMessageRuntime {
  const controlGateway: DaemonControlGatewayRuntime = createDaemonControlGateway(
    deps.controlRuntimeDeps,
  );

  async function closeConnection(connection: TerminalTransportConnection) {
    closeRustMediaBridgeSession(connection.transportId);
  }

  const guardedBindResolvedSession = deps.controlRuntimeDeps.bindResolvedSession
    ? createGuardedBindResolvedSession({
        mirrors: deps.controlRuntimeDeps.mirrors,
        getMirrorKey: deps.controlRuntimeDeps.getMirrorKey,
        bindResolvedSession: deps.controlRuntimeDeps.bindResolvedSession,
      })
    : undefined;
  const muxRuntime = createTerminalMuxChannelRuntime({
    daemonHostId: deps.daemonHostId,
    sessions: deps.sessions,
    mirrors: deps.controlRuntimeDeps.mirrors,
    sendTransportMessage: deps.sendTransportMessage,
    createMuxChannelSubscriber: deps.channelMuxRuntime.createMuxChannelSubscriber,
    ensureMuxChannels: deps.channelMuxRuntime.ensureMuxChannels,
    releaseMuxChannelSubscriber: deps.channelMuxRuntime.releaseMuxChannelSubscriber,
    sanitizeSessionName: (input) => deps.controlRuntimeDeps.sanitizeSessionName(input),
    resolveExistingSession: deps.controlRuntimeDeps.resolveExistingSession,
    bindResolvedSession: guardedBindResolvedSession,
    attachTmux: (subscriber, payload) => deps.controlRuntimeDeps.attachTmux(subscriber, payload),
    closeSession: deps.closeSession,
    handleMessage: (connection, raw, isBinary) => handleMessage(connection, raw, isBinary),
    getVirtualMicCapabilities: () => ({
      supported: process.platform === 'darwin' || process.platform === 'linux' || process.platform === 'win32',
      sampleRate: 16000,
      channels: 1,
      backend: process.platform === 'darwin' ? 'blackhole' : process.platform === 'win32' ? 'wasapi' : 'coreaudio',
      deviceName: process.platform === 'darwin' ? 'BlackHole 2ch' : 'zterm-virtual-mic',
    }),
  });
  const handleMuxFrame = muxRuntime.handleMuxFrame;
  const sendMuxFrame = muxRuntime.sendMuxFrame;

  async function handleTerminalSnapshotRequest(
    connection: TerminalTransportConnection,
    request: TerminalSnapshotRequestPayload,
  ) {
    const resolveExistingSession = deps.controlRuntimeDeps.resolveExistingSession;
    if (!resolveExistingSession) {
      deps.sendTransportMessage(connection.transport, {
        type: 'error',
        payload: {
          message: 'terminal snapshot identity resolver is unavailable',
          code: 'snapshot_identity_resolver_unavailable',
        },
      });
      return;
    }

    const snapshotRuntime = createTerminalSnapshotReadRuntime({
      resolveExistingSession: (snapshotRequest) =>
        resolveExistingSession(snapshotRequest.stableId, snapshotRequest.backend),
      captureSessionSnapshot: deps.captureSessionSnapshot,
      buildBufferHeadPayload,
      buildRequestedRangeBufferPayload,
      sendSnapshotResult: (result) => {
        deps.sendTransportMessage(connection.transport, {
          type: 'terminal-snapshot-result',
          payload: result,
        });
      },
    });

    try {
      await snapshotRuntime.handleRequest(request);
    } catch (error) {
      deps.sendTransportMessage(connection.transport, {
        type: 'error',
        payload: {
          message: error instanceof Error ? error.message : 'terminal snapshot read failed',
          code: 'snapshot_read_failed',
        },
      });
    }
  }

  function sendSessionNotReadyError(
    session: TerminalSession,
    operation: 'buffer-head-request' | 'buffer-sync-request',
  ) {
    deps.sendMessage(session, {
      type: 'error',
      payload: {
        message: `${operation} requires a ready mirror`,
        code: 'session_not_ready',
      },
    });
  }

  function sendRemoteWindowMessage(
    connection: TerminalTransportConnection,
    message: ServerMessage,
  ) {
    if (connection.muxChannelId) {
      const channelId = connection.muxChannelId;
      const subscriberId = connection.muxChannelSubscriberId || connection.boundSubscriberId || '';
      if (!connection.muxChannelRegistry || connection.muxChannelRegistry.get(channelId) !== subscriberId) {
        return;
      }
      if (!connection.muxParentTransport || connection.muxParentTransport.readyState !== 1) {
        return;
      }
      deps.sendTransportMessage(
        connection.muxParentTransport,
        buildTerminalMuxServerChannelMessage(channelId, message),
      );
      return;
    }
    deps.sendTransportMessage(connection.transport, message);
  }

  function handleSessionOpen(connection: TerminalTransportConnection, payload: HostConfigMessage) {
    return controlGateway.handleSessionOpen(connection, payload);
  }

  function handleSessionTransportConnect(connection: TerminalTransportConnection, payload: HostConfigMessage) {
    return controlGateway.handleSessionTransportConnect(connection, payload);
  }

  async function handleMessage(connection: TerminalTransportConnection, rawData: RawData, isBinary = false) {
    const session = connection.boundSubscriberId ? deps.sessions.get(connection.boundSubscriberId) || null : null;
    if (isBinary) {
      if (!session) {
        deps.sendTransportMessage(connection.transport, {
          type: 'error',
          payload: { message: 'Binary payload requires an attached session transport', code: 'binary_requires_session' },
        });
        return;
      }
      const binaryBuffer = Buffer.isBuffer(rawData)
        ? rawData
        : Array.isArray(rawData)
          ? Buffer.concat(rawData)
          : Buffer.from(rawData as ArrayBuffer);
      deps.fileTransferMessageRuntime.handleBinaryPayload(session, binaryBuffer);
      return;
    }

    const text = typeof rawData === 'string'
      ? rawData
      : Buffer.isBuffer(rawData)
        ? rawData.toString('utf-8')
        : Array.isArray(rawData)
          ? Buffer.concat(rawData).toString('utf-8')
          : Buffer.from(rawData as ArrayBuffer).toString('utf-8');

    let message: ClientMessage;
    try {
      message = JSON.parse(text) as ClientMessage;
    } catch {
      if (!connection.boundSubscriberId) {
        deps.sendTransportMessage(connection.transport, {
          type: 'error',
          payload: { message: 'Plain text input requires an attached session transport', code: 'input_requires_session' },
        });
        return;
      }
      await deps.daemonInputQueue.handleInputMessage(connection, text);
      return;
    }

    if (typeof (message as { type?: unknown }).type === 'string' && (message as { type: string }).type.startsWith('mux-')) {
      // Mux frames are only ever carried by daemon transports (the daemon owns
      // the physical mux connection), so the narrower connection type holds.
      await handleMuxFrame(connection as DaemonTransportConnection, message);
      return;
    }

    if (connection.muxVersion) {
      const messageType = (message as { type?: unknown }).type;
      if (typeof messageType === 'string' && classifyTerminalMuxClientMessage(message) === 'target') {
        sendMuxFrame(connection, buildTerminalMuxError(
          'mux_protocol_invalid',
          `target message ${messageType} must be sent inside mux-target-message`,
        ));
        return;
      }
      if (typeof messageType === 'string' && classifyTerminalMuxClientMessage(message) === 'channel') {
        // remote-window-* are channel-lane business messages that ride the
        // same mux channel. The channel subscriber wrapper removes mux
        // metadata before this switch and owns the original channel envelope;
        // a physical mux connection must never guess a channel.
        sendMuxFrame(connection, buildTerminalMuxUnwrappedSessionMessageError(messageType));
        return;
      }
      if (typeof messageType === 'string' && classifyTerminalMuxClientMessage(message) === 'legacy') {
        sendMuxFrame(connection, buildTerminalMuxError(
          'mux_unwrapped_session_message',
          `legacy message ${messageType} is not valid after mux-ready`,
        ));
        return;
      }
      if (typeof messageType === 'string' && classifyTerminalMuxClientMessage(message) === 'observability') {
        sendMuxFrame(connection, buildTerminalMuxError(
          'mux_protocol_invalid',
          `debug observability message ${messageType} cannot use the terminal mux channel`,
        ));
        return;
      }
    }

    if (isTerminalFileTransferMessageType(message.type)) {
      await deps.fileTransferMessageRuntime.handleMessage(
        session,
        connection,
        message as TerminalFileTransferClientMessage,
      );
      return;
    }

    if (isRustMediaBridgeEligibleMessage(message.type)) {
      const forwarded = tryForwardToRustMediaService(connection.transportId, message, (reply) => {
        const replyType = String(reply.type || '');
        if (
          replyType === 'remote-clipboard-data'
          || replyType === 'virtual-mic-state'
          || replyType === 'remote-audio-state'
          || replyType === 'remote-audio-data'
        ) {
          if (connection.muxVersion) {
            sendMuxFrame(connection, buildTerminalMuxServerTargetMessage(reply as never));
          } else {
            deps.sendTransportMessage(connection.transport, reply as never);
          }
          return;
        }
        sendRemoteWindowMessage(connection, reply as never);
      });
      if (!forwarded) {
        const payload = (message as { payload?: { requestId?: string; streamId?: string } }).payload;
        sendRemoteWindowMessage(connection, {
          type: 'remote-window-error',
          payload: {
            requestId: payload?.requestId || '',
            ...(payload?.streamId ? { streamId: payload.streamId } : {}),
            code: 'remote_window_engine_unavailable',
            message: 'zterm-media-rs service is unavailable on this host',
          },
        });
      }
      return;
    }

    switch (message.type) {
      case 'session-open':
        try {
          handleSessionOpen(connection, message.payload);
        } catch (error) {
          deps.sendTransportMessage(connection.transport, {
            type: 'session-open-failed',
            payload: {
              openRequestId: message.payload?.openRequestId || '',
              message: error instanceof Error ? error.message : 'Invalid session-open payload',
              code: 'session_open_invalid',
            },
          });
        }
        break;
      case 'list-sessions':
        controlGateway.handleListSessions(connection, message);
        break;
      case 'terminal-snapshot-request':
        await handleTerminalSnapshotRequest(connection, message.payload);
        break;
      case 'pending-attachments-query':
      case 'attachment-history-query':
      case 'attachment-asset-request':
      case 'attachment-receipt':
        await deps.attachmentMessageRuntime.handleMessage(
          connection,
          message as TerminalAttachmentClientMessage,
        );
        break;
      case 'schedule-list':
        await controlGateway.handleScheduleControl(
          session,
          message,
          connection.transport,
          connection.transportId,
        );
        break;
      case 'schedule-upsert':
        await controlGateway.handleScheduleControl(
          session,
          message,
          connection.transport,
          connection.transportId,
        );
        break;
      case 'schedule-delete':
        await controlGateway.handleScheduleControl(
          session,
          message,
          connection.transport,
          connection.transportId,
        );
        break;
      case 'schedule-toggle':
        await controlGateway.handleScheduleControl(
          session,
          message,
          connection.transport,
          connection.transportId,
        );
        break;
      case 'schedule-run-now':
        await controlGateway.handleScheduleControl(
          session,
          message,
          connection.transport,
          connection.transportId,
        );
        break;
      case 'connect':
        try {
          const serverSession = handleSessionTransportConnect(connection, message.payload);
          if (serverSession) {
            void deps.controlRuntimeDeps.attachTmux(serverSession, message.payload).catch((error: unknown) => {
              deps.sendTransportMessage(connection.transport, {
                type: 'error',
                payload: {
                  message: error instanceof Error ? error.message : 'Invalid connect payload',
                  code: 'connect_payload_invalid',
                },
              });
            });
          }
        } catch (error) {
          deps.sendTransportMessage(connection.transport, {
            type: 'error',
            payload: {
              message: error instanceof Error ? error.message : 'Invalid connect payload',
              code: 'connect_payload_invalid',
            },
          });
        }
        break;
      case 'resize':
        if (!session) {
          deps.sendTransportMessage(connection.transport, {
            type: 'error',
            payload: { message: 'resize requires an attached session transport', code: 'session_required' },
          });
          break;
        }
        try {
          const resizeResult = deps.controlRuntimeDeps.handleAdaptiveResize?.(session, {
            cols: typeof message.payload?.cols === 'number' && Number.isFinite(message.payload.cols)
              ? message.payload.cols
              : undefined,
            rows: typeof message.payload?.rows === 'number' && Number.isFinite(message.payload.rows)
              ? message.payload.rows
              : undefined,
            widthMode: message.payload?.widthMode === 'adaptive-phone' ? 'adaptive-phone' : 'mirror-fixed',
          });
          if (resizeResult && !resizeResult.ok) {
            deps.sendMessage(session, {
              type: 'error',
              payload: {
                message: resizeResult.message,
                code: resizeResult.code,
              },
            });
          }
        } catch (error) {
          deps.sendTransportMessage(connection.transport, {
            type: 'error',
            payload: {
              message: error instanceof Error ? error.message : 'Resize failed',
              code: 'resize_failed',
            },
          });
        }
        break;
      case 'body-subscription': {
        if (!session) {
          deps.sendTransportMessage(connection.transport, {
            type: 'error',
            payload: { message: 'body-subscription requires an attached session transport', code: 'session_required' },
          });
          break;
        }
        if (message.payload?.version !== 1 || typeof message.payload.subscribed !== 'boolean') {
          deps.sendMessage(session, {
            type: 'error',
            payload: {
              message: 'body-subscription requires version=1 and boolean subscribed',
              code: 'body_subscription_invalid',
            },
          });
          break;
        }
        const wasBodySubscribed = session.bodySubscribed !== false;
        session.bodySubscribed = message.payload.subscribed;
        const mirror = deps.getSessionMirror(session);
        if (message.payload.subscribed) {
          markSessionAttachHeartbeat(session);
          // A renewal from an already-subscribed session is an attach
          // heartbeat, not a reattach. Attach work stays owned by the
          // false->true transition or by a missing mirror.
          if (wasBodySubscribed && mirror) {
            break;
          }
          if (mirror?.lifecycle === 'ready') {
            deps.sendBufferHeadToSession(session, mirror);
            deps.scheduleMirrorLiveSync(mirror, 0);
          } else {
            try {
              // A false->true reattach must restore the subscriber's current
              // width intent. The client re-sends its requested geometry with
              // the attach heartbeat, so the adaptive-phone lease owner can
              // reflow tmux width again. Absent geometry attaches unchanged
              // (mirror-fixed).
              const attachWidthMode = message.payload?.widthMode === 'adaptive-phone'
                ? 'adaptive-phone'
                : undefined;
              await deps.controlRuntimeDeps.attachTmux(session, {
                sessionName: session.sessionName,
                backend: session.backend,
                ...(attachWidthMode
                  ? {
                      widthMode: attachWidthMode,
                      cols: typeof message.payload?.cols === 'number' && Number.isFinite(message.payload.cols)
                        ? message.payload.cols
                        : undefined,
                      rows: typeof message.payload?.rows === 'number' && Number.isFinite(message.payload.rows)
                        ? message.payload.rows
                        : undefined,
                    }
                  : {}),
              });
              const restoredMirror = deps.getSessionMirror(session);
              if (restoredMirror?.lifecycle === 'ready') {
                deps.sendBufferHeadToSession(session, restoredMirror);
                deps.scheduleMirrorLiveSync(restoredMirror, 0);
              }
            } catch (error) {
              deps.sendMessage(session, {
                type: 'error',
                payload: {
                  message: error instanceof Error ? error.message : 'Body subscription attach failed',
                  code: 'body_subscription_attach_failed',
                },
              });
            }
          }
        } else {
          clearSessionAttachHeartbeat(session);
          if (mirror) {
            deps.releaseMirrorIfNoBodyDemand(mirror, 'body subscription released');
            deps.scheduleMirrorLiveSync(mirror, 0);
          }
        }
        break;
      }
      case 'buffer-head-request': {
        if (!session) {
          deps.sendTransportMessage(connection.transport, {
            type: 'error',
            payload: { message: 'buffer-head-request requires an attached session transport', code: 'session_required' },
          });
          break;
        }
        const mirror = deps.getSessionMirror(session);
        if (!mirror || mirror.lifecycle !== 'ready') {
          sendSessionNotReadyError(session, 'buffer-head-request');
          break;
        }
        // R1+R2: a single sub's head request no longer takes a private
        // per-sub path. sendBufferHeadToSession now routes through the
        // dedup'd broadcast, so 8 subs all asking within the cache window
        // share one mirror capture / one stringify.
        deps.sendBufferHeadToSession(session, mirror);
        break;
      }
      case 'buffer-sync-request': {
        if (!session) {
          deps.sendTransportMessage(connection.transport, {
            type: 'error',
            payload: { message: 'buffer-sync-request requires an attached session transport', code: 'session_required' },
          });
          break;
        }
        const mirror = deps.getSessionMirror(session);
        if (!mirror || mirror.lifecycle !== 'ready') {
          sendSessionNotReadyError(session, 'buffer-sync-request');
          break;
        }
        let request: BufferSyncRequestPayload;
        try {
          request = deps.normalizeBufferSyncRequestPayload(session, message.payload);
        } catch (error) {
          deps.sendMessage(session, {
            type: 'error',
            payload: {
              message: error instanceof Error ? error.message : 'Invalid buffer-sync-request',
              code: 'buffer_sync_request_invalid',
            },
          });
          break;
        }
        const enqueueResult = deps.enqueueRangeBufferSyncResponse(session, mirror, request);
        if (enqueueResult === 'queue-full') {
          deps.sendMessage(session, {
            type: 'error',
            payload: {
              message: 'buffer-sync request queue is full',
              code: 'buffer_sync_request_queue_full',
            },
          });
        }
        break;
      }
      case 'tmux-create-session':
        await controlGateway.handleTmuxControl(connection, message);
        break;
      case 'tmux-rename-session':
        await controlGateway.handleTmuxControl(connection, message);
        break;
      case 'tmux-kill-session':
        await controlGateway.handleTmuxControl(connection, message);
        break;
      case 'input':
        await deps.daemonInputQueue.handleInputMessage(connection, message.payload);
        break;
      case 'ping':
        deps.sendTransportMessage(connection.transport, { type: 'pong' });
        break;
      case 'close':
        if (!session) {
          connection.closeTransport('client requested close');
          break;
        }
        deps.closeSession(session, 'client requested close', false);
        break;
      case 'remote-window-targets-request':
        void deps.remoteWindowCatalogRuntime.listTargets(message.payload).then((payload) => {
          sendRemoteWindowMessage(connection, 'targets' in payload
            ? { type: 'remote-window-targets-response', payload }
            : { type: 'remote-window-error', payload });
        }).catch((error: unknown) => {
          sendRemoteWindowMessage(connection, {
            type: 'remote-window-error',
            payload: {
              requestId: message.payload.requestId || '',
              code: 'remote_window_catalog_failed',
              message: error instanceof Error ? error.message : 'remote window catalog failed',
            },
          });
        });
        break;
      case 'remote-window-browser-user-agent-request':
        void deps.remoteWindowCatalogRuntime.setBrowserUserAgent(message.payload).then((payload) => {
          sendRemoteWindowMessage(connection, { type: 'remote-window-browser-user-agent-result', payload });
        }).catch((error: unknown) => {
          sendRemoteWindowMessage(connection, {
            type: 'remote-window-error',
            payload: {
              requestId: message.payload.requestId,
              code: 'remote_window_browser_cdp_failed',
              message: error instanceof Error ? error.message : 'Chrome CDP UA control failed',
            },
          });
        });
        break;
      case 'remote-window-stream-start-request':
        sendRemoteWindowMessage(connection, {
          type: 'remote-window-error',
          payload: {
            requestId: message.payload.requestId || '',
            streamId: message.payload.streamId || '',
            code: 'remote_window_stream_protocol_unsupported',
            message: 'remote window stream start v1 is unsupported; use mediaPlanVersion 2',
          },
        });
        break;
    }
  }

  return {
    handleSessionOpen,
    handleSessionTransportConnect,
    handleMessage,
    closeConnection,
  };
}
