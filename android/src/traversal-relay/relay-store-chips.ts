import { RELAY_CHALLENGE_VERIFICATION_TABLE, RELAY_OFFLINE_DEVICE_CLEANUP_TABLE, RELAY_MACHINE_ENROLL_TABLE, RELAY_MACHINE_ACCESS_GATE_TABLE, RELAY_STORE_WAVE3_OBJECTS, RELAY_STORE_WAVE3_RELATIONS, RELAY_ACCOUNT_AUTH_TABLE, RELAY_TOKEN_LIFECYCLE_TABLE, RELAY_TOKEN_RETENTION_TABLE, RELAY_DAEMON_DIRECTORY_PROJECTION_TABLE } from './relay-store-chips.tables.generated';
// @policy-table
import { evalNetworkWasm } from '@zterm/shared';
import { makeV3Chip } from '@zterm/shared/chips/v3-chip-wasm';

const evalDiagSession = makeV3Chip<Record<string, unknown>, Record<string, unknown>>(
  'diagnostics_session_eval',
);

function scanOwnedRows(
  rows: RelayOfflineDeviceCleanupInput['ownedRows'],
  deviceId: string,
  isPhysicallyConnected: { (deviceId: string, daemonHostId: string): boolean },
): { hasStored: boolean; allHaveDaemon: boolean; anyPhysical: boolean } {
  function step(
    index: number,
    hasStored: boolean,
    allHaveDaemon: boolean,
  ): { hasStored: boolean; allHaveDaemon: boolean } {
    const doneTable: Record<'true' | 'false', { (): { hasStored: boolean; allHaveDaemon: boolean } }> = {
      true: function done() { return { hasStored, allHaveDaemon }; },
      false: function next() {
        const device = rows[index]!;
        return step(
          index + 1,
          hasStored || device.clientConnected || device.daemonConnected,
          allHaveDaemon && Boolean(device.daemonHostId),
        );
      },
    };
    return doneTable[String(index >= rows.length) as 'true' | 'false']();
  }
  const summary = step(0, false, true);
  const flags = evalDiagSession({
    op: 'relay-offline-cleanup-flags',
    ownedRowCount: rows.length,
    hasStoredConnectionFlag: summary.hasStored,
    allRowsHaveDaemonHostId: summary.allHaveDaemon,
  }) as { shouldCheckPhysicalSocket: boolean };
  function findPhysical(index: number): boolean {
    const doneTable: Record<'true' | 'false', { (): boolean }> = {
      true: function miss() { return false; },
      false: function check() {
        const device = rows[index]!;
        const hitTable: Record<'true' | 'false', { (): boolean }> = {
          true: function hit() { return true; },
          false: function cont() { return findPhysical(index + 1); },
        };
        return hitTable[String(isPhysicallyConnected(deviceId, device.daemonHostId)) as 'true' | 'false']();
      },
    };
    return doneTable[String(index >= rows.length) as 'true' | 'false']();
  }
  const checkTable: Record<'true' | 'false', { (): boolean }> = {
    true: function runScan() { return findPhysical(0); },
    false: function skipScan() { return false; },
  };
  return {
    hasStored: summary.hasStored,
    allHaveDaemon: summary.allHaveDaemon,
    anyPhysical: checkTable[String(flags.shouldCheckPhysicalSocket) as 'true' | 'false'](),
  };
}

interface WasmRelayChip<TTable, THotInput, TOutput> {
  run(table: TTable, input: THotInput): TOutput;
}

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

export const RELAY_CHALLENGE_CONSUME_CHIPS: WasmRelayChip<typeof RELAY_CHALLENGE_VERIFICATION_TABLE, RelayChallengeConsumeInput, RelayChallengeConsumeOutput> = {
  run(table, input) {
    return evalNetworkWasm<{ table: typeof RELAY_CHALLENGE_VERIFICATION_TABLE; input: RelayChallengeConsumeInput }, RelayChallengeConsumeOutput>(
      'android_relay_store_challenge_consume',
      { table, input },
    );
  },
};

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


export interface RelayOfflineDeviceCleanupInput {
  readonly deviceId: string;
  readonly ownedRows: ReadonlyArray<{
    readonly clientConnected: boolean;
    readonly daemonConnected: boolean;
    readonly daemonHostId: string;
  }>;
  readonly ownedByForeignAccount: boolean;
  readonly isPhysicallyConnected: { (deviceId: string, daemonHostId: string): boolean };
}

export interface RelayOfflineDeviceCleanupOutput {
  readonly disposition: RelayOfflineCleanupDisposition;
  readonly rejectReason: RelayDeviceCleanupRejectReason | null;
}

