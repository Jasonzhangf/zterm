import { describe, expect, it } from 'vitest';
import {
  SESSION_QUICK_TAB_OPEN_ROUTE_CHIPS,
  QUICK_TAB_OPEN_ROUTE_TABLE,
  SESSION_REMOTE_CATALOG_PICK_CHIPS,
  REMOTE_CATALOG_SESSION_PICK_TABLE,
  SESSION_SAVED_CONNECTION_ROUTE_CHIPS,
  SAVED_CONNECTION_OPEN_ROUTE_TABLE,
  SESSION_STREAM_CONTROL_PREPARE_CHIPS,
  STREAM_CONTROL_HOST_PREP_TABLE,
} from '../hooks/session-open-action-chips';
import {
  FILE_DOWNLOAD_CHUNK_ADMISSION_CHIPS,
  FILE_DOWNLOAD_CHUNK_ADMISSION_TABLE,
  FILE_DOWNLOAD_COMPLETION_INTEGRITY_CHIPS,
  FILE_DOWNLOAD_COMPLETION_POLICY_TABLE,
  FILE_DOWNLOAD_START_ADMISSION_CHIPS,
  FILE_DOWNLOAD_START_ADMISSION_TABLE,
  FILE_PREVIEW_CHUNK_ADMISSION_CHIPS,
  FILE_PREVIEW_CHUNK_COLD_SLOT,
} from '../lib/file-transfer-session-chips';
import {
  REMOTE_WINDOW_INPUT_ACK_CHIPS,
  REMOTE_WINDOW_INPUT_ACK_COLD_SLOT,
  REMOTE_WINDOW_INPUT_ENQUEUE_CHIPS,
  REMOTE_WINDOW_INPUT_ENQUEUE_COLD_SLOT,
  REMOTE_WINDOW_QUALITY_SETTLE_CHIPS,
  REMOTE_WINDOW_QUALITY_SETTLE_TABLE,
  REMOTE_WINDOW_WORKSPACE_ATLAS_VERIFY_CHIPS,
  REMOTE_WINDOW_WORKSPACE_ATLAS_VERIFY_TABLE,
} from '../lib/remote-window-message-chips';
import {
  SESSION_MUX_CHANNEL_OPENED_CHIPS,
  MUX_CHANNEL_OPENED_ADMISSION_TABLE,
  SESSION_MUX_OPEN_INTENT_CHIPS,
  MUX_CHANNEL_OPEN_INTENT_ADMISSION_TABLE,
  SESSION_MUX_READY_DISPATCH_CHIPS,
  MUX_READY_CHANNEL_DISPATCH_GATE_TABLE,
} from '../contexts/session-transport-mux-chips';
import {
  SESSION_CLOSE_DISPOSITION_CHIPS,
  SESSION_CLOSE_DISPOSITION_TABLE,
  SESSION_CONNECT_REUSE_DISPOSITION_CHIPS,
  SESSION_CONNECT_REUSE_DISPOSITION_TABLE,
  SESSION_SCHEDULE_RECONNECT_GATE_CHIPS,
  SESSION_SCHEDULE_RECONNECT_COLD_SLOT,
} from '../contexts/session-lifecycle-policy-chips';

