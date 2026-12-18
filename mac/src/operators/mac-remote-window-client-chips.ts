import { bindTypedChips, chip, decideRow, type CompositeChip } from '@zterm/shared';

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

export const MAC_RW_ICE_CANDIDATE_POLICY_CHIPS: CompositeChip<readonly MacRwIceCandidatePolicyRow[], MacRwIceCandidatePolicyHotInput, boolean> =
  bindTypedChips('mac_remote_window.ice_candidate_policy.chips', 'ice_candidate_route_facts', 'ice_candidate_allowed', [
    chip('parse_ice_candidate_route_traits', 'ice_candidate_route_facts', 'classified_ice_candidate_traits', 'Pure',
      (_t: readonly MacRwIceCandidatePolicyRow[], input: MacRwIceCandidatePolicyHotInput): ClassifiedMacRwIceCandidateFacts => {
        const trimmed = input.candidateStr.trim();
        const normalizedPolicy = KNOWN_ROUTE_POLICIES.has(input.routePolicy) ? input.routePolicy : 'auto';
        if (!trimmed) {
          return { isEmpty: true, routePolicy: normalizedPolicy, isPlainUdpIpv4NonTailscale: false, isDirectUdpIpv6: false, isDirectIpv4: false, isRelay: false, isIpv6: false };
        }
        const parts = trimmed.split(/\s+/);
        const proto = (parts[2] || '').toLowerCase();
        const ip = parts[4] || '';
        const isIpv6 = ip.includes(':');
        const isRelay = trimmed.includes(' typ relay');
        const isTailscale = TAILSCALE_CGNAT_REGEX.test(ip);
        return {
          isEmpty: false, routePolicy: normalizedPolicy,
          isPlainUdpIpv4NonTailscale: proto === 'udp' && !isIpv6 && !isRelay && !isTailscale,
          isDirectUdpIpv6: proto === 'udp' && isIpv6 && !isRelay,
          isDirectIpv4: !isRelay && !isIpv6, isRelay, isIpv6,
        };
      }),
    chip('decide_ice_candidate_route_admission', 'classified_ice_candidate_traits', 'ice_candidate_allowed', 'Pure',
      (table: readonly MacRwIceCandidatePolicyRow[], facts: ClassifiedMacRwIceCandidateFacts): boolean =>
        decideRow(table, (row) =>
          row.isEmpty === facts.isEmpty
          && (row.routePolicy === undefined || row.routePolicy === facts.routePolicy)
          && (row.isPlainUdpIpv4NonTailscale === undefined || row.isPlainUdpIpv4NonTailscale === facts.isPlainUdpIpv4NonTailscale)
          && (row.isDirectUdpIpv6 === undefined || row.isDirectUdpIpv6 === facts.isDirectUdpIpv6)
          && (row.isDirectIpv4 === undefined || row.isDirectIpv4 === facts.isDirectIpv4)
          && (row.isRelay === undefined || row.isRelay === facts.isRelay)
          && (row.isIpv6 === undefined || row.isIpv6 === facts.isIpv6),
        ).allowed),
  ]);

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

