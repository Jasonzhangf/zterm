import { SCROLLABLE_TILE_CLIP_RULES } from './pane-stage-tree.tables.generated';
// @policy-pep
import { Fragment, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { decideWorkspaceExact } from '../workspace/workspace-policy-wasm';
import type { SplitTreeDirection, SplitTreeNode } from '../workspace/split-tree-workspace';
import { PANE_TREE_LAYOUT, type PaneProfile } from './pane-profile';
import { DETACHED_OFFSCREEN_FRAME_STYLE, type PaneSlotDefinition } from './pane-stage';
import {
  PREVIEW_RAIL_LONG_PRESS_MOVE_SLOP_PX,
  PREVIEW_RAIL_LONG_PRESS_MS,
  resolvePreviewRailReorderTarget,
} from './preview-rail-gesture';
import { projectProportionalPreviewRail } from './preview-rail-layout';

export type ScrollableTileClipMode = 'reorder' | 'offscreen' | 'partial' | 'visible';

const RAIL_OWN_EDGE_BY_QUAD: Readonly<Record<'bottom' | 'top' | 'left' | 'right', 'top' | 'bottom' | 'right' | 'left'>> = Object.freeze({
  bottom: 'top',
  top: 'bottom',
  left: 'right',
  right: 'left',
});
const PREVIEW_RAIL_DRAG_CUSHION_PX = 24;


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
    if ((node.type === 'leaf')) size = { width: PANE_TREE_LAYOUT.minWidth, height: PANE_TREE_LAYOUT.minHeight }; else {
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
function projectTree(node: SplitTreeNode, rect: Rect, divider: number, sizes: Map<string, Size>, preview: Preview, panes: Map<string, Rect>, splits: SplitRect[]): void {
if ((node.type === 'leaf')) {
  panes.set(node.pane.id, rect);
  return;
}
{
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
}

// @table:decisions id=zterm_shared.tree_seam_policy_rules object=InputQueue module=zterm_shared
const TREE_SEAM_POLICY_RULES: ReadonlyArray<{
  readonly desktop: boolean;
  readonly seamPx: number;
  readonly hitPx: number;
  readonly closedBorder: boolean;
}> = [
  { desktop: true, seamPx: 1, hitPx: 9, closedBorder: true },
  { desktop: false, seamPx: PANE_TREE_LAYOUT.dividerPx, hitPx: PANE_TREE_LAYOUT.dividerPx, closedBorder: false },
];

const resolveTreeSeamPolicy = (desktop: boolean) =>
  decideWorkspaceExact(TREE_SEAM_POLICY_RULES, { desktop });

const CLOSED_SEAM_COLOR = 'var(--zterm-divider, rgba(148, 163, 184, 0.34))';

function TreeDivider({ split, isDesktop, hitPx, onChange, onPreview }: {
  split: SplitRect;
  isDesktop: boolean;
  hitPx: number;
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
if ((!current)) return;
drag.current = null;
if ((current.element.hasPointerCapture(current.pointerId))) { current.element.releasePointerCapture(current.pointerId); }
setDragging(false);
onPreview(null);
if ((cancel && current.lastRatio !== current.ratio)) { onChange?.(split.id, current.ratio); }
};
  useEffect(() => () => {
const current = drag.current;
if ((!current)) return;
drag.current = null;
if ((current.element.hasPointerCapture(current.pointerId))) { current.element.releasePointerCapture(current.pointerId); }
latest.current.onPreview(null);
if ((current.lastRatio !== current.ratio)) { latest.current.onChange?.(latest.current.split.id, current.ratio); }
}, []);
  const move = (event: ReactPointerEvent<HTMLDivElement>) => {
event.stopPropagation();
const current = drag.current;
if ((!current || current.pointerId !== event.pointerId)) return;
{
  event.preventDefault();
  const shown = clamp(current.shownRatio + (event[axis.pointer] - current.coordinate) / split.available, split.min, split.max);
  const ratio = shown === current.shownRatio ? current.ratio : shown;
    if ((ratio === current.lastRatio)) return;
  current.lastRatio = ratio;
  onPreview({ id: split.id, ratio });
  onChange?.(split.id, ratio);
}
};
  const hitOffset = Math.floor((hitPx - split.rect[split.direction === 'row' ? 'width' : 'height']) / 2);
  const hitStyle: CSSProperties = isDesktop
    ? split.direction === 'row'
      ? {
          position: 'absolute',
          left: split.rect.left - hitOffset,
          top: split.rect.top,
          width: hitPx,
          height: split.rect.height,
          cursor: onChange ? axis.cursor : 'default',
          touchAction: 'none',
          userSelect: 'none',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          zIndex: 5,
        }
      : {
          position: 'absolute',
          left: split.rect.left,
          top: split.rect.top - hitOffset,
          width: split.rect.width,
          height: hitPx,
          cursor: onChange ? axis.cursor : 'default',
          touchAction: 'none',
          userSelect: 'none',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          zIndex: 5,
        }
    : { position: 'absolute', ...split.rect, cursor: onChange ? axis.cursor : 'default', touchAction: 'none', userSelect: 'none', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1 };
  const lineStyle: CSSProperties = isDesktop
    ? {
        position: 'absolute',
        width: split.direction === 'row' ? 1 : 'calc(100% + 2px)',
        height: split.direction === 'row' ? 'calc(100% + 2px)' : 1,
        background: CLOSED_SEAM_COLOR,
        pointerEvents: 'none',
      }
    : { width: split.direction === 'row' ? 2 : '100%', height: split.direction === 'row' ? '100%' : 2, background: 'var(--zterm-divider, rgba(148, 163, 184, 0.5))', pointerEvents: 'none' };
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
      data-seam-closed={isDesktop ? 'true' : undefined}
      style={hitStyle}
      onPointerDown={event => {
event.stopPropagation();
if ((!onChange || event.button !== 0 || drag.current)) return;
event.preventDefault();
event.currentTarget.setPointerCapture(event.pointerId);
event.currentTarget.focus({ preventScroll: true });
drag.current = { pointerId: event.pointerId, coordinate: event[axis.pointer], ratio: split.ratio, shownRatio: split.shownRatio, lastRatio: split.ratio, element: event.currentTarget };
setDragging(true);
}}
      onPointerMove={move}
      onPointerUp={event => { event.stopPropagation(); if ((drag.current?.pointerId === event.pointerId)) { move(event); finish(false); } }}
      onPointerCancel={event => { event.stopPropagation(); if ((drag.current?.pointerId === event.pointerId)) { finish(true); } }}
      onLostPointerCapture={event => { event.stopPropagation(); if ((drag.current?.pointerId === event.pointerId)) { finish(true); } }}
      onKeyDown={event => (event.key === 'Escape' && drag.current) ? (() => { event.preventDefault(); event.stopPropagation(); finish(true); return; })() : (!onChange || drag.current) ? undefined : (() => {
const delta = { [axis.decrease]: -PANE_TREE_LAYOUT.keyboardStep, [axis.increase]: PANE_TREE_LAYOUT.keyboardStep }[event.key];
if ((delta === undefined)) return;
{
  event.preventDefault();
  event.stopPropagation();
  const ratio = clamp(split.shownRatio + delta, split.min, split.max);
  if ((ratio !== split.shownRatio)) { onChange(split.id, ratio); }
}
})()}
      onDoubleClick={event => { event.preventDefault(); event.stopPropagation(); if ((!drag.current)) { onChange?.(split.id, .5); } }}
    >
      <span aria-hidden="true" style={lineStyle} />
      {dragging ? <output style={{ position: 'absolute', pointerEvents: 'none', padding: 4, borderRadius: 4, color: 'var(--shell-panelText, var(--zterm-text, #fff))', background: 'var(--shell-panelSurface, var(--zterm-surface, #18202c))' }}>{Math.round(split.shownRatio * 100)}%</output> : null}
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
  activeSlots: Array<{ slot: PaneSlotDefinition<TTabId>; index: number; rect: Rect; slotNumber: number; isFocused: boolean }>;
  mainPaneIdSet: ReadonlySet<string>;
  items: Array<{ slot: PaneSlotDefinition<TTabId>; isActiveSlot: boolean; rect: Rect }>;
  addButtonRect: Rect | null;
}

function projectQuad<TTabId extends string>(
  mode: 'left' | 'right' | 'bottom' | 'top',
  slots: PaneSlotDefinition<TTabId>[],
  size: Size,
  panes: Map<string, Rect>,
  showAddButton: boolean,
  mainPaneIds?: readonly string[],
  railBottomReservePx = 0,
): QuadPreviewRailLayout<TTabId> {
  const rawMainIndex = slots.findIndex((slot) => slot.isActive);
  const mainIndex = rawMainIndex >= 0 ? rawMainIndex : 0;
  const projected = projectProportionalPreviewRail({
    mode,
    slots: slots.map((slot, index) => ({ id: slot.id, isActive: index === mainIndex, sourceAspect: slot.sourceAspect })),
    stageWidth: size.width,
    stageHeight: size.height,
    showAddButton,
    mainPaneIds,
    railBottomReservePx,
  });
  const main = slots[mainIndex]!;
  const orderedMainIds = projected.mainSlotRects.map((entry) => entry.id);
  const mainPaneIdSet = new Set(orderedMainIds);
  projected.mainSlotRects.forEach((entry) => panes.set(entry.id, entry.rect));
  const railSlots = [...slots];
  const previewSlots = slots.filter((slot) => !mainPaneIdSet.has(slot.id));
  const items = projected.items.map((item, idx) => ({
    slot: slots[idx]!,
    isActiveSlot: mainPaneIdSet.has(slots[idx]!.id),
    rect: item.rect,
  }));
  const activeItem = items[mainIndex]!;
  const activeSlots = items
    .map((item, index) => ({
      slot: item.slot,
      index,
      rect: item.rect,
      slotNumber: orderedMainIds.indexOf(item.slot.id) + 1,
      isFocused: index === mainIndex,
    }))
    .filter((entry) => entry.slotNumber > 0);
  return {
    railRect: projected.railRect,
    trackWidth: projected.trackWidth,
    trackHeight: projected.trackHeight,
    stepPx: projected.averageStepPx,
    scrollable: projected.scrollable,
    railSlots,
    previewSlots,
    activeSlot: { slot: main, index: mainIndex, rect: activeItem.rect },
    activeSlots,
    mainPaneIdSet,
    items,
    addButtonRect: projected.addButtonRect,
  };
}

export function PaneTreeStage<TTabId extends string>({
  tree,
  quadLayout: rawQuadLayout,
  quadMainPaneIds,
  previewRailBottomReservePx = 0,
  profile,
  slots,
  zoomedPaneId,
  onSplitResize,
  onActivatePane,
  onSelectPreviewRailPane,
  onPreviewRailAdd,
  onPreviewRailReorder,
  onQuadLayoutEdgeDrop,
  onVisiblePreviewPanesChange,
  renderFrame,
}: {
  tree?: SplitTreeNode;
  quadLayout?: 'left' | 'right' | 'bottom' | 'top';
  quadMainPaneIds?: readonly string[];
  previewRailBottomReservePx?: number;
  profile: PaneProfile;
  slots: PaneSlotDefinition<TTabId>[];
  zoomedPaneId?: string | null;
  onSplitResize?: (id: string, ratio: number) => void;
  onActivatePane?: (paneId: string) => void;
  onSelectPreviewRailPane?: (paneId: string) => void;
  onPreviewRailAdd?: (edge: 'start' | 'end') => void;
  onPreviewRailReorder?: (fromPaneId: string, toPaneId: string) => void;
  onQuadLayoutEdgeDrop?: (edge: 'top' | 'bottom' | 'left' | 'right') => void;
  onVisiblePreviewPanesChange?: (visiblePaneIds: ReadonlySet<string>) => void;
  renderFrame: (slot: PaneSlotDefinition<TTabId>, style: CSSProperties, hidden: boolean) => ReactNode;
}) {
  const container = useRef<HTMLElement>(null);
  const railRef = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState<Size>({ width: 0, height: 0 });
  const [preview, setPreview] = useState<Preview>(null);
  const [railScrollOffset, setRailScrollOffset] = useState(0);
  const [reorderState, setReorderState] = useState<{
    fromId: string;
    fromIndex: number;
    targetIndex: number;
    deltaPrimaryPx: number;
    deltaX: number;
    deltaY: number;
    dropMain: boolean;
    dockEdge: 'top' | 'bottom' | 'left' | 'right' | null;
  } | null>(null);
  const gestureRef = useRef<{
    pointerId: number;
    pointerType: string;
    fromId: string;
    fromIndex: number;
    startX: number;
    startY: number;
    startScroll: number;
    scrolled: boolean;
    reordering: boolean;
    timer: number | null;
    targetIndex: number;
    dropMain: boolean;
    dockEdge: 'top' | 'bottom' | 'left' | 'right' | null;
  } | null>(null);
  const suppressClickUntilRef = useRef(0);
  const touchScrollRef = useRef<{
    touchId: number;
    startX: number;
    startY: number;
    startScroll: number;
    active: boolean;
  } | null>(null);
  const lastVisibleSignatureRef = useRef('');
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
  const visibleSlots = slots.filter((slot) => !slot.detachedToFloating);
  const quadLayout = rawQuadLayout && visibleSlots.length >= 2 && visibleSlots.length <= 16 ? rawQuadLayout : undefined;
  const isHorizontalRail = quadLayout === 'bottom' || quadLayout === 'top';
  const isDesktop = profile.platform === 'desktop';
  const seam = resolveTreeSeamPolicy(isDesktop);
  const divider = seam.seamPx;
  const minima = new Map<string, Size>();
  const min = tree && !quadLayout ? measureTree(tree, divider, minima) : size;
  const canvas = { width: Math.max(size.width, min.width), height: Math.max(size.height, min.height) };
  const panes = new Map<string, Rect>();
  const splits: SplitRect[] = [];
  const previewRail = quadLayout && visibleSlots.length > 0 ? projectQuad(quadLayout, visibleSlots, canvas, panes, Boolean(onPreviewRailAdd), quadMainPaneIds, previewRailBottomReservePx) : null;
  if ((!quadLayout && tree && visibleSlots.length === slots.length)) { projectTree(tree, { left: 0, top: 0, ...canvas }, divider, minima, preview, panes, splits); }
  if ((!quadLayout && visibleSlots.length === 1)) { panes.set(visibleSlots[0]!.id, { left: 0, top: 0, ...canvas }); }
    if ((!quadLayout && tree && visibleSlots.length >= 2 && visibleSlots.length < slots.length)) {
  const share = canvas.width / visibleSlots.length;
  visibleSlots.forEach((slot, idx) => {
    panes.set(slot.id, { left: idx * share, top: 0, width: share, height: canvas.height });
  });
  }
  const slotIds = new Set(slots.map(slot => slot.id));
  for (const id of panes.keys()) if ((!slotIds.has(id))) { throw new Error(`PaneStage: missing slot for pane ${id}`); }
  const zoom = zoomedPaneId && panes.has(zoomedPaneId) ? zoomedPaneId : null;
  const zoomRect = { left: 0, top: 0, width: Math.max(size.width, PANE_TREE_LAYOUT.minWidth), height: Math.max(size.height, PANE_TREE_LAYOUT.minHeight) };
  const activeId = visibleSlots.find(slot => slot.isActive)?.id ?? visibleSlots[0]?.id;
  const activeRect = activeId ? panes.get(activeId) : undefined;
  useLayoutEffect(() => {
const element = container.current!;
if ((zoom)) {
  element.scrollLeft = 0;
  element.scrollTop = 0;
  return;
}
if ((!activeRect || !size.width || !size.height)) return;
element.scrollLeft = revealOffset(element.scrollLeft, activeRect.left, activeRect.width, size.width, canvas.width);
element.scrollTop = revealOffset(element.scrollTop, activeRect.top, activeRect.height, size.height, canvas.height);
}, [activeId, zoom, size.width, size.height, canvas.width, canvas.height,
    activeRect?.left, activeRect?.top, activeRect?.width, activeRect?.height]);

  useEffect(() => (!onVisiblePreviewPanesChange) ? undefined : (() => {
const visible = new Set<string>();
if ((zoom)) visible.add(zoom); else if ((!quadLayout || !previewRail)) for (const slot of visibleSlots) visible.add(slot.id); else {
  if ((activeId)) { visible.add(activeId); }
  previewRail.mainPaneIdSet.forEach((mainId) => visible.add(mainId));
    if ((!previewRail.scrollable)) for (const slot of previewRail.railSlots) visible.add(slot.id); else {
  const railViewportSize = isHorizontalRail ? previewRail.railRect.width : previewRail.railRect.height;
  const startOffset = Math.max(0, railScrollOffset);
  const endOffset = startOffset + Math.max(1, railViewportSize);
  for (const item of previewRail.items) {
    const itemStart = isHorizontalRail ? item.rect.left : item.rect.top;
    const itemLen = isHorizontalRail ? item.rect.width : item.rect.height;
        if ((itemStart + itemLen > startOffset && itemStart < endOffset)) visible.add(item.slot.id);
  }
  }
  }
const sig = [...visible].sort().join('\0');
if ((sig !== lastVisibleSignatureRef.current)) {
  lastVisibleSignatureRef.current = sig;
  onVisiblePreviewPanesChange(visible);
}
})(), [activeId, onVisiblePreviewPanesChange, previewRail, quadLayout, railScrollOffset, slots, zoom]);

  const latestCallbacksRef = useRef({
    previewRail,
    quadLayout,
    onPreviewRailReorder,
    onQuadLayoutEdgeDrop,
    onActivatePane,
    onSelectPreviewRailPane,
    panes,
  });
  latestCallbacksRef.current = {
    previewRail,
    quadLayout,
    onPreviewRailReorder,
    onQuadLayoutEdgeDrop,
    onActivatePane,
    onSelectPreviewRailPane,
    panes,
  };

  useEffect(() => {
    const isInsidePreviewRailBand = (clientX: number, clientY: number): boolean => {
      const stageEl = container.current;
      const { previewRail: railInfo } = latestCallbacksRef.current;
      if (!stageEl || !railInfo) return false;
      const rect = stageEl.getBoundingClientRect();
      const lx = clientX - rect.left;
      const ly = clientY - rect.top;
      const r = railInfo.railRect;
      return (
        lx >= r.left - PREVIEW_RAIL_DRAG_CUSHION_PX
        && lx <= r.left + r.width + PREVIEW_RAIL_DRAG_CUSHION_PX
        && ly >= r.top - PREVIEW_RAIL_DRAG_CUSHION_PX
        && ly <= r.top + r.height + PREVIEW_RAIL_DRAG_CUSHION_PX
      );
    };

    const resolveDockEdge = (
      clientX: number,
      clientY: number,
    ): 'top' | 'bottom' | 'left' | 'right' | null => {
      const stageEl = container.current;
      const { quadLayout: qMode } = latestCallbacksRef.current;
      if (!stageEl || !qMode || isInsidePreviewRailBand(clientX, clientY)) return null;
      const rect = stageEl.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return null;
      const relX = (clientX - rect.left) / rect.width;
      const relY = (clientY - rect.top) / rect.height;
      const edgeFrac = 0.18;
      let edge: 'top' | 'bottom' | 'left' | 'right' | null = null;
      if (relY >= 0 && relY <= edgeFrac) edge = 'top';
      else if (relY >= 1 - edgeFrac && relY <= 1) edge = 'bottom';
      else if (relX >= 0 && relX <= edgeFrac) edge = 'left';
      else if (relX >= 1 - edgeFrac && relX <= 1) edge = 'right';
      return edge && edge === RAIL_OWN_EDGE_BY_QUAD[qMode] ? null : edge;
    };

    const isInsideMainPane = (clientX: number, clientY: number): boolean => {
      const stageEl = container.current;
      const { previewRail: railInfo, panes: currentPanes } = latestCallbacksRef.current;
      if (!stageEl || !railInfo) return false;
      const rect = stageEl.getBoundingClientRect();
      const lx = clientX - rect.left;
      const ly = clientY - rect.top;
      for (const mainId of railInfo.mainPaneIdSet) {
        const mainRect = currentPanes.get(mainId);
        if (
          mainRect
          && lx >= mainRect.left
          && lx <= mainRect.left + mainRect.width
          && ly >= mainRect.top
          && ly <= mainRect.top + mainRect.height
        ) {
          return true;
        }
      }
      return false;
    };

    const handleMove = (event: PointerEvent) => {
const g = gestureRef.current;
const {
  previewRail: railInfo,
  quadLayout: qMode,
  onPreviewRailReorder: reorderCb,
  onQuadLayoutEdgeDrop: edgeCb,
  onActivatePane: activateCb,
} = latestCallbacksRef.current;
if ((!g || g.pointerId !== event.pointerId || !qMode || !railInfo)) return;
{
  const isHoriz = qMode === 'bottom' || qMode === 'top';
  const deltaX = event.clientX - g.startX;
  const deltaY = event.clientY - g.startY;
  const deltaPrimary = isHoriz ? deltaX : deltaY;
  const deltaCross = isHoriz ? deltaY : deltaX;
  if (!g.reordering) {
    const canDragNow = g.pointerType === 'mouse'
      && g.fromIndex >= 0
      && !g.scrolled
      && railInfo.railSlots.length >= 2
      && Boolean(reorderCb || edgeCb || activateCb);
    if (canDragNow && Math.hypot(deltaX, deltaY) > PREVIEW_RAIL_LONG_PRESS_MOVE_SLOP_PX) {
      if (g.timer !== null) {
        window.clearTimeout(g.timer);
        g.timer = null;
      }
      g.reordering = true;
    } else {
      if (Math.hypot(deltaX, deltaY) > PREVIEW_RAIL_LONG_PRESS_MOVE_SLOP_PX && g.timer !== null) {
        window.clearTimeout(g.timer);
        g.timer = null;
      }
      const railEl = railRef.current;
      if (railInfo.scrollable && Math.abs(deltaPrimary) > PREVIEW_RAIL_LONG_PRESS_MOVE_SLOP_PX && Math.abs(deltaPrimary) >= Math.abs(deltaCross)) {
        const maxScroll = Math.max(
          0,
          isHoriz ? railInfo.trackWidth - railInfo.railRect.width : railInfo.trackHeight - railInfo.railRect.height,
        );
        const rawTarget = g.startScroll - deltaPrimary;
        const nextScroll = clamp(rawTarget, 0, maxScroll);
        if (railEl) {
          if (isHoriz) railEl.scrollLeft = nextScroll;
          else railEl.scrollTop = nextScroll;
        }
        g.scrolled = true;
        setRailScrollOffset(nextScroll);
      }
      return;
    }
  }
  const canReorder = Boolean(reorderCb);
  const startCenter = (g.fromIndex + 0.5) * railInfo.stepPx;
  const targetIndex = canReorder
    ? resolvePreviewRailReorderTarget({
        itemCount: railInfo.railSlots.length,
        stepPx: railInfo.stepPx,
        pointerTrackOffsetPx: startCenter + deltaPrimary,
        fromIndex: g.fromIndex,
      })
    : g.fromIndex;
  const inRailBand = isInsidePreviewRailBand(event.clientX, event.clientY);
  const dockEdge = (!inRailBand && edgeCb) ? resolveDockEdge(event.clientX, event.clientY) : null;
  const dropMain = !inRailBand && !dockEdge && Boolean(latestCallbacksRef.current.onSelectPreviewRailPane ?? activateCb)
    && !railInfo.mainPaneIdSet.has(g.fromId)
    && isInsideMainPane(event.clientX, event.clientY);
  g.targetIndex = targetIndex;
  g.dockEdge = dockEdge;
  g.dropMain = dropMain;
  setReorderState({
    fromId: g.fromId,
    fromIndex: g.fromIndex,
    targetIndex,
    deltaPrimaryPx: deltaPrimary,
    deltaX,
    deltaY,
    dropMain,
    dockEdge,
  });
}
};

    const finishGesture = (event: PointerEvent, commit: boolean) => {
const g = gestureRef.current;
if ((!g || g.pointerId !== event.pointerId)) return;
{
  gestureRef.current = null;
    if ((g.timer !== null)) window.clearTimeout(g.timer);
  const {
    previewRail: railInfo,
    onPreviewRailReorder: reorderCb,
    onQuadLayoutEdgeDrop: edgeCb,
    onActivatePane: activateCb,
    onSelectPreviewRailPane: selectRailCb,
  } = latestCallbacksRef.current;
    if ((g.reordering)) {
  suppressClickUntilRef.current = Date.now() + 260;
    if (commit && railInfo) {
      if (g.dockEdge && edgeCb) {
        edgeCb(g.dockEdge);
      } else if (g.dropMain && (selectRailCb || activateCb)) {
        (selectRailCb ?? activateCb)!(g.fromId);
      } else if (g.targetIndex !== g.fromIndex) {
        const targetSlot = railInfo.railSlots[g.targetIndex];
        if (targetSlot) reorderCb?.(g.fromId, targetSlot.id);
      }
    }
  } else if ((g.scrolled)) suppressClickUntilRef.current = Date.now() + 260;
  setReorderState(null);
}
};

    const handleTouchStart = (event: TouchEvent) => {
      const { previewRail: railInfo, quadLayout: qMode } = latestCallbacksRef.current;
      if (!qMode || !railInfo || !railInfo.scrollable || event.touches.length !== 1) return;
      const targetEl = event.target instanceof Element ? event.target : null;
      if (!targetEl || targetEl.closest('.workspace-pane-actions, [data-no-drag="true"], [data-testid="pane-stage-preview-rail-add"]')) return;
      const frameEl = targetEl.closest<HTMLElement>('[data-pane-rail-id], [data-pane-id]');
      const paneId = frameEl?.dataset.paneRailId ?? frameEl?.dataset.paneId;
      const inRailSurface = Boolean(targetEl.closest('[data-testid="pane-stage-preview-rail"]'));
      const isRailTile = Boolean(paneId && (frameEl?.dataset.paneRailId || !railInfo.mainPaneIdSet.has(paneId)) && railInfo.railSlots.some(slot => slot.id === paneId));
      if (!inRailSurface && !isRailTile) return;
      const touch = event.touches[0];
      if (!touch) return;
      const isHoriz = qMode === 'bottom' || qMode === 'top';
      const startScroll = railRef.current
        ? (isHoriz ? railRef.current.scrollLeft : railRef.current.scrollTop)
        : 0;
      touchScrollRef.current = {
        touchId: touch.identifier,
        startX: touch.clientX,
        startY: touch.clientY,
        startScroll,
        active: false,
      };
    };

    const handleTouchMove = (event: TouchEvent) => {
const g = gestureRef.current;
const { previewRail: railInfo, quadLayout: qMode } = latestCallbacksRef.current;
if ((!qMode || !railInfo)) return;
if ((g?.reordering)) {
  if (event.cancelable) event.preventDefault();
  return;
}
const ts = touchScrollRef.current;
if (ts && railInfo.scrollable && event.touches.length === 1) {
  const touch = Array.from(event.touches).find(item => item.identifier === ts.touchId) ?? event.touches[0];
  if (touch) {
    const isHoriz = qMode === 'bottom' || qMode === 'top';
    const deltaPrimary = isHoriz ? touch.clientX - ts.startX : touch.clientY - ts.startY;
    const deltaCross = isHoriz ? touch.clientY - ts.startY : touch.clientX - ts.startX;
    if (Math.abs(deltaPrimary) > PREVIEW_RAIL_LONG_PRESS_MOVE_SLOP_PX && Math.abs(deltaPrimary) >= Math.abs(deltaCross)) {
      ts.active = true;
      if (g?.timer !== null && g?.timer !== undefined) {
        window.clearTimeout(g.timer);
        g.timer = null;
      }
      if (g) g.scrolled = true;
      const maxScroll = Math.max(
        0,
        isHoriz ? railInfo.trackWidth - railInfo.railRect.width : railInfo.trackHeight - railInfo.railRect.height,
      );
      const nextScroll = clamp(ts.startScroll - deltaPrimary, 0, maxScroll);
      const railEl = railRef.current;
      if (railEl) {
        if (isHoriz) railEl.scrollLeft = nextScroll;
        else railEl.scrollTop = nextScroll;
      }
      setRailScrollOffset(nextScroll);
      if (event.cancelable) event.preventDefault();
      return;
    }
    if (Math.abs(deltaPrimary) >= Math.abs(deltaCross) && event.cancelable) {
      event.preventDefault();
      return;
    }
  }
}
if ((!g || !event.cancelable)) return;
if ((g.scrolled)) {
  event.preventDefault();
  return;
}
if ((!railInfo.scrollable || event.touches.length !== 1)) return;
{
  const touch = event.touches[0];
    if ((!touch)) return;
  {
    const isHoriz = qMode === 'bottom' || qMode === 'top';
    const deltaPrimary = isHoriz ? touch.clientX - g.startX : touch.clientY - g.startY;
    const deltaCross = isHoriz ? touch.clientY - g.startY : touch.clientX - g.startX;
        if ((Math.abs(deltaPrimary) >= Math.abs(deltaCross))) event.preventDefault();
  }
}
};

    const handleTouchEnd = () => {
      const ts = touchScrollRef.current;
      if (ts?.active) suppressClickUntilRef.current = Date.now() + 260;
      touchScrollRef.current = null;
    };

    const onUp = (event: PointerEvent) => finishGesture(event, true);
    const onCancel = (event: PointerEvent) => finishGesture(event, false);
    const stageEl = container.current;
    stageEl?.addEventListener('touchstart', handleTouchStart, { passive: true });
    stageEl?.addEventListener('touchmove', handleTouchMove, { passive: false });
    stageEl?.addEventListener('touchend', handleTouchEnd, { passive: true });
    stageEl?.addEventListener('touchcancel', handleTouchEnd, { passive: true });
    window.addEventListener('pointermove', handleMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    return () => {
            if ((gestureRef.current?.timer !== null && gestureRef.current?.timer !== undefined)) window.clearTimeout(gestureRef.current.timer);
      gestureRef.current = null;
      touchScrollRef.current = null;
      stageEl?.removeEventListener('touchstart', handleTouchStart);
      stageEl?.removeEventListener('touchmove', handleTouchMove);
      stageEl?.removeEventListener('touchend', handleTouchEnd);
      stageEl?.removeEventListener('touchcancel', handleTouchEnd);
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
    };
  }, []);

  const handleStagePointerDownCapture = (event: ReactPointerEvent<HTMLDivElement>) => (!quadLayout || !previewRail || zoom || gestureRef.current) ? undefined : (!previewRail.scrollable && !onPreviewRailReorder && !onQuadLayoutEdgeDrop && !onActivatePane) ? undefined : (event.pointerType === 'mouse' && event.button !== 0) ? undefined : (() => {
const targetEl = event.target instanceof Element ? event.target : null;
if ((!targetEl || targetEl.closest('.workspace-pane-actions, [data-no-drag="true"], [data-testid="pane-stage-preview-rail-add"]'))) return;
{
  const frameEl = targetEl.closest<HTMLElement>('[data-pane-rail-id], [data-pane-id]');
  const paneId = frameEl?.dataset.paneRailId ?? frameEl?.dataset.paneId;
  const inRailSurface = Boolean(targetEl.closest('[data-testid="pane-stage-preview-rail"]'));
    if ((!paneId && !(inRailSurface && previewRail.scrollable))) return;
  {
    const fromIndex = paneId ? previewRail.railSlots.findIndex(slot => slot.id === paneId) : -1;
        if ((paneId && fromIndex < 0)) return;
    if ((paneId && !frameEl?.dataset.paneRailId && panes.has(paneId))) return;
    {
      const canDrag = Boolean(paneId && (onPreviewRailReorder || onQuadLayoutEdgeDrop || onActivatePane) && previewRail.railSlots.length >= 2);
      const timer = canDrag
            ? window.setTimeout(() => {
      const g = gestureRef.current;
            if ((!g || g.pointerId !== event.pointerId)) return;
      g.reordering = true;
      setReorderState({
                  fromId: g.fromId,
                  fromIndex: g.fromIndex,
                  targetIndex: g.fromIndex,
                  deltaPrimaryPx: 0,
                  deltaX: 0,
                  deltaY: 0,
                  dropMain: false,
                  dockEdge: null,
                });
      }, PREVIEW_RAIL_LONG_PRESS_MS)
            : null;
      const startScroll = railRef.current
            ? (isHorizontalRail ? railRef.current.scrollLeft : railRef.current.scrollTop)
            : 0;
      gestureRef.current = {
            pointerId: event.pointerId,
            pointerType: event.pointerType || 'touch',
            fromId: paneId ?? '__rail__',
            fromIndex,
            startX: event.clientX,
            startY: event.clientY,
            startScroll,
            scrolled: false,
            reordering: false,
            timer,
            targetIndex: fromIndex,
            dropMain: false,
            dockEdge: null,
          };
    }
  }
}
})();

  const previewTransformStyle = (slotId: string, inScrollableRail: boolean, inRail = false): CSSProperties => {
const isRailTile = inRail || Boolean(previewRail?.previewSlots.some(slot => slot.id === slotId));
const touchAction: CSSProperties['touchAction'] | undefined = !isRailTile
      ? undefined
      : reorderState || inScrollableRail
        ? 'none'
        : (isHorizontalRail ? 'pan-y' : 'pan-x');
if ((reorderState?.fromId === slotId)) {
  const translate = reorderState.dropMain || reorderState.dockEdge
    ? `translate(${reorderState.deltaX}px, ${reorderState.deltaY}px)`
    : isHorizontalRail
      ? `translateX(${reorderState.deltaPrimaryPx}px)`
      : `translateY(${reorderState.deltaPrimaryPx}px)`;
  return {
    transform: `${translate} scale(1.04)`,
    zIndex: 30,
    outline: '2px solid var(--design-focus, #7fa8cc)',
    opacity: 0.92,
    touchAction,
  };
}
if ((reorderState && previewRail && !reorderState.dropMain && !reorderState.dockEdge && reorderState.targetIndex !== reorderState.fromIndex
      && previewRail.railSlots[reorderState.targetIndex]?.id === slotId)) return ({
        outline: '2px solid var(--design-focus, #7fa8cc)',
        opacity: 0.85,
        touchAction,
      });
return touchAction ? { touchAction } : {};
};

  const previewById = new Map<string, Rect>();
    if ((previewRail)) for (const item of previewRail.items)   if ((!item.isActiveSlot)) previewById.set(item.slot.id, item.rect);
  const maxRailScroll = previewRail && previewRail.scrollable
    ? Math.max(
        0,
        isHorizontalRail
          ? previewRail.trackWidth - previewRail.railRect.width
          : previewRail.trackHeight - previewRail.railRect.height,
      )
    : 0;
  const clampedRailScroll = clamp(railScrollOffset, 0, maxRailScroll);
  const scrollablePreviewLayout = (slotId: string, rect: Rect): { pos: Rect; clipStyle: CSSProperties } => {
const railRect = previewRail!.railRect;
const left = railRect.left + rect.left - (isHorizontalRail ? clampedRailScroll : 0);
const top = railRect.top + rect.top - (!isHorizontalRail ? clampedRailScroll : 0);
const pos: Rect = { left, top, width: rect.width, height: rect.height };
if ((!previewRail!.scrollable || railRect.width <= 0 || railRect.height <= 0)) return ({ pos, clipStyle: { zIndex: 3 } });
{
  const clipLeft = Math.max(0, railRect.left - left);
  const clipRight = Math.max(0, (left + rect.width) - (railRect.left + railRect.width));
  const clipTop = Math.max(0, railRect.top - top);
  const clipBottom = Math.max(0, (top + rect.height) - (railRect.top + railRect.height));
  const isReorderingThis = reorderState?.fromId === slotId;
  const fullyOutside = clipLeft + clipRight >= rect.width || clipTop + clipBottom >= rect.height;
  const partiallyClipped = clipLeft > 0 || clipRight > 0 || clipTop > 0 || clipBottom > 0;
  const { mode } = decideWorkspaceExact(SCROLLABLE_TILE_CLIP_RULES, {
        reordering: isReorderingThis,
        fullyOutside,
        partiallyClipped,
      });
    if ((mode === 'reorder')) return ({ pos, clipStyle: {} });
  if ((mode === 'offscreen')) return ({
          pos,
          clipStyle: {
            clipPath: 'inset(100%)',
            pointerEvents: 'none',
            visibility: 'hidden',
            zIndex: 3,
          },
        });
  if ((mode === 'partial')) return ({
          pos,
          clipStyle: {
            clipPath: `inset(${clipTop}px ${clipRight}px ${clipBottom}px ${clipLeft}px)`,
            zIndex: 3,
          },
        });
  return ({ pos, clipStyle: { zIndex: 3 } });
}
};

  const stageBorderStyle: CSSProperties | undefined =
    seam.closedBorder && !quadLayout
      ? { boxSizing: 'border-box', border: `1px solid ${CLOSED_SEAM_COLOR}` }
      : undefined;

  return (
    <main ref={container} data-testid="pane-stage-split" data-stage-mode={profile.mode} data-pane-tree="true" data-seam-closed={seam.closedBorder && !quadLayout ? 'true' : undefined} style={{ flex: 1, minWidth: 0, minHeight: 0, position: 'relative', overflow: 'auto', margin: profile.stage.outerMargin, ...stageBorderStyle }}>
      <div
        data-testid="pane-stage-canvas"
        onPointerDownCapture={handleStagePointerDownCapture}
        onClickCapture={(event) => {
          const targetEl = event.target instanceof Element ? event.target : null;
          if (targetEl?.closest('[data-testid="pane-stage-preview-rail-add"]')) {
            suppressClickUntilRef.current = 0;
            return;
          }
          if ((Date.now() < suppressClickUntilRef.current)) {
          event.preventDefault();
          event.stopPropagation();
          suppressClickUntilRef.current = 0;
          }
        }}
        onWheel={(event) => (zoom || !previewRail?.scrollable) ? undefined : (() => {
const targetEl = event.target instanceof Element ? event.target : null;
const frameEl = targetEl?.closest<HTMLElement>('[data-pane-rail-id], [data-pane-id]');
const railTargetId = frameEl?.dataset.paneRailId ?? frameEl?.dataset.paneId;
const inPreview = Boolean(
            (railTargetId && (previewById.has(railTargetId) || previewRail.activeSlot.slot.id === railTargetId))
            || targetEl?.closest('[data-testid="pane-stage-preview-rail"]'),
          );
if ((!inPreview)) return;
{
  const delta = isHorizontalRail
              ? (Math.abs(event.deltaX) >= Math.abs(event.deltaY) ? event.deltaX : event.deltaY)
              : event.deltaY;
    if ((!Number.isFinite(delta) || delta === 0)) return;
  {
    const railEl = railRef.current;
    const currentScroll = railEl
                ? (isHorizontalRail ? railEl.scrollLeft : railEl.scrollTop)
                : clampedRailScroll;
    const nextScroll = clamp(currentScroll + delta, 0, maxRailScroll);
        if ((nextScroll === currentScroll)) return;
    event.preventDefault();
        if ((railEl)) if (isHorizontalRail) { railEl.scrollLeft = nextScroll; } else { railEl.scrollTop = nextScroll; }
    setRailScrollOffset(nextScroll);
  }
}
})()}
        style={{ position: 'relative', ...(zoom ? { width: zoomRect.width, height: zoomRect.height } : canvas) }}
      >
        {!zoom && previewRail && previewRail.scrollable && (
          <div
            ref={railRef}
            data-testid="pane-stage-preview-rail"
            onScroll={(event) => {
              const el = event.currentTarget;
              setRailScrollOffset(isHorizontalRail ? el.scrollLeft : el.scrollTop);
            }}
            style={{
              position: 'absolute',
              left: previewRail.railRect.left,
              top: previewRail.railRect.top,
              width: previewRail.railRect.width,
              height: previewRail.railRect.height,
              overflowX: isHorizontalRail ? 'auto' : 'hidden',
              overflowY: !isHorizontalRail ? 'auto' : 'hidden',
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
        {!zoom && previewRail && previewRail.activeSlots.map((activeEntry) => {
          const { slot: activeRailSlot, rect: activeRailRect, slotNumber, isFocused } = activeEntry;
          const laidOut = scrollablePreviewLayout(activeRailSlot.id, activeRailRect);
          const activePreviewContent = activeRailSlot.renderRailPreview?.();
          const showSlotBadge = previewRail.activeSlots.length > 1;
          const activeBorderColor = isFocused
            ? 'var(--design-focus, #9ec0df)'
            : 'var(--design-outline-strong, #3b434c)';
          const activeSlotStyle: CSSProperties = {
            position: 'absolute',
            ...laidOut.pos,
            ...laidOut.clipStyle,
            zIndex: laidOut.clipStyle.zIndex ?? (isFocused ? 5 : 4),
            ...previewTransformStyle(activeRailSlot.id, previewRail.scrollable, true),
            display: 'flex',
            flexDirection: 'column',
            boxSizing: 'border-box',
            borderRadius: profile.stage.paneRadius,
            background: 'var(--shell-panelBg, var(--zterm-panel-bg, #0d0f11))',
            overflow: 'hidden',
            color: 'var(--shell-panelText, var(--zterm-panel-text, #eceef0))',
            userSelect: 'none',
            cursor: 'pointer',
          };
          return (
            <div
              key={`active-rail-${activeRailSlot.id}`}
              data-testid="pane-stage-active-rail-slot"
              data-active-rail-pane-id={activeRailSlot.id}
              data-pane-rail-id={activeRailSlot.id}
              data-focused={isFocused ? 'true' : 'false'}
              data-slot-number={showSlotBadge ? String(slotNumber) : undefined}
              onClick={() => (onSelectPreviewRailPane ?? onActivatePane)?.(activeRailSlot.id)}
              style={activeSlotStyle}
            >
              <div
                style={{
                  position: 'relative',
                  zIndex: 3,
                  flex: '0 0 auto',
                  height: 24,
                  minHeight: 24,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 4,
                  padding: '0 2px 0 6px',
                  boxSizing: 'border-box',
                  background: 'var(--design-surface, var(--shell-panelSurface, #14171a))',
                  borderBottom: '1px solid var(--design-outline, #252a30)',
                }}
              >
                <div
                  style={{
                    minWidth: 0,
                    flex: '1 1 auto',
                    display: 'flex',
                    alignItems: 'center',
                    gap: 4,
                  }}
                >
                  {showSlotBadge ? (
                    <span
                      data-testid="pane-stage-active-rail-badge"
                      style={{
                        flexShrink: 0,
                        minWidth: 16,
                        height: 16,
                        padding: '0 4px',
                        borderRadius: 4,
                        fontSize: 11,
                        fontWeight: 600,
                        lineHeight: '16px',
                        textAlign: 'center',
                        pointerEvents: 'none',
                        background: isFocused ? 'var(--design-primary, #eceef0)' : 'var(--design-surface-raised, #1b1f24)',
                        color: isFocused ? 'var(--design-on-primary, #0d0f11)' : 'var(--design-text, #eceef0)',
                        border: `1px solid ${activeBorderColor}`,
                      }}
                    >
                      {slotNumber}
                    </span>
                  ) : null}
                  <span
                    data-testid="pane-stage-active-rail-label"
                    style={{
                      minWidth: 0,
                      flex: '1 1 auto',
                      fontSize: 11,
                      fontWeight: 600,
                      lineHeight: 1.2,
                      whiteSpace: 'nowrap',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      textAlign: 'left',
                      pointerEvents: 'none',
                      color: 'var(--design-text, var(--shell-panelText, #eceef0))',
                    }}
                  >
                    {activeRailSlot.title}
                  </span>
                </div>
                {activeRailSlot.railActions}
              </div>
              <div
                style={{
                  flex: '1 1 0%',
                  minHeight: 0,
                  width: '100%',
                  position: 'relative',
                  pointerEvents: 'none',
                }}
              >
                {activePreviewContent ?? null}
              </div>
              <div
                aria-hidden="true"
                style={{
                  position: 'absolute',
                  inset: 0,
                  borderRadius: profile.stage.paneRadius,
                  border: `${isFocused ? 2 : 1}px solid ${activeBorderColor}`,
                  boxSizing: 'border-box',
                  pointerEvents: 'none',
                  zIndex: 4,
                }}
              />
            </div>
          );
        })}
        {slots.filter(slot => slot.detachedToFloating || panes.has(slot.id) || previewById.has(slot.id)).map(slot => {
          const railRect = previewById.get(slot.id);
          const isZoomedTarget = zoom === slot.id;
          const isDetached = Boolean(slot.detachedToFloating);
          const frameStyle: CSSProperties = isDetached
            ? DETACHED_OFFSCREEN_FRAME_STYLE
            : isZoomedTarget
              ? { position: 'absolute', ...zoomRect }
              : railRect
                ? (() => {
                    const { pos, clipStyle } = scrollablePreviewLayout(slot.id, railRect);
                    return {
                      position: 'absolute',
                      ...pos,
                      ...clipStyle,
                      ...previewTransformStyle(slot.id, previewRail?.scrollable ?? false, true),
                    };
                  })()
                : {
                    position: 'absolute',
                    ...panes.get(slot.id)!,
                  };
          return (
            <Fragment key={slot.mountKey ?? slot.id}>
              {renderFrame(slot, frameStyle, !isDetached && Boolean(zoom && zoom !== slot.id))}
            </Fragment>
          );
        })}
        {visibleSlots.length === 0 && slots.length > 0 ? (
          <div
            data-testid="pane-stage-all-detached-placeholder"
            style={{
              position: 'absolute',
              inset: 0,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              color: 'var(--zterm-stage-muted, #94a3b8)',
              fontSize: 13,
              fontWeight: 600,
              textAlign: 'center',
              padding: 16,
            }}
          >
            当前窗口已独立为浮窗 / 悬浮球
          </div>
        ) : null}
        {!zoom && previewRail?.addButtonRect && onPreviewRailAdd && (() => {
          const { pos, clipStyle } = scrollablePreviewLayout('__preview-rail-add__', previewRail.addButtonRect);
          return (
            <button
              type="button"
              data-testid="pane-stage-preview-rail-add"
              data-no-drag="true"
              aria-label="新增窗口"
              onClick={(event) => {
                event.stopPropagation();
                onPreviewRailAdd('end');
              }}
              style={{
                position: 'absolute',
                ...pos,
                ...clipStyle,
                zIndex: clipStyle.visibility === 'hidden' ? (clipStyle.zIndex ?? 3) : 8,
                borderRadius: profile.stage.paneRadius,
                border: '1px dashed color-mix(in srgb, var(--zterm-panel-border, rgba(148,163,184,0.45)) 85%, transparent)',
                background: 'color-mix(in srgb, var(--shell-panelSurface, var(--zterm-panel-surface, #1e2430)) 72%, transparent)',
                color: 'var(--shell-panelText, var(--zterm-panel-text, #e2e8f0))',
                fontSize: isHorizontalRail ? 18 : 13,
                fontWeight: 600,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 4,
                whiteSpace: 'nowrap',
                cursor: 'pointer',
              }}
            >
              {isHorizontalRail ? '＋' : '＋ 添加窗口'}
            </button>
          );
        })()}
        {!zoom && reorderState?.dropMain && previewRail && panes.get(previewRail.activeSlot.slot.id) && (
          <div
            data-testid="pane-stage-drop-main"
            style={{
              position: 'absolute',
              left: panes.get(previewRail.activeSlot.slot.id)!.left,
              top: panes.get(previewRail.activeSlot.slot.id)!.top,
              width: panes.get(previewRail.activeSlot.slot.id)!.width,
              height: panes.get(previewRail.activeSlot.slot.id)!.height,
              borderRadius: profile.stage.paneRadius,
              border: '2px dashed color-mix(in srgb, var(--design-text, #e2e8f0) 50%, transparent)',
              background: 'color-mix(in srgb, var(--design-text, #e2e8f0) 10%, transparent)',
              pointerEvents: 'none',
              zIndex: 25,
              boxSizing: 'border-box',
            }}
          />
        )}
        {!zoom && reorderState?.dockEdge && (
          <div
            data-testid="pane-stage-edge-dock-preview"
            data-edge={reorderState.dockEdge}
            style={{
              position: 'absolute',
              ...(reorderState.dockEdge === 'top'
                ? { left: 0, top: 0, right: 0, height: '18%' }
                : reorderState.dockEdge === 'bottom'
                  ? { left: 0, bottom: 0, right: 0, height: '18%' }
                  : reorderState.dockEdge === 'left'
                    ? { left: 0, top: 0, bottom: 0, width: '18%' }
                    : { right: 0, top: 0, bottom: 0, width: '18%' }),
              borderRadius: profile.stage.paneRadius,
              border: '2px solid color-mix(in srgb, var(--design-text, #e2e8f0) 50%, transparent)',
              background: 'color-mix(in srgb, var(--design-text, #e2e8f0) 14%, transparent)',
              pointerEvents: 'none',
              zIndex: 26,
              boxSizing: 'border-box',
            }}
          />
        )}
        {!zoom && splits.map(split => <TreeDivider key={split.id} split={split} isDesktop={isDesktop} hitPx={seam.hitPx} onChange={onSplitResize} onPreview={setPreview} />)}
      </div>
    </main>
  );
}

export { SCROLLABLE_TILE_CLIP_RULES };
