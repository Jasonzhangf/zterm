// @policy-table
import type { Host, HostConfigMessage, ServerMessage } from '../lib/types';
import { buildBodySubscriptionMessage } from './session-wire-helpers';
import type { SessionTerminalChannelRuntime, SessionTerminalChannelState } from '../lib/terminal-channel-mux-runtime';
import {
  ensureSessionTerminalChannel,
  getOpeningSessionTerminalChannelsForTarget,
  getSessionIdForTerminalChannel,
  getSessionTerminalChannel,
  updateSessionTerminalChannelName,
  updateSessionTerminalChannelState,
  TerminalMuxChannelNotOpenError,
  markTerminalChannelConnected,
} from '../lib/terminal-channel-mux-runtime';
import {
  clearSessionSupersededSockets,
  listTargetTransportRuntimes,
  getTargetTransportRuntime,
  getTargetTerminalTransport,
  getSessionRequestedTerminalGeometry,
  getSessionTargetControlTransport,
  getSessionTargetTerminalMuxReady,
  getSessionTargetTerminalTransport,
  getSessionTargetTransportRuntime,
  getSessionTransportHost,
  getSessionTransportResource,
  getSessionTransportRuntime,
  getSessionTransportSocket,
  getSessionTransportTargetKey,
  getTargetTransportTraversalDiagnostics,
  moveSessionTransportSocketToSuperseded,
  removeSessionTransportRuntime,
  setSessionTargetTerminalMuxReady,
  setSessionTargetTerminalTransport,
  setTargetTerminalMuxReady,
  setTargetTerminalTransport,
  setSessionRequestedTerminalGeometry,
  setSessionTargetControlTransport,
  setSessionTransportSocket,
  upsertSessionTransportRuntime,
  type SessionTransportHost,
  type SessionTransportRuntimeStore,
} from '../lib/session-transport-runtime';
import type { BridgeTransportSocket, TraversalDiagnostics } from '../lib/traversal/types';
import {
  buildTerminalMuxChannelMessage,
  buildTerminalMuxChannelOpen,
  buildTerminalMuxHello,
  isTerminalMuxServerFrame,
  type TerminalMuxCapabilities,
  type TerminalMuxTargetServerMessage,
  type TerminalMuxServerFrame,
} from '@zterm/shared/protocol';
import {
  SESSION_MUX_CHANNEL_OPENED_CHIPS,
  MUX_CHANNEL_OPENED_ADMISSION_TABLE,
  SESSION_MUX_OPEN_INTENT_CHIPS,
  MUX_CHANNEL_OPEN_INTENT_ADMISSION_TABLE,
  SESSION_MUX_OPEN_INTENT_ERROR_MESSAGE_TABLE,
  SESSION_MUX_READY_DISPATCH_CHIPS,
  MUX_READY_CHANNEL_DISPATCH_GATE_TABLE,
  type SessionMuxOpenIntentFailureReason,
} from './session-transport-mux-chips';

function estimateIncomingFrameBytes(data: string | ArrayBuffer) {
return (typeof data !== 'string') ? (() => {
    return data.byteLength;
  })() : (typeof TextEncoder !== 'undefined') ? (() => {
    return new TextEncoder().encode(data).byteLength;
  })() : (() => {
return data.length;
})();
}

export interface SessionContextTransportAccessors {
  readTargetTransportRuntimes: () => ReturnType<typeof listTargetTransportRuntimes>;
  readTargetTransportRuntime: (targetKey: string) => ReturnType<typeof getTargetTransportRuntime>;
  readTargetTerminalSocket: (targetKey: string) => BridgeTransportSocket | null;
  readSessionTransportResource: (sessionId: string) => ReturnType<typeof getSessionTransportResource>;
  readSessionTransportSocket: (sessionId: string) => BridgeTransportSocket | null;
  readSessionTraversalDiagnostics: (sessionId: string) => TraversalDiagnostics | null;
  readSessionTransportHost: (sessionId: string) => SessionTransportHost | null;
  readSessionTransportRuntime: (sessionId: string) => ReturnType<typeof getSessionTransportRuntime>;
  readSessionTargetRuntime: (sessionId: string) => ReturnType<typeof getSessionTargetTransportRuntime>;
  readSessionTargetKey: (sessionId: string) => string | null;
  readSessionTargetControlSocket: (sessionId: string) => BridgeTransportSocket | null;
  readSessionTargetTerminalSocket: (sessionId: string) => BridgeTransportSocket | null;
  readSessionTargetTerminalMuxReady: (sessionId: string) => boolean;
  readSessionTerminalChannel: (sessionId: string) => ReturnType<typeof getSessionTerminalChannel>;
  readSessionIdForTerminalChannel: (anchorSessionId: string, channelId: string) => string | null;
  readTargetSessionIdForTerminalChannel: (targetKey: string, channelId: string) => string | null;
  readOpeningSessionTerminalChannelsForTarget: (anchorSessionId: string) => ReturnType<typeof getOpeningSessionTerminalChannelsForTarget>;
  readOpeningTerminalChannelsForTarget: (
    targetKey: string,
    prioritySessionId?: string | null,
  ) => ReturnType<typeof getOpeningSessionTerminalChannelsForTarget>;
  readSessionRequestedTerminalGeometry: (sessionId: string) => ReturnType<typeof getSessionRequestedTerminalGeometry>;
  writeSessionTransportHost: (sessionId: string, host: SessionTransportHost) => ReturnType<typeof upsertSessionTransportRuntime>;
  writeSessionTransportSocket: (sessionId: string, socket: BridgeTransportSocket | null) => ReturnType<typeof setSessionTransportSocket>;
  writeSessionTargetControlSocket: (sessionId: string, socket: BridgeTransportSocket | null) => ReturnType<typeof setSessionTargetControlTransport>;
  writeSessionTargetTerminalSocket: (sessionId: string, socket: BridgeTransportSocket | null) => ReturnType<typeof setSessionTargetTerminalTransport>;
  writeSessionTargetTerminalMuxReady: (sessionId: string, ready: boolean) => ReturnType<typeof setSessionTargetTerminalMuxReady>;
  writeTargetTerminalSocket: (targetKey: string, socket: BridgeTransportSocket | null) => ReturnType<typeof setTargetTerminalTransport>;
  writeTargetTerminalMuxReady: (targetKey: string, ready: boolean) => ReturnType<typeof setTargetTerminalMuxReady>;
  ensureSessionTerminalChannel: (sessionId: string, options?: Parameters<typeof ensureSessionTerminalChannel>[2]) => ReturnType<typeof ensureSessionTerminalChannel>;
  writeSessionTerminalChannelName: (sessionId: string, sessionName: string) => ReturnType<typeof updateSessionTerminalChannelName>;
  writeSessionTerminalChannelState: (sessionId: string, state: SessionTerminalChannelState) => ReturnType<typeof updateSessionTerminalChannelState>;
  writeSessionRequestedTerminalGeometry: (
    sessionId: string,
    geometry: { cols?: number | null; rows?: number | null; widthMode?: 'adaptive-phone' | 'mirror-fixed' } | null,
  ) => ReturnType<typeof setSessionRequestedTerminalGeometry>;
  moveSessionTransportSocketAside: (sessionId: string) => ReturnType<typeof moveSessionTransportSocketToSuperseded>;
  clearSessionTransportRuntime: (sessionId: string) => ReturnType<typeof removeSessionTransportRuntime>;
  drainSessionSupersededSockets: (sessionId: string) => ReturnType<typeof clearSessionSupersededSockets>;
}

