import { decideRow, type MinimalIconName } from '@zterm/shared';

export type MacPaneHeaderActionId =
  | 'detach'
  | 'split-right'
  | 'split-down'
  | 'zoom'
  | 'fullscreen'
  | 'float'
  | 'close';

export interface MacPaneHeaderActionRule {
  readonly actionId: MacPaneHeaderActionId;
  readonly icon: MinimalIconName;
  readonly label: string;
  readonly tooltip: string;
  readonly streamOnly: boolean;
  readonly requiresHandler: boolean;
}

// @table:decisions object=MacPaneHeaderPolicy module=mac_pane_header_policy
export const MAC_PANE_HEADER_ACTION_RULES: readonly MacPaneHeaderActionRule[] = Object.freeze([
  {
    actionId: 'detach',
    icon: 'layout-single',
    label: '独立串流',
    tooltip: '将当前窗口独立为单独串流，不受组合降清影响',
    streamOnly: true,
    requiresHandler: true,
  },
  {
    actionId: 'split-right',
    icon: 'split-vertical',
    label: '向右分屏',
    tooltip: '在当前面板右侧新建分屏',
    streamOnly: false,
    requiresHandler: false,
  },
  {
    actionId: 'split-down',
    icon: 'split-horizontal',
    label: '向下分屏',
    tooltip: '在当前面板下方新建分屏',
    streamOnly: false,
    requiresHandler: false,
  },
  {
    actionId: 'zoom',
    icon: 'window',
    label: '放大面板',
    tooltip: '在当前窗口内单独放大/还原此分屏',
    streamOnly: false,
    requiresHandler: true,
  },
  {
    actionId: 'fullscreen',
    icon: 'fullscreen',
    label: '单格全屏',
    tooltip: '将此分屏铺满整个显示器 (Esc 退出)',
    streamOnly: false,
    requiresHandler: true,
  },
  {
    actionId: 'float',
    icon: 'grid',
    label: '弹出浮窗',
    tooltip: '将此面板弹出为独立浮窗（保持比例缩放）',
    streamOnly: false,
    requiresHandler: true,
  },
  {
    actionId: 'close',
    icon: 'close',
    label: '关闭面板',
    tooltip: '关闭当前分屏面板',
    streamOnly: false,
    requiresHandler: true,
  },
]);

export function resolveMacPaneHeaderActionSpec(actionId: MacPaneHeaderActionId): MacPaneHeaderActionRule {
  return decideRow(MAC_PANE_HEADER_ACTION_RULES, (row) => row.actionId === actionId);
}

export type MacPaneSwitcherTier =
  | 'current-stream'
  | 'host-sources'
  | 'choose-host'
  | 'host-actions';

export interface MacPaneSwitcherTierRule {
  readonly tier: MacPaneSwitcherTier;
  readonly title: string;
  readonly showDetachFromGroupButton: boolean;
  readonly showCurrentHostApps: boolean;
  readonly showActiveGroups: boolean;
  readonly showDisplays: boolean;
  readonly showVirtualDisplays: boolean;
  readonly showHostList: boolean;
  readonly showHostActions: boolean;
  readonly backTier: MacPaneSwitcherTier | null;
  readonly backLabel: string | null;
  readonly nextTier: MacPaneSwitcherTier | null;
  readonly nextTierLabel: string | null;
}

