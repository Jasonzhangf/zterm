import {
  bindTypedChips,
  chip,
  l0TableDecide,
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
        const row = l0TableDecide(table, {
          challengeExists: facts.challengeExists,
          isExpired: facts.isExpired,
          proofMatches: facts.proofMatches,
        });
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
        const row = l0TableDecide(table, {
          hasOwnedRows: facts.hasOwnedRows,
          ownedByForeignAccount: facts.ownedByForeignAccount,
          hasStoredConnectionFlag: facts.hasStoredConnectionFlag,
          allRowsHaveDaemonHostId: facts.allRowsHaveDaemonHostId,
          hasPhysicalSocketConnection: facts.hasPhysicalSocketConnection,
        });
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
        const row = l0TableDecide(table, {
          hasExistingProofMatch: facts.hasExistingProofMatch,
          proofOwnedByCaller: facts.proofOwnedByCaller,
          proofMachineActive: facts.proofMachineActive,
          proofBoundToSameDevice: facts.proofBoundToSameDevice,
          callerAlreadyHasDeviceEnrolled: facts.callerAlreadyHasDeviceEnrolled,
        });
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
        const row = l0TableDecide(table, {
          machineExists: facts.machineExists,
          ownedByCaller: facts.ownedByCaller,
          operation: facts.operation,
          isActive: facts.isActive,
          tokenHashMatches: facts.tokenHashMatches,
        });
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
// Wave 3 Ontology declarations (new store policy objects only)
// ---------------------------------------------------------------------------

// @table:objects module=relay_store_chips
export const RELAY_STORE_WAVE3_OBJECTS = Object.freeze([
  { object: 'RelayAccountAuthAdmission', idField: 'username', authorityStore: 'relay-store-chips', derivedViews: 'TraversalRelayStore', owner: 'relay_store_chips', stateful: false },
  { object: 'RelayTokenLifecyclePolicy', idField: 'token', authorityStore: 'relay-store-chips', derivedViews: 'TraversalRelayStore', owner: 'relay_store_chips', stateful: false },
  { object: 'RelayTokenRetentionPolicy', idField: 'userId', authorityStore: 'relay-store-chips', derivedViews: 'TraversalRelayStore', owner: 'relay_store_chips', stateful: false },
  { object: 'RelayDaemonDirectoryProjectionPolicy', idField: 'deviceId', authorityStore: 'relay-store-chips', derivedViews: 'TraversalRelayStore', owner: 'relay_store_chips', stateful: false },
]);

// @table:relations module=relay_store_chips
export const RELAY_STORE_WAVE3_RELATIONS = Object.freeze([
  { from: 'TraversalRelayService', relation: 'admits_account_auth_via', to: 'RelayAccountAuthAdmission', cardinality: '0..1', direction: 'downward' },
  { from: 'TraversalRelayService', relation: 'governs_token_lifecycle_via', to: 'RelayTokenLifecyclePolicy', cardinality: '0..64', direction: 'downward' },
  { from: 'TraversalRelayService', relation: 'retains_tokens_via', to: 'RelayTokenRetentionPolicy', cardinality: '0..1', direction: 'downward' },
  { from: 'TraversalRelayService', relation: 'projects_daemon_directory_via', to: 'RelayDaemonDirectoryProjectionPolicy', cardinality: '0..64', direction: 'downward' },
]);

// ---------------------------------------------------------------------------
// 5. Account Auth Admission (@table:decisions + CompositeChip)
// ---------------------------------------------------------------------------

export type RelayAccountAuthOperation = 'register' | 'login';

export type RelayAccountAuthDisposition =
  | 'reject-username-required'
  | 'reject-password-required'
  | 'reject-username-exists'
  | 'accept-register'
  | 'reject-invalid-credentials'
  | 'accept-login';

export type RelayAccountAuthRow = {
  readonly operation: RelayAccountAuthOperation;
  readonly hasUsername: boolean | undefined;
  readonly hasPassword: boolean | undefined;
  readonly usernameExists: boolean | undefined;
  readonly passwordMatches: boolean | undefined;
  readonly disposition: RelayAccountAuthDisposition;
  readonly errorMessage: string | null;
};

// @table:decisions module=relay_store_chips object=RelayAccountAuthAdmission
export const RELAY_ACCOUNT_AUTH_TABLE: readonly RelayAccountAuthRow[] = Object.freeze([
  { operation: 'register', hasUsername: false, hasPassword: undefined, usernameExists: undefined, passwordMatches: undefined, disposition: 'reject-username-required', errorMessage: 'username is required' },
  { operation: 'register', hasUsername: true, hasPassword: false, usernameExists: undefined, passwordMatches: undefined, disposition: 'reject-password-required', errorMessage: 'password is required' },
  { operation: 'register', hasUsername: true, hasPassword: true, usernameExists: true, passwordMatches: undefined, disposition: 'reject-username-exists', errorMessage: 'username already exists' },
  { operation: 'register', hasUsername: true, hasPassword: true, usernameExists: false, passwordMatches: undefined, disposition: 'accept-register', errorMessage: null },
  { operation: 'login', hasUsername: undefined, hasPassword: undefined, usernameExists: false, passwordMatches: undefined, disposition: 'reject-invalid-credentials', errorMessage: 'invalid username or password' },
  { operation: 'login', hasUsername: undefined, hasPassword: undefined, usernameExists: true, passwordMatches: false, disposition: 'reject-invalid-credentials', errorMessage: 'invalid username or password' },
  { operation: 'login', hasUsername: undefined, hasPassword: undefined, usernameExists: true, passwordMatches: true, disposition: 'accept-login', errorMessage: null },
]);

export interface RelayAccountAuthInput {
  readonly operation: RelayAccountAuthOperation;
  readonly username: string;
  readonly password: string;
  readonly usernameExists: boolean;
  readonly passwordMatches: boolean;
}

export interface RelayAccountAuthOutput {
  readonly disposition: RelayAccountAuthDisposition;
  readonly errorMessage: string | null;
}

interface NormalizedAccountAuthFacts {
  readonly operation: RelayAccountAuthOperation;
  readonly hasUsername: boolean;
  readonly hasPassword: boolean;
  readonly usernameExists: boolean;
  readonly passwordMatches: boolean;
}

export const RELAY_ACCOUNT_AUTH_CHIPS: CompositeChip<
  typeof RELAY_ACCOUNT_AUTH_TABLE,
  RelayAccountAuthInput,
  RelayAccountAuthOutput
> = bindTypedChips(
  'relay_store.account_auth.chips',
  'relay_account_auth_request',
  'relay_account_auth_disposition',
  [
    chip<
      typeof RELAY_ACCOUNT_AUTH_TABLE,
      RelayAccountAuthInput,
      NormalizedAccountAuthFacts
    >(
      'inspect_relay_account_auth_credentials',
      'relay_account_auth_request',
      'normalized_relay_account_auth_facts',
      'Pure',
      (_ctx, input) => ({
        operation: input.operation,
        hasUsername: input.username.trim().length > 0,
        hasPassword: input.password.trim().length > 0,
        usernameExists: input.usernameExists,
        passwordMatches: input.passwordMatches,
      }),
    ),
    chip<
      typeof RELAY_ACCOUNT_AUTH_TABLE,
      NormalizedAccountAuthFacts,
      RelayAccountAuthOutput
    >(
      'decide_relay_account_auth_disposition',
      'normalized_relay_account_auth_facts',
      'relay_account_auth_disposition',
      'Pure',
      (table, facts) => {
        const row = l0TableDecide(table, {
          operation: facts.operation,
          hasUsername: facts.hasUsername,
          hasPassword: facts.hasPassword,
          usernameExists: facts.usernameExists,
          passwordMatches: facts.passwordMatches,
        });
        return {
          disposition: row.disposition,
          errorMessage: row.errorMessage,
        };
      },
    ),
  ],
);

// ---------------------------------------------------------------------------
// 6. Token Lifecycle Admission (@table:decisions + CompositeChip)
// ---------------------------------------------------------------------------

export type RelayTokenLifecycleOperation = 'authenticate' | 'refresh' | 'revoke';

export type RelayTokenLifecycleDisposition =
  | 'reject-token-missing'
  | 'reject-token-revoked'
  | 'reject-user-missing'
  | 'accept-authenticate'
  | 'reject-refresh-required'
  | 'reject-refresh-invalid'
  | 'accept-refresh'
  | 'noop-revoke-empty'
  | 'noop-revoke-missing'
  | 'noop-revoke-already-revoked'
  | 'accept-revoke';

export type RelayTokenLifecycleRow = {
  readonly operation: RelayTokenLifecycleOperation;
  readonly hasToken: boolean;
  readonly tokenExists: boolean | undefined;
  readonly isRevoked: boolean | undefined;
  readonly userExists: boolean | undefined;
  readonly disposition: RelayTokenLifecycleDisposition;
  readonly commitMutation: boolean;
  readonly errorMessage: string | null;
};

// @table:decisions module=relay_store_chips object=RelayTokenLifecyclePolicy
export const RELAY_TOKEN_LIFECYCLE_TABLE: readonly RelayTokenLifecycleRow[] = Object.freeze([
  { operation: 'authenticate', hasToken: false, tokenExists: undefined, isRevoked: undefined, userExists: undefined, disposition: 'reject-token-missing', commitMutation: false, errorMessage: null },
  { operation: 'authenticate', hasToken: true, tokenExists: false, isRevoked: undefined, userExists: undefined, disposition: 'reject-token-missing', commitMutation: false, errorMessage: null },
  { operation: 'authenticate', hasToken: true, tokenExists: true, isRevoked: true, userExists: undefined, disposition: 'reject-token-revoked', commitMutation: false, errorMessage: null },
  { operation: 'authenticate', hasToken: true, tokenExists: true, isRevoked: false, userExists: false, disposition: 'reject-user-missing', commitMutation: false, errorMessage: null },
  { operation: 'authenticate', hasToken: true, tokenExists: true, isRevoked: false, userExists: true, disposition: 'accept-authenticate', commitMutation: true, errorMessage: null },
  { operation: 'refresh', hasToken: false, tokenExists: undefined, isRevoked: undefined, userExists: undefined, disposition: 'reject-refresh-required', commitMutation: false, errorMessage: 'refreshToken is required' },
  { operation: 'refresh', hasToken: true, tokenExists: false, isRevoked: undefined, userExists: undefined, disposition: 'reject-refresh-invalid', commitMutation: false, errorMessage: 'invalid refresh token' },
  { operation: 'refresh', hasToken: true, tokenExists: true, isRevoked: true, userExists: undefined, disposition: 'reject-refresh-invalid', commitMutation: false, errorMessage: 'invalid refresh token' },
  { operation: 'refresh', hasToken: true, tokenExists: true, isRevoked: false, userExists: false, disposition: 'reject-refresh-invalid', commitMutation: false, errorMessage: 'invalid refresh token' },
  { operation: 'refresh', hasToken: true, tokenExists: true, isRevoked: false, userExists: true, disposition: 'accept-refresh', commitMutation: true, errorMessage: null },
  { operation: 'revoke', hasToken: false, tokenExists: undefined, isRevoked: undefined, userExists: undefined, disposition: 'noop-revoke-empty', commitMutation: false, errorMessage: null },
  { operation: 'revoke', hasToken: true, tokenExists: false, isRevoked: undefined, userExists: undefined, disposition: 'noop-revoke-missing', commitMutation: false, errorMessage: null },
  { operation: 'revoke', hasToken: true, tokenExists: true, isRevoked: true, userExists: undefined, disposition: 'noop-revoke-already-revoked', commitMutation: false, errorMessage: null },
  { operation: 'revoke', hasToken: true, tokenExists: true, isRevoked: false, userExists: undefined, disposition: 'accept-revoke', commitMutation: true, errorMessage: null },
]);

export interface RelayTokenLifecycleInput {
  readonly operation: RelayTokenLifecycleOperation;
  readonly rawToken: string;
  readonly tokenExists: boolean;
  readonly isRevoked: boolean;
  readonly userExists: boolean;
}

export interface RelayTokenLifecycleOutput {
  readonly disposition: RelayTokenLifecycleDisposition;
  readonly commitMutation: boolean;
  readonly errorMessage: string | null;
}

interface NormalizedTokenLifecycleFacts {
  readonly operation: RelayTokenLifecycleOperation;
  readonly hasToken: boolean;
  readonly tokenExists: boolean;
  readonly isRevoked: boolean;
  readonly userExists: boolean;
}

export const RELAY_TOKEN_LIFECYCLE_CHIPS: CompositeChip<
  typeof RELAY_TOKEN_LIFECYCLE_TABLE,
  RelayTokenLifecycleInput,
  RelayTokenLifecycleOutput
> = bindTypedChips(
  'relay_store.token_lifecycle.chips',
  'relay_token_lifecycle_request',
  'relay_token_lifecycle_disposition',
  [
    chip<
      typeof RELAY_TOKEN_LIFECYCLE_TABLE,
      RelayTokenLifecycleInput,
      NormalizedTokenLifecycleFacts
    >(
      'inspect_relay_token_lifecycle_facts',
      'relay_token_lifecycle_request',
      'normalized_relay_token_lifecycle_facts',
      'Pure',
      (_ctx, input) => ({
        operation: input.operation,
        hasToken: input.rawToken.trim().length > 0,
        tokenExists: input.tokenExists,
        isRevoked: input.isRevoked,
        userExists: input.userExists,
      }),
    ),
    chip<
      typeof RELAY_TOKEN_LIFECYCLE_TABLE,
      NormalizedTokenLifecycleFacts,
      RelayTokenLifecycleOutput
    >(
      'decide_relay_token_lifecycle_disposition',
      'normalized_relay_token_lifecycle_facts',
      'relay_token_lifecycle_disposition',
      'Pure',
      (table, facts) => {
        const row = l0TableDecide(table, {
          operation: facts.operation,
          hasToken: facts.hasToken,
          tokenExists: facts.tokenExists,
          isRevoked: facts.isRevoked,
          userExists: facts.userExists,
        });
        return {
          disposition: row.disposition,
          commitMutation: row.commitMutation,
          errorMessage: row.errorMessage,
        };
      },
    ),
  ],
);

// ---------------------------------------------------------------------------
// 7. Token Retention Policy (@table:decisions + CompositeChip)
// ---------------------------------------------------------------------------

export type RelayTokenRetentionAction =
  | 'drop-invalid-bucket'
  | 'keep-all-tokens'
  | 'prune-oldest-to-quota';

export type RelayTokenRetentionRow = {
  readonly quotaPositive: boolean;
  readonly exceedsQuota: boolean | undefined;
  readonly action: RelayTokenRetentionAction;
};

// @table:decisions module=relay_store_chips object=RelayTokenRetentionPolicy
export const RELAY_TOKEN_RETENTION_TABLE: readonly RelayTokenRetentionRow[] = Object.freeze([
  { quotaPositive: false, exceedsQuota: undefined, action: 'drop-invalid-bucket' },
  { quotaPositive: true, exceedsQuota: false, action: 'keep-all-tokens' },
  { quotaPositive: true, exceedsQuota: true, action: 'prune-oldest-to-quota' },
]);

export interface RelayTokenRetentionInput {
  readonly bucketLength: number;
  readonly maxPerUser: number;
}

export interface RelayTokenRetentionOutput {
  readonly action: RelayTokenRetentionAction;
  readonly retainCount: number;
}

export const RELAY_TOKEN_RETENTION_CHIPS: CompositeChip<
  typeof RELAY_TOKEN_RETENTION_TABLE,
  RelayTokenRetentionInput,
  RelayTokenRetentionOutput
> = bindTypedChips(
  'relay_store.token_retention.chips',
  'relay_token_retention_bucket',
  'relay_token_retention_plan',
  [
    chip<
      typeof RELAY_TOKEN_RETENTION_TABLE,
      RelayTokenRetentionInput,
      { readonly quotaPositive: boolean; readonly exceedsQuota: boolean; readonly bucketLength: number; readonly maxPerUser: number }
    >(
      'inspect_relay_token_retention_bucket',
      'relay_token_retention_bucket',
      'normalized_relay_token_retention_facts',
      'Pure',
      (_ctx, input) => ({
        quotaPositive: input.maxPerUser > 0,
        exceedsQuota: input.bucketLength > input.maxPerUser,
        bucketLength: input.bucketLength,
        maxPerUser: input.maxPerUser,
      }),
    ),
    chip<
      typeof RELAY_TOKEN_RETENTION_TABLE,
      { readonly quotaPositive: boolean; readonly exceedsQuota: boolean; readonly bucketLength: number; readonly maxPerUser: number },
      RelayTokenRetentionOutput
    >(
      'decide_relay_token_retention_plan',
      'normalized_relay_token_retention_facts',
      'relay_token_retention_plan',
      'Pure',
      (table, facts) => {
        const row = l0TableDecide(table, {
          quotaPositive: facts.quotaPositive,
          exceedsQuota: facts.exceedsQuota,
        });
        const retainCount = row.action === 'drop-invalid-bucket'
          ? 0
          : row.action === 'prune-oldest-to-quota'
            ? facts.maxPerUser
            : facts.bucketLength;
        return {
          action: row.action,
          retainCount,
        };
      },
    ),
  ],
);

// ---------------------------------------------------------------------------
// 8. Daemon Directory Projection Policy (@table:decisions + CompositeChip)
// ---------------------------------------------------------------------------

export type RelayDaemonDirectoryProjectionMode =
  | 'no-daemon'
  | 'offline-metadata-only'
  | 'online-without-apps'
  | 'online-with-apps';

export type RelayDaemonDirectoryProjectionRow = {
  readonly hasDaemonHostId: boolean;
  readonly daemonConnected: boolean | undefined;
  readonly hasApps: boolean | undefined;
  readonly mode: RelayDaemonDirectoryProjectionMode;
  readonly includeEndpoints: boolean;
  readonly includeSessions: boolean;
  readonly includeApps: boolean;
};

// @table:decisions module=relay_store_chips object=RelayDaemonDirectoryProjectionPolicy
export const RELAY_DAEMON_DIRECTORY_PROJECTION_TABLE: readonly RelayDaemonDirectoryProjectionRow[] = Object.freeze([
  { hasDaemonHostId: false, daemonConnected: undefined, hasApps: undefined, mode: 'no-daemon', includeEndpoints: false, includeSessions: false, includeApps: false },
  { hasDaemonHostId: true, daemonConnected: false, hasApps: undefined, mode: 'offline-metadata-only', includeEndpoints: false, includeSessions: false, includeApps: false },
  { hasDaemonHostId: true, daemonConnected: true, hasApps: false, mode: 'online-without-apps', includeEndpoints: true, includeSessions: true, includeApps: false },
  { hasDaemonHostId: true, daemonConnected: true, hasApps: true, mode: 'online-with-apps', includeEndpoints: true, includeSessions: true, includeApps: true },
]);

export interface RelayDaemonDirectoryProjectionInput {
  readonly daemonHostId: string;
  readonly daemonConnected: boolean;
  readonly appCount: number;
}

export interface RelayDaemonDirectoryProjectionOutput {
  readonly mode: RelayDaemonDirectoryProjectionMode;
  readonly includeEndpoints: boolean;
  readonly includeSessions: boolean;
  readonly includeApps: boolean;
}

export const RELAY_DAEMON_DIRECTORY_PROJECTION_CHIPS: CompositeChip<
  typeof RELAY_DAEMON_DIRECTORY_PROJECTION_TABLE,
  RelayDaemonDirectoryProjectionInput,
  RelayDaemonDirectoryProjectionOutput
> = bindTypedChips(
  'relay_store.daemon_directory_projection.chips',
  'relay_daemon_directory_state',
  'relay_daemon_directory_projection',
  [
    chip<
      typeof RELAY_DAEMON_DIRECTORY_PROJECTION_TABLE,
      RelayDaemonDirectoryProjectionInput,
      { readonly hasDaemonHostId: boolean; readonly daemonConnected: boolean; readonly hasApps: boolean }
    >(
      'inspect_relay_daemon_directory_state',
      'relay_daemon_directory_state',
      'normalized_relay_daemon_directory_facts',
      'Pure',
      (_ctx, input) => ({
        hasDaemonHostId: input.daemonHostId.trim().length > 0,
        daemonConnected: input.daemonConnected,
        hasApps: input.appCount > 0,
      }),
    ),
    chip<
      typeof RELAY_DAEMON_DIRECTORY_PROJECTION_TABLE,
      { readonly hasDaemonHostId: boolean; readonly daemonConnected: boolean; readonly hasApps: boolean },
      RelayDaemonDirectoryProjectionOutput
    >(
      'decide_relay_daemon_directory_projection',
      'normalized_relay_daemon_directory_facts',
      'relay_daemon_directory_projection',
      'Pure',
      (table, facts) => {
        const row = l0TableDecide(table, {
          hasDaemonHostId: facts.hasDaemonHostId,
          daemonConnected: facts.daemonConnected,
          hasApps: facts.hasApps,
        });
        return {
          mode: row.mode,
          includeEndpoints: row.includeEndpoints,
          includeSessions: row.includeSessions,
          includeApps: row.includeApps,
        };
      },
    ),
  ],
);
