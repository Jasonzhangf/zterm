// Runtime canvas drawing helpers for screenshot annotations; tool/status decisions live in panel-screenshot-editor-policy.ts.
import type { ScreenshotPoint } from './panel-screenshot-editor-policy';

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

export function drawMosaicBlock(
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

export function drawArrowAnnotation(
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

export function drawBrushSmear(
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

export function drawBoxAnnotation(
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

