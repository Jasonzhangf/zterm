// @vitest-environment jsdom
import React, { useEffect, useState } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PaneStage, type PaneSlotDefinition } from './pane-stage';
import type { SplitTreeNode } from '../workspace/split-tree-workspace';

const leaf = (id: string): SplitTreeNode => ({ type: 'leaf', id: `leaf-${id}`, pane: { id, tabs: [{ id }], activeTabId: id } });
const tree = { type: 'split', id: 'root', direction: 'row', ratio: .4, first: leaf('a'), second: { type: 'split', id: 'nested', direction: 'column', ratio: .6, first: leaf('b'), second: leaf('c') } } satisfies SplitTreeNode;
const slots: PaneSlotDefinition[] = ['a', 'b', 'c'].map(id => ({ id, title: id, size: 1 / 3, isActive: id === 'a', tabIds: [id], activeTabId: id, render: () => <input aria-label={`draft-${id}`} defaultValue={id} /> }));
let width = 800;
let height = 600;
let resize: () => void;
const capture = vi.fn();
const release = vi.fn();
const rect = () => ({ x: 0, y: 0, left: 0, top: 0, width, height, right: width, bottom: height, toJSON() {} });
function divider(id: string) { return screen.getAllByRole('separator').find(el => el.dataset.splitNodeId === id)!; }
function frame(id: string) { return screen.getAllByTestId('pane-stage-frame').find(el => el.dataset.paneId === id)!; }
function pointer(target: Element, type: string, x: number, y: number, pointerId = 1) {
  const event = new MouseEvent(type, { bubbles: true, clientX: x, clientY: y, button: 0 });
  Object.defineProperty(event, 'pointerId', { value: pointerId });
  fireEvent(target, event);
}
beforeEach(() => {
  width = 800; height = 600;
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(rect);
  vi.stubGlobal('ResizeObserver', class { constructor(cb: () => void) { resize = cb; } observe() {} disconnect() {} });
  HTMLElement.prototype.setPointerCapture = capture;
  HTMLElement.prototype.releasePointerCapture = release;
  HTMLElement.prototype.hasPointerCapture = () => true;
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); capture.mockClear(); release.mockClear(); });

