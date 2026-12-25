// @policy-table
import { evalNetworkWasm } from './zterm-network-wasm';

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

export function computeThumbnailCanvasDrawRect(
  params: ComputeThumbnailDrawRectParams,
): ThumbnailDrawPlan {
  return evalNetworkWasm<{ input: ComputeThumbnailDrawRectParams }, ThumbnailDrawPlan>(
    'shared_remote_window_thumbnail_projection',
    { input: params },
  );
}
