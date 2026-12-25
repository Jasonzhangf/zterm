// @policy-table
import { matchPolicyTable, tableExpr as E } from '../../../shared/src/operators/table-match.js';

interface WasmCliTerminalSessionChip<TTable, THotInput, TOutput> {
  run(table: TTable, input: THotInput): TOutput;
}

// ---------------------------------------------------------------------------
// 1. CLI Session Local Command Route Policy
//    Chip Spec §2.1 Cold Slot = readonly CliSessionLocalCommandRouteRow[]
// ---------------------------------------------------------------------------

export type CliSessionKnownLocalCommand =
  | 'close'
  | 'scroll-up'
  | 'scroll-down'
  | 'page-up'
  | 'page-down'
  | 'pan-left'
  | 'pan-right'
  | 'follow';

export type CliSessionLocalCommandAction =
  | 'request-normal-cleanup'
  | 'scroll-lines'
  | 'scroll-pages'
  | 'pan-columns'
  | 'follow-tail';

export interface CliSessionLocalCommandRouteRow {
  readonly commandKey: CliSessionKnownLocalCommand;
  readonly action: CliSessionLocalCommandAction;
  readonly delta: number;
}

// @table:decisions module=cli_terminal_session_chips object=CliSessionLocalCommandRoutePolicy
export const CLI_SESSION_LOCAL_COMMAND_ROUTE_TABLE: readonly CliSessionLocalCommandRouteRow[] =
  Object.freeze([
    {
      commandKey: 'close',
      action: 'request-normal-cleanup',
      delta: 0,
    },
    {
      commandKey: 'scroll-up',
      action: 'scroll-lines',
      delta: -1,
    },
    {
      commandKey: 'scroll-down',
      action: 'scroll-lines',
      delta: 1,
    },
    {
      commandKey: 'page-up',
      action: 'scroll-pages',
      delta: -1,
    },
    {
      commandKey: 'page-down',
      action: 'scroll-pages',
      delta: 1,
    },
    {
      commandKey: 'pan-left',
      action: 'pan-columns',
      delta: -1,
    },
    {
      commandKey: 'pan-right',
      action: 'pan-columns',
      delta: 1,
    },
    {
      commandKey: 'follow',
      action: 'follow-tail',
      delta: 0,
    },
  ]);

export interface CliSessionLocalCommandRouteHotInput {
  readonly command: string;
}

export interface CliSessionLocalCommandRouteOutput {
  readonly action: CliSessionLocalCommandAction;
  readonly delta: number;
}

export const CLI_SESSION_LOCAL_COMMAND_ROUTE_CHIPS: WasmCliTerminalSessionChip<
  readonly CliSessionLocalCommandRouteRow[],
  CliSessionLocalCommandRouteHotInput,
  CliSessionLocalCommandRouteOutput
> = {
  run(table, input) {
    const knownCommands = [
      'close',
      'scroll-up',
      'scroll-down',
      'page-up',
      'page-down',
      'pan-left',
      'pan-right',
    ];
    const trimmed = E.trim(E.when(E.eq(E.get('input.command'), null), '', E.get('input.command')));
    return matchPolicyTable<CliSessionLocalCommandRouteOutput>({
      table,
      input,
      factExprs: {
        commandKey: E.when(E.contains(knownCommands, trimmed), trimmed, 'follow'),
      },
      outputFields: ['action', 'delta'],
    });
  },
};

// ---------------------------------------------------------------------------
// 2. CLI Session Connection Event Route
//    Chip Spec §2.1 Cold Slot = readonly CliSessionConnectionEventRow[]
// ---------------------------------------------------------------------------

export type CliSessionConnectionEventKind =
  | 'channel-opened'
  | 'channel-message'
  | 'input-ack'
  | 'channel-closed'
  | 'closed'
  | 'error'
  | 'other';

export type CliSessionConnectionEventAction =
  | 'ignore-event'
  | 'register-opened-channel'
  | 'forward-mirror-message'
  | 'forward-input-ack'
  | 'fail-channel-closed'
  | 'fail-connection-closed'
  | 'fail-connection-error';

export interface CliSessionConnectionEventRow {
  readonly cleanupStarted: boolean;
  readonly eventKind: CliSessionConnectionEventKind | undefined;
  readonly eligibleForCurrentSession: boolean | undefined;
  readonly action: CliSessionConnectionEventAction;
}

