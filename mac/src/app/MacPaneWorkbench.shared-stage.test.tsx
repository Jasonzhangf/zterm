// @vitest-environment jsdom
import { useState } from 'react';
import { cleanup, fireEvent, render, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MacPaneWorkbench, resolveMacSmallAppPanelStyle } from './MacPaneWorkbench';
import { createMacRuntimeRegistry } from './runtime/MacRuntimeRegistry';
import { createInitialWorkbenchState, createWebTab, setPaneContentTab, splitPaneInDirection, type MacWorkbenchState } from './workbench';

const observedStage = vi.hoisted(() => vi.fn());
vi.mock('@zterm/shared', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@zterm/shared')>();
  return { ...actual, PaneStage: (props: Parameters<typeof actual.PaneStage>[0]) => {
    observedStage(props);
    return <actual.PaneStage {...props} />;
  } };
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); observedStage.mockClear(); });

function nestedWorkspace() {
  let state = createInitialWorkbenchState();
  const first = state.workspace.panes[0].id;
  state = setPaneContentTab(state, first, createWebTab('https://a.example', 'A'));
  state = splitPaneInDirection(state, first, 'right', createWebTab('https://b.example', 'B'));
  state = splitPaneInDirection(state, state.workspace.activePaneId, 'down', createWebTab('https://c.example', 'C'));
  return state;
}
function Harness({
  initial,
  windowFullScreen = false,
  onSetWindowFullScreen,
  onFloatPane,
}: {
  initial: MacWorkbenchState;
  windowFullScreen?: boolean;
  onSetWindowFullScreen?: (fullScreen: boolean) => void;
  onFloatPane?: (...args: any[]) => void;
}) {
  const [state, setState] = useState(initial);
  const [registry] = useState(() => createMacRuntimeRegistry());
  return (
    <MacPaneWorkbench
      workbench={state}
      setWorkbench={setState}
      hosts={[]}
      platform="desktop"
      splitVisible
      runtimeRegistry={registry}
      onFloatPane={onFloatPane}
      bridgeSettings={{ defaultBridgePort: 3333, relayServerUrl: '', relayToken: '' } as any}
      windowFullScreen={windowFullScreen}
      onSetWindowFullScreen={onSetWindowFullScreen}
    />
  );
}
function latestProps() { return observedStage.mock.lastCall?.[0]; }

