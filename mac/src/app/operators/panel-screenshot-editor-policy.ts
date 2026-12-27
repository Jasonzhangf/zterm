import { SCREENSHOT_ANNOTATION_TOOL_RULES, SCREENSHOT_STATUS_MESSAGE_RULES } from './panel-screenshot-editor-policy.tables.generated';
// @policy-table
import {
  computeClipboardContentHash,
  type ClipboardHistoryItem,
} from '@zterm/shared';
import { decideWorkspaceExact } from '@zterm/shared/workspace/workspace-policy-wasm';
import type { ScreenshotRect } from '../remote-window/panel-screenshot-app-regions';

export type ScreenshotAnnotationToolId =
  | 'crop'
  | 'arrow'
  | 'redact-brush'
  | 'redact-block'
  | 'box';

export type ScreenshotGeometryKind = 'crop' | 'vector' | 'polyline' | 'rect';

export interface ScreenshotAnnotationToolRule {
  readonly id: ScreenshotAnnotationToolId;
  readonly label: string;
  readonly tooltip: string;
  readonly cursor: 'move' | 'crosshair';
  readonly geometryKind: ScreenshotGeometryKind;
}


export function resolveScreenshotToolRule(
  toolId: ScreenshotAnnotationToolId,
): ScreenshotAnnotationToolRule {
  return decideWorkspaceExact(SCREENSHOT_ANNOTATION_TOOL_RULES, { id: toolId });
}

export interface ScreenshotPoint {
  readonly x: number;
  readonly y: number;
}

export interface ScreenshotSize {
  readonly width: number;
  readonly height: number;
}

export type ScreenshotAnnotation =
  | {
      readonly id: string;
      readonly kind: 'arrow';
      readonly start: ScreenshotPoint;
      readonly end: ScreenshotPoint;
      readonly color?: string;
      readonly strokeWidth?: number;
    }
  | {
      readonly id: string;
      readonly kind: 'redact-brush';
      readonly points: readonly ScreenshotPoint[];
      readonly radius?: number;
      readonly color?: string;
    }
  | {
      readonly id: string;
      readonly kind: 'redact-block';
      readonly rect: ScreenshotRect;
    }
  | {
      readonly id: string;
      readonly kind: 'box';
      readonly rect: ScreenshotRect;
      readonly color?: string;
      readonly strokeWidth?: number;
    };

export type ScreenshotHubPushStatus = 'shared' | 'unavailable' | 'failed';
export type ScreenshotRemoteSyncStatus = 'synced' | 'failed' | 'none';

export interface ScreenshotStatusMessageRule {
  readonly hubStatus: ScreenshotHubPushStatus;
  readonly localCopied: boolean;
  readonly remoteStatus: ScreenshotRemoteSyncStatus;
  readonly message: string;
}


export function resolveScreenshotStatusMessage(outcome: {
  readonly hubStatus: ScreenshotHubPushStatus;
  readonly localCopied: boolean;
  readonly remoteStatus: ScreenshotRemoteSyncStatus;
}): string {
  return decideWorkspaceExact(SCREENSHOT_STATUS_MESSAGE_RULES, {
    hubStatus: outcome.hubStatus,
    localCopied: outcome.localCopied,
    remoteStatus: outcome.remoteStatus,
  }).message;
}

export function clampScalar(value: number, min: number, max: number): number {
  const safeMax = Math.max(min, max);
  return Math.min(Math.max(value, min), safeMax);
}

export function clampPointToRect(pt: ScreenshotPoint, rect: ScreenshotRect): ScreenshotPoint {
  const safeWidth = Math.max(0, rect.width);
  const safeHeight = Math.max(0, rect.height);
  return {
    x: clampScalar(pt.x, rect.left, rect.left + safeWidth),
    y: clampScalar(pt.y, rect.top, rect.top + safeHeight),
  };
}

export function clampRectToBounds(rect: ScreenshotRect, bounds: ScreenshotRect): ScreenshotRect {
  const maxX = bounds.left + Math.max(0, bounds.width);
  const maxY = bounds.top + Math.max(0, bounds.height);
  const left = clampScalar(rect.left, bounds.left, maxX);
  const top = clampScalar(rect.top, bounds.top, maxY);
  const right = clampScalar(rect.left + Math.max(0, rect.width), left, maxX);
  const bottom = clampScalar(rect.top + Math.max(0, rect.height), top, maxY);
  return {
    left,
    top,
    width: Math.max(0, right - left),
    height: Math.max(0, bottom - top),
  };
}

