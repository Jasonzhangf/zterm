import { describe, expect, it } from 'vitest';
import {
  CLI_EXEC_SESSION_SELECT_CHIPS,
  CLI_EXEC_SESSION_SELECT_TABLE,
} from './cli-exec-session-chips.js';

describe('cli-exec-session-chips', () => {
  it('decides explicit-session branches', () => {
    expect(
      CLI_EXEC_SESSION_SELECT_CHIPS.run(CLI_EXEC_SESSION_SELECT_TABLE, {
        targetKind: 'explicit-session',
        explicitMatchCount: 1,
        hasBoundExactMatch: false,
        boundNameMatchCount: 0,
        sessionCount: 2,
        hasMainSession: true,
      }).action,
    ).toBe('use-matched-explicit');

    expect(
      CLI_EXEC_SESSION_SELECT_CHIPS.run(CLI_EXEC_SESSION_SELECT_TABLE, {
        targetKind: 'explicit-session',
        explicitMatchCount: 2,
        hasBoundExactMatch: false,
        boundNameMatchCount: 0,
        sessionCount: 2,
        hasMainSession: false,
      }).action,
    ).toBe('reject-explicit-ambiguous');

    expect(
      CLI_EXEC_SESSION_SELECT_CHIPS.run(CLI_EXEC_SESSION_SELECT_TABLE, {
        targetKind: 'explicit-session',
        explicitMatchCount: 0,
        hasBoundExactMatch: false,
        boundNameMatchCount: 0,
        sessionCount: 1,
        hasMainSession: true,
      }).action,
    ).toBe('create-explicit-session');
  });

  it('decides bound-slot branches including stale stableId rebind and reap recreate', () => {
    expect(
      CLI_EXEC_SESSION_SELECT_CHIPS.run(CLI_EXEC_SESSION_SELECT_TABLE, {
        targetKind: 'bound-slot',
        explicitMatchCount: 0,
        hasBoundExactMatch: true,
        boundNameMatchCount: 1,
        sessionCount: 2,
        hasMainSession: true,
      }).action,
    ).toBe('use-bound-exact');

    expect(
      CLI_EXEC_SESSION_SELECT_CHIPS.run(CLI_EXEC_SESSION_SELECT_TABLE, {
        targetKind: 'bound-slot',
        explicitMatchCount: 0,
        hasBoundExactMatch: false,
        boundNameMatchCount: 1,
        sessionCount: 1,
        hasMainSession: true,
      }).action,
    ).toBe('rebind-bound-by-name');

    expect(
      CLI_EXEC_SESSION_SELECT_CHIPS.run(CLI_EXEC_SESSION_SELECT_TABLE, {
        targetKind: 'bound-slot',
        explicitMatchCount: 0,
        hasBoundExactMatch: false,
        boundNameMatchCount: 2,
        sessionCount: 2,
        hasMainSession: true,
      }).action,
    ).toBe('reject-multiple-ambiguous');

    expect(
      CLI_EXEC_SESSION_SELECT_CHIPS.run(CLI_EXEC_SESSION_SELECT_TABLE, {
        targetKind: 'bound-slot',
        explicitMatchCount: 0,
        hasBoundExactMatch: false,
        boundNameMatchCount: 0,
        sessionCount: 0,
        hasMainSession: false,
      }).action,
    ).toBe('create-bound-session');
  });

  it('decides device-default branches', () => {
    expect(
      CLI_EXEC_SESSION_SELECT_CHIPS.run(CLI_EXEC_SESSION_SELECT_TABLE, {
        targetKind: 'device-default',
        explicitMatchCount: 0,
        hasBoundExactMatch: false,
        boundNameMatchCount: 0,
        sessionCount: 0,
        hasMainSession: false,
      }).action,
    ).toBe('create-main');

    expect(
      CLI_EXEC_SESSION_SELECT_CHIPS.run(CLI_EXEC_SESSION_SELECT_TABLE, {
        targetKind: 'device-default',
        explicitMatchCount: 0,
        hasBoundExactMatch: false,
        boundNameMatchCount: 0,
        sessionCount: 1,
        hasMainSession: false,
      }).action,
    ).toBe('use-single');

    expect(
      CLI_EXEC_SESSION_SELECT_CHIPS.run(CLI_EXEC_SESSION_SELECT_TABLE, {
        targetKind: 'device-default',
        explicitMatchCount: 0,
        hasBoundExactMatch: false,
        boundNameMatchCount: 0,
        sessionCount: 2,
        hasMainSession: true,
      }).action,
    ).toBe('use-main');

    expect(
      CLI_EXEC_SESSION_SELECT_CHIPS.run(CLI_EXEC_SESSION_SELECT_TABLE, {
        targetKind: 'device-default',
        explicitMatchCount: 0,
        hasBoundExactMatch: false,
        boundNameMatchCount: 0,
        sessionCount: 2,
        hasMainSession: false,
      }).action,
    ).toBe('reject-multiple-ambiguous');
  });
});
