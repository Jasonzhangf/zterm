import { createStorageSchemaTable, createTypedSignalChannel } from '../fsm/storage-schema-table';
import { decideRow } from '../fsm/table-engine';
import type { RemoteWindowInputEventPayload } from '../connection/protocol';

export type RemoteWindowPlayoutPath = 'lan' | 'tailscale' | 'p2p' | 'relay' | 'unknown';

export const GAME_MODE_MAX_FPS_CAP = 144;

export interface GameModePolicyDecision {
  readonly playoutDelaySec: number;
  readonly jitterBufferTargetMs: number;
  readonly defaultFps: number;
  readonly maxFpsCap: number;
  readonly maxBitrateCapBps: number;
  readonly minLanBitrateBps: number;
  readonly keyframeIntervalSec: number;
  readonly maxFrameAgeMs: number;
  readonly forceHardwareKeyboard: boolean;
}

// @table:decisions object=GameModeProfilePolicy module=game-mode-policy
const GAME_MODE_PROFILE_RULES = Object.freeze([
  {
    gameMode: true,
    pathKind: 'lan' as const,
    decision: {
      playoutDelaySec: 0,
      jitterBufferTargetMs: 0,
      defaultFps: 120,
      maxFpsCap: GAME_MODE_MAX_FPS_CAP,
      maxBitrateCapBps: 80_000_000,
      minLanBitrateBps: 25_000_000,
      keyframeIntervalSec: 12,
      maxFrameAgeMs: 24,
      forceHardwareKeyboard: true,
    } satisfies GameModePolicyDecision,
  },
  {
    gameMode: true,
    pathKind: 'tailscale' as const,
    decision: {
      playoutDelaySec: 0.008,
      jitterBufferTargetMs: 8,
      defaultFps: 60,
      maxFpsCap: GAME_MODE_MAX_FPS_CAP,
      maxBitrateCapBps: 35_000_000,
      minLanBitrateBps: 12_000_000,
      keyframeIntervalSec: 12,
      maxFrameAgeMs: 28,
      forceHardwareKeyboard: true,
    } satisfies GameModePolicyDecision,
  },
  {
    gameMode: true,
    pathKind: 'p2p' as const,
    decision: {
      playoutDelaySec: 0.008,
      jitterBufferTargetMs: 8,
      defaultFps: 60,
      maxFpsCap: GAME_MODE_MAX_FPS_CAP,
      maxBitrateCapBps: 35_000_000,
      minLanBitrateBps: 12_000_000,
      keyframeIntervalSec: 12,
      maxFrameAgeMs: 28,
      forceHardwareKeyboard: true,
    } satisfies GameModePolicyDecision,
  },
  {
    gameMode: true,
    pathKind: 'relay' as const,
    decision: {
      playoutDelaySec: 0.016,
      jitterBufferTargetMs: 16,
      defaultFps: 30,
      maxFpsCap: GAME_MODE_MAX_FPS_CAP,
      maxBitrateCapBps: 20_000_000,
      minLanBitrateBps: 6_000_000,
      keyframeIntervalSec: 12,
      maxFrameAgeMs: 36,
      forceHardwareKeyboard: true,
    } satisfies GameModePolicyDecision,
  },
  {
    gameMode: true,
    pathKind: 'unknown' as const,
    decision: {
      playoutDelaySec: 0.016,
      jitterBufferTargetMs: 16,
      defaultFps: 30,
      maxFpsCap: GAME_MODE_MAX_FPS_CAP,
      maxBitrateCapBps: 20_000_000,
      minLanBitrateBps: 6_000_000,
      keyframeIntervalSec: 12,
      maxFrameAgeMs: 36,
      forceHardwareKeyboard: true,
    } satisfies GameModePolicyDecision,
  },
  {
    gameMode: false,
    pathKind: null,
    decision: {
      playoutDelaySec: 0.03,
      jitterBufferTargetMs: 30,
      defaultFps: 60,
      maxFpsCap: GAME_MODE_MAX_FPS_CAP,
      maxBitrateCapBps: 80_000_000,
      minLanBitrateBps: 0,
      keyframeIntervalSec: 12,
      maxFrameAgeMs: 120,
      forceHardwareKeyboard: false,
    } satisfies GameModePolicyDecision,
  },
]);

export function resolveGameModePolicy(
  gameMode: boolean,
  pathKind: RemoteWindowPlayoutPath = 'unknown',
): GameModePolicyDecision {
  return decideRow(
    GAME_MODE_PROFILE_RULES,
    (row) => row.gameMode === gameMode && (row.pathKind === null || row.pathKind === pathKind),
  ).decision;
}

export interface GameModeCapturePolicy {
  readonly capToTargetDisplay: boolean;
  readonly allowZoomAmplification: boolean;
  readonly lockFullscreenViewport: boolean;
}

