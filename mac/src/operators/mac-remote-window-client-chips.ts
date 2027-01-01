import { MAC_RW_ICE_CANDIDATE_POLICY_TABLE, MAC_RW_ICE_PATH_LABEL_TABLE, MAC_RW_TRANSPORT_RECOVERY_TABLE, MAC_RW_STREAM_START_MODE_TABLE, MAC_RW_SILENT_RECOVERY_TABLE, MAC_RW_TARGETS_CATALOG_TABLE, MAC_RW_STOP_STATUS_SETTLEMENT_TABLE } from './mac-remote-window-client-chips.tables.generated';
// @policy-table


import { evalV3ChipCold } from '@zterm/shared/chips/v3-chip-wasm';
import { networkWasmChip } from '@zterm/shared';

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

export const MAC_RW_ICE_CANDIDATE_POLICY_CHIPS = networkWasmChip<readonly MacRwIceCandidatePolicyRow[], MacRwIceCandidatePolicyHotInput, boolean>('mac_mac_remote_window_ice_candidate_policy');;

export type MacRwIceIpClass = 'tailscale-ipv6' | 'tailscale-ipv4' | 'private-lan' | 'generic-ipv6' | 'public-ipv4';

export interface MacRwIcePathLabelRow {
  readonly isRelayCandidate: boolean;
  readonly hasIpAddress: boolean | undefined;
  readonly ipClass: MacRwIceIpClass | undefined;
  readonly useFallbackCandidateType: boolean;
  readonly staticLabel: string | null;
}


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

export const MAC_RW_ICE_PATH_LABEL_CHIPS = networkWasmChip<readonly MacRwIcePathLabelRow[], MacRwIcePathLabelHotInput, string | null>('mac_mac_remote_window_ice_path_label');;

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


export interface MacRwTransportRecoveryHotInput {
  readonly nextStatus?: string | null;
  readonly userStopped: boolean;
  readonly phase: MacRemoteWindowPhase;
  readonly hasActiveTarget: boolean;
  readonly hasPeerConnection: boolean;
  readonly reconnecting?: boolean;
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

export const MAC_RW_TRANSPORT_RECOVERY_CHIPS = networkWasmChip<readonly MacRwTransportRecoveryRow[], MacRwTransportRecoveryHotInput, MacRwTransportRecoveryOutput>('mac_mac_remote_window_transport_recovery');;

export type MacRwStreamStartExecutionMode = 'reject-op-disabled' | 'local-atlas-crop-switch' | 'hot-switch-desktop-target' | 'cold-start-v2';

export interface MacRwStreamStartModeRow {
  readonly opPermitted: boolean;
  readonly canLocalAtlasCropSwitch: boolean | undefined;
  readonly canHotSwitchDesktop: boolean | undefined;
  readonly mode: MacRwStreamStartExecutionMode;
}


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

export const MAC_RW_STREAM_START_MODE_CHIPS = networkWasmChip<readonly MacRwStreamStartModeRow[], MacRwStreamStartModeHotInput, MacRwStreamStartExecutionMode>('mac_mac_remote_window_stream_start_mode');;

export type MacRwSilentRecoveryAction = 'noop-user-stopped' | 'await-control-reconnect' | 'reconnect-transport-and-retry' | 'delayed-stream-retry' | 'exhausted-error';

export interface MacRwSilentRecoveryRow {
  readonly userStopped: boolean;
  readonly controlDisconnected: boolean | undefined;
  readonly canRestartRoute: boolean | undefined;
  readonly shouldReconnectTransport: boolean | undefined;
  readonly action: MacRwSilentRecoveryAction;
}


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

export const MAC_RW_SILENT_RECOVERY_CHIPS = networkWasmChip<MacRwSilentRecoveryColdPolicy, MacRwSilentRecoveryHotInput, MacRwSilentRecoveryOutput>('mac_mac_remote_window_silent_recovery');;

export type MacRwTargetsCatalogDisposition = 'error-empty-catalog' | 'refresh-live-stream-targets' | 'keep-stopped-catalog' | 'auto-start-resolved-target' | 'idle-await-selection';

export interface MacRwTargetsCatalogRow {
  readonly isEmptyCatalog: boolean | undefined;
  readonly hasLiveStream: boolean | undefined;
  readonly explicitlyStopped: boolean | undefined;
  readonly hasResolvedTarget: boolean | undefined;
  readonly disposition: MacRwTargetsCatalogDisposition;
}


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

export const MAC_RW_TARGETS_CATALOG_CHIPS = networkWasmChip<readonly MacRwTargetsCatalogRow[], MacRwTargetsCatalogHotInput, MacRwTargetsCatalogDisposition>('mac_mac_remote_window_targets_catalog');;

export type MacRwStopSettlementAction = 'ignore-non-terminal' | 'complete-local-stop' | 'recover-unexpected-remote-stop' | 'reset-idle-after-stop';
export interface MacRwStopSettlementRow {
  readonly isTerminalStopStatus: boolean;
  readonly localStopPending: boolean | undefined;
  readonly canSilentRecover: boolean | undefined;
  readonly action: MacRwStopSettlementAction;
}
export interface MacRwStopSettlementInput { readonly status: string; readonly localStopPending: boolean; readonly hasActiveTarget: boolean; readonly disposed: boolean; }
export interface MacRwStopSettlementOutput { readonly action: MacRwStopSettlementAction; readonly isTerminalStopStatus: boolean; }
export const MAC_RW_STOP_STATUS_SETTLEMENT_CHIPS = networkWasmChip<readonly MacRwStopSettlementRow[], MacRwStopSettlementInput, MacRwStopSettlementOutput>('mac_mac_remote_window_stop_settlement');;
export function decideMacRwStopStatusSettlement(
  input: MacRwStopSettlementInput,
  table: readonly MacRwStopSettlementRow[] = MAC_RW_STOP_STATUS_SETTLEMENT_TABLE,
): MacRwStopSettlementOutput {
  const useWasm = table === MAC_RW_STOP_STATUS_SETTLEMENT_TABLE;
  const wasmOut = useWasm && evalV3ChipCold<Record<string, unknown>, MacRwStopSettlementOutput>(
    'mac_workspace_eval',
    {
      op: 'stop-status-settlement',
      status: input.status,
      localStopPending: Boolean(input.localStopPending),
      hasActiveTarget: Boolean(input.hasActiveTarget),
      disposed: Boolean(input.disposed),
    },
  );
  return wasmOut || MAC_RW_STOP_STATUS_SETTLEMENT_CHIPS.run(table, input);
}

export { MAC_RW_ICE_CANDIDATE_POLICY_TABLE, MAC_RW_ICE_PATH_LABEL_TABLE, MAC_RW_TRANSPORT_RECOVERY_TABLE, MAC_RW_STREAM_START_MODE_TABLE, MAC_RW_SILENT_RECOVERY_TABLE, MAC_RW_TARGETS_CATALOG_TABLE, MAC_RW_STOP_STATUS_SETTLEMENT_TABLE };
