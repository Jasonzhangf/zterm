// @policy-table
import type {
  AccountClientErrorCode,
  AccountClientStage,
} from '../account-client.js';
import { makeV3Chip } from '../../../shared/src/chips/v3-chip-wasm.js';
import { matchPolicyTable, tableExpr as E } from '../../../shared/src/operators/table-match.js';

interface WasmCliAccountClientChip<TTable, THotInput, TOutput> {
  run(table: TTable, input: THotInput): TOutput;
}

const evalCliPolicy = makeV3Chip<Record<string, unknown>, Record<string, unknown>>('cli_policy_eval');

// ---------------------------------------------------------------------------
// 1. CLI Account Slot Server Error Envelope & HTTP Status Match Policy
//    Chip Spec §2.1 Cold Slot = readonly CliAccountSlotServerErrorRow[]
// ---------------------------------------------------------------------------

export type KnownSlotServerErrorPairKey =
  | 'invalid_request:400'
  | 'invalid_slot_config:400'
  | 'invalid_device_set:400'
  | 'auth_invalid:401'
  | 'device_cleanup_rejected:409'
  | 'request_too_large:413'
  | 'slot_config_unavailable:503'
  | 'persistence_failed:503'
  | 'unmatched';

export interface CliAccountSlotServerErrorRow {
  readonly envelopeEligible: boolean;
  readonly matchedPairKey: KnownSlotServerErrorPairKey | undefined;
  readonly definitiveRejection: boolean;
  readonly resolvedCode: AccountClientErrorCode | null;
}

// @table:decisions id=cli_account_client_chips.cli_account_slot_server_error_table module=cli_account_client_chips object=RelayAccount
export const CLI_ACCOUNT_SLOT_SERVER_ERROR_TABLE: readonly CliAccountSlotServerErrorRow[] =
  Object.freeze([
    { envelopeEligible: false, matchedPairKey: undefined, definitiveRejection: false, resolvedCode: null },
    { envelopeEligible: true, matchedPairKey: 'invalid_request:400', definitiveRejection: true, resolvedCode: 'invalid_request' },
    { envelopeEligible: true, matchedPairKey: 'invalid_slot_config:400', definitiveRejection: true, resolvedCode: 'invalid_slot_config' },
    { envelopeEligible: true, matchedPairKey: 'invalid_device_set:400', definitiveRejection: true, resolvedCode: 'invalid_device_set' },
    { envelopeEligible: true, matchedPairKey: 'auth_invalid:401', definitiveRejection: true, resolvedCode: 'auth_invalid' },
    { envelopeEligible: true, matchedPairKey: 'device_cleanup_rejected:409', definitiveRejection: true, resolvedCode: 'device_cleanup_rejected' },
    { envelopeEligible: true, matchedPairKey: 'request_too_large:413', definitiveRejection: true, resolvedCode: 'request_too_large' },
    { envelopeEligible: true, matchedPairKey: 'slot_config_unavailable:503', definitiveRejection: true, resolvedCode: 'slot_config_unavailable' },
    { envelopeEligible: true, matchedPairKey: 'persistence_failed:503', definitiveRejection: true, resolvedCode: 'persistence_failed' },
    { envelopeEligible: true, matchedPairKey: 'unmatched', definitiveRejection: false, resolvedCode: null },
  ]);

export interface CliAccountSlotServerErrorHotInput {
  readonly isJsonContentType: boolean;
  readonly isErrorEnvelope: boolean;
  readonly rawServerCode?: string;
  readonly httpStatus: number;
}

export interface CliAccountSlotServerErrorOutput {
  readonly definitiveRejection: boolean;
  readonly resolvedCode: AccountClientErrorCode | null;
}

