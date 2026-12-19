import type { CSSProperties } from 'react';
import { bindTypedChips, chip, decideRow, type CompositeChip } from '@zterm/shared';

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

// @table:decisions module=mac_ui_hierarchy_chips object=MacPaneMicroHeaderProjection
export const MAC_PANE_MICRO_HEADER_TABLE: readonly MacPaneMicroHeaderRow[] = Object.freeze([
  { kind: 'empty', isPaused: undefined, connClass: undefined, hasMultipleTabs: false, statusTone: 'idle', modeBadge: '新建', collapseInnerTabStrip: true, canOpenDualSwitcher: true },
  { kind: 'empty', isPaused: undefined, connClass: undefined, hasMultipleTabs: true, statusTone: 'idle', modeBadge: '新建', collapseInnerTabStrip: false, canOpenDualSwitcher: true },
  { kind: 'remote-stream', isPaused: true, connClass: undefined, hasMultipleTabs: false, statusTone: 'paused', modeBadge: '串流', collapseInnerTabStrip: true, canOpenDualSwitcher: true },
  { kind: 'remote-stream', isPaused: true, connClass: undefined, hasMultipleTabs: true, statusTone: 'paused', modeBadge: '串流', collapseInnerTabStrip: false, canOpenDualSwitcher: true },
  { kind: 'remote-stream', isPaused: false, connClass: 'connected', hasMultipleTabs: false, statusTone: 'live', modeBadge: '串流', collapseInnerTabStrip: true, canOpenDualSwitcher: true },
  { kind: 'remote-stream', isPaused: false, connClass: 'connected', hasMultipleTabs: true, statusTone: 'live', modeBadge: '串流', collapseInnerTabStrip: false, canOpenDualSwitcher: true },
  { kind: 'remote-stream', isPaused: false, connClass: 'connecting', hasMultipleTabs: false, statusTone: 'connecting', modeBadge: '串流', collapseInnerTabStrip: true, canOpenDualSwitcher: true },
  { kind: 'remote-stream', isPaused: false, connClass: 'connecting', hasMultipleTabs: true, statusTone: 'connecting', modeBadge: '串流', collapseInnerTabStrip: false, canOpenDualSwitcher: true },
  { kind: 'remote-stream', isPaused: false, connClass: 'error', hasMultipleTabs: false, statusTone: 'error', modeBadge: '串流', collapseInnerTabStrip: true, canOpenDualSwitcher: true },
  { kind: 'remote-stream', isPaused: false, connClass: 'error', hasMultipleTabs: true, statusTone: 'error', modeBadge: '串流', collapseInnerTabStrip: false, canOpenDualSwitcher: true },
  { kind: 'remote-stream', isPaused: false, connClass: 'idle', hasMultipleTabs: false, statusTone: 'idle', modeBadge: '串流', collapseInnerTabStrip: true, canOpenDualSwitcher: true },
  { kind: 'remote-stream', isPaused: false, connClass: 'idle', hasMultipleTabs: true, statusTone: 'idle', modeBadge: '串流', collapseInnerTabStrip: false, canOpenDualSwitcher: true },
  { kind: 'connection', isPaused: true, connClass: undefined, hasMultipleTabs: false, statusTone: 'paused', modeBadge: 'TUI', collapseInnerTabStrip: true, canOpenDualSwitcher: true },
  { kind: 'connection', isPaused: true, connClass: undefined, hasMultipleTabs: true, statusTone: 'paused', modeBadge: 'TUI', collapseInnerTabStrip: false, canOpenDualSwitcher: true },
  { kind: 'connection', isPaused: false, connClass: 'connected', hasMultipleTabs: false, statusTone: 'live', modeBadge: 'TUI', collapseInnerTabStrip: true, canOpenDualSwitcher: true },
  { kind: 'connection', isPaused: false, connClass: 'connected', hasMultipleTabs: true, statusTone: 'live', modeBadge: 'TUI', collapseInnerTabStrip: false, canOpenDualSwitcher: true },
  { kind: 'connection', isPaused: false, connClass: 'connecting', hasMultipleTabs: false, statusTone: 'connecting', modeBadge: 'TUI', collapseInnerTabStrip: true, canOpenDualSwitcher: true },
  { kind: 'connection', isPaused: false, connClass: 'connecting', hasMultipleTabs: true, statusTone: 'connecting', modeBadge: 'TUI', collapseInnerTabStrip: false, canOpenDualSwitcher: true },
  { kind: 'connection', isPaused: false, connClass: 'error', hasMultipleTabs: false, statusTone: 'error', modeBadge: 'TUI', collapseInnerTabStrip: true, canOpenDualSwitcher: true },
  { kind: 'connection', isPaused: false, connClass: 'error', hasMultipleTabs: true, statusTone: 'error', collapseInnerTabStrip: false, modeBadge: 'TUI', canOpenDualSwitcher: true },
  { kind: 'connection', isPaused: false, connClass: 'idle', hasMultipleTabs: false, statusTone: 'idle', modeBadge: 'TUI', collapseInnerTabStrip: true, canOpenDualSwitcher: true },
  { kind: 'connection', isPaused: false, connClass: 'idle', hasMultipleTabs: true, statusTone: 'idle', modeBadge: 'TUI', collapseInnerTabStrip: false, canOpenDualSwitcher: true },
  { kind: 'local-tmux', isPaused: undefined, connClass: 'connected', hasMultipleTabs: false, statusTone: 'live', modeBadge: 'tmux', collapseInnerTabStrip: true, canOpenDualSwitcher: true },
  { kind: 'local-tmux', isPaused: undefined, connClass: 'connected', hasMultipleTabs: true, statusTone: 'live', modeBadge: 'tmux', collapseInnerTabStrip: false, canOpenDualSwitcher: true },
  { kind: 'local-tmux', isPaused: undefined, connClass: 'connecting', hasMultipleTabs: false, statusTone: 'connecting', modeBadge: 'tmux', collapseInnerTabStrip: true, canOpenDualSwitcher: true },
  { kind: 'local-tmux', isPaused: undefined, connClass: 'connecting', hasMultipleTabs: true, statusTone: 'connecting', modeBadge: 'tmux', collapseInnerTabStrip: false, canOpenDualSwitcher: true },
  { kind: 'local-tmux', isPaused: undefined, connClass: 'error', hasMultipleTabs: false, statusTone: 'error', modeBadge: 'tmux', collapseInnerTabStrip: true, canOpenDualSwitcher: true },
  { kind: 'local-tmux', isPaused: undefined, connClass: 'error', hasMultipleTabs: true, statusTone: 'error', modeBadge: 'tmux', collapseInnerTabStrip: false, canOpenDualSwitcher: true },
  { kind: 'local-tmux', isPaused: undefined, connClass: 'idle', hasMultipleTabs: false, statusTone: 'idle', modeBadge: 'tmux', collapseInnerTabStrip: true, canOpenDualSwitcher: true },
  { kind: 'local-tmux', isPaused: undefined, connClass: 'idle', hasMultipleTabs: true, statusTone: 'idle', modeBadge: 'tmux', collapseInnerTabStrip: false, canOpenDualSwitcher: true },
  { kind: 'web', isPaused: undefined, connClass: undefined, hasMultipleTabs: false, statusTone: 'live', modeBadge: 'Web', collapseInnerTabStrip: true, canOpenDualSwitcher: true },
  { kind: 'web', isPaused: undefined, connClass: undefined, hasMultipleTabs: true, statusTone: 'live', modeBadge: 'Web', collapseInnerTabStrip: false, canOpenDualSwitcher: true },
]);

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
  const trimmed = raw.trim();
  if (trimmed.length <= maxChars) return trimmed;
  return `${trimmed.slice(0, Math.max(4, maxChars - 1))}…`;
}

