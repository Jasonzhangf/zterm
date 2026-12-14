// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { WorkspaceTabStrip } from './WorkspaceTabStrip';

afterEach(cleanup);
it('splits the focused panel without opening settings and dismisses the menu after one action', () => {
  const split = vi.fn();
  render(<WorkspaceTabStrip tabs={[{id: 'a', title: 'A', active: true}]} onSelect={vi.fn()} onAdd={vi.fn()}
    onSplit={split} actions={<button>设置</button>} />);
  const trigger = screen.getByRole('button', { name: '分屏' });
  fireEvent.click(trigger);
  expect(screen.queryByText('设置')).toBeNull();
  fireEvent.click(screen.getByText('上下分屏'));
  expect(split.mock.calls).toEqual([['down']]);
  expect(screen.queryByRole('dialog')).toBeNull();
  fireEvent.click(trigger);
  fireEvent.click(screen.getByText('左右分屏'));
  expect(split.mock.calls[1]).toEqual(['right']);
  fireEvent.click(screen.getByLabelText('工作区菜单'));
  fireEvent.click(screen.getByText('设置'));
  expect(screen.queryByRole('dialog')).toBeNull();
});
