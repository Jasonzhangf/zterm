// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { createSessionBufferState } from '@zterm/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WindowsDesktopApp } from './WindowsDesktopApp';
import { WindowsConnectionStateIndicator } from './WindowsStatusBar';
import type { WindowsTerminalSession } from './windows-terminal-session';
import { createWindowsWorkspaceState, openWindowsWorkspaceTab } from './windows-workspace';

const ensureMock = vi.fn();
const retainMock = vi.fn();
const disposeMock = vi.fn();
const getMock = vi.fn((): WindowsTerminalSession | null => null);
type ControlSnapshot = { status: 'idle' | 'loading' | 'error'; error: string; sessions: string[] };
const createControlSnapshot = (): ControlSnapshot => ({ status: 'idle', error: '', sessions: ['alpha', 'beta'] });
let controlSnapshot: ControlSnapshot = createControlSnapshot();
const controlListeners = new Set<() => void>();
function publishControlSnapshot(next: Partial<ControlSnapshot>) {
  controlSnapshot = { ...controlSnapshot, ...next };
  controlListeners.forEach((listener) => listener());
}
const refreshMock = vi.fn(async () => controlSnapshot.sessions);
const createMock = vi.fn(async () => controlSnapshot.sessions);
const closeMock = vi.fn(async () => controlSnapshot.sessions);

vi.mock('./windows-terminal-registry', () => ({
  createWindowsTerminalRegistry: () => ({
    ensure: ensureMock,
    get: getMock,
    release: vi.fn(),
    retain: retainMock,
    dispose: disposeMock,
  }),
}));

vi.mock('./windows-terminal-session', async () => {
  const actual = await vi.importActual<typeof import('./windows-terminal-session')>('./windows-terminal-session');
  return {
    ...actual,
    createWindowsSessionControl: () => ({
      getSnapshot: () => controlSnapshot,
      subscribe: (listener: () => void) => {
        controlListeners.add(listener);
        return () => controlListeners.delete(listener);
      },
      refresh: refreshMock,
      create: createMock,
      close: closeMock,
    }),
  };
});

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  window.localStorage.clear();
  (window as any).ztermWindows = { platform: 'test' };
  ensureMock.mockClear();
  retainMock.mockClear();
  disposeMock.mockClear();
  getMock.mockReset();
  getMock.mockReturnValue(null);
  controlSnapshot = createControlSnapshot();
  controlListeners.clear();
  refreshMock.mockReset();
  refreshMock.mockImplementation(async () => controlSnapshot.sessions);
  createMock.mockReset();
  createMock.mockImplementation(async () => controlSnapshot.sessions);
  closeMock.mockReset();
  closeMock.mockImplementation(async () => controlSnapshot.sessions);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.localStorage.clear();
  delete (window as any).ztermWindows;
});

function renderResizableShell() {
  const listeners = new Set<(width: number, height: number) => void>();
  vi.stubGlobal('ResizeObserver', class {
    constructor(private notify: (entries: { contentRect: { width: number; height: number } }[]) => void) {}
    observe(element: HTMLElement) {
      if (element.matches('.windows-shell')) {
        listeners.add((width, height) => this.notify([{ contentRect: { width, height } }]));
      }
    }
    disconnect() {}
  });
  render(<WindowsDesktopApp />);
  return (width: number, height: number) => act(() => listeners.forEach(notify => notify(width, height)));
}

