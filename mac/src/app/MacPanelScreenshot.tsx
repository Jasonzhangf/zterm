import { useEffect, useRef, useState, type PointerEvent, type RefObject } from 'react';
import { evaluateFsmTable, type FsmTransitionRow } from '@zterm/shared';
import {
  intersectScreenshotRects,
  type ScreenshotAppRegion,
  type ScreenshotRect,
} from './remote-window/panel-screenshot-app-regions';
import './mac-panel-screenshot.css';

export interface PanelScreenshotApi {
  captureRect: (rect: { x: number; y: number; width: number; height: number }) => Promise<{
    ok: boolean;
    pngBase64?: string;
    width?: number;
    height?: number;
    error?: string;
  }>;
  saveToDownloads: (pngBase64: string) => Promise<{ ok: boolean; filePath?: string; error?: string }>;
}

export interface PanelScreenshotStream {
  isDesktop: boolean;
  getAppRegions: (pane: DOMRect) => ScreenshotAppRegion[];
  openAppStreamPicker: () => void;
  syncImageToRemoteClipboard: (pngBase64: string) => boolean;
}

// @table:transitions object=PanelScreenshot module=mac.panel_screenshot initial=idle
const TRANSITIONS = Object.freeze([
  { from: 'idle', op: 'toggle', to: 'menu' },
  { from: 'menu', op: 'apps', to: 'apps' },
  { from: 'menu', op: 'region', to: 'region' },
  { from: 'menu', op: 'select', to: 'edit' },
  { from: 'apps', op: 'select', to: 'edit' },
  { from: 'region', op: 'select', to: 'edit' },
  { from: 'edit', op: 'confirm', to: 'capture' },
  { from: 'capture', op: 'failed', to: 'edit' },
  { from: 'capture', op: 'copied', to: 'idle' },
  { from: 'menu', op: 'cancel', to: 'idle' },
  { from: 'apps', op: 'cancel', to: 'idle' },
  { from: 'region', op: 'cancel', to: 'idle' },
  { from: 'edit', op: 'cancel', to: 'idle' },
] as const);
type Phase = typeof TRANSITIONS[number]['from' | 'to'];
type Action = typeof TRANSITIONS[number]['op'];
const SCREENSHOT_FSM: readonly FsmTransitionRow<Phase, { state: Phase }, { type: Action }>[] =
  TRANSITIONS.map(({ op, ...edge }) => ({ ...edge, on: op }));

type Point = { x: number; y: number };
const HANDLES = [
  { id: 'nw', x: -1, y: -1 }, { id: 'n', x: 0, y: -1 }, { id: 'ne', x: 1, y: -1 },
  { id: 'w', x: -1, y: 0 },                              { id: 'e', x: 1, y: 0 },
  { id: 'sw', x: -1, y: 1 }, { id: 's', x: 0, y: 1 },   { id: 'se', x: 1, y: 1 },
] as const;
type Handle = typeof HANDLES[number];
type Drag = { id: number; origin: Point; initial: ScreenshotRect | null; handle?: Handle; kind: 'select' | 'move' | 'mark' };
const MIN_EDGE = 8;

function clamp(value: number, min: number, max: number) {
  return Math.min(Math.max(value, min), max);
}

function between(a: Point, b: Point): ScreenshotRect {
  return { left: Math.min(a.x, b.x), top: Math.min(a.y, b.y), width: Math.abs(a.x - b.x), height: Math.abs(a.y - b.y) };
}

function transformSelection(drag: Drag, point: Point, bounds: ScreenshotRect): ScreenshotRect {
  const { initial, origin, handle } = drag;
  if (!initial) {
    return between(origin, {
      x: clamp(point.x, bounds.left, bounds.left + bounds.width),
      y: clamp(point.y, bounds.top, bounds.top + bounds.height),
    });
  }
  const dx = point.x - origin.x;
  const dy = point.y - origin.y;
  const maxX = bounds.left + bounds.width;
  const maxY = bounds.top + bounds.height;
  if (!handle) {
    return {
      ...initial,
      left: clamp(initial.left + dx, bounds.left, maxX - initial.width),
      top: clamp(initial.top + dy, bounds.top, maxY - initial.height),
    };
  }
  const right = initial.left + initial.width;
  const bottom = initial.top + initial.height;
  const left = handle.x < 0 ? clamp(initial.left + dx, bounds.left, right - MIN_EDGE) : initial.left;
  const top = handle.y < 0 ? clamp(initial.top + dy, bounds.top, bottom - MIN_EDGE) : initial.top;
  return {
    left,
    top,
    width: (handle.x > 0 ? clamp(right + dx, left + MIN_EDGE, maxX) : right) - left,
    height: (handle.y > 0 ? clamp(bottom + dy, top + MIN_EDGE, maxY) : bottom) - top,
  };
}

