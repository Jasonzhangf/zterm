import { buildBridgeUrlFromTarget } from './bridge-url';
import {
  buildMuxChannelOpenFrame,
  buildMuxHelloFrame,
  unwrapMuxServerFrame,
  wrapMuxOutboundJson,
} from './mux-framing';
import type { HostConfigMessage, BridgeServerMessage } from './protocol';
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
  traversal?: {
    target: TraversalTargetSource;
    settings: TraversalSettingsSource;
  };
}

function isAuthErrorMessage(reason: string, code?: string): boolean {
  const lower = `${reason} ${code ?? ''}`.toLowerCase();
  return lower.includes('unauthorized')
    || lower.includes('forbidden')
    || lower.includes('invalid token')
    || lower.includes('4001')
    || lower.includes('4401');
}

function shouldUseTraversalSocket(options: BridgeConnectionOptions): boolean {
  const traversal = options.traversal;
  if (!traversal) return false;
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
}

/**
 * Open a bridge connection to the daemon using the unified v1 mux protocol:
 *   1. On socket open -> send `mux-hello`
 *   2. On receiving `mux-ready` -> confirm traversal route & send `mux-channel-open`
 *   3. Outbound business JSON sent via `ws.send` is wrapped automatically into
 *      `mux-ping`, `mux-target-message`, or `mux-channel-message`.
 */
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

  ws.send = ((data: string | ArrayBuffer) => {
    if (typeof data === 'string') {
      rawSend(wrapMuxOutboundJson(data, channelId));
      return;
    }
    rawSend(data);
  }) as BridgeTransportSocket['send'];

  const dispatchInner = (message: BridgeServerMessage) => {
    handlers.onMessage?.(message);
    switch (message.type) {
      case 'connected':
        handlers.onConnected?.((message as { type: 'connected'; payload: { sessionId: string; daemonHostId?: string } }).payload);
        break;
      case 'error': {
        const errPayload = (message as { type: 'error'; payload: { message: string; code?: string } }).payload;
        if (traversalSocket && isAuthErrorMessage(errPayload.message, errPayload.code)) {
          traversalSocket.reportFailure(errPayload.message, { authFailure: true });
        }
        handlers.onError?.(errPayload.message, errPayload.code);
        break;
      }
      case 'title':
        handlers.onTitle?.((message as { type: 'title'; payload: string }).payload);
        break;
      case 'closed':
        handlers.onClosed?.((message as { type: 'closed'; payload: { reason: string } }).payload.reason);
        break;
      default:
        break;
    }
  };

  ws.onopen = () => {
    handlers.onOpen?.();
    rawSend(buildMuxHelloFrame(`mac-${Date.now()}`));
  };

  ws.onmessage = (event) => {
    const frame = unwrapMuxServerFrame(String(event.data));
    switch (frame.kind) {
      case 'ready':
        traversalSocket?.confirmTransportReady();
        rawSend(buildMuxChannelOpenFrame({
          channelId,
          sessionName: hostConfig.sessionName || 'main',
          cols: hostConfig.cols || 80,
          rows: hostConfig.rows || 24,
          widthMode: hostConfig.widthMode || 'mirror-fixed',
          bodySubscribed: true,
        }));
        break;
      case 'pong':
        handlers.onMessage?.({ type: 'pong', payload: frame.payload } as unknown as BridgeServerMessage);
        break;
      case 'message':
        dispatchInner(frame.message);
        break;
      case 'error':
        if (traversalSocket && isAuthErrorMessage(frame.reason, frame.code)) {
          traversalSocket.reportFailure(frame.reason, { authFailure: true });
        }
        handlers.onError?.(frame.reason, frame.code);
        break;
      case 'ignore':
        break;
    }
  };

  ws.onerror = () => {
    handlers.onError?.('WebSocket error while connecting');
  };

  ws.onclose = (event) => {
    handlers.onClosed?.(event?.reason || 'Bridge connection closed', event?.code);
  };

  return ws;
}
