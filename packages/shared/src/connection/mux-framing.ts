import type { BridgeServerMessage } from './protocol';
import type { TerminalSessionBackendKind } from './terminal-session-protocol';

/**
 * Explicit 5-layer message classification (single truth source):
 *   1. Transport:     `mux-hello`, `mux-ready`, `mux-ping`, `mux-pong`, `mux-error`
 *   2. Control Plane: host/session catalog, target discovery, schedules
 *   3. Stream:        WebRTC video/audio negotiation & lifecycle (`remote-window-stream-*`)
 *   4. Operations:    atomic host/input/clipboard/audio/window actions
 *   5. Terminal TUI:  session-bound PTY/tmux channel (`mux-channel-open` / `mux-channel-message`)
 *
 * Control Plane, Stream, and Operations are host-scoped (`mux-target-message`) and MUST NOT
 * require an open Terminal TUI channel or tmux session.
 */
export type ZTermMessageLayer = 'transport' | 'control' | 'stream' | 'operation' | 'tui';

export const CONTROL_PLANE_MESSAGE_TYPES: ReadonlySet<string> = new Set([
  'list-sessions',
  'tmux-create-session',
  'tmux-rename-session',
  'tmux-kill-session',
  'terminal-snapshot-request',
  'remote-window-targets-request',
]);

export const STREAM_SIGNALING_MESSAGE_TYPES: ReadonlySet<string> = new Set([
  'remote-window-stream-start-v2-request',
  'remote-window-stream-answer-v2',
  'remote-window-stream-ice-candidate',
  'remote-window-stream-quality-request',
  'remote-window-stream-update-focus',
  'remote-window-stream-switch-target',
  'remote-window-stream-stop-request',
]);

export const OPERATION_MESSAGE_TYPES: ReadonlySet<string> = new Set([
  'remote-window-input',
  'remote-window-close-request',
  'remote-window-browser-user-agent-request',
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

export const MUX_TARGET_LANE_MESSAGE_TYPES: ReadonlySet<string> = new Set([
  ...CONTROL_PLANE_MESSAGE_TYPES,
  ...STREAM_SIGNALING_MESSAGE_TYPES,
  ...OPERATION_MESSAGE_TYPES,
]);

export function classifyOutboundMessageLayer(msgType: string): ZTermMessageLayer {
  if (msgType.startsWith('mux-') || msgType === 'ping') return 'transport';
  if (CONTROL_PLANE_MESSAGE_TYPES.has(msgType)) return 'control';
  if (STREAM_SIGNALING_MESSAGE_TYPES.has(msgType)) return 'stream';
  if (OPERATION_MESSAGE_TYPES.has(msgType)) return 'operation';
  return 'tui';
}

export interface MuxChannelOpenInput {
  channelId: string;
  sessionName: string;
  backend?: TerminalSessionBackendKind;
  existingOnly?: true;
  expectedSessionIdentity?: string;
  cols: number;
  rows: number;
  widthMode?: string;
  bodySubscribed?: boolean;
}

export function buildMuxHelloFrame(clientInstanceId: string, version = 1): string {
  return JSON.stringify({
    type: 'mux-hello',
    payload: { version, clientInstanceId },
  });
}

export function buildMuxChannelOpenFrame(input: MuxChannelOpenInput): string {
  return JSON.stringify({
    type: 'mux-channel-open',
    payload: {
      channelId: input.channelId,
      sessionName: input.sessionName || 'main',
      backend: input.backend,
      existingOnly: input.existingOnly,
      expectedSessionIdentity: input.expectedSessionIdentity,
      cols: input.cols || 80,
      rows: input.rows || 24,
      widthMode: input.widthMode || 'mirror-fixed',
      bodySubscribed: input.bodySubscribed ?? true,
    },
  });
}

export function wrapMuxOutboundJson(data: string, channelId: string, nowMs = Date.now()): string {
  try {
    const parsed = JSON.parse(data) as { type?: string };
    const msgType = parsed?.type ?? '';
    if (msgType.startsWith('mux-')) {
      return data;
    }
    if (msgType === 'ping') {
      return JSON.stringify({
        type: 'mux-ping',
        payload: { sentAt: nowMs },
      });
    }
    if (MUX_TARGET_LANE_MESSAGE_TYPES.has(msgType)) {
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
}

export type UnwrappedMuxFrame =
  | { kind: 'ready'; daemonHostId?: string }
  | { kind: 'pong'; payload: Record<string, unknown> | undefined }
  | { kind: 'opened'; channelId: string; stableId?: string }
  | { kind: 'message'; message: BridgeServerMessage; requestId?: string }
  | { kind: 'error'; reason: string; code?: string }
  | { kind: 'ignore' };

export function unwrapMuxServerFrame(rawData: string): UnwrappedMuxFrame {
  let raw: { type?: string; payload?: Record<string, unknown> };
  try {
    raw = JSON.parse(rawData) as { type?: string; payload?: Record<string, unknown> };
  } catch {
    return { kind: 'ignore' };
  }
  switch (raw.type) {
    case 'mux-ready':
      return {
        kind: 'ready',
        daemonHostId: typeof raw.payload?.daemonHostId === 'string' ? raw.payload.daemonHostId : undefined,
      };
    case 'mux-pong':
      return { kind: 'pong', payload: raw.payload };
    case 'mux-channel-opened':
      if (typeof raw.payload?.channelId !== 'string') return { kind: 'ignore' };
      return {
        kind: 'opened',
        channelId: raw.payload.channelId,
        stableId: typeof raw.payload.stableId === 'string' ? raw.payload.stableId : undefined,
      };
    case 'mux-channel-message':
    case 'mux-target-message': {
      const inner = raw.payload?.message as BridgeServerMessage | undefined;
      if (inner && typeof inner.type === 'string') {
        if (raw.type === 'mux-target-message' && typeof raw.payload?.requestId === 'string') {
          return { kind: 'message', message: inner, requestId: raw.payload.requestId };
        }
        return { kind: 'message', message: inner };
      }
      return { kind: 'ignore' };
    }
    case 'mux-channel-closed':
      return {
        kind: 'error',
        reason: String(raw.payload?.reason || 'mux channel closed'),
        code: typeof raw.payload?.code === 'string' ? raw.payload.code : undefined,
      };
    case 'mux-error':
      return {
        kind: 'error',
        reason: String(raw.payload?.message || 'mux error'),
        code: typeof raw.payload?.code === 'string' ? raw.payload.code : undefined,
      };
    default:
      if (typeof raw.type === 'string' && !raw.type.startsWith('mux-')) {
        return { kind: 'message', message: raw as unknown as BridgeServerMessage };
      }
      return { kind: 'ignore' };
  }
}
