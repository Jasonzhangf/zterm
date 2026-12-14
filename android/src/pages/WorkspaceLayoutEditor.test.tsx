// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { saveWorkspaceLayout } from '../lib/workspace-persistence';
import { setQuadLayout } from '../lib/workspace-split-tree';
import { WorkspaceLayoutEditor } from './WorkspaceLayoutEditor';

const one = { activePaneId: 'a', panes: [{ id: 'a', size: 1, activeTabId: 't',
  tabs: [{ id: 't', sessionId: 't', content: { kind: 'stream' as const, connectionRef: 'Mac', targetRef: 'app:3', title: '编辑器' } }] }] };
const quad = setQuadLayout(one, 'left');
const fourth = { id: 'four', size: 0.25, activeTabId: 's', tabs: [{ id: 's', sessionId: 'terminal' }] };
const draft = { ...quad, panes: [...quad.panes.slice(0, 3), fourth] };
const props = () => ({ layout: draft, onChange: vi.fn(), onChoose: vi.fn(), onCancel: vi.fn(), onApply: vi.fn(), busy: false });
const button = (name: string) => screen.getByRole('button', { name });
it.each(['committing', 'withdrawing'] as const)('prevents a false cancellation during %s', phase => {
  const handlers = props();
  render(<WorkspaceLayoutEditor {...handlers} phase={phase} />);
  fireEvent.click(button('取消'));
  expect(handlers.onCancel).not.toHaveBeenCalled();
  expect(screen.getByText(phase === 'committing' ? /无法撤销/ : /正在撤销/)).toBeTruthy();
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it('edits fixed slots without switching the active window or applying prematurely', () => {
  const handlers = props();
  const { rerender } = render(<WorkspaceLayoutEditor {...handlers} />);
  fireEvent.click(button('添加到第 3 格'));
  expect(handlers.onChoose).toHaveBeenCalledWith(draft.panes[2]!.id);
  expect(handlers.onChange).not.toHaveBeenCalled();
  fireEvent.click(button('将第 4 格设为主位'));
  const promoted = handlers.onChange.mock.calls[0]![0];
  expect(promoted).toEqual({ ...draft, activePaneId: 'four' });
  rerender(<WorkspaceLayoutEditor {...handlers} layout={promoted} />);
  fireEvent.click(button('上三下大'));
  expect(handlers.onChange).toHaveBeenLastCalledWith({ ...promoted, quadLayout: 'bottom' });
  fireEvent.click(button('单屏'));
  expect(handlers.onChange).toHaveBeenLastCalledWith({ ...promoted, quadLayout: undefined });
  fireEvent.click(button('移除第 1 格'));
  const removed = handlers.onChange.mock.calls.at(-1)![0];
  expect(removed.panes.map((pane: typeof fourth) => pane.activeTabId)).toEqual(['', '', '', 's']);
  expect(removed.activePaneId).toBe('four');
  expect(handlers.onApply).not.toHaveBeenCalled();
  fireEvent.click(button('取消'));
  expect(handlers.onCancel).toHaveBeenCalledOnce();
});

it('makes the single slot retained on apply explicit when multiple entries are assigned', () => {
  const handlers = props();
  const single = { ...draft, quadLayout: undefined, activePaneId: 'four' };
  render(<WorkspaceLayoutEditor {...handlers} layout={single} />);
  expect(screen.getByRole('status').textContent).toMatch(/已选择 2 项.*左大右三.*上三下大/);
  fireEvent.click(button('上三下大'));
  expect(handlers.onChange).toHaveBeenCalledWith({ ...single, quadLayout: 'bottom' });
  expect(handlers.onApply).not.toHaveBeenCalled();
  fireEvent.click(button('仅应用第 4 格'));
  expect(handlers.onApply).toHaveBeenCalledOnce();
});

it('only shows the selected slot and picker while editing its source', () => {
  render(<WorkspaceLayoutEditor {...props()} picker={<div>选择主机</div>} editingPaneId="a" />);
  expect(screen.getByRole('heading', { name: '第 1 格' })).toBeTruthy();
  expect(screen.getByText(/编辑器/)).toBeTruthy();
  expect(screen.getByText('选择主机')).toBeTruthy();
  expect(screen.queryByText('布局库')).toBeNull();
  expect(screen.queryByText('应用')).toBeNull();
  expect(screen.queryByText('terminal')).toBeNull();
});

it('allows cancellation but blocks repeat edits or apply while awaiting a result', () => {
  const handlers = props();
  const { rerender } = render(<WorkspaceLayoutEditor {...handlers} phase="pending" />);
  fireEvent.click(button('添加到第 2 格'));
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

it('loads a single-window template into a four-slot draft without committing it', () => {
  const data = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => data.set(key, value), removeItem: (key: string) => data.delete(key) });
  saveWorkspaceLayout('单窗', one);
  const handlers = props();
  render(<WorkspaceLayoutEditor {...handlers} />);
  const dialog = document.querySelector('dialog')!;
  dialog.showModal = () => { dialog.open = true; };
  dialog.close = () => { dialog.open = false; };
  fireEvent.click(button('布局库'));
  fireEvent.click(within(dialog).getByRole('button', { name: '加载单窗' }));
  expect(within(dialog).getByText(/草稿/)).toBeTruthy();
  fireEvent.click(within(dialog).getByRole('button', { name: '确认加载' }));
  const next = handlers.onChange.mock.calls.at(-1)![0];
  expect(next.panes).toHaveLength(4);
  expect(next.activePaneId).toBe('a');
  expect(next.quadLayout).toBeUndefined();
  expect(handlers.onApply).not.toHaveBeenCalled();
});
