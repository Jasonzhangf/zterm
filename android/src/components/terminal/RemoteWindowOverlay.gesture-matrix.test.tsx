// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RemoteWindowOverlay } from './RemoteWindowOverlay';
import { isScreenOrientationSupported, ScreenOrientationPlugin } from '../../plugins/ScreenOrientationPlugin';
import { REMOTE_WINDOW_INPUT_MODE_STORAGE_KEY } from './remote-window-overlay-storage';
import type { RemoteWindowStreamTargetManifest } from '../../lib/types';

const backListeners: Array<() => void> = [];

function openLayout() {
  const layout = screen.getByRole('button', { name: '布局' });
  if (layout.getAttribute('aria-expanded') !== 'true') fireEvent.click(layout);
}

function clickPictureAction(name: string) {
  openLayout();
  fireEvent.click(screen.getByRole('button', { name }));
}

vi.mock('../../plugins/ScreenOrientationPlugin', () => ({
  isScreenOrientationSupported: vi.fn(() => false),
  ScreenOrientationPlugin: { getDeviceFormFactor: vi.fn(async () => ({ formFactor: 'tablet' })) },
}));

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
    inputTarget: { kind: 'app-window' },
    streamMode: 'interactive',
    focusPolicy: 'bring-to-focus',
    inputRoute: 'os-event',
    capture: {
      source: 'ScreenCaptureKit',
      coordinateSpace: 'macos-top-left-px',
      scale: 1,
      createdAt: '2026-09-13T00:00:00.000Z',
    },
  };
}

function remotePayloads(sendInput: ReturnType<typeof vi.fn>) {
  return sendInput.mock.calls.map((call) => call[1]).filter(Boolean);
}

function scrollPayloads(sendInput: ReturnType<typeof vi.fn>) {
  return remotePayloads(sendInput).filter((payload) => payload.event.kind === 'scroll');
}

function nonScrollPayloads(sendInput: ReturnType<typeof vi.fn>) {
  return remotePayloads(sendInput).filter((payload) => payload.event.kind !== 'scroll');
}

async function flushRemoteWindowSurfaceLayout() {
  await act(async () => {
    window.dispatchEvent(new Event('resize'));
  });
}

async function openRemoteWindow(fullscreen: boolean) {
  const sendInput = vi.fn();
  const mediaStream = { id: 'media-stream-1' } as MediaStream;
  const requestTargets = vi.fn(async () => ({
    requestId: 'rw-1',
    targets: [makeTarget()],
  }));
  const startStream = vi.fn(async (_sessionId: string, _target: RemoteWindowStreamTargetManifest, streamId: string) => ({
    streamId,
    mediaStream,
  }));

  const { rerender } = render(
    <RemoteWindowOverlay
      activeSessionId="session-1"
      embedded
      requestTargets={requestTargets}
      startStream={startStream}
      sendInput={sendInput}
    />,
  );

  await screen.findByTestId('remote-window-target-app-1');
  fireEvent.click(screen.getByTestId('remote-window-target-app-1'));
  await screen.findByTestId('remote-window-video');

  if (fullscreen) {
    rerender(<RemoteWindowOverlay activeSessionId="session-1" embedded embeddedFullscreen
      requestTargets={requestTargets} startStream={startStream} sendInput={sendInput} />);
  }
  await waitFor(() => {
    expect(screen.getByTestId('remote-window-locked-overlay').getAttribute('data-mode'))
      .toBe(fullscreen ? 'fullscreen' : 'floating');
  });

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
    expect(stylePx(projectionElement().style.width)).toBeGreaterThan(0);
  });

  return { sendInput, surface };
}

type GestureDirection = 'up' | 'down';

