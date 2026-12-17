import { describe, expect, it } from 'vitest';
import {
  LIVE_TUI_HOST_SOURCE_PROJECTION_CHIPS,
  LIVE_TUI_HOST_SOURCE_PROJECTION_TABLE,
  LIVE_TUI_PROFILE_RESTORE_TAB_CHIPS,
  LIVE_TUI_PROFILE_RESTORE_TAB_TABLE,
  LIVE_TUI_PROFILE_SAVE_TAB_CHIPS,
  LIVE_TUI_PROFILE_SAVE_TAB_TABLE,
  APP_DEEP_LINK_SESSION_ROUTE_CHIPS,
  APP_DEEP_LINK_SESSION_ROUTE_TABLE,
  LIVE_TUI_TOOL_ACTION_ROUTE_CHIPS,
  LIVE_TUI_TOOL_ACTION_ROUTE_TABLE,
  type AppDeepLinkSessionRouteRow,
  type LiveTuiHostSourceProjectionRow,
  type LiveTuiProfileRestoreTabRow,
  type LiveTuiProfileSaveTabRow,
  type LiveTuiToolActionRouteRow,
} from '../live-tui-runtime-chips';
import {
  BUFFER_FRAME_REJECTION_DISPOSITION_CHIPS,
  BUFFER_FRAME_REJECTION_DISPOSITION_TABLE,
  BUFFER_FRAME_REPAIR_PREFLIGHT_CHIPS,
  BUFFER_FRAME_REPAIR_PREFLIGHT_TABLE,
  BUFFER_FULL_TAIL_AUTHORITY_CHIPS,
  BUFFER_FULL_TAIL_AUTHORITY_TABLE,
  BUFFER_POST_APPLY_VISIBLE_RANGE_CHIPS,
  BUFFER_POST_APPLY_VISIBLE_RANGE_TABLE,
  type BufferFrameRejectionDispositionRow,
  type BufferFrameRepairPreflightRow,
  type BufferFullTailAuthorityRow,
  type BufferPostApplyVisibleRangeRow,
} from '../contexts/session-buffer-helpers-chips';

