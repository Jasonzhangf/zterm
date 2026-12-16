import { describe, expect, it } from 'vitest';
import {
  CLI_CHANNEL_OPENED_ADMISSION_CHIPS,
  CLI_CHANNEL_OPENED_ADMISSION_TABLE,
  CLI_MUX_ERROR_DISPOSITION_CHIPS,
  CLI_MUX_ERROR_DISPOSITION_TABLE,
  CLI_MUX_READY_ADMISSION_CHIPS,
  CLI_MUX_READY_ADMISSION_TABLE,
  CLI_TARGET_RESPONSE_SETTLE_CHIPS,
  CLI_TARGET_RESPONSE_COLD_SLOT,
} from './cli-connection-chips.js';

describe('Wave 8E @zterm/cli connection compile-time CompositeChip circuits', () => {
  it('compiles all 4 CLI connection CompositeChips with deterministic linear SESE topologies', () => {
    const circuits = [
      CLI_TARGET_RESPONSE_SETTLE_CHIPS,
      CLI_MUX_READY_ADMISSION_CHIPS,
      CLI_CHANNEL_OPENED_ADMISSION_CHIPS,
      CLI_MUX_ERROR_DISPOSITION_CHIPS,
    ];

    for (const circuit of circuits) {
      const inspected = circuit.inspect();
      expect(inspected.graph.nodes.length).toBeGreaterThanOrEqual(2);
      expect(inspected.execution.length).toBe(inspected.graph.nodes.length);
      expect(inspected.execution[0]?.input).toBe(inspected.graph.entry);
      expect(inspected.execution.at(-1)?.output).toBe(inspected.graph.exit);
    }
  });

  it('settles target responses including snapshot identity verification and protocol mismatch', () => {
    expect(
      CLI_TARGET_RESPONSE_SETTLE_CHIPS.run(CLI_TARGET_RESPONSE_COLD_SLOT, {
        requestKind: 'list-sessions',
        message: {
          type: 'sessions',
          payload: { sessions: [] },
        },
      }),
    ).toBe('resolve-catalog-sessions');

    expect(
      CLI_TARGET_RESPONSE_SETTLE_CHIPS.run(CLI_TARGET_RESPONSE_COLD_SLOT, {
        requestKind: 'snapshot',
        expectedStableId: 'tmux:$1',
        expectedBackend: 'tmux',
        message: {
          type: 'terminal-snapshot-result',
          payload: {
            status: 'available',
            backend: 'tmux',
            stableId: 'tmux:$9',
            head: { cols: 80, rows: 24, totalRows: 1 } as never,
            body: { lines: ['hello'] } as never,
          },
        },
      }),
    ).toBe('reject-snapshot-identity-mismatch');
  });

  it('governs mux-ready host binding, channel-opened identity, and mux-error disposition', () => {
    expect(
      CLI_MUX_READY_ADMISSION_CHIPS.run(CLI_MUX_READY_ADMISSION_TABLE, {
        attemptId: 1,
        currentAttemptId: 1,
        readyCommitted: false,
        state: 'awaiting-mux-ready',
        helloSendInFlight: false,
        expectedDaemonHostId: 'host-alpha',
        actualDaemonHostId: 'host-beta',
      }),
    ).toBe('fail-daemon-binding-mismatch');

    expect(
      CLI_CHANNEL_OPENED_ADMISSION_CHIPS.run(CLI_CHANNEL_OPENED_ADMISSION_TABLE, {
        hasPendingOpen: true,
        expectedSessionName: 'main',
        expectedStableId: 'tmux:$1',
        actualSessionName: 'main',
        actualStableId: 'tmux:$1',
      }),
    ).toBe('admit-opened-channel');

    expect(
      CLI_MUX_ERROR_DISPOSITION_CHIPS.run(CLI_MUX_ERROR_DISPOSITION_TABLE, {
        hasPendingChannelOpenForId: true,
        state: 'ready',
      }),
    ).toBe('reject-pending-channel-open');

    expect(
      CLI_MUX_ERROR_DISPOSITION_CHIPS.run(CLI_MUX_ERROR_DISPOSITION_TABLE, {
        hasPendingChannelOpenForId: false,
        state: 'awaiting-mux-ready',
      }),
    ).toBe('fail-initial-mux-attempt');
  });
});