export const MAC_PANE_MICRO_HEADER_PROJECTION_CHIPS: CompositeChip<
  MacPaneMicroHeaderColdPolicy,
  MacPaneMicroHeaderHotInput,
  MacPaneMicroHeaderProjection
> = bindTypedChips(
  'mac_ui_hierarchy.pane_micro_header.chips',
  'pane_micro_header_facts',
  'pane_micro_header_projection',
  [
    chip<
      MacPaneMicroHeaderColdPolicy,
      MacPaneMicroHeaderHotInput,
      ClassifiedMacPaneMicroHeaderFacts
    >(
      'classify_pane_micro_header_facts',
      'pane_micro_header_facts',
      'classified_pane_micro_header',
      'Pure',
      (cold, input) => {
        const kind: MacPaneContentKind = input.kind ?? 'empty';
        const rawStatus = (input.connectionStatus || '').toLowerCase();
        const connClass: 'connected' | 'connecting' | 'error' | 'idle' =
          rawStatus === 'connected' || rawStatus === 'ready'
            ? 'connected'
            : rawStatus === 'connecting' || rawStatus === 'reconnecting'
              ? 'connecting'
              : rawStatus === 'error' || rawStatus === 'failed'
                ? 'error'
                : 'idle';
        const rawHost = (input.hostName || '').trim();
        const rawTarget = (input.sessionOrTargetLabel || '').trim();
        const rawTitle = (input.fallbackTitle || '').trim();

        let serverLabel = rawHost;
        let targetLabel = rawTarget;
        if (!serverLabel && rawTitle.includes(' · ')) {
          const [left, ...rest] = rawTitle.split(' · ');
          serverLabel = (left || '').trim();
          if (!targetLabel) targetLabel = rest.join(' · ').trim();
        }
        if (!serverLabel) {
          serverLabel =
            kind === 'local-tmux'
              ? '本机'
              : kind === 'web'
                ? 'Web'
                : kind === 'empty'
                  ? `P${input.paneIndex}`
                  : rawTitle || `P${input.paneIndex}`;
        }
        if (!targetLabel) {
          targetLabel =
            rawTitle && rawTitle !== serverLabel
              ? rawTitle.replace(new RegExp(`^${serverLabel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*·\\s*`), '')
              : kind === 'remote-stream'
                ? '桌面/窗口'
                : kind === 'connection'
                  ? 'main'
                  : kind === 'local-tmux'
                    ? 'tmux'
                    : kind === 'web'
                      ? '浏览器'
                      : '选择服务器或应用';
        }
        return {
          kind,
          isPaused: input.isPaused,
          connClass,
          hasMultipleTabs: input.tabCount > 1,
          extraTabCount: Math.max(0, input.tabCount - 1),
          serverLabel: clipText(serverLabel, cold.maxSegmentChars),
          targetLabel: clipText(targetLabel, cold.maxSegmentChars),
        };
      },
    ),
    chip<
      MacPaneMicroHeaderColdPolicy,
      ClassifiedMacPaneMicroHeaderFacts,
      MacPaneMicroHeaderProjection
    >(
      'decide_pane_micro_header_projection',
      'classified_pane_micro_header',
      'pane_micro_header_projection',
      'Pure',
      (cold, facts) => {
        const row = decideRow(
          cold.rules,
          (c) =>
            c.kind === facts.kind
            && (c.isPaused === undefined || c.isPaused === facts.isPaused)
            && (c.connClass === undefined || c.connClass === facts.connClass)
            && (c.hasMultipleTabs === undefined || c.hasMultipleTabs === facts.hasMultipleTabs),
        );
        return {
          statusTone: row.statusTone,
          modeBadge: row.modeBadge,
          serverLabel: facts.serverLabel,
          targetLabel: facts.targetLabel,
          extraTabCount: facts.extraTabCount,
          collapseInnerTabStrip: row.collapseInnerTabStrip,
          canOpenDualSwitcher: row.canOpenDualSwitcher,
        };
      },
    ),
  ],
);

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

