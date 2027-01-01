import {
  APP_UPDATE_OTA_STATE_TABLE,
  APP_UPDATE_CANDIDATE_PRIORITY_TABLE,
  APP_UPDATE_ROUTE_MANIFEST_TABLE,
  APP_UPDATE_CHECK_PROJECTION_TABLE,
} from './app-update-chips.tables.generated';
// @policy-table
import {
  isLoopbackEndpointHost,
  isPrivateLanIpv4EndpointHost,
  isTailscaleEndpointHost,
  type AppUpdateOtaState,
  type CompositeChip,
} from '@zterm/shared';
import { evalV3ChipCold } from '@zterm/shared/chips/v3-chip-wasm';
import { decideWorkspaceExact } from '@zterm/shared/workspace/workspace-policy-wasm';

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

export interface AppUpdateOtaStateOutput {
  readonly source: AppUpdateOtaStateSource;
  readonly otaState: AppUpdateOtaState;
}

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

export interface AppUpdateCandidatePriorityOutput {
  readonly networkClass: AppUpdateCandidateNetworkClass;
  readonly rank: number;
}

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

export interface AppUpdateRouteManifestOutput {
  readonly source: AppUpdateRouteManifestSource;
  readonly resolvedUrl: string;
}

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

export interface AppUpdateCheckProjectionOutput {
  readonly updateAvailable: boolean;
  readonly availableDisposition: AppUpdateAvailableManifestDisposition;
  readonly exposeRollbackToPrevious: boolean;
}

function makeSwappableAppUpdateChip<TTable, TIn, TOut>(
  id: string,
  defaultTable: TTable,
  op: Parameters<typeof evalV3ChipCold>[0],
  mapReq: { (input: TIn): Record<string, unknown> },
  mapRes: { (res: Record<string, unknown>): TOut },
  runCustom: { (table: TTable, input: TIn): TOut },
): CompositeChip<TTable, TIn, TOut> {
  return Object.freeze({
    id,
    run(table: TTable, input: TIn): TOut {
      const dispatch: Record<'true' | 'false', TOut> = {
        get true() {
          return mapRes(evalV3ChipCold(op, mapReq(input)));
        },
        get false() {
          return runCustom(table, input);
        },
      };
      return dispatch[String(table === defaultTable) as 'true' | 'false'];
    },
  }) as unknown as CompositeChip<TTable, TIn, TOut>;
}

