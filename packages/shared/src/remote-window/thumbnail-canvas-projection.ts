import { l0TableDecide } from '../operators/l0-primitives';

export interface ThumbnailProjectionFacts {
  readonly hasValidSource: boolean;
  readonly hasValidContainer: boolean;
  readonly slotWithinLayout: boolean;
  readonly isAtlas: boolean;
}

// @table:decisions object=ThumbnailCanvasProjection module=zterm_shared
const THUMBNAIL_PROJECTION_RULES = Object.freeze([
  { hasValidSource: false, hasValidContainer: undefined, slotWithinLayout: undefined, isAtlas: undefined, action: 'skip' as const },
  { hasValidSource: true, hasValidContainer: false, slotWithinLayout: undefined, isAtlas: undefined, action: 'skip' as const },
  { hasValidSource: true, hasValidContainer: true, slotWithinLayout: false, isAtlas: true, action: 'skip' as const },
  { hasValidSource: true, hasValidContainer: true, slotWithinLayout: false, isAtlas: false, action: 'draw-contain-cleared' as const },
  { hasValidSource: true, hasValidContainer: true, slotWithinLayout: true, isAtlas: undefined, action: 'draw-contain-cleared' as const },
]);

export interface ComputeThumbnailDrawRectParams {
  readonly videoWidth: number;
  readonly videoHeight: number;
  readonly layoutWidth: number;
  readonly layoutHeight: number;
  readonly slotOffsetX: number;
  readonly slotOffsetY: number;
  readonly slotWidth: number;
  readonly slotHeight: number;
  readonly containerWidth: number;
  readonly containerHeight: number;
  readonly devicePixelRatio?: number;
  readonly isAtlas: boolean;
}

export type ThumbnailDrawPlan =
  | { readonly action: 'skip' }
  | {
      readonly action: 'draw-contain-cleared';
      readonly canvasWidth: number;
      readonly canvasHeight: number;
      readonly sx: number;
      readonly sy: number;
      readonly sw: number;
      readonly sh: number;
      readonly dx: number;
      readonly dy: number;
      readonly dw: number;
      readonly dh: number;
    };

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

export function computeThumbnailCanvasDrawRect(
  params: ComputeThumbnailDrawRectParams,
): ThumbnailDrawPlan {
  const {
    videoWidth,
    videoHeight,
    layoutWidth,
    layoutHeight,
    slotOffsetX,
    slotOffsetY,
    slotWidth,
    slotHeight,
    containerWidth,
    containerHeight,
    devicePixelRatio = 1,
    isAtlas,
  } = params;

  const hasValidSource =
    Number.isFinite(videoWidth) && videoWidth > 0
    && Number.isFinite(videoHeight) && videoHeight > 0
    && Number.isFinite(layoutWidth) && layoutWidth > 0
    && Number.isFinite(layoutHeight) && layoutHeight > 0
    && Number.isFinite(slotWidth) && slotWidth > 0
    && Number.isFinite(slotHeight) && slotHeight > 0;
  const hasValidContainer =
    Number.isFinite(containerWidth) && containerWidth > 0
    && Number.isFinite(containerHeight) && containerHeight > 0;

  // Reject out-of-range atlas slots so transient layout updates cannot crop across tiles.
  // Note: atlas layouts may use normalized 10000x10000 coordinates regardless of video aspect ratio.
  const slotWithinLayout = hasValidSource
    && slotOffsetX >= 0
    && slotOffsetY >= 0
    && slotOffsetX + slotWidth <= layoutWidth + 1
    && slotOffsetY + slotHeight <= layoutHeight + 1;

  const decision = l0TableDecide(THUMBNAIL_PROJECTION_RULES, {
    hasValidSource,
    hasValidContainer,
    slotWithinLayout,
    isAtlas,
  });

  if (decision.action === 'skip') {
    return { action: 'skip' };
  }

  const scaleX = videoWidth / layoutWidth;
  const scaleY = videoHeight / layoutHeight;
  const maxX = Math.max(0, Math.floor(videoWidth) - 1);
  const maxY = Math.max(0, Math.floor(videoHeight) - 1);
  const sx = clamp(Math.floor(slotOffsetX * scaleX), 0, maxX);
  const sy = clamp(Math.floor(slotOffsetY * scaleY), 0, maxY);
  const sw = clamp(Math.round(slotWidth * scaleX), 1, Math.max(1, Math.floor(videoWidth) - sx));
  const sh = clamp(Math.round(slotHeight * scaleY), 1, Math.max(1, Math.floor(videoHeight) - sy));

  const dpr = clamp(Number.isFinite(devicePixelRatio) ? devicePixelRatio : 1, 1, 2);
  const canvasWidth = clamp(Math.round(containerWidth * dpr), 1, 640);
  const canvasHeight = clamp(Math.round(containerHeight * dpr), 1, 640);

  const sourceAspect = sw / Math.max(1, sh);
  const containerAspect = canvasWidth / Math.max(1, canvasHeight);
  const aspectDelta = Math.abs(sourceAspect - containerAspect) / Math.max(sourceAspect, containerAspect);
  if (aspectDelta <= 0.08) {
    return {
      action: 'draw-contain-cleared',
      canvasWidth,
      canvasHeight,
      sx,
      sy,
      sw,
      sh,
      dx: 0,
      dy: 0,
      dw: canvasWidth,
      dh: canvasHeight,
    };
  }
  const fitScale = Math.min(canvasWidth / sw, canvasHeight / sh);
  const dw = Math.max(1, Math.round(sw * fitScale));
  const dh = Math.max(1, Math.round(sh * fitScale));
  const dx = Math.round((canvasWidth - dw) / 2);
  const dy = Math.round((canvasHeight - dh) / 2);

  return {
    action: 'draw-contain-cleared',
    canvasWidth,
    canvasHeight,
    sx,
    sy,
    sw,
    sh,
    dx,
    dy,
    dw,
    dh,
  };
}
