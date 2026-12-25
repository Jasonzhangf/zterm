// @policy-pep
import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
} from 'react';
import {
  formatVirtualControlActionSummary,
  resolveVirtualControlModifier,
  resolveVirtualControlTapAction,
  type VirtualControlKeySpec,
  type VirtualControlModifierKind,
  type VirtualControlWidget,
} from '@zterm/shared';
import {
  VIRTUAL_MOUSE_EXPANDED_HEIGHT_PX,
  VIRTUAL_MOUSE_EXPANDED_WIDTH_PX,
} from './remote-window-virtual-mouse';
import { RemoteWindowIcon } from './remote-window-icons';

export type LatchedModifiers = Record<VirtualControlModifierKind, boolean>;

export interface RemoteWindowVirtualControlWidgetItemProps {
  widget: VirtualControlWidget;
  editing: boolean;
  dragging: boolean;
  panelAlpha: number;
  dragLockActive: boolean;
  longPressDragActive?: boolean;
  latchedModifiers: LatchedModifiers;
  isTapSuppressed: (widgetId: string) => boolean;
  onCancelLongPressDrag: () => void;
  onFireMouseClick: (button: 'left' | 'right' | 'middle') => void;
  onToggleMouseDragLock: () => void;
  onFireMouseWheel: (deltaY: number) => void;
  canvasLiftPx?: number;
  onLiftCanvasBy?: (deltaPanY: number) => void;
  onCommitCanvasLift?: () => void;
  onToggleCanvasLift?: () => void;
  onPressVirtualKey: (spec: VirtualControlKeySpec) => void;
  onActivateVirtualWidget?: (widget: VirtualControlWidget) => void;
  onToggleCollapsed: (widgetId: string) => void;
  onToggleEditor: () => void;
  onVirtualMouseActivity?: () => void;
}

const DPAD_DIRECTIONS: ReadonlyArray<{
  dir: 'ArrowUp' | 'ArrowDown' | 'ArrowLeft' | 'ArrowRight';
  label: string;
  style: CSSProperties;
}> = Object.freeze([
  { dir: 'ArrowUp', label: '↑', style: { top: 6, left: '50%', transform: 'translateX(-50%)' } },
  { dir: 'ArrowDown', label: '↓', style: { bottom: 6, left: '50%', transform: 'translateX(-50%)' } },
  { dir: 'ArrowLeft', label: '←', style: { left: 6, top: '50%', transform: 'translateY(-50%)' } },
  { dir: 'ArrowRight', label: '→', style: { right: 6, top: '50%', transform: 'translateY(-50%)' } },
]);

const MOUSE_BUTTON_LABEL: Readonly<Record<'mouse-left' | 'mouse-right' | 'mouse-middle', { label: string; button: 'left' | 'right' | 'middle' }>> = Object.freeze({
  'mouse-left': { label: '左键', button: 'left' },
  'mouse-right': { label: '右键', button: 'right' },
  'mouse-middle': { label: '中键', button: 'middle' },
});

function buildShellGlass(panelAlpha: number): CSSProperties {
  return {
    background: `rgba(21, 28, 40, ${panelAlpha})`,
    border: '1px solid color-mix(in srgb, var(--zterm-panel-text, #f1f5f9) 24%, transparent)',
    color: 'var(--zterm-panel-text, #f1f5f9)',
    boxShadow: '0 6px 20px rgba(0, 0, 0, 0.35)',
  };
}

