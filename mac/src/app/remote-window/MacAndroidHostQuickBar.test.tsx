import { cleanup, fireEvent, render } from '@testing-library/react';
import { ANDROID_HOST_QUICK_ACTIONS } from '@zterm/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MacAndroidHostQuickBar } from './MacAndroidHostQuickBar';

afterEach(() => {
  cleanup();
});

describe('MacAndroidHostQuickBar', () => {
  it('renders all ANDROID_HOST_QUICK_ACTIONS and dispatches typed callbacks', () => {
    const onSendAndroidAction = vi.fn();
    const onTogglePrivacyScreenOff = vi.fn();
    const onOpenUnlockCard = vi.fn();

    const { getByTestId } = render(
      <MacAndroidHostQuickBar
        onSendAndroidAction={onSendAndroidAction}
        onTogglePrivacyScreenOff={onTogglePrivacyScreenOff}
        onOpenUnlockCard={onOpenUnlockCard}
      />,
    );

    expect(getByTestId('mac-android-host-quickbar')).toBeTruthy();

    ANDROID_HOST_QUICK_ACTIONS.forEach((item) => {
      const btn = getByTestId(`mac-android-action-${item.action}`);
      expect(btn.textContent).toBe(item.label);
      fireEvent.click(btn);
      expect(onSendAndroidAction).toHaveBeenLastCalledWith(item.action);
    });

    expect(onSendAndroidAction).toHaveBeenCalledTimes(ANDROID_HOST_QUICK_ACTIONS.length);
  });

  it('hides privacy toggle when privacyScreenOffSupported is false and toggles when supported', () => {
    const onTogglePrivacyScreenOff = vi.fn();
    const baseProps = {
      onSendAndroidAction: vi.fn(),
      onTogglePrivacyScreenOff,
      onOpenUnlockCard: vi.fn(),
    };

    const { queryByTestId, rerender, getByTestId } = render(
      <MacAndroidHostQuickBar {...baseProps} privacyScreenOffSupported={false} />,
    );

    expect(queryByTestId('mac-android-privacy-toggle')).toBeNull();

    rerender(
      <MacAndroidHostQuickBar
        {...baseProps}
        privacyScreenOffSupported
        privacyScreenOffActive={false}
      />,
    );

    const toggle = getByTestId('mac-android-privacy-toggle');
    expect(toggle.getAttribute('aria-pressed')).toBe('false');
    expect(toggle.textContent).toBe('熄屏防窥');
    fireEvent.click(toggle);
    expect(onTogglePrivacyScreenOff).toHaveBeenCalledTimes(1);

    rerender(
      <MacAndroidHostQuickBar
        {...baseProps}
        privacyScreenOffSupported
        privacyScreenOffActive
      />,
    );

    const activeToggle = getByTestId('mac-android-privacy-toggle');
    expect(activeToggle.getAttribute('aria-pressed')).toBe('true');
    expect(activeToggle.textContent).toBe('熄屏防窥中');
  });

  it('triggers unlock card callback and respects disabled state', () => {
    const onSendAndroidAction = vi.fn();
    const onTogglePrivacyScreenOff = vi.fn();
    const onOpenUnlockCard = vi.fn();

    const { getByTestId, rerender } = render(
      <MacAndroidHostQuickBar
        privacyScreenOffSupported
        onSendAndroidAction={onSendAndroidAction}
        onTogglePrivacyScreenOff={onTogglePrivacyScreenOff}
        onOpenUnlockCard={onOpenUnlockCard}
      />,
    );

    const unlockBtn = getByTestId('mac-android-unlock-btn');
    expect(unlockBtn.textContent).toBe('解锁');
    fireEvent.click(unlockBtn);
    expect(onOpenUnlockCard).toHaveBeenCalledTimes(1);

    rerender(
      <MacAndroidHostQuickBar
        disabled
        privacyScreenOffSupported
        onSendAndroidAction={onSendAndroidAction}
        onTogglePrivacyScreenOff={onTogglePrivacyScreenOff}
        onOpenUnlockCard={onOpenUnlockCard}
      />,
    );

    fireEvent.click(getByTestId('mac-android-action-back'));
    fireEvent.click(getByTestId('mac-android-privacy-toggle'));
    fireEvent.click(getByTestId('mac-android-unlock-btn'));
    expect(onSendAndroidAction).not.toHaveBeenCalled();
    expect(onTogglePrivacyScreenOff).not.toHaveBeenCalled();
    expect(onOpenUnlockCard).toHaveBeenCalledTimes(1);
  });
});
