import { describe, expect, it } from 'vitest';
import {
  MAC_HOTKEY_TAP_TARGET_RULES,
  resolveSwallowedHotkeyTargetAction,
  type MacHotkeyTapTargetRule,
} from '../../electron/hotkey-tap-policy.js';

describe('hotkey-tap-policy', () => {
  it('routes swallowed hotkeys strictly to an active, visible, focused captured window and drops otherwise', () => {
    expect(
      resolveSwallowedHotkeyTargetAction({
        appActive: true,
        focusedWindowCaptured: true,
        focusedWindowVisible: true,
      }),
    ).toBe('focused-window');

    expect(
      resolveSwallowedHotkeyTargetAction({
        appActive: false,
        focusedWindowCaptured: true,
        focusedWindowVisible: true,
      }),
    ).toBe('drop');

    expect(
      resolveSwallowedHotkeyTargetAction({
        appActive: true,
        focusedWindowCaptured: false,
        focusedWindowVisible: true,
      }),
    ).toBe('drop');

    expect(
      resolveSwallowedHotkeyTargetAction({
        appActive: true,
        focusedWindowCaptured: true,
        focusedWindowVisible: false,
      }),
    ).toBe('drop');
  });

  it('changes target routing immediately when the policy table changes', () => {
    const strictDropRules: readonly MacHotkeyTapTargetRule[] = Object.freeze(
      MAC_HOTKEY_TAP_TARGET_RULES.map((rule) =>
        rule.action === 'focused-window'
          ? { ...rule, action: 'drop' as const }
          : rule,
      ),
    );
    expect(
      resolveSwallowedHotkeyTargetAction(
        {
          appActive: true,
          focusedWindowCaptured: true,
          focusedWindowVisible: true,
        },
        strictDropRules,
      ),
    ).toBe('drop');
  });
});
