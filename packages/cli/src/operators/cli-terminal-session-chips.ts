import {
  bindTypedChips,
  chip,
  type CompositeChip,
} from '../../../shared/src/fsm/chips.js';
import { decideRow } from '../../../shared/src/fsm/table-engine.js';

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

const KNOWN_LOCAL_COMMANDS = new Set<CliSessionKnownLocalCommand>([
  'close',
  'scroll-up',
  'scroll-down',
  'page-up',
  'page-down',
  'pan-left',
  'pan-right',
]);

export interface CliSessionLocalCommandRouteHotInput {
  readonly command: string;
}

export interface CliSessionLocalCommandRouteOutput {
  readonly action: CliSessionLocalCommandAction;
  readonly delta: number;
}

export const CLI_SESSION_LOCAL_COMMAND_ROUTE_CHIPS: CompositeChip<
  readonly CliSessionLocalCommandRouteRow[],
  CliSessionLocalCommandRouteHotInput,
  CliSessionLocalCommandRouteOutput
> = bindTypedChips(
  'cli_terminal_session.local_command_route.chips',
  'cli_local_command_facts',
  'cli_local_command_route_plan',
  [
    chip<
      readonly CliSessionLocalCommandRouteRow[],
      CliSessionLocalCommandRouteHotInput,
      { readonly commandKey: CliSessionKnownLocalCommand }
    >(
      'normalize_cli_local_command_key',
      'cli_local_command_facts',
      'normalized_cli_local_command_key',
      'Pure',
      (_table, input) => {
        const trimmed = input.command.trim() as CliSessionKnownLocalCommand;
        return {
          commandKey: KNOWN_LOCAL_COMMANDS.has(trimmed) ? trimmed : 'follow',
        };
      },
    ),
    chip<
      readonly CliSessionLocalCommandRouteRow[],
      { readonly commandKey: CliSessionKnownLocalCommand },
      CliSessionLocalCommandRouteOutput
    >(
      'decide_cli_local_command_route',
      'normalized_cli_local_command_key',
      'cli_local_command_route_plan',
      'Pure',
      (table, facts) => {
        const row = decideRow(
          table,
          (candidate) => candidate.commandKey === facts.commandKey,
        );
        return {
          action: row.action,
          delta: row.delta,
        };
      },
    ),
  ],
);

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

interface ClassifiedCliSessionConnectionEventFacts {
  readonly cleanupStarted: boolean;
  readonly eventKind: CliSessionConnectionEventKind;
  readonly eligibleForCurrentSession: boolean;
}

export const CLI_SESSION_CONNECTION_EVENT_CHIPS: CompositeChip<
  readonly CliSessionConnectionEventRow[],
  CliSessionConnectionEventHotInput,
  CliSessionConnectionEventAction
> = bindTypedChips(
  'cli_terminal_session.connection_event_route.chips',
  'cli_connection_event_facts',
  'cli_connection_event_action',
  [
    chip<
      readonly CliSessionConnectionEventRow[],
      CliSessionConnectionEventHotInput,
      ClassifiedCliSessionConnectionEventFacts
    >(
      'classify_cli_connection_event_facts',
      'cli_connection_event_facts',
      'classified_cli_connection_event_facts',
      'Pure',
      (_table, input) => {
        const rawKind = input.eventType as CliSessionConnectionEventKind;
        const eventKind: CliSessionConnectionEventKind = KNOWN_CONN_EVENTS.has(rawKind)
          ? rawKind
          : 'other';
        const eligibleForCurrentSession =
          eventKind === 'channel-opened'
            ? input.matchesBindingSessionAndStableId && !input.hasOpenedChannelId
            : eventKind === 'channel-message'
              ? input.matchesOpenedChannelId && !input.isInputAckChannelMessage
              : eventKind === 'input-ack'
                ? input.matchesOpenedChannelId && input.hasReliableQueue
                : eventKind === 'channel-closed'
                  ? input.matchesOpenedChannelId
                  : true;
        return {
          cleanupStarted: input.cleanupStarted,
          eventKind,
          eligibleForCurrentSession,
        };
      },
    ),
    chip<
      readonly CliSessionConnectionEventRow[],
      ClassifiedCliSessionConnectionEventFacts,
      CliSessionConnectionEventAction
    >(
      'decide_cli_connection_event_action',
      'classified_cli_connection_event_facts',
      'cli_connection_event_action',
      'Pure',
      (table, facts) =>
        decideRow(
          table,
          (candidate) =>
            candidate.cleanupStarted === facts.cleanupStarted
            && (
              candidate.eventKind === undefined
              || candidate.eventKind === facts.eventKind
            )
            && (
              candidate.eligibleForCurrentSession === undefined
              || candidate.eligibleForCurrentSession
                === facts.eligibleForCurrentSession
            ),
        ).action,
    ),
  ],
);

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

interface ClassifiedCliSessionTerminalExitFacts {
  readonly baseExitCode: number;
  readonly terminalMessage?: string;
  readonly inputFailureKind: 'none' | 'uncertain' | 'rejected';
  readonly inputFailureCode: string;
  readonly inputFailureMessage?: string;
  readonly cleanupFailed: boolean;
  readonly cleanupStagesLabel: string;
}

export interface CliSessionTerminalExitOutput {
  readonly exitCode: number;
  readonly message?: string;
}