export function normalizeRectBetween(
  a: ScreenshotPoint,
  b: ScreenshotPoint,
  bounds: ScreenshotRect,
): ScreenshotRect {
  const pa = clampPointToRect(a, bounds);
  const pb = clampPointToRect(b, bounds);
  return {
    left: Math.min(pa.x, pb.x),
    top: Math.min(pa.y, pb.y),
    width: Math.abs(pa.x - pb.x),
    height: Math.abs(pa.y - pb.y),
  };
}

export interface SharedScreenshotItem extends ClipboardHistoryItem {
  readonly kind: 'image';
  readonly imagePngBase64: string;
  readonly shared: true;
  readonly signature: string;
  readonly label: string;
}

export interface SharedScreenshotMeta {
  readonly entryId?: string;
  readonly sourceDevice?: string;
  readonly label?: string;
  readonly nowMs?: number;
}

const PNG_DATA_URL_PREFIX = 'data:image/png;base64,';

export function stripPngDataUrlPrefix(input: string): string {
  const trimmed = input.trim();
  return trimmed.startsWith(PNG_DATA_URL_PREFIX)
    ? trimmed.slice(PNG_DATA_URL_PREFIX.length)
    : trimmed;
}

export function toPngDataUrl(input: string): string {
  const trimmed = input.trim();
  return trimmed.startsWith('data:') ? trimmed : `${PNG_DATA_URL_PREFIX}${trimmed}`;
}

export function buildSharedScreenshotItem(
  pngBase64: string,
  meta: SharedScreenshotMeta = {},
): SharedScreenshotItem {
  const cleanBase64 = stripPngDataUrlPrefix(pngBase64);
  const nowMs = meta.nowMs ?? Date.now();
  const signature = `img:${cleanBase64.length}:${cleanBase64.slice(0, 64)}`;
  const entryId = meta.entryId || `shot-${nowMs.toString(36)}-${cleanBase64.slice(0, 6).replace(/[^a-zA-Z0-9]/g, 'x') || 'img'}`;
  const contentHash = computeClipboardContentHash('image', undefined, cleanBase64);
  return {
    entryId,
    kind: 'image',
    imagePngBase64: cleanBase64,
    contentHash,
    sourceDevice: meta.sourceDevice ?? '',
    createdAt: new Date(nowMs).toISOString(),
    updatedAtMs: nowMs,
    shared: true,
    signature,
    label: meta.label?.trim() || '面板截图',
  };
}

const FALLBACK_MOSAIC_PALETTE = Object.freeze(['#1e293b', '#334155', '#0f172a', '#475569']);

function computeTileAverageFillStyle(
  pixels: Uint8ClampedArray | null,
  row: number,
  col: number,
  tileW: number,
  tileH: number,
  clampedW: number,
  cellSize: number,
): string {
  const sampleAverage = (data: Uint8ClampedArray): string => {
    let r = 0;
    let g = 0;
    let b = 0;
    let count = 0;
    for (let py = row; py < row + tileH; py += 1) for (let px = col; px < col + tileW; px += 1) {
      const idx = (py * clampedW + px) * 4;
      r += data[idx] ?? 0;
      g += data[idx + 1] ?? 0;
      b += data[idx + 2] ?? 0;
      count += 1;
    }
    const avgR = Math.round(r / Math.max(1, count));
    const avgG = Math.round(g / Math.max(1, count));
    const avgB = Math.round(b / Math.max(1, count));
    return 'rgb(' + String(avgR) + ', ' + String(avgG) + ', ' + String(avgB) + ')';
  };
  const fallbackIdx = (Math.floor(row / cellSize) + Math.floor(col / cellSize)) % FALLBACK_MOSAIC_PALETTE.length;
  return pixels ? sampleAverage(pixels) : FALLBACK_MOSAIC_PALETTE[fallbackIdx]!;
}