interface SessionTransportRuntimeStoreRef {
  current: SessionTransportRuntimeStore;
}

interface RuntimeDebugFn {
  (event: string, payload?: Record<string, unknown>): void;
}

function resolveIncomingMessageTypeFast(data: string): string | null {
const match = /"type"\s*:\s*"([^"]+)"/.exec(data);
return (!match || typeof match[1] !== 'string') ? (() => {
    return null;
  })() : (() => {
return match[1];
})();
}

export class SessionMuxOpenIntentError extends Error {
  constructor(public readonly reason: SessionMuxOpenIntentFailureReason) {
    super(SESSION_MUX_OPEN_INTENT_ERROR_MESSAGE_TABLE[reason]);
  }
}

export interface InvalidSessionMuxOpenIntent {
  sessionId: string;
  channelId: string;
  ws: BridgeTransportSocket;
  invalidIntent: SessionMuxOpenIntentError;
}

export function buildSessionMuxChannelOpenFrame(options: {
  channel: Pick<SessionTerminalChannelRuntime, 'channelId' | 'sessionName' | 'bodySubscribed'>;
  sessionName?: string;
  host?: Pick<SessionTransportHost, 'autoCommand' | 'terminalBackend' | 'expectedSessionIdentity'>;
  geometry?: { cols?: number | null; rows?: number | null; widthMode?: 'adaptive-phone' | 'mirror-fixed' } | null;
}) {
const geometry = options.geometry || null;
const expectedSessionIdentity = options.host?.expectedSessionIdentity;
const intentAdmission = SESSION_MUX_OPEN_INTENT_CHIPS.run(MUX_CHANNEL_OPEN_INTENT_ADMISSION_TABLE, {
    terminalBackend: options.host?.terminalBackend,
    expectedSessionIdentity,
  });
return (intentAdmission.failureReason) ? (() => {
    throw new SessionMuxOpenIntentError(intentAdmission.failureReason);
  })() : (() => {
return buildTerminalMuxChannelOpen({
    channelId: options.channel.channelId,
    sessionName: options.sessionName || options.channel.sessionName,
    ...(Number.isFinite(geometry?.cols) ? { cols: Math.max(1, Math.floor(geometry?.cols || 0)) } : {}),
    ...(Number.isFinite(geometry?.rows) ? { rows: Math.max(1, Math.floor(geometry?.rows || 0)) } : {}),
    ...(geometry?.widthMode ? { widthMode: geometry.widthMode } : {}),
    ...(options.host?.terminalBackend ? { backend: options.host.terminalBackend } : {}),
    ...(intentAdmission.existingOnly && typeof expectedSessionIdentity === 'string'
      ? {
          expectedSessionIdentity,
          existingOnly: true as const,
        }
      : {}),
    ...(typeof options.host?.autoCommand === 'string' && options.host.autoCommand.trim()
      ? { autoCommand: options.host.autoCommand.trim() }
      : {}),
    bodySubscribed: options.channel.bodySubscribed,
  });
})();
}

