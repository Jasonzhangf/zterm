import { describe, expect, it } from 'vitest';
import {
  PREVIEW_CELL_EDGE_GEOMETRY_TABLE,
  projectJunctionPreviewCellRects,
} from './terminal-preview-cell-geometry-table';
import { resolveJunctionPreviewLayout } from './junction-preview-layout';

describe('terminal-preview-cell-geometry-table', () => {
  it('covers all 5 JunctionPreviewCellEdge keys and projects rects deterministically', () => {
    expect(Object.keys(PREVIEW_CELL_EDGE_GEOMETRY_TABLE).sort()).toEqual([
      'bottom', 'focus', 'left', 'right', 'top',
    ]);
    const layout = resolveJunctionPreviewLayout({
      viewportWidth: 390,
      viewportHeight: 780,
      fontSize: 13,
      focus: { col: 0, row: 0 },
    });
    const rects = projectJunctionPreviewCellRects({
      layout,
      focus: { col: 0, row: 0 },
      layoutViewportWidth: 390,
      resolvedViewportHeight: 780,
      coordinateKey: (c) => `${c.col},${c.row}`,
    });
    const focusCell = rects.get('0,0');
    expect(focusCell?.isFocus).toBe(true);
    expect(focusCell?.clip).toEqual(focusCell?.pane);
  });
});