function evalSlotServerErrorTable(
  table: readonly CliAccountSlotServerErrorRow[],
  input: CliAccountSlotServerErrorHotInput,
): CliAccountSlotServerErrorOutput {
  const knownPairs = [
    'invalid_request:400',
    'invalid_slot_config:400',
    'invalid_device_set:400',
    'auth_invalid:401',
    'device_cleanup_rejected:409',
    'request_too_large:413',
    'slot_config_unavailable:503',
    'persistence_failed:503',
  ];
  const rawCode = E.when(E.eq(E.get('input.rawServerCode'), null), '', E.get('input.rawServerCode'));
  const envelopeEligible = E.and(
    E.get('input.isJsonContentType'),
    E.get('input.isErrorEnvelope'),
    E.ne(rawCode, ''),
  );
  const candidate = E.concat(rawCode, ':', E.get('input.httpStatus'));
  return matchPolicyTable<CliAccountSlotServerErrorOutput>({
    table,
    input,
    factExprs: {
      envelopeEligible,
      matchedPairKey: E.when(
        E.and(envelopeEligible, E.contains(knownPairs, candidate)),
        candidate,
        'unmatched',
      ),
    },
    outputFields: ['definitiveRejection', 'resolvedCode'],
  });
}

export const CLI_ACCOUNT_SLOT_SERVER_ERROR_CHIPS: WasmCliAccountClientChip<
  readonly CliAccountSlotServerErrorRow[],
  CliAccountSlotServerErrorHotInput,
  CliAccountSlotServerErrorOutput
> = {
  run(table, input) {
    const useWasm = table === CLI_ACCOUNT_SLOT_SERVER_ERROR_TABLE;
    const out = useWasm && evalCliPolicy({
      op: 'account-slot-server-error',
      isJsonContentType: Boolean(input.isJsonContentType),
      isErrorEnvelope: Boolean(input.isErrorEnvelope),
      rawServerCode: input.rawServerCode ?? null,
      httpStatus: input.httpStatus,
    });
    return (out as CliAccountSlotServerErrorOutput | false) || evalSlotServerErrorTable(table, input);
  },
};

// ---------------------------------------------------------------------------
// 2. CLI Account Slot HTTP Recovery Action Policy
//    Chip Spec §2.1 Cold Slot = readonly CliAccountSlotHttpActionRow[]
// ---------------------------------------------------------------------------

export type CliAccountSlotStatusBucket =
  | '400'
  | '401'
  | '409'
  | '413'
  | '503_or_other';

export interface CliAccountSlotHttpActionRow {
  readonly isUncertainSlotWrite: boolean;
  readonly statusBucket: CliAccountSlotStatusBucket | undefined;
  readonly actionText: string;
}

// @table:decisions id=cli_account_client_chips.cli_account_slot_http_action_table module=cli_account_client_chips object=RelayAccount
export const CLI_ACCOUNT_SLOT_HTTP_ACTION_TABLE: readonly CliAccountSlotHttpActionRow[] =
  Object.freeze([
    { isUncertainSlotWrite: true, statusBucket: undefined, actionText: '请先重新读取云端槽位确认当前内容，再决定是否再次推送。' },
    { isUncertainSlotWrite: false, statusBucket: '401', actionText: '请运行 zterm login。' },
    { isUncertainSlotWrite: false, statusBucket: '400', actionText: '请检查本地槽位数据后修正。' },
    { isUncertainSlotWrite: false, statusBucket: '409', actionText: '请刷新后重试，避免删除仍被引用的设备。' },
    { isUncertainSlotWrite: false, statusBucket: '413', actionText: '槽位数据过大，请减少数量或体积后重试。' },
    { isUncertainSlotWrite: false, statusBucket: '503_or_other', actionText: '请稍后重试或检查 relay 服务。' },
  ]);

export interface CliAccountSlotHttpActionHotInput {
  readonly stage: AccountClientStage;
  readonly httpStatus: number;
  readonly definitiveRejection: boolean;
}

