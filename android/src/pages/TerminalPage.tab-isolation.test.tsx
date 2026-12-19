// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ComponentProps } from 'react';
import { STORAGE_KEYS, type Session, TerminalResizeHandler, TerminalViewportChangeHandler } from '../lib/types';
import type { TerminalQuickBarProps } from '../components/terminal/TerminalQuickBar';
import { TerminalPage as TerminalPageBase } from './TerminalPage';
import { TerminalSessionDrawer } from '../components/terminal/TerminalSessionDrawer';
import { renderTerminalShellUi } from '../lib/plugin-host/terminal-shell-ui-plugin';

// TerminalPage reads attachment counts from SessionContext (badge/drawer).
// These page-level tests render TerminalPage directly without the app-level
// SessionProvider, so provide the minimal session facade the page consumes.
vi.mock('../contexts/SessionContext', () => ({
  useSession: () => ({
    getPendingAttachmentCount: () => 0,
    getPendingAttachments: () => [],
  }),
}));

vi.mock('@capacitor/core', () => ({
  Capacitor: {
    getPlatform: () => 'web',
    isNativePlatform: () => false,
  },
  registerPlugin: () => ({
    show: vi.fn(async () => ({})),
    hide: vi.fn(async () => undefined),
    blur: vi.fn(async () => undefined),
    getState: vi.fn(async () => ({})),
    debugEmitInput: vi.fn(async () => ({})),
    addListener: vi.fn(async () => ({ remove: vi.fn() })),
  }),
}));

vi.mock('@capacitor/keyboard', () => ({
  Keyboard: {
    addListener: vi.fn(async () => ({ remove: vi.fn() })),
    hide: vi.fn(async () => undefined),
    show: vi.fn(async () => undefined),
  },
}));

vi.mock('../components/terminal/TerminalHeader', () => ({
  TerminalHeader: ({
    paneGroups,
    onOpenQuickTabPicker,
  }: {
    paneGroups?: Array<{
      paneId: string;
      sessions: Array<{ id: string }>;
      activeSessionId: string | null;
      isActivePane: boolean;
    }>;
    onOpenQuickTabPicker?: (paneId?: string) => void;
  }) => (
    <div data-testid="terminal-header">
      <div data-testid="terminal-header-pane-groups">
        {(paneGroups || []).map((group) => (
          <div key={group.paneId} data-testid={`terminal-header-pane-group-${group.paneId}`}>
            {group.sessions.map((session) => (
              <span key={session.id} data-testid={`terminal-header-tab-${session.id}`}>{session.id}</span>
            ))}
          </div>
        ))}
      </div>
      <button type="button" onClick={() => onOpenQuickTabPicker?.('pane-2')}>
        open-quick-picker-pane-2
      </button>
    </div>
  ),
}));

vi.mock('../components/terminal/TabManagerSheet', () => ({
  TabManagerSheet: () => null,
}));

const renderQuickBar = (props: TerminalQuickBarProps) => (
  <div
    data-testid="terminal-quickbar"
    data-active-session-id={props.activeSessionId || ''}
    data-session-draft={props.sessionDraft || ''}
    data-split-available={props.splitAvailable ? 'true' : 'false'}
    data-split-visible={props.splitVisible ? 'true' : 'false'}
  >
    <button type="button" onClick={() => props.onSendSequence?.('quick-seq')}>send-quick</button>
    <button type="button" onClick={() => props.onSessionDraftChange?.('draft-next')}>change-draft</button>
    <button type="button" onClick={() => props.onSessionDraftSend?.('draft-send')}>send-draft</button>
    <button type="button" onClick={() => props.onToggleSplitLayout?.()}>toggle-split</button>
    <button type="button" onClick={() => props.onCycleSplitPane?.()}>cycle-split</button>
    <button type="button" onClick={() => props.onMeasuredHeightChange?.(180)}>measure-quickbar</button>
    <button type="button" onClick={() => props.onMeasuredHeightChange?.(0)}>collapse-quickbar</button>
  </div>
);

vi.mock('../components/TerminalView', () => ({
  TerminalView: ({
    sessionId,
    active,
    onInput,
    onResize,
    onWidthModeChange,
    onViewportChange,
    widthMode,
  }: {
    sessionId: string;
    active?: boolean;
    onInput?: (sessionId: string, data: string) => void;
    onResize?: TerminalResizeHandler;
    onWidthModeChange?: (sessionId: string, mode: 'adaptive-phone' | 'mirror-fixed', cols?: number | null) => void;
    onViewportChange?: TerminalViewportChangeHandler;
    widthMode?: 'adaptive-phone' | 'mirror-fixed';
  }) => (
    <div
      data-testid={`terminal-view-${sessionId}`}
      data-active={active ? 'true' : 'false'}
      data-has-oninput={onInput ? 'true' : 'false'}
      data-has-onresize={onResize ? 'true' : 'false'}
      data-has-onwidthmodechange={onWidthModeChange ? 'true' : 'false'}
      data-has-onviewport={onViewportChange ? 'true' : 'false'}
      data-width-mode={widthMode || 'adaptive-phone'}
    >
      <button type="button" onClick={() => onInput?.(sessionId, `typed:${sessionId}`)}>
        input-{sessionId}
      </button>
      <button type="button" onClick={() => onResize?.(sessionId, 81, 25)}>
        resize-{sessionId}
      </button>
      <button type="button" onClick={() => onWidthModeChange?.(sessionId, widthMode || 'adaptive-phone', 81)}>
        widthmode-{sessionId}
      </button>
      <button
        type="button"
        onClick={() =>
          onViewportChange?.(sessionId, { mode: 'follow', viewportEndIndex: 120, viewportRows: 24 })
        }
      >
        viewport-{sessionId}
      </button>
    </div>
  ),
}));

function TerminalPage(props: ComponentProps<typeof TerminalPageBase>) {
  return (
    <TerminalPageBase
      {...props}
      renderQuickBar={renderQuickBar}
      renderTerminalShell={renderTerminalShellUi}
      renderSessionDrawer={(drawerProps) => <TerminalSessionDrawer {...drawerProps} />}
    />
  );
}

