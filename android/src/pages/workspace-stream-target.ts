import { APPLICATION_BINDINGS } from './workspace-stream-target.tables.generated';
// @policy-table
import { resolveVirtualDisplayMaxLongEdge } from '../lib/harmony-continuation-policy';
import { decideWorkspaceExact } from '@zterm/shared/workspace/workspace-policy-wasm';
/// <reference path="../../../packages/shared/src/workspace/workspace-core-wasm.d.ts" />
import { workspaceDisplaySize } from 'virtual:zterm-workspace-core';
import {
  canonicalAppIdentityMatches,
  isDesktopDisplayTarget,
  isRemoteWindowBrowserTarget,
  resolveCanonicalAppTarget,
  resolveRemoteWindowImeLiftPlan,
} from '@zterm/shared';
import type { AndroidWorkspaceState, RemoteWindowStreamTargetManifest } from '../lib/types';

type AppRef = SavedApplication & { targetRef: string };

export function sameApplication(saved: AppRef, current: AppRef): boolean | undefined {
  const sb = saved.appBundleId?.trim().toLowerCase();
  const cb = current.appBundleId?.trim().toLowerCase();
  return sb && cb && sb !== 'unknown-app' && cb !== 'unknown-app' && sb !== cb
    ? false
    : canonicalAppIdentityMatches(saved, current);
}

