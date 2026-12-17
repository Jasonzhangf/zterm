import {
  bindTypedChips,
  chip,
  type CompositeChip,
} from '../../../shared/src/fsm/chips.js';
import { decideRow } from '../../../shared/src/fsm/table-engine.js';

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

interface ClassifiedDaemonPublicManifestFacts {
  readonly hasValidPackageIdentityAndBins: boolean;
  readonly matchesRequestedVersion: boolean;
  readonly hasExactOptionalPayloadsAtVersion: boolean;
  readonly hasZeroRuntimeDependencies: boolean;
}

export interface CliDaemonPublicManifestOutput {
  readonly action: CliDaemonPublicManifestAction;
  readonly errorCode: CliDaemonPublicManifestErrorCode | null;
}

export const CLI_DAEMON_PUBLIC_MANIFEST_CHIPS: CompositeChip<
  readonly CliDaemonPublicManifestRow[],
  CliDaemonPublicManifestHotInput,
  CliDaemonPublicManifestOutput
> = bindTypedChips(
  'cli_daemon_management.public_manifest_validation.chips',
  'daemon_public_manifest_facts',
  'daemon_public_manifest_plan',
  [
    chip<
      readonly CliDaemonPublicManifestRow[],
      CliDaemonPublicManifestHotInput,
      ClassifiedDaemonPublicManifestFacts
    >(
      'classify_daemon_public_manifest_facts',
      'daemon_public_manifest_facts',
      'classified_daemon_public_manifest_facts',
      'Pure',
      (_table, input) => {
        const hasValidPackageIdentityAndBins =
          input.packageNameMatches
          && input.hasVersionString
          && input.hasZtermDaemonBin
          && input.hasWtermBin;
        const matchesRequestedVersion =
          !input.requestedVersion
          || input.requestedVersion === 'latest'
          || input.manifestVersion === input.requestedVersion;
        return {
          hasValidPackageIdentityAndBins,
          matchesRequestedVersion,
          hasExactOptionalPayloadsAtVersion:
            input.optionalPayloadsMatchExpectedSet
            && input.allOptionalPayloadsMatchManifestVersion,
          hasZeroRuntimeDependencies: input.runtimeDependencyCount === 0,
        };
      },
    ),
    chip<
      readonly CliDaemonPublicManifestRow[],
      ClassifiedDaemonPublicManifestFacts,
      CliDaemonPublicManifestOutput
    >(
      'decide_daemon_public_manifest_validation',
      'classified_daemon_public_manifest_facts',
      'daemon_public_manifest_plan',
      'Pure',
      (table, facts) => {
        const row = decideRow(
          table,
          (candidate) =>
            candidate.hasValidPackageIdentityAndBins
              === facts.hasValidPackageIdentityAndBins
            && (
              candidate.matchesRequestedVersion === undefined
              || candidate.matchesRequestedVersion
                === facts.matchesRequestedVersion
            )
            && (
              candidate.hasExactOptionalPayloadsAtVersion === undefined
              || candidate.hasExactOptionalPayloadsAtVersion
                === facts.hasExactOptionalPayloadsAtVersion
            )
            && (
              candidate.hasZeroRuntimeDependencies === undefined
              || candidate.hasZeroRuntimeDependencies
                === facts.hasZeroRuntimeDependencies
            ),
        );
        return {
          action: row.action,
          errorCode: row.errorCode,
        };
      },
    ),
  ],
);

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

interface ClassifiedDaemonPayloadCompatFacts {
  readonly payloadIdentityMatches: boolean;
  readonly hasPayloadManifest: boolean;
  readonly manifestSchemaAndIdentityValid: boolean;
  readonly platformMatches: boolean;
  readonly nodeVersionSatisfied: boolean;
  readonly nodeAbiMatches: boolean;
  readonly allComponentsPresent: boolean;
}

