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

export function resolveQuadMainSplitCapacity(
  facts: QuadMainSplitCapacityFacts,
  rules: readonly QuadMainSplitCapacityRule[] = QUAD_MAIN_SPLIT_CAPACITY_RULES,
): QuadMainSplitCapacityDecision {
  const sideRail = facts.quadLayout === 'left' || facts.quadLayout === 'right';
  const stageWidth = Number.isFinite(facts.stageWidth) ? Math.max(0, facts.stageWidth) : 0;
  const visibleSlotCount = Number.isFinite(facts.visibleSlotCount) ? Math.max(0, Math.floor(facts.visibleSlotCount)) : 0;
  const matched = rules.find((rule) => (
    (rule.sideRail === undefined || rule.sideRail === sideRail)
    && (rule.minVisibleSlots === undefined || visibleSlotCount >= rule.minVisibleSlots)
    && (rule.minStageWidth === undefined || stageWidth >= rule.minStageWidth)
  ));
  return matched
    ? {
        maxColumns: matched.maxColumns,
        defaultColumns: matched.defaultColumns,
        showSelector: matched.showSelector,
      }
    : { maxColumns: 1, defaultColumns: 1, showSelector: false };
}

export function resolveEffectiveQuadMainColumns(
  desired: QuadMainColumnCount | undefined,
  capacity: QuadMainSplitCapacityDecision,
  visibleSlotCount: number,
): QuadMainColumnCount {
  const ceiling = Math.max(1, Math.min(capacity.maxColumns, Math.max(1, Math.floor(visibleSlotCount))));
  const requested = desired ?? capacity.defaultColumns;
  const clamped = Math.max(1, Math.min(ceiling, requested));
  return clamped === 3 ? 3 : clamped === 2 ? 2 : 1;
}

export function reconcileQuadMainPaneIds(params: {
  readonly currentIds: readonly string[];
  readonly visibleSlotIds: readonly string[];
  readonly activePaneId: string;
  readonly columnCount: QuadMainColumnCount;
}): readonly string[] {
  const { currentIds, visibleSlotIds, activePaneId, columnCount } = params;
  const visibleSet = new Set(visibleSlotIds);
  const unique = (items: readonly string[]): string[] => items.filter((id, idx) => items.indexOf(id) === idx);
  const validCurrent = unique(currentIds.filter((id) => visibleSet.has(id)));
  const withActive = visibleSet.has(activePaneId) && !validCurrent.includes(activePaneId)
    ? [...validCurrent.slice(0, Math.max(0, columnCount - 1)), activePaneId]
    : validCurrent;
  const fillers = visibleSlotIds.filter((id) => !withActive.includes(id));
  const combined = unique([...withActive, ...fillers]);
  const targetLen = Math.max(1, Math.min(columnCount, visibleSlotIds.length));
  const trimmed = combined.slice(0, targetLen);
  return visibleSet.has(activePaneId) && !trimmed.includes(activePaneId)
    ? [...trimmed.slice(0, Math.max(0, targetLen - 1)), activePaneId]
    : trimmed;
}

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

export function applyQuadRailSelection(
  params: {
    readonly mainPaneIds: readonly string[];
    readonly activePaneId: string;
    readonly clickedPaneId: string;
  },
  rules: readonly QuadRailSelectRule[] = QUAD_RAIL_SELECT_RULES,
): {
  readonly nextMainPaneIds: readonly string[];
  readonly nextActivePaneId: string;
  readonly action: QuadRailSelectAction;
} {
  const { mainPaneIds, activePaneId, clickedPaneId } = params;
  const alreadyOnStage = mainPaneIds.includes(clickedPaneId);
  const focusedIndex = mainPaneIds.indexOf(activePaneId);
  const hasFocusedSlot = focusedIndex >= 0 || mainPaneIds.length > 0;
  const replaceIndex = focusedIndex >= 0 ? focusedIndex : 0;
  const matched = rules.find((rule) => (
    (rule.alreadyOnStage === undefined || rule.alreadyOnStage === alreadyOnStage)
    && (rule.hasFocusedSlot === undefined || rule.hasFocusedSlot === hasFocusedSlot)
  ));
  const action: QuadRailSelectAction = matched ? matched.action : 'FOCUS_IN_PLACE';
  const nextMainPaneIds = action === 'FOCUS_IN_PLACE'
    ? [...mainPaneIds]
    : action === 'REPLACE_FOCUSED_SLOT'
      ? mainPaneIds.map((id, idx) => (idx === replaceIndex ? clickedPaneId : id))
      : [clickedPaneId];
  return {
    nextMainPaneIds,
    nextActivePaneId: clickedPaneId,
    action,
  };
}