export function sendSessionMuxChannelOpenRuntime(options: {
  sessionId: string;
  ws: BridgeTransportSocket;
  channel: Pick<SessionTerminalChannelRuntime, 'channelId' | 'sessionName' | 'bodySubscribed'>;
  sessionName?: string;
  host?: Pick<SessionTransportHost, 'autoCommand' | 'terminalBackend' | 'expectedSessionIdentity'>;
  geometry?: { cols?: number | null; rows?: number | null; widthMode?: 'adaptive-phone' | 'mirror-fixed' } | null;
  onInvalidOpenIntent?: (details: InvalidSessionMuxOpenIntent) => void;
  sendSocketPayload: (sessionId: string, ws: BridgeTransportSocket, data: string | ArrayBuffer) => void;
}) {
  let frame: ReturnType<typeof buildSessionMuxChannelOpenFrame>;
  try {
    frame = buildSessionMuxChannelOpenFrame(options);
  } catch (error) {
    ((!(error instanceof SessionMuxOpenIntentError) || !options.onInvalidOpenIntent) ? (() => { throw error; })() : undefined);
    options.onInvalidOpenIntent({
      sessionId: options.sessionId,
      channelId: options.channel.channelId,
      ws: options.ws,
      invalidIntent: error,
    });
    return null;
  }
  options.sendSocketPayload(options.sessionId, options.ws, JSON.stringify(frame));
  return frame;
}

export function createSessionContextTransportAccessors(
  storeRef: SessionTransportRuntimeStoreRef,
): SessionContextTransportAccessors {
  return {
    readTargetTransportRuntimes: () => listTargetTransportRuntimes(storeRef.current),
    readTargetTransportRuntime: (targetKey) => getTargetTransportRuntime(storeRef.current, targetKey),
    readTargetTerminalSocket: (targetKey) => getTargetTerminalTransport(storeRef.current, targetKey),
    readSessionTransportResource: (sessionId) => getSessionTransportResource(storeRef.current, sessionId),
    readSessionTransportSocket: (sessionId) => getSessionTransportSocket(storeRef.current, sessionId),
    readSessionTraversalDiagnostics: (sessionId) => {
      const targetKey = getSessionTransportTargetKey(storeRef.current, sessionId);
      return targetKey ? getTargetTransportTraversalDiagnostics(storeRef.current, targetKey) : null;
    },
    readSessionTransportHost: (sessionId) => getSessionTransportHost(storeRef.current, sessionId),
    readSessionTransportRuntime: (sessionId) => getSessionTransportRuntime(storeRef.current, sessionId),
    readSessionTargetRuntime: (sessionId) => getSessionTargetTransportRuntime(storeRef.current, sessionId),
    readSessionTargetKey: (sessionId) => getSessionTransportTargetKey(storeRef.current, sessionId),
    readSessionTargetControlSocket: (sessionId) => getSessionTargetControlTransport(storeRef.current, sessionId),
    readSessionTargetTerminalSocket: (sessionId) => getSessionTargetTerminalTransport(storeRef.current, sessionId),
    readSessionTargetTerminalMuxReady: (sessionId) => getSessionTargetTerminalMuxReady(storeRef.current, sessionId),
    readSessionTerminalChannel: (sessionId) => getSessionTerminalChannel(storeRef.current.terminalChannels, sessionId),
    readSessionIdForTerminalChannel: (anchorSessionId, channelId) => {
      const targetKey = getSessionTransportTargetKey(storeRef.current, anchorSessionId);
      return targetKey ? getSessionIdForTerminalChannel(storeRef.current.terminalChannels, targetKey, channelId) : null;
    },
    readTargetSessionIdForTerminalChannel: (targetKey, channelId) =>
      getSessionIdForTerminalChannel(storeRef.current.terminalChannels, targetKey, channelId),
    readOpeningSessionTerminalChannelsForTarget: (anchorSessionId) => {
      const targetKey = getSessionTransportTargetKey(storeRef.current, anchorSessionId);
      return targetKey ? getOpeningSessionTerminalChannelsForTarget(storeRef.current.terminalChannels, targetKey, anchorSessionId) : [];
    },
    readOpeningTerminalChannelsForTarget: (targetKey, prioritySessionId) =>
      getOpeningSessionTerminalChannelsForTarget(storeRef.current.terminalChannels, targetKey, prioritySessionId),
    readSessionRequestedTerminalGeometry: (sessionId) => getSessionRequestedTerminalGeometry(storeRef.current, sessionId),
    writeSessionTransportHost: (sessionId, host) => upsertSessionTransportRuntime(storeRef.current, sessionId, host),
    writeSessionTransportSocket: (sessionId, socket) => setSessionTransportSocket(storeRef.current, sessionId, socket),
    writeSessionTargetControlSocket: (sessionId, socket) => setSessionTargetControlTransport(storeRef.current, sessionId, socket),
    writeSessionTargetTerminalSocket: (sessionId, socket) => setSessionTargetTerminalTransport(storeRef.current, sessionId, socket),
    writeSessionTargetTerminalMuxReady: (sessionId, ready) => setSessionTargetTerminalMuxReady(storeRef.current, sessionId, ready),
    writeTargetTerminalSocket: (targetKey, socket) => setTargetTerminalTransport(storeRef.current, targetKey, socket),
    writeTargetTerminalMuxReady: (targetKey, ready) => setTargetTerminalMuxReady(storeRef.current, targetKey, ready),
    ensureSessionTerminalChannel: (sessionId, options) => ensureSessionTerminalChannel(storeRef.current.terminalChannels, sessionId, options),
    writeSessionTerminalChannelName: (sessionId, sessionName) => updateSessionTerminalChannelName(storeRef.current.terminalChannels, sessionId, sessionName),
    writeSessionTerminalChannelState: (sessionId, state) => updateSessionTerminalChannelState(storeRef.current.terminalChannels, sessionId, state),
    writeSessionRequestedTerminalGeometry: (sessionId, geometry) => setSessionRequestedTerminalGeometry(storeRef.current, sessionId, geometry),
    moveSessionTransportSocketAside: (sessionId) => moveSessionTransportSocketToSuperseded(storeRef.current, sessionId),
    clearSessionTransportRuntime: (sessionId) => removeSessionTransportRuntime(storeRef.current, sessionId),
    drainSessionSupersededSockets: (sessionId) => clearSessionSupersededSockets(storeRef.current, sessionId),
  };
}

