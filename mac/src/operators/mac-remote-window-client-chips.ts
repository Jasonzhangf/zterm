// @policy-table


import { evalNetworkWasm } from '@zterm/shared';

interface WasmMacChip<TTable, TInput, TOutput> {
  run(table: TTable, input: TInput): TOutput;
}
export type MacRemoteWindowRoutePolicyMode = 'auto' | 'webrtc-udp-ipv4' | 'webrtc-udp-ipv6' | 'direct-only' | 'relay-only';
export type MacRemoteWindowPhase = 'idle' | 'loading-targets' | 'connecting' | 'streaming' | 'stopping' | 'cleanup-pending' | 'stopped' | 'error';

export interface MacRwIceCandidatePolicyRow {
  readonly isEmpty: boolean;
  readonly routePolicy: MacRemoteWindowRoutePolicyMode | undefined;
  readonly isPlainUdpIpv4NonTailscale: boolean | undefined;
  readonly isDirectUdpIpv6: boolean | undefined;
  readonly isDirectIpv4: boolean | undefined;
  readonly isRelay: boolean | undefined;
  readonly isIpv6: boolean | undefined;
  readonly allowed: boolean;
}

// @table:decisions module=mac_remote_window_client_chips object=MacRemoteWindowIceCandidatePolicy
export const MAC_RW_ICE_CANDIDATE_POLICY_TABLE: readonly MacRwIceCandidatePolicyRow[] = Object.freeze([
  { isEmpty: true, routePolicy: undefined, isPlainUdpIpv4NonTailscale: undefined, isDirectUdpIpv6: undefined, isDirectIpv4: undefined, isRelay: undefined, isIpv6: undefined, allowed: true },
  { isEmpty: false, routePolicy: 'webrtc-udp-ipv4', isPlainUdpIpv4NonTailscale: true, isDirectUdpIpv6: undefined, isDirectIpv4: undefined, isRelay: undefined, isIpv6: undefined, allowed: true },
  { isEmpty: false, routePolicy: 'webrtc-udp-ipv4', isPlainUdpIpv4NonTailscale: false, isDirectUdpIpv6: undefined, isDirectIpv4: undefined, isRelay: undefined, isIpv6: undefined, allowed: false },
  { isEmpty: false, routePolicy: 'webrtc-udp-ipv6', isPlainUdpIpv4NonTailscale: undefined, isDirectUdpIpv6: true, isDirectIpv4: undefined, isRelay: undefined, isIpv6: undefined, allowed: true },
  { isEmpty: false, routePolicy: 'webrtc-udp-ipv6', isPlainUdpIpv4NonTailscale: undefined, isDirectUdpIpv6: false, isDirectIpv4: undefined, isRelay: undefined, isIpv6: undefined, allowed: false },
  { isEmpty: false, routePolicy: 'direct-only', isPlainUdpIpv4NonTailscale: undefined, isDirectUdpIpv6: undefined, isDirectIpv4: true, isRelay: undefined, isIpv6: undefined, allowed: true },
  { isEmpty: false, routePolicy: 'direct-only', isPlainUdpIpv4NonTailscale: undefined, isDirectUdpIpv6: undefined, isDirectIpv4: false, isRelay: undefined, isIpv6: undefined, allowed: false },
  { isEmpty: false, routePolicy: 'relay-only', isPlainUdpIpv4NonTailscale: undefined, isDirectUdpIpv6: undefined, isDirectIpv4: undefined, isRelay: true, isIpv6: undefined, allowed: true },
  { isEmpty: false, routePolicy: 'relay-only', isPlainUdpIpv4NonTailscale: undefined, isDirectUdpIpv6: undefined, isDirectIpv4: undefined, isRelay: false, isIpv6: undefined, allowed: false },
  { isEmpty: false, routePolicy: 'auto', isPlainUdpIpv4NonTailscale: undefined, isDirectUdpIpv6: undefined, isDirectIpv4: undefined, isRelay: undefined, isIpv6: false, allowed: true },
  { isEmpty: false, routePolicy: 'auto', isPlainUdpIpv4NonTailscale: undefined, isDirectUdpIpv6: undefined, isDirectIpv4: undefined, isRelay: undefined, isIpv6: true, allowed: false },
]);

