import { TARGET_NETWORK_SIGNAL_SWEEP_TABLE, TARGET_NETWORK_PROBE_ADMISSION_TABLE, TARGET_NETWORK_PROBE_FAILURE_ROUTE_TABLE, SESSION_LIVE_BUFFER_ADMISSION_TABLE } from './session-transport-orchestration-chips.tables.generated';
// @policy-table
import { networkWasmChip } from '@zterm/shared';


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

export const TARGET_NETWORK_SIGNAL_SWEEP_CHIPS = networkWasmChip<typeof TARGET_NETWORK_SIGNAL_SWEEP_TABLE, TargetNetworkSignalSweepInput, TargetNetworkSignalSweepOutput>('android_session_target_network_signal_sweep');;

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

export const TARGET_NETWORK_PROBE_ADMISSION_CHIPS = networkWasmChip<typeof TARGET_NETWORK_PROBE_ADMISSION_TABLE, TargetNetworkProbeAdmissionInput, TargetNetworkProbeAdmissionAction>('android_session_target_network_probe_admission');;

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


export interface TargetNetworkProbeFailureRouteInput {
  readonly foreground: boolean;
  readonly failureType: string;
}

export const TARGET_NETWORK_PROBE_FAILURE_ROUTE_CHIPS = networkWasmChip<typeof TARGET_NETWORK_PROBE_FAILURE_ROUTE_TABLE, TargetNetworkProbeFailureRouteInput, TargetNetworkProbeFailureRouteAction>('android_session_target_network_probe_failure_route');;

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


export interface SessionLiveBufferAdmissionInput {
  readonly isActiveOrLive: boolean;
  readonly sessionExists: boolean;
  readonly hasLocalWindow: boolean;
}

export interface SessionLiveBufferAdmissionOutput {
  readonly action: SessionLiveBufferAdmissionAction;
  readonly accepted: boolean;
}

export const SESSION_LIVE_BUFFER_ADMISSION_CHIPS = networkWasmChip<typeof SESSION_LIVE_BUFFER_ADMISSION_TABLE, SessionLiveBufferAdmissionInput, SessionLiveBufferAdmissionOutput>('android_session_session_live_buffer_admission');;

export { TARGET_NETWORK_SIGNAL_SWEEP_TABLE, TARGET_NETWORK_PROBE_ADMISSION_TABLE, TARGET_NETWORK_PROBE_FAILURE_ROUTE_TABLE, SESSION_LIVE_BUFFER_ADMISSION_TABLE };
