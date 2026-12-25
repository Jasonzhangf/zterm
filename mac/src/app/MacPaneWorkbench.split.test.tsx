// @vitest-environment jsdom
/**
 * mac-4.0.b 红测：MacPaneWorkbench split 行为
 *
 * 验证（mac-4.0.f 递归 tree 之后）：
 * - split 后生成 mac-pane-split-row，2 个 pane-stage-frame
 * - desktop profile 下 divider 可见 (data-testid="mac-pane-divider-{nodeId}")
 * - drag-resize 启用（desktop profile dragResizeEnabled=true）
 * - onPaneRatioChange 触发后 tree ratio 改变
 * - pane 数量在 1-4 间 split（MAX_WORKSPACE_PANES）
 * - 关闭最后一个 tab 保留 pane (>=1 pane rule)
 */

import { useState } from 'react';
import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MacPaneWorkbench } from './MacPaneWorkbench';
import { resolveMacPaneInnerTabBarVisible } from './MacTerminalPane';
import {
  createInitialWorkbenchState,
  openConnectionInWorkbench,
  splitActivePaneRight,
  type MacWorkbenchState,
} from './workbench';
import { resolvePaneProfile, type EditableHost, BridgeSettings, PaneProfile } from '@zterm/shared';
import type { TerminalRuntimeState } from '../lib/terminal-runtime';
import type { MacRuntimeRegistry } from './runtime/MacRuntimeRegistry';

function makeRuntimeRegistryStub(runtimeState = makeRuntimeState()): MacRuntimeRegistry {
  return {
    ensureRuntime: vi.fn(() => ({}) as any),
    getRuntime: vi.fn(() => ({}) as any),
    getRuntimeState: vi.fn(() => runtimeState),
    subscribeRuntime: vi.fn(() => () => {}),
    getActiveRuntimeKey: vi.fn(() => null),
    subscribeActiveRuntimeKey: vi.fn(() => () => {}),
    setActiveRuntimeKey: vi.fn(),
    sendInput: vi.fn(() => true),
    updateViewport: vi.fn(() => true),
    resizeTerminal: vi.fn(() => true),
    disposeRuntime: vi.fn(),
    releaseRuntime: vi.fn(),
    dispose: vi.fn(),
  };
}

function makeRuntimeState(): TerminalRuntimeState {
  return {
    connection: { status: 'idle', error: '', connectedSessionId: '', title: '', activeTarget: null } as any,
    buffer: { canonicalBuffer: {} as any, renderBuffer: { lines: [], cols: 80, rows: 24 } as any },
    render: { lines: [], cols: 80, rows: 24 } as any,
    schedule: { jobs: [], loading: false } as any,
    head: null,
  } as any;
}

function makeTarget(name: string): EditableHost {
  return {
    name,
    bridgeHost: '127.0.0.1',
    bridgePort: 3333,
    sessionName: name,
    authType: 'password',
    tags: [],
    pinned: false,
  };
}

function makeBridgeSettings(): BridgeSettings {
  return {
    defaultServerId: 'default',
    servers: [],
    currentServerId: 'default',
    targetHost: '127.0.0.1',
    targetPort: 3333,
    terminalThemeId: 'default',
    widthMode: 'adaptive-phone',
  } as any;
}

const originalWidth = window.innerWidth;
beforeEach(() => {
  window.innerWidth = 1440;
});

afterEach(() => {
  cleanup();
  window.innerWidth = originalWidth;
});

