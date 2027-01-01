import { describe, expect, it, vi } from 'vitest';
import {
  createRemoteWindowMessageRuntime,
  isRemoteWindowStreamCleanupReleased,
  isRemoteWindowControlMessage,
  projectRemoteWindowCleanupResult,
  REMOTE_WINDOW_INPUT_RELIABLE_ACK_TIMEOUT_MS,
  REMOTE_WINDOW_INPUT_SMOOTH_FLUSH_INTERVAL_MS,
  REMOTE_WINDOW_STREAM_CLOSE_REQUEST_TIMEOUT_MS,
  REMOTE_WINDOW_STREAM_START_REQUEST_TIMEOUT_MS,
  REMOTE_WINDOW_TARGETS_REQUEST_TIMEOUT_MS,
} from './remote-window-message-runtime';
import { encoderBudgetConflictSignalChannel } from '@zterm/shared';
import type { RemoteWindowControlMessage, RemoteWindowInputDeliveryOutcomeV1 } from './remote-window-message-runtime';
import type { ServerMessage } from './types';
import type { RemoteWindowStreamTargetManifest } from './types';
import { buildRemoteWindowVideoProfile } from './remote-window-video-quality';

const smoothVideoProfile = buildRemoteWindowVideoProfile('smooth');
const qualityVideoProfile = buildRemoteWindowVideoProfile('quality');

it('takes clipboard text only for the explicit request on its original host socket, without publishing clipboard data', async () => {
  const runtime = createRemoteWindowMessageRuntime();
  const ws = makeSocket();
  const observed = vi.fn();
  runtime.subscribe(observed);
  const sendSocketPayload = vi.fn();
  try {
    const result = runtime.requestClipboardText('one', { ws, sendSocketPayload });
    const msg = JSON.parse(sendSocketPayload.mock.calls[0][2]);
    expect(msg.type).toBe('remote-clipboard-get');
    expect(msg.payload.explicitText).toBe(true);
    const reply = (requestId?: string, text?: string) => ({
      type: 'remote-clipboard-data' as const, payload: { requestId, text, signature: 'synthetic' },
    });
    const id = msg.payload.requestId;
    expect(isRemoteWindowControlMessage(reply(id))).toBe(true);
    runtime.dispatch(reply(undefined, 'unsolicited'), ws);
    runtime.dispatch(reply(id, 'another host'), makeSocket());
    runtime.dispatch(reply('old', 'stale'), ws);
    runtime.dispatch(reply(id, 'requested'), ws);
    await expect(result).resolves.toBe('requested');
    const empty = runtime.requestClipboardText('one', { ws, sendSocketPayload });
    runtime.dispatch(reply(JSON.parse(sendSocketPayload.mock.calls[1][2]).payload.requestId), ws);
    await expect(empty).rejects.toThrow('没有可取回的文字');
    expect(observed).not.toHaveBeenCalled();
  } finally { runtime.dispose(); }
});

function makeSocket() {
  return {
    readyState: 1,
    send: vi.fn(),
    close: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  } as any;
}

// The `remote-window-close-result` ServerMessage variant is owned by the backend protocol author. This test-local
// helper keeps the runtime assertion honest until that shared variant lands; it does not bypass any runtime check.
function makeCloseResultMessage(payload: {
  requestId: string;
  sessionId: string;
  streamId: string;
  targetId: string;
  status: 'closed' | 'not_closed' | 'unverified' | 'failed' | 'unsupported';
}): RemoteWindowControlMessage {
  return { type: 'remote-window-close-result', payload } as RemoteWindowControlMessage;
}

function makeTarget(id = 'pane-1'): RemoteWindowStreamTargetManifest {
  return {
    streamTargetId: id,
    videoTarget: {
      kind: 'iterm2-pane',
      appBundleId: 'com.googlecode.iterm2',
      pid: 123,
      windowId: 'window-1',
      title: 'zterm pane',
      windowBoundsTopLeftPx: { x: 0, y: 80, width: 1000, height: 800 },
      paneRectInContentPx: { x: 0, y: 20, width: 1000, height: 400 },
      cropRectTopLeftPx: { x: 0, y: 100, width: 1000, height: 400 },
      contentTopInsetPx: 20,
    },
    inputTarget: {
      kind: 'tmux-pane',
      itermSessionId: 'iterm-1',
      tty: '/dev/ttys001',
      tmuxSession: 'zterm',
      tmuxWindowId: '@1',
      tmuxPaneId: '%2',
    },
    streamMode: 'view',
    focusPolicy: 'no-focus-steal',
    inputRoute: 'tmux-input',
    capture: {
      source: 'ScreenCaptureKit',
      coordinateSpace: 'macos-top-left-px',
      scale: 1,
      createdAt: '2026-07-19T00:00:00.000Z',
    },
  };
}

