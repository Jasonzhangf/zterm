import { describe, expect, it } from 'vitest';
import { projectProportionalPreviewRail } from './preview-rail-layout';

describe('projectProportionalPreviewRail', () => {
  it('handles small floating window and zero viewports without WASM clamp panic', () => {
    const slots = [
      { id: 'a', isActive: true, sourceAspect: 1.6 },
      { id: 'b', isActive: false, sourceAspect: 0.75 },
    ];
    for (const [stageWidth, stageHeight] of [[200, 300], [160, 240], [0, 0]] as const) {
      for (const mode of ['left', 'bottom', 'top', 'right'] as const) {
        const result = projectProportionalPreviewRail({ mode, stageWidth, stageHeight, slots, showAddButton: true });
        expect(Number.isFinite(result.railRect.width)).toBe(true);
        expect(Number.isFinite(result.railRect.height)).toBe(true);
        expect(result.railRect.width).toBeGreaterThanOrEqual(0);
        expect(result.railRect.height).toBeGreaterThanOrEqual(0);
        expect(Number.isFinite(result.mainRect.width)).toBe(true);
        expect(Number.isFinite(result.mainRect.height)).toBe(true);
      }
    }
  });

  it('supports 2 slots and sizes each tile proportionally to its source aspect ratio', () => {
    const result = projectProportionalPreviewRail({
      mode: 'bottom',
      stageWidth: 800,
      stageHeight: 600,
      slots: [
        { id: 'portrait', isActive: true, sourceAspect: 0.75 },
        { id: 'wide', isActive: false, sourceAspect: 1.78 },
      ],
      showAddButton: true,
    });

    expect(result.items).toHaveLength(2);
    expect(result.items[0]!.rect.width).toBeLessThan(result.items[1]!.rect.width);
    expect(result.items[0]!.isActiveSlot).toBe(true);
    expect(result.scrollable).toBe(false);
    expect(result.addButtonRect).not.toBeNull();
    expect(result.mainRect.top).toBeGreaterThan(result.railRect.height);
  });

  it('fits more tiles naturally on wider screens without scrolling', () => {
    const slots = [
      { id: 'a', isActive: true, sourceAspect: 0.75 },
      { id: 'b', isActive: false, sourceAspect: 0.75 },
      { id: 'c', isActive: false, sourceAspect: 0.75 },
      { id: 'd', isActive: false, sourceAspect: 0.75 },
      { id: 'e', isActive: false, sourceAspect: 0.75 },
    ];
    const narrow = projectProportionalPreviewRail({
      mode: 'bottom',
      stageWidth: 360,
      stageHeight: 720,
      slots,
      showAddButton: true,
    });
    const wide = projectProportionalPreviewRail({
      mode: 'bottom',
      stageWidth: 1000,
      stageHeight: 720,
      slots,
      showAddButton: true,
    });

    expect(narrow.scrollable).toBe(true);
    expect(wide.scrollable).toBe(false);
    expect(wide.railRect.height).toBe(narrow.railRect.height);
  });

  it('supports mirrored top and right rail dock positions', () => {
    const topMode = projectProportionalPreviewRail({
      mode: 'top',
      stageWidth: 500,
      stageHeight: 900,
      slots: [
        { id: 'a', isActive: true, sourceAspect: 0.75 },
        { id: 'b', isActive: false, sourceAspect: 0.75 },
      ],
    });
    expect(topMode.mainRect.top).toBe(0);
    expect(topMode.railRect.top).toBeGreaterThan(topMode.mainRect.height);

    const rightMode = projectProportionalPreviewRail({
      mode: 'right',
      stageWidth: 1000,
      stageHeight: 600,
      slots: [
        { id: 'a', isActive: true, sourceAspect: 1.5 },
        { id: 'b', isActive: false, sourceAspect: 1.5 },
      ],
    });
    expect(rightMode.railRect.left).toBe(0);
    expect(rightMode.mainRect.left).toBeGreaterThan(rightMode.railRect.width);
  });

  it('reserves bottom dock clearance on vertical rails so addButtonRect sits above bottom corner controls', () => {
    const slots = ['a', 'b', 'c', 'd', 'e', 'f'].map((id, idx) => ({
      id,
      isActive: idx === 0,
      sourceAspect: 0.9,
    }));
    const leftMode = projectProportionalPreviewRail({
      mode: 'left',
      stageWidth: 800,
      stageHeight: 600,
      slots,
      showAddButton: true,
    });
    expect(leftMode.scrollable).toBe(true);
    expect(leftMode.addButtonRect).not.toBeNull();
    const maxScroll = leftMode.trackHeight - leftMode.railRect.height;
    const scrolledAddBottom = leftMode.addButtonRect!.top + leftMode.addButtonRect!.height - maxScroll;
    expect(scrolledAddBottom).toBeLessThanOrEqual(600 - 64);

    const rightMode = projectProportionalPreviewRail({
      mode: 'right',
      stageWidth: 800,
      stageHeight: 600,
      slots,
      showAddButton: true,
    });
    const rightMaxScroll = rightMode.trackHeight - rightMode.railRect.height;
    const rightScrolledAddBottom = rightMode.addButtonRect!.top + rightMode.addButtonRect!.height - rightMaxScroll;
    expect(rightScrolledAddBottom).toBeLessThanOrEqual(600 - 64);
  });

  it('rejects fewer than 2 slots or missing active slot', () => {
    expect(() =>
      projectProportionalPreviewRail({
        mode: 'bottom',
        stageWidth: 600,
        stageHeight: 600,
        slots: [{ id: 'only', isActive: true }],
      }),
    ).toThrow();
  });

  it('splits mainRect evenly into 1, 2, or 3 side-by-side mainSlotRects when mainPaneIds are provided', () => {
    const slots = [
      { id: 'a', isActive: true, sourceAspect: 0.9 },
      { id: 'b', isActive: false, sourceAspect: 0.9 },
      { id: 'c', isActive: false, sourceAspect: 0.9 },
      { id: 'd', isActive: false, sourceAspect: 0.9 },
    ];
    const single = projectProportionalPreviewRail({
      mode: 'left',
      stageWidth: 1600,
      stageHeight: 900,
      slots,
    });
    expect(single.mainSlotRects).toEqual([{ id: 'a', rect: single.mainRect }]);

    const two = projectProportionalPreviewRail({
      mode: 'left',
      stageWidth: 1600,
      stageHeight: 900,
      slots,
      mainPaneIds: ['a', 'b'],
    });
    expect(two.mainSlotRects).toHaveLength(2);
    expect(two.mainSlotRects[0]!.id).toBe('a');
    expect(two.mainSlotRects[1]!.id).toBe('b');
    expect(two.mainSlotRects[0]!.rect.width).toBeCloseTo(two.mainSlotRects[1]!.rect.width, 4);
    expect(two.mainSlotRects[1]!.rect.left).toBeGreaterThan(two.mainSlotRects[0]!.rect.left + two.mainSlotRects[0]!.rect.width);
    expect(two.mainSlotRects[1]!.rect.left + two.mainSlotRects[1]!.rect.width).toBeCloseTo(two.mainRect.left + two.mainRect.width, 4);

    const three = projectProportionalPreviewRail({
      mode: 'left',
      stageWidth: 1600,
      stageHeight: 900,
      slots,
      mainPaneIds: ['a', 'b', 'c'],
    });
    expect(three.mainSlotRects).toHaveLength(3);
    expect(three.mainSlotRects[2]!.id).toBe('c');
    expect(three.mainSlotRects[0]!.rect.width).toBeCloseTo(three.mainSlotRects[2]!.rect.width, 4);
    expect(three.mainSlotRects[2]!.rect.left + three.mainSlotRects[2]!.rect.width).toBeCloseTo(three.mainRect.left + three.mainRect.width, 4);
  });

  it('shortens vertical rail height by railBottomReservePx without shrinking main pane height', () => {
    const slots = [
      { id: 'main', isActive: true, sourceAspect: 0.9 },
      { id: 'p1', isActive: false, sourceAspect: 0.9 },
      { id: 'p2', isActive: false, sourceAspect: 0.9 },
      { id: 'p3', isActive: false, sourceAspect: 0.9 },
    ];
    const leftMode = projectProportionalPreviewRail({
      mode: 'left',
      stageWidth: 1000,
      stageHeight: 900,
      slots,
      railBottomReservePx: 56,
    });
    expect(leftMode.railRect.top + leftMode.railRect.height).toBe(844);
    expect(leftMode.mainRect.height).toBe(900);

    const topMode = projectProportionalPreviewRail({
      mode: 'top',
      stageWidth: 500,
      stageHeight: 900,
      slots,
      railBottomReservePx: 56,
    });
    expect(topMode.railRect.top + topMode.railRect.height).toBe(844);
    expect(topMode.mainRect.height).toBeLessThan(topMode.railRect.top);
  });
});
