import { buildBridgeUrlFromTarget } from './bridge-url';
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

const TARGET_LANE_TYPES = new Set([
  'list-sessions',
  'tmux-create-session',
  'tmux-rename-session',
  'tmux-kill-session',
  'terminal-snapshot-request',
  'remote-clipboard-set',
  'remote-clipboard-get',
  'remote-clipboard-paste',
  'virtual-mic-start',
  'virtual-mic-audio',
  'virtual-mic-stop',
  'virtual-mic-ptt-down',
  'virtual-mic-ptt-up',
  'remote-audio-start',
  'remote-audio-stop',
]);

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

  const wrapOutbound = (data: string): string => {
    try {
      const parsed = JSON.parse(data) as { type?: string; payload?: unknown };
      const msgType = parsed?.type ?? '';
      if (msgType.startsWith('mux-')) {
        return data;
      }
      if (msgType === 'ping') {
        return JSON.stringify({
          type: 'mux-ping',
          payload: { sentAt: Date.now() },
        });
      }
      if (TARGET_LANE_TYPES.has(msgType)) {
        return JSON.stringify({
          type: 'mux-target-message',
          payload: { message: parsed },
        });
      }
      return JSON.stringify({
        type: 'mux-channel-message',
        payload: { channelId, message: parsed },
      });
    } catch {
      return data;
    }
  };

  ws.send = ((data: string | ArrayBufferLike | Blob | ArrayBufferView) => {
    if (typeof data === 'string') {
      rawSend(wrapOutbound(data));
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
    rawSend(JSON.stringify({
      type: 'mux-hello',
      payload: { version: 1, clientInstanceId: `mac-${Date.now()}` },
    }));
  };

  ws.onmessage = (event) => {
    try {
      const raw = JSON.parse(String(event.data)) as { type?: string; payload?: Record<string, unknown> };
      switch (raw.type) {
        case 'mux-ready': {
          rawSend(JSON.stringify({
            type: 'mux-channel-open',
            payload: {
              channelId,
              sessionName: hostConfig.sessionName || 'main',
              cols: hostConfig.cols || 80,
              rows: hostConfig.rows || 24,
              widthMode: hostConfig.widthMode || 'mirror-fixed',
              bodySubscribed: true,
            },
          }));
          break;
        }
        case 'mux-pong': {
          handlers.onMessage?.({ type: 'pong', payload: raw.payload } as unknown as BridgeServerMessage);
          break;
        }
        case 'mux-channel-message':
        case 'mux-target-message': {
          const inner = raw.payload?.message as BridgeServerMessage | undefined;
          if (inner && typeof inner.type === 'string') {
            dispatchInner(inner);
          }
          break;
        }
        case 'mux-channel-closed': {
          const reason = String(raw.payload?.reason || 'mux channel closed');
          const code = typeof raw.payload?.code === 'string' ? raw.payload.code : undefined;
          handlers.onError?.(reason, code);
          break;
        }
        case 'mux-error': {
          const reason = String(raw.payload?.message || 'mux error');
          const code = typeof raw.payload?.code === 'string' ? raw.payload.code : undefined;
          handlers.onError?.(reason, code);
          break;
        }
        default: {
          if (raw && typeof raw.type === 'string') {
            dispatchInner(raw as unknown as BridgeServerMessage);
          }
          break;
        }
      }
    } catch (error) {
      handlers.onError?.(error instanceof Error ? error.message : String(error));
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
