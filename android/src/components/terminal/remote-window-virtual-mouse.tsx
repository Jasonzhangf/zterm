import type { CSSProperties } from 'react';
import type { RemoteWindowInputEventPayload } from '../../lib/types';
import type { RemoteWindowTouchSurfaceGeometry } from '../../lib/remote-window-touch-action-runtime';

export function resolveVirtualCursorStageStyle(
  containerSize: { width: number; height: number } | null | undefined,
  mediaSize: { width: number; height: number } | null | undefined,
): CSSProperties {
  const cw = containerSize?.width ?? 0;
  const ch = containerSize?.height ?? 0;
  const mw = mediaSize?.width ?? 0;
  const mh = mediaSize?.height ?? 0;
  if (!(cw > 0 && ch > 0 && mw > 0 && mh > 0)) {
    return { position: 'absolute', inset: 0, pointerEvents: 'none', zIndex: 25 };
  }
  const scale = Math.min(cw / mw, ch / mh);
  const drawW = mw * scale;
  const drawH = mh * scale;
  const leftPct = ((cw - drawW) / 2 / cw) * 100;
  const topPct = ((ch - drawH) / 2 / ch) * 100;
  const widthPct = (drawW / cw) * 100;
  const heightPct = (drawH / ch) * 100;
  return {
    position: 'absolute',
    left: `${leftPct}%`,
    top: `${topPct}%`,
    width: `${widthPct}%`,
    height: `${heightPct}%`,
    pointerEvents: 'none',
    zIndex: 25,
  };
}

export interface VirtualMousePosition {
  normX: number;
  normY: number;
}

export interface VirtualMouseTouchGesture {
  pointerId: number;
  startClientX: number;
  startClientY: number;
  lastClientX: number;
  lastClientY: number;
  startAtMs: number;
  moved: boolean;
  draggingSelection: boolean;
}

export const VIRTUAL_MOUSE_EXPANDED_WIDTH_PX = 126;
export const VIRTUAL_MOUSE_EXPANDED_HEIGHT_PX = 176;
export const VIRTUAL_MOUSE_TIP_OFFSET_X_PX = -VIRTUAL_MOUSE_EXPANDED_WIDTH_PX / 2;
export const VIRTUAL_MOUSE_TIP_OFFSET_Y_PX = -VIRTUAL_MOUSE_EXPANDED_HEIGHT_PX / 2;

const VIRTUAL_MOUSE_SENSITIVITY = 1.15;

export function clampUnit(value: number): number {
  return Math.max(0, Math.min(1, value));
}

export function resolveVirtualMouseAbsoluteCoords(
  pos: VirtualMousePosition,
  geometry: RemoteWindowTouchSurfaceGeometry,
): { x: number; y: number; normalizedX: number; normalizedY: number } {
  const localNormX = clampUnit(pos.normX);
  const localNormY = clampUnit(pos.normY);
  const crop = geometry.atlasNormCrop;
  const normalizedX = crop ? clampUnit(crop.nx + localNormX * crop.nw) : localNormX;
  const normalizedY = crop ? clampUnit(crop.ny + localNormY * crop.nh) : localNormY;
  const x = geometry.sourceRect.x + localNormX * geometry.sourceRect.width;
  const y = geometry.sourceRect.y + localNormY * geometry.sourceRect.height;
  return { x, y, normalizedX, normalizedY };
}

export function stepVirtualMousePosition(
  pos: VirtualMousePosition,
  deltaClientX: number,
  deltaClientY: number,
  geometry: RemoteWindowTouchSurfaceGeometry,
  sensitivity = VIRTUAL_MOUSE_SENSITIVITY,
): VirtualMousePosition {
  const width = Math.max(1, geometry.contentRect.width > 0 ? geometry.contentRect.width : geometry.surfaceRect.width);
  const height = Math.max(1, geometry.contentRect.height > 0 ? geometry.contentRect.height : geometry.surfaceRect.height);
  return {
    normX: clampUnit(pos.normX + (deltaClientX * sensitivity) / width),
    normY: clampUnit(pos.normY + (deltaClientY * sensitivity) / height),
  };
}