describe('WindowsDesktopApp responsive workspace', () => {
  it('folds the catalog and split controls by available space and preserves drafts and panes', () => {
    const resize = renderResizableShell();
    resize(1280, 820);
    fireEvent.change(screen.getByLabelText('新建会话'), { target: { value: 'my-draft' } });
    fireEvent.click(screen.getByRole('button', { name: 'alpha' }));
    const frame = screen.getByTestId('pane-stage-frame');
    for (const [width, height] of [[320, 640], [390, 844], [740, 360], [820, 600], [1280, 360]]) {
      resize(width, height);
      expect(screen.queryByTestId('windows-sidebar')).toBeNull();
      expect(screen.queryByLabelText('分屏方向')).toBeNull();
      expect(screen.getByTestId('pane-stage-frame')).toBe(frame);
    }
    fireEvent.click(screen.getByRole('button', { name: '窗口与会话' }));
    expect(screen.getByLabelText('新建会话')).toHaveValue('my-draft');
    fireEvent.click(screen.getByRole('button', { name: '布局' }));
    expect(screen.queryByTestId('windows-sidebar')).toBeNull();
    expect(screen.getByLabelText('分屏方向')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: '文件' }));
    expect(screen.queryByLabelText('分屏方向')).toBeNull();
    expect(screen.getByRole('dialog', { name: '本地文件浏览器' })).toBeVisible();
    fireEvent.click(screen.getByTitle('连接设置'));
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.change(screen.getByLabelText('主机'), { target: { value: 'draft.host' } });
    resize(1280, 820);
    expect(screen.getByLabelText('主机')).toHaveValue('draft.host');
    expect(screen.getByLabelText('新建会话')).toHaveValue('my-draft');
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByLabelText('主机')).toBeNull();
    expect(screen.getByTestId('pane-stage-frame')).toBe(frame);
    expect(ensureMock).toHaveBeenCalledTimes(1);
  });

  it('switches live panes and returns to the previous pane while zoomed, then exits one layer at a time', () => {
    const resize = renderResizableShell();
    resize(320, 640);
    fireEvent.click(screen.getByText('选择会话'));
    fireEvent.click(screen.getByRole('button', { name: 'alpha' }));
    expect(screen.queryByTestId('windows-sidebar')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '布局' }));
    fireEvent.click(screen.getByTestId('windows-split-new-session'));
    fireEvent.click(screen.getByRole('button', { name: 'beta' }));
    const frames = screen.getAllByTestId('pane-stage-frame');
    fireEvent.click(screen.getByRole('button', { name: '放大当前窗格' }));
    const quick = within(screen.getByRole('navigation', { name: '快速切窗' }));
    const first = quick.getByRole('button', { name: 'P1 alpha' });
    fireEvent.click(first);
    expect(first).toHaveAttribute('aria-pressed', 'true');
    expect(frames[0]).toBeVisible();
    expect(frames[1]).not.toBeVisible();
    fireEvent.click(first);
    expect(quick.getByRole('button', { name: 'P2 beta' })).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(screen.getByRole('button', { name: '文件' }));
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('button', { name: '恢复窗格布局' })).toBeVisible();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.getAllByTestId('pane-stage-frame')).toEqual(frames);
    expect(frames[0]).toBeVisible();
    expect(frames[1]).toBeVisible();
    expect(retainMock).toHaveBeenLastCalledWith(new Set(ensureMock.mock.calls.map(([tab]) => tab.id)));
    expect(closeMock).not.toHaveBeenCalled();
  });

  it('selects an existing tab from the window list and handles zoom Escape before terminal input', () => {
    const stub = sessionStub('connected');
    getMock.mockReturnValue(stub.session);
    const resize = renderResizableShell();
    resize(1280, 820);
    fireEvent.click(screen.getByRole('button', { name: 'alpha' }));
    fireEvent.click(screen.getByRole('button', { name: 'beta' }));
    const retained = retainMock.mock.lastCall![0];
    resize(390, 844);
    fireEvent.click(screen.getByRole('button', { name: '窗口与会话' }));
    expect(screen.getByLabelText('搜索会话')).toHaveFocus();
    fireEvent.click(screen.getByRole('button', { name: 'P1 · alpha' }));
    expect(screen.getByTestId('windows-connection-state')).toHaveTextContent('alpha');
    expect(screen.queryByTestId('windows-sidebar')).toBeNull();
    expect(retainMock).toHaveBeenLastCalledWith(retained);
    const terminal = screen.getByTestId('windows-workspace').querySelector('[data-mac-terminal-input]')!;
    expect(terminal).toHaveFocus();
    fireEvent.click(screen.getByRole('button', { name: '放大当前窗格' }));
    fireEvent.keyDown(terminal, { key: 'Escape' });
    expect(stub.session.sendInput).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: '放大当前窗格' })).toBeVisible();
    fireEvent.keyDown(terminal, { key: 'Escape' });
    expect(stub.session.sendInput).toHaveBeenCalledTimes(1);
  });

  it('keeps session search focused across compact-to-wide expansion and does not send search keys to the terminal', () => {
    const stub = sessionStub('connected');
    getMock.mockReturnValue(stub.session);
    const resize = renderResizableShell();
    resize(1280, 820);
    fireEvent.click(screen.getByRole('button', { name: 'alpha' }));
    resize(390, 844);
    fireEvent.click(screen.getByRole('button', { name: '窗口与会话' }));
    const search = screen.getByLabelText('搜索会话');
    fireEvent.change(search, { target: { value: 'alpha query' } });

    resize(1280, 820);

    expect(screen.getByLabelText('搜索会话')).toHaveValue('alpha query');
    expect(screen.getByLabelText('搜索会话')).toHaveFocus();
    fireEvent.keyDown(document.activeElement!, { key: 'Enter' });
    expect(stub.session.sendInput).not.toHaveBeenCalled();
  });
});