export const RELAY_OFFLINE_DEVICE_CLEANUP_CHIPS: WasmRelayChip<typeof RELAY_OFFLINE_DEVICE_CLEANUP_TABLE, RelayOfflineDeviceCleanupInput, RelayOfflineDeviceCleanupOutput> = {
  run(table, input) {
    const scan = scanOwnedRows(input.ownedRows, input.deviceId, input.isPhysicallyConnected);
    return evalNetworkWasm<
      {
        table: typeof RELAY_OFFLINE_DEVICE_CLEANUP_TABLE;
        input: Omit<RelayOfflineDeviceCleanupInput, 'isPhysicallyConnected'> & {
          hasPhysicalSocketConnection: boolean;
        };
      },
      RelayOfflineDeviceCleanupOutput
    >('android_relay_store_offline_device_cleanup', {
      table,
      input: {
        deviceId: input.deviceId,
        ownedRows: input.ownedRows,
        ownedByForeignAccount: input.ownedByForeignAccount,
        hasPhysicalSocketConnection: scan.anyPhysical,
      },
    });
  },
};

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

export const RELAY_MACHINE_ENROLL_DECISION_CHIPS: WasmRelayChip<typeof RELAY_MACHINE_ENROLL_TABLE, RelayMachineEnrollInput, RelayMachineEnrollOutput> = {
  run(table, input) {
    return evalNetworkWasm<{ table: typeof RELAY_MACHINE_ENROLL_TABLE; input: RelayMachineEnrollInput }, RelayMachineEnrollOutput>(
      'android_relay_store_machine_enroll',
      { table, input },
    );
  },
};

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

export const RELAY_MACHINE_ACCESS_GATE_CHIPS: WasmRelayChip<typeof RELAY_MACHINE_ACCESS_GATE_TABLE, RelayMachineAccessGateInput, RelayMachineAccessGateOutput> = {
  run(table, input) {
    return evalNetworkWasm<{ table: typeof RELAY_MACHINE_ACCESS_GATE_TABLE; input: RelayMachineAccessGateInput }, RelayMachineAccessGateOutput>(
      'android_relay_store_machine_access',
      { table, input },
    );
  },
};

// ---------------------------------------------------------------------------
// Wave 3 Ontology declarations (new store policy objects only)
// ---------------------------------------------------------------------------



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


export const RELAY_ACCOUNT_AUTH_CHIPS: WasmRelayChip<typeof RELAY_ACCOUNT_AUTH_TABLE, RelayAccountAuthInput, RelayAccountAuthOutput> = {
  run(table, input) {
    return evalNetworkWasm<{ table: typeof RELAY_ACCOUNT_AUTH_TABLE; input: RelayAccountAuthInput }, RelayAccountAuthOutput>(
      'android_relay_store_account_auth',
      { table, input },
    );
  },
};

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


export const RELAY_TOKEN_LIFECYCLE_CHIPS: WasmRelayChip<typeof RELAY_TOKEN_LIFECYCLE_TABLE, RelayTokenLifecycleInput, RelayTokenLifecycleOutput> = {
  run(table, input) {
    return evalNetworkWasm<{ table: typeof RELAY_TOKEN_LIFECYCLE_TABLE; input: RelayTokenLifecycleInput }, RelayTokenLifecycleOutput>(
      'android_relay_store_token_lifecycle',
      { table, input },
    );
  },
};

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


export interface RelayTokenRetentionInput {
  readonly bucketLength: number;
  readonly maxPerUser: number;
}

export interface RelayTokenRetentionOutput {
  readonly action: RelayTokenRetentionAction;
  readonly retainCount: number;
}

export const RELAY_TOKEN_RETENTION_CHIPS: WasmRelayChip<typeof RELAY_TOKEN_RETENTION_TABLE, RelayTokenRetentionInput, RelayTokenRetentionOutput> = {
  run(table, input) {
    return evalNetworkWasm<{ table: typeof RELAY_TOKEN_RETENTION_TABLE; input: RelayTokenRetentionInput }, RelayTokenRetentionOutput>(
      'android_relay_store_token_retention',
      { table, input },
    );
  },
};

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

export const RELAY_DAEMON_DIRECTORY_PROJECTION_CHIPS: WasmRelayChip<typeof RELAY_DAEMON_DIRECTORY_PROJECTION_TABLE, RelayDaemonDirectoryProjectionInput, RelayDaemonDirectoryProjectionOutput> = {
  run(table, input) {
    return evalNetworkWasm<{ table: typeof RELAY_DAEMON_DIRECTORY_PROJECTION_TABLE; input: RelayDaemonDirectoryProjectionInput }, RelayDaemonDirectoryProjectionOutput>(
      'android_relay_store_daemon_directory',
      { table, input },
    );
  },
};

export { RELAY_CHALLENGE_VERIFICATION_TABLE, RELAY_OFFLINE_DEVICE_CLEANUP_TABLE, RELAY_MACHINE_ENROLL_TABLE, RELAY_MACHINE_ACCESS_GATE_TABLE, RELAY_STORE_WAVE3_OBJECTS, RELAY_STORE_WAVE3_RELATIONS, RELAY_ACCOUNT_AUTH_TABLE, RELAY_TOKEN_LIFECYCLE_TABLE, RELAY_TOKEN_RETENTION_TABLE, RELAY_DAEMON_DIRECTORY_PROJECTION_TABLE };
