// @vitest-environment jsdom

import { useEffect } from 'react';
import type { ComponentProps } from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Session, SessionGroupHistory } from '../lib/types';
import { STORAGE_KEYS } from '../lib/types';
import type { TerminalQuickBarProps } from '../components/terminal/TerminalQuickBar';
import type { TerminalDebugOverlayProps } from '../lib/plugin-debug-console/debug-console-contract';
import { TerminalPage as TerminalPageBase } from './TerminalPage';
import { TerminalDebugOverlay } from './TerminalPageDebugOverlay';
import { renderTerminalShellUi } from '../lib/plugin-host/terminal-shell-ui-plugin';

function TerminalPage(props: ComponentProps<typeof TerminalPageBase>) {
  return (
    <TerminalPageBase
      {...props}
      renderTerminalShell={props.renderTerminalShell || renderTerminalShellUi}
    />
  );
}

const renderDebugConsole = (props: TerminalDebugOverlayProps) => (
  <TerminalDebugOverlay {...props} />
);

const debugSnapshotState = vi.hoisted(() => ({
  registrations: new Map<string, number>(),
  producers: new Map<string, () => unknown>(),
}));

vi.mock('@capacitor/core', () => ({
  Capacitor: {
    getPlatform: () => 'web',
    isNativePlatform: () => false,
  },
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

vi.mock('../plugins/ImeAnchorPlugin', () => ({
  ImeAnchor: {
    show: vi.fn(async () => ({})),
    hide: vi.fn(async () => undefined),
    blur: vi.fn(async () => undefined),
    addListener: vi.fn(async () => ({ remove: vi.fn() })),
  },
}));

vi.mock('../plugins/StoragePermissionPlugin', () => ({
  StoragePermissionPlugin: {
    check: vi.fn(async () => ({ granted: true, mode: 'manage-external-storage' })),
    request: vi.fn(async () => ({ granted: true, mode: 'manage-external-storage' })),
  },
}));

vi.mock('../lib/client-debug-snapshot', () => ({
  registerClientDebugSnapshotSource: vi.fn((sourceId: string, producer: () => unknown) => {
    debugSnapshotState.registrations.set(
      sourceId,
      (debugSnapshotState.registrations.get(sourceId) || 0) + 1,
    );
    debugSnapshotState.producers.set(sourceId, producer);
    return () => {
      debugSnapshotState.producers.delete(sourceId);
    };
  }),
  collectClientDebugSnapshot: vi.fn(() => ({})),
}));

const renderCounts = new Map<string, number>();

function bumpRenderCount(key: string) {
  renderCounts.set(key, (renderCounts.get(key) || 0) + 1);
}

function readDebugSnapshotRegistrationCount(sourceId: string) {
  return debugSnapshotState.registrations.get(sourceId) || 0;
}

vi.mock('../components/terminal/TerminalHeader', () => ({
  TerminalHeader: ({
    showBackButton,
    sessions = [],
    paneGroups = [],
    splitVisible,
    onSwitchSession,
  }: {
    showBackButton?: boolean;
    sessions?: Array<{ id: string; sessionName: string }>;
    paneGroups?: Array<{ paneId: string; sessions: Array<{ id: string; sessionName: string }> }>;
    splitVisible?: boolean;
    onSwitchSession?: (sessionId: string) => void;
  }) => {
    bumpRenderCount('terminal-header');
    const visibleSessions = splitVisible ? paneGroups.flatMap((group) => group.sessions) : sessions;
    return (
      <div data-testid="terminal-header" data-show-back-button={showBackButton ? 'true' : 'false'}>
        {visibleSessions.map((session) => (
          <button key={session.id} type="button" onClick={() => onSwitchSession?.(session.id)}>
            {session.sessionName}
          </button>
        ))}
      </div>
    );
  },
}));

vi.mock('../components/terminal/TabManagerSheet', () => ({
  TabManagerSheet: ({ open }: { open?: boolean }) => {
    bumpRenderCount('tab-manager-sheet');
    return open ? <div data-testid="tab-manager-sheet" /> : null;
  },
}));

vi.mock('../components/terminal/SessionScheduleSheet', () => ({
  SessionScheduleSheet: () => null,
}));

const renderQuickBar = (props: TerminalQuickBarProps) => (
  <div data-testid="terminal-quickbar">
    <button type="button" onClick={() => props.onToggleDebugOverlay?.()}>
      状态
    </button>
    <button type="button" onClick={() => props.onToggleAbsoluteLineNumbers?.()}>
      行号
    </button>
  </div>
);

function openTerminalTools() {
  fireEvent.click(screen.getByRole('button', { name: '工具' }));
  return within(screen.getByRole('region', { name: '工具面板' }));
}

function clickTerminalTool(name: '状态' | '行号') {
  fireEvent.click(openTerminalTools().getByRole('button', { name }));
}

vi.mock('../components/TerminalView', () => ({
  TerminalView: ({
    sessionId,
    active,
    live,
    onViewportChange,
    showAbsoluteLineNumbers,
  }: {
    sessionId: string;
    active?: boolean;
    live?: boolean;
    onViewportChange?: (sessionId: string, viewState: { mode: 'follow' | 'reading'; viewportEndIndex: number; viewportRows: number }) => void;
    showAbsoluteLineNumbers?: boolean;
  }) => {
    useEffect(() => {
      if (!live || !onViewportChange) {
        return;
      }
      onViewportChange(sessionId, {
        mode: sessionId === 's2' ? 'reading' : 'follow',
        viewportEndIndex: 24,
        viewportRows: 24,
      });
    }, [active, onViewportChange, sessionId]);

    return (
      <div
        data-testid={`terminal-view-${sessionId}`}
        data-session-id={sessionId}
        data-active={active ? 'true' : 'false'}
        data-live={live ? 'true' : 'false'}
        data-show-line-numbers={showAbsoluteLineNumbers ? 'true' : 'false'}
      >
        renderer:{sessionId}
      </div>
    );
  },
}));

// TerminalPage reads attachment counts from SessionContext (badge/drawer).
// These page-level tests render TerminalPage directly without the app-level
// SessionProvider, so provide the minimal session facade the page consumes.
vi.mock('../contexts/SessionContext', () => ({
  useSession: () => ({
    getPendingAttachmentCount: () => 0,
    getPendingAttachments: () => [],
  }),
}));

function makeSession(id: string): Session {
  return {
    id,
    hostId: `host-${id}`,
    connectionName: `conn-${id}`,
    bridgeHost: '100.127.23.27',
    bridgePort: 3333,
    sessionName: `tmux-${id}`,
    title: `tab-${id}`,
    ws: null,
    state: 'connected',
    hasUnread: false,
    createdAt: 1,
  };
}

function makeDebugMetrics(active: boolean) {
  return {
    uplinkBps: 0,
    downlinkBps: 0,
    renderHz: 0,
    pullHz: 0,
    transportBufferedBytes: 0,
    transportBackpressured: false,
    lastRenderCommitAt: 0,
    bufferPullActive: false,
    status: 'waiting' as const,
    active,
    updatedAt: 1,
  };
}

function renderTerminalPage(
  sessions: Session[],
  activeSession: Session | null,
  sessionGroups: SessionGroupHistory[] = [],
  renderTerminalShell?: ComponentProps<typeof TerminalPageBase>['renderTerminalShell'],
) {
  return render(
    <TerminalPage
      sessions={sessions}
      sessionGroups={sessionGroups}
      activeSession={activeSession}
      getSessionDebugMetrics={(sessionId) => makeDebugMetrics(activeSession?.id === sessionId)}
      onSwitchSession={vi.fn()}
      onMoveSession={vi.fn()}
      onRenameSession={vi.fn()}
      onCloseSession={vi.fn()}
      onOpenConnections={vi.fn()}
      onOpenQuickTabPicker={vi.fn()}
      onResize={vi.fn()}
      onTerminalInput={vi.fn()}
      onTerminalViewportChange={vi.fn()}
      renderDebugConsole={renderDebugConsole}
      renderQuickBar={renderQuickBar}
      renderTerminalShell={renderTerminalShell}
      quickActions={[]}
      shortcutActions={[]}
      sessionDraft=""
    />,
  );
}

describe('TerminalPage renderer scope', () => {
  beforeEach(() => {
    renderCounts.clear();
    debugSnapshotState.registrations.clear();
    debugSnapshotState.producers.clear();
    vi.useFakeTimers();
    const storageBacking = new Map<string, string>();
    const storageShim = {
      get length() {
        return storageBacking.size;
      },
      clear() {
        storageBacking.clear();
      },
      getItem(key: string) {
        return storageBacking.has(key) ? storageBacking.get(key)! : null;
      },
      key(index: number) {
        return Array.from(storageBacking.keys())[index] ?? null;
      },
      removeItem(key: string) {
        storageBacking.delete(key);
      },
      setItem(key: string, value: string) {
        storageBacking.set(key, String(value));
      },
    } as Storage;
    vi.stubGlobal('localStorage', storageShim);
    localStorage.clear();
  });

  afterEach(() => {
    cleanup();
    localStorage.clear();
    vi.runOnlyPendingTimers();
    vi.useRealTimers();
  });

  it('renders only the active renderer when split is disabled and swaps mounted body on tab switch', () => {
    const session1 = makeSession('s1');
    const session2 = makeSession('s2');
    const view = renderTerminalPage([session1, session2], session1);

    expect(screen.getByTestId('terminal-view-s1').getAttribute('data-active')).toBe('true');
    expect(screen.queryByTestId('terminal-view-s2')).toBeNull();

    view.rerender(
      <TerminalPage
        sessions={[session1, session2]}
        activeSession={session2}
        getSessionDebugMetrics={(sessionId) => makeDebugMetrics(sessionId === 's2')}
        onSwitchSession={vi.fn()}
        onMoveSession={vi.fn()}
        onRenameSession={vi.fn()}
        onCloseSession={vi.fn()}
        onOpenConnections={vi.fn()}
        onOpenQuickTabPicker={vi.fn()}
        onResize={vi.fn()}
        onTerminalInput={vi.fn()}
        onTerminalViewportChange={vi.fn()}
        renderDebugConsole={renderDebugConsole}
        renderQuickBar={renderQuickBar}
        quickActions={[]}
        shortcutActions={[]}
        sessionDraft=""
      />,
    );

    expect(screen.getByTestId('terminal-view-s2').getAttribute('data-active')).toBe('true');
    expect(screen.queryByTestId('terminal-view-s1')).toBeNull();
  });

  it('renders only split-visible renderers when split mode is enabled', () => {
    localStorage.setItem(STORAGE_KEYS.TERMINAL_LAYOUT, JSON.stringify({
      splitEnabled: true,
      splitSecondarySessionId: 's2',
      splitPaneAssignments: {
        s1: 'primary',
        s2: 'secondary',
        s3: 'secondary',
      },
    }));

    const session1 = makeSession('s1');
    const session2 = makeSession('s2');
    const session3 = makeSession('s3');

    renderTerminalPage([session1, session2, session3], session1);

    expect(screen.getByTestId('terminal-view-s1').getAttribute('data-active')).toBe('true');
    expect(screen.getByTestId('terminal-view-s1').getAttribute('data-live')).toBe('true');
    expect(screen.getByTestId('terminal-view-s2').getAttribute('data-active')).toBe('false');
    expect(screen.getByTestId('terminal-view-s2').getAttribute('data-live')).toBe('true');
    expect(screen.queryByTestId('terminal-view-s3')).toBeNull();
  });

  it('uses pane count as the single split width truth and ignores persisted skewed pane ratios', () => {
    localStorage.setItem(STORAGE_KEYS.TERMINAL_LAYOUT, JSON.stringify({
      panes: [
        { id: 'pane-1', size: 0.62, activeTabId: 'tab-s1', tabs: [{ id: 'tab-s1', sessionId: 's1' }] },
        { id: 'pane-2', size: 0.23, activeTabId: 'tab-s2', tabs: [{ id: 'tab-s2', sessionId: 's2' }] },
        { id: 'pane-3', size: 0.15, activeTabId: 'tab-s3', tabs: [{ id: 'tab-s3', sessionId: 's3' }] },
      ],
      activePaneId: 'pane-1',
    }));

    const session1 = makeSession('s1');
    const session2 = makeSession('s2');
    const session3 = makeSession('s3');

    renderTerminalPage([session1, session2, session3], session1);

    const frames = screen.getAllByTestId('pane-stage-frame');
    expect(frames).toHaveLength(3);
    expect(frames.map((frame) => frame.style.flex)).toEqual([
      '0.3333333333333333 1 0%',
      '0.3333333333333333 1 0%',
      '0.3333333333333333 1 0%',
    ]);
    const panes = screen.getAllByTestId('terminal-pane-shell');
    expect(panes).toHaveLength(3);
    expect(panes.map((pane) => pane.style.flex)).toEqual(['1 1 0%', '1 1 0%', '1 1 0%']);
    expect(panes.map((pane) => pane.style.height)).toEqual(['100%', '100%', '100%']);
  });

  it('gives the split pane strip full height so each visible renderer can measure and scroll independently', () => {
    localStorage.setItem(STORAGE_KEYS.TERMINAL_LAYOUT, JSON.stringify({
      panes: [
        { id: 'pane-1', size: 0.5, activeTabId: 'tab-s1', tabs: [{ id: 'tab-s1', sessionId: 's1' }] },
        { id: 'pane-2', size: 0.5, activeTabId: 'tab-s2', tabs: [{ id: 'tab-s2', sessionId: 's2' }] },
      ],
      activePaneId: 'pane-1',
    }));
    const session1 = makeSession('s1');
    const session2 = makeSession('s2');

    renderTerminalPage([session1, session2], session1);

    expect(screen.getByTestId('terminal-view-s1').getAttribute('data-live')).toBe('true');
    expect(screen.getByTestId('terminal-view-s2').getAttribute('data-live')).toBe('true');
    expect(screen.getAllByTestId('terminal-pane-shell').map((pane) => pane.style.height)).toEqual(['100%', '100%']);
  });

  it('uses debug overlay only for overlay observability while line numbers stay independently controlled', () => {
    const session1 = makeSession('s1');
    const session2 = makeSession('s2');
    const view = renderTerminalPage([session1, session2], session1);

    const tools = openTerminalTools();
    fireEvent.click(tools.getByRole('button', { name: '状态' }));
    expect(screen.getByText('渲染')).not.toBeNull();
    expect(screen.getByText('follow')).not.toBeNull();
    expect(screen.getByTestId('terminal-debug-active-flag').textContent).toBe('connected / waiting · A');
    expect(screen.getByTestId('terminal-view-s1').getAttribute('data-show-line-numbers')).toBe('false');

    view.rerender(
      <TerminalPage
        sessions={[session1, session2]}
        activeSession={session2}
        getSessionDebugMetrics={(sessionId) => makeDebugMetrics(sessionId === 's2')}
        onSwitchSession={vi.fn()}
        onMoveSession={vi.fn()}
        onRenameSession={vi.fn()}
        onCloseSession={vi.fn()}
        onOpenConnections={vi.fn()}
        onOpenQuickTabPicker={vi.fn()}
        onResize={vi.fn()}
        onTerminalInput={vi.fn()}
        onTerminalViewportChange={vi.fn()}
        renderDebugConsole={renderDebugConsole}
        renderQuickBar={renderQuickBar}
        quickActions={[]}
        shortcutActions={[]}
        sessionDraft=""
      />,
    );

    expect(screen.getByText('reading')).not.toBeNull();
    expect(screen.getByTestId('terminal-debug-active-flag').textContent).toBe('connected / waiting · A');
    expect(screen.getByTestId('terminal-view-s2').getAttribute('data-show-line-numbers')).toBe('false');
  });

  it('toggles debug overlay off and on from the 状态 quickbar button without changing line numbers', () => {
    const session1 = makeSession('s1');
    renderTerminalPage([session1], session1);

    expect(screen.queryByText('渲染')).toBeNull();
    expect(screen.getByTestId('terminal-view-s1').getAttribute('data-show-line-numbers')).toBe('false');

    const tools = openTerminalTools();
    fireEvent.click(tools.getByRole('button', { name: '状态' }));

    expect(screen.getByText('渲染')).not.toBeNull();
    expect(screen.getByTestId('terminal-view-s1').getAttribute('data-show-line-numbers')).toBe('false');

    fireEvent.click(tools.getByRole('button', { name: '状态' }));

    expect(screen.queryByText('渲染')).toBeNull();
    expect(screen.getByTestId('terminal-view-s1').getAttribute('data-show-line-numbers')).toBe('false');
  });

  it('shows per-visible-pane performance metrics in split debug overlay', () => {
    localStorage.setItem(STORAGE_KEYS.TERMINAL_LAYOUT, JSON.stringify({
      panes: [
        { id: 'pane-1', size: 0.25, activeTabId: 'tab-s1', tabs: [{ id: 'tab-s1', sessionId: 's1' }] },
        { id: 'pane-2', size: 0.25, activeTabId: 'tab-s2', tabs: [{ id: 'tab-s2', sessionId: 's2' }] },
        { id: 'pane-3', size: 0.25, activeTabId: 'tab-s3', tabs: [{ id: 'tab-s3', sessionId: 's3' }] },
        { id: 'pane-4', size: 0.25, activeTabId: 'tab-s4', tabs: [{ id: 'tab-s4', sessionId: 's4' }] },
      ],
      activePaneId: 'pane-1',
    }));

    const sessions = ['s1', 's2', 's3', 's4'].map(makeSession);
    render(
      <TerminalPage
        sessions={sessions}
        activeSession={sessions[0]}
        getSessionDebugMetrics={(sessionId) => ({
          ...makeDebugMetrics(sessionId === 's1'),
          downlinkBps: sessionId === 's3' ? 4096 : 1024,
          renderHz: sessionId === 's2' ? 7.5 : 15,
          pullHz: sessionId === 's4' ? 2.5 : 10,
          transportBufferedBytes: sessionId === 's4' ? 256 * 1024 : 0,
          transportBackpressured: sessionId === 's4',
          lastRenderCommitAt: 1000,
        })}
        onSwitchSession={vi.fn()}
        onMoveSession={vi.fn()}
        onRenameSession={vi.fn()}
        onCloseSession={vi.fn()}
        onOpenConnections={vi.fn()}
        onOpenQuickTabPicker={vi.fn()}
        onResize={vi.fn()}
        onTerminalInput={vi.fn()}
        onTerminalViewportChange={vi.fn()}
        renderDebugConsole={renderDebugConsole}
        renderQuickBar={renderQuickBar}
        quickActions={[]}
        shortcutActions={[]}
        sessionDraft=""
      />,
    );

    clickTerminalTool('状态');

    expect(screen.getByText('窗格')).not.toBeNull();
    expect(screen.getByText('x4')).not.toBeNull();
    expect(screen.queryByTestId('terminal-debug-pane-metrics')).toBeNull();
    expect(screen.queryByTestId('terminal-debug-pane-metric-s1')).toBeNull();
    expect(screen.queryByTestId('terminal-debug-pane-metric-s2')).toBeNull();
    expect(screen.queryByTestId('terminal-debug-pane-metric-s3')).toBeNull();
    expect(screen.queryByTestId('terminal-debug-pane-metric-s4')).toBeNull();
  });

  it('toggles absolute line numbers independently from the 行号 quickbar button', () => {
    const session1 = makeSession('s1');
    renderTerminalPage([session1], session1);

    expect(screen.queryByText('渲染')).toBeNull();
    expect(screen.getByTestId('terminal-view-s1').getAttribute('data-show-line-numbers')).toBe('false');

    const tools = openTerminalTools();
    fireEvent.click(tools.getByRole('button', { name: '行号' }));
    expect(screen.getByTestId('terminal-view-s1').getAttribute('data-show-line-numbers')).toBe('true');
    expect(screen.queryByText('渲染')).toBeNull();

    fireEvent.click(tools.getByRole('button', { name: '行号' }));
    expect(screen.getByTestId('terminal-view-s1').getAttribute('data-show-line-numbers')).toBe('false');
  });

  it('does not repeat live session notifications when the visible pane id set is unchanged', () => {
    const session1 = makeSession('s1');
    const session2 = makeSession('s2');
    const onLiveSessionIdsChange = vi.fn();

    const view = render(
      <TerminalPage
        sessions={[session1, session2]}
        activeSession={session1}
        getSessionDebugMetrics={(sessionId) => makeDebugMetrics(sessionId === 's1')}
        onSwitchSession={vi.fn()}
        onMoveSession={vi.fn()}
        onRenameSession={vi.fn()}
        onCloseSession={vi.fn()}
        onOpenConnections={vi.fn()}
        onOpenQuickTabPicker={vi.fn()}
        onResize={vi.fn()}
        onTerminalInput={vi.fn()}
        onTerminalViewportChange={vi.fn()}
        onLiveSessionIdsChange={onLiveSessionIdsChange}
        quickActions={[]}
        shortcutActions={[]}
        sessionDraft=""
      />,
    );

    expect(onLiveSessionIdsChange).toHaveBeenCalledTimes(1);
    expect(onLiveSessionIdsChange).toHaveBeenLastCalledWith(['s1']);

    view.rerender(
      <TerminalPage
        sessions={[
          session1,
          {
            ...session2,
            state: 'reconnecting',
            lastError: 'probe timeout',
          },
        ]}
        activeSession={session1}
        getSessionDebugMetrics={(sessionId) => makeDebugMetrics(sessionId === 's1')}
        onSwitchSession={vi.fn()}
        onMoveSession={vi.fn()}
        onRenameSession={vi.fn()}
        onCloseSession={vi.fn()}
        onOpenConnections={vi.fn()}
        onOpenQuickTabPicker={vi.fn()}
        onResize={vi.fn()}
        onTerminalInput={vi.fn()}
        onTerminalViewportChange={vi.fn()}
        onLiveSessionIdsChange={onLiveSessionIdsChange}
        quickActions={[]}
        shortcutActions={[]}
        sessionDraft=""
      />,
    );

    expect(onLiveSessionIdsChange).toHaveBeenCalledTimes(1);
  });

  it('switches live session notifications to the new active tab in non-split mode without keeping the previous tab live', () => {
    const session1 = makeSession('s1');
    const session2 = makeSession('s2');
    const onLiveSessionIdsChange = vi.fn();

    const view = render(
      <TerminalPage
        sessions={[session1, session2]}
        activeSession={session1}
        getSessionDebugMetrics={(sessionId) => makeDebugMetrics(sessionId === 's1')}
        onSwitchSession={vi.fn()}
        onMoveSession={vi.fn()}
        onRenameSession={vi.fn()}
        onCloseSession={vi.fn()}
        onOpenConnections={vi.fn()}
        onOpenQuickTabPicker={vi.fn()}
        onResize={vi.fn()}
        onTerminalInput={vi.fn()}
        onTerminalViewportChange={vi.fn()}
        onLiveSessionIdsChange={onLiveSessionIdsChange}
        quickActions={[]}
        shortcutActions={[]}
        sessionDraft=""
      />,
    );

    expect(onLiveSessionIdsChange).toHaveBeenCalledTimes(1);
    expect(onLiveSessionIdsChange).toHaveBeenLastCalledWith(['s1']);

    view.rerender(
      <TerminalPage
        sessions={[session1, session2]}
        activeSession={session2}
        getSessionDebugMetrics={(sessionId) => makeDebugMetrics(sessionId === 's2')}
        onSwitchSession={vi.fn()}
        onMoveSession={vi.fn()}
        onRenameSession={vi.fn()}
        onCloseSession={vi.fn()}
        onOpenConnections={vi.fn()}
        onOpenQuickTabPicker={vi.fn()}
        onResize={vi.fn()}
        onTerminalInput={vi.fn()}
        onTerminalViewportChange={vi.fn()}
        onLiveSessionIdsChange={onLiveSessionIdsChange}
        quickActions={[]}
        shortcutActions={[]}
        sessionDraft=""
      />,
    );

    expect(onLiveSessionIdsChange).toHaveBeenCalledTimes(2);
    expect(onLiveSessionIdsChange).toHaveBeenLastCalledWith(['s2']);
    expect(onLiveSessionIdsChange).not.toHaveBeenLastCalledWith(['s1', 's2']);
  });

  it('clears live session notifications on unmount so SessionContext does not keep refreshing stale panes', () => {
    const session1 = makeSession('s1');
    const onLiveSessionIdsChange = vi.fn();

    const view = render(
      <TerminalPage
        sessions={[session1]}
        activeSession={session1}
        getSessionDebugMetrics={(sessionId) => makeDebugMetrics(sessionId === 's1')}
        onSwitchSession={vi.fn()}
        onMoveSession={vi.fn()}
        onRenameSession={vi.fn()}
        onCloseSession={vi.fn()}
        onOpenConnections={vi.fn()}
        onOpenQuickTabPicker={vi.fn()}
        onResize={vi.fn()}
        onTerminalInput={vi.fn()}
        onTerminalViewportChange={vi.fn()}
        onLiveSessionIdsChange={onLiveSessionIdsChange}
        quickActions={[]}
        shortcutActions={[]}
        sessionDraft=""
      />,
    );

    expect(onLiveSessionIdsChange).toHaveBeenCalledWith(['s1']);

    view.unmount();

    expect(onLiveSessionIdsChange).toHaveBeenLastCalledWith([]);
  });

  it('keeps an empty split pane visible and opens the scoped session picker when tapped', () => {
    localStorage.setItem(STORAGE_KEYS.TERMINAL_LAYOUT, JSON.stringify({
      panes: [
        { id: 'pane-1', size: 0.5, activeTabId: 'tab-s1', tabs: [{ id: 'tab-s1', sessionId: 's1' }] },
        { id: 'pane-2', size: 0.5, activeTabId: '', tabs: [] },
      ],
      activePaneId: 'pane-1',
    }));
    const session1 = makeSession('s1');
    const onOpenQuickTabPicker = vi.fn();

    render(
      <TerminalPage
        sessions={[session1]}
        activeSession={session1}
        getSessionDebugMetrics={(sessionId) => makeDebugMetrics(sessionId === 's1')}
        onSwitchSession={vi.fn()}
        onMoveSession={vi.fn()}
        onRenameSession={vi.fn()}
        onCloseSession={vi.fn()}
        onOpenConnections={vi.fn()}
        onOpenQuickTabPicker={onOpenQuickTabPicker}
        onResize={vi.fn()}
        onTerminalInput={vi.fn()}
        onTerminalViewportChange={vi.fn()}
        quickActions={[]}
        shortcutActions={[]}
        sessionDraft=""
      />,
    );

    fireEvent.click(screen.getByTestId('terminal-empty-pane-pane-2'));

    expect(onOpenQuickTabPicker).toHaveBeenCalledWith('pane-2', undefined, undefined);
    expect(screen.getByTestId('terminal-view-s1').getAttribute('data-live')).toBe('true');
    expect(screen.getByTestId('terminal-view-s1').getAttribute('data-active')).toBe('false');
  });

  it('does not reregister terminal-page snapshot source when keyboardInset changes', async () => {
    const originalVirtualKeyboard = (navigator as Navigator & { virtualKeyboard?: unknown }).virtualKeyboard;
    const geometryListeners = new Set<() => void>();
    const virtualKeyboard = {
      overlaysContent: false,
      boundingRect: { height: 0 },
      addEventListener: vi.fn((event: string, listener: () => void) => {
        if (event === 'geometrychange') {
          geometryListeners.add(listener);
        }
      }),
      removeEventListener: vi.fn((event: string, listener: () => void) => {
        if (event === 'geometrychange') {
          geometryListeners.delete(listener);
        }
      }),
    };
    Object.defineProperty(navigator, 'virtualKeyboard', {
      configurable: true,
      value: virtualKeyboard,
    });

    const session1 = makeSession('s1');
    renderTerminalPage([session1], session1);

    expect(readDebugSnapshotRegistrationCount('terminal-page')).toBe(1);

    await act(async () => {
      virtualKeyboard.boundingRect.height = 240;
      for (const listener of geometryListeners) {
        listener();
      }
      await Promise.resolve();
    });

    expect(readDebugSnapshotRegistrationCount('terminal-page')).toBe(1);

    const producer = debugSnapshotState.producers.get('terminal-page');
    expect(producer).toBeTypeOf('function');
    expect(producer?.()).toMatchObject({
      keyboardInset: 240,
    });

    await act(async () => {
      for (let i = 0; i < 50; i += 1) {
        virtualKeyboard.boundingRect.height = 200 + (i % 5) * 30;
        for (const listener of geometryListeners) {
          listener();
        }
      }
      await Promise.resolve();
    });

    expect(readDebugSnapshotRegistrationCount('terminal-page')).toBe(1);

    Object.defineProperty(navigator, 'virtualKeyboard', {
      configurable: true,
      value: originalVirtualKeyboard,
    });
  });

  it('does not set overlaysContent or wipe Harmony keyboardInset when navigator.virtualKeyboard emits 0', async () => {
    const originalVirtualKeyboard = (navigator as Navigator & { virtualKeyboard?: unknown }).virtualKeyboard;
    const prevBridge = (window as any).ZTermHarmonyKeyboard;
    const prevInset = (window as any).__ZTERM_HARMONY_KEYBOARD_INSET_PX;
    const geometryListeners = new Set<() => void>();
    const virtualKeyboard = {
      overlaysContent: false,
      boundingRect: { height: 0 },
      addEventListener: vi.fn((event: string, listener: () => void) => {
        if (event === 'geometrychange') {
          geometryListeners.add(listener);
        }
      }),
      removeEventListener: vi.fn((event: string, listener: () => void) => {
        if (event === 'geometrychange') {
          geometryListeners.delete(listener);
        }
      }),
    };
    Object.defineProperty(navigator, 'virtualKeyboard', {
      configurable: true,
      value: virtualKeyboard,
    });
    (window as any).ZTermHarmonyKeyboard = { show: vi.fn(), hide: vi.fn(), showRemoteIme: vi.fn() };
    (window as any).__ZTERM_HARMONY_KEYBOARD_INSET_PX = 320;

    try {
      const session1 = makeSession('s1');
      renderTerminalPage([session1], session1);

      expect(virtualKeyboard.overlaysContent).toBe(false);

      await act(async () => {
        virtualKeyboard.boundingRect.height = 0;
        for (const listener of geometryListeners) {
          listener();
        }
        await Promise.resolve();
      });

      const producer = debugSnapshotState.producers.get('terminal-page');
      expect(producer).toBeTypeOf('function');
      expect(producer?.()).toMatchObject({
        keyboardInset: 320,
      });
    } finally {
      Object.defineProperty(navigator, 'virtualKeyboard', {
        configurable: true,
        value: originalVirtualKeyboard,
      });
      (window as any).ZTermHarmonyKeyboard = prevBridge;
      (window as any).__ZTERM_HARMONY_KEYBOARD_INSET_PX = prevInset;
    }
  });

  it('keeps portrait orientation when HarmonyOS RESIZE_CONTENT shrinks innerHeight below innerWidth during IME', async () => {
    const prevInnerWidth = window.innerWidth;
    const prevInnerHeight = window.innerHeight;
    const prevClientHeight = Object.getOwnPropertyDescriptor(document.documentElement, 'clientHeight');
    const prevClientWidth = Object.getOwnPropertyDescriptor(document.documentElement, 'clientWidth');
    const prevVisualViewport = window.visualViewport;
    const prevBridge = (window as any).ZTermHarmonyKeyboard;
    const prevInset = (window as any).__ZTERM_HARMONY_KEYBOARD_INSET_PX;

    let currentHeight = 667;
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 394 });
    Object.defineProperty(window, 'innerHeight', { configurable: true, get: () => currentHeight });
    Object.defineProperty(document.documentElement, 'clientWidth', { configurable: true, value: 394 });
    Object.defineProperty(document.documentElement, 'clientHeight', { configurable: true, get: () => currentHeight });
    Object.defineProperty(window, 'visualViewport', {
      configurable: true,
      value: {
        width: 394,
        get height() { return currentHeight; },
        offsetTop: 0,
        offsetLeft: 0,
        scale: 1,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      },
    });
    (window as any).ZTermHarmonyKeyboard = { show: vi.fn(), hide: vi.fn(), showRemoteIme: vi.fn() };
    (window as any).__ZTERM_HARMONY_KEYBOARD_INSET_PX = 0;

    try {
      const session1 = makeSession('s1');
      let capturedStageLandscape: boolean | undefined;
      renderTerminalPage([session1], session1, [], (props) => {
        capturedStageLandscape = props.stage.landscape;
        return renderTerminalShellUi(props);
      });
      const producer = debugSnapshotState.producers.get('terminal-page');
      expect(producer).toBeTypeOf('function');
      expect(capturedStageLandscape).toBe(false);

      // HarmonyOS RESIZE_CONTENT shrinks height from 667 -> 387 (width 394 > height 387).
      act(() => {
        currentHeight = 387;
        (window as any).__ZTERM_HARMONY_KEYBOARD_INSET_PX = 280;
        window.dispatchEvent(new Event('resize'));
        vi.advanceTimersByTime(32);
      });

      expect(producer?.()).toMatchObject({
        keyboardInset: 280,
      });
      expect(capturedStageLandscape).toBe(false);
    } finally {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: prevInnerWidth });
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: prevInnerHeight });
      if (prevClientWidth) {
        Object.defineProperty(document.documentElement, 'clientWidth', prevClientWidth);
      }
      if (prevClientHeight) {
        Object.defineProperty(document.documentElement, 'clientHeight', prevClientHeight);
      }
      Object.defineProperty(window, 'visualViewport', { configurable: true, value: prevVisualViewport });
      (window as any).ZTermHarmonyKeyboard = prevBridge;
      (window as any).__ZTERM_HARMONY_KEYBOARD_INSET_PX = prevInset;
    }
  });
});
