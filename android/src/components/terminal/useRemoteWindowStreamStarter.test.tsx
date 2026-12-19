// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { applyRemoteWindowStreamEvent, createInitialRemoteWindowStreamMemory } from '@zterm/shared';
import { useState } from 'react';
import { useRemoteWindowStreamStarter, type UseRemoteWindowStreamStarterOptions } from './useRemoteWindowStreamStarter';
import { useRemoteWindowSelectionAdmission } from './useRemoteWindowSelectionAdmission';
import { resolveUnifiedStreamCanvasProfile } from './remote-window-canvas-profile';
import { writeStoredNetworkPolicy } from '../../lib/mobile-ui';
import type { RemoteWindowOverlayState } from '../../lib/remote-window-overlay-runtime';
import type { RemoteWindowStreamTargetManifest, RemoteWindowStreamTargetsResponsePayload } from '../../lib/types';

const target: RemoteWindowStreamTargetManifest = {
  streamTargetId: 'target',
  videoTarget: { kind: 'app-window', appBundleId: 'com.apple.TextEdit', pid: 123, windowId: 'window', title: 'test', windowBoundsTopLeftPx: { x: 0, y: 0, width: 800, height: 600 }, cropRectTopLeftPx: { x: 0, y: 0, width: 800, height: 600 } },
  inputTarget: { kind: 'app-window' }, streamMode: 'interactive', focusPolicy: 'bring-to-focus', inputRoute: 'os-event',
  capture: { source: 'ScreenCaptureKit', coordinateSpace: 'macos-top-left-px', scale: 1, createdAt: '2026-12-12' },
};

function harness(
  initial: RemoteWindowOverlayState,
  overrides: { resolutionScale?: 'native' | '2160p' | '1080p' | '720p' | 'half' } = {},
) {
  const ref = <T,>(current: T) => ({ current });
  const effects = Object.fromEntries([
    'stopStream', 'invalidatePlayback', 'restoreRetainedReceiverPlayback', 'updateReceiverVideoVisibility',
    'resetCatalog', 'resetQualityApplyState', 'resetScreenshot', 'resetFullscreenViewport', 'setAppSwitchOpen',
    'setFloatingOffset', 'setFloatingOverlayWidthPx', 'setFullscreenDisplayMode', 'setReceiverMediaStream',
    'setOverviewMediaStream', 'setPlaybackBindingsByLane', 'setReceiverDecodedCommit', 'setReceiverFrameSize',
    'setReceiverStartupTelemetry', 'setStreamCapability', 'setCanvasLayout',
  ].map((key) => [key, vi.fn()]));
  const startStream = vi.fn().mockResolvedValue({ streamId: 'committed' });
  const requestFreshTargets = vi.fn().mockResolvedValue({ requestId: 'fresh', targets: [target] });
  const options = {
    ...effects, activeSessionId: 'session', embedded: false, embeddedFullscreen: false, browserPickerOpen: false,
    quickBarExpanded: false, bottomDockOcclusionPx: 0, baseSurfaceSize: { width: 412, height: 800 },
    networkQuality: null, qualitySettings: { preference: 'smooth', maxBitrateCapMbps: null, maxFrameRateFps: 30 },
    resolutionScale: overrides.resolutionScale ?? 'half', bitrateTier: 'smooth', fontScalePresetRef: ref('medium'),
    handoffVideoVisibilityRef: ref(null), videoHasPlayedRef: ref(false), activeStreamIdRef: ref('old'),
    activeCanvasStreamIdRef: ref(null), activeFocusStreamIdRef: ref(null), pendingFocusStreamIdRef: ref(null),
    streamRequestEpochRef: ref(1), handoffEpochRef: ref(0), activeHandoffRef: ref(null),
    handoffPreviousInvalidatedRef: ref(null), ephemeralRecoverySmoothRef: ref(false), collectStreamStatsRef: ref(null),
    readMediaActivityRef: ref(null),
    setPlayoutPresetRef: ref(null), startStream,
  } as unknown as Omit<UseRemoteWindowStreamStarterOptions, 'state' | 'setState'>;
  const hook = renderHook(() => {
    const [state, setState] = useState(initial);
    const start = useRemoteWindowStreamStarter({ ...options, state, setState });
    const select = useRemoteWindowSelectionAdmission({
      activeSessionId: options.activeSessionId, state, setState, requestFreshTargets,
      streamEnabled: true, streamRequestEpochRef: options.streamRequestEpochRef,
      onAdmitted: (selected, targets, epoch, intent) => start(selected, targets, epoch, false, intent === 'direct-launch'),
    });
    return { state, start, select };
  });
  return { ...hook, effects, startStream, options, requestFreshTargets };
}

