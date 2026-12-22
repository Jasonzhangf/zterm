import { evalNetworkWasm } from './zterm-network-wasm';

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
  return evalNetworkWasm<{ table: typeof THUMBNAIL_PROJECTION_RULES; input: ComputeThumbnailDrawRectParams }, ThumbnailDrawPlan>(
    'shared_remote_window_thumbnail_projection',
    { table: THUMBNAIL_PROJECTION_RULES, input: params },
  );
}