/** Modular RustDesk-style virtual mouse, wheel, D-pad, and keycap renderer. */
export function RemoteWindowVirtualControlWidgetItem({
  widget,
  editing,
  dragging,
  panelAlpha,
  dragLockActive,
  longPressDragActive = false,
  latchedModifiers,
  isTapSuppressed,
  onCancelLongPressDrag,
  onFireMouseClick,
  onToggleMouseDragLock,
  onFireMouseWheel,
  canvasLiftPx = 0,
  onLiftCanvasBy,
  onCommitCanvasLift,
  onToggleCanvasLift,
  onPressVirtualKey,
  onActivateVirtualWidget,
  onToggleCollapsed,
  onToggleEditor,
  onVirtualMouseActivity,
}: RemoteWindowVirtualControlWidgetItemProps) {
const shellGlass = buildShellGlass(panelAlpha);
const [pressedControlId, setPressedControlId] = useState<string | null>(null);
const [wheelVisualOffset, setWheelVisualOffset] = useState(0);
const wheelDraggedUntilRef = useRef<number>(0);
const wheelGestureRef = useRef<{
    pointerId: number;
    lastY: number;
    moved: boolean;
  } | null>(null);
const liftDraggedUntilRef = useRef<number>(0);
const liftGestureRef = useRef<{
    pointerId: number;
    startY: number;
    lastY: number;
    moved: boolean;
  } | null>(null);
const tapKeyGestureRef = useRef<{
    pointerId: number;
    controlId: string;
    startX: number;
    startY: number;
    spec?: VirtualControlKeySpec;
    activateWidget?: boolean;
  } | null>(null);
const handledPointerClickUntilRef = useRef<number>(0);
useEffect(() => {
if ((!dragging && !editing)) return;
wheelGestureRef.current = null;
tapKeyGestureRef.current = null;
setPressedControlId(null);
}, [dragging, editing]);
const fireKeyActionOnTap = (
    controlId: string,
    spec: VirtualControlKeySpec | undefined,
    viaPointerUp: boolean,
    activateWidget = false,
  ) => {
if ((editing || dragging || isTapSuppressed(widget.id))) { return; } else {
const invoke = () => {
      if ((activateWidget && onActivateVirtualWidget)) {
        onActivateVirtualWidget(widget);
      } else { if ((spec)) {
        onPressVirtualKey(spec);
      } }
    };
if ((viaPointerUp)) {
  handledPointerClickUntilRef.current = Date.now() + 400;
  invoke();
  return;
}
if ((Date.now() < handledPointerClickUntilRef.current)) return;
invoke();
void controlId;
}
};
if ((widget.kind === 'virtual-mouse')) {
  if ((widget.collapsed)) {
        // Shrunk mouse ball uses short-press drag to reposition itself via wrapper, and quick tap to expand.
        return (
          <button
            type="button"
            data-testid="virtual-mouse-collapsed-ball"
            draggable={false}
            onDragStart={(event) => event.preventDefault()}
            aria-label="展开虚拟鼠标（短按拖动可移动位置）"
            title="短按拖动移动位置，轻点展开虚拟鼠标"
            style={{
              width: 48,
              height: 48,
              borderRadius: 999,
              ...shellGlass,
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 1,
              cursor: 'grab',
              touchAction: 'none',
            }}
          >
            <RemoteWindowIcon name="mouse" size={20} />
          </button>
        );
      } else {
  return (
        <div
          data-testid="virtual-mouse-expanded"
          style={{
            width: VIRTUAL_MOUSE_EXPANDED_WIDTH_PX,
            height: VIRTUAL_MOUSE_EXPANDED_HEIGHT_PX,
            borderRadius: 36,
            ...shellGlass,
            background: `color-mix(in srgb, rgba(24, 34, 52, ${panelAlpha}) 84%, rgba(226,232,240,0.18))`,
            position: 'relative',
            overflow: 'hidden',
            display: 'flex',
            flexDirection: 'column',
            touchAction: 'none',
          }}
        >
          {/* Top short-press drag grip strip for repositioning expanded virtual mouse */}
          <div
            data-testid="virtual-mouse-drag-handle"
            data-virtual-drag-handle="true"
            draggable={false}
            onDragStart={(event) => event.preventDefault()}
            aria-label="拖动移动虚拟鼠标"
            title="短按拖动可移动虚拟鼠标"
            onPointerDown={() => onVirtualMouseActivity?.()}
            style={{
              height: 26,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 5,
              borderBottom: '1px solid color-mix(in srgb, currentColor 16%, transparent)',
              cursor: 'grab',
              touchAction: 'none',
            }}
          >
            <span
              style={{
                width: 24,
                height: 3,
                borderRadius: 999,
                background: 'color-mix(in srgb, currentColor 48%, transparent)',
                pointerEvents: 'none',
              }}
            />
            <span style={{ fontSize: 10, opacity: 0.72, pointerEvents: 'none' }}>移动</span>
          </div>
  
          {/* Top Left / Right Click Buttons */}
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: '1fr 1fr',
              height: 66,
              borderBottom: '1px solid color-mix(in srgb, currentColor 18%, transparent)',
            }}
          >
            <button
              type="button"
              data-testid="virtual-mouse-left-button"
              aria-label="虚拟鼠标左键"
              onClick={() => {
                if ((!editing && !dragging && !isTapSuppressed(widget.id))) {
                  onVirtualMouseActivity?.();
                  onFireMouseClick('left');
                }
              }}
              style={{
                border: 'none',
                borderRight: '1px solid color-mix(in srgb, currentColor 18%, transparent)',
                background: dragLockActive || longPressDragActive
                  ? 'color-mix(in srgb, var(--zterm-settings-accent, #60a5fa) 35%, transparent)'
                  : 'transparent',
                color: 'inherit',
                fontSize: 11,
                cursor: 'pointer',
                touchAction: 'none',
              }}
            >
              左键
            </button>
            <button
              type="button"
              data-testid="virtual-mouse-right-button"
              aria-label="虚拟鼠标右键"
              onClick={() => {
                if ((!editing && !dragging && !isTapSuppressed(widget.id))) {
                  onVirtualMouseActivity?.();
                  onFireMouseClick('right');
                }
              }}
              style={{
                border: 'none',
                background: 'transparent',
                color: 'inherit',
                fontSize: 11,
                cursor: 'pointer',
                touchAction: 'none',
              }}
            >
              右键
            </button>
          </div>
  
          {/* Center Wheel Strip (animated rolling ribs on drag or ▲/▼ tap) + Drag Lock */}
          <div
            style={{
              position: 'absolute',
              left: '50%',
              top: 32,
              transform: 'translateX(-50%)',
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              gap: 4,
              zIndex: 2,
            }}
          >
            <div
              data-testid="virtual-mouse-wheel-strip"
              data-virtual-scroll-zone="true"
              data-wheel-offset={wheelVisualOffset}
              onPointerDown={(event) => {
    if ((editing || dragging)) return;
  onVirtualMouseActivity?.();
  wheelGestureRef.current = { pointerId: event.pointerId, lastY: event.clientY, moved: false };
  }}
              onPointerMove={(event) => {
  if ((editing || dragging)) { return; } else {
  const g = wheelGestureRef.current;
    if ((!g || g.pointerId !== event.pointerId)) return;
  {
    const dy = event.clientY - g.lastY;
    if ((Math.abs(dy) > 2)) {
                    if ((!g.moved)) {
                      g.moved = true;
                      onCancelLongPressDrag();
                      event.currentTarget.setPointerCapture?.(event.pointerId);
                    }
                    g.lastY = event.clientY;
                    wheelDraggedUntilRef.current = Date.now() + 350;
                    onVirtualMouseActivity?.();
                    setWheelVisualOffset((prev) => ((prev + dy) % 8 + 8) % 8);
                    onFireMouseWheel(Math.round(dy * 8));
                  }
  }
  }
  }}
              onPointerUp={() => { wheelGestureRef.current = null; }}
              onPointerCancel={() => { wheelGestureRef.current = null; }}
              style={{
                width: 34,
                height: 54,
                borderRadius: 17,
                border: '1px solid color-mix(in srgb, currentColor 38%, transparent)',
                background: 'var(--zterm-panel-bg, #151c28)',
                display: 'flex',
                flexDirection: 'column',
                overflow: 'hidden',
                cursor: 'ns-resize',
                touchAction: 'none',
              }}
            >
              <button
                type="button"
                data-testid="virtual-mouse-wheel-up"
                aria-label="向上滚动"
                onClick={() => {
    if ((editing || dragging || isTapSuppressed(widget.id) || Date.now() < wheelDraggedUntilRef.current)) return;
  onVirtualMouseActivity?.();
  setWheelVisualOffset((prev) => ((prev - 4) % 8 + 8) % 8);
  onFireMouseWheel(-120);
  }}
                style={{
                  height: 16,
                  border: 'none',
                  background: 'transparent',
                  color: 'inherit',
                  fontSize: 9,
                  lineHeight: 1,
                  cursor: 'pointer',
                  padding: 0,
                  touchAction: 'none',
                }}
              >
                ▲
              </button>
              <div
                aria-hidden="true"
                style={{
                  flex: 1,
                  display: 'flex',
                  flexDirection: 'column',
                  justifyContent: 'center',
                  alignItems: 'center',
                  gap: 4,
                  pointerEvents: 'none',
                  transform: `translateY(${(wheelVisualOffset - 4).toFixed(1)}px)`,
                  opacity: 0.72,
                }}
              >
                <span style={{ width: 16, height: 2, borderRadius: 2, background: 'currentColor' }} />
                <span style={{ width: 16, height: 2, borderRadius: 2, background: 'currentColor' }} />
                <span style={{ width: 16, height: 2, borderRadius: 2, background: 'currentColor' }} />
              </div>
              <button
                type="button"
                data-testid="virtual-mouse-wheel-down"
                aria-label="向下滚动"
                onClick={() => {
    if ((editing || dragging || isTapSuppressed(widget.id) || Date.now() < wheelDraggedUntilRef.current)) return;
  onVirtualMouseActivity?.();
  setWheelVisualOffset((prev) => (prev + 4) % 8);
  onFireMouseWheel(120);
  }}
                style={{
                  height: 16,
                  border: 'none',
                  background: 'transparent',
                  color: 'inherit',
                  fontSize: 9,
                  lineHeight: 1,
                  cursor: 'pointer',
                  padding: 0,
                  touchAction: 'none',
                }}
              >
                ▼
              </button>
            </div>
            <button
              type="button"
              data-testid="virtual-mouse-drag-lock"
              aria-label={dragLockActive ? '松开左键拖拽' : '锁定左键拖拽'}
              aria-pressed={dragLockActive}
              onPointerDown={(event) => {
                event.stopPropagation();
              }}
              onClick={() => {
                if ((!editing && !dragging)) {
                  onVirtualMouseActivity?.();
                  onToggleMouseDragLock();
                }
              }}
              style={{
                width: 30,
                height: 20,
                borderRadius: 6,
                border: '1px solid color-mix(in srgb, currentColor 35%, transparent)',
                background: dragLockActive ? 'var(--zterm-settings-accent, #60a5fa)' : 'var(--zterm-panel-bg, #151c28)',
                color: dragLockActive ? 'var(--zterm-settings-accent-text, #0f172a)' : 'inherit',
                fontSize: 11,
                lineHeight: 1,
                cursor: 'pointer',
                padding: 0,
                touchAction: 'none',
              }}
            >
              =
            </button>
          </div>
  
          {/* Lower Body (drag moves virtual mouse + cursor together; quick tap fires left click) */}
          <div
            data-testid="virtual-mouse-touchpad"
            onClick={() => {
              if ((!editing && !dragging && !isTapSuppressed(widget.id))) {
                onVirtualMouseActivity?.();
                onFireMouseClick('left');
              }
            }}
            style={{
              flex: 1,
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'stretch',
              justifyContent: 'flex-end',
              gap: 5,
              padding: '6px 12px 8px',
              cursor: 'grab',
              touchAction: 'none',
            }}
          >
            {onLiftCanvasBy || onToggleCanvasLift ? (
              <div style={{ display: 'flex', justifyContent: 'center' }}>
                <button
                  type="button"
                  data-testid="virtual-mouse-lift-screen-button"
                  data-virtual-scroll-zone="true"
                  aria-label={canvasLiftPx > 1 ? '复位画面上抬（上下拖动可微调）' : '上抬画面（点按上抬，上下拖动可手动调节）'}
                  aria-pressed={canvasLiftPx > 1}
                  title="点按上抬/复位画面，或上下拖动微调"
                  onPointerDown={(event) => {
  event.stopPropagation();
    if ((editing || dragging)) return;
  onVirtualMouseActivity?.();
  liftGestureRef.current = {
                      pointerId: event.pointerId,
                      startY: event.clientY,
                      lastY: event.clientY,
                      moved: false,
                    };
  try {
                      event.currentTarget.setPointerCapture?.(event.pointerId);
                    } catch {
                      // ignore capture errors on synthetic events
                    }
  }}
                  onPointerMove={(event) => {
  event.stopPropagation();
  if ((editing || dragging)) { return; } else {
  const g = liftGestureRef.current;
    if ((!g || g.pointerId !== event.pointerId)) return;
  {
    const totalDy = event.clientY - g.startY;
    const stepDy = event.clientY - g.lastY;
    if ((!g.moved && Math.abs(totalDy) > 4)) {
                        g.moved = true;
                        onCancelLongPressDrag();
                      }
    if ((g.moved && stepDy !== 0)) {
                        g.lastY = event.clientY;
                        liftDraggedUntilRef.current = Date.now() + 350;
                        onVirtualMouseActivity?.();
                        onLiftCanvasBy?.(stepDy);
                      }
  }
  }
  }}
                  onPointerUp={(event) => {
                    event.stopPropagation();
                    const g = liftGestureRef.current;
                    liftGestureRef.current = null;
                    if ((g?.moved)) {
                      onCommitCanvasLift?.();
                    }
                  }}
                  onPointerCancel={(event) => {
                    event.stopPropagation();
                    const g = liftGestureRef.current;
                    liftGestureRef.current = null;
                    if ((g?.moved)) {
                      onCommitCanvasLift?.();
                    }
                  }}
                  onClick={(event) => {
  event.stopPropagation();
    if ((editing || dragging || isTapSuppressed(widget.id) || Date.now() < liftDraggedUntilRef.current)) return;
  onVirtualMouseActivity?.();
  onToggleCanvasLift?.();
  }}
                  style={{
                    height: 22,
                    padding: '0 9px',
                    borderRadius: 999,
                    border: '1px solid color-mix(in srgb, currentColor 32%, transparent)',
                    background: canvasLiftPx > 1
                      ? 'var(--zterm-settings-accent, #60a5fa)'
                      : 'var(--zterm-panel-bg, #151c28)',
                    color: canvasLiftPx > 1 ? 'var(--zterm-settings-accent-text, #0f172a)' : 'inherit',
                    fontSize: 10,
                    fontWeight: 600,
                    lineHeight: 1,
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    cursor: 'ns-resize',
                    touchAction: 'none',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {canvasLiftPx > 1 ? '↓ 复位' : '↑ 上抬'}
                </button>
              </div>
            ) : null}
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', width: '100%' }}>
            <button
              type="button"
              data-testid="virtual-mouse-collapse-button"
              aria-label="收起虚拟鼠标"
              onPointerDown={(event) => {
                event.stopPropagation();
              }}
              onClick={(event) => {
                event.stopPropagation();
                if ((!editing && !dragging && !isTapSuppressed(widget.id))) {
                  onToggleCollapsed(widget.id);
                }
              }}
              style={miniPillStyle}
              title="收起为悬浮球（短按可拖动）"
            >
              −
            </button>
            <span style={{ fontSize: 10, opacity: 0.65, pointerEvents: 'none' }}>拖动</span>
            <button
              type="button"
              data-testid="virtual-mouse-edit-trigger"
              aria-label={editing ? '退出键位编辑' : '编辑键位布局'}
              aria-pressed={editing}
              onPointerDown={(event) => {
                event.stopPropagation();
              }}
              onClick={(event) => {
                event.stopPropagation();
                if ((!dragging && !isTapSuppressed(widget.id))) {
                  onToggleEditor();
                }
              }}
              style={editing ? { ...miniPillStyle, background: 'var(--zterm-settings-accent, #60a5fa)', color: 'var(--zterm-settings-accent-text, #0f172a)', border: 'none' } : miniPillStyle}
              title={editing ? '关闭编辑' : '开启编辑'}
            >
              ✥
            </button>
            </div>
          </div>
        </div>
      );
  }
}
if ((widget.kind === 'virtual-wheel')) {
      return (
        <div
          data-testid={`virtual-wheel-${widget.id}`}
          onPointerDown={(event) => {
    if ((editing || dragging)) return;
  wheelGestureRef.current = { pointerId: event.pointerId, lastY: event.clientY, moved: false };
  }}
          onPointerMove={(event) => {
  if ((editing || dragging)) { return; } else {
  const g = wheelGestureRef.current;
    if ((!g || g.pointerId !== event.pointerId)) return;
  {
    const dy = event.clientY - g.lastY;
    if ((Math.abs(dy) > 2)) {
                if ((!g.moved)) {
                  g.moved = true;
                  onCancelLongPressDrag();
                  event.currentTarget.setPointerCapture?.(event.pointerId);
                }
                g.lastY = event.clientY;
                onFireMouseWheel(Math.round(dy * 4));
              }
  }
  }
  }}
          onPointerUp={() => { wheelGestureRef.current = null; }}
          onPointerCancel={() => { wheelGestureRef.current = null; }}
          style={{
            width: 42,
            height: 100,
            borderRadius: 21,
            ...shellGlass,
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '6px 0',
            cursor: 'ns-resize',
            touchAction: 'none',
          }}
        >
          <button
            type="button"
            aria-label="滑轮上滚"
            onClick={() => {
              if ((!editing && !dragging && !isTapSuppressed(widget.id))) {
                onFireMouseWheel(-120);
              }
            }}
            style={{ border: 'none', background: 'transparent', color: 'inherit', fontSize: 12, cursor: 'pointer', padding: '2px 8px' }}
          >
            ▲
          </button>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 3, alignItems: 'center', pointerEvents: 'none', opacity: 0.65 }}>
            <span style={{ width: 16, height: 2, borderRadius: 2, background: 'currentColor' }} />
            <span style={{ width: 16, height: 2, borderRadius: 2, background: 'currentColor' }} />
            <span style={{ width: 16, height: 2, borderRadius: 2, background: 'currentColor' }} />
          </div>
          <button
            type="button"
            aria-label="滑轮下滚"
            onClick={() => {
              if ((!editing && !dragging && !isTapSuppressed(widget.id))) {
                onFireMouseWheel(120);
              }
            }}
            style={{ border: 'none', background: 'transparent', color: 'inherit', fontSize: 12, cursor: 'pointer', padding: '2px 8px' }}
          >
            ▼
          </button>
        </div>
      );
}
if ((widget.kind === 'virtual-dpad')) {
      return (
        <div
          data-testid={`virtual-dpad-${widget.id}`}
          style={{
            width: 128,
            height: 128,
            borderRadius: 999,
            ...shellGlass,
            position: 'relative',
            touchAction: 'none',
          }}
        >
          {DPAD_DIRECTIONS.map((btn) => {
            const pressed = pressedControlId === btn.dir;
            const spec = { key: btn.dir, code: btn.dir };
            return (
              <button
                key={btn.dir}
                type="button"
                aria-label={btn.dir}
                onPointerDown={(event) => {
    if ((editing || dragging)) return;
  tapKeyGestureRef.current = {
                    pointerId: event.pointerId,
                    controlId: btn.dir,
                    startX: event.clientX,
                    startY: event.clientY,
                    spec,
                  };
  setPressedControlId(btn.dir);
  }}
                onPointerMove={(event) => {
  const g = tapKeyGestureRef.current;
    if ((!g || g.pointerId !== event.pointerId)) return;
  if ((Math.hypot(event.clientX - g.startX, event.clientY - g.startY) > 8)) {
                    tapKeyGestureRef.current = null;
                    setPressedControlId(null);
                  }
  }}
                onPointerUp={(event) => {
                  const g = tapKeyGestureRef.current;
                  tapKeyGestureRef.current = null;
                  setPressedControlId(null);
                  if ((g && g.pointerId === event.pointerId && g.controlId === btn.dir)) {
                    fireKeyActionOnTap(btn.dir, spec, true);
                  }
                }}
                onPointerCancel={() => { tapKeyGestureRef.current = null; setPressedControlId(null); }}
                onClick={() => fireKeyActionOnTap(btn.dir, spec, false)}
                style={{
                  position: 'absolute',
                  width: 34,
                  height: 34,
                  borderRadius: 999,
                  border: 'none',
                  background: pressed ? 'color-mix(in srgb, var(--zterm-settings-accent, #60a5fa) 32%, transparent)' : 'transparent',
                  color: 'inherit',
                  fontSize: 16,
                  fontWeight: 600,
                  cursor: 'pointer',
                  ...btn.style,
                }}
              >
                {btn.label}
              </button>
            );
          })}
          <button
            type="button"
            aria-label="Enter"
            onPointerDown={(event) => {
    if ((editing || dragging)) return;
  tapKeyGestureRef.current = {
                pointerId: event.pointerId,
                controlId: 'Enter',
                startX: event.clientX,
                startY: event.clientY,
                spec: { key: 'Enter', code: 'Enter' },
              };
  setPressedControlId('Enter');
  }}
            onPointerUp={(event) => {
              const g = tapKeyGestureRef.current;
              tapKeyGestureRef.current = null;
              setPressedControlId(null);
              if ((g && g.pointerId === event.pointerId && g.controlId === 'Enter' && g.spec)) {
                fireKeyActionOnTap('Enter', g.spec, true);
              }
            }}
            onPointerCancel={() => { tapKeyGestureRef.current = null; setPressedControlId(null); }}
            onClick={() => fireKeyActionOnTap('Enter', { key: 'Enter', code: 'Enter' }, false)}
            style={{
              position: 'absolute',
              left: '50%',
              top: '50%',
              transform: 'translate(-50%, -50%)',
              width: 38,
              height: 38,
              borderRadius: 999,
              border: '1px solid color-mix(in srgb, currentColor 24%, transparent)',
              background: pressedControlId === 'Enter'
                ? 'var(--zterm-settings-accent, #60a5fa)'
                : 'color-mix(in srgb, currentColor 12%, transparent)',
              color: pressedControlId === 'Enter' ? 'var(--zterm-settings-accent-text, #0f172a)' : 'inherit',
              fontSize: 10,
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            OK
          </button>
        </div>
      );
}
if ((widget.kind === 'mouse-left' || widget.kind === 'mouse-right' || widget.kind === 'mouse-middle')) {
  const entry = MOUSE_BUTTON_LABEL[widget.kind];
  return (
    <button
      type="button"
      aria-label={widget.label}
      onClick={() => {
        if ((!editing && !dragging && !isTapSuppressed(widget.id))) {
          onFireMouseClick(entry.button);
        }
      }}
      style={{
        width: 46,
        height: 46,
        borderRadius: 999,
        ...shellGlass,
        fontSize: 11,
        fontWeight: 600,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        cursor: 'pointer',
        padding: 4,
        touchAction: 'none',
      }}
    >
      {entry.label}
    </button>
  );
}
{
  const tapAction = resolveVirtualControlTapAction(widget);
  const canActivate = tapAction !== 'none';
  const mod = tapAction === 'latched-modifier' ? resolveVirtualControlModifier(widget.keySpec) : null;
  const active = Boolean(mod && latchedModifiers[mod]);
  const isPressed = pressedControlId === widget.id;
  const actionSummary = formatVirtualControlActionSummary(widget);
  return (
      <button
        type="button"
        aria-label={`虚拟按键 ${widget.label}`}
        aria-pressed={mod ? active : undefined}
        title={actionSummary || undefined}
        onPointerDown={(event) => {
    if ((editing || dragging || !canActivate)) return;
  tapKeyGestureRef.current = {
            pointerId: event.pointerId,
            controlId: widget.id,
            startX: event.clientX,
            startY: event.clientY,
            spec: widget.keySpec,
            activateWidget: true,
          };
  setPressedControlId(widget.id);
  }}
        onPointerMove={(event) => {
  const g = tapKeyGestureRef.current;
    if ((!g || g.pointerId !== event.pointerId)) return;
  if ((Math.hypot(event.clientX - g.startX, event.clientY - g.startY) > 8)) {
            tapKeyGestureRef.current = null;
            setPressedControlId(null);
          }
  }}
        onPointerUp={(event) => {
          const g = tapKeyGestureRef.current;
          tapKeyGestureRef.current = null;
          setPressedControlId(null);
          if ((g && g.pointerId === event.pointerId && g.controlId === widget.id)) {
            fireKeyActionOnTap(widget.id, g.spec, true, Boolean(g.activateWidget));
          }
        }}
        onPointerCancel={() => { tapKeyGestureRef.current = null; setPressedControlId(null); }}
        onClick={() => {
          if ((canActivate)) {
            fireKeyActionOnTap(widget.id, widget.keySpec, false, true);
          }
        }}
        style={{
          minWidth: 44,
          maxWidth: 112,
          minHeight: 38,
          padding: '6px 10px',
          borderRadius: 999,
          ...shellGlass,
          ...(active || isPressed
            ? {
                background: 'var(--zterm-settings-accent, #60a5fa)',
                color: 'var(--zterm-settings-accent-text, #0f172a)',
              }
            : {}),
          fontSize: 12,
          fontWeight: 600,
          lineHeight: 1.15,
          textAlign: 'center',
          whiteSpace: 'nowrap',
          overflow: 'hidden',
          textOverflow: 'ellipsis',
          cursor: 'pointer',
          touchAction: 'none',
        }}
      >
        {widget.label}
      </button>
    );
}
}

const miniPillStyle: CSSProperties = {
  width: 22,
  height: 22,
  borderRadius: 999,
  border: '1px solid color-mix(in srgb, currentColor 24%, transparent)',
  background: 'transparent',
  color: 'inherit',
  fontSize: 12,
  lineHeight: 1,
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  cursor: 'pointer',
  padding: 0,
};
