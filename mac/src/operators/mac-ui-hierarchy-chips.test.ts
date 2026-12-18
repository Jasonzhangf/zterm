import { describe, expect, it } from 'vitest';
import {
  DEFAULT_MAC_PANE_MICRO_HEADER_POLICY,
  DEFAULT_MAC_STAGE_FOUR_CORNER_POLICY,
  MAC_DUAL_COLUMN_SWITCHER_ROUTE_CHIPS,
  MAC_DUAL_SWITCHER_ROUTE_TABLE,
  MAC_PANE_MICRO_HEADER_PROJECTION_CHIPS,
  MAC_PANE_MICRO_HEADER_TABLE,
  MAC_STAGE_FOUR_CORNER_CAPSULE_CHIPS,
  MAC_STAGE_FOUR_CORNER_SPEC_TABLE,
  MAC_STAGE_INPUT_CORNER_TAB_CHIPS,
  MAC_STAGE_INPUT_CORNER_TAB_TABLE,
  type MacDualSwitcherRouteRow,
  type MacPaneMicroHeaderColdPolicy,
  type MacStageFourCornerColdPolicy,
  type MacStageInputTabRow,
} from './mac-ui-hierarchy-chips';

describe('mac-ui-hierarchy-chips 4-slot compile-time chips & Cold-Table substitution', () => {
  it('projects 24px pane micro-header and collapses single-tab inner strip, supporting Cold-Table swap', () => {
    expect(MAC_PANE_MICRO_HEADER_PROJECTION_CHIPS.inspect().execution).toHaveLength(2);
    const liveStream = MAC_PANE_MICRO_HEADER_PROJECTION_CHIPS.run(
      DEFAULT_MAC_PANE_MICRO_HEADER_POLICY,
      {
        kind: 'remote-stream',
        isPaused: false,
        connectionStatus: 'connected',
        tabCount: 1,
        paneIndex: 1,
        hostName: 'Mac Studio',
        sessionOrTargetLabel: '外接显示器 1',
      },
    );
    expect(liveStream).toEqual({
      statusTone: 'live',
      modeBadge: '串流',
      serverLabel: 'Mac Studio',
      targetLabel: '外接显示器 1',
      extraTabCount: 0,
      collapseInnerTabStrip: true,
      canOpenDualSwitcher: true,
    });

    const swappedColdPolicy: MacPaneMicroHeaderColdPolicy = Object.freeze({
      maxSegmentChars: 8,
      rules: Object.freeze(
        MAC_PANE_MICRO_HEADER_TABLE.map((row) =>
          row.kind === 'remote-stream' && row.hasMultipleTabs === false
            ? { ...row, collapseInnerTabStrip: false }
            : row,
        ),
      ),
    });
    const swapped = MAC_PANE_MICRO_HEADER_PROJECTION_CHIPS.run(swappedColdPolicy, {
      kind: 'remote-stream',
      isPaused: false,
      connectionStatus: 'connected',
      tabCount: 1,
      paneIndex: 1,
      hostName: 'Mac Studio Ultra',
      sessionOrTargetLabel: 'Built-in Retina Display',
    });
    expect(swapped.collapseInnerTabStrip).toBe(false);
    expect(swapped.serverLabel).toBe('Mac Stu…');
    expect(swapped.targetLabel).toBe('Built-i…');
  });

  it('routes Dual-Column Server x Display/App selections across same-server hot-switch, cross-server rebind, split-right, and Cold-Table swap', () => {
    expect(
      MAC_DUAL_COLUMN_SWITCHER_ROUTE_CHIPS.run(MAC_DUAL_SWITCHER_ROUTE_TABLE, {
        placement: 'inplace',
        itemKind: 'display',
        sameServerAsActivePane: true,
        activePaneIsRemoteStream: true,
        hasLiveTargetMenuController: true,
        mergeAppIntoGroup: false,
      }),
    ).toBe('hot-switch-live-display');

    expect(
      MAC_DUAL_COLUMN_SWITCHER_ROUTE_CHIPS.run(MAC_DUAL_SWITCHER_ROUTE_TABLE, {
        placement: 'inplace',
        itemKind: 'app-window',
        sameServerAsActivePane: true,
        activePaneIsRemoteStream: true,
        hasLiveTargetMenuController: true,
        mergeAppIntoGroup: false,
      }),
    ).toBe('hot-switch-live-app-standalone');

    expect(
      MAC_DUAL_COLUMN_SWITCHER_ROUTE_CHIPS.run(MAC_DUAL_SWITCHER_ROUTE_TABLE, {
        placement: 'inplace',
        itemKind: 'server-stream',
        sameServerAsActivePane: false,
        activePaneIsRemoteStream: true,
        hasLiveTargetMenuController: false,
        mergeAppIntoGroup: false,
      }),
    ).toBe('rebind-pane-remote-stream');

    expect(
      MAC_DUAL_COLUMN_SWITCHER_ROUTE_CHIPS.run(MAC_DUAL_SWITCHER_ROUTE_TABLE, {
        placement: 'split-right',
        itemKind: 'server-stream',
        sameServerAsActivePane: false,
        activePaneIsRemoteStream: true,
        hasLiveTargetMenuController: false,
        mergeAppIntoGroup: false,
      }),
    ).toBe('split-right-remote-stream');

    const forceSplitTable: readonly MacDualSwitcherRouteRow[] = Object.freeze(
      MAC_DUAL_SWITCHER_ROUTE_TABLE.map((row) =>
        row.placement === 'inplace' && row.itemKind === 'server-stream'
          ? { ...row, action: 'split-right-remote-stream' }
          : row,
      ),
    );
    expect(
      MAC_DUAL_COLUMN_SWITCHER_ROUTE_CHIPS.run(forceSplitTable, {
        placement: 'inplace',
        itemKind: 'server-stream',
        sameServerAsActivePane: false,
        activePaneIsRemoteStream: false,
        hasLiveTargetMenuController: false,
        mergeAppIntoGroup: false,
      }),
    ).toBe('split-right-remote-stream');
  });

  it('computes strictly inward 4-corner micro-capsule popover bounds and supports Cold-Table swap', () => {
    const blPlan = MAC_STAGE_FOUR_CORNER_CAPSULE_CHIPS.run(DEFAULT_MAC_STAGE_FOUR_CORNER_POLICY, {
      currentOpenCorner: null,
      clickedCorner: 'link',
      containerWidth: 300,
      containerHeight: 280,
    });
    expect(blPlan.nextOpenCorner).toBe('link');
    expect(blPlan.dismissOuterPanels).toBe(true);
    expect(blPlan.popoverStyle).toMatchObject({
      position: 'absolute',
      bottom: 32,
      left: 0,
      width: 284,
      maxHeight: 232,
    });

    const trToggleOff = MAC_STAGE_FOUR_CORNER_CAPSULE_CHIPS.run(DEFAULT_MAC_STAGE_FOUR_CORNER_POLICY, {
      currentOpenCorner: 'view',
      clickedCorner: 'view',
      containerWidth: 960,
      containerHeight: 640,
    });
    expect(trToggleOff.nextOpenCorner).toBeNull();
    expect(trToggleOff.popoverStyle).toBeNull();

    const swappedCornerPolicy: MacStageFourCornerColdPolicy = Object.freeze({
      ...DEFAULT_MAC_STAGE_FOUR_CORNER_POLICY,
      capsuleHeightPx: 30,
      menuGapPx: 10,
      specs: Object.freeze(
        MAC_STAGE_FOUR_CORNER_SPEC_TABLE.map((s) =>
          s.cornerId === 'input' ? { ...s, preferredWidthPx: 400 } : s,
        ),
      ),
    });
    const brSwapped = MAC_STAGE_FOUR_CORNER_CAPSULE_CHIPS.run(swappedCornerPolicy, {
      currentOpenCorner: 'link',
      clickedCorner: 'input',
      containerWidth: 800,
      containerHeight: 600,
    });
    expect(brSwapped.nextOpenCorner).toBe('input');
    expect(brSwapped.popoverStyle).toMatchObject({
      bottom: 40,
      right: 0,
      width: 400,
    });
  });

  it('gates bottom-right input corner tabs by transport availability and supports Cold-Table swap', () => {
    expect(
      MAC_STAGE_INPUT_CORNER_TAB_CHIPS.run(MAC_STAGE_INPUT_CORNER_TAB_TABLE, {
        requestedTab: 'transfer',
        hasTransport: false,
      }),
    ).toEqual({ activeTab: 'transfer', allowRemotePasteAndUpload: false });

    const offlineRedirectTable: readonly MacStageInputTabRow[] = Object.freeze(
      MAC_STAGE_INPUT_CORNER_TAB_TABLE.map((row) =>
        row.hasTransport === false ? { ...row, activeTab: 'keys' } : row,
      ),
    );
    expect(
      MAC_STAGE_INPUT_CORNER_TAB_CHIPS.run(offlineRedirectTable, {
        requestedTab: 'transfer',
        hasTransport: false,
      }),
    ).toEqual({ activeTab: 'keys', allowRemotePasteAndUpload: false });
  });
});