export function cleanupControlTransportSocket(options: {
  sessionId: string;
  shouldClose?: boolean;
  readSessionTargetControlSocket: (sessionId: string) => BridgeTransportSocket | null;
  writeSessionTargetControlSocket: (sessionId: string, socket: BridgeTransportSocket | null) => unknown;
}) {
const controlSocket = options.readSessionTargetControlSocket(options.sessionId);
return (!controlSocket) ? (() => {
    return;
  })() : (() => {
controlSocket.onopen = null;
controlSocket.onmessage = null;
controlSocket.onerror = null;
controlSocket.onclose = null;
((options.shouldClose && controlSocket.readyState < WebSocket.CLOSING) ? (() => {
    controlSocket.close();
  })() : undefined);
options.writeSessionTargetControlSocket(options.sessionId, null);
})();
}

export function handleTargetMuxServerFrameRuntime(options: {
  anchorSessionId: string;
  host: SessionTransportHost;
  ws: BridgeTransportSocket;
  debugScope: 'connect' | 'reconnect';
  rawFrameBytes?: number;
  frame: TerminalMuxServerFrame;
  resolveSessionIdForChannel: (channelId: string) => string | null;
  readSessionTransportHost?: (sessionId: string) => Pick<SessionTransportHost, 'expectedSessionIdentity' | 'terminalBackend'> | null;
  readSessionTerminalChannel?: (sessionId: string) => Pick<SessionTerminalChannelRuntime, 'channelId' | 'state' | 'inputReadiness' | 'terminalConnected'> | null;
  readSessionTerminalChannelBodySubscribed?: (sessionId: string) => boolean | null;
  readRequestedTerminalGeometry?: (
    sessionId: string,
  ) => { cols?: number | null; rows?: number | null; widthMode?: 'adaptive-phone' | 'mirror-fixed' } | null;
  updateSessionTerminalChannelState: (
    sessionId: string,
    state: 'opening' | 'open' | 'closing' | 'closed',
  ) => Pick<SessionTerminalChannelRuntime, 'channelId' | 'state'> | null;
  sendSocketPayload?: (sessionId: string, ws: BridgeTransportSocket, data: string | ArrayBuffer) => void;
  handleSocketServerMessage: (params: {
    sessionId: string;
    host: SessionTransportHost;
    ws: BridgeTransportSocket;
    debugScope: 'connect' | 'reconnect';
    rawFrameBytes?: number;
    onConnected: () => void;
    onFailure: (message: string, retryable: boolean) => void;
    onClosed: (reason?: string, code?: string) => void;
  }, msg: ServerMessage) => void;
  buildChannelCallbacks: (sessionId: string) => {
    onChannelAllocated?: () => void;
    onConnected: () => void;
    onFailure: (message: string, retryable: boolean) => void;
    onClosed: (reason?: string, code?: string) => void;
  };
  onExactChannelRejected?: (details: {
    sessionId: string;
    channelId: string;
    sessionName: string;
    expectedSessionIdentity: string;
    replySessionIdentity?: string;
  }) => void;
  handleTargetMuxMessage?: (payload: { requestId?: string; message: TerminalMuxTargetServerMessage }, ws: BridgeTransportSocket) => boolean;
  recordSessionRx?: (sessionId: string, data: string | ArrayBuffer) => void;
  rawFrameData?: string;
  runtimeDebug: RuntimeDebugFn;
}) {
  const recordChannelActivity = (sessionId: string) => {
    options.recordSessionRx?.(
      sessionId,
      options.rawFrameData || JSON.stringify(options.frame),
    );
  };

  const readCurrentChannel = (sessionId: string) =>
    options.readSessionTerminalChannel?.(sessionId) || null;

  const isCurrentExactChannelActive = (sessionId: string, channelId: string, allowOpening: boolean) => {
    const channel = readCurrentChannel(sessionId);
    return Boolean(
      channel
      && channel.channelId === channelId
      && (channel.state === 'open' || (allowOpening && channel.state === 'opening')),
    );
  };

  const dispatchChannelMessage = (channelId: string, message: ServerMessage) => {
const sessionId = options.resolveSessionIdForChannel(channelId);
return (!sessionId) ? (() => {
      options.runtimeDebug('session.mux.channel-message.unknown-channel', {
        anchorSessionId: options.anchorSessionId,
        channelId,
        messageType: message.type,
      });
      return;
    })() : (() => {
const sessionHost = options.readSessionTransportHost?.(sessionId);
for (let __policyOnce1 = (typeof sessionHost?.expectedSessionIdentity === 'string'
      && sessionHost.terminalBackend) ? 1 : 0; __policyOnce1-- > 0;) {
      const channel = readCurrentChannel(sessionId);
      for (let __policyOnce3 = (!isCurrentExactChannelActive(sessionId, channelId, message.type === 'error' || message.type === 'closed')) ? 1 : 0; __policyOnce3-- > 0;) {
        options.runtimeDebug('session.mux.channel-message.inactive-exact-channel', {
          anchorSessionId: options.anchorSessionId,
          sessionId,
          channelId,
          messageType: message.type,
          channelState: channel?.state || null,
        });
        return;
      }
    }
((message.type === 'connected') ? (() => {
      const channel = readCurrentChannel(sessionId);
      ((channel?.channelId === channelId) ? (() => { markTerminalChannelConnected(channel); })() : undefined);
    })() : undefined);
((message.type !== 'pong') ? (() => {
      recordChannelActivity(sessionId);
    })() : undefined);
((message.type === 'closed') ? (() => {
      options.updateSessionTerminalChannelState(sessionId, 'closed');
    })() : undefined);
const callbacks = options.buildChannelCallbacks(sessionId);
options.handleSocketServerMessage({
      sessionId,
      host: options.host,
      ws: options.ws,
      debugScope: options.debugScope,
      rawFrameBytes: options.rawFrameBytes,
      onConnected: callbacks.onConnected,
      onFailure: callbacks.onFailure,
      onClosed: callbacks.onClosed,
    }, message);
})();
};

  const logTargetFrame = (frame: TerminalMuxServerFrame) => {
    options.runtimeDebug('session.mux.target-frame', {
      anchorSessionId: options.anchorSessionId,
      type: frame.type,
    });
  };

  const muxFrameHandlerTable: {
    readonly [K in TerminalMuxServerFrame['type']]: (
      frame: Extract<TerminalMuxServerFrame, { type: K }>,
    ) => void;
  } = {
    'mux-channel-message': (frame) => {
      dispatchChannelMessage(frame.payload.channelId, frame.payload.message as ServerMessage);
    },
    'mux-channel-opened': (frame) => {
const { channelId, sessionName, stableId } = frame.payload;
const sessionId = options.resolveSessionIdForChannel(channelId);
((sessionId) ? (() => {
        recordChannelActivity(sessionId);
      })() : undefined);
const currentChannel = sessionId ? readCurrentChannel(sessionId) : null;
const sessionHost = sessionId ? options.readSessionTransportHost?.(sessionId) : null;
const expectedSessionIdentity = sessionHost?.expectedSessionIdentity;
const openedAdmission = SESSION_MUX_CHANNEL_OPENED_CHIPS.run(MUX_CHANNEL_OPENED_ADMISSION_TABLE, {
        sessionId,
        expectedSessionIdentity,
        terminalBackend: sessionHost?.terminalBackend,
        currentChannelId: currentChannel?.channelId ?? null,
        currentChannelState: currentChannel?.state ?? null,
        frameChannelId: channelId,
        replyStableId: stableId,
      });
return (openedAdmission === 'ignore-unknown-channel' || !sessionId) ? (() => {
        options.runtimeDebug('session.mux.channel-opened.unknown-channel', {
          anchorSessionId: options.anchorSessionId,
          channelId,
          sessionName,
        });
        return;
      })() : (openedAdmission === 'ignore-retired-exact') ? (() => {
        options.runtimeDebug('session.mux.channel-opened.retired-exact-channel', {
          anchorSessionId: options.anchorSessionId,
          sessionId,
          channelId,
          expectedSessionIdentity,
        });
        return;
      })() : (openedAdmission === 'reject-exact-mismatch' && typeof expectedSessionIdentity === 'string') ? (() => {
        options.runtimeDebug('session.mux.channel-opened.exact-identity-mismatch', {
          anchorSessionId: options.anchorSessionId,
          sessionId,
          channelId,
          expectedSessionIdentity,
          replySessionIdentity: stableId,
        });
        options.onExactChannelRejected?.({
          sessionId,
          channelId,
          sessionName,
          expectedSessionIdentity,
          replySessionIdentity: stableId,
        });
        return;
      })() : (() => {
const opened = options.updateSessionTerminalChannelState(sessionId, 'open');
return (!opened) ? (() => {
        options.runtimeDebug('session.mux.channel-opened.not-accepted', {
          anchorSessionId: options.anchorSessionId,
          sessionId,
          channelId,
        });
        return;
      })() : (() => {
options.buildChannelCallbacks(sessionId).onChannelAllocated?.();
const bodySubscribed = options.readSessionTerminalChannelBodySubscribed?.(sessionId);
((typeof bodySubscribed === 'boolean') ? (() => {
        options.sendSocketPayload?.(
          sessionId,
          options.ws,
          JSON.stringify(
            buildTerminalMuxChannelMessage(
              channelId,
              buildBodySubscriptionMessage({
                subscribed: bodySubscribed,
                geometry: bodySubscribed ? options.readRequestedTerminalGeometry?.(sessionId) || null : null,
              }),
            ),
          ),
        );
      })() : undefined);
})();
})();
},
    'mux-channel-closed': (frame) => {
const { channelId, reason, code } = frame.payload;
const sessionId = options.resolveSessionIdForChannel(channelId);
return (!sessionId) ? (() => {
        options.runtimeDebug('session.mux.channel-closed.unknown-channel', {
          anchorSessionId: options.anchorSessionId,
          channelId,
          reason,
        });
        return;
      })() : (() => {
recordChannelActivity(sessionId);
const sessionHost = options.readSessionTransportHost?.(sessionId);
return (typeof sessionHost?.expectedSessionIdentity === 'string'
        && sessionHost.terminalBackend
        && !isCurrentExactChannelActive(sessionId, channelId, true)) ? (() => {
        options.runtimeDebug('session.mux.channel-closed.retired-exact-channel', {
          anchorSessionId: options.anchorSessionId,
          sessionId,
          channelId,
          reason,
        });
        return;
      })() : (() => {
options.updateSessionTerminalChannelState(sessionId, 'closed');
options.buildChannelCallbacks(sessionId).onClosed(reason, code);
})();
})();
},
    'mux-error': (frame) => {
const channelId = typeof frame.payload.channelId === 'string' ? frame.payload.channelId : '';
return (!channelId) ? (() => {
        options.runtimeDebug('session.mux.target-error', {
          anchorSessionId: options.anchorSessionId,
          code: frame.payload.code,
          message: frame.payload.message,
        });
        return;
      })() : (() => {
dispatchChannelMessage(channelId, {
        type: 'error',
        payload: { code: frame.payload.code, message: frame.payload.message },
      });
})();
},
    'mux-target-message': (frame) => {
      ((!options.handleTargetMuxMessage?.(frame.payload, options.ws)) ? (() => {
        logTargetFrame(frame);
      })() : undefined);
    },
    'mux-ready': logTargetFrame,
    'mux-pong': logTargetFrame,
  };

  const muxHandler = muxFrameHandlerTable[options.frame.type] as (frame: TerminalMuxServerFrame) => void;
  muxHandler(options.frame);
}

