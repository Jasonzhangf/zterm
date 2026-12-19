import {
  bindTypedChips,
  chip,
  type CompositeChip,
} from '../../../shared/src/fsm/chips.js';
import {
  DEFAULT_FILE_HUB_TTL_MS,
  type FileHubDirectPath,
  type FileHubRoutePreference,
  type FileHubStorageKind,
} from '../../../shared/src/operators/file-hub-chips.js';
import { l0TableDecide } from '../../../shared/src/operators/l0-primitives.js';

// ---------------------------------------------------------------------------
// 1. CLI Hub Command & Subcommand Dispatch Policy
//    Chip Spec §2.1 Cold Slot = readonly CliHubCommandDispatchRow[]
// ---------------------------------------------------------------------------

export type CliHubCommandScope = 'root' | 'storage' | 'config';

export type CliHubCommandAction =
  | 'help'
  | 'put'
  | 'list'
  | 'get'
  | 'rm'
  | 'storage'
  | 'config'
  | 'storage-list'
  | 'storage-register'
  | 'storage-rm'
  | 'config-show'
  | 'config-set'
  | 'unknown';

export interface CliHubCommandDispatchRow {
  readonly scope: CliHubCommandScope;
  readonly subcommand: string | undefined;
  readonly action: CliHubCommandAction;
}

// @table:decisions module=cli_hub_chips object=CliHubCommandDispatchPolicy
export const CLI_HUB_COMMAND_DISPATCH_TABLE: readonly CliHubCommandDispatchRow[] =
  Object.freeze([
    { scope: 'root', subcommand: '', action: 'help' },
    { scope: 'root', subcommand: 'help', action: 'help' },
    { scope: 'root', subcommand: '--help', action: 'help' },
    { scope: 'root', subcommand: '-h', action: 'help' },
    { scope: 'root', subcommand: 'put', action: 'put' },
    { scope: 'root', subcommand: 'list', action: 'list' },
    { scope: 'root', subcommand: 'ls', action: 'list' },
    { scope: 'root', subcommand: 'get', action: 'get' },
    { scope: 'root', subcommand: 'pull', action: 'get' },
    { scope: 'root', subcommand: 'rm', action: 'rm' },
    { scope: 'root', subcommand: 'delete', action: 'rm' },
    { scope: 'root', subcommand: 'storage', action: 'storage' },
    { scope: 'root', subcommand: 'config', action: 'config' },
    { scope: 'root', subcommand: undefined, action: 'unknown' },

    { scope: 'storage', subcommand: '', action: 'help' },
    { scope: 'storage', subcommand: 'help', action: 'help' },
    { scope: 'storage', subcommand: '--help', action: 'help' },
    { scope: 'storage', subcommand: '-h', action: 'help' },
    { scope: 'storage', subcommand: 'list', action: 'storage-list' },
    { scope: 'storage', subcommand: 'ls', action: 'storage-list' },
    { scope: 'storage', subcommand: 'register', action: 'storage-register' },
    { scope: 'storage', subcommand: 'rm', action: 'storage-rm' },
    { scope: 'storage', subcommand: 'remove', action: 'storage-rm' },
    { scope: 'storage', subcommand: 'delete', action: 'storage-rm' },
    { scope: 'storage', subcommand: undefined, action: 'unknown' },

    { scope: 'config', subcommand: '', action: 'config-show' },
    { scope: 'config', subcommand: 'show', action: 'config-show' },
    { scope: 'config', subcommand: 'set', action: 'config-set' },
    { scope: 'config', subcommand: undefined, action: 'unknown' },
  ]);

export interface CliHubCommandDispatchInput {
  readonly scope: CliHubCommandScope;
  readonly subcommand?: string;
}

export interface CliHubCommandDispatchOutput {
  readonly action: CliHubCommandAction;
}