export const MAC_RW_ICE_PATH_LABEL_CHIPS: CompositeChip<readonly MacRwIcePathLabelRow[], MacRwIcePathLabelHotInput, string | null> =
  bindTypedChips('mac_remote_window.ice_path_label.chips', 'ice_pair_address_facts', 'ice_pair_path_label', [
    chip('extract_ice_pair_network_traits', 'ice_pair_address_facts', 'classified_ice_pair_traits', 'Pure',
      (_t: readonly MacRwIcePathLabelRow[], input: MacRwIcePathLabelHotInput): ClassifiedMacRwIcePathFacts => {
        const isRelayCandidate = input.candidateType === 'relay' || input.remoteCandidateType === 'relay';
        const ip = (input.remoteIp || input.localIp || '').trim().toLowerCase();
        if (!ip) return { isRelayCandidate, hasIpAddress: false, ipClass: 'public-ipv4', fallbackCandidateType: input.candidateType || null };
        const ipClass: MacRwIceIpClass =
          ip.startsWith('fd7a:115c:a1e0:') || ip.startsWith('fd7a:') ? 'tailscale-ipv6'
            : TAILSCALE_CGNAT_REGEX.test(ip) ? 'tailscale-ipv4'
              : ip.startsWith('192.168.') || ip.startsWith('10.') || PRIVATE_172_REGEX.test(ip) ? 'private-lan'
                : ip.includes(':') ? 'generic-ipv6' : 'public-ipv4';
        return { isRelayCandidate, hasIpAddress: true, ipClass, fallbackCandidateType: input.candidateType || null };
      }),
    chip('decide_ice_pair_path_label', 'classified_ice_pair_traits', 'ice_pair_path_label', 'Pure',
      (table: readonly MacRwIcePathLabelRow[], facts: ClassifiedMacRwIcePathFacts): string | null => {
        const row = decideRow(table, (c) =>
          c.isRelayCandidate === facts.isRelayCandidate
          && (c.hasIpAddress === undefined || c.hasIpAddress === facts.hasIpAddress)
          && (c.ipClass === undefined || c.ipClass === facts.ipClass));
        return row.useFallbackCandidateType ? facts.fallbackCandidateType : row.staticLabel;
      }),
  ]);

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

export const MAC_RW_TRANSPORT_RECOVERY_CHIPS: CompositeChip<readonly MacRwTransportRecoveryRow[], MacRwTransportRecoveryHotInput, MacRwTransportRecoveryOutput> =
  bindTypedChips('mac_remote_window.transport_recovery.chips', 'transport_status_transition_facts', 'transport_recovery_plan', [
    chip('classify_transport_recovery_facts', 'transport_status_transition_facts', 'classified_transport_recovery_facts', 'Pure',
      (_t: readonly MacRwTransportRecoveryRow[], input: MacRwTransportRecoveryHotInput): ClassifiedMacRwTransportRecoveryFacts => {
        const statusClass = input.nextStatus === 'connected' ? 'connected' : input.nextStatus === 'error' ? 'error' : 'other';
        const peerDeadOrMissing = !input.hasPeerConnection
          || input.peerConnectionState === 'failed' || input.peerConnectionState === 'closed'
          || input.peerIceConnectionState === 'failed' || input.peerIceConnectionState === 'closed';
        return {
          statusClass, userStopped: input.userStopped,
          needsTargetCatalogReload: input.phase === 'loading-targets' || (input.phase === 'error' && !input.hasActiveTarget),
          needsDeadStreamRestart: input.hasActiveTarget && (input.phase === 'error' || input.phase === 'connecting' || input.phase === 'streaming') && peerDeadOrMissing,
          canSurfaceTransportError: !input.hasPeerConnection && input.phase !== 'streaming',
          routeMemoryResetEligible: input.routeState === 'IDLE' || input.routeState === 'FAILED_EXHAUSTED' || input.routeState === 'FALLBACK_RELAY',
        };
      }),
    chip('decide_transport_recovery_action', 'classified_transport_recovery_facts', 'transport_recovery_plan', 'Pure',
      (table: readonly MacRwTransportRecoveryRow[], facts: ClassifiedMacRwTransportRecoveryFacts): MacRwTransportRecoveryOutput => {
        const row = decideRow(table, (c) =>
          c.statusClass === facts.statusClass
          && (c.userStopped === undefined || c.userStopped === facts.userStopped)
          && (c.needsTargetCatalogReload === undefined || c.needsTargetCatalogReload === facts.needsTargetCatalogReload)
          && (c.needsDeadStreamRestart === undefined || c.needsDeadStreamRestart === facts.needsDeadStreamRestart)
          && (c.canSurfaceTransportError === undefined || c.canSurfaceTransportError === facts.canSurfaceTransportError));
        return { action: row.action, resetRouteMemory: row.allowRouteMemoryReset && facts.routeMemoryResetEligible };
      }),
  ]);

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

