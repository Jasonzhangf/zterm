// @policy-table
import { evalNetworkWasm } from './zterm-network-wasm';
import type { HostSharedGroupStatus } from '../connection/remote-window-shared-group-probe';

export type SourcePickerKindId = 'tui' | 'stream' | 'host-browser';

export function resolveVisiblePickerKinds(params: {
  readonly supportsStream: boolean;
  readonly hasBrowserCapability: boolean;
}): readonly SourcePickerKindId[] {
  return evalNetworkWasm<{ input: typeof params }, { kinds: readonly SourcePickerKindId[] }>(
    'shared_remote_window_source_picker_visible_kinds',
    { input: params },
  ).kinds;
}

export function resolveHostSharedGroupCardVisibility(params: {
  readonly supportsStream: boolean;
  readonly groupStatus: HostSharedGroupStatus;
}): { readonly showInSharedSection: boolean } {
  return evalNetworkWasm<{ input: typeof params }, { readonly showInSharedSection: boolean }>(
    'shared_remote_window_source_picker_shared_group',
    { input: params },
  );
}

export interface HostLauncherActions {
  readonly showTui: boolean;
  readonly showSharedGroup: boolean;
  readonly showStream: boolean;
  readonly showFullscreen: boolean;
  readonly showStandalone: boolean;
  readonly showBrowser: boolean;
}

export function resolveHostLauncherActions(params: {
  readonly supportsStream: boolean;
  readonly hasLiveOrSavedGroup: boolean;
  readonly hasBrowserCapability: boolean;
}): HostLauncherActions {
  return evalNetworkWasm<{ input: typeof params }, { actions: HostLauncherActions }>(
    'shared_remote_window_source_picker_launcher',
    { input: params },
  ).actions;
}
