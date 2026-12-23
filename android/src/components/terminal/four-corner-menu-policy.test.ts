// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import {
  FOUR_CORNER_LAYER_SPEC_TABLE,
  FOUR_CORNER_MORE_PANEL_DEFAULT_TAB_TABLE,
  FOUR_CORNER_TOOL_SURFACE_TABLE,
  decideFourCornerToolSurface,
  decideMorePanelDefaultCategory,
  resolveFourCornerLayerSpec,
} from './four-corner-menu-policy';

describe('four-corner-menu-policy', () => {
  it('resolves every combination of tool surface ownership flags from the table', () => {
    const workspaceFull = decideFourCornerToolSurface({
      workspace: true,
      hasTopNetworkHud: true,
      hasTopFloatingToggle: true,
    });
    expect(workspaceFull.showToolsSettingsButton).toBe(false);
    expect(workspaceFull.showToolsDirectImeControls).toBe(false);
    expect(workspaceFull.showToolsWindowStrip).toBe(false);
    expect(workspaceFull.showQuickToolsNetworkToggle).toBe(false);
    expect(workspaceFull.showQuickToolsFloatingToggle).toBe(false);
    expect(workspaceFull.showMorePanelPrimaryRouteControls).toBe(false);

    const standalone = decideFourCornerToolSurface({
      workspace: false,
      hasTopNetworkHud: false,
      hasTopFloatingToggle: false,
    });
    expect(standalone.showToolsSettingsButton).toBe(true);
    expect(standalone.showToolsDirectImeControls).toBe(false);
    expect(standalone.showToolsWindowStrip).toBe(false);
    expect(standalone.showQuickToolsNetworkToggle).toBe(true);
    expect(standalone.showQuickToolsFloatingToggle).toBe(true);
    expect(standalone.showMorePanelPrimaryRouteControls).toBe(true);

    const mixed = decideFourCornerToolSurface({
      workspace: true,
      hasTopNetworkHud: true,
      hasTopFloatingToggle: false,
    });
    expect(mixed.showToolsSettingsButton).toBe(false);
    expect(mixed.showQuickToolsNetworkToggle).toBe(false);
    expect(mixed.showQuickToolsFloatingToggle).toBe(true);
    expect(mixed.showMorePanelPrimaryRouteControls).toBe(false);

    for (const row of FOUR_CORNER_TOOL_SURFACE_TABLE) {
      expect(
        decideFourCornerToolSurface({
          workspace: row.workspace,
          hasTopNetworkHud: row.hasTopNetworkHud,
          hasTopFloatingToggle: row.hasTopFloatingToggle,
        }),
      ).toEqual(row);
    }
  });

  it('changes tool surface behavior deterministically when table rows are swapped', () => {
    const swappedTable = FOUR_CORNER_TOOL_SURFACE_TABLE.map((row) =>
      row.workspace && row.hasTopNetworkHud && row.hasTopFloatingToggle
        ? {
            ...row,
            showToolsSettingsButton: true,
            showToolsDirectImeControls: true,
            showQuickToolsNetworkToggle: true,
            showMorePanelPrimaryRouteControls: true,
          }
        : row,
    );
    const result = decideFourCornerToolSurface(
      { workspace: true, hasTopNetworkHud: true, hasTopFloatingToggle: true },
      swappedTable,
    );
    expect(result.showToolsSettingsButton).toBe(true);
    expect(result.showToolsDirectImeControls).toBe(true);
    expect(result.showQuickToolsNetworkToggle).toBe(true);
    expect(result.showMorePanelPrimaryRouteControls).toBe(true);
  });

  it('selects default more panel category from the table and respects table swaps', () => {
    expect(decideMorePanelDefaultCategory({ hasWorkspaceMenu: true }).defaultCategory).toBe('quick');
    expect(decideMorePanelDefaultCategory({ hasWorkspaceMenu: false }).defaultCategory).toBe('all');

    const swapped = FOUR_CORNER_MORE_PANEL_DEFAULT_TAB_TABLE.map((row) =>
      row.hasWorkspaceMenu ? { ...row, defaultCategory: 'network' as const } : row,
    );
    expect(decideMorePanelDefaultCategory({ hasWorkspaceMenu: true }, swapped).defaultCategory).toBe('network');
  });

  it('resolves every collapsible layer spec collapsed by default and respects table swaps', () => {
    for (const spec of FOUR_CORNER_LAYER_SPEC_TABLE) {
      const resolved = resolveFourCornerLayerSpec(spec.id);
      expect(resolved).toEqual(spec);
      expect(resolved.defaultOpen).toBe(false);
    }

    const swapped = FOUR_CORNER_LAYER_SPEC_TABLE.map((spec) =>
      spec.id === 'networkHudAdvanced'
        ? { ...spec, summaryLabel: '自定义高级标签', defaultOpen: true }
        : spec,
    );
    expect(resolveFourCornerLayerSpec('networkHudAdvanced', swapped)).toEqual({
      id: 'networkHudAdvanced',
      testId: 'remote-window-network-hud-advanced',
      summaryLabel: '自定义高级标签',
      defaultOpen: true,
    });
  });
});