export interface CliDaemonPayloadCompatOutput {
  readonly action: CliDaemonPayloadCompatAction;
  readonly errorCode: CliDaemonPayloadCompatErrorCode | null;
}

export const CLI_DAEMON_PAYLOAD_COMPAT_CHIPS: CompositeChip<
  readonly CliDaemonPayloadCompatRow[],
  CliDaemonPayloadCompatHotInput,
  CliDaemonPayloadCompatOutput
> = bindTypedChips(
  'cli_daemon_management.payload_compatibility.chips',
  'daemon_payload_compat_facts',
  'daemon_payload_compat_plan',
  [
    chip<
      readonly CliDaemonPayloadCompatRow[],
      CliDaemonPayloadCompatHotInput,
      ClassifiedDaemonPayloadCompatFacts
    >(
      'classify_daemon_payload_compat_facts',
      'daemon_payload_compat_facts',
      'classified_daemon_payload_compat_facts',
      'Pure',
      (_table, input) => ({
        payloadIdentityMatches: input.payloadIdentityMatches,
        hasPayloadManifest: input.hasPayloadManifest,
        manifestSchemaAndIdentityValid:
          input.schemaVersion === 1
          && input.manifestNameMatchesPayload
          && input.manifestVersionMatchesPublic,
        platformMatches:
          input.manifestOsMatchesHost && input.manifestArchMatchesHost,
        nodeVersionSatisfied: input.nodeVersionSatisfied,
        nodeAbiMatches: input.manifestNodeAbi === input.hostNodeAbi,
        allComponentsPresent: !input.hasMissingComponent,
      }),
    ),
    chip<
      readonly CliDaemonPayloadCompatRow[],
      ClassifiedDaemonPayloadCompatFacts,
      CliDaemonPayloadCompatOutput
    >(
      'decide_daemon_payload_compatibility',
      'classified_daemon_payload_compat_facts',
      'daemon_payload_compat_plan',
      'Pure',
      (table, facts) => {
        const row = decideRow(
          table,
          (candidate) =>
            candidate.payloadIdentityMatches === facts.payloadIdentityMatches
            && (
              candidate.hasPayloadManifest === undefined
              || candidate.hasPayloadManifest === facts.hasPayloadManifest
            )
            && (
              candidate.manifestSchemaAndIdentityValid === undefined
              || candidate.manifestSchemaAndIdentityValid
                === facts.manifestSchemaAndIdentityValid
            )
            && (
              candidate.platformMatches === undefined
              || candidate.platformMatches === facts.platformMatches
            )
            && (
              candidate.nodeVersionSatisfied === undefined
              || candidate.nodeVersionSatisfied === facts.nodeVersionSatisfied
            )
            && (
              candidate.nodeAbiMatches === undefined
              || candidate.nodeAbiMatches === facts.nodeAbiMatches
            )
            && (
              candidate.allComponentsPresent === undefined
              || candidate.allComponentsPresent === facts.allComponentsPresent
            ),
        );
        return {
          action: row.action,
          errorCode: row.errorCode,
        };
      },
    ),
  ],
);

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

interface ClassifiedDaemonNativeProbeFacts {
  readonly nativeModulesLoaded: boolean;
  readonly isDarwinPlatform: boolean;
  readonly helperProbeSucceeded: boolean;
  readonly isScreenRecordingPermissionExit: boolean;
}

export interface CliDaemonNativeProbeOutput {
  readonly action: CliDaemonNativeProbeAction;
  readonly errorCode: CliDaemonNativeProbeErrorCode | null;
}

export const CLI_DAEMON_NATIVE_PROBE_CHIPS: CompositeChip<
  readonly CliDaemonNativeProbeRow[],
  CliDaemonNativeProbeHotInput,
  CliDaemonNativeProbeOutput