export const MAC_RW_STREAM_START_MODE_CHIPS: CompositeChip<readonly MacRwStreamStartModeRow[], MacRwStreamStartModeHotInput, MacRwStreamStartExecutionMode> =
  bindTypedChips('mac_remote_window.stream_start_mode.chips', 'stream_start_transition_facts', 'stream_start_execution_mode', [
    chip('classify_stream_start_transition_facts', 'stream_start_transition_facts', 'classified_stream_start_mode_facts', 'Pure',
      (_t: readonly MacRwStreamStartModeRow[], input: MacRwStreamStartModeHotInput): ClassifiedMacRwStreamStartModeFacts => {
        const liveStreamingWithPeer = !input.takeover && input.phase === 'streaming' && input.hasStreamId && input.hasPeerConnection;
        return {
          opPermitted: input.opPermitted,
          canLocalAtlasCropSwitch: liveStreamingWithPeer && !input.targetIsDesktopDisplay && input.effectiveSelectedCount <= 1 && input.targetInTiledSlots,
          canHotSwitchDesktop:
            liveStreamingWithPeer && !input.isAppStream && !input.wantFullscreenApp
            && input.snapshotSelectedCount === 0 && input.hasPrevTarget && input.targetChangedFromPrev
            && input.targetIsDesktopDisplay && !input.targetWindowIsDisplayPrefix && !input.prevWindowIsDisplayPrefix,
        };
      }),
    chip('decide_stream_start_execution_mode', 'classified_stream_start_mode_facts', 'stream_start_execution_mode', 'Pure',
      (table: readonly MacRwStreamStartModeRow[], facts: ClassifiedMacRwStreamStartModeFacts): MacRwStreamStartExecutionMode =>
        decideRow(table, (c) =>
          c.opPermitted === facts.opPermitted
          && (c.canLocalAtlasCropSwitch === undefined || c.canLocalAtlasCropSwitch === facts.canLocalAtlasCropSwitch)
          && (c.canHotSwitchDesktop === undefined || c.canHotSwitchDesktop === facts.canHotSwitchDesktop)).mode),
  ]);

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

export const MAC_RW_SILENT_RECOVERY_CHIPS: CompositeChip<MacRwSilentRecoveryColdPolicy, MacRwSilentRecoveryHotInput, MacRwSilentRecoveryOutput> =
  bindTypedChips('mac_remote_window.silent_recovery.chips', 'silent_recovery_facts', 'silent_recovery_plan', [
    chip('classify_silent_recovery_state', 'silent_recovery_facts', 'classified_silent_recovery', 'Pure',
      (_c: MacRwSilentRecoveryColdPolicy, input: MacRwSilentRecoveryHotInput): ClassifiedMacRwSilentRecoveryFacts => ({
        userStopped: input.userStopped,
        controlDisconnected: Boolean(input.connStatus && input.connStatus !== 'connected'),
        connIsConnecting: input.connStatus === 'connecting',
        canRestartRoute: input.hasActiveTarget && Boolean(input.routeNextState && input.routeNextState !== 'FAILED_EXHAUSTED' && input.routeRestartStream),
        shouldReconnectTransport: (input.forceTransportReconnect || input.routeReconnectControl) && input.hasReconnectFn,
        rawRetryDelayMs: input.routeRetryDelayMs,
        hasReconnectFn: input.hasReconnectFn,
      })),
    chip('decide_silent_recovery_plan', 'classified_silent_recovery', 'silent_recovery_plan', 'Pure',
      (cold: MacRwSilentRecoveryColdPolicy, facts: ClassifiedMacRwSilentRecoveryFacts): MacRwSilentRecoveryOutput => {
        const row = decideRow(cold.rules, (r) =>
          r.userStopped === facts.userStopped
          && (r.controlDisconnected === undefined || r.controlDisconnected === facts.controlDisconnected)
          && (r.canRestartRoute === undefined || r.canRestartRoute === facts.canRestartRoute)
          && (r.shouldReconnectTransport === undefined || r.shouldReconnectTransport === facts.shouldReconnectTransport));
        const retryDelayMs = row.action === 'reconnect-transport-and-retry'
          ? Math.max(cold.minTransportReconnectDelayMs, facts.rawRetryDelayMs) : facts.rawRetryDelayMs;
        const triggerTransportReconnect = row.action === 'reconnect-transport-and-retry'
          || (row.action === 'await-control-reconnect' && !facts.connIsConnecting && facts.hasReconnectFn);
        return { action: row.action, retryDelayMs, triggerTransportReconnect };
      }),
  ]);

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

