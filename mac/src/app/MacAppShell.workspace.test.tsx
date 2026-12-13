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
  const chooser = header.getByRole('combobox', { name: '切换窗口' }) as HTMLSelectElement;
  const first = chooser.value;
  fireEvent.click(header.getByRole('button', { name: '布局与设置' }));
  const settings = within(view.getByTestId('mac-settings-menu'));
  expect(settings.getByTestId('mac-save-layout-button')).toBeVisible();
  expect(settings.getByTestId('mac-check-update-button')).toBeVisible();
  expect(settings.getByTestId('mac-settings-relay-account-btn')).toBeVisible();
  fireEvent.click(settings.getByRole('button', { name: '关闭' }));
  fireEvent.contextMenu(header.getByTestId(`mac-app-tab-${first}`));
  fireEvent.click(view.getByRole('menuitem', { name: '重命名标签页' }));
  const rename = header.getByRole('textbox');
  fireEvent.change(rename, { target: { value: 'Project A' } });
  fireEvent.keyDown(rename, { key: 'Enter' });
  expect(chooser.selectedOptions[0]).toHaveTextContent('Project A');
  fireEvent.click(header.getByTestId('mac-app-tab-add'));
  expect(chooser.value).not.toBe(first);
  expect(view.getAllByTestId('pane-stage-frame')).toHaveLength(1);
  fireEvent.change(chooser, { target: { value: first } });
  expect(chooser.selectedOptions[0]).toHaveTextContent('Project A');
  expect(view.getAllByTestId('pane-stage-frame')).toHaveLength(2);
  const footer = within(view.getByLabelText('窗格操作'));
  expect(footer.getByRole('navigation', { name: 'Workspace panes' })).toBeVisible();
  fireEvent.click(footer.getByRole('button', { name: '文件浏览' }));
  expect(view.getByTestId('mac-file-browser-panel')).toBeVisible();
  fireEvent.click(footer.getByRole('button', { name: '打开连接' }));
  expect(view.queryByTestId('mac-file-browser-panel')).toBeNull();
  expect(await view.findByRole('heading', { name: 'Open connection' })).toBeVisible();
});
