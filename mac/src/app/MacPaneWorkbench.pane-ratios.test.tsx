// @vitest-environment jsdom
/**
 * mac-4.0.d 红测：MacPaneWorkbench drag-resize pane ratio
 *
 * 验证：
 * - desktop profile drag-resize 启用 → onPaneRatioChange 触发
 * - 模拟 pointerdown on divider + pointermove → setWorkbench 被调用
 * - 写回后 workspace state 中 pane size 改变（normalized ratio）
 * - 比例受 MIN_PANE_RATIO=0.18 / max=0.9 限制（shared resizePaneRatio 已 clamp）
 *
 * 真实流程：fireEvent.pointerDown(divider) + 模拟 pointermove 事件
 */

import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MacPaneWorkbench } from './MacPaneWorkbench';
import {
  createInitialWorkbenchState,
  openConnectionInWorkbench,
  splitActivePaneRight,
  type MacWorkbenchState,
} from './workbench';
import type { EditableHost, BridgeSettings } from '@zterm/shared';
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

beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 1000, 600));
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('MacPaneWorkbench pane ratio (drag-resize)', () => {
  it('desktop profile drag-resize 启用：divider 存在且可触发 pointerdown', () => {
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
    const divider = container.querySelector('[role="separator"]') as HTMLElement | null;
    expect(divider).toBeTruthy();
    // pointerdown 不应抛错
    fireEvent.pointerDown(divider!, { clientX: 100, clientY: 200, button: 0 });
  });

  it('drag-resize in tree mode fires onPaneRatioChange', () => {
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
    const divider = container.querySelector('[role="separator"]') as HTMLElement | null;
    expect(divider).toBeTruthy();
    fireEvent.pointerDown(divider!, { pointerId: 1, clientX: 500, clientY: 200, button: 0 });
    fireEvent.pointerMove(divider!, { pointerId: 1, clientX: 350, clientY: 200 });
    fireEvent.pointerUp(divider!, { pointerId: 1, clientX: 350, clientY: 200 });
    expect(setWorkbench).toHaveBeenCalled();
  });

  it('drag-resize 后 pane size 变化（模拟 setWorkbench 真的接 updater）', () => {
    let workbench: MacWorkbenchState = createInitialWorkbenchState();
    workbench = openConnectionInWorkbench(workbench, makeTarget('a'));
    workbench = splitActivePaneRight(workbench);
    let finalWorkbench: MacWorkbenchState = workbench;
    const setWorkbench = (updater: any) => {
      if (typeof updater === 'function') {
        finalWorkbench = updater(finalWorkbench);
      } else {
        finalWorkbench = updater;
      }
    };
    const { container } = render(
      <MacPaneWorkbench
        workbench={workbench}
        setWorkbench={setWorkbench as any}
        hosts={[]}
        platform="desktop"
        splitVisible
        runtimeRegistry={makeRuntimeRegistryStub()}
        bridgeSettings={makeBridgeSettings()}
      />,
    );
    const divider = container.querySelector('[role="separator"]') as HTMLElement | null;
    fireEvent.pointerDown(divider!, { pointerId: 1, clientX: 500, clientY: 200, button: 0 });
    fireEvent.pointerMove(divider!, { pointerId: 1, clientX: 350, clientY: 200 });
    fireEvent.pointerUp(divider!, { pointerId: 1, clientX: 350, clientY: 200 });
    // Shared stage emits the split identity; only the tree ratio changes.
    expect(finalWorkbench.paneTreeRoot?.type).toBe('split');
    if (finalWorkbench.paneTreeRoot?.type !== 'split') throw new Error('Expected split tree');
    expect(finalWorkbench.paneTreeRoot.ratio).toBeCloseTo(0.35, 1);
    expect(finalWorkbench.workspace).toBe(workbench.workspace);
  });
});
