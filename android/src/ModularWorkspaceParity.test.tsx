// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ModularShellHost } from './ModularShellHost';
import type { StreamRuntimePort, StreamRuntimeSnapshot } from './modules/stream';
import type { TuiRuntimePort, TuiRuntimeSnapshot, TuiStageRenderInput } from './modules/tui';

if (typeof globalThis.ResizeObserver === 'undefined') {
  globalThis.ResizeObserver = class ResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

function createRecordingTuiPort(extra?: Partial<TuiRuntimeSnapshot>) {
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
    ...extra,
  };
  const sent: Array<{ sessionId: string; sequence: string }> = [];
  const tools: Array<{ sessionId: string; toolId: string }> = [];
  const listeners = new Set<() => void>();
  const emit = () => { listeners.forEach((listener) => listener()); };
  const port: TuiRuntimePort = {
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
    sendInput: (sessionId, sequence) => {
      sent.push({ sessionId, sequence });
    },
    executeTool: (sessionId, toolId) => {
      tools.push({ sessionId, toolId });
    },
    renderStage: (input: TuiStageRenderInput) => (
      <div data-testid="parity-tui" data-session={input.sessionId} data-focused={String(input.focused)}>
        {input.sessionId}
      </div>
    ),
  };
  const addSession = (sessionId: string) => {
    snapshot = {
      ...snapshot,
      sessions: [...snapshot.sessions, { sessionId, hostId: 'h1', hostName: 'Host One', title: sessionId, status: 'connected' }],
      activeSessionId: sessionId,
    };
    emit();
  };
  return { port, sent, tools, addSession };
}

function createRecordingStreamPort() {
  let snapshot: StreamRuntimeSnapshot = {
    mode: 'live',
    connectionReady: true,
    availableTargets: [
      { targetWindowId: 'win-vscode', title: 'VS Code — zterm', resolution: '1920×1080' },
    ],
    activeStreamByWindow: {},
  };
  const listeners = new Set<() => void>();
  const emit = () => { listeners.forEach((listener) => listener()); };
  const keyInputs: Array<{ windowId: string; input: string }> = [];
  const started: Array<{ windowId: string; targetWindowId: string; preset: string }> = [];
  const qualities: Array<{ windowId: string; preset: string }> = [];
  const touches: Array<{ windowId: string; kind: string; deltaY?: number }> = [];
  const port: StreamRuntimePort = {
    getSnapshot: () => snapshot,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    refreshTargets: async () => {},
    startWindowStream: async (windowId, targetWindowId, preset) => {
      started.push({ windowId, targetWindowId, preset });
      snapshot = {
        ...snapshot,
        activeStreamByWindow: {
          ...snapshot.activeStreamByWindow,
          [windowId]: {
            windowId,
            streamId: `stream-${windowId}`,
            targetWindowId,
            targetTitle: 'VS Code — zterm',
            status: 'streaming' as const,
            qualityPreset: preset,
            fps: 60,
          },
        },
      };
      emit();
    },
    stopWindowStream: async () => {},
    setStreamQuality: async (windowId, preset) => {
      qualities.push({ windowId, preset });
    },
    sendTouchEvent: (windowId, payload) => {
      touches.push({ windowId, kind: payload.kind, deltaY: payload.deltaY });
    },
    sendKeyInput: (windowId, input) => {
      keyInputs.push({ windowId, input });
    },
    resizeTarget: async () => {},
    renderStage: () => <div data-testid="parity-stream-stage">stream</div>,
  };
  return { port, keyInputs, started, qualities, touches };
}

async function openWorkspaceTwo() {
  fireEvent.click(screen.getByRole('button', { name: '新建工作区' }));
  await waitFor(() => expect(screen.getByTestId('workspace-layout-editor')).toBeTruthy());
  fireEvent.click(screen.getByRole('button', { name: '选择主机' }));
  await waitFor(() => expect(screen.getByTestId('modular-workspace-picker')).toBeTruthy());
  fireEvent.click(screen.getByTestId('mw-picker-tui-s2'));
  fireEvent.click(document.querySelector('.wle-apply')!);
  await waitFor(() => expect(screen.getByTestId('parity-tui').getAttribute('data-session')).toBe('s2'));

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
  await waitFor(() => expect(screen.getAllByTestId(/^modular-workspace-cell-/).length).toBe(2));
}

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  cleanup();
});