function projectionElement() {
  const preview = screen.queryByTestId('remote-window-video-projection');
  if (preview) return preview;
  // jsdom does not lay out CSS transforms. Read the actual nested layers
  // on every sample, including the zoom origin and the outer translation.
  const base = screen.getByTestId('remote-window-video-content').style;
  const zoom = screen.getByTestId('remote-window-zoom-layer').style;
  const pan = screen.getByTestId('remote-window-pan-layer').style;
  return {
    get style() {
      const scale = Number(/^scale\((.+)\)$/.exec(zoom.transform)?.[1]);
      const offset = /^translate3d\(([^,]+),\s*([^,]+),/.exec(pan.transform);
      const [x, y] = zoom.transformOrigin.split(' ').map(stylePx);
      return {
        width: String(stylePx(base.width) * scale),
        height: String(stylePx(base.height) * scale),
        left: String(stylePx(offset?.[1]) + x + (stylePx(base.left) - x) * scale),
        top: String(stylePx(offset?.[2]) + y + (stylePx(base.top) - y) * scale),
      };
    },
  };
}

let nextGesturePointerId = 500;

function nextPointerId() {
  nextGesturePointerId += 1;
  return nextGesturePointerId;
}

function touchOptions(pointerId: number, clientX: number, clientY: number, timeMs: number) {
  return {
    pointerId,
    pointerType: 'touch' as const,
    clientX,
    clientY,
    button: 0,
    buttons: 1,
    timeStamp: timeMs,
  };
}

function touchUpOptions(pointerId: number, clientX: number, clientY: number) {
  return {
    pointerId,
    pointerType: 'touch' as const,
    clientX,
    clientY,
    button: 0,
    buttons: 0,
  };
}

function oneFingerVerticalMove(surface: HTMLElement, direction: GestureDirection) {
  const pointerId = nextPointerId();
  const startClientY = direction === 'up' ? 120 : 80;
  const endClientY = direction === 'up' ? 70 : 130;
  fireEvent.pointerDown(surface, touchOptions(pointerId, 150, startClientY, 1000));
  fireEvent.pointerMove(surface, touchOptions(pointerId, 150, endClientY, 1020));
  return { pointerId, startClientX: 150, startClientY, endClientX: 150, endClientY };
}

function twoFingerVerticalMove(surface: HTMLElement, direction: GestureDirection) {
  const firstPointerId = nextPointerId();
  const secondPointerId = nextPointerId();
  const startClientY = direction === 'up' ? 120 : 80;
  const endClientY = direction === 'up' ? 70 : 130;
  const observeClientY = direction === 'up' ? 115 : 85;
  const startFirstX = 30;
  const startSecondX = 270;
  const endFirstX = 40;
  const endSecondX = 260;
  fireEvent.pointerDown(surface, touchOptions(firstPointerId, startFirstX, startClientY, 2000));
  fireEvent.pointerDown(surface, touchOptions(secondPointerId, startSecondX, startClientY, 2000));
  fireEvent.pointerMove(surface, touchOptions(firstPointerId, startFirstX, observeClientY, 2020));
  fireEvent.pointerMove(surface, touchOptions(firstPointerId, endFirstX, endClientY, 2040));
  fireEvent.pointerMove(surface, touchOptions(secondPointerId, endSecondX, endClientY, 2060));
  return { firstPointerId, secondPointerId, startClientY, endClientY, endFirstX, endSecondX };
}

function twoFingerHorizontalMove(surface: HTMLElement, direction: 'left' | 'right') {
  const firstPointerId = nextPointerId();
  const secondPointerId = nextPointerId();
  const startClientX = direction === 'left' ? 220 : 80;
  const endClientX = direction === 'left' ? 160 : 140;
  const observeClientX = direction === 'left' ? 210 : 90;
  const startFirstY = 60;
  const startSecondY = 140;
  fireEvent.pointerDown(surface, touchOptions(firstPointerId, startClientX, startFirstY, 2100));
  fireEvent.pointerDown(surface, touchOptions(secondPointerId, startClientX, startSecondY, 2100));
  fireEvent.pointerMove(surface, touchOptions(firstPointerId, observeClientX, startFirstY, 2120));
  fireEvent.pointerMove(surface, touchOptions(firstPointerId, endClientX, startFirstY, 2140));
  fireEvent.pointerMove(surface, touchOptions(secondPointerId, endClientX, startSecondY, 2160));
  return { firstPointerId, secondPointerId, endClientX, startFirstY, startSecondY };
}

function pinchMove(surface: HTMLElement, direction: 'in' | 'out') {
  const firstPointerId = nextPointerId();
  const secondPointerId = nextPointerId();
  const startX = direction === 'out' ? 100 : 110;
  const startX2 = direction === 'out' ? 200 : 190;
  const endX = direction === 'out' ? 70 : 145;
  const endX2 = direction === 'out' ? 260 : 155;
  fireEvent.pointerDown(surface, touchOptions(firstPointerId, startX, 100, 3000));
  fireEvent.pointerDown(surface, touchOptions(secondPointerId, startX2, 100, 3000));
  fireEvent.pointerMove(surface, touchOptions(firstPointerId, endX, 100, 3020));
  fireEvent.pointerMove(surface, touchOptions(secondPointerId, endX2, 100, 3020));
  return { firstPointerId, secondPointerId, firstEndX: endX, secondEndX: endX2, y: 100 };
}

async function releasePointer(surface: HTMLElement, pointerId: number, clientX: number, clientY: number) {
  fireEvent.pointerUp(surface, touchUpOptions(pointerId, clientX, clientY));
  await act(async () => {});
}

async function releasePair(
  surface: HTMLElement,
  firstPointerId: number,
  secondPointerId: number,
  firstClientX: number,
  secondClientX: number,
  clientY: number,
) {
  await releasePointer(surface, firstPointerId, firstClientX, clientY);
  await releasePointer(surface, secondPointerId, secondClientX, clientY);
}

function stylePx(value: string | undefined) {
  const parsed = Number.parseFloat(value || '0');
  return Number.isFinite(parsed) ? parsed : 0;
}

function fitWidth() {
  return Math.min(300 / 800, 200 / 560) * 800;
}

function expectOnlyVerticalRemoteScrolls(sendInput: ReturnType<typeof vi.fn>) {
  const payloads = remotePayloads(sendInput);
  expect(payloads.length).toBeGreaterThan(0);
  expect(payloads.every((payload) => payload.event.kind === 'scroll' && payload.event.deltaX === 0)).toBe(true);
}

function lastScrollDeltaY(sendInput: ReturnType<typeof vi.fn>) {
  const payloads = scrollPayloads(sendInput);
  expect(payloads.length).toBeGreaterThan(0);
  return payloads[payloads.length - 1].event.deltaY as number;
}

function expectScrollDirection(sendInput: ReturnType<typeof vi.fn>, direction: GestureDirection) {
  const deltaY = lastScrollDeltaY(sendInput);
  if (direction === 'down') {
    expect(deltaY).toBeLessThan(0);
  } else {
    expect(deltaY).toBeGreaterThan(0);
  }
}

describe('RemoteWindowOverlay gesture matrix', () => {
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
    vi.useRealTimers();
    vi.unstubAllGlobals();
    cleanup();
    backListeners.splice(0, backListeners.length);
    window.localStorage.clear();
    Reflect.deleteProperty(HTMLVideoElement.prototype, 'requestVideoFrameCallback');
    Reflect.deleteProperty(HTMLVideoElement.prototype, 'cancelVideoFrameCallback');
  });

  it('keeps a 576 dp Android tablet in direct control with local pinch zoom and two-finger remote scroll', async () => {
    vi.stubGlobal('screen', { width: 576, height: 922 });
    vi.mocked(isScreenOrientationSupported).mockReturnValueOnce(true);
    const { surface, sendInput } = await openRemoteWindow(true);
    openLayout();
    expect(screen.getByTestId('remote-window-input-mode-toggle').textContent).toBe('输入模式 · 触控');
    fireEvent.click(screen.getByRole('button', { name: '布局' }));
    const content = projectionElement();
    const before = { width: content.style.width, height: content.style.height, left: content.style.left, top: content.style.top };
    const pinch = pinchMove(surface, 'out');
    await releasePair(surface, pinch.firstPointerId, pinch.secondPointerId, pinch.firstEndX, pinch.secondEndX, pinch.y);
    const afterPinch = { width: content.style.width, height: content.style.height, left: content.style.left, top: content.style.top };
    expect(afterPinch).not.toEqual(before);
    expect(remotePayloads(sendInput)).toEqual([]);
    expect(ScreenOrientationPlugin.getDeviceFormFactor).toHaveBeenCalled();

    // Zoomed 1-finger vertical and horizontal drag pan the local projection with zero remote wire.
    const topBeforeVerticalPan = stylePx(afterPinch.top);
    const vPan = oneFingerVerticalMove(surface, 'up');
    await waitFor(() => {
      expect(stylePx(projectionElement().style.top)).toBeLessThan(topBeforeVerticalPan);
    });
    await releasePointer(surface, vPan.pointerId, vPan.endClientX, vPan.endClientY);
    expect(remotePayloads(sendInput)).toEqual([]);

    const leftBeforeHorizontalPan = stylePx(projectionElement().style.left);
    const hPanId = nextPointerId();
    fireEvent.pointerDown(surface, touchOptions(hPanId, 180, 100, 3100));
    fireEvent.pointerMove(surface, touchOptions(hPanId, 120, 100, 3120));
    await waitFor(() => {
      expect(stylePx(projectionElement().style.left)).toBeLessThan(leftBeforeHorizontalPan);
    });
    await releasePointer(surface, hPanId, 120, 100);
    expect(remotePayloads(sendInput)).toEqual([]);

    // Zoomed 1-finger tap without movement still sends remote click at the zoomed/panned coordinates.
    const panned = {
      width: projectionElement().style.width,
      height: projectionElement().style.height,
      left: projectionElement().style.left,
      top: projectionElement().style.top,
    };
    const tapId = nextPointerId();
    fireEvent.pointerDown(surface, touchOptions(tapId, 140, 110, 3200));
    await releasePointer(surface, tapId, 140, 110);
    expect(remotePayloads(sendInput)).toHaveLength(1);
    const tapEvent = remotePayloads(sendInput)[0].event;
    expect(tapEvent.kind).toBe('click');
    expect(tapEvent.normalizedX).toBeCloseTo((140 - stylePx(panned.left)) / stylePx(panned.width), 4);
    expect(tapEvent.normalizedY).toBeCloseTo((110 - stylePx(panned.top)) / stylePx(panned.height), 4);

    // Zoomed 2-finger vertical drag passes scrolling through to remote without changing local zoom/pan.
    sendInput.mockClear();
    const scroll = twoFingerVerticalMove(surface, 'up');
    await releasePair(surface, scroll.firstPointerId, scroll.secondPointerId, scroll.endFirstX, scroll.endSecondX, scroll.endClientY);
    expectOnlyVerticalRemoteScrolls(sendInput);
    expect({ width: content.style.width, height: content.style.height, left: content.style.left, top: content.style.top }).toEqual(panned);

    // Pinching back to 1x restores 1-finger remote scroll.
    sendInput.mockClear();
    const pinchIn = pinchMove(surface, 'in');
    await waitFor(() => {
      expect(stylePx(projectionElement().style.width)).toBeLessThanOrEqual(fitWidth() + 1);
      expect(stylePx(projectionElement().style.width)).toBeGreaterThan(fitWidth() - 1);
    });
    await releasePair(surface, pinchIn.firstPointerId, pinchIn.secondPointerId, pinchIn.firstEndX, pinchIn.secondEndX, pinchIn.y);
    sendInput.mockClear();
    const unzoomedScroll = oneFingerVerticalMove(surface, 'down');
    await waitFor(() => {
      expect(scrollPayloads(sendInput).length).toBeGreaterThan(0);
    });
    expectScrollDirection(sendInput, 'down');
    expectOnlyVerticalRemoteScrolls(sendInput);
    await releasePointer(surface, unzoomedScroll.pointerId, unzoomedScroll.endClientX, unzoomedScroll.endClientY);
    expectOnlyVerticalRemoteScrolls(sendInput);
  });

  it('adjusts only the local picture, then maps direct input through the zoomed and panned view', async () => {
    vi.stubGlobal('screen', { width: 800, height: 1280 });
    const { surface, sendInput } = await openRemoteWindow(true);
    const content = projectionElement();
    const before = content.style;
    clickPictureAction('调整画面');
    vi.useFakeTimers();
    const hold = nextPointerId();
    fireEvent.pointerDown(surface, touchOptions(hold, 100, 100, 0));
    act(() => vi.advanceTimersByTime(600));
    await releasePointer(surface, hold, 100, 100);
    vi.useRealTimers();
    fireEvent.wheel(surface, { clientX: 120, clientY: 100, deltaY: 10 });
    const pinch = pinchMove(surface, 'out');
    await releasePair(surface, pinch.firstPointerId, pinch.secondPointerId, pinch.firstEndX, pinch.secondEndX, pinch.y);
    expect(stylePx(content.style.width)).toBeGreaterThan(stylePx(before.width));
    const zoomTop = stylePx(content.style.top);
    const pan = oneFingerVerticalMove(surface, 'up');
    await releasePointer(surface, pan.pointerId, pan.endClientX, pan.endClientY);
    const pannedTop = stylePx(content.style.top);
    expect(pannedTop).toBeLessThan(zoomTop);
    const pair = twoFingerVerticalMove(surface, 'down');
    fireEvent.pointerMove(surface, touchOptions(pair.firstPointerId, pair.endFirstX, 145, 2080));
    await releasePointer(surface, pair.firstPointerId, pair.endFirstX, 145);
    const pairTop = stylePx(content.style.top);
    expect(pairTop).toBeGreaterThan(pannedTop);
    fireEvent.pointerMove(surface, touchOptions(pair.secondPointerId, pair.endSecondX, 110, 2100));
    await releasePointer(surface, pair.secondPointerId, pair.endSecondX, 110);
    expect(stylePx(content.style.top)).toBeCloseTo(pairTop - 20, 4);
    expect(remotePayloads(sendInput)).toEqual([]);
    const adjusted = content.style;
    clickPictureAction('结束调整');
    const tap = nextPointerId();
    fireEvent.pointerDown(surface, touchOptions(tap, 106, 120, 0));
    await releasePointer(surface, tap, 106, 120);
    expect(remotePayloads(sendInput)).toHaveLength(1);
    const event = remotePayloads(sendInput)[0].event;
    expect(event.kind).toBe('click');
    expect(event.normalizedX).toBeCloseTo((106 - stylePx(adjusted.left)) / stylePx(adjusted.width), 4);
    expect(event.normalizedY).toBeCloseTo((120 - stylePx(adjusted.top)) / stylePx(adjusted.height), 4);
    sendInput.mockClear();
    const zoomedPan = oneFingerVerticalMove(surface, 'up');
    await waitFor(() => {
      expect(stylePx(content.style.top)).toBeLessThan(stylePx(adjusted.top));
    });
    await releasePointer(surface, zoomedPan.pointerId, zoomedPan.endClientX, zoomedPan.endClientY);
    expect(remotePayloads(sendInput)).toEqual([]);
    const repanned = content.style;
    sendInput.mockClear();
    const twoFingerScroll = twoFingerVerticalMove(surface, 'up');
    await releasePair(
      surface,
      twoFingerScroll.firstPointerId,
      twoFingerScroll.secondPointerId,
      twoFingerScroll.endFirstX,
      twoFingerScroll.endSecondX,
      twoFingerScroll.endClientY,
    );
    expectOnlyVerticalRemoteScrolls(sendInput);
    expect(content.style).toEqual(repanned);
    clickPictureAction('调整画面');
    clickPictureAction('还原画面');
    expect(content.style).toEqual(before);
    clickPictureAction('结束调整');
    sendInput.mockClear();
    const restoredScroll = oneFingerVerticalMove(surface, 'up');
    await waitFor(() => {
      expect(scrollPayloads(sendInput).length).toBeGreaterThan(0);
    });
    await releasePointer(surface, restoredScroll.pointerId, restoredScroll.endClientX, restoredScroll.endClientY);
    expectOnlyVerticalRemoteScrolls(sendInput);
  });

  it('keeps the saved tablet mouse preference across picture adjustment and settles active drag once', async () => {
    vi.stubGlobal('screen', { width: 800, height: 1280 });
    window.localStorage.setItem(REMOTE_WINDOW_INPUT_MODE_STORAGE_KEY, 'mouse');
    const { surface, sendInput } = await openRemoteWindow(true);
    clickPictureAction('调整画面');
    const finger = oneFingerVerticalMove(surface, 'up');
    await releasePointer(surface, finger.pointerId, finger.endClientX, finger.endClientY);
    clickPictureAction('结束调整');
    expect(remotePayloads(sendInput)).toEqual([]);
    openLayout();
    expect(screen.getByTestId('remote-window-input-mode-toggle').textContent).toBe('输入模式 · 鼠标');
    expect(window.localStorage.getItem(REMOTE_WINDOW_INPUT_MODE_STORAGE_KEY)).toBe('mouse');
    fireEvent.click(screen.getByTestId('remote-window-input-mode-toggle'));
    expect(screen.getByTestId('remote-window-input-mode-toggle').textContent).toBe('输入模式 · 触控');
    vi.useFakeTimers();
    const id = nextPointerId();
    fireEvent.pointerDown(surface, touchOptions(id, 150, 120, 0));
    act(() => vi.advanceTimersByTime(520));
    fireEvent.pointerMove(surface, touchOptions(id, 150, 90, 0));
    clickPictureAction('调整画面');
    expect(remotePayloads(sendInput).map(({ event }) => event.phase)).toEqual(['down', 'move', 'up']);
    const pinch = pinchMove(surface, 'out');
    await releasePointer(surface, id, 150, 90);
    fireEvent.lostPointerCapture(surface, { pointerId: id, pointerType: 'touch' });
    await releasePair(surface, pinch.firstPointerId, pinch.secondPointerId, pinch.firstEndX, pinch.secondEndX, pinch.y);
    expect(stylePx(projectionElement().style.width)).toBeGreaterThan(fitWidth());
    expect(remotePayloads(sendInput)).toHaveLength(3);
  });

  it.each(['up', 'cancel'])('keeps an active drag with its first finger until %s when another finger lands', async (finish) => {
    vi.stubGlobal('screen', { width: 800, height: 1280 });
    const { surface, sendInput } = await openRemoteWindow(true);
    vi.useFakeTimers();
    const drag = nextPointerId();
    const extra = nextPointerId();
    fireEvent.pointerDown(surface, touchOptions(drag, 150, 120, 0));
    act(() => vi.advanceTimersByTime(520));
    fireEvent.pointerMove(surface, touchOptions(drag, 150, 90, 520));
    expect(remotePayloads(sendInput).map(({ event }) => event.phase)).toEqual(['down', 'move']);
    fireEvent.pointerDown(surface, touchOptions(extra, 200, 90, 530));
    fireEvent.pointerMove(surface, touchOptions(extra, 260, 90, 550));
    fireEvent.pointerMove(surface, touchOptions(drag, 110, 90, 570));
    if (finish === 'cancel') {
      fireEvent.pointerCancel(surface, touchUpOptions(drag, 110, 90));
    } else {
      await releasePointer(surface, drag, 110, 90);
    }
    await releasePointer(surface, extra, 260, 90);
    expect(remotePayloads(sendInput).map(({ event }) => [event.pointerId, event.phase])).toEqual([
      [drag, 'down'], [drag, 'move'], [drag, 'move'], [drag, 'up'],
    ]);
    const tap = nextPointerId();
    fireEvent.pointerDown(surface, touchOptions(tap, 100, 100, 400));
    await releasePointer(surface, tap, 100, 100);
    expect(remotePayloads(sendInput).slice(4).map(({ event }) => event.kind)).toEqual(['click']);
  });

  it('keeps the embedded half-sheet preview passive and enables gestures only after fullscreen', async () => {
    const preview = await openRemoteWindow(false);
    const content = projectionElement();
    const widthBefore = stylePx(content.style.width);
    const topBefore = stylePx(content.style.top);

    const previewOneFinger = oneFingerVerticalMove(preview.surface, 'up');
    await act(async () => {});
    await releasePointer(
      preview.surface,
      previewOneFinger.pointerId,
      previewOneFinger.endClientX,
      previewOneFinger.endClientY,
    );
    expect(remotePayloads(preview.sendInput)).toEqual([]);

    const previewPinch = pinchMove(preview.surface, 'out');
    await act(async () => {});
    await releasePair(
      preview.surface,
      previewPinch.firstPointerId,
      previewPinch.secondPointerId,
      previewPinch.firstEndX,
      previewPinch.secondEndX,
      previewPinch.y,
    );
    expect(remotePayloads(preview.sendInput)).toEqual([]);
    expect(stylePx(content.style.width)).toBe(widthBefore);
    expect(stylePx(content.style.top)).toBe(topBefore);

    cleanup();
    const fullscreen = await openRemoteWindow(true);
    const fullscreenGesture = oneFingerVerticalMove(fullscreen.surface, 'up');
    await waitFor(() => {
      expect(scrollPayloads(fullscreen.sendInput).length).toBeGreaterThan(0);
    });
    await releasePointer(
      fullscreen.surface,
      fullscreenGesture.pointerId,
      fullscreenGesture.endClientX,
      fullscreenGesture.endClientY,
    );
    expectOnlyVerticalRemoteScrolls(fullscreen.sendInput);
  });

  it('does not let an embedded half-sheet video double-click bypass the drawer promotion owner', async () => {
    const preview = await openRemoteWindow(false);

    fireEvent.doubleClick(preview.surface);
    await act(async () => {});

    expect(screen.getByTestId('remote-window-locked-overlay').getAttribute('data-mode')).toBe('floating');
    expect(remotePayloads(preview.sendInput)).toEqual([]);
  });

  it('keeps an embedded half-sheet touch double-tap passive and drawer-owned', async () => {
    const preview = await openRemoteWindow(false);
    const first = nextPointerId();
    const second = nextPointerId();

    fireEvent.pointerDown(preview.surface, touchOptions(first, 150, 100, 1000));
    await releasePointer(preview.surface, first, 150, 100);
    fireEvent.pointerDown(preview.surface, touchOptions(second, 150, 100, 1200));
    await releasePointer(preview.surface, second, 150, 100);

    expect(screen.getByTestId('remote-window-locked-overlay').getAttribute('data-mode')).toBe('floating');
    expect(remotePayloads(preview.sendInput)).toEqual([]);
  });

  it('routes unzoomed one-finger and two-finger vertical movement to remote scroll', async () => {
    for (const direction of ['up', 'down'] as const) {
      const { sendInput, surface } = await openRemoteWindow(true);
      const gesture = oneFingerVerticalMove(surface, direction);
      await waitFor(() => {
        expect(scrollPayloads(sendInput).length).toBeGreaterThan(0);
      });
      expectScrollDirection(sendInput, direction);
      const countBeforeRelease = remotePayloads(sendInput).length;
      await releasePointer(surface, gesture.pointerId, gesture.endClientX, gesture.endClientY);
      expect(remotePayloads(sendInput)).toHaveLength(countBeforeRelease);
      expect(nonScrollPayloads(sendInput)).toEqual([]);
      cleanup();
    }

    for (const direction of ['up', 'down'] as const) {
      const { sendInput, surface } = await openRemoteWindow(true);
      const gesture = twoFingerVerticalMove(surface, direction);
      await waitFor(() => {
        expect(scrollPayloads(sendInput).length).toBeGreaterThan(0);
      });
      expectScrollDirection(sendInput, direction);
      expectOnlyVerticalRemoteScrolls(sendInput);
      const countBeforeRelease = remotePayloads(sendInput).length;
      await releasePointer(surface, gesture.firstPointerId, gesture.endFirstX, gesture.endClientY);
      expect(remotePayloads(sendInput)).toHaveLength(countBeforeRelease);
      await releasePointer(surface, gesture.secondPointerId, gesture.endSecondX, gesture.endClientY);
      expect(remotePayloads(sendInput)).toHaveLength(countBeforeRelease);
      expect(nonScrollPayloads(sendInput)).toEqual([]);
      cleanup();
    }
  });

  it('keeps pinch local and restores 1x single-finger scroll after pinch-back', async () => {
    const { sendInput, surface } = await openRemoteWindow(true);
    const content = projectionElement();
    const initialWidth = stylePx(content.style.width);
    expect(initialWidth).toBeGreaterThan(0);

    const zoomOut = pinchMove(surface, 'out');
    await waitFor(() => {
      expect(stylePx(content.style.width)).toBeGreaterThan(initialWidth + 1);
    });
    expect(remotePayloads(sendInput)).toEqual([]);
    await releasePair(
      surface,
      zoomOut.firstPointerId,
      zoomOut.secondPointerId,
      zoomOut.firstEndX,
      zoomOut.secondEndX,
      zoomOut.y,
    );
    expect(remotePayloads(sendInput)).toEqual([]);

    const zoomedOne = oneFingerVerticalMove(surface, 'up');
    const topBeforeZoomedPan = stylePx(content.style.top);
    await waitFor(() => {
      expect(stylePx(content.style.top)).not.toBe(topBeforeZoomedPan);
    });
    expect(remotePayloads(sendInput)).toEqual([]);
    await releasePointer(surface, zoomedOne.pointerId, zoomedOne.endClientX, zoomedOne.endClientY);
    expect(remotePayloads(sendInput)).toEqual([]);

    sendInput.mockClear();
    const pinchIn = pinchMove(surface, 'in');
    await waitFor(() => {
      expect(stylePx(content.style.width)).toBeLessThanOrEqual(fitWidth() + 1);
      expect(stylePx(content.style.width)).toBeGreaterThan(fitWidth() - 1);
    });
    expect(nonScrollPayloads(sendInput)).toEqual([]);
    await releasePair(
      surface,
      pinchIn.firstPointerId,
      pinchIn.secondPointerId,
      pinchIn.firstEndX,
      pinchIn.secondEndX,
      pinchIn.y,
    );
    expect(nonScrollPayloads(sendInput)).toEqual([]);

    sendInput.mockClear();
    const recovered = oneFingerVerticalMove(surface, 'down');
    await waitFor(() => {
      expect(scrollPayloads(sendInput).length).toBeGreaterThan(0);
    });
    expectScrollDirection(sendInput, 'down');
    expectOnlyVerticalRemoteScrolls(sendInput);
    await releasePointer(surface, recovered.pointerId, recovered.endClientX, recovered.endClientY);
    expectOnlyVerticalRemoteScrolls(sendInput);
  });

  it('routes zoomed one-finger vertical motion to a rendered local pan and zoomed two-finger motion to remote scroll', async () => {
    const { sendInput, surface } = await openRemoteWindow(true);
    const content = projectionElement();
    const initialWidth = stylePx(content.style.width);

    const zoomOut = pinchMove(surface, 'out');
    await waitFor(() => {
      expect(stylePx(content.style.width)).toBeGreaterThan(initialWidth + 1);
    });
    await releasePair(
      surface,
      zoomOut.firstPointerId,
      zoomOut.secondPointerId,
      zoomOut.firstEndX,
      zoomOut.secondEndX,
      zoomOut.y,
    );
    expect(remotePayloads(sendInput)).toEqual([]);

    for (const direction of ['up', 'down'] as const) {
      sendInput.mockClear();
      const topBeforePan = stylePx(content.style.top);
      const zoomedOne = oneFingerVerticalMove(surface, direction);
      await waitFor(() => {
        expect(stylePx(content.style.top)).not.toBe(topBeforePan);
      });
      // A zoomed single finger only moves the local projection; it never
      // emits remote scroll/down.
      expect(remotePayloads(sendInput)).toEqual([]);
      await releasePointer(surface, zoomedOne.pointerId, zoomedOne.endClientX, zoomedOne.endClientY);
      expect(remotePayloads(sendInput)).toEqual([]);
    }

    for (const direction of ['up', 'down'] as const) {
      sendInput.mockClear();
      const widthBeforeScroll = stylePx(content.style.width);
      const gesture = twoFingerVerticalMove(surface, direction);
      await waitFor(() => {
        expect(scrollPayloads(sendInput).length).toBeGreaterThan(0);
      });
      expectScrollDirection(sendInput, direction);
      expect(stylePx(content.style.width)).toBe(widthBeforeScroll);
      expectOnlyVerticalRemoteScrolls(sendInput);
      const countBeforeRelease = remotePayloads(sendInput).length;
      await releasePointer(surface, gesture.firstPointerId, gesture.endFirstX, gesture.endClientY);
      expect(remotePayloads(sendInput)).toHaveLength(countBeforeRelease);
      await releasePointer(surface, gesture.secondPointerId, gesture.endSecondX, gesture.endClientY);
      expect(remotePayloads(sendInput)).toHaveLength(countBeforeRelease);
      expect(nonScrollPayloads(sendInput)).toEqual([]);
    }
  });

  it('moves the zoomed one-finger projection with a local pan and emits zero remote wire', async () => {
    const { sendInput, surface } = await openRemoteWindow(true);
    const content = projectionElement();
    const initialWidth = stylePx(content.style.width);

    const zoomOut = pinchMove(surface, 'out');
    await waitFor(() => {
      expect(stylePx(content.style.width)).toBeGreaterThan(initialWidth + 1);
    });
    await releasePair(
      surface,
      zoomOut.firstPointerId,
      zoomOut.secondPointerId,
      zoomOut.firstEndX,
      zoomOut.secondEndX,
      zoomOut.y,
    );
    sendInput.mockClear();

    const topBeforePan = stylePx(content.style.top);
    const pan = oneFingerVerticalMove(surface, 'up');
    await waitFor(() => {
      expect(stylePx(content.style.top)).toBeLessThan(topBeforePan);
    });
    expect(remotePayloads(sendInput)).toEqual([]);

    await releasePointer(surface, pan.pointerId, pan.endClientX, pan.endClientY);

    expect(stylePx(content.style.top)).toBeLessThan(topBeforePan);
    expect(remotePayloads(sendInput)).toEqual([]);
  });

  it('keeps a zoomed fullscreen projection when the surface double-clicks', async () => {
    const { sendInput, surface } = await openRemoteWindow(true);
    const content = projectionElement();
    const initialWidth = stylePx(content.style.width);

    const zoomOut = pinchMove(surface, 'out');
    await waitFor(() => {
      expect(stylePx(content.style.width)).toBeGreaterThan(initialWidth + 1);
    });
    await releasePair(
      surface,
      zoomOut.firstPointerId,
      zoomOut.secondPointerId,
      zoomOut.firstEndX,
      zoomOut.secondEndX,
      zoomOut.y,
    );
    sendInput.mockClear();

    const zoomedWidth = stylePx(content.style.width);
    const zoomedTop = stylePx(content.style.top);
    expect(zoomedWidth).toBeGreaterThan(initialWidth + 1);

    fireEvent.doubleClick(surface);
    await act(async () => {});

    expect(stylePx(content.style.width)).toBe(zoomedWidth);
    expect(stylePx(content.style.top)).toBe(zoomedTop);
    expect(screen.getByTestId('remote-window-locked-overlay').getAttribute('data-mode')).toBe('fullscreen');
    expect(remotePayloads(sendInput)).toEqual([]);
  });

  it('upgrades a zoomed single-finger local pan into fullscreen remote scroll while preserving the applied pan', async () => {
    const { sendInput, surface } = await openRemoteWindow(true);
    const content = projectionElement();
    const initialWidth = stylePx(content.style.width);

    const zoomOut = pinchMove(surface, 'out');
    await waitFor(() => {
      expect(stylePx(content.style.width)).toBeGreaterThan(initialWidth + 1);
    });
    await releasePair(
      surface,
      zoomOut.firstPointerId,
      zoomOut.secondPointerId,
      zoomOut.firstEndX,
      zoomOut.secondEndX,
      zoomOut.y,
    );
    await waitFor(() => {
      expect(remotePayloads(sendInput)).toEqual([]);
    });

    sendInput.mockClear();
    const firstPointerId = nextPointerId();
    const secondPointerId = nextPointerId();
    const topBeforePan = stylePx(content.style.top);
    // Single finger: local pan only, zero remote wire.
    fireEvent.pointerDown(surface, touchOptions(firstPointerId, 120, 120, 9000));
    fireEvent.pointerMove(surface, touchOptions(firstPointerId, 120, 150, 9020));
    await waitFor(() => {
      expect(stylePx(content.style.top)).toBeGreaterThan(topBeforePan);
    });
    const pannedTop = stylePx(content.style.top);
    expect(remotePayloads(sendInput)).toEqual([]);

    // Second finger enters: the applied local pan is preserved, not rolled back.
    fireEvent.pointerDown(surface, touchOptions(secondPointerId, 180, 150, 9040));
    await waitFor(() => {
      expect(stylePx(content.style.top)).toBe(pannedTop);
    });
    expect(remotePayloads(sendInput)).toEqual([]);

    // Android dispatches the pair interleaved as "first finger keeps moving".
    // The two-finger phase emits remote scroll and keeps the applied pan.
    fireEvent.pointerMove(surface, touchOptions(firstPointerId, 120, 180, 9060));
    fireEvent.pointerMove(surface, touchOptions(secondPointerId, 180, 180, 9080));
    await waitFor(() => {
      expect(scrollPayloads(sendInput).length).toBeGreaterThan(0);
    });
    expectScrollDirection(sendInput, 'down');
    expectOnlyVerticalRemoteScrolls(sendInput);
    expect(stylePx(content.style.top)).toBe(pannedTop);

    const countBeforeRelease = remotePayloads(sendInput).length;
    await releasePointer(surface, firstPointerId, 120, 180);
    await releasePointer(surface, secondPointerId, 180, 180);
    expect(remotePayloads(sendInput)).toHaveLength(countBeforeRelease);
    expect(nonScrollPayloads(sendInput)).toEqual([]);
  });

  it('keeps the zoomed local-pan projection as a second finger enters a pair gesture, then remote scrolls', async () => {
    const { sendInput, surface } = await openRemoteWindow(true);
    const content = projectionElement();
    const initialWidth = stylePx(content.style.width);

    const zoomOut = pinchMove(surface, 'out');
    await waitFor(() => {
      expect(stylePx(content.style.width)).toBeGreaterThan(initialWidth + 1);
    });
    await releasePair(
      surface,
      zoomOut.firstPointerId,
      zoomOut.secondPointerId,
      zoomOut.firstEndX,
      zoomOut.secondEndX,
      zoomOut.y,
    );
    sendInput.mockClear();

    const firstPointerId = nextPointerId();
    const secondPointerId = nextPointerId();
    const topBeforePan = stylePx(content.style.top);
    fireEvent.pointerDown(surface, touchOptions(firstPointerId, 120, 120, 8000));
    fireEvent.pointerMove(surface, touchOptions(firstPointerId, 120, 90, 8020));
    await waitFor(() => {
      expect(stylePx(content.style.top)).toBeLessThan(topBeforePan);
    });
    expect(remotePayloads(sendInput)).toEqual([]);

    const pannedTop = stylePx(content.style.top);
    fireEvent.pointerDown(surface, touchOptions(secondPointerId, 180, 90, 8040));
    await waitFor(() => {
      expect(stylePx(content.style.top)).toBe(pannedTop);
    });
    expect(remotePayloads(sendInput)).toEqual([]);

    fireEvent.pointerMove(surface, touchOptions(firstPointerId, 120, 60, 8060));
    fireEvent.pointerMove(surface, touchOptions(secondPointerId, 180, 60, 8080));
    expect(scrollPayloads(sendInput).length).toBeGreaterThan(0);
    expectScrollDirection(sendInput, 'up');
    expectOnlyVerticalRemoteScrolls(sendInput);
    expect(stylePx(content.style.top)).toBe(pannedTop);

    await releasePointer(surface, firstPointerId, 120, 60);
    await releasePointer(surface, secondPointerId, 180, 60);
    expect(nonScrollPayloads(sendInput)).toEqual([]);
  });

  it('does not roll a zoomed single-finger local pan back when a second finger starts a pair gesture', async () => {
    const { sendInput, surface } = await openRemoteWindow(true);
    const content = projectionElement();
    const initialWidth = stylePx(content.style.width);

    const zoomOut = pinchMove(surface, 'out');
    await waitFor(() => {
      expect(stylePx(content.style.width)).toBeGreaterThan(initialWidth + 1);
    });
    await releasePair(
      surface,
      zoomOut.firstPointerId,
      zoomOut.secondPointerId,
      zoomOut.firstEndX,
      zoomOut.secondEndX,
      zoomOut.y,
    );
    sendInput.mockClear();

    const firstPointerId = nextPointerId();
    const secondPointerId = nextPointerId();
    const topBeforePan = stylePx(content.style.top);
    fireEvent.pointerDown(surface, touchOptions(firstPointerId, 120, 120, 7000));
    fireEvent.pointerMove(surface, touchOptions(firstPointerId, 120, 90, 7020));
    await waitFor(() => {
      expect(stylePx(content.style.top)).toBeLessThan(topBeforePan);
    });
    const pannedTop = stylePx(content.style.top);
    expect(remotePayloads(sendInput)).toEqual([]);

    fireEvent.pointerDown(surface, touchOptions(secondPointerId, 180, 90, 7040));
    await waitFor(() => {
      expect(stylePx(content.style.top)).toBe(pannedTop);
    });
    expect(nonScrollPayloads(sendInput)).toEqual([]);

    await releasePointer(surface, firstPointerId, 120, 90);
    await releasePointer(surface, secondPointerId, 180, 90);
    expect(nonScrollPayloads(sendInput)).toEqual([]);
    expect(stylePx(content.style.top)).toBe(pannedTop);
  });

  it('routes zoomed two-finger horizontal same-direction motion to remote scroll without moving the viewport', async () => {
    const { sendInput, surface } = await openRemoteWindow(true);
    const content = projectionElement();
    const initialWidth = stylePx(content.style.width);

    const zoomOut = pinchMove(surface, 'out');
    await waitFor(() => {
      expect(stylePx(content.style.width)).toBeGreaterThan(initialWidth + 1);
    });
    await releasePair(
      surface,
      zoomOut.firstPointerId,
      zoomOut.secondPointerId,
      zoomOut.firstEndX,
      zoomOut.secondEndX,
      zoomOut.y,
    );
    expect(remotePayloads(sendInput)).toEqual([]);

    for (const direction of ['left', 'right'] as const) {
      sendInput.mockClear();
      const before = { left: stylePx(content.style.left), top: stylePx(content.style.top), width: stylePx(content.style.width) };
      const gesture = twoFingerHorizontalMove(surface, direction);
      await waitFor(() => {
        expect(scrollPayloads(sendInput).length).toBeGreaterThan(0);
      });
      // Horizontal same-direction motion must preserve the horizontal delta.
      expect(scrollPayloads(sendInput).every((payload) => payload.event.deltaX !== 0)).toBe(true);
      expect(scrollPayloads(sendInput).every((payload) => payload.event.deltaY === 0)).toBe(true);
      expect(nonScrollPayloads(sendInput)).toEqual([]);
      expect(stylePx(content.style.left)).toBe(before.left);
      expect(stylePx(content.style.top)).toBe(before.top);
      expect(stylePx(content.style.width)).toBe(before.width);

      const countBeforeRelease = remotePayloads(sendInput).length;
      await releasePointer(surface, gesture.firstPointerId, gesture.endClientX, gesture.startFirstY);
      await releasePointer(surface, gesture.secondPointerId, gesture.endClientX, gesture.startSecondY);
      expect(remotePayloads(sendInput)).toHaveLength(countBeforeRelease);
      expect(nonScrollPayloads(sendInput)).toEqual([]);
    }
    cleanup();
  });

  it('upgrades a suppressed one-finger sequence to fullscreen pinch', async () => {
    const { sendInput, surface } = await openRemoteWindow(true);
    const content = projectionElement();
    const initialWidth = stylePx(content.style.width);

    const zoomOut = pinchMove(surface, 'out');
    await waitFor(() => {
      expect(stylePx(content.style.width)).toBeGreaterThan(initialWidth + 1);
    });
    await releasePair(
      surface,
      zoomOut.firstPointerId,
      zoomOut.secondPointerId,
      zoomOut.firstEndX,
      zoomOut.secondEndX,
      zoomOut.y,
    );
    await waitFor(() => {
      expect(remotePayloads(sendInput)).toEqual([]);
    });

    const topBeforeTwoFingerGesture = stylePx(content.style.top);
    const widthBeforeTwoFingerGesture = stylePx(content.style.width);
    const firstPointerId = nextPointerId();
    const secondPointerId = nextPointerId();
    fireEvent.pointerDown(surface, touchOptions(firstPointerId, 130, 120, 4000));
    fireEvent.pointerMove(surface, touchOptions(firstPointerId, 130, 90, 4020));
    await waitFor(() => {
      expect(stylePx(content.style.top)).not.toBe(topBeforeTwoFingerGesture);
    });
    // The zoomed single-finger phase is an applied local pan with zero remote wire.
    expect(remotePayloads(sendInput)).toEqual([]);
    fireEvent.pointerDown(surface, touchOptions(secondPointerId, 170, 90, 4040));
    fireEvent.pointerMove(surface, touchOptions(firstPointerId, 105, 90, 4060));
    fireEvent.pointerMove(surface, touchOptions(secondPointerId, 195, 90, 4080));

    await waitFor(() => {
      expect(stylePx(content.style.width)).toBeGreaterThan(widthBeforeTwoFingerGesture + 1);
    });
    // Pinch is anchored at the pair midpoint, so the viewport may move while
    // preserving the zoom anchor. The pre-upgrade one-finger phase stays local.
    expect(stylePx(content.style.top)).not.toBe(topBeforeTwoFingerGesture);
    expect(remotePayloads(sendInput)).toEqual([]);
    expect(nonScrollPayloads(sendInput)).toEqual([]);

    await releasePointer(surface, firstPointerId, 105, 90);
    await releasePointer(surface, secondPointerId, 195, 90);
    expect(nonScrollPayloads(sendInput)).toEqual([]);
  });

  it('suppresses pointerCancel tap and recovers the next pointer sequence', async () => {
    const { sendInput, surface } = await openRemoteWindow(true);
    const cancelledPointerId = nextPointerId();
    fireEvent.pointerDown(surface, touchOptions(cancelledPointerId, 150, 100, 4000));
    fireEvent.pointerCancel(surface, touchUpOptions(cancelledPointerId, 150, 100));
    await act(async () => {});
    expect(remotePayloads(sendInput)).toEqual([]);

    const recovered = oneFingerVerticalMove(surface, 'up');
    await waitFor(() => {
      expect(scrollPayloads(sendInput).length).toBeGreaterThan(0);
    });
    expectOnlyVerticalRemoteScrolls(sendInput);
    await releasePointer(surface, recovered.pointerId, recovered.endClientX, recovered.endClientY);
    expectOnlyVerticalRemoteScrolls(sendInput);
  });

  it('releases an outstanding remote drag exactly once on window blur and stays re-operable', async () => {
    const { sendInput, surface } = await openRemoteWindow(true);
    vi.useFakeTimers();
    const pointerId = nextPointerId();
    fireEvent.pointerDown(surface, touchOptions(pointerId, 150, 120, 0));
    await act(async () => { vi.advanceTimersByTime(520); });
    fireEvent.pointerMove(surface, touchOptions(pointerId, 150, 90, 0));
    await act(async () => {});
    const isUp = (payload: { event: { kind: string; phase?: string } }) =>
      payload.event.kind === 'pointer' && payload.event.phase === 'up';
    const isDown = (payload: { event: { kind: string; phase?: string } }) =>
      payload.event.kind === 'pointer' && payload.event.phase === 'down';
    expect(nonScrollPayloads(sendInput).filter(isDown)).toHaveLength(1);

    // Leaving the window settles the one gesture owner: the delegated remote
    // drag must close its obligation with exactly one release.
    window.dispatchEvent(new Event('blur'));
    await act(async () => {});
    expect(nonScrollPayloads(sendInput).filter(isUp)).toHaveLength(1);

    // A repeated blur is idempotent: no second release and no duplicated down.
    window.dispatchEvent(new Event('blur'));
    await act(async () => {});
    expect(nonScrollPayloads(sendInput).filter(isUp)).toHaveLength(1);

    // A fresh sequence still works after the settle.
    sendInput.mockClear();
    const recovered = nextPointerId();
    fireEvent.pointerDown(surface, touchOptions(recovered, 150, 120, 0));
    fireEvent.pointerMove(surface, touchOptions(recovered, 150, 100, 0));
    await act(async () => {});
    expect(scrollPayloads(sendInput).length).toBeGreaterThan(0);
  });

  it('completes a touch tap click across transient window blur while page stays visible in touch and mouse modes', async () => {
    for (const mode of ['touch', 'mouse'] as const) {
      window.localStorage.setItem(REMOTE_WINDOW_INPUT_MODE_STORAGE_KEY, mode);
      const { sendInput, surface } = await openRemoteWindow(true);
      const pointerId = nextPointerId();
      fireEvent.pointerDown(surface, touchOptions(pointerId, 150, 100, 1000));
      window.dispatchEvent(new Event('blur'));
      await act(async () => {});
      await releasePointer(surface, pointerId, 150, 100);
      expect(nonScrollPayloads(sendInput).map(({ event }) => event.kind)).toEqual(['click']);
      cleanup();
      window.localStorage.removeItem(REMOTE_WINDOW_INPUT_MODE_STORAGE_KEY);
    }
  });

  it('does not steal DOM focus on touch pointerDown while keeping mouse pointerDown focus', async () => {
    const { surface } = await openRemoteWindow(true);
    const otherButton = document.createElement('button');
    document.body.appendChild(otherButton);
    try {
      otherButton.focus();
      expect(document.activeElement).toBe(otherButton);
      const touchId = nextPointerId();
      fireEvent.pointerDown(surface, touchOptions(touchId, 150, 100, 1000));
      expect(document.activeElement).toBe(otherButton);
      await releasePointer(surface, touchId, 150, 100);

      fireEvent.pointerDown(surface, {
        pointerId: nextPointerId(),
        pointerType: 'mouse',
        clientX: 150,
        clientY: 100,
        button: 0,
        buttons: 1,
        timeStamp: 1200,
      });
      expect(document.activeElement).toBe(surface);
    } finally {
      otherButton.remove();
    }
  });

  it('releases an outstanding remote drag exactly once on lost pointer capture', async () => {
    const { sendInput, surface } = await openRemoteWindow(true);
    vi.useFakeTimers();
    const pointerId = nextPointerId();
    fireEvent.pointerDown(surface, touchOptions(pointerId, 150, 120, 0));
    await act(async () => { vi.advanceTimersByTime(520); });
    fireEvent.pointerMove(surface, touchOptions(pointerId, 150, 90, 0));
    await act(async () => {});
    const releases = () => nonScrollPayloads(sendInput).filter(
      (payload) => payload.event.kind === 'pointer' && payload.event.phase === 'up',
    );
    expect(releases()).toHaveLength(0);

    // Losing pointer capture ends the sequence through the same settle owner.
    fireEvent.lostPointerCapture(surface, { pointerId, pointerType: 'touch' });
    await act(async () => {});
    expect(releases()).toHaveLength(1);

    fireEvent.lostPointerCapture(surface, { pointerId, pointerType: 'touch' });
    await act(async () => {});
    expect(releases()).toHaveLength(1);
  });

  it('cancels the long-press timer when a second finger enters a zoomed gesture', async () => {
    const { sendInput, surface } = await openRemoteWindow(true);
    const content = projectionElement();
    const initialWidth = stylePx(content.style.width);

    const zoomOut = pinchMove(surface, 'out');
    await waitFor(() => {
      expect(stylePx(content.style.width)).toBeGreaterThan(initialWidth + 1);
    });
    await releasePair(
      surface,
      zoomOut.firstPointerId,
      zoomOut.secondPointerId,
      zoomOut.firstEndX,
      zoomOut.secondEndX,
      zoomOut.y,
    );
    sendInput.mockClear();

    vi.useFakeTimers();
    const firstPointerId = nextPointerId();
    const secondPointerId = nextPointerId();
    fireEvent.pointerDown(surface, touchOptions(firstPointerId, 110, 100, 5000));
    fireEvent.pointerDown(surface, touchOptions(secondPointerId, 190, 100, 5010));
    await act(async () => {
      vi.advanceTimersByTime(600);
    });

    expect(remotePayloads(sendInput)).toEqual([]);
    await releasePointer(surface, firstPointerId, 110, 100);
    await releasePointer(surface, secondPointerId, 190, 100);
    expect(remotePayloads(sendInput)).toEqual([]);
  });

  it('resumes the remaining zoomed finger as a local pan from its current coordinates after the pair lifts', async () => {
    const { sendInput, surface } = await openRemoteWindow(true);
    const content = projectionElement();
    const initialWidth = stylePx(content.style.width);

    const zoomOut = pinchMove(surface, 'out');
    await waitFor(() => {
      expect(stylePx(content.style.width)).toBeGreaterThan(initialWidth + 1);
    });
    await releasePair(
      surface,
      zoomOut.firstPointerId,
      zoomOut.secondPointerId,
      zoomOut.firstEndX,
      zoomOut.secondEndX,
      zoomOut.y,
    );
    sendInput.mockClear();

    const firstPointerId = nextPointerId();
    const secondPointerId = nextPointerId();
    const topBeforePan = stylePx(content.style.top);
    fireEvent.pointerDown(surface, touchOptions(firstPointerId, 120, 90, 6000));
    fireEvent.pointerDown(surface, touchOptions(secondPointerId, 180, 90, 6000));
    fireEvent.pointerMove(surface, touchOptions(firstPointerId, 120, 60, 6020));
    fireEvent.pointerMove(surface, touchOptions(secondPointerId, 180, 60, 6040));
    await waitFor(() => {
      expect(scrollPayloads(sendInput).length).toBeGreaterThan(0);
    });
    const topAfterPairScroll = stylePx(content.style.top);
    expect(topAfterPairScroll).toBe(topBeforePan);

    // Lift the second finger: the remaining zoomed finger resumes as a local
    // pan anchored at its current coordinates and never emits remote wire.
    fireEvent.pointerUp(surface, touchUpOptions(secondPointerId, 180, 60));
    sendInput.mockClear();
    fireEvent.pointerMove(surface, touchOptions(firstPointerId, 120, 100, 6060));
    await waitFor(() => {
      expect(stylePx(content.style.top)).toBeGreaterThan(topAfterPairScroll);
    });
    expect(remotePayloads(sendInput)).toEqual([]);

    const pannedTop = stylePx(content.style.top);
    await releasePointer(surface, firstPointerId, 120, 100);
    expect(remotePayloads(sendInput)).toEqual([]);
    expect(stylePx(content.style.top)).toBe(pannedTop);
  });

  it('rebuilds the remote baseline for the remaining unzoomed finger and emits no phantom click or down', async () => {
    const { sendInput, surface } = await openRemoteWindow(true);
    const content = projectionElement();

    const firstPointerId = nextPointerId();
    const secondPointerId = nextPointerId();
    const topBefore = stylePx(content.style.top);
    fireEvent.pointerDown(surface, touchOptions(firstPointerId, 120, 90, 7000));
    fireEvent.pointerDown(surface, touchOptions(secondPointerId, 180, 90, 7000));
    fireEvent.pointerMove(surface, touchOptions(firstPointerId, 120, 60, 7020));
    fireEvent.pointerMove(surface, touchOptions(secondPointerId, 180, 60, 7040));
    await waitFor(() => {
      expect(scrollPayloads(sendInput).length).toBeGreaterThan(0);
    });
    expect(stylePx(content.style.top)).toBe(topBefore);

    // Below the zoom threshold the remaining finger returns to remote action
    // mode with suppressTap: it must not replay a click on lift, and it must
    // not emit a phantom down.
    fireEvent.pointerUp(surface, touchUpOptions(secondPointerId, 180, 60));
    sendInput.mockClear();
    fireEvent.pointerMove(surface, touchOptions(firstPointerId, 120, 70, 7060));
    await act(async () => {});
    expect(nonScrollPayloads(sendInput)).toEqual([]);
    expect(remotePayloads(sendInput)).toEqual([]);

    await releasePointer(surface, firstPointerId, 120, 70);
    expect(remotePayloads(sendInput)).toEqual([]);
    expect(stylePx(content.style.top)).toBe(topBefore);
  });

  it('sends remote double-click on fullscreen double-tap and resets zoom via the floating pill', async () => {
    const { sendInput, surface } = await openRemoteWindow(true);
    const content = projectionElement();
    const initialWidth = stylePx(content.style.width);
    expect(screen.queryByTestId('remote-window-zoom-reset-pill')).toBeNull();

    const firstTap = nextPointerId();
    fireEvent.pointerDown(surface, touchOptions(firstTap, 160, 110, 8000));
    await releasePointer(surface, firstTap, 160, 110);

    const secondTap = nextPointerId();
    fireEvent.pointerDown(surface, touchOptions(secondTap, 162, 112, 8140));
    await releasePointer(surface, secondTap, 162, 112);

    const clicks = remotePayloads(sendInput)
      .map(({ event }) => event)
      .filter((event): event is Extract<typeof event, { kind: 'click' }> => event.kind === 'click');
    expect(clicks.map((event) => event.clickCount)).toEqual([1, 2]);
    expect(stylePx(content.style.width)).toBe(initialWidth);
    expect(screen.queryByTestId('remote-window-zoom-reset-pill')).toBeNull();

    const zoomOut = pinchMove(surface, 'out');
    await waitFor(() => {
      expect(screen.getByTestId('remote-window-zoom-reset-pill')).toBeTruthy();
    });
    await releasePair(
      surface,
      zoomOut.firstPointerId,
      zoomOut.secondPointerId,
      zoomOut.firstEndX,
      zoomOut.secondEndX,
      zoomOut.y,
    );

    const pill = screen.getByTestId('remote-window-zoom-reset-pill');
    expect(pill.textContent).toContain('复位');
    fireEvent.click(pill);
    await waitFor(() => {
      expect(screen.queryByTestId('remote-window-zoom-reset-pill')).toBeNull();
      expect(stylePx(content.style.width)).toBe(initialWidth);
    });
  });

  it('starts left-button drag selection on unzoomed touch long-press without emitting right-click', async () => {
    const { sendInput, surface } = await openRemoteWindow(true);
    vi.useFakeTimers();
    try {
      const pointerId = nextPointerId();
      fireEvent.pointerDown(surface, touchOptions(pointerId, 120, 90, 9000));
      await act(async () => { vi.advanceTimersByTime(520); });
      fireEvent.pointerMove(surface, touchOptions(pointerId, 190, 120, 9560));
      fireEvent.pointerUp(surface, touchUpOptions(pointerId, 190, 120));
      await act(async () => {});
      const events = remotePayloads(sendInput).map(({ event }) => event);
      expect(events.some((ev) => ev.kind === 'click' && ev.button === 'right')).toBe(false);
      expect(events).toEqual([
        expect.objectContaining({ kind: 'pointer', phase: 'down', button: 'left', buttons: 1 }),
        expect.objectContaining({ kind: 'pointer', phase: 'move', buttons: 1 }),
        expect.objectContaining({ kind: 'pointer', phase: 'up', button: 'left', buttons: 0 }),
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('starts left-button drag selection on mouse-mode touch long-press and settles cleanly on blur', async () => {
    window.localStorage.setItem(REMOTE_WINDOW_INPUT_MODE_STORAGE_KEY, 'mouse');
    const { sendInput, surface } = await openRemoteWindow(true);
    vi.useFakeTimers();
    try {
      const pointerId = nextPointerId();
      fireEvent.pointerDown(surface, touchOptions(pointerId, 120, 90, 10000));
      await act(async () => { vi.advanceTimersByTime(520); });
      fireEvent.pointerMove(surface, touchOptions(pointerId, 160, 110, 10560));
      await act(async () => {});
      let events = remotePayloads(sendInput).map(({ event }) => event);
      expect(events).toEqual([
        expect.objectContaining({ kind: 'pointer', phase: 'down', button: 'left', buttons: 1 }),
        expect.objectContaining({ kind: 'pointer', phase: 'move', button: 'left', buttons: 1 }),
      ]);
      window.dispatchEvent(new Event('blur'));
      await act(async () => {});
      events = remotePayloads(sendInput).map(({ event }) => event);
      expect(events.filter((ev) => ev.kind === 'pointer' && ev.phase === 'up')).toHaveLength(1);
    } finally {
      vi.useRealTimers();
      window.localStorage.removeItem(REMOTE_WINDOW_INPUT_MODE_STORAGE_KEY);
    }
  });

  it('classifies surface long-press actions declaratively via decision table', async () => {
    const { decideSurfaceLongPressAction } = await import('./remote-window-surface-input-policy');
    expect(decideSurfaceLongPressAction({
      adjusting: false, activePointerCount: 1, inputMode: 'touch', gestureMode: 'actionPending',
      suppressTap: false, panMoved: false, hasVirtualMouseGesture: false, virtualMouseMoved: false, virtualMouseDraggingSelection: false,
    })).toBe('start-touch-drag-select');
    expect(decideSurfaceLongPressAction({
      adjusting: false, activePointerCount: 1, inputMode: 'touch', gestureMode: 'pan',
      suppressTap: false, panMoved: false, hasVirtualMouseGesture: false, virtualMouseMoved: false, virtualMouseDraggingSelection: false,
    })).toBe('start-touch-drag-select');
    expect(decideSurfaceLongPressAction({
      adjusting: false, activePointerCount: 1, inputMode: 'mouse', gestureMode: null,
      suppressTap: false, panMoved: false, hasVirtualMouseGesture: true, virtualMouseMoved: false, virtualMouseDraggingSelection: false,
    })).toBe('start-virtual-mouse-drag-select');
    expect(decideSurfaceLongPressAction({
      adjusting: true, activePointerCount: 1, inputMode: 'touch', gestureMode: 'actionPending',
      suppressTap: false, panMoved: false, hasVirtualMouseGesture: false, virtualMouseMoved: false, virtualMouseDraggingSelection: false,
    })).toBe('ignore');
    expect(decideSurfaceLongPressAction({
      adjusting: false, activePointerCount: 2, inputMode: 'mouse', gestureMode: null,
      suppressTap: false, panMoved: false, hasVirtualMouseGesture: true, virtualMouseMoved: false, virtualMouseDraggingSelection: false,
    })).toBe('ignore');
  });

  it('emits a single right-click on unzoomed two-finger tap without emitting left-click', async () => {
    const { sendInput, surface } = await openRemoteWindow(true);
    const firstId = nextPointerId();
    const secondId = nextPointerId();
    fireEvent.pointerDown(surface, touchOptions(firstId, 110, 100, 11_000));
    fireEvent.pointerDown(surface, touchOptions(secondId, 150, 100, 11_010));
    fireEvent.pointerUp(surface, touchUpOptions(firstId, 111, 101));
    fireEvent.pointerUp(surface, touchUpOptions(secondId, 149, 99));
    await act(async () => {});
    const events = remotePayloads(sendInput).map(({ event }) => event);
    expect(events).toEqual([
      expect.objectContaining({ kind: 'click', button: 'right', clickCount: 1 }),
    ]);
  });

  it('emits a single right-click on zoomed two-finger tap without emitting a trailing left-click', async () => {
    const { sendInput, surface } = await openRemoteWindow(true);
    const zoomOut = pinchMove(surface, 'out');
    await waitFor(() => {
      expect(screen.getByTestId('remote-window-zoom-reset-pill')).toBeTruthy();
    });
    await releasePair(
      surface,
      zoomOut.firstPointerId,
      zoomOut.secondPointerId,
      zoomOut.firstEndX,
      zoomOut.secondEndX,
      zoomOut.y,
    );
    sendInput.mockClear();
    const firstId = nextPointerId();
    const secondId = nextPointerId();
    fireEvent.pointerDown(surface, touchOptions(firstId, 110, 100, 12_000));
    fireEvent.pointerDown(surface, touchOptions(secondId, 150, 100, 12_010));
    fireEvent.pointerUp(surface, touchUpOptions(firstId, 110, 100));
    fireEvent.pointerUp(surface, touchUpOptions(secondId, 150, 100));
    await act(async () => {});
    const events = remotePayloads(sendInput).map(({ event }) => event);
    expect(events).toEqual([
      expect.objectContaining({ kind: 'click', button: 'right', clickCount: 1 }),
    ]);
  });

  it('prevents native WebView contextmenu on the remote video surface', async () => {
    const { surface } = await openRemoteWindow(true);
    const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
    surface.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
  });
});
