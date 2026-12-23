// @policy-table
import { evaluateFrameDispatchTable, type FrameDispatchRow } from '@zterm/shared';
import {
  buildConnectedHeadRefreshPlan,
  buildSessionClosedUpdates,
  buildSessionConnectedUpdates,
  buildSessionScheduleListLoadingState,
} from './session-transport-open-helpers';
import { hasSessionLocalWindow } from './session-buffer-planner-helpers';
import { normalizeIncomingBufferPayload, normalizeTerminalCursorState } from '../lib/wire-ingress/buffer-wire-normalize';
import { runtimeDebugPrechecked, setRuntimeDebugEnabled } from '../lib/runtime-debug';
import {
  FILE_TRANSFER_MESSAGE_TYPES,
  isFileTransferMessage,
  type FileTransferMessage,
} from '../lib/file-transfer-message-runtime';
import { type RemoteWindowControlMessage } from '../lib/remote-window-message-runtime';
import { handleTerminalInputAck } from './session-context-input-runtime';
import type { SessionReconnectStore } from '../lib/session-reconnect-store';
import type {
  ClientMessage,
  Host,
  ServerMessage,
  Session,
  SessionBufferState,
  SessionScheduleState,
  TerminalBufferPayload,
  TerminalCursorState,
} from '../lib/types';
import type { BridgeTransportSocket } from '../lib/traversal/types';
import type { SessionHeartbeatStore } from '../lib/session-heartbeat-store';
import type { SessionTailRefreshStore } from '../lib/session-tail-refresh-store';
import { deletePendingSessionTransportOpenIntent } from './session-context-open-intent-store';
import type { ImagePasteWaiterRuntime } from './session-context-transfer-runtime';

interface MutableRefObject<T> {
  current: T;
}

interface RuntimeDebugFn {
  (event: string, payload?: Record<string, unknown>): void;
}

interface FileTransferDispatcher {
  dispatch: (msg: FileTransferMessage) => unknown;
}

interface RemoteWindowMessageDispatcher {
  dispatch: (msg: RemoteWindowControlMessage) => unknown;
}

export interface HandleSocketServerMessageOptions {
  params: {
    sessionId: string;
    host: Host;
    ws: BridgeTransportSocket;
    debugScope: 'connect' | 'reconnect';
    rawFrameBytes?: number;
    onConnected: () => void;
    onFailure: (message: string, retryable: boolean) => void;
    onClosed: (reason?: string, code?: string) => void;
  };
  msg: ServerMessage;
  recordRelayHostConnection?: (daemonHostId: string) => void;
  refs: {
    stateRef: MutableRefObject<{ sessions: Session[]; activeSessionId: string | null }>;
    scheduleStatesRef: MutableRefObject<Record<string, SessionScheduleState>>;
    lastHeadRequestAtRef: MutableRefObject<Map<string, number>>;
    heartbeatStore: SessionHeartbeatStore;
  };
  settleSessionPullState: (sessionId: string, payload: TerminalBufferPayload) => void;
  runtimeDebug: RuntimeDebugFn;
  isSessionTransportActive: (sessionId: string) => boolean;
  shouldAcceptSessionLiveBuffer?: (sessionId: string) => boolean;
  summarizeBufferPayload: (payload: TerminalBufferPayload) => Record<string, unknown>;
  applyIncomingBufferSync: (sessionId: string, payload: TerminalBufferPayload) => void;
  handleBufferHead: (
    sessionId: string,
    latestRevision: number,
    latestEndIndex: number,
    availableStartIndex?: number,
    availableEndIndex?: number,
    cursor?: TerminalCursorState | null,
    cursorKeysApp?: boolean,
  ) => void;
  setScheduleStateForSession: (
    sessionId: string,
    nextState:
      | SessionScheduleState
      | ((current: SessionScheduleState) => SessionScheduleState),
  ) => void;
  setSessionTitleSync: (id: string, title: string) => void;
  fileTransferMessageRuntime: FileTransferDispatcher;
  remoteWindowMessageRuntime?: RemoteWindowMessageDispatcher;
  imagePasteWaiterRuntime?: ImagePasteWaiterRuntime;
  updateSessionSync: (id: string, updates: Partial<Session>) => void;
  handleAttachmentError?: (message: string, code?: string) => void;
}

interface SessionSocketFrameDispatchContext {
  readonly options: HandleSocketServerMessageOptions;
  readonly currentSession: Session | null;
  readonly shouldPromoteConnectedFromLiveBuffer: boolean;
  readonly shouldAcceptLiveBufferPayload: boolean;
}

