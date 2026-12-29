import { resolveTerminalViewportMetrics } from "../lib/terminal-viewport-metrics";

const FOLDABLE_PORTRAIT_MIN_WIDTH_PX = 600;
const FOLDABLE_PORTRAIT_BOTTOM_CHROME_LIFT_PX = 14;
const COMPACT_LANDSCAPE_MAX_HEIGHT_PX = 480;
const LANDSCAPE_BOTTOM_CHROME_LIFT_PX = 10;

export function resolveLayoutViewportHeight() {
const metrics = resolveTerminalViewportMetrics();
if ((typeof window === "undefined")) return metrics.layoutHeight;
const currentClientHeight = Math.max(
    0,
    Math.round(window.document?.documentElement?.clientHeight || 0),
  );
const currentVisualBottom = Math.max(
    0,
    Math.round((window.visualViewport?.height || 0) + (window.visualViewport?.offsetTop || 0)),
  );
return (currentClientHeight <= 0 && currentVisualBottom <= 0) ? (0) : (metrics.layoutHeight);
}

export function resolveCurrentLayoutViewportHeight() {
if ((typeof window === "undefined")) return 0;
const visualViewport = window.visualViewport;
const visualViewportBottom = Math.max(
    0,
    Math.round((visualViewport?.height || 0) + (visualViewport?.offsetTop || 0)),
  );
return Math.max(
    0,
    Math.round(
      Math.max(
        window.innerHeight || 0,
        window.document?.documentElement?.clientHeight || 0,
        visualViewportBottom,
      ),
    ),
  );
}

export function isKeyboardViewportAlreadyResized(
  reportedKeyboardInset: number,
  stableLayoutViewportHeightOverride?: number,
) {
const safeReportedInset = Math.max(0, Math.round(reportedKeyboardInset || 0));
if ((safeReportedInset <= 0 || typeof window === "undefined")) return false;
const visualViewport = window.visualViewport;
if ((!visualViewport)) return false;
const stableLayoutViewportHeight = Math.max(
    0,
    Math.round(stableLayoutViewportHeightOverride ?? resolveLayoutViewportHeight()),
  );
const currentLayoutViewportHeight = resolveCurrentLayoutViewportHeight();
const visualViewportBottom = Math.max(
    0,
    Math.round((visualViewport.height || 0) + (visualViewport.offsetTop || 0)),
  );
if ((currentLayoutViewportHeight <= 0 || visualViewportBottom <= 0)) return false;
const viewportMatchesCurrentLayout =
    Math.abs(currentLayoutViewportHeight - visualViewportBottom) <= 2;
if ((!viewportMatchesCurrentLayout)) return false;
const expectedImePx = resolveKeyboardOcclusionCssPx(safeReportedInset, stableLayoutViewportHeight);
const actualLayoutShrink = Math.max(0, stableLayoutViewportHeight - currentLayoutViewportHeight);
return actualLayoutShrink >= Math.max(24, expectedImePx - 56);
}

export function resolveTerminalHeaderTopInsetPx(isAndroid: boolean) {
if ((typeof window === "undefined")) return isAndroid ? 16 : 0;
if ((!isAndroid)) return Math.max(0, Math.round(window.visualViewport?.offsetTop || 0));
if ((typeof document === "undefined")) {
const winSafeTop = Number((window as { __ztermNativeSafeTopPx?: number }).__ztermNativeSafeTopPx);
return Math.max(16, Number.isFinite(winSafeTop) ? Math.round(winSafeTop) : 0);
}
const probe = document.createElement("div");
probe.style.position = "fixed";
probe.style.visibility = "hidden";
probe.style.pointerEvents = "none";
probe.style.paddingTop = "env(safe-area-inset-top, 0px)";
document.body.appendChild(probe);
const computed = window.getComputedStyle(probe).paddingTop;
probe.remove();
const safeAreaTop = Number.parseFloat(computed);
const winSafeTop = Number((window as { __ztermNativeSafeTopPx?: number }).__ztermNativeSafeTopPx);
const cssSafeTopRaw = document.documentElement
    ? window.getComputedStyle(document.documentElement).getPropertyValue("--zterm-native-safe-top")
    : "";
const cssSafeTop = Number.parseFloat(cssSafeTopRaw || "");
return Math.max(
    16,
    Number.isFinite(safeAreaTop) ? Math.round(safeAreaTop) : 0,
    Number.isFinite(winSafeTop) ? Math.round(winSafeTop) : 0,
    Number.isFinite(cssSafeTop) ? Math.round(cssSafeTop) : 0,
  );
}

export function resolveWindowWidth() {
  return resolveTerminalViewportMetrics().layoutWidth;
}

export function resolveTerminalBottomChromeLiftPx({
  viewportWidth,
  viewportHeight,
  landscape,
}: {
  viewportWidth: number;
  viewportHeight: number;
  landscape?: boolean;
}) {
const safeViewportWidth = Math.max(0, Math.round(viewportWidth || 0));
const safeViewportHeight = Math.max(0, Math.round(viewportHeight || 0));
const resolvedLandscape =
    landscape ?? (safeViewportHeight > 0 && safeViewportWidth > safeViewportHeight);
return (resolvedLandscape && safeViewportHeight > 0 && safeViewportHeight <= COMPACT_LANDSCAPE_MAX_HEIGHT_PX) ? (LANDSCAPE_BOTTOM_CHROME_LIFT_PX) : (!resolvedLandscape
    && safeViewportWidth >= FOLDABLE_PORTRAIT_MIN_WIDTH_PX
    && safeViewportHeight >= safeViewportWidth) ? (FOLDABLE_PORTRAIT_BOTTOM_CHROME_LIFT_PX) : (0);
}

