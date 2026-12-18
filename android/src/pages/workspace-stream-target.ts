/// <reference path="../../../packages/shared/src/workspace/workspace-core-wasm.d.ts" />
import { workspaceDisplaySize } from 'virtual:zterm-workspace-core';
import { decideRow, isRemoteWindowBrowserTarget } from '@zterm/shared';
import type { AndroidWorkspaceState, RemoteWindowStreamTargetManifest } from '../lib/types';

type AppRef = SavedApplication & { targetRef: string };

function applicationBundle(value?: string) {
  const bundle = value?.trim();
  return bundle === 'unknown-app' ? undefined : bundle || undefined;
}

export function sameApplication(saved: AppRef, current: AppRef): boolean | undefined {
  if ([saved, current].some(item => /^(?:app-window:0:|display:)/.test(item.targetRef))) return undefined;
  const bundle = applicationBundle(saved.appBundleId);
  const other = applicationBundle(current.appBundleId);
  if (bundle && other) return bundle === other;
  const currentOwner = current.ownerName?.trim();
  const savedOwner = saved.ownerName?.trim()
    || (saved.title?.includes(' · ') ? saved.title.split(' · ')[0]?.trim() : undefined);
  if (savedOwner && currentOwner) return savedOwner === currentOwner;
  const title = saved.title?.trim();
  if (title && currentOwner && (
    title === currentOwner
    || title.endsWith(` — ${currentOwner}`)
    || title.endsWith(` - ${currentOwner}`)
  )) {
    return true;
  }
  return undefined;
}

export function releaseRecycledWindow(layout: AndroidWorkspaceState, selected: AppRef & { connectionRef: string }) {
  // Keep the application slot, but retire a locator now assigned to another app.
  const panes = layout.panes.map(pane => {
    const active = pane.tabs.find(tab => tab.id === pane.activeTabId);
    const saved = active?.content;
    if (!active || !saved || saved.kind === 'tui' || saved.connectionRef !== selected.connectionRef
      || saved.targetRef !== selected.targetRef || sameApplication(saved, selected) !== false) return pane;
    return { ...pane, tabs: pane.tabs.map(tab => tab !== active ? tab : { ...tab,
      content: { ...saved, targetRef: 'app-binding:' + tab.id } }) };
  });
  return { ...layout, panes };
}

export type WorkspaceStreamTargetKind = 'stream' | 'host-browser';

export const VIRTUAL_DISPLAY_TARGET_PREFIX = 'display:virtual:';
export const VIRTUAL_DISPLAY_TARGET_BUNDLE_ID = 'com.zterm.virtual-display';
export const VIRTUAL_DISPLAY_TARGET_TITLE = '触控扩展屏';
export const VIRTUAL_DISPLAY_DIMENSION_MIN = 320;
export const VIRTUAL_DISPLAY_DIMENSION_MAX = 4096;
export const VIRTUAL_DISPLAY_AREA_MAX = 8_388_608;

const TERMINAL_APP_BUNDLE_IDS = new Set([
  'com.googlecode.iterm2',
  'com.apple.Terminal',
  'com.github.wez.wezterm',
  'net.kovidgoyal.kitty',
  'com.mitchellh.ghostty',
  'dev.warp.Warp-Stable',
]);

/** Identifies live terminal application windows (such as iTerm2) selectable under TUI. */
export function isRemoteWindowTerminalAppTarget(target: RemoteWindowStreamTargetManifest): boolean {
  if (isWorkspaceVirtualDisplayTarget(target)) return false;
  if (target.videoTarget.kind === 'iterm2-pane') return true;
  const bundleId = target.videoTarget.appBundleId?.trim() || '';
  return TERMINAL_APP_BUNDLE_IDS.has(bundleId);
}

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

export type SavedApplication = {
  appBundleId?: string;
  ownerName?: string;
  title?: string;
  adaptedAppRef?: string;
  adaptedAppBundleId?: string;
  adaptedAppOwnerName?: string;
  adaptedAppTitle?: string;
};

// @table:decisions object=WorkspaceStreamSelection module=workspace_stream_target
const APPLICATION_BINDINGS = [
  { exact: 1, available: null, action: 'keep' },
  { exact: 0, available: true, action: 'rebind' },
  { exact: 0, available: false, action: 'missing' },
  { exact: 2, available: null, action: 'missing' },
] as const;