describe('Wave 7 Android runtime compile-time CompositeChip circuits', () => {
  it('compiles all 18 runtime CompositeChips with deterministic linear SESE topologies', () => {
    const circuits = [
      SESSION_SAVED_CONNECTION_ROUTE_CHIPS,
      SESSION_REMOTE_CATALOG_PICK_CHIPS,
      SESSION_QUICK_TAB_OPEN_ROUTE_CHIPS,
      SESSION_STREAM_CONTROL_PREPARE_CHIPS,
      FILE_DOWNLOAD_START_ADMISSION_CHIPS,
      FILE_PREVIEW_CHUNK_ADMISSION_CHIPS,
      FILE_DOWNLOAD_CHUNK_ADMISSION_CHIPS,
      FILE_DOWNLOAD_COMPLETION_INTEGRITY_CHIPS,
      REMOTE_WINDOW_INPUT_ENQUEUE_CHIPS,
      REMOTE_WINDOW_INPUT_ACK_CHIPS,
      REMOTE_WINDOW_WORKSPACE_ATLAS_VERIFY_CHIPS,
      REMOTE_WINDOW_QUALITY_SETTLE_CHIPS,
      SESSION_MUX_OPEN_INTENT_CHIPS,
      SESSION_MUX_CHANNEL_OPENED_CHIPS,
      SESSION_MUX_READY_DISPATCH_CHIPS,
      SESSION_CONNECT_REUSE_DISPOSITION_CHIPS,
      SESSION_CLOSE_DISPOSITION_CHIPS,
      SESSION_SCHEDULE_RECONNECT_GATE_CHIPS,
    ];

    const ids = circuits.map((circuit) => {
      const inspection = circuit.inspect();
      expect(inspection.graph.nodes.length).toBeGreaterThanOrEqual(2);
      expect(inspection.execution.length).toBe(inspection.graph.nodes.length);
      expect(inspection.execution[0]?.input).toBe(inspection.graph.entry);
      expect(inspection.execution.at(-1)?.output).toBe(inspection.graph.exit);
      return inspection.graph.id;
    });

    expect(new Set(ids).size).toBe(18);
    expect(ids).toEqual([
      'session.saved_connection_route.chips',
      'session.remote_catalog_pick.chips',
      'session.quick_tab_open_route.chips',
      'session.stream_control_prepare.chips',
      'file_transfer.download_start_admit.chips',
      'file_transfer.preview_chunk_admit.chips',
      'file_transfer.download_chunk_admit.chips',
      'file_transfer.download_complete_integrity.chips',
      'remote_window.input_enqueue_plan.chips',
      'remote_window.input_ack_disposition.chips',
      'remote_window.workspace_atlas_verify.chips',
      'remote_window.quality_settle_outcome.chips',
      'session.mux_open_intent_admit.chips',
      'session.mux_channel_opened_admit.chips',
      'session.mux_ready_dispatch_gate.chips',
      'session.connect_reuse_disposition.chips',
      'session.close_disposition.chips',
      'session.schedule_reconnect_gate.chips',
    ]);
  });

  it('executes useSessionOpenActions saved connection, catalog role pick, quick tab, and stream-control chips', () => {
    expect(
      SESSION_SAVED_CONNECTION_ROUTE_CHIPS.run(SAVED_CONNECTION_OPEN_ROUTE_TABLE, {
        hasExplicitSelection: false,
        hasReusablePreferredSession: false,
        existingSessionName: '',
        hasMatchingOpenTab: false,
        terminalBackend: 'rex',
      }),
    ).toBe('reject-rex-catalog-required');

    expect(
      SESSION_REMOTE_CATALOG_PICK_CHIPS.run(REMOTE_CATALOG_SESSION_PICK_TABLE, {
        remoteSessionNames: ['worker-1', 'jenny-main'],
        historySessionName: 'stale-deleted',
        historyCollabByName: {
          'jenny-main': { role: 'assistant', displayName: 'Jenny Lead' },
        },
      }),
    ).toEqual({
      source: 'pick-jenny',
      sessionName: 'jenny-main',
      requiresRemoteCreate: false,
    });

    expect(
      SESSION_REMOTE_CATALOG_PICK_CHIPS.run(REMOTE_CATALOG_SESSION_PICK_TABLE, {
        remoteSessionNames: [],
        historySessionName: '',
        generateSessionName: () => 'zterm-gen-1',
      }),
    ).toEqual({
      source: 'create-generated',
      sessionName: 'zterm-gen-1',
      requiresRemoteCreate: true,
    });

    expect(
      SESSION_QUICK_TAB_OPEN_ROUTE_CHIPS.run(QUICK_TAB_OPEN_ROUTE_TABLE, {
        target: { bridgeHost: '10.0.0.2', bridgePort: 3333 },
        requestedBackend: 'herdr',
      }),
    ).toBe('open-herdr-picker');

    expect(
      SESSION_STREAM_CONTROL_PREPARE_CHIPS.run(STREAM_CONTROL_HOST_PREP_TABLE, {
        existingState: 'error',
      }),
    ).toBe('close-errored-and-create');
  });

  it('executes FileTransferSessionRuntime download start, chunk admission, and completion integrity chips', () => {
    expect(
      FILE_DOWNLOAD_START_ADMISSION_CHIPS.run(FILE_DOWNLOAD_START_ADMISSION_TABLE, {
        disposed: false,
        probeGeneration: 2,
        openDownloadGeneration: 2,
        intentScopeId: 'scope-a',
        sessionScopeId: 'scope-a',
        hasResolvedDestination: true,
        binaryDownloadEnabled: true,
        hasFetchBinaryFile: true,
      }),
    ).toBe('start-binary-fast-path');

    const helloBase64 = btoa('hello');
    expect(
      FILE_PREVIEW_CHUNK_ADMISSION_CHIPS.run(FILE_PREVIEW_CHUNK_COLD_SLOT, {
        chunkIndex: 0,
        totalChunks: 1,
        dataBase64: helloBase64,
        expectedChunks: null,
        previousChunkBytes: 0,
        currentReceivedBytes: 0,
        maxPreviewBytes: 3,
      }),
    ).toEqual({
      action: 'fail-exceeds-limit',
      chunkByteLength: 5,
      nextReceivedBytes: 5,
      errorMessage: 'text preview exceeds 512 KiB limit',
    });

    expect(
      FILE_DOWNLOAD_CHUNK_ADMISSION_CHIPS.run(FILE_DOWNLOAD_CHUNK_ADMISSION_TABLE, {
        hasActiveAssembly: true,
        chunkIndex: 0,
        totalChunks: 1,
        dataBase64: helloBase64,
        expectedChunks: 1,
        existingChunkData: helloBase64,
      }),
    ).toEqual({
      action: 'dedup-identical',
      chunkByteLength: 0,
    });

    expect(
      FILE_DOWNLOAD_COMPLETION_INTEGRITY_CHIPS.run(FILE_DOWNLOAD_COMPLETION_POLICY_TABLE, {
        expectedChunks: 1,
        orderedChunks: [helloBase64],
        trackedTotalBytes: 5,
        trackedReceivedBytes: 5,
        reportedTotalBytes: 5,
      }),
    ).toEqual({
      outcome: 'integrity-ok',
      errorMessage: null,
    });
  });

  it('executes RemoteWindowMessageRuntime input coalescing, ACK disposition, atlas verify, and quality settle chips', () => {
    const coalesced = REMOTE_WINDOW_INPUT_ENQUEUE_CHIPS.run(REMOTE_WINDOW_INPUT_ENQUEUE_COLD_SLOT, {
      sessionId: 'sess-1',
      nowMs: 1000,
      generatedSequence: 'rw-input-1000-1',
      existingContinuousPayload: {
        streamId: 'st-1',
        targetId: 'tg-1',
        event: { kind: 'scroll', unit: 'pixel', x: 10, y: 20, normalizedX: 0.1, normalizedY: 0.2, deltaX: 4, deltaY: -8 },
      },
      payload: {
        streamId: 'st-1',
        targetId: 'tg-1',
        event: { kind: 'scroll', unit: 'pixel', x: 10, y: 20, normalizedX: 0.1, normalizedY: 0.2, deltaX: 2, deltaY: -5 },
      },
    });
    expect(coalesced.action).toBe('coalesce-continuous-scroll');
    expect(coalesced.control.lane).toBe('continuous');
    expect(
      coalesced.normalizedPayload.event.kind === 'scroll'
        && coalesced.normalizedPayload.event.deltaY,
    ).toBe(-13);

    expect(
      REMOTE_WINDOW_INPUT_ACK_CHIPS.run(REMOTE_WINDOW_INPUT_ACK_COLD_SLOT, {
        inFlight: {
          sequence: 'seq-1',
          attempt: 2,
          streamId: 'st-1',
          targetId: 'tg-1',
          eventKind: 'key',
        },
        ackSequence: 'seq-1',
        ackAccepted: false,
        ackRetryable: false,
        ackErrorCode: 'remote_window_input_permission_denied',
        ackStreamId: 'st-1',
        ackTargetId: 'tg-1',
        carriesGeometry: false,
      }),
    ).toBe('settle-failed-not-dispatched');

    expect(
      REMOTE_WINDOW_WORKSPACE_ATLAS_VERIFY_CHIPS.run(REMOTE_WINDOW_WORKSPACE_ATLAS_VERIFY_TABLE, {
        streamId: 'st-1',
        hasWorkspacePreparation: true,
        isCancelled: true,
        workspaceAtlas: false,
        reply: { requestId: 'req-1', streamId: 'st-1' } as never,
      }).outcome,
    ).toBe('reject-preparation-cancelled');

    expect(
      REMOTE_WINDOW_QUALITY_SETTLE_CHIPS.run(REMOTE_WINDOW_QUALITY_SETTLE_TABLE, {
        status: 'degraded-unknown-bitrate',
      }),
    ).toBe('resolve-degraded-bitrate');
  });

  it('executes SessionContext mux transport and session lifecycle policy chips', () => {
    expect(
      SESSION_MUX_OPEN_INTENT_CHIPS.run(MUX_CHANNEL_OPEN_INTENT_ADMISSION_TABLE, {
        terminalBackend: 'rex',
        expectedSessionIdentity: undefined,
      }),
    ).toEqual({
      outcome: 'reject-rex-missing-identity',
      failureReason: 'missing-identity',
      existingOnly: false,
    });

    expect(
      SESSION_MUX_CHANNEL_OPENED_CHIPS.run(MUX_CHANNEL_OPENED_ADMISSION_TABLE, {
        sessionId: 'sess-1',
        expectedSessionIdentity: 'rex-id-1',
        terminalBackend: 'rex',
        currentChannelId: 'ch-1',
        currentChannelState: 'opening',
        frameChannelId: 'ch-1',
        replyStableId: 'rex-id-2',
      }),
    ).toBe('reject-exact-mismatch');

    expect(
      SESSION_MUX_READY_DISPATCH_CHIPS.run(MUX_READY_CHANNEL_DISPATCH_GATE_TABLE, {
        prioritySessionId: 'sess-1',
        openingChannelSessionIds: ['sess-2', 'sess-1'],
      }),
    ).toEqual({
      action: 'activate-and-open-channels',
      resolvedPrioritySessionId: 'sess-1',
      failureMessage: null,
    });

    expect(
      SESSION_CONNECT_REUSE_DISPOSITION_CHIPS.run(SESSION_CONNECT_REUSE_DISPOSITION_TABLE, {
        source: 'reconnect',
        planAction: 'rebuild',
        planReason: 'orphaned-pending-open',
        pendingTransportOpenStale: false,
      }),
    ).toEqual({
      disposition: 'reconnect-schedule-new',
      waitMessage: null,
      purgeStaleOrOrphanedPendingIntent: true,
    });

    expect(
      SESSION_CLOSE_DISPOSITION_CHIPS.run(SESSION_CLOSE_DISPOSITION_TABLE, {
        preserveTargetTransport: true,
        socketOpen: true,
        channelMessageOpen: true,
        targetSessionCount: 2,
      }),
    ).toMatchObject({
      markManualClosed: false,
      shouldCloseSocket: false,
      shouldCloseControlSocket: false,
      purgeSessionStores: false,
    });

    expect(
      SESSION_SCHEDULE_RECONNECT_GATE_CHIPS.run(SESSION_SCHEDULE_RECONNECT_COLD_SLOT, {
        isManualClosed: false,
        hasTransportHost: true,
        retryable: true,
        autoReconnectAllowed: true,
        existingAttempt: 12,
        existingNextDelayMs: null,
        maxAttempts: 12,
      }).action,
    ).toBe('fail-max-attempts');
  });
});
