import { describe, expect, it } from 'vitest';
import {
  CLI_ACCOUNT_HTTP_RESPONSE_GATE_CHIPS,
  CLI_ACCOUNT_HTTP_RESPONSE_GATE_TABLE,
  CLI_ACCOUNT_RELAY_URL_VALIDATE_CHIPS,
  CLI_ACCOUNT_RELAY_URL_VALIDATE_TABLE,
  CLI_ACCOUNT_SLOT_HTTP_ACTION_CHIPS,
  CLI_ACCOUNT_SLOT_HTTP_ACTION_TABLE,
  CLI_ACCOUNT_SLOT_SERVER_ERROR_CHIPS,
  CLI_ACCOUNT_SLOT_SERVER_ERROR_TABLE,
  type CliAccountHttpResponseGateRow,
  type CliAccountRelayUrlValidateRow,
  type CliAccountSlotHttpActionRow,
  type CliAccountSlotServerErrorRow,
} from './cli-account-client-chips';
import {
  CLI_SLOT_MUTATION_OUTCOME_CHIPS,
  CLI_SLOT_MUTATION_OUTCOME_TABLE,
  CLI_SLOT_PREVIEW_VERIFY_CHIPS,
  CLI_SLOT_PREVIEW_VERIFY_TABLE,
  CLI_SLOT_SERVER_MATCH_CHIPS,
  CLI_SLOT_SERVER_MATCH_TABLE,
  CLI_SLOT_SESSION_MATCH_CHIPS,
  CLI_SLOT_SESSION_MATCH_TABLE,
  type CliSlotMutationOutcomeRow,
  type CliSlotPreviewVerifyRow,
  type CliSlotServerMatchRow,
  type CliSlotSessionMatchRow,
} from './cli-slots-chips';