// @table:decisions object=MacPaneSwitcherTierPolicy module=mac_pane_header_policy
export const MAC_PANE_SWITCHER_TIER_RULES: readonly MacPaneSwitcherTierRule[] = Object.freeze([
  {
    tier: 'current-stream',
    title: '当前主机应用',
    showDetachFromGroupButton: true,
    showCurrentHostApps: true,
    showActiveGroups: false,
    showDisplays: false,
    showVirtualDisplays: false,
    showHostList: false,
    showHostActions: false,
    backTier: null,
    backLabel: null,
    nextTier: 'host-sources',
    nextTierLabel: '本机其他组合 / 显示器 / 虚拟屏 ›',
  },
  {
    tier: 'host-sources',
    title: '本机其他组合 · 显示器 · 虚拟屏',
    showDetachFromGroupButton: false,
    showCurrentHostApps: false,
    showActiveGroups: true,
    showDisplays: true,
    showVirtualDisplays: true,
    showHostList: false,
    showHostActions: false,
    backTier: 'current-stream',
    backLabel: '‹ 返回当前应用',
    nextTier: 'choose-host',
    nextTierLabel: '切换其他机器 ›',
  },
  {
    tier: 'choose-host',
    title: '选择机器',
    showDetachFromGroupButton: false,
    showCurrentHostApps: false,
    showActiveGroups: false,
    showDisplays: false,
    showVirtualDisplays: false,
    showHostList: true,
    showHostActions: false,
    backTier: 'current-stream',
    backLabel: '‹ 返回当前应用',
    nextTier: null,
    nextTierLabel: null,
  },
  {
    tier: 'host-actions',
    title: '目标机器操作',
    showDetachFromGroupButton: false,
    showCurrentHostApps: false,
    showActiveGroups: false,
    showDisplays: false,
    showVirtualDisplays: false,
    showHostList: false,
    showHostActions: true,
    backTier: 'choose-host',
    backLabel: '‹ 返回机器列表',
    nextTier: null,
    nextTierLabel: null,
  },
]);

export function resolveMacPaneSwitcherTierSpec(tier: MacPaneSwitcherTier): MacPaneSwitcherTierRule {
  return decideRow(MAC_PANE_SWITCHER_TIER_RULES, (row) => row.tier === tier);
}

export type MacStreamConfigScope = 'combined-group' | 'single-stream';

export interface MacTopRightStreamConfigRule {
  readonly scope: MacStreamConfigScope;
  readonly heading: string;
  readonly scopeBadge: string;
  readonly showEditCurrentGroup: boolean;
  readonly editCurrentGroupHint: string;
  readonly showBandwidthAxes: boolean;
  readonly showDynamicWeakNetScale: boolean;
  readonly showFontTierSelector: boolean;
  readonly showEncoderControls: boolean;
  readonly encoderScopeNotice: string;
}

// @table:decisions object=MacTopRightStreamConfigPolicy module=mac_pane_header_policy
export const MAC_TOP_RIGHT_STREAM_CONFIG_RULES: readonly MacTopRightStreamConfigRule[] = Object.freeze([
  {
    scope: 'combined-group',
    heading: '串流配置',
    scopeBadge: '共享组合',
    showEditCurrentGroup: true,
    editCurrentGroupHint: '修改组合会同步影响共享此组合推流的窗口',
    showBandwidthAxes: true,
    showDynamicWeakNetScale: true,
    showFontTierSelector: true,
    showEncoderControls: true,
    encoderScopeNotice: '编码参数作用于当前串流连接',
  },
  {
    scope: 'single-stream',
    heading: '串流配置',
    scopeBadge: '仅当前这一路',
    showEditCurrentGroup: false,
    editCurrentGroupHint: '',
    showBandwidthAxes: false,
    showDynamicWeakNetScale: false,
    showFontTierSelector: false,
    showEncoderControls: true,
    encoderScopeNotice: '仅影响当前这一路',
  },
]);

export function resolveMacTopRightStreamConfigSpec(scope: MacStreamConfigScope): MacTopRightStreamConfigRule {
  return decideRow(MAC_TOP_RIGHT_STREAM_CONFIG_RULES, (row) => row.scope === scope);
}

export interface MacPaneSwitcherPolicyRule {
  readonly isSplitPane: boolean;
  readonly hasSlotCrop: boolean;
  readonly allowCompositeGroupSwitch: boolean;
  readonly defaultStep: MacPaneSwitcherTier;
}

// @table:decisions object=MacPaneSwitcherPolicy module=mac_pane_header_policy
export const MAC_PANE_SWITCHER_POLICY_RULES: readonly MacPaneSwitcherPolicyRule[] = Object.freeze([
  { isSplitPane: false, hasSlotCrop: false, allowCompositeGroupSwitch: true, defaultStep: 'current-stream' },
  { isSplitPane: false, hasSlotCrop: true, allowCompositeGroupSwitch: false, defaultStep: 'current-stream' },
  { isSplitPane: true, hasSlotCrop: false, allowCompositeGroupSwitch: false, defaultStep: 'current-stream' },
  { isSplitPane: true, hasSlotCrop: true, allowCompositeGroupSwitch: false, defaultStep: 'current-stream' },
]);

