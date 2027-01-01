import { MAC_STREAM_SOURCE_BEHAVIOR_RULES, MAC_LEGACY_STREAM_SOURCE_RULES, MAC_TARGET_SOURCE_KIND_RULES, MAC_STAGE_EFFECTIVE_SOURCE_KIND_RULES } from './mac-source-policy.tables.generated';
// @policy-table
import { evalV3ChipCold } from '@zterm/shared/chips/v3-chip-wasm';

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

function evalMacOps<TRes>(req: Record<string, unknown>): TRes {
  return evalV3ChipCold<Record<string, unknown>, TRes>('mac_ops_eval', req);
}

export function resolveMacStreamSourceBehavior(sourceKind: MacRemoteStreamSourceKind): MacStreamSourceBehaviorRow {
  const out = evalMacOps<{ spec: MacStreamSourceBehaviorRow }>({
    op: 'stream-source-behavior',
    sourceKind,
  });
  return out.spec;
}

export function isMacRemoteStreamSourceKind(value: unknown): value is MacRemoteStreamSourceKind {
  return typeof value === 'string' && evalMacOps<{ valid: boolean }>({
    op: 'is-stream-source-kind',
    value,
  }).valid;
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

export function resolveMacRemoteStreamSourceKind(
  tab: MacLegacyStreamSourceTabLike | null | undefined,
): MacRemoteStreamSourceKind {
  return evalMacOps<{ sourceKind: MacRemoteStreamSourceKind }>({
    op: 'legacy-stream-source-kind',
    explicit: tab?.remoteStreamSourceKind ?? null,
    isBrowser: tab?.preferredTargetKind === 'browser',
    remoteStreamMode: tab?.remoteStreamMode ?? null,
    remoteStreamTargetId: tab?.remoteStreamTargetId ?? null,
    isIsolationStandalone: tab?.remoteStreamIsolation === 'standalone',
  }).sourceKind;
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
  return evalMacOps<{ sourceKind: MacRemoteStreamSourceKind }>({
    op: 'target-source-kind',
    ...facts,
  }).sourceKind;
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
  const { sourceKind } = evalMacOps<{ sourceKind: MacRemoteStreamSourceKind }>({
    op: 'stage-effective-source-kind',
    explicit: input.explicitSourceKind ?? null,
    preferBrowserTarget: Boolean(input.preferBrowserTarget),
    dedicatedStreamMode: input.dedicatedStreamMode ?? null,
    preferSharedGroupRestore: Boolean(input.preferSharedGroupRestore),
    hasSourcePersistKey: Boolean(input.hasSourcePersistKey),
  });
  return sourceKind;
}

function toWireBindMode(mode: MacBindPaneHostMode): string {
  return mode.replace(':', '-');
}

export function normalizeBindPaneHostMode(
  mode: MacBindPaneHostMode,
): 'tui' | MacRemoteStreamSourceKind {
  return evalMacOps<{ mode: 'tui' | MacRemoteStreamSourceKind }>({
    op: 'normalize-bind-mode',
    mode: toWireBindMode(mode),
  }).mode;
}

export { MAC_STREAM_SOURCE_BEHAVIOR_RULES, MAC_LEGACY_STREAM_SOURCE_RULES, MAC_TARGET_SOURCE_KIND_RULES, MAC_STAGE_EFFECTIVE_SOURCE_KIND_RULES };
