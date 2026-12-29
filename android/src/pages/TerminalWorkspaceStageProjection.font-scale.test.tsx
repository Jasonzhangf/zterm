// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AndroidWorkspaceState, Session } from '../lib/types';
import { useTerminalWorkspaceStageProjection } from './TerminalWorkspaceStageProjection';

function Harness({
  sendStageControl,
}: {
  readonly sendStageControl: ReturnType<typeof vi.fn>;
}) {
  const pane = {
    id: 'pane-stream-1',
    size: 1,
    activeTabId: 'tab-1',
    tabs: [
      {
        id: 'tab-1',
        title: 'Editor',
        content: {
          kind: 'stream' as const,
          connectionRef: 'ctrl-1',
          targetRef: 'app-window:123:456',
          title: 'Editor',
          ownerName: 'Editor',
        },
      },
    ],
  };
  const workspace: AndroidWorkspaceState = {
    id: 'ws-1',
    name: 'Test Workspace',
    activePaneId: pane.id,
    panes: [pane],
    splitTree: { type: 'leaf', id: 'leaf-1', paneId: pane.id },
  } as unknown as AndroidWorkspaceState;
  const ctrlSession = {
    id: 'ctrl-1',
    hostId: 'h1',
    connectionName: 'Mac Studio',
    bridgeHost: '100.66.1.82',
    bridgePort: 3333,
    sessionName: 'ctl',
    title: 'ctl',
    ws: null,
    state: 'connected',
    hasUnread: false,
    createdAt: 1,
  } as unknown as Session;

  const projection = useTerminalWorkspaceStageProjection({
    workspace,
    workspaceId: 'ws-1',
    workspaceLayout: workspace,
    workspaceControls: [ctrlSession],
    workspaceHosts: [],
    visiblePaneEntries: [{ pane: pane as never, paneIndex: 0, session: null }],
    splitVisible: true,
    viewportWidth: 1280,
    viewportHeight: 800,
    currentMaxSplitCount: 4,
    sessions: [ctrlSession],
    activeSessionId: 'ctrl-1',
    pendingStreamLaunchIntent: null,
    sharedRemoteWindowSlotProps: {
      activeSessionId: 'ctrl-1',
      sendStageControl,
    } as never,
    onRequestRemoteWindowStreamStart: vi.fn(),
    onSwitchSession: vi.fn(),
    splitPane: vi.fn(),
    setActivePane: vi.fn(),
    handleRemoteWindowInputContextChange: vi.fn(),
    handleRemoteWindowOverlayOpenStateChange: vi.fn(),
    handleRemoteWindowBodySubscriptionSuppressedChange: vi.fn(),
    reportStreamSurface: vi.fn(),
  });

  return <div>{projection.stageEntries.map((entry) => <div key={entry.pane.id}>{entry.actions}</div>)}</div>;
}

