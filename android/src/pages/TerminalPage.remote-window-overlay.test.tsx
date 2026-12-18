// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ComponentProps } from 'react';
import { useTerminalPipEligibility } from '../hooks/useTerminalPipEligibility';
import { Keyboard } from '@capacitor/keyboard';
import { Filesystem } from '@capacitor/filesystem';
import type { TerminalDebugOverlayProps } from '../lib/plugin-debug-console/debug-console-contract';
import type { RemoteWindowStreamTargetManifest, Session } from '../lib/types';
import type { TerminalQuickBarProps } from '../components/terminal/TerminalQuickBar';
import { TerminalPage as TerminalPageBase } from './TerminalPage';
import { renderTerminalShellUi } from '../lib/plugin-host/terminal-shell-ui-plugin';

function TerminalPage(props: ComponentProps<typeof TerminalPageBase>) {
  return (
    <TerminalPageBase
      {...props}
      renderTerminalShell={props.renderTerminalShell || renderTerminalShellUi}
    />
  );
}
import { TerminalDebugOverlay } from './TerminalPageDebugOverlay';
import { RemoteWindowOverlay } from '../components/terminal/RemoteWindowOverlay';
import type { RemoteWindowUiProps } from '../lib/plugin-remote-window/remote-window-contract';

const renderDebugConsole = (props: TerminalDebugOverlayProps) => (
  <TerminalDebugOverlay {...props} />
);

const streamQuickBar = () => screen.getAllByTestId('terminal-quickbar').at(-1)!;
const openRemoteWindowCorner = (name: '布局' | '工具' | '目标' | '输入') => {
  const testId = { 布局: 'remote-window-corner-layout', 工具: 'remote-window-quickbar-toggle-pill', 目标: 'remote-window-active-app-switch-button', 输入: 'remote-window-input-fav-toggle-pill' }[name];
  const trigger = screen.getByTestId(testId);
  if (trigger.getAttribute('aria-expanded') !== 'true') fireEvent.click(trigger);
};
const renderRemoteWindow = (props: RemoteWindowUiProps) => (
  <RemoteWindowOverlay {...props} />
);
const renderQuickBar = (props: TerminalQuickBarProps) => (
  <div
    data-testid="terminal-quickbar"
    data-remote-window-input-active={props.remoteWindowInputActive ? 'true' : 'false'}
    data-file-transfer-supported={props.fileTransferSupported ? 'true' : 'false'}
    ref={(element) => {
      if (element) {
        props.onMeasuredHeightChange?.(112);
      }
    }}
  >
    <button type="button" onClick={() => props.onSendSequence?.('\x1b[A')}>quickbar-arrow-up</button>
    <button type="button" onClick={() => props.onSessionDraftSend?.('继续执行\r')}>quickbar-send-draft</button>
    <button type="button" onClick={() => props.onOpenFileTransfer?.('browser')}>open-file-transfer</button>
    <button
      type="button"
      onClick={() => props.activeSessionId && props.onImagePaste?.(
        props.activeSessionId,
        new File(['image'], 'proof.png', { type: 'image/png' }),
      )}
    >
      quickbar-image
    </button>
    <button type="button" onClick={() => props.onToggleKeyboard?.()}>quickbar-keyboard</button>
    <button type="button" onClick={() => props.onToggleDebugOverlay?.()}>状态</button>
  </div>
);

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
    writeText: vi.fn(async () => undefined),
  }),
}));

vi.mock('@capacitor/app', () => ({
  App: {
    addListener: vi.fn(async () => ({ remove: vi.fn() })),
  },
}));

vi.mock('@capacitor/keyboard', () => ({
  Keyboard: {
    addListener: vi.fn(async () => ({ remove: vi.fn() })),
    hide: vi.fn(async () => undefined),
    show: vi.fn(async () => undefined),
  },
}));