function paintMosaicRegion(
  ctx: CanvasRenderingContext2D,
  ix: number,
  iy: number,
  clampedW: number,
  clampedH: number,
  cellSize: number,
): void {
  let pixels: Uint8ClampedArray | null = null;
  try {
    pixels = ctx.getImageData(ix, iy, clampedW, clampedH).data;
  } catch {
    pixels = null;
  }
  for (let row = 0; row < clampedH; row += cellSize) for (let col = 0; col < clampedW; col += cellSize) {
    const tileW = Math.min(cellSize, clampedW - col);
    const tileH = Math.min(cellSize, clampedH - row);
    ctx.fillStyle = computeTileAverageFillStyle(pixels, row, col, tileW, tileH, clampedW, cellSize);
    ctx.fillRect(ix + col, iy + row, tileW, tileH);
  }
}

function drawMosaicBlock(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  cellSize: number,
): void {
  const ix = Math.max(0, Math.floor(x));
  const iy = Math.max(0, Math.floor(y));
  const iw = Math.max(1, Math.ceil(w));
  const ih = Math.max(1, Math.ceil(h));
  const clampedW = Math.min(iw, Math.max(0, ctx.canvas.width - ix));
  const clampedH = Math.min(ih, Math.max(0, ctx.canvas.height - iy));
  const paint = clampedW > 0 && clampedH > 0
    ? () => paintMosaicRegion(ctx, ix, iy, clampedW, clampedH, cellSize)
    : () => undefined;
  paint();
}

