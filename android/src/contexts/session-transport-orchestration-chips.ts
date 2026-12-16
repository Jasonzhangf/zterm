import {
  bindTypedChips,
  chip,
  decideRow,
  type CompositeChip,
} from '@zterm/shared';

// ---------------------------------------------------------------------------
// 1. Target Network Signal Sweep Plan (@table:decisions + CompositeChip)
// ---------------------------------------------------------------------------

export type TargetNetworkSignalSweepMode =
  | 'foreground-standby-probe-sweep'
  | 'generation-changed-fail-sweep'
  | 'background-probe-sweep';

export type TargetNetworkSignalSweepRow = {
  readonly foreground: boolean;
  readonly fingerprintChanged: boolean | undefined;
  readonly mode: TargetNetworkSignalSweepMode;
};

// @table:decisions module=session_transport_orchestration_chips object=TargetNetworkSignalSweepPlan
export const TARGET_NETWORK_SIGNAL_SWEEP_TABLE: readonly TargetNetworkSignalSweepRow[] = Object.freeze([
  {
    foreground: true,
    fingerprintChanged: undefined,
    mode: 'foreground-standby-probe-sweep',
  },
  {
    foreground: false,
    fingerprintChanged: true,
    mode: 'generation-changed-fail-sweep',
  },
  {
    foreground: false,
    fingerprintChanged: false,
    mode: 'background-probe-sweep',
  },]);

export interface TargetNetworkSignalSweepInput {
  readonly source: string;
  readonly connected?: boolean;
  readonly fingerprintChanged?: boolean;
  readonly networkGeneration?: number | string | null;
}

export interface TargetNetworkSignalSweepOutput {
  readonly mode: TargetNetworkSignalSweepMode;
  readonly foreground: boolean;
  readonly shouldWakeReconnects: boolean;
  readonly generationFailureMessage: string;
}

export const TARGET_NETWORK_SIGNAL_SWEEP_CHIPS: CompositeChip<
  typeof TARGET_NETWORK_SIGNAL_SWEEP_TABLE,
  TargetNetworkSignalSweepInput,
  TargetNetworkSignalSweepOutput
> = bindTypedChips(
  'session_transport.network_signal_sweep.chips',
  'target_network_signal_observation',
  'target_network_signal_sweep_plan',
  [
    chip<
      typeof TARGET_NETWORK_SIGNAL_SWEEP_TABLE,
      TargetNetworkSignalSweepInput,
      {
        readonly foreground: boolean;
        readonly fingerprintChanged: boolean;
        readonly shouldWakeReconnects: boolean;
        readonly generationFailureMessage: string;
      }
    >(
      'normalize_network_signal_sweep_facts',
      'target_network_signal_observation',
      'normalized_network_signal_facts',
      'Pure',
      (_ctx, input) => ({
        foreground: input.source === 'foreground-resume',
        fingerprintChanged: input.fingerprintChanged === true,
        shouldWakeReconnects: input.connected === true,
        generationFailureMessage: `client network generation changed to ${input.networkGeneration ?? 'unknown'}`,
      }),
    ),
    chip<
      typeof TARGET_NETWORK_SIGNAL_SWEEP_TABLE,
      {
        readonly foreground: boolean;
        readonly fingerprintChanged: boolean;
        readonly shouldWakeReconnects: boolean;
        readonly generationFailureMessage: string;
      },
      TargetNetworkSignalSweepOutput
    >(
      'decide_network_signal_sweep_mode',
      'normalized_network_signal_facts',
      'target_network_signal_sweep_plan',
      'Pure',
      (table, facts) => ({
        mode: decideRow(table,
          (row) =>
            row.foreground === facts.foreground
            && (
              row.fingerprintChanged === undefined
              || row.fingerprintChanged === facts.fingerprintChanged
            ),
        ).mode,
        foreground: facts.foreground,
        shouldWakeReconnects: facts.shouldWakeReconnects,
        generationFailureMessage: facts.generationFailureMessage,
      }),
    ),
  ],
);