function evalSlotHttpActionTable(
  table: readonly CliAccountSlotHttpActionRow[],
  input: CliAccountSlotHttpActionHotInput,
): string {
  return matchPolicyTable<string>({
    table,
    input,
    factExprs: {
      isUncertainSlotWrite: E.and(
        E.eq(E.get('input.stage'), 'slot-write'),
        E.not(E.get('input.definitiveRejection')),
      ),
      statusBucket: E.when(
        E.eq(E.get('input.httpStatus'), 401),
        '401',
        E.when(
          E.eq(E.get('input.httpStatus'), 400),
          '400',
          E.when(
            E.eq(E.get('input.httpStatus'), 409),
            '409',
            E.when(E.eq(E.get('input.httpStatus'), 413), '413', '503_or_other'),
          ),
        ),
      ),
    },
    scalarField: 'actionText',
  });
}

interface AccountActionFallback<TTable, TInput, TAction> {
  (table: TTable, input: TInput): TAction;
}

function runAccountActionChip<TTable, TInput, TAction extends string>(
  table: TTable,
  defaultTable: TTable,
  op: string,
  fields: Record<string, unknown>,
  input: TInput,
  fallback: AccountActionFallback<TTable, TInput, TAction>,
): TAction {
  const out = table === defaultTable && evalCliPolicy({ op, ...fields });
  return ((out && out.action) as TAction | false) || fallback(table, input);
}

export const CLI_ACCOUNT_SLOT_HTTP_ACTION_CHIPS: WasmCliAccountClientChip<
  readonly CliAccountSlotHttpActionRow[],
  CliAccountSlotHttpActionHotInput,
  string
> = {
  run(table, input) {
    return runAccountActionChip(
      table,
      CLI_ACCOUNT_SLOT_HTTP_ACTION_TABLE,
      'account-slot-http-action',
      { stage: input.stage, httpStatus: input.httpStatus, definitiveRejection: Boolean(input.definitiveRejection) },
      input,
      evalSlotHttpActionTable,
    );
  },
};

// ---------------------------------------------------------------------------
// 3. CLI Account HTTP Response Routing Gate Policy
//    Chip Spec §2.1 Cold Slot = readonly CliAccountHttpResponseGateRow[]
// ---------------------------------------------------------------------------

export type CliAccountHttpResponseGateAction =
  | 'throw-auth-invalid'
  | 'throw-cloud-sync-unsupported'
  | 'inspect-slot-http-error'
  | 'throw-generic-http-failure'
  | 'parse-json-payload';

export interface CliAccountHttpResponseGateRow {
  readonly isNonSlotAuthStatus: boolean;
  readonly isSlotNotFoundStatus: boolean | undefined;
  readonly responseOk: boolean | undefined;
  readonly isSlotStage: boolean | undefined;
  readonly action: CliAccountHttpResponseGateAction;
}

// @table:decisions id=cli_account_client_chips.cli_account_http_response_gate_table module=cli_account_client_chips object=RelayAccount
export const CLI_ACCOUNT_HTTP_RESPONSE_GATE_TABLE: readonly CliAccountHttpResponseGateRow[] =
  Object.freeze([
    { isNonSlotAuthStatus: true, isSlotNotFoundStatus: undefined, responseOk: undefined, isSlotStage: undefined, action: 'throw-auth-invalid' },
    { isNonSlotAuthStatus: false, isSlotNotFoundStatus: true, responseOk: undefined, isSlotStage: undefined, action: 'throw-cloud-sync-unsupported' },
    { isNonSlotAuthStatus: false, isSlotNotFoundStatus: false, responseOk: false, isSlotStage: true, action: 'inspect-slot-http-error' },
    { isNonSlotAuthStatus: false, isSlotNotFoundStatus: false, responseOk: false, isSlotStage: false, action: 'throw-generic-http-failure' },
    { isNonSlotAuthStatus: false, isSlotNotFoundStatus: false, responseOk: true, isSlotStage: undefined, action: 'parse-json-payload' },
  ]);

