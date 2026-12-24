// @policy-table
import { matchPolicyTable, tableExpr as E } from '../../../shared/src/operators/table-match.js';

interface WasmCliDaemonManagementChip<TTable, THotInput, TOutput> {
  run(table: TTable, input: THotInput): TOutput;
}

// ---------------------------------------------------------------------------
// 1. CLI Daemon Public Manifest Validation Policy
//    Chip Spec §2.1 Cold Slot = readonly CliDaemonPublicManifestRow[]
// ---------------------------------------------------------------------------

export type CliDaemonPublicManifestAction =
  | 'reject-manifest-invalid'
  | 'reject-version-mismatch'
  | 'reject-optional-dependencies'
  | 'reject-runtime-dependencies'
  | 'accept-public-manifest';

export type CliDaemonPublicManifestErrorCode =
  | 'daemon_public_package_manifest_invalid'
  | 'daemon_package_version_mismatch'
  | 'daemon_optional_dependencies_invalid'
  | 'daemon_public_package_dependencies_invalid';

export interface CliDaemonPublicManifestRow {
  readonly hasValidPackageIdentityAndBins: boolean;
  readonly matchesRequestedVersion: boolean | undefined;
  readonly hasExactOptionalPayloadsAtVersion: boolean | undefined;
  readonly hasZeroRuntimeDependencies: boolean | undefined;
  readonly action: CliDaemonPublicManifestAction;
  readonly errorCode: CliDaemonPublicManifestErrorCode | null;
}

// @table:decisions module=cli_daemon_management_chips object=CliDaemonPublicManifestValidationPolicy
export const CLI_DAEMON_PUBLIC_MANIFEST_TABLE: readonly CliDaemonPublicManifestRow[] =
  Object.freeze([
    {
      hasValidPackageIdentityAndBins: false,
      matchesRequestedVersion: undefined,
      hasExactOptionalPayloadsAtVersion: undefined,
      hasZeroRuntimeDependencies: undefined,
      action: 'reject-manifest-invalid',
      errorCode: 'daemon_public_package_manifest_invalid',
    },
    {
      hasValidPackageIdentityAndBins: true,
      matchesRequestedVersion: false,
      hasExactOptionalPayloadsAtVersion: undefined,
      hasZeroRuntimeDependencies: undefined,
      action: 'reject-version-mismatch',
      errorCode: 'daemon_package_version_mismatch',
    },
    {
      hasValidPackageIdentityAndBins: true,
      matchesRequestedVersion: true,
      hasExactOptionalPayloadsAtVersion: false,
      hasZeroRuntimeDependencies: undefined,
      action: 'reject-optional-dependencies',
      errorCode: 'daemon_optional_dependencies_invalid',
    },
    {
      hasValidPackageIdentityAndBins: true,
      matchesRequestedVersion: true,
      hasExactOptionalPayloadsAtVersion: true,
      hasZeroRuntimeDependencies: false,
      action: 'reject-runtime-dependencies',
      errorCode: 'daemon_public_package_dependencies_invalid',
    },
    {
      hasValidPackageIdentityAndBins: true,
      matchesRequestedVersion: true,
      hasExactOptionalPayloadsAtVersion: true,
      hasZeroRuntimeDependencies: true,
      action: 'accept-public-manifest',
      errorCode: null,
    },
  ]);

export interface CliDaemonPublicManifestHotInput {
  readonly packageNameMatches: boolean;
  readonly hasVersionString: boolean;
  readonly hasZtermDaemonBin: boolean;
  readonly hasWtermBin: boolean;
  readonly requestedVersion?: string;
  readonly manifestVersion?: string;
  readonly optionalPayloadsMatchExpectedSet: boolean;
  readonly allOptionalPayloadsMatchManifestVersion: boolean;
  readonly runtimeDependencyCount: number;
}

export interface CliDaemonPublicManifestOutput {
  readonly action: CliDaemonPublicManifestAction;
  readonly errorCode: CliDaemonPublicManifestErrorCode | null;
}

