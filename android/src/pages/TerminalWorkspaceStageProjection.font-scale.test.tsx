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

  it('dismisses screenshot menu on stopPropagation pointerdown, scroll, resize, pane switch, and tab hide while keeping inside clicks and trigger toggle working', () => {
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
      tabs: [{ id: 't2', title: 'Antigravity', content: { kind: 'stream' as const, connectionRef: 'ctrl-1', targetRef: 'app-window:2:2', title: 'Antigravity', ownerName: 'Antigravity' } }],
    };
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
    const onUploadScreenshotToFileHub = vi.fn().mockResolvedValue({ ok: true, message: 'ok' });
    const onOpenFileHubForPane = vi.fn();

    function MenuHarness({
      activePaneId = p1.id,
      workspaceTabHidden = false,
    }: {
      readonly activePaneId?: string;
      readonly workspaceTabHidden?: boolean;
    }) {
      const workspace: AndroidWorkspaceState = {
        id: 'ws-menu',
        name: 'Menu Workspace',
        activePaneId,
        quadLayout: 'top',
        panes: [p1, p2],
        splitTree: { type: 'leaf', id: 'leaf-1', paneId: p1.id },
      } as unknown as AndroidWorkspaceState;
      const projection = useTerminalWorkspaceStageProjection({
        workspace,
        workspaceId: 'ws-menu',
        workspaceTabHidden,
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
        onUploadScreenshotToFileHub,
        onOpenFileHubForPane,
      });
      return (
        <div>
          <div data-testid="scroll-container" />
          <div
            data-testid="stop-prop-sibling"
            onPointerDown={(event) => event.stopPropagation()}
          />
          {projection.stageEntries.map((entry) => (
            <div key={entry.pane.id} data-testid={`slot-${entry.pane.id}`}>
              {entry.actions}
              {entry.content}
            </div>
          ))}
          {projection.screenshotToastNode}
        </div>
      );
    }

    const { rerender } = render(<MenuHarness />);
    const railTrigger = screen.getByTestId('pane-rail-screenshot-pane-rail');

    // Open menu and dismiss via pointerdown on a stopPropagation() sibling (e.g. rail tile or pane header).
    fireEvent.click(railTrigger);
    expect(screen.getByTestId('pane-screenshot-menu')).toBeTruthy();
    fireEvent.pointerDown(screen.getByTestId('stop-prop-sibling'));
    expect(screen.queryByTestId('pane-screenshot-menu')).toBeNull();

    // Dismiss via pointerdown on main pane header (real stopPropagation() element).
    fireEvent.click(railTrigger);
    expect(screen.getByTestId('pane-screenshot-menu')).toBeTruthy();
    fireEvent.pointerDown(screen.getByTestId('pane-header-pane-main'));
    expect(screen.queryByTestId('pane-screenshot-menu')).toBeNull();

    // Inside pointerdown must NOT dismiss before onClick runs.
    fireEvent.click(railTrigger);
    const openHubBtn = screen.getByTestId('pane-screenshot-action-open-hub');
    fireEvent.pointerDown(openHubBtn);
    expect(screen.getByTestId('pane-screenshot-menu')).toBeTruthy();
    fireEvent.click(openHubBtn);
    expect(onOpenFileHubForPane).toHaveBeenCalledWith('pane-rail');
    expect(screen.queryByTestId('pane-screenshot-menu')).toBeNull();

    // Re-tapping the camera trigger (pointerDown + click) must toggle closed cleanly.
    fireEvent.click(railTrigger);
    expect(screen.getByTestId('pane-screenshot-menu')).toBeTruthy();
    fireEvent.pointerDown(railTrigger);
    expect(screen.getByTestId('pane-screenshot-menu')).toBeTruthy();
    fireEvent.click(railTrigger);
    expect(screen.queryByTestId('pane-screenshot-menu')).toBeNull();

    // Scroll inside menu stays open; scroll outside dismisses.
    fireEvent.click(railTrigger);
    fireEvent.scroll(screen.getByTestId('pane-screenshot-menu'));
    expect(screen.getByTestId('pane-screenshot-menu')).toBeTruthy();
    fireEvent.scroll(screen.getByTestId('scroll-container'));
    expect(screen.queryByTestId('pane-screenshot-menu')).toBeNull();

    // Window resize dismisses.
    fireEvent.click(railTrigger);
    expect(screen.getByTestId('pane-screenshot-menu')).toBeTruthy();
    fireEvent.resize(window);
    expect(screen.queryByTestId('pane-screenshot-menu')).toBeNull();

    // Switching active pane dismisses.
    fireEvent.click(railTrigger);
    expect(screen.getByTestId('pane-screenshot-menu')).toBeTruthy();
    rerender(<MenuHarness activePaneId={p2.id} />);
    expect(screen.queryByTestId('pane-screenshot-menu')).toBeNull();

    // Hiding workspace tab dismisses.
    fireEvent.click(railTrigger);
    expect(screen.getByTestId('pane-screenshot-menu')).toBeTruthy();
    rerender(<MenuHarness activePaneId={p2.id} workspaceTabHidden />);
    expect(screen.queryByTestId('pane-screenshot-menu')).toBeNull();
  });

  it('dismisses pane more menu on stopPropagation pointerdown while keeping inside clicks and trigger toggle working', () => {
    render(
      <div>
        <div
          data-testid="stop-prop-sibling"
          onPointerDown={(event) => event.stopPropagation()}
        />
        <Harness sendStageControl={vi.fn()} />
      </div>,
    );
    const moreTrigger = screen.getByTestId('pane-more-pane-stream-1');

    fireEvent.click(moreTrigger);
    const menu = screen.getByTestId('pane-more-menu-pane-stream-1');
    expect(menu).toBeTruthy();

    // Inside pointerdown stays open.
    fireEvent.pointerDown(menu);
    expect(screen.getByTestId('pane-more-menu-pane-stream-1')).toBeTruthy();

    // Trigger pointerdown stays open so click toggles closed cleanly.
    fireEvent.pointerDown(moreTrigger);
    expect(screen.getByTestId('pane-more-menu-pane-stream-1')).toBeTruthy();
    fireEvent.click(moreTrigger);
    expect(screen.queryByTestId('pane-more-menu-pane-stream-1')).toBeNull();

    // Outside pointerdown on a stopPropagation() sibling dismisses.
    fireEvent.click(moreTrigger);
    expect(screen.getByTestId('pane-more-menu-pane-stream-1')).toBeTruthy();
    fireEvent.pointerDown(screen.getByTestId('stop-prop-sibling'));
    expect(screen.queryByTestId('pane-more-menu-pane-stream-1')).toBeNull();
  });
});