describe('Modular shell functional parity', () => {
  it('renders an interactive live stage inside the floating window preview', async () => {
    const { port } = createRecordingTuiPort();
    render(
      <ModularShellHost
        disableLiveProvider
        tuiRuntimePortOverride={port}
        viewportOverride={{ widthPx: 390, heightPx: 844 }}
      />,
    );
    await waitFor(() => expect(screen.getByTestId('modular-workspace-grid')).toBeTruthy());
    fireEvent.click(screen.getByTestId('workspace-toggle-floating-window'));
    await waitFor(() => expect(screen.getByTestId('workspace-floating-window')).toBeTruthy());
    const floatingBody = screen.getByTestId('workspace-floating-body');
    expect(floatingBody.querySelector('[data-testid="parity-tui"]')?.getAttribute('data-focused')).toBe('true');
  });

  it('sends commands, quick keys and tools to the focused workspace pane session', async () => {
    const { port, sent, tools } = createRecordingTuiPort();
    render(
      <ModularShellHost
        disableLiveProvider
        tuiRuntimePortOverride={port}
        viewportOverride={{ widthPx: 820, heightPx: 1180 }}
      />,
    );
    await waitFor(() => expect(screen.getByTestId('modular-workspace-grid')).toBeTruthy());
    await openWorkspaceTwo();

    const s1Stage = screen.getAllByTestId('parity-tui').find((el) => el.getAttribute('data-session') === 's1')!;
    fireEvent.pointerDown(s1Stage.closest('.zshell-pane')!);

    fireEvent.click(screen.getByTestId('corner-trigger-br'));
    fireEvent.change(screen.getByTestId('tui-command-input'), { target: { value: 'echo parity' } });
    fireEvent.click(screen.getByTestId('tui-send-command-btn'));

    fireEvent.click(screen.getByTestId('corner-trigger-bl'));
    fireEvent.click(screen.getByTestId('tui-qtool-file'));

    expect(sent).toContainEqual({ sessionId: 's1', sequence: 'echo parity\r' });
    expect(tools).toContainEqual({ sessionId: 's1', toolId: 'file-transfer' });
  });

  it('sends remote keyboard text and special keys through modular stream controls', async () => {
    const tui = createRecordingTuiPort();
    const stream = createRecordingStreamPort();
    render(
      <ModularShellHost
        disableLiveProvider
        tuiRuntimePortOverride={tui.port}
        streamRuntimePortOverride={stream.port}
        viewportOverride={{ widthPx: 820, heightPx: 1180 }}
      />,
    );
    await waitFor(() => expect(screen.getByTestId('modular-workspace-grid')).toBeTruthy());

    fireEvent.click(screen.getByTestId('corner-trigger-tl'));
    fireEvent.click(screen.getByTestId('switch-module-stream'));
    await waitFor(() => expect(screen.getByTestId('parity-stream-stage')).toBeTruthy());

    fireEvent.click(screen.getByTestId('corner-trigger-br'));
    fireEvent.change(screen.getByPlaceholderText('输入要透传至远端窗口的文本...'), { target: { value: 'hello' } });
    fireEvent.click(screen.getByText('透传发送'));
    fireEvent.click(screen.getByTestId('corner-trigger-bl'));
    fireEvent.click(screen.getByTestId('stream-key-escape'));
    fireEvent.click(screen.getByTestId('stream-key-tab'));
    fireEvent.click(screen.getByTestId('stream-right-click-btn'));
    fireEvent.click(screen.getByTestId('stream-scroll-up-btn'));
    fireEvent.click(screen.getByTestId('stream-scroll-down-btn'));

    expect(stream.keyInputs.map((item) => item.input)).toEqual(['hello', '\x1b', '\t']);
    expect(new Set(stream.keyInputs.map((item) => item.windowId)).size).toBe(1);
    expect(stream.touches.map((item) => [item.kind, item.deltaY])).toEqual([
      ['right-click', undefined],
      ['scroll', -120],
      ['scroll', 120],
    ]);
  });

  it('renders custom quick and shortcut actions and sends raw sequences to the focused session', async () => {
    const { port, sent, tools } = createRecordingTuiPort({
      quickActions: [
        { id: 'qa1', label: 'Git 状态', sequence: 'git status\r', order: 0 },
      ],
      shortcutActions: [
        { id: 'sc1', label: 'Ctrl-R', sequence: '\x12', order: 0, row: 'top-scroll' },
      ],
    });
    render(
      <ModularShellHost
        disableLiveProvider
        tuiRuntimePortOverride={port}
        viewportOverride={{ widthPx: 390, heightPx: 844 }}
      />,
    );
    await waitFor(() => expect(screen.getByTestId('modular-workspace-grid')).toBeTruthy());
    fireEvent.click(screen.getByTestId('corner-trigger-bl'));
    fireEvent.click(screen.getByTestId('tui-quick-action-qa1'));
    fireEvent.click(screen.getByTestId('tui-shortcut-action-sc1'));
    fireEvent.click(screen.getByTestId('tui-edit-quick-actions'));
    fireEvent.click(screen.getByTestId('tui-edit-shortcuts'));
    expect(tools.map((tool) => tool.toolId)).toEqual(['quick-action-editor', 'shortcut-editor']);
    expect(sent).toEqual([
      { sessionId: 's1', sequence: 'git status\r' },
      { sessionId: 's1', sequence: '\x12' },
    ]);
  });

  it('binds a newly created terminal tab into the active workspace pane', async () => {
    const tui = createRecordingTuiPort();
    render(
      <ModularShellHost
        disableLiveProvider
        tuiRuntimePortOverride={tui.port}
        newTerminalTabOverride={{
          hosts: [{ id: 'h1', name: 'Host One', sessionName: 'new-tab' } as never],
          openHost: (hostId) => {
            if (hostId !== 'h1') return false;
            tui.addSession('s3');
            return true;
          },
        }}
        viewportOverride={{ widthPx: 390, heightPx: 844 }}
      />,
    );
    await waitFor(() => expect(screen.getByTestId('modular-workspace-grid')).toBeTruthy());
    fireEvent.click(screen.getByTestId('corner-trigger-tl'));
    fireEvent.click(screen.getByText('新建 Tab'));
    fireEvent.click(screen.getByText('终端'));
    fireEvent.click(screen.getByText('Host One · new-tab'));
    await waitFor(() => expect(screen.getByTestId('parity-tui').getAttribute('data-session')).toBe('s3'));
  });

  it('opens file hub and clipboard hub from the modular TL menu', async () => {
    const { port } = createRecordingTuiPort();
    const openFileHub = vi.fn();
    const openClipboardHub = vi.fn();
    render(
      <ModularShellHost
        disableLiveProvider
        tuiRuntimePortOverride={port}
        onOpenFileHub={openFileHub}
        onOpenClipboardHub={openClipboardHub}
        viewportOverride={{ widthPx: 390, heightPx: 844 }}
      />,
    );
    await waitFor(() => expect(screen.getByTestId('modular-workspace-grid')).toBeTruthy());
    fireEvent.click(screen.getByTestId('corner-trigger-tl'));
    fireEvent.click(screen.getByTestId('workspace-open-file-hub'));
    fireEvent.click(screen.getByTestId('corner-trigger-tl'));
    fireEvent.click(screen.getByTestId('workspace-open-clipboard-hub'));
    expect(openFileHub).toHaveBeenCalledTimes(1);
    expect(openClipboardHub).toHaveBeenCalledTimes(1);
  });
});
