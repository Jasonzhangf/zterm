// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RemoteWindowImmersiveExitPill, useRemoteWindowImmersiveFullscreen } from './RemoteWindowImmersiveControls';

function Harness({
  active,
  onExit,
  androidGestureCaptureActive,
  onRemoteAndroidBack,
}: {
  active: boolean;
  onExit: () => void;
  androidGestureCaptureActive?: boolean;
  onRemoteAndroidBack?: () => void;
}) {
  useRemoteWindowImmersiveFullscreen(active, onExit, {
    androidGestureCaptureActive,
    onRemoteAndroidBack,
  });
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

  it('captures remote Android gestures independently of immersive fullscreen and forwards back events', () => {
    const setImmersive = vi.fn();
    const setRemoteAndroidGestureCapture = vi.fn();
    const onExit = vi.fn();
    const onRemoteAndroidBack = vi.fn();
    (window as unknown as {
      ZTermSystemBars?: {
        setImmersive: (v: boolean) => void;
        setRemoteAndroidGestureCapture: (v: boolean) => void;
      };
    }).ZTermSystemBars = { setImmersive, setRemoteAndroidGestureCapture };

    const { rerender, unmount } = render(
      <Harness
        active={false}
        androidGestureCaptureActive
        onExit={onExit}
        onRemoteAndroidBack={onRemoteAndroidBack}
      />,
    );
    expect(setImmersive).toHaveBeenLastCalledWith(false);
    expect(setRemoteAndroidGestureCapture).toHaveBeenLastCalledWith(true);

    window.dispatchEvent(new CustomEvent('zterm-remote-android-back'));
    expect(onRemoteAndroidBack).toHaveBeenCalledTimes(1);

    rerender(
      <Harness
        active={false}
        androidGestureCaptureActive={false}
        onExit={onExit}
        onRemoteAndroidBack={onRemoteAndroidBack}
      />,
    );
    expect(setRemoteAndroidGestureCapture).toHaveBeenLastCalledWith(false);

    window.dispatchEvent(new CustomEvent('zterm-remote-android-back'));
    expect(onRemoteAndroidBack).toHaveBeenCalledTimes(1);
    unmount();
  });

  it('ref-counts gesture capture so inactive siblings cannot clobber an active Android pane', () => {
    const setImmersive = vi.fn();
    const setRemoteAndroidGestureCapture = vi.fn();
    (window as unknown as {
      ZTermSystemBars?: {
        setImmersive: (v: boolean) => void;
        setRemoteAndroidGestureCapture: (v: boolean) => void;
      };
    }).ZTermSystemBars = { setImmersive, setRemoteAndroidGestureCapture };

    const activeView = render(
      <Harness active={false} androidGestureCaptureActive onExit={vi.fn()} onRemoteAndroidBack={vi.fn()} />,
    );
    expect(setRemoteAndroidGestureCapture).toHaveBeenLastCalledWith(true);

    const inactiveSibling = render(
      <Harness active={false} androidGestureCaptureActive={false} onExit={vi.fn()} onRemoteAndroidBack={vi.fn()} />,
    );
    inactiveSibling.unmount();
    expect(setRemoteAndroidGestureCapture).toHaveBeenLastCalledWith(true);
    expect(setRemoteAndroidGestureCapture).not.toHaveBeenCalledWith(false);

    activeView.unmount();
    expect(setRemoteAndroidGestureCapture).toHaveBeenLastCalledWith(false);
  });
});
