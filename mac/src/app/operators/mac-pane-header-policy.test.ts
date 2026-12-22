import { describe, expect, it } from 'vitest';
import {
  MAC_PANE_HEADER_ACTION_RULES,
  MAC_PANE_SWITCHER_POLICY_RULES,
  resolveMacPaneHeaderActionSpec,
  resolveMacPaneSwitcherPolicy,
} from './mac-pane-header-policy';

describe('mac pane header & switcher policies', () => {
  it('defines tooltips and labels for every top-bar pane action', () => {
    expect(MAC_PANE_HEADER_ACTION_RULES.map((r) => r.actionId)).toEqual([
      'strategy',
      'detach',
      'split-right',
      'split-down',
      'zoom',
      'fullscreen',
      'float',
      'close',
    ]);
    for (const row of MAC_PANE_HEADER_ACTION_RULES) {
      expect(row.tooltip.length).toBeGreaterThan(0);
      expect(row.label.length).toBeGreaterThan(0);
    }
    expect(resolveMacPaneHeaderActionSpec('strategy').streamOnly).toBe(true);
    expect(resolveMacPaneHeaderActionSpec('detach').streamOnly).toBe(true);
    expect(resolveMacPaneHeaderActionSpec('split-right').streamOnly).toBe(false);
  });

  it('forbids composite group switching inside split/small or slot-crop panes', () => {
    expect(MAC_PANE_SWITCHER_POLICY_RULES).toHaveLength(4);
    expect(resolveMacPaneSwitcherPolicy({ isSplitPane: false, hasSlotCrop: false, hasBoundHost: true }))
      .toEqual({ allowCompositeGroupSwitch: true, defaultStep: 'current-host' });
    expect(resolveMacPaneSwitcherPolicy({ isSplitPane: true, hasSlotCrop: false, hasBoundHost: true }))
      .toEqual({ allowCompositeGroupSwitch: false, defaultStep: 'current-host' });
    expect(resolveMacPaneSwitcherPolicy({ isSplitPane: false, hasSlotCrop: true, hasBoundHost: true }))
      .toEqual({ allowCompositeGroupSwitch: false, defaultStep: 'current-host' });
    expect(resolveMacPaneSwitcherPolicy({ isSplitPane: true, hasSlotCrop: true, hasBoundHost: false }))
      .toEqual({ allowCompositeGroupSwitch: false, defaultStep: 'choose-host' });
  });
});
