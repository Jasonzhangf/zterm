// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RemoteWindowHostUnlockCard, type RemoteWindowHostUnlockState } from './RemoteWindowHostUnlockCard';

function makePrompt(overrides: Partial<RemoteWindowHostUnlockState> = {}): RemoteWindowHostUnlockState {
  return {
    supported: true,
    hasSavedCredential: false,
    autoUnlockEnabled: false,
    username: '',
    message: '',
    pending: false,
    feedback: null,
    ...overrides,
  };
}

describe('RemoteWindowHostUnlockCard', () => {
  afterEach(() => {
    cleanup();
  });

  it('preserves Windows password unlock flow and default remember behavior', () => {
    const onSubmit = vi.fn();
    render(
      <RemoteWindowHostUnlockCard
        prompt={makePrompt({ username: 'win-user' })}
        onSubmit={onSubmit}
      />,
    );

    const remember = screen.getByTestId('remote-window-unlock-remember') as HTMLInputElement;
    expect(remember.checked).toBe(true);
    expect(screen.getByTestId('remote-window-unlock-submit').textContent).toBe('解锁 Windows');

    fireEvent.change(screen.getByTestId('remote-window-unlock-password'), { target: { value: 'p@ss' } });
    fireEvent.click(screen.getByTestId('remote-window-unlock-submit'));

    expect(onSubmit).toHaveBeenCalledWith({
      password: 'p@ss',
      remember: true,
      autoUnlock: true,
    });
  });

  it('supports Android PIN unlock with lockState badge and default-off remember', () => {
    const onSubmit = vi.fn();
    render(
      <RemoteWindowHostUnlockCard
        prompt={makePrompt({
          lockState: 'locked-afu',
          unlockMethodsSupported: ['pin', 'password', 'pattern', 'swipe'],
          consecutiveFailures: 1,
          maxAttemptsBeforeCircuitBreak: 3,
          circuitBroken: false,
        })}
        onSubmit={onSubmit}
      />,
    );

    expect(screen.getByTestId('remote-window-unlock-lock-state').textContent).toContain('AFU');
    const remember = screen.getByTestId('remote-window-unlock-remember') as HTMLInputElement;
    expect(remember.checked).toBe(false);

    fireEvent.change(screen.getByTestId('remote-window-unlock-password'), { target: { value: '1234' } });
    fireEvent.click(screen.getByTestId('remote-window-unlock-submit'));

    expect(onSubmit).toHaveBeenCalledWith({
      unlockMethod: 'pin',
      password: '1234',
      remember: false,
      autoUnlock: false,
    });
  });

  it('supports Android 3x3 pattern entry and submits ordered patternPath', () => {
    const onSubmit = vi.fn();
    render(
      <RemoteWindowHostUnlockCard
        prompt={makePrompt({
          lockState: 'locked-bfu',
          unlockMethodsSupported: ['pin', 'pattern', 'swipe'],
        })}
        onSubmit={onSubmit}
      />,
    );

    expect(screen.getByTestId('remote-window-unlock-lock-state').textContent).toContain('BFU');
    fireEvent.click(screen.getByTestId('remote-window-unlock-method-pattern'));

    fireEvent.click(screen.getByTestId('remote-window-unlock-pattern-node-0'));
    fireEvent.click(screen.getByTestId('remote-window-unlock-pattern-node-1'));
    fireEvent.click(screen.getByTestId('remote-window-unlock-pattern-node-2'));
    expect((screen.getByTestId('remote-window-unlock-submit') as HTMLButtonElement).disabled).toBe(true);

    fireEvent.click(screen.getByTestId('remote-window-unlock-pattern-node-5'));
    expect((screen.getByTestId('remote-window-unlock-submit') as HTMLButtonElement).disabled).toBe(false);

    fireEvent.click(screen.getByTestId('remote-window-unlock-submit'));
    expect(onSubmit).toHaveBeenCalledWith({
      unlockMethod: 'pattern',
      patternPath: [0, 1, 2, 5],
      remember: false,
      autoUnlock: false,
    });
  });

  it('shows circuit-breaker lockout banner and disables submit when circuitBroken is true', () => {
    const onSubmit = vi.fn();
    render(
      <RemoteWindowHostUnlockCard
        prompt={makePrompt({
          lockState: 'locked-afu',
          unlockMethodsSupported: ['pin', 'swipe'],
          hasSavedCredential: true,
          consecutiveFailures: 3,
          maxAttemptsBeforeCircuitBreak: 3,
          circuitBroken: true,
        })}
        onSubmit={onSubmit}
      />,
    );

    const banner = screen.getByTestId('remote-window-unlock-circuit-banner');
    expect(banner.textContent).toContain('3/3');
    const submit = screen.getByTestId('remote-window-unlock-submit') as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
    fireEvent.click(submit);
    expect(onSubmit).not.toHaveBeenCalled();
  });
});
