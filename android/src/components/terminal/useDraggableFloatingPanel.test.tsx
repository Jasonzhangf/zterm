// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useDraggableFloatingPanel } from './useDraggableFloatingPanel';

function DemoPanel({ enabled = true }: { enabled?: boolean }) {
  const drag = useDraggableFloatingPanel({ enabled });
  return (
    <div
      ref={drag.panelRef}
      data-testid="panel"
      onPointerDown={drag.bodyDragProps.onPointerDown}
      onClickCapture={drag.bodyDragProps.onClickCapture}
      style={drag.panelStyle}
    >
      <div
        data-testid="header"
        onPointerDown={drag.headerDragProps.onPointerDown}
        onDoubleClick={drag.headerDragProps.onDoubleClick}
        style={drag.headerDragProps.style}
      >
        <span>标题</span>
        <button type="button" data-testid="close-btn">关闭</button>
      </div>
      <div data-testid="body">内容</div>
    </div>
  );
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('useDraggableFloatingPanel', () => {
  it('drags immediately via mouse on header past slop and resets on double-click', () => {
    render(<DemoPanel />);
    const header = screen.getByTestId('header');
    const panel = screen.getByTestId('panel');
    Object.defineProperty(panel, 'getBoundingClientRect', {
      value: () => ({ left: 100, top: 100, width: 240, height: 180, right: 340, bottom: 280 }),
    });
    Object.defineProperty(window, 'innerWidth', { value: 1200, configurable: true });
    Object.defineProperty(window, 'innerHeight', { value: 800, configurable: true });

    fireEvent.pointerDown(header, { pointerId: 1, pointerType: 'mouse', button: 0, clientX: 120, clientY: 110 });
    fireEvent.pointerMove(window, { pointerId: 1, pointerType: 'mouse', clientX: 170, clientY: 150 });
    fireEvent.pointerUp(window, { pointerId: 1, pointerType: 'mouse', clientX: 170, clientY: 150 });
    expect(panel.style.transform).toBe('translate3d(50px, 40px, 0)');

    fireEvent.doubleClick(header);
    expect(panel.style.transform).toBe('');
  });

  it('ignores mouse drag starting on interactive header buttons', () => {
    render(<DemoPanel />);
    const closeBtn = screen.getByTestId('close-btn');
    const panel = screen.getByTestId('panel');
    fireEvent.pointerDown(closeBtn, { pointerId: 2, pointerType: 'mouse', button: 0, clientX: 120, clientY: 110 });
    fireEvent.pointerMove(window, { pointerId: 2, pointerType: 'mouse', clientX: 200, clientY: 200 });
    fireEvent.pointerUp(window, { pointerId: 2, pointerType: 'mouse', clientX: 200, clientY: 200 });
    expect(panel.style.transform).toBe('');
  });

  it('activates body drag only after 260ms long-press', () => {
    vi.useFakeTimers();
    render(<DemoPanel />);
    const body = screen.getByTestId('body');
    const panel = screen.getByTestId('panel');
    Object.defineProperty(panel, 'getBoundingClientRect', {
      value: () => ({ left: 100, top: 100, width: 240, height: 180, right: 340, bottom: 280 }),
    });
    Object.defineProperty(window, 'innerWidth', { value: 1200, configurable: true });
    Object.defineProperty(window, 'innerHeight', { value: 800, configurable: true });

    fireEvent.pointerDown(body, { pointerId: 3, pointerType: 'touch', clientX: 150, clientY: 180 });
    vi.advanceTimersByTime(100);
    fireEvent.pointerMove(window, { pointerId: 3, pointerType: 'touch', clientX: 190, clientY: 180 });
    // Moved before long-press elapsed -> cancelled
    expect(panel.style.transform).toBe('');
    fireEvent.pointerUp(window, { pointerId: 3, pointerType: 'touch' });

    fireEvent.pointerDown(body, { pointerId: 4, pointerType: 'touch', clientX: 150, clientY: 180 });
    vi.advanceTimersByTime(280);
    fireEvent.pointerMove(window, { pointerId: 4, pointerType: 'touch', clientX: 210, clientY: 230 });
    fireEvent.pointerUp(window, { pointerId: 4, pointerType: 'touch' });
    expect(panel.style.transform).toBe('translate3d(60px, 50px, 0)');
  });
});
