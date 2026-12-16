import { bindTypedChips, chip, type CompositeChip } from '../fsm/chips';
import { decideRow } from '../fsm/table-engine';

// ---------------------------------------------------------------------------
// 1. Bridge Server Name Normalization Policy
//    Chip Spec §2.1 Cold Slot = readonly BridgeServerNameNormalizeRow[]
// ---------------------------------------------------------------------------

export type BridgeServerNameSource =
  | 'stable-daemon-name'
  | 'explicit-name'
  | 'target-host'
  | 'fallback-server';

export interface BridgeServerNameNormalizeRow {
  readonly hasStableDaemonName: boolean;
  readonly hasExplicitName: boolean;
  readonly isExplicitEndpointLike: boolean | undefined;
  readonly hasTargetHost: boolean | undefined;
  readonly source: BridgeServerNameSource;
}

// @table:decisions module=bridge_settings_chips object=BridgeServerNameNormalizationPolicy
export const BRIDGE_SERVER_NAME_NORMALIZE_TABLE: readonly BridgeServerNameNormalizeRow[] =
  Object.freeze([
    {
      hasStableDaemonName: true,
      hasExplicitName: false,
      isExplicitEndpointLike: false,
      hasTargetHost: undefined,
      source: 'stable-daemon-name',
    },
    {
      hasStableDaemonName: true,
      hasExplicitName: true,
      isExplicitEndpointLike: true,
      hasTargetHost: undefined,
      source: 'stable-daemon-name',
    },
    {
      hasStableDaemonName: true,
      hasExplicitName: true,
      isExplicitEndpointLike: false,
      hasTargetHost: undefined,
      source: 'explicit-name',
    },
    {
      hasStableDaemonName: false,
      hasExplicitName: true,
      isExplicitEndpointLike: undefined,
      hasTargetHost: undefined,
      source: 'explicit-name',
    },
    {
      hasStableDaemonName: false,
      hasExplicitName: false,
      isExplicitEndpointLike: false,
      hasTargetHost: true,
      source: 'target-host',
    },
    {
      hasStableDaemonName: false,
      hasExplicitName: false,
      isExplicitEndpointLike: false,
      hasTargetHost: false,
      source: 'fallback-server',
    },
  ]);

export interface BridgeServerNameNormalizeHotInput {
  readonly name: string;
  readonly targetHost: string;
  readonly daemonName?: string;
}

interface ClassifiedBridgeServerNameFacts {
  readonly explicitName: string;
  readonly stableDaemonName: string;
  readonly trimmedTargetHost: string;
  readonly hasStableDaemonName: boolean;
  readonly hasExplicitName: boolean;
  readonly isExplicitEndpointLike: boolean;
  readonly hasTargetHost: boolean;
}

export interface BridgeServerNameNormalizeOutput {
  readonly source: BridgeServerNameSource;
  readonly normalizedName: string;
}

function classifyEndpointLikeServerName(name: string, targetHost: string): boolean {
  const normalizedName = name.trim().toLowerCase();
  const normalizedHost = targetHost.trim().toLowerCase();
  return (
    normalizedName === normalizedHost
    || normalizedName === normalizedHost.replace(/^\[|\]$/g, '')
    || /^\[?[0-9a-f:.]+\]?(:\d+)?$/i.test(normalizedName)
  );
}

export const BRIDGE_SERVER_NAME_NORMALIZE_CHIPS: CompositeChip<
  readonly BridgeServerNameNormalizeRow[],
  BridgeServerNameNormalizeHotInput,
  BridgeServerNameNormalizeOutput
