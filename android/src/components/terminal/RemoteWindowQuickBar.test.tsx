// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useTerminalRemoteWindowInputBridge } from '../../pages/useTerminalRemoteWindowInputBridge';
import type { RemoteWindowInputContext } from '../../lib/plugin-remote-window/remote-window-contract';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RemoteWindowQuickBar } from './TerminalQuickBar';
import { resolveRemoteWindowBottomDockLayout } from './remote-window-overlay-helpers';

describe('RemoteWindowQuickBar', () => {
  afterEach(() => cleanup());
  it('scopes remote shortcuts and explicit phone clipboard transfers to the confirmed app and never sends text to a new focus', async () => {
    const context = { current: { sessionId: 'mac', streamId: 'atlas', targetId: 'editor' } as RemoteWindowInputContext | null };
    const sent = vi.fn();
    const terminal = vi.fn();
    const clipboard = { readText: vi.fn(async () => 'one\ntwo'), writeText: vi.fn(async () => {}) };
    const original = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: clipboard });
    let resolve!: (text: string) => void;
    const request = vi.fn((_session: string) => new Promise<string>(done => { resolve = done; }));
    function Bar() {
      const bridge = useTerminalRemoteWindowInputBridge({
        remoteWindowInputContextRef: context, terminalActionSessionId: 'shell', terminalKeyboardRequested: false,
        keepTerminalInputFocused: vi.fn(), onSendRemoteWindowInput: sent, onQuickActionInput: terminal,
        onRequestRemoteClipboardText: request, recordRemoteWindowInputDebug: vi.fn(),
      });
      return <RemoteWindowQuickBar shortcutsOnly onSendRemoteKeyboardInput={bridge.handleQuickBarRemoteKeyboardInput}
        onRemoteClipboard={bridge.handleRemoteClipboard} onSendSequence={bridge.handleQuickBarSendSequence} />;
    }
    try {
      render(<Bar />);
      const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
      press('远端复制');
      context.current = { ...context.current!, targetId: 'chat' };
      press('远端粘贴');
      expect(sent.mock.calls.map(([_, p]) => [p.targetId, p.event.phase, p.event.code, p.event.metaKey, p.event.text])).toEqual([
        ['editor', 'down', 'KeyC', true, undefined], ['editor', 'up', 'KeyC', true, undefined],
        ['chat', 'down', 'KeyV', true, undefined], ['chat', 'up', 'KeyV', true, undefined],
      ]);
      expect(clipboard.readText).not.toHaveBeenCalled();
      expect(request).not.toHaveBeenCalled();
      press('取回主机剪贴板文字');
      expect(request).toHaveBeenCalledWith('mac');
      context.current = { ...context.current!, targetId: 'other' };
      await act(async () => resolve('old'));
      expect(clipboard.writeText).not.toHaveBeenCalled();
      press('取回主机剪贴板文字');
      await act(async () => resolve('current'));
      expect(clipboard.writeText.mock.calls).toEqual([['current']]);
      press('手机贴入');
      await waitFor(() => expect(sent).toHaveBeenCalledTimes(5));
      expect(sent.mock.calls[4][1].event.text).toBe('one\ntwo');
      press('手机贴入');
      context.current = null;
      await act(async () => {});
      expect(sent).toHaveBeenCalledTimes(5);
      expect(terminal).not.toHaveBeenCalled();
    } finally {
      if (original) Object.defineProperty(navigator, 'clipboard', original);
      else Reflect.deleteProperty(navigator, 'clipboard');
    }
  });
  it('only exposes remote-window input actions and sends them immediately', () => {
    const onSendSequence = vi.fn();
    const onSendRemoteKeyboardInput = vi.fn();
    const onSessionDraftSend = vi.fn();
    const onToggleKeyboard = vi.fn();
    render(
      <RemoteWindowQuickBar
        onSendSequence={onSendSequence}
        onSendRemoteKeyboardInput={onSendRemoteKeyboardInput}
        onSessionDraftSend={onSessionDraftSend}
        onToggleKeyboard={onToggleKeyboard}
      />,
    );

    expect(screen.getByTestId('remote-window-quickbar')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /分屏|复制模式|调试|行号/i })).toBeNull();
    expect(screen.getByTestId('remote-window-quickbar-image')).toBeTruthy();
    expect(screen.getByTestId('remote-window-quickbar-clipboard')).toBeTruthy();
    expect(screen.getByTestId('remote-window-quickbar-file')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '远端粘贴' }));
    expect(onSendRemoteKeyboardInput).toHaveBeenCalledWith({ key: 'v', code: 'KeyV', metaKey: true });
    fireEvent.click(screen.getByRole('button', { name: '↑' }));
    expect(onSendRemoteKeyboardInput).toHaveBeenCalledWith({ key: 'ArrowUp', code: 'ArrowUp' });
    fireEvent.click(screen.getByRole('button', { name: '显示键盘' }));
    expect(onToggleKeyboard).toHaveBeenCalledTimes(1);
  });

  it('keeps draft and collapsed state local to the remote bar', () => {
    const onSessionDraftSend = vi.fn();
    render(<RemoteWindowQuickBar onSessionDraftSend={onSessionDraftSend} />);
    fireEvent.change(screen.getByRole('textbox', { name: '发送到串流窗口' }), { target: { value: 'hello' } });
    fireEvent.click(screen.getByRole('button', { name: '发送文本' }));
    expect(onSessionDraftSend).toHaveBeenCalledWith('hello');
    fireEvent.click(screen.getByRole('button', { name: '收起串流快捷栏' }));
    expect(screen.getByTestId('remote-window-quickbar-collapsed')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '展开串流快捷栏' }));
    expect(screen.getByRole('textbox', { name: '发送到串流窗口' })).toHaveProperty('value', '');
  });

  it('uses independent remote-window shortcuts and opens the dedicated streaming shortcut editor', () => {
    const onSendSequence = vi.fn();
    const onSendRemoteKeyboardInput = vi.fn();
    const onShortcutUse = vi.fn();
    const onRemoteWindowShortcutActionsChange = vi.fn();
    render(
      <RemoteWindowQuickBar
        shortcutActions={[
          { id: 'tui-only-ctrl-z', label: 'TUI-Ctrl+Z', sequence: '\u001a', row: 'top-scroll', order: 0 },
        ]}
        remoteWindowShortcutActions={[
          { id: 'rw-custom-cmd-a', label: '全选', keyInput: { key: 'a', code: 'KeyA', metaKey: true }, order: 0 },
          { id: 'rw-custom-agree', label: '同意', sequence: '同意\r', order: 1 },
        ]}
        onSendSequence={onSendSequence}
        onSendRemoteKeyboardInput={onSendRemoteKeyboardInput}
        onShortcutUse={onShortcutUse}
        onRemoteWindowShortcutActionsChange={onRemoteWindowShortcutActionsChange}
      />,
    );

    expect(screen.queryByText('TUI-Ctrl+Z')).toBeNull();
    const customBtn = screen.getByRole('button', { name: '全选' });
    expect(customBtn.getAttribute('data-testid')).toBe('remote-window-quickbar-custom-shortcut');
    fireEvent.click(customBtn);
    expect(onSendRemoteKeyboardInput).toHaveBeenCalledWith({ key: 'a', code: 'KeyA', metaKey: true });
    expect(onShortcutUse).toHaveBeenCalledWith('rw-custom-cmd-a');

    fireEvent.click(screen.getByRole('button', { name: '同意' }));
    expect(onSendSequence).toHaveBeenCalledWith('同意\r');

    fireEvent.click(screen.getByTestId('remote-window-quickbar-shortcut-edit'));
    expect(screen.getByTestId('remote-window-shortcut-editor-overlay')).toBeTruthy();
    expect(screen.queryByTestId('shortcut-editor-overlay')).toBeNull();
  });

  it('hides duplicate inline input and collapse button when shortcutsOnly is true while keeping tools, nav keys, and phrases unified', () => {
    render(<RemoteWindowQuickBar shortcutsOnly />);
    expect(screen.getByTestId('remote-window-quickbar')).toBeTruthy();
    expect(screen.queryByRole('textbox', { name: '发送到串流窗口' })).toBeNull();
    expect(screen.queryByRole('button', { name: '收起串流快捷栏' })).toBeNull();
    expect(screen.queryByTestId('remote-window-quickbar-direct-ime')).toBeNull();
    expect(screen.queryByTestId('remote-window-quickbar-stage-relayout')).toBeNull();
    const row1 = screen.getByTestId('remote-window-quickbar-row-1');
    const row2 = screen.getByTestId('remote-window-quickbar-row-2');
    expect(within(row1).getByTestId('remote-window-quickbar-phone-paste')).toBeTruthy();
    expect(within(row1).getByTestId('remote-window-quickbar-image')).toBeTruthy();
    expect(within(row1).getByTestId('remote-window-quickbar-send-file')).toBeTruthy();
    const utilityKeypad = within(row1).getByTestId('remote-window-utility-keypad');
    expect(within(utilityKeypad).getByRole('button', { name: 'Tab' }).querySelector('svg')?.getAttribute('data-icon')).toBe('kbd-tab');
    expect(within(utilityKeypad).getByRole('button', { name: 'Space' }).querySelector('svg')?.getAttribute('data-icon')).toBe('kbd-space');
    expect(within(utilityKeypad).getByRole('button', { name: 'Enter' }).querySelector('svg')?.getAttribute('data-icon')).toBe('kbd-enter');
    expect(within(utilityKeypad).queryByTestId('remote-window-pc-keyboard-pill')).toBeNull();
    const sixKeyCluster = within(row1).getByTestId('remote-window-arrow-cluster');
    const keyEsc = within(sixKeyCluster).getByRole('button', { name: 'Esc' });
    const arrowUp = within(sixKeyCluster).getByRole('button', { name: '↑' });
    const keyBksp = within(sixKeyCluster).getByRole('button', { name: 'Bksp' });
    const arrowLeft = within(sixKeyCluster).getByRole('button', { name: '←' });
    const arrowDown = within(sixKeyCluster).getByRole('button', { name: '↓' });
    const arrowRight = within(sixKeyCluster).getByRole('button', { name: '→' });
    expect(keyEsc.querySelector('svg')?.getAttribute('data-icon')).toBe('kbd-esc');
    expect(keyBksp.querySelector('svg')?.getAttribute('data-icon')).toBe('kbd-backspace');
    expect(arrowUp.querySelector('svg')?.getAttribute('data-icon')).toBe('kbd-arrow-up');
    expect(arrowLeft.querySelector('svg')?.getAttribute('data-icon')).toBe('kbd-arrow-left');
    expect(arrowDown.querySelector('svg')?.getAttribute('data-icon')).toBe('kbd-arrow-down');
    expect(arrowRight.querySelector('svg')?.getAttribute('data-icon')).toBe('kbd-arrow-right');
    expect([keyEsc.style.gridColumn, keyEsc.style.gridRow]).toEqual(['1 / 2', '1 / 2']);
    expect([arrowUp.style.gridColumn, arrowUp.style.gridRow]).toEqual(['2 / 3', '1 / 2']);
    expect([keyBksp.style.gridColumn, keyBksp.style.gridRow]).toEqual(['3 / 4', '1 / 2']);
    expect([arrowLeft.style.gridColumn, arrowLeft.style.gridRow]).toEqual(['1 / 2', '2 / 3']);
    expect([arrowDown.style.gridColumn, arrowDown.style.gridRow]).toEqual(['2 / 3', '2 / 3']);
    expect([arrowRight.style.gridColumn, arrowRight.style.gridRow]).toEqual(['3 / 4', '2 / 3']);
    const row2Grid = within(row2).getByTestId('remote-window-quickbar-scroll-row-2');
    expect(row2Grid.style.display).toBe('grid');
    expect(row2Grid.style.gridTemplateColumns).toBe('repeat(4, minmax(0, 1fr))');
    expect(within(row2).getByTestId('remote-window-quickbar-file')).toBeTruthy();
    expect(within(row2).getByRole('button', { name: '边栏⌘B' })).toBeTruthy();
    expect(within(row2).queryByRole('button', { name: '同意' })).toBeNull();
    expect(within(row2).queryByRole('button', { name: '批准' })).toBeNull();
    const addShortcutBtn = within(row2).getByTestId('remote-window-quickbar-shortcut-edit');
    expect(addShortcutBtn).toBeTruthy();
  });

  it('lifts quickbar bottom dynamically when multi-line input dock grows taller', () => {
    const compact = resolveRemoteWindowBottomDockLayout({
      imeOpen: false,
      bottomInsetPx: 0,
      bottomChromeInsetPx: 0,
      quickBarExpanded: true,
      inputDockExpanded: true,
      inputDockMeasuredHeightPx: 104,
    });
    const expanded = resolveRemoteWindowBottomDockLayout({
      imeOpen: false,
      bottomInsetPx: 0,
      bottomChromeInsetPx: 0,
      quickBarExpanded: true,
      inputDockExpanded: true,
      inputDockMeasuredHeightPx: 184,
    });
    expect(expanded.quickBarBottom - compact.quickBarBottom).toBe(80);
  });
});
