import { describe, expect, it } from 'vitest';
import {
  resolveHostLauncherActions,
  resolveHostSharedGroupCardVisibility,
  resolveVisiblePickerKinds,
} from './source-picker-policy';

describe('source picker minimal visual necessity policy', () => {
  it('filters picker kinds strictly by host stream and browser capability', () => {
    expect(resolveVisiblePickerKinds({ supportsStream: false, hasBrowserCapability: false })).toEqual(['tui']);
    expect(resolveVisiblePickerKinds({ supportsStream: false, hasBrowserCapability: true })).toEqual(['tui']);
    expect(resolveVisiblePickerKinds({ supportsStream: true, hasBrowserCapability: false })).toEqual(['tui', 'stream']);
    expect(resolveVisiblePickerKinds({ supportsStream: true, hasBrowserCapability: true })).toEqual([
      'tui',
      'stream',
      'host-browser',
    ]);
  });

  it('shows shared group cards only for stream-capable hosts with live or saved groups', () => {
    expect(resolveHostSharedGroupCardVisibility({ supportsStream: false, groupStatus: 'live' })).toEqual({
      showInSharedSection: false,
    });
    expect(resolveHostSharedGroupCardVisibility({ supportsStream: true, groupStatus: 'none' })).toEqual({
      showInSharedSection: false,
    });
    expect(resolveHostSharedGroupCardVisibility({ supportsStream: true, groupStatus: 'loading' })).toEqual({
      showInSharedSection: false,
    });
    expect(resolveHostSharedGroupCardVisibility({ supportsStream: true, groupStatus: 'live' })).toEqual({
      showInSharedSection: true,
    });
    expect(resolveHostSharedGroupCardVisibility({ supportsStream: true, groupStatus: 'saved' })).toEqual({
      showInSharedSection: true,
    });
  });

  it('exposes only supported launcher buttons per host', () => {
    expect(
      resolveHostLauncherActions({ supportsStream: false, hasLiveOrSavedGroup: true, hasBrowserCapability: true }),
    ).toEqual({
      showTui: true,
      showSharedGroup: false,
      showStream: false,
      showFullscreen: false,
      showStandalone: false,
      showBrowser: false,
    });
    expect(
      resolveHostLauncherActions({ supportsStream: true, hasLiveOrSavedGroup: false, hasBrowserCapability: false }),
    ).toEqual({
      showTui: true,
      showSharedGroup: false,
      showStream: true,
      showFullscreen: true,
      showStandalone: true,
      showBrowser: false,
    });
    expect(
      resolveHostLauncherActions({ supportsStream: true, hasLiveOrSavedGroup: true, hasBrowserCapability: true }),
    ).toEqual({
      showTui: true,
      showSharedGroup: true,
      showStream: true,
      showFullscreen: true,
      showStandalone: true,
      showBrowser: true,
    });
  });
});
