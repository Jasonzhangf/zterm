// @policy-table


import { evalNetworkWasm } from '@zterm/shared';

interface WasmMacChip<TTable, TInput, TOutput> {
  run(table: TTable, input: TInput): TOutput;
}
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

// @table:decisions module=mac_network_diagnostics_chips object=MacDiagnosticsSelfTestProbeVerdictPolicy
export const MAC_DIAG_SELF_TEST_PROBE_VERDICT_TABLE: readonly MacDiagSelfTestProbeVerdictRow[] =
  Object.freeze([
    {
      probeKind: 'relay-https',
      hasPrerequisiteConfig: false,
      hasRuntimeError: undefined,
      targetConfirmed: undefined,
      ok: false,
      includeRtt: false,
      detailMode: 'relay-missing-base-endpoint',
    },
    {
      probeKind: 'relay-https',
      hasPrerequisiteConfig: true,
      hasRuntimeError: true,
      targetConfirmed: undefined,
      ok: false,
      includeRtt: true,
      detailMode: 'relay-fetch-error',
    },
    {
      probeKind: 'relay-https',
      hasPrerequisiteConfig: true,
      hasRuntimeError: false,
      targetConfirmed: true,
      ok: true,
      includeRtt: true,
      detailMode: 'relay-http-ok',
    },
    {
      probeKind: 'relay-https',
      hasPrerequisiteConfig: true,
      hasRuntimeError: false,
      targetConfirmed: false,
      ok: false,
      includeRtt: true,
      detailMode: 'relay-http-error',
    },
    {
      probeKind: 'webrtc-stun-ipv4',
      hasPrerequisiteConfig: undefined,
      hasRuntimeError: true,
      targetConfirmed: undefined,
      ok: false,
      includeRtt: true,
      detailMode: 'stun-v4-gather-error',
    },
    {
      probeKind: 'webrtc-stun-ipv4',
      hasPrerequisiteConfig: undefined,
      hasRuntimeError: false,
      targetConfirmed: true,
      ok: true,
      includeRtt: true,
      detailMode: 'stun-v4-srflx-ok',
    },
    {
      probeKind: 'webrtc-stun-ipv4',
      hasPrerequisiteConfig: undefined,
      hasRuntimeError: false,
      targetConfirmed: false,
      ok: false,
      includeRtt: true,
      detailMode: 'stun-v4-missing-srflx',
    },
    {
      probeKind: 'webrtc-stun-ipv6',
      hasPrerequisiteConfig: undefined,
      hasRuntimeError: undefined,
      targetConfirmed: true,
      ok: true,
      includeRtt: true,
      detailMode: 'stun-v6-udp-ok',
    },
    {
      probeKind: 'webrtc-stun-ipv6',
      hasPrerequisiteConfig: undefined,
      hasRuntimeError: undefined,
      targetConfirmed: false,
      ok: false,
      includeRtt: false,
      detailMode: 'stun-v6-no-candidate',
    },
    {
      probeKind: 'webrtc-turn-relay',
      hasPrerequisiteConfig: false,
      hasRuntimeError: undefined,
      targetConfirmed: undefined,
      ok: false,
      includeRtt: false,
      detailMode: 'turn-missing-ice-servers',
    },
    {
      probeKind: 'webrtc-turn-relay',
      hasPrerequisiteConfig: true,
      hasRuntimeError: true,
      targetConfirmed: undefined,
      ok: false,
      includeRtt: true,
      detailMode: 'turn-gather-error',
    },
    {
      probeKind: 'webrtc-turn-relay',
      hasPrerequisiteConfig: true,
      hasRuntimeError: false,
      targetConfirmed: true,
      ok: true,
      includeRtt: true,
      detailMode: 'turn-relay-allocated',
    },
    {
      probeKind: 'webrtc-turn-relay',
      hasPrerequisiteConfig: true,
      hasRuntimeError: false,
      targetConfirmed: false,
      ok: false,
      includeRtt: true,
      detailMode: 'turn-allocate-timeout',
    },
  ]);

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

export const MAC_DIAG_SELF_TEST_PROBE_VERDICT_CHIPS: WasmMacChip<
  readonly MacDiagSelfTestProbeVerdictRow[],
  MacDiagSelfTestProbeVerdictHotInput,
  MacDiagSelfTestProbeVerdictOutput
