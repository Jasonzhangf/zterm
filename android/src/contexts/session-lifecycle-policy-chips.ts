import {
  bindTypedChips,
  chip,
  decideRow,
  type CompositeChip,
} from '@zterm/shared';
import type { ReconnectHostCandidate } from '../lib/reconnect-host-fallback';
import { buildReconnectHostFallback } from '../lib/reconnect-host-fallback';
import { probeHostReachable } from '../lib/reconnect-host-probe';
import type { SessionReconnectStore } from '../lib/session-reconnect-store';
import type { Host, Session } from '../lib/types';

export const MAX_RECONNECT_ATTEMPTS = 12;

// ---------------------------------------------------------------------------
// 1. Session Connect / Reconnect Reuse Disposition (@table:decisions + CompositeChip)
// ---------------------------------------------------------------------------

export type SessionConnectReuseDispositionAction =
  | 'connect-reuse-open'
  | 'connect-wait-or-skip'
  | 'connect-open-new'
  | 'reconnect-reuse-open'
  | 'reconnect-wait-existing'
  | 'reconnect-skip'
  | 'reconnect-schedule-new';

export type SessionConnectReuseDispositionRow = {
  readonly source: 'connect' | 'reconnect';
  readonly reuseAction: 'reuse-open' | 'wait-existing-open' | 'skip' | 'rebuild';
  readonly disposition: SessionConnectReuseDispositionAction;
};

// @table:decisions module=session_lifecycle_policy_chips object=SessionConnectReuseDisposition
export const SESSION_CONNECT_REUSE_DISPOSITION_TABLE: readonly SessionConnectReuseDispositionRow[] = Object.freeze([
  { source: 'connect', reuseAction: 'reuse-open', disposition: 'connect-reuse-open' },
  { source: 'connect', reuseAction: 'wait-existing-open', disposition: 'connect-wait-or-skip' },
  { source: 'connect', reuseAction: 'skip', disposition: 'connect-wait-or-skip' },
  { source: 'connect', reuseAction: 'rebuild', disposition: 'connect-open-new' },
  { source: 'reconnect', reuseAction: 'reuse-open', disposition: 'reconnect-reuse-open' },
  { source: 'reconnect', reuseAction: 'wait-existing-open', disposition: 'reconnect-wait-existing' },
  { source: 'reconnect', reuseAction: 'skip', disposition: 'reconnect-skip' },
  { source: 'reconnect', reuseAction: 'rebuild', disposition: 'reconnect-schedule-new' },]);

export interface SessionConnectReuseChipInput {
  readonly source: 'connect' | 'reconnect';
  readonly planAction: 'reuse-open' | 'wait-existing-open' | 'skip' | 'rebuild';
  readonly planReason: string;
  readonly pendingTransportOpenStale: boolean;
}

export interface SessionConnectReuseChipOutput {
  readonly disposition: SessionConnectReuseDispositionAction;
  readonly waitMessage: string | null;
  readonly purgeStaleOrOrphanedPendingIntent: boolean;
}

export const SESSION_CONNECT_REUSE_DISPOSITION_CHIPS: CompositeChip<
  typeof SESSION_CONNECT_REUSE_DISPOSITION_TABLE,
  SessionConnectReuseChipInput,
  SessionConnectReuseChipOutput
> = bindTypedChips(
  'session.connect_reuse_disposition.chips',
  'transport_reuse_plan',
  'connect_reuse_disposition',
  [
    chip<
      typeof SESSION_CONNECT_REUSE_DISPOSITION_TABLE,
      SessionConnectReuseChipInput,
      {
        readonly source: 'connect' | 'reconnect';
        readonly reuseAction: 'reuse-open' | 'wait-existing-open' | 'skip' | 'rebuild';
        readonly planReason: string;
        readonly purgeStaleOrOrphanedPendingIntent: boolean;
      }
    >(
      'inspect_transport_reuse_plan',
      'transport_reuse_plan',
      'normalized_reuse_plan',
      'Pure',
      (_ctx, input) => ({
        source: input.source,
        reuseAction: input.planAction,
        planReason: input.planReason,
        purgeStaleOrOrphanedPendingIntent:
          input.pendingTransportOpenStale || input.planReason === 'orphaned-pending-open',
      }),
    ),
    chip<
      typeof SESSION_CONNECT_REUSE_DISPOSITION_TABLE,
      {
        readonly source: 'connect' | 'reconnect';
        readonly reuseAction: 'reuse-open' | 'wait-existing-open' | 'skip' | 'rebuild';
        readonly planReason: string;
        readonly purgeStaleOrOrphanedPendingIntent: boolean;
      },
      SessionConnectReuseChipOutput
    >(
      'decide_connect_reuse_disposition',
      'normalized_reuse_plan',
      'connect_reuse_disposition',
      'Pure',
      (table, facts) => {
        const row = decideRow(table, (candidate) => (
          candidate.source === facts.source && candidate.reuseAction === facts.reuseAction
        ));
        return {
          disposition: row.disposition,
          waitMessage:
            row.disposition === 'reconnect-wait-existing'
              ? facts.planReason === 'pending-open'
                ? 'Waiting for existing websocket open'
                : 'Waiting for existing websocket handshake'
              : null,
          purgeStaleOrOrphanedPendingIntent:
            row.disposition === 'reconnect-schedule-new'
            && facts.purgeStaleOrOrphanedPendingIntent,
        };
      },
    ),
  ],
);

