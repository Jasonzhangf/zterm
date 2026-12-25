import { MAC_DIAG_SELF_TEST_PROBE_VERDICT_TABLE, MAC_DIAG_TARGET_IDENTITY_TABLE, MAC_DIAG_UPLOAD_ROUTE_TABLE, MAC_DIAG_STORE_FLUSH_AND_CACHE_TABLE } from './mac-network-diagnostics-chips.tables.generated';
// @policy-table


import { networkWasmChip } from '@zterm/shared';

// ---------------------------------------------------------------------------
// 1. Mac Network Self-Test Probe Verdict & Detail Mode Policy
//    Chip Spec §2.1 Cold Slot = readonly MacDiagSelfTestProbeVerdictRow[]
// ---------------------------------------------------------------------------

export type MacDiagSelfTestProbeKind =
  | 'relay-https'
  | 'webrtc-stun-ipv4'
  | 'webrtc-stun-ipv6'
  | 'webrtc-turn-relay';

export type MacDiagSelfTestDetailMode =
  | 'relay-missing-base-endpoint'
  | 'relay-fetch-error'
  | 'relay-http-ok'
  | 'relay-http-error'
  | 'stun-v4-gather-error'
  | 'stun-v4-srflx-ok'
  | 'stun-v4-missing-srflx'
  | 'stun-v6-udp-ok'
  | 'stun-v6-no-candidate'
  | 'turn-missing-ice-servers'
  | 'turn-gather-error'
  | 'turn-relay-allocated'
  | 'turn-allocate-timeout';

export interface MacDiagSelfTestProbeVerdictRow {
  readonly probeKind: MacDiagSelfTestProbeKind;
  readonly hasPrerequisiteConfig: boolean | undefined;
  readonly hasRuntimeError: boolean | undefined;
  readonly targetConfirmed: boolean | undefined;
  readonly ok: boolean;
  readonly includeRtt: boolean;
  readonly detailMode: MacDiagSelfTestDetailMode;
}


export interface MacDiagSelfTestProbeVerdictHotInput {
  readonly probeKind: MacDiagSelfTestProbeKind;
  readonly hasPrerequisiteConfig: boolean;
  readonly hasRuntimeError: boolean;
  readonly targetConfirmed: boolean;
}

export interface MacDiagSelfTestProbeVerdictOutput {
  readonly ok: boolean;
  readonly includeRtt: boolean;
  readonly detailMode: MacDiagSelfTestDetailMode;
}

export const MAC_DIAG_SELF_TEST_PROBE_VERDICT_CHIPS = networkWasmChip<readonly MacDiagSelfTestProbeVerdictRow[], MacDiagSelfTestProbeVerdictHotInput, MacDiagSelfTestProbeVerdictOutput>('mac_mac_network_diagnostics_self_test_verdict');;

// ---------------------------------------------------------------------------
// 2. Mac Four-Layer Diagnostics Target Daemon Host & Label Resolution Policy
//    Chip Spec §2.1 Cold Slot = readonly MacDiagTargetIdentityRow[]
// ---------------------------------------------------------------------------

export type MacDiagTargetIdentityMode = 'daemon-host-id' | 'target-label';

export type MacDiagTargetIdentitySource =
  | 'matched-daemon-host-id'
  | 'matched-relay-host-id'
  | 'raw-target-hostname'
  | 'none'
  | 'matched-server-name'
  | 'active-target-title'
  | 'daemon-base-endpoint'
  | 'relay-base-endpoint'
  | 'default-mac-client';

export interface MacDiagTargetIdentityRow {
  readonly mode: MacDiagTargetIdentityMode;
  readonly hasPrimaryMatch: boolean;
  readonly hasSecondaryMatch: boolean | undefined;
  readonly hasTertiaryMatch: boolean | undefined;
  readonly hasQuaternaryMatch: boolean | undefined;
  readonly source: MacDiagTargetIdentitySource;
}


export interface MacDiagTargetIdentityHotInput {
  readonly mode: MacDiagTargetIdentityMode;
  readonly hasMatchedServerDaemonHostId: boolean;
  readonly hasMatchedServerRelayHostId: boolean;
  readonly hasRawTargetHost: boolean;
  readonly isRawIpHost: boolean;
  readonly hasMatchedServerName: boolean;
  readonly hasNonDesktopActiveTargetTitle: boolean;
  readonly hasDaemonBaseEndpoint: boolean;
  readonly hasRelayBaseEndpoint: boolean;
}

interface ClassifiedMacDiagTargetIdentityFacts {
  readonly mode: MacDiagTargetIdentityMode;
  readonly hasPrimaryMatch: boolean;
  readonly hasSecondaryMatch: boolean;
  readonly hasTertiaryMatch: boolean;
  readonly hasQuaternaryMatch: boolean;
}