export const MAC_RW_TARGETS_CATALOG_CHIPS: CompositeChip<readonly MacRwTargetsCatalogRow[], MacRwTargetsCatalogHotInput, MacRwTargetsCatalogDisposition> =
  bindTypedChips('mac_remote_window.targets_catalog.chips', 'targets_catalog_facts', 'targets_catalog_disposition', [
    chip('classify_targets_catalog_facts', 'targets_catalog_facts', 'classified_targets_catalog', 'Pure',
      (_t: readonly MacRwTargetsCatalogRow[], input: MacRwTargetsCatalogHotInput): ClassifiedMacRwTargetsCatalogFacts => ({
        isEmptyCatalog: input.targetCount === 0, hasLiveStream: input.hasStreamId,
        explicitlyStopped: input.phase === 'stopped', hasResolvedTarget: input.hasResolvedTarget,
      })),
    chip('decide_targets_catalog_disposition', 'classified_targets_catalog', 'targets_catalog_disposition', 'Pure',
      (table: readonly MacRwTargetsCatalogRow[], facts: ClassifiedMacRwTargetsCatalogFacts): MacRwTargetsCatalogDisposition =>
        decideRow(table, (r) =>
          (r.hasLiveStream === undefined || r.hasLiveStream === facts.hasLiveStream)
          && (r.isEmptyCatalog === undefined || r.isEmptyCatalog === facts.isEmptyCatalog)
          && (r.explicitlyStopped === undefined || r.explicitlyStopped === facts.explicitlyStopped)
          && (r.hasResolvedTarget === undefined || r.hasResolvedTarget === facts.hasResolvedTarget)).disposition),
  ]);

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
export const MAC_RW_STOP_STATUS_SETTLEMENT_CHIPS: CompositeChip<readonly MacRwStopSettlementRow[], MacRwStopSettlementInput, MacRwStopSettlementOutput> =
  bindTypedChips('mac_remote_window.stop_settlement.chips', 'stream_stop_facts', 'stream_stop_settlement', [
    chip('classify_stream_stop_status', 'stream_stop_facts', 'classified_stream_stop', 'Pure',
      (_t: readonly MacRwStopSettlementRow[], h: MacRwStopSettlementInput) => ({
        isTerminalStopStatus: h.status === 'stopping' || h.status === 'cleanup-pending' || h.status === 'released' || h.status === 'absent' || h.status === 'stopped',
        localStopPending: h.localStopPending,
        canSilentRecover: h.hasActiveTarget && !h.disposed,
      })),
    chip('decide_stream_stop_settlement', 'classified_stream_stop', 'stream_stop_settlement', 'Pure',
      (table: readonly MacRwStopSettlementRow[], f: { isTerminalStopStatus: boolean; localStopPending: boolean; canSilentRecover: boolean }): MacRwStopSettlementOutput => ({
        action: decideRow(table, (r) =>
          r.isTerminalStopStatus === f.isTerminalStopStatus
          && (r.localStopPending === undefined || r.localStopPending === f.localStopPending)
          && (r.canSilentRecover === undefined || r.canSilentRecover === f.canSilentRecover)).action,
        isTerminalStopStatus: f.isTerminalStopStatus,
      })),
  ]);
export const decideMacRwStopStatusSettlement = (input: MacRwStopSettlementInput, table: readonly MacRwStopSettlementRow[] = MAC_RW_STOP_STATUS_SETTLEMENT_TABLE): MacRwStopSettlementOutput =>
  MAC_RW_STOP_STATUS_SETTLEMENT_CHIPS.run(table, input);