const IMAGE_PASTE_DIRECT_ERROR_CODES = new Set([
  'paste_image_failed',
  'herdr_file_transfer_unsupported',
  'paste_image_no_pending',
]);
const IMAGE_PASTE_NOT_READY_CODES = new Set(['session_not_ready', 'session_required']);
const ATTACHMENT_ERROR_CODES = new Set([
  'attachment_read_failed',
  'attach_file_failed',
  'attach_file_size_mismatch',
]);
const SESSION_BUSINESS_ERROR_CODES = new Set([
  'paste_image_failed',
  'herdr_file_transfer_unsupported',
  'paste_image_no_pending',
  'session_not_ready',
  'session_required',
  'attachment_read_failed',
]);

interface SessionErrorRuleRow {
  readonly match: (code: string | undefined) => boolean;
  readonly handle: (
    payload: Extract<ServerMessage, { type: 'error' }>['payload'],
    options: HandleSocketServerMessageOptions,
  ) => boolean;
}

const SESSION_ERROR_DISPATCH_TABLE: readonly SessionErrorRuleRow[] = [
  {
    match: (code) => Boolean(code && IMAGE_PASTE_DIRECT_ERROR_CODES.has(code)),
    handle: (payload, { params, imagePasteWaiterRuntime, runtimeDebug }) => {
      imagePasteWaiterRuntime?.reject(params.sessionId, payload.message);
      runtimeDebug(`session.ws.${params.debugScope}.image-paste-failed`, {
        sessionId: params.sessionId,
        code: payload.code,
        message: payload.message,
      });
      return true;
    },
  },
  {
    match: (code) => Boolean(code && IMAGE_PASTE_NOT_READY_CODES.has(code)),
    handle: (payload, { params, imagePasteWaiterRuntime, runtimeDebug }) => {
return (!imagePasteWaiterRuntime?.reject(params.sessionId, payload.message)) ? (() => { return false; })() : (() => {
runtimeDebug(`session.ws.${params.debugScope}.image-paste-failed`, {
        sessionId: params.sessionId,
        code: payload.code,
        message: payload.message,
      });
return true;
})();
},
  },
  {
    match: (code) => Boolean(code && ATTACHMENT_ERROR_CODES.has(code)),
    handle: (payload, { params, handleAttachmentError, runtimeDebug }) => {
      handleAttachmentError?.(payload.message, payload.code);
      runtimeDebug(`session.ws.${params.debugScope}.attachment-read-failed`, {
        sessionId: params.sessionId,
        code: payload.code,
        message: payload.message,
      });
      return true;
    },
  },
  {
    match: (code) => code === 'tmux_session_unavailable',
    handle: (payload, { params, refs, runtimeDebug }) => {
      runtimeDebug(`session.ws.${params.debugScope}.remote-session-unavailable`, {
        sessionId: params.sessionId,
        code: payload.code,
        message: payload.message,
        activeSessionId: refs.stateRef.current.activeSessionId,
      });
      params.onFailure(payload.message, true);
      return true;
    },
  },
  {
    match: (code) => code === 'tmux_session_killed',
    handle: (payload, { params, refs, runtimeDebug }) => {
      runtimeDebug(`session.ws.${params.debugScope}.remote-session-missing`, {
        sessionId: params.sessionId,
        code: payload.code,
        message: payload.message,
        activeSessionId: refs.stateRef.current.activeSessionId,
      });
      params.ws.onopen = null;
      params.ws.onmessage = null;
      params.ws.onerror = null;
      params.ws.onclose = null;
      params.onClosed(payload.message || payload.code);
      return true;
    },
  },
  {
    match: (code) => Boolean(code && SESSION_BUSINESS_ERROR_CODES.has(code)),
    handle: (payload, { params, runtimeDebug }) => {
      runtimeDebug(`session.ws.${params.debugScope}.business-error`, {
        sessionId: params.sessionId,
        code: payload.code,
        message: payload.message,
      });
      return true;
    },
  },
];

const SESSION_SOCKET_FRAME_DISPATCH_TABLE: readonly FrameDispatchRow<
  ServerMessage,
  SessionSocketFrameDispatchContext,
  void
