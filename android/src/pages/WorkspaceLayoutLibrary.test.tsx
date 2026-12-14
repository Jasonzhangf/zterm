// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { loadWorkspaceLayout, saveWorkspaceLayout } from '../lib/workspace-persistence';
import { setQuadLayout } from '../lib/workspace-split-tree';
import { WorkspaceLayoutLibrary } from './WorkspaceLayoutLibrary';

const layout = { panes: [{ id: 'a', size: 1, activeTabId: 't', tabs: [{ id: 't', sessionId: 'terminal' }] }], activePaneId: 'a' };
const quad = setQuadLayout(layout, 'left');

beforeEach(() => {
  const data = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => data.set(key, value),
    removeItem: (key: string) => data.delete(key),
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function open(onLoad = vi.fn()) {
  render(<WorkspaceLayoutLibrary layout={layout} onLoad={onLoad} />);
  return within(screen.getByRole('group', { name: '保存和加载布局' }));
}

it('saves a named snapshot and confirms before replacing an existing one', () => {
  saveWorkspaceLayout('原布局', quad);
  const library = open();
  const name = library.getByRole('textbox', { name: '布局名称' });
  fireEvent.change(name, { target: { value: ' 新布局 ' } });
  fireEvent.click(library.getByRole('button', { name: '保存布局' }));
  expect(loadWorkspaceLayout('新布局')).toEqual(layout);
  expect(library.getByRole('button', { name: '新布局' })).toBeTruthy();
  fireEvent.change(name, { target: { value: '原布局' } });
  fireEvent.click(library.getByRole('button', { name: '保存布局' }));
  expect(loadWorkspaceLayout('原布局')).toEqual(quad);
  fireEvent.click(library.getByRole('button', { name: '取消覆盖' }));
  expect(loadWorkspaceLayout('原布局')).toEqual(quad);
  fireEvent.click(library.getByRole('button', { name: '保存布局' }));
  expect(loadWorkspaceLayout('原布局')).toEqual(quad);
  fireEvent.click(library.getByRole('button', { name: '确认覆盖' }));
  expect(loadWorkspaceLayout('原布局')).toEqual(layout);
});

it('hands off one independent snapshot per tap with no intermediate dialog', () => {
  saveWorkspaceLayout('办公', quad);
  const onLoad = vi.fn();
  const library = open(onLoad);
  expect(onLoad).not.toHaveBeenCalled();
  fireEvent.click(library.getByRole('button', { name: '办公' }));
  expect(onLoad).toHaveBeenCalledWith(quad);
  expect(onLoad).toHaveBeenCalledOnce();
  onLoad.mock.calls[0]![0].panes.length = 0;
  expect(loadWorkspaceLayout('办公')).toEqual(quad);
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('keeps the name after a storage error and reports the failure', () => {
  const library = open();
  vi.spyOn(localStorage, 'setItem').mockImplementation(() => { throw new Error('空间不足'); });
  fireEvent.change(library.getByRole('textbox'), { target: { value: '布局' } });
  fireEvent.click(library.getByRole('button', { name: '保存布局' }));
  expect(library.getByDisplayValue('布局')).toBeTruthy();
  expect(library.getByRole('alert').textContent).toContain('空间不足');
  expect(loadWorkspaceLayout('布局')).toBeNull();
});

it('survives keyboard resize without a modal or losing the name', () => {
  const library = open();
  fireEvent.change(library.getByRole('textbox'), { target: { value: '草稿' } });
  fireEvent(window, new Event('resize'));
  expect(screen.getByDisplayValue('草稿')).toBeTruthy();
  expect(screen.queryByRole('dialog')).toBeNull();
});
