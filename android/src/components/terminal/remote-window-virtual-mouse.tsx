import type { RemoteWindowInputEventPayload } from '../../lib/types';
import type { RemoteWindowTouchSurfaceGeometry } from '../../lib/remote-window-touch-action-runtime';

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
  moved: boolean;
}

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
  const width = Math.max(1, geometry.surfaceRect.width);
  const height = Math.max(1, geometry.surfaceRect.height);
  return {
    normX: clampUnit(pos.normX + (deltaClientX * sensitivity) / width),
    normY: clampUnit(pos.normY + (deltaClientY * sensitivity) / height),
  };
}

/** Places the remote cursor just outside the top-left corner of the expanded virtual mouse. */
export function alignVirtualCursorNearMouse(
  mouseCenterClientX: number,
  mouseCenterClientY: number,
  geometry: RemoteWindowTouchSurfaceGeometry,
): VirtualMousePosition {
  const width = Math.max(1, geometry.surfaceRect.width);
  const height = Math.max(1, geometry.surfaceRect.height);
  return {
    normX: clampUnit((mouseCenterClientX - 74 - geometry.surfaceRect.left) / width),
    normY: clampUnit((mouseCenterClientY - 70 - geometry.surfaceRect.top) / height),
  };
}

export function buildVirtualMouseMoveEvent(
  pos: VirtualMousePosition,
  geometry: RemoteWindowTouchSurfaceGeometry,
): RemoteWindowInputEventPayload['event'] {
  const coords = resolveVirtualMouseAbsoluteCoords(pos, geometry);
  return {
    kind: 'pointer',
    phase: 'move',
    pointerId: 1,
    button: 'none',
    buttons: 0,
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
        transform: 'translate(-2px, -2px)',
        pointerEvents: 'none',
        zIndex: 25,
        filter: 'drop-shadow(0 1px 3px rgba(0, 0, 0, 0.7))',
      }}
    >
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none">
        <path
          d="M4 2L20 12.5L12.5 14L9 21L4 2Z"
          fill="#ffffff"
          stroke="#0f172a"
          strokeWidth="1.8"
          strokeLinejoin="round"
        />
      </svg>
    </div>
  );
}
