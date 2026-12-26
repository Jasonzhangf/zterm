import { APP_UPDATE_OTA_STATE_TABLE, APP_UPDATE_CANDIDATE_PRIORITY_TABLE, APP_UPDATE_ROUTE_MANIFEST_TABLE, APP_UPDATE_CHECK_PROJECTION_TABLE } from './app-update-chips.tables.generated';
// @policy-table
import {
  isLoopbackEndpointHost,
  isPrivateLanIpv4EndpointHost,
  isTailscaleEndpointHost,
  type AppUpdateOtaState,
  type CompositeChip,
} from '@zterm/shared';
import { bindWasmDecisionChips } from '@zterm/shared/workspace/workspace-policy-wasm';

// ---------------------------------------------------------------------------
// 1. App Update OTA State Projection
//    Chip Spec §2.1 Cold Slot = readonly AppUpdateOtaStateProjectionRow[]
// ---------------------------------------------------------------------------

export type AppUpdateOtaStateSource =
  | 'active-installing'
  | 'active-checking'
  | 'idle-available-manifest'
  | 'stage-mapped';

export interface AppUpdateOtaStateProjectionRow {
  readonly installing: boolean;
  readonly checking: boolean | undefined;
  readonly isIdleStageWithAvailableManifest: boolean | undefined;
  readonly source: AppUpdateOtaStateSource;
  readonly forcedState: AppUpdateOtaState | null;
}


export interface AppUpdateOtaStateHotInput {
  readonly installing: boolean;
  readonly checking: boolean;
  readonly stageOtaState: AppUpdateOtaState;
  readonly hasAvailableManifest: boolean;
}

interface ClassifiedOtaStateFacts {
  readonly installing: boolean;
  readonly checking: boolean;
  readonly isIdleStageWithAvailableManifest: boolean;
  readonly stageOtaState: AppUpdateOtaState;
}

export interface AppUpdateOtaStateOutput {
  readonly source: AppUpdateOtaStateSource;
  readonly otaState: AppUpdateOtaState;
}

export const APP_UPDATE_OTA_STATE_RESOLVE_CHIPS: CompositeChip<
  readonly AppUpdateOtaStateProjectionRow[],
  AppUpdateOtaStateHotInput,
  AppUpdateOtaStateOutput
> = bindWasmDecisionChips<
  readonly AppUpdateOtaStateProjectionRow[],
  AppUpdateOtaStateHotInput,
  ClassifiedOtaStateFacts,
  AppUpdateOtaStateProjectionRow,
  AppUpdateOtaStateOutput
>(
  'app_update.ota_state_resolve.chips',
  'app_update_ota_runtime_flags',
  'app_update_ota_state_projection',
  (_table, input) => ({
    installing: input.installing,
    checking: input.checking,
    isIdleStageWithAvailableManifest:
      input.stageOtaState === 'IDLE' && input.hasAvailableManifest,
    stageOtaState: input.stageOtaState,
  }),
  (row, _table, facts) => ({
    source: row.source,
    otaState: row.forcedState ?? facts.stageOtaState,
  }),
);

// ---------------------------------------------------------------------------
// 2. App Update Candidate Priority Policy
//    Chip Spec §2.1 Cold Slot = readonly AppUpdateCandidatePriorityRow[]
// ---------------------------------------------------------------------------

export type AppUpdateCandidateNetworkClass =
  | 'lan-direct-priority'
  | 'tailscale-priority'
  | 'relay-injected-priority'
  | 'public-remote-priority'
  | 'fallback-unparsed';

export interface AppUpdateCandidatePriorityRow {
  readonly urlValid: boolean;
  readonly isTailscaleNetwork: boolean | undefined;
  readonly isPrivateLanOrLoopback: boolean | undefined;
  readonly isRelayInjected: boolean | undefined;
  readonly networkClass: AppUpdateCandidateNetworkClass;
  readonly rank: number;
}


export interface AppUpdateCandidatePriorityHotInput {
  readonly manifestUrl: string;
  readonly manifestSource: string;
}

interface ClassifiedCandidateNetworkFacts {
  readonly urlValid: boolean;
  readonly isTailscaleNetwork: boolean;
  readonly isPrivateLanOrLoopback: boolean;
  readonly isRelayInjected: boolean;
}

export interface AppUpdateCandidatePriorityOutput {
  readonly networkClass: AppUpdateCandidateNetworkClass;
  readonly rank: number;
}