export const CLI_DAEMON_PUBLIC_MANIFEST_CHIPS: WasmCliDaemonManagementChip<
  readonly CliDaemonPublicManifestRow[],
  CliDaemonPublicManifestHotInput,
  CliDaemonPublicManifestOutput
> = {
  run(table, input) {
    const requested = E.get('input.requestedVersion');
    return matchPolicyTable<CliDaemonPublicManifestOutput>({
      table,
      input,
      factExprs: {
        hasValidPackageIdentityAndBins: E.and(
          E.get('input.packageNameMatches'),
          E.get('input.hasVersionString'),
          E.get('input.hasZtermDaemonBin'),
          E.get('input.hasWtermBin'),
        ),
        matchesRequestedVersion: E.when(
          E.eq(requested, null),
          true,
          E.or(
            E.eq(requested, ''),
            E.eq(requested, 'latest'),
            E.eq(E.get('input.manifestVersion'), requested),
          ),
        ),
        hasExactOptionalPayloadsAtVersion: E.and(
          E.get('input.optionalPayloadsMatchExpectedSet'),
          E.get('input.allOptionalPayloadsMatchManifestVersion'),
        ),
        hasZeroRuntimeDependencies: E.eq(E.get('input.runtimeDependencyCount'), 0),
      },
      outputFields: ['action', 'errorCode'],
    });
  },
};

// ---------------------------------------------------------------------------
// 2. CLI Daemon Payload Compatibility Policy
//    Chip Spec §2.1 Cold Slot = readonly CliDaemonPayloadCompatRow[]
// ---------------------------------------------------------------------------

export type CliDaemonPayloadCompatAction =
  | 'reject-payload-identity'
  | 'reject-payload-manifest-missing'
  | 'reject-payload-manifest-invalid'
  | 'reject-platform-mismatch'
  | 'reject-node-version-mismatch'
  | 'reject-node-abi-mismatch'
  | 'reject-runtime-component-missing'
  | 'accept-daemon-payload';

export type CliDaemonPayloadCompatErrorCode =
  | 'daemon_payload_identity_mismatch'
  | 'daemon_payload_manifest_missing'
  | 'daemon_package_manifest_invalid'
  | 'daemon_platform_mismatch'
  | 'daemon_node_version_mismatch'
  | 'daemon_node_abi_mismatch'
  | 'daemon_runtime_component_missing';

export interface CliDaemonPayloadCompatRow {
  readonly payloadIdentityMatches: boolean;
  readonly hasPayloadManifest: boolean | undefined;
  readonly manifestSchemaAndIdentityValid: boolean | undefined;
  readonly platformMatches: boolean | undefined;
  readonly nodeVersionSatisfied: boolean | undefined;
  readonly nodeAbiMatches: boolean | undefined;
  readonly allComponentsPresent: boolean | undefined;
  readonly action: CliDaemonPayloadCompatAction;
  readonly errorCode: CliDaemonPayloadCompatErrorCode | null;
}

