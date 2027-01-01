// @policy-table
/**
 * Pure declarative tables and thin PEP wrappers for controlling a touch-screen host
 * (`platform=android`, `videoTarget.kind === 'android-display'`), delegating decisions
 * and gesture event generation to zero-import `v3` WASM op `49`.
 */

import { makeV3Chip } from '../chips/v3-chip-wasm.js';
import type {
  RemoteWindowAndroidAction,
  RemoteWindowInputEventPayload,
  RemoteWindowStreamTargetManifest,
} from '../connection/remote-window-protocol';

export type AndroidHostQuickActionGroup = 'nav' | 'system' | 'device';

export interface AndroidHostQuickActionDescriptor {
  readonly action: RemoteWindowAndroidAction;
  readonly label: string;
  readonly shortLabel: string;
  readonly group: AndroidHostQuickActionGroup;
}

export type RemoteWindowPointerInputEvent = Extract<
  RemoteWindowInputEventPayload['event'],
  { kind: 'pointer' }
>;

export type AndroidRemoteTargetCandidate = {
  readonly videoTarget?: {
    readonly kind?: string;
    readonly windowBoundsTopLeftPx?: {
      readonly width?: number;
      readonly height?: number;
    };
  };
  readonly capture?: {
    readonly coordinateSpace?: string;
  };
  readonly sourcePixelWidth?: number;
  readonly sourcePixelHeight?: number;
  readonly displayRotationDeg?: 0 | 90 | 180 | 270;
};

export interface VirtualPinchParams {
  readonly centerNormX: number;
  readonly centerNormY: number;
  readonly startSpread: number;
  readonly endSpread: number;
  readonly steps?: number;
  readonly basePointerId?: number;
  readonly viewportWidth?: number;
  readonly viewportHeight?: number;
}

export interface DragSwipeParams {
  readonly startNormX: number;
  readonly startNormY: number;
  readonly endNormX: number;
  readonly endNormY: number;
  readonly steps?: number;
  readonly pointerId?: number;
  readonly viewportWidth?: number;
  readonly viewportHeight?: number;
}

export const ANDROID_HOST_QUICK_ACTIONS: readonly AndroidHostQuickActionDescriptor[] = Object.freeze([
  Object.freeze({ action: 'back', label: '返回', shortLabel: '返回', group: 'nav' }),
  Object.freeze({ action: 'home', label: '主页', shortLabel: '主页', group: 'nav' }),
  Object.freeze({ action: 'recents', label: '多任务', shortLabel: '多任务', group: 'nav' }),
  Object.freeze({ action: 'notifications', label: '通知栏', shortLabel: '通知', group: 'system' }),
  Object.freeze({ action: 'quick-settings', label: '快捷设置', shortLabel: '快捷', group: 'system' }),
  Object.freeze({ action: 'lock', label: '锁屏', shortLabel: '锁屏', group: 'device' }),
  Object.freeze({ action: 'wake', label: '唤醒', shortLabel: '唤醒', group: 'device' }),
  Object.freeze({ action: 'power', label: '电源', shortLabel: '电源', group: 'device' }),
  Object.freeze({ action: 'volume-up', label: '音量+', shortLabel: '音量+', group: 'device' }),
  Object.freeze({ action: 'volume-down', label: '音量-', shortLabel: '音量-', group: 'device' }),
  Object.freeze({ action: 'rotate', label: '旋转', shortLabel: '旋转', group: 'device' }),
]);

export interface AndroidFullscreenNavActionDescriptor {
  readonly action: 'back' | 'home' | 'recents';
  readonly label: string;
  readonly symbol: string;
}

export const ANDROID_FULLSCREEN_THREE_BUTTON_ACTIONS: readonly AndroidFullscreenNavActionDescriptor[] = Object.freeze([
  Object.freeze({ action: 'back', label: '返回', symbol: '◁' }),
  Object.freeze({ action: 'home', label: '主页', symbol: '○' }),
  Object.freeze({ action: 'recents', label: '多任务', symbol: '□' }),
]);

export type AndroidFullscreenChromeMode = 'immersive-three-button' | 'standard-quickbar' | 'none';

export interface AndroidFullscreenChromeModeRow {
  readonly isAndroidTarget: boolean;
  readonly pipActive: boolean | null;
  readonly immersiveFullscreen: boolean | null;
  readonly chromeMode: AndroidFullscreenChromeMode;
}

