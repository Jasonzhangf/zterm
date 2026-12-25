// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { saveWorkspaceLayout } from '../lib/workspace-persistence';
import { setQuadLayout } from '../lib/workspace-split-tree';
import { WorkspaceLayoutEditor } from './WorkspaceLayoutEditor';

const one = { activePaneId: 'a', panes: [{ id: 'a', size: 1, activeTabId: 't',
  tabs: [{ id: 't', sessionId: 't', content: { kind: 'stream' as const, connectionRef: 'Mac', targetRef: 'app:3', title: '编辑器' } }] }] };
const quad = setQuadLayout(one, 'left');
const empty = (id: string) => ({ id, size: 0.25, activeTabId: '', tabs: [] });
const fourth = { id: 'four', size: 0.25, activeTabId: 's', tabs: [{ id: 's', sessionId: 'terminal' }] };
const draft = { ...quad, panes: [...quad.panes, empty('two'), empty('three'), fourth] };
const props = () => ({ layout: draft, onChange: vi.fn(), onChoose: vi.fn(), onCancel: vi.fn(), onApply: vi.fn(), onLoad: vi.fn() });
const button = (name: string) => screen.getByRole('button', { name });
it.each(['committing', 'withdrawing'] as const)('prevents a false cancellation during %s', phase => {
  const handlers = props();
  render(<WorkspaceLayoutEditor {...handlers} phase={phase} />);
  fireEvent.click(button('取消'));
  expect(handlers.onCancel).not.toHaveBeenCalled();
  expect(screen.getByText(phase === 'committing' ? /无法撤销/ : /正在撤销/)).toBeTruthy();
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it('edits occupied slots without empty placeholders, switching active focus, or applying prematurely', () => {
  const handlers = props();
  const { rerender } = render(<WorkspaceLayoutEditor {...handlers} />);
  expect(screen.queryByRole('button', { name: /添加到第/ })).toBeNull();
  fireEvent.click(screen.getByTestId('workspace-layout-batch-add'));
  expect(handlers.onChoose).toHaveBeenCalledWith('__append__', { multiSelect: true });
  expect(handlers.onChange).not.toHaveBeenCalled();
  fireEvent.click(button('将第 4 格设为主位'));
  const promoted = handlers.onChange.mock.calls[0]![0];
  expect(promoted).toEqual({ ...draft, activePaneId: 'four' });
  rerender(<WorkspaceLayoutEditor {...handlers} layout={promoted} />);
  fireEvent.click(button('上缩下主'));
  expect(handlers.onChange).toHaveBeenLastCalledWith({ ...promoted, quadLayout: 'bottom' });
  fireEvent.click(button('单屏'));
  expect(handlers.onChange).toHaveBeenLastCalledWith({ ...promoted, quadLayout: undefined });
  fireEvent.click(button('移除第 1 格'));
  const removed = handlers.onChange.mock.calls.at(-1)![0];
  expect(removed.panes.map((pane: typeof fourth) => pane.activeTabId)).toEqual(['s']);
  expect(removed.activePaneId).toBe('four');
  expect(handlers.onApply).not.toHaveBeenCalled();
  fireEvent.click(button('取消'));
  expect(handlers.onCancel).toHaveBeenCalledOnce();
});

it('shows only a single slot card in single-screen mode and retains single-slot apply note when multiple entries are assigned', () => {
  const handlers = props();
  const single = { ...draft, quadLayout: undefined, activePaneId: 'four' };
  render(<WorkspaceLayoutEditor {...handlers} layout={single} />);
  expect(screen.getAllByRole('article')).toHaveLength(1);
  expect(screen.getByRole('article', { name: '第 4 格' })).toBeTruthy();
  expect(screen.queryByRole('article', { name: '第 1 格' })).toBeNull();
  expect(screen.queryByRole('button', { name: /设为主位/ })).toBeNull();
  expect(screen.getByRole('status').textContent).toMatch(/已选择 2 项.*自动适应/);
  fireEvent.click(button('上缩下主'));
  expect(handlers.onChange).toHaveBeenCalledWith({ ...single, quadLayout: 'bottom' });
  expect(handlers.onApply).not.toHaveBeenCalled();
  fireEvent.click(button('仅应用第 4 格'));
  expect(handlers.onApply).toHaveBeenCalledOnce();
});

it('shows quad flip toggle only when mode is auto', () => {
  const handlers = props();
  const autoDraft = { ...draft, quadLayout: 'auto' as const, quadFlip: false };
  const { rerender } = render(<WorkspaceLayoutEditor {...handlers} layout={autoDraft} />);
  const flipBtn = screen.getByTestId('workspace-layout-quad-flip');
  fireEvent.click(flipBtn);
  expect(handlers.onChange).toHaveBeenCalledWith({ ...autoDraft, quadFlip: true });
  rerender(<WorkspaceLayoutEditor {...handlers} layout={{ ...draft, quadLayout: 'left' }} />);
  expect(screen.queryByTestId('workspace-layout-quad-flip')).toBeNull();
});

it('only shows the selected slot and picker while editing its source', () => {
  render(<WorkspaceLayoutEditor {...props()} picker={<div>选择主机</div>} editingPaneId="a" />);
  expect(screen.getByRole('heading', { name: '第 1 格' })).toBeTruthy();
  expect(screen.getByText(/编辑器/)).toBeTruthy();
  expect(screen.getByText('选择主机')).toBeTruthy();
  expect(screen.queryByText('布局库')).toBeNull();
  expect(screen.queryByRole('textbox', { name: '布局名称' })).toBeNull();
  expect(screen.queryByText('应用')).toBeNull();
  expect(screen.queryByText('terminal')).toBeNull();
});

it('shows 选择内容 instead of 第 undefined 格 when appending a new pane without multi-select', () => {
  render(<WorkspaceLayoutEditor {...props()} picker={<div>选择主机</div>} editingPaneId="__append__" />);
  expect(screen.getByRole('heading', { name: '选择内容' })).toBeTruthy();
  expect(screen.queryByText(/undefined/)).toBeNull();
});

it('allows cancellation but blocks repeat edits or apply while awaiting a result', () => {
  const handlers = props();
  const { rerender } = render(<WorkspaceLayoutEditor {...handlers} phase="pending" />);
  fireEvent.click(screen.getByTestId('workspace-layout-batch-add'));
  fireEvent.click(button('应用中…'));
  fireEvent.click(button('取消'));
  expect(handlers.onCancel).toHaveBeenCalledOnce();
  expect(handlers.onApply).not.toHaveBeenCalled();
  expect(handlers.onChoose).not.toHaveBeenCalled();
  rerender(<WorkspaceLayoutEditor {...handlers} error="第 2 格所在主机不可用" />);
  expect(screen.getByRole('alert').textContent).toContain('第 2 格');
  fireEvent.click(button('重新应用'));
  expect(handlers.onApply).toHaveBeenCalledOnce();
});

it('applies the original saved layout by name in one tap and blocks re-entry during application', () => {
  const data = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => data.set(key, value), removeItem: (key: string) => data.delete(key) });
  saveWorkspaceLayout('单窗', one);
  const handlers = props();
  const view = render(<WorkspaceLayoutEditor {...handlers} />);
  expect(button('保存布局')).toBeTruthy();
  expect(screen.queryByText('布局库')).toBeNull();
  fireEvent.click(button('单窗'));
  expect(handlers.onLoad).toHaveBeenCalledWith(one);
  expect(handlers.onChange).not.toHaveBeenCalled();
  expect(handlers.onApply).not.toHaveBeenCalled();
  view.rerender(<WorkspaceLayoutEditor {...handlers} phase="pending" />);
  fireEvent.click(button('单窗'));
  expect(handlers.onLoad).toHaveBeenCalledOnce();
});

