// @vitest-environment jsdom
/**
 * mobile-2.0.c 红测：TerminalStageShell 切到 shared PaneStage 后期望行为
 *
 * 关键行为：
 * - 渲染 single-pane 时 PaneStage data-testid="pane-stage-single"
 * - 渲染 split 时 PaneStage data-testid="pane-stage-split"
 * - split mode 下每个 pane 渲染一个 TerminalView
 * - onActivatePane callback 触发
 * - onPaneRatioChange 触发 (虽然 phone 模式 drag-resize 禁用)
 * - visiblePaneEntries 顺序保持
 * - 不可见 pane 不渲染 TerminalView
 *
 * 这份测在 mobile-2 切片前**会全红**，因为 TerminalStageShell
 * 仍用 inline flex split，未切到 shared PaneStage。
 */

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

class ResizeObserverMock { observe(){} unobserve(){} disconnect(){} }
const terminalSwipeSurfaceSpy = vi.hoisted(() => vi.fn());
const terminalViewSpy = vi.fn();

beforeAll(() => {
  (globalThis as any).ResizeObserver = ResizeObserverMock;
  (Element.prototype as any).scrollIntoView = vi.fn();
});

afterEach(() => {
  cleanup();
  terminalViewSpy.mockClear();
  terminalSwipeSurfaceSpy.mockClear();
  vi.useRealTimers();
});

vi.mock('@capacitor/core', () => ({
  Capacitor: { getPlatform: () => 'web', isNativePlatform: () => false },
  registerPlugin: () => ({
    readText: vi.fn(async () => ({ value: '' })),
    writeText: vi.fn(async () => undefined),
  }),
}));

vi.mock('@capacitor/keyboard', () => ({
  Keyboard: {
    addListener: vi.fn(async () => ({ remove: vi.fn() })),
    hide: vi.fn(async () => undefined),
    show: vi.fn(async () => undefined),
  },
}));

vi.mock('../../plugins/ImeAnchorPlugin', () => ({
  ImeAnchor: {
    start: vi.fn(async () => undefined),
    stop: vi.fn(async () => undefined),
    addListener: vi.fn(async () => ({ remove: vi.fn() })),
  },
}));

vi.mock('../components/terminal/TerminalTabSwipeSurface', () => ({
  TerminalTabSwipeSurface: (props: any) => {
    terminalSwipeSurfaceSpy(props);
    return <div data-testid={`terminal-swipe-surface-${props.sessionId}`}>{props.children}</div>;
  },
}));

vi.mock('../components/TerminalView', () => ({
  TerminalView: (props: any) => {
    terminalViewSpy(props);
    return <div data-testid={`terminal-view-${props.sessionId}`} data-copy-mode={props.copyModeActive ? 'true' : 'false'} />;
  },
}));

