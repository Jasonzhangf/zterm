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

// @table:decisions object=PanelScreenshotAnnotationToolPolicy module=mac_panel_screenshot_editor_policy
export const SCREENSHOT_ANNOTATION_TOOL_RULES: readonly ScreenshotAnnotationToolRule[] = Object.freeze([
  {
    id: 'crop',
    label: '裁切',
    tooltip: '拖动或调整选区边界（仅限当前面板）',
    cursor: 'move',
    geometryKind: 'crop',
  },
  {
    id: 'arrow',
    label: '箭头',
    tooltip: '拖动绘制红色箭头',
    cursor: 'crosshair',
    geometryKind: 'vector',
  },
  {
    id: 'redact-brush',
    label: '涂抹遮挡',
    tooltip: '自由涂抹遮挡敏感内容',
    cursor: 'crosshair',
    geometryKind: 'polyline',
  },
  {
    id: 'redact-block',
    label: '遮挡块',
    tooltip: '拖动绘制马赛克遮挡块',
    cursor: 'crosshair',
    geometryKind: 'rect',
  },
  {
    id: 'box',
    label: '矩形框',
    tooltip: '拖动绘制红色矩形框',
    cursor: 'crosshair',
    geometryKind: 'rect',
  },
]);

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

// @table:decisions object=PanelScreenshotStatusPolicy module=mac_panel_screenshot_editor_policy
export const SCREENSHOT_STATUS_MESSAGE_RULES: readonly ScreenshotStatusMessageRule[] = Object.freeze([
  { hubStatus: 'shared', localCopied: true, remoteStatus: 'none', message: '已入全局中转站并复制' },
  { hubStatus: 'shared', localCopied: true, remoteStatus: 'synced', message: '已入全局中转站并复制（已同步远端）' },
  { hubStatus: 'shared', localCopied: true, remoteStatus: 'failed', message: '已入全局中转站并复制（远端同步失败）' },
  { hubStatus: 'shared', localCopied: false, remoteStatus: 'none', message: '已入全局中转站（本机剪贴板不可用）' },
  { hubStatus: 'shared', localCopied: false, remoteStatus: 'synced', message: '已入全局中转站并同步远端（本机剪贴板不可用）' },
  { hubStatus: 'shared', localCopied: false, remoteStatus: 'failed', message: '已入全局中转站（本机剪贴板与远端同步失败）' },
  { hubStatus: 'unavailable', localCopied: true, remoteStatus: 'none', message: '已复制到本机剪贴板（全局中转站不可用）' },
  { hubStatus: 'unavailable', localCopied: true, remoteStatus: 'synced', message: '已复制到本机剪贴板并同步远端（全局中转站不可用）' },
  { hubStatus: 'unavailable', localCopied: true, remoteStatus: 'failed', message: '已复制到本机剪贴板（全局中转站不可用，远端同步失败）' },
  { hubStatus: 'unavailable', localCopied: false, remoteStatus: 'none', message: '截图已完成，但本机剪贴板与全局中转站不可用' },
  { hubStatus: 'unavailable', localCopied: false, remoteStatus: 'synced', message: '已同步远端（本机剪贴板与全局中转站不可用）' },
  { hubStatus: 'unavailable', localCopied: false, remoteStatus: 'failed', message: '截图已完成，但复制与同步均失败' },
  { hubStatus: 'failed', localCopied: true, remoteStatus: 'none', message: '已复制到本机剪贴板（全局中转站推送失败）' },
  { hubStatus: 'failed', localCopied: true, remoteStatus: 'synced', message: '已复制到本机剪贴板并同步远端（全局中转站推送失败）' },
  { hubStatus: 'failed', localCopied: true, remoteStatus: 'failed', message: '已复制到本机剪贴板（全局中转站与远端同步均失败）' },
  { hubStatus: 'failed', localCopied: false, remoteStatus: 'none', message: '截图已完成，但复制与全局中转站推送均失败' },
  { hubStatus: 'failed', localCopied: false, remoteStatus: 'synced', message: '已同步远端（本机剪贴板与全局中转站推送失败）' },
  { hubStatus: 'failed', localCopied: false, remoteStatus: 'failed', message: '截图已完成，但复制与同步均失败' },
]);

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
  const cw = ctx.canvas.width;
  const ch = ctx.canvas.height;
  const clampedW = Math.min(iw, Math.max(0, cw - ix));
  const clampedH = Math.min(ih, Math.max(0, ch - iy));
  clampedW <= 0 || clampedH <= 0 ? undefined : (() => {
    let pixels: Uint8ClampedArray | null = null;
    try {
      pixels = ctx.getImageData(ix, iy, clampedW, clampedH).data;
    } catch {
      pixels = null;
    }

    for (let row = 0; row < clampedH; row += cellSize) {
      for (let col = 0; col < clampedW; col += cellSize) {
        const tileW = Math.min(cellSize, clampedW - col);
        const tileH = Math.min(cellSize, clampedH - row);
        pixels ? (() => {
          let r = 0;
          let g = 0;
          let b = 0;
          let count = 0;
          const data = pixels!;
          for (let py = row; py < row + tileH; py += 1) {
            for (let px = col; px < col + tileW; px += 1) {
              const idx = (py * clampedW + px) * 4;
              r += data[idx] ?? 0;
              g += data[idx + 1] ?? 0;
              b += data[idx + 2] ?? 0;
              count += 1;
            }
          }
          const avgR = Math.round(r / Math.max(1, count));
          const avgG = Math.round(g / Math.max(1, count));
          const avgB = Math.round(b / Math.max(1, count));
          ctx.fillStyle = `rgb(${avgR}, ${avgG}, ${avgB})`;
        })() : (() => {
          const idx = (Math.floor(row / cellSize) + Math.floor(col / cellSize)) % FALLBACK_MOSAIC_PALETTE.length;
          ctx.fillStyle = FALLBACK_MOSAIC_PALETTE[idx]!;
        })();
        ctx.fillRect(ix + col, iy + row, tileW, tileH);
      }
    }
  })();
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
  const len = Math.hypot(dx, dy);
  len < 1 ? undefined : (() => {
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
  })();
}

