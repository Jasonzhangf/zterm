import {
  bindTypedChips,
  chip,
  decideRow,
  type CompositeChip,
} from '@zterm/shared';

// ---------------------------------------------------------------------------
// 1. Relay Machine Challenge Verification (@table:decisions + CompositeChip)
// ---------------------------------------------------------------------------

export type RelayChallengeConsumeDisposition =
  | 'reject-not-found'
  | 'reject-expired'
  | 'reject-invalid-proof'
  | 'accept-challenge';

export type RelayChallengeVerificationRow = {
  readonly challengeExists: boolean;
  readonly isExpired: boolean | undefined;
  readonly proofMatches: boolean | undefined;
  readonly disposition: RelayChallengeConsumeDisposition;
  readonly deleteStoredChallenge: boolean;
  readonly errorStatus: 404 | 410 | 403 | null;
  readonly errorCode: 'challenge_not_found' | 'challenge_expired' | 'challenge_invalid' | null;
  readonly errorMessage: string | null;
};

// @table:decisions module=relay_store_chips object=RelayMachineChallengeVerification
export const RELAY_CHALLENGE_VERIFICATION_TABLE: readonly RelayChallengeVerificationRow[] = Object.freeze([
  {
    challengeExists: false,
    isExpired: undefined,
    proofMatches: undefined,
    disposition: 'reject-not-found',
    deleteStoredChallenge: false,
    errorStatus: 404,
    errorCode: 'challenge_not_found',
    errorMessage: 'machine challenge was not found',
  },
  {
    challengeExists: true,
    isExpired: true,
    proofMatches: undefined,
    disposition: 'reject-expired',
    deleteStoredChallenge: true,
    errorStatus: 410,
    errorCode: 'challenge_expired',
    errorMessage: 'machine challenge has expired',
  },
  {
    challengeExists: true,
    isExpired: false,
    proofMatches: false,
    disposition: 'reject-invalid-proof',
    deleteStoredChallenge: true,
    errorStatus: 403,
    errorCode: 'challenge_invalid',
    errorMessage: 'machine challenge proof is invalid',
  },
  {
    challengeExists: true,
    isExpired: false,
    proofMatches: true,
    disposition: 'accept-challenge',
    deleteStoredChallenge: true,
    errorStatus: null,
    errorCode: null,
    errorMessage: null,
  },]);

export interface RelayChallengeConsumeInput {
  readonly storedChallenge: {
    readonly challenge: string;
    readonly expiresAt: string;
  } | null;
  readonly providedChallengeValue: string;
  readonly nowMs: number;
}

export interface RelayChallengeConsumeOutput {
  readonly disposition: RelayChallengeConsumeDisposition;
  readonly deleteStoredChallenge: boolean;
  readonly errorStatus: 404 | 410 | 403 | null;
  readonly errorCode: 'challenge_not_found' | 'challenge_expired' | 'challenge_invalid' | null;
  readonly errorMessage: string | null;
}

export const RELAY_CHALLENGE_CONSUME_CHIPS: CompositeChip<
  typeof RELAY_CHALLENGE_VERIFICATION_TABLE,
  RelayChallengeConsumeInput,
  RelayChallengeConsumeOutput