export const CLI_SESSION_TERMINAL_EXIT_CHIPS: CompositeChip<
  readonly CliSessionTerminalExitRow[],
  CliSessionTerminalExitHotInput,
  CliSessionTerminalExitOutput
> = bindTypedChips(
  'cli_terminal_session.exit_synthesis.chips',
  'cli_terminal_exit_facts',
  'cli_terminal_exit_result',
  [
    chip<
      readonly CliSessionTerminalExitRow[],
      CliSessionTerminalExitHotInput,
      ClassifiedCliSessionTerminalExitFacts
    >(
      'classify_cli_terminal_exit_facts',
      'cli_terminal_exit_facts',
      'classified_cli_terminal_exit_facts',
      'Pure',
      (_table, input) => ({
        baseExitCode: input.terminalExitCode ?? 0,
        terminalMessage: input.terminalMessage,
        inputFailureKind:
          input.inputFailureKind === 'uncertain' || input.inputFailureKind === 'rejected'
            ? input.inputFailureKind
            : 'none',
        inputFailureCode: input.inputFailureCode || 'unknown_error',
        inputFailureMessage: input.inputFailureMessage,
        cleanupFailed: input.cleanupFailed,
        cleanupStagesLabel: input.cleanupStagesCsv?.trim() || 'cleanup',
      }),
    ),
    chip<
      readonly CliSessionTerminalExitRow[],
      ClassifiedCliSessionTerminalExitFacts,
      CliSessionTerminalExitOutput
    >(
      'decide_cli_terminal_exit_result',
      'classified_cli_terminal_exit_facts',
      'cli_terminal_exit_result',
      'Pure',
      (table, facts) => {
        const row = decideRow(
          table,
          (candidate) =>
            candidate.inputFailureKind === facts.inputFailureKind
            && (
              candidate.cleanupFailed === undefined
              || candidate.cleanupFailed === facts.cleanupFailed
            ),
        );
        const exitCode =
          row.forceNonZeroExit && facts.baseExitCode === 0
            ? 1
            : facts.baseExitCode;
        const message =
          row.messageSource === 'uncertain-input-failure'
            ? [
                '部分输入可能已被远端接受，结果未确认。',
                '已停止后续输入并断开。请检查远端状态后重连。',
                `原因：${facts.inputFailureCode}`,
              ].join('')
            : row.messageSource === 'rejected-input-failure'
              ? facts.inputFailureMessage
                || `输入未被接受（${facts.inputFailureCode}）。`
              : row.messageSource === 'terminal-or-cleanup-failure'
                ? facts.terminalMessage
                  ?? `本地终端恢复失败（${facts.cleanupStagesLabel}）。`
                : facts.terminalMessage;
        return message === undefined ? { exitCode } : { exitCode, message };
      },
    ),
  ],
);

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

interface ClassifiedCliSessionStageFailureFacts {
  readonly stageKey: CliSessionFailureStageKey;
  readonly safeCode: string;
}

export interface CliSessionStageFailureOutput {
  readonly exitCode: number;
  readonly cleanupKind: 'signal' | 'epipe' | 'input-failure' | 'network-error';
  readonly message?: string;
}

export const CLI_SESSION_STAGE_FAILURE_CHIPS: CompositeChip<
  readonly CliSessionStageFailureRow[],
  CliSessionStageFailureHotInput,
  CliSessionStageFailureOutput
> = bindTypedChips(
  'cli_terminal_session.stage_failure_policy.chips',
  'cli_stage_failure_facts',
  'cli_stage_failure_plan',
  [
    chip<
      readonly CliSessionStageFailureRow[],
      CliSessionStageFailureHotInput,
      ClassifiedCliSessionStageFailureFacts
    >(
      'classify_cli_stage_failure_facts',
      'cli_stage_failure_facts',
      'classified_cli_stage_failure_facts',
      'Pure',
      (_table, input) => {
        const stageKey: CliSessionFailureStageKey =
          input.signal === 'SIGINT'
            ? 'signal-sigint'
            : input.signal === 'SIGTERM'
              ? 'signal-sigterm'
              : input.signal === 'SIGHUP'
                ? 'signal-sighup'
                : input.stage === 'output' && input.isEpipe
                  ? 'output-epipe'
                  : input.stage === 'open'
                    || input.stage === 'input'
                    || input.stage === 'output'
                    || input.stage === 'auth'
                    ? input.stage
                    : 'connection';
        return {
          stageKey,
          safeCode: input.safeCode?.trim() || 'unknown_error',
        };
      },
    ),
    chip<
      readonly CliSessionStageFailureRow[],
      ClassifiedCliSessionStageFailureFacts,
      CliSessionStageFailureOutput
    >(
      'decide_cli_stage_failure_plan',
      'classified_cli_stage_failure_facts',
      'cli_stage_failure_plan',
      'Pure',
      (table, facts) => {
        const row = decideRow(
          table,
          (candidate) => candidate.stageKey === facts.stageKey,
        );
        const message =
          row.messagePrefix === null
            ? undefined
            : row.includeSafeCode
              ? `${row.messagePrefix}（${facts.safeCode}）。`
              : row.messagePrefix;
        return message === undefined
          ? { exitCode: row.exitCode, cleanupKind: row.cleanupKind }
          : { exitCode: row.exitCode, cleanupKind: row.cleanupKind, message };
      },
    ),
  ],
);
