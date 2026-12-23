// @policy-table
import { isBridgeAuthFailure } from './bridge-route-auth-table';
import { buildBridgeUrlFromTarget } from './bridge-url';
import {
  buildMuxChannelOpenFrame,
  buildMuxHelloFrame,
  unwrapMuxServerFrame,
  wrapMuxOutboundJson,
} from './mux-framing';
import { buildTerminalMuxTargetMessage, isTerminalBackendKind, type HostConfigMessage, type BridgeServerMessage } from './protocol';
import type { TerminalSessionBackendKind } from './terminal-session-protocol';
import type { BridgeTarget } from './tmux-sessions';
import { createBrowserTraversalPlatform } from './traversal/browser-platform';
import { TraversalSocket } from './traversal/socket';
import type {
  BridgeTransportSocket,
  TraversalSettingsSource,
  TraversalTargetSource,
} from './traversal/types';

export interface BridgeConnectionHandlers {
  onOpen?: () => void;
  onConnected?: (payload: { sessionId: string; daemonHostId?: string }) => void;
  onError?: (message: string, code?: string) => void;
  onTitle?: (title: string) => void;
  onClosed?: (reason: string, code?: number) => void;
  onMessage?: (message: BridgeServerMessage) => void;
}

export interface BridgeConnectionOptions {
  mode?: 'terminal' | 'control-only';
  existingSession?: {
    identity?: BridgeSessionIdentity;
    onResolved?: (identity: BridgeSessionIdentity) => void;
  };
  traversal?: {
    target: TraversalTargetSource;
    settings: TraversalSettingsSource;
  };
}

export interface BridgeSessionIdentity {
  backend: TerminalSessionBackendKind;
  stableId: string;
}

function isAuthErrorMessage(reason: string, code?: string): boolean {
  return isBridgeAuthFailure(reason, code);
}

function shouldUseTraversalSocket(options: BridgeConnectionOptions): boolean {
const traversal = options.traversal;
return (!traversal) ? (() => { return false; })() : (() => {
const { target, settings } = traversal;
return Boolean(
    (target.relayEndpointCandidates && target.relayEndpointCandidates.length > 0)
    || target.relayHostId
    || target.daemonHostId
    || target.tailscaleHost
    || target.ipv6Host
    || target.ipv4Host
    || target.signalUrl
    || settings.signalUrl
    || settings.traversalRelay?.wsClientUrl
    || settings.traversalRelay?.relayBaseUrl,
  );
})();
}

type UnwrappedMuxFrame = ReturnType<typeof unwrapMuxServerFrame>;

const BRIDGE_INNER_MESSAGE_CALLBACK_TABLE: Readonly<
  Partial<
    Record<
      BridgeServerMessage['type'],
      (
        message: BridgeServerMessage,
        handlers: BridgeConnectionHandlers,
        traversalSocket: TraversalSocket | null,
      ) => void
    >
  >
> = {
  connected: (message, handlers) => {
    handlers.onConnected?.(
      (message as { type: 'connected'; payload: { sessionId: string; daemonHostId?: string } }).payload,
    );
  },
  error: (message, handlers, traversalSocket) => {
    const errPayload = (message as { type: 'error'; payload: { message: string; code?: string } }).payload;
    ((traversalSocket && isAuthErrorMessage(errPayload.message, errPayload.code)) ? (() => {
      traversalSocket.reportFailure(errPayload.message, { authFailure: true });
    })() : undefined);
    handlers.onError?.(errPayload.message, errPayload.code);
  },
  title: (message, handlers) => {
    handlers.onTitle?.((message as { type: 'title'; payload: string }).payload);
  },
  closed: (message, handlers) => {
    handlers.onClosed?.((message as { type: 'closed'; payload: { reason: string } }).payload.reason);
  },
};

