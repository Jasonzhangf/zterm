// @vitest-environment jsdom
import { useState } from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { WorkspaceTabStrip } from './WorkspaceTabStrip';
import { PaneStage, resolveAdaptiveStagePresentation } from '@zterm/shared';
import { afterEach, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  useWorkspaceStreamSettingsBridge,
  WorkspaceControls,
  WorkspaceControlsProvider,
  WorkspaceToolbarBinding,
} from '../components/terminal/WorkspaceControls';
import { RemoteWindowDeck } from '../components/terminal/RemoteWindowDeck';
import { RemoteWindowNetworkHud, useRemoteWindowNetworkHud } from '../components/terminal/RemoteWindowNetworkHud';
import { RemoteWindowAppSwitch } from '../components/terminal/RemoteWindowAppSwitch';
import type { RemoteWindowStreamTargetManifest } from '../lib/types';

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

it('keeps the top tab bar free of inline RTT/Mbps telemetry while allowing the floating network HUD to open and close', () => {
  const target: RemoteWindowStreamTargetManifest = {
    streamTargetId: 'a',
    videoTarget: { kind: 'app-window', title: 'Editor', appBundleId: 'com.example.editor',
      pid: 7, windowId: '3', windowBoundsTopLeftPx: { x: 0, y: 0, width: 900, height: 1000 } },
    inputTarget: { kind: 'app-window' }, streamMode: 'interactive', focusPolicy: 'bring-to-focus', inputRoute: 'os-event',
    capture: { source: 'ScreenCaptureKit', coordinateSpace: 'macos-top-left-px', scale: 1, createdAt: '2026-12-14T00:00:00Z' },
  };
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (this.matches('.workspace-header')) return new DOMRect(0, 10, 410, 54);
    if (this.matches('.workspace-strip')) return new DOMRect(48, 24, 314, 36);
    if (this.matches('[data-pane-active]')) return new DOMRect(0, 152, 410, 510);
    return new DOMRect(0, 10, 410, 700);
  });
  const onLayout = vi.fn();
  function Stage({ blocked, quad, atlas = false }: { blocked: boolean; quad?: 'bottom'; atlas?: boolean }) {
    const [hudOpen, setHudOpen] = useRemoteWindowNetworkHud();
    return <WorkspaceControlsProvider blocked={blocked} onLayout={onLayout}>
      <WorkspaceControls /><div className="workspace-header"><WorkspaceTabStrip onAdd={vi.fn()} onSelect={vi.fn()}
        tabs={[{ id: 'a', active: true, title: 'Editor' }]}
        networkHudOpen={hudOpen}
        onToggleNetworkHud={() => setHudOpen(!hudOpen)}
        actions={<button type="button" onClick={() => setHudOpen(!hudOpen)}>{hudOpen ? '隐藏网络浮窗' : '显示网络浮窗'}</button>} /></div>
      <main data-pane-tree="true">{quad && <section data-pane-active="false" />}<section data-pane-active="true" /></main>
      {!blocked && <RemoteWindowDeck active={target} atlas={atlas} siblings={atlas ? [target] : undefined}
        pending={atlas ? null : undefined} select={vi.fn()} thumbnails={{ current: new Map() }} bottom={0} concealed={false} />}
      {hudOpen && <RemoteWindowNetworkHud transportLabel="直连" streamStatusText="已连接"
        sample={{ rttMs: 43, receivedBitrateBps: 1_200_000, framesPerSecond: 60, receivedPacketLossRatio: 0.012 } as never}
        targetBitrateBps={4_000_000}
        onClose={() => setHudOpen(false)} />}
    </WorkspaceControlsProvider>;
  }
  const view = render(<Stage blocked />);
  const edge = () => view.container.querySelector<HTMLElement>('[data-workspace-controls]')!.style.getPropertyValue('--workspace-strip-top');
  view.rerender(<Stage blocked={false} quad="bottom" />);
  expect(edge()).toBe('14px');
  expect(within(screen.getByRole('navigation')).queryByTestId('remote-window-deck-network')).toBeNull();
  expect(view.container.querySelector('.rw-deck-name')).toBeNull();
  // Quick toggle opens the floating network HUD directly in one tap
  fireEvent.click(screen.getByTestId('workspace-network-hud-toggle'));
  const hud = screen.getByTestId('remote-window-network-hud');
  expect(hud.textContent).toContain('43 ms');
  expect(hud.textContent).toContain('1.20 Mbps');
  expect(hud.textContent).toContain('60 FPS');
  expect(hud.textContent).toContain('1.2%');
  fireEvent.click(screen.getByTestId('remote-window-network-hud-close'));
  expect(screen.queryByTestId('remote-window-network-hud')).toBeNull();
  fireEvent.click(screen.getByLabelText('工作区菜单'));
  fireEvent.click(screen.getByText('显示网络浮窗'));
  expect(screen.getByTestId('remote-window-network-hud')).toBeTruthy();
  fireEvent.click(screen.getByTestId('workspace-network-hud-toggle'));
  expect(screen.queryByTestId('remote-window-network-hud')).toBeNull();
  view.rerender(<Stage blocked={false} quad="bottom" atlas />);
  expect(screen.queryByTestId('remote-window-deck-network')).toBeNull();
  expect(screen.queryByRole('status')).toBeNull();
  expect(screen.queryByTestId('remote-window-deck-count')).toBeNull();
  expect(view.container.querySelector('.rw-deck')).toBeNull();
});