> = bindTypedChips(
  'relay_store.challenge_consume.chips',
  'relay_machine_challenge_attempt',
  'relay_machine_challenge_disposition',
  [
    chip<
      typeof RELAY_CHALLENGE_VERIFICATION_TABLE,
      RelayChallengeConsumeInput,
      {
        readonly challengeExists: boolean;
        readonly isExpired: boolean;
        readonly proofMatches: boolean;
      }
    >(
      'inspect_relay_machine_challenge_attempt',
      'relay_machine_challenge_attempt',
      'normalized_relay_challenge_facts',
      'Pure',
      (_ctx, input) => {
        const stored = input.storedChallenge;
        return {
          challengeExists: stored !== null,
          isExpired: stored ? Date.parse(stored.expiresAt) <= input.nowMs : false,
          proofMatches: stored ? stored.challenge === input.providedChallengeValue : false,
        };
      },
    ),
    chip<
      typeof RELAY_CHALLENGE_VERIFICATION_TABLE,
      {
        readonly challengeExists: boolean;
        readonly isExpired: boolean;
        readonly proofMatches: boolean;
      },
      RelayChallengeConsumeOutput
    >(
      'decide_relay_machine_challenge_disposition',
      'normalized_relay_challenge_facts',
      'relay_machine_challenge_disposition',
      'Pure',
      (table, facts) => {
        const row = decideRow(table,
          (candidate) =>
            candidate.challengeExists === facts.challengeExists
            && (
              candidate.isExpired === undefined
              || candidate.isExpired === facts.isExpired
            )
            && (
              candidate.proofMatches === undefined
              || candidate.proofMatches === facts.proofMatches
            ),
        );
        return {
          disposition: row.disposition,
          deleteStoredChallenge: row.deleteStoredChallenge,
          errorStatus: row.errorStatus,
          errorCode: row.errorCode,
          errorMessage: row.errorMessage,
        };
      },
    ),
  ],
);

// ---------------------------------------------------------------------------
// 2. Relay Offline Device Cleanup Policy (@table:decisions + CompositeChip)
// ---------------------------------------------------------------------------

export type RelayOfflineCleanupDisposition =
  | 'reject-not-owned'
  | 'mark-absent'
  | 'reject-stored-online'
  | 'reject-not-daemon'
  | 'reject-physically-online'
  | 'remove-offline-daemon';

export type RelayDeviceCleanupRejectReason = 'online' | 'not_owned' | 'not_daemon';

export type RelayOfflineDeviceCleanupRow = {
  readonly hasOwnedRows: boolean;
  readonly ownedByForeignAccount: boolean | undefined;
  readonly hasStoredConnectionFlag: boolean | undefined;
  readonly allRowsHaveDaemonHostId: boolean | undefined;
  readonly hasPhysicalSocketConnection: boolean | undefined;
  readonly disposition: RelayOfflineCleanupDisposition;
  readonly rejectReason: RelayDeviceCleanupRejectReason | null;
};

// @table:decisions module=relay_store_chips object=RelayOfflineDeviceCleanupPolicy
export const RELAY_OFFLINE_DEVICE_CLEANUP_TABLE: readonly RelayOfflineDeviceCleanupRow[] = Object.freeze([
  {
    hasOwnedRows: false,
    ownedByForeignAccount: true,
    hasStoredConnectionFlag: undefined,
    allRowsHaveDaemonHostId: undefined,
    hasPhysicalSocketConnection: undefined,
    disposition: 'reject-not-owned',
    rejectReason: 'not_owned',
  },
  {
    hasOwnedRows: false,
    ownedByForeignAccount: false,
    hasStoredConnectionFlag: undefined,
    allRowsHaveDaemonHostId: undefined,
    hasPhysicalSocketConnection: undefined,
    disposition: 'mark-absent',
    rejectReason: null,
  },
  {
    hasOwnedRows: true,
    ownedByForeignAccount: undefined,
    hasStoredConnectionFlag: true,
    allRowsHaveDaemonHostId: undefined,
    hasPhysicalSocketConnection: undefined,
    disposition: 'reject-stored-online',
    rejectReason: 'online',
  },
  {
    hasOwnedRows: true,
    ownedByForeignAccount: undefined,
    hasStoredConnectionFlag: false,
    allRowsHaveDaemonHostId: false,
    hasPhysicalSocketConnection: undefined,
    disposition: 'reject-not-daemon',
    rejectReason: 'not_daemon',
  },
  {
    hasOwnedRows: true,
    ownedByForeignAccount: undefined,
    hasStoredConnectionFlag: false,
    allRowsHaveDaemonHostId: true,
    hasPhysicalSocketConnection: true,
    disposition: 'reject-physically-online',
    rejectReason: 'online',
  },
  {
    hasOwnedRows: true,
    ownedByForeignAccount: undefined,
    hasStoredConnectionFlag: false,
    allRowsHaveDaemonHostId: true,
    hasPhysicalSocketConnection: false,
    disposition: 'remove-offline-daemon',
    rejectReason: null,
  },]);