describe('Mac public workbench shared stage consumer', () => {
  it('keeps legacy pane content mounted when the available width changes', () => {
    vi.stubGlobal('innerWidth', 320);
    const initial = { ...nestedWorkspace(), paneTreeRoot: undefined };
    const view = render(<Harness initial={initial} />);
    const frames = view.getAllByTestId('pane-stage-frame');
    expect(frames).toHaveLength(initial.workspace.panes.length);
    fireEvent.pointerDown(frames[0]!);
    expect(frames[0]).toHaveAttribute('data-pane-active', 'true');
    vi.stubGlobal('innerWidth', 1280);
    fireEvent.resize(window);
    frames.forEach((frame, i) => expect(view.getAllByTestId('pane-stage-frame')[i]).toBe(frame));
  });

  it('does not render pane zoom button while keeping float and fullscreen controls and draft state', () => {
    const initial = nestedWorkspace();
    const [first] = initial.workspace.panes;
    const view = render(<Harness initial={initial} onFloatPane={vi.fn()} />);
    const firstFrame = view.getAllByTestId('pane-stage-frame')[0];
    const draft = within(firstFrame).getByRole('textbox');
    fireEvent.change(draft, { target: { value: 'https://draft.example' } });
    expect(within(firstFrame).queryByRole('button', { name: '放大面板' })).toBeNull();
    expect(view.queryByTestId(`mac-pane-zoom-${first.id}`)).toBeNull();
    expect(view.getByTestId(`mac-pane-float-${first.id}`)).toBeTruthy();
    expect(view.getByTestId(`mac-pane-fullscreen-${first.id}`)).toBeTruthy();
    expect(latestProps().splitTree).toBe(initial.paneTreeRoot);
    expect(within(view.getAllByTestId('pane-stage-frame')[0]).getByRole('textbox')).toBe(draft);
    expect(draft).toHaveValue('https://draft.example');
  });

  it('hands the complete nested tree and all slots to shared stage even at narrow widths', () => {
    vi.stubGlobal('innerWidth', 320);
    const initial = nestedWorkspace();
    const view = render(<Harness initial={initial} />);
    expect(latestProps()?.splitTree).toBe(initial.paneTreeRoot);
    expect(latestProps()?.slots.map((slot: { id: string }) => slot.id)).toEqual(initial.workspace.panes.map(pane => pane.id));
    expect(latestProps()?.splitVisible).toBe(true);
    expect(latestProps()?.onSplitResize).toBeTypeOf('function');
    expect(view.container.querySelectorAll('[data-testid="pane-stage-frame"]')).toHaveLength(3);
  });

  it('exits single-pane fullscreen when the fullscreen target closes and retains the remaining tree', () => {
    const initial = nestedWorkspace();
    const view = render(<Harness initial={initial} onSetWindowFullScreen={vi.fn()} />);
    const pane = initial.workspace.panes[0];
    fireEvent.click(view.getByTestId(`mac-pane-fullscreen-${pane.id}`));
    expect(latestProps()?.zoomedPaneId).toBe(pane.id);
    fireEvent.click(view.getByTestId(`mac-pane-close-${pane.id}`));
    expect(latestProps()?.zoomedPaneId).toBeNull();
    expect(latestProps()?.slots).toHaveLength(2);
    expect(latestProps()?.slots.some((slot: { id: string }) => slot.id === pane.id)).toBe(false);
    expect(view.container.querySelectorAll('[data-testid="pane-stage-frame"]')).toHaveLength(2);
  });

  it('routes shared split resize to only that split while retaining pane and tab identities', () => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 1000, 600));
    const initial = nestedWorkspace();
    const view = render(<Harness initial={initial} />);
    const root = initial.paneTreeRoot!;
    expect(root.type).toBe('split');
    if (root.type !== 'split') throw new Error('Expected nested split');
    const divider = view.container.querySelector('[role="separator"][aria-orientation="vertical"]')!;
    expect(divider).toBeTruthy();
    fireEvent.keyDown(divider, { key: 'ArrowRight' });
    const next = latestProps()?.splitTree;
    expect(next.ratio).toBeGreaterThan(root.ratio);
    expect(next.second).toBe(root.second);
    expect(latestProps()?.slots.map((slot: { tabIds: string[] }) => slot.tabIds)).toEqual(initial.workspace.panes.map(pane => pane.tabs.map(tab => tab.id)));
  });

  it('toggles single-pane native fullscreen in split view and restores split on exit or Escape', () => {
    const initial = nestedWorkspace();
    const targetPane = initial.workspace.panes[1]!;
    const setFullScreen = vi.fn();
    const view = render(<Harness initial={initial} onSetWindowFullScreen={setFullScreen} />);
    const frames = Array.from(view.container.querySelectorAll('[data-testid="pane-stage-frame"]'));

    fireEvent.click(view.getByTestId(`mac-pane-fullscreen-${targetPane.id}`));
    expect(setFullScreen).toHaveBeenLastCalledWith(true);
    expect(latestProps()?.zoomedPaneId).toBe(targetPane.id);
    expect(frames[1]).toBeVisible();
    expect(frames[0]).not.toBeVisible();
    expect(frames[2]).not.toBeVisible();

    fireEvent.click(view.getByTestId(`mac-pane-fullscreen-${targetPane.id}`));
    expect(setFullScreen).toHaveBeenLastCalledWith(false);
    expect(latestProps()?.zoomedPaneId).toBeNull();
    frames.forEach((f) => expect(f).toBeVisible());

    fireEvent.click(view.getByTestId(`mac-pane-fullscreen-${targetPane.id}`));
    expect(latestProps()?.zoomedPaneId).toBe(targetPane.id);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(setFullScreen).toHaveBeenLastCalledWith(false);
    expect(latestProps()?.zoomedPaneId).toBeNull();
  });

  it('reveals top + add-window bar on pinch-in and opens 3-question flow for docked and floating adds', () => {
    const hostA = {
      id: 'h-a',
      createdAt: 1,
      name: 'Mac Studio',
      bridgeHost: '192.168.0.10',
      bridgePort: 3333,
      sessionName: 'main',
      authType: 'token' as const,
      hostPlatform: 'darwin',
      tags: ['online'],
      pinned: false,
    };
    const onSplitAndBind = vi.fn();
    const onOpenFloating = vi.fn();
    const initial = createInitialWorkbenchState();
    const firstPaneId = initial.workspace.panes[0]!.id;
    const Wrapped = () => {
      const [state, setState] = useState(initial);
      const [registry] = useState(() => createMacRuntimeRegistry());
      return (
        <MacPaneWorkbench
          workbench={state}
          setWorkbench={setState}
          hosts={[hostA]}
          platform="desktop"
          splitVisible={false}
          runtimeRegistry={registry}
          bridgeSettings={{ defaultBridgePort: 3333, relayServerUrl: '', relayToken: '' } as any}
          onSplitAndBindPaneHost={onSplitAndBind}
          onOpenHostInFloatingWindow={onOpenFloating}
        />
      );
    };
    const view = render(<Wrapped />);
    const surface = view.getByTestId('mac-pane-workbench-surface');
    expect(view.queryByTestId('mac-stage-pinch-add-bar')).toBeNull();

    fireEvent.wheel(surface, { ctrlKey: true, deltaY: 30 });
    expect(view.getByTestId('mac-stage-pinch-add-bar')).toBeTruthy();
    expect(view.getByTestId('mac-stage-layout-mode-pill').textContent).toContain('单窗口');

    // Add docked window -> calls onSplitAndBindPaneHost without removing first pane.
    fireEvent.click(view.getByTestId('mac-stage-pinch-add-button'));
    expect(view.getByTestId('mac-add-window-popover')).toBeTruthy();
    fireEvent.click(view.getByTestId('mac-add-window-target-app'));
    expect(onSplitAndBind).toHaveBeenCalledWith(firstPaneId, hostA, 'stream:standalone');

    // Re-open, toggle floating ON -> calls onOpenHostInFloatingWindow.
    fireEvent.click(view.getByTestId('mac-stage-pinch-add-button'));
    fireEvent.click(view.getByTestId('mac-add-window-floating-toggle'));
    fireEvent.click(view.getByTestId('mac-add-window-target-app'));
    expect(onOpenFloating).toHaveBeenCalledWith(hostA, 'stream:standalone');

    // Bar stays open until user clicks Done (supports repeated adds).
    expect(view.getByTestId('mac-stage-pinch-add-bar')).toBeTruthy();
    fireEvent.click(view.getByTestId('mac-stage-pinch-add-done'));
    expect(view.queryByTestId('mac-stage-pinch-add-bar')).toBeNull();
  });

  it('caps small app pane container to natural logical dimensions when isSmallAppTarget and actual mode', () => {
    expect(resolveMacSmallAppPanelStyle(
      { width: 480, height: 640, isSmallAppTarget: true, appScaleMode: 'actual' },
      { paneFullscreen: false, isFloatingWindow: false },
    )).toEqual({
      width: 'min(100%, 480px)',
      height: 'min(100%, 676px)',
      maxWidth: 480,
      maxHeight: 676,
    });
    expect(resolveMacSmallAppPanelStyle(
      { width: 480, height: 640, isSmallAppTarget: true, appScaleMode: 'fit' },
      { paneFullscreen: false, isFloatingWindow: false },
    )).toBeNull();
    expect(resolveMacSmallAppPanelStyle(
      { width: 480, height: 640, isSmallAppTarget: true, appScaleMode: 'actual' },
      { paneFullscreen: true, isFloatingWindow: false },
    )).toBeNull();
    expect(resolveMacSmallAppPanelStyle(
      { width: 1920, height: 1080, isSmallAppTarget: false, appScaleMode: 'actual' },
      { paneFullscreen: false, isFloatingWindow: false },
    )).toBeNull();
  });
});
