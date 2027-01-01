import { remoteWindowDirectImeSignalChannel, remoteWindowInputAckSignalChannel } from '@zterm/shared';
// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { createRef, useState } from 'react';
import type { RemoteWindowCorner } from './remote-window-overlay-constants';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Capacitor } from '@capacitor/core';
import { Keyboard } from '@capacitor/keyboard';
import { ImeAnchor } from '../../plugins/ImeAnchorPlugin';
import { RemoteWindowBottomDocks } from './RemoteWindowBottomDocks';
import { RemoteWindowSideGutterRails } from './RemoteWindowSideGutterRails';
import { writeStoredRemoteWindowShortcutActions } from '../../hooks/useRemoteWindowShortcutStorage';
import { createDefaultRemoteWindowShortcutActions } from '../../lib/remote-window-shortcut-actions';
import { useRemoteWindowBackNavigation } from './useRemoteWindowBackNavigation';
import { RemoteWindowQuickBarBody } from './RemoteWindowQuickBarBody';
import { resolveRemoteWindowRenderProjection, dispatchRemoteWindowStandaloneText } from './remote-window-overlay-projection';
import {
  HARMONY_IME_ROUTE_TABLE,
  HARMONY_WEB_IME_SUMMON_TABLE,
  REMOTE_WINDOW_BOTTOM_QUICK_STRIP_LAYOUT_TABLE,
  REMOTE_WINDOW_COMPOSER_ENTER_TABLE,
  REMOTE_WINDOW_QUICK_STRIP_ORDER_TABLE,
  REMOTE_WINDOW_QUICK_STRIP_VISIBILITY_TABLE,
  decideBottomQuickStripLayout,
  decideBottomQuickStripOrder,
  decideBottomQuickStripVisibility,
  decideHarmonyImeRoute,
  decideHarmonyWebImeSummon,
  decideRemoteWindowComposerEnterAction,
  isMobileImeEnterBeforeInput,
  resolveRemoteWindowEffectivePasteShortcut,
} from './remote-window-bottom-docks-policy';
import type { RemoteWindowStreamTargetManifest } from '../../lib/types';

vi.mock('@capacitor/keyboard', () => ({
  Keyboard: {
    show: vi.fn().mockResolvedValue(undefined),
    hide: vi.fn().mockResolvedValue(undefined),
  },
}));

vi.mock('../../plugins/ImeAnchorPlugin', () => ({
  ImeAnchor: {
    setEditorActive: vi.fn().mockResolvedValue({}),
    show: vi.fn().mockResolvedValue({}),
    hide: vi.fn().mockResolvedValue(undefined),
  },
}));

const activeTarget: RemoteWindowStreamTargetManifest = {
  streamTargetId: 'app-window:101',
  videoTarget: {
    kind: 'app-window',
    appBundleId: 'com.apple.Safari',
    pid: 42,
    windowId: '101',
    title: 'Safari',
    windowBoundsTopLeftPx: { x: 0, y: 0, width: 1280, height: 800 },
  },
  inputTarget: { kind: 'app-window' },
  streamMode: 'interactive',
  focusPolicy: 'bring-to-focus',
  inputRoute: 'os-event',
  capture: {
    source: 'ScreenCaptureKit',
    coordinateSpace: 'macos-top-left-px',
    scale: 1,
    createdAt: '2026-12-07T00:00:00.000Z',
  },
};

function createProps(overrides: Partial<Parameters<typeof RemoteWindowBottomDocks>[0]> = {}) {
  return {
    activeSessionId: 'session-1',
    streamId: 'stream-1',
    activeTarget,
    targets: [activeTarget],
    imeOpen: false,
    bottomInsetPx: 0,
    bottomChromeInsetPx: 0,
    pasteShortcut: 'cmd+v' as const,
    quickBarExpanded: false,
    onToggleQuickBar: vi.fn(),
    quickBarPillButtonRef: createRef<HTMLButtonElement | null>(),
    quickBarPillHandlers: {
      onPointerDown: vi.fn(),
      onPointerMove: vi.fn(),
      onPointerUp: vi.fn(),
      onPointerCancel: vi.fn(),
      onTouchStart: vi.fn(),
      onTouchMove: vi.fn(),
      onTouchEnd: vi.fn(),
      onTouchCancel: vi.fn(),
    },
    suppressQuickBarPillClickRef: { current: false },
    quickBarDockRef: createRef<HTMLDivElement | null>(),
    suppressBackgroundCloseUntilRef: { current: 0 },
    onRequestKeyboard: vi.fn(),
    remoteTextInputFocusNonce: 0,
    onSelectTarget: vi.fn(),
    sendInput: vi.fn().mockReturnValue(true),
    renderStreamQuickBar: () => null,
    ...overrides,
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  window.localStorage.clear();
  vi.mocked(Keyboard.show).mockReset().mockResolvedValue(undefined);
  vi.mocked(Keyboard.hide).mockReset().mockResolvedValue(undefined);
  vi.mocked(ImeAnchor.setEditorActive).mockReset().mockResolvedValue({});
  vi.mocked(ImeAnchor.hide).mockReset().mockResolvedValue(undefined);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('landscape floating docks through the public components', () => {
  const sizes: Record<string, { width: number; height: number }> = {
    'remote-window-own-quickbar-dock': { width: 440, height: 140 },
    'remote-window-pc-keyboard-panel': { width: 560, height: 350 },
    'remote-window-input-fav-dock': { width: 440, height: 240 },
  };
  beforeEach(() => {
    vi.spyOn(window, 'innerWidth', 'get').mockReturnValue(1000);
    vi.spyOn(window, 'innerHeight', 'get').mockReturnValue(600);
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const size = sizes[this.dataset.testid ?? ''];
      const width = size ? Math.min(size.width, window.innerWidth - 16) : 0;
      const height = size ? Math.min(size.height, window.innerHeight - 16) : 0;
      const x = Number.parseFloat(this.style.left) || 0;
      const y = Number.parseFloat(this.style.top) || 0;
      return { x, y, left: x, top: y, right: x + width, bottom: y + height, width, height, toJSON() {} };
    });
  });

  function pointer(node: HTMLElement, type: string, x: number, y: number, pointerId = 7) {
    node.setPointerCapture = vi.fn();
    node.hasPointerCapture = vi.fn().mockReturnValue(true);
    node.releasePointerCapture = vi.fn();
    const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 });
    Object.defineProperty(event, 'pointerId', { value: pointerId });
    fireEvent(node, event);
  }
  function floatingProps() {
    return createProps({
      landscapeFloating: true,
      quickBarExpanded: true,
      onBottomOcclusionChange: vi.fn(),
      renderStreamQuickBar: (props) => <RemoteWindowQuickBarBody {...props} shortcutsOnly />,
    });
  }

  it.each(['工具', '输入'])('keeps %s vertical drag local, suppresses its release click and restores the corner', label => {
    const props = createProps({ openCorner: null, onToggleCorner: vi.fn(), onInputExpandedChange: vi.fn(), onBottomOcclusionChange: vi.fn() });
    const panel = (openCorner: 'tools' | 'input' | null) => <div data-workspace-controls="">
      <RemoteWindowBottomDocks {...props} openCorner={openCorner} />
    </div>;
    const { rerender, container } = render(panel(null));
    const pill = screen.getByRole('button', { name: label });
    vi.spyOn(container.firstElementChild!, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 100, 350, 400));
    vi.spyOn(pill, 'getBoundingClientRect').mockReturnValue(new DOMRect(10, 440, 64, 48));
    pointer(pill, 'pointerdown', 20, 450);
    pointer(pill, 'pointermove', 150, 380);
    pointer(pill, 'pointerup', 150, 380);
    fireEvent.click(pill);
    expect(props.onToggleCorner).not.toHaveBeenCalled();
    expect(pill.style.translate).toBe('0 -70px');
    pointer(pill, 'pointerdown', 20, 380);
    pointer(pill, 'pointerup', 20, 380);
    fireEvent.click(pill);
    const open = label === '工具' ? 'tools' : 'input';
    expect(props.onToggleCorner).toHaveBeenCalledWith(open);
    rerender(panel(open));
    if (open === 'tools') expect(props.onBottomOcclusionChange).toHaveBeenLastCalledWith(0);
    rerender(panel(null));
    expect(screen.getByRole('button', { name: label }).style.translate).toBe('');
  });

  it('uses the same flat actions for streamed shortcuts and the composer', () => {
    render(<RemoteWindowBottomDocks {...floatingProps()} />);
    const bar = screen.getByTestId('remote-window-quickbar');
    expect(bar.style.boxShadow).toBe('');
    const keys = within(bar).getAllByRole('button');
    expect(keys.length).toBeGreaterThan(1);
    for (const key of keys) {
      expect(key.classList.contains('stream-action')).toBe(true);
      expect(key.classList.contains('amb-button')).toBe(false);
      expect(key.style.boxShadow || key.style.textShadow).toBe('');
    }
  });

  it('reuses the window strip in a measured portrait composer and restores the quick bar', () => {
    const other = { ...activeTarget, streamTargetId: 'other', videoTarget: {
      ...activeTarget.videoTarget, pid: 77, appBundleId: 'org.example.Editor', title: 'Editor', windowId: '303',
    } };
    const props = { ...floatingProps(), landscapeFloating: false, targets: [activeTarget, other] };
    render(<RemoteWindowBottomDocks {...props} />);
    const open = screen.getByTestId('remote-window-input-fav-toggle-pill');
    expect(screen.getByTestId('remote-window-quickbar-slot-other')).toBeTruthy();
    fireEvent.click(open);
    const dock = screen.getByTestId('remote-window-input-fav-dock');
    expect(screen.queryByTestId('remote-window-own-quickbar-dock')).toBeNull();
    expect(dock.style.position).toBe('absolute');
    const direct = within(dock).getByTestId('remote-window-direct-ime-toggle');
    expect(direct.getAttribute('aria-pressed')).toBe('false');
    expect(direct.hasAttribute('disabled')).toBe(false);
    for (const action of within(dock).getAllByRole('button')) {
      expect(action.classList.contains('stream-action')).toBe(true);
      expect(action.style.background || action.style.color).toBe('');
    }
    expect(props.onBottomOcclusionChange).toHaveBeenLastCalledWith(288);
    fireEvent.click(within(dock).getByTestId('remote-window-quickbar-slot-other'));
    expect(props.onSelectTarget).toHaveBeenCalledWith(other);
    fireEvent.click(open);
    expect(screen.getByTestId('remote-window-own-quickbar-dock')).toBeTruthy();
  });

  it('gives landscape video the whole surface and keeps a compact collapsible scroll lane', () => {
    const projection = resolveRemoteWindowRenderProjection({
      phase: 'targetLocked', mode: 'fullscreen', pipActive: false, landscapeFullscreen: true,
      embedded: false, embeddedFullscreen: false, showEmbeddedLockedToolbar: false,
      hasRenderStreamQuickBar: true, isDesktopTarget: true, networkHudOpen: false,
      hasCompositeLayout: false, hasLockedAppWindowGroup: true, inputMode: 'touch',
      fullscreenOverlayStyle: {}, floatingOverlayStyle: {}, embeddedOverlayStyle: {}, baseFullscreenOverlayStyle: {},
    });
    expect(projection).not.toHaveProperty('showWindowGroupRail');
    expect(projection.showCompositeStrip).toBe(false);
    expect(projection.showLockedToolbar).toBe(true);
    const props = floatingProps();
    const { rerender } = render(<RemoteWindowBottomDocks {...props} />);
    expect(screen.queryByTestId('remote-window-quickbar-fixed-row-1')).toBeNull();
    expect(within(screen.getByTestId('remote-window-quickbar-transfer-grid')).getByLabelText('图片')).toBeTruthy();
    fireEvent.click(screen.getByTestId('remote-window-quickbar-toggle-pill'));
    expect(props.onToggleQuickBar).toHaveBeenCalledTimes(1);
    rerender(<RemoteWindowBottomDocks {...props} quickBarExpanded={false} />);
    expect(screen.queryByTestId('remote-window-own-quickbar-dock')).toBeNull();
    fireEvent.click(screen.getByTestId('remote-window-quickbar-toggle-pill'));
    expect(props.onToggleQuickBar).toHaveBeenCalledTimes(2);
  });

  it('opens PC keyboard from Input, hides Tools and Input cleanly, stretches every row full-width, and sends keys', () => {
    const props = floatingProps();
    const videoTouch = vi.fn();
    render(<div><button onPointerDown={videoTouch}>video surface</button><RemoteWindowBottomDocks {...props} /></div>);
    fireEvent.click(screen.getByTestId('remote-window-input-fav-toggle-pill'));
    const inputPanel = screen.getByTestId('remote-window-input-fav-dock');
    fireEvent.click(within(inputPanel).getByRole('button', { name: '电脑键盘' }));
    const keyboard = screen.getByTestId('remote-window-pc-keyboard-panel');
    expect(screen.queryByTestId('remote-window-own-quickbar-dock')).toBeNull();
    expect(screen.queryByTestId('remote-window-input-fav-dock')).toBeNull();
    expect(keyboard).toBeTruthy();
    expect(keyboard.dataset.pcKeyboardView).toBe('main');
    expect(props.sendInput).not.toHaveBeenCalled();

    // Every main row stretches edge-to-edge and every key has proportional flex + minWidth 0.
    for (const rowTestId of [
      'remote-window-pc-keyboard-modifiers',
      'remote-window-pc-keyboard-row-symbols',
      'remote-window-pc-keyboard-row-q',
      'remote-window-pc-keyboard-row-a',
      'remote-window-pc-keyboard-row-z',
      'remote-window-pc-keyboard-row-bottom',
    ]) {
      const row = within(keyboard).getByTestId(rowTestId);
      expect(row.style.width).toBe('100%');
      for (const btn of Array.from(row.querySelectorAll('button'))) {
        expect(Number.parseFloat(btn.style.flexGrow)).toBeGreaterThan(0);
        expect(btn.style.minWidth).toBe('0px');
      }
    }

    // Complete main desktop keys + live Shift symbol update.
    expect(within(keyboard).getByRole('button', { name: '`' })).toBeTruthy();
    expect(within(keyboard).getByRole('button', { name: 'CapsLock' })).toBeTruthy();
    expect(within(keyboard).getByRole('button', { name: 'Delete' })).toBeTruthy();
    expect(within(keyboard).getByRole('button', { name: 'Esc' })).toBeTruthy();
    expect(within(keyboard).getByRole('button', { name: 'Tab' })).toBeTruthy();
    fireEvent.click(within(keyboard).getByRole('button', { name: 'Shift' }));
    expect(within(keyboard).getByRole('button', { name: '~' })).toBeTruthy();
    expect(within(keyboard).getByRole('button', { name: '!' })).toBeTruthy();
    fireEvent.click(within(keyboard).getByRole('button', { name: 'Shift' }));

    // Function & Navigation view completeness.
    fireEvent.click(within(keyboard).getByRole('button', { name: '功能与导航' }));
    for (const keyName of ['F1', 'F12', 'Ins', 'Del', 'Home', 'End', 'PgUp', 'PgDn', 'PrtScr', 'ScrLk', 'Pause']) {
      expect(within(keyboard).getByRole('button', { name: keyName === 'Del' ? 'Delete' : keyName })).toBeTruthy();
    }
    expect(within(keyboard).getByTestId('remote-window-pc-keyboard-arrow-cluster')).toBeTruthy();

    // Return to main view and verify dispatch & no inline background/color overrides on normal keys.
    fireEvent.click(within(keyboard).getByRole('button', { name: '主键盘' }));
    const qKey = within(keyboard).getByRole('button', { name: 'Q' });
    expect(qKey.closest('.stream-keyboard')).toBe(keyboard);
    expect(qKey.style.background || qKey.style.color).toBe('');
    const keyPosition = [keyboard.style.left, keyboard.style.top];
    pointer(qKey, 'pointerdown', 300, 300);
    pointer(qKey, 'pointerup', 300, 300);
    fireEvent.click(qKey);
    expect([keyboard.style.left, keyboard.style.top]).toEqual(keyPosition);
    expect(props.sendInput).toHaveBeenCalledTimes(2);
    expect(props.sendInput).toHaveBeenNthCalledWith(1, 'session-1', expect.objectContaining({
      streamId: 'stream-1', targetId: 'app-window:101', event: expect.objectContaining({ kind: 'key', key: 'q', phase: 'down' }),
    }));
    expect(props.sendInput).toHaveBeenNthCalledWith(2, 'session-1', expect.objectContaining({ event: expect.objectContaining({ key: 'q', phase: 'up' }) }));
    expect(props.onBottomOcclusionChange).toHaveBeenLastCalledWith(350);
    expect(keyboard.style.right).toBe('0px');
    pointer(screen.getByRole('button', { name: 'video surface' }), 'pointerdown', 900, 40);
    expect(videoTouch).toHaveBeenCalledTimes(1);

    // Switch back cleanly to text input.
    fireEvent.click(within(keyboard).getByTestId('remote-window-pc-keyboard-to-input'));
    expect(screen.queryByTestId('remote-window-pc-keyboard-panel')).toBeNull();
    expect(screen.getByTestId('remote-window-input-fav-dock')).toBeTruthy();
  });

  it('shows IME key-press highlight and floating preview bubble and supports floating mode on wide screens', () => {
    vi.spyOn(window, 'innerWidth', 'get').mockReturnValue(900);
    vi.spyOn(window, 'innerHeight', 'get').mockReturnValue(800);
    const props = floatingProps();
    render(<RemoteWindowBottomDocks {...props} />);
    fireEvent.click(screen.getByTestId('remote-window-input-fav-toggle-pill'));
    fireEvent.click(within(screen.getByTestId('remote-window-input-fav-dock')).getByRole('button', { name: '电脑键盘' }));
    const keyboard = screen.getByTestId('remote-window-pc-keyboard-panel');
    const qKey = within(keyboard).getByRole('button', { name: 'Q' });
    pointer(qKey, 'pointerdown', 100, 100);
    expect(qKey.getAttribute('data-pressed')).toBe('true');
    expect(within(qKey).getByTestId('remote-window-pc-key-preview').textContent).toBe('Q');
    pointer(qKey, 'pointerup', 100, 100);

    const floatToggle = within(keyboard).getByTestId('remote-window-pc-keyboard-float-toggle');
    fireEvent.click(floatToggle);
    expect(keyboard.getAttribute('data-pc-keyboard-floating')).toBe('true');
    expect(props.onBottomOcclusionChange).toHaveBeenLastCalledWith(0);

    const dragHandle = within(keyboard).getByTestId('remote-window-pc-keyboard-drag-handle');
    const initialLeft = keyboard.style.left;
    pointer(dragHandle, 'pointerdown', 200, 200);
    pointer(dragHandle, 'pointermove', 260, 150);
    pointer(dragHandle, 'pointerup', 260, 150);
    expect(keyboard.style.left).not.toBe(initialLeft);

    fireEvent.click(floatToggle);
    expect(keyboard.getAttribute('data-pc-keyboard-floating')).toBeNull();
    expect(props.onBottomOcclusionChange).toHaveBeenLastCalledWith(350);
  });

  it('clamps each panel, ends cancelled drags and restores dock layout on portrait rotation', () => {
    const props = floatingProps();
    const { rerender } = render(<RemoteWindowBottomDocks {...props} />);
    fireEvent.click(screen.getByTestId('remote-window-input-fav-toggle-pill'));
    fireEvent.click(within(screen.getByTestId('remote-window-input-fav-dock')).getByRole('button', { name: '电脑键盘' }));
    const keyboard = screen.getByTestId('remote-window-pc-keyboard-panel');
    expect(keyboard.style.position).toBe('fixed');
    expect(keyboard.style.left).toBe('0px');
    expect(keyboard.style.right).toBe('0px');
    vi.spyOn(window, 'innerWidth', 'get').mockReturnValue(620);
    vi.spyOn(window, 'innerHeight', 'get').mockReturnValue(400);
    fireEvent(window, new Event('resize'));
    expect(keyboard.style.left).toBe('0px');
    rerender(<RemoteWindowBottomDocks {...props} landscapeFloating={false} />);
    expect(screen.getByRole('button', { name: '关闭电脑键盘' })).toBeTruthy();
    expect(keyboard.style.left).toBe('0px');
    expect(keyboard.style.bottom).toBe('0px');
    expect(props.onBottomOcclusionChange).toHaveBeenLastCalledWith(350);
    rerender(<RemoteWindowBottomDocks {...props} />);
    expect(screen.getByRole('button', { name: '关闭电脑键盘' })).toBeTruthy();
    expect(props.onBottomOcclusionChange).toHaveBeenLastCalledWith(350);
  });

  it('keeps text entry available without dragging the native IME', () => {
    const props = floatingProps();
    render(<RemoteWindowBottomDocks {...props} />);
    fireEvent.click(screen.getByTestId('remote-window-input-fav-toggle-pill'));
    const composer = screen.getByTestId('remote-window-input-fav-dock');
    const quickbar = screen.getByTestId('remote-window-own-quickbar-dock');
    expect(composer).toBeTruthy();
    expect(quickbar).toBeTruthy();
    expect(props.sendInput).not.toHaveBeenCalled();
    fireEvent.change(screen.getByTestId('remote-window-standalone-input'), { target: { value: 'floating text' } });
    fireEvent.click(screen.getByTestId('remote-window-standalone-send'));
    expect(props.sendInput).toHaveBeenCalledWith('session-1', expect.objectContaining({ event: expect.objectContaining({ text: 'floating text' }) }));
  });

  it('reclamps for the IME and visual viewport, keeps the handle reachable, and releases observers and listeners', () => {
    const visual = Object.assign(new EventTarget(), { offsetLeft: 0, offsetTop: 0, width: 1000, height: 600 });
    vi.stubGlobal('visualViewport', visual);
    const observed: Array<{ disconnect: ReturnType<typeof vi.fn> }> = [];
    vi.stubGlobal('ResizeObserver', class {
      disconnect = vi.fn();
      observe = vi.fn();
      constructor() { observed.push(this); }
    });
    const addWindow = vi.spyOn(window, 'addEventListener');
    const removeWindow = vi.spyOn(window, 'removeEventListener');
    const addVisual = vi.spyOn(visual, 'addEventListener');
    const removeVisual = vi.spyOn(visual, 'removeEventListener');
    const props = floatingProps();
    const { rerender, unmount } = render(<RemoteWindowBottomDocks {...props} />);
    fireEvent.click(screen.getByTestId('remote-window-input-fav-toggle-pill'));
    fireEvent.click(within(screen.getByTestId('remote-window-input-fav-dock')).getByRole('button', { name: '电脑键盘' }));
    const keyboard = screen.getByTestId('remote-window-pc-keyboard-panel');
    visual.height = 350;
    rerender(<RemoteWindowBottomDocks {...props} imeOpen bottomInsetPx={250} />);
    expect(keyboard.style.display).toBe('flex');
    expect(keyboard.style.bottom).toBe('0px');
    expect(screen.getByRole('button', { name: '关闭电脑键盘' })).toBeTruthy();
    expect(within(keyboard).getByRole('button', { name: 'Q' })).toBeTruthy();
    expect(props.onBottomOcclusionChange).toHaveBeenLastCalledWith(350);
    visual.width = 600;
    visual.offsetLeft = 10;
    act(() => { visual.dispatchEvent(new Event('resize')); });
    expect(keyboard.style.left).toBe('0px');
    unmount();
    expect(observed.every((observer) => observer.disconnect.mock.calls.length === 1)).toBe(true);
    for (const [name, listener] of addWindow.mock.calls.filter(([name]) => name === 'resize')) {
      expect(removeWindow).toHaveBeenCalledWith(name, listener);
    }
    for (const [name, listener] of addVisual.mock.calls) {
      expect(removeVisual).toHaveBeenCalledWith(name, listener);
    }
  });
});