> = bindTypedChips(
  'bridge_settings.server_name_normalize.chips',
  'bridge_server_name_facts',
  'bridge_server_name_plan',
  [
    chip<
      readonly BridgeServerNameNormalizeRow[],
      BridgeServerNameNormalizeHotInput,
      ClassifiedBridgeServerNameFacts
    >(
      'classify_bridge_server_name_facts',
      'bridge_server_name_facts',
      'classified_bridge_server_name_facts',
      'Pure',
      (_table, input) => {
        const explicitName = input.name.trim();
        const stableDaemonName = input.daemonName?.trim() || '';
        const trimmedTargetHost = input.targetHost.trim();
        const hasExplicitName = explicitName.length > 0;
        return {
          explicitName,
          stableDaemonName,
          trimmedTargetHost,
          hasStableDaemonName: stableDaemonName.length > 0,
          hasExplicitName,
          isExplicitEndpointLike:
            hasExplicitName
            && classifyEndpointLikeServerName(explicitName, trimmedTargetHost),
          hasTargetHost: trimmedTargetHost.length > 0,
        };
      },
    ),
    chip<
      readonly BridgeServerNameNormalizeRow[],
      ClassifiedBridgeServerNameFacts,
      BridgeServerNameNormalizeOutput
    >(
      'decide_bridge_server_name_source',
      'classified_bridge_server_name_facts',
      'bridge_server_name_plan',
      'Pure',
      (table, facts) => {
        const row = decideRow(
          table,
          (candidate) =>
            candidate.hasStableDaemonName === facts.hasStableDaemonName
            && candidate.hasExplicitName === facts.hasExplicitName
            && (
              candidate.isExplicitEndpointLike === undefined
              || candidate.isExplicitEndpointLike
                === facts.isExplicitEndpointLike
            )
            && (
              candidate.hasTargetHost === undefined
              || candidate.hasTargetHost === facts.hasTargetHost
            ),
        );
        const normalizedName =
          row.source === 'stable-daemon-name'
            ? facts.stableDaemonName
            : row.source === 'explicit-name'
              ? facts.explicitName
              : row.source === 'target-host'
                ? facts.trimmedTargetHost
                : 'Server';
        return {
          source: row.source,
          normalizedName,
        };
      },
    ),
  ],
);

// ---------------------------------------------------------------------------
// 2. Bridge Server Canonicality Score & Deduplication Policy
//    Chip Spec §2.1 Cold Slot = readonly BridgeServerCanonicalScoreRow[]
// ---------------------------------------------------------------------------

export interface BridgeServerCanonicalScoreRow {
  readonly hasRelayDeviceId: boolean;
  readonly hostIdMatchesDeviceId: boolean;
  readonly nameMatchesDeviceName: boolean;
  readonly score: number;
}

// @table:decisions module=bridge_settings_chips object=BridgeServerCanonicalityPolicy
export const BRIDGE_SERVER_CANONICAL_SCORE_TABLE: readonly BridgeServerCanonicalScoreRow[] =
  Object.freeze([
    {
      hasRelayDeviceId: true,
      hostIdMatchesDeviceId: true,
      nameMatchesDeviceName: true,
      score: 4,
    },
    {
      hasRelayDeviceId: true,
      hostIdMatchesDeviceId: true,
      nameMatchesDeviceName: false,
      score: 3,
    },
    {
      hasRelayDeviceId: true,
      hostIdMatchesDeviceId: false,
      nameMatchesDeviceName: true,
      score: 2,
    },
    {
      hasRelayDeviceId: true,
      hostIdMatchesDeviceId: false,
      nameMatchesDeviceName: false,
      score: 1,
    },
    {
      hasRelayDeviceId: false,
      hostIdMatchesDeviceId: false,
      nameMatchesDeviceName: true,
      score: 1,
    },
    {
      hasRelayDeviceId: false,
      hostIdMatchesDeviceId: false,
      nameMatchesDeviceName: false,
      score: 0,
    },
  ]);

export interface BridgeServerCanonicalScoreHotInput {
  readonly serverName: string;
  readonly relayHostId?: string;
  readonly relayDeviceId?: string;
  readonly relayDeviceName?: string;
  readonly existingScore: number | null;
}

interface ClassifiedBridgeServerCanonicalFacts {
  readonly hasRelayDeviceId: boolean;
  readonly hostIdMatchesDeviceId: boolean;
  readonly nameMatchesDeviceName: boolean;
  readonly existingScore: number | null;
}

export interface BridgeServerCanonicalScoreOutput {
  readonly score: number;
  readonly shouldStoreCandidate: boolean;
}

export const BRIDGE_SERVER_CANONICAL_SCORE_CHIPS: CompositeChip<
  readonly BridgeServerCanonicalScoreRow[],
  BridgeServerCanonicalScoreHotInput,
  BridgeServerCanonicalScoreOutput