// @table:decisions module=cli_terminal_session_chips object=CliSessionConnectionEventRoute
export const CLI_SESSION_CONNECTION_EVENT_TABLE: readonly CliSessionConnectionEventRow[] =
  Object.freeze([
    {
      cleanupStarted: true,
      eventKind: undefined,
      eligibleForCurrentSession: undefined,
      action: 'ignore-event',
    },
    {
      cleanupStarted: false,
      eventKind: 'other',
      eligibleForCurrentSession: undefined,
      action: 'ignore-event',
    },
    {
      cleanupStarted: false,
      eventKind: 'channel-opened',
      eligibleForCurrentSession: true,
      action: 'register-opened-channel',
    },
    {
      cleanupStarted: false,
      eventKind: 'channel-opened',
      eligibleForCurrentSession: false,
      action: 'ignore-event',
    },
    {
      cleanupStarted: false,
      eventKind: 'channel-message',
      eligibleForCurrentSession: true,
      action: 'forward-mirror-message',
    },
    {
      cleanupStarted: false,
      eventKind: 'channel-message',
      eligibleForCurrentSession: false,
      action: 'ignore-event',
    },
    {
      cleanupStarted: false,
      eventKind: 'input-ack',
      eligibleForCurrentSession: true,
      action: 'forward-input-ack',
    },
    {
      cleanupStarted: false,
      eventKind: 'input-ack',
      eligibleForCurrentSession: false,
      action: 'ignore-event',
    },
    {
      cleanupStarted: false,
      eventKind: 'channel-closed',
      eligibleForCurrentSession: true,
      action: 'fail-channel-closed',
    },
    {
      cleanupStarted: false,
      eventKind: 'channel-closed',
      eligibleForCurrentSession: false,
      action: 'ignore-event',
    },
    {
      cleanupStarted: false,
      eventKind: 'closed',
      eligibleForCurrentSession: undefined,
      action: 'fail-connection-closed',
    },
    {
      cleanupStarted: false,
      eventKind: 'error',
      eligibleForCurrentSession: undefined,
      action: 'fail-connection-error',
    },
  ]);

const KNOWN_CONN_EVENTS = new Set<CliSessionConnectionEventKind>([
  'channel-opened',
  'channel-message',
  'input-ack',
  'channel-closed',
  'closed',
  'error',
]);

export interface CliSessionConnectionEventHotInput {
  readonly cleanupStarted: boolean;
  readonly eventType: string;
  readonly matchesBindingSessionAndStableId: boolean;
  readonly hasOpenedChannelId: boolean;
  readonly matchesOpenedChannelId: boolean;
  readonly isInputAckChannelMessage: boolean;
  readonly hasReliableQueue: boolean;
}

export const CLI_SESSION_CONNECTION_EVENT_CHIPS: WasmCliTerminalSessionChip<
  readonly CliSessionConnectionEventRow[],
  CliSessionConnectionEventHotInput,
  CliSessionConnectionEventAction
> = {
  run(table, input) {
    const knownEvents = [
      'channel-opened',
      'channel-message',
      'input-ack',
      'channel-closed',
      'closed',
      'error',
    ];
    const eventType = E.get('input.eventType');
    const eventKind = E.when(E.contains(knownEvents, eventType), eventType, 'other');
    const matchesOpened = E.get('input.matchesOpenedChannelId');
    return matchPolicyTable<CliSessionConnectionEventAction>({
      table,
      input,
      factExprs: {
        cleanupStarted: E.get('input.cleanupStarted'),
        eventKind,
        eligibleForCurrentSession: E.when(
          E.eq(eventKind, 'channel-opened'),
          E.and(
            E.get('input.matchesBindingSessionAndStableId'),
            E.not(E.get('input.hasOpenedChannelId')),
          ),
          E.when(
            E.eq(eventKind, 'channel-message'),
            E.and(matchesOpened, E.not(E.get('input.isInputAckChannelMessage'))),
            E.when(
              E.eq(eventKind, 'input-ack'),
              E.and(matchesOpened, E.get('input.hasReliableQueue')),
              E.when(E.eq(eventKind, 'channel-closed'), matchesOpened, true),
            ),
          ),
        ),
      },
      scalarField: 'action',
    });
  },
};

// ---------------------------------------------------------------------------
// 3. CLI Session Terminal Exit Synthesis
//    Chip Spec §2.1 Cold Slot = readonly CliSessionTerminalExitRow[]
// ---------------------------------------------------------------------------

export type CliSessionExitMessageSource =
  | 'uncertain-input-failure'
  | 'rejected-input-failure'
  | 'terminal-or-cleanup-failure'
  | 'terminal-failure-only';

export interface CliSessionTerminalExitRow {
  readonly inputFailureKind: 'none' | 'uncertain' | 'rejected';
  readonly cleanupFailed: boolean | undefined;
  readonly forceNonZeroExit: boolean;
  readonly messageSource: CliSessionExitMessageSource;
}