export interface CliAccountHttpResponseGateHotInput {
  readonly stage: AccountClientStage;
  readonly httpStatus: number;
  readonly responseOk: boolean;
}

function evalHttpResponseGateTable(
  table: readonly CliAccountHttpResponseGateRow[],
  input: CliAccountHttpResponseGateHotInput,
): CliAccountHttpResponseGateAction {
  const isSlotStage = E.or(
    E.eq(E.get('input.stage'), 'slot-read'),
    E.eq(E.get('input.stage'), 'slot-write'),
  );
  return matchPolicyTable<CliAccountHttpResponseGateAction>({
    table,
    input,
    factExprs: {
      isSlotStage,
      isNonSlotAuthStatus: E.and(
        E.not(isSlotStage),
        E.or(E.eq(E.get('input.httpStatus'), 401), E.eq(E.get('input.httpStatus'), 403)),
      ),
      isSlotNotFoundStatus: E.and(isSlotStage, E.eq(E.get('input.httpStatus'), 404)),
      responseOk: E.get('input.responseOk'),
    },
    scalarField: 'action',
  });
}

export const CLI_ACCOUNT_HTTP_RESPONSE_GATE_CHIPS: WasmCliAccountClientChip<
  readonly CliAccountHttpResponseGateRow[],
  CliAccountHttpResponseGateHotInput,
  CliAccountHttpResponseGateAction
> = {
  run(table, input) {
    return runAccountActionChip(
      table,
      CLI_ACCOUNT_HTTP_RESPONSE_GATE_TABLE,
      'account-http-response-gate',
      { stage: input.stage, httpStatus: input.httpStatus, responseOk: Boolean(input.responseOk) },
      input,
      evalHttpResponseGateTable,
    );
  },
};

// ---------------------------------------------------------------------------
// 4. CLI Account Relay Base URL Validation Policy
//    Chip Spec §2.1 Cold Slot = readonly CliAccountRelayUrlValidateRow[]
// ---------------------------------------------------------------------------

export type CliAccountRelayUrlValidateAction =
  | 'reject-missing-url'
  | 'reject-malformed-url'
  | 'reject-unsupported-protocol'
  | 'reject-query-or-hash'
  | 'accept-normalized-url';

export interface CliAccountRelayUrlValidateRow {
  readonly hasNonEmptyString: boolean;
  readonly isParseableUrl: boolean | undefined;
  readonly isHttpOrHttpsProtocol: boolean | undefined;
  readonly hasNoQueryOrHash: boolean | undefined;
  readonly action: CliAccountRelayUrlValidateAction;
  readonly errorMessage: string | null;
}

// @table:decisions id=cli_account_client_chips.cli_account_relay_url_validate_table module=cli_account_client_chips object=RelayAccount
export const CLI_ACCOUNT_RELAY_URL_VALIDATE_TABLE: readonly CliAccountRelayUrlValidateRow[] =
  Object.freeze([
    { hasNonEmptyString: false, isParseableUrl: undefined, isHttpOrHttpsProtocol: undefined, hasNoQueryOrHash: undefined, action: 'reject-missing-url', errorMessage: '缺少 relay 地址。' },
    { hasNonEmptyString: true, isParseableUrl: false, isHttpOrHttpsProtocol: undefined, hasNoQueryOrHash: undefined, action: 'reject-malformed-url', errorMessage: 'relay 地址不是有效 URL。' },
    { hasNonEmptyString: true, isParseableUrl: true, isHttpOrHttpsProtocol: false, hasNoQueryOrHash: undefined, action: 'reject-unsupported-protocol', errorMessage: 'relay 地址只支持 http 或 https。' },
    { hasNonEmptyString: true, isParseableUrl: true, isHttpOrHttpsProtocol: true, hasNoQueryOrHash: false, action: 'reject-query-or-hash', errorMessage: 'relay 地址不能带查询参数或 fragment。' },
    { hasNonEmptyString: true, isParseableUrl: true, isHttpOrHttpsProtocol: true, hasNoQueryOrHash: true, action: 'accept-normalized-url', errorMessage: null },
  ]);