it('keeps the top-bar network button clickable before any host is connected', () => {
  const onToggle = vi.fn();
  render(
    <WorkspaceTabStrip
      tabs={[{ id: 't1', title: '工作区 1', active: true }]}
      onSelect={vi.fn()}
      onAdd={vi.fn()}
      hasActiveConnection={false}
      networkHudOpen={false}
      onToggleNetworkHud={onToggle}
    />,
  );
  const btn = screen.getByTestId('workspace-network-hud-toggle');
  expect(btn.getAttribute('aria-disabled')).toBeNull();
  fireEvent.click(btn);
  expect(onToggle).toHaveBeenCalledTimes(1);
  expect(screen.queryByTestId('workspace-network-hud-hint')).toBeNull();
});

it('keeps the workspace canvas origin flush with its measured stage when returning to one pane', () => {
  const appCss = readFileSync('src/index.css', 'utf8');
  const workspaceCss = readFileSync('src/pages/workspace.css', 'utf8');
  const slots = ['a', 'b', 'c', 'd'].map(id => ({
    id, title: id, size: 1, isActive: id === 'a', tabIds: [id], activeTabId: id, render: () => id,
  }));
  const stage = (quadLayout?: 'bottom' | 'left') => <div className="zterm-terminal-shell" data-workspace-id="book">
    <style>{appCss}</style><style>{workspaceCss}</style>
    <PaneStage platform="phone" splitVisible={!!quadLayout} quadLayout={quadLayout}
      slots={quadLayout ? slots : slots.slice(0, 1)}
      splitTree={quadLayout ? undefined : { type: 'leaf', id: 'a', pane: { id: 'a', activeTabId: 'a', tabs: [{ id: 'a' }] } }} />
  </div>;
  const view = render(stage());
  for (const mode of ['bottom', 'left', undefined] as const) {
    view.rerender(stage(mode));
    const style = getComputedStyle(screen.getByTestId('pane-stage-split'));
    expect([style.paddingLeft, style.paddingTop, style.paddingRight, style.paddingBottom].map(parseFloat)).toEqual([0, 0, 0, 0]);
  }
});

