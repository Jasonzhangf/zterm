import { l0TableDecide } from '../operators/l0-primitives';

export interface StageSideGutterPolicyRow {
  readonly blocked: boolean;
  readonly hasSideRoom: boolean | undefined;
  readonly mode: 'corner-dock' | 'side-rails';
}

// @table:decisions object=ViewportZoomPan module=zterm_shared
export const STAGE_SIDE_GUTTER_RULES: readonly StageSideGutterPolicyRow[] = Object.freeze([
  { blocked: true, hasSideRoom: undefined, mode: 'corner-dock' },
  { blocked: false, hasSideRoom: false, mode: 'corner-dock' },
  { blocked: false, hasSideRoom: true, mode: 'side-rails' },
]);

export const STAGE_SIDE_GUTTER_MIN_PX = 76;
export const STAGE_SIDE_GUTTER_MIN_HEIGHT_PX = 280;
export const STAGE_SIDE_GUTTER_MARGIN_PX = 12;
export const STAGE_SIDE_GUTTER_MIN_RAIL_WIDTH_PX = 64;
export const STAGE_SIDE_GUTTER_MAX_RAIL_WIDTH_PX = 112;

export interface StageSideGutterLayout {
  readonly mode: 'corner-dock' | 'side-rails';
  readonly leftGutterPx: number;
  readonly rightGutterPx: number;
  readonly leftRailWidth: number;
  readonly rightRailWidth: number;
}

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

export function resolveStageSideGutterLayout(params: {
  readonly stageWidth: number;
  readonly stageHeight: number;
  readonly contentRect: { readonly left: number; readonly width: number } | null;
  readonly pipActive?: boolean;
  readonly immersiveFullscreen?: boolean;
  readonly controlsVisible?: boolean;
}): StageSideGutterLayout {
  const {
    stageWidth,
    stageHeight,
    contentRect,
    pipActive = false,
    immersiveFullscreen = false,
    controlsVisible = true,
  } = params;
  const blocked = pipActive || immersiveFullscreen || !controlsVisible || !contentRect || stageWidth <= 0 || stageHeight < STAGE_SIDE_GUTTER_MIN_HEIGHT_PX;
  const leftGutterPx = contentRect ? Math.max(0, Math.floor(contentRect.left)) : 0;
  const rightGutterPx = contentRect ? Math.max(0, Math.floor(stageWidth - (contentRect.left + contentRect.width))) : 0;
  const hasSideRoom = leftGutterPx >= STAGE_SIDE_GUTTER_MIN_PX && rightGutterPx >= STAGE_SIDE_GUTTER_MIN_PX;
  const decision = l0TableDecide(STAGE_SIDE_GUTTER_RULES, { blocked, hasSideRoom });
  if (decision.mode !== 'side-rails') {
    return {
      mode: 'corner-dock',
      leftGutterPx,
      rightGutterPx,
      leftRailWidth: 0,
      rightRailWidth: 0,
    };
  }
  return {
    mode: 'side-rails',
    leftGutterPx,
    rightGutterPx,
    leftRailWidth: clamp(leftGutterPx - STAGE_SIDE_GUTTER_MARGIN_PX, STAGE_SIDE_GUTTER_MIN_RAIL_WIDTH_PX, STAGE_SIDE_GUTTER_MAX_RAIL_WIDTH_PX),
    rightRailWidth: clamp(rightGutterPx - STAGE_SIDE_GUTTER_MARGIN_PX, STAGE_SIDE_GUTTER_MIN_RAIL_WIDTH_PX, STAGE_SIDE_GUTTER_MAX_RAIL_WIDTH_PX),
  };
}
