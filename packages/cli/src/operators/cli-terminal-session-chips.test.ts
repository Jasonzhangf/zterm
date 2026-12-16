import { describe, expect, it } from 'vitest';
import {
  CLI_SESSION_CONNECTION_EVENT_CHIPS,
  CLI_SESSION_CONNECTION_EVENT_TABLE,
  CLI_SESSION_LOCAL_COMMAND_ROUTE_CHIPS,
  CLI_SESSION_LOCAL_COMMAND_ROUTE_TABLE,
  CLI_SESSION_STAGE_FAILURE_CHIPS,
  CLI_SESSION_STAGE_FAILURE_TABLE,
  CLI_SESSION_TERMINAL_EXIT_CHIPS,
  CLI_SESSION_TERMINAL_EXIT_TABLE,
  type CliSessionConnectionEventRow,
  type CliSessionLocalCommandRouteRow,
  type CliSessionStageFailureRow,
  type CliSessionTerminalExitRow,
} from './cli-terminal-session-chips';

describe('Wave 14 CLI TerminalSession Chip Spec Conformance', () => {
  it('enforces frozen Cold Tables and 2-stage Pure SESE graphs across all 4 CLI TerminalSession circuits', () => {
    const tables = [
      CLI_SESSION_LOCAL_COMMAND_ROUTE_TABLE,
      CLI_SESSION_CONNECTION_EVENT_TABLE,
      CLI_SESSION_TERMINAL_EXIT_TABLE,
      CLI_SESSION_STAGE_FAILURE_TABLE,
    ];
    for (const table of tables) {
      expect(Object.isFrozen(table)).toBe(true);
      expect(table.length).toBeGreaterThanOrEqual(4);
    }

    const circuits = [
      CLI_SESSION_LOCAL_COMMAND_ROUTE_CHIPS,
      CLI_SESSION_CONNECTION_EVENT_CHIPS,
      CLI_SESSION_TERMINAL_EXIT_CHIPS,
      CLI_SESSION_STAGE_FAILURE_CHIPS,
    ];
    for (const circuit of circuits) {
      const inspected = circuit.inspect();
      expect(inspected.graph.nodes).toHaveLength(2);
      expect(inspected.execution).toHaveLength(2);
      expect(inspected.execution.every((step) => step.effect === 'Pure')).toBe(true);
    }
  });

  it('evaluates CLI_SESSION_LOCAL_COMMAND_ROUTE_CHIPS and proves Cold-Table swap control', () => {
    expect(
      CLI_SESSION_LOCAL_COMMAND_ROUTE_CHIPS.run(
        CLI_SESSION_LOCAL_COMMAND_ROUTE_TABLE,
        { command: 'page-up' },
      ),
    ).toEqual({
      action: 'scroll-pages',
      delta: -1,
    });

    const customTable: readonly CliSessionLocalCommandRouteRow[] = Object.freeze(
      CLI_SESSION_LOCAL_COMMAND_ROUTE_TABLE.map((row): CliSessionLocalCommandRouteRow =>
        row.commandKey === 'page-up'
          ? { ...row, action: 'scroll-lines', delta: -5 }
          : row,
      ),
    );
    expect(
      CLI_SESSION_LOCAL_COMMAND_ROUTE_CHIPS.run(customTable, { command: 'page-up' }),
    ).toEqual({
      action: 'scroll-lines',
      delta: -5,
    });
  });

  it('evaluates CLI_SESSION_CONNECTION_EVENT_CHIPS and proves Cold-Table swap control', () => {
    const mirrorMsgInput = {
      cleanupStarted: false,
      eventType: 'channel-message',
      matchesBindingSessionAndStableId: false,
      hasOpenedChannelId: true,
      matchesOpenedChannelId: true,
      isInputAckChannelMessage: false,
      hasReliableQueue: true,
    };
    expect(
      CLI_SESSION_CONNECTION_EVENT_CHIPS.run(
        CLI_SESSION_CONNECTION_EVENT_TABLE,
        mirrorMsgInput,
      ),
    ).toBe('forward-mirror-message');

    const customTable: readonly CliSessionConnectionEventRow[] = Object.freeze(
      CLI_SESSION_CONNECTION_EVENT_TABLE.map((row): CliSessionConnectionEventRow =>
        row.action === 'forward-mirror-message'
          ? { ...row, action: 'ignore-event' }
          : row,
      ),
    );
    expect(
      CLI_SESSION_CONNECTION_EVENT_CHIPS.run(customTable, mirrorMsgInput),
    ).toBe('ignore-event');
  });

  it('evaluates CLI_SESSION_TERMINAL_EXIT_CHIPS and proves Cold-Table swap control', () => {
    const uncertainInput = {
      terminalExitCode: 0,
      inputFailureKind: 'uncertain' as const,
      inputFailureCode: 'input_drain_timeout',
      cleanupFailed: false,
    };
    expect(
      CLI_SESSION_TERMINAL_EXIT_CHIPS.run(
        CLI_SESSION_TERMINAL_EXIT_TABLE,
        uncertainInput,
      ),
    ).toEqual({
      exitCode: 1,
      message:
        '部分输入可能已被远端接受，结果未确认。已停止后续输入并断开。请检查远端状态后重连。原因：input_drain_timeout',
    });

    const customTable: readonly CliSessionTerminalExitRow[] = Object.freeze(
      CLI_SESSION_TERMINAL_EXIT_TABLE.map((row): CliSessionTerminalExitRow =>
        row.inputFailureKind === 'uncertain'
          ? {
              ...row,
              forceNonZeroExit: false,
              messageSource: 'rejected-input-failure',
            }
          : row,
      ),
    );
    expect(
      CLI_SESSION_TERMINAL_EXIT_CHIPS.run(customTable, uncertainInput),
    ).toEqual({
      exitCode: 0,
      message: '输入未被接受（input_drain_timeout）。',
    });
  });

  it('evaluates CLI_SESSION_STAGE_FAILURE_CHIPS and proves Cold-Table swap control', () => {
    const sigintInput = { signal: 'SIGINT' as const };
    expect(
      CLI_SESSION_STAGE_FAILURE_CHIPS.run(
        CLI_SESSION_STAGE_FAILURE_TABLE,
        sigintInput,
      ),
    ).toEqual({
      exitCode: 130,
      cleanupKind: 'signal',
    });

    const customTable: readonly CliSessionStageFailureRow[] = Object.freeze(
      CLI_SESSION_STAGE_FAILURE_TABLE.map((row): CliSessionStageFailureRow =>
        row.stageKey === 'signal-sigint' ? { ...row, exitCode: 2 } : row,
      ),
    );
    expect(
      CLI_SESSION_STAGE_FAILURE_CHIPS.run(customTable, sigintInput),
    ).toEqual({
      exitCode: 2,
      cleanupKind: 'signal',
    });
  });
});
