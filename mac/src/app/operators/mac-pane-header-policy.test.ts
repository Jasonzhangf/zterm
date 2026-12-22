import { describe, expect, it } from 'vitest';
import {
  MAC_PANE_HEADER_ACTION_RULES,
  MAC_PANE_SWITCHER_POLICY_RULES,
  MAC_PANE_SWITCHER_TIER_RULES,
  MAC_TOP_RIGHT_STREAM_CONFIG_RULES,
  resolveMacPaneHeaderActionSpec,
  resolveMacPaneSwitcherPolicy,
  resolveMacPaneSwitcherTierSpec,
  resolveMacTopRightStreamConfigSpec,
} from './mac-pane-header-policy';

describe('mac pane header & switcher policies', () => {
  it('defines tooltips and labels for every top-bar pane action without duplicate strategy action', () => {
    expect(MAC_PANE_HEADER_ACTION_RULES.map((r) => r.actionId)).toEqual([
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
    expect(resolveMacPaneHeaderActionSpec('detach').streamOnly).toBe(true);
    expect(resolveMacPaneHeaderActionSpec('split-right').streamOnly).toBe(false);
  });

  it('forbids composite group switching inside split/small or slot-crop panes', () => {
    expect(MAC_PANE_SWITCHER_POLICY_RULES).toHaveLength(4);
    expect(resolveMacPaneSwitcherPolicy({ isSplitPane: false, hasSlotCrop: false, hasBoundHost: true }))
      .toEqual({ allowCompositeGroupSwitch: true, defaultStep: 'current-stream' });
    expect(resolveMacPaneSwitcherPolicy({ isSplitPane: true, hasSlotCrop: false, hasBoundHost: true }))
      .toEqual({ allowCompositeGroupSwitch: false, defaultStep: 'current-stream' });
    expect(resolveMacPaneSwitcherPolicy({ isSplitPane: false, hasSlotCrop: true, hasBoundHost: true }))
      .toEqual({ allowCompositeGroupSwitch: false, defaultStep: 'current-stream' });
    expect(resolveMacPaneSwitcherPolicy({ isSplitPane: true, hasSlotCrop: true, hasBoundHost: false }))
      .toEqual({ allowCompositeGroupSwitch: false, defaultStep: 'choose-host' });
  });

  it('defines 3-tier Top-Left switcher visibility rules cleanly', () => {
    expect(MAC_PANE_SWITCHER_TIER_RULES.map((r) => r.tier)).toEqual([
      'current-stream',
      'host-sources',
      'choose-host',
      'host-actions',
    ]);
    expect(resolveMacPaneSwitcherTierSpec('current-stream')).toMatchObject({
      showDetachFromGroupButton: true,
      showCurrentHostApps: true,
      showActiveGroups: false,
      showDisplays: false,
      showVirtualDisplays: false,
      nextTier: 'host-sources',
    });
    expect(resolveMacPaneSwitcherTierSpec('host-sources')).toMatchObject({
      showCurrentHostApps: false,
      showActiveGroups: true,
      showDisplays: true,
      showVirtualDisplays: true,
      backTier: 'current-stream',
      nextTier: 'choose-host',
    });
  });

  it('separates combined-group vs single-stream Top-Right config rules cleanly', () => {
    expect(MAC_TOP_RIGHT_STREAM_CONFIG_RULES.map((r) => r.scope)).toEqual([
      'combined-group',
      'single-stream',
    ]);
    expect(resolveMacTopRightStreamConfigSpec('combined-group')).toMatchObject({
      showEditCurrentGroup: true,
      showBandwidthAxes: true,
      showDynamicWeakNetScale: true,
      showFontTierSelector: true,
      showEncoderControls: true,
    });
    expect(resolveMacTopRightStreamConfigSpec('single-stream')).toMatchObject({
      showEditCurrentGroup: false,
      showBandwidthAxes: false,
      showDynamicWeakNetScale: false,
      showFontTierSelector: false,
      showEncoderControls: true,
      encoderScopeNotice: '仅影响当前这一路',
    });
  });
});
