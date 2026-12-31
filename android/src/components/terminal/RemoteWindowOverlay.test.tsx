// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RemoteWindowOverlay } from './RemoteWindowOverlay';
import { WorkspaceControlsProvider, WorkspaceControls, WORKSPACE_FOCUS_RULES, decideWorkspaceFocus, decideWorkspaceFocusErrorAction } from './WorkspaceControls';
import { resolveWorkspaceStreamTarget } from '../../pages/workspace-stream-target';
import type { RemoteWindowQualityUpdater } from './useRemoteWindowQuality';
import { styles } from './remote-window-overlay-styles';
import { resolveRemoteWindowGeometrySnapshot } from './remote-window-overlay-projection';
import { RemoteWindowQuickBarBody } from './RemoteWindowQuickBarBody';
import { createRemoteWindowMessageRuntime } from '../../lib/remote-window-message-runtime';
import { writeRemoteWindowHostApp, writeRemoteWindowNetworkHudOpen } from './remote-window-overlay-storage';
import {
  createDefaultVirtualControlsState,
  dispatchAndroidPipState,
  remoteVirtualControlsSignalChannel,
  toggleVirtualControlCollapsed,
  writeRemoteWindowPinchToFullscreenMode,
} from '@zterm/shared';
import { writeRemoteWindowResolutionScale } from '../../lib/remote-window-video-quality';
import { sendRemoteWindowInputRuntime, updateRemoteWindowFocusRuntime } from '../../contexts/session-context-remote-window-runtime';
import type {
  RemoteWindowInputEventPayload,
  RemoteWindowStreamQualityRequestPayload,
  RemoteWindowStreamTargetManifest,
  RemoteWindowStreamTargetsResponsePayload,
} from '../../lib/types';

const backListeners: Array<() => void> = [];

vi.mock('@capacitor/app', () => ({
  App: {
    addListener: vi.fn(async (_event: string, handler: () => void) => {
      backListeners.push(handler);
      return {
        remove: vi.fn(() => {
          const index = backListeners.indexOf(handler);
          if (index >= 0) {
            backListeners.splice(index, 1);
          }
        }),
      };
    }),
  },
}));

const originalWindowInnerWidth = Object.getOwnPropertyDescriptor(window, 'innerWidth');
const originalWindowInnerHeight = Object.getOwnPropertyDescriptor(window, 'innerHeight');
const originalWindowVisualViewport = Object.getOwnPropertyDescriptor(window, 'visualViewport');

function restoreWindowViewport() {
  if (originalWindowInnerWidth) {
    Object.defineProperty(window, 'innerWidth', originalWindowInnerWidth);
  }
  if (originalWindowInnerHeight) {
    Object.defineProperty(window, 'innerHeight', originalWindowInnerHeight);
  }
  if (originalWindowVisualViewport) {
    Object.defineProperty(window, 'visualViewport', originalWindowVisualViewport);
  } else {
    Reflect.deleteProperty(window, 'visualViewport');
  }
}

function makeTarget(id: string, title: string, kind: 'app-window' | 'iterm2-pane'): RemoteWindowStreamTargetManifest {
  return {
    streamTargetId: id,
    videoTarget: {
      kind,
      appBundleId: kind === 'iterm2-pane' ? 'com.googlecode.iterm2' : 'com.apple.TextEdit',
      pid: 123,
      windowId: 'window-1',
      title,
      windowBoundsTopLeftPx: { x: 10, y: 20, width: 800, height: 600 },
      cropRectTopLeftPx: { x: 10, y: 40, width: 800, height: 560 },
    },
    inputTarget: kind === 'iterm2-pane'
      ? { kind: 'tmux-pane', itermSessionId: 'iterm-1', tty: '/dev/ttys001', tmuxSession: 'zterm', tmuxWindowId: '@1', tmuxPaneId: '%2' }
      : { kind: 'app-window' },
    streamMode: 'interactive',
    focusPolicy: 'bring-to-focus',
    inputRoute: kind === 'iterm2-pane' ? 'tmux-input' : 'os-event',
    capture: {
      source: 'ScreenCaptureKit',
      coordinateSpace: 'macos-top-left-px',
      scale: 1,
      createdAt: '2026-07-19T00:00:00.000Z',
    },
  };
}

function pinchMove(surface: HTMLElement, direction: 'in' | 'out') {
  const [firstPointerId, secondPointerId] = [7101, 7102];
  const startX = direction === 'out' ? 100 : 110;
  const startX2 = direction === 'out' ? 200 : 190;
  const endX = direction === 'out' ? 70 : 145;
  const endX2 = direction === 'out' ? 260 : 155;
  fireEvent.pointerDown(surface, { pointerId: firstPointerId, pointerType: 'touch', clientX: startX, clientY: 100, button: 0, buttons: 1 });
  fireEvent.pointerDown(surface, { pointerId: secondPointerId, pointerType: 'touch', clientX: startX2, clientY: 100, button: 0, buttons: 1 });
  fireEvent.pointerMove(surface, { pointerId: firstPointerId, pointerType: 'touch', clientX: endX, clientY: 100, button: 0, buttons: 1 });
  fireEvent.pointerMove(surface, { pointerId: secondPointerId, pointerType: 'touch', clientX: endX2, clientY: 100, button: 0, buttons: 1 });
  return { firstPointerId, secondPointerId, firstEndX: endX, secondEndX: endX2, y: 100 };
}

async function releasePair(surface: HTMLElement, first: number, second: number, x1: number, x2: number, y: number) {
  fireEvent.pointerUp(surface, { pointerId: first, pointerType: 'touch', clientX: x1, clientY: y, button: 0, buttons: 0 });
  fireEvent.pointerUp(surface, { pointerId: second, pointerType: 'touch', clientX: x2, clientY: y, button: 0, buttons: 0 });
  await act(async () => {});
}

function makeStartedPayload(
  streamId: string,
  targetId: string,
  frameWidth: number,
  frameHeight: number,
) {
  return {
    requestId: `rw-started-${streamId}`,
    streamId,
    targetId,
    mediaPlan: 'single-focus' as const,
    mediaPlanVersion: 1 as const,
    answer: { type: 'answer' as const, sdp: 'daemon-answer-sdp' },
    capture: {
      source: 'ScreenCaptureKit' as const,
      frameWidth,
      frameHeight,
      frameRate: 12,
      targetKind: 'app-window' as const,
    },
    transport: { kind: 'webrtc-video' as const },
  };
}

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((promiseResolve, promiseReject) => {
    resolve = promiseResolve;
    reject = promiseReject;
  });
  return { promise, resolve, reject };
}

async function expandItermPaneGroup() {
  fireEvent.click(await screen.findByTestId('remote-window-iterm-pane-group'));
}

async function revealVideoThroughBoundPlayback(video: HTMLElement) {
  const playSpy = vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(() => Promise.resolve());
  try {
    fireEvent.loadedData(video);
    await waitFor(() => {
      expect(screen.getByTestId('remote-window-video-wallpaper').style.opacity).toBe('0');
    });
  } finally {
    playSpy.mockRestore();
  }
}

function remoteInputPayloads(sendInput: ReturnType<typeof vi.fn>) {
  return sendInput.mock.calls.map((call) => call[1]);
}

function actionRemoteInputPayloads(sendInput: ReturnType<typeof vi.fn>) {
  return remoteInputPayloads(sendInput).filter(Boolean);
}

function expectNoRemoteInputFocus(sendInput: ReturnType<typeof vi.fn>) {
  expect(remoteInputPayloads(sendInput).some((payload) => payload?.event?.kind === 'focus')).toBe(false);
}

function expectEveryRemoteInputIsActionOnly(sendInput: ReturnType<typeof vi.fn>) {
  expectNoRemoteInputFocus(sendInput);
  expect(remoteInputPayloads(sendInput).every((payload) => Boolean(payload?.streamId && payload?.targetId && payload?.event))).toBe(true);
}

function openCornerForTest(name: '布局' | '工具' | '目标' | '输入') {
  const testId = { 布局: 'remote-window-corner-layout', 工具: 'remote-window-quickbar-toggle-pill', 目标: 'remote-window-active-app-switch-button', 输入: 'remote-window-input-fav-toggle-pill' }[name];
  const trigger = screen.queryByTestId(testId);
  if (trigger && trigger.getAttribute('aria-expanded') !== 'true') fireEvent.click(trigger);
}

function clickLayoutAction(name: string) {
  openCornerForTest('布局');
  fireEvent.click(screen.getByRole('button', { name }));
}

function clickToolsAction(name: string) {
  openCornerForTest('工具');
  fireEvent.click(screen.getByRole('button', { name }));
}

function getLayoutActionByRole(name: string) {
  openCornerForTest('布局');
  return screen.getByRole('button', { name });
}

function getToolsActionByTestId(testId: string) {
  openCornerForTest('工具');
  return screen.getByTestId(testId);
}

async function flushRemoteWindowSurfaceLayout() {
  await act(async () => {
    window.dispatchEvent(new Event('resize'));
  });
}

async function waitForActionRemoteInputCount(sendInput: ReturnType<typeof vi.fn>, count: number) {
  await waitFor(() => {
    expect(actionRemoteInputPayloads(sendInput)).toHaveLength(count);
  });
}

function createAppliedQualityMock() {
  return vi.fn(async (_sessionId: string, payload: Omit<RemoteWindowStreamQualityRequestPayload, 'requestId'>) => ({
    requestId: `quality-${payload.revision}`,
    streamId: payload.streamId,
    streamGroupId: payload.streamGroupId,
    mediaPlan: 'single-focus' as const,
    mediaPlanVersion: 1 as const,
    revision: payload.revision,
    targetId: payload.targetId,
    status: 'applied' as const,
    requestedVideoProfile: payload.videoProfile,
    appliedVideoProfile: payload.videoProfile,
  }));
}

function createCapabilityStatusChannel() {
  let handler: ((msg: any) => void) | null = null;
  return {
    onRemoteWindowMessage: vi.fn((next: (msg: any) => void) => {
      handler = next;
      return () => {
        if (handler === next) {
          handler = null;
        }
      };
    }),
    publishCapabilityStatus(streamId: string) {
      handler?.({
        type: 'remote-window-stream-status',
        payload: {
          requestId: 'capability-status-1',
          streamId,
          purpose: 'focus',
          phase: 'starting',
          stage: 'capability-verified',
          capability: {
            mediaPlan: 'single-focus' as const,
            mediaPlanVersion: 1 as const,
            lanes: [{ role: 'focus', requiredForStart: true }],
            maxVideoLanes: 1,
            screenCaptureKit: true,
            typedPerLaneStatus: true,
            chromaFormats: ['420'] as const,
            preflight: {
              wrtc: 'available',
              abi: 'supported',
              swiftHelper: 'configured',
              screenRecordingPermission: 'pending-capture',
              capture: 'pending',
              senderNegotiation: 'pending',
            },
          },
        },
      });
    },
    publishCaptureStarted(streamId: string) {
      handler?.({
        type: 'remote-window-stream-status',
        payload: {
          requestId: `capture-started-${streamId}`,
          streamId,
          purpose: 'focus',
          phase: 'starting',
          stage: 'capture-started',
        },
      });
    },
  };
}

describe('RemoteWindowOverlay', () => {
  it.each([0, 123])('follows accepted input hit and miss messages for the active stream with pid %i', async pid => {
    const target = makeTarget(pid ? 'app-window:123:11' : 'display:1', 'Editor', 'app-window');
    target.videoTarget.pid = pid;
    target.videoTarget.windowId = pid ? '11' : 'display:1';
    if (!pid) target.videoTarget.appBundleId = 'com.zterm.desktop';
    const runtime = createRemoteWindowMessageRuntime();
    const show = vi.fn(() => document.activeElement);
    const hide = vi.fn();
    vi.stubGlobal('ZTermHarmonyKeyboard', { show, hide });
    const startStream = vi.fn(async (_session: string, _target: unknown, streamId: string) => ({
      streamId, mediaStream: { id: 'synthetic-ime' } as MediaStream,
    }));
    try {
      render(<RemoteWindowOverlay activeSessionId="ime"
        requestTargets={async () => ({ requestId: 'catalog', targets: [target] })}
        startStream={startStream} sendInput={vi.fn().mockReturnValue(true)}
        onRemoteWindowMessage={handler => runtime.subscribe(handler)} />);
      fireEvent.click(screen.getByRole('button', { name: '打开远程窗口' }));
      if (pid) fireEvent.click(await screen.findByTestId('remote-window-app-group-com-apple-TextEdit-123'));
      await screen.findByTestId('remote-window-video');
      const id = startStream.mock.calls[0][2];
      const focus = (focused: boolean, streamId = id, targetId = target.streamTargetId) => act(() => {
        runtime.dispatch({ type: 'remote-window-input-ack',
          control: { version: 1, sequence: 'ime-focus-' + Number(focused), accepted: true,
            retryable: false, duplicate: false, receivedAtMs: 1 },
          payload: { streamId, targetId, textInputFocused: focused } });
      });
      focus(true, 'stale'); focus(true, id, 'other');
      expect(show).not.toHaveBeenCalled();
      focus(true);
      expect(show.mock.results[0]?.value).toBe(screen.getByTestId('remote-window-standalone-input'));
      focus(false);
      expect(hide).toHaveBeenCalledTimes(1);
      expect(screen.queryByTestId('remote-window-standalone-input')).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });
  it('keeps handoff errors above both collapsed bottom controls', () => {
    expect(styles.streamFeedbackToast.bottom).toBeGreaterThanOrEqual(10 + 48 + 8);
  });
  it('restores a host App through the public overlay and rejects its disappearance during admission', async () => {
    writeRemoteWindowHostApp({ hostId: 'resume-host', appBundleId: 'com.apple.TextEdit', active: true });
    const remembered = makeTarget('resume-editor', 'TextEdit', 'app-window');
    const antigravity = makeTarget('resume-ag', 'Antigravity', 'app-window');
    antigravity.videoTarget.appBundleId = 'com.google.antigravity';
    const requestTargets = vi.fn()
      .mockResolvedValueOnce({ requestId: 'catalog', targets: [antigravity, remembered] })
      .mockResolvedValue({ requestId: 'admission', targets: [antigravity] });
    const startStream = vi.fn();
    render(<RemoteWindowOverlay activeSessionId="new-resume-session" hostId="resume-host"
      requestTargets={requestTargets} startStream={startStream} />);
    await waitFor(() => expect(screen.getByTestId('remote-window-picker-error').textContent).toContain('未找到唯一匹配窗口'));
    expect(startStream).not.toHaveBeenCalled();
    expect(requestTargets).toHaveBeenCalledTimes(2);
    expect(screen.getByRole('button', { name: '重试' })).toBeTruthy();
  });

  it('leaves the picker open when the host App is gone even if Antigravity is available', async () => {
    writeRemoteWindowHostApp({ hostId: 'resume-host', appBundleId: 'com.missing.App', active: true });
    const editor = makeTarget('resume-editor', 'TextEdit', 'app-window');
    const antigravity = makeTarget('resume-ag', 'Antigravity', 'app-window');
    antigravity.videoTarget.appBundleId = 'com.google.antigravity';
    const desktop = makeTarget('display-main', 'Desktop', 'app-window');
    desktop.videoTarget.windowId = 'display:1';
    desktop.videoTarget.appBundleId = 'com.zterm.desktop';
    localStorage.setItem('zterm:remote-window-last-target:v1', JSON.stringify({ appBundleId: 'com.google.antigravity' }));
    const requestTargets = vi.fn().mockResolvedValue({ requestId: 'catalog', targets: [editor, antigravity, desktop] });
    const startStream = vi.fn(async (_sessionId: string, target: RemoteWindowStreamTargetManifest, streamId: string) => ({
      streamId, started: makeStartedPayload(streamId, target.streamTargetId, 800, 600),
    }));
    render(<RemoteWindowOverlay activeSessionId="new-resume-session" hostId="resume-host"
      requestTargets={requestTargets} startStream={startStream} />);
    expect(await screen.findByTestId('remote-window-target-resume-ag')).toBeTruthy();
    expect(requestTargets).toHaveBeenCalledTimes(1);
    expect(startStream).not.toHaveBeenCalled();
  });

  it.each([
    ['composer', 'remote'], ['pc', 'remote'], ['composer', 'local'], ['pc', 'local'],
    ['composer', 'accepted'], ['pc', 'accepted'],
  ] as const)('settles desktop input through the %s keyboard with a %s result and preserves the stream', async (keyboard, failure) => {
    const target = makeTarget('display:1', 'Synthetic desktop', 'app-window');
    target.videoTarget.windowId = 'display:1';
    target.videoTarget.appBundleId = 'com.zterm.desktop';
    target.videoTarget.pid = 0;
    const sessionId = 'control-only';
    const wire: any[] = [];
    const socket = { readyState: 1 } as any;
    const runtime = createRemoteWindowMessageRuntime();
    const onInputContextChange = vi.fn();
    const startStream = vi.fn(async (_session: string, _target: unknown, streamId: string) => ({
      streamId, mediaStream: { id: 'synthetic-desktop' } as MediaStream,
    }));
    const sendInput = (sid: string, payload: Omit<RemoteWindowInputEventPayload, 'requestId'>) => {
      if (failure === 'local') throw new Error('synthetic control connection unavailable');
      return sendRemoteWindowInputRuntime({
      sessionId: sid, payload,
      sessions: [{ id: sessionId, sessionName: '__zterm_stream_control__', state: 'connected' } as any],
      daemonConnection: { readOpenTargetSocket: () => socket } as any,
      remoteWindowMessageRuntime: runtime,
      sendSocketPayload: (_sid, _ws, data) => { wire.push(JSON.parse(data as string)); },
      });
    };
    try {
      render(<RemoteWindowOverlay activeSessionId={sessionId}
        requestTargets={async () => ({ requestId: 'synthetic-catalog', targets: [target] })}
        startStream={startStream} sendInput={sendInput} onInputContextChange={onInputContextChange}
        onRemoteWindowMessage={(handler) => runtime.subscribe(handler)}
        renderStreamQuickBar={(props) => <RemoteWindowQuickBarBody {...props} shortcutsOnly />} />);
      fireEvent.click(screen.getByRole('button', { name: '打开远程窗口' }));
      await screen.findByTestId('remote-window-video');
      expect(screen.getByTestId('remote-window-input-mode').textContent).not.toContain('只读');
      expect(onInputContextChange).toHaveBeenCalledWith(expect.objectContaining({ sessionId, targetId: target.streamTargetId, inputRoute: 'os-event' }));
      if (keyboard === 'composer') {
        fireEvent.click(screen.getByTestId('remote-window-input-fav-toggle-pill'));
        fireEvent.change(screen.getByTestId('remote-window-standalone-input'), { target: { value: 'zterm synthetic 482' } });
        fireEvent.click(screen.getByTestId('remote-window-standalone-send'));
      } else {
        fireEvent.click(screen.getByTestId('remote-window-input-fav-toggle-pill'));
        fireEvent.click(screen.getByRole('button', { name: '电脑键盘' }));
        fireEvent.click(screen.getByRole('button', { name: /^Q$/ }));
      }
      if (failure === 'local') {
        expect(wire).toHaveLength(0);
        expect(screen.getByRole('alert').textContent).toContain('synthetic control connection unavailable');
        expect(screen.getByTestId('remote-window-video')).toBeTruthy();
        if (keyboard === 'composer') expect(window.localStorage.getItem('zterm:remote-window-active-draft:v1')).toBe('zterm synthetic 482');
        return;
      }
      // Key events pipeline down+up immediately; standalone text sends a single down event.
      expect(wire).toHaveLength(keyboard === 'composer' ? 1 : 2);
      const messages = wire.map((frame) => {
        expect(frame.type).toBe('mux-target-message');
        expect(frame.payload.message.type).toBe('remote-window-input');
        expect(frame.payload.message.payload).toMatchObject({ streamId: startStream.mock.calls[0][2], targetId: 'display:1' });
        return frame.payload.message;
      });
      expect(messages[0].payload.event).toMatchObject(keyboard === 'composer'
        ? { kind: 'key', text: 'zterm synthetic 482' }
        : { kind: 'key', key: 'q', phase: 'down' });
      if (keyboard !== 'composer') {
        expect(messages[1].payload.event).toMatchObject({ kind: 'key', key: 'q', phase: 'up' });
      }
      if (failure === 'accepted') {
        act(() => runtime.dispatch({
          type: 'remote-window-input-ack',
          control: { version: 1, sequence: messages[0].control.sequence, accepted: true, retryable: false, duplicate: false, receivedAtMs: 1 },
          payload: { streamId: messages[0].payload.streamId, targetId: 'display:1' },
        }));
        if (keyboard !== 'composer') {
          act(() => runtime.dispatch({
            type: 'remote-window-input-ack',
            control: { version: 1, sequence: messages[1].control.sequence, accepted: true, retryable: false, duplicate: false, receivedAtMs: 2 },
            payload: { streamId: messages[1].payload.streamId, targetId: 'display:1' },
          }));
        }
        expect(screen.queryByRole('alert')).toBeNull();
        if (keyboard === 'composer') expect(window.localStorage.getItem('zterm:remote-window-active-draft:v1')).toBeNull();
        return;
      }
      const rejection = {
        type: 'remote-window-input-ack',
        control: { version: 1, sequence: messages[0].control.sequence, accepted: false, retryable: false, duplicate: false, receivedAtMs: 1, error: { code: 'remote_window_input_not_enqueued', message: 'synthetic input permission denied' } },
        payload: { streamId: messages[0].payload.streamId, targetId: 'display:1' },
      } as const;
      act(() => runtime.dispatch({ ...rejection, payload: { ...rejection.payload, streamId: 'old-stream' } }));
      expect(screen.queryByRole('alert')).toBeNull();
      act(() => runtime.dispatch({ ...rejection, payload: { ...rejection.payload, targetId: 'other-display' } }));
      expect(screen.queryByRole('alert')).toBeNull();
      act(() => runtime.dispatch(rejection));
      expect(screen.getByRole('alert').textContent).toContain('synthetic input permission denied');
      act(() => runtime.dispatch({
        type: 'remote-window-input-ack',
        control: { version: 1, sequence: 'next-input', accepted: true, retryable: false, duplicate: false, receivedAtMs: 2 },
        payload: rejection.payload,
      }));
      expect(screen.queryByRole('alert')).toBeNull();
      expect(screen.getByTestId('remote-window-video')).toBeTruthy();
      if (keyboard === 'composer') expect(window.localStorage.getItem('zterm:remote-window-active-draft:v1')).toBe('zterm synthetic 482');
    } finally {
      cleanup();
      runtime.dispose();
    }
  });
  beforeEach(() => {
    // Most existing cases exercise portrait controls; orientation cases set
    // their own window dimensions independently of the measured video surface.
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1024 });
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 1280 });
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
    restoreWindowViewport();
    backListeners.splice(0, backListeners.length);
    window.localStorage.clear();
    Reflect.deleteProperty(navigator, 'connection');
    Reflect.deleteProperty(HTMLVideoElement.prototype, 'requestVideoFrameCallback');
    Reflect.deleteProperty(HTMLVideoElement.prototype, 'cancelVideoFrameCallback');
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('opens the picker with app windows visible and iTerm2 panes collapsed until expanded', async () => {
    const requestTargets = vi.fn(async () => ({
      requestId: 'rw-1',
      targets: [
        makeTarget('app-1', 'TextEdit', 'app-window'),
        makeTarget('pane-1', 'zterm pane', 'iterm2-pane'),
      ],
      errors: [{ requestId: 'rw-1', code: 'iterm2_partial', message: 'partial source warning' }],
    }));

    render(<RemoteWindowOverlay activeSessionId="session-1" requestTargets={requestTargets} />);

    fireEvent.click(screen.getByRole('button', { name: '打开远程窗口' }));

    expect(requestTargets).toHaveBeenCalledWith('session-1');
    await waitFor(() => {
      expect(screen.getByTestId('remote-window-target-app-1')).toBeTruthy();
      expect(screen.getByTestId('remote-window-iterm-pane-group')).toBeTruthy();
      expect(screen.queryByTestId('remote-window-target-pane-1')).toBeNull();
      expect(screen.queryByTestId('remote-window-partial-errors')).toBeNull();
    });

    fireEvent.click(screen.getByTestId('remote-window-iterm-pane-group'));
    expect(screen.getByTestId('remote-window-target-pane-1')).toBeTruthy();
  });

  it('refreshes a cached app target before starting and uses the unique fresh window identity', async () => {
    const staleTarget = {
      ...makeTarget('app-window:20594:3834', 'AgentBrowser', 'app-window'),
      videoTarget: {
        ...makeTarget('app-window:20594:3834', 'AgentBrowser', 'app-window').videoTarget,
        appBundleId: 'com.agentbrowser.app',
        pid: 20594,
        windowId: '3834',
      },
    };
    const freshTarget = {
      ...staleTarget,
      streamTargetId: 'app-window:20594:4001',
      videoTarget: {
        ...staleTarget.videoTarget,
        windowId: '4001',
      },
    };
    const requestTargets = vi.fn()
      .mockResolvedValue({ requestId: 'rw-fresh', targets: [freshTarget] })
      .mockResolvedValueOnce({ requestId: 'rw-stale', targets: [staleTarget] });
    const startStream = vi.fn(async (_sessionId: string, target: RemoteWindowStreamTargetManifest, streamId: string) => ({
      streamId,
      started: makeStartedPayload(streamId, target.streamTargetId, 1180, 792),
    }));

    render(
      <RemoteWindowOverlay
        activeSessionId="session-1"
        requestTargets={requestTargets}
        startStream={startStream}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: '打开远程窗口' }));
    fireEvent.click(await screen.findByTestId('remote-window-target-app-window:20594:3834'));

    await waitFor(() => {
      expect(requestTargets).toHaveBeenLastCalledWith('session-1');
      expect(startStream).toHaveBeenCalledTimes(1);
    });
    expect(startStream.mock.calls[0]?.[1]).toMatchObject({
      streamTargetId: 'app-window:20594:4001',
      videoTarget: { windowId: '4001' },
    });

    fireEvent.click(getLayoutActionByRole('退出串流'));
    fireEvent.click(screen.getByRole('button', { name: '打开远程窗口' }));
    expect(screen.getByTestId('remote-window-target-app-window:20594:4001')).toBeTruthy();
    // open, selection admission, active-stream snapshot, reopen.
    expect(requestTargets).toHaveBeenCalledTimes(4);
  });

  it('starts a direct history selection once while CONNECTING and preserves a new window intent', async () => {
    const first = makeTarget('app-first', 'ChatGPT', 'app-window');
    const second = { ...first, streamTargetId: 'app-second', videoTarget: {
      ...first.videoTarget, title: 'Gemini', windowId: 'window-2', appBundleId: 'com.example.gemini',
    } };
    const requestTargets = vi.fn(async () => ({ requestId: 'catalog', targets: [first, second] }));
    const startStream = vi.fn((_sessionId: string, _target: RemoteWindowStreamTargetManifest) => new Promise<never>(() => {}));
    const consumed = vi.fn();
    const overlay = (nonce: number, target = first) => (
      <RemoteWindowOverlay activeSessionId="session-1" requestTargets={requestTargets} startStream={startStream}
        pendingStreamLaunchIntent={{ nonce, target, sessionId: 'session-1' }}
        onStreamLaunchIntentConsumed={consumed} />
    );
    const view = render(overlay(1));
    await waitFor(() => expect(startStream).toHaveBeenCalled());
    await act(async () => { view.rerender(overlay(1)); });
    await act(async () => { view.rerender(overlay(2)); });
    expect(startStream.mock.calls.map(call => call[1].streamTargetId)).toEqual(['app-first']);
    await act(async () => { view.rerender(overlay(3, second)); });
    expect(startStream.mock.calls.map(call => call[1].streamTargetId)).toEqual(['app-first', 'app-second']);
    expect(consumed.mock.calls).toEqual([[1], [2], [3]]);
  });

  it('keeps the picker open when a refreshed app identity has multiple window candidates', async () => {
    const staleTarget = {
      ...makeTarget('app-window:20594:3834', 'AgentBrowser', 'app-window'),
      videoTarget: {
        ...makeTarget('app-window:20594:3834', 'AgentBrowser', 'app-window').videoTarget,
        appBundleId: 'com.agentbrowser.app',
        pid: 20594,
        windowId: '3834',
      },
    };
    const freshTargets = ['4001', '4002'].map((windowId) => ({
      ...staleTarget,
      streamTargetId: `app-window:20594:${windowId}`,
      videoTarget: { ...staleTarget.videoTarget, windowId },
    }));
    const requestTargets = vi.fn()
      .mockResolvedValueOnce({ requestId: 'rw-stale', targets: [staleTarget] })
      .mockResolvedValueOnce({ requestId: 'rw-ambiguous', targets: freshTargets });
    const startStream = vi.fn();

    render(
      <RemoteWindowOverlay
        activeSessionId="session-1"
        requestTargets={requestTargets}
        startStream={startStream}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: '打开远程窗口' }));
    fireEvent.click(await screen.findByTestId('remote-window-target-app-window:20594:3834'));

    await waitFor(() => {
      expect(screen.getByTestId('remote-window-picker-error').textContent).toContain('未找到唯一匹配窗口');
    });
    expect(screen.getByTestId('remote-window-connecting-overlay')).toBeTruthy();
    expect(startStream).not.toHaveBeenCalled();
  });

  it('exposes stream lifecycle variables from the Tools corner panel', async () => {
    const requestTargets = vi.fn(async () => ({
      requestId: 'rw-status-1',
      targets: [makeTarget('app-status', 'TextEdit', 'app-window')],
    }));

    render(<RemoteWindowOverlay activeSessionId="session-status" requestTargets={requestTargets} />);

    fireEvent.click(screen.getByRole('button', { name: '打开远程窗口' }));
    await waitFor(() => {
      expect(screen.getByTestId('remote-window-target-app-status')).toBeTruthy();
    });
    fireEvent.click(screen.getByTestId('remote-window-target-app-status'));

    expect(screen.getByRole('button', { name: '布局' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '目标' })).toBeTruthy();
    expect(screen.queryByTestId('remote-window-control-strip')).toBeNull();
    fireEvent.click(getToolsActionByTestId('remote-window-more-toggle'));
    const panel = screen.getByTestId('remote-window-stream-status-panel');
    fireEvent.click(screen.getByText('开发诊断'));
    expect(panel.textContent).toContain('session: session-status');
    expect(panel.textContent).toContain('phase: targetLocked');
    expect(panel.textContent).toContain('target: app-status');

    fireEvent.click(getToolsActionByTestId('remote-window-more-toggle'));
    expect(screen.queryByTestId('remote-window-stream-status-panel')).toBeNull();
  });

  it('renders the More sheet outside the clipping floating overlay so every control stays reachable', async () => {
    const requestTargets = vi.fn(async () => ({
      requestId: 'rw-more-portal-1',
      targets: [makeTarget('app-more-portal', 'TextEdit', 'app-window')],
    }));

    render(<RemoteWindowOverlay activeSessionId="session-more-portal" requestTargets={requestTargets} />);

    fireEvent.click(screen.getByRole('button', { name: '打开远程窗口' }));
    await waitFor(() => {
      expect(screen.getByTestId('remote-window-target-app-more-portal')).toBeTruthy();
    });
    fireEvent.click(screen.getByTestId('remote-window-target-app-more-portal'));
    const overlay = await screen.findByTestId('remote-window-locked-overlay');

    fireEvent.click(getToolsActionByTestId('remote-window-more-toggle'));
    const portal = screen.getByTestId('remote-window-more-portal');
    const panel = screen.getByTestId('remote-window-stream-status-panel');

    expect(portal.parentElement).toBe(document.body);
    expect(overlay.contains(portal)).toBe(false);
    expect(portal.contains(panel)).toBe(true);
    expect((portal as HTMLElement).style.position).toBe('fixed');

    expect(screen.getByTestId('remote-window-video-preference-select')).toBeTruthy();
    expect(screen.getByTestId('remote-window-bitrate-cap-input')).toBeTruthy();
    expect(screen.getByTestId('remote-window-max-frame-rate-select')).toBeTruthy();
    expect(screen.getByTestId('remote-window-user-stream-status')).toBeTruthy();
    expect(screen.getByTestId('remote-window-more-close')).toBeTruthy();

    fireEvent.click(screen.getByTestId('remote-window-more-close'));
    expect(screen.queryByTestId('remote-window-more-portal')).toBeNull();

    // Floating preview keeps only restore (fullscreen) and close controls.
    fireEvent.click(getLayoutActionByRole('打开浮窗'));
    expect(screen.queryByTestId('remote-window-more-toggle')).toBeNull();
    expect(screen.getByTestId('remote-window-floating-toggle').textContent).toContain('放大');
    expect(screen.getByTestId('remote-window-exit-stream')).toBeTruthy();
  });

  it('dismisses the portalled More sheet on fullscreen, shrink, and close transitions', async () => {
    const requestTargets = vi.fn(async () => ({
      requestId: 'rw-more-transition-1',
      targets: [makeTarget('app-more-transition', 'TextEdit', 'app-window')],
    }));

    render(<RemoteWindowOverlay activeSessionId="session-more-transition" requestTargets={requestTargets} />);

    fireEvent.click(screen.getByRole('button', { name: '打开远程窗口' }));
    await waitFor(() => {
      expect(screen.getByTestId('remote-window-target-app-more-transition')).toBeTruthy();
    });
    fireEvent.click(screen.getByTestId('remote-window-target-app-more-transition'));
    clickLayoutAction('打开浮窗');
    expect(screen.getByTestId('remote-window-locked-overlay').getAttribute('data-mode')).toBe('floating');

    // Floating -> fullscreen restores fullscreen mode cleanly.
    fireEvent.click(screen.getByRole('button', { name: '关闭浮窗' }));
    await waitFor(() => {
      expect(screen.getByTestId('remote-window-locked-overlay').getAttribute('data-mode')).toBe('fullscreen');
    });
    expect(screen.queryByTestId('remote-window-more-portal')).toBeNull();
    expect(screen.queryByTestId('remote-window-stream-status-panel')).toBeNull();

    // Back with More open closes only the innermost sheet first (admitted Back
    // stack); the mode must stay fullscreen until a second Back.
    fireEvent.click(getToolsActionByTestId('remote-window-more-toggle'));
    expect(screen.getByTestId('remote-window-more-portal')).toBeTruthy();
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => {
      expect(screen.queryByTestId('remote-window-more-portal')).toBeNull();
    });
    expect(screen.getByTestId('remote-window-locked-overlay').getAttribute('data-mode')).toBe('fullscreen');

    // Second Back now shrinks fullscreen -> floating.
    act(() => backListeners.at(-1)?.());
    await waitFor(() => {
      expect(screen.getByTestId('remote-window-locked-overlay').getAttribute('data-mode')).toBe('floating');
    });
    expect(screen.queryByTestId('remote-window-more-portal')).toBeNull();

    // Fullscreen -> close: the sheet must be gone with the overlay.
    fireEvent.click(screen.getByRole('button', { name: '关闭浮窗' }));
    fireEvent.click(getToolsActionByTestId('remote-window-more-toggle'));
    expect(screen.getByTestId('remote-window-more-portal')).toBeTruthy();
    fireEvent.click(getLayoutActionByRole('退出串流'));
    await waitFor(() => {
      expect(screen.queryByTestId('remote-window-locked-overlay')).toBeNull();
    });
    expect(screen.queryByTestId('remote-window-more-portal')).toBeNull();
  });

  it('walks the Back/Escape daisy chain from More through app switch, fullscreen, then local exit', async () => {
    const requestTargets = vi.fn(async () => ({
      requestId: 'rw-back-stack',
      targets: [
        makeTarget('app-back-stack', 'TextEdit', 'app-window'),
        makeTarget('app-back-secondary', 'Preview', 'app-window'),
      ],
    }));
    const stopStream = vi.fn();
    const startStream = vi.fn(async (_sessionId: string, _target: RemoteWindowStreamTargetManifest, streamId: string) => ({
      streamId,
      mediaStream: { id: 'back-stack-stream' } as MediaStream,
    }));

    render(
      <RemoteWindowOverlay
        activeSessionId="session-back-stack"
        requestTargets={requestTargets}
        startStream={startStream}
        stopStream={stopStream}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: '打开远程窗口' }));
    fireEvent.click(await screen.findByTestId('remote-window-target-app-back-stack'));
    await screen.findByTestId('remote-window-video');
    await waitFor(() => {
      expect(screen.getByTestId('remote-window-locked-overlay').getAttribute('data-mode')).toBe('fullscreen');
    });

    const moreToggle = getToolsActionByTestId('remote-window-more-toggle');
    fireEvent.click(moreToggle);
    expect(screen.getByTestId('remote-window-more-portal')).toBeTruthy();

    // 1) Escape closes More first and restores focus to its trigger, mode stays fullscreen.
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => {
      expect(screen.queryByTestId('remote-window-more-portal')).toBeNull();
    });
    expect(screen.getByTestId('remote-window-locked-overlay').getAttribute('data-mode')).toBe('fullscreen');
    expect((document.activeElement as HTMLElement | null)?.dataset.testid).toBe('remote-window-more-toggle');

    // 2) Back closes the app-switch popover before shrinking; no local close yet.
    const appSwitchButton = screen.getByTestId('remote-window-active-app-switch-button');
    fireEvent.click(appSwitchButton);
    expect(screen.getByTestId('remote-window-active-app-switch-list')).toBeTruthy();
    act(() => backListeners.at(-1)?.());
    await waitFor(() => {
      expect(screen.queryByTestId('remote-window-active-app-switch-list')).toBeNull();
    });
    expect(screen.getByTestId('remote-window-locked-overlay').getAttribute('data-mode')).toBe('fullscreen');
    expect((document.activeElement as HTMLElement | null)?.dataset.testid).toBe('remote-window-active-app-switch-button');

    // 3) Next Back shrinks fullscreen -> floating without exiting the stream.
    act(() => backListeners.at(-1)?.());
    await waitFor(() => {
      expect(screen.getByTestId('remote-window-locked-overlay').getAttribute('data-mode')).toBe('floating');
    });
    expect(stopStream).not.toHaveBeenCalled();

    // 4) Back in floating runs the existing local exit path.
    act(() => backListeners.at(-1)?.());
    await waitFor(() => {
      expect(screen.queryByTestId('remote-window-locked-overlay')).toBeNull();
    });
    expect(stopStream).toHaveBeenCalledTimes(1);
  });

  it.each([false, true])('uses one native rectangular atlas for the focused crop, previews and input, portrait=%s', async portrait => {
    // Quality settings may lower the sender's resolution, never resample an already decoded tile.
    if (portrait) writeRemoteWindowResolutionScale('half');
    const [width, height] = portrait ? [2400, 4608] : [4608, 2400];
    const rectangles = [[0, 0, 2304, 1200], [2712, 60, 1488, 1080], [612, 1200, 1080, 1200], [2495, 1260, 1921, 1079]]
      .map(([x, y, w, h]) => portrait ? [y, x, h, w] : [x, y, w, h]);
    const targets = rectangles.map((_, i) => {
      const target = makeTarget('app-window:123:' + (i + 1), 'Window ' + i, 'app-window');
      target.videoTarget.windowId = String(i + 1);
      return target;
    });
    const slots = rectangles.map(([x, y, w, h], i) => ({ pid: 123, windowId: i + 1, targetId: targets[i].streamTargetId,
      nx: x / width, ny: y / height, nw: w / width, nh: h / height }));
    const target = targets[3];
    const sendInput = vi.fn();
    const drawImage = vi.fn();
    const clearRect = vi.fn();
    const context = vi.spyOn(HTMLCanvasElement.prototype, 'getContext')
      .mockReturnValue({ drawImage, clearRect, fillRect: vi.fn() } as unknown as CanvasRenderingContext2D);
    const previews = new Map(targets.slice(0, 3).map(item => {
      const canvas = document.createElement('canvas');
      Object.defineProperties(canvas, { clientWidth: { value: 144 }, clientHeight: { value: 90 } });
      return [item.streamTargetId, canvas];
    }));
    let frame!: VideoFrameRequestCallback;
    vi.mocked(HTMLVideoElement.prototype.requestVideoFrameCallback).mockImplementation(callback => { frame = callback; return 1; });
    try {
      render(<RemoteWindowOverlay workspacePane workspaceSlotId="tab/main" activeSessionId="mac"
        workspaceAtlasTargets={targets} workspaceAtlasFocus={target.streamTargetId} workspaceAtlasPreviews={previews}
        pendingStreamLaunchIntent={{ nonce: 1, sessionId: 'mac', target }} sendInput={sendInput}
        requestTargets={async () => ({ requestId: 'catalog', targets })}
        startStream={async (_id, _target, streamId) => ({ streamId, mediaStream: { id: streamId } as MediaStream,
          started: { ...makeStartedPayload(streamId, target.streamTargetId, width, height), tiledLayout: { cols: 2, rows: 2, slots } } })} />);
      const video = await screen.findByTestId('remote-window-video');
      const surface = screen.getByTestId('remote-window-video-surface');
      vi.spyOn(surface, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 600, 600));
      Object.defineProperties(video, { readyState: { value: 4 }, videoWidth: { value: width }, videoHeight: { value: height } });
      await flushRemoteWindowSurfaceLayout();
      await act(async () => frame(0, { presentedFrames: 1 } as VideoFrameCallbackMetadata));
      const [x, y, w, h] = rectangles[3];
      const content = screen.getByTestId('remote-window-video-content');
      const clientX = parseFloat(content.style.left) + parseFloat(content.style.width) * .25;
      const clientY = parseFloat(content.style.top) + parseFloat(content.style.height) * .75;
      const tap = { pointerId: 9, pointerType: 'touch', clientX, clientY, button: 0 };
      fireEvent.pointerDown(surface, { ...tap, buttons: 1 });
      fireEvent.pointerUp(surface, { ...tap, buttons: 0 });
      await waitFor(() => expect(sendInput).toHaveBeenCalled());
      const payload = sendInput.mock.calls[0][1];
      expect(payload.targetId).toBe(target.streamTargetId);
      expect(payload.event.normalizedX).toBeCloseTo((x + w * .25) / width, 5);
      expect(payload.event.normalizedY).toBeCloseTo((y + h * .75) / height, 5);
      for (const [i, canvas] of [...previews.values()].entries()) {
        expect(canvas.width).toBe(144);
        expect(canvas.height).toBe(90);
        expect(drawImage).toHaveBeenCalledWith(video, ...rectangles[i], expect.any(Number), expect.any(Number), expect.any(Number), expect.any(Number));
      }
      expect(drawImage).toHaveBeenCalledWith(video, x, y, w, h, 0, 0, w, h);
    } finally { context.mockRestore(); }
  });

  it.each([0, 3])('accepts host switched receipts for input on split atlas startup at tile %i and subsequent selections', async initial => {
    const targets = [1, 2, 3, 4].map(id => {
      const target = makeTarget('app-window:123:' + id, 'Window ' + id, 'app-window');
      target.videoTarget.windowId = String(id);
      return target;
    });
    const slots = targets.map((target, i) => ({ pid: 123, windowId: i + 1, targetId: target.streamTargetId,
      nx: i % 2 / 2, ny: Math.floor(i / 2) / 2, nw: .5, nh: .5 }));
    const startStream = vi.fn(async (_session: string, _target: RemoteWindowStreamTargetManifest, streamId: string) => ({
      streamId, mediaStream: { id: streamId } as MediaStream,
      started: { ...makeStartedPayload(streamId, targets[0].streamTargetId, 1200, 1200),
        tiledLayout: { cols: 2, rows: 2, slots } },
    }));
    const launch = { nonce: 1, sessionId: 'host', target: targets[0] };
    const sendInput = vi.fn();
    const ws = { readyState: 1 } as any;
    const wire = createRemoteWindowMessageRuntime();
    const commands: any[] = [];
    const previews = new Map<string, HTMLCanvasElement>();
    const drawImage = vi.fn();
    const clearRect = vi.fn();
    const context = vi.spyOn(HTMLCanvasElement.prototype, 'getContext')
      .mockReturnValue({ drawImage, clearRect, fillRect: vi.fn() } as unknown as CanvasRenderingContext2D);
    let frame!: VideoFrameRequestCallback;
    vi.mocked(HTMLVideoElement.prototype.requestVideoFrameCallback).mockImplementation(callback => { frame = callback; return 1; });
    const view = (index: number) => <WorkspaceControlsProvider blocked={false} onLayout={vi.fn()}>
      <RemoteWindowOverlay workspacePane workspaceSplit workspaceFocused workspaceSlotId="book/group" activeSessionId="host"
        workspaceAtlasPreviews={previews}
        workspaceAtlasTargets={targets} workspaceAtlasFocus={targets[index].streamTargetId} pendingStreamLaunchIntent={launch}
        startStream={startStream} sendInput={sendInput} requestTargets={async () => ({ requestId: 'catalog', targets })}
        onRemoteWindowMessage={handler => wire.subscribe(handler)}
        updateFocus={(sessionId, streamId, target, revision, confirmWorkspaceFocus) => updateRemoteWindowFocusRuntime({
          sessionId, streamId, target, revision, confirmWorkspaceFocus, remoteWindowMessageRuntime: wire,
          sessions: [{ id: 'host', state: 'connected' } as any], daemonConnection: { readOpenTargetSocket: () => ws } as any,
          sendSocketPayload: (_sid, _ws, data) => { commands.push(JSON.parse(data as string).payload.message.payload); },
        })} />
      <WorkspaceControls />
    </WorkspaceControlsProvider>;
    const acknowledge = async (index: number) => {
      const { requestId, streamId, target } = commands[index];
      await act(async () => { wire.dispatch({ type: 'remote-window-stream-switched', payload: {
        requestId, streamId, targetId: target.streamTargetId, targetPid: target.videoTarget.pid,
        targetWindowId: Number(target.videoTarget.windowId), switched: true, reason: 'ok_roi_focus',
      } }, ws); });
    };
    const { rerender, unmount } = render(view(initial));
    try {
      const video = await screen.findByTestId('remote-window-video');
      const surface = screen.getByTestId('remote-window-video-surface');
      vi.spyOn(surface, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 600, 600));
      Object.defineProperties(video, { readyState: { value: 4 }, videoWidth: { value: 1200 }, videoHeight: { value: 1200 } });
      await flushRemoteWindowSurfaceLayout();
      await act(async () => frame(0, { presentedFrames: 1 } as VideoFrameCallbackMetadata));
      expect(commands).toHaveLength(1);
      await acknowledge(0);
      const canvas = screen.getByTestId('remote-window-focus-display-canvas');
      drawImage.mockClear();
      for (let i = 2; i <= 61; i++) {
        if (i % 15 === 0) rerender(view(initial));
        await act(async () => frame(i, { presentedFrames: i } as VideoFrameCallbackMetadata));
        expect(canvas.isConnected).toBe(true);
        expect(canvas.style.opacity).toBe('1');
        expect(video.style.opacity).toBe('0');
      }
      expect(drawImage).toHaveBeenCalledTimes(60);
      expect(commands).toHaveLength(1);
      fireEvent.keyDown(surface, { key: 'a', code: 'KeyA' });
      expect(sendInput.mock.calls.at(-1)?.[1].targetId).toBe(targets[initial].streamTargetId);
      rerender(view(1));
      await acknowledge(0);
      fireEvent.keyDown(surface, { key: 'x', code: 'KeyX' });
      expect(sendInput).toHaveBeenCalledTimes(1);
      await acknowledge(1);
      fireEvent.keyDown(surface, { key: 'b', code: 'KeyB' });
      expect(sendInput.mock.calls.at(-1)?.[1].targetId).toBe(targets[1].streamTargetId);
      const tap = { pointerId: 9, pointerType: 'touch', clientX: 300, clientY: 300, button: 0 };
      fireEvent.pointerDown(surface, { ...tap, buttons: 1 });
      fireEvent.pointerUp(surface, { ...tap, buttons: 0 });
      await waitFor(() => expect(sendInput.mock.calls.at(-1)?.[1].event.normalizedX).toBeCloseTo(.75));
      expect(commands).toHaveLength(2);
      rerender(view(2));
      rerender(view(1));
      await acknowledge(2);
      sendInput.mockClear();
      fireEvent.keyDown(surface, { key: 'c', code: 'KeyC' });
      expect(sendInput).not.toHaveBeenCalled();
      await acknowledge(3);
      fireEvent.keyDown(surface, { key: 'd', code: 'KeyD' });
      expect(sendInput.mock.calls.at(-1)?.[1].targetId).toBe(targets[1].streamTargetId);
      expect(commands).toHaveLength(4);
      expect(startStream).toHaveBeenCalledTimes(1);
    } finally { unmount(); wire.dispose(); context.mockRestore(); }
  });

  it.each([123, 456])('switches workspace atlas windows to PID %i with confirmed input and one receiver even on a stale reply', async pid => {
    const a = makeTarget('alpha:1', 'Alpha', 'app-window');
    const b = makeTarget('beta:2', 'Beta', 'app-window');
    Object.assign(b.videoTarget, { appBundleId: pid === 123 ? a.videoTarget.appBundleId : 'com.beta', pid, windowId: 'window-2' });
    const targets = [a, b];
    const startStream = vi.fn(async (_session: string, _target: RemoteWindowStreamTargetManifest, streamId: string) => ({
      streamId, mediaStream: { id: streamId } as MediaStream,
      started: { ...makeStartedPayload(streamId, a.streamTargetId, 1600, 1120),
        tiledLayout: { cols: 2, rows: 2, slots: targets.map((item, index) => ({
          targetId: item.streamTargetId, pid: item.videoTarget.pid, windowId: index + 1,
          nx: index / 2, ny: 0, nw: .5, nh: .5,
        })) } },
    }));
    const updateFocus = vi.fn();
    const input = vi.fn();
    let publish!: (event: any) => void;
    const launch = { nonce: 1, sessionId: 'atlas', target: a };
    const select = vi.fn();
    const sendInput = vi.fn();
    const view = (id: string) => <WorkspaceControlsProvider blocked={false} onLayout={vi.fn()}>
      <RemoteWindowOverlay workspacePane workspaceSlotId="book/atlas" activeSessionId="atlas" startStream={startStream}
      workspaceAtlasTargets={targets} workspaceAtlasFocus={id} workspaceAtlasSelect={select} pendingStreamLaunchIntent={launch}
      requestTargets={async () => ({ requestId: 'test', targets: [a] })}
      onRemoteWindowMessage={handler => { publish = handler; return () => {}; }}
      updateFocus={updateFocus} sendInput={sendInput} onInputContextChange={input} />
      <WorkspaceControls />
    </WorkspaceControlsProvider>;
    const { rerender } = render(view(a.streamTargetId));
    await screen.findByTestId('remote-window-video');
    const reply = (index: number) => {
      const [, streamId, target, revision] = updateFocus.mock.calls[index];
      act(() => publish({ type: 'remote-window-stream-focus-result',
        payload: { revision, targetId: target.streamTargetId, streamId, phase: 'ready' } }));
    };
    fireEvent.click(screen.getByTestId('remote-window-active-app-switch-button'));
    fireEvent.click(screen.getByTestId('remote-window-active-app-switch-target-beta:2'));
    expect(select).toHaveBeenCalledWith(b.streamTargetId);
    rerender(view(b.streamTargetId));
    expect(updateFocus.mock.calls[0]?.[2]).toBe(b);
    expect(input.mock.calls.at(-1)?.[0]).toBeNull();
    rerender(view(a.streamTargetId));
    expect(updateFocus.mock.calls[1]?.[2]).toBe(a);
    reply(0);
    expect(input.mock.calls.at(-1)?.[0]).toBeNull();
    const surface = screen.getByTestId('remote-window-video-surface');
    fireEvent.keyDown(surface, { key: 'x', code: 'KeyX' });
    expect(sendInput).not.toHaveBeenCalled();
    reply(1);
    expect(input.mock.calls.at(-1)?.[0]?.targetId).toBe(a.streamTargetId);
    fireEvent.keyDown(surface, { key: 'a', code: 'KeyA' });
    expect(sendInput.mock.calls.at(-1)?.[1]?.targetId).toBe(a.streamTargetId);
    rerender(view(b.streamTargetId));
    // Same stream and target, but the reply predates the intervening A switch.
    reply(0);
    expect(input.mock.calls.at(-1)?.[0]).toBeNull();
    fireEvent.keyDown(surface, { key: 'x', code: 'KeyX' });
    expect(sendInput).toHaveBeenCalledTimes(1);
    reply(2);
    expect(input.mock.calls.at(-1)?.[0]?.targetId).toBe(b.streamTargetId);
    fireEvent.keyDown(surface, { key: 'b', code: 'KeyB' });
    expect(sendInput.mock.calls.at(-1)?.[1]?.targetId).toBe(b.streamTargetId);
    rerender(view(a.streamTargetId));
    const [, streamId, , revision] = updateFocus.mock.calls[3];
    act(() => publish({ type: 'remote-window-stream-focus-result',
      payload: { streamId, targetId: a.streamTargetId, revision, phase: 'error', message: '窗口已关闭' } }));
    expect(screen.getByTestId('remote-window-atlas-focus-error').textContent).toContain('窗口已关闭');
    expect(input.mock.calls.at(-1)?.[0]).toBeNull();
    rerender(view(b.streamTargetId));
    reply(4);
    expect(input.mock.calls.at(-1)?.[0]?.targetId).toBe(b.streamTargetId);
    expect(startStream).toHaveBeenCalledTimes(1);
  });

  it('automatically restarts a dead stream on stream_not_found focus error while reporting non-recoverable errors', async () => {
    expect(decideWorkspaceFocusErrorAction(Object.assign(new Error('主机未切换到所选窗口：stream_not_found'), { focusSwitchReason: 'stream_not_found' }))).toBe('recover-stream');
    expect(decideWorkspaceFocusErrorAction(Object.assign(new Error('主机未切换到所选窗口：workspace_action_denied'), { focusSwitchReason: 'workspace_action_denied' }))).toBe('recover-stream');
    expect(decideWorkspaceFocusErrorAction(new Error('主机未确认窗口焦点，请重新选择窗口'))).toBe('recover-stream');
    expect(decideWorkspaceFocusErrorAction(new Error('Remote window stream requires an open daemon connection (socket=connecting, target=h)'))).toBe('recover-stream');
    expect(decideWorkspaceFocusErrorAction(Object.assign(new Error('主机未切换到所选窗口：workspace_focus_failed'), { focusSwitchReason: 'workspace_focus_failed' }))).toBe('recover-stream');
    expect(decideWorkspaceFocusErrorAction(Object.assign(new Error('主机未切换到所选窗口：window_closed'), { focusSwitchReason: 'window_closed' }))).toBe('report-error');

    const a = makeTarget('app-1', 'Alpha', 'app-window');
    a.geometryPolicy = 'adapt';
    a.videoTarget.windowId = '101';
    const b = makeTarget('app-2', 'Beta', 'app-window');
    b.geometryPolicy = 'adapt';
    b.videoTarget.pid = 456;
    b.videoTarget.windowId = '202';
    const targets = [a, b];
    const wire = createRemoteWindowMessageRuntime();
    const ws = { readyState: 1 } as any;
    const commands: Array<{ requestId: string; streamId: string; target: RemoteWindowStreamTargetManifest }> = [];
    const previews = new Map<string, HTMLCanvasElement>();
    const startStream = vi.fn(async (_session: string, target: RemoteWindowStreamTargetManifest, streamId: string) => ({
      streamId, mediaStream: { id: streamId } as MediaStream,
      started: { ...makeStartedPayload(streamId, target.streamTargetId, 900, 1000),
        tiledLayout: { cols: 2, rows: 1, slots: targets.map((item, i) => ({
          targetId: item.streamTargetId, pid: item.videoTarget.pid, windowId: Number(item.videoTarget.windowId),
          nx: i * 0.5, ny: 0, nw: 0.5, nh: 1,
        })) } },
    }));
    const launch = { nonce: 1, sessionId: 'host', target: a };
    let frame!: VideoFrameRequestCallback;
    vi.mocked(HTMLVideoElement.prototype.requestVideoFrameCallback).mockImplementation(cb => { frame = cb; return 1; });
    const ctxSpy = vi.spyOn(HTMLCanvasElement.prototype, 'getContext')
      .mockReturnValue({ drawImage: vi.fn(), clearRect: vi.fn(), fillRect: vi.fn() } as unknown as CanvasRenderingContext2D);

    const view = () => <WorkspaceControlsProvider blocked={false} onLayout={vi.fn()}>
      <RemoteWindowOverlay workspacePane workspaceSplit workspaceFocused workspaceSlotId="book/group" activeSessionId="host"
        workspaceAtlasPreviews={previews} workspaceAtlasTargets={targets} workspaceAtlasFocus={a.streamTargetId}
        pendingStreamLaunchIntent={launch} startStream={startStream} sendInput={vi.fn()}
        requestTargets={async () => ({ requestId: 'catalog', targets })}
        onRemoteWindowMessage={handler => wire.subscribe(handler)}
        updateFocus={(sessionId, streamId, target, revision, confirmWorkspaceFocus) => updateRemoteWindowFocusRuntime({
          sessionId, streamId, target, revision, confirmWorkspaceFocus, remoteWindowMessageRuntime: wire,
          sessions: [{ id: 'host', state: 'connected' } as any], daemonConnection: { readOpenTargetSocket: () => ws } as any,
          sendSocketPayload: (_sid, _ws, data) => { commands.push(JSON.parse(data as string).payload.message.payload); },
        })} />
      <WorkspaceControls />
    </WorkspaceControlsProvider>;

    const { unmount } = render(view());
    try {
      const video = await screen.findByTestId('remote-window-video');
      Object.defineProperties(video, { readyState: { value: 4 }, videoWidth: { value: 900 }, videoHeight: { value: 1000 } });
      await act(async () => frame(0, { presentedFrames: 1 } as VideoFrameCallbackMetadata));
      expect(commands).toHaveLength(1);
      const first = commands[0]!;
      await act(async () => {
        wire.dispatch({ type: 'remote-window-stream-switched', payload: {
          requestId: first.requestId, streamId: first.streamId, targetId: first.target.streamTargetId,
          targetPid: first.target.videoTarget.pid, targetWindowId: Number(first.target.videoTarget.windowId),
          switched: false, reason: 'stream_not_found',
        } }, ws);
      });
      await waitFor(() => expect(startStream).toHaveBeenCalledTimes(2));
      expect(screen.queryByTestId('remote-window-input-error')).toBeNull();
    } finally { unmount(); wire.dispose(); ctxSpy.mockRestore(); }
  });

  it('opens composer/IME for a focused workspace atlas tile even when initial state.target is another tile', async () => {
    const targets = [1, 2].map(id => {
      const target = makeTarget('tile:' + id, 'Tile ' + id, 'app-window');
      target.videoTarget.windowId = String(id);
      return target;
    });
    const [a, b] = targets as [RemoteWindowStreamTargetManifest, RemoteWindowStreamTargetManifest];
    const slots = targets.map((item, i) => ({
      pid: item.videoTarget.pid, windowId: i + 1, targetId: item.streamTargetId,
      nx: i / 2, ny: 0, nw: 0.5, nh: 0.5,
    }));
    const startStream = vi.fn(async (_session: string, _target: RemoteWindowStreamTargetManifest, streamId: string) => ({
      streamId, mediaStream: { id: streamId } as MediaStream,
      started: { ...makeStartedPayload(streamId, a.streamTargetId, 1600, 1120), tiledLayout: { cols: 2, rows: 2, slots } },
    }));
    const wire = createRemoteWindowMessageRuntime();
    const ws = { readyState: 1 } as any;
    const commands: any[] = [];
    const previews = new Map<string, HTMLCanvasElement>();
    const ctxSpy = vi.spyOn(HTMLCanvasElement.prototype, 'getContext')
      .mockReturnValue({ drawImage: vi.fn(), clearRect: vi.fn(), fillRect: vi.fn() } as unknown as CanvasRenderingContext2D);
    let frame!: VideoFrameRequestCallback;
    vi.mocked(HTMLVideoElement.prototype.requestVideoFrameCallback).mockImplementation(cb => { frame = cb; return 1; });
    const showRemoteIme = vi.fn();
    vi.stubGlobal('ZTermHarmonyKeyboard', { show: vi.fn(), hide: vi.fn(), showRemoteIme });

    const view = render(
      <WorkspaceControlsProvider blocked={false} onLayout={vi.fn()}>
        <RemoteWindowOverlay workspacePane workspaceSplit workspaceFocused workspaceSlotId="book/group" activeSessionId="host"
          workspaceAtlasPreviews={previews} workspaceAtlasTargets={targets} workspaceAtlasFocus={b.streamTargetId}
          pendingStreamLaunchIntent={{ nonce: 1, sessionId: 'host', target: a }}
          startStream={startStream} sendInput={vi.fn().mockReturnValue(true)}
          requestTargets={async () => ({ requestId: 'catalog', targets })}
          onRemoteWindowMessage={handler => wire.subscribe(handler)}
          updateFocus={(sessionId, streamId, target, revision, confirmWorkspaceFocus) => updateRemoteWindowFocusRuntime({
            sessionId, streamId, target, revision, confirmWorkspaceFocus, remoteWindowMessageRuntime: wire,
            sessions: [{ id: 'host', state: 'connected' } as any], daemonConnection: { readOpenTargetSocket: () => ws } as any,
            sendSocketPayload: (_sid, _ws, data) => { commands.push(JSON.parse(data as string).payload.message.payload); },
          })} />
        <WorkspaceControls />
      </WorkspaceControlsProvider>,
    );
    try {
      const video = await screen.findByTestId('remote-window-video');
      const surface = screen.getByTestId('remote-window-video-surface');
      vi.spyOn(surface, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 600, 600));
      Object.defineProperties(video, { readyState: { value: 4 }, videoWidth: { value: 1600 }, videoHeight: { value: 1120 } });
      await flushRemoteWindowSurfaceLayout();
      await act(async () => frame(0, { presentedFrames: 1 } as VideoFrameCallbackMetadata));
      await waitFor(() => expect(commands.length).toBeGreaterThanOrEqual(1));
      const focusCmd = commands[0]!;
      await act(async () => {
        wire.dispatch({ type: 'remote-window-stream-switched', payload: {
          requestId: focusCmd.requestId, streamId: focusCmd.streamId, targetId: focusCmd.target.streamTargetId,
          targetPid: focusCmd.target.videoTarget.pid, targetWindowId: Number(focusCmd.target.videoTarget.windowId),
          switched: true, reason: 'ok_roi_focus',
        } }, ws);
      });
      await act(async () => {
        wire.dispatch({ type: 'remote-window-input-ack',
          control: { version: 1, sequence: 'ime-focus-1', accepted: true, retryable: false, duplicate: false, receivedAtMs: 1 },
          payload: { streamId: focusCmd.streamId, targetId: b.streamTargetId, textInputFocused: true },
        }, ws);
      });
      expect(screen.getByTestId('remote-window-standalone-input')).toBeTruthy();
      expect(showRemoteIme).toHaveBeenCalledTimes(1);
    } finally { view.unmount(); wire.dispose(); ctxSpy.mockRestore(); vi.unstubAllGlobals(); }
  });

  it('commits split-workspace atlas focus confirmation even if dualStreamSwitch revision changes in flight', async () => {
    const a = makeTarget('tile:1', 'Tile 1', 'app-window');
    const b = makeTarget('tile:2', 'Tile 2', 'app-window');
    a.videoTarget.windowId = '1';
    b.videoTarget.windowId = '2';
    const targets = [a, b];
    const slots = targets.map((item, i) => ({
      pid: item.videoTarget.pid, windowId: i + 1, targetId: item.streamTargetId,
      nx: i / 2, ny: 0, nw: 0.5, nh: 0.5,
    }));
    const startStream = vi.fn(async (_session: string, _target: RemoteWindowStreamTargetManifest, streamId: string) => ({
      streamId, mediaStream: { id: streamId } as MediaStream,
      started: { ...makeStartedPayload(streamId, a.streamTargetId, 1600, 1120), tiledLayout: { cols: 2, rows: 2, slots } },
    }));
    const deferredFocus = createDeferred<void>();
    const updateFocus = vi.fn().mockImplementation(() => deferredFocus.promise);
    const sendInput = vi.fn().mockReturnValue(true);
    let publish!: (event: any) => void;
    let frame!: VideoFrameRequestCallback;
    vi.mocked(HTMLVideoElement.prototype.requestVideoFrameCallback).mockImplementation(cb => { frame = cb; return 1; });
    const ctxSpy = vi.spyOn(HTMLCanvasElement.prototype, 'getContext')
      .mockReturnValue({ drawImage: vi.fn(), clearRect: vi.fn(), fillRect: vi.fn() } as unknown as CanvasRenderingContext2D);
    const view = (focusId: string) => (
      <WorkspaceControlsProvider blocked={false} onLayout={vi.fn()}>
        <RemoteWindowOverlay workspacePane workspaceSplit workspaceFocused workspaceSlotId="book/race" activeSessionId="host"
          workspaceAtlasPreviews={new Map()} workspaceAtlasTargets={targets} workspaceAtlasFocus={focusId}
          pendingStreamLaunchIntent={{ nonce: 1, sessionId: 'host', target: a }}
          startStream={startStream} sendInput={sendInput}
          requestTargets={async () => ({ requestId: 'catalog', targets })}
          onRemoteWindowMessage={handler => { publish = handler; return () => {}; }}
          updateFocus={updateFocus} />
        <WorkspaceControls />
      </WorkspaceControlsProvider>
    );
    const { rerender, unmount } = render(view(a.streamTargetId));
    try {
      const video = await screen.findByTestId('remote-window-video');
      Object.defineProperties(video, { readyState: { value: 4 }, videoWidth: { value: 1600 }, videoHeight: { value: 1120 } });
      await waitFor(() => expect(frame).toBeDefined());
      await act(async () => frame(0, { presentedFrames: 1 } as VideoFrameCallbackMetadata));
      await waitFor(() => expect(updateFocus).toHaveBeenCalledTimes(1));
      const initialStreamId = updateFocus.mock.calls[0]![1];
      // Switch to B while focus request is pending (updates revision in flight)
      rerender(view(b.streamTargetId));
      await waitFor(() => expect(updateFocus).toHaveBeenCalledTimes(2));
      // Simulate an intervening remote-window-stream-focus-result bumping dualStreamSwitch.revision
      act(() => publish({
        type: 'remote-window-stream-focus-result',
        payload: { streamId: initialStreamId, targetId: a.streamTargetId, revision: 1, phase: 'accepted' },
      }));
      // Also bump revision via error on the old pending state or direct resolution of the latest request
      act(() => publish({
        type: 'remote-window-stream-focus-result',
        payload: { streamId: initialStreamId, targetId: b.streamTargetId, revision: 99, phase: 'accepted' },
      }));
      // Now resolve the in-flight updateFocus promise for B — must commit and enable sendInput
      await act(async () => deferredFocus.resolve());
      const surface = screen.getByTestId('remote-window-video-surface');
      fireEvent.keyDown(surface, { key: 'x', code: 'KeyX' });
      expect(sendInput).toHaveBeenCalled();
      expect(sendInput.mock.calls.at(-1)?.[1]?.targetId).toBe(b.streamTargetId);
    } finally { unmount(); ctxSpy.mockRestore(); }
  });

  it('re-requests non-split atlas focus for the same target after a focus switch timeout resets state', async () => {
    vi.useFakeTimers();
    const a = makeTarget('alpha:1', 'Alpha', 'app-window');
    const b = makeTarget('beta:2', 'Beta', 'app-window');
    b.videoTarget.windowId = '2';
    const targets = [a, b];
    const startStream = vi.fn(async (_session: string, _target: RemoteWindowStreamTargetManifest, streamId: string) => ({
      streamId, mediaStream: { id: streamId } as MediaStream,
      started: { ...makeStartedPayload(streamId, a.streamTargetId, 1600, 1120),
        tiledLayout: { cols: 2, rows: 2, slots: targets.map((item, index) => ({
          targetId: item.streamTargetId, pid: item.videoTarget.pid, windowId: index + 1,
          nx: index / 2, ny: 0, nw: 0.5, nh: 0.5,
        })) } },
    }));
    const updateFocus = vi.fn();
    let publish!: (event: any) => void;
    const { rerender, unmount } = render(
      <WorkspaceControlsProvider blocked={false} onLayout={vi.fn()}>
        <RemoteWindowOverlay workspacePane workspaceSlotId="book/atlas-timeout" activeSessionId="atlas" startStream={startStream}
          workspaceAtlasTargets={targets} workspaceAtlasFocus={a.streamTargetId}
          pendingStreamLaunchIntent={{ nonce: 1, sessionId: 'atlas', target: a }}
          requestTargets={async () => ({ requestId: 'test', targets })}
          onRemoteWindowMessage={handler => { publish = handler; return () => {}; }}
          updateFocus={updateFocus} sendInput={vi.fn()} />
        <WorkspaceControls />
      </WorkspaceControlsProvider>,
    );
    try {
      await act(async () => { await Promise.resolve(); });
      expect(screen.getByTestId('remote-window-video')).toBeTruthy();
      rerender(
        <WorkspaceControlsProvider blocked={false} onLayout={vi.fn()}>
          <RemoteWindowOverlay workspacePane workspaceSlotId="book/atlas-timeout" activeSessionId="atlas" startStream={startStream}
            workspaceAtlasTargets={targets} workspaceAtlasFocus={b.streamTargetId}
            pendingStreamLaunchIntent={{ nonce: 1, sessionId: 'atlas', target: a }}
            requestTargets={async () => ({ requestId: 'test', targets })}
            onRemoteWindowMessage={handler => { publish = handler; return () => {}; }}
            updateFocus={updateFocus} sendInput={vi.fn()} />
          <WorkspaceControls />
        </WorkspaceControlsProvider>,
      );
      expect(updateFocus).toHaveBeenCalledTimes(1);
      expect(updateFocus.mock.calls[0]?.[2]).toBe(b);
      // Expire the focus switch timeout without sending a ready reply.
      await act(async () => { vi.advanceTimersByTime(3_500); });
      // After reset, lastAtlasFocus must clear and re-request focus for B automatically.
      expect(updateFocus).toHaveBeenCalledTimes(2);
      expect(updateFocus.mock.calls[1]?.[2]).toBe(b);
      const [, streamId, target, revision] = updateFocus.mock.calls[1]!;
      act(() => publish({ type: 'remote-window-stream-focus-result',
        payload: { revision, targetId: target.streamTargetId, streamId, phase: 'ready' } }));
      expect(screen.getByTestId('remote-window-locked-overlay').getAttribute('data-dual-stream-phase')).toBe('focus-committed');
    } finally { unmount(); vi.useRealTimers(); }
  });

  it.each(['portrait', 'landscape'])('reflows a live %s workspace pane on a single-app stage without restarting', async (orientation) => {
    const target = makeTarget('workspace-adapt', 'TextEdit', 'app-window');
    target.geometryPolicy = 'adapt';
    const resizeTargetWindow = vi.fn();
    const startStream = vi.fn(async (_session: string, _target: RemoteWindowStreamTargetManifest, streamId: string) => ({
      streamId, mediaStream: { id: streamId } as MediaStream,
      started: { ...makeStartedPayload(streamId, target.streamTargetId, 800, 560),
        tiledLayout: { cols: 1, rows: 1, slots: [
          { targetId: target.streamTargetId, pid: 123, windowId: 1, nx: 0, ny: 0, nw: 1, nh: 1 },
        ] } },
    }));
    const landscape = orientation === 'landscape';
    const setWindow = (width: number, height: number) => {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: width });
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: height });
    };
    setWindow(landscape ? 900 : 400, landscape ? 400 : 900);
    render(<RemoteWindowOverlay workspacePane activeSessionId="transfer" startStream={startStream}
      pendingStreamLaunchIntent={{ nonce: 1, sessionId: 'transfer', target }}
      requestTargets={async () => ({ requestId: 'transfer', targets: [target] })}
      resizeTargetWindow={resizeTargetWindow} />);
    const video = await screen.findByTestId('remote-window-video');
    const surface = screen.getByTestId('remote-window-video-surface');
    let width = landscape ? 880 : 380;
    let height = landscape ? 340 : 780;
    vi.spyOn(surface, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, 0, width, height));
    await flushRemoteWindowSurfaceLayout();
    const content = screen.getByTestId('remote-window-video-content');
    await waitFor(() => expect(parseFloat(content.style.width)).toBeGreaterThan(0));
    setWindow(landscape ? 1280 : 800, landscape ? 800 : 1280);
    width = landscape ? 1120 : 740;
    height = landscape ? 690 : 1080;
    await flushRemoteWindowSurfaceLayout();
    await waitFor(() => {
      const request = resizeTargetWindow.mock.calls.at(-1)?.[1];
      expect(request?.event.kind).toBe('window-resize');
      expect(request.event.width / request.event.height).toBeCloseTo(width / height, 2);
      expect(request.streamId).toBe(startStream.mock.calls[0][2]);
    });
    expect(screen.getByTestId('remote-window-video')).toBe(video);
    expect(startStream).toHaveBeenCalledTimes(1);
  });

  it('keeps the fullscreen overlay explicitly viewport-sized after a resize event', async () => {
    const requestTargets = vi.fn(async () => ({
      requestId: 'rw-rotation-1',
      targets: [makeTarget('app-rotation', 'TextEdit', 'app-window')],
    }));

    render(<RemoteWindowOverlay activeSessionId="session-rotation" requestTargets={requestTargets} />);
    fireEvent.click(screen.getByRole('button', { name: '打开远程窗口' }));
    await waitFor(() => expect(screen.getByTestId('remote-window-target-app-rotation')).toBeTruthy());
    fireEvent.click(screen.getByTestId('remote-window-target-app-rotation'));
    fireEvent.doubleClick(screen.getByTestId('remote-window-video-surface'));

    const overlay = screen.getByTestId('remote-window-locked-overlay');
    expect((overlay as HTMLElement).style.width).toBe('100%');
    expect((overlay as HTMLElement).style.height).toBe('100%');
    expect((overlay as HTMLElement).style.minHeight).toBe('100%');
    window.dispatchEvent(new Event('orientationchange'));
    window.dispatchEvent(new Event('resize'));
    expect(screen.queryByTestId('remote-window-more-toggle')).toBeNull();
  });

  it.each([
    ['portrait', 'fit', 800, 600], ['landscape', 'fit', 800, 600],
    ['portrait', 'fill', 1800, 600], ['landscape', 'fill', 1800, 600],
  ] as const)('shows the entire source after %s opening and restores %s preference (%sx%s)', async (initialOrientation, preference, sourceWidth, sourceHeight) => {
    const preferenceKey = 'zterm:remote-window:fullscreen-display-mode-v2';
    window.localStorage.setItem(preferenceKey, preference);
    let landscape = initialOrientation === 'landscape';
    const setWindowSize = () => {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: landscape ? 1280 : 800 });
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: landscape ? 800 : 1280 });
    };
    setWindowSize();
    const target = makeTarget('tablet-rotation', 'Tablet rotation', 'app-window');
    target.geometryPolicy = 'adapt';
    target.videoTarget.windowBoundsTopLeftPx = { x: 0, y: 0, width: sourceWidth, height: sourceHeight };
    target.videoTarget.cropRectTopLeftPx = { x: 0, y: 0, width: sourceWidth, height: sourceHeight };
    const sendInput = vi.fn();
    const resizeTargetWindow = vi.fn();
    const startStream = vi.fn(async (_sessionId: string, _target: RemoteWindowStreamTargetManifest, streamId: string) => ({
      streamId, mediaStream: { id: streamId } as MediaStream,
    }));
    let keyboardOpen = false;
    const rectSpy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function () {
      const width = landscape ? 1280 : 800;
      const height = landscape ? (keyboardOpen ? 400 : 700) : 1100;
      return { x: 0, y: 0, left: 0, top: 0, right: width, bottom: height, width, height, toJSON: () => ({}) };
    });
    try {
      const props = {
        activeSessionId: 'tablet-session',
        requestTargets: async () => ({ requestId: 'tablet-targets', targets: [target] }),
        startStream, sendInput, resizeTargetWindow,
        renderStreamQuickBar: () => <div style={{ height: 80 }}>Shortcuts</div>,
      };
      const { rerender } = render(<RemoteWindowOverlay {...props} />);
      fireEvent.click(screen.getByRole('button', { name: '打开远程窗口' }));
      fireEvent.click(await screen.findByTestId('remote-window-target-tablet-rotation'));
      await screen.findByTestId('remote-window-video');
      const overlay = screen.getByTestId('remote-window-locked-overlay');
      const surface = screen.getByTestId('remote-window-video-surface');
      const content = screen.getByTestId('remote-window-video-content');
      if (!landscape) {
        await waitFor(() => expect(overlay.dataset.displayMode).toBe(preference));
        landscape = true;
        setWindowSize();
        fireEvent(window, new Event('orientationchange'));
        fireEvent(window, new Event('resize'));
      }
      await waitFor(() => {
        expect(overlay.dataset.displayMode).toBe('fill');
        const scale = Math.min(1280 / sourceWidth, 700 / sourceHeight);
        expect(Number.parseFloat(content.style.width)).toBeCloseTo(sourceWidth * scale);
        expect(Number.parseFloat(content.style.height)).toBeCloseTo(sourceHeight * scale);
        expect(Number.parseFloat(content.style.left)).toBeCloseTo((1280 - sourceWidth * scale) / 2);
        expect(Number.parseFloat(content.style.top)).toBeCloseTo((700 - sourceHeight * scale) / 2);
        expect(overlay.style.paddingTop).toBe('0px');
        expect(overlay.style.paddingLeft).toBe('0px');
        expect(overlay.style.paddingRight).toBe('0px');
        expect(overlay.style.paddingBottom).toBe('0px');
      });
      expect(window.localStorage.getItem(preferenceKey)).toBe(preference);
      await waitFor(() => expect(resizeTargetWindow).toHaveBeenCalled());
      const landscapeRequest = resizeTargetWindow.mock.calls.at(-1)![1].event;
      expect(landscapeRequest.width / landscapeRequest.height).toBeCloseTo(1280 / 700, 2);
      fireEvent.click(screen.getByTestId('remote-window-quickbar-toggle-pill'));
      await waitFor(() => expect(overlay.style.paddingBottom).toBe('0px'));
      expect(Number.parseFloat(content.style.width)).toBeCloseTo(sourceWidth * Math.min(1280 / sourceWidth, 700 / sourceHeight));
      // jsdom has no layout. Derive the visible video DOM rect from the real
      // projected parent styles, rather than installing the expected fit rect.
      expect(screen.queryByTestId('remote-window-focus-display-canvas')).toBeNull();
      const video = screen.getByTestId('remote-window-video') as HTMLVideoElement;
      expect(video.style.objectFit).toBe('contain');
      expect(content.contains(video)).toBe(true);
      Object.defineProperty(video, 'getBoundingClientRect', { configurable: true, value: () => {
        const left = Number.parseFloat(content.style.left);
        const top = Number.parseFloat(content.style.top);
        const width = Number.parseFloat(content.style.width);
        const height = Number.parseFloat(content.style.height);
        return { x: left, y: top, left, top, right: left + width, bottom: top + height, width, height, toJSON: () => ({}) };
      } });
      const mediaRect = video.getBoundingClientRect();
      expect(mediaRect.left).toBeGreaterThanOrEqual(0);
      expect(mediaRect.top).toBeGreaterThanOrEqual(0);
      expect(mediaRect.right).toBeLessThanOrEqual(1280);
      expect(mediaRect.bottom).toBeLessThanOrEqual(700);
      for (const [index, [x, y]] of [[0.001, 0.001], [0.999, 0.001], [0.001, 0.999], [0.999, 0.999]].entries()) {
        const clientX = mediaRect.left + x * mediaRect.width;
        const clientY = mediaRect.top + y * mediaRect.height;
        const callOffset = sendInput.mock.calls.length;
        fireEvent.pointerDown(surface, { pointerId: 81 + index, pointerType: 'touch', clientX, clientY, button: 0, buttons: 1 });
        fireEvent.pointerUp(surface, { pointerId: 81 + index, pointerType: 'touch', clientX, clientY, button: 0, buttons: 0 });
        await waitFor(() => expect(sendInput.mock.calls.length).toBeGreaterThan(callOffset));
        const event = sendInput.mock.calls[callOffset][1].event;
        expect(event.normalizedX).toBeCloseTo(x, 3);
        expect(event.normalizedY).toBeCloseTo(y, 3);
      }
      const beforeIme = { width: content.style.width, height: content.style.height };
      const beforeImeRequests = resizeTargetWindow.mock.calls.length;
      keyboardOpen = true;
      rerender(<RemoteWindowOverlay {...props} bottomInsetPx={300} bottomChromeInsetPx={0} />);
      await flushRemoteWindowSurfaceLayout();
      expect({ width: content.style.width, height: content.style.height }).toEqual(beforeIme);
      expect(resizeTargetWindow).toHaveBeenCalledTimes(beforeImeRequests);
      keyboardOpen = false;
      rerender(<RemoteWindowOverlay {...props} bottomInsetPx={0} bottomChromeInsetPx={0} />);
      await flushRemoteWindowSurfaceLayout();
      expect({ width: content.style.width, height: content.style.height }).toEqual(beforeIme);
      landscape = false;
      setWindowSize();
      fireEvent(window, new Event('resize'));
      await waitFor(() => {
        expect(overlay.dataset.displayMode).toBe(preference);
        const scale = Math.min(800 / sourceWidth, 1100 / sourceHeight);
        expect(Number.parseFloat(content.style.width)).toBeCloseTo(sourceWidth * scale);
        expect(Number.parseFloat(content.style.height)).toBeCloseTo(sourceHeight * scale);
      });
      expect(window.localStorage.getItem(preferenceKey)).toBe(preference);
      expect(startStream).toHaveBeenCalledTimes(1);
      expect(resizeTargetWindow.mock.calls.every((call) => call[1].event.kind === 'window-resize')).toBe(true);
    } finally {
      cleanup();
      rectSpy.mockRestore();
    }
  });

  it('lists an app group as one picker row and switches sibling windows inside the video surface', async () => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 });
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 844 });
    Object.defineProperty(window, 'visualViewport', {
      configurable: true,
      value: { width: 390, height: 844, addEventListener: vi.fn(), removeEventListener: vi.fn() },
    });
    const mainWindow = makeTarget('app-main', 'WeChat', 'app-window');
    const childWindow: RemoteWindowStreamTargetManifest = {
      ...makeTarget('app-child', 'WeChat Image', 'app-window'),
      videoTarget: {
        ...mainWindow.videoTarget,
        windowId: 'window-2',
        title: 'WeChat Image',
        windowBoundsTopLeftPx: { x: 120, y: 90, width: 320, height: 240 },
        cropRectTopLeftPx: { x: 120, y: 90, width: 320, height: 240 },
      },
    };
    const requestTargets = vi.fn(async () => ({
      requestId: 'rw-1',
      targets: [childWindow, mainWindow],
    }));
    render(<RemoteWindowOverlay activeSessionId="session-1" requestTargets={requestTargets} />);

    fireEvent.click(screen.getByRole('button', { name: '打开远程窗口' }));
    await waitFor(() => {
      expect(screen.getByTestId('remote-window-app-group-com-apple-TextEdit-123')).toBeTruthy();
    });

    const group = screen.getByTestId('remote-window-app-group-com-apple-TextEdit-123');
    expect(group.dataset.primaryTargetId).toBe('app-main');
    expect(screen.queryByTestId('remote-window-target-app-child')).toBeNull();
    fireEvent.click(group);
    expect(screen.queryByTestId('remote-window-picker')).toBeNull();
    expect(screen.queryByTestId('remote-window-video-window-switcher')).toBeNull();
    expect(screen.queryByTestId('remote-window-composite-strip')).toBeNull();
    const title = screen.getByTestId('remote-window-active-app-switch-button');
    expect(title.textContent).toContain('1/2');
    fireEvent.click(title);
    expect(screen.getByTestId('remote-window-active-app-switch-target-app-child').textContent).toContain('WeChat Image');
  });

  it('persists display orientation and quality controls, keeps the remote target untouched, and switches sibling windows', async () => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 });
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 844 });
    Object.defineProperty(window, 'visualViewport', {
      configurable: true,
      value: { width: 390, height: 844, addEventListener: vi.fn(), removeEventListener: vi.fn() },
    });
    const mainWindow = makeTarget('app-main', 'WeChat', 'app-window');
    const childWindow: RemoteWindowStreamTargetManifest = {
      ...makeTarget('app-child', 'WeChat Image', 'app-window'),
      videoTarget: {
        ...mainWindow.videoTarget,
        windowId: 'window-2',
        title: 'WeChat Image',
        windowBoundsTopLeftPx: { x: 120, y: 90, width: 320, height: 240 },
        cropRectTopLeftPx: { x: 120, y: 90, width: 320, height: 240 },
      },
    };
    const requestTargets = vi.fn(async () => ({
      requestId: 'rw-controls-integration',
      targets: [childWindow, mainWindow],
    }));
    const resizeTargetWindow = vi.fn((_sessionId: string, _payload: Omit<RemoteWindowInputEventPayload, 'requestId'>) => 'resize-controls');
    const startStream = vi.fn(async (_sessionId: string, _target: RemoteWindowStreamTargetManifest, streamId: string, _options: { videoProfile: { maxBitrateBps: number; maxFrameRateFps: number } }) => ({
      streamId,
      mediaStream: { id: streamId } as MediaStream,
    }));
    const updateFocus = vi.fn();

    render(
      <RemoteWindowOverlay
        activeSessionId="session-1"
        requestTargets={requestTargets}
        resizeTargetWindow={resizeTargetWindow}
        startStream={startStream}
        updateFocus={updateFocus}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: '打开远程窗口' }));
    fireEvent.click(await screen.findByTestId('remote-window-app-group-com-apple-TextEdit-123'));
    await screen.findByTestId('remote-window-video');

    const setFullscreenRects = () => {
      const overlay = screen.getByTestId('remote-window-locked-overlay');
      const toolbar = screen.getByTestId('remote-window-locked-toolbar');
      const surface = screen.getByTestId('remote-window-video-surface');
      Object.defineProperty(overlay, 'getBoundingClientRect', {
        configurable: true,
        value: () => ({ x: 0, y: 0, left: 0, top: 0, right: 1280, bottom: 800, width: 1280, height: 800, toJSON: () => ({}) }),
      });
      Object.defineProperty(toolbar, 'getBoundingClientRect', {
        configurable: true,
        value: () => ({ x: 0, y: 16, left: 0, top: 16, right: 1280, bottom: 100, width: 1280, height: 100, toJSON: () => ({}) }),
      });
      Object.defineProperty(surface, 'getBoundingClientRect', {
        configurable: true,
        value: () => ({ x: 0, y: 100, left: 0, top: 100, right: 1280, bottom: 800, width: 1280, height: 700, toJSON: () => ({}) }),
      });
    };
    setFullscreenRects();
    await flushRemoteWindowSurfaceLayout();
    // Entering fullscreen is a local projection change only: the retired
    // auto-resize back edge must never touch the remote target.
    expect(resizeTargetWindow).not.toHaveBeenCalled();

    fireEvent.click(getToolsActionByTestId('remote-window-more-toggle'));
    fireEvent.change(screen.getByTestId('remote-window-display-orientation-select'), { target: { value: 'landscape' } });
    await waitFor(() => {
      expect(window.localStorage.getItem('zterm:remote-window:display-orientation-v1')).toBe('landscape');
    });
    expect(resizeTargetWindow).not.toHaveBeenCalled();

    const content = screen.getByTestId('remote-window-video-content');
    await waitFor(() => {
      expect(Number.parseFloat(content.style.width || '0')).toBeCloseTo(1000, 1);
      expect(Number.parseFloat(content.style.height || '0')).toBeCloseTo(700, 1);
      expect(Number.parseFloat(content.style.left || '0')).toBeCloseTo(140, 1);
      expect(Number.parseFloat(content.style.top || '0')).toBeCloseTo(0, 1);
    });

    // Editing drafts does not persist; only Apply commits preference + cap + FPS
    // in one transaction and then dismisses the sheet.
    fireEvent.click(getToolsActionByTestId('remote-window-more-toggle'));
    fireEvent.change(screen.getByTestId('remote-window-video-preference-select'), { target: { value: 'quality' } });
    fireEvent.change(screen.getByTestId('remote-window-bitrate-cap-input'), { target: { value: '3' } });
    fireEvent.change(screen.getByTestId('remote-window-max-frame-rate-select'), { target: { value: '60' } });
    expect(window.localStorage.getItem('zterm:remote-window:quality-bitrate-multiplier-v1')).toBeNull();
    fireEvent.click(screen.getByTestId('remote-window-quality-apply'));
    expect(window.localStorage.getItem('zterm:remote-window-video-prefs:v1')).toContain('"maxBitrateCapMbps":3');
    expect(window.localStorage.getItem('zterm:remote-window-video-prefs:v1')).toContain('"maxFrameRateFps":60');

    fireEvent.click(screen.getByTestId('remote-window-active-app-switch-button'));
    fireEvent.click(screen.getByTestId('remote-window-active-app-switch-target-app-child'));
    await waitFor(() => expect(updateFocus).toHaveBeenCalledWith(
      'session-1',
      expect.any(String),
      childWindow,
      1,
    ));

    fireEvent.click(getLayoutActionByRole('退出串流'));
    fireEvent.click(screen.getByRole('button', { name: '打开远程窗口' }));
    fireEvent.click(await screen.findByTestId('remote-window-app-group-com-apple-TextEdit-123'));
    await waitFor(() => expect(startStream).toHaveBeenCalledTimes(2));
    expect(startStream.mock.calls[1]?.[3].videoProfile).toMatchObject({
      maxBitrateBps: 3_000_000,
      maxFrameRateFps: 60,
    });
  });

  it('keeps the per-preference baseline and 30 FPS default until Apply commits an explicit cap', async () => {
    const requestTargets = vi.fn(async () => ({
      requestId: 'rw-default-profile',
      targets: [makeTarget('app-default', 'TextEdit', 'app-window')],
    }));
    const startStream = vi.fn(async (_sessionId: string, _target: RemoteWindowStreamTargetManifest, streamId: string, _options: { videoProfile: { maxBitrateBps: number; maxFrameRateFps: number } }) => ({
      streamId,
      mediaStream: { id: streamId } as MediaStream,
    }));

    render(
      <RemoteWindowOverlay
        activeSessionId="session-default"
        requestTargets={requestTargets}
        startStream={startStream}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: '打开远程窗口' }));
    fireEvent.click(await screen.findByTestId('remote-window-target-app-default'));
    await waitFor(() => expect(startStream).toHaveBeenCalledTimes(1));

    expect(startStream.mock.calls[0]?.[3].videoProfile).toMatchObject({
      maxBitrateBps: 3_000_000,
      maxFrameRateFps: 60,
    });
    fireEvent.click(getToolsActionByTestId('remote-window-more-toggle'));
    const capInput = screen.getByTestId('remote-window-bitrate-cap-input') as HTMLInputElement;
    expect(capInput.value).toBe('');
    fireEvent.change(capInput, { target: { value: '1' } });
    expect(window.localStorage.getItem('zterm:remote-window-video-quality-caps-v1')).toContain('1');

    // Clearing the field commits "default budget" instead of an invalid 0.
    fireEvent.change(screen.getByTestId('remote-window-bitrate-cap-input'), { target: { value: '' } });
    const rawCap = JSON.parse(window.localStorage.getItem('zterm:remote-window-video-quality-caps-v1') || '{}') as {
      byTarget?: Record<string, unknown>;
    };
    expect(rawCap.byTarget).toEqual({});
  });

  it('reports the committed Mbps cap to the live quality request and the next start profile', async () => {
    const requestTargets = vi.fn(async () => ({
      requestId: 'rw-bitrate-live',
      targets: [makeTarget('app-bitrate', 'TextEdit', 'app-window')],
    }));
    const startStream = vi.fn(async (_sessionId: string, _target: RemoteWindowStreamTargetManifest, streamId: string, _options: { videoProfile: { maxBitrateBps: number } }) => ({
      streamId,
      mediaStream: { id: streamId } as MediaStream,
    }));
    const updateStreamQuality = createAppliedQualityMock();
    const capabilityStatus = createCapabilityStatusChannel();

    render(
      <RemoteWindowOverlay
        activeSessionId="session-bitrate"
        requestTargets={requestTargets}
        startStream={startStream}
        updateStreamQuality={updateStreamQuality}
        onRemoteWindowMessage={capabilityStatus.onRemoteWindowMessage}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: '打开远程窗口' }));
    fireEvent.click(await screen.findByTestId('remote-window-target-app-bitrate'));
    await screen.findByTestId('remote-window-video');
    capabilityStatus.publishCapabilityStatus(startStream.mock.calls[0]![2] as string);
    await waitFor(() => expect(updateStreamQuality).toHaveBeenCalled());
    // The first/active stream owns quality: the request must bind to the exact
    // started stream id instead of waiting for a focus ref to catch up.
    expect(updateStreamQuality.mock.calls.at(-1)![1].streamId).toBe(startStream.mock.calls[0]![2]);
    const autoQualityBitrate = updateStreamQuality.mock.calls.at(-1)![1].videoProfile.maxBitrateBps;
    expect(autoQualityBitrate).toBe(3_000_000);

    fireEvent.click(getToolsActionByTestId('remote-window-more-toggle'));
    fireEvent.change(screen.getByTestId('remote-window-bitrate-cap-input'), { target: { value: '1.5' } });
    await waitFor(() => {
      expect(updateStreamQuality.mock.calls.at(-1)![1].videoProfile.maxBitrateBps).toBe(1_500_000);
    });

    fireEvent.change(screen.getByTestId('remote-window-bitrate-cap-input'), { target: { value: '' } });
    await waitFor(() => {
      expect(updateStreamQuality.mock.calls.at(-1)![1].videoProfile.maxBitrateBps).toBe(3_000_000);
    });

    // Commit a quality preference with a 5 Mbps cap, then restart: the next
    // start profile must carry the explicit cap into the daemon request.
    fireEvent.change(screen.getByTestId('remote-window-video-preference-select'), { target: { value: 'quality' } });
    fireEvent.change(screen.getByTestId('remote-window-bitrate-cap-input'), { target: { value: '5' } });
    fireEvent.click(getLayoutActionByRole('退出串流'));
    fireEvent.click(screen.getByRole('button', { name: '打开远程窗口' }));
    fireEvent.click(await screen.findByTestId('remote-window-target-app-bitrate'));
    await waitFor(() => expect(startStream).toHaveBeenCalledTimes(2));
    expect(startStream.mock.calls[1]?.[3].videoProfile).toMatchObject({ maxBitrateBps: 5_000_000 });
  });

  it('keeps the acknowledged profile visible while showing a typed unsupported rejection', async () => {
    const requestTargets = vi.fn(async () => ({
      requestId: 'rw-unsupported',
      targets: [makeTarget('app-unsupported', 'TextEdit', 'app-window')],
    }));
    const startStream = vi.fn(async (_sessionId: string, _target: RemoteWindowStreamTargetManifest, streamId: string, _options: { videoProfile: { maxBitrateBps: number } }) => ({
      streamId,
      mediaStream: { id: streamId } as MediaStream,
    }));
    const updateStreamQuality = vi.fn<Parameters<RemoteWindowQualityUpdater>, ReturnType<RemoteWindowQualityUpdater>>()
      .mockImplementationOnce(async (_sessionId, payload) => ({
        requestId: `quality-${payload.revision}`,
        streamId: payload.streamId,
        streamGroupId: payload.streamGroupId,
        mediaPlan: 'single-focus' as const,
        mediaPlanVersion: 1 as const,
        revision: payload.revision,
        targetId: payload.targetId,
        status: 'applied' as const,
        requestedVideoProfile: payload.videoProfile,
        appliedVideoProfile: payload.videoProfile,
      }))
      .mockImplementationOnce(async (_sessionId, payload) => ({
        requestId: `quality-${payload.revision}`,
        streamId: payload.streamId,
        streamGroupId: payload.streamGroupId,
        mediaPlan: 'single-focus' as const,
        mediaPlanVersion: 1 as const,
        revision: payload.revision,
        targetId: payload.targetId,
        status: 'rejected' as const,
        requestedVideoProfile: payload.videoProfile,
        appliedVideoProfile: undefined,
        error: { code: 'remote_window_stream_quality_unsupported', message: 'sender has no encodings' },
      }));
    const capabilityStatus = createCapabilityStatusChannel();

    render(
      <RemoteWindowOverlay
        activeSessionId="session-unsupported"
        requestTargets={requestTargets}
        startStream={startStream}
        updateStreamQuality={updateStreamQuality}
        onRemoteWindowMessage={capabilityStatus.onRemoteWindowMessage}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: '打开远程窗口' }));
    fireEvent.click(await screen.findByTestId('remote-window-target-app-unsupported'));
    await screen.findByTestId('remote-window-video');
    capabilityStatus.publishCapabilityStatus(startStream.mock.calls[0]![2] as string);
    await waitFor(() => expect(updateStreamQuality).toHaveBeenCalledTimes(1));
    await waitFor(() => {
      expect(screen.getByTestId('remote-window-toolbar-status').textContent).toContain('已确认');
    });

    fireEvent.click(getToolsActionByTestId('remote-window-more-toggle'));
    fireEvent.change(screen.getByTestId('remote-window-video-preference-select'), { target: { value: 'smooth' } });
    fireEvent.click(screen.getByTestId('remote-window-quality-apply'));
    await waitFor(() => expect(updateStreamQuality).toHaveBeenCalledTimes(2));
    await waitFor(() => {
      const status = screen.getByTestId('remote-window-toolbar-status').textContent || '';
      expect(status).toContain('unsupported');
      expect(status).toContain('sender has no encodings');
      expect(status).toContain('已确认');
    });
  });

  it('opens an active app-title switch list and switches to another target without reopening the picker', async () => {
    const mediaStream = { id: 'media-stream-1' } as MediaStream;
    const appOne = makeTarget('app-1', 'TextEdit', 'app-window');
    const appTwo = {
      ...makeTarget('app-2', 'Safari', 'app-window'),
      videoTarget: {
        ...makeTarget('app-2', 'Safari', 'app-window').videoTarget,
        appBundleId: 'com.apple.Safari',
        pid: 456,
        windowId: 'window-2',
      },
    };
    const requestTargets = vi.fn(async () => ({
      requestId: 'rw-1',
      targets: [appOne, appTwo],
    }));
    const startStream = vi.fn(async (_sessionId: string, _target: RemoteWindowStreamTargetManifest, streamId: string) => ({
      streamId,
      mediaStream,
    }));
    const stopStream = vi.fn();

    render(
      <RemoteWindowOverlay
        activeSessionId="session-1"
        requestTargets={requestTargets}
        startStream={startStream}
        stopStream={stopStream}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: '打开远程窗口' }));
    fireEvent.click(await screen.findByTestId('remote-window-target-app-1'));
    const firstVideo = await screen.findByTestId('remote-window-video');
    await revealVideoThroughBoundPlayback(firstVideo);
    expect(screen.getByTestId('remote-window-video-wallpaper').style.opacity).toBe('0');

    fireEvent.click(screen.getByTestId('remote-window-active-app-switch-button'));

    expect(screen.getByTestId('remote-window-active-app-switch-list')).toBeTruthy();
    expect(screen.getByTestId('remote-window-active-app-switch-target-app-1').getAttribute('aria-current')).toBe('true');

    fireEvent.click(screen.getByTestId('remote-window-active-app-switch-target-app-2'));

    await waitFor(() => {
      expect(stopStream).toHaveBeenCalledWith('session-1', expect.stringMatching(/^rw-stream-/));
      expect(startStream).toHaveBeenCalledTimes(2);
      expect(startStream.mock.calls[1]?.[1]).toMatchObject({ streamTargetId: 'app-2' });
    });
    expect(screen.queryByTestId('remote-window-active-app-switch-list')).toBeNull();
    expect(screen.getByTestId('remote-window-active-app-switch-button').textContent).toContain('Safari');
    expect(screen.getByTestId('remote-window-video-wallpaper')).toBeTruthy();
    expect((screen.getByTestId('remote-window-video') as HTMLVideoElement).style.visibility).toBe('visible');
  });

  it('keeps the same video element when the stream id changes (no remount, srcObject swap on one element)', async () => {
    const mediaStream = { id: 'media-stream-1' } as MediaStream;
    const appOne = makeTarget('app-1', 'TextEdit', 'app-window');
    const appTwo = {
      ...makeTarget('app-2', 'Safari', 'app-window'),
      videoTarget: {
        ...makeTarget('app-2', 'Safari', 'app-window').videoTarget,
        appBundleId: 'com.apple.Safari',
        pid: 456,
        windowId: 'window-2',
      },
    };
    const requestTargets = vi.fn(async () => ({
      requestId: 'rw-1',
      targets: [appOne, appTwo],
    }));
    const startStream = vi.fn(async (_sessionId: string, _target: RemoteWindowStreamTargetManifest, streamId: string) => ({
      streamId,
      mediaStream,
    }));

    render(
      <RemoteWindowOverlay
        activeSessionId="session-1"
        requestTargets={requestTargets}
        startStream={startStream}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: '打开远程窗口' }));
    fireEvent.click(await screen.findByTestId('remote-window-target-app-1'));
    const firstVideo = await screen.findByTestId('remote-window-video');
    await revealVideoThroughBoundPlayback(firstVideo);

    // 切换到 sibling 目标：streamId 变化但 video 元素必须保持同一实例，
    // 仅 srcObject 替换（Android WebView 对重建元素绑 WebRTC 流只渲染首帧会冻结）
    fireEvent.click(screen.getByTestId('remote-window-active-app-switch-button'));
    fireEvent.click(await screen.findByTestId('remote-window-active-app-switch-target-app-2'));

    await waitFor(() => {
      expect(startStream.mock.calls.length).toBeGreaterThanOrEqual(2);
      expect(screen.getByTestId('remote-window-video')).toBe(firstVideo);
    });
  });

  it('surfaces old stream cleanup failure after a committed handoff', async () => {
    const mediaStream = { id: 'media-stream-1' } as MediaStream;
    const appOne = makeTarget('app-1', 'TextEdit', 'app-window');
    const appTwo = {
      ...makeTarget('app-2', 'Safari', 'app-window'),
      videoTarget: {
        ...makeTarget('app-2', 'Safari', 'app-window').videoTarget,
        appBundleId: 'com.apple.Safari',
        pid: 456,
        windowId: 'window-2',
      },
    };
    const requestTargets = vi.fn(async () => ({
      requestId: 'rw-1',
      targets: [appOne, appTwo],
    }));
    const startStream = vi.fn(async (_sessionId: string, _target: RemoteWindowStreamTargetManifest, streamId: string) => ({
      streamId,
      mediaStream,
    }));
    const stopStream = vi.fn(async () => {
      throw new Error('stop failed');
    });

    render(
      <RemoteWindowOverlay
        activeSessionId="session-1"
        requestTargets={requestTargets}
        startStream={startStream}
        stopStream={stopStream}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: '打开远程窗口' }));
    fireEvent.click(await screen.findByTestId('remote-window-target-app-1'));
    await screen.findByTestId('remote-window-video');
    fireEvent.click(screen.getByTestId('remote-window-active-app-switch-button'));
    fireEvent.click(screen.getByTestId('remote-window-active-app-switch-target-app-2'));

    await waitFor(() => {
      expect(screen.getByTestId('remote-window-active-app-switch-button').textContent).toContain('Safari');
      expect(screen.getByTestId('remote-window-stream-cleanup-error').textContent).toContain('stop failed');
    });
    expect(screen.queryByTestId('remote-window-stream-error')).toBeNull();
  });

  it('routes deck previews and numbered choices by ID without forwarding remote input', async () => {
    const targets = ['a', 'b', 'c', 'd', 'e'].map(id => {
      const target = makeTarget(id, 'Same title', 'app-window');
      target.videoTarget.windowId = 'native-' + id;
      return target;
    });
    const updateFocus = vi.fn();
    const sendInput = vi.fn();
    const startStream = vi.fn(async (_session: string, _target: RemoteWindowStreamTargetManifest, streamId: string) =>
      ({ streamId, mediaStream: { id: 'deck' } as MediaStream }));
    let publish: (event: any) => void = () => {};
    render(<RemoteWindowOverlay activeSessionId="deck" requestTargets={async () => ({ requestId: 'deck', targets })}
      onRemoteWindowMessage={handler => { publish = handler; return () => {}; }}
      startStream={startStream} updateFocus={updateFocus} sendInput={sendInput} />);
    fireEvent.click(screen.getByRole('button', { name: '打开远程窗口' }));
    fireEvent.click(await screen.findByTestId('remote-window-app-group-com-apple-TextEdit-123'));
    await screen.findByTestId('remote-window-video');
    expect(screen.queryByTestId('remote-window-deck-network')).toBeNull();
    act(() => writeRemoteWindowNetworkHudOpen(true));
    expect(screen.getByTestId('remote-window-network-hud')).toBeTruthy();
    fireEvent.click(screen.getByTestId('remote-window-network-hud-close'));
    expect(screen.queryByTestId('remote-window-network-hud')).toBeNull();
    const right = screen.getByTestId('remote-window-deck-right');
    fireEvent.pointerDown(right, { pointerId: 7 });
    fireEvent.pointerUp(right, { pointerId: 7 });
    fireEvent.click(right);
    expect(updateFocus).toHaveBeenCalledWith('deck', startStream.mock.calls[0][2], targets[1], 1);
    fireEvent.click(screen.getByTestId('remote-window-deck-count'));
    fireEvent.click(screen.getByTestId('remote-window-deck-choice-e'));
    expect(updateFocus).toHaveBeenLastCalledWith('deck', startStream.mock.calls[0][2], targets[4], 2);
    const ready = (targetId: string, revision: number) => act(() => publish({
      type: 'remote-window-stream-focus-result',
      payload: { targetId, revision, streamId: startStream.mock.calls[0][2], phase: 'ready' },
    }));
    ready('b', 1);
    expect(screen.getByTestId('remote-window-deck-count').textContent).toBe('1/5');
    ready('e', 2);
    expect(screen.getByTestId('remote-window-deck-count').textContent).toBe('5/5');
    expect(screen.getByTestId('remote-window-deck-right').textContent).toContain('1 ·');
    expect(screen.getByTestId('remote-window-deck-left').textContent).toContain('4 ·');
    expect(screen.getByTestId('remote-window-deck-bottom').textContent).toContain('2 ·');
    expect(screen.queryByTestId('remote-window-composite-strip')).toBeNull();
    expect(startStream).toHaveBeenCalledTimes(1);
    expect(sendInput).not.toHaveBeenCalled();
  });

  it.each(['delayed-ready', 'catalog-removed-origin', 'retry-accepted'])('keeps input bound to confirmed focus during %s', async scenario => {
    const a = makeTarget('a', 'Alpha', 'app-window');
    const b = makeTarget('b', 'Beta', 'app-window');
    b.videoTarget.windowId = 'window-2';
    const catalog = { requestId: 'deck', targets: [a, b] };
    let refresh!: (payload: typeof catalog) => void;
    const snapshot = new Promise<typeof catalog>(resolve => { refresh = resolve; });
    const requestTargets = vi.fn().mockResolvedValueOnce(catalog).mockResolvedValueOnce(catalog).mockReturnValue(snapshot);
    const updateFocus = vi.fn();
    const sendInput = vi.fn();
    const input = vi.fn();
    let publish!: (event: any) => void;
    render(<RemoteWindowOverlay activeSessionId="deck" requestTargets={requestTargets}
      onRemoteWindowMessage={handler => { publish = handler; return () => {}; }}
      startStream={async (_, __, streamId) => ({ streamId, mediaStream: { id: 'deck' } as MediaStream })}
      updateFocus={updateFocus} sendInput={sendInput} onInputContextChange={input} />);
    fireEvent.click(screen.getByRole('button', { name: '打开远程窗口' }));
    fireEvent.click(await screen.findByTestId('remote-window-app-group-com-apple-TextEdit-123'));
    await screen.findByTestId('remote-window-video');
    expect(input.mock.calls.at(-1)?.[0]?.targetId).toBe('a');
    vi.useFakeTimers();
    try {
      fireEvent.click(screen.getByTestId('remote-window-deck-right'));
      const [, streamId, target, revision] = updateFocus.mock.calls[0];
      expect(target.streamTargetId).toBe('b');
      const reply = (phase: string, request = revision) => act(() => publish({ type: 'remote-window-stream-focus-result',
        payload: { revision: request, targetId: 'b', streamId, phase } }));
      reply('accepted');
      if (scenario !== 'catalog-removed-origin') await act(() => vi.advanceTimersByTimeAsync(3_500));
      else {
        await act(async () => { refresh({ ...catalog, targets: [b] }); await snapshot; });
        expect(screen.queryByTestId('remote-window-deck-count')).toBeNull();
      }
      const surface = screen.getByTestId('remote-window-video-surface');
      fireEvent.keyDown(surface, { key: 'a', code: 'KeyA' });
      const pendingInput = input.mock.calls.at(-1)?.[0];
      if (scenario === 'retry-accepted') {
        fireEvent.click(screen.getByRole('button', { name: '等待窗口确认，重试' }));
        expect(updateFocus.mock.calls[1]?.[3]).toBe(revision + 1);
        await act(() => vi.advanceTimersByTimeAsync(3_500));
        fireEvent.keyDown(surface, { key: 'x', code: 'KeyX' });
        expect(input.mock.calls.at(-1)?.[0]).toBeNull();
        expect(sendInput).not.toHaveBeenCalled();
      }
      reply('ready');
      if (scenario === 'retry-accepted') {
        expect(input.mock.calls.at(-1)?.[0]).toBeNull();
        reply('ready', revision + 1);
      }
      expect(input.mock.calls.at(-1)?.[0]?.targetId).toBe('b');
      expect(pendingInput).toBeNull();
      expect(sendInput).not.toHaveBeenCalled();
      fireEvent.keyDown(surface, { key: 'b', code: 'KeyB' });
      expect(sendInput.mock.calls.at(-1)?.[1]?.targetId).toBe('b');
    } finally { vi.useRealTimers(); }
  });

  it('switches sibling windows through the existing focus stream', async () => {
    const mediaStream = { id: 'media-stream-1' } as MediaStream;
    const mainWindow = makeTarget('app-main', 'WeChat', 'app-window');
    const childWindow = {
      ...makeTarget('app-child', 'WeChat Image', 'app-window'),
      videoTarget: { ...mainWindow.videoTarget, windowId: 'window-2', title: 'WeChat Image' },
    };
    const requestTargets = vi.fn(async () => ({ requestId: 'rw-1', targets: [mainWindow, childWindow] }));
    const startStream = vi.fn(async (_sessionId: string, _target: RemoteWindowStreamTargetManifest, streamId: string) => ({ streamId, mediaStream }));
    const updateFocus = vi.fn();

    render(
      <RemoteWindowOverlay
        activeSessionId="session-1"
        requestTargets={requestTargets}
        startStream={startStream}
        updateFocus={updateFocus}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: '打开远程窗口' }));
    fireEvent.click(await screen.findByTestId('remote-window-app-group-com-apple-TextEdit-123'));
    await screen.findByTestId('remote-window-video');
    const focusStreamId = startStream.mock.calls[0]?.[2] as string;
    expect(updateFocus).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId('remote-window-active-app-switch-button'));
    fireEvent.click(screen.getByTestId('remote-window-active-app-switch-target-app-child'));
    await waitFor(() => expect(updateFocus).toHaveBeenCalledTimes(1));
    expect(startStream).toHaveBeenCalledTimes(1);
    expect(updateFocus).toHaveBeenNthCalledWith(1, 'session-1', focusStreamId, childWindow, 1);
  });

  it('reads the daemon-owned active stream snapshot and does not poll the catalog', async () => {
    vi.useFakeTimers();
    const mediaStream = { id: 'media-stream-1' } as MediaStream;
    const target = makeTarget('app-main', 'WeChat', 'app-window');
    const requestTargets = vi.fn(async () => ({ requestId: 'rw-1', targets: [target] }));
    const startStream = vi.fn(async (_sessionId: string, _target: RemoteWindowStreamTargetManifest, streamId: string) => ({
      streamId,
      mediaStream,
    }));

    render(
      <RemoteWindowOverlay
        activeSessionId="session-1"
        requestTargets={requestTargets}
        startStream={startStream}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: '打开远程窗口' }));
    await act(async () => {
      await Promise.resolve();
    });
    fireEvent.click(screen.getByTestId('remote-window-target-app-main'));
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(requestTargets).toHaveBeenCalledWith('session-1');
    expect(requestTargets).toHaveBeenCalledTimes(3);
    expect(screen.queryByTestId('remote-window-video-window-option-app-child')).toBeNull();

    await act(async () => {
      vi.advanceTimersByTime(4_000);
      await Promise.resolve();
    });
    expect(requestTargets).toHaveBeenCalledTimes(3);

    await act(async () => {
      vi.advanceTimersByTime(1_000);
      await Promise.resolve();
    });

    expect(requestTargets).toHaveBeenCalledTimes(3);
    vi.useRealTimers();
  });

  it('fails the picker locally when the daemon catalog promise never settles', async () => {
    vi.useFakeTimers();
    const requestTargets = vi.fn(() => new Promise<never>(() => undefined));

    render(<RemoteWindowOverlay activeSessionId="session-1" requestTargets={requestTargets} />);

    fireEvent.click(screen.getByRole('button', { name: '打开远程窗口' }));
    expect(screen.getByTestId('remote-window-picker-loading')).toBeTruthy();

    await act(async () => {
      vi.advanceTimersByTime(20_000);
    });

    expect(screen.queryByTestId('remote-window-picker-loading')).toBeNull();
    expect(screen.getByTestId('remote-window-picker-error').textContent).toContain('远程窗口列表读取超时');
  });

  it('always closes the overlay when the picker × fires (no stuck phase, even with stale error)', async () => {
    // bug 1129e6e: × must always reach handleClose, including pickerOpen +
    // errorMessage (catalog channel=closed) or targetEnumerating.
    const requestTargets = vi.fn(async () => ({
      requestId: 'rw-picker-close',
      targets: [],
      errors: [{ requestId: 'rw-picker-close', code: 'channel-closed', message: 'requires an open daemon connection (socket=missing, target=daemon=mac-studio, channel=closed)' }],
    }));
    render(
      <RemoteWindowOverlay
        activeSessionId="session-picker-close"
        requestTargets={requestTargets}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: '打开远程窗口' }));
    await waitFor(() => {
      expect(screen.queryByTestId('remote-window-connecting-overlay')).not.toBeNull();
    });
    fireEvent.click(screen.getByRole('button', { name: '关闭远程窗口选择' }));
    expect(screen.queryByTestId('remote-window-connecting-overlay')).toBeNull();
  });

  it('reopens the remote-window picker from the cached catalog without a blank loading panel', async () => {
    const requestTargets = vi.fn(async () => ({
      requestId: 'rw-1',
      targets: [makeTarget('app-1', 'TextEdit', 'app-window')],
    }));

    render(<RemoteWindowOverlay activeSessionId="session-1" requestTargets={requestTargets} />);

    fireEvent.click(screen.getByRole('button', { name: '打开远程窗口' }));
    await screen.findByTestId('remote-window-target-app-1');
    fireEvent.click(screen.getByRole('button', { name: '关闭远程窗口选择' }));
    fireEvent.click(screen.getByRole('button', { name: '打开远程窗口' }));

    expect(screen.queryByTestId('remote-window-picker-loading')).toBeNull();
    expect(screen.getByTestId('remote-window-target-app-1')).toBeTruthy();
    // The reopen re-reads the daemon snapshot while the cached rows stay visible.
    expect(requestTargets).toHaveBeenCalledTimes(2);
  });

  it('keeps cached target rows visible while an explicit catalog refresh runs', async () => {
    let resolveRefresh: ((payload: { requestId: string; targets: RemoteWindowStreamTargetManifest[] }) => void) | null = null;
    const requestTargets = vi.fn()
      .mockResolvedValueOnce({
        requestId: 'rw-1',
        targets: [makeTarget('app-1', 'TextEdit', 'app-window')],
      })
      .mockImplementationOnce(() => new Promise((resolve) => {
        resolveRefresh = resolve;
      }));

    render(<RemoteWindowOverlay activeSessionId="session-1" requestTargets={requestTargets} />);

    fireEvent.click(screen.getByRole('button', { name: '打开远程窗口' }));
    await screen.findByTestId('remote-window-target-app-1');
    fireEvent.click(screen.getByRole('button', { name: '刷新远程窗口列表' }));

    expect(requestTargets).toHaveBeenLastCalledWith('session-1');
    expect(screen.queryByTestId('remote-window-picker-loading')).toBeNull();
    expect(screen.getByTestId('remote-window-target-app-1')).toBeTruthy();
    expect(screen.getByText(/更新中/)).toBeTruthy();

    await act(async () => {
      resolveRefresh?.({
        requestId: 'rw-2',
        targets: [makeTarget('app-2', 'Safari', 'app-window')],
      });
    });

    await screen.findByTestId('remote-window-target-app-2');
    expect(screen.queryByTestId('remote-window-target-app-1')).toBeNull();
  });

  it('selects a target, expands to fullscreen, shrinks on Back, and closes explicitly', async () => {
    const requestTargets = vi.fn(async () => ({
      requestId: 'rw-1',
      targets: [makeTarget('pane-1', 'zterm pane', 'iterm2-pane')],
    }));

    render(<RemoteWindowOverlay activeSessionId="session-1" requestTargets={requestTargets} />);

    fireEvent.click(screen.getByRole('button', { name: '打开远程窗口' }));
    await expandItermPaneGroup();
    fireEvent.click(screen.getByTestId('remote-window-target-pane-1'));
    clickLayoutAction('打开浮窗');

    const overlay = screen.getByTestId('remote-window-locked-overlay');
    expect(overlay.getAttribute('data-mode')).toBe('floating');
    expect(screen.queryByTestId('remote-window-stage-status')).toBeNull();
    const wallpaper = screen.getByTestId('remote-window-video-wallpaper');
    expect(wallpaper.textContent).not.toContain('ZTERM');
    expect(screen.getByTestId('remote-window-video-wallpaper-logo')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '关闭浮窗' }));
    await waitFor(() => {
      expect(screen.getByTestId('remote-window-locked-overlay').getAttribute('data-mode')).toBe('fullscreen');
    });
    expect(backListeners.length).toBe(1);

    backListeners[0]?.();
    await waitFor(() => {
      expect(screen.getByTestId('remote-window-locked-overlay').getAttribute('data-mode')).toBe('floating');
    });

    fireEvent.click(getLayoutActionByRole('退出串流'));
    await waitFor(() => {
      expect(screen.queryByTestId('remote-window-locked-overlay')).toBeNull();
      expect(screen.getByRole('button', { name: '打开远程窗口' })).toBeTruthy();
    });
  });

  it('starts a stream after selecting a target, renders only the receiver media stream, and stops on close', async () => {
    const mediaStream = { id: 'media-stream-1' } as MediaStream;
    const requestTargets = vi.fn(async () => ({
      requestId: 'rw-1',
      targets: [makeTarget('pane-1', 'zterm pane', 'iterm2-pane')],
    }));
    const startStream = vi.fn(async (_sessionId: string, _target: RemoteWindowStreamTargetManifest, streamId: string) => ({
      streamId,
      mediaStream,
    }));
    const stopStream = vi.fn();

    render(
      <RemoteWindowOverlay
        activeSessionId="session-1"
        requestTargets={requestTargets}
        startStream={startStream}
        stopStream={stopStream}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: '打开远程窗口' }));
    await expandItermPaneGroup();
    fireEvent.click(screen.getByTestId('remote-window-target-pane-1'));

    await waitFor(() => {
      expect(startStream).toHaveBeenCalledWith('session-1', expect.objectContaining({
        streamTargetId: 'pane-1',
      }), expect.stringMatching(/^rw-stream-/), expect.objectContaining({
        purpose: 'focus',
      }));
    });
    await waitFor(() => {
      const video = screen.getByTestId('remote-window-video') as HTMLVideoElement;
      expect(video.srcObject).toBe(mediaStream);
      expect(video.style.pointerEvents).toBe('none');
    });
    // Attached receiver without a frame stays visually quiet during the
    // reconnect-copy grace period; the stage status appears only after the delay.
    expect(screen.queryByTestId('remote-window-stage-status')).toBeNull();

    fireEvent.click(getLayoutActionByRole('退出串流'));
    await waitFor(() => {
      expect(stopStream).toHaveBeenCalledWith('session-1', expect.stringMatching(/^rw-stream-/));
      expect(screen.queryByTestId('remote-window-video')).toBeNull();
    });
  });

  it('does not invoke commitDecodedFrame as a React setState updater after stream start', async () => {
    const mediaStream = { id: 'media-stream-commit' } as MediaStream;
    const commitDecodedFrame = vi.fn((commit: { frameId: number }) => {
      if (commit == null) {
        throw new TypeError("Cannot read properties of null (reading 'frameId')");
      }
      return Number.isFinite(commit.frameId);
    });
    const requestTargets = vi.fn(async () => ({
      requestId: 'rw-commit-updater',
      targets: [makeTarget('app-commit-updater', 'TextEdit', 'app-window')],
    }));
    const startStream = vi.fn(async (_sessionId: string, _target: RemoteWindowStreamTargetManifest, streamId: string) => ({
      streamId,
      mediaStream,
      commitDecodedFrame,
      bindings: [{
        lane: 'focus' as const,
        mediaStream,
        streamId,
        mediaPlanVersion: 2,
        mediaEpoch: 0,
        trackId: 'track-focus',
      }],
    }));

    render(
      <RemoteWindowOverlay
        activeSessionId="session-1"
        requestTargets={requestTargets}
        startStream={startStream}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: '打开远程窗口' }));
    fireEvent.click(await screen.findByTestId('remote-window-target-app-commit-updater'));

    await waitFor(() => {
      const video = screen.getByTestId('remote-window-video') as HTMLVideoElement;
      expect(video.srcObject).toBe(mediaStream);
    });
    expect(screen.queryByText('页面加载失败')).toBeNull();
    expect(commitDecodedFrame).not.toHaveBeenCalledWith(null);
    expect(commitDecodedFrame.mock.calls.every((call) => call[0] != null)).toBe(true);
  });

  it.each([true, false])('records the first decoded frame with prior capture notification = %s', async (captureNotified) => {
    // Controller-level regression for the stage contract. The daemon can send
    // capture-started before the startStream response resolves; the resolved
    // response re-begins the same stream before attaching the receiver. That
    // second begin must not reset awaiting-first-frame, otherwise the single
    // first-decoded-frame callback is ignored and the UI stays on "receiving".
    const focusTrack = { id: 'track-capture-before-resolve', kind: 'video', readyState: 'live', muted: false };
    const mediaStream = {
      id: 'media-stream-capture-before-resolve',
      getTracks: () => [focusTrack],
      getVideoTracks: () => [focusTrack],
    } as unknown as MediaStream;
    const startResponse = createDeferred<{ streamId: string; mediaStream: MediaStream }>();
    const onStreamPlaying = vi.fn();
    const requestTargets = vi.fn(async () => ({
      requestId: 'rw-capture-before-resolve',
      targets: [makeTarget('app-capture-before-resolve', 'TextEdit', 'app-window')],
    }));
    const startStream = vi.fn((_sessionId: string, _target: RemoteWindowStreamTargetManifest, streamId: string) => (
      startResponse.promise.then(() => ({
        streamId,
        mediaStream,
        bindings: [{
          lane: 'focus' as const,
          mediaStream,
          streamId,
          mediaPlanVersion: 2 as const,
          mediaEpoch: 0,
          trackId: focusTrack.id,
        }],
      }))
    ));
    const stopStream = vi.fn();
    const statusChannel = createCapabilityStatusChannel();
    const frameCallbacks: Array<{ video: HTMLVideoElement; callback: VideoFrameRequestCallback }> = [];
    vi.mocked(HTMLVideoElement.prototype.requestVideoFrameCallback).mockImplementation(function (this: HTMLVideoElement, callback) {
      frameCallbacks.push({ video: this, callback });
      return frameCallbacks.length;
    });
    const drawImage = vi.fn();
    const getContextSpy = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      drawImage,
    } as unknown as CanvasRenderingContext2D);

    try {
      render(
        <RemoteWindowOverlay
          activeSessionId="session-capture-before-resolve"
          onStreamPlaying={onStreamPlaying}
          requestTargets={requestTargets}
          startStream={startStream}
          stopStream={stopStream}
          onRemoteWindowMessage={statusChannel.onRemoteWindowMessage}
        />,
      );
      fireEvent.click(screen.getByRole('button', { name: '打开远程窗口' }));
      fireEvent.click(await screen.findByTestId('remote-window-target-app-capture-before-resolve'));
      await waitFor(() => expect(startStream).toHaveBeenCalledTimes(1));

      // The promise is still pending: the daemon capture-started already arrived.
      const streamId = startStream.mock.calls[0]![2];
      if (captureNotified) statusChannel.publishCaptureStarted(streamId);

      // Resolve the start response: the second begin + attach must preserve
      // awaiting-first-frame, not reset it.
      await act(async () => {
        startResponse.resolve({ streamId, mediaStream });
      });
      const video = await screen.findByTestId('remote-window-video') as HTMLVideoElement;
      expect(video.srcObject).toBe(mediaStream);
      expect(screen.queryByTestId('remote-window-stage-status')).toBeNull();
      Object.defineProperties(video, {
        readyState: { configurable: true, value: 4 },
        videoWidth: { configurable: true, value: 800 },
        videoHeight: { configurable: true, value: 600 },
      });

      expect(onStreamPlaying).not.toHaveBeenCalled();
      // The single decoded-frame callback is the wire-truth event that closes the
      // stage; it must reach streaming even though the second setup ran.
      await waitFor(() => expect(frameCallbacks.some((frame) => frame.video === video)).toBe(true));
      await act(async () => {
        frameCallbacks.filter((frame) => frame.video === video).forEach((frame) => {
          frame.callback(0, { presentedFrames: 1 } as VideoFrameCallbackMetadata);
        });
      });
      // First decoded frame reaches the streaming stage through the controller.
      // `applyRemoteWindowFirstDecodedFrame` only transitions from
      // awaiting-first-frame. The stage chip disappears once playback reveals
      // (`videoHasPlayed`), and the More panel streamStatusText reports "已连接".
      fireEvent.click(getToolsActionByTestId('remote-window-more-toggle'));
      await waitFor(() => {
        expect(screen.queryByTestId('remote-window-stage-status')).toBeNull();
        expect(screen.getByTestId('remote-window-user-stream-status').textContent)
          .toContain('串流：已连接');
      });
      expect(stopStream).not.toHaveBeenCalled();
      expect(onStreamPlaying.mock.calls).toEqual([['session-capture-before-resolve',
        expect.objectContaining({ streamTargetId: 'app-capture-before-resolve' })]]);
    } finally {
      getContextSpy.mockRestore();
    }
  });

  it('stops the stream and reports unsupported decoded-frame projection', async () => {
    Reflect.deleteProperty(HTMLVideoElement.prototype, 'requestVideoFrameCallback');
    Reflect.deleteProperty(HTMLVideoElement.prototype, 'cancelVideoFrameCallback');
    const focusTrack = { id: 'focus-track-no-frame-callback', kind: 'video', readyState: 'live', muted: false };
    const mediaStream = {
      id: 'media-stream-no-frame-callback',
      getTracks: () => [focusTrack],
      getVideoTracks: () => [focusTrack],
    } as unknown as MediaStream;
    const requestTargets = vi.fn(async () => ({
      requestId: 'rw-no-frame-callback',
      targets: [makeTarget('pane-no-frame-callback', 'zterm pane', 'iterm2-pane')],
    }));
    const startStream = vi.fn(async (_sessionId: string, _target: RemoteWindowStreamTargetManifest, streamId: string) => ({
      streamId,
      mediaStream,
      bindings: [{
        lane: 'focus' as const,
        mediaStream,
        streamId,
        mediaPlanVersion: 1,
        mediaEpoch: 0,
        trackId: 'focus-track-no-frame-callback',
      }],
    }));
    const stopStream = vi.fn();

    render(
      <RemoteWindowOverlay
        activeSessionId="session-1"
        requestTargets={requestTargets}
        startStream={startStream}
        stopStream={stopStream}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: '打开远程窗口' }));
    await expandItermPaneGroup();
    fireEvent.click(screen.getByTestId('remote-window-target-pane-no-frame-callback'));

    await waitFor(() => {
      expect(screen.getByTestId('remote-window-stream-error').textContent)
        .toContain('remote window decoded-frame callback is unavailable');
    });
    expect(stopStream).toHaveBeenCalledTimes(1);
    expect(stopStream).toHaveBeenCalledWith('session-1', expect.stringMatching(/^rw-stream-/));
    expect(screen.queryByTestId('remote-window-video')).toBeNull();
  });

  it('rejects a late focus stream after the overlay has closed', async () => {
    const focusStream = { id: 'focus-stream' } as MediaStream;
    const focusStart = createDeferred<{ streamId: string; mediaStream: MediaStream }>();
    const requestTargets = vi.fn(async () => ({
      requestId: 'rw-1',
      targets: [makeTarget('app-1', 'TextEdit', 'app-window')],
    }));
    const startStream = vi.fn((
      _sessionId: string,
      _target: RemoteWindowStreamTargetManifest,
      streamId: string,
      options?: { purpose?: string },
    ) => {
      if (options?.purpose === 'focus') {
        return focusStart.promise.then((result) => ({ ...result, streamId }));
      }
      return Promise.resolve({ streamId, mediaStream: focusStream });
    });
    const stopStream = vi.fn();

    render(
      <RemoteWindowOverlay
        activeSessionId="session-1"
        requestTargets={requestTargets}
        startStream={startStream}
        stopStream={stopStream}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: '打开远程窗口' }));
    fireEvent.click(await screen.findByTestId('remote-window-target-app-1'));
    await waitFor(() => {
      expect(startStream).toHaveBeenCalledTimes(1);
    });
    const focusStreamId = startStream.mock.calls[0]?.[2] as string;

    fireEvent.click(getLayoutActionByRole('退出串流'));
    await waitFor(() => {
      expect(stopStream).toHaveBeenCalledWith('session-1', focusStreamId);
    });

    await act(async () => {
      focusStart.resolve({ streamId: focusStreamId, mediaStream: focusStream });
      await focusStart.promise;
    });

    await waitFor(() => {
      expect(screen.queryByTestId('remote-window-video')).toBeNull();
    });
  });

  it('publishes the active remote-window input context before requesting the keyboard', async () => {
    const mediaStream = { id: 'media-stream-1' } as MediaStream;
    const requestTargets = vi.fn(async () => ({
      requestId: 'rw-1',
      targets: [makeTarget('app-1', 'TextEdit', 'app-window')],
    }));
    const startStream = vi.fn(async (_sessionId: string, _target: RemoteWindowStreamTargetManifest, streamId: string) => ({
      streamId,
      mediaStream,
    }));
    const onInputContextChange = vi.fn();
    const onRequestKeyboard = vi.fn();

    render(
      <RemoteWindowOverlay
        activeSessionId="session-1"
        requestTargets={requestTargets}
        startStream={startStream}
        onInputContextChange={onInputContextChange}
        onRequestKeyboard={onRequestKeyboard}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: '打开远程窗口' }));
    fireEvent.click(await screen.findByTestId('remote-window-target-app-1'));
    await screen.findByTestId('remote-window-video');

    expect(screen.queryByRole('button', { name: '调起远程窗口键盘' })).toBeNull();
    expect(onInputContextChange).toHaveBeenCalledWith(expect.objectContaining({
      sessionId: 'session-1',
      targetId: 'app-1',
      inputRoute: 'os-event',
      focusPolicy: 'bring-to-focus',
    }));
  });

  it('keeps the logo-only wallpaper behind an unplayed receiver video', async () => {
    const mediaStream = { id: 'media-stream-1' } as MediaStream;
    const requestTargets = vi.fn(async () => ({
      requestId: 'rw-1',
      targets: [makeTarget('app-1', 'TextEdit', 'app-window')],
    }));
    const startStream = vi.fn(async (_sessionId: string, _target: RemoteWindowStreamTargetManifest, streamId: string) => ({
      streamId,
      mediaStream,
    }));

    render(
      <RemoteWindowOverlay
        activeSessionId="session-1"
        requestTargets={requestTargets}
        startStream={startStream}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: '打开远程窗口' }));
    fireEvent.click(await screen.findByTestId('remote-window-target-app-1'));
    await screen.findByTestId('remote-window-video');

    const wallpaper = screen.getByTestId('remote-window-video-wallpaper');
    expect(wallpaper.textContent).not.toContain('ZTERM');
    const logo = screen.getByTestId('remote-window-video-wallpaper-logo');
    expect(logo).toBeTruthy();
    expect((logo as HTMLImageElement).src).toContain('logo_engraved');
    expect(logo.style.mixBlendMode).toBe('');
    expect(logo.style.filter).not.toContain('drop-shadow');
    expect((screen.getByTestId('remote-window-video') as HTMLVideoElement).poster).toContain('logo_engraved');
  });

  it('keeps the native video hidden on media readiness until playback starts', async () => {
    const pendingPlay = { resolve: undefined as undefined | (() => void) };
    const playSpy = vi
      .spyOn(HTMLMediaElement.prototype, 'play')
      .mockImplementation(() => new Promise<void>((resolve) => {
        pendingPlay.resolve = resolve;
      }));
    const mediaStream = { id: 'media-stream-1' } as MediaStream;
    const requestTargets = vi.fn(async () => ({
      requestId: 'rw-1',
      targets: [makeTarget('app-1', 'TextEdit', 'app-window')],
    }));
    const startStream = vi.fn(async (_sessionId: string, _target: RemoteWindowStreamTargetManifest, streamId: string) => ({
      streamId,
      mediaStream,
    }));

    try {
      render(
        <RemoteWindowOverlay
          activeSessionId="session-1"
          requestTargets={requestTargets}
          startStream={startStream}
        />,
      );

      fireEvent.click(screen.getByRole('button', { name: '打开远程窗口' }));
      fireEvent.click(await screen.findByTestId('remote-window-target-app-1'));
      const video = await screen.findByTestId('remote-window-video');
      expect(screen.getByTestId('remote-window-video-wallpaper')).toBeTruthy();

      fireEvent.loadedData(video);

      expect(screen.getByTestId('remote-window-video-wallpaper')).toBeTruthy();
      expect((video as HTMLVideoElement).style.opacity).toBe('0');
      expect((video as HTMLVideoElement).style.visibility).toBe('visible');

      pendingPlay.resolve?.();

      await waitFor(() => {
        expect(screen.getByTestId('remote-window-video-wallpaper').style.opacity).toBe('0');
      });
      expect((video as HTMLVideoElement).style.visibility).toBe('visible');
    } finally {
      playSpy.mockRestore();
    }
  });

  it('reveals an attached receiver only after a real video frame callback', async () => {
    const drawImage = vi.fn();
    const getContextSpy = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      drawImage,
    } as unknown as CanvasRenderingContext2D);
    const playSpy = vi
      .spyOn(HTMLMediaElement.prototype, 'play')
      .mockImplementation(() => new Promise<void>(() => {}));
    const videoPrototype = HTMLVideoElement.prototype as unknown as {
      requestVideoFrameCallback?: (callback: () => void) => number;
    };
    const originalRequestVideoFrameCallback = videoPrototype.requestVideoFrameCallback;
    const frameCallbacks: Array<(now?: number, metadata?: { presentedFrames?: number }) => void> = [];
    Object.defineProperty(HTMLVideoElement.prototype, 'requestVideoFrameCallback', {
      configurable: true,
      value: vi.fn((callback: (now?: number, metadata?: { presentedFrames?: number }) => void) => {
        frameCallbacks.push(callback);
        return frameCallbacks.length;
      }),
    });
    const focusTrack = { id: 'focus-track-reveal-frame', kind: 'video', readyState: 'live', muted: false };
    const mediaStream = {
      id: 'media-stream-1',
      getTracks: () => [focusTrack],
      getVideoTracks: () => [focusTrack],
    } as unknown as MediaStream;
    const requestTargets = vi.fn(async () => ({
      requestId: 'rw-1',
      targets: [makeTarget('app-1', 'TextEdit', 'app-window')],
    }));
    const startStream = vi.fn(async (_sessionId: string, _target: RemoteWindowStreamTargetManifest, streamId: string) => ({
      streamId,
      mediaStream,
      bindings: [{
        lane: 'focus' as const,
        mediaStream,
        streamId,
        mediaPlanVersion: 1,
        mediaEpoch: 0,
        trackId: 'focus-track-reveal-frame',
      }],
    }));

    try {
      render(
        <RemoteWindowOverlay
          activeSessionId="session-1"
          requestTargets={requestTargets}
          startStream={startStream}
        />,
      );

      fireEvent.click(screen.getByRole('button', { name: '打开远程窗口' }));
      fireEvent.click(await screen.findByTestId('remote-window-target-app-1'));
      const video = await screen.findByTestId('remote-window-video');
      expect(screen.getByTestId('remote-window-video-wallpaper')).toBeTruthy();
      expect((video as HTMLVideoElement).style.visibility).toBe('visible');
      expect(video.style.opacity).toBe('0');
      Object.defineProperties(video, {
        readyState: { configurable: true, value: 2 },
        videoWidth: { configurable: true, value: 1280 },
        videoHeight: { configurable: true, value: 720 },
      });

      act(() => {
        frameCallbacks.slice().forEach((callback) => callback(0, { presentedFrames: 1 }));
      });

      await waitFor(() => {
        expect(screen.getByTestId('remote-window-video-wallpaper').style.opacity).toBe('0');
      });
      expect(video.style.opacity).toBe('1');
      // Only the periodic offscreen frozen-frame snapshot may draw; no display canvas copy.
      expect(screen.queryByTestId('remote-window-focus-display-canvas')).toBeNull();
      expect((video as HTMLVideoElement).style.visibility).toBe('visible');
    } finally {
      getContextSpy.mockRestore();
      playSpy.mockRestore();
      if (originalRequestVideoFrameCallback) {
        Object.defineProperty(HTMLVideoElement.prototype, 'requestVideoFrameCallback', {
          configurable: true,
          value: originalRequestVideoFrameCallback,
        });
      } else {
        delete videoPrototype.requestVideoFrameCallback;
      }
    }
  });

  it('does not expose the native video placeholder when WebView rejects play()', async () => {
    const playSpy = vi
      .spyOn(HTMLMediaElement.prototype, 'play')
      .mockImplementation(() => Promise.reject(new Error('autoplay blocked')));
    const mediaStream = { id: 'media-stream-1' } as MediaStream;
    const requestTargets = vi.fn(async () => ({
      requestId: 'rw-1',
      targets: [makeTarget('app-1', 'TextEdit', 'app-window')],
    }));
    const startStream = vi.fn(async (_sessionId: string, _target: RemoteWindowStreamTargetManifest, streamId: string) => ({
      streamId,
      mediaStream,
    }));
    const onVideoDebug = vi.fn();

    try {
      render(
        <RemoteWindowOverlay
          activeSessionId="session-1"
          requestTargets={requestTargets}
          startStream={startStream}
          onVideoDebug={onVideoDebug}
        />,
      );

      fireEvent.click(screen.getByRole('button', { name: '打开远程窗口' }));
      fireEvent.click(await screen.findByTestId('remote-window-target-app-1'));
      const video = await screen.findByTestId('remote-window-video');
      fireEvent.canPlay(video);

      await waitFor(() => {
        expect(playSpy).toHaveBeenCalled();
      });
      expect(screen.getByTestId('remote-window-video-wallpaper')).toBeTruthy();
      expect((video as HTMLVideoElement).style.opacity).toBe('0');
      expect((video as HTMLVideoElement).style.visibility).toBe('visible');
      await waitFor(() => {
        expect(onVideoDebug).toHaveBeenCalledWith(expect.objectContaining({
          lastEvent: 'play-rejected',
          visible: false,
          playRejected: expect.any(Number),
        }));
      });
    } finally {
      playSpy.mockRestore();
    }
  });

  it('keeps a playing receiver visible across overlay state changes for the same media stream', async () => {
    const playSpy = vi
      .spyOn(HTMLMediaElement.prototype, 'play')
      .mockImplementation(() => Promise.resolve());
    const mediaStream = { id: 'media-stream-1' } as MediaStream;
    const requestTargets = vi.fn(async () => ({
      requestId: 'rw-1',
      targets: [makeTarget('app-1', 'TextEdit', 'app-window')],
    }));
    const startStream = vi.fn(async (_sessionId: string, _target: RemoteWindowStreamTargetManifest, streamId: string) => ({
      streamId,
      mediaStream,
    }));

    try {
      render(
        <RemoteWindowOverlay
          activeSessionId="session-1"
          requestTargets={requestTargets}
          startStream={startStream}
        />,
      );

      fireEvent.click(screen.getByRole('button', { name: '打开远程窗口' }));
      fireEvent.click(await screen.findByTestId('remote-window-target-app-1'));
      await screen.findByTestId('remote-window-video');
    fireEvent.click(getLayoutActionByRole('打开浮窗'));
      await waitFor(() => {
        expect(screen.getByTestId('remote-window-video-wallpaper').style.opacity).toBe('0');
      });

      fireEvent.click(screen.getByRole('button', { name: '关闭浮窗' }));

      expect(screen.getByTestId('remote-window-locked-overlay').getAttribute('data-mode')).toBe('fullscreen');
      expect(screen.getByTestId('remote-window-video-wallpaper').style.opacity).toBe('0');
    } finally {
      playSpy.mockRestore();
    }
  });

  it('caps fullscreen quality to low bitrate and 30fps when network information reports poor connectivity', async () => {
    Object.defineProperty(navigator, 'connection', {
      configurable: true,
      value: {
        effectiveType: '2g',
        downlink: 0.4,
        rtt: 900,
        saveData: false,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      },
    });
    const mediaStream = { id: 'media-stream-1' } as MediaStream;
    const requestTargets = vi.fn(async () => ({
      requestId: 'rw-1',
      targets: [makeTarget('app-1', 'TextEdit', 'app-window')],
    }));
    const startStream = vi.fn(async (_sessionId: string, _target: RemoteWindowStreamTargetManifest, streamId: string) => ({
      streamId,
      mediaStream,
    }));
    const updateStreamQuality = createAppliedQualityMock();
    const capabilityStatus = createCapabilityStatusChannel();

    render(
      <RemoteWindowOverlay
        activeSessionId="session-1"
        requestTargets={requestTargets}
        startStream={startStream}
        updateStreamQuality={updateStreamQuality}
        onRemoteWindowMessage={capabilityStatus.onRemoteWindowMessage}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: '打开远程窗口' }));
    fireEvent.click(await screen.findByTestId('remote-window-target-app-1'));
    await screen.findByTestId('remote-window-video');
    capabilityStatus.publishCapabilityStatus(startStream.mock.calls[0]![2] as string);
    expect(startStream).toHaveBeenCalledWith('session-1', expect.objectContaining({
      streamTargetId: 'app-1',
    }), expect.stringMatching(/^rw-stream-/), expect.objectContaining({
      purpose: 'focus',
      networkPathHint: 'lan',
      videoProfile: expect.objectContaining({
        preference: 'quality',
        maxBitrateBps: 3_000_000,
        maxFrameRateFps: 15,
        maxCaptureWidth: expect.any(Number),
        maxCaptureHeight: expect.any(Number),
        maxFrameAgeMs: 160,
        interactionActive: false,
        overviewMaxBitrateBps: 150_000,
        overviewMaxFrameRateFps: 1,
      }),
    }));
    expect(screen.getByTestId('remote-window-locked-overlay').getAttribute('data-mode')).toBe('fullscreen');
    await waitFor(() => expect(updateStreamQuality).toHaveBeenCalledTimes(1));
  });

  it('keeps WebRTC stats observable without adapting active stream quality', async () => {
    const mediaStream = { id: 'media-stream-1' } as MediaStream;
    const collectStats = vi.fn(async () => ({
      sampledAtMs: 1_000,
      availableOutgoingBitrateBps: 250_000,
      rttMs: 500,
      framesPerSecond: 8,
      framesDropped: 10,
      freezeCount: 1,
      receivedPacketLossRatio: 0.08,
    }));
    const requestTargets = vi.fn(async () => ({
      requestId: 'rw-1',
      targets: [makeTarget('app-1', 'TextEdit', 'app-window')],
    }));
    const startStream = vi.fn(async (_sessionId: string, _target: RemoteWindowStreamTargetManifest, streamId: string) => ({
      streamId,
      mediaStream,
      collectStats,
    }));
    const updateStreamQuality = createAppliedQualityMock();
    const capabilityStatus = createCapabilityStatusChannel();

    render(
      <RemoteWindowOverlay
        activeSessionId="session-1"
        requestTargets={requestTargets}
        startStream={startStream}
        updateStreamQuality={updateStreamQuality}
        onRemoteWindowMessage={capabilityStatus.onRemoteWindowMessage}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: '打开远程窗口' }));
    fireEvent.click(await screen.findByTestId('remote-window-target-app-1'));
    await screen.findByTestId('remote-window-video');
    capabilityStatus.publishCapabilityStatus(startStream.mock.calls[0]![2] as string);

    await waitFor(() => expect(updateStreamQuality).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(collectStats).toHaveBeenCalled());
    expect(updateStreamQuality).toHaveBeenCalledTimes(1);
    expect(startStream).toHaveBeenCalledTimes(1);
  });

  it('sizes the floating preview from the selected app window aspect ratio', async () => {
    const tallTarget = makeTarget('app-tall', 'WeChat', 'app-window');
    tallTarget.videoTarget.windowBoundsTopLeftPx = { x: 80, y: 90, width: 320, height: 640 };
    tallTarget.videoTarget.cropRectTopLeftPx = { x: 80, y: 90, width: 320, height: 640 };
    const mediaStream = { id: 'media-stream-1' } as MediaStream;
    const requestTargets = vi.fn(async () => ({
      requestId: 'rw-1',
      targets: [tallTarget],
    }));
    const startStream = vi.fn(async (_sessionId: string, _target: RemoteWindowStreamTargetManifest, streamId: string) => ({
      streamId,
      mediaStream,
    }));

    render(
      <RemoteWindowOverlay
        activeSessionId="session-1"
        requestTargets={requestTargets}
        startStream={startStream}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: '打开远程窗口' }));
    await screen.findByTestId('remote-window-target-app-tall');
    fireEvent.click(screen.getByTestId('remote-window-target-app-tall'));
    await screen.findByTestId('remote-window-video');
    fireEvent.click(getLayoutActionByRole('打开浮窗'));

    const overlayStyle = screen.getByTestId('remote-window-locked-overlay').getAttribute('style') || '';
    const surfaceStyle = screen.getByTestId('remote-window-video-surface').getAttribute('style') || '';
    expect(overlayStyle).toContain('width: 64vw');
    expect(overlayStyle).toContain('max-width: 220px');
    expect(surfaceStyle).toContain('aspect-ratio: 320 / 640');
  });

  it('lifts the locked floating preview with the Android keyboard bottom inset', async () => {
    const requestTargets = vi.fn(async () => ({
      requestId: 'rw-1',
      targets: [makeTarget('app-1', 'TextEdit', 'app-window')],
    }));

    render(
      <RemoteWindowOverlay
        activeSessionId="session-1"
        requestTargets={requestTargets}
        bottomInsetPx={320}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: '打开远程窗口' }));
    await screen.findByTestId('remote-window-target-app-1');
    fireEvent.click(screen.getByTestId('remote-window-target-app-1'));
    clickLayoutAction('打开浮窗');

    await waitFor(() => {
      expect(screen.getByTestId('remote-window-locked-overlay').style.bottom).toBe('438px');
    });
  });

  it('lets the floating entry toggle the picker open and closed like the file button', async () => {
    const requestTargets = vi.fn(async () => ({
      requestId: 'rw-1',
      targets: [makeTarget('app-1', 'TextEdit', 'app-window')],
    }));

    render(<RemoteWindowOverlay activeSessionId="session-1" requestTargets={requestTargets} />);

    const entry = screen.getByRole('button', { name: '打开远程窗口' });
    fireEvent.click(entry);

    await waitFor(() => {
      expect(requestTargets).toHaveBeenCalledWith('session-1');
      expect(screen.getByTestId('remote-window-picker')).toBeTruthy();
      // picker 打开时浮钮仍在（与文件按键一致），再点关闭
      expect(screen.getByRole('button', { name: '打开远程窗口' })).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: '打开远程窗口' }));

    await waitFor(() => {
      expect(screen.queryByTestId('remote-window-picker')).toBeNull();
      expect(screen.getByRole('button', { name: '打开远程窗口' })).toBeTruthy();
    });
  });

  it('closes the picker from the floating entry while enumeration is still in flight', async () => {
    let resolveTargets: (payload: RemoteWindowStreamTargetsResponsePayload) => void = () => {};
    const requestTargets = vi.fn(() => new Promise<RemoteWindowStreamTargetsResponsePayload>((resolve) => {
      resolveTargets = resolve;
    }));

    render(<RemoteWindowOverlay activeSessionId="session-1" requestTargets={requestTargets} />);

    const entry = screen.getByRole('button', { name: '打开远程窗口' });
    fireEvent.click(entry);

    await waitFor(() => {
      expect(screen.getByTestId('remote-window-picker-loading')).toBeTruthy();
    });

    // 枚举尚未返回时再点浮钮关闭（与文件按键一致：直接关闭）
    fireEvent.click(screen.getByRole('button', { name: '打开远程窗口' }));

    await waitFor(() => {
      expect(screen.queryByTestId('remote-window-picker')).toBeNull();
    });

    // 迟到的枚举结果不得复活 picker
    await act(async () => {
      resolveTargets({
        requestId: 'rw-1',
        targets: [makeTarget('app-1', 'TextEdit', 'app-window')],
      });
    });
    expect(screen.queryByTestId('remote-window-picker')).toBeNull();
  });

  it('moves the floating entry when dragged with mouse like the file bubble without opening the picker', async () => {
    const requestTargets = vi.fn(async () => ({
      requestId: 'rw-1',
      targets: [makeTarget('app-1', 'TextEdit', 'app-window')],
    }));

    render(<RemoteWindowOverlay activeSessionId="session-1" requestTargets={requestTargets} />);

    const entry = screen.getByRole('button', { name: '打开远程窗口' });
    const setPointerCapture = vi.fn();
    const releasePointerCapture = vi.fn();
    Object.defineProperty(entry, 'setPointerCapture', { value: setPointerCapture, configurable: true });
    Object.defineProperty(entry, 'releasePointerCapture', { value: releasePointerCapture, configurable: true });
    Object.defineProperty(entry, 'getBoundingClientRect', {
      configurable: true,
      value: () => ({
        x: 330,
        y: 720,
        left: 330,
        top: 720,
        right: 374,
        bottom: 764,
        width: 44,
        height: 44,
        toJSON: () => ({}),
      }),
    });

    fireEvent.pointerDown(entry, { pointerId: 9, pointerType: 'mouse', clientX: 352, clientY: 742, button: 0 });
    fireEvent.pointerMove(entry, { pointerId: 9, pointerType: 'mouse', clientX: 280, clientY: 640, button: 0 });
    fireEvent.pointerUp(entry, { pointerId: 9, pointerType: 'mouse', clientX: 280, clientY: 640, button: 0 });
    fireEvent.click(entry);

    expect(requestTargets).not.toHaveBeenCalled();
    expect(entry.getAttribute('style') || '').toContain('left: 258px; top: 618px');
    expect(screen.queryByTestId('remote-window-picker')).toBeNull();
    expect(setPointerCapture).toHaveBeenCalledWith(9);
    expect(releasePointerCapture).toHaveBeenCalledWith(9);
  });

  it('moves the floating entry when dragged with touch like the file bubble without opening the picker', async () => {
    const requestTargets = vi.fn(async () => ({
      requestId: 'rw-1',
      targets: [makeTarget('app-1', 'TextEdit', 'app-window')],
    }));

    render(<RemoteWindowOverlay activeSessionId="session-1" requestTargets={requestTargets} />);

    const entry = screen.getByRole('button', { name: '打开远程窗口' });
    Object.defineProperty(entry, 'getBoundingClientRect', {
      configurable: true,
      value: () => ({
        x: 330,
        y: 720,
        left: 330,
        top: 720,
        right: 374,
        bottom: 764,
        width: 44,
        height: 44,
        toJSON: () => ({}),
      }),
    });

    fireEvent.touchStart(entry, { touches: [{ clientX: 352, clientY: 742 }] });
    fireEvent.touchMove(entry, { touches: [{ clientX: 280, clientY: 640 }] });
    fireEvent.touchEnd(entry);
    fireEvent.click(entry);

    expect(requestTargets).not.toHaveBeenCalled();
    expect(entry.getAttribute('style') || '').toContain('left: 258px; top: 618px');
    expect(screen.queryByTestId('remote-window-picker')).toBeNull();
  });

  it('keeps the floating entry position stable across repeated drags without drift', async () => {
    const requestTargets = vi.fn(async () => ({
      requestId: 'rw-1',
      targets: [makeTarget('app-1', 'TextEdit', 'app-window')],
    }));

    render(<RemoteWindowOverlay activeSessionId="session-1" requestTargets={requestTargets} />);

    const entry = screen.getByRole('button', { name: '打开远程窗口' });
    const baseRect = { x: 330, y: 720, left: 330, top: 720, right: 374, bottom: 764, width: 44, height: 44, toJSON: () => ({}) };
    Object.defineProperty(entry, 'getBoundingClientRect', {
      configurable: true,
      value: () => {
        // 第二次拖动时元素已用 left/top 定位，rect 应反映当前位置（关键防漂移点）
        const style = entry.getAttribute('style') || '';
        const leftMatch = /left: (\d+)px/.exec(style);
        const topMatch = /top: (\d+)px/.exec(style);
        if (leftMatch && topMatch) {
          const left = Number(leftMatch[1]);
          const top = Number(topMatch[1]);
          return { ...baseRect, x: left, y: top, left, top, right: left + 44, bottom: top + 44 };
        }
        return baseRect;
      },
    });

    // 第一次拖：330,720 -> 258,618
    fireEvent.touchStart(entry, { touches: [{ clientX: 352, clientY: 742 }] });
    fireEvent.touchMove(entry, { touches: [{ clientX: 280, clientY: 640 }] });
    fireEvent.touchEnd(entry);
    expect(entry.getAttribute('style') || '').toContain('left: 258px; top: 618px');

    // 第二次拖：从当前 258,618 位置继续拖 (-80,-140) -> 178,478，不得跳回原始位置
    fireEvent.touchStart(entry, { touches: [{ clientX: 280, clientY: 640 }] });
    fireEvent.touchMove(entry, { touches: [{ clientX: 200, clientY: 500 }] });
    fireEvent.touchEnd(entry);
    expect(entry.getAttribute('style') || '').toContain('left: 178px; top: 478px');
    expect(requestTargets).not.toHaveBeenCalled();
    expect(screen.queryByTestId('remote-window-picker')).toBeNull();
  });

  it('surfaces stream setup failure without rendering fake video', async () => {
    const requestTargets = vi.fn(async () => ({
      requestId: 'rw-1',
      targets: [makeTarget('pane-1', 'zterm pane', 'iterm2-pane')],
    }));
    const startStream = vi.fn(async () => {
      throw new Error('ScreenCaptureKit capture start failure');
    });

    render(
      <RemoteWindowOverlay
        activeSessionId="session-1"
        requestTargets={requestTargets}
        startStream={startStream}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: '打开远程窗口' }));
    await expandItermPaneGroup();
    fireEvent.click(screen.getByTestId('remote-window-target-pane-1'));

    await waitFor(() => {
      expect(screen.getByTestId('remote-window-stream-error').textContent).toContain('ScreenCaptureKit capture start failure');
    });
    expect(screen.queryByTestId('remote-window-video')).toBeNull();
  });

  it('surfaces missing active session as an explicit picker error', async () => {
    render(<RemoteWindowOverlay activeSessionId={null} requestTargets={vi.fn()} />);

    fireEvent.click(screen.getByRole('button', { name: '打开远程窗口' }));

    await waitFor(() => {
      expect(screen.getByTestId('remote-window-picker-error').textContent).toContain('当前没有可用的 daemon session');
    });
  });

  it('reports quickbar suppression only for picker and body suppression for fullscreen', async () => {
    const onOpenStateChange = vi.fn();
    const onBodySubscriptionSuppressedChange = vi.fn();
    const requestTargets = vi.fn(async () => ({
      requestId: 'rw-1',
      targets: [makeTarget('pane-1', 'zterm pane', 'iterm2-pane')],
    }));

    render(
      <RemoteWindowOverlay
        activeSessionId="session-1"
        requestTargets={requestTargets}
        onOpenStateChange={onOpenStateChange}
        onBodySubscriptionSuppressedChange={onBodySubscriptionSuppressedChange}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: '打开远程窗口' }));
    await expandItermPaneGroup();
    expect(onOpenStateChange).toHaveBeenCalledWith(true);
    expect(onBodySubscriptionSuppressedChange).toHaveBeenCalledWith(true);

    fireEvent.click(screen.getByTestId('remote-window-target-pane-1'));
    await waitFor(() => {
      expect(onOpenStateChange).toHaveBeenLastCalledWith(true);
      expect(onBodySubscriptionSuppressedChange).toHaveBeenLastCalledWith(true);
    });
    clickLayoutAction('打开浮窗');
    await waitFor(() => expect(onBodySubscriptionSuppressedChange).toHaveBeenLastCalledWith(false));
    fireEvent.click(screen.getByRole('button', { name: '关闭浮窗' }));
    await waitFor(() => {
      expect(onOpenStateChange).toHaveBeenLastCalledWith(true);
      expect(onBodySubscriptionSuppressedChange).toHaveBeenLastCalledWith(true);
    });
    fireEvent.click(getLayoutActionByRole('打开浮窗'));
    await waitFor(() => {
      expect(onOpenStateChange).toHaveBeenLastCalledWith(false);
      expect(onBodySubscriptionSuppressedChange).toHaveBeenLastCalledWith(false);
    });
    fireEvent.click(getLayoutActionByRole('退出串流'));

    await waitFor(() => {
      expect(onOpenStateChange).toHaveBeenLastCalledWith(false);
      expect(onBodySubscriptionSuppressedChange).toHaveBeenLastCalledWith(false);
    });
  });

  it('publishes and clears the active remote-window input context for the selected stream', async () => {
    const mediaStream = { id: 'media-stream-1' } as MediaStream;
    const onInputContextChange = vi.fn();
    const requestTargets = vi.fn(async () => ({
      requestId: 'rw-1',
      targets: [makeTarget('app-1', 'TextEdit', 'app-window')],
    }));
    const startStream = vi.fn(async (_sessionId: string, _target: RemoteWindowStreamTargetManifest, streamId: string) => ({
      streamId,
      mediaStream,
    }));

    render(
      <RemoteWindowOverlay
        activeSessionId="session-1"
        requestTargets={requestTargets}
        startStream={startStream}
        onInputContextChange={onInputContextChange}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: '打开远程窗口' }));
    await screen.findByTestId('remote-window-target-app-1');
    fireEvent.click(screen.getByTestId('remote-window-target-app-1'));

    await waitFor(() => {
      expect(onInputContextChange).toHaveBeenLastCalledWith(expect.objectContaining({
        sessionId: 'session-1',
        targetId: 'app-1',
        targetKind: 'app-window',
        inputTargetKind: 'app-window',
        inputRoute: 'os-event',
        focusPolicy: 'bring-to-focus',
        streamId: expect.stringMatching(/^rw-stream-/),
      }));
    });

    fireEvent.click(getLayoutActionByRole('退出串流'));
    await waitFor(() => {
      expect(onInputContextChange).toHaveBeenLastCalledWith(null);
    });
  });

  it('keeps embedded floating input context passive and promotes it only with fullscreen', async () => {
    const mediaStream = { id: 'media-stream-embedded-owner' } as MediaStream;
    const onInputContextChange = vi.fn();
    const requestTargets = vi.fn(async () => ({
      requestId: 'rw-embedded-owner',
      targets: [makeTarget('app-embedded-owner', 'TextEdit', 'app-window')],
    }));
    const startStream = vi.fn(async (_sessionId: string, _target: RemoteWindowStreamTargetManifest, streamId: string) => ({ streamId, mediaStream }));
    const renderOverlay = (embeddedFullscreen: boolean) => (
      <RemoteWindowOverlay activeSessionId="session-embedded-owner" embedded embeddedFullscreen={embeddedFullscreen} requestTargets={requestTargets} startStream={startStream} onInputContextChange={onInputContextChange} />
    );
    const view = render(renderOverlay(false));
    fireEvent.click(await screen.findByTestId('remote-window-target-app-embedded-owner'));
    await screen.findByTestId('remote-window-video');
    await waitFor(() => expect(onInputContextChange).toHaveBeenLastCalledWith(null));
    view.rerender(renderOverlay(true));
    await waitFor(() => expect(onInputContextChange).toHaveBeenLastCalledWith(expect.objectContaining({ sessionId: 'session-embedded-owner', targetId: 'app-embedded-owner' })));
  });

  it('keeps embedded half-sheet pointer gestures passive until fullscreen', async () => {
    const mediaStream = { id: 'media-stream-1' } as MediaStream;
    const sendInput = vi.fn();
    const requestTargets = vi.fn(async () => ({
      requestId: 'rw-embedded-pointer',
      targets: [makeTarget('app-embedded-pointer', 'TextEdit', 'app-window')],
    }));
    const startStream = vi.fn(async (_sessionId: string, _target: RemoteWindowStreamTargetManifest, streamId: string) => ({
      streamId,
      mediaStream,
    }));

    const view = render(
      <RemoteWindowOverlay
        activeSessionId="session-embedded-pointer"
        embedded
        embeddedFullscreen={false}
        requestTargets={requestTargets}
        startStream={startStream}
        sendInput={sendInput}
      />,
    );

    fireEvent.click(await screen.findByTestId('remote-window-target-app-embedded-pointer'));
    await screen.findByTestId('remote-window-video');
    await waitFor(() => {
      expect(screen.getByTestId('remote-window-locked-overlay').getAttribute('data-mode')).toBe('floating');
    });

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

    sendInput.mockClear();
    fireEvent.pointerDown(surface, { pointerId: 11, clientX: 40, clientY: 90, pointerType: 'touch', isPrimary: true, buttons: 1 });
    fireEvent.pointerMove(surface, { pointerId: 11, clientX: 40, clientY: 40, pointerType: 'touch', isPrimary: true, buttons: 1 });
    fireEvent.pointerUp(surface, { pointerId: 11, clientX: 40, clientY: 40, pointerType: 'touch', isPrimary: true, buttons: 0 });
    expect(sendInput).not.toHaveBeenCalled();
    view.rerender(<RemoteWindowOverlay activeSessionId="session-embedded-pointer" embedded embeddedFullscreen
      requestTargets={requestTargets} startStream={startStream} sendInput={sendInput} />);
    await waitFor(() => expect(screen.getByTestId('remote-window-locked-overlay').getAttribute('data-mode')).toBe('fullscreen'));
    fireEvent.pointerDown(surface, { pointerId: 12, clientX: 40, clientY: 90, pointerType: 'touch', buttons: 1 });
    fireEvent.pointerMove(surface, { pointerId: 12, clientX: 40, clientY: 40, pointerType: 'touch', buttons: 1 });
    fireEvent.pointerUp(surface, { pointerId: 12, clientX: 40, clientY: 40, pointerType: 'touch', buttons: 0 });
    expect(remoteInputPayloads(sendInput).length).toBeGreaterThan(0);

  });

  it('captures a selected remote-window screenshot without focusing the desktop app', async () => {
    const mediaStream = { id: 'media-stream-1' } as MediaStream;
    const sendInput = vi.fn();
    let resolveScreenshot: ((result: { fileName: string; savedPath: string }) => void) | null = null;
    const requestScreenshot = vi.fn(() => new Promise<{ fileName: string; savedPath: string }>((resolve) => {
      resolveScreenshot = resolve;
    }));
    const requestTargets = vi.fn(async () => ({
      requestId: 'rw-1',
      targets: [makeTarget('app-1', 'TextEdit', 'app-window')],
    }));
    const startStream = vi.fn(async (_sessionId: string, _target: RemoteWindowStreamTargetManifest, streamId: string) => ({
      streamId,
      mediaStream,
    }));

    render(
      <RemoteWindowOverlay
        activeSessionId="session-1"
        requestTargets={requestTargets}
        startStream={startStream}
        sendInput={sendInput}
        requestScreenshot={requestScreenshot}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: '打开远程窗口' }));
    await screen.findByTestId('remote-window-target-app-1');
    fireEvent.click(screen.getByTestId('remote-window-target-app-1'));
    await screen.findByTestId('remote-window-video');
    expect(sendInput).not.toHaveBeenCalled();

    clickToolsAction('截屏远程窗口');

    expect(screen.getByTestId('remote-window-screenshot-status').getAttribute('data-phase')).toBe('capturing');
    expect(screen.getByTestId('remote-window-screenshot-status').textContent).toContain('远程原始截屏中');
    expect(screen.getByTestId('remote-window-screenshot-spinner')).toBeTruthy();
    expect(screen.getByRole('button', { name: '截屏远程窗口' }).getAttribute('aria-busy')).toBe('true');

    await act(async () => {
      resolveScreenshot?.({
        fileName: 'remote-window-TextEdit.png',
        savedPath: '/storage/emulated/0/Download/zterm/remote-window-TextEdit.png',
      });
    });

    await waitFor(() => {
      expect(requestScreenshot).toHaveBeenCalledWith('session-1', expect.objectContaining({
        streamTargetId: 'app-1',
      }), { persist: true });
      expect(screen.getByTestId('remote-window-screenshot-status').getAttribute('data-phase')).toBe('saved');
      expect(screen.getByTestId('remote-window-screenshot-status').textContent).toContain('原始截图已保存');
    });
    expect(sendInput).not.toHaveBeenCalled();
  });

  it('marks iTerm pane streams as read-only and does not emit unsupported input', async () => {
    const mediaStream = { id: 'media-stream-1' } as MediaStream;
    const onInputContextChange = vi.fn();
    const sendInput = vi.fn();
    const requestTargets = vi.fn(async () => ({
      requestId: 'rw-1',
      targets: [makeTarget('pane-1', 'zterm pane', 'iterm2-pane')],
    }));
    const startStream = vi.fn(async (_sessionId: string, _target: RemoteWindowStreamTargetManifest, streamId: string) => ({
      streamId,
      mediaStream,
    }));

    render(
      <RemoteWindowOverlay
        activeSessionId="session-1"
        requestTargets={requestTargets}
        startStream={startStream}
        sendInput={sendInput}
        onInputContextChange={onInputContextChange}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: '打开远程窗口' }));
    await expandItermPaneGroup();
    fireEvent.click(screen.getByTestId('remote-window-target-pane-1'));
    await screen.findByTestId('remote-window-video');

    expect(screen.getByTestId('remote-window-input-mode').textContent).toContain('只读');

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

    fireEvent.pointerDown(surface, { pointerId: 17, pointerType: 'touch', clientX: 100, clientY: 50, button: 0, buttons: 1 });
    fireEvent.pointerUp(surface, { pointerId: 17, pointerType: 'touch', clientX: 100, clientY: 50, button: 0, buttons: 0 });
    fireEvent.wheel(surface, { clientX: 100, clientY: 50, deltaX: 0, deltaY: 64 });
    fireEvent.keyDown(surface, { key: 'a', code: 'KeyA' });
    fireEvent.keyUp(surface, { key: 'a', code: 'KeyA' });

    expect(sendInput).not.toHaveBeenCalled();
    expect(onInputContextChange.mock.calls.some(([context]) => context?.targetId === 'pane-1')).toBe(false);
  });

  it('moves the floating overlay from the toolbar without entering fullscreen', async () => {
    const requestTargets = vi.fn(async () => ({
      requestId: 'rw-1',
      targets: [makeTarget('pane-1', 'zterm pane', 'iterm2-pane')],
    }));

    render(<RemoteWindowOverlay activeSessionId="session-1" requestTargets={requestTargets} />);

    fireEvent.click(screen.getByRole('button', { name: '打开远程窗口' }));
    await expandItermPaneGroup();
    fireEvent.click(screen.getByTestId('remote-window-target-pane-1'));
    clickLayoutAction('打开浮窗');

    const overlay = screen.getByTestId('remote-window-locked-overlay');
    const toolbar = screen.getByTestId('remote-window-drag-handle');
    Object.defineProperty(overlay, 'getBoundingClientRect', {
      value: () => ({
        x: 600,
        y: 420,
        left: 600,
        top: 420,
        right: 960,
        bottom: 645,
        width: 360,
        height: 225,
        toJSON: () => ({}),
      }),
    });

    const setPointerCapture = vi.fn();
    const releasePointerCapture = vi.fn();
    Object.defineProperty(toolbar, 'setPointerCapture', { value: setPointerCapture, configurable: true });
    Object.defineProperty(toolbar, 'releasePointerCapture', { value: releasePointerCapture, configurable: true });

    fireEvent.pointerDown(toolbar, { pointerId: 1, clientX: 700, clientY: 440 });
    fireEvent.pointerMove(toolbar, { pointerId: 1, clientX: 620, clientY: 380 });
    fireEvent.pointerUp(toolbar, { pointerId: 1, clientX: 620, clientY: 380 });

    expect(overlay.style.transform).toBe('translate(-80px, -60px)');
    expect(overlay.getAttribute('data-mode')).toBe('floating');
    expect(setPointerCapture).toHaveBeenCalledWith(1);
    expect(releasePointerCapture).toHaveBeenCalledWith(1);
  });

  it('clamps floating overlay drag to visualViewport offsetLeft and the parent container', async () => {
    const requestTargets = vi.fn(async () => ({
      requestId: 'rw-bounds',
      targets: [makeTarget('pane-1', 'zterm pane', 'iterm2-pane')],
    }));

    render(<RemoteWindowOverlay activeSessionId="session-bounds" requestTargets={requestTargets} />);

    fireEvent.click(screen.getByRole('button', { name: '打开远程窗口' }));
    await expandItermPaneGroup();
    fireEvent.click(screen.getByTestId('remote-window-target-pane-1'));
    clickLayoutAction('打开浮窗');

    const overlay = screen.getByTestId('remote-window-locked-overlay');
    const toolbar = screen.getByTestId('remote-window-drag-handle');
    Object.defineProperty(overlay, 'getBoundingClientRect', {
      configurable: true,
      value: () => ({
        x: 600,
        y: 420,
        left: 600,
        top: 420,
        right: 960,
        bottom: 645,
        width: 360,
        height: 225,
        toJSON: () => ({}),
      }),
    });
    Object.defineProperty(overlay.parentElement as HTMLElement, 'getBoundingClientRect', {
      configurable: true,
      value: () => ({
        x: 0,
        y: 0,
        left: 0,
        top: 0,
        right: 500,
        bottom: 800,
        width: 500,
        height: 800,
        toJSON: () => ({}),
      }),
    });
    Object.defineProperty(window, 'visualViewport', {
      configurable: true,
      value: {
        offsetLeft: 0,
        offsetTop: 0,
        width: 1024,
        height: 768,
        addEventListener() {},
        removeEventListener() {},
      },
    });

    fireEvent.pointerDown(toolbar, { pointerId: 41, clientX: 700, clientY: 440 });
    fireEvent.pointerMove(toolbar, { pointerId: 41, clientX: 620, clientY: 380 });
    fireEvent.pointerUp(toolbar, { pointerId: 41, clientX: 620, clientY: 380 });

    expect(overlay.style.transform).toBe('translate(-468px, -60px)');
    expect(overlay.getAttribute('data-mode')).toBe('floating');
  });

  it('re-clamps a floating overlay layout update to the parent container', async () => {
    const requestTargets = vi.fn(async () => ({
      requestId: 'rw-layout-bounds',
      targets: [makeTarget('pane-1', 'zterm pane', 'iterm2-pane')],
    }));

    const { rerender } = render(
      <RemoteWindowOverlay
        activeSessionId="session-layout-bounds"
        requestTargets={requestTargets}
        bottomInsetPx={0}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: '打开远程窗口' }));
    await expandItermPaneGroup();
    fireEvent.click(screen.getByTestId('remote-window-target-pane-1'));
    clickLayoutAction('打开浮窗');

    const overlay = screen.getByTestId('remote-window-locked-overlay');
    Object.defineProperty(overlay, 'getBoundingClientRect', {
      configurable: true,
      value: () => ({
        x: 600,
        y: 420,
        left: 600,
        top: 420,
        right: 960,
        bottom: 645,
        width: 360,
        height: 225,
        toJSON: () => ({}),
      }),
    });
    Object.defineProperty(overlay.parentElement as HTMLElement, 'getBoundingClientRect', {
      configurable: true,
      value: () => ({
        x: 0,
        y: 0,
        left: 0,
        top: 0,
        right: 500,
        bottom: 800,
        width: 500,
        height: 800,
        toJSON: () => ({}),
      }),
    });
    Object.defineProperty(window, 'visualViewport', {
      configurable: true,
      value: {
        offsetLeft: 0,
        offsetTop: 0,
        width: 1024,
        height: 768,
        addEventListener() {},
        removeEventListener() {},
      },
    });

    rerender(
      <RemoteWindowOverlay
        activeSessionId="session-layout-bounds"
        requestTargets={requestTargets}
        bottomInsetPx={12}
      />,
    );

    await waitFor(() => {
      expect(overlay.style.transform).toBe('translate(-468px, 0px)');
    });
  });

  it('keeps four corner controls structurally valid with 48px touch targets and no child close action', async () => {
    const mainWindow = makeTarget('app-main', 'WeChat', 'app-window');
    const childWindow = {
      ...makeTarget('app-child', 'WeChat Image', 'app-window'),
      videoTarget: { ...mainWindow.videoTarget, windowId: 'window-2', title: 'WeChat Image' },
    };
    const requestTargets = vi.fn(async () => ({ requestId: 'rw-controls', targets: [mainWindow, childWindow] }));

    render(<RemoteWindowOverlay activeSessionId="session-controls" requestTargets={requestTargets} />);
    fireEvent.click(screen.getByRole('button', { name: '打开远程窗口' }));
    fireEvent.click(await screen.findByTestId('remote-window-app-group-com-apple-TextEdit-123'));

    const controls = [
      screen.getByRole('button', { name: '布局' }),
      screen.getByRole('button', { name: '目标' }),
      screen.getByRole('button', { name: '工具' }),
      screen.getByRole('button', { name: '输入' }),
    ] as HTMLElement[];
    for (const control of controls) {
      expect(control.style.boxShadow).toBe('');
      expect(Number.parseFloat(control.style.width || control.style.minWidth)).toBeGreaterThanOrEqual(34);
      expect(Number.parseFloat(control.style.height || control.style.minHeight)).toBeGreaterThanOrEqual(48);
      expect(control.querySelector('button')).toBeNull();
    }
    expect(screen.queryByTestId('remote-window-primary-actions')).toBeNull();
    expect(screen.queryByTestId('remote-window-control-strip')).toBeNull();
    expect(screen.queryByLabelText('关闭子窗口')).toBeNull();
  });

  it('keeps the four corners reachable on narrow panes and opens More from Tools', async () => {
    const width = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function(this: HTMLElement) {
      return new DOMRect(0,0,this.dataset.testid === 'remote-window-locked-toolbar' ? 304 : 960,42);
    });
    try {
      const target = makeTarget('compact', 'Editor', 'app-window');
      render(<RemoteWindowOverlay activeSessionId="compact-session" requestTargets={async () => ({requestId:'compact',targets:[target]})} />);
      fireEvent.click(screen.getByRole('button', {name:'打开远程窗口'}));
      fireEvent.click(await screen.findByTestId('remote-window-target-compact'));
      expect(screen.getByRole('button', { name: '布局' })).toBeTruthy();
      expect(screen.getByRole('button', { name: '目标' })).toBeTruthy();
      expect(screen.queryByTestId('remote-window-primary-actions')).toBeNull();
      expect(screen.queryByTestId('remote-window-more-toggle')).toBeNull();
      const layout = getLayoutActionByRole('退出串流');
      expect(layout).toBeTruthy();
      expect(layout.getAttribute('aria-label')).toBe('退出串流');
      const more = getToolsActionByTestId('remote-window-more-toggle');
      fireEvent.click(more);
      const sheet = screen.getByTestId('remote-window-stream-status-panel');
      expect(sheet.contains(screen.getByTestId('remote-window-floating-toggle'))).toBe(true);
      expect(sheet.contains(screen.getByTestId('remote-window-quality-direction-toggle'))).toBe(true);
      width.mockReturnValue(new DOMRect(0,0,960,42));
      fireEvent(window,new Event('resize'));
      expect(screen.getByRole('button', { name: '布局' })).toBeTruthy();
      expect(screen.getByRole('button', { name: '目标' })).toBeTruthy();
    } finally { width.mockRestore(); }
  });

  it('groups stream controls under their corner and keeps one labelled local-exit control', async () => {
    const requestTargets = vi.fn(async () => ({
      requestId: 'rw-control-groups',
      targets: [makeTarget('app-groups', 'TextEdit', 'app-window')],
    }));

    render(<RemoteWindowOverlay activeSessionId="session-groups" requestTargets={requestTargets} />);
    fireEvent.click(screen.getByRole('button', { name: '打开远程窗口' }));
    fireEvent.click(await screen.findByTestId('remote-window-target-app-groups'));

    expect(screen.queryByTestId('remote-window-primary-actions')).toBeNull();
    expect(screen.queryByTestId('remote-window-control-strip')).toBeNull();
    const layout = getLayoutActionByRole('退出串流');
    const mode = screen.getByTestId('remote-window-input-mode-toggle');
    const displayMode = screen.getByTestId('remote-window-display-mode-toggle');
    const fontScale = screen.getByTestId('remote-window-font-scale-toggle');
    expect(layout).toBeTruthy();
    expect(screen.getByTestId('remote-window-input-mode-toggle')).toBeTruthy();
    expect(screen.queryByLabelText('调起远程窗口键盘')).toBeNull();
    expect(screen.queryByTestId('remote-window-orientation-toggle')).toBeNull();
    expect(screen.getByTestId('remote-window-quality-direction-toggle')).toBeTruthy();
    expect(screen.getByTestId('remote-window-display-mode-toggle')).toBeTruthy();
    expect(screen.getByTestId('remote-window-font-scale-toggle')).toBeTruthy();

    const exit = screen.getByTestId('remote-window-exit-stream');
    expect(exit.textContent).toContain('×');
    expect(screen.getByTestId('remote-window-corner-panel-layout').contains(exit)).toBe(true);
    expect(screen.getByRole('button', { name: '工具' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '输入' })).toBeTruthy();
    const tools = getToolsActionByTestId('remote-window-more-toggle');
    expect(screen.getByLabelText('截屏远程窗口')).toBeTruthy();
    expect(tools).toBeTruthy();
    expect(screen.queryByLabelText('关闭远程窗口')).toBeNull();
    expect(screen.queryByTestId('remote-window-zoom-toggle')).toBeNull();
    expect(Number.parseFloat(mode.style.minHeight)).toBeGreaterThanOrEqual(34);
    expect(Number.parseFloat(displayMode.style.minHeight)).toBeGreaterThanOrEqual(34);
    expect(Number.parseFloat(fontScale.style.minHeight)).toBeGreaterThanOrEqual(34);

    // The existing destructive close intent stays reachable inside More.
    fireEvent.click(getToolsActionByTestId('remote-window-more-toggle'));
    expect(screen.getByTestId('remote-window-remote-close')).toBeTruthy();
  });

  it('keeps stream actions reachable through four corner entries and opens only the selected corner', async () => {
    const target = makeTarget('app-four-corners', 'TextEdit', 'app-window');
    const requestKeyboard = vi.fn();
    render(<RemoteWindowOverlay
      activeSessionId="session-four-corners"
      requestTargets={async () => ({ requestId: 'four-corners', targets: [target] })}
      onRequestKeyboard={requestKeyboard}
    />);
    fireEvent.click(screen.getByRole('button', { name: '打开远程窗口' }));
    fireEvent.click(await screen.findByTestId('remote-window-target-app-four-corners'));

    const layout = await screen.findByRole('button', { name: '布局' });
    const targets = screen.getByRole('button', { name: '目标' });
    const tools = screen.getByRole('button', { name: '工具' });
    const input = screen.getByRole('button', { name: '输入' });
    expect(layout.getAttribute('aria-expanded')).toBe('false');
    expect(targets.getAttribute('aria-expanded')).toBe('false');
    expect(tools.getAttribute('aria-expanded')).toBe('false');
    expect(input.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByTestId('remote-window-control-strip')).toBeNull();

    fireEvent.click(layout);
    expect(screen.getByTestId('remote-window-corner-panel-layout').contains(layout)).toBe(true);
    expect(screen.getByTestId('remote-window-corner-panel-layout').querySelector('[aria-label="打开浮窗"]')).toBeTruthy();
    fireEvent.click(targets);
    expect(screen.queryByTestId('remote-window-corner-panel-layout')).toBeNull();
    const targetCard = screen.getByTestId('remote-window-corner-target-card');
    expect(targetCard.contains(targets)).toBe(true);
    expect(targetCard.contains(screen.getByTestId('remote-window-active-app-switch-list'))).toBe(true);
    expect(screen.queryByTestId('remote-window-app-switch-portal')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '工具' }));
    expect(screen.getByTestId('remote-window-corner-target-card')).toBeTruthy();
    expect(screen.queryByTestId('remote-window-active-app-switch-list')).toBeNull();
    expect(screen.getByTestId('remote-window-active-app-switch-button').getAttribute('aria-expanded')).toBe('false');
    expect(screen.getByTestId('remote-window-corner-panel-tools')).toBeTruthy();
    expect(screen.getByTestId('remote-window-own-quickbar-dock')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '输入' }));
    expect(screen.queryByTestId('remote-window-corner-panel-tools')).toBeNull();
    expect(screen.getByTestId('remote-window-input-fav-dock')).toBeTruthy();
    expect(requestKeyboard).toHaveBeenCalledTimes(1);
    expect(requestKeyboard).toHaveBeenCalledWith('composer');
    expect(document.activeElement).toBe(screen.getByTestId('remote-window-standalone-input'));
  });

  it('keeps fullscreen toolbar chrome inside one safe-area boundary ahead of the video surface', async () => {
    const requestTargets = vi.fn(async () => ({
      requestId: 'rw-toolbar-layout',
      targets: [makeTarget('app-1', 'TextEdit', 'app-window')],
    }));

    render(<RemoteWindowOverlay activeSessionId="session-toolbar-layout" requestTargets={requestTargets} />);
    fireEvent.click(screen.getByRole('button', { name: '打开远程窗口' }));
    fireEvent.click(await screen.findByTestId('remote-window-target-app-1'));
    await waitFor(() => {
      expect(screen.getByTestId('remote-window-locked-overlay').getAttribute('data-mode')).toBe('fullscreen');
    });
    await waitFor(() => {
      expect(screen.getByTestId('remote-window-locked-overlay').getAttribute('data-mode')).toBe('fullscreen');
    });

    const toolbar = screen.getByTestId('remote-window-locked-toolbar');
    const surface = screen.getByTestId('remote-window-video-surface');
    const topBar = screen.getByTestId('remote-window-drag-handle');
    const status = screen.getByTestId('remote-window-toolbar-status');
    const corners = screen.getByTestId('remote-window-corner-entries');

    expect(styles.fullscreenOverlay.paddingTop).toContain('safe-area-inset-top');
    expect(styles.fullscreenOverlay.paddingInline).toBe(0);
    expect(toolbar.getAttribute('style')).toContain('safe-area-inset-left');
    expect(toolbar.getAttribute('style')).toContain('safe-area-inset-right');
    expect(topBar.getAttribute('style')).not.toContain('safe-area-inset');
    expect(status.getAttribute('style')).not.toContain('safe-area-inset');
    expect(toolbar.style.flex).toBe('0 0 auto');
    expect(toolbar.compareDocumentPosition(surface) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.queryByTestId('remote-window-fullscreen-stream-debug')).toBeNull();

    expect(corners.querySelector('[aria-label="布局"]')).toBeTruthy();
    expect(corners.querySelector('[aria-label="目标"]')).toBeTruthy();
    expect(screen.getByRole('button', { name: '工具' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '输入' })).toBeTruthy();

    Object.defineProperty(toolbar, 'getBoundingClientRect', {
      configurable: true,
      value: () => ({ top: 16, bottom: 156, left: 0, right: 390, width: 390, height: 140 }),
    });
    Object.defineProperty(surface, 'getBoundingClientRect', {
      configurable: true,
      value: () => ({ top: 156, bottom: 844, left: 0, right: 390, width: 390, height: 688 }),
    });
    const toolbarRect = toolbar.getBoundingClientRect();
    const surfaceRect = surface.getBoundingClientRect();
    expect(surfaceRect.top).toBeGreaterThanOrEqual(toolbarRect.bottom);
  });

  it('keeps the overlay alive and sends zero wire when the remote close confirm is cancelled', async () => {
    const sendInput = vi.fn();
    const stopStream = vi.fn();
    const closeRemoteWindowStream = vi.fn(async () => ({ status: 'closed' as const }));
    const startStream = vi.fn(async (_sessionId: string, _target: RemoteWindowStreamTargetManifest, streamId: string) => ({
      streamId,
      mediaStream: { id: 'remote-close-cancel-stream' } as MediaStream,
    }));
    const requestTargets = vi.fn(async () => ({
      requestId: 'rw-remote-close-cancel',
      targets: [makeTarget('app-remote-close-cancel', 'TextEdit', 'app-window')],
    }));

    render(
      <RemoteWindowOverlay
        activeSessionId="session-remote-close-cancel"
        requestTargets={requestTargets}
        startStream={startStream}
        stopStream={stopStream}
        sendInput={sendInput}
        closeRemoteWindowStream={closeRemoteWindowStream}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: '打开远程窗口' }));
    fireEvent.click(await screen.findByTestId('remote-window-target-app-remote-close-cancel'));
    await screen.findByTestId('remote-window-video');

    fireEvent.click(getToolsActionByTestId('remote-window-more-toggle'));
    fireEvent.click(screen.getByTestId('remote-window-remote-close'));

    const dialog = await screen.findByTestId('zterm-dialog');
    expect(dialog.getAttribute('data-tone')).toBe('warning');
    fireEvent.click(screen.getByTestId('zterm-dialog-cancel'));

    await waitFor(() => {
      expect(screen.queryByTestId('zterm-dialog')).toBeNull();
    });
    expect(closeRemoteWindowStream).not.toHaveBeenCalled();
    expect(actionRemoteInputPayloads(sendInput)).toHaveLength(0);
    expect(stopStream).not.toHaveBeenCalled();
    expect(screen.getByTestId('remote-window-locked-overlay')).toBeTruthy();
    expect(screen.getByTestId('remote-window-video')).toBeTruthy();
  });

  it('routes a confirmed remote close through the typed control path with stream/target correlation and exits the local stream once', async () => {
    const sendInput = vi.fn();
    const stopStream = vi.fn();
    let resolveClose: ((value: { status: 'closed' }) => void) | null = null;
    const closeRemoteWindowStream = vi.fn(
      () => new Promise<{ status: 'closed' }>((resolve) => { resolveClose = resolve; }),
    );
    const startStream = vi.fn(async (_sessionId: string, _target: RemoteWindowStreamTargetManifest, streamId: string) => ({
      streamId,
      mediaStream: { id: 'remote-close-typed-stream' } as MediaStream,
    }));
    const requestTargets = vi.fn(async () => ({
      requestId: 'rw-remote-close-typed',
      targets: [makeTarget('app-remote-close-typed', 'TextEdit', 'app-window')],
    }));

    render(
      <RemoteWindowOverlay
        activeSessionId="session-remote-close-typed"
        requestTargets={requestTargets}
        startStream={startStream}
        stopStream={stopStream}
        sendInput={sendInput}
        closeRemoteWindowStream={closeRemoteWindowStream}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: '打开远程窗口' }));
    fireEvent.click(await screen.findByTestId('remote-window-target-app-remote-close-typed'));
    await screen.findByTestId('remote-window-video');

    fireEvent.click(getToolsActionByTestId('remote-window-more-toggle'));
    fireEvent.click(screen.getByTestId('remote-window-remote-close'));
    await screen.findByTestId('zterm-dialog');
    fireEvent.click(screen.getByTestId('zterm-dialog-confirm'));

    await waitFor(() => {
      expect(closeRemoteWindowStream).toHaveBeenCalledTimes(1);
    });
    const [sessionId, streamId, targetId] = closeRemoteWindowStream.mock.calls[0] as unknown as [string, string, string];
    expect(sessionId).toBe('session-remote-close-typed');
    expect(streamId).toMatch(/^rw-stream-/);
    expect(targetId).toBe('app-remote-close-typed');
    // The overlay never injects a `close-window` input, and no local teardown happens while the request is pending.
    expect(actionRemoteInputPayloads(sendInput)).toHaveLength(0);
    expect(stopStream).not.toHaveBeenCalled();
    expect(screen.getByTestId('remote-window-locked-overlay')).toBeTruthy();

    await act(async () => {
      resolveClose?.({ status: 'closed' });
    });
    await waitFor(() => {
      expect(screen.queryByTestId('remote-window-locked-overlay')).toBeNull();
    });
    expect(stopStream).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('remote-window-video')).toBeNull();
  });

  it.each([
    { status: 'not_closed' as const, tone: 'error' },
    { status: 'unverified' as const, tone: 'error' },
    { status: 'failed' as const, tone: 'error' },
    { status: 'unsupported' as const, tone: 'warning' },
  ])('keeps the overlay usable after a $status remote close outcome', async ({ status, tone }) => {
    const stopStream = vi.fn();
    const closeRemoteWindowStream = vi.fn(async () => ({ status }));
    const startStream = vi.fn(async (_sessionId: string, _target: RemoteWindowStreamTargetManifest, streamId: string) => ({
      streamId,
      mediaStream: { id: `remote-close-${status}-stream` } as MediaStream,
    }));
    const requestTargets = vi.fn(async () => ({
      requestId: `rw-remote-close-${status}`,
      targets: [makeTarget(`app-remote-close-${status}`, 'TextEdit', 'app-window')],
    }));

    render(
      <RemoteWindowOverlay
        activeSessionId={`session-remote-close-${status}`}
        requestTargets={requestTargets}
        startStream={startStream}
        stopStream={stopStream}
        closeRemoteWindowStream={closeRemoteWindowStream}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: '打开远程窗口' }));
    fireEvent.click(await screen.findByTestId(`remote-window-target-app-remote-close-${status}`));
    await screen.findByTestId('remote-window-video');

    fireEvent.click(getToolsActionByTestId('remote-window-more-toggle'));
    fireEvent.click(screen.getByTestId('remote-window-remote-close'));
    await screen.findByTestId('zterm-dialog');
    fireEvent.click(screen.getByTestId('zterm-dialog-confirm'));

    await waitFor(() => {
      expect(closeRemoteWindowStream).toHaveBeenCalledTimes(1);
    });
    await waitFor(() => {
      expect(screen.getByTestId('zterm-dialog').getAttribute('data-tone')).toBe(tone);
    });
    // A non-`closed` outcome never tears the local overlay or stream down.
    expect(stopStream).not.toHaveBeenCalled();
    expect(screen.getByTestId('remote-window-locked-overlay')).toBeTruthy();
    expect(screen.getByTestId('remote-window-video')).toBeTruthy();

    if (status === 'unsupported') {
      // Unsupported has no retry: the only way out is the explicit local exit.
      fireEvent.click(screen.getByTestId('zterm-dialog-confirm'));
      await waitFor(() => {
        expect(screen.queryByTestId('remote-window-locked-overlay')).toBeNull();
      });
      expect(stopStream).toHaveBeenCalledTimes(1);
      expect(closeRemoteWindowStream).toHaveBeenCalledTimes(1);
      return;
    }

    // Every retryable outcome keeps a working retry that re-issues the typed close request.
    fireEvent.click(screen.getByTestId('zterm-dialog-confirm'));
    await waitFor(() => {
      expect(closeRemoteWindowStream).toHaveBeenCalledTimes(2);
    });
    expect(screen.getByTestId('remote-window-locked-overlay')).toBeTruthy();
    expect(stopStream).not.toHaveBeenCalled();
  });

  it('resizes the floating overlay from the edge while preserving the source aspect ratio', async () => {
    const requestTargets = vi.fn(async () => ({
      requestId: 'rw-1',
      targets: [makeTarget('pane-1', 'zterm pane', 'iterm2-pane')],
    }));

    render(<RemoteWindowOverlay activeSessionId="session-1" requestTargets={requestTargets} />);

    fireEvent.click(screen.getByRole('button', { name: '打开远程窗口' }));
    await expandItermPaneGroup();
    fireEvent.click(screen.getByTestId('remote-window-target-pane-1'));
    clickLayoutAction('打开浮窗');

    const overlay = screen.getByTestId('remote-window-locked-overlay');
    const surface = screen.getByTestId('remote-window-video-surface');
    const resizeHandle = screen.getByTestId('remote-window-resize-handle');
    Object.defineProperty(overlay, 'getBoundingClientRect', {
      configurable: true,
      value: () => ({
        x: 600,
        y: 420,
        left: 600,
        top: 420,
        right: 960,
        bottom: 714,
        width: 360,
        height: 294,
        toJSON: () => ({}),
      }),
    });
    const setPointerCapture = vi.fn();
    const releasePointerCapture = vi.fn();
    Object.defineProperty(resizeHandle, 'setPointerCapture', { value: setPointerCapture, configurable: true });
    Object.defineProperty(resizeHandle, 'releasePointerCapture', { value: releasePointerCapture, configurable: true });

    fireEvent.pointerDown(resizeHandle, { pointerId: 8, pointerType: 'touch', clientX: 600, clientY: 560, button: 0 });
    fireEvent.pointerMove(resizeHandle, { pointerId: 8, pointerType: 'touch', clientX: 540, clientY: 560, button: 0 });
    fireEvent.pointerUp(resizeHandle, { pointerId: 8, pointerType: 'touch', clientX: 540, clientY: 560, button: 0 });

    expect(overlay.style.width).toBe('420px');
    expect(overlay.style.transform).toBe('translate(0px, 0px)');
    expect(surface.style.aspectRatio).toBe('800 / 560');
    expect(surface.style.height).toBe('294px');
    expect(setPointerCapture).toHaveBeenCalledWith(8);
    expect(releasePointerCapture).toHaveBeenCalledWith(8);

    const toolbar = screen.getByTestId('remote-window-drag-handle');
    Object.defineProperty(overlay, 'getBoundingClientRect', {
      configurable: true,
      value: () => ({
        x: 540,
        y: 420,
        left: 540,
        top: 420,
        right: 960,
        bottom: 756,
        width: 420,
        height: 336,
        toJSON: () => ({}),
      }),
    });

    fireEvent.pointerDown(toolbar, { pointerId: 9, clientX: 700, clientY: 440 });
    fireEvent.pointerMove(toolbar, { pointerId: 9, clientX: 660, clientY: 410 });
    fireEvent.pointerUp(toolbar, { pointerId: 9, clientX: 660, clientY: 410 });

    expect(overlay.style.transform).toBe('translate(-40px, -30px)');
  });

  it('resizes the floating overlay from the right-bottom corner while keeping the left edge stable', async () => {
    const requestTargets = vi.fn(async () => ({
      requestId: 'rw-1',
      targets: [makeTarget('pane-1', 'zterm pane', 'iterm2-pane')],
    }));

    render(<RemoteWindowOverlay activeSessionId="session-1" requestTargets={requestTargets} />);

    fireEvent.click(screen.getByRole('button', { name: '打开远程窗口' }));
    await expandItermPaneGroup();
    fireEvent.click(screen.getByTestId('remote-window-target-pane-1'));
    clickLayoutAction('打开浮窗');

    const overlay = screen.getByTestId('remote-window-locked-overlay');
    const surface = screen.getByTestId('remote-window-video-surface');
    const resizeHandle = screen.getByTestId('remote-window-resize-handle-right');
    Object.defineProperty(overlay, 'getBoundingClientRect', {
      configurable: true,
      value: () => ({
        x: 540,
        y: 420,
        left: 540,
        top: 420,
        right: 900,
        bottom: 714,
        width: 360,
        height: 294,
        toJSON: () => ({}),
      }),
    });
    const setPointerCapture = vi.fn();
    const releasePointerCapture = vi.fn();
    Object.defineProperty(resizeHandle, 'setPointerCapture', { value: setPointerCapture, configurable: true });
    Object.defineProperty(resizeHandle, 'releasePointerCapture', { value: releasePointerCapture, configurable: true });

    fireEvent.pointerDown(resizeHandle, { pointerId: 18, pointerType: 'touch', clientX: 900, clientY: 714, button: 0 });
    fireEvent.pointerMove(resizeHandle, { pointerId: 18, pointerType: 'touch', clientX: 960, clientY: 714, button: 0 });
    fireEvent.pointerUp(resizeHandle, { pointerId: 18, pointerType: 'touch', clientX: 960, clientY: 714, button: 0 });

    expect(overlay.style.width).toBe('420px');
    expect(overlay.style.transform).toBe('translate(60px, 0px)');
    expect(surface.style.aspectRatio).toBe('800 / 560');
    expect(surface.style.height).toBe('294px');
    expect(setPointerCapture).toHaveBeenCalledWith(18);
    expect(releasePointerCapture).toHaveBeenCalledWith(18);
  });

  it('caps floating resize so the toolbar remains reachable after enlargement', async () => {
    const requestTargets = vi.fn(async () => ({
      requestId: 'rw-1',
      targets: [makeTarget('pane-1', 'zterm pane', 'iterm2-pane')],
    }));

    render(<RemoteWindowOverlay activeSessionId="session-1" requestTargets={requestTargets} />);

    fireEvent.click(screen.getByRole('button', { name: '打开远程窗口' }));
    await expandItermPaneGroup();
    fireEvent.click(screen.getByTestId('remote-window-target-pane-1'));
    clickLayoutAction('打开浮窗');

    const overlay = screen.getByTestId('remote-window-locked-overlay');
    const toolbar = screen.getByTestId('remote-window-drag-handle');
    const resizeHandle = screen.getByTestId('remote-window-resize-handle-right');
    Object.defineProperty(overlay, 'getBoundingClientRect', {
      configurable: true,
      value: () => ({
        x: 540,
        y: 20,
        left: 540,
        top: 20,
        right: 960,
        bottom: 356,
        width: 420,
        height: 336,
        toJSON: () => ({}),
      }),
    });

    fireEvent.pointerDown(resizeHandle, { pointerId: 28, pointerType: 'touch', clientX: 960, clientY: 356, button: 0 });
    fireEvent.pointerMove(resizeHandle, { pointerId: 28, pointerType: 'touch', clientX: 1100, clientY: 356, button: 0 });
    fireEvent.pointerUp(resizeHandle, { pointerId: 28, pointerType: 'touch', clientX: 1100, clientY: 356, button: 0 });

    expect(Number.parseFloat(overlay.style.width)).toBeLessThanOrEqual(426);

    Object.defineProperty(overlay, 'getBoundingClientRect', {
      configurable: true,
      value: () => ({
        x: 546,
        y: 8,
        left: 546,
        top: 8,
        right: 972,
        bottom: 356,
        width: 426,
        height: 348,
        toJSON: () => ({}),
      }),
    });

    fireEvent.pointerDown(toolbar, { pointerId: 29, clientX: 700, clientY: 24 });
    fireEvent.pointerMove(toolbar, { pointerId: 29, clientX: 700, clientY: 44 });
    fireEvent.pointerUp(toolbar, { pointerId: 29, clientX: 700, clientY: 44 });

    expect(overlay.style.transform).toBe('translate(6px, 68px)');
  });

  it('does not move the overlay from toolbar pointer gestures in fullscreen', async () => {
    const requestTargets = vi.fn(async () => ({
      requestId: 'rw-1',
      targets: [makeTarget('pane-1', 'zterm pane', 'iterm2-pane')],
    }));

    render(<RemoteWindowOverlay activeSessionId="session-1" requestTargets={requestTargets} />);

    fireEvent.click(screen.getByRole('button', { name: '打开远程窗口' }));
    await expandItermPaneGroup();
    fireEvent.click(screen.getByTestId('remote-window-target-pane-1'));

    const overlay = screen.getByTestId('remote-window-locked-overlay');
    const toolbar = screen.getByTestId('remote-window-drag-handle');
    fireEvent.pointerDown(toolbar, { pointerId: 2, clientX: 300, clientY: 20 });
    fireEvent.pointerMove(window, { pointerId: 2, clientX: 100, clientY: 120 });
    fireEvent.pointerUp(window, { pointerId: 2, clientX: 100, clientY: 120 });

    expect(overlay.getAttribute('data-mode')).toBe('fullscreen');
    expect(overlay.style.transform).toBe('');
  });

  it('maps video surface pointer input to selected remote window coordinates', async () => {
    const mediaStream = { id: 'media-stream-1' } as MediaStream;
    const sendInput = vi.fn();
    const requestTargets = vi.fn(async () => ({
      requestId: 'rw-1',
      targets: [makeTarget('app-1', 'TextEdit', 'app-window')],
    }));
    const startStream = vi.fn(async (_sessionId: string, _target: RemoteWindowStreamTargetManifest, streamId: string) => ({
      streamId,
      mediaStream,
    }));

    render(
      <RemoteWindowOverlay
        activeSessionId="session-1"
        requestTargets={requestTargets}
        startStream={startStream}
        sendInput={sendInput}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: '打开远程窗口' }));
    await screen.findByTestId('remote-window-target-app-1');
    fireEvent.click(screen.getByTestId('remote-window-target-app-1'));
    await screen.findByTestId('remote-window-video');
    expect(sendInput).not.toHaveBeenCalled();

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

    fireEvent.pointerDown(surface, { pointerId: 7, pointerType: 'touch', clientX: 100, clientY: 50, button: 0, buttons: 1 });
    fireEvent.pointerUp(surface, { pointerId: 7, pointerType: 'touch', clientX: 100, clientY: 50, button: 0, buttons: 0 });

    await waitForActionRemoteInputCount(sendInput, 1);
    expectNoRemoteInputFocus(sendInput);
    expectEveryRemoteInputIsActionOnly(sendInput);
    expect(remoteInputPayloads(sendInput).map((payload) => payload.event.kind)).toEqual([
      'click',
    ]);
    const inputPayloads = actionRemoteInputPayloads(sendInput);
    expect(inputPayloads).toHaveLength(1);
    expect(sendInput.mock.calls[0][0]).toBe('session-1');
    expect(inputPayloads[0]).toMatchObject({
      streamId: expect.stringMatching(/^rw-stream-/),
      targetId: 'app-1',
      event: {
        kind: 'click',
        pointerId: 7,
        button: 'left',
        normalizedX: 0.5,
        normalizedY: 0.5,
        x: 410,
        y: 320,
      },
    });
  });

  it('maps a touch drag on the video surface to realtime remote scroll', async () => {
    const mediaStream = { id: 'media-stream-1' } as MediaStream;
    const sendInput = vi.fn();
    const requestTargets = vi.fn(async () => ({
      requestId: 'rw-1',
      targets: [makeTarget('app-1', 'TextEdit', 'app-window')],
    }));
    const startStream = vi.fn(async (_sessionId: string, _target: RemoteWindowStreamTargetManifest, streamId: string) => ({
      streamId,
      mediaStream,
    }));

    render(
      <RemoteWindowOverlay
        activeSessionId="session-1"
        requestTargets={requestTargets}
        startStream={startStream}
        sendInput={sendInput}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: '打开远程窗口' }));
    await screen.findByTestId('remote-window-target-app-1');
    fireEvent.click(screen.getByTestId('remote-window-target-app-1'));
    await screen.findByTestId('remote-window-video');
    expect(sendInput).not.toHaveBeenCalled();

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

    fireEvent.pointerDown(surface, { pointerId: 21, pointerType: 'touch', clientX: 100, clientY: 70, button: 0, buttons: 1 });
    fireEvent.pointerMove(surface, { pointerId: 21, pointerType: 'touch', clientX: 100, clientY: 40, button: 0, buttons: 1 });
    fireEvent.pointerUp(surface, { pointerId: 21, pointerType: 'touch', clientX: 100, clientY: 40, button: 0, buttons: 0 });
    await waitForActionRemoteInputCount(sendInput, 1);
    expectEveryRemoteInputIsActionOnly(sendInput);
    const dragEvent = remoteInputPayloads(sendInput)[0]?.event;
    expect(dragEvent?.kind).toBe('scroll');

    expect(actionRemoteInputPayloads(sendInput).map((payload) => payload.event)).toEqual([
      expect.objectContaining({
        kind: 'scroll',
        unit: 'pixel',
        normalizedX: expect.any(Number),
        normalizedY: expect.any(Number),
      }),
    ]);
  });

  it('marks the active stream failed when the daemon reports that the stream is missing', async () => {
    const mediaStream = { id: 'media-stream-1' } as MediaStream;
    const requestTargets = vi.fn(async () => ({
      requestId: 'rw-1',
      targets: [makeTarget('app-1', 'TextEdit', 'app-window')],
    }));
    const startStream = vi.fn(async (_sessionId: string, _target: RemoteWindowStreamTargetManifest, streamId: string) => ({
      streamId,
      mediaStream,
    }));
    const props = {
      activeSessionId: 'session-1',
      requestTargets,
      startStream,
    };
    const { rerender } = render(
      <RemoteWindowOverlay
        {...props}
        streamInvalidation={null}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: '打开远程窗口' }));
    await screen.findByTestId('remote-window-target-app-1');
    fireEvent.click(screen.getByTestId('remote-window-target-app-1'));
    await screen.findByTestId('remote-window-video');
    await waitFor(() => {
      expect(startStream).toHaveBeenCalledTimes(1);
    });
    const streamId = startStream.mock.calls[0]?.[2] || '';
    expect(streamId).toEqual(expect.stringMatching(/^rw-stream-/));

    rerender(
      <RemoteWindowOverlay
        {...props}
        streamInvalidation={{
          streamId,
          message: 'remote window stream is not active',
          nonce: 1,
        }}
      />,
    );

    await waitFor(() => {
      expect(screen.getByTestId('remote-window-stream-error').textContent).toContain('remote window stream is not active');
    });
    expect(screen.queryByTestId('remote-window-video')).toBeNull();
  });

  it('maps an unzoomed touch drag to realtime scroll without release replay', async () => {
    const mediaStream = { id: 'media-stream-1' } as MediaStream;
    const sendInput = vi.fn();
    const requestTargets = vi.fn(async () => ({
      requestId: 'rw-1',
      targets: [makeTarget('app-1', 'TextEdit', 'app-window')],
    }));
    const startStream = vi.fn(async (_sessionId: string, _target: RemoteWindowStreamTargetManifest, streamId: string) => ({
      streamId,
      mediaStream,
    }));

    render(
      <RemoteWindowOverlay
        activeSessionId="session-1"
        requestTargets={requestTargets}
        startStream={startStream}
        sendInput={sendInput}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: '打开远程窗口' }));
    await screen.findByTestId('remote-window-target-app-1');
    fireEvent.click(screen.getByTestId('remote-window-target-app-1'));
    await screen.findByTestId('remote-window-video');
    expect(sendInput).not.toHaveBeenCalled();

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

    fireEvent.pointerDown(surface, { pointerId: 22, pointerType: 'touch', clientX: 120, clientY: 80, button: 0, buttons: 1 });
    fireEvent.pointerMove(surface, { pointerId: 22, pointerType: 'touch', clientX: 120, clientY: 64, button: 0, buttons: 1 });
    fireEvent.pointerMove(surface, { pointerId: 22, pointerType: 'touch', clientX: 120, clientY: 52, button: 0, buttons: 1 });
    fireEvent.pointerMove(surface, { pointerId: 22, pointerType: 'touch', clientX: 120, clientY: 40, button: 0, buttons: 1 });
    fireEvent.pointerUp(surface, { pointerId: 22, pointerType: 'touch', clientX: 120, clientY: 40, button: 0, buttons: 0 });
    await waitForActionRemoteInputCount(sendInput, 3);
    expectEveryRemoteInputIsActionOnly(sendInput);
    const events = actionRemoteInputPayloads(sendInput).map((payload) => payload.event);
    expect(events).toHaveLength(3);
    expect(events.every((event) => event.kind === 'scroll')).toBe(true);
  });

  it('keeps move-phase scroll valid and emits no delayed release replay', async () => {
    const mediaStream = { id: 'media-stream-1' } as MediaStream;
    const sendInput = vi.fn();
    const requestTargets = vi.fn(async () => ({
      requestId: 'rw-1',
      targets: [makeTarget('app-1', 'TextEdit', 'app-window')],
    }));
    const startStream = vi.fn(async (_sessionId: string, _target: RemoteWindowStreamTargetManifest, streamId: string) => ({
      streamId,
      mediaStream,
    }));

    render(
      <RemoteWindowOverlay
        activeSessionId="session-1"
        requestTargets={requestTargets}
        startStream={startStream}
        sendInput={sendInput}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: '打开远程窗口' }));
    await screen.findByTestId('remote-window-target-app-1');
    fireEvent.click(screen.getByTestId('remote-window-target-app-1'));
    await screen.findByTestId('remote-window-video');
    expect(sendInput).not.toHaveBeenCalled();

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

    vi.useFakeTimers();
    vi.setSystemTime(1_000);
    fireEvent.pointerDown(surface, { pointerId: 23, pointerType: 'touch', clientX: 120, clientY: 80, button: 0, buttons: 1 });
    vi.advanceTimersByTime(20);
    fireEvent.pointerMove(surface, { pointerId: 23, pointerType: 'touch', clientX: 120, clientY: 40, button: 0, buttons: 1 });
    expect(sendInput).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1_001);
    fireEvent.pointerUp(surface, { pointerId: 23, pointerType: 'touch', clientX: 120, clientY: 40, button: 0, buttons: 0 });

    expect(sendInput).toHaveBeenCalledTimes(1);
  });

  it('sizes the receiver projection from daemon capture frame aspect after stream start', async () => {
    const mediaStream = { id: 'media-stream-1' } as MediaStream;
    const target = makeTarget('app-1', 'TextEdit', 'app-window');
    target.videoTarget.cropRectTopLeftPx = { x: 10, y: 40, width: 800, height: 600 };
    const requestTargets = vi.fn(async () => ({
      requestId: 'rw-1',
      targets: [target],
    }));
    const startStream = vi.fn(async (_sessionId: string, _target: RemoteWindowStreamTargetManifest, streamId: string) => ({
      streamId,
      mediaStream,
      started: makeStartedPayload(streamId, target.streamTargetId, 640, 360),
    }));

    render(
      <RemoteWindowOverlay
        activeSessionId="session-1"
        requestTargets={requestTargets}
        startStream={startStream}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: '打开远程窗口' }));
    await screen.findByTestId('remote-window-target-app-1');
    fireEvent.click(screen.getByTestId('remote-window-target-app-1'));

    await screen.findByTestId('remote-window-video');
    fireEvent.click(getLayoutActionByRole('打开浮窗'));
    const surface = screen.getByTestId('remote-window-video-surface');
    await waitFor(() => {
      expect(surface.style.aspectRatio).toBe('640 / 360');
    });
  });

  it('sends unzoomed fullscreen touch drag as realtime scroll even when the IME inset is present', async () => {
    const mediaStream = { id: 'media-stream-1' } as MediaStream;
    const sendInput = vi.fn();
    const requestTargets = vi.fn(async () => ({
      requestId: 'rw-1',
      targets: [makeTarget('app-1', 'TextEdit', 'app-window')],
    }));
    const startStream = vi.fn(async (_sessionId: string, _target: RemoteWindowStreamTargetManifest, streamId: string) => ({
      streamId,
      mediaStream,
    }));

    render(
      <RemoteWindowOverlay
        activeSessionId="session-1"
        requestTargets={requestTargets}
        startStream={startStream}
        sendInput={sendInput}
        bottomInsetPx={280}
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
        right: 300,
        bottom: 500,
        width: 300,
        height: 500,
        toJSON: () => ({}),
      }),
    });
    act(() => {
      window.dispatchEvent(new Event('resize'));
    });
    await flushRemoteWindowSurfaceLayout();
    const content = screen.getByTestId('remote-window-video-content');
    const topBeforeScroll = Number.parseFloat(content.style.top || '0');

    fireEvent.pointerDown(surface, { pointerId: 52, pointerType: 'touch', clientX: 120, clientY: 300, button: 0, buttons: 1 });
    fireEvent.pointerMove(surface, { pointerId: 52, pointerType: 'touch', clientX: 120, clientY: 250, button: 0, buttons: 1 });
    fireEvent.pointerUp(surface, { pointerId: 52, pointerType: 'touch', clientX: 120, clientY: 250, button: 0, buttons: 0 });

    await waitForActionRemoteInputCount(sendInput, 1);
    expectNoRemoteInputFocus(sendInput);
    expectEveryRemoteInputIsActionOnly(sendInput);
    expect(actionRemoteInputPayloads(sendInput).map((payload) => payload.event)).toEqual([
      expect.objectContaining({
        kind: 'scroll',
      }),
    ]);
    expect(topBeforeScroll).toEqual(expect.any(Number));
  });

  it('keeps fullscreen video surface interactive for remote input at scale one', async () => {
    const mediaStream = { id: 'media-stream-1' } as MediaStream;
    const sendInput = vi.fn();
    const requestTargets = vi.fn(async () => ({
      requestId: 'rw-1',
      targets: [makeTarget('app-1', 'TextEdit', 'app-window')],
    }));
    const startStream = vi.fn(async (_sessionId: string, _target: RemoteWindowStreamTargetManifest, streamId: string) => ({
      streamId,
      mediaStream,
    }));

    render(
      <RemoteWindowOverlay
        activeSessionId="session-1"
        requestTargets={requestTargets}
        startStream={startStream}
        sendInput={sendInput}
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
        right: 280,
        bottom: 140,
        width: 280,
        height: 140,
        toJSON: () => ({}),
      }),
    });

    fireEvent.pointerDown(surface, { pointerId: 11, pointerType: 'touch', clientX: 140, clientY: 70, button: 0, buttons: 1 });
    fireEvent.pointerUp(surface, { pointerId: 11, pointerType: 'touch', clientX: 140, clientY: 70, button: 0, buttons: 0 });

    await waitForActionRemoteInputCount(sendInput, 1);
    expectNoRemoteInputFocus(sendInput);
    expectEveryRemoteInputIsActionOnly(sendInput);
    const inputPayloads = actionRemoteInputPayloads(sendInput);
    expect(inputPayloads).toHaveLength(1);
    expect(inputPayloads[0]).toMatchObject({
      targetId: 'app-1',
      event: {
        kind: 'click',
        pointerId: 11,
        normalizedX: 0.5,
        normalizedY: 0.5,
      },
    });
  });

  it('keeps fullscreen display geometry local to the projection surface', async () => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 });
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 844 });
    Object.defineProperty(window, 'visualViewport', {
      configurable: true,
      value: { width: 390, height: 844, addEventListener: vi.fn(), removeEventListener: vi.fn() },
    });
    const target = makeTarget('app-1', 'TextEdit', 'app-window');
    target.videoTarget.cropRectTopLeftPx = { x: 10, y: 40, width: 800, height: 600 };
    const mediaStream = { id: 'media-stream-1' } as MediaStream;
    const requestTargets = vi.fn(async () => ({
      requestId: 'rw-1',
      targets: [target],
    }));
    const startStream = vi.fn(async (_sessionId: string, _target: RemoteWindowStreamTargetManifest, streamId: string) => ({
      streamId,
      mediaStream,
    }));
    render(
      <RemoteWindowOverlay
        activeSessionId="session-1"
        requestTargets={requestTargets}
        startStream={startStream}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: '打开远程窗口' }));
    await screen.findByTestId('remote-window-target-app-1');
    fireEvent.click(screen.getByTestId('remote-window-target-app-1'));
    await screen.findByTestId('remote-window-video');

    const overlay = screen.getByTestId('remote-window-locked-overlay');
    const toolbar = screen.getByTestId('remote-window-locked-toolbar');
    const surface = screen.getByTestId('remote-window-video-surface');
    Object.defineProperty(overlay, 'getBoundingClientRect', {
      configurable: true,
      value: () => ({
        x: 0,
        y: 0,
        left: 0,
        top: 0,
        right: 390,
        bottom: 844,
        width: 390,
        height: 844,
        toJSON: () => ({}),
      }),
    });
    Object.defineProperty(toolbar, 'getBoundingClientRect', {
      configurable: true,
      value: () => ({
        x: 0,
        y: 16,
        left: 0,
        top: 16,
        right: 390,
        bottom: 124,
        width: 390,
        height: 108,
        toJSON: () => ({}),
      }),
    });
    Object.defineProperty(surface, 'getBoundingClientRect', {
      configurable: true,
      value: () => ({
        x: 0,
        y: 0,
        left: 0,
        top: 0,
        right: 300,
        bottom: 200,
        width: 300,
        height: 200,
        toJSON: () => ({}),
      }),
    });

    act(() => {
      window.dispatchEvent(new Event('resize'));
    });

    const content = screen.getByTestId('remote-window-video-content');
    await waitFor(() => {
      expect(overlay.getAttribute('data-display-mode')).toBe('fit');
      expect(Number.parseFloat(content.style.left)).toBeCloseTo(16.7, 1);
      expect(Number.parseFloat(content.style.top)).toBeCloseTo(0, 1);
      expect(Number.parseFloat(content.style.width)).toBeCloseTo(266.7, 1);
      expect(Number.parseFloat(content.style.height)).toBeCloseTo(200, 1);
    });

    await waitFor(() => {
      expect(Number.parseFloat(content.style.left)).toBeCloseTo(16.7, 1);
      expect(Number.parseFloat(content.style.top)).toBeCloseTo(0, 1);
      expect(Number.parseFloat(content.style.width)).toBeCloseTo(266.7, 1);
      expect(Number.parseFloat(content.style.height)).toBeCloseTo(200, 1);
    });
    expect(overlay.getAttribute('data-display-mode')).toBe('fit');
    fireEvent.click(getToolsActionByTestId('remote-window-more-toggle'));
    expect(screen.getByTestId('remote-window-fullscreen-display-toggle')).toBeTruthy();
  });

  it('adapts an authorized source only after the explicit fullscreen fill intent', async () => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 });
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 844 });
    Object.defineProperty(window, 'visualViewport', {
      configurable: true,
      value: { width: 390, height: 844, addEventListener: vi.fn(), removeEventListener: vi.fn() },
    });
    const target = makeTarget('app-1', 'TextEdit', 'app-window');
    target.videoTarget.cropRectTopLeftPx = { x: 10, y: 40, width: 800, height: 600 };
    const mediaStream = { id: 'media-stream-1' } as MediaStream;
    const resizeTargetWindow = vi.fn((_sessionId: string, _payload: unknown) => 'resize-fullscreen');
    target.geometryPolicy = 'adapt';
    const requestTargets = vi.fn(async () => ({
      requestId: 'rw-1',
      targets: [target],
    }));
    const startStream = vi.fn(async (_sessionId: string, _target: RemoteWindowStreamTargetManifest, streamId: string) => ({
      streamId,
      mediaStream,
    }));

    render(
      <RemoteWindowOverlay
        activeSessionId="session-1"
        requestTargets={requestTargets}
        startStream={startStream}
        resizeTargetWindow={resizeTargetWindow}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: '打开远程窗口' }));
    await screen.findByTestId('remote-window-target-app-1');
    fireEvent.click(screen.getByTestId('remote-window-target-app-1'));
    await screen.findByTestId('remote-window-video');

    const overlay = screen.getByTestId('remote-window-locked-overlay');
    const toolbar = screen.getByTestId('remote-window-locked-toolbar');
    const surface = screen.getByTestId('remote-window-video-surface');
    Object.defineProperty(overlay, 'getBoundingClientRect', {
      configurable: true,
      value: () => ({
        x: 0,
        y: 0,
        left: 0,
        top: 0,
        right: 1280,
        bottom: 800,
        width: 1280,
        height: 800,
        toJSON: () => ({}),
      }),
    });
    Object.defineProperty(toolbar, 'getBoundingClientRect', {
      configurable: true,
      value: () => ({
        x: 0,
        y: 16,
        left: 0,
        top: 16,
        right: 1280,
        bottom: 100,
        width: 1280,
        height: 100,
        toJSON: () => ({}),
      }),
    });
    Object.defineProperty(surface, 'getBoundingClientRect', {
      configurable: true,
      value: () => ({
        x: 0,
        y: 0,
        left: 0,
        top: 0,
        right: 720,
        bottom: 1293,
        width: 720,
        height: 1293,
        toJSON: () => ({}),
      }),
    });
    await flushRemoteWindowSurfaceLayout();

    await waitFor(() => {
      expect(screen.getByTestId('remote-window-locked-overlay').getAttribute('data-mode')).toBe('fullscreen');
    });
    fireEvent.click(getToolsActionByTestId('remote-window-more-toggle'));
    fireEvent.change(screen.getByTestId('remote-window-display-mode-select'), { target: { value: 'fill' } });
    await waitFor(() => {
      expect(resizeTargetWindow).toHaveBeenCalledWith('session-1', expect.objectContaining({
        targetId: 'app-1',
        event: expect.objectContaining({ kind: 'window-resize' }),
      }));
    });
    const content = screen.getByTestId('remote-window-video-content');
    await waitFor(() => {
      expect(Number.parseFloat(content.style.width)).toBeGreaterThan(0);
    });

    fireEvent.click(getToolsActionByTestId('remote-window-more-toggle'));
    fireEvent.click(screen.getByTestId('remote-window-fullscreen-display-toggle'));
    await waitFor(() => {
      expect(screen.getByTestId('remote-window-locked-overlay').getAttribute('data-mode')).toBe('fullscreen');
    });
    expect(resizeTargetWindow.mock.calls.length).toBeGreaterThanOrEqual(1);
  });

  it('centers the fitted fullscreen projection in the usable overlay area without resizing the remote target', async () => {
    const originalDevicePixelRatio = Object.getOwnPropertyDescriptor(window, 'devicePixelRatio');
    Object.defineProperty(window, 'devicePixelRatio', { configurable: true, value: 2 });
    try {
      const target = makeTarget('app-1', 'TextEdit', 'app-window');
      target.videoTarget.windowBoundsTopLeftPx = { x: 10, y: 20, width: 900, height: 700 };
      target.videoTarget.cropRectTopLeftPx = { x: 10, y: 20, width: 900, height: 700 };
      target.capture.displayBoundsTopLeftPx = { x: 0, y: 0, width: 1920, height: 1080 };
      const resizeTargetWindow = vi.fn((_sessionId: string, _payload: unknown) => 'resize-dpr');
      const requestTargets = vi.fn(async () => ({ requestId: 'rw-dpr', targets: [target] }));
      const startStream = vi.fn(async (_sessionId: string, _target: RemoteWindowStreamTargetManifest, streamId: string) => ({
        streamId,
        mediaStream: { id: streamId } as MediaStream,
      }));

      render(
        <RemoteWindowOverlay
          activeSessionId="session-1"
          requestTargets={requestTargets}
          startStream={startStream}
          resizeTargetWindow={resizeTargetWindow}
        />,
      );

      fireEvent.click(screen.getByRole('button', { name: '打开远程窗口' }));
      fireEvent.click(await screen.findByTestId('remote-window-target-app-1'));
      await screen.findByTestId('remote-window-video');

      const overlay = screen.getByTestId('remote-window-locked-overlay');
      const toolbar = screen.getByTestId('remote-window-locked-toolbar');
      const surface = screen.getByTestId('remote-window-video-surface');
      Object.defineProperty(overlay, 'getBoundingClientRect', {
        configurable: true,
        value: () => ({ x: 0, y: 0, left: 0, top: 0, right: 1280, bottom: 800, width: 1280, height: 800, toJSON: () => ({}) }),
      });
      Object.defineProperty(toolbar, 'getBoundingClientRect', {
        configurable: true,
        value: () => ({ x: 0, y: 16, left: 0, top: 16, right: 1280, bottom: 100, width: 1280, height: 100, toJSON: () => ({}) }),
      });
      Object.defineProperty(surface, 'getBoundingClientRect', {
        configurable: true,
        value: () => ({ x: 0, y: 100, left: 0, top: 100, right: 1280, bottom: 800, width: 1280, height: 700, toJSON: () => ({}) }),
      });
      await flushRemoteWindowSurfaceLayout();

      const content = screen.getByTestId('remote-window-video-content');
      await waitFor(() => {
        expect(Number.parseFloat(content.style.width)).toBeGreaterThan(0);
      });
      // The remote target keeps its own geometry; the fullscreen fill is a
      // purely local projection of the already-captured frame.
      expect(resizeTargetWindow).not.toHaveBeenCalled();

      await waitFor(() => {
        expect(Number.parseFloat(content.style.left)).toBeCloseTo(190, 1);
        expect(Number.parseFloat(content.style.top)).toBeCloseTo(0, 1);
        expect(Number.parseFloat(content.style.width)).toBeCloseTo(900, 1);
        expect(Number.parseFloat(content.style.height)).toBeCloseTo(700, 1);
      });
    } finally {
      if (originalDevicePixelRatio) {
        Object.defineProperty(window, 'devicePixelRatio', originalDevicePixelRatio);
      } else {
        Reflect.deleteProperty(window, 'devicePixelRatio');
      }
    }
  });

  it('does not auto-resize the remote target across mode toggles, an accepted resize ACK, or a re-created stream', async () => {
    const target = makeTarget('app-1', 'TextEdit', 'app-window');
    const resizedTarget: RemoteWindowStreamTargetManifest = {
      ...target,
      videoTarget: {
        ...target.videoTarget,
        windowBoundsTopLeftPx: { x: 10, y: 20, width: 1280, height: 700 },
        cropRectTopLeftPx: { x: 10, y: 20, width: 1280, height: 700 },
      },
    };
    const resizeTargetWindow = vi.fn((_sessionId: string, _payload: unknown) => 'resize-unused');
    const requestTargets = vi.fn(async () => ({ requestId: 'rw-stream-dedupe', targets: [target] }));
    const startStream = vi.fn(async (_sessionId: string, _target: RemoteWindowStreamTargetManifest, streamId: string) => ({
      streamId,
      mediaStream: { id: streamId } as MediaStream,
    }));
    let remoteWindowMessageHandler: ((msg: any) => void) | null = null;
    const onRemoteWindowMessage = vi.fn((handler: (msg: any) => void) => {
      remoteWindowMessageHandler = handler;
      return () => {
        if (remoteWindowMessageHandler === handler) {
          remoteWindowMessageHandler = null;
        }
      };
    });
    const setWideFullscreenRects = () => {
      const overlay = screen.getByTestId('remote-window-locked-overlay');
      const toolbar = screen.getByTestId('remote-window-locked-toolbar');
      const surface = screen.getByTestId('remote-window-video-surface');
      Object.defineProperty(overlay, 'getBoundingClientRect', {
        configurable: true,
        value: () => ({ x: 0, y: 0, left: 0, top: 0, right: 1280, bottom: 800, width: 1280, height: 800, toJSON: () => ({}) }),
      });
      Object.defineProperty(toolbar, 'getBoundingClientRect', {
        configurable: true,
        value: () => ({ x: 0, y: 16, left: 0, top: 16, right: 1280, bottom: 100, width: 1280, height: 100, toJSON: () => ({}) }),
      });
      Object.defineProperty(surface, 'getBoundingClientRect', {
        configurable: true,
        value: () => ({ x: 0, y: 100, left: 0, top: 100, right: 1280, bottom: 800, width: 1280, height: 700, toJSON: () => ({}) }),
      });
    };
    render(
      <RemoteWindowOverlay
        activeSessionId="session-1"
        requestTargets={requestTargets}
        startStream={startStream}
        resizeTargetWindow={resizeTargetWindow}
        onRemoteWindowMessage={onRemoteWindowMessage}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: '打开远程窗口' }));
    fireEvent.click(await screen.findByTestId('remote-window-target-app-1'));
    await screen.findByTestId('remote-window-video');
    setWideFullscreenRects();
    await flushRemoteWindowSurfaceLayout();
    const firstStreamId = startStream.mock.calls[0]?.[2] as string;

    act(() => {
      remoteWindowMessageHandler?.({
        type: 'remote-window-input-ack',
        control: { version: 1, sequence: 'resize-1', accepted: false, retryable: false, duplicate: false, receivedAtMs: 1 },
        payload: { streamId: firstStreamId, targetId: 'app-1' },
      });
    });
    fireEvent.click(getToolsActionByTestId('remote-window-more-toggle'));
    fireEvent.click(screen.getByTestId('remote-window-fullscreen-display-toggle'));
    fireEvent.click(screen.getByTestId('remote-window-fullscreen-display-toggle'));

    act(() => {
      remoteWindowMessageHandler?.({
        type: 'remote-window-input-ack',
        control: { version: 1, sequence: 'resize-2', accepted: true, retryable: false, duplicate: false, receivedAtMs: 2 },
        payload: {
          streamId: firstStreamId,
          targetId: 'app-1',
          target: resizedTarget,
          capture: { source: 'ScreenCaptureKit', frameWidth: 1280, frameHeight: 700, frameRate: 30, targetKind: 'app-window' },
        },
      });
    });
    await flushRemoteWindowSurfaceLayout();

    fireEvent.click(getLayoutActionByRole('退出串流'));
    fireEvent.click(screen.getByRole('button', { name: '打开远程窗口' }));
    fireEvent.click(await screen.findByTestId('remote-window-target-app-1'));
    await waitFor(() => expect(startStream).toHaveBeenCalledTimes(2));
    setWideFullscreenRects();
    await flushRemoteWindowSurfaceLayout();

    // Mode toggles, an accepted remote resize ACK, and a fresh stream all stay
    // local: the retired auto-resize back edge must never reach the wire.
    expect(resizeTargetWindow).not.toHaveBeenCalled();
  });

  it('keeps a half-to-full-to-half mode round trip on one stream, track, and source ratio without resize, start, stop, or profile churn', async () => {
    const target = makeTarget('app-1', 'TextEdit', 'app-window');
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 });
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 844 });
    const resizeTargetWindow = vi.fn((_sessionId: string, _payload: unknown) => 'resize-retired');
    const requestTargets = vi.fn(async () => ({ requestId: 'rw-resize-lifecycle', targets: [target] }));
    const stopStream = vi.fn(async () => {});
    const sendInput = vi.fn();
    const updateStreamQuality = createAppliedQualityMock();
    const mediaStreamId = 'media-stream-lifecycle';
    const startStream = vi.fn(async (_sessionId: string, _target: RemoteWindowStreamTargetManifest, streamId: string) => ({
      streamId,
      mediaStream: { id: mediaStreamId } as MediaStream,
      started: makeStartedPayload(streamId, 'app-1', 800, 560),
    }));
    const setWideFullscreenRects = () => {
      const overlay = screen.getByTestId('remote-window-locked-overlay');
      const toolbar = screen.getByTestId('remote-window-locked-toolbar');
      const surface = screen.getByTestId('remote-window-video-surface');
      Object.defineProperty(overlay, 'getBoundingClientRect', {
        configurable: true,
        value: () => ({ x: 0, y: 0, left: 0, top: 0, right: 1280, bottom: 800, width: 1280, height: 800, toJSON: () => ({}) }),
      });
      Object.defineProperty(toolbar, 'getBoundingClientRect', {
        configurable: true,
        value: () => ({ x: 0, y: 16, left: 0, top: 16, right: 1280, bottom: 100, width: 1280, height: 100, toJSON: () => ({}) }),
      });
      Object.defineProperty(surface, 'getBoundingClientRect', {
        configurable: true,
        value: () => ({ x: 0, y: 100, left: 0, top: 100, right: 1280, bottom: 800, width: 1280, height: 700, toJSON: () => ({}) }),
      });
    };
    const openFloatingStream = async () => {
      fireEvent.click(screen.getByRole('button', { name: '打开远程窗口' }));
      fireEvent.click(await screen.findByTestId('remote-window-target-app-1'));
      await screen.findByTestId('remote-window-video');
    fireEvent.click(getLayoutActionByRole('打开浮窗'));
    };
    const props = {
      activeSessionId: 'session-1',
      requestTargets,
      startStream,
      stopStream,
      resizeTargetWindow,
      updateStreamQuality,
      sendInput,
    };
    render(<RemoteWindowOverlay {...props} />);

    await openFloatingStream();
    const floatingVideo = screen.getByTestId('remote-window-video') as HTMLVideoElement;
    const floatingSrcObject = floatingVideo.srcObject;
    expect(startStream).toHaveBeenCalledTimes(1);
    const firstStreamId = startStream.mock.calls[0]?.[2] as string;

    // floating -> fullscreen: same stream/track/source ratio, purely local.
    fireEvent.click(screen.getByRole('button', { name: '关闭浮窗' }));
    await waitFor(() => {
      expect(screen.getByTestId('remote-window-locked-overlay').getAttribute('data-mode')).toBe('fullscreen');
    });
    setWideFullscreenRects();
    await flushRemoteWindowSurfaceLayout();
    expect(screen.getByTestId('remote-window-video')).toBe(floatingVideo);
    expect((screen.getByTestId('remote-window-video') as HTMLVideoElement).srcObject).toBe(floatingSrcObject);

    // fullscreen -> half/floating: still the same element, stream, and ratio.
    fireEvent.click(getLayoutActionByRole('打开浮窗'));
    await waitFor(() => {
      expect(screen.getByTestId('remote-window-locked-overlay').getAttribute('data-mode')).toBe('floating');
    });
    expect(screen.getByTestId('remote-window-video')).toBe(floatingVideo);
    expect((screen.getByTestId('remote-window-video') as HTMLVideoElement).srcObject).toBe(floatingSrcObject);
    expect((screen.getByTestId('remote-window-video') as HTMLVideoElement).srcObject).not.toBeNull();

    // half -> fullscreen again: idempotent, no new churn.
    fireEvent.click(screen.getByRole('button', { name: '关闭浮窗' }));
    await waitFor(() => {
      expect(screen.getByTestId('remote-window-locked-overlay').getAttribute('data-mode')).toBe('fullscreen');
    });

    expect(startStream).toHaveBeenCalledTimes(1);
    expect(startStream.mock.calls[0]?.[2]).toBe(firstStreamId);
    expect(stopStream).not.toHaveBeenCalled();
    expect(updateStreamQuality).not.toHaveBeenCalled();
    expect(resizeTargetWindow).not.toHaveBeenCalled();
    expect(sendInput).not.toHaveBeenCalled();
    expect(screen.queryByTestId('remote-window-stream-error')).toBeNull();
  });

  it('keeps embedded fullscreen promotion local after receiver startup commits, never resizing the target window', async () => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 });
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 844 });
    const target = makeTarget('app-pending', 'TextEdit', 'app-window');
    const mediaStream = { id: 'media-stream-pending' } as MediaStream;
    const resizeTargetWindow = vi.fn((_sessionId: string, _payload: unknown) => 'resize-embedded-startup');
    const startDeferred = createDeferred<{ streamId: string; mediaStream: MediaStream }>();
    const requestTargets = vi.fn(async () => ({
      requestId: 'rw-pending',
      targets: [target],
    }));
    const startStream = vi.fn((
      _sessionId: string,
      _target: RemoteWindowStreamTargetManifest,
      _streamId: string,
    ) => startDeferred.promise);

    render(
      <RemoteWindowOverlay
        activeSessionId="session-1"
        embedded
        embeddedFullscreen
        requestTargets={requestTargets}
        startStream={startStream}
        resizeTargetWindow={resizeTargetWindow}
      />,
    );

    await screen.findByTestId('remote-window-target-app-pending');
    fireEvent.click(screen.getByTestId('remote-window-target-app-pending'));
    await waitFor(() => {
      expect(startStream).toHaveBeenCalledTimes(1);
    });
    const surface = await screen.findByTestId('remote-window-video-surface');
    Object.defineProperty(surface, 'getBoundingClientRect', {
      configurable: true,
      value: () => ({
        x: 0,
        y: 0,
        left: 0,
        top: 0,
        right: 390,
        bottom: 844,
        width: 390,
        height: 844,
        toJSON: () => ({}),
      }),
    });
    await act(async () => {
      window.dispatchEvent(new Event('resize'));
      await new Promise<void>((resolve) => window.requestAnimationFrame(() => resolve()));
    });
    expect(resizeTargetWindow).not.toHaveBeenCalled();

    const streamId = startStream.mock.calls[0]?.[2] as string;
    await act(async () => {
      startDeferred.resolve({ streamId, mediaStream });
      await startDeferred.promise;
    });

    await waitFor(() => {
      expect(screen.getByTestId('remote-window-video')).toBeTruthy();
    });
    // The embedded fullscreen promotion is a local portal/layout change. The
    // retired auto-resize back edge must never resize the remote target, even
    // after the receiver startup commits.
    expect(resizeTargetWindow).not.toHaveBeenCalled();
  });

  it('does not auto-open embedded catalog while app is backgrounded and reopens on foreground', async () => {
    let catalogRequestCount = 0;
    const requestTargets = vi.fn((_sessionId: string) => {
      catalogRequestCount += 1;
      if (catalogRequestCount > 3) {
        throw new Error(`remote window catalog requested while backgrounded/looping: ${catalogRequestCount}`);
      }
      return Promise.resolve({
        requestId: 'rw-catalog-loop-2972',
        targets: [makeTarget('app-catalog-loop', 'TextEdit', 'app-window')],
      });
    });
    const renderOverlay = (appForegroundActive: boolean) => (
      <RemoteWindowOverlay
        activeSessionId="session-catalog-loop"
        embedded
        appForegroundActive={appForegroundActive}
        requestTargets={requestTargets}
      />
    );

    const view = render(renderOverlay(false));

    expect(requestTargets).not.toHaveBeenCalled();
    expect(screen.queryByTestId('remote-window-target-app-catalog-loop')).toBeNull();

    view.rerender(renderOverlay(true));
    await screen.findByTestId('remote-window-target-app-catalog-loop');
    expect(requestTargets).toHaveBeenCalledTimes(1);

    view.rerender(renderOverlay(false));
    await act(async () => {
      await Promise.resolve();
    });
    expect(requestTargets).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('remote-window-target-app-catalog-loop')).toBeNull();

    view.rerender(renderOverlay(true));
    await screen.findByTestId('remote-window-target-app-catalog-loop');
    // Each foreground reopen re-reads the daemon-owned snapshot instead of
    // trusting a client-side projection cache.
    expect(requestTargets).toHaveBeenCalledTimes(2);
    expect(requestTargets).toHaveBeenCalledWith('session-catalog-loop');
  });

  it('reports embedded fullscreen exit when the toolbar shrinks the stream', async () => {
    const onExitEmbeddedFullscreen = vi.fn();
    const requestTargets = vi.fn(async () => ({
      requestId: 'rw-embedded-exit',
      targets: [makeTarget('app-embedded-exit', 'TextEdit', 'app-window')],
    }));
    const renderOverlay = (embeddedFullscreen: boolean) => (
      <RemoteWindowOverlay
        activeSessionId="session-embedded-exit"
        embedded
        embeddedFullscreen={embeddedFullscreen}
        requestTargets={requestTargets}
        onExitEmbeddedFullscreen={onExitEmbeddedFullscreen}
      />
    );
    const view = render(renderOverlay(false));

    fireEvent.click(await screen.findByTestId('remote-window-target-app-embedded-exit'));
    await waitFor(() => {
      expect(screen.getByTestId('remote-window-locked-overlay').getAttribute('data-mode')).toBe('floating');
    });
    view.rerender(renderOverlay(true));
    await waitFor(() => {
      expect(screen.getByTestId('remote-window-locked-overlay').getAttribute('data-mode')).toBe('fullscreen');
    });

    fireEvent.click(getLayoutActionByRole('打开浮窗'));

    expect(onExitEmbeddedFullscreen).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('remote-window-locked-overlay').getAttribute('data-mode')).toBe('floating');
  });

  it('notifies the outer sheet when embedded toolbar close fires (ResourceBottomSheet exit)', async () => {
    // bug 1129e6e: embedded × must always reach the outer sheet via onCloseEmbedded.
    // × on the embedded toolbar calls handleClose, which must fire both the
    // internal overlay reset AND the outer sheet's onCloseEmbedded callback.
    const onExitEmbeddedFullscreen = vi.fn();
    const onCloseEmbedded = vi.fn();
    const requestTargets = vi.fn(async () => ({
      requestId: 'rw-embedded-close',
      targets: [makeTarget('app-embedded-close', 'TextEdit', 'app-window')],
    }));
    const renderOverlay = (embeddedFullscreen: boolean) => (
      <RemoteWindowOverlay
        activeSessionId="session-embedded-close"
        embedded
        embeddedFullscreen={embeddedFullscreen}
        requestTargets={requestTargets}
        onExitEmbeddedFullscreen={onExitEmbeddedFullscreen}
        onCloseEmbedded={onCloseEmbedded}
      />
    );
    const view = render(renderOverlay(false));
    fireEvent.click(await screen.findByTestId('remote-window-target-app-embedded-close'));
    await waitFor(() => {
      expect(screen.getByTestId('remote-window-locked-overlay').getAttribute('data-mode')).toBe('floating');
    });
    view.rerender(renderOverlay(true));
    await waitFor(() => {
      expect(screen.getByTestId('remote-window-locked-overlay').getAttribute('data-mode')).toBe('fullscreen');
    });
    fireEvent.click(getLayoutActionByRole('退出串流'));
    expect(onCloseEmbedded).toHaveBeenCalledTimes(1);
  });

  it('does not reopen the embedded picker after an explicit toolbar close', async () => {
    const stopStream = vi.fn();
    const onCloseEmbedded = vi.fn();
    const onBodySubscriptionSuppressedChange = vi.fn();
    const mediaStream = { id: 'media-stream-explicit-close' } as MediaStream;
    const requestTargets = vi.fn(async () => ({
      requestId: 'rw-explicit-close',
      targets: [makeTarget('app-explicit-close', 'TextEdit', 'app-window')],
    }));
    const startStream = vi.fn(async (
      _sessionId: string,
      _target: RemoteWindowStreamTargetManifest,
      streamId: string,
    ) => ({ streamId, mediaStream }));
    const renderOverlay = (embeddedFullscreen: boolean) => (
      <RemoteWindowOverlay
        activeSessionId="session-explicit-close"
        embedded
        embeddedFullscreen={embeddedFullscreen}
        requestTargets={requestTargets}
        startStream={startStream}
        stopStream={stopStream}
        onCloseEmbedded={onCloseEmbedded}
        onBodySubscriptionSuppressedChange={onBodySubscriptionSuppressedChange}
      />
    );
    const view = render(renderOverlay(false));

    fireEvent.click(await screen.findByTestId('remote-window-target-app-explicit-close'));
    await screen.findByTestId('remote-window-video');
    view.rerender(renderOverlay(true));
    await waitFor(() => {
      expect(screen.getByTestId('remote-window-locked-overlay').getAttribute('data-mode')).toBe('fullscreen');
    });

    fireEvent.click(getLayoutActionByRole('退出串流'));
    await waitFor(() => {
      expect(screen.queryByTestId('remote-window-locked-overlay')).toBeNull();
      expect(screen.queryByTestId('remote-window-target-app-explicit-close')).toBeNull();
    });

    await act(async () => {
      await Promise.resolve();
    });
    const requestCountAfterClose = requestTargets.mock.calls.length;
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.queryByTestId('remote-window-locked-overlay')).toBeNull();
    expect(screen.queryByTestId('remote-window-target-app-explicit-close')).toBeNull();
    expect(requestTargets).toHaveBeenCalledTimes(requestCountAfterClose);
    expect(stopStream).toHaveBeenCalledTimes(1);
    expect(onCloseEmbedded).toHaveBeenCalledTimes(1);
    expect(onBodySubscriptionSuppressedChange).toHaveBeenLastCalledWith(false);
  });

  it('shrinks embedded fullscreen on Android Back without stopping the stream or closing the sheet', async () => {
    const stopStream = vi.fn();
    const onCloseEmbedded = vi.fn();
    const onExitEmbeddedFullscreen = vi.fn();
    const mediaStream = { id: 'media-stream-back-shrink' } as MediaStream;
    const requestTargets = vi.fn(async () => ({
      requestId: 'rw-back-shrink',
      targets: [makeTarget('app-back-shrink', 'TextEdit', 'app-window')],
    }));
    const startStream = vi.fn(async (
      _sessionId: string,
      _target: RemoteWindowStreamTargetManifest,
      streamId: string,
    ) => ({ streamId, mediaStream }));
    const renderOverlay = (embeddedFullscreen: boolean) => (
      <RemoteWindowOverlay
        activeSessionId="session-back-shrink"
        embedded
        embeddedFullscreen={embeddedFullscreen}
        requestTargets={requestTargets}
        startStream={startStream}
        stopStream={stopStream}
        onExitEmbeddedFullscreen={onExitEmbeddedFullscreen}
        onCloseEmbedded={onCloseEmbedded}
      />
    );
    const view = render(renderOverlay(false));

    fireEvent.click(await screen.findByTestId('remote-window-target-app-back-shrink'));
    await screen.findByTestId('remote-window-video');
    view.rerender(renderOverlay(true));
    await waitFor(() => {
      expect(screen.getByTestId('remote-window-locked-overlay').getAttribute('data-mode')).toBe('fullscreen');
    });

    expect(backListeners.length).toBeGreaterThan(0);
    backListeners[backListeners.length - 1]?.();
    await waitFor(() => {
      expect(screen.getByTestId('remote-window-locked-overlay').getAttribute('data-mode')).toBe('floating');
    });
    expect(screen.getByTestId('remote-window-video')).toBeTruthy();
    expect(stopStream).not.toHaveBeenCalled();
    expect(onCloseEmbedded).not.toHaveBeenCalled();
    expect(onExitEmbeddedFullscreen).toHaveBeenCalledTimes(1);
  });

  it('keeps the bound video projection alive when an embedded stream expands fullscreen', async () => {
    const mediaStream = { id: 'media-stream-embedded-fullscreen' } as MediaStream;
    const startDeferred = createDeferred<{ streamId: string; mediaStream: MediaStream }>();
    const stopStream = vi.fn(() => true);
    const requestTargets = vi.fn(async () => ({
      requestId: 'rw-embedded-fullscreen',
      targets: [makeTarget('app-embedded-fullscreen', 'TextEdit', 'app-window')],
    }));
    const startStream = vi.fn((
      _sessionId: string,
      _target: RemoteWindowStreamTargetManifest,
      _streamId: string,
    ) => startDeferred.promise);
    const renderOverlay = (embeddedFullscreen: boolean) => (
      <RemoteWindowOverlay
        activeSessionId="session-embedded-fullscreen"
        embedded
        embeddedFullscreen={embeddedFullscreen}
        requestTargets={requestTargets}
        startStream={startStream}
        stopStream={stopStream}
      />
    );
    const view = render(renderOverlay(false));

    fireEvent.click(await screen.findByTestId('remote-window-target-app-embedded-fullscreen'));
    await waitFor(() => expect(startStream).toHaveBeenCalledTimes(1));
    const surface = screen.getByTestId('remote-window-video-surface');
    Object.defineProperty(surface, 'getBoundingClientRect', {
      configurable: true,
      value: () => ({
        x: 0,
        y: 0,
        left: 0,
        top: 0,
        right: 300,
        bottom: 200,
        width: 300,
        height: 200,
        toJSON: () => ({}),
      }),
    });
    await flushRemoteWindowSurfaceLayout();
    await screen.findByTestId('remote-window-video-projection');
    const streamId = startStream.mock.calls[0]?.[2] as string;
    await act(async () => {
      startDeferred.resolve({ streamId, mediaStream });
      await startDeferred.promise;
    });
    const embeddedVideo = await screen.findByTestId('remote-window-video') as HTMLVideoElement;
    await waitFor(() => expect(embeddedVideo.srcObject).toBe(mediaStream));
    await revealVideoThroughBoundPlayback(embeddedVideo);

    view.rerender(renderOverlay(true));

    await waitFor(() => {
      expect(screen.getByTestId('remote-window-locked-overlay').getAttribute('data-mode')).toBe('fullscreen');
    });
    const fullscreenVideo = screen.getByTestId('remote-window-video') as HTMLVideoElement;
    expect(fullscreenVideo).toBe(embeddedVideo);
    expect(fullscreenVideo.srcObject).toBe(mediaStream);
    expect(screen.getByTestId('remote-window-video-wallpaper').style.opacity).toBe('0');
    expect(startStream).toHaveBeenCalledTimes(1);
    expect(stopStream).not.toHaveBeenCalled();
  });

  it('rearms decoded-frame projection after embedded fullscreen relocation so pinch keeps drawing', async () => {
    const mediaStream = { id: 'media-stream-fullscreen-rearm' } as MediaStream;
    const requestTargets = vi.fn(async () => ({
      requestId: 'rw-fullscreen-rearm',
      targets: [makeTarget('app-fullscreen-rearm', 'TextEdit', 'app-window')],
    }));
    const startStream = vi.fn(async (
      _sessionId: string,
      _target: RemoteWindowStreamTargetManifest,
      streamId: string,
    ) => ({ streamId, mediaStream }));
    const stopStream = vi.fn(() => true);
    const frameCallbacks: Array<{ video: HTMLVideoElement; callback: VideoFrameRequestCallback }> = [];
    vi.mocked(HTMLVideoElement.prototype.requestVideoFrameCallback).mockImplementation(function (this: HTMLVideoElement, callback) {
      frameCallbacks.push({ video: this, callback });
      return frameCallbacks.length;
    });
    const drawImage = vi.fn();
    const getContextSpy = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      drawImage,
    } as unknown as CanvasRenderingContext2D);
    const playSpy = vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(() => Promise.resolve());

    try {
      const renderOverlay = (embeddedFullscreen: boolean) => (
        <RemoteWindowOverlay
          activeSessionId="session-fullscreen-rearm"
          embedded
          embeddedFullscreen={embeddedFullscreen}
          requestTargets={requestTargets}
          startStream={startStream}
          stopStream={stopStream}
        />
      );
      const view = render(renderOverlay(false));

      fireEvent.click(await screen.findByTestId('remote-window-target-app-fullscreen-rearm'));
      const surface = await screen.findByTestId('remote-window-video-surface');
      const video = await screen.findByTestId('remote-window-video') as HTMLVideoElement;
      expect(screen.queryByTestId('remote-window-focus-display-canvas')).toBeNull();
      Object.defineProperties(video, {
        readyState: { configurable: true, value: 4 },
        videoWidth: { configurable: true, value: 786 },
        videoHeight: { configurable: true, value: 720 },
      });
      Object.defineProperty(surface, 'getBoundingClientRect', {
        configurable: true,
        value: () => ({
          x: 0,
          y: 0,
          left: 0,
          top: 0,
          right: 300,
          bottom: 200,
          width: 300,
          height: 200,
          toJSON: () => ({}),
        }),
      });
      await flushRemoteWindowSurfaceLayout();
      await waitFor(() => expect(frameCallbacks.some((frame) => frame.video === video)).toBe(true));

      act(() => {
        frameCallbacks.find((frame) => frame.video === video)?.callback(0, { presentedFrames: 1 } as VideoFrameCallbackMetadata);
      });
      await waitFor(() => expect(video.style.opacity).toBe('1'));
      // Clear any initial offscreen frozen-frame snapshot calls before relocation.
      drawImage.mockClear();
      expect(screen.getByTestId('remote-window-video-wallpaper').style.opacity).toBe('0');
      const callbackCountBeforeFullscreen = frameCallbacks.length;

      view.rerender(renderOverlay(true));
      await waitFor(() => {
        expect(screen.getByTestId('remote-window-locked-overlay').getAttribute('data-mode')).toBe('fullscreen');
      });

      // Android WebView can abandon the callback that was pending before the
      // portal host moved from the drawer anchor to document.body. Do not run
      // that stale callback; fullscreen must register a fresh callback itself.
      await waitFor(() => expect(frameCallbacks.length).toBeGreaterThan(callbackCountBeforeFullscreen));

      fireEvent.pointerDown(surface, { pointerId: 71, pointerType: 'touch', clientX: 100, clientY: 100, button: 0, buttons: 1 });
      fireEvent.pointerDown(surface, { pointerId: 72, pointerType: 'touch', clientX: 200, clientY: 100, button: 0, buttons: 1 });
      fireEvent.pointerMove(surface, { pointerId: 71, pointerType: 'touch', clientX: 70, clientY: 100, button: 0, buttons: 1 });
      fireEvent.pointerMove(surface, { pointerId: 72, pointerType: 'touch', clientX: 250, clientY: 100, button: 0, buttons: 1 });

      act(() => {
        frameCallbacks[callbackCountBeforeFullscreen]?.callback(0, { presentedFrames: 2 } as VideoFrameCallbackMetadata);
      });

      expect(drawImage).not.toHaveBeenCalled();
      expect(screen.getByTestId('remote-window-video')).toBe(video);
      expect(video.style.opacity).toBe('1');
      expect(screen.queryByTestId('remote-window-focus-display-canvas')).toBeNull();
      expect(video.srcObject).toBe(mediaStream);
      expect(startStream).toHaveBeenCalledTimes(1);
      expect(stopStream).not.toHaveBeenCalled();
    } finally {
      getContextSpy.mockRestore();
      playSpy.mockRestore();
    }
  });

  it('moves an embedded fullscreen overlay outside its clipping drawer without replacing the video', async () => {
    const mediaStream = { id: 'media-stream-clipping-drawer' } as MediaStream;
    const requestTargets = vi.fn(async () => ({
      requestId: 'rw-clipping-drawer',
      targets: [makeTarget('app-clipping-drawer', 'TextEdit', 'app-window')],
    }));
    const startStream = vi.fn(async (
      _sessionId: string,
      _target: RemoteWindowStreamTargetManifest,
      streamId: string,
    ) => ({ streamId, mediaStream }));
    const clippingDrawer = document.createElement('section');
    clippingDrawer.style.overflow = 'hidden';
    document.body.appendChild(clippingDrawer);

    const renderOverlay = (embeddedFullscreen: boolean) => (
      <RemoteWindowOverlay
        activeSessionId="session-clipping-drawer"
        embedded
        embeddedFullscreen={embeddedFullscreen}
        requestTargets={requestTargets}
        startStream={startStream}
      />
    );
    const view = render(renderOverlay(false), { container: clippingDrawer });

    fireEvent.click(await screen.findByTestId('remote-window-target-app-clipping-drawer'));
    await screen.findByTestId('remote-window-video-surface');
    const embeddedVideo = await screen.findByTestId('remote-window-video') as HTMLVideoElement;
    await waitFor(() => expect(embeddedVideo.srcObject).toBe(mediaStream));
    expect(clippingDrawer.contains(screen.getByTestId('remote-window-locked-overlay'))).toBe(true);

    view.rerender(renderOverlay(true));

    await waitFor(() => {
      expect(screen.getByTestId('remote-window-locked-overlay').getAttribute('data-mode')).toBe('fullscreen');
    });
    const fullscreenOverlay = screen.getByTestId('remote-window-locked-overlay');
    const fullscreenVideo = screen.getByTestId('remote-window-video') as HTMLVideoElement;
    expect(clippingDrawer.contains(fullscreenOverlay)).toBe(false);
    expect(document.body.contains(fullscreenOverlay)).toBe(true);
    expect(fullscreenVideo).toBe(embeddedVideo);
    expect(fullscreenVideo.srcObject).toBe(mediaStream);

    view.unmount();
    clippingDrawer.remove();
  });

  it('fills the fullscreen portal while preserving only the keyboard inset', async () => {
    const mediaStream = { id: 'media-stream-fullscreen-fill' } as MediaStream;
    const requestTargets = vi.fn(async () => ({
      requestId: 'rw-fullscreen-fill',
      targets: [makeTarget('app-fullscreen-fill', 'TextEdit', 'app-window')],
    }));
    const startStream = vi.fn(async (
      _sessionId: string,
      _target: RemoteWindowStreamTargetManifest,
      streamId: string,
    ) => ({ streamId, mediaStream }));
    const renderOverlay = (bottomInsetPx: number, embeddedFullscreen = false) => (
      <RemoteWindowOverlay
        activeSessionId="session-fullscreen-fill"
        embedded
        embeddedFullscreen={embeddedFullscreen}
        bottomInsetPx={bottomInsetPx}
        bottomChromeInsetPx={165}
        requestTargets={requestTargets}
        startStream={startStream}
      />
    );
    const view = render(renderOverlay(165, false));

    fireEvent.click(await screen.findByTestId('remote-window-target-app-fullscreen-fill'));
    await screen.findByTestId('remote-window-video-surface');
    view.rerender(renderOverlay(165, true));

    const overlay = await screen.findByTestId('remote-window-locked-overlay');
    await waitFor(() => expect(overlay.getAttribute('data-mode')).toBe('fullscreen'));
    expect(overlay.style.paddingBottom).toBe('0px');
    expect(overlay.style.background).toBe('var(--zterm-stage-bg, #05090f)');

    view.rerender(renderOverlay(465, true));

    await waitFor(() => expect(overlay.style.paddingBottom).toBe('0px'));
  });

  it('never resizes an iTerm2 target when entering fullscreen fill', async () => {
    const target = makeTarget('iterm-app', 'iTerm2', 'app-window');
    target.videoTarget.appBundleId = 'com.googlecode.iterm2';
    const resizeTargetWindow = vi.fn((_sessionId: string, _payload: unknown) => 'resize-iterm');
    const requestTargets = vi.fn(async () => ({ requestId: 'rw-iterm', targets: [target] }));
    const startStream = vi.fn(async (_sessionId: string, _target: RemoteWindowStreamTargetManifest, streamId: string) => ({
      streamId,
      mediaStream: { id: 'iterm-media' } as MediaStream,
    }));

    render(
      <RemoteWindowOverlay
        activeSessionId="session-1"
        requestTargets={requestTargets}
        startStream={startStream}
        resizeTargetWindow={resizeTargetWindow}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: '打开远程窗口' }));
    await screen.findByTestId('remote-window-target-iterm-app');
    fireEvent.click(screen.getByTestId('remote-window-target-iterm-app'));
    await screen.findByTestId('remote-window-video');

    await waitFor(() => expect(screen.getByTestId('remote-window-locked-overlay')).toBeTruthy());
    expect(resizeTargetWindow).not.toHaveBeenCalled();
  });

  it('keeps the measured embedded container projection local and never resizes the target', async () => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 });
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 844 });
    Object.defineProperty(window, 'visualViewport', {
      configurable: true,
      value: { width: 390, height: 844, addEventListener: vi.fn(), removeEventListener: vi.fn() },
    });
    const mediaStream = { id: 'media-stream-1' } as MediaStream;
    const resizeTargetWindow = vi.fn((_sessionId: string, _payload: unknown) => 'resize-embedded');
    const requestTargets = vi.fn(async () => ({
      requestId: 'rw-1',
      targets: [makeTarget('app-1', 'TextEdit', 'app-window')],
    }));
    const startStream = vi.fn(async (_sessionId: string, _target: RemoteWindowStreamTargetManifest, streamId: string) => ({
      streamId,
      mediaStream,
      started: makeStartedPayload(streamId, 'app-1', 1620, 1080),
    }));

    render(
      <RemoteWindowOverlay
        activeSessionId="session-1"
        embedded
        requestTargets={requestTargets}
        startStream={startStream}
        resizeTargetWindow={resizeTargetWindow}
      />,
    );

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
        right: 300,
        bottom: 200,
        width: 300,
        height: 200,
        toJSON: () => ({}),
      }),
    });
    await flushRemoteWindowSurfaceLayout();

    await waitFor(() => {
      expect(screen.getByTestId('remote-window-video-projection')).toBeTruthy();
    });
    // The measured container drives only the local projection: the retired
    // auto-resize back edge must never turn a layout pass into a remote resize.
    expect(resizeTargetWindow).not.toHaveBeenCalled();

    const projection = screen.getByTestId('remote-window-video-projection');
    const content = screen.getByTestId('remote-window-video-content');
    await waitFor(() => {
      expect(Number.parseFloat(projection.style.left)).toBeCloseTo(0, 1);
      expect(Number.parseFloat(projection.style.top)).toBeCloseTo(0, 1);
      expect(Number.parseFloat(projection.style.width)).toBeCloseTo(300, 1);
      expect(Number.parseFloat(projection.style.height)).toBeCloseTo(200, 1);
      expect(content.style.width).toBe('100%');
      expect(content.style.height).toBe('100%');
    });
  });

  it('updates embedded projection from decoded resize instead of stale square capture metadata', async () => {
    const mediaStream = { id: 'decoded-geometry-stream' } as MediaStream;
    const frames: Array<{ video: HTMLVideoElement; callback: VideoFrameRequestCallback }> = [];
    vi.mocked(HTMLVideoElement.prototype.requestVideoFrameCallback).mockImplementation(function (this: HTMLVideoElement, callback) {
      frames.push({ video: this, callback });
      return frames.length;
    });
    render(<RemoteWindowOverlay activeSessionId="session-1" embedded
      requestTargets={async () => ({ requestId: 'rw-geometry', targets: [makeTarget('app-1', 'TextEdit', 'app-window')] })}
      startStream={async (_session, _target, streamId) => ({ streamId, mediaStream, started: makeStartedPayload(streamId, 'app-1', 720, 720) })}
    />);
    fireEvent.click(await screen.findByTestId('remote-window-target-app-1'));
    const video = await screen.findByTestId('remote-window-video') as HTMLVideoElement;
    Object.defineProperties(video, {
      videoWidth: { configurable: true, value: 786 }, videoHeight: { configurable: true, value: 720 },
    });
    await waitFor(() => expect(frames.some((frame) => frame.video === video)).toBe(true));
    await act(async () => {
      frames.filter((frame) => frame.video === video).forEach((frame) => frame.callback(0, { presentedFrames: 1 } as VideoFrameCallbackMetadata));
    });
    const surface = screen.getByTestId('remote-window-video-surface');
    Object.defineProperty(surface, 'getBoundingClientRect', { configurable: true, value: () => ({
      x: 0, y: 0, left: 0, top: 0, right: 346.571, bottom: 317.371, width: 346.571, height: 317.371,
    }) });
    await flushRemoteWindowSurfaceLayout();
    await waitFor(() => {
      const projection = screen.getByTestId('remote-window-video-projection');
      expect(Number.parseFloat(projection.style.width)).toBeCloseTo(346.463, 1);
      expect(Number.parseFloat(projection.style.height)).toBeCloseTo(317.371, 1);
      expect(Number.parseFloat(projection.style.left)).toBeCloseTo(0.054, 1);
    });
  });

  it('fits and centers the embedded preview surface without crop', async () => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 });
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 844 });
    Object.defineProperty(window, 'visualViewport', {
      configurable: true,
      value: { width: 390, height: 844, addEventListener: vi.fn(), removeEventListener: vi.fn() },
    });
    const mediaStream = { id: 'media-stream-1' } as MediaStream;
    const requestTargets = vi.fn(async () => ({
      requestId: 'rw-1',
      targets: [makeTarget('app-1', 'TextEdit', 'app-window')],
    }));
    const startStream = vi.fn(async (_sessionId: string, _target: RemoteWindowStreamTargetManifest, streamId: string) => ({
      streamId,
      mediaStream,
    }));

    render(
      <RemoteWindowOverlay
        activeSessionId="session-1"
        embedded
        requestTargets={requestTargets}
        startStream={startStream}
      />,
    );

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
        right: 300,
        bottom: 200,
        width: 300,
        height: 200,
        toJSON: () => ({}),
      }),
    });
    await flushRemoteWindowSurfaceLayout();

    const projection = await screen.findByTestId('remote-window-video-projection');
    const content = screen.getByTestId('remote-window-video-content');
    await waitFor(() => {
      expect(Number.parseFloat(projection.style.left)).toBeCloseTo(7.1, 1);
      expect(Number.parseFloat(projection.style.width)).toBeCloseTo(285.7, 1);
      expect(Number.parseFloat(projection.style.top)).toBeCloseTo(0, 1);
      expect(Number.parseFloat(projection.style.height)).toBeCloseTo(200, 1);
    });
    expect(content.style.left).toBe('0px');
    expect(content.style.top).toBe('0px');
    expect(content.style.width).toBe('100%');
    expect(content.style.height).toBe('100%');
  });

  it('mounts the embedded-floating locked toolbar and keeps double-click passive', async () => {
    const mediaStream = { id: 'media-stream-embedded-half' } as MediaStream;
    const requestTargets = vi.fn(async () => ({
      requestId: 'rw-embedded-half',
      targets: [makeTarget('app-embedded-half', 'TextEdit', 'app-window')],
    }));
    const startStream = vi.fn(async (_sessionId: string, _target: RemoteWindowStreamTargetManifest, streamId: string) => ({
      streamId,
      mediaStream,
    }));

    render(
      <RemoteWindowOverlay
        activeSessionId="session-1"
        embedded
        embeddedFullscreen={false}
        requestTargets={requestTargets}
        startStream={startStream}
      />,
    );

    fireEvent.click(await screen.findByTestId('remote-window-target-app-embedded-half'));
    await screen.findByTestId('remote-window-video-surface');
    await waitFor(() => {
      expect(screen.getByTestId('remote-window-locked-overlay').getAttribute('data-mode')).toBe('floating');
    });
    // The embedded floating lock toolbar must mount so the user has a fullscreen entry.
    const overlay = screen.getByTestId('remote-window-locked-overlay');
    expect(overlay.querySelector('[data-testid="remote-window-locked-toolbar"]')).toBeTruthy();
    fireEvent.doubleClick(screen.getByTestId('remote-window-video-surface'), { clientX: 30, clientY: 30 });
    await waitFor(() => {
      expect(screen.getByTestId('remote-window-locked-overlay').getAttribute('data-mode')).toBe('floating');
    });
  });

  it('keeps a resize ACK target in the cached picker catalog after the stream closes', async () => {
    const mediaStream = { id: 'media-stream-1' } as MediaStream;
    const target = makeTarget('app-1', 'TextEdit', 'app-window');
    const resizedTarget: RemoteWindowStreamTargetManifest = {
      ...target,
      videoTarget: {
        ...target.videoTarget,
        windowBoundsTopLeftPx: { x: 10, y: 20, width: 800, height: 1000 },
        cropRectTopLeftPx: { x: 10, y: 20, width: 800, height: 1000 },
      },
    };
    const requestTargets = vi.fn(async () => ({
      requestId: 'rw-1',
      targets: [target],
    }));
    const startStream = vi.fn(async (_sessionId: string, _target: RemoteWindowStreamTargetManifest, streamId: string) => ({
      streamId,
      mediaStream,
    }));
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
      <RemoteWindowOverlay
        activeSessionId="session-1"
        requestTargets={requestTargets}
        startStream={startStream}
        onRemoteWindowMessage={onRemoteWindowMessage}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: '打开远程窗口' }));
    fireEvent.click(await screen.findByTestId('remote-window-target-app-1'));
    await screen.findByTestId('remote-window-video');
    fireEvent.click(getLayoutActionByRole('打开浮窗'));
    await waitFor(() => {
      expect(startStream).toHaveBeenCalledTimes(1);
    });
    const streamId = startStream.mock.calls[0]?.[2] || '';

    act(() => {
      remoteWindowMessageHandler?.({
        type: 'remote-window-input-ack',
        control: {
          version: 1,
          sequence: 'rw-resize-ack',
          accepted: true,
          retryable: false,
          duplicate: false,
          receivedAtMs: 1,
        },
        payload: {
          streamId,
          targetId: 'app-1',
          target: resizedTarget,
          capture: {
            source: 'ScreenCaptureKit',
            frameWidth: 800,
            frameHeight: 1000,
            frameRate: 30,
            targetKind: 'app-window',
          },
        },
      });
    });

    await waitFor(() => {
      expect(screen.getByTestId('remote-window-video-surface').style.aspectRatio).toBe('800 / 1000');
    });

    fireEvent.click(getLayoutActionByRole('退出串流'));
    fireEvent.click(screen.getByRole('button', { name: '打开远程窗口' }));

    expect(screen.queryByTestId('remote-window-picker-loading')).toBeNull();
    expect(screen.getByTestId('remote-window-target-app-1').textContent).toContain('800x1000');
  });

  it('maps fullscreen input through the same fit content rect after a target resize request', async () => {
    const target = makeTarget('app-1', 'TextEdit', 'app-window');
    target.videoTarget.cropRectTopLeftPx = { x: 10, y: 40, width: 800, height: 600 };
    const mediaStream = { id: 'media-stream-1' } as MediaStream;
    const sendInput = vi.fn();
    const requestTargets = vi.fn(async () => ({
      requestId: 'rw-1',
      targets: [target],
    }));
    const startStream = vi.fn(async (_sessionId: string, _target: RemoteWindowStreamTargetManifest, streamId: string) => ({
      streamId,
      mediaStream,
    }));

    render(
      <RemoteWindowOverlay
        activeSessionId="session-1"
        requestTargets={requestTargets}
        startStream={startStream}
        sendInput={sendInput}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: '打开远程窗口' }));
    await screen.findByTestId('remote-window-target-app-1');
    fireEvent.click(screen.getByTestId('remote-window-target-app-1'));
    await screen.findByTestId('remote-window-video');
    fireEvent.click(getToolsActionByTestId('remote-window-more-toggle'));
    fireEvent.click(screen.getByTestId('remote-window-fullscreen-display-toggle'));
    fireEvent.click(screen.getByTestId('remote-window-fullscreen-display-toggle'));

    const surface = screen.getByTestId('remote-window-video-surface');
    Object.defineProperty(surface, 'getBoundingClientRect', {
      configurable: true,
      value: () => ({
        x: 0,
        y: 0,
        left: 0,
        top: 0,
        right: 300,
        bottom: 200,
        width: 300,
        height: 200,
        toJSON: () => ({}),
      }),
    });

    fireEvent.pointerDown(surface, {
      pointerId: 31,
      pointerType: 'touch',
      clientX: 150,
      clientY: 0,
      button: 0,
      buttons: 1,
    });
    fireEvent.pointerUp(surface, {
      pointerId: 31,
      pointerType: 'touch',
      clientX: 150,
      clientY: 0,
      button: 0,
      buttons: 0,
    });

    await waitForActionRemoteInputCount(sendInput, 1);
    expectNoRemoteInputFocus(sendInput);
    const event = actionRemoteInputPayloads(sendInput)[0].event;
    expect(event.kind).toBe('click');
    if (event.kind !== 'click') {
      throw new Error('expected click payload');
    }
    expect(event.normalizedX).toBeCloseTo(0.5, 3);
    expect(event.normalizedY).toBeCloseTo(0, 3);
    expect(event.x).toBeCloseTo(410, 3);
    expect(event.y).toBeCloseTo(40, 1);
  });

  it('supports fullscreen pinch zoom, routes a zoomed single finger to a local pan with zero remote wire, and keeps zoomed two-finger remote scroll', async () => {
    const mediaStream = { id: 'media-stream-1' } as MediaStream;
    const sendInput = vi.fn();
    const requestTargets = vi.fn(async () => ({
      requestId: 'rw-1',
      targets: [makeTarget('app-1', 'TextEdit', 'app-window')],
    }));
    const startStream = vi.fn(async (_sessionId: string, _target: RemoteWindowStreamTargetManifest, streamId: string) => ({
      streamId,
      mediaStream,
    }));

    render(
      <RemoteWindowOverlay
        activeSessionId="session-1"
        requestTargets={requestTargets}
        startStream={startStream}
        sendInput={sendInput}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: '打开远程窗口' }));
    await screen.findByTestId('remote-window-target-app-1');
    fireEvent.click(screen.getByTestId('remote-window-target-app-1'));
    await screen.findByTestId('remote-window-video');

    expect(styles.fullscreenOverlay.paddingTop).toContain('safe-area-inset-top');

    const surface = screen.getByTestId('remote-window-video-surface');
    Object.defineProperty(surface, 'getBoundingClientRect', {
      configurable: true,
      value: () => ({
        x: 0,
        y: 0,
        left: 0,
        top: 0,
        right: 300,
        bottom: 200,
        width: 300,
        height: 200,
        toJSON: () => ({}),
      }),
    });
    await flushRemoteWindowSurfaceLayout();

    fireEvent.pointerDown(surface, { pointerId: 1, pointerType: 'touch', clientX: 100, clientY: 100, button: 0, buttons: 1 });
    fireEvent.pointerDown(surface, { pointerId: 2, pointerType: 'touch', clientX: 200, clientY: 100, button: 0, buttons: 1 });
    fireEvent.pointerMove(surface, { pointerId: 1, pointerType: 'touch', clientX: 70, clientY: 100, button: 0, buttons: 1 });
    fireEvent.pointerMove(surface, { pointerId: 2, pointerType: 'touch', clientX: 260, clientY: 100, button: 0, buttons: 1 });
    const content = screen.getByTestId('remote-window-video-content');
    const zoomLayer = screen.getByTestId('remote-window-zoom-layer');
    const panLayer = screen.getByTestId('remote-window-pan-layer');
    const fitWidth = Math.min(300 / 800, 200 / 560) * 800;
    const readScale = (el: HTMLElement) => {
      const m = /scale\(([^)]+)\)/.exec(el.style.transform || '');
      return m ? Number.parseFloat(m[1]!) : 1;
    };
    const readTranslateY = (el: HTMLElement) => {
      const m = /translate3d\([^,]+,\s*([^,]+),/.exec(el.style.transform || '');
      return m ? Number.parseFloat(m[1]!) : 0;
    };
    await waitFor(() => {
      expect(readScale(zoomLayer)).toBeGreaterThan(1);
      expect(Number.parseFloat(content.style.width || '0')).toBeCloseTo(fitWidth, 1);
    });
    fireEvent.pointerUp(surface, { pointerId: 1, pointerType: 'touch', clientX: 70, clientY: 100, button: 0, buttons: 0 });
    await flushRemoteWindowSurfaceLayout();
    const panYAfterPinch = readTranslateY(panLayer);
    fireEvent.pointerMove(surface, { pointerId: 2, pointerType: 'touch', clientX: 230, clientY: 120, button: 0, buttons: 1 });
    expect(readTranslateY(panLayer)).toBe(panYAfterPinch);
    expect(sendInput).not.toHaveBeenCalled();
    sendInput.mockClear();
    fireEvent.pointerUp(surface, { pointerId: 2, pointerType: 'touch', clientX: 260, clientY: 100, button: 0, buttons: 0 });
    // Zoomed single-finger motion pans the local projection only: it must move
    // the rendering and must never reach the remote target.
    const panYBeforePan = readTranslateY(panLayer);
    fireEvent.pointerDown(surface, { pointerId: 5, pointerType: 'touch', clientX: 150, clientY: 100, button: 0, buttons: 1 });
    fireEvent.pointerMove(surface, { pointerId: 5, pointerType: 'touch', clientX: 150, clientY: 60, button: 0, buttons: 1 });
    await waitFor(() => {
      expect(readTranslateY(panLayer)).not.toBe(panYBeforePan);
    });
    expect(sendInput).not.toHaveBeenCalled();
    fireEvent.pointerUp(surface, { pointerId: 5, pointerType: 'touch', clientX: 150, clientY: 60, button: 0, buttons: 0 });
    expect(sendInput).not.toHaveBeenCalled();
    sendInput.mockClear();

    const leftBeforeTwoFingerScroll = Number.parseFloat(content.style.left || '0');
    fireEvent.pointerDown(surface, { pointerId: 3, pointerType: 'touch', clientX: 100, clientY: 90, button: 0, buttons: 1 });
    fireEvent.pointerDown(surface, { pointerId: 4, pointerType: 'touch', clientX: 150, clientY: 90, button: 0, buttons: 1 });
    fireEvent.pointerMove(surface, { pointerId: 3, pointerType: 'touch', clientX: 120, clientY: 110, button: 0, buttons: 1 });
    fireEvent.pointerMove(surface, { pointerId: 4, pointerType: 'touch', clientX: 170, clientY: 110, button: 0, buttons: 1 });
    fireEvent.pointerMove(surface, { pointerId: 3, pointerType: 'touch', clientX: 135, clientY: 125, button: 0, buttons: 1 });
    fireEvent.pointerMove(surface, { pointerId: 4, pointerType: 'touch', clientX: 185, clientY: 125, button: 0, buttons: 1 });

    await waitFor(() => {
      expect(actionRemoteInputPayloads(sendInput).some((payload) => payload.event.kind === 'scroll')).toBe(true);
    });
    expect(Number.parseFloat(content.style.width || '0')).toBeGreaterThanOrEqual(fitWidth);
    expect(Number.parseFloat(content.style.left || '0')).toBe(leftBeforeTwoFingerScroll);
    expect(screen.queryByTestId('remote-window-minimap')).toBeNull();
    expectEveryRemoteInputIsActionOnly(sendInput);
    // 双指同向移动保真两个轴：这一手势横向位移 35px、纵向 35px，
    // 必须同时发出 deltaX/deltaY，而不是丢弃横向分量。
    expect(actionRemoteInputPayloads(sendInput).every((payload) => payload.event.kind === 'scroll')).toBe(true);
    expect(actionRemoteInputPayloads(sendInput).some((payload) => payload.event.deltaX !== 0)).toBe(true);
  });

  it('routes floating two-finger vertical movement to realtime remote scroll actions without entering fullscreen', async () => {
    const mediaStream = { id: 'media-stream-1' } as MediaStream;
    const sendInput = vi.fn();
    const requestTargets = vi.fn(async () => ({
      requestId: 'rw-1',
      targets: [makeTarget('app-1', 'TextEdit', 'app-window')],
    }));
    const startStream = vi.fn(async (_sessionId: string, _target: RemoteWindowStreamTargetManifest, streamId: string) => ({
      streamId,
      mediaStream,
    }));

    render(
      <RemoteWindowOverlay
        activeSessionId="session-1"
        requestTargets={requestTargets}
        startStream={startStream}
        sendInput={sendInput}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: '打开远程窗口' }));
    await screen.findByTestId('remote-window-target-app-1');
    fireEvent.click(screen.getByTestId('remote-window-target-app-1'));
    await screen.findByTestId('remote-window-video');
    fireEvent.click(getLayoutActionByRole('打开浮窗'));
    expect(sendInput).not.toHaveBeenCalled();

    const surface = screen.getByTestId('remote-window-video-surface');
    Object.defineProperty(surface, 'getBoundingClientRect', {
      configurable: true,
      value: () => ({
        x: 0,
        y: 0,
        left: 0,
        top: 0,
        right: 300,
        bottom: 200,
        width: 300,
        height: 200,
        toJSON: () => ({}),
      }),
    });

    fireEvent.pointerDown(surface, { pointerId: 51, pointerType: 'touch', clientX: 110, clientY: 130, button: 0, buttons: 1 });
    fireEvent.pointerDown(surface, { pointerId: 52, pointerType: 'touch', clientX: 190, clientY: 130, button: 0, buttons: 1 });
    fireEvent.pointerMove(surface, { pointerId: 51, pointerType: 'touch', clientX: 110, clientY: 90, button: 0, buttons: 1 });
    expect(sendInput).not.toHaveBeenCalled();
    fireEvent.pointerMove(surface, { pointerId: 52, pointerType: 'touch', clientX: 190, clientY: 90, button: 0, buttons: 1 });
    await waitForActionRemoteInputCount(sendInput, 1);
    fireEvent.pointerMove(surface, { pointerId: 51, pointerType: 'touch', clientX: 110, clientY: 50, button: 0, buttons: 1 });
    fireEvent.pointerMove(surface, { pointerId: 52, pointerType: 'touch', clientX: 190, clientY: 50, button: 0, buttons: 1 });
    await waitForActionRemoteInputCount(sendInput, 3);
    fireEvent.pointerUp(surface, { pointerId: 51, pointerType: 'touch', clientX: 110, clientY: 50, button: 0, buttons: 0 });
    fireEvent.pointerUp(surface, { pointerId: 52, pointerType: 'touch', clientX: 190, clientY: 50, button: 0, buttons: 0 });
    await waitForActionRemoteInputCount(sendInput, 3);
    expectEveryRemoteInputIsActionOnly(sendInput);
    expect(screen.getByTestId('remote-window-locked-overlay').getAttribute('data-mode')).toBe('floating');
    // The commit event carries the travel accumulated during the observe window
    // (40px raw here), while later events stay per-sample (20px raw). The emitted
    // total therefore equals the full 80px gesture travel exactly once.
    expect(actionRemoteInputPayloads(sendInput).map((payload) => payload.event)).toEqual([
      expect.objectContaining({
        kind: 'scroll',
        unit: 'pixel',
        deltaX: 0,
        deltaY: 112,
      }),
      expect.objectContaining({
        kind: 'scroll',
        unit: 'pixel',
        deltaX: 0,
        deltaY: 56,
      }),
      expect.objectContaining({
        kind: 'scroll',
        unit: 'pixel',
        deltaX: 0,
        deltaY: 56,
      }),
    ]);
  });

  it('keeps the requested virtual resolution through final catalog admission and never starts after leaving', async () => {
    const template = makeTarget('app-window:0:display:virtual:1280x800', '触控扩展屏', 'app-window');
    Object.assign(template.videoTarget, { pid: 0, appBundleId: 'com.zterm.virtual-display', windowId: 'display:virtual:1280x800' });
    const target = resolveWorkspaceStreamTarget([template], 'app-window:0:display:virtual:800x1280', 'stream')!;
    const startStream = vi.fn(async (_sessionId: string, _target: RemoteWindowStreamTargetManifest, streamId: string) => ({
      streamId, mediaStream: { id: 'virtual' } as MediaStream,
    }));
    const props = { workspacePane: true, activeSessionId: 'virtual', startStream,
      resolveLaunchTarget: (selection: RemoteWindowStreamTargetManifest, targets: RemoteWindowStreamTargetManifest[]) =>
        resolveWorkspaceStreamTarget(targets, selection.streamTargetId, 'stream'),
      pendingStreamLaunchIntent: { nonce: 1, sessionId: 'virtual', target } };
    const snapshot = { requestId: 'virtual', targets: [template] };
    const first = render(<RemoteWindowOverlay {...props} requestTargets={async () => snapshot} />);
    await waitFor(() => expect(startStream).toHaveBeenCalledTimes(1));
    expect(startStream.mock.calls[0]![1].videoTarget.windowId).toBe('display:virtual:800x1280');
    first.unmount();
    let release!: (next: typeof snapshot) => void;
    const pending = new Promise<typeof snapshot>(resolve => { release = resolve; });
    const requestTargets = vi.fn(() => pending);
    const second = render(<RemoteWindowOverlay {...props} requestTargets={requestTargets} />);
    await waitFor(() => expect(requestTargets).toHaveBeenCalled());
    second.unmount();
    await act(async () => { release(snapshot); await pending; });
    expect(startStream).toHaveBeenCalledTimes(1);
  });

  it('renders workspace tabs between the target name and primary actions without hiding the add control', async () => {
    const workspaceTabs = <button type="button" aria-label="新增工作区标签">+</button>;
    const requestTargets = vi.fn(async () => ({
      requestId: 'rw-workspace-toolbar',
      targets: [makeTarget('workspace-toolbar-app', 'Chrome', 'app-window')],
    }));
    const startStream = vi.fn(async (_sessionId: string, _target: RemoteWindowStreamTargetManifest, streamId: string) => ({
      streamId,
      mediaStream: { id: 'workspace-toolbar-stream' } as MediaStream,
    }));

    render(<RemoteWindowOverlay activeSessionId="workspace-toolbar-session" workspaceTabs={workspaceTabs} requestTargets={requestTargets} startStream={startStream} />);
    fireEvent.click(screen.getByRole('button', { name: '打开远程窗口' }));
    fireEvent.click(await screen.findByTestId('remote-window-target-workspace-toolbar-app'));
    await screen.findByTestId('remote-window-locked-toolbar');

    const targetName = screen.getByTestId('remote-window-active-app-switch-button');
    const tabs = screen.getByRole('button', { name: '新增工作区标签' });
    const layout = screen.getByRole('button', { name: '布局' });
    expect(layout.compareDocumentPosition(tabs) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(tabs.compareDocumentPosition(targetName) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(tabs.closest('[data-testid="remote-window-workspace-tabs"]')).toBeTruthy();
  });

  it('keeps both browser and ordinary app pinch local without passing zoom keys to remote', async () => {
    vi.stubGlobal('screen', { width: 390, height: 844 });
    const browser = makeTarget('workspace-browser', 'Safari', 'app-window');
    browser.videoTarget.appBundleId = 'com.apple.Safari';
    const mediaStream = { id: 'workspace-browser-stream' } as MediaStream;
    const sendInput = vi.fn();
    const requestTargets = vi.fn(async () => ({ requestId: 'rw-browser-zoom', targets: [browser] }));
    const startStream = vi.fn(async (_sessionId: string, _target: RemoteWindowStreamTargetManifest, streamId: string) => ({ streamId, mediaStream }));

    render(<RemoteWindowOverlay activeSessionId="workspace-browser-session" browserOnly workspacePane workspaceSlotId="book/browser"
      pendingStreamLaunchIntent={{ nonce: 1, sessionId: 'workspace-browser-session', target: browser }}
      requestTargets={requestTargets} startStream={startStream} sendInput={sendInput} />);
    await waitFor(() => expect(startStream).toHaveBeenCalled());
    const surface = await screen.findByTestId('remote-window-video-surface');
    Object.defineProperty(surface, 'getBoundingClientRect', {
      configurable: true,
      value: () => ({ x: 0, y: 0, left: 0, top: 0, right: 300, bottom: 200, width: 300, height: 200, toJSON: () => ({}) }),
    });
    await flushRemoteWindowSurfaceLayout();
    sendInput.mockClear();
    const pair = pinchMove(surface, 'out');
    await releasePair(surface, pair.firstPointerId, pair.secondPointerId, pair.firstEndX, pair.secondEndX, pair.y);
    expect(actionRemoteInputPayloads(sendInput)).toEqual([]);
    await waitFor(() => expect(Number(/scale\(([^)]+)\)/.exec(screen.getByTestId('remote-window-zoom-layer').style.transform)?.[1])).toBeGreaterThan(1));

    cleanup();
    sendInput.mockClear();
    const app = makeTarget('workspace-ordinary-app', 'TextEdit', 'app-window');
    const appRequestTargets = vi.fn(async () => ({ requestId: 'rw-app-pinch', targets: [app] }));
    render(<RemoteWindowOverlay activeSessionId="workspace-app-session" requestTargets={appRequestTargets} startStream={startStream} sendInput={sendInput} />);
    fireEvent.click(screen.getByRole('button', { name: '打开远程窗口' }));
    fireEvent.click(await screen.findByTestId('remote-window-target-workspace-ordinary-app'));
    await screen.findByRole('button', { name: '布局' });
    clickLayoutAction('打开浮窗');
    fireEvent.click(await screen.findByRole('button', { name: '关闭浮窗' }));
    const appSurface = await screen.findByTestId('remote-window-video-surface');
    Object.defineProperty(appSurface, 'getBoundingClientRect', {
      configurable: true,
      value: () => ({ x: 0, y: 0, left: 0, top: 0, right: 300, bottom: 200, width: 300, height: 200, toJSON: () => ({}) }),
    });
    await flushRemoteWindowSurfaceLayout();
    const appPinch = pinchMove(appSurface, 'out');
    await releasePair(appSurface, appPinch.firstPointerId, appPinch.secondPointerId, appPinch.firstEndX, appPinch.secondEndX, appPinch.y);
    expect(actionRemoteInputPayloads(sendInput)).toEqual([]);
    await waitFor(() => expect(Number(/scale\(([^)]+)\)/.exec(screen.getByTestId('remote-window-zoom-layer').style.transform)?.[1])).toBeGreaterThan(1));
    vi.unstubAllGlobals();
  });

  it.each(['stream', 'target'])('refuses workspace input when the start offer acknowledges a different %s', async mismatch => {
    const target = makeTarget('app', 'Editor', 'app-window');
    const sendInput = vi.fn();
    const context = vi.fn();
    const failure = vi.fn();
    render(<RemoteWindowOverlay workspacePane workspaceSlotId="book/1" activeSessionId="host"
      pendingStreamLaunchIntent={{ nonce: 1, sessionId: 'host', target }}
      requestTargets={async () => ({ requestId: 'test', targets: [target] })}
      startStream={async (_session, _target, streamId) => ({
        streamId, mediaStream: { id: streamId } as MediaStream,
        started: makeStartedPayload(mismatch === 'stream' ? 'stale' : streamId,
          mismatch === 'target' ? 'stale' : target.streamTargetId, 800, 560),
      })}
      sendInput={sendInput} onInputContextChange={context} onWorkspaceFailure={failure} />);
    await screen.findByTestId('remote-window-video');
    fireEvent.keyDown(screen.getByTestId('remote-window-video-surface'), { key: 'x', code: 'KeyX' });
    expect(sendInput).not.toHaveBeenCalled();
    expect(context.mock.calls.at(-1)?.[0]?.targetId).toBeUndefined();
    expect(failure).toHaveBeenCalledWith('串流确认与工作区目标不一致');
  });

  it('requires workspace focus confirmation before input and invalidates a stale workspace owner', async () => {
    const target = makeTarget('app', 'Editor', 'app-window');
    const pendingStreamLaunchIntent = { nonce: 1, sessionId: 'host', target };
    const sendInput = vi.fn();
    const context = vi.fn();
    let confirm!: () => void;
    const startStream = vi.fn((_s: string, _t: RemoteWindowStreamTargetManifest, streamId: string) =>
      new Promise<{ streamId: string; mediaStream: MediaStream }>(resolve => {
        confirm = () => resolve({ streamId, mediaStream: { id: streamId } as MediaStream });
      }));
    const view = (workspaceSlotId?: string) => <RemoteWindowOverlay workspacePane workspaceSlotId={workspaceSlotId}
      activeSessionId="host" pendingStreamLaunchIntent={pendingStreamLaunchIntent} startStream={startStream}
      requestTargets={async () => ({ requestId: 'test', targets: [target] })}
      sendInput={sendInput} onInputContextChange={context} />;
    const { rerender } = render(view('book/A'));
    await waitFor(() => expect(startStream).toHaveBeenCalledOnce());
    const type = () => fireEvent.keyDown(screen.getByTestId('remote-window-video-surface'), { key: 'a', code: 'KeyA' });
    type();
    expect(sendInput).not.toHaveBeenCalled();
    expect(context.mock.calls.at(-1)?.[0]?.targetId).toBeUndefined();
    await act(async () => confirm());
    await screen.findByTestId('remote-window-video');
    type();
    expect(sendInput).toHaveBeenCalledOnce();
    rerender(view('book/B'));
    type();
    expect(context.mock.calls.at(-1)?.[0]).toBeNull();
    rerender(view(undefined));
    type();
    expect(sendInput).toHaveBeenCalledOnce();
  });

  it('publishes workspace candidate readiness once after decoding and rejects a failed launch', async () => {
    const target = makeTarget('candidate', 'Candidate', 'app-window');
    const ready = vi.fn();
    const failure = vi.fn();
    const mediaStream = { id: 'wire' } as MediaStream;
    let frame: VideoFrameRequestCallback | undefined;
    vi.mocked(HTMLVideoElement.prototype.requestVideoFrameCallback).mockImplementation(callback => {
      frame = callback;
      return 1;
    });
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage: vi.fn() } as unknown as CanvasRenderingContext2D);
    const view = (fail: boolean) => <RemoteWindowOverlay workspacePane workspaceCandidate workspaceSlotId="book/candidate"
      activeSessionId="candidate" pendingStreamLaunchIntent={{ sessionId: 'candidate', nonce: 1, target }}
      requestTargets={async () => ({ requestId: 'test', targets: [target] })}
      startStream={async (_s, _t, streamId) => {
        if (fail) throw new Error('候选布局无效');
        return { streamId, mediaStream };
      }} onStreamPlaying={ready} onWorkspaceFailure={failure} />;
    const first = render(view(false));
    const video = await screen.findByTestId('remote-window-video');
    await waitFor(() => expect(frame).toBeDefined());
    expect(ready).not.toHaveBeenCalled();
    Object.defineProperties(video, {
      readyState: { value: 4 }, videoWidth: { value: 800 }, videoHeight: { value: 600 },
    });
    for (const presentedFrames of [1, 2]) act(() => frame?.(0, { presentedFrames } as VideoFrameCallbackMetadata));
    await waitFor(() => expect(ready).toHaveBeenCalledOnce());
    expect(failure).not.toHaveBeenCalled();
    first.unmount();
    render(view(true));
    await waitFor(() => expect(failure).toHaveBeenCalledWith(expect.stringContaining('候选布局无效')));
    expect(ready).toHaveBeenCalledOnce();
  });

  it('has exactly one focus decision across visibility, ownership, layout, permission and receipt states', () => {
    type Facts = Parameters<typeof decideWorkspaceFocus>[0];
    const target = makeTarget('a', 'A', 'app-window');
    const state = {
      phase: 'targetLocked', requestEpoch: 1, target, targets: [target], mode: 'fullscreen',
      streamStarted: true, streamStatus: 'streaming', streamId: 'stream', errors: [],
    } satisfies Facts['state'];
    const focus = {
      phase: 'focus-committed', revision: 3, activeTargetId: 'a', pendingTargetId: null, focusStreamId: 'stream',
      workspaceReceipt: { slotId: 'page/group', sessionId: 'host', streamId: 'stream', revision: 3 },
      overviewCropTargetId: null, error: null,
    } satisfies Facts['focus'];
    const base = { workspace: true, workspaceSlotId: 'page/group', candidate: false, focused: true,
      session: 'host', state, focus } satisfies Facts;
    const receipts: Facts['focus'][] = [
      focus, { ...focus, phase: 'idle', workspaceReceipt: undefined },
      { ...focus, workspaceReceipt: { ...focus.workspaceReceipt, revision: 2 } },
      { ...focus, workspaceReceipt: { ...focus.workspaceReceipt, slotId: 'other' } },
      { ...focus, workspaceReceipt: { ...focus.workspaceReceipt, sessionId: 'stale' } },
      { ...focus, focusStreamId: 'stale' }, { ...focus, activeTargetId: 'b' },
      { ...focus, phase: 'focus-updating', pendingTargetId: 'b' },
      { ...focus, phase: 'error', pendingTargetId: 'b', unresolvedAcceptance: true },
    ];
    const states: Facts['state'][] = [state, { ...state, streamStatus: 'error' }, { ...state, streamStarted: false },
      { ...state, streamId: undefined }, { ...state, target: makeTarget('a', 'pane', 'iterm2-pane') },
      { phase: 'closed', requestEpoch: 2 }];
    const layouts = [{}, { atlas: ['a', 'b'], requested: 'a', slot: 'a' },
      { atlas: ['a', 'b'], requested: 'b', slot: 'a' }, { atlas: ['a', 'b'], requested: 'b', slot: 'b' }];
    for (const workspace of [true, false]) for (const candidate of [true, false])
      for (const blocked of [true, false]) for (const focused of [true, false])
        for (const current of states) for (const receipt of receipts) for (const layout of layouts) {
          const plan = decideWorkspaceFocus({ ...base, ...layout, workspace, candidate, blocked, focused,
            state: current, focus: receipt });
          if (candidate || blocked || (workspace && (!focused || receipt !== focus))) {
            expect(plan.input).toBe(false);
          }
        }
    expect(decideWorkspaceFocus(base).input).toBe(true);
    expect(decideWorkspaceFocus({ ...base, focused: false }).controls).toBe(false);
    expect(decideWorkspaceFocus({ ...base, session: null }).input).toBe(false);
  });

  it('applies the focus table to live input and refuses conflicting rules before starting a stream', async () => {
    const target = makeTarget('a', 'A', 'app-window');
    const launch = { nonce: 1, sessionId: 'host', target };
    const sendInput = vi.fn();
    const startStream = vi.fn(async (_s: string, _t: RemoteWindowStreamTargetManifest, streamId: string) => ({
      streamId, mediaStream: { id: streamId } as MediaStream,
    }));
    const view = () => <RemoteWindowOverlay workspacePane workspaceSlotId="book/a" activeSessionId="host"
      pendingStreamLaunchIntent={launch} startStream={startStream} sendInput={sendInput}
      requestTargets={async () => ({ requestId: 'test', targets: [target] })} />;
    const allow = WORKSPACE_FOCUS_RULES.find(rule => rule.plan.input)!;
    const previous = allow.plan;
    const mounted = render(view());
    await screen.findByTestId('remote-window-video');
    const key = () => fireEvent.keyDown(screen.getByTestId('remote-window-video-surface'), { key: 'a', code: 'KeyA' });
    key();
    expect(sendInput).toHaveBeenCalledOnce();
    sendInput.mockClear();
    try {
      allow.plan = { ...previous, input: false };
      mounted.rerender(view());
      key();
      expect(sendInput).not.toHaveBeenCalled();
    } finally { allow.plan = previous; mounted.unmount(); }
    startStream.mockClear();
    const rules = WORKSPACE_FOCUS_RULES as unknown as Array<{ condition: string; plan: unknown }>;
    const duplicates = rules.map(rule => ({ ...rule }));
    rules.push(...duplicates);
    try {
      expect(() => render(view())).toThrow('TABLE_RULE_AMBIGUOUS');
      expect(startStream).not.toHaveBeenCalled();
      expect(sendInput).not.toHaveBeenCalled();
    } finally { rules.splice(rules.length - duplicates.length, duplicates.length); }
  });

  it.each([false, true])('blocks keyboard and scheduled delivery during layout editing, workspace=%s', async workspace => {
    const target = makeTarget('edit', 'Editor', 'app-window');
    const sendInput = vi.fn();
    const launch = { nonce: 1, sessionId: 'host', target };
    const view = (blocked: boolean) => <WorkspaceControlsProvider blocked={blocked} onLayout={vi.fn()}>
      <RemoteWindowOverlay workspacePane={workspace} workspaceSlotId={workspace ? 'book/edit' : undefined}
        activeSessionId="host" pendingStreamLaunchIntent={launch}
        startStream={async (_s, _t, streamId) => ({ streamId, mediaStream: { id: streamId } as MediaStream })}
        requestTargets={async () => ({ requestId: 'test', targets: [target] })} sendInput={sendInput} />
      <WorkspaceControls />
    </WorkspaceControlsProvider>;
    const { rerender } = render(view(false));
    await screen.findByTestId('remote-window-video');
    vi.useFakeTimers();
    try {
      fireEvent.click(screen.getByTestId('remote-window-input-fav-toggle-pill'));
      const input = screen.getByTestId('remote-window-standalone-input');
      fireEvent.change(input, { target: { value: 'hold' } });
      fireEvent.click(screen.getByTestId('remote-window-standalone-send'));
      expect(sendInput.mock.calls.map(([, payload]) => payload.event.phase)).toEqual(['down']);
      sendInput.mockClear();
      rerender(view(true));
      fireEvent.keyDown(screen.getByTestId('remote-window-video-surface'), { key: 'x', code: 'KeyX' });
      fireEvent.keyDown(input, { key: 'Enter', code: 'Enter' });
      act(() => vi.advanceTimersByTime(3000));
      expect(sendInput).not.toHaveBeenCalled();
      rerender(view(false));
      fireEvent.keyDown(screen.getByTestId('remote-window-video-surface'), { key: 'a', code: 'KeyA' });
      expect(sendInput).toHaveBeenCalledOnce();
    } finally { vi.useRealTimers(); }
  });

  it.each([false, true])('restores the selected window after late previews and browser promotion, atlas=%s', async atlas => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage: vi.fn() } as unknown as CanvasRenderingContext2D);
    const targets = ['codex', 'chatgpt', 'browser'].map((id, index) => {
      const target = makeTarget(id, id, 'app-window');
      if (id === 'browser') target.videoTarget.appBundleId = 'com.apple.Safari';
      target.videoTarget.windowId = String(100 + index);
      return target;
    });
    const frame = new Map<HTMLVideoElement, VideoFrameRequestCallback>();
    vi.mocked(HTMLVideoElement.prototype.requestVideoFrameCallback).mockImplementation(function (this: HTMLVideoElement, callback) {
      frame.set(this, callback);
      return frame.size;
    });
    const sendInput = vi.fn();
    const first = createDeferred<void>();
    const second = createDeferred<void>();
    const updateFocus = vi.fn().mockImplementationOnce(() => first.promise).mockImplementationOnce(() => second.promise)
      .mockRejectedValue(new Error('stage_slot_unavailable'));
    const startStream = vi.fn(async (_session: string, _target: RemoteWindowStreamTargetManifest, streamId: string) => ({
      streamId, mediaStream: { id: streamId } as MediaStream,
    }));
    const sibling = makeTarget('sibling', 'Sibling', 'app-window');
    sibling.videoTarget.windowId = '103';
    const members = atlas ? [targets[0]!, sibling] : undefined;
    const intents = targets.map(target => ({ nonce: 1, sessionId: 'shared', target }));
    if (members) startStream.mockImplementationOnce(async (_session, target, streamId) => ({
      streamId, mediaStream: { id: streamId } as MediaStream,
      started: { ...makeStartedPayload(streamId, target.streamTargetId, 1600, 1120),
        tiledLayout: { cols: 2, rows: 2, slots: members.map((item, index) => ({
          targetId: item.streamTargetId, pid: item.videoTarget.pid, windowId: Number(item.videoTarget.windowId),
          nx: index / 2, ny: 0, nw: .5, nh: .5,
        })) } },
    }));
    const view = (focus: number) => <WorkspaceControlsProvider blocked={false} onLayout={vi.fn()}>
      {intents.map((intent, index) => <RemoteWindowOverlay key={index} workspacePane workspaceSplit
        workspaceSlotId={'page/' + index} workspaceFocused={focus === index} browserOnly={index === 2}
        workspaceAtlasTargets={index === 0 ? members : undefined} workspaceAtlasFocus={index === 0 ? members?.[0]?.streamTargetId : undefined}
        activeSessionId="shared" pendingStreamLaunchIntent={intent} startStream={startStream} updateFocus={updateFocus}
        requestTargets={async () => ({ requestId: 'test', targets: [intent.target] })} sendInput={sendInput} />)}
      <WorkspaceControls />
    </WorkspaceControlsProvider>;
    const { rerender } = render(view(0));
    await waitFor(() => expect(screen.getAllByTestId('remote-window-video')).toHaveLength(3));
    const key = (i: number) => fireEvent.keyDown(screen.getAllByTestId('remote-window-video-surface')[i], { key: 'a', code: 'KeyA' });
    const renderFrame = async (i: number) => {
      const video = screen.getAllByTestId('remote-window-video')[i] as HTMLVideoElement;
      await waitFor(() => expect(frame.has(video)).toBe(true));
      Object.defineProperties(video, { readyState: { value: 4 }, videoWidth: { value: 840 }, videoHeight: { value: 600 } });
      await act(async () => { frame.get(video)!(0, { presentedFrames: 1 } as VideoFrameCallbackMetadata); });
    };
    await renderFrame(0);
    expect(updateFocus).toHaveBeenCalledOnce();
    key(0);
    expect(sendInput).not.toHaveBeenCalled();
    await renderFrame(2);
    expect(updateFocus.mock.calls.map(call => call[2].streamTargetId)).toEqual(['codex', 'codex']);
    await act(async () => first.resolve());
    key(0);
    expect(sendInput).not.toHaveBeenCalled();
    await act(async () => second.resolve());
    key(0); key(2);
    expect(sendInput).toHaveBeenCalledOnce();
    rerender(view(1));
    await renderFrame(1);
    expect(updateFocus.mock.calls.map(call => call[2].streamTargetId)).toEqual(['codex', 'codex', 'chatgpt']);
    key(0); key(1); key(2);
    expect(sendInput).toHaveBeenCalledOnce();
    expect(screen.getByTestId('remote-window-input-error').textContent).toContain('stage_slot_unavailable');
    updateFocus.mockResolvedValueOnce(undefined);
    await act(async () => rerender(view(2)));
    expect(updateFocus.mock.calls.at(-1)?.[2].streamTargetId).toBe('browser');
    key(0); key(1); key(2);
    expect(sendInput).toHaveBeenCalledTimes(2);
    expect(sendInput.mock.calls.at(-1)?.[1].targetId).toBe('browser');
    sendInput.mockClear();
    const back = createDeferred<void>();
    updateFocus.mockImplementationOnce(() => back.promise);
    rerender(view(0));
    key(0); key(2);
    expect(sendInput).not.toHaveBeenCalled();
    expect(updateFocus.mock.calls.at(-1)?.[2].streamTargetId).toBe('codex');
    expect(updateFocus.mock.calls.at(-1)?.[1]).toBe(startStream.mock.calls[0]![2]);
    await act(async () => back.resolve());
    key(0); key(2);
    expect(sendInput).toHaveBeenCalledOnce();
    expect(sendInput.mock.calls.at(-1)?.[1].targetId).toBe('codex');
    expect(startStream).toHaveBeenCalledTimes(3);
  });

  it('keeps one global workspace toolbar and editor through pane changes and blocks candidate input', async () => {
    const targets = ['a', 'b'].map(id => makeTarget(id, id, 'app-window'));
    const sendInput = vi.fn();
    const onLayout = vi.fn();
    const startStream = vi.fn(async (_session: string, _target: RemoteWindowStreamTargetManifest, streamId: string) => ({
      streamId, mediaStream: { id: streamId } as MediaStream,
    }));
    const intents = targets.map(target => ({ nonce: 1, sessionId: target.streamTargetId, target }));
    const view = (focus: number, blocked = false, candidate = false) =>
      <WorkspaceControlsProvider blocked={blocked} onLayout={onLayout}>
        <button type="button" className="workspace-preview">预览 B</button>
        {intents.map((intent, index) => <RemoteWindowOverlay key={intent.sessionId} workspacePane workspaceSlotId={'book/' + intent.sessionId}
          workspaceFocused={index === focus || candidate} workspaceCandidate={candidate && index === 1}
          activeSessionId={intent.sessionId} pendingStreamLaunchIntent={intent} startStream={startStream}
          requestTargets={async () => ({ requestId: 'test', targets: [intent.target] })} sendInput={sendInput} />)}
        <WorkspaceControls />
      </WorkspaceControlsProvider>;
    const { rerender } = render(view(0, false, true));
    await waitFor(() => expect(screen.getAllByTestId('remote-window-video')).toHaveLength(2));
    const toolbar = screen.getByTestId('remote-window-locked-toolbar');
    expect(toolbar.closest('[data-workspace-controls]')).toBeTruthy();
    expect(toolbar.closest('[data-testid="remote-window-locked-overlay"]')).toBeNull();
    fireEvent.click(screen.getByTestId('remote-window-corner-layout'));
    expect(onLayout).toHaveBeenCalledOnce();
    const key = (i: number) => fireEvent.keyDown(screen.getAllByTestId('remote-window-video-surface')[i], { key: 'a', code: 'KeyA' });
    key(1);
    expect(sendInput).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('remote-window-input-fav-toggle-pill'));
    const input = screen.getByTestId('remote-window-standalone-input') as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: '只发给 A' } });
    fireEvent.pointerDown(screen.getByRole('button', { name: '预览 B' }));
    expect(screen.getByTestId('remote-window-standalone-input')).toBe(input);
    rerender(view(0, true));
    expect(input.isConnected).toBe(false);
    expect(screen.queryByTestId('remote-window-standalone-input')).toBeNull();
    expect(screen.queryByTestId('remote-window-standalone-send')).toBeNull();
    expect(screen.queryByTestId('remote-window-locked-toolbar')).toBeNull();
    key(0);
    expect(sendInput).not.toHaveBeenCalled();
    rerender(view(1));
    const inputForB = screen.getByTestId('remote-window-standalone-input') as HTMLTextAreaElement;
    expect(inputForB).not.toBe(input);
    expect(inputForB.value).toBe('');
    key(0);
    expect(sendInput).not.toHaveBeenCalled();
    key(1);
    expect(sendInput.mock.calls.at(-1)?.[1]?.targetId).toBe('b');
    rerender(view(0));
    expect(screen.getByTestId('remote-window-locked-toolbar')).toBeTruthy();
    const restoredInput = screen.getByTestId('remote-window-standalone-input') as HTMLTextAreaElement;
    expect(restoredInput.value).toBe('只发给 A');
    expect(startStream).toHaveBeenCalledTimes(2);
  });

  it('does not accept input or show workspace controls from an unfocused pane', async () => {
    const tabs = <button type="button" aria-label="不应显示的标签">+ 标签</button>;
    const mediaStream = { id: 'workspace-unfocused-stream' } as MediaStream;
    const sendInput = vi.fn();
    const requestTargets = vi.fn(async () => ({ requestId: 'rw-unfocused', targets: [makeTarget('workspace-unfocused-app', 'TextEdit', 'app-window')] }));
    const startStream = vi.fn(async (_sessionId: string, _target: RemoteWindowStreamTargetManifest, streamId: string) => ({ streamId, mediaStream }));

    render(<RemoteWindowOverlay activeSessionId="workspace-unfocused-session" pendingStreamLaunchIntent={{ nonce: 1, sessionId: 'workspace-unfocused-session', target: makeTarget('workspace-unfocused-app', 'TextEdit', 'app-window') }} workspaceTabs={tabs} workspacePane workspaceFocused={false} requestTargets={requestTargets} startStream={startStream} sendInput={sendInput} />);
    act(() => {
      remoteVirtualControlsSignalChannel.publish(
        toggleVirtualControlCollapsed(createDefaultVirtualControlsState(), 'virtual-mouse'),
      );
    });
    expect(screen.queryByRole('button', { name: '打开远程窗口' })).toBeNull();
    expect(screen.queryByRole('button', { name: '不应显示的标签' })).toBeNull();
    expect(screen.queryByTestId('remote-window-locked-toolbar')).toBeNull();
    expect(screen.queryByTestId('remote-window-virtual-mouse')).toBeNull();
  });

  it('keeps a floating pinch and double tap in floating mode until drawer promotion', async () => {
    const mediaStream = { id: 'media-stream-floating-pinch' } as MediaStream;
    const requestTargets = vi.fn(async () => ({
      requestId: 'rw-floating-pinch',
      targets: [makeTarget('app-floating-pinch', 'TextEdit', 'app-window')],
    }));
    const startStream = vi.fn(async (
      _sessionId: string,
      _target: RemoteWindowStreamTargetManifest,
      streamId: string,
    ) => ({ streamId, mediaStream }));

    render(
      <RemoteWindowOverlay
        activeSessionId="session-floating-pinch"
        requestTargets={requestTargets}
        startStream={startStream}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: '打开远程窗口' }));
    fireEvent.click(await screen.findByTestId('remote-window-target-app-floating-pinch'));
    await waitFor(() => {
      expect(screen.getByTestId('remote-window-locked-overlay').getAttribute('data-mode')).toBe('fullscreen');
    });
    clickLayoutAction('打开浮窗');
    const surface = await screen.findByTestId('remote-window-video-surface');
    Object.defineProperty(surface, 'getBoundingClientRect', {
      configurable: true,
      value: () => ({
        x: 0,
        y: 0,
        left: 0,
        top: 0,
        right: 300,
        bottom: 200,
        width: 300,
        height: 200,
        toJSON: () => ({}),
      }),
    });
    await flushRemoteWindowSurfaceLayout();

    fireEvent.touchEnd(surface, {
      touches: [{ identifier: 2, clientX: 190, clientY: 100 }],
      changedTouches: [{ identifier: 1, clientX: 110, clientY: 100 }],
    });
    fireEvent.touchEnd(surface, {
      touches: [],
      changedTouches: [{ identifier: 2, clientX: 190, clientY: 100 }],
    });

    expect(screen.getByTestId('remote-window-locked-overlay').getAttribute('data-mode')).toBe('floating');

    fireEvent.pointerDown(surface, {
      pointerId: 3,
      pointerType: 'touch',
      clientX: 150,
      clientY: 100,
      button: 0,
      buttons: 1,
    });
    fireEvent.pointerUp(surface, {
      pointerId: 3,
      pointerType: 'touch',
      clientX: 150,
      clientY: 100,
      button: 0,
      buttons: 0,
    });
    fireEvent.pointerDown(surface, {
      pointerId: 4,
      pointerType: 'touch',
      clientX: 150,
      clientY: 100,
      button: 0,
      buttons: 1,
    });
    fireEvent.pointerUp(surface, {
      pointerId: 4,
      pointerType: 'touch',
      clientX: 150,
      clientY: 100,
      button: 0,
      buttons: 0,
    });

    await waitFor(() => {
      expect(screen.getByTestId('remote-window-locked-overlay').getAttribute('data-mode')).toBe('floating');
    });
  });

  it('keeps nearly parallel two-finger vertical movement as scroll instead of pinch zoom', async () => {
    const mediaStream = { id: 'media-stream-1' } as MediaStream;
    const sendInput = vi.fn();
    const requestTargets = vi.fn(async () => ({
      requestId: 'rw-1',
      targets: [makeTarget('app-1', 'TextEdit', 'app-window')],
    }));
    const startStream = vi.fn(async (_sessionId: string, _target: RemoteWindowStreamTargetManifest, streamId: string) => ({
      streamId,
      mediaStream,
    }));

    render(
      <RemoteWindowOverlay
        activeSessionId="session-1"
        requestTargets={requestTargets}
        startStream={startStream}
        sendInput={sendInput}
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
        right: 300,
        bottom: 200,
        width: 300,
        height: 200,
        toJSON: () => ({}),
      }),
    });
    await flushRemoteWindowSurfaceLayout();

    fireEvent.pointerDown(surface, { pointerId: 53, pointerType: 'touch', clientX: 110, clientY: 130, button: 0, buttons: 1 });
    fireEvent.pointerDown(surface, { pointerId: 54, pointerType: 'touch', clientX: 190, clientY: 130, button: 0, buttons: 1 });
    fireEvent.pointerMove(surface, { pointerId: 53, pointerType: 'touch', clientX: 105, clientY: 90, button: 0, buttons: 1 });
    fireEvent.pointerMove(surface, { pointerId: 54, pointerType: 'touch', clientX: 195, clientY: 90, button: 0, buttons: 1 });
    await waitForActionRemoteInputCount(sendInput, 1);
    fireEvent.pointerUp(surface, { pointerId: 53, pointerType: 'touch', clientX: 105, clientY: 90, button: 0, buttons: 0 });
    fireEvent.pointerUp(surface, { pointerId: 54, pointerType: 'touch', clientX: 195, clientY: 90, button: 0, buttons: 0 });
    await waitForActionRemoteInputCount(sendInput, 1);
    expectEveryRemoteInputIsActionOnly(sendInput);
    expect(screen.queryByTestId('remote-window-minimap')).toBeNull();
    // Commit carries the observe-window travel (40px raw); the gesture totals 80px
    // raw and is emitted exactly once across the start + update events. 两指
    // 横向位移互为反向（-5px/+5px），中点横向位移为 0，因此 deltaX 仍为 0。
    expect(actionRemoteInputPayloads(sendInput).map((payload) => payload.event)).toEqual([
      expect.objectContaining({
        kind: 'scroll',
        unit: 'pixel',
        deltaX: 0,
        deltaY: 112,
      }),
    ]);
  });

  it('keeps vertical two-finger movement as scroll when distance changes but pinch axis intent is not clear', async () => {
    const mediaStream = { id: 'media-stream-1' } as MediaStream;
    const sendInput = vi.fn();
    const requestTargets = vi.fn(async () => ({
      requestId: 'rw-1',
      targets: [makeTarget('app-1', 'TextEdit', 'app-window')],
    }));
    const startStream = vi.fn(async (_sessionId: string, _target: RemoteWindowStreamTargetManifest, streamId: string) => ({
      streamId,
      mediaStream,
    }));

    render(
      <RemoteWindowOverlay
        activeSessionId="session-1"
        requestTargets={requestTargets}
        startStream={startStream}
        sendInput={sendInput}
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
        right: 300,
        bottom: 200,
        width: 300,
        height: 200,
        toJSON: () => ({}),
      }),
    });
    await flushRemoteWindowSurfaceLayout();

    fireEvent.pointerDown(surface, { pointerId: 71, pointerType: 'touch', clientX: 110, clientY: 130, button: 0, buttons: 1 });
    fireEvent.pointerDown(surface, { pointerId: 72, pointerType: 'touch', clientX: 190, clientY: 130, button: 0, buttons: 1 });
    fireEvent.pointerMove(surface, { pointerId: 71, pointerType: 'touch', clientX: 140, clientY: 90, button: 0, buttons: 1 });
    fireEvent.pointerMove(surface, { pointerId: 72, pointerType: 'touch', clientX: 220, clientY: 90, button: 0, buttons: 1 });
    await waitForActionRemoteInputCount(sendInput, 1);
    fireEvent.pointerUp(surface, { pointerId: 71, pointerType: 'touch', clientX: 140, clientY: 90, button: 0, buttons: 0 });
    fireEvent.pointerUp(surface, { pointerId: 72, pointerType: 'touch', clientX: 220, clientY: 90, button: 0, buttons: 0 });
    await waitForActionRemoteInputCount(sendInput, 1);
    expectEveryRemoteInputIsActionOnly(sendInput);
    expect(screen.queryByTestId('remote-window-minimap')).toBeNull();
    // 两指同向右移 30px、上移 40px，共模位移两个轴都要保真：deltaX/deltaY 均非零。
    expect(actionRemoteInputPayloads(sendInput).map((payload) => payload.event)).toEqual([
      expect.objectContaining({
        kind: 'scroll',
        unit: 'pixel',
        deltaX: -80,
        deltaY: 112,
      }),
    ]);
  });

  it('treats clear opposite-axis fullscreen pinch with vertical drift as zoom instead of scroll', async () => {
    const mediaStream = { id: 'media-stream-1' } as MediaStream;
    const sendInput = vi.fn();
    const requestTargets = vi.fn(async () => ({
      requestId: 'rw-1',
      targets: [makeTarget('app-1', 'TextEdit', 'app-window')],
    }));
    const startStream = vi.fn(async (_sessionId: string, _target: RemoteWindowStreamTargetManifest, streamId: string) => ({
      streamId,
      mediaStream,
    }));

    render(
      <RemoteWindowOverlay
        activeSessionId="session-1"
        requestTargets={requestTargets}
        startStream={startStream}
        sendInput={sendInput}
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
        right: 300,
        bottom: 200,
        width: 300,
        height: 200,
        toJSON: () => ({}),
      }),
    });
    await flushRemoteWindowSurfaceLayout();

    const content = screen.getByTestId('remote-window-video-content');
    fireEvent.pointerDown(surface, { pointerId: 91, pointerType: 'touch', clientX: 110, clientY: 130, button: 0, buttons: 1 });
    fireEvent.pointerDown(surface, { pointerId: 92, pointerType: 'touch', clientX: 190, clientY: 130, button: 0, buttons: 1 });
    fireEvent.pointerMove(surface, { pointerId: 91, pointerType: 'touch', clientX: 80, clientY: 90, button: 0, buttons: 1 });
    fireEvent.pointerMove(surface, { pointerId: 92, pointerType: 'touch', clientX: 220, clientY: 90, button: 0, buttons: 1 });
    fireEvent.pointerUp(surface, { pointerId: 91, pointerType: 'touch', clientX: 80, clientY: 90, button: 0, buttons: 0 });
    fireEvent.pointerUp(surface, { pointerId: 92, pointerType: 'touch', clientX: 220, clientY: 90, button: 0, buttons: 0 });

    const zoomLayer = screen.getByTestId('remote-window-zoom-layer');
    const readScale = (el: HTMLElement) => {
      const m = /scale\(([^)]+)\)/.exec(el.style.transform || '');
      return m ? Number.parseFloat(m[1]!) : 1;
    };
    await waitFor(() => {
      expect(readScale(zoomLayer)).toBeGreaterThan(1);
    });
    const scaleAfterFirstPinch = readScale(zoomLayer);

    fireEvent.pointerDown(surface, { pointerId: 93, pointerType: 'touch', clientX: 110, clientY: 120, button: 0, buttons: 1 });
    fireEvent.pointerDown(surface, { pointerId: 94, pointerType: 'touch', clientX: 190, clientY: 120, button: 0, buttons: 1 });
    fireEvent.pointerMove(surface, { pointerId: 93, pointerType: 'touch', clientX: 80, clientY: 120, button: 0, buttons: 1 });
    fireEvent.pointerMove(surface, { pointerId: 94, pointerType: 'touch', clientX: 220, clientY: 120, button: 0, buttons: 1 });
    fireEvent.pointerUp(surface, { pointerId: 93, pointerType: 'touch', clientX: 100, clientY: 120, button: 0, buttons: 0 });
    fireEvent.pointerUp(surface, { pointerId: 94, pointerType: 'touch', clientX: 200, clientY: 120, button: 0, buttons: 0 });

    await waitFor(() => {
      expect(readScale(zoomLayer)).toBeGreaterThan(scaleAfterFirstPinch);
    });
    const fitWidth = Math.min(300 / 800, 200 / 560) * 800;
    expect(Number.parseFloat(content.style.width || '0')).toBeCloseTo(fitWidth, 1);
    expect(sendInput).not.toHaveBeenCalled();
  });

  it('keeps an active two-finger scroll latched across later distance changes', async () => {
    const mediaStream = { id: 'media-stream-1' } as MediaStream;
    const sendInput = vi.fn();
    const requestTargets = vi.fn(async () => ({
      requestId: 'rw-1',
      targets: [makeTarget('app-1', 'TextEdit', 'app-window')],
    }));
    const startStream = vi.fn(async (_sessionId: string, _target: RemoteWindowStreamTargetManifest, streamId: string) => ({
      streamId,
      mediaStream,
    }));

    render(
      <RemoteWindowOverlay
        activeSessionId="session-1"
        requestTargets={requestTargets}
        startStream={startStream}
        sendInput={sendInput}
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
        right: 300,
        bottom: 200,
        width: 300,
        height: 200,
        toJSON: () => ({}),
      }),
    });
    await flushRemoteWindowSurfaceLayout();

    fireEvent.pointerDown(surface, { pointerId: 81, pointerType: 'touch', clientX: 110, clientY: 130, button: 0, buttons: 1 });
    fireEvent.pointerDown(surface, { pointerId: 82, pointerType: 'touch', clientX: 190, clientY: 130, button: 0, buttons: 1 });
    fireEvent.pointerMove(surface, { pointerId: 81, pointerType: 'touch', clientX: 110, clientY: 90, button: 0, buttons: 1 });
    fireEvent.pointerMove(surface, { pointerId: 82, pointerType: 'touch', clientX: 190, clientY: 90, button: 0, buttons: 1 });
    await waitForActionRemoteInputCount(sendInput, 1);
    sendInput.mockClear();

    fireEvent.pointerMove(surface, { pointerId: 81, pointerType: 'touch', clientX: 70, clientY: 90, button: 0, buttons: 1 });
    await waitForActionRemoteInputCount(sendInput, 1);
    expect(sendInput).toHaveBeenCalledTimes(1);
    expect(actionRemoteInputPayloads(sendInput).map((payload) => payload.event)).toEqual([
      expect.objectContaining({ kind: 'scroll' }),
    ]);
    fireEvent.pointerMove(surface, { pointerId: 82, pointerType: 'touch', clientX: 230, clientY: 90, button: 0, buttons: 1 });

    expect(screen.queryByTestId('remote-window-minimap')).toBeNull();
    await waitForActionRemoteInputCount(sendInput, 2);
    expect(sendInput).toHaveBeenCalledTimes(2);
    expect(actionRemoteInputPayloads(sendInput).map((payload) => payload.event)).toEqual([
      expect.objectContaining({ kind: 'scroll' }),
      expect.objectContaining({ kind: 'scroll' }),
    ]);
  });

  it('routes zoomed fullscreen two-finger vertical movement to remote scroll', async () => {
    const mediaStream = { id: 'media-stream-1' } as MediaStream;
    const sendInput = vi.fn();
    const requestTargets = vi.fn(async () => ({
      requestId: 'rw-1',
      targets: [makeTarget('app-1', 'TextEdit', 'app-window')],
    }));
    const startStream = vi.fn(async (_sessionId: string, _target: RemoteWindowStreamTargetManifest, streamId: string) => ({
      streamId,
      mediaStream,
    }));

    render(
      <RemoteWindowOverlay
        activeSessionId="session-1"
        requestTargets={requestTargets}
        startStream={startStream}
        sendInput={sendInput}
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
        right: 300,
        bottom: 200,
        width: 300,
        height: 200,
        toJSON: () => ({}),
      }),
    });
    await flushRemoteWindowSurfaceLayout();
    const content = screen.getByTestId('remote-window-video-content');

    fireEvent.pointerDown(surface, { pointerId: 61, pointerType: 'touch', clientX: 100, clientY: 100, button: 0, buttons: 1 });
    fireEvent.pointerDown(surface, { pointerId: 62, pointerType: 'touch', clientX: 200, clientY: 100, button: 0, buttons: 1 });
    fireEvent.pointerMove(surface, { pointerId: 61, pointerType: 'touch', clientX: 70, clientY: 100, button: 0, buttons: 1 });
    fireEvent.pointerMove(surface, { pointerId: 62, pointerType: 'touch', clientX: 260, clientY: 100, button: 0, buttons: 1 });
    expect(screen.queryByTestId('remote-window-minimap')).toBeNull();
    fireEvent.pointerUp(surface, { pointerId: 61, pointerType: 'touch', clientX: 70, clientY: 100, button: 0, buttons: 0 });
    fireEvent.pointerUp(surface, { pointerId: 62, pointerType: 'touch', clientX: 260, clientY: 100, button: 0, buttons: 0 });

    sendInput.mockClear();

    const topBeforeScroll = Number.parseFloat(content.style.top || '0');
    fireEvent.pointerDown(surface, { pointerId: 63, pointerType: 'touch', clientX: 110, clientY: 130, button: 0, buttons: 1 });
    fireEvent.pointerDown(surface, { pointerId: 64, pointerType: 'touch', clientX: 190, clientY: 130, button: 0, buttons: 1 });
    fireEvent.pointerMove(surface, { pointerId: 63, pointerType: 'touch', clientX: 110, clientY: 90, button: 0, buttons: 1 });
    expect(sendInput).not.toHaveBeenCalled();
    fireEvent.pointerMove(surface, { pointerId: 64, pointerType: 'touch', clientX: 190, clientY: 90, button: 0, buttons: 1 });
    await waitFor(() => {
      expect(actionRemoteInputPayloads(sendInput)).toHaveLength(1);
    });
    fireEvent.pointerMove(surface, { pointerId: 63, pointerType: 'touch', clientX: 110, clientY: 70, button: 0, buttons: 1 });
    fireEvent.pointerMove(surface, { pointerId: 64, pointerType: 'touch', clientX: 190, clientY: 70, button: 0, buttons: 1 });
    fireEvent.pointerMove(surface, { pointerId: 63, pointerType: 'touch', clientX: 110, clientY: 50, button: 0, buttons: 1 });
    fireEvent.pointerMove(surface, { pointerId: 64, pointerType: 'touch', clientX: 190, clientY: 50, button: 0, buttons: 1 });
    await waitFor(() => {
      expect(actionRemoteInputPayloads(sendInput).length).toBeGreaterThan(1);
    });
    expect(Number.parseFloat(content.style.top || '0')).toBe(topBeforeScroll);
    expectEveryRemoteInputIsActionOnly(sendInput);
    const scrollCountBeforeRelease = actionRemoteInputPayloads(sendInput).length;
    fireEvent.pointerUp(surface, { pointerId: 63, pointerType: 'touch', clientX: 110, clientY: 90, button: 0, buttons: 0 });
    fireEvent.pointerUp(surface, { pointerId: 64, pointerType: 'touch', clientX: 190, clientY: 90, button: 0, buttons: 0 });

    expect(actionRemoteInputPayloads(sendInput)).toHaveLength(scrollCountBeforeRelease);
    expect(actionRemoteInputPayloads(sendInput).every((payload) => payload.event.kind === 'scroll' && payload.event.deltaX === 0)).toBe(true);
  });

  it('lifts the fullscreen display container above IME without stealing unzoomed remote scroll control', async () => {
    const mediaStream = { id: 'media-stream-1' } as MediaStream;
    const sendInput = vi.fn();
    const requestTargets = vi.fn(async () => ({
      requestId: 'rw-1',
      targets: [makeTarget('app-1', 'TextEdit', 'app-window')],
    }));
    const startStream = vi.fn(async (_sessionId: string, _target: RemoteWindowStreamTargetManifest, streamId: string) => ({
      streamId,
      mediaStream,
    }));

    render(
      <RemoteWindowOverlay
        activeSessionId="session-1"
        requestTargets={requestTargets}
        startStream={startStream}
        sendInput={sendInput}
        bottomInsetPx={280}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: '打开远程窗口' }));
    await screen.findByTestId('remote-window-target-app-1');
    fireEvent.click(screen.getByTestId('remote-window-target-app-1'));
    await screen.findByTestId('remote-window-video');

    const overlay = screen.getByTestId('remote-window-locked-overlay');
    expect(overlay.style.paddingBottom).toBe('0px');

    const surface = screen.getByTestId('remote-window-video-surface');
    Object.defineProperty(surface, 'getBoundingClientRect', {
      configurable: true,
      value: () => ({
        x: 0,
        y: 0,
        left: 0,
        top: 0,
        right: 300,
        bottom: 500,
        width: 300,
        height: 500,
        toJSON: () => ({}),
      }),
    });
    act(() => {
      window.dispatchEvent(new Event('resize'));
    });
    await flushRemoteWindowSurfaceLayout();
    const content = screen.getByTestId('remote-window-video-content');
    const topBeforePan = Number.parseFloat(content.style.top || '0');

    fireEvent.pointerDown(surface, { pointerId: 41, pointerType: 'touch', clientX: 120, clientY: 300, button: 0, buttons: 1 });
    fireEvent.pointerMove(surface, { pointerId: 41, pointerType: 'touch', clientX: 120, clientY: 250, button: 0, buttons: 1 });
    fireEvent.pointerUp(surface, { pointerId: 41, pointerType: 'touch', clientX: 120, clientY: 250, button: 0, buttons: 0 });

    await waitForActionRemoteInputCount(sendInput, 1);
    expectNoRemoteInputFocus(sendInput);
    expect(actionRemoteInputPayloads(sendInput).map((payload) => payload.event)).toEqual([
      expect.objectContaining({
        kind: 'scroll',
      }),
    ]);
    expect(topBeforePan).toEqual(expect.any(Number));
  });

  it('automatically lifts fullscreen content by the quickbar chrome when the IME opens', async () => {
    const target = makeTarget('app-1', 'TextEdit', 'app-window');
    target.videoTarget.cropRectTopLeftPx = { x: 10, y: 40, width: 300, height: 500 };
    const mediaStream = { id: 'media-stream-1' } as MediaStream;
    const sendInput = vi.fn();
    const requestTargets = vi.fn(async () => ({
      requestId: 'rw-1',
      targets: [target],
    }));
    const startStream = vi.fn(async (_sessionId: string, _target: RemoteWindowStreamTargetManifest, streamId: string) => ({
      streamId,
      mediaStream,
    }));

    render(
      <RemoteWindowOverlay
        activeSessionId="session-1"
        requestTargets={requestTargets}
        startStream={startStream}
        sendInput={sendInput}
        bottomInsetPx={280}
        bottomChromeInsetPx={80}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: '打开远程窗口' }));
    await screen.findByTestId('remote-window-target-app-1');
    fireEvent.click(screen.getByTestId('remote-window-target-app-1'));
    await screen.findByTestId('remote-window-video');
    expect(sendInput).not.toHaveBeenCalled();

    const overlay = screen.getByTestId('remote-window-locked-overlay');
    const surface = screen.getByTestId('remote-window-video-surface');
    Object.defineProperty(surface, 'getBoundingClientRect', {
      configurable: true,
      value: () => ({
        x: 0,
        y: 0,
        left: 0,
        top: 0,
        right: 300,
        bottom: 500,
        width: 300,
        height: 500,
        toJSON: () => ({}),
      }),
    });
    act(() => {
      window.dispatchEvent(new Event('resize'));
    });

    const panLayer = screen.getByTestId('remote-window-pan-layer');
    await waitFor(() => {
      const m = /translate3d\([^,]+,\s*([^,]+),/.exec(panLayer.style.transform || '');
      const panY = m ? Number.parseFloat(m[1]!) : 0;
      expect(panY).toBeLessThan(0);
      expect(overlay.style.paddingBottom).toBe('0px');
    });
    expect(sendInput).not.toHaveBeenCalled();
  });

  it('keeps exact-fit fullscreen IME projection stable while unzoomed drag sends remote scroll', async () => {
    const target = makeTarget('app-1', 'TextEdit', 'app-window');
    target.videoTarget.cropRectTopLeftPx = { x: 10, y: 40, width: 300, height: 500 };
    const mediaStream = { id: 'media-stream-1' } as MediaStream;
    const sendInput = vi.fn();
    const requestTargets = vi.fn(async () => ({
      requestId: 'rw-1',
      targets: [target],
    }));
    const startStream = vi.fn(async (_sessionId: string, _target: RemoteWindowStreamTargetManifest, streamId: string) => ({
      streamId,
      mediaStream,
    }));

    render(
      <RemoteWindowOverlay
        activeSessionId="session-1"
        requestTargets={requestTargets}
        startStream={startStream}
        sendInput={sendInput}
        bottomInsetPx={280}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: '打开远程窗口' }));
    await screen.findByTestId('remote-window-target-app-1');
    fireEvent.click(screen.getByTestId('remote-window-target-app-1'));
    await screen.findByTestId('remote-window-video');

    const overlay = screen.getByTestId('remote-window-locked-overlay');
    const surface = screen.getByTestId('remote-window-video-surface');
    Object.defineProperty(surface, 'getBoundingClientRect', {
      configurable: true,
      value: () => ({
        x: 0,
        y: 0,
        left: 0,
        top: 0,
        right: 300,
        bottom: 500,
        width: 300,
        height: 500,
        toJSON: () => ({}),
      }),
    });
    act(() => {
      window.dispatchEvent(new Event('resize'));
    });

    const content = screen.getByTestId('remote-window-video-content');
    await waitFor(() => {
      expect(Number.parseFloat(content.style.top || '0')).toBeCloseTo(0, 1);
      expect(overlay.style.paddingBottom).toBe('0px');
    });

    fireEvent.pointerDown(surface, { pointerId: 51, pointerType: 'touch', clientX: 120, clientY: 300, button: 0, buttons: 1 });
    fireEvent.pointerMove(surface, { pointerId: 51, pointerType: 'touch', clientX: 120, clientY: 220, button: 0, buttons: 1 });
    fireEvent.pointerUp(surface, { pointerId: 51, pointerType: 'touch', clientX: 120, clientY: 220, button: 0, buttons: 0 });

    await waitForActionRemoteInputCount(sendInput, 1);
    expectNoRemoteInputFocus(sendInput);
    expect(actionRemoteInputPayloads(sendInput).map((payload) => payload.event)).toEqual([
      expect.objectContaining({
        kind: 'scroll',
      }),
    ]);
    expect(Number.parseFloat(content.style.top || '0')).toBeCloseTo(0, 1);
    expect(overlay.style.paddingBottom).toBe('0px');
  });

  it('keeps the decode video hidden while the overview crop canvas remains the visible projection', async () => {
    const mediaStream = { id: 'media-stream-1' } as MediaStream;
    const mainWindow = makeTarget('app-main', 'WeChat', 'app-window');
    const childWindow = {
      ...makeTarget('app-child', 'WeChat Image', 'app-window'),
      videoTarget: { ...mainWindow.videoTarget, windowId: 'window-2', title: 'WeChat Image' },
    };
    const requestTargets = vi.fn(async () => ({ requestId: 'rw-1', targets: [mainWindow, childWindow] }));
    const startStream = vi.fn(async (_sessionId: string, _target: RemoteWindowStreamTargetManifest, streamId: string) => ({ streamId, mediaStream }));
    const updateFocus = vi.fn();

    render(
      <RemoteWindowOverlay
        activeSessionId="session-1"
        requestTargets={requestTargets}
        startStream={startStream}
        updateFocus={updateFocus}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: '打开远程窗口' }));
    fireEvent.click(await screen.findByTestId('remote-window-app-group-com-apple-TextEdit-123'));
    const video = await screen.findByTestId('remote-window-video');
    fireEvent.click(screen.getByTestId('remote-window-active-app-switch-button'));
    fireEvent.click(screen.getByTestId('remote-window-active-app-switch-target-app-child'));

    await waitFor(() => expect(screen.getByTestId('remote-window-locked-overlay').getAttribute('data-dual-stream-phase')).toBe('overview-crop-visible'));

    // 让 video 进入已播放状态(首帧后 videoHasPlayed=true)
    fireEvent.playing(video);

    // Android WebView 以 canvas 为唯一可见投影，video 只做解码面。
    expect((video as HTMLVideoElement).style.opacity).toBe('0');
    expect((video as HTMLVideoElement).style.visibility).toBe('visible');
  });

  it('times out a stuck overview crop switch and falls back to focus-committed', async () => {
    vi.useFakeTimers();
    const mediaStream = { id: 'media-stream-1' } as MediaStream;
    const mainWindow = makeTarget('app-main', 'WeChat', 'app-window');
    const childWindow = {
      ...makeTarget('app-child', 'WeChat Image', 'app-window'),
      videoTarget: { ...mainWindow.videoTarget, windowId: 'window-2', title: 'WeChat Image' },
    };
    const requestTargets = vi.fn(async () => ({ requestId: 'rw-1', targets: [mainWindow, childWindow] }));
    const startStream = vi.fn(async (_sessionId: string, _target: RemoteWindowStreamTargetManifest, streamId: string) => ({ streamId, mediaStream }));
    const updateFocus = vi.fn();

    render(
      <RemoteWindowOverlay
        activeSessionId="session-1"
        requestTargets={requestTargets}
        startStream={startStream}
        updateFocus={updateFocus}
      />,
    );

    const flush = () => act(async () => {
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    fireEvent.click(screen.getByRole('button', { name: '打开远程窗口' }));
    await flush();
    fireEvent.click(screen.getByTestId('remote-window-app-group-com-apple-TextEdit-123'));
    await flush();
    fireEvent.click(screen.getByTestId('remote-window-active-app-switch-button'));
    fireEvent.click(screen.getByTestId('remote-window-active-app-switch-target-app-child'));
    await flush();

    expect(screen.getByTestId('remote-window-locked-overlay').getAttribute('data-dual-stream-phase')).toBe('overview-crop-visible');

    // 消息一直不回来(focus-result 被吞):3s 后必须自动回退,不能永久黑屏
    await act(async () => {
      vi.advanceTimersByTime(3_000);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(screen.getByTestId('remote-window-locked-overlay').getAttribute('data-dual-stream-phase')).toBe('focus-committed');
    vi.useRealTimers();
  });

  it('resets an in-flight dual-stream switch when shrinking back to floating', async () => {
    const mediaStream = { id: 'media-stream-1' } as MediaStream;
    const mainWindow = makeTarget('app-main', 'WeChat', 'app-window');
    const childWindow = {
      ...makeTarget('app-child', 'WeChat Image', 'app-window'),
      videoTarget: { ...mainWindow.videoTarget, windowId: 'window-2', title: 'WeChat Image' },
    };
    const requestTargets = vi.fn(async () => ({ requestId: 'rw-1', targets: [mainWindow, childWindow] }));
    const startStream = vi.fn(async (_sessionId: string, _target: RemoteWindowStreamTargetManifest, streamId: string) => ({ streamId, mediaStream }));
    const updateFocus = vi.fn();

    render(
      <RemoteWindowOverlay
        activeSessionId="session-1"
        requestTargets={requestTargets}
        startStream={startStream}
        updateFocus={updateFocus}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: '打开远程窗口' }));
    fireEvent.click(await screen.findByTestId('remote-window-app-group-com-apple-TextEdit-123'));
    await screen.findByTestId('remote-window-video');
    fireEvent.click(screen.getByTestId('remote-window-active-app-switch-button'));
    fireEvent.click(screen.getByTestId('remote-window-active-app-switch-target-app-child'));

    await waitFor(() => expect(screen.getByTestId('remote-window-locked-overlay').getAttribute('data-dual-stream-phase')).toBe('overview-crop-visible'));

    fireEvent.click(getLayoutActionByRole('打开浮窗'));

    expect(screen.getByTestId('remote-window-locked-overlay').getAttribute('data-dual-stream-phase')).toBe('focus-committed');
  });

  it('retains the same stream across long background and foreground without frames', async () => {
    const track = { readyState: 'live', kind: 'video' };
    const mediaStream = { id: 'retained', getVideoTracks: () => [track], getTracks: () => [track] } as unknown as MediaStream;
    const startStream = vi.fn(async () => ({ streamId: 'stream-1', mediaStream }));
    const stopStream = vi.fn();
    let frameCallback: VideoFrameRequestCallback | undefined;
    vi.mocked(HTMLVideoElement.prototype.requestVideoFrameCallback).mockImplementation((callback) => {
      frameCallback = callback;
      return 1;
    });
    const requestTargets = vi.fn(async () => ({
      requestId: 'retain', targets: [makeTarget('app-1', 'TextEdit', 'app-window')],
    }));
    const view = (active: boolean) => <RemoteWindowOverlay activeSessionId="session-1"
      appForegroundActive={active} {...{ requestTargets, startStream, stopStream }} />;
    const { rerender } = render(view(true));
    fireEvent.click(screen.getByRole('button', { name: '打开远程窗口' }));
    fireEvent.click(await screen.findByTestId('remote-window-target-app-1'));
    const video = await screen.findByTestId('remote-window-video') as HTMLVideoElement;
    await waitFor(() => expect(video.srcObject).toBe(mediaStream));
    Object.defineProperties(video, { readyState: { value: 4 }, videoWidth: { value: 800 }, videoHeight: { value: 600 } });
    await waitFor(() => expect(frameCallback).toBeDefined());
    await act(async () => { frameCallback?.(0, { presentedFrames: 1 } as VideoFrameCallbackMetadata); });
    vi.useFakeTimers();
    try {
      rerender(view(false));
      act(() => vi.advanceTimersByTime(301_000));
      expect(stopStream).not.toHaveBeenCalled();
      rerender(view(true));
      act(() => vi.advanceTimersByTime(20_000));
      expect(startStream).toHaveBeenCalledTimes(1);
      expect(stopStream).not.toHaveBeenCalled();
    } finally { vi.useRealTimers(); }
  });

  it('rejects a home launch during pending stop and allows a new explicit launch after settlement', async () => {
    const target = makeTarget('home-stop-pending', 'TextEdit', 'app-window');
    const stopped = createDeferred<{ localStopped: boolean; cleanup: { status: 'released'; remainingResources: string[]; errors: [] } }>();
    const catalog = createDeferred<RemoteWindowStreamTargetsResponsePayload>();
    let delayCatalog = false;
    const requestTargets = vi.fn(() => delayCatalog ? catalog.promise : Promise.resolve({ requestId: 'initial', targets: [target] }));
    const startStream = vi.fn(async (_s: string, _t: RemoteWindowStreamTargetManifest, streamId: string) => ({ streamId }));
    const stopStream = vi.fn(() => stopped.promise);
    const consumed = vi.fn();
    let launch!: (nonce: number) => void;
    function Home() {
      const [intent, setIntent] = useState<{ nonce: number; sessionId: string; target: RemoteWindowStreamTargetManifest } | null>(null);
      launch = (nonce) => setIntent({ nonce, sessionId: 'session-1', target });
      return <RemoteWindowOverlay activeSessionId="session-1" requestTargets={requestTargets} startStream={startStream} stopStream={stopStream} pendingStreamLaunchIntent={intent} onStreamLaunchIntentConsumed={(nonce) => { consumed(nonce); setIntent(null); }} />;
    }
    render(<Home />);
    fireEvent.click(screen.getByRole('button', { name: '打开远程窗口' }));
    fireEvent.click(await screen.findByTestId('remote-window-target-home-stop-pending'));
    await waitFor(() => expect(startStream).toHaveBeenCalledTimes(1));
    fireEvent.click(getLayoutActionByRole('退出串流'));
    await waitFor(() => expect(stopStream).toHaveBeenCalledTimes(1));
    delayCatalog = true;
    act(() => launch(1));
    await waitFor(() => expect(consumed).toHaveBeenCalledWith(1));
    await act(async () => { catalog.resolve({ requestId: 'home', targets: [target] }); });
    expect(await screen.findByTestId('remote-window-start-refused')).toBeTruthy();
    expect(startStream).toHaveBeenCalledTimes(1);
    expect(stopStream).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('button', { name: '接管一次' })).toBeNull();
    await act(async () => { stopped.resolve({ localStopped: true, cleanup: { status: 'released', remainingResources: [], errors: [] } }); });
    expect(startStream).toHaveBeenCalledTimes(1);
    act(() => launch(2));
    await waitFor(() => expect(startStream).toHaveBeenCalledTimes(2));
    expect(stopStream).toHaveBeenCalledTimes(1);
  });

  it.each(['confirmed', 'failed'] as const)('blocks reopening during normal close cleanup until stop is %s', async (outcome) => {
    const target = makeTarget('app-stop-pending', 'TextEdit', 'app-window');
    const stopped = createDeferred<void>();
    const startStream = vi.fn(async (_s: string, _t: RemoteWindowStreamTargetManifest, streamId: string, _options: { takeover?: boolean }) => ({ streamId }));
    const stopStream = vi.fn(() => stopped.promise);
    render(<RemoteWindowOverlay activeSessionId="session-1" requestTargets={vi.fn(async () => ({ requestId: 'stop-pending', targets: [target] }))} startStream={startStream} stopStream={stopStream} />);
    fireEvent.click(screen.getByRole('button', { name: '打开远程窗口' }));
    fireEvent.click(await screen.findByTestId('remote-window-target-app-stop-pending'));
    await waitFor(() => expect(startStream).toHaveBeenCalledTimes(1));
    fireEvent.click(getLayoutActionByRole('退出串流'));
    await waitFor(() => expect(stopStream).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole('button', { name: '打开远程窗口' }));
    fireEvent.click(await screen.findByTestId('remote-window-target-app-stop-pending'));
    expect(await screen.findByTestId('remote-window-start-refused')).toBeTruthy();
    expect(startStream).toHaveBeenCalledTimes(1);
    expect(stopStream).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('button', { name: '接管一次' })).toBeNull();
    await act(async () => {
      if (outcome === 'confirmed') stopped.resolve();
      else stopped.reject(new Error('stop confirmation timed out'));
    });
    expect(startStream).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByTestId('remote-window-target-app-stop-pending'));
    await waitFor(() => expect(startStream).toHaveBeenCalledTimes(2));
    expect(startStream.mock.calls[1][3]?.takeover).not.toBe(true);
    expect(stopStream).toHaveBeenCalledTimes(1);
  });

  it('requires an explicit takeover click after occupied refusal and keeps ordinary retry harmless', async () => {
    const target = makeTarget('app-1', 'TextEdit', 'app-window');
    const startStream = vi.fn()
      .mockRejectedValueOnce(Object.assign(new Error('已被其他设备占用'), { name: 'remote_window_stream_occupied' }))
      .mockImplementation(async (_s, _t, streamId) => ({ streamId }));
    const stopStream = vi.fn();
    render(<RemoteWindowOverlay activeSessionId="session-1" requestTargets={vi.fn(async () => ({ requestId: 'occupied', targets: [target] }))} startStream={startStream} stopStream={stopStream} />);
    fireEvent.click(screen.getByRole('button', { name: '打开远程窗口' }));
    fireEvent.click(await screen.findByTestId('remote-window-target-app-1'));
    const takeover = await screen.findByRole('button', { name: '接管一次' });
    fireEvent.click(screen.getByTestId('remote-window-retry-stream'));
    expect(await screen.findByTestId('remote-window-start-refused')).toBeTruthy();
    expect(startStream).toHaveBeenCalledTimes(1);
    expect(stopStream).not.toHaveBeenCalled();
    fireEvent.click(takeover);
    await waitFor(() => expect(startStream).toHaveBeenCalledTimes(2));
    expect(startStream.mock.calls[1][3]).toMatchObject({ takeover: true });
    expect(screen.queryByRole('button', { name: '接管一次' })).toBeNull();
  });

  it('auto-reconnects with fallback and recovers on online event when stream fails', async () => {
    const mediaStream1 = { id: 'media-stream-1' } as MediaStream;
    const mediaStream2 = { id: 'media-stream-2' } as MediaStream;
    const startStream = vi.fn()
      .mockResolvedValueOnce({ streamId: 'stream-1', mediaStream: mediaStream1 })
      .mockResolvedValueOnce({ streamId: 'stream-2', mediaStream: mediaStream2 });
    const requestTargets = vi.fn(async () => ({
      requestId: 'rw-reconnect',
      targets: [makeTarget('app-1', 'TextEdit', 'app-window')],
    }));

    const { rerender } = render(
      <RemoteWindowOverlay
        activeSessionId="session-1"
        streamInvalidation={null}
        requestTargets={requestTargets}
        startStream={startStream}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: '打开远程窗口' }));
    fireEvent.click(await screen.findByTestId('remote-window-target-app-1'));
    await screen.findByTestId('remote-window-video');

    rerender(
      <RemoteWindowOverlay
        activeSessionId="session-1"
        streamInvalidation={{ streamId: 'stream-1', message: 'WebRTC disconnected', nonce: 1 }}
        requestTargets={requestTargets}
        startStream={startStream}
      />,
    );

    expect(screen.queryByTestId('remote-window-retry-stream')).toBeNull();

    await waitFor(() => {
      expect(startStream).toHaveBeenCalledTimes(2);
    }, { timeout: 3000 });
  });

  it('switches between fit and fill display modes while keeping base container size decoupled from pan and IME lift', async () => {
    const target = makeTarget('app-1', 'TextEdit', 'app-window');
    target.geometryPolicy = 'adapt';
    const resizeTargetWindow = vi.fn((_sessionId: string, _payload: Omit<RemoteWindowInputEventPayload, 'requestId'>) => 'aspect-request');
    let remoteMessage: ((message: any) => void) | null = null;
    const onRemoteWindowMessage = (handler: (message: any) => void) => {
      remoteMessage = handler;
      return () => { remoteMessage = null; };
    };
    const mediaStream = { id: 'media-stream-1' } as MediaStream;
    const startStream = vi.fn(async (_s: string, _t: RemoteWindowStreamTargetManifest, streamId: string) => ({
      streamId,
      mediaStream,
    }));
    const requestTargets = vi.fn(async () => ({
      requestId: 'rw-display',
      targets: [target],
    }));

    const { rerender } = render(
      <RemoteWindowOverlay
        activeSessionId="session-1"
        bottomInsetPx={0}
        bottomChromeInsetPx={40}
        resizeTargetWindow={resizeTargetWindow}
        onRemoteWindowMessage={onRemoteWindowMessage}
        requestTargets={requestTargets}
        startStream={startStream}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: '打开远程窗口' }));
    fireEvent.click(await screen.findByTestId('remote-window-target-app-1'));
    await screen.findByTestId('remote-window-video');

    const surface = screen.getByTestId('remote-window-video-surface');
    Object.defineProperty(surface, 'getBoundingClientRect', {
      configurable: true,
      value: () => ({ x: 0, y: 0, left: 0, top: 0, right: 300, bottom: 500, width: 300, height: 500, toJSON: () => ({}) }),
    });
    await flushRemoteWindowSurfaceLayout();

    const content = screen.getByTestId('remote-window-video-content');
    await waitFor(() => {
      expect(Number.parseFloat(content.style.width || '0')).toBeCloseTo(300, 1);
    });
    const fitWidth = Number.parseFloat(content.style.width || '0');

    // Switch to fill ("充满") via More panel select
    fireEvent.click(getToolsActionByTestId('remote-window-more-toggle'));
    const select = screen.getByTestId('remote-window-display-mode-select') as HTMLSelectElement;
    fireEvent.change(select, { target: { value: 'fill' } });

    await waitFor(() => {
      expect(screen.getByTestId('remote-window-locked-overlay').getAttribute('data-display-mode')).toBe('fill');
      expect(Number.parseFloat(content.style.height || '0')).toBeCloseTo(210, 1);
      expect(Number.parseFloat(content.style.width || '0')).toBeCloseTo(fitWidth);
      expect(Number.parseFloat(content.style.left)).toBeGreaterThanOrEqual(0);
      expect(Number.parseFloat(content.style.top)).toBeGreaterThanOrEqual(0);
    });
    await waitFor(() => expect(resizeTargetWindow).toHaveBeenCalledTimes(1));
    const requested = resizeTargetWindow.mock.calls[0][1].event;
    if (requested.kind !== 'window-resize') throw new Error('expected source resize request');
    expect(requested.width / requested.height).toBeCloseTo(300 / 500, 2);
    fireEvent.change(select, { target: { value: 'fill' } });
    expect(resizeTargetWindow).toHaveBeenCalledTimes(1);
    const fillWidth = Number.parseFloat(content.style.width || '0');
    const fillHeight = Number.parseFloat(content.style.height || '0');

    // Simulate IME popup ("上抬"): pan-layer moves up, base container size MUST NOT shrink
    rerender(
      <RemoteWindowOverlay
        activeSessionId="session-1"
        bottomInsetPx={260}
        bottomChromeInsetPx={40}
        resizeTargetWindow={resizeTargetWindow}
        onRemoteWindowMessage={onRemoteWindowMessage}
        requestTargets={requestTargets}
        startStream={startStream}
      />,
    );
    await waitFor(() => {
      const panTransform = screen.getByTestId('remote-window-pan-layer').style.transform;
      expect(panTransform).toContain('translate3d');
      expect(Number.parseFloat(content.style.width || '0')).toBeCloseTo(fillWidth, 1);
      expect(Number.parseFloat(content.style.height || '0')).toBeCloseTo(fillHeight, 1);
    });
    const streamId = startStream.mock.calls[0][2];
    act(() => remoteMessage?.({
      type: 'remote-window-input-ack',
      control: { version: 1, sequence: 'aspect-request', accepted: false, retryable: false, duplicate: false, receivedAtMs: 1 },
      payload: { streamId, targetId: target.streamTargetId },
    }));
    expect(Number.parseFloat(content.style.height)).toBeCloseTo(fillHeight);
    // Close IME. A constrained ACK changes actual geometry, never the desired
    // target; then a matching frame may finally occupy the whole surface.
    rerender(<RemoteWindowOverlay activeSessionId="session-1" bottomInsetPx={0} bottomChromeInsetPx={40}
      requestTargets={requestTargets} startStream={startStream} resizeTargetWindow={resizeTargetWindow}
      onRemoteWindowMessage={onRemoteWindowMessage} />);
    for (const [width, height] of [[640, 400], [300, 500]]) {
      act(() => remoteMessage?.({
        type: 'remote-window-input-ack',
        control: { version: 1, sequence: 'aspect-request', accepted: true, retryable: false, duplicate: false, receivedAtMs: 2 },
        payload: {
          streamId, targetId: target.streamTargetId,
          target: { ...target, videoTarget: { ...target.videoTarget,
            windowBoundsTopLeftPx: { x: 0, y: 0, width, height }, cropRectTopLeftPx: { x: 0, y: 0, width, height } } },
          capture: { source: 'ScreenCaptureKit', frameWidth: width, frameHeight: height, frameRate: 30, targetKind: 'app-window' },
        },
      }));
      await waitFor(() => {
        const scale = Math.min(300 / width, 500 / height);
        expect(Number.parseFloat(content.style.width)).toBeCloseTo(width * scale);
        expect(Number.parseFloat(content.style.height)).toBeCloseTo(height * scale);
      });
    }
    expect(resizeTargetWindow).toHaveBeenCalledTimes(1);
  });

  it('defaults to desktop stream when no last window is remembered and supports blue-box preview and switching back to desktop', async () => {
    window.localStorage.removeItem('zterm:remote-window-last-target:v1');
    const desktopTarget = makeTarget('display-main', '全屏桌面 (1920×1080)', 'app-window');
    desktopTarget.videoTarget.windowId = 'display:1';
    desktopTarget.videoTarget.appBundleId = 'com.zterm.desktop';
    desktopTarget.videoTarget.windowBoundsTopLeftPx = { x: 0, y: 0, width: 1920, height: 1080 };
    const appTarget = makeTarget('app-1', 'Safari', 'app-window');
    appTarget.videoTarget.windowBoundsTopLeftPx = { x: 100, y: 80, width: 1200, height: 800 };

    const startStream = vi.fn(async (_s: string, target: RemoteWindowStreamTargetManifest, streamId: string) => ({
      streamId,
      mediaStream: { id: `ms-${target.streamTargetId}` } as MediaStream,
    }));

    render(
      <RemoteWindowOverlay
        activeSessionId="session-1"
        requestTargets={async () => ({ requestId: 'rw-desk', targets: [desktopTarget, appTarget] })}
        startStream={startStream}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: '打开远程窗口' }));
    await waitFor(() => {
      expect(startStream).toHaveBeenCalledWith('session-1', desktopTarget, expect.any(String), expect.anything());
    });

    // Toggle blue-box window preview and switch to Safari
    fireEvent.click(getLayoutActionByRole('窗口框选预览'));
    expect(await screen.findByTestId('remote-window-candidate-box')).toBeTruthy();
    fireEvent.click(await screen.findByTestId('remote-window-candidate-switch'));
    await waitFor(() => {
      expect(startStream).toHaveBeenCalledWith('session-1', appTarget, expect.any(String), expect.anything());
    });
    expect(screen.queryByTestId('remote-window-switch-desktop-button')).toBeNull();
  });

  it('lifts remote-window-own-quickbar-dock above the IME when bottomInsetPx exceeds bottomChromeInsetPx', async () => {
    const startStream = vi.fn(async (_s: string, _t: RemoteWindowStreamTargetManifest, streamId: string) => ({
      streamId,
      mediaStream: { id: 'ms-ime-dock' } as MediaStream,
    }));
    const requestTargets = vi.fn(async () => ({
      requestId: 'rw-ime-dock',
      targets: [makeTarget('app-1', 'TextEdit', 'app-window')],
    }));
    const renderQuickBar = (props: { keyboardVisible: boolean; keyboardInsetPx: number }) => (
      <div data-testid="mock-stream-quickbar" data-kb={String(props.keyboardVisible)} data-inset={String(props.keyboardInsetPx)} />
    );

    const { rerender } = render(
      <RemoteWindowOverlay
        activeSessionId="session-1"
        bottomInsetPx={40}
        bottomChromeInsetPx={40}
        requestTargets={requestTargets}
        startStream={startStream}
        renderStreamQuickBar={renderQuickBar}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: '打开远程窗口' }));
    fireEvent.click(await screen.findByTestId('remote-window-target-app-1'));
    await screen.findByTestId('remote-window-video');

    openCornerForTest('工具');
    const dock = screen.getByTestId('remote-window-own-quickbar-dock');
    expect(dock.style.transform).toBe('');

    rerender(
      <RemoteWindowOverlay
        activeSessionId="session-1"
        bottomInsetPx={320}
        bottomChromeInsetPx={40}
        requestTargets={requestTargets}
        startStream={startStream}
        renderStreamQuickBar={renderQuickBar}
      />,
    );

    await waitFor(() => {
      expect(dock.style.transform).toBe('translate3d(0, -280px, 0)');
      expect(screen.getByTestId('mock-stream-quickbar').getAttribute('data-kb')).toBe('true');
      expect(screen.getByTestId('mock-stream-quickbar').getAttribute('data-inset')).toBe('280');
    });
  });

  it('suppresses quickbar/input and scales video proportionally in PiP, then restores cleanly on exit', async () => {
    const startStream = vi.fn(async (_s: string, _t: RemoteWindowStreamTargetManifest, streamId: string) => ({
      streamId,
      mediaStream: { id: 'ms-pip-test' } as MediaStream,
    }));
    const requestTargets = vi.fn(async () => ({
      requestId: 'req-pip-1',
      targets: [makeTarget('app-1', 'TextEdit', 'app-window')],
    }));
    const onOpenStateChange = vi.fn();
    const renderQuickBar = () => <div data-testid="mock-pip-quickbar" />;
    render(
      <RemoteWindowOverlay
        activeSessionId="session-1"
        requestTargets={requestTargets}
        startStream={startStream}
        onOpenStateChange={onOpenStateChange}
        renderStreamQuickBar={renderQuickBar}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: '打开远程窗口' }));
    fireEvent.click(await screen.findByTestId('remote-window-target-app-1'));
    await screen.findByTestId('remote-window-video');

    // Enter PiP
    act(() => {
      dispatchAndroidPipState(true);
    });

    await waitFor(() => {
      // QuickBar MUST remain suppressed (true) in PiP
      expect(onOpenStateChange).toHaveBeenLastCalledWith(true);
      expect(screen.queryByTestId('mock-pip-quickbar')).toBeNull();
      const overlay = screen.getByTestId('remote-window-locked-overlay');
      expect(overlay.style.width).toBe('100vw');
      expect(overlay.style.height).toBe('100vh');
      expect(overlay.style.transform).toBe('none');
      const surface = screen.getByTestId('remote-window-video-surface');
      expect(surface.style.width).toBe('100%');
      expect(surface.style.height).toBe('100%');
    });

    // Exit PiP
    act(() => {
      dispatchAndroidPipState(false);
    });

    await waitFor(() => {
      openCornerForTest('工具');
      expect(screen.getByTestId('mock-pip-quickbar')).toBeTruthy();
    });
  });

  it('keeps stream status and error metadata above the opaque wallpaper', () => {
    expect(Number(styles.videoStatus.zIndex)).toBeGreaterThan(Number(styles.videoWallpaper.zIndex));
    expect(Number(styles.videoMeta.zIndex)).toBeGreaterThan(Number(styles.videoWallpaper.zIndex));
  });

  it('shows Windows remote unlock prompt when locked and reloads targets after unlock', async () => {
    const unlockedTarget = makeTarget('display:1', 'Windows 桌面', 'app-window');
    unlockedTarget.videoTarget.pid = 0;
    unlockedTarget.videoTarget.windowId = 'display:1';
    unlockedTarget.videoTarget.appBundleId = 'com.zterm.desktop';
    const requestTargets = vi.fn()
      .mockRejectedValueOnce(Object.assign(new Error('Windows 当前已锁屏或未登录交互桌面'), {
        name: 'WINDOWS_INTERACTIVE_DISPLAY_UNAVAILABLE',
        unlockSupported: true,
        hasSavedCredential: false,
        autoUnlockEnabled: false,
        username: 'huawei',
      }))
      .mockResolvedValue({ requestId: 'rw-unlocked', targets: [unlockedTarget] });
    const unlockRemoteHost = vi.fn(async () => ({
      requestId: 'rw-unlock-1',
      ok: true,
      unlocked: true,
      hasSavedCredential: true,
      autoUnlockEnabled: true,
      username: 'huawei',
      message: 'Windows 已解锁并已启用自动解锁',
    }));
    const startStream = vi.fn(async (_session: string, _target: unknown, streamId: string) => ({
      streamId,
      mediaStream: { id: 'synthetic-unlocked' } as MediaStream,
    }));

    render(
      <RemoteWindowOverlay
        activeSessionId="win-session-1"
        requestTargets={requestTargets}
        unlockRemoteHost={unlockRemoteHost}
        startStream={startStream}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: '打开远程窗口' }));
    const passwordInput = await screen.findByTestId('remote-window-unlock-password');
    fireEvent.change(passwordInput, { target: { value: 'secret-pw' } });
    fireEvent.click(screen.getByTestId('remote-window-unlock-submit'));

    await waitFor(() => {
      expect(unlockRemoteHost).toHaveBeenCalledWith('win-session-1', {
        password: 'secret-pw',
        remember: true,
        autoUnlock: true,
      });
    });
    await screen.findByTestId('remote-window-video');
    expect(startStream).toHaveBeenCalled();
  });

  it('toggles keyboard hardware pass-through mode in More panel and stamps hardwareKeycode on key input', async () => {
    const requestTargets = vi.fn(async () => ({
      requestId: 'rw-hw-mode-1',
      targets: [makeTarget('app-hw-mode', 'TerminalMac', 'app-window')],
    }));
    const startStream = vi.fn(async (_session: string, _target: unknown, streamId: string) => ({
      streamId,
      mediaStream: { id: 'synthetic-hw-mode' } as MediaStream,
    }));
    const sendInput = vi.fn(() => 'hw-mode-req-1');

    render(
      <RemoteWindowOverlay
        activeSessionId="session-hw-mode"
        requestTargets={requestTargets}
        startStream={startStream}
        sendInput={sendInput}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: '打开远程窗口' }));
    await waitFor(() => {
      expect(screen.getByTestId('remote-window-target-app-hw-mode')).toBeTruthy();
    });
    fireEvent.click(screen.getByTestId('remote-window-target-app-hw-mode'));
    const surface = await screen.findByTestId('remote-window-video-surface');

    fireEvent.click(getToolsActionByTestId('remote-window-more-toggle'));
    const toggle = screen.getByTestId('remote-window-keyboard-mode-toggle');
    expect(toggle.textContent).toContain('自动');
    fireEvent.click(toggle);
    expect(toggle.textContent).toContain('硬件直通');
    fireEvent.click(screen.getByTestId('remote-window-more-close'));

    fireEvent.keyDown(surface, { key: 'a', code: 'KeyA' });
    expect(sendInput).toHaveBeenCalledWith('session-hw-mode', expect.objectContaining({
      event: expect.objectContaining({
        kind: 'key',
        phase: 'down',
        key: 'a',
        code: 'KeyA',
        hardwareKeycode: true,
      }),
    }));
    localStorage.clear();
  });

  it('prefers focused displaySourceSize over full 2x2 atlas receiverFrameSize for pipAspectSize and portals workspacePane cleanly in PiP', async () => {
    const geometry = resolveRemoteWindowGeometrySnapshot({
      locked: true,
      mode: 'fullscreen',
      pipActive: true,
      embedded: false,
      receiverFrameSize: { width: 2560, height: 1440 },
      displaySourceSize: { width: 900, height: 1200 },
      baseRect: null,
      surfaceLayout: null,
      viewport: { scale: 2, panX: 40, panY: 20 },
      floatingVideoHeightPx: null,
      bottomInsetPx: 0,
      placeholderStyle: {},
      fallbackStyle: {},
      frameStyle: {},
    });
    expect(geometry.pipAspectSize).toEqual({ width: 900, height: 1200 });

    const requestTargets = vi.fn(async () => ({
      requestId: 'rw-pip-ws-1',
      targets: [makeTarget('app-pip-ws', 'AppPip', 'app-window')],
    }));
    const startStream = vi.fn(async (_session: string, _target: unknown, streamId: string) => ({
      streamId,
      mediaStream: { id: 'synthetic-pip-ws' } as MediaStream,
    }));

    const { container } = render(
      <WorkspaceControlsProvider onLayout={vi.fn()} blocked={false}>
        <RemoteWindowOverlay
          workspacePane
          workspaceFocused
          activeSessionId="session-pip-ws"
          requestTargets={requestTargets}
          startStream={startStream}
          pendingStreamLaunchIntent={{
            nonce: 901,
            sessionId: 'session-pip-ws',
            target: makeTarget('app-pip-ws', 'AppPip', 'app-window'),
          }}
        />
      </WorkspaceControlsProvider>,
    );

    const overlay = await screen.findByTestId('remote-window-locked-overlay');
    expect(overlay.parentElement).toBe(container);

    act(() => {
      dispatchAndroidPipState(true);
    });

    await waitFor(() => {
      const pipOverlay = screen.getByTestId('remote-window-locked-overlay');
      expect(pipOverlay.parentElement).toBe(document.body);
      expect(pipOverlay.getAttribute('data-surface-mode')).toBe('pip-pure-video');
      expect(pipOverlay.style.position).toBe('fixed');
      expect(pipOverlay.style.width).toBe('100vw');
      expect(pipOverlay.style.height).toBe('100vh');
      expect(screen.queryByTestId('remote-window-zoom-reset-pill')).toBeNull();
    });

    act(() => {
      dispatchAndroidPipState(false);
    });
    delete (window as { __ztermPipActive?: boolean }).__ztermPipActive;
    delete document.documentElement.dataset.ztermPip;
    localStorage.clear();
  });

  it('propagates PC keyboard occlusion into panY in quad (上多下大) workspace mode and preserves lift when switching from system IME', async () => {
    vi.stubGlobal('innerWidth', 412);
    vi.stubGlobal('innerHeight', 915);
    const rectSpy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.dataset?.testid === 'remote-window-video-surface') {
        return new DOMRect(0, 260, 412, 500);
      }
      if (this.dataset?.testid === 'remote-window-pc-keyboard-panel') {
        return new DOMRect(0, 565, 412, 340);
      }
      return new DOMRect(0, 0, 412, 40);
    });
    const startStream = vi.fn(async (_session: string, _target: unknown, streamId: string) => ({
      streamId,
      mediaStream: { id: 'synthetic-quad-pc-kb' } as MediaStream,
    }));
    const renderQuadOverlay = (bottomInsetPx: number) => (
      <WorkspaceControlsProvider onLayout={vi.fn()} blocked={false}>
        <RemoteWindowOverlay
          workspacePane
          workspaceSplit
          workspaceQuad
          workspaceFocused
          workspaceSlotId="book/quad-pc-kb"
          activeSessionId="host-quad-pc-kb"
          startStream={startStream}
          sendInput={vi.fn()}
          bottomInsetPx={bottomInsetPx}
          bottomChromeInsetPx={0}
          requestTargets={async () => ({ requestId: 'req-quad-pc-kb', targets: [makeTarget('app-quad-pc-kb', 'QuadApp', 'app-window')] })}
          pendingStreamLaunchIntent={{
            nonce: 1,
            sessionId: 'host-quad-pc-kb',
            target: makeTarget('app-quad-pc-kb', 'QuadApp', 'app-window'),
          }}
        />
        <WorkspaceControls />
      </WorkspaceControlsProvider>
    );
    try {
      const { rerender } = render(renderQuadOverlay(300));
      await screen.findByTestId('remote-window-video');
      const panLayer = screen.getByTestId('remote-window-pan-layer');

      // Open the input corner then switch to the built-in PC keyboard, then system IME drops to 0.
      const inputBtn = await screen.findByRole('button', { name: '输入' });
      fireEvent.click(inputBtn);
      const pcKbBtn = await screen.findByRole('button', { name: '电脑键盘' });
      fireEvent.click(pcKbBtn);
      await screen.findByTestId('remote-window-pc-keyboard-panel');

      rerender(renderQuadOverlay(0));
      await waitFor(() => {
        const match = /translate3d\([^,]+,\s*(-?\d+(?:\.\d+)?)px,/.exec(panLayer.style.transform);
        const panY = match ? Number(match[1]) : 0;
        expect(panY).toBeLessThan(-100);
      });
    } finally {
      writeRemoteWindowPinchToFullscreenMode(false);
      rectSpy.mockRestore();
      cleanup();
    }
  });

  it('keeps input composer, shortcuts, remote IME focus, and unkeyboarded height locked in immersive fullscreen', async () => {
    vi.stubGlobal('innerWidth', 412);
    vi.stubGlobal('innerHeight', 915);
    writeRemoteWindowPinchToFullscreenMode(true);
    const messageRuntime = createRemoteWindowMessageRuntime();
    const target = makeTarget('app-immersive-ime', 'ImmersiveApp', 'app-window');
    const startStream = vi.fn(async (_session: string, _target: unknown, streamId: string) => ({
      streamId,
      mediaStream: { id: 'synthetic-immersive-ime' } as MediaStream,
    }));
    const sendInput = vi.fn();
    const rectSpy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.dataset?.testid === 'remote-window-video-surface') {
        return new DOMRect(0, 0, 412, 915);
      }
      return new DOMRect(0, 0, 412, 48);
    });
    const renderImmersiveOverlay = (bottomInsetPx: number) => (
      <RemoteWindowOverlay
        activeSessionId="host-immersive-ime"
        startStream={startStream}
        sendInput={sendInput}
        bottomInsetPx={bottomInsetPx}
        bottomChromeInsetPx={0}
        onRemoteWindowMessage={messageRuntime.subscribe}
        requestTargets={async () => ({ requestId: 'req-immersive-ime', targets: [target] })}
        pendingStreamLaunchIntent={{
          nonce: 1,
          sessionId: 'host-immersive-ime',
          target,
        }}
      />
    );
    try {
      const { rerender } = render(renderImmersiveOverlay(0));
      const surface = await screen.findByTestId('remote-window-video-surface');
      const streamId = startStream.mock.calls[0]?.[2];
      expect(typeof streamId).toBe('string');

      // Enter fullscreen mode first, then pinch outward to enter immersive fullscreen.
      const fullscreenBtn = screen.queryByTestId('remote-window-fullscreen-btn');
      if (fullscreenBtn) {
        fireEvent.click(fullscreenBtn);
      }
      const pinch = pinchMove(surface, 'out');
      await releasePair(surface, pinch.firstPointerId, pinch.secondPointerId, pinch.firstEndX, pinch.secondEndX, pinch.y);

      const exitPill = await screen.findByTestId('remote-window-immersive-exit-pill');
      expect(exitPill).toBeTruthy();
      expect(screen.queryByTestId('remote-window-locked-toolbar')).toBeNull();

      // Input button, tools button, and bottom quick shortcuts stay mounted in immersive fullscreen.
      const inputBtn = await screen.findByTestId('remote-window-input-fav-toggle-pill');
      const toolsBtn = await screen.findByTestId('remote-window-quickbar-toggle-pill');
      expect(inputBtn).toBeTruthy();
      expect(toolsBtn).toBeTruthy();
      expect(screen.getByTestId('remote-window-bottom-quick-phrases')).toBeTruthy();

      // Tapping 输入 opens standalone input composer and PC keyboard toggle.
      fireEvent.click(inputBtn);
      expect(await screen.findByTestId('remote-window-standalone-input')).toBeTruthy();
      expect(await screen.findByTestId('remote-window-pc-keyboard-pill')).toBeTruthy();

      // Collapse input composer, then simulate remote text-input focus ACK.
      fireEvent.click(screen.getByTestId('remote-window-input-collapse-bar'));
      await waitFor(() => {
        expect(screen.queryByTestId('remote-window-standalone-input')).toBeNull();
      });
      act(() => {
        messageRuntime.dispatch({
          type: 'remote-window-input-ack',
          control: {
            version: 1,
            sequence: 'immersive-ime-focus-1',
            accepted: true,
            retryable: false,
            duplicate: false,
            receivedAtMs: 1,
          },
          payload: {
            streamId,
            targetId: target.streamTargetId,
            textInputFocused: true,
          },
        });
      });
      await screen.findByTestId('remote-window-standalone-input');

      // When system IME opens in immersive fullscreen, container height stays locked at unkeyboarded height (915px).
      rerender(renderImmersiveOverlay(300));
      const overlay = screen.getByTestId('remote-window-locked-overlay');
      expect(overlay.style.height).toBe('915px');
      expect(overlay.style.bottom).toBe('auto');

      // Opening Settings from Tools renders the anchored settings panel inside immersive fullscreen.
      fireEvent.click(toolsBtn);
      const moreBtn = await screen.findByTestId('remote-window-more-toggle');
      fireEvent.click(moreBtn);
      expect(await screen.findByTestId('remote-window-stream-status-panel')).toBeTruthy();
      expect(screen.getByTestId('remote-window-immersive-more-anchor')).toBeTruthy();
    } finally {
      writeRemoteWindowPinchToFullscreenMode(false);
      rectSpy.mockRestore();
      cleanup();
    }
  });

  it('reserves 56px below the video stage in portrait fullscreen, single-pane workspace, and quad main stage while keeping overlay paddingBottom at 0px', async () => {
    vi.stubGlobal('innerWidth', 412);
    vi.stubGlobal('innerHeight', 915);
    const target = makeTarget('app-reserve-main', 'ReserveApp', 'app-window');
    const startStream = vi.fn(async (_session: string, _target: unknown, streamId: string) => ({
      streamId,
      mediaStream: { id: 'synthetic-reserve' } as MediaStream,
    }));
    const rectSpy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.dataset?.testid === 'remote-window-video-surface') {
        return new DOMRect(0, 0, 412, 859);
      }
      return new DOMRect(0, 0, 412, 48);
    });
    try {
      // 1. Standalone portrait fullscreen reserves 56px and preserves paddingBottom: 0px across IME toggle.
      const standalone = render(
        <RemoteWindowOverlay
          activeSessionId="host-reserve-standalone"
          startStream={startStream}
          sendInput={vi.fn()}
          bottomInsetPx={0}
          bottomChromeInsetPx={0}
          requestTargets={async () => ({ requestId: 'req-reserve-1', targets: [target] })}
          pendingStreamLaunchIntent={{ nonce: 1, sessionId: 'host-reserve-standalone', target }}
        />,
      );
      await screen.findByTestId('remote-window-video');
      const fullscreenBtn = screen.queryByTestId('remote-window-fullscreen-btn');
      if (fullscreenBtn) fireEvent.click(fullscreenBtn);
      const standaloneReserve = await screen.findByTestId('remote-window-bottom-dock-reserve');
      expect(standaloneReserve.style.height).toBe('56px');
      expect(screen.getByTestId('remote-window-locked-overlay').style.paddingBottom).toBe('0px');

      standalone.rerender(
        <RemoteWindowOverlay
          activeSessionId="host-reserve-standalone"
          startStream={startStream}
          sendInput={vi.fn()}
          bottomInsetPx={300}
          bottomChromeInsetPx={0}
          requestTargets={async () => ({ requestId: 'req-reserve-1', targets: [target] })}
          pendingStreamLaunchIntent={{ nonce: 1, sessionId: 'host-reserve-standalone', target }}
        />,
      );
      expect(screen.getByTestId('remote-window-bottom-dock-reserve').style.height).toBe('56px');
      expect(screen.getByTestId('remote-window-locked-overlay').style.paddingBottom).toBe('0px');
      standalone.unmount();

      // 2. Single-pane workspace reserves 56px.
      const singlePane = render(
        <WorkspaceControlsProvider onLayout={vi.fn()} blocked={false}>
          <RemoteWindowOverlay
            workspacePane
            workspaceFocused
            workspaceSlotId="book/single-reserve"
            activeSessionId="host-reserve-single"
            startStream={startStream}
            sendInput={vi.fn()}
            requestTargets={async () => ({ requestId: 'req-reserve-2', targets: [target] })}
            pendingStreamLaunchIntent={{ nonce: 2, sessionId: 'host-reserve-single', target }}
          />
          <WorkspaceControls />
        </WorkspaceControlsProvider>,
      );
      await screen.findByTestId('remote-window-video');
      expect((await screen.findByTestId('remote-window-bottom-dock-reserve')).style.height).toBe('56px');
      singlePane.unmount();

      // 3. Quad (上多下大) main-stage pane reserves 56px.
      const quadMain = render(
        <WorkspaceControlsProvider onLayout={vi.fn()} blocked={false}>
          <RemoteWindowOverlay
            workspacePane
            workspaceSplit
            workspaceQuad
            workspaceFocused
            workspaceSlotId="book/quad-main-reserve"
            activeSessionId="host-reserve-quad-main"
            startStream={startStream}
            sendInput={vi.fn()}
            requestTargets={async () => ({ requestId: 'req-reserve-3', targets: [target] })}
            pendingStreamLaunchIntent={{ nonce: 3, sessionId: 'host-reserve-quad-main', target }}
          />
          <WorkspaceControls />
        </WorkspaceControlsProvider>,
      );
      await screen.findByTestId('remote-window-video');
      expect((await screen.findByTestId('remote-window-bottom-dock-reserve')).style.height).toBe('56px');
      quadMain.unmount();

      // 4. Quad preview tile and non-quad unzoomed split pane do NOT reserve 56px.
      const previewTile = render(
        <WorkspaceControlsProvider onLayout={vi.fn()} blocked={false}>
          <RemoteWindowOverlay
            workspacePane
            workspaceSplit
            workspaceQuad
            workspacePreviewTile
            workspaceFocused={false}
            workspaceSlotId="book/quad-preview-tile"
            activeSessionId="host-reserve-preview"
            startStream={startStream}
            sendInput={vi.fn()}
            requestTargets={async () => ({ requestId: 'req-reserve-4', targets: [target] })}
            pendingStreamLaunchIntent={{ nonce: 4, sessionId: 'host-reserve-preview', target }}
          />
          <WorkspaceControls />
        </WorkspaceControlsProvider>,
      );
      await screen.findByTestId('remote-window-video');
      expect(screen.queryByTestId('remote-window-bottom-dock-reserve')).toBeNull();
      previewTile.unmount();

      const nonQuadSplit = render(
        <WorkspaceControlsProvider onLayout={vi.fn()} blocked={false}>
          <RemoteWindowOverlay
            workspacePane
            workspaceSplit
            workspaceFocused
            workspaceSlotId="book/non-quad-split"
            activeSessionId="host-reserve-split"
            startStream={startStream}
            sendInput={vi.fn()}
            requestTargets={async () => ({ requestId: 'req-reserve-5', targets: [target] })}
            pendingStreamLaunchIntent={{ nonce: 5, sessionId: 'host-reserve-split', target }}
          />
          <WorkspaceControls />
        </WorkspaceControlsProvider>,
      );
      await screen.findByTestId('remote-window-video');
      expect(screen.queryByTestId('remote-window-bottom-dock-reserve')).toBeNull();
      nonQuadSplit.unmount();

      // 5. Landscape/foldable quad main pane still reserves 56px and never mounts side-rails.
      vi.stubGlobal('innerWidth', 965);
      vi.stubGlobal('innerHeight', 925);
      const foldableQuad = render(
        <WorkspaceControlsProvider onLayout={vi.fn()} blocked={false}>
          <RemoteWindowOverlay
            workspacePane
            workspaceSplit
            workspaceQuad
            workspaceFocused
            workspaceSlotId="book/foldable-quad-main-reserve"
            activeSessionId="host-reserve-foldable-quad"
            startStream={startStream}
            sendInput={vi.fn()}
            requestTargets={async () => ({ requestId: 'req-reserve-6', targets: [target] })}
            pendingStreamLaunchIntent={{ nonce: 6, sessionId: 'host-reserve-foldable-quad', target }}
          />
          <WorkspaceControls />
        </WorkspaceControlsProvider>,
      );
      await screen.findByTestId('remote-window-video');
      expect((await screen.findByTestId('remote-window-bottom-dock-reserve')).style.height).toBe('56px');
      expect(screen.queryByTestId('remote-window-side-gutter-left')).toBeNull();
      expect(screen.queryByTestId('remote-window-side-gutter-right')).toBeNull();
      foldableQuad.unmount();
    } finally {
      rectSpy.mockRestore();
      cleanup();
    }
  });
});
