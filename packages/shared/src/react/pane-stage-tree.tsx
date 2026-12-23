// @policy-table
import { Fragment, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { decideWorkspaceExact } from '../workspace/workspace-policy-wasm';
import type { SplitTreeDirection, SplitTreeNode } from '../workspace/split-tree-workspace';
import { PANE_TREE_LAYOUT, type PaneProfile } from './pane-profile';
import type { PaneSlotDefinition } from './pane-stage';
import {
  PREVIEW_RAIL_LONG_PRESS_MOVE_SLOP_PX,
  PREVIEW_RAIL_LONG_PRESS_MS,
  resolvePreviewRailReorderTarget,
} from './preview-rail-gesture';
import { projectProportionalPreviewRail } from './preview-rail-layout';

type ScrollableTileClipMode = 'reorder' | 'offscreen' | 'partial' | 'visible';

// @table:decisions object=PreviewRailGesture module=zterm_shared
const SCROLLABLE_TILE_CLIP_RULES: ReadonlyArray<{
  readonly reordering: boolean | undefined;
  readonly fullyOutside: boolean | undefined;
  readonly partiallyClipped: boolean | undefined;
  readonly mode: ScrollableTileClipMode;
}> = [
  { reordering: true, fullyOutside: undefined, partiallyClipped: undefined, mode: 'reorder' },
  { reordering: false, fullyOutside: true, partiallyClipped: undefined, mode: 'offscreen' },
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
  ((node.type === 'leaf') ? (() => {
    size = { width: PANE_TREE_LAYOUT.minWidth, height: PANE_TREE_LAYOUT.minHeight };
  })() : (() => {
    const first = measureTree(node.first, divider, sizes);
    const second = measureTree(node.second, divider, sizes);
    const axis = AXES[node.direction].size;
    size = { width: Math.max(first.width, second.width), height: Math.max(first.height, second.height) };
    size[axis] = first[axis] + second[axis] + divider;
  })());
  sizes.set(node.id, size);
  return size;
}

/** Recursively project the authoritative tree; leaf DOM stays keyed by pane ID. */
function projectTree(node: SplitTreeNode, rect: Rect, divider: number, sizes: Map<string, Size>, preview: Preview, panes: Map<string, Rect>, splits: SplitRect[]): void {
return (node.type === 'leaf') ? (() => { panes.set(node.pane.id, rect); return; })() : (() => {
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
})();
}

// @table:decisions object=PreviewRailGesture module=zterm_shared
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
return (!current) ? (() => { return; })() : (() => {
drag.current = null;
((current.element.hasPointerCapture(current.pointerId)) ? (() => { current.element.releasePointerCapture(current.pointerId); })() : undefined);
setDragging(false);
onPreview(null);
((cancel && current.lastRatio !== current.ratio) ? (() => { onChange?.(split.id, current.ratio); })() : undefined);
})();
};
  useEffect(() => () => {
const current = drag.current;
return (!current) ? (() => { return; })() : (() => {
drag.current = null;
((current.element.hasPointerCapture(current.pointerId)) ? (() => { current.element.releasePointerCapture(current.pointerId); })() : undefined);
latest.current.onPreview(null);
((current.lastRatio !== current.ratio) ? (() => { latest.current.onChange?.(latest.current.split.id, current.ratio); })() : undefined);
})();
}, []);
  const move = (event: ReactPointerEvent<HTMLDivElement>) => {
event.stopPropagation();
const current = drag.current;
return (!current || current.pointerId !== event.pointerId) ? (() => { return; })() : (() => {
event.preventDefault();
const shown = clamp(current.shownRatio + (event[axis.pointer] - current.coordinate) / split.available, split.min, split.max);
const ratio = shown === current.shownRatio ? current.ratio : shown;
return (ratio === current.lastRatio) ? (() => { return; })() : (() => {
current.lastRatio = ratio;
onPreview({ id: split.id, ratio });
onChange?.(split.id, ratio);
})();
})();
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
return (!onChange || event.button !== 0 || drag.current) ? (() => { return; })() : (() => {
event.preventDefault();
event.currentTarget.setPointerCapture(event.pointerId);
event.currentTarget.focus({ preventScroll: true });
drag.current = { pointerId: event.pointerId, coordinate: event[axis.pointer], ratio: split.ratio, shownRatio: split.shownRatio, lastRatio: split.ratio, element: event.currentTarget };
setDragging(true);
})();
}}
      onPointerMove={move}
      onPointerUp={event => { event.stopPropagation(); ((drag.current?.pointerId === event.pointerId) ? (() => { move(event); finish(false); })() : undefined); }}
      onPointerCancel={event => { event.stopPropagation(); ((drag.current?.pointerId === event.pointerId) ? (() => { finish(true); })() : undefined); }}
      onLostPointerCapture={event => { event.stopPropagation(); ((drag.current?.pointerId === event.pointerId) ? (() => { finish(true); })() : undefined); }}
      onKeyDown={event => {
return (event.key === 'Escape' && drag.current) ? (() => { event.preventDefault(); event.stopPropagation(); finish(true); return; })() : (!onChange || drag.current) ? (() => { return; })() : (() => {
const delta = { [axis.decrease]: -PANE_TREE_LAYOUT.keyboardStep, [axis.increase]: PANE_TREE_LAYOUT.keyboardStep }[event.key];
return (delta === undefined) ? (() => { return; })() : (() => {
event.preventDefault();
event.stopPropagation();
const ratio = clamp(split.shownRatio + delta, split.min, split.max);
((ratio !== split.shownRatio) ? (() => { onChange(split.id, ratio); })() : undefined);
})();
})();
}}
      onDoubleClick={event => { event.preventDefault(); event.stopPropagation(); ((!drag.current) ? (() => { onChange?.(split.id, .5); })() : undefined); }}
    >
      <span aria-hidden="true" style={lineStyle} />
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
  addButtonRect: Rect | null;
}

