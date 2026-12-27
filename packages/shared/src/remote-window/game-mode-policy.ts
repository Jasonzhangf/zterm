// @policy-table
import { createStorageSchemaTable, createTypedSignalChannel } from '../fsm/storage-schema-table';
import { evalNetworkWasm } from './zterm-network-wasm';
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

export function resolveGameModePolicy(
  gameMode: boolean,
  pathKind: RemoteWindowPlayoutPath = 'unknown',
): GameModePolicyDecision {
  return evalNetworkWasm<{ input: { gameMode: boolean; pathKind: RemoteWindowPlayoutPath } }, GameModePolicyDecision>(
    'shared_remote_window_game_mode_profile',
    { input: { gameMode, pathKind } },
  );
}

export interface GameModeCapturePolicy {
  readonly capToTargetDisplay: boolean;
  readonly allowZoomAmplification: boolean;
  readonly lockFullscreenViewport: boolean;
}

export function resolveGameModeCapturePolicy(gameMode: boolean): GameModeCapturePolicy {
  return evalNetworkWasm<{ input: { gameMode: boolean } }, GameModeCapturePolicy>(
    'shared_remote_window_game_mode_capture_policy',
    { input: { gameMode } },
  );
}

function computeDisplayPixels(screen: Screen): { widthPx: number; heightPx: number } | null {
  const dpr = Number.isFinite(window.devicePixelRatio) && window.devicePixelRatio > 0 ? window.devicePixelRatio : 1;
  const rawW = Number(screen.width) * dpr;
  const rawH = Number(screen.height) * dpr;
  return Number.isFinite(rawW) && Number.isFinite(rawH) && rawW > 0 && rawH > 0
    ? { widthPx: Math.round(rawW), heightPx: Math.round(rawH) }
    : null;
}

export function readClientTargetDisplayPixels(): { widthPx: number; heightPx: number } | null {
  const screen = typeof window === 'undefined' ? null : window.screen;
  return screen ? computeDisplayPixels(screen) : null;
}

export function resolveGameModeCaptureBounds(options: {
  gameMode: boolean;
  requestedWidth: number;
  requestedHeight: number;
  targetDisplayWidthPx: number | null;
  targetDisplayHeightPx: number | null;
}): { width: number; height: number } {
  return evalNetworkWasm<{ input: typeof options }, { width: number; height: number }>(
    'shared_remote_window_game_mode_capture_bounds',
    { input: options },
  );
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

function scaleGamepadAxisValue(value: number, invertY: boolean, deadzone: number): number {
  const clamped = Math.max(-1, Math.min(1, value));
  const rescaled = ((Math.abs(clamped) - deadzone) / (1 - deadzone)) * Math.sign(clamped);
  const oriented = invertY ? -rescaled : rescaled;
  return Math.abs(clamped) < deadzone
    ? 0
    : oriented >= 0
      ? Math.min(32767, Math.round(oriented * 32767))
      : Math.max(-32768, Math.round(oriented * 32768));
}

export function normalizeGamepadAxis(value: number | undefined, invertY: boolean, deadzone = 0.08): number {
  return typeof value === 'number' && Number.isFinite(value)
    ? scaleGamepadAxisValue(value, invertY, deadzone)
    : 0;
}

export function projectWebGamepadToInputEvent(
  gamepad: WebGamepadLike,
  padIndexOverride?: number,
): RemoteGamepadInputEvent {
  return evalNetworkWasm<{ input: { gamepad: WebGamepadLike; padIndexOverride?: number } }, RemoteGamepadInputEvent>(
    'shared_remote_window_gamepad_projection',
    { input: { gamepad, padIndexOverride } },
  );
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
  return a && b
    ? a.padIndex === b.padIndex
      && a.connected === b.connected
      && a.buttons === b.buttons
      && a.leftTrigger === b.leftTrigger
      && a.rightTrigger === b.rightTrigger
      && a.thumbLx === b.thumbLx
      && a.thumbLy === b.thumbLy
      && a.thumbRx === b.thumbRx
      && a.thumbRy === b.thumbRy
    : false;
}