>[] = [
  {
    on: ['remote-window-shortcuts-state', 'remote-window-move-app-to-display-result', 'remote-window-encoder-priority-result'],
    handle: (msg, { options }) => {
      options.remoteWindowMessageRuntime?.dispatch(msg as Extract<ServerMessage, { type: 'remote-window-shortcuts-state' | 'remote-window-move-app-to-display-result' | 'remote-window-encoder-priority-result' }>);
    },
  },
  {
    on: 'connected',
    handle: (raw, { options, currentSession }) => {
      const msg = raw as Extract<ServerMessage, { type: 'connected' }>;
      ((msg.payload.daemonHostId) ? (() => {
        options.recordRelayHostConnection?.(msg.payload.daemonHostId);
      })() : undefined);
      options.updateSessionSync(options.params.sessionId, buildSessionConnectedUpdates({
        daemonHostId: msg.payload.daemonHostId,
        reliableInputSupported: msg.payload.capabilities?.reliableInput?.version === 1,
      }));
      ((currentSession?.state !== 'connected') ? (() => {
        options.params.onConnected();
      })() : undefined);
    },
  },
  {
    on: 'buffer-sync',
    handle: (raw, { options, shouldAcceptLiveBufferPayload, shouldPromoteConnectedFromLiveBuffer }) => {
const msg = raw as Extract<ServerMessage, { type: 'buffer-sync' }>;
const { params } = options;
return (!shouldAcceptLiveBufferPayload) ? (() => {
        options.runtimeDebug(`session.ws.${params.debugScope}.buffer-sync.inactive-drop`, {
          sessionId: params.sessionId,
          activeSessionId: options.refs.stateRef.current.activeSessionId,
          lineCount: Array.isArray(msg.payload.lines) ? msg.payload.lines.length : 0,
          revision: msg.payload.revision,
          startIndex: msg.payload.startIndex,
          endIndex: msg.payload.endIndex,
        });
        return;
      })() : (() => {
((shouldPromoteConnectedFromLiveBuffer) ? (() => {
        params.onConnected();
      })() : undefined);
const rev = Math.max(0, Math.floor(msg.payload.revision || 0));
runtimeDebugPrechecked('terminal.performance.trace', {
        sessionId: params.sessionId,
        traceId: `${params.sessionId}:${rev}`,
        mirrorRevision: rev,
        subscriberId: params.sessionId,
        stage: 'client-rx',
        at: Date.now(),
        bytes: Number.isFinite(params.rawFrameBytes) ? Math.max(0, Math.floor(params.rawFrameBytes || 0)) : 0,
        lineCount: Array.isArray(msg.payload.lines) ? msg.payload.lines.length : 0,
      });
options.settleSessionPullState(params.sessionId, msg.payload);
options.runtimeDebug(`session.ws.${params.debugScope}.buffer-sync`, {
        sessionId: params.sessionId,
        payload: options.summarizeBufferPayload(msg.payload),
        activeSessionId: options.refs.stateRef.current.activeSessionId,
      });
options.applyIncomingBufferSync(params.sessionId, normalizeIncomingBufferPayload(msg.payload));
})();
},
  },
  {
    on: 'buffer-head',
    handle: (raw, { options, shouldAcceptLiveBufferPayload, shouldPromoteConnectedFromLiveBuffer }) => {
const msg = raw as Extract<ServerMessage, { type: 'buffer-head' }>;
const { params } = options;
return (!shouldAcceptLiveBufferPayload) ? (() => {
        options.runtimeDebug(`session.ws.${params.debugScope}.buffer-head.inactive-drop`, {
          sessionId: params.sessionId,
          activeSessionId: options.refs.stateRef.current.activeSessionId,
          revision: msg.payload.revision,
          latestEndIndex: msg.payload.latestEndIndex,
          availableStartIndex: msg.payload.availableStartIndex ?? null,
          availableEndIndex: msg.payload.availableEndIndex ?? null,
        });
        return;
      })() : (() => {
((shouldPromoteConnectedFromLiveBuffer) ? (() => {
        params.onConnected();
      })() : undefined);
options.handleBufferHead(
        params.sessionId,
        Math.max(0, Math.floor(msg.payload.revision || 0)),
        Math.max(0, Math.floor(msg.payload.latestEndIndex || 0)),
        Number.isFinite(msg.payload.availableStartIndex) ? Math.max(0, Math.floor(msg.payload.availableStartIndex || 0)) : undefined,
        Number.isFinite(msg.payload.availableEndIndex) ? Math.max(0, Math.floor(msg.payload.availableEndIndex || 0)) : undefined,
        normalizeTerminalCursorState(msg.payload.cursor),
        typeof msg.payload.cursorKeysApp === 'boolean' ? msg.payload.cursorKeysApp : undefined,
      );
})();
},
  },
  {
    on: 'schedule-state',
    handle: (raw, { options }) => {
      const msg = raw as Extract<ServerMessage, { type: 'schedule-state' }>;
      options.setScheduleStateForSession(options.params.sessionId, {
        sessionName: msg.payload.sessionName,
        jobs: msg.payload.jobs,
        loading: false,
        lastEvent: options.refs.scheduleStatesRef.current[options.params.sessionId]?.lastEvent,
      });
    },
  },
  {
    on: 'schedule-event',
    handle: (raw, { options }) => {
      const msg = raw as Extract<ServerMessage, { type: 'schedule-event' }>;
      options.setScheduleStateForSession(options.params.sessionId, (current) => ({
        ...current,
        sessionName: msg.payload.sessionName,
        loading: false,
        lastEvent: msg.payload,
      }));
    },
  },
  {
    on: 'schedule-error',
    handle: (raw, { options }) => {
      const msg = raw as Extract<ServerMessage, { type: 'schedule-error' }>;
      options.setScheduleStateForSession(options.params.sessionId, (current) => ({
        ...current,
        sessionName: msg.payload.sessionName || current.sessionName,
        loading: false,
        error: msg.payload.message,
      }));
    },
  },
  {
    on: 'debug-control',
    handle: (raw, { options }) => {
      const msg = raw as Extract<ServerMessage, { type: 'debug-control' }>;
      setRuntimeDebugEnabled(Boolean(msg.payload.enabled));
      options.runtimeDebug('session.runtime-debug.control', {
        sessionId: options.params.sessionId,
        enabled: Boolean(msg.payload.enabled),
        reason: msg.payload.reason || 'remote-control',
      });
    },
  },
  {
    on: 'title',
    handle: (raw, { options }) => {
      options.setSessionTitleSync(options.params.sessionId, (raw as Extract<ServerMessage, { type: 'title' }>).payload);
    },
  },
  {
    on: 'image-pasted',
    handle: (_raw, { options }) => {
      options.imagePasteWaiterRuntime?.resolve(options.params.sessionId);
    },
  },
  {
    on: FILE_TRANSFER_MESSAGE_TYPES,
    handle: (msg, { options }) => {
      ((isFileTransferMessage(msg)) ? (() => {
        options.fileTransferMessageRuntime.dispatch(msg);
      })() : undefined);
    },
  },
  {
    on: 'input-ack',
    handle: (raw, { options }) => {
      handleTerminalInputAck(options.params.sessionId, (raw as Extract<ServerMessage, { type: 'input-ack' }>).payload);
    },
  },
  {
    on: 'error',
    handle: (raw, { options }) => {
      const { payload } = raw as Extract<ServerMessage, { type: 'error' }>;
      for (const rule of SESSION_ERROR_DISPATCH_TABLE) {
        for (let __policyOnce6 = (rule.match(payload.code) && rule.handle(payload, options)) ? 1 : 0; __policyOnce6-- > 0;) {
          return;
        }
      }
      options.params.onFailure(payload.message, payload.code !== 'unauthorized');
    },
  },
  {
    on: 'closed',
    handle: (raw, { options }) => {
      const reason = (raw as Extract<ServerMessage, { type: 'closed' }>).payload.reason || 'socket closed';
      options.imagePasteWaiterRuntime?.reject(options.params.sessionId, reason);
      options.params.onFailure(reason, true);
    },
  },
  {
    on: 'pong',
    handle: (_raw, { options }) => {
      options.refs.heartbeatStore.recordPong(options.params.sessionId, Date.now());
    },
  },
];