export function resolveWorkspaceStreamTarget(
  targets: readonly RemoteWindowStreamTargetManifest[],
  streamTargetId: string,
  kind: WorkspaceStreamTargetKind,
  saved?: SavedApplication,
  reserved: ReadonlySet<string> = new Set(),
): RemoteWindowStreamTargetManifest | null {
  if (streamTargetId.startsWith('app-window:0:' + VIRTUAL_DISPLAY_TARGET_PREFIX)) {
    const size = /^app-window:0:display:virtual:([1-9]\d{2,3})x([1-9]\d{2,3})$/.exec(streamTargetId);
    const templates = targets.filter(isWorkspaceVirtualDisplayTarget);
    if (!size || templates.length !== 1) return null;
    const template = templates[0]!;
    if (saved?.adaptedAppRef) {
      const adaptedApp = resolveWorkspaceStreamTarget(
        targets,
        saved.adaptedAppRef,
        kind,
        {
          appBundleId: saved.adaptedAppBundleId,
          ownerName: saved.adaptedAppOwnerName,
          title: saved.adaptedAppTitle,
        },
        reserved,
      );
      if (!adaptedApp) return null;
      return resolveWorkspaceVirtualDisplaySize(template, { width: Number(size[1]), height: Number(size[2]) }, adaptedApp);
    }
    if (kind !== 'stream') return null;
    const resized = resolveWorkspaceVirtualDisplaySize(template, { width: Number(size[1]), height: Number(size[2]) });
    return resized && template.streamTargetId === streamTargetId ? template : resized;
  }
  const eligible = targets.filter(target => kind !== 'host-browser' || isRemoteWindowBrowserTarget(target));
  const bundle = applicationBundle(saved?.appBundleId);
  const identity = (t: RemoteWindowStreamTargetManifest) =>
    sameApplication({ ...saved, targetRef: streamTargetId }, { ...t.videoTarget, targetRef: t.streamTargetId });
  const exact = eligible.filter(t => t.streamTargetId === streamTargetId && identity(t) !== false);
  // The host lists windows front-to-back. Keep distinct live siblings reserved
  // for their own slots. Never substitute a desktop, composite or another host.
  const candidates = eligible.filter(t => t.videoTarget.kind === 'app-window' && t.videoTarget.pid > 0
    && !t.compositeWindows?.length && !reserved.has(t.streamTargetId) && identity(t) === true);
  const available = candidates.length > 0 && (!!bundle ||
    new Set(candidates.map(t => applicationBundle(t.videoTarget.appBundleId) || t.videoTarget.pid)).size === 1);
  const rule = decideRow(APPLICATION_BINDINGS, row => row.exact === Math.min(exact.length, 2)
    && (row.available === null || row.available === available));
  switch (rule.action) {
    case 'keep': return exact[0]!;
    case 'rebind': return candidates[0]!;
    case 'missing': return null;
  }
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

export function computePhoneVirtualDisplaySize(
  viewportWidth: number,
  viewportHeight: number,
): { width: number; height: number } {
  const safeW = Number.isFinite(viewportWidth) && viewportWidth > 0 ? viewportWidth : 412;
  const safeH = Number.isFinite(viewportHeight) && viewportHeight > 0 ? viewportHeight : 915;
  const ratio = safeW / safeH;
  const targetWidth = ratio >= 1 ? 900 : Math.max(VIRTUAL_DISPLAY_DIMENSION_MIN, Math.round((1950 * ratio) / 2) * 2);
  const clampedWidth = Math.min(1440, Math.max(VIRTUAL_DISPLAY_DIMENSION_MIN, targetWidth));
  const targetHeight = ratio >= 1
    ? 1950
    : Math.min(2560, Math.max(VIRTUAL_DISPLAY_DIMENSION_MIN, Math.round((clampedWidth / ratio) / 2) * 2));
  return { width: clampedWidth - (clampedWidth % 2), height: targetHeight - (targetHeight % 2) };
}

export function resolveWorkspaceVirtualDisplaySize(
  target: RemoteWindowStreamTargetManifest,
  size: { width: number; height: number },
  adaptedAppTarget?: RemoteWindowStreamTargetManifest | null,
): RemoteWindowStreamTargetManifest | null {
  if (!isWorkspaceVirtualDisplayTarget(target) || validateWorkspaceVirtualDisplaySize(size)) return null;
  const { width, height } = size;
  const windowId = `${VIRTUAL_DISPLAY_TARGET_PREFIX}${width}x${height}`;
  const bounds = { ...target.videoTarget.windowBoundsTopLeftPx, width, height };
  const resolvedApp = adaptedAppTarget
    && adaptedAppTarget.videoTarget.kind === 'app-window'
    && (adaptedAppTarget.videoTarget.pid > 0 || adaptedAppTarget.videoTarget.windowId === 'browser:auto')
    ? adaptedAppTarget
    : undefined;
  return {
    ...target,
    capture: { ...target.capture, displayBoundsTopLeftPx: bounds },
    streamTargetId: `app-window:0:${windowId}`,
    videoTarget: {
      ...target.videoTarget,
      windowId,
      title: resolvedApp
        ? `${VIRTUAL_DISPLAY_TARGET_TITLE} · ${resolvedApp.videoTarget.ownerName || resolvedApp.videoTarget.title}`
        : VIRTUAL_DISPLAY_TARGET_TITLE,
      windowBoundsTopLeftPx: bounds,
      cropRectTopLeftPx: { x: 0, y: 0, width, height },
    },
    ...(resolvedApp ? { adaptedAppTarget: resolvedApp } : { adaptedAppTarget: undefined }),
  };
}
