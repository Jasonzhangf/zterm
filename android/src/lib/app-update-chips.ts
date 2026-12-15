import {
  bindTypedChips,
  chip,
  decideRow,
  type AppUpdateOtaState,
  type CompositeChip,
} from '@zterm/shared';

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

// @table:decisions module=app_update_chips object=AppUpdateOtaStateProjection
export const APP_UPDATE_OTA_STATE_TABLE: readonly AppUpdateOtaStateProjectionRow[] =
  Object.freeze([
    {
      installing: true,
      checking: undefined,
      isIdleStageWithAvailableManifest: undefined,
      source: 'active-installing',
      forcedState: 'DOWNLOADING',
    },
    {
      installing: false,
      checking: true,
      isIdleStageWithAvailableManifest: undefined,
      source: 'active-checking',
      forcedState: 'CHECKING',
    },
    {
      installing: false,
      checking: false,
      isIdleStageWithAvailableManifest: true,
      source: 'idle-available-manifest',
      forcedState: 'UPDATE_AVAILABLE',
    },
    {
      installing: false,
      checking: false,
      isIdleStageWithAvailableManifest: false,
      source: 'stage-mapped',
      forcedState: null,
    },
  ]);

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
> = bindTypedChips(
  'app_update.ota_state_resolve.chips',
  'app_update_ota_runtime_flags',
  'app_update_ota_state_projection',
  [
    chip<
      readonly AppUpdateOtaStateProjectionRow[],
      AppUpdateOtaStateHotInput,
      ClassifiedOtaStateFacts
    >(
      'classify_app_update_ota_runtime_flags',
      'app_update_ota_runtime_flags',
      'classified_ota_runtime_facts',
      'Pure',
      (_table, input) => ({
        installing: input.installing,
        checking: input.checking,
        isIdleStageWithAvailableManifest:
          input.stageOtaState === 'IDLE' && input.hasAvailableManifest,
        stageOtaState: input.stageOtaState,
      }),
    ),
    chip<
      readonly AppUpdateOtaStateProjectionRow[],
      ClassifiedOtaStateFacts,
      AppUpdateOtaStateOutput
    >(
      'decide_app_update_ota_state_projection',
      'classified_ota_runtime_facts',
      'app_update_ota_state_projection',
      'Pure',
      (table, facts) => {
        const row = decideRow(
          table,
          (candidate) =>
            candidate.installing === facts.installing
            && (
              candidate.checking === undefined
              || candidate.checking === facts.checking
            )
            && (
              candidate.isIdleStageWithAvailableManifest === undefined
              || candidate.isIdleStageWithAvailableManifest
                === facts.isIdleStageWithAvailableManifest
            ),
        );
        return {
          source: row.source,
          otaState: row.forcedState ?? facts.stageOtaState,
        };
      },
    ),
  ],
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

// @table:decisions module=app_update_chips object=AppUpdateCandidatePriorityPolicy
export const APP_UPDATE_CANDIDATE_PRIORITY_TABLE: readonly AppUpdateCandidatePriorityRow[] =
  Object.freeze([
    {
      urlValid: false,
      isTailscaleNetwork: undefined,
      isPrivateLanOrLoopback: undefined,
      isRelayInjected: undefined,
      networkClass: 'fallback-unparsed',
      rank: 3,
    },
    {
      urlValid: true,
      isTailscaleNetwork: true,
      isPrivateLanOrLoopback: undefined,
      isRelayInjected: undefined,
      networkClass: 'tailscale-priority',
      rank: 1,
    },
    {
      urlValid: true,
      isTailscaleNetwork: false,
      isPrivateLanOrLoopback: true,
      isRelayInjected: undefined,
      networkClass: 'lan-direct-priority',
      rank: 0,
    },
    {
      urlValid: true,
      isTailscaleNetwork: false,
      isPrivateLanOrLoopback: false,
      isRelayInjected: true,
      networkClass: 'relay-injected-priority',
      rank: 2,
    },
    {
      urlValid: true,
      isTailscaleNetwork: false,
      isPrivateLanOrLoopback: false,
      isRelayInjected: false,
      networkClass: 'public-remote-priority',
      rank: 3,
    },
  ]);

function isTailscaleHostname(hostname: string): boolean {
  const host = hostname.trim().toLowerCase();
  if (host.endsWith('.ts.net') || host.includes('tailnet')) {
    return true;
  }
  const parts = host.split('.').map((part) => Number.parseInt(part, 10));
  return (
    parts.length === 4
    && parts.every((part) => Number.isFinite(part) && part >= 0 && part <= 255)
    && parts[0] === 100
    && parts[1] >= 64
    && parts[1] <= 127
  );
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
> = bindTypedChips(
  'app_update.candidate_priority.chips',
  'manifest_candidate_identity',
  'manifest_candidate_priority',
  [
    chip<
      readonly AppUpdateCandidatePriorityRow[],
      AppUpdateCandidatePriorityHotInput,
      ClassifiedCandidateNetworkFacts
    >(
      'parse_candidate_url_network_facts',
      'manifest_candidate_identity',
      'classified_candidate_network_facts',
      'Pure',
      (_table, input) => {
        try {
          const hostname = new URL(input.manifestUrl).hostname.toLowerCase();
          const isTailscaleNetwork = isTailscaleHostname(hostname);
          const isPrivateLanOrLoopback =
            hostname === 'localhost'
            || hostname === '127.0.0.1'
            || hostname.startsWith('192.168.')
            || hostname.startsWith('10.')
            || hostname.startsWith('172.');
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
    ),
    chip<
      readonly AppUpdateCandidatePriorityRow[],
      ClassifiedCandidateNetworkFacts,
      AppUpdateCandidatePriorityOutput
    >(
      'decide_candidate_priority_rank',
      'classified_candidate_network_facts',
      'manifest_candidate_priority',
      'Pure',
      (table, facts) => {
        const row = decideRow(
          table,
          (candidate) =>
            candidate.urlValid === facts.urlValid
            && (
              candidate.isTailscaleNetwork === undefined
              || candidate.isTailscaleNetwork === facts.isTailscaleNetwork
            )
            && (
              candidate.isPrivateLanOrLoopback === undefined
              || candidate.isPrivateLanOrLoopback === facts.isPrivateLanOrLoopback
            )
            && (
              candidate.isRelayInjected === undefined
              || candidate.isRelayInjected === facts.isRelayInjected
            ),
        );
        return {
          networkClass: row.networkClass,
          rank: row.rank,
        };
      },
    ),
  ],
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

// @table:decisions module=app_update_chips object=AppUpdateRouteManifestResolution
export const APP_UPDATE_ROUTE_MANIFEST_TABLE: readonly AppUpdateRouteManifestRow[] =
  Object.freeze([
    {
      hasPinnedUserUrl: true,
      hasActiveRoute: undefined,
      isServerConnectedWithTailscale: undefined,
      hasCandidates: undefined,
      isRtcRelayRoute: undefined,
      hasExactEndpointMatch: undefined,
      isTailscaleRoute: undefined,
      source: 'persisted-pinned-url',
    },
    {
      hasPinnedUserUrl: false,
      hasActiveRoute: false,
      isServerConnectedWithTailscale: true,
      hasCandidates: undefined,
      isRtcRelayRoute: undefined,
      hasExactEndpointMatch: undefined,
      isTailscaleRoute: undefined,
      source: 'server-connected-tailscale-url',
    },
    {
      hasPinnedUserUrl: false,
      hasActiveRoute: false,
      isServerConnectedWithTailscale: false,
      hasCandidates: undefined,
      isRtcRelayRoute: undefined,
      hasExactEndpointMatch: undefined,
      isTailscaleRoute: undefined,
      source: 'persisted-fallback-url',
    },
    {
      hasPinnedUserUrl: false,
      hasActiveRoute: true,
      isServerConnectedWithTailscale: undefined,
      hasCandidates: false,
      isRtcRelayRoute: undefined,
      hasExactEndpointMatch: undefined,
      isTailscaleRoute: undefined,
      source: 'empty-no-candidates-for-route',
    },
    {
      hasPinnedUserUrl: false,
      hasActiveRoute: true,
      isServerConnectedWithTailscale: undefined,
      hasCandidates: true,
      isRtcRelayRoute: true,
      hasExactEndpointMatch: undefined,
      isTailscaleRoute: undefined,
      source: 'rtc-relay-candidate-url',
    },
    {
      hasPinnedUserUrl: false,
      hasActiveRoute: true,
      isServerConnectedWithTailscale: undefined,
      hasCandidates: true,
      isRtcRelayRoute: false,
      hasExactEndpointMatch: true,
      isTailscaleRoute: undefined,
      source: 'exact-endpoint-candidate-url',
    },
    {
      hasPinnedUserUrl: false,
      hasActiveRoute: true,
      isServerConnectedWithTailscale: undefined,
      hasCandidates: true,
      isRtcRelayRoute: false,
      hasExactEndpointMatch: false,
      isTailscaleRoute: true,
      source: 'tailscale-route-candidate-url',
    },
    {
      hasPinnedUserUrl: false,
      hasActiveRoute: true,
      isServerConnectedWithTailscale: undefined,
      hasCandidates: true,
      isRtcRelayRoute: false,
      hasExactEndpointMatch: false,
      isTailscaleRoute: false,
      source: 'empty-unmatched-route',
    },
  ]);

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
  readonly isServerConnectedWithTailscale: boolean;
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
> = bindTypedChips(
  'app_update.route_manifest_url.chips',
  'route_manifest_resolution_facts',
  'route_manifest_resolution_plan',
  [
    chip<
      readonly AppUpdateRouteManifestRow[],
      AppUpdateRouteManifestHotInput,
      ClassifiedRouteManifestFacts
    >(
      'classify_route_manifest_resolution_facts',
      'route_manifest_resolution_facts',
      'classified_route_manifest_facts',
      'Pure',
      (_table, input) => ({
        input,
        hasPinnedUserUrl:
          input.persistedUrl.length > 0
          && (
            input.manifestSource === 'user-saved'
            || input.manifestSource === 'manual-override'
            || input.explicitlySelected
          ),
        isServerConnectedWithTailscale:
          input.manifestSource === 'server-connected'
          && input.tailscaleCandidateUrl.length > 0,
        isRtcRelayRoute: input.routeResolvedPath === 'rtc-relay',
        hasExactEndpointMatch: input.exactEndpointCandidateUrl.length > 0,
        isTailscaleRoute: input.routeResolvedPath === 'tailscale',
      }),
    ),
    chip<
      readonly AppUpdateRouteManifestRow[],
      ClassifiedRouteManifestFacts,
      AppUpdateRouteManifestOutput
    >(
      'decide_route_manifest_resolution_plan',
      'classified_route_manifest_facts',
      'route_manifest_resolution_plan',
      'Pure',
      (table, facts) => {
        const row = decideRow(
          table,
          (candidate) =>
            candidate.hasPinnedUserUrl === facts.hasPinnedUserUrl
            && (
              candidate.hasActiveRoute === undefined
              || candidate.hasActiveRoute === facts.input.hasActiveRoute
            )
            && (
              candidate.isServerConnectedWithTailscale === undefined
              || candidate.isServerConnectedWithTailscale
                === facts.isServerConnectedWithTailscale
            )
            && (
              candidate.hasCandidates === undefined
              || candidate.hasCandidates === facts.input.hasCandidates
            )
            && (
              candidate.isRtcRelayRoute === undefined
              || candidate.isRtcRelayRoute === facts.isRtcRelayRoute
            )
            && (
              candidate.hasExactEndpointMatch === undefined
              || candidate.hasExactEndpointMatch === facts.hasExactEndpointMatch
            )
            && (
              candidate.isTailscaleRoute === undefined
              || candidate.isTailscaleRoute === facts.isTailscaleRoute
            ),
        );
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
    ),
  ],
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

// @table:decisions module=app_update_chips object=AppUpdateCheckResultProjection
export const APP_UPDATE_CHECK_PROJECTION_TABLE: readonly AppUpdateCheckProjectionRow[] =
  Object.freeze([
    {
      updateAvailable: false,
      isUnsuppressed: undefined,
      manualCheck: undefined,
      availableDisposition: 'clear-available-manifest',
    },
    {
      updateAvailable: true,
      isUnsuppressed: true,
      manualCheck: undefined,
      availableDisposition: 'expose-resolved-manifest',
    },
    {
      updateAvailable: true,
      isUnsuppressed: false,
      manualCheck: true,
      availableDisposition: 'clear-available-manifest',
    },
    {
      updateAvailable: true,
      isUnsuppressed: false,
      manualCheck: false,
      availableDisposition: 'retain-previous-available-manifest',
    },
  ]);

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
> = bindTypedChips(
  'app_update.check_projection.chips',
  'manifest_check_evaluation_facts',
  'manifest_check_projection_plan',
  [
    chip<
      readonly AppUpdateCheckProjectionRow[],
      AppUpdateCheckProjectionHotInput,
      ClassifiedCheckProjectionFacts
    >(
      'classify_manifest_check_evaluation_facts',
      'manifest_check_evaluation_facts',
      'classified_manifest_check_facts',
      'Pure',
      (_table, input) => ({
        updateAvailable: input.manifestVersionCode > input.runtimeVersionCode,
        isUnsuppressed: input.suppressedReason === 'none',
        manualCheck: input.manualCheck,
        exposeRollbackToPrevious:
          typeof input.rollbackSourceVersionCode === 'number'
          && input.rollbackSourceVersionCode === input.runtimeVersionCode,
      }),
    ),
    chip<
      readonly AppUpdateCheckProjectionRow[],
      ClassifiedCheckProjectionFacts,
      AppUpdateCheckProjectionOutput
    >(
      'decide_manifest_check_projection_plan',
      'classified_manifest_check_facts',
      'manifest_check_projection_plan',
      'Pure',
      (table, facts) => {
        const row = decideRow(
          table,
          (candidate) =>
            candidate.updateAvailable === facts.updateAvailable
            && (
              candidate.isUnsuppressed === undefined
              || candidate.isUnsuppressed === facts.isUnsuppressed
            )
            && (
              candidate.manualCheck === undefined
              || candidate.manualCheck === facts.manualCheck
            ),
        );
        return {
          updateAvailable: facts.updateAvailable,
          availableDisposition: row.availableDisposition,
          exposeRollbackToPrevious: facts.exposeRollbackToPrevious,
        };
      },
    ),
  ],
);