vi.mock('@capacitor/filesystem', () => ({
  Directory: {
    ExternalStorage: 'EXTERNAL',
  },
  Filesystem: {
    mkdir: vi.fn(async () => undefined),
    writeFile: vi.fn(async () => undefined),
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

vi.mock('../components/terminal/TerminalHeader', () => ({
  TerminalHeader: () => <div data-testid="terminal-header" />,
}));

vi.mock('../components/terminal/TabManagerSheet', () => ({
  TabManagerSheet: () => null,
}));

vi.mock('../components/terminal/SessionScheduleSheet', () => ({
  SessionScheduleSheet: () => null,
}));

vi.mock('../components/terminal/FileTransferSheet', () => ({
  FileTransferSheet: () => null,
}));

vi.mock('../components/terminal/RemoteScreenshotSheet', () => ({
  RemoteScreenshotSheet: () => null,
}));

vi.mock('../components/TerminalView', () => ({
  TerminalView: ({ sessionId }: { sessionId: string }) => <div data-testid={`terminal-view-${sessionId}`} />,
}));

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

function makeTarget(): RemoteWindowStreamTargetManifest {
  return {
    streamTargetId: 'app-1',
    videoTarget: {
      kind: 'app-window',
      appBundleId: 'com.apple.TextEdit',
      pid: 123,
      windowId: 'window-1',
      title: 'TextEdit',
      windowBoundsTopLeftPx: { x: 10, y: 20, width: 800, height: 600 },
      cropRectTopLeftPx: { x: 10, y: 40, width: 800, height: 560 },
    },
    inputTarget: {
      kind: 'app-window',
    },
    streamMode: 'interactive',
    focusPolicy: 'bring-to-focus',
    inputRoute: 'os-event',
    capture: {
      source: 'ScreenCaptureKit',
      coordinateSpace: 'macos-top-left-px',
      scale: 1,
      createdAt: '2026-07-19T00:00:00.000Z',
    },
  };
}

function makeItermTarget(): RemoteWindowStreamTargetManifest {
  return {
    ...makeTarget(),
    streamTargetId: 'pane-1',
    videoTarget: {
      kind: 'iterm2-pane',
      appBundleId: 'com.googlecode.iterm2',
      pid: 456,
      windowId: 'window-2',
      title: 'zterm pane',
      windowBoundsTopLeftPx: { x: 10, y: 20, width: 800, height: 600 },
      cropRectTopLeftPx: { x: 10, y: 40, width: 800, height: 560 },
    },
    inputTarget: {
      kind: 'tmux-pane',
      itermSessionId: 'iterm-1',
      tty: '/dev/ttys001',
      tmuxSession: 'zterm',
      tmuxWindowId: '@1',
      tmuxPaneId: '%2',
    },
    inputRoute: 'tmux-input',
  };
}

function expectNoRemoteWindowInputFocus(sendInput: ReturnType<typeof vi.fn>) {
  const payloads = sendInput.mock.calls.map((call) => call[1]);
  expect(payloads.some((payload) => payload?.event?.kind === 'focus')).toBe(false);
}

function remoteWindowPayloads(sendInput: ReturnType<typeof vi.fn>) {
  return sendInput.mock.calls
    .map((call) => call[1])
    .filter(Boolean);
}

describe('TerminalPage remote window overlay', () => {
  beforeEach(() => {
    Object.defineProperties(HTMLVideoElement.prototype, {
      requestVideoFrameCallback: {
        configurable: true,
        value: vi.fn(() => 1),
      },
      cancelVideoFrameCallback: {
        configurable: true,
        value: vi.fn(),
      },
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    cleanup();
    vi.unstubAllGlobals();
    Reflect.deleteProperty(HTMLVideoElement.prototype, 'requestVideoFrameCallback');
    Reflect.deleteProperty(HTMLVideoElement.prototype, 'cancelVideoFrameCallback');
  });

  it('opens the picker through the active session and routes fullscreen quickbar input to the remote window', async () => {
    const session = makeSession('s1');
    const mediaStream = { id: 'media-stream-1' } as MediaStream;
    const onRequestRemoteWindowTargets = vi.fn(async () => ({
      requestId: 'rw-1',
      targets: [makeTarget()],
      errors: [],
    }));
    const onRequestRemoteWindowStreamStart = vi.fn(async (
      _sessionId: string,
      _target: RemoteWindowStreamTargetManifest,
      streamId: string,
    ) => ({
      streamId,
      mediaStream,
      bindings: [{ streamId, mediaPlanVersion: 2, lane: 'focus' as const, mediaEpoch: 0, mediaStream, trackId: 'mock-track' }],
      commitDecodedFrame: vi.fn(() => true),
      replaceLaneBinding: vi.fn(async () => false),
      started: {
        requestId: 'rw-start-1',
        streamId,
        targetId: 'app-1',
        mediaPlan: 'single-focus' as const,
        mediaPlanVersion: 1 as const,
        answer: { type: 'answer' as const, sdp: 'v=0' },
        capture: {
          source: 'ScreenCaptureKit' as const,
          frameWidth: 800,
          frameHeight: 560,
          frameRate: 30,
          targetKind: 'app-window' as const,
        },
        transport: {
          kind: 'webrtc-video' as const,
        },
      },
    }));
    const onSendRemoteWindowInput = vi.fn();
    const onQuickActionInput = vi.fn();
    const onSessionDraftSend = vi.fn();
    const onImagePaste = vi.fn();
    const onActiveBodySubscriptionSuppressedChange = vi.fn();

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
        onActiveBodySubscriptionSuppressedChange={onActiveBodySubscriptionSuppressedChange}
        onRequestRemoteWindowTargets={onRequestRemoteWindowTargets}
        onRequestRemoteWindowStreamStart={onRequestRemoteWindowStreamStart}
        onSendRemoteWindowInput={onSendRemoteWindowInput}
        onImagePaste={onImagePaste}
        onQuickActionInput={onQuickActionInput}
        onSessionDraftSend={onSessionDraftSend}
        renderDebugConsole={renderDebugConsole}
        renderRemoteWindow={renderRemoteWindow}
        renderQuickBar={renderQuickBar}
        quickActions={[]}
        shortcutActions={[]}
        sessionDraft=""
      />,
    );

    expect(screen.getByTestId('terminal-quickbar')).toBeTruthy();
    expect(screen.getByTestId('terminal-stage-shell').getAttribute('style') || '').toMatch(/bottom: 0px/);
    fireEvent.click(screen.getByRole('button', { name: '打开远程窗口' }));

    await waitFor(() => {
      expect(onRequestRemoteWindowTargets).toHaveBeenCalledWith('s1');
      expect(screen.getByTestId('remote-window-target-app-1')).toBeTruthy();
      expect(screen.getAllByTestId('terminal-quickbar').length).toBeGreaterThan(0);
      expect(screen.queryByTestId('terminal-quickbar-shell')).toBeNull();
      expect(screen.getByTestId('terminal-stage-shell').getAttribute('style') || '').toMatch(/bottom: 0px/);
      expect(onActiveBodySubscriptionSuppressedChange).toHaveBeenCalledWith(true);
    });

    fireEvent.click(screen.getByTestId('remote-window-target-app-1'));

    await waitFor(() => {
      const lockedOverlay = screen.getByTestId('remote-window-locked-overlay');
      expect(lockedOverlay.getAttribute('data-mode')).toBe('fullscreen');
      expect(onRequestRemoteWindowStreamStart).toHaveBeenCalledWith('s1', expect.objectContaining({
        streamTargetId: 'app-1',
      }), expect.stringMatching(/^rw-stream-/), expect.objectContaining({
        purpose: 'focus',
        videoProfile: expect.objectContaining({
          preference: 'quality',
          maxBitrateBps: 3_000_000,
          maxFrameRateFps: 60,
          maxCaptureWidth: expect.any(Number),
          maxCaptureHeight: expect.any(Number),
          maxFrameAgeMs: 150,
          interactionActive: false,
          overviewMaxBitrateBps: 300_000,
          overviewMaxFrameRateFps: 2,
        }),
      }));
      expect(screen.getByTestId('remote-window-video')).toBeTruthy();
      expect(screen.queryByTestId('terminal-view-s1')).toBeTruthy();
      openRemoteWindowCorner('工具');
      expect(screen.getByTestId('remote-window-own-quickbar-dock')).toBeTruthy();
      expect(streamQuickBar()).toBeTruthy();
      expect(onActiveBodySubscriptionSuppressedChange).toHaveBeenLastCalledWith(true);
    });
    await screen.findByTestId('remote-window-corner-layout');

    fireEvent.click(screen.getAllByText('quickbar-image').at(-1)!);
    await waitFor(() => {
      expect(onImagePaste).toHaveBeenCalledWith('s1', expect.any(File), {
        pasteTarget: {
          kind: 'remote-window',
          streamId: expect.stringMatching(/^rw-stream-/),
          targetId: 'app-1',
          pasteShortcut: 'cmd+v',
        },
      });
    });

    openRemoteWindowCorner('布局');
    fireEvent.click(screen.getByRole('button', { name: '打开浮窗' }));
    fireEvent.pointerDown(screen.getByTestId('terminal-pane-shell'));
    await waitFor(() => {
      expect(streamQuickBar().getAttribute('data-remote-window-input-active')).toBe('false');
    });
    fireEvent.click(screen.getAllByText('quickbar-image').at(-1)!);
    await waitFor(() => {
      expect(onImagePaste).toHaveBeenLastCalledWith('s1', expect.any(File));
    });

    fireEvent.click(screen.getByRole('button', { name: '关闭浮窗' }));
    openRemoteWindowCorner('工具');
    await waitFor(() => {
      expect(screen.getByTestId('remote-window-own-quickbar-dock')).toBeTruthy();
      expect(onActiveBodySubscriptionSuppressedChange).toHaveBeenLastCalledWith(true);
    });

    onSendRemoteWindowInput.mockClear();
    fireEvent.click(screen.getAllByText('quickbar-arrow-up').at(-1)!);
    await waitFor(() => {
      expect(onSendRemoteWindowInput).toHaveBeenCalledWith('s1', expect.objectContaining({
        streamId: expect.stringMatching(/^rw-stream-/),
        targetId: 'app-1',
        event: expect.objectContaining({
          kind: 'key',
          phase: 'down',
          key: 'ArrowUp',
          code: 'ArrowUp',
        }),
      }));
      expect(onQuickActionInput).not.toHaveBeenCalled();
    });
    expect(onSendRemoteWindowInput.mock.calls.map((call) => call[1].event.kind)).toEqual([
      'key',
      'key',
    ]);
    expectNoRemoteWindowInputFocus(onSendRemoteWindowInput);

    onSendRemoteWindowInput.mockClear();
    fireEvent.click(screen.getAllByText('quickbar-send-draft').at(-1)!);
    await waitFor(() => {
      expect(onSendRemoteWindowInput).toHaveBeenCalledWith('s1', expect.objectContaining({
        targetId: 'app-1',
        event: expect.objectContaining({
          kind: 'key',
          phase: 'down',
          key: '继续执行',
          text: '继续执行',
        }),
      }));
      expect(onSendRemoteWindowInput).toHaveBeenCalledWith('s1', expect.objectContaining({
        targetId: 'app-1',
        event: expect.objectContaining({
          kind: 'key',
          phase: 'down',
          key: 'Enter',
          code: 'Enter',
        }),
      }));
      expect(onSessionDraftSend).not.toHaveBeenCalled();
    });
    expectNoRemoteWindowInputFocus(onSendRemoteWindowInput);

    fireEvent.click(screen.getAllByText('quickbar-keyboard').at(-1)!);
    await waitFor(() => {
      expect(Keyboard.show).toHaveBeenCalled();
    });

    openRemoteWindowCorner('布局');
    fireEvent.click(screen.getByRole('button', { name: '打开浮窗' }));
    await waitFor(() => {
      expect(streamQuickBar().getAttribute('data-remote-window-input-active')).toBe('true');
      expect(onActiveBodySubscriptionSuppressedChange).toHaveBeenLastCalledWith(false);
    });

    fireEvent.click(screen.getByRole('button', { name: '关闭浮窗' }));
    await waitFor(() => {
      expect(screen.getByTestId('remote-window-locked-overlay').getAttribute('data-mode')).toBe('fullscreen');
    });
    openRemoteWindowCorner('布局');
    fireEvent.click(await screen.findByRole('button', { name: '退出串流' }));
    await waitFor(() => {
      expect(screen.queryByTestId('remote-window-locked-overlay')).toBeNull();
      expect(screen.getAllByTestId('terminal-quickbar').length).toBeGreaterThan(0);
      expect(onActiveBodySubscriptionSuppressedChange).toHaveBeenLastCalledWith(false);
    });
  });

  it('closes the embedded resource sheet when the fullscreen remote-window close button is pressed', async () => {
    const onOpenConnections = vi.fn();
    const session = makeSession('s1');
    const mediaStream = { id: 'media-stream-embedded-close' } as MediaStream;
    const onRequestRemoteWindowTargets = vi.fn(async () => ({
      requestId: 'rw-embedded-close',
      targets: [makeTarget()],
      errors: [],
    }));
    const onRequestRemoteWindowStreamStart = vi.fn(async (
      _sessionId: string,
      _target: RemoteWindowStreamTargetManifest,
      streamId: string,
    ) => ({
      streamId,
      mediaStream,
      bindings: [{ streamId, mediaPlanVersion: 2, lane: 'focus' as const, mediaEpoch: 0, mediaStream, trackId: 'mock-track' }],
      commitDecodedFrame: vi.fn(() => true),
      replaceLaneBinding: vi.fn(async () => false),
      started: {
        requestId: 'rw-start-embedded-close',
        streamId,
        targetId: 'app-1',
        mediaPlan: 'single-focus' as const,
        mediaPlanVersion: 1 as const,
        answer: { type: 'answer' as const, sdp: 'v=0' },
        capture: {
          source: 'ScreenCaptureKit' as const,
          frameWidth: 800,
          frameHeight: 560,
          frameRate: 30,
          targetKind: 'app-window' as const,
        },
        transport: {
          kind: 'webrtc-video' as const,
        },
      },
    }));
    const fileBrowserPort = {
      daemonFileScopeId: 'daemon:s1',
      sendJson: vi.fn(),
      onFileTransferMessage: vi.fn(() => () => undefined),
      fileTransferRuntime: { getState: vi.fn(), open: vi.fn() },
      onFileTransferStateChange: vi.fn(() => () => undefined),
      dispose: vi.fn(async () => undefined),
    };
    render(
      <TerminalPage
        sessions={[session]}
        activeSession={session}
        onSwitchSession={vi.fn()}
        onMoveSession={vi.fn()}
        onRenameSession={vi.fn()}
        onCloseSession={vi.fn()}
        onOpenConnections={onOpenConnections}
        onOpenQuickTabPicker={vi.fn()}
        onResize={vi.fn()}
        onTerminalInput={vi.fn()}
        onTerminalViewportChange={vi.fn()}
        onRequestRemoteWindowTargets={onRequestRemoteWindowTargets}
        onRequestRemoteWindowStreamStart={onRequestRemoteWindowStreamStart}
        onSendRemoteWindowInput={vi.fn()}
        onStopRemoteWindowStream={vi.fn()}
        renderRemoteWindow={renderRemoteWindow}
        renderQuickBar={renderQuickBar}
        renderFileBrowser={() => <div data-testid="embedded-file-browser" />}
        resolveFileBrowserSessionPort={() => fileBrowserPort as any}
        openRemoteWindowInResourceDrawer
        quickActions={[]}
        shortcutActions={[]}
        sessionDraft=""
      />,
    );

    fireEvent.click(screen.getByText('open-file-transfer'));
    expect(await screen.findByTestId('resource-bottom-sheet')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '窗口串流' }));

    fireEvent.click(await screen.findByTestId('remote-window-target-app-1'));
    await waitFor(() => {
      expect(screen.getByTestId('remote-window-locked-overlay').getAttribute('data-mode')).toBe('floating');
    });

    const grip = screen.getByTestId('resource-bottom-sheet-grip');
    fireEvent.touchStart(grip, { touches: [{ clientY: 300 }] });
    fireEvent.touchEnd(grip, { changedTouches: [{ clientY: 180 }] });
    await waitFor(() => {
      expect(screen.getByTestId('remote-window-locked-overlay').getAttribute('data-mode')).toBe('fullscreen');
    });

    fireEvent.click(screen.getByRole('button', { name: '布局' }));
    fireEvent.click(screen.getByRole('button', { name: '退出串流' }));
    expect(onOpenConnections.mock.calls).toEqual([['stream']]);
    await waitFor(() => {
      expect(screen.queryByTestId('resource-bottom-sheet')).toBeNull();
      expect(screen.queryByTestId('remote-window-locked-overlay')).toBeNull();
    });
  });

  it('walks the page Back/Escape daisy chain from fullscreen shrink to the existing local exit path', async () => {
    const onOpenConnections = vi.fn();
    const setPipEligible = vi.fn(async (_input: { enabled: boolean }) => {});
    vi.stubGlobal('Capacitor', { Plugins: { RemoteWindowPip: { setPipEligible } } });
    const session = makeSession('s1');
    const mockTrack = { id: 'mock-track', kind: 'video', readyState: 'live', enabled: true, muted: false } as unknown as MediaStreamTrack;
    const mediaStream = {
      id: 'media-stream-page-back',
      getVideoTracks: () => [mockTrack],
      getTracks: () => [mockTrack],
    } as unknown as MediaStream;
    const onRequestRemoteWindowTargets = vi.fn(async () => ({
      requestId: 'rw-page-back',
      targets: [makeTarget()],
      errors: [],
    }));
    const onRequestRemoteWindowStreamStart = vi.fn(async (
      _sessionId: string,
      _target: RemoteWindowStreamTargetManifest,
      streamId: string,
    ) => ({
      streamId,
      mediaStream,
      bindings: [{ streamId, mediaPlanVersion: 2 as const, lane: 'focus' as const, mediaEpoch: 0, mediaStream, trackId: 'mock-track' }],
      commitDecodedFrame: vi.fn(() => true),
      replaceLaneBinding: vi.fn(async () => false),
      started: {
        requestId: 'rw-start-page-back',
        streamId,
        targetId: 'app-1',
        mediaPlan: 'single-focus' as const,
        mediaPlanVersion: 1 as const,
        answer: { type: 'answer' as const, sdp: 'v=0' },
        capture: {
          source: 'ScreenCaptureKit' as const,
          frameWidth: 800,
          frameHeight: 560,
          frameRate: 30,
          targetKind: 'app-window' as const,
        },
        transport: {
          kind: 'webrtc-video' as const,
        },
      },
    }));
    const onStopRemoteWindowStream = vi.fn();

    render(
      <TerminalPage
        sessions={[session]}
        activeSession={session}
        onSwitchSession={vi.fn()}
        onMoveSession={vi.fn()}
        onRenameSession={vi.fn()}
        onCloseSession={vi.fn()}
        onOpenConnections={onOpenConnections}
        onOpenQuickTabPicker={vi.fn()}
        onResize={vi.fn()}
        onTerminalInput={vi.fn()}
        onTerminalViewportChange={vi.fn()}
        renderDebugConsole={renderDebugConsole}
        renderRemoteWindow={renderRemoteWindow}
        renderQuickBar={renderQuickBar}
        onRequestRemoteWindowTargets={onRequestRemoteWindowTargets}
        onRequestRemoteWindowStreamStart={onRequestRemoteWindowStreamStart}
        onSendRemoteWindowInput={vi.fn()}
        onStopRemoteWindowStream={onStopRemoteWindowStream}
        quickActions={[]}
        shortcutActions={[]}
        sessionDraft=""
      />,
    );

    // TUI must never enable PiP; only an active playing video stream may enter PiP.
    expect(setPipEligible.mock.calls.at(-1)?.[0].enabled).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: '打开远程窗口' }));
    fireEvent.click(await screen.findByTestId('remote-window-target-app-1'));
    expect(setPipEligible.mock.calls.at(-1)?.[0].enabled).toBe(false);
    await screen.findByTestId('remote-window-video');

    expect(setPipEligible.mock.calls.at(-1)?.[0].enabled).toBe(false);
    expect(screen.getByRole('button', { name: '布局' })).toBeTruthy();
    await waitFor(() => {
      expect(screen.getByTestId('remote-window-locked-overlay').getAttribute('data-mode')).toBe('fullscreen');
    });

    // Escape first shrinks fullscreen back to floating, then runs the existing
    // local exit path; it never touches host/capture identity.
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onOpenConnections).not.toHaveBeenCalled();
    await waitFor(() => {
      expect(screen.getByTestId('remote-window-locked-overlay').getAttribute('data-mode')).toBe('floating');
    });
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onOpenConnections.mock.calls).toEqual([['stream']]);
    await waitFor(() => {
      expect(screen.queryByTestId('remote-window-locked-overlay')).toBeNull();
    });
  });

  it('enables PiP only when an active stream reports a surface aspect and never for TUI', () => {
    const setPipEligible = vi.fn(async (_input: { enabled: boolean; width?: number; height?: number }) => {});
    vi.stubGlobal('Capacitor', { Plugins: { RemoteWindowPip: { setPipEligible } } });
    const session = makeSession('s1');

    const { result, rerender } = renderHook(
      ({ blocked, tui }: { blocked: boolean; tui: Session | null }) => useTerminalPipEligibility({ blocked, tui }),
      { initialProps: { blocked: false, tui: session } },
    );

    expect(setPipEligible.mock.calls.at(-1)?.[0]).toEqual({ enabled: false });

    act(() => {
      result.current({ width: 900, height: 1200 });
    });
    expect(setPipEligible.mock.calls.at(-1)?.[0]).toEqual({ enabled: true, width: 900, height: 1200 });

    rerender({ blocked: true, tui: session });
    expect(setPipEligible.mock.calls.at(-1)?.[0]).toEqual({ enabled: false });
  });

  it('routes phone video-surface tap and touch drag through remote-window input instead of terminal input', async () => {
    const session = makeSession('s1');
    const mediaStream = { id: 'media-stream-1' } as MediaStream;
    const onRequestRemoteWindowTargets = vi.fn(async () => ({
      requestId: 'rw-1',
      targets: [makeTarget()],
      errors: [],
    }));
    const onRequestRemoteWindowStreamStart = vi.fn(async (
      _sessionId: string,
      _target: RemoteWindowStreamTargetManifest,
      streamId: string,
    ) => ({
      streamId,
      mediaStream,
      bindings: [{ streamId, mediaPlanVersion: 2, lane: 'focus' as const, mediaEpoch: 0, mediaStream, trackId: 'mock-track' }],
      commitDecodedFrame: vi.fn(() => true),
      replaceLaneBinding: vi.fn(async () => false),
      started: {
        requestId: 'rw-start-1',
        streamId,
        targetId: 'app-1',
        mediaPlan: 'single-focus' as const,
        mediaPlanVersion: 1 as const,
        answer: { type: 'answer' as const, sdp: 'v=0' },
        capture: {
          source: 'ScreenCaptureKit' as const,
          frameWidth: 800,
          frameHeight: 560,
          frameRate: 12,
          targetKind: 'app-window' as const,
        },
        transport: {
          kind: 'webrtc-video' as const,
        },
      },
    }));
    const onSendRemoteWindowInput = vi.fn();
    const onTerminalInput = vi.fn();
    let remoteWindowMessageHandler: ((msg: any) => void) | null = null;
    const onRemoteWindowMessage = vi.fn((handler: (msg: any) => void) => {
      remoteWindowMessageHandler = handler;
      return () => {
        if (remoteWindowMessageHandler === handler) {
          remoteWindowMessageHandler = null;
        }
      };
    });
    let remoteWindowInputOutcomeHandler: ((outcome: any) => void) | null = null;
    const onRemoteWindowInputOutcome = vi.fn((handler: (outcome: any) => void) => {
      remoteWindowInputOutcomeHandler = handler;
      return () => {
        if (remoteWindowInputOutcomeHandler === handler) {
          remoteWindowInputOutcomeHandler = null;
        }
      };
    });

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
        onTerminalInput={onTerminalInput}
        onTerminalViewportChange={vi.fn()}
        renderDebugConsole={renderDebugConsole}
        renderRemoteWindow={renderRemoteWindow}
        renderQuickBar={renderQuickBar}
        onRequestRemoteWindowTargets={onRequestRemoteWindowTargets}
        onRequestRemoteWindowStreamStart={onRequestRemoteWindowStreamStart}
        onSendRemoteWindowInput={onSendRemoteWindowInput}
        onRemoteWindowMessage={onRemoteWindowMessage}
        onRemoteWindowInputOutcome={onRemoteWindowInputOutcome}
        quickActions={[]}
        shortcutActions={[]}
        sessionDraft=""
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: '打开远程窗口' }));
    await screen.findByTestId('remote-window-target-app-1');
    fireEvent.click(screen.getByTestId('remote-window-target-app-1'));
    await screen.findByTestId('remote-window-video');

    const surface = screen.getByTestId('remote-window-video-surface');
    Object.defineProperty(surface, 'getBoundingClientRect', {
      configurable: true,
      value: () => ({
        x: 0,
        y: 0,
        left: 0,
        top: 0,
        right: 200,
        bottom: 100,
        width: 200,
        height: 100,
        toJSON: () => ({}),
      }),
    });

    fireEvent.pointerDown(surface, {
      pointerId: 31,
      pointerType: 'touch',
      clientX: 100,
      clientY: 50,
      button: 0,
      buttons: 1,
    });
    fireEvent.pointerUp(surface, {
      pointerId: 31,
      pointerType: 'touch',
      clientX: 100,
      clientY: 50,
      button: 0,
      buttons: 0,
    });

    await waitFor(() => {
      expect(remoteWindowPayloads(onSendRemoteWindowInput)).toHaveLength(1);
    });
    expectNoRemoteWindowInputFocus(onSendRemoteWindowInput);
    expect(onSendRemoteWindowInput.mock.calls.map((call) => call[1].event.kind)).toEqual([
      'click',
    ]);
    expect(remoteWindowPayloads(onSendRemoteWindowInput)[0]).toMatchObject({
      streamId: expect.stringMatching(/^rw-stream-/),
      targetId: 'app-1',
      event: {
        kind: 'click',
        pointerId: 31,
        button: 'left',
        normalizedX: 0.5,
        normalizedY: 0.5,
        x: 410,
        y: 320,
      },
    });
    expect(onTerminalInput).not.toHaveBeenCalled();

    openRemoteWindowCorner('布局');
    fireEvent.click(screen.getByRole('button', { name: '打开浮窗' }));
    fireEvent.click(screen.getByRole('button', { name: '工具' }));
    fireEvent.click(screen.getByRole('button', { name: '状态' }));
    await waitFor(() => {
      expect(screen.getByTestId('terminal-debug-remote-window-context').textContent).toContain('CTX Y');
      expect(screen.getByTestId('terminal-debug-remote-window-event').textContent).toContain('overlay · SEND Y · click #31 left');
      expect(screen.getByTestId('terminal-debug-remote-window-point').textContent).toContain('410,320 n=0.50,0.50');
      expect(screen.getByTestId('terminal-debug-remote-window-counts').textContent).toContain('F 0 · D 0 · M 0 · U 0 · C 1');
      expect(screen.getByTestId('terminal-debug-remote-window-video').textContent).toContain('aY');
      expect(screen.getByTestId('terminal-debug-remote-window-video').textContent).toContain('vN');
    });

    const firstPayload = remoteWindowPayloads(onSendRemoteWindowInput)[0];
    act(() => {
      remoteWindowInputOutcomeHandler?.({
        sequence: 'rw-input-accepted-1',
        streamId: firstPayload.streamId,
        targetId: firstPayload.targetId,
        status: 'delivered',
        source: 'daemon-ack',
        execution: 'confirmed',
      });
    });

    await waitFor(() => {
      expect(screen.getByTestId('terminal-debug-remote-window-result').textContent).toContain('ACK rw-input-accepted-1 daemon-ack/confirmed');
      expect(screen.getByTestId('terminal-debug-remote-window-counts').textContent).toContain('A 1 · E 0');
    });

    act(() => {
      remoteWindowInputOutcomeHandler?.({
        sequence: 'rw-input-error-1',
        streamId: firstPayload.streamId,
        targetId: firstPayload.targetId,
        status: 'failed',
        source: 'client-timeout',
        execution: 'unconfirmed',
        error: {
          code: 'remote_window_input_ack_timeout',
          message: 'Remote window input ACK timed out',
        },
      });
    });

    await waitFor(() => {
      expect(screen.getByTestId('terminal-debug-remote-window-result').textContent).toContain('NAK rw-input-error-1 client-timeout/unconfirmed');
      expect(screen.getByTestId('terminal-debug-remote-window-counts').textContent).toContain('A 1 · E 1');
    });

    onSendRemoteWindowInput.mockClear();
    fireEvent.pointerDown(surface, {
      pointerId: 32,
      pointerType: 'touch',
      clientX: 100,
      clientY: 70,
      button: 0,
      buttons: 1,
    });
    fireEvent.pointerMove(surface, {
      pointerId: 32,
      pointerType: 'touch',
      clientX: 100,
      clientY: 40,
      button: 0,
      buttons: 1,
    });
    fireEvent.pointerUp(surface, {
      pointerId: 32,
      pointerType: 'touch',
      clientX: 100,
      clientY: 40,
      button: 0,
      buttons: 0,
    });
    await waitFor(() => {
      expect(remoteWindowPayloads(onSendRemoteWindowInput)).toHaveLength(1);
    });
    expectNoRemoteWindowInputFocus(onSendRemoteWindowInput);
    expect(onSendRemoteWindowInput.mock.calls.map((call) => call[1].event.kind)).toEqual([
      'scroll',
    ]);
    expect(remoteWindowPayloads(onSendRemoteWindowInput).map((payload) => payload.event)).toEqual([
      expect.objectContaining({
        kind: 'scroll',
        unit: 'pixel',
      }),
    ]);
    expect(onTerminalInput).not.toHaveBeenCalled();

    fireEvent.pointerUp(surface, {
      pointerId: 32,
      pointerType: 'touch',
      clientX: 100,
      clientY: 40,
      button: 0,
      buttons: 0,
    });

    await waitFor(() => {
      expect(screen.getByTestId('terminal-debug-remote-window-event').textContent).toContain('scroll');
    });
  });

  it('invalidates the remote-window overlay when daemon reports the input stream is missing', async () => {
    const session = makeSession('s1');
    const mediaStream = { id: 'media-stream-1' } as MediaStream;
    const onRequestRemoteWindowTargets = vi.fn(async () => ({
      requestId: 'rw-1',
      targets: [makeTarget()],
      errors: [],
    }));
    const onRequestRemoteWindowStreamStart = vi.fn(async (
      _sessionId: string,
      _target: RemoteWindowStreamTargetManifest,
      streamId: string,
    ) => ({
      streamId,
      mediaStream,
      bindings: [{ streamId, mediaPlanVersion: 2, lane: 'focus' as const, mediaEpoch: 0, mediaStream, trackId: 'mock-track' }],
      commitDecodedFrame: vi.fn(() => true),
      replaceLaneBinding: vi.fn(async () => false),
      started: {
        requestId: 'rw-start-1',
        streamId,
        targetId: 'app-1',
        mediaPlan: 'single-focus' as const,
        mediaPlanVersion: 1 as const,
        answer: { type: 'answer' as const, sdp: 'v=0' },
        capture: {
          source: 'ScreenCaptureKit' as const,
          frameWidth: 800,
          frameHeight: 560,
          frameRate: 12,
          targetKind: 'app-window' as const,
        },
        transport: {
          kind: 'webrtc-video' as const,
        },
      },
    }));
    const onSendRemoteWindowInput = vi.fn();
    let remoteWindowMessageHandler: ((msg: any) => void) | null = null;
    const onRemoteWindowMessage = vi.fn((handler: (msg: any) => void) => {
      remoteWindowMessageHandler = handler;
      return () => {
        if (remoteWindowMessageHandler === handler) {
          remoteWindowMessageHandler = null;
        }
      };
    });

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
        renderDebugConsole={renderDebugConsole}
        renderRemoteWindow={renderRemoteWindow}
        renderQuickBar={renderQuickBar}
        onRequestRemoteWindowTargets={onRequestRemoteWindowTargets}
        onRequestRemoteWindowStreamStart={onRequestRemoteWindowStreamStart}
        onSendRemoteWindowInput={onSendRemoteWindowInput}
        onRemoteWindowMessage={onRemoteWindowMessage}
        quickActions={[]}
        shortcutActions={[]}
        sessionDraft=""
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: '打开远程窗口' }));
    await screen.findByTestId('remote-window-target-app-1');
    fireEvent.click(screen.getByTestId('remote-window-target-app-1'));
    await screen.findByTestId('remote-window-video');

    await waitFor(() => {
      // 双流：单连接双 track（overview + focus），startStream 只调用一次
      expect(onRequestRemoteWindowStreamStart).toHaveBeenCalledTimes(1);
    });
    const streamId = onRequestRemoteWindowStreamStart.mock.calls[0]?.[2] || '';
    expect(streamId).toEqual(expect.stringMatching(/^rw-stream-/));

    act(() => {
      remoteWindowMessageHandler?.({
        type: 'remote-window-input-ack',
        control: {
          version: 1,
          sequence: 'rw-input-stale-stream',
          accepted: false,
          retryable: false,
          duplicate: false,
          receivedAtMs: 1,
          error: {
            code: 'remote_window_input_stream_missing',
            message: 'remote window stream is not active',
          },
        },
        payload: {
          streamId,
          targetId: 'app-1',
        },
      });
    });

    await waitFor(() => {
      expect(screen.getByTestId('remote-window-stream-error').textContent).toContain('remote window stream is not active');
    });
    expect(screen.queryByTestId('remote-window-video')).toBeNull();
  });

  it('stops the remote-window stream when the app goes to background', async () => {
    const session = makeSession('s1');
    const mediaStream = { id: 'media-stream-1' } as MediaStream;
    const onRequestRemoteWindowTargets = vi.fn(async () => ({
      requestId: 'rw-1',
      targets: [makeTarget()],
      errors: [],
    }));
    const onRequestRemoteWindowStreamStart = vi.fn(async (
      _sessionId: string,
      _target: RemoteWindowStreamTargetManifest,
      streamId: string,
    ) => ({
      streamId,
      mediaStream,
      bindings: [{ streamId, mediaPlanVersion: 2, lane: 'focus' as const, mediaEpoch: 0, mediaStream, trackId: 'mock-track' }],
      commitDecodedFrame: vi.fn(() => true),
      replaceLaneBinding: vi.fn(async () => false),
      started: {
        requestId: 'rw-start-1',
        streamId,
        targetId: 'app-1',
        mediaPlan: 'single-focus' as const,
        mediaPlanVersion: 1 as const,
        answer: { type: 'answer' as const, sdp: 'v=0' },
        capture: {
          source: 'ScreenCaptureKit' as const,
          frameWidth: 800,
          frameHeight: 560,
          frameRate: 30,
          targetKind: 'app-window' as const,
        },
        transport: {
          kind: 'webrtc-video' as const,
        },
      },
    }));
    const onStopRemoteWindowStream = vi.fn(() => true);
    const onActiveBodySubscriptionSuppressedChange = vi.fn();

    const renderPage = (appForegroundActive: boolean) => (
      <TerminalPage
        appForegroundActive={appForegroundActive}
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
        renderDebugConsole={renderDebugConsole}
        renderRemoteWindow={renderRemoteWindow}
        renderQuickBar={renderQuickBar}
        onActiveBodySubscriptionSuppressedChange={onActiveBodySubscriptionSuppressedChange}
        onRequestRemoteWindowTargets={onRequestRemoteWindowTargets}
        onRequestRemoteWindowStreamStart={onRequestRemoteWindowStreamStart}
        onStopRemoteWindowStream={onStopRemoteWindowStream}
        quickActions={[]}
        shortcutActions={[]}
        sessionDraft=""
      />
    );

    const view = render(renderPage(true));
    fireEvent.click(screen.getByRole('button', { name: '打开远程窗口' }));
    await screen.findByTestId('remote-window-target-app-1');
    fireEvent.click(screen.getByTestId('remote-window-target-app-1'));
    await waitFor(() => expect(screen.getByTestId('remote-window-video')).toBeTruthy());

    view.rerender(renderPage(false));
    await waitFor(() => {
      // Brief background keeps the WebRTC stream warm (no immediate stopStream)
      // so foreground resume is instant without cold renegotiation.
      expect(onStopRemoteWindowStream).not.toHaveBeenCalled();
      expect(screen.getByTestId('remote-window-locked-overlay')).toBeTruthy();
    });

    view.rerender(renderPage(true));
    await waitFor(() => {
      expect(onStopRemoteWindowStream).not.toHaveBeenCalled();
      expect(screen.getByTestId('remote-window-locked-overlay')).toBeTruthy();
    });
  });

  it('saves a remote-window screenshot through the existing screenshot transfer path without focusing input', async () => {
    const session = makeSession('s1');
    const mediaStream = { id: 'media-stream-1' } as MediaStream;
    const canvasToDataUrl = vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockImplementation(() => {
      throw new Error('local video canvas screenshot must not be used');
    });
    const onRequestRemoteWindowTargets = vi.fn(async () => ({
      requestId: 'rw-1',
      targets: [makeTarget()],
      errors: [],
    }));
    const onRequestRemoteWindowStreamStart = vi.fn(async (
      _sessionId: string,
      _target: RemoteWindowStreamTargetManifest,
      streamId: string,
    ) => ({
      streamId,
      mediaStream,
      bindings: [{ streamId, mediaPlanVersion: 2, lane: 'focus' as const, mediaEpoch: 0, mediaStream, trackId: 'mock-track' }],
      commitDecodedFrame: vi.fn(() => true),
      replaceLaneBinding: vi.fn(async () => false),
      started: {
        requestId: 'rw-start-1',
        streamId,
        targetId: 'app-1',
        mediaPlan: 'single-focus' as const,
        mediaPlanVersion: 1 as const,
        answer: { type: 'answer' as const, sdp: 'v=0' },
        capture: {
          source: 'ScreenCaptureKit' as const,
          frameWidth: 800,
          frameHeight: 560,
          frameRate: 30,
          targetKind: 'app-window' as const,
        },
        transport: {
          kind: 'webrtc-video' as const,
        },
      },
    }));
    const onRequestRemoteScreenshot = vi.fn(async () => ({
      fileName: 'remote-window-TextEdit.png',
      mimeType: 'image/png' as const,
      dataBase64: 'cG5n',
      totalBytes: 3,
    }));
    const onSendRemoteWindowInput = vi.fn();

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
        renderDebugConsole={renderDebugConsole}
        renderRemoteWindow={renderRemoteWindow}
        renderQuickBar={renderQuickBar}
        onRequestRemoteScreenshot={onRequestRemoteScreenshot}
        onRequestRemoteWindowTargets={onRequestRemoteWindowTargets}
        onRequestRemoteWindowStreamStart={onRequestRemoteWindowStreamStart}
        onSendRemoteWindowInput={onSendRemoteWindowInput}
        quickActions={[]}
        shortcutActions={[]}
        sessionDraft=""
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: '打开远程窗口' }));
    await screen.findByTestId('remote-window-target-app-1');
    fireEvent.click(screen.getByTestId('remote-window-target-app-1'));
    await screen.findByTestId('remote-window-video');
    onSendRemoteWindowInput.mockClear();

    openRemoteWindowCorner('工具');
    fireEvent.click(screen.getByRole('button', { name: '截屏远程窗口' }));

    await waitFor(() => {
      expect(onRequestRemoteScreenshot).toHaveBeenCalledWith('s1', undefined, {
        target: {
          kind: 'remote-window',
          target: expect.objectContaining({
            streamTargetId: 'app-1',
          }),
        },
      });
      expect(Filesystem.writeFile).toHaveBeenCalledWith(expect.objectContaining({
        path: '/storage/emulated/0/Download/zterm/remote-window-TextEdit.png',
        data: 'cG5n',
      }));
      expect(screen.getByTestId('remote-window-screenshot-status').textContent).toContain('原始截图已保存');
    });
    expect(canvasToDataUrl).not.toHaveBeenCalled();
    canvasToDataUrl.mockRestore();
    expect(onSendRemoteWindowInput).not.toHaveBeenCalled();
  });

  it('switches same-app windows from the title without a persistent thumbnail strip', async () => {
    const session = makeSession('s1');
    const mainTarget = makeTarget();
    const childTarget: RemoteWindowStreamTargetManifest = {
      ...makeTarget(),
      streamTargetId: 'app-child',
      videoTarget: {
        ...mainTarget.videoTarget,
        windowId: 'window-2',
        title: 'TextEdit Preview',
        windowBoundsTopLeftPx: { x: 80, y: 90, width: 300, height: 220 },
        cropRectTopLeftPx: { x: 80, y: 90, width: 300, height: 220 },
      },
    };
    const onRequestRemoteWindowTargets = vi.fn(async () => ({
      requestId: 'rw-1',
      targets: [childTarget, mainTarget],
      errors: [],
    }));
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
        renderDebugConsole={renderDebugConsole}
        renderRemoteWindow={renderRemoteWindow}
        renderQuickBar={renderQuickBar}
        onRequestRemoteWindowTargets={onRequestRemoteWindowTargets}
        quickActions={[]}
        shortcutActions={[]}
        sessionDraft=""
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: '打开远程窗口' }));
    await screen.findByTestId('remote-window-app-group-com-apple-TextEdit-123');
    fireEvent.click(screen.getByTestId('remote-window-app-group-com-apple-TextEdit-123'));

    const title = await screen.findByTestId('remote-window-active-app-switch-button');
    expect(title.textContent).toContain('1/2');
    expect(screen.queryByTestId('remote-window-video-window-thumbnail-app-child')).toBeNull();
    fireEvent.click(title);
    const child = screen.getByTestId('remote-window-active-app-switch-target-app-child');
    expect(child.textContent).toContain('TextEdit Preview');
    fireEvent.click(child);
    await waitFor(() => expect(screen.getByTestId('remote-window-active-app-switch-button').textContent).toContain('2/2'));
    expect(Filesystem.writeFile).not.toHaveBeenCalled();
  });

  it('does not route quickbar input through unsupported iTerm pane remote-window targets', async () => {
    const session = makeSession('s1');
    const mediaStream = { id: 'media-stream-1' } as MediaStream;
    const onRequestRemoteWindowTargets = vi.fn(async () => ({
      requestId: 'rw-1',
      targets: [makeItermTarget()],
      errors: [],
    }));
    const onRequestRemoteWindowStreamStart = vi.fn(async (
      _sessionId: string,
      _target: RemoteWindowStreamTargetManifest,
      streamId: string,
    ) => ({
      streamId,
      mediaStream,
      bindings: [{ streamId, mediaPlanVersion: 2, lane: 'focus' as const, mediaEpoch: 0, mediaStream, trackId: 'mock-track' }],
      commitDecodedFrame: vi.fn(() => true),
      replaceLaneBinding: vi.fn(async () => false),
      started: {
        requestId: 'rw-start-iterm',
        streamId,
        targetId: 'pane-1',
        mediaPlan: 'single-focus' as const,
        mediaPlanVersion: 1 as const,
        answer: { type: 'answer' as const, sdp: 'v=0' },
        capture: {
          source: 'ScreenCaptureKit' as const,
          frameWidth: 800,
          frameHeight: 560,
          frameRate: 30,
          targetKind: 'iterm2-pane' as const,
        },
        transport: {
          kind: 'webrtc-video' as const,
        },
      },
    }));
    const onSendRemoteWindowInput = vi.fn();
    const onQuickActionInput = vi.fn();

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
        renderDebugConsole={renderDebugConsole}
        renderRemoteWindow={renderRemoteWindow}
        renderQuickBar={renderQuickBar}
        onRequestRemoteWindowTargets={onRequestRemoteWindowTargets}
        onRequestRemoteWindowStreamStart={onRequestRemoteWindowStreamStart}
        onSendRemoteWindowInput={onSendRemoteWindowInput}
        onQuickActionInput={onQuickActionInput}
        quickActions={[]}
        shortcutActions={[]}
        sessionDraft=""
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: '打开远程窗口' }));
    await screen.findByTestId('remote-window-iterm-pane-group');
    fireEvent.click(screen.getByTestId('remote-window-iterm-pane-group'));
    fireEvent.click(screen.getByTestId('remote-window-target-pane-1'));

    await waitFor(() => {
      expect(screen.getByTestId('remote-window-video')).toBeTruthy();
      expect(streamQuickBar().getAttribute('data-remote-window-input-active')).toBe('false');
    });

    fireEvent.click(screen.getAllByText('quickbar-arrow-up').at(-1)!);
    expect(onSendRemoteWindowInput).not.toHaveBeenCalled();
    expect(onQuickActionInput).toHaveBeenCalledWith('\x1b[A', 's1');
  });
});

