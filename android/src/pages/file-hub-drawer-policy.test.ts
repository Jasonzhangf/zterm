import { describe, expect, it } from 'vitest';
import { FILE_HUB_T2S_PHYSICAL_ROOT } from '@zterm/shared';
import {
  decideFileHubPreferredHost,
  decideFileHubRootPath,
  decideFileHubSourceDeviceLabel,
} from './file-hub-drawer-policy';

describe('file-hub-drawer-policy', () => {
  it('resolves hub root by priority table and trims trailing slashes', () => {
    expect(
      decideFileHubRootPath({
        storageOptionRoot: '/srv/opt///',
        hostProfileRoot: '/srv/host',
        matchingConfigRoot: '/srv/cfg',
        isT2s: true,
      }),
    ).toBe('/srv/opt');
    expect(
      decideFileHubRootPath({
        storageOptionRoot: '  ',
        hostProfileRoot: '/srv/host/',
        matchingConfigRoot: '/srv/cfg',
        isT2s: true,
      }),
    ).toBe('/srv/host');
    expect(
      decideFileHubRootPath({
        storageOptionRoot: null,
        hostProfileRoot: null,
        matchingConfigRoot: '/srv/cfg//',
        isT2s: true,
      }),
    ).toBe('/srv/cfg');
    expect(
      decideFileHubRootPath({
        storageOptionRoot: null,
        hostProfileRoot: null,
        matchingConfigRoot: null,
        isT2s: true,
      }),
    ).toBe(FILE_HUB_T2S_PHYSICAL_ROOT);
    expect(
      decideFileHubRootPath({
        storageOptionRoot: null,
        hostProfileRoot: null,
        matchingConfigRoot: null,
        isT2s: false,
      }),
    ).toBe('~/zterm-hub');
  });

  it('classifies source device label from platform flags', () => {
    expect(
      decideFileHubSourceDeviceLabel({
        hasHarmonyBridge: true,
        hasHarmonyUserAgent: false,
        androidShareSupported: true,
      }),
    ).toBe('HarmonyOS');
    expect(
      decideFileHubSourceDeviceLabel({
        hasHarmonyBridge: false,
        hasHarmonyUserAgent: true,
        androidShareSupported: true,
      }),
    ).toBe('HarmonyOS');
    expect(
      decideFileHubSourceDeviceLabel({
        hasHarmonyBridge: false,
        hasHarmonyUserAgent: false,
        androidShareSupported: true,
      }),
    ).toBe('Android');
    expect(
      decideFileHubSourceDeviceLabel({
        hasHarmonyBridge: false,
        hasHarmonyUserAgent: false,
        androidShareSupported: false,
      }),
    ).toBe('Web');
  });

  it('selects preferred storage host in table order', () => {
    expect(
      decideFileHubPreferredHost({
        configuredMatch: 'cfg',
        optionMatch: 'opt',
        storageFlagged: 'flagged',
        t2s: 't2s',
        firstHost: 'first',
      }),
    ).toBe('cfg');
    expect(
      decideFileHubPreferredHost({
        configuredMatch: null,
        optionMatch: 'opt',
        storageFlagged: 'flagged',
        t2s: 't2s',
        firstHost: 'first',
      }),
    ).toBe('opt');
    expect(
      decideFileHubPreferredHost({
        configuredMatch: null,
        optionMatch: null,
        storageFlagged: 'flagged',
        t2s: 't2s',
        firstHost: 'first',
      }),
    ).toBe('flagged');
    expect(
      decideFileHubPreferredHost({
        configuredMatch: null,
        optionMatch: null,
        storageFlagged: null,
        t2s: 't2s',
        firstHost: 'first',
      }),
    ).toBe('t2s');
    expect(
      decideFileHubPreferredHost({
        configuredMatch: null,
        optionMatch: null,
        storageFlagged: null,
        t2s: null,
        firstHost: 'first',
      }),
    ).toBe('first');
    expect(
      decideFileHubPreferredHost({
        configuredMatch: null,
        optionMatch: null,
        storageFlagged: null,
        t2s: null,
        firstHost: null,
      }),
    ).toBeNull();
  });
});
