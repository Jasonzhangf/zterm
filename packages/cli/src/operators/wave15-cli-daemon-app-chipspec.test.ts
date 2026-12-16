import { describe, expect, it } from 'vitest';
import {
  CLI_APP_ERROR_CODE_CHIPS,
  CLI_APP_ERROR_CODE_TABLE,
  CLI_APP_FILE_CHUNK_STEP_CHIPS,
  CLI_APP_FILE_CHUNK_STEP_TABLE,
  CLI_APP_FILE_START_CONTINUATION_CHIPS,
  CLI_APP_FILE_START_CONTINUATION_TABLE,
  CLI_APP_FRAME_EXIT_CODE_CHIPS,
  CLI_APP_FRAME_EXIT_CODE_TABLE,
  type CliAppCliErrorCodeRow,
  type CliAppFileChunkStepRow,
  type CliAppFileStartContinuationRow,
  type CliAppFrameExitCodeRow,
} from './cli-app-messaging-chips';
import {
  CLI_DAEMON_NATIVE_PROBE_CHIPS,
  CLI_DAEMON_NATIVE_PROBE_TABLE,
  CLI_DAEMON_PAYLOAD_COMPAT_CHIPS,
  CLI_DAEMON_PAYLOAD_COMPAT_TABLE,
  CLI_DAEMON_PUBLIC_MANIFEST_CHIPS,
  CLI_DAEMON_PUBLIC_MANIFEST_TABLE,
  CLI_DAEMON_READONLY_PREFLIGHT_CHIPS,
  CLI_DAEMON_READONLY_PREFLIGHT_TABLE,
  type CliDaemonNativeProbeRow,
  type CliDaemonPayloadCompatRow,
  type CliDaemonPublicManifestRow,
  type CliDaemonReadOnlyPreflightRow,
} from './cli-daemon-management-chips';

