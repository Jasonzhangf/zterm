// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  resolveRemoteWindowStoppedStatusDisposition,
  useRemoteWindowControlMessages,
} from './useRemoteWindowControlMessages';
import type { RemoteWindowControlMessage } from '../../lib/remote-window-message-runtime';
import type { RemoteWindowStreamTargetManifest } from '../../lib/types';
import { createRemoteWindowAtlasViewTracker } from '../../lib/remote-window-overlay-runtime';

describe('resolveRemoteWindowStoppedStatusDisposition', () => {
  it.each([
    ['marks handoff previous stream invalidation instead of failing active handoff', () => resolveRemoteWindowStoppedStatusDisposition({ isHandoffPrevious: true, hasCleanupAck: false, message: 'stream_disconnected', }), { action: 'mark-handoff-invalidated', }],
    ['ignores client-initiated stop ACKs that carry cleanup result', () => resolveRemoteWindowStoppedStatusDisposition({ isHandoffPrevious: false, hasCleanupAck: true, }), { action: 'ignore-stop-ack', }],
    ['maps takeover notifications to a friendly Chinese message', () => resolveRemoteWindowStoppedStatusDisposition({ isHandoffPrevious: false, hasCleanupAck: false, message: 'remote_window_takeover', }), { action: 'fail', message: '当前远程窗口已被其他设备接替', }],
    ['maps remote_window_source_unavailable from reason when message is omitted', () => resolveRemoteWindowStoppedStatusDisposition({ isHandoffPrevious: false, hasCleanupAck: false, reason: 'remote_window_source_unavailable', }), { action: 'fail', message: '远程窗口已关闭或不可用', }],
    ['maps stream_disconnected to background-reconnect without black-screen failure', () => resolveRemoteWindowStoppedStatusDisposition({ isHandoffPrevious: false, hasCleanupAck: false, message: 'stream_disconnected', }), { action: 'background-reconnect', message: '网络重连中…', }],
    ['maps heartbeat_expired to background-reconnect without black-screen failure', () => resolveRemoteWindowStoppedStatusDisposition({ isHandoffPrevious: false, hasCleanupAck: false, message: 'heartbeat_expired', }), { action: 'background-reconnect', message: '网络重连中…', }],
    ['preserves custom diagnostic messages such as WebRTC connection lost', () => resolveRemoteWindowStoppedStatusDisposition({ isHandoffPrevious: false, hasCleanupAck: false, message: 'WebRTC connection lost (WebRTC ICE connection failed)', }), { action: 'fail', message: 'WebRTC connection lost (WebRTC ICE connection failed)', }],
    ['falls back to background-reconnect when both message and reason are empty', () => resolveRemoteWindowStoppedStatusDisposition({ isHandoffPrevious: false, hasCleanupAck: false, }), { action: 'background-reconnect', message: '网络重连中…', }],
  ])('%s', (_label, actual, expected) => {
    expect(actual()).toEqual(expected);
  });















});

function makeAppTarget(pid: number, windowId: string, title: string): RemoteWindowStreamTargetManifest {
  return {
    streamTargetId: `app-window:${pid}:${windowId}`,
    videoTarget: {
      kind: 'app-window',
      appBundleId: `com.test.${title.toLowerCase().replace(/\s+/g, '-')}`,
      pid,
      windowId,
      title,
      windowBoundsTopLeftPx: { x: 0, y: 0, width: 900, height: 1000 },
      cropRectTopLeftPx: { x: 0, y: 0, width: 900, height: 1000 },
    },
    inputTarget: { kind: 'app-window' },
    streamMode: 'interactive',
    focusPolicy: 'bring-to-focus',
    inputRoute: 'os-event',
    capture: { source: 'ScreenCaptureKit', coordinateSpace: 'macos-top-left-px', scale: 1, createdAt: '2026-12-21' },
  };
}

