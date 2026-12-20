import { describe, expect, it, vi, beforeEach } from 'vitest';
import type { RemoteWindowStreamTargetManifest } from '../lib/types';

const runDagpipePhase4RemoteWindowMock = vi.fn();
const isDagpipeNativeCapableMock = vi.fn();

vi.mock('../lib/dagpipe-native-client', () => ({
  isDagpipeNativeCapable: () => isDagpipeNativeCapableMock(),
  runDagpipePhase4RemoteWindow: (input: Record<string, unknown>) =>
    runDagpipePhase4RemoteWindowMock(input),
}));

import {
  buildPhase4RemoteWindowCatalogWindows,
  createSessionInteractionRuntime,
} from './session-context-interaction-runtime';
import { DEFAULT_BRIDGE_SETTINGS } from '../lib/bridge-settings';
import { buildRemoteWindowVideoProfile } from '../lib/remote-window-video-quality';

function makeTarget(
  streamTargetId: string,
  overrides: Partial<RemoteWindowStreamTargetManifest> = {},
): RemoteWindowStreamTargetManifest {
  return {
    streamTargetId,
    streamMode: 'interactive',
    capture: {
      displayBoundsTopLeftPx: { x: 0, y: 0, width: 800, height: 1280 },
    },
    videoTarget: {
      kind: 'app-window',
      pid: 0,
      windowId: streamTargetId,
      appBundleId: 'com.zterm.virtual-display',
      title: '触控扩展屏',
      windowBoundsTopLeftPx: { x: 0, y: 0, width: 800, height: 1280 },
      cropRectTopLeftPx: { x: 0, y: 0, width: 800, height: 1280 },
    },
    ...overrides,
  } as RemoteWindowStreamTargetManifest;
}

describe('buildPhase4RemoteWindowCatalogWindows', () => {
  it('returns only the primary virtual display target when selectedTargets is omitted', () => {
    const virtualTarget = makeTarget('app-window:0:display:virtual:800x1280');
    expect(buildPhase4RemoteWindowCatalogWindows(virtualTarget)).toEqual([
      { id: 'app-window:0:display:virtual:800x1280' },
    ]);
  });

  it('includes both the virtual display targetId and the adapted app targetId without duplicates', () => {
    const virtualTarget = makeTarget('app-window:0:display:virtual:800x1280');
    const adaptedAppTarget = makeTarget('app-window:4120:98314', {
      videoTarget: {
        kind: 'app-window',
        pid: 4120,
        windowId: '98314',
        appBundleId: 'notepad.exe',
        title: 'Notepad',
        windowBoundsTopLeftPx: { x: 0, y: 0, width: 800, height: 600 },
        cropRectTopLeftPx: { x: 0, y: 0, width: 800, height: 600 },
      },
    } as Partial<RemoteWindowStreamTargetManifest>);

    expect(
      buildPhase4RemoteWindowCatalogWindows(virtualTarget, [adaptedAppTarget]),
    ).toEqual([
      { id: 'app-window:0:display:virtual:800x1280' },
      { id: 'app-window:4120:98314' },
    ]);
  });

  it('deduplicates primary target when already included in multi-window selectedTargets', () => {
    const primary = makeTarget('app-window:101:201');
    const secondary = makeTarget('app-window:102:202');
    expect(
      buildPhase4RemoteWindowCatalogWindows(primary, [primary, secondary, primary]),
    ).toEqual([
      { id: 'app-window:101:201' },
      { id: 'app-window:102:202' },
    ]);
  });
});

