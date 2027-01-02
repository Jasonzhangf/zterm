import type {
  DecodedCropRect,
  DecodedNormalizedCropRect,
  DecodedPixelSlotRect,
} from './decoded-frame-source-types';

function finiteOr(value: number | undefined, fallback: number): number {
  return Number.isFinite(value) ? Number(value) : fallback;
}

function clampFinite(value: number, lo: number, hi: number): number {
  const safeLo = Math.min(lo, hi);
  const safeHi = Math.max(lo, hi);
  const safeValue = Number.isFinite(value) ? value : safeLo;
  return Math.min(safeHi, Math.max(safeLo, safeValue));
}

function clampPixelCrop(
  rawSx: number,
  rawSy: number,
  rawSw: number,
  rawSh: number,
  safeW: number,
  safeH: number,
): DecodedCropRect {
  const sx = clampFinite(rawSx, 0, Math.max(0, safeW - 1));
  const sy = clampFinite(rawSy, 0, Math.max(0, safeH - 1));
  const maxSw = Math.max(1, safeW - sx);
  const maxSh = Math.max(1, safeH - sy);
  const sw = clampFinite(rawSw, 1, maxSw);
  const sh = clampFinite(rawSh, 1, maxSh);
  return { sx, sy, sw, sh };
}

function isPixelSlotRect(
  slotRect: DecodedPixelSlotRect | DecodedNormalizedCropRect | null | undefined,
): slotRect is DecodedPixelSlotRect {
  return Boolean(slotRect && 'offsetX' in slotRect);
}

function isNormalizedCropRect(
  slotRect: DecodedPixelSlotRect | DecodedNormalizedCropRect | null | undefined,
): slotRect is DecodedNormalizedCropRect {
  return Boolean(slotRect && 'nx' in slotRect);
}

export function resolveDecodedCropRect(
  drawableW: number,
  drawableH: number,
  slotRect?: DecodedPixelSlotRect | DecodedNormalizedCropRect | null,
  canvasWidth?: number,
  canvasHeight?: number,
): DecodedCropRect {
  const safeW = Math.max(0, finiteOr(drawableW, 0));
  const safeH = Math.max(0, finiteOr(drawableH, 0));
  if (safeW <= 0 || safeH <= 0) {
    return { sx: 0, sy: 0, sw: 0, sh: 0 };
  }
  if (
    isPixelSlotRect(slotRect)
    && Number.isFinite(slotRect.width) && slotRect.width > 0
    && Number.isFinite(slotRect.height) && slotRect.height > 0
  ) {
    const baseW = Math.max(1, finiteOr(canvasWidth, safeW));
    const baseH = Math.max(1, finiteOr(canvasHeight, safeH));
    const scaleX = safeW / baseW;
    const scaleY = safeH / baseH;
    return clampPixelCrop(
      finiteOr(slotRect.offsetX, 0) * scaleX,
      finiteOr(slotRect.offsetY, 0) * scaleY,
      Math.max(1, finiteOr(slotRect.width, 0) * scaleX),
      Math.max(1, finiteOr(slotRect.height, 0) * scaleY),
      safeW,
      safeH,
    );
  }
  if (
    isNormalizedCropRect(slotRect)
    && Number.isFinite(slotRect.nw) && slotRect.nw > 0
    && Number.isFinite(slotRect.nh) && slotRect.nh > 0
  ) {
    const nx = clampFinite(finiteOr(slotRect.nx, 0), 0, 1);
    const ny = clampFinite(finiteOr(slotRect.ny, 0), 0, 1);
    const nw = clampFinite(finiteOr(slotRect.nw, 0), 0, 1 - nx);
    const nh = clampFinite(finiteOr(slotRect.nh, 0), 0, 1 - ny);
    return clampPixelCrop(
      nx * safeW,
      ny * safeH,
      Math.max(1, nw * safeW),
      Math.max(1, nh * safeH),
      safeW,
      safeH,
    );
  }
  return { sx: 0, sy: 0, sw: safeW, sh: safeH };
}
