import { decideRow, type MinimalIconName } from '@zterm/shared';

export type MacPaneHeaderActionId =
  | 'strategy'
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
    actionId: 'strategy',
    icon: 'sliders',
    label: '串流策略',
    tooltip: '快速切换当前串流策略（均匀原画 / 一大四小 / 主高从低帧 / 动态降分）',
    streamOnly: true,
    requiresHandler: true,
  },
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

export interface MacPaneSwitcherPolicyRule {
  readonly isSplitPane: boolean;
  readonly hasSlotCrop: boolean;
  readonly allowCompositeGroupSwitch: boolean;
  readonly defaultStep: 'current-host' | 'choose-host';
}

// @table:decisions object=MacPaneSwitcherPolicy module=mac_pane_header_policy
export const MAC_PANE_SWITCHER_POLICY_RULES: readonly MacPaneSwitcherPolicyRule[] = Object.freeze([
  { isSplitPane: false, hasSlotCrop: false, allowCompositeGroupSwitch: true, defaultStep: 'current-host' },
  { isSplitPane: false, hasSlotCrop: true, allowCompositeGroupSwitch: false, defaultStep: 'current-host' },
  { isSplitPane: true, hasSlotCrop: false, allowCompositeGroupSwitch: false, defaultStep: 'current-host' },
  { isSplitPane: true, hasSlotCrop: true, allowCompositeGroupSwitch: false, defaultStep: 'current-host' },
]);

export function resolveMacPaneSwitcherPolicy(params: {
  readonly isSplitPane: boolean;
  readonly hasSlotCrop: boolean;
  readonly hasBoundHost: boolean;
}): {
  readonly allowCompositeGroupSwitch: boolean;
  readonly defaultStep: 'current-host' | 'choose-host';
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