const TAILSCALE_CGNAT_REGEX = /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./;
const PRIVATE_172_REGEX = /^172\.(1[6-9]|2\d|3[01])\./;
const KNOWN_ROUTE_POLICIES = new Set<MacRemoteWindowRoutePolicyMode>(['auto', 'webrtc-udp-ipv4', 'webrtc-udp-ipv6', 'direct-only', 'relay-only']);

export interface MacRwIceCandidatePolicyHotInput {
  readonly candidateStr: string;
  readonly routePolicy: MacRemoteWindowRoutePolicyMode;
}

interface ClassifiedMacRwIceCandidateFacts {
  readonly isEmpty: boolean;
  readonly routePolicy: MacRemoteWindowRoutePolicyMode;
  readonly isPlainUdpIpv4NonTailscale: boolean;
  readonly isDirectUdpIpv6: boolean;
  readonly isDirectIpv4: boolean;
  readonly isRelay: boolean;
  readonly isIpv6: boolean;
}

export const MAC_RW_ICE_CANDIDATE_POLICY_CHIPS: WasmMacChip<readonly MacRwIceCandidatePolicyRow[], MacRwIceCandidatePolicyHotInput, boolean> =
  {
    run(table, input) {
      return evalNetworkWasm<{ table: readonly MacRwIceCandidatePolicyRow[]; input: MacRwIceCandidatePolicyHotInput }, boolean>('mac_mac_remote_window_ice_candidate_policy', { table, input });
    },
  };

export type MacRwIceIpClass = 'tailscale-ipv6' | 'tailscale-ipv4' | 'private-lan' | 'generic-ipv6' | 'public-ipv4';

export interface MacRwIcePathLabelRow {
  readonly isRelayCandidate: boolean;
  readonly hasIpAddress: boolean | undefined;
  readonly ipClass: MacRwIceIpClass | undefined;
  readonly useFallbackCandidateType: boolean;
  readonly staticLabel: string | null;
}

// @table:decisions module=mac_remote_window_client_chips object=MacRemoteWindowIcePathClassification
export const MAC_RW_ICE_PATH_LABEL_TABLE: readonly MacRwIcePathLabelRow[] = Object.freeze([
  { isRelayCandidate: true, hasIpAddress: undefined, ipClass: undefined, useFallbackCandidateType: false, staticLabel: 'Relay (TURN)' },
  { isRelayCandidate: false, hasIpAddress: false, ipClass: undefined, useFallbackCandidateType: true, staticLabel: null },
  { isRelayCandidate: false, hasIpAddress: true, ipClass: 'tailscale-ipv6', useFallbackCandidateType: false, staticLabel: 'Tailscale IPv6' },
  { isRelayCandidate: false, hasIpAddress: true, ipClass: 'tailscale-ipv4', useFallbackCandidateType: false, staticLabel: 'Tailscale' },
  { isRelayCandidate: false, hasIpAddress: true, ipClass: 'private-lan', useFallbackCandidateType: false, staticLabel: 'LAN' },
  { isRelayCandidate: false, hasIpAddress: true, ipClass: 'generic-ipv6', useFallbackCandidateType: false, staticLabel: 'IPv6' },
  { isRelayCandidate: false, hasIpAddress: true, ipClass: 'public-ipv4', useFallbackCandidateType: false, staticLabel: 'IPv4' },
]);

export interface MacRwIcePathLabelHotInput {
  readonly localIp: string | null;
  readonly remoteIp: string | null;
  readonly candidateType: string | null;
  readonly remoteCandidateType: string | null;
}

interface ClassifiedMacRwIcePathFacts {
  readonly isRelayCandidate: boolean;
  readonly hasIpAddress: boolean;
  readonly ipClass: MacRwIceIpClass;
  readonly fallbackCandidateType: string | null;
}