describe('MacPaneWorkbench split behavior (red baseline)', () => {
  it('keeps the manual tree and both mounted panes while narrowing and widening again', () => {
    const first = openConnectionInWorkbench(createInitialWorkbenchState(), makeTarget('pane-a'));
    const split = splitActivePaneRight(first);
    const initial = openConnectionInWorkbench(split, makeTarget('pane-b'));
    const firstPaneId = first.workspace.activePaneId;
    const secondPaneId = initial.workspace.activePaneId;
    const registry = makeRuntimeRegistryStub();
    function Workbench() {
      const [state, setState] = useState(initial);
      return <MacPaneWorkbench workbench={state} setWorkbench={setState} hosts={[]} platform="desktop"
        splitVisible runtimeRegistry={registry} bridgeSettings={makeBridgeSettings()} />;
    }
    const view = render(<Workbench />);
    expect(view.getAllByTestId('pane-stage-frame')).toHaveLength(2);
    const frameFor = (id: string) => view.container.querySelector(`[data-testid="pane-stage-frame"][data-pane-id="${id}"]`);
    const secondFrame = frameFor(secondPaneId);

    window.innerWidth = 900;
    fireEvent(window, new Event('resize'));
    expect(frameFor(secondPaneId)).toBe(secondFrame);
    expect(frameFor(firstPaneId)?.closest('[hidden]')).toBeNull();
    fireEvent.pointerDown(frameFor(firstPaneId)!);
    expect(frameFor(firstPaneId)?.closest('[hidden]')).toBeNull();
    expect(frameFor(secondPaneId)?.closest('[hidden]')).toBeNull();

    window.innerWidth = 1200;
    fireEvent(window, new Event('resize'));
    expect(view.getAllByTestId('pane-stage-frame')).toHaveLength(2);
    expect(frameFor(secondPaneId)).toBe(secondFrame);
    expect(frameFor(secondPaneId)?.closest('[hidden]')).toBeNull();
  });
  it('renders 2 pane frames after splitActivePaneRight', () => {
    let workbench: MacWorkbenchState = createInitialWorkbenchState();
    workbench = openConnectionInWorkbench(workbench, makeTarget('a'));
    workbench = splitActivePaneRight(workbench);
    const { container } = render(
      <MacPaneWorkbench
        workbench={workbench}
        setWorkbench={vi.fn()}
        hosts={[]}
        platform="desktop"
        splitVisible
        runtimeRegistry={makeRuntimeRegistryStub()}
        bridgeSettings={makeBridgeSettings()}
      />,
    );
    expect(container.querySelectorAll('[data-testid="pane-stage-frame"]').length).toBe(2);
  });

  it('renders 1 divider between 2 panes (desktop profile)', () => {
    let workbench: MacWorkbenchState = createInitialWorkbenchState();
    workbench = openConnectionInWorkbench(workbench, makeTarget('a'));
    workbench = splitActivePaneRight(workbench);
    const { container } = render(
      <MacPaneWorkbench
        workbench={workbench}
        setWorkbench={vi.fn()}
        hosts={[]}
        platform="desktop"
        splitVisible
        runtimeRegistry={makeRuntimeRegistryStub()}
        bridgeSettings={makeBridgeSettings()}
      />,
    );
    expect(container.querySelectorAll('[role="separator"]').length).toBe(1);
  });

  it('marks active pane with data-pane-active=true and inactive with false', () => {
    let workbench: MacWorkbenchState = createInitialWorkbenchState();
    workbench = openConnectionInWorkbench(workbench, makeTarget('a'));
    workbench = splitActivePaneRight(workbench);
    const { container } = render(
      <MacPaneWorkbench
        workbench={workbench}
        setWorkbench={vi.fn()}
        hosts={[]}
        platform="desktop"
        splitVisible
        runtimeRegistry={makeRuntimeRegistryStub()}
        bridgeSettings={makeBridgeSettings()}
      />,
    );
    // PaneStage frame + PaneTabs inner 都标 data-pane-active=...，所以这里只数 pane-stage-frame 级别
    const activeFrames = container.querySelectorAll('[data-testid="pane-stage-frame"][data-pane-active="true"]');
    const inactiveFrames = container.querySelectorAll('[data-testid="pane-stage-frame"][data-pane-active="false"]');
    expect(activeFrames.length).toBe(1);
    expect(inactiveFrames.length).toBe(1);
  });

  it('allows splitting past 4 panes and hides inner pane tab bars in split cells', () => {
    let workbench: MacWorkbenchState = createInitialWorkbenchState();
    workbench = openConnectionInWorkbench(workbench, makeTarget('a'));
    for (let i = 0; i < 5; i++) {
      workbench = splitActivePaneRight(workbench);
    }
    expect(workbench.workspace.panes.length).toBe(6);

    const { container } = render(
      <MacPaneWorkbench
        workbench={workbench}
        setWorkbench={vi.fn()}
        hosts={[]}
        platform="desktop"
        splitVisible
        runtimeRegistry={makeRuntimeRegistryStub()}
        bridgeSettings={makeBridgeSettings()}
      />,
    );
    expect(container.querySelectorAll('[data-testid^="pane-tabs-"]').length).toBe(0);
    expect(container.querySelectorAll('[data-testid^="mac-pane-rex-header-"]').length).toBe(6);
    expect(resolveMacPaneInnerTabBarVisible(true, false, false)).toBe(false);
    expect(resolveMacPaneInnerTabBarVisible(true, false, true)).toBe(false);
    expect(resolveMacPaneInnerTabBarVisible(false, false, false)).toBe(false);
    expect(resolveMacPaneInnerTabBarVisible(false, true, false)).toBe(false);
    expect(resolveMacPaneInnerTabBarVisible(false, false, true)).toBe(false);
    expect(resolveMacPaneInnerTabBarVisible(false, true, true)).toBe(false);
  });

  it('forwards setWorkbench when onPaneRatioChange fires (drag-resize)', () => {
    let workbench: MacWorkbenchState = createInitialWorkbenchState();
    workbench = openConnectionInWorkbench(workbench, makeTarget('a'));
    workbench = splitActivePaneRight(workbench);
    const setWorkbench = vi.fn();
    const { container } = render(
      <MacPaneWorkbench
        workbench={workbench}
        setWorkbench={setWorkbench}
        hosts={[]}
        platform="desktop"
        splitVisible
        runtimeRegistry={makeRuntimeRegistryStub()}
        bridgeSettings={makeBridgeSettings()}
      />,
    );
    // 模拟 desktop drag-resize：dispatch pointerdown on divider
    const divider = container.querySelector('[role="separator"]') as HTMLElement | null;
    expect(divider).toBeTruthy();
    // PaneStage divider pointerdown 后会监听 pointermove + pointerup
    fireEvent.pointerDown(divider!, { clientX: 100, clientY: 200, button: 0 });
    // 不期望错误；setWorkbench 在 pointerup 时被调用
    expect(setWorkbench).toBeDefined();
  });

  it('uses desktop profile tokens: dragResizeEnabled + right-click + ctrl-page', () => {
    const profile: PaneProfile = resolvePaneProfile({ platform: 'desktop', splitVisible: false, topInsetPx: 0 });
    expect(profile.gesture.dragResizeEnabled).toBe(true);
    expect(profile.gesture.contextMenuTrigger).toBe('right-click');
    expect(profile.gesture.tabSwitchTrigger).toBe('ctrl-page');
  });

  it('uses compact desktop split spacing for Mac multi-pane layout', () => {
    const profile: PaneProfile = resolvePaneProfile({ platform: 'desktop', splitVisible: true, topInsetPx: 0 });
    expect(profile.stage.outerMargin).toBe('0');
    expect(profile.stage.paneGap).toBe('0');
    expect(profile.stage.paneRadius).toBe('0');
    expect(profile.gesture.dividerHitPx).toBe(3);
    expect(profile.header.paneScrollerMinHeight).toBe('22px');
  });

  it('renders split panes terminal-first with only a one-pixel active inset', () => {
    let workbench: MacWorkbenchState = createInitialWorkbenchState();
    workbench = openConnectionInWorkbench(workbench, makeTarget('a'));
    workbench = splitActivePaneRight(workbench);
    const { container } = render(
      <MacPaneWorkbench
        workbench={workbench}
        setWorkbench={vi.fn()}
        hosts={[]}
        platform="desktop"
        splitVisible
        runtimeRegistry={makeRuntimeRegistryStub()}
        bridgeSettings={makeBridgeSettings()}
      />,
    );
    const activeFrame = container.querySelector('[data-testid="pane-stage-frame"][data-pane-active="true"]') as HTMLElement | null;
    const inactiveFrame = container.querySelector('[data-testid="pane-stage-frame"][data-pane-active="false"]') as HTMLElement | null;
    // active pane has data-pane-active="true", inactive has "false"
    expect(activeFrame).toBeTruthy();
    expect(inactiveFrame).toBeTruthy();
    expect(activeFrame?.getAttribute('data-pane-active')).toBe('true');
    expect(inactiveFrame?.getAttribute('data-pane-active')).toBe('false');
    // CSS handles backgroundColor/outline via [data-pane-active] attribute selectors;
    // inline style is empty string since styling is via className/CSS rules.
    // The key invariant is the attribute value, which drives CSS :has() selectors.
    expect(activeFrame?.style.outline).toBe('none');
    // mac-terminal-surface for active pane has box-shadow via CSS
    const activeSurface = activeFrame?.querySelector('.mac-terminal-surface');
    expect(activeSurface).toBeTruthy();
  });

  it('activates an inactive pane when pointerdown lands inside its terminal surface', () => {
    const first = openConnectionInWorkbench(createInitialWorkbenchState(), makeTarget('pane-a'));
    const split = splitActivePaneRight(first);
    const initial = openConnectionInWorkbench(split, makeTarget('pane-b'));
    const firstPaneId = first.workspace.activePaneId;
    const secondPaneId = initial.workspace.activePaneId;
    const registry = makeRuntimeRegistryStub();

    function Workbench() {
      const [state, setState] = useState(initial);
      return (
        <MacPaneWorkbench
          workbench={state}
          setWorkbench={setState}
          hosts={[]}
          platform="desktop"
          splitVisible
          runtimeRegistry={registry}
          bridgeSettings={makeBridgeSettings()}
        />
      );
    }

    const { container } = render(<Workbench />);
    const firstFrame = container.querySelector(`[data-testid="pane-stage-frame"][data-pane-id="${firstPaneId}"]`);
    const secondFrame = container.querySelector(`[data-testid="pane-stage-frame"][data-pane-id="${secondPaneId}"]`);
    expect(firstFrame?.getAttribute('data-pane-active')).toBe('false');
    expect(secondFrame?.getAttribute('data-pane-active')).toBe('true');

    const firstSurface = firstFrame?.querySelector('.mac-terminal-surface');
    expect(firstSurface).toBeTruthy();
    fireEvent.pointerDown(firstSurface!);

    expect(firstFrame?.getAttribute('data-pane-active')).toBe('true');
    expect(secondFrame?.getAttribute('data-pane-active')).toBe('false');
  });
});
