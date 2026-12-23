// @policy-table
import type {
  RemoteWindowBrowserUserAgent,
  RemoteWindowInputEventPayload,
  RemoteWindowStreamTargetManifest,
} from '@zterm/shared';

type RemoteWindowInputEvent = RemoteWindowInputEventPayload['event'];

/**
 * Atomic Operation Layer (decoupled from Transport, TUI, and Media Stream).
 * Each function constructs and dispatches a single typed host/input/clipboard/audio
 * operation over either the low-latency DataChannel or the host target-lane control channel.
 */

export interface RemoteOperationTransport {
  sendRawJson: (message: unknown) => boolean;
}

export interface RemoteInputDataChannels {
  reliable?: RTCDataChannel | null;
  continuous?: RTCDataChannel | null;
}

const DATA_CHANNEL_BUFFERED_LIMIT_BYTES = 16 * 1024;

export function buildKeyTapEvents(
  key: string,
  modifiers?: { metaKey?: boolean; ctrlKey?: boolean; altKey?: boolean; shiftKey?: boolean; code?: string },
): [RemoteWindowInputEvent, RemoteWindowInputEvent] {
  const code = modifiers?.code || (
    key.length === 1 && /^[a-z]$/i.test(key)
      ? `Key${key.toUpperCase()}`
      : key.length === 1 && /^[0-9]$/.test(key)
        ? `Digit${key}`
        : key
  );
  const base = {
    kind: 'key' as const,
    key,
    code,
    ...(key.length === 1 ? { text: key } : {}),
    metaKey: Boolean(modifiers?.metaKey),
    ctrlKey: Boolean(modifiers?.ctrlKey),
    altKey: Boolean(modifiers?.altKey),
    shiftKey: Boolean(modifiers?.shiftKey),
  };
  return [
    { ...base, phase: 'down' },
    { ...base, phase: 'up' },
  ];
}

export function dispatchRemoteInputOp(options: {
  transport: RemoteOperationTransport;
  channels?: RemoteInputDataChannels;
  streamId: string;
  targetId: string;
  event: RemoteWindowInputEvent;
  lane?: 'reliable' | 'continuous';
  sequence: string;
  nowMs?: number;
}): boolean {
  const lane = options.lane ?? 'reliable';
  const now = options.nowMs ?? Date.now();
  const payload: RemoteWindowInputEventPayload = {
    streamId: options.streamId,
    targetId: options.targetId,
    deliveryKind: lane === 'continuous' ? 'sample' : 'action',
    sampledAtMs: now,
    ...(lane === 'reliable' ? { deadlineMs: now + 8000 } : {}),
    event: options.event,
  };
  const preferredChannel = lane === 'continuous'
    ? (options.channels?.continuous && options.channels.continuous.readyState === 'open'
      ? options.channels.continuous
      : options.channels?.reliable)
    : options.channels?.reliable;
  for (let __policyOnce1 = (preferredChannel
    && preferredChannel.readyState === 'open'
    && (typeof preferredChannel.bufferedAmount !== 'number' || preferredChannel.bufferedAmount < DATA_CHANNEL_BUFFERED_LIMIT_BYTES)) ? 1 : 0; __policyOnce1-- > 0;) {
    try {
      preferredChannel!.send(JSON.stringify(payload));
      return true;
    } catch {
      // Fall back to target-lane control transport when DataChannel send throws.
    }
  }
  return options.transport.sendRawJson({
    type: 'remote-window-input',
    control: {
      version: 1,
      sequence: options.sequence,
      lane,
      attempt: 1,
      sentAtMs: now,
    },
    payload,
  });
}

export function dispatchBrowserUserAgentOp(options: {
  transport: RemoteOperationTransport;
  target: RemoteWindowStreamTargetManifest;
  userAgent: RemoteWindowBrowserUserAgent;
  requestId: string;
}): boolean {
return (options.target.videoTarget.kind !== 'app-window') ? (() => {
    return false;
  })() : (() => {
return options.transport.sendRawJson({
    type: 'remote-window-browser-user-agent-request',
    payload: {
      requestId: options.requestId,
      target: options.target,
      userAgent: options.userAgent,
    },
  });
})();
}

export function dispatchClipboardSetTextOp(transport: RemoteOperationTransport, text: string): boolean {
  return transport.sendRawJson({
    type: 'remote-clipboard-set',
    payload: { text },
  });
}

export function dispatchClipboardSetImageOp(transport: RemoteOperationTransport, imagePngBase64: string): boolean {
  return transport.sendRawJson({
    type: 'remote-clipboard-set',
    payload: { imagePngBase64 },
  });
}

export function dispatchClipboardGetOp(
  transport: RemoteOperationTransport,
  requestId: string,
  lastSignature?: string,
): boolean {
  return transport.sendRawJson({
    type: 'remote-clipboard-get',
    payload: {
      requestId,
      ...(lastSignature ? { lastSignature } : {}),
    },
  });
}

export function dispatchRemoteAudioToggleOp(transport: RemoteOperationTransport, enabled: boolean): boolean {
  return transport.sendRawJson({
    type: enabled ? 'remote-audio-start' : 'remote-audio-stop',
  });
}