export interface RelayOfflineDeviceCleanupInput {
  readonly deviceId: string;
  readonly ownedRows: ReadonlyArray<{
    readonly clientConnected: boolean;
    readonly daemonConnected: boolean;
    readonly daemonHostId: string;
  }>;
  readonly ownedByForeignAccount: boolean;
  readonly isPhysicallyConnected: (deviceId: string, daemonHostId: string) => boolean;
}

export interface RelayOfflineDeviceCleanupOutput {
  readonly disposition: RelayOfflineCleanupDisposition;
  readonly rejectReason: RelayDeviceCleanupRejectReason | null;
}

export const RELAY_OFFLINE_DEVICE_CLEANUP_CHIPS: CompositeChip<
  typeof RELAY_OFFLINE_DEVICE_CLEANUP_TABLE,
  RelayOfflineDeviceCleanupInput,
  RelayOfflineDeviceCleanupOutput
> = bindTypedChips(
  'relay_store.offline_device_cleanup.chips',
  'relay_device_cleanup_candidate',
  'relay_device_cleanup_disposition',
  [
    chip<
      typeof RELAY_OFFLINE_DEVICE_CLEANUP_TABLE,
      RelayOfflineDeviceCleanupInput,
      {
        readonly hasOwnedRows: boolean;
        readonly ownedByForeignAccount: boolean;
        readonly hasStoredConnectionFlag: boolean;
        readonly allRowsHaveDaemonHostId: boolean;
        readonly hasPhysicalSocketConnection: boolean;
      }
    >(
      'inspect_relay_device_cleanup_eligibility',
      'relay_device_cleanup_candidate',
      'normalized_relay_device_cleanup_facts',
      'Pure',
      (_ctx, input) => {
        const hasOwnedRows = input.ownedRows.length > 0;
        const hasStoredConnectionFlag =
          hasOwnedRows
          && input.ownedRows.some(
            (device) => device.clientConnected || device.daemonConnected,
          );
        const allRowsHaveDaemonHostId =
          hasOwnedRows
          && !hasStoredConnectionFlag
          && input.ownedRows.every((device) => Boolean(device.daemonHostId));
        const hasPhysicalSocketConnection =
          hasOwnedRows
          && !hasStoredConnectionFlag
          && allRowsHaveDaemonHostId
          && input.ownedRows.some((device) =>
            input.isPhysicallyConnected(input.deviceId, device.daemonHostId),
          );
        return {
          hasOwnedRows,
          ownedByForeignAccount: input.ownedByForeignAccount,
          hasStoredConnectionFlag,
          allRowsHaveDaemonHostId,
          hasPhysicalSocketConnection,
        };
      },
    ),
    chip<
      typeof RELAY_OFFLINE_DEVICE_CLEANUP_TABLE,
      {
        readonly hasOwnedRows: boolean;
        readonly ownedByForeignAccount: boolean;
        readonly hasStoredConnectionFlag: boolean;
        readonly allRowsHaveDaemonHostId: boolean;
        readonly hasPhysicalSocketConnection: boolean;
      },
      RelayOfflineDeviceCleanupOutput
    >(
      'decide_relay_device_cleanup_disposition',
      'normalized_relay_device_cleanup_facts',
      'relay_device_cleanup_disposition',
      'Pure',
      (table, facts) => {
        const row = decideRow(table,
          (candidate) =>
            candidate.hasOwnedRows === facts.hasOwnedRows
            && (
              candidate.ownedByForeignAccount === undefined
              || candidate.ownedByForeignAccount === facts.ownedByForeignAccount
            )
            && (
              candidate.hasStoredConnectionFlag === undefined
              || candidate.hasStoredConnectionFlag === facts.hasStoredConnectionFlag
            )
            && (
              candidate.allRowsHaveDaemonHostId === undefined
              || candidate.allRowsHaveDaemonHostId === facts.allRowsHaveDaemonHostId
            )
            && (
              candidate.hasPhysicalSocketConnection === undefined
              || candidate.hasPhysicalSocketConnection === facts.hasPhysicalSocketConnection
            ),
        );
        return {
          disposition: row.disposition,
          rejectReason: row.rejectReason,
        };
      },
    ),
  ],
);

