import { MAC_STAGE_CONTEXT_MENU_RULES } from './mac-stage-context-menu-policy.tables.generated';
// @policy-table
import { resolveRenderedMediaContentRect } from '@zterm/shared';
import { evalV3ChipCold } from '@zterm/shared/chips/v3-chip-wasm';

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

function evalMacOps<TRes>(req: Record<string, unknown>): TRes {
  return evalV3ChipCold<Record<string, unknown>, TRes>('mac_ops_eval', req);
}

export function resolveMacStageContextMenuAction(input: {
  readonly isOverlayTarget: boolean;
  readonly isShiftKey: boolean;
  readonly hasRenderedMediaRect: boolean;
  readonly isInsideRenderedMedia: boolean;
}): MacStageContextMenuAction {
  return evalMacOps<{ action: MacStageContextMenuAction }>({
    op: 'stage-context-menu-action',
    ...input,
  }).action;
}

export interface ViewportClientRect {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

export function isPointInsideRect(x: number, y: number, rect: ViewportClientRect): boolean {
  return evalMacOps<{ inside: boolean }>({
    op: 'is-point-inside-rect',
    x,
    y,
    rect,
  }).inside;
}

export function resolveStageRenderedMediaRect(input: {
  readonly stageMode?: string;
  readonly surfaceRect: ViewportClientRect | null;
  readonly croppedBoxRect: ViewportClientRect | null;
  readonly videoRect: ViewportClientRect | null;
  readonly videoWidth: number;
  readonly videoHeight: number;
}): ViewportClientRect | null {
  const hasCropped = input.stageMode === 'cropped-aspect-box'
    && Boolean(input.croppedBoxRect && input.croppedBoxRect.width > 0 && input.croppedBoxRect.height > 0);
  const croppedRect = (hasCropped && input.croppedBoxRect) || null;
  const hasVideo = Boolean(
    input.surfaceRect
    && input.videoRect
    && input.videoWidth > 0
    && input.videoHeight > 0,
  );
  const contentRect = (hasVideo && resolveRenderedMediaContentRect(
    input.surfaceRect!,
    input.videoRect!,
    input.videoWidth,
    input.videoHeight,
  )) || null;
  const renderedRect = (input.surfaceRect && contentRect && contentRect.width > 0 && contentRect.height > 0
    && {
      left: input.surfaceRect.left + contentRect.left,
      top: input.surfaceRect.top + contentRect.top,
      width: contentRect.width,
      height: contentRect.height,
    }) || null;
  return croppedRect ?? renderedRect ?? null;
}

export { MAC_STAGE_CONTEXT_MENU_RULES };
