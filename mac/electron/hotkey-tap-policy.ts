// @policy-table
import { decideWorkspaceOrdered } from '@zterm/shared/workspace/workspace-policy-wasm-node';

export type MacHotkeyTapTargetAction =
  | 'focused-window'
  | 'recent-blurred-captured-window'
  | 'drop';

export interface MacHotkeyTapTargetRule {
  readonly focusedWindowCaptured?: boolean;
  readonly hasRecentCapturedBlur?: boolean;
  readonly lastCapturedWindowAlive?: boolean;
  readonly action: MacHotkeyTapTargetAction;
}

export interface MacHotkeyTapTargetInput {
  readonly focusedWindowCaptured: boolean;
  readonly hasRecentCapturedBlur: boolean;
  readonly lastCapturedWindowAlive: boolean;
}

export const MAC_HOTKEY_BLUR_GRACE_MS = 500;

// @table:decisions module=mac_hotkey_tap_policy object=MacHotkeyTapTargetPolicy
export const MAC_HOTKEY_TAP_TARGET_RULES: readonly MacHotkeyTapTargetRule[] = Object.freeze([
  { focusedWindowCaptured: true, action: 'focused-window' },
  {
    focusedWindowCaptured: false,
    hasRecentCapturedBlur: true,
    lastCapturedWindowAlive: true,
    action: 'recent-blurred-captured-window',
  },
  { action: 'drop' },
]);

export function resolveSwallowedHotkeyTargetAction(
  input: MacHotkeyTapTargetInput,
  rules: readonly MacHotkeyTapTargetRule[] = MAC_HOTKEY_TAP_TARGET_RULES,
): MacHotkeyTapTargetAction {
  return decideWorkspaceOrdered(rules, {
    focusedWindowCaptured: input.focusedWindowCaptured,
    hasRecentCapturedBlur: input.hasRecentCapturedBlur,
    lastCapturedWindowAlive: input.lastCapturedWindowAlive,
  }).action;
}
