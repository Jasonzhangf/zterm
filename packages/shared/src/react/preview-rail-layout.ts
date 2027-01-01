import { PROPORTIONAL_PREVIEW_RAIL_RULES } from './preview-rail-layout.tables.generated';
// @policy-table
import { evalV3ChipCold, makeV3Chip } from '../chips/v3-chip-wasm.js';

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

const evalPreviewRailChip = makeV3Chip<
  Record<string, unknown>,
  Record<string, unknown>
>('preview_rail_eval');

function throwLayoutError(message: string): never {
  throw new Error(message);
}

function countActiveSlots(acc: number, slot: ProportionalRailSlotInput): number {
  return acc + (Number(slot.isActive) || 0);
}

export function normalizePreviewSourceAspect(raw: number | undefined, fallback = 1): number {
  const out = evalPreviewRailChip({
    op: 'normalize-source-aspect',
    raw: (typeof raw === 'number' && Number.isFinite(raw) && raw) || null,
    fallback,
  }) as { aspect: number };
  return out.aspect;
}

function toWireRailSlot(slot: ProportionalRailSlotInput) {
  return {
    id: slot.id,
    isActive: Boolean(slot.isActive),
    sourceAspect: slot.sourceAspect ?? null,
  };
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
  const maxSlots = params.maxSlots ?? 16;
  const activeCount = params.slots.reduce(countActiveSlots, 0);
  const invalid = activeCount === 0 || params.slots.length < 2 || params.slots.length > maxSlots;
  invalid && throwLayoutError(`A multi-pane focus layout requires one active pane and between 2 and ${maxSlots} slots`);
  return evalV3ChipCold<Record<string, unknown>, ProportionalPreviewRailResult>('preview_rail_eval', {
    op: 'project-rail',
    mode: params.mode,
    slots: Array.from(params.slots, toWireRailSlot),
    stageWidth: params.stageWidth,
    stageHeight: params.stageHeight,
    showAddButton: Boolean(params.showAddButton),
    maxSlots,
    mainPaneIds: (params.mainPaneIds && Array.from(params.mainPaneIds)) || [],
    railBottomReservePx: params.railBottomReservePx ?? 0,
  });
}

export { PROPORTIONAL_PREVIEW_RAIL_RULES };
