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

  it('renders Mac-style categorized multi-row tiles when shortcutsOnly is true without hiding combo keys or transfer actions', () => {
    render(<RemoteWindowQuickBar shortcutsOnly />);
    expect(screen.getByTestId('remote-window-quickbar')).toBeTruthy();
    expect(screen.queryByRole('textbox', { name: '发送到串流窗口' })).toBeNull();
    expect(screen.queryByRole('button', { name: '收起串流快捷栏' })).toBeNull();
    expect(screen.queryByTestId('remote-window-quickbar-direct-ime')).toBeNull();
    expect(screen.queryByTestId('remote-window-quickbar-stage-relayout')).toBeNull();
    expect(screen.queryByTestId('remote-window-quickbar-advanced')).toBeNull();

    const transferGrid = screen.getByTestId('remote-window-quickbar-transfer-grid');
    expect(transferGrid.style.flexWrap).toBe('wrap');
    expect(within(transferGrid).getByTestId('remote-window-quickbar-phone-paste')).toBeTruthy();
    expect(within(transferGrid).getByRole('button', { name: '取回主机剪贴板文字' })).toBeTruthy();
    expect(within(transferGrid).getByTestId('remote-window-quickbar-image')).toBeTruthy();
    expect(within(transferGrid).getByTestId('remote-window-quickbar-send-file')).toBeTruthy();
    expect(within(transferGrid).getByTestId('remote-window-quickbar-file')).toBeTruthy();
    expect(within(transferGrid).getByTestId('remote-window-quickbar-clipboard')).toBeTruthy();
    expect(within(transferGrid).getByTestId('remote-window-quickbar-shortcut-edit').textContent).toBe('编辑快捷键');

    const navSection = screen.getByTestId('remote-window-quickbar-category-nav');
    expect(navSection.getAttribute('aria-label')).toBe('导航与控制');
    expect(within(navSection).getByRole('button', { name: 'Esc' }).textContent).toBe('Esc');
    expect(within(navSection).getByRole('button', { name: 'Tab' }).textContent).toBe('Tab');
    expect(within(navSection).getByRole('button', { name: 'Enter' }).textContent).toBe('Enter');
    expect(within(navSection).getByRole('button', { name: 'Space' }).textContent).toBe('Space');
    expect(within(navSection).getByRole('button', { name: '↑' }).textContent).toBe('↑');
    expect(within(navSection).getByRole('button', { name: '↓' }).textContent).toBe('↓');
    expect(within(navSection).getByRole('button', { name: '←' }).textContent).toBe('←');
    expect(within(navSection).getByRole('button', { name: '→' }).textContent).toBe('→');
    expect(within(navSection).getByRole('button', { name: 'Bksp' }).textContent).toBe('Bksp');

    const comboSection = screen.getByTestId('remote-window-quickbar-category-combo');
    expect(comboSection.getAttribute('aria-label')).toBe('组合键与系统');
    expect(within(comboSection).getByRole('button', { name: '边栏⌘B' })).toBeTruthy();
    expect(within(comboSection).getByRole('button', { name: '远端复制' }).textContent).toBe('⌘C');
    expect(within(comboSection).getByRole('button', { name: '远端粘贴' }).textContent).toBe('⌘V');
    expect(comboSection.closest('details')).toBeNull();
    expect(within(comboSection).queryByRole('button', { name: '同意' })).toBeNull();
    expect(within(comboSection).queryByRole('button', { name: '批准' })).toBeNull();

    const customSection = screen.getByTestId('remote-window-quickbar-category-custom');
    expect(within(customSection).getByRole('button', { name: '继续执行' })).toBeTruthy();
    expect(within(customSection).getByRole('button', { name: '批准' })).toBeTruthy();
  });

  it('respects custom categories, manual order, and inQuickPanel visibility in shortcutsOnly mode', () => {
    render(
      <RemoteWindowQuickBar
        shortcutsOnly
        remoteWindowShortcutActions={[
          { id: 'n1', label: 'Tab', keyInput: { key: 'Tab', code: 'Tab' }, order: 0, builtIn: true, category: 'nav', inQuickPanel: true },
          { id: 'n2', label: 'Esc', keyInput: { key: 'Escape', code: 'Escape' }, order: 1, builtIn: true, category: 'nav', inQuickPanel: true },
          { id: 'c-hidden', label: '隐藏键', keyInput: { key: 'h', code: 'KeyH', metaKey: true }, order: 2, category: 'combo', inQuickPanel: false },
          { id: 'c-custom', label: '发版', sequence: 'pnpm release\r', order: 3, category: '工作流', inQuickPanel: true },
        ]}
      />,
    );
    const navButtons = within(screen.getByTestId('remote-window-quickbar-category-nav'))
      .getAllByRole('button')
      .map((btn) => btn.textContent);
    expect(navButtons).toEqual(['Tab', 'Esc']);
    expect(screen.queryByRole('button', { name: '隐藏键' })).toBeNull();
    expect(within(screen.getByTestId('remote-window-quickbar-category-工作流')).getByRole('button', { name: '发版' })).toBeTruthy();
  });

  it('renders a one-click stage relayout button when onStageRelayout is provided and resets feedback after 1500ms', () => {
    vi.useFakeTimers();
    try {
      const onStageRelayout = vi.fn();
      const view = render(<RemoteWindowQuickBar shortcutsOnly onStageRelayout={onStageRelayout} />);
      const btn = screen.getByTestId('remote-window-quickbar-stage-relayout');
      expect(btn.textContent).toContain('一键排版');
      fireEvent.click(btn);
      expect(onStageRelayout).toHaveBeenCalledTimes(1);
      expect(btn.textContent).toContain('已排版');
      act(() => {
        vi.advanceTimersByTime(1500);
      });
      expect(btn.textContent).toContain('一键排版');
      view.unmount();

      render(<RemoteWindowQuickBar onStageRelayout={onStageRelayout} />);
      const nonShortcutsBtn = screen.getByTestId('remote-window-quickbar-stage-relayout');
      fireEvent.click(nonShortcutsBtn);
      expect(onStageRelayout).toHaveBeenCalledTimes(2);
      expect(nonShortcutsBtn.textContent).toContain('已排版');
    } finally {
      vi.useRealTimers();
    }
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
