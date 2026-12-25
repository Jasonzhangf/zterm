// @policy-table
import { evalNetworkWasm } from './zterm-network-wasm';
import type { HostSharedGroupStatus } from '../connection/remote-window-shared-group-probe';

export type SourcePickerKindId = 'tui' | 'stream' | 'host-browser';

export interface VisiblePickerKindsRule {
  readonly supportsStream: boolean;
  readonly hasBrowserCapability: boolean | null;
  readonly kinds: readonly SourcePickerKindId[];
}

// @table:decisions id=source_picker_policy.visible_picker_kinds_rules object=SourcePickerPolicy module=source_picker_policy
export const VISIBLE_PICKER_KINDS_RULES: readonly VisiblePickerKindsRule[] = Object.freeze([
  { supportsStream: false, hasBrowserCapability: null, kinds: Object.freeze(['tui'] as const) },
  { supportsStream: true, hasBrowserCapability: false, kinds: Object.freeze(['tui', 'stream'] as const) },
  { supportsStream: true, hasBrowserCapability: true, kinds: Object.freeze(['tui', 'stream', 'host-browser'] as const) },
]);

export function resolveVisiblePickerKinds(params: {
  readonly supportsStream: boolean;
  readonly hasBrowserCapability: boolean;
}): readonly SourcePickerKindId[] {
  return evalNetworkWasm<{ table: typeof VISIBLE_PICKER_KINDS_RULES; input: typeof params }, { kinds: readonly SourcePickerKindId[] }>(
    'shared_remote_window_source_picker_visible_kinds',
    { table: VISIBLE_PICKER_KINDS_RULES, input: params },
  ).kinds;
}

export interface SharedGroupCardVisibilityRule {
  readonly supportsStream: boolean;
  readonly groupStatus: HostSharedGroupStatus | null;
  readonly showInSharedSection: boolean;
}

// @table:decisions id=source_picker_policy.host_shared_group_card_visibility_rules object=SourcePickerPolicy module=source_picker_policy
export const HOST_SHARED_GROUP_CARD_VISIBILITY_RULES: readonly SharedGroupCardVisibilityRule[] = Object.freeze([
  { supportsStream: false, groupStatus: null, showInSharedSection: false },
  { supportsStream: true, groupStatus: 'none', showInSharedSection: false },
  { supportsStream: true, groupStatus: 'loading', showInSharedSection: false },
  { supportsStream: true, groupStatus: 'error', showInSharedSection: false },
  { supportsStream: true, groupStatus: 'live', showInSharedSection: true },
  { supportsStream: true, groupStatus: 'saved', showInSharedSection: true },
]);

export function resolveHostSharedGroupCardVisibility(params: {
  readonly supportsStream: boolean;
  readonly groupStatus: HostSharedGroupStatus;
}): { readonly showInSharedSection: boolean } {
  return evalNetworkWasm<{ table: typeof HOST_SHARED_GROUP_CARD_VISIBILITY_RULES; input: typeof params }, { readonly showInSharedSection: boolean }>(
    'shared_remote_window_source_picker_shared_group',
    { table: HOST_SHARED_GROUP_CARD_VISIBILITY_RULES, input: params },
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

export interface HostLauncherActionsRule {
  readonly supportsStream: boolean;
  readonly hasLiveOrSavedGroup: boolean | null;
  readonly hasBrowserCapability: boolean | null;
  readonly actions: HostLauncherActions;
}

// @table:decisions id=source_picker_policy.host_launcher_actions_rules object=SourcePickerPolicy module=source_picker_policy
export const HOST_LAUNCHER_ACTIONS_RULES: readonly HostLauncherActionsRule[] = Object.freeze([
  {
    supportsStream: false,
    hasLiveOrSavedGroup: null,
    hasBrowserCapability: null,
    actions: {
      showTui: true,
      showSharedGroup: false,
      showStream: false,
      showFullscreen: false,
      showStandalone: false,
      showBrowser: false,
    },
  },
  {
    supportsStream: true,
    hasLiveOrSavedGroup: false,
    hasBrowserCapability: false,
    actions: {
      showTui: true,
      showSharedGroup: false,
      showStream: true,
      showFullscreen: true,
      showStandalone: true,
      showBrowser: false,
    },
  },
  {
    supportsStream: true,
    hasLiveOrSavedGroup: false,
    hasBrowserCapability: true,
    actions: {
      showTui: true,
      showSharedGroup: false,
      showStream: true,
      showFullscreen: true,
      showStandalone: true,
      showBrowser: true,
    },
  },
  {
    supportsStream: true,
    hasLiveOrSavedGroup: true,
    hasBrowserCapability: false,
    actions: {
      showTui: true,
      showSharedGroup: true,
      showStream: true,
      showFullscreen: true,
      showStandalone: true,
      showBrowser: false,
    },
  },
  {
    supportsStream: true,
    hasLiveOrSavedGroup: true,
    hasBrowserCapability: true,
    actions: {
      showTui: true,
      showSharedGroup: true,
      showStream: true,
      showFullscreen: true,
      showStandalone: true,
      showBrowser: true,
    },
  },
]);

export function resolveHostLauncherActions(params: {
  readonly supportsStream: boolean;
  readonly hasLiveOrSavedGroup: boolean;
  readonly hasBrowserCapability: boolean;
}): HostLauncherActions {
  return evalNetworkWasm<{ table: typeof HOST_LAUNCHER_ACTIONS_RULES; input: typeof params }, { actions: HostLauncherActions }>(
    'shared_remote_window_source_picker_launcher',
    { table: HOST_LAUNCHER_ACTIONS_RULES, input: params },
  ).actions;
}