export interface CliAccountRelayUrlValidateHotInput {
  readonly rawInput: unknown;
}

export interface CliAccountRelayUrlValidateOutput {
  readonly action: CliAccountRelayUrlValidateAction;
  readonly errorMessage: string | null;
  readonly normalizedUrl: string;
}

interface CliAccountRelayUrlValidateHostFacts {
  readonly hasNonEmptyString: boolean;
  readonly isParseableUrl: boolean;
  readonly isHttpOrHttpsProtocol: boolean;
  readonly hasNoQueryOrHash: boolean;
  readonly normalizedUrl: string;
}

function parseRelayUrl(rawInput: string): URL | null {
  try {
    return new URL(rawInput.trim());
  } catch {
    return null;
  }
}

function buildParsedUrlFacts(url: URL): CliAccountRelayUrlValidateHostFacts {
  const isHttpOrHttpsProtocol = url.protocol === 'http:' || url.protocol === 'https:';
  const hasNoQueryOrHash = url.search.length === 0 && url.hash.length === 0;
  const normalized = new URL(url.toString());
  const slash = (url.pathname.endsWith('/') && '') || '/';
  normalized.pathname = url.pathname + slash;
  return {
    hasNonEmptyString: true,
    isParseableUrl: true,
    isHttpOrHttpsProtocol,
    hasNoQueryOrHash,
    normalizedUrl: normalized.toString(),
  };
}

function classifyRelayUrlHostFacts(rawInput: unknown): CliAccountRelayUrlValidateHostFacts {
  const hasNonEmptyString =
    typeof rawInput === 'string' && rawInput.trim().length > 0;
  const parsed = (hasNonEmptyString && parseRelayUrl(rawInput as string)) || null;
  const refused: CliAccountRelayUrlValidateHostFacts = {
    hasNonEmptyString,
    isParseableUrl: false,
    isHttpOrHttpsProtocol: false,
    hasNoQueryOrHash: false,
    normalizedUrl: '',
  };
  return (parsed && buildParsedUrlFacts(parsed)) || refused;
}

function evalRelayUrlValidateTable(
  table: readonly CliAccountRelayUrlValidateRow[],
  input: CliAccountRelayUrlValidateHotInput,
): CliAccountRelayUrlValidateOutput {
  const facts = classifyRelayUrlHostFacts(input.rawInput);
  return matchPolicyTable<CliAccountRelayUrlValidateOutput>({
    table,
    input: facts,
    factExprs: {
      hasNonEmptyString: E.get('input.hasNonEmptyString'),
      isParseableUrl: E.get('input.isParseableUrl'),
      isHttpOrHttpsProtocol: E.get('input.isHttpOrHttpsProtocol'),
      hasNoQueryOrHash: E.get('input.hasNoQueryOrHash'),
    },
    outputFields: ['action', 'errorMessage'],
    outputExprs: { normalizedUrl: E.get('input.normalizedUrl') },
  });
}

export const CLI_ACCOUNT_RELAY_URL_VALIDATE_CHIPS: WasmCliAccountClientChip<
  readonly CliAccountRelayUrlValidateRow[],
  CliAccountRelayUrlValidateHotInput,
  CliAccountRelayUrlValidateOutput
> = {
  run(table, input) {
    const useWasm = table === CLI_ACCOUNT_RELAY_URL_VALIDATE_TABLE;
    const rawString = (typeof input.rawInput === 'string' && input.rawInput) || null;
    const out = useWasm && evalCliPolicy({
      op: 'account-relay-url-validate',
      rawInput: rawString,
    });
    return (out as CliAccountRelayUrlValidateOutput | false) || evalRelayUrlValidateTable(table, input);
  },
};
