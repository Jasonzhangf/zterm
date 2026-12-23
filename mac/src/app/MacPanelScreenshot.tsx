// @policy-table
import { useEffect, useId, useRef, useState, type PointerEvent, type RefObject } from 'react';
import { ZTERM_TRANSFER_HUB_UPDATED_EVENT } from '@zterm/shared';
import {
  intersectScreenshotRects,
  type ScreenshotAppRegion,
  type ScreenshotRect,
} from './remote-window/panel-screenshot-app-regions';
import {
  SCREENSHOT_ANNOTATION_TOOL_RULES,
  buildSharedScreenshotItem,
  clampPointToRect,
  clampRectToBounds,
  clampScalar,
  compositeScreenshotAnnotations,
  normalizeRectBetween,
  resolveScreenshotStatusMessage,
  resolveScreenshotToolRule,
  type ScreenshotAnnotation,
  type ScreenshotAnnotationToolId,
  type ScreenshotHubPushStatus,
  type ScreenshotPoint,
  type ScreenshotRemoteSyncStatus,
} from './operators/panel-screenshot-editor-policy';
import { runPanelScreenshotTransitionChip, type PanelScreenshotAction, type PanelScreenshotPhase } from '../operators/mac-panel-screenshot-chips';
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

type Phase = PanelScreenshotPhase;
type Action = PanelScreenshotAction;

const HANDLES = [
  { id: 'nw', x: -1, y: -1 }, { id: 'n', x: 0, y: -1 }, { id: 'ne', x: 1, y: -1 },
  { id: 'w', x: -1, y: 0 },                              { id: 'e', x: 1, y: 0 },
  { id: 'sw', x: -1, y: 1 }, { id: 's', x: 0, y: 1 },   { id: 'se', x: 1, y: 1 },
] as const;
type Handle = typeof HANDLES[number];

type CropDrag = {
  kind: 'crop';
  id: number;
  origin: ScreenshotPoint;
  initial: ScreenshotRect;
  handle?: Handle;
};

type AnnotationDrag = {
  kind: 'arrow' | 'redact-brush' | 'redact-block' | 'box';
  id: number;
  origin: ScreenshotPoint;
  points: ScreenshotPoint[];
};

type Drag = CropDrag | AnnotationDrag;

const MIN_EDGE = 8;
const DEFAULT_ARROW_COLOR = '#fb5252';
const DEFAULT_BOX_COLOR = '#fb5252';
const DEFAULT_BRUSH_COLOR = '#0f172a';
const DEFAULT_BRUSH_RADIUS = 14;
const TRANSFER_HUB_UPDATED_EVENT = ZTERM_TRANSFER_HUB_UPDATED_EVENT;

function transformCropSelection(
  drag: CropDrag,
  point: ScreenshotPoint,
  bounds: ScreenshotRect,
): ScreenshotRect {
const { initial, origin, handle } = drag;
const dx = point.x - origin.x;
const dy = point.y - origin.y;
const maxX = bounds.left + bounds.width;
const maxY = bounds.top + bounds.height;
return (!handle) ? (() => {
    return {
      left: clampScalar(initial.left + dx, bounds.left, maxX - initial.width),
      top: clampScalar(initial.top + dy, bounds.top, maxY - initial.height),
      width: initial.width,
      height: initial.height,
    };
  })() : (() => {
const right = initial.left + initial.width;
const bottom = initial.top + initial.height;
const left = handle.x < 0 ? clampScalar(initial.left + dx, bounds.left, right - MIN_EDGE) : initial.left;
const top = handle.y < 0 ? clampScalar(initial.top + dy, bounds.top, bottom - MIN_EDGE) : initial.top;
return {
    left,
    top,
    width: (handle.x > 0 ? clampScalar(right + dx, left + MIN_EDGE, maxX) : right) - left,
    height: (handle.y > 0 ? clampScalar(bottom + dy, top + MIN_EDGE, maxY) : bottom) - top,
  };
})();
}

