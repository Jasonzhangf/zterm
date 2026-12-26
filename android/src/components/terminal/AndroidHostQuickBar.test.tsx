// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ANDROID_HOST_QUICK_ACTIONS } from '@zterm/shared';
import { AndroidHostQuickBar, AndroidThreeButtonNavBar } from './AndroidHostQuickBar';

describe('AndroidHostQuickBar', () => {
  afterEach(() => {
    cleanup();
  });

  it('renders all quick actions and dispatches typed onSendAndroidAction callbacks', () => {
    const onSendAndroidAction = vi.fn();
    const onTogglePrivacyScreenOff = vi.fn();
    const onOpenUnlockCard = vi.fn();

    render(
      <AndroidHostQuickBar
        privacyScreenOffSupported={false}
        onSendAndroidAction={onSendAndroidAction}
        onTogglePrivacyScreenOff={onTogglePrivacyScreenOff}
        onOpenUnlockCard={onOpenUnlockCard}
      />,
    );

    expect(screen.getByTestId('android-host-quickbar')).toBeTruthy();

    for (const item of ANDROID_HOST_QUICK_ACTIONS) {
      const btn = screen.getByTestId(`android-action-${item.action}`);
      fireEvent.click(btn);
      expect(onSendAndroidAction).toHaveBeenCalledWith(item.action);
    }
    expect(onSendAndroidAction).toHaveBeenCalledTimes(ANDROID_HOST_QUICK_ACTIONS.length);
  });

  it('gates privacy screen-off toggle when unsupported and toggles when supported', () => {
    const onTogglePrivacyScreenOff = vi.fn();
    const { rerender } = render(
      <AndroidHostQuickBar
        privacyScreenOffSupported={false}
        privacyScreenOffActive={false}
        onSendAndroidAction={vi.fn()}
        onTogglePrivacyScreenOff={onTogglePrivacyScreenOff}
        onOpenUnlockCard={vi.fn()}
      />,
    );

    const unsupportedToggle = screen.getByTestId('android-privacy-toggle') as HTMLButtonElement;
    expect(unsupportedToggle.disabled).toBe(true);
    fireEvent.click(unsupportedToggle);
    expect(onTogglePrivacyScreenOff).not.toHaveBeenCalled();

    rerender(
      <AndroidHostQuickBar
        privacyScreenOffSupported
        privacyScreenOffActive={false}
        onSendAndroidAction={vi.fn()}
        onTogglePrivacyScreenOff={onTogglePrivacyScreenOff}
        onOpenUnlockCard={vi.fn()}
      />,
    );

    const enabledToggle = screen.getByTestId('android-privacy-toggle') as HTMLButtonElement;
    expect(enabledToggle.disabled).toBe(false);
    expect(enabledToggle.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(enabledToggle);
    expect(onTogglePrivacyScreenOff).toHaveBeenCalledWith(true);

    rerender(
      <AndroidHostQuickBar
        privacyScreenOffSupported
        privacyScreenOffActive
        onSendAndroidAction={vi.fn()}
        onTogglePrivacyScreenOff={onTogglePrivacyScreenOff}
        onOpenUnlockCard={vi.fn()}
      />,
    );
    expect(screen.getByTestId('android-privacy-toggle').getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(screen.getByTestId('android-privacy-toggle'));
    expect(onTogglePrivacyScreenOff).toHaveBeenCalledWith(false);
  });

  it('invokes onOpenUnlockCard and disables controls when disabled prop is true', () => {
    const onOpenUnlockCard = vi.fn();
    const onSendAndroidAction = vi.fn();
    const { rerender } = render(
      <AndroidHostQuickBar
        privacyScreenOffSupported
        onSendAndroidAction={onSendAndroidAction}
        onTogglePrivacyScreenOff={vi.fn()}
        onOpenUnlockCard={onOpenUnlockCard}
      />,
    );

    fireEvent.click(screen.getByTestId('android-unlock-btn'));
    expect(onOpenUnlockCard).toHaveBeenCalledTimes(1);

    rerender(
      <AndroidHostQuickBar
        privacyScreenOffSupported
        disabled
        onSendAndroidAction={onSendAndroidAction}
        onTogglePrivacyScreenOff={vi.fn()}
        onOpenUnlockCard={onOpenUnlockCard}
      />,
    );
    expect((screen.getByTestId('android-action-back') as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByTestId('android-privacy-toggle') as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByTestId('android-unlock-btn') as HTMLButtonElement).disabled).toBe(true);
  });

  it('renders immersive three-button nav bar and opens compact more menu with wake, privacy, unlock, and exit', () => {
    const onSendAndroidAction = vi.fn();
    const onTogglePrivacyScreenOff = vi.fn();
    const onOpenUnlockCard = vi.fn();
    const onExitFullscreen = vi.fn();

    render(
      <AndroidThreeButtonNavBar
        privacyScreenOffSupported
        privacyScreenOffActive={false}
        onSendAndroidAction={onSendAndroidAction}
        onTogglePrivacyScreenOff={onTogglePrivacyScreenOff}
        onOpenUnlockCard={onOpenUnlockCard}
        onExitFullscreen={onExitFullscreen}
      />,
    );

    expect(screen.getByTestId('android-three-button-nav-bar')).toBeTruthy();
    fireEvent.click(screen.getByTestId('android-nav-back'));
    fireEvent.click(screen.getByTestId('android-nav-home'));
    fireEvent.click(screen.getByTestId('android-nav-recents'));
    expect(onSendAndroidAction).toHaveBeenCalledWith('back');
    expect(onSendAndroidAction).toHaveBeenCalledWith('home');
    expect(onSendAndroidAction).toHaveBeenCalledWith('recents');

    fireEvent.click(screen.getByTestId('android-nav-more'));
    expect(screen.getByTestId('android-three-button-more-menu')).toBeTruthy();
    fireEvent.click(screen.getByTestId('android-nav-more-wake'));
    expect(onSendAndroidAction).toHaveBeenCalledWith('wake');

    fireEvent.click(screen.getByTestId('android-nav-more'));
    fireEvent.click(screen.getByTestId('android-nav-more-privacy'));
    expect(onTogglePrivacyScreenOff).toHaveBeenCalledWith(true);

    fireEvent.click(screen.getByTestId('android-nav-more'));
    fireEvent.click(screen.getByTestId('android-nav-more-unlock'));
    expect(onOpenUnlockCard).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId('android-nav-more'));
    fireEvent.click(screen.getByTestId('android-nav-more-exit-fullscreen'));
    expect(onExitFullscreen).toHaveBeenCalledTimes(1);
  });

  it('renders docked three-button nav bar for normal/split mode without fixed positioning', () => {
    const onSendAndroidAction = vi.fn();
    render(
      <AndroidThreeButtonNavBar
        docked
        privacyScreenOffSupported
        onSendAndroidAction={onSendAndroidAction}
        onTogglePrivacyScreenOff={vi.fn()}
        onOpenUnlockCard={vi.fn()}
      />,
    );

    const bar = screen.getByTestId('android-three-button-nav-bar');
    expect(bar.getAttribute('data-docked')).toBe('true');
    expect(bar.style.position).toBe('relative');
    expect(bar.style.width).toBe('100%');
    expect(bar.style.marginBottom).toContain('60px');
    fireEvent.click(screen.getByTestId('android-nav-home'));
    expect(onSendAndroidAction).toHaveBeenCalledWith('home');
    fireEvent.click(screen.getByTestId('android-nav-more'));
    expect(screen.queryByTestId('android-nav-more-exit-fullscreen')).toBeNull();
  });
});
