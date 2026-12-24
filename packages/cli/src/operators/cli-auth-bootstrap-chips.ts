// @policy-table
import { matchPolicyTable, tableExpr as E } from '../../../shared/src/operators/table-match.js';

interface WasmCliClientChip<TTable, THotInput, TOutput> {
  run(table: TTable, input: THotInput): TOutput;
}

// ---------------------------------------------------------------------------
// CLI Auth Bootstrap & Daemon Relay Recovery Policy
//   Chip Spec §2.1 Cold Slot = readonly CliAuthBootstrapRow[]
// ---------------------------------------------------------------------------

export type CliAuthBootstrapMode = 'auto' | 'from-daemon';

export type CliAuthBootstrapAction =
  | 'use-stored'
  | 'bootstrap-from-daemon'
  | 'missing-after-logout'
  | 'require-login'
  | 'reject-missing-daemon-relay';

export interface CliAuthBootstrapRow {
  readonly mode: CliAuthBootstrapMode;
  readonly hasStoredAuth: boolean | undefined;
  readonly explicitLogoutObserved: boolean | undefined;
  readonly hasDaemonRelayCredentials: boolean | undefined;
  readonly action: CliAuthBootstrapAction;
}

// @table:decisions module=cli_auth_bootstrap_chips object=CliAuthBootstrapPolicy
export const CLI_AUTH_BOOTSTRAP_TABLE: readonly CliAuthBootstrapRow[] =
  Object.freeze([
    {
      mode: 'auto',
      hasStoredAuth: true,
      explicitLogoutObserved: undefined,
      hasDaemonRelayCredentials: undefined,
      action: 'use-stored',
    },
    {
      mode: 'auto',
      hasStoredAuth: false,
      explicitLogoutObserved: true,
      hasDaemonRelayCredentials: undefined,
      action: 'missing-after-logout',
    },
    {
      mode: 'auto',
      hasStoredAuth: false,
      explicitLogoutObserved: false,
      hasDaemonRelayCredentials: true,
      action: 'bootstrap-from-daemon',
    },
    {
      mode: 'auto',
      hasStoredAuth: false,
      explicitLogoutObserved: false,
      hasDaemonRelayCredentials: false,
      action: 'require-login',
    },
    {
      mode: 'from-daemon',
      hasStoredAuth: undefined,
      explicitLogoutObserved: undefined,
      hasDaemonRelayCredentials: true,
      action: 'bootstrap-from-daemon',
    },
    {
      mode: 'from-daemon',
      hasStoredAuth: undefined,
      explicitLogoutObserved: undefined,
      hasDaemonRelayCredentials: false,
      action: 'reject-missing-daemon-relay',
    },
  ]);

export interface CliAuthBootstrapHotInput {
  readonly mode: CliAuthBootstrapMode;
  readonly hasStoredAuth: boolean;
  readonly explicitLogoutObserved: boolean;
  readonly hasDaemonRelayCredentials: boolean;
}

export interface CliAuthBootstrapOutput {
  readonly action: CliAuthBootstrapAction;
}


export const CLI_AUTH_BOOTSTRAP_CHIPS: WasmCliClientChip<
  readonly CliAuthBootstrapRow[],
  CliAuthBootstrapHotInput,
  CliAuthBootstrapOutput
> = {
  run(table, input) {
    return matchPolicyTable<CliAuthBootstrapOutput>({
      table,
      input,
      factExprs: {
        mode: E.get('input.mode'),
        hasStoredAuth: E.get('input.hasStoredAuth'),
        explicitLogoutObserved: E.get('input.explicitLogoutObserved'),
        hasDaemonRelayCredentials: E.get('input.hasDaemonRelayCredentials'),
      },
      outputFields: ['action'],
    });
  },
};
