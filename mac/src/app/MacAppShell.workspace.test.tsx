// @vitest-environment jsdom
import { cleanup, fireEvent, render, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { BridgeSettings } from '@zterm/shared';
import { MacAppShell } from './MacAppShell';
import { createInitialWorkbenchState, splitActivePaneRight } from './workbench';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

it('keeps the window chooser and pane actions reachable from the real shell', async () => {
  vi.stubGlobal('ztermMac', { localTmux: { listSessions: vi.fn().mockResolvedValue([]) } });
  const initial = splitActivePaneRight(createInitialWorkbenchState());
  const view = render(<MacAppShell
    hosts={[]} isLoaded __initialWorkbench={initial}
    bridgeSettings={{ servers: [], targetHost: 'localhost', targetPort: 3333 } as BridgeSettings}
    addHost={vi.fn()} updateHost={vi.fn()} setBridgeSettings={vi.fn()}
  />);
  const header = within(view.getByRole('banner'));
  // Single app-tab hides redundant top-right mac-window-chooser
  expect(header.queryByRole('combobox', { name: '切换窗口' })).toBeNull();
  const initialTabButton = header.getAllByTestId(/^mac-app-tab-/)
    .find((el) => el.dataset.testid !== 'mac-app-tab-bar' && el.dataset.testid !== 'mac-app-tab-add');
  const first = initialTabButton!.dataset.testid!.replace('mac-app-tab-', '');
  fireEvent.click(header.getByRole('button', { name: '布局与设置' }));
  const settingsEl = view.getByTestId('mac-settings-menu');
  expect(settingsEl.style.width).toBe('460px');
  expect(settingsEl.style.maxWidth).toBe('calc(100vw - 16px)');
  expect(settingsEl.getAttribute('style')).toContain('1px solid');
  const settings = within(settingsEl);
  expect(settings.getByTestId('mac-settings-pinned-update-bar')).toBeVisible();
  expect(settings.getByTestId('mac-check-update-button')).toBeVisible();
  expect(settings.getByTestId('mac-settings-relay-account-btn')).toBeVisible();
  fireEvent.click(settings.getByTestId('mac-settings-tab-about'));
  expect(settings.getByTestId('mac-save-layout-button')).toBeVisible();
  expect(settings.getByTestId('mac-check-update-button')).toBeVisible();
  fireEvent.click(settings.getByTestId('mac-settings-tab-appearance'));
  fireEvent.click(settings.getByTestId('mac-theme-mode-light'));
  expect(document.documentElement.dataset.shellTheme).toBe('light');
  expect(document.documentElement.style.colorScheme).toBe('light');
  fireEvent.click(settings.getByTestId('mac-theme-mode-black'));
  expect(document.documentElement.dataset.shellTheme).toBe('black');
  expect(document.documentElement.style.colorScheme).toBe('dark');
  fireEvent.click(settings.getByTestId('mac-theme-mode-system'));
  expect(['light', 'black']).toContain(document.documentElement.dataset.shellTheme);
  // Save a layout profile, verify presentation selector and inline rename work cleanly
  fireEvent.click(settings.getByTestId('mac-settings-tab-account'));
  fireEvent.change(settings.getByTestId('mac-profile-name-input'), { target: { value: 'Work Desk' } });
  fireEvent.click(settings.getByTestId('mac-profile-save-btn'));
  expect(settings.getByText(/Work Desk/)).toBeVisible();
  expect(settings.getByTestId('mac-cloud-layouts-section')).toBeVisible();
  fireEvent.click(settings.getByRole('button', { name: '关闭' }));
  fireEvent.contextMenu(header.getByTestId(`mac-app-tab-${first}`));
  fireEvent.click(view.getByRole('menuitem', { name: '重命名标签页' }));
  const rename = header.getByRole('textbox');
  fireEvent.change(rename, { target: { value: 'Project A' } });
  fireEvent.keyDown(rename, { key: 'Enter' });
  fireEvent.click(header.getByTestId('mac-app-tab-add'));
  expect(view.getAllByTestId('pane-stage-frame')).toHaveLength(1);
  fireEvent.click(header.getByTestId(`mac-app-tab-${first}`));
  expect(header.getByTestId(`mac-app-tab-${first}`)).toHaveTextContent('Project A');
  expect(view.getAllByTestId('pane-stage-frame')).toHaveLength(2);
  fireEvent.click(header.getByRole('button', { name: '文件浏览' }));
  expect(view.getByTestId('mac-file-browser-panel')).toBeVisible();
  // Redundant window-level layout/connection buttons are removed from the top bar
  expect(header.queryByRole('button', { name: '向右分屏' })).toBeNull();
  expect(header.queryByTestId('mac-display-projection-button')).toBeNull();
  expect(header.queryByTestId('mac-window-apply-display-layout-button')).toBeNull();
  expect(header.queryByTestId('mac-open-connection-hub')).toBeNull();
  expect(header.queryByTestId('mac-new-window-button')).toBeNull();
  // ConnectionLauncher remains reachable via Settings menu
  fireEvent.click(header.getByRole('button', { name: '布局与设置' }));
  fireEvent.click(within(view.getByTestId('mac-settings-menu')).getByRole('button', { name: '+ 管理/添加机器' }));
  expect(view.queryByTestId('mac-file-browser-panel')).toBeNull();
  expect(await view.findByRole('heading', { name: '打开连接' })).toBeVisible();
});