// ---------------------------------------------------------------------------
// 2. Session Close Disposition Policy (@table:decisions + CompositeChip)
// ---------------------------------------------------------------------------

export type SessionCloseStopFrameKind = 'none' | 'unsubscribe-body' | 'close-session';

export type SessionCloseDispositionRow = {
  readonly preserveTargetTransport: boolean;
  readonly canSendStopFrame: boolean;
  readonly isLastTargetSession: boolean | undefined;
  readonly stopFrameKind: SessionCloseStopFrameKind;
  readonly markManualClosed: boolean;
  readonly shouldCloseSocket: boolean;
  readonly shouldCloseControlSocket: boolean;
  readonly purgeSessionStores: boolean;
};

// @table:decisions module=session_lifecycle_policy_chips object=SessionCloseDispositionPolicy
export const SESSION_CLOSE_DISPOSITION_TABLE: readonly SessionCloseDispositionRow[] = Object.freeze([
  {
    preserveTargetTransport: true,
    canSendStopFrame: true,
    isLastTargetSession: undefined,
    stopFrameKind: 'unsubscribe-body',
    markManualClosed: false,
    shouldCloseSocket: false,
    shouldCloseControlSocket: false,
    purgeSessionStores: false,
  },
  {
    preserveTargetTransport: true,
    canSendStopFrame: false,
    isLastTargetSession: undefined,
    stopFrameKind: 'none',
    markManualClosed: false,
    shouldCloseSocket: false,
    shouldCloseControlSocket: false,
    purgeSessionStores: false,
  },
  {
    preserveTargetTransport: false,
    canSendStopFrame: true,
    isLastTargetSession: true,
    stopFrameKind: 'close-session',
    markManualClosed: true,
    shouldCloseSocket: true,
    shouldCloseControlSocket: true,
    purgeSessionStores: true,
  },
  {
    preserveTargetTransport: false,
    canSendStopFrame: true,
    isLastTargetSession: false,
    stopFrameKind: 'close-session',
    markManualClosed: true,
    shouldCloseSocket: true,
    shouldCloseControlSocket: false,
    purgeSessionStores: true,
  },
  {
    preserveTargetTransport: false,
    canSendStopFrame: false,
    isLastTargetSession: true,
    stopFrameKind: 'none',
    markManualClosed: true,
    shouldCloseSocket: true,
    shouldCloseControlSocket: true,
    purgeSessionStores: true,
  },
  {
    preserveTargetTransport: false,
    canSendStopFrame: false,
    isLastTargetSession: false,
    stopFrameKind: 'none',
    markManualClosed: true,
    shouldCloseSocket: true,
    shouldCloseControlSocket: false,
    purgeSessionStores: true,
  },]);

export interface SessionCloseDispositionInput {
  readonly preserveTargetTransport: boolean;
  readonly socketOpen: boolean;
  readonly channelMessageOpen: boolean;
  readonly targetSessionCount: number;
}

export interface SessionCloseDispositionOutput {
  readonly stopFramePayload: string | null;
  readonly markManualClosed: boolean;
  readonly shouldCloseSocket: boolean;
  readonly shouldCloseControlSocket: boolean;
  readonly purgeSessionStores: boolean;
}

export const SESSION_CLOSE_DISPOSITION_CHIPS: CompositeChip<
  typeof SESSION_CLOSE_DISPOSITION_TABLE,
  SessionCloseDispositionInput,
  SessionCloseDispositionOutput