function normalizeReportedKeyboardInsetCssPx(
  reportedKeyboardInset: number,
  layoutViewportHeight: number,
) {
const safeReportedInset = Math.max(0, Math.round(reportedKeyboardInset || 0));
if ((safeReportedInset <= 0 || typeof window === "undefined")) return safeReportedInset;
const devicePixelRatio = Math.max(1, Number(window.devicePixelRatio || 1));
if ((devicePixelRatio <= 1 || layoutViewportHeight <= 0)) return safeReportedInset;
const cssInset = Math.max(0, Math.round(safeReportedInset / devicePixelRatio));
if ((cssInset <= 0)) return safeReportedInset;
const reportedRatio = safeReportedInset / layoutViewportHeight;
const cssRatio = cssInset / layoutViewportHeight;
const looksLikePhysicalPixels = reportedRatio > 0.72 && cssRatio >= 0.18 && cssRatio <= 0.60;
return looksLikePhysicalPixels ? cssInset : safeReportedInset;
}

export function resolveKeyboardOcclusionCssPx(
  reportedKeyboardInset: number,
  layoutViewportHeightOverride?: number,
) {
const safeReportedInset = Math.max(0, Math.round(reportedKeyboardInset || 0));
if ((safeReportedInset <= 0 || typeof window === "undefined")) return 0;
const resolvedLayoutViewportHeight = Math.max(
    0,
    Math.round(layoutViewportHeightOverride ?? resolveLayoutViewportHeight()),
  );
const layoutViewportHeight =
    layoutViewportHeightOverride == null
      ? Math.max(
          resolvedLayoutViewportHeight,
          Math.max(0, Math.round(window.innerHeight || 0)),
        )
      : resolvedLayoutViewportHeight;
const normalizedReportedInset = normalizeReportedKeyboardInsetCssPx(
    safeReportedInset,
    layoutViewportHeight,
  );
const layoutViewportWidth = Math.max(
    0,
    Math.round(
      Math.max(window.innerWidth || 0, window.document?.documentElement?.clientWidth || 0),
    ),
  );
const isSquareFoldable = layoutViewportWidth >= 600
  && layoutViewportHeight >= 600
  && Math.max(layoutViewportWidth, layoutViewportHeight) / Math.min(layoutViewportWidth, layoutViewportHeight) <= 1.25;
const keyboardLiftCapRatio = isSquareFoldable
  ? 0.48
  : (layoutViewportWidth > layoutViewportHeight
      ? (layoutViewportHeight < 500 ? 0.58 : 0.38)
      : (layoutViewportHeight < 1000 ? 0.52 : 0.45));
const keyboardLiftCapPx = Math.max(0, Math.round(layoutViewportHeight * keyboardLiftCapRatio));
return keyboardLiftCapPx > 0
    ? Math.min(normalizedReportedInset, keyboardLiftCapPx)
    : normalizedReportedInset;
}

export function resolveKeyboardLiftPx(
  reportedKeyboardInset: number,
  layoutViewportHeightOverride?: number,
  viewportAlreadyResized?: boolean,
) {
const safeReportedInset = Math.max(0, Math.round(reportedKeyboardInset || 0));
const canMeasure = safeReportedInset > 0 && typeof window !== "undefined";
const resolvedLayoutViewportHeight = canMeasure
  ? Math.max(0, Math.round(layoutViewportHeightOverride ?? resolveLayoutViewportHeight()))
  : 0;
const layoutViewportHeight = canMeasure
  ? (layoutViewportHeightOverride == null
      ? Math.max(resolvedLayoutViewportHeight, Math.max(0, Math.round(window.innerHeight || 0)))
      : resolvedLayoutViewportHeight)
  : 0;
const safeCappedInset = canMeasure
  ? resolveKeyboardOcclusionCssPx(safeReportedInset, layoutViewportHeight)
  : 0;
const visualViewport = safeCappedInset > 0 && typeof window !== "undefined" ? window.visualViewport : null;
if ((!visualViewport)) return safeCappedInset;
const visualViewportHeight = Math.max(0, Math.round(visualViewport.height || 0));
const visualViewportOffsetTop = Math.max(0, Math.round(visualViewport.offsetTop || 0));
const visualViewportBottom = Math.max(0, visualViewportHeight + visualViewportOffsetTop);
if ((viewportAlreadyResized ?? isKeyboardViewportAlreadyResized(safeCappedInset, layoutViewportHeight))) return 0;
const currentLayoutHeight = resolveCurrentLayoutViewportHeight();
const actualLayoutShrink = currentLayoutHeight > 0 ? Math.max(0, layoutViewportHeight - currentLayoutHeight) : 0;
const remainingAfterLayoutShrink = actualLayoutShrink > 24
  ? Math.max(0, safeCappedInset - actualLayoutShrink)
  : safeCappedInset;
const visualOccludedBottom = Math.max(0, (currentLayoutHeight || layoutViewportHeight) - visualViewportBottom);
if ((visualOccludedBottom <= 0)) return remainingAfterLayoutShrink;
const tinyViewportRemainderThreshold = Math.max(24, Math.round(remainingAfterLayoutShrink * 0.2));
return (visualOccludedBottom <= tinyViewportRemainderThreshold) ? (remainingAfterLayoutShrink) : (Math.min(remainingAfterLayoutShrink, visualOccludedBottom));
}