export const MAC_RW_ICE_PATH_LABEL_CHIPS: WasmMacChip<readonly MacRwIcePathLabelRow[], MacRwIcePathLabelHotInput, string | null> =
  {
    run(table, input) {
      return evalNetworkWasm<{ table: readonly MacRwIcePathLabelRow[]; input: MacRwIcePathLabelHotInput }, string | null>('mac_mac_remote_window_ice_path_label', { table, input });
    },
  };

export type MacRwTransportRecoveryAction = 'noop' | 'request-targets' | 'restart-stream' | 'surface-transport-error';

export interface MacRwTransportRecoveryRow {
  readonly statusClass: 'connected' | 'error' | 'other';
  readonly userStopped: boolean | undefined;
  readonly needsTargetCatalogReload: boolean | undefined;
  readonly needsDeadStreamRestart: boolean | undefined;
  readonly canSurfaceTransportError: boolean | undefined;
  readonly action: MacRwTransportRecoveryAction;
  readonly allowRouteMemoryReset: boolean;
}

// @table:decisions module=mac_remote_window_client_chips object=MacRemoteWindowTransportRecoveryPolicy
export const MAC_RW_TRANSPORT_RECOVERY_TABLE: readonly MacRwTransportRecoveryRow[] = Object.freeze([
  { statusClass: 'other', userStopped: undefined, needsTargetCatalogReload: undefined, needsDeadStreamRestart: undefined, canSurfaceTransportError: undefined, action: 'noop', allowRouteMemoryReset: false },
  { statusClass: 'connected', userStopped: true, needsTargetCatalogReload: undefined, needsDeadStreamRestart: undefined, canSurfaceTransportError: undefined, action: 'noop', allowRouteMemoryReset: false },
  { statusClass: 'connected', userStopped: false, needsTargetCatalogReload: true, needsDeadStreamRestart: undefined, canSurfaceTransportError: undefined, action: 'request-targets', allowRouteMemoryReset: true },
  { statusClass: 'connected', userStopped: false, needsTargetCatalogReload: false, needsDeadStreamRestart: true, canSurfaceTransportError: undefined, action: 'restart-stream', allowRouteMemoryReset: true },
  { statusClass: 'connected', userStopped: false, needsTargetCatalogReload: false, needsDeadStreamRestart: false, canSurfaceTransportError: undefined, action: 'noop', allowRouteMemoryReset: true },
  { statusClass: 'error', userStopped: true, needsTargetCatalogReload: undefined, needsDeadStreamRestart: undefined, canSurfaceTransportError: undefined, action: 'noop', allowRouteMemoryReset: false },
  { statusClass: 'error', userStopped: false, needsTargetCatalogReload: undefined, needsDeadStreamRestart: undefined, canSurfaceTransportError: true, action: 'surface-transport-error', allowRouteMemoryReset: false },
  { statusClass: 'error', userStopped: false, needsTargetCatalogReload: undefined, needsDeadStreamRestart: undefined, canSurfaceTransportError: false, action: 'noop', allowRouteMemoryReset: false },
]);

export interface MacRwTransportRecoveryHotInput {
  readonly nextStatus?: string | null;
  readonly userStopped: boolean;
  readonly phase: MacRemoteWindowPhase;
  readonly hasActiveTarget: boolean;
  readonly hasPeerConnection: boolean;
  readonly peerConnectionState?: string | null;
  readonly peerIceConnectionState?: string | null;
  readonly routeState: string;
}

interface ClassifiedMacRwTransportRecoveryFacts {
  readonly statusClass: 'connected' | 'error' | 'other';
  readonly userStopped: boolean;
  readonly needsTargetCatalogReload: boolean;
  readonly needsDeadStreamRestart: boolean;
  readonly canSurfaceTransportError: boolean;
  readonly routeMemoryResetEligible: boolean;
}

export interface MacRwTransportRecoveryOutput {
  readonly action: MacRwTransportRecoveryAction;
  readonly resetRouteMemory: boolean;
}

export const MAC_RW_TRANSPORT_RECOVERY_CHIPS: WasmMacChip<readonly MacRwTransportRecoveryRow[], MacRwTransportRecoveryHotInput, MacRwTransportRecoveryOutput> =
  {
    run(table, input) {
      return evalNetworkWasm<{ table: readonly MacRwTransportRecoveryRow[]; input: MacRwTransportRecoveryHotInput }, MacRwTransportRecoveryOutput>('mac_mac_remote_window_transport_recovery', { table, input });
    },
  };

