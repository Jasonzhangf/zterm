import { parseRemoteWindowQuickPhraseSequence } from '@zterm/shared';
import type { MacRemoteWindowTransportPort } from './MacRemoteWindowClient';

/**
 * After zterm-media-rs accepts the text input event, wait briefly so host AX
 * input-box discovery + transient clipboard Cmd+V paste commit before Enter.
 */
export const MAC_QUICKBAR_POST_ACK_ENTER_DELAY_MS = 180;

/**
 * Fallback delay when a transport does not emit `remote-window-input-ack`.
 */
export const MAC_QUICKBAR_FALLBACK_ENTER_DELAY_MS = 280;

export interface DispatchMacQuickBarTextSequenceOptions {
  sequence: string;
  streamId?: string | null;
  transport?: Pick<MacRemoteWindowTransportPort, 'onServerMessage'> | null;
  sendImeText: (text: string) => void;
  sendEnter: () => void;
  postAckDelayMs?: number;
  fallbackDelayMs?: number;
}

export function dispatchMacQuickBarTextSequence(
  options: DispatchMacQuickBarTextSequenceOptions,
): () => void {
  const { text, hasTrailingEnter } = parseRemoteWindowQuickPhraseSequence(options.sequence);
  if (!text && hasTrailingEnter) {
    options.sendEnter();
    return () => {};
  }
  if (text) {
    options.sendImeText(text);
  }
  if (!hasTrailingEnter) {
    return () => {};
  }

  const postAckDelayMs = options.postAckDelayMs ?? MAC_QUICKBAR_POST_ACK_ENTER_DELAY_MS;
  const fallbackDelayMs = options.fallbackDelayMs ?? MAC_QUICKBAR_FALLBACK_ENTER_DELAY_MS;

  let settled = false;
  let enterFired = false;
  let fallbackTimer: number | null = null;
  let postAckTimer: number | null = null;
  let unsubAck: (() => void) | undefined;

  const clearTimers = () => {
    if (fallbackTimer !== null) {
      window.clearTimeout(fallbackTimer);
      fallbackTimer = null;
    }
    if (postAckTimer !== null) {
      window.clearTimeout(postAckTimer);
      postAckTimer = null;
    }
  };

  const cleanup = () => {
    settled = true;
    clearTimers();
    if (unsubAck) {
      unsubAck();
      unsubAck = undefined;
    }
  };

  const fireEnterOnce = () => {
    if (enterFired) return;
    enterFired = true;
    cleanup();
    options.sendEnter();
  };

  fallbackTimer = window.setTimeout(fireEnterOnce, fallbackDelayMs);

  if (options.transport?.onServerMessage) {
    unsubAck = options.transport.onServerMessage((msg) => {
      if (settled || enterFired) return;
      const typed = msg as {
        type?: string;
        payload?: { streamId?: string };
      };
      if (typed.type !== 'remote-window-input-ack') return;
      if (options.streamId && typed.payload?.streamId && typed.payload.streamId !== options.streamId) {
        return;
      }
      if (unsubAck) {
        unsubAck();
        unsubAck = undefined;
      }
      if (fallbackTimer !== null) {
        window.clearTimeout(fallbackTimer);
        fallbackTimer = null;
      }
      postAckTimer = window.setTimeout(fireEnterOnce, postAckDelayMs);
    });
  }

  return cleanup;
}