// ---------------------------------------------------------------------------
// 2. Target Network Probe Socket Admission (@table:decisions + CompositeChip)
// ---------------------------------------------------------------------------

export type TargetNetworkProbeAdmissionAction =
  | 'skip-missing-or-service-socket'
  | 'skip-foreground-connecting-or-no-standby'
  | 'probe-foreground-open-standby-gate'
  | 'execute-target-probe';

export type TargetNetworkProbeAdmissionRow = {
  readonly eligibleClientSocket: boolean;
  readonly foreground: boolean | undefined;
  readonly missingStandbyOrConnecting: boolean | undefined;
  readonly isSocketOpen: boolean | undefined;
  readonly action: TargetNetworkProbeAdmissionAction;
};

// @table:decisions module=session_transport_orchestration_chips object=TargetNetworkProbeTargetAdmission
export const TARGET_NETWORK_PROBE_ADMISSION_TABLE: readonly TargetNetworkProbeAdmissionRow[] = Object.freeze([
  {
    eligibleClientSocket: false,
    foreground: undefined,
    missingStandbyOrConnecting: undefined,
    isSocketOpen: undefined,
    action: 'skip-missing-or-service-socket',
  },
  {
    eligibleClientSocket: true,
    foreground: false,
    missingStandbyOrConnecting: undefined,
    isSocketOpen: undefined,
    action: 'execute-target-probe',
  },
  {
    eligibleClientSocket: true,
    foreground: true,
    missingStandbyOrConnecting: true,
    isSocketOpen: undefined,
    action: 'skip-foreground-connecting-or-no-standby',
  },
  {
    eligibleClientSocket: true,
    foreground: true,
    missingStandbyOrConnecting: false,
    isSocketOpen: true,
    action: 'probe-foreground-open-standby-gate',
  },
  {
    eligibleClientSocket: true,
    foreground: true,
    missingStandbyOrConnecting: false,
    isSocketOpen: false,
    action: 'execute-target-probe',
  },]);

export interface TargetNetworkProbeAdmissionInput {
  readonly hasSocket: boolean;
  readonly isServiceOwned: boolean;
  readonly foreground: boolean;
  readonly hasProbeStandbyPaths: boolean;
  readonly readyState: number;
  readonly connectingStateValue: number;
  readonly openStateValue: number;
}

export const TARGET_NETWORK_PROBE_ADMISSION_CHIPS: CompositeChip<
  typeof TARGET_NETWORK_PROBE_ADMISSION_TABLE,
  TargetNetworkProbeAdmissionInput,
  TargetNetworkProbeAdmissionAction
> = bindTypedChips(
  'session_transport.network_probe_admission.chips',
  'target_probe_socket_context',
  'target_probe_admission_action',
  [
    chip<
      typeof TARGET_NETWORK_PROBE_ADMISSION_TABLE,
      TargetNetworkProbeAdmissionInput,
      {
        readonly eligibleClientSocket: boolean;
        readonly foreground: boolean;
        readonly missingStandbyOrConnecting: boolean;
        readonly isSocketOpen: boolean;
      }
    >(
      'inspect_target_socket_ownership_and_ready_state',
      'target_probe_socket_context',
      'normalized_probe_admission_facts',
      'Pure',
      (_ctx, input) => ({
        eligibleClientSocket: input.hasSocket && !input.isServiceOwned,
        foreground: input.foreground,
        missingStandbyOrConnecting:
          !input.hasProbeStandbyPaths || input.readyState === input.connectingStateValue,
        isSocketOpen: input.readyState === input.openStateValue,
      }),
    ),
    chip<
      typeof TARGET_NETWORK_PROBE_ADMISSION_TABLE,
      {
        readonly eligibleClientSocket: boolean;
        readonly foreground: boolean;
        readonly missingStandbyOrConnecting: boolean;
        readonly isSocketOpen: boolean;
      },
      TargetNetworkProbeAdmissionAction
    >(
      'decide_target_probe_admission',
      'normalized_probe_admission_facts',
      'target_probe_admission_action',
      'Pure',
      (table, facts) =>
        decideRow(table,
          (row) =>
            row.eligibleClientSocket === facts.eligibleClientSocket
            && (row.foreground === undefined || row.foreground === facts.foreground)
            && (
              row.missingStandbyOrConnecting === undefined
              || row.missingStandbyOrConnecting === facts.missingStandbyOrConnecting
            )
            && (row.isSocketOpen === undefined || row.isSocketOpen === facts.isSocketOpen),
        ).action,
    ),
  ],
);

