// @policy-table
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

// @table:decisions object=MacWorkbench module=mac_source_policy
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

// @table:decisions object=MacWorkbench module=mac_source_policy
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
          || targetId.startsWith('display:')
          || targetId.startsWith('screen:')
          || targetId.startsWith('monitor:')
          || targetId.includes(':display:');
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