it('preserves explicit quadLayout="bottom" (top preview rail + full-width main pane) across narrow, foldable, and wide viewports', () => {
  const panes = ['a', 'b', 'c', 'd'].map((id) => ({
    id,
    activeTabId: `tab-${id}`,
    tabs: [{ id: `tab-${id}` }],
  }));
  const slots = panes.map((pane) => ({
    id: pane.id,
    title: pane.id,
    size: 1,
    isActive: pane.id === 'a',
    tabIds: [pane.activeTabId],
    activeTabId: pane.activeTabId,
    render: () => pane.id,
  }));
  let stageSize = { width: 390, height: 844 };
  const resizeCallbacks = new Set<ResizeObserverCallback>();
  vi.stubGlobal('ResizeObserver', class MockResizeObserver {
    private readonly callback: ResizeObserverCallback;
    constructor(callback: ResizeObserverCallback) {
      this.callback = callback;
    }
    observe() {
      resizeCallbacks.add(this.callback);
    }
    unobserve() {}
    disconnect() {
      resizeCallbacks.delete(this.callback);
    }
  });
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(() =>
    new DOMRect(0, 0, stageSize.width, stageSize.height),
  );
  const renderForViewport = (viewportWidth: number, viewportHeight: number) => {
    stageSize = { width: viewportWidth, height: viewportHeight };
    const adaptive = resolveAdaptiveStagePresentation({
      viewportWidth,
      viewportHeight,
      panes,
      savedQuadLayout: 'bottom',
    });
    return (
      <PaneStage
        platform={adaptive.platform}
        landscape={viewportWidth > viewportHeight}
        splitVisible
        slots={slots}
        splitTree={adaptive.splitTree}
        quadLayout={adaptive.quadLayout}
      />
    );
  };
  const notifyResize = () => {
    act(() => {
      for (const callback of resizeCallbacks) callback([], {} as ResizeObserver);
    });
  };

  const frameRect = (id: string) => {
    const el = view.container.querySelector<HTMLElement>(`[data-pane-id="${id}"]`)!;
    return {
      top: parseFloat(el.style.top),
      width: parseFloat(el.style.width),
      height: parseFloat(el.style.height),
    };
  };

  const view = render(renderForViewport(390, 844));
  expect(frameRect('a').width).toBe(390);
  expect(frameRect('a').top).toBeGreaterThan(frameRect('b').top);
  expect(frameRect('b').width).toBe(frameRect('b').height);
  expect(view.container.querySelectorAll('[data-testid="pane-stage-divider"]')).toHaveLength(0);

  // Mate X8 unfolded / wide viewport must keep top preview row + full-width bottom main pane
  view.rerender(renderForViewport(800, 900));
  notifyResize();
  expect(frameRect('a').width).toBe(800);
  expect(frameRect('a').top).toBeGreaterThan(frameRect('b').top);
  expect(frameRect('b').width).toBeLessThan(250);
  expect(view.container.querySelectorAll('[data-testid="pane-stage-divider"]')).toHaveLength(0);

  view.rerender(renderForViewport(1280, 800));
  notifyResize();
  expect(frameRect('a').width).toBe(1280);
  expect(frameRect('a').top).toBeGreaterThan(frameRect('b').top);
  expect(frameRect('b').width).toBeLessThan(400);
  expect(view.container.querySelectorAll('[data-testid="pane-stage-divider"]')).toHaveLength(0);
  vi.unstubAllGlobals();
});