// ---------------------------------------------------------------------------
// 3. Relay Machine Enroll Disposition (@table:decisions + CompositeChip)
// ---------------------------------------------------------------------------

export type RelayMachineEnrollDispositionKind =
  | 'reject-owned-by-other-account'
  | 'reject-proof-revoked'
  | 'reject-proof-device-conflict'
  | 'reuse-existing-machine-idempotent'
  | 'reject-device-already-enrolled'
  | 'create-new-active-machine';

export type RelayMachineEnrollRow = {
  readonly hasExistingProofMatch: boolean;
  readonly proofOwnedByCaller: boolean | undefined;
  readonly proofMachineActive: boolean | undefined;
  readonly proofBoundToSameDevice: boolean | undefined;
  readonly callerAlreadyHasDeviceEnrolled: boolean | undefined;
  readonly disposition: RelayMachineEnrollDispositionKind;
  readonly errorStatus: 409 | 403 | null;
  readonly errorCode:
    | 'machine_already_owned'
    | 'machine_revoked'
    | 'machine_device_conflict'
    | null;
  readonly errorMessage: string | null;
};

// @table:decisions module=relay_store_chips object=RelayMachineEnrollDisposition
export const RELAY_MACHINE_ENROLL_TABLE: readonly RelayMachineEnrollRow[] = Object.freeze([
  {
    hasExistingProofMatch: true,
    proofOwnedByCaller: false,
    proofMachineActive: undefined,
    proofBoundToSameDevice: undefined,
    callerAlreadyHasDeviceEnrolled: undefined,
    disposition: 'reject-owned-by-other-account',
    errorStatus: 409,
    errorCode: 'machine_already_owned',
    errorMessage: 'machine proof is already owned by another account',
  },
  {
    hasExistingProofMatch: true,
    proofOwnedByCaller: true,
    proofMachineActive: false,
    proofBoundToSameDevice: undefined,
    callerAlreadyHasDeviceEnrolled: undefined,
    disposition: 'reject-proof-revoked',
    errorStatus: 403,
    errorCode: 'machine_revoked',
    errorMessage: 'machine is revoked',
  },
  {
    hasExistingProofMatch: true,
    proofOwnedByCaller: true,
    proofMachineActive: true,
    proofBoundToSameDevice: false,
    callerAlreadyHasDeviceEnrolled: undefined,
    disposition: 'reject-proof-device-conflict',
    errorStatus: 409,
    errorCode: 'machine_device_conflict',
    errorMessage: 'machine proof is already bound to another deviceId',
  },
  {
    hasExistingProofMatch: true,
    proofOwnedByCaller: true,
    proofMachineActive: true,
    proofBoundToSameDevice: true,
    callerAlreadyHasDeviceEnrolled: undefined,
    disposition: 'reuse-existing-machine-idempotent',
    errorStatus: null,
    errorCode: null,
    errorMessage: null,
  },
  {
    hasExistingProofMatch: false,
    proofOwnedByCaller: undefined,
    proofMachineActive: undefined,
    proofBoundToSameDevice: undefined,
    callerAlreadyHasDeviceEnrolled: true,
    disposition: 'reject-device-already-enrolled',
    errorStatus: 409,
    errorCode: 'machine_device_conflict',
    errorMessage: 'deviceId is already enrolled for this account',
  },
  {
    hasExistingProofMatch: false,
    proofOwnedByCaller: undefined,
    proofMachineActive: undefined,
    proofBoundToSameDevice: undefined,
    callerAlreadyHasDeviceEnrolled: false,
    disposition: 'create-new-active-machine',
    errorStatus: null,
    errorCode: null,
    errorMessage: null,
  },]);