// @table:decisions object=GameModeProfilePolicy module=game-mode-policy
const GAME_MODE_CAPTURE_POLICY_RULES = Object.freeze([
  {
    gameMode: true,
    policy: {
      capToTargetDisplay: true,
      allowZoomAmplification: false,
      lockFullscreenViewport: true,
    } satisfies GameModeCapturePolicy,
  },
  {
    gameMode: false,
    policy: {
      capToTargetDisplay: false,
      allowZoomAmplification: true,
      lockFullscreenViewport: false,
    } satisfies GameModeCapturePolicy,
  },
]);

export function resolveGameModeCapturePolicy(gameMode: boolean): GameModeCapturePolicy {
  return decideRow(GAME_MODE_CAPTURE_POLICY_RULES, (row) => row.gameMode === gameMode).policy;
}

export function readClientTargetDisplayPixels(): { widthPx: number; heightPx: number } | null {
  if (typeof window === 'undefined' || !window.screen) {
    return null;
  }
  const dpr = Number.isFinite(window.devicePixelRatio) && window.devicePixelRatio > 0
    ? window.devicePixelRatio
    : 1;
  const rawW = Number(window.screen.width) * dpr;
  const rawH = Number(window.screen.height) * dpr;
  if (!Number.isFinite(rawW) || !Number.isFinite(rawH) || rawW <= 0 || rawH <= 0) {
    return null;
  }
  return {
    widthPx: Math.round(rawW),
    heightPx: Math.round(rawH),
  };
}

export function resolveGameModeCaptureBounds(options: {
  gameMode: boolean;
  requestedWidth: number;
  requestedHeight: number;
  targetDisplayWidthPx: number | null;
  targetDisplayHeightPx: number | null;
}): { width: number; height: number } {
  const reqW = Math.max(2, Math.round(options.requestedWidth));
  const reqH = Math.max(2, Math.round(options.requestedHeight));
  const policy = resolveGameModeCapturePolicy(options.gameMode);
  if (!policy.capToTargetDisplay) {
    return { width: reqW, height: reqH };
  }
  const dispW = options.targetDisplayWidthPx;
  const dispH = options.targetDisplayHeightPx;
  if (
    typeof dispW !== 'number'
    || typeof dispH !== 'number'
    || !Number.isFinite(dispW)
    || !Number.isFinite(dispH)
    || dispW <= 0
    || dispH <= 0
  ) {
    return { width: reqW, height: reqH };
  }
  const reqLandscape = reqW >= reqH;
  const dispLandscape = dispW >= dispH;
  const boxW = reqLandscape === dispLandscape ? dispW : dispH;
  const boxH = reqLandscape === dispLandscape ? dispH : dispW;
  const scale = Math.min(1, boxW / reqW, boxH / reqH);
  return {
    width: Math.max(320, Math.round(reqW * scale) & ~1),
    height: Math.max(240, Math.round(reqH * scale) & ~1),
  };
}

export const REMOTE_WINDOW_GAME_MODE_STORAGE_KEY = 'zterm:remote-window-game-mode:v1';
export const REMOTE_WINDOW_PINCH_TO_FULLSCREEN_STORAGE_KEY = 'zterm:remote-window-pinch-to-fullscreen:v1';

export const remoteGameModeSignalChannel = createTypedSignalChannel<boolean>();
export const remotePinchToFullscreenSignalChannel = createTypedSignalChannel<boolean>();

const GAME_MODE_STORAGE_TABLE = createStorageSchemaTable({
  enabled: {
    kind: 'boolean',
    key: REMOTE_WINDOW_GAME_MODE_STORAGE_KEY,
    fallback: false,
  },
  pinchToFullscreen: {
    kind: 'boolean',
    key: REMOTE_WINDOW_PINCH_TO_FULLSCREEN_STORAGE_KEY,
    fallback: false,
  },
});

export function readRemoteWindowGameMode(): boolean {
  return GAME_MODE_STORAGE_TABLE.enabled.read();
}

export function writeRemoteWindowGameMode(enabled: boolean): void {
  GAME_MODE_STORAGE_TABLE.enabled.write(enabled);
  remoteGameModeSignalChannel.publish(enabled);
}

export function readRemoteWindowPinchToFullscreenMode(): boolean {
  return GAME_MODE_STORAGE_TABLE.pinchToFullscreen.read();
}

export function writeRemoteWindowPinchToFullscreenMode(enabled: boolean): void {
  GAME_MODE_STORAGE_TABLE.pinchToFullscreen.write(enabled);
  remotePinchToFullscreenSignalChannel.publish(enabled);
}

