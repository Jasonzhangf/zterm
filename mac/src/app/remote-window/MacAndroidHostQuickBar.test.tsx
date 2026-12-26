import { cleanup, fireEvent, render } from '@testing-library/react';
import { ANDROID_HOST_QUICK_ACTIONS } from '@zterm/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  MacAndroidHostQuickBar,
  MacAndroidHostStageOverlay,
  applyMacAndroidUnlockMessage,
  parseMacAndroidPatternPath,
  type MacAndroidUnlockStatus,
} from './MacAndroidHostQuickBar';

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
    expect(toggle.textContent).toBe('熄屏/调暗');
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

    rerender(
      <MacAndroidHostQuickBar
        {...baseProps}
        privacyScreenOffSupported
        privacyScreenOffActive
        privacyMode="dim"
      />,
    );

    expect(getByTestId('mac-android-privacy-toggle').textContent).toBe('调暗防窥中');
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

describe('MacAndroidHostStageOverlay unlock card', () => {
  it('supports PIN submission with opt-in remember (default false) and clearSaved action', () => {
    const sendRawJson = vi.fn(() => true);
    const { getByTestId } = render(
      <MacAndroidHostStageOverlay
        disabled={false}
        privacyScreenOffSupported={false}
        privacyScreenOffActive={false}
        transport={{ sendRawJson }}
        unlockOpen
        unlockStatus={{ lockState: 'locked-afu', hasSavedCredential: true }}
        onUnlockOpenChange={vi.fn()}
        onSendAndroidAction={vi.fn()}
        onTogglePrivacyScreenOff={vi.fn()}
      />,
    );

    expect(getByTestId('mac-android-lock-state-badge').textContent).toBe('已锁定 (AFU)');
    const rememberCheckbox = getByTestId('mac-android-unlock-remember') as HTMLInputElement;
    expect(rememberCheckbox.checked).toBe(false);

    fireEvent.change(getByTestId('mac-android-unlock-secret'), { target: { value: '2468' } });
    fireEvent.click(rememberCheckbox);
    fireEvent.click(getByTestId('mac-android-unlock-submit'));

    expect(sendRawJson).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'remote-window-unlock-request',
        payload: expect.objectContaining({
          unlockMethod: 'pin',
          password: '2468',
          remember: true,
        }),
      }),
    );

    fireEvent.click(getByTestId('mac-android-unlock-clear-saved'));
    expect(sendRawJson).toHaveBeenLastCalledWith(
      expect.objectContaining({
        type: 'remote-window-unlock-request',
        payload: expect.objectContaining({
          clearSaved: true,
        }),
      }),
    );
  });

  it('supports interactive 3x3 pattern entry, reset, and swipe unlock', () => {
    const sendRawJson = vi.fn(() => true);
    const { getByTestId } = render(
      <MacAndroidHostStageOverlay
        disabled={false}
        privacyScreenOffSupported={false}
        privacyScreenOffActive={false}
        transport={{ sendRawJson }}
        unlockOpen
        unlockStatus={{ lockState: 'screen-off' }}
        onUnlockOpenChange={vi.fn()}
        onSendAndroidAction={vi.fn()}
        onTogglePrivacyScreenOff={vi.fn()}
      />,
    );

    expect(getByTestId('mac-android-lock-state-badge').textContent).toBe('屏幕已熄灭');
    fireEvent.change(getByTestId('mac-android-unlock-method'), { target: { value: 'pattern' } });
    fireEvent.click(getByTestId('mac-android-pattern-dot-0'));
    fireEvent.click(getByTestId('mac-android-pattern-dot-1'));
    fireEvent.click(getByTestId('mac-android-pattern-dot-4'));
    expect(getByTestId('mac-android-pattern-summary').textContent).toContain('0-1-4');

    fireEvent.click(getByTestId('mac-android-pattern-clear'));
    expect(getByTestId('mac-android-pattern-summary').textContent).toContain('3×3');

    fireEvent.click(getByTestId('mac-android-pattern-dot-0'));
    fireEvent.click(getByTestId('mac-android-pattern-dot-1'));
    fireEvent.click(getByTestId('mac-android-pattern-dot-2'));
    fireEvent.click(getByTestId('mac-android-pattern-dot-5'));
    fireEvent.click(getByTestId('mac-android-pattern-dot-8'));
    fireEvent.click(getByTestId('mac-android-unlock-submit'));

    expect(sendRawJson).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'remote-window-unlock-request',
        payload: expect.objectContaining({
          unlockMethod: 'pattern',
          patternPath: [0, 1, 2, 5, 8],
          remember: false,
        }),
      }),
    );

    fireEvent.change(getByTestId('mac-android-unlock-method'), { target: { value: 'swipe' } });
    fireEvent.click(getByTestId('mac-android-unlock-submit'));
    expect(sendRawJson).toHaveBeenLastCalledWith(
      expect.objectContaining({
        type: 'remote-window-unlock-request',
        payload: expect.objectContaining({
          unlockMethod: 'swipe',
        }),
      }),
    );

    expect(parseMacAndroidPatternPath('0-1-2-5-8-1-9')).toEqual([0, 1, 2, 5, 8]);
    expect(parseMacAndroidPatternPath('1-2-9')).toEqual([1, 2]);
  });

  it('shows circuit-breaker lockout banner and disables submit when circuitBroken is true', () => {
    const sendRawJson = vi.fn(() => true);
    const { getByTestId } = render(
      <MacAndroidHostStageOverlay
        disabled={false}
        privacyScreenOffSupported={false}
        privacyScreenOffActive={false}
        transport={{ sendRawJson }}
        unlockOpen
        unlockStatus={{
          lockState: 'locked-bfu',
          consecutiveFailures: 3,
          maxAttemptsBeforeCircuitBreak: 3,
          circuitBroken: true,
        }}
        onUnlockOpenChange={vi.fn()}
        onSendAndroidAction={vi.fn()}
        onTogglePrivacyScreenOff={vi.fn()}
      />,
    );

    expect(getByTestId('mac-android-lock-state-badge').textContent).toBe('加密锁定 (BFU)');
    expect(getByTestId('mac-android-unlock-circuit-breaker').textContent).toContain('3/3');
    const submitBtn = getByTestId('mac-android-unlock-submit') as HTMLButtonElement;
    expect(submitBtn.disabled).toBe(true);
    fireEvent.click(submitBtn);
    expect(sendRawJson).not.toHaveBeenCalled();
  });

  it('reconciles unlock status and response messages into overlay state', () => {
    let state: MacAndroidUnlockStatus | null = null;
    const apply = (updater: (prev: MacAndroidUnlockStatus | null) => MacAndroidUnlockStatus | null) => {
      state = updater(state);
    };

    applyMacAndroidUnlockMessage(
      {
        type: 'remote-window-unlock-status-response',
        payload: {
          lockState: 'locked-afu',
          consecutiveFailures: 2,
          maxAttemptsBeforeCircuitBreak: 3,
          circuitBroken: false,
          hasSavedCredential: true,
          unlockMethodsSupported: ['pin', 'pattern'],
        },
      },
      apply,
    );
    expect(state).toMatchObject({
      lockState: 'locked-afu',
      consecutiveFailures: 2,
      maxAttemptsBeforeCircuitBreak: 3,
      circuitBroken: false,
      hasSavedCredential: true,
      unlockMethodsSupported: ['pin', 'pattern'],
    });

    applyMacAndroidUnlockMessage(
      {
        type: 'remote-window-unlock-response',
        payload: { ok: true, unlocked: true, message: 'unlocked' },
      },
      apply,
    );
    expect(state).toMatchObject({
      lockState: 'unlocked',
      consecutiveFailures: 0,
      circuitBroken: false,
      feedback: 'unlocked',
    });
  });
});