it('exposes Back, batch Choose Host, and Exit actions in the layout header without altering saved slots', () => {
  const handlers = { ...props(), onBack: vi.fn(), onExit: vi.fn() };
  render(<WorkspaceLayoutEditor {...handlers} />);
  fireEvent.click(screen.getByTestId('workspace-layout-batch-add'));
  expect(handlers.onChoose).toHaveBeenCalledWith('__append__', { multiSelect: true });
  fireEvent.click(button('返回上一级'));
  expect(handlers.onBack).toHaveBeenCalledOnce();
  fireEvent.click(button('退出布局'));
  expect(handlers.onExit).toHaveBeenCalledOnce();
});

it('shows pre-stream merge checkboxes only when multiple eligible app slots share a host and toggles solo isolation before apply', () => {
  const handlers = props();
  // Single app slot + TUI slot -> no merge checkbox shown
  const { rerender } = render(<WorkspaceLayoutEditor {...handlers} />);
  expect(screen.queryByTestId('workspace-slot-merge-toggle-1')).toBeNull();
  expect(screen.queryByTestId('workspace-slot-merge-toggle-4')).toBeNull();

  // Two apps on same host + display + TUI -> merge checkbox appears ONLY on the 2 app slots
  const twoAppsLayout = {
    activePaneId: 'a',
    quadLayout: 'bottom' as const,
    panes: [
      { id: 'a', size: 0.25, activeTabId: 't1', tabs: [{ id: 't1', sessionId: 's1', content: { kind: 'stream' as const, connectionRef: 'Mac', targetRef: 'app-window:1:10', title: 'Editor', streamIsolation: 'solo' as const } }] },
      { id: 'b', size: 0.25, activeTabId: 't2', tabs: [{ id: 't2', sessionId: 's2', content: { kind: 'stream' as const, connectionRef: 'Mac', targetRef: 'app-window:2:20', title: 'Browser' } }] },
      { id: 'c', size: 0.25, activeTabId: 't3', tabs: [{ id: 't3', sessionId: 's3', content: { kind: 'stream' as const, connectionRef: 'Mac', targetRef: 'app-window:0:display:1', title: 'Display' } }] },
      fourth,
    ],
  };
  rerender(<WorkspaceLayoutEditor {...handlers} layout={twoAppsLayout} />);

  const slot1Toggle = screen.getByRole('checkbox', { name: '第 1 格合并一起串流' }) as HTMLInputElement;
  const slot2Toggle = screen.getByRole('checkbox', { name: '第 2 格合并一起串流' }) as HTMLInputElement;
  expect(slot1Toggle.checked).toBe(false);
  expect(slot2Toggle.checked).toBe(true);
  expect(screen.queryByTestId('workspace-slot-merge-toggle-3')).toBeNull();
  expect(screen.queryByTestId('workspace-slot-merge-toggle-4')).toBeNull();

  fireEvent.click(slot1Toggle);
  expect(handlers.onApply).not.toHaveBeenCalled();
  const checkedLayout = handlers.onChange.mock.calls.at(-1)![0];
  expect(checkedLayout.panes[0]!.tabs[0]!.content).not.toHaveProperty('streamIsolation');

  fireEvent.click(slot2Toggle);
  const uncheckedLayout = handlers.onChange.mock.calls.at(-1)![0];
  expect(uncheckedLayout.panes[1]!.tabs[0]!.content.streamIsolation).toBe('solo');
});

