// @policy-table
import { createStorageSchemaTable } from '@zterm/shared';

export type RemoteWindowFontScalePreset = 'small' | 'medium' | 'large';

export interface UnifiedStreamCanvasProfile {
  preset: RemoteWindowFontScalePreset;
  label: string;
  /** Fixed H.264/HEVC encoder & WebRTC canvas resolution (16px aligned). */
  canvasWidth: number;
  canvasHeight: number;
  /** Target remote APP window logical size matching client viewport aspect ratio. */
  logicalWindowWidth: number;
  logicalWindowHeight: number;
  /** Ratio of logical window size to client CSS viewport. */
  windowScale: number;
}

const FONT_SCALE_STORAGE_KEY = 'zterm:remote-window-font-scale:v1';

// Decoupled 3-layer geometry contract:
// 1. Transport canvas resolution is FIXED (1920 long edge matching viewport aspect ratio)
//    across all font presets so changing font size never recreates the encoder or renegotiates.
// 2. Source host window size preserves the client viewport aspect ratio (铺满对齐) and scales
//    by exact 1:1 (大) / 1.5:1 (中) / 2:1 (小) above macOS Electron minimum width (960px).
// 3. Client render viewport displays the fixed-resolution stream 1:1 without distortion.
const FIXED_TRANSPORT_LONG_EDGE_PX = 1920;
const MIN_HOST_WINDOW_BASELINE_W = 960;

export const REMOTE_WINDOW_FONT_SCALE_PRESET_SPEC_TABLE: Readonly<
  Record<RemoteWindowFontScalePreset, { readonly label: string; readonly windowScale: number; readonly targetLongEdgePx: number }>
> = Object.freeze({
  large: { label: '大', windowScale: 1.0, targetLongEdgePx: FIXED_TRANSPORT_LONG_EDGE_PX },
  medium: { label: '中', windowScale: 1.5, targetLongEdgePx: FIXED_TRANSPORT_LONG_EDGE_PX },
  small: { label: '小', windowScale: 2.0, targetLongEdgePx: FIXED_TRANSPORT_LONG_EDGE_PX },
});

export const REMOTE_WINDOW_FONT_SCALE_PRESETS: readonly {
  key: RemoteWindowFontScalePreset;
  label: string;
}[] = [
  { key: 'small', label: '小' },
  { key: 'medium', label: '中' },
  { key: 'large', label: '大' },
];

export const REMOTE_WINDOW_FONT_SCALE_STORAGE_TABLE = createStorageSchemaTable({
  preset: {
    kind: 'enum',
    key: FONT_SCALE_STORAGE_KEY,
    fallback: 'medium' as RemoteWindowFontScalePreset,
    allowed: ['small', 'medium', 'large'] as const,
  },
});

function roundTo16(value: number, min: number, max: number): number {
  const clamped = Math.max(min, Math.min(max, value));
  return Math.max(min, Math.round(clamped / 16) * 16);
}

export function readRemoteWindowFontScalePreset(): RemoteWindowFontScalePreset {
  return REMOTE_WINDOW_FONT_SCALE_STORAGE_TABLE.preset.read();
}

export function writeRemoteWindowFontScalePreset(preset: RemoteWindowFontScalePreset): void {
  REMOTE_WINDOW_FONT_SCALE_STORAGE_TABLE.preset.write(preset);
}

export function resolveUnifiedStreamCanvasProfile(options: {
  viewportWidthCss: number;
  viewportHeightCss: number;
  preset: RemoteWindowFontScalePreset;
  displayBounds?: { width: number; height: number } | null;
}): UnifiedStreamCanvasProfile {
  const spec = REMOTE_WINDOW_FONT_SCALE_PRESET_SPEC_TABLE[options.preset] ?? REMOTE_WINDOW_FONT_SCALE_PRESET_SPEC_TABLE.medium;
  const vpW = Math.max(240, Number.isFinite(options.viewportWidthCss) ? options.viewportWidthCss : 412);
  const vpH = Math.max(240, Number.isFinite(options.viewportHeightCss) ? options.viewportHeightCss : 860);
  const aspect = Math.max(0.35, Math.min(3.0, vpW / vpH));

  const longEdge = roundTo16(spec.targetLongEdgePx, 320, 2560);
  const canvasW = aspect >= 1 ? longEdge : roundTo16(longEdge * aspect, 240, 2560);
  const canvasH = aspect >= 1 ? roundTo16(canvasW / aspect, 240, 2560) : longEdge;

  const maxWinW = options.displayBounds && options.displayBounds.width > 400
    ? Math.max(400, Math.floor(options.displayBounds.width - 32))
    : 3808;
  const maxWinH = options.displayBounds && options.displayBounds.height > 400
    ? Math.max(400, Math.floor(options.displayBounds.height - 72))
    : 2088;

  const baseW = Math.max(vpW, MIN_HOST_WINDOW_BASELINE_W);
  let logicalW = Math.round(baseW * spec.windowScale);
  let logicalH = Math.round(logicalW / aspect);
  ((logicalW > maxWinW) ? (() => {
    logicalW = maxWinW;
    logicalH = Math.round(logicalW / aspect);
  })() : undefined);
  ((logicalH > maxWinH) ? (() => {
    logicalH = maxWinH;
    logicalW = Math.round(logicalH * aspect);
  })() : undefined);

  return {
    preset: options.preset,
    label: spec.label,
    canvasWidth: canvasW,
    canvasHeight: canvasH,
    logicalWindowWidth: Math.max(360, logicalW),
    logicalWindowHeight: Math.max(320, logicalH),
    windowScale: spec.windowScale,
  };
}

export function buildFontScaleWindowResizeEvent(options: {
  streamId: string;
  targetId: string;
  preset: RemoteWindowFontScalePreset;
  viewportSize: { width: number; height: number } | null;
  displayBounds?: { width: number; height: number } | null;
}) {
  const vp = options.viewportSize ?? {
    width: typeof window !== 'undefined' ? window.innerWidth : 412,
    height: typeof window !== 'undefined' ? window.innerHeight : 860,
  };
  const profile = resolveUnifiedStreamCanvasProfile({
    viewportWidthCss: vp.width,
    viewportHeightCss: vp.height,
    preset: options.preset,
    displayBounds: options.displayBounds ?? null,
  });
  return {
    streamId: options.streamId,
    targetId: options.targetId,
    event: {
      kind: 'window-resize' as const,
      width: profile.logicalWindowWidth,
      height: profile.logicalWindowHeight,
    },
  };
}
