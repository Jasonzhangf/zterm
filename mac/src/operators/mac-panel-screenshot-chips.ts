import { PANEL_SCREENSHOT_TRANSITIONS } from './mac-panel-screenshot-chips.tables.generated';
// @policy-table
import { evalNetworkWasm } from '@zterm/shared';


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

export { PANEL_SCREENSHOT_TRANSITIONS };