it('renders selectable supported-group confirmation options and Yes button on host group conflict', () => {
  const onAcceptConflictGroup = vi.fn();
  const handlers = { ...props(), onAcceptConflictGroup };
  const activeGroup = {
    groupId: 'app-group:-11:100:0',
    kind: 'app-group' as const,
    title: 'App 组合 (2 个窗口)',
    subscriberCount: 1,
    streamIds: ['s1'],
    width: 1800,
    height: 1000,
    fps: 30,
    bitrateBps: 4_000_000,
    members: [
      { targetId: 'app-window:10:1', pid: 10, windowId: '1', title: 'Gemini' },
      { targetId: 'app-window:20:2', pid: 20, windowId: '2', title: 'Antigravity' },
    ],
  };
  const displayGroup = {
    groupId: 'display:0:0:4',
    kind: 'display' as const,
    title: '主显示器',
    subscriberCount: 2,
    streamIds: ['s2'],
    width: 3840,
    height: 2160,
    fps: 30,
    bitrateBps: 22_000_000,
    members: [
      { targetId: 'app-window:0:display:4', pid: 0, windowId: 'display:4', title: '主显示器' },
    ],
  };
  const conflict = {
    failedStreamId: 'rw-failed-1',
    connectionRef: 'Mac',
    maxEncoders: 2,
    message: '当前组合与主机已支持的组合冲突（最多支持 1+4 共 5 个窗口），是否选择已经支持的这个组合？',
    activeGroups: [displayGroup, activeGroup],
  };

  const { rerender } = render(
    <WorkspaceLayoutEditor {...handlers} error={conflict.message} conflict={conflict} />,
  );
  expect(screen.getByTestId('workspace-layout-conflict-panel')).toBeTruthy();
  const options = screen.getAllByRole('button').filter(b => b.dataset.testid?.startsWith('workspace-conflict-accept-'));
  expect(options.map(b => b.dataset.testid)).toEqual([
    'workspace-conflict-accept-app-group:-11:100:0',
    'workspace-conflict-accept-display:0:0:4',
  ]);
  expect(screen.queryByRole('button', { name: '重新应用' })).toBeNull();
  const confirmBtn = screen.getByTestId('workspace-layout-conflict-confirm');
  expect(confirmBtn.textContent).toContain('是，使用已支持组合');

  fireEvent.click(confirmBtn);
  expect(onAcceptConflictGroup).toHaveBeenCalledWith(activeGroup, conflict);

  fireEvent.click(screen.getByTestId('workspace-conflict-accept-display:0:0:4'));
  expect(onAcceptConflictGroup).toHaveBeenCalledWith(displayGroup, conflict);

  rerender(<WorkspaceLayoutEditor {...handlers} error="第 2 格所在主机不可用" />);
  expect(screen.queryByTestId('workspace-layout-conflict-panel')).toBeNull();
  expect(screen.getByRole('button', { name: '重新应用' })).toBeTruthy();
});