describe('Wave 15 CLI Daemon Management & App Messaging Chip Spec Circuits', () => {
  it('validates public daemon manifest and flips version mismatch via Cold-Table swap', () => {
    const hotInput = {
      packageNameMatches: true,
      hasVersionString: true,
      hasZtermDaemonBin: true,
      hasWtermBin: true,
      requestedVersion: '0.9.0',
      manifestVersion: '0.8.0',
      optionalPayloadsMatchExpectedSet: true,
      allOptionalPayloadsMatchManifestVersion: true,
      runtimeDependencyCount: 0,
    };
    expect(
      CLI_DAEMON_PUBLIC_MANIFEST_CHIPS.run(
        CLI_DAEMON_PUBLIC_MANIFEST_TABLE,
        hotInput,
      ),
    ).toEqual({
      action: 'reject-version-mismatch',
      errorCode: 'daemon_package_version_mismatch',
    });

    const swappedTable: readonly CliDaemonPublicManifestRow[] = Object.freeze(
      CLI_DAEMON_PUBLIC_MANIFEST_TABLE.map(
        (row): CliDaemonPublicManifestRow =>
          row.action === 'reject-version-mismatch'
            ? {
                ...row,
                action: 'accept-public-manifest',
                errorCode: null,
              }
            : row,
      ),
    );
    expect(
      CLI_DAEMON_PUBLIC_MANIFEST_CHIPS.run(swappedTable, hotInput),
    ).toEqual({
      action: 'accept-public-manifest',
      errorCode: null,
    });
    expect(CLI_DAEMON_PUBLIC_MANIFEST_CHIPS.inspect().graph.nodes).toHaveLength(
      2,
    );
  });

  it('evaluates payload ABI compatibility and swaps ABI tolerance via Cold-Table slot', () => {
    const hotInput = {
      payloadIdentityMatches: true,
      hasPayloadManifest: true,
      schemaVersion: 1,
      manifestNameMatchesPayload: true,
      manifestVersionMatchesPublic: true,
      manifestOsMatchesHost: true,
      manifestArchMatchesHost: true,
      nodeVersionSatisfied: true,
      manifestNodeAbi: '127',
      hostNodeAbi: '131',
      hasMissingComponent: false,
    };
    expect(
      CLI_DAEMON_PAYLOAD_COMPAT_CHIPS.run(
        CLI_DAEMON_PAYLOAD_COMPAT_TABLE,
        hotInput,
      ),
    ).toEqual({
      action: 'reject-node-abi-mismatch',
      errorCode: 'daemon_node_abi_mismatch',
    });

    const swappedTable: readonly CliDaemonPayloadCompatRow[] = Object.freeze(
      CLI_DAEMON_PAYLOAD_COMPAT_TABLE.map(
        (row): CliDaemonPayloadCompatRow =>
          row.action === 'reject-node-abi-mismatch'
            ? {
                ...row,
                action: 'accept-daemon-payload',
                errorCode: null,
              }
            : row,
      ),
    );
    expect(CLI_DAEMON_PAYLOAD_COMPAT_CHIPS.run(swappedTable, hotInput)).toEqual(
      {
        action: 'accept-daemon-payload',
        errorCode: null,
      },
    );
  });

  it('tolerates Darwin screen-recording exit 5 by default and rejects it under strict Cold-Table swap', () => {
    const hotInput = {
      nativeModulesLoaded: true,
      platform: 'darwin',
      helperProbeSucceeded: false,
      helperExitCode: 5,
      helperOutputMentionsScreenRecording: true,
    };
    expect(
      CLI_DAEMON_NATIVE_PROBE_CHIPS.run(
        CLI_DAEMON_NATIVE_PROBE_TABLE,
        hotInput,
      ),
    ).toEqual({
      action: 'accept-darwin-permission-denied',
      errorCode: null,
    });

    const strictTable: readonly CliDaemonNativeProbeRow[] = Object.freeze(
      CLI_DAEMON_NATIVE_PROBE_TABLE.map(
        (row): CliDaemonNativeProbeRow =>
          row.action === 'accept-darwin-permission-denied'
            ? {
                ...row,
                action: 'reject-darwin-helper-incompatible',
                errorCode: 'daemon_native_helper_incompatible',
              }
            : row,
      ),
    );
    expect(CLI_DAEMON_NATIVE_PROBE_CHIPS.run(strictTable, hotInput)).toEqual({
      action: 'reject-darwin-helper-incompatible',
      errorCode: 'daemon_native_helper_incompatible',
    });
  });

  it('enforces read-only legacy .wterm migration preflight and flips via Cold-Table swap', () => {
    const hotInput = {
      phase: 'migration' as const,
      hasZtermHome: false,
      hasLegacyWtermHome: true,
      hasEntryBinary: false,
    };
    expect(
      CLI_DAEMON_READONLY_PREFLIGHT_CHIPS.run(
        CLI_DAEMON_READONLY_PREFLIGHT_TABLE,
        hotInput,
      ),
    ).toEqual({
      action: 'require-legacy-migration',
      state: 'legacy_migration_required',
      errorCode: 'legacy_migration_required',
    });

    const permissiveTable: readonly CliDaemonReadOnlyPreflightRow[] =
      Object.freeze(
        CLI_DAEMON_READONLY_PREFLIGHT_TABLE.map(
          (row): CliDaemonReadOnlyPreflightRow =>
            row.action === 'require-legacy-migration'
              ? {
                  ...row,
                  action: 'proceed-resolve-prefix',
                  state: null,
                  errorCode: null,
                }
              : row,
        ),
      );
    expect(
      CLI_DAEMON_READONLY_PREFLIGHT_CHIPS.run(permissiveTable, hotInput),
    ).toEqual({
      action: 'proceed-resolve-prefix',
      state: null,
      errorCode: null,
    });
  });

  it('maps AppCliError codes and remaps peer_not_found via Cold-Table swap', () => {
    const hotInput = { rawCliCode: 'peer_not_found' };
    expect(
      CLI_APP_ERROR_CODE_CHIPS.run(CLI_APP_ERROR_CODE_TABLE, hotInput),
    ).toBe('not_found');

    const swappedTable: readonly CliAppCliErrorCodeRow[] = Object.freeze(
      CLI_APP_ERROR_CODE_TABLE.map(
        (row): CliAppCliErrorCodeRow =>
          row.normalizedCode === 'peer_not_found'
            ? { ...row, appErrorCode: 'unreachable' }
            : row,
      ),
    );
    expect(CLI_APP_ERROR_CODE_CHIPS.run(swappedTable, hotInput)).toBe(
      'unreachable',
    );
  });

  it('projects server frame exit codes and swaps resultUnknown exit code via Cold-Table slot', () => {
    const hotInput = {
      frameType: 'app-send-result',
      sendStatus: 'resultUnknown',
    };
    expect(
      CLI_APP_FRAME_EXIT_CODE_CHIPS.run(
        CLI_APP_FRAME_EXIT_CODE_TABLE,
        hotInput,
      ),
    ).toBe(3);

    const swappedTable: readonly CliAppFrameExitCodeRow[] = Object.freeze(
      CLI_APP_FRAME_EXIT_CODE_TABLE.map(
        (row): CliAppFrameExitCodeRow =>
          row.frameCategory === 'app-send-result'
          && row.sendStatusBucket === 'unknown'
            ? { ...row, exitCode: 75 }
            : row,
      ),
    );
    expect(CLI_APP_FRAME_EXIT_CODE_CHIPS.run(swappedTable, hotInput)).toBe(75);
  });

  it('gates file-start continuation and swaps non-receiving status handling via Cold-Table slot', () => {
    const hotInput = {
      startFrameType: 'app-send-result',
      startStatus: 'received',
      persistedOffset: 0,
      totalBytes: 1024,
    };
    expect(
      CLI_APP_FILE_START_CONTINUATION_CHIPS.run(
        CLI_APP_FILE_START_CONTINUATION_TABLE,
        hotInput,
      ),
    ).toEqual({
      action: 'passthrough-start-frame',
      errorCode: null,
      initialOffset: 0,
    });

    const swappedTable: readonly CliAppFileStartContinuationRow[] =
      Object.freeze(
        CLI_APP_FILE_START_CONTINUATION_TABLE.map(
          (row): CliAppFileStartContinuationRow =>
            row.startFrameKind === 'app-send-result'
            && row.isReceivingStatus === false
              ? {
                  ...row,
                  action: 'emit-unexpected-start-error',
                  errorCode: 'invalid_frame',
                }
              : row,
        ),
      );
    expect(
      CLI_APP_FILE_START_CONTINUATION_CHIPS.run(swappedTable, hotInput),
    ).toEqual({
      action: 'emit-unexpected-start-error',
      errorCode: 'invalid_frame',
      initialOffset: 0,
    });
  });

  it('validates file chunk step advancement and swaps resultUnknown chunk handling via Cold-Table slot', () => {
    const hotInput = {
      phase: 'post-send' as const,
      offset: 0,
      chunkBytes: 16384,
      totalBytes: 32768,
      expectedLength: 16384,
      responseFrameType: 'app-send-result',
      responseStatus: 'resultUnknown',
    };
    expect(
      CLI_APP_FILE_CHUNK_STEP_CHIPS.run(
        CLI_APP_FILE_CHUNK_STEP_TABLE,
        hotInput,
      ),
    ).toEqual({
      action: 'passthrough-chunk-frame',
      errorCode: null,
      nextOffset: 16384,
    });

    const swappedTable: readonly CliAppFileChunkStepRow[] = Object.freeze(
      CLI_APP_FILE_CHUNK_STEP_TABLE.map(
        (row): CliAppFileChunkStepRow =>
          row.phase === 'post-send'
          && row.responseFrameKind === 'app-send-result'
          && row.isResultUnknownStatus === true
            ? {
                ...row,
                action: 'emit-missing-durable-offset-error',
                errorCode: 'result_unknown',
              }
            : row,
      ),
    );
    expect(CLI_APP_FILE_CHUNK_STEP_CHIPS.run(swappedTable, hotInput)).toEqual({
      action: 'emit-missing-durable-offset-error',
      errorCode: 'result_unknown',
      nextOffset: 16384,
    });
  });
});
