import { remoteWindowDirectImeSignalChannel, remoteWindowInputAckSignalChannel } from '@zterm/shared';
// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Keyboard } from '@capacitor/keyboard';
import { ImeAnchor } from '../../plugins/ImeAnchorPlugin';
import { RemoteWindowBottomDocks } from './RemoteWindowBottomDocks';
import type { RemoteWindowStreamTargetManifest } from '../../lib/types';

vi.mock('@capacitor/keyboard', () => ({
  Keyboard: {
    show: vi.fn().mockResolvedValue(undefined),
    hide: vi.fn().mockResolvedValue(undefined),
  },
}));

vi.mock('../../plugins/ImeAnchorPlugin', () => ({
  ImeAnchor: {
    setEditorActive: vi.fn().mockResolvedValue({}),
    show: vi.fn().mockResolvedValue({}),
    hide: vi.fn().mockResolvedValue(undefined),
  },
}));

const activeTarget: RemoteWindowStreamTargetManifest = {
  streamTargetId: 'app-window:101',
  videoTarget: {
    kind: 'app-window',
    appBundleId: 'com.apple.Safari',
    pid: 42,
    windowId: '101',
    title: 'Safari',
    windowBoundsTopLeftPx: { x: 0, y: 0, width: 1280, height: 800 },
  },
  inputTarget: { kind: 'app-window' },
  streamMode: 'interactive',
  focusPolicy: 'bring-to-focus',
  inputRoute: 'os-event',
  capture: {
    source: 'ScreenCaptureKit',
    coordinateSpace: 'macos-top-left-px',
    scale: 1,
    createdAt: '2026-12-07T00:00:00.000Z',
  },
};