function projectQuad<TTabId extends string>(
  mode: 'left' | 'bottom',
  slots: PaneSlotDefinition<TTabId>[],
  size: Size,
  panes: Map<string, Rect>,
  showAddButton: boolean,
): QuadPreviewRailLayout<TTabId> {
  const projected = projectProportionalPreviewRail({
    mode,
    slots: slots.map((slot) => ({ id: slot.id, isActive: slot.isActive, sourceAspect: slot.sourceAspect })),
    stageWidth: size.width,
    stageHeight: size.height,
    showAddButton,
  });
  const rawMainIndex = slots.findIndex((slot) => slot.isActive);
  const mainIndex = rawMainIndex >= 0 ? rawMainIndex : 0;
  const main = slots[mainIndex]!;
  panes.set(main.id, projected.mainRect);
  const railSlots = [...slots];
  const previewSlots = slots.filter((slot) => slot !== main);
  const items = projected.items.map((item, idx) => ({
    slot: slots[idx]!,
    isActiveSlot: item.isActiveSlot,
    rect: item.rect,
  }));
  const activeItem = items[mainIndex]!;
  return {
    railRect: projected.railRect,
    trackWidth: projected.trackWidth,
    trackHeight: projected.trackHeight,
    stepPx: projected.averageStepPx,
    scrollable: projected.scrollable,
    railSlots,
    previewSlots,
    activeSlot: { slot: main, index: mainIndex, rect: activeItem.rect },
    items,
    addButtonRect: projected.addButtonRect,
  };
}