describe('createSessionInteractionRuntime.requestRemoteWindowStreamStart DAGpipe gate', () => {
  beforeEach(() => {
    isDagpipeNativeCapableMock.mockReset();
    runDagpipePhase4RemoteWindowMock.mockReset();
  });

  it('passes primary targetId inside arc.catalog_request.windows when selectedTargets holds an adapted app', async () => {
    isDagpipeNativeCapableMock.mockReturnValue(true);
    runDagpipePhase4RemoteWindowMock.mockResolvedValue({ ok: true, outputs: {} });

    const ws = { readyState: 1, send: vi.fn(), close: vi.fn(), addEventListener: vi.fn(), removeEventListener: vi.fn() } as any;
    const daemonConnection = {
      readOpenTargetSocket: vi.fn(() => ws),
    } as any;
    const requestStreamStart = vi.fn().mockResolvedValue({
      requestId: 'req-1',
      streamId: 'stream-vd-1',
      targetId: 'app-window:0:display:virtual:800x1280',
      mediaPlan: 'single-focus',
      mediaPlanVersion: 2,
      offer: { type: 'offer', sdp: 'v=0' },
      mediaBindings: [{ role: 'focus', epoch: 0, mediaStreamId: 'ms-1', trackId: 't-1' }],
    });
    const startStream = vi.fn().mockResolvedValue({ streamId: 'stream-vd-1' });

    const runtime = createSessionInteractionRuntime({
      refs: {
        stateRef: {
          current: {
            activeSessionId: 's-1',
            sessions: [{ id: 's-1', state: 'connected', route: { transport: 'lan' } } as any],
          },
        },
        imagePasteWaiterRuntimeRef: { current: {} as any },
        fileTransferMessageRuntimeRef: { current: { subscribe: vi.fn() } },
        remoteScreenshotRuntimeRef: { current: { request: vi.fn() } },
        remoteWindowMessageRuntimeRef: {
          current: {
            requestClipboardText: vi.fn(),
            requestTargets: vi.fn(),
            requestStreamStart,
            sendStreamQuality: vi.fn(),
            sendStreamUpdateFocus: vi.fn(),
            sendBrowserUserAgent: vi.fn(),
            sendStreamIceCandidate: vi.fn(),
            stopStream: vi.fn(),
            requestStreamClose: vi.fn(),
            requestStreamLaunch: vi.fn(),
            requestHostUnlock: vi.fn(),
            sendInputEvent: vi.fn(),
          },
        },
        remoteWindowReceiverRuntimeRef: {
          current: {
            startStream,
            stopStream: vi.fn(() => true),
          },
        },
      },
      imagePasteReadyTimeoutMs: 5000,
      bridgeSettings: DEFAULT_BRIDGE_SETTINGS,
      runtimeDebug: vi.fn(),
      daemonConnection,
      sendSocketPayload: vi.fn(),
      markPendingInputTailRefresh: vi.fn(() => false),
      readSessionBufferSnapshot: vi.fn(() => ({ revision: 0 })),
      requestSessionBufferHead: vi.fn(() => false),
      isReconnectInFlight: vi.fn(() => false),
      hasPendingSessionTransportOpen: vi.fn(() => false),
      isPendingSessionTransportOpenStale: vi.fn(() => false),
    });

    const virtualTarget = makeTarget('app-window:0:display:virtual:800x1280');
    const adaptedAppTarget = makeTarget('app-window:4120:98314');

    await runtime.requestRemoteWindowStreamStart('s-1', virtualTarget, 'stream-vd-1', {
      videoProfile: buildRemoteWindowVideoProfile('quality'),
      purpose: 'focus',
      selectedTargets: [adaptedAppTarget],
    });

    expect(runDagpipePhase4RemoteWindowMock).toHaveBeenCalledTimes(1);
    const gateInput = runDagpipePhase4RemoteWindowMock.mock.calls[0]![0];
    expect(gateInput.execution_id).toBe('client-remote-window-stream-start');
    expect(gateInput.inputs['arc.stream_start_intent'].targetId).toBe(
      'app-window:0:display:virtual:800x1280',
    );
    expect(gateInput.inputs['arc.catalog_request'].windows).toEqual([
      { id: 'app-window:0:display:virtual:800x1280' },
      { id: 'app-window:4120:98314' },
    ]);
    expect(startStream).toHaveBeenCalledTimes(1);
  });
});