describe('remote window message runtime', () => {
  it.each([true, false])('checks the exact legacy workspace focus reply, accepted=%s', async switched => {
    const runtime = createRemoteWindowMessageRuntime();
    const ws = makeSocket();
    const target = makeTarget('codex');
    target.videoTarget.windowId = '8257';
    const sendSocketPayload = vi.fn();
    const result = runtime.sendStreamUpdateFocus('session', {
      ws, streamId: 'main', target, sendSocketPayload, confirmWorkspaceFocus: true,
    });
    const { requestId } = JSON.parse(sendSocketPayload.mock.calls[0]![2]).payload;
    const payload = { requestId, streamId: 'main', targetId: 'codex', targetPid: 123, targetWindowId: 8257,
      switched, reason: switched ? 'ok_roi_focus' : 'stage_slot_unavailable' };
    const type = 'remote-window-stream-switched' as const;
    expect(isRemoteWindowControlMessage({ type, payload })).toBe(true);
    expect(runtime.dispatch({ type, payload }, makeSocket())).toBe(false);
    for (const bad of [{ requestId: 'old' }, { streamId: 'preview' }, { targetId: 'other' },
      { targetPid: 124 }, { targetWindowId: 17330 }]) {
      expect(runtime.dispatch({ type, payload: { ...payload, ...bad } }, ws)).toBe(false);
    }
    expect(runtime.dispatch({ type, payload }, ws)).toBe(true);
    if (switched) await expect(result).resolves.toBeUndefined();
    else await expect(result).rejects.toThrow('stage_slot_unavailable');
    expect(runtime.dispatch({ type, payload }, ws)).toBe(false);
  });

  it('emits primaryTargetIds and atlasPolicyOverride on stream-start-v2 and update-focus wire frames', () => {
    const runtime = createRemoteWindowMessageRuntime({
      now: () => 100,
      setTimeoutFn: vi.fn(() => 1) as any,
      clearTimeoutFn: vi.fn() as any,
    });
    const ws = makeSocket();
    const targetA = makeTarget('app-window:10:1');
    const targetB = makeTarget('app-window:10:2');
    const sendSocketPayload = vi.fn();

    void runtime.requestStreamStart('session-1', {
      ws,
      streamId: 'atlas-stream-1',
      target: targetA,
      selectedTargets: [targetA, targetB],
      workspaceAtlas: true,
      workspaceAtlasSlots: [1, 2],
      primaryTargetIds: ['app-window:10:1', 'app-window:10:2'],
      atlasPolicyOverride: 'multi-primary-quarter',
      mediaPlan: 'single-focus',
      mediaPlanVersion: 2,
      videoProfile: { preference: 'quality', maxBitrateBps: 4_000_000, maxFrameRateFps: 60, maxCaptureWidth: 1280, maxCaptureHeight: 720, maxFrameAgeMs: 120, interactionActive: true, overviewMaxBitrateBps: 800_000, overviewMaxFrameRateFps: 15 },
      sendSocketPayload,
    });
    const startFrame = JSON.parse(sendSocketPayload.mock.calls[0]![2] as string);
    expect(startFrame.type).toBe('remote-window-stream-start-v2-request');
    expect(startFrame.payload.primaryTargetIds).toEqual(['app-window:10:1', 'app-window:10:2']);
    expect(startFrame.payload.atlasPolicyOverride).toBe('multi-primary-quarter');

    void runtime.sendStreamUpdateFocus('session-1', {
      ws,
      streamId: 'atlas-stream-1',
      target: targetB,
      revision: 2,
      primaryTargetIds: ['app-window:10:2', 'app-window:10:1'],
      atlasPolicyOverride: 'uniform-native',
      sendSocketPayload,
    });
    const focusFrame = JSON.parse(sendSocketPayload.mock.calls[1]![2] as string);
    expect(focusFrame.type).toBe('remote-window-stream-update-focus');
    expect(focusFrame.payload.primaryTargetIds).toEqual(['app-window:10:2', 'app-window:10:1']);
    expect(focusFrame.payload.atlasPolicyOverride).toBe('uniform-native');
  });
  it('publishes the host shortcut reply through the typed stream subscription', () => {
    const runtime = createRemoteWindowMessageRuntime();
    const onMessage = vi.fn();
    const stop = runtime.subscribe(onMessage);
    const message: RemoteWindowControlMessage = {
      type: 'remote-window-shortcuts-state',
      payload: { requestId: 'shortcuts-1', items: [], updatedAt: 20 },
    };
    expect(runtime.dispatch(message)).toBe(true);
    expect(onMessage).toHaveBeenCalledWith(message);
    stop();
  });

  it('sends a catalog request and resolves the matching response', async () => {
    const sendSocketPayload = vi.fn();
    const runtime = createRemoteWindowMessageRuntime({
      now: () => 42,
      setTimeoutFn: vi.fn(() => 7) as any,
      clearTimeoutFn: vi.fn() as any,
    });

    const ws = makeSocket();
    const request = runtime.requestTargets('session-1', {
      ws,
      sendSocketPayload,
    });
    const sent = JSON.parse(sendSocketPayload.mock.calls[0][2] as string);
    expect(sent).toMatchObject({
      type: 'remote-window-targets-request',
      payload: {
        requestId: expect.stringMatching(/^rw-42-/),
        includeAppWindows: true,
        includeIterm2: true,
      },
    });
    const response = {
      requestId: sent.payload.requestId,
      targets: [],
      errors: [{
        requestId: sent.payload.requestId,
        code: 'iterm2_api_unavailable',
        message: 'iTerm2 API unavailable',
      }],
    };
    expect(runtime.handleTargetsResponse(response, makeSocket())).toBe(false);
    expect(runtime.handleTargetsResponse(response, ws)).toBe(true);

    await expect(request).resolves.toMatchObject({
      requestId: sent.payload.requestId,
      targets: [],
      errors: [{ code: 'iterm2_api_unavailable' }],
    });
    expect(runtime.getPendingCount()).toBe(0);
  });

  it('rejects explicit daemon catalog errors', async () => {
    const sendSocketPayload = vi.fn();
    const runtime = createRemoteWindowMessageRuntime({
      now: () => 43,
      setTimeoutFn: vi.fn(() => 8) as any,
      clearTimeoutFn: vi.fn() as any,
    });

    const request = runtime.requestTargets('session-1', {
      ws: makeSocket(),
      request: { includeAppWindows: false, includeIterm2: true },
      sendSocketPayload,
    });
    const sent = JSON.parse(sendSocketPayload.mock.calls[0][2] as string);
    expect(sent.payload.includeAppWindows).toBe(false);

    runtime.handleError({
      requestId: sent.payload.requestId,
      code: 'screen_recording_permission_missing',
      message: 'Screen Recording permission missing',
    });

    await expect(request).rejects.toMatchObject({
      name: 'screen_recording_permission_missing',
      message: 'Screen Recording permission missing',
    });
    expect(runtime.getPendingCount()).toBe(0);
  });

  it('requests the daemon-owned catalog snapshot without a client refresh flag', () => {
    const sendSocketPayload = vi.fn();
    const runtime = createRemoteWindowMessageRuntime({
      now: () => 45,
      setTimeoutFn: vi.fn(() => 10) as any,
      clearTimeoutFn: vi.fn() as any,
    });

    void runtime.requestTargets('session-1', {
      ws: makeSocket(),
      sendSocketPayload,
    });

    const sent = JSON.parse(sendSocketPayload.mock.calls[0][2] as string);
    expect(sent).toMatchObject({
      type: 'remote-window-targets-request',
      payload: {
        requestId: expect.stringMatching(/^rw-45-/),
        includeAppWindows: true,
        includeIterm2: true,
      },
    });
    expect(sent.payload).not.toHaveProperty('forceRefresh');
  });

  it('times out requests without pretending an empty catalog is success', async () => {
    const timeoutHandlers: Array<() => void> = [];
    const runtime = createRemoteWindowMessageRuntime({
      now: () => 44,
      setTimeoutFn: vi.fn((handler) => {
        timeoutHandlers.push(handler as () => void);
        return 9;
      }) as any,
      clearTimeoutFn: vi.fn() as any,
    });

    const request = runtime.requestTargets('session-1', {
      ws: makeSocket(),
      sendSocketPayload: vi.fn(),
    });

    timeoutHandlers[0]?.();

    await expect(request).rejects.toThrow('Remote window target catalog timed out');
    expect(runtime.getPendingCount()).toBe(0);
  });

  it('uses a stream-start timeout that outlives daemon capture startup', () => {
    const timeoutDelays: number[] = [];
    const runtime = createRemoteWindowMessageRuntime({
      now: () => 441,
      setTimeoutFn: vi.fn((_handler, delay) => {
        timeoutDelays.push(Number(delay));
        return timeoutDelays.length;
      }) as any,
      clearTimeoutFn: vi.fn() as any,
    });

    void runtime.requestTargets('session-1', {
      ws: makeSocket(),
      sendSocketPayload: vi.fn(),
    });
    void runtime.requestStreamStart('session-1', {
      ws: makeSocket(),
      streamId: 'stream-1',
      mediaPlan: 'single-focus' as const,
      mediaPlanVersion: 2 as const,
      target: makeTarget(),
      videoProfile: smoothVideoProfile,
      sendSocketPayload: vi.fn(),
    });

    expect(timeoutDelays).toEqual([
      REMOTE_WINDOW_TARGETS_REQUEST_TIMEOUT_MS,
      REMOTE_WINDOW_STREAM_START_REQUEST_TIMEOUT_MS,
    ]);
    expect(REMOTE_WINDOW_STREAM_START_REQUEST_TIMEOUT_MS).toBeGreaterThan(20_000);
    expect(REMOTE_WINDOW_STREAM_START_REQUEST_TIMEOUT_MS).toBeGreaterThan(REMOTE_WINDOW_TARGETS_REQUEST_TIMEOUT_MS);
  });

  it('classifies only remote window control messages', () => {
    expect(isRemoteWindowControlMessage({
      type: 'remote-window-error',
      payload: { requestId: 'rw-1', code: 'x', message: 'x' },
    } as ServerMessage)).toBe(true);
    expect(isRemoteWindowControlMessage({
      type: 'remote-window-stream-started',
      payload: {
        requestId: 'rw-start-1',
        streamId: 'stream-1',
        targetId: 'pane-1',
        mediaPlan: 'single-focus' as const,
        mediaPlanVersion: 1 as const,
        answer: { type: 'answer', sdp: 'answer-sdp' },
        capture: {
          source: 'ScreenCaptureKit',
          frameWidth: 640,
          frameHeight: 360,
          frameRate: 5,
          targetKind: 'iterm2-pane',
        },
        transport: { kind: 'webrtc-video' },
      },
    } as ServerMessage)).toBe(true);
    expect(isRemoteWindowControlMessage({
      type: 'remote-window-input-ack',
      control: {
        version: 1,
        sequence: 'rw-input-1',
        accepted: true,
        retryable: false,
        duplicate: false,
        receivedAtMs: 1,
      },
      payload: {
        streamId: 'stream-1',
        targetId: 'target-1',
      },
    } as ServerMessage)).toBe(true);
    expect(isRemoteWindowControlMessage({
      type: 'remote-screenshot-status',
      payload: { requestId: 'rs-1', phase: 'capturing' },
    } as ServerMessage)).toBe(false);
  });

  it.each([
    'valid',
    'reordered-slots',
    'different-atlas-slots',
    'missing-atlas-slots',
    'different-grid',
    'superset-slots',
    'wrong-window',
    'empty-slots',
    'missing-layout',
  ])('checks %s atlas replies by window coverage instead of slot order or grid', async mode => {
    const sendSocketPayload = vi.fn();
    const runtime = createRemoteWindowMessageRuntime();
    const selectedTargets = [101, 102].map(pid => ({
      ...makeTarget(String(pid)), workspaceAtlas: true, workspaceAtlasSlots: true,
      videoTarget: { ...makeTarget().videoTarget, kind: 'app-window' as const, pid, windowId: String(pid + 1) },
    }));
    const request = runtime.requestStreamStart('ctl', {
      ws: makeSocket(), streamId: 'group', mediaPlan: 'single-focus', mediaPlanVersion: 2,
      target: selectedTargets[0], workspaceAtlas: true, selectedTargets, workspaceAtlasSlots: [4, 2],
      videoProfile: qualityVideoProfile, sendSocketPayload,
    });
    const { requestId } = JSON.parse(sendSocketPayload.mock.calls[0][2]).payload;
    const baseSlots = [
      { targetId: '102', pid: 102, windowId: mode === 'wrong-window' ? 1 : 103 },
      { targetId: '101', pid: 101, windowId: 102 },
    ];
    const slots = mode === 'empty-slots'
      ? []
      : mode === 'reordered-slots'
        ? [...baseSlots].reverse()
        : mode === 'superset-slots'
          ? [{ targetId: '999', pid: 999, windowId: 998 }, ...baseSlots]
          : baseSlots;
    const offer = {
      requestId, streamId: 'group', targetId: '101',
      workspaceAtlasSlots: mode === 'missing-atlas-slots' ? undefined : mode === 'different-atlas-slots' ? [4, 1] : [2, 4],
      tiledLayout: mode === 'missing-layout'
        ? undefined
        : { cols: mode === 'different-grid' ? 3 : 2, rows: mode === 'different-grid' ? 1 : 2, slots },
    } as Parameters<typeof runtime.handleStreamOfferV2>[0];
    expect(runtime.handleStreamOfferV2({ ...offer, requestId: 'old' })).toBe(false);
    expect(runtime.handleStreamOfferV2(offer)).toBe(true);
    if (mode === 'wrong-window' || mode === 'empty-slots' || mode === 'missing-layout') {
      await expect(request).rejects.toThrow('未包含全部请求的窗口');
    } else {
      await expect(request).resolves.toBe(offer);
    }
  });

  it('accepts 5-window rectangular atlas replies with cols=3, rows=2', async () => {
    const sendSocketPayload = vi.fn();
    const runtime = createRemoteWindowMessageRuntime();
    const selectedTargets = [101, 102, 103, 104, 105].map(pid => ({
      ...makeTarget(String(pid)), workspaceAtlas: true, workspaceAtlasSlots: true,
      videoTarget: { ...makeTarget().videoTarget, kind: 'app-window' as const, pid, windowId: String(pid + 10) },
    }));
    const request = runtime.requestStreamStart('ctl', {
      ws: makeSocket(), streamId: 'group-5', mediaPlan: 'single-focus', mediaPlanVersion: 2,
      target: selectedTargets[0], workspaceAtlas: true, selectedTargets, workspaceAtlasSlots: [1, 2, 3, 4, 5],
      videoProfile: qualityVideoProfile, sendSocketPayload,
    });
    const { requestId } = JSON.parse(sendSocketPayload.mock.calls[0][2]).payload;
    const offer = {
      requestId, streamId: 'group-5', targetId: '101',
      workspaceAtlasSlots: [1, 2, 3, 4, 5],
      tiledLayout: {
        cols: 3,
        rows: 2,
        slots: selectedTargets.map(item => ({
          targetId: item.streamTargetId,
          pid: item.videoTarget.pid,
          windowId: Number(item.videoTarget.windowId),
        })),
      },
    } as Parameters<typeof runtime.handleStreamOfferV2>[0];
    expect(runtime.handleStreamOfferV2(offer)).toBe(true);
    await expect(request).resolves.toBe(offer);
  });

  it.each(['commit', 'cancel', 'stale', 'refused'])('waits for the host workspace %s reply to the original start', async mode => {
    const sendSocketPayload = vi.fn();
    const runtime = createRemoteWindowMessageRuntime();
    const prepared = vi.fn();
    const request = runtime.requestStreamStart('ctl', {
      ws: makeSocket(), streamId: 'candidate', mediaPlan: 'single-focus', mediaPlanVersion: 2,
      target: makeTarget(), videoProfile: qualityVideoProfile, sendSocketPayload, workspacePreparation: prepared,
    });
    const start = JSON.parse(sendSocketPayload.mock.calls[0][2]).payload;
    expect(start.workspaceAttemptId).toBe('candidate');
    const control = prepared.mock.calls[0][0];
    const offer = { requestId: start.requestId, streamId: 'candidate', workspaceAttemptId: 'candidate',
      workspaceEpoch: 'epoch' } as Parameters<typeof runtime.handleStreamOfferV2>[0];
    if (mode !== 'cancel') {
      runtime.handleStreamOfferV2(offer);
      await request;
    }
    const result = mode === 'cancel' ? control.cancel() : control.commit();
    const command = JSON.parse(sendSocketPayload.mock.calls[1][2]);
    expect(command.type).toBe('remote-window-stream-quality-request');
    expect(command.payload).toMatchObject({ workspaceAction: mode === 'cancel' ? 'cancel' : 'commit',
      workspaceAttemptId: 'candidate', workspaceRequestId: start.requestId, streamId: 'candidate' });
    if (mode !== 'cancel') expect(command.payload.workspaceEpoch).toBe('epoch');
    runtime.dispatch({ type: 'remote-window-stream-quality-result', payload: {
      ...command.payload, status: 'applied', accepted: mode !== 'refused',
      workspaceRequestId: mode === 'stale' ? 'old' : start.requestId,
    } });
    if (mode === 'stale' || mode === 'refused') await expect(result).rejects.toThrow();
    else await expect(result).resolves.toBeUndefined();
    if (mode === 'cancel') {
      runtime.handleStreamOfferV2(offer);
      await expect(request).rejects.toThrow();
    }
  });

  it('sends a stream start request with the selected manifest and resolves the matching answer', async () => {
    const sendSocketPayload = vi.fn();
    const runtime = createRemoteWindowMessageRuntime({
      now: () => 45,
      setTimeoutFn: vi.fn(() => 10) as any,
      clearTimeoutFn: vi.fn() as any,
    });

    const { writeAutoRemoteAudioEnabled } = await import('@zterm/shared');
    writeAutoRemoteAudioEnabled(false);
    const request = runtime.requestStreamStart('session-1', {
      ws: makeSocket(),
      streamId: 'stream-1',
      purpose: 'preview',
      mediaPlan: 'single-focus' as const,
      mediaPlanVersion: 2 as const,
      target: makeTarget(),
      iceServers: [{ urls: 'stun:relay.codewhisper.cc:3478' }],
      videoProfile: qualityVideoProfile,
      sendSocketPayload,
    });
    writeAutoRemoteAudioEnabled(true);

    const sent = JSON.parse(sendSocketPayload.mock.calls[0][2] as string);
    expect(sent).toMatchObject({
      type: 'remote-window-stream-start-v2-request',
      payload: {
        requestId: expect.stringMatching(/^rw-start-45-/),
        streamId: 'stream-1',
        purpose: 'preview',
        mediaPlan: 'single-focus' as const,
        mediaPlanVersion: 2 as const,
        target: { streamTargetId: 'pane-1' },
        audioEnabled: false,
        videoProfile: qualityVideoProfile,
      },
    });
    expect(sent.payload).not.toHaveProperty('workspaceSlotId');
    expect(sent.payload).not.toHaveProperty('workspaceAtlas');
    expect(sent.payload).not.toHaveProperty('selectedTargets');

    runtime.handleStreamOfferV2({
      requestId: sent.payload.requestId,
      streamId: 'stream-1',
      purpose: 'preview',
      targetId: 'pane-1',
      mediaPlan: 'single-focus' as const,
      mediaPlanVersion: 2 as const,
      offer: { type: 'offer', sdp: 'daemon-offer-sdp' },
      mediaBindings: [{
        role: 'focus' as const,
        epoch: 0,
        mediaStreamId: 'media-stream-1',
        trackId: 'focus-track-1',
      }],
      capture: {
        source: 'ScreenCaptureKit',
        frameWidth: 640,
        frameHeight: 360,
        frameRate: 5,
        targetKind: 'iterm2-pane',
      },
      transport: { kind: 'webrtc-video', selectedRoute: 'rtc-direct' },
    });

    await expect(request).resolves.toMatchObject({
      streamId: 'stream-1',
      targetId: 'pane-1',
      mediaPlan: 'single-focus' as const,
      mediaPlanVersion: 2 as const,
      offer: { type: 'offer', sdp: 'daemon-offer-sdp' },
      capture: { source: 'ScreenCaptureKit', frameWidth: 640 },
    });
    expect(runtime.getPendingCount()).toBe(0);
  });

  it('uses a caller-owned workspace slot in the existing client instance id', () => {
    const sendSocketPayload = vi.fn();
    const runtime = createRemoteWindowMessageRuntime({
      now: () => 46,
      setTimeoutFn: vi.fn(() => 11) as any,
      clearTimeoutFn: vi.fn() as any,
    });

    void runtime.requestStreamStart('session-1', {
      ws: makeSocket(),
      streamId: 'stream-pane-right',
      clientInstanceId: 'android-session-1-focus-workspace-a-pane-right',
      mediaPlan: 'single-focus',
      mediaPlanVersion: 2,
      target: makeTarget(),
      videoProfile: smoothVideoProfile,
      sendSocketPayload,
    });

    const sent = JSON.parse(sendSocketPayload.mock.calls[0][2] as string);
    expect(sent.payload).toMatchObject({
      streamId: 'stream-pane-right',
      clientInstanceId: 'android-session-1-focus-workspace-a-pane-right',
    });
  });

  it('keeps concurrent workspace pane starts on separate client slots', () => {
    const sendSocketPayload = vi.fn();
    const runtime = createRemoteWindowMessageRuntime({
      now: () => 47,
      setTimeoutFn: vi.fn(() => 12) as any,
      clearTimeoutFn: vi.fn() as any,
    });
    const common = {
      ws: makeSocket(),
      mediaPlan: 'single-focus' as const,
      mediaPlanVersion: 2 as const,
      target: makeTarget(),
      videoProfile: smoothVideoProfile,
      sendSocketPayload,
    };

    void runtime.requestStreamStart('session-1', {
      ...common,
      streamId: 'stream-left',
      clientInstanceId: 'android-session-1-focus-workspace-a-pane-left',
    });
    void runtime.requestStreamStart('session-1', {
      ...common,
      streamId: 'stream-right',
      clientInstanceId: 'android-session-1-focus-workspace-a-pane-right',
    });

    const payloads = sendSocketPayload.mock.calls.map((call) => JSON.parse(call[2] as string).payload);
    expect(payloads.map((payload) => payload.clientInstanceId)).toEqual([
      'android-session-1-focus-workspace-a-pane-left',
      'android-session-1-focus-workspace-a-pane-right',
    ]);
    expect(new Set(payloads.map((payload) => payload.streamId)).size).toBe(2);
  });

  it('keeps an encoder conflict attached to the failed pane start and sends eviction only with that retry', async () => {
    const sendSocketPayload = vi.fn();
    const runtime = createRemoteWindowMessageRuntime({
      now: () => 48,
      setTimeoutFn: vi.fn(() => 13) as any,
      clearTimeoutFn: vi.fn() as any,
    });
    const conflicts: Array<{ failedStreamId: string }> = [];
    const unsubscribe = encoderBudgetConflictSignalChannel.subscribe((detail) => {
      conflicts.push(detail);
    });
    const common = {
      ws: makeSocket(),
      mediaPlan: 'single-focus' as const,
      mediaPlanVersion: 2 as const,
      target: makeTarget(),
      videoProfile: smoothVideoProfile,
      sendSocketPayload,
    };
    const paneA = runtime.requestStreamStart('session-1', {
      ...common,
      streamId: 'pane-a-failed',
      clientInstanceId: 'android-session-1-focus-pane-a',
    });
    const paneB = runtime.requestStreamStart('session-1', {
      ...common,
      streamId: 'pane-b-failed',
      clientInstanceId: 'android-session-1-focus-pane-b',
    });
    const starts = sendSocketPayload.mock.calls.map((call) => JSON.parse(call[2] as string).payload);

    runtime.handleError({
      requestId: starts[0].requestId,
      streamId: 'pane-a-failed',
      code: 'remote_window_encoder_budget_exceeded',
      message: 'encoder full',
      maxEncoders: 2,
      activeStreams: [],
    });
    await expect(paneA).rejects.toMatchObject({ name: 'remote_window_encoder_budget_exceeded' });
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0]?.failedStreamId).toBe('pane-a-failed');
    expect(runtime.getPendingCount()).toBe(1);

    const retrySend = vi.fn();
    void runtime.requestStreamStart('session-1', {
      ...common,
      streamId: 'pane-a-retry',
      evictStreamId: 'evict-1',
      sendSocketPayload: retrySend,
    });
    const retry = JSON.parse(retrySend.mock.calls[0][2] as string).payload;
    expect(retry).toMatchObject({ streamId: 'pane-a-retry', evictStreamId: 'evict-1' });
    const unrelated = vi.fn();
    void runtime.requestStreamStart('session-1', { ...common, streamId: 'pane-c', sendSocketPayload: unrelated });
    expect(JSON.parse(unrelated.mock.calls[0][2] as string).payload).not.toHaveProperty('evictStreamId');
    expect(runtime.getPendingCount()).toBe(3);

    runtime.handleError({
      requestId: starts[1].requestId,
      streamId: 'pane-b-failed',
      code: 'remote_window_encoder_budget_exceeded',
      message: 'another conflict',
      maxEncoders: 2,
      activeStreams: [],
    });
    await expect(paneB).rejects.toMatchObject({ name: 'remote_window_encoder_budget_exceeded' });
    expect(conflicts.map(detail => detail.failedStreamId)).toEqual(['pane-a-failed', 'pane-b-failed']);
    unsubscribe();
  });

  it('publishes activeGroups only on remote_window_group_conflict and forwards joinGroupId on retry', async () => {
    const conflicts: Array<{ failedStreamId: string; activeGroups?: ReadonlyArray<{ groupId: string }> }> = [];
    const unsubscribe = encoderBudgetConflictSignalChannel.subscribe((detail) => {
      conflicts.push(detail);
    });
    const runtime = createRemoteWindowMessageRuntime({
      now: () => 50,
      setTimeoutFn: vi.fn(() => 12) as any,
      clearTimeoutFn: vi.fn() as any,
    });
    const send = vi.fn();
    const pending = runtime.requestStreamStart('session-1', {
      ws: makeSocket(),
      streamId: 'android-1',
      mediaPlan: 'single-focus' as const,
      mediaPlanVersion: 2 as const,
      target: makeTarget('pane-1'),
      videoProfile: smoothVideoProfile,
      sendSocketPayload: send,
    });
    const startReq = JSON.parse(send.mock.calls[0][2] as string).payload;
    runtime.handleError({
      requestId: startReq.requestId,
      streamId: 'android-1',
      code: 'remote_window_group_conflict',
      message: '当前组合超过主机限制，是否选择主机已支持的组合？',
      activeGroups: [{
        groupId: 'app-group:-11:3650797821:0',
        kind: 'app-group',
        title: '工作区组合',
        subscriberCount: 1,
        streamIds: ['harmony-1'],
        width: 2700,
        height: 2000,
        fps: 60,
        bitrateBps: 8_000_000,
        members: [],
      }],
    });
    await expect(pending).rejects.toMatchObject({ name: 'remote_window_group_conflict' });
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0].failedStreamId).toBe('android-1');
    expect(conflicts[0].activeGroups?.[0]?.groupId).toBe('app-group:-11:3650797821:0');

    // Non-conflict errors MUST NOT trigger encoderBudgetConflictSignalChannel even if activeGroups is attached.
    for (const nonConflictCode of ['remote_window_source_unavailable', 'remote_window_screen_recording_denied']) {
      const ncSend = vi.fn();
      const ncPending = runtime.requestStreamStart('session-1', {
        ws: makeSocket(),
        streamId: `android-nc-${nonConflictCode}`,
        mediaPlan: 'single-focus' as const,
        mediaPlanVersion: 2 as const,
        target: makeTarget('pane-1'),
        videoProfile: smoothVideoProfile,
        sendSocketPayload: ncSend,
      });
      const ncReq = JSON.parse(ncSend.mock.calls[0][2] as string).payload;
      runtime.handleError({
        requestId: ncReq.requestId,
        streamId: `android-nc-${nonConflictCode}`,
        code: nonConflictCode,
        message: 'non-conflict failure',
        activeGroups: [{
          groupId: 'suggested-app-group:stale',
          kind: 'app-group',
          title: '工作区组合',
          subscriberCount: 0,
          streamIds: [],
          width: 0,
          height: 0,
          fps: 0,
          bitrateBps: 0,
          suggested: true,
          members: [],
        }],
      });
      await expect(ncPending).rejects.toMatchObject({ name: nonConflictCode });
    }
    expect(conflicts).toHaveLength(1);

    const joinSend = vi.fn();
    void runtime.requestStreamStart('session-1', {
      ws: makeSocket(),
      streamId: 'android-2',
      joinGroupId: 'app-group:-11:3650797821:0',
      mediaPlan: 'single-focus' as const,
      mediaPlanVersion: 2 as const,
      target: makeTarget('pane-1'),
      videoProfile: smoothVideoProfile,
      sendSocketPayload: joinSend,
    });
    const joinPayload = JSON.parse(joinSend.mock.calls[0][2] as string).payload;
    expect(joinPayload).toMatchObject({
      streamId: 'android-2',
      joinGroupId: 'app-group:-11:3650797821:0',
    });
    unsubscribe();
  });

  it('accepts a plain fan-out offer for joinGroupId even when workspaceAtlas and workspacePreparation are set', async () => {
    const runtime = createRemoteWindowMessageRuntime({
      now: () => 55,
      setTimeoutFn: vi.fn(() => 13) as any,
      clearTimeoutFn: vi.fn() as any,
    });
    const send = vi.fn();
    const pending = runtime.requestStreamStart('session-1', {
      ws: makeSocket(),
      streamId: 'android-join-plain',
      joinGroupId: 'app-group:-11:3650797821:0',
      workspaceAtlas: true,
      workspaceAtlasSlots: [1, 2],
      selectedTargets: [makeTarget('pane-1'), makeTarget('pane-2')],
      workspacePreparation: vi.fn(),
      mediaPlan: 'single-focus' as const,
      mediaPlanVersion: 2 as const,
      target: makeTarget('pane-1'),
      videoProfile: smoothVideoProfile,
      sendSocketPayload: send,
    });
    const startReq = JSON.parse(send.mock.calls[0][2] as string).payload;
    runtime.handleStreamOfferV2({
      requestId: startReq.requestId,
      streamId: 'android-join-plain',
      mediaPlan: 'single-focus',
      mediaPlanVersion: 2,
      targetId: 'pane-1',
      offer: { type: 'offer', sdp: 'v=0' },
      mediaBindings: [],
      capture: {
        source: 'ScreenCaptureKit',
        frameWidth: 2700,
        frameHeight: 2000,
        frameRate: 60,
        targetKind: 'app-window',
      },
      transport: { kind: 'webrtc-video' },
    });
    const reply = await pending;
    expect(reply).toMatchObject({ streamId: 'android-join-plain' });
  });

  it('rejects stream start errors and does not turn them into catalog success', async () => {
    const runtime = createRemoteWindowMessageRuntime({
      now: () => 46,
      setTimeoutFn: vi.fn(() => 11) as any,
      clearTimeoutFn: vi.fn() as any,
    });

    const request = runtime.requestStreamStart('session-1', {
      ws: makeSocket(),
      streamId: 'stream-2',
      mediaPlan: 'single-focus' as const,
      mediaPlanVersion: 2 as const,
      target: makeTarget('pane-2'),
      videoProfile: smoothVideoProfile,
      sendSocketPayload: vi.fn(),
    });

    runtime.handleError({
      requestId: 'rw-start-46-broken',
      streamId: 'stream-other',
      code: 'ignored',
      message: 'wrong request',
    });
    expect(runtime.getPendingCount()).toBe(1);

    const requestId = runtime.getPendingRequestIds()[0]!;
    runtime.handleError({
      requestId,
      streamId: 'stream-2',
      code: 'screen_capture_failed',
      message: 'ScreenCaptureKit capture start failure',
      failureStage: 'focus-capture-start',
    });

    await expect(request).rejects.toMatchObject({
      name: 'screen_capture_failed',
      message: 'ScreenCaptureKit capture start failure',
      failureStage: 'focus-capture-start',
    });
    expect(runtime.getPendingCount()).toBe(0);
  });

  it('sends candidate and stop messages tied to the stream id', async () => {
    const sendSocketPayload = vi.fn();
    const runtime = createRemoteWindowMessageRuntime({ now: () => 47 });
    const ws = makeSocket();

    runtime.sendStreamIceCandidate('session-1', {
      ws,
      streamId: 'stream-3',
      purpose: 'focus',
      candidate: { candidate: 'candidate:1', sdpMid: '0', sdpMLineIndex: 0 },
      sendSocketPayload,
    });
    const stopRequest = runtime.stopStream('session-1', {
      ws,
      streamId: 'stream-3',
      purpose: 'focus',
      sendSocketPayload,
    });

    expect(JSON.parse(sendSocketPayload.mock.calls[0][2] as string)).toMatchObject({
      type: 'remote-window-stream-ice-candidate',
      payload: {
        streamId: 'stream-3',
        purpose: 'focus',
        candidate: { candidate: 'candidate:1' },
      },
    });
    expect(JSON.parse(sendSocketPayload.mock.calls[1][2] as string)).toMatchObject({
      type: 'remote-window-stream-stop-request',
      payload: {
        requestId: expect.stringMatching(/^rw-stop-47-/),
        streamId: 'stream-3',
        purpose: 'focus',
      },
    });
    const requestId = JSON.parse(sendSocketPayload.mock.calls[1][2] as string).payload.requestId;
    expect(runtime.getPendingRequestIds()).toContain(requestId);
    expect(runtime.dispatch({
      type: 'remote-window-stream-status',
      payload: {
        requestId,
        streamId: 'stream-3',
        purpose: 'focus',
        phase: 'stopped',
        framesSent: 1,
      },
    })).toBe(true);
    await expect(stopRequest).resolves.toMatchObject({
      requestId,
      streamId: 'stream-3',
      purpose: 'focus',
      phase: 'stopped',
    });
    expect(runtime.getPendingCount()).toBe(0);
  });

  it('rejects stop requests from daemon stop errors by request id', async () => {
    const sendSocketPayload = vi.fn();
    const runtime = createRemoteWindowMessageRuntime({ now: () => 47 });
    const ws = makeSocket();

    const stopRequest = runtime.stopStream('session-1', {
      ws,
      streamId: 'stream-3',
      sendSocketPayload,
    });
    const requestId = JSON.parse(sendSocketPayload.mock.calls[0][2] as string).payload.requestId;

    expect(runtime.dispatch({
      type: 'remote-window-error',
      payload: {
        requestId,
        streamId: 'stream-3',
        code: 'remote_window_stream_stop_failed',
        message: 'daemon stop failed',
      },
    })).toBe(true);
    await expect(stopRequest).rejects.toMatchObject({
      name: 'remote_window_stream_stop_failed',
      message: 'daemon stop failed',
    });
    expect(runtime.getPendingCount()).toBe(0);
  });

  it('sends a correlated close request and resolves only the matching close result', async () => {
    const sendSocketPayload = vi.fn();
    const runtime = createRemoteWindowMessageRuntime({ now: () => 48 });
    const ws = makeSocket();

    const closeRequest = runtime.requestStreamClose('session-1', {
      ws,
      streamId: 'stream-9',
      targetId: 'app-9',
      sendSocketPayload,
    });

    const sent = JSON.parse(sendSocketPayload.mock.calls[0][2] as string);
    expect(sent).toMatchObject({
      type: 'remote-window-close-request',
      payload: {
        requestId: expect.stringMatching(/^rw-close-48-/),
        sessionId: 'session-1',
        streamId: 'stream-9',
        targetId: 'app-9',
      },
    });
    expect(isRemoteWindowControlMessage(makeCloseResultMessage({
      requestId: sent.payload.requestId,
      sessionId: 'session-1',
      streamId: 'stream-9',
      targetId: 'app-9',
      status: 'closed',
    }))).toBe(true);
    expect(runtime.getPendingRequestIds()).toContain(sent.payload.requestId);

    // A mismatched target never settles the pending close.
    expect(runtime.dispatch(makeCloseResultMessage({
      requestId: sent.payload.requestId,
      sessionId: 'session-1',
      streamId: 'stream-9',
      targetId: 'app-other',
      status: 'closed',
    }))).toBe(false);
    expect(runtime.getPendingCount()).toBe(1);

    // A mismatched session never settles the pending close.
    expect(runtime.dispatch(makeCloseResultMessage({
      requestId: sent.payload.requestId,
      sessionId: 'session-other',
      streamId: 'stream-9',
      targetId: 'app-9',
      status: 'closed',
    }))).toBe(false);
    expect(runtime.getPendingCount()).toBe(1);

    expect(runtime.dispatch(makeCloseResultMessage({
      requestId: sent.payload.requestId,
      sessionId: 'session-1',
      streamId: 'stream-9',
      targetId: 'app-9',
      status: 'closed',
    }))).toBe(true);
    await expect(closeRequest).resolves.toMatchObject({
      requestId: sent.payload.requestId,
      streamId: 'stream-9',
      targetId: 'app-9',
      status: 'closed',
    });
    expect(runtime.getPendingCount()).toBe(0);
  });

  it('rejects a pending close when the daemon reports a close error by request id', async () => {
    const sendSocketPayload = vi.fn();
    const runtime = createRemoteWindowMessageRuntime({ now: () => 49 });

    const closeRequest = runtime.requestStreamClose('session-1', {
      ws: makeSocket(),
      streamId: 'stream-9',
      targetId: 'app-9',
      sendSocketPayload,
    });
    const requestId = JSON.parse(sendSocketPayload.mock.calls[0][2] as string).payload.requestId;

    expect(runtime.dispatch({
      type: 'remote-window-error',
      payload: {
        requestId,
        streamId: 'stream-9',
        code: 'remote_window_close_failed',
        message: 'close failed',
      },
    })).toBe(true);
    await expect(closeRequest).rejects.toMatchObject({
      name: 'remote_window_close_failed',
      message: 'close failed',
    });
    expect(runtime.getPendingCount()).toBe(0);
  });

  it('times out a close request that never receives a result', async () => {
    const timeoutHandlers: Array<() => void> = [];
    const runtime = createRemoteWindowMessageRuntime({
      now: () => 50,
      setTimeoutFn: vi.fn((handler) => {
        timeoutHandlers.push(handler as () => void);
        return 3;
      }) as any,
      clearTimeoutFn: vi.fn() as any,
    });

    const closeRequest = runtime.requestStreamClose('session-1', {
      ws: makeSocket(),
      streamId: 'stream-9',
      targetId: 'app-9',
      sendSocketPayload: vi.fn(),
    });

    expect(REMOTE_WINDOW_STREAM_CLOSE_REQUEST_TIMEOUT_MS).toBe(30_000);
    timeoutHandlers[0]?.();
    await expect(closeRequest).rejects.toThrow('Remote window close result timed out');
    expect(runtime.getPendingCount()).toBe(0);
  });

  it('projects a missing daemon cleanup report as unverified instead of released', () => {
    const projected = projectRemoteWindowCleanupResult({ phase: 'stopped' });
    expect(projected).toEqual({
      status: 'unverified',
      remainingResources: [],
      errors: [{
        code: 'remote_window_cleanup_unreported',
        message: 'Daemon did not report remote resource cleanup for this stream',
      }],
    });
    expect(isRemoteWindowStreamCleanupReleased(projected)).toBe(false);
  });

  it('preserves the daemon cleanup report and only treats an explicit released as success', () => {
    const failed = projectRemoteWindowCleanupResult({
      phase: 'stopped',
      cleanup: {
        status: 'cleanup_failed',
        remainingResources: ['mirror:stream-9'],
        errors: [{ code: 'tmux_attach_alive', message: 'subscriber still attached' }],
      },
    });
    expect(failed).toEqual({
      status: 'cleanup_failed',
      remainingResources: ['mirror:stream-9'],
      errors: [{ code: 'tmux_attach_alive', message: 'subscriber still attached' }],
    });
    expect(isRemoteWindowStreamCleanupReleased(failed)).toBe(false);

    const released = projectRemoteWindowCleanupResult({
      phase: 'stopped',
      cleanup: { status: 'released', remainingResources: [], errors: [] },
    });
    expect(isRemoteWindowStreamCleanupReleased(released)).toBe(true);
  });

  it('sends stream quality requests and classifies the daemon result as remote-window control', () => {
    const sendSocketPayload = vi.fn();
    const runtime = createRemoteWindowMessageRuntime({ now: () => 471 });
    const ws = makeSocket();

    runtime.sendStreamQuality('session-1', {
      ws,
      payload: {
        streamId: 'stream-3',
        streamGroupId: 'stream-3',
        mediaPlan: 'single-focus' as const,
        mediaPlanVersion: 1 as const,
        revision: 4,
        purpose: 'focus',
        targetId: 'target-3',
        videoProfile: smoothVideoProfile,
      },
      sendSocketPayload,
    });

    expect(JSON.parse(sendSocketPayload.mock.calls[0][2] as string)).toMatchObject({
      type: 'remote-window-stream-quality-request',
      payload: {
        requestId: expect.stringMatching(/^rw-quality-471-/),
        streamId: 'stream-3',
        streamGroupId: 'stream-3',
        mediaPlan: 'single-focus' as const,
        mediaPlanVersion: 1 as const,
        revision: 4,
        purpose: 'focus',
        targetId: 'target-3',
        videoProfile: smoothVideoProfile,
      },
    });
    expect(isRemoteWindowControlMessage({
      type: 'remote-window-stream-quality-result',
      payload: {
        requestId: 'rw-quality-1',
        streamId: 'stream-3',
        streamGroupId: 'stream-3',
        mediaPlan: 'single-focus' as const,
        mediaPlanVersion: 1 as const,
        revision: 4,
        purpose: 'focus',
        targetId: 'target-3',
        status: 'applied',
        requestedVideoProfile: smoothVideoProfile,
        appliedVideoProfile: smoothVideoProfile,
      },
    } as ServerMessage)).toBe(true);
  });

  it('resolves quality ACK only for the exact request stream group and revision', async () => {
    const sendSocketPayload = vi.fn();
    const runtime = createRemoteWindowMessageRuntime({ now: () => 472 });
    const request = runtime.sendStreamQuality('session-1', {
      ws: makeSocket(),
      payload: {
        streamId: 'stream-3',
        streamGroupId: 'group-3',
        mediaPlan: 'single-focus' as const,
        mediaPlanVersion: 1 as const,
        revision: 5,
        targetId: 'target-3',
        videoProfile: smoothVideoProfile,
      },
      sendSocketPayload,
    });
    const requestId = JSON.parse(sendSocketPayload.mock.calls[0][2] as string).payload.requestId;
    const result = {
      requestId,
      streamId: 'stream-3',
      streamGroupId: 'wrong-group',
      mediaPlan: 'single-focus' as const,
      mediaPlanVersion: 1 as const,
      revision: 5,
      targetId: 'target-3',
      status: 'applied' as const,
      requestedVideoProfile: smoothVideoProfile,
      appliedVideoProfile: smoothVideoProfile,
    };
    expect(runtime.dispatch({ type: 'remote-window-stream-quality-result', payload: result })).toBe(false);
    expect(runtime.getPendingCount()).toBe(1);
    const exact = { ...result, streamGroupId: 'group-3' };
    expect(runtime.dispatch({ type: 'remote-window-stream-quality-result', payload: exact })).toBe(true);
    await expect(request).resolves.toEqual(exact);
  });

  it('sends reliable remote input with delivery control outside the business payload', () => {
    const sendSocketPayload = vi.fn();
    const runtime = createRemoteWindowMessageRuntime({ now: () => 48 });
    const ws = makeSocket();

    runtime.sendInputEvent('session-1', {
      ws,
      payload: {
        streamId: 'stream-5',
        targetId: 'target-5',
        event: {
          kind: 'pointer',
          phase: 'down',
          pointerId: 7,
          button: 'left',
          buttons: 1,
          x: 100,
          y: 120,
          normalizedX: 0.5,
          normalizedY: 0.6,
        },
      },
      sendSocketPayload,
    });

    expect(JSON.parse(sendSocketPayload.mock.calls[0][2] as string)).toMatchObject({
      type: 'remote-window-input',
      control: {
        version: 1,
        sequence: expect.stringMatching(/^rw-input-48-/),
        lane: 'reliable',
        attempt: 1,
        sentAtMs: 48,
      },
      payload: {
        streamId: 'stream-5',
        targetId: 'target-5',
        event: {
          kind: 'pointer',
          phase: 'down',
          x: 100,
          y: 120,
        },
      },
    });
    const sent = JSON.parse(sendSocketPayload.mock.calls[0][2] as string);
    expect(sent.payload).not.toHaveProperty('requestId');
    expect(sent.payload).not.toHaveProperty('clientSentAt');
  });

  it('dispatches stream candidates and status to the receiver listener without treating them as catalog responses', () => {
    const onStreamIceCandidate = vi.fn();
    const onStreamStatus = vi.fn();
    const runtime = createRemoteWindowMessageRuntime({
      onStreamIceCandidate,
      onStreamStatus,
    });

    expect(runtime.dispatch({
      type: 'remote-window-stream-ice-candidate',
      payload: {
        streamId: 'stream-4',
        candidate: { candidate: 'candidate:remote', sdpMid: '0', sdpMLineIndex: 0 },
      },
    })).toBe(true);
    expect(runtime.dispatch({
      type: 'remote-window-stream-status',
      payload: {
        streamId: 'stream-4',
        phase: 'streaming',
        framesSent: 3,
      },
    })).toBe(true);

    expect(onStreamIceCandidate).toHaveBeenCalledWith({
      streamId: 'stream-4',
      candidate: { candidate: 'candidate:remote', sdpMid: '0', sdpMLineIndex: 0 },
    });
    expect(onStreamStatus).toHaveBeenCalledWith({
      streamId: 'stream-4',
      phase: 'streaming',
      framesSent: 3,
    });
    expect(runtime.getPendingCount()).toBe(0);
  });

  it('dispatches unmatched input ACK and NACK control to subscribers', () => {
    const runtime = createRemoteWindowMessageRuntime();
    const listener = vi.fn();
    const unsubscribe = runtime.subscribe(listener);
    const resizedTarget = makeTarget('target-1');
    resizedTarget.videoTarget.windowBoundsTopLeftPx = { x: 0, y: 80, width: 1000, height: 1800 };
    resizedTarget.videoTarget.cropRectTopLeftPx = { x: 0, y: 80, width: 1000, height: 1800 };

    expect(runtime.dispatch({
      type: 'remote-window-input-ack',
      control: {
        version: 1,
        sequence: 'rw-input-1',
        accepted: true,
        retryable: false,
        duplicate: false,
        receivedAtMs: 1,
      },
      payload: {
        streamId: 'stream-1',
        targetId: 'target-1',
        target: resizedTarget,
        capture: {
          source: 'ScreenCaptureKit',
          frameWidth: 1000,
          frameHeight: 1800,
          frameRate: 30,
          targetKind: 'iterm2-pane',
        },
      },
    })).toBe(true);
    expect(runtime.dispatch({
      type: 'remote-window-input-ack',
      control: {
        version: 1,
        sequence: 'rw-input-2',
        accepted: false,
        retryable: false,
        duplicate: false,
        receivedAtMs: 2,
        error: {
          code: 'remote_window_input_failed',
          message: 'remote window input stale',
        },
      },
      payload: {
        streamId: 'stream-1',
        targetId: 'target-1',
      },
    })).toBe(true);

    expect(listener).toHaveBeenNthCalledWith(1, {
      type: 'remote-window-input-ack',
      control: {
        version: 1,
        sequence: 'rw-input-1',
        accepted: true,
        retryable: false,
        duplicate: false,
        receivedAtMs: 1,
      },
      payload: {
        streamId: 'stream-1',
        targetId: 'target-1',
        target: resizedTarget,
        capture: {
          source: 'ScreenCaptureKit',
          frameWidth: 1000,
          frameHeight: 1800,
          frameRate: 30,
          targetKind: 'iterm2-pane',
        },
      },
    });
    expect(listener).toHaveBeenNthCalledWith(2, {
      type: 'remote-window-input-ack',
      control: {
        version: 1,
        sequence: 'rw-input-2',
        accepted: false,
        retryable: false,
        duplicate: false,
        receivedAtMs: 2,
        error: {
          code: 'remote_window_input_failed',
          message: 'remote window input stale',
        },
      },
      payload: {
        streamId: 'stream-1',
        targetId: 'target-1',
      },
    });

    unsubscribe();
    expect(runtime.dispatch({
      type: 'remote-window-input-ack',
      control: {
        version: 1,
        sequence: 'rw-input-3',
        accepted: true,
        retryable: false,
        duplicate: false,
        receivedAtMs: 3,
      },
      payload: {
        streamId: 'stream-1',
        targetId: 'target-1',
      },
    })).toBe(false);
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it('coalesces continuous scroll samples at the smooth cadence', () => {
    const sendSocketPayload = vi.fn();
    const timers: Array<{ callback: () => void; delay: number }> = [];
    const runtime = createRemoteWindowMessageRuntime({
      now: () => 100,
      setTimeoutFn: vi.fn((callback: () => void, delay: number) => {
        timers.push({ callback, delay });
        return timers.length;
      }) as any,
      clearTimeoutFn: vi.fn() as any,
    });
    const options = {
      ws: makeSocket(),
      payload: {
        streamId: 'stream-scroll',
        targetId: 'target-scroll',
        event: {
          kind: 'scroll' as const,
          unit: 'pixel' as const,
          deltaX: 0,
          deltaY: 1,
          x: 100,
          y: 120,
          normalizedX: 0.5,
          normalizedY: 0.5,
          moveCursor: false,
        },
      },
      sendSocketPayload,
    };

    for (let index = 0; index < 120; index += 1) {
      runtime.sendInputEvent('session-1', options);
    }

    expect(sendSocketPayload).toHaveBeenCalledTimes(0);
    expect(timers).toHaveLength(1);
    timers[0]!.callback();
    expect(sendSocketPayload).toHaveBeenCalledTimes(1);
    const sent = JSON.parse(sendSocketPayload.mock.calls[0]![2] as string);
    expect(sent).toMatchObject({
      type: 'remote-window-input',
      control: {
        version: 1,
        sequence: expect.any(String),
        lane: 'continuous',
        attempt: 1,
        sentAtMs: 100,
      },
      payload: {
        ...options.payload,
        event: {
          ...options.payload.event,
          deltaY: 120,
        },
        deliveryKind: 'sample',
        sampledAtMs: 100,
      },
    });
    expect(sent.payload).not.toHaveProperty('requestId');
    expect(sent.payload).not.toHaveProperty('clientSentAt');
  });

  it('drops stopped-stream continuous samples without starving another stream', async () => {
    const sendSocketPayload = vi.fn();
    const timers: Array<{ callback: () => void; delay: number }> = [];
    const runtime = createRemoteWindowMessageRuntime({
      now: () => 110,
      setTimeoutFn: vi.fn((callback: () => void, delay: number) => {
        timers.push({ callback, delay });
        return timers.length;
      }) as any,
      clearTimeoutFn: vi.fn() as any,
    });
    const ws = makeSocket();
    const sendScroll = (streamId: string) => runtime.sendInputEvent('session-1', {
      ws,
      payload: {
        streamId,
        targetId: `${streamId}-target`,
        event: {
          kind: 'scroll',
          unit: 'pixel',
          deltaX: 0,
          deltaY: 4,
          x: 10,
          y: 20,
          normalizedX: 0.1,
          normalizedY: 0.2,
          moveCursor: false,
        },
      },
      sendSocketPayload,
    });

    sendScroll('stream-stopped');
    sendScroll('stream-kept');
    const stopRequest = runtime.stopStream('session-1', {
      ws,
      streamId: 'stream-stopped',
      purpose: 'focus',
      sendSocketPayload,
    });
    const stopCall = sendSocketPayload.mock.calls.find((call) => {
      const message = JSON.parse(call[2] as string);
      return message.type === 'remote-window-stream-stop-request';
    });
    expect(stopCall).toBeTruthy();
    const stopPayload = JSON.parse(stopCall![2] as string);
    expect(stopPayload.type).toBe('remote-window-stream-stop-request');
    const stopRequestId = stopPayload.payload.requestId;
    runtime.dispatch({
      type: 'remote-window-stream-status',
      payload: {
        requestId: stopRequestId,
        streamId: 'stream-stopped',
        purpose: 'focus',
        phase: 'stopped',
      },
    });
    await expect(stopRequest).resolves.toMatchObject({ streamId: 'stream-stopped', phase: 'stopped' });

    timers.forEach(({ callback }) => callback());

    const continuousFrames = sendSocketPayload.mock.calls
      .map((call) => JSON.parse(call[2] as string))
      .filter((message) => message.type === 'remote-window-input' && message.control?.lane === 'continuous');
    expect(continuousFrames).toHaveLength(1);
    expect(continuousFrames[0]?.payload.streamId).toBe('stream-kept');
  });

  it('keeps one reliable input in flight and retries only a retryable NACK with the same sequence', () => {
    const sendSocketPayload = vi.fn();
    const runtime = createRemoteWindowMessageRuntime({ now: () => 200 });
    const base = {
      ws: makeSocket(),
      sendSocketPayload,
    };
    runtime.sendInputEvent('session-1', {
      ...base,
      payload: {
        streamId: 'stream-drag',
        targetId: 'target-drag',
        event: {
          kind: 'pointer',
          phase: 'down',
          pointerId: 7,
          button: 'left',
          buttons: 1,
          x: 10,
          y: 20,
          normalizedX: 0.1,
          normalizedY: 0.2,
        },
      },
    });
    runtime.sendInputEvent('session-1', {
      ...base,
      payload: {
        streamId: 'stream-drag',
        targetId: 'target-drag',
        event: {
          kind: 'pointer',
          phase: 'up',
          pointerId: 7,
          button: 'left',
          buttons: 0,
          x: 30,
          y: 40,
          normalizedX: 0.3,
          normalizedY: 0.4,
        },
      },
    });

    expect(sendSocketPayload).toHaveBeenCalledTimes(1);
    const first = JSON.parse(sendSocketPayload.mock.calls[0]![2] as string);
    expect(first.control).toMatchObject({ lane: 'reliable', attempt: 1 });
    expect(first.payload.event).toMatchObject({ phase: 'down' });

    expect(runtime.dispatch({
      type: 'remote-window-input-ack',
      control: {
        version: 1,
        sequence: first.control.sequence,
        accepted: false,
        retryable: true,
        duplicate: false,
        receivedAtMs: 201,
        error: { code: 'remote_window_input_busy', message: 'busy' },
      },
      payload: { streamId: 'stream-drag', targetId: 'target-drag' },
    } as any)).toBe(true);
    expect(sendSocketPayload).toHaveBeenCalledTimes(2);
    const retry = JSON.parse(sendSocketPayload.mock.calls[1]![2] as string);
    expect(retry.control).toMatchObject({
      sequence: first.control.sequence,
      lane: 'reliable',
      attempt: 2,
    });

    runtime.dispatch({
      type: 'remote-window-input-ack',
      control: {
        version: 1,
        sequence: first.control.sequence,
        accepted: true,
        retryable: false,
        duplicate: false,
        receivedAtMs: 202,
      },
      payload: { streamId: 'stream-drag', targetId: 'target-drag' },
    } as any);
    expect(sendSocketPayload).toHaveBeenCalledTimes(3);
    const release = JSON.parse(sendSocketPayload.mock.calls[2]![2] as string);
    expect(release.payload.event).toMatchObject({ phase: 'up' });
    expect(release.control.sequence).not.toBe(first.control.sequence);
  });

  it('flushes new continuous gestures at cadence while a reliable barrier is in flight', () => {
    const sendSocketPayload = vi.fn();
    const timers: Array<{ callback: () => void; delay: number }> = [];
    const runtime = createRemoteWindowMessageRuntime({
      now: () => 210,
      setTimeoutFn: vi.fn((callback: () => void, delay: number) => {
        timers.push({ callback, delay });
        return timers.length;
      }) as any,
      clearTimeoutFn: vi.fn() as any,
    });
    const shared = { ws: makeSocket(), sendSocketPayload };
    runtime.sendInputEvent('session-1', {
      ...shared,
      payload: {
        streamId: 'stream-independent',
        targetId: 'target-independent',
        event: {
          kind: 'pointer',
          phase: 'down',
          pointerId: 1,
          button: 'left',
          buttons: 1,
          x: 10,
          y: 10,
          normalizedX: 0.1,
          normalizedY: 0.1,
        },
      },
    });
    runtime.sendInputEvent('session-1', {
      ...shared,
      payload: {
        streamId: 'stream-independent',
        targetId: 'target-independent',
        event: {
          kind: 'scroll',
          unit: 'pixel',
          deltaX: 0,
          deltaY: 12,
          x: 10,
          y: 10,
          normalizedX: 0.1,
          normalizedY: 0.1,
          moveCursor: false,
        },
      },
    });

    expect(sendSocketPayload).toHaveBeenCalledTimes(1);
    expect(sendSocketPayload.mock.calls.map((call) => JSON.parse(call[2] as string))).toEqual([
      expect.objectContaining({
        control: expect.objectContaining({ lane: 'reliable' }),
        payload: expect.objectContaining({
          event: expect.objectContaining({ kind: 'pointer', phase: 'down' }),
        }),
      }),
    ]);

    const continuousTimer = timers.find((timer) => timer.delay === REMOTE_WINDOW_INPUT_SMOOTH_FLUSH_INTERVAL_MS);
    expect(continuousTimer).toBeTruthy();
    continuousTimer!.callback();

    expect(sendSocketPayload).toHaveBeenCalledTimes(2);
    expect(sendSocketPayload.mock.calls[1]![2] as string).toEqual(expect.stringContaining('remote-window-input'));
    const sent = JSON.parse(sendSocketPayload.mock.calls[1]![2] as string);
    expect(sent).toMatchObject({
      control: { lane: 'continuous', attempt: 1 },
      payload: {
        event: {
          kind: 'scroll',
          deltaY: 12,
        },
        deliveryKind: 'sample',
      },
    });
  });

  it('retries a reliable ACK timeout once with the same sequence before advancing the barrier', () => {
    const sendSocketPayload = vi.fn();
    const timers: Array<{ callback: () => void; delay: number }> = [];
    const outcomes: RemoteWindowInputDeliveryOutcomeV1[] = [];
    const runtime = createRemoteWindowMessageRuntime({
      now: () => 250,
      setTimeoutFn: vi.fn((callback: () => void, delay: number) => {
        timers.push({ callback, delay });
        return timers.length;
      }) as any,
      clearTimeoutFn: vi.fn() as any,
    });
    runtime.subscribeInputOutcome((outcome) => {
      outcomes.push(outcome);
    });
    const shared = { ws: makeSocket(), sendSocketPayload };
    runtime.sendInputEvent('session-1', {
      ...shared,
      payload: {
        streamId: 'stream-timeout',
        targetId: 'target-timeout',
        event: {
          kind: 'click',
          pointerId: 1,
          button: 'left',
          clickCount: 1,
          x: 10,
          y: 20,
          normalizedX: 0.1,
          normalizedY: 0.2,
        },
      },
    });
    runtime.sendInputEvent('session-1', {
      ...shared,
      payload: {
        streamId: 'stream-timeout',
        targetId: 'target-timeout',
        event: { kind: 'close-window' },
      },
    });

    expect(sendSocketPayload).toHaveBeenCalledTimes(1);
    expect(timers[0]?.delay).toBe(REMOTE_WINDOW_INPUT_RELIABLE_ACK_TIMEOUT_MS);
    const first = JSON.parse(sendSocketPayload.mock.calls[0]![2] as string);
    timers[0]!.callback();
    expect(sendSocketPayload).toHaveBeenCalledTimes(2);
    const retry = JSON.parse(sendSocketPayload.mock.calls[1]![2] as string);
    expect(retry.control).toMatchObject({ sequence: first.control.sequence, attempt: 2 });

    expect(timers[1]?.delay).toBe(REMOTE_WINDOW_INPUT_RELIABLE_ACK_TIMEOUT_MS);
    timers[1]!.callback();
    expect(outcomes).toEqual([
      expect.objectContaining({
        sequence: first.control.sequence,
        status: 'failed',
        source: 'client-timeout',
        execution: 'unconfirmed',
        error: expect.objectContaining({ code: 'remote_window_input_ack_timeout' }),
      }),
    ]);
    expect(sendSocketPayload).toHaveBeenCalledTimes(3);
    const barrier = JSON.parse(sendSocketPayload.mock.calls[2]![2] as string);
    expect(barrier.payload.event.kind).toBe('close-window');
    expect(barrier.control.sequence).not.toBe(first.control.sequence);
  });

  it('retries a reliable action whose legacy deadline has passed instead of dropping it', () => {
    const sendSocketPayload = vi.fn();
    const timers: Array<{ callback: () => void; delay: number }> = [];
    const outcomes: RemoteWindowInputDeliveryOutcomeV1[] = [];
    let clockMs = 1_000;
    const runtime = createRemoteWindowMessageRuntime({
      now: () => clockMs,
      setTimeoutFn: vi.fn((callback: () => void, delay: number) => {
        timers.push({ callback, delay });
        return timers.length;
      }) as any,
      clearTimeoutFn: vi.fn() as any,
    });
    runtime.subscribeInputOutcome((outcome) => {
      outcomes.push(outcome);
    });
    runtime.sendInputEvent('session-1', {
      ws: makeSocket(),
      sendSocketPayload,
      payload: {
        streamId: 'stream-expired-retry',
        targetId: 'target-expired-retry',
        event: { kind: 'close-window' },
      },
    });

    expect(sendSocketPayload).toHaveBeenCalledTimes(1);
    const first = JSON.parse(sendSocketPayload.mock.calls[0]![2] as string);
    expect(first.payload.deadlineMs).toBeGreaterThan(first.payload.sampledAtMs);

    clockMs = first.payload.deadlineMs + 1;
    timers[0]!.callback();

    // The legacy absolute deadline is wire metadata only; it must not drop or skip a reliable action.
    expect(sendSocketPayload).toHaveBeenCalledTimes(2);
    const retry = JSON.parse(sendSocketPayload.mock.calls[1]![2] as string);
    expect(retry.control).toMatchObject({ sequence: first.control.sequence, attempt: 2 });
    expect(outcomes).toHaveLength(0);
  });

  it('coalesces pointer samples at the quality cadence', () => {
    const sendSocketPayload = vi.fn();
    const timers: Array<{ callback: () => void; delay: number }> = [];
    const runtime = createRemoteWindowMessageRuntime({
      now: () => 275,
      setTimeoutFn: vi.fn((callback: () => void, delay: number) => {
        timers.push({ callback, delay });
        return timers.length;
      }) as any,
      clearTimeoutFn: vi.fn() as any,
    });
    void runtime.requestStreamStart('session-1', {
      ws: makeSocket(),
      streamId: 'stream-quality-move',
      mediaPlan: 'single-focus',
      mediaPlanVersion: 2,
      target: makeTarget(),
      videoProfile: qualityVideoProfile,
      sendSocketPayload,
    });
    sendSocketPayload.mockClear();
    const shared = { ws: makeSocket(), sendSocketPayload };
    for (let index = 1; index <= 10; index += 1) {
      runtime.sendInputEvent('session-1', {
        ...shared,
        payload: {
          streamId: 'stream-quality-move',
          targetId: 'target-quality-move',
          event: {
            kind: 'pointer',
            phase: 'move',
            pointerId: 1,
            button: 'left',
            buttons: 1,
            x: index,
            y: index * 2,
            normalizedX: index / 100,
            normalizedY: index / 50,
          },
        },
      });
    }

    expect(timers).toHaveLength(2);
    expect(sendSocketPayload).toHaveBeenCalledTimes(0);
    timers.filter((timer) => timer.delay < 1_000).forEach((timer) => timer.callback());
    expect(sendSocketPayload).toHaveBeenCalledTimes(1);
    const sent = JSON.parse(sendSocketPayload.mock.calls[0]![2] as string);
    expect(sent.control.lane).toBe('continuous');
    expect(sent.payload.event).toMatchObject({ kind: 'pointer', phase: 'move', x: 10, y: 20 });
  });

  it('settles pending input on dispose and ignores stale timeout callbacks', () => {
    const sendSocketPayload = vi.fn();
    const timers: Array<() => void> = [];
    const outcomes: RemoteWindowInputDeliveryOutcomeV1[] = [];
    const runtime = createRemoteWindowMessageRuntime({
      now: () => 290,
      setTimeoutFn: vi.fn((callback: () => void) => {
        timers.push(callback);
        return timers.length;
      }) as any,
      clearTimeoutFn: vi.fn() as any,
    });
    runtime.subscribeInputOutcome((outcome) => {
      outcomes.push(outcome);
    });
    const shared = { ws: makeSocket(), sendSocketPayload };
    runtime.sendInputEvent('session-1', {
      ...shared,
      payload: {
        streamId: 'stream-discard',
        targetId: 'target-discard',
        event: { kind: 'focus' },
      },
    });
    runtime.sendInputEvent('session-1', {
      ...shared,
      payload: {
        streamId: 'stream-discard',
        targetId: 'target-discard',
        event: { kind: 'close-window' },
      },
    });
    runtime.dispose();
    timers.forEach((callback) => callback());
    expect(sendSocketPayload).toHaveBeenCalledTimes(1);
    expect(outcomes).toEqual([
      expect.objectContaining({
        status: 'cancelled',
        source: 'client-teardown',
        execution: 'not-dispatched',
      }),
      expect.objectContaining({
        status: 'cancelled',
        source: 'client-teardown',
        execution: 'unconfirmed',
      }),
    ]);
  });

  it('keeps continuous input independent from a reliable barrier', () => {
    const sendSocketPayload = vi.fn();
    const runtime = createRemoteWindowMessageRuntime({
      now: () => 300,
      setTimeoutFn: vi.fn(() => 1) as any,
      clearTimeoutFn: vi.fn() as any,
    });
    const shared = { ws: makeSocket(), sendSocketPayload };
    runtime.sendInputEvent('session-1', {
      ...shared,
      payload: {
        streamId: 'stream-barrier',
        targetId: 'target-barrier',
        event: {
          kind: 'scroll',
          unit: 'pixel',
          deltaX: 0,
          deltaY: 12,
          x: 10,
          y: 20,
          normalizedX: 0.1,
          normalizedY: 0.2,
        },
      },
    });
    runtime.sendInputEvent('session-1', {
      ...shared,
      payload: {
        streamId: 'stream-barrier',
        targetId: 'target-barrier',
        event: { kind: 'close-window' },
      },
    });

    expect(sendSocketPayload).toHaveBeenCalledTimes(2);
    const reliable = JSON.parse(sendSocketPayload.mock.calls[1]![2] as string);
    expect(reliable.control.lane).toBe('reliable');
    expect(reliable.payload.event.kind).toBe('close-window');
  });
});

