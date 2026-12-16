import { describe, expect, it } from 'vitest';
import {
  CLI_SLOT_BINDING_PREFLIGHT_CHIPS,
  CLI_SLOT_BINDING_PREFLIGHT_TABLE,
  CLI_SLOT_LIST_PROJECTION_CHIPS,
  CLI_SLOT_LIST_PROJECTION_TABLE,
  CLI_SLOT_SET_AND_PREVIEW_CHIPS,
  CLI_SLOT_SET_AND_PREVIEW_TABLE,
  CLI_SLOT_SYNC_SCOPE_CHIPS,
  CLI_SLOT_SYNC_SCOPE_TABLE,
  type CliSlotBindingPreflightRow,
  type CliSlotListProjectionRow,
  type CliSlotSetAndPreviewRow,
  type CliSlotSyncScopeRow,
} from './cli-slot-cli-chips.js';

describe('Wave 18B: cli-slot-cli Chip Spec 4-slot circuits', () => {
  it('enforces frozen Cold Tables and 2-stage Pure execution graphs across all 4 circuits', () => {
    expect(Object.isFrozen(CLI_SLOT_BINDING_PREFLIGHT_TABLE)).toBe(true);
    expect(Object.isFrozen(CLI_SLOT_LIST_PROJECTION_TABLE)).toBe(true);
    expect(Object.isFrozen(CLI_SLOT_SYNC_SCOPE_TABLE)).toBe(true);
    expect(Object.isFrozen(CLI_SLOT_SET_AND_PREVIEW_TABLE)).toBe(true);

    for (const circuit of [
      CLI_SLOT_BINDING_PREFLIGHT_CHIPS,
      CLI_SLOT_LIST_PROJECTION_CHIPS,
      CLI_SLOT_SYNC_SCOPE_CHIPS,
      CLI_SLOT_SET_AND_PREVIEW_CHIPS,
    ]) {
      const inspected = circuit.inspect();
      expect(inspected.execution).toHaveLength(2);
      expect(inspected.execution.every((step) => step.effect === 'Pure')).toBe(true);
    }
  });

  it('proves Cold-Table swap flips slot binding preflight verdict without modifying Chip code', () => {
    const hotInput = {
      stage: 'directory-server' as const,
      hasCompleteIdentityStrings: true,
      backendValid: true,
      widthModeValid: true,
      hasStoredAuth: true,
      authMatchesBinding: true,
      matchingDeviceCount: 1,
      daemonHostMatches: false,
    };

    expect(
      CLI_SLOT_BINDING_PREFLIGHT_CHIPS.run(
        CLI_SLOT_BINDING_PREFLIGHT_TABLE,
        hotInput,
      ),
    ).toEqual({
      outcome: 'reject-server-identity-changed',
      errorCode: 'server_identity_changed',
    });

    const customTable: readonly CliSlotBindingPreflightRow[] = Object.freeze(
      CLI_SLOT_BINDING_PREFLIGHT_TABLE.map(
        (row): CliSlotBindingPreflightRow =>
          row.stage === 'directory-server' && row.exactServerMatched === false
            ? {
                ...row,
                outcome: 'admit-stage',
                errorCode: null,
              }
            : row,
      ),
    );

    expect(
      CLI_SLOT_BINDING_PREFLIGHT_CHIPS.run(customTable, hotInput),
    ).toEqual({
      outcome: 'admit-stage',
      errorCode: null,
    });
  });

  it('proves Cold-Table swap flips slot list device presence projection', () => {
    const hotInput = {
      hasDirectory: true,
      slotFoundInDirectory: true,
      hasDaemon: true,
      daemonConnected: false,
      clientConnected: true,
    };

    expect(
      CLI_SLOT_LIST_PROJECTION_CHIPS.run(
        CLI_SLOT_LIST_PROJECTION_TABLE,
        hotInput,
      ),
    ).toEqual({
      slotRowMode: 'directory-device',
      slotStatusLabel: 'offline',
      daemonBadge: 'daemon:offline',
      clientBadge: 'client:online',
    });

    const customTable: readonly CliSlotListProjectionRow[] = Object.freeze(
      CLI_SLOT_LIST_PROJECTION_TABLE.map(
        (row): CliSlotListProjectionRow =>
          row.hasDaemon === true && row.daemonConnected === false
            ? {
                ...row,
                slotStatusLabel: 'no-daemon',
                daemonBadge: 'daemon:none',
              }
            : row,
      ),
    );

    expect(
      CLI_SLOT_LIST_PROJECTION_CHIPS.run(customTable, hotInput),
    ).toEqual({
      slotRowMode: 'directory-device',
      slotStatusLabel: 'no-daemon',
      daemonBadge: 'daemon:none',
      clientBadge: 'client:online',
    });
  });

  it('proves Cold-Table swap flips slot sync scope & message template selection', () => {
    const hotInput = {
      direction: 'pull' as const,
      argCount: 1,
      firstArgIsAllFlag: true,
      parsedSlotNumber: null,
      syncedCount: 0,
    };

    expect(
      CLI_SLOT_SYNC_SCOPE_CHIPS.run(CLI_SLOT_SYNC_SCOPE_TABLE, hotInput),
    ).toEqual({
      scopeOutcome: 'all',
      messageTemplate: 'pull-all-empty',
    });

    const customTable: readonly CliSlotSyncScopeRow[] = Object.freeze(
      CLI_SLOT_SYNC_SCOPE_TABLE.map(
        (row): CliSlotSyncScopeRow =>
          row.direction === 'pull' && row.hasZeroSyncedCount === true
            ? {
                ...row,
                messageTemplate: 'pull-all-count',
              }
            : row,
      ),
    );

    expect(CLI_SLOT_SYNC_SCOPE_CHIPS.run(customTable, hotInput)).toEqual({
      scopeOutcome: 'all',
      messageTemplate: 'pull-all-count',
    });
  });

  it('proves Cold-Table swap flips slot set validation & snapshot preview action', () => {
    const hotInput = {
      mode: 'preview-snapshot' as const,
      hasValidSlot: true,
      hasOptionSyntaxError: false,
      widthModeSupported: true,
      optionArgsLength: 0,
      expectedOptionArgsLength: 0,
      snapshotStatus: 'unavailable' as const,
    };

    expect(
      CLI_SLOT_SET_AND_PREVIEW_CHIPS.run(
        CLI_SLOT_SET_AND_PREVIEW_TABLE,
        hotInput,
      ),
    ).toBe('print-preview-unavailable');

    const customTable: readonly CliSlotSetAndPreviewRow[] = Object.freeze(
      CLI_SLOT_SET_AND_PREVIEW_TABLE.map(
        (row): CliSlotSetAndPreviewRow =>
          row.mode === 'preview-snapshot' && row.snapshotStatus === 'unavailable'
            ? {
                ...row,
                action: 'print-preview-failed',
              }
            : row,
      ),
    );

    expect(CLI_SLOT_SET_AND_PREVIEW_CHIPS.run(customTable, hotInput)).toBe(
      'print-preview-failed',
    );
  });
});
