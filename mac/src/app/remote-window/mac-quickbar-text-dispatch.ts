import { MAC_QUICKBAR_TEXT_DISPATCH_TABLE } from './mac-quickbar-text-dispatch.tables.generated';
import { parseRemoteWindowQuickPhraseSequence } from '@zterm/shared';
import { decideMacExactStrictNull } from '@zterm/shared/workspace/workspace-policy-wasm';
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

export type MacQuickBarTextDispatchMode =
  | 'noop'
  | 'enter-only'
  | 'text-only'
  | 'text-then-delayed-enter';

export interface MacQuickBarTextDispatchRow {
  readonly hasText: boolean;
  readonly hasTrailingEnter: boolean;
  readonly mode: MacQuickBarTextDispatchMode;
}

export function decideMacQuickBarTextDispatchMode(
  input: { readonly hasText: boolean; readonly hasTrailingEnter: boolean },
  table: readonly MacQuickBarTextDispatchRow[] = MAC_QUICKBAR_TEXT_DISPATCH_TABLE,
): MacQuickBarTextDispatchMode {
  return decideMacExactStrictNull(table, {
    hasText: input.hasText,
    hasTrailingEnter: input.hasTrailingEnter,
  }).mode;
}

export { MAC_QUICKBAR_TEXT_DISPATCH_TABLE };

export interface DispatchMacQuickBarTextSequenceOptions {
  sequence: string;
  streamId?: string | null;
  transport?: Pick<MacRemoteWindowTransportPort, 'onServerMessage'> | null;
  sendImeText: (text: string) => void;
  sendEnter: () => void;
  postAckDelayMs?: number;
  fallbackDelayMs?: number;
  dispatchTable?: readonly MacQuickBarTextDispatchRow[];
}

export function dispatchMacQuickBarTextSequence(
  options: DispatchMacQuickBarTextSequenceOptions,
): () => void {
  const { text, hasTrailingEnter } = parseRemoteWindowQuickPhraseSequence(options.sequence);
  const mode = decideMacQuickBarTextDispatchMode(
    { hasText: Boolean(text), hasTrailingEnter },
    options.dispatchTable,
  );
  const handlers: Record<MacQuickBarTextDispatchMode, () => () => void> = {
    noop: () => () => {},
    'enter-only': () => {
      options.sendEnter();
      return () => {};
    },
    'text-only': () => {
      options.sendImeText(text);
      return () => {};
    },
    'text-then-delayed-enter': () => {
      options.sendImeText(text);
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
    },
  };
  return handlers[mode]();
}