// @table:decisions module=mac_ui_hierarchy_chips object=MacDualColumnSwitcherRoutePolicy
export const MAC_DUAL_SWITCHER_ROUTE_TABLE: readonly MacDualSwitcherRouteRow[] = Object.freeze([
  { placement: 'new-window', itemKind: undefined, canUseLiveStreamMenu: undefined, mergeAppIntoGroup: undefined, action: 'open-new-window-projection' },
  { placement: 'split-right', itemKind: 'server-tui', canUseLiveStreamMenu: undefined, mergeAppIntoGroup: undefined, action: 'split-right-tui' },
  { placement: 'split-right', itemKind: 'display', canUseLiveStreamMenu: undefined, mergeAppIntoGroup: undefined, action: 'split-right-remote-stream' },
  { placement: 'split-right', itemKind: 'app-window', canUseLiveStreamMenu: undefined, mergeAppIntoGroup: undefined, action: 'split-right-remote-stream' },
  { placement: 'split-right', itemKind: 'active-group', canUseLiveStreamMenu: undefined, mergeAppIntoGroup: undefined, action: 'split-right-remote-stream' },
  { placement: 'split-right', itemKind: 'server-stream', canUseLiveStreamMenu: undefined, mergeAppIntoGroup: undefined, action: 'split-right-remote-stream' },
  { placement: 'inplace', itemKind: 'server-tui', canUseLiveStreamMenu: undefined, mergeAppIntoGroup: undefined, action: 'rebind-pane-tui' },
  { placement: 'inplace', itemKind: 'display', canUseLiveStreamMenu: true, mergeAppIntoGroup: undefined, action: 'hot-switch-live-display' },
  { placement: 'inplace', itemKind: 'display', canUseLiveStreamMenu: false, mergeAppIntoGroup: undefined, action: 'rebind-pane-remote-stream' },
  { placement: 'inplace', itemKind: 'app-window', canUseLiveStreamMenu: true, mergeAppIntoGroup: true, action: 'hot-switch-live-app-merged' },
  { placement: 'inplace', itemKind: 'app-window', canUseLiveStreamMenu: true, mergeAppIntoGroup: false, action: 'hot-switch-live-app-standalone' },
  { placement: 'inplace', itemKind: 'app-window', canUseLiveStreamMenu: false, mergeAppIntoGroup: undefined, action: 'rebind-pane-remote-stream' },
  { placement: 'inplace', itemKind: 'active-group', canUseLiveStreamMenu: true, mergeAppIntoGroup: undefined, action: 'join-live-encoder-group' },
  { placement: 'inplace', itemKind: 'active-group', canUseLiveStreamMenu: false, mergeAppIntoGroup: undefined, action: 'rebind-pane-remote-stream' },
  { placement: 'inplace', itemKind: 'server-stream', canUseLiveStreamMenu: undefined, mergeAppIntoGroup: undefined, action: 'rebind-pane-remote-stream' },
]);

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