it('splits the active pane in either axis and restores zoom without closing sessions', () => {
  const { container } = render(<WindowsDesktopApp />);
  fireEvent.click(screen.getByRole('button', { name: 'alpha' }));
  fireEvent.click(screen.getByLabelText('分屏方向'));
  fireEvent.change(screen.getByLabelText('分屏方向'), { target: { value: 'down' } });
  fireEvent.click(screen.getByTestId('windows-split-current-tab'));
  fireEvent.change(screen.getByLabelText('分屏方向'), { target: { value: 'right' } });
  fireEvent.click(screen.getByTestId('windows-split-current-tab'));
  expect(container.querySelectorAll('[data-testid="pane-stage-frame"]')).toHaveLength(3);
  fireEvent.click(screen.getByRole('button', { name: '放大当前窗格' }));
  expect(screen.getByRole('button', { name: '恢复窗格布局' })).toHaveTextContent('返回布局');
  fireEvent.keyDown(window, { key: 'Escape' });
  expect(screen.getByRole('button', { name: '放大当前窗格' })).toBeInTheDocument();
  expect(container.querySelectorAll('[data-testid="pane-stage-frame"]')).toHaveLength(3);
  fireEvent.click(screen.getByRole('button', { name: '关闭当前窗格' }));
  expect(container.querySelectorAll('[data-testid="pane-stage-frame"]')).toHaveLength(2);
  expect(closeMock).not.toHaveBeenCalled();
});

it('shows widescreen terminal shortcuts when wide, disables while disconnected or creating session, and offers compact layout exit', async () => {
  const stub = sessionStub('connecting');
  getMock.mockReturnValue(stub.session);
  const resize = renderResizableShell();
  resize(1280, 820);

  const shortcuts = screen.getByTestId('windows-terminal-shortcuts');
  expect(shortcuts).toBeInTheDocument();
  expect(within(shortcuts).getByRole('button', { name: 'Esc' })).toBeDisabled();

  fireEvent.click(screen.getByRole('button', { name: 'alpha' }));
  expect(within(shortcuts).getByRole('button', { name: 'Esc' })).toBeDisabled();

  stub.setStatus('connected');
  await waitFor(() => expect(within(shortcuts).getByRole('button', { name: 'Esc' })).toBeEnabled());
  fireEvent.click(within(shortcuts).getByRole('button', { name: 'Tab' }));
  fireEvent.click(within(shortcuts).getByRole('button', { name: '^C' }));
  fireEvent.click(within(shortcuts).getByRole('button', { name: '↑' }));
  expect(stub.session.sendInput).toHaveBeenNthCalledWith(1, '\t');
  expect(stub.session.sendInput).toHaveBeenNthCalledWith(2, '\x03');
  expect(stub.session.sendInput).toHaveBeenNthCalledWith(3, '\x1b[A');

  const newSessionInput = screen.getByLabelText('新建会话');
  fireEvent.focus(newSessionInput);
  expect(within(shortcuts).getByRole('button', { name: 'Esc' })).toBeDisabled();
  fireEvent.blur(newSessionInput);
  expect(within(shortcuts).getByRole('button', { name: 'Esc' })).toBeEnabled();

  resize(390, 844);
  expect(screen.queryByTestId('windows-terminal-shortcuts')).toBeNull();
  const layoutBtn = screen.getByRole('button', { name: '布局' });
  fireEvent.click(layoutBtn);
  const exitLayoutBtn = screen.getByRole('button', { name: '退出布局' });
  expect(exitLayoutBtn).toHaveAttribute('aria-expanded', 'true');
  fireEvent.click(exitLayoutBtn);
  expect(screen.getByRole('button', { name: '布局' })).toHaveAttribute('aria-expanded', 'false');
});

type WindowsSessionStatus = 'idle' | 'connecting' | 'connected' | 'error';

function sessionStub(initialStatus: WindowsSessionStatus, error = 'boom') {
  const listeners = new Set<() => void>();
  const buildSnapshot = (status: WindowsSessionStatus) => ({
    status,
    error: status === 'error' ? error : '',
    sessionId: 'stub-session',
    buffer: createSessionBufferState({ lines: [], cols: 80, rows: 24, cacheLines: 3000, revision: 1 }),
  });
  let snapshot = buildSnapshot(initialStatus);
  const session = {
    getSnapshot: () => snapshot,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    connect: vi.fn(),
    disconnect: vi.fn(),
    sendInput: vi.fn(() => true),
    requestVisibleRange: vi.fn(() => true),
    dispose: vi.fn(),
  };
  return {
    session,
    setStatus(next: WindowsSessionStatus) {
      snapshot = buildSnapshot(next);
      listeners.forEach((listener) => listener());
    },
  };
}

