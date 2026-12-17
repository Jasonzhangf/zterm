import { describe, expect, it } from 'vitest';
import {
  CLI_MIRROR_EFFECTIVE_BOUNDS_CHIPS,
  CLI_MIRROR_EFFECTIVE_BOUNDS_TABLE,
  CLI_MIRROR_FRAME_REJECTION_CHIPS,
  CLI_MIRROR_FRAME_REJECTION_TABLE,
  CLI_MIRROR_HEAD_EPOCH_CHIPS,
  CLI_MIRROR_HEAD_EPOCH_TABLE,
  CLI_MIRROR_VISIBLE_REQUEST_CHIPS,
  CLI_MIRROR_VISIBLE_REQUEST_TABLE,
  type CliMirrorEffectiveBoundsRow,
  type CliMirrorFrameRejectionRow,
  type CliMirrorHeadEpochRow,
  type CliMirrorVisibleRequestRow,
} from './cli-mirror-consumer-chips.js';

describe('Wave 12D @zterm/cli MirrorConsumer Chip Spec CompositeChip circuits', () => {
  it('compiles all 4 CLI MirrorConsumer CompositeChips as 2-stage Pure linear SESE pipelines with frozen Cold Tables', () => {
    const circuits = [
      CLI_MIRROR_EFFECTIVE_BOUNDS_CHIPS,
      CLI_MIRROR_VISIBLE_REQUEST_CHIPS,
      CLI_MIRROR_HEAD_EPOCH_CHIPS,
      CLI_MIRROR_FRAME_REJECTION_CHIPS,
    ];
    const tables = [
      CLI_MIRROR_EFFECTIVE_BOUNDS_TABLE,
      CLI_MIRROR_VISIBLE_REQUEST_TABLE,
      CLI_MIRROR_HEAD_EPOCH_TABLE,
      CLI_MIRROR_FRAME_REJECTION_TABLE,
    ];

    for (const table of tables) {
      expect(Object.isFrozen(table)).toBe(true);
      expect(table.length).toBeGreaterThanOrEqual(4);
    }

    for (const circuit of circuits) {
      const inspected = circuit.inspect();
      expect(inspected.graph.nodes.length).toBe(2);
      expect(inspected.execution.length).toBe(2);
      expect(inspected.execution[0]?.input).toBe(inspected.graph.entry);
      expect(inspected.execution.at(-1)?.output).toBe(inspected.graph.exit);
      for (const step of inspected.execution) {
        expect(step.effect).toBe('Pure');
      }
    }
  });

  it('resolves effective mirror bounds from compact revision facts and obeys Cold-Table swaps', () => {
    const laggingHeadInput = {
      hasHead: true,
      headRevision: 12,
      bodyMatchesSessionEpoch: true,
      bodyRevision: 15,
    };
    expect(
      CLI_MIRROR_EFFECTIVE_BOUNDS_CHIPS.run(
        CLI_MIRROR_EFFECTIVE_BOUNDS_TABLE,
        laggingHeadInput,
      ),
    ).toBe('use-current-body-bounds');

    const strictHeadAuthorityTable: readonly CliMirrorEffectiveBoundsRow[] =
      Object.freeze(
        CLI_MIRROR_EFFECTIVE_BOUNDS_TABLE.map((row): CliMirrorEffectiveBoundsRow =>
          row.hasHead === true && row.headNotBehindCurrentBody === false
            ? { ...row, source: 'use-head-bounds' }
            : row,
        ),
      );
    expect(
      CLI_MIRROR_EFFECTIVE_BOUNDS_CHIPS.run(
        strictHeadAuthorityTable,
        laggingHeadInput,
      ),
    ).toBe('use-head-bounds');
  });

  it('routes visible buffer demand requests and obeys Cold-Table swaps', () => {
    const readingGapInput = {
      hasVisibleDemand: true,
      hasHead: true,
      bodyMatchesSessionEpoch: true,
      shouldPullFollowTail: false,
    };
    expect(
      CLI_MIRROR_VISIBLE_REQUEST_CHIPS.run(
        CLI_MIRROR_VISIBLE_REQUEST_TABLE,
        readingGapInput,
      ),
    ).toBe('request-reading-gap-repair');

    const preferTailRefreshTable: readonly CliMirrorVisibleRequestRow[] =
      Object.freeze(
        CLI_MIRROR_VISIBLE_REQUEST_TABLE.map((row): CliMirrorVisibleRequestRow =>
          row.route === 'request-reading-gap-repair'
            ? { ...row, route: 'request-tail-refresh' }
            : row,
        ),
      );
    expect(
      CLI_MIRROR_VISIBLE_REQUEST_CHIPS.run(
        preferTailRefreshTable,
        readingGapInput,
      ),
    ).toBe('request-tail-refresh');
  });

  it('governs head epoch reset ceilings and obeys Cold-Table swaps', () => {
    const resetInput = {
      nextHeadRevision: 3,
      resetBoundaryRevision: 40,
      maxKnownRevision: 42,
      rejectedEpochRevisionCeiling: null,
    };
    expect(
      CLI_MIRROR_HEAD_EPOCH_CHIPS.run(CLI_MIRROR_HEAD_EPOCH_TABLE, resetInput),
    ).toEqual({
      action: 'reset-epoch-with-ceiling',
      startsNewEpoch: true,
      nextRejectedCeiling: 42,
    });

    const noCeilingOnResetTable: readonly CliMirrorHeadEpochRow[] = Object.freeze(
      CLI_MIRROR_HEAD_EPOCH_TABLE.map((row): CliMirrorHeadEpochRow =>
        row.action === 'reset-epoch-with-ceiling'
          ? { ...row, action: 'reset-epoch-without-ceiling' }
          : row,
      ),
    );
    expect(
      CLI_MIRROR_HEAD_EPOCH_CHIPS.run(noCeilingOnResetTable, resetInput),
    ).toEqual({
      action: 'reset-epoch-without-ceiling',
      startsNewEpoch: true,
      nextRejectedCeiling: null,
    });
  });

  it('disposes rejected mirror buffer frames with repair deduplication and obeys Cold-Table swaps', () => {
    const freshGapInput = {
      rejectionError: 'non-contiguous-frame' as const,
      currentErrorRevision: null,
      rejectionRepairRevision: 25,
      headRevision: 25,
      hasRepairRange: true,
      dispatchedRevisions: [21, 23],
    };
    expect(
      CLI_MIRROR_FRAME_REJECTION_CHIPS.run(
        CLI_MIRROR_FRAME_REJECTION_TABLE,
        freshGapInput,
      ),
    ).toEqual({
      disposition: 'record-error-and-dispatch-repair',
      targetRevision: 25,
      repairStatus: 'pending',
    });

    const passiveErrorRecordTable: readonly CliMirrorFrameRejectionRow[] =
      Object.freeze(
        CLI_MIRROR_FRAME_REJECTION_TABLE.map((row): CliMirrorFrameRejectionRow =>
          row.disposition === 'record-error-and-dispatch-repair'
            ? {
                ...row,
                disposition: 'record-error-unavailable',
                repairStatus: 'unavailable',
              }
            : row,
        ),
      );
    expect(
      CLI_MIRROR_FRAME_REJECTION_CHIPS.run(
        passiveErrorRecordTable,
        freshGapInput,
      ),
    ).toEqual({
      disposition: 'record-error-unavailable',
      targetRevision: 25,
      repairStatus: 'unavailable',
    });
  });
});
