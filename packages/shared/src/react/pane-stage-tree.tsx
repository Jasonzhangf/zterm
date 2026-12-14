import { Fragment, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import type { SplitTreeDirection, SplitTreeNode } from '../workspace/split-tree-workspace';
import { PANE_TREE_LAYOUT, type PaneProfile } from './pane-profile';
import type { PaneSlotDefinition } from './pane-stage';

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

type SourceRatios = { primary: number; tallestPreview: number };
const noSources: SourceRatios = { primary: 0, tallestPreview: 0 };

// Height per unit of width comes from the decoded source, never from a
// displayed pixel size that changes as a consequence of this calculation.
function readSourceRatios(stage: HTMLElement): SourceRatios {
  let primary = 0;
  let tallestPreview = 0;
  for (const source of stage.querySelectorAll<HTMLElement>('[data-pane-source-aspect]')) {
    const aspect = Number(source.dataset.paneSourceAspect);
    if (!Number.isFinite(aspect) || aspect <= 0) continue;
    const frame = source.closest<HTMLElement>('[data-pane-active]');
    if (frame?.dataset.paneActive === 'true') primary = 1 / aspect;
    if (frame?.dataset.paneActive === 'false') tallestPreview = Math.max(tallestPreview, 1 / aspect);
  }
  return { primary, tallestPreview };
}

function projectQuad(mode: 'left' | 'bottom', slots: PaneSlotDefinition[], size: Size, panes: Map<string, Rect>, ratios: SourceRatios) {
  const main = slots.find(slot => slot.isActive);
  if (!main || slots.length !== 4) throw new Error('A four-pane layout requires one active pane and three previews');
  const { width, height } = size;
  const gap = Math.min(4, width / 8, height / 8);
  const step = ((mode === 'left' ? height : width) + gap) / 3;
  // The tallest of the equal-width previews determines the row. Keep a
  // touchable minimum, and fit the primary at full width whenever possible.
  const previewHeight = (step - gap) * ratios.tallestPreview;
  const availableHeight = height - gap - width * ratios.primary;
  const rail = mode === 'left' ? Math.min(width * .28, height * .45)
    : Math.min(height / 2, Math.max(44, Math.min(height * .2, availableHeight, previewHeight)));
  panes.set(main.id, mode === 'left'
    ? { top: 0, left: 0, width: width - rail - gap, height }
    : { top: rail + gap, left: 0, width, height: height - rail - gap });
  slots.filter(slot => slot !== main).forEach((slot, index) => {
    panes.set(slot.id, mode === 'left'
      ? { left: width - rail, top: step * index, width: rail, height: step - gap }
      : { left: step * index, top: 0, width: step - gap, height: rail });
  });
}

export function PaneTreeStage<TTabId extends string>({ tree, quadLayout, profile, slots, zoomedPaneId, onSplitResize, renderFrame }: {
  tree?: SplitTreeNode;
  quadLayout?: 'left' | 'bottom';
  profile: PaneProfile;
  slots: PaneSlotDefinition<TTabId>[];
  zoomedPaneId?: string | null;
  onSplitResize?: (id: string, ratio: number) => void;
  renderFrame: (slot: PaneSlotDefinition<TTabId>, style: CSSProperties, hidden: boolean) => ReactNode;
}) {
  const container = useRef<HTMLElement>(null);
  const [size, setSize] = useState<Size>({ width: 0, height: 0 });
  const [preview, setPreview] = useState<Preview>(null);
  const [ratios, setRatios] = useState(noSources);
  useLayoutEffect(() => {
    const stage = container.current;
    if (!stage || quadLayout !== 'bottom') return;
    const measure = () => {
      const next = readSourceRatios(stage);
      setRatios(old => old.primary === next.primary && old.tallestPreview === next.tallestPreview ? old : next);
    };
    measure();
    const observer = new MutationObserver(measure);
    observer.observe(stage, { subtree: true, attributeFilter: ['data-pane-source-aspect', 'data-pane-active'] });
    return () => observer.disconnect();
  }, [quadLayout, slots]);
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
  if (quadLayout) projectQuad(quadLayout, slots, canvas, panes, ratios);
  else if (tree) projectTree(tree, { left: 0, top: 0, ...canvas }, divider, minima, preview, panes, splits);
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
  return (
    <main ref={container} data-testid="pane-stage-split" data-stage-mode={profile.mode} data-pane-tree="true" style={{ flex: 1, minWidth: 0, minHeight: 0, position: 'relative', overflow: 'auto', margin: profile.stage.outerMargin }}>
      <div data-testid="pane-stage-canvas" style={{ position: 'relative', ...(zoom ? { width: zoomRect.width, height: zoomRect.height } : canvas) }}>
        {slots.filter(slot => panes.has(slot.id)).map(slot => (
          <Fragment key={slot.mountKey ?? slot.id}>{renderFrame(slot, { position: 'absolute', ...(zoom === slot.id ? zoomRect : panes.get(slot.id)!) }, Boolean(zoom && zoom !== slot.id))}</Fragment>
        ))}
        {!zoom && splits.map(split => <TreeDivider key={split.id} split={split} onChange={onSplitResize} onPreview={setPreview} />)}
      </div>
    </main>
  );
}