describe('RemoteWindow four-corner dock access', () => {
  it.each(['harmony', 'android'])('follows remote editable hits and misses without losing the draft on %s', platform => {
    const show = vi.fn(() => document.activeElement);
    const hide = vi.fn(() => document.activeElement);
    if (platform === 'harmony') vi.stubGlobal('ZTermHarmonyKeyboard', { show, hide });
    function Harness({ focus, blur }: { focus: number; blur: number }) {
      return <RemoteWindowBottomDocks {...createProps({
        ...useCornerProps(), workspace: true,
        remoteTextInputFocusNonce: focus, remoteTextInputBlurNonce: blur,
      })} />;
    }
    const { rerender } = render(<Harness focus={0} blur={0} />);
    rerender(<Harness focus={1} blur={0} />);
    const editor = screen.getByRole('textbox');
    expect(document.activeElement).toBe(editor);
    fireEvent.change(editor, { target: { value: 'unsent' } });
    rerender(<Harness focus={1} blur={1} />);
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(platform === 'harmony' ? hide : Keyboard.hide).toHaveBeenCalledTimes(1);
    if (platform === 'harmony') {
      expect(hide.mock.results[0].value).toBe(editor);
      expect(Keyboard.hide).not.toHaveBeenCalled();
    }
    rerender(<Harness focus={2} blur={1} />);
    expect(document.activeElement).toBe(screen.getByRole('textbox'));
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('unsent');
    expect(platform === 'harmony' ? show : Keyboard.show).toHaveBeenCalledTimes(2);
  });

  it('switches from another open corner to the HarmonyOS composer and shows keyboard on remote focus', () => {
    const show = vi.fn(() => document.activeElement);
    const hide = vi.fn(() => document.activeElement);
    vi.stubGlobal('ZTermHarmonyKeyboard', { show, hide });
    function Harness({ focus, blur }: { focus: number; blur: number }) {
      return <RemoteWindowBottomDocks {...createProps({
        ...useCornerProps(), workspace: true,
        remoteTextInputFocusNonce: focus, remoteTextInputBlurNonce: blur,
      })} />;
    }
    const { rerender } = render(<Harness focus={0} blur={0} />);
    fireEvent.click(screen.getByRole('button', { name: '工具' }));
    rerender(<Harness focus={1} blur={0} />);
    const editor = screen.getByRole('textbox');
    expect(document.activeElement).toBe(editor);
    expect(show).toHaveBeenCalledTimes(1);
    expect(show.mock.results[0]!.value).toBe(editor);
    rerender(<Harness focus={1} blur={1} />);
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(hide).toHaveBeenCalledTimes(1);
  });

  it('forwards HarmonyOS IMF attach text, delete, and enter events to remote window input in direct-IME mode', () => {
    window.localStorage.setItem('zterm:remote-window-direct-ime:v1', '1');
    vi.stubGlobal('ZTermHarmonyKeyboard', { show: vi.fn(), hide: vi.fn() });
    const sendInput = vi.fn();
    function Harness() {
      return <RemoteWindowBottomDocks {...createProps({
        ...useCornerProps(),
        workspace: true,
        sendInput,
      })} />;
    }
    render(<Harness />);
    const ime = (window as Window & { ZTermHarmonyIme?: { onText(t: string): void; onDelete(n: number): void; onEnter(): void } }).ZTermHarmonyIme;
    expect(ime).toBeTruthy();

    vi.useFakeTimers();
    try {
      act(() => {
        ime!.onText('你好');
      });
      expect(sendInput).not.toHaveBeenCalled();
      expect(screen.getByTestId('remote-window-direct-ime-staging-preview').textContent).toContain('你好');
      act(() => {
        vi.advanceTimersByTime(500);
      });
      expect(sendInput).toHaveBeenCalledWith('session-1', expect.objectContaining({
        event: expect.objectContaining({ kind: 'key', phase: 'down', text: '你好' }),
      }));

      // Advance past the 1200ms burst window so an isolated single Backspace flushes immediately.
      act(() => {
        vi.advanceTimersByTime(1300);
      });
      sendInput.mockClear();
      act(() => {
        ime!.onDelete(1);
      });
      expect(sendInput.mock.calls.map((c) => c[1].event)).toEqual([
        expect.objectContaining({ kind: 'key', phase: 'down', key: 'Backspace', code: 'Backspace' }),
        expect.objectContaining({ kind: 'key', phase: 'up', key: 'Backspace', code: 'Backspace' }),
      ]);

      sendInput.mockClear();
      act(() => {
        ime!.onEnter();
      });
      expect(sendInput).toHaveBeenCalledWith('session-1', expect.objectContaining({
        event: expect.objectContaining({ kind: 'key', key: 'Enter', code: 'Enter' }),
      }));
    } finally {
      vi.useRealTimers();
    }
  });
  function useCornerProps() {
    const { openCorner, toggleCorner, setInputExpanded } = useRemoteWindowBackNavigation({
      active: false, fullscreen: true, lockedToolbarRef: createRef<HTMLDivElement>(),
      shrinkFullscreen: vi.fn(), exitLocalStream: vi.fn(),
    });
    return { openCorner, onToggleCorner: toggleCorner, onInputExpandedChange: setInputExpanded };
  }

  it.each(['harmony', 'capacitor'])('routes the first tap and repeated editor taps only to the focused composer on %s', platform => {
    const show = vi.fn(() => document.activeElement);
    if (platform === 'harmony') vi.stubGlobal('ZTermHarmonyKeyboard', { show });
    const terminal = vi.fn();
    function Harness() {
      return <RemoteWindowBottomDocks {...createProps({
        ...useCornerProps(), workspace: true, onRequestKeyboard: terminal,
      })} />;
    }
    render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: '输入' }));
    const editor = screen.getByRole('textbox');
    expect(document.activeElement).toBe(editor);
    expect(terminal).not.toHaveBeenCalled();
    const request = platform === 'harmony' ? show : Keyboard.show;
    expect(request).toHaveBeenCalledTimes(1);
    fireEvent.click(editor);
    expect(request).toHaveBeenCalledTimes(2);
    editor.blur();
    fireEvent.click(editor);
    expect(document.activeElement).toBe(editor);
    expect(request).toHaveBeenCalledTimes(3);
    if (platform === 'harmony') {
      expect(show.mock.results.map(result => result.value)).toEqual([editor, editor, editor]);
      expect(Keyboard.show).not.toHaveBeenCalled();
    }
  });

  it('does not request a keyboard while the workspace input is read-only', () => {
    function Harness() {
      return <RemoteWindowBottomDocks {...createProps({
        ...useCornerProps(), workspace: true, inputBlocked: true, sendInput: undefined,
      })} />;
    }
    render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: '输入' }));
    const editor = screen.getByRole('textbox');
    fireEvent.click(editor);
    expect(Keyboard.show).not.toHaveBeenCalled();
  });

  it.each(['corner', 'remote'] as const)('focuses the composer immediately from %s and refocuses on a new remote tap', (entry) => {
    function Harness({ focus }: { focus: number }) {
      return <RemoteWindowBottomDocks {...createProps({
        ...useCornerProps(), remoteTextInputFocusNonce: focus,
      })} />;
    }
    const { rerender } = render(<Harness focus={0} />);
    if (entry === 'corner') {
      const button = screen.getByRole('button', { name: '输入' });
      fireEvent.pointerDown(button, { pointerType: 'touch' });
      fireEvent.pointerUp(button, { pointerType: 'touch' });
      fireEvent.click(button);
    } else {
      rerender(<Harness focus={1} />);
    }
    const editor = screen.getByRole('textbox');
    expect(document.activeElement === editor).toBe(true);
    expect(Keyboard.show).toHaveBeenCalledTimes(1);
    editor.blur();
    rerender(<Harness focus={2} />);
    expect(document.activeElement === editor).toBe(true);
    expect(Keyboard.show).toHaveBeenCalledTimes(2);
  });

  it('keeps remote focus, send and collapse on one input card', () => {
    const sendInput = vi.fn().mockReturnValue(true);
    function Harness({ focus }: { focus: number }) {
      return <RemoteWindowBottomDocks {...createProps({
        ...useCornerProps(), sendInput, remoteTextInputFocusNonce: focus,
      })} />;
    }
    const { rerender } = render(<Harness focus={0} />);
    rerender(<Harness focus={1} />);
    const card = screen.getByTestId('remote-window-input-fav-dock');
    expect(screen.queryByTestId('remote-window-input-fav-toggle-pill')).toBeNull();
    expect(within(card).getByTestId('remote-window-input-collapse-bar')).toBeTruthy();
    fireEvent.change(within(card).getByRole('textbox'), { target: { value: 'test' } });
    fireEvent.click(within(card).getByRole('button', { name: '发送' }));
    expect(sendInput.mock.calls.map(([, input]) => [input.event.phase, input.event.text]))
      .toEqual([['down', 'test']]);
    sendInput.mockClear();
    expect(screen.queryByTestId('remote-window-input-fav-dock')).toBeNull();
    fireEvent.click(screen.getByTestId('remote-window-input-fav-toggle-pill'));
    fireEvent.click(screen.getByTestId('remote-window-input-collapse-bar'));
    expect(screen.queryByTestId('remote-window-input-fav-dock')).toBeNull();
    expect(sendInput).not.toHaveBeenCalled();
  });

  it('leaves the tools open while scrolling shortcuts, then dismisses on a tap outside', () => {
    function Tools() {
      const { openCorner, toggleCorner } = useRemoteWindowBackNavigation({
        active: true, fullscreen: true, lockedToolbarRef: createRef<HTMLDivElement>(),
        shrinkFullscreen: vi.fn(), exitLocalStream: vi.fn(),
      });
      return <RemoteWindowBottomDocks {...createProps({
        openCorner, onToggleCorner: toggleCorner, imeOpen: true, bottomInsetPx: 130,
        renderStreamQuickBar: () => <RemoteWindowQuickBarBody shortcutsOnly />,
      })} />;
    }
    render(<Tools />);
    fireEvent.click(screen.getByRole('button', { name: '工具' }));
    const dock = screen.getByTestId('remote-window-own-quickbar-dock');
    expect(dock.style.width).toBe('calc(100% - 104px)');
    expect(dock.style.maxHeight).toContain('172px');
    fireEvent.pointerDown(screen.getByTestId('remote-window-tools-scroll'));
    expect(screen.getByTestId('remote-window-corner-panel-tools')).toBeTruthy();
    fireEvent.pointerDown(document.body);
    expect(screen.queryByTestId('remote-window-corner-panel-tools')).toBeNull();
    expect(screen.getByTestId('remote-window-quickbar-toggle-pill')).toBeTruthy();
  });

  it('opens Tools from its corner without PC keyboard, and opens PC keyboard from Input with strict mutual exclusion', () => {
    function CornerDockHarness() {
      const corners = useCornerProps();
      return (
        <RemoteWindowBottomDocks
          {...createProps({
            ...corners,
            renderStreamQuickBar: () => <RemoteWindowQuickBarBody shortcutsOnly />,
          })}
        />
      );
    }

    render(<CornerDockHarness />);
    fireEvent.click(screen.getByRole('button', { name: '工具' }));
    const toolsPanel = screen.getByTestId('remote-window-corner-panel-tools');
    expect(toolsPanel.closest('[data-testid="remote-window-own-quickbar-dock"]')).toBeTruthy();
    expect(screen.getByTestId('remote-window-own-quickbar-dock').style.right).toBe('auto');
    expect(screen.queryByTestId('remote-window-quickbar-toggle-pill')).toBeNull();
    expect(within(toolsPanel).queryByTestId('remote-window-pc-keyboard-pill')).toBeNull();
    expect(within(toolsPanel).getByRole('button', { name: '工具' }).getAttribute('aria-expanded')).toBe('true');
    const toolStrip = within(toolsPanel).getByTestId('remote-window-tool-action-strip');
    expect(toolStrip.style.flexWrap).toBe('wrap');
    const rows = within(toolsPanel).getByTestId('remote-window-tools-scroll');
    expect(rows.style.overflowY).toBe('auto');
    expect(rows.contains(toolStrip)).toBe(true);
    expect(rows.contains(screen.getByTestId('remote-window-tools-collapse-bar'))).toBe(false);
    const quickBar = within(toolsPanel).getByTestId('remote-window-quickbar');
    expect(rows.contains(quickBar)).toBe(true);
    expect(getComputedStyle(quickBar).flexDirection).toBe('column');
    expect(getComputedStyle(quickBar).overflowX).not.toBe('auto');
    expect(getComputedStyle(within(quickBar).getByTestId('remote-window-quickbar-row-1')).flexDirection).toBe('column');
    expect(within(toolsPanel).getByTestId('remote-window-tool-primary-grid').style.flexWrap).toBe('wrap');
    expect(within(quickBar).getByTestId('remote-window-quickbar-transfer-grid').style.flexWrap).toBe('wrap');
    expect(within(quickBar).getByTestId('remote-window-quickbar-category-nav')).toBeTruthy();
    expect(within(quickBar).getByTestId('remote-window-quickbar-category-combo')).toBeTruthy();
    expect(within(quickBar).queryByTestId('remote-window-quickbar-advanced')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: '输入' }));
    expect(screen.queryByTestId('remote-window-corner-panel-tools')).toBeNull();
    const inputPanel = screen.getByTestId('remote-window-input-fav-dock');
    fireEvent.click(within(inputPanel).getByTestId('remote-window-pc-keyboard-pill'));
    expect(screen.getByTestId('remote-window-pc-keyboard-panel')).toBeTruthy();
    expect(screen.queryByTestId('remote-window-corner-panel-tools')).toBeNull();
    expect(screen.queryByTestId('remote-window-own-quickbar-dock')).toBeNull();
    expect(screen.queryByTestId('remote-window-input-fav-dock')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: '输入' }));
    const inputPanelAgain = screen.getByTestId('remote-window-input-fav-dock');
    expect(screen.queryByTestId('remote-window-input-fav-toggle-pill')).toBeNull();
    expect(within(inputPanelAgain).getByRole('button', { name: '输入' })).toBeTruthy();
    expect(inputPanelAgain.style.bottom).toBe('2px');
    expect(screen.queryByTestId('remote-window-corner-panel-tools')).toBeNull();
    expect(screen.queryByTestId('remote-window-pc-keyboard-panel')).toBeNull();
    expect(within(inputPanelAgain).getByRole('button', { name: '输入' }).getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(within(inputPanelAgain).getByRole('button', { name: '输入' }));
    expect(screen.queryByTestId('remote-window-input-fav-dock')).toBeNull();
    expect(screen.getByTestId('remote-window-input-fav-toggle-pill')).toBeTruthy();
  });
});

