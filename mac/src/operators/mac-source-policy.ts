// @policy-table
import { isDesktopDisplayTargetId } from '@zterm/shared';
import { decideWorkspaceExact } from '@zterm/shared/workspace/workspace-policy-wasm';

/**
 * Independent, non-coupling source model for Mac panes.
 *
 * Top-level domains:
 * - `tui`: remote terminal session (`remote:<serverId>:<sessionName>`)
 * - `local-tmux`: local tmux session (`local-tmux:<sessionName>`)
 * - `web`: local embedded webview
 * - `stream:*` / `browser`: remote media control plane (`remote-control:<serverId>`),
 *   strictly split into 4 mutually exclusive source kinds:
 *   - `group`: Host's canonical shared multi-app group (ONLY this joins/restores `app-group` / `saved-app-group:` and manages tiled followers + layout memory)
 *   - `standalone`: single pinned app window (NEVER joins shared group, NEVER spawns tiled followers)
 *   - `fullscreen`: pinned full desktop display (NEVER joins/restores as split multi-app group, NEVER spawns tiled followers)
 *   - `browser`: pinned remote browser target (NEVER joins shared group, NEVER spawns tiled followers)
 */
export type MacRemoteStreamSourceKind = 'group' | 'standalone' | 'fullscreen' | 'browser';

export type MacPaneSourceDomain =
  | 'empty'
  | 'tui'
  | 'local-tmux'
  | 'web'
  | 'stream:group'
  | 'stream:standalone'
  | 'stream:fullscreen'
  | 'browser';

export type MacBindPaneHostMode =
  | 'tui'
  | 'stream:group'
  | 'stream:fullscreen'
  | 'stream:standalone'
  | 'browser'
  | 'remote-stream'
  | 'web';

export interface MacStreamSourceBehaviorRow {
  readonly sourceKind: MacRemoteStreamSourceKind;
  readonly allowAutoJoinSharedGroup: boolean;
  readonly allowAutoJoinSavedServerGroup: boolean;
  readonly allowAutoFallbackToApp: boolean;
  readonly requireExplicitTargetWhenEmbedded: boolean;
  readonly allowTiledFollowerSync: boolean;
  readonly persistSharedGroupLayout: boolean;
  readonly preferDisplayTarget: boolean;
  readonly preferBrowserTarget: boolean;
  readonly isolation: 'merged' | 'standalone';
  readonly defaultMode: 'desktop' | undefined;
}

// @table:decisions id=mac_source_policy.mac_stream_source_behavior_rules object=MacWorkbench module=mac_source_policy
export const MAC_STREAM_SOURCE_BEHAVIOR_RULES: readonly MacStreamSourceBehaviorRow[] = Object.freeze([
  {
    sourceKind: 'group',
    allowAutoJoinSharedGroup: true,
    allowAutoJoinSavedServerGroup: false,
    allowAutoFallbackToApp: false,
    requireExplicitTargetWhenEmbedded: false,
    allowTiledFollowerSync: true,
    persistSharedGroupLayout: true,
    preferDisplayTarget: false,
    preferBrowserTarget: false,
    isolation: 'merged',
    defaultMode: undefined,
  },
  {
    sourceKind: 'standalone',
    allowAutoJoinSharedGroup: false,
    allowAutoJoinSavedServerGroup: false,
    allowAutoFallbackToApp: false,
    requireExplicitTargetWhenEmbedded: true,
    allowTiledFollowerSync: false,
    persistSharedGroupLayout: false,
    preferDisplayTarget: false,
    preferBrowserTarget: false,
    isolation: 'standalone',
    defaultMode: undefined,
  },
  {
    sourceKind: 'fullscreen',
    allowAutoJoinSharedGroup: false,
    allowAutoJoinSavedServerGroup: false,
    allowAutoFallbackToApp: false,
    requireExplicitTargetWhenEmbedded: false,
    allowTiledFollowerSync: false,
    persistSharedGroupLayout: false,
    preferDisplayTarget: true,
    preferBrowserTarget: false,
    isolation: 'standalone',
    defaultMode: 'desktop',
  },
  {
    sourceKind: 'browser',
    allowAutoJoinSharedGroup: false,
    allowAutoJoinSavedServerGroup: false,
    allowAutoFallbackToApp: false,
    requireExplicitTargetWhenEmbedded: false,
    allowTiledFollowerSync: false,
    persistSharedGroupLayout: false,
    preferDisplayTarget: false,
    preferBrowserTarget: true,
    isolation: 'standalone',
    defaultMode: undefined,
  },
]);

