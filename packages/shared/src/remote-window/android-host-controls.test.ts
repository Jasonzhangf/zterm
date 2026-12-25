import { describe, expect, it } from 'vitest';
import {
  ANDROID_HOST_QUICK_ACTIONS,
  buildDragSwipePointerEvents,
  buildVirtualPinchPointerEvents,
  isAndroidRemoteTarget,
  resolveAndroidStageAspectRatio,
} from './android-host-controls';

describe('android host controls operators', () => {
  it('detects Android remote targets by videoTarget.kind or capture.coordinateSpace', () => {
    expect(isAndroidRemoteTarget({ videoTarget: { kind: 'android-display' } })).toBe(true);
    expect(isAndroidRemoteTarget({ capture: { coordinateSpace: 'android-display-px' } })).toBe(true);
    expect(
      isAndroidRemoteTarget({
        videoTarget: { kind: 'app-window' },
        capture: { coordinateSpace: 'macos-top-left-px' },
      }),
    ).toBe(false);
    expect(isAndroidRemoteTarget(null)).toBe(false);
    expect(isAndroidRemoteTarget(undefined)).toBe(false);
  });

  it('exposes a frozen quick-action table covering all 10 Android actions', () => {
    expect(Object.isFrozen(ANDROID_HOST_QUICK_ACTIONS)).toBe(true);
    expect(ANDROID_HOST_QUICK_ACTIONS.map((entry) => entry.action)).toEqual([
      'back',
      'home',
      'recents',
      'notifications',
      'quick-settings',
      'lock',
      'power',
      'volume-up',
      'volume-down',
      'rotate',
    ]);
    for (const entry of ANDROID_HOST_QUICK_ACTIONS) {
      expect(Object.isFrozen(entry)).toBe(true);
      expect(entry.label.length).toBeGreaterThan(0);
      expect(entry.shortLabel.length).toBeGreaterThan(0);
    }
  });

  it('resolves portrait and landscape aspect ratios honoring displayRotationDeg', () => {
    const portrait = {
      sourcePixelWidth: 1080,
      sourcePixelHeight: 2400,
    };
    expect(resolveAndroidStageAspectRatio({ ...portrait, displayRotationDeg: 0 })).toBeCloseTo(1080 / 2400, 6);
    expect(resolveAndroidStageAspectRatio({ ...portrait, displayRotationDeg: 180 })).toBeCloseTo(1080 / 2400, 6);
    expect(resolveAndroidStageAspectRatio({ ...portrait, displayRotationDeg: 90 })).toBeCloseTo(2400 / 1080, 6);
    expect(resolveAndroidStageAspectRatio({ ...portrait, displayRotationDeg: 270 })).toBeCloseTo(2400 / 1080, 6);
    expect(
      resolveAndroidStageAspectRatio({
        videoTarget: { windowBoundsTopLeftPx: { width: 900, height: 1800 } },
        displayRotationDeg: 90,
      }),
    ).toBeCloseTo(2, 6);
    expect(resolveAndroidStageAspectRatio(null)).toBeCloseTo(9 / 16, 6);
    expect(resolveAndroidStageAspectRatio({ displayRotationDeg: 90 })).toBeCloseTo(16 / 9, 6);
  });

  it('builds symmetric clamped 2-finger pinch sequences with paired pointer IDs', () => {
    const events = buildVirtualPinchPointerEvents({
      centerNormX: 0.5,
      centerNormY: 0.5,
      startSpread: 0.2,
      endSpread: 1.4,
      steps: 3,
      basePointerId: 20,
    });
    // 2 down + 3*2 move + 2 up = 10 events
    expect(events).toHaveLength(10);
    expect(events[0]).toMatchObject({ kind: 'pointer', phase: 'down', pointerId: 20, button: 'left', buttons: 1 });
    expect(events[1]).toMatchObject({ kind: 'pointer', phase: 'down', pointerId: 21, button: 'left', buttons: 1 });
    expect(events[0].normalizedX).toBeCloseTo(0.4, 6);
    expect(events[1].normalizedX).toBeCloseTo(0.6, 6);

    // Ends clamped cleanly to [0, 1]
    expect(events[8]).toMatchObject({ kind: 'pointer', phase: 'up', pointerId: 20, button: 'none', buttons: 0, normalizedX: 0 });
    expect(events[9]).toMatchObject({ kind: 'pointer', phase: 'up', pointerId: 21, button: 'none', buttons: 0, normalizedX: 1 });

    for (const ev of events) {
      expect(ev.normalizedX).toBeGreaterThanOrEqual(0);
      expect(ev.normalizedX).toBeLessThanOrEqual(1);
      expect(ev.normalizedY).toBeGreaterThanOrEqual(0);
      expect(ev.normalizedY).toBeLessThanOrEqual(1);
    }
  });

  it('builds clean single-finger swipe pointer sequences clamped to [0, 1]', () => {
    const events = buildDragSwipePointerEvents({
      startNormX: 0.5,
      startNormY: 1.2,
      endNormX: 0.5,
      endNormY: -0.1,
      steps: 4,
      pointerId: 7,
      viewportWidth: 1000,
      viewportHeight: 2000,
    });
    // 1 down + 4 move + 1 up = 6 events
    expect(events).toHaveLength(6);
    expect(events[0]).toEqual({
      kind: 'pointer',
      phase: 'down',
      pointerId: 7,
      button: 'left',
      buttons: 1,
      x: 500,
      y: 2000,
      normalizedX: 0.5,
      normalizedY: 1,
    });
    expect(events[2].normalizedY).toBeCloseTo(0.5, 6);
    expect(events[5]).toEqual({
      kind: 'pointer',
      phase: 'up',
      pointerId: 7,
      button: 'none',
      buttons: 0,
      x: 500,
      y: 0,
      normalizedX: 0.5,
      normalizedY: 0,
    });
  });
});