> = bindTypedChips(
  'bridge_settings.server_canonical_score.chips',
  'bridge_server_canonical_facts',
  'bridge_server_canonical_plan',
  [
    chip<
      readonly BridgeServerCanonicalScoreRow[],
      BridgeServerCanonicalScoreHotInput,
      ClassifiedBridgeServerCanonicalFacts
    >(
      'classify_bridge_server_canonical_facts',
      'bridge_server_canonical_facts',
      'classified_bridge_server_canonical_facts',
      'Pure',
      (_table, input) => {
        const relayDeviceId = input.relayDeviceId?.trim() || '';
        const relayHostId = input.relayHostId?.trim() || '';
        const stableName = input.relayDeviceName?.trim() || '';
        const hasRelayDeviceId = relayDeviceId.length > 0;
        return {
          hasRelayDeviceId,
          hostIdMatchesDeviceId:
            hasRelayDeviceId && relayHostId === relayDeviceId,
          nameMatchesDeviceName:
            stableName.length > 0 && input.serverName.trim() === stableName,
          existingScore: input.existingScore,
        };
      },
    ),
    chip<
      readonly BridgeServerCanonicalScoreRow[],
      ClassifiedBridgeServerCanonicalFacts,
      BridgeServerCanonicalScoreOutput
    >(
      'decide_bridge_server_canonical_score',
      'classified_bridge_server_canonical_facts',
      'bridge_server_canonical_plan',
      'Pure',
      (table, facts) => {
        const row = decideRow(
          table,
          (candidate) =>
            candidate.hasRelayDeviceId === facts.hasRelayDeviceId
            && candidate.hostIdMatchesDeviceId === facts.hostIdMatchesDeviceId
            && candidate.nameMatchesDeviceName === facts.nameMatchesDeviceName,
        );
        return {
          score: row.score,
          shouldStoreCandidate:
            facts.existingScore === null || row.score > facts.existingScore,
        };
      },
    ),
  ],
);

// ---------------------------------------------------------------------------
// 3. Bridge Session Drawer Filter Mode Migration Policy
//    Chip Spec §2.1 Cold Slot = readonly BridgeDrawerFilterModeRow[]
// ---------------------------------------------------------------------------

export type BridgeDrawerResolvedFilterMode =
  | 'all'
  | 'only-master'
  | 'hide-worker';

export type BridgeDrawerModeToken =
  | 'all'
  | 'only-master'
  | 'hide-worker'
  | 'hide-subagent'
  | 'unknown';

export interface BridgeDrawerFilterModeRow {
  readonly isObjectValue: boolean;
  readonly modeToken: BridgeDrawerModeToken | undefined;
  readonly includeFilter: boolean;
  readonly resolvedMode: BridgeDrawerResolvedFilterMode;
}

// @table:decisions module=bridge_settings_chips object=BridgeSessionDrawerFilterModePolicy
export const BRIDGE_DRAWER_FILTER_MODE_TABLE: readonly BridgeDrawerFilterModeRow[] =
  Object.freeze([
    {
      isObjectValue: false,
      modeToken: undefined,
      includeFilter: false,
      resolvedMode: 'all',
    },
    {
      isObjectValue: true,
      modeToken: 'only-master',
      includeFilter: true,
      resolvedMode: 'only-master',
    },
    {
      isObjectValue: true,
      modeToken: 'hide-worker',
      includeFilter: true,
      resolvedMode: 'hide-worker',
    },
    {
      isObjectValue: true,
      modeToken: 'hide-subagent',
      includeFilter: true,
      resolvedMode: 'hide-worker',
    },
    {
      isObjectValue: true,
      modeToken: 'all',
      includeFilter: true,
      resolvedMode: 'all',
    },
    {
      isObjectValue: true,
      modeToken: 'unknown',
      includeFilter: true,
      resolvedMode: 'all',
    },
  ]);

export interface BridgeDrawerFilterModeHotInput {
  readonly isObjectValue: boolean;
  readonly rawMode?: string;
}

interface ClassifiedBridgeDrawerFilterModeFacts {
  readonly isObjectValue: boolean;
  readonly modeToken: BridgeDrawerModeToken;
}

export interface BridgeDrawerFilterModeOutput {
  readonly includeFilter: boolean;
  readonly resolvedMode: BridgeDrawerResolvedFilterMode;
}

export const BRIDGE_DRAWER_FILTER_MODE_CHIPS: CompositeChip<
  readonly BridgeDrawerFilterModeRow[],
  BridgeDrawerFilterModeHotInput,
  BridgeDrawerFilterModeOutput
