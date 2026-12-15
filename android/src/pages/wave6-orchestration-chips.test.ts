import { describe, expect, it } from 'vitest';
import {
  CONNECTIONS_STREAM_CATALOG_POST_LOAD_CHIPS,
  CONNECTIONS_STREAM_MACHINE_ACTIVATION_CHIPS,
  CONNECTIONS_WORKSPACE_PICKER_BACK_CHIPS,
  CONNECTIONS_WORKSPACE_PICKER_CONTENT_CHIPS,
  CONNECTIONS_WORKSPACE_TARGET_ADMISSION_CHIPS,
} from './connections-page-chips';
import {
  TERMINAL_PANE_ATTACH_CHIPS,
  TERMINAL_PANE_CLOSE_CHIPS,
  TERMINAL_TAB_SWIPE_CHIPS,
} from './terminal-page-chips';
import {
  MUX_CHANNEL_CLOSE_CHIPS,
  MUX_CHANNEL_CONTROL_STATUS_CHIPS,
  TARGET_MUX_CHANNEL_FAILURE_CHIPS,
  TARGET_SOCKET_FAILURE_ROUTE_CHIPS,
} from '../contexts/session-transport-failure-chips';
import {
  BUFFER_HEAD_PULL_PLAN_CHIPS,
  BUFFER_POST_APPLY_FOLLOWUP_CHIPS,
  BUFFER_PULL_SUPPRESSION_GATE_CHIPS,
  BUFFER_SYNC_EPOCH_GATE_CHIPS,
} from '../contexts/session-buffer-sync-chips';
import { createSessionBufferState } from '../lib/terminal-buffer';
import { reconcileWorkspaceSplitTree } from '../lib/workspace-split-tree';
import type { Host, Session } from '../lib/types';