export function releaseRecycledWindow(layout: AndroidWorkspaceState, selected: AppRef & { connectionRef: string }) {
  // Keep the application slot, but retire a locator now assigned to another app.
  const panes = layout.panes.map(pane => {
    const active = pane.tabs.find(tab => tab.id === pane.activeTabId);
    const saved = active?.content;
    return active && saved && saved.kind !== 'tui' && saved.connectionRef === selected.connectionRef
      && saved.targetRef === selected.targetRef && sameApplication(saved, selected) === false
      ? {
        ...pane,
        tabs: pane.tabs.map(tab => tab !== active ? tab : {
          ...tab,
          content: { ...saved, targetRef: 'app-binding:' + tab.id },
        }),
      }
      : pane;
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
  return !isWorkspaceVirtualDisplayTarget(target)
    && (target.videoTarget.kind === 'iterm2-pane'
      || TERMINAL_APP_BUNDLE_IDS.has(target.videoTarget.appBundleId?.trim() || ''));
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


function resolveVirtualDisplayStreamTarget(
  targets: readonly RemoteWindowStreamTargetManifest[],
  streamTargetId: string,
  kind: WorkspaceStreamTargetKind,
  saved?: SavedApplication,
  reserved: ReadonlySet<string> = new Set(),
): RemoteWindowStreamTargetManifest | null {
  const size = /^app-window:0:display:virtual:([1-9]\d{2,3})x([1-9]\d{2,3})$/.exec(streamTargetId);
  const templates = targets.filter(isWorkspaceVirtualDisplayTarget);
  const template = size && templates.length === 1 ? templates[0]! : null;
  const adaptedApp = template && saved?.adaptedAppRef
    ? resolveWorkspaceStreamTarget(
      targets,
      saved.adaptedAppRef,
      kind,
      {
        appBundleId: saved.adaptedAppBundleId,
        ownerName: saved.adaptedAppOwnerName,
        title: saved.adaptedAppTitle,
      },
      reserved,
    )
    : null;
  const requestedSize = size ? { width: Number(size[1]), height: Number(size[2]) } : null;
  const resized = template && requestedSize && !saved?.adaptedAppRef && kind === 'stream'
    ? resolveWorkspaceVirtualDisplaySize(template, requestedSize)
    : null;
  return !template || !requestedSize
    ? null
    : saved?.adaptedAppRef
      ? (adaptedApp ? resolveWorkspaceVirtualDisplaySize(template, requestedSize, adaptedApp) : null)
      : resized && template.streamTargetId === streamTargetId
        ? template
        : resized;
}

function resolveDesktopStreamCandidate(
  eligible: readonly RemoteWindowStreamTargetManifest[],
  streamTargetId: string,
): RemoteWindowStreamTargetManifest | null {
  const desktops = eligible.filter((t) => isDesktopDisplayTarget(t) && !isWorkspaceVirtualDisplayTarget(t));
  const suffix = streamTargetId.replace(/^app-window:0:/, '');
  const bySuffix = desktops.filter((t) => t.videoTarget.windowId === suffix || t.streamTargetId.endsWith(suffix));
  return bySuffix.length === 1 ? bySuffix[0]! : (desktops.length === 1 ? desktops[0]! : null);
}

function resolveStandardStreamTarget(
  targets: readonly RemoteWindowStreamTargetManifest[],
  streamTargetId: string,
  kind: WorkspaceStreamTargetKind,
  saved?: SavedApplication,
  reserved: ReadonlySet<string> = new Set(),
): RemoteWindowStreamTargetManifest | null {
  const eligible = targets.filter(target => kind !== 'host-browser' || isRemoteWindowBrowserTarget(target));
  const isDesktopRef = /^(?:app-window:0:display:|display:)/.test(streamTargetId);
  const identity = (t: RemoteWindowStreamTargetManifest) =>
    sameApplication({ ...saved, targetRef: streamTargetId }, { ...t.videoTarget, targetRef: t.streamTargetId });
  const exact = eligible.filter(t => t.streamTargetId === streamTargetId && identity(t) !== false);
  const desktopMatch = exact.length === 0 && isDesktopRef && kind === 'stream'
    ? resolveDesktopStreamCandidate(eligible, streamTargetId)
    : null;
  const exactOffScreen = exact.length === 1 && exact[0]!.videoTarget.isOnScreen === false;
  // The host lists windows front-to-back. Keep distinct live siblings reserved
  // for their own slots. Never substitute a desktop, composite or another host.
  const canonicalCandidate = desktopMatch ?? resolveCanonicalAppTarget({
    saved: {
      targetRef: streamTargetId,
      appBundleId: saved?.appBundleId || (exact.length === 1 ? exact[0]!.videoTarget.appBundleId : undefined),
      ownerName: saved?.ownerName || (exact.length === 1 ? exact[0]!.videoTarget.ownerName : undefined),
      title: saved?.title,
    },
    targets: eligible,
    reserved,
  });
  const available = canonicalCandidate !== null && (!exactOffScreen || canonicalCandidate.videoTarget.isOnScreen === true);
  const rule = decideWorkspaceExact(APPLICATION_BINDINGS, {
    exact: Math.min(exact.length, 2),
    exactOffScreen,
    available,
  });
  return rule.action === 'keep'
    ? exact[0]!
    : rule.action === 'rebind'
      ? canonicalCandidate
      : null;
}

export function resolveWorkspaceStreamTarget(
  targets: readonly RemoteWindowStreamTargetManifest[],
  streamTargetId: string,
  kind: WorkspaceStreamTargetKind,
  saved?: SavedApplication,
  reserved: ReadonlySet<string> = new Set(),
): RemoteWindowStreamTargetManifest | null {
  return streamTargetId.startsWith('app-window:0:' + VIRTUAL_DISPLAY_TARGET_PREFIX)
    ? resolveVirtualDisplayStreamTarget(targets, streamTargetId, kind, saved, reserved)
    : resolveStandardStreamTarget(targets, streamTargetId, kind, saved, reserved);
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

function measureBestDomViewport(): { width: number; height: number } | null {
  const candidates = typeof document === 'undefined'
    ? []
    : Array.from(document.querySelectorAll<HTMLElement>(
      '[data-testid="workspace-stream-pane"], [data-pane-active] .workspace-pane:not([data-preview]), .workspace-pane:not([data-preview]), [data-testid="remote-window-stage"]',
    ));
  const best = candidates
    .map((candidate) => {
      const width = candidate.clientWidth;
      const height = candidate.clientHeight;
      return { width, height, area: width * height };
    })
    .filter((candidate) => candidate.width > 100 && candidate.height > 100)
    .reduce<{ width: number; height: number; area: number } | null>(
      (acc, candidate) => (!acc || candidate.area > acc.area ? candidate : acc),
      null,
    );
  return best ? { width: best.width, height: best.height } : null;
}

function measureWindowFallbackViewport(): { width: number; height: number } {
  const hasWindow = typeof window !== 'undefined' && window.innerWidth > 0 && window.innerHeight > 0;
  const isPortraitPhone = hasWindow && window.innerWidth <= 600 && window.innerHeight > window.innerWidth;
  return hasWindow
    ? {
      width: window.innerWidth,
      height: isPortraitPhone ? Math.max(320, Math.round(window.innerHeight * 0.67)) : window.innerHeight,
    }
    : { width: 412, height: 614 };
}

export interface OverlayImeInsetState {
  readonly keyboardOcclusionPx?: number;
  readonly bottomInsetPx?: number;
  readonly bottomChromeInsetPx?: number;
}

function readWindowHarmonyKeyboardInsetPx(): number {
  const hasWindow = typeof window !== 'undefined';
  const raw = hasWindow && (window as Window & { __ZTERM_HARMONY_KEYBOARD_INSET_PX?: unknown }).__ZTERM_HARMONY_KEYBOARD_INSET_PX;
  const num = Number(raw) || 0;
  return Math.max(0, Math.round(num * Number(typeof raw === 'number' && Number.isFinite(num))));
}

function readVisualViewportKeyboardInsetPx(): number {
  const hasWindow = typeof window !== 'undefined';
  const vvHeight = Number(hasWindow && window.visualViewport && window.visualViewport.height) || 0;
  const winHeight = Number(hasWindow && window.innerHeight) || 0;
  const delta = Math.round(winHeight - vvHeight) * Number(vvHeight > 0 && winHeight > 0);
  return delta * Number(delta >= 120);
}

export function resolveActiveSoftKeyboardInsetPx(overlayIme?: OverlayImeInsetState): number {
  const plan = resolveRemoteWindowImeLiftPlan({
    baseSurfaceHeight: 0,
    currentSurfaceHeight: 0,
    baseRectTop: 0,
    baseRectHeight: 0,
    bottomInsetPx: overlayIme?.bottomInsetPx ?? 0,
    bottomChromeInsetPx: overlayIme?.bottomChromeInsetPx ?? 0,
    keyboardOcclusionPx: overlayIme?.keyboardOcclusionPx ?? 0,
    quickBarHeightPx: 0,
    extraBottomDockHeightPx: 0,
    persistentBottomDockReservePx: 0,
    hasPrevAutoPan: false,
    currentPanY: 0,
    prevAutoPanY: 0,
    widthFit: false,
    fullscreenTargetLocked: false,
  });
  const harmonyInset = readWindowHarmonyKeyboardInsetPx();
  const vvDelta = readVisualViewportKeyboardInsetPx();
  return Math.max(plan.effectiveKeyboardOcclusionPx, harmonyInset, vvDelta);
}

export function isMobileSoftKeyboardActive(overlayIme?: OverlayImeInsetState): boolean {
  return resolveActiveSoftKeyboardInsetPx(overlayIme) > 0;
}

export function measureStreamContainerViewport(
  el?: HTMLElement | null,
  options?: { keyboardInsetPx?: number },
): { width: number; height: number } {
  const base = el && el.clientWidth > 100 && el.clientHeight > 100
    ? { width: el.clientWidth, height: el.clientHeight }
    : (measureBestDomViewport() ?? measureWindowFallbackViewport());
  const keyboardInsetPx = Math.max(0, Math.round(options?.keyboardInsetPx ?? 0));
  const hasWindow = typeof window !== 'undefined';
  const profileHeightRaw = Number(
    hasWindow && (window as Window & { __ZTERM_HARMONY_DEVICE_PROFILE?: { heightVp?: number } }).__ZTERM_HARMONY_DEVICE_PROFILE?.heightVp,
  ) || 0;
  const profileHeight = profileHeightRaw * Number(Number.isFinite(profileHeightRaw) && profileHeightRaw > 0);
  const winHeight = Number(hasWindow && window.innerHeight > 0 && window.innerHeight) || 0;
  const maxHeight = Math.max(winHeight, profileHeight);
  const addedHeight = base.height + keyboardInsetPx;
  const restoredHeight = [addedHeight, Math.min(maxHeight, addedHeight)][Number(maxHeight > 0)];
  return { width: base.width, height: [base.height, restoredHeight][Number(keyboardInsetPx > 0)] };
}

export function computeAdaptiveVirtualDisplaySize(
  containerWidth: number,
  containerHeight: number,
  deviceType?: string,
): { width: number; height: number } {
  const safeW = Number.isFinite(containerWidth) && containerWidth > 0 ? containerWidth : 412;
  const safeH = Number.isFinite(containerHeight) && containerHeight > 0 ? containerHeight : 915;
  const dpr = typeof window !== 'undefined' && Number.isFinite(window.devicePixelRatio)
    ? Math.min(2, Math.max(1, window.devicePixelRatio))
    : 1;
  const rawW = Math.max(VIRTUAL_DISPLAY_DIMENSION_MIN, Math.round(safeW * dpr));
  const rawH = Math.max(VIRTUAL_DISPLAY_DIMENSION_MIN, Math.round(safeH * dpr));
  const maxLong = resolveVirtualDisplayMaxLongEdge(safeW, safeH, deviceType);
  const minLong = 360;
  const longSide = Math.max(rawW, rawH);
  const scale = longSide > maxLong ? maxLong / longSide : (longSide < minLong ? minLong / longSide : 1);
  const scaledW = Math.min(maxLong, Math.max(VIRTUAL_DISPLAY_DIMENSION_MIN, Math.round(rawW * scale)));
  const scaledH = Math.min(maxLong, Math.max(VIRTUAL_DISPLAY_DIMENSION_MIN, Math.round(rawH * scale)));
  return { width: scaledW & ~1, height: scaledH & ~1 };
}

export function computePhoneVirtualDisplaySize(
  containerWidth: number,
  containerHeight: number,
): { width: number; height: number } {
  return computeAdaptiveVirtualDisplaySize(containerWidth, containerHeight, 'phone');
}

export function resolveWorkspaceVirtualDisplaySize(
  target: RemoteWindowStreamTargetManifest,
  size: { width: number; height: number },
  adaptedAppTarget?: RemoteWindowStreamTargetManifest | null,
): RemoteWindowStreamTargetManifest | null {
  return !isWorkspaceVirtualDisplayTarget(target) || validateWorkspaceVirtualDisplaySize(size) ? null : (() => {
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
  })();
}

export { APPLICATION_BINDINGS };