/** Pins the remote cursor tip strictly to the fixed top-left corner of the expanded virtual mouse. */
export function alignVirtualCursorNearMouse(
  mouseCenterClientX: number,
  mouseCenterClientY: number,
  geometry: RemoteWindowTouchSurfaceGeometry,
): VirtualMousePosition {
  const contentLeft = geometry.surfaceRect.left + geometry.contentRect.left;
  const contentTop = geometry.surfaceRect.top + geometry.contentRect.top;
  const contentWidth = Math.max(1, geometry.contentRect.width > 0 ? geometry.contentRect.width : geometry.surfaceRect.width);
  const contentHeight = Math.max(1, geometry.contentRect.height > 0 ? geometry.contentRect.height : geometry.surfaceRect.height);
  const tipClientX = mouseCenterClientX + VIRTUAL_MOUSE_TIP_OFFSET_X_PX;
  const tipClientY = mouseCenterClientY + VIRTUAL_MOUSE_TIP_OFFSET_Y_PX;
  return {
    normX: clampUnit((tipClientX - contentLeft) / contentWidth),
    normY: clampUnit((tipClientY - contentTop) / contentHeight),
  };
}

export function buildVirtualMouseMoveEvent(
  pos: VirtualMousePosition,
  geometry: RemoteWindowTouchSurfaceGeometry,
  buttons = 0,
): RemoteWindowInputEventPayload['event'] {
  const coords = resolveVirtualMouseAbsoluteCoords(pos, geometry);
  const button = buttons > 0
    ? ((buttons & 2) ? 'right' : (buttons & 4) ? 'middle' : 'left')
    : 'none';
  return {
    kind: 'pointer',
    phase: 'move',
    pointerId: 1,
    button,
    buttons,
    x: coords.x,
    y: coords.y,
    normalizedX: coords.normalizedX,
    normalizedY: coords.normalizedY,
  };
}

export function buildVirtualMouseClickEvent(
  pos: VirtualMousePosition,
  geometry: RemoteWindowTouchSurfaceGeometry,
  button: 'left' | 'right' | 'middle' = 'left',
): RemoteWindowInputEventPayload['event'] {
  const coords = resolveVirtualMouseAbsoluteCoords(pos, geometry);
  return {
    kind: 'click',
    pointerId: 1,
    button,
    clickCount: 1,
    x: coords.x,
    y: coords.y,
    normalizedX: coords.normalizedX,
    normalizedY: coords.normalizedY,
    moveCursor: true,
  };
}

export function buildVirtualMousePointerEvent(
  pos: VirtualMousePosition,
  geometry: RemoteWindowTouchSurfaceGeometry,
  phase: 'down' | 'up' | 'move',
  button: 'left' | 'right' | 'middle' | 'none' = 'left',
  buttons = phase === 'up' ? 0 : 1,
): RemoteWindowInputEventPayload['event'] {
  const coords = resolveVirtualMouseAbsoluteCoords(pos, geometry);
  return {
    kind: 'pointer',
    phase,
    pointerId: 1,
    button,
    buttons,
    x: coords.x,
    y: coords.y,
    normalizedX: coords.normalizedX,
    normalizedY: coords.normalizedY,
  };
}

export function buildVirtualMouseScrollEvent(
  pos: VirtualMousePosition,
  geometry: RemoteWindowTouchSurfaceGeometry,
  deltaY: number,
): RemoteWindowInputEventPayload['event'] {
  const coords = resolveVirtualMouseAbsoluteCoords(pos, geometry);
  return {
    kind: 'scroll',
    phase: 'update',
    unit: 'pixel',
    deltaX: 0,
    deltaY,
    x: coords.x,
    y: coords.y,
    normalizedX: coords.normalizedX,
    normalizedY: coords.normalizedY,
    moveCursor: true,
  };
}

export function VirtualMouseCursor({ pos }: { pos: VirtualMousePosition }) {
  return (
    <div
      data-testid="remote-window-virtual-mouse"
      aria-hidden="true"
      style={{
        position: 'absolute',
        left: `${clampUnit(pos.normX) * 100}%`,
        top: `${clampUnit(pos.normY) * 100}%`,
        width: 20,
        height: 20,
        transform: 'translate(-1.25px, -1.25px)',
        pointerEvents: 'none',
        zIndex: 25,
        filter: 'drop-shadow(0 1px 3px rgba(0, 0, 0, 0.7))',
      }}
    >
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none">
        <path
          d="M1.5 1.5L17.5 12L10 13.5L6.5 20.5L1.5 1.5Z"
          fill="#ffffff"
          stroke="#0f172a"
          strokeWidth="1.8"
          strokeLinejoin="round"
        />
      </svg>
    </div>
  );
}
