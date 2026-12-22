// @policy-table
import { evalNetworkWasm } from '@zterm/shared';

interface WasmSessionChip<TTable, THotInput, TOutput> {
  run(table: TTable, input: THotInput): TOutput;
}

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
    fingerprintChanged: true,
    mode: 'generation-changed-fail-sweep',
  },
  {
    foreground: true,
    fingerprintChanged: false,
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
  },
]);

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

export const TARGET_NETWORK_SIGNAL_SWEEP_CHIPS: WasmSessionChip<typeof TARGET_NETWORK_SIGNAL_SWEEP_TABLE, TargetNetworkSignalSweepInput, TargetNetworkSignalSweepOutput> = {
  run(table, input) {
    return evalNetworkWasm<{ table: typeof TARGET_NETWORK_SIGNAL_SWEEP_TABLE; input: TargetNetworkSignalSweepInput }, TargetNetworkSignalSweepOutput>('android_session_target_network_signal_sweep', { table, input });
  },
};

// ---------------------------------------------------------------------------
// 2. Target Network Probe Socket Admission (@table:decisions + CompositeChip)
// ---------------------------------------------------------------------------

export type TargetNetworkProbeAdmissionAction =
  | 'skip-missing-or-service-socket'
  | 'skip-foreground-connecting'
  | 'retire-stale-foreground-connecting'
  | 'probe-foreground-open'
  | 'execute-target-probe';

export type TargetNetworkProbeAdmissionRow = {
  readonly eligibleClientSocket: boolean;
  readonly foreground: boolean | undefined;
  readonly isConnecting: boolean | undefined;
  readonly isStaleConnecting?: boolean | undefined;
  readonly isSocketOpen: boolean | undefined;
  readonly action: TargetNetworkProbeAdmissionAction;
};

// @table:decisions module=session_transport_orchestration_chips object=TargetNetworkProbeTargetAdmission
export const TARGET_NETWORK_PROBE_ADMISSION_TABLE: readonly TargetNetworkProbeAdmissionRow[] = Object.freeze([
  {
    eligibleClientSocket: false,
    foreground: undefined,
    isConnecting: undefined,
    isStaleConnecting: undefined,
    isSocketOpen: undefined,
    action: 'skip-missing-or-service-socket',
  },
  {
    eligibleClientSocket: true,
    foreground: false,
    isConnecting: undefined,
    isStaleConnecting: undefined,
    isSocketOpen: undefined,
    action: 'execute-target-probe',
  },
  {
    eligibleClientSocket: true,
    foreground: true,
    isConnecting: true,
    isStaleConnecting: true,
    isSocketOpen: undefined,
    action: 'retire-stale-foreground-connecting',
  },
  {
    eligibleClientSocket: true,
    foreground: true,
    isConnecting: true,
    isStaleConnecting: false,
    isSocketOpen: undefined,
    action: 'skip-foreground-connecting',
  },
  {
    eligibleClientSocket: true,
    foreground: true,
    isConnecting: false,
    isStaleConnecting: undefined,
    isSocketOpen: true,
    action: 'probe-foreground-open',
  },
  {
    eligibleClientSocket: true,
    foreground: true,
    isConnecting: false,
    isStaleConnecting: undefined,
    isSocketOpen: false,
    action: 'execute-target-probe',
  },
]);

export interface TargetNetworkProbeAdmissionInput {
  readonly hasSocket: boolean;
  readonly isServiceOwned: boolean;
  readonly foreground: boolean;
  readonly hasProbeStandbyPaths?: boolean;
  readonly isStaleConnecting?: boolean;
  readonly readyState: number;
  readonly connectingStateValue: number;
  readonly openStateValue: number;
}

export const TARGET_NETWORK_PROBE_ADMISSION_CHIPS: WasmSessionChip<typeof TARGET_NETWORK_PROBE_ADMISSION_TABLE, TargetNetworkProbeAdmissionInput, TargetNetworkProbeAdmissionAction> = {
  run(table, input) {
    return evalNetworkWasm<{ table: typeof TARGET_NETWORK_PROBE_ADMISSION_TABLE; input: TargetNetworkProbeAdmissionInput }, TargetNetworkProbeAdmissionAction>('android_session_target_network_probe_admission', { table, input });
  },
};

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

export const TARGET_NETWORK_PROBE_FAILURE_ROUTE_CHIPS: WasmSessionChip<typeof TARGET_NETWORK_PROBE_FAILURE_ROUTE_TABLE, TargetNetworkProbeFailureRouteInput, TargetNetworkProbeFailureRouteAction> = {
  run(table, input) {
    return evalNetworkWasm<{ table: typeof TARGET_NETWORK_PROBE_FAILURE_ROUTE_TABLE; input: TargetNetworkProbeFailureRouteInput }, TargetNetworkProbeFailureRouteAction>('android_session_target_network_probe_failure_route', { table, input });
  },
};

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

export const SESSION_LIVE_BUFFER_ADMISSION_CHIPS: WasmSessionChip<typeof SESSION_LIVE_BUFFER_ADMISSION_TABLE, SessionLiveBufferAdmissionInput, SessionLiveBufferAdmissionOutput> = {
  run(table, input) {
    return evalNetworkWasm<{ table: typeof SESSION_LIVE_BUFFER_ADMISSION_TABLE; input: SessionLiveBufferAdmissionInput }, SessionLiveBufferAdmissionOutput>('android_session_session_live_buffer_admission', { table, input });
  },
};
