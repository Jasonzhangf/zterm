import { MAC_PANE_MICRO_HEADER_TABLE, MAC_DUAL_SWITCHER_ROUTE_TABLE, MAC_STAGE_FOUR_CORNER_SPEC_TABLE, MAC_STAGE_INPUT_CORNER_TAB_TABLE } from './mac-ui-hierarchy-chips.tables.generated';
// @policy-table
import type { CSSProperties } from 'react';


import { evalV3ChipCold } from '@zterm/shared/chips/v3-chip-wasm';
import { evalNetworkWasm } from '@zterm/shared';

interface WasmMacChip<TTable, TInput, TOutput> {
  run(table: TTable, input: TInput): TOutput;
}
// ---------------------------------------------------------------------------
// 1. Unified 24px Pane Micro-Header Projection (4-Slot CompositeChip)
//    Collapses redundant PaneHeading + single-tab PaneTabs + TerminalMeta bar
// ---------------------------------------------------------------------------

export type MacPaneContentKind = 'empty' | 'connection' | 'local-tmux' | 'remote-stream' | 'web';
export type MacPaneStatusTone = 'live' | 'connecting' | 'error' | 'paused' | 'idle';
export type MacPaneModeBadge = '串流' | 'TUI' | 'tmux' | 'Web' | '新建';

export interface MacPaneMicroHeaderRow {
  readonly kind: MacPaneContentKind;
  readonly isPaused: boolean | undefined;
  readonly connClass: 'connected' | 'connecting' | 'error' | 'idle' | undefined;
  readonly hasMultipleTabs: boolean | undefined;
  readonly statusTone: MacPaneStatusTone;
  readonly modeBadge: MacPaneModeBadge;
  readonly collapseInnerTabStrip: boolean;
  readonly canOpenDualSwitcher: boolean;
}


export interface MacPaneMicroHeaderColdPolicy {
  readonly rules: readonly MacPaneMicroHeaderRow[];
  readonly maxSegmentChars: number;
}

export const DEFAULT_MAC_PANE_MICRO_HEADER_POLICY: MacPaneMicroHeaderColdPolicy = Object.freeze({
  rules: MAC_PANE_MICRO_HEADER_TABLE,
  maxSegmentChars: 28,
});

export interface MacPaneMicroHeaderHotInput {
  readonly kind: MacPaneContentKind | null;
  readonly isPaused: boolean;
  readonly connectionStatus?: string | null;
  readonly tabCount: number;
  readonly paneIndex: number;
  readonly hostName?: string | null;
  readonly sessionOrTargetLabel?: string | null;
  readonly fallbackTitle?: string | null;
}

interface ClassifiedMacPaneMicroHeaderFacts {
  readonly kind: MacPaneContentKind;
  readonly isPaused: boolean;
  readonly connClass: 'connected' | 'connecting' | 'error' | 'idle';
  readonly hasMultipleTabs: boolean;
  readonly extraTabCount: number;
  readonly serverLabel: string;
  readonly targetLabel: string;
}

export interface MacPaneMicroHeaderProjection {
  readonly statusTone: MacPaneStatusTone;
  readonly modeBadge: MacPaneModeBadge;
  readonly serverLabel: string;
  readonly targetLabel: string;
  readonly extraTabCount: number;
  readonly collapseInnerTabStrip: boolean;
  readonly canOpenDualSwitcher: boolean;
}

function clipText(raw: string, maxChars: number): string {
  return evalV3ChipCold<Record<string, unknown>, { text: string }>(
    'mac_workspace_eval',
    { op: 'clip-ui-text', raw, maxChars },
  ).text;
}
void clipText;

export const MAC_PANE_MICRO_HEADER_PROJECTION_CHIPS: WasmMacChip<
  MacPaneMicroHeaderColdPolicy,
  MacPaneMicroHeaderHotInput,
  MacPaneMicroHeaderProjection
> = {
    run(table, input) {
      return evalNetworkWasm<{ table: MacPaneMicroHeaderColdPolicy; input: MacPaneMicroHeaderHotInput }, MacPaneMicroHeaderProjection>('mac_mac_ui_hierarchy_pane_micro_header', { table, input });
    },
  };

// ---------------------------------------------------------------------------
// 2. Dual-Column Server x Display/App Fast Switcher Route Policy (4-Slot Chip)
//    Unifies in-place switch, split-right open, and multi-display projection
// ---------------------------------------------------------------------------

export type MacDualSwitcherPlacementIntent = 'inplace' | 'split-right' | 'new-window';
export type MacDualSwitcherItemKind =
  | 'display'
  | 'app-window'
  | 'active-group'
  | 'server-stream'
  | 'server-tui';

export type MacDualSwitcherRouteAction =
  | 'hot-switch-live-display'
  | 'hot-switch-live-app-merged'
  | 'hot-switch-live-app-standalone'
  | 'join-live-encoder-group'
  | 'rebind-pane-remote-stream'
  | 'rebind-pane-tui'
  | 'split-right-remote-stream'
  | 'split-right-tui'
  | 'open-new-window-projection';

export interface MacDualSwitcherRouteRow {
  readonly placement: MacDualSwitcherPlacementIntent;
  readonly itemKind: MacDualSwitcherItemKind | undefined;
  readonly canUseLiveStreamMenu: boolean | undefined;
  readonly mergeAppIntoGroup: boolean | undefined;
  readonly action: MacDualSwitcherRouteAction;
}


