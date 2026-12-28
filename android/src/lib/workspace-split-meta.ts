import type { AndroidWorkspaceState } from './types';

export function buildQuadMetaFields(
  layout: AndroidWorkspaceState,
  compactedPanes: AndroidWorkspaceState['panes'],
): Partial<Pick<AndroidWorkspaceState, 'quadFlip' | 'quadMainColumns' | 'atlasPolicyOverride' | 'quadMainPaneIds'>> {
  const compactedIds = new Set(compactedPanes.map((pane) => pane.id));
  const survivingMainIds = layout.quadMainPaneIds?.filter((id) => compactedIds.has(id));
  return {
    ...(layout.quadFlip ? { quadFlip: true } : {}),
    ...(layout.quadMainColumns ? { quadMainColumns: layout.quadMainColumns } : {}),
    ...(layout.atlasPolicyOverride ? { atlasPolicyOverride: layout.atlasPolicyOverride } : {}),
    ...(survivingMainIds && survivingMainIds.length > 0 ? { quadMainPaneIds: survivingMainIds } : {}),
  };
}
