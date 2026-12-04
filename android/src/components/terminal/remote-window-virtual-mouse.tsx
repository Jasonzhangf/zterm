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
  const normalizedX = clampUnit(pos.normX);
  const normalizedY = clampUnit(pos.normY);
  const x = geometry.sourceRect.x + normalizedX * geometry.sourceRect.width;
  const y = geometry.sourceRect.y + normalizedY * geometry.sourceRect.height;
  return { x, y, normalizedX, normalizedY };
}

export function stepVirtualMousePosition(
  pos: VirtualMousePosition,
  deltaClientX: number,
  deltaClientY: number,
  geometry: RemoteWindowTouchSurfaceGeometry,
): VirtualMousePosition {
  const width = Math.max(1, geometry.surfaceRect.width);
  const height = Math.max(1, geometry.surfaceRect.height);
  return {
    normX: clampUnit(pos.normX + (deltaClientX * VIRTUAL_MOUSE_SENSITIVITY) / width),
    normY: clampUnit(pos.normY + (deltaClientY * VIRTUAL_MOUSE_SENSITIVITY) / height),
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
  button: 'left' | 'right' = 'left',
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
