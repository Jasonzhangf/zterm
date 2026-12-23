// @vitest-environment jsdom
import { useState } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WorkspaceFloatingWindowOverlay } from './WorkspaceFloatingWindowOverlay';

afterEach(cleanup);

function Harness() {
  const [floatingPaneId, setFloatingPaneId] = useState('pane-landscape');
  const [minimizedToOrb, setMinimizedToOrb] = useState(false);
  return (
    <WorkspaceFloatingWindowOverlay
      entries={[
        {
          paneId: 'pane-landscape',
          title: '桌面 16:9',
          sourceAspect: 16 / 9,
          renderPreview: () => <div data-testid="preview-landscape">L</div>,
        },
        {
          paneId: 'pane-portrait',
          title: '微信竖屏',
          sourceAspect: 9 / 16,
          renderPreview: () => <div data-testid="preview-portrait">P</div>,
        },
      ]}
      floatingPaneId={floatingPaneId}
      minimizedToOrb={minimizedToOrb}
      viewportWidth={1000}
      viewportHeight={900}
      onSelectFloatingPane={setFloatingPaneId}
      onToggleMinimizedToOrb={setMinimizedToOrb}
      onPromoteToMain={() => {}}
      onCloseFloating={() => {}}
    />
  );
}

describe('WorkspaceFloatingWindowOverlay', () => {
  it('switches floating target, updates aspect ratio dynamically, and minimizes/restores exact size via orb', () => {
    render(<Harness />);
    const win = screen.getByTestId('workspace-floating-window') as HTMLElement;
    const initialW = Number.parseInt(win.style.width, 10);
    const initialH = Number.parseInt(win.style.height, 10);
    expect(initialW).toBeGreaterThan(initialH);

    // Switch to portrait target -> aspect ratio updates dynamically.
    fireEvent.change(screen.getByTestId('workspace-floating-source-switcher'), {
      target: { value: 'pane-portrait' },
    });
    expect(screen.getByTestId('preview-portrait')).toBeTruthy();
    const portraitH = Number.parseInt((screen.getByTestId('workspace-floating-window') as HTMLElement).style.height, 10);
    expect(portraitH).toBeGreaterThan(initialH);

    // Resize floating window by dragging handle.
    const handle = screen.getByTestId('workspace-floating-resize-handle');
    fireEvent.pointerDown(handle, { pointerId: 1, clientX: 500, clientY: 500 });
    fireEvent.pointerMove(handle, { pointerId: 1, clientX: 380, clientY: 500 });
    fireEvent.pointerUp(handle, { pointerId: 1, clientX: 380, clientY: 500 });
    const resizedW = Number.parseInt((screen.getByTestId('workspace-floating-window') as HTMLElement).style.width, 10);
    const resizedH = Number.parseInt((screen.getByTestId('workspace-floating-window') as HTMLElement).style.height, 10);
    expect(resizedW).toBeLessThan(initialW);

    // Minimize into floating orb using ZTerm app icon.
    fireEvent.click(screen.getByTestId('workspace-floating-minimize-orb'));
    expect(screen.queryByTestId('workspace-floating-window')).toBeNull();
    const orb = screen.getByTestId('workspace-floating-orb');
    const orbIcon = orb.querySelector('img');
    expect(orbIcon).toBeTruthy();
    expect(orbIcon?.getAttribute('src')).toBeTruthy();
    expect(orbIcon?.getAttribute('src')).not.toMatch(/^\/assets\//);

    // Tap orb -> restores EXACT previously resized width/height (NOT full screen).
    fireEvent.pointerDown(orb, { pointerId: 2, clientX: 900, clientY: 100 });
    fireEvent.pointerUp(orb, { pointerId: 2, clientX: 900, clientY: 100 });
    const restored = screen.getByTestId('workspace-floating-window') as HTMLElement;
    expect(Number.parseInt(restored.style.width, 10)).toBe(resizedW);
    expect(Number.parseInt(restored.style.height, 10)).toBe(resizedH);
  });

  it('calls onRestoreFromOrb directly with paneId and displays compact title label', () => {
    const onRestoreFromOrb = vi.fn();
    render(
      <WorkspaceFloatingWindowOverlay
        entries={[{ paneId: 'pane-remote', title: 'MacBook Air', sourceAspect: 16 / 10 }]}
        floatingPaneId="pane-remote"
        minimizedToOrb
        viewportWidth={400}
        viewportHeight={840}
        onSelectFloatingPane={vi.fn()}
        onToggleMinimizedToOrb={vi.fn()}
        onRestoreFromOrb={onRestoreFromOrb}
        onPromoteToMain={vi.fn()}
        onCloseFloating={vi.fn()}
      />,
    );
    const orb = screen.getByTestId('workspace-floating-orb');
    expect(screen.getByTestId('workspace-floating-orb-label').textContent).toBe('MacBook Air');
    fireEvent.pointerDown(orb, { pointerId: 3, clientX: 300, clientY: 120 });
    fireEvent.pointerUp(orb, { pointerId: 3, clientX: 300, clientY: 120 });
    expect(onRestoreFromOrb).toHaveBeenCalledWith('pane-remote');
  });
});
