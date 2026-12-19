import { describe, expect, it } from 'vitest';
import { decideVirtualControlsCommand } from './RemoteWindowVirtualControlsOverlay';

describe('remote-window-virtual-controls-policy', () => {
  it('hides overlay and resets editing/picker on toggle-visible when visible', () => {
    expect(
      decideVirtualControlsCommand({
        command: 'toggle-visible',
        currentlyVisible: true,
        opacityMode: 'standard',
      }),
    ).toMatchObject({
      action: 'hide-overlay',
      nextVisible: false,
      forceEdit: false,
      forcePicker: false,
      clearEditingWidgetId: false,
    });
  });

  it('shows overlay on toggle-visible when hidden', () => {
    expect(
      decideVirtualControlsCommand({
        command: 'toggle-visible',
        currentlyVisible: false,
        opacityMode: 'translucent',
      }),
    ).toMatchObject({
      action: 'show-overlay',
      nextVisible: true,
      forceEdit: undefined,
      forcePicker: undefined,
    });
  });

  it('shows and enters edit when toggle-edit arrives while hidden, toggles otherwise', () => {
    expect(
      decideVirtualControlsCommand({
        command: 'toggle-edit',
        currentlyVisible: false,
        opacityMode: 'standard',
      }),
    ).toMatchObject({
      action: 'show-and-enter-edit',
      nextVisible: true,
      forceEdit: true,
    });
    expect(
      decideVirtualControlsCommand({
        command: 'toggle-edit',
        currentlyVisible: true,
        opacityMode: 'standard',
      }),
    ).toMatchObject({
      action: 'toggle-edit',
      nextVisible: undefined,
      forceEdit: undefined,
    });
  });

  it('opens picker with edit enabled and clears editingWidgetId', () => {
    expect(
      decideVirtualControlsCommand({
        command: 'open-picker',
        currentlyVisible: false,
        opacityMode: 'standard',
      }),
    ).toMatchObject({
      action: 'open-picker',
      nextVisible: true,
      forceEdit: true,
      forcePicker: true,
      clearEditingWidgetId: true,
    });
    expect(
      decideVirtualControlsCommand({
        command: 'open-picker',
        currentlyVisible: true,
        opacityMode: 'standard',
      }),
    ).toMatchObject({
      action: 'open-picker',
      nextVisible: undefined,
      forceEdit: true,
      forcePicker: true,
      clearEditingWidgetId: true,
    });
  });

  it('toggles opacity mode between standard and translucent', () => {
    expect(
      decideVirtualControlsCommand({
        command: 'toggle-opacity',
        currentlyVisible: true,
        opacityMode: 'standard',
      }),
    ).toMatchObject({
      action: 'toggle-opacity',
      nextOpacityMode: 'translucent',
    });
    expect(
      decideVirtualControlsCommand({
        command: 'toggle-opacity',
        currentlyVisible: false,
        opacityMode: 'translucent',
      }),
    ).toMatchObject({
      action: 'toggle-opacity',
      nextOpacityMode: 'standard',
    });
  });
});
