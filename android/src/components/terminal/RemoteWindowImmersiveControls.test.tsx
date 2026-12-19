// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RemoteWindowImmersiveExitPill, useRemoteWindowImmersiveFullscreen } from './RemoteWindowImmersiveControls';

function Harness({ active, onExit }: { active: boolean; onExit: () => void }) {
  useRemoteWindowImmersiveFullscreen(active, onExit);
  return active ? <RemoteWindowImmersiveExitPill onExit={onExit} /> : null;
}

afterEach(() => {
  cleanup();
  delete (window as unknown as { ZTermSystemBars?: unknown }).ZTermSystemBars;
});

describe('RemoteWindowImmersiveControls', () => {
  it('toggles native immersive bars, renders translucent exit pill, and exits on click or Escape', () => {
    const setImmersive = vi.fn();
    const onExit = vi.fn();
    (window as unknown as { ZTermSystemBars?: { setImmersive: (v: boolean) => void } }).ZTermSystemBars = { setImmersive };

    const { rerender, unmount } = render(<Harness active onExit={onExit} />);
    expect(setImmersive).toHaveBeenLastCalledWith(true);

    const pill = screen.getByTestId('remote-window-immersive-exit-pill');
    expect(pill.textContent).toContain('退出全屏');
    fireEvent.click(pill);
    expect(onExit).toHaveBeenCalledTimes(1);

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onExit).toHaveBeenCalledTimes(2);

    rerender(<Harness active={false} onExit={onExit} />);
    expect(setImmersive).toHaveBeenLastCalledWith(false);
    expect(screen.queryByTestId('remote-window-immersive-exit-pill')).toBeNull();
    unmount();
  });
});