export function PaneTreeStage<TTabId extends string>({
  tree,
  quadLayout: rawQuadLayout,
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
  const [railScrollOffset, setRailScrollOffset] = useState(0);
  const [reorderState, setReorderState] = useState<{ fromId: string; fromIndex: number; targetIndex: number; deltaPrimaryPx: number } | null>(null);
  const gestureRef = useRef<{
    pointerId: number;
    fromId: string;
    fromIndex: number;
    startX: number;
    startY: number;
    startScroll: number;
    scrolled: boolean;
    reordering: boolean;
    timer: number | null;
    targetIndex: number;
  } | null>(null);
  const suppressClickUntilRef = useRef(0);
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
  const quadLayout = rawQuadLayout && visibleSlots.length >= 2 ? rawQuadLayout : undefined;
  const isDesktop = profile.platform === 'desktop';
  const seam = resolveTreeSeamPolicy(isDesktop);
  const divider = seam.seamPx;
  const minima = new Map<string, Size>();
  const min = tree && !quadLayout ? measureTree(tree, divider, minima) : size;
  const canvas = { width: Math.max(size.width, min.width), height: Math.max(size.height, min.height) };
  const panes = new Map<string, Rect>();
  const splits: SplitRect[] = [];
  const previewRail = quadLayout && visibleSlots.length > 0 ? projectQuad(quadLayout, visibleSlots, canvas, panes, Boolean(onPreviewRailAdd)) : null;
  ((!quadLayout && tree && visibleSlots.length === slots.length) ? (() => { projectTree(tree, { left: 0, top: 0, ...canvas }, divider, minima, preview, panes, splits); })() : undefined);
  ((!quadLayout && visibleSlots.length === 1) ? (() => { panes.set(visibleSlots[0]!.id, { left: 0, top: 0, ...canvas }); })() : undefined);
  ((!quadLayout && tree && visibleSlots.length >= 2 && visibleSlots.length < slots.length) ? (() => {
    const share = canvas.width / visibleSlots.length;
    visibleSlots.forEach((slot, idx) => {
      panes.set(slot.id, { left: idx * share, top: 0, width: share, height: canvas.height });
    });
  })() : undefined);
  const slotIds = new Set(slots.map(slot => slot.id));
  for (const id of panes.keys()) ((!slotIds.has(id)) ? (() => { throw new Error(`PaneStage: missing slot for pane ${id}`); })() : undefined);
  const zoom = zoomedPaneId && panes.has(zoomedPaneId) ? zoomedPaneId : null;
  const zoomRect = { left: 0, top: 0, width: Math.max(size.width, PANE_TREE_LAYOUT.minWidth), height: Math.max(size.height, PANE_TREE_LAYOUT.minHeight) };
  const activeId = visibleSlots.find(slot => slot.isActive)?.id ?? visibleSlots[0]?.id;
  const activeRect = activeId ? panes.get(activeId) : undefined;
  useLayoutEffect(() => {
const element = container.current!;
return (zoom) ? (() => { element.scrollLeft = 0; element.scrollTop = 0; return; })() : (!activeRect || !size.width || !size.height) ? (() => { return; })() : (() => {
element.scrollLeft = revealOffset(element.scrollLeft, activeRect.left, activeRect.width, size.width, canvas.width);
element.scrollTop = revealOffset(element.scrollTop, activeRect.top, activeRect.height, size.height, canvas.height);
})();
}, [activeId, zoom, size.width, size.height, canvas.width, canvas.height,
    activeRect?.left, activeRect?.top, activeRect?.width, activeRect?.height]);

  useEffect(() => {
return (!onVisiblePreviewPanesChange) ? (() => { return; })() : (() => {
const visible = new Set<string>();
((zoom) ? (() => {
      visible.add(zoom);
    })() : (() => { ((!quadLayout || !previewRail) ? (() => {
      for (const slot of slots) visible.add(slot.id);
    })() : (() => {
      ((activeId) ? (() => { visible.add(activeId); })() : undefined);
      ((!previewRail.scrollable) ? (() => {
        for (const slot of previewRail.railSlots) visible.add(slot.id);
      })() : (() => {
        const railViewportSize = quadLayout === 'bottom' ? previewRail.railRect.width : previewRail.railRect.height;
        const startOffset = Math.max(0, railScrollOffset);
        const endOffset = startOffset + Math.max(1, railViewportSize);
        for (const item of previewRail.items) {
          const itemStart = quadLayout === 'bottom' ? item.rect.left : item.rect.top;
          const itemLen = quadLayout === 'bottom' ? item.rect.width : item.rect.height;
          ((itemStart + itemLen > startOffset && itemStart < endOffset) ? (() => {
            visible.add(item.slot.id);
          })() : undefined);
        }
      })());
    })()); })());
const sig = [...visible].sort().join('\0');
((sig !== lastVisibleSignatureRef.current) ? (() => {
      lastVisibleSignatureRef.current = sig;
      onVisiblePreviewPanesChange(visible);
    })() : undefined);
})();
}, [activeId, onVisiblePreviewPanesChange, previewRail, quadLayout, railScrollOffset, slots, zoom]);

  const latestCallbacksRef = useRef({ previewRail, quadLayout, onPreviewRailReorder });
  latestCallbacksRef.current = { previewRail, quadLayout, onPreviewRailReorder };

  useEffect(() => {
    const handleMove = (event: PointerEvent) => {
const g = gestureRef.current;
const { previewRail: railInfo, quadLayout: qMode, onPreviewRailReorder: reorderCb } = latestCallbacksRef.current;
return (!g || g.pointerId !== event.pointerId || !qMode || !railInfo) ? (() => { return; })() : (() => {
const deltaX = event.clientX - g.startX;
const deltaY = event.clientY - g.startY;
const deltaPrimary = qMode === 'bottom' ? deltaX : deltaY;
const deltaCross = qMode === 'bottom' ? deltaY : deltaX;
return (!g.reordering) ? (() => {
        ((Math.hypot(deltaX, deltaY) > PREVIEW_RAIL_LONG_PRESS_MOVE_SLOP_PX && g.timer !== null) ? (() => {
          window.clearTimeout(g.timer);
          g.timer = null;
        })() : undefined);
        const railEl = railRef.current;
        ((railInfo.scrollable) ? (() => {
          ((Math.abs(deltaPrimary) > PREVIEW_RAIL_LONG_PRESS_MOVE_SLOP_PX && Math.abs(deltaPrimary) >= Math.abs(deltaCross)) ? (() => {
            const maxScroll = Math.max(
              0,
              qMode === 'bottom' ? railInfo.trackWidth - railInfo.railRect.width : railInfo.trackHeight - railInfo.railRect.height,
            );
            const rawTarget = g.startScroll - deltaPrimary;
            const nextScroll = clamp(rawTarget, 0, maxScroll);
            ((railEl) ? (() => {
              ((qMode === 'bottom') ? (() => { railEl.scrollLeft = nextScroll; })() : (() => { railEl.scrollTop = nextScroll; })());
            })() : undefined);
            g.scrolled = true;
            setRailScrollOffset(nextScroll);
          })() : undefined);
        })() : undefined);
        return;
      })() : (!reorderCb) ? (() => { return; })() : (() => {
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
})();
})();
};

    const finishGesture = (event: PointerEvent, commit: boolean) => {
const g = gestureRef.current;
return (!g || g.pointerId !== event.pointerId) ? (() => { return; })() : (() => {
gestureRef.current = null;
((g.timer !== null) ? (() => {
        window.clearTimeout(g.timer);
      })() : undefined);
const { previewRail: railInfo, onPreviewRailReorder: reorderCb } = latestCallbacksRef.current;
((g.reordering) ? (() => {
        suppressClickUntilRef.current = Date.now() + 260;
        ((commit && railInfo && g.targetIndex !== g.fromIndex) ? (() => {
          const targetSlot = railInfo.railSlots[g.targetIndex];
          ((targetSlot) ? (() => { reorderCb?.(g.fromId, targetSlot.id); })() : undefined);
        })() : undefined);
      })() : (() => { ((g.scrolled) ? (() => {
        suppressClickUntilRef.current = Date.now() + 260;
      })() : undefined); })());
setReorderState(null);
})();
};

    const handleTouchMove = (event: TouchEvent) => {
const g = gestureRef.current;
const { previewRail: railInfo, quadLayout: qMode } = latestCallbacksRef.current;
return (!g || !qMode || !railInfo || !event.cancelable) ? (() => { return; })() : (g.reordering || g.scrolled) ? (() => {
        event.preventDefault();
        return;
      })() : (!railInfo.scrollable || event.touches.length !== 1) ? (() => { return; })() : (() => {
const touch = event.touches[0];
return (!touch) ? (() => { return; })() : (() => {
const deltaPrimary = qMode === 'bottom' ? touch.clientX - g.startX : touch.clientY - g.startY;
const deltaCross = qMode === 'bottom' ? touch.clientY - g.startY : touch.clientX - g.startX;
((Math.abs(deltaPrimary) >= Math.abs(deltaCross)) ? (() => {
        event.preventDefault();
      })() : undefined);
})();
})();
};

    const onUp = (event: PointerEvent) => finishGesture(event, true);
    const onCancel = (event: PointerEvent) => finishGesture(event, false);
    const stageEl = container.current;
    stageEl?.addEventListener('touchmove', handleTouchMove, { passive: false });
    window.addEventListener('pointermove', handleMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    return () => {
      ((gestureRef.current?.timer !== null && gestureRef.current?.timer !== undefined) ? (() => {
        window.clearTimeout(gestureRef.current.timer);
      })() : undefined);
      gestureRef.current = null;
      stageEl?.removeEventListener('touchmove', handleTouchMove);
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
    };
  }, []);

  const handleStagePointerDownCapture = (event: ReactPointerEvent<HTMLDivElement>) => {
return (!quadLayout || !previewRail || zoom || gestureRef.current) ? (() => { return; })() : (!previewRail.scrollable && !onPreviewRailReorder) ? (() => { return; })() : (() => {
const targetEl = event.target instanceof Element ? event.target : null;
return (!targetEl || targetEl.closest('.workspace-pane-actions, [data-no-drag="true"], [data-testid="pane-stage-preview-rail-add"]')) ? (() => { return; })() : (() => {
const frameEl = targetEl.closest<HTMLElement>('[data-pane-rail-id], [data-pane-id]');
const paneId = frameEl?.dataset.paneRailId ?? frameEl?.dataset.paneId;
return (!paneId) ? (() => { return; })() : (() => {
const fromIndex = previewRail.railSlots.findIndex(slot => slot.id === paneId);
return (fromIndex < 0) ? (() => { return; })() : (!frameEl?.dataset.paneRailId && previewRail.activeSlot.slot.id === paneId) ? (() => { return; })() : (() => {
const canReorder = Boolean(onPreviewRailReorder && previewRail.railSlots.length >= 2);
const timer = canReorder
      ? window.setTimeout(() => {
const g = gestureRef.current;
return (!g || g.pointerId !== event.pointerId) ? (() => { return; })() : (() => {
g.reordering = true;
setReorderState({
            fromId: g.fromId,
            fromIndex: g.fromIndex,
            targetIndex: g.fromIndex,
            deltaPrimaryPx: 0,
          });
})();
}, PREVIEW_RAIL_LONG_PRESS_MS)
      : null;
const startScroll = railRef.current
      ? (quadLayout === 'bottom' ? railRef.current.scrollLeft : railRef.current.scrollTop)
      : 0;
gestureRef.current = {
      pointerId: event.pointerId,
      fromId: paneId,
      fromIndex,
      startX: event.clientX,
      startY: event.clientY,
      startScroll,
      scrolled: false,
      reordering: false,
      timer,
      targetIndex: fromIndex,
    };
})();
})();
})();
})();
};

  const previewTransformStyle = (slotId: string, inScrollableRail: boolean, inRail = false): CSSProperties => {
const isRailTile = inRail || Boolean(previewRail?.previewSlots.some(slot => slot.id === slotId));
const touchAction: CSSProperties['touchAction'] | undefined = !isRailTile
      ? undefined
      : reorderState || inScrollableRail
        ? 'none'
        : (quadLayout === 'bottom' ? 'pan-y' : 'pan-x');
return (reorderState?.fromId === slotId) ? (() => {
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
    })() : (reorderState && previewRail && reorderState.targetIndex !== reorderState.fromIndex
      && previewRail.railSlots[reorderState.targetIndex]?.id === slotId) ? (() => {
      return {
        boxShadow: '0 0 0 2px var(--zterm-settings-accent, #3b82f6)',
        opacity: 0.85,
        touchAction,
      };
    })() : (() => {
return touchAction ? { touchAction } : {};
})();
};

  const previewById = new Map<string, Rect>();
  ((previewRail) ? (() => {
    for (const item of previewRail.items) {
      ((!item.isActiveSlot) ? (() => {
        previewById.set(item.slot.id, item.rect);
      })() : undefined);
    }
  })() : undefined);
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
const left = railRect.left + rect.left - (quadLayout === 'bottom' ? clampedRailScroll : 0);
const top = railRect.top + rect.top - (quadLayout === 'left' ? clampedRailScroll : 0);
const pos: Rect = { left, top, width: rect.width, height: rect.height };
return (!previewRail!.scrollable || railRect.width <= 0 || railRect.height <= 0) ? (() => {
      return { pos, clipStyle: { zIndex: 3 } };
    })() : (() => {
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
return (mode === 'reorder') ? (() => {
      return { pos, clipStyle: {} };
    })() : (mode === 'offscreen') ? (() => {
      return {
        pos,
        clipStyle: {
          clipPath: 'inset(100%)',
          pointerEvents: 'none',
          visibility: 'hidden',
          zIndex: 3,
        },
      };
    })() : (mode === 'partial') ? (() => {
      return {
        pos,
        clipStyle: {
          clipPath: `inset(${clipTop}px ${clipRight}px ${clipBottom}px ${clipLeft}px)`,
          zIndex: 3,
        },
      };
    })() : (() => {
return { pos, clipStyle: { zIndex: 3 } };
})();
})();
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
          ((Date.now() < suppressClickUntilRef.current) ? (() => {
            event.preventDefault();
            event.stopPropagation();
            suppressClickUntilRef.current = 0;
          })() : undefined);
        }}
        onWheel={(event) => {
return (zoom || !previewRail?.scrollable) ? (() => { return; })() : (() => {
const targetEl = event.target instanceof Element ? event.target : null;
const frameEl = targetEl?.closest<HTMLElement>('[data-pane-rail-id], [data-pane-id]');
const railTargetId = frameEl?.dataset.paneRailId ?? frameEl?.dataset.paneId;
const inPreview = Boolean(
            (railTargetId && (previewById.has(railTargetId) || previewRail.activeSlot.slot.id === railTargetId))
            || targetEl?.closest('[data-testid="pane-stage-preview-rail"]'),
          );
return (!inPreview) ? (() => { return; })() : (() => {
const delta = quadLayout === 'bottom'
            ? (Math.abs(event.deltaX) >= Math.abs(event.deltaY) ? event.deltaX : event.deltaY)
            : event.deltaY;
return (!Number.isFinite(delta) || delta === 0) ? (() => { return; })() : (() => {
const railEl = railRef.current;
const currentScroll = railEl
            ? (quadLayout === 'bottom' ? railEl.scrollLeft : railEl.scrollTop)
            : clampedRailScroll;
const nextScroll = clamp(currentScroll + delta, 0, maxRailScroll);
return (nextScroll === currentScroll) ? (() => { return; })() : (() => {
event.preventDefault();
((railEl) ? (() => {
            ((quadLayout === 'bottom') ? (() => { railEl.scrollLeft = nextScroll; })() : (() => { railEl.scrollTop = nextScroll; })());
          })() : undefined);
setRailScrollOffset(nextScroll);
})();
})();
})();
})();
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
          const laidOut = scrollablePreviewLayout(activeRailSlot.id, activeRailRect);
          const activePreviewContent = activeRailSlot.renderRailPreview?.();
          const activeSlotStyle: CSSProperties = {
            position: 'absolute',
            ...laidOut.pos,
            ...previewTransformStyle(activeRailSlot.id, previewRail.scrollable, true),
            ...laidOut.clipStyle,
            zIndex: laidOut.clipStyle.zIndex ?? 4,
            boxSizing: 'border-box',
            borderRadius: profile.stage.paneRadius,
            background: '#05070b',
            overflow: 'hidden',
            color: 'var(--zterm-panel-text, #e2e8f0)',
            userSelect: 'none',
          };
          return (
            <div
              data-testid="pane-stage-active-rail-slot"
              data-active-rail-pane-id={activeRailSlot.id}
              data-pane-rail-id={activeRailSlot.id}
              data-focused="true"
              style={activeSlotStyle}
            >
              {activePreviewContent ? (
                <div
                  style={{
                    position: 'absolute',
                    inset: 0,
                    width: '100%',
                    height: '100%',
                    pointerEvents: 'none',
                  }}
                >
                  {activePreviewContent}
                </div>
              ) : null}
              <div
                aria-hidden="true"
                style={{
                  position: 'absolute',
                  inset: 0,
                  borderRadius: profile.stage.paneRadius,
                  boxShadow: 'inset 0 0 0 2px var(--zterm-settings-accent, #3b82f6)',
                  pointerEvents: 'none',
                  zIndex: 2,
                }}
              />
              {activeRailSlot.railActions}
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
                  zIndex: 3,
                  background: 'color-mix(in srgb, var(--zterm-panel-bg, #0f172a) 82%, transparent)',
                  color: 'var(--zterm-panel-text, #e2e8f0)',
                  border: '1px solid color-mix(in srgb, var(--zterm-settings-accent, #3b82f6) 65%, transparent)',
                }}
              >
                {activeRailSlot.title}
              </span>
            </div>
          );
        })()}
        {slots.filter(slot => slot.detachedToFloating || panes.has(slot.id) || previewById.has(slot.id)).map(slot => {
          const railRect = previewById.get(slot.id);
          const isZoomedTarget = zoom === slot.id;
          const isDetached = Boolean(slot.detachedToFloating);
          const frameStyle: CSSProperties = isDetached
            ? {
                position: 'fixed',
                left: -9999,
                top: -9999,
                width: 320,
                height: 240,
                opacity: 0,
                pointerEvents: 'none',
                overflow: 'hidden',
                zIndex: -1,
              }
            : isZoomedTarget
              ? { position: 'absolute', ...zoomRect }
              : railRect
                ? (() => {
                    const { pos, clipStyle } = scrollablePreviewLayout(slot.id, railRect);
                    return {
                      position: 'absolute',
                      ...pos,
                      ...previewTransformStyle(slot.id, previewRail?.scrollable ?? false, true),
                      ...clipStyle,
                    };
                  })()
                : {
                    position: 'absolute',
                    ...panes.get(slot.id)!,
                    ...previewTransformStyle(slot.id, false),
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
                zIndex: clipStyle.zIndex ?? 4,
                borderRadius: profile.stage.paneRadius,
                border: '1px dashed color-mix(in srgb, var(--zterm-panel-border, rgba(148,163,184,0.45)) 85%, transparent)',
                background: 'color-mix(in srgb, var(--zterm-panel-surface, #1e2430) 72%, transparent)',
                color: 'var(--zterm-panel-text, #e2e8f0)',
                fontSize: 18,
                fontWeight: 600,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                cursor: 'pointer',
              }}
            >
              ＋
            </button>
          );
        })()}
        {!zoom && splits.map(split => <TreeDivider key={split.id} split={split} isDesktop={isDesktop} hitPx={seam.hitPx} onChange={onSplitResize} onPreview={setPreview} />)}
      </div>
    </main>
  );
}
