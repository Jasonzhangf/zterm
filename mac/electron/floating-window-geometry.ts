// @policy-table
import type { Rectangle } from 'electron';
import { evalNetworkWasm } from '@zterm/shared/remote-window/zterm-network-wasm-node';

export const FLOATING_ASPECT_MIN = 0.25;
export const FLOATING_ASPECT_MAX = 4.0;
export const DEFAULT_FLOATING_ASPECT = 16 / 10;
export const DEFAULT_FLOATING_CHROME_HEIGHT = 32;
export const FLOATING_MIN_SHORT_SIDE = 220;
export const FLOATING_ASPECT_UPDATE_DEADBAND = 0.015;

export type FloatingContentOrientation = 'portrait' | 'landscape' | 'square';

export function clampFloatingAspectRatio(raw: number): number {
return (!Number.isFinite(raw) || raw <= 0) ? (() => {
    return DEFAULT_FLOATING_ASPECT;
  })() : (() => {
return Math.min(FLOATING_ASPECT_MAX, Math.max(FLOATING_ASPECT_MIN, raw));
})();
}

export function classifyFloatingOrientation(aspectRatio: number): FloatingContentOrientation {
  return evalNetworkWasm<{ input: { aspectRatio: number } }, { orientation: FloatingContentOrientation }>(
    'mac_mac_floating_orientation', { input: { aspectRatio: clampFloatingAspectRatio(aspectRatio) } },
  ).orientation;
}

export function computeFloatingMinSize(
  aspectRatio: number,
  chromeHeight: number = DEFAULT_FLOATING_CHROME_HEIGHT,
  workArea: Rectangle,
): { minWidth: number; minHeight: number } {
  const ratio = clampFloatingAspectRatio(aspectRatio);
  const chrome = Math.max(0, Math.round(chromeHeight));
  const maxAllowedW = Math.max(180, Math.round(workArea.width * 0.7));
  const maxAllowedContentH = Math.max(180, Math.round(workArea.height * 0.7) - chrome);

  let contentW: number;
  let contentH: number;
  ((ratio < 1) ? (() => {
    contentW = FLOATING_MIN_SHORT_SIDE;
    contentH = Math.round(contentW / ratio);
  })() : (() => {
    contentH = FLOATING_MIN_SHORT_SIDE;
    contentW = Math.round(contentH * ratio);
  })());

  ((contentW > maxAllowedW) ? (() => {
    contentW = maxAllowedW;
    contentH = Math.round(contentW / ratio);
  })() : undefined);
  ((contentH > maxAllowedContentH) ? (() => {
    contentH = maxAllowedContentH;
    contentW = Math.round(contentH * ratio);
  })() : undefined);

  return {
    minWidth: Math.max(160, Math.round(contentW)),
    minHeight: Math.max(160 + chrome, Math.round(contentH) + chrome),
  };
}

export function clampRectIntoWorkArea(rect: Rectangle, workArea: Rectangle, topMargin: number = 0): Rectangle {
  const safeTopMargin = Math.max(0, Math.round(topMargin));
  const maxW = Math.max(160, Math.round(workArea.width));
  const maxH = Math.max(160, Math.round(workArea.height - safeTopMargin));
  const width = Math.min(Math.round(rect.width), maxW);
  const height = Math.min(Math.round(rect.height), maxH);
  const minX = Math.round(workArea.x);
  const minY = Math.round(workArea.y + safeTopMargin);
  const maxX = Math.round(workArea.x + Math.max(0, workArea.width - width));
  const maxY = Math.round(workArea.y + Math.max(safeTopMargin, workArea.height - height));
  return {
    x: Math.min(maxX, Math.max(minX, Math.round(rect.x))),
    y: Math.min(maxY, Math.max(minY, Math.round(rect.y))),
    width,
    height,
  };
}

export function computeFloatingWindowBounds(options: {
  workArea: Rectangle;
  aspectRatio: number;
  chromeHeight?: number;
  preferredContentWidth?: number;
  preferredContentHeight?: number;
  anchorBounds?: Rectangle;
  compactCap?: boolean;
}): Rectangle {
  const ratio = clampFloatingAspectRatio(options.aspectRatio);
  const chrome = Math.max(0, Math.round(options.chromeHeight ?? DEFAULT_FLOATING_CHROME_HEIGHT));
  const useCompactCap = options.compactCap !== false;
  const maxContentW = useCompactCap
    ? (ratio < 0.95
      ? Math.min(460, Math.max(320, Math.round(options.workArea.width * 0.36)))
      : Math.min(820, Math.max(320, Math.round(options.workArea.width * 0.56))))
    : Math.max(200, Math.round(options.workArea.width * 0.82));
  const maxContentH = useCompactCap
    ? (ratio < 0.95
      ? Math.min(720, Math.max(220, Math.round(options.workArea.height * 0.72) - chrome))
      : Math.min(540, Math.max(220, Math.round(options.workArea.height * 0.56) - chrome)))
    : Math.max(200, Math.round(options.workArea.height * 0.82) - chrome);
  const minSize = computeFloatingMinSize(ratio, chrome, options.workArea);
  const minContentW = minSize.minWidth;
  const minContentH = Math.max(120, minSize.minHeight - chrome);

  let contentW: number;
  ((typeof options.preferredContentWidth === 'number'
    && Number.isFinite(options.preferredContentWidth)
    && options.preferredContentWidth > 0) ? (() => {
    contentW = options.preferredContentWidth;
  })() : (() => { ((typeof options.preferredContentHeight === 'number'
    && Number.isFinite(options.preferredContentHeight)
    && options.preferredContentHeight > 0) ? (() => {
    contentW = options.preferredContentHeight * ratio;
  })() : (() => {
    contentW = ratio < 1 ? 420 : 760;
  })()); })());

  let contentH = contentW / ratio;
  ((contentW > maxContentW) ? (() => {
    contentW = maxContentW;
    contentH = contentW / ratio;
  })() : undefined);
  ((contentH > maxContentH) ? (() => {
    contentH = maxContentH;
    contentW = contentH * ratio;
  })() : undefined);
  ((contentW < minContentW) ? (() => {
    contentW = minContentW;
    contentH = contentW / ratio;
  })() : undefined);
  ((contentH < minContentH) ? (() => {
    contentH = minContentH;
    contentW = contentH * ratio;
  })() : undefined);

  const width = Math.round(contentW);
  const height = Math.round(contentH) + chrome;
  const anchor = options.anchorBounds ?? options.workArea;
  const x = anchor.x + (anchor.width - width) / 2;
  const y = anchor.y + (anchor.height - height) / 2;
  return clampRectIntoWorkArea({ x, y, width, height }, options.workArea);
}

export function snapBoundsToAspectRatio(
  currentBounds: Rectangle,
  aspectRatio: number,
  chromeHeight: number = DEFAULT_FLOATING_CHROME_HEIGHT,
  workArea: Rectangle,
): Rectangle {
  const ratio = clampFloatingAspectRatio(aspectRatio);
  const chrome = Math.max(0, Math.round(chromeHeight));
  const curContentW = Math.max(120, currentBounds.width);
  const curContentH = Math.max(120, currentBounds.height - chrome);
  const targetArea = curContentW * curContentH;
  const preferredContentWidth = Math.sqrt(Math.max(1, targetArea * ratio));
  return computeFloatingWindowBounds({
    workArea,
    aspectRatio: ratio,
    chromeHeight: chrome,
    preferredContentWidth,
    anchorBounds: currentBounds,
    compactCap: false,
  });
}
