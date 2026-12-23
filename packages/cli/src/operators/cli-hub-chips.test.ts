import { describe, expect, it } from 'vitest';
import { DEFAULT_FILE_HUB_TTL_MS } from '../../../shared/src/operators/file-hub-chips.js';
import {
  CLI_HUB_BACKEND_ADMISSION_CHIPS,
  CLI_HUB_BACKEND_ADMISSION_TABLE,
  CLI_HUB_COMMAND_DISPATCH_CHIPS,
  CLI_HUB_COMMAND_DISPATCH_TABLE,
  CLI_HUB_OPTION_CLASSIFY_CHIPS,
  CLI_HUB_OPTION_CLASSIFY_TABLE,
  CLI_HUB_TTL_PARSE_CHIPS,
  CLI_HUB_TTL_POLICY_TABLE,
  classifyCliHubDirectPath,
  isCliHubRoutePreference,
  isCliHubStorageKind,
} from './cli-hub-chips.js';

describe('cli-hub-chips decision tables and circuits', () => {
  it('dispatches root, storage, and config subcommands including aliases', () => {
    const cases: Array<[ 'root' | 'storage' | 'config', string | undefined, string ]> = [
      ['root', undefined, 'help'],
      ['root', '--help', 'help'],
      ['root', '-h', 'help'],
      ['root', 'help', 'help'],
      ['root', 'put', 'put'],
      ['root', 'list', 'list'],
      ['root', 'ls', 'list'],
      ['root', 'get', 'get'],
      ['root', 'pull', 'get'],
      ['root', 'rm', 'rm'],
      ['root', 'delete', 'rm'],
      ['root', 'storage', 'storage'],
      ['root', 'config', 'config'],
      ['root', 'bogus', 'unknown'],
      ['storage', undefined, 'help'],
      ['storage', 'list', 'storage-list'],
      ['storage', 'ls', 'storage-list'],
      ['storage', 'register', 'storage-register'],
      ['storage', 'rm', 'storage-rm'],
      ['storage', 'remove', 'storage-rm'],
      ['storage', 'delete', 'storage-rm'],
      ['storage', 'nope', 'unknown'],
      ['config', undefined, 'config-show'],
      ['config', 'show', 'config-show'],
      ['config', 'set', 'config-set'],
      ['config', 'other', 'unknown'],
    ];

    for (const [scope, subcommand, expected] of cases) {
      const result = CLI_HUB_COMMAND_DISPATCH_CHIPS.run(
        CLI_HUB_COMMAND_DISPATCH_TABLE,
        { scope, subcommand },
      );
      expect(result.action, `${scope}:${subcommand}`).toBe(expected);
    }
  });

  it('parses TTL values across default, unlimited, duration units, and invalid inputs', () => {
    expect(CLI_HUB_TTL_PARSE_CHIPS.run(CLI_HUB_TTL_POLICY_TABLE, {})).toEqual({
      mode: 'default',
      ttlMs: DEFAULT_FILE_HUB_TTL_MS,
    });
    for (const unlimited of ['0', 'none', 'never', ' NONE ']) {
      expect(CLI_HUB_TTL_PARSE_CHIPS.run(CLI_HUB_TTL_POLICY_TABLE, { raw: unlimited })).toEqual({
        mode: 'unlimited',
        ttlMs: undefined,
      });
    }
    expect(CLI_HUB_TTL_PARSE_CHIPS.run(CLI_HUB_TTL_POLICY_TABLE, { raw: '600ms' })).toEqual({
      mode: 'duration',
      ttlMs: 600,
    });
    expect(CLI_HUB_TTL_PARSE_CHIPS.run(CLI_HUB_TTL_POLICY_TABLE, { raw: '15s', defaultUnitMs: 60_000 })).toEqual({
      mode: 'duration',
      ttlMs: 15_000,
    });
    expect(CLI_HUB_TTL_PARSE_CHIPS.run(CLI_HUB_TTL_POLICY_TABLE, { raw: '30', defaultUnitMs: 60_000 })).toEqual({
      mode: 'duration',
      ttlMs: 1_800_000,
    });
    expect(CLI_HUB_TTL_PARSE_CHIPS.run(CLI_HUB_TTL_POLICY_TABLE, { raw: '250', defaultUnitMs: 1 })).toEqual({
      mode: 'duration',
      ttlMs: 250,
    });
    expect(CLI_HUB_TTL_PARSE_CHIPS.run(CLI_HUB_TTL_POLICY_TABLE, { raw: '30m' })).toEqual({
      mode: 'duration',
      ttlMs: 1_800_000,
    });
    expect(CLI_HUB_TTL_PARSE_CHIPS.run(CLI_HUB_TTL_POLICY_TABLE, { raw: '48h' })).toEqual({
      mode: 'duration',
      ttlMs: 172_800_000,
    });
    expect(CLI_HUB_TTL_PARSE_CHIPS.run(CLI_HUB_TTL_POLICY_TABLE, { raw: '7d' })).toEqual({
      mode: 'duration',
      ttlMs: 604_800_000,
    });
    expect(CLI_HUB_TTL_PARSE_CHIPS.run(CLI_HUB_TTL_POLICY_TABLE, { raw: 'bad' })).toEqual({
      mode: 'invalid',
      ttlMs: undefined,
    });
  });

  it('decides storage backend admission for every policy row', () => {
    const base = {
      selection: 'account-default',
      hasExplicitOverride: false,
      hasAccessibleLocalMount: false,
      hasRequestedDeviceId: false,
      candidateHasLocalMountPath: false,
      hasTargetDeviceId: true,
      hasAccount: true,
      serverConnected: true,
      hasEffectiveRoot: true,
    };

    expect(CLI_HUB_BACKEND_ADMISSION_CHIPS.run(CLI_HUB_BACKEND_ADMISSION_TABLE, {
      ...base,
      selection: 'explicit-mount-override',
      hasExplicitOverride: true,
    }).decision).toBe('local-mount-override');

    expect(CLI_HUB_BACKEND_ADMISSION_CHIPS.run(CLI_HUB_BACKEND_ADMISSION_TABLE, {
      ...base,
      hasAccessibleLocalMount: true,
    }).decision).toBe('local-mount');

    expect(CLI_HUB_BACKEND_ADMISSION_CHIPS.run(CLI_HUB_BACKEND_ADMISSION_TABLE, {
      ...base,
      hasAccessibleLocalMount: true,
      hasRequestedDeviceId: true,
      candidateHasLocalMountPath: false,
    }).decision).toBe('remote-t2s');

    expect(CLI_HUB_BACKEND_ADMISSION_CHIPS.run(CLI_HUB_BACKEND_ADMISSION_TABLE, {
      ...base,
      selection: 'unconfigured',
      hasTargetDeviceId: false,
    }).decision).toBe('reject-unconfigured');

    expect(CLI_HUB_BACKEND_ADMISSION_CHIPS.run(CLI_HUB_BACKEND_ADMISSION_TABLE, {
      ...base,
      hasAccount: false,
    }).decision).toBe('reject-unauthenticated');

    expect(CLI_HUB_BACKEND_ADMISSION_CHIPS.run(CLI_HUB_BACKEND_ADMISSION_TABLE, {
      ...base,
      serverConnected: false,
    }).decision).toBe('reject-offline');

    expect(CLI_HUB_BACKEND_ADMISSION_CHIPS.run(CLI_HUB_BACKEND_ADMISSION_TABLE, {
      ...base,
      hasEffectiveRoot: false,
    }).decision).toBe('reject-missing-root');

    expect(CLI_HUB_BACKEND_ADMISSION_CHIPS.run(CLI_HUB_BACKEND_ADMISSION_TABLE, base).decision)
      .toBe('remote-t2s');
  });

  it('validates route preferences, storage kinds, and classifies direct endpoint paths', () => {
    for (const valid of ['auto', 'direct', 'hub', 't2s']) {
      expect(isCliHubRoutePreference(valid)).toBe(true);
    }
    expect(isCliHubRoutePreference('relay')).toBe(false);

    for (const valid of ['nas', 'server', 'custom']) {
      expect(isCliHubStorageKind(valid)).toBe(true);
    }
    expect(isCliHubStorageKind('tape')).toBe(false);

    expect(classifyCliHubDirectPath(['192.168.1.5'])).toBe('lan');
    expect(classifyCliHubDirectPath(['10.0.0.2'])).toBe('lan');
    expect(classifyCliHubDirectPath(['172.16.4.9'])).toBe('lan');
    expect(classifyCliHubDirectPath(['100.77.11.8'])).toBe('tailscale');
    expect(classifyCliHubDirectPath(['203.0.113.1'])).toBe('none');
    expect(classifyCliHubDirectPath([])).toBe('none');

    expect(CLI_HUB_OPTION_CLASSIFY_CHIPS.run(CLI_HUB_OPTION_CLASSIFY_TABLE, {
      domain: 'direct-path',
      endpointHosts: ['100.77.11.8', '192.168.0.13'],
    }).normalized).toBe('lan');
  });
});
