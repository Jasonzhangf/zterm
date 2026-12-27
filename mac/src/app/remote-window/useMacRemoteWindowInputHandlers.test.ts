// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import type { PointerEvent as ReactPointerEvent } from 'react';
import { describe, expect, it, vi } from 'vitest';
import type { RemoteWindowStreamTargetManifest } from '@zterm/shared';
import type { MacRemoteWindowClient } from './MacRemoteWindowClient';
import {
  resolveMacRemoteKeyDownAction,
  useMacRemoteWindowInputHandlers,
} from './useMacRemoteWindowInputHandlers';

describe('resolveMacRemoteKeyDownAction', () => {
  it('passes composing events directly to native IME textarea and refocuses without preventing', () => {
    expect(resolveMacRemoteKeyDownAction({
      isComposing: true,
      isPlainPrintable: true,
      hardwarePassthrough: false,
      isImeInputFocused: true,
    })).toBe('pass-to-ime');
    expect(resolveMacRemoteKeyDownAction({
      isComposing: true,
      isPlainPrintable: false,
      hardwarePassthrough: true,
      isImeInputFocused: false,
    })).toBe('refocus-ime-and-pass');
    expect(resolveMacRemoteKeyDownAction({
      isComposing: true,
      isPlainPrintable: true,
      hardwarePassthrough: false,
      isImeInputFocused: false,
    })).toBe('refocus-ime-and-pass');
    expect(resolveMacRemoteKeyDownAction({
      isComposing: true,
      isPlainPrintable: false,
      hardwarePassthrough: false,
      isImeInputFocused: false,
    })).toBe('refocus-ime-and-pass');
    expect(resolveMacRemoteKeyDownAction({
      isComposing: true,
      isPlainPrintable: true,
      hardwarePassthrough: true,
      isImeInputFocused: false,
    })).toBe('refocus-ime-and-pass');
  });

  it('passes plain printable keys through when the hidden IME textarea holds focus', () => {
    expect(resolveMacRemoteKeyDownAction({
      isComposing: false,
      isPlainPrintable: true,
      hardwarePassthrough: false,
      isImeInputFocused: true,
    })).toBe('pass-to-ime');
  });

  it('refocuses the hidden IME textarea and sends text when plain printable key lands on non-editable surface', () => {
    expect(resolveMacRemoteKeyDownAction({
      isComposing: false,
      isPlainPrintable: true,
      hardwarePassthrough: false,
      isImeInputFocused: false,
    })).toBe('refocus-ime-and-send-text');
  });

  it('sends bare modifiers on focused IME textarea without preventing native IME switching', () => {
    expect(resolveMacRemoteKeyDownAction({
      isComposing: false,
      isPlainPrintable: false,
      hardwarePassthrough: false,
      isImeInputFocused: true,
      isBareModifier: true,
    })).toBe('send-key-without-prevent');
  });

  it('ignores repeated bare modifier keydown events even in hardware mode', () => {
    expect(resolveMacRemoteKeyDownAction({
      isComposing: false,
      isPlainPrintable: false,
      hardwarePassthrough: false,
      isImeInputFocused: true,
      isBareModifier: true,
      isRepeat: true,
    })).toBe('ignore');
    expect(resolveMacRemoteKeyDownAction({
      isComposing: false,
      isPlainPrintable: false,
      hardwarePassthrough: true,
      isImeInputFocused: true,
      isBareModifier: true,
      isRepeat: true,
    })).toBe('ignore');
    expect(resolveMacRemoteKeyDownAction({
      isComposing: false,
      isPlainPrintable: false,
      hardwarePassthrough: false,
      isImeInputFocused: true,
      isBareModifier: false,
      isRepeat: true,
    })).toBe('prevent-and-send-key');
  });

  it('prevents default AppKit handling and sends control/modifier/hardware keys', () => {
    expect(resolveMacRemoteKeyDownAction({
      isComposing: false,
      isPlainPrintable: false,
      hardwarePassthrough: false,
      isImeInputFocused: true,
      isBareModifier: false,
    })).toBe('prevent-and-send-key');
    expect(resolveMacRemoteKeyDownAction({
      isComposing: false,
      isPlainPrintable: true,
      hardwarePassthrough: true,
      isImeInputFocused: false,
    })).toBe('prevent-and-send-key');
  });
});