export const MAC_DIAG_TARGET_IDENTITY_CHIPS = networkWasmChip<readonly MacDiagTargetIdentityRow[], MacDiagTargetIdentityHotInput, MacDiagTargetIdentitySource>('mac_mac_network_diagnostics_target_identity');;

// ---------------------------------------------------------------------------
// 3. Mac Diagnostics Report Upload Endpoint & Auth Token Precedence Policy
//    Chip Spec §2.1 Cold Slot = readonly MacDiagUploadRouteRow[]
// ---------------------------------------------------------------------------

export type MacDiagUploadEndpointSource =
  | 'proven-report-endpoint'
  | 'first-daemon-candidate'
  | 'relay-base-endpoint'
  | 'empty';

export type MacDiagUploadAuthTokenOrder =
  | 'relay-token-then-target-token'
  | 'target-token-only';

export interface MacDiagUploadRouteRow {
  readonly hasProvenReportEndpoint: boolean;
  readonly hasDaemonCandidateEndpoint: boolean | undefined;
  readonly hasRelayBaseEndpoint: boolean | undefined;
  readonly selectedEndpointMatchesRelayBase: boolean | undefined;
  readonly endpointSource: MacDiagUploadEndpointSource;
  readonly authTokenOrder: MacDiagUploadAuthTokenOrder;
}


export interface MacDiagUploadRouteHotInput {
  readonly hasProvenReportEndpoint: boolean;
  readonly hasDaemonCandidateEndpoint: boolean;
  readonly hasRelayBaseEndpoint: boolean;
  readonly selectedEndpointMatchesRelayBase: boolean;
  readonly hasRelayWsEndpoint: boolean;
  readonly hasRelayAccessToken: boolean;
}

export interface MacDiagUploadRouteOutput {
  readonly endpointSource: MacDiagUploadEndpointSource;
  readonly authTokenOrder: MacDiagUploadAuthTokenOrder;
  readonly enableRelayWsFallback: boolean;
}

export const MAC_DIAG_UPLOAD_ROUTE_CHIPS = networkWasmChip<readonly MacDiagUploadRouteRow[], MacDiagUploadRouteHotInput, MacDiagUploadRouteOutput>('mac_mac_network_diagnostics_upload_route');;

// ---------------------------------------------------------------------------
// 4. Mac Diagnostics Store Disk-Flush Throttle & Host Reachability Cache Policy
//    Chip Spec §2.1 Cold Slot = readonly MacDiagStoreFlushAndCacheRow[]
// ---------------------------------------------------------------------------

export type MacDiagStorePolicyMode = 'flush-schedule' | 'host-reachability';

export type MacDiagStorePolicyAction =
  | 'flush-now-and-clear-timer'
  | 'arm-delayed-flush-timer'
  | 'keep-existing-flush-timer'
  | 'skip-stale-report'
  | 'skip-non-daemon-or-unparsed-check'
  | 'upsert-host-reachability'
  | 'retain-existing-host-reachability';

export interface MacDiagStoreFlushAndCacheRow {
  readonly mode: MacDiagStorePolicyMode;
  readonly shouldFlushImmediately: boolean | undefined;
  readonly hasPendingFlushTimer: boolean | undefined;
  readonly reportFreshWithin5Min: boolean | undefined;
  readonly isValidDaemonHostCheck: boolean | undefined;
  readonly shouldUpsertHostReachability: boolean | undefined;
  readonly action: MacDiagStorePolicyAction;
}


export interface MacDiagStoreFlushAndCacheHotInput {
  readonly mode: MacDiagStorePolicyMode;
  readonly immediateFlushRequested: boolean;
  readonly elapsedSinceLastFlushMs: number;
  readonly hasPendingFlushTimer: boolean;
  readonly reportAgeMs: number;
  readonly isDaemonCheckId: boolean;
  readonly hasParsedHost: boolean;
  readonly hasExistingHostEntry: boolean;
  readonly existingHostOk: boolean;
  readonly candidateCheckOk: boolean;
}

interface ClassifiedMacDiagStorePolicyFacts {
  readonly mode: MacDiagStorePolicyMode;
  readonly shouldFlushImmediately: boolean;
  readonly hasPendingFlushTimer: boolean;
  readonly reportFreshWithin5Min: boolean;
  readonly isValidDaemonHostCheck: boolean;
  readonly shouldUpsertHostReachability: boolean;
}

export const MAC_DIAG_STORE_FLUSH_AND_CACHE_CHIPS = networkWasmChip<readonly MacDiagStoreFlushAndCacheRow[], MacDiagStoreFlushAndCacheHotInput, MacDiagStorePolicyAction>('mac_mac_network_diagnostics_store_flush_and_cache');;

export { MAC_DIAG_SELF_TEST_PROBE_VERDICT_TABLE, MAC_DIAG_TARGET_IDENTITY_TABLE, MAC_DIAG_UPLOAD_ROUTE_TABLE, MAC_DIAG_STORE_FLUSH_AND_CACHE_TABLE };
