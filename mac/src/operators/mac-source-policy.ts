import { MAC_STREAM_SOURCE_BEHAVIOR_RULES, MAC_LEGACY_STREAM_SOURCE_RULES, MAC_TARGET_SOURCE_KIND_RULES, MAC_STAGE_EFFECTIVE_SOURCE_KIND_RULES } from './mac-source-policy.tables.generated';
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

export interface MacLegacyStreamSourceRule {
  readonly hasExplicitSourceKind: boolean | undefined;
  readonly isBrowser: boolean | undefined;
  readonly isDesktopDisplay: boolean | undefined;
  readonly isStandalone: boolean | undefined;
  readonly resolved: MacRemoteStreamSourceKind;
}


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
  const deriveLegacy = (legacyTab: MacLegacyStreamSourceTabLike): MacRemoteStreamSourceKind => {
    const isBrowser = legacyTab.preferredTargetKind === 'browser';
    const targetId = legacyTab.remoteStreamTargetId ?? '';
    const isDesktopDisplay = legacyTab.remoteStreamMode === 'desktop'
      || isDesktopDisplayTargetId(targetId);
    const isStandalone = legacyTab.remoteStreamIsolation === 'standalone'
      || legacyTab.remoteStreamMode === 'fullscreen-app';
    return decideWorkspaceExact(MAC_LEGACY_STREAM_SOURCE_RULES, {
      hasExplicitSourceKind: false,
      isBrowser,
      isDesktopDisplay,
      isStandalone,
    }).resolved;
  };
  return !tab ? 'group' : (explicit ?? deriveLegacy(tab));
}

export interface MacTargetSourceKindFacts {
  readonly isDisplay: boolean;
  readonly currentGroupMerged: boolean;
  readonly isBrowser: boolean;
  readonly multiOrMerged: boolean;
  readonly isStandalone: boolean;
}

export interface MacTargetSourceKindRule {
  readonly isDisplay?: boolean;
  readonly currentGroupMerged?: boolean;
  readonly isBrowser?: boolean;
  readonly multiOrMerged?: boolean;
  readonly isStandalone?: boolean;
  readonly resolved: MacRemoteStreamSourceKind;
}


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

export interface MacStageEffectiveSourceKindRule {
  readonly preferBrowserTarget: boolean;
  readonly dedicatedMode: 'none' | 'desktop' | 'other' | 'fullscreen-app';
  readonly wantsSharedGroupRestore?: boolean;
  readonly resolved: MacRemoteStreamSourceKind;
}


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

export { MAC_STREAM_SOURCE_BEHAVIOR_RULES, MAC_LEGACY_STREAM_SOURCE_RULES, MAC_TARGET_SOURCE_KIND_RULES, MAC_STAGE_EFFECTIVE_SOURCE_KIND_RULES };
