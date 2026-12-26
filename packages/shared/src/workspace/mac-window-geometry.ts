export interface MacWindowRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

const DEFAULT_ADAPTIVE_ASPECT = 16 / 10;
const MIN_ADAPTIVE_WIDTH = 520;
const MIN_ADAPTIVE_HEIGHT = 400;

function normalizeTargetAspect(raw: number | undefined): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) {
    return DEFAULT_ADAPTIVE_ASPECT;
  }
  return Math.max(0.35, Math.min(3.5, raw));
}

function clampRectIntoWorkArea(
  rect: MacWindowRect,
  workArea: MacWindowRect,
): MacWindowRect {
  const maxW = Math.max(1, Math.round(workArea.width));
  const maxH = Math.max(1, Math.round(workArea.height));
  const width = Math.max(Math.min(MIN_ADAPTIVE_WIDTH, maxW), Math.min(maxW, Math.round(rect.width)));
  const height = Math.max(Math.min(MIN_ADAPTIVE_HEIGHT, maxH), Math.min(maxH, Math.round(rect.height)));
  const minX = Math.round(workArea.x);
  const minY = Math.round(workArea.y);
  const maxX = minX + Math.max(0, maxW - width);
  const maxY = minY + Math.max(0, maxH - height);
  return {
    x: Math.max(minX, Math.min(maxX, Math.round(rect.x))),
    y: Math.max(minY, Math.min(maxY, Math.round(rect.y))),
    width,
    height,
  };
}

export function computeMacHalfScreenBounds(
  workArea: MacWindowRect,
  side: 'left' | 'right',
): MacWindowRect {
  const halfWidth = Math.max(1, Math.floor(workArea.width / 2));
  const width = side === 'right' ? Math.max(1, Math.round(workArea.width) - halfWidth) : halfWidth;
  const x = side === 'left' ? Math.round(workArea.x) : Math.round(workArea.x) + halfWidth;
  return {
    x,
    y: Math.round(workArea.y),
    width,
    height: Math.max(1, Math.round(workArea.height)),
  };
}

export function computeMacTargetAdaptiveWindowBounds(params: {
  workArea: MacWindowRect;
  targetCount: number;
  targetAspects: readonly number[];
  targetNaturalSizes?: readonly { readonly width: number; readonly height: number }[];
  currentBounds?: MacWindowRect;
}): MacWindowRect {
  const { workArea, currentBounds } = params;
  const count = Math.max(1, Math.min(16, Math.round(params.targetCount || params.targetAspects.length || 1)));
  const aspects: number[] = [];
  for (let i = 0; i < count; i += 1) {
    aspects.push(normalizeTargetAspect(params.targetAspects[i]));
  }
  const maxW = Math.max(1, workArea.width);
  const maxH = Math.max(1, workArea.height);
  const chromeHeight = 68;

  let rawWidth: number;
  let rawHeight: number;

  if (count === 1) {
    const aspect = aspects[0]!;
    if (aspect < 0.95) {
      rawHeight = maxH * 0.92;
      const contentH = Math.max(240, rawHeight - chromeHeight);
      const naturalW = contentH * aspect;
      rawWidth = Math.max(maxW * 0.48, Math.min(maxW * 0.56, naturalW));
    } else {
      rawWidth = maxW * 0.78;
      const naturalH = rawWidth / aspect + chromeHeight;
      rawHeight = Math.max(maxH * 0.62, Math.min(maxH * 0.94, naturalH));
    }
    const natural = params.targetNaturalSizes?.[0];
    if (
      natural
      && Number.isFinite(natural.width)
      && Number.isFinite(natural.height)
      && natural.width > 0
      && natural.height > 0
    ) {
      rawWidth = Math.min(rawWidth, natural.width);
      rawHeight = Math.min(rawHeight, natural.height + chromeHeight);
    }
  } else if (count === 2) {
    const a0 = aspects[0]!;
    const a1 = aspects[1]!;
    const bothPortrait = a0 < 0.95 && a1 < 0.95;
    const avgAspect = (a0 + a1) / 2;
    if (bothPortrait) {
      rawWidth = maxW * 0.68;
      const halfW = rawWidth / 2;
      rawHeight = Math.max(maxH * 0.76, Math.min(maxH * 0.96, halfW / avgAspect + chromeHeight));
    } else {
      const combinedAspect = a0 + a1;
      const fitW = Math.min(maxW * 0.92, Math.max(maxW * 0.66, (maxH * 0.78 - chromeHeight) * combinedAspect));
      rawWidth = fitW;
      rawHeight = Math.max(maxH * 0.56, Math.min(maxH * 0.88, fitW / combinedAspect + chromeHeight));
    }
  } else {
    const cols = Math.ceil(Math.sqrt(count));
    const rows = Math.ceil(count / cols);
    const avgAspect = aspects.reduce((sum, v) => sum + v, 0) / aspects.length;
    const gridAspect = (cols * avgAspect) / rows;
    if (gridAspect >= maxW / maxH) {
      rawWidth = maxW * 0.94;
      rawHeight = Math.max(maxH * 0.6, Math.min(maxH * 0.94, rawWidth / gridAspect + chromeHeight));
    } else {
      rawHeight = maxH * 0.94;
      rawWidth = Math.max(maxW * 0.58, Math.min(maxW * 0.94, (rawHeight - chromeHeight) * gridAspect));
    }
  }

  const width = Math.max(Math.min(MIN_ADAPTIVE_WIDTH, maxW), Math.min(maxW, Math.round(rawWidth)));
  const height = Math.max(Math.min(MIN_ADAPTIVE_HEIGHT, maxH), Math.min(maxH, Math.round(rawHeight)));

  let x: number;
  let y: number;
  if (currentBounds && Number.isFinite(currentBounds.x) && Number.isFinite(currentBounds.y)) {
    const currentCenterX = currentBounds.x + currentBounds.width / 2;
    const workCenterX = workArea.x + workArea.width / 2;
    x = currentCenterX <= workCenterX ? workArea.x + 12 : workArea.x + workArea.width - width - 12;
    y = workArea.y + Math.max(0, Math.round((workArea.height - height) / 2));
  } else {
    x = workArea.x + Math.round((workArea.width - width) / 2);
    y = workArea.y + Math.round((workArea.height - height) / 2);
  }

  return clampRectIntoWorkArea({ x, y, width, height }, workArea);
}
