import { l0TableDecide } from '../operators/l0-primitives';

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
  return l0TableDecide(FOCUS_CANVAS_BACKEND_RULES, {
    contextLost: Boolean(facts.contextLost),
    webgl2Available: Boolean(facts.webgl2Available),
    webgl1Available: Boolean(facts.webgl1Available),
  }).backend;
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
export function computeAtlasFocusUvCrop(
  params: ComputeAtlasFocusUvCropParams,
): FocusCanvasUvCrop {
  const { videoWidth, videoHeight, cropX, cropY, cropW, cropH } = params;
  const hasValidVideo =
    Number.isFinite(videoWidth) && videoWidth > 0
    && Number.isFinite(videoHeight) && videoHeight > 0;
  const hasValidCrop =
    Number.isFinite(cropX) && Number.isFinite(cropY)
    && Number.isFinite(cropW) && cropW > 0
    && Number.isFinite(cropH) && cropH > 0;

  const decision = l0TableDecide(ATLAS_FOCUS_UV_CROP_RULES, {
    hasValidVideo,
    hasValidCrop,
  });

  if (decision.mode === 'full-frame') {
    return { u0: 0, v0: 0, u1: 1, v1: 1 };
  }

  const u0 = clamp(cropX / videoWidth, 0, 1);
  const v0 = clamp(cropY / videoHeight, 0, 1);
  const u1 = clamp((cropX + cropW) / videoWidth, u0, 1);
  const v1 = clamp((cropY + cropH) / videoHeight, v0, 1);
  return { u0, v0, u1, v1 };
}
