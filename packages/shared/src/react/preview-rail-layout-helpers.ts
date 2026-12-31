import type { ProportionalRailRect, ProportionalRailSlotInput } from './preview-rail-layout';

export function computeMainSlotRects(params: {
  readonly slots: readonly ProportionalRailSlotInput[];
  readonly activeId: string;
  readonly mainPaneIds?: readonly string[];
  readonly mainRect: ProportionalRailRect;
  readonly gap: number;
}): readonly { readonly id: string; readonly rect: ProportionalRailRect }[] {
  const { slots, activeId, mainPaneIds, mainRect, gap } = params;
  const requestedMainIds = mainPaneIds && mainPaneIds.length > 0
    ? mainPaneIds.filter((id, idx) => mainPaneIds.indexOf(id) === idx && slots.some((slot) => slot.id === id))
    : [activeId];
  const resolvedMainIds = requestedMainIds.length > 0 ? requestedMainIds : [activeId];
  const mainCount = resolvedMainIds.length;
  const totalMainGap = Math.max(0, mainCount - 1) * gap;
  const slotWidth = mainCount > 1 ? Math.max(0, (mainRect.width - totalMainGap) / mainCount) : mainRect.width;
  return resolvedMainIds.map((id, idx) => ({
    id,
    rect: {
      left: mainRect.left + idx * (slotWidth + gap),
      top: mainRect.top,
      width: mainCount > 1 ? slotWidth : mainRect.width,
      height: mainRect.height,
    },
  }));
}

export function resolveEffectivePreviewRailEndClearancePx(
  safeRailBottomReserve: number,
  ruleEndClearancePx: number,
): number {
  return safeRailBottomReserve > 0 ? 0 : ruleEndClearancePx;
}