export const CLI_HUB_COMMAND_DISPATCH_CHIPS: CompositeChip<
  readonly CliHubCommandDispatchRow[],
  CliHubCommandDispatchInput,
  CliHubCommandDispatchOutput
> = bindTypedChips(
  'cli_hub.command_dispatch.chips',
  'cli_hub_command_dispatch_facts',
  'cli_hub_command_dispatch_plan',
  [
    chip<
      readonly CliHubCommandDispatchRow[],
      CliHubCommandDispatchInput,
      { readonly scope: CliHubCommandScope; readonly subcommand: string }
    >(
      'normalize_cli_hub_subcommand',
      'cli_hub_command_dispatch_facts',
      'normalized_cli_hub_subcommand',
      'Pure',
      (_table, input) => ({
        scope: input.scope,
        subcommand: (input.subcommand ?? '').trim(),
      }),
    ),
    chip<
      readonly CliHubCommandDispatchRow[],
      { readonly scope: CliHubCommandScope; readonly subcommand: string },
      CliHubCommandDispatchOutput
    >(
      'l0.table_decide',
      'normalized_cli_hub_subcommand',
      'cli_hub_command_dispatch_plan',
      'Pure',
      (table, facts) => ({
        action: l0TableDecide(table, facts, 'ordered').action,
      }),
    ),
  ],
);

// ---------------------------------------------------------------------------
// 2. CLI Hub TTL Parse Policy
//    Chip Spec §2.1 Cold Slot = readonly CliHubTtlPolicyRow[]
// ---------------------------------------------------------------------------

export type CliHubTtlMode = 'default' | 'unlimited' | 'duration' | 'invalid';

export interface CliHubTtlPolicyRow {
  readonly tokenKind: 'empty' | 'unlimited' | 's' | 'm' | 'h' | 'd' | 'invalid';
  readonly mode: CliHubTtlMode;
  readonly multiplierMs: number;
}

// @table:decisions module=cli_hub_chips object=CliHubTtlPolicy
export const CLI_HUB_TTL_POLICY_TABLE: readonly CliHubTtlPolicyRow[] = Object.freeze([
  { tokenKind: 'empty', mode: 'default', multiplierMs: DEFAULT_FILE_HUB_TTL_MS },
  { tokenKind: 'unlimited', mode: 'unlimited', multiplierMs: 0 },
  { tokenKind: 's', mode: 'duration', multiplierMs: 1_000 },
  { tokenKind: 'm', mode: 'duration', multiplierMs: 60_000 },
  { tokenKind: 'h', mode: 'duration', multiplierMs: 3_600_000 },
  { tokenKind: 'd', mode: 'duration', multiplierMs: 86_400_000 },
  { tokenKind: 'invalid', mode: 'invalid', multiplierMs: 0 },
]);

export interface CliHubTtlParseInput {
  readonly raw?: string;
}

export interface CliHubTtlParseOutput {
  readonly mode: CliHubTtlMode;
  readonly ttlMs: number | undefined;
}

interface ClassifiedCliHubTtlFacts {
  readonly tokenKind: CliHubTtlPolicyRow['tokenKind'];
  readonly numericValue: number;
}

export const CLI_HUB_TTL_PARSE_CHIPS: CompositeChip<
  readonly CliHubTtlPolicyRow[],
  CliHubTtlParseInput,
  CliHubTtlParseOutput