export function resolveMacStreamSourceBehavior(sourceKind: MacRemoteStreamSourceKind): MacStreamSourceBehaviorRow {
  return decideWorkspaceExact(MAC_STREAM_SOURCE_BEHAVIOR_RULES, { sourceKind });
}

const VALID_STREAM_SOURCE_KINDS = new Set<MacRemoteStreamSourceKind>([
  'group',
  'standalone',
  'fullscreen',
  'browser',
]);

export function isMacRemoteStreamSourceKind(value: unknown): value is MacRemoteStreamSourceKind {
  return typeof value === 'string' && VALID_STREAM_SOURCE_KINDS.has(value as MacRemoteStreamSourceKind);
}

export interface MacLegacyStreamSourceTabLike {
  readonly remoteStreamSourceKind?: MacRemoteStreamSourceKind;
  readonly preferredTargetKind?: 'browser' | 'any';
  readonly remoteStreamMode?: 'desktop' | 'multi-app' | 'fullscreen-app';
  readonly remoteStreamTargetId?: string;
  readonly remoteStreamIsolation?: 'merged' | 'standalone';
  readonly remoteStreamSourceKey?: string;
}

interface MacLegacyStreamSourceRule {
  readonly hasExplicitSourceKind: boolean | undefined;
  readonly isBrowser: boolean | undefined;
  readonly isDesktopDisplay: boolean | undefined;
  readonly isStandalone: boolean | undefined;
  readonly resolved: MacRemoteStreamSourceKind;
}

// @table:decisions id=mac_source_policy.mac_legacy_stream_source_rules object=MacWorkbench module=mac_source_policy
const MAC_LEGACY_STREAM_SOURCE_RULES: readonly MacLegacyStreamSourceRule[] = Object.freeze([
  { hasExplicitSourceKind: false, isBrowser: true, isDesktopDisplay: undefined, isStandalone: undefined, resolved: 'browser' },
  { hasExplicitSourceKind: false, isBrowser: false, isDesktopDisplay: true, isStandalone: undefined, resolved: 'fullscreen' },
  { hasExplicitSourceKind: false, isBrowser: false, isDesktopDisplay: false, isStandalone: true, resolved: 'standalone' },
  { hasExplicitSourceKind: false, isBrowser: false, isDesktopDisplay: false, isStandalone: false, resolved: 'group' },
]);

/**
 * Pure resolver converting explicit or legacy persisted tab fields into a
 * single discriminated `MacRemoteStreamSourceKind`.
 */
export function resolveMacRemoteStreamSourceKind(
  tab: MacLegacyStreamSourceTabLike | null | undefined,
): MacRemoteStreamSourceKind {
  const explicit = tab && isMacRemoteStreamSourceKind(tab.remoteStreamSourceKind)
    ? tab.remoteStreamSourceKind
    : null;
  return !tab
    ? 'group'
    : explicit ?? (() => {
        const isBrowser = tab.preferredTargetKind === 'browser';
        const targetId = tab.remoteStreamTargetId ?? '';
        const isDesktopDisplay = tab.remoteStreamMode === 'desktop'
          || isDesktopDisplayTargetId(targetId);
        const isStandalone = tab.remoteStreamIsolation === 'standalone'
          || tab.remoteStreamMode === 'fullscreen-app';
        return decideWorkspaceExact(MAC_LEGACY_STREAM_SOURCE_RULES, {
          hasExplicitSourceKind: false,
          isBrowser,
          isDesktopDisplay,
          isStandalone,
        }).resolved;
      })();
}

export interface MacTargetSourceKindFacts {
  readonly isDisplay: boolean;
  readonly currentGroupMerged: boolean;
  readonly isBrowser: boolean;
  readonly multiOrMerged: boolean;
  readonly isStandalone: boolean;
}

interface MacTargetSourceKindRule {
  readonly isDisplay?: boolean;
  readonly currentGroupMerged?: boolean;
  readonly isBrowser?: boolean;
  readonly multiOrMerged?: boolean;
  readonly isStandalone?: boolean;
  readonly resolved: MacRemoteStreamSourceKind;
}