// @table:decisions id=android_host_controls.android_fullscreen_chrome_mode_table module=android_host_controls object=WorkspaceLayout
export const ANDROID_FULLSCREEN_CHROME_MODE_TABLE: readonly AndroidFullscreenChromeModeRow[] = Object.freeze([
  { isAndroidTarget: false, pipActive: null, immersiveFullscreen: null, chromeMode: 'none' },
  { isAndroidTarget: true, pipActive: true, immersiveFullscreen: null, chromeMode: 'none' },
  { isAndroidTarget: true, pipActive: false, immersiveFullscreen: true, chromeMode: 'immersive-three-button' },
  { isAndroidTarget: true, pipActive: false, immersiveFullscreen: false, chromeMode: 'standard-quickbar' },
]);

export const DEFAULT_TOUCH_FLOATING_ASPECT_RATIO = 9 / 19.5;
export const DEFAULT_DESKTOP_FLOATING_ASPECT_RATIO = 16 / 10;

export type TouchStreamLaunchMode = 'floating-window' | 'tab';

export interface TouchStreamLaunchPolicy {
  readonly showFloatingOption: boolean;
  readonly recommendedLaunchMode: TouchStreamLaunchMode;
  readonly defaultAspectRatio: number;
}

export interface TouchStreamLaunchPolicyRow extends TouchStreamLaunchPolicy {
  readonly isTouchTarget: boolean;
}

// @table:decisions id=android_host_controls.touch_stream_launch_policy_table module=android_host_controls object=InputQueue
export const TOUCH_STREAM_LAUNCH_POLICY_TABLE: readonly TouchStreamLaunchPolicyRow[] = Object.freeze([
  {
    isTouchTarget: true,
    showFloatingOption: true,
    recommendedLaunchMode: 'floating-window',
    defaultAspectRatio: DEFAULT_TOUCH_FLOATING_ASPECT_RATIO,
  },
  {
    isTouchTarget: false,
    showFloatingOption: false,
    recommendedLaunchMode: 'tab',
    defaultAspectRatio: DEFAULT_DESKTOP_FLOATING_ASPECT_RATIO,
  },
]);

const evalTouchHostChip = makeV3Chip<
  Record<string, unknown>,
  Record<string, unknown>
>('touch_host_controls_eval');

function matchChromeRow(
  input: { readonly isAndroidTarget: boolean; readonly immersiveFullscreen: boolean; readonly pipActive: boolean },
  acc: AndroidFullscreenChromeMode | null,
  row: AndroidFullscreenChromeModeRow,
): AndroidFullscreenChromeMode | null {
  const hit = row.isAndroidTarget === input.isAndroidTarget
    && (row.pipActive === null || row.pipActive === input.pipActive)
    && (row.immersiveFullscreen === null || row.immersiveFullscreen === input.immersiveFullscreen);
  return acc ?? ((hit && row.chromeMode) || null);
}

export function resolveAndroidFullscreenChromeMode(
  input: {
    readonly isAndroidTarget: boolean;
    readonly immersiveFullscreen: boolean;
    readonly pipActive: boolean;
  },
  table: readonly AndroidFullscreenChromeModeRow[] = ANDROID_FULLSCREEN_CHROME_MODE_TABLE,
): AndroidFullscreenChromeMode {
  const useWasm = table === ANDROID_FULLSCREEN_CHROME_MODE_TABLE;
  const wasmOut = (useWasm && evalTouchHostChip({
    op: 'fullscreen-chrome-mode',
    isMobileTarget: Boolean(input.isAndroidTarget),
    pipActive: Boolean(input.pipActive),
    immersiveFullscreen: Boolean(input.immersiveFullscreen),
  })) as { mode?: AndroidFullscreenChromeMode } | false;
  function step(acc: AndroidFullscreenChromeMode | null, row: AndroidFullscreenChromeModeRow) {
    return matchChromeRow(input, acc, row);
  }
  return (wasmOut && wasmOut.mode) || table.reduce(step, null) || 'none';
}