describe('PaneStage public consumer', () => {
  it('moves desktop focus without consuming pane content space', () => {
    const view = render(<PaneStage platform="desktop" splitVisible slots={slots} />);
    const check = (active: string) => {
      for (const { id } of slots) {
        const { style } = frame(id);
        expect(style.border).toBe('');
        expect(style.outline).toEqual(id === active ? expect.stringContaining('1px solid') : 'none');
        if (id === active) expect(style.outlineOffset).toBe('-1px');
      }
    };
    check('a');
    view.rerender(<PaneStage platform="desktop" splitVisible slots={slots.map(slot => ({ ...slot, isActive: slot.id === 'b' }))} />);
    check('b');
  });
  it('keeps the full-width primary within stable preview rail limits across focus and aspect changes', async () => {
    width = 516; height = 750;
    const aspects = { a: 0.9, b: 2, c: 1.5, d: 1 } as const;
    const four = (['a', 'b', 'c', 'd'] as const).map(id => ({
      ...slots[0]!, id, isActive: id === 'a', sourceAspect: aspects[id], render: () => <canvas data-pane-source-aspect={aspects[id]} />,
    }));
    const view = render(<PaneStage platform="phone" splitVisible quadLayout="bottom" slots={four} />);
    const rail = () => parseFloat(document.querySelector<HTMLElement>('[data-pane-active="false"]')!.style.height);
    expect(rail()).toBeCloseTo(height * .20);
    expect(parseFloat(frame('a').style.width)).toBeCloseTo(width, 4);
    expect(parseFloat(frame('a').style.height)).toBeCloseTo(height - rail() - 4, 4);
    expect(parseFloat(frame('a').style.top)).toBeCloseTo(rail() + 4, 4);
    expect(parseFloat(frame('b').style.width)).toBeCloseTo(232, 1);
    expect(parseFloat(frame('c').style.width)).toBeCloseTo(225, 1);
    expect(parseFloat(frame('d').style.width)).toBeCloseTo(150, 1);
    for (const active of four) {
      view.rerender(<PaneStage platform="phone" splitVisible quadLayout="bottom"
        slots={four.map(slot => ({ ...slot, isActive: slot.id === active.id }))} />);
      expect(rail()).toBeCloseTo(height * .20);
      expect(parseFloat(frame(active.id).style.width)).toBeCloseTo(width, 4);
      expect(parseFloat(frame(active.id).style.height)).toBeCloseTo(height - rail() - 4, 4);
      expect(parseFloat(frame(active.id).style.top)).toBeCloseTo(rail() + 4, 4);
    }
    await act(async () => { frame('a').querySelector('canvas')!.replaceWith(document.createElement('canvas')); });
    expect(rail()).toBeCloseTo(height * .20);
    expect(parseFloat(frame('a').style.height) + parseFloat(frame('a').style.top)).toBeCloseTo(rail(), 4);
  });
  it('promotes one of four fixed cells without dividers or replacing the original view', () => {
    const four = [...slots, { ...slots[2]!, id: 'd', render: () => 'd' }];
    const view = render(<PaneStage platform="phone" splitVisible={false} splitTree={leaf('a')} slots={slots.slice(0, 1)} />);
    const original = frame('a');
    view.rerender(<PaneStage platform="phone" splitVisible quadLayout="left" slots={four} />);
    expect(frame('a')).toBe(original);
    expect(parseFloat(frame('a').style.width)).toBeGreaterThan(500);
    expect(parseFloat(frame('b').style.left)).toBeGreaterThan(500);
    expect(screen.queryByRole('separator')).toBeNull();
    view.rerender(<PaneStage platform="phone" splitVisible quadLayout="bottom"
      slots={four.map(slot => ({ ...slot, isActive: slot.id === 'b' }))} />);
    expect(parseFloat(frame('b').style.height)).toBeGreaterThan(400);
    expect(frame('a').style.top).toBe('0px');
    view.rerender(<PaneStage platform="phone" splitVisible={false} splitTree={leaf('a')} slots={slots.slice(0, 1)} />);
    expect(frame('a')).toBe(original);
    expect(frame('a').style.width).toBe('800px');
  });
  it('renders a horizontally scrollable thumbnail rail above the primary pane when >4 slots are provided', () => {
    width = 390; height = 780;
    const ten = Array.from({ length: 10 }, (_, idx) => ({
      ...slots[0]!,
      id: `p${idx + 1}`,
      title: `Pane ${idx + 1}`,
      isActive: idx === 0,
      render: () => <span>{`Pane ${idx + 1}`}</span>,
    }));
    const view = render(<PaneStage platform="phone" splitVisible quadLayout="bottom" slots={ten} />);
    const originalP1 = frame('p1');
    const originalP8 = frame('p8');
    const rail = screen.getByTestId('pane-stage-preview-rail');
    const track = screen.getByTestId('pane-stage-preview-track');
    expect(rail.style.overflowX).toBe('auto');
    expect(parseFloat(rail.style.width)).toBe(390);
    expect(parseFloat(track.style.width)).toBeGreaterThan(390 * 2.5);
    const thumbWidth = parseFloat(frame('p2').style.width);
    expect(thumbWidth).toBeCloseTo(156, 1);
    expect(parseFloat(frame('p1').style.width)).toBe(390);

    view.rerender(
      <PaneStage
        platform="phone"
        splitVisible
        quadLayout="bottom"
        slots={ten.map(slot => ({ ...slot, isActive: slot.id === 'p8' }))}
      />,
    );
    expect(frame('p8')).toBe(originalP8);
    expect(frame('p1')).toBe(originalP1);
    expect(parseFloat(frame('p8').style.width)).toBe(390);
    expect(parseFloat(frame('p1').style.width)).toBeCloseTo(thumbWidth, 1);
  });
  it('keeps stateful remote preview panes mounted across repeated promotions and supports pointer rail scroll', () => {
    width = 390; height = 780;
    const mounts = vi.fn();
    const unmounts = vi.fn();
    function StatefulPane({ id }: { id: string }) {
      useEffect(() => {
        mounts(id);
        return () => unmounts(id);
      }, [id]);
      return <span data-testid={`live-${id}`}>{id}</span>;
    }
    const makeSlots = (activeId: string) => Array.from({ length: 5 }, (_, idx) => {
      const id = `p${idx + 1}`;
      return {
        ...slots[0]!,
        id,
        mountKey: id === 'p5' ? 'host:remote-b' : id,
        isActive: id === activeId,
        render: () => <StatefulPane id={id} />,
      };
    });
    const view = render(<PaneStage platform="phone" splitVisible quadLayout="bottom" slots={makeSlots('p1')} />);
    expect(mounts).toHaveBeenCalledTimes(5);
    expect(unmounts).not.toHaveBeenCalled();

    // Pointer-drag scrollable preview rail shifts offscreen tile p5 into view and clips scrolled-out tiles.
    const rail = screen.getByTestId('pane-stage-preview-rail');
    const p2 = frame('p2');
    expect(frame('p5').style.visibility).toBe('hidden');
    pointer(p2, 'pointerdown', 60, 40, 41);
    pointer(window as unknown as Element, 'pointermove', -450, 40, 41);
    pointer(window as unknown as Element, 'pointerup', -450, 40, 41);
    expect(rail.scrollLeft).toBeGreaterThan(0);
    expect(frame('p5').style.visibility).not.toBe('hidden');
    expect(frame('p2').style.clipPath).toContain('inset(');

    for (const activeId of ['p5', 'p2', 'p5', 'p1']) {
      view.rerender(<PaneStage platform="phone" splitVisible quadLayout="bottom" slots={makeSlots(activeId)} />);
    }
    expect(mounts).toHaveBeenCalledTimes(5);
    expect(unmounts).not.toHaveBeenCalled();
  });
  it.each([[800, 600], [320, 240], [740, 360]])('reserves touch-safe dividers on touch platforms and a closed seam on desktop at %s × %s', (w, h) => {
    width = w; height = h;
    const view = render(<PaneStage platform="phone" splitVisible slots={slots} splitTree={tree} />);
    const geometry = () => [...screen.getAllByTestId('pane-stage-frame'), ...screen.getAllByRole('separator'), screen.getByTestId('pane-stage-canvas')]
      .map(el => [el.style.left, el.style.top, el.style.width, el.style.height]);
    const expectPlatform = (platform: 'phone' | 'tablet' | 'desktop') => {
      view.rerender(<PaneStage platform={platform} splitVisible slots={slots} splitTree={tree} />);
      const seam = platform === 'desktop' ? 1 : 44;
      const hit = platform === 'desktop' ? 9 : 44;
      const canvasW = Math.max(w, 160 + seam + 160);
      const canvasH = Math.max(h, 120 + seam + 120);
      const rootAvailable = canvasW - seam;
      const rootRatio = Math.max(160 / rootAvailable, Math.min(1 - 160 / rootAvailable, .4));
      const firstWidth = rootAvailable * rootRatio;
      const nestedAvailable = canvasH - seam;
      const nestedRatio = Math.max(120 / nestedAvailable, Math.min(1 - 120 / nestedAvailable, .6));
      const secondHeight = nestedAvailable * nestedRatio;
      expect(parseFloat(frame('a').style.width)).toBeCloseTo(firstWidth, 4);
      expect(parseFloat(frame('a').style.height)).toBeCloseTo(canvasH, 4);
      expect(parseFloat(frame('b').style.left)).toBeCloseTo(firstWidth + seam, 4);
      expect(parseFloat(frame('b').style.top)).toBeCloseTo(0, 4);
      expect(parseFloat(frame('b').style.width)).toBeCloseTo(rootAvailable - firstWidth, 4);
      expect(parseFloat(frame('b').style.height)).toBeCloseTo(secondHeight, 4);
      expect(parseFloat(frame('c').style.left)).toBeCloseTo(firstWidth + seam, 4);
      expect(parseFloat(frame('c').style.top)).toBeCloseTo(secondHeight + seam, 4);
      expect(parseFloat(frame('c').style.width)).toBeCloseTo(rootAvailable - firstWidth, 4);
      expect(parseFloat(frame('c').style.height)).toBeCloseTo(nestedAvailable - secondHeight, 4);
      expect(divider('root').style.width).toBe(`${hit}px`);
      expect(divider('nested').style.height).toBe(`${hit}px`);
      // Hit regions stay centered on the reserved seam and never cover neighbouring pane controls.
      expect(parseFloat(divider('root').style.left)).toBeCloseTo(firstWidth - Math.floor((hit - seam) / 2), 4);
      expect(parseFloat(divider('nested').style.top)).toBeCloseTo(secondHeight - Math.floor((hit - seam) / 2), 4);
      const snapshot = geometry();
      view.rerender(<PaneStage platform={platform} splitVisible slots={slots} splitTree={tree} />);
      expect(geometry()).toEqual(snapshot);
    };
    expectPlatform('phone');
    expectPlatform('tablet');
    expectPlatform('desktop');
    expectPlatform('phone');
  });
  it.each(['phone', 'tablet', 'desktop'] as const)('preserves both subtree minima during touch dragging on %s', platform => {
    const change = vi.fn();
    render(<PaneStage platform={platform} splitVisible slots={slots} splitTree={tree} onSplitResize={change} />);
    for (const [id, x, y, key] of [['root', 320, 100, 'width'], ['nested', 500, 360, 'height']] as const) {
      const handle = divider(id);
      pointer(handle, 'pointerdown', x, y);
      pointer(handle, 'pointermove', -1000, -1000);
      expect(parseFloat(frame(id === 'root' ? 'a' : 'b').style[key])).toBeGreaterThanOrEqual(key === 'width' ? 160 : 120);
      pointer(handle, 'pointermove', 2000, 2000);
      expect(parseFloat(frame('c').style[key])).toBeGreaterThanOrEqual(key === 'width' ? 160 : 120);
      pointer(handle, 'pointerup', 2000, 2000);
      expect(release).toHaveBeenCalledWith(1);
    }
    expect(change).toHaveBeenCalled();
  });
  it('projects a mixed nested tree and retains expected ratios after container resizing', () => {
    const onSplitResize = vi.fn();
    render(<PaneStage platform="phone" splitVisible slots={slots} splitTree={tree} onSplitResize={onSplitResize} />);
    expect(divider('root').getAttribute('aria-orientation')).toBe('vertical');
    expect(divider('nested').getAttribute('aria-orientation')).toBe('horizontal');
    expect(parseFloat(frame('b').style.top)).toBe(0);
    expect(parseFloat(frame('c').style.top)).toBeGreaterThan(120);
    width = 320; height = 360; act(() => resize());
    expect(screen.getByTestId('pane-stage-split').style.overflow).toBe('auto');
    expect(parseFloat(screen.getByTestId('pane-stage-canvas').style.width)).toBeGreaterThan(320);
    expect(parseFloat(frame('a').style.width)).toBeGreaterThanOrEqual(160);
    expect(onSplitResize).not.toHaveBeenCalled();
    width = 800; height = 600; act(() => resize());
    expect(divider('root').getAttribute('aria-valuenow')).toBe('40');
  });
  it('reveals the focused pane on both axes after zoom, swaps and container changes without remounting', () => {
    width = 320; height = 240;
    const change = vi.fn();
    const swapped: SplitTreeNode = {
      ...tree, first: leaf('c'),
      second: { ...tree.second, second: leaf('a') },
    };
    const stage = (active: string, layout: SplitTreeNode, zoomedPaneId?: string) => (
      <PaneStage platform="phone" splitVisible splitTree={layout} zoomedPaneId={zoomedPaneId}
        slots={slots.map(slot => ({ ...slot, isActive: slot.id === active }))} onSplitResize={change} />
    );
    const view = render(stage('a', tree));
    const viewport = screen.getByTestId('pane-stage-split');
    const draft = screen.getByLabelText('draft-c');
    const offset = () => [viewport.scrollLeft, viewport.scrollTop];
    expect(offset()).toEqual([0, 0]);
    view.rerender(stage('b', tree));
    expect(offset()).toEqual([44, 0]);
    view.rerender(stage('c', tree));
    expect(offset()).toEqual([44, 44]);
    view.rerender(stage('c', tree, 'c'));
    expect(offset()).toEqual([0, 0]);
    view.rerender(stage('c', tree));
    expect(offset()).toEqual([44, 44]);
    view.rerender(stage('c', swapped));
    expect(offset()).toEqual([0, 0]);
    view.rerender(stage('c', tree));
    expect(offset()).toEqual([44, 44]);
    viewport.scrollLeft = 12;
    view.rerender(stage('c', { ...tree }));
    expect(offset()).toEqual([12, 44]);
    for (const [w, h, x, y] of [[390, 360, 0, 0], [800, 600, 0, 0], [320, 240, 44, 44]]) {
      width = w; height = h; act(() => resize());
      expect(offset()).toEqual([x, y]);
    }
    expect(screen.getByLabelText('draft-c')).toBe(draft);
    expect(change).not.toHaveBeenCalled();
  });
  it.each([
    ['root', 180, 80, 'ArrowLeft'],
    ['nested', 260, 140, 'ArrowDown'],
  ] as const)('keeps desired ratios until a double click equalizes only %s at minimum size', (id, x, y, key) => {
    width = 320; height = 240;
    const change = vi.fn();
    render(<PaneStage platform="desktop" splitVisible slots={slots} splitTree={tree} onSplitResize={change} />);
    const handle = divider(id);
    for (let click = 0; click < 2; click++) {
      pointer(handle, 'pointerdown', x, y);
      pointer(handle, 'pointerup', x, y);
      fireEvent.click(handle);
    }
    fireEvent.doubleClick(handle);
    expect(change.mock.calls).toEqual([[id, .5]]);
    change.mockClear();
    fireEvent.keyDown(handle, { key });
    pointer(handle, 'pointerdown', x, y);
    pointer(handle, 'pointermove', x + 20, y + 20);
    pointer(handle, 'pointerup', x + 20, y + 20);
    expect(change).not.toHaveBeenCalled();
  });
  it('routes all four arrow keys by axis and double click equalizes only that branch', () => {
    const change = vi.fn();
    render(<PaneStage platform="phone" splitVisible slots={slots} splitTree={tree} onSplitResize={change} />);
    for (const [id, key, ratio] of [['root', 'ArrowLeft', .35], ['root', 'ArrowRight', .45], ['nested', 'ArrowUp', .55], ['nested', 'ArrowDown', .65]] as const) {
      fireEvent.keyDown(divider(id), { key });
      expect(change.mock.lastCall?.[0]).toBe(id);
      expect(change.mock.lastCall?.[1]).toBeCloseTo(ratio);
    }
    fireEvent.doubleClick(divider('nested'));
    expect(change).toHaveBeenLastCalledWith('nested', .5);
    change.mockClear(); fireEvent.keyDown(divider('root'), { key: 'ArrowDown' });
    expect(change).not.toHaveBeenCalled();
  });
  it.each(['pointercancel', 'lostpointercapture', 'Escape'])('cancels dragging with %s and releases capture', (end) => {
    const change = vi.fn(); const parentPointer = vi.fn();
    render(<div onPointerDown={parentPointer} onPointerMove={parentPointer}><PaneStage platform="phone" splitVisible slots={slots} splitTree={tree} onSplitResize={change} /></div>);
    const handle = divider('root');
    pointer(handle, 'pointerdown', 320, 100);
    expect(capture).toHaveBeenCalledWith(1);
    pointer(handle, 'pointermove', 420, 100, 2); expect(change).not.toHaveBeenCalled();
    pointer(handle, 'pointermove', 420, 100);
    expect(change.mock.lastCall?.[1]).toBeGreaterThan(.4);
    if (end === 'Escape') fireEvent.keyDown(handle, { key: end });
    else pointer(handle, end, 420, 100);
    expect(change).toHaveBeenLastCalledWith('root', .4);
    expect(release).toHaveBeenCalledWith(1);
    expect(parentPointer).not.toHaveBeenCalled();
    change.mockClear(); pointer(handle, 'pointermove', 500, 100); expect(change).not.toHaveBeenCalled();
  });
  it('clamps a vertical drag to subtree minimum and commits on pointerup', () => {
    const change = vi.fn();
    render(<PaneStage platform="desktop" splitVisible slots={slots} splitTree={tree} onSplitResize={change} />);
    const handle = divider('nested');
    pointer(handle, 'pointerdown', 500, 360); pointer(handle, 'pointermove', 500, 1000);
    expect(parseFloat(frame('c').style.height)).toBeGreaterThanOrEqual(120);
    const lastRatio = change.mock.lastCall?.[1]; expect(lastRatio).toBeLessThan(1);
    pointer(handle, 'pointerup', 500, 1000);
    expect(change.mock.lastCall?.[1]).toBe(lastRatio); expect(release).toHaveBeenCalledWith(1);
  });
  it('keeps mounted drafts during zoom, tree updates, restore and missing zoom target', () => {
    const mounts = vi.fn(); const unmounts = vi.fn();
    function Content({ id }: { id: string }) { const [value, setValue] = useState(id); useEffect(() => { mounts(id); return () => unmounts(id); }, [id]); return <input aria-label={`draft-${id}`} value={value} onChange={e => setValue(e.target.value)} />; }
    const live = slots.map(slot => ({ ...slot, render: () => <Content id={slot.id} /> }));
    const view = render(<PaneStage platform="desktop" splitVisible slots={live} splitTree={tree} />);
    const draft = screen.getByLabelText('draft-b'); fireEvent.change(draft, { target: { value: 'kept' } });
    view.rerender(<PaneStage platform="desktop" splitVisible slots={live} splitTree={tree} zoomedPaneId="b" />);
    expect(screen.getByLabelText('draft-b')).toBe(draft); expect(frame('a').hidden).toBe(true);
    expect(screen.queryAllByRole('separator')).toHaveLength(0);
    const updated = { ...tree, ratio: .7 };
    view.rerender(<PaneStage platform="phone" splitVisible slots={live} splitTree={updated} zoomedPaneId="b" />);
    view.rerender(<PaneStage platform="phone" splitVisible slots={live} splitTree={updated} zoomedPaneId="gone" />);
    expect(frame('a').hidden).toBe(false); expect(divider('root').getAttribute('aria-valuenow')).toBe('70');
    expect((screen.getByLabelText('draft-b') as HTMLInputElement).value).toBe('kept');
    expect(mounts).toHaveBeenCalledTimes(3); expect(unmounts).not.toHaveBeenCalled();
  });
  it('keeps the legacy no-tree single and flat split interfaces', () => {
    const view = render(<PaneStage platform="phone" splitVisible={false} slots={slots} />);
    expect(screen.getAllByTestId('pane-stage-frame')).toHaveLength(1);
    view.rerender(<PaneStage platform="desktop" splitVisible slots={slots} />);
    expect(screen.getAllByTestId('pane-stage-frame')).toHaveLength(3);
    expect(screen.getAllByRole('separator')).toHaveLength(2);
  });
  it('preserves an existing leaf DOM when that leaf is split and the slots reorder', () => {
    const view = render(<PaneStage platform="phone" splitVisible slots={slots.slice(0, 1)} splitTree={leaf('a')} />);
    const draft = screen.getByLabelText('draft-a');
    fireEvent.change(draft, { target: { value: 'before split' } });
    view.rerender(<PaneStage platform="phone" splitVisible slots={[slots[2], slots[0], slots[1]]} splitTree={tree} />);
    expect(screen.getByLabelText('draft-a')).toBe(draft);
    expect((draft as HTMLInputElement).value).toBe('before split');
  });
  it('restores a controlled tree after live resize cancellation', () => {
    function Consumer() {
      const [current, setCurrent] = useState(tree);
      return <PaneStage platform="desktop" splitVisible slots={slots} splitTree={current} onSplitResize={(id, ratio) => { if (id === current.id && current.type === 'split') setCurrent({ ...current, ratio }); }} />;
    }
    render(<Consumer />);
    const handle = divider('root');
    pointer(handle, 'pointerdown', 320, 100); pointer(handle, 'pointermove', 420, 100);
    expect(Number(handle.getAttribute('aria-valuenow'))).toBeGreaterThan(40);
    pointer(handle, 'pointercancel', 420, 100);
    expect(handle.getAttribute('aria-valuenow')).toBe('40');
  });
  it('retains the desired ratio when a drag returns to its constrained starting point', () => {
    width = 390;
    function Consumer() {
      const [ratio, setRatio] = useState(tree.ratio);
      return <PaneStage platform="phone" splitVisible slots={slots} splitTree={{ ...tree, ratio }}
        onSplitResize={(_, next) => setRatio(next)} />;
    }
    render(<Consumer />);
    const handle = divider('root');
    expect(frame('a').style.width).toBe('160px');
    pointer(handle, 'pointerdown', 180, 80);
    pointer(handle, 'pointermove', 200, 80);
    expect(parseFloat(frame('a').style.width)).toBeCloseTo(180);
    pointer(handle, 'pointerup', 180, 80);
    width = 800; act(() => resize());
    expect(handle.getAttribute('aria-valuenow')).toBe('40');
  });
  it('releases its capture and restores the original ratio if removed during a drag', () => {
    const change = vi.fn();
    const view = render(<PaneStage platform="desktop" splitVisible slots={slots} splitTree={tree} onSplitResize={change} />);
    pointer(divider('root'), 'pointerdown', 320, 100);
    pointer(divider('root'), 'pointermove', 420, 100);
    view.unmount();
    expect(release).toHaveBeenCalledWith(1);
    expect(change).toHaveBeenLastCalledWith('root', .4);
  });
  it('adds a preview pane from the explicit add button and scrolls without adding on swipe', () => {
    width = 390; height = 780;
    const four = ['a', 'b', 'c', 'd'].map(id => ({ ...slots[0]!, id, isActive: id === 'a', render: () => <span>{id}</span> }));
    const onAdd = vi.fn();
    render(<PaneStage platform="phone" splitVisible quadLayout="bottom" slots={four} onPreviewRailAdd={onAdd} />);
    fireEvent.click(screen.getByTestId('pane-stage-preview-rail-add'));
    expect(onAdd).toHaveBeenCalledWith('end');
    onAdd.mockClear();
    const rail = screen.getByTestId('pane-stage-preview-rail');
    const thumbB = frame('b');
    pointer(thumbB, 'pointerdown', 60, 40, 10);
    pointer(window as unknown as Element, 'pointermove', -300, 40, 10);
    pointer(window as unknown as Element, 'pointerup', -300, 40, 10);
    expect(onAdd).not.toHaveBeenCalled();
    expect(rail.scrollLeft).toBeGreaterThan(0);
  });
  it('sets pan-x touchAction on left rail preview thumbnails and adds from the explicit add button', () => {
    width = 390; height = 780;
    const four = ['a', 'b', 'c', 'd'].map(id => ({ ...slots[0]!, id, isActive: id === 'a', render: () => <span>{id}</span> }));
    const onAdd = vi.fn();
    render(<PaneStage platform="phone" splitVisible quadLayout="left" slots={four} onPreviewRailAdd={onAdd} />);
    const thumbB = frame('b');
    expect(thumbB.style.touchAction).toBe('pan-x');
    const addBtn = screen.getByRole('button', { name: '新增窗口' });
    expect(addBtn.textContent).toBe('＋ 添加窗口');
    fireEvent.click(addBtn);
    expect(onAdd).toHaveBeenCalledWith('end');
  });
  it('scrolls a vertical left rail via touchmove even after pointercancel fires', () => {
    width = 390; height = 560;
    const six = Array.from({ length: 6 }, (_, idx) => ({
      ...slots[0]!,
      id: `v${idx + 1}`,
      isActive: idx === 0,
      sourceAspect: 0.9,
      render: () => <span>{`v${idx + 1}`}</span>,
    }));
    const onAdd = vi.fn();
    render(<PaneStage platform="phone" splitVisible quadLayout="left" slots={six} onPreviewRailAdd={onAdd} />);
    const rail = screen.getByTestId('pane-stage-preview-rail');
    const thumbB = frame('v2');
    fireEvent.touchStart(thumbB, { touches: [{ identifier: 1, clientX: 340, clientY: 240 }] });
    pointer(thumbB, 'pointerdown', 340, 240, 99);
    pointer(window as unknown as Element, 'pointercancel', 340, 240, 99);
    fireEvent.touchMove(thumbB, { touches: [{ identifier: 1, clientX: 340, clientY: 40 }] });
    fireEvent.touchEnd(thumbB, { touches: [] });
    expect(rail.scrollTop).toBeGreaterThan(0);
    expect(onAdd).not.toHaveBeenCalled();
    const addBtn = screen.getByTestId('pane-stage-preview-rail-add');
    expect(addBtn.textContent).toBe('＋ 添加窗口');
    fireEvent.click(addBtn);
    expect(onAdd).toHaveBeenCalledWith('end');
  });
  it('does not add an empty slot when scrolling a scrollable rail past the edge in one swipe', () => {
    width = 390; height = 780;
    const six = Array.from({ length: 6 }, (_, idx) => ({
      ...slots[0]!,
      id: `p${idx + 1}`,
      isActive: idx === 0,
      render: () => <span>{`p${idx + 1}`}</span>,
    }));
    const onAdd = vi.fn();
    render(<PaneStage platform="phone" splitVisible quadLayout="bottom" slots={six} onPreviewRailAdd={onAdd} />);
    const rail = screen.getByTestId('pane-stage-preview-rail');
    rail.scrollLeft = 40;
    fireEvent.scroll(rail);
    const thumb3 = frame('p3');
    pointer(thumb3, 'pointerdown', 200, 40, 41);
    pointer(window as unknown as Element, 'pointermove', 520, 40, 41);
    expect(screen.queryByTestId('preview-rail-overscroll-indicator')).toBeNull();
    pointer(window as unknown as Element, 'pointerup', 520, 40, 41);
    expect(onAdd).not.toHaveBeenCalled();
  });
  it('supports long-press drag reordering of top preview thumbnails without promoting the tile', () => {
    vi.useFakeTimers();
    width = 390; height = 780;
    const four = ['a', 'b', 'c', 'd'].map(id => ({ ...slots[0]!, id, isActive: id === 'a', render: () => <span>{id}</span> }));
    const onReorder = vi.fn();
    const onAdd = vi.fn();
    render(<PaneStage platform="phone" splitVisible quadLayout="bottom" slots={four} onPreviewRailAdd={onAdd} onPreviewRailReorder={onReorder} />);
    const thumbB = frame('b');
    pointer(thumbB, 'pointerdown', 60, 40, 21);
    act(() => { vi.advanceTimersByTime(420); });
    pointer(window as unknown as Element, 'pointermove', 320, 40, 21);
    pointer(window as unknown as Element, 'pointerup', 320, 40, 21);
    expect(onReorder).toHaveBeenCalledWith('b', 'd');
    expect(onAdd).not.toHaveBeenCalled();
    vi.useRealTimers();
  });
  it('reports only visible preview pane IDs for scrollable strips so off-screen streams can throttle', () => {
    width = 390; height = 780;
    const six = Array.from({ length: 6 }, (_, idx) => ({
      ...slots[0]!,
      id: `p${idx + 1}`,
      isActive: idx === 0,
      render: () => <span>{`p${idx + 1}`}</span>,
    }));
    const onVisible = vi.fn();
    render(<PaneStage platform="phone" splitVisible quadLayout="bottom" slots={six} onVisiblePreviewPanesChange={onVisible} />);
    const latest = onVisible.mock.calls.at(-1)?.[0] as ReadonlySet<string>;
    expect(latest.has('p1')).toBe(true);
    expect(latest.has('p2')).toBe(true);
    expect(latest.has('p3')).toBe(true);
    expect(latest.has('p4')).toBe(false);
    expect(latest.has('p5')).toBe(false);
    expect(latest.has('p6')).toBe(false);
  });

  it('keeps fixed rail order and renders the active placeholder at its canonical position across focus changes', () => {
    width = 390; height = 780;
    const four = ['a', 'b', 'c', 'd'].map((id) => ({
      ...slots[0]!,
      id,
      title: `App ${id.toUpperCase()}`,
      render: () => <span>{id}</span>,
    }));
    const railLeft = (id: string) => {
      const placeholder = screen.getByTestId('pane-stage-active-rail-slot');
      if (placeholder.dataset.activeRailPaneId === id) {
        return parseFloat(placeholder.style.left);
      }
      return parseFloat(frame(id).style.left);
    };
    const { rerender } = render(
      <PaneStage platform="phone" splitVisible quadLayout="bottom" slots={four.map((s) => ({ ...s, isActive: s.id === 'a' }))} />,
    );
    const baseline = Object.fromEntries(['a', 'b', 'c', 'd'].map((id) => [id, railLeft(id)]));
    expect(baseline.a).toBeLessThan(baseline.b);
    expect(baseline.b).toBeLessThan(baseline.c);
    expect(baseline.c).toBeLessThan(baseline.d);
    expect(screen.getByTestId('pane-stage-active-rail-label').textContent).toBe('App A');

    for (const activeId of ['b', 'c', 'd', 'a']) {
      rerender(
        <PaneStage platform="phone" splitVisible quadLayout="bottom" slots={four.map((s) => ({ ...s, isActive: s.id === activeId }))} />,
      );
      expect(Object.fromEntries(['a', 'b', 'c', 'd'].map((id) => [id, railLeft(id)]))).toEqual(baseline);
      expect(screen.getByTestId('pane-stage-active-rail-slot').dataset.activeRailPaneId).toBe(activeId);
      expect(screen.getByTestId('pane-stage-active-rail-label').textContent).toBe(`App ${activeId.toUpperCase()}`);
    }

    const six = Array.from({ length: 6 }, (_, idx) => ({
      ...slots[0]!,
      id: `p${idx + 1}`,
      title: `Win ${idx + 1}`,
      render: () => <span>{`p${idx + 1}`}</span>,
    }));
    rerender(
      <PaneStage platform="phone" splitVisible quadLayout="bottom" slots={six.map((s) => ({ ...s, isActive: s.id === 'p1' }))} />,
    );
    const scrollBaseline = Object.fromEntries(six.map((s) => [s.id, railLeft(s.id)]));
    for (const activeId of ['p4', 'p2', 'p1']) {
      rerender(
        <PaneStage platform="phone" splitVisible quadLayout="bottom" slots={six.map((s) => ({ ...s, isActive: s.id === activeId }))} />,
      );
      expect(Object.fromEntries(six.map((s) => [s.id, railLeft(s.id)]))).toEqual(scrollBaseline);
      expect(screen.getByTestId('pane-stage-active-rail-slot').dataset.activeRailPaneId).toBe(activeId);
    }
  });

  it('reports only the zoomed pane as visible when zoomedPaneId is active and restores previews when unzoomed', () => {
    const four = Array.from({ length: 4 }, (_, idx) => ({
      id: `p${idx + 1}`,
      isActive: idx === 0,
      render: () => <span>{`p${idx + 1}`}</span>,
    }));
    const onVisible = vi.fn();
    const { rerender } = render(
      <PaneStage platform="phone" splitVisible quadLayout="bottom" slots={four} zoomedPaneId="p1" onVisiblePreviewPanesChange={onVisible} />,
    );
    const whileZoomed = onVisible.mock.calls.at(-1)?.[0] as ReadonlySet<string>;
    expect([...whileZoomed]).toEqual(['p1']);

    rerender(
      <PaneStage platform="phone" splitVisible quadLayout="bottom" slots={four} zoomedPaneId={null} onVisiblePreviewPanesChange={onVisible} />,
    );
    const restored = onVisible.mock.calls.at(-1)?.[0] as ReadonlySet<string>;
    expect(restored.has('p1')).toBe(true);
    expect(restored.has('p2')).toBe(true);
    expect(restored.has('p3')).toBe(true);
    expect(restored.has('p4')).toBe(true);
  });

  it('supports mouse drag on rail thumbnails to dock onto viewport edges and reorder', () => {
    const four = Array.from({ length: 3 }, (_, idx) => ({
      id: `p${idx + 1}`,
      title: `Win ${idx + 1}`,
      size: 1 / 3,
      isActive: idx === 0,
      tabIds: [`t${idx + 1}`],
      activeTabId: `t${idx + 1}`,
      render: () => <span>{`p${idx + 1}`}</span>,
    }));
    const onEdgeDrop = vi.fn();
    const onReorder = vi.fn();
    render(
      <PaneStage
        platform="desktop"
        splitVisible
        quadLayout="bottom"
        slots={four}
        onQuadLayoutEdgeDrop={onEdgeDrop}
        onPreviewRailReorder={onReorder}
      />,
    );
    const stage = screen.getByTestId('pane-stage-split');
    Object.defineProperty(stage, 'getBoundingClientRect', {
      value: () => ({ left: 0, top: 0, width: 1000, height: 600, right: 1000, bottom: 600 }),
    });
    const tile = document.querySelector('[data-pane-id="p2"]') as HTMLElement;
    fireEvent.pointerDown(tile, { pointerId: 10, pointerType: 'mouse', button: 0, clientX: 200, clientY: 50 });
    fireEvent.pointerMove(window, { pointerId: 10, pointerType: 'mouse', clientX: 960, clientY: 300 });
    expect(screen.getByTestId('pane-stage-edge-dock-preview').dataset.edge).toBe('right');
    fireEvent.pointerUp(window, { pointerId: 10, pointerType: 'mouse', clientX: 960, clientY: 300 });
    expect(onEdgeDrop).toHaveBeenCalledWith('right');
  });

  it('moves only the active small thumbnail along the rail without transforming, dimming, or flipping the main pane', () => {
    width = 390;
    height = 780;
    const four = ['a', 'b', 'c', 'd'].map((id) => ({
      ...slots[0]!,
      id,
      title: `App ${id.toUpperCase()}`,
      isActive: id === 'a',
      render: () => <span>{id}</span>,
    }));
    const onReorder = vi.fn();
    const onEdgeDrop = vi.fn();
    const onActivate = vi.fn();
    render(
      <PaneStage
        platform="phone"
        splitVisible
        quadLayout="bottom"
        slots={four}
        onPreviewRailReorder={onReorder}
        onQuadLayoutEdgeDrop={onEdgeDrop}
        onActivatePane={onActivate}
      />,
    );
    const stage = screen.getByTestId('pane-stage-split');
    Object.defineProperty(stage, 'getBoundingClientRect', {
      value: () => ({ left: 0, top: 0, width: 390, height: 780, right: 390, bottom: 780 }),
    });
    const activeThumb = screen.getByTestId('pane-stage-active-rail-slot');
    const mainPane = frame('a');
    const tileD = frame('d');
    const startX = parseFloat(activeThumb.style.left) + parseFloat(activeThumb.style.width) / 2;
    const endX = parseFloat(tileD.style.left) + parseFloat(tileD.style.width) / 2;

    fireEvent.pointerDown(activeThumb, { pointerId: 31, pointerType: 'mouse', button: 0, clientX: startX, clientY: 40 });
    fireEvent.pointerMove(window, { pointerId: 31, pointerType: 'mouse', clientX: endX, clientY: 40 });

    expect(activeThumb.style.transform).toContain('translateX(');
    expect(activeThumb.style.zIndex).toBe('30');
    expect(mainPane.style.transform).toBe('');
    expect(mainPane.style.opacity).toBe('');
    expect(mainPane.style.boxShadow).toBe('');
    expect(mainPane.style.zIndex).not.toBe('30');
    expect(screen.queryByTestId('pane-stage-edge-dock-preview')).toBeNull();

    fireEvent.pointerUp(window, { pointerId: 31, pointerType: 'mouse', clientX: endX, clientY: 40 });
    expect(onReorder).toHaveBeenCalledWith('a', 'd');
    expect(onEdgeDrop).not.toHaveBeenCalled();
    expect(onActivate).not.toHaveBeenCalled();
  });

  it('reorders a non-active thumbnail onto the active slot at the rail edge without triggering edge dock or touching main pane', () => {
    width = 390;
    height = 780;
    const four = ['a', 'b', 'c', 'd'].map((id) => ({
      ...slots[0]!,
      id,
      title: `App ${id.toUpperCase()}`,
      isActive: id === 'a',
      render: () => <span>{id}</span>,
    }));
    const onReorder = vi.fn();
    const onEdgeDrop = vi.fn();
    const onActivate = vi.fn();
    render(
      <PaneStage
        platform="phone"
        splitVisible
        quadLayout="bottom"
        slots={four}
        onPreviewRailReorder={onReorder}
        onQuadLayoutEdgeDrop={onEdgeDrop}
        onActivatePane={onActivate}
      />,
    );
    const stage = screen.getByTestId('pane-stage-split');
    Object.defineProperty(stage, 'getBoundingClientRect', {
      value: () => ({ left: 0, top: 0, width: 390, height: 780, right: 390, bottom: 780 }),
    });
    const thumbB = frame('b');
    const mainPane = frame('a');

    fireEvent.pointerDown(thumbB, { pointerId: 32, pointerType: 'mouse', button: 0, clientX: 140, clientY: 40 });
    fireEvent.pointerMove(window, { pointerId: 32, pointerType: 'mouse', clientX: 30, clientY: 40 });

    expect(thumbB.style.transform).toContain('translateX(');
    expect(thumbB.style.zIndex).toBe('30');
    expect(mainPane.style.transform).toBe('');
    expect(mainPane.style.opacity).toBe('');
    expect(mainPane.style.boxShadow).toBe('');
    expect(screen.queryByTestId('pane-stage-edge-dock-preview')).toBeNull();

    fireEvent.pointerUp(window, { pointerId: 32, pointerType: 'mouse', clientX: 30, clientY: 40 });
    expect(onReorder).toHaveBeenCalledWith('b', 'a');
    expect(onEdgeDrop).not.toHaveBeenCalled();
    expect(onActivate).not.toHaveBeenCalled();
  });

  it('falls back to the first remaining visible slot when the active slot is detached or missing', () => {
    width = 390;
    height = 780;
    const three = ['a', 'b', 'c'].map((id) => ({
      ...slots[0]!,
      id,
      title: `App ${id.toUpperCase()}`,
      isActive: id === 'a',
      detachedToFloating: id === 'a',
      render: () => <span>{id}</span>,
    }));
    const view = render(<PaneStage platform="phone" splitVisible quadLayout="bottom" slots={three} />);
    expect(parseFloat(frame('b').style.width)).toBe(390);
    expect(parseFloat(frame('b').style.height)).toBeGreaterThan(400);
    expect(screen.getByTestId('pane-stage-active-rail-slot').dataset.activeRailPaneId).toBe('b');

    view.rerender(
      <PaneStage
        platform="phone"
        splitVisible
        quadLayout="bottom"
        slots={['a', 'b', 'c'].map((id) => ({
          ...slots[0]!,
          id,
          title: `App ${id.toUpperCase()}`,
          isActive: false,
          render: () => <span>{id}</span>,
        }))}
      />,
    );
    expect(parseFloat(frame('a').style.width)).toBe(390);
    expect(parseFloat(frame('a').style.height)).toBeGreaterThan(400);
    expect(screen.getByTestId('pane-stage-active-rail-slot').dataset.activeRailPaneId).toBe('a');
  });
});
