// Runtime hit-testing helpers for touch gestures; decision tables live in mac-touch-gesture-policy.ts.
import { isPointInsideRect, type ViewportClientRect } from './mac-stage-context-menu-policy';

export function resolvePanelVideoAtPoint<T extends { readonly parentElement: { getBoundingClientRect(): ViewportClientRect } | null }>(
  panelVideos: ArrayLike<T> | undefined,
  clientX: number,
  clientY: number,
  fallbackVideo: T | null,
): T | null {
  const hit = panelVideos && panelVideos.length > 0
    ? Array.from(panelVideos).find((pv) => {
        const host = pv.parentElement;
        return Boolean(host && isPointInsideRect(clientX, clientY, host.getBoundingClientRect()));
      })
    : undefined;
  return hit ?? fallbackVideo;
}

export function isPointBlockedByCroppedBox(
  clientX: number,
  clientY: number,
  boxRect: ViewportClientRect | undefined,
): boolean {
  return Boolean(
    boxRect
    && boxRect.width > 0
    && boxRect.height > 0
    && !isPointInsideRect(clientX, clientY, boxRect),
  );
}