describe('Wave 16 CLI Slots & Account Client Chip Spec Circuits', () => {
  it('resolves unique prefix server match and flips ambiguity policy via Cold-Table swap', () => {
    const hotInput = {
      exactIdIndex: -1,
      exactNameIndex: -1,
      prefixMatchCount: 1,
      firstPrefixIndex: 2,
    };
    expect(
      CLI_SLOT_SERVER_MATCH_CHIPS.run(CLI_SLOT_SERVER_MATCH_TABLE, hotInput),
    ).toEqual({
      action: 'select-unique-prefix',
      selectedIndex: 2,
      errorCode: null,
    });

    const disablePrefixMatchTable: readonly CliSlotServerMatchRow[] =
      Object.freeze(
        CLI_SLOT_SERVER_MATCH_TABLE.map(
          (row): CliSlotServerMatchRow =>
            row.prefixMatchBucket === 'unique'
              ? {
                  ...row,
                  action: 'reject-server-not-found',
                  errorCode: 'server_not_found',
                }
              : row,
        ),
      );
    expect(
      CLI_SLOT_SERVER_MATCH_CHIPS.run(disablePrefixMatchTable, hotInput),
    ).toEqual({
      action: 'reject-server-not-found',
      selectedIndex: -1,
      errorCode: 'server_not_found',
    });
    expect(CLI_SLOT_SERVER_MATCH_CHIPS.inspect().graph.nodes).toHaveLength(2);
  });

  it('auto-selects single session when --device is passed and switches to prompt via Cold-Table swap', () => {
    const hotInput = {
      enforceNonEmptyCatalog: true,
      availableSessionCount: 1,
      hasSessionQuery: false,
      queryMatchCount: 0,
      firstMatchedIndex: -1,
      hasDeviceFlag: true,
    };
    expect(
      CLI_SLOT_SESSION_MATCH_CHIPS.run(CLI_SLOT_SESSION_MATCH_TABLE, hotInput),
    ).toEqual({
      action: 'auto-select-first-session',
      selectedIndex: 0,
      errorCode: null,
    });

    const alwaysPromptTable: readonly CliSlotSessionMatchRow[] = Object.freeze(
      CLI_SLOT_SESSION_MATCH_TABLE.map(
        (row): CliSlotSessionMatchRow =>
          row.action === 'auto-select-first-session'
            ? { ...row, action: 'prompt-session-select' }
            : row,
      ),
    );
    expect(
      CLI_SLOT_SESSION_MATCH_CHIPS.run(alwaysPromptTable, hotInput),
    ).toEqual({
      action: 'prompt-session-select',
      selectedIndex: -1,
      errorCode: null,
    });
  });

  it('verifies preview snapshot identity and allows mismatched preview under Cold-Table swap', () => {
    const hotInput = {
      previewStatus: 'available' as const,
      previewBackend: 'tmux',
      expectedBackend: 'tmux',
      previewStableId: 'stable-2',
      expectedStableId: 'stable-1',
    };
    expect(
      CLI_SLOT_PREVIEW_VERIFY_CHIPS.run(
        CLI_SLOT_PREVIEW_VERIFY_TABLE,
        hotInput,
      ),
    ).toEqual({
      action: 'fail-snapshot-identity-mismatch',
      errorCode: 'snapshot_identity_mismatch',
    });

    const permissiveTable: readonly CliSlotPreviewVerifyRow[] = Object.freeze(
      CLI_SLOT_PREVIEW_VERIFY_TABLE.map(
        (row): CliSlotPreviewVerifyRow =>
          row.action === 'fail-snapshot-identity-mismatch'
            ? {
                ...row,
                action: 'render-verified-preview',
                defaultErrorCode: null,
              }
            : row,
      ),
    );
    expect(CLI_SLOT_PREVIEW_VERIFY_CHIPS.run(permissiveTable, hotInput)).toEqual(
      {
        action: 'render-verified-preview',
        errorCode: null,
      },
    );
  });

  it('settles CAS slot_changed mutation and flips outcome via Cold-Table swap', () => {
    const hotInput = { storeResultKind: 'slot_changed' };
    expect(
      CLI_SLOT_MUTATION_OUTCOME_CHIPS.run(
        CLI_SLOT_MUTATION_OUTCOME_TABLE,
        hotInput,
      ),
    ).toEqual({
      action: 'fail-slot-changed',
      stage: 'save',
      errorCode: 'slot_changed',
    });

    const swappedTable: readonly CliSlotMutationOutcomeRow[] = Object.freeze(
      CLI_SLOT_MUTATION_OUTCOME_TABLE.map(
        (row): CliSlotMutationOutcomeRow =>
          row.outcomeKind === 'slot_changed'
            ? {
                ...row,
                action: 'return-committed-binding',
                errorCode: null,
              }
            : row,
      ),
    );
    expect(CLI_SLOT_MUTATION_OUTCOME_CHIPS.run(swappedTable, hotInput)).toEqual({
      action: 'return-committed-binding',
      stage: 'save',
      errorCode: null,
    });
  });

  it('matches definitive slot server error pairs and flips 409 device_cleanup_rejected via Cold-Table swap', () => {
    const hotInput = {
      isJsonContentType: true,
      isErrorEnvelope: true,
      rawServerCode: 'device_cleanup_rejected',
      httpStatus: 409,
    };
    expect(
      CLI_ACCOUNT_SLOT_SERVER_ERROR_CHIPS.run(
        CLI_ACCOUNT_SLOT_SERVER_ERROR_TABLE,
        hotInput,
      ),
    ).toEqual({
      definitiveRejection: true,
      resolvedCode: 'device_cleanup_rejected',
    });

    const treatAsUncertainTable: readonly CliAccountSlotServerErrorRow[] =
      Object.freeze(
        CLI_ACCOUNT_SLOT_SERVER_ERROR_TABLE.map(
          (row): CliAccountSlotServerErrorRow =>
            row.matchedPairKey === 'device_cleanup_rejected:409'
              ? {
                  ...row,
                  definitiveRejection: false,
                  resolvedCode: null,
                }
              : row,
        ),
      );
    expect(
      CLI_ACCOUNT_SLOT_SERVER_ERROR_CHIPS.run(treatAsUncertainTable, hotInput),
    ).toEqual({
      definitiveRejection: false,
      resolvedCode: null,
    });
  });

  it('projects slot HTTP recovery actions and swaps uncertain slot-write guidance via Cold-Table slot', () => {
    const hotInput = {
      stage: 'slot-write' as const,
      httpStatus: 503,
      definitiveRejection: false,
    };
    expect(
      CLI_ACCOUNT_SLOT_HTTP_ACTION_CHIPS.run(
        CLI_ACCOUNT_SLOT_HTTP_ACTION_TABLE,
        hotInput,
      ),
    ).toBe('请先重新读取云端槽位确认当前内容，再决定是否再次推送。');

    const customGuidanceTable: readonly CliAccountSlotHttpActionRow[] =
      Object.freeze(
        CLI_ACCOUNT_SLOT_HTTP_ACTION_TABLE.map(
          (row): CliAccountSlotHttpActionRow =>
            row.isUncertainSlotWrite
              ? { ...row, actionText: '自定义：云槽写入状态未知，请先执行 pull。' }
              : row,
        ),
      );
    expect(
      CLI_ACCOUNT_SLOT_HTTP_ACTION_CHIPS.run(customGuidanceTable, hotInput),
    ).toBe('自定义：云槽写入状态未知，请先执行 pull。');
  });

  it('routes slot 404 to cloud_sync_unsupported and flips to generic slot error via Cold-Table swap', () => {
    const hotInput = {
      stage: 'slot-read' as const,
      httpStatus: 404,
      responseOk: false,
    };
    expect(
      CLI_ACCOUNT_HTTP_RESPONSE_GATE_CHIPS.run(
        CLI_ACCOUNT_HTTP_RESPONSE_GATE_TABLE,
        hotInput,
      ),
    ).toBe('throw-cloud-sync-unsupported');

    const inspectInsteadTable: readonly CliAccountHttpResponseGateRow[] =
      Object.freeze(
        CLI_ACCOUNT_HTTP_RESPONSE_GATE_TABLE.map(
          (row): CliAccountHttpResponseGateRow =>
            row.isSlotNotFoundStatus === true
              ? { ...row, action: 'inspect-slot-http-error' }
              : row,
        ),
      );
    expect(
      CLI_ACCOUNT_HTTP_RESPONSE_GATE_CHIPS.run(inspectInsteadTable, hotInput),
    ).toBe('inspect-slot-http-error');
  });

  it('validates relay base URL inputs and swaps malformed-input error message via Cold-Table slot', () => {
    const hotInput = { rawInput: 'malformed-relay-endpoint' };
    expect(
      CLI_ACCOUNT_RELAY_URL_VALIDATE_CHIPS.run(
        CLI_ACCOUNT_RELAY_URL_VALIDATE_TABLE,
        hotInput,
      ),
    ).toEqual({
      action: 'reject-malformed-url',
      errorMessage: 'relay 地址不是有效 URL。',
      normalizedUrl: '',
    });

    const swappedTable: readonly CliAccountRelayUrlValidateRow[] =
      Object.freeze(
        CLI_ACCOUNT_RELAY_URL_VALIDATE_TABLE.map(
          (row): CliAccountRelayUrlValidateRow =>
            row.action === 'reject-malformed-url'
              ? {
                  ...row,
                  errorMessage: '自定义：relay 地址格式不合法。',
                }
              : row,
        ),
      );
    expect(
      CLI_ACCOUNT_RELAY_URL_VALIDATE_CHIPS.run(swappedTable, hotInput),
    ).toEqual({
      action: 'reject-malformed-url',
      errorMessage: '自定义：relay 地址格式不合法。',
      normalizedUrl: '',
    });
  });
});
