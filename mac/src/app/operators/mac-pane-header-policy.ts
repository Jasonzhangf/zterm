import { MAC_PANE_HEADER_ACTION_RULES, MAC_PANE_SWITCHER_TIER_RULES, MAC_TOP_RIGHT_STREAM_CONFIG_RULES, MAC_PANE_SWITCHER_POLICY_RULES, MAC_PANEL_GROUP_MEMBERSHIP_ACTION_TABLE } from './mac-pane-header-policy.tables.generated';
// @policy-table
import type { MinimalIconName } from '@zterm/shared';
import { evalV3ChipCold } from '@zterm/shared/chips/v3-chip-wasm';
import { decideWorkspaceExact, decideWorkspaceOrdered } from '@zterm/shared/workspace/workspace-policy-wasm';

export type MacPaneHeaderActionId =
  | 'detach'
  | 'split-right'
  | 'split-down'
  | 'float'
  | 'fullscreen'
  | 'close';

export interface MacPaneHeaderActionRule {
  readonly actionId: MacPaneHeaderActionId;
  readonly icon: MinimalIconName;
  readonly label: string;
  readonly tooltip: string;
  readonly streamOnly: boolean;
  readonly requiresHandler: boolean;
}


export function resolveMacPaneHeaderActionSpec(actionId: MacPaneHeaderActionId): MacPaneHeaderActionRule {
  return decideWorkspaceExact(MAC_PANE_HEADER_ACTION_RULES, { actionId });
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


export function resolveMacPaneSwitcherTierSpec(tier: MacPaneSwitcherTier): MacPaneSwitcherTierRule {
  return decideWorkspaceExact(MAC_PANE_SWITCHER_TIER_RULES, { tier });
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


export function resolveMacTopRightStreamConfigSpec(scope: MacStreamConfigScope): MacTopRightStreamConfigRule {
  return decideWorkspaceExact(MAC_TOP_RIGHT_STREAM_CONFIG_RULES, { scope });
}

export interface MacPaneSwitcherPolicyRule {
  readonly isSplitPane: boolean;
  readonly hasSlotCrop: boolean;
  readonly allowCompositeGroupSwitch: boolean;
  readonly defaultStep: MacPaneSwitcherTier;
}


export function resolveMacPaneSwitcherPolicy(params: {
  readonly isSplitPane: boolean;
  readonly hasSlotCrop: boolean;
  readonly hasBoundHost: boolean;
}): {
  readonly allowCompositeGroupSwitch: boolean;
  readonly defaultStep: MacPaneSwitcherTier;
} {
  const out = evalV3ChipCold<
    Record<string, unknown>,
    { allowGroup: boolean; defaultStep: MacPaneSwitcherTier }
  >('mac_workspace_eval', {
    op: 'pane-switcher-policy',
    isSplitPane: Boolean(params.isSplitPane),
    hasSlotCrop: Boolean(params.hasSlotCrop),
    hasBoundHost: Boolean(params.hasBoundHost),
  });
  return {
    allowCompositeGroupSwitch: out.allowGroup,
    defaultStep: out.defaultStep,
  };
}

export type MacPanelGroupMembershipMode = 'detach' | 'rejoin' | 'none';

export interface MacPanelGroupMembershipRule {
  readonly isStreaming?: boolean;
  readonly isAppWindow?: boolean;
  readonly isInCombinedGroup?: boolean;
  readonly hasDetachHandler?: boolean;
  readonly hasRejoinHandler?: boolean;
  readonly mode: MacPanelGroupMembershipMode;
  readonly label: string;
  readonly menuLabel: string;
  readonly tooltip: string;
}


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
  const row = decideWorkspaceOrdered(MAC_PANEL_GROUP_MEMBERSHIP_ACTION_TABLE, {
    isStreaming: params.isStreaming,
    isAppWindow: params.isAppWindow,
    isInCombinedGroup: params.isInCombinedGroup,
    hasDetachHandler: params.hasDetachHandler,
    hasRejoinHandler: params.hasRejoinHandler,
  });
  return {
    mode: row.mode,
    label: row.label,
    menuLabel: row.menuLabel,
    tooltip: row.tooltip,
  };
}

export { MAC_PANE_HEADER_ACTION_RULES, MAC_PANE_SWITCHER_TIER_RULES, MAC_TOP_RIGHT_STREAM_CONFIG_RULES, MAC_PANE_SWITCHER_POLICY_RULES, MAC_PANEL_GROUP_MEMBERSHIP_ACTION_TABLE };
