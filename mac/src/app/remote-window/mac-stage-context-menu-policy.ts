// @policy-table
import { resolveRenderedMediaContentRect } from '@zterm/shared';
import { decideWorkspaceOrdered } from '@zterm/shared/workspace/workspace-policy-wasm';

export type MacStageContextMenuAction =
  | 'ignore'
  | 'remote-passthrough'
  | 'open-local-split-menu';

export interface MacStageContextMenuRule {
  readonly isOverlayTarget?: boolean;
  readonly isShiftKey?: boolean;
  readonly hasRenderedMediaRect?: boolean;
  readonly isInsideRenderedMedia?: boolean;
  readonly action: MacStageContextMenuAction;
}

// @table:decisions object=MacStageContextMenuPolicy module=mac_stage_context_menu_policy
export const MAC_STAGE_CONTEXT_MENU_RULES: readonly MacStageContextMenuRule[] = Object.freeze([
  { isOverlayTarget: true, action: 'ignore' },
  { isShiftKey: true, action: 'ignore' },
  { hasRenderedMediaRect: true, isInsideRenderedMedia: true, action: 'remote-passthrough' },
  { hasRenderedMediaRect: true, isInsideRenderedMedia: false, action: 'open-local-split-menu' },
  { hasRenderedMediaRect: false, action: 'open-local-split-menu' },
]);

export function resolveMacStageContextMenuAction(input: {
  readonly isOverlayTarget: boolean;
  readonly isShiftKey: boolean;
  readonly hasRenderedMediaRect: boolean;
  readonly isInsideRenderedMedia: boolean;
}): MacStageContextMenuAction {
  return decideWorkspaceOrdered(MAC_STAGE_CONTEXT_MENU_RULES, {
    isOverlayTarget: input.isOverlayTarget,
    isShiftKey: input.isShiftKey,
    hasRenderedMediaRect: input.hasRenderedMediaRect,
    isInsideRenderedMedia: input.isInsideRenderedMedia,
  }).action;
}

export interface ViewportClientRect {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

export function isPointInsideRect(x: number, y: number, rect: ViewportClientRect): boolean {
  return (
    rect.width > 0
    && rect.height > 0
    && x >= rect.left
    && x <= rect.left + rect.width
    && y >= rect.top
    && y <= rect.top + rect.height
  );
}

/**
 * Resolves the exact painted video rect in viewport (clientX/clientY) coordinates.
 * In `cropped-aspect-box` mode, the clipped box itself is the visible rendered area
 * because the inner `<video>` element extends beyond the box margins.
 */
export function resolveStageRenderedMediaRect(input: {
  readonly stageMode?: string;
  readonly surfaceRect: ViewportClientRect | null;
  readonly croppedBoxRect: ViewportClientRect | null;
  readonly videoRect: ViewportClientRect | null;
  readonly videoWidth: number;
  readonly videoHeight: number;
}): ViewportClientRect | null {
  const croppedRect = input.stageMode === 'cropped-aspect-box'
    && input.croppedBoxRect
    && input.croppedBoxRect.width > 0
    && input.croppedBoxRect.height > 0
    ? input.croppedBoxRect
    : null;
  const contentRect = input.surfaceRect
    && input.videoRect
    && input.videoWidth > 0
    && input.videoHeight > 0
    ? resolveRenderedMediaContentRect(
        input.surfaceRect,
        input.videoRect,
        input.videoWidth,
        input.videoHeight,
      )
    : null;
  const renderedRect = input.surfaceRect
    && contentRect
    && contentRect.width > 0
    && contentRect.height > 0
    ? {
        left: input.surfaceRect.left + contentRect.left,
        top: input.surfaceRect.top + contentRect.top,
        width: contentRect.width,
        height: contentRect.height,
      }
    : null;
  return croppedRect ?? renderedRect ?? null;
}