> = bindTypedChips(
  'session.close_disposition.chips',
  'session_close_context',
  'session_close_disposition',
  [
    chip<
      typeof SESSION_CLOSE_DISPOSITION_TABLE,
      SessionCloseDispositionInput,
      {
        readonly preserveTargetTransport: boolean;
        readonly canSendStopFrame: boolean;
        readonly isLastTargetSession: boolean;
      }
    >(
      'inspect_session_close_context',
      'session_close_context',
      'normalized_close_context',
      'Pure',
      (_ctx, input) => ({
        preserveTargetTransport: input.preserveTargetTransport,
        canSendStopFrame: input.socketOpen && input.channelMessageOpen,
        isLastTargetSession: input.targetSessionCount <= 1,
      }),
    ),
    chip<
      typeof SESSION_CLOSE_DISPOSITION_TABLE,
      {
        readonly preserveTargetTransport: boolean;
        readonly canSendStopFrame: boolean;
        readonly isLastTargetSession: boolean;
      },
      SessionCloseDispositionOutput
    >(
      'decide_session_close_disposition',
      'normalized_close_context',
      'session_close_disposition',
      'Pure',
      (table, facts) => {
        const row = decideRow(table, (candidate) => (
          candidate.preserveTargetTransport === facts.preserveTargetTransport
          && candidate.canSendStopFrame === facts.canSendStopFrame
          && (
            candidate.isLastTargetSession === undefined
            || candidate.isLastTargetSession === facts.isLastTargetSession
          )
        ));
        const stopFramePayload =
          row.stopFrameKind === 'unsubscribe-body'
            ? JSON.stringify({
                type: 'body-subscription',
                payload: { version: 1, subscribed: false },
              })
            : row.stopFrameKind === 'close-session'
              ? JSON.stringify({ type: 'close' })
              : null;
        return {
          stopFramePayload,
          markManualClosed: row.markManualClosed,
          shouldCloseSocket: row.shouldCloseSocket,
          shouldCloseControlSocket: row.shouldCloseControlSocket,
          purgeSessionStores: row.purgeSessionStores,
        };
      },
    ),
  ],
);

// ---------------------------------------------------------------------------
// 3. Schedule Reconnect Gate (@table:decisions + CompositeChip)
// ---------------------------------------------------------------------------

export type SessionScheduleReconnectAction =
  | 'drop-manual-or-hostless'
  | 'fail-non-retryable'
  | 'park-idle-blocked'
  | 'fail-max-attempts'
  | 'arm-reconnect-attempt';

export type SessionScheduleReconnectRow = {
  readonly blockedByManualOrHost: boolean;
  readonly retryable: boolean | undefined;
  readonly autoReconnectAllowed: boolean | undefined;
  readonly exceededMaxAttempts: boolean | undefined;
  readonly action: SessionScheduleReconnectAction;
};

// @table:decisions module=session_lifecycle_policy_chips object=SessionScheduleReconnectGate
export const SESSION_SCHEDULE_RECONNECT_GATE_TABLE: readonly SessionScheduleReconnectRow[] = Object.freeze([
  {
    blockedByManualOrHost: true,
    retryable: undefined,
    autoReconnectAllowed: undefined,
    exceededMaxAttempts: undefined,
    action: 'drop-manual-or-hostless',
  },
  {
    blockedByManualOrHost: false,
    retryable: false,
    autoReconnectAllowed: undefined,
    exceededMaxAttempts: undefined,
    action: 'fail-non-retryable',
  },
  {
    blockedByManualOrHost: false,
    retryable: true,
    autoReconnectAllowed: false,
    exceededMaxAttempts: undefined,
    action: 'park-idle-blocked',
  },
  {
    blockedByManualOrHost: false,
    retryable: true,
    autoReconnectAllowed: true,
    exceededMaxAttempts: true,
    action: 'fail-max-attempts',
  },
  {
    blockedByManualOrHost: false,
    retryable: true,
    autoReconnectAllowed: true,
    exceededMaxAttempts: false,
    action: 'arm-reconnect-attempt',
  },]);

export interface SessionScheduleReconnectGateInput {
  readonly isManualClosed: boolean;
  readonly hasTransportHost: boolean;
  readonly retryable: boolean;
  readonly autoReconnectAllowed: boolean;
  readonly existingAttempt: number;
  readonly existingNextDelayMs: number | null;
  readonly resetAttempt?: boolean;
  readonly immediate?: boolean;
  readonly maxAttempts?: number;
}

export interface SessionScheduleReconnectGateOutput {
  readonly action: SessionScheduleReconnectAction;
  readonly nextAttempt: number;
  readonly nextDelayMs: number | null;
}

export const SESSION_SCHEDULE_RECONNECT_COLD_SLOT = Object.freeze({
  table: SESSION_SCHEDULE_RECONNECT_GATE_TABLE,
  maxReconnectAttempts: MAX_RECONNECT_ATTEMPTS,
});

export const SESSION_SCHEDULE_RECONNECT_GATE_CHIPS: CompositeChip<
  typeof SESSION_SCHEDULE_RECONNECT_COLD_SLOT,
  SessionScheduleReconnectGateInput,
  SessionScheduleReconnectGateOutput
