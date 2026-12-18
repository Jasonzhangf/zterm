// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import {
  addCustomVirtualKeyWidget,
  addVirtualControlWidget,
  applyVirtualControlLayoutProfile,
  createDefaultVirtualControlsState,
  moveVirtualControlDock,
  moveVirtualControlWidget,
  readSharedVirtualControlsState,
  removeVirtualControlWidget,
  resetDefaultVirtualControls,
  resolveVirtualControlDragMode,
  resolveVirtualControlLayerActive,
  resolveVirtualControlModifier,
  setVirtualControlsOpacityMode,
  setVirtualControlsVisible,
  toggleVirtualControlCollapsed,
  virtualControlsNeedCursor,
  writeSharedVirtualControlsState,
} from './virtual-controls';

describe('virtual-controls shared semantic owner', () => {
  it('provides built-in RustDesk defaults, profiles, dock placement, opacity, modifier table, and persistence', () => {
    let state = createDefaultVirtualControlsState();
    expect(state.visible).toBe(true);
    expect(state.profileId).toBe('minimal-touch');
    expect(state.opacityMode).toBe('standard');
    expect(state.widgets.map((w) => w.id)).toEqual(['virtual-mouse']);
    expect(state.widgets[0]?.collapsed).toBe(true);
    expect(virtualControlsNeedCursor(state)).toBe(false);

    // Expanding virtual-mouse shows cursor; collapsing hides cursor back to touch mode
    state = toggleVirtualControlCollapsed(state, 'virtual-mouse');
    expect(state.widgets[0]?.collapsed).toBe(false);
    expect(virtualControlsNeedCursor(state)).toBe(true);
    state = toggleVirtualControlCollapsed(state, 'virtual-mouse');
    expect(virtualControlsNeedCursor(state)).toBe(false);

    // Extra standalone controls do not force cursor while virtual-mouse remains collapsed
    state = addVirtualControlWidget(state, 'virtual-wheel');
    state = addVirtualControlWidget(state, 'key-esc');
    expect(virtualControlsNeedCursor(state)).toBe(false);

    state = applyVirtualControlLayoutProfile(state, 'rustdesk-standard');
    expect(state.widgets.map((w) => w.id)).toEqual([
      'virtual-mouse',
      'virtual-wheel',
      'key-esc',
      'key-tab',
      'key-ctrl',
      'key-alt',
      'key-shift',
      'key-enter',
    ]);
    expect(virtualControlsNeedCursor(state)).toBe(true);

    state = setVirtualControlsVisible(state, false);
    expect(state.visible).toBe(false);
    expect(virtualControlsNeedCursor(state)).toBe(false);

    state = setVirtualControlsVisible(state, true);
    expect(state.visible).toBe(true);

    state = applyVirtualControlLayoutProfile(state, 'dpad-game');
    expect(state.profileId).toBe('dpad-game');
    expect(state.widgets.some((w) => w.kind === 'virtual-dpad')).toBe(true);
    expect(state.widgets.find((w) => w.id === 'virtual-mouse')?.collapsed).toBe(true);
    expect(virtualControlsNeedCursor(state)).toBe(false);

    state = applyVirtualControlLayoutProfile(state, 'compact-mouse');
    expect(state.widgets.map((w) => w.id)).toEqual(['virtual-mouse', 'virtual-wheel', 'key-esc', 'key-enter']);

    state = applyVirtualControlLayoutProfile(state, 'office-full');
    expect(state.widgets.map((w) => w.id)).toContain('key-copy');
    expect(state.widgets.map((w) => w.id)).toContain('key-paste');

    state = moveVirtualControlDock(state, 0.02, 0.99);
    expect(state.dockXPct).toBe(0.04);
    expect(state.dockYPct).toBe(0.90);

    state = setVirtualControlsOpacityMode(state, 'translucent');
    expect(state.opacityMode).toBe('translucent');

    state = addVirtualControlWidget(state, 'key-maximize');
    expect(state.widgets.some((w) => w.id === 'key-maximize')).toBe(true);

    state = addCustomVirtualKeyWidget(state, {
      label: 'plan',
      keySpec: { key: 'Tab', code: 'Tab', shiftKey: true },
      xPct: 0.12,
      yPct: 0.48,
    });
    const custom = state.widgets.find((w) => w.label === 'plan');
    expect(custom).toBeTruthy();

    state = moveVirtualControlWidget(state, 'virtual-mouse', 0.01, 0.99);
    const movedMouse = state.widgets.find((w) => w.id === 'virtual-mouse')!;
    expect(movedMouse.xPct).toBe(0.04);
    expect(movedMouse.yPct).toBe(0.90);

    state = toggleVirtualControlCollapsed(state, 'virtual-mouse');
    expect(state.widgets.find((w) => w.id === 'virtual-mouse')?.collapsed).toBe(true);

    writeSharedVirtualControlsState(state);
    expect(readSharedVirtualControlsState()).toEqual(state);

    state = removeVirtualControlWidget(state, 'virtual-wheel');
    expect(state.widgets.some((w) => w.id === 'virtual-wheel')).toBe(false);

    state = resetDefaultVirtualControls(true);
    expect(state.profileId).toBe('minimal-touch');
    expect(state.widgets.map((w) => w.id)).toEqual(['virtual-mouse']);
    expect(state.widgets[0]?.collapsed).toBe(true);
    expect(virtualControlsNeedCursor(state)).toBe(false);

    expect(resolveVirtualControlModifier({ key: 'Control', code: 'ControlLeft', ctrlKey: true })).toBe('ctrl');
    expect(resolveVirtualControlModifier({ key: 'Meta', code: 'MetaLeft', metaKey: true })).toBe('meta');
    expect(resolveVirtualControlModifier({ key: 'Escape', code: 'Escape' })).toBeNull();

    expect(
      resolveVirtualControlLayerActive({
        phase: 'targetLocked',
        mode: 'fullscreen',
        interactionEnabled: true,
        hasInputAuthority: true,
        pipActive: false,
      }),
    ).toBe(true);
    expect(
      resolveVirtualControlLayerActive({
        phase: 'targetLocked',
        mode: 'fullscreen',
        interactionEnabled: true,
        hasInputAuthority: true,
        pipActive: true,
      }),
    ).toBe(false);
  });

  it('routes short-press drag vs long-press drag declaratively across virtual widgets', () => {
    expect(
      resolveVirtualControlDragMode({ kind: 'virtual-key', collapsed: false, editing: true, isDragHandle: false }),
    ).toBe('immediate-drag');
    expect(
      resolveVirtualControlDragMode({ kind: 'virtual-mouse', collapsed: true, editing: false, isDragHandle: false }),
    ).toBe('immediate-drag');
    expect(
      resolveVirtualControlDragMode({ kind: 'virtual-mouse', collapsed: false, editing: false, isDragHandle: true }),
    ).toBe('immediate-drag');
    expect(
      resolveVirtualControlDragMode({ kind: 'virtual-mouse', collapsed: false, editing: false, isDragHandle: false }),
    ).toBe('immediate-drag');
    expect(
      resolveVirtualControlDragMode({
        kind: 'virtual-mouse',
        collapsed: false,
        editing: false,
        isDragHandle: false,
        isScrollZone: true,
      }),
    ).toBe('widget-local');
    expect(
      resolveVirtualControlDragMode({ kind: 'virtual-key', collapsed: false, editing: false, isDragHandle: false }),
    ).toBe('long-press-drag');
    expect(
      resolveVirtualControlDragMode({ kind: 'virtual-wheel', collapsed: false, editing: false, isDragHandle: false }),
    ).toBe('long-press-drag');
  });
});
