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

function insertPaneAtSlot(
  deduped: readonly string[],
  paneId: string,
  clampedLimit: number,
  insertAt: number,
): readonly string[] {
  const padded = deduped.slice(0, clampedLimit);
  const target = Math.min(insertAt, padded.length);
  return padded.length >= clampedLimit
    ? padded.map((id, idx) => (idx === insertAt ? paneId : id))
    : [...padded.slice(0, target), paneId, ...padded.slice(target)];
}

export function promotePaneToQuadMain(params: {
  readonly currentMainIds: readonly string[];
  readonly paneId: string;
  readonly columnCount: QuadMainColumnCount;
  readonly targetSlotIndex?: number;
}): readonly string[] {
  const { currentMainIds, paneId, columnCount, targetSlotIndex } = params;
  const deduped = currentMainIds.filter((id, idx) => currentMainIds.indexOf(id) === idx && id !== paneId);
  const clampedLimit = Math.max(1, Math.min(3, Math.floor(columnCount)));
  const insertAt = typeof targetSlotIndex === 'number' && Number.isFinite(targetSlotIndex)
    ? Math.max(0, Math.min(clampedLimit - 1, Math.floor(targetSlotIndex)))
    : null;
  const next = insertAt !== null
    ? insertPaneAtSlot(deduped, paneId, clampedLimit, insertAt)
    : deduped.length >= clampedLimit
      ? [...deduped.slice(0, clampedLimit - 1), paneId]
      : [...deduped, paneId];
  return next.filter((id, idx) => next.indexOf(id) === idx).slice(0, clampedLimit);
}

export function demotePaneFromQuadMain(params: {
  readonly currentMainIds: readonly string[];
  readonly visibleSlotIds: readonly string[];
  readonly paneId: string;
}): readonly string[] {
  const { currentMainIds, visibleSlotIds, paneId } = params;
  const remaining = currentMainIds.filter((id, idx) => currentMainIds.indexOf(id) === idx && id !== paneId);
  const replacement = visibleSlotIds.find((id) => id !== paneId);
  return remaining.length > 0
    ? remaining
    : replacement !== undefined
      ? [replacement]
      : [paneId];
}

export type QuadPaneReorderDirection = 'up' | 'down';

const QUAD_REORDER_DELTA: Readonly<Record<QuadPaneReorderDirection, -1 | 1>> = Object.freeze({
  up: -1,
  down: 1,
});

export function reorderQuadPaneIds(params: {
  readonly ids: readonly string[];
  readonly paneId: string;
  readonly direction: QuadPaneReorderDirection;
}): readonly string[] {
  const { ids, paneId, direction } = params;
  const index = ids.indexOf(paneId);
  const target = index + QUAD_REORDER_DELTA[direction];
  const canMove = index >= 0 && target >= 0 && target < ids.length;
  return canMove
    ? ids.map((id, idx) => (idx === index ? ids[target]! : idx === target ? ids[index]! : id))
    : [...ids];
}

export interface QuadPaneDisplayRole {
  readonly role: 'main' | 'rail';
  readonly mainSlotNumber: number | null;
  readonly label: string;
}

export function resolveQuadPaneDisplayRole(params: {
  readonly paneId: string;
  readonly mainPaneIds: readonly string[];
}): QuadPaneDisplayRole {
  const mainIndex = params.mainPaneIds.indexOf(params.paneId);
  return mainIndex >= 0
    ? {
        role: 'main',
        mainSlotNumber: mainIndex + 1,
        label: `主位 ${mainIndex + 1}（大窗）`,
      }
    : {
        role: 'rail',
        mainSlotNumber: null,
        label: '侧栏小窗',
      };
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

const HOST_STREAM_GROUP_LABEL_BUILDERS: Readonly<Record<HostStreamGroupMode, (facts: HostStreamGroupSummaryFacts) => string>> = Object.freeze({
  'merged-quarter': (facts) => `合并同流 · ${facts.primaryCount}大+${facts.secondaryCount}小`,
  'merged-native': (facts) => `局域网高清 · ${facts.mergedCount}原画`,
  'single-stream': () => '独立流',
  solo: () => '独立流',
});

export function resolveHostStreamGroupSummary(
  facts: HostStreamGroupSummaryFacts,
  rules: readonly HostStreamGroupSummaryRule[] = HOST_STREAM_GROUP_SUMMARY_RULES,
): HostStreamGroupSummary {
  const mergedCount = Math.max(0, Math.floor(facts.mergedCount));
  const soloCount = Math.max(0, Math.floor(facts.soloCount));
  const primaryCount = Math.max(0, Math.floor(facts.primaryCount));
  const secondaryCount = Math.max(0, Math.floor(facts.secondaryCount));
  const normalized: HostStreamGroupSummaryFacts = {
    streamCount: Math.max(0, Math.floor(facts.streamCount)),
    mergedCount,
    soloCount,
    primaryCount,
    secondaryCount,
    effectiveAtlasMode: facts.effectiveAtlasMode,
  };
  const matched = rules.find((rule) => (
    (rule.minMerged === undefined || mergedCount >= rule.minMerged)
    && (rule.maxMerged === undefined || mergedCount <= rule.maxMerged)
    && (rule.soloCountZero === undefined || (soloCount === 0) === rule.soloCountZero)
    && (rule.effectiveAtlasMode === undefined || normalized.effectiveAtlasMode === rule.effectiveAtlasMode)
  ));
  const mode: HostStreamGroupMode = matched ? matched.mode : 'solo';
  return {
    mode,
    label: HOST_STREAM_GROUP_LABEL_BUILDERS[mode](normalized),
    mergedCount,
    soloCount,
    primaryCount,
    secondaryCount,
  };
}
