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
  // Desktop pixels cannot identify an APP behind another window or after a move.
  if (isDesktopDisplayTarget(activeTarget) || videoBox.width < 1 || videoBox.height < 1
    || frameSize.width < 1 || frameSize.height < 1) return [];
  const fitted = fit === 'fill' ? null : resolveAspectRect(videoBox, frameSize, fit === 'cover' ? 'fill' : 'fit');
  const media = fitted ? { ...fitted, left: videoBox.left + fitted.left, top: videoBox.top + fitted.top } : videoBox;
  const result: ScreenshotAppRegion[] = [];
  for (const target of targets) {
    if (target.videoTarget.kind !== 'app-window' || isDesktopDisplayTarget(target)) continue;
    const slot = tiledLayout?.slots.find((entry) => entry.targetId === target.streamTargetId);
    const regionRule = PANEL_SCREENSHOT_REGION_SOURCE_TABLE.find((r) =>
      r.when({
        hasSlot: Boolean(slot),
        hasAnyTiledSlots: Boolean(tiledLayout?.slots.length),
        isActiveTarget: target.streamTargetId === activeTarget.streamTargetId,
      }),
    );
    if (!regionRule || regionRule.id === 'tiledExcluded') continue;
    let bounds: ScreenshotRect;
    if (regionRule.id === 'tiledSlot' && slot) {
      bounds = {
        left: media.left + slot.nx * media.width,
        top: media.top + slot.ny * media.height,
        width: slot.nw * media.width,
        height: slot.nh * media.height,
      };
    } else {
      if (activeTarget.capture.source === 'ScreenCaptureKit') {
        const window = resolveRemoteWindowSourceRect(activeTarget);
        if (window.width <= 0 || window.height <= 0) continue;
        const scale = Math.min(frameSize.width / window.width, frameSize.height / window.height);
        bounds = {
          ...media,
          width: media.width * (window.width * scale / frameSize.width),
          height: media.height * (window.height * scale / frameSize.height),
        };
      } else {
        bounds = media;
      }
    }
    const rect = intersectScreenshotRects(bounds, visibleBox);
    if (!rect) continue;
    const { ownerName, title } = target.videoTarget;
    const label = [ownerName, title].filter(Boolean).join(' · ') || 'APP 窗口';
    result.push({ id: target.streamTargetId, label, rect });
  }
  return result;
}
