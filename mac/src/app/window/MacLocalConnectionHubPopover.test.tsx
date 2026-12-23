import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MacLocalConnectionHubPopover } from './MacLocalConnectionHubPopover';
import type { MacLocalDisplayInfo } from './display-projection-operator';
import type { MacWindowInstanceSummaryInfo } from '../vite-env.d';

const DISPLAYS: MacLocalDisplayInfo[] = [
  {
    displayId: 1,
    label: 'Built-in Retina Display',
    isPrimary: true,
    isInternal: true,
    scaleFactor: 2,
    bounds: { x: 0, y: 0, width: 1728, height: 1117 },
    workArea: { x: 0, y: 25, width: 1728, height: 1092 },
    physicalWidth: 3456,
    physicalHeight: 2234,
    recommendedLayout: 'single',
  },
  {
    displayId: 2,
    label: 'Studio Display',
    isPrimary: false,
    isInternal: false,
    scaleFactor: 2,
    bounds: { x: 1728, y: 0, width: 2560, height: 1440 },
    workArea: { x: 1728, y: 25, width: 2560, height: 1415 },
    physicalWidth: 5120,
    physicalHeight: 2880,
    recommendedLayout: 'split-horizontal',
    projectedWindowId: 'win-2',
  },
];

const INSTANCES: MacWindowInstanceSummaryInfo[] = [
  {
    windowId: 'win-1',
    title: 'Main Window',
    displayId: 1,
    displayLabel: 'Built-in Retina Display',
    layoutPreset: 'single',
    collapsed: false,
    fullScreen: false,
    focused: true,
    lastFocusedAt: 200,
    panes: [
      {
        paneId: 'pane-1',
        tabId: 'tab-1',
        kind: 'remote-stream',
        title: 'Mac Studio · Chrome',
        hostName: 'Mac Studio',
        hostEndpoint: '100.66.1.82:3333',
        streamActive: true,
      },
    ],
  },
  {
    windowId: 'win-2',
    title: 'ZTerm · Studio Display',
    displayId: 2,
    displayLabel: 'Studio Display',
    layoutPreset: 'split-horizontal',
    collapsed: false,
    fullScreen: false,
    alwaysOnTop: true,
    floatingOrb: true,
    focused: false,
    lastFocusedAt: 100,
    panes: [
      {
        paneId: 'pane-2',
        tabId: 'tab-2',
        kind: 'tui',
        title: 'Windows · PowerShell',
        hostName: 'jason-hw-desktop',
        hostEndpoint: '100.75.122.121:3333',
      },
    ],
  },
];

describe('MacLocalConnectionHubPopover', () => {
  afterEach(() => {
    cleanup();
  });

  it('lists displays and windows, highlights clicked window, switches layout, and opens launcher', () => {
    const onHighlightWindow = vi.fn();
    const onApplyWindowLayoutPreset = vi.fn();
    const onOpenConnectionLauncher = vi.fn();
    const onClose = vi.fn();

    render(
      <MacLocalConnectionHubPopover
        open
        currentWindowId="win-1"
        currentDisplayId={1}
        displays={DISPLAYS}
        instances={INSTANCES}
        profiles={[]}
        relayUsername={null}
        onClose={onClose}
        onRefresh={vi.fn()}
        onHighlightWindow={onHighlightWindow}
        onApplyWindowLayoutPreset={onApplyWindowLayoutPreset}
        onOpenConnectionLauncher={onOpenConnectionLauncher}
        onSaveProfile={vi.fn()}
        onRestoreProfile={vi.fn()}
        onDeleteProfile={vi.fn()}
        onOpenRelayLogin={vi.fn()}
      />,
    );

    expect(screen.getByTestId('mac-hub-display-1').textContent).toContain('当前屏幕');
    expect(screen.getByTestId('mac-hub-window-win-1').textContent).toContain('当前窗口');
    expect(screen.getByTestId('mac-hub-window-win-1').textContent).toContain('Mac Studio');
    expect(screen.getByTestId('mac-hub-window-win-2').textContent).toContain('jason-hw-desktop');
    expect(screen.getByTestId('mac-hub-window-win-2').textContent).toContain('置顶');
    expect(screen.getByTestId('mac-hub-window-win-2').textContent).toContain('悬浮球');

    fireEvent.click(screen.getByTestId('mac-hub-highlight-win-2'));
    expect(onHighlightWindow).toHaveBeenCalledWith('win-2');

    fireEvent.change(screen.getByTestId('mac-hub-layout-select-win-2'), { target: { value: 'grid-2x2' } });
    fireEvent.click(screen.getByTestId('mac-hub-apply-layout-win-2'));
    expect(onApplyWindowLayoutPreset).toHaveBeenCalledWith('win-2', 'grid-2x2');

    fireEvent.click(screen.getByTestId('mac-hub-open-launcher'));
    expect(onClose).toHaveBeenCalled();
    expect(onOpenConnectionLauncher).toHaveBeenCalled();
  });

  it('supports switching to cloud layout sync tab and triggering download', () => {
    const onDownloadCloudLayout = vi.fn();
    const onRefreshCloudLayouts = vi.fn();

    render(
      <MacLocalConnectionHubPopover
        open
        currentWindowId="win-1"
        currentDisplayId={1}
        displays={DISPLAYS}
        instances={INSTANCES}
        profiles={[{ id: 'p1', name: 'Office', updatedAt: 1, groups: [] } as never]}
        relayUsername="jason"
        cloudLayouts={[
          {
            id: 'cloud-1',
            name: 'Dual Studio',
            version: 1,
            updatedAt: 1,
            contentHash: 'h',
            groups: [],
          } as never,
        ]}
        onClose={vi.fn()}
        onRefresh={vi.fn()}
        onHighlightWindow={vi.fn()}
        onApplyWindowLayoutPreset={vi.fn()}
        onOpenConnectionLauncher={vi.fn()}
        onSaveProfile={vi.fn()}
        onRestoreProfile={vi.fn()}
        onDeleteProfile={vi.fn()}
        onRefreshCloudLayouts={onRefreshCloudLayouts}
        onDownloadCloudLayout={onDownloadCloudLayout}
        onOpenRelayLogin={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByTestId('mac-hub-tab-sync'));
    expect(onRefreshCloudLayouts).toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '下载应用' }));
    expect(onDownloadCloudLayout).toHaveBeenCalledWith('cloud-1');
  });
});