function makeSession(id: string): Session {
  return {
    id,
    hostId: `host-${id}`,
    connectionName: `conn-${id}`,
    bridgeHost: '100.127.23.27',
    bridgePort: 3333,
    sessionName: `tmux-${id}`,
    title: `tab-${id}`,
    ws: null,
    state: 'connected',
    hasUnread: false,
    createdAt: 1,
  };
}

describe('TerminalPage tab isolation', () => {
  beforeEach(() => {
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
    const storageBacking = new Map<string, string>();
    const storageShim = {
      get length() {
        return storageBacking.size;
      },
      clear() {
        storageBacking.clear();
      },
      getItem(key: string) {
        return storageBacking.has(key) ? storageBacking.get(key)! : null;
      },
      key(index: number) {
        return Array.from(storageBacking.keys())[index] ?? null;
      },
      removeItem(key: string) {
        storageBacking.delete(key);
      },
      setItem(key: string, value: string) {
        storageBacking.set(key, String(value));
      },
    } as Storage;
    vi.stubGlobal('localStorage', storageShim);
    localStorage.clear();
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1200 });
    Object.defineProperty(window, 'visualViewport', {
      configurable: true,
      value: {
        width: 1200,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      },
    });
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  it('splits from the real phone pane header and cancels layout controls without closing sessions or changing the draft target', () => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 320 });
    const heightDescriptor = Object.getOwnPropertyDescriptor(document.documentElement, 'clientHeight');
    Object.defineProperty(document.documentElement, 'clientHeight', { configurable: true, value: 844 });
    Object.defineProperty(window, 'visualViewport', { configurable: true, value: { width: 320, height: 844, addEventListener: vi.fn(), removeEventListener: vi.fn() } });
    const sessions = [makeSession('s1')];
    const onCloseSession = vi.fn();
    const onSwitchSession = vi.fn();
    try {
      render(<TerminalPage sessions={sessions} activeSession={sessions[0]} onSwitchSession={onSwitchSession}
        onMoveSession={vi.fn()} onRenameSession={vi.fn()} onCloseSession={onCloseSession}
        onOpenConnections={vi.fn()} onOpenQuickTabPicker={vi.fn()} onResize={vi.fn()}
        onTerminalInput={vi.fn()} onTerminalViewportChange={vi.fn()} quickActions={[]} shortcutActions={[]}
        sessionDraft="keep this draft" terminalWidthMode="adaptive-phone" />);
      const terminal = screen.getByTestId('terminal-view-s1');
      fireEvent.click(screen.getByRole('button', { name: '拆分窗格' }));
      fireEvent.click(screen.getByRole('button', { name: '返回收起' }));
      expect(screen.getByTestId('terminal-view-s1')).toBe(terminal);
      expect(screen.getByTestId('terminal-quickbar').getAttribute('data-session-draft')).toBe('keep this draft');
      fireEvent.click(screen.getByRole('button', { name: '拆分窗格' }));
      fireEvent.click(screen.getByRole('button', { name: '向下拆分' }));
      expect(screen.getByTestId('terminal-quickbar').getAttribute('data-split-visible')).toBe('true');
      expect(screen.getByTestId('terminal-view-s1').getAttribute('data-has-oninput')).toBe('true');
      expect(screen.getByRole('button', { name: '选择 Pane 2 的 session' })).toBeTruthy();
      expect(onCloseSession).not.toHaveBeenCalled();
      expect(onSwitchSession).not.toHaveBeenCalled();
    } finally {
      if (heightDescriptor) Object.defineProperty(document.documentElement, 'clientHeight', heightDescriptor);
      else Reflect.deleteProperty(document.documentElement, 'clientHeight');
    }
  });

  it('restores the visible TUI runtime owner when returning from another workspace', async () => {
    const sessions = [makeSession('s1'), makeSession('s2')];
    const onSwitchSession = vi.fn();
    const onTerminalInput = vi.fn();
    render(<TerminalPage sessions={sessions} activeSession={sessions[0]} onSwitchSession={onSwitchSession}
      workspaceId="second" workspaceLayout={{ activePaneId: 'p', panes: [{
        id: 'p', size: 1, activeTabId: 'tab-s2', tabs: [{ id: 'tab-s2', sessionId: 's2' }],
      }] }}
      onMoveSession={vi.fn()} onRenameSession={vi.fn()} onCloseSession={vi.fn()}
      onOpenConnections={vi.fn()} onOpenQuickTabPicker={vi.fn()} onResize={vi.fn()}
      onTerminalInput={onTerminalInput} onTerminalViewportChange={vi.fn()} quickActions={[]} shortcutActions={[]}
      sessionDraft="" terminalWidthMode="adaptive-phone" />);
    expect(screen.queryByTestId('terminal-view-s1')).toBeNull();
    fireEvent.click(screen.getByText('input-s2'));
    expect(onTerminalInput).toHaveBeenCalledWith('s2', 'typed:s2');
    await waitFor(() => expect(onSwitchSession).toHaveBeenCalledWith('s2'));
  });

  it('promotes each preview, opens an empty slot and restores the remaining stream', () => {
    const change = vi.fn();
    const pick = vi.fn();
    const panes = ['A', 'B', 'C', 'D'].map(id => ({ id, size: 0.25, activeTabId: id,
      tabs: [{ id, sessionId: '', content: { kind: 'stream' as const, connectionRef: 'host', targetRef: id } }] }));
    const page = (layout: import('../lib/types').AndroidWorkspaceState) =>
      <TerminalPage sessions={[]} activeSession={null} onSwitchSession={vi.fn()}
        workspaceId="work" workspaceTabs={[{ id: 'work', title: 'Work', active: true }]}
        onWorkspaceLayoutChange={change} onWorkspaceAdd={vi.fn()} onWorkspaceSelect={vi.fn()}
        onAddWorkspaceContent={pick} workspaceLayout={layout}
        onMoveSession={vi.fn()} onRenameSession={vi.fn()} onCloseSession={vi.fn()}
        onOpenConnections={vi.fn()} onOpenQuickTabPicker={vi.fn()} onResize={vi.fn()}
        onTerminalInput={vi.fn()} onTerminalViewportChange={vi.fn()} quickActions={[]} shortcutActions={[]}
        sessionDraft="" terminalWidthMode="adaptive-phone" />;
    const view = render(page({ quadLayout: 'left', activePaneId: 'A', panes }));
    const click = (name: string) => {
      const button = screen.getByRole('button', { name });
      fireEvent.pointerDown(button);
      fireEvent.click(button);
      const next = change.mock.calls.at(-1)![0];
      view.rerender(page(next));
      return next;
    };
    for (const id of ['B', 'C', 'D', 'A']) {
      expect(click('切换到' + id).activePaneId).toBe(id);
      expect(screen.getAllByRole('button', { name: /^切换到/ })).toHaveLength(3);
    }
    click('关闭面板 4');
    const count = change.mock.calls.length;
    expect(click('添加内容').activePaneId).toBe('A');
    expect(change).toHaveBeenCalledTimes(count);
    expect(pick).toHaveBeenCalledWith('D');
    click('切换到B');
    click('关闭面板 3');
    const single = click('关闭面板 2');
    expect(single.quadLayout).toBeUndefined();
    expect(single.panes).toEqual([{ ...panes[0], size: 1 }]);
  });

  it('opens one workspace editor without applying a split and restores the original leaf on close', () => {
    const edit = vi.fn();
    const onWorkspaceLayoutChange = vi.fn();
    const panes = ['first', 'new'].map(id => ({ id, size: 0.5, activeTabId: '', tabs: [] }));
    render(<TerminalPage sessions={[]} activeSession={null} onSwitchSession={vi.fn()}
      workspaceId="work" workspaceTabs={[{ id: 'work', title: 'Work', active: true }]}
      onWorkspaceLayoutChange={onWorkspaceLayoutChange} onWorkspaceAdd={vi.fn()}
      onWorkspaceSelect={vi.fn()} onAddWorkspaceContent={vi.fn()}
      workspaceLayout={{ activePaneId: 'new', panes }}
      onEditWorkspace={edit}
      onMoveSession={vi.fn()} onRenameSession={vi.fn()} onCloseSession={vi.fn()}
      onOpenConnections={vi.fn()} onOpenQuickTabPicker={vi.fn()} onResize={vi.fn()}
      onTerminalInput={vi.fn()} onTerminalViewportChange={vi.fn()} quickActions={[]} shortcutActions={[]}
      sessionDraft="" terminalWidthMode="adaptive-phone" />);
    expect(screen.queryByRole('button', { name: '上下分屏' })).toBeNull();
    expect(screen.queryByRole('button', { name: '左右分屏' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '工作区菜单' }));
    fireEvent.click(screen.getByRole('button', { name: '分区布局' }));
    expect(edit).toHaveBeenCalledOnce();
    expect(onWorkspaceLayoutChange).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '关闭面板 2' }));
    expect(onWorkspaceLayoutChange).toHaveBeenLastCalledWith(expect.objectContaining({
      activePaneId: 'first', panes: [{ ...panes[0], size: 1 }], splitTree: expect.objectContaining({ type: 'leaf' }),
    }));
  });

  it('transfers runtime ownership when closing the focused TUI pane', () => {
    const sessions = [makeSession('s1'), makeSession('s2')];
    const onSwitchSession = vi.fn();
    const onWorkspaceLayoutChange = vi.fn();
    render(<TerminalPage sessions={sessions} activeSession={sessions[1]} onSwitchSession={onSwitchSession}
      workspaceId="work" workspaceTabs={[{ id: 'work', title: 'Work', active: true }]}
      onWorkspaceLayoutChange={onWorkspaceLayoutChange} onWorkspaceAdd={vi.fn()}
      onWorkspaceSelect={vi.fn()} onAddWorkspaceContent={vi.fn()}
      workspaceLayout={{ activePaneId: 's2', panes: sessions.map(({ id }) => ({
        id, size: 0.5, activeTabId: 'tab-' + id, tabs: [{ id: 'tab-' + id, sessionId: id }],
      })) }}
      onMoveSession={vi.fn()} onRenameSession={vi.fn()} onCloseSession={vi.fn()}
      onOpenConnections={vi.fn()} onOpenQuickTabPicker={vi.fn()} onResize={vi.fn()}
      onTerminalInput={vi.fn()} onTerminalViewportChange={vi.fn()} quickActions={[]} shortcutActions={[]}
      sessionDraft="" terminalWidthMode="adaptive-phone" />);
    fireEvent.click(screen.getByRole('button', { name: '工作区菜单' }));
    fireEvent.click(screen.getByRole('button', { name: '关闭当前面板' }));
    expect(onWorkspaceLayoutChange).toHaveBeenCalledWith(expect.objectContaining({ activePaneId: 's1' }));
    expect(onSwitchSession).toHaveBeenCalledWith('s1');
  });

  it('renders only the active tab view when split is disabled and switches body with active session', () => {
    const sessions = [makeSession('s1'), makeSession('s2')];
    const view = render(
      <TerminalPage
        sessions={sessions}
        activeSession={sessions[0]}
        onSwitchSession={vi.fn()}
        onMoveSession={vi.fn()}
        onRenameSession={vi.fn()}
        onCloseSession={vi.fn()}
        onOpenConnections={vi.fn()}
        onOpenQuickTabPicker={vi.fn()}
        onResize={vi.fn()}
        onTerminalInput={vi.fn()}
        onTerminalViewportChange={vi.fn()}
        quickActions={[]}
        shortcutActions={[]}
        sessionDraft=""
      />,
    );

    expect(screen.getByTestId('terminal-view-s1').getAttribute('data-active')).toBe('true');
    expect(screen.queryByTestId('terminal-view-s2')).toBeNull();

    view.rerender(
      <TerminalPage
        sessions={sessions}
        activeSession={sessions[1]}
        onSwitchSession={vi.fn()}
        onMoveSession={vi.fn()}
        onRenameSession={vi.fn()}
        onCloseSession={vi.fn()}
        onOpenConnections={vi.fn()}
        onOpenQuickTabPicker={vi.fn()}
        onResize={vi.fn()}
        onTerminalInput={vi.fn()}
        onTerminalViewportChange={vi.fn()}
        quickActions={[]}
        shortcutActions={[]}
        sessionDraft=""
      />,
    );

    expect(screen.getByTestId('terminal-view-s2').getAttribute('data-active')).toBe('true');
    expect(screen.queryByTestId('terminal-view-s1')).toBeNull();
  });

  it('keeps the terminal stage empty when the last session is closed', () => {
    render(
      <TerminalPage
        sessions={[]}
        activeSession={null}
        onSwitchSession={vi.fn()}
        onMoveSession={vi.fn()}
        onRenameSession={vi.fn()}
        onCloseSession={vi.fn()}
        onOpenConnections={vi.fn()}
        onOpenQuickTabPicker={vi.fn()}
        onResize={vi.fn()}
        onTerminalInput={vi.fn()}
        onTerminalViewportChange={vi.fn()}
        quickActions={[]}
        shortcutActions={[]}
        sessionDraft=""
      />,
    );

    expect(screen.getByTestId('terminal-stage-shell')).toBeTruthy();
    expect(screen.getByTestId('terminal-empty-pane-pane-main')).toBeTruthy();
    expect(screen.queryByTestId('terminal-pane-shell')).toBeNull();
    expect(screen.getByText('选择 session')).toBeTruthy();
  });

  it('routes input/resize/viewport callbacks with explicit sessionId', async () => {
    const sessions = [makeSession('s1'), makeSession('s2')];
    const onTerminalInput = vi.fn();
    const onResize = vi.fn();
    const onTerminalViewportChange = vi.fn();

    render(
      <TerminalPage
        sessions={sessions}
        activeSession={sessions[1]}
        onSwitchSession={vi.fn()}
        onMoveSession={vi.fn()}
        onRenameSession={vi.fn()}
        onCloseSession={vi.fn()}
        onOpenConnections={vi.fn()}
        onOpenQuickTabPicker={vi.fn()}
        onResize={onResize}
        onTerminalInput={onTerminalInput}
        onTerminalViewportChange={onTerminalViewportChange}
        quickActions={[]}
        shortcutActions={[]}
        sessionDraft=""
      />,
    );

    screen.getByText('input-s2').click();
    screen.getByText('resize-s2').click();
    screen.getByText('viewport-s2').click();

    expect(onTerminalInput).toHaveBeenCalledWith('s2', 'typed:s2');
    expect(onResize).toHaveBeenCalledWith('s2', 81, 25);
    expect(onTerminalViewportChange).toHaveBeenCalledWith('s2', {
      mode: 'follow',
      viewportEndIndex: 120,
      viewportRows: 24,
    });
  });

  it('only wires width-mode callback for active pane session', async () => {
    const sessions = [makeSession('s1'), makeSession('s2')];
    const onTerminalWidthModeChange = vi.fn();

    render(
      <TerminalPage
        sessions={sessions}
        activeSession={sessions[1]}
        onSwitchSession={vi.fn()}
        onMoveSession={vi.fn()}
        onRenameSession={vi.fn()}
        onCloseSession={vi.fn()}
        onOpenConnections={vi.fn()}
        onOpenQuickTabPicker={vi.fn()}
        onResize={vi.fn()}
        onTerminalInput={vi.fn()}
        onTerminalViewportChange={vi.fn()}
        onTerminalWidthModeChange={onTerminalWidthModeChange}
        quickActions={[]}
        shortcutActions={[]}
        sessionDraft=""
        terminalWidthMode="mirror-fixed"
      />,
    );

    expect(screen.getByTestId('terminal-view-s2').getAttribute('data-has-onwidthmodechange')).toBe('true');
    screen.getByText('widthmode-s2').click();
    expect(onTerminalWidthModeChange).toHaveBeenCalledWith('s2', 'mirror-fixed', 81);
  });

  it('does not emit a second visible-range callback when viewport state already carries mode truth', async () => {
    const sessions = [makeSession('s1')];
    const onTerminalViewportChange = vi.fn();

    render(
      <TerminalPage
        sessions={sessions}
        activeSession={sessions[0]}
        onSwitchSession={vi.fn()}
        onMoveSession={vi.fn()}
        onRenameSession={vi.fn()}
        onCloseSession={vi.fn()}
        onOpenConnections={vi.fn()}
        onOpenQuickTabPicker={vi.fn()}
        onResize={vi.fn()}
        onTerminalInput={vi.fn()}
        onTerminalViewportChange={onTerminalViewportChange}
        quickActions={[]}
        shortcutActions={[]}
        sessionDraft=""
      />,
    );

    screen.getByText('viewport-s1').click();

    expect(onTerminalViewportChange).toHaveBeenCalledTimes(1);
    expect(onTerminalViewportChange).toHaveBeenCalledWith('s1', {
      mode: 'follow',
      viewportEndIndex: 120,
      viewportRows: 24,
    });
  });

  it('keeps the terminal and input active while the bottom-left tools panel is opened', async () => {
    const sessions = [makeSession('s1')];
    const onTerminalInput = vi.fn();

    render(
      <TerminalPage
        sessions={sessions}
        activeSession={sessions[0]}
        onSwitchSession={vi.fn()}
        onMoveSession={vi.fn()}
        onRenameSession={vi.fn()}
        onCloseSession={vi.fn()}
        onOpenConnections={vi.fn()}
        onOpenQuickTabPicker={vi.fn()}
        onResize={vi.fn()}
        onTerminalInput={onTerminalInput}
        onTerminalViewportChange={vi.fn()}
        quickActions={[]}
        shortcutActions={[]}
        sessionDraft=""
      />,
    );

    const cornerActions = screen.getByTestId('terminal-corner-actions');
    const collapsedTools = cornerActions.querySelector('[aria-label="工具面板"]');
    expect(collapsedTools?.getAttribute('aria-hidden')).toBe('true');
    expect(screen.getByTestId('terminal-stage-shell').style.bottom).toBe('0px');
    fireEvent.click(screen.getByRole('button', { name: '工具' }));
    const tools = within(screen.getByRole('region', { name: '工具面板' }));
    expect(screen.getByTestId('terminal-stage-shell').style.bottom).toBe('0px');
    fireEvent.click(tools.getByText('measure-quickbar'));

    expect(screen.getByTestId('terminal-stage-shell').style.bottom).toBe('0px');
    expect(screen.getByTestId('terminal-view-s1')).toBeTruthy();

    fireEvent.click(screen.getByTestId('terminal-view-s1').querySelector('button')!);
    expect(onTerminalInput).toHaveBeenCalledWith('s1', 'typed:s1');
    expect(screen.getByTestId('terminal-view-s1')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '工具' }));
    expect(cornerActions.querySelector('[aria-label="工具面板"]')?.getAttribute('aria-hidden')).toBe('true');
    expect(screen.getByTestId('terminal-stage-shell').style.bottom).toBe('0px');
    expect(screen.getByTestId('terminal-view-s1')).toBeTruthy();
  });

  it('keeps pane-target truth when applying an explicit non-P1 pane attach intent', async () => {
    const sessions = [makeSession('s1'), makeSession('s2'), makeSession('s3')];
    localStorage.setItem(STORAGE_KEYS.TERMINAL_LAYOUT, JSON.stringify({
      panes: [
        { id: 'pane-1', size: 0.5, activeTabId: 'tab-s1', tabs: [{ id: 'tab-s1', sessionId: 's1' }] },
        { id: 'pane-2', size: 0.5, activeTabId: 'tab-s2', tabs: [{ id: 'tab-s2', sessionId: 's2' }] },
      ],
      activePaneId: 'pane-1',
    }));

    const view = render(
      <TerminalPage
        sessions={[sessions[0], sessions[1]]}
        activeSession={sessions[0]}
        onSwitchSession={vi.fn()}
        onMoveSession={vi.fn()}
        onRenameSession={vi.fn()}
        onCloseSession={vi.fn()}
        onOpenConnections={vi.fn()}
        onOpenQuickTabPicker={vi.fn()}
        onResize={vi.fn()}
        onTerminalInput={vi.fn()}
        onTerminalViewportChange={vi.fn()}
        quickActions={[]}
        shortcutActions={[]}
        sessionDraft=""
      />,
    );

    view.rerender(
      <TerminalPage
        sessions={[sessions[0], sessions[1], sessions[2]]}
        activeSession={sessions[2]}
        pendingPaneAttachIntent={{ sessionIds: ['s3'], paneId: 'pane-2', nonce: 99 }}
        onPaneAttachIntentApplied={vi.fn()}
        onSwitchSession={vi.fn()}
        onMoveSession={vi.fn()}
        onRenameSession={vi.fn()}
        onCloseSession={vi.fn()}
        onOpenConnections={vi.fn()}
        onOpenQuickTabPicker={vi.fn()}
        onResize={vi.fn()}
        onTerminalInput={vi.fn()}
        onTerminalViewportChange={vi.fn()}
        quickActions={[]}
        shortcutActions={[]}
        sessionDraft=""
      />,
    );

    await waitFor(() => {
      expect(screen.getByTestId('terminal-view-s3')).toBeTruthy();
    });
    const panes = Array.from(document.querySelectorAll('[data-testid="terminal-pane-shell"]'));
    const pane2 = panes.find((node) => node.getAttribute('data-pane-id') === 'pane-2') as HTMLElement | undefined;
    expect(pane2?.querySelector('[data-testid="terminal-view-s3"]')).toBeTruthy();
  });

  it('passes per-pane session groups to the header when split is visible', () => {
    const sessions = [makeSession('s1'), makeSession('s2'), makeSession('s3')];
    localStorage.setItem(STORAGE_KEYS.TERMINAL_LAYOUT, JSON.stringify({
      panes: [
        {
          id: 'pane-1',
          size: 0.5,
          activeTabId: 'tab-s1',
          tabs: [{ id: 'tab-s1', sessionId: 's1' }, { id: 'tab-s3', sessionId: 's3' }],
        },
        {
          id: 'pane-2',
          size: 0.5,
          activeTabId: 'tab-s2',
          tabs: [{ id: 'tab-s2', sessionId: 's2' }],
        },
      ],
      activePaneId: 'pane-1',
    }));

    render(
      <TerminalPage
        sessions={sessions}
        activeSession={sessions[0]}
        onSwitchSession={vi.fn()}
        onMoveSession={vi.fn()}
        onRenameSession={vi.fn()}
        onCloseSession={vi.fn()}
        onOpenConnections={vi.fn()}
        onOpenQuickTabPicker={vi.fn()}
        onResize={vi.fn()}
        onTerminalInput={vi.fn()}
        onTerminalViewportChange={vi.fn()}
        quickActions={[]}
        shortcutActions={[]}
        sessionDraft=""
      />,
    );

    const pane1 = screen.getByTestId('terminal-header-pane-group-pane-1');
    const pane2 = screen.getByTestId('terminal-header-pane-group-pane-2');
    expect(within(pane1).getByTestId('terminal-header-tab-s1')).toBeTruthy();
    expect(within(pane1).getByTestId('terminal-header-tab-s3')).toBeTruthy();
    expect(within(pane1).queryByTestId('terminal-header-tab-s2')).toBeNull();
    expect(within(pane2).getByTestId('terminal-header-tab-s2')).toBeTruthy();
    expect(within(pane2).queryByTestId('terminal-header-tab-s1')).toBeNull();
    expect(within(pane2).queryByTestId('terminal-header-tab-s3')).toBeNull();
  });

  it('uses the active pane session as the single UI owner in split mode even before runtime active catches up', () => {
    const sessions = [makeSession('s1'), makeSession('s2')];
    const onQuickActionInput = vi.fn();
    const onSessionDraftChange = vi.fn();
    const onSessionDraftSend = vi.fn();
    localStorage.setItem(STORAGE_KEYS.TERMINAL_LAYOUT, JSON.stringify({
      panes: [
        { id: 'pane-1', size: 0.5, activeTabId: 'tab-s1', tabs: [{ id: 'tab-s1', sessionId: 's1' }] },
        { id: 'pane-2', size: 0.5, activeTabId: 'tab-s2', tabs: [{ id: 'tab-s2', sessionId: 's2' }] },
      ],
      activePaneId: 'pane-2',
    }));

    render(
      <TerminalPage
        sessions={sessions}
        activeSession={sessions[0]}
        onSwitchSession={vi.fn()}
        onMoveSession={vi.fn()}
        onRenameSession={vi.fn()}
        onCloseSession={vi.fn()}
        onOpenConnections={vi.fn()}
        onOpenQuickTabPicker={vi.fn()}
        onResize={vi.fn()}
        onTerminalInput={vi.fn()}
        onTerminalViewportChange={vi.fn()}
        quickActions={[]}
        shortcutActions={[]}
        sessionDraft=""
        onQuickActionInput={onQuickActionInput}
        onSessionDraftChange={onSessionDraftChange}
        onSessionDraftSend={onSessionDraftSend}
      />,
    );

    expect(screen.getByTestId('terminal-quickbar').getAttribute('data-active-session-id')).toBe('s2');
    fireEvent.click(screen.getByText('send-quick'));
    fireEvent.click(screen.getByText('change-draft'));
    fireEvent.click(screen.getByText('send-draft'));

    expect(onQuickActionInput).toHaveBeenCalledWith('quick-seq', 's2');
    expect(onSessionDraftChange).toHaveBeenCalledWith('draft-next', 's2');
    expect(onSessionDraftSend).toHaveBeenCalledWith('draft-send', 's2');
  });

  it('applies explicit pane-attach intent so a newly opened session lands in the requested pane without relying on P1 fallback', async () => {
    const sessions = [makeSession('s1'), makeSession('s2'), makeSession('s3')];
    localStorage.setItem(STORAGE_KEYS.TERMINAL_LAYOUT, JSON.stringify({
      panes: [
        { id: 'pane-1', size: 0.5, activeTabId: 'tab-s1', tabs: [{ id: 'tab-s1', sessionId: 's1' }] },
        { id: 'pane-2', size: 0.5, activeTabId: 'tab-s2', tabs: [{ id: 'tab-s2', sessionId: 's2' }] },
      ],
      activePaneId: 'pane-1',
    }));
    const onPaneAttachIntentApplied = vi.fn();

    render(
      <TerminalPage
        sessions={sessions}
        activeSession={sessions[2]}
        pendingPaneAttachIntent={{ sessionIds: ['s3'], paneId: 'pane-2', nonce: 1 }}
        onPaneAttachIntentApplied={onPaneAttachIntentApplied}
        onSwitchSession={vi.fn()}
        onMoveSession={vi.fn()}
        onRenameSession={vi.fn()}
        onCloseSession={vi.fn()}
        onOpenConnections={vi.fn()}
        onOpenQuickTabPicker={vi.fn()}
        onResize={vi.fn()}
        onTerminalInput={vi.fn()}
        onTerminalViewportChange={vi.fn()}
        quickActions={[]}
        shortcutActions={[]}
        sessionDraft=""
      />,
    );

    await waitFor(() => {
      const panes = Array.from(document.querySelectorAll('[data-testid="terminal-pane-shell"]'));
      const pane2 = panes.find((node) => node.getAttribute('data-pane-id') === 'pane-2') as HTMLElement | undefined;
      expect(pane2?.querySelector('[data-testid="terminal-view-s3"]')).toBeTruthy();
    });
    expect(onPaneAttachIntentApplied).toHaveBeenCalledWith({ sessionIds: ['s3'], paneId: 'pane-2', nonce: 1 });
  });

  it('enables manual split regardless of width and keeps non-render logic bound to the active session', () => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 520 });
    window.dispatchEvent(new Event('resize'));
    const sessions = [makeSession('s1'), makeSession('s2')];
    const onQuickActionInput = vi.fn();
    const onSessionDraftChange = vi.fn();
    const onSessionDraftSend = vi.fn();

    render(
      <TerminalPage
        sessions={sessions}
        activeSession={sessions[0]}
        onSwitchSession={vi.fn()}
        onMoveSession={vi.fn()}
        onRenameSession={vi.fn()}
        onCloseSession={vi.fn()}
        onOpenConnections={vi.fn()}
        onOpenQuickTabPicker={vi.fn()}
        onResize={vi.fn()}
        onTerminalInput={vi.fn()}
        onTerminalViewportChange={vi.fn()}
        quickActions={[]}
        shortcutActions={[]}
        onQuickActionInput={onQuickActionInput}
        sessionDraft="draft-s1"
        onSessionDraftChange={onSessionDraftChange}
        onSessionDraftSend={onSessionDraftSend}
        terminalWidthMode="adaptive-phone"
      />,
    );

    expect(screen.getByTestId('terminal-view-s1').getAttribute('data-active')).toBe('true');
    expect(screen.queryByTestId('terminal-view-s2')).toBeNull();
    expect(screen.getByTestId('terminal-view-s1').getAttribute('data-has-oninput')).toBe('true');

    expect(screen.getByTestId('terminal-quickbar').getAttribute('data-split-available')).toBe('true');

    fireEvent.click(screen.getByText('toggle-split'));

    expect(screen.getByTestId('terminal-view-s1').getAttribute('data-active')).toBe('true');
    expect(screen.getByTestId('terminal-view-s2').getAttribute('data-active')).toBe('false');
    expect(screen.getByTestId('terminal-view-s1').getAttribute('data-has-oninput')).toBe('true');
    expect(screen.getByTestId('terminal-view-s1').getAttribute('data-has-onresize')).toBe('true');
    expect(screen.getByTestId('terminal-view-s1').getAttribute('data-has-onviewport')).toBe('true');
    expect(screen.getByTestId('terminal-view-s2').getAttribute('data-has-oninput')).toBe('false');
    expect(screen.getByTestId('terminal-view-s2').getAttribute('data-has-onresize')).toBe('false');
    expect(screen.getByTestId('terminal-view-s2').getAttribute('data-has-onviewport')).toBe('true');
    expect(screen.getByTestId('terminal-swipe-surface-s1').getAttribute('data-swipe-enabled')).toBe('true');
    expect(screen.getByTestId('terminal-swipe-surface-s2').getAttribute('data-swipe-enabled')).toBe('false');
    expect(screen.getByTestId('terminal-quickbar').getAttribute('data-active-session-id')).toBe('s1');
    expect(screen.getByTestId('terminal-quickbar').getAttribute('data-session-draft')).toBe('draft-s1');
    expect(screen.getByTestId('terminal-quickbar').getAttribute('data-split-visible')).toBe('true');

    fireEvent.click(screen.getByText('send-quick'));
    fireEvent.click(screen.getByText('change-draft'));
    fireEvent.click(screen.getByText('send-draft'));

    expect(onQuickActionInput).toHaveBeenCalledWith('quick-seq', 's1');
    expect(onSessionDraftChange).toHaveBeenCalledWith('draft-next', 's1');
    expect(onSessionDraftSend).toHaveBeenCalledWith('draft-send', 's1');
  });

  it('ignores adaptive horizontal swipe that starts away from the screen edge', () => {
    const sessions = [makeSession('s1'), makeSession('s2')];
    const onSwitchSession = vi.fn();

    render(
      <TerminalPage
        sessions={sessions}
        activeSession={sessions[0]}
        onSwitchSession={onSwitchSession}
        onMoveSession={vi.fn()}
        onRenameSession={vi.fn()}
        onCloseSession={vi.fn()}
        onOpenConnections={vi.fn()}
        onOpenQuickTabPicker={vi.fn()}
        onResize={vi.fn()}
        onTerminalInput={vi.fn()}
        onTerminalViewportChange={vi.fn()}
        quickActions={[]}
        shortcutActions={[]}
        sessionDraft=""
        terminalWidthMode="adaptive-phone"
      />,
    );

    const surface = screen.getByTestId('terminal-swipe-surface-s1');
    fireEvent.touchStart(surface, { touches: [{ clientX: 220, clientY: 160 }] });
    fireEvent.touchMove(surface, {
      touches: [{ clientX: 880, clientY: 166 }],
      cancelable: true,
    });
    fireEvent.touchEnd(surface, { changedTouches: [{ clientX: 880, clientY: 166 }] });

    expect(onSwitchSession).not.toHaveBeenCalled();
  });

  it('ignores mirror-fixed middle swipe so the renderer can own horizontal crop pan', () => {
    const sessions = [makeSession('s1'), makeSession('s2')];
    const onSwitchSession = vi.fn();

    render(
      <TerminalPage
        sessions={sessions}
        activeSession={sessions[0]}
        onSwitchSession={onSwitchSession}
        onMoveSession={vi.fn()}
        onRenameSession={vi.fn()}
        onCloseSession={vi.fn()}
        onOpenConnections={vi.fn()}
        onOpenQuickTabPicker={vi.fn()}
        onResize={vi.fn()}
        onTerminalInput={vi.fn()}
        onTerminalViewportChange={vi.fn()}
        quickActions={[]}
        shortcutActions={[]}
        sessionDraft=""
        terminalWidthMode="mirror-fixed"
      />,
    );

    const surface = screen.getByTestId('terminal-swipe-surface-s1');
    fireEvent.touchStart(surface, { touches: [{ clientX: 220, clientY: 160 }] });
    fireEvent.touchMove(surface, {
      touches: [{ clientX: 880, clientY: 166 }],
      cancelable: true,
    });
    fireEvent.touchEnd(surface, { changedTouches: [{ clientX: 880, clientY: 166 }] });

    expect(onSwitchSession).not.toHaveBeenCalled();
  });

  it('opens the drawer from a left-edge swipe in mirror-fixed mode', () => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 });
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 844 });
    Object.defineProperty(window, 'visualViewport', {
      configurable: true,
      value: {
        width: 390,
        height: 844,
        offsetTop: 0,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      },
    });
    const sessions = [makeSession('s1'), makeSession('s2')];
    const onSwitchSession = vi.fn();

    render(
      <TerminalPage
        sessions={sessions}
        activeSession={sessions[0]}
        onSwitchSession={onSwitchSession}
        onMoveSession={vi.fn()}
        onRenameSession={vi.fn()}
        onCloseSession={vi.fn()}
        onOpenConnections={vi.fn()}
        onOpenQuickTabPicker={vi.fn()}
        onResize={vi.fn()}
        onTerminalInput={vi.fn()}
        onTerminalViewportChange={vi.fn()}
        quickActions={[]}
        shortcutActions={[]}
        sessionDraft=""
        terminalWidthMode="mirror-fixed"
      />,
    );

    const surface = screen.getByTestId('terminal-swipe-surface-s1');
    fireEvent.touchStart(surface, { touches: [{ clientX: 56, clientY: 160 }] });
    fireEvent.touchMove(surface, {
      touches: [{ clientX: 236, clientY: 166 }],
      cancelable: true,
    });
    fireEvent.touchEnd(surface, { changedTouches: [{ clientX: 236, clientY: 166 }] });

    expect(onSwitchSession).not.toHaveBeenCalled();
    expect(screen.getByTestId('terminal-session-drawer').getAttribute('aria-hidden')).toBe('false');
  });

  it('preserves manual split when width shrinks back from wide profile to a narrow phone', async () => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1200 });
    Object.defineProperty(window, 'visualViewport', {
      configurable: true,
      value: {
        width: 1200,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      },
    });
    const sessions = [makeSession('s1'), makeSession('s2')];

    render(
      <TerminalPage
        sessions={sessions}
        activeSession={sessions[0]}
        onSwitchSession={vi.fn()}
        onMoveSession={vi.fn()}
        onRenameSession={vi.fn()}
        onCloseSession={vi.fn()}
        onOpenConnections={vi.fn()}
        onOpenQuickTabPicker={vi.fn()}
        onResize={vi.fn()}
        onTerminalInput={vi.fn()}
        onTerminalViewportChange={vi.fn()}
        quickActions={[]}
        shortcutActions={[]}
        sessionDraft=""
      />,
    );

    fireEvent.click(screen.getByText('toggle-split'));
    expect(screen.getByTestId('terminal-quickbar').getAttribute('data-split-visible')).toBe('true');

    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 120 });
    Object.defineProperty(window, 'visualViewport', {
      configurable: true,
      value: {
        width: 120,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      },
    });
    fireEvent(window, new Event('resize'));

    await waitFor(() => {
      expect(screen.getByTestId('terminal-quickbar').getAttribute('data-split-visible')).toBe('true');
    });
  });

  it('persists split layout and restores it on remount', () => {
    const sessions = [makeSession('s1'), makeSession('s2')];
    const view = render(
      <TerminalPage
        sessions={sessions}
        activeSession={sessions[0]}
        onSwitchSession={vi.fn()}
        onMoveSession={vi.fn()}
        onRenameSession={vi.fn()}
        onCloseSession={vi.fn()}
        onOpenConnections={vi.fn()}
        onOpenQuickTabPicker={vi.fn()}
        onResize={vi.fn()}
        onTerminalInput={vi.fn()}
        onTerminalViewportChange={vi.fn()}
        quickActions={[]}
        shortcutActions={[]}
        sessionDraft=""
      />,
    );

    fireEvent.click(screen.getByText('toggle-split'));

    expect(screen.getByTestId('terminal-quickbar').getAttribute('data-split-visible')).toBe('true');
    expect(JSON.parse(localStorage.getItem(STORAGE_KEYS.TERMINAL_LAYOUT) || '{}')).toMatchObject({
      panes: [
        { tabs: [{ sessionId: 's1' }], activeTabId: 'tab-s1' },
        { tabs: [{ sessionId: 's2' }], activeTabId: 'tab-s2' },
      ],
    });

    view.unmount();

    render(
      <TerminalPage
        sessions={sessions}
        activeSession={sessions[0]}
        onSwitchSession={vi.fn()}
        onMoveSession={vi.fn()}
        onRenameSession={vi.fn()}
        onCloseSession={vi.fn()}
        onOpenConnections={vi.fn()}
        onOpenQuickTabPicker={vi.fn()}
        onResize={vi.fn()}
        onTerminalInput={vi.fn()}
        onTerminalViewportChange={vi.fn()}
        quickActions={[]}
        shortcutActions={[]}
        sessionDraft=""
      />,
    );

    expect(screen.getByTestId('terminal-quickbar').getAttribute('data-split-visible')).toBe('true');
  });

  it('prunes closed sessions from persisted split layout', () => {
    const sessions = [makeSession('s1'), makeSession('s2')];
    const view = render(
      <TerminalPage
        sessions={sessions}
        activeSession={sessions[0]}
        onSwitchSession={vi.fn()}
        onMoveSession={vi.fn()}
        onRenameSession={vi.fn()}
        onCloseSession={vi.fn()}
        onOpenConnections={vi.fn()}
        onOpenQuickTabPicker={vi.fn()}
        onResize={vi.fn()}
        onTerminalInput={vi.fn()}
        onTerminalViewportChange={vi.fn()}
        quickActions={[]}
        shortcutActions={[]}
        sessionDraft=""
      />,
    );

    fireEvent.click(screen.getByText('toggle-split'));

    view.rerender(
      <TerminalPage
        sessions={[sessions[0]]}
        activeSession={sessions[0]}
        onSwitchSession={vi.fn()}
        onMoveSession={vi.fn()}
        onRenameSession={vi.fn()}
        onCloseSession={vi.fn()}
        onOpenConnections={vi.fn()}
        onOpenQuickTabPicker={vi.fn()}
        onResize={vi.fn()}
        onTerminalInput={vi.fn()}
        onTerminalViewportChange={vi.fn()}
        quickActions={[]}
        shortcutActions={[]}
        sessionDraft=""
      />,
    );

    expect(screen.getByTestId('terminal-quickbar').getAttribute('data-split-visible')).toBe('false');
    expect(JSON.parse(localStorage.getItem(STORAGE_KEYS.TERMINAL_LAYOUT) || '{}')).toMatchObject({
      panes: [
        { tabs: [{ sessionId: 's1' }], activeTabId: 'tab-s1' },
      ],
    });
  });

  it('hides status strip, legacy header, top corners, and top stage chrome offset in workspace layout', () => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 });
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 844 });
    Object.defineProperty(window, 'visualViewport', {
      configurable: true,
      value: {
        width: 390,
        height: 844,
        offsetTop: 0,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      },
    });
    const session = makeSession('s1');

    render(
      <TerminalPage
        sessions={[session]}
        activeSession={session}
        onSwitchSession={vi.fn()}
        onMoveSession={vi.fn()}
        onRenameSession={vi.fn()}
        onCloseSession={vi.fn()}
        onOpenConnections={vi.fn()}
        onOpenQuickTabPicker={vi.fn()}
        onResize={vi.fn()}
        onTerminalInput={vi.fn()}
        onTerminalViewportChange={vi.fn()}
        quickActions={[]}
        shortcutActions={[]}
        sessionDraft=""
        workspaceId="ws-quad-tui"
        workspaceLayout={{
          activePaneId: 'pane-1',
          quadLayout: 'bottom',
          panes: [
            { id: 'pane-1', size: 0.25, activeTabId: 'tab-1', tabs: [{ id: 'tab-1', sessionId: 's1', content: { kind: 'tui', sessionId: 's1', connectionRef: 'h1' } }] },
            { id: 'pane-2', size: 0.25, activeTabId: 'tab-2', tabs: [{ id: 'tab-2', sessionId: '' }] },
            { id: 'pane-3', size: 0.25, activeTabId: 'tab-3', tabs: [{ id: 'tab-3', sessionId: '' }] },
            { id: 'pane-4', size: 0.25, activeTabId: 'tab-4', tabs: [{ id: 'tab-4', sessionId: '' }] },
          ],
        }}
      />,
    );

    expect(screen.queryByTestId('terminal-status-strip')).toBeNull();
    expect(screen.queryByRole('button', { name: '布局与恢复' })).toBeNull();
    expect(screen.queryByRole('button', { name: '窗口与目标' })).toBeNull();
    expect(screen.getByRole('button', { name: '工具' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '输入' })).toBeTruthy();
    expect(screen.getByTestId('terminal-stage-shell').style.top).toBe('0px');
  });
});
