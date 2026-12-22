// @policy-table
import { evalNetworkWasm } from '@zterm/shared';

// @table:transitions object=PanelScreenshot module=mac.panel_screenshot initial=idle
export const PANEL_SCREENSHOT_TRANSITIONS = Object.freeze([
  { from: 'idle', op: 'edit', to: 'edit' },
  { from: 'idle', op: 'apps', to: 'apps' },
  { from: 'edit', op: 'apps', to: 'apps' },
  { from: 'apps', op: 'select', to: 'edit' },
  { from: 'apps', op: 'back', to: 'edit' },
  { from: 'edit', op: 'confirm', to: 'capture' },
  { from: 'capture', op: 'failed', to: 'edit' },
  { from: 'capture', op: 'copied', to: 'idle' },
  { from: 'apps', op: 'cancel', to: 'idle' },
  { from: 'edit', op: 'cancel', to: 'idle' },
] as const);

export type PanelScreenshotPhase = typeof PANEL_SCREENSHOT_TRANSITIONS[number]['from' | 'to'];
export type PanelScreenshotAction = typeof PANEL_SCREENSHOT_TRANSITIONS[number]['op'];

const SCREENSHOT_FSM_ROWS = PANEL_SCREENSHOT_TRANSITIONS.map(({ op, ...edge }) => ({ ...edge, on: op }));

export interface PanelScreenshotTransitionOutput {
  matched: boolean;
  state: PanelScreenshotPhase | null;
}

export function runPanelScreenshotTransitionChip(
  state: PanelScreenshotPhase,
  action: PanelScreenshotAction,
): PanelScreenshotPhase | null {
  const out = evalNetworkWasm<
    { table: typeof SCREENSHOT_FSM_ROWS; input: { state: PanelScreenshotPhase; action: PanelScreenshotAction } },
    PanelScreenshotTransitionOutput
  >('mac_panel_screenshot_transition', { table: SCREENSHOT_FSM_ROWS, input: { state, action } });
  return out.matched ? out.state : null;
}