> = bindTypedChips(
  'bridge_settings.drawer_filter_mode.chips',
  'bridge_drawer_filter_mode_facts',
  'bridge_drawer_filter_mode_plan',
  [
    chip<
      readonly BridgeDrawerFilterModeRow[],
      BridgeDrawerFilterModeHotInput,
      ClassifiedBridgeDrawerFilterModeFacts
    >(
      'classify_bridge_drawer_filter_mode_facts',
      'bridge_drawer_filter_mode_facts',
      'classified_bridge_drawer_filter_mode_facts',
      'Pure',
      (_table, input) => {
        const modeToken: BridgeDrawerModeToken =
          input.rawMode === 'only-master'
          || input.rawMode === 'hide-worker'
          || input.rawMode === 'hide-subagent'
          || input.rawMode === 'all'
            ? input.rawMode
            : 'unknown';
        return {
          isObjectValue: input.isObjectValue,
          modeToken,
        };
      },
    ),
    chip<
      readonly BridgeDrawerFilterModeRow[],
      ClassifiedBridgeDrawerFilterModeFacts,
      BridgeDrawerFilterModeOutput
    >(
      'decide_bridge_drawer_filter_mode',
      'classified_bridge_drawer_filter_mode_facts',
      'bridge_drawer_filter_mode_plan',
      'Pure',
      (table, facts) => {
        const row = decideRow(
          table,
          (candidate) =>
            candidate.isObjectValue === facts.isObjectValue
            && (
              candidate.modeToken === undefined
              || candidate.modeToken === facts.modeToken
            ),
        );
        return {
          includeFilter: row.includeFilter,
          resolvedMode: row.resolvedMode,
        };
      },
    ),
  ],
);

// ---------------------------------------------------------------------------
// 4. Bridge Default Server ID Resolution Policy
//    Chip Spec §2.1 Cold Slot = readonly BridgeDefaultServerResolveRow[]
// ---------------------------------------------------------------------------

export type BridgeDefaultServerResolutionSource =
  | 'canonical-alias'
  | 'direct-id'
  | 'unique-legacy-endpoint'
  | 'active-target-endpoint'
  | 'none';

export interface BridgeDefaultServerResolveRow {
  readonly hasRawDefaultId: boolean;
  readonly hasMatchingAliasId: boolean | undefined;
  readonly hasMatchingDirectId: boolean | undefined;
  readonly hasUniqueLegacyEndpointMatch: boolean | undefined;
  readonly hasMatchingActiveEndpointId: boolean | undefined;
  readonly source: BridgeDefaultServerResolutionSource;
}

// @table:decisions module=bridge_settings_chips object=BridgeDefaultServerResolutionPolicy
export const BRIDGE_DEFAULT_SERVER_RESOLVE_TABLE: readonly BridgeDefaultServerResolveRow[] =
  Object.freeze([
    {
      hasRawDefaultId: true,
      hasMatchingAliasId: true,
      hasMatchingDirectId: undefined,
      hasUniqueLegacyEndpointMatch: undefined,
      hasMatchingActiveEndpointId: undefined,
      source: 'canonical-alias',
    },
    {
      hasRawDefaultId: true,
      hasMatchingAliasId: false,
      hasMatchingDirectId: true,
      hasUniqueLegacyEndpointMatch: undefined,
      hasMatchingActiveEndpointId: undefined,
      source: 'direct-id',
    },
    {
      hasRawDefaultId: true,
      hasMatchingAliasId: false,
      hasMatchingDirectId: false,
      hasUniqueLegacyEndpointMatch: true,
      hasMatchingActiveEndpointId: undefined,
      source: 'unique-legacy-endpoint',
    },
    {
      hasRawDefaultId: true,
      hasMatchingAliasId: false,
      hasMatchingDirectId: false,
      hasUniqueLegacyEndpointMatch: false,
      hasMatchingActiveEndpointId: true,
      source: 'active-target-endpoint',
    },
    {
      hasRawDefaultId: true,
      hasMatchingAliasId: false,
      hasMatchingDirectId: false,
      hasUniqueLegacyEndpointMatch: false,
      hasMatchingActiveEndpointId: false,
      source: 'none',
    },
    {
      hasRawDefaultId: false,
      hasMatchingAliasId: undefined,
      hasMatchingDirectId: undefined,
      hasUniqueLegacyEndpointMatch: undefined,
      hasMatchingActiveEndpointId: true,
      source: 'active-target-endpoint',
    },
    {
      hasRawDefaultId: false,
      hasMatchingAliasId: undefined,
      hasMatchingDirectId: undefined,
      hasUniqueLegacyEndpointMatch: undefined,
      hasMatchingActiveEndpointId: false,
      source: 'none',
    },
  ]);