export type MacRwStreamStartExecutionMode = 'reject-op-disabled' | 'local-atlas-crop-switch' | 'hot-switch-desktop-target' | 'cold-start-v2';

export interface MacRwStreamStartModeRow {
  readonly opPermitted: boolean;
  readonly canLocalAtlasCropSwitch: boolean | undefined;
  readonly canHotSwitchDesktop: boolean | undefined;
  readonly mode: MacRwStreamStartExecutionMode;
}

// @table:decisions module=mac_remote_window_client_chips object=MacRemoteWindowStreamStartModePolicy
export const MAC_RW_STREAM_START_MODE_TABLE: readonly MacRwStreamStartModeRow[] = Object.freeze([
  { opPermitted: false, canLocalAtlasCropSwitch: undefined, canHotSwitchDesktop: undefined, mode: 'reject-op-disabled' },
  { opPermitted: true, canLocalAtlasCropSwitch: true, canHotSwitchDesktop: undefined, mode: 'local-atlas-crop-switch' },
  { opPermitted: true, canLocalAtlasCropSwitch: false, canHotSwitchDesktop: true, mode: 'hot-switch-desktop-target' },
  { opPermitted: true, canLocalAtlasCropSwitch: false, canHotSwitchDesktop: false, mode: 'cold-start-v2' },
]);

export interface MacRwStreamStartModeHotInput {
  readonly opPermitted: boolean;
  readonly takeover: boolean;
  readonly phase: MacRemoteWindowPhase;
  readonly hasStreamId: boolean;
  readonly hasPeerConnection: boolean;
  readonly targetIsDesktopDisplay: boolean;
  readonly effectiveSelectedCount: number;
  readonly targetInTiledSlots: boolean;
  readonly isAppStream: boolean;
  readonly wantFullscreenApp: boolean;
  readonly snapshotSelectedCount: number;
  readonly hasPrevTarget: boolean;
  readonly targetChangedFromPrev: boolean;
  readonly targetWindowIsDisplayPrefix: boolean;
  readonly prevWindowIsDisplayPrefix: boolean;
}

interface ClassifiedMacRwStreamStartModeFacts {
  readonly opPermitted: boolean;
  readonly canLocalAtlasCropSwitch: boolean;
  readonly canHotSwitchDesktop: boolean;
}

export const MAC_RW_STREAM_START_MODE_CHIPS: WasmMacChip<readonly MacRwStreamStartModeRow[], MacRwStreamStartModeHotInput, MacRwStreamStartExecutionMode> =
  {
    run(table, input) {
      return evalNetworkWasm<{ table: readonly MacRwStreamStartModeRow[]; input: MacRwStreamStartModeHotInput }, MacRwStreamStartExecutionMode>('mac_mac_remote_window_stream_start_mode', { table, input });
    },
  };

export type MacRwSilentRecoveryAction = 'noop-user-stopped' | 'await-control-reconnect' | 'reconnect-transport-and-retry' | 'delayed-stream-retry' | 'exhausted-error';

export interface MacRwSilentRecoveryRow {
  readonly userStopped: boolean;
  readonly controlDisconnected: boolean | undefined;
  readonly canRestartRoute: boolean | undefined;
  readonly shouldReconnectTransport: boolean | undefined;
  readonly action: MacRwSilentRecoveryAction;
}

// @table:decisions module=mac_remote_window_client_chips object=MacRemoteWindowSilentRecoveryPolicy
export const MAC_RW_SILENT_RECOVERY_TABLE: readonly MacRwSilentRecoveryRow[] = Object.freeze([
  { userStopped: true, controlDisconnected: undefined, canRestartRoute: undefined, shouldReconnectTransport: undefined, action: 'noop-user-stopped' },
  { userStopped: false, controlDisconnected: true, canRestartRoute: undefined, shouldReconnectTransport: undefined, action: 'await-control-reconnect' },
  { userStopped: false, controlDisconnected: false, canRestartRoute: true, shouldReconnectTransport: true, action: 'reconnect-transport-and-retry' },
  { userStopped: false, controlDisconnected: false, canRestartRoute: true, shouldReconnectTransport: false, action: 'delayed-stream-retry' },
  { userStopped: false, controlDisconnected: false, canRestartRoute: false, shouldReconnectTransport: undefined, action: 'exhausted-error' },
]);