export function bindTargetMuxTransportSocketLifecycleRuntime(options: {
  onInvalidOpenIntent?: (details: InvalidSessionMuxOpenIntent) => void;
  sessionId: string;
  targetKey: string;
  targetHeartbeatKey: string;
  host: SessionTransportHost;
  ws: BridgeTransportSocket;
  debugScope: 'connect' | 'reconnect';
  clientDeviceId?: string;
  readTargetTerminalSocket: (targetKey: string) => BridgeTransportSocket | null;
  readRequestedTerminalGeometry: (
    sessionId: string,
  ) => { cols?: number | null; rows?: number | null; widthMode?: 'adaptive-phone' | 'mirror-fixed' } | null;
  getOpeningTerminalChannelsForTarget: (
    targetKey: string,
    prioritySessionId: string,
  ) => SessionTerminalChannelRuntime[];
  readSessionTransportHost: (sessionId: string) => SessionTransportHost | null;
  readSessionTerminalChannel: (sessionId: string) => SessionTerminalChannelRuntime | null;
  writeSessionTerminalChannelState: (sessionId: string, state: SessionTerminalChannelState) => unknown;
  readPrioritySessionId: () => string | null;
  setTargetMuxReady: (targetKey: string, ready: boolean) => unknown;
  onMuxReadyCapabilities?: (capabilities: TerminalMuxCapabilities) => void;
  onControlOnlySessionReady?: (sessionId: string) => void;
  sendSocketPayload: (sessionId: string, ws: BridgeTransportSocket, data: string | ArrayBuffer) => void;
  handleTargetMuxServerFrame: (
    frame: TerminalMuxServerFrame,
    rawFrameBytes?: number,
    rawFrameData?: string,
  ) => void;
  applyTransportDiagnostics: (sessionId: string, socket: BridgeTransportSocket) => void;
  startMuxHandshakeTimeout?: (sessionId: string) => void;
  startSocketHeartbeat?: (
    sessionId: string,
    ws: BridgeTransportSocket,
    finalizeFailure: (message: string, retryable: boolean) => void,
    heartbeatOptions?: { heartbeatKey?: string },
  ) => void;
  recordTargetServerActivity?: (heartbeatKey: string) => void;
  recordTargetPong?: (heartbeatKey: string) => void;
  runtimeDebug: RuntimeDebugFn;
  finalizeFailure: (message: string, retryable: boolean) => void;
}) {
  const isCurrentTargetSocket = () => options.readTargetTerminalSocket(options.targetKey) === options.ws;
  let targetFailureFinalized = false;
  const finalizeTargetFailure = (message: string, retryable = true) => {
return (targetFailureFinalized) ? (() => {
      return;
    })() : (() => {
targetFailureFinalized = true;
options.finalizeFailure(message, retryable);
})();
};

  options.ws.onopen = () => {
return (!isCurrentTargetSocket()) ? (() => {
      return;
    })() : (() => {
options.applyTransportDiagnostics(options.sessionId, options.ws);
return (options.ws.transportOwnership === 'service') ? (() => {
      options.runtimeDebug(`session.mux.${options.debugScope}.service-ready`, {
        sessionId: options.sessionId,
      });
      return;
    })() : (() => {
((!options.ws.raceMuxHello?.(options.sessionId, options.clientDeviceId)) ? (() => {
      options.sendSocketPayload(
        options.sessionId,
        options.ws,
        JSON.stringify(buildTerminalMuxHello(options.sessionId, options.clientDeviceId)),
      );
    })() : undefined);
options.runtimeDebug(`session.mux.${options.debugScope}.hello-sent`, {
      sessionId: options.sessionId,
    });
options.startMuxHandshakeTimeout?.(options.sessionId);
return (!options.targetHeartbeatKey.trim()) ? (() => {
      finalizeTargetFailure('missing terminal mux target heartbeat key', true);
      return;
    })() : (() => {
options.startSocketHeartbeat?.(options.sessionId, options.ws, finalizeTargetFailure, {
      heartbeatKey: options.targetHeartbeatKey,
    });
})();
})();
})();
};

  options.ws.onmessage = (event) => {
return (!isCurrentTargetSocket()) ? (() => {
      return;
    })() : (() => {
try {
      for (let __policyOnce11 = (typeof event.data !== 'string') ? 1 : 0; __policyOnce11-- > 0;) {
        finalizeTargetFailure('invalid terminal mux frame', true);
        return;
      }
      const rawFrameBytes = estimateIncomingFrameBytes(event.data as string);
      const parsed = JSON.parse(event.data as string) as unknown;
      for (let __policyOnce12 = (!isTerminalMuxServerFrame(parsed)) ? 1 : 0; __policyOnce12-- > 0;) {
        finalizeTargetFailure('invalid terminal mux frame', true);
        return;
      }
      const parsedFrame = parsed as TerminalMuxServerFrame;
      options.recordTargetServerActivity?.(options.targetHeartbeatKey);
      ((parsedFrame.type === 'mux-pong') ? (() => {
        options.recordTargetPong?.(options.targetHeartbeatKey);
      })() : undefined);
      for (let __policyOnce3 = (parsedFrame.type === 'mux-ready') ? 1 : 0; __policyOnce3-- > 0;) {
        options.onMuxReadyCapabilities?.((parsedFrame as { payload: { capabilities: TerminalMuxCapabilities } }).payload.capabilities);
        const prioritySessionId = options.readPrioritySessionId();
        const openingChannels = prioritySessionId?.trim()
          ? options.getOpeningTerminalChannelsForTarget(
              options.targetKey,
              prioritySessionId.trim(),
            )
          : [];
        const readyDecision = SESSION_MUX_READY_DISPATCH_CHIPS.run(MUX_READY_CHANNEL_DISPATCH_GATE_TABLE, {
          prioritySessionId,
          openingChannelSessionIds: openingChannels.map((channel) => channel.sessionId),
        });
        for (let __policyOnce14 = (readyDecision.failureMessage) ? 1 : 0; __policyOnce14-- > 0;) {
          finalizeTargetFailure(readyDecision.failureMessage!, true);
          return;
        }
        options.setTargetMuxReady(options.targetKey, true);
        options.ws.confirmTransportReady?.();
        (((parsedFrame as { payload: { capabilities: TerminalMuxCapabilities } }).payload.capabilities?.bulkChannel) ? (() => {
          options.ws.enableBulkChannel?.();
        })() : undefined);
        options.runtimeDebug(`session.mux.${options.debugScope}.ready`, {
          sessionId: options.sessionId,
          prioritySessionId: readyDecision.resolvedPrioritySessionId,
        });
        __policyT1: for (const channel of openingChannels) {
          const host = options.readSessionTransportHost(channel.sessionId);
          for (let __policyOnce16 = (!host) ? 1 : 0; __policyOnce16-- > 0;) {
            options.runtimeDebug('session.mux.channel-open.missing-session-host', {
              sessionId: channel.sessionId,
              channelId: channel.channelId,
            });
            continue __policyT1;
          }
          for (let __policyOnce17 = (host!.sessionName === '__zterm_stream_control__') ? 1 : 0; __policyOnce17-- > 0;) {
            options.writeSessionTerminalChannelState(channel.sessionId, 'open');
            options.onControlOnlySessionReady?.(channel.sessionId);
            continue __policyT1;
          }
          sendSessionMuxChannelOpenRuntime({
            sessionId: channel.sessionId,
            ws: options.ws,
            channel,
            host: host!,
            geometry: options.readRequestedTerminalGeometry(channel.sessionId),
            onInvalidOpenIntent: options.onInvalidOpenIntent,
            sendSocketPayload: options.sendSocketPayload,
          });
        }
        return;
      }
      options.handleTargetMuxServerFrame(parsedFrame, rawFrameBytes, event.data as string);
    } catch (error) {
      for (let __policyOnce18 = (error instanceof TerminalMuxChannelNotOpenError) ? 1 : 0; __policyOnce18-- > 0;) {
        options.runtimeDebug('session.mux.channel-frame.channel-not-open', {
          sessionId: options.sessionId,
          channelMessage: (error as TerminalMuxChannelNotOpenError).message,
        });
        return;
      }
      finalizeTargetFailure(error instanceof Error ? error.message : 'terminal mux parse error', true);
    }
})();
};

  options.ws.onerror = () => {
return (!isCurrentTargetSocket()) ? (() => {
      return;
    })() : (() => {
options.setTargetMuxReady(options.targetKey, false);
finalizeTargetFailure(options.ws.getDiagnostics().reason || 'terminal mux transport error', true);
})();
};

  options.ws.onclose = (event) => {
return (!isCurrentTargetSocket()) ? (() => {
      return;
    })() : (() => {
options.setTargetMuxReady(options.targetKey, false);
finalizeTargetFailure(
      event?.reason || options.ws.getDiagnostics().reason || 'terminal mux transport closed',
      event?.retryable,
    );
})();
};
}

