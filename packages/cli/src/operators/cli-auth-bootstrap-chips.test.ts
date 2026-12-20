import { describe, expect, it } from 'vitest';
import {
  CLI_AUTH_BOOTSTRAP_CHIPS,
  CLI_AUTH_BOOTSTRAP_TABLE,
  type CliAuthBootstrapAction,
  type CliAuthBootstrapMode,
} from './cli-auth-bootstrap-chips.js';

describe('cli-auth-bootstrap-chips', () => {
  it('covers every Cartesian combination of bootstrap facts uniquely', () => {
    const modes: CliAuthBootstrapMode[] = ['auto', 'from-daemon'];
    const bools = [false, true];
    const results: Array<{
      mode: CliAuthBootstrapMode;
      hasStoredAuth: boolean;
      explicitLogoutObserved: boolean;
      hasDaemonRelayCredentials: boolean;
      action: CliAuthBootstrapAction;
    }> = [];

    for (const mode of modes) {
      for (const hasStoredAuth of bools) {
        for (const explicitLogoutObserved of bools) {
          for (const hasDaemonRelayCredentials of bools) {
            const out = CLI_AUTH_BOOTSTRAP_CHIPS.run(CLI_AUTH_BOOTSTRAP_TABLE, {
              mode,
              hasStoredAuth,
              explicitLogoutObserved,
              hasDaemonRelayCredentials,
            });
            results.push({
              mode,
              hasStoredAuth,
              explicitLogoutObserved,
              hasDaemonRelayCredentials,
              action: out.action,
            });
          }
        }
      }
    }

    expect(results).toHaveLength(16);

    for (const row of results) {
      if (row.mode === 'auto') {
        if (row.hasStoredAuth) {
          expect(row.action).toBe('use-stored');
        } else if (row.explicitLogoutObserved) {
          expect(row.action).toBe('missing-after-logout');
        } else if (row.hasDaemonRelayCredentials) {
          expect(row.action).toBe('bootstrap-from-daemon');
        } else {
          expect(row.action).toBe('require-login');
        }
      } else {
        expect(row.action).toBe(
          row.hasDaemonRelayCredentials
            ? 'bootstrap-from-daemon'
            : 'reject-missing-daemon-relay',
        );
      }
    }
  });
});