> = {
    run(table, input) {
      return evalNetworkWasm<{ table: readonly MacDiagSelfTestProbeVerdictRow[]; input: MacDiagSelfTestProbeVerdictHotInput }, MacDiagSelfTestProbeVerdictOutput>('mac_mac_network_diagnostics_self_test_verdict', { table, input });
    },
  };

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

// @table:decisions module=mac_network_diagnostics_chips object=MacDiagnosticsTargetIdentityPolicy
export const MAC_DIAG_TARGET_IDENTITY_TABLE: readonly MacDiagTargetIdentityRow[] =
  Object.freeze([
    {
      mode: 'daemon-host-id',
      hasPrimaryMatch: true,
      hasSecondaryMatch: undefined,
      hasTertiaryMatch: undefined,
      hasQuaternaryMatch: undefined,
      source: 'matched-daemon-host-id',
    },
    {
      mode: 'daemon-host-id',
      hasPrimaryMatch: false,
      hasSecondaryMatch: true,
      hasTertiaryMatch: undefined,
      hasQuaternaryMatch: undefined,
      source: 'matched-relay-host-id',
    },
    {
      mode: 'daemon-host-id',
      hasPrimaryMatch: false,
      hasSecondaryMatch: false,
      hasTertiaryMatch: true,
      hasQuaternaryMatch: undefined,
      source: 'raw-target-hostname',
    },
    {
      mode: 'daemon-host-id',
      hasPrimaryMatch: false,
      hasSecondaryMatch: false,
      hasTertiaryMatch: false,
      hasQuaternaryMatch: undefined,
      source: 'none',
    },
    {
      mode: 'target-label',
      hasPrimaryMatch: true,
      hasSecondaryMatch: undefined,
      hasTertiaryMatch: undefined,
      hasQuaternaryMatch: undefined,
      source: 'matched-server-name',
    },
    {
      mode: 'target-label',
      hasPrimaryMatch: false,
      hasSecondaryMatch: true,
      hasTertiaryMatch: undefined,
      hasQuaternaryMatch: undefined,
      source: 'active-target-title',
    },
    {
      mode: 'target-label',
      hasPrimaryMatch: false,
      hasSecondaryMatch: false,
      hasTertiaryMatch: true,
      hasQuaternaryMatch: undefined,
      source: 'daemon-base-endpoint',
    },
    {
      mode: 'target-label',
      hasPrimaryMatch: false,
      hasSecondaryMatch: false,
      hasTertiaryMatch: false,
      hasQuaternaryMatch: true,
      source: 'relay-base-endpoint',
    },
    {
      mode: 'target-label',
      hasPrimaryMatch: false,
      hasSecondaryMatch: false,
      hasTertiaryMatch: false,
      hasQuaternaryMatch: false,
      source: 'default-mac-client',
    },
  ]);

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

export const MAC_DIAG_TARGET_IDENTITY_CHIPS: WasmMacChip<
  readonly MacDiagTargetIdentityRow[],
  MacDiagTargetIdentityHotInput,
  MacDiagTargetIdentitySource
> = {
    run(table, input) {
      return evalNetworkWasm<{ table: readonly MacDiagTargetIdentityRow[]; input: MacDiagTargetIdentityHotInput }, MacDiagTargetIdentitySource>('mac_mac_network_diagnostics_target_identity', { table, input });
    },
  };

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

// @table:decisions module=mac_network_diagnostics_chips object=MacDiagnosticsUploadRoutePolicy
export const MAC_DIAG_UPLOAD_ROUTE_TABLE: readonly MacDiagUploadRouteRow[] =
  Object.freeze([
    {
      hasProvenReportEndpoint: true,
      hasDaemonCandidateEndpoint: undefined,
      hasRelayBaseEndpoint: undefined,
      selectedEndpointMatchesRelayBase: true,
      endpointSource: 'proven-report-endpoint',
      authTokenOrder: 'relay-token-then-target-token',
    },
    {
      hasProvenReportEndpoint: true,
      hasDaemonCandidateEndpoint: undefined,
      hasRelayBaseEndpoint: undefined,
      selectedEndpointMatchesRelayBase: false,
      endpointSource: 'proven-report-endpoint',
      authTokenOrder: 'target-token-only',
    },
    {
      hasProvenReportEndpoint: false,
      hasDaemonCandidateEndpoint: true,
      hasRelayBaseEndpoint: undefined,
      selectedEndpointMatchesRelayBase: true,
      endpointSource: 'first-daemon-candidate',
      authTokenOrder: 'relay-token-then-target-token',
    },
    {
      hasProvenReportEndpoint: false,
      hasDaemonCandidateEndpoint: true,
      hasRelayBaseEndpoint: undefined,
      selectedEndpointMatchesRelayBase: false,
      endpointSource: 'first-daemon-candidate',
      authTokenOrder: 'target-token-only',
    },
    {
      hasProvenReportEndpoint: false,
      hasDaemonCandidateEndpoint: false,
      hasRelayBaseEndpoint: true,
      selectedEndpointMatchesRelayBase: undefined,
      endpointSource: 'relay-base-endpoint',
      authTokenOrder: 'relay-token-then-target-token',
    },
    {
      hasProvenReportEndpoint: false,
      hasDaemonCandidateEndpoint: false,
      hasRelayBaseEndpoint: false,
      selectedEndpointMatchesRelayBase: undefined,
      endpointSource: 'empty',
      authTokenOrder: 'target-token-only',
    },
  ]);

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