function contains(rect: ScreenshotRect, x: number, y: number) {
  return x >= rect.left && x < rect.left + rect.width && y >= rect.top && y < rect.top + rect.height;
}

export function MacPanelScreenshot({
  paneId,
  surface,
  stream,
}: {
  paneId: string;
  surface: RefObject<HTMLDivElement | null>;
  stream?: PanelScreenshotStream | null;
}) {
  const phaseRef = useRef<Phase>('idle');
  const [phase, setPhase] = useState<Phase>('idle');
  const [selection, setSelection] = useState<ScreenshotRect | null>(null);
  const [app, setApp] = useState<ScreenshotAppRegion | null>(null);
  const [apps, setApps] = useState<ScreenshotAppRegion[]>([]);
  const [hoverAppId, setHoverAppId] = useState<string | null>(null);
  const [marking, setMarking] = useState(false);
  const [marks, setMarks] = useState<ScreenshotRect[]>([]);
  const [draft, setDraft] = useState<ScreenshotRect | null>(null);
  const [message, setMessage] = useState('');
  const [savedImage, setSavedImage] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const drag = useRef<Drag | null>(null);
  const layer = useRef<HTMLDivElement>(null);
  const alive = useRef(false);
  const testId = (name: string) => `mac-pane-shot-${name}-${paneId}`;

  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);

  function transition(type: Action) {
    const result = evaluateFsmTable(SCREENSHOT_FSM, { state: phaseRef.current }, { type }, undefined);
    if (!result.matched) return false;
    phaseRef.current = result.memory.state;
    setPhase(result.memory.state);
    return true;
  }

  function cancel() {
    if (transition('cancel')) {
      drag.current = null;
      setSelection(null);
      setApp(null);
      setDraft(null);
      setMarks([]);
      setMarking(false);
      setMessage('');
    }
  }

  useEffect(() => {
    if (phase === 'region' || phase === 'apps' || phase === 'edit') layer.current?.focus();
  }, [phase]);

  function surfaceBounds() {
    const rect = surface.current?.getBoundingClientRect();
    return rect ? { left: 0, top: 0, width: rect.width, height: rect.height } : null;
  }

  function openMenu() {
    if (phase === 'menu') {
      cancel();
    } else if (transition('toggle')) {
      setSavedImage(null);
      setMessage('');
      setSelection(null);
      setApp(null);
      setMarks([]);
      setMarking(false);
    }
  }

  function appRegions() {
    const pane = surface.current?.getBoundingClientRect();
    return stream && pane ? stream.getAppRegions(pane) : [];
  }

  function openAppPicker() {
    if (!stream || !transition('apps')) return;
    setApps(appRegions());
    setHoverAppId(null);
  }

  function pickApp(id: string) {
    const match = appRegions().find((entry) => entry.id === id);
    if (!match) {
      setMessage('该窗口已离开当前画面，请重新选择。');
      return;
    }
    if (transition('select')) {
      setMessage('');
      setApp(match);
      setSelection(match.rect);
    }
  }

  function localPoint(event: { clientX: number; clientY: number }) {
    const rect = surface.current!.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  }

  function beginDrag(event: PointerEvent, handle?: Handle) {
    if (event.button !== 0 || drag.current) return;
    const origin = localPoint(event);
    const kind = phase === 'region' ? 'select' : marking && !handle ? 'mark' : 'move';
    drag.current = { id: event.pointerId, origin, initial: kind === 'move' ? selection : null, handle, kind };
    event.stopPropagation();
    event.preventDefault();
    layer.current?.setPointerCapture?.(event.pointerId);
  }

  function updateDrag(event: PointerEvent, done: boolean) {
    const current = drag.current;
    if (!current || current.id !== event.pointerId) return;
    const bounds = current.kind === 'mark' ? selection : app?.rect ?? surfaceBounds();
    if (!bounds) return;
    const rect = transformSelection(current, localPoint(event), bounds);
    if (current.kind === 'move') setSelection(rect);
    else setDraft(done ? null : rect);
    if (!done) return;
    drag.current = null;
    if (rect.width < MIN_EDGE || rect.height < MIN_EDGE) return;
    if (current.kind === 'mark') setMarks((previous) => [...previous, rect]);
    if (current.kind === 'select' && transition('select')) setSelection(rect);
  }

  async function confirm() {
    const api = window.ztermMac?.panelScreenshot;
    if (!selection || drag.current) return;
    if (!api) {
      setMessage('当前环境不支持截屏。');
      return;
    }
    if (!transition('confirm')) return;
    setMessage('');
    let pngBase64: string;
    try {
      // Paint only the selected annotations before Electron captures the page.
      await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
      if (!alive.current) return;
      if (app) {
        const current = appRegions().find((entry) => entry.id === app.id);
        if (!current || (['left', 'top', 'width', 'height'] as const).some((key) =>
          Math.abs(current.rect[key] - app.rect[key]) > 1)) {
          throw new Error('APP 窗口的位置已变化，请取消后重新选择。');
        }
      }
      const box = surface.current?.getBoundingClientRect();
      const rect = box && intersectScreenshotRects(selection, { left: 0, top: 0, width: box.width, height: box.height });
      if (!rect || !box) throw new Error('选框已离开面板，请重新框选。');
      const result = await api.captureRect({
        x: box.left + rect.left,
        y: box.top + rect.top,
        width: rect.width,
        height: rect.height,
      });
      if (!alive.current) return;
      if (!result.ok || !result.pngBase64) throw new Error(result.error || '未取得截图');
      pngBase64 = result.pngBase64;
    } catch (error) {
      if (!alive.current) return;
      transition('failed');
      setMessage(`截屏失败：${error instanceof Error ? error.message : String(error)}`);
      return;
    }
    setSavedImage(pngBase64);
    transition('copied');
    setMessage('已复制到剪贴板');
    try {
      if (stream?.syncImageToRemoteClipboard(pngBase64)) setMessage('已复制到本机剪贴板，并发送到远端');
    } catch {
      setMessage('已复制到本机剪贴板，远端发送失败');
    }
  }

  async function save() {
    if (!savedImage || saving) return;
    const api = window.ztermMac?.panelScreenshot;
    if (!api) return;
    setSaving(true);
    try {
      const result = await api.saveToDownloads(savedImage);
      if (!result.ok) throw new Error(result.error || '未取得保存路径');
      if (!alive.current) return;
      setSavedImage(null);
      setMessage(`已保存到 ${result.filePath || 'Downloads/ZTerm'}`);
    } catch (error) {
      if (alive.current) setMessage(`保存失败：${error instanceof Error ? error.message : String(error)}`);
    } finally {
      if (alive.current) setSaving(false);
    }
  }

  const selecting = phase === 'region';
  const editing = phase === 'edit';
  const picking = phase === 'apps';
  const capturing = phase === 'capture';
  const visibleSelection = editing ? selection : selecting ? draft : null;
  const hoveredApp = picking ? apps.find((entry) => entry.id === hoverAppId) : undefined;
  const showMarks = (editing || capturing) && selection;
  const onStop = (event: { stopPropagation: () => void }) => event.stopPropagation();

  return (
    <>
      {!capturing && !selecting && !editing && !picking ? (
        <div className="mac-shot-menu" onPointerDown={onStop} onClick={onStop}>
          <button type="button" className="mac-secondary-button" data-testid={testId('trigger')} disabled={saving} onClick={openMenu}>
            📷 截屏
          </button>
          {phase === 'menu' && (
            <div className="mac-shot-card mac-shot-options" data-testid={testId('menu')}>
              <button type="button" className="mac-secondary-button" data-testid={testId('full')} onClick={() => {
                const bounds = surfaceBounds();
                if (bounds && transition('select')) setSelection(bounds);
              }}>全部 (当前 Panel)</button>
              <button type="button" className="mac-secondary-button" data-testid={testId('region')} onClick={() => transition('region')}>
                框选矩形区域
              </button>
              {stream && <button type="button" className="mac-secondary-button" data-testid={testId('app')} onClick={openAppPicker}>
                APP 截屏
              </button>}
            </div>
          )}
          {phase === 'idle' && message && (
            <div className="mac-shot-card" data-testid={testId(savedImage ? 'save-prompt' : 'toast')}>
              <span role="status">{message}</span>
              {savedImage && <button type="button" className="mac-secondary-button" data-testid={testId('save')} disabled={saving} onClick={() => void save()}>
                保存图片
              </button>}
              <button type="button" className="mac-secondary-button" aria-label="关闭截图提示" disabled={saving} onClick={() => {
                setMessage('');
                setSavedImage(null);
              }}>×</button>
            </div>
          )}
        </div>
      ) : null}
      {showMarks && (
        <div className={capturing && app ? 'mac-shot-marks mac-shot-app-copy' : 'mac-shot-marks'} style={selection}>
          {[...marks, ...(editing && draft ? [draft] : [])].map((mark, index) => (
            <div key={index} className="mac-shot-mark" style={{ ...mark, left: mark.left - selection.left, top: mark.top - selection.top }} />
          ))}
        </div>
      )}
      {(selecting || editing || picking) && (
        <div
          ref={layer}
          className={`mac-shot-overlay${selecting || marking ? ' mac-shot-crosshair' : ''}`}
          data-testid={testId(selecting ? 'overlay' : picking ? 'app-overlay' : 'confirm-overlay')}
          tabIndex={-1}
          onPointerDown={(event) => { event.stopPropagation(); if (selecting) beginDrag(event); }}
          onPointerMove={(event) => updateDrag(event, false)}
          onPointerUp={(event) => updateDrag(event, true)}
          onLostPointerCapture={() => { drag.current = null; setDraft(null); }}
          onClick={(event) => {
            event.stopPropagation();
            if (!picking) return;
            const { x, y } = localPoint(event);
            const matches = appRegions().filter(({ rect }) => contains(rect, x, y));
            if (matches.length === 1) pickApp(matches[0]!.id);
            else setMessage(matches.length > 1 ? '此处有多个窗口，请从列表选择。' : '此处没有可截取的 APP 窗口。');
          }}
          onKeyDown={(event) => {
            event.stopPropagation();
            if (event.key === 'Escape') cancel();
            if (event.key === 'Enter' && event.target === event.currentTarget && editing) void confirm();
          }}
        >
          {hoveredApp && <div className="mac-shot-outline" style={hoveredApp.rect} />}
          {visibleSelection && <div
            className={`mac-shot-outline${editing ? ' mac-shot-selection' : ''}`}
            data-testid={testId('rect')}
            style={{ ...visibleSelection, cursor: editing ? marking ? 'crosshair' : 'move' : undefined }}
            onPointerDown={editing ? (event) => beginDrag(event) : undefined}
          >
            {editing && HANDLES.map((handle) => (
              <div className="mac-shot-handle" key={handle.id} data-testid={testId(`handle-${handle.id}`)}
                style={{ left: `${(handle.x + 1) * 50}%`, top: `${(handle.y + 1) * 50}%`, cursor: `${handle.id}-resize` }}
                onPointerDown={(event) => beginDrag(event, handle)}
              />
            ))}
          </div>}
          <div className="mac-shot-card mac-shot-toolbar" onClick={onStop} onPointerDown={onStop}>
            {selecting && <span>拖动鼠标框选截图区域</span>}
            {picking && stream?.isDesktop && (
              <>
                <span>先打开要截屏的 APP 串流</span>
                <button type="button" className="mac-primary-button" data-testid={testId('open-app-stream')} onClick={() => {
                  cancel();
                  stream.openAppStreamPicker();
                }}>选择 APP 串流</button>
              </>
            )}
            {picking && !stream?.isDesktop && (
              <>
                <span>{apps.length ? '点击画面或选择当前可见窗口' : '当前画面没有可截取的 APP 窗口'}</span>
                <div className="mac-shot-apps">
                  {apps.map(({ id, label }) => (
                    <button key={id} type="button" className="mac-secondary-button" data-testid={`mac-pane-shot-app-item-${id}`}
                      onMouseEnter={() => setHoverAppId(id)} onMouseLeave={() => setHoverAppId(null)} onClick={() => pickApp(id)}>
                      {label}
                    </button>
                  ))}
                </div>
              </>
            )}
            {editing && selection && (
              <>
                <span>{app ? `${app.label} · ` : ''}{Math.round(selection.width)} × {Math.round(selection.height)}</span>
                <button type="button" className="mac-secondary-button" aria-pressed={marking} data-testid={testId('mark')}
                  onClick={() => setMarking((previous) => !previous)}>矩形标注</button>
                {marks.length > 0 && <button type="button" className="mac-secondary-button" onClick={() => setMarks((previous) => previous.slice(0, -1))}>
                  撤销标注
                </button>}
                <button type="button" className="mac-primary-button" data-testid={testId('confirm')} onClick={() => void confirm()}>
                  确认并复制
                </button>
              </>
            )}
            <button type="button" className="mac-secondary-button" data-testid={testId('cancel')} onClick={cancel}>取消</button>
            {message && <span role="status">{message}</span>}
          </div>
        </div>
      )}
    </>
  );
}