describe('Wave 6 Android orchestration compile-time CompositeChip circuits', () => {
  it('compiles all 16 orchestration CompositeChips with deterministic linear SESE topologies', () => {
    const circuits = [
      CONNECTIONS_STREAM_MACHINE_ACTIVATION_CHIPS,
      CONNECTIONS_STREAM_CATALOG_POST_LOAD_CHIPS,
      CONNECTIONS_WORKSPACE_PICKER_BACK_CHIPS,
      CONNECTIONS_WORKSPACE_PICKER_CONTENT_CHIPS,
      CONNECTIONS_WORKSPACE_TARGET_ADMISSION_CHIPS,
      TERMINAL_PANE_ATTACH_CHIPS,
      TERMINAL_TAB_SWIPE_CHIPS,
      TERMINAL_PANE_CLOSE_CHIPS,
      MUX_CHANNEL_CLOSE_CHIPS,
      MUX_CHANNEL_CONTROL_STATUS_CHIPS,
      TARGET_SOCKET_FAILURE_ROUTE_CHIPS,
      TARGET_MUX_CHANNEL_FAILURE_CHIPS,
      BUFFER_HEAD_PULL_PLAN_CHIPS,
      BUFFER_PULL_SUPPRESSION_GATE_CHIPS,
      BUFFER_SYNC_EPOCH_GATE_CHIPS,
      BUFFER_POST_APPLY_FOLLOWUP_CHIPS,
    ];

    const ids = circuits.map((circuit) => {
      const inspection = circuit.inspect();
      expect(inspection.graph.nodes.length).toBeGreaterThanOrEqual(2);
      expect(inspection.execution.length).toBe(inspection.graph.nodes.length);
      expect(inspection.execution[0]?.input).toBe(inspection.graph.entry);
      expect(inspection.execution.at(-1)?.output).toBe(inspection.graph.exit);
      return inspection.graph.id;
    });

    expect(new Set(ids).size).toBe(16);
    expect(ids).toEqual([
      'connections.stream_machine_activate.chips',
      'connections.stream_catalog_post_load.chips',
      'connections.workspace_picker_back.chips',
      'connections.workspace_picker_content.chips',
      'connections.workspace_picker_target.chips',
      'terminal.pane_attach_admit.chips',
      'terminal.tab_swipe_route.chips',
      'terminal.pane_close_plan.chips',
      'session.mux_channel_close.chips',
      'session.mux_channel_control_status.chips',
      'session.target_failure_route.chips',
      'session.target_mux_channel_failure.chips',
      'buffer.head_pull_plan.chips',
      'buffer.pull_suppression_gate.chips',
      'buffer.sync_epoch_gate.chips',
      'buffer.post_apply_followup.chips',
    ]);
  });

  it('executes ConnectionsPage activation, workspace picker navigation, and content planning chips', () => {
    expect(
      CONNECTIONS_STREAM_MACHINE_ACTIVATION_CHIPS.run(undefined, {
        hasSessionId: true,
        shouldReloadBoundCatalog: true,
        canPrepareHost: true,
        fallbackSelectWhenUnprepared: false,
      }),
    ).toEqual({
      action: 'select-and-reload',
      shouldSelectTarget: true,
      shouldReloadCatalog: true,
      shouldPrepareHost: false,
    });

    expect(
      CONNECTIONS_WORKSPACE_PICKER_BACK_CHIPS.run(undefined, {
        hasSource: true,
        hasVirtualCandidate: true,
      }),
    ).toBe('targets');
    expect(
      CONNECTIONS_WORKSPACE_PICKER_BACK_CHIPS.run(undefined, {
        hasSource: false,
        hasVirtualCandidate: false,
      }),
    ).toBe('overview');

    expect(
      CONNECTIONS_WORKSPACE_PICKER_CONTENT_CHIPS.run(undefined, {
        selectedKind: 'tui',
        canListWorkspaceSessions: false,
        activeSourceSessionCount: 1,
      }),
    ).toBe('resume');
    expect(
      CONNECTIONS_WORKSPACE_PICKER_CONTENT_CHIPS.run(undefined, {
        selectedKind: 'host-browser',
        canListWorkspaceSessions: true,
        activeSourceSessionCount: 0,
      }),
    ).toBe('catalog');

    const hostA = { id: 'h-1', name: 'Studio', daemonHostId: 'daemon-a' } as Host;
    const hostB = { id: 'h-2', name: 'Mini', daemonHostId: 'daemon-b' } as Host;
    const mismatch = CONNECTIONS_STREAM_CATALOG_POST_LOAD_CHIPS.run(undefined, {
      sessionAvailable: true,
      sessionId: 's-1',
      hostKey: 'daemon-b',
      machineHost: hostB,
      targets: [],
      canConnect: true,
      pendingActiveTarget: { host: hostA, targetId: 'win-1' },
      pendingResumeRecord: null,
      hasAutoEnter: false,
      successfulApp: null,
    });
    expect(mismatch.outcome).toBe('owner-mismatch-error');
    expect(mismatch.consumePendingActiveTarget).toBe(true);
  });

  it('executes TerminalPage pane-attach admission, tab swipe, and pane-close planning chips', () => {
    const attachWait = TERMINAL_PANE_ATTACH_CHIPS.run(undefined, {
      intent: { sessionIds: [' s1 ', 's2'], paneId: ' pane-1 ', nonce: 7 },
      appliedNonce: null,
      knownSessionIds: new Set(['s1']),
      workspacePaneIds: ['pane-1'],
    });
    expect(attachWait).toEqual({
      disposition: 'wait-sessions',
      normalizedSessionIds: ['s1', 's2'],
      normalizedPaneId: 'pane-1',
      markNonceApplied: false,
    });

    const attachOk = TERMINAL_PANE_ATTACH_CHIPS.run(undefined, {
      intent: { sessionIds: [' s1 ', 's1', 's2'], paneId: 'pane-1', nonce: 7 },
      appliedNonce: null,
      knownSessionIds: new Set(['s1', 's2']),
      workspacePaneIds: ['pane-1'],
    });
    expect(attachOk).toEqual({
      disposition: 'attach',
      normalizedSessionIds: ['s1', 's2'],
      normalizedPaneId: 'pane-1',
      markNonceApplied: true,
    });

    const sessions = [{ id: 's1' }, { id: 's2' }] as Session[];
    expect(
      TERMINAL_TAB_SWIPE_CHIPS.run(undefined, {
        sessionId: 's1',
        direction: 'previous',
        sessionDrawerGestureEnabled: true,
        splitActive: false,
        allSessions: sessions,
        activePaneSessionIds: [],
      }),
    ).toEqual({ action: 'open-drawer', targetSessionId: null });

    expect(
      TERMINAL_TAB_SWIPE_CHIPS.run(undefined, {
        sessionId: 's1',
        direction: 'next',
        sessionDrawerGestureEnabled: true,
        splitActive: false,
        allSessions: sessions,
        activePaneSessionIds: [],
      }),
    ).toEqual({ action: 'switch-pane-tab', targetSessionId: 's2' });

    const twoPaneWorkspace = reconcileWorkspaceSplitTree({
      activePaneId: 'pane-1',
      panes: [
        {
          id: 'pane-1',
          size: 0.5,
          activeTabId: 'tab-s1',
          tabs: [{ id: 'tab-s1', sessionId: 's1' }],
        },
        {
          id: 'pane-2',
          size: 0.5,
          activeTabId: 'tab-s2',
          tabs: [{ id: 'tab-s2', sessionId: 's2' }],
        },
      ],
    });
    const closed = TERMINAL_PANE_CLOSE_CHIPS.run(undefined, {
      workspace: twoPaneWorkspace,
      paneId: 'pane-1',
      activeSessionId: 's1',
      sessions,
    });
    expect(closed.strategy).toBe('prune-and-focus-retained');
    expect(closed.nextWorkspace.panes).toHaveLength(1);
    expect(closed.switchToTuiSessionId).toBe('s2');
  });

  it('executes SessionContext transport-failure and buffer-sync chips', () => {
    expect(
      MUX_CHANNEL_CLOSE_CHIPS.run(undefined, {
        channelCurrent: true,
        code: 'no_body_demand',
        shouldReconnectNow: true,
      }).action,
    ).toBe('idle-no-body-demand');

    expect(
      MUX_CHANNEL_CONTROL_STATUS_CHIPS.run(undefined, {
        channelCurrent: true,
        sessionNames: ['other'],
        currentSessionName: 'work',
        shouldReconnectNow: true,
      }),
    ).toBe('close-missing-session');

    const fakeSocket = {} as Parameters<typeof TARGET_SOCKET_FAILURE_ROUTE_CHIPS.run>[1]['failedSocket'];
    expect(
      TARGET_SOCKET_FAILURE_ROUTE_CHIPS.run(undefined, {
        targetRuntime: {
          key: 'daemon:studio',
          sessionIds: ['sess-1'],
          terminalTransport: fakeSocket,
        },
        failedSocket: fakeSocket,
      }),
    ).toEqual({ route: 'anchored', anchorSessionId: 'sess-1' });

    expect(
      TARGET_MUX_CHANNEL_FAILURE_CHIPS.run(undefined, {
        channelState: 'open',
        retryable: true,
      }),
    ).toBe('mark-reconnecting-replay');

    const emptyBuf = createSessionBufferState({
      lines: [],
      startIndex: 0,
      endIndex: 0,
      cols: 80,
      rows: 24,
      revision: 0,
      cacheLines: 200,
    });
    const headPlan = BUFFER_HEAD_PULL_PLAN_CHIPS.run(undefined, {
      latestRevision: 5,
      latestEndIndex: 48,
      localRevision: 0,
      localEndIndex: 0,
      plannerBuffer: emptyBuf,
      visibleRange: null,
      liveHead: { revision: 5, latestEndIndex: 48, seenAt: 1000 },
      demandHead: { daemonHeadRevision: 5, daemonHeadEndIndex: 48 },
      isActiveSession: true,
      isLiveSession: false,
      revisionResetDetected: false,
      localWindowInvalid: false,
      pendingResumeTailRefresh: false,
    });
    expect(headPlan.action).toBe('active-bootstrap');
    expect(headPlan.bootstrapRows).toBe(72);

    expect(
      BUFFER_SYNC_EPOCH_GATE_CHIPS.run(undefined, {
        hasRevisionResetExpectation: false,
        hasLowerRevisionPayload: false,
        localLineCount: 10,
        incomingLineCount: 4,
        incomingStartIndex: 0,
        incomingEndIndex: 4,
        localRevision: 8,
        incomingRevision: 5,
        hasSameRevisionOverwrite: false,
        pendingSameRevisionRefreshPurpose: null,
        isSparseWindow: false,
      }),
    ).toBe('drop-stale-lower');

    expect(
      BUFFER_POST_APPLY_FOLLOWUP_CHIPS.run(undefined, {
        needsFollowTailCatchup: false,
        dispatchedVisibleNonGapRepair: false,
        needsVisibleRangeRepair: true,
      }),
    ).toBe('reading-repair-catchup');
  });
});
