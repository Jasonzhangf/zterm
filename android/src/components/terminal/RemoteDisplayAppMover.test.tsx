// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RemoteWindowStreamTargetManifest } from '../../lib/types';
import { RemoteDisplayAppMover } from './RemoteDisplayAppMover';

afterEach(() => { cleanup(); });

function target(
  id: string,
  overrides: Partial<RemoteWindowStreamTargetManifest> & {
    videoTarget?: Partial<RemoteWindowStreamTargetManifest['videoTarget']>;
  } = {},
): RemoteWindowStreamTargetManifest {
  return {
    streamTargetId: id,
    streamMode: 'interactive',
    focusPolicy: 'bring-to-focus',
    inputRoute: 'os-event',
    inputTarget: { kind: 'app-window' },
    capture: {
      source: 'ScreenCaptureKit',
      coordinateSpace: 'macos-top-left-px',
      scale: 1,
      createdAt: '2026-12-16T00:00:00Z',
    },
    ...overrides,
    videoTarget: {
      kind: 'app-window',
      appBundleId: 'com.google.antigravity',
      pid: 100,
      windowId: '200',
      title: 'Antigravity',
      ownerName: 'Antigravity',
      windowBoundsTopLeftPx: { x: 0, y: 0, width: 900, height: 700 },
      cropRectTopLeftPx: { x: 0, y: 0, width: 900, height: 700 },
      ...overrides.videoTarget,
    },
  };
}

describe('RemoteDisplayAppMover', () => {
  it('renders nothing for ordinary app window targets', () => {
    const app = target('app-window:100:200');
    const { container } = render(
      <RemoteDisplayAppMover
        activeTarget={app}
        targets={[app]}
        streamId="s1"
        bottomOffsetPx={80}
        onMoveAppToDisplay={vi.fn()}
      />,
    );
    expect(container.firstChild).toBeNull();
  });

  it('moves selected app without fullscreen on physical displays', () => {
    const bounds = { x: 0, y: 0, width: 900, height: 700 };
    const display = target('app-window:0:display:8', {
      videoTarget: { kind: 'app-window', pid: 0, windowId: 'display:8', appBundleId: 'com.zterm.desktop', title: '主显示器', windowBoundsTopLeftPx: bounds },
    });
    const app = target('app-window:100:200');
    const onMove = vi.fn();
    const onRefresh = vi.fn();

    render(
      <RemoteDisplayAppMover
        activeTarget={display}
        targets={[display, app]}
        streamId="s-phys"
        bottomOffsetPx={80}
        onMoveAppToDisplay={onMove}
        onRefreshTargets={onRefresh}
      />,
    );

    const btn = screen.getByTestId('remote-display-app-mover-btn');
    expect(btn.textContent).toBe('移入应用');
    fireEvent.click(btn);
    expect(onRefresh).toHaveBeenCalledTimes(1);
    const item = screen.getByTestId('remote-display-app-mover-item');
    fireEvent.click(item);
    expect(onMove).toHaveBeenCalledWith(app, false);
  });

  it('moves selected app AND makes it fullscreen on virtual displays', () => {
    const bounds = { x: 0, y: 0, width: 1280, height: 800 };
    const vdisplay = target('app-window:0:display:virtual:1280x800', {
      videoTarget: {
        kind: 'app-window',
        pid: 0,
        windowId: 'display:virtual:1280x800',
        appBundleId: 'com.zterm.virtual-display',
        title: '触控扩展屏',
        windowBoundsTopLeftPx: bounds,
      },
    });
    const app = target('app-window:466:71', {
      videoTarget: {
        kind: 'app-window',
        pid: 466,
        windowId: '71',
        appBundleId: 'com.googlecode.iterm2',
        ownerName: 'iTerm',
        title: 'zsh',
        windowBoundsTopLeftPx: bounds,
      },
    });
    const onMove = vi.fn();

    render(
      <RemoteDisplayAppMover
        activeTarget={vdisplay}
        targets={[vdisplay, app]}
        streamId="s-virt"
        bottomOffsetPx={80}
        onMoveAppToDisplay={onMove}
      />,
    );

    const btn = screen.getByTestId('remote-display-app-mover-btn');
    expect(btn.textContent).toBe('移入全屏');
    fireEvent.click(btn);
    fireEvent.click(screen.getByTestId('remote-display-app-mover-item'));
    expect(onMove).toHaveBeenCalledWith(app, true);
  });

  it('reports control channel failure and real host result asynchronously', () => {
    const bounds = { x: 0, y: 0, width: 1280, height: 800 };
    const vdisplay = target('app-window:0:display:virtual:1280x800', {
      videoTarget: { kind: 'app-window', pid: 0, windowId: 'display:virtual:1280x800', appBundleId: 'com.zterm.virtual-display', title: '触控扩展屏', windowBoundsTopLeftPx: bounds },
    });
    const app = target('app-window:466:71', {
      videoTarget: { kind: 'app-window', pid: 466, windowId: '71', appBundleId: 'com.googlecode.iterm2', ownerName: 'iTerm', title: 'zsh', windowBoundsTopLeftPx: bounds },
    });
    const listenerRef: { current: ((msg: { type?: string; payload?: unknown }) => void) | null } = { current: null };
    const onMove = vi.fn().mockReturnValueOnce(false).mockReturnValueOnce(true);

    render(
      <RemoteDisplayAppMover
        activeTarget={vdisplay}
        targets={[vdisplay, app]}
        streamId="s-virt"
        bottomOffsetPx={80}
        onMoveAppToDisplay={onMove}
        onRemoteWindowMessage={(next) => {
          listenerRef.current = next;
          return () => { listenerRef.current = null; };
        }}
      />,
    );

    fireEvent.click(screen.getByTestId('remote-display-app-mover-btn'));
    fireEvent.click(screen.getByTestId('remote-display-app-mover-item'));
    expect(screen.getByTestId('remote-display-app-mover-feedback').textContent).toBe('移入失败：控制通道未就绪');

    fireEvent.click(screen.getByTestId('remote-display-app-mover-btn'));
    fireEvent.click(screen.getByTestId('remote-display-app-mover-item'));
    expect(screen.getByTestId('remote-display-app-mover-feedback').textContent).toBe('正在移入：iTerm...');

    act(() => {
      listenerRef.current?.({ type: 'remote-window-move-app-to-display-result', payload: { requestId: 'm1', ok: true, fullscreen: true } });
    });
    expect(screen.getByTestId('remote-display-app-mover-feedback').textContent).toBe('已移入并全屏：iTerm');
  });
});