describe('WindowsDesktopApp pane/session UX', () => {
  it('projects a rejected active terminal once in the status bar', async () => {
    const error = 'The daemon did not confirm the original session: alpha';
    const stub = sessionStub('error', error);
    getMock.mockReturnValue(stub.session);
    render(<WindowsDesktopApp />);

    fireEvent.click(screen.getByRole('button', { name: 'alpha' }));
    await waitFor(() => expect(screen.getAllByText(error)).toHaveLength(1));
    expect(within(screen.getByTestId('windows-statusbar')).getByText(error)).toBeInTheDocument();
    expect(screen.getByTestId('windows-connection-state')).toHaveAttribute('data-status', 'error');
  });
  it('opens a session-list row directly into the active pane', async () => {
    render(<WindowsDesktopApp />);

    fireEvent.click(screen.getByRole('button', { name: 'beta' }));

    await waitFor(() => expect(screen.getAllByText('beta').length).toBeGreaterThan(0));
    await waitFor(() => expect(ensureMock).toHaveBeenCalledWith(expect.objectContaining({ title: 'beta' })));
  });

  it('lets an empty split pane choose a session from the session list', async () => {
    const { container } = render(<WindowsDesktopApp />);

    fireEvent.click(screen.getByTitle('连接设置'));
    fireEvent.click(screen.getByRole('button', { name: '空分屏' }));
    expect(container.querySelectorAll('[data-testid="pane-stage-frame"]')).toHaveLength(2);
    const emptyPaneButton = container.querySelector('[data-testid^="windows-empty-pane-select-"]') as HTMLButtonElement;
    expect(emptyPaneButton).toBeTruthy();
    fireEvent.click(emptyPaneButton);
    fireEvent.click(screen.getByRole('button', { name: 'alpha' }));

    await waitFor(() => expect(ensureMock).toHaveBeenCalledWith(expect.objectContaining({ title: 'alpha' })));
    expect(container.querySelectorAll('[data-testid="pane-stage-frame"]')).toHaveLength(2);
  });

  it('exposes an iTerm2-style split control and pane tab add button', async () => {
    const { container } = render(<WindowsDesktopApp />);

    expect(screen.getByTestId('windows-workspace')).toBeInTheDocument();
    expect(screen.getByTestId('windows-split-new-session')).toBeEnabled();
    expect(screen.getByTestId('windows-split-current-tab')).toBeDisabled();

    fireEvent.click(screen.getByRole('button', { name: 'alpha' }));
    await waitFor(() => expect(screen.getByTestId('windows-split-current-tab')).toBeEnabled());
    expect(container.querySelector('[data-testid^="pane-plus-"]')).toBeTruthy();
    fireEvent.click(container.querySelector('[data-testid^="pane-plus-"]')!);

    expect(container.querySelector('[data-testid^="windows-empty-pane-select-"]')).toBeTruthy();
  });

  it('filters session catalog rows from the sidebar', async () => {
    render(<WindowsDesktopApp />);

    expect(screen.getByRole('button', { name: 'alpha' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'beta' })).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('搜索会话'), { target: { value: 'al' } });

    expect(screen.getByRole('button', { name: 'alpha' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'beta' })).not.toBeInTheDocument();
  });

  it('shows tab context menu actions for changing and moving sessions to numbered panes', async () => {
    const { container } = render(<WindowsDesktopApp />);
    fireEvent.click(screen.getByRole('button', { name: 'alpha' }));
    fireEvent.click(screen.getByRole('button', { name: '连接设置' }));
    fireEvent.click(screen.getByTitle('连接设置'));
    fireEvent.click(screen.getByRole('button', { name: '空分屏' }));

    await screen.findAllByTitle('Click: switch · Right-click: pane menu · Double-click: rename');
    const tab = screen.getAllByTitle('Click: switch · Right-click: pane menu · Double-click: rename')[0]!;
    fireEvent.contextMenu(tab, { clientX: 100, clientY: 200 });

    expect(screen.getByTestId('windows-pane-context-menu')).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: '切换会话' })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: '移动到 P2' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('menuitem', { name: '移动到 P2' }));
    expect(screen.queryByTestId('windows-pane-context-menu')).not.toBeInTheDocument();
    expect(container.querySelectorAll('[data-testid="pane-stage-frame"]')).toHaveLength(2);
  });

  it('dismisses the tab context menu on Escape and outside pointer down', async () => {
    render(<WindowsDesktopApp />);
    fireEvent.click(screen.getByRole('button', { name: 'alpha' }));
    await waitFor(() => expect(ensureMock).toHaveBeenCalledWith(expect.objectContaining({ title: 'alpha' })));
    const tab = screen.getAllByTitle('Click: switch · Right-click: pane menu · Double-click: rename')[0]!;

    fireEvent.contextMenu(tab, { clientX: 100, clientY: 200 });
    expect(screen.getByTestId('windows-pane-context-menu')).toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByTestId('windows-pane-context-menu')).not.toBeInTheDocument();

    fireEvent.contextMenu(tab, { clientX: 100, clientY: 200 });
    expect(screen.getByTestId('windows-pane-context-menu')).toBeInTheDocument();
    fireEvent.pointerDown(document.body);
    expect(screen.queryByTestId('windows-pane-context-menu')).not.toBeInTheDocument();
  });

  it('dismisses the tab context menu when the referenced tab is closed', async () => {
    const { container } = render(<WindowsDesktopApp />);
    fireEvent.click(screen.getByRole('button', { name: 'alpha' }));
    await waitFor(() => expect(ensureMock).toHaveBeenCalledWith(expect.objectContaining({ title: 'alpha' })));
    const tab = screen.getAllByTitle('Click: switch · Right-click: pane menu · Double-click: rename')[0]!;

    fireEvent.contextMenu(tab, { clientX: 100, clientY: 200 });
    expect(screen.getByTestId('windows-pane-context-menu')).toBeInTheDocument();
    fireEvent.click(container.querySelector('[data-testid^="pane-tab-close-"]')!);

    await waitFor(() => {
      expect(screen.queryByTestId('windows-pane-context-menu')).not.toBeInTheDocument();
    });
  });

  it('opens a scoped chooser before replacing a tab session', async () => {
    render(<WindowsDesktopApp />);
    fireEvent.click(screen.getByRole('button', { name: 'alpha' }));
    await waitFor(() => expect(ensureMock).toHaveBeenCalledWith(expect.objectContaining({ title: 'alpha' })));

    const ensureCallsBeforeChange = ensureMock.mock.calls.length;
    const tab = screen.getAllByTitle('Click: switch · Right-click: pane menu · Double-click: rename')[0]!;
    fireEvent.contextMenu(tab, { clientX: 100, clientY: 200 });
    fireEvent.click(screen.getByRole('menuitem', { name: '切换会话' }));

    expect(screen.queryByTestId('windows-pane-context-menu')).not.toBeInTheDocument();
    expect(screen.getByRole('complementary', { name: '连接设置' })).toBeInTheDocument();
    expect(ensureMock).toHaveBeenCalledTimes(ensureCallsBeforeChange);

    fireEvent.click(screen.getByRole('button', { name: 'beta' }));

    await waitFor(() => expect(ensureMock).toHaveBeenCalledWith(expect.objectContaining({ title: 'beta' })));
    expect(screen.queryAllByTitle('Click: switch · Right-click: pane menu · Double-click: rename').map((node) => node.textContent).join('\n')).not.toContain('alpha');
  });

  it('opens the replacement chooser even when the current form target is invalid', async () => {
    render(<WindowsDesktopApp />);
    fireEvent.click(screen.getByRole('button', { name: 'alpha' }));
    await waitFor(() => expect(ensureMock).toHaveBeenCalledWith(expect.objectContaining({ title: 'alpha' })));

    fireEvent.click(screen.getByRole('button', { name: '连接设置' }));
    fireEvent.change(screen.getByLabelText('主机'), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: '取消' }));

    const tab = screen.getAllByTitle('Click: switch · Right-click: pane menu · Double-click: rename')[0]!;
    fireEvent.contextMenu(tab, { clientX: 100, clientY: 200 });
    const changeSession = screen.getByRole('menuitem', { name: '切换会话' });
    expect(changeSession).not.toBeDisabled();
    fireEvent.click(changeSession);

    expect(screen.getByRole('complementary', { name: '连接设置' })).toBeInTheDocument();
  });

  it('applies a scoped replacement from the primary connect button', async () => {
    render(<WindowsDesktopApp />);
    fireEvent.click(screen.getByRole('button', { name: 'alpha' }));
    await waitFor(() => expect(ensureMock).toHaveBeenCalledWith(expect.objectContaining({ title: 'alpha' })));

    const tab = screen.getAllByTitle('Click: switch · Right-click: pane menu · Double-click: rename')[0]!;
    fireEvent.contextMenu(tab, { clientX: 100, clientY: 200 });
    fireEvent.click(screen.getByRole('menuitem', { name: '切换会话' }));
    fireEvent.change(screen.getByLabelText('会话'), { target: { value: 'beta' } });
    fireEvent.click(screen.getByRole('button', { name: '连接' }));

    await waitFor(() => expect(ensureMock).toHaveBeenCalledWith(expect.objectContaining({ title: 'beta' })));
    expect(screen.queryAllByTitle('Click: switch · Right-click: pane menu · Double-click: rename').map((node) => node.textContent).join('\n')).not.toContain('alpha');
  });

  it('cancels a scoped replacement intent when the chooser is dismissed', async () => {
    render(<WindowsDesktopApp />);
    fireEvent.click(screen.getByRole('button', { name: 'alpha' }));
    await waitFor(() => expect(ensureMock).toHaveBeenCalledWith(expect.objectContaining({ title: 'alpha' })));

    const tab = screen.getAllByTitle('Click: switch · Right-click: pane menu · Double-click: rename')[0]!;
    fireEvent.contextMenu(tab, { clientX: 100, clientY: 200 });
    fireEvent.click(screen.getByRole('menuitem', { name: '切换会话' }));
    expect(screen.getByRole('complementary', { name: '连接设置' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '取消' }));
    expect(screen.queryByRole('complementary', { name: '连接设置' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '连接设置' }));
    fireEvent.click(screen.getByRole('button', { name: 'beta' }));

    await waitFor(() => expect(ensureMock).toHaveBeenCalledWith(expect.objectContaining({ title: 'beta' })));
    const stage = within(screen.getByTestId('windows-workspace'));
    expect(stage.getByText('alpha')).toBeInTheDocument();
    expect(stage.getByText('beta')).toBeInTheDocument();
  });

  it('opens the selected session when a pending replacement tab was closed', async () => {
    const { container } = render(<WindowsDesktopApp />);
    fireEvent.click(screen.getByRole('button', { name: 'alpha' }));
    await waitFor(() => expect(ensureMock).toHaveBeenCalledWith(expect.objectContaining({ title: 'alpha' })));

    const tab = screen.getAllByTitle('Click: switch · Right-click: pane menu · Double-click: rename')[0]!;
    fireEvent.contextMenu(tab, { clientX: 100, clientY: 200 });
    fireEvent.click(screen.getByRole('menuitem', { name: '切换会话' }));
    fireEvent.click(container.querySelector('[data-testid^="pane-tab-close-"]')!);

    await waitFor(() => expect(screen.getByText('New terminal')).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: 'beta' }));

    await waitFor(() => expect(ensureMock).toHaveBeenCalledWith(expect.objectContaining({ title: 'beta' })));
  });
});