export function handleSocketServerMessageRuntime(options: HandleSocketServerMessageOptions) {
  const { params, msg } = options;
  const currentSession = options.refs.stateRef.current.sessions.find((item) => item.id === params.sessionId) || null;
  const shouldPromoteConnectedFromLiveBuffer =
    Boolean(currentSession)
    && currentSession!.state !== 'connected'
    && (msg.type === 'buffer-sync' || msg.type === 'buffer-head');
  const shouldAcceptLiveBufferPayload = options.shouldAcceptSessionLiveBuffer
    ? options.shouldAcceptSessionLiveBuffer(params.sessionId)
    : options.isSessionTransportActive(params.sessionId);

  evaluateFrameDispatchTable(SESSION_SOCKET_FRAME_DISPATCH_TABLE, msg, {
    options,
    currentSession,
    shouldPromoteConnectedFromLiveBuffer,
    shouldAcceptLiveBufferPayload,
  });
}

export function handleSocketConnectedBaselineRuntime(options: {
  sessionId: string;
  sessionName: string;
  ws: BridgeTransportSocket;
  refs: {
    stateRef: MutableRefObject<{ sessions: Session[]; activeSessionId: string | null }>;
    tailRefreshStore: SessionTailRefreshStore;
    lastConnectedBaselineAtRef: MutableRefObject<Map<string, number>>;
    connectedBaselineBurstGuardRef: MutableRefObject<Set<string>>;
  };
  readSessionBufferSnapshot: (sessionId: string) => SessionBufferState;
  applyTransportDiagnostics: (sessionId: string, socket: BridgeTransportSocket) => void;
  updateSessionSync: (id: string, updates: Partial<Session>) => void;
  setScheduleStateForSession: (
    sessionId: string,
    nextState:
      | SessionScheduleState
      | ((current: SessionScheduleState) => SessionScheduleState),
  ) => void;
  sendSocketPayload: (sessionId: string, ws: BridgeTransportSocket, data: string | ArrayBuffer) => void;
  isSessionTransportActive: (sessionId: string) => boolean;
  requestSessionBufferHead: (
    sessionId: string,
    ws?: BridgeTransportSocket | null,
    options?: { force?: boolean; trackProbe?: boolean },
  ) => boolean;
  incrementConnectedSync: () => void;
}) {
  const hadLocalWindowBeforeConnected = hasSessionLocalWindow(
    options.readSessionBufferSnapshot(options.sessionId),
  );
  options.applyTransportDiagnostics(options.sessionId, options.ws);
  options.updateSessionSync(options.sessionId, buildSessionConnectedUpdates());
  options.setScheduleStateForSession(options.sessionId, (current) => (
    buildSessionScheduleListLoadingState(current, options.sessionName)
  ));
  const connectedHeadRefreshPlan = buildConnectedHeadRefreshPlan({
    shouldLiveRefresh: true,
    hadLocalWindowBeforeConnected,
  });
  ((connectedHeadRefreshPlan.shouldMarkPendingConnectTailRefresh) ? (() => {
    options.refs.tailRefreshStore.markPendingConnectTailRefresh(options.sessionId);
  })() : undefined);
  ((connectedHeadRefreshPlan.shouldRequestHead) ? (() => {
    options.requestSessionBufferHead(options.sessionId, options.ws, {
      force: true,
      trackProbe: false,
    });
  })() : undefined);
  options.sendSocketPayload(options.sessionId, options.ws, JSON.stringify({
    type: 'schedule-list',
    payload: { sessionName: options.sessionName },
  } satisfies ClientMessage));
  options.refs.lastConnectedBaselineAtRef.current.set(options.sessionId, Date.now());
  options.refs.connectedBaselineBurstGuardRef.current.add(options.sessionId);
  queueMicrotask(() => {
    options.refs.connectedBaselineBurstGuardRef.current.delete(options.sessionId);
  });
  options.incrementConnectedSync();
}

