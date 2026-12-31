// @policy-table
import { decideWorkspaceOrdered } from '@zterm/shared/workspace/workspace-policy-wasm-node';

export type MacHotkeyTapTargetAction =
  | 'focused-window'
  | 'drop';

export interface MacHotkeyTapTargetRule {
  readonly appActive?: boolean;
  readonly focusedWindowCaptured?: boolean;
  readonly focusedWindowVisible?: boolean;
  readonly action: MacHotkeyTapTargetAction;
}

export interface MacHotkeyTapTargetInput {
  readonly appActive: boolean;
  readonly focusedWindowCaptured: boolean;
  readonly focusedWindowVisible: boolean;
}

// @table:decisions id=mac_hotkey_tap_policy.mac_hotkey_tap_target_rules module=mac_hotkey_tap_policy object=RemoteWindowStream
export const MAC_HOTKEY_TAP_TARGET_RULES: readonly MacHotkeyTapTargetRule[] = Object.freeze([
  {
    appActive: true,
    focusedWindowCaptured: true,
    focusedWindowVisible: true,
    action: 'focused-window',
  },
  { action: 'drop' },
]);

export function resolveSwallowedHotkeyTargetAction(
  input: MacHotkeyTapTargetInput,
  rules: readonly MacHotkeyTapTargetRule[] = MAC_HOTKEY_TAP_TARGET_RULES,
): MacHotkeyTapTargetAction {
  return decideWorkspaceOrdered(rules, {
    appActive: input.appActive,
    focusedWindowCaptured: input.focusedWindowCaptured,
    focusedWindowVisible: input.focusedWindowVisible,
  }).action;
}
