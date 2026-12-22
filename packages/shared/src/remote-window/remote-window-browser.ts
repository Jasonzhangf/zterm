// @policy-table
import type { RemoteWindowStreamTargetManifest } from '../connection/protocol';

export const CHROME_CDP_APP_BUNDLE_IDS = new Set([
  'com.google.Chrome',
  'com.google.Chrome.beta',
  'com.google.Chrome.canary',
  'com.google.Chrome.dev',
  'org.chromium.Chromium',
  'com.citrolabs.ego.lite',
  'app.ego.lite',
  'com.ego.lite',
  'com.ego.browser',
]);

export const REMOTE_WINDOW_BROWSER_BUNDLE_IDS = new Set([
  ...CHROME_CDP_APP_BUNDLE_IDS,
  'com.apple.Safari',
  'company.thebrowser.Browser',
  'com.microsoft.edgemac',
  'com.microsoft.Edge',
  'com.brave.Browser',
  'com.vivaldi.Vivaldi',
  'org.mozilla.firefox',
]);

export function isRemoteWindowCdpBrowserTarget(
  target: RemoteWindowStreamTargetManifest | null | undefined,
): boolean {
return (!target || target.videoTarget.kind !== 'app-window') ? (() => {
    return false;
  })() : (CHROME_CDP_APP_BUNDLE_IDS.has(target.videoTarget.appBundleId)) ? (() => {
    return true;
  })() : (() => {
const owner = (target.videoTarget.ownerName || '').trim().toLowerCase();
return owner === 'ego lite' || owner === 'ego-lite' || owner === 'google chrome' || owner === 'chromium';
})();
}

export function isRemoteWindowBrowserTarget(
  target: RemoteWindowStreamTargetManifest | null | undefined,
): boolean {
return (!target || target.videoTarget.kind !== 'app-window') ? (() => {
    return false;
  })() : (REMOTE_WINDOW_BROWSER_BUNDLE_IDS.has(target.videoTarget.appBundleId) || isRemoteWindowCdpBrowserTarget(target)) ? (() => {
    return true;
  })() : (() => {
const owner = (target.videoTarget.ownerName || '').trim().toLowerCase();
return owner === 'safari' || owner === 'arc' || owner === 'microsoft edge' || owner === 'firefox' || owner === 'brave browser';
})();
}

export function computeDesktopRemoteWindowResizeSize(options: {
  target: RemoteWindowStreamTargetManifest | null | undefined;
  surfaceSize: { width: number; height: number } | null | undefined;
}): { width: number; height: number } | null {
const { target, surfaceSize } = options;
return (!target || target.videoTarget.kind !== 'app-window' || target.videoTarget.pid <= 0) ? (() => {
    return null;
  })() : (!surfaceSize || !Number.isFinite(surfaceSize.width) || !Number.isFinite(surfaceSize.height)) ? (() => {
    return null;
  })() : (surfaceSize.width < 120 || surfaceSize.height < 120) ? (() => {
    return null;
  })() : (() => {
let width = Math.max(320, Math.round(surfaceSize.width));
let height = Math.max(240, Math.round(surfaceSize.height));
const display = target.capture.displayBoundsTopLeftPx;
((display && display.width > 0 && display.height > 0) ? (() => {
    const safeMaxWidth = Math.max(320, Math.floor(display.width));
    const safeMaxHeight = Math.max(240, Math.floor(display.height >= 400 ? display.height - 32 : display.height));
    width = Math.min(width, safeMaxWidth);
    height = Math.min(height, safeMaxHeight);
  })() : undefined);
return { width, height };
})();
}