function classifyCandidateFacts(input: AppUpdateCandidatePriorityHotInput) {
  try {
    const hostname = new URL(input.manifestUrl).hostname.toLowerCase();
    return {
      urlValid: true,
      isTailscaleNetwork: isTailscaleEndpointHost(hostname),
      isPrivateLanOrLoopback:
        isLoopbackEndpointHost(hostname) || isPrivateLanIpv4EndpointHost(hostname),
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
}

function mapOtaStateReq(i: AppUpdateOtaStateHotInput) {
  return {
    stage_ota_state: i.stageOtaState,
    installing: i.installing,
    checking: i.checking,
    has_available_manifest: i.hasAvailableManifest,
  };
}

function mapOtaStateRes(r: Record<string, unknown>): AppUpdateOtaStateOutput {
  return { source: r.source as AppUpdateOtaStateSource, otaState: r.ota_state as AppUpdateOtaState };
}

function customOtaState(
  table: readonly AppUpdateOtaStateProjectionRow[],
  input: AppUpdateOtaStateHotInput,
): AppUpdateOtaStateOutput {
  const row = decideWorkspaceExact(table, {
    installing: input.installing,
    checking: input.checking,
    isIdleStageWithAvailableManifest:
      input.stageOtaState === 'IDLE' && input.hasAvailableManifest,
  });
  return { source: row.source, otaState: row.forcedState ?? input.stageOtaState };
}

function mapCandidateReq(i: AppUpdateCandidatePriorityHotInput) {
  return { manifest_url: i.manifestUrl, manifest_source: i.manifestSource };
}

function mapCandidateRes(r: Record<string, unknown>): AppUpdateCandidatePriorityOutput {
  return { networkClass: r.network_class as AppUpdateCandidateNetworkClass, rank: r.rank as number };
}

function customCandidate(
  table: readonly AppUpdateCandidatePriorityRow[],
  input: AppUpdateCandidatePriorityHotInput,
): AppUpdateCandidatePriorityOutput {
  const row = decideWorkspaceExact(table, classifyCandidateFacts(input));
  return { networkClass: row.networkClass, rank: row.rank };
}

function mapRouteReq(i: AppUpdateRouteManifestHotInput) {
  return {
    persisted_url: i.persistedUrl,
    manifest_source: i.manifestSource,
    route_resolved_path: i.routeResolvedPath ?? '',
    tailscale_candidate_url: i.tailscaleCandidateUrl,
    relay_candidate_url: i.relayCandidateUrl,
    exact_endpoint_candidate_url: i.exactEndpointCandidateUrl,
    explicitly_selected: i.explicitlySelected,
    has_active_route: i.hasActiveRoute,
    has_candidates: i.hasCandidates,
  };
}

function mapRouteRes(r: Record<string, unknown>): AppUpdateRouteManifestOutput {
  return { source: r.source as AppUpdateRouteManifestSource, resolvedUrl: r.resolved_url as string };
}

function customRoute(
  table: readonly AppUpdateRouteManifestRow[],
  input: AppUpdateRouteManifestHotInput,
): AppUpdateRouteManifestOutput {
  const row = decideWorkspaceExact(table, {
    hasPinnedUserUrl:
      input.persistedUrl.length > 0 &&
      (input.manifestSource === 'user-saved' ||
        input.manifestSource === 'manual-override' ||
        input.explicitlySelected),
    hasActiveRoute: input.hasActiveRoute,
    isServerConnectedWithTailscale:
      input.manifestSource === 'server-connected' &&
      input.tailscaleCandidateUrl.length > 0,
    hasCandidates: input.hasCandidates,
    isRtcRelayRoute: input.routeResolvedPath === 'rtc-relay',
    hasExactEndpointMatch: input.exactEndpointCandidateUrl.length > 0,
    isTailscaleRoute: input.routeResolvedPath === 'tailscale',
  });
  const urlBySource: Record<AppUpdateRouteManifestSource, string> = {
    'persisted-pinned-url': input.persistedUrl,
    'server-connected-tailscale-url': input.tailscaleCandidateUrl,
    'persisted-fallback-url': input.persistedUrl,
    'empty-no-candidates-for-route': '',
    'rtc-relay-candidate-url': input.relayCandidateUrl,
    'exact-endpoint-candidate-url': input.exactEndpointCandidateUrl,
    'tailscale-route-candidate-url': input.tailscaleCandidateUrl,
    'empty-unmatched-route': '',
  };
  return { source: row.source, resolvedUrl: urlBySource[row.source] };
}

function mapCheckReq(i: AppUpdateCheckProjectionHotInput) {
  return {
    suppressed_reason: i.suppressedReason,
    manifest_version_code: i.manifestVersionCode,
    runtime_version_code: i.runtimeVersionCode,
    rollback_source_version_code: i.rollbackSourceVersionCode ?? null,
    manual_check: i.manualCheck,
  };
}

function mapCheckRes(r: Record<string, unknown>): AppUpdateCheckProjectionOutput {
  return {
    updateAvailable: r.update_available as boolean,
    availableDisposition: r.available_disposition as AppUpdateAvailableManifestDisposition,
    exposeRollbackToPrevious: r.expose_rollback_to_previous as boolean,
  };
}

function customCheck(
  table: readonly AppUpdateCheckProjectionRow[],
  input: AppUpdateCheckProjectionHotInput,
): AppUpdateCheckProjectionOutput {
  const updateAvailable = input.manifestVersionCode > input.runtimeVersionCode;
  const row = decideWorkspaceExact(table, {
    updateAvailable,
    isUnsuppressed: input.suppressedReason === 'none',
    manualCheck: input.manualCheck,
  });
  return {
    updateAvailable,
    availableDisposition: row.availableDisposition,
    exposeRollbackToPrevious:
      typeof input.rollbackSourceVersionCode === 'number' &&
      input.rollbackSourceVersionCode === input.runtimeVersionCode,
  };
}

export const APP_UPDATE_OTA_STATE_RESOLVE_CHIPS = makeSwappableAppUpdateChip(
  'app_update.ota_state_resolve.chips',
  APP_UPDATE_OTA_STATE_TABLE,
  'app_update_ota_state_resolve',
  mapOtaStateReq,
  mapOtaStateRes,
  customOtaState,
);

export const APP_UPDATE_CANDIDATE_PRIORITY_CHIPS = makeSwappableAppUpdateChip(
  'app_update.candidate_priority.chips',
  APP_UPDATE_CANDIDATE_PRIORITY_TABLE,
  'app_update_candidate_priority',
  mapCandidateReq,
  mapCandidateRes,
  customCandidate,
);

export const APP_UPDATE_ROUTE_MANIFEST_CHIPS = makeSwappableAppUpdateChip(
  'app_update.route_manifest_url.chips',
  APP_UPDATE_ROUTE_MANIFEST_TABLE,
  'app_update_route_manifest',
  mapRouteReq,
  mapRouteRes,
  customRoute,
);

export const APP_UPDATE_CHECK_PROJECTION_CHIPS = makeSwappableAppUpdateChip(
  'app_update.check_projection.chips',
  APP_UPDATE_CHECK_PROJECTION_TABLE,
  'app_update_check_projection',
  mapCheckReq,
  mapCheckRes,
  customCheck,
);

export {
  APP_UPDATE_OTA_STATE_TABLE,
  APP_UPDATE_CANDIDATE_PRIORITY_TABLE,
  APP_UPDATE_ROUTE_MANIFEST_TABLE,
  APP_UPDATE_CHECK_PROJECTION_TABLE,
};
