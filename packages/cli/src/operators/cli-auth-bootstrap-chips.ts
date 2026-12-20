import {
  bindTypedChips,
  chip,
  type CompositeChip,
} from '../../../shared/src/fsm/chips.js';
import { l0TableDecide } from '../../../shared/src/operators/l0-primitives.js';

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

interface NormalizedCliAuthBootstrapFacts {
  readonly mode: CliAuthBootstrapMode;
  readonly hasStoredAuth: boolean;
  readonly explicitLogoutObserved: boolean;
  readonly hasDaemonRelayCredentials: boolean;
}

export const CLI_AUTH_BOOTSTRAP_CHIPS: CompositeChip<
  readonly CliAuthBootstrapRow[],
  CliAuthBootstrapHotInput,
  CliAuthBootstrapOutput
> = bindTypedChips(
  'cli_auth.bootstrap.chips',
  'cli_auth_bootstrap_facts',
  'cli_auth_bootstrap_plan',
  [
    chip<
      readonly CliAuthBootstrapRow[],
      CliAuthBootstrapHotInput,
      NormalizedCliAuthBootstrapFacts
    >(
      'classify_cli_auth_bootstrap_facts',
      'cli_auth_bootstrap_facts',
      'normalized_cli_auth_bootstrap_facts',
      'Pure',
      (_table, input) => ({
        mode: input.mode,
        hasStoredAuth: Boolean(input.hasStoredAuth),
        explicitLogoutObserved: Boolean(input.explicitLogoutObserved),
        hasDaemonRelayCredentials: Boolean(input.hasDaemonRelayCredentials),
      }),
    ),
    chip<
      readonly CliAuthBootstrapRow[],
      NormalizedCliAuthBootstrapFacts,
      CliAuthBootstrapOutput
    >(
      'decide_cli_auth_bootstrap_action',
      'normalized_cli_auth_bootstrap_facts',
      'cli_auth_bootstrap_plan',
      'Pure',
      (table, facts) => {
        const row = l0TableDecide(table, {
          mode: facts.mode,
          hasStoredAuth: facts.hasStoredAuth,
          explicitLogoutObserved: facts.explicitLogoutObserved,
          hasDaemonRelayCredentials: facts.hasDaemonRelayCredentials,
        });
        return { action: row.action };
      },
    ),
  ],
);
