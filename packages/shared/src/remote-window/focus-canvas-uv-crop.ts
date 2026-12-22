import { evalNetworkWasm } from './zterm-network-wasm';

export type FocusCanvasBackend = 'webgl2' | 'webgl1' | '2d';

export interface FocusCanvasBackendFacts {
  readonly webgl2Available: boolean;
  readonly webgl1Available: boolean;
  readonly contextLost: boolean;
}

// @table:decisions object=FocusCanvasBackend module=zterm_shared
const FOCUS_CANVAS_BACKEND_RULES = Object.freeze([
  { contextLost: true, webgl2Available: undefined, webgl1Available: undefined, backend: '2d' as const },
  { contextLost: false, webgl2Available: true, webgl1Available: undefined, backend: 'webgl2' as const },
  { contextLost: false, webgl2Available: false, webgl1Available: true, backend: 'webgl1' as const },
  { contextLost: false, webgl2Available: false, webgl1Available: false, backend: '2d' as const },
]);

/**
 * Pure table-driven backend selector for the focus display canvas.
 */
export function resolveFocusCanvasBackend(facts: FocusCanvasBackendFacts): FocusCanvasBackend {
  return evalNetworkWasm<{ table: typeof FOCUS_CANVAS_BACKEND_RULES; input: FocusCanvasBackendFacts }, { backend: FocusCanvasBackend }>(
    'shared_remote_window_focus_canvas_backend',
    { table: FOCUS_CANVAS_BACKEND_RULES, input: facts },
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

// @table:decisions object=AtlasFocusUvCrop module=zterm_shared
const ATLAS_FOCUS_UV_CROP_RULES = Object.freeze([
  { hasValidVideo: false, hasValidCrop: undefined, mode: 'full-frame' as const },
  { hasValidVideo: true, hasValidCrop: false, mode: 'full-frame' as const },
  { hasValidVideo: true, hasValidCrop: true, mode: 'normalized-crop' as const },
]);

const clamp = (value: number, min: number, max: number): number =>
  Math.max(min, Math.min(max, value));

/**
 * Compute a normalized GPU UV rect `{ u0, v0, u1, v1 }` clamped to `[0, 1]`.
 * Degenerate or non-finite inputs safely yield the full-frame UV rect.
 */
export function computeAtlasFocusUvCrop(params: ComputeAtlasFocusUvCropParams): FocusCanvasUvCrop {
  return evalNetworkWasm<{ table: typeof ATLAS_FOCUS_UV_CROP_RULES; input: ComputeAtlasFocusUvCropParams }, FocusCanvasUvCrop>(
    'shared_remote_window_atlas_focus_uv_crop',
    { table: ATLAS_FOCUS_UV_CROP_RULES, input: params },
  );
}
