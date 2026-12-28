// @policy-table

export type QuadMainColumnCount = 1 | 2 | 3;

export interface QuadMainSplitCapacityFacts {
  readonly stageWidth: number;
  readonly stageHeight: number;
  readonly quadLayout?: 'left' | 'right' | 'bottom' | 'top';
  readonly visibleSlotCount: number;
}

export interface QuadMainSplitCapacityRule {
  readonly sideRail?: boolean;
  readonly minVisibleSlots?: number;
  readonly minStageWidth?: number;
  readonly maxColumns: QuadMainColumnCount;
  readonly defaultColumns: QuadMainColumnCount;
  readonly showSelector: boolean;
}

export interface QuadMainSplitCapacityDecision {
  readonly maxColumns: QuadMainColumnCount;
  readonly defaultColumns: QuadMainColumnCount;
  readonly showSelector: boolean;
}

export const QUAD_MAIN_SPLIT_CAPACITY_RULES: readonly QuadMainSplitCapacityRule[] = Object.freeze([
  { sideRail: false, maxColumns: 1, defaultColumns: 1, showSelector: false },
  { minVisibleSlots: 3, minStageWidth: 1320, maxColumns: 3, defaultColumns: 2, showSelector: true },
  { minVisibleSlots: 2, minStageWidth: 960, maxColumns: 2, defaultColumns: 2, showSelector: true },
  { maxColumns: 1, defaultColumns: 1, showSelector: false },
]);

export type QuadRailSelectAction = 'FOCUS_IN_PLACE' | 'REPLACE_FOCUSED_SLOT' | 'APPEND_FALLBACK';

export interface QuadRailSelectRule {
  readonly alreadyOnStage?: boolean;
  readonly hasFocusedSlot?: boolean;
  readonly action: QuadRailSelectAction;
}

export const QUAD_RAIL_SELECT_RULES: readonly QuadRailSelectRule[] = Object.freeze([
  { alreadyOnStage: true, action: 'FOCUS_IN_PLACE' },
  { hasFocusedSlot: true, action: 'REPLACE_FOCUSED_SLOT' },
  { action: 'APPEND_FALLBACK' },
]);

export type QuadPaneReorderDirection = 'up' | 'down';

export const QUAD_REORDER_DELTA: Readonly<Record<QuadPaneReorderDirection, -1 | 1>> = Object.freeze({
  up: -1,
  down: 1,
});

export interface QuadPaneDisplayRole {
  readonly role: 'main' | 'rail';
  readonly mainSlotNumber: number | null;
  readonly label: string;
}

export type HostStreamGroupMode = 'solo' | 'merged-quarter' | 'merged-native' | 'single-stream';

export interface HostStreamGroupSummaryFacts {
  readonly streamCount: number;
  readonly mergedCount: number;
  readonly soloCount: number;
  readonly primaryCount: number;
  readonly secondaryCount: number;
  readonly effectiveAtlasMode: 'uniform-native' | 'multi-primary-quarter';
}

export interface HostStreamGroupSummary {
  readonly mode: HostStreamGroupMode;
  readonly label: string;
  readonly mergedCount: number;
  readonly soloCount: number;
  readonly primaryCount: number;
  readonly secondaryCount: number;
}

export interface HostStreamGroupSummaryRule {
  readonly minMerged?: number;
  readonly maxMerged?: number;
  readonly soloCountZero?: boolean;
  readonly effectiveAtlasMode?: 'uniform-native' | 'multi-primary-quarter';
  readonly mode: HostStreamGroupMode;
}

export const HOST_STREAM_GROUP_SUMMARY_RULES: readonly HostStreamGroupSummaryRule[] = Object.freeze([
  { minMerged: 2, effectiveAtlasMode: 'uniform-native', mode: 'merged-native' },
  { minMerged: 2, effectiveAtlasMode: 'multi-primary-quarter', mode: 'merged-quarter' },
  { minMerged: 1, maxMerged: 1, soloCountZero: true, mode: 'single-stream' },
  { mode: 'solo' },
]);

export {
  applyQuadRailSelection,
  demotePaneFromQuadMain,
  promotePaneToQuadMain,
  reconcileQuadMainPaneIds,
  reorderQuadPaneIds,
  resolveEffectiveQuadMainColumns,
  resolveHostStreamGroupSummary,
  resolveQuadMainSplitCapacity,
  resolveQuadPaneDisplayRole,
} from './quad-main-split-helpers';