describe('TerminalPage remote window input outcome projection', () => {
  beforeEach(() => {
    Object.defineProperties(HTMLVideoElement.prototype, {
      requestVideoFrameCallback: {
        configurable: true,
        value: vi.fn(() => 1),
      },
      cancelVideoFrameCallback: {
        configurable: true,
        value: vi.fn(),
      },
    });
  });

  afterEach(() => {
    cleanup();
    Reflect.deleteProperty(HTMLVideoElement.prototype, 'requestVideoFrameCallback');
    Reflect.deleteProperty(HTMLVideoElement.prototype, 'cancelVideoFrameCallback');
  });

  it('projects failed and cancelled input delivery outcomes for the current stream', async () => {
    const session = makeSession('s1');
    const mediaStream = { id: 'media-stream-outcome' } as MediaStream;
    const onRequestRemoteWindowTargets = vi.fn(async () => ({
      requestId: 'rw-outcome-1',
      targets: [makeTarget()],
      errors: [],
    }));
    const onRequestRemoteWindowStreamStart = vi.fn(async (
      _sessionId: string,
      _target: RemoteWindowStreamTargetManifest,
      streamId: string,
    ) => ({
      streamId,
      mediaStream,
      bindings: [{ streamId, mediaPlanVersion: 2, lane: 'focus' as const, mediaEpoch: 0, mediaStream, trackId: 'mock-track' }],
      commitDecodedFrame: vi.fn(() => true),
      replaceLaneBinding: vi.fn(async () => false),
      started: {
        requestId: 'rw-start-outcome',
        streamId,
        targetId: 'app-1',
        mediaPlan: 'single-focus' as const,
        mediaPlanVersion: 1 as const,
        answer: { type: 'answer' as const, sdp: 'v=0' },
        capture: {
          source: 'ScreenCaptureKit' as const,
          frameWidth: 800,
          frameHeight: 560,
          frameRate: 12,
          targetKind: 'app-window' as const,
        },
        transport: {
          kind: 'webrtc-video' as const,
        },
      },
    }));
    const onSendRemoteWindowInput = vi.fn();
    const onRemoteWindowMessage = vi.fn(() => () => undefined);
    let remoteWindowInputOutcomeHandler: ((outcome: any) => void) | null = null;
    const onRemoteWindowInputOutcome = vi.fn((handler: (outcome: any) => void) => {
      remoteWindowInputOutcomeHandler = handler;
      return () => {
        if (remoteWindowInputOutcomeHandler === handler) {
          remoteWindowInputOutcomeHandler = null;
        }
      };
    });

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
        renderDebugConsole={renderDebugConsole}
        renderRemoteWindow={renderRemoteWindow}
        renderQuickBar={renderQuickBar}
        onRequestRemoteWindowTargets={onRequestRemoteWindowTargets}
        onRequestRemoteWindowStreamStart={onRequestRemoteWindowStreamStart}
        onSendRemoteWindowInput={onSendRemoteWindowInput}
        onRemoteWindowMessage={onRemoteWindowMessage}
        onRemoteWindowInputOutcome={onRemoteWindowInputOutcome}
        quickActions={[]}
        shortcutActions={[]}
        sessionDraft=""
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: '打开远程窗口' }));
    await waitFor(() => {
      expect(screen.getByTestId('remote-window-target-app-1')).toBeTruthy();
    });
    fireEvent.click(screen.getByTestId('remote-window-target-app-1'));
    await waitFor(() => {
      expect(screen.getByTestId('remote-window-video')).toBeTruthy();
    });

    fireEvent.click(screen.getAllByText('quickbar-arrow-up').at(-1)!);
    await waitFor(() => {
      expect(onSendRemoteWindowInput).toHaveBeenCalledWith('s1', expect.objectContaining({
        streamId: expect.stringMatching(/^rw-stream-/),
        targetId: 'app-1',
      }));
    });

    const payload = remoteWindowPayloads(onSendRemoteWindowInput)[0];
    act(() => {
      remoteWindowInputOutcomeHandler?.({
        sequence: 'rw-outcome-failed',
        streamId: payload.streamId,
        targetId: payload.targetId,
        status: 'failed',
        source: 'client-timeout',
        execution: 'unconfirmed',
        error: { code: 'remote_window_input_ack_timeout', message: 'timed out' },
      });
    });

    await waitFor(() => {
      const notice = screen.getByTestId('remote-window-input-notice');
      expect(notice.getAttribute('data-tone')).toBe('error');
      expect(notice.textContent).toContain('输入未送达');
      expect(notice.textContent).toContain('尚未确认');
    });

    act(() => {
      remoteWindowInputOutcomeHandler?.({
        sequence: 'rw-permission',
        streamId: payload.streamId,
        targetId: payload.targetId,
        status: 'failed',
        source: 'daemon-ack',
        execution: 'not-dispatched',
        error: { code: 'remote_window_input_permission_denied', message: '请在 Mac 本机确认授权。' },
      });
    });
    await waitFor(() => {
      const notice = screen.getByTestId('remote-window-input-notice');
      expect(notice.textContent).toContain('远端未授权输入');
      expect(notice.textContent).toContain('请在 Mac 本机确认授权。');
      expect(notice.textContent).not.toContain('尚未确认');
    });

    act(() => {
      remoteWindowInputOutcomeHandler?.({
        sequence: 'rw-outcome-cancel',
        streamId: payload.streamId,
        targetId: payload.targetId,
        status: 'cancelled',
        source: 'client-teardown',
        execution: 'not-dispatched',
      });
    });

    await waitFor(() => {
      const notice = screen.getByTestId('remote-window-input-notice');
      expect(notice.getAttribute('data-tone')).toBe('warning');
      expect(notice.textContent).toContain('输入已取消');
    });
  });
});
