import type {
  HostStreamGroupMode,
  HostStreamGroupSummary,
  HostStreamGroupSummaryFacts,
  HostStreamGroupSummaryRule,
  QuadMainColumnCount,
  QuadMainSplitCapacityDecision,
  QuadMainSplitCapacityFacts,
  QuadMainSplitCapacityRule,
  QuadPaneDisplayRole,
  QuadPaneReorderDirection,
  QuadRailSelectAction,
  QuadRailSelectRule,
} from './quad-main-split-policy';
import {
  HOST_STREAM_GROUP_SUMMARY_RULES,
  QUAD_MAIN_SPLIT_CAPACITY_RULES,
  QUAD_RAIL_SELECT_RULES,
  QUAD_REORDER_DELTA,
} from './quad-main-split-policy';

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
  readonly previousActivePaneId?: string | null;
  readonly columnCount: QuadMainColumnCount;
}): readonly string[] {
  const { currentIds, visibleSlotIds, activePaneId, previousActivePaneId, columnCount } = params;
  const visibleSet = new Set(visibleSlotIds);
  const unique = (items: readonly string[]): string[] => items.filter((id, idx) => items.indexOf(id) === idx);
  const targetLen = Math.max(1, Math.min(columnCount, visibleSlotIds.length));
  const validCurrent = unique(currentIds.filter((id) => visibleSet.has(id)));
  const seeded = validCurrent.length > 0 ? validCurrent : visibleSlotIds.slice(0, targetLen);
  const fillers = visibleSlotIds.filter((id) => !seeded.includes(id));
  const filled = unique([...seeded, ...fillers]).slice(0, targetLen);
  if (!visibleSet.has(activePaneId) || filled.includes(activePaneId)) {
    return filled;
  }
  const prevIdx = previousActivePaneId ? filled.indexOf(previousActivePaneId) : -1;
  const replaceIdx = prevIdx >= 0 ? prevIdx : Math.max(0, filled.length - 1);
  return filled.map((id, idx) => (idx === replaceIdx ? activePaneId : id));
}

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
