import { PANEL_SCREENSHOT_TRANSITIONS } from './mac-panel-screenshot-chips.tables.generated';
// @policy-table
import { evalV3ChipCold } from '@zterm/shared/chips/v3-chip-wasm';

export type PanelScreenshotPhase = typeof PANEL_SCREENSHOT_TRANSITIONS[number]['from' | 'to'];
export type PanelScreenshotAction = typeof PANEL_SCREENSHOT_TRANSITIONS[number]['op'];

export interface PanelScreenshotTransitionOutput {
  matched: boolean;
  state: PanelScreenshotPhase | null;
}

export function runPanelScreenshotTransitionChip(
  state: PanelScreenshotPhase,
  action: PanelScreenshotAction,
): PanelScreenshotPhase | null {
  const out = evalV3ChipCold<Record<string, unknown>, { nextPhase: PanelScreenshotPhase | null }>(
    'mac_workspace_eval',
    { op: 'step-panel-screenshot', phase: state, shotOp: action },
  );
  return out.nextPhase;
}

export { PANEL_SCREENSHOT_TRANSITIONS };
