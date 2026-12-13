// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ComponentProps } from 'react';
import { type Session, type TerminalViewportChangeHandler } from '../lib/types';
import { TerminalPage as TerminalPageBase } from './TerminalPage';
import { TerminalQuickBar, type TerminalQuickBarProps } from '../components/terminal/TerminalQuickBar';
import { renderTerminalShellUi } from '../lib/plugin-host/terminal-shell-ui-plugin';

function renderQuickBar(props: TerminalQuickBarProps) {
  return <TerminalQuickBar {...props} />;
}

function TerminalPage(props: ComponentProps<typeof TerminalPageBase>) {
  return (
    <TerminalPageBase
      {...props}
      renderQuickBar={props.renderQuickBar || renderQuickBar}
      renderTerminalShell={props.renderTerminalShell || renderTerminalShellUi}
    />
  );
}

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
    readText: vi.fn(async () => ({ value: '' })),
  }),
}));

vi.mock('@capacitor/keyboard', () => ({
  Keyboard: {
    addListener: vi.fn(async () => ({ remove: vi.fn() })),
    hide: vi.fn(async () => undefined),
    show: vi.fn(async () => undefined),
  },
}));

vi.mock('../plugins/ImeAnchorPlugin', () => ({
  ImeAnchor: {
    show: vi.fn(async () => ({})),
    hide: vi.fn(async () => undefined),
    blur: vi.fn(async () => undefined),
    addListener: vi.fn(async () => ({ remove: vi.fn() })),
  },
}));

vi.mock('../plugins/DeviceClipboardPlugin', () => ({
  DeviceClipboardPlugin: {
    readText: vi.fn(async () => ({ value: '' })),
  },
  isNativeClipboardSupported: () => false,
}));

vi.mock('../components/terminal/TerminalHeader', () => ({
  TerminalHeader: () => <div data-testid="terminal-header" />,
}));

vi.mock('../components/terminal/TabManagerSheet', () => ({
  TabManagerSheet: () => null,
}));

vi.mock('../components/terminal/SessionScheduleSheet', () => ({
  SessionScheduleSheet: () => null,
}));

vi.mock('../components/terminal/RemoteScreenshotSheet', () => ({
  RemoteScreenshotSheet: () => null,
}));

vi.mock('../components/TerminalView', () => ({
  TerminalView: ({
    sessionId,
    active,
    live,
    copyModeActive,
    onViewportChange,
  }: {
    sessionId: string;
    active?: boolean;
    live?: boolean;
    copyModeActive?: boolean;
    onViewportChange?: TerminalViewportChangeHandler;
  }) => (
    <div
      data-testid={`terminal-view-${sessionId}`}
      data-active={active ? 'true' : 'false'}
      data-live={live ? 'true' : 'false'}
      data-copy-mode-active={copyModeActive ? 'true' : 'false'}
    >
      <button
        type="button"
        onClick={() => onViewportChange?.(sessionId, {
          mode: 'follow',
          viewportEndIndex: 120,
          viewportRows: 24,
        })}
      >
        viewport-{sessionId}
      </button>
    </div>
  ),
}));

class ResizeObserverMock {
  observe() {}
  disconnect() {}
  unobserve() {}
}

function stubVisualViewport(width: number, height: number) {
  Object.defineProperty(window, 'visualViewport', {
    configurable: true,
    writable: true,
    value: {
      width,
      height,
      offsetTop: 0,
      offsetLeft: 0,
      pageTop: 0,
      pageLeft: 0,
      scale: 1,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    } satisfies Partial<VisualViewport>,
  });
}