describe('remote window input delivery outcomes', () => {
  function collectOutcomes(runtime: ReturnType<typeof createRemoteWindowMessageRuntime>) {
    const outcomes: RemoteWindowInputDeliveryOutcomeV1[] = [];
    const unsubscribe = runtime.subscribeInputOutcome((outcome) => {
      outcomes.push(outcome);
    });
    return { outcomes, unsubscribe };
  }

  it('dispatches a reliable action that waited past the legacy 8s deadline instead of dropping it', () => {
    const sendSocketPayload = vi.fn();
    let clockMs = 1_000;
    const runtime = createRemoteWindowMessageRuntime({ now: () => clockMs });
    const { outcomes } = collectOutcomes(runtime);
    const shared = { ws: makeSocket(), sendSocketPayload };

    runtime.sendInputEvent('session-1', {
      ...shared,
      payload: { streamId: 'stream-age', targetId: 'target-age', event: { kind: 'focus' } },
    });
    runtime.sendInputEvent('session-1', {
      ...shared,
      payload: {
        streamId: 'stream-age',
        targetId: 'target-age',
        event: { kind: 'key', phase: 'down', key: 'A', code: 'KeyA' },
      },
    });

    expect(sendSocketPayload).toHaveBeenCalledTimes(1);
    const first = JSON.parse(sendSocketPayload.mock.calls[0]![2] as string);
    expect(first.payload.deadlineMs).toBeGreaterThan(first.payload.sampledAtMs);

    clockMs = first.payload.deadlineMs + 60_000;

    runtime.dispatch({
      type: 'remote-window-input-ack',
      control: {
        version: 1,
        sequence: first.control.sequence,
        accepted: true,
        retryable: false,
        duplicate: false,
        receivedAtMs: clockMs,
      },
      payload: { streamId: 'stream-age', targetId: 'target-age' },
    } as any);

    expect(sendSocketPayload).toHaveBeenCalledTimes(2);
    const second = JSON.parse(sendSocketPayload.mock.calls[1]![2] as string);
    expect(second.payload.event).toMatchObject({ kind: 'key', phase: 'down', key: 'A' });
    expect(outcomes).toEqual([
      expect.objectContaining({
        sequence: first.control.sequence,
        streamId: 'stream-age',
        targetId: 'target-age',
        status: 'delivered',
        source: 'daemon-ack',
        execution: 'confirmed',
      }),
    ]);
  });

  it('settles queued cancel as not-dispatched and in-flight cancel as unconfirmed exactly once', async () => {
    const sendSocketPayload = vi.fn();
    const runtime = createRemoteWindowMessageRuntime({ now: () => 2_000 });
    const { outcomes } = collectOutcomes(runtime);
    const shared = { ws: makeSocket(), sendSocketPayload };

    const inFlightSequence = runtime.sendInputEvent('session-1', {
      ...shared,
      payload: { streamId: 'stream-cancel', targetId: 'target-cancel', event: { kind: 'focus' } },
    });
    const queuedSequence = runtime.sendInputEvent('session-1', {
      ...shared,
      payload: {
        streamId: 'stream-cancel',
        targetId: 'target-cancel',
        event: { kind: 'key', phase: 'down', key: 'B', code: 'KeyB' },
      },
    });
    expect(sendSocketPayload).toHaveBeenCalledTimes(1);

    const stopRequest = runtime.stopStream('session-1', {
      ...shared,
      streamId: 'stream-cancel',
    });

    expect(outcomes).toEqual([
      expect.objectContaining({
        sequence: queuedSequence,
        streamId: 'stream-cancel',
        targetId: 'target-cancel',
        status: 'cancelled',
        source: 'client-teardown',
        execution: 'not-dispatched',
      }),
      expect.objectContaining({
        sequence: inFlightSequence,
        streamId: 'stream-cancel',
        targetId: 'target-cancel',
        status: 'cancelled',
        source: 'client-teardown',
        execution: 'unconfirmed',
      }),
    ]);

    // Late/duplicate ACK for an already-settled sequence must not produce a second outcome.
    runtime.dispatch({
      type: 'remote-window-input-ack',
      control: {
        version: 1,
        sequence: queuedSequence,
        accepted: true,
        retryable: false,
        duplicate: true,
        receivedAtMs: 2_001,
      },
      payload: { streamId: 'stream-cancel', targetId: 'target-cancel' },
    } as any);
    expect(outcomes).toHaveLength(2);

    const stopMessage = sendSocketPayload.mock.calls
      .map((call) => JSON.parse(call[2] as string))
      .find((message) => message.type === 'remote-window-stream-stop-request');
    runtime.dispatch({
      type: 'remote-window-stream-status',
      payload: {
        requestId: stopMessage.payload.requestId,
        streamId: 'stream-cancel',
        phase: 'stopped',
      },
    } as any);
    await expect(stopRequest).resolves.toMatchObject({ streamId: 'stream-cancel', phase: 'stopped' });
  });

  it('settles a synchronous send failure as failed client-send unconfirmed', () => {
    const sendSocketPayload = vi.fn(() => {
      throw new Error('socket boom');
    });
    const runtime = createRemoteWindowMessageRuntime({ now: () => 3_000 });
    const { outcomes } = collectOutcomes(runtime);

    expect(() => runtime.sendInputEvent('session-1', {
      ws: makeSocket(),
      sendSocketPayload,
      payload: { streamId: 'stream-send', targetId: 'target-send', event: { kind: 'focus' } },
    })).toThrow('socket boom');

    expect(outcomes).toEqual([
      expect.objectContaining({
        streamId: 'stream-send',
        targetId: 'target-send',
        status: 'failed',
        source: 'client-send',
        execution: 'unconfirmed',
        error: expect.objectContaining({ code: 'remote_window_input_send_failed' }),
      }),
    ]);
  });

  it('settles failed client-timeout unconfirmed when ACK retries are exhausted', () => {
    const sendSocketPayload = vi.fn();
    const timers: Array<{ callback: () => void; delay: number }> = [];
    const runtime = createRemoteWindowMessageRuntime({
      now: () => 4_000,
      setTimeoutFn: vi.fn((callback: () => void, delay: number) => {
        timers.push({ callback, delay });
        return timers.length;
      }) as any,
      clearTimeoutFn: vi.fn() as any,
    });
    const { outcomes } = collectOutcomes(runtime);

    const sequence = runtime.sendInputEvent('session-1', {
      ws: makeSocket(),
      sendSocketPayload,
      payload: { streamId: 'stream-timeout', targetId: 'target-timeout', event: { kind: 'focus' } },
    });

    expect(timers[0]?.delay).toBe(REMOTE_WINDOW_INPUT_RELIABLE_ACK_TIMEOUT_MS);
    timers[0]!.callback();
    expect(sendSocketPayload).toHaveBeenCalledTimes(2);
    expect(timers[1]?.delay).toBe(REMOTE_WINDOW_INPUT_RELIABLE_ACK_TIMEOUT_MS);
    timers[1]!.callback();

    expect(sendSocketPayload).toHaveBeenCalledTimes(2);
    expect(outcomes).toEqual([
      expect.objectContaining({
        sequence,
        status: 'failed',
        source: 'client-timeout',
        execution: 'unconfirmed',
        error: expect.objectContaining({ code: 'remote_window_input_ack_timeout' }),
      }),
    ]);
  });

  it('does not revive or resend settled input when the stop request fails', async () => {
    const sentTypes: string[] = [];
    const sendSocketPayload = vi.fn((_sessionId: string, _ws: unknown, data: string | ArrayBuffer) => {
      const message = JSON.parse(data as string);
      sentTypes.push(message.type);
      if (message.type === 'remote-window-stream-stop-request') {
        throw new Error('stop send failed');
      }
    });
    const runtime = createRemoteWindowMessageRuntime({ now: () => 5_000 });
    const { outcomes } = collectOutcomes(runtime);
    const shared = { ws: makeSocket(), sendSocketPayload };

    runtime.sendInputEvent('session-1', {
      ...shared,
      payload: { streamId: 'stream-stopfail', targetId: 'target-stopfail', event: { kind: 'focus' } },
    });
    runtime.sendInputEvent('session-1', {
      ...shared,
      payload: {
        streamId: 'stream-stopfail',
        targetId: 'target-stopfail',
        event: { kind: 'key', phase: 'down', key: 'C', code: 'KeyC' },
      },
    });

    const stopRequest = runtime.stopStream('session-1', { ...shared, streamId: 'stream-stopfail' });
    await expect(stopRequest).rejects.toThrow('stop send failed');

    expect(outcomes).toEqual([
      expect.objectContaining({ status: 'cancelled', source: 'client-teardown', execution: 'not-dispatched' }),
      expect.objectContaining({ status: 'cancelled', source: 'client-teardown', execution: 'unconfirmed' }),
    ]);
    expect(sentTypes.filter((type) => type === 'remote-window-input')).toHaveLength(1);
  });

  it('settles each pending input before clearing outcome subscribers on dispose', () => {
    const sendSocketPayload = vi.fn();
    const runtime = createRemoteWindowMessageRuntime({ now: () => 6_000 });
    const { outcomes } = collectOutcomes(runtime);
    const shared = { ws: makeSocket(), sendSocketPayload };

    runtime.sendInputEvent('session-1', {
      ...shared,
      payload: { streamId: 'stream-dispose', targetId: 'target-dispose', event: { kind: 'focus' } },
    });
    const queuedSequence = runtime.sendInputEvent('session-1', {
      ...shared,
      payload: {
        streamId: 'stream-dispose',
        targetId: 'target-dispose',
        event: { kind: 'key', phase: 'down', key: 'D', code: 'KeyD' },
      },
    });

    runtime.dispose('provider disposed');

    expect(outcomes).toEqual([
      expect.objectContaining({
        sequence: queuedSequence,
        status: 'cancelled',
        source: 'client-teardown',
        execution: 'not-dispatched',
      }),
      expect.objectContaining({
        status: 'cancelled',
        source: 'client-teardown',
        execution: 'unconfirmed',
      }),
    ]);

    runtime.dispatch({
      type: 'remote-window-input-ack',
      control: {
        version: 1,
        sequence: queuedSequence,
        accepted: true,
        retryable: false,
        duplicate: true,
        receivedAtMs: 6_001,
      },
      payload: { streamId: 'stream-dispose', targetId: 'target-dispose' },
    } as any);
    expect(outcomes).toHaveLength(2);
  });

  it('routes outcome listener errors through the typed listener-error callback without changing the settled result', () => {
    const listenerErrors: Array<{ phase: string; error: unknown }> = [];
    const sendSocketPayload = vi.fn();
    const runtime = createRemoteWindowMessageRuntime({
      now: () => 7_000,
      onListenerError: (phase, error) => {
        listenerErrors.push({ phase, error });
      },
    });
    const received: RemoteWindowInputDeliveryOutcomeV1[] = [];
    runtime.subscribeInputOutcome(() => {
      throw new Error('outcome listener boom');
    });
    runtime.subscribeInputOutcome((outcome) => {
      received.push(outcome);
    });

    runtime.sendInputEvent('session-1', {
      ws: makeSocket(),
      sendSocketPayload,
      payload: { streamId: 'stream-listener', targetId: 'target-listener', event: { kind: 'focus' } },
    });
    const sent = JSON.parse(sendSocketPayload.mock.calls[0]![2] as string);
    runtime.dispatch({
      type: 'remote-window-input-ack',
      control: {
        version: 1,
        sequence: sent.control.sequence,
        accepted: true,
        retryable: false,
        duplicate: false,
        receivedAtMs: 7_001,
      },
      payload: { streamId: 'stream-listener', targetId: 'target-listener' },
    } as any);

    expect(listenerErrors).toEqual([
      expect.objectContaining({ phase: 'input-outcome' }),
    ]);
    expect(received).toEqual([
      expect.objectContaining({
        status: 'delivered',
        source: 'daemon-ack',
        execution: 'confirmed',
      }),
    ]);
  });

  it.each(['remote_window_input_stream_missing', 'remote_window_input_permission_denied'])('maps %s to not-dispatched and other NACKs to unconfirmed', (code) => {
    const sendSocketPayload = vi.fn();
    const runtime = createRemoteWindowMessageRuntime({ now: () => 8_000 });
    const { outcomes } = collectOutcomes(runtime);
    const shared = { ws: makeSocket(), sendSocketPayload };

    runtime.sendInputEvent('session-1', {
      ...shared,
      payload: { streamId: 'stream-nack', targetId: 'target-nack', event: { kind: 'focus' } },
    });
    const first = JSON.parse(sendSocketPayload.mock.calls[0]![2] as string);
    runtime.dispatch({
      type: 'remote-window-input-ack',
      control: {
        version: 1,
        sequence: first.control.sequence,
        accepted: false,
        retryable: false,
        duplicate: false,
        receivedAtMs: 8_001,
        error: { code, message: 'rejected before dispatch' },
      },
      payload: { streamId: 'stream-nack', targetId: 'target-nack' },
    } as any);

    runtime.sendInputEvent('session-1', {
      ...shared,
      payload: {
        streamId: 'stream-nack',
        targetId: 'target-nack',
        event: { kind: 'key', phase: 'down', key: 'E', code: 'KeyE' },
      },
    });
    const second = JSON.parse(sendSocketPayload.mock.calls[1]![2] as string);
    runtime.dispatch({
      type: 'remote-window-input-ack',
      control: {
        version: 1,
        sequence: second.control.sequence,
        accepted: false,
        retryable: false,
        duplicate: false,
        receivedAtMs: 8_002,
        error: { code: 'remote_window_input_failed', message: 'helper failed' },
      },
      payload: { streamId: 'stream-nack', targetId: 'target-nack' },
    } as any);

    expect(outcomes).toEqual([
      expect.objectContaining({
        status: 'failed',
        source: 'daemon-ack',
        execution: 'not-dispatched',
        error: { code, message: 'rejected before dispatch' },
      }),
      expect.objectContaining({
        status: 'failed',
        source: 'daemon-ack',
        execution: 'unconfirmed',
        error: expect.objectContaining({ code: 'remote_window_input_failed' }),
      }),
    ]);
  });

  it('settles reliable input for a torn-down transport as cancelled client-teardown', () => {
    const sendSocketPayload = vi.fn();
    const runtime = createRemoteWindowMessageRuntime({ now: () => 9_000 });
    const { outcomes } = collectOutcomes(runtime);
    const shared = { ws: makeSocket(), sendSocketPayload };

    runtime.sendInputEvent('session-1', {
      ...shared,
      payload: { streamId: 'stream-teardown', targetId: 'target-teardown', event: { kind: 'focus' } },
    });
    const queuedSequence = runtime.sendInputEvent('session-1', {
      ...shared,
      payload: {
        streamId: 'stream-teardown',
        targetId: 'target-teardown',
        event: { kind: 'key', phase: 'down', key: 'F', code: 'KeyF' },
      },
    });

    runtime.teardownTransport('session-1', 'transport closed');

    expect(outcomes).toEqual([
      expect.objectContaining({
        sequence: queuedSequence,
        status: 'cancelled',
        source: 'client-teardown',
        execution: 'not-dispatched',
      }),
      expect.objectContaining({
        status: 'cancelled',
        source: 'client-teardown',
        execution: 'unconfirmed',
      }),
    ]);
  });

  it('rejects session-scoped in-flight RPCs on teardownTransport without affecting other sessions', async () => {
    const sendSocketPayload = vi.fn();
    const clearTimeoutFn = vi.fn();
    const runtime = createRemoteWindowMessageRuntime({
      now: () => 10_000,
      setTimeoutFn: vi.fn(() => 42) as any,
      clearTimeoutFn: clearTimeoutFn as any,
    });
    const shared = { ws: makeSocket(), sendSocketPayload };

    const targetsS1 = runtime.requestTargets('session-1', { ...shared });
    const startS1 = runtime.requestStreamStart('session-1', {
      ...shared,
      streamId: 'stream-1',
      target: {
        streamTargetId: 'target-1',
        kind: 'window',
        title: 'App',
        ownerName: 'App',
        bounds: { x: 0, y: 0, width: 800, height: 600 },
        displayScale: 1,
        capabilities: { resize: true, input: true, close: true },
      } as any,
      mediaPlan: { video: true, audio: false } as any,
      mediaPlanVersion: 2,
      videoProfile: 'balanced' as any,
    });
    const stopS1 = runtime.stopStream('session-1', { ...shared, streamId: 'stream-1' });
    const closeS1 = runtime.requestStreamClose('session-1', {
      ...shared,
      streamId: 'stream-1',
      targetId: 'target-1',
    });
    const qualityS1 = runtime.sendStreamQuality('session-1', {
      ...shared,
      payload: {
        streamId: 'stream-1',
        targetId: 'target-1',
        streamGroupId: 'grp-1',
        revision: 1,
        videoProfile: 'balanced' as any,
      } as any,
    });
    const uaS1 = runtime.sendBrowserUserAgent('session-1', {
      ...shared,
      target: { streamTargetId: 'target-1' } as any,
      userAgent: 'mobile' as any,
    });

    let targetsS2Settled = false;
    const targetsS2 = runtime.requestTargets('session-2', { ...shared }).then(
      () => {
        targetsS2Settled = true;
      },
      () => {
        targetsS2Settled = true;
      },
    );

    runtime.teardownTransport('session-1', 'ws disconnected');

    await expect(targetsS1).rejects.toThrow('ws disconnected');
    await expect(startS1).rejects.toThrow('ws disconnected');
    await expect(stopS1).rejects.toThrow('ws disconnected');
    await expect(closeS1).rejects.toThrow('ws disconnected');
    await expect(qualityS1).rejects.toThrow('ws disconnected');
    await expect(uaS1).rejects.toThrow('ws disconnected');
    expect(clearTimeoutFn).toHaveBeenCalledTimes(6);
    expect(targetsS2Settled).toBe(false);
    runtime.teardownTransport('session-2', 'cleanup');
    await targetsS2;
  });

  it('pipelines consecutive key events on the same scope while keeping barriers serialized', () => {
    const sendSocketPayload = vi.fn();
    const runtime = createRemoteWindowMessageRuntime({ now: () => 500 });
    const shared = { ws: makeSocket(), sendSocketPayload };

    const seq1 = runtime.sendInputEvent('session-1', {
      ...shared,
      payload: {
        streamId: 'stream-key',
        targetId: 'target-key',
        event: { kind: 'key', phase: 'down', key: 'a', code: 'KeyA' },
      },
    });
    const seq2 = runtime.sendInputEvent('session-1', {
      ...shared,
      payload: {
        streamId: 'stream-key',
        targetId: 'target-key',
        event: { kind: 'key', phase: 'up', key: 'a', code: 'KeyA' },
      },
    });
    const seq3 = runtime.sendInputEvent('session-1', {
      ...shared,
      payload: {
        streamId: 'stream-key',
        targetId: 'target-key',
        event: { kind: 'key', phase: 'down', key: 'b', code: 'KeyB' },
      },
    });
    // All 3 key events dispatch immediately without waiting for each ACK.
    expect(sendSocketPayload).toHaveBeenCalledTimes(3);

    // Barrier event (pointer down) must wait until in-flight key events drain.
    runtime.sendInputEvent('session-1', {
      ...shared,
      payload: {
        streamId: 'stream-key',
        targetId: 'target-key',
        event: {
          kind: 'pointer',
          phase: 'down',
          pointerId: 1,
          button: 'left',
          buttons: 1,
          x: 10,
          y: 20,
          normalizedX: 0.1,
          normalizedY: 0.2,
        },
      },
    });
    expect(sendSocketPayload).toHaveBeenCalledTimes(3);

    for (const seq of [seq1, seq2, seq3]) {
      runtime.dispatch({
        type: 'remote-window-input-ack',
        control: {
          version: 1,
          sequence: seq,
          accepted: true,
          retryable: false,
          duplicate: false,
          receivedAtMs: 501,
        },
        payload: { streamId: 'stream-key', targetId: 'target-key' },
      } as any);
    }
    expect(sendSocketPayload).toHaveBeenCalledTimes(4);
    expect(JSON.parse(sendSocketPayload.mock.calls[3]![2] as string).payload.event.kind).toBe('pointer');
  });

  it('pipelines consecutive text events on the same scope without waiting for prior input-ack', () => {
    const sendSocketPayload = vi.fn();
    const runtime = createRemoteWindowMessageRuntime({ now: () => 900 });
    const shared = { ws: makeSocket(), sendSocketPayload };

    const seq1 = runtime.sendInputEvent('session-1', {
      ...shared,
      payload: {
        streamId: 'stream-text',
        targetId: 'target-text',
        event: { kind: 'text', text: '你好' } as any,
      },
    });
    const seq2 = runtime.sendInputEvent('session-1', {
      ...shared,
      payload: {
        streamId: 'stream-text',
        targetId: 'target-text',
        event: { kind: 'text', text: '世界' } as any,
      },
    });
    const seq3 = runtime.sendInputEvent('session-1', {
      ...shared,
      payload: {
        streamId: 'stream-text',
        targetId: 'target-text',
        event: { kind: 'key', phase: 'down', key: 'Enter', code: 'Enter' },
      },
    });
    expect(sendSocketPayload).toHaveBeenCalledTimes(3);

    for (const seq of [seq1, seq2, seq3]) {
      runtime.dispatch({
        type: 'remote-window-input-ack',
        control: {
          version: 1,
          sequence: seq,
          accepted: true,
          retryable: false,
          duplicate: false,
          receivedAtMs: 901,
        },
        payload: { streamId: 'stream-text', targetId: 'target-text' },
      } as any);
    }
    expect(sendSocketPayload).toHaveBeenCalledTimes(3);
  });

  it('sends remote-window input via DataChannel fast path when open and falls back to control WS when unavailable', () => {
    const sendSocketPayload = vi.fn();
    const sendDataChannelInput = vi.fn()
      .mockReturnValueOnce(true)
      .mockReturnValueOnce(false);
    const runtime = createRemoteWindowMessageRuntime({ now: () => 1000 });
    const shared = { ws: makeSocket(), sendSocketPayload, sendDataChannelInput };

    const seq1 = runtime.sendInputEvent('session-1', {
      ...shared,
      payload: {
        streamId: 'stream-dc',
        targetId: 'target-dc',
        event: { kind: 'text', text: '快' } as any,
      },
    });
    expect(sendDataChannelInput).toHaveBeenCalledTimes(1);
    expect(sendDataChannelInput).toHaveBeenLastCalledWith(
      'stream-dc',
      expect.objectContaining({
        type: 'remote-window-input',
        control: expect.objectContaining({ sequence: seq1, lane: 'reliable' }),
      }),
      'reliable',
    );
    expect(sendSocketPayload).not.toHaveBeenCalled();

    runtime.sendInputEvent('session-1', {
      ...shared,
      payload: {
        streamId: 'stream-dc',
        targetId: 'target-dc',
        event: { kind: 'text', text: '回退' } as any,
      },
    });
    expect(sendDataChannelInput).toHaveBeenCalledTimes(2);
    expect(sendSocketPayload).toHaveBeenCalledTimes(1);
  });
});
