import { describe, expect, it } from 'vitest';
import {
  MAC_HOTKEY_TAP_TARGET_RULES,
  resolveSwallowedHotkeyTargetAction,
  type MacHotkeyTapTargetRule,
} from '../../electron/hotkey-tap-policy.js';

describe('hotkey-tap-policy', () => {
  it('routes swallowed hotkeys to the focused captured window, then recent blurred captured window, else drops', () => {
    expect(
      resolveSwallowedHotkeyTargetAction({
        focusedWindowCaptured: true,
        hasRecentCapturedBlur: false,
        lastCapturedWindowAlive: false,
      }),
    ).toBe('focused-window');

    expect(
      resolveSwallowedHotkeyTargetAction({
        focusedWindowCaptured: false,
        hasRecentCapturedBlur: true,
        lastCapturedWindowAlive: true,
      }),
    ).toBe('recent-blurred-captured-window');

    expect(
      resolveSwallowedHotkeyTargetAction({
        focusedWindowCaptured: false,
        hasRecentCapturedBlur: true,
        lastCapturedWindowAlive: false,
      }),
    ).toBe('drop');

    expect(
      resolveSwallowedHotkeyTargetAction({
        focusedWindowCaptured: false,
        hasRecentCapturedBlur: false,
        lastCapturedWindowAlive: true,
      }),
    ).toBe('drop');
  });

  it('changes target routing immediately when the policy table changes', () => {
    const strictDropRules: readonly MacHotkeyTapTargetRule[] = Object.freeze(
      MAC_HOTKEY_TAP_TARGET_RULES.map((rule) =>
        rule.action === 'recent-blurred-captured-window'
          ? { ...rule, action: 'drop' as const }
          : rule,
      ),
    );
    expect(
      resolveSwallowedHotkeyTargetAction(
        {
          focusedWindowCaptured: false,
          hasRecentCapturedBlur: true,
          lastCapturedWindowAlive: true,
        },
        strictDropRules,
      ),
    ).toBe('drop');
  });
});
