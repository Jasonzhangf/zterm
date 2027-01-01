// @policy-table
import {
  canonicalAppIdentityMatches,
  isDesktopDisplayTarget,
  isRemoteWindowBrowserTarget,
  resolveCanonicalAppTarget,
  resolveRemoteWindowImeLiftPlan,
} from '@zterm/shared';
import { makeV3Chip } from '@zterm/shared/chips/v3-chip-wasm';
import { findFirstInList, mapList } from '../components/terminal/remote-window-overlay-geometry';
import { resolveVirtualDisplayMaxLongEdge } from '../lib/harmony-continuation-policy';
import type { AndroidWorkspaceState, RemoteWindowStreamTargetManifest } from '../lib/types';
import { APPLICATION_BINDINGS } from './workspace-stream-target.tables.generated';

const evalStreamTarget = makeV3Chip<Record<string, unknown>, Record<string, unknown>>(
  'workspace_stream_target_eval',
);

function pickBool<T>(flag: boolean, whenTrue: T, whenFalse: T): T {
  const table: Record<'true' | 'false', T> = { true: whenTrue, false: whenFalse };
  return table[String(flag) as 'true' | 'false'];
}

function callBool<T>(flag: boolean, whenTrue: { (): T }, whenFalse: { (): T }): T {
  return pickBool(flag, whenTrue, whenFalse)();
}

function filterList<T>(items: readonly T[], predicate: { (item: T): boolean }): T[] {
  const out: T[] = [];
  function step(index: number): T[] {
    return callBool(
      index >= items.length,
      function done() { return out; },
      function next() {
        const item = items[index]!;
        callBool(
          predicate(item),
          function keep() { out.push(item); },
          function skip() {},
        );
        return step(index + 1);
      },
    );
  }
  return step(0);
}

type AppRef = SavedApplication & { targetRef: string };

export function sameApplication(saved: AppRef, current: AppRef): boolean | undefined {
  const res = evalStreamTarget({
    op: 'same-application',
    savedBundleId: saved.appBundleId ?? '',
    currentBundleId: current.appBundleId ?? '',
    savedOwner: saved.ownerName ?? '',
    currentOwner: current.ownerName ?? '',
    savedTitle: saved.title ?? '',
    currentTitle: current.title ?? '',
  });
  return callBool(
    res.same === false,
    function mismatch() { return false; },
    function checkCanonical() { return canonicalAppIdentityMatches(saved, current); },
  );
}

