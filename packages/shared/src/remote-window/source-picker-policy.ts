import { decideRow } from '../fsm/table-engine';
import type { HostSharedGroupStatus } from '../connection/remote-window-shared-group-probe';

export type SourcePickerKindId = 'tui' | 'stream' | 'host-browser';

export interface VisiblePickerKindsRule {
  readonly supportsStream: boolean;
  readonly hasBrowserCapability: boolean | null;
  readonly kinds: readonly SourcePickerKindId[];
}

// @table:decisions object=SourcePickerPolicy module=source_picker_policy
export const VISIBLE_PICKER_KINDS_RULES: readonly VisiblePickerKindsRule[] = Object.freeze([
  { supportsStream: false, hasBrowserCapability: null, kinds: Object.freeze(['tui'] as const) },
  { supportsStream: true, hasBrowserCapability: false, kinds: Object.freeze(['tui', 'stream'] as const) },
  { supportsStream: true, hasBrowserCapability: true, kinds: Object.freeze(['tui', 'stream', 'host-browser'] as const) },
]);

export function resolveVisiblePickerKinds(params: {
  readonly supportsStream: boolean;
  readonly hasBrowserCapability: boolean;
}): readonly SourcePickerKindId[] {
  const row = decideRow(
    VISIBLE_PICKER_KINDS_RULES,
    (r) => r.supportsStream === params.supportsStream
      && (r.hasBrowserCapability === null || r.hasBrowserCapability === params.hasBrowserCapability),
  );
  return row.kinds;
}

export interface SharedGroupCardVisibilityRule {
  readonly supportsStream: boolean;
  readonly groupStatus: HostSharedGroupStatus | null;
  readonly showInSharedSection: boolean;
}

// @table:decisions object=SourcePickerPolicy module=source_picker_policy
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
  const row = decideRow(
    HOST_SHARED_GROUP_CARD_VISIBILITY_RULES,
    (r) => r.supportsStream === params.supportsStream
      && (r.groupStatus === null || r.groupStatus === params.groupStatus),
  );
  return { showInSharedSection: row.showInSharedSection };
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

// @table:decisions object=SourcePickerPolicy module=source_picker_policy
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
  const row = decideRow(
    HOST_LAUNCHER_ACTIONS_RULES,
    (r) => r.supportsStream === params.supportsStream
      && (r.hasLiveOrSavedGroup === null || r.hasLiveOrSavedGroup === params.hasLiveOrSavedGroup)
      && (r.hasBrowserCapability === null || r.hasBrowserCapability === params.hasBrowserCapability),
  );
  return row.actions;
}