// @table:decisions module=cli_daemon_management_chips object=CliDaemonPayloadCompatibilityPolicy
export const CLI_DAEMON_PAYLOAD_COMPAT_TABLE: readonly CliDaemonPayloadCompatRow[] =
  Object.freeze([
    {
      payloadIdentityMatches: false,
      hasPayloadManifest: undefined,
      manifestSchemaAndIdentityValid: undefined,
      platformMatches: undefined,
      nodeVersionSatisfied: undefined,
      nodeAbiMatches: undefined,
      allComponentsPresent: undefined,
      action: 'reject-payload-identity',
      errorCode: 'daemon_payload_identity_mismatch',
    },
    {
      payloadIdentityMatches: true,
      hasPayloadManifest: false,
      manifestSchemaAndIdentityValid: undefined,
      platformMatches: undefined,
      nodeVersionSatisfied: undefined,
      nodeAbiMatches: undefined,
      allComponentsPresent: undefined,
      action: 'reject-payload-manifest-missing',
      errorCode: 'daemon_payload_manifest_missing',
    },
    {
      payloadIdentityMatches: true,
      hasPayloadManifest: true,
      manifestSchemaAndIdentityValid: false,
      platformMatches: undefined,
      nodeVersionSatisfied: undefined,
      nodeAbiMatches: undefined,
      allComponentsPresent: undefined,
      action: 'reject-payload-manifest-invalid',
      errorCode: 'daemon_package_manifest_invalid',
    },
    {
      payloadIdentityMatches: true,
      hasPayloadManifest: true,
      manifestSchemaAndIdentityValid: true,
      platformMatches: false,
      nodeVersionSatisfied: undefined,
      nodeAbiMatches: undefined,
      allComponentsPresent: undefined,
      action: 'reject-platform-mismatch',
      errorCode: 'daemon_platform_mismatch',
    },
    {
      payloadIdentityMatches: true,
      hasPayloadManifest: true,
      manifestSchemaAndIdentityValid: true,
      platformMatches: true,
      nodeVersionSatisfied: false,
      nodeAbiMatches: undefined,
      allComponentsPresent: undefined,
      action: 'reject-node-version-mismatch',
      errorCode: 'daemon_node_version_mismatch',
    },
    {
      payloadIdentityMatches: true,
      hasPayloadManifest: true,
      manifestSchemaAndIdentityValid: true,
      platformMatches: true,
      nodeVersionSatisfied: true,
      nodeAbiMatches: false,
      allComponentsPresent: undefined,
      action: 'reject-node-abi-mismatch',
      errorCode: 'daemon_node_abi_mismatch',
    },
    {
      payloadIdentityMatches: true,
      hasPayloadManifest: true,
      manifestSchemaAndIdentityValid: true,
      platformMatches: true,
      nodeVersionSatisfied: true,
      nodeAbiMatches: true,
      allComponentsPresent: false,
      action: 'reject-runtime-component-missing',
      errorCode: 'daemon_runtime_component_missing',
    },
    {
      payloadIdentityMatches: true,
      hasPayloadManifest: true,
      manifestSchemaAndIdentityValid: true,
      platformMatches: true,
      nodeVersionSatisfied: true,
      nodeAbiMatches: true,
      allComponentsPresent: true,
      action: 'accept-daemon-payload',
      errorCode: null,
    },
  ]);

export interface CliDaemonPayloadCompatHotInput {
  readonly payloadIdentityMatches: boolean;
  readonly hasPayloadManifest: boolean;
  readonly schemaVersion: number | null;
  readonly manifestNameMatchesPayload: boolean;
  readonly manifestVersionMatchesPublic: boolean;
  readonly manifestOsMatchesHost: boolean;
  readonly manifestArchMatchesHost: boolean;
  readonly nodeVersionSatisfied: boolean;
  readonly manifestNodeAbi?: string;
  readonly hostNodeAbi: string;
  readonly hasMissingComponent: boolean;
}

export interface CliDaemonPayloadCompatOutput {
  readonly action: CliDaemonPayloadCompatAction;
  readonly errorCode: CliDaemonPayloadCompatErrorCode | null;
}

export const CLI_DAEMON_PAYLOAD_COMPAT_CHIPS: WasmCliDaemonManagementChip<
  readonly CliDaemonPayloadCompatRow[],
  CliDaemonPayloadCompatHotInput,
  CliDaemonPayloadCompatOutput
> = {
  run(table, input) {
    return matchPolicyTable<CliDaemonPayloadCompatOutput>({
      table,
      input,
      factExprs: {
        payloadIdentityMatches: E.get('input.payloadIdentityMatches'),
        hasPayloadManifest: E.get('input.hasPayloadManifest'),
        manifestSchemaAndIdentityValid: E.and(
          E.eq(E.get('input.schemaVersion'), 1),
          E.get('input.manifestNameMatchesPayload'),
          E.get('input.manifestVersionMatchesPublic'),
        ),
        platformMatches: E.and(
          E.get('input.manifestOsMatchesHost'),
          E.get('input.manifestArchMatchesHost'),
        ),
        nodeVersionSatisfied: E.get('input.nodeVersionSatisfied'),
        nodeAbiMatches: E.eq(E.get('input.manifestNodeAbi'), E.get('input.hostNodeAbi')),
        allComponentsPresent: E.not(E.get('input.hasMissingComponent')),
      },
      outputFields: ['action', 'errorCode'],
    });
  },
};