function locked(state: 'IDLE' | 'CLEANUP_PENDING' | 'OCCUPIED'): RemoteWindowOverlayState {
  let memory = createInitialRemoteWindowStreamMemory(0);
  if (state !== 'IDLE') {
    memory = applyRemoteWindowStreamEvent(memory, { type: 'START_STREAM', targetId: 'target', streamId: 'old' }, { nowMs: 0, hasTarget: true }).memory;
    memory = applyRemoteWindowStreamEvent(memory, state === 'OCCUPIED' ? { type: 'STREAM_OCCUPIED' } : { type: 'STOP_REQUESTED', awaitCleanup: true }, { nowMs: 0, hasTarget: true }).memory;
  }
  return { phase: 'targetLocked', requestEpoch: 1, target, targets: [target], mode: 'fullscreen', streamStarted: false, streamStatus: state === 'OCCUPIED' ? 'error' : 'idle', streamId: 'old', errors: [], streamFsm: memory };
}

afterEach(() => { cleanup(); vi.useRealTimers(); localStorage.clear(); });
describe('remote window start admission', () => {
  it.each([
    ['auto', null, 33_000_000, 60, 'good'],
    ['auto', { downlinkMbps: 1 }, 1_000_000, 15, 'good'],
    ['auto', { downlinkMbps: 3 }, 2_500_000, 30, 'smooth'],
    ['weak-net-stable', { downlinkMbps: 30 }, 2_500_000, 15, 'good'],
  ] as const)('budgets four native windows together under %s, network %j', async (policy, network, bps, fps, tier) => {
    const { result, options, rerender, startStream } = harness(locked('IDLE'), { resolutionScale: 'half' });
    const windows = ['a', 'b', 'c', 'd'].map(windowId => ({
      ...target, streamTargetId: windowId, sourcePixelWidth: 1920, sourcePixelHeight: 1080,
      videoTarget: { ...target.videoTarget, windowId, cropRectTopLeftPx: { x: 0, y: 0, width: 960, height: 540 } },
    }));
    writeStoredNetworkPolicy(policy);
    options.workspaceAtlasTargets = windows;
    options.workspaceAtlasTargetIds = windows.map(item => item.streamTargetId);
    options.bitrateTier = tier;
    options.networkQuality = network;
    rerender();
    await act(async () => { result.current.start(windows[0], windows, 1); });
    expect(startStream.mock.calls[0][3].videoProfile).toMatchObject({
      maxCaptureWidth: 1920, maxCaptureHeight: 1080, maxBitrateBps: bps, maxFrameRateFps: fps,
    });
  });

  it.each([true, false])('limits an independent workspace receiver to its own window: workspace=%s', async workspace => {
    const { result, startStream, options, rerender } = harness(locked('IDLE'));
    const sibling = { ...target, streamTargetId: 'sibling', videoTarget: { ...target.videoTarget, windowId: '123' } };
    options.updateFocus = vi.fn();
    if (workspace) options.workspaceSlotId = 'tab/pane';
    rerender();
    await act(async () => { result.current.start(target, [target, sibling], 1); });
    expect(startStream).toHaveBeenCalledTimes(1);
    const selected = startStream.mock.calls[0]![1] as RemoteWindowStreamTargetManifest;
    expect(selected.streamTargetId).toBe(target.streamTargetId);
    expect(selected.compositeWindows?.map(item => item.windowId)).toEqual(workspace ? undefined : ['123']);
  });

  it.each([
    [900, 1000],
    [640, 480],
  ])('requests native capture pixels for a %sx%s target without upscaling', async (width, height) => {
    const sourceTarget = {
      ...target,
      videoTarget: {
        ...target.videoTarget,
        windowBoundsTopLeftPx: { x: 0, y: 0, width, height },
        cropRectTopLeftPx: { x: 0, y: 0, width, height },
      },
    } satisfies RemoteWindowStreamTargetManifest;
    const { result, startStream } = harness(locked('IDLE'), { resolutionScale: 'native' });
    await act(async () => { result.current.start(sourceTarget, [sourceTarget], 1); });
    expect(startStream.mock.calls[0][3].videoProfile).toMatchObject({
      maxCaptureWidth: width,
      maxCaptureHeight: height,
    });
  });

  it('keeps unified canvas sizing for a non-native resolution selection', async () => {
    const { result, startStream } = harness(locked('IDLE'), { resolutionScale: 'half' });
    await act(async () => { result.current.start(target, [target], 1); });
    const unifiedCanvas = resolveUnifiedStreamCanvasProfile({
      viewportWidthCss: 412,
      viewportHeightCss: 800,
      preset: 'medium',
      displayBounds: null,
    });
    expect(startStream.mock.calls[0][3].videoProfile).toMatchObject({
      maxCaptureWidth: unifiedCanvas.canvasWidth,
      maxCaptureHeight: unifiedCanvas.canvasHeight,
    });
  });

  it('passes retry intent to the admission owner without advancing its epoch in the controller', () => {
    const controllerSource = readFileSync(resolve(process.cwd(), 'src/components/terminal/RemoteWindowOverlayController.tsx'), 'utf8');
    expect(controllerSource).toContain('startSelectedTargetRef.current?.(target, targets, streamRequestEpochRef.current);');
    expect(controllerSource).not.toContain('startSelectedTargetRef.current?.(target, targets, ++streamRequestEpochRef.current);');
    expect(controllerSource).toContain("requestSelectedTarget(state.target, state.targets, streamRequestEpochRef.current, 'takeover');");
    expect(controllerSource).not.toContain("requestSelectedTarget(state.target, state.targets, ++streamRequestEpochRef.current, 'takeover');");
  });

  it.each([
    ['missing', true], ['refused', true], ['refresh-error', true],
    ['missing', false], ['refused', false], ['refresh-error', false],
  ] as const)(
    'settles the admitted A start after selecting a %s B (A succeeds: %s)',
    async (outcome, succeeds) => {
      const { result, startStream, options, effects, requestFreshTargets } = harness(locked('IDLE'));
      const nextTarget = { ...target, streamTargetId: 'B', videoTarget: { ...target.videoTarget, pid: 234, appBundleId: 'com.example.B' } };
      let resolveStart!: (value: { streamId: string }) => void;
      let rejectStart!: (error: Error) => void;
      startStream.mockImplementationOnce(() => new Promise((resolve, reject) => { resolveStart = resolve; rejectStart = reject; }));
      await act(async () => { result.current.select(target); });
      expect(result.current.state).toMatchObject({ target: { streamTargetId: 'target' }, streamStatus: 'starting', streamFsm: { state: 'CONNECTING' } });
      const executionEpoch = options.streamRequestEpochRef.current;
      const pendingStreamId = options.pendingFocusStreamIdRef.current;
      for (const effect of Object.values(effects)) effect.mockClear();
      if (outcome === 'refresh-error') requestFreshTargets.mockRejectedValueOnce(new Error('catalog unavailable'));
      else requestFreshTargets.mockResolvedValueOnce({ requestId: 'B', targets: outcome === 'missing' ? [target] : [target, nextTarget] } satisfies RemoteWindowStreamTargetsResponsePayload);
      await act(async () => { result.current.select(nextTarget); });
      expect(options.pendingFocusStreamIdRef.current).toBe(pendingStreamId);
      expect(startStream).toHaveBeenCalledTimes(1);
      for (const effect of Object.values(effects)) expect(effect).not.toHaveBeenCalled();
      await act(async () => {
        if (succeeds) resolveStart({ streamId: 'A-committed' });
        else rejectStart(new Error('A failed'));
      });
      expect(result.current.state).toMatchObject(succeeds
        ? { target: { streamTargetId: 'target' }, streamId: 'A-committed', streamStatus: 'awaiting-first-data', streamFsm: { state: 'AWAITING_FIRST_FRAME', streamId: 'A-committed' } }
        : { target: { streamTargetId: 'target' }, streamStatus: 'error', streamErrorMessage: 'A failed', streamFsm: { state: 'ERROR' } });
      expect(options.streamRequestEpochRef.current).toBe(executionEpoch);
      expect(options.pendingFocusStreamIdRef.current).toBeNull();
      if (succeeds) expect(options.activeStreamIdRef.current).toBe('A-committed');
      expect(effects.stopStream).not.toHaveBeenCalled();
    },
  );

  it.each(['CLEANUP_PENDING', 'OCCUPIED'] as const)('rejects %s before any effects and preserves the projection', (state) => {
    const initial = locked(state);
    const { result, effects, startStream } = harness(initial);
    let response: unknown;
    act(() => { response = result.current.start(target, [target], 1); });
    expect(response).toEqual({ refusedReason: `START_STREAM invalid in ${state}` });
    expect(result.current.state).toBe(initial);
    expect(startStream).not.toHaveBeenCalled();
    for (const effect of Object.values(effects)) expect(effect).not.toHaveBeenCalled();
  });

  it('starts once for an explicit takeover and passes its intent to the transport', async () => {
    const { result, startStream } = harness(locked('OCCUPIED'));
    await act(async () => { result.current.start(target, [target], 1, true); });
    expect(startStream).toHaveBeenCalledTimes(1);
    expect(startStream.mock.calls[0][3]).toMatchObject({ takeover: true });
    expect(result.current.state).toMatchObject({ streamId: 'committed', streamFsm: { streamId: 'committed', state: 'AWAITING_FIRST_FRAME' } });
  });

  it('starts an ordinary idle stream once and commits the returned stream identity', async () => {
    const { result, startStream } = harness(locked('IDLE'));
    await act(async () => { result.current.start(target, [target], 1); });
    expect(startStream).toHaveBeenCalledTimes(1);
    expect(startStream.mock.calls[0][3].takeover).toBeUndefined();
    expect(result.current.state).toMatchObject({ streamId: 'committed', streamStatus: 'awaiting-first-data', streamFsm: { streamId: 'committed', state: 'AWAITING_FIRST_FRAME' } });
  });

  it('forwards the committed receiver media activity reader to playback health observation', async () => {
    const readMediaActivity = vi.fn(async () => null);
    const { result, startStream, options } = harness(locked('IDLE'));
    startStream.mockResolvedValue({ streamId: 'committed', readMediaActivity });

    await act(async () => { result.current.start(target, [target], 1); });

    expect(options.readMediaActivityRef?.current).toBe(readMediaActivity);
  });

  it('consumes explicit takeover once even before React commits the new projection', async () => {
    const { result, startStream } = harness(locked('OCCUPIED'));
    await act(async () => {
      result.current.start(target, [target], 1, true);
      expect(result.current.start(target, [target], 1, true)).toEqual({ refusedReason: 'START_STREAM invalid in CONNECTING' });
    });
    expect(startStream).toHaveBeenCalledTimes(1);
  });

  it('keeps an admitted start current when an overlapping duplicate is refused', async () => {
    const { result, startStream, options } = harness(locked('IDLE'));
    let resolveStart!: (value: { streamId: string }) => void;
    startStream.mockImplementationOnce(() => new Promise((resolve) => { resolveStart = resolve; }));
    act(() => {
      result.current.start(target, [target], options.streamRequestEpochRef.current);
      expect(result.current.start(target, [target], options.streamRequestEpochRef.current)).toEqual({
        refusedReason: 'START_STREAM invalid in CONNECTING',
      });
    });
    const admittedEpoch = options.streamRequestEpochRef.current;
    expect(admittedEpoch).toBe(2);
    await act(async () => { resolveStart({ streamId: 'admitted' }); });
    expect(options.streamRequestEpochRef.current).toBe(admittedEpoch);
    expect(result.current.state).toMatchObject({
      streamId: 'admitted', streamStatus: 'awaiting-first-data', streamFsm: { state: 'AWAITING_FIRST_FRAME' },
    });
    expect(startStream).toHaveBeenCalledTimes(1);
  });

  it.each([[false, false], [true, false], [true, true]])('waits for the target frame with previous video %s and sibling %s', async (visible, sibling) => {
    const initial = locked('IDLE');
    if (initial.phase !== 'targetLocked') throw new Error('expected locked');
    const memory = applyRemoteWindowStreamEvent(initial.streamFsm!, { type: 'START_STREAM', targetId: 'target', streamId: 'old' }, { nowMs: 0, hasTarget: true }).memory;
    const streaming = applyRemoteWindowStreamEvent(memory, { type: 'FIRST_FRAME_RENDERED' }, { nowMs: 0, hasTarget: true }).memory;
    const { result, startStream, effects, options, rerender } = harness({ ...initial, streamStarted: true, streamStatus: 'streaming', streamFsm: streaming });
    options.updateFocus = vi.fn();
    options.videoHasPlayedRef.current = visible;
    rerender();
    const nextTarget = { ...target, streamTargetId: 'next', videoTarget: { ...target.videoTarget, windowId: 'next',
      pid: sibling ? 123 : 234, appBundleId: sibling ? 'com.apple.TextEdit' : 'com.example.Other' } };
    await act(async () => { result.current.start(nextTarget, [target, nextTarget], 1); });
    expect(startStream).toHaveBeenCalledTimes(1);
    expect(result.current.state).toMatchObject({ target: { streamTargetId: 'next' }, streamId: 'committed', streamHandoff: null, streamFsm: { state: 'AWAITING_FIRST_FRAME', streamId: 'committed' } });
    expect(effects.stopStream).toHaveBeenCalledWith('session', 'old');
  });

  it.each([false, true])('retains the receiver identity during a failed switch until invalidated=%s', async invalidated => {
    const initial = locked('IDLE');
    if (initial.phase !== 'targetLocked') throw new Error('expected locked');
    const { result, startStream, effects, options } = harness({
      ...initial, streamStarted: true, streamStatus: 'streaming', streamFsm: undefined,
    });
    const next = { ...target, streamTargetId: 'chatgpt' };
    options.videoHasPlayedRef.current = true;
    let reject!: (error: Error) => void;
    startStream.mockImplementationOnce(() => new Promise((_resolve, fail) => { reject = fail; }));
    act(() => { result.current.start(next, [target, next], 1); });
    expect(result.current.state).toMatchObject({ streamId: 'old', streamHandoff: { targetId: 'chatgpt' } });
    expect(effects.setPlaybackBindingsByLane).not.toHaveBeenCalled();
    expect(effects.setReceiverDecodedCommit).not.toHaveBeenCalled();
    if (invalidated) options.handoffPreviousInvalidatedRef.current = 'old';
    await act(async () => { reject(new Error('layout rejected')); });
    if (invalidated) {
      expect(effects.restoreRetainedReceiverPlayback).not.toHaveBeenCalled();
      expect(effects.setPlaybackBindingsByLane).toHaveBeenCalledWith(new Map());
      expect(effects.setReceiverDecodedCommit).toHaveBeenCalledWith(null);
      expect(result.current.state).toMatchObject({ streamStatus: 'error' });
    } else {
      expect(effects.restoreRetainedReceiverPlayback).toHaveBeenCalledWith(true);
      expect(effects.setPlaybackBindingsByLane).not.toHaveBeenCalled();
      expect(effects.setReceiverDecodedCommit).not.toHaveBeenCalled();
      expect(result.current.state).toMatchObject({ streamId: 'old', target, streamHandoff: null,
        streamStatus: 'streaming', streamHandoffErrorMessage: 'layout rejected',
        streamFsm: { state: 'STREAMING', streamId: 'old', activeTargetId: target.streamTargetId } });
      await act(async () => { result.current.start(next, [target, next], 2); });
      expect(startStream).toHaveBeenCalledTimes(2);
      expect(result.current.state).toMatchObject({ streamId: 'committed', target: next });
    }
  });

  it('ignores an obsolete rejection before clearing current playback', async () => {
    const { result, startStream, options, effects } = harness(locked('IDLE'));
    let reject!: (error: Error) => void;
    startStream.mockImplementationOnce(() => new Promise((_resolve, rejectPromise) => { reject = rejectPromise; }));
    act(() => { result.current.start(target, [target], 1); });
    const before = result.current.state;
    for (const effect of Object.values(effects)) effect.mockClear();
    options.streamRequestEpochRef.current += 1;
    await act(async () => { reject(new Error('obsolete')); });
    expect(result.current.state).toBe(before);
    for (const effect of Object.values(effects)) expect(effect).not.toHaveBeenCalled();
  });

  it('reports occupied failure without scheduling an automatic takeover', async () => {
    vi.useFakeTimers();
    const { result, startStream } = harness(locked('IDLE'));
    startStream.mockRejectedValue(Object.assign(new Error('busy'), { name: 'remote_window_stream_occupied' }));
    await act(async () => { result.current.start(target, [target], 1); });
    await act(async () => { vi.advanceTimersByTime(1000); });
    expect(startStream).toHaveBeenCalledTimes(1);
    expect(result.current.state).toMatchObject({ streamStatus: 'error', streamErrorMessage: 'busy', streamFsm: { state: 'OCCUPIED' } });
  });
});
