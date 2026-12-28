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
  expect(promoted).toEqual({ ...draft, activePaneId: 'four', quadMainPaneIds: ['four'] });
  rerender(<WorkspaceLayoutEditor {...handlers} layout={promoted} />);
  fireEvent.click(button('多窗口'));
  expect(handlers.onChange).toHaveBeenLastCalledWith({ ...promoted, quadLayout: 'auto' });
  fireEvent.click(button('单窗口'));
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
  fireEvent.click(button('多窗口'));
  expect(handlers.onChange).toHaveBeenCalledWith({ ...single, quadLayout: 'auto' });
  expect(handlers.onApply).not.toHaveBeenCalled();
  fireEvent.click(button('仅应用第 4 格'));
  expect(handlers.onApply).toHaveBeenCalledOnce();
});

it('exposes layout-level 1/2/3 main column selector and LAN/WAN atlas policy override', () => {
  const handlers = props();
  const multiStream = {
    activePaneId: 'a',
    quadLayout: 'auto' as const,
    quadMainColumns: 2 as const,
    quadMainPaneIds: ['a', 'b'],
    atlasPolicyOverride: 'auto' as const,
    panes: [
      { id: 'a', size: 0.25, activeTabId: 't1', tabs: [{ id: 't1', sessionId: 's1', content: { kind: 'stream' as const, connectionRef: 'Mac', targetRef: 'app:1', title: 'Editor' } }] },
      { id: 'b', size: 0.25, activeTabId: 't2', tabs: [{ id: 't2', sessionId: 's2', content: { kind: 'stream' as const, connectionRef: 'Mac', targetRef: 'app:2', title: 'Browser' } }] },
      { id: 'c', size: 0.25, activeTabId: 't3', tabs: [{ id: 't3', sessionId: 's3', content: { kind: 'stream' as const, connectionRef: 'Mac', targetRef: 'app:3', title: 'Docs' } }] },
      { id: 'd', size: 0.25, activeTabId: 't4', tabs: [{ id: 't4', sessionId: 's4', content: { kind: 'stream' as const, connectionRef: 'Mac', targetRef: 'app:4', title: 'Chat' } }] },
    ],
  };
  const { rerender } = render(<WorkspaceLayoutEditor {...handlers} layout={multiStream} />);
  expect(screen.getByTestId('workspace-slot-role-1').textContent).toBe('主位 1（大窗）');
  expect(screen.getByTestId('workspace-slot-role-2').textContent).toBe('主位 2（大窗）');
  expect(screen.getByTestId('workspace-slot-role-3').textContent).toBe('侧栏小窗');
  expect(screen.getByTestId('workspace-slot-role-4').textContent).toBe('侧栏小窗');

  fireEvent.click(screen.getByTestId('workspace-layout-main-cols-3'));
  const col3 = handlers.onChange.mock.calls.at(-1)![0];
  expect(col3.quadMainColumns).toBe(3);
  expect(col3.quadMainPaneIds).toEqual(['a', 'b', 'c']);
  rerender(<WorkspaceLayoutEditor {...handlers} layout={col3} />);
  expect(screen.getByTestId('workspace-slot-role-3').textContent).toBe('主位 3（大窗）');

  // Demote main slot 2 to side rail
  fireEvent.click(screen.getByTestId('workspace-slot-demote-2'));
  const demoted = handlers.onChange.mock.calls.at(-1)![0];
  expect(demoted.quadMainPaneIds).toEqual(['a', 'c']);
  rerender(<WorkspaceLayoutEditor {...handlers} layout={demoted} />);
  expect(screen.getByTestId('workspace-slot-role-2').textContent).toBe('侧栏小窗');

  // Reorder slot 2 up -> moves before slot 1
  fireEvent.click(screen.getByTestId('workspace-slot-move-up-2'));
  const reordered = handlers.onChange.mock.calls.at(-1)![0];
  expect(reordered.panes.map((p: { id: string }) => p.id)).toEqual(['b', 'a', 'c', 'd']);

  // Atlas policy override selector
  fireEvent.click(screen.getByTestId('workspace-layout-atlas-policy-uniform-native'));
  expect(handlers.onChange.mock.calls.at(-1)![0].atlasPolicyOverride).toBe('uniform-native');
  fireEvent.click(screen.getByTestId('workspace-layout-atlas-policy-multi-primary-quarter'));
  expect(handlers.onChange.mock.calls.at(-1)![0].atlasPolicyOverride).toBe('multi-primary-quarter');
  fireEvent.click(screen.getByTestId('workspace-layout-atlas-policy-auto'));
  expect(handlers.onChange.mock.calls.at(-1)![0].atlasPolicyOverride).toBe('auto');

  // Removing a main pane prunes it from quadMainPaneIds
  fireEvent.click(button('移除第 1 格'));
  const afterRemove = handlers.onChange.mock.calls.at(-1)![0];
  expect(afterRemove.quadMainPaneIds).toEqual(['c']);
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

it('groups stream slots by host with summary badges and per-slot merge/solo toggles', () => {
  const handlers = props();
  const groupedLayout = {
    activePaneId: 'a',
    quadLayout: 'auto' as const,
    quadMainColumns: 2 as const,
    quadMainPaneIds: ['a', 'b'],
    atlasPolicyOverride: 'auto' as const,
    panes: [
      { id: 'a', size: 0.2, activeTabId: 't1', tabs: [{ id: 't1', sessionId: 's1', content: { kind: 'stream' as const, connectionRef: 'Mac', targetRef: 'app-window:1:10', title: 'Editor' } }] },
      { id: 'b', size: 0.2, activeTabId: 't2', tabs: [{ id: 't2', sessionId: 's2', content: { kind: 'stream' as const, connectionRef: 'Mac', targetRef: 'app-window:2:20', title: 'Browser' } }] },
      { id: 'c', size: 0.2, activeTabId: 't3', tabs: [{ id: 't3', sessionId: 's3', content: { kind: 'stream' as const, connectionRef: 'Mac', targetRef: 'app-window:3:30', title: 'Notes' } }] },
      { id: 'd', size: 0.2, activeTabId: 't4', tabs: [{ id: 't4', sessionId: 's4', content: { kind: 'stream' as const, connectionRef: 'Mac', targetRef: 'app-window:4:40', title: 'Mail', streamIsolation: 'solo' as const } }] },
      { id: 'e', size: 0.2, activeTabId: 't5', tabs: [{ id: 't5', sessionId: 'terminal' }] },
    ],
  };

  // Auto + Relay/WAN -> merged-quarter summary (2大+1小 + 1 独立)
  const { rerender } = render(
    <WorkspaceLayoutEditor
      {...handlers}
      layout={groupedLayout}
      hostName={(ref) => (ref === 'Mac' ? 'Mac Studio' : ref)}
      hostRouteKind={() => 'relay'}
    />,
  );
  expect(screen.getByTestId('workspace-host-group-stream:Mac')).toBeTruthy();
  expect(screen.getByTestId('workspace-host-group-summary-stream:Mac').textContent).toBe('合并同流 · 2大+1小');
  expect(screen.getByText('1 独立')).toBeTruthy();
  expect(screen.getByTestId('workspace-host-group-tui:other')).toBeTruthy();
  expect(screen.queryByTestId('workspace-slot-merge-toggle-5')).toBeNull();

  // Auto + LAN -> uniform native summary (局域网高清 · 3原画)
  rerender(
    <WorkspaceLayoutEditor
      {...handlers}
      layout={groupedLayout}
      hostName={(ref) => (ref === 'Mac' ? 'Mac Studio' : ref)}
      hostRouteKind={() => 'lan'}
    />,
  );
  expect(screen.getByTestId('workspace-host-group-summary-stream:Mac').textContent).toBe('局域网高清 · 3原画');

  // Toggle slot 1 from merged -> solo
  fireEvent.click(screen.getByTestId('workspace-slot-merge-toggle-1'));
  const toggledSolo = handlers.onChange.mock.calls.at(-1)![0];
  expect(toggledSolo.panes[0].tabs[0].content.streamIsolation).toBe('solo');

  // Toggle slot 4 from solo -> merged
  fireEvent.click(screen.getByTestId('workspace-slot-merge-toggle-4'));
  const toggledMerged = handlers.onChange.mock.calls.at(-1)![0];
  expect(toggledMerged.panes[3].tabs[0].content.streamIsolation).toBeUndefined();

  // All solo -> 独立流
  const allSolo = {
    ...groupedLayout,
    panes: groupedLayout.panes.map((pane) => ({
      ...pane,
      tabs: pane.tabs.map((tab) => (
        'content' in tab && tab.content
          ? { ...tab, content: { ...tab.content, streamIsolation: 'solo' as const } }
          : tab
      )),
    })),
  };
  rerender(
    <WorkspaceLayoutEditor
      {...handlers}
      layout={allSolo}
      hostRouteKind={() => 'relay'}
    />,
  );
  expect(screen.getByTestId('workspace-host-group-summary-stream:Mac').textContent).toBe('独立流');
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
  expect(screen.getByRole('button', { name: '重新应用' })).toBeTruthy();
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

it('renders layered new-tab arrangement step without slot cards or apply footer, with saved layouts visible', () => {
  const onChooseNewTabArrangement = vi.fn();
  const handlers = props();
  render(
    <WorkspaceLayoutEditor
      {...handlers}
      editorMode="new-tab"
      onChooseNewTabArrangement={onChooseNewTabArrangement}
    />,
  );
  expect(screen.getByRole('heading', { name: '新建标签 · 选择排布' })).toBeTruthy();
  expect(screen.queryByRole('article')).toBeNull();
  expect(screen.queryByRole('button', { name: '应用' })).toBeNull();
  expect(screen.getByTestId('new-tab-saved-layouts-disclosure')).toBeTruthy();
  fireEvent.click(screen.getByTestId('new-tab-arrangement-auto'));
  expect(onChooseNewTabArrangement).toHaveBeenCalledWith('auto');
  fireEvent.click(screen.getByTestId('new-tab-arrangement-single'));
  expect(onChooseNewTabArrangement).toHaveBeenCalledWith(undefined);
});

it('renders clean add-pane picker header and omits layout controls on add-pane status/error surface', () => {
  const handlers = props();
  const { rerender } = render(
    <WorkspaceLayoutEditor
      {...handlers}
      editorMode="add-pane"
      editingPaneId="__append__"
      editingMultiSelect
      picker={<div>选择窗口</div>}
    />,
  );
  expect(screen.getByRole('heading', { name: '添加窗口' })).toBeTruthy();
  expect(screen.getByTestId('workspace-picker-context-hint').textContent).toBe('加入当前布局');

  rerender(
    <WorkspaceLayoutEditor
      {...handlers}
      editorMode="add-pane"
      error="主机繁忙"
    />,
  );
  expect(screen.getByText('主机繁忙')).toBeTruthy();
  expect(screen.queryByRole('group', { name: '展示方式' })).toBeNull();
  expect(screen.queryByRole('button', { name: '自动适应' })).toBeNull();
});