export function finalizeSocketFailureBaselineRuntime(options: {
  sessionId: string;
  message: string;
  markCompleted: () => boolean;
  refs: {
    pendingSessionTransportOpenIntentsRef: MutableRefObject<Map<string, unknown>>;
    reconnectStore: SessionReconnectStore;
  };
  cleanupSocket: (sessionId: string, shouldClose?: boolean) => void;
  writeSessionTransportToken: (sessionId: string, token: string | null) => string | null;
  updateSessionSync: (id: string, updates: Partial<Session>) => void;
  setScheduleStateForSession: (
    sessionId: string,
    nextState:
      | SessionScheduleState
      | ((current: SessionScheduleState) => SessionScheduleState),
  ) => void;
}) {
return (!options.markCompleted()) ? (() => {
    return {
      shouldContinue: false,
      manualClosed: false,
    };
  })() : (() => {
options.cleanupSocket(options.sessionId);
deletePendingSessionTransportOpenIntent(
    options.refs.pendingSessionTransportOpenIntentsRef.current as Parameters<typeof deletePendingSessionTransportOpenIntent>[0],
    options.sessionId,
  );
options.writeSessionTransportToken(options.sessionId, null);
options.updateSessionSync(
    options.sessionId,
    buildSessionClosedUpdates(options.message),
  );
options.setScheduleStateForSession(options.sessionId, (current) => ({
    ...current,
    loading: false,
    error: options.message,
  }));
const manualClosed = options.refs.reconnectStore.isManualClosed(options.sessionId);
return {
    shouldContinue: !manualClosed,
    manualClosed,
  };
})();
}