function drawBrushSmear(
  ctx: CanvasRenderingContext2D,
  points: readonly ScreenshotPoint[],
  radius: number,
  color: string,
  scale: number,
): void {
  points.length === 0 ? undefined : (() => {
    ctx.save();
    ctx.fillStyle = color;
    ctx.strokeStyle = color;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.lineWidth = Math.max(2, radius * 2);

    points.length === 1 ? (() => {
      ctx.beginPath();
      ctx.arc(points[0]!.x, points[0]!.y, Math.max(1, radius), 0, Math.PI * 2);
      ctx.fill();
    })() : (() => {
      ctx.beginPath();
      ctx.moveTo(points[0]!.x, points[0]!.y);
      for (let i = 1; i < points.length; i += 1) {
        ctx.lineTo(points[i]!.x, points[i]!.y);
      }
      ctx.stroke();
    })();

    // Paint opaque mosaic speckles along the smear so redaction reads unmistakably.
    const tileSize = Math.max(6, Math.round(8 * scale));
    for (let i = 0; i < points.length; i += 1) {
      const pt = points[i]!;
      ctx.fillStyle = FALLBACK_MOSAIC_PALETTE[i % FALLBACK_MOSAIC_PALETTE.length]!;
      ctx.fillRect(pt.x - tileSize / 2, pt.y - tileSize / 2, tileSize, tileSize);
    }
    ctx.restore();
  })();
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
  clampedCrop.width < 1 || clampedCrop.height < 1
    ? (() => {
      throw new Error('裁切区域无效或已离开面板。');
    })()
    : undefined;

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
  const ctx = canvas.getContext('2d') ?? (() => {
    throw new Error('无法创建离屏画布上下文');
  })();

  ctx.drawImage(img, sx, sy, sw, sh, 0, 0, sw, sh);

  const toCanvas = (pt: ScreenshotPoint): ScreenshotPoint => ({
    x: (pt.x - clampedCrop.left) * scaleX,
    y: (pt.y - clampedCrop.top) * scaleY,
  });

  for (const annotation of annotations) {
    annotation.kind === 'redact-block'
      ? drawMosaicBlock(
        ctx,
        (annotation.rect.left - clampedCrop.left) * scaleX,
        (annotation.rect.top - clampedCrop.top) * scaleY,
        annotation.rect.width * scaleX,
        annotation.rect.height * scaleY,
        Math.max(8, Math.round(12 * scale)),
      )
      : annotation.kind === 'redact-brush'
        ? drawBrushSmear(
          ctx,
          annotation.points.map(toCanvas),
          (annotation.radius ?? 14) * scale,
          annotation.color ?? '#0f172a',
          scale,
        )
        : annotation.kind === 'box'
          ? (() => {
            ctx.save();
            ctx.strokeStyle = annotation.color ?? '#fb5252';
            ctx.lineWidth = Math.max(2, (annotation.strokeWidth ?? 3) * scale);
            ctx.strokeRect(
              (annotation.rect.left - clampedCrop.left) * scaleX,
              (annotation.rect.top - clampedCrop.top) * scaleY,
              annotation.rect.width * scaleX,
              annotation.rect.height * scaleY,
            );
            ctx.restore();
          })()
          : drawArrowAnnotation(
            ctx,
            toCanvas(annotation.start),
            toCanvas(annotation.end),
            annotation.color ?? '#fb5252',
            Math.max(2.5, (annotation.strokeWidth ?? 3.5) * scale),
            scale,
          );
  }

  return stripPngDataUrlPrefix(canvas.toDataURL('image/png'));
}
