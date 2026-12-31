import {
  resolveKeyboardViewportProjection,
  type KeyboardViewportProjectionOutcome,
} from "@zterm/shared";
import { resolveTerminalViewportMetrics } from "../lib/terminal-viewport-metrics";

const FOLDABLE_PORTRAIT_MIN_WIDTH_PX = 600;
const FOLDABLE_PORTRAIT_BOTTOM_CHROME_LIFT_PX = 14;
const COMPACT_LANDSCAPE_MAX_HEIGHT_PX = 480;
const LANDSCAPE_BOTTOM_CHROME_LIFT_PX = 10;

export function resolveLayoutViewportHeight() {
  const metrics = resolveTerminalViewportMetrics();
  if (typeof window === "undefined") return metrics.layoutHeight;
  const currentClientHeight = Math.max(
    0,
    Math.round(window.document?.documentElement?.clientHeight || 0),
  );
  const currentVisualBottom = Math.max(
    0,
    Math.round((window.visualViewport?.height || 0) + (window.visualViewport?.offsetTop || 0)),
  );
  return currentClientHeight <= 0 && currentVisualBottom <= 0 ? 0 : metrics.layoutHeight;
}

export function resolveCurrentLayoutViewportHeight() {
  if (typeof window === "undefined") return 0;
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

export interface WindowKeyboardViewportProjectionOptions {
  readonly reportedKeyboardInsetPx: number;
  readonly stableLayoutViewportHeightOverride?: number;
  readonly rawShellHeight?: number;
  readonly isAndroid?: boolean;
  readonly terminalKeyboardRequested?: boolean;
  readonly viewportAlreadyResizedOverride?: boolean;
}

export function resolveWindowKeyboardViewportProjection(
  options: WindowKeyboardViewportProjectionOptions,
): KeyboardViewportProjectionOutcome {
  const safeReported = Math.max(0, Math.round(options.reportedKeyboardInsetPx || 0));
  const rawShellHeight = options.rawShellHeight ?? resolveLayoutViewportHeight();
  const hasWindow = typeof window !== "undefined";
  const resolvedStableHeight = hasWindow
    ? Math.max(
        0,
        Math.round(options.stableLayoutViewportHeightOverride ?? resolveLayoutViewportHeight()),
      )
    : 0;
  const stableLayoutViewportHeight = hasWindow
    ? (options.stableLayoutViewportHeightOverride == null
        ? Math.max(resolvedStableHeight, Math.max(0, Math.round(window.innerHeight || 0)))
        : resolvedStableHeight)
    : 0;
  const currentLayoutViewportHeight = hasWindow ? resolveCurrentLayoutViewportHeight() : 0;
  const layoutViewportWidth = hasWindow
    ? Math.max(
        0,
        Math.round(
          Math.max(window.innerWidth || 0, window.document?.documentElement?.clientWidth || 0),
        ),
      )
    : 0;
  const visualViewport = hasWindow ? window.visualViewport : null;
  return resolveKeyboardViewportProjection({
    reportedKeyboardInsetPx: hasWindow ? safeReported : 0,
    devicePixelRatio: hasWindow ? Math.max(1, Number(window.devicePixelRatio || 1)) : 1,
    layoutViewportWidth,
    stableLayoutViewportHeight,
    currentLayoutViewportHeight,
    rawShellHeight,
    visualViewportHeight: Number(visualViewport?.height || 0),
    visualViewportOffsetTop: Number(visualViewport?.offsetTop || 0),
    hasVisualViewport: Boolean(visualViewport),
    isAndroid: Boolean(options.isAndroid),
    terminalKeyboardRequested: Boolean(options.terminalKeyboardRequested),
    viewportAlreadyResizedOverride:
      typeof options.viewportAlreadyResizedOverride === "boolean"
        ? options.viewportAlreadyResizedOverride
        : null,
  });
}

export function isKeyboardViewportAlreadyResized(
  reportedKeyboardInset: number,
  stableLayoutViewportHeightOverride?: number,
) {
  return resolveWindowKeyboardViewportProjection({
    reportedKeyboardInsetPx: reportedKeyboardInset,
    stableLayoutViewportHeightOverride,
  }).viewportAlreadyResized;
}

export function resolveTerminalHeaderTopInsetPx(isAndroid: boolean) {
  if (typeof window === "undefined") return isAndroid ? 16 : 0;
  if (!isAndroid) return Math.max(0, Math.round(window.visualViewport?.offsetTop || 0));
  if (typeof document === "undefined") {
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
  return resolvedLandscape && safeViewportHeight > 0 && safeViewportHeight <= COMPACT_LANDSCAPE_MAX_HEIGHT_PX
    ? LANDSCAPE_BOTTOM_CHROME_LIFT_PX
    : !resolvedLandscape
        && safeViewportWidth >= FOLDABLE_PORTRAIT_MIN_WIDTH_PX
        && safeViewportHeight >= safeViewportWidth
      ? FOLDABLE_PORTRAIT_BOTTOM_CHROME_LIFT_PX
      : 0;
}

export function resolveKeyboardOcclusionCssPx(
  reportedKeyboardInset: number,
  layoutViewportHeightOverride?: number,
) {
  return resolveWindowKeyboardViewportProjection({
    reportedKeyboardInsetPx: reportedKeyboardInset,
    stableLayoutViewportHeightOverride: layoutViewportHeightOverride,
  }).keyboardOcclusionPx;
}

export function resolveKeyboardLiftPx(
  reportedKeyboardInset: number,
  layoutViewportHeightOverride?: number,
  viewportAlreadyResized?: boolean,
) {
  return resolveWindowKeyboardViewportProjection({
    reportedKeyboardInsetPx: reportedKeyboardInset,
    stableLayoutViewportHeightOverride: layoutViewportHeightOverride,
    viewportAlreadyResizedOverride: viewportAlreadyResized,
  }).keyboardLiftPx;
}