// ---------------------------------------------------------------------------
// 3. Target Network Probe Failure Route (@table:decisions + CompositeChip)
// ---------------------------------------------------------------------------

export type TargetNetworkProbeFailureRouteAction =
  | 'log-inconclusive-background-timeout'
  | 'submit-native-snapshot-probe-error'
  | 'submit-target-socket-failure';

export type TargetNetworkProbeFailureRouteRow = {
  readonly isInconclusiveBackgroundTimeout: boolean;
  readonly isNativeSnapshotError: boolean | undefined;
  readonly action: TargetNetworkProbeFailureRouteAction;
};

// @table:decisions module=session_transport_orchestration_chips object=TargetNetworkProbeFailureRoute
export const TARGET_NETWORK_PROBE_FAILURE_ROUTE_TABLE: readonly TargetNetworkProbeFailureRouteRow[] = Object.freeze([
  {
    isInconclusiveBackgroundTimeout: true,
    isNativeSnapshotError: undefined,
    action: 'log-inconclusive-background-timeout',
  },
  {
    isInconclusiveBackgroundTimeout: false,
    isNativeSnapshotError: true,
    action: 'submit-native-snapshot-probe-error',
  },
  {
    isInconclusiveBackgroundTimeout: false,
    isNativeSnapshotError: false,
    action: 'submit-target-socket-failure',
  },]);

export interface TargetNetworkProbeFailureRouteInput {
  readonly foreground: boolean;
  readonly failureType: string;
}

export const TARGET_NETWORK_PROBE_FAILURE_ROUTE_CHIPS: CompositeChip<
  typeof TARGET_NETWORK_PROBE_FAILURE_ROUTE_TABLE,
  TargetNetworkProbeFailureRouteInput,
  TargetNetworkProbeFailureRouteAction
> = bindTypedChips(
  'session_transport.network_probe_failure_route.chips',
  'target_probe_failure_context',
  'target_probe_failure_route_action',
  [
    chip<
      typeof TARGET_NETWORK_PROBE_FAILURE_ROUTE_TABLE,
      TargetNetworkProbeFailureRouteInput,
      {
        readonly isInconclusiveBackgroundTimeout: boolean;
        readonly isNativeSnapshotError: boolean;
      }
    >(
      'classify_target_probe_failure_kind',
      'target_probe_failure_context',
      'classified_probe_failure_facts',
      'Pure',
      (_ctx, input) => ({
        isInconclusiveBackgroundTimeout:
          !input.foreground && input.failureType === 'TargetNetworkProbeError01GenerationTimeout',
        isNativeSnapshotError:
          input.failureType === 'TargetNetworkProbeError04NativeSnapshot',
      }),
    ),
    chip<
      typeof TARGET_NETWORK_PROBE_FAILURE_ROUTE_TABLE,
      {
        readonly isInconclusiveBackgroundTimeout: boolean;
        readonly isNativeSnapshotError: boolean;
      },
      TargetNetworkProbeFailureRouteAction
    >(
      'decide_target_probe_failure_route',
      'classified_probe_failure_facts',
      'target_probe_failure_route_action',
      'Pure',
      (table, facts) =>
        decideRow(table,
          (row) =>
            row.isInconclusiveBackgroundTimeout === facts.isInconclusiveBackgroundTimeout
            && (
              row.isNativeSnapshotError === undefined
              || row.isNativeSnapshotError === facts.isNativeSnapshotError
            ),
        ).action,
    ),
  ],
);