export const MAC_DUAL_COLUMN_SWITCHER_ROUTE_CHIPS: CompositeChip<
  readonly MacDualSwitcherRouteRow[],
  MacDualSwitcherRouteHotInput,
  MacDualSwitcherRouteAction
> = bindTypedChips(
  'mac_ui_hierarchy.dual_switcher_route.chips',
  'dual_switcher_selection_facts',
  'dual_switcher_route_action',
  [
    chip<
      readonly MacDualSwitcherRouteRow[],
      MacDualSwitcherRouteHotInput,
      ClassifiedMacDualSwitcherFacts
    >(
      'classify_dual_switcher_selection',
      'dual_switcher_selection_facts',
      'classified_dual_switcher_facts',
      'Pure',
      (_table, input) => ({
        placement: input.placement,
        itemKind: input.itemKind,
        canUseLiveStreamMenu:
          input.sameServerAsActivePane
          && input.activePaneIsRemoteStream
          && input.hasLiveTargetMenuController,
        mergeAppIntoGroup: input.mergeAppIntoGroup,
      }),
    ),
    chip<
      readonly MacDualSwitcherRouteRow[],
      ClassifiedMacDualSwitcherFacts,
      MacDualSwitcherRouteAction
    >(
      'decide_dual_switcher_route',
      'classified_dual_switcher_facts',
      'dual_switcher_route_action',
      'Pure',
      (table, facts) =>
        decideRow(
          table,
          (c) =>
            c.placement === facts.placement
            && (c.itemKind === undefined || c.itemKind === facts.itemKind)
            && (c.canUseLiveStreamMenu === undefined || c.canUseLiveStreamMenu === facts.canUseLiveStreamMenu)
            && (c.mergeAppIntoGroup === undefined || c.mergeAppIntoGroup === facts.mergeAppIntoGroup),
        ).action,
    ),
  ],
);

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

// @table:decisions module=mac_ui_hierarchy_chips object=MacStageFourCornerCapsulePolicy
export const MAC_STAGE_FOUR_CORNER_SPEC_TABLE: readonly MacStageCornerSpecRow[] = Object.freeze([
  { cornerId: 'source', verticalEdge: 'top', horizontalEdge: 'left', preferredWidthPx: 380, preferredMaxHeightPx: 400 },
  { cornerId: 'view', verticalEdge: 'top', horizontalEdge: 'right', preferredWidthPx: 268, preferredMaxHeightPx: 340 },
  { cornerId: 'link', verticalEdge: 'bottom', horizontalEdge: 'left', preferredWidthPx: 336, preferredMaxHeightPx: 380 },
  { cornerId: 'input', verticalEdge: 'bottom', horizontalEdge: 'right', preferredWidthPx: 320, preferredMaxHeightPx: 360 },
]);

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

export const MAC_STAGE_FOUR_CORNER_CAPSULE_CHIPS: CompositeChip<
  MacStageFourCornerColdPolicy,
  MacStageFourCornerHotInput,
  MacStageFourCornerPlan