export const APP_UPDATE_CANDIDATE_PRIORITY_CHIPS: CompositeChip<
  readonly AppUpdateCandidatePriorityRow[],
  AppUpdateCandidatePriorityHotInput,
  AppUpdateCandidatePriorityOutput
> = bindWasmDecisionChips<
  readonly AppUpdateCandidatePriorityRow[],
  AppUpdateCandidatePriorityHotInput,
  ClassifiedCandidateNetworkFacts,
  AppUpdateCandidatePriorityRow,
  AppUpdateCandidatePriorityOutput
>(
  'app_update.candidate_priority.chips',
  'manifest_candidate_identity',
  'manifest_candidate_priority',
  (_table, input) => {
    try {
      const hostname = new URL(input.manifestUrl).hostname.toLowerCase();
      const isTailscaleNetwork = isTailscaleEndpointHost(hostname);
      const isPrivateLanOrLoopback =
        isLoopbackEndpointHost(hostname)
        || isPrivateLanIpv4EndpointHost(hostname);
      return {
        urlValid: true,
        isTailscaleNetwork,
        isPrivateLanOrLoopback,
        isRelayInjected: input.manifestSource === 'relay-injected',
      };
    } catch {
      return {
        urlValid: false,
        isTailscaleNetwork: false,
        isPrivateLanOrLoopback: false,
        isRelayInjected: input.manifestSource === 'relay-injected',
      };
    }
  },
  (row) => ({
    networkClass: row.networkClass,
    rank: row.rank,
  }),
);

// ---------------------------------------------------------------------------
// 3. App Update Route-Aware Manifest URL Resolution
//    Chip Spec §2.1 Cold Slot = readonly AppUpdateRouteManifestRow[]
// ---------------------------------------------------------------------------

export type AppUpdateRouteManifestSource =
  | 'persisted-pinned-url'
  | 'server-connected-tailscale-url'
  | 'persisted-fallback-url'
  | 'empty-no-candidates-for-route'
  | 'rtc-relay-candidate-url'
  | 'exact-endpoint-candidate-url'
  | 'tailscale-route-candidate-url'
  | 'empty-unmatched-route';

export interface AppUpdateRouteManifestRow {
  readonly hasPinnedUserUrl: boolean;
  readonly hasActiveRoute: boolean | undefined;
  readonly isServerConnectedWithTailscale: boolean | undefined;
  readonly hasCandidates: boolean | undefined;
  readonly isRtcRelayRoute: boolean | undefined;
  readonly hasExactEndpointMatch: boolean | undefined;
  readonly isTailscaleRoute: boolean | undefined;
  readonly source: AppUpdateRouteManifestSource;
}


export interface AppUpdateRouteManifestHotInput {
  readonly persistedUrl: string;
  readonly manifestSource: string;
  readonly explicitlySelected: boolean;
  readonly hasActiveRoute: boolean;
  readonly routeResolvedPath?: string;
  readonly hasCandidates: boolean;
  readonly tailscaleCandidateUrl: string;
  readonly relayCandidateUrl: string;
  readonly exactEndpointCandidateUrl: string;
}

interface ClassifiedRouteManifestFacts {
  readonly input: AppUpdateRouteManifestHotInput;
  readonly hasPinnedUserUrl: boolean;
  readonly hasActiveRoute: boolean;
  readonly isServerConnectedWithTailscale: boolean;
  readonly hasCandidates: boolean;
  readonly isRtcRelayRoute: boolean;
  readonly hasExactEndpointMatch: boolean;
  readonly isTailscaleRoute: boolean;
}

export interface AppUpdateRouteManifestOutput {
  readonly source: AppUpdateRouteManifestSource;
  readonly resolvedUrl: string;
}

export const APP_UPDATE_ROUTE_MANIFEST_CHIPS: CompositeChip<
  readonly AppUpdateRouteManifestRow[],
  AppUpdateRouteManifestHotInput,
  AppUpdateRouteManifestOutput
> = bindWasmDecisionChips<
  readonly AppUpdateRouteManifestRow[],
  AppUpdateRouteManifestHotInput,
  ClassifiedRouteManifestFacts,
  AppUpdateRouteManifestRow,
  AppUpdateRouteManifestOutput