// @table:decisions id=mac_source_policy.mac_target_source_kind_rules object=MacWorkbench module=mac_source_policy
export const MAC_TARGET_SOURCE_KIND_RULES: readonly MacTargetSourceKindRule[] = Object.freeze([
  { isDisplay: true, currentGroupMerged: undefined, isBrowser: undefined, multiOrMerged: undefined, isStandalone: undefined, resolved: 'fullscreen' },
  { isDisplay: false, currentGroupMerged: true, isBrowser: undefined, multiOrMerged: undefined, isStandalone: undefined, resolved: 'group' },
  { isDisplay: false, currentGroupMerged: false, isBrowser: true, multiOrMerged: undefined, isStandalone: undefined, resolved: 'browser' },
  { isDisplay: false, currentGroupMerged: false, isBrowser: false, multiOrMerged: true, isStandalone: undefined, resolved: 'group' },
  { isDisplay: false, currentGroupMerged: false, isBrowser: false, multiOrMerged: false, isStandalone: true, resolved: 'standalone' },
  { isDisplay: false, currentGroupMerged: false, isBrowser: false, multiOrMerged: false, isStandalone: false, resolved: 'group' },
]);

export function resolveMacTargetSourceKind(facts: MacTargetSourceKindFacts): MacRemoteStreamSourceKind {
  return decideWorkspaceExact(MAC_TARGET_SOURCE_KIND_RULES, { ...facts }).resolved;
}

export interface MacStageEffectiveSourceKindInput {
  readonly explicitSourceKind?: MacRemoteStreamSourceKind;
  readonly preferBrowserTarget?: boolean;
  readonly dedicatedStreamMode?: 'desktop' | 'multi-app' | 'fullscreen-app';
  readonly preferSharedGroupRestore?: boolean;
  readonly hasSourcePersistKey?: boolean;
}

interface MacStageEffectiveSourceKindRule {
  readonly preferBrowserTarget: boolean;
  readonly dedicatedMode: 'none' | 'desktop' | 'other' | 'fullscreen-app';
  readonly wantsSharedGroupRestore?: boolean;
  readonly resolved: MacRemoteStreamSourceKind;
}

// @table:decisions id=mac_source_policy.mac_stage_effective_source_kind_rules object=MacWorkbench module=mac_source_policy
export const MAC_STAGE_EFFECTIVE_SOURCE_KIND_RULES: readonly MacStageEffectiveSourceKindRule[] = Object.freeze([
  { preferBrowserTarget: true, dedicatedMode: 'none', wantsSharedGroupRestore: undefined, resolved: 'browser' },
  { preferBrowserTarget: false, dedicatedMode: 'desktop', wantsSharedGroupRestore: undefined, resolved: 'fullscreen' },
  { preferBrowserTarget: false, dedicatedMode: 'fullscreen-app', wantsSharedGroupRestore: undefined, resolved: 'standalone' },
  { preferBrowserTarget: false, dedicatedMode: 'other', wantsSharedGroupRestore: undefined, resolved: 'standalone' },
  { preferBrowserTarget: false, dedicatedMode: 'none', wantsSharedGroupRestore: true, resolved: 'group' },
  { preferBrowserTarget: false, dedicatedMode: 'none', wantsSharedGroupRestore: false, resolved: 'standalone' },
]);

export function resolveMacStageEffectiveSourceKind(
  input: MacStageEffectiveSourceKindInput,
): MacRemoteStreamSourceKind {
  return input.explicitSourceKind ?? decideWorkspaceExact(MAC_STAGE_EFFECTIVE_SOURCE_KIND_RULES, {
    preferBrowserTarget: Boolean(input.preferBrowserTarget),
    dedicatedMode: input.dedicatedStreamMode === 'desktop'
      ? 'desktop'
      : input.dedicatedStreamMode === 'fullscreen-app'
        ? 'fullscreen-app'
        : input.dedicatedStreamMode
          ? 'other'
          : 'none',
    wantsSharedGroupRestore: Boolean(input.preferSharedGroupRestore && !input.hasSourcePersistKey),
  }).resolved;
}

export function normalizeBindPaneHostMode(
  mode: MacBindPaneHostMode,
): 'tui' | MacRemoteStreamSourceKind {
  return mode === 'tui'
    ? 'tui'
    : mode === 'stream:group'
      ? 'group'
      : mode === 'stream:standalone'
        ? 'standalone'
        : mode === 'browser' || mode === 'web'
          ? 'browser'
          : 'fullscreen';
}
