// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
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
});
