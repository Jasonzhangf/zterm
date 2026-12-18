// @vitest-environment jsdom
import { useState } from 'react';
import { cleanup, fireEvent, render, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MacPaneWorkbench } from './MacPaneWorkbench';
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
}: {
  initial: MacWorkbenchState;
  windowFullScreen?: boolean;
  onSetWindowFullScreen?: (fullScreen: boolean) => void;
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
    fireEvent.click(view.getByTestId(`mac-narrow-pane-${initial.workspace.panes[0].id}`));
    expect(frames[0]).toHaveAttribute('data-pane-active', 'true');
    vi.stubGlobal('innerWidth', 1280);
    fireEvent.resize(window);
    frames.forEach((frame, i) => expect(view.getAllByTestId('pane-stage-frame')[i]).toBe(frame));
  });

  it('switches a zoomed pane, returns to the previous pane and retains the draft and tree', () => {
    const initial = nestedWorkspace();
    const view = render(<Harness initial={initial} />);
    const [first, second] = initial.workspace.panes;
    const firstFrame = view.getAllByTestId('pane-stage-frame')[0];
    const draft = within(firstFrame).getByRole('textbox');
    fireEvent.change(draft, { target: { value: 'https://draft.example' } });
    fireEvent.click(within(firstFrame).getByRole('button', { name: '放大面板' }));
    const panes = within(view.getByRole('navigation', { name: 'Workspace panes' }));
    const a = panes.getByTestId(`mac-narrow-pane-${first.id}`);
    const b = panes.getByTestId(`mac-narrow-pane-${second.id}`);
    expect(a).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(b);
    expect(b).toHaveAttribute('aria-pressed', 'true');
    expect(latestProps().zoomedPaneId).toBeNull();
    fireEvent.click(b);
    expect(a).toHaveAttribute('aria-pressed', 'true');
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

  it('zooms and restores from pane chrome and Escape without replacing content or changing the tree', () => {
    const initial = nestedWorkspace();
    const tree = initial.paneTreeRoot;
    const view = render(<Harness initial={initial} />);
    const paneId = initial.workspace.panes[0].id;
    const header = view.getByTestId(`mac-pane-rex-header-${paneId}`);
    const frames = Array.from(view.container.querySelectorAll('[data-testid="pane-stage-frame"]'));
    const webInput = view.container.querySelector('input');
    fireEvent.click(within(header).getByRole('button', { name: '放大面板' }));
    expect(latestProps()?.zoomedPaneId).toBe(paneId);
    expect(latestProps()?.splitTree).toBe(tree);
    expect(Array.from(view.container.querySelectorAll('[data-testid="pane-stage-frame"]'))).toEqual(frames);
    expect(view.container.querySelector('input')).toBe(webInput);
    expect(frames[0]).toBeVisible();
    expect(frames[1]).not.toBeVisible();
    expect(frames[2]).not.toBeVisible();
    fireEvent.click(within(header).getByRole('button', { name: '还原面板' }));
    expect(latestProps()?.zoomedPaneId).toBeNull();
    fireEvent.click(within(header).getByRole('button', { name: '放大面板' }));
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(latestProps()?.zoomedPaneId).toBeNull();
    expect(latestProps()?.splitTree).toBe(tree);
    frames.forEach(frame => expect(frame).toBeVisible());
  });

  it('exits zoom when the zoom target closes and retains the remaining tree', () => {
    const initial = nestedWorkspace();
    const view = render(<Harness initial={initial} />);
    const pane = initial.workspace.panes[0];
    fireEvent.click(within(view.getByTestId(`mac-pane-rex-header-${pane.id}`)).getByRole('button', { name: '放大面板' }));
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
});