// @table:decisions object=GamepadInputProjection module=game-mode-policy
export const STANDARD_GAMEPAD_TO_XUSB_BUTTON_MAP = Object.freeze([
  { index: 0, mask: 0x1000 },  // A
  { index: 1, mask: 0x2000 },  // B
  { index: 2, mask: 0x4000 },  // X
  { index: 3, mask: 0x8000 },  // Y
  { index: 4, mask: 0x0100 },  // LB
  { index: 5, mask: 0x0200 },  // RB
  { index: 8, mask: 0x0020 },  // Back
  { index: 9, mask: 0x0010 },  // Start
  { index: 10, mask: 0x0040 }, // LThumb
  { index: 11, mask: 0x0080 }, // RThumb
  { index: 12, mask: 0x0001 }, // DPad Up
  { index: 13, mask: 0x0002 }, // DPad Down
  { index: 14, mask: 0x0004 }, // DPad Left
  { index: 15, mask: 0x0008 }, // DPad Right
  { index: 16, mask: 0x0400 }, // Guide
] as const);

export interface WebGamepadButtonLike {
  readonly pressed: boolean;
  readonly value?: number;
}

export interface WebGamepadLike {
  readonly index: number;
  readonly id?: string;
  readonly connected?: boolean;
  readonly buttons: ReadonlyArray<WebGamepadButtonLike | undefined>;
  readonly axes: ReadonlyArray<number | undefined>;
}

export type RemoteGamepadInputEvent = Extract<RemoteWindowInputEventPayload['event'], { kind: 'gamepad' }>;

export function normalizeGamepadAxis(value: number | undefined, invertY: boolean, deadzone = 0.08): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return 0;
  }
  const clamped = Math.max(-1, Math.min(1, value));
  if (Math.abs(clamped) < deadzone) {
    return 0;
  }
  const rescaled = ((Math.abs(clamped) - deadzone) / (1 - deadzone)) * Math.sign(clamped);
  const oriented = invertY ? -rescaled : rescaled;
  if (oriented >= 0) {
    return Math.min(32767, Math.round(oriented * 32767));
  }
  return Math.max(-32768, Math.round(oriented * 32768));
}

function normalizeTriggerValue(button: WebGamepadButtonLike | undefined): number {
  if (!button) return 0;
  const raw = typeof button.value === 'number' && Number.isFinite(button.value)
    ? button.value
    : button.pressed ? 1 : 0;
  return Math.max(0, Math.min(255, Math.round(Math.max(0, Math.min(1, raw)) * 255)));
}

export function projectWebGamepadToInputEvent(
  gamepad: WebGamepadLike,
  padIndexOverride?: number,
): RemoteGamepadInputEvent {
  let buttons = 0;
  for (const mapping of STANDARD_GAMEPAD_TO_XUSB_BUTTON_MAP) {
    const btn = gamepad.buttons[mapping.index];
    if (btn && (btn.pressed || (typeof btn.value === 'number' && btn.value > 0.5))) {
      buttons |= mapping.mask;
    }
  }
  const padIndex = Math.max(0, Math.min(3, Math.trunc(padIndexOverride ?? gamepad.index ?? 0)));
  return {
    kind: 'gamepad',
    padIndex,
    connected: gamepad.connected !== false,
    buttons,
    leftTrigger: normalizeTriggerValue(gamepad.buttons[6]),
    rightTrigger: normalizeTriggerValue(gamepad.buttons[7]),
    thumbLx: normalizeGamepadAxis(gamepad.axes[0], false),
    thumbLy: normalizeGamepadAxis(gamepad.axes[1], true),
    thumbRx: normalizeGamepadAxis(gamepad.axes[2], false),
    thumbRy: normalizeGamepadAxis(gamepad.axes[3], true),
  };
}

export function buildGamepadDisconnectEvent(padIndex: number): RemoteGamepadInputEvent {
  return {
    kind: 'gamepad',
    padIndex: Math.max(0, Math.min(3, Math.trunc(padIndex))),
    connected: false,
    buttons: 0,
    leftTrigger: 0,
    rightTrigger: 0,
    thumbLx: 0,
    thumbLy: 0,
    thumbRx: 0,
    thumbRy: 0,
  };
}

export function areGamepadEventsEqual(
  a: RemoteGamepadInputEvent | null | undefined,
  b: RemoteGamepadInputEvent | null | undefined,
): boolean {
  if (!a || !b) return false;
  return a.padIndex === b.padIndex
    && a.connected === b.connected
    && a.buttons === b.buttons
    && a.leftTrigger === b.leftTrigger
    && a.rightTrigger === b.rightTrigger
    && a.thumbLx === b.thumbLx
    && a.thumbLy === b.thumbLy
    && a.thumbRx === b.thumbRx
    && a.thumbRy === b.thumbRy;
}
