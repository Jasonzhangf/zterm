// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { loadWorkspaceLayout, saveWorkspaceLayout } from '../lib/workspace-persistence';
import { setQuadLayout } from '../lib/workspace-split-tree';
import { WorkspaceTabStrip } from './WorkspaceTabStrip';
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
  Object.defineProperties(HTMLDialogElement.prototype, {
    showModal: { configurable: true, value(this: HTMLDialogElement) { this.open = true; } },
    close: { configurable: true, value(this: HTMLDialogElement) { this.open = false; this.dispatchEvent(new Event('close')); } },
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal');
  Reflect.deleteProperty(HTMLDialogElement.prototype, 'close');
});

function open(onLoad = vi.fn()) {
  render(<WorkspaceTabStrip tabs={[{ id: 'first', title: '当前', active: true }]} onSelect={vi.fn()} onAdd={vi.fn()}
    actions={<WorkspaceLayoutLibrary layout={layout} onLoad={onLoad} />} />);
  fireEvent.click(screen.getByRole('button', { name: '工作区菜单' }));
  fireEvent.click(screen.getByRole('button', { name: '布局库' }));
  return within(screen.getByRole('dialog', { name: '布局库' }));
}

it('saves a named snapshot and confirms before replacing an existing one', () => {
  saveWorkspaceLayout('原布局', quad);
  const library = open();
  const name = library.getByRole('textbox', { name: '布局名称' });
  fireEvent.change(name, { target: { value: ' 新布局 ' } });
  fireEvent.click(library.getByRole('button', { name: '保存' }));
  expect(loadWorkspaceLayout('新布局')).toEqual(layout);
  fireEvent.change(name, { target: { value: '原布局' } });
  fireEvent.click(library.getByRole('button', { name: '保存' }));
  expect(loadWorkspaceLayout('原布局')).toEqual(quad);
  fireEvent.click(library.getByRole('button', { name: '确认覆盖' }));
  expect(loadWorkspaceLayout('原布局')).toEqual(layout);
});

it('protects the current tab and closes the menu only after applying', () => {
  saveWorkspaceLayout('办公', quad);
  const onLoad = vi.fn();
  const library = open(onLoad);
  fireEvent.click(library.getByRole('button', { name: '加载办公' }));
  fireEvent.click(library.getByRole('button', { name: '取消' }));
  expect(onLoad).not.toHaveBeenCalled();
  fireEvent.click(library.getByRole('button', { name: '加载办公' }));
  fireEvent.click(library.getByRole('button', { name: '确认加载' }));
  expect(onLoad).toHaveBeenCalledWith(quad);
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('keeps the dialog open after a storage error and reports the failure', () => {
  const library = open();
  vi.spyOn(localStorage, 'setItem').mockImplementation(() => { throw new Error('空间不足'); });
  fireEvent.change(library.getByRole('textbox'), { target: { value: '布局' } });
  fireEvent.click(library.getByRole('button', { name: '保存' }));
  expect(library.getByRole('alert').textContent).toContain('空间不足');
  expect(loadWorkspaceLayout('布局')).toBeNull();
});

it('survives keyboard resize and restores ordinary menu dismissal when closed', () => {
  const library = open();
  fireEvent.change(library.getByRole('textbox'), { target: { value: '草稿' } });
  fireEvent(window, new Event('resize'));
  expect(screen.getByDisplayValue('草稿')).toBeTruthy();
  fireEvent.click(library.getByRole('button', { name: '关闭布局库' }));
  expect(screen.queryByRole('dialog', { name: '布局库' })).toBeNull();
  fireEvent(window, new Event('resize'));
  expect(screen.queryByRole('dialog')).toBeNull();
});