> = bindTypedChips(
  'mac_ui_hierarchy.four_corner_capsule.chips',
  'stage_corner_interaction',
  'stage_corner_layout_plan',
  [
    chip<
      MacStageFourCornerColdPolicy,
      MacStageFourCornerHotInput,
      ResolvedMacStageCornerState
    >(
      'resolve_active_stage_corner',
      'stage_corner_interaction',
      'resolved_stage_corner_state',
      'Pure',
      (_cold, input) => {
        const nextOpenCorner =
          input.clickedCorner === null
            ? input.currentOpenCorner
            : input.currentOpenCorner === input.clickedCorner
              ? null
              : input.clickedCorner;
        return {
          activeCorner: nextOpenCorner,
          containerWidth: input.containerWidth > 0 ? input.containerWidth : 960,
          containerHeight: input.containerHeight > 0 ? input.containerHeight : 640,
        };
      },
    ),
    chip<
      MacStageFourCornerColdPolicy,
      ResolvedMacStageCornerState,
      MacStageFourCornerPlan
    >(
      'compute_inward_corner_popover_geometry',
      'resolved_stage_corner_state',
      'stage_corner_layout_plan',
      'Pure',
      (cold, state) => {
        if (!state.activeCorner) {
          return {
            nextOpenCorner: null,
            dismissOuterPanels: true,
            popoverStyle: null,
          };
        }
        const spec = decideRow(cold.specs, (row) => row.cornerId === state.activeCorner);
        const availW = Math.max(cold.minMenuWidthPx, state.containerWidth - cold.edgeInsetPx * 2);
        const availH = Math.max(
          cold.minMenuHeightPx,
          state.containerHeight - (cold.edgeInsetPx * 2 + cold.capsuleHeightPx + cold.menuGapPx),
        );
        const width = Math.min(spec.preferredWidthPx, availW);
        const maxHeight = Math.min(spec.preferredMaxHeightPx, availH);
        const verticalAnchor: CSSProperties =
          spec.verticalEdge === 'top'
            ? { top: cold.capsuleHeightPx + cold.menuGapPx }
            : { bottom: cold.capsuleHeightPx + cold.menuGapPx };
        const horizontalAnchor: CSSProperties =
          spec.horizontalEdge === 'left'
            ? { left: 0 }
            : { right: 0 };
        return {
          nextOpenCorner: state.activeCorner,
          dismissOuterPanels: true,
          popoverStyle: {
            position: 'absolute',
            ...verticalAnchor,
            ...horizontalAnchor,
            width,
            maxWidth: availW,
            maxHeight,
            overflowY: 'auto',
            overflowX: 'hidden',
            boxSizing: 'border-box',
            zIndex: 48,
          },
        };
      },
    ),
  ],
);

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

// @table:decisions module=mac_ui_hierarchy_chips object=MacStageInputCornerTabPolicy
export const MAC_STAGE_INPUT_CORNER_TAB_TABLE: readonly MacStageInputTabRow[] = Object.freeze([
  { requestedTab: 'keys', hasTransport: undefined, activeTab: 'keys', allowRemotePasteAndUpload: true },
  { requestedTab: 'clipboard', hasTransport: true, activeTab: 'clipboard', allowRemotePasteAndUpload: true },
  { requestedTab: 'clipboard', hasTransport: false, activeTab: 'clipboard', allowRemotePasteAndUpload: false },
  { requestedTab: 'transfer', hasTransport: true, activeTab: 'transfer', allowRemotePasteAndUpload: true },
  { requestedTab: 'transfer', hasTransport: false, activeTab: 'transfer', allowRemotePasteAndUpload: false },
]);

export interface MacStageInputTabHotInput {
  readonly requestedTab: MacStageInputCornerTab;
  readonly hasTransport: boolean;
}

export interface MacStageInputTabPlan {
  readonly activeTab: MacStageInputCornerTab;
  readonly allowRemotePasteAndUpload: boolean;
}

export const MAC_STAGE_INPUT_CORNER_TAB_CHIPS: CompositeChip<
  readonly MacStageInputTabRow[],
  MacStageInputTabHotInput,
  MacStageInputTabPlan
> = bindTypedChips(
  'mac_ui_hierarchy.input_corner_tab.chips',
  'input_corner_tab_request',
  'input_corner_tab_plan',
  [
    chip<readonly MacStageInputTabRow[], MacStageInputTabHotInput, MacStageInputTabHotInput>(
      'normalize_input_corner_tab_request',
      'input_corner_tab_request',
      'normalized_input_corner_tab',
      'Pure',
      (_table, input) => ({
        requestedTab: input.requestedTab,
        hasTransport: input.hasTransport,
      }),
    ),
    chip<readonly MacStageInputTabRow[], MacStageInputTabHotInput, MacStageInputTabPlan>(
      'decide_input_corner_tab_plan',
      'normalized_input_corner_tab',
      'input_corner_tab_plan',
      'Pure',
      (table, facts) => {
        const row = decideRow(
          table,
          (c) =>
            c.requestedTab === facts.requestedTab
            && (c.hasTransport === undefined || c.hasTransport === facts.hasTransport),
        );
        return {
          activeTab: row.activeTab,
          allowRemotePasteAndUpload: row.allowRemotePasteAndUpload,
        };
      },
    ),
  ],
);