export interface MacDualSwitcherRouteHotInput {
  readonly placement: MacDualSwitcherPlacementIntent;
  readonly itemKind: MacDualSwitcherItemKind;
  readonly sameServerAsActivePane: boolean;
  readonly activePaneIsRemoteStream: boolean;
  readonly hasLiveTargetMenuController: boolean;
  readonly mergeAppIntoGroup: boolean;
}

interface ClassifiedMacDualSwitcherFacts {
  readonly placement: MacDualSwitcherPlacementIntent;
  readonly itemKind: MacDualSwitcherItemKind;
  readonly canUseLiveStreamMenu: boolean;
  readonly mergeAppIntoGroup: boolean;
}

export const MAC_DUAL_COLUMN_SWITCHER_ROUTE_CHIPS: WasmMacChip<
  readonly MacDualSwitcherRouteRow[],
  MacDualSwitcherRouteHotInput,
  MacDualSwitcherRouteAction
> = {
    run(table, input) {
      return evalNetworkWasm<{ table: readonly MacDualSwitcherRouteRow[]; input: MacDualSwitcherRouteHotInput }, MacDualSwitcherRouteAction>('mac_mac_ui_hierarchy_dual_switcher_route', { table, input });
    },
  };

// ---------------------------------------------------------------------------
// 3. Stream Stage 4-Corner Micro-Capsule Toggle & Inward Popover Anchor Policy
//    Top-Left: source (源切), Top-Right: view (视图),
//    Bottom-Left: link (链路), Bottom-Right: input (输入)
// ---------------------------------------------------------------------------

export type MacStageCornerId = 'source' | 'view' | 'link' | 'input';

export interface MacStageCornerSpecRow {
  readonly cornerId: MacStageCornerId;
  readonly verticalEdge: 'top' | 'bottom';
  readonly horizontalEdge: 'left' | 'right';
  readonly preferredWidthPx: number;
  readonly preferredMaxHeightPx: number;
}


export interface MacStageFourCornerColdPolicy {
  readonly specs: readonly MacStageCornerSpecRow[];
  readonly edgeInsetPx: number;
  readonly capsuleHeightPx: number;
  readonly menuGapPx: number;
  readonly minMenuWidthPx: number;
  readonly minMenuHeightPx: number;
}

export const DEFAULT_MAC_STAGE_FOUR_CORNER_POLICY: MacStageFourCornerColdPolicy = Object.freeze({
  specs: MAC_STAGE_FOUR_CORNER_SPEC_TABLE,
  edgeInsetPx: 8,
  capsuleHeightPx: 26,
  menuGapPx: 6,
  minMenuWidthPx: 180,
  minMenuHeightPx: 140,
});

export interface MacStageFourCornerHotInput {
  readonly currentOpenCorner: MacStageCornerId | null;
  readonly clickedCorner: MacStageCornerId | null;
  readonly containerWidth: number;
  readonly containerHeight: number;
}

interface ResolvedMacStageCornerState {
  readonly activeCorner: MacStageCornerId | null;
  readonly containerWidth: number;
  readonly containerHeight: number;
}

export interface MacStageFourCornerPlan {
  readonly nextOpenCorner: MacStageCornerId | null;
  readonly dismissOuterPanels: boolean;
  readonly popoverStyle: CSSProperties | null;
}

export const MAC_STAGE_FOUR_CORNER_CAPSULE_CHIPS: WasmMacChip<
  MacStageFourCornerColdPolicy,
  MacStageFourCornerHotInput,
  MacStageFourCornerPlan
> = {
    run(table, input) {
      return evalNetworkWasm<{ table: MacStageFourCornerColdPolicy; input: MacStageFourCornerHotInput }, MacStageFourCornerPlan>('mac_mac_ui_hierarchy_four_corner_capsule', { table, input });
    },
  };

// ---------------------------------------------------------------------------
// 4. Bottom-Right Input Corner Tab & Modifier Chord Policy (4-Slot Chip)
//    Organizes Keys (按键), Clipboard (剪贴板), and Fast Transfer (快传)
// ---------------------------------------------------------------------------

export type MacStageInputCornerTab = 'keys' | 'clipboard' | 'transfer';

export interface MacStageInputTabRow {
  readonly requestedTab: MacStageInputCornerTab;
  readonly hasTransport: boolean | undefined;
  readonly activeTab: MacStageInputCornerTab;
  readonly allowRemotePasteAndUpload: boolean;
}


export interface MacStageInputTabHotInput {
  readonly requestedTab: MacStageInputCornerTab;
  readonly hasTransport: boolean;
}

export interface MacStageInputTabPlan {
  readonly activeTab: MacStageInputCornerTab;
  readonly allowRemotePasteAndUpload: boolean;
}

export const MAC_STAGE_INPUT_CORNER_TAB_CHIPS: WasmMacChip<
  readonly MacStageInputTabRow[],
  MacStageInputTabHotInput,
  MacStageInputTabPlan
> = {
    run(table, input) {
      return evalNetworkWasm<{ table: readonly MacStageInputTabRow[]; input: MacStageInputTabHotInput }, MacStageInputTabPlan>('mac_mac_ui_hierarchy_input_corner_tab', { table, input });
    },
  };

export { MAC_PANE_MICRO_HEADER_TABLE, MAC_DUAL_SWITCHER_ROUTE_TABLE, MAC_STAGE_FOUR_CORNER_SPEC_TABLE, MAC_STAGE_INPUT_CORNER_TAB_TABLE };
