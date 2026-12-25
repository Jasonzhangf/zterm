import { FOUR_CORNER_MENU_POLICY_OBJECTS, FOUR_CORNER_TOOL_SURFACE_TABLE, FOUR_CORNER_MORE_PANEL_DEFAULT_TAB_TABLE, FOUR_CORNER_LAYER_SPEC_TABLE } from './four-corner-menu-policy.tables.generated';
// @policy-table
import { decideWorkspaceExact } from '@zterm/shared/workspace/workspace-policy-wasm';

export type MorePanelSettingsCategory =
  | 'quick'
  | 'all'
  | 'performance'
  | 'network'
  | 'input'
  | 'display'
  | 'system';

export type FourCornerLayerId =
  | 'networkHudAdvanced'
  | 'morePerformanceAdvanced'
  | 'moreNetworkAdvanced'
  | 'moreInputAdvanced'
  | 'moreDisplayAdvanced'
  | 'moreSystemAdvanced'
  | 'workspaceSecondaryActions'
  | 'toolsComboAdvanced'
  | 'inputSecondaryOptions';

export interface FourCornerToolSurfaceFacts {
  readonly workspace: boolean;
  readonly hasTopNetworkHud: boolean;
  readonly hasTopFloatingToggle: boolean;
}

export interface FourCornerToolSurfaceRow extends FourCornerToolSurfaceFacts {
  readonly showToolsSettingsButton: boolean;
  readonly showToolsDirectImeControls: boolean;
  readonly showToolsWindowStrip: boolean;
  readonly showQuickToolsNetworkToggle: boolean;
  readonly showQuickToolsFloatingToggle: boolean;
  readonly showMorePanelPrimaryRouteControls: boolean;
}



export function decideFourCornerToolSurface(
  facts: FourCornerToolSurfaceFacts,
  table: readonly FourCornerToolSurfaceRow[] = FOUR_CORNER_TOOL_SURFACE_TABLE,
): FourCornerToolSurfaceRow {
  return decideWorkspaceExact(table, {
    workspace: Boolean(facts.workspace),
    hasTopNetworkHud: Boolean(facts.hasTopNetworkHud),
    hasTopFloatingToggle: Boolean(facts.hasTopFloatingToggle),
  });
}

export interface MorePanelDefaultTabFacts {
  readonly hasWorkspaceMenu: boolean;
}

export interface MorePanelDefaultTabRow extends MorePanelDefaultTabFacts {
  readonly defaultCategory: MorePanelSettingsCategory;
}


export function decideMorePanelDefaultCategory(
  facts: MorePanelDefaultTabFacts,
  table: readonly MorePanelDefaultTabRow[] = FOUR_CORNER_MORE_PANEL_DEFAULT_TAB_TABLE,
): MorePanelDefaultTabRow {
  return decideWorkspaceExact(table, {
    hasWorkspaceMenu: Boolean(facts.hasWorkspaceMenu),
  });
}

export interface FourCornerLayerSpecRow {
  readonly id: FourCornerLayerId;
  readonly testId: string;
  readonly summaryLabel: string;
  readonly defaultOpen: boolean;
}


export function resolveFourCornerLayerSpec(
  id: FourCornerLayerId,
  table: readonly FourCornerLayerSpecRow[] = FOUR_CORNER_LAYER_SPEC_TABLE,
): FourCornerLayerSpecRow {
  return decideWorkspaceExact(table, { id });
}

export { FOUR_CORNER_MENU_POLICY_OBJECTS, FOUR_CORNER_TOOL_SURFACE_TABLE, FOUR_CORNER_MORE_PANEL_DEFAULT_TAB_TABLE, FOUR_CORNER_LAYER_SPEC_TABLE };