export function openSocketConnectHandshake(options: {
  sessionId: string;
  host: SessionTransportHost;
  resolvedSessionName: string;
  ws: BridgeTransportSocket;
  debugScope: 'connect' | 'reconnect';
  readActiveSessionId: () => string | null;
  sendSocketPayload: (sessionId: string, ws: BridgeTransportSocket, data: string | ArrayBuffer) => void;
  connectMessagePayload: HostConfigMessage;
  runtimeDebug: RuntimeDebugFn;
  flushRuntimeDebugLogs: () => void;
  startSocketHeartbeat: (
    sessionId: string,
    ws: BridgeTransportSocket,
    finalizeFailure: (message: string, retryable: boolean) => void,
  ) => void;
  finalizeFailure: (message: string, retryable: boolean) => void;
  onBeforeConnectSend?: (ctx: { sessionName: string }) => void;
}) {
  const sessionName = options.resolvedSessionName;
  options.runtimeDebug(`session.ws.${options.debugScope}.onopen`, {
    sessionId: options.sessionId,
    activeSessionId: options.readActiveSessionId(),
    targetSessionName: sessionName,
  });
  options.onBeforeConnectSend?.({ sessionName });
  options.sendSocketPayload(options.sessionId, options.ws, JSON.stringify({
    type: 'connect',
    payload: options.connectMessagePayload,
  }));
  options.runtimeDebug(`session.ws.${options.debugScope}.connect-sent`, {
    sessionId: options.sessionId,
    tmuxViewportFromUiShell: false,
  });
  options.flushRuntimeDebugLogs();
  options.startSocketHeartbeat(options.sessionId, options.ws, options.finalizeFailure);
}

