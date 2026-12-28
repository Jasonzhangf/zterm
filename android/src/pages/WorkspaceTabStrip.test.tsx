// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { WorkspaceTabStrip } from './WorkspaceTabStrip';
import { formatCompactWorkspaceTabLabel } from './workspace-tab-label';

afterEach(cleanup);

it('formats compact app-only labels for mobile and HarmonyOS workspace tabs', () => {
  expect(formatCompactWorkspaceTabLabel({
    kind: 'stream',
    connectionRef: 'mac',
    targetRef: 'app:1',
    ownerName: 'Antigravity',
    title: 'Antigravity · Agent 状态显示异常修复 — 长标题',
  }, 'fallback')).toBe('Antigravity');

  expect(formatCompactWorkspaceTabLabel({
    kind: 'stream',
    connectionRef: 'mac',
    targetRef: 'app:2',
    title: '触控扩展屏 · 微信',
  }, 'fallback')).toBe('微信');

  expect(formatCompactWorkspaceTabLabel({
    kind: 'stream',
    connectionRef: 'mac',
    targetRef: 'app:3',
    title: 'ChatGPT - Deep Research Session',
  }, 'fallback')).toBe('ChatGPT');

  expect(formatCompactWorkspaceTabLabel({
    kind: 'stream',
    connectionRef: 'mac',
    targetRef: 'app:4',
    title: 'Gemini',
  }, 'fallback')).toBe('Gemini');

  expect(formatCompactWorkspaceTabLabel({
    kind: 'tui',
    sessionId: 's1',
  }, 'mac-studio · main')).toBe('mac-studio');
});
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

it('closes individual tabs directly without triggering tab selection', () => {
  const select = vi.fn();
  const close = vi.fn();
  render(
    <WorkspaceTabStrip
      tabs={[
        { id: 'ws-1', title: 'ChatGPT', active: true },
        { id: 'ws-2', title: 'Antigravity', active: false },
      ]}
      onSelect={select}
      onAdd={vi.fn()}
      onClose={close}
    />,
  );
  fireEvent.click(screen.getByTestId('workspace-tab-close-ws-2'));
  expect(close).toHaveBeenCalledWith('ws-2');
  expect(select).not.toHaveBeenCalled();

  fireEvent.click(screen.getByText('Antigravity'));
  expect(select).toHaveBeenCalledWith('ws-2');
});

it('exposes a single unified 浮窗 button on tab strip without a duplicate orb button', () => {
  const onToggleFloatingWindow = vi.fn();
  render(
    <WorkspaceTabStrip
      tabs={[{ id: 'ws-1', title: 'Mac Studio', active: true }]}
      onSelect={vi.fn()}
      onAdd={vi.fn()}
      floatingWindowActive={false}
      onToggleFloatingWindow={onToggleFloatingWindow}
    />,
  );
  expect(screen.queryByTestId('workspace-minimize-to-orb')).toBeNull();
  const btn = screen.getByTestId('workspace-toggle-floating-window');
  expect(btn.textContent).toContain('浮窗');
  expect(btn.getAttribute('aria-pressed')).toBe('false');
  fireEvent.click(btn);
  expect(onToggleFloatingWindow).toHaveBeenCalledTimes(1);
});

it('renders flat 1/2/3 split count selector only when quadMaxMainColumns > 1 and emits selection', () => {
  const onSelectCols = vi.fn();
  const { rerender } = render(
    <WorkspaceTabStrip
      tabs={[{ id: 'ws-1', title: 'Workspace', active: true }]}
      onSelect={vi.fn()}
      onAdd={vi.fn()}
      quadMainColumns={1}
      quadMaxMainColumns={1}
      onSelectQuadMainColumns={onSelectCols}
    />,
  );
  expect(screen.queryByTestId('workspace-main-split-selector')).toBeNull();

  rerender(
    <WorkspaceTabStrip
      tabs={[{ id: 'ws-1', title: 'Workspace', active: true }]}
      onSelect={vi.fn()}
      onAdd={vi.fn()}
      quadMainColumns={2}
      quadMaxMainColumns={3}
      onSelectQuadMainColumns={onSelectCols}
    />,
  );
  expect(screen.getByTestId('workspace-main-split-selector')).toBeTruthy();
  expect(screen.getByTestId('workspace-main-split-2').getAttribute('aria-pressed')).toBe('true');
  expect(screen.getByTestId('workspace-main-split-3').getAttribute('aria-pressed')).toBe('false');
  fireEvent.click(screen.getByTestId('workspace-main-split-3'));
  expect(onSelectCols).toHaveBeenCalledWith(3);
});

it('renders flat atlas policy override toggle and emits selection', () => {
  const onSelectPolicy = vi.fn();
  const { rerender } = render(
    <WorkspaceTabStrip
      tabs={[{ id: 'ws-1', title: 'Workspace', active: true }]}
      onSelect={vi.fn()}
      onAdd={vi.fn()}
    />,
  );
  expect(screen.queryByTestId('workspace-atlas-policy-toggle')).toBeNull();

  rerender(
    <WorkspaceTabStrip
      tabs={[{ id: 'ws-1', title: 'Workspace', active: true }]}
      onSelect={vi.fn()}
      onAdd={vi.fn()}
      atlasPolicyOverride="auto"
      onSelectAtlasPolicyOverride={onSelectPolicy}
    />,
  );
  expect(screen.getByTestId('workspace-atlas-policy-auto').getAttribute('aria-pressed')).toBe('true');
  expect(screen.getByTestId('workspace-atlas-policy-uniform-native').getAttribute('aria-pressed')).toBe('false');
  expect(screen.getByTestId('workspace-atlas-policy-multi-primary-quarter').getAttribute('aria-pressed')).toBe('false');

  fireEvent.click(screen.getByTestId('workspace-atlas-policy-uniform-native'));
  expect(onSelectPolicy).toHaveBeenCalledWith('uniform-native');

  fireEvent.click(screen.getByTestId('workspace-atlas-policy-multi-primary-quarter'));
  expect(onSelectPolicy).toHaveBeenCalledWith('multi-primary-quarter');
});
