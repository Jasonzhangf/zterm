import { describe, expect, it } from 'vitest';
import type { RemoteWindowStreamTargetManifest } from '@zterm/shared';
import {
  createInitialMacAppStreamModeState,
  isRemoteInputLockedForMode,
  reduceMacAppStreamModeState,
} from './mac-remote-app-mode-machine';

function makeApp(id: string, title: string): RemoteWindowStreamTargetManifest {
  return {
    streamTargetId: id,
    inputTarget: { kind: 'macos-window', targetId: id },
    inputRoute: 'os-event',
    focusPolicy: 'bring-to-focus',
    videoTarget: {
      kind: 'app-window',
      pid: 100,
      windowId: id,
      ownerName: title,
      title,
      windowBoundsTopLeftPx: { x: 0, y: 0, width: 960, height: 1055 },
    },
  };
}

describe('mac-remote-app-mode-machine', () => {
  it('enters LayoutPreview from DesktopStreaming and exits cleanly back to DesktopStreaming', () => {
    let state = createInitialMacAppStreamModeState('DesktopStreaming');
    state = reduceMacAppStreamModeState(state, {
      type: 'OPEN_PICKER',
      currentMode: 'DesktopStreaming',
      currentSelectedIds: [],
      currentSlots: [],
    });
    expect(state.mode).toBe('AppPickerOpen');

    state = reduceMacAppStreamModeState(state, { type: 'TOGGLE_DRAFT_APP', targetId: 'a' });
    state = reduceMacAppStreamModeState(state, { type: 'TOGGLE_DRAFT_APP', targetId: 'b' });
    expect(state.draftAppIds).toEqual(['a', 'b']);

    const apps = [makeApp('a', 'AppA'), makeApp('b', 'AppB')];
    state = reduceMacAppStreamModeState(state, {
      type: 'ENTER_LAYOUT_PREVIEW',
      targets: apps,
      slots: [
        { targetId: 'a', pid: 100, windowId: 1, nx: 0, ny: 0, nw: 0.5, nh: 1, origWidth: 960, origHeight: 1055, title: 'AppA' },
        { targetId: 'b', pid: 100, windowId: 2, nx: 0.5, ny: 0, nw: 0.5, nh: 1, origWidth: 960, origHeight: 1055, title: 'AppB' },
      ],
    });
    expect(state.mode).toBe('LayoutPreview');
    expect(isRemoteInputLockedForMode(state.mode)).toBe(true);

    // Exit preview restores original DesktopStreaming state cleanly
    state = reduceMacAppStreamModeState(state, { type: 'EXIT_LAYOUT_PREVIEW' });
    expect(state.mode).toBe('DesktopStreaming');
    expect(state.previewTargets).toEqual([]);
    expect(state.previewSlots).toEqual([]);
    expect(state.draftAppIds).toEqual([]);
    expect(isRemoteInputLockedForMode(state.mode)).toBe(false);
  });

  it('preserves pre-preview AppStreaming returnState even when re-opening picker from LayoutPreview', () => {
    const prevSlots = [
      { targetId: 'x', pid: 10, windowId: 1, nx: 0, ny: 0, nw: 0.5, nh: 1, origWidth: 800, origHeight: 600, title: 'OldX' },
      { targetId: 'y', pid: 20, windowId: 2, nx: 0.5, ny: 0, nw: 0.5, nh: 1, origWidth: 800, origHeight: 600, title: 'OldY' },
    ];
    let state = createInitialMacAppStreamModeState('AppStreaming');
    state = reduceMacAppStreamModeState(state, {
      type: 'OPEN_PICKER',
      currentMode: 'AppStreaming',
      currentSelectedIds: ['x', 'y'],
      currentSlots: prevSlots,
    });
    state = reduceMacAppStreamModeState(state, {
      type: 'ENTER_LAYOUT_PREVIEW',
      targets: [makeApp('a', 'AppA'), makeApp('b', 'AppB')],
      slots: [],
    });
    // Re-open picker from LayoutPreview
    state = reduceMacAppStreamModeState(state, {
      type: 'OPEN_PICKER',
      currentMode: 'AppStreaming',
      currentSelectedIds: [],
      currentSlots: [],
    });
    expect(state.mode).toBe('AppPickerOpen');
    expect(state.draftAppIds).toEqual(['a', 'b']);
    expect(state.returnState).toEqual({ mode: 'AppStreaming', slots: prevSlots });

    // Cancel picker returns to AppStreaming with original slots
    state = reduceMacAppStreamModeState(state, { type: 'CANCEL_PICKER' });
    expect(state.mode).toBe('AppStreaming');
    expect(state.returnState.slots).toEqual(prevSlots);
  });

  it('keeps PanelAdjust strictly between AppStreaming <-> PanelAdjust without leaking into LayoutPreview', () => {
    let state = createInitialMacAppStreamModeState('DesktopStreaming');
    // Cannot enter PanelAdjust from DesktopStreaming
    state = reduceMacAppStreamModeState(state, { type: 'ENTER_PANEL_ADJUST' });
    expect(state.mode).toBe('DesktopStreaming');

    state = reduceMacAppStreamModeState(state, { type: 'COMMIT_APP_STREAM' });
    expect(state.mode).toBe('AppStreaming');

    state = reduceMacAppStreamModeState(state, { type: 'ENTER_PANEL_ADJUST' });
    expect(state.mode).toBe('PanelAdjust');
    expect(isRemoteInputLockedForMode(state.mode)).toBe(true);

    // External sync does not override PanelAdjust
    state = reduceMacAppStreamModeState(state, { type: 'SYNC_EXTERNAL_MODE', isAppMode: false });
    expect(state.mode).toBe('PanelAdjust');

    state = reduceMacAppStreamModeState(state, { type: 'EXIT_PANEL_ADJUST' });
    expect(state.mode).toBe('AppStreaming');
    expect(isRemoteInputLockedForMode(state.mode)).toBe(false);
  });
});