// @table:decisions module=cli_terminal_session_chips object=CliSessionTerminalExitSynthesis
export const CLI_SESSION_TERMINAL_EXIT_TABLE: readonly CliSessionTerminalExitRow[] =
  Object.freeze([
    {
      inputFailureKind: 'uncertain',
      cleanupFailed: undefined,
      forceNonZeroExit: true,
      messageSource: 'uncertain-input-failure',
    },
    {
      inputFailureKind: 'rejected',
      cleanupFailed: undefined,
      forceNonZeroExit: true,
      messageSource: 'rejected-input-failure',
    },
    {
      inputFailureKind: 'none',
      cleanupFailed: true,
      forceNonZeroExit: true,
      messageSource: 'terminal-or-cleanup-failure',
    },
    {
      inputFailureKind: 'none',
      cleanupFailed: false,
      forceNonZeroExit: false,
      messageSource: 'terminal-failure-only',
    },
  ]);

export interface CliSessionTerminalExitHotInput {
  readonly terminalExitCode?: number;
  readonly terminalMessage?: string;
  readonly inputFailureKind?: 'uncertain' | 'rejected' | null;
  readonly inputFailureCode?: string | null;
  readonly inputFailureMessage?: string;
  readonly cleanupFailed: boolean;
  readonly cleanupStagesCsv?: string;
}

export interface CliSessionTerminalExitOutput {
  readonly exitCode: number;
  readonly message?: string;
}

export const CLI_SESSION_TERMINAL_EXIT_CHIPS: WasmCliTerminalSessionChip<
  readonly CliSessionTerminalExitRow[],
  CliSessionTerminalExitHotInput,
  CliSessionTerminalExitOutput
> = {
  run(table, input) {
    const failureKind = E.get('input.inputFailureKind');
    const failureCode = E.get('input.inputFailureCode');
    const failureMessage = E.get('input.inputFailureMessage');
    const terminalMessage = E.get('input.terminalMessage');
    const stagesRaw = E.when(
      E.eq(E.get('input.cleanupStagesCsv'), null),
      '',
      E.get('input.cleanupStagesCsv'),
    );
    const stagesLabel = E.when(
      E.ne(E.trim(stagesRaw), ''),
      E.trim(stagesRaw),
      'cleanup',
    );
    const normalizedFailureCode = E.when(
      E.and(E.ne(failureCode, null), E.ne(failureCode, '')),
      failureCode,
      'unknown_error',
    );
    const baseExitCode = E.when(
      E.eq(E.get('input.terminalExitCode'), null),
      0,
      E.get('input.terminalExitCode'),
    );
    return matchPolicyTable<CliSessionTerminalExitOutput>({
      table,
      input,
      factExprs: {
        baseExitCode,
        terminalMessage,
        inputFailureKind: E.when(
          E.or(E.eq(failureKind, 'uncertain'), E.eq(failureKind, 'rejected')),
          failureKind,
          'none',
        ),
        inputFailureCode: normalizedFailureCode,
        inputFailureMessage: failureMessage,
        cleanupFailed: E.get('input.cleanupFailed'),
        cleanupStagesLabel: stagesLabel,
      },
      outputExprs: {
        exitCode: E.when(
          E.and(E.get('row.forceNonZeroExit'), E.eq(baseExitCode, 0)),
          1,
          baseExitCode,
        ),
        message: E.when(
          E.eq(E.get('row.messageSource'), 'uncertain-input-failure'),
          E.concat(
            '部分输入可能已被远端接受，结果未确认。已停止后续输入并断开。请检查远端状态后重连。原因：',
            normalizedFailureCode,
          ),
          E.when(
            E.eq(E.get('row.messageSource'), 'rejected-input-failure'),
            E.when(
              E.and(E.ne(failureMessage, null), E.ne(failureMessage, '')),
              failureMessage,
              E.concat('输入未被接受（', normalizedFailureCode, '）。'),
            ),
            E.when(
              E.eq(E.get('row.messageSource'), 'terminal-or-cleanup-failure'),
              E.when(
                E.ne(terminalMessage, null),
                terminalMessage,
                E.concat('本地终端恢复失败（', stagesLabel, '）。'),
              ),
              terminalMessage,
            ),
          ),
        ),
      },
      omitNullFields: true,
    });
  },
};

// ---------------------------------------------------------------------------
// 4. CLI Session Stage Failure & Signal Policy
//    Chip Spec §2.1 Cold Slot = readonly CliSessionStageFailureRow[]
// ---------------------------------------------------------------------------

