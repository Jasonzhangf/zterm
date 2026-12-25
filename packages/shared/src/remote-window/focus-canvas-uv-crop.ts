// @policy-table
import { evalNetworkWasm } from './zterm-network-wasm';

export type FocusCanvasBackend = 'webgl2' | 'webgl1' | '2d';

export interface FocusCanvasBackendFacts {
  readonly webgl2Available: boolean;
  readonly webgl1Available: boolean;
  readonly contextLost: boolean;
}

/**
 * Pure table-driven backend selector for the focus display canvas.
 */
export function resolveFocusCanvasBackend(facts: FocusCanvasBackendFacts): FocusCanvasBackend {
  return evalNetworkWasm<{ input: FocusCanvasBackendFacts }, { backend: FocusCanvasBackend }>(
    'shared_remote_window_focus_canvas_backend',
    { input: facts },
  ).backend;
}

export interface ComputeAtlasFocusUvCropParams {
  readonly videoWidth: number;
  readonly videoHeight: number;
  readonly cropX: number;
  readonly cropY: number;
  readonly cropW: number;
  readonly cropH: number;
}

export interface FocusCanvasUvCrop {
  readonly u0: number;
  readonly v0: number;
  readonly u1: number;
  readonly v1: number;
}

/**
 * Compute a normalized GPU UV rect `{ u0, v0, u1, v1 }` clamped to `[0, 1]`.
 * Degenerate or non-finite inputs safely yield the full-frame UV rect.
 */
export function computeAtlasFocusUvCrop(params: ComputeAtlasFocusUvCropParams): FocusCanvasUvCrop {
  return evalNetworkWasm<{ input: ComputeAtlasFocusUvCropParams }, FocusCanvasUvCrop>(
    'shared_remote_window_atlas_focus_uv_crop',
    { input: params },
  );
}
