// @vitest-environment jsdom
import { useRef, useState } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  VIRTUAL_CONTROLS_STORAGE_KEY,
  VIRTUAL_MOUSE_IDLE_SHRINK_MS,
  createDefaultVirtualControlsState,
  remoteVirtualControlsCommandChannel,
  remoteVirtualControlsSignalChannel,
  toggleVirtualControlCollapsed,
} from '@zterm/shared';
import {
  RemoteWindowVirtualControlsOverlay,
  RemoteWindowZoomResetPill,
  useVirtualControlsNeedsCursor,
} from './RemoteWindowVirtualControlsOverlay';
import {
  resolveVirtualCursorStageStyle,
  resolveVirtualMouseAbsoluteCoords,
} from './remote-window-virtual-mouse';
import type { RemoteWindowTouchSurfaceGeometry } from '../../lib/remote-window-touch-action-runtime';

beforeEach(() => {
  window.localStorage.clear();
});

afterEach(cleanup);

const GEOMETRY: RemoteWindowTouchSurfaceGeometry = {
  surfaceRect: { left: 0, top: 0, width: 400, height: 800 },
  contentRect: { left: 0, top: 0, width: 400, height: 800 },
  sourceRect: { x: 0, y: 0, width: 1920, height: 1080 },
};

describe('RemoteWindowVirtualControlsOverlay', () => {
  it('mounts as an independent portal layer with built-in RustDesk controls, drag placement, profiles, and persistence', () => {
    const emit = vi.fn();
    const setPos = vi.fn();
    const posRef = { current: { normX: 0.5, normY: 0.5 } };

    function CursorProbe() {
      const needsCursor = useVirtualControlsNeedsCursor();
      return <span data-testid="cursor-probe" data-needs-cursor={String(needsCursor)} />;
    }

    const view = render(
      <>
        <CursorProbe />
        <RemoteWindowVirtualControlsOverlay
          virtualMousePosRef={posRef}
          setVirtualMousePos={setPos}
          resolveSurfaceInputGeometry={() => GEOMETRY}
          emitRemoteWindowActionInput={emit}
          publishRemoteWindowInputContext={vi.fn()}
        />
      </>,
    );

    // Mounted into document.body as an independent layer, outside host container
    expect(view.container.querySelector('[data-testid="remote-window-virtual-space-layer"]')).toBeNull();
    const spaceLayer = screen.getByTestId('remote-window-virtual-space-layer');
    expect(spaceLayer.getAttribute('data-layer')).toBe('independent');

    // By default only the collapsed virtual-mouse ball shows, and cursor stays hidden (touch mode)
    expect(screen.getByTestId('virtual-mouse-collapsed-ball')).toBeTruthy();
    expect(screen.getByTestId('cursor-probe').getAttribute('data-needs-cursor')).toBe('false');
    for (const id of ['virtual-wheel', 'key-esc', 'key-tab', 'key-ctrl', 'key-alt', 'key-shift', 'key-enter']) {
      expect(screen.queryByTestId(`virtual-widget-${id}`)).toBeNull();
    }

    // Expanding virtual mouse enables the virtual cursor
    fireEvent.pointerDown(screen.getByTestId('virtual-mouse-collapsed-ball'), { pointerId: 1, clientX: 50, clientY: 50 });
    fireEvent.pointerUp(screen.getByTestId('virtual-mouse-collapsed-ball'), { pointerId: 1, clientX: 50, clientY: 50 });
    expect(screen.getByTestId('virtual-mouse-expanded')).toBeTruthy();
    expect(screen.getByTestId('cursor-probe').getAttribute('data-needs-cursor')).toBe('true');

    // Apply RustDesk standard profile in edit mode so all mouse/key widgets can be exercised
    act(() => { remoteVirtualControlsCommandChannel.publish('toggle-edit'); });
    fireEvent.click(screen.getByTestId('virtual-profile-rustdesk-standard'));
    fireEvent.click(screen.getByTestId('virtual-controls-done-button'));
    for (const id of ['virtual-mouse', 'virtual-wheel', 'key-esc', 'key-tab', 'key-ctrl', 'key-alt', 'key-shift', 'key-enter']) {
      expect(screen.getByTestId(`virtual-widget-${id}`)).toBeTruthy();
    }

    // Left/right click + wheel tap + rolling wheel strip drag
    fireEvent.click(screen.getByTestId('virtual-mouse-left-button'));
    expect(emit).toHaveBeenCalledWith(expect.objectContaining({ kind: 'click', button: 'left' }), 'reliable');

    fireEvent.click(screen.getByTestId('virtual-mouse-right-button'));
    expect(emit).toHaveBeenCalledWith(expect.objectContaining({ kind: 'click', button: 'right' }), 'reliable');

    fireEvent.click(screen.getByTestId('virtual-mouse-wheel-down'));
    expect(emit).toHaveBeenCalledWith(expect.objectContaining({ kind: 'scroll', deltaY: 120 }), 'continuous');

    const wheelStrip = screen.getByTestId('virtual-mouse-wheel-strip');
    const offsetBeforeWheelDrag = wheelStrip.getAttribute('data-wheel-offset');
    fireEvent.pointerDown(wheelStrip, { pointerId: 10, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(wheelStrip, { pointerId: 10, clientX: 10, clientY: 30 });
    fireEvent.pointerUp(wheelStrip, { pointerId: 10, clientX: 10, clientY: 30 });
    expect(emit).toHaveBeenCalledWith(expect.objectContaining({ kind: 'scroll', deltaY: 160 }), 'continuous');
    expect(wheelStrip.getAttribute('data-wheel-offset')).not.toBe(offsetBeforeWheelDrag);

    // Expanded mouse lower body drag moves BOTH mouse widget + cursor, while quick tap fires left click
    const spaceLayerRectSpy = vi.spyOn(spaceLayer, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      top: 0,
      width: 400,
      height: 800,
      right: 400,
      bottom: 800,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    } as DOMRect);
    const touchpad = screen.getByTestId('virtual-mouse-touchpad');
    setPos.mockClear();
    emit.mockClear();
    fireEvent.pointerDown(touchpad, { pointerId: 11, clientX: 300, clientY: 400 });
    fireEvent.pointerMove(touchpad, { pointerId: 11, clientX: 260, clientY: 360 });
    fireEvent.pointerUp(touchpad, { pointerId: 11, clientX: 260, clientY: 360 });
    // Following click synthesized after a drag must be suppressed
    fireEvent.click(touchpad);
    expect(setPos).toHaveBeenCalled();
    expect(emit).toHaveBeenCalledWith(expect.objectContaining({ kind: 'pointer', phase: 'move' }), 'continuous');
    expect(emit).not.toHaveBeenCalledWith(expect.objectContaining({ kind: 'click', button: 'left' }), 'reliable');

    emit.mockClear();
    fireEvent.pointerDown(touchpad, { pointerId: 12, clientX: 260, clientY: 360 });
    fireEvent.pointerUp(touchpad, { pointerId: 12, clientX: 261, clientY: 361 });
    fireEvent.click(touchpad);
    expect(emit).toHaveBeenCalledWith(expect.objectContaining({ kind: 'click', button: 'left' }), 'reliable');
    spaceLayerRectSpy.mockRestore();

    // Drag lock toggle
    fireEvent.click(screen.getByTestId('virtual-mouse-drag-lock'));
    expect(emit).toHaveBeenCalledWith(expect.objectContaining({ kind: 'pointer', phase: 'down', button: 'left' }), 'reliable');
    fireEvent.click(screen.getByTestId('virtual-mouse-drag-lock'));
    expect(emit).toHaveBeenCalledWith(expect.objectContaining({ kind: 'pointer', phase: 'up', button: 'left' }), 'reliable');

    // Latched modifier + key and latched modifier + click
    emit.mockClear();
    fireEvent.pointerDown(screen.getByRole('button', { name: '虚拟按键 Ctrl' }), { pointerId: 13, clientX: 30, clientY: 400 });
    fireEvent.pointerUp(screen.getByRole('button', { name: '虚拟按键 Ctrl' }), { pointerId: 13, clientX: 30, clientY: 400 });
    fireEvent.pointerDown(screen.getByRole('button', { name: '虚拟按键 Esc' }), { pointerId: 14, clientX: 30, clientY: 250 });
    fireEvent.pointerUp(screen.getByRole('button', { name: '虚拟按键 Esc' }), { pointerId: 14, clientX: 30, clientY: 250 });
    expect(emit).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'key', phase: 'down', key: 'Escape', ctrlKey: true }),
      'reliable',
    );
    emit.mockClear();
    fireEvent.click(screen.getByTestId('virtual-mouse-left-button'));
    expect(emit).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ kind: 'key', phase: 'down', code: 'ControlLeft', ctrlKey: true }),
      'reliable',
    );
    expect(emit).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ kind: 'click', button: 'left' }),
      'reliable',
    );
    expect(emit).toHaveBeenNthCalledWith(
      3,
      expect.objectContaining({ kind: 'key', phase: 'up', code: 'ControlLeft', ctrlKey: true }),
      'reliable',
    );

    // Collapse and expand virtual mouse (cursor toggles off on shrink and on when expanded)
    fireEvent.click(screen.getByTestId('virtual-mouse-collapse-button'));
    expect(screen.getByTestId('virtual-mouse-collapsed-ball')).toBeTruthy();
    expect(screen.getByTestId('cursor-probe').getAttribute('data-needs-cursor')).toBe('false');
    fireEvent.pointerDown(screen.getByTestId('virtual-mouse-collapsed-ball'), { pointerId: 2, clientX: 50, clientY: 50 });
    fireEvent.pointerUp(screen.getByTestId('virtual-mouse-collapsed-ball'), { pointerId: 2, clientX: 50, clientY: 50 });
    expect(screen.getByTestId('virtual-mouse-expanded')).toBeTruthy();
    expect(screen.getByTestId('cursor-probe').getAttribute('data-needs-cursor')).toBe('true');

    // Independent floating dock handle & quick-edit pills are moved into the top-level menu
    expect(screen.queryByTestId('virtual-space-dock-handle')).toBeNull();
    expect(screen.queryByTestId('virtual-space-quick-edit-toggle')).toBeNull();

    // Open controls via the menu command channel, toggle opacity & visibility cleanly
    act(() => { remoteVirtualControlsCommandChannel.publish('toggle-opacity'); });
    act(() => { remoteVirtualControlsCommandChannel.publish('toggle-visible'); });
    expect(screen.queryByTestId('remote-window-virtual-controls-overlay')).toBeNull();

    // Enter edit mode via menu command channel (auto-shows widgets), switch profile to dpad-game
    act(() => { remoteVirtualControlsCommandChannel.publish('toggle-edit'); });
    expect(screen.getByTestId('virtual-controls-edit-bar')).toBeTruthy();
    expect(screen.getByTestId('remote-window-virtual-controls-overlay')).toBeTruthy();

    fireEvent.click(screen.getByTestId('virtual-profile-dpad-game'));
    expect(screen.getByTestId('virtual-dpad-virtual-dpad')).toBeTruthy();

    // Reposition a widget via drag in edit mode and verify persisted coordinate
    vi.spyOn(spaceLayer, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      top: 0,
      width: 400,
      height: 800,
      right: 400,
      bottom: 800,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    } as DOMRect);
    const dpadWidget = screen.getByTestId('virtual-widget-virtual-dpad');
    fireEvent.pointerDown(dpadWidget, { pointerId: 5, clientX: 320, clientY: 640 });
    fireEvent.pointerMove(dpadWidget, { pointerId: 5, clientX: 100, clientY: 400 });
    fireEvent.pointerUp(dpadWidget, { pointerId: 5, clientX: 100, clientY: 400 });

    const persisted = JSON.parse(window.localStorage.getItem(VIRTUAL_CONTROLS_STORAGE_KEY)!);
    const movedDpad = persisted.widgets.find((w: { id: string }) => w.id === 'virtual-dpad');
    expect(movedDpad.xPct).toBe(0.25);
    expect(movedDpad.yPct).toBe(0.52);

    // Add preset and custom key
    fireEvent.click(screen.getByTestId('virtual-controls-add-button'));
    fireEvent.click(screen.getByTestId('virtual-preset-key-maximize'));
    expect(screen.getByTestId('virtual-widget-key-maximize')).toBeTruthy();
    fireEvent.click(screen.getByTestId('virtual-custom-key-add'));
    fireEvent.click(screen.getByTestId('virtual-controls-done-button'));

    // Test D-pad ArrowUp after finishing edit
    fireEvent.pointerDown(screen.getByRole('button', { name: 'ArrowUp' }), { pointerId: 15, clientX: 320, clientY: 600 });
    fireEvent.pointerUp(screen.getByRole('button', { name: 'ArrowUp' }), { pointerId: 15, clientX: 320, clientY: 600 });
    expect(emit).toHaveBeenCalledWith(expect.objectContaining({ kind: 'key', phase: 'down', key: 'ArrowUp' }), 'reliable');

    // Open edit mode via menu command channel and reset to minimal-touch defaults
    act(() => { remoteVirtualControlsCommandChannel.publish('toggle-edit'); });
    fireEvent.click(screen.getByTestId('virtual-controls-reset-button'));
    expect(screen.queryByTestId('virtual-widget-key-maximize')).toBeNull();
    expect(screen.queryByTestId('virtual-widget-virtual-wheel')).toBeNull();
    expect(screen.getByTestId('virtual-mouse-collapsed-ball')).toBeTruthy();
    expect(screen.getByTestId('cursor-probe').getAttribute('data-needs-cursor')).toBe('false');
  });

  it('maps virtual mouse coordinates inside focused workspace atlas crop slots', () => {
    const atlasGeometry: RemoteWindowTouchSurfaceGeometry = {
      surfaceRect: { left: 0, top: 0, width: 400, height: 800 },
      contentRect: { left: 0, top: 0, width: 400, height: 800 },
      sourceRect: { x: 960, y: 540, width: 960, height: 540 },
      atlasNormCrop: { nx: 0.5, ny: 0.5, nw: 0.5, nh: 0.5 },
    };
    const coords = resolveVirtualMouseAbsoluteCoords({ normX: 0.5, normY: 0.5 }, atlasGeometry);
    expect(coords.normalizedX).toBe(0.75);
    expect(coords.normalizedY).toBe(0.75);
    expect(coords.x).toBe(1440);
    expect(coords.y).toBe(810);
  });

  it('anchors the virtual mouse top-left tip against letterboxed contentRect without drift', () => {
    const letterboxed: RemoteWindowTouchSurfaceGeometry = {
      surfaceRect: { left: 10, top: 20, width: 400, height: 800 },
      contentRect: { left: 0, top: 100, width: 400, height: 400 },
      sourceRect: { x: 0, y: 0, width: 1200, height: 1200 },
    };
    const emit = vi.fn();
    const setPos = vi.fn();
    const posRef = { current: { normX: 0.5, normY: 0.5 } };
    window.localStorage.setItem(VIRTUAL_CONTROLS_STORAGE_KEY, JSON.stringify({
      version: 1,
      visible: true,
      profileId: 'minimal-touch',
      opacityMode: 'standard',
      widgets: [{ id: 'virtual-mouse', kind: 'virtual-mouse', label: '虚拟鼠标', xPct: 0.5, yPct: 0.5, collapsed: false }],
    }));
    const { container } = render(
      <RemoteWindowVirtualControlsOverlay
        virtualMousePosRef={posRef}
        setVirtualMousePos={setPos}
        resolveSurfaceInputGeometry={() => letterboxed}
        emitRemoteWindowActionInput={emit}
        publishRemoteWindowInputContext={vi.fn()}
      />,
    );
    const spaceLayer = screen.getByTestId('remote-window-virtual-space-layer');
    vi.spyOn(spaceLayer, 'getBoundingClientRect').mockReturnValue({
      left: 10, top: 20, width: 400, height: 800, right: 410, bottom: 820, x: 10, y: 20, toJSON: () => ({}),
    } as DOMRect);
    emit.mockClear();
    setPos.mockClear();
    fireEvent.click(screen.getByTestId('virtual-mouse-left-button'));
    // Center = (210, 420); tip = (147, 332); content origin = (10, 120), size = (400, 400)
    expect(setPos).toHaveBeenCalledWith({ normX: (147 - 10) / 400, normY: (332 - 120) / 400 });
    expect(emit).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'click',
      button: 'left',
      normalizedX: (147 - 10) / 400,
      normalizedY: (332 - 120) / 400,
    }), 'reliable');
    void container;
  });

  it('allows short-press dragging shrunk mouse and top drag handle, long-press moving fixed buttons, and open/close edit mode', () => {
    vi.useFakeTimers();
    try {
      const emit = vi.fn();
      const setPos = vi.fn();
      const posRef = { current: { normX: 0.5, normY: 0.5 } };

      render(
        <RemoteWindowVirtualControlsOverlay
          virtualMousePosRef={posRef}
          setVirtualMousePos={setPos}
          resolveSurfaceInputGeometry={() => GEOMETRY}
          emitRemoteWindowActionInput={emit}
          publishRemoteWindowInputContext={vi.fn()}
        />,
      );

      const spaceLayer = screen.getByTestId('remote-window-virtual-space-layer');
      vi.spyOn(spaceLayer, 'getBoundingClientRect').mockReturnValue({
        left: 0, top: 0, width: 400, height: 800, right: 400, bottom: 800, x: 0, y: 0, toJSON: () => ({}),
      } as DOMRect);

      // 1. Default collapsed mouse ball moves widget on short-press drag without moving remote cursor, and expands on quick tap.
      const ball = screen.getByTestId('virtual-mouse-collapsed-ball');
      fireEvent.pointerDown(ball, { pointerId: 21, clientX: 336, clientY: 432 });
      fireEvent.pointerMove(ball, { pointerId: 21, clientX: 120, clientY: 320 });
      fireEvent.pointerUp(ball, { pointerId: 21, clientX: 120, clientY: 320 });
      expect(setPos).not.toHaveBeenCalled();
      expect(screen.getByTestId('virtual-mouse-collapsed-ball')).toBeTruthy();
      let persisted = JSON.parse(window.localStorage.getItem(VIRTUAL_CONTROLS_STORAGE_KEY)!);
      expect(persisted.widgets.find((w: { id: string }) => w.id === 'virtual-mouse')).toMatchObject({
        xPct: 0.3,
        yPct: 0.4,
        collapsed: true,
      });

      // Quick tap expands it back and pins cursor tip strictly at the top-left corner (center - 63, center - 88)
      setPos.mockClear();
      emit.mockClear();
      fireEvent.pointerDown(ball, { pointerId: 22, clientX: 120, clientY: 320 });
      fireEvent.pointerUp(ball, { pointerId: 22, clientX: 121, clientY: 321 });
      expect(screen.getByTestId('virtual-mouse-expanded')).toBeTruthy();
      expect(setPos).toHaveBeenCalledWith({ normX: (120 - 63) / 400, normY: (320 - 88) / 800 });
      expect(emit).toHaveBeenCalledWith(expect.objectContaining({ kind: 'pointer', phase: 'move' }), 'continuous');

      // Idle auto-shrink resets timer on activity, then collapses when idle
      act(() => { vi.advanceTimersByTime(VIRTUAL_MOUSE_IDLE_SHRINK_MS - 3000); });
      expect(screen.getByTestId('virtual-mouse-expanded')).toBeTruthy();
      fireEvent.click(screen.getByTestId('virtual-mouse-wheel-down'));
      act(() => { vi.advanceTimersByTime(VIRTUAL_MOUSE_IDLE_SHRINK_MS - 3000); });
      expect(screen.getByTestId('virtual-mouse-expanded')).toBeTruthy();
      act(() => { vi.advanceTimersByTime(3100); });
      expect(screen.getByTestId('virtual-mouse-collapsed-ball')).toBeTruthy();

      // Tap ball to expand again for drag handle, body drag, wheel isolation & edit tests
      const shrunkAgain = screen.getByTestId('virtual-mouse-collapsed-ball');
      fireEvent.pointerDown(shrunkAgain, { pointerId: 220, clientX: 120, clientY: 320 });
      fireEvent.pointerUp(shrunkAgain, { pointerId: 220, clientX: 120, clientY: 320 });
      expect(screen.getByTestId('virtual-mouse-expanded')).toBeTruthy();

      // 2. Expanded virtual mouse top drag handle moves widget AND keeps cursor strictly pinned at its top-left corner
      setPos.mockClear();
      emit.mockClear();
      const dragHandle = screen.getByTestId('virtual-mouse-drag-handle');
      fireEvent.pointerDown(dragHandle, { pointerId: 23, clientX: 120, clientY: 260 });
      fireEvent.pointerMove(dragHandle, { pointerId: 23, clientX: 280, clientY: 480 });
      fireEvent.pointerUp(dragHandle, { pointerId: 23, clientX: 280, clientY: 480 });
      expect(setPos).toHaveBeenCalledWith({ normX: (280 - 63) / 400, normY: (540 - 88) / 800 });
      expect(emit).toHaveBeenCalledWith(expect.objectContaining({ kind: 'pointer', phase: 'move', buttons: 0 }), 'continuous');
      persisted = JSON.parse(window.localStorage.getItem(VIRTUAL_CONTROLS_STORAGE_KEY)!);
      expect(persisted.widgets.find((w: { id: string }) => w.id === 'virtual-mouse')).toMatchObject({
        xPct: 0.7,
        yPct: 0.675,
      });

      // 2b. Dragging expanded mouse body (left-button / touchpad) moves mouse widget + cursor together and suppresses click
      setPos.mockClear();
      emit.mockClear();
      const bodyLeftBtn = screen.getByTestId('virtual-mouse-left-button');
      fireEvent.pointerDown(bodyLeftBtn, { pointerId: 231, clientX: 250, clientY: 510 });
      fireEvent.pointerMove(bodyLeftBtn, { pointerId: 231, clientX: 210, clientY: 470 });
      fireEvent.pointerUp(bodyLeftBtn, { pointerId: 231, clientX: 210, clientY: 470 });
      fireEvent.click(bodyLeftBtn);
      expect(setPos).toHaveBeenCalledWith({ normX: (240 - 63) / 400, normY: (500 - 88) / 800 });
      expect(emit).toHaveBeenCalledWith(expect.objectContaining({ kind: 'pointer', phase: 'move', buttons: 0 }), 'continuous');
      expect(emit).not.toHaveBeenCalledWith(expect.objectContaining({ kind: 'click' }), 'reliable');
      persisted = JSON.parse(window.localStorage.getItem(VIRTUAL_CONTROLS_STORAGE_KEY)!);
      expect(persisted.widgets.find((w: { id: string }) => w.id === 'virtual-mouse')).toMatchObject({
        xPct: 0.6,
        yPct: 0.625,
      });

      // 2b-ii. Long-pressing expanded mouse body/left-button engages drag selection (buttons: 1) and releases once on pointerup
      emit.mockClear();
      fireEvent.pointerDown(bodyLeftBtn, { pointerId: 2310, clientX: 240, clientY: 500 });
      act(() => { vi.advanceTimersByTime(520); });
      fireEvent.pointerMove(bodyLeftBtn, { pointerId: 2310, clientX: 200, clientY: 460 });
      fireEvent.pointerUp(bodyLeftBtn, { pointerId: 2310, clientX: 200, clientY: 460 });
      fireEvent.click(bodyLeftBtn);
      expect(emit).toHaveBeenCalledWith(expect.objectContaining({ kind: 'pointer', phase: 'down', button: 'left', buttons: 1 }), 'reliable');
      expect(emit).toHaveBeenCalledWith(expect.objectContaining({ kind: 'pointer', phase: 'move', button: 'left', buttons: 1 }), 'continuous');
      expect(emit).toHaveBeenCalledWith(expect.objectContaining({ kind: 'pointer', phase: 'up', button: 'left', buttons: 0 }), 'reliable');
      expect(emit).not.toHaveBeenCalledWith(expect.objectContaining({ kind: 'click' }), 'reliable');

      // 2b-iii. Drag-lock '=' keeps buttons: 1 during subsequent mouse drag move
      emit.mockClear();
      fireEvent.click(screen.getByTestId('virtual-mouse-drag-lock'));
      expect(emit).toHaveBeenCalledWith(expect.objectContaining({ kind: 'pointer', phase: 'down', button: 'left', buttons: 1 }), 'reliable');
      fireEvent.pointerDown(dragHandle, { pointerId: 2311, clientX: 200, clientY: 460 });
      fireEvent.pointerMove(dragHandle, { pointerId: 2311, clientX: 240, clientY: 500 });
      fireEvent.pointerUp(dragHandle, { pointerId: 2311, clientX: 240, clientY: 500 });
      expect(emit).toHaveBeenCalledWith(expect.objectContaining({ kind: 'pointer', phase: 'move', button: 'left', buttons: 1 }), 'continuous');
      fireEvent.click(screen.getByTestId('virtual-mouse-drag-lock'));
      expect(emit).toHaveBeenCalledWith(expect.objectContaining({ kind: 'pointer', phase: 'up', button: 'left', buttons: 0 }), 'reliable');

      // 2c. Dragging wheel strip inside expanded mouse scrolls without moving the virtual mouse widget
      emit.mockClear();
      const wheelStrip = screen.getByTestId('virtual-mouse-wheel-strip');
      fireEvent.pointerDown(wheelStrip, { pointerId: 232, clientX: 240, clientY: 490 });
      fireEvent.pointerMove(wheelStrip, { pointerId: 232, clientX: 240, clientY: 510 });
      fireEvent.pointerUp(wheelStrip, { pointerId: 232, clientX: 240, clientY: 510 });
      expect(emit).toHaveBeenCalledWith(expect.objectContaining({ kind: 'scroll', deltaY: 160 }), 'continuous');
      persisted = JSON.parse(window.localStorage.getItem(VIRTUAL_CONTROLS_STORAGE_KEY)!);
      expect(persisted.widgets.find((w: { id: string }) => w.id === 'virtual-mouse')).toMatchObject({
        xPct: 0.6,
        yPct: 0.625,
      });

      // 3. Add Esc in edit mode, close edit mode, verify Esc stays fixed on short drag and long press moves + shows close '×'
      act(() => { remoteVirtualControlsCommandChannel.publish('toggle-edit'); });
      fireEvent.click(screen.getByTestId('virtual-controls-add-button'));
      fireEvent.click(screen.getByTestId('virtual-preset-key-esc'));
      fireEvent.click(screen.getByTestId('virtual-controls-done-button'));

      emit.mockClear();
      const escBtn = screen.getByRole('button', { name: '虚拟按键 Esc' });
      const escBefore = JSON.parse(window.localStorage.getItem(VIRTUAL_CONTROLS_STORAGE_KEY)!)
        .widgets.find((w: { id: string }) => w.id === 'key-esc');
      fireEvent.pointerDown(escBtn, { pointerId: 24, clientX: 32, clientY: 256 });
      fireEvent.pointerMove(escBtn, { pointerId: 24, clientX: 80, clientY: 280 });
      fireEvent.pointerUp(escBtn, { pointerId: 24, clientX: 80, clientY: 280 });
      const escAfterShortMove = JSON.parse(window.localStorage.getItem(VIRTUAL_CONTROLS_STORAGE_KEY)!)
        .widgets.find((w: { id: string }) => w.id === 'key-esc');
      expect(escAfterShortMove.xPct).toBe(escBefore.xPct);
      expect(emit).not.toHaveBeenCalled();

      // Now long-press >= 420ms: unlocks move AND reveals small '×' close button in normal mode
      fireEvent.pointerDown(escBtn, { pointerId: 25, clientX: 32, clientY: 256 });
      act(() => { vi.advanceTimersByTime(450); });
      expect(screen.getByTestId('virtual-widget-drag-badge-key-esc')).toBeTruthy();
      expect(screen.getByTestId('virtual-widget-remove-key-esc')).toBeTruthy();
      fireEvent.pointerMove(escBtn, { pointerId: 25, clientX: 160, clientY: 200 });
      fireEvent.pointerUp(escBtn, { pointerId: 25, clientX: 160, clientY: 200 });
      expect(emit).not.toHaveBeenCalled();
      persisted = JSON.parse(window.localStorage.getItem(VIRTUAL_CONTROLS_STORAGE_KEY)!);
      expect(persisted.widgets.find((w: { id: string }) => w.id === 'key-esc')).toMatchObject({
        xPct: 0.4,
        yPct: 0.25,
      });

      // Tapping the revealed '×' button removes/closes that button in normal mode
      fireEvent.click(screen.getByTestId('virtual-widget-remove-key-esc'));
      expect(screen.queryByTestId('virtual-widget-key-esc')).toBeNull();

      // 4. Open/close edit mode via menu command channel, mouse edit trigger, and dragging left-button in edit mode
      act(() => { remoteVirtualControlsCommandChannel.publish('toggle-edit'); });
      expect(screen.getByTestId('virtual-controls-edit-bar')).toBeTruthy();
      const mouseLeftBtn = screen.getByTestId('virtual-mouse-left-button');
      fireEvent.pointerDown(mouseLeftBtn, { pointerId: 26, clientX: 240, clientY: 500 });
      fireEvent.pointerMove(mouseLeftBtn, { pointerId: 26, clientX: 200, clientY: 320 });
      fireEvent.pointerUp(mouseLeftBtn, { pointerId: 26, clientX: 200, clientY: 320 });
      persisted = JSON.parse(window.localStorage.getItem(VIRTUAL_CONTROLS_STORAGE_KEY)!);
      expect(persisted.widgets.find((w: { id: string }) => w.id === 'virtual-mouse')).toMatchObject({
        xPct: 0.5,
        yPct: 0.4,
      });

      act(() => { remoteVirtualControlsCommandChannel.publish('toggle-edit'); });
      expect(screen.queryByTestId('virtual-controls-edit-bar')).toBeNull();

      // Mouse edit trigger also toggles edit mode open & closed
      fireEvent.click(screen.getByTestId('virtual-mouse-edit-trigger'));
      expect(screen.getByTestId('virtual-controls-edit-bar')).toBeTruthy();
      fireEvent.click(screen.getByTestId('virtual-mouse-edit-trigger'));
      expect(screen.queryByTestId('virtual-controls-edit-bar')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('creates arbitrary chord keys, full-keyboard keys, multi-step macros, text commands, saved-shortcut pins, and edits in place', () => {
    const emit = vi.fn();
    render(
      <RemoteWindowVirtualControlsOverlay
        virtualMousePosRef={{ current: { normX: 0.5, normY: 0.5 } }}
        setVirtualMousePos={vi.fn()}
        resolveSurfaceInputGeometry={() => GEOMETRY}
        emitRemoteWindowActionInput={emit}
        publishRemoteWindowInputContext={vi.fn()}
      />,
    );

    act(() => { remoteVirtualControlsCommandChannel.publish('open-picker'); });
    expect(screen.getByTestId('virtual-controls-picker')).toBeTruthy();

    // 1. Free expression chord (e.g. Ctrl+Shift+P, never existed in old 24-key dropdown)
    fireEvent.change(screen.getByTestId('virtual-custom-key-input'), { target: { value: 'Ctrl+Shift+P' } });
    fireEvent.change(screen.getByTestId('virtual-custom-label-input'), { target: { value: '命令面板' } });
    fireEvent.click(screen.getByTestId('virtual-custom-key-add'));

    // 2. Full keyboard category picker (F2)
    fireEvent.click(screen.getByTestId('virtual-key-cat-function'));
    fireEvent.change(screen.getByTestId('virtual-custom-label-input'), { target: { value: '重命名F2' } });
    fireEvent.click(screen.getByTestId('virtual-key-choice-fn-f2'));
    fireEvent.click(screen.getByTestId('virtual-custom-key-add'));

    // 3. Multi-step macro (Ctrl+B -> c)
    fireEvent.click(screen.getByTestId('virtual-builder-mode-macro'));
    fireEvent.change(screen.getByTestId('virtual-custom-key-input'), { target: { value: 'Ctrl+B' } });
    fireEvent.click(screen.getByTestId('virtual-macro-append-step'));
    fireEvent.change(screen.getByTestId('virtual-custom-key-input'), { target: { value: 'c' } });
    fireEvent.click(screen.getByTestId('virtual-macro-append-step'));
    fireEvent.change(screen.getByTestId('virtual-custom-label-input'), { target: { value: '新窗格' } });
    fireEvent.click(screen.getByTestId('virtual-custom-key-add'));

    // 4. Text/command button with auto-Enter
    fireEvent.click(screen.getByTestId('virtual-builder-mode-text'));
    fireEvent.change(screen.getByTestId('virtual-custom-label-input'), { target: { value: '继续' } });
    fireEvent.change(screen.getByTestId('virtual-custom-text-input'), { target: { value: '继续执行' } });
    fireEvent.click(screen.getByTestId('virtual-custom-key-add'));

    // 5. One-tap pin from user's saved shortcuts
    fireEvent.click(screen.getByTestId('virtual-shortcut-pin-rw-preset-cmd-c'));

    // Close picker & finish editing, verify all buttons emit exact actions
    fireEvent.click(screen.getByRole('button', { name: '关闭' }));
    fireEvent.click(screen.getByTestId('virtual-controls-done-button'));

    emit.mockClear();
    fireEvent.click(screen.getByRole('button', { name: '虚拟按键 命令面板' }));
    expect(emit).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'key', phase: 'down', key: 'p', code: 'KeyP', ctrlKey: true, shiftKey: true }),
      'reliable',
    );

    emit.mockClear();
    fireEvent.click(screen.getByRole('button', { name: '虚拟按键 重命名F2' }));
    expect(emit).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'key', phase: 'down', key: 'F2', code: 'F2' }),
      'reliable',
    );

    emit.mockClear();
    fireEvent.click(screen.getByRole('button', { name: '虚拟按键 新窗格' }));
    expect(emit).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ kind: 'key', phase: 'down', key: 'b', code: 'KeyB', ctrlKey: true }),
      'reliable',
    );
    expect(emit).toHaveBeenNthCalledWith(
      3,
      expect.objectContaining({ kind: 'key', phase: 'down', key: 'c', code: 'KeyC' }),
      'reliable',
    );

    emit.mockClear();
    fireEvent.click(screen.getByRole('button', { name: '虚拟按键 继续' }));
    expect(emit).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ kind: 'key', phase: 'down', text: '继续执行' }),
      'reliable',
    );
    expect(emit).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ kind: 'key', phase: 'down', key: 'Enter', code: 'Enter' }),
      'reliable',
    );

    // 6. Edit existing button in place
    act(() => { remoteVirtualControlsCommandChannel.publish('toggle-edit'); });
    const f2WidgetEl = screen.getByRole('button', { name: '虚拟按键 重命名F2' }).closest('[data-testid^="virtual-widget-"]')!;
    const f2WidgetId = f2WidgetEl.getAttribute('data-testid')!.replace('virtual-widget-', '');
    fireEvent.click(screen.getByTestId(`virtual-widget-edit-${f2WidgetId}`));
    fireEvent.change(screen.getByTestId('virtual-custom-label-input'), { target: { value: '改为F9' } });
    fireEvent.change(screen.getByTestId('virtual-custom-key-input'), { target: { value: 'F9' } });
    fireEvent.click(screen.getByTestId('virtual-custom-key-add'));
    fireEvent.click(screen.getByTestId('virtual-controls-done-button'));

    emit.mockClear();
    fireEvent.click(screen.getByRole('button', { name: '虚拟按键 改为F9' }));
    expect(emit).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'key', phase: 'down', key: 'F9', code: 'F9' }),
      'reliable',
    );
  });

  it('keeps dragging the collapsed virtual mouse ball across parent re-renders with new callback identities', () => {
    const posRef = { current: { normX: 0.5, normY: 0.5 } };
    const { rerender } = render(
      <RemoteWindowVirtualControlsOverlay
        virtualMousePosRef={posRef}
        setVirtualMousePos={vi.fn()}
        resolveSurfaceInputGeometry={() => GEOMETRY}
        emitRemoteWindowActionInput={vi.fn()}
        publishRemoteWindowInputContext={vi.fn()}
      />,
    );

    const layer = screen.getByTestId('remote-window-virtual-space-layer');
    vi.spyOn(layer, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      top: 0,
      width: 400,
      height: 800,
      right: 400,
      bottom: 800,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    } as DOMRect);

    const ball = screen.getByTestId('virtual-mouse-collapsed-ball');
    const wrapper = screen.getByTestId('virtual-widget-virtual-mouse');
    const initialLeft = wrapper.style.left;
    const initialTop = wrapper.style.top;
    expect(ball.getAttribute('draggable')).toBe('false');
    expect(wrapper.getAttribute('draggable')).toBe('false');

    fireEvent.pointerDown(ball, { pointerId: 7, clientX: 200, clientY: 400 });
    // Simulate parent re-render replacing callback props mid-drag.
    rerender(
      <RemoteWindowVirtualControlsOverlay
        virtualMousePosRef={posRef}
        setVirtualMousePos={vi.fn()}
        resolveSurfaceInputGeometry={() => GEOMETRY}
        emitRemoteWindowActionInput={vi.fn()}
        publishRemoteWindowInputContext={vi.fn()}
      />,
    );
    fireEvent.pointerMove(window, { pointerId: 7, clientX: 100, clientY: 200 });
    fireEvent.pointerMove(window, { pointerId: 7, clientX: 60, clientY: 160 });
    fireEvent.pointerUp(window, { pointerId: 7, clientX: 60, clientY: 160 });

    const movedWrapper = screen.getByTestId('virtual-widget-virtual-mouse');
    expect(movedWrapper.style.left).not.toBe(initialLeft);
    expect(movedWrapper.style.top).not.toBe(initialTop);
    // Dragging must not expand the collapsed ball.
    expect(screen.getByTestId('virtual-mouse-collapsed-ball')).toBeTruthy();
    const persisted = JSON.parse(window.localStorage.getItem(VIRTUAL_CONTROLS_STORAGE_KEY) || '{}');
    const savedMouse = (persisted.widgets || []).find((w: { id: string }) => w.id === 'virtual-mouse');
    expect(savedMouse.collapsed).toBe(true);
    expect(savedMouse.xPct).toBeLessThan(0.5);
    expect(savedMouse.yPct).toBeLessThan(0.5);

    // Quick tap (< 6px) still expands the virtual mouse.
    const ballAfterDrag = screen.getByTestId('virtual-mouse-collapsed-ball');
    fireEvent.pointerDown(ballAfterDrag, { pointerId: 8, clientX: 60, clientY: 160 });
    fireEvent.pointerUp(ballAfterDrag, { pointerId: 8, clientX: 61, clientY: 161 });
    expect(screen.getByTestId('virtual-mouse-expanded')).toBeTruthy();
  });

  it('does not trigger an infinite render loop (React #185) when syncing an expanded virtual mouse with fresh inline callbacks', () => {
    window.localStorage.setItem(
      VIRTUAL_CONTROLS_STORAGE_KEY,
      JSON.stringify({
        visible: true,
        opacityMode: 'standard',
        widgets: [
          {
            id: 'virtual-mouse',
            kind: 'virtual-mouse',
            label: '虚拟鼠标',
            xPct: 0.4,
            yPct: 0.5,
            scale: 1,
            collapsed: false,
          },
        ],
      }),
    );

    const rectSpy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      top: 0,
      right: 400,
      bottom: 800,
      width: 400,
      height: 800,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    } as DOMRect);

    let renderCount = 0;
    function ParentWithInlineCallbacks() {
      renderCount += 1;
      const [pos, setPos] = useState({ normX: 0.5, normY: 0.5 });
      const posRef = useRef(pos);
      posRef.current = pos;
      return (
        <RemoteWindowVirtualControlsOverlay
          virtualMousePosRef={posRef}
          setVirtualMousePos={setPos}
          resolveSurfaceInputGeometry={() => GEOMETRY}
          emitRemoteWindowActionInput={() => {}}
          publishRemoteWindowInputContext={() => {}}
        />
      );
    }

    try {
      render(<ParentWithInlineCallbacks />);
      expect(screen.getByTestId('virtual-mouse-expanded')).toBeTruthy();
      expect(renderCount).toBeLessThan(10);
    } finally {
      rectSpy.mockRestore();
    }
  });

  it('lifts the canvas upward when dragging expanded virtual mouse past the bottom edge and via the lift button', () => {
    window.localStorage.setItem(
      VIRTUAL_CONTROLS_STORAGE_KEY,
      JSON.stringify({
        visible: true,
        profileId: 'minimal-touch',
        opacityMode: 'standard',
        widgets: [
          {
            id: 'virtual-mouse',
            kind: 'virtual-mouse',
            label: '虚拟鼠标',
            xPct: 0.5,
            yPct: 0.88,
            collapsed: false,
          },
        ],
      }),
    );

    const rectSpy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      top: 0,
      right: 400,
      bottom: 800,
      width: 400,
      height: 800,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    } as DOMRect);

    const onLiftCanvasBy = vi.fn();
    const onCommitCanvasLift = vi.fn();
    const onToggleCanvasLift = vi.fn();
    const posRef = { current: { normX: 0.5, normY: 0.5 } };

    try {
      render(
        <RemoteWindowVirtualControlsOverlay
          virtualMousePosRef={posRef}
          setVirtualMousePos={vi.fn()}
          resolveSurfaceInputGeometry={() => GEOMETRY}
          emitRemoteWindowActionInput={vi.fn()}
          publishRemoteWindowInputContext={vi.fn()}
          canvasLiftPx={0}
          onLiftCanvasBy={onLiftCanvasBy}
          onCommitCanvasLift={onCommitCanvasLift}
          onToggleCanvasLift={onToggleCanvasLift}
        />,
      );

      // Tap lift button to toggle manual upward lift.
      const liftBtn = screen.getByTestId('virtual-mouse-lift-screen-button');
      expect(liftBtn.textContent).toBe('↑ 上抬');
      fireEvent.click(liftBtn);
      expect(onToggleCanvasLift).toHaveBeenCalledTimes(1);

      // Vertically drag lift button upward (deltaY < 0) to lift canvas incrementally.
      fireEvent.pointerDown(liftBtn, { pointerId: 22, clientX: 200, clientY: 600 });
      fireEvent.pointerMove(liftBtn, { pointerId: 22, clientX: 200, clientY: 540 });
      fireEvent.pointerUp(liftBtn, { pointerId: 22, clientX: 200, clientY: 540 });
      expect(onLiftCanvasBy).toHaveBeenCalledWith(-60);
      expect(onCommitCanvasLift).toHaveBeenCalledTimes(1);

      // Drag expanded virtual mouse downward past yPct=0.90 to lift canvas upward.
      onLiftCanvasBy.mockClear();
      onCommitCanvasLift.mockClear();
      const wrapper = screen.getByTestId('virtual-widget-virtual-mouse');
      fireEvent.pointerDown(wrapper, { pointerId: 21, clientX: 200, clientY: 704 });
      fireEvent.pointerMove(wrapper, { pointerId: 21, clientX: 200, clientY: 744 });
      fireEvent.pointerUp(wrapper, { pointerId: 21, clientX: 200, clientY: 744 });
      expect(onLiftCanvasBy).toHaveBeenCalled();
      expect(onLiftCanvasBy.mock.calls.some(([dy]) => dy < 0)).toBe(true);
      expect(onCommitCanvasLift).toHaveBeenCalled();
    } finally {
      rectSpy.mockRestore();
    }
  });

  it('shows zoom/lift reset pill when manually lifted at scale 1 and calls onReset', () => {
    const onReset = vi.fn();
    const { rerender } = render(<RemoteWindowZoomResetPill scale={1} manualLiftPx={0} onReset={onReset} />);
    expect(screen.queryByTestId('remote-window-zoom-reset-pill')).toBeNull();

    rerender(<RemoteWindowZoomResetPill scale={1} manualLiftPx={120} onReset={onReset} />);
    const pill = screen.getByTestId('remote-window-zoom-reset-pill');
    expect(pill.textContent).toBe('画面已上抬 · 复位');
    fireEvent.click(pill);
    expect(onReset).toHaveBeenCalledTimes(1);
  });

  it('aligns virtual cursor stage strictly to the objectFit:contain inner video rect', () => {
    // Letterboxed landscape 16:9 virtual display inside square 1000x1000 container: height is 562.5 (56.25%), top offset 21.875%.
    const letterboxed = resolveVirtualCursorStageStyle(
      { width: 1000, height: 1000 },
      { width: 1600, height: 900 },
    );
    expect(letterboxed.left).toBe('0%');
    expect(letterboxed.width).toBe('100%');
    expect(letterboxed.top).toBe('21.875%');
    expect(letterboxed.height).toBe('56.25%');

    // Pillarboxed portrait 3:4 virtual display inside wide 1000x800 container: width is 600 (60%), left offset 20%.
    const pillarboxed = resolveVirtualCursorStageStyle(
      { width: 1000, height: 800 },
      { width: 600, height: 800 },
    );
    expect(pillarboxed.top).toBe('0%');
    expect(pillarboxed.height).toBe('100%');
    expect(pillarboxed.left).toBe('20%');
    expect(pillarboxed.width).toBe('60%');

    // Missing dimensions fall back to full inset.
    expect(resolveVirtualCursorStageStyle(null, { width: 600, height: 800 })).toMatchObject({ inset: 0 });
  });

  it('isolates overlay state from global channel and reports cursor needs locally when isolated=true', () => {
    const onCursorNeededChange = vi.fn();
    render(
      <RemoteWindowVirtualControlsOverlay
        isolated
        onCursorNeededChange={onCursorNeededChange}
        virtualMousePosRef={{ current: { normX: 0.5, normY: 0.5 } }}
        setVirtualMousePos={vi.fn()}
        resolveSurfaceInputGeometry={() => GEOMETRY}
        emitRemoteWindowActionInput={vi.fn()}
        publishRemoteWindowInputContext={vi.fn()}
        portalContainer={null}
      />,
    );

    expect(screen.getByTestId('virtual-mouse-collapsed-ball')).toBeTruthy();
    expect(onCursorNeededChange).toHaveBeenLastCalledWith(false);

    // Expanding global virtual mouse must NOT expand the isolated overlay.
    const expandedGlobal = toggleVirtualControlCollapsed(createDefaultVirtualControlsState(), 'virtual-mouse');
    act(() => {
      remoteVirtualControlsSignalChannel.publish(expandedGlobal);
    });
    expect(screen.queryByTestId('virtual-mouse-expanded')).toBeNull();
    expect(onCursorNeededChange).toHaveBeenLastCalledWith(false);

    // Expanding the isolated overlay itself activates its local cursor callback.
    fireEvent.pointerDown(screen.getByTestId('virtual-mouse-collapsed-ball'), { pointerId: 91, clientX: 50, clientY: 50 });
    fireEvent.pointerUp(screen.getByTestId('virtual-mouse-collapsed-ball'), { pointerId: 91, clientX: 50, clientY: 50 });
    expect(screen.getByTestId('virtual-mouse-expanded')).toBeTruthy();
    expect(onCursorNeededChange).toHaveBeenLastCalledWith(true);
  });
});