describe('WindowsDesktopApp remote session close', () => {
  it('asks for one inline confirmation and cancels without a control close', () => {
    render(<WindowsDesktopApp />);

    fireEvent.click(screen.getByRole('button', { name: '关闭 alpha' }));

    expect(screen.getByTestId('windows-session-close-confirm-alpha')).toBeInTheDocument();
    expect(closeMock).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: '取消关闭 alpha' }));

    expect(screen.queryByTestId('windows-session-close-confirm-alpha')).not.toBeInTheDocument();
    expect(within(screen.getByTestId('windows-sidebar')).getByRole('button', { name: 'alpha' })).toBeInTheDocument();
    expect(closeMock).not.toHaveBeenCalled();
  });

  it('confirms one exact remote close and closes every matching tab', async () => {
    render(<WindowsDesktopApp />);
    const sidebar = screen.getByTestId('windows-sidebar');
    fireEvent.click(within(sidebar).getByRole('button', { name: 'alpha' }));
    fireEvent.click(within(sidebar).getByRole('button', { name: 'alpha' }));
    await waitFor(() => expect(
      screen.getAllByTitle('Click: switch · Right-click: pane menu · Double-click: rename'),
    ).toHaveLength(2));

    fireEvent.click(within(sidebar).getByRole('button', { name: '关闭 alpha' }));
    fireEvent.click(screen.getByRole('button', { name: '确认关闭 alpha' }));

    await waitFor(() => expect(closeMock).toHaveBeenCalledTimes(1));
    expect(closeMock).toHaveBeenCalledWith(
      expect.objectContaining({ bridgeHost: '127.0.0.1', bridgePort: 3333 }),
      'alpha',
    );
    await waitFor(() => expect(
      screen.getAllByTitle('Click: switch · Right-click: pane menu · Double-click: rename').map((node) => node.textContent).join('\n'),
    ).not.toContain('alpha'));
    expect(screen.getByText('New terminal')).toBeInTheDocument();
  });

  it('consumes a controller close rejection and renders the control error once in the sidebar', async () => {
    closeMock.mockImplementationOnce(async () => {
      publishControlSnapshot({ status: 'error', error: 'kill failed' });
      throw new Error('kill failed');
    });
    const unhandled: unknown[] = [];
    const onUnhandledRejection = (reason: unknown) => unhandled.push(reason);
    process.on('unhandledRejection', onUnhandledRejection);
    try {
      render(<WindowsDesktopApp />);
      fireEvent.click(screen.getByRole('button', { name: '关闭 alpha' }));
      fireEvent.click(screen.getByRole('button', { name: '确认关闭 alpha' }));

      await waitFor(() => expect(screen.getByText('kill failed')).toBeInTheDocument());
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(unhandled).toHaveLength(0);
      const errors = screen.getAllByText('kill failed');
      expect(errors).toHaveLength(1);
      expect(errors[0]!.closest('.windows-sidebar')).not.toBeNull();
      expect(screen.getByTestId('windows-statusbar').textContent).not.toContain('kill failed');
      expect(closeMock).toHaveBeenCalledTimes(1);
    } finally {
      process.off('unhandledRejection', onUnhandledRejection);
    }
  });

  it('renders session-control errors once in the sidebar, never in the status bar', async () => {
    render(<WindowsDesktopApp />);

    act(() => publishControlSnapshot({ status: 'error', error: 'refresh failed' }));

    await waitFor(() => expect(screen.getAllByText('refresh failed')).toHaveLength(1));
    expect(screen.getByText('refresh failed').closest('.windows-sidebar')).not.toBeNull();
    expect(screen.getByTestId('windows-statusbar').textContent).not.toContain('refresh failed');
  });

  it('clears a pending confirmation when the profile or session catalog changes', async () => {
    window.localStorage.setItem('zterm:windows:profiles.v1', JSON.stringify([
      { id: 'a', name: 'Alpha host', bridgeHost: '127.0.0.1', bridgePort: 3333, sessionName: 'zterm' },
      { id: 'b', name: 'Beta host', bridgeHost: '10.0.0.2', bridgePort: 4444, sessionName: 'zterm' },
    ]));
    window.localStorage.setItem('zterm:windows:active-profile.v1', 'a');
    render(<WindowsDesktopApp />);

    fireEvent.click(screen.getByRole('button', { name: '关闭 alpha' }));
    expect(screen.getByTestId('windows-session-close-confirm-alpha')).toBeInTheDocument();

    fireEvent.click(screen.getAllByRole('radio')[1]!);
    await waitFor(() => expect(screen.queryByTestId('windows-session-close-confirm-alpha')).not.toBeInTheDocument());

    fireEvent.click(screen.getByRole('button', { name: '关闭 alpha' }));
    expect(screen.getByTestId('windows-session-close-confirm-alpha')).toBeInTheDocument();
    act(() => publishControlSnapshot({ sessions: ['beta'] }));
    await waitFor(() => expect(screen.queryByTestId('windows-session-close-confirm-alpha')).not.toBeInTheDocument());
    expect(closeMock).not.toHaveBeenCalled();
  });

  it('closes a local tab without a remote confirmation or control close', async () => {
    const { container } = render(<WindowsDesktopApp />);
    fireEvent.click(screen.getByRole('button', { name: 'alpha' }));
    await waitFor(() => expect(ensureMock).toHaveBeenCalledWith(expect.objectContaining({ title: 'alpha' })));

    fireEvent.click(container.querySelector('[data-testid^="pane-tab-close-"]')!);

    await waitFor(() => expect(screen.getByText('New terminal')).toBeInTheDocument());
    expect(screen.queryByTestId('windows-session-close-confirm-alpha')).not.toBeInTheDocument();
    expect(closeMock).not.toHaveBeenCalled();
  });
});