describe('useMacRemoteWindowInputHandlers pointer dispatch', () => {
  it('delivers left-click down and up when activeTarget switches synchronously before React re-renders and pointerId is 0', () => {
    const sent: Array<{ event: Record<string, unknown>; lane?: string }> = [];
    const targetA = {
      streamTargetId: 'app-window:1:101',
      streamMode: 'interactive' as const,
      videoTarget: {
        kind: 'app-window' as const,
        appBundleId: 'com.test.a',
        pid: 1,
        windowId: '101',
        title: 'A',
        ownerName: 'A',
        windowBoundsTopLeftPx: { x: 0, y: 0, width: 800, height: 600 },
      },
      inputTarget: { kind: 'app-window' as const },
      focusPolicy: 'bring-to-focus' as const,
      inputRoute: 'os-event' as const,
      capture: {
        source: 'ScreenCaptureKit' as const,
        coordinateSpace: 'macos-top-left-px' as const,
        scale: 1,
        createdAt: '2026-12-26T00:00:00.000Z',
      },
    };
    const targetB = {
      ...targetA,
      streamTargetId: 'app-window:2:202',
      videoTarget: { ...targetA.videoTarget, pid: 2, windowId: '202', title: 'B', ownerName: 'B' },
    };

    let snapshotTarget = targetA;
    const client = {
      getSnapshot: () => ({ streamId: 'stream-1', activeTarget: snapshotTarget }),
      sendInput: vi.fn((event: Record<string, unknown>, lane?: string) => {
        sent.push({ event, lane });
      }),
      sendKeyboardInput: vi.fn(),
    } as unknown as MacRemoteWindowClient;

    const surface = document.createElement('div');
    vi.spyOn(surface, 'getBoundingClientRect').mockReturnValue({
      left: 0, top: 0, width: 800, height: 600, right: 800, bottom: 600, x: 0, y: 0, toJSON: () => ({}),
    });
    const video = document.createElement('video');
    Object.defineProperty(video, 'videoWidth', { value: 800 });
    Object.defineProperty(video, 'videoHeight', { value: 600 });
    vi.spyOn(video, 'getBoundingClientRect').mockReturnValue({
      left: 0, top: 0, width: 800, height: 600, right: 800, bottom: 600, x: 0, y: 0, toJSON: () => ({}),
    });
    const ime = document.createElement('textarea');

    const { result } = renderHook(() => useMacRemoteWindowInputHandlers({
      phase: 'streaming',
      active: true,
      streamId: 'stream-1',
      transport: null,
      activeTarget: targetA,
      displayMode: 'fit',
      clientRef: { current: client },
      surfaceRef: { current: surface },
      videoRef: { current: video },
      imeInputRef: { current: ime },
      onStageFocusedChange: vi.fn(),
    }));

    // Simulate focusStreamTarget() switching client snapshot to targetB synchronously
    // right before surfaceHandlers.onPointerDown runs (before React re-renders).
    snapshotTarget = targetB;
    const baseEvent = {
      pointerId: 0,
      button: 0,
      buttons: 1,
      clientX: 400,
      clientY: 300,
      shiftKey: false,
      altKey: false,
      ctrlKey: false,
      metaKey: false,
      preventDefault: vi.fn(),
      currentTarget: surface,
    };

    act(() => {
      result.current.surfaceHandlers.onPointerDown(baseEvent as never);
      result.current.surfaceHandlers.onPointerUp({ ...baseEvent, type: 'pointerup', buttons: 0 } as never);
    });

    expect(sent).toHaveLength(2);
    expect(sent[0]).toMatchObject({ lane: 'reliable', event: { kind: 'pointer', phase: 'down', button: 'left', pointerId: 1 } });
    expect(sent[1]).toMatchObject({ lane: 'reliable', event: { kind: 'pointer', phase: 'up', button: 'left', pointerId: 1 } });
  });
});

function createInputHarness() {
  const sendInput = vi.fn();
  const target: RemoteWindowStreamTargetManifest = {
    streamTargetId: 'win-1',
    videoTarget: {
      kind: 'app-window',
      appBundleId: 'com.example.App',
      pid: 42,
      windowId: '101',
      title: 'Example',
      windowBoundsTopLeftPx: { x: 0, y: 0, width: 800, height: 600 },
      cropRectTopLeftPx: { x: 0, y: 0, width: 800, height: 600 },
    },
    inputTarget: { kind: 'app-window' },
    streamMode: 'interactive',
    focusPolicy: 'bring-to-focus',
    inputRoute: 'os-event',
    capture: {
      source: 'ScreenCaptureKit',
      coordinateSpace: 'macos-top-left-px',
      scale: 1,
      createdAt: '2026-12-26T00:00:00.000Z',
    },
  };
  const client = {
    sendInput,
    getSnapshot: () => ({ streamId: 'stream-1', activeTarget: target }),
  } as unknown as MacRemoteWindowClient;
  const surface = document.createElement('div');
  surface.getBoundingClientRect = () => new DOMRect(0, 0, 800, 600);
  surface.setPointerCapture = vi.fn();
  surface.releasePointerCapture = vi.fn();
  surface.hasPointerCapture = vi.fn(() => true);
  const video = document.createElement('video');
  Object.defineProperty(video, 'videoWidth', { value: 800 });
  Object.defineProperty(video, 'videoHeight', { value: 600 });
  video.getBoundingClientRect = () => new DOMRect(0, 0, 800, 600);
  const imeInput = document.createElement('textarea');
  imeInput.focus = vi.fn();

  const { result } = renderHook(() =>
    useMacRemoteWindowInputHandlers({
      phase: 'streaming',
      streamId: 'stream-1',
      transport: null,
      activeTarget: target,
      displayMode: 'fit',
      clientRef: { current: client },
      surfaceRef: { current: surface },
      videoRef: { current: video },
      imeInputRef: { current: imeInput },
      onStageFocusedChange: vi.fn(),
    }),
  );

  const makePointerEvent = (type: string, init: Partial<ReactPointerEvent<HTMLDivElement>>) =>
    ({
      type,
      pointerId: 1,
      pointerType: 'touch',
      button: 0,
      buttons: type === 'pointerup' ? 0 : 1,
      clientX: 400,
      clientY: 300,
      shiftKey: false,
      altKey: false,
      ctrlKey: false,
      metaKey: false,
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
      currentTarget: surface,
      ...init,
    }) as unknown as ReactPointerEvent<HTMLDivElement>;

  return { sendInput, handlers: result.current.surfaceHandlers, makePointerEvent };
}