> = bindTypedChips(
  'session.schedule_reconnect_gate.chips',
  'schedule_reconnect_request',
  'schedule_reconnect_decision',
  [
    chip<
      typeof SESSION_SCHEDULE_RECONNECT_COLD_SLOT,
      SessionScheduleReconnectGateInput,
      {
        readonly blockedByManualOrHost: boolean;
        readonly retryable: boolean;
        readonly autoReconnectAllowed: boolean;
        readonly nextAttempt: number;
        readonly nextDelayMs: number | null;
        readonly exceededMaxAttempts: boolean;
      }
    >(
      'evaluate_reconnect_budget_and_eligibility',
      'schedule_reconnect_request',
      'evaluated_reconnect_eligibility',
      'Pure',
      (ctx, input) => {
        const nextAttempt = input.resetAttempt ? 0 : input.existingAttempt;
        const nextDelayMs = input.immediate ? 0 : input.existingNextDelayMs;
        const maxAttempts = input.maxAttempts ?? ctx.maxReconnectAttempts;
        return {
          blockedByManualOrHost: input.isManualClosed || !input.hasTransportHost,
          retryable: input.retryable,
          autoReconnectAllowed: input.autoReconnectAllowed,
          nextAttempt,
          nextDelayMs,
          exceededMaxAttempts: nextAttempt >= maxAttempts,
        };
      },
    ),
    chip<
      typeof SESSION_SCHEDULE_RECONNECT_COLD_SLOT,
      {
        readonly blockedByManualOrHost: boolean;
        readonly retryable: boolean;
        readonly autoReconnectAllowed: boolean;
        readonly nextAttempt: number;
        readonly nextDelayMs: number | null;
        readonly exceededMaxAttempts: boolean;
      },
      SessionScheduleReconnectGateOutput
    >(
      'decide_schedule_reconnect_action',
      'evaluated_reconnect_eligibility',
      'schedule_reconnect_decision',
      'Pure',
      (ctx, facts) => {
        const row = decideRow(ctx.table, (candidate) => (
          candidate.blockedByManualOrHost === facts.blockedByManualOrHost
          && (candidate.retryable === undefined || candidate.retryable === facts.retryable)
          && (
            candidate.autoReconnectAllowed === undefined
            || candidate.autoReconnectAllowed === facts.autoReconnectAllowed
          )
          && (
            candidate.exceededMaxAttempts === undefined
            || candidate.exceededMaxAttempts === facts.exceededMaxAttempts
          )
        ));
        return {
          action: row.action,
          nextAttempt: facts.nextAttempt,
          nextDelayMs: facts.nextDelayMs,
        };
      },
    ),
  ],
);

// ---------------------------------------------------------------------------
// Diagnostic Reconnect Host Probe Helper
// ---------------------------------------------------------------------------

export type ReconnectHostProbeAndFallbackOptions = {
  sessionId: string;
  host: Host;
  attempt: number;
  probe?: (bridgeHost: string, bridgePort: number) => Promise<boolean>;
  writeHost?: (sessionId: string, host: Host) => void;
  updateSessionSync: (id: string, updates: Partial<Session>) => void;
  queueReconnectTransportOpenIntent: (sessionId: string, host: Host) => void;
  recordReconnectHostProbe?: (result: {
    sessionId: string;
    candidates: Array<{
      bridgeHost: string;
      bridgePort: number;
      reachable: boolean;
    }>;
  }) => void;
  refreshStore: SessionReconnectStore;
  isManualClosed: () => boolean;
  deleteRuntime: () => void;
};

export async function executeReconnectHostProbeAndFallback(
  options: ReconnectHostProbeAndFallbackOptions,
) {
  const fallback = buildReconnectHostFallback(options.host);
  const candidates = fallback.candidates;
  if (candidates.length === 0) {
    options.queueReconnectTransportOpenIntent(options.sessionId, options.host);
    return;
  }

  if (options.isManualClosed()) {
    options.deleteRuntime();
    return;
  }

  options.queueReconnectTransportOpenIntent(options.sessionId, options.host);

  const probe =
    options.probe
    ?? (async (bridgeHost: string, bridgePort: number) => {
      const result = await probeHostReachable(bridgeHost, bridgePort, {
        protocol: 'http',
        timeoutMs: 1500,
      });
      return result.reachable;
    });

  void Promise.all(
    candidates.map(
      async (candidate): Promise<{ candidate: ReconnectHostCandidate; reachable: boolean }> => {
        if (options.isManualClosed()) {
          return { candidate, reachable: false };
        }
        try {
          return {
            candidate,
            reachable: await probe(candidate.bridgeHost, candidate.bridgePort),
          };
        } catch {
          return { candidate, reachable: false };
        }
      },
    ),
  ).then((probeResults) => {
    if (options.isManualClosed()) {
      return;
    }
    options.recordReconnectHostProbe?.({
      sessionId: options.sessionId,
      candidates: probeResults.map(({ candidate, reachable }) => ({
        bridgeHost: candidate.bridgeHost,
        bridgePort: candidate.bridgePort,
        reachable,
      })),
    });
  });
}
