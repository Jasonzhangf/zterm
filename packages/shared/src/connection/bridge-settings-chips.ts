import { BRIDGE_SERVER_NAME_NORMALIZE_TABLE, BRIDGE_SERVER_CANONICAL_SCORE_TABLE, BRIDGE_DRAWER_FILTER_MODE_TABLE, BRIDGE_DEFAULT_SERVER_RESOLVE_TABLE } from './bridge-settings-chips.tables.generated';
// @policy-table
import { evalNetworkWasm } from '../remote-window/zterm-network-wasm';

interface WasmBridgePolicyChip<TTable, THotInput, TOutput> {
  run(table: TTable, input: THotInput): TOutput;
}

function runWasmBridgePolicy<TTable, THotInput, TOutput>(
  op: string,
  table: TTable,
  input: THotInput,
): TOutput {
  return evalNetworkWasm<{ table: TTable; input: THotInput }, TOutput>(op, { table, input });
}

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


export interface BridgeServerNameNormalizeHotInput {
  readonly name: string;
  readonly targetHost: string;
  readonly daemonName?: string;
}

export interface BridgeServerNameNormalizeOutput {
  readonly source: BridgeServerNameSource;
  readonly normalizedName: string;
}

export const BRIDGE_SERVER_NAME_NORMALIZE_CHIPS: WasmBridgePolicyChip<
  readonly BridgeServerNameNormalizeRow[],
  BridgeServerNameNormalizeHotInput,
  BridgeServerNameNormalizeOutput
> = {
  run(table, input) {
    return runWasmBridgePolicy<
      readonly BridgeServerNameNormalizeRow[],
      BridgeServerNameNormalizeHotInput,
      BridgeServerNameNormalizeOutput
    >('bridge_settings_server_name_normalize', table, input);
  },
};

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


export interface BridgeServerCanonicalScoreHotInput {
  readonly serverName: string;
  readonly relayHostId?: string;
  readonly relayDeviceId?: string;
  readonly relayDeviceName?: string;
  readonly existingScore: number | null;
}

export interface BridgeServerCanonicalScoreOutput {
  readonly score: number;
  readonly shouldStoreCandidate: boolean;
}

export const BRIDGE_SERVER_CANONICAL_SCORE_CHIPS: WasmBridgePolicyChip<
  readonly BridgeServerCanonicalScoreRow[],
  BridgeServerCanonicalScoreHotInput,
  BridgeServerCanonicalScoreOutput
> = {
  run(table, input) {
    return runWasmBridgePolicy<
      readonly BridgeServerCanonicalScoreRow[],
      BridgeServerCanonicalScoreHotInput,
      BridgeServerCanonicalScoreOutput
    >('bridge_settings_server_canonical_score', table, input);
  },
};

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


export interface BridgeDrawerFilterModeHotInput {
  readonly isObjectValue: boolean;
  readonly rawMode?: string;
}

export interface BridgeDrawerFilterModeOutput {
  readonly includeFilter: boolean;
  readonly resolvedMode: BridgeDrawerResolvedFilterMode;
}

export const BRIDGE_DRAWER_FILTER_MODE_CHIPS: WasmBridgePolicyChip<
  readonly BridgeDrawerFilterModeRow[],
  BridgeDrawerFilterModeHotInput,
  BridgeDrawerFilterModeOutput
> = {
  run(table, input) {
    return runWasmBridgePolicy<
      readonly BridgeDrawerFilterModeRow[],
      BridgeDrawerFilterModeHotInput,
      BridgeDrawerFilterModeOutput
    >('bridge_settings_drawer_filter_mode', table, input);
  },
};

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


export interface BridgeDefaultServerResolveHotInput {
  readonly rawDefaultServerId?: string;
  readonly aliasServerId?: string;
  readonly aliasPresentInMerged: boolean;
  readonly directPresentInMerged: boolean;
  readonly legacyEndpointMatchCount: number;
  readonly firstLegacyMatchedServerId?: string;
  readonly activeEndpointServerId?: string;
}

export interface BridgeDefaultServerResolveOutput {
  readonly source: BridgeDefaultServerResolutionSource;
  readonly defaultServerId: string | undefined;
}

export const BRIDGE_DEFAULT_SERVER_RESOLVE_CHIPS: WasmBridgePolicyChip<
  readonly BridgeDefaultServerResolveRow[],
  BridgeDefaultServerResolveHotInput,
  BridgeDefaultServerResolveOutput
> = {
  run(table, input) {
    const result = runWasmBridgePolicy<
      readonly BridgeDefaultServerResolveRow[],
      BridgeDefaultServerResolveHotInput,
      { source: BridgeDefaultServerResolutionSource; defaultServerId: string | null }
    >('bridge_settings_default_server_resolve', table, input);
    return {
      source: result.source,
      defaultServerId: result.defaultServerId ?? undefined,
    };
  },
};
export { BRIDGE_SERVER_NAME_NORMALIZE_TABLE, BRIDGE_SERVER_CANONICAL_SCORE_TABLE, BRIDGE_DRAWER_FILTER_MODE_TABLE, BRIDGE_DEFAULT_SERVER_RESOLVE_TABLE };