> = bindTypedChips(
  'cli_hub.ttl_parse.chips',
  'cli_hub_ttl_raw_input',
  'cli_hub_ttl_parse_plan',
  [
    chip<
      readonly CliHubTtlPolicyRow[],
      CliHubTtlParseInput,
      ClassifiedCliHubTtlFacts
    >(
      'classify_cli_hub_ttl_token',
      'cli_hub_ttl_raw_input',
      'classified_cli_hub_ttl_facts',
      'Pure',
      (_table, input) => {
        if (!input.raw) {
          return { tokenKind: 'empty', numericValue: 1 };
        }
        const trimmed = input.raw.trim().toLowerCase();
        if (trimmed === '0' || trimmed === 'none' || trimmed === 'never') {
          return { tokenKind: 'unlimited', numericValue: 0 };
        }
        const match = /^(\d+)(s|m|h|d)$/.exec(trimmed);
        if (!match) {
          return { tokenKind: 'invalid', numericValue: 0 };
        }
        return {
          tokenKind: match[2] as 's' | 'm' | 'h' | 'd',
          numericValue: Number(match[1]),
        };
      },
    ),
    chip<
      readonly CliHubTtlPolicyRow[],
      ClassifiedCliHubTtlFacts,
      CliHubTtlParseOutput
    >(
      'l0.table_decide',
      'classified_cli_hub_ttl_facts',
      'cli_hub_ttl_parse_plan',
      'Pure',
      (table, facts) => {
        const row = l0TableDecide(table, { tokenKind: facts.tokenKind });
        return {
          mode: row.mode,
          ttlMs:
            row.mode === 'default' || row.mode === 'duration'
              ? facts.numericValue * row.multiplierMs
              : undefined,
        };
      },
    ),
  ],
);

// ---------------------------------------------------------------------------
// 3. CLI Hub Storage Backend Admission Policy
//    Chip Spec §2.1 Cold Slot = readonly CliHubBackendAdmissionRow[]
// ---------------------------------------------------------------------------

export type CliHubBackendDecision =
  | 'local-mount-override'
  | 'local-mount'
  | 'reject-unconfigured'
  | 'reject-unauthenticated'
  | 'reject-offline'
  | 'reject-missing-root'
  | 'remote-t2s';

export interface CliHubBackendAdmissionRow {
  readonly useExplicitOverride: boolean;
  readonly useAccessibleLocalMount: boolean | undefined;
  readonly isUnconfigured: boolean | undefined;
  readonly hasAccount: boolean | undefined;
  readonly serverConnected: boolean | undefined;
  readonly hasEffectiveRoot: boolean | undefined;
  readonly decision: CliHubBackendDecision;
}

// @table:decisions module=cli_hub_chips object=CliHubBackendAdmissionPolicy
export const CLI_HUB_BACKEND_ADMISSION_TABLE: readonly CliHubBackendAdmissionRow[] =
  Object.freeze([
    {
      useExplicitOverride: true,
      useAccessibleLocalMount: undefined,
      isUnconfigured: undefined,
      hasAccount: undefined,
      serverConnected: undefined,
      hasEffectiveRoot: undefined,
      decision: 'local-mount-override',
    },
    {
      useExplicitOverride: false,
      useAccessibleLocalMount: true,
      isUnconfigured: undefined,
      hasAccount: undefined,
      serverConnected: undefined,
      hasEffectiveRoot: undefined,
      decision: 'local-mount',
    },
    {
      useExplicitOverride: false,
      useAccessibleLocalMount: false,
      isUnconfigured: true,
      hasAccount: undefined,
      serverConnected: undefined,
      hasEffectiveRoot: undefined,
      decision: 'reject-unconfigured',
    },
    {
      useExplicitOverride: false,
      useAccessibleLocalMount: false,
      isUnconfigured: false,
      hasAccount: false,
      serverConnected: undefined,
      hasEffectiveRoot: undefined,
      decision: 'reject-unauthenticated',
    },
    {
      useExplicitOverride: false,
      useAccessibleLocalMount: false,
      isUnconfigured: false,
      hasAccount: true,
      serverConnected: false,
      hasEffectiveRoot: undefined,
      decision: 'reject-offline',
    },
    {
      useExplicitOverride: false,
      useAccessibleLocalMount: false,
      isUnconfigured: false,
      hasAccount: true,
      serverConnected: true,
      hasEffectiveRoot: false,
      decision: 'reject-missing-root',
    },
    {
      useExplicitOverride: false,
      useAccessibleLocalMount: false,
      isUnconfigured: false,
      hasAccount: true,
      serverConnected: true,
      hasEffectiveRoot: true,
      decision: 'remote-t2s',
    },
  ]);

