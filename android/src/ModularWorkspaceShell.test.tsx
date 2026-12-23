// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ModularShellHost } from './ModularShellHost';
import type { TuiRuntimePort, TuiRuntimeSnapshot, TuiStageRenderInput } from './modules/tui';

if (typeof globalThis.ResizeObserver === 'undefined') {
  globalThis.ResizeObserver = class ResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

function createMockTuiPort(): TuiRuntimePort {
  let snapshot: TuiRuntimeSnapshot = {
    mode: 'live',
    hosts: [{ hostId: 'h1', name: 'Host One', address: '127.0.0.1' }],
    sessions: [
      { sessionId: 's1', hostId: 'h1', hostName: 'Host One', title: '终端 1', status: 'connected' },
      { sessionId: 's2', hostId: 'h1', hostName: 'Host One', title: '终端 2', status: 'connected' },
    ],
    activeSessionId: 's1',
    activeHostName: 'Host One',
    connectionState: 'connected',
  };
  const listeners = new Set<() => void>();
  const emit = () => { listeners.forEach((listener) => listener()); };
  return {
    getSnapshot: () => snapshot,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    connectHost: () => {},
    selectSession: (sessionId) => {
      snapshot = { ...snapshot, activeSessionId: sessionId };
      emit();
    },
    closeSession: () => {},
    reconnectSession: () => {},
    sendInput: () => {},
    renderStage: (input: TuiStageRenderInput) => (
      <div data-testid="modular-live-tui" data-session={input.sessionId}>{input.sessionId}</div>
    ),
  };
}

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  cleanup();
});

describe('ModularWorkspaceShell parity', () => {
  it('renders workspace tabs and legacy TUI panes with live session binding', async () => {
    const port = createMockTuiPort();
    render(
      <ModularShellHost
        disableLiveProvider
        tuiRuntimePortOverride={port}
        viewportOverride={{ widthPx: 390, heightPx: 844 }}
      />,
    );
    await waitFor(() => {
      expect(screen.getByTestId('modular-workspace-topbar')).toBeTruthy();
      expect(screen.getByTestId('modular-workspace-grid')).toBeTruthy();
      expect(screen.getByTestId('modular-live-tui').getAttribute('data-session')).toBe('s1');
    });
    expect(screen.getByText('工作区 1').getAttribute('aria-current')).toBe('page');
  });

  it('creates a new workspace tab through layout editor and supports batch layout', async () => {
    const port = createMockTuiPort();
    render(
      <ModularShellHost
        disableLiveProvider
        tuiRuntimePortOverride={port}
        viewportOverride={{ widthPx: 820, heightPx: 1180 }}
      />,
    );
    await waitFor(() => expect(screen.getByTestId('modular-workspace-grid')).toBeTruthy());

    fireEvent.click(screen.getByRole('button', { name: '新建工作区' }));
    await waitFor(() => expect(screen.getByTestId('workspace-layout-editor')).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: '选择主机' }));
    await waitFor(() => expect(screen.getByTestId('modular-workspace-picker')).toBeTruthy());
    fireEvent.click(screen.getByTestId('mw-picker-tui-s2'));
    await waitFor(() => expect(screen.getByTitle('s2')).toBeTruthy());
    fireEvent.click(document.querySelector('.wle-apply')!);
    await waitFor(() => {
      expect(screen.getByText('工作区 2')).toBeTruthy();
      expect(screen.getByTestId('modular-live-tui').getAttribute('data-session')).toBe('s2');
    });

    fireEvent.click(screen.getByRole('button', { name: '工作区菜单' }));
    fireEvent.click(screen.getByTestId('modular-workspace-edit-layout'));
    await waitFor(() => expect(screen.getByTestId('workspace-layout-editor')).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: /左大右三/ }));
    fireEvent.click(screen.getByTestId('workspace-layout-batch-add'));
    await waitFor(() => expect(screen.getByTestId('modular-workspace-picker')).toBeTruthy());
    fireEvent.click(screen.getByTestId('mw-picker-tui-s1'));
    fireEvent.click(screen.getByTestId('mw-picker-confirm'));
    await waitFor(() => expect(screen.queryByTestId('modular-workspace-picker')).toBeNull());
    fireEvent.click(document.querySelector('.wle-apply')!);
    await waitFor(() => {
      expect(screen.getByTestId('modular-workspace-grid').getAttribute('data-layout')).toBe('left');
      expect(screen.getAllByTestId(/^modular-workspace-cell-/).length).toBe(2);
    });
    const focusChips = Array.from(document.querySelectorAll('.zshell-pane-focus-chip')).map((el) => el.textContent ?? '');
    expect(focusChips.some((label) => label.includes('终端 1'))).toBe(true);
    expect(focusChips.some((label) => label.includes('终端 2'))).toBe(true);
  });

  it('minimizes to orb, switches to neighbor workspace, and restores the original pane', async () => {
    const port = createMockTuiPort();
    render(
      <ModularShellHost
        disableLiveProvider
        tuiRuntimePortOverride={port}
        viewportOverride={{ widthPx: 390, heightPx: 844 }}
      />,
    );
    await waitFor(() => expect(screen.getByTestId('modular-workspace-grid')).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: '新建工作区' }));
    fireEvent.click(screen.getByRole('button', { name: '选择主机' }));
    fireEvent.click(screen.getByTestId('mw-picker-tui-s2'));
    fireEvent.click(document.querySelector('.wle-apply')!);
    await waitFor(() => {
      expect(screen.getByText('工作区 2').getAttribute('aria-current')).toBe('page');
      expect(screen.getByTestId('modular-live-tui').getAttribute('data-session')).toBe('s2');
    });

    fireEvent.click(screen.getByTestId('workspace-toggle-floating-window'));
    await waitFor(() => expect(screen.getByTestId('workspace-floating-window')).toBeTruthy());
    const sourceSwitcher = screen.getByTestId('workspace-floating-source-switcher') as HTMLSelectElement;
    const selectedSource = sourceSwitcher.options[sourceSwitcher.selectedIndex]?.textContent ?? '';
    expect(selectedSource).toContain('终端 2');
    expect(selectedSource).toContain('Host One');
    fireEvent.click(screen.getByTestId('workspace-floating-close'));
    await waitFor(() => expect(screen.queryByTestId('workspace-floating-window')).toBeNull());

    fireEvent.click(screen.getByTestId('workspace-minimize-to-orb'));
    await waitFor(() => {
      expect(screen.getByTestId('workspace-floating-orb')).toBeTruthy();
      expect(screen.getByText('工作区 1').getAttribute('aria-current')).toBe('page');
    });
    const orb = screen.getByTestId('workspace-floating-orb');
    fireEvent.pointerDown(orb, { pointerId: 1, clientX: 10, clientY: 10 });
    fireEvent.pointerUp(orb, { pointerId: 1, clientX: 10, clientY: 10 });
    await waitFor(() => {
      expect(screen.queryByTestId('workspace-floating-orb')).toBeNull();
      expect(screen.getByText('工作区 2').getAttribute('aria-current')).toBe('page');
      expect(screen.getByTestId('modular-live-tui').getAttribute('data-session')).toBe('s2');
    });
  });
});