describe('Wave 14 Android LiveTuiRuntime & SessionBufferHelpers Chip Spec Conformance', () => {
  it('enforces frozen Cold Tables and 2-stage Pure SESE graphs across all 8 Android circuits', () => {
    const tables = [
      LIVE_TUI_TOOL_ACTION_ROUTE_TABLE,
      LIVE_TUI_HOST_SOURCE_PROJECTION_TABLE,
      LIVE_TUI_PROFILE_SAVE_TAB_TABLE,
      LIVE_TUI_PROFILE_RESTORE_TAB_TABLE,
      BUFFER_FRAME_REPAIR_PREFLIGHT_TABLE,
      BUFFER_FRAME_REJECTION_DISPOSITION_TABLE,
      BUFFER_POST_APPLY_VISIBLE_RANGE_TABLE,
      BUFFER_FULL_TAIL_AUTHORITY_TABLE,
    ];
    for (const table of tables) {
      expect(Object.isFrozen(table)).toBe(true);
      expect(table.length).toBeGreaterThanOrEqual(3);
    }

    const circuits = [
      LIVE_TUI_TOOL_ACTION_ROUTE_CHIPS,
      LIVE_TUI_HOST_SOURCE_PROJECTION_CHIPS,
      LIVE_TUI_PROFILE_SAVE_TAB_CHIPS,
      LIVE_TUI_PROFILE_RESTORE_TAB_CHIPS,
      BUFFER_FRAME_REPAIR_PREFLIGHT_CHIPS,
      BUFFER_FRAME_REJECTION_DISPOSITION_CHIPS,
      BUFFER_POST_APPLY_VISIBLE_RANGE_CHIPS,
      BUFFER_FULL_TAIL_AUTHORITY_CHIPS,
    ];
    for (const circuit of circuits) {
      const inspected = circuit.inspect();
      expect(inspected.graph.nodes).toHaveLength(2);
      expect(inspected.execution).toHaveLength(2);
      expect(inspected.execution.every((step) => step.effect === 'Pure')).toBe(true);
    }
  });

  it('evaluates all 4 LiveTuiRuntimeAdapter chips and proves Cold-Table swap control', () => {
    // 1. Tool action route
    expect(
      LIVE_TUI_TOOL_ACTION_ROUTE_CHIPS.run(LIVE_TUI_TOOL_ACTION_ROUTE_TABLE, {
        toolId: 'scroll-up',
      }),
    ).toEqual({
      route: 'send-ansi-sequence',
      ansiSequence: '\x1b[5~',
    });

    const customToolTable: readonly LiveTuiToolActionRouteRow[] = Object.freeze(
      LIVE_TUI_TOOL_ACTION_ROUTE_TABLE.map((row): LiveTuiToolActionRouteRow =>
        row.toolKey === 'scroll-up'
          ? { ...row, route: 'noop', ansiSequence: null }
          : row,
      ),
    );
    expect(
      LIVE_TUI_TOOL_ACTION_ROUTE_CHIPS.run(customToolTable, { toolId: 'scroll-up' }),
    ).toEqual({
      route: 'noop',
      ansiSequence: null,
    });

    // 2. Host source projection
    const bridgeHostInput = {
      relayHostId: null,
      relayDeviceId: null,
      hasBridgeServerTag: true,
    };
    expect(
      LIVE_TUI_HOST_SOURCE_PROJECTION_CHIPS.run(
        LIVE_TUI_HOST_SOURCE_PROJECTION_TABLE,
        bridgeHostInput,
      ),
    ).toBe('bridge');

    const customHostSourceTable: readonly LiveTuiHostSourceProjectionRow[] = Object.freeze(
      LIVE_TUI_HOST_SOURCE_PROJECTION_TABLE.map((row): LiveTuiHostSourceProjectionRow =>
        row.hasBridgeServerTag === true ? { ...row, source: 'saved' } : row,
      ),
    );
    expect(
      LIVE_TUI_HOST_SOURCE_PROJECTION_CHIPS.run(customHostSourceTable, bridgeHostInput),
    ).toBe('saved');

    // 3. Profile save tab admission
    const rexSaveInput = { terminalBackend: 'rex', hostFound: true };
    expect(
      LIVE_TUI_PROFILE_SAVE_TAB_CHIPS.run(
        LIVE_TUI_PROFILE_SAVE_TAB_TABLE,
        rexSaveInput,
      ),
    ).toBe('reject-rex-backend');

    const customSaveTable: readonly LiveTuiProfileSaveTabRow[] = Object.freeze(
      LIVE_TUI_PROFILE_SAVE_TAB_TABLE.map((row): LiveTuiProfileSaveTabRow =>
        row.isRexBackend === true ? { ...row, action: 'admit-save-tab' } : row,
      ),
    );
    expect(
      LIVE_TUI_PROFILE_SAVE_TAB_CHIPS.run(customSaveTable, rexSaveInput),
    ).toBe('admit-save-tab');

    // 4. Profile restore tab admission
    const restoreRexMissingInput = {
      targetType: 'remote-tui',
      hostFound: true,
      targetBackend: null,
      hostTerminalBackend: 'rex',
    };
    expect(
      LIVE_TUI_PROFILE_RESTORE_TAB_CHIPS.run(
        LIVE_TUI_PROFILE_RESTORE_TAB_TABLE,
        restoreRexMissingInput,
      ),
    ).toBe('reject-missing-rex-identity');

    const customRestoreTable: readonly LiveTuiProfileRestoreTabRow[] = Object.freeze(
      LIVE_TUI_PROFILE_RESTORE_TAB_TABLE.map((row): LiveTuiProfileRestoreTabRow =>
        row.missingRexExplicitBackend === true
          ? { ...row, action: 'admit-restore-tab' }
          : row,
      ),
    );
    expect(
      LIVE_TUI_PROFILE_RESTORE_TAB_CHIPS.run(customRestoreTable, restoreRexMissingInput),
    ).toBe('admit-restore-tab');
  });

  it('evaluates all 4 SessionBufferHelpers chips and proves Cold-Table swap control', () => {
    // 1. Frame repair preflight
    const preflightInput = {
      hasResource: true,
      hasErrorTruth: true,
      repairStatus: 'pending',
      hasRepairRange: true,
      errorRevision: null,
      liveHeadRevision: 18,
      dispatchedRevisions: [15],
    };
    expect(
      BUFFER_FRAME_REPAIR_PREFLIGHT_CHIPS.run(
        BUFFER_FRAME_REPAIR_PREFLIGHT_TABLE,
        preflightInput,
      ),
    ).toEqual({
      action: 'dispatch-repair-sync',
      repairRevision: 18,
    });

    const customPreflightTable: readonly BufferFrameRepairPreflightRow[] = Object.freeze(
      BUFFER_FRAME_REPAIR_PREFLIGHT_TABLE.map((row): BufferFrameRepairPreflightRow =>
        row.action === 'dispatch-repair-sync'
          ? { ...row, action: 'await-head-revision' }
          : row,
      ),
    );
    expect(
      BUFFER_FRAME_REPAIR_PREFLIGHT_CHIPS.run(customPreflightTable, preflightInput),
    ).toEqual({
      action: 'await-head-revision',
      repairRevision: 18,
    });

    // 2. Frame rejection disposition
    const rejectionInput = {
      incomingRevision: 22,
      preservePending: false,
      pendingRevision: 20,
      errorRevision: 20,
      repairAlreadyDispatched: false,
      rejectionError: 'non-contiguous-frame',
      repairEligible: true,
      hasRepairRange: true,
    };
    expect(
      BUFFER_FRAME_REJECTION_DISPOSITION_CHIPS.run(
        BUFFER_FRAME_REJECTION_DISPOSITION_TABLE,
        rejectionInput,
      ),
    ).toEqual({
      status: 'pending',
      retainedRevision: 20,
      triggerRepairDispatch: true,
    });

    const customRejectionTable: readonly BufferFrameRejectionDispositionRow[] =
      Object.freeze(
        BUFFER_FRAME_REJECTION_DISPOSITION_TABLE.map((row): BufferFrameRejectionDispositionRow =>
          row.status === 'pending'
            ? { ...row, status: 'unavailable', triggerRepairDispatch: false }
            : row,
        ),
      );
    expect(
      BUFFER_FRAME_REJECTION_DISPOSITION_CHIPS.run(
        customRejectionTable,
        rejectionInput,
      ),
    ).toEqual({
      status: 'unavailable',
      retainedRevision: 20,
      triggerRepairDispatch: false,
    });

    // 3. Post-apply visible range
    const postApplyInput = {
      hasCurrentVisibleRange: true,
      previousStartIndex: 0,
      previousEndIndex: 40,
      previousTailEndIndex: 40,
      nextTailEndIndex: 48,
      visibleEndIndex: 40,
    };
    expect(
      BUFFER_POST_APPLY_VISIBLE_RANGE_CHIPS.run(
        BUFFER_POST_APPLY_VISIBLE_RANGE_TABLE,
        postApplyInput,
      ),
    ).toBe('recompute-following-tail-range');

    const customVisibleRangeTable: readonly BufferPostApplyVisibleRangeRow[] =
      Object.freeze(
        BUFFER_POST_APPLY_VISIBLE_RANGE_TABLE.map((row): BufferPostApplyVisibleRangeRow =>
          row.wasFollowingAndTailChanged === true
            ? { ...row, action: 'preserve-current-visible-range' }
            : row,
        ),
      );
    expect(
      BUFFER_POST_APPLY_VISIBLE_RANGE_CHIPS.run(
        customVisibleRangeTable,
        postApplyInput,
      ),
    ).toBe('preserve-current-visible-range');

    // 4. Full-tail authority
    const fullTailInput = {
      incomingRevision: 8,
      localRevision: 10,
      rawLineCount: 24,
      startIndex: 0,
      endIndex: 24,
      hasFrameMetadata: false,
      hasFrameWindowMetadata: false,
      frameChunkCount: null,
      frameStartIndex: null,
      frameEndIndex: null,
      frameChunkIndex: null,
      generatedAt: null,
      availableStartIndex: 0,
      availableEndIndex: 24,
      normalizedLineCount: 24,
      normalizedLinesContiguous: true,
    };
    expect(
      BUFFER_FULL_TAIL_AUTHORITY_CHIPS.run(
        BUFFER_FULL_TAIL_AUTHORITY_TABLE,
        fullTailInput,
      ),
    ).toBe(true);

    const customAuthorityTable: readonly BufferFullTailAuthorityRow[] = Object.freeze(
      BUFFER_FULL_TAIL_AUTHORITY_TABLE.map((row): BufferFullTailAuthorityRow =>
        row.authoritative === true ? { ...row, authoritative: false } : row,
      ),
    );
    expect(
      BUFFER_FULL_TAIL_AUTHORITY_CHIPS.run(customAuthorityTable, fullTailInput),
    ).toBe(false);
  });

  it('evaluates APP_DEEP_LINK_SESSION_ROUTE_CHIPS and proves Cold-Table swap flips route & warning title', () => {
    expect(Object.isFrozen(APP_DEEP_LINK_SESSION_ROUTE_TABLE)).toBe(true);
    expect(APP_DEEP_LINK_SESSION_ROUTE_CHIPS.inspect().execution).toHaveLength(2);
    const missingInput = {
      targetKey: ' 127.0.0.1:7681 ',
      channelId: ' ch-1 ',
      sessionName: ' main ',
      matchingSessionId: null,
      matchingHostFound: false,
    };
    expect(APP_DEEP_LINK_SESSION_ROUTE_CHIPS.run(APP_DEEP_LINK_SESSION_ROUTE_TABLE, missingInput)).toEqual({
      action: 'warn-missing-channel-session',
      targetKey: '127.0.0.1:7681',
      sessionName: 'main',
      matchingSessionId: null,
      warningTitle: '会话不可用',
      warningMessage: '未找到目标 127.0.0.1:7681 的会话 main。',
    });
    const swappedTable: readonly AppDeepLinkSessionRouteRow[] = Object.freeze(
      APP_DEEP_LINK_SESSION_ROUTE_TABLE.map((row): AppDeepLinkSessionRouteRow =>
        row.action === 'warn-missing-channel-session'
          ? { ...row, action: 'ignore-empty', warningTitle: '已静音' }
          : row,
      ),
    );
    expect(APP_DEEP_LINK_SESSION_ROUTE_CHIPS.run(swappedTable, missingInput).action).toBe('ignore-empty');
  });
});