export interface MacRwSilentRecoveryColdPolicy {
  readonly rules: readonly MacRwSilentRecoveryRow[];
  readonly minTransportReconnectDelayMs: number;
  readonly forceReconnectWatchdogMs: number;
  readonly initialConnectWatchdogMs: number;
  readonly stopCleanupTimeoutMs: number;
  readonly disconnectGraceMs: number;
  readonly offerTimeoutRelayMs: number;
  readonly offerTimeoutDirectMs: number;
  readonly streamWatchdogRelayMs: number;
  readonly streamWatchdogDirectMs: number;
}

export const DEFAULT_MAC_RW_SILENT_RECOVERY_POLICY: MacRwSilentRecoveryColdPolicy = Object.freeze({
  rules: MAC_RW_SILENT_RECOVERY_TABLE,
  minTransportReconnectDelayMs: 800, forceReconnectWatchdogMs: 10_000, initialConnectWatchdogMs: 6_000,
  stopCleanupTimeoutMs: 12_000, disconnectGraceMs: 5_000, offerTimeoutRelayMs: 5_000,
  offerTimeoutDirectMs: 4_000, streamWatchdogRelayMs: 8_000, streamWatchdogDirectMs: 6_000,
});

export interface MacRwSilentRecoveryHotInput {
  readonly userStopped: boolean;
  readonly connStatus?: string | null;
  readonly hasActiveTarget: boolean;
  readonly routeNextState?: string | null;
  readonly routeRestartStream: boolean;
  readonly routeRetryDelayMs: number;
  readonly forceTransportReconnect: boolean;
  readonly routeReconnectControl: boolean;
  readonly hasReconnectFn: boolean;
}

interface ClassifiedMacRwSilentRecoveryFacts {
  readonly userStopped: boolean;
  readonly controlDisconnected: boolean;
  readonly connIsConnecting: boolean;
  readonly canRestartRoute: boolean;
  readonly shouldReconnectTransport: boolean;
  readonly rawRetryDelayMs: number;
  readonly hasReconnectFn: boolean;
}

export interface MacRwSilentRecoveryOutput {
  readonly action: MacRwSilentRecoveryAction;
  readonly retryDelayMs: number;
  readonly triggerTransportReconnect: boolean;
}

export const MAC_RW_SILENT_RECOVERY_CHIPS: WasmMacChip<MacRwSilentRecoveryColdPolicy, MacRwSilentRecoveryHotInput, MacRwSilentRecoveryOutput> =
  {
    run(table, input) {
      return evalNetworkWasm<{ table: MacRwSilentRecoveryColdPolicy; input: MacRwSilentRecoveryHotInput }, MacRwSilentRecoveryOutput>('mac_mac_remote_window_silent_recovery', { table, input });
    },
  };

export type MacRwTargetsCatalogDisposition = 'error-empty-catalog' | 'refresh-live-stream-targets' | 'keep-stopped-catalog' | 'auto-start-resolved-target' | 'idle-await-selection';

export interface MacRwTargetsCatalogRow {
  readonly isEmptyCatalog: boolean | undefined;
  readonly hasLiveStream: boolean | undefined;
  readonly explicitlyStopped: boolean | undefined;
  readonly hasResolvedTarget: boolean | undefined;
  readonly disposition: MacRwTargetsCatalogDisposition;
}

