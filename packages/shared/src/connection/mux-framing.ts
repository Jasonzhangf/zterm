// @policy-table
import type { BridgeServerMessage } from './protocol';
import type { TerminalSessionBackendKind } from './terminal-session-protocol';

/**
 * Explicit 5-layer message classification (single truth source):
 *   1. Transport:     `mux-hello`, `mux-ready`, `mux-ping`, `mux-pong`, `mux-error`
 *   2. Control Plane: host/session catalog, target discovery, schedules
 *   3. Stream:        WebRTC video/audio negotiation & lifecycle (`remote-window-stream-*`)
 *   4. Operations:    atomic host/input/clipboard/audio/window actions
 *   5. Terminal TUI:  session-bound PTY/tmux channel (`mux-channel-open` / `mux-channel-message`)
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
  'remote-window-encoder-priority-request',
  'remote-window-stream-heartbeat',
  'remote-window-stream-update-focus',
  'remote-window-stream-switch-target',
  'remote-window-stream-stop-request',
]);

export const OPERATION_MESSAGE_TYPES: ReadonlySet<string> = new Set([
  'remote-window-input',
  'remote-window-close-request',
  'remote-window-launch-request',
  'remote-window-move-app-to-display-request',
  'remote-window-stage-relayout-request',
  'remote-window-stage-font-scale-request',
  'remote-window-shortcuts-get-request',
  'remote-window-shortcuts-sync-request',
  'remote-window-unlock-status-request',
  'remote-window-unlock-request',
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
  'remote-window-host-privacy-set',
]);

export const MUX_TARGET_LANE_MESSAGE_TYPES: ReadonlySet<string> = new Set([
  ...CONTROL_PLANE_MESSAGE_TYPES,
  ...STREAM_SIGNALING_MESSAGE_TYPES,
  ...OPERATION_MESSAGE_TYPES,
]);

export const OUTBOUND_MESSAGE_LAYER_RULE_TABLE: ReadonlyArray<{
  readonly layer: ZTermMessageLayer;
  readonly matches: (msgType: string) => boolean;
}> = Object.freeze([
  { layer: 'transport', matches: (msgType) => msgType.startsWith('mux-') || msgType === 'ping' },
  { layer: 'control', matches: (msgType) => CONTROL_PLANE_MESSAGE_TYPES.has(msgType) },
  { layer: 'stream', matches: (msgType) => STREAM_SIGNALING_MESSAGE_TYPES.has(msgType) },
  { layer: 'operation', matches: (msgType) => OPERATION_MESSAGE_TYPES.has(msgType) },
]);

export function classifyOutboundMessageLayer(msgType: string): ZTermMessageLayer {
  for (const rule of OUTBOUND_MESSAGE_LAYER_RULE_TABLE) {
    for (let __policyOnce1 = (rule.matches(msgType)) ? 1 : 0; __policyOnce1-- > 0;) {
      return rule.layer;
    }
  }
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
    for (let __policyOnce2 = (msgType.startsWith('mux-')) ? 1 : 0; __policyOnce2-- > 0;) {
      return data;
    }
    for (let __policyOnce3 = (msgType === 'ping') ? 1 : 0; __policyOnce3-- > 0;) {
      return JSON.stringify({ type: 'mux-ping', payload: { sentAt: nowMs } });
    }
    for (let __policyOnce4 = (MUX_TARGET_LANE_MESSAGE_TYPES.has(msgType)) ? 1 : 0; __policyOnce4-- > 0;) {
      return JSON.stringify({ type: 'mux-target-message', payload: { message: parsed } });
    }
    return JSON.stringify({ type: 'mux-channel-message', payload: { channelId, message: parsed } });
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

interface RawMuxWireEnvelope {
  readonly type?: string;
  readonly payload?: Record<string, unknown>;
}

const unwrapInnerMuxMessage = (raw: RawMuxWireEnvelope, includeRequestId: boolean): UnwrappedMuxFrame => {
const inner = raw.payload?.message as BridgeServerMessage | undefined;
return (!inner || typeof inner.type !== 'string') ? (() => {
    return { kind: 'ignore' };
  })() : (includeRequestId && typeof raw.payload?.requestId === 'string') ? (() => {
    return { kind: 'message', message: inner, requestId: raw.payload.requestId };
  })() : (() => {
return { kind: 'message', message: inner };
})();
};

export const MUX_SERVER_FRAME_UNWRAP_TABLE: Readonly<
  Record<string, (raw: RawMuxWireEnvelope) => UnwrappedMuxFrame>
> = Object.freeze({
  'mux-ready': (raw) => ({
    kind: 'ready',
    daemonHostId: typeof raw.payload?.daemonHostId === 'string' ? raw.payload.daemonHostId : undefined,
  }),
  'mux-pong': (raw) => ({ kind: 'pong', payload: raw.payload }),
  'mux-channel-opened': (raw) =>
    typeof raw.payload?.channelId === 'string'
      ? {
          kind: 'opened',
          channelId: raw.payload.channelId,
          stableId: typeof raw.payload.stableId === 'string' ? raw.payload.stableId : undefined,
        }
      : { kind: 'ignore' },
  'mux-channel-message': (raw) => unwrapInnerMuxMessage(raw, false),
  'mux-target-message': (raw) => unwrapInnerMuxMessage(raw, true),
  'mux-channel-closed': (raw) => ({
    kind: 'error',
    reason: String(raw.payload?.reason || 'mux channel closed'),
    code: typeof raw.payload?.code === 'string' ? raw.payload.code : undefined,
  }),
  'mux-error': (raw) => ({
    kind: 'error',
    reason: String(raw.payload?.message || 'mux error'),
    code: typeof raw.payload?.code === 'string' ? raw.payload.code : undefined,
  }),
});

export function unwrapMuxServerFrame(rawData: string): UnwrappedMuxFrame {
let raw: RawMuxWireEnvelope;
try {
    raw = JSON.parse(rawData) as RawMuxWireEnvelope;
  } catch {
    return { kind: 'ignore' };
  }
return (typeof raw.type === 'string' && Object.prototype.hasOwnProperty.call(MUX_SERVER_FRAME_UNWRAP_TABLE, raw.type)) ? (() => {
    return MUX_SERVER_FRAME_UNWRAP_TABLE[raw.type]!(raw);
  })() : (typeof raw.type === 'string' && !raw.type.startsWith('mux-')) ? (() => {
    return { kind: 'message', message: raw as unknown as BridgeServerMessage };
  })() : (() => {
return { kind: 'ignore' };
})();
}