function buildAnnotationFromDrag(
  drag: AnnotationDrag,
  point: ScreenshotPoint,
  bounds: ScreenshotRect,
  id: string,
): ScreenshotAnnotation | null {
const end = clampPointToRect(point, bounds);
return (drag.kind === 'arrow') ? (() => {
const start = clampPointToRect(drag.origin, bounds);
return (Math.hypot(end.x - start.x, end.y - start.y) < MIN_EDGE) ? (() => { return null; })() : (() => {
return { id, kind: 'arrow', start, end, color: DEFAULT_ARROW_COLOR, strokeWidth: 3.5 };
})();
})() : (drag.kind === 'redact-brush') ? (() => {
return (drag.points.length === 0) ? (() => { return null; })() : (() => {
return {
      id,
      kind: 'redact-brush',
      points: drag.points,
      radius: DEFAULT_BRUSH_RADIUS,
      color: DEFAULT_BRUSH_COLOR,
    };
})();
})() : (() => {
const rect = normalizeRectBetween(drag.origin, end, bounds);
return (rect.width < MIN_EDGE || rect.height < MIN_EDGE) ? (() => { return null; })() : (drag.kind === 'redact-block') ? (() => {
    return { id, kind: 'redact-block', rect };
  })() : (() => {
return { id, kind: 'box', rect, color: DEFAULT_BOX_COLOR, strokeWidth: 3 };
})();
})();
}

function contains(rect: ScreenshotRect, x: number, y: number): boolean {
  return x >= rect.left && x < rect.left + rect.width && y >= rect.top && y < rect.top + rect.height;
}