// @table:decisions module=mac_remote_window_client_chips object=MacRemoteWindowTargetsCatalogPolicy
export const MAC_RW_TARGETS_CATALOG_TABLE: readonly MacRwTargetsCatalogRow[] = Object.freeze([
  { isEmptyCatalog: undefined, hasLiveStream: true, explicitlyStopped: undefined, hasResolvedTarget: undefined, disposition: 'refresh-live-stream-targets' },
  { isEmptyCatalog: true, hasLiveStream: false, explicitlyStopped: false, hasResolvedTarget: undefined, disposition: 'error-empty-catalog' },
  { isEmptyCatalog: undefined, hasLiveStream: false, explicitlyStopped: true, hasResolvedTarget: undefined, disposition: 'keep-stopped-catalog' },
  { isEmptyCatalog: false, hasLiveStream: false, explicitlyStopped: false, hasResolvedTarget: true, disposition: 'auto-start-resolved-target' },
  { isEmptyCatalog: false, hasLiveStream: false, explicitlyStopped: false, hasResolvedTarget: false, disposition: 'idle-await-selection' },
]);

export interface MacRwTargetsCatalogHotInput {
  readonly targetCount: number;
  readonly hasStreamId: boolean;
  readonly phase: MacRemoteWindowPhase;
  readonly hasResolvedTarget: boolean;
}

interface ClassifiedMacRwTargetsCatalogFacts {
  readonly isEmptyCatalog: boolean;
  readonly hasLiveStream: boolean;
  readonly explicitlyStopped: boolean;
  readonly hasResolvedTarget: boolean;
}

export const MAC_RW_TARGETS_CATALOG_CHIPS: WasmMacChip<readonly MacRwTargetsCatalogRow[], MacRwTargetsCatalogHotInput, MacRwTargetsCatalogDisposition> =
  {
    run(table, input) {
      return evalNetworkWasm<{ table: readonly MacRwTargetsCatalogRow[]; input: MacRwTargetsCatalogHotInput }, MacRwTargetsCatalogDisposition>('mac_mac_remote_window_targets_catalog', { table, input });
    },
  };

export type MacRwStopSettlementAction = 'ignore-non-terminal' | 'complete-local-stop' | 'recover-unexpected-remote-stop' | 'reset-idle-after-stop';
export interface MacRwStopSettlementRow {
  readonly isTerminalStopStatus: boolean;
  readonly localStopPending: boolean | undefined;
  readonly canSilentRecover: boolean | undefined;
  readonly action: MacRwStopSettlementAction;
}
// @table:decisions module=mac_remote_window_client_chips object=MacRemoteWindowStopSettlementPolicy
export const MAC_RW_STOP_STATUS_SETTLEMENT_TABLE: readonly MacRwStopSettlementRow[] = Object.freeze([
  { isTerminalStopStatus: false, localStopPending: undefined, canSilentRecover: undefined, action: 'ignore-non-terminal' },
  { isTerminalStopStatus: true, localStopPending: true, canSilentRecover: undefined, action: 'complete-local-stop' },
  { isTerminalStopStatus: true, localStopPending: false, canSilentRecover: true, action: 'recover-unexpected-remote-stop' },
  { isTerminalStopStatus: true, localStopPending: false, canSilentRecover: false, action: 'reset-idle-after-stop' },
]);
export interface MacRwStopSettlementInput { readonly status: string; readonly localStopPending: boolean; readonly hasActiveTarget: boolean; readonly disposed: boolean; }
export interface MacRwStopSettlementOutput { readonly action: MacRwStopSettlementAction; readonly isTerminalStopStatus: boolean; }
export const MAC_RW_STOP_STATUS_SETTLEMENT_CHIPS: WasmMacChip<readonly MacRwStopSettlementRow[], MacRwStopSettlementInput, MacRwStopSettlementOutput> =
  {
    run(table, input) {
      return evalNetworkWasm<{ table: readonly MacRwStopSettlementRow[]; input: MacRwStopSettlementInput }, MacRwStopSettlementOutput>('mac_mac_remote_window_stop_settlement', { table, input });
    },
  };
export const decideMacRwStopStatusSettlement = (input: MacRwStopSettlementInput, table: readonly MacRwStopSettlementRow[] = MAC_RW_STOP_STATUS_SETTLEMENT_TABLE): MacRwStopSettlementOutput =>
  MAC_RW_STOP_STATUS_SETTLEMENT_CHIPS.run(table, input);