export type CliSessionFailureStageKey =
  | 'signal-sigint'
  | 'signal-sigterm'
  | 'signal-sighup'
  | 'output-epipe'
  | 'open'
  | 'input'
  | 'output'
  | 'auth'
  | 'connection';

export interface CliSessionStageFailureRow {
  readonly stageKey: CliSessionFailureStageKey;
  readonly exitCode: number;
  readonly cleanupKind: 'signal' | 'epipe' | 'input-failure' | 'network-error';
  readonly messagePrefix: string | null;
  readonly includeSafeCode: boolean;
}

// @table:decisions module=cli_terminal_session_chips object=CliSessionStageFailurePolicy
export const CLI_SESSION_STAGE_FAILURE_TABLE: readonly CliSessionStageFailureRow[] =
  Object.freeze([
    {
      stageKey: 'signal-sigint',
      exitCode: 130,
      cleanupKind: 'signal',
      messagePrefix: null,
      includeSafeCode: false,
    },
    {
      stageKey: 'signal-sigterm',
      exitCode: 143,
      cleanupKind: 'signal',
      messagePrefix: null,
      includeSafeCode: false,
    },
    {
      stageKey: 'signal-sighup',
      exitCode: 129,
      cleanupKind: 'signal',
      messagePrefix: null,
      includeSafeCode: false,
    },
    {
      stageKey: 'output-epipe',
      exitCode: 1,
      cleanupKind: 'epipe',
      messagePrefix: '终端输出管道已关闭（EPIPE）。',
      includeSafeCode: false,
    },
    {
      stageKey: 'open',
      exitCode: 1,
      cleanupKind: 'network-error',
      messagePrefix: '会话打开失败',
      includeSafeCode: true,
    },
    {
      stageKey: 'input',
      exitCode: 1,
      cleanupKind: 'input-failure',
      messagePrefix: '输入处理失败',
      includeSafeCode: true,
    },
    {
      stageKey: 'output',
      exitCode: 1,
      cleanupKind: 'network-error',
      messagePrefix: '终端输出失败',
      includeSafeCode: true,
    },
    {
      stageKey: 'auth',
      exitCode: 1,
      cleanupKind: 'network-error',
      messagePrefix: 'CLI 登录态已失效，请重新运行 zterm login。',
      includeSafeCode: false,
    },
    {
      stageKey: 'connection',
      exitCode: 1,
      cleanupKind: 'network-error',
      messagePrefix: '会话连接失败',
      includeSafeCode: true,
    },
  ]);

export interface CliSessionStageFailureHotInput {
  readonly signal?: 'SIGINT' | 'SIGTERM' | 'SIGHUP' | null;
  readonly stage?: string | null;
  readonly isEpipe?: boolean;
  readonly safeCode?: string | null;
}

export interface CliSessionStageFailureOutput {
  readonly exitCode: number;
  readonly cleanupKind: 'signal' | 'epipe' | 'input-failure' | 'network-error';
  readonly message?: string;
}

export const CLI_SESSION_STAGE_FAILURE_CHIPS: WasmCliTerminalSessionChip<
  readonly CliSessionStageFailureRow[],
  CliSessionStageFailureHotInput,
  CliSessionStageFailureOutput
> = {
  run(table, input) {
    const namedStages = ['open', 'input', 'output', 'auth'];
    const signal = E.get('input.signal');
    const stage = E.get('input.stage');
    const safeRaw = E.when(E.eq(E.get('input.safeCode'), null), '', E.get('input.safeCode'));
    const safeCode = E.when(E.ne(E.trim(safeRaw), ''), E.trim(safeRaw), 'unknown_error');
    const messagePrefix = E.get('row.messagePrefix');
    return matchPolicyTable<CliSessionStageFailureOutput>({
      table,
      input,
      factExprs: {
        stageKey: E.when(
          E.eq(signal, 'SIGINT'),
          'signal-sigint',
          E.when(
            E.eq(signal, 'SIGTERM'),
            'signal-sigterm',
            E.when(
              E.eq(signal, 'SIGHUP'),
              'signal-sighup',
              E.when(
                E.and(E.eq(stage, 'output'), E.get('input.isEpipe')),
                'output-epipe',
                E.when(E.contains(namedStages, stage), stage, 'connection'),
              ),
            ),
          ),
        ),
        safeCode,
      },
      outputFields: ['exitCode', 'cleanupKind'],
      outputExprs: {
        message: E.when(
          E.eq(messagePrefix, null),
          null,
          E.when(
            E.get('row.includeSafeCode'),
            E.concat(messagePrefix, '（', safeCode, '）。'),
            messagePrefix,
          ),
        ),
      },
      omitNullFields: true,
    });
  },
};