it('routes workspace top-right menu directly to unified stream settings and allows switching host/target from target menu', () => {
  const onOpenMore = vi.fn();
  const onChangeHostOrTarget = vi.fn();
  const onCloseStream = vi.fn();
  const onDismiss = vi.fn();

  const target: RemoteWindowStreamTargetManifest = {
    streamTargetId: 'app-window:1:100',
    videoTarget: {
      kind: 'app-window',
      appBundleId: 'com.example.App',
      pid: 1,
      windowId: '100',
      title: 'Window 1',
      windowBoundsTopLeftPx: { x: 0, y: 0, width: 1280, height: 800 },
      cropRectTopLeftPx: { x: 0, y: 0, width: 1280, height: 800 },
    },
    inputTarget: { kind: 'app-window' },
    streamMode: 'interactive',
    focusPolicy: 'bring-to-focus',
    inputRoute: 'os-event',
    capture: {
      source: 'ScreenCaptureKit',
      coordinateSpace: 'macos-top-left-px',
      displayId: 'display-1',
      displayBoundsTopLeftPx: { x: 0, y: 0, width: 1920, height: 1080 },
      scale: 1,
      createdAt: '2026-07-20T00:00:00.000Z',
    },
  };

  render(
    <>
      <WorkspaceTabStrip
        tabs={[{ id: 'ws-1', active: true, title: 'Win' }]}
        onSelect={vi.fn()}
        onAdd={vi.fn()}
        onOpenMore={onOpenMore}
        actions={<button type="button">分区布局</button>}
      />
      <RemoteWindowAppSwitch
        targets={[target]}
        activeTargetId={target.streamTargetId}
        catalogSyncError={null}
        onSelectTarget={vi.fn()}
        onDismiss={onDismiss}
        onChangeHostOrTarget={onChangeHostOrTarget}
        onCloseStream={onCloseStream}
      />
    </>,
  );

  fireEvent.click(screen.getByRole('button', { name: '工作区菜单' }));
  expect(onOpenMore).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole('button', { name: '分区布局' })).toBeNull();

  fireEvent.click(screen.getByTestId('remote-window-switch-host-target'));
  expect(onDismiss).toHaveBeenCalledTimes(1);
  expect(onChangeHostOrTarget).toHaveBeenCalledTimes(1);

  fireEvent.click(screen.getByTestId('remote-window-target-close-stream'));
  expect(onDismiss).toHaveBeenCalledTimes(2);
  expect(onCloseStream).toHaveBeenCalledTimes(1);
});

it('keeps useWorkspaceStreamSettingsBridge stable when WorkspaceToolbarBinding registers fresh objects on every render', () => {
  let renders = 0;
  function StageConsumer() {
    renders += 1;
    if (renders > 20) throw new Error('infinite render loop');
    const [moreOpen, setMoreOpen] = useState(false);
    const bridge = useWorkspaceStreamSettingsBridge();
    return (
      <>
        <WorkspaceTabStrip
          tabs={[{ id: 'a', active: true, title: 'Editor' }]}
          onAdd={vi.fn()}
          onSelect={vi.fn()}
          onOpenMore={bridge.onToggleMore}
          moreOpen={bridge.moreOpen}
        />
        <WorkspaceToolbarBinding
          activeTitle="Editor"
          appSwitchContent={null}
          appSwitchOpen={false}
          dragHandleProps={{}}
          gestureGuide=""
          inputMode="touch"
          inputSupported
          mode="fullscreen"
          moreContent={() => null}
          moreOpen={moreOpen}
          screenshotBusy={false}
          screenshotButtonStyle={{}}
          streamStatusText="已连接"
          targetKindLabel="窗口"
          onClose={vi.fn()}
          onFullscreen={vi.fn()}
          onRequestKeyboard={vi.fn()}
          onScreenshot={vi.fn()}
          onShrink={vi.fn()}
          onToggleAppSwitch={vi.fn()}
          onToggleInputMode={vi.fn()}
          onToggleMore={() => setMoreOpen((v) => !v)}
          deviceError={false}
          onPictureAction={vi.fn()}
        />
      </>
    );
  }

  render(
    <WorkspaceControlsProvider blocked={false} onLayout={vi.fn()}>
      <StageConsumer />
    </WorkspaceControlsProvider>,
  );

  expect(renders).toBeLessThan(10);
  const menuBtn = screen.getByLabelText('工作区菜单');
  expect(menuBtn.getAttribute('aria-expanded')).toBe('false');
  fireEvent.click(menuBtn);
  expect(menuBtn.getAttribute('aria-expanded')).toBe('true');
});

it('keeps preview app labels visible even when preview canvases are ready and uses fixed rail order', () => {
  const workspaceCss = readFileSync('src/pages/workspace.css', 'utf8');
  expect(workspaceCss).not.toMatch(/\.workspace-preview\s+canvas\[data-preview-ready\]\s*\+\s*span\s*\{\s*display:\s*none/);
  expect(workspaceCss).toMatch(/\.workspace-preview-label/);
  expect(workspaceCss).toMatch(/\.workspace-promote-label/);
});