// ---------------------------------------------------------------------------
// 4. Session Live Buffer Admission Policy (@table:decisions + CompositeChip)
// ---------------------------------------------------------------------------

export type SessionLiveBufferAdmissionAction =
  | 'accept-active-or-live'
  | 'reject-missing-session'
  | 'accept-cold-without-local-window'
  | 'reject-inactive-with-local-window';

export type SessionLiveBufferAdmissionRow = {
  readonly isActiveOrLive: boolean;
  readonly sessionExists: boolean | undefined;
  readonly hasLocalWindow: boolean | undefined;
  readonly action: SessionLiveBufferAdmissionAction;
  readonly accepted: boolean;
};

// @table:decisions module=session_transport_orchestration_chips object=SessionLiveBufferAdmissionPolicy
export const SESSION_LIVE_BUFFER_ADMISSION_TABLE: readonly SessionLiveBufferAdmissionRow[] = Object.freeze([
  {
    isActiveOrLive: true,
    sessionExists: undefined,
    hasLocalWindow: undefined,
    action: 'accept-active-or-live',
    accepted: true,
  },
  {
    isActiveOrLive: false,
    sessionExists: false,
    hasLocalWindow: undefined,
    action: 'reject-missing-session',
    accepted: false,
  },
  {
    isActiveOrLive: false,
    sessionExists: true,
    hasLocalWindow: false,
    action: 'accept-cold-without-local-window',
    accepted: true,
  },
  {
    isActiveOrLive: false,
    sessionExists: true,
    hasLocalWindow: true,
    action: 'reject-inactive-with-local-window',
    accepted: false,
  },]);

export interface SessionLiveBufferAdmissionInput {
  readonly isActiveOrLive: boolean;
  readonly sessionExists: boolean;
  readonly hasLocalWindow: boolean;
}

export interface SessionLiveBufferAdmissionOutput {
  readonly action: SessionLiveBufferAdmissionAction;
  readonly accepted: boolean;
}

export const SESSION_LIVE_BUFFER_ADMISSION_CHIPS: CompositeChip<
  typeof SESSION_LIVE_BUFFER_ADMISSION_TABLE,
  SessionLiveBufferAdmissionInput,
  SessionLiveBufferAdmissionOutput
> = bindTypedChips(
  'session_transport.live_buffer_admission.chips',
  'session_live_buffer_context',
  'session_live_buffer_admission',
  [
    chip<
      typeof SESSION_LIVE_BUFFER_ADMISSION_TABLE,
      SessionLiveBufferAdmissionInput,
      SessionLiveBufferAdmissionInput
    >(
      'normalize_session_live_buffer_facts',
      'session_live_buffer_context',
      'normalized_live_buffer_facts',
      'Pure',
      (_ctx, input) => input,
    ),
    chip<
      typeof SESSION_LIVE_BUFFER_ADMISSION_TABLE,
      SessionLiveBufferAdmissionInput,
      SessionLiveBufferAdmissionOutput
    >(
      'decide_session_live_buffer_admission',
      'normalized_live_buffer_facts',
      'session_live_buffer_admission',
      'Pure',
      (table, facts) => {
        const row = decideRow(table,
          (candidate) =>
            candidate.isActiveOrLive === facts.isActiveOrLive
            && (
              candidate.sessionExists === undefined
              || candidate.sessionExists === facts.sessionExists
            )
            && (
              candidate.hasLocalWindow === undefined
              || candidate.hasLocalWindow === facts.hasLocalWindow
            ),
        );
        return {
          action: row.action,
          accepted: row.accepted,
        };
      },
    ),
  ],
);