function paintArrowShape(
  ctx: CanvasRenderingContext2D,
  start: ScreenshotPoint,
  end: ScreenshotPoint,
  color: string,
  lineWidth: number,
  scale: number,
  dx: number,
  dy: number,
): void {
  const angle = Math.atan2(dy, dx);
  const headLength = Math.max(12 * scale, lineWidth * 4.2);
  const headWidth = headLength * 0.62;
  const shaftEndX = end.x - Math.cos(angle) * (headLength * 0.65);
  const shaftEndY = end.y - Math.sin(angle) * (headLength * 0.65);
  ctx.save();
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = lineWidth;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(start.x, start.y);
  ctx.lineTo(shaftEndX, shaftEndY);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(end.x, end.y);
  ctx.lineTo(
    end.x - headLength * Math.cos(angle) + headWidth * Math.sin(angle),
    end.y - headLength * Math.sin(angle) - headWidth * Math.cos(angle),
  );
  ctx.lineTo(
    end.x - headLength * Math.cos(angle) - headWidth * Math.sin(angle),
    end.y - headLength * Math.sin(angle) + headWidth * Math.cos(angle),
  );
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

function drawArrowAnnotation(
  ctx: CanvasRenderingContext2D,
  start: ScreenshotPoint,
  end: ScreenshotPoint,
  color: string,
  lineWidth: number,
  scale: number,
): void {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const draw = Math.hypot(dx, dy) >= 1
    ? () => paintArrowShape(ctx, start, end, color, lineWidth, scale, dx, dy)
    : () => undefined;
  draw();
}

function paintBrushStroke(
  ctx: CanvasRenderingContext2D,
  points: readonly ScreenshotPoint[],
  radius: number,
  color: string,
  scale: number,
): void {
  ctx.save();
  ctx.fillStyle = color;
  ctx.strokeStyle = color;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.lineWidth = Math.max(2, radius * 2);
  const drawDot = () => {
    ctx.beginPath();
    ctx.arc(points[0]!.x, points[0]!.y, Math.max(1, radius), 0, Math.PI * 2);
    ctx.fill();
  };
  const drawPath = () => {
    ctx.beginPath();
    ctx.moveTo(points[0]!.x, points[0]!.y);
    points.slice(1).forEach((pt) => ctx.lineTo(pt.x, pt.y));
    ctx.stroke();
  };
  const drawMain = points.length === 1 ? drawDot : drawPath;
  drawMain();
  const tileSize = Math.max(6, Math.round(8 * scale));
  points.forEach((pt, i) => {
    ctx.fillStyle = FALLBACK_MOSAIC_PALETTE[i % FALLBACK_MOSAIC_PALETTE.length]!;
    ctx.fillRect(pt.x - tileSize / 2, pt.y - tileSize / 2, tileSize, tileSize);
  });
  ctx.restore();
}

function drawBrushSmear(
  ctx: CanvasRenderingContext2D,
  points: readonly ScreenshotPoint[],
  radius: number,
  color: string,
  scale: number,
): void {
  const draw = points.length > 0
    ? () => paintBrushStroke(ctx, points, radius, color, scale)
    : () => undefined;
  draw();
}

function drawBoxAnnotation(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  color: string,
  lineWidth: number,
): void {
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = lineWidth;
  ctx.strokeRect(x, y, w, h);
  ctx.restore();
}

function failScreenshot(message: string): never {
  throw new Error(message);
}

export async function compositeScreenshotAnnotations(
  imageDataUrl: string,
  containerSize: ScreenshotSize,
  cropRect: ScreenshotRect,
  annotations: readonly ScreenshotAnnotation[],
): Promise<string> {
  const safeContainer: ScreenshotRect = {
    left: 0,
    top: 0,
    width: Math.max(1, containerSize.width),
    height: Math.max(1, containerSize.height),
  };
  const clampedCrop = clampRectToBounds(cropRect, safeContainer);
  const ensureCropValid = clampedCrop.width < 1 || clampedCrop.height < 1
    ? () => failScreenshot('裁切区域无效或已离开面板。')
    : () => undefined;
  ensureCropValid();

  const img = new Image();
  await new Promise<void>((resolve, reject) => {
    img.onload = () => resolve();
    img.onerror = () => reject(new Error('无法加载截图图像进行合成'));
    img.src = toPngDataUrl(imageDataUrl);
  });

  const naturalW = img.naturalWidth || Math.round(safeContainer.width);
  const naturalH = img.naturalHeight || Math.round(safeContainer.height);
  const scaleX = naturalW / safeContainer.width;
  const scaleY = naturalH / safeContainer.height;
  const scale = (scaleX + scaleY) / 2;
  const sx = Math.max(0, Math.round(clampedCrop.left * scaleX));
  const sy = Math.max(0, Math.round(clampedCrop.top * scaleY));
  const sw = Math.max(1, Math.min(naturalW - sx, Math.round(clampedCrop.width * scaleX)));
  const sh = Math.max(1, Math.min(naturalH - sy, Math.round(clampedCrop.height * scaleY)));

  const canvas = document.createElement('canvas');
  canvas.width = sw;
  canvas.height = sh;
  const ctx = canvas.getContext('2d') ?? failScreenshot('无法创建离屏画布上下文');

  ctx.drawImage(img, sx, sy, sw, sh, 0, 0, sw, sh);

  const toCanvas = (pt: ScreenshotPoint): ScreenshotPoint => ({
    x: (pt.x - clampedCrop.left) * scaleX,
    y: (pt.y - clampedCrop.top) * scaleY,
  });

  annotations.forEach((annotation) => {
    const drawAnnotation = annotation.kind === 'redact-block'
      ? () => drawMosaicBlock(
          ctx,
          (annotation.rect.left - clampedCrop.left) * scaleX,
          (annotation.rect.top - clampedCrop.top) * scaleY,
          annotation.rect.width * scaleX,
          annotation.rect.height * scaleY,
          Math.max(8, Math.round(12 * scale)),
        )
      : annotation.kind === 'redact-brush'
        ? () => drawBrushSmear(
            ctx,
            annotation.points.map(toCanvas),
            (annotation.radius ?? 14) * scale,
            annotation.color ?? '#0f172a',
            scale,
          )
        : annotation.kind === 'box'
          ? () => drawBoxAnnotation(
              ctx,
              (annotation.rect.left - clampedCrop.left) * scaleX,
              (annotation.rect.top - clampedCrop.top) * scaleY,
              annotation.rect.width * scaleX,
              annotation.rect.height * scaleY,
              annotation.color ?? '#fb5252',
              Math.max(2, (annotation.strokeWidth ?? 3) * scale),
            )
          : () => drawArrowAnnotation(
              ctx,
              toCanvas(annotation.start),
              toCanvas(annotation.end),
              annotation.color ?? '#fb5252',
              Math.max(2.5, (annotation.strokeWidth ?? 3.5) * scale),
              scale,
            );
    drawAnnotation();
  });

  return stripPngDataUrlPrefix(canvas.toDataURL('image/png'));
}

export { SCREENSHOT_ANNOTATION_TOOL_RULES, SCREENSHOT_STATUS_MESSAGE_RULES };