// ---------------------------------------------------------------------------
// 3. CLI Daemon Native & Darwin Helper Probe Policy
//    Chip Spec §2.1 Cold Slot = readonly CliDaemonNativeProbeRow[]
// ---------------------------------------------------------------------------

export type CliDaemonNativeProbeAction =
  | 'reject-native-load'
  | 'accept-non-darwin-native'
  | 'accept-darwin-helper-ok'
  | 'accept-darwin-permission-denied'
  | 'reject-darwin-helper-incompatible';

export type CliDaemonNativeProbeErrorCode =
  | 'daemon_native_load_failed'
  | 'daemon_native_helper_incompatible';

export interface CliDaemonNativeProbeRow {
  readonly nativeModulesLoaded: boolean;
  readonly isDarwinPlatform: boolean | undefined;
  readonly helperProbeSucceeded: boolean | undefined;
  readonly isScreenRecordingPermissionExit: boolean | undefined;
  readonly action: CliDaemonNativeProbeAction;
  readonly errorCode: CliDaemonNativeProbeErrorCode | null;
}

// @table:decisions module=cli_daemon_management_chips object=CliDaemonDarwinHelperProbePolicy
export const CLI_DAEMON_NATIVE_PROBE_TABLE: readonly CliDaemonNativeProbeRow[] =
  Object.freeze([
    {
      nativeModulesLoaded: false,
      isDarwinPlatform: undefined,
      helperProbeSucceeded: undefined,
      isScreenRecordingPermissionExit: undefined,
      action: 'reject-native-load',
      errorCode: 'daemon_native_load_failed',
    },
    {
      nativeModulesLoaded: true,
      isDarwinPlatform: false,
      helperProbeSucceeded: undefined,
      isScreenRecordingPermissionExit: undefined,
      action: 'accept-non-darwin-native',
      errorCode: null,
    },
    {
      nativeModulesLoaded: true,
      isDarwinPlatform: true,
      helperProbeSucceeded: true,
      isScreenRecordingPermissionExit: undefined,
      action: 'accept-darwin-helper-ok',
      errorCode: null,
    },
    {
      nativeModulesLoaded: true,
      isDarwinPlatform: true,
      helperProbeSucceeded: false,
      isScreenRecordingPermissionExit: true,
      action: 'accept-darwin-permission-denied',
      errorCode: null,
    },
    {
      nativeModulesLoaded: true,
      isDarwinPlatform: true,
      helperProbeSucceeded: false,
      isScreenRecordingPermissionExit: false,
      action: 'reject-darwin-helper-incompatible',
      errorCode: 'daemon_native_helper_incompatible',
    },
  ]);

export interface CliDaemonNativeProbeHotInput {
  readonly nativeModulesLoaded: boolean;
  readonly platform: string;
  readonly helperProbeSucceeded: boolean;
  readonly helperExitCode: number | null;
  readonly helperOutputMentionsScreenRecording: boolean;
}

export interface CliDaemonNativeProbeOutput {
  readonly action: CliDaemonNativeProbeAction;
  readonly errorCode: CliDaemonNativeProbeErrorCode | null;
}

export const CLI_DAEMON_NATIVE_PROBE_CHIPS: WasmCliDaemonManagementChip<
  readonly CliDaemonNativeProbeRow[],
  CliDaemonNativeProbeHotInput,
  CliDaemonNativeProbeOutput
> = {
  run(table, input) {
    return matchPolicyTable<CliDaemonNativeProbeOutput>({
      table,
      input,
      factExprs: {
        nativeModulesLoaded: E.get('input.nativeModulesLoaded'),
        isDarwinPlatform: E.eq(E.get('input.platform'), 'darwin'),
        helperProbeSucceeded: E.get('input.helperProbeSucceeded'),
        isScreenRecordingPermissionExit: E.and(
          E.eq(E.get('input.helperExitCode'), 5),
          E.get('input.helperOutputMentionsScreenRecording'),
        ),
      },
      outputFields: ['action', 'errorCode'],
    });
  },
};