function renderAnnotationSvg(
  annotation: ScreenshotAnnotation,
  markerId: string,
  mosaicPatternId: string,
) {
return (annotation.kind === 'arrow') ? (() => {
    return (
      <line
        key={annotation.id}
        className="mac-shot-annot mac-shot-annot-arrow"
        data-kind="arrow"
        x1={annotation.start.x}
        y1={annotation.start.y}
        x2={annotation.end.x}
        y2={annotation.end.y}
        stroke={annotation.color ?? DEFAULT_ARROW_COLOR}
        strokeWidth={annotation.strokeWidth ?? 3.5}
        strokeLinecap="round"
        markerEnd={`url(#${markerId})`}
      />
    );
  })() : (annotation.kind === 'redact-brush') ? (() => {
const r = annotation.radius ?? DEFAULT_BRUSH_RADIUS;
return (annotation.points.length === 1) ? (() => {
      const pt = annotation.points[0]!;
      return (
        <circle
          key={annotation.id}
          className="mac-shot-annot mac-shot-annot-brush"
          data-kind="redact-brush"
          cx={pt.x}
          cy={pt.y}
          r={r}
          fill={annotation.color ?? DEFAULT_BRUSH_COLOR}
          opacity={0.94}
        />
      );
    })() : (() => {
const pts = annotation.points.map((p) => `${p.x},${p.y}`).join(' ');
return (
      <g key={annotation.id} className="mac-shot-annot mac-shot-annot-brush" data-kind="redact-brush">
        <polyline
          points={pts}
          fill="none"
          stroke={annotation.color ?? DEFAULT_BRUSH_COLOR}
          strokeWidth={r * 2}
          strokeLinecap="round"
          strokeLinejoin="round"
          opacity={0.92}
        />
        <polyline
          points={pts}
          fill="none"
          stroke={`url(#${mosaicPatternId})`}
          strokeWidth={Math.max(4, r * 1.4)}
          strokeLinecap="round"
          strokeLinejoin="round"
          opacity={0.55}
        />
      </g>
    );
})();
})() : (annotation.kind === 'redact-block') ? (() => {
    return (
      <rect
        key={annotation.id}
        className="mac-shot-annot mac-shot-annot-redact-block"
        data-kind="redact-block"
        x={annotation.rect.left}
        y={annotation.rect.top}
        width={annotation.rect.width}
        height={annotation.rect.height}
        fill={`url(#${mosaicPatternId})`}
        stroke="#0f172a"
        strokeWidth={1.5}
      />
    );
  })() : (() => {
return (
    <rect
      key={annotation.id}
      className="mac-shot-annot mac-shot-annot-box"
      data-kind="box"
      x={annotation.rect.left}
      y={annotation.rect.top}
      width={annotation.rect.width}
      height={annotation.rect.height}
      fill="none"
      stroke={annotation.color ?? DEFAULT_BOX_COLOR}
      strokeWidth={annotation.strokeWidth ?? 3}
    />
  );
})();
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
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const arrowMarkerId = `mac-shot-arrow-${uid}`;
  const mosaicPatternId = `mac-shot-mosaic-${uid}`;
  const clipPathId = `mac-shot-clip-${uid}`;

  const phaseRef = useRef<Phase>('idle');
  const [phase, setPhase] = useState<Phase>('idle');
  const [activeTool, setActiveTool] = useState<ScreenshotAnnotationToolId>('crop');
  const [selection, setSelection] = useState<ScreenshotRect | null>(null);
  const [app, setApp] = useState<ScreenshotAppRegion | null>(null);
  const [apps, setApps] = useState<ScreenshotAppRegion[]>([]);
  const [hoverAppId, setHoverAppId] = useState<string | null>(null);
  const [annotations, setAnnotations] = useState<ScreenshotAnnotation[]>([]);
  const [draftAnnotation, setDraftAnnotation] = useState<ScreenshotAnnotation | null>(null);
  const [message, setMessage] = useState('');
  const [savedImage, setSavedImage] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const drag = useRef<Drag | null>(null);
  const seqRef = useRef(0);
  const layer = useRef<HTMLDivElement>(null);
  const alive = useRef(false);
  const testId = (name: string) => `mac-pane-shot-${name}-${paneId}`;

  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);

  function transition(type: Action): boolean {
const next = runPanelScreenshotTransitionChip(phaseRef.current, type);
return (next === null) ? (() => { return false; })() : (() => {
phaseRef.current = next;
setPhase(next);
return true;
})();
}

  function resetEditorState() {
    drag.current = null;
    setSelection(null);
    setApp(null);
    setApps([]);
    setHoverAppId(null);
    setAnnotations([]);
    setDraftAnnotation(null);
    setActiveTool('crop');
  }

  function cancel() {
    ((transition('cancel')) ? (() => {
      resetEditorState();
      setMessage('');
    })() : undefined);
  }

  function undoLastAnnotation() {
    setAnnotations((previous) => (previous.length > 0 ? previous.slice(0, -1) : previous));
  }

  useEffect(() => {
    ((phase === 'apps' || phase === 'edit') ? (() => { layer.current?.focus(); })() : undefined);
  }, [phase]);

  function surfaceBounds(): ScreenshotRect | null {
const rect = surface.current?.getBoundingClientRect();
return (!rect || rect.width < 1 || rect.height < 1) ? (() => { return null; })() : (() => {
return { left: 0, top: 0, width: rect.width, height: rect.height };
})();
}

  function startContainerCapture() {
const bounds = surfaceBounds();
return (!bounds) ? (() => {
      setMessage('当前面板尺寸不可用，无法截屏。');
      return;
    })() : (() => {
((transition('edit')) ? (() => {
      setSavedImage(null);
      setMessage('');
      setApp(null);
      setApps([]);
      setHoverAppId(null);
      setAnnotations([]);
      setDraftAnnotation(null);
      setActiveTool('crop');
      setSelection(bounds);
    })() : undefined);
})();
}

  function appRegions(): ScreenshotAppRegion[] {
    const pane = surface.current?.getBoundingClientRect();
    return stream && pane ? stream.getAppRegions(pane) : [];
  }

  function openAppPicker() {
return (!stream || !transition('apps')) ? (() => { return; })() : (() => {
setApps(appRegions());
setHoverAppId(null);
setMessage('');
})();
}

  function pickApp(id: string) {
const bounds = surfaceBounds();
const match = appRegions().find((entry) => entry.id === id);
return (!match || !bounds) ? (() => {
      setMessage('该窗口已离开当前画面，请重新选择。');
      return;
    })() : (() => {
const clamped = clampRectToBounds(match.rect, bounds);
return (clamped.width < 1 || clamped.height < 1) ? (() => {
      setMessage('该窗口已离开当前面板，请重新选择。');
      return;
    })() : (() => {
((transition('select')) ? (() => {
      setMessage('');
      setApp({ ...match, rect: clamped });
      setAnnotations([]);
      setDraftAnnotation(null);
      setActiveTool('crop');
      setSelection(clamped);
    })() : undefined);
})();
})();
}

  function localPoint(event: { clientX: number; clientY: number }): ScreenshotPoint {
    const rect = surface.current!.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  }

  function beginDrag(event: PointerEvent, handle?: Handle) {
return (event.button !== 0 || drag.current || !selection || phase !== 'edit') ? (() => { return; })() : (() => {
const rawOrigin = localPoint(event);
event.stopPropagation();
event.preventDefault();
layer.current?.setPointerCapture?.(event.pointerId);
return (activeTool === 'crop' || handle) ? (() => {
      drag.current = {
        kind: 'crop',
        id: event.pointerId,
        origin: rawOrigin,
        initial: selection,
        handle,
      };
      return;
    })() : (() => {
const origin = clampPointToRect(rawOrigin, selection);
const nextDrag: AnnotationDrag = {
      kind: activeTool,
      id: event.pointerId,
      origin,
      points: [origin],
    };
drag.current = nextDrag;
setDraftAnnotation(buildAnnotationFromDrag(nextDrag, origin, selection, 'draft'));
})();
})();
}

  function updateDrag(event: PointerEvent, done: boolean) {
const current = drag.current;
return (!current || current.id !== event.pointerId) ? (() => { return; })() : (() => {
const containerBounds = surfaceBounds();
return (!containerBounds) ? (() => { return; })() : (current.kind === 'crop') ? (() => {
      const bounds = app ? clampRectToBounds(app.rect, containerBounds) : containerBounds;
      setSelection(transformCropSelection(current, localPoint(event), bounds));
      ((done) ? (() => { drag.current = null; })() : undefined);
      return;
    })() : (() => {
const annotationBounds = selection ? clampRectToBounds(selection, containerBounds) : containerBounds;
const clampedPt = clampPointToRect(localPoint(event), annotationBounds);
((current.kind === 'redact-brush') ? (() => {
      const last = current.points[current.points.length - 1];
      ((!last || Math.hypot(clampedPt.x - last.x, clampedPt.y - last.y) >= 1) ? (() => {
        current.points.push(clampedPt);
      })() : undefined);
    })() : undefined);
return (!done) ? (() => {
      setDraftAnnotation(buildAnnotationFromDrag(current, clampedPt, annotationBounds, 'draft'));
      return;
    })() : (() => {
drag.current = null;
setDraftAnnotation(null);
seqRef.current += 1;
const finalized = buildAnnotationFromDrag(current, clampedPt, annotationBounds, `ann-${seqRef.current}`);
((finalized) ? (() => {
      setAnnotations((previous) => [...previous, finalized]);
    })() : undefined);
})();
})();
})();
}

  async function confirm() {
const api = window.ztermMac?.panelScreenshot;
return (!selection || drag.current) ? (() => { return; })() : (!api) ? (() => {
      setMessage('当前环境不支持截屏。');
      return;
    })() : (!transition('confirm')) ? (() => { return; })() : (async () => {
setMessage('');
let finalPngBase64: string;
try {
      // Hide toolbar/handles and let the browser paint cleanly before Electron captures the container.
      await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
      for (let __policyOnce8 = (!alive.current) ? 1 : 0; __policyOnce8-- > 0;) { return; }

      const box = surface.current?.getBoundingClientRect();
      ((!box || box.width < 1 || box.height < 1) ? (() => {
        throw new Error('面板尺寸无效，请重试。');
      })() : undefined);
      const containerBounds: ScreenshotRect = { left: 0, top: 0, width: box.width, height: box.height };
      ((app) ? (() => {
        const current = appRegions().find((entry) => entry.id === app.id);
        const currentClamped = current ? clampRectToBounds(current.rect, containerBounds) : null;
        ((!currentClamped || (['left', 'top', 'width', 'height'] as const).some((key) =>
          Math.abs(currentClamped[key] - app.rect[key]) > 1)) ? (() => {
          throw new Error('APP 窗口的位置已变化，请取消后重新选择。');
        })() : undefined);
      })() : undefined);
      const cropRect = intersectScreenshotRects(selection, containerBounds);
      ((!cropRect) ? (() => { throw new Error('选框已离开面板，请重新框选。'); })() : undefined);

      const result = await api.captureRect({
        x: box.left,
        y: box.top,
        width: box.width,
        height: box.height,
      });
      for (let __policyOnce12 = (!alive.current) ? 1 : 0; __policyOnce12-- > 0;) { return; }
      ((!result.ok || !result.pngBase64) ? (() => { throw new Error(result.error || '未取得截图'); })() : undefined);

      finalPngBase64 = await compositeScreenshotAnnotations(
        result.pngBase64,
        { width: box.width, height: box.height },
        cropRect,
        annotations,
      );
      for (let __policyOnce14 = (!alive.current) ? 1 : 0; __policyOnce14-- > 0;) { return; }
    } catch (error) {
      for (let __policyOnce15 = (!alive.current) ? 1 : 0; __policyOnce15-- > 0;) { return; }
      transition('failed');
      setMessage(`截屏失败：${error instanceof Error ? error.message : String(error)}`);
      return;
    }
let localCopied = false;
const macClip = (window.ztermMac as {
      clipboard?: { writeImagePngBase64?: (base64: string) => Promise<void> };
    } | undefined)?.clipboard;
try {
      for (const __policyCond3 of [(macClip?.writeImagePngBase64)]) { for (let __policyOnce3 = __policyCond3 ? 1 : 0; __policyOnce3-- > 0;) {
        await macClip!.writeImagePngBase64!(finalPngBase64);
        localCopied = true;
      } for (let __policyElse3 = __policyCond3 ? 0 : 1; __policyElse3-- > 0;) { for (const __policyCond16 of [(typeof navigator !== 'undefined' && typeof navigator.clipboard?.write === 'function' && typeof ClipboardItem !== 'undefined')]) { for (let __policyOnce16 = __policyCond16 ? 1 : 0; __policyOnce16-- > 0;) {
        const binary = atob(finalPngBase64);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
        await navigator.clipboard!.write!([new ClipboardItem({ 'image/png': new Blob([bytes], { type: 'image/png' }) })]);
        localCopied = true;
      } for (let __policyElse16 = __policyCond16 ? 0 : 1; __policyElse16-- > 0;) {
        localCopied = false;
      } } } }
    } catch {
      localCopied = false;
    }
let hubStatus: ScreenshotHubPushStatus = 'unavailable';
const shareFn = window.ztermMac?.clipboardHub?.share;
for (let __policyOnce4 = (typeof shareFn === 'function') ? 1 : 0; __policyOnce4-- > 0;) {
      try {
        const sharedItem = buildSharedScreenshotItem(finalPngBase64, {
          label: app ? app.label : '面板截图',
        });
        const shareRes = await shareFn!(sharedItem);
        ((shareRes?.ok) ? (() => {
          hubStatus = 'shared';
          window.dispatchEvent(new CustomEvent(TRANSFER_HUB_UPDATED_EVENT));
        })() : (() => {
          hubStatus = 'failed';
        })());
      } catch {
        hubStatus = 'failed';
      }
    }
let remoteStatus: ScreenshotRemoteSyncStatus = 'none';
((stream) ? (() => {
      try {
        remoteStatus = stream.syncImageToRemoteClipboard(finalPngBase64) ? 'synced' : 'none';
      } catch {
        remoteStatus = 'failed';
      }
    })() : undefined);
return (!alive.current) ? (() => { return; })() : (async () => {
setSavedImage(finalPngBase64);
resetEditorState();
transition('copied');
setMessage(resolveScreenshotStatusMessage({ hubStatus, localCopied, remoteStatus }));
})();
})();
}

  async function save() {
return (!savedImage || saving) ? (() => { return; })() : (async () => {
const api = window.ztermMac?.panelScreenshot;
return (!api) ? (() => { return; })() : (async () => {
setSaving(true);
try {
      const result = await api.saveToDownloads(savedImage);
      ((!result.ok) ? (() => { throw new Error(result.error || '未取得保存路径'); })() : undefined);
      for (let __policyOnce20 = (!alive.current) ? 1 : 0; __policyOnce20-- > 0;) { return; }
      setSavedImage(null);
      setMessage(`已保存到 ${result.filePath || 'Downloads/ZTerm'}`);
    } catch (error) {
      ((alive.current) ? (() => { setMessage(`保存失败：${error instanceof Error ? error.message : String(error)}`); })() : undefined);
    } finally {
      ((alive.current) ? (() => { setSaving(false); })() : undefined);
    }
})();
})();
}

  const editing = phase === 'edit';
  const picking = phase === 'apps';
  const capturing = phase === 'capture';
  const activeToolRule = resolveScreenshotToolRule(activeTool);
  const hoveredApp = picking ? apps.find((entry) => entry.id === hoverAppId) : undefined;
  const allPreviewAnnotations = draftAnnotation ? [...annotations, draftAnnotation] : annotations;
  const containerBounds = editing ? surfaceBounds() : null;
  const onStop = (event: { stopPropagation: () => void }) => event.stopPropagation();

  return (
    <>
      {phase === 'idle' && (
        <div className="mac-shot-menu" onPointerDown={onStop} onClick={onStop}>
          <button
            type="button"
            className="mac-secondary-button"
            data-testid={testId('trigger')}
            disabled={saving}
            onClick={startContainerCapture}
          >
            📷 截屏
          </button>
          {message && (
            <div className="mac-shot-card" data-testid={testId(savedImage ? 'save-prompt' : 'toast')}>
              <span role="status">{message}</span>
              {savedImage && (
                <button
                  type="button"
                  className="mac-secondary-button"
                  data-testid={testId('save')}
                  disabled={saving}
                  onClick={() => void save()}
                >
                  保存到下载
                </button>
              )}
              <button
                type="button"
                className="mac-secondary-button"
                aria-label="关闭截图提示"
                disabled={saving}
                onClick={() => {
                  setMessage('');
                  setSavedImage(null);
                }}
              >
                ×
              </button>
            </div>
          )}
        </div>
      )}

      {capturing && app && (
        <div className="mac-shot-app-copy" aria-hidden="true" />
      )}

      {(editing || picking) && (
        <div
          ref={layer}
          className={`mac-shot-overlay${picking ? ' mac-shot-overlay-picking' : ''}${editing && activeToolRule.cursor === 'crosshair' ? ' mac-shot-crosshair' : ''}`}
          data-testid={testId(picking ? 'app-overlay' : 'confirm-overlay')}
          tabIndex={-1}
          onPointerDown={(event) => {
            event.stopPropagation();
          }}
          onPointerMove={(event) => updateDrag(event, false)}
          onPointerUp={(event) => updateDrag(event, true)}
          onLostPointerCapture={() => {
            drag.current = null;
            setDraftAnnotation(null);
          }}
          onClick={(event) => {
event.stopPropagation();
return (!picking) ? (() => { return; })() : (() => {
const { x, y } = localPoint(event);
const matches = appRegions().filter(({ rect }) => contains(rect, x, y));
((matches.length === 1) ? (() => { pickApp(matches[0]!.id); })() : (() => { setMessage(matches.length > 1 ? '此处有多个窗口，请从列表选择。' : '此处没有可截取的 APP 窗口。'); })());
})();
}}
          onKeyDown={(event) => {
event.stopPropagation();
((event.key === 'Escape') ? (() => { cancel(); })() : undefined);
return ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'z' && editing) ? (() => {
              event.preventDefault();
              undoLastAnnotation();
              return;
            })() : (() => {
((event.key === 'Enter' && event.target === event.currentTarget && editing) ? (() => { void confirm(); })() : undefined);
})();
}}
        >
          {hoveredApp && <div className="mac-shot-outline" style={hoveredApp.rect} />}

          {editing && selection && (
            <svg
              className="mac-shot-svg"
              data-testid={testId('svg')}
              viewBox={`0 0 ${Math.max(1, containerBounds?.width ?? selection.left + selection.width)} ${Math.max(1, containerBounds?.height ?? selection.top + selection.height)}`}
              preserveAspectRatio="none"
            >
              <defs>
                <marker
                  id={arrowMarkerId}
                  viewBox="0 0 10 10"
                  refX="8.5"
                  refY="5"
                  markerWidth="6"
                  markerHeight="6"
                  orient="auto-start-reverse"
                >
                  <path d="M 0 1 L 10 5 L 0 9 z" fill={DEFAULT_ARROW_COLOR} />
                </marker>
                <pattern
                  id={mosaicPatternId}
                  width="12"
                  height="12"
                  patternUnits="userSpaceOnUse"
                >
                  <rect x="0" y="0" width="6" height="6" fill="#1e293b" />
                  <rect x="6" y="0" width="6" height="6" fill="#334155" />
                  <rect x="0" y="6" width="6" height="6" fill="#475569" />
                  <rect x="6" y="6" width="6" height="6" fill="#0f172a" />
                </pattern>
                <clipPath id={clipPathId}>
                  <rect
                    x={selection.left}
                    y={selection.top}
                    width={selection.width}
                    height={selection.height}
                  />
                </clipPath>
              </defs>
              <g clipPath={`url(#${clipPathId})`}>
                {allPreviewAnnotations.map((annotation) =>
                  renderAnnotationSvg(annotation, arrowMarkerId, mosaicPatternId),
                )}
              </g>
            </svg>
          )}

          {editing && selection && (
            <div
              className="mac-shot-outline mac-shot-selection"
              data-testid={testId('rect')}
              style={{ ...selection, cursor: activeToolRule.cursor }}
              onPointerDown={(event) => beginDrag(event)}
            >
              {HANDLES.map((handle) => (
                <div
                  className="mac-shot-handle"
                  key={handle.id}
                  data-testid={testId(`handle-${handle.id}`)}
                  style={{
                    left: `${(handle.x + 1) * 50}%`,
                    top: `${(handle.y + 1) * 50}%`,
                    cursor: `${handle.id}-resize`,
                  }}
                  onPointerDown={(event) => beginDrag(event, handle)}
                />
              ))}
            </div>
          )}

          <div
            className="mac-shot-card mac-shot-toolbar"
            data-testid={testId('toolbar')}
            onClick={onStop}
            onPointerDown={onStop}
          >
            {picking && stream?.isDesktop && (
              <>
                <span>先打开要截屏的 APP 串流</span>
                <button
                  type="button"
                  className="mac-primary-button"
                  data-testid={testId('open-app-stream')}
                  onClick={() => {
                    cancel();
                    stream.openAppStreamPicker();
                  }}
                >
                  选择 APP 串流
                </button>
              </>
            )}
            {picking && !stream?.isDesktop && (
              <>
                <span>{apps.length ? '点击画面或选择当前可见窗口' : '当前画面没有可截取的 APP 窗口'}</span>
                <div className="mac-shot-apps">
                  {apps.map(({ id, label }) => (
                    <button
                      key={id}
                      type="button"
                      className="mac-secondary-button"
                      data-testid={`mac-pane-shot-app-item-${id}`}
                      onMouseEnter={() => setHoverAppId(id)}
                      onMouseLeave={() => setHoverAppId(null)}
                      onClick={() => pickApp(id)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  className="mac-secondary-button"
                  data-testid={testId('back-to-crop')}
                  onClick={() => transition('back')}
                >
                  返回面板
                </button>
              </>
            )}
            {editing && selection && (
              <>
                <span className="mac-shot-dim">
                  {app ? `${app.label} · ` : ''}
                  {Math.round(selection.width)} × {Math.round(selection.height)}
                </span>
                {SCREENSHOT_ANNOTATION_TOOL_RULES.map((tool) => (
                  <button
                    key={tool.id}
                    type="button"
                    className="mac-secondary-button"
                    aria-pressed={activeTool === tool.id}
                    data-testid={testId(`tool-${tool.id}`)}
                    title={tool.tooltip}
                    onClick={() => setActiveTool(tool.id)}
                  >
                    {tool.label}
                  </button>
                ))}
                {stream && (
                  <button
                    type="button"
                    className="mac-secondary-button"
                    data-testid={testId('app')}
                    title="从当前串流画面中选择可见 APP 区域"
                    onClick={openAppPicker}
                  >
                    APP 窗口
                  </button>
                )}
                <button
                  type="button"
                  className="mac-secondary-button"
                  data-testid={testId('undo')}
                  disabled={annotations.length === 0}
                  onClick={undoLastAnnotation}
                >
                  撤销
                </button>
                <button
                  type="button"
                  className="mac-primary-button"
                  data-testid={testId('confirm')}
                  onClick={() => void confirm()}
                >
                  确认并入中转站
                </button>
              </>
            )}
            <button
              type="button"
              className="mac-secondary-button"
              data-testid={testId('cancel')}
              onClick={cancel}
            >
              取消
            </button>
            {message && <span role="status">{message}</span>}
          </div>
        </div>
      )}
    </>
  );
}
