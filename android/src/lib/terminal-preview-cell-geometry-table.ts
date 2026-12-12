import type { JunctionPreviewCoordinate } from './junction-preview-lattice';
import {
  JUNCTION_PREVIEW_GAP_PX,
  type JunctionPreviewCellEdge,
  type JunctionPreviewForm,
  type JunctionPreviewLayoutPlan,
  type JunctionPreviewVisibleCell,
} from './junction-preview-layout';

export interface PreviewBoxRectPx {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

export interface ProjectedPreviewCellRect {
  readonly clip: PreviewBoxRectPx;
  readonly pane: PreviewBoxRectPx;
  readonly isFocus: boolean;
}

export interface PreviewCellGeometryContext {
  readonly cell: JunctionPreviewVisibleCell;
  readonly focus: JunctionPreviewCoordinate;
  readonly form: JunctionPreviewForm;
  readonly focusWidth: number;
  readonly focusHeight: number;
  readonly sideSizePx: number;
  readonly topBottomSizePx: number;
  readonly centerLeft: number;
  readonly centerTop: number;
  readonly layoutViewportWidth: number;
  readonly resolvedViewportHeight: number;
}

export const PREVIEW_CELL_EDGE_GEOMETRY_TABLE: Readonly<
  Record<
    JunctionPreviewCellEdge,
    (ctx: PreviewCellGeometryContext) => { readonly clip: PreviewBoxRectPx; readonly pane: PreviewBoxRectPx }
  >
> = Object.freeze({
  focus: (ctx) => {
    const left = ctx.form === 'landscape'
      ? (ctx.cell.col === ctx.focus.col ? ctx.focusWidth + JUNCTION_PREVIEW_GAP_PX : 0)
      : ctx.centerLeft;
    const rect = { left, top: ctx.centerTop, width: ctx.focusWidth, height: ctx.focusHeight };
    return { clip: rect, pane: rect };
  },
  left: (ctx) => ({
    clip: { left: 0, top: ctx.centerTop, width: ctx.sideSizePx, height: ctx.focusHeight },
    pane: { left: ctx.centerLeft - ctx.focusWidth, top: ctx.centerTop, width: ctx.focusWidth, height: ctx.focusHeight },
  }),
  right: (ctx) => ({
    clip: {
      left: ctx.layoutViewportWidth - ctx.sideSizePx,
      top: ctx.centerTop,
      width: ctx.sideSizePx,
      height: ctx.focusHeight,
    },
    pane: { left: ctx.centerLeft + ctx.focusWidth, top: ctx.centerTop, width: ctx.focusWidth, height: ctx.focusHeight },
  }),
  top: (ctx) => {
    const left = ctx.form === 'landscape' ? ctx.focusWidth + JUNCTION_PREVIEW_GAP_PX : ctx.centerLeft;
    return {
      clip: { left, top: 0, width: ctx.focusWidth, height: ctx.topBottomSizePx },
      pane: { left, top: ctx.centerTop - ctx.focusHeight, width: ctx.focusWidth, height: ctx.focusHeight },
    };
  },
  bottom: (ctx) => {
    const left = ctx.form === 'landscape' ? ctx.focusWidth + JUNCTION_PREVIEW_GAP_PX : ctx.centerLeft;
    return {
      clip: {
        left,
        top: ctx.resolvedViewportHeight - ctx.topBottomSizePx,
        width: ctx.focusWidth,
        height: ctx.topBottomSizePx,
      },
      pane: { left, top: ctx.centerTop + ctx.focusHeight, width: ctx.focusWidth, height: ctx.focusHeight },
    };
  },
});

export function projectJunctionPreviewCellRects(input: {
  readonly layout: JunctionPreviewLayoutPlan;
  readonly focus: JunctionPreviewCoordinate;
  readonly layoutViewportWidth: number;
  readonly resolvedViewportHeight: number;
  readonly coordinateKey: (coord: JunctionPreviewCoordinate) => string;
}): Map<string, ProjectedPreviewCellRect> {
  const { layout, focus, layoutViewportWidth, resolvedViewportHeight, coordinateKey } = input;
  const focusWidth = layout.focusSizePx.width;
  const focusHeight = layout.focusSizePx.height;
  const sideSizePx = layout.side.sizePx;
  const topBottomSizePx = layout.topBottomSizePx;
  const centerTop = topBottomSizePx + JUNCTION_PREVIEW_GAP_PX;
  const centerLeft = layout.form === 'portrait' && layout.side.edge === 'right'
    ? 0
    : sideSizePx + JUNCTION_PREVIEW_GAP_PX;

  const cellRects = new Map<string, ProjectedPreviewCellRect>();
  for (const cell of layout.visibleCells) {
    const isFocus = cell.col === focus.col && cell.row === focus.row;
    const { clip, pane } = PREVIEW_CELL_EDGE_GEOMETRY_TABLE[cell.edge]({
      cell,
      focus,
      form: layout.form,
      focusWidth,
      focusHeight,
      sideSizePx,
      topBottomSizePx,
      centerLeft,
      centerTop,
      layoutViewportWidth,
      resolvedViewportHeight,
    });
    cellRects.set(coordinateKey(cell), { clip, pane, isFocus });
  }
  return cellRects;
}