export function isAndroidRemoteTarget(
  target: AndroidRemoteTargetCandidate | RemoteWindowStreamTargetManifest | null | undefined,
): boolean {
  return (evalTouchHostChip({
    op: 'is-target',
    videoKind: target?.videoTarget?.kind ?? null,
    coordSpace: target?.capture?.coordinateSpace ?? null,
  }) as { isTarget: boolean }).isTarget;
}

export function isTouchScreenHostOrTarget(input: {
  readonly hostCapabilities?: readonly string[] | null;
  readonly target?: AndroidRemoteTargetCandidate | RemoteWindowStreamTargetManifest | null;
}): boolean {
  const out = evalTouchHostChip({
    op: 'is-touch-host-or-target',
    hostCapabilities: (input.hostCapabilities && Array.from(input.hostCapabilities)) || [],
    videoKind: input.target?.videoTarget?.kind ?? null,
    coordSpace: input.target?.capture?.coordinateSpace ?? null,
  }) as { isTouch: boolean };
  return out.isTouch;
}

export function resolveTouchStreamLaunchPolicy(
  isTouchTarget: boolean,
  table: readonly TouchStreamLaunchPolicyRow[] = TOUCH_STREAM_LAUNCH_POLICY_TABLE,
): TouchStreamLaunchPolicy {
  const useWasm = table === TOUCH_STREAM_LAUNCH_POLICY_TABLE;
  const wasmOut = (useWasm && evalTouchHostChip({
    op: 'launch-policy',
    isTouchTarget: Boolean(isTouchTarget),
  })) as TouchStreamLaunchPolicy | false;
  function pickRow(acc: TouchStreamLaunchPolicyRow | null, row: TouchStreamLaunchPolicyRow) {
    return acc ?? ((row.isTouchTarget === isTouchTarget && row) || null);
  }
  const picked = (!wasmOut && (table.reduce(pickRow, null) ?? table[table.length - 1])) || null;
  return (wasmOut && wasmOut) || {
    showFloatingOption: picked!.showFloatingOption,
    recommendedLaunchMode: picked!.recommendedLaunchMode,
    defaultAspectRatio: picked!.defaultAspectRatio,
  };
}

export function resolveAndroidStageAspectRatio(
  target: AndroidRemoteTargetCandidate | RemoteWindowStreamTargetManifest | null | undefined,
): number {
  const out = evalTouchHostChip({
    op: 'stage-aspect-ratio',
    sourcePixelWidth: target?.sourcePixelWidth ?? null,
    sourcePixelHeight: target?.sourcePixelHeight ?? null,
    boundWidth: target?.videoTarget?.windowBoundsTopLeftPx?.width ?? null,
    boundHeight: target?.videoTarget?.windowBoundsTopLeftPx?.height ?? null,
    rotationDeg: target?.displayRotationDeg ?? 0,
  }) as { aspectRatio: number };
  return out.aspectRatio;
}

interface WirePointerEvent {
  readonly phase: 'down' | 'move' | 'up';
  readonly pointerId: number;
  readonly button: 'left' | 'none';
  readonly buttons: number;
  readonly x: number;
  readonly y: number;
  readonly normalizedX: number;
  readonly normalizedY: number;
}

function toPointerInputEvent(ev: WirePointerEvent): RemoteWindowPointerInputEvent {
  return { kind: 'pointer', ...ev };
}

function evalPointerSequence(
  op: 'virtual-pinch-events' | 'drag-swipe-events',
  idKey: 'basePointerId' | 'pointerId',
  rawId: number | undefined,
  params: Record<string, unknown>,
): RemoteWindowPointerInputEvent[] {
  const out = evalTouchHostChip({
    ...params,
    op,
    steps: params.steps ?? null,
    [idKey]: rawId ?? null,
    viewportWidth: params.viewportWidth ?? null,
    viewportHeight: params.viewportHeight ?? null,
  }) as { events: WirePointerEvent[] };
  return Array.from(out.events, toPointerInputEvent);
}

export function buildVirtualPinchPointerEvents(
  params: VirtualPinchParams,
): RemoteWindowPointerInputEvent[] {
  return evalPointerSequence('virtual-pinch-events', 'basePointerId', params.basePointerId, { ...params });
}

export function buildDragSwipePointerEvents(
  params: DragSwipeParams,
): RemoteWindowPointerInputEvent[] {
  return evalPointerSequence('drag-swipe-events', 'pointerId', params.pointerId, { ...params });
}