describe('useMacRemoteWindowInputHandlers touch scroll recognition', () => {
  it('emits scroll start/update/end on vertical touch swipe with zero pointer down events', () => {
    vi.useFakeTimers();
    try {
      const { sendInput, handlers, makePointerEvent } = createInputHarness();
      act(() => {
        handlers.onPointerDown(makePointerEvent('pointerdown', { pointerId: 7, pointerType: 'touch', clientX: 400, clientY: 300 }));
        vi.advanceTimersByTime(300);
        handlers.onPointerMove(makePointerEvent('pointermove', { pointerId: 7, pointerType: 'touch', clientX: 400, clientY: 220 }));
        handlers.onPointerMove(makePointerEvent('pointermove', { pointerId: 7, pointerType: 'touch', clientX: 400, clientY: 180 }));
        handlers.onPointerUp(makePointerEvent('pointerup', { pointerId: 7, pointerType: 'touch', clientX: 400, clientY: 180 }));
      });
      const events = sendInput.mock.calls.map((c) => c[0]);
      expect(events.map((ev) => [ev.kind, ev.phase])).toEqual([
        ['scroll', 'start'],
        ['scroll', 'update'],
        ['scroll', 'end'],
      ]);
      expect(events[0].deltaY).toBe(80);
      expect(events[1].deltaY).toBe(40);
    } finally {
      vi.useRealTimers();
    }
  });

  it('emits click on quick touch tap without pointer down/up', () => {
    vi.useFakeTimers();
    try {
      const { sendInput, handlers, makePointerEvent } = createInputHarness();
      act(() => {
        handlers.onPointerDown(makePointerEvent('pointerdown', { pointerId: 8, pointerType: 'touch', clientX: 400, clientY: 300 }));
        vi.advanceTimersByTime(100);
        handlers.onPointerUp(makePointerEvent('pointerup', { pointerId: 8, pointerType: 'touch', clientX: 402, clientY: 301 }));
      });
      expect(sendInput.mock.calls.map((c) => c[0])).toEqual([
        expect.objectContaining({ kind: 'click', button: 'left', clickCount: 1 }),
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('starts drag selection on stationary 500ms touch long-press and releases on pointerup', () => {
    vi.useFakeTimers();
    try {
      const { sendInput, handlers, makePointerEvent } = createInputHarness();
      act(() => {
        handlers.onPointerDown(makePointerEvent('pointerdown', { pointerId: 9, pointerType: 'touch', clientX: 400, clientY: 300 }));
        vi.advanceTimersByTime(520);
        handlers.onPointerMove(makePointerEvent('pointermove', { pointerId: 9, pointerType: 'touch', clientX: 480, clientY: 340 }));
        handlers.onPointerUp(makePointerEvent('pointerup', { pointerId: 9, pointerType: 'touch', clientX: 480, clientY: 340 }));
      });
      expect(sendInput.mock.calls.map((c) => c[0])).toEqual([
        expect.objectContaining({ kind: 'pointer', phase: 'down', button: 'left', buttons: 1 }),
        expect.objectContaining({ kind: 'pointer', phase: 'move', button: 'left', buttons: 1 }),
        expect.objectContaining({ kind: 'pointer', phase: 'up', button: 'left', buttons: 0 }),
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('preserves immediate pointer down/move/up for mouse drags', () => {
    const { sendInput, handlers, makePointerEvent } = createInputHarness();
    act(() => {
      handlers.onPointerDown(makePointerEvent('pointerdown', { pointerId: 10, pointerType: 'mouse', clientX: 400, clientY: 300 }));
      handlers.onPointerMove(makePointerEvent('pointermove', { pointerId: 10, pointerType: 'mouse', clientX: 460, clientY: 320 }));
      handlers.onPointerUp(makePointerEvent('pointerup', { pointerId: 10, pointerType: 'mouse', clientX: 460, clientY: 320 }));
    });
    expect(sendInput.mock.calls.map((c) => c[0])).toEqual([
      expect.objectContaining({ kind: 'pointer', phase: 'down', button: 'left', buttons: 1 }),
      expect.objectContaining({ kind: 'pointer', phase: 'move', button: 'left', buttons: 1 }),
      expect.objectContaining({ kind: 'pointer', phase: 'up', button: 'left', buttons: 0 }),
    ]);
  });
});