> = bindTypedChips(
  'cli_daemon_management.darwin_helper_probe.chips',
  'daemon_native_probe_facts',
  'daemon_native_probe_plan',
  [
    chip<
      readonly CliDaemonNativeProbeRow[],
      CliDaemonNativeProbeHotInput,
      ClassifiedDaemonNativeProbeFacts
    >(
      'classify_daemon_native_probe_facts',
      'daemon_native_probe_facts',
      'classified_daemon_native_probe_facts',
      'Pure',
      (_table, input) => ({
        nativeModulesLoaded: input.nativeModulesLoaded,
        isDarwinPlatform: input.platform === 'darwin',
        helperProbeSucceeded: input.helperProbeSucceeded,
        isScreenRecordingPermissionExit:
          input.helperExitCode === 5
          && input.helperOutputMentionsScreenRecording,
      }),
    ),
    chip<
      readonly CliDaemonNativeProbeRow[],
      ClassifiedDaemonNativeProbeFacts,
      CliDaemonNativeProbeOutput
    >(
      'decide_daemon_native_probe_outcome',
      'classified_daemon_native_probe_facts',
      'daemon_native_probe_plan',
      'Pure',
      (table, facts) => {
        const row = decideRow(
          table,
          (candidate) =>
            candidate.nativeModulesLoaded === facts.nativeModulesLoaded
            && (
              candidate.isDarwinPlatform === undefined
              || candidate.isDarwinPlatform === facts.isDarwinPlatform
            )
            && (
              candidate.helperProbeSucceeded === undefined
              || candidate.helperProbeSucceeded === facts.helperProbeSucceeded
            )
            && (
              candidate.isScreenRecordingPermissionExit === undefined
              || candidate.isScreenRecordingPermissionExit
                === facts.isScreenRecordingPermissionExit
            ),
        );
        return {
          action: row.action,
          errorCode: row.errorCode,
        };
      },
    ),
  ],
);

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

export const CLI_DAEMON_READONLY_PREFLIGHT_CHIPS: CompositeChip<
  readonly CliDaemonReadOnlyPreflightRow[],
  CliDaemonReadOnlyPreflightHotInput,
  CliDaemonReadOnlyPreflightOutput
> = bindTypedChips(
  'cli_daemon_management.readonly_command_preflight.chips',
  'daemon_readonly_preflight_facts',
  'daemon_readonly_preflight_plan',
  [
    chip<
      readonly CliDaemonReadOnlyPreflightRow[],
      CliDaemonReadOnlyPreflightHotInput,
      CliDaemonReadOnlyPreflightHotInput
    >(
      'classify_daemon_readonly_preflight_facts',
      'daemon_readonly_preflight_facts',
      'classified_daemon_readonly_preflight_facts',
      'Pure',
      (_table, input) => ({
        phase: input.phase,
        hasZtermHome: input.hasZtermHome,
        hasLegacyWtermHome: input.hasLegacyWtermHome,
        hasEntryBinary: input.hasEntryBinary,
      }),
    ),
    chip<
      readonly CliDaemonReadOnlyPreflightRow[],
      CliDaemonReadOnlyPreflightHotInput,
      CliDaemonReadOnlyPreflightOutput
    >(
      'decide_daemon_readonly_preflight_action',
      'classified_daemon_readonly_preflight_facts',
      'daemon_readonly_preflight_plan',
      'Pure',
      (table, facts) => {
        const row = decideRow(
          table,
          (candidate) =>
            candidate.phase === facts.phase
            && (
              candidate.hasZtermHome === undefined
              || candidate.hasZtermHome === facts.hasZtermHome
            )
            && (
              candidate.hasLegacyWtermHome === undefined
              || candidate.hasLegacyWtermHome === facts.hasLegacyWtermHome
            )
            && (
              candidate.hasEntryBinary === undefined
              || candidate.hasEntryBinary === facts.hasEntryBinary
            ),
        );
        return {
          action: row.action,
          state: row.state,
          errorCode: row.errorCode,
        };
      },
    ),
  ],
);
