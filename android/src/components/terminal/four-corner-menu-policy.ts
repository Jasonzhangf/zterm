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

// @table:objects module=four_corner_menu_policy
export const FOUR_CORNER_MENU_POLICY_OBJECTS = Object.freeze([
  { object: 'FourCornerToolSurface', idField: 'workspace', authorityStore: 'four-corner-menu-policy', derivedViews: 'RemoteWindowLockedToolbar,RemoteWindowBottomDocks,RemoteWindowMorePanel', owner: 'four_corner_menu_policy', stateful: false },
  { object: 'MorePanelDefaultTab', idField: 'hasWorkspaceMenu', authorityStore: 'four-corner-menu-policy', derivedViews: 'RemoteWindowMorePanel', owner: 'four_corner_menu_policy', stateful: false },
  { object: 'FourCornerLayerSpec', idField: 'id', authorityStore: 'four-corner-menu-policy', derivedViews: 'RemoteWindowNetworkHud,RemoteWindowMorePanel,RemoteWindowQuickBarBody,RemoteWindowBottomDocks,TerminalWorkspaceStageProjection', owner: 'four_corner_menu_policy', stateful: false },
]);

// @table:decisions module=four_corner_menu_policy object=FourCornerToolSurface
export const FOUR_CORNER_TOOL_SURFACE_TABLE: readonly FourCornerToolSurfaceRow[] = Object.freeze([
  {
    workspace: false,
    hasTopNetworkHud: false,
    hasTopFloatingToggle: false,
    showToolsSettingsButton: true,
    showToolsDirectImeControls: false,
    showToolsWindowStrip: false,
    showQuickToolsNetworkToggle: true,
    showQuickToolsFloatingToggle: true,
    showMorePanelPrimaryRouteControls: true,
  },
  {
    workspace: false,
    hasTopNetworkHud: false,
    hasTopFloatingToggle: true,
    showToolsSettingsButton: true,
    showToolsDirectImeControls: false,
    showToolsWindowStrip: false,
    showQuickToolsNetworkToggle: true,
    showQuickToolsFloatingToggle: false,
    showMorePanelPrimaryRouteControls: true,
  },
  {
    workspace: false,
    hasTopNetworkHud: true,
    hasTopFloatingToggle: false,
    showToolsSettingsButton: true,
    showToolsDirectImeControls: false,
    showToolsWindowStrip: false,
    showQuickToolsNetworkToggle: false,
    showQuickToolsFloatingToggle: true,
    showMorePanelPrimaryRouteControls: true,
  },
  {
    workspace: false,
    hasTopNetworkHud: true,
    hasTopFloatingToggle: true,
    showToolsSettingsButton: true,
    showToolsDirectImeControls: false,
    showToolsWindowStrip: false,
    showQuickToolsNetworkToggle: false,
    showQuickToolsFloatingToggle: false,
    showMorePanelPrimaryRouteControls: true,
  },
  {
    workspace: true,
    hasTopNetworkHud: false,
    hasTopFloatingToggle: false,
    showToolsSettingsButton: false,
    showToolsDirectImeControls: false,
    showToolsWindowStrip: false,
    showQuickToolsNetworkToggle: true,
    showQuickToolsFloatingToggle: true,
    showMorePanelPrimaryRouteControls: false,
  },
  {
    workspace: true,
    hasTopNetworkHud: false,
    hasTopFloatingToggle: true,
    showToolsSettingsButton: false,
    showToolsDirectImeControls: false,
    showToolsWindowStrip: false,
    showQuickToolsNetworkToggle: true,
    showQuickToolsFloatingToggle: false,
    showMorePanelPrimaryRouteControls: false,
  },
  {
    workspace: true,
    hasTopNetworkHud: true,
    hasTopFloatingToggle: false,
    showToolsSettingsButton: false,
    showToolsDirectImeControls: false,
    showToolsWindowStrip: false,
    showQuickToolsNetworkToggle: false,
    showQuickToolsFloatingToggle: true,
    showMorePanelPrimaryRouteControls: false,
  },
  {
    workspace: true,
    hasTopNetworkHud: true,
    hasTopFloatingToggle: true,
    showToolsSettingsButton: false,
    showToolsDirectImeControls: false,
    showToolsWindowStrip: false,
    showQuickToolsNetworkToggle: false,
    showQuickToolsFloatingToggle: false,
    showMorePanelPrimaryRouteControls: false,
  },
]);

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

// @table:decisions module=four_corner_menu_policy object=MorePanelDefaultTab
export const FOUR_CORNER_MORE_PANEL_DEFAULT_TAB_TABLE: readonly MorePanelDefaultTabRow[] = Object.freeze([
  { hasWorkspaceMenu: true, defaultCategory: 'quick' },
  { hasWorkspaceMenu: false, defaultCategory: 'all' },
]);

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

// @table:protocols module=four_corner_menu_policy object=FourCornerLayerSpec
export const FOUR_CORNER_LAYER_SPEC_TABLE: readonly FourCornerLayerSpecRow[] = Object.freeze([
  {
    id: 'networkHudAdvanced',
    testId: 'remote-window-network-hud-advanced',
    summaryLabel: '高级链路与偏好',
    defaultOpen: false,
  },
  {
    id: 'morePerformanceAdvanced',
    testId: 'remote-window-advanced-performance',
    summaryLabel: '高级编码与码率上限',
    defaultOpen: false,
  },
  {
    id: 'moreNetworkAdvanced',
    testId: 'remote-window-advanced-network',
    summaryLabel: '高级：在此直接切换控制链路',
    defaultOpen: false,
  },
  {
    id: 'moreInputAdvanced',
    testId: 'remote-window-advanced-input',
    summaryLabel: '高级外设、键位与手势',
    defaultOpen: false,
  },
  {
    id: 'moreDisplayAdvanced',
    testId: 'remote-window-advanced-display',
    summaryLabel: '高级显示、缩放与多窗排布',
    defaultOpen: false,
  },
  {
    id: 'moreSystemAdvanced',
    testId: 'remote-window-advanced-system',
    summaryLabel: '危险操作与开发者诊断',
    defaultOpen: false,
  },
  {
    id: 'workspaceSecondaryActions',
    testId: 'workspace-secondary-actions-details',
    summaryLabel: '更多工作区操作',
    defaultOpen: false,
  },
  {
    id: 'toolsComboAdvanced',
    testId: 'remote-window-quickbar-advanced',
    summaryLabel: '更多组合键与扩展传输',
    defaultOpen: false,
  },
  {
    id: 'inputSecondaryOptions',
    testId: 'remote-window-input-secondary',
    summaryLabel: '输入选项与常用窗口',
    defaultOpen: false,
  },
]);

export function resolveFourCornerLayerSpec(
  id: FourCornerLayerId,
  table: readonly FourCornerLayerSpecRow[] = FOUR_CORNER_LAYER_SPEC_TABLE,
): FourCornerLayerSpecRow {
  return decideWorkspaceExact(table, { id });
}