>(
  'app_update.route_manifest_url.chips',
  'route_manifest_resolution_facts',
  'route_manifest_resolution_plan',
  (_table, input) => ({
    input,
    hasPinnedUserUrl:
      input.persistedUrl.length > 0
      && (
        input.manifestSource === 'user-saved'
        || input.manifestSource === 'manual-override'
        || input.explicitlySelected
      ),
    hasActiveRoute: input.hasActiveRoute,
    isServerConnectedWithTailscale:
      input.manifestSource === 'server-connected'
      && input.tailscaleCandidateUrl.length > 0,
    hasCandidates: input.hasCandidates,
    isRtcRelayRoute: input.routeResolvedPath === 'rtc-relay',
    hasExactEndpointMatch: input.exactEndpointCandidateUrl.length > 0,
    isTailscaleRoute: input.routeResolvedPath === 'tailscale',
  }),
  (row, _table, facts) => {
    const urlBySource: Record<AppUpdateRouteManifestSource, string> = {
      'persisted-pinned-url': facts.input.persistedUrl,
      'server-connected-tailscale-url': facts.input.tailscaleCandidateUrl,
      'persisted-fallback-url': facts.input.persistedUrl,
      'empty-no-candidates-for-route': '',
      'rtc-relay-candidate-url': facts.input.relayCandidateUrl,
      'exact-endpoint-candidate-url': facts.input.exactEndpointCandidateUrl,
      'tailscale-route-candidate-url': facts.input.tailscaleCandidateUrl,
      'empty-unmatched-route': '',
    };
    return {
      source: row.source,
      resolvedUrl: urlBySource[row.source],
    };
  },
);

// ---------------------------------------------------------------------------
// 4. App Update Check Result Projection
//    Chip Spec §2.1 Cold Slot = readonly AppUpdateCheckProjectionRow[]
// ---------------------------------------------------------------------------

export type AppUpdateAvailableManifestDisposition =
  | 'expose-resolved-manifest'
  | 'clear-available-manifest'
  | 'retain-previous-available-manifest';

export interface AppUpdateCheckProjectionRow {
  readonly updateAvailable: boolean;
  readonly isUnsuppressed: boolean | undefined;
  readonly manualCheck: boolean | undefined;
  readonly availableDisposition: AppUpdateAvailableManifestDisposition;
}


export interface AppUpdateCheckProjectionHotInput {
  readonly manifestVersionCode: number;
  readonly runtimeVersionCode: number;
  readonly suppressedReason: string;
  readonly manualCheck: boolean;
  readonly rollbackSourceVersionCode?: number | null;
}

interface ClassifiedCheckProjectionFacts {
  readonly updateAvailable: boolean;
  readonly isUnsuppressed: boolean;
  readonly manualCheck: boolean;
  readonly exposeRollbackToPrevious: boolean;
}

export interface AppUpdateCheckProjectionOutput {
  readonly updateAvailable: boolean;
  readonly availableDisposition: AppUpdateAvailableManifestDisposition;
  readonly exposeRollbackToPrevious: boolean;
}

export const APP_UPDATE_CHECK_PROJECTION_CHIPS: CompositeChip<
  readonly AppUpdateCheckProjectionRow[],
  AppUpdateCheckProjectionHotInput,
  AppUpdateCheckProjectionOutput
> = bindWasmDecisionChips<
  readonly AppUpdateCheckProjectionRow[],
  AppUpdateCheckProjectionHotInput,
  ClassifiedCheckProjectionFacts,
  AppUpdateCheckProjectionRow,
  AppUpdateCheckProjectionOutput
>(
  'app_update.check_projection.chips',
  'manifest_check_evaluation_facts',
  'manifest_check_projection_plan',
  (_table, input) => ({
    updateAvailable: input.manifestVersionCode > input.runtimeVersionCode,
    isUnsuppressed: input.suppressedReason === 'none',
    manualCheck: input.manualCheck,
    exposeRollbackToPrevious:
      typeof input.rollbackSourceVersionCode === 'number'
      && input.rollbackSourceVersionCode === input.runtimeVersionCode,
  }),
  (row, _table, facts) => ({
    updateAvailable: facts.updateAvailable,
    availableDisposition: row.availableDisposition,
    exposeRollbackToPrevious: facts.exposeRollbackToPrevious,
  }),
);

export { APP_UPDATE_OTA_STATE_TABLE, APP_UPDATE_CANDIDATE_PRIORITY_TABLE, APP_UPDATE_ROUTE_MANIFEST_TABLE, APP_UPDATE_CHECK_PROJECTION_TABLE };