export function openBridgeConnection(
  target: BridgeTarget,
  hostConfig: HostConfigMessage,
  handlers: BridgeConnectionHandlers = {},
  options: BridgeConnectionOptions = {},
  overrideUrl?: string,
): BridgeTransportSocket {
  const useTraversal = shouldUseTraversalSocket(options);
  const traversalSocket = useTraversal && options.traversal
    ? new TraversalSocket(options.traversal.target, options.traversal.settings, {
        platform: createBrowserTraversalPlatform(),
        overrideUrl,
        autoReconnect: false,
        requireOpenConfirmation: true,
      })
    : null;
  const ws: BridgeTransportSocket = traversalSocket
    ?? (new WebSocket(buildBridgeUrlFromTarget(target, overrideUrl)) as unknown as BridgeTransportSocket);
  const channelId = `mac-ch-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const rawSend = ws.send.bind(ws);
  const sessionName = hostConfig.sessionName || 'main';
  const existingSession = options.existingSession;
  const catalogRequestId = `${channelId}:catalog`;
  let catalogTimer: ReturnType<typeof setTimeout> | undefined;
  let pendingIdentity: string | undefined;
  let ready = false;

  const openChannel = (backend?: TerminalSessionBackendKind, stableId?: string) => {
    pendingIdentity = stableId;
    rawSend(buildMuxChannelOpenFrame({
      channelId,
      sessionName,
      backend,
      expectedSessionIdentity: stableId,
      existingOnly: existingSession ? true : undefined,
      cols: hostConfig.cols || 80,
      rows: hostConfig.rows || 24,
      widthMode: hostConfig.widthMode || 'mirror-fixed',
      bodySubscribed: true,
    }));
  };
  const clearCatalogWait = () => {
    clearTimeout(catalogTimer);
    catalogTimer = undefined;
  };
  const rejectBinding = (message: string, code = 'session_catalog_failed') => {
    clearCatalogWait();
    handlers.onError?.(message, code);
    ((ws.readyState < WebSocket.CLOSING) ? (() => { ws.close(1000, 'Session binding failed'); })() : undefined);
  };
  const rejectUnconfirmedIdentity = () => {
    rejectBinding(`The daemon did not confirm the original session: ${sessionName}`, 'session_identity_mismatch');
  };
  const openFromCatalog = (message: BridgeServerMessage) => {
clearCatalogWait();
return (message.type === 'error') ? (() => {
      rejectBinding(message.payload.message);
      return;
    })() : (message.type !== 'sessions' || !message.payload) ? (() => {
      rejectBinding('Invalid daemon session catalog response');
      return;
    })() : (() => {
const { sessions, sessionCatalog } = message.payload;
return (sessionCatalog === undefined) ? (() => {
      ((Array.isArray(sessions) && sessions.includes(sessionName)) ? (() => { openChannel(); })() : (() => { rejectBinding(`Session not found: ${sessionName}`); })());
      return;
    })() : (!Array.isArray(sessionCatalog)) ? (() => {
      rejectBinding('Invalid daemon session catalog response');
      return;
    })() : (() => {
const matches = sessionCatalog.filter((entry) => entry?.name === sessionName);
const [entry] = matches;
return (!entry || matches.length !== 1) ? (() => {
      rejectBinding(entry ? `Ambiguous session: ${sessionName}` : `Session not found: ${sessionName}`);
      return;
    })() : (() => {
const stableId = typeof entry.stableId === 'string' ? entry.stableId.trim() : '';
return (!stableId || !isTerminalBackendKind(entry.backend)) ? (() => {
      rejectBinding(`Incomplete session identity: ${sessionName}`);
      return;
    })() : (() => {
existingSession?.onResolved?.({ backend: entry.backend, stableId });
openChannel(entry.backend, stableId);
})();
})();
})();
})();
};

  ws.send = ((data: string | ArrayBuffer) => {
    rawSend(typeof data === 'string' ? wrapMuxOutboundJson(data, channelId) : data);
  }) as BridgeTransportSocket['send'];

  const dispatchInner = (message: BridgeServerMessage) => {
    ((Object.prototype.hasOwnProperty.call(BRIDGE_INNER_MESSAGE_CALLBACK_TABLE, message.type)) ? (() => {
      BRIDGE_INNER_MESSAGE_CALLBACK_TABLE[message.type]?.(message, handlers, traversalSocket);
    })() : undefined);
    handlers.onMessage?.(message);
  };

  const muxFrameTable: {
    readonly [K in UnwrappedMuxFrame['kind']]: (frame: Extract<UnwrappedMuxFrame, { kind: K }>) => void;
  } = {
    ready: (frame) => {
return (ready) ? (() => { return; })() : (() => {
ready = true;
traversalSocket?.confirmTransportReady();
return (options.mode === 'control-only') ? (() => {
        handlers.onConnected?.({
          sessionId: 'control',
          ...(frame.daemonHostId ? { daemonHostId: frame.daemonHostId } : {}),
        });
        return;
      })() : (() => {
((existingSession && !existingSession.identity) ? (() => {
        try {
          catalogTimer = setTimeout(() => rejectBinding('Timed out waiting for the daemon session catalog'), 10_000);
          rawSend(JSON.stringify(buildTerminalMuxTargetMessage({ type: 'list-sessions' }, catalogRequestId)));
        } catch (error) {
          rejectBinding(error instanceof Error ? error.message : String(error), 'websocket_connection_error');
        }
      })() : (() => {
        openChannel(existingSession?.identity?.backend, existingSession?.identity?.stableId);
      })());
})();
})();
},
    pong: (frame) => {
      handlers.onMessage?.({ type: 'pong', payload: frame.payload } as unknown as BridgeServerMessage);
    },
    opened: (frame) => {
      ((frame.channelId === channelId && pendingIdentity !== undefined) ? (() => {
        ((frame.stableId === pendingIdentity) ? (() => { pendingIdentity = undefined; })() : (() => { rejectUnconfirmedIdentity(); })());
      })() : undefined);
    },
    message: (frame) => {
      ((catalogTimer !== undefined) ? (() => {
        ((frame.requestId === catalogRequestId) ? (() => { openFromCatalog(frame.message); })() : undefined);
      })() : (() => { ((pendingIdentity !== undefined) ? (() => {
        ((frame.message.type === 'connected') ? (() => { rejectUnconfirmedIdentity(); })() : undefined);
      })() : (() => {
        dispatchInner(frame.message);
      })()); })());
    },
    error: (frame) => {
return (existingSession && frame.code === 'session_identity_mismatch') ? (() => {
        rejectBinding(frame.reason, frame.code);
        return;
      })() : (() => {
((traversalSocket && isAuthErrorMessage(frame.reason, frame.code)) ? (() => {
        traversalSocket.reportFailure(frame.reason, { authFailure: true });
      })() : undefined);
handlers.onError?.(frame.reason, frame.code);
})();
},
    ignore: () => {},
  };

  ws.onopen = () => {
    handlers.onOpen?.();
    rawSend(buildMuxHelloFrame(`mac-${Date.now()}`));
  };

  ws.onmessage = (event) => {
return (existingSession && ws.readyState >= WebSocket.CLOSING) ? (() => { return; })() : (() => {
const frame = unwrapMuxServerFrame(String(event.data));
(muxFrameTable[frame.kind] as (f: UnwrappedMuxFrame) => void)(frame);
})();
};

  ws.onerror = () => {
    ((catalogTimer !== undefined) ? (() => {
      rejectBinding('WebSocket error while resolving the daemon session catalog', 'websocket_connection_error');
    })() : (() => {
      handlers.onError?.('WebSocket error while connecting');
    })());
  };

  ws.onclose = (event) => {
    clearCatalogWait();
    handlers.onClosed?.(event?.reason || 'Bridge connection closed', event?.code);
  };

  return ws;
}
