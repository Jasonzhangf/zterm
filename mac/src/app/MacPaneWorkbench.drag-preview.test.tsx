// @vitest-environment jsdom
import { useState } from 'react';
import { act, fireEvent, render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { MacPaneWorkbench } from './MacPaneWorkbench';
import { createMacRuntimeRegistry } from './runtime/MacRuntimeRegistry';
import {
  createInitialWorkbenchState,
  createWebTab,
  setPaneContentTab,
  splitPaneInDirection,
  type MacWorkbenchState,
} from './workbench';

function Harness({ initial }: { initial: MacWorkbenchState }) {
  const [workbench, setWorkbench] = useState(initial);
  const [registry] = useState(() => createMacRuntimeRegistry());
  return (
    <div style={{ width: 1000, height: 600, display: 'flex' }}>
      <MacPaneWorkbench
        workbench={workbench}
        setWorkbench={setWorkbench}
        hosts={[]}
        platform="desktop"
        splitVisible
        runtimeRegistry={registry}
        bridgeSettings={{ defaultBridgePort: 3333, relayServerUrl: '', relayToken: '' } as any}
      />
    </div>
  );
}

describe('MacPaneWorkbench pointer drag & final merged layout preview', () => {
  it('lifts any panel from its header handle, previews merged final layout, and commits on drop', () => {
    let initial = createInitialWorkbenchState();
    const p1 = initial.workspace.panes[0]!.id;
    initial = setPaneContentTab(initial, p1, createWebTab('https://a.example', 'Panel A'));
    initial = splitPaneInDirection(initial, p1, 'right', createWebTab('https://b.example', 'Panel B'));
    const p2 = initial.workspace.panes[1]!.id;

    const { container } = render(<Harness initial={initial} />);

    // Starts as horizontal row split
    expect(container.querySelector('[role="separator"][aria-orientation="vertical"]')).toBeTruthy();
    expect(container.querySelector('[role="separator"][aria-orientation="horizontal"]')).toBeNull();

    // Stub bounding rects for pane roots (non-pane-stage-frame)
    const pane1El = Array.from(container.querySelectorAll<HTMLElement>(`[data-pane-id="${p1}"][data-pane-active]`))
      .find((el) => el.getAttribute('data-testid') !== 'pane-stage-frame')!;
    const pane2El = Array.from(container.querySelectorAll<HTMLElement>(`[data-pane-id="${p2}"][data-pane-active]`))
      .find((el) => el.getAttribute('data-testid') !== 'pane-stage-frame')!;

    pane1El.getBoundingClientRect = () => new DOMRect(0, 0, 500, 600);
    pane2El.getBoundingClientRect = () => new DOMRect(500, 0, 500, 600);

    const handle1 = container.querySelector(`[data-testid="mac-pane-move-handle-${p1}"]`) as HTMLElement;
    expect(handle1).toBeTruthy();

    // Drag Panel A header handle onto the bottom zone of Panel B
    act(() => {
      fireEvent.pointerDown(handle1, { button: 0, clientX: 60, clientY: 12 });
    });
    act(() => {
      window.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 750, clientY: 540 }));
    });

    // Ghost & source dimming appear, and full-workbench final merged layout preview renders [B (top) / A (bottom)]
    expect(container.querySelector('[data-testid="mac-pane-drag-ghost"]')).toBeTruthy();
    expect(pane1El.getAttribute('data-pane-dragging')).toBe('true');

    const overlay = container.querySelector('[data-testid="mac-pane-layout-preview-overlay"]');
    expect(overlay).toBeTruthy();
    const movedPreview = container.querySelector('[data-testid="mac-pane-layout-preview-moved"]') as HTMLElement;
    const siblingPreview = container.querySelector('[data-testid="mac-pane-layout-preview-sibling"]') as HTMLElement;
    expect(parseFloat(movedPreview.style.top)).toBeCloseTo(50, 1);
    expect(parseFloat(movedPreview.style.width)).toBeCloseTo(100, 1);
    expect(parseFloat(movedPreview.style.height)).toBeCloseTo(50, 1);
    expect(parseFloat(siblingPreview.style.top)).toBeCloseTo(0, 1);
    expect(parseFloat(siblingPreview.style.width)).toBeCloseTo(100, 1);
    expect(parseFloat(siblingPreview.style.height)).toBeCloseTo(50, 1);

    // Drop commits the vertical column split and removes preview overlay
    act(() => {
      window.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, clientX: 750, clientY: 540 }));
    });
    expect(container.querySelector('[data-testid="mac-pane-layout-preview-overlay"]')).toBeNull();
    expect(container.querySelector('[role="separator"][aria-orientation="horizontal"]')).toBeTruthy();
    expect(container.querySelector('[role="separator"][aria-orientation="vertical"]')).toBeNull();
  });

  it('omits irrelevant Promote-to-Tab and New-Window items from panel context menu', () => {
    const initial = createInitialWorkbenchState();
    const p1 = initial.workspace.panes[0]!.id;
    const { container } = render(<Harness initial={initial} />);
    const handle1 = container.querySelector(`[data-testid="mac-pane-move-handle-${p1}"]`) as HTMLElement;

    // Simple click without drag opens panel settings menu
    act(() => {
      fireEvent.pointerDown(handle1, { button: 0, clientX: 40, clientY: 12 });
      window.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, clientX: 40, clientY: 12 }));
    });

    expect(container.querySelector('[data-testid="mac-pane-context-menu"]')).toBeTruthy();
    expect(container.querySelector('[data-testid="mac-pane-promote-tab"]')).toBeNull();
    expect(container.querySelector('[data-testid="mac-pane-new-window"]')).toBeNull();
  });
});
