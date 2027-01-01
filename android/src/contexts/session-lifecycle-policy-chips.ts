// @policy-table
import { networkWasmChip } from '@zterm/shared';
import { makeV3Chip } from '@zterm/shared/chips/v3-chip-wasm';
import type { ReconnectHostCandidate } from '../lib/reconnect-host-fallback';
import { buildReconnectHostFallback } from '../lib/reconnect-host-fallback';
import { probeHostReachable } from '../lib/reconnect-host-probe';
import type { SessionReconnectStore } from '../lib/session-reconnect-store';
import type { Host, Session } from '../lib/types';
import {
  SESSION_CLOSE_DISPOSITION_TABLE,
  SESSION_CONNECT_REUSE_DISPOSITION_TABLE,
  SESSION_SCHEDULE_RECONNECT_GATE_TABLE,
} from './session-lifecycle-policy-chips.tables.generated';

const evalDiagSession = makeV3Chip<Record<string, unknown>, Record<string, unknown>>(
  'diagnostics_session_eval',
);

function pickBool<T>(flag: boolean, whenTrue: T, whenFalse: T): T {
  const table: Record<'true' | 'false', T> = { true: whenTrue, false: whenFalse };
  return table[String(flag) as 'true' | 'false'];
}

function callBool<T>(flag: boolean, whenTrue: { (): T }, whenFalse: { (): T }): T {
  return pickBool(flag, whenTrue, whenFalse)();
}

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

export const SESSION_CONNECT_REUSE_DISPOSITION_CHIPS = networkWasmChip<typeof SESSION_CONNECT_REUSE_DISPOSITION_TABLE, SessionConnectReuseChipInput, SessionConnectReuseChipOutput>('android_session_session_connect_reuse');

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

export const SESSION_CLOSE_DISPOSITION_CHIPS = networkWasmChip<typeof SESSION_CLOSE_DISPOSITION_TABLE, SessionCloseDispositionInput, SessionCloseDispositionOutput>('android_session_session_close_disposition');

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

export const SESSION_SCHEDULE_RECONNECT_GATE_CHIPS = networkWasmChip<typeof SESSION_SCHEDULE_RECONNECT_COLD_SLOT, SessionScheduleReconnectGateInput, SessionScheduleReconnectGateOutput>('android_session_session_schedule_reconnect');

// ---------------------------------------------------------------------------
// Diagnostic Reconnect Host Probe Helper
// ---------------------------------------------------------------------------

export type ReconnectHostProbeAndFallbackOptions = {
  sessionId: string;
  host: Host;
  attempt: number;
  probe?: { (bridgeHost: string, bridgePort: number): Promise<boolean> };
  writeHost?: { (sessionId: string, host: Host): void };
  updateSessionSync: { (id: string, updates: Partial<Session>): void };
  queueReconnectTransportOpenIntent: { (sessionId: string, host: Host): void };
  recordReconnectHostProbe?: {
    (result: {
      sessionId: string;
      candidates: Array<{
        bridgeHost: string;
        bridgePort: number;
        reachable: boolean;
      }>;
    }): void;
  };
  refreshStore: SessionReconnectStore;
  isManualClosed: { (): boolean };
  deleteRuntime: { (): void };
};

async function defaultHttpProbe(bridgeHost: string, bridgePort: number): Promise<boolean> {
  const result = await probeHostReachable(bridgeHost, bridgePort, {
    protocol: 'http',
    timeoutMs: 1500,
  });
  return result.reachable;
}

async function probeCandidates(
  candidates: readonly ReconnectHostCandidate[],
  probe: { (bridgeHost: string, bridgePort: number): Promise<boolean> },
  isManualClosed: { (): boolean },
): Promise<Array<{ bridgeHost: string; bridgePort: number; reachable: boolean }>> {
  const promises: Array<Promise<{ bridgeHost: string; bridgePort: number; reachable: boolean }>> = [];
  function pushAll(index: number): void {
    callBool(
      index >= candidates.length,
      function done() {},
      function step() {
        const candidate = candidates[index]!;
        async function runOne(): Promise<{ bridgeHost: string; bridgePort: number; reachable: boolean }> {
          try {
            const reachable = await callBool(
              isManualClosed(),
              async function closed() { return false; },
              async function active() { return probe(candidate.bridgeHost, candidate.bridgePort); },
            );
            return { bridgeHost: candidate.bridgeHost, bridgePort: candidate.bridgePort, reachable };
          } catch {
            return { bridgeHost: candidate.bridgeHost, bridgePort: candidate.bridgePort, reachable: false };
          }
        }
        promises.push(runOne());
        pushAll(index + 1);
      },
    );
  }
  pushAll(0);
  return Promise.all(promises);
}

export async function executeReconnectHostProbeAndFallback(
  options: ReconnectHostProbeAndFallbackOptions,
) {
  const fallback = buildReconnectHostFallback(options.host);
  const candidates = fallback.candidates;
  const action = evalDiagSession({
    op: 'reconnect-probe-fallback',
    candidateCount: candidates.length,
    isManualClosed: options.isManualClosed(),
  }).action as 'queue-without-probe' | 'delete-manual-closed' | 'run-probe';

  const handlers: Record<typeof action, { (): void }> = {
    'queue-without-probe': function queueOnly() {
      options.queueReconnectTransportOpenIntent(options.sessionId, options.host);
    },
    'delete-manual-closed': function dropClosed() {
      options.deleteRuntime();
    },
    'run-probe': function runProbe() {
      options.queueReconnectTransportOpenIntent(options.sessionId, options.host);
      const probe = options.probe ?? defaultHttpProbe;
      function onProbed(results: Array<{ bridgeHost: string; bridgePort: number; reachable: boolean }>): void {
        callBool(
          options.isManualClosed(),
          function skip() {},
          function emit() {
            options.recordReconnectHostProbe?.({
              sessionId: options.sessionId,
              candidates: results,
            });
          },
        );
      }
      void probeCandidates(candidates, probe, options.isManualClosed).then(onProbed);
    },
  };
  handlers[action]();
  return undefined;
}

export {
  SESSION_CLOSE_DISPOSITION_TABLE,
  SESSION_CONNECT_REUSE_DISPOSITION_TABLE,
  SESSION_SCHEDULE_RECONNECT_GATE_TABLE,
};