// ---------------------------------------------------------------------------
// 4. CLI Daemon Read-Only Command Preflight Policy
//    Chip Spec §2.1 Cold Slot = readonly CliDaemonReadOnlyPreflightRow[]
// ---------------------------------------------------------------------------

export type CliDaemonReadOnlyPreflightPhase = 'migration' | 'entry';

export type CliDaemonReadOnlyPreflightAction =
  | 'require-legacy-migration'
  | 'proceed-resolve-prefix'
  | 'reject-entry-missing'
  | 'proceed-invoke-entry';

export type CliDaemonReadOnlyPreflightErrorCode =
  | 'legacy_migration_required'
  | 'daemon_entry_missing';

export type CliDaemonReadOnlyPreflightState =
  | 'legacy_migration_required'
  | 'entry_unavailable';

export interface CliDaemonReadOnlyPreflightRow {
  readonly phase: CliDaemonReadOnlyPreflightPhase;
  readonly hasZtermHome: boolean | undefined;
  readonly hasLegacyWtermHome: boolean | undefined;
  readonly hasEntryBinary: boolean | undefined;
  readonly action: CliDaemonReadOnlyPreflightAction;
  readonly state: CliDaemonReadOnlyPreflightState | null;
  readonly errorCode: CliDaemonReadOnlyPreflightErrorCode | null;
}

// @table:decisions module=cli_daemon_management_chips object=CliDaemonReadOnlyCommandPreflight
export const CLI_DAEMON_READONLY_PREFLIGHT_TABLE: readonly CliDaemonReadOnlyPreflightRow[] =
  Object.freeze([
    {
      phase: 'migration',
      hasZtermHome: false,
      hasLegacyWtermHome: true,
      hasEntryBinary: undefined,
      action: 'require-legacy-migration',
      state: 'legacy_migration_required',
      errorCode: 'legacy_migration_required',
    },
    {
      phase: 'migration',
      hasZtermHome: true,
      hasLegacyWtermHome: undefined,
      hasEntryBinary: undefined,
      action: 'proceed-resolve-prefix',
      state: null,
      errorCode: null,
    },
    {
      phase: 'migration',
      hasZtermHome: false,
      hasLegacyWtermHome: false,
      hasEntryBinary: undefined,
      action: 'proceed-resolve-prefix',
      state: null,
      errorCode: null,
    },
    {
      phase: 'entry',
      hasZtermHome: undefined,
      hasLegacyWtermHome: undefined,
      hasEntryBinary: false,
      action: 'reject-entry-missing',
      state: 'entry_unavailable',
      errorCode: 'daemon_entry_missing',
    },
    {
      phase: 'entry',
      hasZtermHome: undefined,
      hasLegacyWtermHome: undefined,
      hasEntryBinary: true,
      action: 'proceed-invoke-entry',
      state: null,
      errorCode: null,
    },
  ]);

export interface CliDaemonReadOnlyPreflightHotInput {
  readonly phase: CliDaemonReadOnlyPreflightPhase;
  readonly hasZtermHome: boolean;
  readonly hasLegacyWtermHome: boolean;
  readonly hasEntryBinary: boolean;
}

export interface CliDaemonReadOnlyPreflightOutput {
  readonly action: CliDaemonReadOnlyPreflightAction;
  readonly state: CliDaemonReadOnlyPreflightState | null;
  readonly errorCode: CliDaemonReadOnlyPreflightErrorCode | null;
}

export const CLI_DAEMON_READONLY_PREFLIGHT_CHIPS: WasmCliDaemonManagementChip<
  readonly CliDaemonReadOnlyPreflightRow[],
  CliDaemonReadOnlyPreflightHotInput,
  CliDaemonReadOnlyPreflightOutput
> = {
  run(table, input) {
    return matchPolicyTable<CliDaemonReadOnlyPreflightOutput>({
      table,
      input,
      factExprs: {
        phase: E.get('input.phase'),
        hasZtermHome: E.get('input.hasZtermHome'),
        hasLegacyWtermHome: E.get('input.hasLegacyWtermHome'),
        hasEntryBinary: E.get('input.hasEntryBinary'),
      },
      outputFields: ['action', 'state', 'errorCode'],
    });
  },
};