describe('useRemoteWindowControlMessages atlas layout sync', () => {
  afterEach(() => {
    cleanup();
  });

  const gemini = makeAppTarget(98289, '28319', 'Gemini');
  const chrome = makeAppTarget(485, '86', 'Google Chrome');
  const antigravity = makeAppTarget(4064, '9617', 'Antigravity');
  const iterm = makeAppTarget(443, '40', 'iTerm');
  const allTargets = [gemini, chrome, antigravity, iterm];
  const allTargetIds = allTargets.map((t) => t.streamTargetId);

  function buildPrimaryPlusQuarterLayout(primary: RemoteWindowStreamTargetManifest) {
    const secondaries = allTargets.filter((t) => t.streamTargetId !== primary.streamTargetId);
    const slotCoords = [
      { nx: 0.5, ny: 0, nw: 0.25, nh: 0.5 },
      { nx: 0.75, ny: 0, nw: 0.25, nh: 0.5 },
      { nx: 0.5, ny: 0.5, nw: 0.25, nh: 0.5 },
    ];
    return {
      cols: 2,
      rows: 2,
      slots: [
        {
          pid: primary.videoTarget.pid,
          windowId: Number(primary.videoTarget.windowId),
          targetId: primary.streamTargetId,
          nx: 0,
          ny: 0,
          nw: 0.5,
          nh: 1,
        },
        ...secondaries.map((sec, idx) => ({
          pid: sec.videoTarget.pid,
          windowId: Number(sec.videoTarget.windowId),
          targetId: sec.streamTargetId,
          ...slotCoords[idx],
        })),
      ],
      maskRects: [],
    };
  }

  function setupHook(initialStreamId: string, initialLockedTarget: RemoteWindowStreamTargetManifest) {
    let publish: ((msg: RemoteWindowControlMessage) => void) | null = null;
    const onRemoteWindowMessage = (handler: (msg: RemoteWindowControlMessage) => void) => {
      publish = handler;
      return () => {
        if (publish === handler) publish = null;
      };
    };
    const activeStreamIdRef = { current: initialStreamId as string | null };
    const currentLockedTargetRef = { current: initialLockedTarget as RemoteWindowStreamTargetManifest | null };
    const focusedTargetIdRef = { current: initialLockedTarget.streamTargetId as string | null };
    const atlasTrackerRef = { current: createRemoteWindowAtlasViewTracker() as ReturnType<typeof createRemoteWindowAtlasViewTracker> | null };
    const setCanvasLayout = vi.fn();
    const setAtlasTransitionPending = vi.fn();
    const setReceiverFrameSize = vi.fn();

    renderHook(() =>
      useRemoteWindowControlMessages({
        activeSessionId: 'session-1',
        workspaceAtlasTargetIds: allTargetIds,
        onRemoteWindowMessage,
        activeStreamIdRef,
        activeCanvasStreamIdRef: { current: null },
        activeFocusStreamIdRef: { current: null },
        pendingFocusStreamIdRef: { current: null },
        collectStreamStatsRef: { current: null },
        resetQualityApplyState: vi.fn(),
        clearSurfacePointerState: vi.fn(),
        rememberRemoteWindowCatalogTarget: vi.fn(),
        setDualStreamSwitch: vi.fn(),
        setReceiverMediaStream: vi.fn(),
        setOverviewMediaStream: vi.fn(),
        setReceiverFrameSize,
        setReceiverStartupTelemetry: vi.fn(),
        setStreamCapability: vi.fn(),
        setCanvasLayout,
        setAtlasTransitionPending,
        currentLockedTargetRef,
        focusedTargetIdRef,
        setState: vi.fn(),
        setRemoteTextInputFocusNonce: vi.fn(),
        atlasTrackerRef,
      } as Parameters<typeof useRemoteWindowControlMessages>[0]),
    );

    return {
      emit: (msg: RemoteWindowControlMessage) => {
        act(() => {
          publish?.(msg);
        });
      },
      activeStreamIdRef,
      currentLockedTargetRef,
      focusedTargetIdRef,
      atlasTrackerRef,
      setCanvasLayout,
      setAtlasTransitionPending,
      setReceiverFrameSize,
    };
  }

  it('tracks Antigravity -> Chrome -> Gemini PrimaryPlusQuarter promotions from Unbound', () => {
    const h = setupHook('rw-stream-1', antigravity);

    // Focus switches from Antigravity to Chrome; server promotes Chrome to (0, 0, 900, 1000)
    // and demotes Antigravity to (1350, 0, 450, 500).
    h.focusedTargetIdRef.current = chrome.streamTargetId;
    h.emit({
      type: 'remote-window-atlas-layout',
      payload: {
        streamId: 'rw-stream-1',
        layoutRev: 2,
        atlasBounds: { x: 0, y: 0, w: 1800, h: 1000 },
        tiledLayout: buildPrimaryPlusQuarterLayout(chrome),
      },
    } as RemoteWindowControlMessage);

    expect(h.setCanvasLayout).toHaveBeenCalledTimes(1);
    const chromeLayout = h.setCanvasLayout.mock.calls[0][0];
    expect(chromeLayout.focusTargetId).toBe(chrome.streamTargetId);
    expect(chromeLayout.windows.find((w: { windowId: string }) => w.windowId === chrome.streamTargetId)?.sourceRectTopLeftPx)
      .toEqual({ x: 0, y: 0, width: 900, height: 1000 });
    expect(chromeLayout.windows.find((w: { windowId: string }) => w.windowId === antigravity.streamTargetId)?.sourceRectTopLeftPx)
      .toEqual({ x: 1350, y: 0, width: 450, height: 500 });
    expect(h.setReceiverFrameSize).toHaveBeenCalledWith({ width: 900, height: 1000 });

    // Focus switches from Chrome to Gemini; server promotes Gemini to (0, 0, 900, 1000)
    // and demotes Chrome to (900, 0, 450, 500).
    h.focusedTargetIdRef.current = gemini.streamTargetId;
    h.emit({
      type: 'remote-window-atlas-layout',
      payload: {
        streamId: 'rw-stream-1',
        layoutRev: 3,
        atlasBounds: { x: 0, y: 0, w: 1800, h: 1000 },
        tiledLayout: buildPrimaryPlusQuarterLayout(gemini),
      },
    } as RemoteWindowControlMessage);

    expect(h.setCanvasLayout).toHaveBeenCalledTimes(2);
    const geminiLayout = h.setCanvasLayout.mock.calls[1][0];
    expect(geminiLayout.focusTargetId).toBe(gemini.streamTargetId);
    expect(geminiLayout.windows.find((w: { windowId: string }) => w.windowId === gemini.streamTargetId)?.sourceRectTopLeftPx)
      .toEqual({ x: 0, y: 0, width: 900, height: 1000 });
    expect(geminiLayout.windows.find((w: { windowId: string }) => w.windowId === chrome.streamTargetId)?.sourceRectTopLeftPx)
      .toEqual({ x: 900, y: 0, width: 450, height: 500 });
  });

  it('resets atlas layoutRev when switching to a new stream whose daemon restarted with lower layoutRev', () => {
    const h = setupHook('rw-stream-old', antigravity);
    h.atlasTrackerRef.current!.dispatch({
      type: 'STREAM_STARTED',
      layout: buildPrimaryPlusQuarterLayout(antigravity),
      layoutRev: 10,
      activeTargetId: antigravity.streamTargetId,
    });

    h.activeStreamIdRef.current = 'rw-stream-new';
    h.focusedTargetIdRef.current = chrome.streamTargetId;
    h.emit({
      type: 'remote-window-atlas-layout',
      payload: {
        streamId: 'rw-stream-new',
        layoutRev: 2,
        atlasBounds: { x: 0, y: 0, w: 1800, h: 1000 },
        tiledLayout: buildPrimaryPlusQuarterLayout(chrome),
      },
    } as RemoteWindowControlMessage);

    expect(h.setCanvasLayout).toHaveBeenCalledTimes(1);
    const nextLayout = h.setCanvasLayout.mock.calls[0][0];
    expect(nextLayout.layoutGeneration).toBe(2);
    expect(nextLayout.focusTargetId).toBe(chrome.streamTargetId);
    expect(nextLayout.windows.find((w: { windowId: string }) => w.windowId === chrome.streamTargetId)?.sourceRectTopLeftPx)
      .toEqual({ x: 0, y: 0, width: 900, height: 1000 });
  });

  it('sets atlasTransitionPending on remote-window-atlas-expanding without clearing canvasLayout', () => {
    const h = setupHook('rw-stream-expand', antigravity);
    h.emit({
      type: 'remote-window-atlas-expanding',
      payload: {
        streamId: 'rw-stream-expand',
        nextLayoutRev: 5,
      },
    } as RemoteWindowControlMessage);

    expect(h.setAtlasTransitionPending).toHaveBeenCalledWith(true);
    expect(h.setCanvasLayout).not.toHaveBeenCalledWith(null);

    h.focusedTargetIdRef.current = chrome.streamTargetId;
    h.emit({
      type: 'remote-window-atlas-layout',
      payload: {
        streamId: 'rw-stream-expand',
        layoutRev: 5,
        atlasBounds: { x: 0, y: 0, w: 1800, h: 1000 },
        tiledLayout: buildPrimaryPlusQuarterLayout(chrome),
      },
    } as RemoteWindowControlMessage);

    expect(h.setAtlasTransitionPending).toHaveBeenLastCalledWith(false);
    expect(h.setCanvasLayout).toHaveBeenCalledTimes(1);
    expect(h.setCanvasLayout.mock.calls[0][0]?.atlasBoundsKnown).toBe(true);
  });
});