export interface RelayMachineEnrollInput {
  readonly callerUserId: string;
  readonly targetDeviceId: string;
  readonly existingByProof: {
    readonly ownerAccountId: string;
    readonly deviceId: string;
    readonly status: 'active' | 'revoked';
  } | null;
  readonly hasExistingAccountDeviceBinding: boolean;
}

export interface RelayMachineEnrollOutput {
  readonly disposition: RelayMachineEnrollDispositionKind;
  readonly errorStatus: 409 | 403 | null;
  readonly errorCode:
    | 'machine_already_owned'
    | 'machine_revoked'
    | 'machine_device_conflict'
    | null;
  readonly errorMessage: string | null;
}

export const RELAY_MACHINE_ENROLL_DECISION_CHIPS: CompositeChip<
  typeof RELAY_MACHINE_ENROLL_TABLE,
  RelayMachineEnrollInput,
  RelayMachineEnrollOutput
> = bindTypedChips(
  'relay_store.machine_enroll.chips',
  'relay_machine_enroll_context',
  'relay_machine_enroll_disposition',
  [
    chip<
      typeof RELAY_MACHINE_ENROLL_TABLE,
      RelayMachineEnrollInput,
      {
        readonly hasExistingProofMatch: boolean;
        readonly proofOwnedByCaller: boolean;
        readonly proofMachineActive: boolean;
        readonly proofBoundToSameDevice: boolean;
        readonly callerAlreadyHasDeviceEnrolled: boolean;
      }
    >(
      'inspect_relay_machine_enroll_conflicts',
      'relay_machine_enroll_context',
      'normalized_relay_machine_enroll_facts',
      'Pure',
      (_ctx, input) => {
        const proof = input.existingByProof;
        return {
          hasExistingProofMatch: proof !== null,
          proofOwnedByCaller: proof ? proof.ownerAccountId === input.callerUserId : false,
          proofMachineActive: proof ? proof.status === 'active' : false,
          proofBoundToSameDevice: proof ? proof.deviceId === input.targetDeviceId : false,
          callerAlreadyHasDeviceEnrolled: input.hasExistingAccountDeviceBinding,
        };
      },
    ),
    chip<
      typeof RELAY_MACHINE_ENROLL_TABLE,
      {
        readonly hasExistingProofMatch: boolean;
        readonly proofOwnedByCaller: boolean;
        readonly proofMachineActive: boolean;
        readonly proofBoundToSameDevice: boolean;
        readonly callerAlreadyHasDeviceEnrolled: boolean;
      },
      RelayMachineEnrollOutput
    >(
      'decide_relay_machine_enroll_disposition',
      'normalized_relay_machine_enroll_facts',
      'relay_machine_enroll_disposition',
      'Pure',
      (table, facts) => {
        const row = decideRow(table,
          (candidate) =>
            candidate.hasExistingProofMatch === facts.hasExistingProofMatch
            && (
              candidate.proofOwnedByCaller === undefined
              || candidate.proofOwnedByCaller === facts.proofOwnedByCaller
            )
            && (
              candidate.proofMachineActive === undefined
              || candidate.proofMachineActive === facts.proofMachineActive
            )
            && (
              candidate.proofBoundToSameDevice === undefined
              || candidate.proofBoundToSameDevice === facts.proofBoundToSameDevice
            )
            && (
              candidate.callerAlreadyHasDeviceEnrolled === undefined
              || candidate.callerAlreadyHasDeviceEnrolled === facts.callerAlreadyHasDeviceEnrolled
            ),
        );
        return {
          disposition: row.disposition,
          errorStatus: row.errorStatus,
          errorCode: row.errorCode,
          errorMessage: row.errorMessage,
        };
      },
    ),
  ],
);