function setViewport(width: number, height: number) {
  Object.defineProperty(window, 'innerWidth', {
    configurable: true,
    writable: true,
    value: width,
  });
  Object.defineProperty(window, 'innerHeight', {
    configurable: true,
    writable: true,
    value: height,
  });
  stubVisualViewport(width, height);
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

describe('TerminalPage real quickbar split integration', () => {
  beforeEach(() => {
    cleanup();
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
    vi.stubGlobal('ResizeObserver', ResizeObserverMock);
    localStorage.clear();
    if (!HTMLElement.prototype.setPointerCapture) {
      HTMLElement.prototype.setPointerCapture = () => {};
    }
    if (!HTMLElement.prototype.releasePointerCapture) {
      HTMLElement.prototype.releasePointerCapture = () => {};
    }
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('exposes the shared four-corner actions from the real terminal shell at phone width', async () => {
    setViewport(320, 800);
    const sessions = [makeSession('s1')];
    const onOpenQuickTabPicker = vi.fn();
    const fileBrowserPort = {
      daemonFileScopeId: 'daemon-s1',
      fileTransferRuntime: {},
      sendJson: vi.fn(),
      onFileTransferMessage: vi.fn(() => () => undefined),
      onFileTransferStateChange: vi.fn(() => () => undefined),
      dispose: vi.fn(async () => undefined),
    };

    render(
      <TerminalPage
        sessions={sessions}
        activeSession={sessions[0]}
        onSwitchSession={vi.fn()}
        onMoveSession={vi.fn()}
        onRenameSession={vi.fn()}
        onCloseSession={vi.fn()}
        onOpenConnections={vi.fn()}
        onOpenQuickTabPicker={onOpenQuickTabPicker}
        resolveFileBrowserSessionPort={() => fileBrowserPort as any}
        renderFileBrowser={(props) => (
          <div data-testid="file-browser-slot" data-open={props.open ? 'true' : 'false'} data-mode={props.mode} />
        )}
        onResize={vi.fn()}
        onTerminalInput={vi.fn()}
        onTerminalViewportChange={vi.fn()}
        quickActions={[]}
        shortcutActions={[]}
        sessionDraft=""
      />,
    );

    expect(screen.getByRole('button', { name: '布局与恢复' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '窗口与目标' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '工具' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '输入' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '工具' }));
    expect(screen.getByRole('region', { name: '工具面板' })).toBeTruthy();
    expect(screen.getByRole('menuitem', { name: '文件浏览器' })).toBeTruthy();
    fireEvent.click(screen.getByRole('menuitem', { name: '文件浏览器' }));
    await waitFor(() => {
      expect(screen.getByTestId('file-browser-slot').getAttribute('data-open')).toBe('true');
      expect(screen.getByTestId('file-browser-slot').getAttribute('data-mode')).toBe('browser');
    });
    expect(screen.queryByRole('menu', { name: '工具操作' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '窗口与目标' }));
    fireEvent.click(screen.getByRole('menuitem', { name: '选择目标' }));
    expect(onOpenQuickTabPicker).toHaveBeenCalled();
  });

  it('uses the working target picker for session switching in ordinary landscape', () => {
    setViewport(800, 390);
    const sessions = [makeSession('s1'), makeSession('s2')];
    const onOpenQuickTabPicker = vi.fn();

    render(
      <TerminalPage
        sessions={sessions}
        activeSession={sessions[0]}
        onSwitchSession={vi.fn()}
        onMoveSession={vi.fn()}
        onRenameSession={vi.fn()}
        onCloseSession={vi.fn()}
        onOpenConnections={vi.fn()}
        onOpenQuickTabPicker={onOpenQuickTabPicker}
        onResize={vi.fn()}
        onTerminalInput={vi.fn()}
        onTerminalViewportChange={vi.fn()}
        quickActions={[]}
        shortcutActions={[]}
        sessionDraft=""
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: '窗口与目标' }));
    expect(screen.queryByRole('menuitem', { name: '会话与窗口' })).toBeNull();
    fireEvent.click(screen.getByRole('menuitem', { name: '选择目标' }));
    expect(onOpenQuickTabPicker).toHaveBeenCalled();
    expect(screen.queryByTestId('terminal-session-drawer')).toBeNull();
  });

  it('dismisses corner menus outside and restores focus on Escape', () => {
    setViewport(320, 800);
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
      />,
    );

    const layoutButton = screen.getByRole('button', { name: '布局与恢复' });
    fireEvent.click(layoutButton);
    expect(screen.getByRole('menu', { name: '布局与恢复操作' })).toBeTruthy();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('menu', { name: '布局与恢复操作' })).toBeNull();
    expect(document.activeElement).toBe(layoutButton);

    fireEvent.click(layoutButton);
    fireEvent.pointerDown(screen.getByTestId('terminal-view-s1'));
    expect(screen.queryByRole('menu', { name: '布局与恢复操作' })).toBeNull();
  });

  it('opens split from the tools corner when viewport satisfies the split gate', async () => {
    setViewport(800, 844);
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

    fireEvent.click(screen.getByRole('button', { name: '布局与恢复' }));
    fireEvent.click(screen.getByRole('menuitem', { name: '2 窗格' }));

    await waitFor(() => {
      expect(screen.getAllByTestId('terminal-pane-shell')).toHaveLength(2);
    });
  });

  it('shows four-pane choice when landscape layout already qualifies for three panes', async () => {
    setViewport(1200, 900);
    const sessions = [makeSession('s1'), makeSession('s2'), makeSession('s3'), makeSession('s4')];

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

    fireEvent.click(screen.getByRole('button', { name: '布局与恢复' }));
    expect(screen.getByRole('menuitem', { name: '3 窗格' })).not.toBeNull();
    expect(screen.getByRole('menuitem', { name: '4 窗格' })).not.toBeNull();
  });

  it('keeps layout actions reachable on a narrow phone viewport', async () => {
    setViewport(320, 800);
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

    fireEvent.click(screen.getByRole('button', { name: '布局与恢复' }));
    expect(screen.getByRole('menuitem', { name: '2 窗格' })).toBeTruthy();
  });

  it('routes image and file buttons through the real terminal page quickbar path', async () => {
    setViewport(390, 844);
    const sessions = [makeSession('s1')];
    const onImagePaste = vi.fn();
    const onFileAttach = vi.fn();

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
        onImagePaste={onImagePaste}
        onFileAttach={onFileAttach}
        quickActions={[]}
        shortcutActions={[]}
        sessionDraft=""
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: '工具' }));
    const inputs = Array.from(
      document.querySelectorAll<HTMLInputElement>('input[type="file"]'),
    );
    const imageInput = inputs.find((input) => input.accept === 'image/*');
    const fileInput = inputs.find((input) => input.accept !== 'image/*');
    expect(imageInput).toBeTruthy();
    expect(fileInput).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '图片' }));
    fireEvent.change(imageInput!, {
      target: {
        files: [new File(['image'], 'proof.png', { type: 'image/png' })],
      },
    });

    fireEvent.click(screen.getByRole('button', { name: '文件' }));
    fireEvent.change(fileInput!, {
      target: {
        files: [new File(['archive'], 'archive.zip', { type: 'application/zip' })],
      },
    });

    await waitFor(() => {
      expect(onImagePaste).toHaveBeenCalledWith('s1', expect.any(File));
      expect(onFileAttach).toHaveBeenCalledWith('s1', expect.any(File));
    });
  });

  it('routes the copy button through the real quickbar and toggles copy mode on the active terminal view', async () => {
    setViewport(390, 844);
    const sessions = [makeSession('s1')];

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

    fireEvent.click(screen.getByRole('button', { name: '工具' }));
    const terminalView = screen.getByTestId('terminal-view-s1');
    expect(terminalView.getAttribute('data-copy-mode-active')).toBe('false');

    fireEvent.click(screen.getByRole('button', { name: '拷贝' }));
    expect(terminalView.getAttribute('data-copy-mode-active')).toBe('true');

    fireEvent.click(screen.getByRole('button', { name: '拷贝' }));
    expect(terminalView.getAttribute('data-copy-mode-active')).toBe('false');
  });
});
