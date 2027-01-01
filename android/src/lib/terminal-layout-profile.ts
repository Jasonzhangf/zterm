// @policy-table
export {
  TERMINAL_SESSION_GROUP_LAYOUT_OPTIONS,
  TERMINAL_SESSION_GROUP_WIDE_ASPECT_RATIO,
  normalizeTerminalSessionGroupLayoutMode,
  resolveTerminalLayoutProfile,
  resolveTerminalSessionGroupLayoutAxis,
  type TerminalLayoutProfile,
  type TerminalSessionGroupLayoutAxis,
  type TerminalSessionGroupLayoutMode,
} from '@zterm/shared';

import type { TerminalSessionGroupLayoutMode } from '@zterm/shared';
import { evalV3ChipCold } from '@zterm/shared/chips/v3-chip-wasm';

interface TerminalLayoutProfileResolveRes {
  readonly modeLabel: string;
}

export function getTerminalSessionGroupLayoutLabel(mode: TerminalSessionGroupLayoutMode): string {
  return evalV3ChipCold<Record<string, unknown>, TerminalLayoutProfileResolveRes>(
    'terminal_layout_profile_resolve',
    { viewportWidth: 1, viewportHeight: 1, rawMode: mode },
  ).modeLabel;
}