export function resolveMacPaneSwitcherPolicy(params: {
  readonly isSplitPane: boolean;
  readonly hasSlotCrop: boolean;
  readonly hasBoundHost: boolean;
}): {
  readonly allowCompositeGroupSwitch: boolean;
  readonly defaultStep: MacPaneSwitcherTier;
} {
  const row = decideRow(
    MAC_PANE_SWITCHER_POLICY_RULES,
    (r) => r.isSplitPane === params.isSplitPane && r.hasSlotCrop === params.hasSlotCrop,
  );
  return {
    allowCompositeGroupSwitch: row.allowCompositeGroupSwitch,
    defaultStep: params.hasBoundHost ? row.defaultStep : 'choose-host',
  };
}

export type MacPanelGroupMembershipMode = 'detach' | 'rejoin' | 'none';

export interface MacPanelGroupMembershipRule {
  readonly isStreaming: boolean;
  readonly isAppWindow: boolean;
  readonly isInCombinedGroup: boolean | undefined;
  readonly hasDetachHandler: boolean | undefined;
  readonly hasRejoinHandler: boolean | undefined;
  readonly mode: MacPanelGroupMembershipMode;
  readonly label: string;
  readonly menuLabel: string;
  readonly tooltip: string;
}

// @table:decisions object=MacPanelGroupMembershipPolicy module=mac_pane_header_policy
export const MAC_PANEL_GROUP_MEMBERSHIP_ACTION_TABLE: readonly MacPanelGroupMembershipRule[] = Object.freeze([
  {
    isStreaming: true,
    isAppWindow: true,
    isInCombinedGroup: true,
    hasDetachHandler: true,
    hasRejoinHandler: undefined,
    mode: 'detach',
    label: '独立',
    menuLabel: '把当前面板切为独立单流',
    tooltip: '将当前窗口独立为单独串流（可随时加回组合）',
  },
  {
    isStreaming: true,
    isAppWindow: true,
    isInCombinedGroup: false,
    hasDetachHandler: undefined,
    hasRejoinHandler: true,
    mode: 'rejoin',
    label: '加回组合',
    menuLabel: '把当前窗口加回主机组合',
    tooltip: '将当前独立窗口重新加入主机共享组合（保持当前排版）',
  },
  {
    isStreaming: false,
    isAppWindow: false,
    isInCombinedGroup: undefined,
    hasDetachHandler: undefined,
    hasRejoinHandler: undefined,
    mode: 'none',
    label: '',
    menuLabel: '',
    tooltip: '',
  },
]);

export function resolveMacPanelGroupMembershipAction(params: {
  readonly isStreaming: boolean;
  readonly isAppWindow: boolean;
  readonly isInCombinedGroup: boolean;
  readonly hasDetachHandler: boolean;
  readonly hasRejoinHandler: boolean;
}): {
  readonly mode: MacPanelGroupMembershipMode;
  readonly label: string;
  readonly menuLabel: string;
  readonly tooltip: string;
} {
  const row = MAC_PANEL_GROUP_MEMBERSHIP_ACTION_TABLE.find(
    (r) =>
      r.mode !== 'none'
      && r.isStreaming === params.isStreaming
      && r.isAppWindow === params.isAppWindow
      && (r.isInCombinedGroup === undefined || r.isInCombinedGroup === params.isInCombinedGroup)
      && (r.hasDetachHandler === undefined || r.hasDetachHandler === params.hasDetachHandler)
      && (r.hasRejoinHandler === undefined || r.hasRejoinHandler === params.hasRejoinHandler),
  ) ?? MAC_PANEL_GROUP_MEMBERSHIP_ACTION_TABLE[2]!;
  return {
    mode: row.mode,
    label: row.label,
    menuLabel: row.menuLabel,
    tooltip: row.tooltip,
  };
}