describe('WindowsDesktopApp profile/statusbar', () => {
  it('shows an iTerm2-style profile/session sidebar and statusbar projection', async () => {
    render(<WindowsDesktopApp />);

    expect(screen.getByTestId('windows-sidebar')).toBeInTheDocument();
    expect(screen.getByText('主机')).toBeInTheDocument();
    expect(screen.getByText('会话')).toBeInTheDocument();
    expect(screen.getByText('local', { selector: '.profile-row span' })).toBeInTheDocument();
    expect(screen.getByText('127.0.0.1:3333', { selector: '.profile-row span:last-child' })).toBeInTheDocument();
    expect(screen.getByTestId('windows-statusbar')).toBeInTheDocument();
    expect(screen.getByTestId('windows-statusbar').textContent).toContain('local');
    expect(screen.getByTestId('windows-statusbar').textContent).toContain('idle');
    expect(screen.getByTestId('windows-statusbar').textContent).not.toContain('rev -');
  });

  it('shows honest empty state guidance in the sidebar when no sessions are loaded or match', () => {
    act(() => publishControlSnapshot({ status: 'idle', sessions: [] }));
    render(<WindowsDesktopApp />);

    const empty = screen.getByTestId('windows-sidebar-empty');
    expect(empty).toHaveTextContent('尚未加载会话');
    expect(empty).toHaveTextContent('刷新');

    act(() => publishControlSnapshot({ status: 'idle', sessions: ['alpha'] }));
    fireEvent.change(screen.getByLabelText('搜索会话'), { target: { value: 'missing' } });
    expect(screen.getByTestId('windows-sidebar-empty')).toHaveTextContent('没有匹配的会话');
  });

  it('renders a single primary CTA in the connection panel with save as secondary', () => {
    render(<WindowsDesktopApp />);

    fireEvent.click(screen.getByTitle('连接设置'));
    const panel = screen.getByRole('complementary', { name: '连接设置' });
    const primaryButtons = panel.querySelectorAll('.panel-actions button.primary');
    expect(primaryButtons).toHaveLength(1);
    expect(primaryButtons[0]).toHaveTextContent('连接');
    expect(within(panel).getByRole('button', { name: '保存' })).toHaveClass('secondary');
  });

  it('shows profile edits in the gear panel draft', async () => {
    render(<WindowsDesktopApp />);

    fireEvent.click(screen.getByTitle('连接设置'));
    fireEvent.change(screen.getByDisplayValue('local'), { target: { value: 'dev' } });
    fireEvent.change(screen.getByDisplayValue('127.0.0.1'), { target: { value: '10.0.0.2' } });
    fireEvent.change(screen.getByDisplayValue('3333'), { target: { value: '4444' } });
    fireEvent.change(screen.getByDisplayValue('zterm'), { target: { value: 'dev-shell' } });
    expect(screen.getByDisplayValue('dev')).toBeInTheDocument();
    expect(screen.getByDisplayValue('10.0.0.2')).toBeInTheDocument();
    expect(screen.getByDisplayValue('4444')).toBeInTheDocument();
    expect(screen.getByDisplayValue('dev-shell')).toBeInTheDocument();
  });

  it('persists the edited draft profile before connecting so projection matches the real target', async () => {
    render(<WindowsDesktopApp />);

    fireEvent.click(screen.getByTitle('连接设置'));
    fireEvent.change(screen.getByLabelText('主机'), { target: { value: '10.1.2.3' } });
    fireEvent.change(screen.getByLabelText('会话'), { target: { value: 'alpha' } });
    fireEvent.click(screen.getByRole('button', { name: '连接' }));

    await waitFor(() => expect(ensureMock).toHaveBeenCalledWith(expect.objectContaining({
      title: 'alpha',
      target: expect.objectContaining({ bridgeHost: '10.1.2.3', bridgePort: 3333, sessionName: 'alpha' }),
    })));
    expect(screen.queryByRole('complementary', { name: '连接设置' })).not.toBeInTheDocument();
    expect(screen.getByText('10.1.2.3:3333', { selector: '.profile-row span:last-child' })).toBeInTheDocument();
    expect(screen.getByTestId('windows-statusbar').textContent).toContain('10.1.2.3:3333');
  });

  it('blocks saving or connecting an invalid profile draft', () => {
    render(<WindowsDesktopApp />);

    fireEvent.click(screen.getByTitle('连接设置'));
    fireEvent.change(screen.getByLabelText('主机'), { target: { value: '' } });
    expect(screen.getByRole('button', { name: '保存' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '连接' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '分屏连接' })).toBeDisabled();
    expect(screen.getByText('主机不能为空')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('主机'), { target: { value: '127.0.0.1' } });
    fireEvent.change(screen.getByLabelText('端口'), { target: { value: '70000' } });
    expect(screen.getByRole('button', { name: '保存' })).toBeDisabled();
    expect(screen.getByText('端口必须是 1-65535 的整数')).toBeInTheDocument();
  });

  it('drives the titlebar connection state from the active tab session, not the profile', async () => {
    const target = { bridgeHost: '10.0.0.9', bridgePort: 3333, sessionName: 'alpha' };
    const workspace = openWindowsWorkspaceTab(createWindowsWorkspaceState(), target);
    const stub = sessionStub('connecting');
    const registry = {
      ensure: vi.fn(),
      get: vi.fn(() => stub.session),
      release: vi.fn(),
      retain: vi.fn(),
      dispose: vi.fn(),
    } as unknown as ReturnType<typeof import('./windows-terminal-registry').createWindowsTerminalRegistry>;

    render(<WindowsConnectionStateIndicator registry={registry} workspace={workspace} />);
    const indicator = screen.getByTestId('windows-connection-state');
    expect(indicator.getAttribute('data-status')).toBe('connecting');
    expect(indicator.className).toContain('connection-state--connecting');
    expect(indicator.textContent).toContain('alpha');

    stub.setStatus('connected');
    await waitFor(() => expect(screen.getByTestId('windows-connection-state').getAttribute('data-status')).toBe('connected'));
    expect(screen.getByTestId('windows-connection-state').className).toContain('connection-state--connected');
  });
});