export interface CliHubBackendAdmissionInput {
  readonly selection: string;
  readonly hasExplicitOverride: boolean;
  readonly hasAccessibleLocalMount: boolean;
  readonly hasRequestedDeviceId: boolean;
  readonly candidateHasLocalMountPath: boolean;
  readonly hasTargetDeviceId: boolean;
  readonly hasAccount: boolean;
  readonly serverConnected: boolean;
  readonly hasEffectiveRoot: boolean;
}

interface ClassifiedCliHubBackendFacts {
  readonly useExplicitOverride: boolean;
  readonly useAccessibleLocalMount: boolean;
  readonly isUnconfigured: boolean;
  readonly hasAccount: boolean;
  readonly serverConnected: boolean;
  readonly hasEffectiveRoot: boolean;
}

export const CLI_HUB_BACKEND_ADMISSION_CHIPS: CompositeChip<
  readonly CliHubBackendAdmissionRow[],
  CliHubBackendAdmissionInput,
  { readonly decision: CliHubBackendDecision }
> = bindTypedChips(
  'cli_hub.backend_admission.chips',
  'cli_hub_backend_admission_facts',
  'cli_hub_backend_admission_plan',
  [
    chip<
      readonly CliHubBackendAdmissionRow[],
      CliHubBackendAdmissionInput,
      ClassifiedCliHubBackendFacts
    >(
      'classify_cli_hub_backend_facts',
      'cli_hub_backend_admission_facts',
      'classified_cli_hub_backend_facts',
      'Pure',
      (_table, input) => ({
        useExplicitOverride:
          input.selection === 'explicit-mount-override' && input.hasExplicitOverride,
        useAccessibleLocalMount:
          input.hasAccessibleLocalMount
          && (!input.hasRequestedDeviceId || input.candidateHasLocalMountPath),
        isUnconfigured: input.selection === 'unconfigured' && !input.hasTargetDeviceId,
        hasAccount: input.hasAccount,
        serverConnected: input.serverConnected,
        hasEffectiveRoot: input.hasEffectiveRoot,
      }),
    ),
    chip<
      readonly CliHubBackendAdmissionRow[],
      ClassifiedCliHubBackendFacts,
      { readonly decision: CliHubBackendDecision }
    >(
      'l0.table_decide',
      'classified_cli_hub_backend_facts',
      'cli_hub_backend_admission_plan',
      'Pure',
      (table, facts) => ({
        decision: l0TableDecide(table, facts).decision,
      }),
    ),
  ],
);

// ---------------------------------------------------------------------------
// 4. CLI Hub Option & Direct Path Classification Policy
//    Chip Spec §2.1 Cold Slot = readonly CliHubOptionClassifyRow[]
// ---------------------------------------------------------------------------

export interface CliHubOptionClassifyRow {
  readonly domain: 'route-pref' | 'storage-kind' | 'direct-path';
  readonly value: string | undefined;
  readonly accepted: boolean;
  readonly normalized: string;
}

// @table:decisions module=cli_hub_chips object=CliHubDirectPathPolicy
export const CLI_HUB_OPTION_CLASSIFY_TABLE: readonly CliHubOptionClassifyRow[] =
  Object.freeze([
    { domain: 'route-pref', value: 'auto', accepted: true, normalized: 'auto' },
    { domain: 'route-pref', value: 'direct', accepted: true, normalized: 'direct' },
    { domain: 'route-pref', value: 'hub', accepted: true, normalized: 'hub' },
    { domain: 'route-pref', value: 't2s', accepted: true, normalized: 't2s' },
    { domain: 'route-pref', value: undefined, accepted: false, normalized: '' },

    { domain: 'storage-kind', value: 'nas', accepted: true, normalized: 'nas' },
    { domain: 'storage-kind', value: 'server', accepted: true, normalized: 'server' },
    { domain: 'storage-kind', value: 'custom', accepted: true, normalized: 'custom' },
    { domain: 'storage-kind', value: undefined, accepted: false, normalized: '' },

    { domain: 'direct-path', value: 'lan', accepted: true, normalized: 'lan' },
    { domain: 'direct-path', value: 'tailscale', accepted: true, normalized: 'tailscale' },
    { domain: 'direct-path', value: 'none', accepted: true, normalized: 'none' },
  ]);

