// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TerminalTabWizard } from '@zterm/shared/workspace/terminal-tab-wizard';
import { ModularShellHost } from '../../ModularShellHost';
import { STORAGE_KEYS } from '../types';

if (typeof globalThis.ResizeObserver === 'undefined') {
  globalThis.ResizeObserver = class ResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

afterEach(() => {
  cleanup();
});

describe('UnifiedFourCornerShell (M1 interactive mock shell)', () => {
  it('lets the user retry or cancel when the new-tab action fails before accepting a tab', () => {
    const openHost = vi.fn()
      .mockImplementationOnce(() => { throw new Error('local open failed'); })
      .mockReturnValueOnce(false)
      .mockReturnValue(true);
    const close = vi.fn();
    render(<TerminalTabWizard
      hosts={[{ id: 'saved', name: 'Saved Host', sessionName: 'work' }]}
      openHost={openHost}
      onClose={close}
      locale="zh"
      buttonClassName=""
    />);

    fireEvent.click(screen.getByRole('button', { name: '终端' }));
    fireEvent.click(screen.getByRole('button', { name: 'Saved Host · work' }));
    expect(screen.getByRole('status').textContent).toContain('无法打开');
    expect(close).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: '取消' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '返回' }));
    fireEvent.click(screen.getByRole('button', { name: '终端' }));
    expect(screen.queryByRole('status')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Saved Host · work' }));
    expect(screen.getByRole('status').textContent).toContain('无法打开');
    fireEvent.click(screen.getByRole('button', { name: 'Saved Host · work' }));
    expect(close).toHaveBeenCalledOnce();
    expect(close).toHaveBeenCalledWith('opened');
  });

  it('survives React.StrictMode double mount/cleanup/remount without losing operators or crashing', () => {
    render(
      <React.StrictMode>
        <ModularShellHost viewportOverride={{ widthPx: 1180, heightPx: 820 }} />
      </React.StrictMode>,
    );

    expect(screen.getByTestId('mock-tui-stage')).toBeTruthy();
    expect(screen.getByTestId('corner-trigger-tl').textContent).toContain('TUI');
    expect(screen.getByTestId('corner-trigger-tr').textContent).toContain('dev-claude');

    fireEvent.click(screen.getByTestId('corner-trigger-tl'));
    expect(screen.getByTestId('shell-overlay-surface').getAttribute('data-slot')).toBe('tl');
    fireEvent.click(screen.getByTestId('switch-module-monitor'));
    expect(screen.getByTestId('mock-monitor-stage')).toBeTruthy();
  });

  it('renders full-screen TUI stage with 4 floating corner triggers and dismisses overlays on blank backdrop click or Escape', () => {
    render(<ModularShellHost viewportOverride={{ widthPx: 390, heightPx: 844 }} />);

    expect(screen.getByTestId('unified-four-corner-shell').getAttribute('data-viewport-mode')).toBe(
      'phone-portrait',
    );
    expect(screen.getByTestId('mock-tui-stage')).toBeTruthy();
    expect(screen.getByTestId('corner-trigger-tl')).toBeTruthy();
    expect(screen.getByTestId('corner-trigger-tr')).toBeTruthy();
    expect(screen.getByTestId('corner-trigger-bl')).toBeTruthy();
    expect(screen.getByTestId('corner-trigger-br')).toBeTruthy();
    expect(screen.queryByTestId('shell-overlay-surface')).toBeNull();

    fireEvent.click(screen.getByTestId('corner-trigger-tr'));
    expect(screen.getByTestId('shell-overlay-surface').getAttribute('data-slot')).toBe('tr');
    fireEvent.click(screen.getByTestId('shell-overlay-backdrop'));
    expect(screen.queryByTestId('shell-overlay-surface')).toBeNull();

    fireEvent.click(screen.getByTestId('corner-trigger-bl'));
    expect(screen.getByTestId('shell-overlay-surface').getAttribute('data-slot')).toBe('bl');
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByTestId('shell-overlay-surface')).toBeNull();
  });

  it('auto-dismisses corner drawers on commit and switches zero-coupled modules cleanly', async () => {
    const onExit = vi.fn();
    render(
      <ModularShellHost
        viewportOverride={{ widthPx: 390, heightPx: 844 }}
        onExitModularShell={onExit}
      />,
    );

    fireEvent.click(screen.getByTestId('corner-trigger-tr'));
    fireEvent.click(screen.getByTestId('tui-session-api-server'));
    expect(screen.queryByTestId('shell-overlay-surface')).toBeNull();
    expect(screen.getByTestId('corner-trigger-tr').textContent).toContain('api-server');

    fireEvent.click(screen.getByTestId('corner-trigger-tl'));
    fireEvent.click(screen.getByTestId('switch-module-stream'));
    expect(screen.queryByTestId('shell-overlay-surface')).toBeNull();
    expect(screen.getByTestId('mock-stream-stage')).toBeTruthy();

    fireEvent.click(screen.getByTestId('corner-trigger-tl'));
    fireEvent.click(screen.getByTestId('switch-module-monitor'));
    expect(screen.getByTestId('mock-monitor-stage')).toBeTruthy();

    fireEvent.click(screen.getByTestId('corner-trigger-bl'));
    fireEvent.click(screen.getByTestId('monitor-ping-rcc'));
    const diagBanner = await screen.findByTestId('monitor-diagnostic-banner');
    expect(diagBanner.textContent).toContain('rcc-main');

    fireEvent.click(screen.getByTestId('corner-trigger-tl'));
    fireEvent.click(screen.getByTestId('exit-modular-shell-btn'));
    expect(onExit).toHaveBeenCalledTimes(1);
  });

  it('supports tablet landscape 3-pane split (1+2) and rebinds 4 corner triggers when tapping another pane', () => {
    render(<ModularShellHost viewportOverride={{ widthPx: 1180, heightPx: 820 }} />);

    expect(screen.getByTestId('unified-four-corner-shell').getAttribute('data-viewport-mode')).toBe(
      'tablet-landscape',
    );

    fireEvent.click(screen.getByTestId('corner-trigger-tl'));
    fireEvent.click(screen.getByTestId('switch-layout-1+2'));
    expect(screen.queryByTestId('shell-overlay-surface')).toBeNull();

    expect(screen.getByTestId('shell-center-stage').getAttribute('data-layout')).toBe('1+2');
    expect(screen.getByTestId('mock-tui-stage')).toBeTruthy();
    expect(screen.getByTestId('mock-stream-stage')).toBeTruthy();
    expect(screen.getByTestId('mock-monitor-stage')).toBeTruthy();

    expect(screen.getByTestId('corner-trigger-tl').textContent).toContain('TUI');

    fireEvent.pointerDown(screen.getByTestId('shell-pane-win-3'));
    expect(screen.getByTestId('shell-pane-win-3').getAttribute('data-focused')).toBe('true');
    expect(screen.getByTestId('corner-trigger-tl').textContent).toContain('监控');
  });

  it('exposes full v1-style TUI quickbar actions with explicit collapse and unified ephemeral config center', () => {
    render(<ModularShellHost viewportOverride={{ widthPx: 1180, heightPx: 820 }} />);

    fireEvent.click(screen.getByTestId('corner-trigger-bl'));
    expect(screen.getByTestId('tui-quickbar-panel')).toBeTruthy();
    fireEvent.click(screen.getByTestId('tui-qkey-copy'));
    fireEvent.click(screen.getByTestId('tui-qtool-line-numbers'));
    expect(screen.getByTestId('mock-tui-stage').textContent).toContain('COPY MODE');
    expect(screen.getByTestId('mock-tui-stage').textContent).toContain('行号 ON');

    fireEvent.click(screen.getByTestId('tui-quickbar-collapse-btn'));
    expect(screen.queryByTestId('tui-quickbar-panel')).toBeNull();

    fireEvent.click(screen.getByTestId('corner-trigger-tl'));
    fireEvent.click(screen.getByTestId('open-config-sheet-btn'));
    expect(screen.getByTestId('shell-config-sheet').getAttribute('data-layout')).toBe('tablet');

    fireEvent.click(screen.getByTestId('config-tab-terminal'));
    fireEvent.click(screen.getByRole('button', { name: '立体' }));
    expect(document.documentElement.dataset.controlDepth).toBe('raised');
    fireEvent.click(screen.getByRole('button', { name: '平面' }));
    expect(document.documentElement.dataset.controlDepth).toBe('flat');
    fireEvent.click(screen.getByTestId('config-tab-monitor'));
    expect(screen.getByTestId('shell-config-sheet').textContent).toContain('OpenWrt');

    fireEvent.click(screen.getByTestId('shell-config-backdrop'));
    expect(screen.queryByTestId('shell-config-sheet')).toBeNull();
  });

  it('connects to a live TuiRuntimePort, renders live stage, and dispatches exact VT escape sequences', () => {
    const sentInputs: Array<{ sessionId: string; sequence: string }> = [];
    const connectedHosts: string[] = [];
    let activeSessionId: string | null = 'live-sess-1';
    const listeners = new Set<() => void>();

    const livePort = {
      getSnapshot: () => ({
        mode: 'live' as const,
        hosts: [{ hostId: 'h-mac', name: 'Mac Studio', address: '192.168.1.10:3001' }],
        sessions: [
          {
            sessionId: 'live-sess-1',
            hostId: 'h-mac',
            hostName: 'Mac Studio',
            title: 'main-tmux',
            status: 'connected' as const,
          },
        ],
        activeSessionId,
        activeHostName: 'Mac Studio',
        connectionState: 'connected' as const,
      }),
      subscribe: (listener: () => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      connectHost: (hostId: string) => {
        connectedHosts.push(hostId);
      },
      selectSession: (sessionId: string) => {
        activeSessionId = sessionId;
        listeners.forEach((l) => l());
      },
      closeSession: () => undefined,
      reconnectSession: () => undefined,
      sendInput: (sessionId: string, sequence: string) => {
        sentInputs.push({ sessionId, sequence });
      },
      renderStage: ({ sessionId, showLineNumbers }: { sessionId: string; showLineNumbers: boolean }) => (
        <div data-testid="injected-live-terminal-view">
          LIVE:{sessionId}:LN={String(showLineNumbers)}
        </div>
      ),
    };

    render(
      <ModularShellHost
        viewportOverride={{ widthPx: 390, heightPx: 844 }}
        tuiRuntimePortOverride={livePort}
      />,
    );

    expect(screen.getByTestId('injected-live-terminal-view').textContent).toBe(
      'LIVE:live-sess-1:LN=false',
    );
    expect(screen.getByTestId('corner-trigger-tl').textContent).toContain('TUI · 实时');

    // Quickbar Esc + Tab should dispatch exact VT bytes to live session
    fireEvent.click(screen.getByTestId('corner-trigger-bl'));
    fireEvent.click(screen.getByTestId('tui-qkey-esc'));
    fireEvent.click(screen.getByTestId('tui-qkey-tab'));
    fireEvent.click(screen.getByTestId('tui-qtool-line-numbers'));
    expect(screen.getByTestId('injected-live-terminal-view').textContent).toBe(
      'LIVE:live-sess-1:LN=true',
    );

    // Command bar submits with carriage return
    fireEvent.click(screen.getByTestId('corner-trigger-br'));
    fireEvent.change(screen.getByTestId('tui-command-input'), { target: { value: 'ls -la' } });
    fireEvent.click(screen.getByTestId('tui-send-command-btn'));

    expect(sentInputs).toEqual([
      { sessionId: 'live-sess-1', sequence: '\x1b' },
      { sessionId: 'live-sess-1', sequence: '\t' },
      { sessionId: 'live-sess-1', sequence: 'ls -la\r' },
    ]);

    // Connect saved host via TR drawer
    fireEvent.click(screen.getByTestId('corner-trigger-tr'));
    fireEvent.click(screen.getByTestId('tui-live-host-h-mac'));
    expect(connectedHosts).toEqual(['h-mac']);
  });

  it('restores persisted open tabs under React.StrictMode with real SessionProvider, binds live session, and never leaves a pure black void', async () => {
    window.localStorage.clear();
    window.localStorage.setItem(
      STORAGE_KEYS.HOSTS,
      JSON.stringify([
        {
          id: 'host-mac-studio',
          createdAt: 1700000000000,
          name: 'Mac Studio',
          bridgeHost: '127.0.0.1',
          bridgePort: 3001,
          sessionName: 'default',
          authType: 'password',
          tags: [],
          pinned: false,
        },
      ]),
    );
    window.localStorage.setItem(
      STORAGE_KEYS.OPEN_TABS,
      JSON.stringify([
        {
          sessionId: 'persisted-tab-1',
          hostId: 'host-mac-studio',
          connectionName: 'Mac Studio',
          bridgeHost: '127.0.0.1',
          bridgePort: 3001,
          sessionName: 'default',
          title: 'default',
          createdAt: 1700000000000,
        },
      ]),
    );
    window.localStorage.setItem(STORAGE_KEYS.ACTIVE_SESSION, 'persisted-tab-1');

    render(
      <React.StrictMode>
        <ModularShellHost viewportOverride={{ widthPx: 1280, heightPx: 800 }} />
      </React.StrictMode>,
    );

    const liveStage = await screen.findByTestId('live-tui-terminal-stage', undefined, {
      timeout: 4000,
    });
    expect(liveStage.querySelector('.wterm')).toBeTruthy();

    const banner = await screen.findByTestId('live-tui-connection-banner');
    expect(banner.textContent).toContain('Mac Studio');
    expect(banner.textContent).toContain('立即重连');

    window.localStorage.clear();
  });
});