function createProps(overrides: Partial<Parameters<typeof RemoteWindowBottomDocks>[0]> = {}) {
  return {
    activeSessionId: 'session-1',
    streamId: 'stream-1',
    activeTarget,
    targets: [activeTarget],
    imeOpen: false,
    bottomInsetPx: 0,
    bottomChromeInsetPx: 0,
    pasteShortcut: 'cmd+v' as const,
    quickBarExpanded: false,
    onToggleQuickBar: vi.fn(),
    quickBarPillButtonRef: createRef<HTMLButtonElement | null>(),
    quickBarPillHandlers: {
      onPointerDown: vi.fn(),
      onPointerMove: vi.fn(),
      onPointerUp: vi.fn(),
      onPointerCancel: vi.fn(),
      onTouchStart: vi.fn(),
      onTouchMove: vi.fn(),
      onTouchEnd: vi.fn(),
      onTouchCancel: vi.fn(),
    },
    suppressQuickBarPillClickRef: { current: false },
    quickBarDockRef: createRef<HTMLDivElement | null>(),
    suppressBackgroundCloseUntilRef: { current: 0 },
    onRequestKeyboard: vi.fn(),
    remoteTextInputFocusNonce: 0,
    onSelectTarget: vi.fn(),
    sendInput: vi.fn().mockReturnValue(true),
    renderStreamQuickBar: () => null,
    ...overrides,
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  window.localStorage.clear();
  vi.mocked(Keyboard.show).mockClear();
  vi.mocked(Keyboard.hide).mockClear();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('RemoteWindowBottomDocks IME close on send', () => {
  it('opens IME on remote text input focus and closes IME via Keyboard.hide() after clicking send', () => {
    const props = createProps();
    const { rerender } = render(<RemoteWindowBottomDocks {...props} />);

    rerender(<RemoteWindowBottomDocks {...props} remoteTextInputFocusNonce={1} />);
    vi.advanceTimersByTime(100);

    const textarea = screen.getByTestId('remote-window-standalone-input') as HTMLTextAreaElement;
    expect(textarea).toBeTruthy();
    expect(Keyboard.show).toHaveBeenCalled();

    fireEvent.change(textarea, { target: { value: 'hello world' } });
    fireEvent.click(screen.getByTestId('remote-window-standalone-send'));

    expect(props.sendInput).toHaveBeenCalledWith(
      'session-1',
      expect.objectContaining({
        streamId: 'stream-1',
        targetId: 'app-window:101',
        event: expect.objectContaining({ kind: 'key', text: 'hello world' }),
      }),
    );
    expect(screen.queryByTestId('remote-window-standalone-input')).toBeNull();
    expect(Keyboard.hide).toHaveBeenCalledTimes(1);
  });

  it('cancels pending Keyboard.show() focus timer when user sends immediately', () => {
    const props = createProps();
    const { rerender } = render(<RemoteWindowBottomDocks {...props} />);

    rerender(<RemoteWindowBottomDocks {...props} remoteTextInputFocusNonce={1} />);
    const textarea = screen.getByTestId('remote-window-standalone-input') as HTMLTextAreaElement;
    vi.mocked(Keyboard.show).mockClear();

    fireEvent.change(textarea, { target: { value: 'fast send' } });
    fireEvent.click(screen.getByTestId('remote-window-standalone-send'));

    expect(Keyboard.hide).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(100);
    expect(Keyboard.show).not.toHaveBeenCalled();
  });

  it('closes IME via Keyboard.hide() when pressing Enter without Shift', () => {
    const props = createProps();
    const { rerender } = render(<RemoteWindowBottomDocks {...props} />);

    rerender(<RemoteWindowBottomDocks {...props} remoteTextInputFocusNonce={1} />);
    vi.advanceTimersByTime(100);

    const textarea = screen.getByTestId('remote-window-standalone-input') as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: 'enter send' } });
    fireEvent.keyDown(textarea, { key: 'Enter', shiftKey: false });

    expect(screen.queryByTestId('remote-window-standalone-input')).toBeNull();
    expect(Keyboard.hide).toHaveBeenCalledTimes(1);
  });

  it('keeps input dock open and does not call Keyboard.hide() when auto-collapse is toggled off', () => {
    const props = createProps();
    const { rerender } = render(<RemoteWindowBottomDocks {...props} />);

    rerender(<RemoteWindowBottomDocks {...props} remoteTextInputFocusNonce={1} />);
    vi.advanceTimersByTime(100);

    fireEvent.click(screen.getByTestId('remote-window-auto-collapse-toggle'));
    const textarea = screen.getByTestId('remote-window-standalone-input') as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: 'keep open' } });
    fireEvent.click(screen.getByTestId('remote-window-standalone-send'));

    expect(screen.getByTestId('remote-window-standalone-input')).toBeTruthy();
    expect(Keyboard.hide).not.toHaveBeenCalled();
  });

  it('hides floating composer and opens IME directly when direct-IME mode is enabled', () => {
    const props = createProps();
    const { rerender } = render(<RemoteWindowBottomDocks {...props} />);

    rerender(<RemoteWindowBottomDocks {...props} remoteTextInputFocusNonce={1} />);
    vi.advanceTimersByTime(100);
    expect(screen.getByTestId('remote-window-standalone-input')).toBeTruthy();

    fireEvent.click(screen.getByTestId('remote-window-direct-ime-toggle'));
    expect(screen.queryByTestId('remote-window-standalone-input')).toBeNull();
    expect(props.onRequestKeyboard).toHaveBeenCalledTimes(1);

    // Subsequent remote input focus opens IME directly without re-opening floating composer
    rerender(<RemoteWindowBottomDocks {...props} remoteTextInputFocusNonce={2} />);
    expect(screen.queryByTestId('remote-window-standalone-input')).toBeNull();
    expect(props.onRequestKeyboard).toHaveBeenCalledTimes(2);
    expect(Keyboard.show).toHaveBeenCalled();

    // Switching back from direct-IME to floating composer disables native ImeAnchor focus lock
    // so typing into the standalone textarea works without focus-stealing loops.
    window.localStorage.setItem('zterm:remote-window-direct-ime:v1', '0');
    remoteWindowDirectImeSignalChannel.publish(false);
    rerender(<RemoteWindowBottomDocks {...props} remoteTextInputFocusNonce={3} />);
    vi.advanceTimersByTime(100);
    const restoredTextarea = screen.getByTestId('remote-window-standalone-input') as HTMLTextAreaElement;
    expect(restoredTextarea).toBeTruthy();
    expect(ImeAnchor.setEditorActive).toHaveBeenCalledWith({ active: true });
    fireEvent.change(restoredTextarea, { target: { value: 'after direct ime' } });
    expect(restoredTextarea.value).toBe('after direct ime');
  });

  it('persists unsent draft across unmount/remount, retries with same idempotency key, and clears only on ACK', () => {
    const props = createProps();
    const { rerender, unmount } = render(<RemoteWindowBottomDocks {...props} />);
    rerender(<RemoteWindowBottomDocks {...props} remoteTextInputFocusNonce={1} />);
    vi.advanceTimersByTime(100);

    const textarea = screen.getByTestId('remote-window-standalone-input') as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: 'important unsent message' } });
    expect(window.localStorage.getItem('zterm:remote-window-active-draft:v1')).toBe('important unsent message');

    // Simulate closing UI / killing app and reopening: draft must still be there!
    unmount();
    const props2 = createProps();
    const view2 = render(<RemoteWindowBottomDocks {...props2} />);
    view2.rerender(<RemoteWindowBottomDocks {...props2} remoteTextInputFocusNonce={1} />);
    vi.advanceTimersByTime(100);
    const restored = screen.getByTestId('remote-window-standalone-input') as HTMLTextAreaElement;
    expect(restored.value).toBe('important unsent message');

    // Send without ACK -> draft stays persisted and retries with exact same requestId
    fireEvent.click(screen.getByTestId('remote-window-standalone-send'));
    expect(window.localStorage.getItem('zterm:remote-window-active-draft:v1')).toBe('important unsent message');
    const firstPayload = vi.mocked(props2.sendInput).mock.calls[0]?.[1] as { requestId?: string };
    expect(firstPayload.requestId).toBeTruthy();

    vi.advanceTimersByTime(2600);
    // Retry #2 uses the EXACT same idempotency key
    const retryPayload = vi.mocked(props2.sendInput).mock.calls[2]?.[1] as { requestId?: string };
    expect(retryPayload.requestId).toBe(firstPayload.requestId);
    expect(window.localStorage.getItem('zterm:remote-window-active-draft:v1')).toBe('important unsent message');

    // Daemon confirms receipt via zterm-rw-input-ack -> draft clears from localStorage
    remoteWindowInputAckSignalChannel.publish({
      sequence: firstPayload.requestId, streamId: 'stream-1', targetId: 'app-window:101', duplicate: false,
    });
    expect(window.localStorage.getItem('zterm:remote-window-active-draft:v1')).toBeNull();
  });
});