describe('TerminalWorkspaceStageProjection pane more menu font-size tiers and custom pixel resolution', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  afterEach(() => {
    cleanup();
  });

  it('dispatches font-size tier change, validates custom W×H, applies valid custom dims, and triggers stage relayout', () => {
    const sendStageControl = vi.fn();
    render(<Harness sendStageControl={sendStageControl} />);

    fireEvent.click(screen.getByTestId('pane-more-pane-stream-1'));
    expect(screen.getByTestId('pane-more-font-section-pane-stream-1')).toBeTruthy();

    fireEvent.click(screen.getByTestId('pane-more-font-tier-pane-stream-1-large'));
    expect(sendStageControl).toHaveBeenLastCalledWith(
      'ctrl-1',
      'remote-window-stage-font-scale-request',
      expect.objectContaining({
        tier: 'large',
        tiers: expect.objectContaining({
          large: expect.objectContaining({ width: 540, height: 600 }),
        }),
      }),
    );

    const callsBeforeInvalid = sendStageControl.mock.calls.length;
    fireEvent.change(screen.getByTestId('pane-more-font-width-pane-stream-1'), { target: { value: '120' } });
    fireEvent.change(screen.getByTestId('pane-more-font-height-pane-stream-1'), { target: { value: '120' } });
    fireEvent.click(screen.getByTestId('pane-more-font-apply-pane-stream-1'));
    expect(screen.getByRole('alert')).toBeTruthy();
    expect(sendStageControl.mock.calls.length).toBe(callsBeforeInvalid);

    fireEvent.change(screen.getByTestId('pane-more-font-width-pane-stream-1'), { target: { value: '640' } });
    fireEvent.change(screen.getByTestId('pane-more-font-height-pane-stream-1'), { target: { value: '760' } });
    fireEvent.click(screen.getByTestId('pane-more-font-apply-pane-stream-1'));
    expect(sendStageControl).toHaveBeenLastCalledWith(
      'ctrl-1',
      'remote-window-stage-font-scale-request',
      expect.objectContaining({
        tier: 'large',
        tiers: expect.objectContaining({
          large: { width: 640, height: 760 },
        }),
      }),
    );
    expect(screen.queryByTestId('pane-more-menu-pane-stream-1')).toBeNull();

    fireEvent.click(screen.getByTestId('pane-more-pane-stream-1'));
    fireEvent.click(screen.getByTestId('pane-more-stage-relayout-pane-stream-1'));
    expect(sendStageControl).toHaveBeenLastCalledWith(
      'ctrl-1',
      'remote-window-stage-relayout-request',
      expect.objectContaining({ requestId: expect.any(String) }),
    );
  });

  it('places pane action controls inside a non-overlapping flat header above pane content', () => {
    render(<Harness sendStageControl={vi.fn()} />);
    const header = screen.getByTestId('pane-header-pane-stream-1');
    expect(header.className).toContain('workspace-pane-header');
    expect(header.contains(screen.getByTestId('pane-screenshot-pane-stream-1'))).toBe(true);
    expect(header.contains(screen.getByTestId('pane-more-pane-stream-1'))).toBe(true);

    const workspaceCss = readFileSync('src/pages/workspace.css', 'utf8');
    expect(workspaceCss).toMatch(/\.workspace-pane\s*\{[^}]*flex:\s*1\s+1\s+0%/);
    expect(workspaceCss).toMatch(/\.workspace-pane-header\s+\.workspace-pane-actions[\s\S]*?position:\s*static/);
  });

  it('uses a slim non-overlapping rail header without the full more menu on preview rail tiles', () => {
    const p1 = {
      id: 'pane-main',
      size: 0.5,
      activeTabId: 't1',
      tabs: [{ id: 't1', title: 'Doubao', content: { kind: 'stream' as const, connectionRef: 'ctrl-1', targetRef: 'app-window:1:1', title: 'Doubao', ownerName: 'Doubao' } }],
    };
    const p2 = {
      id: 'pane-rail',
      size: 0.5,
      activeTabId: 't2',
      tabs: [{ id: 't2', title: 'Chrome', content: { kind: 'stream' as const, connectionRef: 'ctrl-1', targetRef: 'app-window:2:2', title: 'Chrome', ownerName: 'Chrome' } }],
    };
    const workspace: AndroidWorkspaceState = {
      id: 'ws-rail',
      name: 'Rail Workspace',
      activePaneId: p1.id,
      quadLayout: 'top',
      panes: [p1, p2],
      splitTree: { type: 'leaf', id: 'leaf-1', paneId: p1.id },
    } as unknown as AndroidWorkspaceState;
    const ctrlSession = {
      id: 'ctrl-1',
      hostId: 'h1',
      connectionName: 'Mac Studio',
      bridgeHost: '100.66.1.82',
      bridgePort: 3333,
      sessionName: 'ctl',
      title: 'ctl',
      ws: null,
      state: 'connected',
      hasUnread: false,
      createdAt: 1,
    } as unknown as Session;

    function RailHarness() {
      const projection = useTerminalWorkspaceStageProjection({
        workspace,
        workspaceId: 'ws-rail',
        workspaceLayout: workspace,
        workspaceControls: [ctrlSession],
        workspaceHosts: [],
        visiblePaneEntries: [
          { pane: p1 as never, paneIndex: 0, session: null },
          { pane: p2 as never, paneIndex: 1, session: null },
        ],
        splitVisible: true,
        viewportWidth: 390,
        viewportHeight: 844,
        currentMaxSplitCount: 4,
        sessions: [ctrlSession],
        activeSessionId: 'ctrl-1',
        pendingStreamLaunchIntent: null,
        sharedRemoteWindowSlotProps: { activeSessionId: 'ctrl-1', sendStageControl: vi.fn() } as never,
        onRequestRemoteWindowStreamStart: vi.fn(),
        onSwitchSession: vi.fn(),
        splitPane: vi.fn(),
        setActivePane: vi.fn(),
        handleRemoteWindowInputContextChange: vi.fn(),
        handleRemoteWindowOverlayOpenStateChange: vi.fn(),
        handleRemoteWindowBodySubscriptionSuppressedChange: vi.fn(),
        reportStreamSurface: vi.fn(),
      });
      return (
        <div>
          {projection.stageEntries.map((entry) => (
            <div key={entry.pane.id} data-testid={`slot-${entry.pane.id}`}>
              {entry.actions}
              {entry.content}
            </div>
          ))}
        </div>
      );
    }

    render(<RailHarness />);
    const mainHeader = screen.getByTestId('pane-header-pane-main');
    expect(mainHeader.contains(screen.getByTestId('pane-more-pane-main'))).toBe(true);
    const mainSlot = screen.getByTestId('slot-pane-main');
    expect(mainSlot.firstElementChild).toBe(mainHeader);

    const railHeader = screen.getByTestId('pane-rail-header-pane-rail');
    expect(railHeader.contains(screen.getByTestId('pane-rail-screenshot-pane-rail'))).toBe(true);
    expect(screen.queryByTestId('pane-more-pane-rail')).toBeNull();
    const railSlot = screen.getByTestId('slot-pane-rail');
    expect(railSlot.firstElementChild).toBe(railHeader);
  });
});
