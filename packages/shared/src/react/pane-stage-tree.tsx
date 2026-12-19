import { Fragment, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { decideRow } from '../fsm/table-engine';
import type { SplitTreeDirection, SplitTreeNode } from '../workspace/split-tree-workspace';
import { PANE_TREE_LAYOUT, type PaneProfile } from './pane-profile';
import type { PaneSlotDefinition } from './pane-stage';
import {
  PREVIEW_RAIL_LONG_PRESS_MOVE_SLOP_PX,
  PREVIEW_RAIL_LONG_PRESS_MS,
  resolvePreviewRailOverscroll,
  resolvePreviewRailReorderTarget,
  type PreviewRailOverscrollEdge,
} from './preview-rail-gesture';

type ScrollableTileClipMode = 'reorder' | 'offscreen' | 'partial' | 'visible';

// @table:decisions object=PreviewRailGesture module=zterm_shared
const SCROLLABLE_TILE_CLIP_RULES: ReadonlyArray<{
  readonly reordering: boolean | null;
  readonly fullyOutside: boolean | null;
  readonly partiallyClipped: boolean | null;
  readonly mode: ScrollableTileClipMode;
}> = [
  { reordering: true, fullyOutside: null, partiallyClipped: null, mode: 'reorder' },
  { reordering: false, fullyOutside: true, partiallyClipped: null, mode: 'offscreen' },
  { reordering: false, fullyOutside: false, partiallyClipped: true, mode: 'partial' },
  { reordering: false, fullyOutside: false, partiallyClipped: false, mode: 'visible' },
];

type Size = { width: number; height: number };
type Rect = Size & { left: number; top: number };
type SplitRect = { id: string; direction: SplitTreeDirection; rect: Rect; available: number; ratio: number; shownRatio: number; min: number; max: number };
type Preview = { id: string; ratio: number } | null;

// Direction is the only source of axis, pointer, cursor and keyboard semantics.
const AXES = {
  row: { size: 'width', position: 'left', pointer: 'clientX', orientation: 'vertical', cursor: 'col-resize', decrease: 'ArrowLeft', increase: 'ArrowRight', label: '调整左右窗格大小' },
  column: { size: 'height', position: 'top', pointer: 'clientY', orientation: 'horizontal', cursor: 'row-resize', decrease: 'ArrowUp', increase: 'ArrowDown', label: '调整上下窗格大小' },
} as const;
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

function revealOffset(offset: number, start: number, length: number, viewport: number, canvas: number) {
  // Scroll as little as possible. Align oversized panes to their leading edge.
  const nearest = start - Math.max(0, viewport - length);
  return clamp(offset, Math.max(0, nearest), Math.min(start, canvas - viewport));
}

function measureTree(node: SplitTreeNode, divider: number, sizes: Map<string, Size>): Size {
  let size: Size;
  if (node.type === 'leaf') {
    size = { width: PANE_TREE_LAYOUT.minWidth, height: PANE_TREE_LAYOUT.minHeight };
  } else {
    const first = measureTree(node.first, divider, sizes);
    const second = measureTree(node.second, divider, sizes);
    const axis = AXES[node.direction].size;
    size = { width: Math.max(first.width, second.width), height: Math.max(first.height, second.height) };
    size[axis] = first[axis] + second[axis] + divider;
  }
  sizes.set(node.id, size);
  return size;
}

/** Recursively project the authoritative tree; leaf DOM stays keyed by pane ID. */
function projectTree(node: SplitTreeNode, rect: Rect, divider: number, sizes: Map<string, Size>, preview: Preview, panes: Map<string, Rect>, splits: SplitRect[]) {
  if (node.type === 'leaf') { panes.set(node.pane.id, rect); return; }
  const axis = AXES[node.direction];
  const available = rect[axis.size] - divider;
  const min = sizes.get(node.first.id)![axis.size] / available;
  const max = 1 - sizes.get(node.second.id)![axis.size] / available;
  const shownRatio = clamp(preview?.id === node.id ? preview.ratio : node.ratio, min, max);
  const firstSize = available * shownRatio;
  const first = { ...rect, [axis.size]: firstSize };
  const handle = { ...rect, [axis.position]: rect[axis.position] + firstSize, [axis.size]: divider };
  const second = { ...rect, [axis.position]: handle[axis.position] + divider, [axis.size]: available - firstSize };
  splits.push({ id: node.id, direction: node.direction, rect: handle, available, ratio: node.ratio, shownRatio, min, max });
  projectTree(node.first, first, divider, sizes, preview, panes, splits);
  projectTree(node.second, second, divider, sizes, preview, panes, splits);
}

function TreeDivider({ split, onChange, onPreview }: {
  split: SplitRect;
  onChange?: (id: string, ratio: number) => void;
  onPreview: (preview: Preview) => void;
}) {
  const axis = AXES[split.direction];
  const drag = useRef<{ pointerId: number; coordinate: number; ratio: number; shownRatio: number; lastRatio: number; element: HTMLDivElement } | null>(null);
  const latest = useRef({ split, onChange, onPreview });
  latest.current = { split, onChange, onPreview };
  const [dragging, setDragging] = useState(false);
  const finish = (cancel: boolean) => {
    const current = drag.current;
    if (!current) return;
    drag.current = null;
    if (current.element.hasPointerCapture(current.pointerId)) current.element.releasePointerCapture(current.pointerId);
    setDragging(false);
    onPreview(null);
    if (cancel && current.lastRatio !== current.ratio) onChange?.(split.id, current.ratio);
  };
  useEffect(() => () => {
    const current = drag.current;
    if (!current) return;
    drag.current = null;
    if (current.element.hasPointerCapture(current.pointerId)) current.element.releasePointerCapture(current.pointerId);
    latest.current.onPreview(null);
    if (current.lastRatio !== current.ratio) latest.current.onChange?.(latest.current.split.id, current.ratio);
  }, []);
  const move = (event: ReactPointerEvent<HTMLDivElement>) => {
    event.stopPropagation();
    const current = drag.current;
    if (!current || current.pointerId !== event.pointerId) return;
    event.preventDefault();
    const shown = clamp(current.shownRatio + (event[axis.pointer] - current.coordinate) / split.available, split.min, split.max);
    // A click or a return to the start must preserve the unclamped preference.
    const ratio = shown === current.shownRatio ? current.ratio : shown;
    if (ratio === current.lastRatio) return;
    current.lastRatio = ratio;
    onPreview({ id: split.id, ratio });
    onChange?.(split.id, ratio);
  };
  return (
    <div
      role="separator"
      tabIndex={onChange ? 0 : -1}
      aria-label={axis.label}
      aria-orientation={axis.orientation}
      aria-valuemin={Math.round(split.min * 100)}
      aria-valuemax={Math.round(split.max * 100)}
      aria-valuenow={Math.round(split.shownRatio * 100)}
      aria-disabled={!onChange}
      data-testid="pane-stage-divider"
      data-split-node-id={split.id}
      style={{ position: 'absolute', ...split.rect, cursor: onChange ? axis.cursor : 'default', touchAction: 'none', userSelect: 'none', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1 }}
      onPointerDown={event => {
        event.stopPropagation();
        if (!onChange || event.button !== 0 || drag.current) return;
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        event.currentTarget.focus({ preventScroll: true });
        drag.current = { pointerId: event.pointerId, coordinate: event[axis.pointer], ratio: split.ratio, shownRatio: split.shownRatio, lastRatio: split.ratio, element: event.currentTarget };
        setDragging(true);
      }}
      onPointerMove={move}
      onPointerUp={event => { event.stopPropagation(); if (drag.current?.pointerId === event.pointerId) { move(event); finish(false); } }}
      onPointerCancel={event => { event.stopPropagation(); if (drag.current?.pointerId === event.pointerId) finish(true); }}
      onLostPointerCapture={event => { event.stopPropagation(); if (drag.current?.pointerId === event.pointerId) finish(true); }}
      onKeyDown={event => {
        if (event.key === 'Escape' && drag.current) { event.preventDefault(); event.stopPropagation(); finish(true); return; }
        if (!onChange || drag.current) return;
        const delta = { [axis.decrease]: -PANE_TREE_LAYOUT.keyboardStep, [axis.increase]: PANE_TREE_LAYOUT.keyboardStep }[event.key];
        if (delta === undefined) return;
        event.preventDefault(); event.stopPropagation();
        const ratio = clamp(split.shownRatio + delta, split.min, split.max);
        if (ratio !== split.shownRatio) onChange(split.id, ratio);
      }}
      onDoubleClick={event => { event.preventDefault(); event.stopPropagation(); if (!drag.current) onChange?.(split.id, .5); }}
    >
      <span aria-hidden="true" style={{ width: split.direction === 'row' ? 2 : '100%', height: split.direction === 'row' ? '100%' : 2, background: 'var(--zterm-divider, rgba(148, 163, 184, 0.5))', pointerEvents: 'none' }} />
      {dragging ? <output style={{ position: 'absolute', pointerEvents: 'none', padding: 4, borderRadius: 4, color: 'var(--zterm-text, #fff)', background: 'var(--zterm-surface, #18202c)' }}>{Math.round(split.shownRatio * 100)}%</output> : null}
    </div>
  );
}

interface QuadPreviewRailLayout<TTabId extends string = string> {
  railRect: Rect;
  trackWidth: number;
  trackHeight: number;
  stepPx: number;
  scrollable: boolean;
  railSlots: PaneSlotDefinition<TTabId>[];
  previewSlots: PaneSlotDefinition<TTabId>[];
  activeSlot: { slot: PaneSlotDefinition<TTabId>; index: number; rect: Rect };
  items: Array<{ slot: PaneSlotDefinition<TTabId>; isActiveSlot: boolean; rect: Rect }>;
}

function projectQuad<TTabId extends string>(
  mode: 'left' | 'bottom',
  slots: PaneSlotDefinition<TTabId>[],
  size: Size,
  panes: Map<string, Rect>,
  tallestSource: number,
): QuadPreviewRailLayout<TTabId> | null {
  const mainIndex = slots.findIndex(slot => slot.isActive);
  const main = mainIndex >= 0 ? slots[mainIndex] : undefined;
  if (!main || slots.length < 4 || slots.length > 16) {
    throw new Error('A multi-pane focus layout requires one active pane and between 4 and 16 slots');
  }
  const { width, height } = size;
  const gap = Math.min(4, width / 8, height / 8);
  const visibleCount = slots.length === 4 ? 4 : 3;
  const step = ((mode === 'left' ? height : width) + gap) / visibleCount;
  // Reserve room for any source at full width without moving the row on focus.
  const remainingHeight = height - gap - width * tallestSource;
  const rail = mode === 'left' ? Math.min(width * .28, height * .45)
    : clamp(remainingHeight, height * .20, height * .23);
  panes.set(main.id, mode === 'left'
    ? { top: 0, left: 0, width: width - rail - gap, height }
    : { top: rail + gap, left: 0, width, height: height - rail - gap });
  const railSlots = [...slots];
  const previewSlots = slots.filter(slot => slot !== main);
  const railRect = mode === 'left'
    ? { left: width - rail, top: 0, width: rail, height }
    : { left: 0, top: 0, width, height: rail };
  if (slots.length === 4) {
    let activeSlotRect: Rect = { left: railRect.left, top: railRect.top, width: rail, height: step - gap };
    slots.forEach((slot, index) => {
      const slotRect = mode === 'left'
        ? { left: width - rail, top: step * index, width: rail, height: step - gap }
        : { left: step * index, top: 0, width: step - gap, height: rail };
      if (slot === main) {
        activeSlotRect = slotRect;
      } else {
        panes.set(slot.id, slotRect);
      }
    });
    return {
      railRect,
      trackWidth: width,
      trackHeight: height,
      stepPx: step,
      scrollable: false,
      railSlots,
      previewSlots,
      activeSlot: { slot: main, index: mainIndex, rect: activeSlotRect },
      items: [],
    };
  }
  const items = slots.map((slot, index) => ({
    slot,
    isActiveSlot: slot === main,
    rect: mode === 'left'
      ? { left: 0, top: step * index, width: rail, height: step - gap }
      : { left: step * index, top: 0, width: step - gap, height: rail },
  }));
  const activeItem = items[mainIndex]!;
  const span = Math.max(0, step * slots.length - gap);
  return {
    railRect,
    trackWidth: mode === 'bottom' ? Math.max(width, span) : rail,
    trackHeight: mode === 'left' ? Math.max(height, span) : rail,
    stepPx: step,
    scrollable: true,
    railSlots,
    previewSlots,
    activeSlot: { slot: main, index: mainIndex, rect: activeItem.rect },
    items,
  };
}

export function PaneTreeStage<TTabId extends string>({
  tree,
  quadLayout,
  profile,
  slots,
  zoomedPaneId,
  onSplitResize,
  onPreviewRailAdd,
  onPreviewRailReorder,
  onVisiblePreviewPanesChange,
  renderFrame,
}: {
  tree?: SplitTreeNode;
  quadLayout?: 'left' | 'bottom';
  profile: PaneProfile;
  slots: PaneSlotDefinition<TTabId>[];
  zoomedPaneId?: string | null;
  onSplitResize?: (id: string, ratio: number) => void;
  onPreviewRailAdd?: (edge: 'start' | 'end') => void;
  onPreviewRailReorder?: (fromPaneId: string, toPaneId: string) => void;
  onVisiblePreviewPanesChange?: (visiblePaneIds: ReadonlySet<string>) => void;
  renderFrame: (slot: PaneSlotDefinition<TTabId>, style: CSSProperties, hidden: boolean) => ReactNode;
}) {
  const container = useRef<HTMLElement>(null);
  const railRef = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState<Size>({ width: 0, height: 0 });
  const [preview, setPreview] = useState<Preview>(null);
  const [tallestSource, setTallestSource] = useState(0);
  const [railScrollOffset, setRailScrollOffset] = useState(0);
  const [overscrollState, setOverscrollState] = useState<{ edge: PreviewRailOverscrollEdge; pullPx: number; armed: boolean } | null>(null);
  const [reorderState, setReorderState] = useState<{ fromId: string; fromIndex: number; targetIndex: number; deltaPrimaryPx: number } | null>(null);
  const gestureRef = useRef<{
    pointerId: number;
    fromId: string;
    fromIndex: number;
    startX: number;
    startY: number;
    startScroll: number;
    startedAtStart: boolean;
    startedAtEnd: boolean;
    scrolled: boolean;
    reordering: boolean;
    timer: number | null;
    overscroll: { edge: PreviewRailOverscrollEdge; pullPx: number; armed: boolean } | null;
    targetIndex: number;
  } | null>(null);
  const suppressClickUntilRef = useRef(0);
  const lastVisibleSignatureRef = useRef('');
  useLayoutEffect(() => {
    const stage = container.current;
    if (!stage || quadLayout !== 'bottom') return;
    let ratios = new Map<string, number>();
    const measure = () => {
      const next = new Map<string, number>();
      for (const frame of stage.querySelectorAll<HTMLElement>('[data-pane-id]')) {
        const id = frame.dataset.paneId!;
        const source = frame.querySelector<HTMLElement>('[data-pane-source-aspect]');
        const aspect = Number(source?.dataset.paneSourceAspect);
        if (Number.isFinite(aspect) && aspect > 0) next.set(id, 1 / aspect);
        // Focus swaps replace preview canvases before their first decoded frame.
        else if (frame.querySelector('canvas') && ratios.has(id)) next.set(id, ratios.get(id)!);
      }
      ratios = next;
      setTallestSource(Math.max(0, ...ratios.values()));
    };
    measure();
    const observer = new MutationObserver(measure);
    observer.observe(stage, { subtree: true, childList: true, attributeFilter: ['data-pane-source-aspect', 'data-pane-id'] });
    return () => observer.disconnect();
  }, [quadLayout]);
  useLayoutEffect(() => {
    const element = container.current!;
    const update = () => {
      const rect = element.getBoundingClientRect();
      setSize({ width: element.clientWidth || rect.width, height: element.clientHeight || rect.height });
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const divider = PANE_TREE_LAYOUT.dividerPx;
  const minima = new Map<string, Size>();
  const min = tree && !quadLayout ? measureTree(tree, divider, minima) : size;
  const canvas = { width: Math.max(size.width, min.width), height: Math.max(size.height, min.height) };
  const panes = new Map<string, Rect>();
  const splits: SplitRect[] = [];
  const previewRail = quadLayout ? projectQuad(quadLayout, slots, canvas, panes, tallestSource) : null;
  if (!quadLayout && tree) projectTree(tree, { left: 0, top: 0, ...canvas }, divider, minima, preview, panes, splits);
  const slotIds = new Set(slots.map(slot => slot.id));
  for (const id of panes.keys()) if (!slotIds.has(id)) throw new Error(`PaneStage: missing slot for pane ${id}`);
  const zoom = zoomedPaneId && panes.has(zoomedPaneId) ? zoomedPaneId : null;
  const zoomRect = { left: 0, top: 0, width: Math.max(size.width, PANE_TREE_LAYOUT.minWidth), height: Math.max(size.height, PANE_TREE_LAYOUT.minHeight) };
  const activeId = slots.find(slot => slot.isActive)?.id;
  const activeRect = activeId ? panes.get(activeId) : undefined;
  useLayoutEffect(() => {
    const element = container.current!;
    if (zoom) { element.scrollLeft = 0; element.scrollTop = 0; return; }
    if (!activeRect || !size.width || !size.height) return;
    element.scrollLeft = revealOffset(element.scrollLeft, activeRect.left, activeRect.width, size.width, canvas.width);
    element.scrollTop = revealOffset(element.scrollTop, activeRect.top, activeRect.height, size.height, canvas.height);
  }, [activeId, zoom, size.width, size.height, canvas.width, canvas.height,
    activeRect?.left, activeRect?.top, activeRect?.width, activeRect?.height]);

  useEffect(() => {
    if (!onVisiblePreviewPanesChange) return;
    const visible = new Set<string>();
    if (zoom) {
      visible.add(zoom);
    } else if (!quadLayout || !previewRail) {
      for (const slot of slots) visible.add(slot.id);
    } else {
      if (activeId) visible.add(activeId);
      if (!previewRail.scrollable) {
        for (const slot of previewRail.railSlots) visible.add(slot.id);
      } else {
        const railViewportSize = quadLayout === 'bottom' ? previewRail.railRect.width : previewRail.railRect.height;
        const startOffset = Math.max(0, railScrollOffset);
        const endOffset = startOffset + Math.max(1, railViewportSize);
        for (const item of previewRail.items) {
          const itemStart = quadLayout === 'bottom' ? item.rect.left : item.rect.top;
          const itemLen = quadLayout === 'bottom' ? item.rect.width : item.rect.height;
          if (itemStart + itemLen > startOffset && itemStart < endOffset) {
            visible.add(item.slot.id);
          }
        }
      }
    }
    const sig = [...visible].sort().join('\0');
    if (sig !== lastVisibleSignatureRef.current) {
      lastVisibleSignatureRef.current = sig;
      onVisiblePreviewPanesChange(visible);
    }
  }, [activeId, onVisiblePreviewPanesChange, previewRail, quadLayout, railScrollOffset, slots, zoom]);

  const latestCallbacksRef = useRef({ previewRail, quadLayout, onPreviewRailAdd, onPreviewRailReorder });
  latestCallbacksRef.current = { previewRail, quadLayout, onPreviewRailAdd, onPreviewRailReorder };

  useEffect(() => {
    const handleMove = (event: PointerEvent) => {
      const g = gestureRef.current;
      const { previewRail: railInfo, quadLayout: qMode, onPreviewRailAdd: addCb, onPreviewRailReorder: reorderCb } = latestCallbacksRef.current;
      if (!g || g.pointerId !== event.pointerId || !qMode || !railInfo) return;
      const deltaX = event.clientX - g.startX;
      const deltaY = event.clientY - g.startY;
      const deltaPrimary = qMode === 'bottom' ? deltaX : deltaY;
      const deltaCross = qMode === 'bottom' ? deltaY : deltaX;
      if (!g.reordering) {
        if (Math.hypot(deltaX, deltaY) > PREVIEW_RAIL_LONG_PRESS_MOVE_SLOP_PX && g.timer !== null) {
          window.clearTimeout(g.timer);
          g.timer = null;
        }
        const railEl = railRef.current;
        if (railInfo.scrollable) {
          if (Math.abs(deltaPrimary) > PREVIEW_RAIL_LONG_PRESS_MOVE_SLOP_PX && Math.abs(deltaPrimary) >= Math.abs(deltaCross)) {
            const maxScroll = Math.max(
              0,
              qMode === 'bottom' ? railInfo.trackWidth - railInfo.railRect.width : railInfo.trackHeight - railInfo.railRect.height,
            );
            const rawTarget = g.startScroll - deltaPrimary;
            const nextScroll = clamp(rawTarget, 0, maxScroll);
            if (railEl) {
              if (qMode === 'bottom') railEl.scrollLeft = nextScroll;
              else railEl.scrollTop = nextScroll;
            }
            g.scrolled = true;
            setRailScrollOffset(nextScroll);
            if (addCb && (rawTarget < 0 || rawTarget > maxScroll)) {
              const excessPull = rawTarget < 0 ? -rawTarget : -(rawTarget - maxScroll);
              const nextOverscroll = resolvePreviewRailOverscroll({
                atStart: rawTarget < 0,
                atEnd: rawTarget > maxScroll,
                startedAtEdge: rawTarget < 0 ? g.startedAtStart : g.startedAtEnd,
                deltaPrimaryPx: excessPull,
                deltaCrossPx: deltaCross,
              });
              g.overscroll = nextOverscroll.edge ? nextOverscroll : null;
              setOverscrollState(g.overscroll);
            } else if (g.overscroll) {
              g.overscroll = null;
              setOverscrollState(null);
            }
          }
          return;
        }
        if (!addCb) return;
        const atStart = !railEl
          ? true
          : (qMode === 'bottom' ? railEl.scrollLeft <= 1 : railEl.scrollTop <= 1);
        const atEnd = !railEl
          ? true
          : (qMode === 'bottom'
              ? railEl.scrollLeft + railEl.clientWidth >= railEl.scrollWidth - 1
              : railEl.scrollTop + railEl.clientHeight >= railEl.scrollHeight - 1);
        const nextOverscroll = resolvePreviewRailOverscroll({
          atStart,
          atEnd,
          startedAtEdge: true,
          deltaPrimaryPx: deltaPrimary,
          deltaCrossPx: deltaCross,
        });
        g.overscroll = nextOverscroll.edge ? nextOverscroll : null;
        setOverscrollState(g.overscroll);
        return;
      }
      if (!reorderCb) return;
      const startCenter = (g.fromIndex + 0.5) * railInfo.stepPx;
      const targetIndex = resolvePreviewRailReorderTarget({
        itemCount: railInfo.railSlots.length,
        stepPx: railInfo.stepPx,
        pointerTrackOffsetPx: startCenter + deltaPrimary,
        fromIndex: g.fromIndex,
      });
      g.targetIndex = targetIndex;
      setReorderState({
        fromId: g.fromId,
        fromIndex: g.fromIndex,
        targetIndex,
        deltaPrimaryPx: deltaPrimary,
      });
    };

    const finishGesture = (event: PointerEvent, commit: boolean) => {
      const g = gestureRef.current;
      if (!g || g.pointerId !== event.pointerId) return;
      gestureRef.current = null;
      if (g.timer !== null) {
        window.clearTimeout(g.timer);
      }
      const { previewRail: railInfo, onPreviewRailAdd: addCb, onPreviewRailReorder: reorderCb } = latestCallbacksRef.current;
      if (g.reordering) {
        suppressClickUntilRef.current = Date.now() + 260;
        if (commit && railInfo && g.targetIndex !== g.fromIndex) {
          const targetSlot = railInfo.railSlots[g.targetIndex];
          if (targetSlot) reorderCb?.(g.fromId, targetSlot.id);
        }
      } else if (commit && g.overscroll?.armed && g.overscroll.edge) {
        suppressClickUntilRef.current = Date.now() + 260;
        const edge = g.overscroll.edge;
        addCb?.(edge);
        requestAnimationFrame(() => {
          const el = railRef.current;
          if (!el) return;
          if (edge === 'start') {
            el.scrollLeft = 0;
            el.scrollTop = 0;
          } else {
            el.scrollLeft = el.scrollWidth;
            el.scrollTop = el.scrollHeight;
          }
        });
      } else if (g.scrolled) {
        suppressClickUntilRef.current = Date.now() + 260;
      }
      setOverscrollState(null);
      setReorderState(null);
    };

    const handleTouchMove = (event: TouchEvent) => {
      const g = gestureRef.current;
      const { previewRail: railInfo, quadLayout: qMode, onPreviewRailAdd: addCb } = latestCallbacksRef.current;
      if (!g || !qMode || !railInfo || !event.cancelable) return;
      if (g.reordering || g.scrolled || g.overscroll?.edge) {
        event.preventDefault();
        return;
      }
      if ((!addCb && !railInfo.scrollable) || event.touches.length !== 1) return;
      const touch = event.touches[0];
      if (!touch) return;
      const deltaPrimary = qMode === 'bottom' ? touch.clientX - g.startX : touch.clientY - g.startY;
      const deltaCross = qMode === 'bottom' ? touch.clientY - g.startY : touch.clientX - g.startX;
      if (railInfo.scrollable && Math.abs(deltaPrimary) >= Math.abs(deltaCross)) {
        event.preventDefault();
        return;
      }
      const railEl = railRef.current;
      const atStart = !railInfo.scrollable || !railEl
        ? true
        : (qMode === 'bottom' ? railEl.scrollLeft <= 1 : railEl.scrollTop <= 1);
      const atEnd = !railInfo.scrollable || !railEl
        ? true
        : (qMode === 'bottom'
            ? railEl.scrollLeft + railEl.clientWidth >= railEl.scrollWidth - 1
            : railEl.scrollTop + railEl.clientHeight >= railEl.scrollHeight - 1);
      const pullingOutward = (atStart && deltaPrimary > 1) || (atEnd && deltaPrimary < -1);
      if (pullingOutward && Math.abs(deltaPrimary) >= Math.abs(deltaCross)) {
        event.preventDefault();
      }
    };

    const onUp = (event: PointerEvent) => finishGesture(event, true);
    const onCancel = (event: PointerEvent) => finishGesture(event, false);
    const stageEl = container.current;
    stageEl?.addEventListener('touchmove', handleTouchMove, { passive: false });
    window.addEventListener('pointermove', handleMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    return () => {
      if (gestureRef.current?.timer !== null && gestureRef.current?.timer !== undefined) {
        window.clearTimeout(gestureRef.current.timer);
      }
      gestureRef.current = null;
      stageEl?.removeEventListener('touchmove', handleTouchMove);
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
    };
  }, []);

  const handleStagePointerDownCapture = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!quadLayout || !previewRail || zoom || gestureRef.current) return;
    if (!previewRail.scrollable && !onPreviewRailAdd && !onPreviewRailReorder) return;
    const targetEl = event.target instanceof Element ? event.target : null;
    if (!targetEl || targetEl.closest('.workspace-pane-actions, [data-no-drag="true"]')) return;
    const frameEl = targetEl.closest<HTMLElement>('[data-pane-rail-id], [data-pane-id]');
    const paneId = frameEl?.dataset.paneRailId ?? frameEl?.dataset.paneId;
    if (!paneId) return;
    const fromIndex = previewRail.railSlots.findIndex(slot => slot.id === paneId);
    if (fromIndex < 0) return;
    // Do not capture gestures on the primary main viewport frame (only rail tiles).
    if (!frameEl?.dataset.paneRailId && previewRail.activeSlot.slot.id === paneId) return;
    const canReorder = Boolean(onPreviewRailReorder && previewRail.railSlots.length >= 2);
    const timer = canReorder
      ? window.setTimeout(() => {
          const g = gestureRef.current;
          if (!g || g.pointerId !== event.pointerId) return;
          g.reordering = true;
          g.overscroll = null;
          setOverscrollState(null);
          setReorderState({
            fromId: g.fromId,
            fromIndex: g.fromIndex,
            targetIndex: g.fromIndex,
            deltaPrimaryPx: 0,
          });
        }, PREVIEW_RAIL_LONG_PRESS_MS)
      : null;
    const startScroll = railRef.current
      ? (quadLayout === 'bottom' ? railRef.current.scrollLeft : railRef.current.scrollTop)
      : 0;
    const maxStartScroll = previewRail.scrollable
      ? Math.max(
          0,
          quadLayout === 'bottom'
            ? previewRail.trackWidth - previewRail.railRect.width
            : previewRail.trackHeight - previewRail.railRect.height,
        )
      : 0;
    const startedAtStart = !previewRail.scrollable || startScroll <= 1;
    const startedAtEnd = !previewRail.scrollable || startScroll >= maxStartScroll - 1;
    gestureRef.current = {
      pointerId: event.pointerId,
      fromId: paneId,
      fromIndex,
      startX: event.clientX,
      startY: event.clientY,
      startScroll,
      startedAtStart,
      startedAtEnd,
      scrolled: false,
      reordering: false,
      timer,
      overscroll: null,
      targetIndex: fromIndex,
    };
  };

  const previewTransformStyle = (slotId: string, inScrollableRail: boolean, inRail = false): CSSProperties => {
    const isRailTile = inRail || Boolean(previewRail?.previewSlots.some(slot => slot.id === slotId));
    const touchAction: CSSProperties['touchAction'] | undefined = !isRailTile
      ? undefined
      : reorderState || overscrollState?.edge || inScrollableRail
        ? 'none'
        : (quadLayout === 'bottom' ? 'pan-y' : 'pan-x');
    if (reorderState?.fromId === slotId) {
      const translate = quadLayout === 'bottom'
        ? `translateX(${reorderState.deltaPrimaryPx}px)`
        : `translateY(${reorderState.deltaPrimaryPx}px)`;
      return {
        transform: `${translate} scale(1.04)`,
        zIndex: 30,
        boxShadow: '0 0 0 2px var(--zterm-settings-accent, #3b82f6)',
        opacity: 0.92,
        touchAction,
      };
    }
    if (reorderState && previewRail && reorderState.targetIndex !== reorderState.fromIndex
      && previewRail.railSlots[reorderState.targetIndex]?.id === slotId) {
      return {
        boxShadow: '0 0 0 2px var(--zterm-settings-accent, #3b82f6)',
        opacity: 0.85,
        touchAction,
      };
    }
    if (!inScrollableRail && overscrollState?.edge && isRailTile) {
      const shift = overscrollState.edge === 'start' ? overscrollState.pullPx : -overscrollState.pullPx;
      return {
        transform: quadLayout === 'bottom' ? `translateX(${shift}px)` : `translateY(${shift}px)`,
        touchAction,
      };
    }
    return touchAction ? { touchAction } : {};
  };

  const renderOverscrollIndicator = (edge: 'start' | 'end', armed: boolean, rect: Rect, axis: 'left' | 'bottom') => {
    const startEdge = edge === 'start';
    const posStyle: CSSProperties = axis === 'bottom'
      ? {
          top: rect.top + 6,
          bottom: undefined,
          height: Math.max(24, rect.height - 12),
          ...(startEdge ? { left: rect.left + 6 } : { left: Math.max(6, rect.left + rect.width - 96) }),
          width: 90,
        }
      : {
          left: rect.left + 6,
          width: Math.max(24, rect.width - 12),
          ...(startEdge ? { top: rect.top + 6 } : { top: Math.max(6, rect.top + rect.height - 44) }),
          height: 38,
        };
    return (
      <div
        data-testid="preview-rail-overscroll-indicator"
        data-edge={edge}
        data-armed={armed ? 'true' : 'false'}
        className="preview-rail-overscroll-pill"
        style={{
          position: 'absolute',
          ...posStyle,
          zIndex: 25,
          pointerEvents: 'none',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          borderRadius: 10,
          fontSize: 12,
          fontWeight: 600,
          background: armed ? 'var(--zterm-settings-accent, #3b82f6)' : 'var(--zterm-panel-bg, rgba(24,32,44,0.92))',
          color: armed ? 'var(--zterm-settings-accent-text, #fff)' : 'var(--zterm-panel-text, #e2e8f0)',
          border: '1px solid var(--zterm-panel-border, rgba(148,163,184,0.35))',
        }}
      >
        {armed ? '松手拉出空槽' : '＋ 拉出空槽'}
      </div>
    );
  };

  const scrollablePreviewById = new Map<string, Rect>();
  if (previewRail?.scrollable) {
    for (const item of previewRail.items) {
      if (!item.isActiveSlot) {
        scrollablePreviewById.set(item.slot.id, item.rect);
      }
    }
  }
  const maxRailScroll = previewRail && previewRail.scrollable
    ? Math.max(
        0,
        quadLayout === 'bottom'
          ? previewRail.trackWidth - previewRail.railRect.width
          : previewRail.trackHeight - previewRail.railRect.height,
      )
    : 0;
  const clampedRailScroll = clamp(railScrollOffset, 0, maxRailScroll);
  const scrollablePreviewLayout = (slotId: string, rect: Rect): { pos: Rect; clipStyle: CSSProperties } => {
    const railRect = previewRail!.railRect;
    const overscrollShift = overscrollState?.edge
      ? (overscrollState.edge === 'start' ? overscrollState.pullPx : -overscrollState.pullPx)
      : 0;
    const left = railRect.left + rect.left - (quadLayout === 'bottom' ? clampedRailScroll : 0) + (quadLayout === 'bottom' ? overscrollShift : 0);
    const top = railRect.top + rect.top - (quadLayout === 'left' ? clampedRailScroll : 0) + (quadLayout === 'left' ? overscrollShift : 0);
    const pos: Rect = { left, top, width: rect.width, height: rect.height };
    const clipLeft = Math.max(0, railRect.left - left);
    const clipRight = Math.max(0, (left + rect.width) - (railRect.left + railRect.width));
    const clipTop = Math.max(0, railRect.top - top);
    const clipBottom = Math.max(0, (top + rect.height) - (railRect.top + railRect.height));
    const isReorderingThis = reorderState?.fromId === slotId;
    const fullyOutside = clipLeft + clipRight >= rect.width || clipTop + clipBottom >= rect.height;
    const partiallyClipped = clipLeft > 0 || clipRight > 0 || clipTop > 0 || clipBottom > 0;
    const { mode } = decideRow(
      SCROLLABLE_TILE_CLIP_RULES,
      (row) => (row.reordering === null || row.reordering === isReorderingThis)
        && (row.fullyOutside === null || row.fullyOutside === fullyOutside)
        && (row.partiallyClipped === null || row.partiallyClipped === partiallyClipped),
    );
    if (mode === 'reorder') {
      return { pos, clipStyle: {} };
    }
    if (mode === 'offscreen') {
      return {
        pos,
        clipStyle: {
          clipPath: 'inset(100%)',
          pointerEvents: 'none',
          visibility: 'hidden',
          zIndex: 3,
        },
      };
    }
    if (mode === 'partial') {
      return {
        pos,
        clipStyle: {
          clipPath: `inset(${clipTop}px ${clipRight}px ${clipBottom}px ${clipLeft}px)`,
          zIndex: 3,
        },
      };
    }
    return { pos, clipStyle: { zIndex: 3 } };
  };

  return (
    <main ref={container} data-testid="pane-stage-split" data-stage-mode={profile.mode} data-pane-tree="true" style={{ flex: 1, minWidth: 0, minHeight: 0, position: 'relative', overflow: 'auto', margin: profile.stage.outerMargin }}>
      <div
        data-testid="pane-stage-canvas"
        onPointerDownCapture={handleStagePointerDownCapture}
        onClickCapture={(event) => {
          if (Date.now() < suppressClickUntilRef.current) {
            event.preventDefault();
            event.stopPropagation();
            suppressClickUntilRef.current = 0;
          }
        }}
        onWheel={(event) => {
          if (zoom || !previewRail?.scrollable) return;
          const targetEl = event.target instanceof Element ? event.target : null;
          const frameEl = targetEl?.closest<HTMLElement>('[data-pane-rail-id], [data-pane-id]');
          const railTargetId = frameEl?.dataset.paneRailId ?? frameEl?.dataset.paneId;
          const inPreview = Boolean(
            (railTargetId && (scrollablePreviewById.has(railTargetId) || previewRail.activeSlot.slot.id === railTargetId))
            || targetEl?.closest('[data-testid="pane-stage-preview-rail"]'),
          );
          if (!inPreview) return;
          const delta = quadLayout === 'bottom'
            ? (Math.abs(event.deltaX) >= Math.abs(event.deltaY) ? event.deltaX : event.deltaY)
            : event.deltaY;
          if (!Number.isFinite(delta) || delta === 0) return;
          const railEl = railRef.current;
          const currentScroll = railEl
            ? (quadLayout === 'bottom' ? railEl.scrollLeft : railEl.scrollTop)
            : clampedRailScroll;
          const nextScroll = clamp(currentScroll + delta, 0, maxRailScroll);
          if (nextScroll === currentScroll) return;
          event.preventDefault();
          if (railEl) {
            if (quadLayout === 'bottom') railEl.scrollLeft = nextScroll;
            else railEl.scrollTop = nextScroll;
          }
          setRailScrollOffset(nextScroll);
        }}
        style={{ position: 'relative', ...(zoom ? { width: zoomRect.width, height: zoomRect.height } : canvas) }}
      >
        {!zoom && previewRail && previewRail.scrollable && (
          <div
            ref={railRef}
            data-testid="pane-stage-preview-rail"
            onScroll={(event) => {
              const el = event.currentTarget;
              setRailScrollOffset(quadLayout === 'bottom' ? el.scrollLeft : el.scrollTop);
            }}
            style={{
              position: 'absolute',
              left: previewRail.railRect.left,
              top: previewRail.railRect.top,
              width: previewRail.railRect.width,
              height: previewRail.railRect.height,
              overflowX: quadLayout === 'bottom' ? 'auto' : 'hidden',
              overflowY: quadLayout === 'left' ? 'auto' : 'hidden',
              zIndex: 1,
            }}
          >
            <div
              data-testid="pane-stage-preview-track"
              style={{
                position: 'relative',
                width: previewRail.trackWidth,
                height: previewRail.trackHeight,
              }}
            />
          </div>
        )}
        {!zoom && previewRail && (() => {
          const { slot: activeRailSlot, rect: activeRailRect } = previewRail.activeSlot;
          const laidOut = previewRail.scrollable
            ? scrollablePreviewLayout(activeRailSlot.id, activeRailRect)
            : { pos: activeRailRect, clipStyle: {} };
          const activeSlotStyle: CSSProperties = {
            position: 'absolute',
            ...laidOut.pos,
            ...previewTransformStyle(activeRailSlot.id, previewRail.scrollable, true),
            ...laidOut.clipStyle,
            zIndex: laidOut.clipStyle.zIndex ?? 2,
            boxSizing: 'border-box',
            borderRadius: profile.stage.paneRadius,
            background: 'color-mix(in srgb, var(--zterm-panel-surface, #1e2430) 92%, var(--zterm-settings-accent, #3b82f6) 8%)',
            boxShadow: 'inset 0 0 0 2px var(--zterm-settings-accent, #3b82f6)',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            overflow: 'hidden',
            color: 'var(--zterm-panel-text, #e2e8f0)',
            userSelect: 'none',
          };
          return (
            <div
              data-testid="pane-stage-active-rail-slot"
              data-active-rail-pane-id={activeRailSlot.id}
              data-pane-rail-id={activeRailSlot.id}
              style={activeSlotStyle}
            >
              <span
                style={{
                  fontSize: 9,
                  fontWeight: 700,
                  lineHeight: 1.2,
                  padding: '1px 5px',
                  borderRadius: 4,
                  background: 'var(--zterm-settings-accent, #3b82f6)',
                  color: 'var(--zterm-settings-accent-text, #fff)',
                }}
              >
                当前
              </span>
              <span
                data-testid="pane-stage-active-rail-label"
                style={{
                  position: 'absolute',
                  left: 3,
                  right: 3,
                  bottom: 3,
                  padding: '1px 4px',
                  borderRadius: 4,
                  fontSize: 10,
                  fontWeight: 600,
                  lineHeight: 1.2,
                  whiteSpace: 'nowrap',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  textAlign: 'left',
                  pointerEvents: 'none',
                  background: 'color-mix(in srgb, var(--zterm-panel-bg, #0f172a) 82%, transparent)',
                  color: 'var(--zterm-panel-text, #e2e8f0)',
                  border: '1px solid color-mix(in srgb, var(--zterm-panel-border, rgba(148,163,184,0.35)) 70%, transparent)',
                }}
              >
                {activeRailSlot.title}
              </span>
            </div>
          );
        })()}
        {slots.filter(slot => panes.has(slot.id) || scrollablePreviewById.has(slot.id)).map(slot => {
          const scrollableRect = scrollablePreviewById.get(slot.id);
          const isZoomedTarget = zoom === slot.id;
          let frameStyle: CSSProperties;
          if (isZoomedTarget) {
            frameStyle = { position: 'absolute', ...zoomRect };
          } else if (scrollableRect) {
            const { pos, clipStyle } = scrollablePreviewLayout(slot.id, scrollableRect);
            frameStyle = {
              position: 'absolute',
              ...pos,
              ...previewTransformStyle(slot.id, true),
              ...clipStyle,
            };
          } else {
            frameStyle = {
              position: 'absolute',
              ...panes.get(slot.id)!,
              ...previewTransformStyle(slot.id, false),
            };
          }
          return (
            <Fragment key={slot.mountKey ?? slot.id}>
              {renderFrame(slot, frameStyle, Boolean(zoom && zoom !== slot.id))}
            </Fragment>
          );
        })}
        {!zoom && previewRail && !previewRail.scrollable && overscrollState?.edge && quadLayout &&
          renderOverscrollIndicator(overscrollState.edge, overscrollState.armed, previewRail.railRect, quadLayout)}
        {!zoom && previewRail && previewRail.scrollable && overscrollState?.edge && quadLayout &&
          <div
            style={{
              position: 'absolute',
              left: previewRail.railRect.left,
              top: previewRail.railRect.top,
              width: previewRail.railRect.width,
              height: previewRail.railRect.height,
              pointerEvents: 'none',
              zIndex: 25,
            }}
          >
            {renderOverscrollIndicator(
              overscrollState.edge,
              overscrollState.armed,
              { left: 0, top: 0, width: previewRail.railRect.width, height: previewRail.railRect.height },
              quadLayout,
            )}
          </div>}
        {!zoom && splits.map(split => <TreeDivider key={split.id} split={split} onChange={onSplitResize} onPreview={setPreview} />)}
      </div>
    </main>
  );
}