describe('RemoteWindowBottomDocks IME close on send', () => {
  it('opens IME on remote text input focus and closes IME via Keyboard.hide() after clicking send', () => {
    const props = createProps();
    const { rerender } = render(<RemoteWindowBottomDocks {...props} />);

    rerender(<RemoteWindowBottomDocks {...props} remoteTextInputFocusNonce={1} />);
    vi.advanceTimersByTime(100);

    const textarea = screen.getByTestId('remote-window-standalone-input') as HTMLTextAreaElement;
    expect(textarea).toBeTruthy();
    expect(Keyboard.show).toHaveBeenCalled();

    fireEvent.change(textarea, { target: { value: 'hello world' } });
    fireEvent.click(screen.getByTestId('remote-window-standalone-send'));

    expect(props.sendInput).toHaveBeenCalledWith(
      'session-1',
      expect.objectContaining({
        streamId: 'stream-1',
        targetId: 'app-window:101',
        event: expect.objectContaining({ kind: 'key', text: 'hello world' }),
      }),
    );
    expect(screen.queryByTestId('remote-window-standalone-input')).toBeNull();
    expect(Keyboard.hide).toHaveBeenCalledTimes(1);
  });

  it('cancels pending Keyboard.show() focus timer when user sends immediately', () => {
    const props = createProps();
    const { rerender } = render(<RemoteWindowBottomDocks {...props} />);

    rerender(<RemoteWindowBottomDocks {...props} remoteTextInputFocusNonce={1} />);
    const textarea = screen.getByTestId('remote-window-standalone-input') as HTMLTextAreaElement;
    vi.mocked(Keyboard.show).mockClear();

    fireEvent.change(textarea, { target: { value: 'fast send' } });
    fireEvent.click(screen.getByTestId('remote-window-standalone-send'));

    expect(Keyboard.hide).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(100);
    expect(Keyboard.show).not.toHaveBeenCalled();
  });

  it('closes IME via Keyboard.hide() when pressing Enter without Shift', () => {
    const props = createProps();
    const { rerender } = render(<RemoteWindowBottomDocks {...props} />);

    rerender(<RemoteWindowBottomDocks {...props} remoteTextInputFocusNonce={1} />);
    vi.advanceTimersByTime(100);

    const textarea = screen.getByTestId('remote-window-standalone-input') as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: 'enter send' } });
    fireEvent.keyDown(textarea, { key: 'Enter', shiftKey: false });

    expect(screen.queryByTestId('remote-window-standalone-input')).toBeNull();
    expect(Keyboard.hide).toHaveBeenCalledTimes(1);
  });

  it('keeps input dock open and does not call Keyboard.hide() when auto-collapse is toggled off', () => {
    const props = createProps();
    const { rerender } = render(<RemoteWindowBottomDocks {...props} />);

    rerender(<RemoteWindowBottomDocks {...props} remoteTextInputFocusNonce={1} />);
    vi.advanceTimersByTime(100);

    fireEvent.click(screen.getByTestId('remote-window-auto-collapse-toggle'));
    const textarea = screen.getByTestId('remote-window-standalone-input') as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: 'keep open' } });
    fireEvent.click(screen.getByTestId('remote-window-standalone-send'));

    expect(screen.getByTestId('remote-window-standalone-input')).toBeTruthy();
    expect(Keyboard.hide).not.toHaveBeenCalled();
  });

  it.each(['harmony', 'android'])('opens and closes IME in direct-IME mode on %s', (platform) => {
    const show = vi.fn();
    const hide = vi.fn();
    if (platform === 'harmony') vi.stubGlobal('ZTermHarmonyKeyboard', { show, hide });
    window.localStorage.setItem('zterm:remote-window-direct-ime:v1', '1');
    const props = createProps();
    const { rerender } = render(<RemoteWindowBottomDocks {...props} />);

    rerender(<RemoteWindowBottomDocks {...props} remoteTextInputFocusNonce={1} remoteTextInputBlurNonce={0} />);
    expect(props.onRequestKeyboard).toHaveBeenCalledTimes(1);
    if (platform === 'harmony') {
      expect(show).toHaveBeenCalledTimes(1);
      expect(Keyboard.show).not.toHaveBeenCalled();
    } else {
      expect(Keyboard.show).toHaveBeenCalledTimes(1);
    }

    rerender(<RemoteWindowBottomDocks {...props} remoteTextInputFocusNonce={1} remoteTextInputBlurNonce={1} />);
    if (platform === 'harmony') {
      expect(hide).toHaveBeenCalledTimes(1);
      expect(Keyboard.hide).not.toHaveBeenCalled();
    } else {
      expect(Keyboard.hide).toHaveBeenCalledTimes(1);
      expect(ImeAnchor.hide).toHaveBeenCalledTimes(1);
    }
    expect(ImeAnchor.setEditorActive).toHaveBeenCalledWith({ active: false });
  });

  it('hides floating composer and opens IME directly when direct-IME mode is enabled', () => {
    const props = createProps();
    const { rerender } = render(<RemoteWindowBottomDocks {...props} />);

    rerender(<RemoteWindowBottomDocks {...props} remoteTextInputFocusNonce={1} />);
    vi.advanceTimersByTime(100);
    expect(screen.getByTestId('remote-window-standalone-input')).toBeTruthy();

    fireEvent.click(screen.getByTestId('remote-window-direct-ime-toggle'));
    expect(screen.queryByTestId('remote-window-standalone-input')).toBeNull();
    expect(props.onRequestKeyboard).toHaveBeenCalledTimes(1);

    // Subsequent remote input focus opens IME directly without re-opening floating composer
    rerender(<RemoteWindowBottomDocks {...props} remoteTextInputFocusNonce={2} />);
    expect(screen.queryByTestId('remote-window-standalone-input')).toBeNull();
    expect(props.onRequestKeyboard).toHaveBeenCalledTimes(2);
    expect(Keyboard.show).toHaveBeenCalled();

    // Switching back from direct-IME to floating composer disables native ImeAnchor focus lock
    // so typing into the standalone textarea works without focus-stealing loops.
    window.localStorage.setItem('zterm:remote-window-direct-ime:v1', '0');
    remoteWindowDirectImeSignalChannel.publish(false);
    rerender(<RemoteWindowBottomDocks {...props} remoteTextInputFocusNonce={3} />);
    vi.advanceTimersByTime(100);
    const restoredTextarea = screen.getByTestId('remote-window-standalone-input') as HTMLTextAreaElement;
    expect(restoredTextarea).toBeTruthy();
    expect(ImeAnchor.setEditorActive).toHaveBeenCalledWith({ active: true });
    fireEvent.change(restoredTextarea, { target: { value: 'after direct ime' } });
    expect(restoredTextarea.value).toBe('after direct ime');
  });

  it('focuses invisible direct-IME proxy on remote focus without opening composer, dispatches typing/IME/Backspace/Enter directly, and always opens composer on bottom-right input pill tap', () => {
    window.localStorage.setItem('zterm:remote-window-direct-ime:v1', '1');
    remoteWindowDirectImeSignalChannel.publish(true);
    const sendInput = vi.fn().mockReturnValue(true);
    const onToggleCorner = vi.fn();
    const onInputExpandedChange = vi.fn();
    const props = createProps({
      workspace: true,
      openCorner: null,
      imeOpen: false,
      sendInput,
      onToggleCorner,
      onInputExpandedChange,
    });
    const { rerender } = render(<RemoteWindowBottomDocks {...props} />);

    // Remote input focus under direct-IME focuses the invisible proxy and summons native IME ONLY without popping up composer.
    rerender(<RemoteWindowBottomDocks {...props} remoteTextInputFocusNonce={1} />);
    const proxy = screen.getByTestId('remote-window-direct-ime-proxy') as HTMLTextAreaElement;
    expect(document.activeElement).toBe(proxy);
    expect(proxy.value).toBe('\u200b');
    expect(onInputExpandedChange).toHaveBeenCalledWith(false);
    expect(props.onRequestKeyboard).toHaveBeenCalledTimes(1);
    expect(Keyboard.show).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('remote-window-standalone-input')).toBeNull();
    expect(screen.queryByTestId('remote-window-input-fav-dock')).toBeNull();

    // Direct typing and IME composition stabilize multi-char CJK commits WITHOUT wiping DOM value (preserves IME InputConnection).
    vi.useFakeTimers();
    try {
      fireEvent.compositionStart(proxy);
      fireEvent.change(proxy, { target: { value: '\u200bni' } });
      expect(sendInput).not.toHaveBeenCalled();
      fireEvent.change(proxy, { target: { value: '\u200b你好' } });
      fireEvent.compositionEnd(proxy);
      expect(sendInput).not.toHaveBeenCalled();
      expect(screen.getByTestId('remote-window-direct-ime-staging-preview').textContent).toContain('你好');
      act(() => {
        vi.advanceTimersByTime(500);
      });
      expect(sendInput).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          event: expect.objectContaining({ kind: 'key', phase: 'down', text: '你好' }),
        }),
      );
      expect(proxy.value).toBe('\u200b你好');

      // Backspace deleting the committed text inside burst window stages, then flushes remote Backspace key down+up.
      sendInput.mockClear();
      fireEvent.change(proxy, { target: { value: '\u200b你' } });
      act(() => {
        vi.advanceTimersByTime(900);
      });
      expect(sendInput).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          event: expect.objectContaining({ kind: 'key', phase: 'down', key: 'Backspace', code: 'Backspace' }),
        }),
      );
      expect(proxy.value).toBe('\u200b你');

      // Reset via Enter then verify empty-sentinel Backspace outside burst sends remote Backspace and restores sentinel.
      sendInput.mockClear();
      fireEvent.keyDown(proxy, { key: 'Enter' });
      expect(sendInput).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          event: expect.objectContaining({ kind: 'key', phase: 'down', key: 'Enter', code: 'Enter' }),
        }),
      );
      expect(proxy.value).toBe('\u200b');

      act(() => {
        vi.advanceTimersByTime(1300);
      });
      sendInput.mockClear();
      fireEvent.change(proxy, { target: { value: '' } });
      expect(sendInput).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          event: expect.objectContaining({ kind: 'key', phase: 'down', key: 'Backspace', code: 'Backspace' }),
        }),
      );
      expect(proxy.value).toBe('\u200b');
    } finally {
      vi.useRealTimers();
    }

    // Bottom-right input icon tap ALWAYS opens/toggles composer box even when direct-IME is active.
    fireEvent.click(screen.getByTestId('remote-window-input-fav-toggle-pill'));
    expect(onToggleCorner).toHaveBeenCalledWith('input');
    expect(document.activeElement).not.toBe(proxy);

    rerender(<RemoteWindowBottomDocks {...props} openCorner="input" remoteTextInputFocusNonce={1} />);
    expect(screen.getByTestId('remote-window-input-fav-dock')).toBeTruthy();
    expect(screen.getByTestId('remote-window-standalone-input')).toBeTruthy();
    expect(screen.getByTestId('remote-window-direct-ime-toggle')).toBeTruthy();
    expect(screen.getByTestId('remote-window-input-secondary').tagName).toBe('DETAILS');
    expect((screen.getByTestId('remote-window-input-secondary') as HTMLDetailsElement).open).toBe(false);

    // Workspace tools panel deduplicates Settings and Direct-IME/composer toggles (uniquely owned by top-right and bottom-right).
    rerender(<RemoteWindowBottomDocks {...props} openCorner="tools" onToggleOrientation={vi.fn()} />);
    expect(screen.queryByTestId('remote-window-more-toggle')).toBeNull();
    expect(screen.queryByTestId('remote-window-tools-direct-ime-toggle')).toBeNull();
    expect(screen.queryByTestId('remote-window-tools-open-composer')).toBeNull();
    expect(screen.queryByTestId('remote-window-tools-orientation-toggle')).toBeNull();
    expect(screen.getByTestId('remote-window-tools-collapse-bar')).toBeTruthy();

    // Standalone (non-workspace) tools panel keeps '设置' while omitting duplicate direct-IME/composer toggles.
    rerender(<RemoteWindowBottomDocks {...props} workspace={false} openCorner="tools" onToggleOrientation={vi.fn()} />);
    expect(screen.getByTestId('remote-window-more-toggle').textContent).toContain('设置');
    expect(screen.queryByTestId('remote-window-tools-direct-ime-toggle')).toBeNull();
    expect(screen.queryByTestId('remote-window-tools-open-composer')).toBeNull();
  });

  it('keeps workspace drafts scoped and cancels a retry or delayed Enter across focus changes', () => {
    const sendInput = vi.fn().mockReturnValue(true);
    const props = createProps({ sendInput });
    const other = { ...activeTarget, streamTargetId: 'app-window:102' };
    const view = (target: typeof activeTarget) => <RemoteWindowBottomDocks {...props} workspace
      activeTarget={target} openCorner="input" onInputExpandedChange={vi.fn()} />;
    const { rerender } = render(view(activeTarget));
    const input = screen.getByTestId('remote-window-standalone-input') as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: 'draft A' } });
    fireEvent.click(screen.getByTestId('remote-window-standalone-send'));
    const first = sendInput.mock.calls[0][1];
    rerender(view(other));
    expect(input.value).toBe('');
    act(() => vi.advanceTimersByTime(3000));
    expect(sendInput.mock.calls.map(([, payload]) => payload.event.phase)).toEqual(['down']);
    fireEvent.change(input, { target: { value: 'draft B' } });
    fireEvent.click(screen.getByTestId('remote-window-standalone-send'));
    const second = sendInput.mock.calls[1][1];
    const ack = (sequence: string, targetId: string) => act(() => remoteWindowInputAckSignalChannel.publish({
      sequence, streamId: 'stream-1', targetId, duplicate: false,
    }));
    ack(first.requestId, activeTarget.streamTargetId);
    ack(second.requestId, activeTarget.streamTargetId);
    expect(input.value).toBe('draft B');
    ack(second.requestId, other.streamTargetId);
    expect(input.value).toBe('');
    rerender(view(activeTarget));
    act(() => vi.advanceTimersByTime(3000));
    expect(sendInput.mock.calls.map(([, payload]) => [payload.targetId, payload.event.phase])).toEqual([
      [activeTarget.streamTargetId, 'down'],
      [other.streamTargetId, 'down'],
    ]);
    expect(input.value).toBe('draft A');
  });

  it('persists unsent draft across unmount/remount, retries with same idempotency key, and clears only on ACK', () => {
    const props = createProps();
    const { rerender, unmount } = render(<RemoteWindowBottomDocks {...props} />);
    rerender(<RemoteWindowBottomDocks {...props} remoteTextInputFocusNonce={1} />);
    vi.advanceTimersByTime(100);

    const textarea = screen.getByTestId('remote-window-standalone-input') as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: 'important unsent message' } });
    expect(window.localStorage.getItem('zterm:remote-window-active-draft:v1')).toBe('important unsent message');

    // Simulate closing UI / killing app and reopening: draft must still be there!
    unmount();
    const props2 = createProps();
    const view2 = render(<RemoteWindowBottomDocks {...props2} />);
    view2.rerender(<RemoteWindowBottomDocks {...props2} remoteTextInputFocusNonce={1} />);
    vi.advanceTimersByTime(100);
    const restored = screen.getByTestId('remote-window-standalone-input') as HTMLTextAreaElement;
    expect(restored.value).toBe('important unsent message');

    // Send without ACK -> draft stays persisted and retries with exact same requestId
    fireEvent.click(screen.getByTestId('remote-window-standalone-send'));
    expect(window.localStorage.getItem('zterm:remote-window-active-draft:v1')).toBe('important unsent message');
    const firstPayload = vi.mocked(props2.sendInput).mock.calls[0]?.[1] as { requestId?: string };
    expect(firstPayload.requestId).toBeTruthy();

    vi.advanceTimersByTime(2600);
    // Retry #2 uses the EXACT same idempotency key
    const retryPayload = vi.mocked(props2.sendInput).mock.calls[1]?.[1] as { requestId?: string };
    expect(retryPayload.requestId).toBe(firstPayload.requestId);
    expect(window.localStorage.getItem('zterm:remote-window-active-draft:v1')).toBe('important unsent message');

    // Daemon confirms receipt via zterm-rw-input-ack -> draft clears from localStorage
    remoteWindowInputAckSignalChannel.publish({
      sequence: firstPayload.requestId, streamId: 'stream-1', targetId: 'app-window:101', duplicate: false,
    });
    expect(window.localStorage.getItem('zterm:remote-window-active-draft:v1')).toBeNull();
  });

  it('prefers showRemoteIme on HarmonyOS when remote input focus nonce fires', () => {
    const show = vi.fn();
    const showRemoteIme = vi.fn();
    const hide = vi.fn();
    vi.stubGlobal('ZTermHarmonyKeyboard', { show, hide, showRemoteIme });
    const props = createProps();
    const { rerender } = render(<RemoteWindowBottomDocks {...props} />);
    rerender(<RemoteWindowBottomDocks {...props} remoteTextInputFocusNonce={1} />);
    expect(showRemoteIme).toHaveBeenCalledTimes(1);
    expect(show).not.toHaveBeenCalled();
  });

  it('keeps workspace composer editable while disconnected, enqueues multiple offline sends in FIFO order, and flushes them on reconnect', () => {
    const onInputExpandedChange = vi.fn();
    const props = createProps({ sendInput: undefined, streamId: null });
    const view = render(
      <RemoteWindowBottomDocks {...props} workspace openCorner="input" onInputExpandedChange={onInputExpandedChange} />,
    );
    const input = screen.getByTestId('remote-window-standalone-input') as HTMLTextAreaElement;
    expect(input.readOnly).toBe(false);

    fireEvent.change(input, { target: { value: 'first offline message' } });
    fireEvent.click(screen.getByTestId('remote-window-standalone-send'));
    expect(input.value).toBe('');
    expect(screen.getByText('已排队待发送 (1)')).toBeTruthy();

    fireEvent.change(input, { target: { value: 'second offline message' } });
    fireEvent.click(screen.getByTestId('remote-window-standalone-send'));
    expect(input.value).toBe('');
    expect(screen.getByText('已排队待发送 (2)')).toBeTruthy();
    expect(onInputExpandedChange).not.toHaveBeenCalledWith(false);

    // Reconnect on the same session/target flushes queued messages in strict FIFO order.
    const sendInput = vi.fn().mockReturnValue(true);
    view.rerender(
      <RemoteWindowBottomDocks
        {...props}
        streamId="stream-reconnected"
        sendInput={sendInput}
        workspace
        openCorner="input"
        onInputExpandedChange={onInputExpandedChange}
      />,
    );
    expect(sendInput).toHaveBeenCalledTimes(2);
    const firstPayload = sendInput.mock.calls[0]?.[1] as { streamId?: string; requestId?: string; event?: { text?: string } };
    const secondPayload = sendInput.mock.calls[1]?.[1] as { streamId?: string; requestId?: string; event?: { text?: string } };
    expect(firstPayload.streamId).toBe('stream-reconnected');
    expect(firstPayload.requestId).toBeTruthy();
    expect(firstPayload.event?.text).toBe('first offline message');
    expect(secondPayload.streamId).toBe('stream-reconnected');
    expect(secondPayload.requestId).toBeTruthy();
    expect(secondPayload.event?.text).toBe('second offline message');
    expect(screen.queryByText(/已排队待发送/)).toBeNull();
    expect(onInputExpandedChange).not.toHaveBeenCalledWith(false);

    view.unmount();
  });

  it('calls HarmonyOS show on composer focus and hide when input corner closes', () => {
    const show = vi.fn();
    const showRemoteIme = vi.fn();
    const hide = vi.fn();
    vi.stubGlobal('ZTermHarmonyKeyboard', { show, hide, showRemoteIme });
    const props = createProps();
    const { rerender, unmount } = render(
      <RemoteWindowBottomDocks {...props} workspace openCorner="input" onInputExpandedChange={vi.fn()} />,
    );
    const input = screen.getByTestId('remote-window-standalone-input') as HTMLTextAreaElement;
    fireEvent.focus(input);
    expect(show).toHaveBeenCalledTimes(1);

    rerender(
      <RemoteWindowBottomDocks {...props} workspace openCorner={null} onInputExpandedChange={vi.fn()} />,
    );
    expect(hide).toHaveBeenCalledTimes(1);
    unmount();
  });

  it('dispatches Enter key events for HarmonyOS direct-IME newlines and routes open composer even when blurred', () => {
    const show = vi.fn();
    const showRemoteIme = vi.fn();
    const hide = vi.fn();
    vi.stubGlobal('ZTermHarmonyKeyboard', { show, hide, showRemoteIme });
    const sendInput = vi.fn().mockReturnValue(true);
    const props = createProps({ sendInput, streamId: 'stream-h1' });
    const view = render(<RemoteWindowBottomDocks {...props} />);
    const ime = (window as Window & { ZTermHarmonyIme?: { onText(t: string): void; onDelete(n: number): void; onEnter(): void } }).ZTermHarmonyIme;
    expect(ime).toBeTruthy();

    // Direct-IME: newline-only commits real Enter down/up instead of vk=0 '\n' text.
    ime!.onText('\n');
    expect(sendInput.mock.calls.map((c) => c[1].event)).toEqual([
      { kind: 'key', phase: 'down', key: 'Enter', code: 'Enter' },
      { kind: 'key', phase: 'up', key: 'Enter', code: 'Enter' },
    ]);

    // Direct-IME: text with trailing newline sends body text then real Enter down/up.
    sendInput.mockClear();
    ime!.onText('你好鸿蒙\n');
    expect(sendInput.mock.calls.map((c) => c[1].event)).toEqual([
      { kind: 'key', phase: 'down', key: '你好鸿蒙', code: '', text: '你好鸿蒙' },
      { kind: 'key', phase: 'down', key: 'Enter', code: 'Enter' },
      { kind: 'key', phase: 'up', key: 'Enter', code: 'Enter' },
    ]);

    // Open composer with blurred textarea (ArkWeb native IMF fallback) still receives text and submits on Enter.
    sendInput.mockClear();
    view.rerender(
      <RemoteWindowBottomDocks {...props} workspace openCorner="input" onInputExpandedChange={vi.fn()} />,
    );
    const input = screen.getByTestId('remote-window-standalone-input') as HTMLTextAreaElement;
    input.blur();
    expect(document.activeElement).not.toBe(input);
    const imeOpen = (window as Window & { ZTermHarmonyIme?: { onText(t: string): void; onDelete(n: number): void; onEnter(): void } }).ZTermHarmonyIme;
    act(() => {
      imeOpen!.onText('鸿蒙不丢字');
    });
    expect(input.value).toBe('鸿蒙不丢字');
    act(() => {
      imeOpen!.onEnter();
    });
    expect(sendInput).toHaveBeenCalledTimes(1);
    expect(sendInput.mock.calls[0]?.[1].event).toEqual({
      kind: 'key',
      phase: 'down',
      key: '鸿蒙不丢字',
      code: '',
      text: '鸿蒙不丢字',
    });

    // Cold-table override changes Harmony IME routing observably.
    const overrideTable = Object.freeze(
      HARMONY_IME_ROUTE_TABLE.map((row) =>
        row.inputDockExpanded === true && row.hasComposer === true
          ? { ...row, action: 'direct-text' as const }
          : row,
      ),
    );
    expect(decideHarmonyImeRoute({
      inputBlocked: false,
      inputDockExpanded: true,
      hasComposer: true,
      textKind: 'plain-text',
    })).toBe('composer');
    expect(decideHarmonyImeRoute({
      inputBlocked: false,
      inputDockExpanded: true,
      hasComposer: true,
      textKind: 'plain-text',
    }, overrideTable)).toBe('direct-text');

    view.unmount();
  });

  it('protects an already-open HarmonyOS keyboard session, delays manual fallback to 280ms, stabilizes ZTermHarmonyIme across updates, and resets composing on blur', () => {
    vi.useFakeTimers();
    const show = vi.fn();
    const showRemoteIme = vi.fn();
    const hide = vi.fn();
    const win = window as Window & {
      __ZTERM_HARMONY_KEYBOARD_INSET_PX?: number;
      ZTermHarmonyIme?: { onText(t: string): void; onDelete(n: number): void; onEnter(): void };
    };
    win.__ZTERM_HARMONY_KEYBOARD_INSET_PX = 0;
    vi.stubGlobal('ZTermHarmonyKeyboard', { show, hide, showRemoteIme });
    try {
      const sendInput = vi.fn().mockReturnValue(true);
      const props = createProps({ sendInput, streamId: 'stream-h2' });
      const view = render(
        <RemoteWindowBottomDocks {...props} workspace openCorner="input" onInputExpandedChange={vi.fn()} />,
      );
      const initialImeHandler = win.ZTermHarmonyIme;
      expect(initialImeHandler).toBeTruthy();

      // Manual focus when inset is 0 calls show() immediately and falls back to showRemoteIme() only at 280ms (not 140ms).
      const input = screen.getByTestId('remote-window-standalone-input') as HTMLTextAreaElement;
      fireEvent.focus(input);
      expect(show).toHaveBeenCalledTimes(1);
      expect(showRemoteIme).toHaveBeenCalledTimes(0);
      act(() => { vi.advanceTimersByTime(140); });
      expect(showRemoteIme).toHaveBeenCalledTimes(0);
      act(() => { vi.advanceTimersByTime(160); });
      expect(showRemoteIme).toHaveBeenCalledTimes(1);

      // When HarmonyOS keyboard is already open (inset > 0), focusing again must NOT re-call show()/showRemoteIme().
      show.mockClear();
      showRemoteIme.mockClear();
      win.__ZTERM_HARMONY_KEYBOARD_INSET_PX = 320;
      fireEvent.click(input);
      expect(show).toHaveBeenCalledTimes(0);
      expect(showRemoteIme).toHaveBeenCalledTimes(0);

      // ZTermHarmonyIme handler identity stays mounted across streamId/openCorner updates.
      view.rerender(
        <RemoteWindowBottomDocks {...props} streamId="stream-h3" workspace openCorner={null} onInputExpandedChange={vi.fn()} />,
      );
      expect(win.ZTermHarmonyIme).toBe(initialImeHandler);
      act(() => { win.ZTermHarmonyIme!.onText('稳定输入'); });
      expect(sendInput).not.toHaveBeenCalled();
      act(() => { vi.advanceTimersByTime(500); });
      expect(sendInput).toHaveBeenCalledWith('session-1', expect.objectContaining({
        streamId: 'stream-h3',
        event: expect.objectContaining({ text: '稳定输入' }),
      }));

      // Interrupted composition resets on blur so subsequent direct-IME input is not swallowed.
      sendInput.mockClear();
      const proxy = screen.getByTestId('remote-window-direct-ime-proxy') as HTMLTextAreaElement;
      fireEvent.compositionStart(proxy);
      fireEvent.blur(proxy);
      fireEvent.change(proxy, { target: { value: '\u200b恢复输入' } });
      expect(sendInput).not.toHaveBeenCalled();
      act(() => { vi.advanceTimersByTime(900); });
      expect(sendInput).toHaveBeenCalledWith('session-1', expect.objectContaining({
        streamId: 'stream-h3',
        event: expect.objectContaining({ text: '恢复输入' }),
      }));

      view.unmount();
    } finally {
      delete win.__ZTERM_HARMONY_KEYBOARD_INSET_PX;
      vi.useRealTimers();
    }
  });

  it('does not fake success or auto-collapse when sendInput returns false', () => {
    const failingSend = vi.fn().mockReturnValue(false);
    expect(dispatchRemoteWindowStandaloneText({
      activeSessionId: 'session-1',
      streamId: 'stream-1',
      targetId: activeTarget.streamTargetId,
      text: 'test',
      idempotencyKey: 'seq-fail',
      sendInput: failingSend,
    })).toBeNull();

    const onInputExpandedChange = vi.fn();
    window.localStorage.setItem('zterm:remote-window-auto-collapse:v1', 'true');
    const props = createProps({ sendInput: failingSend, streamId: 'stream-1' });
    const view = render(
      <RemoteWindowBottomDocks {...props} workspace openCorner="input" onInputExpandedChange={onInputExpandedChange} />,
    );
    const input = screen.getByTestId('remote-window-standalone-input') as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: 'must not disappear' } });
    fireEvent.click(screen.getByTestId('remote-window-standalone-send'));

    expect(onInputExpandedChange).not.toHaveBeenCalledWith(false);
    expect(screen.getByText('已排队待发送 (1)')).toBeTruthy();
    expect(input.value).toBe('');
    view.unmount();
  });

  it('handles composer Enter via decision table, mobile IME beforeinput, empty-draft Enter, and composition guard', () => {
    expect(decideRemoteWindowComposerEnterAction({
      inputBlocked: true,
      isComposing: false,
      hasNonEmptyDraft: true,
      canSendDirectEnter: true,
    })).toBe('ignore');
    expect(decideRemoteWindowComposerEnterAction({
      inputBlocked: false,
      isComposing: true,
      hasNonEmptyDraft: true,
      canSendDirectEnter: true,
    })).toBe('ignore');
    expect(decideRemoteWindowComposerEnterAction({
      inputBlocked: false,
      isComposing: false,
      hasNonEmptyDraft: true,
      canSendDirectEnter: false,
    })).toBe('submit-draft');
    expect(decideRemoteWindowComposerEnterAction({
      inputBlocked: false,
      isComposing: false,
      hasNonEmptyDraft: false,
      canSendDirectEnter: true,
    })).toBe('send-remote-enter');
    expect(decideRemoteWindowComposerEnterAction({
      inputBlocked: false,
      isComposing: false,
      hasNonEmptyDraft: false,
      canSendDirectEnter: false,
    })).toBe('ignore');

    const overrideEnterTable = Object.freeze(
      REMOTE_WINDOW_COMPOSER_ENTER_TABLE.map((row) =>
        row.action === 'send-remote-enter'
          ? { ...row, action: 'ignore' as const }
          : row,
      ),
    );
    expect(decideRemoteWindowComposerEnterAction({
      inputBlocked: false,
      isComposing: false,
      hasNonEmptyDraft: false,
      canSendDirectEnter: true,
    }, overrideEnterTable)).toBe('ignore');

    expect(isMobileImeEnterBeforeInput('insertLineBreak', null)).toBe(true);
    expect(isMobileImeEnterBeforeInput('insertParagraph', null)).toBe(true);
    expect(isMobileImeEnterBeforeInput('insertText', '\n')).toBe(true);
    expect(isMobileImeEnterBeforeInput('insertText', '\r\n')).toBe(true);
    expect(isMobileImeEnterBeforeInput('insertText', 'hello')).toBe(false);
    expect(isMobileImeEnterBeforeInput('deleteContentBackward', null)).toBe(false);

    vi.useFakeTimers();
    try {
      const sendInput = vi.fn().mockReturnValue(true);
      const props = createProps({ sendInput, streamId: 'stream-enter-1' });
      const view = render(
        <RemoteWindowBottomDocks {...props} workspace openCorner="input" onInputExpandedChange={vi.fn()} />,
      );
      const input = screen.getByTestId('remote-window-standalone-input') as HTMLTextAreaElement;
      expect(input.getAttribute('enterkeyhint')).toBe('send');

      // Empty draft + Enter sends remote Enter down/up.
      fireEvent.keyDown(input, { key: 'Enter' });
      expect(sendInput.mock.calls.map((c) => c[1].event)).toEqual([
        { kind: 'key', phase: 'down', key: 'Enter', code: 'Enter' },
        { kind: 'key', phase: 'up', key: 'Enter', code: 'Enter' },
      ]);

      // Empty draft + mobile IME beforeinput insertLineBreak sends remote Enter down/up.
      vi.advanceTimersByTime(120);
      sendInput.mockClear();
      const emptyBreakEvent = new Event('beforeinput', { cancelable: true }) as InputEvent;
      Object.defineProperty(emptyBreakEvent, 'inputType', { value: 'insertLineBreak' });
      Object.defineProperty(emptyBreakEvent, 'data', { value: null });
      Object.defineProperty(emptyBreakEvent, 'isComposing', { value: false });
      act(() => {
        input.dispatchEvent(emptyBreakEvent);
      });
      expect(emptyBreakEvent.defaultPrevented).toBe(true);
      expect(sendInput.mock.calls.map((c) => c[1].event)).toEqual([
        { kind: 'key', phase: 'down', key: 'Enter', code: 'Enter' },
        { kind: 'key', phase: 'up', key: 'Enter', code: 'Enter' },
      ]);

      // Active composition blocks beforeinput submit.
      vi.advanceTimersByTime(120);
      sendInput.mockClear();
      fireEvent.compositionStart(input);
      const composingBreakEvent = new Event('beforeinput', { cancelable: true }) as InputEvent;
      Object.defineProperty(composingBreakEvent, 'inputType', { value: 'insertLineBreak' });
      Object.defineProperty(composingBreakEvent, 'data', { value: null });
      Object.defineProperty(composingBreakEvent, 'isComposing', { value: false });
      act(() => {
        input.dispatchEvent(composingBreakEvent);
      });
      expect(composingBreakEvent.defaultPrevented).toBe(false);
      expect(sendInput).not.toHaveBeenCalled();
      fireEvent.compositionEnd(input);

      // Non-empty draft + mobile IME beforeinput insertText("\n") submits draft text.
      vi.advanceTimersByTime(120);
      sendInput.mockClear();
      fireEvent.change(input, { target: { value: '你好' } });
      const textNewlineEvent = new Event('beforeinput', { cancelable: true }) as InputEvent;
      Object.defineProperty(textNewlineEvent, 'inputType', { value: 'insertText' });
      Object.defineProperty(textNewlineEvent, 'data', { value: '\n' });
      Object.defineProperty(textNewlineEvent, 'isComposing', { value: false });
      act(() => {
        input.dispatchEvent(textNewlineEvent);
      });
      expect(textNewlineEvent.defaultPrevented).toBe(true);
      expect(sendInput).toHaveBeenCalledTimes(1);
      expect(sendInput.mock.calls[0]?.[1].event).toEqual({
        kind: 'key',
        phase: 'down',
        key: '你好',
        code: '',
        text: '你好',
      });

      view.unmount();
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps composer draft ref synchronized across rapid consecutive HarmonyOS onText and onDelete calls', () => {
    vi.stubGlobal('ZTermHarmonyKeyboard', { show: vi.fn(), hide: vi.fn(), showRemoteIme: vi.fn() });
    const sendInput = vi.fn().mockReturnValue(true);
    const props = createProps({ sendInput, streamId: 'stream-h2' });
    const view = render(
      <RemoteWindowBottomDocks {...props} workspace openCorner="input" onInputExpandedChange={vi.fn()} />,
    );
    const input = screen.getByTestId('remote-window-standalone-input') as HTMLTextAreaElement;
    const ime = (window as Window & { ZTermHarmonyIme?: { onText(t: string): void; onDelete(n: number): void; onEnter(): void } }).ZTermHarmonyIme;
    expect(ime).toBeTruthy();

    act(() => {
      ime!.onText('第一段');
      ime!.onText('第二段');
      ime!.onDelete(2);
      ime!.onText('完成');
    });
    expect(input.value).toBe('第一段第完成');

    act(() => {
      ime!.onDelete(40);
    });
    expect(input.value).toBe('');
    view.unmount();
  });

  it('renders bottom quick strip on foldable/landscape wide layouts when corner triggers are visible and hides it on side-rails or PC keyboard', () => {
    const sendInput = vi.fn().mockReturnValue(true);
    const props = createProps({
      landscapeFloating: true,
      suppressCornerTriggers: false,
      sendInput,
      onImagePaste: vi.fn(),
      onFileAttach: vi.fn(),
      pasteShortcut: 'cmd+v',
      openCorner: null,
    });
    const view = render(<RemoteWindowBottomDocks {...props} />);
    const strip = screen.getByTestId('remote-window-bottom-quick-phrases');
    expect(strip).toBeTruthy();
    expect(within(strip).getByTestId('remote-window-quick-strip-image')).toBeTruthy();
    expect(within(strip).getByTestId('remote-window-quick-strip-file')).toBeTruthy();
    expect(within(strip).getByTestId('remote-window-quick-clipboard-copy').textContent).toBe('拷贝 ⌘C');
    expect(within(strip).getByTestId('remote-window-quick-clipboard-paste').textContent).toBe('粘贴 ⌘V');
    expect(within(strip).getByTestId('remote-window-quick-phrase-rw-preset-approve')).toBeTruthy();

    view.rerender(<RemoteWindowBottomDocks {...props} suppressCornerTriggers />);
    expect(screen.queryByTestId('remote-window-bottom-quick-phrases')).toBeNull();

    view.rerender(<RemoteWindowBottomDocks {...props} suppressCornerTriggers={false} openCorner="input" onInputExpandedChange={vi.fn()} />);
    expect(screen.queryByTestId('remote-window-bottom-quick-phrases')).toBeNull();
    fireEvent.click(within(screen.getByTestId('remote-window-input-fav-dock')).getByTestId('remote-window-pc-keyboard-pill'));
    expect(screen.getByTestId('remote-window-pc-keyboard-panel')).toBeTruthy();
    view.rerender(<RemoteWindowBottomDocks {...props} suppressCornerTriggers={false} openCorner={null} onInputExpandedChange={vi.fn()} />);
    expect(screen.queryByTestId('remote-window-bottom-quick-phrases')).toBeNull();
    view.unmount();
  });

  it('stabilizes streaming voice-to-text IME rewrites locally, supports manual flush/clear, dedupes cross-channel, and keeps single ASCII instant', () => {
    vi.useFakeTimers();
    const win = window as Window & {
      ZTermHarmonyKeyboard?: { show(): void; hide?(): void; showRemoteIme?(): void };
      ZTermHarmonyIme?: { onText(text: string): void; onDelete(length: number): void; onEnter(): void };
    };
    const prevBridge = win.ZTermHarmonyKeyboard;
    win.ZTermHarmonyKeyboard = { show: vi.fn(), hide: vi.fn(), showRemoteIme: vi.fn() };
    try {
      const sendInput = vi.fn().mockReturnValue(true);
      const props = createProps({
        sendInput,
        openCorner: null,
        onInputExpandedChange: vi.fn(),
        onToggleCorner: vi.fn(),
      });
      const view = render(<RemoteWindowBottomDocks {...props} />);
      const proxy = screen.getByTestId('remote-window-direct-ime-proxy') as HTMLTextAreaElement;

      const sentEvents = () =>
        sendInput.mock.calls.map(([, payload]) => payload.event);
      const sentTexts = () =>
        sentEvents()
          .filter((ev) => ev.phase === 'down' && typeof ev.text === 'string')
          .map((ev) => ev.text);
      const sentBackspaces = () =>
        sentEvents().filter((ev) => ev.phase === 'down' && ev.key === 'Backspace').length;

      // 1) Long WeChat voice dictation via proxy with 4 sequential rewrites within the 16/120/140ms cap sends 0 Backspaces and 1 settled text.
      fireEvent.change(proxy, { target: { value: '\u200b今天天气' } });
      act(() => { vi.advanceTimersByTime(10); });
      fireEvent.change(proxy, { target: { value: '\u200b' } });
      fireEvent.change(proxy, { target: { value: '\u200b今天天气真好' } });
      act(() => { vi.advanceTimersByTime(10); });
      fireEvent.change(proxy, { target: { value: '\u200b今天天气真的很好啊' } });
      act(() => { vi.advanceTimersByTime(10); });
      fireEvent.change(proxy, { target: { value: '\u200b' } });
      fireEvent.change(proxy, { target: { value: '\u200b今天天气真的非常不错' } });
      expect(sentTexts()).toEqual([]);
      expect(sentBackspaces()).toBe(0);
      expect(screen.getByTestId('remote-window-direct-ime-staging-preview').textContent).toContain('今天天气真的非常不错');
      act(() => { vi.advanceTimersByTime(140); });
      expect(sentTexts()).toEqual(['今天天气真的非常不错']);
      expect(sentBackspaces()).toBe(0);
      expect(screen.queryByTestId('remote-window-direct-ime-staging-preview')).toBeNull();

      // 2) Duplicate compositionEnd / follow-up onChange with identical value sends nothing extra.
      sendInput.mockClear();
      fireEvent.change(proxy, { target: { value: '\u200b今天天气真的非常不错' } });
      expect(sendInput).not.toHaveBeenCalled();

      // 3) Mid-composition insertCompositionText events are deferred without wiping el.value.
      fireEvent.blur(proxy);
      expect(proxy.value).toBe('\u200b');
      sendInput.mockClear();
      const composingEvt = new InputEvent('input', {
        bubbles: true,
        inputType: 'insertCompositionText',
        data: '语音草稿',
      });
      Object.defineProperty(composingEvt, 'isComposing', { value: true });
      proxy.value = '\u200b语音草稿';
      act(() => {
        proxy.dispatchEvent(composingEvt);
      });
      expect(sendInput).not.toHaveBeenCalled();
      expect(proxy.value).toBe('\u200b语音草稿');
      fireEvent.compositionEnd(proxy);
      expect(sendInput).not.toHaveBeenCalled();
      // Manual flush button sends immediately without waiting for timer.
      fireEvent.click(screen.getByTestId('remote-window-direct-ime-flush-now'));
      expect(sentTexts()).toEqual(['语音草稿']);
      expect(screen.queryByTestId('remote-window-direct-ime-staging-preview')).toBeNull();

      // 4) Native ZTermHarmonyIme voice dictation rewrite loop (onText + onDelete + onText) absorbs locally.
      fireEvent.blur(proxy);
      act(() => { vi.advanceTimersByTime(1300); });
      sendInput.mockClear();
      act(() => {
        win.ZTermHarmonyIme?.onText('我们这里');
        vi.advanceTimersByTime(10);
        win.ZTermHarmonyIme?.onDelete(4);
        win.ZTermHarmonyIme?.onText('我们这里正在测试语音');
        vi.advanceTimersByTime(10);
        win.ZTermHarmonyIme?.onDelete(2);
        win.ZTermHarmonyIme?.onText('输入防抖');
      });
      expect(sentTexts()).toEqual([]);
      expect(sentBackspaces()).toBe(0);
      expect(screen.getByTestId('remote-window-direct-ime-staging-preview').textContent).toContain('我们这里正在测试输入防抖');
      act(() => { vi.advanceTimersByTime(220); });
      expect(sentTexts()).toEqual(['我们这里正在测试输入防抖']);
      expect(sentBackspaces()).toBe(0);

      // 5) Manual clear button discards staged text with 0 remote events.
      fireEvent.blur(proxy);
      sendInput.mockClear();
      fireEvent.change(proxy, { target: { value: '\u200b误识别长句子' } });
      expect(screen.getByTestId('remote-window-direct-ime-staging-preview')).toBeTruthy();
      fireEvent.click(screen.getByTestId('remote-window-direct-ime-clear-staged'));
      expect(screen.queryByTestId('remote-window-direct-ime-staging-preview')).toBeNull();
      act(() => { vi.advanceTimersByTime(1000); });
      expect(sendInput).not.toHaveBeenCalled();

      // 6) Blur flushes pending staged text instead of dropping it.
      sendInput.mockClear();
      fireEvent.change(proxy, { target: { value: '\u200b失焦前语音' } });
      expect(sendInput).not.toHaveBeenCalled();
      fireEvent.blur(proxy);
      expect(sentTexts()).toEqual(['失焦前语音']);

      // 7) Cross-channel duplicate (native ZTermHarmonyIme.onText right after proxy commit) is suppressed while staged.
      sendInput.mockClear();
      fireEvent.change(proxy, { target: { value: '\u200b重复测试句' } });
      act(() => {
        win.ZTermHarmonyIme?.onText('重复测试句');
        vi.advanceTimersByTime(900);
      });
      expect(sentTexts()).toEqual(['重复测试句']);

      // 8) Rapid repeated single printable ASCII characters send immediately with 0ms latency.
      fireEvent.blur(proxy);
      sendInput.mockClear();
      fireEvent.change(proxy, { target: { value: '\u200ba' } });
      fireEvent.change(proxy, { target: { value: '\u200baa' } });
      expect(sentTexts()).toEqual(['a', 'a']);

      // 9) Target switch clears shadow buffer, discards staged text, and restores sentinel.
      fireEvent.change(proxy, { target: { value: '\u200b不要串窗' } });
      view.rerender(
        <RemoteWindowBottomDocks
          {...props}
          activeTarget={{ ...props.activeTarget, streamTargetId: 'target-switched' }}
        />,
      );
      expect(proxy.value).toBe('\u200b');
      expect(screen.queryByTestId('remote-window-direct-ime-staging-preview')).toBeNull();
      view.unmount();
    } finally {
      if (prevBridge === undefined) {
        delete win.ZTermHarmonyKeyboard;
      } else {
        win.ZTermHarmonyKeyboard = prevBridge;
      }
      vi.useRealTimers();
    }
  });

  it('keeps bottom quick strip visible in 1 row during system IME open with matching lift transform and interactive image upload', () => {
    const sendInput = vi.fn().mockReturnValue(true);
    const onImagePaste = vi.fn();
    const baseProps = createProps({
      suppressCornerTriggers: false,
      sendInput,
      onImagePaste,
      onFileAttach: vi.fn(),
      pasteShortcut: 'cmd+v',
      openCorner: null,
      stageWidthPx: 412,
      stageHeightPx: 640,
      bottomBlankPx: 140,
    });

    // HarmonyOS RESIZE_CONTENT: imeOpen=true with bottomInsetPx === bottomChromeInsetPx (imeLift = 0).
    const view = render(
      <RemoteWindowBottomDocks {...baseProps} imeOpen bottomInsetPx={48} bottomChromeInsetPx={48} />,
    );
    const harmonyStrip = screen.getByTestId('remote-window-bottom-quick-phrases');
    expect(harmonyStrip).toBeTruthy();
    expect(harmonyStrip.getAttribute('data-quick-strip-rows')).toBe('1');
    const toolsPill = screen.getByTestId('remote-window-quickbar-toggle-pill');
    expect(harmonyStrip.style.transform).toBe(toolsPill.style.transform);
    const imageBtn = within(harmonyStrip).getByTestId('remote-window-quick-strip-image');
    const fileInput = view.container.querySelector('input[type="file"][accept*="image"]') as HTMLInputElement | null;
    expect(fileInput).toBeTruthy();
    const clickSpy = vi.spyOn(fileInput!, 'click');
    fireEvent.click(imageBtn);
    expect(clickSpy).toHaveBeenCalledTimes(1);

    // Android overlay IME: imeOpen=true with bottomInsetPx=328, bottomChromeInsetPx=48 (imeLift = 280).
    view.rerender(
      <RemoteWindowBottomDocks {...baseProps} imeOpen bottomInsetPx={328} bottomChromeInsetPx={48} />,
    );
    const overlayStrip = screen.getByTestId('remote-window-bottom-quick-phrases');
    expect(overlayStrip.getAttribute('data-quick-strip-rows')).toBe('1');
    expect(overlayStrip.style.transform).toBe('translate3d(0, -280px, 0)');
    expect(overlayStrip.style.transform).toBe(
      screen.getByTestId('remote-window-quickbar-toggle-pill').style.transform,
    );

    // Still hidden when corner card or side-rails suppress triggers.
    view.rerender(
      <RemoteWindowBottomDocks {...baseProps} imeOpen openCorner="input" onInputExpandedChange={vi.fn()} />,
    );
    expect(screen.queryByTestId('remote-window-bottom-quick-phrases')).toBeNull();
    view.rerender(
      <RemoteWindowBottomDocks {...baseProps} imeOpen suppressCornerTriggers />,
    );
    expect(screen.queryByTestId('remote-window-bottom-quick-phrases')).toBeNull();
    view.unmount();
  });

  it('switches bottom quick strip between 1 row and 2 rows with fixed semantic rows, scroll tracks, and + custom shortcut entry', () => {
    const sendInput = vi.fn().mockReturnValue(true);
    const props = createProps({
      sendInput,
      onImagePaste: vi.fn(),
      onFileAttach: vi.fn(),
      pasteShortcut: 'cmd+v',
      stageWidthPx: 412,
      stageHeightPx: 640,
      bottomBlankPx: 140,
    });
    const view = render(<RemoteWindowBottomDocks {...props} />);
    const strip = screen.getByTestId('remote-window-bottom-quick-phrases');
    expect(strip.getAttribute('data-quick-strip-rows')).toBe('2');
    const row1 = within(strip).getByTestId('remote-window-bottom-quick-phrases-row-1');
    const row2 = within(strip).getByTestId('remote-window-bottom-quick-phrases-row-2');
    // Fixed Row 1: browser nav (chrome fixture) + transfers + clipboard
    expect(within(row1).getByTestId('remote-window-quick-browser-back')).toBeTruthy();
    expect(within(row1).getByTestId('remote-window-quick-strip-image')).toBeTruthy();
    expect(within(row1).getByTestId('remote-window-quick-strip-file')).toBeTruthy();
    expect(within(row1).getByTestId('remote-window-quick-clipboard-copy')).toBeTruthy();
    expect(within(row1).getByTestId('remote-window-quick-clipboard-paste')).toBeTruthy();
    // Fixed Row 2: built-in quick phrases (and custom actions), with + pinned outside scroll track
    expect(within(row2).getByTestId('remote-window-quick-phrase-rw-preset-continue')).toBeTruthy();
    expect(within(row2).getByTestId('remote-window-quick-phrase-rw-preset-approve')).toBeTruthy();
    const addBtn = within(strip).getByTestId('remote-window-quick-strip-add');
    expect(row2.contains(addBtn)).toBe(false);
    // Scroll tracks are left-anchored with explicit horizontal pan-x scrolling
    expect(row1.style.justifyContent).toBe('flex-start');
    expect(row1.style.overflowX).toBe('auto');
    expect(row1.style.touchAction).toBe('pan-x');
    expect(row2.style.justifyContent).toBe('flex-start');
    expect(row2.style.overflowX).toBe('auto');
    expect(row2.style.touchAction).toBe('pan-x');

    // Adding a custom phrase AND custom key combo appends to Row 2 without shifting Row 1.
    const defaults = createDefaultRemoteWindowShortcutActions();
    act(() => {
      writeStoredRemoteWindowShortcutActions([
        ...defaults,
        { id: 'custom-phrase-1', label: '打包发布', sequence: 'pnpm build\r', order: defaults.length, builtIn: false },
        { id: 'custom-combo-1', label: '截图', keyInput: { key: '4', code: 'Digit4', metaKey: true, shiftKey: true }, order: defaults.length + 1, builtIn: false },
      ]);
    });
    expect(within(row1).getByTestId('remote-window-quick-strip-image')).toBeTruthy();
    expect(within(row1).getByTestId('remote-window-quick-clipboard-paste')).toBeTruthy();
    expect(within(row2).getByTestId('remote-window-quick-phrase-custom-phrase-1')).toBeTruthy();
    const comboBtn = within(row2).getByTestId('remote-window-quick-phrase-custom-combo-1');
    sendInput.mockClear();
    fireEvent.click(comboBtn);
    expect(sendInput.mock.calls.map(([, input]) => [input.event.phase, input.event.key, input.event.code, input.event.metaKey, input.event.shiftKey]))
      .toEqual([
        ['down', '4', 'Digit4', true, true],
        ['up', '4', 'Digit4', true, true],
      ]);

    // Clicking + opens RemoteWindowShortcutEditorOverlay in create form mode.
    fireEvent.click(addBtn);
    const editor = screen.getByTestId('remote-window-shortcut-editor-overlay');
    expect(within(editor).getByPlaceholderText('快捷键名称 / 显示名称')).toBeTruthy();
    fireEvent.click(within(editor).getByLabelText('关闭串流快捷键设置'));

    // Reset stored shortcuts for subsequent tests.
    act(() => {
      writeStoredRemoteWindowShortcutActions(defaults);
    });

    // Wide unfolded foldable -> 1 row.
    view.rerender(<RemoteWindowBottomDocks {...props} stageWidthPx={760} stageHeightPx={700} bottomBlankPx={120} />);
    expect(screen.getByTestId('remote-window-bottom-quick-phrases').getAttribute('data-quick-strip-rows')).toBe('1');
    expect(screen.queryByTestId('remote-window-bottom-quick-phrases-row-1')).toBeNull();
    expect(within(screen.getByTestId('remote-window-bottom-quick-phrases')).getByTestId('remote-window-quick-strip-add')).toBeTruthy();

    // Landscape floating -> 1 row.
    view.rerender(<RemoteWindowBottomDocks {...props} landscapeFloating />);
    expect(screen.getByTestId('remote-window-bottom-quick-phrases').getAttribute('data-quick-strip-rows')).toBe('1');

    // Narrow portrait with tight bottom blank space -> 1 row.
    view.rerender(<RemoteWindowBottomDocks {...props} bottomBlankPx={24} />);
    expect(screen.getByTestId('remote-window-bottom-quick-phrases').getAttribute('data-quick-strip-rows')).toBe('1');

    // Table swap flips the visibility decision without editing policy code.
    const swappedVisibility = REMOTE_WINDOW_QUICK_STRIP_VISIBILITY_TABLE.map((row) =>
      row.pcKeyboardOpen === true ? { ...row, visible: true } : row,
    );
    expect(
      decideBottomQuickStripVisibility(
        { suppressCornerTriggers: false, pcKeyboardOpen: true, hasOpenCorner: false, showInputCard: false, hasStripContent: true },
        swappedVisibility,
      ),
    ).toBe(true);

    // Table swap flips HarmonyOS Web IME summon decision without editing policy code.
    expect(decideHarmonyWebImeSummon({ keyboardAlreadyVisible: true, hasRemoteImeBridge: true, preferRemoteIme: true })).toBe('keep-open');
    expect(decideHarmonyWebImeSummon({ keyboardAlreadyVisible: false, hasRemoteImeBridge: true, preferRemoteIme: false })).toBe('call-show-and-retry');
    const swappedSummon = HARMONY_WEB_IME_SUMMON_TABLE.map((row) =>
      row.keyboardAlreadyVisible ? { ...row, action: 'call-show-only' as const } : row,
    );
    expect(
      decideHarmonyWebImeSummon({ keyboardAlreadyVisible: true, hasRemoteImeBridge: true, preferRemoteIme: true }, swappedSummon),
    ).toBe('call-show-only');

    // Table swap flips the layout decision without editing policy code.
    const swapped = decideBottomQuickStripLayout(
      { stageWidthPx: 412, stageHeightPx: 640, bottomBlankPx: 140, itemCount: 6, landscapeFloating: false, hasSideRails: false },
      REMOTE_WINDOW_BOTTOM_QUICK_STRIP_LAYOUT_TABLE.map((row) => ({ ...row, rows: 1 as const, rowGapPx: 0 })),
    );
    expect(swapped.rows).toBe(1);
    view.unmount();
  });

  it('renders quick phrases (继续执行/批准) and host-OS-aware Copy/Paste in the bottom center gap', () => {
    const sendInput = vi.fn().mockReturnValue(true);
    const props = createProps({ sendInput, pasteShortcut: 'cmd+v' });
    const view = render(<RemoteWindowBottomDocks {...props} />);
    expect(screen.getByTestId('remote-window-bottom-quick-phrases')).toBeTruthy();
    expect(screen.queryByTestId('remote-window-quick-phrase-rw-preset-agree')).toBeNull();
    expect(screen.queryByTestId('remote-window-quick-phrase-rw-preset-explain-zh')).toBeNull();

    const copyBtn = screen.getByTestId('remote-window-quick-clipboard-copy');
    const pasteBtn = screen.getByTestId('remote-window-quick-clipboard-paste');
    expect(copyBtn.textContent).toBe('拷贝 ⌘C');
    expect(pasteBtn.textContent).toBe('粘贴 ⌘V');

    fireEvent.click(copyBtn);
    expect(sendInput.mock.calls.map(([, input]) => [input.event.phase, input.event.key, input.event.code, input.event.metaKey, input.event.ctrlKey]))
      .toEqual([
        ['down', 'c', 'KeyC', true, false],
        ['up', 'c', 'KeyC', true, false],
      ]);

    sendInput.mockClear();
    fireEvent.click(pasteBtn);
    expect(sendInput.mock.calls.map(([, input]) => [input.event.phase, input.event.key, input.event.code, input.event.metaKey, input.event.ctrlKey]))
      .toEqual([
        ['down', 'v', 'KeyV', true, false],
        ['up', 'v', 'KeyV', true, false],
      ]);

    sendInput.mockClear();
    fireEvent.click(screen.getByTestId('remote-window-quick-phrase-rw-preset-enter'));
    expect(sendInput.mock.calls.map(([, input]) => [input.event.phase, input.event.key, input.event.code]))
      .toEqual([
        ['down', 'Enter', 'Enter'],
        ['up', 'Enter', 'Enter'],
      ]);

    sendInput.mockClear();
    fireEvent.click(screen.getByTestId('remote-window-quick-phrase-rw-preset-approve'));
    expect(sendInput.mock.calls.map(([, input]) => [input.event.phase, input.event.text ?? input.event.key]))
      .toEqual([['down', '批准'], ['down', 'Enter'], ['up', 'Enter']]);

    // Windows host switches Copy/Paste to Ctrl+C / Ctrl+V automatically.
    sendInput.mockClear();
    view.rerender(
      <RemoteWindowBottomDocks
        {...props}
        activeTarget={{
          ...props.activeTarget,
          capture: {
            ...props.activeTarget.capture,
            coordinateSpace: 'windows-top-left-px' as unknown as typeof props.activeTarget.capture.coordinateSpace,
          },
        }}
      />,
    );
    expect(screen.getByTestId('remote-window-quick-clipboard-copy').textContent).toBe('拷贝 Ctrl+C');
    expect(screen.getByTestId('remote-window-quick-clipboard-paste').textContent).toBe('粘贴 Ctrl+V');
    fireEvent.click(screen.getByTestId('remote-window-quick-clipboard-copy'));
    expect(sendInput.mock.calls.map(([, input]) => [input.event.phase, input.event.key, input.event.metaKey, input.event.ctrlKey]))
      .toEqual([
        ['down', 'c', false, true],
        ['up', 'c', false, true],
      ]);

    // Linux host also switches Copy/Paste to Ctrl+C / Ctrl+V automatically.
    view.rerender(
      <RemoteWindowBottomDocks
        {...props}
        activeTarget={{
          ...props.activeTarget,
          capture: { ...props.activeTarget.capture, coordinateSpace: 'x11-root-px' },
        }}
      />,
    );
    expect(screen.getByTestId('remote-window-quick-clipboard-copy').textContent).toBe('拷贝 Ctrl+C');
    expect(screen.getByTestId('remote-window-quick-clipboard-paste').textContent).toBe('粘贴 Ctrl+V');
    view.unmount();
  });

  it('shows 传图 and 传文件 in narrow-screen quick strip and triggers hoisted file pickers with floating status without expanding composer', async () => {
    const onImagePaste = vi.fn().mockResolvedValue(undefined);
    const onFileAttach = vi.fn().mockResolvedValue(undefined);
    const suppressRef = { current: 0 };
    const props = createProps({
      onImagePaste,
      onFileAttach,
      suppressBackgroundCloseUntilRef: suppressRef,
    });
    const view = render(<RemoteWindowBottomDocks {...props} />);

    const imageBtn = screen.getByTestId('remote-window-quick-strip-image');
    const fileBtn = screen.getByTestId('remote-window-quick-strip-file');
    expect(imageBtn).toBeTruthy();
    expect(fileBtn).toBeTruthy();
    expect(screen.queryByTestId('remote-window-input-fav-dock')).toBeNull();

    const imageInput = screen.getByTestId('remote-window-dialog-image-input') as HTMLInputElement;
    const fileInput = screen.getByTestId('remote-window-dialog-file-input') as HTMLInputElement;
    const imageClickSpy = vi.spyOn(imageInput, 'click');
    const fileClickSpy = vi.spyOn(fileInput, 'click');

    fireEvent.click(imageBtn);
    expect(imageClickSpy).toHaveBeenCalledTimes(1);
    expect(suppressRef.current).toBeGreaterThan(Date.now());

    const imgFile = new File(['png'], 'shot.png', { type: 'image/png' });
    await act(async () => {
      fireEvent.change(imageInput, { target: { files: [imgFile] } });
    });
    expect(onImagePaste).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('remote-window-input-fav-dock')).toBeNull();
    expect(screen.getByTestId('remote-window-floating-transfer-status').textContent).toContain('已粘贴');

    suppressRef.current = 0;
    fireEvent.click(fileBtn);
    expect(fileClickSpy).toHaveBeenCalledTimes(1);
    expect(suppressRef.current).toBeGreaterThan(Date.now());

    const docFile = new File(['txt'], 'notes.txt', { type: 'text/plain' });
    await act(async () => {
      fireEvent.change(fileInput, { target: { files: [docFile] } });
    });
    expect(onFileAttach).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('remote-window-input-fav-dock')).toBeNull();
    expect(screen.getByTestId('remote-window-floating-transfer-status').textContent).toContain('notes.txt');

    view.unmount();
  });

  it('synchronizes wide-screen right rail with narrow-screen quick input, direct transfers, keyboard toggle, and live shortcut updates', async () => {
    const onImagePaste = vi.fn().mockResolvedValue(undefined);
    const onFileAttach = vi.fn().mockResolvedValue(undefined);
    const onToggleCorner = vi.fn();
    const onRequestKeyboard = vi.fn();
    const onQuickKey = vi.fn();
    const sendInput = vi.fn().mockReturnValue(true);
    const suppressRef = { current: 0 };
    const defaults = createDefaultRemoteWindowShortcutActions();

    const gutterLayout = {
      mode: 'side-rails' as const,
      leftGutterPx: 100,
      rightGutterPx: 100,
      leftRailWidth: 88,
      rightRailWidth: 88,
    };

    const props = createProps({
      workspace: true,
      suppressCornerTriggers: true,
      leftRailInsetPx: 100,
      rightRailInsetPx: 100,
      openCorner: null,
      onToggleCorner,
      onInputExpandedChange: vi.fn(),
      onRequestKeyboard,
      onImagePaste,
      onFileAttach,
      sendInput,
      suppressBackgroundCloseUntilRef: suppressRef,
    });

    const view = render(
      <>
        <RemoteWindowSideGutterRails
          layout={gutterLayout}
          inputMode="touch"
          inputSupported
          networkHudOpen={false}
          moreOpen={false}
          openCorner={null}
          screenshotBusy={false}
          onScreenshot={vi.fn()}
          onToggleInputMode={vi.fn()}
          onToggleNetworkHud={vi.fn()}
          onToggleCorner={onToggleCorner}
          onToggleMore={vi.fn()}
          onRequestKeyboard={onRequestKeyboard}
          onQuickKey={onQuickKey}
          sessionId={props.activeSessionId}
          streamId={props.streamId}
          canImagePaste
          canFileAttach
        />
        <RemoteWindowBottomDocks {...props} />
      </>,
    );

    // Direct 传图 / 传文件 buttons exist on right rail and fire hoisted pickers synchronously.
    const railImageBtn = screen.getByTestId('remote-window-right-gutter-image');
    const railFileBtn = screen.getByTestId('remote-window-right-gutter-file');
    const imageInput = screen.getByTestId('remote-window-dialog-image-input') as HTMLInputElement;
    const fileInput = screen.getByTestId('remote-window-dialog-file-input') as HTMLInputElement;
    const imageClickSpy = vi.spyOn(imageInput, 'click');
    const fileClickSpy = vi.spyOn(fileInput, 'click');

    fireEvent.click(railImageBtn);
    expect(imageClickSpy).toHaveBeenCalledTimes(1);
    expect(suppressRef.current).toBeGreaterThan(Date.now());
    await act(async () => {
      fireEvent.change(imageInput, { target: { files: [new File(['png'], 'rail.png', { type: 'image/png' })] } });
    });
    expect(onImagePaste).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('remote-window-floating-transfer-status')).toBeTruthy();

    fireEvent.click(railFileBtn);
    expect(fileClickSpy).toHaveBeenCalledTimes(1);
    await act(async () => {
      fireEvent.change(fileInput, { target: { files: [new File(['pdf'], 'rail.pdf', { type: 'application/pdf' })] } });
    });
    expect(onFileAttach).toHaveBeenCalledTimes(1);

    // Keyboard button toggles PC keyboard and syncs aria-pressed back to right rail.
    const railKbdBtn = screen.getByTestId('remote-window-right-gutter-pc-keyboard');
    expect(railKbdBtn.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(railKbdBtn);
    expect(railKbdBtn.getAttribute('aria-pressed')).toBe('true');

    // Input trigger delegates to BottomDocks (does not steal focus with onRequestKeyboard('composer') in workspace mode).
    const railInputBtn = screen.getByTestId('remote-window-input-fav-toggle-pill');
    fireEvent.click(railInputBtn);
    expect(onToggleCorner).toHaveBeenCalledWith('input');
    expect(onRequestKeyboard).not.toHaveBeenCalledWith('composer');
    expect(railKbdBtn.getAttribute('aria-pressed')).toBe('false');

    // Direct IME signal syncs right rail input button icon/state; openCorner='input' shows 收起 and offsets dock right edge.
    act(() => {
      remoteWindowDirectImeSignalChannel.publish(true);
    });
    view.rerender(
      <>
        <RemoteWindowSideGutterRails
          layout={gutterLayout}
          inputMode="touch"
          inputSupported
          networkHudOpen={false}
          moreOpen={false}
          openCorner="input"
          screenshotBusy={false}
          onScreenshot={vi.fn()}
          onToggleInputMode={vi.fn()}
          onToggleNetworkHud={vi.fn()}
          onToggleCorner={onToggleCorner}
          onToggleMore={vi.fn()}
          onRequestKeyboard={onRequestKeyboard}
          onQuickKey={onQuickKey}
          sessionId={props.activeSessionId}
          streamId={props.streamId}
          canImagePaste
          canFileAttach
        />
        <RemoteWindowBottomDocks {...props} openCorner="input" />
      </>,
    );
    expect(screen.getByTestId('remote-window-input-fav-toggle-pill').textContent).toContain('收起');
    const inputDock = screen.getByTestId('remote-window-input-fav-dock');
    expect(parseFloat(inputDock.style.right)).toBeGreaterThanOrEqual(100);

    // Reactive shortcut update propagates immediately to right rail without remount.
    act(() => {
      writeStoredRemoteWindowShortcutActions([
        ...defaults,
        {
          id: 'custom-sync-phrase',
          label: '马上部署',
          sequence: '马上部署\n',
          builtIn: false,
          order: defaults.length,
        },
      ]);
    });
    expect(screen.getByTestId('remote-window-gutter-phrase-custom-sync-phrase')).toBeTruthy();

    // Restore defaults and clean up direct-IME signal for isolation.
    act(() => {
      writeStoredRemoteWindowShortcutActions(defaults);
      remoteWindowDirectImeSignalChannel.publish(false);
    });
    view.unmount();
  });

  it('auto-selects ctrl+v for Windows and Linux targets and honors preferred shortcut on macOS', () => {
    expect(resolveRemoteWindowEffectivePasteShortcut({ coordinateSpace: 'windows-top-left-px', preferredShortcut: 'cmd+v' })).toBe('ctrl+v');
    expect(resolveRemoteWindowEffectivePasteShortcut({ coordinateSpace: 'x11-root-px', preferredShortcut: 'cmd+v' })).toBe('ctrl+v');
    expect(resolveRemoteWindowEffectivePasteShortcut({ coordinateSpace: 'macos-top-left-px', preferredShortcut: 'cmd+v' })).toBe('cmd+v');
    expect(resolveRemoteWindowEffectivePasteShortcut({ coordinateSpace: 'macos-top-left-px', preferredShortcut: 'ctrl+v' })).toBe('ctrl+v');
    expect(resolveRemoteWindowEffectivePasteShortcut({ coordinateSpace: null, preferredShortcut: 'cmd+v' })).toBe('cmd+v');
  });

  it('renders browser back/forward/refresh buttons for Linux virtual-display adapted browser and macOS browser targets', () => {
    const sendInput = vi.fn().mockReturnValue(true);
    const linuxAdaptedBrowser = {
      ...activeTarget,
      streamTargetId: 'app-window:0:display:virtual:824x1230',
      videoTarget: {
        ...activeTarget.videoTarget,
        windowId: 'display:virtual:824x1230',
        title: '触控扩展屏 · Google Chrome',
        appBundleId: 'com.zterm.virtual-display',
      },
      capture: { ...activeTarget.capture, coordinateSpace: 'x11-root-px' as const },
    };
    const { rerender } = render(
      <RemoteWindowBottomDocks
        {...createProps({ sendInput, activeTarget: linuxAdaptedBrowser })}
      />,
    );

    const backBtn = screen.getByTestId('remote-window-quick-browser-back');
    const fwdBtn = screen.getByTestId('remote-window-quick-browser-forward');
    const refreshBtn = screen.getByTestId('remote-window-quick-browser-refresh');
    expect(backBtn.textContent).toBe('← 后退');
    expect(fwdBtn.textContent).toBe('前进 →');
    expect(refreshBtn.textContent).toBe('↻ 刷新');

    fireEvent.click(backBtn);
    expect(sendInput).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        event: expect.objectContaining({ kind: 'key', phase: 'down', key: 'ArrowLeft', code: 'ArrowLeft', altKey: true, ctrlKey: false, metaKey: false }),
      }),
    );
    fireEvent.click(fwdBtn);
    expect(sendInput).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        event: expect.objectContaining({ kind: 'key', phase: 'down', key: 'ArrowRight', code: 'ArrowRight', altKey: true, ctrlKey: false, metaKey: false }),
      }),
    );
    fireEvent.click(refreshBtn);
    expect(sendInput).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        event: expect.objectContaining({ kind: 'key', phase: 'down', key: 'r', code: 'KeyR', altKey: false, ctrlKey: true, metaKey: false }),
      }),
    );

    sendInput.mockClear();
    rerender(
      <RemoteWindowBottomDocks
        {...createProps({ sendInput, browserOnly: true, pasteShortcut: 'cmd+v' })}
      />,
    );
    fireEvent.click(screen.getByTestId('remote-window-quick-browser-back'));
    expect(sendInput).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        event: expect.objectContaining({ kind: 'key', phase: 'down', key: '[', code: 'BracketLeft', metaKey: true, altKey: false, ctrlKey: false }),
      }),
    );
    fireEvent.click(screen.getByTestId('remote-window-quick-browser-forward'));
    expect(sendInput).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        event: expect.objectContaining({ kind: 'key', phase: 'down', key: ']', code: 'BracketRight', metaKey: true, altKey: false, ctrlKey: false }),
      }),
    );
    fireEvent.click(screen.getByTestId('remote-window-quick-browser-refresh'));
    expect(sendInput).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        event: expect.objectContaining({ kind: 'key', phase: 'down', key: 'r', code: 'KeyR', metaKey: true, altKey: false, ctrlKey: false }),
      }),
    );
  });

  it('omits duplicate window switch strip inside the quick tools drawer in workspace mode', () => {
    const other = { ...activeTarget, streamTargetId: 'other', videoTarget: {
      ...activeTarget.videoTarget, pid: 77, appBundleId: 'org.example.Editor', title: 'Editor', windowId: '303',
    } };
    render(
      <RemoteWindowBottomDocks
        {...createProps({
          workspace: true,
          openCorner: 'tools',
          targets: [activeTarget, other],
        })}
      />,
    );
    const panel = screen.getByTestId('remote-window-corner-panel-tools');
    expect(within(panel).queryByTestId('remote-window-quickbar-window-strip')).toBeNull();
  });

  it('pins system shortcuts from PC keyboard tab, dispatches custom shortcuts, and opens manager in list mode', () => {
    const sendInput = vi.fn();
    const defaults = createDefaultRemoteWindowShortcutActions();
    act(() => {
      writeStoredRemoteWindowShortcutActions([
        ...defaults,
        { id: 'custom-pc-1', label: '构建测试', sequence: 'pnpm test\r', order: defaults.length, builtIn: false, category: 'custom', inQuickPanel: true, pinnedToStrip: true },
      ]);
    });
    function PcShortcutHarness() {
      const [openCorner, setOpenCorner] = useState<RemoteWindowCorner | null>('input');
      return (
        <RemoteWindowBottomDocks
          {...createProps({
            sendInput,
            openCorner,
            onToggleCorner: (corner) => setOpenCorner((cur) => (cur === corner ? null : corner)),
            onInputExpandedChange: (open) => setOpenCorner(open ? 'input' : null),
          })}
        />
      );
    }
    render(<PcShortcutHarness />);
    fireEvent.click(screen.getByTestId('remote-window-pc-keyboard-pill'));
    fireEvent.click(within(screen.getByTestId('remote-window-pc-keyboard-panel')).getByRole('button', { name: '快捷键' }));
    const shortcutsTab = screen.getByTestId('remote-window-pc-keyboard-shortcuts');

    // Pin a system shortcut (保存) to the active quick panel.
    const pinSaveBtn = within(shortcutsTab).getByLabelText('加入快捷面板 保存');
    fireEvent.click(pinSaveBtn);
    expect(pinSaveBtn.getAttribute('aria-pressed')).toBe('true');

    // Custom shortcut appears under PC keyboard shortcuts tab and dispatches on click.
    const customBtn = within(shortcutsTab).getByTestId('remote-window-pc-keyboard-custom-custom-pc-1');
    sendInput.mockClear();
    fireEvent.click(customBtn);
    expect(sendInput).toHaveBeenCalled();

    // Manage button opens RemoteWindowShortcutEditorOverlay in list mode with category/order/edit controls.
    fireEvent.click(screen.getByTestId('remote-window-pc-keyboard-manage-shortcuts'));
    const editor = screen.getByTestId('remote-window-shortcut-editor-overlay');
    expect(within(editor).getByTestId('remote-window-shortcut-editor-list')).toBeTruthy();
    expect(within(editor).getByLabelText('归类 构建测试')).toBeTruthy();
    expect(within(editor).getByLabelText('编辑 构建测试')).toBeTruthy();
    expect(within(editor).getByLabelText('上移 构建测试')).toBeTruthy();
    expect(within(editor).getByLabelText('下移 构建测试')).toBeTruthy();

    act(() => {
      writeStoredRemoteWindowShortcutActions(defaults);
    });
  });

  it('requests Android ImeAnchor.setEditorActive with showKeyboard=true on remote-triggered composer open', () => {
    vi.spyOn(Capacitor, 'isNativePlatform').mockReturnValue(true);
    const setEditorActiveSpy = vi.mocked(ImeAnchor.setEditorActive);
    setEditorActiveSpy.mockClear();
    const props = createProps({ onInputExpandedChange: vi.fn(), openCorner: 'input' });
    const { rerender } = render(<RemoteWindowBottomDocks {...props} />);
    rerender(<RemoteWindowBottomDocks {...props} remoteTextInputFocusNonce={1} />);
    expect(setEditorActiveSpy).toHaveBeenCalledWith({ active: true, showKeyboard: true });
  });

  it('does not race Keyboard.show() against onRequestKeyboard() in Android direct-IME mode', () => {
    vi.spyOn(Capacitor, 'isNativePlatform').mockReturnValue(true);
    const onRequestKeyboard = vi.fn();
    const keyboardShowSpy = vi.mocked(Keyboard.show);
    keyboardShowSpy.mockClear();
    window.localStorage.setItem('zterm:remote-window-direct-ime:v1', '1');
    const props = createProps({ onRequestKeyboard });
    const { rerender } = render(<RemoteWindowBottomDocks {...props} />);
    rerender(<RemoteWindowBottomDocks {...props} remoteTextInputFocusNonce={1} />);
    expect(onRequestKeyboard).toHaveBeenCalledTimes(1);
    expect(keyboardShowSpy).not.toHaveBeenCalled();
  });

  it('retries showRemoteIme on HarmonyOS after 280ms when remote composer opens with zero keyboard inset', () => {
    vi.useFakeTimers();
    try {
      const show = vi.fn();
      const showRemoteIme = vi.fn();
      const hide = vi.fn();
      vi.stubGlobal('ZTermHarmonyKeyboard', { show, hide, showRemoteIme });
      vi.stubGlobal('__ZTERM_HARMONY_KEYBOARD_INSET_PX', 0);
      const props = createProps({ onInputExpandedChange: vi.fn(), openCorner: 'input' });
      const { rerender } = render(<RemoteWindowBottomDocks {...props} />);
      rerender(<RemoteWindowBottomDocks {...props} remoteTextInputFocusNonce={1} />);
      expect(showRemoteIme).toHaveBeenCalledTimes(1);
      act(() => { vi.advanceTimersByTime(150); });
      expect(showRemoteIme).toHaveBeenCalledTimes(1);
      act(() => { vi.advanceTimersByTime(140); });
      expect(showRemoteIme).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('preserves the ArkWeb bridge receiver on both direct-IME and composer showRemoteIme calls and retries', () => {
    vi.useFakeTimers();
    try {
      const receiverError = "Javascript bridge method can't be invoked on a non-injected object";
      const calls: string[] = [];
      const bridge = {
        show(this: unknown) {
          if (this !== bridge) throw new Error(receiverError);
          calls.push('show');
        },
        hide(this: unknown) {
          if (this !== bridge) throw new Error(receiverError);
          calls.push('hide');
        },
        showRemoteIme(this: unknown) {
          if (this !== bridge) throw new Error(receiverError);
          calls.push('showRemoteIme');
        },
      };
      vi.stubGlobal('ZTermHarmonyKeyboard', bridge);
      vi.stubGlobal('__ZTERM_HARMONY_KEYBOARD_INSET_PX', 0);

      // Direct-IME path
      window.localStorage.setItem('zterm:remote-window-direct-ime:v1', '1');
      const directProps = createProps({ onRequestKeyboard: vi.fn() });
      const directView = render(<RemoteWindowBottomDocks {...directProps} />);
      directView.rerender(<RemoteWindowBottomDocks {...directProps} remoteTextInputFocusNonce={1} />);
      expect(calls).toEqual(['showRemoteIme']);
      act(() => { vi.advanceTimersByTime(290); });
      expect(calls).toEqual(['showRemoteIme', 'showRemoteIme']);
      directView.unmount();

      // Composer path
      calls.length = 0;
      window.localStorage.removeItem('zterm:remote-window-direct-ime:v1');
      const composerProps = createProps({ onInputExpandedChange: vi.fn(), openCorner: 'input' });
      const composerView = render(<RemoteWindowBottomDocks {...composerProps} />);
      composerView.rerender(<RemoteWindowBottomDocks {...composerProps} remoteTextInputFocusNonce={2} />);
      expect(calls).toEqual(['showRemoteIme']);
      act(() => { vi.advanceTimersByTime(290); });
      expect(calls).toEqual(['showRemoteIme', 'showRemoteIme']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps shortcut editor open under useRemoteWindowBackNavigation on pointerdown, toggles 边栏⌘B in presets, and saves combos with zero remote sends', () => {
    const sendInput = vi.fn();
    const defaults = createDefaultRemoteWindowShortcutActions();
    act(() => {
      writeStoredRemoteWindowShortcutActions(defaults);
    });

    function ToolsEditorHarness() {
      const lockedToolbarRef = createRef<HTMLDivElement>();
      const nav = useRemoteWindowBackNavigation({
        active: true,
        lockedToolbarRef,
        fullscreen: true,
        shrinkFullscreen: vi.fn(),
        exitLocalStream: vi.fn(),
      });
      return (
        <div>
          <div ref={lockedToolbarRef} />
          <RemoteWindowBottomDocks
            {...createProps({
              sendInput,
              openCorner: nav.openCorner,
              onToggleCorner: nav.toggleCorner,
              onInputExpandedChange: nav.setInputExpanded,
              renderStreamQuickBar: (props) => <RemoteWindowQuickBarBody {...props} shortcutsOnly />,
            })}
          />
        </div>
      );
    }

    render(<ToolsEditorHarness />);
    // Open the shortcut editor from the bottom quick strip.
    fireEvent.click(screen.getByTestId('remote-window-quick-strip-add'));
    const editor = screen.getByTestId('remote-window-shortcut-editor-overlay');
    expect(editor).toBeTruthy();

    // Go back to list mode and fire pointerdown inside editor overlay — must NOT trigger closeCorner().
    fireEvent.pointerDown(within(editor).getByLabelText('返回串流快捷键列表'));
    fireEvent.click(within(editor).getByLabelText('返回串流快捷键列表'));
    expect(screen.getByTestId('remote-window-shortcut-editor-list')).toBeTruthy();

    // Switch filter pill and touch category select with real pointerdown + click.
    const comboFilter = within(editor).getByRole('button', { name: '组合键与系统' });
    fireEvent.pointerDown(comboFilter);
    fireEvent.click(comboFilter);
    const catSelect = within(editor).getByLabelText('归类 边栏⌘B') as HTMLSelectElement;
    fireEvent.pointerDown(catSelect);
    fireEvent.change(catSelect, { target: { value: 'combo' } });
    expect(screen.getByTestId('remote-window-shortcut-editor-overlay')).toBeTruthy();

    // Open system presets library and toggle 边栏⌘B twice — stays in combo category, zero remote sends.
    const presetsBtn = within(editor).getByTestId('remote-window-shortcut-open-presets');
    fireEvent.pointerDown(presetsBtn);
    fireEvent.click(presetsBtn);
    const presetsList = within(editor).getByTestId('remote-window-shortcut-presets-list');
    const cmdBPreset = within(presetsList).getByLabelText('快速加入 边栏⌘B');
    fireEvent.pointerDown(cmdBPreset);
    fireEvent.click(cmdBPreset);
    expect(cmdBPreset.getAttribute('aria-pressed')).toBe('false');
    fireEvent.pointerDown(cmdBPreset);
    fireEvent.click(cmdBPreset);
    expect(cmdBPreset.getAttribute('aria-pressed')).toBe('true');

    // Back to list, open new combo form, toggle ⌘ Command, type 'k', save — lands in combo with zero remote sends.
    fireEvent.click(within(editor).getByLabelText('返回串流快捷键列表'));
    const addNewBtn = within(editor).getByTestId('remote-window-shortcut-add');
    fireEvent.pointerDown(addNewBtn);
    fireEvent.click(addNewBtn);
    const cmdMod = within(editor).getByRole('button', { name: '⌘ Command' });
    fireEvent.pointerDown(cmdMod);
    fireEvent.click(cmdMod);
    fireEvent.change(within(editor).getByLabelText('主按键字符'), { target: { value: 'k' } });
    fireEvent.change(within(editor).getByPlaceholderText('快捷键名称 / 显示名称'), { target: { value: '命令面板K' } });
    const saveBtn = within(editor).getByTestId('remote-window-shortcut-save');
    fireEvent.pointerDown(saveBtn);
    fireEvent.click(saveBtn);

    expect(within(editor).getByTestId('remote-window-shortcut-editor-list')).toBeTruthy();
    expect((within(editor).getByLabelText('归类 命令面板K') as HTMLSelectElement).value).toBe('combo');
    expect(sendInput).not.toHaveBeenCalled();

    // Also verify when openCorner === 'tools', pointerdown inside the portaled editor does NOT call closeCorner().
    fireEvent.click(within(editor).getByLabelText('关闭串流快捷键设置'));
    fireEvent.click(screen.getByTestId('remote-window-quickbar-toggle-pill'));
    expect(screen.getByTestId('remote-window-corner-panel-tools')).toBeTruthy();
    const syntheticEditorNode = document.createElement('div');
    syntheticEditorNode.setAttribute('data-testid', 'remote-window-shortcut-editor-overlay');
    const syntheticChild = document.createElement('button');
    syntheticEditorNode.appendChild(syntheticChild);
    document.body.appendChild(syntheticEditorNode);
    try {
      fireEvent.pointerDown(syntheticChild);
      expect(screen.getByTestId('remote-window-corner-panel-tools')).toBeTruthy();
    } finally {
      syntheticEditorNode.remove();
    }

    act(() => {
      writeStoredRemoteWindowShortcutActions(defaults);
    });
  });

  it('shows 边栏 (⌘+B) on PC keyboard shortcuts tab and prevents remote dispatch in 选入面板 mode or corner pin taps', () => {
    const sendInput = vi.fn();
    const defaults = createDefaultRemoteWindowShortcutActions();
    act(() => {
      writeStoredRemoteWindowShortcutActions(defaults);
    });

    function PcPickModeHarness() {
      const [openCorner, setOpenCorner] = useState<RemoteWindowCorner | null>('input');
      return (
        <RemoteWindowBottomDocks
          {...createProps({
            sendInput,
            openCorner,
            onToggleCorner: (corner) => setOpenCorner((cur) => (cur === corner ? null : corner)),
            onInputExpandedChange: (open) => setOpenCorner(open ? 'input' : null),
          })}
        />
      );
    }

    render(<PcPickModeHarness />);
    fireEvent.click(screen.getByTestId('remote-window-pc-keyboard-pill'));
    fireEvent.click(within(screen.getByTestId('remote-window-pc-keyboard-panel')).getByRole('button', { name: '快捷键' }));
    const shortcutsTab = screen.getByTestId('remote-window-pc-keyboard-shortcuts');

    // Standard Command+B (边栏) card is present.
    expect(within(shortcutsTab).getByText('⌘+B')).toBeTruthy();

    // Corner pin tap with pointerdown + touchStart + click must NOT dispatch remote key input.
    const cornerPinSave = within(shortcutsTab).getByLabelText('加入快捷面板 保存');
    fireEvent.pointerDown(cornerPinSave);
    fireEvent.touchStart(cornerPinSave);
    fireEvent.click(cornerPinSave);
    expect(cornerPinSave.getAttribute('aria-pressed')).toBe('true');
    expect(sendInput).not.toHaveBeenCalled();

    // Pick mode lets user tap entire shortcut card to toggle without sending to remote.
    const pickModeBtn = within(shortcutsTab).getByTestId('remote-window-pc-keyboard-pick-mode');
    fireEvent.click(pickModeBtn);
    expect(pickModeBtn.getAttribute('aria-pressed')).toBe('true');
    expect(within(shortcutsTab).getByTestId('remote-window-pc-keyboard-pick-hint')).toBeTruthy();

    const sidebarCard = within(shortcutsTab).getByText('⌘+B').closest('button')!;
    fireEvent.click(sidebarCard);
    expect(within(shortcutsTab).getByLabelText('加入快捷面板 边栏').getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(sidebarCard);
    expect(within(shortcutsTab).getByLabelText('加入快捷面板 边栏').getAttribute('aria-pressed')).toBe('true');
    expect(sendInput).not.toHaveBeenCalled();

    // Leaving pick mode restores normal remote key dispatch.
    fireEvent.click(pickModeBtn);
    fireEvent.click(sidebarCard);
    expect(sendInput).toHaveBeenCalledTimes(2); // down + up

    act(() => {
      writeStoredRemoteWindowShortcutActions(defaults);
    });
  });

  it('renders one-click stage relayout in narrow bottom quick strip and wide left gutter rail with transient feedback', () => {
    const onStageRelayout = vi.fn();
    const view = render(
      <RemoteWindowBottomDocks
        {...createProps({
          onStageRelayout,
        })}
      />,
    );
    const stripBtn = within(screen.getByTestId('remote-window-bottom-quick-phrases')).getByTestId(
      'remote-window-quick-strip-stage-relayout',
    );
    expect(stripBtn.textContent).toContain('一键排版');
    fireEvent.click(stripBtn);
    expect(onStageRelayout).toHaveBeenCalledTimes(1);
    expect(stripBtn.textContent).toContain('已排版');
    act(() => {
      vi.advanceTimersByTime(1500);
    });
    expect(stripBtn.textContent).toContain('一键排版');
    view.unmount();

    const gutterLayout = {
      mode: 'side-rails' as const,
      leftGutterPx: 100,
      rightGutterPx: 100,
      leftRailWidth: 88,
      rightRailWidth: 88,
    };
    render(
      <RemoteWindowSideGutterRails
        layout={gutterLayout}
        inputMode="touch"
        inputSupported
        networkHudOpen={false}
        moreOpen={false}
        openCorner={null}
        screenshotBusy={false}
        onScreenshot={vi.fn()}
        onToggleInputMode={vi.fn()}
        onToggleNetworkHud={vi.fn()}
        onToggleCorner={vi.fn()}
        onToggleMore={vi.fn()}
        onRequestKeyboard={vi.fn()}
        onStageRelayout={onStageRelayout}
      />,
    );
    const railBtn = within(screen.getByTestId('remote-window-left-gutter-rail')).getByTestId(
      'remote-window-left-gutter-stage-relayout',
    );
    expect(railBtn.textContent).toContain('一键排版');
    fireEvent.click(railBtn);
    expect(onStageRelayout).toHaveBeenCalledTimes(2);
    expect(railBtn.textContent).toContain('已排版');
    act(() => {
      vi.advanceTimersByTime(1500);
    });
    expect(railBtn.textContent).toContain('一键排版');
  });

  it('keeps remote window tools corner open when tapping inside portalled clipboard hub or file hub drawers', () => {
    function CornerGuardHarness() {
      const lockedToolbarRef = createRef<HTMLDivElement>();
      const nav = useRemoteWindowBackNavigation({
        active: true,
        lockedToolbarRef,
        fullscreen: true,
        shrinkFullscreen: vi.fn(),
        exitLocalStream: vi.fn(),
      });
      return (
        <div>
          <div ref={lockedToolbarRef} />
          <RemoteWindowBottomDocks
            {...createProps({
              openCorner: nav.openCorner,
              onToggleCorner: nav.toggleCorner,
              onInputExpandedChange: nav.setInputExpanded,
              renderStreamQuickBar: (props) => <RemoteWindowQuickBarBody {...props} shortcutsOnly />,
            })}
          />
        </div>
      );
    }

    render(<CornerGuardHarness />);
    fireEvent.click(screen.getByTestId('remote-window-quickbar-toggle-pill'));
    expect(screen.getByTestId('remote-window-corner-panel-tools')).toBeTruthy();

    for (const testId of ['android-clipboard-hub-drawer', 'android-file-hub-drawer', 'shortcut-editor-overlay']) {
      const overlay = document.createElement('div');
      overlay.setAttribute('data-testid', testId);
      const child = document.createElement('button');
      overlay.appendChild(child);
      document.body.appendChild(overlay);
      try {
        fireEvent.pointerDown(child);
        expect(screen.getByTestId('remote-window-corner-panel-tools')).toBeTruthy();
      } finally {
        overlay.remove();
      }
    }
  });

  it('orders user actions (Enter) ahead of primary actions when IME is open on narrow folded portrait and flips on table swap', () => {
    expect(decideBottomQuickStripOrder({ imeOpen: true })).toBe('user-first');
    expect(decideBottomQuickStripOrder({ imeOpen: false })).toBe('primary-first');
    const swappedOrder = REMOTE_WINDOW_QUICK_STRIP_ORDER_TABLE.map((row) =>
      row.imeOpen ? { ...row, order: 'primary-first' as const } : row,
    );
    expect(decideBottomQuickStripOrder({ imeOpen: true }, swappedOrder)).toBe('primary-first');

    writeStoredRemoteWindowShortcutActions(createDefaultRemoteWindowShortcutActions());
    const { rerender } = render(
      <RemoteWindowBottomDocks
        {...createProps({
          imeOpen: true,
          bottomInsetPx: 320,
          bottomChromeInsetPx: 0,
          stageWidthPx: 390,
          stageHeightPx: 260,
          bottomBlankPx: 0,
          onStageRelayout: vi.fn(),
        })}
      />,
    );
    const stripOpen = screen.getByTestId('remote-window-bottom-quick-phrases');
    expect(stripOpen.getAttribute('data-quick-strip-order')).toBe('user-first');
    const enterBtnOpen = within(stripOpen).getByTestId('remote-window-quick-phrase-rw-preset-enter');
    const relayoutBtnOpen = within(stripOpen).getByTestId('remote-window-quick-strip-stage-relayout');
    expect(
      enterBtnOpen.compareDocumentPosition(relayoutBtnOpen) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();

    rerender(
      <RemoteWindowBottomDocks
        {...createProps({
          imeOpen: false,
          bottomInsetPx: 0,
          bottomChromeInsetPx: 0,
          stageWidthPx: 390,
          stageHeightPx: 260,
          bottomBlankPx: 0,
          onStageRelayout: vi.fn(),
        })}
      />,
    );
    const stripClosed = screen.getByTestId('remote-window-bottom-quick-phrases');
    expect(stripClosed.getAttribute('data-quick-strip-order')).toBe('primary-first');
    const enterBtnClosed = within(stripClosed).getByTestId('remote-window-quick-phrase-rw-preset-enter');
    const relayoutBtnClosed = within(stripClosed).getByTestId('remote-window-quick-strip-stage-relayout');
    expect(
      relayoutBtnClosed.compareDocumentPosition(enterBtnClosed) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });
});