export interface BridgeDefaultServerResolveHotInput {
  readonly rawDefaultServerId?: string;
  readonly aliasServerId?: string;
  readonly aliasPresentInMerged: boolean;
  readonly directPresentInMerged: boolean;
  readonly legacyEndpointMatchCount: number;
  readonly firstLegacyMatchedServerId?: string;
  readonly activeEndpointServerId?: string;
}

interface ClassifiedBridgeDefaultServerResolveFacts {
  readonly rawDefaultId: string;
  readonly aliasServerId: string;
  readonly uniqueLegacyServerId: string;
  readonly activeEndpointServerId: string;
  readonly hasRawDefaultId: boolean;
  readonly hasMatchingAliasId: boolean;
  readonly hasMatchingDirectId: boolean;
  readonly hasUniqueLegacyEndpointMatch: boolean;
  readonly hasMatchingActiveEndpointId: boolean;
}

export interface BridgeDefaultServerResolveOutput {
  readonly source: BridgeDefaultServerResolutionSource;
  readonly defaultServerId: string | undefined;
}

export const BRIDGE_DEFAULT_SERVER_RESOLVE_CHIPS: CompositeChip<
  readonly BridgeDefaultServerResolveRow[],
  BridgeDefaultServerResolveHotInput,
  BridgeDefaultServerResolveOutput
> = bindTypedChips(
  'bridge_settings.default_server_resolve.chips',
  'bridge_default_server_resolve_facts',
  'bridge_default_server_resolve_plan',
  [
    chip<
      readonly BridgeDefaultServerResolveRow[],
      BridgeDefaultServerResolveHotInput,
      ClassifiedBridgeDefaultServerResolveFacts
    >(
      'classify_bridge_default_server_resolve_facts',
      'bridge_default_server_resolve_facts',
      'classified_bridge_default_server_resolve_facts',
      'Pure',
      (_table, input) => {
        const rawDefaultId = input.rawDefaultServerId?.trim() || '';
        const aliasServerId = input.aliasServerId?.trim() || '';
        const uniqueLegacyServerId =
          input.legacyEndpointMatchCount === 1
            ? input.firstLegacyMatchedServerId?.trim() || ''
            : '';
        const activeEndpointServerId = input.activeEndpointServerId?.trim() || '';
        const hasRawDefaultId = rawDefaultId.length > 0;
        return {
          rawDefaultId,
          aliasServerId,
          uniqueLegacyServerId,
          activeEndpointServerId,
          hasRawDefaultId,
          hasMatchingAliasId:
            hasRawDefaultId
            && aliasServerId.length > 0
            && input.aliasPresentInMerged,
          hasMatchingDirectId: hasRawDefaultId && input.directPresentInMerged,
          hasUniqueLegacyEndpointMatch:
            hasRawDefaultId && uniqueLegacyServerId.length > 0,
          hasMatchingActiveEndpointId: activeEndpointServerId.length > 0,
        };
      },
    ),
    chip<
      readonly BridgeDefaultServerResolveRow[],
      ClassifiedBridgeDefaultServerResolveFacts,
      BridgeDefaultServerResolveOutput
    >(
      'decide_bridge_default_server_id',
      'classified_bridge_default_server_resolve_facts',
      'bridge_default_server_resolve_plan',
      'Pure',
      (table, facts) => {
        const row = decideRow(
          table,
          (candidate) =>
            candidate.hasRawDefaultId === facts.hasRawDefaultId
            && (
              candidate.hasMatchingAliasId === undefined
              || candidate.hasMatchingAliasId === facts.hasMatchingAliasId
            )
            && (
              candidate.hasMatchingDirectId === undefined
              || candidate.hasMatchingDirectId === facts.hasMatchingDirectId
            )
            && (
              candidate.hasUniqueLegacyEndpointMatch === undefined
              || candidate.hasUniqueLegacyEndpointMatch
                === facts.hasUniqueLegacyEndpointMatch
            )
            && (
              candidate.hasMatchingActiveEndpointId === undefined
              || candidate.hasMatchingActiveEndpointId
                === facts.hasMatchingActiveEndpointId
            ),
        );
        const defaultServerId =
          row.source === 'canonical-alias'
            ? facts.aliasServerId || undefined
            : row.source === 'direct-id'
              ? facts.rawDefaultId || undefined
              : row.source === 'unique-legacy-endpoint'
                ? facts.uniqueLegacyServerId || undefined
                : row.source === 'active-target-endpoint'
                  ? facts.activeEndpointServerId || undefined
                  : undefined;
        return {
          source: row.source,
          defaultServerId,
        };
      },
    ),
  ],
);
