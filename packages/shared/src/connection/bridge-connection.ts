import { buildBridgeUrlFromTarget } from './bridge-url';
import {
  buildMuxChannelOpenFrame,
  buildMuxHelloFrame,
  unwrapMuxServerFrame,
  wrapMuxOutboundJson,
} from './mux-framing';
import type { HostConfigMessage, BridgeServerMessage } from './protocol';
import type { BridgeTarget } from './tmux-sessions';

export interface BridgeConnectionHandlers {
  onOpen?: () => void;
  onConnected?: (payload: { sessionId: string; daemonHostId?: string }) => void;
  onError?: (message: string, code?: string) => void;
  onTitle?: (title: string) => void;
  onClosed?: (reason: string) => void;
  onMessage?: (message: BridgeServerMessage) => void;
}

export interface BridgeConnectionOptions {}

/**
 * Open a bridge connection to the daemon using the unified v1 mux protocol:
 *   1. On WebSocket open -> send `mux-hello`
 *   2. On receiving `mux-ready` -> send `mux-channel-open`
 *   3. Outbound business JSON sent via `ws.send` is wrapped automatically into
 *      `mux-ping`, `mux-target-message`, or `mux-channel-message`.
 */
export function openBridgeConnection(
  target: BridgeTarget,
  hostConfig: HostConfigMessage,
  handlers: BridgeConnectionHandlers = {},
  options: BridgeConnectionOptions = {},
  overrideUrl?: string,
) {
  const ws = new WebSocket(buildBridgeUrlFromTarget(target, overrideUrl));
  void options;
  const channelId = `mac-ch-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const rawSend = ws.send.bind(ws);

  ws.send = ((data: string | ArrayBufferLike | Blob | ArrayBufferView) => {
    if (typeof data === 'string') {
      rawSend(wrapMuxOutboundJson(data, channelId));
      return;
    }
    rawSend(data);
  }) as typeof ws.send;

  const dispatchInner = (message: BridgeServerMessage) => {
    handlers.onMessage?.(message);
    switch (message.type) {
      case 'connected':
        handlers.onConnected?.((message as { type: 'connected'; payload: { sessionId: string; daemonHostId?: string } }).payload);
        break;
      case 'error':
        handlers.onError?.(
          (message as { type: 'error'; payload: { message: string; code?: string } }).payload.message,
          (message as { type: 'error'; payload: { message: string; code?: string } }).payload.code,
        );
        break;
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
    handlers.onClosed?.(event.reason || 'Bridge connection closed');
  };

  return ws;
}