export function releaseRecycledWindow(layout: AndroidWorkspaceState, selected: AppRef & { connectionRef: string }) {
  function updatePane(pane: AndroidWorkspaceState['panes'][number]): AndroidWorkspaceState['panes'][number] {
    function isActiveTab(tab: AndroidWorkspaceState['panes'][number]['tabs'][number]): boolean {
      return tab.id === pane.activeTabId;
    }
    const active = findFirstInList(pane.tabs, isActiveTab);
    const saved = active?.content;
    return callBool(
      Boolean(active && saved && saved.kind !== 'tui'),
      function checkRelease() {
        const nonTui = saved as Exclude<NonNullable<typeof saved>, { kind: 'tui' }>;
        const releaseKey = evalStreamTarget({
          op: 'release-recycled-window',
          savedConnectionRef: nonTui.connectionRef,
          selectedConnectionRef: selected.connectionRef,
          savedTargetRef: nonTui.targetRef,
          selectedTargetRef: selected.targetRef,
          tabId: active!.id,
          sameApp: sameApplication(nonTui, selected) ?? null,
        }).releaseKey as string | null | undefined;
        return callBool(
          Boolean(releaseKey),
          function release() {
            function rewriteTab(tab: AndroidWorkspaceState['panes'][number]['tabs'][number]) {
              return pickBool(
                tab !== active,
                tab,
                { ...tab, content: { ...nonTui, targetRef: releaseKey! } },
              );
            }
            return { ...pane, tabs: mapList(pane.tabs, rewriteTab) };
          },
          function keep() { return pane; },
        );
      },
      function keep() { return pane; },
    );
  }
  return { ...layout, panes: mapList(layout.panes, updatePane) };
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

const VIRTUAL_DISPLAY_ID_REGEX = new RegExp('^app-window:0:display:virtual:([1-9]\\d{2,3})x([1-9]\\d{2,3})$');
const DESKTOP_REF_REGEX = new RegExp('^(?:app-window:0:display:|display:)');

function resolveVirtualDisplayStreamTarget(
  targets: readonly RemoteWindowStreamTargetManifest[],
  streamTargetId: string,
  kind: WorkspaceStreamTargetKind,
  saved?: SavedApplication,
  reserved: ReadonlySet<string> = new Set(),
): RemoteWindowStreamTargetManifest | null {
  const size = VIRTUAL_DISPLAY_ID_REGEX.exec(streamTargetId);
  const templates = filterList(targets, isWorkspaceVirtualDisplayTarget);
  const template = pickBool(Boolean(size && templates.length === 1), templates[0]!, null);
  const adaptedApp = callBool(
    Boolean(template && saved?.adaptedAppRef),
    function resolveAdapted() {
      return resolveWorkspaceStreamTarget(
        targets,
        saved!.adaptedAppRef!,
        kind,
        {
          appBundleId: saved!.adaptedAppBundleId,
          ownerName: saved!.adaptedAppOwnerName,
          title: saved!.adaptedAppTitle,
        },
        reserved,
      );
    },
    function noAdapted() { return null; },
  );
  const requestedSize = callBool(
    Boolean(size),
    function parseSize() { return { width: Number(size![1]), height: Number(size![2]) }; },
    function noSize() { return null; },
  );
  const resized = callBool(
    Boolean(template && requestedSize && !saved?.adaptedAppRef && kind === 'stream'),
    function resize() { return resolveWorkspaceVirtualDisplaySize(template!, requestedSize!); },
    function noResize() { return null; },
  );
  return callBool(
    Boolean(template && requestedSize),
    function resolved() {
      return callBool(
        Boolean(saved?.adaptedAppRef),
        function withAdapted() {
          return callBool(
            Boolean(adaptedApp),
            function buildAdapted() { return resolveWorkspaceVirtualDisplaySize(template!, requestedSize!, adaptedApp); },
            function missAdapted() { return null; },
          );
        },
        function plain() {
          return pickBool(
            Boolean(resized && template!.streamTargetId === streamTargetId),
            template,
            resized,
          );
        },
      );
    },
    function missing() { return null; },
  );
}

function isPlainDesktopTarget(target: RemoteWindowStreamTargetManifest): boolean {
  return isDesktopDisplayTarget(target) && !isWorkspaceVirtualDisplayTarget(target);
}

function resolveDesktopStreamCandidate(
  eligible: readonly RemoteWindowStreamTargetManifest[],
  streamTargetId: string,
): RemoteWindowStreamTargetManifest | null {
  const desktops = filterList(eligible, isPlainDesktopTarget);
  const suffix = streamTargetId.replace(/^app-window:0:/, '');
  function matchesSuffix(target: RemoteWindowStreamTargetManifest): boolean {
    return target.videoTarget.windowId === suffix || target.streamTargetId.endsWith(suffix);
  }
  const bySuffix = filterList(desktops, matchesSuffix);
  return pickBool(
    bySuffix.length === 1,
    bySuffix[0]!,
    pickBool(desktops.length === 1, desktops[0]!, null),
  );
}

function resolveStandardStreamTarget(
  targets: readonly RemoteWindowStreamTargetManifest[],
  streamTargetId: string,
  kind: WorkspaceStreamTargetKind,
  saved?: SavedApplication,
  reserved: ReadonlySet<string> = new Set(),
): RemoteWindowStreamTargetManifest | null {
  function isEligible(target: RemoteWindowStreamTargetManifest): boolean {
    return kind !== 'host-browser' || isRemoteWindowBrowserTarget(target);
  }
  const eligible = filterList(targets, isEligible);
  const isDesktopRef = DESKTOP_REF_REGEX.test(streamTargetId);
  function isExactMatch(target: RemoteWindowStreamTargetManifest): boolean {
    const same = sameApplication({ ...saved, targetRef: streamTargetId }, { ...target.videoTarget, targetRef: target.streamTargetId });
    return target.streamTargetId === streamTargetId && same !== false;
  }
  const exact = filterList(eligible, isExactMatch);
  const desktopMatch = callBool(
    exact.length === 0 && isDesktopRef && kind === 'stream',
    function findDesktop() { return resolveDesktopStreamCandidate(eligible, streamTargetId); },
    function noDesktop() { return null; },
  );
  const exactOffScreen = exact.length === 1 && exact[0]!.videoTarget.isOnScreen === false;
  const fallbackBundleId = pickBool(exact.length === 1, exact[0]?.videoTarget.appBundleId, undefined);
  const fallbackOwnerName = pickBool(exact.length === 1, exact[0]?.videoTarget.ownerName, undefined);
  const canonicalCandidate = desktopMatch ?? resolveCanonicalAppTarget({
    saved: {
      targetRef: streamTargetId,
      appBundleId: saved?.appBundleId || fallbackBundleId,
      ownerName: saved?.ownerName || fallbackOwnerName,
      title: saved?.title,
    },
    targets: eligible,
    reserved,
  });
  const available = canonicalCandidate !== null && (!exactOffScreen || canonicalCandidate.videoTarget.isOnScreen === true);
  const action = evalStreamTarget({
    op: 'resolve-target',
    exactCount: Math.min(exact.length, 2),
    exactOffScreen,
    canonicalAvailable: available,
  }).action as 'keep' | 'rebind' | 'missing';
  const byAction: Record<'keep' | 'rebind' | 'missing', RemoteWindowStreamTargetManifest | null> = {
    keep: exact[0] ?? null,
    rebind: canonicalCandidate,
    missing: null,
  };
  return byAction[action];
}

export function resolveWorkspaceStreamTarget(
  targets: readonly RemoteWindowStreamTargetManifest[],
  streamTargetId: string,
  kind: WorkspaceStreamTargetKind,
  saved?: SavedApplication,
  reserved: ReadonlySet<string> = new Set(),
): RemoteWindowStreamTargetManifest | null {
  return callBool(
    streamTargetId.startsWith('app-window:0:' + VIRTUAL_DISPLAY_TARGET_PREFIX),
    function virtualTarget() { return resolveVirtualDisplayStreamTarget(targets, streamTargetId, kind, saved, reserved); },
    function standardTarget() { return resolveStandardStreamTarget(targets, streamTargetId, kind, saved, reserved); },
  );
}

function isValidU32Dimension(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0 && value <= 0xffffffff;
}

export function validateWorkspaceVirtualDisplaySize(size: { width: number; height: number }): string | null {
  const width = pickBool(isValidU32Dimension(size.width), size.width, 0);
  const height = pickBool(isValidU32Dimension(size.height), size.height, 0);
  const err = evalStreamTarget({
    op: 'validate-virtual-display-size',
    width,
    height,
  }).error;
  return (err as string | null | undefined) ?? null;
}

function measureBestDomViewport(): { width: number; height: number } | null {
  const candidates = callBool(
    typeof document === 'undefined',
    function noDoc() { return [] as HTMLElement[]; },
    function readDoc() {
      return Array.from(document.querySelectorAll<HTMLElement>(
        '[data-testid="workspace-stream-pane"], [data-pane-active] .workspace-pane:not([data-preview]), .workspace-pane:not([data-preview]), [data-testid="remote-window-stage"]',
      ));
    },
  );
  function pickBest(index: number, acc: { width: number; height: number; area: number } | null): { width: number; height: number } | null {
    return callBool(
      index >= candidates.length,
      function done() {
        return callBool(
          Boolean(acc),
          function some() { return { width: acc!.width, height: acc!.height }; },
          function none() { return null; },
        );
      },
      function check() {
        const el = candidates[index]!;
        const width = el.clientWidth;
        const height = el.clientHeight;
        const area = width * height;
        const valid = width > 100 && height > 100 && (!acc || area > acc.area);
        const nextAcc = pickBool(valid, { width, height, area }, acc);
        return pickBest(index + 1, nextAcc);
      },
    );
  }
  return pickBest(0, null);
}

function measureWindowFallbackViewport(): { width: number; height: number } {
  const hasWindow = typeof window !== 'undefined' && window.innerWidth > 0 && window.innerHeight > 0;
  return callBool(
    hasWindow,
    function fromWindow() {
      const isPortraitPhone = window.innerWidth <= 600 && window.innerHeight > window.innerWidth;
      return {
        width: window.innerWidth,
        height: pickBool(isPortraitPhone, Math.max(320, Math.round(window.innerHeight * 0.67)), window.innerHeight),
      };
    },
    function fallback() { return { width: 412, height: 614 }; },
  );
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
  return Math.max(0, Math.round(winHeight - vvHeight) * Number(vvHeight > 0 && winHeight > 0));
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
  return evalStreamTarget({
    op: 'active-soft-keyboard-inset',
    keyboardOcclusionPx: Math.round(plan.effectiveKeyboardOcclusionPx),
    bottomInsetPx: Math.round(overlayIme?.bottomInsetPx ?? 0),
    bottomChromeInsetPx: Math.round(overlayIme?.bottomChromeInsetPx ?? 0),
    platformKeyboardInsetPx: readWindowHarmonyKeyboardInsetPx(),
    visualViewportDeltaPx: readVisualViewportKeyboardInsetPx(),
  }).insetPx as number;
}

export function isMobileSoftKeyboardActive(overlayIme?: OverlayImeInsetState): boolean {
  return resolveActiveSoftKeyboardInsetPx(overlayIme) > 0;
}

export function measureStreamContainerViewport(
  el?: HTMLElement | null,
  options?: { keyboardInsetPx?: number },
): { width: number; height: number } {
  const base = callBool(
    Boolean(el && el.clientWidth > 100 && el.clientHeight > 100),
    function fromEl() { return { width: el!.clientWidth, height: el!.clientHeight }; },
    function fromFallback() { return measureBestDomViewport() ?? measureWindowFallbackViewport(); },
  );
  const keyboardInsetPx = Math.max(0, Math.round(options?.keyboardInsetPx ?? 0));
  const hasWindow = typeof window !== 'undefined';
  const profileHeightRaw = Number(
    hasWindow && (window as Window & { __ZTERM_HARMONY_DEVICE_PROFILE?: { heightVp?: number } }).__ZTERM_HARMONY_DEVICE_PROFILE?.heightVp,
  ) || 0;
  const profileHeight = profileHeightRaw * Number(Number.isFinite(profileHeightRaw) && profileHeightRaw > 0);
  const winHeight = Number(hasWindow && window.innerHeight > 0 && window.innerHeight) || 0;
  const maxHeight = Math.max(winHeight, profileHeight);
  const addedHeight = base.height + keyboardInsetPx;
  const restoredHeight = pickBool(maxHeight > 0, Math.min(maxHeight, addedHeight), addedHeight);
  return { width: base.width, height: pickBool(keyboardInsetPx > 0, restoredHeight, base.height) };
}

export function computeAdaptiveVirtualDisplaySize(
  containerWidth: number,
  containerHeight: number,
  deviceType?: string,
): { width: number; height: number } {
  const safeW = pickBool(Number.isFinite(containerWidth) && containerWidth > 0, containerWidth, 412);
  const safeH = pickBool(Number.isFinite(containerHeight) && containerHeight > 0, containerHeight, 915);
  const dpr = callBool(
    typeof window !== 'undefined' && Number.isFinite(window.devicePixelRatio),
    function readDpr() { return window.devicePixelRatio; },
    function unitDpr() { return 1; },
  );
  const maxLong = resolveVirtualDisplayMaxLongEdge(safeW, safeH, deviceType);
  const res = evalStreamTarget({
    op: 'compute-adaptive-virtual-display-size',
    containerWidth: safeW,
    containerHeight: safeH,
    devicePixelRatio: dpr,
    maxLongEdge: maxLong,
  });
  return { width: res.width as number, height: res.height as number };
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
  const resolvedApp = pickBool(
    Boolean(
      adaptedAppTarget
      && adaptedAppTarget.videoTarget.kind === 'app-window'
      && (adaptedAppTarget.videoTarget.pid > 0 || adaptedAppTarget.videoTarget.windowId === 'browser:auto'),
    ),
    adaptedAppTarget ?? undefined,
    undefined,
  );
  const adaptedLabel = pickBool(
    Boolean(resolvedApp),
    resolvedApp?.videoTarget.ownerName || resolvedApp?.videoTarget.title || null,
    null,
  );
  const res = evalStreamTarget({
    op: 'resolve-virtual-display-size',
    isVirtualTarget: isWorkspaceVirtualDisplayTarget(target),
    width: Math.trunc(size.width),
    height: Math.trunc(size.height),
    adaptedLabel,
  });
  const spec = res.resolved as { windowId: string; streamTargetId: string; title: string } | null | undefined;
  return callBool(
    Boolean(spec),
    function buildManifest() {
      const { width, height } = size;
      const bounds = { ...target.videoTarget.windowBoundsTopLeftPx, width, height };
      const baseManifest = {
        ...target,
        capture: { ...target.capture, displayBoundsTopLeftPx: bounds },
        streamTargetId: spec!.streamTargetId,
        videoTarget: {
          ...target.videoTarget,
          windowId: spec!.windowId,
          title: spec!.title,
          windowBoundsTopLeftPx: bounds,
          cropRectTopLeftPx: { x: 0, y: 0, width, height },
        },
      };
      return pickBool(
        Boolean(resolvedApp),
        { ...baseManifest, adaptedAppTarget: resolvedApp },
        { ...baseManifest, adaptedAppTarget: undefined },
      );
    },
    function invalid() { return null; },
  );
}

export { APPLICATION_BINDINGS };
