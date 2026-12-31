import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BridgeServerMessage } from '@zterm/shared';
import {
  MAC_QUICKBAR_FALLBACK_ENTER_DELAY_MS,
  MAC_QUICKBAR_POST_ACK_ENTER_DELAY_MS,
  MAC_QUICKBAR_TEXT_DISPATCH_TABLE,
  dispatchMacQuickBarTextSequence,
} from './mac-quickbar-text-dispatch';

describe('dispatchMacQuickBarTextSequence', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('sends existing phrase body first and waits for input ack + settle delay before firing Enter once', () => {
    let ackListener: ((msg: BridgeServerMessage) => void) | null = null;
    const transport = {
      onServerMessage: (handler: (msg: BridgeServerMessage) => void) => {
        ackListener = handler;
        return () => {
          ackListener = null;
        };
      },
    };
    const sendImeText = vi.fn();
    const sendEnter = vi.fn();

    dispatchMacQuickBarTextSequence({
      sequence: '继续执行\r',
      streamId: 'stream-1',
      transport,
      sendImeText,
      sendEnter,
    });

    expect(sendImeText).toHaveBeenCalledTimes(1);
    expect(sendImeText).toHaveBeenCalledWith('继续执行');

    // Old 40ms race must NOT fire Enter prematurely.
    vi.advanceTimersByTime(50);
    expect(sendEnter).not.toHaveBeenCalled();

    // Unrelated stream ack must be ignored.
    ackListener?.({
      type: 'remote-window-input-ack',
      payload: { streamId: 'other-stream', targetId: 't1' },
    } as unknown as BridgeServerMessage);
    vi.advanceTimersByTime(40);
    expect(sendEnter).not.toHaveBeenCalled();

    // Matching ack schedules Enter after post-ack settle delay.
    ackListener?.({
      type: 'remote-window-input-ack',
      payload: { streamId: 'stream-1', targetId: 't1' },
    } as unknown as BridgeServerMessage);
    vi.advanceTimersByTime(MAC_QUICKBAR_POST_ACK_ENTER_DELAY_MS - 1);
    expect(sendEnter).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1);
    expect(sendEnter).toHaveBeenCalledTimes(1);

    // Fallback must never fire a duplicate Enter.
    vi.advanceTimersByTime(1000);
    expect(sendEnter).toHaveBeenCalledTimes(1);
  });

  it('uses fallback timer when no input ack arrives', () => {
    const sendImeText = vi.fn();
    const sendEnter = vi.fn();

    dispatchMacQuickBarTextSequence({
      sequence: '批准\r',
      sendImeText,
      sendEnter,
    });

    expect(sendImeText).toHaveBeenCalledWith('批准');
    vi.advanceTimersByTime(MAC_QUICKBAR_FALLBACK_ENTER_DELAY_MS - 1);
    expect(sendEnter).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(sendEnter).toHaveBeenCalledTimes(1);
  });

  it('does not send Enter when sequence has no trailing newline', () => {
    const sendImeText = vi.fn();
    const sendEnter = vi.fn();

    dispatchMacQuickBarTextSequence({
      sequence: '仅粘贴',
      sendImeText,
      sendEnter,
    });

    expect(sendImeText).toHaveBeenCalledWith('仅粘贴');
    vi.advanceTimersByTime(1000);
    expect(sendEnter).not.toHaveBeenCalled();
  });

  it('fires Enter immediately for standalone newline sequences', () => {
    const sendImeText = vi.fn();
    const sendEnter = vi.fn();

    dispatchMacQuickBarTextSequence({
      sequence: '\r',
      sendImeText,
      sendEnter,
    });

    expect(sendImeText).not.toHaveBeenCalled();
    expect(sendEnter).toHaveBeenCalledTimes(1);
  });

  it('cancels pending Enter on cleanup', () => {
    const sendImeText = vi.fn();
    const sendEnter = vi.fn();

    const cancel = dispatchMacQuickBarTextSequence({
      sequence: '继续执行\r',
      sendImeText,
      sendEnter,
    });

    cancel();
    vi.advanceTimersByTime(1000);
    expect(sendEnter).not.toHaveBeenCalled();
  });

  it('routes sequence dispatch via WASM table and flips behavior on table swap', () => {
    const sendImeText = vi.fn();
    const sendEnter = vi.fn();
    const swapped = MAC_QUICKBAR_TEXT_DISPATCH_TABLE.map((row) =>
      row.hasText && !row.hasTrailingEnter ? { ...row, mode: 'enter-only' as const } : row,
    );

    dispatchMacQuickBarTextSequence({
      sequence: '仅粘贴',
      sendImeText,
      sendEnter,
      dispatchTable: swapped,
    });

    expect(sendImeText).not.toHaveBeenCalled();
    expect(sendEnter).toHaveBeenCalledTimes(1);
  });
});