// ---------------------------------------------------------------------------
// 4. Relay Machine Possession & Revoke Gate (@table:decisions + CompositeChip)
// ---------------------------------------------------------------------------

export type RelayMachineAccessOperation =
  | 'create-possession'
  | 'verify-possession'
  | 'revoke';

export type RelayMachineAccessDisposition =
  | 'reject-machine-not-found'
  | 'reject-machine-not-owned'
  | 'noop-already-revoked'
  | 'commit-revoke-machine'
  | 'reject-machine-revoked'
  | 'issue-possession-challenge'
  | 'reject-possession-invalid'
  | 'grant-possession-verified';

export type RelayMachineAccessGateRow = {
  readonly machineExists: boolean;
  readonly ownedByCaller: boolean | undefined;
  readonly operation: RelayMachineAccessOperation | undefined;
  readonly isActive: boolean | undefined;
  readonly tokenHashMatches: boolean | undefined;
  readonly disposition: RelayMachineAccessDisposition;
  readonly errorStatus: 404 | 403 | null;
  readonly errorCode:
    | 'machine_not_found'
    | 'machine_not_owned'
    | 'machine_revoked'
    | 'possession_invalid'
    | null;
  readonly errorMessage: string | null;
};

// @table:decisions module=relay_store_chips object=RelayMachinePossessionAndRevokeGate
export const RELAY_MACHINE_ACCESS_GATE_TABLE: readonly RelayMachineAccessGateRow[] = Object.freeze([
  {
    machineExists: false,
    ownedByCaller: undefined,
    operation: undefined,
    isActive: undefined,
    tokenHashMatches: undefined,
    disposition: 'reject-machine-not-found',
    errorStatus: 404,
    errorCode: 'machine_not_found',
    errorMessage: 'machine was not found',
  },
  {
    machineExists: true,
    ownedByCaller: false,
    operation: undefined,
    isActive: undefined,
    tokenHashMatches: undefined,
    disposition: 'reject-machine-not-owned',
    errorStatus: 403,
    errorCode: 'machine_not_owned',
    errorMessage: 'machine is not owned by this account',
  },
  {
    machineExists: true,
    ownedByCaller: true,
    operation: 'revoke',
    isActive: false,
    tokenHashMatches: undefined,
    disposition: 'noop-already-revoked',
    errorStatus: null,
    errorCode: null,
    errorMessage: null,
  },
  {
    machineExists: true,
    ownedByCaller: true,
    operation: 'revoke',
    isActive: true,
    tokenHashMatches: undefined,
    disposition: 'commit-revoke-machine',
    errorStatus: null,
    errorCode: null,
    errorMessage: null,
  },
  {
    machineExists: true,
    ownedByCaller: true,
    operation: 'create-possession',
    isActive: false,
    tokenHashMatches: undefined,
    disposition: 'reject-machine-revoked',
    errorStatus: 403,
    errorCode: 'machine_revoked',
    errorMessage: 'machine is revoked',
  },
  {
    machineExists: true,
    ownedByCaller: true,
    operation: 'create-possession',
    isActive: true,
    tokenHashMatches: undefined,
    disposition: 'issue-possession-challenge',
    errorStatus: null,
    errorCode: null,
    errorMessage: null,
  },
  {
    machineExists: true,
    ownedByCaller: true,
    operation: 'verify-possession',
    isActive: false,
    tokenHashMatches: undefined,
    disposition: 'reject-machine-revoked',
    errorStatus: 403,
    errorCode: 'machine_revoked',
    errorMessage: 'machine is revoked',
  },
  {
    machineExists: true,
    ownedByCaller: true,
    operation: 'verify-possession',
    isActive: true,
    tokenHashMatches: false,
    disposition: 'reject-possession-invalid',
    errorStatus: 403,
    errorCode: 'possession_invalid',
    errorMessage: 'device proof is invalid',
  },
  {
    machineExists: true,
    ownedByCaller: true,
    operation: 'verify-possession',
    isActive: true,
    tokenHashMatches: true,
    disposition: 'grant-possession-verified',
    errorStatus: null,
    errorCode: null,
    errorMessage: null,
  },]);