export interface CliHubOptionClassifyInput {
  readonly domain: CliHubOptionClassifyRow['domain'];
  readonly rawValue?: string;
  readonly endpointHosts?: readonly string[];
}

export interface CliHubOptionClassifyOutput {
  readonly accepted: boolean;
  readonly normalized: string;
}

const LAN_IP_PATTERN = /^(192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/;
const TAILSCALE_IP_PATTERN = /^100\./;

export const CLI_HUB_OPTION_CLASSIFY_CHIPS: CompositeChip<
  readonly CliHubOptionClassifyRow[],
  CliHubOptionClassifyInput,
  CliHubOptionClassifyOutput
> = bindTypedChips(
  'cli_hub.option_classify.chips',
  'cli_hub_option_classify_facts',
  'cli_hub_option_classify_plan',
  [
    chip<
      readonly CliHubOptionClassifyRow[],
      CliHubOptionClassifyInput,
      { readonly domain: CliHubOptionClassifyRow['domain']; readonly value: string }
    >(
      'normalize_cli_hub_option_value',
      'cli_hub_option_classify_facts',
      'normalized_cli_hub_option_value',
      'Pure',
      (_table, input) => {
        if (input.domain === 'direct-path') {
          const hosts = (input.endpointHosts ?? []).filter((h) => h.length > 0);
          const value: FileHubDirectPath = hosts.some((h) => LAN_IP_PATTERN.test(h))
            ? 'lan'
            : hosts.some((h) => TAILSCALE_IP_PATTERN.test(h))
              ? 'tailscale'
              : 'none';
          return { domain: input.domain, value };
        }
        return { domain: input.domain, value: (input.rawValue ?? '').trim() };
      },
    ),
    chip<
      readonly CliHubOptionClassifyRow[],
      { readonly domain: CliHubOptionClassifyRow['domain']; readonly value: string },
      CliHubOptionClassifyOutput
    >(
      'l0.table_decide',
      'normalized_cli_hub_option_value',
      'cli_hub_option_classify_plan',
      'Pure',
      (table, facts) => {
        const row = l0TableDecide(table, facts, 'ordered');
        return {
          accepted: row.accepted,
          normalized: row.normalized,
        };
      },
    ),
  ],
);

export function isCliHubRoutePreference(value: string): value is FileHubRoutePreference {
  const result = CLI_HUB_OPTION_CLASSIFY_CHIPS.run(CLI_HUB_OPTION_CLASSIFY_TABLE, {
    domain: 'route-pref',
    rawValue: value,
  });
  return result.accepted;
}

export function isCliHubStorageKind(value: string): value is FileHubStorageKind {
  const result = CLI_HUB_OPTION_CLASSIFY_CHIPS.run(CLI_HUB_OPTION_CLASSIFY_TABLE, {
    domain: 'storage-kind',
    rawValue: value,
  });
  return result.accepted;
}

export function classifyCliHubDirectPath(hosts: readonly string[]): FileHubDirectPath {
  return CLI_HUB_OPTION_CLASSIFY_CHIPS.run(CLI_HUB_OPTION_CLASSIFY_TABLE, {
    domain: 'direct-path',
    endpointHosts: hosts,
  }).normalized as FileHubDirectPath;
}