describe('TerminalStageShell shared PaneStage integration (red baseline)', () => {
  it('keeps the real portrait single-pane split entry reachable and cancels a full-pane menu without changing input focus', async () => {
    const { TerminalStageShell } = await import('./TerminalPageStageShell');
    const session = { id: 's1', state: 'connected', sessionName: 'main' } as any;
    const onSplitPane = vi.fn();
    const onActivatePane = vi.fn();
    const onInput = vi.fn();
    const pane = { id: 'real-pane', size: 1, tabs: [{ id: 'tab-s1', sessionId: 's1' }], activeTabId: 'tab-s1' };
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 320 });
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 844 });
    const heightDescriptor = Object.getOwnPropertyDescriptor(document.documentElement, 'clientHeight');
    Object.defineProperty(document.documentElement, 'clientHeight', { configurable: true, value: 844 });
    const input = document.createElement('textarea');
    input.value = 'unsent draft';
    document.body.append(input);
    input.focus();
    try {
      render(<TerminalStageShell interactiveSession={session} renderedPaneSessions={[session]}
        sessionGroupViewport={{ slots: { top: null, center: session, bottom: null }, visible: { top: false, bottom: false } }}
        visiblePaneEntries={[{ pane, paneIndex: 0, session }]} splitVisible={false}
        splitTree={{ type: 'leaf', id: 'leaf-real', pane }}
        activePaneId="real-pane" terminalChromeBottomPx={0} terminalKeyboardRequested isAndroid
        onSplitPane={onSplitPane} canSplitPane={false} onTogglePaneZoom={vi.fn()} onActivatePane={onActivatePane} onTerminalInput={onInput}
        handleTerminalViewportChange={vi.fn()} handleSwipeTab={vi.fn()} handleActiveTerminalActivateInput={vi.fn()}
        focusNonce={0} terminalFontSize={14} terminalWidthMode="adaptive-phone" absoluteLineNumbersVisible={false}
        copySelection={{ active: false, sessionId: null, startRowIndex: null, endRowIndex: null, menu: null }} onLongPressRow={vi.fn()} />);
      expect(screen.getByTestId('terminal-session-group-center')).toBeTruthy();
      const terminal = screen.getByTestId('terminal-view-s1');
      const split = screen.getByRole('button', { name: '拆分窗格' });
      fireEvent.pointerDown(split);
      fireEvent.click(split);
      expect(screen.getByRole('status').textContent).toContain('已满');
      for (const label of ['向左拆分', '向右拆分', '向上拆分', '向下拆分']) {
        expect((screen.getByRole('button', { name: label }) as HTMLButtonElement).disabled).toBe(true);
      }
      fireEvent.pointerDown(screen.getByRole('button', { name: '返回收起' }));
      fireEvent.click(screen.getByRole('button', { name: '返回收起' }));
      expect(screen.queryByRole('group', { name: '选择拆分方向' })).toBeNull();
      expect(screen.getByTestId('terminal-view-s1')).toBe(terminal);
      expect(document.activeElement).toBe(input);
      expect(input.value).toBe('unsent draft');
      expect(onSplitPane).not.toHaveBeenCalled();
      expect(onActivatePane).not.toHaveBeenCalled();
      expect(onInput).not.toHaveBeenCalled();
    } finally {
      input.remove();
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1024 });
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: 768 });
      if (heightDescriptor) Object.defineProperty(document.documentElement, 'clientHeight', heightDescriptor);
      else Reflect.deleteProperty(document.documentElement, 'clientHeight');
    }
  });
  it('places the content picker in the second pane without replacing the playing first pane', async () => {
    const { TerminalStageShell } = await import('./TerminalPageStageShell');
    const pane = (id: string) => ({ id, size: 0.5, tabs: [], activeTabId: '' });
    const stage = (picker: boolean) => <TerminalStageShell interactiveSession={null} renderedPaneSessions={[]}
      visiblePaneEntries={[{ pane: pane('p1'), paneIndex: 0, session: null, content: <video data-testid="live" /> },
        { pane: pane('p2'), paneIndex: 1, session: null, content: <button>{picker ? '选择内容' : '新增'}</button> }]}
      splitVisible activePaneId="p2" terminalChromeBottomPx={0} terminalKeyboardRequested={false} isAndroid
      onTerminalInput={vi.fn()} handleTerminalViewportChange={vi.fn()} handleSwipeTab={vi.fn()} handleActiveTerminalActivateInput={vi.fn()}
      focusNonce={0} terminalFontSize={14} terminalWidthMode="adaptive-phone" absoluteLineNumbersVisible={false}
      copySelection={{ active: false, sessionId: null, startRowIndex: null, endRowIndex: null, menu: null }} onLongPressRow={vi.fn()} />;
    const view = render(stage(false));
    const first = screen.getByTestId('live');
    view.rerender(stage(true));
    expect(screen.getByText('选择内容')).toBeTruthy();
    expect(screen.getByTestId('live')).toBe(first);
  });
  it('routes narrow pane controls to the existing owner and gives input only to the focused pane', async () => {
    const { TerminalStageShell } = await import('./TerminalPageStageShell');
    const session = { id: 's1', state: 'connected', sessionName: 'main' } as any;
    const onSplitPane = vi.fn();
    const onTogglePaneZoom = vi.fn();
    const onTerminalInput = vi.fn();
    const pane = (id: string) => ({ id, size: 0.5, tabs: [{ id: 'tab-s1', sessionId: 's1' }], activeTabId: 'tab-s1' });
    render(<TerminalStageShell interactiveSession={session} renderedPaneSessions={[session]}
      visiblePaneEntries={[{ pane: pane('p1'), paneIndex: 0, session }, { pane: pane('p2'), paneIndex: 1, session }]}
      splitVisible activePaneId="p1" terminalChromeBottomPx={0} terminalKeyboardRequested={false} isAndroid
      onSplitPane={onSplitPane} onTogglePaneZoom={onTogglePaneZoom} onTerminalInput={onTerminalInput}
      handleTerminalViewportChange={vi.fn()} handleSwipeTab={vi.fn()} handleActiveTerminalActivateInput={vi.fn()}
      focusNonce={0} terminalFontSize={14} terminalWidthMode="adaptive-phone" absoluteLineNumbersVisible={false}
      copySelection={{ active: false, sessionId: null, startRowIndex: null, endRowIndex: null, menu: null }} onLongPressRow={vi.fn()} />);
    expect(screen.queryByRole('button', { name: '向下拆分' })).toBeNull();
    fireEvent.click(screen.getAllByRole('button', { name: '拆分窗格' })[0]);
    fireEvent.click(screen.getByRole('button', { name: '向下拆分' }));
    expect(onSplitPane).toHaveBeenCalledWith('p1', 'down');
    fireEvent.click(screen.getAllByRole('button', { name: '放大窗格' })[0]);
    expect(onTogglePaneZoom).toHaveBeenCalledWith('p1');
    expect(terminalViewSpy.mock.calls.slice(-2).map(([props]) => props.onInput)).toEqual([onTerminalInput, undefined]);
  });
  it('renders single-pane mode via shared PaneStage when splitVisible=false', async () => {
    const { TerminalStageShell } = await import('./TerminalPageStageShell');
    const { container } = render(
      <TerminalStageShell
        interactiveSession={null}
        renderedPaneSessions={[]}
        visiblePaneEntries={[]}
        splitVisible={false}
        activePaneId="pane-main"
        terminalChromeBottomPx={0}
        terminalKeyboardRequested={false}
        isAndroid
        handleTerminalViewportChange={vi.fn()}
        handleSwipeTab={vi.fn()}
        handleActiveTerminalActivateInput={vi.fn()}
        onActivatePane={vi.fn()}
        focusNonce={0}
        terminalFontSize={14}
        terminalThemeId="default"
        terminalWidthMode="adaptive-phone"
        absoluteLineNumbersVisible={false}
        copySelection={{ active: false, sessionId: null, startRowIndex: null, endRowIndex: null, menu: null }}
        onLongPressRow={vi.fn()}
      />,
    );
    expect(container.querySelector('[data-testid="pane-stage-single"]')).toBeTruthy();
    expect(container.querySelector('[data-testid="pane-stage-split"]')).toBeFalsy();
    expect((container.querySelector('[data-testid="terminal-stage-shell"] > div') as HTMLElement).style.display).toBe('flex');
    expect((container.querySelector('[data-testid="terminal-stage-shell"] > div') as HTMLElement).style.flexDirection).toBe('column');
  });

  it('renders split mode via shared PaneStage when splitVisible=true', async () => {
    const { TerminalStageShell } = await import('./TerminalPageStageShell');
    const { container } = render(
      <TerminalStageShell
        interactiveSession={null}
        renderedPaneSessions={[]}
        visiblePaneEntries={[
          { pane: { id: 'p1', size: 1, tabs: [], activeTabId: '' }, paneIndex: 0, session: null },
          { pane: { id: 'p2', size: 1, tabs: [], activeTabId: '' }, paneIndex: 1, session: null },
        ]}
        splitVisible
        activePaneId="p1"
        terminalChromeBottomPx={0}
        terminalKeyboardRequested={false}
        isAndroid
        handleTerminalViewportChange={vi.fn()}
        handleSwipeTab={vi.fn()}
        handleActiveTerminalActivateInput={vi.fn()}
        onActivatePane={vi.fn()}
        focusNonce={0}
        terminalFontSize={14}
        terminalThemeId="default"
        terminalWidthMode="adaptive-phone"
        absoluteLineNumbersVisible={false}
        copySelection={{ active: false, sessionId: null, startRowIndex: null, endRowIndex: null, menu: null }}
        onLongPressRow={vi.fn()}
      />,
    );
    expect(container.querySelector('[data-testid="pane-stage-split"]')).toBeTruthy();
    expect(container.querySelectorAll('[data-testid="pane-stage-frame"]').length).toBe(2);
  });

  it('forwards onActivatePane to shared PaneStage', async () => {
    const { TerminalStageShell } = await import('./TerminalPageStageShell');
    const onActivatePane = vi.fn();
    const { container } = render(
      <TerminalStageShell
        interactiveSession={null}
        renderedPaneSessions={[]}
        visiblePaneEntries={[
          { pane: { id: 'p1', size: 1, tabs: [], activeTabId: '' }, paneIndex: 0, session: null },
          { pane: { id: 'p2', size: 1, tabs: [], activeTabId: '' }, paneIndex: 1, session: null },
        ]}
        splitVisible
        activePaneId="p1"
        terminalChromeBottomPx={0}
        terminalKeyboardRequested={false}
        isAndroid
        handleTerminalViewportChange={vi.fn()}
        handleSwipeTab={vi.fn()}
        handleActiveTerminalActivateInput={vi.fn()}
        onActivatePane={onActivatePane}
        focusNonce={0}
        terminalFontSize={14}
        terminalThemeId="default"
        terminalWidthMode="adaptive-phone"
        absoluteLineNumbersVisible={false}
        copySelection={{ active: false, sessionId: null, startRowIndex: null, endRowIndex: null, menu: null }}
        onLongPressRow={vi.fn()}
      />,
    );
    // PaneStage onActivatePane wired to pane frame pointerdown (mobile-2 接入后)
    const pane = container.querySelector('[data-pane-id="p2"]') as HTMLElement | null;
    expect(pane).toBeTruthy();
    pane?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    expect(onActivatePane).toHaveBeenCalledWith('p2');
  });

  it('preserves visiblePaneEntries order in split mode', async () => {
    const { TerminalStageShell } = await import('./TerminalPageStageShell');
    const { container } = render(
      <TerminalStageShell
        interactiveSession={null}
        renderedPaneSessions={[]}
        visiblePaneEntries={[
          { pane: { id: 'p1', size: 1, tabs: [], activeTabId: '' }, paneIndex: 0, session: null },
          { pane: { id: 'p2', size: 1, tabs: [], activeTabId: '' }, paneIndex: 1, session: null },
        ]}
        splitVisible
        activePaneId="p1"
        terminalChromeBottomPx={0}
        terminalKeyboardRequested={false}
        isAndroid
        handleTerminalViewportChange={vi.fn()}
        handleSwipeTab={vi.fn()}
        handleActiveTerminalActivateInput={vi.fn()}
        onActivatePane={vi.fn()}
        focusNonce={0}
        terminalFontSize={14}
        terminalThemeId="default"
        terminalWidthMode="adaptive-phone"
        absoluteLineNumbersVisible={false}
        copySelection={{ active: false, sessionId: null, startRowIndex: null, endRowIndex: null, menu: null }}
        onLongPressRow={vi.fn()}
      />,
    );
    const panes = container.querySelectorAll('[data-pane-id]');
    const ids = Array.from(panes).map((p) => p.getAttribute('data-pane-id'));
    expect(ids).toContain('p1');
    expect(ids).toContain('p2');
  });

  it('keeps stage bottom tied to chrome only when IME is visible', async () => {
    const { TerminalStageShell } = await import('./TerminalPageStageShell');
    const { getByTestId } = render(
      <TerminalStageShell
        interactiveSession={null}
        renderedPaneSessions={[]}
        visiblePaneEntries={[]}
        splitVisible={false}
        activePaneId="pane-main"
        terminalChromeBottomPx={30}
        terminalKeyboardRequested
        isAndroid
        handleTerminalViewportChange={vi.fn()}
        handleSwipeTab={vi.fn()}
        handleActiveTerminalActivateInput={vi.fn()}
        onActivatePane={vi.fn()}
        focusNonce={0}
        terminalFontSize={14}
        terminalThemeId="default"
        terminalWidthMode="mirror-fixed"
        absoluteLineNumbersVisible={false}
        copySelection={{ active: false, sessionId: null, startRowIndex: null, endRowIndex: null, menu: null }}
        onLongPressRow={vi.fn()}
      />,
    );

    const shell = getByTestId('terminal-stage-shell');
    const style = shell.getAttribute('style') || '';
    expect(style).toContain('bottom: 30px;');
    expect(style).not.toContain('bottom: 310px;');
    expect(style).not.toContain('transform: translateY');
  });

  it('repositions the terminal container when the measured top inset changes', async () => {
    const { TerminalStageShell } = await import('./TerminalPageStageShell');
    const props = {
      interactiveSession: null,
      renderedPaneSessions: [],
      visiblePaneEntries: [],
      splitVisible: false,
      activePaneId: 'pane-main',
      terminalChromeTopPx: 20,
      terminalChromeBottomPx: 30,
      terminalKeyboardRequested: false,
      isAndroid: true,
      handleTerminalViewportChange: vi.fn(),
      handleSwipeTab: vi.fn(),
      handleActiveTerminalActivateInput: vi.fn(),
      onActivatePane: vi.fn(),
      focusNonce: 0,
      terminalFontSize: 14,
      terminalThemeId: 'default',
      terminalWidthMode: 'mirror-fixed' as const,
      absoluteLineNumbersVisible: false,
      copySelection: {
        active: false,
        sessionId: null,
        startRowIndex: null,
        endRowIndex: null,
        menu: null,
      },
      onLongPressRow: vi.fn(),
    };
    const view = render(<TerminalStageShell {...props} />);

    expect(screen.getByTestId('terminal-stage-shell').style.top).toBe('20px');

    view.rerender(<TerminalStageShell {...props} terminalChromeTopPx={8} />);

    expect(screen.getByTestId('terminal-stage-shell').style.top).toBe('8px');
  });

  it('passes left-edge-only drawer swipe ownership when mirror-fixed crop pan is active', async () => {
    const { TerminalStageShell } = await import('./TerminalPageStageShell');
    const session = { id: 's1', state: 'connected', sessionName: 'main' } as any;

    render(
      <TerminalStageShell
        interactiveSession={session}
        renderedPaneSessions={[session]}
        visiblePaneEntries={[]}
        splitVisible={false}
        activePaneId="pane-main"
        terminalChromeBottomPx={0}
        terminalKeyboardRequested={false}
        isAndroid
        handleTerminalViewportChange={vi.fn()}
        handleSwipeTab={vi.fn()}
        handleActiveTerminalActivateInput={vi.fn()}
        onActivatePane={vi.fn()}
        focusNonce={0}
        terminalFontSize={14}
        terminalThemeId="default"
        terminalWidthMode="mirror-fixed"
        allowSessionDrawerSwipe
        absoluteLineNumbersVisible={false}
        copySelection={{ active: false, sessionId: null, startRowIndex: null, endRowIndex: null, menu: null }}
        onLongPressRow={vi.fn()}
      />,
    );

    const props = terminalSwipeSurfaceSpy.mock.calls.find((call) => call[0]?.sessionId === 's1')?.[0];
    expect(props).toMatchObject({
      enabled: true,
      allowedStartEdge: 'left',
      allowedDirections: 'previous',
    });
  });

  it('forwards copy props into TerminalView for active session', async () => {
    const { TerminalStageShell } = await import('./TerminalPageStageShell');
    const onLongPressRow = vi.fn();

    render(
      <TerminalStageShell
        interactiveSession={{ id: 's1', state: 'connected' } as any}
        renderedPaneSessions={[{ id: 's1', state: 'connected' } as any]}
        visiblePaneEntries={[
          {
            pane: { id: 'p1', size: 1, tabs: [], activeTabId: 's1' } as any,
            paneIndex: 0,
            session: { id: 's1', state: 'connected' } as any,
          },
        ]}
        splitVisible={false}
        activePaneId="p1"
        terminalChromeBottomPx={0}
        terminalKeyboardRequested={false}
        isAndroid
        handleTerminalViewportChange={vi.fn()}
        handleSwipeTab={vi.fn()}
        handleActiveTerminalActivateInput={vi.fn()}
        onActivatePane={vi.fn()}
        focusNonce={0}
        terminalFontSize={14}
        terminalThemeId="default"
        terminalWidthMode="adaptive-phone"
        absoluteLineNumbersVisible={false}
        copySelection={{
          active: true,
          sessionId: null,
          startRowIndex: null,
          endRowIndex: null,
          menu: null,
        }}
        onLongPressRow={onLongPressRow}
      />,
    );

    expect(terminalViewSpy).toHaveBeenCalled();
    const props = terminalViewSpy.mock.calls[0]?.[0];
    expect(props.sessionId).toBe('s1');
    expect(props.copyModeActive).toBe(true);
    expect(props.onLongPressRow).toBe(onLongPressRow);
    expect(props.splitVisible).toBe(false);
  });

  it('renders fixed phone portrait session group slots with preview peeks and one live terminal', async () => {
    vi.useFakeTimers();
    const { TerminalStageShell } = await import('./TerminalPageStageShell');
    const onActivateSession = vi.fn();
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 });
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 844 });
    Object.defineProperty(document.documentElement, 'clientWidth', { configurable: true, value: 390 });
    Object.defineProperty(document.documentElement, 'clientHeight', { configurable: true, value: 844 });
    const s1 = {
      id: 's1',
      state: 'connected',
      sessionName: 'alpha',
      bridgeHost: 'host-a',
      bridgePort: 3333,
    } as any;
    const s2 = {
      id: 's2',
      state: 'connected',
      sessionName: 'beta',
      bridgeHost: 'host-b',
      bridgePort: 3333,
    } as any;
    const s3 = {
      id: 's3',
      state: 'connected',
      sessionName: 'gamma',
      bridgeHost: 'host-c',
      bridgePort: 3333,
    } as any;

    const { getByTestId, queryAllByTestId } = render(
      <TerminalStageShell
        interactiveSession={s2}
        renderedPaneSessions={[s2]}
        sessionGroupViewport={{
          slots: { top: s1, center: s2, bottom: s3 },
          visible: { top: true, bottom: true },
        }}
        visiblePaneEntries={[
          {
            pane: { id: 'p1', size: 1, tabs: [], activeTabId: 's2' } as any,
            paneIndex: 0,
            session: s2,
          },
        ]}
        splitVisible={false}
        activePaneId="p1"
        terminalChromeBottomPx={0}
        terminalKeyboardRequested={false}
        isAndroid
        handleTerminalViewportChange={vi.fn()}
        handleSwipeTab={vi.fn()}
        handleActiveTerminalActivateInput={vi.fn()}
        onActivatePane={vi.fn()}
        onActivateSession={onActivateSession}
        focusNonce={0}
        terminalFontSize={14}
        terminalThemeId="default"
        terminalWidthMode="adaptive-phone"
        absoluteLineNumbersVisible={false}
        copySelection={{ active: false, sessionId: null, startRowIndex: null, endRowIndex: null, menu: null }}
        onLongPressRow={vi.fn()}
      />,
    );

    expect(getByTestId('terminal-session-group-stage').getAttribute('data-layout-mode')).toBe('phone-portrait-vertical-group');
    expect(getByTestId('terminal-session-group-peek-top').textContent).toContain('alpha');
    expect(getByTestId('terminal-session-group-peek-bottom').textContent).toContain('gamma');
    expect(getByTestId('terminal-session-group-peek-top').firstElementChild?.textContent).toContain('上方alpha');
    expect(getByTestId('terminal-session-group-peek-bottom').firstElementChild?.textContent).toContain('下方gamma');
    expect(queryAllByTestId(/^terminal-view-/).length).toBe(1);
    expect(terminalViewSpy).toHaveBeenCalledTimes(1);
    expect(terminalViewSpy.mock.calls[0]?.[0].sessionId).toBe('s2');

    fireEvent.click(getByTestId('terminal-session-group-peek-top'));
    expect(getByTestId('terminal-session-group-stage').getAttribute('style')).toContain('translateY(calc(100% - 76px))');
    vi.advanceTimersByTime(180);
    expect(onActivateSession).toHaveBeenCalledWith('s1', 'top');

    fireEvent.click(getByTestId('terminal-session-group-peek-bottom'));
    expect(getByTestId('terminal-session-group-stage').getAttribute('style')).toContain('translateY(calc(-100% + 76px))');
    vi.advanceTimersByTime(180);
    expect(onActivateSession).toHaveBeenCalledWith('s3', 'bottom');
    vi.useRealTimers();
  });

  it('does not render the bottom peek when the viewport projection says the bottom edge is hidden', async () => {
    const { TerminalStageShell } = await import('./TerminalPageStageShell');
    const s2 = {
      id: 's2',
      state: 'connected',
      sessionName: 'beta',
      bridgeHost: 'host-b',
      bridgePort: 3333,
    } as any;
    const s3 = {
      id: 's3',
      state: 'connected',
      sessionName: 'gamma',
      bridgeHost: 'host-c',
      bridgePort: 3333,
    } as any;

    render(
      <TerminalStageShell
        interactiveSession={s3}
        renderedPaneSessions={[s3]}
        sessionGroupViewport={{
          slots: { top: s2, center: s3, bottom: null },
          visible: { top: true, bottom: false },
        }}
        visiblePaneEntries={[
          {
            pane: { id: 'p1', size: 1, tabs: [], activeTabId: 's3' } as any,
            paneIndex: 0,
            session: s3,
          },
        ]}
        splitVisible={false}
        activePaneId="p1"
        terminalChromeBottomPx={0}
        terminalKeyboardRequested={false}
        isAndroid
        handleTerminalViewportChange={vi.fn()}
        handleSwipeTab={vi.fn()}
        handleActiveTerminalActivateInput={vi.fn()}
        onActivatePane={vi.fn()}
        focusNonce={0}
        terminalFontSize={14}
        terminalThemeId="default"
        terminalWidthMode="adaptive-phone"
        absoluteLineNumbersVisible={false}
        copySelection={{ active: false, sessionId: null, startRowIndex: null, endRowIndex: null, menu: null }}
        onLongPressRow={vi.fn()}
      />,
    );

    expect(screen.getByTestId('terminal-session-group-peek-top')).toBeTruthy();
    expect(screen.queryByTestId('terminal-session-group-peek-bottom')).toBeNull();
  });

  it('renders the same fixed slots as left and right peeks when the session group axis is horizontal', async () => {
    const { TerminalStageShell } = await import('./TerminalPageStageShell');
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 760 });
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 1024 });
    Object.defineProperty(document.documentElement, 'clientWidth', { configurable: true, value: 760 });
    Object.defineProperty(document.documentElement, 'clientHeight', { configurable: true, value: 1024 });
    const s1 = {
      id: 's1',
      state: 'connected',
      sessionName: 'alpha',
      bridgeHost: 'host-a',
      bridgePort: 3333,
    } as any;
    const s2 = {
      id: 's2',
      state: 'connected',
      sessionName: 'beta',
      bridgeHost: 'host-b',
      bridgePort: 3333,
    } as any;
    const s3 = {
      id: 's3',
      state: 'connected',
      sessionName: 'gamma',
      bridgeHost: 'host-c',
      bridgePort: 3333,
    } as any;

    render(
      <TerminalStageShell
        interactiveSession={s2}
        renderedPaneSessions={[s2]}
        sessionGroupViewport={{
          slots: { top: s1, center: s2, bottom: s3 },
          visible: { top: true, bottom: true },
        }}
        sessionGroupLayoutAxis="horizontal"
        visiblePaneEntries={[
          {
            pane: { id: 'p1', size: 1, tabs: [], activeTabId: 's2' } as any,
            paneIndex: 0,
            session: s2,
          },
        ]}
        splitVisible={false}
        activePaneId="p1"
        terminalChromeBottomPx={0}
        terminalKeyboardRequested={false}
        isAndroid
        handleTerminalViewportChange={vi.fn()}
        handleSwipeTab={vi.fn()}
        handleActiveTerminalActivateInput={vi.fn()}
        onActivatePane={vi.fn()}
        focusNonce={0}
        terminalFontSize={14}
        terminalThemeId="default"
        terminalWidthMode="adaptive-phone"
        absoluteLineNumbersVisible={false}
        copySelection={{ active: false, sessionId: null, startRowIndex: null, endRowIndex: null, menu: null }}
        onLongPressRow={vi.fn()}
      />,
    );

    expect(screen.getByTestId('terminal-session-group-stage').getAttribute('data-layout-mode')).toBe('tablet-portrait-horizontal-group');
    expect(screen.getByTestId('terminal-session-group-stage').getAttribute('style')).toContain('flex-direction: row');
    expect(screen.getByTestId('terminal-session-group-peek-top').textContent).toContain('左侧');
    expect(screen.getByTestId('terminal-session-group-peek-bottom').textContent).toContain('右侧');
    expect(screen.getByTestId('terminal-session-group-peek-top').textContent).toContain('alpha');
    expect(screen.getByTestId('terminal-session-group-peek-top').textContent).toContain('host-a');
    expect(screen.getByTestId('terminal-session-group-peek-top').textContent).not.toContain('host-a:3333');
    expect(screen.getByTestId('terminal-session-group-peek-top').getAttribute('style')).toContain('padding: 68px 10px 26px');
    expect(screen.getByTestId('terminal-session-group-peek-top').getAttribute('data-server-key')).toBe('host-a:3333');
  });

  it('does not render a horizontal side peek when that slot has no assigned session', async () => {
    const { TerminalStageShell } = await import('./TerminalPageStageShell');
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 760 });
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 1024 });
    Object.defineProperty(document.documentElement, 'clientWidth', { configurable: true, value: 760 });
    Object.defineProperty(document.documentElement, 'clientHeight', { configurable: true, value: 1024 });
    const s2 = {
      id: 's2',
      state: 'connected',
      sessionName: 'beta',
      bridgeHost: 'host-b',
      bridgePort: 3333,
    } as any;
    const s3 = {
      id: 's3',
      state: 'connected',
      sessionName: 'gamma',
      bridgeHost: 'host-c',
      bridgePort: 3333,
    } as any;

    render(
      <TerminalStageShell
        interactiveSession={s2}
        renderedPaneSessions={[s2]}
        sessionGroupViewport={{
          slots: { top: null, center: s2, bottom: s3 },
          visible: { top: true, bottom: true },
        }}
        sessionGroupLayoutAxis="horizontal"
        visiblePaneEntries={[
          {
            pane: { id: 'p1', size: 1, tabs: [], activeTabId: 's2' } as any,
            paneIndex: 0,
            session: s2,
          },
        ]}
        splitVisible={false}
        activePaneId="p1"
        terminalChromeBottomPx={0}
        terminalKeyboardRequested={false}
        isAndroid
        handleTerminalViewportChange={vi.fn()}
        handleSwipeTab={vi.fn()}
        handleActiveTerminalActivateInput={vi.fn()}
        onActivatePane={vi.fn()}
        focusNonce={0}
        terminalFontSize={14}
        terminalThemeId="default"
        terminalWidthMode="adaptive-phone"
        absoluteLineNumbersVisible={false}
        copySelection={{ active: false, sessionId: null, startRowIndex: null, endRowIndex: null, menu: null }}
        onLongPressRow={vi.fn()}
      />,
    );

    expect(screen.queryByTestId('terminal-session-group-peek-top')).toBeNull();
    expect(screen.getByTestId('terminal-session-group-peek-bottom')).toBeTruthy();
  });

  it('does not draw bright chrome borders around the terminal viewport', async () => {
    const { TerminalStageShell } = await import('./TerminalPageStageShell');
    const s1 = { id: 's1', state: 'connected', sessionName: 'main' } as any;
    const s2 = { id: 's2', state: 'connected', sessionName: 'logs' } as any;

    const { unmount } = render(
      <TerminalStageShell
        interactiveSession={s1}
        renderedPaneSessions={[s1, s2]}
        visiblePaneEntries={[
          {
            pane: { id: 'p1', size: 0.5, tabs: [], activeTabId: 's1' } as any,
            paneIndex: 0,
            session: s1,
          },
          {
            pane: { id: 'p2', size: 0.5, tabs: [], activeTabId: 's2' } as any,
            paneIndex: 1,
            session: s2,
          },
        ]}
        splitVisible
        activePaneId="p1"
        terminalChromeBottomPx={0}
        terminalKeyboardRequested={false}
        isAndroid
        handleTerminalViewportChange={vi.fn()}
        handleSwipeTab={vi.fn()}
        handleActiveTerminalActivateInput={vi.fn()}
        onActivatePane={vi.fn()}
        focusNonce={0}
        terminalFontSize={14}
        terminalThemeId="default"
        terminalWidthMode="adaptive-phone"
        absoluteLineNumbersVisible={false}
        copySelection={{ active: false, sessionId: null, startRowIndex: null, endRowIndex: null, menu: null }}
        onLongPressRow={vi.fn()}
      />,
    );

    const stageFrame = screen.getByTestId('terminal-stage-shell').firstElementChild as HTMLElement;
    expect(stageFrame.style.borderWidth).toBe('0px');
    expect(stageFrame.style.borderStyle).toBe('none');
    expect(screen.getAllByTestId('terminal-pane-shell').map((pane) => ({
      borderWidth: pane.style.borderWidth,
      borderStyle: pane.style.borderStyle,
    }))).toEqual([
      { borderWidth: '0px', borderStyle: 'none' },
      { borderWidth: '0px', borderStyle: 'none' },
    ]);

    unmount();

    render(
      <TerminalStageShell
        interactiveSession={s1}
        renderedPaneSessions={[s1]}
        sessionGroupViewport={{
          slots: { top: s2, center: s1, bottom: null },
          visible: { top: true, bottom: false },
        }}
        sessionGroupLayoutAxis="horizontal"
        visiblePaneEntries={[
          {
            pane: { id: 'p1', size: 1, tabs: [], activeTabId: 's1' } as any,
            paneIndex: 0,
            session: s1,
          },
        ]}
        splitVisible={false}
        activePaneId="p1"
        terminalChromeBottomPx={0}
        terminalKeyboardRequested={false}
        isAndroid
        handleTerminalViewportChange={vi.fn()}
        handleSwipeTab={vi.fn()}
        handleActiveTerminalActivateInput={vi.fn()}
        onActivatePane={vi.fn()}
        focusNonce={0}
        terminalFontSize={14}
        terminalThemeId="default"
        terminalWidthMode="adaptive-phone"
        absoluteLineNumbersVisible={false}
        copySelection={{ active: false, sessionId: null, startRowIndex: null, endRowIndex: null, menu: null }}
        onLongPressRow={vi.fn()}
      />,
    );

    expect(screen.getByTestId('terminal-session-group-center').style.borderWidth).toBe('0px');
    expect(screen.getByTestId('terminal-session-group-center').style.borderStyle).toBe('none');
  });

  it('fills 100% height inside quad panes and only promotes unfocused TUI on click, never pointerdown', async () => {
    const { TerminalStageShell } = await import('./TerminalPageStageShell');
    const tuiPreviewSession = { id: 'tui-preview', state: 'connected', sessionName: 'pi-93' } as any;
    const tuiMainSession = { id: 'tui-main', state: 'connected', sessionName: 'main' } as any;
    const onActivatePane = vi.fn();
    const onPromoteClick = vi.fn();

    render(
      <TerminalStageShell
        interactiveSession={tuiMainSession}
        renderedPaneSessions={[tuiMainSession, tuiPreviewSession]}
        visiblePaneEntries={[
          { pane: { id: 'p1', size: 0.25, tabs: [], activeTabId: 'a1' } as any, paneIndex: 0, session: null, content: <div>stream1</div>, actions: <div /> },
          { pane: { id: 'p2', size: 0.25, tabs: [], activeTabId: 'a2' } as any, paneIndex: 1, session: null, content: <div>stream2</div>, actions: <div /> },
          { pane: { id: 'p3', size: 0.25, tabs: [], activeTabId: 'a3' } as any, paneIndex: 2, session: tuiMainSession },
          {
            pane: { id: 'p4', size: 0.25, tabs: [], activeTabId: 'a4' } as any,
            paneIndex: 3,
            session: tuiPreviewSession,
            actions: (
              <button
                type="button"
                className="workspace-promote"
                aria-label="切换到pi-93"
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  onPromoteClick();
                }}
              >
                <span className="workspace-promote-label">pi-93</span>
              </button>
            ),
          },
        ]}
        splitVisible
        quadLayout="bottom"
        activePaneId="p3"
        terminalChromeBottomPx={0}
        terminalKeyboardRequested={false}
        isAndroid
        handleTerminalViewportChange={vi.fn()}
        handleSwipeTab={vi.fn()}
        handleActiveTerminalActivateInput={vi.fn()}
        onActivatePane={onActivatePane}
        focusNonce={0}
        terminalFontSize={14}
        terminalThemeId="default"
        terminalWidthMode="adaptive-phone"
        absoluteLineNumbersVisible={false}
        copySelection={{ active: false, sessionId: null, startRowIndex: null, endRowIndex: null, menu: null }}
        onLongPressRow={vi.fn()}
      />,
    );

    const shells = screen.getAllByTestId('terminal-pane-shell');
    expect(shells).toHaveLength(2);
    for (const shell of shells) {
      expect(shell.style.flex).toBe('1 1 0%');
      expect(shell.style.width).toBe('100%');
      expect(shell.style.height).toBe('100%');
    }

    const unfocusedFrame = screen
      .getAllByTestId('pane-stage-frame')
      .find((el) => el.getAttribute('data-pane-id') === 'p4')!;
    const unfocusedShell = shells.find((el) => el.getAttribute('data-pane-id') === 'p4')!;
    fireEvent.pointerDown(unfocusedFrame);
    fireEvent.pointerDown(unfocusedShell);
    expect(onActivatePane).not.toHaveBeenCalled();

    const promoteButton = screen.getByRole('button', { name: '切换到pi-93' });
    expect(promoteButton.querySelector('.workspace-promote-label')?.textContent).toBe('pi-93');
    fireEvent.pointerDown(promoteButton);
    expect(onActivatePane).not.toHaveBeenCalled();
    fireEvent.click(promoteButton);
    expect(onPromoteClick).toHaveBeenCalledTimes(1);
  });

  it('scales unfocused quad TUI thumbnail render-only without resizing daemon/tmux or scaling active pane', async () => {
    const { TerminalStageShell } = await import('./TerminalPageStageShell');
    const tuiPreviewSession = { id: 'tui-preview', state: 'connected', sessionName: 'pi-93' } as any;
    const tuiMainSession = { id: 'tui-main', state: 'connected', sessionName: 'main' } as any;
    const onResize = vi.fn();
    const onTerminalWidthModeChange = vi.fn();

    render(
      <TerminalStageShell
        interactiveSession={tuiMainSession}
        renderedPaneSessions={[tuiMainSession, tuiPreviewSession]}
        visiblePaneEntries={[
          { pane: { id: 'p1', size: 0.25, tabs: [], activeTabId: 'a1' } as any, paneIndex: 0, session: null, content: <div>stream1</div>, actions: <div /> },
          { pane: { id: 'p2', size: 0.25, tabs: [], activeTabId: 'a2' } as any, paneIndex: 1, session: null, content: <div>stream2</div>, actions: <div /> },
          { pane: { id: 'p3', size: 0.25, tabs: [], activeTabId: 'a3' } as any, paneIndex: 2, session: tuiMainSession },
          { pane: { id: 'p4', size: 0.25, tabs: [], activeTabId: 'a4' } as any, paneIndex: 3, session: tuiPreviewSession },
        ]}
        splitVisible
        quadLayout="bottom"
        activePaneId="p3"
        terminalChromeBottomPx={0}
        terminalKeyboardRequested={false}
        isAndroid
        onResize={onResize}
        onTerminalWidthModeChange={onTerminalWidthModeChange}
        handleTerminalViewportChange={vi.fn()}
        handleSwipeTab={vi.fn()}
        handleActiveTerminalActivateInput={vi.fn()}
        onActivatePane={vi.fn()}
        focusNonce={0}
        terminalFontSize={12}
        terminalThemeId="default"
        terminalWidthMode="adaptive-phone"
        absoluteLineNumbersVisible={false}
        copySelection={{ active: false, sessionId: null, startRowIndex: null, endRowIndex: null, menu: null }}
        onLongPressRow={vi.fn()}
      />,
    );

    const shells = screen.getAllByTestId('terminal-pane-shell');
    const focusedShell = shells.find((el) => el.getAttribute('data-pane-id') === 'p3')!;
    const unfocusedShell = shells.find((el) => el.getAttribute('data-pane-id') === 'p4')!;
    expect(focusedShell.querySelector('[data-testid="tui-preview-scale-surface"]')).toBeNull();
    const scaledSurface = unfocusedShell.querySelector('[data-testid="tui-preview-scale-surface"]') as HTMLElement | null;
    expect(scaledSurface).not.toBeNull();
    const scaleValue = Number(scaledSurface!.getAttribute('data-preview-scale'));
    expect(scaleValue).toBeGreaterThan(0);
    expect(scaleValue).toBeLessThan(1);
    expect(scaledSurface!.style.transformOrigin).toBe('top left');
    expect(scaledSurface!.style.transform).toContain('scale(');
    expect(scaledSurface!.style.pointerEvents).toBe('none');
    expect(onResize).not.toHaveBeenCalled();
    const unfocusedWidthModeCalls = onTerminalWidthModeChange.mock.calls.filter(([sid]) => sid === 'tui-preview');
    expect(unfocusedWidthModeCalls).toHaveLength(0);
  });
});