export interface RelayMachineAccessGateInput {
  readonly operation: RelayMachineAccessOperation;
  readonly callerUserId: string;
  readonly machine: {
    readonly ownerAccountId: string;
    readonly status: 'active' | 'revoked';
    readonly deviceTokenHash: string;
  } | null;
  readonly providedTokenHash?: string;
}

export interface RelayMachineAccessGateOutput {
  readonly disposition: RelayMachineAccessDisposition;
  readonly errorStatus: 404 | 403 | null;
  readonly errorCode:
    | 'machine_not_found'
    | 'machine_not_owned'
    | 'machine_revoked'
    | 'possession_invalid'
    | null;
  readonly errorMessage: string | null;
}

export const RELAY_MACHINE_ACCESS_GATE_CHIPS: CompositeChip<
  typeof RELAY_MACHINE_ACCESS_GATE_TABLE,
  RelayMachineAccessGateInput,
  RelayMachineAccessGateOutput
> = bindTypedChips(
  'relay_store.machine_access_gate.chips',
  'relay_machine_access_request',
  'relay_machine_access_disposition',
  [
    chip<
      typeof RELAY_MACHINE_ACCESS_GATE_TABLE,
      RelayMachineAccessGateInput,
      {
        readonly machineExists: boolean;
        readonly ownedByCaller: boolean;
        readonly operation: RelayMachineAccessOperation;
        readonly isActive: boolean;
        readonly tokenHashMatches: boolean;
      }
    >(
      'inspect_relay_machine_ownership_and_proof',
      'relay_machine_access_request',
      'normalized_relay_machine_access_facts',
      'Pure',
      (_ctx, input) => {
        const machine = input.machine;
        return {
          machineExists: machine !== null,
          ownedByCaller: machine ? machine.ownerAccountId === input.callerUserId : false,
          operation: input.operation,
          isActive: machine ? machine.status === 'active' : false,
          tokenHashMatches:
            machine && typeof input.providedTokenHash === 'string'
              ? machine.deviceTokenHash === input.providedTokenHash
              : false,
        };
      },
    ),
    chip<
      typeof RELAY_MACHINE_ACCESS_GATE_TABLE,
      {
        readonly machineExists: boolean;
        readonly ownedByCaller: boolean;
        readonly operation: RelayMachineAccessOperation;
        readonly isActive: boolean;
        readonly tokenHashMatches: boolean;
      },
      RelayMachineAccessGateOutput
    >(
      'decide_relay_machine_access_disposition',
      'normalized_relay_machine_access_facts',
      'relay_machine_access_disposition',
      'Pure',
      (table, facts) => {
        const row = decideRow(table,
          (candidate) =>
            candidate.machineExists === facts.machineExists
            && (
              candidate.ownedByCaller === undefined
              || candidate.ownedByCaller === facts.ownedByCaller
            )
            && (
              candidate.operation === undefined
              || candidate.operation === facts.operation
            )
            && (
              candidate.isActive === undefined
              || candidate.isActive === facts.isActive
            )
            && (
              candidate.tokenHashMatches === undefined
              || candidate.tokenHashMatches === facts.tokenHashMatches
            ),
        );
        return {
          disposition: row.disposition,
          errorStatus: row.errorStatus,
          errorCode: row.errorCode,
          errorMessage: row.errorMessage,
        };
      },
    ),
  ],
);
