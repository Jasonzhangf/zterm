// @vitest-environment jsdom
import { useState } from 'react';
import { act, fireEvent, render } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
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

  it('does not open panel right-click or handle-click context menus', () => {
    const initial = createInitialWorkbenchState();
    const p1 = initial.workspace.panes[0]!.id;
    const { container } = render(<Harness initial={initial} />);
    const handle1 = container.querySelector(`[data-testid="mac-pane-move-handle-${p1}"]`) as HTMLElement;
    const surface1 = container.querySelector('.mac-terminal-surface') as HTMLElement;

    // Simple click without drag must NOT open panel context menu
    act(() => {
      fireEvent.pointerDown(handle1, { button: 0, clientX: 40, clientY: 12 });
      window.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, clientX: 40, clientY: 12 }));
    });
    expect(container.querySelector('[data-testid="mac-pane-context-menu"]')).toBeNull();

    // Right-clicking panel surface must NOT open panel split context menu either
    act(() => {
      fireEvent.contextMenu(surface1, { clientX: 120, clientY: 120 });
    });
    expect(container.querySelector('[data-testid="mac-pane-context-menu"]')).toBeNull();
    expect(container.querySelector('[data-testid="mac-pane-split-up"]')).toBeNull();
    expect(container.querySelector('[data-testid="mac-pane-split-right"]')).toBeNull();
  });

  it('toggles host switchback with Escape without tearing down stream and opens per-panel target menu', () => {
    const initial = createInitialWorkbenchState();
    const p1 = initial.workspace.panes[0]!.id;
    const tabId = initial.workspace.panes[0]!.tabs[0]!.id;
    initial.workspace.panes[0]!.tabs[0] = {
      ...initial.workspace.panes[0]!.tabs[0]!,
      kind: 'remote-stream',
      title: 'Mac Studio · Chrome',
      persistedHostId: 'host-mac-studio',
    };
    const hosts = [
      {
        id: 'host-mac-studio',
        name: 'Mac Studio',
        bridgeHost: '100.66.1.82',
        bridgePort: 3333,
        sessionName: 'main',
        authToken: '',
        createdAt: 1,
        capabilities: { remoteWindow: true },
      } as never,
    ];
    const { container } = render(
      <MacPaneWorkbench
        workbench={initial}
        setWorkbench={vi.fn()}
        hosts={hosts}
        platform="desktop"
        splitVisible={false}
        runtimeRegistry={createMacRuntimeRegistry()}
        bridgeSettings={{ targetHost: '127.0.0.1', targetPort: 3333, servers: [] } as never}
        onBindPaneHost={vi.fn()}
      />,
    );

    // Clicking per-panel target switcher title opens menu anchored to THAT panel
    const switcher = container.querySelector(`[data-testid="mac-pane-target-switcher-${p1}"]`) as HTMLElement;
    expect(switcher).toBeTruthy();
    act(() => {
      fireEvent.click(switcher);
    });
    expect(container.querySelector(`[data-testid="mac-pane-target-menu-${p1}"]`)).toBeTruthy();
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(container.querySelector(`[data-testid="mac-pane-target-menu-${p1}"]`)).toBeNull();

    // Clicking 换机器 shows overlay without unmounting stage; Escape exits back immediately
    const switchBtn = container.querySelector(`[data-testid="mac-pane-switch-host-${p1}"]`) as HTMLElement;
    expect(switchBtn.textContent).toBe('换机器');
    act(() => {
      fireEvent.click(switchBtn);
    });
    expect(switchBtn.textContent).toBe('退出切换');
    expect(container.querySelector(`[data-testid="mac-pane-switch-host-picker-${p1}"]`)).toBeTruthy();
    expect(container.querySelector('[data-testid="mac-remote-window-stage"]')).toBeTruthy();
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(container.querySelector(`[data-testid="mac-pane-switch-host-picker-${p1}"]`)).toBeNull();
    expect(switchBtn.textContent).toBe('换机器');
    expect(tabId).toBeTruthy();
  });
});
