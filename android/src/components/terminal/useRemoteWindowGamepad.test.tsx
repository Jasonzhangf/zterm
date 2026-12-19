// @vitest-environment jsdom

import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useRemoteWindowGamepad } from './useRemoteWindowGamepad';

describe('useRemoteWindowGamepad', () => {
  const originalGetGamepads = navigator.getGamepads;
  const originalRaf = window.requestAnimationFrame;
  const originalCancelRaf = window.cancelAnimationFrame;

  afterEach(() => {
    cleanup();
    delete window.ZTermGamepad;
    Object.defineProperty(navigator, 'getGamepads', {
      configurable: true,
      value: originalGetGamepads,
    });
    window.requestAnimationFrame = originalRaf;
    window.cancelAnimationFrame = originalCancelRaf;
    vi.restoreAllMocks();
  });

  it('does not spin a requestAnimationFrame loop when zero gamepads are connected', () => {
    Object.defineProperty(navigator, 'getGamepads', {
      configurable: true,
      value: vi.fn(() => []),
    });
    const rafSpy = vi.fn(() => 1);
    window.requestAnimationFrame = rafSpy;

    renderHook(() => useRemoteWindowGamepad({
      active: true,
      appForegroundActive: true,
      dispatchEvents: vi.fn(() => true),
    }));

    expect(rafSpy).not.toHaveBeenCalled();
  });

  it('starts requestAnimationFrame polling only while a Web gamepad is connected and stops on disconnect', () => {
    let pads: Array<Gamepad | null> = [];
    Object.defineProperty(navigator, 'getGamepads', {
      configurable: true,
      value: vi.fn(() => pads),
    });
    const scheduled = new Map<number, FrameRequestCallback>();
    let pollScheduleCount = 0;
    let nextId = 1;
    window.requestAnimationFrame = vi.fn((cb: FrameRequestCallback) => {
      const id = nextId++;
      if (cb.name === 'poll') {
        pollScheduleCount += 1;
        scheduled.set(id, cb);
      }
      return id;
    });
    window.cancelAnimationFrame = vi.fn((id: number) => {
      scheduled.delete(id);
    });

    const dispatchEvents = vi.fn(() => true);
    renderHook(() => useRemoteWindowGamepad({
      active: true,
      appForegroundActive: true,
      dispatchEvents,
    }));
    expect(pollScheduleCount).toBe(0);
    expect(scheduled.size).toBe(0);

    pads = [{
      index: 1,
      id: 'Test Pad',
      connected: true,
      axes: [0, 0, 0, 0],
      buttons: Array.from({ length: 16 }, () => ({ pressed: false, touched: false, value: 0 })),
      mapping: 'standard',
      timestamp: 1,
      hapticActuators: [],
      vibrationActuator: null as unknown as GamepadHapticActuator,
    } as unknown as Gamepad];

    act(() => {
      window.dispatchEvent(new Event('gamepadconnected'));
    });
    expect(pollScheduleCount).toBe(1);
    expect(scheduled.size).toBe(1);

    // Run one RAF tick so poll observes the connected pad and populates lastStatesRef.
    act(() => {
      const [id, cb] = Array.from(scheduled.entries())[0]!;
      scheduled.delete(id);
      cb(16);
    });
    expect(scheduled.size).toBe(1);
    expect(dispatchEvents).toHaveBeenCalledWith([
      expect.objectContaining({ kind: 'gamepad', connected: true, padIndex: 1 }),
    ]);

    pads = [];
    act(() => {
      window.dispatchEvent(new Event('gamepaddisconnected'));
    });
    expect(scheduled.size).toBe(0);
    expect(dispatchEvents).toHaveBeenLastCalledWith([
      expect.objectContaining({ kind: 'gamepad', connected: false, padIndex: 1 }),
    ]);
  });

  it('skips initial navigator.getGamepads() when native ZTermGamepad bridge is present and still activates on gamepadconnected', () => {
    let pads: Array<Gamepad | null> = [];
    const getGamepadsSpy = vi.fn(() => pads);
    Object.defineProperty(navigator, 'getGamepads', {
      configurable: true,
      value: getGamepadsSpy,
    });
    const scheduled: FrameRequestCallback[] = [];
    window.requestAnimationFrame = vi.fn((cb: FrameRequestCallback) => {
      scheduled.push(cb);
      return scheduled.length;
    });
    window.ZTermGamepad = { setCaptureActive: vi.fn() };

    renderHook(() => useRemoteWindowGamepad({
      active: true,
      appForegroundActive: true,
      dispatchEvents: vi.fn(() => true),
    }));

    expect(getGamepadsSpy).not.toHaveBeenCalled();
    expect(scheduled).toHaveLength(0);

    pads = [{
      index: 0,
      id: 'Web Pad',
      connected: true,
      axes: [0, 0, 0, 0],
      buttons: Array.from({ length: 16 }, () => ({ pressed: false, touched: false, value: 0 })),
      mapping: 'standard',
      timestamp: 1,
      hapticActuators: [],
      vibrationActuator: null as unknown as GamepadHapticActuator,
    } as unknown as Gamepad];

    act(() => {
      window.dispatchEvent(new Event('gamepadconnected'));
    });

    expect(getGamepadsSpy).toHaveBeenCalled();
    expect(scheduled.length).toBeGreaterThan(0);
  });

  it('keeps native capture active when inactive instances mount/unmount alongside an active consumer', () => {
    const setCaptureActive = vi.fn();
    window.ZTermGamepad = { setCaptureActive };
    const activeDispatch = vi.fn(() => true);
    const inactiveDispatch = vi.fn(() => true);

    const activeHook = renderHook(() => useRemoteWindowGamepad({
      active: true,
      appForegroundActive: true,
      dispatchEvents: activeDispatch,
    }));
    expect(setCaptureActive).toHaveBeenLastCalledWith(true);
    setCaptureActive.mockClear();

    const inactiveHook = renderHook(() => useRemoteWindowGamepad({
      active: false,
      appForegroundActive: true,
      dispatchEvents: inactiveDispatch,
    }));
    expect(setCaptureActive).not.toHaveBeenCalled();

    act(() => {
      window.__ztermNativeGamepadEvent?.({
        kind: 'gamepad',
        padIndex: 0,
        connected: true,
        buttons: 0x1000,
        leftTrigger: 0,
        rightTrigger: 0,
        thumbLx: 0,
        thumbLy: 0,
        thumbRx: 0,
        thumbRy: 0,
      }, 'BT Pad');
    });
    expect(activeDispatch).toHaveBeenCalledTimes(1);
    expect(inactiveDispatch).not.toHaveBeenCalled();

    inactiveHook.unmount();
    expect(setCaptureActive).not.toHaveBeenCalled();
    expect(window.__ztermNativeGamepadEvent).toBeTypeOf('function');

    activeHook.unmount();
    expect(setCaptureActive).toHaveBeenLastCalledWith(false);
    expect(window.__ztermNativeGamepadEvent).toBeUndefined();
    expect(activeDispatch).toHaveBeenLastCalledWith([
      expect.objectContaining({ kind: 'gamepad', padIndex: 0, connected: false }),
    ]);
  });
});