export function bindSessionTransportSocketLifecycle(options: {
  sessionId: string;
  host: Host;
  resolvedSessionName: string;
  ws: BridgeTransportSocket;
  debugScope: 'connect' | 'reconnect';
  readActiveSessionId: () => string | null;
  readSessionTransportSocket: (sessionId: string) => BridgeTransportSocket | null;
  sendSocketPayload: (sessionId: string, ws: BridgeTransportSocket, data: string | ArrayBuffer) => void;
  connectMessagePayload: HostConfigMessage;
  runtimeDebug: RuntimeDebugFn;
  flushRuntimeDebugLogs: () => void;
  startSocketHeartbeat: (
    sessionId: string,
    ws: BridgeTransportSocket,
    finalizeFailure: (message: string, retryable: boolean) => void,
  ) => void;
  applyTransportDiagnostics: (sessionId: string, socket: BridgeTransportSocket) => void;
  clearSessionHandshakeTimeout: (sessionId: string) => void;
  setSessionHandshakeTimeout: (sessionId: string, callback: () => void, delayMs: number) => number;
  recordSessionRx: (sessionId: string, data: string | ArrayBuffer) => void;
  isSessionTransportActive?: (sessionId: string) => boolean;
  shouldAcceptSessionLiveBuffer?: (sessionId: string) => boolean;
  handleSocketServerMessage: (params: {
    sessionId: string;
    host: SessionTransportHost;
    ws: BridgeTransportSocket;
    debugScope: 'connect' | 'reconnect';
    rawFrameBytes?: number;
    onConnected: () => void;
    onFailure: (message: string, retryable: boolean) => void;
    onClosed: (reason?: string, code?: string) => void;
  }, msg: ServerMessage) => void;
  finalizeFailure: (message: string, retryable: boolean) => void;
  onBeforeConnectSend?: (ctx: { sessionName: string }) => void;
  onConnected: () => void;
  onClosed?: (reason?: string, code?: string) => void;
  sessionHandshakeTimeoutMs: number;
}) {
  const { sessionId, host, ws, debugScope, finalizeFailure, onBeforeConnectSend, onConnected } = options;
  const isCurrentActiveSocket = () => options.readSessionTransportSocket(sessionId) === ws;

  ws.onopen = () => {
return (!isCurrentActiveSocket()) ? (() => {
      return;
    })() : (() => {
options.applyTransportDiagnostics(sessionId, ws);
openSocketConnectHandshake({
      sessionId,
      host,
      resolvedSessionName: options.resolvedSessionName,
      ws,
      debugScope,
      readActiveSessionId: options.readActiveSessionId,
      sendSocketPayload: options.sendSocketPayload,
      connectMessagePayload: options.connectMessagePayload,
      runtimeDebug: options.runtimeDebug,
      flushRuntimeDebugLogs: options.flushRuntimeDebugLogs,
      startSocketHeartbeat: options.startSocketHeartbeat,
      finalizeFailure,
      onBeforeConnectSend,
    });
options.clearSessionHandshakeTimeout(sessionId);
options.setSessionHandshakeTimeout(sessionId, () => {
      finalizeFailure('session handshake timeout', true);
    }, options.sessionHandshakeTimeoutMs);
})();
};

  ws.onmessage = (event) => {
return (!isCurrentActiveSocket()) ? (() => {
      return;
    })() : (() => {
try {
      options.recordSessionRx(sessionId, event.data);
      for (let __policyOnce19 = (typeof event.data !== 'string') ? 1 : 0; __policyOnce19-- > 0;) {
        return;
      }
      const fastMessageType = resolveIncomingMessageTypeFast(event.data as string);
      for (let __policyOnce4 = (fastMessageType === 'buffer-sync' && options.isSessionTransportActive && !options.isSessionTransportActive(sessionId)) ? 1 : 0; __policyOnce4-- > 0;) {
        for (let __policyOnce20 = (!options.shouldAcceptSessionLiveBuffer?.(sessionId)) ? 1 : 0; __policyOnce20-- > 0;) {
          options.runtimeDebug?.(`session.ws.${debugScope}.buffer-sync.preparse-inactive-drop`, {
            sessionId,
          });
          return;
        }
      }
      const msg: ServerMessage = JSON.parse(event.data as string);
      options.handleSocketServerMessage({
        sessionId,
        host,
        ws,
        debugScope,
        rawFrameBytes: estimateIncomingFrameBytes(event.data),
        onConnected,
        onFailure: finalizeFailure,
        onClosed: (reason, code) => {
          options.onClosed?.(reason, code);
        },
      }, msg);
    } catch (error) {
      finalizeFailure(error instanceof Error ? error.message : 'parse error', true);
    }
})();
};

  ws.onerror = () => {
return (!isCurrentActiveSocket()) ? (() => {
      return;
    })() : (() => {
finalizeFailure(ws.getDiagnostics().reason || 'transport error', true);
})();
};
  ws.onclose = () => {
return (!isCurrentActiveSocket()) ? (() => {
      return;
    })() : (() => {
finalizeFailure(ws.getDiagnostics().reason || 'socket closed', true);
})();
};
}