export const MAC_DIAG_UPLOAD_ROUTE_CHIPS: WasmMacChip<
  readonly MacDiagUploadRouteRow[],
  MacDiagUploadRouteHotInput,
  MacDiagUploadRouteOutput
> = {
    run(table, input) {
      return evalNetworkWasm<{ table: readonly MacDiagUploadRouteRow[]; input: MacDiagUploadRouteHotInput }, MacDiagUploadRouteOutput>('mac_mac_network_diagnostics_upload_route', { table, input });
    },
  };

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

// @table:decisions module=mac_network_diagnostics_chips object=MacDiagnosticsStoreFlushAndCachePolicy
export const MAC_DIAG_STORE_FLUSH_AND_CACHE_TABLE: readonly MacDiagStoreFlushAndCacheRow[] =
  Object.freeze([
    {
      mode: 'flush-schedule',
      shouldFlushImmediately: true,
      hasPendingFlushTimer: undefined,
      reportFreshWithin5Min: undefined,
      isValidDaemonHostCheck: undefined,
      shouldUpsertHostReachability: undefined,
      action: 'flush-now-and-clear-timer',
    },
    {
      mode: 'flush-schedule',
      shouldFlushImmediately: false,
      hasPendingFlushTimer: false,
      reportFreshWithin5Min: undefined,
      isValidDaemonHostCheck: undefined,
      shouldUpsertHostReachability: undefined,
      action: 'arm-delayed-flush-timer',
    },
    {
      mode: 'flush-schedule',
      shouldFlushImmediately: false,
      hasPendingFlushTimer: true,
      reportFreshWithin5Min: undefined,
      isValidDaemonHostCheck: undefined,
      shouldUpsertHostReachability: undefined,
      action: 'keep-existing-flush-timer',
    },
    {
      mode: 'host-reachability',
      shouldFlushImmediately: undefined,
      hasPendingFlushTimer: undefined,
      reportFreshWithin5Min: false,
      isValidDaemonHostCheck: undefined,
      shouldUpsertHostReachability: undefined,
      action: 'skip-stale-report',
    },
    {
      mode: 'host-reachability',
      shouldFlushImmediately: undefined,
      hasPendingFlushTimer: undefined,
      reportFreshWithin5Min: true,
      isValidDaemonHostCheck: false,
      shouldUpsertHostReachability: undefined,
      action: 'skip-non-daemon-or-unparsed-check',
    },
    {
      mode: 'host-reachability',
      shouldFlushImmediately: undefined,
      hasPendingFlushTimer: undefined,
      reportFreshWithin5Min: true,
      isValidDaemonHostCheck: true,
      shouldUpsertHostReachability: true,
      action: 'upsert-host-reachability',
    },
    {
      mode: 'host-reachability',
      shouldFlushImmediately: undefined,
      hasPendingFlushTimer: undefined,
      reportFreshWithin5Min: true,
      isValidDaemonHostCheck: true,
      shouldUpsertHostReachability: false,
      action: 'retain-existing-host-reachability',
    },
  ]);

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

export const MAC_DIAG_STORE_FLUSH_AND_CACHE_CHIPS: WasmMacChip<
  readonly MacDiagStoreFlushAndCacheRow[],
  MacDiagStoreFlushAndCacheHotInput,
  MacDiagStorePolicyAction
> = {
    run(table, input) {
      return evalNetworkWasm<{ table: readonly MacDiagStoreFlushAndCacheRow[]; input: MacDiagStoreFlushAndCacheHotInput }, MacDiagStorePolicyAction>('mac_mac_network_diagnostics_store_flush_and_cache', { table, input });
    },
  };
