// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { encoderBudgetConflictSignalChannel } from '@zterm/shared';
import { RemoteWindowEncoderEvictDialog } from './RemoteWindowEncoderEvictDialog';

const activeStreams = [{
  streamId: 'evict-me',
  targetId: 'target-old',
  title: 'Older pane',
}];

afterEach(cleanup);

describe('RemoteWindowEncoderEvictDialog request binding', () => {
  it('receives the RPC conflict before failure rendering and presents it on refocus', () => {
    const pending = { current: 'starting-a' as string | null };
    const retry = vi.fn();
    const dialog = (id: string | null) => <RemoteWindowEncoderEvictDialog pendingStreamId={pending} failedStreamId={id} onRetryAfterEvict={retry} />;
    const view = render(dialog(null));
    act(() => encoderBudgetConflictSignalChannel.publish({
      failedStreamId: 'starting-a', maxEncoders: 1, activeStreams, message: 'busy',
    }));
    pending.current = null;
    expect(screen.queryByRole('dialog')).toBeNull();
    view.rerender(dialog('starting-a'));
    fireEvent.click(screen.getByTestId('evict-stream-evict-me'));
    expect(retry).toHaveBeenCalledWith('starting-a', 'evict-me');
  });
  it('opens only for its failed pane, retries that failure with the chosen stream, and clears on cancel or stale ownership', () => {
    const retryA = vi.fn();
    const retryB = vi.fn();
    const view = render(<Harness retryA={retryA} retryB={retryB} />);

    act(() => encoderBudgetConflictSignalChannel.publish({
      failedStreamId: 'failed-a',
      maxEncoders: 2,
      activeStreams,
      message: 'Encoder budget is full',
    }));
    expect(screen.getAllByTestId('remote-window-encoder-evict-dialog')).toHaveLength(1);
    fireEvent.click(screen.getByTestId('evict-stream-evict-me'));
    expect(retryA).toHaveBeenCalledWith('failed-a', 'evict-me');
    expect(retryB).not.toHaveBeenCalled();
    expect(screen.queryByTestId('remote-window-encoder-evict-dialog')).toBeNull();

    fireEvent.click(screen.getByText('switch failure'));
    act(() => encoderBudgetConflictSignalChannel.publish({
      failedStreamId: 'failed-b',
      maxEncoders: 2,
      activeStreams,
      message: 'Encoder budget is full',
    }));
    expect(screen.getByTestId('remote-window-encoder-evict-dialog')).toBeTruthy();
    fireEvent.click(screen.getByText('取消'));
    expect(screen.queryByTestId('remote-window-encoder-evict-dialog')).toBeNull();

    fireEvent.click(screen.getByText('clear failure'));
    act(() => encoderBudgetConflictSignalChannel.publish({
      failedStreamId: 'failed-a',
      maxEncoders: 2,
      activeStreams,
      message: 'Stale conflict',
    }));
    expect(screen.queryByTestId('remote-window-encoder-evict-dialog')).toBeNull();
    view.rerender(<Harness retryA={retryA} retryB={retryB} />);
    expect(screen.queryByTestId('remote-window-encoder-evict-dialog')).toBeNull();
  });
});

function Harness({ retryA, retryB }: { retryA: ReturnType<typeof vi.fn>; retryB: ReturnType<typeof vi.fn> }) {
  const [pending, setPending] = useState('failed-a');
  return (
    <>
      <RemoteWindowEncoderEvictDialog failedStreamId={pending === 'failed-a' || pending === 'failed-b' ? pending : null} onRetryAfterEvict={pending === 'failed-a' ? retryA : retryB} />
      <button type="button" onClick={() => setPending('failed-b')}>switch failure</button>
      <button type="button" onClick={() => setPending('none')}>clear failure</button>
    </>
  );
}
