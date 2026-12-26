// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AndroidEmulatorChromeBar } from './AndroidEmulatorChromeBar';

afterEach(cleanup);

describe('AndroidEmulatorChromeBar', () => {
  it('renders single emulator bottom row with 3 nav keys, IME, audio, and more', () => {
    const onSendAndroidAction = vi.fn();
    render(
      <AndroidEmulatorChromeBar
        privacyScreenOffSupported
        audioRouteMode="remote-mute-host"
        onAudioRouteModeChange={vi.fn()}
        onSendAndroidAction={onSendAndroidAction}
        onDispatchInputEvents={vi.fn()}
        onTogglePrivacyScreenOff={vi.fn()}
        onOpenUnlockCard={vi.fn()}
      />,
    );
    expect(screen.getByTestId('android-nav-back')).toBeTruthy();
    expect(screen.getByTestId('android-nav-home')).toBeTruthy();
    expect(screen.getByTestId('android-nav-recents')).toBeTruthy();
    expect(screen.getByTestId('android-nav-ime')).toBeTruthy();
    expect(screen.getByTestId('android-nav-audio')).toBeTruthy();
    expect(screen.getByTestId('android-nav-more')).toBeTruthy();

    fireEvent.click(screen.getByTestId('android-nav-home'));
    expect(onSendAndroidAction).toHaveBeenCalledWith('home');
  });

  it('auto-opens IME bar on remoteTextInputFocusNonce and dispatches Chinese UTF-8 text', () => {
    const onDispatchInputEvents = vi.fn();
    const { rerender } = render(
      <AndroidEmulatorChromeBar
        privacyScreenOffSupported
        audioRouteMode="remote-mute-host"
        remoteTextInputFocusNonce={0}
        onAudioRouteModeChange={vi.fn()}
        onSendAndroidAction={vi.fn()}
        onDispatchInputEvents={onDispatchInputEvents}
        onTogglePrivacyScreenOff={vi.fn()}
        onOpenUnlockCard={vi.fn()}
      />,
    );
    expect(screen.queryByTestId('android-ime-input-bar')).toBeNull();

    rerender(
      <AndroidEmulatorChromeBar
        privacyScreenOffSupported
        audioRouteMode="remote-mute-host"
        remoteTextInputFocusNonce={1}
        onAudioRouteModeChange={vi.fn()}
        onSendAndroidAction={vi.fn()}
        onDispatchInputEvents={onDispatchInputEvents}
        onTogglePrivacyScreenOff={vi.fn()}
        onOpenUnlockCard={vi.fn()}
      />,
    );
    const field = screen.getByTestId('android-ime-input-field') as HTMLInputElement;
    fireEvent.change(field, { target: { value: '你好测试' } });
    fireEvent.click(screen.getByTestId('android-ime-send'));
    expect(onDispatchInputEvents).toHaveBeenCalledWith([
      { kind: 'key', phase: 'down', key: 'Unidentified', code: 'Unidentified', text: '你好测试' },
    ]);
    expect(field.value).toBe('');
  });

  it('switches audio route modes cleanly via popover', () => {
    const onAudioRouteModeChange = vi.fn();
    render(
      <AndroidEmulatorChromeBar
        privacyScreenOffSupported
        audioRouteMode="remote-mute-host"
        onAudioRouteModeChange={onAudioRouteModeChange}
        onSendAndroidAction={vi.fn()}
        onDispatchInputEvents={vi.fn()}
        onTogglePrivacyScreenOff={vi.fn()}
        onOpenUnlockCard={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByTestId('android-nav-audio'));
    fireEvent.click(screen.getByTestId('android-audio-route-both'));
    expect(onAudioRouteModeChange).toHaveBeenCalledWith('both');
  });

  it('defaults expanded, collapses and expands only manually, and never auto-collapses on rerender', () => {
    const props = {
      privacyScreenOffSupported: true,
      audioRouteMode: 'remote-mute-host' as const,
      onAudioRouteModeChange: vi.fn(),
      onSendAndroidAction: vi.fn(),
      onDispatchInputEvents: vi.fn(),
      onTogglePrivacyScreenOff: vi.fn(),
      onOpenUnlockCard: vi.fn(),
    };
    const { rerender } = render(<AndroidEmulatorChromeBar {...props} safeAreaBottom={false} />);
    const bar = screen.getByTestId('android-three-button-nav-bar');
    expect(bar.getAttribute('data-collapsed')).toBe('false');
    expect(screen.getByTestId('android-nav-collapse')).toBeTruthy();

    rerender(<AndroidEmulatorChromeBar {...props} safeAreaBottom={false} remoteTextInputBlurNonce={1} />);
    expect(screen.getByTestId('android-three-button-nav-bar').getAttribute('data-collapsed')).toBe('false');

    fireEvent.click(screen.getByTestId('android-nav-collapse'));
    expect(screen.getByTestId('android-three-button-nav-bar').getAttribute('data-collapsed')).toBe('true');
    expect(screen.getByTestId('android-nav-expand')).toBeTruthy();
    expect(screen.queryByTestId('android-nav-home')).toBeNull();

    fireEvent.click(screen.getByTestId('android-nav-expand'));
    expect(screen.getByTestId('android-three-button-nav-bar').getAttribute('data-collapsed')).toBe('false');
    expect(screen.getByTestId('android-nav-home')).toBeTruthy();
  });
});
