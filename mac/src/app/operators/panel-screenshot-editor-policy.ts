import { SCREENSHOT_ANNOTATION_TOOL_RULES, SCREENSHOT_STATUS_MESSAGE_RULES } from './panel-screenshot-editor-policy.tables.generated';
// @policy-table
import {
  computeClipboardContentHash,
  type ClipboardHistoryItem,
} from '@zterm/shared';
import { decideWorkspaceExact } from '@zterm/shared/workspace/workspace-policy-wasm';
import type { ScreenshotRect } from '../remote-window/panel-screenshot-app-regions';
import { drawArrowAnnotation, drawBoxAnnotation, drawBrushSmear, drawMosaicBlock } from './panel-screenshot-editor-runtime';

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
