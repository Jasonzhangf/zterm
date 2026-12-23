// @policy-table
import {
  isDesktopDisplayTarget,
  resolveAspectRect,
  resolveRemoteWindowSourceRect,
  type RemoteWindowStreamTargetManifest,
  type RemoteWindowSurfaceRect,
  type RemoteWindowTiledLayout,
} from '@zterm/shared';

export type ScreenshotRect = RemoteWindowSurfaceRect;

export interface ScreenshotAppRegion {
  id: string;
  label: string;
  rect: ScreenshotRect;
}

export const PANEL_SCREENSHOT_REGION_SOURCE_TABLE = Object.freeze([
  {
    id: 'tiledSlot',
    when: (c: { hasSlot: boolean }) => c.hasSlot,
  },
  {
    id: 'tiledExcluded',
    when: (c: { hasSlot: boolean; hasAnyTiledSlots: boolean }) => !c.hasSlot && c.hasAnyTiledSlots,
  },
  {
    id: 'activeSingleTarget',
    when: (c: { hasSlot: boolean; hasAnyTiledSlots: boolean; isActiveTarget: boolean }) =>
      !c.hasSlot && !c.hasAnyTiledSlots && c.isActiveTarget,
  },
] as const);

export function intersectScreenshotRects(a: ScreenshotRect, b: ScreenshotRect): ScreenshotRect | null {
  const left = Math.max(a.left, b.left);
  const top = Math.max(a.top, b.top);
  const width = Math.min(a.left + a.width, b.left + b.width) - left;
  const height = Math.min(a.top + a.height, b.top + b.height) - top;
  return width >= 1 && height >= 1 ? { left, top, width, height } : null;
}

export function resolvePanelScreenshotAppRegions({
  targets,
  activeTarget,
  tiledLayout,
  videoBox,
  visibleBox,
  frameSize,
  fit,
}: {
  targets: readonly RemoteWindowStreamTargetManifest[];
  activeTarget: RemoteWindowStreamTargetManifest;
  tiledLayout: RemoteWindowTiledLayout | null;
  videoBox: ScreenshotRect;
  visibleBox: ScreenshotRect;
  frameSize: { width: number; height: number };
  fit: 'fill' | 'cover' | 'contain';
}): ScreenshotAppRegion[] {
return (isDesktopDisplayTarget(activeTarget) || videoBox.width < 1 || videoBox.height < 1
    || frameSize.width < 1 || frameSize.height < 1) ? (() => { return []; })() : (() => {
const fitted = fit === 'fill' ? null : resolveAspectRect(videoBox, frameSize, fit === 'cover' ? 'fill' : 'fit');
const media = fitted ? { ...fitted, left: videoBox.left + fitted.left, top: videoBox.top + fitted.top } : videoBox;
const result: ScreenshotAppRegion[] = [];
__policyT1: for (const target of targets) {
    for (let __policyOnce1 = (target.videoTarget.kind !== 'app-window' || isDesktopDisplayTarget(target)) ? 1 : 0; __policyOnce1-- > 0;) { continue __policyT1; }
    const slot = tiledLayout?.slots.find((entry) => entry.targetId === target.streamTargetId);
    const regionRule = PANEL_SCREENSHOT_REGION_SOURCE_TABLE.find((r) =>
      r.when({
        hasSlot: Boolean(slot),
        hasAnyTiledSlots: Boolean(tiledLayout?.slots.length),
        isActiveTarget: target.streamTargetId === activeTarget.streamTargetId,
      }),
    );
    for (let __policyOnce2 = (!regionRule || regionRule.id === 'tiledExcluded') ? 1 : 0; __policyOnce2-- > 0;) { continue __policyT1; }
    const liveRegionRule = regionRule!;
    const liveSlot = slot!;
    let bounds: ScreenshotRect = media;
    for (const __policyCond1 of [(liveRegionRule.id === 'tiledSlot' && liveSlot)]) { for (let __policyOnce1 = __policyCond1 ? 1 : 0; __policyOnce1-- > 0;) {
      bounds = {
        left: media.left + liveSlot.nx * media.width,
        top: media.top + liveSlot.ny * media.height,
        width: liveSlot.nw * media.width,
        height: liveSlot.nh * media.height,
      };
    } for (let __policyElse1 = __policyCond1 ? 0 : 1; __policyElse1-- > 0;) {
      for (const __policyCond1 of [(activeTarget.capture.source === 'ScreenCaptureKit')]) { for (let __policyOnce1 = __policyCond1 ? 1 : 0; __policyOnce1-- > 0;) {
        const window = resolveRemoteWindowSourceRect(activeTarget);
        for (let __policyOnce3 = (window.width <= 0 || window.height <= 0) ? 1 : 0; __policyOnce3-- > 0;) { continue __policyT1; }
        const scale = Math.min(frameSize.width / window.width, frameSize.height / window.height);
        bounds = {
          ...media,
          width: media.width * (window.width * scale / frameSize.width),
          height: media.height * (window.height * scale / frameSize.height),
        };
      } for (let __policyElse1 = __policyCond1 ? 0 : 1; __policyElse1-- > 0;) {
        bounds = media;
      } }
    } }
    const rect = intersectScreenshotRects(bounds, visibleBox);
    for (let __policyOnce4 = (!rect) ? 1 : 0; __policyOnce4-- > 0;) { continue __policyT1; }
    const liveRect = rect!;
    const { ownerName, title } = target.videoTarget;
    const label = [ownerName, title].filter(Boolean).join(' · ') || 'APP 窗口';
    result.push({ id: target.streamTargetId, label, rect: liveRect });
  }
return result;
})();
}
