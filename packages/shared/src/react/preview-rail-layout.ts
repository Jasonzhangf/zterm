import { PROPORTIONAL_PREVIEW_RAIL_RULES } from './preview-rail-layout.tables.generated';
// @policy-table
import { decideWorkspaceExact } from '../workspace/workspace-policy-wasm';
import { computeMainSlotRects, resolveEffectivePreviewRailEndClearancePx } from './preview-rail-layout-helpers';

export interface ProportionalRailRect {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

export interface ProportionalRailSlotInput {
  readonly id: string;
  readonly isActive: boolean;
  readonly sourceAspect?: number;
}

export interface ProportionalRailPolicyRow {
  readonly mode: 'bottom' | 'top' | 'left' | 'right';
  readonly railFraction: number;
  readonly minThicknessPx: number;
  readonly maxThicknessPx: number;
  readonly minTileLengthPx: number;
  readonly maxTileViewportRatio: number;
  readonly maxTileAspectRatio: number;
  readonly addTileLengthPx: number;
  readonly endClearancePx: number;
  readonly defaultAspect: number;
}


export interface ProportionalPreviewRailItem {
  readonly id: string;
  readonly index: number;
  readonly isActiveSlot: boolean;
  readonly rect: ProportionalRailRect;
}

export interface ProportionalPreviewRailResult {
  readonly railRect: ProportionalRailRect;
  readonly mainRect: ProportionalRailRect;
  readonly mainSlotRects: readonly { readonly id: string; readonly rect: ProportionalRailRect }[];
  readonly trackWidth: number;
  readonly trackHeight: number;
  readonly averageStepPx: number;
  readonly scrollable: boolean;
  readonly items: readonly ProportionalPreviewRailItem[];
  readonly addButtonRect: ProportionalRailRect | null;
}

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));
function raiseIf(condition: boolean, message: string): void {
  if (condition) throw new Error(message);
}

export function normalizePreviewSourceAspect(raw: number | undefined, fallback = 1): number {
  return typeof raw === 'number' && Number.isFinite(raw) && raw > 0
    ? clamp(raw, 0.35, 3.2)
    : fallback;
}

export function projectProportionalPreviewRail(params: {
  readonly mode: 'left' | 'right' | 'bottom' | 'top';
  readonly slots: readonly ProportionalRailSlotInput[];
  readonly stageWidth: number;
  readonly stageHeight: number;
  readonly showAddButton?: boolean;
  readonly maxSlots?: number;
  readonly mainPaneIds?: readonly string[];
  readonly railBottomReservePx?: number;
}): ProportionalPreviewRailResult {
  const {
    mode,
    slots,
    stageWidth,
    stageHeight,
    showAddButton = false,
    maxSlots = 16,
    mainPaneIds,
    railBottomReservePx = 0,
  } = params;
  const mainIndex = slots.findIndex((slot) => slot.isActive);
  raiseIf(
    mainIndex < 0 || slots.length < 2 || slots.length > maxSlots,
    `A multi-pane focus layout requires one active pane and between 2 and ${maxSlots} slots`,
  );

  const rule = decideWorkspaceExact(PROPORTIONAL_PREVIEW_RAIL_RULES, { mode });
  const width = Math.max(0, stageWidth);
  const height = Math.max(0, stageHeight);
  const safeRailBottomReserve = Math.max(0, Math.round(railBottomReservePx));
  const railStageHeight = Math.max(0, height - safeRailBottomReserve);
  const gap = Math.min(4, width / 8, height / 8);
  const isHorizontalRail = mode === 'bottom' || mode === 'top';

  const railThickness = isHorizontalRail
    ? clamp(Math.round(height * rule.railFraction), Math.min(rule.minThicknessPx, height), Math.min(rule.maxThicknessPx, Math.max(0, height * 0.34)))
    : clamp(Math.round(width * rule.railFraction), Math.min(rule.minThicknessPx, width), Math.min(rule.maxThicknessPx, Math.max(0, width * 0.34)));

  const railRect: ProportionalRailRect = mode === 'left'
    ? { left: Math.max(0, width - railThickness), top: 0, width: railThickness, height: railStageHeight }
    : mode === 'right'
      ? { left: 0, top: 0, width: railThickness, height: railStageHeight }
      : mode === 'top'
        ? { left: 0, top: Math.max(0, railStageHeight - railThickness), width, height: railThickness }
        : { left: 0, top: 0, width, height: railThickness };

  const mainRect: ProportionalRailRect = mode === 'left'
    ? { left: 0, top: 0, width: Math.max(0, width - railThickness - gap), height }
    : mode === 'right'
      ? { left: Math.min(width, railThickness + gap), top: 0, width: Math.max(0, width - railThickness - gap), height }
      : mode === 'top'
        ? { left: 0, top: 0, width, height: Math.max(0, railStageHeight - railThickness - gap) }
        : { left: 0, top: railThickness + gap, width, height: Math.max(0, height - railThickness - gap) };

  const primaryViewport = isHorizontalRail ? width : railStageHeight;
  const maxTileLength = Math.max(
    rule.minTileLengthPx,
    Math.min(
      Math.round(primaryViewport * rule.maxTileViewportRatio),
      Math.round(railThickness * rule.maxTileAspectRatio),
    ),
  );

  let cursor = 0;
  const items: ProportionalPreviewRailItem[] = slots.map((slot, index) => {
    const aspect = normalizePreviewSourceAspect(slot.sourceAspect, rule.defaultAspect);
    const rawLength = isHorizontalRail ? railThickness * aspect : railThickness / aspect;
    const tileLength = clamp(Math.round(rawLength), rule.minTileLengthPx, maxTileLength);
    const rect: ProportionalRailRect = isHorizontalRail
      ? { left: cursor, top: 0, width: tileLength, height: railThickness }
      : { left: 0, top: cursor, width: railThickness, height: tileLength };
    cursor += tileLength + gap;
    return {
      id: slot.id,
      index,
      isActiveSlot: slot.isActive,
      rect,
    };
  });

  const hasAddButton = showAddButton && slots.length < maxSlots;
  const addButtonRect: ProportionalRailRect | null = hasAddButton
    ? (isHorizontalRail
        ? { left: cursor, top: 0, width: rule.addTileLengthPx, height: railThickness }
        : { left: 0, top: cursor, width: railThickness, height: rule.addTileLengthPx })
    : null;
  const effectiveEndClearancePx = resolveEffectivePreviewRailEndClearancePx(safeRailBottomReserve, rule.endClearancePx);
  cursor += hasAddButton ? rule.addTileLengthPx + effectiveEndClearancePx + gap : 0;

  const contentSpan = Math.max(0, cursor - gap);
  const scrollable = contentSpan > primaryViewport + 1;
  const trackWidth = isHorizontalRail ? Math.max(width, contentSpan) : railThickness;
  const trackHeight = !isHorizontalRail ? Math.max(railStageHeight, contentSpan) : railThickness;
  const averageStepPx = items.length > 0 ? Math.max(1, contentSpan / Math.max(1, items.length + (addButtonRect ? 1 : 0))) : 1;

  const activeId = slots[mainIndex]!.id;
  const mainSlotRects = computeMainSlotRects({ slots, activeId, mainPaneIds, mainRect, gap });

  return {
    railRect,
    mainRect,
    mainSlotRects,
    trackWidth,
    trackHeight,
    averageStepPx,
    scrollable,
    items,
    addButtonRect,
  };
}

export { PROPORTIONAL_PREVIEW_RAIL_RULES };
