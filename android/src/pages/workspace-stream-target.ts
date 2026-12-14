/// <reference path="../../../packages/shared/src/workspace/workspace-core-wasm.d.ts" />
import { workspaceDisplaySize } from 'virtual:zterm-workspace-core';
import { isRemoteWindowBrowserTarget } from '@zterm/shared';
import type { RemoteWindowStreamTargetManifest } from '../lib/types';

export type WorkspaceStreamTargetKind = 'stream' | 'host-browser';

export const VIRTUAL_DISPLAY_TARGET_PREFIX = 'display:virtual:';
export const VIRTUAL_DISPLAY_TARGET_BUNDLE_ID = 'com.zterm.virtual-display';
export const VIRTUAL_DISPLAY_TARGET_TITLE = '触控扩展屏';
export const VIRTUAL_DISPLAY_DIMENSION_MIN = 320;
export const VIRTUAL_DISPLAY_DIMENSION_MAX = 4096;
export const VIRTUAL_DISPLAY_AREA_MAX = 8_388_608;

export const WORKSPACE_PICKER_KIND_OPTIONS = Object.freeze([
  { id: 'tui', label: 'TUI' },
  { id: 'stream', label: '串流' },
  { id: 'host-browser', label: '浏览器' },
] as const);

export function isWorkspaceVirtualDisplayTarget(target: RemoteWindowStreamTargetManifest): boolean {
  return target.videoTarget.kind === 'app-window'
    && target.videoTarget.pid === 0
    && target.videoTarget.appBundleId === VIRTUAL_DISPLAY_TARGET_BUNDLE_ID
    && target.videoTarget.windowId.startsWith(VIRTUAL_DISPLAY_TARGET_PREFIX)
    && target.streamMode === 'interactive';
}

export function resolveWorkspaceStreamTarget(
  targets: readonly RemoteWindowStreamTargetManifest[],
  streamTargetId: string,
  kind: WorkspaceStreamTargetKind,
): RemoteWindowStreamTargetManifest | null {
  if (streamTargetId.startsWith('app-window:0:' + VIRTUAL_DISPLAY_TARGET_PREFIX)) {
    const size = /^app-window:0:display:virtual:([1-9]\d{2,3})x([1-9]\d{2,3})$/.exec(streamTargetId);
    const templates = targets.filter(isWorkspaceVirtualDisplayTarget);
    if (kind !== 'stream' || !size || templates.length !== 1) return null;
    const template = templates[0]!;
    const resized = resolveWorkspaceVirtualDisplaySize(template, { width: Number(size[1]), height: Number(size[2]) });
    return resized && template.streamTargetId === streamTargetId ? template : resized;
  }
  const matches = targets.filter((target) => {
    if (target.streamTargetId !== streamTargetId) return false;
    if (kind === 'host-browser') return isRemoteWindowBrowserTarget(target);
    if (target.videoTarget.windowId.startsWith(VIRTUAL_DISPLAY_TARGET_PREFIX)) {
      return isWorkspaceVirtualDisplayTarget(target);
    }
    return true;
  });
  return matches.length === 1 ? matches[0]! : null;
}

const DISPLAY_SIZE_MESSAGES = [
  null,
  '虚拟扩展屏宽高必须为偶数且范围为 320–4096',
  '虚拟扩展屏面积不能超过 8388608 像素',
  '虚拟扩展屏分辨率规则冲突或缺失',
] as const;

export function validateWorkspaceVirtualDisplaySize(size: { width: number; height: number }): string | null {
  return DISPLAY_SIZE_MESSAGES[workspaceDisplaySize(size.width, size.height)];
}

export function resolveWorkspaceVirtualDisplaySize(
  target: RemoteWindowStreamTargetManifest,
  size: { width: number; height: number },
): RemoteWindowStreamTargetManifest | null {
  if (!isWorkspaceVirtualDisplayTarget(target) || validateWorkspaceVirtualDisplaySize(size)) return null;
  const { width, height } = size;
  const windowId = `${VIRTUAL_DISPLAY_TARGET_PREFIX}${width}x${height}`;
  const bounds = { ...target.videoTarget.windowBoundsTopLeftPx, width, height };
  return {
    ...target,
    capture: { ...target.capture, displayBoundsTopLeftPx: bounds },
    streamTargetId: `app-window:0:${windowId}`,
    videoTarget: {
      ...target.videoTarget,
      windowId,
      title: VIRTUAL_DISPLAY_TARGET_TITLE,
      windowBoundsTopLeftPx: bounds,
      cropRectTopLeftPx: { x: 0, y: 0, width, height },
    },
  };
}
